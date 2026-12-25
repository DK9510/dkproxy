// R79 P14 smoke — Burp's Intruder payload processing: a rules table plus the "Add payload
// processing rule" dialog whose field set follows the rule type.
//
// Proves, against a real origin:
//   · the Payloads panel carries Burp's Enabled / Rule table and the Add·Edit·Remove·Up·Down toolbar;
//   · Add opens "Add payload processing rule" with a rule-type dropdown listing Burp's rule types,
//     and the dialog's fields change with the type (Add prefix → "Prefix:", Match / replace →
//     "Regex:" + "Replace with:", Substring → "Start offset:" + "Length:", Hash → "Algorithm:", …);
//   · an invalid regular expression is refused with an inline error instead of being saved;
//   · rules run in order on the wire (Add prefix → Add suffix → Skip if matches regex drops a
//     payload), and the Enabled checkbox / Up / Down really change what the origin receives;
//   · the attack window's Payloads pane shows and edits the same rules.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __pane = require('./lib/intruder-pane.cjs'); // R79 P13 side panels
const __dlg = require('./lib/app-dialog.cjs'); // R79 P10 in-app dialogs
const http = require('http');
const fs = require('fs');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }

const KINDS = ['Add prefix', 'Add suffix', 'Match / replace', 'Substring', 'Reverse substring', 'Modify case', 'Encode', 'Decode', 'Hash', 'Add raw payload', 'Skip if matches regex'];

(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const seen = [];
  const origin = http.createServer((req, res) => {
    seen.push(req.url);
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ok ' + req.url);
  });
  await new Promise((r) => origin.listen(0, '127.0.0.1', r));
  const port = origin.address().port;
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  await __dlg.install(page, { accept: true });
  const projectName = 'it-proc-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(400);
    await page.locator('#nav-tabs .nav-tab[data-tab="intruder"]').click();
    await page.waitForSelector('#it-grid textarea.msg-textarea', { timeout: 8000 });
    await page.waitForTimeout(350);
    await __pane.showPane(page, 'payloads');

    // ---- 1. the rules table and the Add dialog ----
    const tableHeads = (await page.locator('#it-proc-table thead').innerText()).replace(/\s+/g, ' ').trim();
    if (tableHeads !== 'Enabled Rule') throw new Error('processing table header wrong: ' + tableHeads);
    const emptyRow = (await page.locator('#it-proc-table tbody').innerText()).replace(/\s+/g, ' ').trim();
    if (!/No payload processing rules/.test(emptyRow)) throw new Error('empty processing table should say so: ' + emptyRow);
    for (const id of ['#it-proc-add', '#it-proc-edit', '#it-proc-remove', '#it-proc-up', '#it-proc-down']) {
      if (!(await page.locator(id).count())) throw new Error('missing toolbar button ' + id);
    }
    await page.locator('#it-proc-add').click();
    await page.waitForSelector('#proc-dialog .proc-dialog', { timeout: 5000 });
    const dlgTitle = (await page.locator('#proc-dialog .app-dialog-head').innerText()).trim();
    if (dlgTitle !== 'Add payload processing rule') throw new Error('dialog title wrong: ' + dlgTitle);
    const kindOpts = await page.locator('#proc-kind option').allInnerTexts();
    if (JSON.stringify(kindOpts) !== JSON.stringify(KINDS)) throw new Error('rule-type dropdown wrong: ' + JSON.stringify(kindOpts));
    const defaultFields = await page.locator('#proc-fields .proc-dlg-field > span').allInnerTexts();
    if (defaultFields.join('|') !== 'Prefix:') throw new Error('Add prefix should ask for “Prefix:”: ' + JSON.stringify(defaultFields));
    if (!(await page.locator('#proc-fields [data-proc-field="value"]').count())) throw new Error('Add prefix is missing its input box');
    step('dialogDropdown', { title: dlgTitle, kinds: kindOpts, addPrefixField: defaultFields });

    // ---- 2. the field set follows the rule type ----
    const fieldMap = {};
    const expected = {
      'Add suffix': ['Suffix:'],
      'Match / replace': ['Regex:', 'Replace with:'],
      'Substring': ['Start offset:', 'Length:'],
      'Reverse substring': ['End offset:', 'Length:'],
      'Modify case': ['Modify case:'],
      'Encode': ['Encoding:'],
      'Decode': ['Decoding:'],
      'Hash': ['Algorithm:'],
      'Add raw payload': ['Position:'],
      'Skip if matches regex': ['Regex:'],
    };
    for (const [label, want] of Object.entries(expected)) {
      await page.locator('#proc-kind').selectOption({ label });
      await page.waitForTimeout(60);
      const labels = await page.locator('#proc-fields .proc-dlg-field > span').allInnerTexts();
      fieldMap[label] = labels.join('|');
      if (labels.join('|') !== want.join('|')) throw new Error(`“${label}” fields wrong: ${JSON.stringify(labels)} want ${JSON.stringify(want)}`);
    }
    const selectOpts = {};
    for (const [label, field] of [['Modify case', 'mode'], ['Encode', 'scheme'], ['Hash', 'algorithm'], ['Add raw payload', 'mode']]) {
      await page.locator('#proc-kind').selectOption({ label });
      await page.waitForTimeout(60);
      selectOpts[label] = await page.locator(`#proc-fields [data-proc-field="${field}"] option`).allInnerTexts();
    }
    if (selectOpts['Hash'].join('|') !== 'SHA-1|SHA-256|SHA-512|MD5') throw new Error('Hash algorithms wrong: ' + JSON.stringify(selectOpts['Hash']));
    if (selectOpts['Encode'].join('|') !== 'URL|HTML|Base64|ASCII hex') throw new Error('Encode schemes wrong: ' + JSON.stringify(selectOpts['Encode']));
    step('fieldSets', { fields: fieldMap, hashAlgorithms: selectOpts['Hash'], encodeSchemes: selectOpts['Encode'], caseModes: selectOpts['Modify case'], rawPositions: selectOpts['Add raw payload'] });

    // ---- 3. an invalid regex is refused, then a valid rule saves ----
    await page.locator('#proc-kind').selectOption({ label: 'Match / replace' });
    await page.locator('#proc-fields [data-proc-field="find"]').fill('(');
    await page.locator('#proc-ok').click();
    await page.waitForTimeout(150);
    if (!(await page.locator('#proc-dialog').count())) throw new Error('an invalid regex should not close the dialog');
    const errText = (await page.locator('#proc-error').innerText()).trim();
    if (!/Invalid regular expression/i.test(errText)) throw new Error('invalid regex should raise an inline error: ' + JSON.stringify(errText));
    await page.locator('#proc-cancel').click();
    await page.waitForTimeout(150);
    if (await page.locator('#proc-dialog').count()) throw new Error('Cancel should close the dialog');
    if ((await page.locator('#it-proc-table tbody tr.proc-row').count()) !== 0) throw new Error('Cancel should not add a rule');
    step('regexValidation', { error: errText, cancelledCleanly: true });

    // ---- 4. add the three rules the wire proof needs ----
    const addRule = async (label, fills) => {
      await __pane.showPane(page, 'payloads');
      await page.locator('#it-proc-add').click();
      await page.waitForSelector('#proc-dialog .proc-dialog', { timeout: 5000 });
      await page.locator('#proc-kind').selectOption({ label });
      await page.waitForTimeout(60);
      for (const [field, value] of Object.entries(fills || {})) await page.locator(`#proc-fields [data-proc-field="${field}"]`).fill(value);
      await page.locator('#proc-ok').click();
      await page.waitForTimeout(200);
      if (await page.locator('#proc-dialog').count()) throw new Error('OK did not close the rule dialog');
    };
    await addRule('Skip if matches regex', { find: '^skip' });
    await addRule('Add prefix', { value: 'p_' });
    await addRule('Add suffix', { value: '_s' });
    const rows = await page.locator('#it-proc-table tbody tr.proc-row .proc-rule').allInnerTexts();
    const wantRows = ['Skip if matches regex: "^skip"', 'Add prefix: "p_"', 'Add suffix: "_s"'];
    if (JSON.stringify(rows) !== JSON.stringify(wantRows)) throw new Error('processing table rows wrong: ' + JSON.stringify(rows));
    const checks = await page.locator('#it-proc-table .proc-en').evaluateAll((els) => els.map((e) => e.checked));
    if (JSON.stringify(checks) !== JSON.stringify([true, true, true])) throw new Error('new rules should be enabled: ' + JSON.stringify(checks));
    step('addRules', { rows, enabled: checks });

    // ---- 5. the rules shape the request that reaches the origin ----
    await page.locator('#it-host').fill('127.0.0.1');
    await page.locator('#it-port').fill(String(port));
    await page.waitForTimeout(150);
    await page.locator('#it-grid textarea.msg-textarea').first().fill(`GET /proc/~p~ HTTP/1.1\nHost: 127.0.0.1:${port}\n\n`);
    await page.waitForTimeout(200);
    await __pane.showPane(page, 'payloads');
    await page.locator('.pset-values').first().fill('a\nskip1\nb');
    await __pane.showPane(page, 'settings');
    await page.locator('#it-concurrency').fill('1');
    await page.locator('#it-start').click();
    await page.waitForFunction(() => /Results \(\d+\)/.test(document.querySelector('#it-open-results')?.textContent || ''), null, { timeout: 15000 });
    await page.waitForTimeout(500);
    const sent1 = seen.filter((u) => u.startsWith('/proc/'));
    // R79 P49 — the baseline request is the template verbatim (markers included, no processing rule)
    if (sent1.filter((u) => u === '/proc/~p~').length !== 1) throw new Error('the baseline request should be sent as the template (/proc/~p~): ' + JSON.stringify(sent1));
    const sentPayloads = sent1.filter((u) => u !== '/proc/~p~').sort();
    if (JSON.stringify(sentPayloads) !== JSON.stringify(['/proc/p_a_s', '/proc/p_b_s'])) {
      throw new Error('processing rules not applied on the wire (skip should drop skip1): ' + JSON.stringify(sent1));
    }
    step('rulesOnTheWire', { sent: sent1 });

    // ---- 6. the attack window shows the same rules and can add one ----
    if (!(await page.locator('#it-result-popup').count())) {
      await page.locator('#it-open-results').click();
      await page.waitForSelector('#it-win-right', { timeout: 5000 });
      await page.waitForTimeout(300);
    }
    // the window has its own rail; the side-panel choice is shared, so bring Payloads into view there
    const winPayloads = page.locator('#it-win-rail .it-rail-btn[data-itrail="payloads"]');
    if (await winPayloads.count() && !(await winPayloads.evaluate((b) => b.classList.contains('active')))) {
      await winPayloads.click();
      await page.waitForTimeout(250);
    }
    const winRows = await page.locator('#itw-proc-table tbody tr.proc-row .proc-rule').allInnerTexts();
    if (JSON.stringify(winRows) !== JSON.stringify(wantRows)) throw new Error('attack window processing rows differ: ' + JSON.stringify(winRows));
    await page.locator('#itw-proc-add').click();
    await page.waitForSelector('#proc-dialog .proc-dialog', { timeout: 5000 });
    await page.locator('#proc-kind').selectOption({ label: 'Modify case' });
    await page.locator('#proc-fields [data-proc-field="mode"]').selectOption('upper');
    await page.locator('#proc-ok').click();
    await page.waitForTimeout(300);
    const winRows2 = await page.locator('#itw-proc-table tbody tr.proc-row .proc-rule').allInnerTexts();
    if (winRows2.length !== 4 || winRows2[3] !== 'Modify case: To upper case') throw new Error('rule added from the attack window missing: ' + JSON.stringify(winRows2));
    await page.locator('#it-popup-close').click();
    await page.waitForTimeout(250);
    const mainRows2 = await page.locator('#it-proc-table tbody tr.proc-row .proc-rule').allInnerTexts();
    if (JSON.stringify(mainRows2) !== JSON.stringify(winRows2)) throw new Error('the Intruder tab panel did not pick up the window edit: ' + JSON.stringify(mainRows2));
    step('windowPaneShared', { windowRows: winRows2, mainRows: mainRows2 });

    // ---- 7. Enabled / Up / Down change what runs ----
    await __pane.showPane(page, 'payloads');
    // turn the skip rule (index 0) off — skip1 must now be sent
    await page.locator('#it-proc-table .proc-en').nth(0).uncheck();
    await page.waitForTimeout(200);
    const enAfter = await page.locator('#it-proc-table .proc-en').evaluateAll((els) => els.map((e) => e.checked));
    if (JSON.stringify(enAfter) !== JSON.stringify([false, true, true, true])) throw new Error('unchecking the skip rule did not stick: ' + JSON.stringify(enAfter));
    // move the "Modify case" rule (index 3) up one place, so it upper-cases before the suffix is added
    await page.locator('#it-proc-table tbody tr.proc-row').nth(3).click();
    await page.waitForTimeout(120);
    await page.locator('#it-proc-up').click();
    await page.waitForTimeout(150);
    const orderAfter = await page.locator('#it-proc-table tbody tr.proc-row .proc-rule').allInnerTexts();
    if (orderAfter[2] !== 'Modify case: To upper case') throw new Error('Up did not move the rule: ' + JSON.stringify(orderAfter));
    const before2 = seen.length;
    await __pane.showPane(page, 'settings');
    await page.locator('#it-start').click();
    await page.waitForFunction(() => /Results \(\d+\)/.test(document.querySelector('#it-open-results')?.textContent || ''), null, { timeout: 15000 });
    await page.waitForTimeout(500);
    const sent2 = seen.slice(before2).filter((u) => u.startsWith('/proc/'));
    const sent2Payloads = sent2.filter((u) => u !== '/proc/~p~').sort();
    if (JSON.stringify(sent2Payloads) !== JSON.stringify(['/proc/P_A_s', '/proc/P_B_s', '/proc/P_SKIP1_s'])) {
      throw new Error('with the skip rule disabled and Modify case moved before the suffix, the payloads should upper-case and include skip1: ' + JSON.stringify(sent2));
    }
    if (await page.locator('#it-result-popup').count()) { await page.locator('#it-popup-close').click(); await page.waitForTimeout(250); }
    await __pane.showPane(page, 'payloads');
    await page.locator('#it-proc-down').click();
    await page.waitForTimeout(150);
    const orderAfter2 = await page.locator('#it-proc-table tbody tr.proc-row .proc-rule').allInnerTexts();
    if (orderAfter2[3] !== 'Modify case: To upper case') throw new Error('Down did not move the rule back: ' + JSON.stringify(orderAfter2));
    step('toggleAndReorderOnTheWire', { enabled: enAfter, order: orderAfter, sent: sent2 });

    // ---- 8. Remove deletes the selected rule ----
    await __pane.showPane(page, 'payloads');
    await page.locator('#it-proc-table tbody tr.proc-row').nth(1).click();
    await page.waitForTimeout(120);
    await page.locator('#it-proc-remove').click();
    await page.waitForTimeout(200);
    const rowsAfterRemove = await page.locator('#it-proc-table tbody tr.proc-row .proc-rule').allInnerTexts();
    if (rowsAfterRemove.length !== 3 || rowsAfterRemove.some((r) => r.includes('Add prefix'))) throw new Error('Remove did not delete the selected rule: ' + JSON.stringify(rowsAfterRemove));
    step('removeRule', { rows: rowsAfterRemove });

    if (results.errors.length) throw new Error('page errors: ' + JSON.stringify(results.errors));
    console.log('RESULT_JSON=' + JSON.stringify({ ok: true, steps: Object.keys(results.steps), errors: results.errors }));
  } catch (e) {
    results.ok = false; results.failure = e.message;
    console.error('INTRUDER PROCESSING SMOKE FAILED: ' + e.message);
    console.log('RESULT_JSON=' + JSON.stringify({ ok: false, failure: e.message, steps: Object.keys(results.steps), errors: results.errors }));
    process.exitCode = 1;
  } finally {
    await browser.close(); origin.close();
  }
})();
