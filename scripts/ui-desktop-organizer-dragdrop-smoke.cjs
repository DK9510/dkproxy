// Organizer drag/drop smoke (R78 C6): drag a row — or the checked set — onto a collection.
//
// Proves, through the real UI:
//   1. dragging ONE row onto a collection moves just that item there
//   2. checking several rows and dragging one of them moves the whole checked set
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __dlg = require('./lib/app-dialog.cjs'); // R79 P10 in-app dialogs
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
function sendViaProxy(proxy, target) {
  return new Promise((resolve, reject) => {
    const u = new URL(target);
    const req = http.request({ host: proxy.host, port: proxy.port, method: 'GET', path: target, headers: { Host: u.host, Connection: 'close' }, timeout: 12000 }, (res) => {
      let b = ''; res.on('data', (d) => b += d); res.on('end', () => resolve({ status: res.statusCode, body: b }));
    });
    req.on('error', reject); req.setTimeout(12000, () => req.destroy(new Error('timeout'))); req.end();
  });
}
async function toastWait(page, re, timeout = 8000) {
  await page.waitForFunction((src) => new RegExp(src).test(document.querySelector('#toast')?.textContent || ''), re, { timeout });
}
(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const originPort = await freePort();
  const origin = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('drag origin ' + req.url);
  });
  await new Promise((r) => origin.listen(originPort, '127.0.0.1', r));
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  await __dlg.install(page);
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  const projectName = 'orgdrag-' + Date.now();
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

    for (const p of ['/d1', '/d2', '/d3']) {
      await sendViaProxy(proxy, `http://127.0.0.1:${originPort}${p}`);
      await page.waitForTimeout(350);
    }
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 10000 });
    await page.waitForFunction(() => document.querySelectorAll('#history-table tbody tr').length >= 3, null, { timeout: 10000 });
    for (const p of ['/d1', '/d2', '/d3']) {
      await page.locator('#history-table tbody tr').filter({ hasText: p }).first().click();
      await flowCtx(page, 'organizer');
      await page.waitForTimeout(300);
    }

    await nav(page, 'organizer');
    await page.waitForSelector('#organizer-table tbody tr', { timeout: 10000 });
    await page.waitForFunction(() => document.querySelectorAll('#organizer-table tbody tr').length >= 3, null, { timeout: 8000 });

    // a collection to drop onto (the sidebar lists existing collections only)
    await __dlg.plan(page, { accept: true, value: 'Findings' });
    await page.locator('#org-new-col').click();
    await page.waitForFunction(() => /Findings/.test(document.querySelector('#org-collections')?.innerText || ''), null, { timeout: 8000 });
    await page.locator('#org-collections').getByText('Inbox', { exact: true }).first().click();
    await page.waitForFunction(() => document.querySelectorAll('#organizer-table tbody tr').length >= 3, null, { timeout: 8000 });

    // 1) drag ONE unchecked row onto the collection
    const rows = page.locator('#organizer-table tbody tr');
    if ((await rows.count()) < 3) throw new Error('expected 3 organizer rows before dragging');
    const firstPath = (/\/(d\d)/.exec((await rows.nth(0).innerText()).replace(/\s+/g, ' ')) || [])[0] || '';
    await rows.nth(0).dragTo(page.locator('.org-col-item[data-col="Findings"]'));
    await toastWait(page, 'Moved 1 item\\(s\\) to Findings');
    await page.waitForFunction(() => document.querySelectorAll('#organizer-table tbody tr').length === 2, null, { timeout: 8000 });
    step('dragOneRow', { dragged: firstPath, toast: 'Moved 1 item(s) to Findings', inboxRows: await rows.count() });

    // 2) check both remaining rows and drag one of them -> the whole checked set moves
    const boxes = page.locator('#organizer-table .org-check');
    await boxes.nth(0).check();
    await boxes.nth(1).check();
    await rows.nth(0).dragTo(page.locator('.org-col-item[data-col="Findings"]'));
    await toastWait(page, 'Moved 2 item\\(s\\) to Findings');
    await page.waitForTimeout(600);
    await page.locator('#org-collections').getByText('Findings', { exact: true }).first().click();
    await page.waitForFunction(() => document.querySelectorAll('#organizer-table tbody tr').length === 3, null, { timeout: 8000 });
    const droppedText = (await page.locator('#organizer-table tbody').innerText()).replace(/\s+/g, ' ');
    for (const p of ['/d1', '/d2', '/d3']) if (!droppedText.includes(p)) throw new Error('Findings is missing ' + p + ': ' + droppedText.slice(0, 200));
    step('dragCheckedSet', { toast: 'Moved 2 item(s) to Findings', findingsRows: await rows.count() });
    await page.screenshot({ path: path.join(SHOT_DIR, 'r78c6-org-dragdrop.png') });
  } catch (e) {
    results.errors.push(String(e && e.message || e));
    console.error('R78 C6 ORGANIZER DRAG/DROP SMOKE FAILED: ' + (e && e.message || e));
    await page.screenshot({ path: path.join(SHOT_DIR, 'r78c6-org-dragdrop-fail.png') }).catch(() => {});
    console.log('RESULT_JSON=' + JSON.stringify(results));
    await browser.close(); origin.close();
    process.exit(1);
  }
  console.log('RESULT_JSON=' + JSON.stringify(results));
  await browser.close(); origin.close();
  process.exit(0);
})();

// R79: the Proxy detail toolbar buttons moved into the flow row context menu. Open that menu on the
// selected (or first) history row and click the action.
async function flowCtx(page, act) {
  const sel = page.locator('#history-table tbody tr.selected').first();
  const row = (await sel.count()) ? sel : page.locator('#history-table tbody tr').first();
  await row.click({ button: 'right' });
  await page.waitForSelector(`#ctx-menu:not([hidden]) button[data-act="${act}"]`, { timeout: 6000 });
  await page.locator(`#ctx-menu button[data-act="${act}"]`).click();
  await page.waitForTimeout(350);
}
