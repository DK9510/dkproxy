// Intruder auto-pause / manual pause-resume / stop smoke.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __pane = require('./lib/intruder-pane.cjs'); // R79 P13 side panels
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.ORIGIN_PORT || 19316);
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
(async () => {
  const seen = [];
  const origin = http.createServer((req, res) => {
    const u = new URL(req.url, `http://127.0.0.1:${ORIGIN_PORT}`);
    const x = u.searchParams.get('x') || '';
    seen.push(x);
    const send = (status, body) => { res.writeHead(status, { 'Content-Type': 'text/plain' }); res.end(body); };
    if (x === 'hit') { send(200, 'prefix PAUSE_HERE suffix'); return; }
    if (x.startsWith('err')) { send(500, 'server error'); return; }
    if (x.startsWith('slow')) { setTimeout(() => { try { send(200, 'ok ' + x); } catch (_) {} }, 220); return; }
    send(200, 'ok ' + x);
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'it-pause-' + Date.now();
  const setList = async (vals) => { await __pane.showPane(page, 'payloads'); await page.locator('.pset-values').first().fill(vals.join('\n')); };
  const waitPaused = async (substr = '') => {
    await page.waitForSelector('#it-pause-banner:not([hidden])', { timeout: 12000 });
    await page.waitForFunction(() => (document.querySelector('#it-pause')?.textContent || '') === 'Resume' && (document.querySelector('#it-status')?.textContent || '').includes('Paused'), null, { timeout: 6000 });
    if (substr) { const txt = await page.locator('#it-status').innerText(); if (!txt.includes(substr)) throw new Error('pause status missing ' + substr + ': ' + txt); }
  };
  const waitFinished = async (timeout = 15000) => {
    await page.waitForFunction(() => { const b = document.querySelector('#it-start'); return b && !b.disabled && b.textContent.includes('Start attack'); }, null, { timeout });
    await page.waitForTimeout(300);
  };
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
    const ta = page.locator('#it-grid textarea.msg-textarea').first();
    await ta.waitFor({ timeout: 8000 });
    await ta.fill(`GET /search?x=~x~ HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\n\n`);
    await __pane.showPane(page, 'settings');
    await page.locator('#it-concurrency').fill('1');
    await page.locator('#it-grep').fill('PAUSE_HERE');

    // ---- 1) auto-pause on grep match, inspect, resume to completion ----
    await setList(['a', 'hit', 'b', 'c', 'd']);
    await __pane.showPane(page, 'settings');
    await page.locator('#it-auto-match').check();
    await page.locator('#it-auto-error').uncheck();
    const before1 = seen.length;
    await page.locator('#it-start').click();
    await waitPaused('grep match');
    const pausedTxt = (await page.locator('#it-pause-banner').innerText()).replace(/\s+/g, ' ');
    const pausedAt = seen.length - before1;
    if (pausedAt !== 3 || seen[seen.length - 1] !== 'hit') throw new Error('expected pause after [~x~,a,hit], got ' + JSON.stringify(seen.slice(before1)));
    await page.waitForTimeout(650);
    if (seen.length - before1 !== 3) throw new Error('requests continued while auto-paused: ' + JSON.stringify(seen.slice(before1)));
    if (await page.locator('#it-start').isDisabled()) { /* start stays disabled while paused */ } else throw new Error('Start should remain disabled while paused');
    await page.screenshot({ path: path.join(SHOT_DIR, '37-intruder-autopause.png') });
    step('autoPauseOnMatch', { reasonShown: pausedTxt.slice(0, 110), requestsWhilePaused: seen.length - before1, sequence: seen.slice(before1) });
    await page.locator('#it-pause').click();
    await waitFinished();
    await page.waitForFunction(() => document.querySelectorAll('#intruder-table tbody tr').length === 6, null, { timeout: 8000 });
    const status1 = (await page.locator('#it-status').innerText()).trim();
    if (!status1.includes('paused during run')) throw new Error('resumed run status wrong: ' + status1);
    if (seen.length - before1 !== 6) throw new Error('expected 6 requests (baseline + 5 payloads) after resume, got ' + JSON.stringify(seen.slice(before1)));
    const table1 = (await page.locator('#intruder-table tbody').innerText()).replace(/\s+/g, ' ');
    if (!table1.includes('PAUSE_HERE')) throw new Error('grep match not shown in results: ' + table1.slice(0, 220));
if (!(await page.locator('#it-result-popup').count())) throw new Error('attack results should open in the popup after the run finishes');
    step('resumeToCompletion', { status: status1, rows: 6, grepShown: true });
await closeResultsPopup(page);

    // ---- 2) auto-pause on HTTP 500, review partial results, stop ----
    await setList(['ok1', 'err1', 'ok2', 'ok3', 'ok4']);
    await __pane.showPane(page, 'settings');
    await page.locator('#it-auto-match').uncheck();
    await page.locator('#it-auto-error').check();
    const before2 = seen.length;
    await page.locator('#it-start').click();
    await waitPaused('HTTP 500');
    if (seen.length - before2 !== 3 || seen[seen.length - 1] !== 'err1') throw new Error('error auto-pause sequence wrong: ' + JSON.stringify(seen.slice(before2)));
    await page.locator('#it-stop').click();
    await waitFinished();
    await page.waitForFunction(() => document.querySelectorAll('#intruder-table tbody tr').length === 3, null, { timeout: 8000 });
    const status2 = (await page.locator('#it-status').innerText()).trim();
    if (!status2.includes('stopped') || !status2.includes('3/6')) throw new Error('stopped status wrong: ' + status2);
    const table2 = (await page.locator('#intruder-table tbody').innerText()).replace(/\s+/g, ' ');
    if (!table2.includes('err1') || table2.includes('ok2')) throw new Error('stopped results wrong: ' + table2.slice(0, 220));
    await page.waitForTimeout(500);
    if (seen.length - before2 !== 3) throw new Error('requests sent after stop: ' + JSON.stringify(seen.slice(before2)));
    step('autoPauseOnErrorStop', { status: status2, rows: 3, requests: seen.slice(before2), noFurtherRequests: true });
await closeResultsPopup(page);

    // ---- 3) manual pause while slow requests run, then resume ----
    await setList(['slow1', 'slow2', 'slow3', 'slow4']);
    await __pane.showPane(page, 'settings');
    await page.locator('#it-auto-error').uncheck();
    await __pane.showPane(page, 'settings');
    await page.locator('#it-auto-match').uncheck();
    const before3 = seen.length;
    await page.locator('#it-start').click();
    const waitFirst = async () => { for (let i = 0; i < 100; i++) { if (seen.length - before3 >= 1) return; await page.waitForTimeout(30); } throw new Error('no slow request observed'); };
    await waitFirst();
    await page.locator('#it-pause').click();
    await waitPaused('Paused by user');
    await page.waitForTimeout(320);
    const pausedCount = seen.length - before3;
    await page.waitForTimeout(620);
    if (seen.length - before3 !== pausedCount) throw new Error('requests continued while manually paused: ' + pausedCount + ' -> ' + (seen.length - before3));
    if (pausedCount > 3) throw new Error('too many requests before manual pause took effect: ' + pausedCount);
    await page.locator('#it-pause').click();
    await page.waitForFunction(() => (document.querySelector('#it-status')?.textContent || '').includes('Running attack'), null, { timeout: 4000 }).catch(() => {});
    await waitFinished(18000);
    await page.waitForFunction(() => document.querySelectorAll('#intruder-table tbody tr').length === 5, null, { timeout: 8000 });
    const status3 = (await page.locator('#it-status').innerText()).trim();
    if (!status3.includes('paused during run')) throw new Error('manual pause/resume status wrong: ' + status3);
    if (seen.length - before3 !== 5) throw new Error('expected 5 requests total (baseline + 4 slow), got ' + (seen.length - before3));
    step('manualPauseResume', { pausedCount, finalRequests: seen.length - before3, status: status3 });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('INTRUDER PAUSE SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '84-intruder-pause-failure.png') }); } catch (_) {}
  } finally { await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'intruder-pause-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
