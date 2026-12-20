// R79 P13 smoke — Intruder side panels (Burp's Payloads / Resource pool panels), hide/unhide, and
// editing them while an attack is running.
//
// The smoke runs a real origin and proves, against it:
//   · the side tabs show one panel at a time and clicking the active tab (or the panel's ✕) collapses
//     the column — the tab strip stays so the panel comes back;
//   · the Payloads panel carries Burp's labels and controls (Payload position / Payload type /
//     Payload count / Request count / Payload configuration with Paste·Load·Remove·Clear·Deduplicate,
//     Payload processing, Payload encoding with "URL-encode these characters");
//   · "URL-encode these characters" really encodes the payload on the wire (a/b → a%2Fb);
//   · the Resource pool panel is Burp's radio table (Selected / Resource pool / Concurrent requests /
//     Request delay / Random delay / Delay increment / Auto throttle) with "Use existing resource
//     pool" / "Create new resource pool", and a pool saved there is listed and selected;
//   · the attack window has the same side tabs while it runs: results stream into the table, and
//     raising the concurrency from the window reaches the running attack (the origin sees >1 request
//     in flight).
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __pane = require('./lib/intruder-pane.cjs'); // R79 P13 side panels
const __dlg = require('./lib/app-dialog.cjs'); // R79 P10 in-app dialogs
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const seen = [];
  let inflight = 0, peak = 0, slowMs = 0;
  const origin = http.createServer((req, res) => {
    seen.push(req.url);
    inflight += 1; if (inflight > peak) peak = inflight;
    const delay = slowMs;
    setTimeout(() => {
      inflight -= 1;
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('ok ' + req.url);
    }, delay);
  });
  await new Promise((r) => origin.listen(0, '127.0.0.1', r));
  const port = origin.address().port;
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  await __dlg.install(page, { accept: true });
  const projectName = 'it-panels-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(400);
    await page.locator('#nav-tabs .nav-tab[data-tab="intruder"]').click();
    await page.waitForSelector('#it-grid textarea.msg-textarea', { timeout: 8000 });
    await page.waitForTimeout(350);

    // ---- 1. side tabs: one panel at a time; the active tab (or ✕) hides the column ----
    const paneState = () => page.evaluate(() => ({
      rightHidden: document.querySelector('#it-right').hidden,
      shown: Array.from(document.querySelectorAll('#it-right .it-pane')).filter((p) => !p.hidden).map((p) => p.dataset.itpane),
      active: Array.from(document.querySelectorAll('#it-rail .it-rail-btn.active')).map((b) => b.dataset.itrail),
      title: (document.querySelector('#it-right .it-pane:not([hidden]) .bp-head b') || {}).textContent || '',
    }));
    const s0 = await paneState();
    if (s0.shown.join() !== 'payloads' || s0.title !== 'Payloads') throw new Error('Payloads panel should be the default: ' + JSON.stringify(s0));
    await page.locator('#it-rail .it-rail-btn[data-itrail="pool"]').click();
    await page.waitForTimeout(250);
    const s1 = await paneState();
    if (s1.shown.join() !== 'pool' || s1.title !== 'Resource pool') throw new Error('Resource pool tab did not show its panel: ' + JSON.stringify(s1));
    await page.locator('#it-rail .it-rail-btn[data-itrail="pool"]').click();
    await page.waitForTimeout(250);
    const s2 = await paneState();
    if (!s2.rightHidden || s2.active.length !== 0) throw new Error('clicking the active tab should hide the panel: ' + JSON.stringify(s2));
    await page.locator('#it-rail .it-rail-btn[data-itrail="payloads"]').click();
    await page.waitForTimeout(250);
    const s3 = await paneState();
    if (s3.rightHidden || s3.shown.join() !== 'payloads') throw new Error('Payloads tab did not bring the panel back: ' + JSON.stringify(s3));
    await page.locator('#it-sec-payloads .bp-close').click();
    await page.waitForTimeout(200);
    if (!(await paneState()).rightHidden) throw new Error('the ✕ in the panel header should hide the column');
    await page.locator('#it-rail .it-rail-btn[data-itrail="payloads"]').click();
    await page.waitForTimeout(250);
    step('sideTabs', { default: s0.title, switched: s1.title, hiddenColumn: s2.rightHidden && s2.active.length === 0, restored: s3.title });

    // ---- 2. Burp's Payloads panel ----
    const payloadsText = (await page.locator('#it-sec-payloads').innerText()).replace(/\s+/g, ' ');
    for (const need of ['Payloads', 'Payload position:', 'Payload type:', 'Payload count:', 'Request count:', 'Payload configuration', 'Payload processing', 'Payload encoding', 'URL-encode these characters:']) {
      if (!payloadsText.includes(need)) throw new Error('Payloads panel missing “' + need + '”: ' + payloadsText.slice(0, 260));
    }
    for (const op of ['paste', 'load', 'remove', 'clear', 'dedupe']) {
      if (!(await page.locator(`#it-sec-payloads .pset-op[data-op="${op}"]`).count())) throw new Error('Payloads panel missing the ' + op + ' button');
    }
    if (!(await page.locator('#it-sec-payloads .pset-item').count())) throw new Error('Payloads panel missing the “Enter a new item” box');
    step('payloadsPanel', { labels: ['Payload position', 'Payload type', 'Payload count', 'Request count', 'Payload configuration', 'Payload processing', 'Payload encoding'], ops: ['Paste', 'Load…', 'Remove', 'Clear', 'Deduplicate'] });

    // ---- 3. "URL-encode these characters" reaches the wire ----
    await page.locator('#it-host').fill('127.0.0.1');
    await page.locator('#it-port').fill(String(port));
    await page.waitForTimeout(150);
    await page.locator('#it-grid textarea.msg-textarea').first().fill(`GET /enc/~p~ HTTP/1.1\nHost: 127.0.0.1:${port}\n\n`);
    await page.waitForTimeout(200);
    await __pane.showPane(page, 'payloads');
    await page.locator('.pset-values').first().fill('a/b');
    await page.locator('#it-url-chars').fill('/');
    await page.locator('#it-url-encode').check();
    await page.waitForTimeout(150);
    await __pane.showPane(page, 'settings');
    await page.locator('#it-concurrency').fill('1');
    await page.locator('#it-start').click();
    await page.waitForFunction(() => /Results \(\d+\)/.test(document.querySelector('#it-open-results')?.textContent || ''), null, { timeout: 15000 });
    await page.waitForTimeout(400);
    if (!seen.some((u) => u === '/enc/a%2Fb')) throw new Error('URL-encode these characters did not encode the payload: ' + JSON.stringify(seen));
    step('urlEncodeOnTheWire', { sent: seen.filter((u) => u.startsWith('/enc/')) });
    if (await page.locator('#it-result-popup').count()) { await page.locator('#it-popup-close').click(); await page.waitForTimeout(250); }
    await __pane.showPane(page, 'payloads');
    await page.locator('#it-url-encode').uncheck();

    // ---- 4. Burp's Resource pool panel ----
    await __pane.showPane(page, 'pool');
    const poolHeads = (await page.locator('#it-pool-table thead').innerText()).replace(/\s+/g, ' ');
    for (const need of ['Sel', 'Resource pool', 'Concurrent', 'Delay', 'Random', 'Incr.', 'Throttle']) {
      if (!poolHeads.includes(need)) throw new Error('pool table header missing ' + need + ': ' + poolHeads);
    }
    const poolText = (await page.locator('#it-sec-pool').innerText()).replace(/\s+/g, ' ');
    for (const need of ['Use existing resource pool', 'Create new resource pool', 'Specify the resource pool in which the attack will be run']) {
      if (!poolText.includes(need)) throw new Error('Resource pool panel missing “' + need + '”: ' + poolText.slice(0, 240));
    }
    await page.locator('#pool-new').click();
    await page.waitForSelector('#pool-name', { timeout: 6000 });
    await page.locator('#pool-name').fill('Polite');
    await page.locator('#pool-max-on').check();
    await page.locator('#pool-max').fill('2');
    await page.locator('#pool-delay-on').check();
    await page.locator('#pool-delay').fill('30');
    await page.locator('#pool-random').fill('5');
    await page.locator('#pool-increment').fill('500');
    await page.locator('#pool-throttle-on').check();
    await page.locator('.pool-code[value="429"]').check();
    await page.locator('#pool-throttle').fill('504');
    await page.locator('#pool-save').click();
    await page.waitForFunction(() => /Resource pool/.test(document.body.innerText || ''), null, { timeout: 6000 });
    await page.waitForFunction(() => Array.from(document.querySelectorAll('#it-pool-table tbody tr')).some((tr) => tr.innerText.includes('Polite')), null, { timeout: 8000 });
    const row = await page.evaluate(() => {
      const tr = Array.from(document.querySelectorAll('#it-pool-table tbody tr')).find((x) => x.innerText.includes('Polite'));
      return { text: tr.innerText.replace(/\s+/g, ' ').trim(), selected: !!tr.querySelector('.pool-sel:checked'), value: (tr.querySelector('.pool-sel') || {}).value };
    });
    if (!row.selected) throw new Error('the saved pool should be the selected one: ' + JSON.stringify(row));
    for (const need of ['Polite', '2', '30', '5', '500', 'Yes']) {
      if (!row.text.includes(need)) throw new Error('pool row missing ' + need + ': ' + row.text);
    }
    step('resourcePoolPanel', { headers: poolHeads, row: row.text, selected: row.selected, poolId: row.value });
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79-p13-resource-pool.png') });

    // ---- 5. live editing while an attack runs, from the attack window ----
    // Select "Default options" so the Concurrency field in the window drives the run, then raise it
    // mid-flight and watch the origin see concurrent requests.
    await page.locator('#it-pool-table .pool-sel[value="0"]').check();
    await page.waitForTimeout(250);
    await __pane.showPane(page, 'settings');
    await page.locator('#it-concurrency').fill('1');
    await __pane.showPane(page, 'payloads');
    await page.locator('.pset-values').first().fill('1\n2\n3\n4\n5\n6\n7\n8');
    await page.locator('#it-grid textarea.msg-textarea').first().fill(`GET /live/~p~ HTTP/1.1\nHost: 127.0.0.1:${port}\n\n`);
    await page.waitForTimeout(200);
    slowMs = 140;
    peak = 0; inflight = 0;
    const liveStart = Date.now();
    await page.locator('#it-start').click();
    // While it runs: the Results button appears from the live results and the table fills up.
    await page.waitForFunction(() => /Results \(\d+\)/.test(document.querySelector('#it-open-results')?.textContent || ''), null, { timeout: 8000 });
    await page.waitForTimeout(200);
    if (!(await page.locator('#it-result-popup').count())) await page.locator('#it-open-results').click();
    await page.waitForSelector('#intruder-table tbody tr', { timeout: 6000 });
    const rowsWhileRunning = await page.locator('#intruder-table tbody tr').count();
    const wasRunning = await page.evaluate(() => /Running attack/.test(document.querySelector('#it-status')?.textContent || ''));
    // Raise the concurrency from the attack window's Resource pool panel.
    await page.locator('#it-win-rail .it-rail-btn[data-itrail="pool"]').click();
    await page.waitForSelector('#itw-concurrency', { timeout: 6000 });
    await page.locator('#itw-concurrency').fill('6');
    await page.locator('#itw-concurrency').dispatchEvent('input');
    await page.waitForFunction(() => /Applied live/.test(document.querySelector('#itw-live-note')?.textContent || ''), null, { timeout: 6000 });
    const note = (await page.locator('#itw-live-note').innerText()).trim();
    // Wait for the run to finish (the window's results table reaches 8 rows).
    await page.waitForFunction(() => document.querySelectorAll('#intruder-table tbody tr').length === 8, null, { timeout: 20000 });
    const elapsed = Date.now() - liveStart;
    if (!wasRunning) throw new Error('the attack was not running when the window opened (status did not say Running)');
    if (rowsWhileRunning < 1) throw new Error('no results were shown while the attack was running');
    if (peak < 2) throw new Error('raising the concurrency in the attack window did not reach the running attack: peak in-flight ' + peak);
    step('liveEditWhileRunning', { rowsWhileRunning, note, peakInFlight: peak, elapsedMs: elapsed, serialWouldBe: 8 * 140 });

    // the window's Payloads panel edits the same list
    await page.locator('#it-win-rail .it-rail-btn[data-itrail="payloads"]').click();
    await page.waitForSelector('#itw-values', { timeout: 6000 });
    await page.locator('#itw-values').fill('alpha\nbeta\ngamma');
    await page.waitForTimeout(300);
    const counts = (await page.locator('#it-win-right .bp-counts').innerText()).replace(/\s+/g, ' ');
    if (!/Payload count: 3/.test(counts)) throw new Error('editing the payloads in the attack window did not update the counts: ' + counts);
    // and the Intruder tab's own Payloads panel shows the same list
    const mainList = await page.evaluate(() => (document.querySelector('#it-right .pset-values') || {}).value || '');
    if (!mainList.includes('gamma')) throw new Error('the attack window payload list and the Intruder panel disagree: ' + JSON.stringify(mainList));
    step('windowPayloadsShared', { counts, mainListLines: mainList.split('\n') });
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79-p13-win-panels.png') });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('INTRUDER SIDE PANELS SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r79-p13-failure.png') }); } catch (_) {}
  } finally { await browser.close(); try { origin.close(); } catch (_) {} }
  fs.writeFileSync(path.join(SHOT_DIR, 'intruder-side-panels-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
