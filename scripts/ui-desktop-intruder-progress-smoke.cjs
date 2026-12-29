// R79 P20 — Intruder attack progress (percentage) + the Max requests field (R79 P68: 0 = unlimited default).
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __pane = require('./lib/intruder-pane.cjs');
const http = require('http');
const fs = require('fs');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.ORIGIN_PORT || 19317);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(200); }
async function closeResultsPopup(page) {
  const btn = page.locator('#it-popup-close');
  if (await btn.count()) { await btn.click(); await page.waitForTimeout(220); }
}
(async () => {
  let hits = 0;
  const origin = http.createServer((req, res) => {
    hits++;
    const u = new URL(req.url, `http://127.0.0.1:${ORIGIN_PORT}`);
    const x = u.searchParams.get('x') || '';
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ok ' + x);
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'it-progress-' + Date.now();
  const setList = async (vals) => { await __pane.showPane(page, 'payloads'); await page.locator('.pset-values').first().fill(vals.join('\n')); };
  const waitFinished = async (timeout = 60000) => {
    await page.waitForFunction(() => { const b = document.querySelector('#it-start'); return b && !b.disabled && b.textContent.includes('Start attack'); }, null, { timeout });
    await page.waitForTimeout(250);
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

    // ---- 1) the Max requests field defaults to 2,000,000 (was 1,000) ----
    await __pane.showPane(page, 'settings');
    const itMax = await page.locator('#it-max').inputValue();
    await page.locator('#it-concurrency').fill('1');
    await page.locator('#it-delay').fill('40');
    // R79 P68 — Max requests defaults to 0 = unlimited (the old default was 2,000,000).
    if (itMax !== '0') throw new Error('Intruder Max requests default is ' + itMax + ', expected 0 (unlimited)');
    const itwMax = await page.evaluate(() => document.querySelector('#itw-max')?.value || '');
    step('maxRequestsDefault', { config: itMax, attackWindow: itwMax || '(not open)' });

    // ---- 2) an attack of 12 requests shows a live percentage and a fill bar, then 100% ----
    const vals = Array.from({ length: 12 }, (_, i) => 'p' + i);
    await setList(vals);
    await page.locator('#it-start').click();
    // mid-run: the bar appears with a percentage label and the status text carries "n/12 (x%)"
    await page.waitForSelector('#it-prog:not([hidden])', { timeout: 8000 });
    const mid = await page.evaluate(() => ({
      status: (document.querySelector('#it-status')?.textContent || '').trim(),
      width: document.querySelector('#it-prog-fill')?.style.width || '',
      label: (document.querySelector('#it-prog-label')?.textContent || '').trim(),
      title: document.querySelector('#it-prog')?.title || '',
    }));
    if (!/\(\d+%\)/.test(mid.status) || !/Running attack/.test(mid.status)) throw new Error('running status has no percentage: ' + mid.status);
    if (!/^\d+%$/.test(mid.width) || !/^\d+%$/.test(mid.label)) throw new Error('progress bar not filled: ' + JSON.stringify(mid));
    step('runningPercent', mid);
    await waitFinished();
    const done = await page.evaluate(() => ({
      status: (document.querySelector('#it-status')?.textContent || '').trim(),
      width: document.querySelector('#it-prog-fill')?.style.width || '',
      label: (document.querySelector('#it-prog-label')?.textContent || '').trim(),
      rows: document.querySelectorAll('#intruder-table tbody tr').length,
    }));
    if (!/13 request\(s\)/.test(done.status) || !/100%/.test(done.status)) throw new Error('finished status wrong: ' + done.status);
    if (done.width !== '100%' || done.label !== '100%') throw new Error('progress bar should be full: ' + JSON.stringify(done));
    if (done.rows !== 13) throw new Error('expected 13 result rows, got ' + done.rows);
    step('finishedPercent', done);
    await closeResultsPopup(page);

    // ---- 3) a small Max requests still caps the attack (the limit is the field) ----
    await __pane.showPane(page, 'settings');
    await page.locator('#it-max').fill('5');
    await page.locator('#it-delay').fill('0');
    await page.locator('#it-start').click();
    await page.waitForFunction(() => /max_requests \(5\)/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 8000 });
    const capStatus = (await page.locator('#it-status').innerText()).trim();
    step('explicitCapStillApplies', { toast: (await page.locator('#toast').innerText()).trim().slice(0, 120), status: capStatus.slice(0, 120) });
    await closeResultsPopup(page);

    // ---- 4) 1,200 requests (> the old 1,000 default) now run with the default limit ----
    await __pane.showPane(page, 'settings');
    await page.locator('#it-max').fill('2000000');
    await page.locator('#it-concurrency').fill('16');
    await page.locator('#it-delay').fill('0');
    const big = Array.from({ length: 1200 }, (_, i) => 'b' + i);
    await setList(big);
    const before = hits;
    await page.locator('#it-start').click();
    await page.waitForFunction(() => /1201/.test(document.querySelector('#it-status')?.textContent || '') || /more than max_requests/.test(document.querySelector('#it-status')?.textContent || ''), null, { timeout: 15000 });
    await waitFinished(120000);
    const bigRes = await page.evaluate(() => ({
      status: (document.querySelector('#it-status')?.textContent || '').trim().slice(0, 160),
      rows: document.querySelectorAll('#intruder-table tbody tr').length,
      err: (document.querySelector('#toast')?.textContent || '').trim().slice(0, 120),
    }));
    if (/max_requests/.test(bigRes.status) || /max_requests/.test(bigRes.err)) throw new Error('1200-request attack still hit the old cap: ' + JSON.stringify(bigRes));
    if (!/1201 request\(s\)/.test(bigRes.status) || !/100%/.test(bigRes.status)) throw new Error('1200-request run status wrong: ' + bigRes.status);
    step('1200RequestsRun', { ...bigRes, hits: hits - before });
    await closeResultsPopup(page);
    results.ok = results.errors.length === 0;
  } catch (e) {
    console.error('INTRUDER PROGRESS SMOKE FAILED: ' + e.message);
    results.ok = false; results.failure = e.message;
  }
  try { await browser.close(); } catch (_) {}
  try { origin.close(); } catch (_) {}
  console.log('RESULT_JSON=' + JSON.stringify(results));
  process.exit(results.ok ? 0 : 1);
})();
