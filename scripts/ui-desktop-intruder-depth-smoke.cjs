// Intruder depth smoke: extra payload generators (brute forcer), follow redirects, saved attack
// configs (generators/processing/options, persistence, load, delete), resource pool create/persist.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __gre = require('./lib/grep-extract.cjs'); // R79 P30 Grep – Extract dialog
const __pane = require('./lib/intruder-pane.cjs'); // R79 P13 side panels
const __dlg = require('./lib/app-dialog.cjs'); // R79 P10 in-app dialogs
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.ORIGIN_PORT || 19306);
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
    if (req.url.startsWith('/redir/')) { res.writeHead(302, { Location: '/final' }); res.end('redirect'); return; }
    if (req.url === '/final') { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('redirect final'); return; }
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end(`intruder-origin path=${req.url} hdr=${req.headers['x-pass'] || ''} saved=${req.url.includes('/saved/')}`);
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  await __dlg.install(page);
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'intruder-depth-' + Date.now();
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
    await page.locator('#it-host').fill('127.0.0.1');
    await page.locator('#it-port').fill(String(ORIGIN_PORT));
    await page.locator('#it-scheme').selectOption('http');
    // payload type list check
    const typeOpts = await page.locator('.pset-type option').allInnerTexts();
    const unsupportedDisabled = await page.locator('.pset-type option[disabled]').count();
    if (!typeOpts.some((t) => t.includes('Brute forcer')) || !typeOpts.some((t) => t.includes('Dates')) || !typeOpts.some((t) => t.includes('Null payloads'))) throw new Error('payload type list missing generators: ' + typeOpts.join(','));
    // R78 B3: Custom iterator, Character substitution, Recursive grep, Illegal Unicode, Username
    // generator and Bit flipper are implemented now, so the list has no disabled entries left.
    for (const name of ['Custom iterator', 'Character substitution', 'Recursive grep', 'Illegal Unicode', 'Username generator', 'Bit flipper']) {
      if (!typeOpts.some((t) => t.includes(name))) throw new Error('generator missing from the payload type list: ' + name);
    }
    if (unsupportedDisabled !== 0) throw new Error('payload type list still has disabled entries: ' + unsupportedDisabled);
    step('payloadTypeList', { options: typeOpts.length, disabledNotYet: unsupportedDisabled });

    // ---- brute forcer generator run ----
    await setTemplate(page, `GET /gen/~x~ HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\n\n`);
    await __pane.showPane(page, 'payloads');
    await page.locator('.pset-type').first().selectOption('brute_forcer');
    await page.waitForSelector('.pset-field[data-k="charset"]', { timeout: 6000 });
    await page.locator('.pset-field[data-k="charset"]').fill('ab');
    await page.locator('.pset-field[data-k="minLen"]').fill('1');
    await page.locator('.pset-field[data-k="maxLen"]').fill('2');
    await page.locator('#it-start').click();
    await page.waitForSelector('#intruder-table tbody tr', { timeout: 15000 });
    await page.waitForFunction(() => document.querySelectorAll('#intruder-table tbody tr').length === 7, null, { timeout: 12000 });
    const genText = await page.locator('#intruder-table tbody').innerText();
    if (!genText.includes('aa') || !genText.includes('bb')) throw new Error('brute forcer payload results wrong: ' + genText.slice(0, 400));
// R79 P49 — row 0 is the baseline request (the template as written), payload rows follow
await page.waitForSelector('#it-result-detail .msg-pane', { timeout: 8000 });
await page.waitForFunction(() => (document.querySelector('#it-result-detail')?.innerText || '').includes('intruder-origin path=/gen/~x~ hdr='), null, { timeout: 8000 });
await page.locator('#intruder-table tbody tr').nth(1).click();
await page.waitForFunction(() => (document.querySelector('#it-result-detail')?.innerText || '').includes('intruder-origin path=/gen/a hdr='), null, { timeout: 8000 });
await page.locator('#intruder-table tbody tr').nth(3).click();
await page.waitForFunction(() => (document.querySelector('#it-result-detail')?.innerText || '').includes('intruder-origin path=/gen/aa hdr='), null, { timeout: 8000 });
    await page.screenshot({ path: path.join(SHOT_DIR, '16-intruder-generators.png') });
    step('bruteForcerRun', { rows: 6, status: await page.locator('#it-status').innerText() });
await closeResultsPopup(page);

    // ---- resource pool create + follow redirects run ----
    await __pane.showPane(page, 'pool');
    await page.locator('#pool-new').click();
    await page.waitForSelector('#pool-name', { timeout: 6000 });
    await page.locator('#pool-name').fill('Polite');
    for (const on of ['#pool-max-on', '#pool-delay-on', '#pool-throttle-on']) { if (await page.locator(on).count()) await page.locator(on).check(); }
    await page.locator('#pool-max').fill('2');
    await page.locator('#pool-delay').fill('40');
    await page.locator('#pool-random').fill('10');
    await page.locator('#pool-throttle').fill('503');
    await page.locator('#pool-save').click();
    await waitToast(page, 'Resource pool');
    await page.waitForFunction(() => { const r = document.querySelector('#it-pool-table .pool-sel:checked'); return !!r && Number(r.value) > 0; }, null, { timeout: 8000 });
    const poolVal = await page.evaluate(() => (document.querySelector('#it-pool-table .pool-sel:checked') || {}).value || '');
    const poolLabel = await page.evaluate(() => { const r = document.querySelector('#it-pool-table tr:has(.pool-sel:checked)'); return r ? r.innerText.replace(/\s+/g, ' ').trim() : ''; });
    if (!poolLabel.includes('Polite') || !/ 2 /.test(poolLabel)) throw new Error('pool not selected/saved: ' + poolLabel);
    step('poolCreated', { id: poolVal, label: poolLabel });
    // switch payload set back to simple list and test redirect follow
    await __pane.showPane(page, 'payloads');
    await page.locator('.pset-type').first().selectOption('list');
    await page.waitForSelector('.pset-values', { timeout: 6000 });
    await page.locator('.pset-values').first().fill('one\ntwo');
    await setTemplate(page, `GET /redir/~x~ HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\n\n`);
    await __pane.showPane(page, 'settings');
    await page.locator('#it-follow').check();
    await page.locator('#it-start').click();
    await page.waitForFunction(() => document.querySelectorAll('#intruder-table tbody tr').length === 3, null, { timeout: 15000 });
    await page.waitForFunction(() => /redirect final/.test(document.querySelector('#it-result-detail')?.innerText || ''), null, { timeout: 10000 });
    await page.screenshot({ path: path.join(SHOT_DIR, '17-intruder-resource-pool.png') });
    step('followRedirectsWithPool', { rows: 2, preview: (await page.locator('#it-result-detail').innerText()).replace(/\s+/g, ' ').slice(0, 180) });
await closeResultsPopup(page);

    // save redirect attack
    await __dlg.plan(page, { accept: true, value: 'Redirect check' });
    await page.locator('#it-save-attack').click();
    await waitToast(page, 'Attack saved');
    await page.waitForFunction(() => { const s = document.querySelector('#it-saved'); return s && s.value !== '0'; }, null, { timeout: 8000 });
    step('savedRedirectAttack', { savedId: await page.locator('#it-saved').inputValue() });

    // ---- configure pitchfork attack with case_modification + list + processing + options, save ----
    await page.locator('#it-attack').selectOption('pitchfork');
    await setTemplate(page, `GET /saved/~u~ HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\nX-Pass: ~p~\n\n`);
    await __pane.showPane(page, 'payloads');
    await page.locator('.pset-type').first().selectOption('case_modification');
    await page.waitForSelector('.pset-values', { timeout: 6000 });
    await page.locator('.pset-values').first().fill('alice\nbob');
    await page.locator('.pset-field[data-k="caseMode"]').first().selectOption('upper');
    await __pane.showPane(page, 'payloads');
    // R79 P29 — payload sets follow the ~...~ positions: pitchfork + 2 markers already gives 2 sets,
    // and the "Payload set:" dropdown picks which one is edited (one set is rendered at a time).
    await page.waitForFunction(() => document.querySelectorAll('#it-payload-set option').length === 2, null, { timeout: 6000 });
    await page.locator('#it-payload-set').selectOption('1');
    await page.waitForTimeout(200);
    await page.locator('.pset-values').first().fill('p1\np2');
    await page.waitForTimeout(150);
    // R79 P14 — payload processing is Burp's rules table + dialog now (was a `prefix:` textarea).
    await page.locator('#it-proc-add').click();
    await page.waitForSelector('#proc-dialog .proc-dialog', { timeout: 5000 });
    await page.locator('#proc-fields [data-proc-field="value"]').fill('pre_');
    await page.locator('#proc-ok').click();
    await page.waitForTimeout(200);
    await __pane.showPane(page, 'settings');
    await page.locator('#it-concurrency').fill('3');
    await page.locator('#it-delay').fill('5');
    await page.locator('#it-retries').fill('1');
    await page.locator('#it-retry-delay').fill('50');
    await __gre.addGrepExtractRegex(page, 'path=([^ ]+)'); // R79 P30 — item list, not a textarea
    await __dlg.plan(page, { accept: true, value: 'Login chain' });
    await page.locator('#it-save-attack').click();
    await waitToast(page, 'Attack saved');
    await page.waitForFunction(() => { const s = document.querySelector('#it-saved'); return s && s.value !== '0' && [...s.options].some((o) => o.text === 'Login chain'); }, null, { timeout: 8000 });
    const savedIdBefore = await page.locator('#it-saved').inputValue();
    step('savedPitchforkAttack', { savedId: savedIdBefore });

    // ---- reload persistence + load saved attack ----
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    if ((await page.locator('#project-name').innerText()).trim() !== projectName) throw new Error('project not reopened');
    await nav(page, 'intruder');
    await page.waitForSelector('#it-host', { timeout: 10000 });
    await page.waitForFunction(() => [...document.querySelectorAll('#it-saved option')].some((o) => o.text === 'Login chain'), null, { timeout: 10000 });
    await __pane.showPane(page, 'pool');
    await page.waitForFunction(() => Array.from(document.querySelectorAll('#it-pool-table tbody tr')).some((tr) => tr.innerText.includes('Polite')), null, { timeout: 10000 });
    await __pane.showPane(page, 'settings');
    await page.locator('#it-saved').selectOption({ label: 'Login chain' });
    await page.waitForFunction(() => document.querySelector('#it-host')?.value === '127.0.0.1', null, { timeout: 10000 });
    await __pane.showPane(page, 'payloads');
    await page.waitForSelector('.pset-type', { timeout: 8000 });
    const loaded = {
      attack: await page.locator('#it-attack').inputValue(),
      template: await page.locator('#it-grid textarea.msg-textarea').first().inputValue(),
      setTypes: await (async () => {
        const out = [];
        for (const v of ['0', '1']) {
          await page.locator('#it-payload-set').selectOption(v);
          await page.waitForTimeout(150);
          out.push(await page.locator('#it-right .pset-type').first().inputValue());
        }
        await page.locator('#it-payload-set').selectOption('0');
        return out;
      })(),
      processing: await page.locator('#it-proc-table tbody tr.proc-row .proc-rule').allInnerTexts().then((rows) => rows.join(' | ')),
      concurrency: await page.locator('#it-concurrency').inputValue(),
      retries: await page.locator('#it-retries').inputValue(),
      extract: (await page.locator('#it-extract-list').innerText()).replace(/\s+/g, ' ').trim(),
      follow: await page.locator('#it-follow').isChecked(),
      pool: await page.evaluate(() => (document.querySelector('#it-pool-table .pool-sel:checked') || {}).value || ''),
    };
    if (loaded.attack !== 'pitchfork' || !loaded.template.includes('/saved/~u~') || loaded.setTypes[0] !== 'case_modification' || loaded.setTypes[1] !== 'list' || loaded.processing !== 'Add prefix: "pre_"' || loaded.retries !== '1' || !loaded.follow || !loaded.extract.includes('path=([^ ]+)')) throw new Error('saved attack not loaded correctly: ' + JSON.stringify(loaded));
    await page.screenshot({ path: path.join(SHOT_DIR, '18-intruder-saved-attack.png') });
    step('loadedSavedAttack', loaded);

    // run loaded attack -> 2 results, payloads processed
    await page.locator('#it-start').click();
    await page.waitForFunction(() => document.querySelectorAll('#intruder-table tbody tr').length === 3, null, { timeout: 15000 });
    const runText = await page.locator('#intruder-table tbody').innerText();
    if (!runText.includes('pre_ALICE') || !runText.includes('pre_p1')) throw new Error('loaded attack run payloads wrong: ' + runText.slice(0, 500));
await page.locator('#intruder-table tbody tr').nth(1).click(); // R79 P49: row 0 is the baseline
await page.waitForFunction(() => (document.querySelector('#it-result-detail')?.innerText || '').includes('hdr=pre_p1'), null, { timeout: 8000 });
    step('loadedAttackRun', { rows: 2, preview: runText.replace(/\s+/g, ' ').slice(0, 220) });
await closeResultsPopup(page);

    // delete saved attack
    await __dlg.plan(page, { accept: true });
    await __pane.showPane(page, 'settings');
    await page.locator('#it-delete-attack').click();
    await waitToast(page, 'Saved attack deleted');
    await page.waitForFunction(() => ![...document.querySelectorAll('#it-saved option')].some((o) => o.text === 'Login chain'), null, { timeout: 8000 });
    step('deletedSavedAttack', { remainingOptions: (await page.locator('#it-saved option').allInnerTexts()).length });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('INTRUDER DEPTH SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '94-intruder-failure.png') }); } catch (_) {}
  } finally { await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'intruder-depth-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
