// R77 smoke (new feature + verification) - Wave B chrome: topbar menu buttons + Search box (B1),
// Proxy sub-tab labels/order + Proxy settings tab (B3), footer dock with live Intercepts count (B7).
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.R77_ORIGIN_PORT || 19791);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('OK ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(350); }
function sendViaProxy(proxy, target) {
  return new Promise((resolve, reject) => {
    const u = new URL(target);
    const req = http.request({ host: proxy.host, port: proxy.port, method: 'GET', path: target, headers: { Host: u.host, Connection: 'close' }, timeout: 40000 }, (res) => { let b = ''; res.on('data', (d) => b += d); res.on('end', () => resolve({ status: res.statusCode, body: b })); });
    req.on('error', reject); req.setTimeout(40000, () => req.destroy(new Error('timeout'))); req.end();
  });
}
(async () => {
  const origin = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('chrome-origin ok'); });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  const page = await context.newPage();
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'r77-' + Date.now();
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

    // ===== B1: topbar menu buttons + global Search box =====
    for (const id of ['#project-btn', '#view-menu-btn', '#help-menu-btn', '#qs-open', '#cmd-open', '#btn-settings']) if (!(await page.locator(id).isVisible())) throw new Error('topbar control not visible: ' + id);
    const qsTxt = (await page.locator('#qs-open').innerText()).replace(/\s+/g, ' ').trim();
    if (!/Search/.test(qsTxt) || !/Ctrl\+K/.test(qsTxt)) throw new Error('Search box text wrong: ' + qsTxt);
    await page.locator('#qs-open').click();
    await page.waitForSelector('#qs-overlay', { timeout: 5000 });
    await page.waitForSelector('#qs-input', { timeout: 5000 });
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#qs-overlay'), null, { timeout: 5000 });
    step('topbarMenusAndSearch', { menus: ['Project', 'View', 'Help'], searchText: qsTxt, quickSearchOpensAndCloses: true });

    // ===== B3: Proxy sub-tabs in Burp order + Proxy settings tab =====
    await nav(page, 'proxy');
    await page.waitForSelector('.subbar .subtab', { timeout: 8000 });
    const subs = (await page.locator('.subbar .subtab').allInnerTexts()).map((x) => x.trim());
    if (JSON.stringify(subs) !== JSON.stringify(['Intercept', 'HTTP history', 'WebSockets history', 'Match and replace', 'Proxy settings'])) throw new Error('proxy sub-tab order wrong: ' + JSON.stringify(subs));
    await page.locator('.subbar .subtab[data-sub="settings"]').click();
    try { await page.waitForSelector('#proxy-content #set-proxy-host', { timeout: 8000 }); }
    catch (e) {
      const dbg = { active: await page.locator('.subbar .subtab.active').allInnerTexts(), pcCount: await page.locator('#proxy-content').count(), text: (await page.locator('#proxy-content').innerText().catch(() => '')).slice(0, 220).replace(/\s+/g, ' '), h2: await page.locator('.settings-card h2').allInnerTexts() };
      console.log('DEBUG_SETTINGS_CLICK=' + JSON.stringify(dbg));
      throw e;
    }
    if (!(await page.locator('#proxy-content .settings-side').count())) throw new Error('Proxy settings sub-tab should render the Settings sidebar inside Proxy');
    step('proxySubtabs', { order: subs, proxySettingsOpensSettings: true });
    await page.locator('.subbar .subtab[data-sub="intercept"]').click();
    await page.waitForSelector('#ic-req', { timeout: 8000 });

    // ===== B7: footer dock =====
    for (const id of ['#dock-logs', '#dock-issues', '#dock-flows', '#dock-intercepts', '#dock-memory', '#dock-mem-meter']) if (!(await page.locator(id).count())) throw new Error('dock item missing: ' + id);
    let dockTxt = (await page.locator('#bottom-dock').innerText()).replace(/\s+/g, ' ').trim();
    // R78 D3: the dock no longer repeats the project name — it lives only in the Project button.
    for (const part of ['Event log', 'All issues', 'Flows', 'Intercepts', 'Memory:']) if (!dockTxt.includes(part)) throw new Error('dock text missing ' + part + ': ' + dockTxt);
    if (dockTxt.includes('Project:')) throw new Error('the dock should not repeat the project name any more: ' + dockTxt);
    if (!(await page.locator('#project-name').innerText()).trim()) throw new Error('the Project button should carry the project name');
    // R79 T10/P6: the proxy listener address lives in the top bar only (Burp's status bar has no proxy item).
    if (dockTxt.includes('Proxy:')) throw new Error('the dock should not carry a Proxy: item any more: ' + dockTxt);
    if (!(await page.locator('#proxy-addr-text').innerText()).includes(proxyText)) throw new Error('top bar should show the proxy listener address ' + proxyText);
    if (!/Intercepts \(0\)/.test((await page.locator('#dock-intercepts').innerText()).replace(/\s+/g, ' '))) throw new Error('initial intercept count should be 0');
    step('footerDock', { dock: dockTxt.slice(0, 200), intercepts: 0 });

    // ===== B7 live: enable interception, hold a request -> Intercepts (1); forward -> (0) =====
    if (!(await page.locator('#ic-req').isChecked())) await page.locator('#ic-req').check();
    await page.waitForFunction(() => (document.querySelector('#ic-pill')?.textContent || '').includes('on'), null, { timeout: 8000 });
    await page.waitForTimeout(800);
    const reqPromise = sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/held-chrome`);
    reqPromise.catch(() => {});
    await page.waitForFunction(() => /Intercepts \(1\)/.test((document.querySelector('#dock-intercepts')?.innerText || '').replace(/\s+/g, ' ')), null, { timeout: 15000 });
    const heldTxt = (await page.locator('#dock-intercepts').innerText()).replace(/\s+/g, ' ').trim();
    await page.screenshot({ path: path.join(SHOT_DIR, 'r77-chrome-footer-intercept.png') });
    await page.waitForSelector('#intercept-queue .queue-item', { timeout: 8000 });
    await page.locator('#intercept-queue .queue-item').first().click();
    await page.waitForSelector('#intercept-editor-wrap textarea.msg-textarea', { timeout: 8000 });
    await page.waitForTimeout(300);
    await page.locator('#ic-forward').click();
    const pr = await reqPromise;
    if (pr.status !== 200 || !pr.body.includes('chrome-origin ok')) throw new Error('forwarded held request failed: ' + JSON.stringify(pr));
    await page.waitForFunction(() => /Intercepts \(0\)/.test((document.querySelector('#dock-intercepts')?.innerText || '').replace(/\s+/g, ' ')), null, { timeout: 12000 });
    // clicking the dock item jumps to Proxy -> Intercept
    await nav(page, 'dashboard');
    await page.locator('#dock-intercepts').click();
    await page.waitForFunction(() => document.querySelector('#nav-tabs .nav-tab.active')?.dataset.tab === 'proxy' && !!document.querySelector('#ic-req'), null, { timeout: 6000 });
    await page.locator('#ic-req').uncheck();
    await page.waitForTimeout(300);
    step('footerInterceptCountLive', { held: heldTxt, forwarded: pr.status, backToZero: true, dockClickOpensIntercept: true });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R77 SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r77-failure.png') }); } catch (_) {}
  } finally { await context.close(); await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'r77-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
