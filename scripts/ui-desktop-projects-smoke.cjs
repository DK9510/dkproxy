// Project lifecycle smoke: create a new project via UI, capture a flow, reload, switch to the
// existing default project via recent list, switch back. Uses the Wails server-mode test harness.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.ORIGIN_PORT || 19302);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
function sendViaProxy(proxy, target) {
  return new Promise((resolve, reject) => {
    const u = new URL(target);
    const req = http.request({ host: proxy.host, port: proxy.port, method: 'GET', path: target, headers: { Host: u.host, Connection: 'close' } }, (res) => {
      let body = ''; res.on('data', (d) => body += d); res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject); req.setTimeout(12000, () => req.destroy(new Error('timeout'))); req.end();
  });
}
(async () => {
  const origin = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('projects-origin ' + req.url); });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => results.errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') results.errors.push('console: ' + m.text()); });
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    const original = (await page.locator('#project-name').innerText()).trim();
    results.originalProject = original;
    const name = 'smoke-' + Date.now();
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.screenshot({ path: path.join(SHOT_DIR, '07-project-menu.png') });
    await page.locator('#new-project-name').fill(name);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, name, { timeout: 12000 });
    step('createProject', { name, active: await page.locator('#project-name').innerText() });
    // new project should have no flows
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table-wrap', { timeout: 6000 });
    await page.waitForTimeout(800);
    const emptyRows = await page.locator('#history-table tbody tr').count();
    if (emptyRows !== 0) throw new Error('new project should start with no flows, got ' + emptyRows);
    step('newProjectEmpty', emptyRows);
    // capture a flow in the new project
    const proxyText = (await page.locator('#proxy-addr-text').innerText()).trim();
    const [ph, pp] = proxyText.split(':');
    const pr = await sendViaProxy({ host: ph || '127.0.0.1', port: Number(pp || 8080) }, `http://127.0.0.1:${ORIGIN_PORT}/project-flow`);
    if (pr.status !== 200) throw new Error('proxy request failed: ' + pr.status);
    await page.waitForSelector('#history-table tbody tr', { timeout: 12000 });
    await page.waitForTimeout(700);
    const rowsNew = await page.locator('#history-table tbody tr').count();
    if (rowsNew < 1) throw new Error('new project flow not captured');
    step('newProjectFlow', { rows: rowsNew, body: pr.body });
    // reload: app reopens the most recent project; flow persists
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    const afterReload = (await page.locator('#project-name').innerText()).trim();
    if (afterReload !== name) throw new Error(`expected reload to reopen ${name}, got ${afterReload}`);
    await page.locator('#nav-tabs .nav-tab[data-tab="proxy"]').click();
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 12000 });
    step('reloadReopenedProject', { project: afterReload, rows: await page.locator('#history-table tbody tr').count() });
    // switch back to original project through project menu (open existing)
    await page.locator('#project-btn').click();
    await page.waitForSelector('#project-menu', { timeout: 5000 });
    const items = await page.locator('#project-menu .project-item').allInnerTexts();
    step('recentProjectsShown', items.map((s) => s.replace(/\n/g, ' | ')));
    const target = page.locator('#project-menu .project-item').filter({ hasText: original }).first();
    if (!(await target.count())) throw new Error('original project not in recent list: ' + items.join(' / '));
    await target.click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, original, { timeout: 12000 });
    await page.locator('#nav-tabs .nav-tab[data-tab="proxy"]').click();
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 12000 });
    const rowsOriginal = await page.locator('#history-table tbody tr').count();
    step('openExistingProject', { project: original, rows: rowsOriginal });
    if (rowsOriginal < 1) throw new Error('original project should retain its flows');
    // switch back to the new project to prove both remain selectable
    await page.locator('#project-btn').click();
    await page.waitForSelector('#project-menu', { timeout: 5000 });
    await page.locator('#project-menu .project-item').filter({ hasText: name }).first().click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, name, { timeout: 12000 });
    step('switchBackToNewProject', await page.locator('#project-name').innerText());
    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('PROJECT SMOKE FAILED:', results.failure);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '98-project-failure.png') }); } catch (_) {}
  } finally { await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'project-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: results.steps, errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
