// R78 B4 smoke (new feature only) — small Settings pages whose behaviour exists:
//   Tools → Comparer (linked-scroll default), Tools → Sequencer (capture threads/throttle),
//   User interface → Performance (memory meter). Each saves, persists across reload, and the
//   memory meter toggle visibly changes the dock.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('OK ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(300); }
async function openPage(page, id) {
  await nav(page, 'settings');
  await page.waitForSelector(`.settings-side [data-settings-page="${id}"]`, { timeout: 8000 });
  await page.locator(`.settings-side [data-settings-page="${id}"]`).click();
  await page.waitForTimeout(400);
}
async function save(page) {
  await page.locator('#btn-save-settings').click();
  await page.waitForFunction(() => /Settings saved/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 8000 });
  await page.waitForTimeout(400);
}

(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  const page = await context.newPage();
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'r78b4-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(600);

    // ---- 1. Tools → Comparer ----
    await openPage(page, 'tools-comparer');
    await page.waitForSelector('#set-comparer-sync-scroll', { timeout: 6000 });
    const syncDefault = await page.locator('#set-comparer-sync-scroll').isChecked();
    if (syncDefault) throw new Error('linked scrolling should default to off (the historical fresh-draft default)');
    await page.locator('#set-comparer-sync-scroll').check();
    await save(page);
    step('comparerSaved', { wasChecked: syncDefault, nowChecked: true });

    // ---- 2. Tools → Sequencer ----
    await openPage(page, 'tools-sequencer');
    await page.waitForSelector('#set-seq-threads', { timeout: 6000 });
    await page.locator('#set-seq-threads').fill('4');
    await page.locator('#set-seq-throttle').fill('250');
    await save(page);
    step('sequencerSaved', { threads: 4, throttleMs: 250 });

    // ---- 3. Performance: memory meter toggle changes the dock ----
    const meterBefore = await page.locator('#dock-mem-meter').count();
    if (meterBefore !== 1) throw new Error('memory meter should be visible by default, found ' + meterBefore);
    await openPage(page, 'performance');
    await page.waitForSelector('#set-show-memory-meter', { timeout: 6000 });
    if (!(await page.locator('#set-show-memory-meter').isChecked())) throw new Error('memory meter toggle should default to on');
    await page.locator('#set-show-memory-meter').uncheck();
    await save(page);
    await page.waitForTimeout(500);
    const meterAfter = await page.locator('#dock-mem-meter').count();
    if (meterAfter !== 0) throw new Error('memory meter still rendered after turning it off');
    step('memoryMeterToggled', { before: meterBefore, after: meterAfter });

    // ---- 4. everything survived the reload ----
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.waitForTimeout(800);
    await openPage(page, 'tools-comparer');
    await page.waitForSelector('#set-comparer-sync-scroll', { timeout: 6000 });
    const syncReloaded = await page.locator('#set-comparer-sync-scroll').isChecked();
    if (!syncReloaded) throw new Error('comparer default did not persist across reload');
    await openPage(page, 'tools-sequencer');
    await page.waitForSelector('#set-seq-threads', { timeout: 6000 });
    const thReloaded = await page.locator('#set-seq-threads').inputValue();
    const tlReloaded = await page.locator('#set-seq-throttle').inputValue();
    if (thReloaded !== '4' || tlReloaded !== '250') throw new Error(`sequencer defaults did not persist: ${thReloaded} / ${tlReloaded}`);
    const meterReloaded = await page.locator('#dock-mem-meter').count();
    if (meterReloaded !== 0) throw new Error('memory meter came back after reload');
    step('persistedAcrossReload', { comparerSyncScroll: syncReloaded, threads: thReloaded, throttle: tlReloaded, meter: meterReloaded });
    await page.screenshot({ path: path.join(SHOT_DIR, 'r78-settings-pages2.png') });

    // ---- 5. put the defaults back so later smokes see a clean state ----
    await openPage(page, 'performance');
    await page.waitForSelector('#set-show-memory-meter', { timeout: 6000 });
    await page.locator('#set-show-memory-meter').check();
    await save(page);
    await openPage(page, 'tools-comparer');
    await page.waitForSelector('#set-comparer-sync-scroll', { timeout: 6000 });
    await page.locator('#set-comparer-sync-scroll').uncheck();
    await save(page);
    await openPage(page, 'tools-sequencer');
    await page.waitForSelector('#set-seq-threads', { timeout: 6000 });
    await page.locator('#set-seq-threads').fill('1');
    await page.locator('#set-seq-throttle').fill('0');
    await save(page);
    if (await page.locator('#dock-mem-meter').count() !== 1) throw new Error('memory meter did not come back when re-enabled');
    step('restoredDefaults', { meter: await page.locator('#dock-mem-meter').count() });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R78B4 SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r78b4-failure.png') }); } catch (_) {}
  } finally {
    await context.close(); await browser.close();
  }
  fs.writeFileSync(path.join(SHOT_DIR, 'r78b4-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
