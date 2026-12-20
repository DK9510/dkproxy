// Scanner smoke: passive scan over captured proxy flow, issue triage/detail, check catalogue,
// active scan (14 probes) against an in-scope local test target, Dashboard scan tasks, reload.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.ORIGIN_PORT || 19309);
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
  const origin = http.createServer((req, res) => {
    const u = new URL(req.url, `http://127.0.0.1:${ORIGIN_PORT}`);
    const q = u.searchParams.get('q') || '';
    if (req.url === '/page') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Server', 'TestServer/1.0');
      res.setHeader('Set-Cookie', 'sid=abc123; Path=/');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.end('<html><head><title>Index of /backup</title></head><body>Traceback (most recent call last): boom sourceMappingURL=app.js.map AKIAIOSFODNN7EXAMPLE</body></html>');
      return;
    }
    if (req.url === '/.git/HEAD') { res.end('ref: refs/heads/main\n'); return; }
    if (req.url === '/.env') { res.end('APP_KEY=base64:secret\nDB_HOST=127.0.0.1\n'); return; }
    if (req.url === '/backup.zip') { res.setHeader('Content-Type', 'application/zip'); res.end('PK\u0003\u0004backupdata'); return; }
    if (req.url === '/openapi.json') { res.setHeader('Content-Type', 'application/json'); res.end('{"openapi":"3.0.0","paths":{"/x":{}}}'); return; }
    if (u.pathname === '/search') {
      if (req.method === 'OPTIONS') { res.setHeader('Allow', 'GET, POST, TRACE'); res.writeHead(200); res.end(); return; }
      if (req.method === 'TRACE') { res.writeHead(200); res.end('TRACE /search HTTP/1.1'); return; }
      const next = u.searchParams.get('next');
      if (next && next.startsWith('https://evil.example')) { res.writeHead(302, { Location: next }); res.end(); return; }
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      if (req.headers.origin) { res.setHeader('Access-Control-Allow-Origin', req.headers.origin); res.setHeader('Access-Control-Allow-Credentials', 'true'); }
      if (q.includes("'")) { res.end("<html><body>SQLSTATE[HY000]: You have an error in your SQL syntax near test</body></html>"); return; }
      let body = `<html><body>Results for: ${q} host=${req.headers['x-forwarded-host'] || ''}`;
      if (q.includes('etc/passwd')) body += ' root:x:0:0:root:/root:/bin/bash';
      body += '</body></html>';
      res.end(body); return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('not found');
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'scanner-' + Date.now();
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
    // capture one intentionally weak HTML page through the proxy
    await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/page`);
    await page.waitForTimeout(700);

    // ---- passive scan (Scanner opens on the Open Suite-style Passive rules tab) ----
    await nav(page, 'scanner');
    await page.waitForSelector('#sc-catalog-table tbody tr', { timeout: 10000 });
    await page.locator('#view .subtab[data-scsub="scan"]').click();
    await page.waitForSelector('#sc-passive', { timeout: 10000 });
    await page.waitForFunction(() => /Captured flows: 1/.test(document.querySelector('#sc-passive-hint')?.textContent || ''), null, { timeout: 8000 });
    await page.locator('#sc-passive').click();
    await page.waitForFunction(() => /passive scan finished/i.test(document.querySelector('#sc-outcome')?.textContent || ''), null, { timeout: 12000 });
    const passiveOutcome = (await page.locator('#sc-outcome').innerText()).replace(/\s+/g, ' ');
    const m = /(\d+) new issue/.exec(passiveOutcome);
    if (!m || Number(m[1]) < 8) throw new Error('passive scan produced too few issues: ' + passiveOutcome);
    await page.waitForFunction(() => document.querySelectorAll('#scan-runs-table tbody tr').length === 1, null, { timeout: 8000 });
    step('passiveScan', { outcome: passiveOutcome.slice(0, 180), issues: Number(m[1]) });

    // view issues
    await page.locator('#sc-view-issues').click();
    await page.waitForSelector('#issue-table tbody tr', { timeout: 10000 });
    const issueRows = await page.locator('#issue-table tbody tr').count();
    const issueTable = await page.locator('#issue-table tbody').innerText();
    for (const title of ['Missing Content-Security-Policy', 'Cookie missing security attributes', 'Potential secret or credential exposed', 'Error or stack trace disclosed']) {
      if (!issueTable.includes(title)) throw new Error('passive issue missing from table: ' + title);
    }
    if (!/high/i.test(issueTable)) throw new Error('no high-severity issue badge in table');
    step('issueTable', { rows: issueRows, preview: issueTable.replace(/\s+/g, ' ').slice(0, 180) });
    await page.locator('#issue-table tbody tr').first().click();
    await page.waitForSelector('#sc-issue-detail .issue-title', { timeout: 6000 });
    const detailText = await page.locator('#sc-issue-detail').innerText();
    if (!/Description/i.test(detailText) || !/Remediation/i.test(detailText) || !/Evidence/i.test(detailText)) throw new Error('issue detail sections missing');
    await page.locator('#sc-issue-status').selectOption('Confirmed');
    await page.locator('#sc-issue-status-save').click();
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('Issue status saved'), null, { timeout: 6000 });
    await page.waitForTimeout(300);
    if (!(await page.locator('#issue-table tbody').innerText()).includes('Confirmed')) throw new Error('issue status not reflected');
    await page.screenshot({ path: path.join(SHOT_DIR, '23-scanner-issues.png') });
    step('issueDetailTriage', { title: (await page.locator('#sc-issue-detail .issue-title').innerText()).slice(0, 80), status: 'Confirmed', detailSections: 'Description/Remediation/Evidence' });

    // rule tables: Open Suite-style Passive rules + Active policy tabs (14 + 14 = 28 checks)
    await page.locator('#view .subtab[data-scsub="checks"]').click();
    await page.waitForSelector('#sc-catalog-table tbody tr', { timeout: 8000 });
    const catalogRows = await page.locator('#sc-catalog-table tbody tr').count();
    if (catalogRows !== 14) throw new Error('passive rules expected 14, got ' + catalogRows);
    const catText = await page.locator('#scanner-content').innerText();
    if (!/14 of 14 passive rules enabled/.test(catText)) throw new Error('passive summary missing: ' + catText.slice(0, 160));
    await page.screenshot({ path: path.join(SHOT_DIR, '24-scanner-checks.png') });
    await page.locator('#view .subtab[data-scsub="active"]').click();
    await page.waitForSelector('#sc-active-policy-table tbody tr', { timeout: 8000 });
    const activeRows = await page.locator('#sc-active-policy-table tbody tr').count();
    if (activeRows !== 14) throw new Error('active policy expected 14 rules, got ' + activeRows);
    const actText = await page.locator('#scanner-content').innerText();
    if (!/14 of 14 active rules enabled/.test(actText)) throw new Error('active summary missing: ' + actText.slice(0, 160));
    await page.screenshot({ path: path.join(SHOT_DIR, '75-scanner-active-policy.png') });
    step('checkCatalog', { rows: catalogRows + activeRows, passive: 14, active: 14, tabs: ['Passive rules', 'Active policy', 'Issues', 'Scan'] });

    // ---- active scan ----
    await page.locator('#view .subtab[data-scsub="scan"]').click();
    await page.waitForSelector('#sc-target-url', { timeout: 8000 });
    await page.locator('#sc-target-url').fill(`http://127.0.0.1:${ORIGIN_PORT}/search?q=test&next=home`);
    await page.waitForTimeout(200);
    await page.locator('#sc-active').click();
    await page.waitForFunction(() => /active scan finished/i.test(document.querySelector('#sc-outcome')?.textContent || ''), null, { timeout: 20000 });
    const activeOutcome = (await page.locator('#sc-outcome').innerText()).replace(/\s+/g, ' ');
    const am = /(\d+) new issue/.exec(activeOutcome);
    if (!am || Number(am[1]) < 6) throw new Error('active scan produced too few issues: ' + activeOutcome);
    await page.waitForFunction(() => document.querySelectorAll('#scan-runs-table tbody tr').length === 2, null, { timeout: 8000 });
    step('activeScan', { outcome: activeOutcome.slice(0, 200), newIssues: Number(am[1]) });

    await page.locator('#sc-view-issues').click();
    await page.waitForSelector('#issue-table tbody tr', { timeout: 10000 });
    await page.waitForTimeout(400);
    const allIssuesText = await page.locator('#issue-table tbody').innerText();
    for (const title of ['CORS origin reflection', 'SQL injection', 'Reflected HTML injection', 'Exposed .git repository metadata']) {
      if (!allIssuesText.includes(title)) throw new Error('active issue missing from table: ' + title);
    }
    await page.screenshot({ path: path.join(SHOT_DIR, '25-scanner-active-scan.png') });
    step('activeIssuesInTable', { preview: allIssuesText.replace(/\s+/g, ' ').slice(0, 220) });

    // ---- Dashboard tasks + issues card ----
    await nav(page, 'dashboard');
    await page.waitForSelector('#dash-tasks-wrap .dash-task-card', { timeout: 10000 });
    const dashText = await page.locator('#dashboard').innerText().catch(() => '');
    const bodyDash = await page.locator('#view').innerText();
    if (!bodyDash.includes('Passive scan') || !bodyDash.includes('Active scan')) throw new Error('Dashboard scan tasks missing: ' + bodyDash.slice(0, 300));
    // R79 D7: Burp's Dashboard has no summary cards — the issues count lives in the status-bar dock.
    if (await page.locator('#dash-cards .dash-card').count() !== 0) throw new Error('Dashboard summary cards should be gone');
    const dockIssues = (await page.locator('#dock-issues').innerText()).replace(/\s+/g, ' ').trim();
    if (!/All issues/i.test(dockIssues)) throw new Error('Issues counter missing from the dock: ' + dockIssues);
    step('dashboardScanTasks', { tasks: 2, issuesInDock: dockIssues });

    // reload persistence
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    if ((await page.locator('#project-name').innerText()).trim() !== projectName) throw new Error('project not reopened');
    await nav(page, 'scanner');
    await page.waitForSelector('#sc-catalog-table tbody tr', { timeout: 10000 });
    await page.locator('#view .subtab[data-scsub="scan"]').click();
    await page.waitForSelector('#sc-passive', { timeout: 10000 });
    await page.waitForFunction(() => document.querySelectorAll('#scan-runs-table tbody tr').length === 2, null, { timeout: 10000 });
    await page.locator('#view .subtab[data-scsub="issues"]').click();
    await page.waitForSelector('#issue-table tbody tr', { timeout: 10000 });
    await page.waitForTimeout(500);
    const persistedTable = await page.locator('#issue-table tbody').innerText();
    if (!/Confirmed/.test(persistedTable)) throw new Error('issue triage status not persisted');
    if (!/CORS origin reflection/.test(persistedTable)) throw new Error('active issues not persisted');
    step('reloadPersistence', { runs: 2, issues: await page.locator('#issue-table tbody tr').count(), confirmed: true });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('SCANNER SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '91-scanner-failure.png') }); } catch (_) {}
  } finally { await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'scanner-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
