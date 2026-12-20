// Comparer source filters + request/response flow picker + sync scroll smoke (R75, P1-9).
// Captured flow -> Response; Add A -> Other; Load file -> File. Filters/search narrow the
// shelf, pickers load raw requests and response bodies, and Sync scroll persists in the draft.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const net = require('net');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19246';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('âœ“ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(300); }
function freePort() { return new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); }); }
function sendViaProxy(proxy, target, method, headers, body) {
  return new Promise((resolve, reject) => {
    const u = new URL(target);
    const req = http.request({ host: proxy.host, port: proxy.port, method: method || 'GET', path: target, headers: Object.assign({ Host: u.host, Connection: 'close' }, headers || {}), timeout: 12000 }, (res) => {
      let b = ''; res.on('data', (d) => b += d); res.on('end', () => resolve({ status: res.statusCode, body: b }));
    });
    req.on('error', reject); req.setTimeout(12000, () => req.destroy(new Error('timeout')));
    if (body) req.write(body); req.end();
  });
}
async function newProject(page, name) {
  await page.locator('#project-btn').click();
  await page.waitForSelector('#new-project-name', { timeout: 5000 });
  await page.locator('#new-project-name').fill(name);
  await page.locator('#btn-new-project').click();
  await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, name, { timeout: 12000 });
  await page.waitForTimeout(650);
}
(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const originPort = await freePort();
  const RESP_A = JSON.stringify({ side: 'A', v: 1 });
  const RESP_B = JSON.stringify({ side: 'B', v: 2 });
  const REQ_BODY = '{"seed":"request-body"}';
  const origin = http.createServer((req, res) => {
    let b = ''; req.on('data', (d) => b += d);
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(req.url.includes('/second') ? RESP_B : RESP_A);
    });
  });
  await new Promise((r) => origin.listen(originPort, '127.0.0.1', r));
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'cmp-source-' + Date.now();
  const itemCount = () => page.locator('#cmp-items .cmp-item').count();
  const filterCount = async (source) => (await page.locator(`.cmp-source-filter[data-cmp-source="${source}"] .cmp-source-count`).innerText()).trim();
  const selectSource = async (source) => { await page.locator(`.cmp-source-filter[data-cmp-source="${source}"]`).click(); await page.waitForTimeout(120); };
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await newProject(page, projectName);
    const proxyText = (await page.locator('#proxy-addr-text').innerText()).trim();
    const [ph, pp] = proxyText.split(':');
    const proxy = { host: ph || '127.0.0.1', port: Number(pp || 8080) };
    await sendViaProxy(proxy, `http://127.0.0.1:${originPort}/api/source-req?x=1`, 'POST', { 'Content-Type': 'application/json', 'X-Compare': 'yes' }, REQ_BODY);
    await sendViaProxy(proxy, `http://127.0.0.1:${originPort}/api/second`, 'GET', { 'X-Compare': 'no' });
    await page.waitForTimeout(800);

    await nav(page, 'proxy');
    if (await page.locator('.subtab[data-sub="history"]').count()) await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 12000 });
    const flowRow = page.locator('#history-table tbody tr').filter({ hasText: '/api/source-req' }).first();
    if (await flowRow.count() !== 1) throw new Error('captured POST flow not found in HTTP history');
    await flowRow.click();
    await flowCtx(page, 'comparer');
    await page.waitForSelector('#cmp-shelf', { timeout: 10000 });
    await page.waitForFunction(() => document.querySelectorAll('#cmp-items .cmp-item').length === 1, null, { timeout: 8000 });
    if ((await page.locator('#cmp-items .cmp-src-badge').first().textContent()).trim() !== 'Response') throw new Error('flow response item should carry a Response badge');
    if (await filterCount('all') !== '1' || await filterCount('response') !== '1' || await filterCount('other') !== '0') throw new Error('counts after Send to Comparer wrong');
    step('flowClassifiedResponse', { badges: await page.locator('#cmp-items .cmp-src-badge').evaluateAll((els) => els.map((e) => e.textContent.trim())), counts: { all: await filterCount('all'), response: await filterCount('response') } });

    await page.locator('#cmp-left').fill('alpha line\nbeta line\ngamma line');
    await page.locator('#cmp-item-add-a').click();
    await page.waitForFunction(() => document.querySelectorAll('#cmp-items .cmp-item').length === 2, null, { timeout: 5000 });
    await page.locator('#cmp-file-input').setInputFiles({ name: 'cmp-source-file.txt', mimeType: 'text/plain', buffer: Buffer.from('file alpha\nfile beta\n') });
    await page.waitForFunction(() => document.querySelectorAll('#cmp-items .cmp-item').length === 3, null, { timeout: 5000 });
    const badges = await page.locator('#cmp-items .cmp-src-badge').evaluateAll((els) => els.map((e) => e.textContent.trim()));
    if (badges.join(',') !== 'Response,Other,File') throw new Error('source badges wrong: ' + JSON.stringify(badges));
    if (await filterCount('all') !== '3' || await filterCount('request') !== '0' || await filterCount('response') !== '1' || await filterCount('file') !== '1' || await filterCount('other') !== '1') throw new Error('source counts wrong after adding items');
    step('shelfSources', { badges, counts: { all: 3, request: 0, response: 1, file: 1, other: 1 } });

    await selectSource('response');
    if (await itemCount() !== 1 || !(await page.locator('#cmp-items .cmp-item').innerText()).includes('whole response')) throw new Error('Responses filter did not show only the captured response');
    await selectSource('request');
    if (await itemCount() !== 0 || !(await page.locator('#cmp-items .cmp-shelf-empty').innerText()).includes('source Request')) throw new Error('Requests filter should show its empty state');
    await selectSource('file');
    if (await itemCount() !== 1 || !(await page.locator('#cmp-items .cmp-item').innerText()).includes('File: cmp-source-file.txt')) throw new Error('Files filter did not show the loaded file');
    await selectSource('other');
    if (await itemCount() !== 1 || !(await page.locator('#cmp-items .cmp-item').innerText()).includes('A: alpha line')) throw new Error('Other filter did not show the Add A item');
    await selectSource('all');
    await page.locator('#cmp-item-search').fill('cmp-source-file');
    await page.waitForFunction(() => document.querySelectorAll('#cmp-items .cmp-item').length === 1, null, { timeout: 4000 });
    if (!(await page.locator('#cmp-items .cmp-item').innerText()).includes('File: cmp-source-file.txt')) throw new Error('text filter did not match the file item');
    await page.locator('#cmp-item-search').fill('');
    await page.waitForFunction(() => document.querySelectorAll('#cmp-items .cmp-item').length === 3, null, { timeout: 4000 });
    step('filtersAndSearch', { responseOnly: true, requestEmptyState: true, fileOnly: true, otherOnly: true, searchNarrowed: true });

    await page.waitForFunction(() => [...document.querySelectorAll('#cmp-left-flow option')].some((o) => o.value.endsWith(':request') && o.textContent.includes('/api/source-req')), null, { timeout: 10000 });
    const reqOpt = await page.locator('#cmp-left-flow option').evaluateAll((opts) => { const o = opts.find((x) => x.value.endsWith(':request') && x.textContent.includes('/api/source-req')); return o ? o.value : ''; });
    if (!reqOpt) throw new Error('captured request option not found');
    await page.locator('#cmp-left-flow').selectOption(reqOpt);
    await page.waitForFunction(() => document.querySelector('#cmp-left')?.value.startsWith('POST /api/source-req?x=1'), null, { timeout: 6000 });
    const loadedReq = await page.locator('#cmp-left').inputValue();
    if (!loadedReq.includes(`Host: 127.0.0.1:${originPort}`) || !loadedReq.includes(REQ_BODY) || !/HTTP\/1\.1/.test(loadedReq.split('\n')[0])) throw new Error('raw request picker text wrong: ' + loadedReq.slice(0, 280));
    const respOpt = await page.locator('#cmp-right-flow option').evaluateAll((opts) => { const o = opts.find((x) => x.value.endsWith(':response') && x.textContent.includes('/api/second')); return o ? o.value : ''; });
    if (!respOpt) throw new Error('captured response option for /api/second not found');
    await page.locator('#cmp-right-flow').selectOption(respOpt);
    await page.waitForFunction((want) => document.querySelector('#cmp-right')?.value === want, RESP_B, { timeout: 6000 });
    step('flowPickers', { requestStart: loadedReq.split('\n')[0], requestBodyLoaded: true, responseBody: RESP_B });

    const longA = Array.from({ length: 90 }, (_, i) => 'A line ' + i + ' â€” alpha content for scrolling').join('\n');
    const longB = Array.from({ length: 90 }, (_, i) => 'B line ' + i + ' â€” bravo content for scrolling').join('\n');
    await page.locator('#cmp-left').fill(longA);
    await page.locator('#cmp-right').fill(longB);
    await page.locator('#cmp-sync-scroll').check();
    await page.waitForTimeout(800);
    const synced = await page.evaluate(() => {
      const l = document.querySelector('#cmp-left'), r = document.querySelector('#cmp-right');
      const lmax = l.scrollHeight - l.clientHeight;
      l.scrollTop = Math.round(lmax * 0.6);
      l.dispatchEvent(new Event('scroll'));
      return { leftMax: lmax };
    });
    await page.waitForTimeout(120);
    const syncedAfter = await page.evaluate(() => { const l = document.querySelector('#cmp-left'), r = document.querySelector('#cmp-right'); return { leftTop: l.scrollTop, leftMax: l.scrollHeight - l.clientHeight, rightTop: r.scrollTop, rightMax: r.scrollHeight - r.clientHeight }; });
    if (synced.leftMax <= 0 || syncedAfter.leftMax <= 0 || syncedAfter.rightMax <= 0 || syncedAfter.rightTop <= 0) throw new Error('sync scroll did not move B: ' + JSON.stringify(syncedAfter));
    const leftRatio = syncedAfter.leftTop / syncedAfter.leftMax;
    const rightRatio = syncedAfter.rightTop / syncedAfter.rightMax;
    if (Math.abs(leftRatio - rightRatio) > 0.06) throw new Error(`sync scroll ratio mismatch: A=${leftRatio.toFixed(2)} B=${rightRatio.toFixed(2)}`);
    step('syncScrollMovesBoth', { leftRatio: Number(leftRatio.toFixed(2)), rightRatio: Number(rightRatio.toFixed(2)) });
    await page.screenshot({ path: path.join(SHOT_DIR, 'r75-comparer-source-filter.png') });

    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#nav-tabs', { timeout: 12000 });
    await nav(page, 'comparer');
    await page.waitForSelector('#cmp-sync-scroll', { timeout: 10000 });
    await page.waitForFunction(() => document.querySelector('#cmp-sync-scroll')?.checked === true, null, { timeout: 9000 });
    await page.waitForFunction(() => document.querySelectorAll('#cmp-items .cmp-item').length === 3, null, { timeout: 9000 });
    if (await filterCount('response') !== '1' || await filterCount('file') !== '1' || await filterCount('other') !== '1') throw new Error('source counts did not survive reload');
    if (await page.locator('#cmp-left').inputValue() !== longA || await page.locator('#cmp-right').inputValue() !== longB) throw new Error('draft text not restored for sync-scroll check');
    step('syncAndSourcesPersist', { syncChecked: true, countsRestored: true, draftRestored: true });

    await page.locator('#cmp-sync-scroll').uncheck();
    const noSync = await page.evaluate(() => {
      const l = document.querySelector('#cmp-left'), r = document.querySelector('#cmp-right');
      r.scrollTop = 0;
      const lmax = l.scrollHeight - l.clientHeight;
      l.scrollTop = Math.round(lmax * 0.8);
      l.dispatchEvent(new Event('scroll'));
      return { leftTop: l.scrollTop, rightTop: r.scrollTop };
    });
    await page.waitForTimeout(120);
    if (noSync.leftTop <= 0 || noSync.rightTop !== 0) throw new Error('unchecked Sync scroll still linked the panes: ' + JSON.stringify(noSync));
    step('syncOff', { leftMoved: noSync.leftTop, rightStayed: noSync.rightTop });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('COMPARER SOURCE FILTER SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r75-comparer-source-filter-failure.png') }); } catch (_) {}
  } finally { await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'comparer-source-filter-smoke-result.json'), JSON.stringify(results, null, 2));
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
