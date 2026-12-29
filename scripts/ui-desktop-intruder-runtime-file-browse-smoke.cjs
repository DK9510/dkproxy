// R79 P67 — Intruder → Payloads → Runtime file: the Browse… button opens the in-app file browser
// (Look in path, roots, directory list with folders first, Up, double-click to enter, File name +
// Files of type, Open/Cancel), the picked file fills the path box, the pane shows the real payload
// count before the attack, a bad path is refused inside the dialog, and the attack then sends the
// payloads read from that file.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.R79P67_ORIGIN_PORT || 19767);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
const tidy = (t) => String(t || '').replace(/\s+/g, ' ').trim();
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(300); }
async function setTemplate(page, text) { const ta = page.locator('#it-grid textarea.msg-textarea').first(); await ta.waitFor({ timeout: 8000 }); await ta.fill(text); await page.waitForTimeout(200); }
async function closePopup(page) { const b = page.locator('#it-popup-close'); if (await b.count()) { await b.click({ force: true }).catch(() => {}); await page.waitForTimeout(300); } }

(async () => {
  const origin = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end(`echo=${u.searchParams.get('p') || ''} len=${(u.searchParams.get('p') || '').length}`);
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const fuzzDir = fs.mkdtempSync(path.join(SHOT_DIR, 'r79p67-'));
  fs.mkdirSync(path.join(fuzzDir, 'fuzz'), { recursive: true });
  fs.writeFileSync(path.join(fuzzDir, 'fuzzlist.txt'), 'admin\nroot\ntest\n');
  fs.writeFileSync(path.join(fuzzDir, 'fuzz', 'inner.txt'), 'one\ntwo\n');
  fs.writeFileSync(path.join(fuzzDir, 'data.bin'), 'zzzz\n');

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'r79p67-' + Date.now();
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

    // ---- 1) Runtime file: the Browse… button + the empty state ----
    await page.locator('.pset-type').first().selectOption('file');
    await page.waitForSelector('.pset-browse', { timeout: 6000 });
    const pathInput = page.locator('.pset-field[data-k="path"]').first();
    if ((await pathInput.inputValue()) !== '') throw new Error('the path box should start empty: ' + (await pathInput.inputValue()));
    const count0 = tidy(await page.locator('#it-payload-count').innerText());
    if (count0 !== '0') throw new Error('payload count should be 0 with no file: ' + count0);
    const status0 = tidy(await page.locator('.pset-file-status').first().innerText());
    if (!/No file chosen/.test(status0)) throw new Error('empty-file status wrong: ' + status0);
    const browseLabel = tidy(await page.locator('.pset-browse').first().innerText());
    if (!/Browse/.test(browseLabel)) throw new Error('browse button label wrong: ' + browseLabel);
    step('browseButton', { label: browseLabel, count: count0, status: status0.slice(0, 60) });

    // ---- 2) the dialog opens on a real directory ----
    await page.locator('.pset-browse').first().click();
    await page.waitForSelector('#payload-file-browser .pfb-dialog', { timeout: 8000 });
    await page.waitForFunction(() => (document.querySelector('#pfb-dir')?.value || '').length > 0, null, { timeout: 8000 });
    const openDir = await page.locator('#pfb-dir').inputValue();
    if (!/^([A-Za-z]:[\\/]|[\\/])/.test(openDir)) throw new Error('dialog did not open on an absolute directory: ' + openDir);
    const roots = await page.locator('#pfb-roots .pfb-root').evaluateAll((bs) => bs.map((b) => b.textContent.trim()));
    if (!roots.some((r) => /Home/i.test(r))) throw new Error('the Home root is missing: ' + JSON.stringify(roots));
    const filterOpts = await page.locator('#pfb-filter option').evaluateAll((os) => os.map((o) => o.textContent.trim()));
    if (filterOpts.length !== 2 || !/All files/.test(filterOpts[1])) throw new Error('Files of type options wrong: ' + JSON.stringify(filterOpts));
    for (const sel of ['#pfb-up', '#pfb-name', '#pfb-open', '#pfb-cancel', '#pfb-close']) {
      if (!(await page.locator(sel).count())) throw new Error('dialog is missing ' + sel);
    }
    step('dialogOpens', { dir: openDir, roots, filters: filterOpts.length });

    // ---- 3) navigate by typing a directory: folders first, payload-file filter applies ----
    await page.locator('#pfb-dir').fill(fuzzDir);
    await page.locator('#pfb-dir').press('Enter');
    // the listing is fetched asynchronously: wait for the fixture file to appear (the dir box already
    // holds what we typed, so waiting on its value would pass before the load finished)
    await page.waitForFunction(() => Array.from(document.querySelectorAll('#pfb-list .pfb-item')).some((r) => r.dataset.name === 'fuzzlist.txt'), null, { timeout: 8000 });
    const dirAfterNavigate = await page.locator('#pfb-dir').inputValue();
    if (dirAfterNavigate !== fuzzDir) throw new Error('Look in after navigating: ' + dirAfterNavigate);
    const items = await page.locator('#pfb-list .pfb-item').evaluateAll((rs) => rs.map((r) => ({ name: r.dataset.name, dir: r.dataset.dir === '1' })));
    if (items[0].name !== 'fuzz' || !items[0].dir) throw new Error('directories should come first: ' + JSON.stringify(items));
    if (!items.some((i) => i.name === 'fuzzlist.txt' && !i.dir)) throw new Error('fuzzlist.txt not listed: ' + JSON.stringify(items));
    if (items.some((i) => i.name === 'data.bin')) throw new Error('a .bin file should be hidden under the Text files filter: ' + JSON.stringify(items));
    await page.locator('#pfb-filter').selectOption('all');
    await page.waitForFunction(() => Array.from(document.querySelectorAll('#pfb-list .pfb-item')).some((r) => r.dataset.name === 'data.bin'), null, { timeout: 5000 });
    await page.locator('#pfb-filter').selectOption('payload');
    await page.waitForFunction(() => !Array.from(document.querySelectorAll('#pfb-list .pfb-item')).some((r) => r.dataset.name === 'data.bin'), null, { timeout: 5000 });
    step('navigate', { items: items.map((i) => i.name), allFilesShowsBin: true });

    // ---- 4) double-click a folder to enter it, Up comes back ----
    await page.locator('#pfb-list .pfb-item[data-name="fuzz"]').dblclick();
    await page.waitForFunction(() => Array.from(document.querySelectorAll('#pfb-list .pfb-item')).some((r) => r.dataset.name === 'inner.txt'), null, { timeout: 8000 });
    const inSub = await page.locator('#pfb-dir').inputValue();
    if (inSub.replace(/[\\/]+$/, '') !== path.join(fuzzDir, 'fuzz').replace(/[\\/]+$/, '')) throw new Error('Look in inside the subfolder: ' + inSub);
    await page.locator('#pfb-up').click();
    await page.waitForFunction(() => Array.from(document.querySelectorAll('#pfb-list .pfb-item')).some((r) => r.dataset.name === 'fuzzlist.txt'), null, { timeout: 8000 });
    step('enterAndUp', { entered: 'fuzz', backTo: fuzzDir });

    // ---- 5) a bad name is refused inside the dialog, then the real file opens ----
    await page.locator('#pfb-name').fill('nope.txt');
    await page.locator('#pfb-open').click();
    await page.waitForFunction(() => /cannot read|no such|not exist/i.test(document.querySelector('#pfb-err')?.textContent || ''), null, { timeout: 8000 });
    if (!(await page.locator('#payload-file-browser .pfb-dialog').count())) throw new Error('the dialog closed on a bad name');
    const errText = tidy(await page.locator('#pfb-err').innerText());
    await page.locator('#pfb-list .pfb-item[data-name="fuzzlist.txt"]').click();
    if ((await page.locator('#pfb-name').inputValue()) !== 'fuzzlist.txt') throw new Error('clicking a row did not fill File name');
    await page.locator('#pfb-open').click();
    await page.waitForFunction(() => !document.querySelector('#payload-file-browser'), null, { timeout: 8000 });
    const wantPath = path.join(fuzzDir, 'fuzzlist.txt');
    await page.waitForFunction((p) => (document.querySelector('.pset-field[data-k="path"]')?.value || '') === p, wantPath, { timeout: 8000 });
    await page.waitForFunction(() => (document.querySelector('#it-payload-count')?.textContent || '').trim() === '3', null, { timeout: 8000 });
    const status1 = tidy(await page.locator('.pset-file-status').first().innerText());
    if (!/3 payload\(s\)/.test(status1)) throw new Error('status line after picking a file: ' + status1);
    const toastText = tidy(await page.locator('#toast').innerText());
    if (!/3 payloads/.test(toastText)) throw new Error('toast after picking a file: ' + toastText);
    step('openFile', { path: wantPath, count: '3', status: status1, badNameError: errText.slice(0, 70) });

    // ---- 6) reopening starts at the file's directory; Cancel changes nothing ----
    await page.locator('.pset-browse').first().click();
    await page.waitForSelector('#payload-file-browser .pfb-dialog', { timeout: 8000 });
    await page.waitForFunction(() => Array.from(document.querySelectorAll('#pfb-list .pfb-item')).some((r) => r.dataset.name === 'fuzzlist.txt'), null, { timeout: 8000 });
    const reopenedAt = await page.locator('#pfb-dir').inputValue();
    if (reopenedAt !== fuzzDir) throw new Error('reopening did not start at the file\'s directory: ' + reopenedAt);
    await page.locator('#pfb-cancel').click();
    await page.waitForFunction(() => !document.querySelector('#payload-file-browser'), null, { timeout: 5000 });
    if ((await page.locator('.pset-field[data-k="path"]').first().inputValue()) !== wantPath) throw new Error('Cancel changed the path');
    step('reopenAndCancel', { reopenedAt: fuzzDir });

    // ---- 7) the attack really sends the payloads from that file ----
    await page.locator('#it-start').click();
    await page.waitForFunction(() => document.querySelectorAll('#intruder-table tbody tr').length >= 4, null, { timeout: 25000 });
    await page.waitForFunction(() => !document.querySelector('#it-stop') || document.querySelector('#it-stop').disabled, null, { timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(400);
    const rows = await page.evaluate(() => Array.from(document.querySelectorAll('#intruder-table tbody tr')).map((tr) => tr.innerText.replace(/\s+/g, ' ').trim()));
    const flat = rows.join(' | ');
    for (const want of ['admin', 'root', 'test']) if (!flat.includes(want)) throw new Error(`payload ${want} was not sent: ${flat.slice(0, 200)}`);
    await closePopup(page);
    step('attackUsesFile', { rows: rows.length, sample: rows.find((r) => /admin/.test(r)).slice(0, 80) });
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79p67-runtime-file-browse.png') });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R79P67 SMOKE FAILED:', results.failure);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r79p67-failure.png') }); } catch (_) {}
  } finally {
    await browser.close(); origin.close();
    try { fs.rmSync(fuzzDir, { recursive: true, force: true }); } catch (_) {}
  }
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
