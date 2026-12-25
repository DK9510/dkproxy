// R79 P30 smoke — Intruder Grep – Extract the Burp way.
//   1. Settings → Grep – Extract is an item list (the old one-regex-per-line textarea is gone),
//   2. Add fetches the LIVE response for the Intruder base request and shows it (status line first),
//   3. selecting text in that response fills BOTH definitions at once — "Start after expression" /
//      "End delimiter" and "Extract from regex group" — with no manual typing,
//   4. the preview shows exactly what the start/end rule grabs, and the regex the dialog derived
//      captures the same text (verified with the Go matcher),
//   5. an attack records the extracted value per row (both modes), and Exclude HTTP headers is honoured,
//   6. Edit/Remove work on the list, and the items survive a tab switch.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __gre = require('./lib/grep-extract.cjs');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.R79P30_ORIGIN_PORT || 19895);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('OK ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(250); }
async function setTemplate(page, text) { const ta = page.locator('#it-grid textarea.msg-textarea').first(); await ta.waitFor({ timeout: 8000 }); await ta.fill(text); await page.waitForTimeout(200); }
async function closePopup(page) { const b = page.locator('#it-popup-close'); if (await b.count()) { await b.click(); await page.waitForTimeout(250); } }
async function toastText(page) { const t = page.locator('.toast').last(); return (await t.count()) ? (await t.innerText()).replace(/\s+/g, ' ').trim() : ''; }

// The origin mirrors the page from the Burp screenshot: a 404 with <meta charset> then <title>.
function page404(slug) {
  return `<!DOCTYPE html>\n<html lang="en">\n\n<head>\n<meta charset="utf-8" />\n<title>Page Not Found ${slug}</title>\n<meta name="description"\ncontent="" />\n<meta name="viewport" content="width=device-width, initial-scale=1" />\n<link rel="manifest" href="manifest.json" />\n<script>var manifestId = "build-${slug}-7741";</script>\n</head>\n</html>`;
}

(async () => {
  const seen = [];
  const origin = http.createServer((req, res) => {
    seen.push(req.url);
    const slug = (new URL(req.url, 'http://x').searchParams.get('p')) || 'none';
    res.writeHead(404, { 'Content-Type': 'text/html', 'X-Probe-Header': 'hdr-needle-9' });
    res.end(page404(slug));
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  const page = await context.newPage();
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'r79p30-' + Date.now();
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
    await setTemplate(page, `GET /example?p=~p~ HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\n\n`);
    await __gre_add_section(page);

    // ---- 1. the Settings section is Burp's Grep – Extract item list ----
    const sec = await page.evaluate(() => ({
      label: (document.querySelector('#it-extract-block .bp-grep-head label') || {}).innerText || '',
      add: !!document.querySelector('#it-extract-add'),
      edit: !!document.querySelector('#it-extract-edit'),
      remove: !!document.querySelector('#it-extract-remove'),
      oldTextarea: !!document.querySelector('#it-extract'),
      empty: (document.querySelector('#it-extract-list tbody') || {}).innerText || '',
      count: (document.querySelector('#it-extract-count') || {}).textContent || '',
    }));
    if (!/Grep – Extract/.test(sec.label)) throw new Error('Grep – Extract heading missing: ' + sec.label);
    if (!sec.add || !sec.edit || !sec.remove) throw new Error('Add/Edit/Remove buttons missing: ' + JSON.stringify(sec));
    if (sec.oldTextarea) throw new Error('the old #it-extract textarea is still rendered');
    if (!/No extract items yet/.test(sec.empty)) throw new Error('empty state missing: ' + sec.empty);
    step('grepExtractSection', sec);

    // ---- 2. Add fetches the live response for the base request ----
    await __gre.openGrepExtractDialog(page);
    const dlg = await page.evaluate(() => ({
      title: (document.querySelector('#grep-extract-dialog .app-dialog-head b') || {}).textContent || '',
      hint: (document.querySelector('#ge-box-start-end') ? document.querySelector('.ge-hint').textContent : ''),
      modeStartEnd: (document.querySelector('#ge-box-start-end .ge-mode') || {}).innerText || '',
      startLabel: (document.querySelector('label[for="ge-start-after"]') || {}).textContent || '',
      endLabel: (document.querySelector('label[for="ge-end"]') || {}).textContent || '',
      modeRegex: (document.querySelector('#ge-box-regex .ge-mode') || {}).innerText || '',
      caseLabel: (document.querySelector('#ge-box-regex label.inline:last-child') || {}).innerText || '',
      tools: Array.from(document.querySelectorAll('.ge-tools label')).map((l) => l.innerText.trim()),
      refetch: (document.querySelector('#ge-refetch') || {}).textContent || '',
      status: (document.querySelector('#ge-status') || {}).textContent || '',
      response: (document.querySelector('#ge-response') || {}).value || '',
      firstLine: ((document.querySelector('#ge-response') || {}).value || '').split('\n')[0],
      ok: (document.querySelector('#ge-ok') || {}).textContent || '',
      cancel: (document.querySelector('#ge-cancel') || {}).textContent || '',
    }));
    if (dlg.title !== 'Define extract grep item') throw new Error('dialog title wrong: ' + dlg.title);
    if (!/Selecting the item in the response panel will create a suitable configuration automatically/.test(dlg.hint)) throw new Error('Burp hint text missing: ' + dlg.hint.slice(0, 80));
    if (!/Define start and end/.test(dlg.modeStartEnd) || !/Start after expression:/.test(dlg.startLabel) || !/End delimiter:/.test(dlg.endLabel)) throw new Error('start/end labels wrong: ' + JSON.stringify(dlg));
    if (!/Extract from regex group/.test(dlg.modeRegex) || !/Case sensitive/.test(dlg.caseLabel)) throw new Error('regex labels wrong: ' + JSON.stringify({ m: dlg.modeRegex, c: dlg.caseLabel }));
    if (!dlg.tools.some((t) => /Exclude HTTP headers/.test(t)) || !dlg.tools.some((t) => /Update config based on selection below/.test(t))) throw new Error('tool row labels wrong: ' + JSON.stringify(dlg.tools));
    if (dlg.refetch !== 'Refetch response') throw new Error('Refetch response button missing: ' + dlg.refetch);
    // the fetched response is the LIVE origin response for this request: 404 + the page for p=p
    if (!/^HTTP\/.*404/.test(dlg.firstLine)) throw new Error('fetched response status line wrong: ' + dlg.firstLine);
    if (!dlg.response.includes('<title>Page Not Found p</title>')) throw new Error('fetched response is not the origin page: ' + dlg.response.slice(0, 200));
    if (!/ms ·/.test(dlg.status)) throw new Error('fetch status line missing timing: ' + dlg.status);
    step('liveResponseFetched', { title: dlg.title, status: dlg.status, firstLine: dlg.firstLine, bytes: dlg.response.length });

    // ---- 3. selecting text fills BOTH definitions automatically ----
    const sel = '<title>Page Not Found p</title>';
    await __gre.selectInGrepExtractResponse(page, sel);
    const filled = await page.evaluate(() => ({
      startAfter: document.querySelector('#ge-start-after').value,
      end: document.querySelector('#ge-end').value,
      regex: document.querySelector('#ge-regex').value,
      preview: document.querySelector('#ge-preview').textContent,
      regexDisabled: document.querySelector('#ge-regex').disabled,
    }));
    if (!filled.startAfter || !filled.end) throw new Error('the selection did not fill the start/end fields: ' + JSON.stringify(filled));
    if (!filled.regex || !/\(\.\+\?\)/.test(filled.regex)) throw new Error('the selection did not fill the regex: ' + JSON.stringify(filled));
    if (!filled.preview.includes('Extracted value: ' + sel)) throw new Error('preview should show the selected text: ' + filled.preview);
    if (!filled.regexDisabled) throw new Error('the regex field should be disabled while "Define start and end" is the mode');
    step('selectionFillsBothModes', { startAfter: filled.startAfter, end: filled.end, regex: filled.regex.slice(0, 70), preview: filled.preview.slice(0, 80) });

    // ---- 4. switching to "Extract from regex group" keeps the derived regex and previews the same value ----
    await page.locator('#ge-mode-regex').check();
    await page.waitForTimeout(400);
    const regexMode = await page.evaluate(() => ({
      startChecked: document.querySelector('#ge-mode-start-end').checked,
      startDisabled: document.querySelector('#ge-start-after').disabled,
      regexDisabled: document.querySelector('#ge-regex').disabled,
      preview: document.querySelector('#ge-preview').textContent,
    }));
    if (regexMode.startChecked || !regexMode.startDisabled) throw new Error('the two definitions must be mutually exclusive: ' + JSON.stringify(regexMode));
    if (regexMode.regexDisabled) throw new Error('the regex field should be enabled in regex mode');
    if (!regexMode.preview.includes('Extracted value: ' + sel)) throw new Error('the regex the dialog derived should capture the same text: ' + regexMode.preview);
    step('regexModePreview', { preview: regexMode.preview.slice(0, 90) });
    await page.locator('#ge-ok').click();
    await page.waitForSelector('#grep-extract-dialog', { state: 'detached', timeout: 8000 });
    const afterAdd = await page.evaluate(() => ({
      rows: Array.from(document.querySelectorAll('#it-extract-list tbody tr.gre-row')).map((tr) => tr.innerText.replace(/\s+/g, ' ').trim()),
      count: (document.querySelector('#it-extract-count') || {}).textContent || '',
      toast: (document.querySelector('#toast') || {}).textContent || '',
    }));
    if (afterAdd.rows.length !== 1) throw new Error('the item was not added to the list: ' + JSON.stringify(afterAdd));
    if (!/Regex group:/.test(afterAdd.rows[0])) throw new Error('the list should describe the regex item: ' + afterAdd.rows[0]);
    if (afterAdd.count !== '1 item') throw new Error('item count wrong: ' + afterAdd.count);
    step('itemAdded', afterAdd);

    // ---- 5. a second item with "Define start and end", then run the attack ----
    await page.locator('#it-extract-add').click();
    await page.waitForSelector('#grep-extract-dialog .grep-extract-dialog', { timeout: 8000 });
    await page.waitForFunction(() => /ms ·|Failed/.test((document.querySelector('#ge-status') || {}).textContent || ''), null, { timeout: 25000 });
    await __gre.selectInGrepExtractResponse(page, 'manifestId = "build-p-7741"');
    await page.waitForFunction(() => !!document.querySelector('#ge-start-after').value, null, { timeout: 8000 });
    await page.locator('#ge-ok').click();
    await page.waitForSelector('#grep-extract-dialog', { state: 'detached', timeout: 8000 });
    const twoItems = await page.evaluate(() => Array.from(document.querySelectorAll('#it-extract-list tbody tr.gre-row')).map((tr) => tr.innerText.replace(/\s+/g, ' ').trim()));
    if (twoItems.length !== 2 || !/Start after:/.test(twoItems[1])) throw new Error('second item should be a start/end item: ' + JSON.stringify(twoItems));
    step('twoItems', { items: twoItems });

    await __gre_show_payloads(page);
    await page.locator('#it-right .pset-values').first().fill('alpha\nbeta');
    await page.waitForTimeout(200);
    await page.locator('#it-start').click();
    await page.waitForFunction(() => document.querySelectorAll('#intruder-table tbody tr').length === 3, null, { timeout: 30000 });
    await page.waitForFunction(() => !document.querySelector('#it-stop') || document.querySelector('#it-stop').disabled, null, { timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(400);
    const cells = await page.evaluate(() => Array.from(document.querySelectorAll('#intruder-table tbody tr')).map((tr) => ({
      payload: tr.children[1].innerText.trim(),
      extract: (tr.querySelector('.it-grep-extract') || {}).innerText || '',
    })));
    const ca = cells.find((c) => c.payload.includes('alpha')) || {};
    const cb = cells.find((c) => c.payload.includes('beta')) || {};
    if (!ca.extract.includes('<title>Page Not Found alpha</title>')) throw new Error('alpha row extract wrong: ' + JSON.stringify(cells));
    if (!ca.extract.includes('build-alpha-7741')) throw new Error('alpha row should also carry the start/end capture: ' + JSON.stringify(ca));
    if (!cb.extract.includes('<title>Page Not Found beta</title>') || !cb.extract.includes('build-beta-7741')) throw new Error('beta row extract wrong: ' + JSON.stringify(cb));
    step('attackRecordsExtractedValues', { alpha: ca.extract, beta: cb.extract });
    await page.screenshot({ path: path.join(SHOT_DIR, 'p30-grep-extract-results.png') });
    await closePopup(page);

    // ---- 6. Edit + Remove on the list; the items survive a tab switch ----
    await page.locator('#it-tab-add').click();
    await page.waitForFunction(() => document.querySelectorAll('#it-tabs .it-tab').length === 2, null, { timeout: 6000 });
    await page.waitForTimeout(300);
    await page.locator('#it-tabs .it-tab').first().click();
    await page.waitForTimeout(500);
    await __gre_add_section(page); // the Settings pane hosts the Grep – Extract list
    const restored = await page.evaluate(() => Array.from(document.querySelectorAll('#it-extract-list tbody tr.gre-row')).map((tr) => tr.innerText.replace(/\s+/g, ' ').trim()));
    if (restored.length !== 2) throw new Error('extract items not restored on tab switch: ' + JSON.stringify(restored));
    await page.locator('#it-extract-list tbody tr.gre-row').first().click();
    await page.waitForTimeout(150);
    await page.locator('#it-extract-edit').click();
    await page.waitForSelector('#grep-extract-dialog .grep-extract-dialog', { timeout: 8000 });
    await page.waitForFunction(() => /ms ·|Failed/.test((document.querySelector('#ge-status') || {}).textContent || ''), null, { timeout: 25000 });
    const editState = await page.evaluate(() => ({
      regexMode: document.querySelector('#ge-mode-regex').checked,
      regex: document.querySelector('#ge-regex').value,
    }));
    if (!editState.regexMode || !editState.regex) throw new Error('Edit should open the item in its own mode with its values: ' + JSON.stringify(editState));
    await page.locator('#ge-case-sensitive').check();
    await page.locator('#ge-ok').click();
    await page.waitForSelector('#grep-extract-dialog', { state: 'detached', timeout: 8000 });
    const edited = await page.evaluate(() => (document.querySelector('#it-extract-list tbody tr.gre-row') || {}).innerText || '');
    if (!/case sensitive/.test(edited)) throw new Error('the edit was not saved: ' + edited);
    await page.locator('#it-extract-list tbody tr.gre-row').nth(1).click();
    await page.waitForTimeout(150);
    await page.locator('#it-extract-remove').click();
    await page.waitForTimeout(300);
    const afterRemove = await page.evaluate(() => ({
      rows: document.querySelectorAll('#it-extract-list tbody tr.gre-row').length,
      count: (document.querySelector('#it-extract-count') || {}).textContent || '',
      toast: (document.querySelector('#toast') || {}).textContent || '',
    }));
    if (afterRemove.rows !== 1 || afterRemove.count !== '1 item') throw new Error('Remove did not drop the item: ' + JSON.stringify(afterRemove));
    step('editAndRemove', { edited: edited.replace(/\s+/g, ' ').trim().slice(0, 90), afterRemove });

    // ---- 7. Exclude HTTP headers is honoured by the matcher (header-only value invisible) ----
    const excl = await (async () => {
      await page.locator('#it-extract-add').click();
      await page.waitForSelector('#grep-extract-dialog .grep-extract-dialog', { timeout: 8000 });
      await page.waitForFunction(() => /ms ·|Failed/.test((document.querySelector('#ge-status') || {}).textContent || ''), null, { timeout: 25000 });
      await page.locator('#ge-mode-regex').check();
      await page.locator('#ge-regex').fill('X-Probe-Header: (hdr-needle-9)');
      await page.waitForTimeout(400);
      const before = (await page.locator('#ge-preview').innerText()).trim();
      await page.locator('#ge-exclude-headers').check();
      await page.waitForTimeout(400);
      const after = (await page.locator('#ge-preview').innerText()).trim();
      await page.locator('#ge-cancel').click();
      await page.waitForSelector('#grep-extract-dialog', { state: 'detached', timeout: 8000 });
      return { before, after };
    })();
    if (!/Extracted value: hdr-needle-9/.test(excl.before)) throw new Error('header-only regex should match with headers in scope: ' + excl.before);
    if (/Extracted value: hdr-needle-9/.test(excl.after)) throw new Error('Exclude HTTP headers should hide header-only values: ' + excl.after);
    step('excludeHeaders', excl);

    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.slice(0, 3).join(' | '));
    console.log('GREP EXTRACT SMOKE PASSED');
  } catch (e) {
    console.error('GREP EXTRACT SMOKE FAILED:', e.message);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'p30-grep-extract-fail.png') }); } catch (_) {}
    process.exitCode = 1;
  } finally {
    console.log('RESULT_JSON=' + JSON.stringify({ ok: !process.exitCode, steps: Object.keys(results.steps), errors: results.errors.slice(0, 5) }));
    await browser.close().catch(() => {});
    origin.close();
  }
})();

async function __gre_add_section(page) {
  // the Grep – Extract block lives in Settings; the pane is hidden until its rail tab is active
  const b = page.locator('#it-rail .it-rail-btn[data-itrail="settings"]');
  if (await b.count() && !(await b.evaluate((x) => x.classList.contains('active')))) { await b.click(); await page.waitForTimeout(250); }
  await page.waitForSelector('#it-extract-block', { state: 'visible', timeout: 8000 });
}
async function __gre_show_payloads(page) {
  const b = page.locator('#it-rail .it-rail-btn[data-itrail="payloads"]');
  if (await b.count() && !(await b.evaluate((x) => x.classList.contains('active')))) { await b.click(); await page.waitForTimeout(250); }
}
