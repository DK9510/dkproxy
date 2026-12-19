// WebSocket interception smoke: enable WS intercept (client->server + server->client), hold/edit/
// forward both directions, edited flags + history, drop, Forward all, persistence, disable.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const net = require('net');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const WS_PORT = Number(process.env.WS_PORT || 19311);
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
function startWSServer() {
  return new Promise((resolve) => {
    const received = [];
    const server = net.createServer((sock) => {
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
            const text = f.payload.toString('utf8');
            received.push(text);
            sock.write(encodeServerFrame(1, 'echo:' + text));
            msgs++;
            if (msgs === 2) sock.write(encodeServerFrame(1, 'server-done'));
          }
        }
      });
      sock.on('error', () => {});
    });
    server.listen(WS_PORT, '127.0.0.1', () => resolve({ server, received }));
  });
}
function connectWSClient(proxy, url) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(proxy.port, proxy.host, () => {
      const key = crypto.randomBytes(16).toString('base64');
      sock.write(`GET ${url} HTTP/1.1\r\nHost: 127.0.0.1:${WS_PORT}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
    });
    let buf = Buffer.alloc(0), stage = 'handshake';
    const frames = [], waiters = [];
    const api = {
      sock, frames,
      send(text) { sock.write(encodeClientFrame(1, text)); },
      waitFor(text, timeout = 9000) {
        if (frames.includes(text)) return Promise.resolve();
        return new Promise((res, rej) => { const timer = setTimeout(() => rej(new Error(`timeout waiting client frame ${text}; got ${JSON.stringify(frames)}`)), timeout); waiters.push({ text, res, timer }); });
      },
      close() { try { sock.destroy(); } catch (_) {} },
    };
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      if (stage === 'handshake') {
        const i = buf.indexOf('\r\n\r\n'); if (i < 0) return;
        const head = buf.slice(0, i).toString(); buf = buf.slice(i + 4);
        if (!/^HTTP\/1\.1 101/.test(head)) { reject(new Error('ws handshake failed: ' + head.slice(0, 200))); sock.destroy(); return; }
        stage = 'frames'; resolve(api);
      }
      while (stage === 'frames') {
        const f = parseServerFrame(buf); if (!f) break; buf = f.rest;
        const text = f.payload.toString('utf8');
        if (f.opcode === 1) {
          frames.push(text);
          for (const w of waiters.slice()) { if (frames.includes(w.text)) { clearTimeout(w.timer); waiters.splice(waiters.indexOf(w), 1); w.res(); } }
        }
      }
    });
    sock.on('error', reject);
    sock.setTimeout(12000, () => { reject(new Error('ws client timeout')); sock.destroy(); });
  });
}
async function waitPending(page, expected, timeout = 12000) {
  await page.waitForFunction((exp) => {
    const ta = document.querySelector('#ws-pending-text');
    if (!ta) return false;
    return String(ta.value || '').includes(exp) || (document.querySelector('#ws-intercept-panel')?.innerText || '').includes(exp);
  }, expected, { timeout });
  await page.waitForFunction(() => document.querySelector('#ws-pending-forward') && !document.querySelector('#ws-pending-forward').disabled, null, { timeout: 6000 });
}
async function clickPending(page, buttonId) {
  await page.locator('#' + buttonId).click();
  await page.waitForTimeout(250);
}

(async () => {
  const wsServer = await startWSServer();
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'wsint-' + Date.now();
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
    const wsURL = `ws://127.0.0.1:${WS_PORT}/ws-int?src=intercept`;

    // enable WS interception in both directions
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="websockets"]').click();
    await page.waitForSelector('#ws-int-c2s', { timeout: 8000 });
    await page.waitForFunction(() => !!document.querySelector('#ws-int-c2s') && !document.querySelector('#ws-int-c2s').disabled, null, { timeout: 5000 });
    await page.locator('#ws-int-c2s').check();
    await page.locator('#ws-int-s2c').check();
    await page.waitForFunction(() => /WebSocket interception is ON/.test(document.querySelector('#ws-intercept-panel')?.innerText || ''), null, { timeout: 8000 });
    step('interceptionEnabled', { c2s: true, s2c: true, idleHint: true });

    const client = await connectWSClient(proxy, wsURL);

    // 1) client -> server held, edit, forward; server echoes; server -> client held, edit, forward
    client.send('hello');
    await waitPending(page, 'hello');
    await page.locator('#ws-pending-text').fill('edited-hello');
    await page.screenshot({ path: path.join(SHOT_DIR, '29-ws-intercept-held.png') });
    await clickPending(page, 'ws-pending-forward');
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('forwarded (edited)'), null, { timeout: 6000 });
    await waitPending(page, 'echo:edited-hello');
    await page.locator('#ws-pending-text').fill('edited-echo');
    await clickPending(page, 'ws-pending-forward');
    await client.waitFor('edited-echo');
    step('editBothDirections', { clientReceived: 'edited-echo', c2sEdited: 'edited-hello', s2cEdited: 'edited-echo' });

    // 2) unedited forward both directions; server sends echo + server-done after 2nd message
    client.send('second');
    await waitPending(page, 'second');
    await clickPending(page, 'ws-pending-forward');
    await waitPending(page, 'echo:second');
    await clickPending(page, 'ws-pending-forward');
    await waitPending(page, 'server-done');
    await clickPending(page, 'ws-pending-forward');
    await client.waitFor('echo:second'); await client.waitFor('server-done');
    await page.waitForFunction(() => document.querySelectorAll('#ws-table tbody tr').length >= 5, null, { timeout: 12000 });
    step('forwardUnedited', { clientFrames: client.frames.slice(), rows: await page.locator('#ws-table tbody tr').count() });

    // 3) drop client -> server message: not forwarded, not recorded
    client.send('dropme');
    await waitPending(page, 'dropme');
    await clickPending(page, 'ws-pending-drop');
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('dropped'), null, { timeout: 6000 });
    await page.waitForTimeout(400);
    if (wsServer.received.includes('dropme')) throw new Error('dropped WS message reached origin: ' + JSON.stringify(wsServer.received));
    if (client.frames.some((f) => f.includes('dropme'))) throw new Error('dropped WS message produced a response');
    step('dropMessage', { originReceived: wsServer.received.slice(), clientFrames: client.frames.slice() });

    // 4) Forward all: send after-drop; forward all c2s; server echo held; forward all s2c
    client.send('after-drop');
    await waitPending(page, 'after-drop');
    await clickPending(page, 'ws-pending-forward-all');
    await waitPending(page, 'echo:after-drop');
    await clickPending(page, 'ws-pending-forward-all');
    await client.waitFor('echo:after-drop');
    step('forwardAll', { clientGot: 'echo:after-drop' });

    // 5) history: Edited flags and search; dropped message absent
    await page.waitForFunction(() => document.querySelectorAll('#ws-table tbody tr').length >= 7, null, { timeout: 12000 });
    await page.locator('#ws-search').fill('dropme');
    await page.waitForFunction(() => !document.querySelector('#ws-table tbody tr') && /dropme/.test(document.querySelector('#ws-search')?.value || ''), null, { timeout: 8000 });
    const dropEmpty = (await page.locator('#ws-table-wrap').innerText()).replace(/\s+/g, ' ');
    await page.locator('#ws-search').fill('edited-hello');
    await page.waitForFunction(() => (document.querySelector('#ws-search')?.value || '') === 'edited-hello' && document.querySelectorAll('#ws-table tbody tr').length === 1, null, { timeout: 8000 });
    await page.waitForTimeout(400);
    const row1 = (await page.locator('#ws-table tbody tr').innerText()).replace(/\s+/g, ' ');
    if (!row1.includes('To server') || !row1.includes('✓')) throw new Error('edited to_server row wrong: ' + row1);
    await page.locator('#ws-table tbody tr').first().click();
    await page.waitForSelector('#ws-detail', { timeout: 6000 });
    await page.waitForTimeout(300);
    const detail1 = await page.locator('#ws-detail').innerText();
    if (!detail1.includes('edited-hello') || !/Edited\s*true/i.test(detail1)) throw new Error('edited to_server detail wrong: ' + detail1.slice(0, 300));
    await page.screenshot({ path: path.join(SHOT_DIR, '30-ws-intercept-edited-history.png') });
    await page.locator('#ws-search').fill('edited-echo');
    await page.waitForFunction(() => document.querySelectorAll('#ws-table tbody tr').length === 1, null, { timeout: 8000 });
    await page.waitForTimeout(300);
    const row2 = (await page.locator('#ws-table tbody tr').innerText()).replace(/\s+/g, ' ');
    if (!row2.includes('To client') || !row2.includes('✓')) throw new Error('edited to_client row wrong: ' + row2);
    step('historyEditedFlags', { editedToServer: row1.slice(0, 80), editedToClient: row2.slice(0, 80), droppedAbsent: /No WebSocket messages/.test(dropEmpty) || dropEmpty.length < 400 });

    // 6) reload: pending cleared, settings + Edited rows persisted
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="websockets"]').click();
    await page.waitForSelector('#ws-int-c2s', { timeout: 8000 });
    await page.waitForFunction(() => document.querySelector('#ws-int-c2s')?.checked === true && document.querySelector('#ws-int-s2c')?.checked === true, null, { timeout: 8000 });
    await page.waitForFunction(() => document.querySelectorAll('#ws-table tbody tr').length >= 7, null, { timeout: 12000 });
    await page.locator('#ws-search').fill('edited-hello');
    await page.waitForFunction(() => document.querySelectorAll('#ws-table tbody tr').length === 1, null, { timeout: 8000 });
    await page.waitForTimeout(300);
    if (!(await page.locator('#ws-table tbody tr').innerText()).includes('✓')) throw new Error('Edited flag not persisted after reload');
    await page.locator('#ws-search').fill('');
    await page.waitForFunction(() => document.querySelectorAll('#ws-table tbody tr').length >= 7, null, { timeout: 8000 });
    step('reloadPersistence', { settingsChecked: true, rows: await page.locator('#ws-table tbody tr').count(), editedFlag: true });

    // 7) disable interception; new connection passes through without holding
    await page.locator('#ws-int-c2s').uncheck();
    await page.locator('#ws-int-s2c').uncheck();
    await page.waitForFunction(() => !/WebSocket interception is ON/.test(document.querySelector('#ws-intercept-panel')?.innerText || ''), null, { timeout: 6000 });
    const client2 = await connectWSClient(proxy, `ws://127.0.0.1:${WS_PORT}/ws-plain?src=off`);
    client2.send('plain');
    await client2.waitFor('echo:plain');
    await page.waitForFunction(() => !document.querySelector('#ws-pending-panel'), null, { timeout: 5000 });
    await page.waitForFunction(() => document.querySelectorAll('#ws-table tbody tr').length >= 9, null, { timeout: 10000 });
    step('disabledPassThrough', { clientGot: 'echo:plain', noPending: true, rows: await page.locator('#ws-table tbody tr').count() });
    client.close(); client2.close();

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('WS INTERCEPT SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '89-wsint-failure.png') }); } catch (_) {}
  } finally { await browser.close(); wsServer.server.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'wsintercept-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
