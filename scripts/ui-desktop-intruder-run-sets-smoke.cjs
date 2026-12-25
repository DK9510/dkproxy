// R79 P15 smoke — per-run payload sets + the Add ~ position button.
//
// Proves against a real origin:
//   · the attack window's Payloads pane shows "Payloads used by this run" — the payloads that run
//     submitted (the expanded, processed list), stored with the run;
//   · a second run with different payloads gets its own block (no bleed from the first run);
//   · a past run re-opened from the Dashboard task shows THAT run's payloads while the live config
//     still holds the latest run's payloads — and it survives a reload (persisted with the run);
//   · a pitchfork run with two payload sets offers a set selector and shows each set's values;
//   · "Add ~" wraps the selected text in ~ markers in the Intruder request template (it used to be
//     dead: the click handler passed the PointerEvent as the grid selector) and in the attack
//     window's Positions tab.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __pane = require('./lib/intruder-pane.cjs'); // R79 P13 side panels
const __dlg = require('./lib/app-dialog.cjs'); // R79 P10 in-app dialogs
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(200); }
async function closeResultsPopup(page) { const btn = page.locator('#it-popup-close'); if (await btn.count()) { await btn.click(); await page.waitForTimeout(220); } }
async function showWindowPane(page, name) {
  const btn = page.locator(`#it-win-rail .it-rail-btn[data-itrail="${name}"]`);
  if (await btn.count() && !(await btn.evaluate((b) => b.classList.contains('active')))) { await btn.click(); await page.waitForTimeout(250); }
}
async function setTemplate(page, text) {
  const ta = page.locator('#it-grid textarea.msg-textarea').first();
  await ta.waitFor({ timeout: 8000 });
  await ta.fill(text);
  await page.waitForTimeout(150);
}
// select a substring in the template textarea the way a user does (focus + selection), then dispatch
// the 'select' event the editor listens for
async function selectInTemplate(page, needle) {
  const ok = await page.evaluate((n) => {
    const t = document.querySelector('#it-grid textarea.msg-textarea');
    if (!t) return false;
    const i = t.value.indexOf(n);
    if (i < 0) return false;
    t.focus();
    t.setSelectionRange(i, i + n.length);
    t.dispatchEvent(new Event('select', { bubbles: true }));
    return true;
  }, needle);
  if (!ok) throw new Error('could not select ' + needle + ' in the template');
  await page.waitForTimeout(120);
}

(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const seen = [];
  const origin = http.createServer((req, res) => { seen.push(req.url); res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('ran=' + req.url); });
  await new Promise((r) => origin.listen(0, '127.0.0.1', r));
  const port = origin.address().port;
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  await __dlg.install(page);
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'it-runsets-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(400);
    await nav(page, 'intruder');
    await page.waitForSelector('#it-host', { timeout: 10000 });
    await page.locator('#it-host').fill('127.0.0.1');
    await page.locator('#it-port').fill(String(port));
    await page.locator('#it-scheme').selectOption('http');
    await __pane.showPane(page, 'payloads');
    await setTemplate(page, `GET /rs/~x~ HTTP/1.1\nHost: 127.0.0.1:${port}\n\n`);
    await page.locator('.pset-values').first().fill('one\ntwo');
    await __pane.showPane(page, 'settings');
    await page.locator('#it-concurrency').fill('1');

    // ---- 1. run #1 (payloads one, two) → the window shows this run's payloads ----
    await page.locator('#it-start').click();
    await page.waitForFunction(() => document.querySelectorAll('#intruder-table tbody tr').length === 3, null, { timeout: 15000 });
    await page.waitForSelector('#it-result-popup', { timeout: 8000 });
    await showWindowPane(page, 'payloads');
    await page.waitForSelector('#itw-run-sets', { timeout: 6000 });
    const r1 = await page.evaluate(() => ({
      values: document.querySelector('#itw-run-values')?.value ?? null,
      readonly: !!document.querySelector('#itw-run-values')?.readOnly,
      count: document.querySelector('#itw-run-count')?.textContent || '',
      requests: document.querySelector('#itw-run-requests')?.textContent || '',
      type: document.querySelector('.bp-run-type')?.textContent || '',
      note: document.querySelector('#itw-run-note')?.textContent || '',
      nextHead: document.querySelector('#itw-next-head')?.textContent || '',
    }));
    if (r1.values !== 'one\ntwo') throw new Error('run #1 payloads block wrong: ' + JSON.stringify(r1));
    if (!r1.readonly) throw new Error('the run payloads box must be read-only');
    if (r1.count !== '2' || r1.requests !== '3') throw new Error('run #1 counts wrong (2 payloads + baseline = 3 requests): ' + JSON.stringify(r1));
    if (!/run #\d+/.test(r1.note)) throw new Error('run payloads note should name the run: ' + r1.note);
    step('run1OwnPayloads', { values: r1.values, count: r1.count, requests: r1.requests, type: r1.type, note: r1.note });
    await closeResultsPopup(page);

    // ---- 2. run #2 with different payloads (three) ----
    await __pane.showPane(page, 'payloads');
    await page.locator('.pset-values').first().fill('three');
    await __pane.showPane(page, 'settings');
    await page.locator('#it-start').click();
    await page.waitForFunction(() => document.querySelectorAll('#intruder-table tbody tr').length === 2, null, { timeout: 15000 });
    await page.waitForSelector('#it-result-popup', { timeout: 8000 });
    await showWindowPane(page, 'payloads');
    await page.waitForSelector('#itw-run-sets', { timeout: 6000 });
    const r2 = await page.evaluate(() => ({ values: document.querySelector('#itw-run-values')?.value, count: document.querySelector('#itw-run-count')?.textContent }));
    if (r2.values !== 'three' || r2.count !== '1') throw new Error('run #2 payloads block wrong: ' + JSON.stringify(r2));
    step('run2OwnPayloads', r2);
    await closeResultsPopup(page);

    // ---- 3. the PAST run (run #1) keeps its own payloads, though the live config holds "three" ----
    await nav(page, 'dashboard');
    await page.waitForSelector('.dash-task-card', { timeout: 10000 });
    await page.waitForTimeout(500);
    const cards = page.locator('.dash-task-card', { hasText: 'attack ·' });
    const nCards = await cards.count();
    if (nCards < 2) throw new Error('expected an Intruder task card per run, got ' + nCards);
    await cards.nth(1).locator('button[data-act="open"]').click(); // 2nd newest = run #1
    await page.waitForSelector('#it-result-popup', { timeout: 8000 });
    await page.waitForFunction(() => document.querySelectorAll('#intruder-table tbody tr').length === 3, null, { timeout: 8000 });
    await showWindowPane(page, 'payloads');
    await page.waitForSelector('#itw-run-sets', { timeout: 6000 });
    const past = await page.evaluate(() => ({
      values: document.querySelector('#itw-run-values')?.value,
      rowsText: (document.querySelector('#intruder-table tbody')?.innerText || '').replace(/\s+/g, ' ').slice(0, 120),
    }));
    if (past.values !== 'one\ntwo') throw new Error('the past run lost its own payload sets (showing the latest config?): ' + JSON.stringify(past));
    if (!/one/.test(past.rowsText) || /three/.test(past.rowsText)) throw new Error('past run result rows wrong: ' + past.rowsText);
    // the live config (Intruder tab's Payloads pane) still holds the latest run's payloads
    await closeResultsPopup(page);
    await nav(page, 'intruder');
    await page.waitForSelector('#it-host', { timeout: 8000 });
    await __pane.showPane(page, 'payloads');
    const liveCfg = await page.evaluate(() => Array.from(document.querySelectorAll('#it-right .pset-values')).map((t) => t.value));
    if (!liveCfg.length || liveCfg[0] !== 'three') throw new Error('the live config should still hold the latest payloads: ' + JSON.stringify(liveCfg));
    step('pastRunKeepsOwnSets', { run1Payloads: past.values, liveConfig: liveCfg[0], rows: past.rowsText });

    // ---- 4. reload: the stored run still carries its payloads ----
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 10000 });
    await nav(page, 'dashboard');
    await page.waitForSelector('.dash-task-card', { timeout: 10000 });
    await page.waitForTimeout(600);
    const cards2 = page.locator('.dash-task-card', { hasText: 'attack ·' });
    if (await cards2.count() < 2) throw new Error('Intruder task cards missing after reload');
    await cards2.nth(1).locator('button[data-act="open"]').click();
    await page.waitForSelector('#it-result-popup', { timeout: 8000 });
    await page.waitForFunction(() => document.querySelectorAll('#intruder-table tbody tr').length === 3, null, { timeout: 8000 });
    await showWindowPane(page, 'payloads');
    await page.waitForSelector('#itw-run-sets', { timeout: 6000 });
    const reloaded = await page.evaluate(() => document.querySelector('#itw-run-values')?.value);
    if (reloaded !== 'one\ntwo') throw new Error('stored run payload sets not restored after reload: ' + JSON.stringify(reloaded));
    step('persistedAcrossReload', { run1Payloads: reloaded });
    await closeResultsPopup(page);

    // ---- 4b. R79 P19 — a run saved BEFORE per-run payload sets existed (payloadsets_json empty)
    // is rebuilt from its own result rows instead of showing the live config's (latest) payloads ----
    const { DatabaseSync } = require('node:sqlite');
    const appdata = process.env.APPDATA || '';
    const dbPath = path.join(appdata, 'dkproxy', 'projects', projectName, 'dkproxy.db');
    if (!fs.existsSync(dbPath)) throw new Error('project DB not found for the legacy-run step: ' + dbPath);
    const legacyDb = new DatabaseSync(dbPath);
    legacyDb.exec('PRAGMA busy_timeout=4000');
    const legacyBefore = legacyDb.prepare('SELECT id, total_requests, payloadsets_json FROM intruder_runs WHERE total_requests = 3').all();
    if (legacyBefore.length !== 1) throw new Error('expected exactly one run with 3 requests (run #1: baseline + 2 payloads), got ' + JSON.stringify(legacyBefore));
    legacyDb.prepare('UPDATE intruder_runs SET payloadsets_json = ? WHERE id = ?').run('[]', legacyBefore[0].id);
    const legacyAfter = legacyDb.prepare('SELECT payloadsets_json FROM intruder_runs WHERE id = ?').get(legacyBefore[0].id);
    legacyDb.close();
    if (legacyAfter.payloadsets_json !== '[]') throw new Error('could not clear payloadsets_json for the legacy run: ' + JSON.stringify(legacyAfter));
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 10000 });
    await nav(page, 'dashboard');
    await page.waitForSelector('.dash-task-card', { timeout: 10000 });
    await page.waitForTimeout(600);
    await page.locator('.dash-task-card', { hasText: 'attack ·' }).nth(1).locator('button[data-act="open"]').click();
    await page.waitForSelector('#it-result-popup', { timeout: 8000 });
    await page.waitForFunction(() => document.querySelectorAll('#intruder-table tbody tr').length === 3, null, { timeout: 8000 });
    await showWindowPane(page, 'payloads');
    await page.waitForSelector('#itw-run-sets', { timeout: 6000 });
    const legacy = await page.evaluate(() => ({
      values: document.querySelector('#itw-run-values')?.value,
      note: (document.querySelector('#itw-run-note')?.textContent || '').replace(/\s+/g, ' ').trim(),
      type: (document.querySelector('.bp-run-type')?.textContent || '').trim(),
      editable: Array.from(document.querySelectorAll('#itw-values')).map((t) => t.value),
    }));
    if (legacy.values !== 'one\ntwo') throw new Error('legacy run should rebuild its payloads from its own rows, not show the live config: ' + JSON.stringify(legacy));
    if (!/rebuilt from the payloads recorded on its result rows/.test(legacy.note)) throw new Error('legacy run note should say the list was rebuilt: ' + legacy.note);
    if (!/\(rebuilt from this run's results\)/.test(legacy.type)) throw new Error('legacy run payload type should be marked rebuilt: ' + legacy.type);
    // the editable block below is the attack config (after a reload the project default), never the run's list
    if (!legacy.editable.length || legacy.editable[0] === legacy.values) throw new Error('the editable next-attack block should hold the attack config, not the run payloads: ' + JSON.stringify(legacy.editable));
    step('legacyRunRebuilt', { values: legacy.values, type: legacy.type, note: legacy.note.slice(0, 90), liveConfig: (legacy.editable[0] || '').slice(0, 20) });
    await closeResultsPopup(page);

    // ---- 5. pitchfork with two payload sets → set selector, each set shows its own values ----
    await nav(page, 'intruder');
    await page.waitForSelector('#it-host', { timeout: 8000 });
    await page.locator('#it-attack').selectOption('pitchfork');
    await __pane.showPane(page, 'payloads');
    await setTemplate(page, `GET /pf/~u~/~p~ HTTP/1.1\nHost: 127.0.0.1:${port}\n\n`);
    // R79 P29 — pitchfork with two ~...~ markers gives two payload sets; the "Payload set:" dropdown
    // selects the set being edited, so fill set 1 and set 2 in turn.
    await page.waitForFunction(() => document.querySelectorAll('#it-payload-set option').length === 2, null, { timeout: 6000 });
    await page.locator('#it-payload-set').selectOption('0');
    await page.waitForTimeout(200);
    await page.locator('.pset-values').first().fill('alice\nbob');
    await page.locator('#it-payload-set').selectOption('1');
    await page.waitForTimeout(200);
    await page.locator('.pset-values').first().fill('1\n2');
    await page.waitForTimeout(150);
    await __pane.showPane(page, 'settings');
    await page.locator('#it-start').click();
    await page.waitForFunction(() => document.querySelectorAll('#intruder-table tbody tr').length === 3, null, { timeout: 15000 });
    await page.waitForSelector('#it-result-popup', { timeout: 8000 });
    await showWindowPane(page, 'payloads');
    await page.waitForSelector('#itw-run-sets', { timeout: 6000 });
    const selOpts = await page.locator('#itw-run-set option').allInnerTexts();
    if (selOpts.join('|') !== 'Payload set 1|Payload set 2') throw new Error('payload set selector wrong: ' + JSON.stringify(selOpts));
    const s1 = await page.locator('#itw-run-values').inputValue();
    await page.locator('#itw-run-set').selectOption('1');
    await page.waitForTimeout(250);
    const s2 = await page.locator('#itw-run-values').inputValue();
    if (s1 !== 'alice\nbob' || s2 !== '1\n2') throw new Error(`payload set switch wrong: set1=${JSON.stringify(s1)} set2=${JSON.stringify(s2)}`);
    await page.screenshot({ path: path.join(SHOT_DIR, '43-intruder-run-payload-sets.png') });
    step('pitchforkSetSelector', { options: selOpts, set1: s1, set2: s2 });
    await closeResultsPopup(page);

    // ---- 6. Add ~ works: wraps the selected text in the template ----
    await __pane.showPane(page, 'payloads');
    await page.locator('#it-attack').selectOption('sniper');
    await setTemplate(page, `GET /plain?x=abc HTTP/1.1\nHost: 127.0.0.1:${port}\n\n`);
    await selectInTemplate(page, 'abc');
    await page.locator('#it-pos-add').click();
    await page.waitForTimeout(300);
    const afterAdd = await page.locator('#it-grid textarea.msg-textarea').first().inputValue();
    const counts = (await page.locator('#it-pos-counts').innerText()).replace(/\s+/g, ' ').trim();
    if (!afterAdd.includes('x=~abc~')) throw new Error('Add ~ did not wrap the selected text: ' + JSON.stringify(afterAdd));
    if (!/^1 payload position/.test(counts)) throw new Error('positions count after Add ~ wrong: ' + counts);
    // a second selection (no markers around it) wraps again
    await selectInTemplate(page, 'plain');
    await page.locator('#it-pos-add').click();
    await page.waitForTimeout(300);
    const afterAdd2 = await page.locator('#it-grid textarea.msg-textarea').first().inputValue();
    const counts2 = (await page.locator('#it-pos-counts').innerText()).replace(/\s+/g, ' ').trim();
    if (!afterAdd2.includes('/~plain~?x=~abc~')) throw new Error('second Add ~ wrong: ' + JSON.stringify(afterAdd2));
    if (!/^2 payload positions/.test(counts2)) throw new Error('positions count after second Add ~ wrong: ' + counts2);
    step('addPositionButton', { template: afterAdd.replace(/\n/g, '\\n'), counts: counts, second: afterAdd2.replace(/\n/g, '\\n'), counts2: counts2 });

    // ---- 7. Add ~ in the attack window's Positions tab ----
    await page.locator('#it-open-results').click();
    await page.waitForSelector('#it-result-popup', { timeout: 8000 });
    await page.locator('#it-win-tabs .it-win-tab[data-itwin="positions"]').click();
    await page.waitForSelector('#it-pop-grid textarea.msg-textarea', { timeout: 8000 });
    await page.waitForTimeout(300);
    const okSel = await page.evaluate(() => {
      const t = document.querySelector('#it-pop-grid textarea.msg-textarea');
      if (!t) return false;
      const i = t.value.indexOf('~plain~');
      if (i < 0) return false;
      t.focus();
      t.setSelectionRange(i, i + 7);
      t.dispatchEvent(new Event('select', { bubbles: true }));
      return true;
    });
    if (!okSel) throw new Error('could not select the marker text in the Positons tab editor');
    await page.locator('#it-pop-pos-add').click();
    await page.waitForTimeout(350);
    const winTpl = await page.locator('#it-pop-grid textarea.msg-textarea').inputValue();
    if (!winTpl.includes('~~plain~~')) throw new Error('attack window Add ~ did not wrap the selection: ' + JSON.stringify(winTpl.slice(0, 80)));
    step('addPositionWindowTab', { template: winTpl.replace(/\n/g, '\\n').slice(0, 80) });

    if (results.errors.length) throw new Error('page errors: ' + JSON.stringify(results.errors));
    console.log('RESULT_JSON=' + JSON.stringify({ ok: true, steps: Object.keys(results.steps), errors: results.errors }));
  } catch (e) {
    results.ok = false; results.failure = e.message;
    console.error('INTRUDER RUN-SETS SMOKE FAILED: ' + e.message);
    console.log('RESULT_JSON=' + JSON.stringify({ ok: false, failure: e.message, steps: Object.keys(results.steps), errors: results.errors }));
    process.exitCode = 1;
  } finally {
    await browser.close(); origin.close();
  }
})();
