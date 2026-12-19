// Locator saved searches smoke (clone R18): save the current Locator query under a name,
// load + run it (params restored), same-name update is case-insensitive, blank name refused,
// delete; list persists across a page reload (SQLite locator_saved).
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const net = require('net');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(300); }
function freePort() { return new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); }); }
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
  const origin = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    if (req.url.startsWith('/alpha')) res.end('<html><body>saved-search alpha-needle in the body</body></html>');
    else res.end('<html><body>saved-search beta token=12345 in the body</body></html>');
  });
  await new Promise((r) => origin.listen(originPort, '127.0.0.1', r));
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'loc-saved-' + Date.now();
  const optTexts = async () => (await page.locator('#loc-saved option').allInnerTexts()).map((s) => s.trim());
  const savedCount = async () => (await optTexts()).length; // includes the placeholder option
  const rows = () => page.locator('#loc-table tbody tr').count();
  const toastText = async () => (await page.locator('#toast').innerText().catch(() => '')).replace(/\s+/g, ' ');
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(650);
    const proxyText = (await page.locator('#proxy-addr-text').innerText()).trim();
    const [ph, pp] = proxyText.split(':');
    const proxy = { host: ph || '127.0.0.1', port: Number(pp || 8080) };
    await sendViaProxy(proxy, `http://127.0.0.1:${originPort}/alpha`);
    await sendViaProxy(proxy, `http://127.0.0.1:${originPort}/beta`);
    await page.waitForTimeout(700);

    // ---- save two searches (case-sensitive text search; regex search) ----
    await nav(page, 'locator');
    await page.waitForSelector('#loc-saved', { timeout: 10000 });
    await page.waitForTimeout(350);
    if (await savedCount() !== 1) throw new Error('fresh project should show only the placeholder option, got ' + JSON.stringify(await optTexts()));
    await page.locator('#loc-case').check();
    await page.locator('#loc-text').fill('alpha-needle');
    await page.locator('#loc-saved-name').fill('Alpha needle');
    await page.locator('#loc-saved-save').click();
    await page.waitForFunction(() => document.querySelectorAll('#loc-saved option').length === 2, null, { timeout: 8000 });
    if ((await page.locator('#loc-saved').inputValue()) === '') throw new Error('saved search should stay selected after Save');
    if (!(await toastText()).includes('Saved search')) throw new Error('save toast missing: ' + await toastText());
    await page.locator('#loc-regex').check();
    await page.locator('#loc-text').fill('token=[0-9]+');
    await page.locator('#loc-saved-name').fill('Token values');
    await page.locator('#loc-saved-save').click();
    await page.waitForFunction(() => document.querySelectorAll('#loc-saved option').length === 3, null, { timeout: 8000 });
    let opts = await optTexts();
    if (!opts.some((t) => t === 'Alpha needle') || !opts.some((t) => t === 'Token values')) throw new Error('saved option labels wrong: ' + JSON.stringify(opts));
    step('savedTwo', { options: opts, selected: await page.locator('#loc-saved option:checked').innerText() });

    // ---- load + run "Alpha needle": params restored, 1 hit ----
    await page.locator('#loc-saved').selectOption({ label: 'Alpha needle' });
    await page.locator('#loc-saved-load').click();
    await page.waitForFunction(() => document.querySelector('#loc-text')?.value === 'alpha-needle', null, { timeout: 8000 });
    await page.waitForFunction(() => document.querySelectorAll('#loc-table tbody tr').length === 1, null, { timeout: 10000 });
    await page.waitForFunction(() => /1 hit/.test(document.querySelector('#loc-status')?.textContent || ''), null, { timeout: 8000 });
    if (await page.locator('#loc-case').isChecked() !== true) throw new Error('saved matchCase should be restored');
    if (await page.locator('#loc-regex').isChecked() !== false) throw new Error('saved regex should be restored (false)');
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(SHOT_DIR, '94-locator-saved-searches.png') });
    step('loadSaved', { text: await page.locator('#loc-text').inputValue(), rows: await rows(), status: (await page.locator('#loc-status').innerText()).replace(/\s+/g, ' ') });

    // ---- saved searches persist across reload ----
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#nav-tabs', { timeout: 12000 });
    await nav(page, 'locator');
    await page.waitForSelector('#loc-saved', { timeout: 10000 });
    await page.waitForFunction(() => document.querySelectorAll('#loc-saved option').length === 3, null, { timeout: 8000 });
    opts = await optTexts();
    if (!opts.includes('Alpha needle') || !opts.includes('Token values')) throw new Error('saved searches missing after reload: ' + JSON.stringify(opts));
    step('savedPersist', { options: opts });

    // ---- same name in another case updates in place; load runs the new query ----
    await page.locator('#loc-text').fill('beta');
    await page.locator('#loc-case').uncheck();
    await page.locator('#loc-regex').uncheck();
    await page.locator('#loc-saved-name').fill('alpha NEEDLE');
    await page.locator('#loc-saved-save').click();
    await page.waitForFunction(() => /Saved search/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 8000 });
    await page.waitForFunction(() => Array.from(document.querySelectorAll('#loc-saved option')).some((o) => o.textContent.trim() === 'alpha NEEDLE'), null, { timeout: 8000 });
    if (await savedCount() !== 3) throw new Error('same-name save should update, not add: ' + JSON.stringify(await optTexts()));
    await page.locator('#loc-saved-load').click();
    await page.waitForFunction(() => document.querySelector('#loc-text')?.value === 'beta', null, { timeout: 8000 });
    await page.waitForFunction(() => document.querySelectorAll('#loc-table tbody tr').length === 1, null, { timeout: 10000 });
    if (await page.locator('#loc-case').isChecked() !== false) throw new Error('updated saved params should have matchCase false');
    step('updateByName', { options: await optTexts(), loaded: 'beta', rows: await rows() });

    // ---- blank name refused; delete removes and persists ----
    await page.locator('#loc-saved-name').fill('   ');
    await page.locator('#loc-saved-save').click();
    await page.waitForFunction(() => /Enter a name/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 6000 });
    if (await savedCount() !== 3) throw new Error('blank name must not add a saved search');
    await page.locator('#loc-saved').selectOption({ label: 'Token values' });
    await page.locator('#loc-saved-del').click();
    await page.waitForFunction(() => document.querySelectorAll('#loc-saved option').length === 2, null, { timeout: 8000 });
    opts = await optTexts();
    if (opts.includes('Token values')) throw new Error('deleted saved search still listed: ' + JSON.stringify(opts));
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#nav-tabs', { timeout: 12000 });
    await nav(page, 'locator');
    await page.waitForSelector('#loc-saved', { timeout: 10000 });
    await page.waitForFunction(() => document.querySelectorAll('#loc-saved option').length === 2, null, { timeout: 8000 });
    step('deletePersists', { options: await optTexts() });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('LOCATOR SAVED SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '95-locator-saved-failure.png') }); } catch (_) {}
  } finally { await browser.close(); try { origin.close(); } catch (_) {} }
  fs.writeFileSync(path.join(SHOT_DIR, 'locator-saved-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
