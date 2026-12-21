// WebSocket history smoke: raw ws:// through the dkproxy listener, UI capture, Pretty/Raw/Hex,
// notes, reload persistence, direction/search filters, clear all.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __dlg = require('./lib/app-dialog.cjs'); // R79 P10 in-app dialogs
const net = require('net');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const WS_PORT = Number(process.env.WS_PORT || 19308);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(200); }

function encodeClientFrame(opcode, payload) {
  const data = Buffer.from(payload, 'utf8');
  const mask = crypto.randomBytes(4);
  const hdr = [0x80 | opcode];
  if (data.length < 126) hdr.push(0x80 | data.length);
  else { hdr.push(0x80 | 126, data.length >> 8, data.length & 255); }
  const masked = Buffer.alloc(data.length);
  for (let i = 0; i < data.length; i++) masked[i] = data[i] ^ mask[i % 4];
  return Buffer.concat([Buffer.from(hdr), mask, masked]);
}
function encodeServerFrame(opcode, payload) {
  const data = Buffer.from(payload, 'utf8');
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
function parseServerFrame(buf) {
  if (buf.length < 2) return null;
  const opcode = buf[0] & 0x0f;
  let len = buf[1] & 0x7f, off = 2;
  if (len === 126) { if (buf.length < 4) return null; len = buf.readUInt16BE(2); off = 4; }
  if (buf.length < off + len) return null;
  return { opcode, payload: buf.slice(off, off + len), rest: buf.slice(off + len) };
}

// minimal WS server: echoes "echo:<text>" for each client text frame; after 2 messages sends server-done
function startWSServer() {
  return new Promise((resolve) => {
    const conns = [];
    const server = net.createServer((sock) => {
      conns.push(sock);
      let buf = Buffer.alloc(0), handshaken = false, msgs = 0;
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
            sock.write(encodeServerFrame(1, 'echo:' + f.payload.toString('utf8')));
            msgs++;
            if (msgs === 2) sock.write(encodeServerFrame(1, 'server-done'));
          }
        }
      });
      sock.on('error', () => {});
    });
    server.listen(WS_PORT, '127.0.0.1', () => resolve({ server, conns }));
  });
}

function wsClientViaProxy(proxy, url) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(proxy.port, proxy.host, () => {
      const key = crypto.randomBytes(16).toString('base64');
      sock.write(`GET ${url} HTTP/1.1\r\nHost: 127.0.0.1:${WS_PORT}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
    });
    let buf = Buffer.alloc(0), stage = 'handshake', got = [];
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      if (stage === 'handshake') {
        const i = buf.indexOf('\r\n\r\n'); if (i < 0) return;
        const head = buf.slice(0, i).toString(); buf = buf.slice(i + 4);
        if (!/^HTTP\/1\.1 101/.test(head)) { reject(new Error('ws handshake failed: ' + head.slice(0, 200))); sock.destroy(); return; }
        stage = 'frames';
        sock.write(encodeClientFrame(1, 'hello'));
        sock.write(encodeClientFrame(1, 'world'));
      }
      while (true) {
        const f = parseServerFrame(buf); if (!f) break; buf = f.rest;
        got.push(f.payload.toString('utf8'));
        if (f.payload.toString('utf8') === 'server-done') { sock.end(); resolve(got); return; }
      }
    });
    sock.on('error', reject);
    sock.setTimeout(10000, () => { reject(new Error('ws client timeout')); sock.destroy(); });
  });
}

(async () => {
  const wsServer = await startWSServer();
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  await __dlg.install(page);
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'ws-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(700);
    const proxyText = (await page.locator('#proxy-addr-text').innerText()).trim();
    const [ph, pp] = proxyText.split(':');
    const proxy = { host: ph || '127.0.0.1', port: Number(pp || 8080) };

    // WebSocket traffic through the proxy
    const clientGot = await wsClientViaProxy(proxy, `ws://127.0.0.1:${WS_PORT}/ws?src=smoke`);
    if (clientGot.join('|') !== 'echo:hello|echo:world|server-done') throw new Error('ws client frames wrong: ' + clientGot.join('|'));
    step('wsTraffic', { clientGot });

    // open WebSockets history subtab
    await page.locator('.subtab[data-sub="websockets"]').click();
    await page.waitForSelector('#ws-table tbody tr', { timeout: 12000 });
    await page.waitForFunction(() => document.querySelectorAll('#ws-table tbody tr').length === 5, null, { timeout: 10000 });
    const tableText = await page.locator('#ws-table tbody').innerText();
    if (!tableText.includes('ws://127.0.0.1:' + WS_PORT + '/ws?src=smoke')) throw new Error('WS URL missing in table: ' + tableText.slice(0, 300));
    if (!tableText.includes('To server') || !tableText.includes('To client')) throw new Error('WS directions missing: ' + tableText.slice(0, 200));
    if (!tableText.includes(String(proxy.port))) throw new Error('WS listener port missing');
    step('wsHistoryRows', { rows: 5, preview: tableText.replace(/\s+/g, ' ').slice(0, 220) });

    // select server-done row (newest first) and exercise Pretty / Raw / Hex
    await page.locator('#ws-table tbody tr').first().click();
    await page.waitForSelector('#ws-body', { timeout: 6000 });
    const pretty = await page.locator('#ws-body').innerText();
    if (!pretty.includes('server-done')) throw new Error('WS Pretty payload wrong: ' + pretty);
    await page.locator('.editor-tab[data-wsview="raw"]').click();
    const raw = await page.locator('#ws-body').innerText();
    if (!raw.includes('server-done')) throw new Error('WS Raw payload wrong: ' + raw);
    await page.locator('.editor-tab[data-wsview="hex"]').click();
    await page.waitForSelector('#ws-body .hex-view', { timeout: 6000 });
    const hex = await page.locator('#ws-body .hex-view').innerText();
    if (!/73 65 72 76 65 72 2d 64 6f 6e 65/.test(hex)) throw new Error('WS Hex dump wrong: ' + hex.slice(0, 200));
    if (!(await page.locator('#ws-detail .inspector').count())) throw new Error('WS Inspector missing');
    await page.screenshot({ path: path.join(SHOT_DIR, '22-websocket-history.png') });
    step('wsViewer', { view: 'pretty/raw/hex', inspector: true, hexPreview: hex.replace(/\n/g, ' | ').slice(0, 110) });

    // note save
    await page.locator('#ws-note').fill('server push noted');
    await page.locator('#ws-save-note').click();
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('Note saved'), null, { timeout: 6000 });
    // the table refresh after a note save is async: wait for the row instead of a fixed 400 ms sleep
    await page.waitForFunction(() => (document.querySelector('#ws-table tbody')?.innerText || '').includes('server push noted'), null, { timeout: 8000 }).catch(() => {});
    if (!(await page.locator('#ws-table tbody').innerText()).includes('server push noted')) throw new Error('WS note not shown in table');
    step('wsNoteSaved', 'server push noted');

    // reload persistence
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    await page.locator('.subtab[data-sub="websockets"]').click();
    await page.waitForSelector('#ws-table tbody tr', { timeout: 12000 });
    await page.waitForFunction(() => document.querySelectorAll('#ws-table tbody tr').length === 5, null, { timeout: 10000 });
    const reloadedText = await page.locator('#ws-table tbody').innerText();
    if (!reloadedText.includes('server push noted')) throw new Error('WS messages/note not persisted');
    step('wsReloadPersistence', { rows: 5, note: 'server push noted' });

    // direction filter + search
    await page.locator('#ws-direction').selectOption('to_server');
    await page.waitForFunction(() => document.querySelectorAll('#ws-table tbody tr').length === 2, null, { timeout: 6000 });
    const dirText = await page.locator('#ws-table tbody').innerText();
    if (dirText.includes('To client')) throw new Error('direction filter left To client rows');
    await page.locator('#ws-direction').selectOption('');
    await page.locator('#ws-search').fill('echo:world');
    await page.waitForFunction(() => document.querySelectorAll('#ws-table tbody tr').length === 1, null, { timeout: 8000 });
    step('wsFilters', { toServerRows: 2, searchRows: 1 });

    // clear all
    await page.locator('#ws-search').fill('');
    await page.waitForTimeout(500);
    await __dlg.plan(page, { accept: true });
    await page.locator('#ws-clear').click();
    await page.waitForFunction(() => document.querySelector('#ws-table-wrap')?.innerText.includes('No WebSocket messages captured yet'), null, { timeout: 8000 });
    step('wsClearAll', 'empty state shown');

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('WS SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '92-ws-failure.png') }); } catch (_) {}
  } finally {
    await browser.close();
    for (const c of wsServer.conns) { try { c.destroy(); } catch (_) {} }
    wsServer.server.close();
  }
  fs.writeFileSync(path.join(SHOT_DIR, 'websocket-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
