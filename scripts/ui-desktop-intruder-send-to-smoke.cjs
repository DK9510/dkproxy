// Intruder results Send-to smoke (clone R14): per-result actions in the Attack results table.
// With "Record results as flows" enabled, each result gets a flow id and a Send-to column
// (Repeater / Intruder / Comparer) that routes the actual request/response to the other tool.
// Without recorded flows the column shows a hint instead of dead buttons.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const net = require('net');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(300); }
async function closeResultsPopup(page) {
  const btn = page.locator('#it-popup-close');
  if (await btn.count()) { await btn.click(); await page.waitForTimeout(220); }
}
async function openResultsPopup(page) {
  if (await page.locator('#it-result-popup').count()) return;
  await page.locator('#it-open-results').click();
  await page.waitForSelector('#it-result-popup', { timeout: 8000 });
}
function freePort() { return new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); }); }
async function setTemplate(page, text) {
  const ta = page.locator('#it-grid textarea.msg-textarea').first();
  await ta.waitFor({ timeout: 8000 });
  await ta.fill(text);
  await page.waitForTimeout(200);
}
(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const originPort = await freePort();
  const origin = http.createServer((req, res) => {
    let b = ''; req.on('data', (d) => b += d);
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ result: 'it-send', path: req.url, method: req.method, body: b }));
    });
  });
  await new Promise((r) => origin.listen(originPort, '127.0.0.1', r));
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'intruder-sendto-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(650);

    await nav(page, 'intruder');
    await page.waitForSelector('#it-host', { timeout: 10000 });
    await page.locator('#it-host').fill('127.0.0.1');
    await page.locator('#it-port').fill(String(originPort));
    await page.locator('#it-scheme').selectOption('http');
    await setTemplate(page, 'GET /it-send/§x§ HTTP/1.1\nHost: 127.0.0.1\nAccept: application/json\n\n');
    await page.locator('.pset-values').first().fill('one\ntwo');
    await page.locator('#it-concurrency').fill('1');
    if (!(await page.locator('#it-record').isChecked())) await page.locator('#it-record').check(); // R42: on by default

    // ---- run with recorded flows: Send-to column with three actions per result ----
    await page.locator('#it-start').click();
    await page.waitForFunction(() => document.querySelectorAll('#intruder-table tbody tr').length === 2, null, { timeout: 15000 });
    await page.waitForTimeout(350);
    const headers = (await page.locator('#intruder-table thead').innerText()).replace(/\s+/g, ' ');
    if (!headers.includes('Send to')) throw new Error('Intruder results header missing Send to column: ' + headers);
    if (await page.locator('#intruder-table .it-row-send').count() !== 6) throw new Error('expected 3 send buttons per result (2 rows → 6), got ' + await page.locator('#intruder-table .it-row-send').count());
    const tableText = (await page.locator('#intruder-table tbody').innerText()).replace(/\s+/g, ' ');
    if (!headers.includes('Response time') || !headers.includes('Content length') || /Body preview/i.test(headers)) throw new Error('Intruder results header wrong: ' + headers);
    if (!(await page.locator('#it-result-popup #intruder-table').count())) throw new Error('attack results should be in the popup');
    step('rowButtons', { headers: headers.slice(0, 120), buttons: 6, rows: 2, popup: true });
    // ---- R42: selected result shows Request | Response side by side (recorded flows, Repeater viewer) ----
    await page.waitForSelector('#it-result-detail .msg-pane', { timeout: 8000 });
    if (await page.locator('#it-result-detail .msg-pane').count() !== 2) throw new Error('selected result should render Request + Response panes');
    await page.waitForFunction(() => (document.querySelector('#it-result-detail')?.innerText || '').includes('GET /it-send/one'), null, { timeout: 8000 });
    const rd1 = (await page.locator('#it-result-detail').innerText()).replace(/\s+/g, ' ');
    if (!/Result #1/.test(rd1) || !/Request/.test(rd1) || !/Response/.test(rd1) || !/result.*it-send/.test(rd1)) throw new Error('result viewer content wrong: ' + rd1.slice(0, 180));
    await page.locator('#intruder-table tbody tr').nth(1).click();
    await page.waitForFunction(() => { const t = document.querySelector('#it-result-detail')?.innerText || ''; return (t.includes('GET /it-send/two') || t.includes('/it-send/two')) && /Result #2/.test(t); }, null, { timeout: 8000 });
    if (await page.locator('#intruder-table tbody tr.selected').count() !== 1) throw new Error('clicked result row should be highlighted');
    if ((await page.locator('#intruder-table tbody tr.selected').innerText()).indexOf('two') < 0) throw new Error('selected row should be result #2');
    step('resultViewer', { panes: 2, selected: 2, rowHighlight: true });

    // ---- row 1 → Comparer (whole response of the actual attack request) ----
    await page.locator('#intruder-table tbody tr').nth(0).locator('.it-row-send[data-dest="comparer"]').click();
    await page.waitForSelector('#cmp-shelf', { timeout: 10000 });
    await page.waitForFunction(() => document.querySelectorAll('#cmp-items .cmp-item').length === 1, null, { timeout: 8000 });
    let itemsText = (await page.locator('#cmp-items .cmp-item').allInnerTexts()).map((s) => s.replace(/\s+/g, ' '));
    if (!/GET \/it-send\/one · whole response/.test(itemsText[0])) throw new Error('Intruder row → Comparer item wrong: ' + JSON.stringify(itemsText));
    await page.locator('#cmp-items .cmp-item .cmp-item-use-a').first().click();
    await page.waitForFunction(() => /it-send\/one/.test(document.querySelector('#cmp-left')?.value || '') && /"result"\s*:\s*"it-send"/.test(document.querySelector('#cmp-left')?.value || ''), null, { timeout: 5000 });
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(SHOT_DIR, '93-intruder-send-to-comparer.png') });
    step('rowToComparer', { item: itemsText[0].slice(0, 80), aHasActualResponse: true });

    // ---- row 2 → Repeater (actual request of result #2) ----
    await nav(page, 'intruder');
    await openResultsPopup(page);
    await page.waitForSelector('#intruder-table tbody tr', { timeout: 10000 });
    await page.locator('#intruder-table tbody tr').nth(1).locator('.it-row-send[data-dest="repeater"]').click();
    await page.waitForSelector('#rp-grid', { timeout: 10000 });
    await page.waitForFunction(() => document.querySelectorAll('.rtab').length === 2, null, { timeout: 6000 });
    const rpReq = await page.locator('#rp-grid textarea.msg-textarea').first().inputValue();
    if (!rpReq.includes('GET /it-send/two')) throw new Error('Intruder row → Repeater request wrong: ' + rpReq.slice(0, 160));
    step('rowToRepeater', { tabs: 2, request: rpReq.replace(/\r?\n/g, ' | ').slice(0, 90) });

    // ---- row 1 → Intruder (new attack tab holding the actual request) ----
    await nav(page, 'intruder');
    await openResultsPopup(page);
    await page.waitForSelector('#intruder-table tbody tr', { timeout: 10000 });
    await page.locator('#intruder-table tbody tr').nth(0).locator('.it-row-send[data-dest="intruder"]').click();
    await page.waitForSelector('#it-tabs', { timeout: 10000 });
    await page.waitForFunction(() => document.querySelectorAll('#it-tabs .it-tab').length === 2, null, { timeout: 6000 });
    const tab2 = (await page.locator('#it-tabs .it-tab.active .it-tab-title').innerText()).trim();
    if (tab2 !== 'Attack 2') throw new Error('Intruder row → Intruder should open Attack 2, got ' + tab2);
    const itReq = await page.locator('#it-grid textarea.msg-textarea').first().inputValue();
    if (!itReq.includes('GET /it-send/one')) throw new Error('Intruder row → Intruder request wrong: ' + itReq.slice(0, 160));
    step('rowToIntruder', { tab: tab2, request: itReq.replace(/\r?\n/g, ' | ').slice(0, 90) });

    // ---- second run WITHOUT recorded flows: no dead buttons, a clear hint instead ----
    await nav(page, 'intruder');
    await page.waitForSelector('#it-tabs .it-tab', { timeout: 10000 });
    await page.locator('#it-tabs .it-tab').first().click();
    await page.waitForTimeout(350);
    await page.waitForSelector('#it-record', { timeout: 10000 });
    await page.locator('#it-record').uncheck();
    await page.locator('.pset-values').first().fill('three');
    await page.locator('#it-start').click();
    await page.waitForFunction(() => document.querySelectorAll('#intruder-table tbody tr').length === 1, null, { timeout: 15000 });
    await page.waitForTimeout(350);
    if (await page.locator('#intruder-table .it-row-send').count() !== 0) throw new Error('results without recorded flows must not show send buttons');
    const headText = (await page.locator('#it-results-head').innerText()).replace(/\s+/g, ' ');
    if (!/Record results as flows/.test(headText)) throw new Error('missing Record results as flows hint: ' + headText);
    const t2 = (await page.locator('#intruder-table tbody').innerText()).replace(/\s+/g, ' ');
    if (!t2.includes('three')) throw new Error('second run result row wrong: ' + t2.slice(0, 160));
    const noFlow = (await page.locator('#it-result-detail').innerText()).replace(/\s+/g, ' ');
    if (!/no stored request\/response/.test(noFlow) || !/Record results as flows/.test(noFlow)) throw new Error('no-flow result viewer placeholder missing: ' + noFlow.slice(0, 160));
    step('noFlowHint', { sendButtons: 0, hint: headText.slice(0, 140) });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('INTRUDER SEND-TO SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '94-intruder-send-to-failure.png') }); } catch (_) {}
  } finally { await browser.close(); try { origin.close(); } catch (_) {} }
  fs.writeFileSync(path.join(SHOT_DIR, 'intruder-send-to-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
