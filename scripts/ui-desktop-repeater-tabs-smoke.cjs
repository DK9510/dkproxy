// Repeater tab management smoke: duplicate tab (copies request/group/notes), tab context menu
// (duplicate/rename/close/close others/close to right, group add/rename/remove — R79 P5 dropped the
// Groups modal for the tab context menu), persistence across reload.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __dlg = require('./lib/app-dialog.cjs'); // R79 P10 in-app dialogs
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(200); }
async function setTitle(page, title) {
  await __dlg.plan(page, { accept: true, value: title });
  await page.locator('.rtab.active .rtab-title').dblclick();
  await page.waitForFunction((t) => (document.querySelector('.rtab.active .rtab-title')?.textContent || '') === t, title, { timeout: 6000 });
  await page.waitForTimeout(250);
}
// R79 P6: the tab's groups moved into the "Add tab to group ▸" flyout (Burp's tab context menu).
// R79 P7: the tab's groups live in the nested "Add tab to group" menu (#ctx-menu-sub).
async function openGroupFlyout(page) {
  if (await page.locator('#ctx-tab-group-open').count() !== 1) throw new Error('tab context menu has no "Add tab to group" item');
  await page.locator('#ctx-tab-group-open').click();
  await page.waitForSelector('#ctx-menu-sub:not([hidden])', { timeout: 4000 });
}
async function setGroup(page, group) {
  await page.locator('#repeater-tabs .rtab.active').click({ button: 'right' });
  await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 5000 });
  await openGroupFlyout(page);
  const existing = page.locator(`#ctx-menu-sub button[data-sub-act="set-group:${group}"]`);
  if (await existing.count()) await existing.first().click();
  else {
    await __dlg.plan(page, { accept: true, value: group });
    await page.locator('#ctx-menu-sub button[data-sub-act="set-group:__new__"]').click();
  }
  await page.waitForTimeout(350);
}
const activeGroup = async (page) => {
  const t = await page.locator('#repeater-tabs .rtab.active').getAttribute('title');
  const m = /group ([^·]+)/.exec(String(t || ''));
  return m ? m[1].trim() : '';
};
async function setReq(page, path, extraHeader) {
  const ta = page.locator('#rp-grid textarea.msg-textarea').first();
  await ta.waitFor({ timeout: 6000 });
  await ta.fill(`GET ${path} HTTP/1.1\nHost: 127.0.0.1:19322\nX-Tab: ${extraHeader}\n\n`);
  await page.waitForTimeout(200);
}
async function newTab(page, title, group, reqPath, extra) {
  const before = await page.locator('.rtab').count();
  await page.locator('#rtab-add').click();
  await page.waitForFunction((n) => document.querySelectorAll('.rtab').length === n, before + 1, { timeout: 6000 });
  await page.waitForTimeout(200);
  await page.locator('#rp-host').fill('127.0.0.1');
  await page.locator('#rp-port').fill('19322');
  await page.locator('#rp-scheme').selectOption('http');
  await setReq(page, reqPath, extra);
  await setTitle(page, title);
  if (group) await setGroup(page, group);
}
const tabTitles = async (page) => page.locator('.rtab .rtab-title').allInnerTexts();
(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  await __dlg.install(page);
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'repeater-tabs-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(500);
    await nav(page, 'repeater');
    await page.waitForSelector('#rp-host', { timeout: 10000 });
    if (await page.locator('#rp-duplicate').count() !== 1 || await page.locator('#rp-close-others').count() !== 1 || await page.locator('#rp-reopen-closed').count() !== 1) throw new Error('tab management toolbar buttons missing');
    if (await page.locator('#rp-group').count() !== 0 || await page.locator('#rp-groups-open').count() !== 0) throw new Error('the Groups field/modal are gone (R79 P5)');

    // ---- create Alpha(auth), Beta(auth), Gamma(billing), Delta(ungrouped) ----
    await page.locator('#rp-host').fill('127.0.0.1');
    await page.locator('#rp-port').fill('19322');
    await page.locator('#rp-scheme').selectOption('http');
    await setReq(page, '/alpha', 'one');
    await setTitle(page, 'Alpha');
    await setGroup(page, 'auth');
    await newTab(page, 'Beta', 'auth', '/beta', 'beta');
    await newTab(page, 'Gamma', 'billing', '/gamma', 'gamma');
    await newTab(page, 'Delta', '', '/delta', 'delta');
    let titles = await tabTitles(page);
    if (JSON.stringify(titles) !== JSON.stringify(['Alpha', 'Beta', 'Gamma', 'Delta'])) throw new Error('initial tabs wrong: ' + JSON.stringify(titles));
    const dots = await page.locator('.rtab .rtab-dot').count();
    if (dots !== 3) throw new Error('expected 3 group dots, got ' + dots);
    if ((await activeGroup(page)) !== '') throw new Error('Delta should be ungrouped');
    step('tabsCreated', { titles, groupDots: dots });

    // ---- duplicate Alpha from toolbar (copies request, group) ----
    await page.locator('.rtab').filter({ hasText: 'Alpha' }).first().click();
    await page.waitForFunction(() => (document.querySelector('.rtab.active .rtab-title')?.textContent || '') === 'Alpha', null, { timeout: 5000 });
    await page.locator('#rp-duplicate').click();
    await page.waitForFunction(() => document.querySelectorAll('.rtab').length === 5, null, { timeout: 8000 });
    await page.waitForFunction(() => (document.querySelector('.rtab.active .rtab-title')?.textContent || '') === 'Alpha copy', null, { timeout: 8000 });
    await page.waitForTimeout(350);
    const copyGroup = await activeGroup(page);
    const copyHost = await page.locator('#rp-host').inputValue();
    const copyReq = await page.locator('#rp-grid textarea.msg-textarea').first().inputValue();
    if (copyGroup !== 'auth' || copyHost !== '127.0.0.1' || !copyReq.includes('GET /alpha HTTP/1.1') || !copyReq.includes('X-Tab: one')) throw new Error('duplicate did not copy request/group: ' + copyGroup + ' ' + copyHost + ' ' + copyReq.slice(0, 100));
    titles = await tabTitles(page);
    if (!titles.includes('Alpha copy')) throw new Error('duplicate tab title missing');
    step('duplicateTab', { tabs: titles, copyGroup, copyHost, requestCopied: true });

    // ---- the group chip + Edit group dialog: auth -> authentication (all auth tabs stay in it) ----
    await page.waitForFunction(() => document.querySelectorAll('.rtab[title*="group auth"]').length === 3 && document.querySelectorAll('.rtab[title*="group billing"]').length === 1, null, { timeout: 6000 });
    // R79 P7: one coloured chip per group (name + member count + caret) in front of its tinted tabs.
    const chips = await page.locator('.rtab-group-chip').evaluateAll((els) => els.map((e) => ({ group: e.dataset.group, text: e.innerText.replace(/\s+/g, ' ').trim(), style: e.getAttribute('style') })));
    if (chips.length !== 2) throw new Error('expected one chip per group, got ' + JSON.stringify(chips));
    const authChip = chips.find((c) => c.group === 'auth');
    if (!authChip || !/auth/.test(authChip.text) || !/\b3\b/.test(authChip.text)) throw new Error('group chip wrong: ' + JSON.stringify(chips));
    if (await page.locator('.rtab.rtab-grouped').count() !== 4) throw new Error('grouped tabs should be tinted: ' + await page.locator('.rtab.rtab-grouped').count());
    await page.locator('.rtab').filter({ hasText: 'Alpha' }).first().click({ button: 'right' });
    await page.waitForFunction(() => { const m = document.querySelector('#ctx-menu'); return m && !m.hidden; }, null, { timeout: 5000 });
    await openGroupFlyout(page);
    const ctxGrp = (await page.locator('#ctx-menu-sub').innerText()).replace(/\s+/g, ' ');
    if (!/auth/.test(ctxGrp) || !/Edit group…/.test(ctxGrp) || !/Remove from group/.test(ctxGrp)) throw new Error('grouped tab submenu wrong: ' + ctxGrp.slice(-200));
    await page.locator('#ctx-menu-sub button[data-sub-act="edit-group"]').click();
    await page.waitForSelector('#rpg-edit-root', { timeout: 5000 });
    if ((await page.locator('#rpg-edit-title').innerText()).trim() !== 'Edit group') throw new Error('Edit group dialog title wrong');
    const dlgState = await page.evaluate(() => ({
      name: document.querySelector('#rpg-edit-name').value,
      rows: [...document.querySelectorAll('.rpg-edit-row')].map((r) => ({ t: r.innerText.trim(), c: r.querySelector('input').checked })),
      swatches: document.querySelectorAll('.rpg-swatch').length,
      on: document.querySelector('.rpg-swatch.on')?.dataset.color,
      buttons: [...document.querySelectorAll('.rpg-edit-foot button')].map((b) => b.innerText.trim()),
    }));
    if (dlgState.name !== 'auth') throw new Error('Edit group name field wrong: ' + JSON.stringify(dlgState));
    if (dlgState.rows.length !== 5) throw new Error('Edit group should list every Repeater tab: ' + JSON.stringify(dlgState.rows));
    if (dlgState.rows.filter((r) => r.c).length !== 3) throw new Error('Edit group should tick the 3 auth tabs: ' + JSON.stringify(dlgState.rows));
    if (dlgState.swatches < 8 || JSON.stringify(dlgState.buttons) !== JSON.stringify(['Cancel', 'Save'])) throw new Error('Edit group colour swatches / buttons wrong: ' + JSON.stringify(dlgState));
    // rename + a colour change in the dialog
    await page.locator('#rpg-edit-name').fill('authentication');
    await page.locator('.rpg-swatch[data-color="#dbeafe"]').click();
    await page.locator('#rpg-edit-save').click();
    await page.waitForFunction(() => !document.getElementById('rpg-edit-root'), null, { timeout: 5000 });
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('Saved group “authentication” · 3 tab(s)'), null, { timeout: 8000 });
    await page.waitForFunction(() => document.querySelectorAll('.rtab[title*="group authentication"]').length === 3, null, { timeout: 6000 });
    if ((await activeGroup(page)) !== 'authentication') throw new Error('active tab group not updated: ' + await activeGroup(page));
    const recolored = await page.locator('.rtab.rtab-grouped').first().getAttribute('style');
    if (!/dbeafe/i.test(String(recolored))) throw new Error('group colour not applied to the tabs: ' + recolored);
    const chipAfter = await page.locator('.rtab-group-chip[data-group="authentication"]').innerText();
    if (!/3/.test(chipAfter)) throw new Error('chip count wrong after rename: ' + chipAfter);
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(SHOT_DIR, '43-repeater-groups-context.png') });
    step('editGroupDialog', { chips: chips.map((c) => c.text), checked: 3, renamedTo: 'authentication', color: '#dbeafe', authTabs: await page.locator('.rtab[title*="group authentication"]').count(), billingTabs: await page.locator('.rtab[title*="group billing"]').count() });

    // ---- reload persistence ----
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 10000 });
    await nav(page, 'repeater');
    await page.waitForFunction(() => document.querySelectorAll('.rtab').length === 5, null, { timeout: 10000 });
    titles = await tabTitles(page);
    for (const t of ['Alpha', 'Alpha copy', 'Beta', 'Gamma', 'Delta']) if (!titles.includes(t)) throw new Error('tab missing after reload: ' + t + ' in ' + JSON.stringify(titles));
    if ((await activeGroup(page)) !== 'authentication') throw new Error('group not persisted across reload: ' + await activeGroup(page));
    const persistedAuth = await page.locator('.rtab[title*="group authentication"]').count();
    const persistedBilling = await page.locator('.rtab[title*="group billing"]').count();
    if (persistedAuth !== 3 || persistedBilling !== 1) throw new Error(`groups not persisted across reload: auth=${persistedAuth} billing=${persistedBilling}`);
    step('reloadPersistence', { titles, groups: ['authentication', 'billing'], authTabs: persistedAuth, billingTabs: persistedBilling });

    // ---- context menu: Close tab (Delta) ----
    await page.locator('.rtab').filter({ hasText: 'Delta' }).click({ button: 'right' });
    await page.waitForFunction(() => { const m = document.querySelector('#ctx-menu'); return m && !m.hidden; }, null, { timeout: 5000 });
    const menuText = (await page.locator('#ctx-menu').innerText()).replace(/\s+/g, ' ');
    for (const want of ['Duplicate tab', 'Rename tab', 'Close tab', 'Close other tabs', 'Close tabs to the right']) if (!menuText.includes(want)) throw new Error('context menu missing item: ' + want);
    await page.locator('#ctx-menu button[data-act="close"]').click();
    await page.waitForFunction(() => document.querySelectorAll('.rtab').length === 4, null, { timeout: 8000 });
    titles = await tabTitles(page);
    if (titles.includes('Delta')) throw new Error('Delta should be closed');
    step('contextCloseTab', { titles });

    // ---- context menu: Close other tabs (Gamma remains) ----
    await page.locator('.rtab').filter({ hasText: 'Gamma' }).click({ button: 'right' });
    await page.waitForFunction(() => { const m = document.querySelector('#ctx-menu'); return m && !m.hidden; }, null, { timeout: 5000 });
    await page.locator('#ctx-menu button[data-act="others"]').click();
    await page.waitForFunction(() => document.querySelectorAll('.rtab').length === 1, null, { timeout: 8000 });
    titles = await tabTitles(page);
    if (JSON.stringify(titles) !== JSON.stringify(['Gamma'])) throw new Error('close-others wrong: ' + JSON.stringify(titles));
    if ((await activeGroup(page)) !== 'billing') throw new Error('remaining tab group wrong: ' + await activeGroup(page));
    step('contextCloseOthers', { titles, group: 'billing' });

    // ---- context menu: Duplicate + rename, then close copy via x ----
    await page.locator('.rtab').filter({ hasText: 'Gamma' }).click({ button: 'right' });
    await page.waitForFunction(() => { const m = document.querySelector('#ctx-menu'); return m && !m.hidden; }, null, { timeout: 5000 });
    await page.locator('#ctx-menu button[data-act="dup"]').click();
    await page.waitForFunction(() => document.querySelectorAll('.rtab').length === 2 && (document.querySelector('.rtab.active .rtab-title')?.textContent || '') === 'Gamma copy', null, { timeout: 8000 });
    await page.waitForTimeout(300);
    await page.locator('.rtab.active .rtab-close').click();
    await page.waitForFunction(() => document.querySelectorAll('.rtab').length === 1, null, { timeout: 8000 });
    if (JSON.stringify(await tabTitles(page)) !== JSON.stringify(['Gamma'])) throw new Error('closing duplicate did not leave Gamma');

    // ---- add two tabs, then context menu: Close tabs to the right ----
    await page.locator('#rtab-add').click();
    await page.waitForFunction(() => document.querySelectorAll('.rtab').length === 2, null, { timeout: 6000 });
    await page.waitForTimeout(200);
    await setTitle(page, 'Tail1');
    await page.locator('#rtab-add').click();
    await page.waitForFunction(() => document.querySelectorAll('.rtab').length === 3, null, { timeout: 6000 });
    await page.waitForTimeout(200);
    await setTitle(page, 'Tail2');
    titles = await tabTitles(page);
    if (titles.length !== 3 || !titles.includes('Tail1') || !titles.includes('Tail2')) throw new Error('tail tabs wrong: ' + JSON.stringify(titles));
    await page.locator('.rtab').filter({ hasText: 'Gamma' }).click({ button: 'right' });
    await page.waitForFunction(() => { const m = document.querySelector('#ctx-menu'); return m && !m.hidden; }, null, { timeout: 5000 });
    await page.locator('#ctx-menu button[data-act="right"]').click();
    await page.waitForFunction(() => document.querySelectorAll('.rtab').length === 1, null, { timeout: 8000 });
    titles = await tabTitles(page);
    if (JSON.stringify(titles) !== JSON.stringify(['Gamma'])) throw new Error('close-right result wrong: ' + JSON.stringify(titles));
    step('contextCloseRight', { titles, addedTabs: ['Tail1', 'Tail2'] });

    // rename via context menu
    await page.locator('.rtab').filter({ hasText: 'Gamma' }).click({ button: 'right' });
    await page.waitForFunction(() => { const m = document.querySelector('#ctx-menu'); return m && !m.hidden; }, null, { timeout: 5000 });
    await __dlg.plan(page, { accept: true, value: 'Gamma renamed' });
    await page.locator('#ctx-menu button[data-act="rename"]').click();
    await page.waitForFunction(() => (document.querySelector('.rtab.active .rtab-title')?.textContent || '') === 'Gamma renamed', null, { timeout: 6000 });
    await page.waitForTimeout(350);
    step('contextRename', { titles: await tabTitles(page) });

    // ---- reload final state ----
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 10000 });
    await nav(page, 'repeater');
    await page.waitForFunction(() => document.querySelectorAll('.rtab').length === 1, null, { timeout: 10000 });
    titles = await tabTitles(page);
    if (JSON.stringify(titles) !== JSON.stringify(['Gamma renamed'])) throw new Error('final tab state not persisted: ' + JSON.stringify(titles));
    if ((await activeGroup(page)) !== 'billing') throw new Error('final group not persisted: ' + await activeGroup(page));
    step('finalReload', { titles, group: 'billing' });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('REPEATER TABS SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '78-repeater-tabs-failure.png') }); } catch (_) {}
  } finally { await browser.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'repeater-tabs-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
