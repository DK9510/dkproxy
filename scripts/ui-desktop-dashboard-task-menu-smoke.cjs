// R79 P6 — Dashboard task menu smoke (Burp image_20fb02): every task card carries the "⋮" kebab that
// opens the task menu with Delete / Rename task; Rename task renames the task, the new name persists
// across a reload, an empty/cancelled rename changes nothing, a right-click on the card opens the
// same menu, and Delete removes the card. R79 P23: the live audit/crawl tasks are gone, so the
// cards come from two passive scans the smoke runs first.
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
  // One dialog plan, switched per step: accept (with a value) or dismiss.
  // R79 P10: dialogs are in-app cards; __dlg answers them (accept by default).
  const projectName = 'dash-task-menu-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    // R79 P23: tasks are created by scans now (the live audit/crawl tasks were removed).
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
    await runPassive();
    await runPassive();
    await nav(page, 'dashboard');
    await page.waitForSelector('#dash-tasks-wrap .dash-task-card', { timeout: 12000 });
    await page.waitForFunction(() => document.querySelectorAll('.dash-task-card').length >= 2, null, { timeout: 10000 });
    const cards = await page.locator('.dash-task-card').count();
    if (await page.locator('.dash-task-card button[data-act="menu"]').count() !== cards) throw new Error('every task card should have a "⋮" task menu button');
    if (await page.locator('.dash-task-card button[data-act="delete"]').count() !== 0) throw new Error('the inline Delete button should be gone (Burp keeps it in the task menu)');
    step('kebabOnEveryCard', { cards, kebab: cards });

    // ---- 1. kebab → menu with Delete + Rename task ----
    const live = page.locator('.dash-task-card').first();
    const liveId = await live.getAttribute('data-id');
    const liveTitle = tidy(await live.locator('.dtc-title').innerText());
    await live.locator('button[data-act="menu"]').click();
    await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 5000 });
    const items = await page.locator('#ctx-menu button[data-act]').evaluateAll((els) => els.map((e) => ({ act: e.dataset.act, text: e.innerText.trim() })));
    if (JSON.stringify(items.map((i) => i.act)) !== JSON.stringify(['dash-delete', 'dash-rename'])) throw new Error('task menu items wrong: ' + JSON.stringify(items));
    if (items[0].text !== 'Delete' || items[1].text !== 'Rename task') throw new Error('task menu labels wrong: ' + JSON.stringify(items));
    step('taskMenu', { items: items.map((i) => i.text), acts: items.map((i) => i.act) });
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79-dashboard-task-menu.png') });

    // ---- 2. Rename task: prompt pre-filled with the title, card + right pane + toast update ----
    await __dlg.setDefault(page, { accept: true, value: '5. Enumerate-unauth endpoints' });
    await page.locator('#ctx-menu button[data-act="dash-rename"]').click();
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('Renamed task to “5. Enumerate-unauth endpoints”'), null, { timeout: 8000 });
    await page.waitForFunction(() => [...document.querySelectorAll('.dash-task-card .dtc-title')].some((e) => e.textContent.trim() === '5. Enumerate-unauth endpoints'), null, { timeout: 8000 });
    await page.locator('.dash-task-card').filter({ hasText: '5. Enumerate-unauth endpoints' }).first().click();
    await page.waitForTimeout(300);
    const rightTitle = tidy(await page.locator('#dash-right-title').innerText());
    if (rightTitle !== '5. Enumerate-unauth endpoints') throw new Error('right pane title did not follow the rename: ' + rightTitle);
    if (await page.locator('.dash-task-card').count() !== cards) throw new Error('renaming a task must not create an extra task');
    step('renamed', { from: liveTitle, to: rightTitle, cards: await page.locator('.dash-task-card').count() });

    // ---- 3. the new title persists across a reload ----
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    await nav(page, 'dashboard');
    await page.waitForSelector('#dash-tasks-wrap .dash-task-card', { timeout: 12000 });
    await page.waitForTimeout(600);
    const renamedCards = await page.locator('.dash-task-card', { hasText: '5. Enumerate-unauth endpoints' }).count();
    if (renamedCards !== 1) throw new Error('renamed task title did not persist: ' + renamedCards);
    if (await page.locator('.dash-task-card').count() !== cards) throw new Error('the task list changed across a reload');
    step('renamePersisted', { renamedCards, cards, id: liveId });

    // ---- 4. cancelled and empty renames change nothing ----
    const card = page.locator('.dash-task-card').filter({ hasText: '5. Enumerate-unauth endpoints' }).first();
    await card.locator('button[data-act="menu"]').click();
    await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 5000 });
    await __dlg.setDefault(page, { accept: false });
    await page.locator('#ctx-menu button[data-act="dash-rename"]').click();
    await page.waitForTimeout(500);
    await card.locator('button[data-act="menu"]').click();
    await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 5000 });
    await __dlg.setDefault(page, { accept: true, value: '   ' });
    await page.locator('#ctx-menu button[data-act="dash-rename"]').click();
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('Task name cannot be empty'), null, { timeout: 6000 });
    if (await page.locator('.dash-task-card', { hasText: '5. Enumerate-unauth endpoints' }).count() !== 1) throw new Error('a cancelled/empty rename changed the title');
    step('renameGuards', { cancelled: true, emptyRefused: true, title: '5. Enumerate-unauth endpoints' });

    // ---- 5. right-click on the card opens the same task menu ----
    await card.click({ button: 'right' });
    await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 5000 });
    const rcActs = await page.locator('#ctx-menu button[data-act]').evaluateAll((els) => els.map((e) => e.dataset.act));
    if (JSON.stringify(rcActs) !== JSON.stringify(['dash-delete', 'dash-rename'])) throw new Error('right-click task menu wrong: ' + JSON.stringify(rcActs));
    step('cardRightClick', { acts: rcActs });

    // ---- 6. Delete from the task menu removes the card (confirm accepted) ----
    const beforeDel = await page.locator('.dash-task-card').count();
    await __dlg.setDefault(page, { accept: true, value: '' });
    await page.locator('#ctx-menu button[data-act="dash-delete"]').click();
    await page.waitForFunction((n) => document.querySelectorAll('.dash-task-card').length === n - 1, beforeDel, { timeout: 8000 });
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('Task deleted'), null, { timeout: 6000 });
    if (await page.locator('.dash-task-card', { hasText: '5. Enumerate-unauth endpoints' }).count() !== 0) throw new Error('task card still present after Delete from the task menu');
    step('deletedFromMenu', { before: beforeDel, after: await page.locator('.dash-task-card').count() });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('DASHBOARD TASK MENU SMOKE FAILED:', results.failure);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '96-dashboard-task-menu-failure.png') }); } catch (_) {}
  } finally { await browser.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'dashboard-task-menu-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
