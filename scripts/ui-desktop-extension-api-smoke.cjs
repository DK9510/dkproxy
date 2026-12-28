// R79 P25 — Extension APIs smoke: the Extensions → APIs page reports the live hook runtime and a
// real JavaScript extension (installed from the Store) fires its hooks:
//   onRequest  → adds X-Dkproxy-Ext to a proxied request (the origin sees it)
//   onResponse → reports a 5xx as an issue in Target → Issues
//   scanCheck  → reports an end-of-life Apache Server header during the passive scan
//   uiTab      → renders a tab (sandboxed iframe) in Extensions → APIs
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const ORIGIN_PORT = 19641;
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
  let sawExtHeader = '';
  const origin = http.createServer((req, res) => {
    sawExtHeader = String(req.headers['x-dkproxy-ext'] || '');
    res.setHeader('Server', 'Apache/2.2.15 (extension-smoke)');
    if (req.url.startsWith('/boom')) { res.writeHead(500, { 'Content-Type': 'text/plain' }); res.end('boom'); return; }
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('echo x-dkproxy-ext=' + (sawExtHeader || '-'));
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'ext-api-' + Date.now();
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

    // ---- 1) APIs page before any extension: every hook is live, nothing loaded ----
    await nav(page, 'extensions');
    await page.waitForSelector('#ext-tabs .subtab', { timeout: 10000 });
    await extTab(page, 'apis');
    await page.waitForSelector('#ext-hooks .ext-hook', { timeout: 8000 });
    const hooks0 = await page.evaluate(() => Array.from(document.querySelectorAll('#ext-hooks .ext-hook')).map((el) => ({
      name: el.querySelector('.ext-hook-top code')?.textContent.trim(),
      status: el.querySelector('.ext-hook-top .badge')?.textContent.trim(),
    })));
    if (hooks0.length !== 10) throw new Error('expected the 10 extension points, got ' + hooks0.length);
    for (const h of hooks0) {
      if (h.name === 'onRequest' || h.name === 'onResponse' || h.name === 'scanCheck' || h.name === 'uiTab') {
        if (!/^available/.test(h.status || '')) throw new Error('hook ' + h.name + ' is not marked available: ' + h.status);
      }
    }
    if (!(await page.locator('#ext-api-example').count())) throw new Error('the initialize(api) example is missing from the APIs page');
    if (!(await page.locator('#ext-loaded-empty').count())) throw new Error('expected the empty loaded-extensions hint before installing anything');
    step('apisPageHooks', { hooks: hooks0.map((h) => h.name + '=' + h.status) });

    // ---- 2) install the example extension from the Store ----
    await extTab(page, 'store');
    await page.waitForSelector('.ext-store-card[data-store-id="script-api-example"]', { timeout: 8000 });
    await page.locator('.ext-store-card[data-store-id="script-api-example"] .ext-store-install').click();
    await page.waitForFunction(() => /Installed/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 8000 });
    await extTab(page, 'apis');
    await page.waitForSelector('#ext-loaded .ext-loaded-item', { timeout: 8000 });
    const loaded1 = await page.evaluate(() => ({
      items: Array.from(document.querySelectorAll('#ext-loaded .ext-loaded-item')).map((el) => ({
        name: el.querySelector('.ext-loaded-top b')?.textContent.trim(),
        badges: Array.from(el.querySelectorAll('.ext-loaded-top .badge')).map((b) => b.textContent.trim()),
        text: el.innerText.replace(/\s+/g, ' ').trim().slice(0, 240),
      })),
      tabs: Array.from(document.querySelectorAll('#ext-api-tabs .ext-api-tab')).map((el) => ({ ext: el.dataset.ext, title: el.dataset.title, hasFrame: !!el.querySelector('iframe') })),
    }));
    if (loaded1.items.length !== 1 || loaded1.items[0].name !== 'Example extension (JavaScript API)') throw new Error('the installed extension is not loaded: ' + JSON.stringify(loaded1.items));
    for (const h of ['onRequest', 'onResponse', 'scanCheck', 'uiTab']) {
      if (!loaded1.items[0].badges.includes(h)) throw new Error('loaded extension is missing hook ' + h + ': ' + JSON.stringify(loaded1.items[0].badges));
    }
    if (!/example extension loaded,? dkproxy\//.test(loaded1.items[0].text)) throw new Error('api.log output missing on the loaded card: ' + loaded1.items[0].text);
    if (loaded1.tabs.length !== 1 || loaded1.tabs[0].title !== 'Example extension' || !loaded1.tabs[0].hasFrame) throw new Error('uiTab not rendered: ' + JSON.stringify(loaded1.tabs));
    const frameText = await page.frameLocator('#ext-api-tabs iframe').locator('body').innerText();
    if (!/Example extension tab/.test(frameText)) throw new Error('uiTab iframe content wrong: ' + frameText);
    step('extensionLoaded', { name: loaded1.items[0].name, hooks: loaded1.items[0].badges, tab: loaded1.tabs[0].title, frame: tidy(frameText).slice(0, 60) });
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79p25-extension-apis.png') });

    // ---- 3) onRequest fires on the wire: the origin sees the header the hook added ----
    const echo = await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/echo?x=1`);
    if (echo.status !== 200) throw new Error('proxied request failed: ' + JSON.stringify(echo));
    if (sawExtHeader !== 'example-ext') throw new Error('the onRequest hook did not reach the origin: X-Dkproxy-Ext=' + JSON.stringify(sawExtHeader) + ' body=' + echo.body);
    if (!/echo x-dkproxy-ext=example-ext/.test(echo.body)) throw new Error('origin echo wrong: ' + echo.body);
    step('onRequestOnTheWire', { originSawHeader: sawExtHeader, body: tidy(echo.body) });

    // ---- 4) onResponse fires: a 500 becomes an issue in Target → Issues ----
    const boom = await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/boom`);
    if (boom.status !== 500) throw new Error('the 500 did not come back: ' + JSON.stringify(boom));
    await nav(page, 'target');
    await page.locator('.subtab[data-tsub="issues"]').click();
    await page.waitForFunction(() => Array.from(document.querySelectorAll('#sc-issue-wrap tbody tr')).some((tr) => /Extension example: server error/.test(tr.innerText)), null, { timeout: 12000 });
    const issues1 = await page.evaluate(() => Array.from(document.querySelectorAll('#sc-issue-wrap tbody tr')).map((tr) => tr.innerText.replace(/\s+/g, ' ').trim()).filter((t) => /Extension example/.test(t)));
    if (!issues1.some((t) => /server error on \/boom/.test(t) && /\/boom/.test(t))) throw new Error('onResponse issue wrong: ' + JSON.stringify(issues1));
    step('onResponseIssue', { issues: issues1.map((t) => t.slice(0, 90)) });

    // ---- 5) scanCheck fires during the passive scan (end-of-life Apache Server header) ----
    // driven through the UI: the command palette's "Run passive scan" command (Ctrl+Shift+K)
    await page.keyboard.press('Control+Shift+K');
    await page.waitForSelector('#qs-overlay', { timeout: 6000 });
    await page.waitForSelector('#qs-input', { timeout: 6000 });
    await page.locator('#qs-input').fill('Run passive scan');
    await page.waitForTimeout(450);
    await page.waitForFunction(() => {
      const items = Array.from(document.querySelectorAll('#qs-results .qs-item'));
      return items.some((el) => /Run passive scan/i.test(el.textContent || ''));
    }, null, { timeout: 8000 });
    await page.locator('#qs-results .qs-item', { hasText: 'Run passive scan' }).first().click();
    await page.waitForFunction(() => /Passive scan:/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 30000 });
    const scan = { toast: (await page.locator('#toast').innerText()).replace(/\s+/g, ' ').trim() };
    await page.locator('.subtab[data-tsub="issues"]').click();
    await page.waitForFunction(() => Array.from(document.querySelectorAll('#sc-issue-wrap tbody tr')).some((tr) => /end-of-life Apache/.test(tr.innerText)), null, { timeout: 12000 });
    const issues2 = await page.evaluate(() => Array.from(document.querySelectorAll('#sc-issue-wrap tbody tr')).map((tr) => tr.innerText.replace(/\s+/g, ' ').trim()).filter((t) => /end-of-life Apache/.test(t)));
    if (!issues2.length) throw new Error('scanCheck issue missing after the passive scan');
    step('scanCheckIssue', { scan, issue: issues2[0].slice(0, 100) });

    // ---- 6) the APIs page shows the live call counters, and Reload extensions re-runs initialize ----
    await nav(page, 'extensions');
    await extTab(page, 'apis');
    await page.waitForSelector('#ext-loaded .ext-loaded-item', { timeout: 8000 });
    const calls = tidy(await page.locator('#ext-loaded .ext-loaded-item').first().innerText());
    // two proxied flows (/echo and /boom): onRequest + onResponse run twice each, scanCheck once per
    // flow during the passive scan
    for (const want of ['onRequest=2', 'onResponse=2', 'scanCheck=2']) {
      if (!calls.includes(want)) throw new Error('call counter ' + want + ' missing from the loaded card: ' + calls.slice(0, 260));
    }
    await page.locator('#ext-reload-api').click();
    await page.waitForFunction(() => /Extensions reloaded/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 8000 });
    await page.waitForSelector('#ext-loaded .ext-loaded-item', { timeout: 8000 });
    const afterReload = {
      items: await page.locator('#ext-loaded .ext-loaded-item').count(),
      output: tidy(await page.locator('#ext-loaded .ext-loaded-item').first().innerText()).slice(0, 200),
      hookStatus: (await page.evaluate(() => Array.from(document.querySelectorAll('#ext-hooks .ext-hook')).find((el) => (el.querySelector('code')?.textContent || '').trim() === 'onRequest')?.querySelector('.badge')?.textContent.trim())) || '',
    };
    if (afterReload.items !== 1 || !/example extension loaded/.test(afterReload.output)) throw new Error('reload did not re-run initialize: ' + JSON.stringify(afterReload));
    if (!/1 registered/.test(afterReload.hookStatus || '')) throw new Error('hook status after reload wrong: ' + afterReload.hookStatus);
    step('reloadAndCounters', { counters: calls.slice(0, 120), hookStatus: afterReload.hookStatus });
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79p25-extension-apis-after.png') });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('EXTENSION API SMOKE FAILED:', results.failure);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r79p25-extension-apis-failure.png') }); } catch (_) {}
  } finally { await browser.close(); origin.close(); }
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
