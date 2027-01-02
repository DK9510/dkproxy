// R79 P76 smoke — HTTP history / Logger paging on a project with far more flows than one page.
//
// The store hands out at most 2,000 rows per call (store.listFlows clamps limit) and the UI used to
// ask for 1,000 once and never again: on a 33 000-flow project the table showed the newest 1 000
// rows and the older requests were unreachable — reported as "history only shows the last 1-2k
// requests, older removed". The tables now say how much of the history they show and read the next
// page from the database on Load older.
//
// What is measured here:
//   1. A project whose DB holds 2,500 proxy flows shows "Showing newest 1,000 of 2,500 row(s)" and
//      1,000 table rows, with a Load older button.
//   2. Clicking Load older twice walks to 2,000 then 2,500 rows; the button disappears at the end.
//   3. The newest row is the most recent one and the oldest row still holds its own id/url (the
//      rows come from the database, not from a synthetic fixture).
//   4. Logger HTTP does the same: newest 1,000 of 2,500 → Load older → 2,000.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __dlg = require('./lib/app-dialog.cjs');
const fs = require('fs');
const path = require('path');
const http = require('http');
const { DatabaseSync } = require('node:sqlite');

const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }

const SEED = 2500;

function appDataDir() {
  const base = process.env.APPDATA || (process.env.HOME ? path.join(process.env.HOME, 'AppData', 'Roaming') : '');
  if (!base) throw new Error('APPDATA is not set — the smoke needs it to find the project database');
  return base;
}

(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const originHits = [];
  const origin = http.createServer((req, res) => {
    originHits.push(req.url);
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('paging seed ok');
  });
  await new Promise((r) => origin.listen(0, '127.0.0.1', r));
  const oport = origin.address().port;

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') results.errors.push('console: ' + m.text()); });
  await __dlg.install(page, { accept: true });
  const projectName = 'rpaging-' + Date.now();

  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(500);

    // ---- 0. one real request through the proxy so the DB has a genuine row, then flood the table ----
    const proxyText = (await page.locator('#proxy-addr-text').innerText()).trim();
    const m = proxyText.match(/(\d+\.\d+\.\d+\.\d+|localhost):(\d+)/);
    if (!m) throw new Error('could not read the proxy address: ' + proxyText);
    const proxyPort = Number(m[2]);
    await new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: proxyPort, method: 'GET', path: `http://127.0.0.1:${oport}/seed-real`, headers: { Host: `127.0.0.1:${oport}` } }, (res) => {
        res.resume(); res.on('end', resolve);
      });
      req.on('error', reject);
      req.end();
    });
    await page.waitForTimeout(500);

    const dbPath = path.join(appDataDir(), 'dkproxy', 'projects', projectName, 'dkproxy.db');
    if (!fs.existsSync(dbPath)) throw new Error('project DB not found: ' + dbPath);
    const db = new DatabaseSync(dbPath);
    db.exec('PRAGMA busy_timeout=6000');
    const seedRow = db.prepare("SELECT * FROM flows WHERE source='proxy' ORDER BY id DESC LIMIT 1").get();
    if (!seedRow) throw new Error('the proxy seed did not land in the project DB');
    const insert = db.prepare(`INSERT INTO flows (source, started_at, duration_ms, scheme, host, port, ip, method, path, http_version, status, mime, url, note, highlight, in_scope, edited, error, has_response, request_json, response_json, in_logger)
      VALUES ('proxy', ?, 5, 'http', 'paging.test', 80, '127.0.0.1', 'GET', ?, 'HTTP/1.1', 200, 'text/plain', ?, '', '', 1, 0, '', 1, ?, ?, 1)`);
    const reqJson = JSON.stringify({ Headers: [{ Name: 'Host', Value: 'paging.test' }], BodyText: '', BodyBase64: '' });
    const respJson = JSON.stringify({ Status: 200, Headers: [{ Name: 'Content-Type', Value: 'text/plain' }], BodyText: 'seed', BodyBase64: '' });
    db.exec('BEGIN');
    const base = Date.now();
    for (let i = 0; i < SEED - 1; i++) {
      insert.run(base + i, '/paged/' + i, `http://paging.test/paged/${i}`, reqJson, respJson);
    }
    db.exec('COMMIT');
    const dbCount = db.prepare("SELECT COUNT(*) AS n, MIN(id) AS lo, MAX(id) AS hi FROM flows WHERE source='proxy'").get();
    db.close();
    if (Number(dbCount.n) !== SEED) throw new Error(`seeded ${dbCount.n} rows, wanted ${SEED}`);
    step('seeded', { rows: Number(dbCount.n), idRange: [Number(dbCount.lo), Number(dbCount.hi)], dbPath });

    // ---- 1. HTTP history says how much it shows and offers Load older ----
    await page.locator('#nav-tabs .nav-tab[data-tab="proxy"]').click();
    await page.waitForSelector('#view', { timeout: 8000 });
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 12000 });
    await page.waitForFunction(() => /Showing newest/.test(document.querySelector('#history-count')?.textContent || ''), null, { timeout: 12000 });
    let count = await page.locator('#history-count').innerText();
    let rows = await page.evaluate(() => document.querySelectorAll('#history-table tbody tr').length);
    if (!/Showing newest 1,000 of 2,500 row\(s\)/.test(count)) throw new Error('history count wrong: ' + count);
    if (rows !== 1000) throw new Error('history rows on page 1 = ' + rows + ', want 1000');
    if (!(await page.locator('#history-load-older').count())) throw new Error('Load older button missing while 1500 older flows exist');
    step('historyFirstPage', { count, rows, loadOlder: true });

    // ---- 2. Load older walks the window up to the whole project ----
    await page.locator('#history-load-older').click();
    await page.waitForFunction(() => /of 2,500/.test(document.querySelector('#history-count')?.textContent || '') && document.querySelectorAll('#history-table tbody tr').length === 2000, null, { timeout: 15000 });
    count = await page.locator('#history-count').innerText();
    rows = await page.evaluate(() => document.querySelectorAll('#history-table tbody tr').length);
    if (!/Showing newest 2,000 of 2,500 row\(s\)/.test(count) || rows !== 2000) throw new Error('page 2 wrong: ' + count + ' rows=' + rows);
    step('historySecondPage', { count, rows });

    await page.locator('#history-load-older').click();
    await page.waitForFunction(() => /Showing newest 2,500 of 2,500/.test(document.querySelector('#history-count')?.textContent || '') && document.querySelectorAll('#history-table tbody tr').length === 2500, null, { timeout: 20000 });
    count = await page.locator('#history-count').innerText();
    rows = await page.evaluate(() => document.querySelectorAll('#history-table tbody tr').length);
    if (await page.locator('#history-load-older').count()) throw new Error('Load older button still shown with every flow loaded');
    step('historyAllLoaded', { count, rows, loadOlder: false });

    // ---- 3. newest and oldest loaded rows are the ones the database holds ----
    const edge = await page.evaluate(() => {
      const trs = Array.from(document.querySelectorAll('#history-table tbody tr'));
      const first = trs[0];
      const last = trs[trs.length - 1];
      return { first: first ? first.innerText.replace(/\s+/g, ' ').slice(0, 120) : '', last: last ? last.innerText.replace(/\s+/g, ' ').slice(0, 120) : '' };
    });
    if (!/paged\/2498/.test(edge.first)) throw new Error('newest row is not the last seeded flow: ' + edge.first);
    if (!/127\.0\.0\.1/.test(edge.last)) throw new Error('oldest loaded row is not the real seed flow: ' + edge.last);
    step('oldestRowReachable', edge);
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79-p76-history-paging.png') });

    // ---- 4. Logger HTTP pages the same way ----
    await page.locator('#nav-tabs .nav-tab[data-tab="logger"]').click();
    await page.waitForSelector('#lg-table-wrap table tbody tr', { timeout: 12000 });
    await page.waitForFunction(() => /Showing newest/.test(document.querySelector('#logger-count')?.textContent || ''), null, { timeout: 12000 });
    let lgCount = await page.locator('#logger-count').innerText();
    let lgRows = await page.evaluate(() => document.querySelectorAll('#logger-table tbody tr').length);
    if (!/Showing newest 1,000 of 2,500 row\(s\)/.test(lgCount) || lgRows !== 1000) throw new Error('logger page 1 wrong: ' + lgCount + ' rows=' + lgRows);
    const sum = await page.locator('#lg-capture-summary').innerText();
    if (!/newest 1,000 rows/.test(sum)) throw new Error('logger summary no longer names the loaded window: ' + sum);
    await page.locator('#logger-load-older').click();
    await page.waitForFunction(() => /Showing newest 2,000 of 2,500/.test(document.querySelector('#logger-count')?.textContent || '') && document.querySelectorAll('#logger-table tbody tr').length === 2000, null, { timeout: 15000 });
    lgCount = await page.locator('#logger-count').innerText();
    lgRows = await page.evaluate(() => document.querySelectorAll('#logger-table tbody tr').length);
    step('loggerPaging', { first: 'Showing newest 1,000 of 2,500', second: lgCount, rows: lgRows });

    if (results.errors.length) throw new Error('console/page errors: ' + JSON.stringify(results.errors.slice(0, 5)));
    results.ok = true;
    console.log('RESULT_JSON=' + JSON.stringify(results));
  } catch (e) {
    results.ok = false;
    results.error = e.message;
    console.error('SMOKE_FAILED: ' + e.message);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r79-p76-history-paging-fail.png') }); } catch (_) {}
    console.log('RESULT_JSON=' + JSON.stringify(results));
    process.exitCode = 1;
  } finally {
    await browser.close();
    origin.close();
  }
})();
