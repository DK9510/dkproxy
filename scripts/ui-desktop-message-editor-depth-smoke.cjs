// Message editor depth smoke (R78 C5).
//
// Proves, through the real proxy and the HTTP history detail:
//   1. a gzip response (Content-Encoding: gzip) is shown DECOMPRESSED in the Pretty tab
//   2. the per-message Notes tab saves a response note on the flow and it survives a reload
//   3. an HTML response body is SYNTAX-HIGHLIGHTED in Pretty (tag spans)
//   4. a binary response body gets BINARY-SAFE hex editing (bytes → Base64 body)
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __dlg = require('./lib/app-dialog.cjs'); // R79 P10 in-app dialogs
const http = require('http');
const net = require('net');
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('OK ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(250); }
function freePort() { return new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); }); }
function sendViaProxy(proxy, target, opts = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(target);
    const method = opts.method || 'GET';
    const headers = Object.assign({ Host: u.host, Connection: 'close' }, opts.headers || {});
    if (opts.body) headers['Content-Length'] = opts.body.length;
    const req = http.request({ host: proxy.host, port: proxy.port, method, path: target, headers, timeout: 12000 }, (res) => {
      const chunks = []; res.on('data', (d) => chunks.push(d)); res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject); req.setTimeout(12000, () => req.destroy(new Error('timeout')));
    if (opts.body) req.write(opts.body);
    req.end();
  });
}
async function selectRow(page, needle) {
  await nav(page, 'proxy');
  await page.locator('.subtab[data-sub="history"]').click();
  await page.waitForSelector('#history-table tbody tr', { timeout: 10000 });
  await page.waitForFunction((n) => (document.querySelector('#history-table tbody')?.innerText || '').includes(n), needle, { timeout: 10000 });
  await page.locator('#history-table tbody tr').filter({ hasText: needle }).first().click();
  await page.waitForSelector('#hd-grid .msg-pane', { timeout: 10000 });
  await page.waitForTimeout(350);
}
(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const originPort = await freePort();
  const gzPayload = Buffer.from(JSON.stringify({ hello: 'from gzip', items: [1, 2, 3] }));
  const gzipped = zlib.gzipSync(gzPayload);
  const origin = http.createServer((req, res) => {
    if (req.url.startsWith('/gzip')) {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip', 'Content-Length': gzipped.length, 'Cache-Control': 'no-store' });
      res.end(gzipped);
      return;
    }
    if (req.url.startsWith('/html')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end('<!doctype html><html><head><title>t</title></head><body><div class="hero" id="h1">hi</div></body></html>');
      return;
    }
    if (req.url.startsWith('/binreq')) {
      let n = 0;
      req.on('data', (d) => n += d.length);
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
        res.end('got ' + n + ' bytes');
      });
      return;
    }
    if (req.url.startsWith('/binresp')) {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' });
      res.end(Buffer.from([0xff, 0xfe, 0x00, 0x01, 0x80]));
      return;
    }
    res.writeHead(404); res.end('nope');
  });
  await new Promise((r) => origin.listen(originPort, '127.0.0.1', r));
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  await __dlg.install(page);
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'editor-depth-' + Date.now();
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
    for (const p of ['/gzip', '/html', '/binresp']) {
      const r = await sendViaProxy(proxy, `http://127.0.0.1:${originPort}${p}`);
      if (r.status !== 200) throw new Error('proxy fetch failed for ' + p + ': ' + r.status);
    }
    // a POST with a binary body, for the editable binary-safe hex path in the Repeater
    const binReq = Buffer.from([0xde, 0xad, 0xbe, 0xef]);
    const binRes = await sendViaProxy(proxy, `http://127.0.0.1:${originPort}/binreq`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: binReq });
    if (binRes.status !== 200) throw new Error('binary POST through the proxy failed: ' + binRes.status);
    await page.waitForTimeout(600);

    // ---- 1. gzip response is shown decompressed in Pretty --------------------------------
    await selectRow(page, '/gzip');
    const respPane = page.locator('#hd-grid .msg-pane').nth(1);
    await respPane.locator('.editor-tab[data-view="pretty"]').click();
    await page.waitForFunction(() => {
      const pane = document.querySelectorAll('#hd-grid .msg-pane')[1];
      const ta = pane && pane.querySelector('textarea.msg-textarea');
      return !!(ta && /from gzip/.test(ta.value));
    }, null, { timeout: 10000 });
    const prettyText = await respPane.locator('textarea.msg-textarea').inputValue();
    if (!/"hello": "from gzip"/.test(prettyText)) throw new Error('decompressed body not pretty-printed: ' + prettyText.slice(0, 200));
    if (!/"items": \[/.test(prettyText)) throw new Error('decompressed JSON incomplete: ' + prettyText.slice(0, 200));
    await page.screenshot({ path: path.join(SHOT_DIR, '98-pretty-gzip.png') });
    step('prettyDecompressedGzip', { shows: 'from gzip', pretty: true });

    // ---- 2. per-message Notes tab --------------------------------------------------------
    await respPane.locator('.editor-tab[data-view="notes"]').click();
    await page.waitForSelector('#msg-notes-response', { timeout: 6000 });
    const noteText = 'R78 C5 response note — ' + Date.now();
    await page.locator('#msg-notes-response').fill(noteText);
    await page.waitForFunction(() => /Saved\./.test(document.querySelector('#msg-notes-status-response')?.textContent || ''), null, { timeout: 8000 });
    step('noteSaved', { status: (await page.locator('#msg-notes-status-response').innerText()).trim() });

    // survives a reload
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#nav-tabs', { timeout: 12000 });
    await selectRow(page, '/gzip');
    const respPane2 = page.locator('#hd-grid .msg-pane').nth(1);
    await respPane2.locator('.editor-tab[data-view="notes"]').click();
    await page.waitForSelector('#msg-notes-response', { timeout: 6000 });
    const noteAfter = await page.locator('#msg-notes-response').inputValue();
    if (noteAfter !== noteText) throw new Error('note did not persist: ' + JSON.stringify(noteAfter));
    if (await page.locator('#msg-notes-request').count() > 0 && (await page.locator('#msg-notes-request').inputValue()) === noteText) {
      throw new Error('the response note leaked into the request notes');
    }
    step('notePersistsAcrossReload', { note: noteAfter.slice(0, 40) });

    // ---- 3. HTML body is syntax-highlighted ------------------------------------------------
    await selectRow(page, '/html');
    const htmlPane = page.locator('#hd-grid .msg-pane').nth(1);
    await htmlPane.locator('.editor-tab[data-view="pretty"]').click();
    await page.waitForTimeout(500);
    const hl = htmlPane.locator('.msg-highlight');
    if (!(await hl.count())) throw new Error('highlight overlay missing');
    const hlHtml = await hl.first().innerHTML();
    if (!/hl-tag/.test(hlHtml)) throw new Error('HTML body not tag-highlighted: ' + hlHtml.slice(0, 200));
    if (!/hl-attr/.test(hlHtml)) throw new Error('HTML attributes not highlighted: ' + hlHtml.slice(0, 200));
    step('htmlHighlighted', { hlTag: (hlHtml.match(/hl-tag/g) || []).length, hlAttr: (hlHtml.match(/hl-attr/g) || []).length });

    // ---- 4a. read-only Hex of a binary body shows the stored bytes -------------------------
    await selectRow(page, '/binresp');
    const binPane = page.locator('#hd-grid .msg-pane').nth(1);
    await binPane.locator('.editor-tab[data-view="hex"]').click();
    await page.waitForSelector('#hd-grid .msg-pane pre.hex-view', { timeout: 6000 });
    const dumpText = await binPane.locator('pre.hex-view').first().innerText();
    const flat = dumpText.replace(/\s+/g, ' ').toLowerCase();
    if (!/ff fe 00 01 80/.test(flat)) throw new Error('binary body bytes missing from the hex dump: ' + flat.slice(0, 200));
    step('binaryHexDump', { showsBytes: 'ff fe 00 01 80' });

    // ---- 4b. editable binary-safe hex: bytes -> Base64 body in the Repeater ----------------
    await selectRow(page, '/binreq');
    await flowCtx(page, 'repeater');
    await page.waitForSelector('#rp-grid .msg-pane', { timeout: 10000 });
    const rpReq = page.locator('#rp-grid .msg-pane').first();
    await rpReq.locator('.editor-tab[data-view="hex"]').click();
    await page.waitForSelector('#rp-grid textarea.hex-textarea', { timeout: 8000 });
    const hexHead = (await rpReq.locator('.hex-edit-head').innerText()).trim();
    if (!/BODY BYTES/i.test(hexHead)) throw new Error('binary hex editor should say it edits body bytes: ' + hexHead.slice(0, 120));
    const rpTa = rpReq.locator('textarea.hex-textarea');
    const beforeHex = (await rpTa.inputValue()).replace(/\s+/g, '');
    if (!/^deadbeef/.test(beforeHex)) throw new Error('binary request body not loaded into the hex editor: ' + beforeHex);
    await rpTa.fill('41 42 43');
    await page.waitForFunction(() => /applied to the body/.test(document.querySelector('#rp-grid .msg-pane .hex-edit-status')?.textContent || ''), null, { timeout: 6000 });
    step('binaryHexEdit', { before: beforeHex, after: (await rpTa.inputValue()).replace(/\s+/g, ''), status: (await rpReq.locator('.hex-edit-status').innerText()).trim() });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R78 C5 EDITOR SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '99-editor-depth-failure.png') }); } catch (_) {}
  } finally { await browser.close(); try { origin.close(); } catch (_) {} }
  fs.writeFileSync(path.join(SHOT_DIR, 'editor-depth-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();

// R79: the Proxy detail toolbar buttons moved into the flow row context menu. Open that menu on the
// selected (or first) history row and click the action.
async function flowCtx(page, act) {
  const sel = page.locator('#history-table tbody tr.selected').first();
  const row = (await sel.count()) ? sel : page.locator('#history-table tbody tr').first();
  await row.click({ button: 'right' });
  await page.waitForSelector(`#ctx-menu:not([hidden]) button[data-act="${act}"]`, { timeout: 6000 });
  await page.locator(`#ctx-menu button[data-act="${act}"]`).click();
  await page.waitForTimeout(350);
}
