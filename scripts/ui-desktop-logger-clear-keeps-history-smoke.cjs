// R79 P71 — Logger "Clear log" must empty the Logger only: Proxy → HTTP history keeps its captured
// flows. The Logger and HTTP history read the same `flows` table, so before this fix clearing the
// log deleted every row and HTTP history went blank.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __pane = require('./lib/intruder-pane.cjs');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.ORIGIN_PORT || 19322);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(250); }
const tidy = (t) => String(t || '').replace(/\s+/g, ' ').trim();
function sendViaProxy(proxy, target) {
  return new Promise((resolve, reject) => {
    const u = new URL(target);
    const req = http.request({ host: proxy.host, port: proxy.port, method: 'GET', path: target, headers: { Host: u.host, Connection: 'close' }, timeout: 12000 }, (res) => {
      let b = ''; res.on('data', (d) => b += d); res.on('end', () => resolve({ status: res.statusCode, body: b }));
    });
    req.on('error', reject); req.setTimeout(12000, () => req.destroy(new Error('timeout'))); req.end();
  });
}
(async () => {
  const origin = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('ok ' + req.url + ' ' + 'x'.repeat(1500));
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'logger-clear-iso-' + Date.now();
  // the Logger swaps the table for an empty-state div when it has no rows, so count inside the wrap
  const loggerRows = async () => {
    await nav(page, 'logger');
    await page.waitForSelector('#lg-table-wrap', { timeout: 8000 });
    await page.locator('#lg-refresh').click();
    await page.waitForTimeout(700);
    return page.locator('#lg-table-wrap tbody tr').count();
  };
  const historyRows = async () => {
    await nav(page, 'proxy');
    const sub = page.locator('.subtab[data-sub="history"]');
    if (await sub.count()) await sub.click();
    await page.waitForSelector('#history-table', { timeout: 10000 });
    await page.locator('#history-refresh').click();
    await page.waitForTimeout(700);
    const urls = await page.locator('#history-table tbody tr').evaluateAll((els) => els.map((e) => (e.textContent || '')));
    return { rows: urls.length, urls };
  };
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(600);
    const proxyText = (await page.locator('#proxy-addr-text').innerText()).trim();
    const [ph, pp] = proxyText.split(':');
    const proxy = { host: ph || '127.0.0.1', port: Number(pp || 8080) };

    // ---- 1) three proxied requests land in BOTH the Logger and HTTP history ----
    for (const p of ['/alpha', '/beta', '/gamma']) await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}${p}`);
    await page.waitForTimeout(700);
    const lgBefore = await loggerRows();
    const histBefore = await historyRows();
    if (lgBefore < 3) throw new Error('Logger should show the 3 proxied flows, got ' + lgBefore);
    if (histBefore.rows < 3) throw new Error('HTTP history should show the 3 proxied flows, got ' + histBefore.rows);
    step('captured', { loggerRows: lgBefore, historyRows: histBefore.rows });

    // ---- 2) Logger → Clear log (0): the Logger empties, HTTP history is untouched ----
    await nav(page, 'logger');
    await page.waitForSelector('#lg-clear', { timeout: 8000 });
    await page.locator('#lg-clear').click();
    await page.waitForSelector('#app-dialog-input', { timeout: 5000 });
    const dlgRaw = await page.evaluate(() => ({
      title: document.querySelector('#app-dialog-title')?.textContent || '',
      msg: document.querySelector('#app-dialog-msg')?.textContent || '',
    }));
    const dlg = { title: tidy(dlgRaw.title), msg: tidy(dlgRaw.msg) };
    if (!/keeps its captured flows/i.test(dlg.msg)) throw new Error('Clear log dialog must say HTTP history keeps its flows: ' + dlg.msg);
    await page.locator('#app-dialog-input').fill('0');
    await page.locator('#app-dialog-ok').click();
    await page.waitForFunction(() => /Cleared/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 15000 });
    await page.waitForTimeout(900);
    const toast = tidy(await page.locator('#toast').innerText());
    const lgAfter = await loggerRows();
    if (lgAfter !== 0) throw new Error('Logger should be empty after Clear log, got ' + lgAfter + ' rows');
    const histAfter = await historyRows();
    if (histAfter.rows !== histBefore.rows) throw new Error(`HTTP history lost rows on a Logger clear: ${histBefore.rows} → ${histAfter.rows}`);
    const joined = histAfter.urls.join(' | ');
    for (const p of ['/alpha', '/beta', '/gamma']) if (!joined.includes(p)) throw new Error('HTTP history lost ' + p + ' after the Logger clear');
    step('loggerClearedHistoryKept', { toast, loggerRows: lgAfter, historyRows: histAfter.rows, dialogMessage: dlg.msg });

    // ---- 3) a request captured after the clear shows up in both again ----
    await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/delta`);
    await page.waitForTimeout(700);
    const histNext = await historyRows();
    if (histNext.rows !== histAfter.rows + 1) throw new Error('HTTP history should grow by one after a new capture: ' + histNext.rows);
    const lgNext = await loggerRows();
    if (lgNext !== 1) throw new Error('Logger should show the 1 entry captured after the clear, got ' + lgNext);
    step('newCaptureVisible', { loggerRows: lgNext, historyRows: histNext.rows });

    // ---- 4) WS mode: same button, the dialog names the WebSocket history ----
    await nav(page, 'logger');
    await page.locator('#lg-mode-ws').click();
    await page.waitForTimeout(400);
    await page.locator('#lg-clear').click();
    await page.waitForSelector('#app-dialog-input', { timeout: 5000 });
    const wsTitle = tidy(await page.locator('#app-dialog-title').innerText());
    const wsMsg = tidy(await page.locator('#app-dialog-msg').innerText());
    await page.locator('#app-dialog-cancel').click();
    await page.waitForTimeout(300);
    if (!/WebSocket/.test(wsTitle) || !/WebSocket history keeps its captured messages/i.test(wsMsg)) throw new Error('WS clear dialog wrong: ' + JSON.stringify({ wsTitle, wsMsg }));
    step('wsDialogKeepsHistory', { wsTitle, wsMsg });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R79P71 LOGGER CLEAR ISOLATION SMOKE FAILED:', results.failure);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r79p71-failure.png') }); } catch (_) {}
  } finally { await browser.close(); try { origin.close(); } catch (_) {} }
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
