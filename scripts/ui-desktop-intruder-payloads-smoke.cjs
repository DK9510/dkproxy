// R78 B3 smoke (new feature only) — Intruder payload lists, generators and results options.
//   1. custom iterator (template + value list + numeric range) drives a real attack,
//   2. directory payload list: the server resolves the folder and offers its files, one is used,
//   3. results options: row ordering + column visibility, verified on the rendered table.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.R78_ORIGIN_PORT || 19871);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('OK ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(300); }
async function setTemplate(page, text) { const ta = page.locator('#it-grid textarea.msg-textarea').first(); await ta.waitFor({ timeout: 8000 }); await ta.fill(text); await page.waitForTimeout(200); }
async function closePopup(page) { const b = page.locator('#it-popup-close'); if (await b.count()) { await b.click({ force: true }).catch(() => {}); await page.waitForTimeout(300); } }
async function rows(page) { return page.evaluate(() => Array.from(document.querySelectorAll('#intruder-table tbody tr')).map((tr) => tr.innerText.replace(/\s+/g, ' ').trim())); }
async function runAttack(page, expectRows) {
  await page.locator('#it-start').click();
  await page.waitForFunction((n) => document.querySelectorAll('#intruder-table tbody tr').length === n, expectRows, { timeout: 25000 });
  await page.waitForFunction(() => !document.querySelector('#it-stop') || document.querySelector('#it-stop').disabled, null, { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(400);
  const out = await rows(page);
  await closePopup(page);
  return out;
}
async function openResults(page) {
  if (!(await page.locator('#intruder-table').count())) {
    await page.locator('#it-open-results').click();
    await page.waitForSelector('#intruder-table', { timeout: 8000 });
    await page.waitForTimeout(300);
  }
}

(async () => {
  const origin = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end(`echo=${u.searchParams.get('p') || ''} len=${(u.searchParams.get('p') || '').length}`);
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  // Payload directory fixture: two files, one with 3 usable lines.
  const payloadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'r78b3-payloads-'));
  fs.writeFileSync(path.join(payloadDir, 'users.txt'), 'alice\nbob\ncarol\n');
  fs.writeFileSync(path.join(payloadDir, 'one.txt'), 'solo\n');
  fs.mkdirSync(path.join(payloadDir, 'nested'), { recursive: true });

  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  const page = await context.newPage();
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'r78b3-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(600);

    await nav(page, 'intruder');
    await page.waitForSelector('#it-host', { timeout: 10000 });
    await page.locator('#it-host').fill('127.0.0.1');
    await page.locator('#it-port').fill(String(ORIGIN_PORT));
    await page.locator('#it-scheme').selectOption('http');
    await setTemplate(page, `GET /i?p=~p~ HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\n\n`);

    // ---- 1. the new payload types are selectable (not "not yet" disabled) ----
    const typeOpts = await page.locator('.pset-type').first().locator('option').evaluateAll((os) => os.map((o) => ({ v: o.value, disabled: o.disabled })));
    for (const t of ['custom_iterator', 'character_substitution', 'recursive_grep', 'illegal_unicode', 'username_generator', 'bit_flipper', 'directory_file']) {
      const o = typeOpts.find((x) => x.v === t);
      if (!o) throw new Error('payload type missing from the list: ' + t);
      if (o.disabled) throw new Error('payload type is still disabled: ' + t);
    }
    step('newTypesSelectable', { total: typeOpts.length });

    // ---- 2. custom iterator: template {0}-{1} over [a,b] x [1-2] = 4 payloads ----
    await page.locator('.pset-type').first().selectOption('custom_iterator');
    await page.waitForSelector('.pset-field[data-k="template"]', { timeout: 6000 });
    await page.locator('.pset-field[data-k="template"]').fill('{0}-{1}');
    await page.locator('.pset-field[data-k="partsText"]').fill('a,b\n1-2');
    await page.waitForTimeout(300);
    let r = await runAttack(page, 5);
    const flat = r.join(' | ');
    for (const want of ['a-1', 'a-2', 'b-1', 'b-2']) if (!flat.includes(want)) throw new Error(`custom iterator payload ${want} missing from results: ${flat}`);
    step('customIteratorRan', { rows: r.length, sample: r[0].slice(0, 90) });

    // ---- 3. directory payload list ----
    await page.locator('.pset-type').first().selectOption('directory_file');
    await page.waitForSelector('.pset-listdir', { timeout: 6000 });
    await page.locator('.pset-field[data-k="dir"]').fill(payloadDir);
    await page.locator('.pset-listdir').click();
    await page.waitForFunction(() => document.querySelectorAll('.pset-field[data-k="file"] option').length > 0
      && Array.from(document.querySelectorAll('.pset-field[data-k="file"] option')).some((o) => o.value), null, { timeout: 8000 });
    const fileOpts = await page.locator('.pset-field[data-k="file"] option').evaluateAll((os) => os.map((o) => o.textContent.trim()));
    if (!fileOpts.some((t) => t.includes('users.txt') && t.includes('3'))) throw new Error('users.txt with 3 lines not offered: ' + JSON.stringify(fileOpts));
    if (fileOpts.some((t) => t.includes('nested'))) throw new Error('a directory was offered as a payload file: ' + JSON.stringify(fileOpts));
    await page.locator('.pset-field[data-k="file"]').selectOption('users.txt');
    await page.waitForTimeout(300);
    step('directoryListed', { files: fileOpts });

    r = await runAttack(page, 4);
    const dirFlat = r.join(' | ');
    for (const want of ['alice', 'bob', 'carol']) if (!dirFlat.includes(want)) throw new Error(`directory payload ${want} missing from results: ${dirFlat}`);
    step('directoryPayloadsSent', { rows: r.length, sample: r.map((x) => x.slice(0, 60)) });

    // ---- 4. results options: column visibility + ordering ----
    await openResults(page);
    const headBefore = await page.locator('#intruder-table thead').innerText();
    if (!/Status/.test(headBefore)) throw new Error('Status column should be visible by default: ' + headBefore);
    await page.locator('.it-col-toggle[data-col="status"]').uncheck();
    await page.waitForTimeout(400);
    const headAfter = await page.locator('#intruder-table thead').innerText();
    if (/Status/.test(headAfter)) throw new Error('Status column still rendered after unchecking: ' + headAfter);
    for (const need of ['Time of day', 'Response received', 'Response completed', 'Error', 'Timeout', 'Length', 'Comment']) { if (!headAfter.includes(need)) throw new Error('R79 P12: ' + need + ' column disappeared when Status was hidden: ' + headAfter); }
    step('columnVisibility', { before: headBefore.replace(/\s+/g, ' ').trim(), after: headAfter.replace(/\s+/g, ' ').trim() });

    await page.locator('.it-col-toggle[data-col="status"]').check();
    await page.waitForTimeout(300);
    await page.locator('#it-result-order').selectOption('length');
    await page.waitForTimeout(400);
    const orderRows = await rows(page);
    // lengths of "alice"(5) "bob"(3) "carol"(5) — sorted ascending means bob first.
    // R79 P49: the baseline row is in the table too, so look at the payload rows only.
    const orderPayloads = orderRows.filter((r) => !/ baseline /.test(r));
    if (!/bob/.test(orderPayloads[0])) throw new Error('length ordering did not put the shortest response first: ' + JSON.stringify(orderRows));
    await page.locator('#it-result-order').selectOption('plan');
    await page.waitForTimeout(300);
    step('rowOrdering', { firstByLength: orderPayloads[0].slice(0, 60) });
    await page.screenshot({ path: path.join(SHOT_DIR, 'r78-intruder-payloads.png') });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R78B3 SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r78b3-failure.png') }); } catch (_) {}
  } finally {
    await context.close(); await browser.close(); origin.close();
    try { fs.rmSync(payloadDir, { recursive: true, force: true }); } catch (_) {}
  }
  fs.writeFileSync(path.join(SHOT_DIR, 'r78b3-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
