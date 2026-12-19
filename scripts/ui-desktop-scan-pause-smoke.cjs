// Scan pause / resume smoke (R78 C3).
//
// Proves, through the real UI against a slow local origin:
//   1. a running active scan can be PAUSED: the origin receives no further requests while paused
//      and the scan does not finish
//   2. the Pause button turns into Resume and the scan keeps the work it already did
//   3. RESUME lets the scan finish normally (more requests sent, outcome reported)
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const net = require('net');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('OK ' + n + ': ' + JSON.stringify(v)); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function freePort() { return new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); }); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(250); }
(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const originPort = await freePort();
  let hits = 0;
  const origin = http.createServer((req, res) => {
    hits++;
    // Slow origin: the scan runs long enough to be paused in the middle of it.
    setTimeout(() => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end('<html><body>Results for query</body></html>');
    }, 90);
  });
  await new Promise((r) => origin.listen(originPort, '127.0.0.1', r));
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  const projectName = 'scanpause-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(700);

    await nav(page, 'scanner');
    await page.locator('#view .subtab[data-scsub="scan"]').click();
    await page.waitForSelector('#sc-target-url', { timeout: 10000 });
    await page.locator('#sc-target-url').fill(`http://127.0.0.1:${originPort}/search?q=test`);
    await page.waitForTimeout(250);
    await page.locator('#sc-active').click();

    // wait until the scan is really sending probes
    const deadline = Date.now() + 8000;
    while (hits < 2 && Date.now() < deadline) await sleep(30);
    if (hits < 2) throw new Error('active scan never started sending probes (hits=' + hits + ')');
    if (await page.locator('#sc-pause').isDisabled()) throw new Error('Pause button should be enabled while the scan runs');

    await page.locator('#sc-pause').click();
    await page.waitForFunction(() => (document.querySelector('#sc-pause')?.textContent || '').trim() === 'Resume', null, { timeout: 5000 });
    await sleep(260); // let the in-flight probe land
    const frozen = hits;
    await sleep(900);
    if (hits !== frozen) throw new Error(`paused scan kept sending probes: ${frozen} -> ${hits}`);
    const outcomeWhilePaused = (await page.locator('#sc-outcome').innerText()).trim();
    if (/active scan finished/i.test(outcomeWhilePaused)) throw new Error('scan finished while it was paused: ' + outcomeWhilePaused);
    const btnWhilePaused = (await page.locator('#sc-pause').innerText()).trim();
    step('pausedHoldsProbes', { hitsAtPause: frozen, hitsAfter900ms: hits, button: btnWhilePaused, outcomeWhilePaused: outcomeWhilePaused.slice(0, 60) });
    await page.screenshot({ path: path.join(SHOT_DIR, 'r78c3-scan-paused.png') });

    // resume → scan finishes
    await page.locator('#sc-pause').click();
    await page.waitForFunction(() => (document.querySelector('#sc-outcome')?.textContent || '').match(/active scan finished/i), null, { timeout: 30000 });
    const outcome = (await page.locator('#sc-outcome').innerText()).replace(/\s+/g, ' ');
    if (hits <= frozen) throw new Error(`no requests were sent after resume (hits=${hits}, atPause=${frozen})`);
    const m = /(\d+) request/.exec(outcome);
    step('resumedAndFinished', { hits: hits, sentReported: m ? Number(m[1]) : null, outcome: outcome.slice(0, 160) });
    if (outcome.includes('canceled')) throw new Error('a paused-then-resumed scan should not be reported as canceled: ' + outcome);
  } catch (e) {
    results.errors.push(String(e && e.message || e));
    console.error('R78 C3 SCAN PAUSE SMOKE FAILED: ' + (e && e.message || e));
    await page.screenshot({ path: path.join(SHOT_DIR, 'r78c3-scan-pause-fail.png') }).catch(() => {});
    console.log('RESULT_JSON=' + JSON.stringify(results));
    await browser.close(); origin.close();
    process.exit(1);
  }
  console.log('RESULT_JSON=' + JSON.stringify(results));
  await browser.close(); origin.close();
  process.exit(0);
})();
