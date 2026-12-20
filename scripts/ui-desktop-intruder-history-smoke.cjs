// Intruder persistence smoke (R42 layout): the Run history row is gone and saved attacks live in the
// side panel (Settings); runs still persist and the latest run is auto-restored after reload; the
// results area shows the selected result's Request | Response side by side (or a placeholder when
// flows were not recorded). Export/import buttons remain present in the side panel.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __pane = require('./lib/intruder-pane.cjs'); // R79 P13 side panels
const __dlg = require('./lib/app-dialog.cjs'); // R79 P10 in-app dialogs
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.ORIGIN_PORT || 19321);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(200); }
async function closeResultsPopup(page) {
  const btn = page.locator('#it-popup-close');
  if (await btn.count()) { await btn.click(); await page.waitForTimeout(220); }
}
async function openResultsPopup(page) {
  if (await page.locator('#it-result-popup').count()) return;
  await page.locator('#it-open-results').click();
  await page.waitForSelector('#it-result-popup', { timeout: 8000 });
}
async function setTemplate(page, text) {
  const ta = page.locator('#it-grid textarea.msg-textarea').first();
  await ta.waitFor({ timeout: 8000 });
  await ta.fill(text);
  await page.waitForTimeout(150);
}
async function waitToast(page, text, timeout = 10000) {
  await page.waitForFunction((t) => (document.querySelector('#toast')?.textContent || '').includes(t), text, { timeout });
}
(async () => {
  const origin = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end(`ran=${req.url}`);
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  await __dlg.install(page);
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'intruder-history-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await nav(page, 'intruder');
    await page.waitForSelector('#it-host', { timeout: 10000 });

    // ---- R42 layout: no Run history control; saved attacks live in the side panel (Settings) ----
    if (await page.locator('#it-run-history').count() !== 0 || await page.locator('#it-run-info').count() !== 0) throw new Error('Run history row should be removed from the Intruder view');
    if (await page.locator('.intruder-top #it-saved, .intruder-top #it-save-attack').count() !== 0) throw new Error('saved attack controls should not sit in the toolbar rows');
    for (const sel of ['#it-saved', '#it-save-attack', '#it-delete-attack', '#it-export-attack', '#it-import-attack']) {
      if (await page.locator('#it-right ' + sel).count() !== 1) throw new Error('saved attack control missing from the side panel: ' + sel);
    }
    if (!(await page.locator('#it-right #it-saved-block').count())) throw new Error('Saved attacks block missing from the Settings panel');
    if (await page.locator('.intruder-top #it-attack').count() !== 1 || await page.locator('.intruder-top #it-start').count() !== 1) throw new Error('attack toolbar controls missing');
    step('layout', { runHistoryRow: 0, savedAttacksInSidePanel: true, attackToolbar: true });

    await page.locator('#it-host').fill('127.0.0.1');
    await page.locator('#it-port').fill(String(ORIGIN_PORT));
    await page.locator('#it-scheme').selectOption('http');
    await setTemplate(page, `GET /run/~x~ HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\n\n`);
    await __pane.showPane(page, 'payloads');
    await page.locator('.pset-values').first().fill('alpha\nhit\nbeta');
    await __pane.showPane(page, 'settings');
    await page.locator('#it-concurrency').fill('1');

    // ---- run #1 (3 payloads) ----
    await page.locator('#it-start').click();
    await page.waitForFunction(() => document.querySelectorAll('#intruder-table tbody tr').length === 3, null, { timeout: 15000 });
    await page.waitForTimeout(400);
    const t1 = (await page.locator('#intruder-table tbody').innerText()).replace(/\s+/g, ' ');
    const h1thead = (await page.locator('#intruder-table thead').innerText()).replace(/\s+/g, ' ');
for (const need of ['Status code', 'Time of day', 'Response received', 'Response completed', 'Error', 'Timeout', 'Length', 'Comment']) { if (!h1thead.includes(need)) throw new Error('results table columns wrong (missing ' + need + '): ' + h1thead); }
if (/Body preview/i.test(h1thead)) throw new Error('results table columns wrong: ' + h1thead);
if (!t1.includes('alpha') || !t1.includes('beta') || !t1.includes('hit')) throw new Error('run1 payload rows wrong: ' + t1.slice(0, 250));
await page.waitForSelector('#it-result-detail .msg-pane', { timeout: 8000 });
await page.waitForFunction(() => { const t = document.querySelector('#it-result-detail')?.innerText || ''; return t.includes('GET /run/alpha') && t.includes('ran=/run/alpha'); }, null, { timeout: 8000 });
await page.locator('#intruder-table tbody tr').nth(1).click();
await page.waitForFunction(() => { const t = document.querySelector('#it-result-detail')?.innerText || ''; return t.includes('GET /run/hit') && t.includes('ran=/run/hit'); }, null, { timeout: 8000 });
if (await page.locator('#intruder-table tbody tr.selected').count() !== 1) throw new Error('clicked result row should be highlighted');
    const st1 = (await page.locator('#it-status').innerText()).replace(/\s+/g, ' ');
    if (!/sniper/.test(st1) || !/3 request\(s\)/.test(st1)) throw new Error('run1 status wrong: ' + st1);
    if (!(await page.locator('#it-result-popup').count())) throw new Error('results popup should open when the run finishes');
step('run1', { rows: 3, status: st1, popup: true });
await closeResultsPopup(page);

    // ---- run #2 (1 payload) ----
    await __pane.showPane(page, 'payloads');
    await page.locator('.pset-values').first().fill('second');
    await page.locator('#it-start').click();
    await page.waitForFunction(() => document.querySelectorAll('#intruder-table tbody tr').length === 1, null, { timeout: 15000 });
    await page.waitForTimeout(400);
    const t2 = (await page.locator('#intruder-table tbody').innerText()).replace(/\s+/g, ' ');
    if (!t2.includes('second')) throw new Error('run2 payload row wrong: ' + t2.slice(0, 200));
await page.waitForFunction(() => { const t = document.querySelector('#it-result-detail')?.innerText || ''; return t.includes('GET /run/second') && t.includes('ran=/run/second'); }, null, { timeout: 8000 });
    step('run2', { rows: 1 });
await closeResultsPopup(page);

    // ---- save attack from the side panel (prompt) ----
    await __dlg.plan(page, { accept: true, value: 'history-attack' });
    await __pane.showPane(page, 'settings');
    await page.locator('#it-right #it-save-attack').click();
    await waitToast(page, 'Attack saved: history-attack');
    await page.waitForFunction(() => Array.from(document.querySelectorAll('#it-saved option')).some((o) => o.textContent.includes('history-attack')), null, { timeout: 8000 });
    const savedLabel = (await page.locator('#it-saved option:checked').innerText()).trim();
    if (!savedLabel.includes('history-attack')) throw new Error('saved attack not selected: ' + savedLabel);
    step('savedAttackFromSidePanel', { selected: savedLabel });

    // ---- reload: latest run auto-restored; the Results button re-opens it in the popup; saved attack present ----
await page.reload({ waitUntil: 'networkidle' });
await page.waitForSelector('#project-name', { timeout: 10000 });
await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 10000 });
await nav(page, 'intruder');
await page.waitForSelector('#it-host', { timeout: 10000 });
if (await page.locator('#it-result-popup').count()) throw new Error('results popup should be closed after reload (results remain attached to the Dashboard task)');
await page.waitForFunction(() => { const b = document.querySelector('#it-open-results'); return b && !b.hidden && /Results \(1\)/.test(b.textContent); }, null, { timeout: 10000 });
await openResultsPopup(page);
await page.waitForFunction(() => document.querySelectorAll('#intruder-table tbody tr').length === 1, null, { timeout: 8000 });
const restoredRows = (await page.locator('#intruder-table tbody').innerText()).replace(/\s+/g, ' ');
if (!restoredRows.includes('second')) throw new Error('restored latest results wrong: ' + restoredRows.slice(0, 200));
const restoredStatus = (await page.locator('#it-status').innerText()).replace(/\s+/g, ' ');
const mRun = restoredStatus.match(/Saved run #(\d+)/);
if (!mRun || !restoredStatus.includes('finished')) throw new Error('restored status wrong: ' + restoredStatus);
if (await page.locator('#it-run-history').count() !== 0) throw new Error('Run history row came back after reload');
const savedAfterReload = await page.locator('#it-saved option').allInnerTexts();
if (!savedAfterReload.some((t) => t.includes('history-attack'))) throw new Error('saved attack missing after reload');
// Selected row → Request | Response side by side (default records each result as a flow)
await page.waitForFunction(() => document.querySelectorAll('#intruder-table tbody tr.selected').length === 1, null, { timeout: 6000 });
await page.waitForSelector('#it-result-detail .msg-pane', { timeout: 8000 });
await page.waitForFunction(() => (document.querySelector('#it-result-detail')?.innerText || '').includes('GET /run/second'), null, { timeout: 8000 });
if (await page.locator('#it-result-detail .msg-pane').count() !== 2) throw new Error('restored result should show Request + Response panes');
const restoredDetail = (await page.locator('#it-result-detail').innerText()).replace(/\s+/g, ' ');
if (!/Result #1/.test(restoredDetail) || !/ran=\/run\/second/.test(restoredDetail)) throw new Error('restored result viewer wrong: ' + restoredDetail.slice(0, 200));
step('reloadPersistence', { restoredLatestRun: Number(mRun[1]), status: restoredStatus, savedAttack: 'history-attack', restoresRequestResponse: true, resultsButton: true });
await closeResultsPopup(page);

// ---- Dashboard: each run is attached as an Intruder task; Open results re-opens the popup; Delete removes tasks ----
await nav(page, 'dashboard');
await page.waitForSelector('.dash-task-card', { timeout: 10000 });
await page.waitForTimeout(500);
const intrCards = page.locator('.dash-task-card', { hasText: 'attack ·' });
const nIntr = await intrCards.count();
if (nIntr < 2) throw new Error('expected one Intruder task per run (2), got ' + nIntr);
// R79 P6: each card carries Burp's "⋮" task menu (Delete / Rename task) instead of an inline Delete.
if (await page.locator('.dash-task-card button[data-act="menu"]').count() < await page.locator('.dash-task-card').count()) throw new Error('every task card should have a task menu button');
if (await page.locator('.dash-task-card.live').count() !== 2) throw new Error('expected 2 live tasks');
// newest Intruder task = run #2 (one row: second)
await intrCards.first().locator('button[data-act="open"]').click();
await page.waitForSelector('#it-result-popup', { timeout: 8000 });
await page.waitForFunction(() => document.querySelectorAll('#intruder-table tbody tr').length === 1 && (document.querySelector('#intruder-table tbody')?.innerText || '').includes('second'), null, { timeout: 8000 });
await page.waitForSelector('#it-result-detail .msg-pane', { timeout: 8000 });
await page.waitForFunction(() => (document.querySelector('#it-result-detail')?.innerText || '').includes('GET /run/second'), null, { timeout: 8000 });
if (!(await page.locator('#it-popup-run').innerText()).includes('opened from Dashboard')) throw new Error('popup should say it was opened from the Dashboard');
// hide the toast before the screenshot (it can cover the popup footer)
await page.waitForTimeout(4200);
await page.screenshot({ path: path.join(SHOT_DIR, '42-intruder-run-history.png') });
step('dashboardTaskResults', { rows: 1, panes: 2, fromDashboard: true });
await closeResultsPopup(page);

// delete the run #2 task from the Dashboard (confirm) → card gone, the run #1 task still opens 3 rows
const beforeDel = await page.locator('.dash-task-card').count();
await __dlg.plan(page, { accept: true });
await page.locator('.dash-task-card', { hasText: 'attack ·' }).first().locator('button[data-act="menu"]').click();
await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 5000 });
if (!(await page.locator('#ctx-menu button[data-act="dash-rename"]').count())) throw new Error('task menu missing Rename task');
await page.locator('#ctx-menu button[data-act="dash-delete"]').click();
await page.waitForFunction((n) => document.querySelectorAll('.dash-task-card').length === n - 1, beforeDel, { timeout: 8000 });
if (await page.locator('.dash-task-card', { hasText: 'attack ·' }).count() !== nIntr - 1) throw new Error('Intruder task card was not deleted');
const run1Card = page.locator('.dash-task-card', { hasText: 'attack ·' }).first();
await run1Card.locator('button[data-act="open"]').click();
await page.waitForSelector('#it-result-popup', { timeout: 8000 });
await page.waitForFunction(() => document.querySelectorAll('#intruder-table tbody tr').length === 3 && (document.querySelector('#intruder-table tbody')?.innerText || '').includes('hit'), null, { timeout: 8000 });
await page.waitForFunction(() => (document.querySelector('#it-result-detail')?.innerText || '').includes('ran=/run/alpha'), null, { timeout: 8000 });
await closeResultsPopup(page);
step('taskDeleted', { before: beforeDel, after: await page.locator('.dash-task-card').count(), remainingIntruderOpensRun1: true });

// delete one live task → hidden server-side (stays hidden); New live task restores both live tasks
await __dlg.plan(page, { accept: true });
await page.locator('.dash-task-card.live').first().locator('button[data-act="menu"]').click();
await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 5000 });
await page.locator('#ctx-menu button[data-act="dash-delete"]').click();
await page.waitForFunction(() => document.querySelectorAll('.dash-task-card.live').length === 1, null, { timeout: 8000 });
await page.waitForTimeout(800);
if (await page.locator('.dash-task-card.live').count() !== 1) throw new Error('deleted live task reappeared');
await page.locator('#dash-new-live').click();
await page.waitForFunction(() => document.querySelectorAll('.dash-task-card.live').length === 2, null, { timeout: 8000 });
step('liveTaskDeleteAndRestore', { deletedOne: true, staysDeleted: true, restored: await page.locator('.dash-task-card.live').count() });

results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('INTRUDER HISTORY SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '79-intruder-history-failure.png') }); } catch (_) {}
  } finally { await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'intruder-history-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
