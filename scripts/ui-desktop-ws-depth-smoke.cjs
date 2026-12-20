// WebSocket depth smoke (R78 C2).
//
// Proves, against the running app + a real local WS origin reached THROUGH the proxy:
//   1. a fragmented client->server message is reassembled and rewritten as one frame by a
//      ws_to_server Match & Replace rule (the origin sees the whole rewritten message)
//   2. an untouched fragmented message still arrives intact (framing preserved)
//   3. the interactive WS repeater keeps ONE connection open for repeated sends — the second,
//      edited frame goes out on the same socket (connection count unchanged)
//   4. the new WebSocket parameter / JSON rule kinds are in the Match & Replace kind list
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __dlg = require('./lib/app-dialog.cjs'); // R79 P10 in-app dialogs
const net = require('net');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('OK ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(250); }
function freePort() { return new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); }); }
function encodeClientFrame(opcode, payload, fin = true) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload, 'utf8');
  const mask = crypto.randomBytes(4);
  const hdr = [(fin ? 0x80 : 0x00) | opcode];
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
  const fin = !!(buf[0] & 0x80);
  const opcode = buf[0] & 0x0f;
  let len = buf[1] & 0x7f, off = 2;
  if (len === 126) { if (buf.length < 8) return null; len = buf.readUInt16BE(2); off = 4; }
  if (!(buf[1] & 0x80)) return null;
  if (buf.length < off + 4 + len) return null;
  const mask = buf.slice(off, off + 4); off += 4;
  const payload = Buffer.alloc(len);
  for (let i = 0; i < len; i++) payload[i] = buf[off + i] ^ mask[i % 4];
  return { fin, opcode, payload, rest: buf.slice(off + len) };
}
// A WS origin that echoes every text message (reassembling fragments) and records what it got.
function startServer(port) {
  return new Promise((resolve) => {
    const stats = { connections: 0, textFrames: [], frameKinds: [] };
    const server = net.createServer((sock) => {
      stats.connections++;
      let buf = Buffer.alloc(0), handshaken = false, partial = null;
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
          if (f.opcode === 1 || f.opcode === 2) {
            stats.frameKinds.push(f.fin ? 'whole' : 'fragment-start');
            if (f.fin) { const text = f.payload.toString('utf8'); stats.textFrames.push(text); sock.write(encodeServerFrame(1, 'echo:' + text)); }
            else partial = f.payload;
          } else if (f.opcode === 0) {
            stats.frameKinds.push('continuation');
            partial = Buffer.concat([partial || Buffer.alloc(0), f.payload]);
            if (f.fin) { const text = partial.toString('utf8'); stats.textFrames.push(text); sock.write(encodeServerFrame(1, 'echo:' + text)); partial = null; }
          } else if (f.opcode === 8) { try { sock.end(); } catch (_) {} return; }
        }
      });
      sock.on('error', () => {});
    });
    server.listen(port, '127.0.0.1', () => resolve({ server, stats }));
  });
}
// Open a WebSocket THROUGH the proxy, send the given raw frames, collect `want` echoes.
function wsThroughProxy(proxy, url, frames, want) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(proxy.port, proxy.host, () => {
      const key = crypto.randomBytes(16).toString('base64');
      sock.write(`GET ${url} HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
    });
    let buf = Buffer.alloc(0), stage = 'handshake';
    const received = [];
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      if (stage === 'handshake') {
        const i = buf.indexOf('\r\n\r\n'); if (i < 0) return;
        const head = buf.slice(0, i).toString(); buf = buf.slice(i + 4);
        if (!/^HTTP\/1\.1 101/.test(head)) { reject(new Error('proxy ws handshake failed: ' + head.split('\r\n')[0])); sock.destroy(); return; }
        stage = 'frames';
        for (const f of frames) sock.write(f);
      }
      while (stage === 'frames' && buf.length >= 2) {
        const opcode = buf[0] & 0x0f; let len = buf[1] & 0x7f, off = 2;
        if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
        if (buf.length < off + len) return;
        const payload = buf.slice(off, off + len); buf = buf.slice(off + len);
        if (opcode === 1) {
          received.push(payload.toString('utf8'));
          if (received.length >= want) { sock.end(); resolve(received); return; }
        }
      }
    });
    sock.on('error', reject);
    sock.setTimeout(8000, () => { sock.destroy(); reject(new Error('ws through proxy timed out')); });
  });
}
(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const wsPort = await freePort();
  const { server, stats } = await startServer(wsPort);
  const wsURL = `ws://127.0.0.1:${wsPort}/echo`;
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  await __dlg.install(page);
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'ws-depth-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(650);
    const proxyText = (await page.locator('#proxy-addr-text').innerText()).trim();
    const [ph, pp] = proxyText.split(':');
    const proxy = { host: ph || '127.0.0.1', port: Number(pp || 8080) };

    // ---- 1. the new WebSocket parameter / JSON kinds are in the rules UI --------------------
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="matchreplace"]').click();
    await page.waitForSelector('#mr-add', { timeout: 10000 });
    await page.locator('#mr-add').click();
    await page.waitForSelector('.mr-kind', { timeout: 6000 });
    const kinds = await page.locator('.mr-kind').first().locator('option').evaluateAll((els) => els.map((e) => e.value));
    for (const k of ['ws_to_server_parameter_name', 'ws_to_server_json_value', 'ws_to_client_parameter_value', 'ws_to_client_json_name']) {
      if (!kinds.includes(k)) throw new Error('WebSocket rule kind missing: ' + k);
    }
    // a plain ws_to_server rule that will rewrite a FRAGMENTED message
    const idx = await page.locator('.mr-kind').count() - 1;
    await page.locator(`.mr-kind[data-idx="${idx}"]`).selectOption('ws_to_server');
    await page.locator(`.mr-mode[data-idx="${idx}"]`).selectOption('literal');
    await page.locator(`.mr-pattern[data-idx="${idx}"]`).fill('secret');
    await page.locator(`.mr-replacement[data-idx="${idx}"]`).fill('[redacted]');
    await page.locator('#mr-save').click();
    await page.waitForFunction(() => /saved|rule/i.test(document.querySelector('#mr-status')?.textContent || ''), null, { timeout: 8000 });
    await page.waitForTimeout(300);
    step('wsRuleKindsPresent', { total: kinds.length, wsKinds: kinds.filter((k) => k.startsWith('ws_')).length });

    // ---- 2. fragmented message through the proxy is reassembled and rewritten as one frame ---
    const before = stats.textFrames.length;
    const got = await wsThroughProxy(proxy, wsURL, [
      encodeClientFrame(1, 'hello ', false),
      encodeClientFrame(0, 'secret ', false),
      encodeClientFrame(0, 'world', true),
    ], 1);
    await page.waitForTimeout(200);
    const seenByOrigin = stats.textFrames[before];
    if (seenByOrigin !== 'hello [redacted] world') {
      throw new Error('origin did not get the rewritten reassembled message: ' + JSON.stringify(seenByOrigin));
    }
    if (got[0] !== 'echo:hello [redacted] world') throw new Error('client did not get the echo of the rewritten message: ' + JSON.stringify(got));
    step('fragmentedMessageRewritten', { originSaw: seenByOrigin, clientSaw: got[0] });

    // ---- 3. an UNTOUCHED fragmented message arrives whole at the origin ----------------------
    const before2 = stats.textFrames.length;
    await wsThroughProxy(proxy, wsURL, [
      encodeClientFrame(1, 'plain ', false),
      encodeClientFrame(0, 'message', true),
    ], 1);
    await page.waitForTimeout(200);
    if (stats.textFrames[before2] !== 'plain message') {
      throw new Error('untouched fragmented message did not arrive intact: ' + JSON.stringify(stats.textFrames[before2]));
    }
    step('fragmentedMessageUntouched', { originSaw: stats.textFrames[before2] });

    // ---- 4. interactive WS repeater: one connection, two sends ------------------------------
    await page.locator('.subtab[data-sub="websockets"]').click();
    await page.waitForSelector('#ws-send-open', { timeout: 10000 });
    const connBefore = stats.connections;
    await page.locator('#ws-send-open').click();
    await page.waitForSelector('#ws-send-url', { timeout: 6000 });
    await page.locator('#ws-send-url').fill(wsURL);
    await page.locator('#ws-send-payload').fill('first frame');
    await page.locator('#ws-send-go').click();
    await page.waitForFunction(() => !!(document.querySelector('#ws-send-summary') || document.querySelector('#ws-send-error')), null, { timeout: 15000 });
    if (await page.locator('#ws-send-error').count()) {
      throw new Error('first send failed: ' + (await page.locator('#ws-send-error').innerText()));
    }
    if (!/response/.test(await page.locator('#ws-send-summary').innerText())) {
      throw new Error('no response summary: ' + (await page.locator('#ws-send-result').innerText()).slice(0, 200));
    }
    const connAfterFirst = stats.connections;
    if (connAfterFirst !== connBefore + 1) throw new Error('first send should open exactly one connection: ' + connBefore + ' -> ' + connAfterFirst);
    const connText = (await page.locator('#ws-send-conn').innerText()).trim();
    if (!/session wsr-/.test(connText)) throw new Error('dialog should show the open session: ' + connText);
    const sum1 = await page.locator('#ws-send-summary').innerText();

    // Edit the frame and send again on the SAME connection.
    await page.locator('#ws-send-payload').fill('second frame');
    await page.locator('#ws-send-go').click();
    await page.waitForFunction(() => !!(document.querySelector('#ws-send-summary') || document.querySelector('#ws-send-error')), null, { timeout: 15000 });
    if (await page.locator('#ws-send-error').count()) {
      throw new Error('second send failed: ' + (await page.locator('#ws-send-error').innerText()));
    }
    await page.waitForFunction(() => /second frame/.test(document.querySelector('#ws-send-result')?.textContent || ''), null, { timeout: 12000 });
    const connAfterSecond = stats.connections;
    if (connAfterSecond !== connAfterFirst) {
      throw new Error('the second send opened a NEW connection (' + connAfterFirst + ' -> ' + connAfterSecond + ') — the session was not reused');
    }
    if (stats.textFrames[stats.textFrames.length - 1] !== 'second frame') {
      throw new Error('the origin did not receive the edited second frame: ' + JSON.stringify(stats.textFrames.slice(-2)));
    }
    await page.screenshot({ path: path.join(SHOT_DIR, '96-ws-repeater-session.png') });
    step('repeaterReusesOneConnection', { connections: stats.connections, firstSummary: sum1.replace(/\s+/g, ' ').slice(0, 90), originGot: stats.textFrames.slice(-2) });

    // Close the connection: the session goes away and the button goes back to Connect.
    await page.locator('#ws-send-close-conn').click();
    await page.waitForFunction(() => /no connection yet/.test(document.querySelector('#ws-send-conn')?.textContent || ''), null, { timeout: 6000 });
    step('sessionClosed', { connText: (await page.locator('#ws-send-conn').innerText()).trim() });
    await page.locator('#ws-send-x').click();

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R78 C2 WS DEPTH SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '97-ws-depth-failure.png') }); } catch (_) {}
  } finally { await browser.close(); try { server.close(); } catch (_) {} }
  fs.writeFileSync(path.join(SHOT_DIR, 'ws-depth-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
