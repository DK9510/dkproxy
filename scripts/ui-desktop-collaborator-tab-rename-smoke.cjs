// R79 P72 — Collaborator tabs are renamed by double-clicking the tab name, like Repeater tabs:
// in-app Rename tab prompt pre-filled with the current name, 60-character cap, an empty name is
// refused, Cancel leaves the tab alone, a single click still just activates the tab, and the new
// name persists across a reload.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __dlg = require('./lib/app-dialog.cjs'); // R79 P10 in-app dialogs
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
const tidy = (t) => String(t || '').replace(/\s+/g, ' ').trim();
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(250); }
const tabNames = (page) => page.locator('#collab-tabstrip .collab-ctab .collab-ctab-name').evaluateAll((els) => els.map((e) => e.textContent.trim()));
const tabByName = (page, name) => page.locator('#collab-tabstrip .collab-ctab .collab-ctab-name').filter({ hasText: new RegExp('^' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$') }).first();
(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  await __dlg.install(page);
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'collab-rename-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await nav(page, 'collaborator');
    await page.waitForSelector('#collab-tabstrip', { timeout: 10000 });
    await page.waitForSelector('#collab-tabpane', { timeout: 8000 });
    const names0 = await tabNames(page);
    if (!names0.length) throw new Error('the Collaborator tab strip has no payload tab to rename');
    const tip = await page.locator('#collab-tabstrip .collab-ctab .collab-ctab-name').first().getAttribute('title');
    if (!/Double-click to rename/.test(tip || '')) throw new Error('tab name tooltip should advertise the double-click rename: ' + tip);
    step('tabStrip', { names: names0, tooltip: tip });

    // ---- 1. a second tab; double-click its name (active first, like Repeater) renames it ----
    await page.locator('#collab-tab-add').click();
    await page.waitForFunction((n) => document.querySelectorAll('#collab-tabstrip .collab-ctab').length === n + 1, names0.length, { timeout: 8000 });
    const names1 = await tabNames(page);
    const target = names1[names1.length - 1];
    await tabByName(page, target).click(); // activate (a single click never opens the rename dialog)
    await page.waitForTimeout(250);
    if (await page.locator('#app-dialog-overlay:not([hidden])').count()) throw new Error('a single click opened the rename dialog');
    await __dlg.setDefault(page, { accept: true, value: null }); // accept with the pre-filled value
    await __dlg.pause(page);
    await tabByName(page, target).dblclick();
    const dlg = await __dlg.waitOpen(page);
    if (dlg.title !== 'Rename tab') throw new Error('rename dialog title: ' + JSON.stringify(dlg.title));
    if (dlg.label !== 'Tab name') throw new Error('rename dialog label: ' + JSON.stringify(dlg.label));
    if (dlg.input !== target) throw new Error('rename dialog should be pre-filled with the tab name: ' + JSON.stringify(dlg.input));
    if (dlg.ok !== 'Rename') throw new Error('rename dialog OK label: ' + JSON.stringify(dlg.ok));
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79p72-rename-dialog.png') });
    await page.locator('#app-dialog-input').fill('Checkout OAST');
    await page.locator('#app-dialog-ok').click();
    await __dlg.waitClosed(page);
    await __dlg.resume(page);
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('Renamed tab to “Checkout OAST”'), null, { timeout: 8000 });
    await page.waitForFunction(() => [...document.querySelectorAll('#collab-tabstrip .collab-ctab-name')].some((e) => e.textContent.trim() === 'Checkout OAST'), null, { timeout: 8000 });
    const names2 = await tabNames(page);
    if (names2.includes(target)) throw new Error('the old tab name is still in the strip: ' + JSON.stringify(names2));
    step('renamedByDoubleClick', { from: target, to: 'Checkout OAST', names: names2, dialog: { title: dlg.title, label: dlg.label, ok: dlg.ok } });

    // ---- 2. a single click still just activates the tab, no dialog ----
    await tabByName(page, names1[0]).click();
    await page.waitForTimeout(300);
    const activeName = tidy(await page.locator('#collab-tabstrip .collab-ctab.active .collab-ctab-name').innerText());
    if (activeName !== names1[0]) throw new Error('clicking a tab did not activate it: ' + activeName);
    await tabByName(page, 'Checkout OAST').click();
    await page.waitForTimeout(300);
    const activeBack = tidy(await page.locator('#collab-tabstrip .collab-ctab.active .collab-ctab-name').innerText());
    if (activeBack !== 'Checkout OAST') throw new Error('clicking the renamed tab did not activate it: ' + activeBack);
    if (await page.locator('#app-dialog-overlay:not([hidden])').count()) throw new Error('a single click on the renamed tab opened a dialog');
    step('clickStillActivates', { activeFirst: activeName, activeBack });

    // ---- 3. Cancel leaves the name alone ----
    await __dlg.pause(page);
    await tabByName(page, 'Checkout OAST').dblclick();
    await __dlg.waitOpen(page);
    await page.locator('#app-dialog-cancel').click();
    await __dlg.waitClosed(page);
    await __dlg.resume(page);
    await page.waitForTimeout(300);
    if (!(await tabNames(page)).includes('Checkout OAST')) throw new Error('Cancel changed the tab name');

    // ---- 4. an empty name is refused ----
    await __dlg.pause(page);
    await tabByName(page, 'Checkout OAST').dblclick();
    await __dlg.waitOpen(page);
    await page.locator('#app-dialog-input').fill('   ');
    await page.locator('#app-dialog-ok').click();
    await __dlg.waitClosed(page);
    await __dlg.resume(page);
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('Tab name cannot be empty'), null, { timeout: 6000 });
    if (!(await tabNames(page)).includes('Checkout OAST')) throw new Error('an empty rename changed the tab name');
    step('guards', { cancelled: true, emptyRefused: true, name: 'Checkout OAST' });

    // ---- 5. a long name is capped at 60 characters ----
    const longName = 'L'.repeat(70);
    await __dlg.pause(page);
    await tabByName(page, 'Checkout OAST').dblclick();
    await __dlg.waitOpen(page);
    await page.locator('#app-dialog-input').fill(longName);
    await page.locator('#app-dialog-ok').click();
    await __dlg.waitClosed(page);
    await __dlg.resume(page);
    await page.waitForFunction(() => [...document.querySelectorAll('#collab-tabstrip .collab-ctab-name')].some((e) => e.textContent.trim() === 'L'.repeat(60)), null, { timeout: 8000 });
    const capped = (await tabNames(page)).find((n) => n.startsWith('LLL')) || '';
    if (capped.length !== 60) throw new Error('long name should be capped at 60 characters, got ' + capped.length);
    step('longNameCapped', { typed: longName.length, kept: capped.length });

    // ---- 6. the name persists across a reload ----
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    await nav(page, 'collaborator');
    await page.waitForSelector('#collab-tabstrip', { timeout: 10000 });
    await page.waitForTimeout(700);
    const namesAfter = await tabNames(page);
    if (!namesAfter.some((n) => n.length === 60 && n.startsWith('LLL'))) throw new Error('the renamed tab did not persist: ' + JSON.stringify(namesAfter.map((n) => n.slice(0, 12))));
    step('persisted', { tabs: namesAfter.map((n) => (n.length > 12 ? n.slice(0, 12) + '…' : n)) });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R79P72 COLLAB RENAME SMOKE FAILED:', results.failure);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r79p72-failure.png') }); } catch (_) {}
  } finally { await browser.close(); }
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
