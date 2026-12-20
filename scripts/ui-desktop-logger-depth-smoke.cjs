// Logger depth smoke: HTTP column chooser (persisted), saved filter presets (save/apply/delete,
// persisted), filtered rows intact with hidden columns; export buttons present; reload state.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __dlg = require('./lib/app-dialog.cjs'); // R79 P10 in-app dialogs
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.ORIGIN_PORT || 19329);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(200); }
function sendViaProxy(proxy, target, method = 'GET', body = '', headers = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(target);
    const req = http.request({ host: proxy.host, port: proxy.port, method, path: target, headers: { Host: u.host, Connection: 'close', ...headers, ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}) }, timeout: 12000 }, (res) => {
      let b = ''; res.on('data', (d) => b += d); res.on('end', () => resolve({ status: res.statusCode, body: b }));
    });
    req.on('error', reject); req.setTimeout(12000, () => req.destroy(new Error('timeout'))); req.end(body || '');
  });
}
(async () => {
  const origin = http.createServer((req, res) => {
    let b = ''; req.on('data', (d) => b += d); req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(`ok ${req.method} ${req.url} body=${b}`);
    });
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  await __dlg.install(page);
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'logger-depth-' + Date.now();
  const headers = async () => page.locator('#logger-table thead th').allInnerTexts();
  const rowCount = async () => page.locator('#logger-table tbody tr').count();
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
    await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/alpha?x=1`);
    await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/beta?y=2`, 'POST', 'b=2', { 'Content-Type': 'text/plain' });
    await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/gamma?z=3`);
    await page.waitForTimeout(600);
    await nav(page, 'logger');
    await page.waitForFunction(() => document.querySelectorAll('#logger-table tbody tr').length === 3, null, { timeout: 10000 });
    const h0 = await headers();
    if (h0.length !== 13 || h0[0] !== '#' || h0[1] !== 'Time' || h0[7] !== 'Query' || h0[12] !== 'Comment' || h0[5] !== 'IP') throw new Error('default Logger headers wrong: ' + JSON.stringify(h0));
    if (await page.locator('#lg-export-csv').count() !== 1 || await page.locator('#lg-export-json').count() !== 1 || await page.locator('#lg-export-har').count() !== 1 || await page.locator('#lg-columns-open').count() !== 1) throw new Error('Logger depth toolbar buttons missing');
    step('initialLogger', { rows: 3, headers: h0 });

    // ---- columns modal: hide host, query, params, comment ----
    await page.locator('#lg-columns-open').click();
    await page.waitForSelector('#lg-columns-overlay', { timeout: 5000 });
    if (await page.locator('.lg-col-toggle').count() !== 13) throw new Error('expected 13 column toggles');
    for (const col of ['query', 'params', 'host', 'comment']) {
      await page.locator(`.lg-col-toggle[data-col="${col}"]`).uncheck();
      await page.waitForFunction((c) => { const cb = document.querySelector(`.lg-col-toggle[data-col="${c}"]`); return cb && !cb.checked; }, col, { timeout: 6000 });
      await page.waitForTimeout(250);
    }
    await page.waitForFunction(() => (document.querySelector('#lg-columns-root .hint')?.textContent || '').includes('visible: 9/13'), null, { timeout: 6000 });
    const modalHint = (await page.locator('#lg-columns-root .hint').innerText()).replace(/\s+/g, ' ');
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(SHOT_DIR, '50-logger-columns-filters.png') });
    await page.locator('#lg-columns-close').click();
    await page.waitForFunction(() => !document.querySelector('#lg-columns-root'), null, { timeout: 4000 });
    const h1 = await headers();
    const wantCols = ['#', 'Time', 'Tool', 'Method', 'IP', 'Path', 'Status code', 'Length', 'Start response timer'];
    if (JSON.stringify(h1) !== JSON.stringify(wantCols)) throw new Error('hidden columns not applied: ' + JSON.stringify(h1));
    const firstRowCells = await page.locator('#logger-table tbody tr').first().locator('td').count();
    if (firstRowCells !== 9) throw new Error('row cell count != visible columns: ' + firstRowCells);
    if ((await rowCount()) !== 3) throw new Error('row count changed after hiding columns');
    const t1 = (await page.locator('#logger-table tbody').innerText()).replace(/\s+/g, ' ');
    if (t1.includes('x=1') || t1.includes('alpha?x=1')) throw new Error('hidden query column still present in row text: ' + t1.slice(0, 160));
    step('columnChooser', { before: h0.length, after: h1, modalHint, rowCells: firstRowCells });

    // ---- saved filter: POST only ----
    await page.locator('#lg-method').selectOption('POST');
    await page.waitForFunction(() => document.querySelectorAll('#logger-table tbody tr').length === 1, null, { timeout: 5000 });
    if (!(await page.locator('#logger-table tbody').innerText()).includes('beta')) throw new Error('POST filter row wrong');
    await __dlg.plan(page, { accept: true, value: 'posts-only' });
    await page.locator('#lg-preset-save').click();
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('Logger filter saved: posts-only'), null, { timeout: 8000 });
    await page.waitForFunction(() => Array.from(document.querySelectorAll('#lg-preset option')).some((o) => o.textContent === 'posts-only'), null, { timeout: 5000 });
    await page.locator('#lg-method').selectOption('GET');
    await page.waitForFunction(() => document.querySelectorAll('#logger-table tbody tr').length === 2, null, { timeout: 5000 });
    await page.locator('#lg-preset').selectOption({ label: 'posts-only' });
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('Applied Logger filter “posts-only”'), null, { timeout: 8000 });
    await page.waitForFunction(() => document.querySelectorAll('#logger-table tbody tr').length === 1 && document.querySelector('#lg-method').value === 'POST', null, { timeout: 8000 });
    if (!(await page.locator('#logger-table tbody').innerText()).includes('beta')) throw new Error('preset did not apply POST filter');
    step('savedFilterPost', { preset: 'posts-only', rows: 1, method: await page.locator('#lg-method').inputValue() });

    // ---- second preset with search query, then delete it ----
    await page.locator('#lg-method').selectOption('');
    await page.locator('#lg-search').fill('alpha');
    await page.waitForFunction(() => document.querySelectorAll('#logger-table tbody tr').length === 1 && (document.querySelector('#logger-table tbody').innerText || '').includes('alpha'), null, { timeout: 8000 });
    await __dlg.plan(page, { accept: true, value: 'alpha-search' });
    await page.locator('#lg-preset-save').click();
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('Logger filter saved: alpha-search'), null, { timeout: 8000 });
    await page.waitForFunction(() => Array.from(document.querySelectorAll('#lg-preset option')).some((o) => o.textContent === 'alpha-search'), null, { timeout: 5000 });
    await page.locator('#lg-preset').selectOption({ label: 'posts-only' });
    await page.waitForFunction(() => document.querySelectorAll('#logger-table tbody tr').length === 1 && document.querySelector('#lg-search').value === '' && document.querySelector('#lg-method').value === 'POST', null, { timeout: 8000 });
    await page.locator('#lg-preset').selectOption({ label: 'alpha-search' });
    await page.waitForFunction(() => (document.querySelector('#lg-search')?.value || '') === 'alpha' && document.querySelectorAll('#logger-table tbody tr').length === 1, null, { timeout: 8000 });
    await __dlg.plan(page, { accept: true });
    await page.locator('#lg-preset-del').click();
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('Deleted Logger filter “alpha-search”'), null, { timeout: 8000 });
    await page.waitForFunction(() => !Array.from(document.querySelectorAll('#lg-preset option')).some((o) => o.textContent === 'alpha-search'), null, { timeout: 5000 });
    step('secondPresetAndDelete', { options: await page.locator('#lg-preset option').allInnerTexts() });

    // ---- reload persistence of columns + preset ----
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 10000 });
    await nav(page, 'logger');
    await page.waitForFunction(() => document.querySelectorAll('#logger-table tbody tr').length === 3, null, { timeout: 10000 });
    const h2 = await headers();
    if (JSON.stringify(h2) !== JSON.stringify(wantCols)) throw new Error('hidden columns not persisted: ' + JSON.stringify(h2));
    await page.waitForFunction(() => Array.from(document.querySelectorAll('#lg-preset option')).some((o) => o.textContent === 'posts-only'), null, { timeout: 5000 });
    const presetOpts = await page.locator('#lg-preset option').allInnerTexts();
    if (presetOpts.some((t) => t.includes('alpha-search'))) throw new Error('deleted preset persisted: ' + JSON.stringify(presetOpts));
    await page.locator('#lg-preset').selectOption({ label: 'posts-only' });
    await page.waitForFunction(() => document.querySelectorAll('#logger-table tbody tr').length === 1 && document.querySelector('#lg-method').value === 'POST', null, { timeout: 8000 });
    step('reloadPersistence', { headers: h2, presetOptions: presetOpts, rowsAfterPreset: 1 });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('LOGGER DEPTH SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '71-logger-depth-failure.png') }); } catch (_) {}
  } finally { await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'logger-depth-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
