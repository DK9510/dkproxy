// R52 smoke (new feature only) — "Add to scope" in the request context menu (Repeater + read-only
// request editors) and the HTTP history row menu: adds scheme://host[:port]/* to Project → Scope
// include rules, persists, avoids duplicates.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.R52_ORIGIN_PORT || 19621);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(300); }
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
  const origin = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('scope origin ' + req.url); });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  const page = await context.newPage();
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'r52-' + Date.now();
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
    const seeded = await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/scope-me`);
    if (seeded.status !== 200) throw new Error('seed failed');
    await page.waitForTimeout(500);

    // 1) read-only request editor menu (Proxy history detail) → Add to scope
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 10000 });
    await page.waitForSelector('#hd-grid .msg-splitter', { timeout: 8000 });
    await page.waitForFunction(() => (document.querySelector('#history-detail')?.innerText || '').includes('/scope-me'), null, { timeout: 8000 });
    await page.locator('#hd-grid .msg-pane').first().locator('textarea.msg-textarea').first().click({ button: 'right' });
    await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 5000 });
    if (!(await page.locator('#ctx-menu button[data-act="add-scope"]').count())) throw new Error('Add to scope missing in request context menu');
    await page.locator('#ctx-menu button[data-act="add-scope"]').click();
    await page.waitForFunction(() => /Added to scope: http:\/\/127\.0\.0\.1:19621\/\*/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 6000 });
    const toast1 = (await page.locator('#toast').innerText()).replace(/\s+/g, ' ').trim();
    step('addFromRequestMenu', { toast: toast1 });

    // 2) Project → Scope shows the new include rule
    await nav(page, 'settings');
    await page.waitForSelector('.settings-side [data-settings-page="project-scope"]', { timeout: 8000 });
    await page.locator('.settings-side [data-settings-page="project-scope"]').click();
    await page.waitForSelector('#set-scope-include', { timeout: 6000 });
    const scopeVal = await page.locator('#set-scope-include').inputValue();
    if (!scopeVal.split(/\r?\n/).includes(`http://127.0.0.1:${ORIGIN_PORT}/*`)) throw new Error('scope include missing new pattern: ' + JSON.stringify(scopeVal));
    step('scopeSettingUpdated', { include: scopeVal.split(/\r?\n/).filter(Boolean) });

    // 3) Repeater menu: same URL → "Already in scope", no duplicate
    await nav(page, 'repeater');
    await page.waitForSelector('#rp-grid textarea.msg-textarea', { timeout: 10000 });
    const ta = page.locator('#rp-grid textarea.msg-textarea').first();
    await ta.fill(`GET /again HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\n\n`);
    await page.waitForTimeout(300);
    await ta.click({ button: 'right' });
    await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 5000 });
    await page.locator('#ctx-menu button[data-act="add-scope"]').click();
    await page.waitForFunction(() => /Already in scope/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 6000 });
    step('duplicatePrevented', { toast: (await page.locator('#toast').innerText()).replace(/\s+/g, ' ').trim() });

    // 4) HTTP history row context menu → Add to scope
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 10000 });
    await page.locator('#history-table tbody tr').first().click({ button: 'right' });
    await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 5000 });
    if (!(await page.locator('#ctx-menu button[data-act="add-scope"]').count())) throw new Error('Add to scope missing in history row menu');
    await page.locator('#ctx-menu button[data-act="add-scope"]').click();
    await page.waitForFunction(() => /Already in scope/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 6000 });
    step('historyRowMenu', { present: true, duplicateToast: true });

    // 5) Reload → scope rule persisted
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 10000 });
    await page.waitForTimeout(900);
    await nav(page, 'settings');
    await page.locator('.settings-side [data-settings-page="project-scope"]').click();
    await page.waitForSelector('#set-scope-include', { timeout: 6000 });
    const after = await page.locator('#set-scope-include').inputValue();
    if (!after.split(/\r?\n/).includes(`http://127.0.0.1:${ORIGIN_PORT}/*`)) throw new Error('scope pattern not persisted after reload: ' + JSON.stringify(after));
    step('reloadPersistence', { include: after.split(/\r?\n/).filter(Boolean), persisted: true });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R52 SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r52-failure.png') }); } catch (_) {}
  } finally { await context.close(); await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'r52-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
