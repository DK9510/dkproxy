// R55 smoke (new feature only) — Proxy → HTTP history filter parity:
//   MIME type, status class, only-parameterized, only-with-responses, annotated (note/highlight),
//   search regex / case-sensitive / negate (client-side across URL/headers/body/notes),
//   filter on/off, "No items match" empty state with Clear filters, localStorage persistence.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.R55_ORIGIN_PORT || 19631);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(300); }
function sendViaProxy(proxy, method, target, headers, body) {
  return new Promise((resolve, reject) => {
    const u = new URL(target);
    const req = http.request({ host: proxy.host, port: proxy.port, method, path: target, headers: Object.assign({ Host: u.host, Connection: 'close' }, headers || {}), timeout: 12000 }, (res) => {
      let b = ''; res.on('data', (d) => b += d); res.on('end', () => resolve({ status: res.statusCode, body: b }));
    });
    req.on('error', reject); req.setTimeout(12000, () => req.destroy(new Error('timeout'))); if (body) req.write(body); req.end();
  });
}
async function rows(page) {
  return page.evaluate(() => Array.from(document.querySelectorAll('#history-table tbody tr')).map((tr) => tr.innerText.replace(/\s+/g, ' ').trim()));
}
async function waitRows(page, n) {
  await page.waitForFunction((n) => document.querySelectorAll('#history-table tbody tr').length === n, n, { timeout: 7000 });
  await page.waitForTimeout(150);
}
async function summary(page) { return (await page.locator('#history-filter-summary').innerText()).trim(); }
async function typeSearch(page, text) {
  await page.locator('#history-search').fill(text);
  await page.waitForTimeout(500);
}
(async () => {
  const origin = http.createServer((req, res) => {
    if (req.url.startsWith('/beta-json')) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end('{"ok":false,"reason":"Missing Widget"}'); return; }
    if (req.url.startsWith('/gamma-image')) { res.writeHead(500, { 'Content-Type': 'image/png' }); res.end(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x01, 0x02])); return; }
    if (req.url.startsWith('/delta-html')) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end('<html><body><h1>Hello DELTA</h1><p id="marker">unique-token-xyz</p></body></html>'); return; }
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('ALPHA plain body ' + req.method + ' ' + req.url);
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  const page = await context.newPage();
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'r55-' + Date.now();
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
    const base = `http://127.0.0.1:${ORIGIN_PORT}`;
    const s1 = await sendViaProxy(proxy, 'GET', base + '/alpha-text');
    const s2 = await sendViaProxy(proxy, 'POST', base + '/beta-json', { 'Content-Type': 'application/json' }, '{"name":"widget","count":2}');
    const s3 = await sendViaProxy(proxy, 'GET', base + '/gamma-image');
    const s4 = await sendViaProxy(proxy, 'GET', base + '/delta-html?page=2');
    if (![s1, s2, s3, s4].every((x) => x.status >= 200)) throw new Error('seed failed');
    await page.waitForTimeout(600);

    // 1) all 4 visible, new controls present
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 10000 });
    await waitRows(page, 4);
    for (const id of ['#history-mime', '#history-status', '#history-params-only', '#history-has-response', '#history-annotated', '#history-search-regex', '#history-search-case', '#history-search-negate', '#history-filter-enabled']) if (!(await page.locator(id).count())) throw new Error('missing control ' + id);
    const mimeOpts = (await page.locator('#history-mime option').allInnerTexts()).map((x) => x.trim());
    if (JSON.stringify(mimeOpts) !== JSON.stringify(['All MIME types', 'HTML', 'Script', 'XML', 'JSON', 'Other text', 'Images', 'Other binary'])) throw new Error('mime options wrong: ' + JSON.stringify(mimeOpts));
    const statusOpts = (await page.locator('#history-status option').allInnerTexts()).map((x) => x.trim());
    if (JSON.stringify(statusOpts) !== JSON.stringify(['All status codes', '2xx', '3xx', '4xx', '5xx'])) throw new Error('status options wrong: ' + JSON.stringify(statusOpts));
    let r = await rows(page);
    if (r.length !== 4 || !r.some((x) => x.includes('/beta-json')) || !r.some((x) => x.includes('/delta-html'))) throw new Error('expected 4 seeded rows: ' + JSON.stringify(r));
    step('controlsAndSeed', { rows: 4, mimeOptions: mimeOpts, statusOptions: statusOpts });

    // 2) MIME filter
    await page.locator('#history-mime').selectOption('json');
    await waitRows(page, 1);
    r = await rows(page);
    if (!r[0].includes('/beta-json')) throw new Error('MIME json filter wrong: ' + JSON.stringify(r));
    if (!(await summary(page)).includes('MIME json')) throw new Error('summary missing MIME: ' + await summary(page));
    await page.locator('#history-mime').selectOption('text');
    await waitRows(page, 1);
    r = await rows(page);
    if (!r[0].includes('/alpha-text')) throw new Error('MIME text filter should match alpha-text: ' + JSON.stringify(r));
    step('mimeFilter', { json: 'GET /beta-json', text: 'GET /alpha-text' });

    // 3) status class filter
    await page.locator('#history-mime').selectOption('');
    await page.locator('#history-status').selectOption('4');
    await waitRows(page, 1);
    r = await rows(page);
    if (!r[0].includes('404') || !r[0].includes('/beta-json')) throw new Error('status 4xx filter wrong: ' + JSON.stringify(r));
    await page.locator('#history-status').selectOption('5');
    await waitRows(page, 1);
    r = await rows(page);
    if (!r[0].includes('500') || !r[0].includes('/gamma-image')) throw new Error('status 5xx filter wrong: ' + JSON.stringify(r));
    await page.locator('#history-status').selectOption('2');
    await waitRows(page, 2);
    step('statusFilter', { '4xx': '404 /beta-json', '5xx': '500 /gamma-image', '2xx': 2 });

    // 4) only parameterized + only with responses
    await page.locator('#history-status').selectOption('');
    await page.locator('#history-params-only').check();
    await waitRows(page, 2); // POST json body + GET with ?page=2
    r = await rows(page);
    if (!r.some((x) => x.includes('/beta-json')) || !r.some((x) => x.includes('/delta-html'))) throw new Error('only-parameterized wrong: ' + JSON.stringify(r));
    await page.locator('#history-params-only').uncheck();
    await page.locator('#history-has-response').check();
    await waitRows(page, 4);
    if (!(await summary(page)).includes('only with responses')) throw new Error('summary missing only-with-responses');
    await page.locator('#history-has-response').uncheck();
    step('paramsAndResponse', { parameterized: 2, withResponses: 4 });

    // 5) annotated only (add a note to delta-html)
    const deltaRow = page.locator('#history-table tbody tr').filter({ hasText: '/delta-html' });
    await deltaRow.click();
    await page.waitForFunction(() => (document.querySelector('#history-detail')?.innerText || '').includes('/delta-html'), null, { timeout: 8000 });
    await page.waitForSelector('#hd-note', { timeout: 8000 });
    await page.waitForTimeout(400);
    await page.locator('#hd-note').fill('R55 annotated flow — unique-note-abc');
    await page.locator('#hd-save-meta').click();
    await page.waitForFunction(() => /Saved/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 6000 });
    await page.waitForTimeout(400);
    await page.locator('#history-annotated').check();
    await waitRows(page, 1);
    r = await rows(page);
    if (!r[0].includes('/delta-html')) throw new Error('annotated filter wrong: ' + JSON.stringify(r));
    if (!(await summary(page)).includes('annotated only')) throw new Error('summary missing annotated');
    await page.locator('#history-annotated').uncheck();
    await waitRows(page, 4);
    step('annotatedFilter', { annotated: 1, noteSaved: true });

    // 6) search: case-insensitive literal, case-sensitive, regex, negate
    await typeSearch(page, 'WIDGET');
    await waitRows(page, 1);
    r = await rows(page);
    if (!r[0].includes('/beta-json')) throw new Error('literal search "WIDGET" should match JSON body/response: ' + JSON.stringify(r));
    await page.locator('#history-search-case').check();
    await page.waitForTimeout(300);
    const emptyTxt = await page.locator('#history-table-wrap').innerText();
    if (!/No items match the current filter/.test(emptyTxt)) throw new Error('case-sensitive should give empty-state message: ' + emptyTxt.slice(0, 120));
    await page.locator('#history-search-case').uncheck();
    await typeSearch(page, 'unique-token-xyz');
    await waitRows(page, 1);
    r = await rows(page);
    if (!r[0].includes('/delta-html')) throw new Error('search in HTML body wrong: ' + JSON.stringify(r));
    await page.locator('#history-search-regex').check();
    await typeSearch(page, '(beta|gamma)-');
    await waitRows(page, 2);
    r = await rows(page);
    const paths = r.join(' ');
    if (!paths.includes('/beta-json') || !paths.includes('/gamma-image')) throw new Error('regex search should match beta-json and gamma-image: ' + paths);
    // regex + negate → NOT (beta|gamma)- → alpha-text + delta-html
    await page.locator('#history-search-negate').check();
    await waitRows(page, 2);
    r = await rows(page);
    if (r.some((x) => x.includes('/beta-json') || x.includes('/gamma-image'))) throw new Error('regex negate should exclude beta/gamma: ' + JSON.stringify(r));
    if (!r.some((x) => x.includes('/alpha-text')) || !r.some((x) => x.includes('/delta-html'))) throw new Error('regex negate should keep alpha-text+delta-html: ' + JSON.stringify(r));
    // plain negate: NOT alpha → 3 rows (beta-json, gamma-image, delta-html)
    await page.locator('#history-search-regex').uncheck();
    await typeSearch(page, 'alpha');
    await waitRows(page, 3);
    r = await rows(page);
    if (r.some((x) => x.includes('/alpha-text'))) throw new Error('negate search should exclude alpha-text: ' + JSON.stringify(r));
    step('searchFlags', { literalBody: 'widget → 1 (beta-json)', caseSensitiveNoMatch: true, bodySearch: 'unique-token-xyz → delta-html', regex: 'beta-(json|image) → 2', regexNegate: 'NOT beta-(json|image) → alpha-text+delta-html', negate: 'NOT alpha → 3 rows' });
    // reset search fully
    await page.locator('#history-search-negate').uncheck();
    await page.locator('#history-search-regex').uncheck();
    await typeSearch(page, '');
    await waitRows(page, 4);

    // 7) Filter on/off toggle: set MIME json, then turn filter off → all 4, summary "filter off"; on → 1
    await page.locator('#history-mime').selectOption('json');
    await waitRows(page, 1);
    await page.locator('#history-filter-enabled').uncheck();
    await waitRows(page, 4);
    if (!(await summary(page)).startsWith('Filter settings: filter off')) throw new Error('summary filter off wrong: ' + await summary(page));
    await page.locator('#history-filter-enabled').check();
    await waitRows(page, 1);

    // 8) reload → filters persist (MIME json active) + applied
    const saved = await page.evaluate(() => localStorage.getItem('dkproxy.historyFilter.v1'));
    if (!saved || JSON.parse(saved).historyMime !== 'json') throw new Error('filter not saved to localStorage: ' + saved);
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 10000 });
    await page.waitForTimeout(900);
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 10000 });
    await waitRows(page, 1);
    if ((await page.locator('#history-mime').inputValue()) !== 'json') throw new Error('MIME select not restored after reload');
    step('persistence', { localStorage: JSON.parse(saved), restoredFilter: 'MIME json', rowsAfterReload: 1 });

    // 9) Clear filters button from filtered empty state
    await page.locator('#history-mime').selectOption('');
    await typeSearch(page, 'no-such-thing-zzz');
    await page.waitForFunction(() => /No items match the current filter/.test(document.querySelector('#history-table-wrap')?.innerText || ''), null, { timeout: 6000 });
    await page.screenshot({ path: path.join(SHOT_DIR, 'r55-history-filter-empty.png') });
    await page.locator('#history-reset-filters').click();
    await waitRows(page, 4);
    if ((await page.locator('#history-search').inputValue()) !== '') throw new Error('clear filters did not clear search');
    step('clearFilters', { resetTo: 4, searchCleared: true });

    // screenshot of filters in action (MIME + status + search)
    await page.locator('#history-mime').selectOption('json');
    await waitRows(page, 1);
    await page.screenshot({ path: path.join(SHOT_DIR, 'r55-history-filter-json.png') });
    await page.locator('#history-reset-filters').count();

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R55 SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r55-failure.png') }); } catch (_) {}
  } finally { await context.close(); await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'r55-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
