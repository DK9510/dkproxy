// R53 smoke (new feature only) — Settings → Project → "Save / load settings":
//   page + buttons (Save settings to file… / Load settings from file… / Restore defaults),
//   Restore defaults resets scope + message-editor settings and persists across reload.
//   (File dialogs are covered by Go unit test settings_io_test.go: ExportSettings/ImportSettings.)
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __autosave = require('./lib/settings-autosave.cjs');
const __dlg = require('./lib/app-dialog.cjs'); // R79 P10 in-app dialogs
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(300); }
async function openPage(page, id) { await page.locator(`.settings-side [data-settings-page="${id}"]`).click(); await page.waitForTimeout(350); }
async function save(page) { await __autosave.saved(page); await page.waitForTimeout(300); }
(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  const page = await context.newPage();
  await __dlg.install(page);
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'r53-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(700);

    // 1) nav + page + buttons
    await nav(page, 'settings');
    await page.waitForSelector('.settings-side [data-settings-page="manage-settings"]', { timeout: 8000 });
    await openPage(page, 'manage-settings');
    await page.waitForSelector('#btn-settings-export', { timeout: 6000 });
    const head = (await page.locator('.settings-card h2').innerText()).trim();
    if (head !== 'Save / load settings') throw new Error('page heading wrong: ' + head);
    if (!(await page.locator('.settings-crumb').innerText()).includes('Project › Save / load settings')) throw new Error('crumb wrong');
    for (const id of ['#btn-settings-export', '#btn-settings-import', '#btn-settings-reset']) if (!(await page.locator(id).count())) throw new Error('missing ' + id);
    const btnNames = [await page.locator('#btn-settings-export').innerText(), await page.locator('#btn-settings-import').innerText(), await page.locator('#btn-settings-reset').innerText()];
    step('pageAndButtons', { heading: head, buttons: btnNames.map((x) => x.replace(/\s+/g, ' ').trim()) });
    await page.screenshot({ path: path.join(SHOT_DIR, 'r53-settings-save-load.png') });

    // 2) change two settings (scope + message editor)
    await openPage(page, 'project-scope');
    await page.waitForSelector('#set-scope-include', { timeout: 6000 });
    await page.locator('#set-scope-include').fill('https://io.test/*');
    await save(page);
    await openPage(page, 'message-editor');
    await page.waitForSelector('#btn-editor-select-font', { timeout: 6000 });
    await page.locator('#btn-editor-select-font').click();
    await page.waitForSelector('#select-font-dialog #sfd-sizes .sfd-opt[data-size="14"]', { timeout: 6000 });
    await page.locator('#sfd-sizes .sfd-opt[data-size="14"]').click();
    await page.locator('#sfd-ok').click();
    await page.waitForSelector('#select-font-dialog', { state: 'detached', timeout: 6000 });
    await page.locator('#set-editor-wrap').uncheck();
    await save(page);
    await openPage(page, 'project-scope');
    if ((await page.locator('#set-scope-include').inputValue()) !== 'https://io.test/*') throw new Error('precondition: scope not set');

    // 3) Restore defaults
    await openPage(page, 'manage-settings');
    await page.waitForSelector('#btn-settings-reset', { timeout: 6000 });
    await __dlg.plan(page, { accept: true });
    await page.locator('#btn-settings-reset').click();
    await page.waitForFunction(() => /Settings restored to defaults/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 8000 });
    await page.waitForTimeout(500);
    await openPage(page, 'project-scope');
    const scopeAfter = await page.locator('#set-scope-include').inputValue();
    if (scopeAfter.trim() !== '') throw new Error('scope include not cleared by reset: ' + JSON.stringify(scopeAfter));
    await openPage(page, 'message-editor');
    await page.waitForSelector('#btn-editor-select-font', { timeout: 6000 });
    const fontAfter = await page.locator('#set-editor-font-size').inputValue();
    const wrapAfter = await page.locator('#set-editor-wrap').isChecked();
    if (fontAfter !== '11.5' || !wrapAfter) throw new Error('message-editor settings not reset: ' + fontAfter + ' wrap=' + wrapAfter);
    step('restoreDefaults', { scopeIncludeAfter: scopeAfter, fontAfter, wrapAfter, toast: 'Settings restored to defaults' });

    // 4) reload → reset persisted
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 20000 });
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 20000 });
    await page.waitForTimeout(900);
    await nav(page, 'settings');
    await page.waitForSelector('.settings-side [data-settings-page="manage-settings"]', { timeout: 8000 });
    await openPage(page, 'project-scope');
    await page.waitForSelector('#set-scope-include', { timeout: 6000 });
    if ((await page.locator('#set-scope-include').inputValue()).trim() !== '') throw new Error('scope reset not persisted after reload');
    await openPage(page, 'message-editor');
    await page.waitForSelector('#btn-editor-select-font', { timeout: 6000 });
    if ((await page.locator('#set-editor-font-size').inputValue()) !== '11.5' || !(await page.locator('#set-editor-wrap').isChecked())) throw new Error('message-editor reset not persisted after reload');
    step('reloadPersistence', { scopeCleared: true, font: '11.5', wrap: true });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R53 SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r53-failure.png') }); } catch (_) {}
  } finally { await context.close(); await browser.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'r53-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
