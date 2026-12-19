// Logger → WebSocket messages smoke: mode switch, WS message table/detail, direction filter,
// search, binary payload Base64, open-in-WebSockets-history jump, reload persistence.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const net = require('net');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const WS_PORT = Number(process.env.WS_PORT || 19324);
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
    const stats = { connections: 0, textFrames: [], binaryFrames: 0 };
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
          if (f.opcode === 1) { stats.textFrames.push(f.payload.toString('utf8')); sock.write(encodeServerFrame(1, 'echo:' + f.payload.toString('utf8'))); }
          else if (f.opcode === 2) { stats.binaryFrames++; sock.write(encodeServerFrame(2, Buffer.concat([Buffer.from('echo:'), f.payload]))); }
          else if (f.opcode === 8) { try { sock.end(); } catch (_) {} return; }
        }
      });
      sock.on('error', () => {});
    });
    server.listen(WS_PORT, '127.0.0.1', () => resolve({ server, stats }));
  });
}
function captureThroughProxy(proxy, url, frames) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(proxy.port, proxy.host, () => {
      const key = crypto.randomBytes(16).toString('base64');
      sock.write(`GET ${url} HTTP/1.1\r\nHost: 127.0.0.1:${WS_PORT}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
    });
    let buf = Buffer.alloc(0), stage = 'handshake', received = 0, got = [];
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      if (stage === 'handshake') {
        const i = buf.indexOf('\r\n\r\n'); if (i < 0) return;
        const head = buf.slice(0, i).toString(); buf = buf.slice(i + 4);
        if (!/^HTTP\/1\.1 101/.test(head)) { reject(new Error('proxy ws handshake failed: ' + head.split('\r\n')[0])); sock.destroy(); return; }
        stage = 'frames';
        for (const f of frames) sock.write(encodeClientFrame(f.opcode, f.payload));
      }
      while (stage === 'frames' && buf.length >= 2) {
        const opcode = buf[0] & 0x0f; let len = buf[1] & 0x7f, off = 2;
        if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
        if (buf.length < off + len) return;
        const payload = buf.slice(off, off + len); buf = buf.slice(off + len);
        if (opcode === 1 || opcode === 2) {
          got.push({ opcode, payload }); received++;
          if (received >= frames.length) { sock.end(); resolve(got); return; }
        }
      }
    });
    sock.on('error', reject);
    sock.setTimeout(8000, () => { reject(new Error('capture timeout')); sock.destroy(); });
  });
}
const wsTableRows = async (page) => page.locator('#logger-ws-table tbody tr').count();
(async () => {
  const wsServer = await startServer();
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'logger-ws-' + Date.now();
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
    const wsURL = `ws://127.0.0.1:${WS_PORT}/ws?src=logger`;
    const got = await captureThroughProxy(proxy, wsURL, [
      { opcode: 1, payload: 'logger-hello' }, { opcode: 1, payload: 'second-message' }, { opcode: 2, payload: Buffer.from([0, 1, 2, 255]) },
    ]);
    if (got.length !== 3 || got[0].payload.toString() !== 'echo:logger-hello') throw new Error('initial WS capture failed: ' + JSON.stringify(got.map((x) => x.payload.toString())));
    await page.waitForTimeout(700);

    // ---- Logger default HTTP mode, then switch to WebSocket messages ----
    await nav(page, 'logger');
    await page.waitForSelector('#lg-mode-http', { timeout: 10000 });
    if (!(await page.locator('#lg-mode-http').getAttribute('class')).includes('primary')) throw new Error('HTTP mode should be default/active');
    await page.locator('#lg-mode-ws').click();
    await page.waitForSelector('#logger-ws-table tbody tr', { timeout: 10000 });
    if ((await wsTableRows(page)) !== 6) throw new Error('expected 6 WS logger rows, got ' + await wsTableRows(page));
    const sum = (await page.locator('#lg-capture-summary').innerText()).replace(/\s+/g, ' ');
    if (!sum.includes('WebSocket capture:') || !sum.includes('newest 1,000 messages')) throw new Error('WS logger summary wrong: ' + sum);
    const allText = (await page.locator('#logger-ws-table tbody').innerText()).replace(/\s+/g, ' ');
    if (!allText.includes('To server') || !allText.includes('To client') || !allText.includes('binary') || !allText.includes('text')) throw new Error('WS table columns/content wrong: ' + allText.slice(0, 240));
    step('wsLoggerRows', { rows: 6, summary: sum });

    // ---- binary row detail (Base64 shown) ----
    const binRow = page.locator('#logger-ws-table tbody tr').filter({ hasText: 'binary' }).first();
    await binRow.click();
    await page.waitForFunction(() => (document.querySelector('#lg-ws-payload')?.textContent || '').includes('Base64]'), null, { timeout: 6000 });
    const binDetail = (await page.locator('#lg-detail').innerText()).replace(/\s+/g, ' ');
    if (!binDetail.includes('ZWNobzoAAQL/') || !binDetail.includes('websocket') || !binDetail.includes('binary')) throw new Error('binary WS detail wrong: ' + binDetail.slice(0, 260));
    step('binaryDetail', { base64: 'ZWNobzoAAQL/', detail: binDetail.slice(0, 140) });

    // ---- direction filter ----
    await page.locator('#lg-ws-direction').selectOption('to_server');
    await page.waitForFunction(() => document.querySelectorAll('#logger-ws-table tbody tr').length === 3, null, { timeout: 5000 });
    const dirs1 = (await page.locator('#logger-ws-table tbody tr').allInnerTexts()).map((t) => t.replace(/\s+/g, ' '));
    if (!dirs1.every((t) => t.includes('To server'))) throw new Error('to_server filter wrong: ' + JSON.stringify(dirs1));
    await page.locator('#lg-ws-direction').selectOption('to_client');
    await page.waitForFunction(() => document.querySelectorAll('#logger-ws-table tbody tr').length === 3, null, { timeout: 5000 });
    const dirs2 = (await page.locator('#logger-ws-table tbody tr').allInnerTexts()).map((t) => t.replace(/\s+/g, ' '));
    if (!dirs2.every((t) => t.includes('To client'))) throw new Error('to_client filter wrong: ' + JSON.stringify(dirs2));
    step('directionFilter', { toServer: 3, toClient: 3 });

    // ---- search + detail + screenshot ----
    await page.locator('#lg-ws-direction').selectOption('');
    await page.locator('#lg-search').fill('logger-hello');
    await page.waitForFunction(() => document.querySelectorAll('#logger-ws-table tbody tr').length === 2, null, { timeout: 8000 });
    await page.locator('#lg-ws-direction').selectOption('to_client');
    await page.waitForFunction(() => document.querySelectorAll('#logger-ws-table tbody tr').length === 1, null, { timeout: 5000 });
    await page.locator('#logger-ws-table tbody tr').first().click();
    await page.waitForFunction(() => (document.querySelector('#lg-ws-payload')?.textContent || '').includes('echo:logger-hello'), null, { timeout: 6000 });
    const dText = (await page.locator('#lg-detail').innerText()).replace(/\s+/g, ' ');
    if (!dText.includes(wsURL) || !dText.includes('To client') || !dText.includes('text')) throw new Error('text WS detail wrong: ' + dText.slice(0, 220));
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(SHOT_DIR, '45-logger-websocket-log.png') });
    step('searchAndDetail', { searchRows: 2, toClientRows: 1, payload: 'echo:logger-hello', detail: dText.slice(0, 130) });

    // ---- open in WebSockets history ----
    await page.locator('#lg-ws-open').click();
    await page.waitForFunction(() => document.querySelector('#nav-tabs .nav-tab[data-tab="proxy"]')?.classList.contains('active'), null, { timeout: 8000 });
    await page.waitForSelector('#ws-table tbody tr', { timeout: 10000 });
    await page.waitForFunction(() => document.querySelectorAll('#ws-table tbody tr').length === 6, null, { timeout: 8000 });
    await page.waitForFunction(() => (document.querySelector('#ws-detail')?.innerText || '').includes('echo:logger-hello'), null, { timeout: 8000 });
    step('openInWSHistory', { proxySubActive: await page.locator('.subtab[data-sub="websockets"]').getAttribute('class'), rows: 6, selectedPayload: 'echo:logger-hello' });

    // ---- reload persistence (mode resets to HTTP; WS rows still there) ----
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 10000 });
    await nav(page, 'logger');
    await page.waitForSelector('#lg-mode-ws', { timeout: 10000 });
    await page.locator('#lg-mode-ws').click();
    await page.waitForSelector('#logger-ws-table tbody tr', { timeout: 10000 });
    if ((await wsTableRows(page)) !== 6) throw new Error('WS logger rows not persisted after reload: ' + await wsTableRows(page));
    step('reloadPersistence', { rows: await wsTableRows(page), mode: 'ws' });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('LOGGER WS SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '76-logger-ws-failure.png') }); } catch (_) {}
  } finally { await browser.close(); wsServer.server.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'logger-ws-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
