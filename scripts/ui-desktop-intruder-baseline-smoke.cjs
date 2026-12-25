// R79 P49 smoke — two Intruder behaviours proven against a real origin and the rendered table:
//   1. the first request of every attack is the BASELINE: the request template sent exactly as
//      written (payload markers included, no payload substituted → payload column shows "baseline");
//   2. a payload that is only whitespace (a single space) is a payload: kept in the list, counted,
//      substituted into the request and shown in the results table — both when typed in the payload
//      list and when added with the "Enter a new item" box.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __pane = require('./lib/intruder-pane.cjs');
const __dlg = require('./lib/app-dialog.cjs');
const http = require('http');
const net = require('net');
const fs = require('fs');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('OK ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(250); }
function freePort() {
  return new Promise((res, rej) => { const s = net.createServer(); s.on('error', rej); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
}
async function setTemplate(page, text) {
  const ta = page.locator('#it-grid textarea.msg-textarea').first();
  await ta.waitFor({ timeout: 8000 });
  await ta.fill(text);
  await page.waitForTimeout(220);
}
async function rows(page) {
  return page.evaluate(() => Array.from(document.querySelectorAll('#intruder-table tbody tr')).map((tr) => Array.from(tr.querySelectorAll('td')).map((td) => td.textContent)));
}
async function waitRowCount(page, n) {
  await page.waitForFunction((k) => document.querySelectorAll('#intruder-table tbody tr').length === k, n, { timeout: 25000 });
  await page.waitForFunction(() => !document.querySelector('#it-stop') || document.querySelector('#it-stop').disabled, null, { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(350);
}
async function closePopup(page) {
  const b = page.locator('#it-popup-close');
  if (await b.count()) { await b.click({ force: true }).catch(() => {}); await page.waitForTimeout(300); }
}
(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const port = await freePort();
  const seen = [];   // { host, url } per request the origin received, in order
  const origin = http.createServer((req, res) => {
    seen.push({ host: req.headers.host || '', url: req.url });
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ok ' + req.url);
  });
  await new Promise((r) => origin.listen(port, '127.0.0.1', r));

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  await __dlg.install(page);
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'intruder-baseline-' + Date.now();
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
    await page.locator('#it-scheme').selectOption('http');
    await page.locator('#it-host').fill('127.0.0.1');
    await page.locator('#it-port').fill(String(port));
    await __pane.showPane(page, 'payloads');
    await page.locator('.pset-values').first().fill('a\nb');
    await __pane.showPane(page, 'settings');
    await page.locator('#it-concurrency').fill('1');
    await setTemplate(page, `GET /base/~x~ HTTP/1.1\nHost: vhost.test\n\n`);

    // 1. the request count includes the baseline request
    const estCount = await page.evaluate(() => document.querySelector('#it-request-count')?.textContent || '');
    if (estCount.trim() !== '3') throw new Error('request count should be 3 (2 payloads + baseline), got ' + estCount);

    // 2. run: baseline + 2 payloads = 3 rows, the baseline carries the template verbatim
    await page.locator('#it-start').click();
    await waitRowCount(page, 3);
    const r1 = await rows(page);
    if (!r1[0].some((c) => c.trim() === 'baseline')) throw new Error('row 0 should be labelled baseline: ' + JSON.stringify(r1[0]));
    if (!r1[1].some((c) => c.trim() === 'a') || !r1[2].some((c) => c.trim() === 'b')) throw new Error('payload rows wrong: ' + JSON.stringify(r1.slice(1)));
    if (seen.length !== 3) throw new Error('origin should have 3 requests, saw ' + JSON.stringify(seen));
    if (seen[0].url !== '/base/~x~' || seen[0].host !== 'vhost.test') throw new Error('the baseline must be the template exactly as written (markers included), origin saw ' + JSON.stringify(seen[0]));
    if (seen[1].url !== '/base/a' || seen[2].url !== '/base/b') throw new Error('payload requests wrong: ' + JSON.stringify(seen.slice(1)));
    step('baselineIsFirstRequest', { rows: 3, baselineUrl: seen[0].url, estimate: estCount.trim() });

    // 3. a space payload added with the attack window's "Enter a new item" box is kept
    //    (open the popup's Payloads panel — settings was the last pane shown)
    await page.locator('#it-win-rail .it-rail-btn[data-itrail="payloads"]').click();
    await page.waitForFunction(() => { const p = document.querySelector('#it-win-right .it-pane[data-itpane="payloads"]'); return !!p && !p.hidden; }, null, { timeout: 6000 });
    await page.waitForTimeout(250);
    const before = await page.evaluate(() => (document.querySelector('#itw-values')?.value || ''));
    await page.locator('#itw-add-item').fill(' ');
    await page.locator('#itw-add-btn').click();
    await page.waitForTimeout(400);
    const after = await page.evaluate(() => (document.querySelector('#itw-values')?.value || ''));
    if (after !== before + '\n ') throw new Error('the Add box must keep a space as a payload: before=' + JSON.stringify(before) + ' after=' + JSON.stringify(after));
    const pc = (await page.evaluate(() => document.querySelector('#itw-payload-count')?.textContent || '')).trim();
    if (pc !== '3') throw new Error('payload count should be 3 (a, b, space) after adding the space, got ' + pc);
    step('spacePayloadFromAddBox', { valuesAfter: after, payloadCount: pc });

    // 4. the space payload in the list is counted, sent and shown
    await closePopup(page);
    await __pane.showPane(page, 'payloads');
    await page.locator('.pset-values').first().fill(' \na\nb');
    await __pane.showPane(page, 'settings');
    await setTemplate(page, `GET /sp/~x~/end HTTP/1.1\nHost: vhost.test\n\n`);
    const est4 = (await page.evaluate(() => document.querySelector('#it-request-count')?.textContent || '')).trim();
    if (est4 !== '4') throw new Error('request count should be 4 (baseline + space + a + b), got ' + est4);
    const beforeRun = seen.length;
    await page.locator('#it-start').click();
    await waitRowCount(page, 4);
    const r2 = await rows(page);
    if (!r2[0].some((c) => c.trim() === 'baseline')) throw new Error('row 0 should be the baseline: ' + JSON.stringify(r2[0]));
    if (!r2[1].some((c) => c === ' ')) throw new Error('row 1 should carry the single-space payload: ' + JSON.stringify(r2[1]));
    if (!r2[2].some((c) => c.trim() === 'a') || !r2[3].some((c) => c.trim() === 'b')) throw new Error('payload rows wrong: ' + JSON.stringify(r2));
    const run4 = seen.slice(beforeRun);
    if (run4.length !== 4) throw new Error('expected 4 requests for the space run, saw ' + JSON.stringify(run4));
    if (run4[1].url !== '/sp/%20/end' && run4[1].url !== '/sp/ /end') throw new Error('the space payload should be substituted into the path, origin saw ' + JSON.stringify(run4[1]));
    if (run4[2].url !== '/sp/a/end' || run4[3].url !== '/sp/b/end') throw new Error('payload paths wrong: ' + JSON.stringify(run4.slice(2)));
    step('spacePayloadSent', { payloads: [' ', 'a', 'b'], originUrls: run4.map((x) => x.url), requestCount: est4 });

    results.ok = results.errors.length === 0;
  } catch (e) {
    results.ok = false; results.error = String(e && e.stack || e); console.error('INTRUDER BASELINE SMOKE FAILED: ' + e);
  } finally {
    try { await page.screenshot({ path: SHOT_DIR + '/r79p49-intruder-baseline.png', fullPage: false }); } catch (_) {}
    try { origin.close(); } catch (_) {}
    await browser.close();
    console.log('RESULT_JSON ' + JSON.stringify(results));
    process.exit(results.ok ? 0 : 1);
  }
})();
