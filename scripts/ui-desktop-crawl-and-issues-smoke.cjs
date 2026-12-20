// Crawl to depth + per-URL Target issues smoke (R78 C3).
//
// Proves, through the real UI against a local origin:
//   1. "Crawl to depth" walks the host from "/" — HTML links, a script's quoted path, a form
//      action and a Location redirect are followed, and the second level is reached
//   2. the crawl summary reports the run (fetched / discovered)
//   3. Target → Site map issues pane follows the selection: picking a path narrows the pane to
//      that path's issues, "Whole host" widens it back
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

// R79 P5: the Scanner tab is gone. A passive scan is started from the command palette and the
// findings list is Target → Issues.
async function runPassiveScan(page) {
  await page.keyboard.press('Control+Shift+K');
  await page.waitForSelector('#qs-input', { timeout: 6000 });
  await page.locator('#qs-input').fill('Run passive scan');
  await page.waitForTimeout(400);
  const item = page.locator('#qs-results .qs-item').filter({ hasText: 'Run passive scan' }).first();
  await item.waitFor({ timeout: 6000 });
  await item.click();
  await page.waitForFunction(() => /Passive scan: \d+ new issue/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 40000 });
  const text = (await page.locator('#toast').innerText()).replace(/\s+/g, ' ').trim();
  const m = /Passive scan: (\d+) new issue\(s\), (\d+) total/.exec(text);
  return { text, newIssues: m ? Number(m[1]) : -1, total: m ? Number(m[2]) : -1 };
}
async function openIssuesView(page) {
  await page.locator('#nav-tabs .nav-tab[data-tab="target"]').click();
  await page.waitForTimeout(260);
  await page.locator('#view .subtab[data-tsub="issues"]').click();
  await page.waitForSelector('#sc-issues-layout', { timeout: 10000 });
  await page.waitForFunction(() => /Showing \d+ of \d+ issue/.test(document.querySelector('#sc-issue-summary')?.textContent || ''), null, { timeout: 10000 });
}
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
  const hits = {};
  const origin = http.createServer((req, res) => {
    const u = new URL(req.url, `http://127.0.0.1:${originPort}`);
    hits[u.pathname] = (hits[u.pathname] || 0) + 1;
    if (u.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<html><body><a href="/page-a">A</a> <a href="/page-b">B</a> <a href="https://external.example/x">Ext</a> <script src="/app.js"></script> <form action="/form-target"></form></body></html>');
      return;
    }
    if (u.pathname === '/page-a') {
      // weak response on purpose: no CSP, no nosniff, a cookie without attributes
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Set-Cookie': 'sid=abc123; Path=/' });
      res.end('<html><body>page A — weak headers on purpose</body></html>');
      return;
    }
    if (u.pathname === '/page-b') { res.writeHead(302, { Location: '/page-c' }); res.end(); return; }
    if (u.pathname === '/page-c') { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<html><body>page C</body></html>'); return; }
    if (u.pathname === '/page-d') { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<html><body>page D</body></html>'); return; }
    if (u.pathname === '/app.js') { res.writeHead(200, { 'Content-Type': 'application/javascript' }); res.end('const api = "/api/data"; fetch("/api/data?id=1");'); return; }
    if (u.pathname === '/api/data') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"ok":true}'); return; }
    if (u.pathname === '/form-target') { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('form ok'); return; }
    res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('ok');
  });
  await new Promise((r) => origin.listen(originPort, '127.0.0.1', r));
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  const projectName = 'crawldepth-' + Date.now();
  const crawlPaths = async () => page.locator('#crawl-table tbody tr').evaluateAll((rows) => rows.map((r) => r.dataset.path));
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
    // one captured flow so the host exists in Target before crawling
    await sendViaProxy(proxy, `http://127.0.0.1:${originPort}/page-d`);
    await page.waitForTimeout(600);

    // ---- crawl to depth from the host root ----
    await nav(page, 'target');
    await page.locator('#tg-view-crawl').click();
    await page.waitForSelector('#tc-crawl', { timeout: 12000 });
    await page.locator('#tc-depth').fill('2');
    await page.locator('#tc-maxurls').fill('20');
    await page.locator('#tc-crawl').click();
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('Crawl done'), null, { timeout: 30000 });
    await page.waitForFunction(() => document.querySelector('#crawl-table tbody tr[data-path="/api/data"]') !== null, null, { timeout: 12000 });
    const paths = await crawlPaths();
    // the crawl table lists DISCOVERED paths (links/script paths/redirects), not the crawl root
    for (const want of ['/page-a', '/page-b', '/page-c', '/form-target', '/app.js', '/api/data', '/api/data?id=1']) {
      if (!paths.includes(want)) throw new Error(`crawl to depth missed ${want} (got ${JSON.stringify(paths)})`);
    }
    // /api/data is reachable as both /api/data and /api/data?id=1 — two distinct paths, both fetched
    if (hits['/page-a'] !== 1 || hits['/app.js'] !== 1 || hits['/api/data'] !== 2) {
      throw new Error('crawl did not fetch the expected pages: ' + JSON.stringify(hits));
    }
    const sum = (await page.locator('#tc-summary').innerText()).replace(/\s+/g, ' ');
    if (!/last crawl: done, \d+ fetched, \d+ discovered/.test(sum)) throw new Error('crawl summary missing the run: ' + sum);
    step('crawlToDepth', { paths: paths, summary: sum.slice(0, 180), hits: hits });
    await page.screenshot({ path: path.join(SHOT_DIR, 'r78c3-crawl-depth.png') });

    // ---- passive scan so the host has issues to show (R79 P5: palette; the Scanner tab is gone) ----
    const passive = await runPassiveScan(page);
    if (passive.newIssues < 1) throw new Error('passive scan found no issues on the crawled host: ' + passive.text);

    // ---- per-URL issues pane ----
    await nav(page, 'target');
    await page.locator('#tg-view-url').click();
    await page.waitForSelector('.target-node[data-path="/page-a"]', { timeout: 15000 });
    await page.locator('.target-node[data-path="/page-a"]').click();
    await page.waitForTimeout(500);
    const pane = $txt(await page.locator('#tg-issues-pane').innerText());
    const head = $txt(await page.locator('#tg-issues-pane .tgi-head').innerText());
    if (!head.includes('/page-a')) throw new Error('issues pane did not narrow to the selected path: ' + head);
    if (!/\d+ on /.test(head)) throw new Error('issues pane shows no count for the selected path: ' + head);
    const narrowedRows = await page.locator('#tg-issues-pane .tgi-row').count();
    const scopeBtn = page.locator('#tg-issue-scope');
    if (!(await scopeBtn.count())) throw new Error('Whole host toggle missing while an entry is selected');
    await scopeBtn.click();
    await page.waitForTimeout(400);
    const wideHead = $txt(await page.locator('#tg-issues-pane .tgi-head').innerText());
    if (wideHead.includes('/page-a')) throw new Error('after Whole host the pane should not be limited to the path: ' + wideHead);
    const wideRows = await page.locator('#tg-issues-pane .tgi-row').count();
    if (wideRows < narrowedRows) throw new Error(`whole-host view shows fewer groups (${wideRows}) than the path view (${narrowedRows})`);
    step('urlIssuesPane', { narrowedHead: head, narrowedGroups: narrowedRows, wholeHostHead: wideHead, wholeHostGroups: wideRows, paneChars: pane.length });
    await page.screenshot({ path: path.join(SHOT_DIR, 'r78c3-url-issues.png') });
  } catch (e) {
    results.errors.push(String(e && e.message || e));
    console.error('R78 C3 CRAWL/ISSUES SMOKE FAILED: ' + (e && e.message || e));
    await page.screenshot({ path: path.join(SHOT_DIR, 'r78c3-crawl-fail.png') }).catch(() => {});
    console.log('RESULT_JSON=' + JSON.stringify(results));
    await browser.close(); origin.close();
    process.exit(1);
  }
  console.log('RESULT_JSON=' + JSON.stringify(results));
  await browser.close(); origin.close();
  process.exit(0);
})();
function $txt(s) { return String(s || '').replace(/\s+/g, ' ').trim(); }
