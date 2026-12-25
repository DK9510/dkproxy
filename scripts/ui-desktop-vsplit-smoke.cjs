// R79 vertical-slider smoke: a draggable horizontal handle between the flow table and the
// Request/Response panes in HTTP history, Logger and the Intruder attack-results popup.
// Drag down/up resizes the split, the ratio persists in localStorage, double-click resets it.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __pane = require('./lib/intruder-pane.cjs'); // R79 P13 side panels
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
async function dragSplitter(page, sel, dy) {
  const box = await page.locator(sel).boundingBox();
  if (!box) throw new Error('splitter not visible: ' + sel);
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  for (let i = 1; i <= 5; i++) await page.mouse.move(cx, cy + (dy * i) / 5);
  await page.mouse.up();
  await page.waitForTimeout(200);
}
async function paneHeights(page, layoutSel) {
  return page.evaluate((sel) => {
    const box = document.querySelector(sel);
    const kids = Array.from(box.children).filter((el) => !el.classList.contains('v-splitter'));
    return { top: Math.round(kids[0].getBoundingClientRect().height), bottom: Math.round(kids[1].getBoundingClientRect().height), box: Math.round(box.getBoundingClientRect().height) };
  }, layoutSel);
}
(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const originPort = await freePort();
  const origin = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('vsplit origin body ' + req.url);
  });
  await new Promise((r) => origin.listen(originPort, '127.0.0.1', r));
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'vsplit-' + Date.now();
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
    await sendViaProxy(proxy, `http://127.0.0.1:${originPort}/vsplit-one`);
    await sendViaProxy(proxy, `http://127.0.0.1:${originPort}/vsplit-two`);
    await page.waitForTimeout(500);

    // ---- HTTP history ----
    await nav(page, 'proxy');
    if (await page.locator('.subtab[data-sub="history"]').count()) await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 12000 });
    await page.locator('#history-table tbody tr').first().click();
    await page.waitForSelector('#history-detail .msg-pane', { timeout: 8000 });
    const hs = page.locator('#history-layout .v-splitter');
    if (await hs.count() !== 1) throw new Error('history layout should have one .v-splitter');
    if ((await hs.getAttribute('role')) !== 'separator' || (await hs.getAttribute('aria-orientation')) !== 'horizontal') throw new Error('history splitter is not a horizontal separator');
    const order = await page.evaluate(() => Array.from(document.querySelector('#history-layout').children).map((e) => e.className.split(' ')[0]));
    if (order.join('|') !== 'history-top|v-splitter|history-bottom') throw new Error('history splitter is not between the table and the detail panes: ' + order.join('|'));
    const h0 = await paneHeights(page, '#history-layout');
    await dragSplitter(page, '#history-layout .v-splitter', -140);
    const h1 = await paneHeights(page, '#history-layout');
    if (!(h1.top < h0.top - 80)) throw new Error(`dragging the history splitter up should shrink the table: ${JSON.stringify({ h0, h1 })}`);
    const saved = await page.evaluate(() => localStorage.getItem('dkproxy.vsplit.history'));
    if (!saved || !(parseFloat(saved) > 0.14 && parseFloat(saved) < 0.86)) throw new Error('history split ratio was not persisted: ' + saved);
    step('historyDrag', { before: h0, after: h1, saved: Number(saved) });
    await page.locator('#history-layout .v-splitter').dblclick();
    await page.waitForTimeout(200);
    const h2 = await paneHeights(page, '#history-layout');
    const ratio2 = h2.top / (h2.box - 9);
    if (!(ratio2 > 0.38 && ratio2 < 0.52)) throw new Error('double-click should reset the history split to ~45%: ' + JSON.stringify({ h2, ratio2 }));
    step('historyReset', { after: h2, ratio: Number(ratio2.toFixed(3)) });

    // ---- Logger ----
    await nav(page, 'logger');
    await page.waitForSelector('#logger-table tbody tr', { timeout: 12000 }).catch(() => {});
    await page.waitForTimeout(500);
    const ls = page.locator('#lg-layout .v-splitter');
    if (await ls.count() !== 1) throw new Error('logger layout should have one .v-splitter');
    const l0 = await paneHeights(page, '#lg-layout');
    await dragSplitter(page, '#lg-layout .v-splitter', 90);
    const l1 = await paneHeights(page, '#lg-layout');
    if (!(l1.top > l0.top + 40)) throw new Error(`dragging the logger splitter down should grow the table: ${JSON.stringify({ l0, l1 })}`);
    step('loggerDrag', { before: l0, after: l1 });

    // ---- Intruder attack-results popup ----
    await nav(page, 'intruder');
    await page.waitForSelector('#it-host', { timeout: 10000 });
    await page.locator('#it-host').fill('127.0.0.1');
    await page.locator('#it-port').fill(String(originPort));
    await page.locator('#it-scheme').selectOption('http');
    const ta = page.locator('#it-grid textarea.msg-textarea').first();
    await ta.waitFor({ timeout: 8000 });
    await ta.fill('GET /vsplit-it/~x~ HTTP/1.1\nHost: 127.0.0.1\nAccept: text/plain\n\n');
    await page.waitForTimeout(200);
    await __pane.showPane(page, 'payloads');
    await page.locator('.pset-values').first().fill('a\nb');
    await __pane.showPane(page, 'settings');
    await page.locator('#it-concurrency').fill('1');
    if (!(await page.locator('#it-record').isChecked())) await page.locator('#it-record').check();
    await page.locator('#it-start').click();
    await page.waitForFunction(() => document.querySelectorAll('#intruder-table tbody tr').length === 3, null, { timeout: 15000 });
    await page.waitForTimeout(400);
    if (!(await page.locator('#it-result-popup #it-results-body .v-splitter').count())) throw new Error('intruder results popup is missing the vertical splitter');
    const i0 = await paneHeights(page, '#it-results-body');
    await dragSplitter(page, '#it-results-body .v-splitter', 70);
    const i1 = await paneHeights(page, '#it-results-body');
    if (!(i1.top > i0.top + 30)) throw new Error(`dragging the intruder results splitter down should grow the results table: ${JSON.stringify({ i0, i1 })}`);
    step('intruderDrag', { before: i0, after: i1 });

    // ---- Organizer / Target: the request-response table also carries the slider ----
    await page.locator('#it-popup-close').click().catch(() => {});
    await page.waitForTimeout(200);
    await nav(page, 'organizer');
    await page.waitForTimeout(600);
    if (!(await page.locator('.org-main > .v-splitter').count())) throw new Error('Organizer is missing the vertical splitter between the table and the request/response pane');
    const o0 = await page.evaluate(() => {
      const main = document.querySelector('.org-main');
      const t = main.querySelector('#org-table-wrap'), d = main.querySelector('.org-detail-wrap');
      return { top: Math.round(t.getBoundingClientRect().height), bottom: Math.round(d.getBoundingClientRect().height) };
    });
    await dragSplitter(page, '.org-main > .v-splitter', -60);
    const o1 = await page.evaluate(() => {
      const main = document.querySelector('.org-main');
      const t = main.querySelector('#org-table-wrap'), d = main.querySelector('.org-detail-wrap');
      return { top: Math.round(t.getBoundingClientRect().height), bottom: Math.round(d.getBoundingClientRect().height) };
    });
    if (!(o1.top < o0.top - 30)) throw new Error('dragging the Organizer splitter should shrink its table: ' + JSON.stringify({ o0, o1 }));
    step('organizerDrag', { before: o0, after: o1 });
    await nav(page, 'target');
    await page.waitForTimeout(600);
    if (!(await page.locator('.target-layout > .v-splitter').count())) throw new Error('Target is missing the vertical splitter between Contents and the request/response pane');
    const g0 = await page.evaluate(() => Math.round(document.querySelector('.target-main-row').getBoundingClientRect().height));
    await dragSplitter(page, '.target-layout > .v-splitter', -50);
    const g1 = await page.evaluate(() => Math.round(document.querySelector('.target-main-row').getBoundingClientRect().height));
    if (!(g1 < g0 - 25)) throw new Error(`dragging the Target splitter should shrink the contents table: ${g0} -> ${g1}`);
    step('targetDrag', { before: g0, after: g1 });

    if (results.errors.length) throw new Error('page errors: ' + results.errors.join(' | '));
    console.log('RESULT_JSON=' + JSON.stringify({ ok: true, steps: Object.keys(results.steps), errors: results.errors }));
    await browser.close();
    origin.close();
    process.exit(0);
  } catch (e) {
    console.error('VSPLIT SMOKE FAILED: ' + e.message);
    console.log('RESULT_JSON=' + JSON.stringify({ ok: false, failure: e.message, steps: Object.keys(results.steps), errors: results.errors }));
    if (typeof page !== 'undefined' && page) await page.screenshot({ path: path.join(SHOT_DIR, 'r79-vsplit-fail.png') }).catch(() => {});
    try { await browser.close(); } catch (_) {}
    try { origin.close(); } catch (_) {}
    process.exit(1);
  }
})();
