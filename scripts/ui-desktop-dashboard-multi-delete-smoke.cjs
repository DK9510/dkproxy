// R79 P69 — Dashboard multi-select delete (Burp image: task list with several tasks selected and
// "Delete" in the context menu). Every task card carries a checkbox; the select bar above the list
// shows "N selected" with Select all / Delete N / None; Shift-click selects a range; right-click on a
// checked card offers "Delete N tasks"; the in-app confirm must be accepted (cancel keeps the tasks);
// the delete removes exactly the selected tasks from the project and persists across a reload.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __dlg = require('./lib/app-dialog.cjs'); // R79 P10 in-app dialogs
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(250); }
const tidy = (t) => String(t || '').replace(/\s+/g, ' ').trim();
const cardIds = (page) => page.locator('.dash-task-card').evaluateAll((els) => els.map((e) => Number(e.dataset.id)));
(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  await __dlg.install(page);
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'dash-multi-del-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    // R79 P23: tasks come from scans — run three passive scans so there are three cards to select.
    const runPassive = async () => {
      await page.keyboard.press('Control+Shift+K');
      await page.waitForSelector('#qs-input', { timeout: 6000 });
      await page.locator('#qs-input').fill('Run passive scan');
      await page.waitForTimeout(400);
      const item = page.locator('#qs-results .qs-item').filter({ hasText: 'Run passive scan' }).first();
      await item.waitFor({ timeout: 6000 });
      await item.click();
      await page.waitForFunction(() => /Passive scan: \d+ new issue/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 40000 });
      await page.waitForTimeout(400);
    };
    await runPassive(); await runPassive(); await runPassive();
    await nav(page, 'dashboard');
    await page.waitForSelector('#dash-tasks-wrap .dash-task-card', { timeout: 12000 });
    await page.waitForFunction(() => document.querySelectorAll('.dash-task-card').length >= 3, null, { timeout: 12000 });

    // ---- 1. every card has a checkbox; the select bar starts empty ----
    const cards = await page.locator('.dash-task-card').count();
    const boxes = await page.locator('.dash-task-card .dtc-check').count();
    if (boxes !== cards) throw new Error(`every task card needs a checkbox: ${boxes} of ${cards}`);
    if (!(await page.locator('#dash-selbar').isVisible())) throw new Error('the select bar is not visible');
    if (tidy(await page.locator('#dash-sel-count').innerText()) !== '0 selected') throw new Error('select bar should start at 0 selected');
    if (!(await page.locator('#dash-del-selected').isDisabled())) throw new Error('Delete should be disabled with nothing selected');
    if (!(await page.locator('#dash-sel-none').isDisabled())) throw new Error('None should be disabled with nothing selected');
    step('checkboxes', { cards, boxes, selbar: tidy(await page.locator('#dash-selbar').innerText()) });

    // ---- 2. tick two cards → "2 selected", Delete 2 ----
    const ids = await cardIds(page);
    const pick = [ids[0], ids[1]];
    for (const id of pick) await page.locator(`.dash-task-card[data-id="${id}"] .dtc-check`).click();
    await page.waitForFunction(() => (document.querySelector('#dash-sel-count')?.textContent || '').trim() === '2 selected', null, { timeout: 6000 });
    const delLabel = tidy(await page.locator('#dash-del-selected').innerText());
    if (delLabel !== 'Delete 2') throw new Error('Delete button label: ' + delLabel);
    if (await page.locator('#dash-del-selected').isDisabled()) throw new Error('Delete should be enabled with 2 selected');
    const checkedCards = await page.locator('.dash-task-card[data-checked="true"]').evaluateAll((els) => els.map((e) => Number(e.dataset.id)));
    if (JSON.stringify(checkedCards.sort()) !== JSON.stringify(pick.slice().sort())) throw new Error('checked cards wrong: ' + JSON.stringify(checkedCards));
    // ticking a checkbox must not change the detail-pane selection (card click does that)
    const rightBefore = tidy(await page.locator('#dash-right-title').innerText());
    step('tickTwo', { checked: checkedCards, label: delLabel, rightTitle: rightBefore });
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79p69-two-selected.png') });

    // ---- 3. Shift-click selects the range, None clears it ----
    await page.locator('#dash-sel-none').click();
    await page.waitForFunction(() => (document.querySelector('#dash-sel-count')?.textContent || '').trim() === '0 selected', null, { timeout: 6000 });
    await page.locator(`.dash-task-card[data-id="${ids[0]}"] .dtc-check`).click();
    await page.locator(`.dash-task-card[data-id="${ids[2]}"] .dtc-check`).click({ modifiers: ['Shift'] });
    await page.waitForFunction(() => (document.querySelector('#dash-sel-count')?.textContent || '').trim() === '3 selected', null, { timeout: 6000 });
    step('shiftRange', { count: tidy(await page.locator('#dash-sel-count').innerText()), ids });
    await page.locator('#dash-sel-none').click();
    await page.waitForFunction(() => (document.querySelector('#dash-sel-count')?.textContent || '').trim() === '0 selected', null, { timeout: 6000 });

    // ---- 4. right-click on a checked card offers "Delete 2 tasks" ----
    for (const id of pick) await page.locator(`.dash-task-card[data-id="${id}"] .dtc-check`).click();
    await page.waitForFunction(() => (document.querySelector('#dash-sel-count')?.textContent || '').trim() === '2 selected', null, { timeout: 6000 });
    await page.locator(`.dash-task-card[data-id="${pick[0]}"]`).click({ button: 'right' });
    await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 5000 });
    const menuText = tidy(await page.locator('#ctx-menu button[data-act="dash-delete"]').innerText());
    if (menuText !== 'Delete 2 tasks') throw new Error('context menu delete label: ' + menuText);
    step('bulkContextMenu', { label: menuText });
    await page.keyboard.press('Escape');
    await page.locator('#dash-task-filter').click(); // dismiss the menu
    await page.waitForTimeout(200);

    // ---- 5. the confirm names the count; cancel deletes nothing ----
    await __dlg.pause(page);
    await page.locator('#dash-del-selected').click();
    const dlg = await __dlg.waitOpen(page);
    if (dlg.title !== 'Delete 2 tasks') throw new Error('bulk confirm title: ' + JSON.stringify(dlg.title));
    if (dlg.message !== 'Delete 2 tasks from this project?') throw new Error('bulk confirm message: ' + JSON.stringify(dlg.message));
    if (dlg.ok !== 'Delete 2 tasks') throw new Error('bulk confirm OK label: ' + JSON.stringify(dlg.ok));
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79p69-confirm.png') });
    await page.locator('#app-dialog-cancel').click();
    await __dlg.waitClosed(page);
    await __dlg.resume(page);
    await page.waitForTimeout(500);
    if (await page.locator('.dash-task-card').count() !== cards) throw new Error('a cancelled delete removed tasks');
    if (tidy(await page.locator('#dash-sel-count').innerText()) !== '2 selected') throw new Error('a cancelled delete cleared the selection');
    step('cancelKeeps', { dialog: dlg, cards: await page.locator('.dash-task-card').count() });

    // ---- 6. accept → exactly the two checked tasks go ----
    await __dlg.setDefault(page, { accept: true, value: '' });
    await page.locator('#dash-del-selected').click();
    await page.waitForFunction((n) => document.querySelectorAll('.dash-task-card').length === n - 2, cards, { timeout: 10000 });
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('2 tasks deleted'), null, { timeout: 8000 });
    const left = await cardIds(page);
    if (left.some((id) => pick.includes(id))) throw new Error('a selected task survived: ' + JSON.stringify(left));
    if (tidy(await page.locator('#dash-sel-count').innerText()) !== '0 selected') throw new Error('the selection was not cleared after the delete');
    step('deletedSelected', { deleted: pick, left, toast: tidy(await page.locator('#toast').innerText()), summary: tidy(await page.locator('#dash-task-summary').innerText()) });

    // ---- 7. Select all → Delete N → the list is empty, and it stays empty after a reload ----
    const rest = await page.locator('.dash-task-card').count();
    await page.locator('#dash-sel-all').check();
    await page.waitForFunction((n) => (document.querySelector('#dash-sel-count')?.textContent || '').trim() === `${n} selected`, rest, { timeout: 6000 });
    const allLabel = tidy(await page.locator('#dash-del-selected').innerText());
    // one task left → the button keeps the single-task label "Delete"; several → "Delete N"
    const wantLabel = rest === 1 ? 'Delete' : `Delete ${rest}`;
    if (allLabel !== wantLabel) throw new Error('Delete label after Select all: ' + allLabel + ' (want ' + wantLabel + ')');
    await page.locator('#dash-del-selected').click();
    await page.waitForFunction(() => document.querySelectorAll('.dash-task-card').length === 0, null, { timeout: 10000 });
    await page.waitForFunction(() => /No tasks yet/.test(document.querySelector('#dash-tasks-wrap')?.textContent || ''), null, { timeout: 8000 });
    await page.waitForFunction(() => (document.querySelector('#dash-sel-count')?.textContent || '').trim() === '0 selected', null, { timeout: 6000 });
    if (!(await page.locator('#dash-sel-all').isDisabled())) throw new Error('Select all should be disabled when the list is empty');
    step('selectAllDeleted', { rest, label: allLabel, summary: tidy(await page.locator('#dash-task-summary').innerText()) });

    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    await nav(page, 'dashboard');
    await page.waitForTimeout(800);
    const afterReload = await page.locator('.dash-task-card').count();
    if (afterReload !== 0) throw new Error('deleted tasks came back after a reload: ' + afterReload);
    step('persisted', { cardsAfterReload: afterReload, project: projectName });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R79P69 MULTI-DELETE SMOKE FAILED:', results.failure);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r79p69-failure.png') }); } catch (_) {}
  } finally { await browser.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'dashboard-multi-delete-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
