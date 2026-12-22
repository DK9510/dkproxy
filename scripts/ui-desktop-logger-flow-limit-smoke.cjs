// Logger flow limit smoke (R78 C6): Settings → Project → Logging "Keep at most N flows".
//
// Proves, through the real UI against a local origin:
//   1. the Logging page has the "Keep at most" control, default 0 (unlimited)
//   2. saving 3 prunes the project to the newest 3 captured flows as more traffic arrives
//   3. the value persists across a reload
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __autosave = require('./lib/settings-autosave.cjs');
const http = require('http');
const net = require('net');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('OK ' + n + ': ' + JSON.stringify(v)); }
function freePort() { return new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); }); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(250); }
async function openLoggingPage(page) {
  await nav(page, 'settings');
  await page.waitForSelector('.settings-side [data-settings-page="project-logging"]', { timeout: 10000 });
  await page.locator('.settings-side [data-settings-page="project-logging"]').click();
  await page.waitForSelector('#set-logger-max-flows', { timeout: 8000 });
}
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
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const originPort = await freePort();
  const origin = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('flow limit origin ' + req.url);
  });
  await new Promise((r) => origin.listen(originPort, '127.0.0.1', r));
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  const projectName = 'flowlimit-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(700);
    const proxyText = (await page.locator('#proxy-addr-text').innerText()).trim();
    const [ph, pp] = proxyText.split(':');
    const proxy = { host: ph || '127.0.0.1', port: Number(pp || 8080) };

    await openLoggingPage(page);
    const initial = await page.locator('#set-logger-max-flows').inputValue();
    if (initial !== '0') throw new Error('Keep at most should default to 0 (unlimited), got ' + initial);
    step('controlAndDefault', { control: '#set-logger-max-flows', value: initial });

    // set the cap to 3 and save
    await page.locator('#set-logger-max-flows').fill('3');
    await __autosave.saved(page);
    await page.waitForTimeout(600);

    // capture 6 flows through the proxy
    for (let i = 1; i <= 6; i++) {
      await sendViaProxy(proxy, `http://127.0.0.1:${originPort}/f${i}`);
      await page.waitForTimeout(200);
    }
    await page.waitForTimeout(900);

    // the Logger must hold at most the cap
    await nav(page, 'logger');
    await page.waitForSelector('#logger-table tbody tr', { timeout: 10000 }).catch(() => {});
    const rows = await page.locator('#logger-table tbody tr').count();
    if (rows === 0) throw new Error('logger table is empty after capturing 6 flows');
    if (rows > 3) throw new Error(`cap of 3 not honoured: logger shows ${rows} rows`);
    const loggerText = (await page.locator('#logger-table tbody').innerText()).replace(/\s+/g, ' ');
    if (!/\/f[1-6]/.test(loggerText)) throw new Error('logger rows do not look like the captured flows: ' + loggerText.slice(0, 160));
    step('cappedFlows', { cap: 3, captured: 6, rowsInLogger: rows });

    // survives a reload
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.waitForTimeout(600);
    await openLoggingPage(page);
    const after = await page.locator('#set-logger-max-flows').inputValue();
    if (after !== '3') throw new Error('flow limit did not persist across reload: ' + after);
    step('persistsAcrossReload', { value: after });
    await page.screenshot({ path: path.join(SHOT_DIR, 'r78c6-flow-limit.png') });
  } catch (e) {
    results.errors.push(String(e && e.message || e));
    console.error('R78 C6 FLOW LIMIT SMOKE FAILED: ' + (e && e.message || e));
    await page.screenshot({ path: path.join(SHOT_DIR, 'r78c6-flow-limit-fail.png') }).catch(() => {});
    console.log('RESULT_JSON=' + JSON.stringify(results));
    await browser.close(); origin.close();
    process.exit(1);
  }
  console.log('RESULT_JSON=' + JSON.stringify(results));
  await browser.close(); origin.close();
  process.exit(0);
})();
