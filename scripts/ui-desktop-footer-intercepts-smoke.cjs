// R77b smoke (new feature only) - Wave B B7: footer Intercepts (N) count follows held intercepts live.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.R77B_ORIGIN_PORT || 19795);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('OK ' + n + ': ' + JSON.stringify(v)); }
function sendViaProxy(proxy, target) {
  return new Promise((resolve, reject) => {
    const u = new URL(target);
    const req = http.request({ host: proxy.host, port: proxy.port, method: 'GET', path: target, headers: { Host: u.host, Connection: 'close' }, timeout: 40000 }, (res) => { let b = ''; res.on('data', (d) => b += d); res.on('end', () => resolve({ status: res.statusCode, body: b })); });
    req.on('error', reject); req.setTimeout(40000, () => req.destroy(new Error('timeout'))); req.end();
  });
}
(async () => {
  const origin = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('intercept-origin ok'); });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  const page = await context.newPage();
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'r77b-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(900);
    const proxyText = (await page.locator('#proxy-addr-text').innerText()).trim();
    const [ph, pp] = proxyText.split(':');
    const proxy = { host: ph || '127.0.0.1', port: Number(pp || 8080) };
    await page.locator('#nav-tabs .nav-tab[data-tab="proxy"]').click();
    await page.waitForSelector('#ic-req', { timeout: 8000 });
    await page.waitForTimeout(500);
    if (!/Intercepts \(0\)/.test((await page.locator('#dock-intercepts').innerText()).replace(/\s+/g, ' '))) throw new Error('expected Intercepts (0) before enabling');
    if (!(await page.locator('#ic-req').isChecked())) await page.locator('#ic-req').check();
    await page.waitForFunction(() => (document.querySelector('#ic-pill')?.textContent || '').includes('on'), null, { timeout: 8000 });
    await page.waitForTimeout(1000);
    step('interceptionEnabled', { pill: (await page.locator('#ic-pill').innerText()).replace(/\s+/g, ' ').trim() });
    const reqPromise = sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/held-footer`);
    reqPromise.catch(() => {});
    try { await page.waitForFunction(() => /Intercepts \(1\)/.test((document.querySelector('#dock-intercepts')?.innerText || '').replace(/\s+/g, ' ')), null, { timeout: 20000 }); } catch (e) { console.log('DBG_NO_HELD=' + JSON.stringify({ icReq: await page.locator('#ic-req').isChecked(), pill: (await page.locator('#ic-pill').innerText().catch(() => '')).slice(0,40), addr: await page.locator('#proxy-addr-text').innerText(), dock: (await page.locator('#bottom-dock').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0,170), queue: await page.locator('#intercept-queue .queue-item').count() })); throw e; }
    const heldDock = (await page.locator('#bottom-dock').innerText()).replace(/\s+/g, ' ').trim();
    await page.screenshot({ path: path.join(SHOT_DIR, 'r77-footer-intercepts.png') });
    await page.waitForSelector('#intercept-queue .queue-item', { timeout: 8000 });
    await page.locator('#intercept-queue .queue-item').first().click();
    await page.waitForSelector('#intercept-editor-wrap textarea.msg-textarea', { timeout: 8000 });
    await page.waitForTimeout(300);
    await page.locator('#ic-forward').click();
    const pr = await reqPromise;
    if (pr.status !== 200 || !pr.body.includes('intercept-origin ok')) throw new Error('forwarded request failed: ' + JSON.stringify(pr));
    await page.waitForFunction(() => /Intercepts \(0\)/.test((document.querySelector('#dock-intercepts')?.innerText || '').replace(/\s+/g, ' ')), null, { timeout: 15000 });
    step('liveCount', { heldDock: heldDock.slice(-120), forwardedStatus: pr.status, backToZero: true });
    await page.locator('#nav-tabs .nav-tab[data-tab="dashboard"]').click();
    await page.waitForTimeout(500);
    await page.locator('#dock-intercepts').click();
    await page.waitForFunction(() => document.querySelector('#nav-tabs .nav-tab.active')?.dataset.tab === 'proxy' && !!document.querySelector('#ic-req'), null, { timeout: 6000 });
    await page.locator('#ic-req').uncheck();
    await page.waitForTimeout(400);
    step('dockClickOpensIntercept', { activeTab: 'proxy', interceptView: true });
    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R77B SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r77b-failure.png') }); } catch (_) {}
  } finally { await context.close(); await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'r77b-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
