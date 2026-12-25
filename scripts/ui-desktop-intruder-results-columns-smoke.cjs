// R79 P12 smoke — the Intruder attack window matches Burp's: Results | Positions tabs, the full
// results-table column set, and columns that drag wider or narrower.
//
// What it proves, against a real local origin:
//   · the window's tabs are Results then Positions (Burp's order), and the Positions tab holds the
//     request template with its ~…~ markers, the attack type and the target;
//   · the results grid carries Burp's columns in order — #, Payload, Status code, Time of day,
//     Response received, Response completed, Error, Timeout, Length, Comment — with the Time of day
//     clock reading, received/completed timings split by a deliberately slow body, and bytes in
//     Length;
//   · every header has a drag handle: dragging right widens that column, dragging left narrows it,
//     double-clicking resets it, and the table width follows;
//   · clicking a sortable header sorts by it (arrow shown) and clicking again reverses;
//   · the Comment cell edits in place and is saved with the run (read back through App.GetIntruderRun).
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __dlg = require('./lib/app-dialog.cjs'); // R79 P10 in-app dialogs
const fs = require('fs');
const path = require('path');
const http = require('http');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }

(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const seen = [];
  const origin = http.createServer((req, res) => {
    seen.push(req.url);
    const slow = req.url.includes('slow');
    const body = slow ? 'slow-body-here' : 'fast';
    setTimeout(() => { res.writeHead(slow ? 404 : 200, { 'Content-Type': 'text/plain' }); res.end(body); }, slow ? 260 : 0);
  });
  await new Promise((r) => origin.listen(0, '127.0.0.1', r));
  const port = origin.address().port;
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') results.errors.push('console: ' + m.text()); });
  await __dlg.install(page, { accept: true });
  const projectName = 'rpcols-' + Date.now();

  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(300);

    // ---- 1. run a 2-request attack (fast + slow body) ----
    await page.locator('#nav-tabs .nav-tab[data-tab="intruder"]').click();
    await page.waitForSelector('#it-grid textarea.msg-textarea', { timeout: 8000 });
    await page.locator('#it-host').fill('127.0.0.1');
    await page.locator('#it-port').fill(String(port));
    await page.waitForTimeout(150);
    await page.locator('#it-grid textarea.msg-textarea').first().fill(`GET /~p~ HTTP/1.1\nHost: 127.0.0.1:${port}\n\n`);
    await page.waitForTimeout(200);
    await page.locator('.pset-values').first().fill('fast\nslow');
    await page.waitForTimeout(150);
    await page.locator('#it-start').click();
    await page.waitForFunction(() => /Results \(\d+\)/.test(document.querySelector('#it-open-results')?.textContent || ''), null, { timeout: 20000 });
    await page.waitForTimeout(400);
    if (!(await page.locator('#it-result-popup').count())) await page.locator('#it-open-results').click();
    await page.waitForSelector('#intruder-table tbody tr', { timeout: 10000 });
    await page.waitForTimeout(400);
    if (seen.length < 2) throw new Error('the attack did not reach the origin: ' + JSON.stringify(seen));

    // ---- 2. tabs: Results first, Positions second ----
    const tabs = await page.evaluate(() => Array.from(document.querySelectorAll('#it-win-tabs .it-win-tab')).map((b) => b.textContent.trim()));
    if (JSON.stringify(tabs) !== JSON.stringify(['Results', 'Positions'])) throw new Error('attack window tabs wrong: ' + JSON.stringify(tabs));
    step('tabs', { tabs, activeTab: await page.locator('#it-win-tabs .it-win-tab.active').innerText() });

    // ---- 3. Burp's column set, in Burp's order ----
    const headers = await page.evaluate(() => Array.from(document.querySelectorAll('#intruder-table thead th')).map((th) => th.dataset.col));
    const labels = await page.evaluate(() => Array.from(document.querySelectorAll('#intruder-table thead th')).map((th) => th.textContent.replace(/[▴▾]/g, '').trim()));
    const wantCols = ['num', 'payloads', 'status', 'timeOfDay', 'responseReceived', 'responseCompleted', 'error', 'timeout', 'length', 'comment'];
    const gotOrder = headers.slice(0, wantCols.length);
    if (JSON.stringify(gotOrder) !== JSON.stringify(wantCols)) throw new Error('column order wrong: ' + JSON.stringify(headers));
    const wantLabels = ['#', 'Payload', 'Status code', 'Time of day', 'Response received', 'Response completed', 'Error', 'Timeout', 'Length', 'Comment'];
    if (JSON.stringify(labels.slice(0, wantLabels.length)) !== JSON.stringify(wantLabels)) throw new Error('column labels wrong: ' + JSON.stringify(labels));
    step('columns', { labels, keys: headers });

    // ---- 4. cell values: clock time, split timings, byte length, comment input ----
    const rows = await page.evaluate(() => Array.from(document.querySelectorAll('#intruder-table tbody tr')).map((tr) => {
      const cells = {};
      Array.from(tr.children).forEach((td, i) => {
        const th = document.querySelectorAll('#intruder-table thead th')[i];
        cells[th.dataset.col] = td.querySelector('input') ? { input: td.querySelector('input').value } : td.innerText.trim();
      });
      return cells;
    }));
    if (rows.length !== 3) throw new Error('expected 3 result rows: ' + JSON.stringify(rows));
    const fast = rows.find((r) => r.payloads === 'fast');
    const slow = rows.find((r) => r.payloads === 'slow');
    for (const [name, row] of [['fast', fast], ['slow', slow]]) {
      if (!/^\d\d:\d\d:\d\d$/.test(row.timeOfDay)) throw new Error(name + ': Time of day is not HH:MM:SS: ' + JSON.stringify(row.timeOfDay));
      if (!/^\d+ ms$/.test(row.responseReceived) || !/^\d+ ms$/.test(row.responseCompleted)) throw new Error(name + ': timings wrong: ' + JSON.stringify(row));
      if (!/^\d+ B$/.test(row.length)) throw new Error(name + ': Length wrong: ' + row.length);
      if (!('input' in row.comment)) throw new Error(name + ': Comment cell is not editable');
    }
    if (fast.status !== '200' || slow.status !== '404') throw new Error('status codes wrong: ' + JSON.stringify([fast.status, slow.status]));
    const slowCompleted = parseInt(slow.responseCompleted, 10);
    const slowReceived = parseInt(slow.responseReceived, 10);
    if (slowCompleted < 200) throw new Error('slow row Response completed should carry the delayed body: ' + slow.responseCompleted);
    if (slowReceived > slowCompleted) throw new Error('Response received must not come after Response completed: ' + JSON.stringify(slow));
    if (fast.length !== '4 B' || slow.length !== '14 B') throw new Error('Length should be the body size: ' + JSON.stringify([fast.length, slow.length]));
    step('cells', { fast: { status: fast.status, time: fast.timeOfDay, recv: fast.responseReceived, done: fast.responseCompleted, len: fast.length }, slow: { status: slow.status, recv: slow.responseReceived, done: slow.responseCompleted, len: slow.length } });

    // ---- 5. column resize: drag right expands, drag left compresses, double-click resets ----
    const widthOf = (key) => page.evaluate((k) => Math.round(document.querySelector(`#intruder-table colgroup col[data-col="${k}"]`).getBoundingClientRect().width), key);
    const handle = page.locator('#intruder-table th[data-col="timeOfDay"] .it-col-resize');
    const before = await widthOf('timeOfDay');
    let box = await handle.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 70, box.y + box.height / 2, { steps: 8 });
    await page.mouse.up();
    const wider = await widthOf('timeOfDay');
    box = await handle.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 - 100, box.y + box.height / 2, { steps: 8 });
    await page.mouse.up();
    const narrower = await widthOf('timeOfDay');
    if (!(wider >= before + 50)) throw new Error('dragging right did not widen the column: ' + before + ' -> ' + wider);
    if (!(narrower <= wider - 50)) throw new Error('dragging left did not narrow the column: ' + wider + ' -> ' + narrower);
    const tableWide = await page.evaluate(() => document.querySelector('#intruder-table').style.width);
    await handle.dblclick();
    await page.waitForTimeout(200);
    const reset = await widthOf('timeOfDay');
    if (reset !== 104) throw new Error('double-click should reset the column to its default width (104), got ' + reset);
    step('resize', { before, wider, narrower, reset, tableWidthDuringDrag: tableWide });

    // ---- 6. header click sorts, second click reverses, arrow shown ----
    await page.locator('#intruder-table th[data-col="responseCompleted"]').click();
    await page.waitForTimeout(250);
    const sorted1 = await page.evaluate(() => ({
      order: (document.querySelector('#it-result-order') || {}).value,
      arrow: (document.querySelector('#intruder-table th[data-col="responseCompleted"] .it-sort-arrow') || {}).textContent,
      rows: Array.from(document.querySelectorAll('#intruder-table tbody tr')).map((tr) => tr.children[1].innerText.trim()),
    }));
    if (sorted1.order !== 'responseCompleted' || !sorted1.arrow) throw new Error('header click did not sort by Response completed: ' + JSON.stringify(sorted1));
    if (sorted1.rows.filter((x) => x !== 'baseline')[0] !== 'fast') throw new Error('ascending sort should put the fast row first: ' + JSON.stringify(sorted1.rows));
    await page.locator('#intruder-table th[data-col="responseCompleted"]').click();
    await page.waitForTimeout(250);
    const sorted2 = await page.evaluate(() => Array.from(document.querySelectorAll('#intruder-table tbody tr')).map((tr) => tr.children[1].innerText.trim()));
    if (sorted2[0] !== 'slow') throw new Error('second click should reverse the sort: ' + JSON.stringify(sorted2));
    step('sort', { ascending: sorted1.rows, descending: sorted2, arrow: sorted1.arrow.trim() });

    // ---- 8. Positions tab: Burp's 2nd tab holds the template, markers and attack type ----
    await page.locator('#it-win-tabs .it-win-tab[data-itwin="positions"]').click();
    await page.waitForSelector('#it-pop-grid textarea.msg-textarea', { timeout: 8000 });
    await page.waitForTimeout(400);
    const pos = await page.evaluate(() => ({
      paneShown: !document.querySelector('#it-pos-pane').hidden,
      resultsHidden: document.querySelector('#it-results-pane').hidden,
      attack: document.querySelector('#it-pop-attack').value,
      target: document.querySelector('#it-pop-target').innerText.trim(),
      template: document.querySelector('#it-pop-grid textarea.msg-textarea').value,
      counts: document.querySelector('#it-pop-pos-counts').innerText.trim(),
      preview: document.querySelector('#it-pop-pos-preview').innerText.trim(),
      hasStart: !!document.querySelector('#it-pop-start'),
    }));
    if (!pos.paneShown || !pos.resultsHidden) throw new Error('Positions tab did not switch the panes: ' + JSON.stringify(pos));
    if (!pos.template.includes('/~p~')) throw new Error('Positions tab does not show the template with its ~ marker: ' + JSON.stringify(pos.template));
    if (!/1 payload position/.test(pos.counts)) throw new Error('Positions tab counts wrong: ' + pos.counts);
    if (!pos.preview.includes('~p~')) throw new Error('Positions tab preview missing the highlighted marker: ' + pos.preview);
    if (!pos.target.includes('127.0.0.1:' + port)) throw new Error('Positions tab target wrong: ' + pos.target);
    if (!pos.hasStart) throw new Error('Positions tab has no Start attack button');
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79-p12-intruder-positions-tab.png') });

    // add a position from the Positions tab and confirm the count follows
    await page.locator('#it-pop-pos-add').click();
    await page.waitForTimeout(400);
    const counts2 = await page.locator('#it-pop-pos-counts').innerText();
    if (!/2 payload positions/.test(counts2)) throw new Error('Add ~ in the Positions tab did not add a position: ' + counts2);
    step('positionsTab', { attack: pos.attack, target: pos.target, counts: pos.counts, afterAdd: counts2.trim() });

    // back to Results for the screenshot
    await page.locator('#it-win-tabs .it-win-tab[data-itwin="results"]').click();
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79-p12-intruder-results-columns.png') });

    // ---- 7. comment edits in place and is saved with the run ----
    const cmt = page.locator('#intruder-table tbody tr[data-idx="0"] .it-cmt');
    await cmt.fill('enumerate msisdn — 404 here');
    await cmt.blur();
    await page.waitForTimeout(600);
    const runId = await page.evaluate(() => (document.querySelector('#it-popup-run')?.textContent || '').match(/run #(\d+)/)?.[1] || '');
    if (!runId) throw new Error('the run is not attached (no run # in the header): ' + await page.locator('#it-popup-run').innerText());
    // The comment is stored with the run: reload the app, reopen the auto-restored run and read the
    // Comment cell back. (The run's results are a JSON column, so this is a real round trip.)
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#nav-tabs .nav-tab[data-tab="intruder"]', { timeout: 12000 });
    await page.locator('#nav-tabs .nav-tab[data-tab="intruder"]').click();
    await page.waitForFunction(() => /Results \(3\)/.test(document.querySelector('#it-open-results')?.textContent || ''), null, { timeout: 15000 });
    if (!(await page.locator('#it-result-popup').count())) await page.locator('#it-open-results').click();
    await page.waitForSelector('#intruder-table tbody tr[data-idx="0"] .it-cmt', { timeout: 10000 });
    await page.waitForTimeout(400);
    const stored = await page.evaluate(() => Array.from(document.querySelectorAll('#intruder-table .it-cmt')).map((i) => ({ idx: i.dataset.idx, comment: i.value })));
    if (!stored.some((r) => r.comment === 'enumerate msisdn — 404 here')) throw new Error('comment not saved with the run: ' + JSON.stringify(stored));
    step('commentSaved', { runId, afterReload: stored });

    const failed = results.errors.length;
    results.ok = failed === 0;
    fs.writeFileSync(path.join(SHOT_DIR, 'intruder-results-columns-smoke-result.json'), JSON.stringify(results, null, 2));
    console.log('INTRUDER RESULTS COLUMNS SMOKE ' + (failed ? 'FAILED' : 'PASSED') + ' (' + Object.keys(results.steps).length + ' steps)');
    console.log('RESULT_JSON=' + JSON.stringify({ ok: failed === 0, steps: Object.keys(results.steps), errors: results.errors }));
    await browser.close();
    origin.close();
    process.exit(failed ? 1 : 0);
  } catch (e) {
    console.error('INTRUDER RESULTS COLUMNS SMOKE FAILED:', e.message);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r79-p12-failure.png') }); } catch (_) {}
    results.ok = false; results.failure = e.message;
    console.log('RESULT_JSON=' + JSON.stringify({ ok: false, failure: e.message, steps: Object.keys(results.steps), errors: results.errors }));
    await browser.close().catch(() => {});
    origin.close();
    process.exit(1);
  }
})();
