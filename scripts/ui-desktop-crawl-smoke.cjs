// Target → Crawl paths smoke: discover links / quoted paths from captured responses, fetch
// unrequested paths as crawler flows (discovering further paths), site map/logger integration,
// Send to Repeater, reload persistence.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.ORIGIN_PORT || 19320);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(200); }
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
  const hits = {};
  const origin = http.createServer((req, res) => {
    const u = new URL(req.url, `http://127.0.0.1:${ORIGIN_PORT}`);
    const key = u.pathname + u.search;
    hits[key] = (hits[key] || 0) + 1;
    if (u.pathname === '/page') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<html><body><a href="/about">About</a> <a href="relative-link">Rel</a> <a href="https://external.example/x">Ext</a> <script src="/static/app.js"></script> <form action="/search?q=hello"></form> <div data-url="/from-data"></div><script>fetch("/api/items?limit=2")</script></body></html>`);
      return;
    }
    if (u.pathname === '/static/app.js') { res.writeHead(200, { 'Content-Type': 'application/javascript' }); res.end(`const u="/api/from-js"; fetch('/api/items?limit=2');`); return; }
    if (u.pathname === '/about') { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<html><body><a href="/deep-link">Deep</a></body></html>'); return; }
    if (u.pathname === '/api/items') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"items":[1,2]}'); return; }
    res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('ok ' + key);
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'crawl-' + Date.now();
  const crawlPaths = async () => page.locator('#crawl-table tbody tr').evaluateAll((rows) => rows.map((r) => r.dataset.path));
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
    await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/page`);
    await page.waitForTimeout(600);

    // ---- discover from captured /page ----
    await nav(page, 'target');
    await page.locator('#tg-view-crawl').click();
    await page.waitForSelector('#crawl-table tbody tr', { timeout: 12000 });
    await page.waitForFunction(() => document.querySelector('#tc-summary')?.textContent.includes('discovered'), null, { timeout: 8000 });
    const initial = await crawlPaths();
    for (const want of ['/about', '/relative-link', '/static/app.js', '/search?q=hello', '/from-data', '/api/items?limit=2']) {
      if (!initial.includes(want)) throw new Error('discovered path missing: ' + want + ' (got ' + JSON.stringify(initial) + ')');
    }
    if (initial.includes('/api/from-js') || initial.includes('/deep-link')) throw new Error('second-level paths should not be discovered yet: ' + JSON.stringify(initial));
    const tableText = await page.locator('#crawl-table tbody').innerText();
    if (tableText.includes('external.example')) throw new Error('external link should be ignored');
    const sum0 = (await page.locator('#tc-summary').innerText()).replace(/\s+/g, ' ');
    if (!/6 discovered · 0 requested · 6 not requested/.test(sum0)) throw new Error('initial crawl summary wrong: ' + sum0);
    if (!(await page.locator('#tc-fetch').innerText()).includes('Fetch unrequested (6)')) throw new Error('fetch button count wrong');
    for (const p of Object.keys(hits)) if (p !== '/page') throw new Error('crawl discovery should not fetch yet: ' + p);
    step('discovered', { paths: initial, summary: sum0, externalIgnored: true });

    // ---- first fetch: 6 unrequested paths; app.js and about reveal more paths ----
    await page.locator('#tc-fetch').click();
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('Crawl fetched 6 path(s)'), null, { timeout: 15000 });
    await page.waitForFunction(() => document.querySelector('#crawl-table tbody tr[data-path="/api/from-js"]') !== null, null, { timeout: 10000 });
    const after1 = await crawlPaths();
    for (const want of ['/api/from-js', '/deep-link']) if (!after1.includes(want)) throw new Error('second-level path not discovered after fetch: ' + want);
    const sum1 = (await page.locator('#tc-summary').innerText()).replace(/\s+/g, ' ');
    if (!/8 discovered · 6 requested · 2 not requested/.test(sum1)) throw new Error('summary after first fetch wrong: ' + sum1);
    for (const p of ['/about', '/relative-link', '/static/app.js', '/search?q=hello', '/from-data', '/api/items?limit=2']) {
      if (hits[p] !== 1) throw new Error('expected 1 hit for ' + p + ', got ' + hits[p]);
    }
    await page.screenshot({ path: path.join(SHOT_DIR, '41-target-crawl-paths.png') });
    step('firstFetch', { summary: sum1, newPaths: ['/api/from-js', '/deep-link'], hits: hits });

    // ---- second fetch: /api/from-js + /deep-link ----
    await page.waitForFunction(() => (document.querySelector('#tc-fetch')?.textContent || '').includes('Fetch unrequested (2)'), null, { timeout: 6000 });
    await page.locator('#tc-fetch').click();
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('Crawl fetched 2 path(s)'), null, { timeout: 12000 });
    await page.waitForFunction(() => document.querySelector('#tc-fetch')?.disabled === true, null, { timeout: 8000 });
    const sum2 = (await page.locator('#tc-summary').innerText()).replace(/\s+/g, ' ');
    if (!/8 discovered · 8 requested · 0 not requested/.test(sum2)) throw new Error('summary after second fetch wrong: ' + sum2);
    if (hits['/api/from-js'] !== 1 || hits['/deep-link'] !== 1) throw new Error('second-level paths were not fetched');
    step('secondFetch', { summary: sum2, hits: hits });

    // ---- site map now includes crawled paths ----
    await page.locator('#tg-view-url').click();
    await page.waitForSelector('#tg-tree .target-node', { timeout: 10000 });
    await page.waitForTimeout(300);
    const tree = (await page.locator('#tg-tree').innerText()).replace(/\s+/g, ' ');
    for (const want of ['about', 'static', 'api', 'deep-link']) if (!tree.includes(want)) throw new Error('crawled path missing from site map: ' + want);
    step('siteMapIntegration', { treeHasCrawled: true });

    // ---- Send to Repeater from crawl row ----
    await page.locator('#tg-view-crawl').click();
    await page.waitForSelector('#crawl-table tbody tr', { timeout: 10000 });
    await page.locator('#crawl-table tbody tr[data-path="/api/from-js"] .tc-rep').click();
    await page.waitForFunction(() => document.querySelector('#nav-tabs .nav-tab[data-tab="repeater"]')?.classList.contains('active'), null, { timeout: 8000 });
    await page.waitForSelector('#rp-host', { timeout: 8000 });
    const rpHost = await page.locator('#rp-host').inputValue();
    const rpPath = await page.locator('#rp-grid .msg-pane').first().locator('textarea').first().inputValue();
    if (rpHost !== '127.0.0.1' || !rpPath.includes('/api/from-js')) throw new Error('Send to Repeater did not prefill: ' + rpHost + ' ' + rpPath.slice(0, 80));
    step('sendToRepeater', { host: rpHost, requestLine: rpPath.split('\n')[0] });

    // ---- Logger: crawler tool filter + badge ----
    await nav(page, 'logger');
    await page.waitForSelector('#lg-tool option[value="crawler"]', { state: 'attached', timeout: 8000 });
    await page.locator('#lg-tool').selectOption('crawler');
    await page.waitForFunction(() => { const rows = document.querySelectorAll('#logger-table tbody tr'); return rows.length >= 8; }, null, { timeout: 10000 });
    const lgRows = await page.locator('#logger-table tbody tr').count();
    const lgText = (await page.locator('#logger-table tbody').innerText()).replace(/\s+/g, ' ');
    if (lgRows !== 8 || !lgText.includes('crawler') || !lgText.includes('/api/from-js')) throw new Error('Logger crawler filter wrong: rows=' + lgRows + ' ' + lgText.slice(0, 200));
    step('loggerCrawler', { rows: lgRows, preview: lgText.slice(0, 140) });

    // ---- reload persistence ----
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    if ((await page.locator('#project-name').innerText()).trim() !== projectName) throw new Error('project not reopened');
    await nav(page, 'target');
    await page.locator('#tg-view-crawl').click();
    await page.waitForSelector('#crawl-table tbody tr', { timeout: 12000 });
    await page.waitForTimeout(400);
    const sumAfter = (await page.locator('#tc-summary').innerText()).replace(/\s+/g, ' ');
    if (!/8 discovered · 8 requested · 0 not requested/.test(sumAfter)) throw new Error('crawl requested state not persisted: ' + sumAfter);
    if (!(await page.locator('#tc-fetch').isDisabled())) throw new Error('fetch button should be disabled when all requested');
    step('reloadPersistence', { summary: sumAfter, fetchDisabled: true });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('CRAWL SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '80-crawl-failure.png') }); } catch (_) {}
  } finally { await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'crawl-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
