// Intruder attack tabs smoke: two independent attack tabs with separate request templates,
// payload sets and results; switching restores config/results; rename via double-click; add
// (blank defaults), close with confirm, last-tab guard; origin hit isolation.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __dlg = require('./lib/app-dialog.cjs'); // R79 P10 in-app dialogs
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.ORIGIN_PORT || 19328);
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
  await page.waitForTimeout(180);
}
async function renameActiveTab(page, name) {
  await __dlg.plan(page, { accept: true, value: name });
  await page.locator('#it-tabs .it-tab.active').dblclick();
  await page.waitForFunction((n) => (document.querySelector('#it-tabs .it-tab.active .it-tab-title')?.textContent || '') === n, name, { timeout: 6000 });
  await page.waitForTimeout(200);
}
const tabTitles = async (page) => page.locator('#it-tabs .it-tab-title').allInnerTexts();
async function switchTab(page, title) {
  await page.locator('#it-tabs .it-tab').filter({ hasText: title }).first().click();
  await page.waitForFunction((t) => (document.querySelector('#it-tabs .it-tab.active .it-tab-title')?.textContent || '') === t, title, { timeout: 6000 });
  await page.waitForTimeout(350);
}
(async () => {
  const hits = [];
  const origin = http.createServer((req, res) => {
    hits.push(req.url);
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    if (req.url.startsWith('/attack/')) res.end('hit ' + decodeURIComponent(req.url.slice('/attack/'.length)));
    else res.end('second ' + decodeURIComponent(req.url.slice('/second/'.length)));
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  await __dlg.install(page);
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'intruder-tabs-' + Date.now();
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
    await page.waitForSelector('#it-tabs', { timeout: 10000 });
    if (JSON.stringify(await tabTitles(page)) !== JSON.stringify(['Attack 1'])) throw new Error('initial attack tab missing: ' + JSON.stringify(await tabTitles(page)));
    if (await page.locator('#it-tab-add').count() !== 1) throw new Error('new attack tab button missing');

    // ---- Tab 1: /attack/~x~ with a,b ----
    await page.locator('#it-host').fill('127.0.0.1');
    await page.locator('#it-port').fill(String(ORIGIN_PORT));
    await page.locator('#it-scheme').selectOption('http');
    await setTemplate(page, `GET /attack/~x~ HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\n\n`);
    await page.locator('.pset-values').first().fill('a\nb');
    await page.locator('#it-start').click();
    await page.waitForFunction(() => document.querySelectorAll('#intruder-table tbody tr').length === 3, null, { timeout: 15000 });
    const t1 = (await page.locator('#intruder-table tbody').innerText()).replace(/\s+/g, ' ');
    const th1 = (await page.locator('#intruder-table thead').innerText()).replace(/\s+/g, ' ');
    for (const need of ['Status code', 'Time of day', 'Response received', 'Response completed', 'Error', 'Timeout', 'Length', 'Comment']) { if (!th1.includes(need)) throw new Error('results table columns wrong (missing ' + need + '): ' + th1); }
if (/Body preview/i.test(th1)) throw new Error('results table columns wrong: ' + th1);
    await page.locator('#intruder-table tbody tr').nth(1).click(); // R79 P49: row 0 is the baseline request
    await page.waitForSelector('#it-result-detail .msg-pane', { timeout: 8000 });
    await page.waitForFunction(() => { const t = document.querySelector('#it-result-detail')?.innerText || ''; return t.includes('GET /attack/a') && t.includes('hit a'); }, null, { timeout: 8000 });
    if (hits.length !== 3 || !hits.every((h) => h.startsWith('/attack/'))) throw new Error('tab1 origin hits wrong: ' + JSON.stringify(hits));
    if (!(await page.locator('#it-result-popup').count())) throw new Error('run should open the results popup');
    await closeResultsPopup(page);
    await renameActiveTab(page, 'First attack');
    step('tab1Run', { hits: hits.slice(), titles: await tabTitles(page), rows: 3 });

    // ---- Tab 2: new tab (blank defaults), /second/~x~ with x,y,z ----
    await page.locator('#it-tab-add').click();
    await page.waitForFunction(() => document.querySelectorAll('#it-tabs .it-tab').length === 2, null, { timeout: 6000 });
    await page.waitForFunction(() => (document.querySelector('#it-tabs .it-tab.active .it-tab-title')?.textContent || '') === 'Attack 2', null, { timeout: 6000 });
    await page.waitForTimeout(300);
    if ((await page.locator('#it-host').inputValue()) !== 'example.com') throw new Error('new attack tab did not get blank default host: ' + await page.locator('#it-host').inputValue());
    if (!(await page.locator('#it-grid textarea.msg-textarea').first().inputValue()).includes('~position~')) throw new Error('new attack tab did not get default template');
    if (await page.locator('#intruder-table tbody tr').count()) throw new Error('new attack tab should not inherit previous results');
    await page.locator('#it-host').fill('127.0.0.1');
    await page.locator('#it-port').fill(String(ORIGIN_PORT));
    await page.locator('#it-scheme').selectOption('http');
    await setTemplate(page, `GET /second/~x~ HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\n\n`);
    await page.locator('.pset-values').first().fill('x\ny\nz');
    await page.locator('#it-start').click();
    await page.waitForFunction(() => document.querySelectorAll('#intruder-table tbody tr').length === 4, null, { timeout: 15000 });
    const t2 = (await page.locator('#intruder-table tbody').innerText()).replace(/\s+/g, ' ');
    await page.locator('#intruder-table tbody tr').nth(1).click(); // R79 P49: row 0 is the baseline request
    await page.waitForSelector('#it-result-detail .msg-pane', { timeout: 8000 });
    await page.waitForFunction(() => { const t = document.querySelector('#it-result-detail')?.innerText || ''; return t.includes('GET /second/x') && t.includes('second x'); }, null, { timeout: 8000 });
    if (hits.length !== 7 || hits.filter((h) => h.startsWith('/second/')).length !== 4) throw new Error('tab2 origin hits wrong: ' + JSON.stringify(hits));
    await closeResultsPopup(page);
    await renameActiveTab(page, 'Second attack');
    step('tab2Run', { titles: await tabTitles(page), rows: 4, hits: hits.slice() });

    // ---- switch back to tab 1: config + results restored ----
    await switchTab(page, 'First attack');
    await openResultsPopup(page);
    const h1 = await page.locator('#it-host').inputValue();
    const r1 = await page.locator('#it-grid textarea.msg-textarea').first().inputValue();
    const p1 = await page.locator('.pset-values').first().inputValue();
    const rows1 = (await page.locator('#intruder-table tbody').innerText()).replace(/\s+/g, ' ');
    const st1 = (await page.locator('#it-status').innerText()).replace(/\s+/g, ' ');
    if (h1 !== '127.0.0.1' || !r1.includes('/attack/~x~') || p1 !== 'a\nb') throw new Error('tab1 config not restored: ' + JSON.stringify({ h1, r1: r1.slice(0, 80), p1 }));
    await page.locator('#intruder-table tbody tr').nth(1).click(); // R79 P49: row 0 is the baseline request
    await page.waitForSelector('#it-result-detail .msg-pane', { timeout: 8000 });
    await page.waitForFunction(() => { const t = document.querySelector('#it-result-detail')?.innerText || ''; return t.includes('GET /attack/a') && t.includes('hit a') && !t.includes('second'); }, null, { timeout: 8000 });
    if (await page.locator('#intruder-table tbody tr').count() !== 3) throw new Error('tab1 restored rows count wrong');
    if (!st1.includes('request(s)') && !st1.includes('sniper')) throw new Error('tab1 status not restored: ' + st1);
    step('switchBackToFirst', { host: h1, requestLine: r1.split('\n')[0], payloads: p1.split('\n'), status: st1, rows: 3 });
    await closeResultsPopup(page);

    // ---- switch to tab 2: config + results restored ----
    await switchTab(page, 'Second attack');
    await openResultsPopup(page);
    const r2 = await page.locator('#it-grid textarea.msg-textarea').first().inputValue();
    const p2 = await page.locator('.pset-values').first().inputValue();
    const rows2 = (await page.locator('#intruder-table tbody').innerText()).replace(/\s+/g, ' ');
    if (!r2.includes('/second/~x~') || p2 !== 'x\ny\nz') throw new Error('tab2 config not restored: ' + JSON.stringify({ r2: r2.slice(0, 80), p2 }));
    await page.locator('#intruder-table tbody tr').nth(1).click(); // R79 P49: row 0 is the baseline request
    await page.waitForSelector('#it-result-detail .msg-pane', { timeout: 8000 });
    await page.waitForFunction(() => { const t = document.querySelector('#it-result-detail')?.innerText || ''; return t.includes('GET /second/x') && t.includes('second x'); }, null, { timeout: 8000 });
    if (await page.locator('#intruder-table tbody tr').count() !== 4) throw new Error('tab2 restored rows count wrong');
    await closeResultsPopup(page);
    await switchTab(page, 'First attack');
    await openResultsPopup(page);
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(SHOT_DIR, '49-intruder-attack-tabs.png') });
    await page.waitForFunction(() => document.querySelectorAll('#intruder-table tbody tr').length === 3, null, { timeout: 6000 });
    await closeResultsPopup(page);
    step('switchBackToSecond', { titles: await tabTitles(page), tab2Rows: 3, activeNow: 'First attack' });

    // ---- close non-active tab 2 (confirm), then last-tab guard ----
    await __dlg.plan(page, { accept: true });
    await page.locator('#it-tabs .it-tab').filter({ hasText: 'Second attack' }).locator('.it-tab-close').click();
    await page.waitForFunction(() => document.querySelectorAll('#it-tabs .it-tab').length === 1, null, { timeout: 6000 });
    if (JSON.stringify(await tabTitles(page)) !== JSON.stringify(['First attack'])) throw new Error('closing tab2 left wrong tabs: ' + JSON.stringify(await tabTitles(page)));
    if (!(await page.locator('#it-grid textarea.msg-textarea').first().inputValue()).includes('/attack/~x~')) throw new Error('closing tab2 disturbed active tab1');
    await page.locator('#it-tabs .it-tab.active .it-tab-close').click();
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('At least one attack tab is required'), null, { timeout: 5000 });
    if (await page.locator('#it-tabs .it-tab').count() !== 1) throw new Error('last attack tab should not be closable');
    step('closeAndGuard', { titles: await tabTitles(page), guard: 'At least one attack tab is required' });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('INTRUDER TABS SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '72-intruder-tabs-failure.png') }); } catch (_) {}
  } finally { await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'intruder-tabs-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
