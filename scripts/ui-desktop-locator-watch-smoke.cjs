// Locator Watch smoke (clone R7/R12, Open Suite Locator "Watch"): start watching a text search,
// see new matches arrive while staying on Locator and while another tool is open, watch survives reload, pause
// (new traffic not checked), resume, then remove the watch (forgets its findings).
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
function freePort() { return new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); }); }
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
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<html><body>watch needle page ${req.url} — WATCH-NEEDLE marker</body></html>`);
  });
  await new Promise((r) => origin.listen(originPort, '127.0.0.1', r));
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'loc-watch-' + Date.now();
  const rows = () => page.locator('#loc-table tbody tr').count();
  const watchText = async () => (await page.locator('#loc-watch').innerText()).replace(/\s+/g, ' ').trim();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(650);
    const proxyText = (await page.locator('#proxy-addr-text').innerText()).trim();
    const [ph, pp] = proxyText.split(':');
    const proxy = { host: ph || '127.0.0.1', port: Number(pp || 8080) };
    await sendViaProxy(proxy, `http://127.0.0.1:${originPort}/one`);
    await page.waitForTimeout(700);

    // ---- start a Watched search ----
    await nav(page, 'locator');
    await page.waitForSelector('#loc-watch-btn', { timeout: 10000 });
    await page.locator('#loc-text').fill('WATCH-NEEDLE');
    await page.locator('#loc-watch-btn').click();
    await page.waitForFunction(() => /Watching/.test(document.querySelector('#loc-watch')?.textContent || ''), null, { timeout: 8000 });
    await page.waitForSelector('#loc-table tbody tr', { timeout: 8000 });
    if (await rows() !== 1) throw new Error('watch should start with 1 hit, got ' + await rows());
    let wt = await watchText();
    if (!wt.includes('1 hit(s)') || !/[0] new since start/.test(wt)) throw new Error('initial watch bar wrong: ' + wt);
    if (await page.locator('#loc-watch-btn').isDisabled() !== true) throw new Error('Watch button should be disabled while watching');
    step('watchStarted', { bar: wt.slice(0, 110), rows: 1 });

    // ---- new matching traffic appears while on Locator ----
    await sendViaProxy(proxy, `http://127.0.0.1:${originPort}/two`);
    await page.waitForFunction(() => document.querySelectorAll('#loc-table tbody tr').length === 2, null, { timeout: 12000 });
    await page.waitForFunction(() => /2 hit\(s\).*1 new since start/.test((document.querySelector('#loc-watch')?.textContent || '').replace(/\s+/g, ' ')), null, { timeout: 8000 });
    if (await page.locator('#loc-table .loc-new-badge').count() !== 1) throw new Error('new hit should show the new badge exactly once');
    wt = await watchText();
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(SHOT_DIR, '87-locator-watch.png') });
    step('newHitWhileWatching', { bar: wt.slice(0, 120), rows: 2, newBadges: 1 });

    // ---- Watch survives a page reload (SQLite locator_watch) and resumes polling ----
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#nav-tabs', { timeout: 12000 });
    await nav(page, 'locator');
    await page.waitForSelector('#loc-watch', { timeout: 10000 });
    await page.waitForFunction(() => /Watching/.test(document.querySelector('#loc-watch')?.textContent || ''), null, { timeout: 8000 });
    await page.waitForFunction(() => document.querySelectorAll('#loc-table tbody tr').length === 2, null, { timeout: 8000 });
    if (await page.locator('#loc-text').inputValue() !== 'WATCH-NEEDLE') throw new Error('restored watch should restore the search text');
    if (await page.locator('#loc-table .loc-new-badge').count() !== 1) throw new Error('restored watch should keep the new badge on the fresh hit');
    await page.waitForFunction(() => /2 hit\(s\).*1 new since start/.test((document.querySelector('#loc-watch')?.textContent || '').replace(/\s+/g, ' ')), null, { timeout: 8000 });
    step('watchSurvivesReload', { rows: 2, bar: (await watchText()).slice(0, 120) });

    // ---- Pause: new traffic is not checked ----
    await page.locator('#loc-watch-pause').click();
    await page.waitForFunction(() => /Watch paused/.test(document.querySelector('#loc-watch')?.textContent || ''), null, { timeout: 5000 });
    await sendViaProxy(proxy, `http://127.0.0.1:${originPort}/three`);
    await page.waitForTimeout(3200);
    if (await rows() !== 2) throw new Error('paused watch should not pick up new traffic, rows=' + await rows());
    step('paused', { rows: 2, bar: (await watchText()).slice(0, 90) });

    // ---- Resume: catches up ----
    await page.locator('#loc-watch-pause').click();
    await page.waitForFunction(() => document.querySelectorAll('#loc-table tbody tr').length === 3, null, { timeout: 12000 });
    await page.waitForFunction(() => /3 hit\(s\).*2 new since start/.test((document.querySelector('#loc-watch')?.textContent || '').replace(/\s+/g, ' ')), null, { timeout: 8000 });
    step('resumed', { rows: 3, bar: (await watchText()).slice(0, 110) });

    // ---- Watch keeps running while another tool is open ----
    await nav(page, 'dashboard');
    await page.waitForSelector('#dash-cards', { timeout: 8000 }).catch(() => {});
    await sendViaProxy(proxy, `http://127.0.0.1:${originPort}/four`);
    await page.waitForTimeout(3200);
    await nav(page, 'locator');
    await page.waitForFunction(() => document.querySelectorAll('#loc-table tbody tr').length === 4, null, { timeout: 10000 });
    await page.waitForFunction(() => /4 hit\(s\).*3 new since start/.test((document.querySelector('#loc-watch')?.textContent || '').replace(/\s+/g, ' ')), null, { timeout: 8000 });
    step('watchWhileAway', { rows: 4, bar: (await watchText()).slice(0, 115) });

    // ---- Remove watch: stops and forgets findings ----
    await page.locator('#loc-watch-remove').click();
    await page.waitForFunction(() => !document.querySelector('#loc-table tbody tr'), null, { timeout: 8000 });
    if ((await watchText()) !== '') throw new Error('watch bar should clear after remove');
    if (await page.locator('#loc-table').count() !== 0) throw new Error('watch findings should be forgotten after remove');
    if ((await page.locator('#loc-hits').innerText()).includes('WATCH-NEEDLE')) throw new Error('removed watch findings still visible');
    if ((await page.locator('#loc-watch-btn').innerText()).trim() !== 'Watch' || await page.locator('#loc-watch-btn').isDisabled()) throw new Error('Watch button should reset after remove');
    // normal search still works after removing the watch
    await page.locator('#loc-text').fill('WATCH-NEEDLE');
    await page.locator('#loc-search').click();
    await page.waitForFunction(() => document.querySelectorAll('#loc-table tbody tr').length === 4, null, { timeout: 10000 });
    if (await page.locator('#loc-table .loc-new-badge').count() !== 0) throw new Error('manual search results must not carry new badges');
    step('removed', { rows: 4, manualSearchStillWorks: true });

    // ---- Removed watch stays removed after a reload (row deleted from SQLite) ----
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#nav-tabs', { timeout: 12000 });
    await nav(page, 'locator');
    await page.waitForSelector('#loc-watch-btn', { timeout: 10000 });
    await page.waitForTimeout(1000);
    if ((await watchText()) !== '') throw new Error('removed watch must not be restored after reload');
    if (await page.locator('#loc-table').count() !== 0) throw new Error('removed watch findings restored after reload');
    if (await page.locator('#loc-text').inputValue() !== '') throw new Error('removed watch query should not be restored after reload');
    step('removalPersists', { rows: 0, watchBar: '' });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('LOCATOR WATCH SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '88-locator-watch-failure.png') }); } catch (_) {}
  } finally { await browser.close(); try { origin.close(); } catch (_) {} }
  fs.writeFileSync(path.join(SHOT_DIR, 'locator-watch-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
