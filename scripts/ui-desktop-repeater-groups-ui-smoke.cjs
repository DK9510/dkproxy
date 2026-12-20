// R79 P7 — Repeater tab groups UI smoke: numeric default tab names, the nested "Add tab to group"
// context menu (own element, not a sidebar inside the menu), the coloured group chip in front of
// its tinted tabs, the Edit group dialog (name · tab checkboxes · Select all · colour swatches ·
// Cancel / Save), collapse / expand and persistence across a reload.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __dlg = require('./lib/app-dialog.cjs'); // R79 P10 in-app dialogs
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(200); }
const tidy = (t) => String(t || '').replace(/\s+/g, ' ').trim();
(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  await __dlg.install(page);
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  // R79 P10: dialogs are in-app cards; __dlg answers them (accept by default).
  const projectName = 'rp-groups-ui-' + Date.now();
  const titles = () => page.locator('#repeater-tabs .rtab .rtab-title').allInnerTexts();
  const openGroupMenu = async (tabIndex) => {
    await page.locator('#repeater-tabs .rtab').nth(tabIndex).click({ button: 'right' });
    await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 5000 });
    await page.locator('#ctx-tab-group-open').click();
    await page.waitForSelector('#ctx-menu-sub:not([hidden])', { timeout: 4000 });
  };
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await nav(page, 'repeater');
    await page.waitForSelector('#rp-host', { timeout: 10000 });

    // ---- 1. default tab names are numbers ----
    let t = await titles();
    if (t.length !== 1 || t[0] !== '1') throw new Error('first tab should be named "1", got ' + JSON.stringify(t));
    for (let i = 0; i < 2; i++) { await page.locator('#rtab-add').click(); await page.waitForTimeout(200); }
    t = await titles();
    if (JSON.stringify(t) !== JSON.stringify(['1', '2', '3'])) throw new Error('default tab names should be 1,2,3: ' + JSON.stringify(t));
    // after closing "2" the next tab takes the free number again
    await page.locator('#repeater-tabs .rtab').nth(1).locator('.rtab-close').click();
    await page.waitForFunction(() => document.querySelectorAll('#repeater-tabs .rtab').length === 2, null, { timeout: 5000 });
    await page.locator('#rtab-add').click();
    await page.waitForFunction(() => document.querySelectorAll('#repeater-tabs .rtab').length === 3, null, { timeout: 5000 });
    t = await titles();
    // the new tab is appended at the end and takes the first free number
    if (JSON.stringify(t) !== JSON.stringify(['1', '3', '2'])) throw new Error('a new tab should reuse the first free number: ' + JSON.stringify(t));
    step('numericTabNames', { tabs: t });

    // ---- 2. right-click → Add tab to group → nested menu in its own element ----
    await page.locator('#repeater-tabs .rtab').nth(0).click({ button: 'right' });
    await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 5000 });
    const menuActs = await page.locator('#ctx-menu > button[data-act]').evaluateAll((els) => els.map((e) => e.dataset.act));
    for (const need of ['rename', 'close', 'others', 'left', 'right', 'reopen']) if (!menuActs.includes(need)) throw new Error('tab menu missing ' + need + ': ' + JSON.stringify(menuActs));
    if (!(await page.locator('#ctx-menu #ctx-tab-group-open').count())) throw new Error('"Add tab to group" row missing');
    await page.locator('#ctx-tab-group-open').click();
    await page.waitForSelector('#ctx-menu-sub:not([hidden])', { timeout: 4000 });
    const nested = await page.evaluate(() => {
      const sub = document.querySelector('#ctx-menu-sub');
      const menu = document.querySelector('#ctx-menu').getBoundingClientRect();
      const r = sub.getBoundingClientRect();
      return {
        separateElement: !document.querySelector('#ctx-menu #ctx-menu-sub'),
        items: [...sub.querySelectorAll('button[data-sub-act]')].map((b) => ({ act: b.dataset.subAct, text: b.innerText.trim() })),
        toTheRight: Math.round(r.left) >= Math.round(menu.right) - 1,
        inViewport: r.left >= 0 && r.right <= window.innerWidth,
        width: Math.round(r.width),
      };
    });
    if (!nested.separateElement) throw new Error('the nested menu must live outside #ctx-menu (it used to be clipped into a sidebar)');
    if (!nested.toTheRight) throw new Error('the nested menu should open beside the menu row: ' + JSON.stringify(nested));
    if (!nested.inViewport) throw new Error('the nested menu is off-screen: ' + JSON.stringify(nested));
    if (!nested.items.some((i) => i.act === 'set-group:__new__' && i.text === 'New tab group…')) throw new Error('nested menu missing "New tab group…": ' + JSON.stringify(nested.items));
    const subText = tidy(await page.locator('#ctx-menu-sub').innerText());
    if (/Remove from group|Edit group…/.test(subText)) throw new Error('an ungrouped tab should not offer group actions: ' + subText);
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79-group-nested-menu.png') });
    step('nestedGroupMenu', { items: nested.items.map((i) => i.text), separateElement: true, toTheRight: true, width: nested.width });

    // ---- 3. create a group from the nested menu → coloured chip + tinted tabs ----
    await __dlg.setDefault(page, { accept: true, value: 'Checkout' });
    await page.locator('#ctx-menu-sub button[data-sub-act="set-group:__new__"]').click();
    await page.waitForSelector('.rtab-group-chip', { timeout: 6000 });
    await page.waitForTimeout(300);
    const chip = await page.locator('.rtab-group-chip').evaluate((e) => ({ group: e.dataset.group, text: e.innerText.replace(/\s+/g, ' ').trim(), style: e.getAttribute('style') }));
    if (chip.group !== 'Checkout' || !/Checkout/.test(chip.text) || !/\b1\b/.test(chip.text)) throw new Error('group chip wrong: ' + JSON.stringify(chip));
    if (!/--g-bg:#[0-9a-f]{6}/i.test(String(chip.style))) throw new Error('group chip has no colour: ' + chip.style);
    if (await page.locator('.rtab.rtab-grouped').count() !== 1) throw new Error('the grouped tab should be tinted');
    const tinted = await page.locator('.rtab.rtab-grouped').first().getAttribute('style');
    if (!/--g-bg:#[0-9a-f]{6}/i.test(String(tinted))) throw new Error('grouped tab lacks the group colour: ' + tinted);
    if (!(await page.locator('.rtab-group-chip .rtgc-caret').count() === 1)) throw new Error('group chip should carry a collapse caret');
    step('groupChip', { chip: chip.text, color: String(chip.style).match(/--g-bg:#[0-9a-f]{6}/i)[0], tintedTabs: 1 });
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79-group-chip.png') });

    // ---- 4. Edit group dialog from the chip: name, checkboxes, Select all, colour, Save ----
    await page.locator('.rtab-group-chip').click();
    await page.waitForSelector('#rpg-edit-root', { timeout: 5000 });
    let dlg = await page.evaluate(() => ({
      title: document.querySelector('#rpg-edit-title').textContent.trim(),
      name: document.querySelector('#rpg-edit-name').value,
      labels: [...document.querySelectorAll('.rpg-edit-tabshead span, .rpg-edit-field label')].map((e) => e.textContent.trim()),
      rows: [...document.querySelectorAll('.rpg-edit-row')].map((r) => ({ t: r.innerText.trim(), c: r.querySelector('input').checked })),
      swatches: document.querySelectorAll('.rpg-swatch').length,
      on: document.querySelector('.rpg-swatch.on')?.dataset.color,
      buttons: [...document.querySelectorAll('.rpg-edit-foot button')].map((b) => b.innerText.trim()),
    }));
    if (dlg.title !== 'Edit group' || dlg.name !== 'Checkout') throw new Error('Edit group dialog header/name wrong: ' + JSON.stringify(dlg));
    if (!dlg.labels.includes('Group name:') || !dlg.labels.includes('Add tabs to group:')) throw new Error('Edit group labels missing: ' + JSON.stringify(dlg.labels));
    if (dlg.rows.length !== 3) throw new Error('Edit group should list every tab (3): ' + JSON.stringify(dlg.rows));
    if (dlg.rows.filter((r) => r.c).length !== 1) throw new Error('only the grouped tab should be ticked: ' + JSON.stringify(dlg.rows));
    if (dlg.swatches < 8) throw new Error('colour swatches missing: ' + dlg.swatches);
    if (JSON.stringify(dlg.buttons) !== JSON.stringify(['Cancel', 'Save'])) throw new Error('dialog buttons wrong: ' + JSON.stringify(dlg.buttons));
    // Select all toggles every checkbox, then untick the last two again
    await page.locator('#rpg-edit-selectall').click();
    let checked = await page.locator('.rpg-edit-cb:checked').count();
    if (checked !== 3) throw new Error('Select all should tick every tab, got ' + checked);
    await page.locator('#rpg-edit-selectall').click();
    checked = await page.locator('.rpg-edit-cb:checked').count();
    if (checked !== 0) throw new Error('Select all should toggle back to none, got ' + checked);
    // tick tabs 1 and 2, pick the blue swatch, rename, save
    await page.locator('.rpg-edit-row').nth(0).locator('input').check();
    await page.locator('.rpg-edit-row').nth(1).locator('input').check();
    await page.locator('.rpg-swatch[data-color="#dbeafe"]').click();
    await page.locator('#rpg-edit-name').fill('Ordinary booking');
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79-edit-group-dialog.png') });
    await page.locator('#rpg-edit-save').click();
    await page.waitForFunction(() => !document.getElementById('rpg-edit-root'), null, { timeout: 5000 });
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('Saved group “Ordinary booking” · 2 tab(s)'), null, { timeout: 8000 });
    const chip2 = await page.locator('.rtab-group-chip').evaluate((e) => ({ group: e.dataset.group, text: e.innerText.replace(/\s+/g, ' ').trim(), style: e.getAttribute('style') }));
    if (chip2.group !== 'Ordinary booking' || !/\b2\b/.test(chip2.text) || !/dbeafe/i.test(String(chip2.style))) throw new Error('chip not updated by the dialog: ' + JSON.stringify(chip2));
    if (await page.locator('.rtab.rtab-grouped').count() !== 2) throw new Error('ticking 2 tabs should tint exactly 2');
    step('editGroupDialog', { name: chip2.group, members: 2, color: '#dbeafe', selectsAll: true });

    // ---- 5. Cancel leaves the group untouched ----
    await page.locator('.rtab-group-chip').click();
    await page.waitForSelector('#rpg-edit-root', { timeout: 5000 });
    await page.locator('.rpg-edit-row').nth(2).locator('input').check();
    await page.locator('#rpg-edit-name').fill('Nope');
    await page.locator('#rpg-edit-cancel').click();
    await page.waitForFunction(() => !document.getElementById('rpg-edit-root'), null, { timeout: 5000 });
    const chip3 = await page.locator('.rtab-group-chip').evaluate((e) => ({ group: e.dataset.group, text: e.innerText.replace(/\s+/g, ' ').trim() }));
    if (chip3.group !== 'Ordinary booking' || !/\b2\b/.test(chip3.text)) throw new Error('Cancel changed the group: ' + JSON.stringify(chip3));
    step('editGroupCancel', { group: chip3.group, members: 2 });

    // ---- 6. collapse / expand the group from the chip caret ----
    const before = await page.locator('#repeater-tabs .rtab').count();
    await page.locator('.rtab-group-chip .rtgc-caret').click();
    await page.waitForFunction((n) => document.querySelectorAll('#repeater-tabs .rtab').length === n - 2, before, { timeout: 5000 });
    if (await page.locator('.rtab-group-chip.collapsed').count() !== 1) throw new Error('chip should show the collapsed state');
    await page.locator('.rtab-group-chip .rtgc-caret').click();
    await page.waitForFunction((n) => document.querySelectorAll('#repeater-tabs .rtab').length === n, before, { timeout: 5000 });
    step('collapseExpand', { tabsExpanded: before, tabsCollapsed: before - 2 });

    // ---- 7. persistence across a reload (name, colour, members) ----
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    await nav(page, 'repeater');
    await page.waitForSelector('.rtab-group-chip', { timeout: 10000 });
    await page.waitForTimeout(500);
    const after = await page.locator('.rtab-group-chip').evaluate((e) => ({ group: e.dataset.group, text: e.innerText.replace(/\s+/g, ' ').trim(), style: e.getAttribute('style') }));
    if (after.group !== 'Ordinary booking' || !/dbeafe/i.test(String(after.style))) throw new Error('group not persisted: ' + JSON.stringify(after));
    if (await page.locator('.rtab.rtab-grouped').count() !== 2) throw new Error('grouped tabs not persisted');
    const tAfter = await titles();
    if (!tAfter.includes('1')) throw new Error('numeric tab names not persisted: ' + JSON.stringify(tAfter));
    step('reloadPersistence', { group: after.group, color: '#dbeafe', groupedTabs: 2, titles: tAfter });

    // ---- 8. Remove from group in the nested menu; the chip disappears when the group empties ----
    await openGroupMenu(0);
    const subGrouped = tidy(await page.locator('#ctx-menu-sub').innerText());
    if (!/Remove from group/.test(subGrouped) || !/Edit group…/.test(subGrouped)) throw new Error('grouped tab submenu wrong: ' + subGrouped);
    const tick = (await page.locator('#ctx-menu-sub button[data-sub-act="set-group:Ordinary booking"] .ctx-check').innerText()).trim();
    if (tick !== '✓') throw new Error('the tab’s own group should be ticked in the nested menu, got ' + JSON.stringify(tick));
    await page.locator('#ctx-menu-sub button[data-sub-act="ungroup"]').click();
    await page.waitForFunction(() => document.querySelectorAll('.rtab.rtab-grouped').length === 1, null, { timeout: 6000 });
    await page.waitForFunction(() => !document.querySelector('.rtab-group-chip.collapsed') , null, { timeout: 3000 }).catch(() => {});
    await openGroupMenu(1);
    await page.locator('#ctx-menu-sub button[data-sub-act="ungroup"]').click();
    await page.waitForFunction(() => !document.querySelector('.rtab-group-chip'), null, { timeout: 6000 });
    step('ungroupEmptiesChip', { groupedTabs: await page.locator('.rtab.rtab-grouped').count(), chips: await page.locator('.rtab-group-chip').count() });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('REPEATER GROUPS UI SMOKE FAILED:', results.failure);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '97-repeater-groups-ui-failure.png') }); } catch (_) {}
  } finally { await browser.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'repeater-groups-ui-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
