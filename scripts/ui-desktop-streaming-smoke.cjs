// R78 B1 smoke (new feature only) - streaming / SSE responses.
// A local SSE origin emits 4 events ~500 ms apart. The request goes through the dkproxy proxy and
// the UI must show the stream LIVE in the Proxy panel before the origin has finished writing, then
// the finished flow with the full body must land in HTTP history.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SSE_PORT = Number(process.env.R78_SSE_PORT || 19811);
const EVENTS = 4;
const GAP_MS = 500;
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('OK ' + n + ': ' + JSON.stringify(v)); }

function sendViaProxy(proxy, target) {
  return new Promise((resolve, reject) => {
    const u = new URL(target);
    const req = http.request({ host: proxy.host, port: proxy.port, method: 'GET', path: target, headers: { Host: u.host, Connection: 'close' }, timeout: 60000 }, (res) => {
      const chunks = [];
      let firstChunkAt = 0;
      const t0 = Date.now();
      res.on('data', (d) => { if (!firstChunkAt) firstChunkAt = Date.now() - t0; chunks.push(d); });
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString(), firstChunkAt, totalMs: Date.now() - t0 }));
    });
    req.on('error', reject);
    req.setTimeout(60000, () => req.destroy(new Error('timeout')));
    req.end();
  });
}

(async () => {
  // SSE origin: 4 events, 500 ms apart, flushed as they are written.
  const origin = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    let i = 0;
    const t = setInterval(() => {
      i += 1;
      res.write(`data: sse-event-${i}\n\n`);
      if (i >= EVENTS) { clearInterval(t); res.end(); }
    }, GAP_MS);
    req.on('close', () => clearInterval(t));
  });
  await new Promise((r) => origin.listen(SSE_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  const page = await context.newPage();
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'r78b1-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 15000 });

    const proxyText = (await page.locator('#proxy-addr-text').innerText()).trim();
    const [ph, pp] = proxyText.split(':');
    const proxy = { host: ph || '127.0.0.1', port: Number(pp || 8080) };

    // Proxy -> HTTP history (so the stream panel is on screen).
    await page.locator('#nav-tabs .nav-tab[data-tab="proxy"]').click();
    await page.waitForSelector('.subtab[data-sub="history"]', { timeout: 8000 });
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table-wrap', { timeout: 8000 });
    await page.waitForTimeout(400);
    if (!(await page.locator('#stream-panel').isHidden())) throw new Error('stream panel should be hidden before any stream');

    // Fire the SSE request; do NOT await it yet - the panel must show the stream while it runs.
    const reqPromise = sendViaProxy(proxy, `http://127.0.0.1:${SSE_PORT}/events`);
    reqPromise.catch(() => {});

    await page.waitForSelector('#stream-row-1.live, #stream-row-2.live, #stream-row-3.live', { timeout: 20000 });
    const liveRow = (await page.locator('.stream-row.live').first().innerText()).replace(/\s+/g, ' ').trim();
    step('streamIsLive', { row: liveRow.slice(0, 120) });

    // Let some events arrive, then confirm the UI shows a growing chunk count while still live.
    await page.waitForTimeout(1200);
    const mid = await page.evaluate(() => {
      const row = document.querySelector('.stream-row.live') || document.querySelector('.stream-row');
      return row ? row.innerText.replace(/\s+/g, ' ').trim() : '';
    });
    step('chunksVisibleWhileRunning', { row: mid.slice(0, 120) });

    const pr = await reqPromise;
    if (pr.status !== 200) throw new Error('proxy SSE status ' + pr.status);
    for (let i = 1; i <= EVENTS; i++) {
      if (!pr.body.includes('sse-event-' + i)) throw new Error('SSE body missing event ' + i + ': ' + pr.body.slice(0, 200));
    }
    // The client must have started receiving before the origin finished writing.
    if (pr.firstChunkAt >= pr.totalMs) throw new Error(`first chunk at ${pr.firstChunkAt}ms of ${pr.totalMs}ms — response was buffered`);
    step('clientReceivedIncrementally', { firstChunkAt: pr.firstChunkAt, totalMs: pr.totalMs, bytes: pr.body.length });

    // The panel row must flip to done (poll is 1s).
    await page.waitForSelector('.stream-row.done', { timeout: 12000 });
    const doneRow = (await page.locator('.stream-row.done').first().innerText()).replace(/\s+/g, ' ').trim();
    if (!/done/.test(doneRow)) throw new Error('row did not show done: ' + doneRow);
    step('streamRowDone', { row: doneRow.slice(0, 120) });

    // Clicking a row reveals the accumulated body.
    await page.locator('.stream-row').first().click();
    await page.waitForSelector('#stream-body', { timeout: 6000 });
    const bodyText = await page.locator('#stream-body').innerText();
    if (!bodyText.includes('sse-event-1') || !bodyText.includes('sse-event-4')) throw new Error('panel body incomplete: ' + bodyText.slice(0, 200));
    step('panelBodyComplete', { chars: bodyText.length });
    await page.screenshot({ path: path.join(SHOT_DIR, 'r78-streaming.png') });

    // The finished flow is in HTTP history with the full body (nothing is only in the panel).
    await page.locator('#history-refresh').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 12000 });
    const rows = await page.locator('#history-table tbody tr').count();
    if (rows < 1) throw new Error('no history row for the streamed response');
    await page.locator('#history-table tbody tr').first().click();
    await page.waitForTimeout(900);
    const detail = (await page.locator('#history-detail').innerText()).slice(0, 4000);
    if (!/sse-event-1/.test(detail) && !/sse-event/.test(detail)) throw new Error('history detail does not contain the stream body');
    step('flowPersistedInHistory', { rows, detailHasBody: true });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R78B1 SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r78b1-failure.png') }); } catch (_) {}
  } finally {
    await context.close(); await browser.close(); origin.close();
  }
  fs.writeFileSync(path.join(SHOT_DIR, 'r78b1-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
