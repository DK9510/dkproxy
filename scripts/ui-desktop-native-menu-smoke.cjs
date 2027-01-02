// Native-shell bridge smoke: menu actions emitted from Go ("dkproxy:menu" Wails event) route to
// the same command implementations as the Command Palette. Also seeds a flow + passive scan.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __dlg = require('./lib/app-dialog.cjs'); // R79 P10 in-app dialogs
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.ORIGIN_PORT || 19315);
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
async function menu(page, action, wait = 250) {
  await page.evaluate((a) => window.dkproxyMenuAction(a), action);
  await page.waitForTimeout(wait);
}
(async () => {
  const origin = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Set-Cookie': 'sid=1; Path=/' });
    res.end('<html><head><title>Menu page</title></head><body>hello from native menu smoke</body></html>');
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  await __dlg.install(page);
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'native-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(700);
    if (!(await page.evaluate(() => typeof window.dkproxyMenuAction === 'function'))) throw new Error('menu automation bridge missing');
    const proxyText = (await page.locator('#proxy-addr-text').innerText()).trim();
    const [ph, pp] = proxyText.split(':');
    const proxy = { host: ph || '127.0.0.1', port: Number(pp || 8080) };
    await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/menu-page`);
    await page.waitForTimeout(600);

    // ---- View menu navigation commands ----
    await menu(page, 'cmd:go-repeater');
    await page.waitForFunction(() => document.querySelector('#nav-tabs .nav-tab[data-tab="repeater"]')?.classList.contains('active'), null, { timeout: 8000 });
    await page.waitForSelector('#rp-host', { timeout: 10000 });
    const tabsBefore = await page.locator('#repeater-tabs .rtab').count();
    await menu(page, 'cmd:new-repeater');
    await page.waitForFunction((n) => document.querySelectorAll('#repeater-tabs .rtab').length === n + 1, tabsBefore, { timeout: 8000 });
    const tabsAfter = await page.locator('#repeater-tabs .rtab').count();
    step('navAndNewRepeater', { view: 'repeater', tabsBefore, tabsAfter });

    await menu(page, 'cmd:go-history');
    await page.waitForFunction(() => document.querySelector('.subtab[data-sub="history"]')?.classList.contains('active') && document.querySelector('#history-table tbody tr'), null, { timeout: 10000 });
    step('navHistory', { rows: await page.locator('#history-table tbody tr').count() });

    await menu(page, 'cmd:go-websockets');
    await page.waitForFunction(() => document.querySelector('.subtab[data-sub="websockets"]')?.classList.contains('active'), null, { timeout: 6000 });
    await menu(page, 'cmd:go-matchreplace');
    await page.waitForFunction(() => document.querySelector('.subtab[data-sub="matchreplace"]')?.classList.contains('active'), null, { timeout: 6000 });
    step('navProxySubviews', { websockets: true, matchreplace: true });

    // ---- Quick Search / Command Palette menu items ----
    await menu(page, 'ui:quicksearch', 350);
    await page.waitForSelector('#qs-overlay', { timeout: 6000 });
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#qs-overlay'), null, { timeout: 5000 });
    await menu(page, 'ui:palette', 350);
    await page.waitForSelector('#qs-overlay', { timeout: 6000 });
    const scope = (await page.locator('#qs-scopes .qs-scope.active').innerText()).trim();
    if (scope !== 'Commands') throw new Error('palette scope wrong: ' + scope);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#qs-overlay'), null, { timeout: 5000 });
    step('quickSearchAndPalette', { quickSearchOpened: true, paletteScope: scope, escaped: true });

    // ---- Actions: theme, passive scan, interception toggle, project menu ----
    const th0 = await page.evaluate(() => document.documentElement.dataset.theme);
    await menu(page, 'cmd:toggle-theme', 350);
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark', null, { timeout: 5000 });
    await menu(page, 'cmd:toggle-theme', 350);
    await menu(page, 'cmd:toggle-theme', 350);
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light', null, { timeout: 5000 });
    if (th0 !== 'light') throw new Error('initial theme unexpected: ' + th0);

    await menu(page, 'cmd:run-passive', 200);
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('Passive scan:'), null, { timeout: 12000 });
    const passiveToast = (await page.locator('#toast').innerText()).replace(/\s+/g, ' ');
    const dm = /Passive scan: (\d+) new issue/.exec(passiveToast);
    if (!dm || Number(dm[1]) < 5) throw new Error('passive scan via menu produced too few issues: ' + passiveToast);
    await page.waitForFunction(() => /All issues \((\d+)\)/.test(document.querySelector('#dock-issues')?.textContent || '') && Number((/\((\d+)\)/.exec(document.querySelector('#dock-issues').textContent) || [])[1] || 0) > 0, null, { timeout: 8000 });
    const dockIssues = (await page.locator('#dock-issues').innerText()).replace(/\s+/g, ' ');

    await menu(page, 'cmd:toggle-intercept', 200);
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('Request interception on'), null, { timeout: 8000 });
    await menu(page, 'cmd:toggle-intercept', 200);
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('Request interception off'), null, { timeout: 8000 });
    step('actions', { themeCycle: 'light→dark→system→light', passiveToast: passiveToast.slice(0, 80), dockIssues, interceptToggle: 'on→off' });

    // ---- about dialog + project menu + unknown command ----
    const dialogMsg = await new Promise(async (resolve) => {
      await __dlg.pause(page);
      await page.evaluate(() => window.dkproxyMenuAction('ui:about'));
      const __aboutCard = await __dlg.waitOpen(page);
      const __aboutMsg = __aboutCard.message;
      await __dlg.resume(page);
      await __dlg.plan(page, { accept: true });
      await __dlg.waitClosed(page);
      resolve(__aboutMsg);
    });
    if (!dialogMsg.includes('dkproxy 0.2.2')) throw new Error('about dialog wrong: ' + dialogMsg.slice(0, 100));
    await menu(page, 'cmd:new-project', 300);
    await page.waitForSelector('#project-menu', { timeout: 6000 });
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#project-menu'), null, { timeout: 5000 });
    await menu(page, 'nope:unknown', 250);
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('Unknown menu action'), null, { timeout: 6000 });
    step('aboutProjectUnknown', { about: dialogMsg.split('\n')[0], projectMenuOpened: true, unknownToasted: true });

    // ---- Issues view via menu + screenshot (R79 P5: Issues live under Target) ----
    await menu(page, 'cmd:go-issues');
    await page.waitForFunction(() => document.querySelector('#nav-tabs .nav-tab[data-tab="target"]')?.classList.contains('active'), null, { timeout: 8000 });
    await page.waitForSelector('#issue-table tbody tr', { timeout: 10000 });
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(SHOT_DIR, '36-native-menu-actions.png') });
    step('navIssues', { rows: await page.locator('#issue-table tbody tr').count(), screenshot: '36-native-menu-actions.png' });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('NATIVE MENU SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '85-native-menu-failure.png') }); } catch (_) {}
  } finally { await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'native-menu-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
