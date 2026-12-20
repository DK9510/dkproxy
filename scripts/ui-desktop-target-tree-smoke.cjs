// Target path-level site map smoke: host > folders/endpoints tree, node selection filters,
// collapse/expand, issue badges from Scanner, "Issues" button -> filtered Scanner view, reload.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.ORIGIN_PORT || 19312);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(200); }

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
function sendViaProxy(proxy, target, method = 'GET', body = '') {
  return new Promise((resolve, reject) => {
    const u = new URL(target);
    const req = http.request({ host: proxy.host, port: proxy.port, method, path: target, headers: { Host: u.host, Connection: 'close', 'Content-Type': 'text/plain', ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}) }, timeout: 12000 }, (res) => {
      let b = ''; res.on('data', (d) => b += d); res.on('end', () => resolve({ status: res.statusCode, body: b }));
    });
    req.on('error', reject); req.setTimeout(12000, () => req.destroy(new Error('timeout ' + method + ' ' + target))); req.end(body || '');
  });
}
(async () => {
  const origin = http.createServer((req, res) => {
    const u = new URL(req.url, `http://127.0.0.1:${ORIGIN_PORT}`);
    if (u.pathname === '/api/users') { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('users page 1'); return; }
    if (u.pathname === '/api/users/42') { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('user 42'); return; }
    if (u.pathname === '/api/orders') { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('orders'); return; }
    if (u.pathname === '/api/login') { let b = ''; req.on('data', (d) => b += d); req.on('end', () => { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('login ok'); }); return; }
    if (u.pathname === '/static/app.js') { res.writeHead(200, { 'Content-Type': 'application/javascript' }); res.end('console.log(1);'); return; }
    if (u.pathname === '/page') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Set-Cookie': 'sid=1; Path=/' });
      res.end('<html><head><title>Page</title></head><body>hello</body></html>'); return;
    }
    if (u.pathname === '/missing') { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('not found'); return; }
    if (u.pathname === '/') { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('home'); return; }
    res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('not found');
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'target-' + Date.now();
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
    for (const p of ['/', '/api/users?page=1', '/api/users/42', '/api/orders', '/api/login', '/static/app.js', '/page', '/missing']) {
      if (p === '/api/login') await sendViaProxy(proxy, base + p, 'POST', 'user=a&pass=b');
      else await sendViaProxy(proxy, base + p);
    }
    await page.waitForTimeout(700);

    // Run passive scan so issues exist for path badges and the "Issues" jump (R79 P5: palette).
    const ps = await runPassiveScan(page);
    if (ps.newIssues < 5) throw new Error('passive scan too few issues: ' + ps.text);
    step('passiveScanSeeded', { issues: ps.newIssues });

    // ---- site map ----
    await nav(page, 'target');
    await page.waitForSelector('#tg-tree .target-host', { timeout: 12000 });
    await page.waitForSelector('#target-table tbody tr', { timeout: 8000 });
    await page.waitForSelector('#tg-tree .target-node', { timeout: 8000 });
    const treeText = await page.locator('#tg-tree').innerText();
    for (const name of ['api', 'users', 'orders', 'static', 'page', 'missing']) {
      if (!treeText.includes(name)) throw new Error('path tree missing ' + name + ': ' + treeText.replace(/\s+/g, ' ').slice(0, 400));
    }
    if (!(await page.locator('#tg-tree .target-node[data-path="/api"]').count())) throw new Error('/api folder node missing');
    if (!(await page.locator('#tg-tree .target-node[data-path="/api/users/42"]').count())) throw new Error('/api/users/42 endpoint node missing');
    if (!(await page.locator('#tg-tree .target-node[data-path="/api"][data-kind="folder"]').count())) throw new Error('/api should be a folder node');
    if (!(await page.locator('#tg-tree .target-node[data-path="/api/users"][data-kind="endpoint"]').count())) throw new Error('/api/users should be an endpoint node');
    const hostIssue = await page.locator('#tg-tree .target-host .tn-issue-count').first().innerText();
    if (!/^!\d+$/.test(hostIssue.trim())) throw new Error('host issue badge missing: ' + hostIssue);
    const allRows = await page.locator('#target-table tbody tr').count();
    if (allRows !== 8) throw new Error('host node should show all 8 flows, got ' + allRows);
    step('pathTreeBuilt', { nodes: await page.locator('#tg-tree .target-node').count(), hostIssue, rows: allRows });

    // R79 T1: Contents table must carry Burp's exact 8 columns, in Burp's order.
    const cols = (await page.locator('#target-table thead th').allInnerTexts()).map((s) => s.trim());
    const wantCols = ['Host', 'Method', 'URL', 'Params', 'Length', 'MIME type', 'Status code', 'Title'];
    if (JSON.stringify(cols) !== JSON.stringify(wantCols)) throw new Error('target contents columns drifted from Burp: ' + JSON.stringify(cols));
    const cellsPerRow = await page.locator('#target-table tbody tr').first().locator('td').count();
    if (cellsPerRow !== 8) throw new Error('target contents row should have 8 cells, got ' + cellsPerRow);
    step('burpColumns', { columns: cols, cellsPerRow });

    // R79 T2: the site-map filter summary uses Burp's prefix and wording.
    const tgSum = (await page.locator('#tg-summary').innerText()).trim();
    if (!tgSum.startsWith('Site map filter: ')) throw new Error('site map filter summary prefix wrong: ' + tgSum);
    for (const clause of ['showing 4xx responses', 'showing CSS, image and general binary content', 'showing POST, PUT, PATCH, DELETE, HEAD, OPTIONS and other-method requests']) {
      if (!tgSum.includes(clause)) throw new Error('site map filter summary missing clause "' + clause + '": ' + tgSum);
    }
    if (tgSum.includes('Filter settings:')) throw new Error('old Filter settings: wording still present: ' + tgSum);
    await page.locator('#tg-hide-4xx').check();
    await page.waitForTimeout(300);
    const tgSum2 = (await page.locator('#tg-summary').innerText()).trim();
    if (!tgSum2.includes('hiding 4xx responses')) throw new Error('filter toggle did not reach the summary: ' + tgSum2);
    await page.locator('#tg-hide-4xx').uncheck();
    step('burpFilterSummary', { off: tgSum, on: tgSum2 });

    // R79 T3/T7: Contents header uses Burp's 'Search' placeholder + kebab; the tree has no heading.
    const tgPlaceholder = await page.locator('#tg-search').getAttribute('placeholder');
    if (tgPlaceholder !== 'Search') throw new Error('contents search placeholder should be Search, got ' + JSON.stringify(tgPlaceholder));
    if (await page.locator('.target-tree .queue-head').count()) throw new Error('tree heading should be gone (Burp has none above the site map tree)');
    if (!(await page.locator('#tg-more').count())) throw new Error('Contents kebab button missing');
    if (!(await page.locator('#tg-more-menu').isHidden())) throw new Error('Contents kebab menu should start hidden');
    await page.locator('#tg-more').click();
    await page.waitForFunction(() => { const m = document.querySelector('#tg-more-menu'); return m && !m.hidden; }, null, { timeout: 4000 });
    const tgMenuItems = (await page.locator('#tg-more-menu .tg-more-item').allInnerTexts()).map((x) => x.trim());
    if (tgMenuItems.join('|') !== 'Refresh site map|Clear search') throw new Error('Contents kebab items wrong: ' + tgMenuItems.join('|'));
    await page.locator('#tg-more-menu .tg-more-item[data-tgact="clearsearch"]').click();
    step('burpContentsHeader', { placeholder: tgPlaceholder, kebabItems: tgMenuItems, treeHeading: false });

    // folder /api -> 4 flows
    await page.locator('#tg-tree .target-node[data-path="/api"]').click();
    await page.waitForFunction(() => document.querySelectorAll('#target-table tbody tr').length === 4, null, { timeout: 8000 });
    const apiText = await page.locator('#target-table tbody').innerText();
    for (const want of ['/api/users?page=1', '/api/users/42', '/api/orders', '/api/login']) if (!apiText.includes(want)) throw new Error('/api folder missing ' + want);
    if (apiText.includes('/page') || apiText.includes('/static/app.js')) throw new Error('/api folder leaked non-api flows');
    step('folderSelected', { path: '/api', rows: 4 });

    // endpoint /api/users (exact) -> 1 flow (query variant)
    await page.locator('#tg-tree .target-node[data-path="/api/users"]').click();
    await page.waitForFunction(() => document.querySelectorAll('#target-table tbody tr').length === 1, null, { timeout: 8000 });
    const usersTxt = await page.locator('#target-table tbody').innerText();
    if (!usersTxt.includes('/api/users?page=1')) throw new Error('endpoint /api/users wrong: ' + usersTxt);
    step('endpointSelected', { path: '/api/users', row: usersTxt.replace(/\s+/g, ' ').slice(0, 90) });

    // endpoint /api/users/42
    await page.locator('#tg-tree .target-node[data-path="/api/users/42"]').click();
    await page.waitForFunction(() => document.querySelectorAll('#target-table tbody tr').length === 1 && (document.querySelector('#target-table tbody')?.innerText || '').includes('/api/users/42'), null, { timeout: 8000 });
    step('endpointChildSelected', { path: '/api/users/42', rows: 1 });

    // collapse/expand /api via caret; selection stays
    await page.locator('#tg-tree .target-node[data-path="/api"] .tn-caret').click();
    await page.waitForFunction(() => !document.querySelector('#tg-tree .target-node[data-path="/api/users/42"]'), null, { timeout: 6000 });
    if (!(await page.locator('#tg-tree .target-node[data-path="/api"]').count())) throw new Error('/api parent disappeared when collapsed');
    await page.locator('#tg-tree .target-node[data-path="/api"] .tn-caret').click();
    await page.waitForSelector('#tg-tree .target-node[data-path="/api/users/42"]', { timeout: 6000 });
    step('collapseExpand', { collapsed: true, expandedAgain: true });

    // selecting a folder while collapsed should show the folder without requiring expansion
    await page.locator('#tg-tree .target-host').click();
    await page.waitForFunction(() => document.querySelectorAll('#target-table tbody tr').length === 8, null, { timeout: 8000 });
    await page.locator('#tg-tree .target-node[data-path="/api"]').click();
    await page.waitForFunction(() => document.querySelectorAll('#target-table tbody tr').length === 4, null, { timeout: 8000 });
    await page.screenshot({ path: path.join(SHOT_DIR, '31-target-path-tree.png') });
    step('hostAndScreenshot', { hostRows: 8, folderRows: 4, screenshot: '31-target-path-tree.png' });

    // ---- issues integration ----
    await page.locator('#tg-tree .target-node[data-path="/page"]').click();
    await page.waitForFunction(() => document.querySelectorAll('#target-table tbody tr').length === 1 && (document.querySelector('#target-table tbody')?.innerText || '').includes('/page'), null, { timeout: 8000 });
    const pageIssueBadge = (await page.locator('#tg-tree .target-node[data-path="/page"] .tn-issue-count').innerText()).trim();
    if (!/^!\d+$/.test(pageIssueBadge)) throw new Error('page endpoint issue badge missing');
    // R22: issues moved from a Contents column into the persistent right-hand Issues pane.
    const paneRows = await page.locator('#tg-issues-pane .tgi-row').count();
    if (paneRows < 1) throw new Error('target issues pane should list the selected host issues');
    const paneText = (await page.locator('#tg-issues-pane').innerText()).replace(/\s+/g, ' ');
    if (!/Missing Content-Security-Policy|Cookie/.test(paneText)) throw new Error('target issues pane findings wrong: ' + paneText.slice(0, 160));
    const rowIssue = `pane:${paneRows}`;
    await page.waitForSelector('#tg-view-issues', { timeout: 6000 });
    const issueBtn = (await page.locator('#tg-view-issues').innerText()).trim();
    await page.screenshot({ path: path.join(SHOT_DIR, '32-target-issues-selected.png') });
    await page.locator('#tg-view-issues').click();
    await page.waitForFunction(() => document.querySelector('#nav-tabs .nav-tab[data-tab="target"]')?.classList.contains('active'), null, { timeout: 8000 });
    await page.waitForSelector('#issue-table tbody tr', { timeout: 10000 });
    await page.waitForTimeout(400);
    if ((await page.locator('#sc-search').inputValue()) !== '/page') throw new Error('scanner query not set to /page: ' + await page.locator('#sc-search').inputValue());
    const scTable = await page.locator('#issue-table tbody').innerText();
    if (!scTable.includes('Missing Content-Security-Policy') || !scTable.includes('Cookie missing')) throw new Error('filtered scanner issues missing expected findings: ' + scTable.replace(/\s+/g, ' ').slice(0, 250));
    const scRows = await page.locator('#issue-table tbody tr').count();
    step('issuesFromPath', { pageIssueBadge, rowIssue, button: issueBtn, scannerQuery: '/page', scannerRows: scRows });

    // reload: path tree rebuilt from persisted flows + issues; badges remain
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    await nav(page, 'target');
    await page.waitForSelector('#tg-tree .target-host', { timeout: 12000 });
    await page.waitForSelector('#tg-tree .target-node[data-path="/api/users/42"]', { timeout: 10000 });
    await page.waitForSelector('#tg-tree .target-node[data-path="/page"] .tn-issue-count', { timeout: 10000 });
    await page.waitForFunction(() => document.querySelectorAll('#target-table tbody tr').length === 8, null, { timeout: 10000 });
    step('reloadPersistence', { treeNodes: await page.locator('#tg-tree .target-node').count(), rows: await page.locator('#target-table tbody tr').count(), pageBadge: (await page.locator('#tg-tree .target-node[data-path="/page"] .tn-issue-count').innerText()).trim() });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('TARGET TREE SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '88-target-failure.png') }); } catch (_) {}
  } finally { await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'target-tree-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
