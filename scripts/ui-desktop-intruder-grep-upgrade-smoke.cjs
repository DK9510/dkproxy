// R58 smoke (new feature only) — Intruder grep upgrades (Burp parity):
//   Grep – match across response headers + body (case-insensitive by default), Grep – extract with
//   multiple rules, Grep – Payloads (flag reflected payloads, new results column), Case sensitive
//   toggle, Exclude response headers toggle; tab config round-trip of the new options.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __gre = require('./lib/grep-extract.cjs'); // R79 P30 Grep – Extract dialog
const __pane = require('./lib/intruder-pane.cjs'); // R79 P13 side panels
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.R58_ORIGIN_PORT || 19661);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(300); }
async function setTemplate(page, text) { const ta = page.locator('#it-grid textarea.msg-textarea').first(); await ta.waitFor({ timeout: 8000 }); await ta.fill(text); await page.waitForTimeout(200); }
async function closePopup(page) { const b = page.locator('#it-popup-close'); if (await b.count()) { await b.click(); await page.waitForTimeout(300); } }
async function rows(page) { return page.evaluate(() => Array.from(document.querySelectorAll('#intruder-table tbody tr')).map((tr) => tr.innerText.replace(/\s+/g, ' ').trim())); }
async function runAttack(page, expectRows) {
  await page.locator('#it-start').click();
  await page.waitForFunction((n) => document.querySelectorAll('#intruder-table tbody tr').length === n, expectRows, { timeout: 20000 });
  await page.waitForFunction(() => !document.querySelector('#it-stop') || document.querySelector('#it-stop').disabled, null, { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(400);
}
(async () => {
  const origin = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    const p = u.searchParams.get('p') || '';
    res.writeHead(200, { 'Content-Type': 'text/plain', 'X-Marker': 'hdr-needle' });
    res.end(`echo=${p} token=tok-${p.toLowerCase()} code=777`);
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  const page = await context.newPage();
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'r58-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(700);

    await nav(page, 'intruder');
    await page.waitForSelector('#it-host', { timeout: 10000 });
    await page.locator('#it-host').fill('127.0.0.1');
    await page.locator('#it-port').fill(String(ORIGIN_PORT));
    await page.locator('#it-scheme').selectOption('http');
    await setTemplate(page, `GET /g?p=~p~ HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\n\n`);
    await __pane.showPane(page, 'payloads');
    await page.waitForSelector('.pset-values', { timeout: 8000 });
    await page.locator('.pset-values').first().fill('alpha\nBeta');
    await page.waitForTimeout(300);

    // ================= 1. controls exist + defaults =================
    for (const id of ['#it-grep', '#it-grep-payloads', '#it-grep-case', '#it-grep-exclude-headers', '#it-extract-add', '#it-extract-list']) if (!(await page.locator(id).count())) throw new Error('missing grep control ' + id);
    // R79 P30 — Grep – Extract is Burp's item list + "Define extract grep item" dialog now; the old
    // one-regex-per-line textarea is gone.
    if (await page.locator('#it-extract').count()) throw new Error('#it-extract textarea should be gone (Grep – Extract items replaced it)');
    if (await page.locator('#it-grep-payloads').isChecked()) throw new Error('grep-payloads should default off');
    if (await page.locator('#it-grep-case').isChecked()) throw new Error('grep case-sensitive should default off (case-insensitive like Burp)');
    if (await page.locator('#it-grep-exclude-headers').isChecked()) throw new Error('exclude headers should default off');
    step('controls', { grepPayloads: true, extractItems: true, caseSensitiveDefault: false, excludeHeadersDefault: false });

    // ================= 2. Run 1: header+body case-insensitive match, multi extract, grep payloads =================
    await __pane.showPane(page, 'settings');
    await page.locator('#it-grep').fill('HDR-NEEDLE\ntoken=tok-[a-z]+');
    await __gre.addGrepExtractRegex(page, 'token=tok-[a-z]+');
    await __gre.addGrepExtractRegex(page, 'code=(\\d+)');
    await page.locator('#it-grep-payloads').check();
    await runAttack(page, 3);
    const thead1 = (await page.locator('#intruder-table thead').innerText()).replace(/\s+/g, ' ');
    for (const need of ['Grep match', 'Grep extract', 'Grep payloads']) if (!thead1.includes(need)) throw new Error('results header missing ' + need + ': ' + thead1);
    const r1 = await rows(page);
    if (r1.length !== 3) throw new Error('expected 3 rows (baseline + 2 payloads): ' + JSON.stringify(r1));
    const a = r1.find((x) => x.includes('alpha')) || '';
    const b = r1.find((x) => x.includes('Beta')) || '';
    for (const want of ['hdr-needle', 'token=tok-alpha', 'tok-alpha', '777']) if (!a.includes(want)) throw new Error('alpha row missing ' + want + ': ' + a);
    if (!b.includes('token=tok-beta') || !b.includes('777')) throw new Error('Beta row missing matches/extract: ' + b);
    // Grep payloads column has a reflected payload per row: alpha row ends with "alpha" in the payloads column; Beta row with "Beta"
    const cells = await page.evaluate(() => Array.from(document.querySelectorAll('#intruder-table tbody tr')).map((tr) => ({ payload: tr.children[1].innerText.trim(), match: tr.querySelector('.it-grep-match')?.innerText.trim() || '', extract: tr.querySelector('.it-grep-extract')?.innerText.trim() || '', reflected: tr.querySelector('.it-grep-payloads')?.innerText.trim() || '' })));
    const ca = cells.find((c) => c.payload.includes('alpha'));
    const cb = cells.find((c) => c.payload.includes('Beta'));
    if (!ca || ca.reflected !== 'alpha') throw new Error('alpha row Grep payloads wrong: ' + JSON.stringify(cells));
    if (!cb || cb.reflected !== 'Beta') throw new Error('Beta row Grep payloads wrong (case preserved): ' + JSON.stringify(cells));
    if (!ca.match.includes('hdr-needle') || !ca.match.includes('token=tok-alpha')) throw new Error('Grep match cell wrong: ' + JSON.stringify(ca));
    if (!ca.extract.includes('tok-alpha') || !ca.extract.includes('777')) throw new Error('Grep extract cell (multi rules) wrong: ' + JSON.stringify(ca));
    await page.screenshot({ path: path.join(SHOT_DIR, 'r58-intruder-grep-payloads.png') });
    step('grepMatchExtractPayloads', { header: thead1.slice(0, 140), alpha: { match: ca.match, extract: ca.extract, reflected: ca.reflected }, beta: { match: cb.match, extract: cb.extract, reflected: cb.reflected } });
    await closePopup(page);

    // ================= 3. Tab config round-trip of new options =================
    await page.locator('#it-tab-add').click();
    await page.waitForFunction(() => document.querySelectorAll('#it-tabs .it-tab').length === 2, null, { timeout: 6000 });
    await page.waitForTimeout(400);
    await page.locator('#it-tabs .it-tab').first().click();
    await page.waitForTimeout(500);
    if (!(await page.locator('#it-grep-payloads').isChecked())) throw new Error('grep-payloads not restored on tab switch');
    const exRestored = (await page.locator('#it-extract-list').innerText()).replace(/\s+/g, ' ').trim();
    if (!exRestored.includes('token=tok-[a-z]+') || !exRestored.includes('code=(\\d+)')) throw new Error('multi extract not restored on tab switch: ' + JSON.stringify(exRestored));
    step('tabRoundTrip', { grepPayloadsRestored: true, extractItems: exRestored.slice(0, 160) });

    // ================= 4. Run 2: case sensitive + exclude headers =================
    await page.locator('#it-grep-case').check();
    await page.locator('#it-grep-exclude-headers').check();
    await page.locator('#it-grep').fill('HDR-NEEDLE\nECHO=alpha');
    await runAttack(page, 3);
    const cells2 = await page.evaluate(() => Array.from(document.querySelectorAll('#intruder-table tbody tr')).map((tr) => ({ payload: tr.children[1].innerText.trim(), match: tr.querySelector('.it-grep-match')?.innerText.trim() || '', extract: tr.querySelector('.it-grep-extract')?.innerText.trim() || '', reflected: tr.querySelector('.it-grep-payloads')?.innerText.trim() || '' })));
    if (cells2.some((c) => c.match !== '—' && c.match !== '-')) throw new Error('case-sensitive + exclude-headers run should have no grep matches: ' + JSON.stringify(cells2));
    if (!cells2.some((c) => c.reflected === 'alpha') || !cells2.some((c) => c.reflected === 'Beta')) throw new Error('Grep payloads should still flag reflected payloads: ' + JSON.stringify(cells2));
    step('caseSensitiveAndExcludeHeaders', { matches: cells2.map((c) => c.match), reflected: cells2.map((c) => c.reflected) });
    await closePopup(page);

    // ================= 5. Run 3: exclude headers only → body match works with exact case; header-only needle not matched =================
    await page.locator('#it-grep-case').uncheck();
    await page.locator('#it-grep').fill('hdr-needle\necho=alpha');
    await page.locator('#it-grep-payloads').uncheck();
    await runAttack(page, 3);
    const cells3 = await page.evaluate(() => Array.from(document.querySelectorAll('#intruder-table tbody tr')).map((tr) => ({ payload: tr.children[1].innerText.trim(), match: tr.querySelector('.it-grep-match')?.innerText.trim() || '' })));
    const a3 = cells3.find((c) => c.payload.includes('alpha'));
    const b3 = cells3.find((c) => c.payload.includes('Beta'));
    if (a3.match !== 'echo=alpha') throw new Error('exclude headers should match body echo=alpha only (case-insens): ' + JSON.stringify(cells3));
    if (b3.match !== '—' && b3.match !== '-') throw new Error('Beta row should have no body match: ' + JSON.stringify(cells3));
    step('excludeHeadersBodyOnly', { alpha: a3.match, beta: b3.match, headerOnlyNeedleIgnored: true });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R58 SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r58-failure.png') }); } catch (_) {}
  } finally { await context.close(); await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'r58-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
