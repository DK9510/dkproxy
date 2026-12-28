// R79 P63 — the second-tier Extender APIs smoke: the "Full Extender API example" store entry uses
// every new capability and the UI wiring is proven end to end:
//   api.ui.tab        → a real suite tab in the nav strip (iframe of the hook's HTML)
//   api.ui.editorTab  → a tab inside the message editor (Proxy history detail / Repeater)
//   api.ui.contextMenu→ an item in the flow row context menu (toast carries the hook's return value)
//   api.getSetting/setSetting + api.scanCheck + api.scanner.issue → a passive-scan issue
// plus the Extensions → APIs page listing the 10 extension points.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const ORIGIN_PORT = 19862;
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
const tidy = (t) => String(t || '').replace(/\s+/g, ' ').trim();
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(250); }
async function extTab(page, tab) { await page.locator(`#ext-tabs .subtab[data-exttab="${tab}"]`).click(); await page.waitForTimeout(350); }
function sendViaProxy(proxy, url) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = http.request({ host: proxy.host, port: proxy.port, method: 'GET', path: u.href, headers: { Host: u.host, Accept: '*/*', Connection: 'close' } }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject); req.setTimeout(12000, () => req.destroy(new Error('timeout'))); req.end();
  });
}
(async () => {
  const origin = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('p63 origin ok ' + req.url);
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'ext-api2-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(700);
    const proxyText = tidy(await page.locator('#proxy-addr-text').innerText());
    const [ph, pp] = proxyText.split(':');
    const proxy = { host: ph || '127.0.0.1', port: Number(pp || 8080) };

    // ---- 1) install the full-API example from the Store ----
    await nav(page, 'extensions');
    await page.waitForSelector('#ext-tabs .subtab', { timeout: 10000 });
    await extTab(page, 'store');
    await page.waitForSelector('.ext-store-card[data-store-id="script-full-api-example"]', { timeout: 8000 });
    await page.locator('.ext-store-card[data-store-id="script-full-api-example"] .ext-store-install').click();
    await page.waitForFunction(() => /Installed/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 8000 });

    // ---- 2) Extensions → APIs lists the 10 extension points, the example registered its hooks ----
    await extTab(page, 'apis');
    await page.waitForSelector('#ext-hooks .ext-hook', { timeout: 8000 });
    const hooks = await page.evaluate(() => Array.from(document.querySelectorAll('#ext-hooks .ext-hook')).map((el) => ({
      name: el.querySelector('.ext-hook-top code')?.textContent.trim(),
      status: el.querySelector('.ext-hook-top .badge')?.textContent.trim(),
    })));
    if (hooks.length !== 10) throw new Error('expected 10 extension points, got ' + hooks.length + ' (' + hooks.map((h) => h.name).join(',') + ')');
    for (const want of ['editorTab', 'sendRequest', 'history', 'contextMenu', 'settings']) {
      const h = hooks.find((x) => x.name === want);
      if (!h) throw new Error('hook row missing: ' + want);
      if (!/^available/.test(h.status || '')) throw new Error('hook ' + want + ' is not available: ' + h.status);
    }
    await page.waitForSelector('#ext-loaded .ext-loaded-item', { timeout: 8000 });
    const loaded = tidy(await page.locator('#ext-loaded .ext-loaded-item').first().innerText());
    for (const b of ['uiTab', 'editorTab', 'contextMenu', 'scanCheck']) {
      if (!loaded.includes(b)) throw new Error('loaded card is missing hook ' + b + ': ' + loaded.slice(0, 200));
    }
    step('apiPointsAndHooks', { hooks: hooks.map((h) => h.name + '=' + h.status), loaded: loaded.slice(0, 120) });

    // ---- 3) api.ui.tab → a suite tab in the nav strip ----
    await page.waitForSelector('#nav-tabs .nav-tab-ext', { timeout: 8000 });
    const extNav = await page.evaluate(() => Array.from(document.querySelectorAll('#nav-tabs .nav-tab-ext')).map((b) => ({ text: b.textContent.trim(), tab: b.dataset.tab })));
    if (!extNav.length || !/Full API example/.test(extNav[0].text)) throw new Error('extension suite tab missing from the nav strip: ' + JSON.stringify(extNav));
    await page.locator('#nav-tabs .nav-tab-ext').first().click();
    await page.waitForSelector('#view .ext-suite-tab iframe', { timeout: 8000 });
    const frameText = await page.frameLocator('#view .ext-suite-tab iframe').locator('body').innerText();
    if (!/Rendered by a uiTab hook/.test(frameText)) throw new Error('suite tab iframe content wrong: ' + tidy(frameText).slice(0, 120));
    step('suiteTab', { navTab: extNav[0].text, frame: tidy(frameText).slice(0, 80) });

    // ---- 4) proxy a request, then the message editor offers the extension tab ----
    const r = await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/api/p63`);
    if (r.status !== 200) throw new Error('proxied request failed: ' + JSON.stringify(r));
    await page.waitForTimeout(800);
    await nav(page, 'proxy');
    if (await page.locator('.subtab[data-sub="history"]').count()) await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 12000 });
    const row = page.locator('#history-table tbody tr').filter({ hasText: '/api/p63' }).first();
    await row.click();
    await page.waitForSelector('.editor-tab-ext', { timeout: 10000 });
    const extTabLabels = await page.evaluate(() => Array.from(document.querySelectorAll('.editor-tab-ext')).map((b) => ({ text: b.textContent.trim(), view: b.dataset.view })));
    if (!extTabLabels.some((t) => t.text === 'Line count')) throw new Error('editor extension tab missing: ' + JSON.stringify(extTabLabels));
    // the request pane's tab (the first one) renders the hook's HTML for the request message
    await page.locator('.editor-tab-ext').first().click();
    await page.waitForSelector('.ext-editor-frame', { timeout: 8000 });
    const edText = await page.frameLocator('.ext-editor-frame').locator('body').innerText();
    if (!/request/.test(edText) || !/bytes/.test(edText)) throw new Error('editor tab content wrong: ' + tidy(edText).slice(0, 120));
    step('editorTab', { tabs: extTabLabels.map((t) => t.text), frame: tidy(edText).slice(0, 80) });
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79p63-extender-api-editor-tab.png') });

    // ---- 5) api.ui.contextMenu → a flow row context-menu item ----
    await row.click({ button: 'right' });
    await page.waitForSelector('#ctx-menu:not([hidden]) .ctx-heading', { timeout: 6000 });
    const extMenu = await page.evaluate(() => Array.from(document.querySelectorAll('#ctx-menu button[data-act^="ext:"]')).map((b) => b.textContent.trim()));
    if (!extMenu.some((t) => /Full API: count response bytes/.test(t))) throw new Error('extension context menu item missing: ' + JSON.stringify(extMenu));
    await page.locator('#ctx-menu button[data-act^="ext:"]', { hasText: 'Full API: count response bytes' }).first().click();
    await page.waitForFunction(() => /response \d+ bytes/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 8000 });
    const toastText = tidy(await page.locator('#toast').innerText());
    step('contextMenuItem', { items: extMenu, toast: toastText });

    // ---- 6) api.scanCheck + api.scanner.issue + per-extension settings → an issue in Target → Issues ----
    await page.keyboard.press('Control+Shift+K');
    await page.waitForSelector('#qs-overlay', { timeout: 6000 });
    await page.waitForSelector('#qs-input', { timeout: 6000 });
    await page.locator('#qs-input').fill('Run passive scan');
    await page.waitForTimeout(450);
    await page.waitForFunction(() => Array.from(document.querySelectorAll('#qs-results .qs-item')).some((el) => /Run passive scan/i.test(el.textContent || '')), null, { timeout: 8000 });
    await page.locator('#qs-results .qs-item', { hasText: 'Run passive scan' }).first().click();
    await page.waitForFunction(() => /Passive scan:/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 30000 });
    await nav(page, 'target');
    await page.locator('.subtab[data-tsub="issues"]').click();
    await page.waitForFunction(() => Array.from(document.querySelectorAll('#sc-issue-wrap tbody tr')).some((tr) => /Full API example saw GET \/api\/p63/.test(tr.innerText)), null, { timeout: 12000 });
    const issueRow = await page.evaluate(() => Array.from(document.querySelectorAll('#sc-issue-wrap tbody tr')).map((tr) => tr.innerText.replace(/\s+/g, ' ').trim()).find((t) => /Full API example saw/.test(t)) || '');
    step('scanIssue', { issue: issueRow.slice(0, 110) });

    // ---- 7) the Logger tool filter offers the "extension" source ----
    await nav(page, 'logger');
    const toolOpts = await page.evaluate(() => Array.from(document.querySelectorAll('#lg-tool option')).map((o) => o.value));
    if (!toolOpts.includes('extension')) throw new Error('Logger Tool filter is missing the extension source: ' + JSON.stringify(toolOpts));
    step('loggerToolFilter', { options: toolOpts });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('EXTENDER API SMOKE FAILED:', results.failure);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r79p63-extender-api-failure.png') }); } catch (_) {}
  } finally { await browser.close(); origin.close(); }
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
