// HTTP history column model smoke (R78 D1).
//
// Proves, through the real UI:
//   1. an EMPTY history still renders the header row, with the default column set in Burp order
//   2. a captured flow shows the derived Extension column (and Host)
//   3. Columns… toggles a column on/off, the change persists across a reload, and unchecking every
//      column is refused
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const net = require('net');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('OK ' + n + ': ' + JSON.stringify(v)); }
function freePort() { return new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); }); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(250); }
async function openHistory(page) {
  await nav(page, 'proxy');
  await page.locator('.subtab[data-sub="history"]').click();
  await page.waitForSelector('#history-table', { timeout: 10000 });
}
const headers = async (page) => (await page.locator('#history-table thead th').allInnerTexts()).map((s) => s.trim());
function sendViaProxy(proxy, target) {
  return new Promise((resolve, reject) => {
    const u = new URL(target);
    const req = http.request({ host: proxy.host, port: proxy.port, method: 'GET', path: target, headers: { Host: u.host, Connection: 'close' }, timeout: 12000 }, (res) => {
      let b = ''; res.on('data', (d) => b += d); res.on('end', () => resolve({ status: res.statusCode, body: b }));
    });
    req.on('error', reject); req.setTimeout(12000, () => req.destroy(new Error('timeout'))); req.end();
  });
}
(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const originPort = await freePort();
  const origin = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"ok":true}');
  });
  await new Promise((r) => origin.listen(originPort, '127.0.0.1', r));
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  const projectName = 'histcols-' + Date.now();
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

    // 1) empty history still has a header row, in the documented default order
    await openHistory(page);
    await page.waitForFunction(() => document.querySelectorAll('#history-table thead th').length > 0, null, { timeout: 8000 });
    const h0 = await headers(page);
    // R79 H1: Burp's HTTP history column order (dkproxy's own Annotations column starts hidden).
    const want = ['#', 'Host', 'Method', 'URL', 'Params', 'Edited', 'Status code', 'Length', 'MIME type', 'Extension', 'TLS', 'Title', 'Notes', 'IP', 'Cookies', 'Time'];
    if (h0.join('|') !== want.join('|')) throw new Error('default history headers wrong: ' + h0.join('|'));
    const emptyRows = await page.locator('#history-table tbody tr').count();
    if (emptyRows !== 0) throw new Error('fresh project should have no history rows, got ' + emptyRows);
    step('emptyHistoryHeader', { headers: h0, rows: emptyRows });

    // 2) a captured flow fills the derived Extension column
    await sendViaProxy(proxy, `http://127.0.0.1:${originPort}/data/users.json`);
    await page.waitForTimeout(400);
    await page.locator('#history-refresh').click();
    await page.waitForFunction(() => document.querySelectorAll('#history-table tbody tr').length >= 1, null, { timeout: 10000 });
    const row = page.locator('#history-table tbody tr').first();
    const cellCount = await row.locator('td').count();
    if (cellCount !== h0.length) throw new Error(`row has ${cellCount} cells but the header has ${h0.length} columns`);
    const cells = (await row.locator('td').allInnerTexts()).map((s) => s.trim());
    const extIdx = h0.indexOf('Extension');
    const hostIdx = h0.indexOf('Host');
    if (cells[extIdx] !== 'json') throw new Error(`Extension column should read json, got "${cells[extIdx]}" (row: ${cells.join('|')})`);
    // the origin runs on an ephemeral port, so the Host column shows host:port for a non-standard port
    if (!/^127\.0\.0\.1(:\d+)?$/.test(cells[hostIdx] || '')) throw new Error(`Host column should read the origin host, got "${cells[hostIdx]}"`);
    // R79 H1b: the IP column is populated from the upstream connection (Go Flow.IP).
    const ipIdx = h0.indexOf('IP');
    if (cells[ipIdx] !== '127.0.0.1') throw new Error(`IP column should read the origin address, got "${cells[ipIdx]}" (row: ${cells.join('|')})`);
    step('derivedColumns', { cells: cellCount, extension: cells[extIdx], host: cells[hostIdx], ip: cells[ipIdx] });

    // 3) Columns… toggles TLS on, and it persists across a reload
    await page.locator('#history-columns').click();
    await page.waitForSelector('#hc-columns-root .hc-col-toggle', { timeout: 8000 });
    const offered = await page.locator('#hc-columns-root .hc-col-toggle').evaluateAll((els) => els.map((e) => e.dataset.col));
    for (const k of ['listener']) {
      if (offered.includes(k)) throw new Error(`column ${k} is offered but a flow records no such value`);
    }
    await page.locator('#hc-columns-root .hc-col-toggle[data-col="tls"]').check();
    await page.waitForFunction(() => Array.from(document.querySelectorAll('#history-table thead th')).some((th) => th.textContent.trim() === 'TLS'), null, { timeout: 8000 });
    const withTls = await headers(page);
    if (withTls.indexOf('TLS') <= withTls.indexOf('Extension')) throw new Error('TLS should sit after Extension in Burp order: ' + withTls.join('|'));
    await page.locator('#hc-columns-close').click();
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.waitForTimeout(600);
    await openHistory(page);
    await page.waitForFunction(() => document.querySelectorAll('#history-table thead th').length > 0, null, { timeout: 8000 });
    const afterReload = await headers(page);
    if (!afterReload.includes('TLS')) throw new Error('TLS column did not persist across reload: ' + afterReload.join('|'));
    step('columnTogglePersists', { before: h0.length, after: afterReload.length, added: 'TLS' });

    // 4) unchecking every column is refused
    await page.locator('#history-columns').click();
    await page.waitForSelector('#hc-columns-root .hc-col-toggle', { timeout: 8000 });
    // clicking (not uncheck()) because the app refuses the last uncheck by re-rendering the box
    // checked, which Playwright's uncheck() reports as "clicking did not change its state"
    const totalCols = await page.locator('#hc-columns-root .hc-col-toggle').count();
    for (let i = 0; i < totalCols; i++) {
      const cb = page.locator('#hc-columns-root .hc-col-toggle').nth(i);
      if (await cb.isChecked()) await cb.click();
    }
    await page.waitForFunction(() => /At least one HTTP history column must stay visible/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 6000 });
    const stillChecked = await page.locator('#hc-columns-root .hc-col-toggle:checked').count();
    if (!stillChecked) throw new Error('every column was unchecked — the refusal did not restore one');
    const stillVisible = (await headers(page)).length;
    if (!stillVisible) throw new Error('the table lost every column');
    step('refusesAllHidden', { toast: 'At least one HTTP history column must stay visible', visible: stillVisible });
    await page.locator('#hc-columns-close').click();
    await page.screenshot({ path: path.join(SHOT_DIR, 'r78d1-history-columns.png') });
  } catch (e) {
    results.errors.push(String(e && e.message || e));
    console.error('R78 D1 HISTORY COLUMNS SMOKE FAILED: ' + (e && e.message || e));
    await page.screenshot({ path: path.join(SHOT_DIR, 'r78d1-history-columns-fail.png') }).catch(() => {});
    console.log('RESULT_JSON=' + JSON.stringify(results));
    await browser.close(); origin.close();
    process.exit(1);
  }
  console.log('RESULT_JSON=' + JSON.stringify(results));
  await browser.close(); origin.close();
  process.exit(0);
})();
