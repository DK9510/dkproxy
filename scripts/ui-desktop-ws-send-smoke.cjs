// WebSocket Send message dialog smoke: one-shot replay on a fresh direct connection, prefilled
// from a selected captured message, text multi-response, binary Base64, error handling, no
// history mutation.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const net = require('net');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const WS_PORT = Number(process.env.WS_PORT || 19318);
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
  else { hdr.push(0x80 | 126, data.length >> 8, data.length & 255); }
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
          if (f.opcode === 1) {
            const text = f.payload.toString('utf8'); stats.textFrames.push(text);
            if (text === 'multi') { sock.write(encodeServerFrame(1, 'echo:multi')); sock.write(encodeServerFrame(1, 'push:multi')); }
            else sock.write(encodeServerFrame(1, 'echo:' + text));
          } else if (f.opcode === 2) {
            stats.binaryFrames++;
            const prefix = Buffer.from('echo:', 'utf8');
            sock.write(encodeServerFrame(2, Buffer.concat([prefix, f.payload])));
          } else if (f.opcode === 8) {
            try { sock.end(); } catch (_) {}
            return;
          }
        }
      });
      sock.on('error', () => {});
    });
    server.listen(WS_PORT, '127.0.0.1', () => resolve({ server, stats }));
  });
}
function captureThroughProxy(proxy, url, sendText) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(proxy.port, proxy.host, () => {
      const key = crypto.randomBytes(16).toString('base64');
      sock.write(`GET ${url} HTTP/1.1\r\nHost: 127.0.0.1:${WS_PORT}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
    });
    let buf = Buffer.alloc(0), stage = 'handshake';
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      if (stage === 'handshake') {
        const i = buf.indexOf('\r\n\r\n'); if (i < 0) return;
        const head = buf.slice(0, i).toString(); buf = buf.slice(i + 4);
        if (!/^HTTP\/1\.1 101/.test(head)) { reject(new Error('proxy ws handshake failed')); sock.destroy(); return; }
        stage = 'frames';
        sock.write(encodeClientFrame(1, sendText));
      }
      while (stage === 'frames' && buf.length >= 2) {
        const opcode = buf[0] & 0x0f; let len = buf[1] & 0x7f, off = 2;
        if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
        if (buf.length < off + len) return;
        const payload = buf.slice(off, off + len); buf = buf.slice(off + len);
        if (opcode === 1 && payload.toString() === 'echo:' + sendText) { sock.end(); resolve(payload.toString()); return; }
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
  const projectName = 'wssend-' + Date.now();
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
    const wsURL = `ws://127.0.0.1:${WS_PORT}/ws?src=send`;
    const echoed = await captureThroughProxy(proxy, wsURL, 'hello');
    if (echoed !== 'echo:hello') throw new Error('initial capture failed: ' + echoed);
    await page.waitForTimeout(700);

    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="websockets"]').click();
    await page.waitForSelector('#ws-table tbody tr', { timeout: 10000 });
    const rowsBefore = await page.locator('#ws-table tbody tr').count();
    if (rowsBefore !== 2) throw new Error('expected 2 captured WS rows, got ' + rowsBefore);
    await page.locator('#ws-table tbody tr').filter({ hasText: 'To server' }).first().click();
    await page.waitForTimeout(300);

    // ---- 1) prefilled from selected message; send; echo result ----
    await page.locator('#ws-send-open').click();
    await page.waitForSelector('#ws-send-overlay', { timeout: 5000 });
    if ((await page.locator('#ws-send-url').inputValue()) !== wsURL) throw new Error('send URL not prefilled: ' + await page.locator('#ws-send-url').inputValue());
    if ((await page.locator('#ws-send-payload').inputValue()) !== 'hello') throw new Error('send payload not prefilled: ' + await page.locator('#ws-send-payload').inputValue());
    if ((await page.locator('#ws-send-opcode').inputValue()) !== 'text') throw new Error('opcode not text');
    await page.locator('#ws-send-max').fill('1');
    await page.locator('#ws-send-go').click();
    await page.waitForSelector('#ws-send-summary', { timeout: 10000 });
    const sum1 = (await page.locator('#ws-send-summary').innerText()).replace(/\s+/g, ' ');
    if (!sum1.includes('Sent text 5 byte(s) · 1 response(s)') || sum1.includes('timed out')) throw new Error('summary wrong: ' + sum1);
    const res1 = await page.locator('#ws-send-result').innerText();
    if (!res1.includes('echo:hello') || !res1.includes('#1')) throw new Error('echo result missing: ' + res1.slice(0, 200));
    await page.screenshot({ path: path.join(SHOT_DIR, '39-ws-message-send.png') });
    step('sendPrefilled', { summary: sum1, response: 'echo:hello', serverTextFrames: wsServer.stats.textFrames.slice() });
    await page.locator('#ws-send-x').click();
    await page.waitForFunction(() => !document.querySelector('#ws-send-overlay'), null, { timeout: 4000 });

    // ---- 2) multi-response (Max responses 2) + edited payload ----
    await page.locator('#ws-send-open').click();
    await page.waitForSelector('#ws-send-overlay', { timeout: 5000 });
    await page.locator('#ws-send-payload').fill('multi');
    await page.locator('#ws-send-max').fill('2');
    await page.locator('#ws-send-go').click();
    await page.waitForFunction(() => (document.querySelector('#ws-send-summary')?.textContent || '').includes('2 response(s)'), null, { timeout: 10000 });
    const sum2 = (await page.locator('#ws-send-summary').innerText()).replace(/\s+/g, ' ');
    const res2 = await page.locator('#ws-send-result').innerText();
    if (!res2.includes('echo:multi') || !res2.includes('push:multi')) throw new Error('multi responses missing: ' + res2.slice(0, 250));
    if (sum2.includes('timed out')) throw new Error('should stop after max responses, not time out: ' + sum2);
    step('multiResponse', { summary: sum2, responses: ['echo:multi', 'push:multi'] });
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#ws-send-overlay'), null, { timeout: 4000 });

    // ---- 3) binary payload (Base64) ----
    await page.locator('#ws-send-open').click();
    await page.waitForSelector('#ws-send-overlay', { timeout: 5000 });
    await page.locator('#ws-send-opcode').selectOption('binary');
    await page.locator('#ws-send-payload').fill('AAEC');
    await page.locator('#ws-send-max').fill('1');
    await page.locator('#ws-send-go').click();
    await page.waitForFunction(() => (document.querySelector('#ws-send-summary')?.textContent || '').includes('Sent binary 3 byte(s)'), null, { timeout: 10000 });
    const res3 = await page.locator('#ws-send-result').innerText();
    const wantB64 = Buffer.concat([Buffer.from('echo:'), Buffer.from([0, 1, 2])]).toString('base64');
    if (!res3.includes(wantB64)) throw new Error('binary response base64 missing: ' + res3.slice(0, 250));
    step('binarySend', { summary: (await page.locator('#ws-send-summary').innerText()).replace(/\s+/g, ' '), wantB64 });
    await page.locator('#ws-send-x').click();
    await page.waitForFunction(() => !document.querySelector('#ws-send-overlay'), null, { timeout: 4000 });

    // ---- 4) error handling: non-ws scheme; history not mutated by replays ----
    await page.locator('#ws-send-open').click();
    await page.waitForSelector('#ws-send-overlay', { timeout: 5000 });
    await page.locator('#ws-send-url').fill('http://127.0.0.1:19318/ws');
    await page.locator('#ws-send-go').click();
    await page.waitForSelector('#ws-send-error', { timeout: 6000 });
    const errTxt = await page.locator('#ws-send-error').innerText();
    if (!/ws:\/\/ or wss:\/\//.test(errTxt)) throw new Error('unexpected URL error: ' + errTxt);
    await page.locator('#ws-send-x').click();
    await page.waitForFunction(() => !document.querySelector('#ws-send-overlay'), null, { timeout: 4000 });
    const rowsAfter = await page.locator('#ws-table tbody tr').count();
    if (rowsAfter !== rowsBefore) throw new Error('replay mutated WS history: ' + rowsBefore + ' -> ' + rowsAfter);
    if (!wsServer.stats.textFrames.includes('hello') || !wsServer.stats.textFrames.includes('multi')) throw new Error('server did not receive replay frames: ' + JSON.stringify(wsServer.stats.textFrames));
    if (wsServer.stats.binaryFrames !== 1) throw new Error('server binary frames = ' + wsServer.stats.binaryFrames);
    step('errorAndNoHistoryMutation', { error: errTxt.slice(0, 80), rowsBefore, rowsAfter, connections: wsServer.stats.connections, textFrames: wsServer.stats.textFrames, binaryFrames: wsServer.stats.binaryFrames });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('WS SEND SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '82-wssend-failure.png') }); } catch (_) {}
  } finally { await browser.close(); wsServer.server.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'ws-send-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
