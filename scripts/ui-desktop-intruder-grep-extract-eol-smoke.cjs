// R79 P56 smoke — Intruder Grep – Extract: the anchors a text selection produces in the dialog are
// LF-based (a textarea always reads back LF) while the attack builds its grep text from the response
// headers joined with CRLF. Two defects followed from that, both reproduced here against a
// Go-style 404 ("404 page not found", 19 bytes):
//   1. a start anchor / regex spanning a line break matched in the dialog preview and extracted
//      NOTHING during the run (and the results table then had no Grep column at all);
//   2. a regex whose pattern ends in a newline was trimmed by compileExtractRegex, so "(?s)…(.+?)\n"
//      captured only the first character;
// and the Grep match / Grep extract columns now follow the CONFIGURED rules, not only recorded
// values (a run with no hits still shows the columns, with "—").
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __gre = require('./lib/grep-extract.cjs');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.R79P56_ORIGIN_PORT || 19896);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(250); }
async function setTemplate(page, text) { const ta = page.locator('#it-grid textarea.msg-textarea').first(); await ta.waitFor({ timeout: 8000 }); await ta.fill(text); await page.waitForTimeout(200); }
async function closePopup(page) { const b = page.locator('#it-popup-close'); if (await b.count()) { await b.click(); await page.waitForTimeout(250); } }
async function addSection(page) {
  const b = page.locator('#it-rail .it-rail-btn[data-itrail="settings"]');
  if (await b.count() && !(await b.evaluate((x) => x.classList.contains('active')))) { await b.click(); await page.waitForTimeout(250); }
  await page.waitForSelector('#it-extract-block', { state: 'visible', timeout: 8000 });
}
async function showPayloads(page) {
  const b = page.locator('#it-rail .it-rail-btn[data-itrail="payloads"]');
  if (await b.count() && !(await b.evaluate((x) => x.classList.contains('active')))) { await b.click(); await page.waitForTimeout(250); }
}
// the Grep – Extract block lives in the Settings rail pane, so open it before every dialog
async function openDialog(page) { await addSection(page); return __gre.openGrepExtractDialog(page); }
async function removeAllItems(page) {
  await addSection(page);
  for (let i = 0; i < 10; i++) {
    const n = await page.locator('#it-extract-list tbody tr.gre-row').count();
    if (!n) break;
    await page.locator('#it-extract-list tbody tr.gre-row').first().click();
    await page.waitForTimeout(120);
    await page.locator('#it-extract-remove').click();
    await page.waitForTimeout(250);
  }
}
// Runs the attack and returns the results table header + the extracted value per payload row.
async function runAttack(page) {
  await showPayloads(page);
  await page.locator('#it-start').click();
  await page.waitForFunction(() => document.querySelectorAll('#intruder-table tbody tr').length >= 3, null, { timeout: 30000 });
  await page.waitForFunction(() => !document.querySelector('#it-stop') || document.querySelector('#it-stop').disabled, null, { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(400);
  return page.evaluate(() => ({
    header: Array.from(document.querySelectorAll('#intruder-table thead th')).map((th) => th.textContent.replace(/[▾▴▲▼]/g, '').trim()),
    rows: Array.from(document.querySelectorAll('#intruder-table tbody tr')).map((tr) => ({
      payload: (tr.children[1] ? tr.children[1].innerText : '').trim(),
      extract: (tr.querySelector('.it-grep-extract') || {}).innerText || null,
      match: (tr.querySelector('.it-grep-match') || {}).innerText || null,
    })),
  }));
}

(async () => {
  const seen = [];
  const origin = http.createServer((req, res) => {
    seen.push(req.url);
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': '19' });
    res.end('404 page not found\n');
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  const page = await context.newPage();
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'r79p56-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(500);
    await nav(page, 'intruder');
    await page.waitForSelector('#it-host', { timeout: 10000 });
    await page.locator('#it-host').fill('127.0.0.1');
    await page.locator('#it-port').fill(String(ORIGIN_PORT));
    await page.locator('#it-scheme').selectOption('http');
    await setTemplate(page, `GET /~w~ HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\n\n`);
    await addSection(page);
    await showPayloads(page);
    await page.locator('#it-right .pset-values').first().fill('alpha\nbeta');
    await page.waitForTimeout(200);

    // ================= 1. the dialog derives multi-line anchors for the 404 body selection ========
    await openDialog(page);
    const fetched = await page.evaluate(() => ({
      response: document.querySelector('#ge-response').value,
      status: document.querySelector('#ge-status').textContent,
    }));
    if (!/^HTTP\/1\.1 404 Not Found\n/.test(fetched.response) || !/Content-Length: 19\n/.test(fetched.response) || !fetched.response.endsWith('\n\n404 page not found\n')) throw new Error('dialogs fetched response is not the 404 page: ' + JSON.stringify(fetched.response.slice(0, 200)));
    await __gre.selectInGrepExtractResponse(page, '404 page not found');
    const filled = await page.evaluate(() => ({
      startAfter: document.querySelector('#ge-start-after').value,
      end: document.querySelector('#ge-end').value,
      regex: document.querySelector('#ge-regex').value,
      preview: document.querySelector('#ge-preview').textContent,
    }));
    if (!filled.startAfter.includes('\\n')) throw new Error('expected a line-break start anchor for this selection, got ' + JSON.stringify(filled.startAfter));
    if (filled.end !== '\\n') throw new Error('expected the end delimiter to be a newline, got ' + JSON.stringify(filled.end));
    if (!/Extracted value: 404 page not found/.test(filled.preview)) throw new Error('preview should show the selected text: ' + filled.preview);
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79p56-dialog.png') });
    step('dialogAnchors', { startAfter: filled.startAfter, end: filled.end, preview: filled.preview.trim() });

    // ================= 2. start/end item: the attack records the value + the Grep columns =========
    await page.locator('#ge-ok').click();
    await page.waitForSelector('#grep-extract-dialog', { state: 'detached', timeout: 8000 });
    const listAfterAdd = await page.evaluate(() => ({
      rows: Array.from(document.querySelectorAll('#it-extract-list tbody tr.gre-row')).map((tr) => tr.innerText.replace(/\s+/g, ' ').trim()),
      count: (document.querySelector('#it-extract-count') || {}).textContent || '',
    }));
    if (listAfterAdd.rows.length !== 1) throw new Error('the item was not added to the Grep – Extract list: ' + JSON.stringify(listAfterAdd));
    const run1 = await runAttack(page);
    if (!run1.header.includes('Grep extract') || !run1.header.includes('Grep match')) throw new Error('results table should have Grep match + Grep extract columns: ' + JSON.stringify(run1.header));
    const r1a = run1.rows.find((r) => r.payload.includes('alpha')) || {};
    const r1b = run1.rows.find((r) => r.payload.includes('beta')) || {};
    if (r1a.extract !== '404 page not found') throw new Error('start/end item extracted nothing on the alpha row (CRLF anchors?): ' + JSON.stringify(run1.rows));
    if (r1b.extract !== '404 page not found') throw new Error('start/end item extracted nothing on the beta row: ' + JSON.stringify(r1b));
    const baseline = run1.rows.find((r) => r.payload.includes('baseline')) || run1.rows[0];
    if (baseline.extract !== '404 page not found') throw new Error('baseline row should carry the extracted value too: ' + JSON.stringify(baseline));
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79p56-results.png') });
    step('attackExtractsStartEnd', { header: run1.header, rows: run1.rows });
    await closePopup(page);

    // ================= 3. the derived regex (ends with \n) also extracts in the attack ============
    await removeAllItems(page);
    await openDialog(page);
    await __gre.selectInGrepExtractResponse(page, '404 page not found');
    await page.locator('#ge-mode-regex').check();
    await page.waitForTimeout(400);
    const derived = await page.evaluate(() => ({ regex: document.querySelector('#ge-regex').value, preview: document.querySelector('#ge-preview').textContent }));
    if (!/\\n$/.test(derived.regex)) throw new Error('derived regex should end with \\n: ' + JSON.stringify(derived.regex));
    await page.locator('#ge-ok').click();
    await page.waitForSelector('#grep-extract-dialog', { state: 'detached', timeout: 8000 });
    const run2 = await runAttack(page);
    const r2a = run2.rows.find((r) => r.payload.includes('alpha')) || {};
    if (r2a.extract !== '404 page not found') throw new Error('regex item ending with \\n captured ' + JSON.stringify(r2a.extract) + ' — the trailing newline was trimmed from the pattern');
    step('attackExtractsRegex', { regex: derived.regex, extracted: r2a.extract });
    await closePopup(page);

    // ================= 4. columns follow the configured rules even when nothing matches ===========
    await removeAllItems(page);
    await __gre.addGrepExtractStartEnd(page, 'NOPE-NOT-THERE', '\\n');
    const run3 = await runAttack(page);
    if (!run3.header.includes('Grep extract') || !run3.header.includes('Grep match')) throw new Error('Grep columns should be present for a configured rule with no hits: ' + JSON.stringify(run3.header));
    const r3 = run3.rows.find((r) => r.payload.includes('alpha')) || {};
    if (r3.extract !== '—') throw new Error('a non-matching row should show an em dash: ' + JSON.stringify(r3));
    step('columnsWhenConfigured', { header: run3.header, cell: r3.extract });
    await closePopup(page);

    // ================= 5. unticking "Grep – Extract" stops extraction and hides the column ========
    await removeAllItems(page);
    await __gre.addGrepExtractStartEnd(page, '\\n\\n', '\\n');
    await addSection(page);
    await page.locator('#it-grep-extract-on').uncheck();
    await page.waitForTimeout(200);
    const run4 = await runAttack(page);
    if (run4.header.includes('Grep extract')) throw new Error('the Grep extract column should be hidden while Grep – Extract is unticked: ' + JSON.stringify(run4.header));
    await closePopup(page);
    await addSection(page);
    await page.locator('#it-grep-extract-on').check();
    await page.waitForTimeout(200);
    const run5 = await runAttack(page);
    const r5 = run5.rows.find((r) => r.payload.includes('alpha')) || {};
    if (r5.extract !== '404 page not found') throw new Error('re-ticking Grep – Extract should extract again: ' + JSON.stringify(run5.rows));
    step('checkboxToggle', { unticked: { grepExtractColumn: false }, reticked: { extracted: r5.extract } });
    await closePopup(page);

    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.slice(0, 3).join(' | '));
    results.ok = true;
    console.log('R79 P56 SMOKE PASSED');
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R79 P56 SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r79p56-failure.png') }); } catch (_) {}
    process.exitCode = 1;
  } finally {
    fs.writeFileSync(path.join(SHOT_DIR, 'r79p56-smoke-result.json'), JSON.stringify(results, null, 2));
    console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors.slice(0, 5) }));
    await browser.close().catch(() => {});
    origin.close();
  }
})();
