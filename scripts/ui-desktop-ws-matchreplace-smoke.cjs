// WebSocket Match & Replace smoke: ws_to_server literal/regex + ws_to_client regex rules
// rewrite proxied text messages both ways (server sees rewritten client frames; client sees
// rewritten server frames), captured history shows rewritten payloads + Edited flags.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const net = require('net');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const WS_PORT = Number(process.env.WS_PORT || 19330);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(200); }
function encodeClientFrame(opcode, payload) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload, 'utf8');
  const mask = crypto.randomBytes(4);
  const hdr = [0x80 | opcode];
  if (data.length < 126) hdr.push(0x80 | data.length);
  else hdr.push(0x80 | 126, data.length >> 8, data.length & 255);
  const masked = Buffer.alloc(data.length);
  for (let i = 0; i < data.length; i++) masked[i] = data[i] ^ mask[i % 4];
  return Buffer.concat([Buffer.from(hdr), mask, masked]);
}
function encodeServerFrame(opcode, payload) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload, 'utf8');
  const hdr = [0x80 | opcode];
  if (data.length < 126) hdr.push(data.length);
  else hdr.push(126, data.length >> 8, data.length & 255);
  return Buffer.concat([Buffer.from(hdr), data]);
}
function parseClientFrame(buf) {
  if (buf.length < 6) return null;
  const opcode = buf[0] & 0x0f;
  let len = buf[1] & 0x7f, off = 2;
  if (len === 126) { if (buf.length < 8) return null; len = buf.readUInt16BE(2); off = 4; }
  if (!(buf[1] & 0x80)) return null;
  if (buf.length < off + 4 + len) return null;
  const mask = buf.slice(off, off + 4); off += 4;
  const payload = Buffer.alloc(len);
  for (let i = 0; i < len; i++) payload[i] = buf[off + i] ^ mask[i % 4];
  return { opcode, payload, rest: buf.slice(off + len) };
}
function startServer() {
  return new Promise((resolve) => {
    const stats = { connections: 0, textFrames: [] };
    const server = net.createServer((sock) => {
      stats.connections++;
      let buf = Buffer.alloc(0), handshaken = false;
      sock.on('data', (d) => {
        buf = Buffer.concat([buf, d]);
        if (!handshaken) {
          const i = buf.indexOf('\r\n\r\n'); if (i < 0) return;
          const head = buf.slice(0, i).toString(); buf = buf.slice(i + 4);
          const m = /sec-websocket-key:\s*(.*)/i.exec(head);
          const accept = crypto.createHash('sha1').update((m ? m[1].trim() : '') + GUID).digest('base64');
          sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
          handshaken = true;
        }
        while (true) {
          const f = parseClientFrame(buf); if (!f) break; buf = f.rest;
          if (f.opcode === 1) { const text = f.payload.toString('utf8'); stats.textFrames.push(text); sock.write(encodeServerFrame(1, 'echo:' + text)); }
          else if (f.opcode === 8) { try { sock.end(); } catch (_) {} return; }
        }
      });
      sock.on('error', () => {});
    });
    server.listen(WS_PORT, '127.0.0.1', () => resolve({ server, stats }));
  });
}
function captureThroughProxy(proxy, url, texts) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(proxy.port, proxy.host, () => {
      const key = crypto.randomBytes(16).toString('base64');
      sock.write(`GET ${url} HTTP/1.1\r\nHost: 127.0.0.1:${WS_PORT}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
    });
    let buf = Buffer.alloc(0), stage = 'handshake';
    const received = []; let sent = false;
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      if (stage === 'handshake') {
        const i = buf.indexOf('\r\n\r\n'); if (i < 0) return;
        const head = buf.slice(0, i).toString(); buf = buf.slice(i + 4);
        if (!/^HTTP\/1\.1 101/.test(head)) { reject(new Error('proxy ws handshake failed: ' + head.split('\r\n')[0])); sock.destroy(); return; }
        stage = 'frames';
        for (const t of texts) sock.write(encodeClientFrame(1, t));
        sent = true;
      }
      while (stage === 'frames' && buf.length >= 2) {
        const opcode = buf[0] & 0x0f; let len = buf[1] & 0x7f, off = 2;
        if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
        if (buf.length < off + len) return;
        const payload = buf.slice(off, off + len); buf = buf.slice(off + len);
        if (opcode === 1) {
          received.push(payload.toString('utf8'));
          if (received.length >= texts.length) { sock.end(); resolve(received); return; }
        }
      }
    });
    sock.on('error', reject);
    sock.setTimeout(8000, () => { reject(new Error('capture timeout')); sock.destroy(); });
  });
}
(async () => {
  const wsServer = await startServer();
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'ws-mr-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(600);
    const proxyText = (await page.locator('#proxy-addr-text').innerText()).trim();
    const [ph, pp] = proxyText.split(':');
    const proxy = { host: ph || '127.0.0.1', port: Number(pp || 8080) };

    // ---- add WS rules ----
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="matchreplace"]').click();
    await page.waitForSelector('#mr-add', { timeout: 10000 });
    await page.locator('#mr-add').click();
    await page.waitForSelector('.mr-kind', { timeout: 5000 });
    const kinds = await page.locator('.mr-kind').first().locator('option').evaluateAll((els) => els.map((e) => e.value));
    for (const k of ['ws_to_server', 'ws_to_client']) if (!kinds.includes(k)) throw new Error('WS kind missing in select: ' + k + ' in ' + JSON.stringify(kinds));
    const defs = [
      ['ws_to_server', 'literal', 'secret', '[redacted]', 'redact client secret'],
      ['ws_to_server', 'regex', '^hi (.+)$', 'hello $1', 'regex capture rewrite'],
      ['ws_to_client', 'regex', '^echo:(.*)$', 'ECHO[$1]', 'transform echoed reply'],
    ];
    for (let i = 0; i < defs.length - 1; i++) await page.locator('#mr-add').click();
    await page.waitForFunction(() => document.querySelectorAll('.mr-table tbody tr[data-idx]').length === 3, null, { timeout: 6000 });
    for (let i = 0; i < defs.length; i++) {
      const row = page.locator('.mr-table tbody tr[data-idx]').nth(i);
      const [kind, mode, pattern, repl, comment] = defs[i];
      await row.locator('.mr-kind').selectOption(kind);
      await row.locator('.mr-mode').selectOption(mode);
      await row.locator('.mr-pattern').fill(pattern);
      await row.locator('.mr-replacement').fill(repl);
      await row.locator('.mr-comment').fill(comment);
    }
    await page.locator('#mr-save').click();
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('Match & Replace rules saved'), null, { timeout: 8000 });
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(SHOT_DIR, '51-ws-matchreplace-rules.png') });
    step('rulesSaved', { count: 3, kinds: await page.locator('.mr-kind').evaluateAll((els) => els.map((e) => e.value)) });

    // ---- proxied WS session: server sees rewritten client text; client sees rewritten replies ----
    const wsURL = `ws://127.0.0.1:${WS_PORT}/ws?src=mr`;
    const received = await captureThroughProxy(proxy, wsURL, ['secret', 'hi bob']);
    await page.waitForTimeout(700);
    if (JSON.stringify(wsServer.stats.textFrames) !== JSON.stringify(['[redacted]', 'hello bob'])) throw new Error('server did not receive rewritten WS text: ' + JSON.stringify(wsServer.stats.textFrames));
    if (JSON.stringify(received) !== JSON.stringify(['ECHO[[redacted]]', 'ECHO[hello bob]'])) throw new Error('client did not receive rewritten WS replies: ' + JSON.stringify(received));
    step('wsRewrittenBothWays', { serverReceived: wsServer.stats.textFrames, clientReceived: received });

    // ---- history shows rewritten payloads + Edited flags ----
    await page.locator('.subtab[data-sub="websockets"]').click();
    await page.waitForSelector('#ws-table tbody tr', { timeout: 10000 });
    await page.waitForFunction(() => document.querySelectorAll('#ws-table tbody tr').length === 4, null, { timeout: 8000 });
    const rows = page.locator('#ws-table tbody tr');
    const rowTexts = (await rows.allInnerTexts()).map((t) => t.replace(/\s+/g, ' '));
    if (!rowTexts.every((t) => t.includes('✓') || t.includes('Edited'))) throw new Error('rewritten WS messages should be flagged Edited: ' + JSON.stringify(rowTexts));
    const payloads = [];
    for (let i = 0; i < 4; i++) {
      await rows.nth(i).click();
      await page.waitForSelector('#ws-body', { timeout: 6000 });
      await page.waitForTimeout(200);
      payloads.push((await page.locator('#ws-body').innerText()).trim());
    }
    for (const want of ['[redacted]', 'hello bob', 'ECHO[[redacted]]', 'ECHO[hello bob]']) if (!payloads.includes(want)) throw new Error('rewritten captured payload missing: ' + want + ' in ' + JSON.stringify(payloads));
    for (const bad of ['secret', 'echo:secret']) if (payloads.some((p) => p === bad)) throw new Error('unrewritten payload captured: ' + bad);
    // select the to_client ECHO[[redacted]] row for the screenshot
    for (let i = 0; i < 4; i++) {
      await rows.nth(i).click(); await page.waitForTimeout(200);
      if ((await page.locator('#ws-body').innerText()).includes('ECHO[[redacted]]')) break;
    }
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(SHOT_DIR, '52-ws-matchreplace-applied.png') });
    step('historyRewritten', { rows: rowTexts.length, payloads, allEdited: true });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('WS MR SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '70-wsmr-failure.png') }); } catch (_) {}
  } finally { await browser.close(); wsServer.server.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'ws-matchreplace-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
