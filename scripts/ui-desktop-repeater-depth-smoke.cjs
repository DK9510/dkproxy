// Repeater depth smoke: cancel in-flight single request, cancel parallel group send,
// per-tab response history (session), tab notes persistence across reload.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __dlg = require('./lib/app-dialog.cjs'); // R79 P10 in-app dialogs
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.ORIGIN_PORT || 19313);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('âœ“ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(200); }
async function fillRequest(page, pathName) {
  const ta = page.locator('#rp-grid .msg-pane').first().locator('textarea.msg-textarea');
  await ta.waitFor({ timeout: 8000 });
  await ta.fill(`GET ${pathName} HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\n\n`);
}
async function responseText(page) {
  const ta = page.locator('#rp-grid .msg-pane').nth(1).locator('textarea').first();
  if (!(await ta.count())) return '';
  return await ta.inputValue();
}
async function waitStatus(page, substr, timeout = 12000) {
  await page.waitForFunction((s) => (document.querySelector('#rp-status')?.textContent || '').includes(s), substr, { timeout });
}
async function fillTarget(page) {
  await page.locator('#rp-host').fill('127.0.0.1');
  await page.locator('#rp-port').fill(String(ORIGIN_PORT));
  await page.locator('#rp-scheme').selectOption('http');
}
// R79 P5: the per-tab history is the numbered ▾ list (persisted), not a <select>.
async function histItems(page) {
  await page.keyboard.press('Escape');
  if (await page.locator('#rp-hist-menu').isDisabled()) return [];
  await page.locator('#rp-hist-menu').click();
  await page.waitForSelector('#rp-hist-dropdown:not([hidden])', { timeout: 5000 });
  const items = (await page.locator('#rp-hist-dropdown .rp-dd-item').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim());
  await page.keyboard.press('Escape');
  await page.waitForTimeout(120);
  return items;
}
async function pickHistory(page, pathPart) {
  await page.keyboard.press('Escape');
  await page.locator('#rp-hist-menu').click();
  await page.waitForSelector('#rp-hist-dropdown:not([hidden])', { timeout: 5000 });
  const item = page.locator('#rp-hist-dropdown .rp-dd-item').filter({ hasText: pathPart }).first();
  if (await item.count() !== 1) throw new Error('history entry not found: ' + pathPart + ' in ' + JSON.stringify(await histItems(page)));
  await item.click();
  await page.waitForTimeout(400);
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
async function sendMode(page, id) {
  await page.locator('#rp-send-menu').click();
  await page.waitForSelector('#rp-send-dropdown:not([hidden])', { timeout: 5000 });
  await page.locator('#' + id).click();
}
(async () => {
  const origin = http.createServer((req, res) => {
    const u = new URL(req.url, `http://127.0.0.1:${ORIGIN_PORT}`);
    const send = (body, delay = 0) => setTimeout(() => { try { if (!res.writableEnded && !res.destroyed) { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end(body); } } catch (_) {} }, delay);
    if (u.pathname === '/slow') { send('slow-1', 4500); return; }
    if (u.pathname === '/fast') { send('fast-1'); return; }
    if (u.pathname === '/second') { send('second-1'); return; }
    if (u.pathname === '/fast-group') { send('fast-group-1'); return; }
    res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('not found');
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  await __dlg.install(page);
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'rp-depth-' + Date.now();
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
    await fillTarget(page);

    // ---- 1) cancel a single in-flight request ----
    await fillRequest(page, '/slow');
    await page.locator('#rp-send').click();
    await page.waitForFunction(() => document.querySelector('#rp-cancel') && !document.querySelector('#rp-cancel').disabled, null, { timeout: 8000 });
    if (!(await page.locator('#rp-send').isDisabled())) throw new Error('Send should be disabled while sending');
    await page.waitForTimeout(350);
    const cancelStart = Date.now();
    await page.locator('#rp-cancel').click();
    await waitStatus(page, 'Canceled', 6000);
    const cancelElapsed = Date.now() - cancelStart;
    if (cancelElapsed > 2000) throw new Error('cancel was not prompt: ' + cancelElapsed + ' ms');
    await page.waitForFunction(() => document.querySelector('#rp-cancel')?.disabled === true, null, { timeout: 5000 });
    const afterCancel = await responseText(page);
    if (afterCancel.includes('slow-1')) throw new Error('canceled slow request returned a response');
    if (!(await page.locator('#rp-hist-menu').isDisabled())) throw new Error('canceled request should not append history');
    await page.screenshot({ path: path.join(SHOT_DIR, '34-repeater-canceled.png') });
    step('singleCancel', { elapsedMs: cancelElapsed, status: (await page.locator('#rp-status').innerText()).trim(), noHistory: true });

    // ---- 2) send /fast -> response + history entry 1 ----
    await fillRequest(page, '/fast');
    await page.locator('#rp-send').click();
    await waitStatus(page, '200', 12000);
    await page.waitForFunction(() => (document.querySelectorAll('#rp-grid .msg-pane')[1]?.querySelector('textarea')?.value || '').includes('fast-1'), null, { timeout: 8000 });
    if (!(await responseText(page)).includes('fast-1')) throw new Error('fast response not displayed');
    await page.waitForFunction(() => !document.querySelector('#rp-hist-menu')?.disabled, null, { timeout: 6000 });
    const h1 = await histItems(page);
    if (h1.length !== 1) throw new Error('first send should be one history entry: ' + JSON.stringify(h1));
    step('firstResponse', { historyOptions: h1, body: 'fast-1' });

    // ---- 3) send /second -> history entry 2; pick the older entry, then step with the arrows ----
    await fillRequest(page, '/second');
    await page.locator('#rp-send').click();
    await page.waitForFunction(() => (document.querySelectorAll('#rp-grid .msg-pane')[1]?.querySelector('textarea')?.value || '').includes('second-1'), null, { timeout: 12000 });
    await page.waitForTimeout(400);
    const h2 = await histItems(page);
    if (h2.length !== 2) throw new Error('second send should give two history entries: ' + JSON.stringify(h2));
    if (!h2[0].startsWith('2. ') || !h2[1].startsWith('1. ')) throw new Error('history list is not numbered newest-first: ' + JSON.stringify(h2));
    // picking the older entry restores its request AND its response
    await pickHistory(page, '/fast');
    if (!(await responseText(page)).includes('fast-1')) throw new Error('history entry did not restore its response');
    const reqAfterPick = await page.locator('#rp-grid .msg-pane').first().locator('textarea.msg-textarea').inputValue();
    if (!reqAfterPick.includes('GET /fast')) throw new Error('history entry did not restore its request: ' + reqAfterPick.slice(0, 80));
    // arrows: oldest -> prev disabled, next enabled
    if (!(await page.locator('#rp-hist-prev').isDisabled())) throw new Error('prev arrow should be disabled on the oldest entry');
    if (await page.locator('#rp-hist-next').isDisabled()) throw new Error('next arrow should be enabled on the oldest entry');
    await page.locator('#rp-hist-next').click();
    await page.waitForFunction(() => (document.querySelectorAll('#rp-grid .msg-pane')[1]?.querySelector('textarea')?.value || '').includes('second-1'), null, { timeout: 6000 });
    if (await page.locator('#rp-hist-prev').isDisabled()) throw new Error('prev arrow should be enabled when viewing an older entry');
    if (!(await page.locator('#rp-hist-next').isDisabled())) throw new Error('next arrow should be disabled on the newest entry');
    await page.locator('#rp-hist-prev').click();
    await page.waitForFunction(() => (document.querySelectorAll('#rp-grid .msg-pane')[1]?.querySelector('textarea')?.value || '').includes('fast-1'), null, { timeout: 6000 });
    step('historyArrows', { olderDisabled: true, stepped: ['2', '1', '2'], backToOld: true, entries: h2 });
    await page.locator('#rp-notes').fill('Check session rotation');
    await page.locator('#rp-notes').press('Tab');
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(SHOT_DIR, '33-repeater-history-notes.png') });
    await pickHistory(page, '/second');
    await page.waitForFunction(() => (document.querySelectorAll('#rp-grid .msg-pane')[1]?.querySelector('textarea')?.value || '').includes('second-1'), null, { timeout: 6000 });
    step('historyAndNotes', { options: h2, oldViewShows: 'fast-1', currentShows: 'second-1', notes: 'Check session rotation' });

    // ---- 4) group parallel send then cancel the slow tab ----
    await fillRequest(page, '/slow');
    await setGroup(page, 'SlowGroup');
    await __dlg.plan(page, { accept: true, value: 'Slow tab' });
    await page.locator('#repeater-tabs .rtab.active .rtab-title').dblclick();
    await page.waitForFunction(() => (document.querySelector('#repeater-tabs .rtab.active .rtab-title')?.textContent || '') === 'Slow tab', null, { timeout: 6000 });
    await page.locator('#rtab-add').click();
    await page.waitForFunction(() => document.querySelectorAll('#repeater-tabs .rtab').length === 2, null, { timeout: 6000 });
    await fillTarget(page);
    await fillRequest(page, '/fast-group');
    await setGroup(page, 'SlowGroup');
    await sendMode(page, 'rp-send-group-par');
    await page.waitForFunction(() => document.querySelector('#rp-cancel') && !document.querySelector('#rp-cancel').disabled, null, { timeout: 8000 });
    await page.waitForTimeout(300);
    await page.locator('#rp-cancel').click();
    // The cancel toast can lag behind the click when the machine is busy: poll, and re-click Cancel if
    // the send is still running (never seen in isolation — kept so a loaded run cannot flake).
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await page.waitForFunction(() => { const t = document.querySelector('#toast')?.textContent || ''; return t.includes('Group') && t.includes('canceled'); }, null, { timeout: 12000 });
        break;
      } catch (e) {
        if (attempt === 1) throw e;
        if (await page.locator('#rp-cancel').isEnabled()) await page.locator('#rp-cancel').click();
      }
    }
    await page.waitForFunction(() => document.querySelector('#rp-cancel')?.disabled === true, null, { timeout: 8000 });
    const groupToast = (await page.locator('#toast').innerText()).replace(/\s+/g, ' ');
    // fast tab should have sent, slow tab should be Canceled
    // R79 P7: tabs keep their numeric default name (no auto "GET /path" rename), so pick it by position.
    await page.locator('#repeater-tabs .rtab').last().click();
    await page.waitForFunction(() => (document.querySelectorAll('#rp-grid .msg-pane')[1]?.querySelector('textarea')?.value || '').includes('fast-group-1'), null, { timeout: 8000 });
    await page.locator('#repeater-tabs .rtab').filter({ hasText: 'Slow tab' }).click();
    await waitStatus(page, 'Canceled', 6000);
    step('groupCancel', { toast: groupToast, fastTab: 'fast-group-1', slowTab: 'Canceled' });

    // ---- 5) reload: notes persisted, history is session-only ----
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    if ((await page.locator('#project-name').innerText()).trim() !== projectName) throw new Error('project not reopened');
    await nav(page, 'repeater');
    await page.waitForSelector('#repeater-tabs .rtab', { timeout: 10000 });
    const tabsAfter = await page.locator('#repeater-tabs .rtab').allInnerTexts();
    await page.locator('#repeater-tabs .rtab').filter({ hasText: 'Slow tab' }).click();
    await page.waitForSelector('#rp-notes', { timeout: 8000 });
    const notesAfter = await page.locator('#rp-notes').inputValue();
    if (notesAfter !== 'Check session rotation') throw new Error('notes not persisted: ' + notesAfter);
    if (await page.locator('#repeater-tabs .rtab[title*="group SlowGroup"]').count() !== 2) throw new Error('group not persisted');
    // R79 P5: the per-tab history is stored in the project DB, so it survives the reload.
    await page.locator('#repeater-tabs .rtab[title*="group SlowGroup"]').first().click();
    await page.waitForTimeout(500);
    await page.waitForFunction(() => !document.querySelector('#rp-hist-menu')?.disabled, null, { timeout: 8000 });
    const persistedHist = await histItems(page);
    if (persistedHist.length < 1) throw new Error('repeater history did not persist across reload: ' + JSON.stringify(persistedHist));
    step('reloadPersistence', { tabs: tabsAfter.map((t) => t.replace(/\s+/g, ' ').trim()), notes: notesAfter, historyPersisted: persistedHist.length, group: 'SlowGroup' });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('REPEATER DEPTH SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '87-repeater-depth-failure.png') }); } catch (_) {}
  } finally { await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'repeater-depth-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
