// C6 remainder smoke: Organizer bulk move, Comparer diff export, WebSocket opcode/edited filters.
//
// Proves, through the real UI:
//   1. checking several Organizer items and clicking "Move checked" moves exactly those items into
//      the chosen collection (the collection is created if new, and the items show up there)
//   2. the Comparer has an "Export diff" action wired to the export binding
//   3. the WebSockets view has opcode (text/binary) and "Edited only" filters and the summary
//      reflects them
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
(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const originPort = await freePort();
  const origin = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('c6 remainder origin body ' + req.url);
  });
  await new Promise((r) => origin.listen(originPort, '127.0.0.1', r));
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  await __dlg.install(page);
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  const projectName = 'c6b-' + Date.now();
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

    // ---- capture three flows, send each to Organizer ----
    for (const p of ['/one', '/two', '/three']) {
      await sendViaProxy(proxy, `http://127.0.0.1:${originPort}${p}`);
      await page.waitForTimeout(350);
    }
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 10000 });
    await page.waitForFunction(() => document.querySelectorAll('#history-table tbody tr').length >= 3, null, { timeout: 10000 });
    for (const p of ['/one', '/two', '/three']) {
      await page.locator('#history-table tbody tr').filter({ hasText: p }).first().click();
      await flowCtx(page, 'organizer');
      await page.waitForTimeout(300);
    }

    // ---- Organizer: bulk move two items into a new collection ----
    await nav(page, 'organizer');
    await page.waitForSelector('#organizer-table tbody tr', { timeout: 10000 });
    await page.waitForFunction(() => document.querySelectorAll('#organizer-table tbody tr').length >= 3, null, { timeout: 8000 });
    // the move target lists EXISTING collections — create "Findings" the way a user would first
    await __dlg.plan(page, { accept: true, value: 'Findings' });
    await page.locator('#org-new-col').click();
    await page.waitForFunction(() => /Findings/.test(document.querySelector('#org-collections')?.innerText || ''), null, { timeout: 8000 });
    // creating a collection selects it (empty) — go back to Inbox where the 3 items are
    await page.locator('#org-collections').getByText('Inbox', { exact: true }).first().click();
    await page.waitForFunction(() => document.querySelectorAll('#organizer-table tbody tr').length >= 3, null, { timeout: 8000 });
    const boxes = page.locator('#organizer-table .org-check');
    if (await boxes.count() < 3) throw new Error('organizer table has no selection checkboxes');
    // remember which two rows are checked — the table order is not the capture order
    const checkedPaths = [];
    for (const i of [0, 1]) {
      const rowText = (await page.locator('#organizer-table tbody tr').nth(i).innerText()).replace(/\s+/g, ' ');
      checkedPaths.push((/\/[a-z]+/.exec(rowText) || [''])[0]);
      await boxes.nth(i).check();
    }
    const moveBtn = page.locator('#org-move');
    if (await moveBtn.isDisabled()) throw new Error('Move checked should be enabled with 2 items checked');
    const label = (await moveBtn.innerText()).trim();
    if (!/\(2\)/.test(label)) throw new Error('Move checked label should show the count: ' + label);
    await page.locator('#org-move-target').selectOption('Findings');
    await moveBtn.click();
    await page.waitForFunction(() => /Moved 2 item\(s\) to Findings/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 8000 });
    await page.waitForTimeout(400);
    // switch to the new collection: the two moved items are there
    await page.locator('#org-collections').getByText('Findings', { exact: true }).first().click();
    await page.waitForFunction(() => document.querySelectorAll('#organizer-table tbody tr').length === 2, null, { timeout: 8000 });
    const findingsRows = (await page.locator('#organizer-table tbody').innerText()).replace(/\s+/g, ' ');
    for (const p of checkedPaths) if (p && !findingsRows.includes(p)) throw new Error(`Findings collection is missing the moved item ${p}: ` + findingsRows.slice(0, 160));
    step('organizerBulkMove', { moveLabel: label, toast: 'Moved 2 item(s) to Findings', movedPaths: checkedPaths, findingsRows: await page.locator('#organizer-table tbody tr').count() });

    // ---- Comparer export action ----
    await nav(page, 'comparer');
    await page.waitForSelector('#cmp-export', { timeout: 10000 });
    await page.locator('#cmp-left').fill('a=1\nb=2');
    await page.locator('#cmp-right').fill('a=1\nb=3');
    await page.locator('#cmp-run').click();
    await page.waitForTimeout(600);
    const errorsBefore = results.errors.length;
    await page.locator('#cmp-export').click();
    await page.waitForTimeout(900);
    const toastText = ((await page.locator('#toast').innerText().catch(() => '')) || '').trim();
    // Headless (server mode) the native save dialog returns an empty path, which the app treats as a
    // cancel — so the observable proof here is: the button is wired, the click raises no page error,
    // and the diff is still rendered. The report content itself is covered by Go tests
    // (comparer_export_test.go).
    if (results.errors.length > errorsBefore) throw new Error('clicking Export diff raised a page error: ' + results.errors.slice(errorsBefore).join(' | '));
    const diffStillThere = (await page.locator('#cmp-result').innerText()).length > 0;
    if (!diffStillThere) throw new Error('the comparison result disappeared after clicking Export diff');
    step('comparerExport', { buttonPresent: true, pageErrors: results.errors.length - errorsBefore, dialogNote: 'native save dialog returns empty in headless server mode (treated as cancel)', toast: toastText.slice(0, 90) });

    // ---- WebSocket filters ----
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="websockets"]').click();
    await page.waitForSelector('#ws-opcode', { timeout: 10000 });
    if (!(await page.locator('#ws-edited-only').count())) throw new Error('Edited only filter missing');
    await page.locator('#ws-opcode').selectOption('binary');
    await page.waitForTimeout(250);
    let sum = (await page.locator('#ws-summary').innerText()).replace(/\s+/g, ' ');
    if (!/type binary/.test(sum)) throw new Error('summary does not reflect the opcode filter: ' + sum);
    await page.locator('#ws-edited-only').check();
    await page.waitForTimeout(250);
    sum = (await page.locator('#ws-summary').innerText()).replace(/\s+/g, ' ');
    if (!/edited only/.test(sum)) throw new Error('summary does not reflect the edited filter: ' + sum);
    await page.locator('#ws-opcode').selectOption('text');
    await page.waitForTimeout(200);
    sum = (await page.locator('#ws-summary').innerText()).replace(/\s+/g, ' ');
    if (!/type text/.test(sum)) throw new Error('opcode filter switch not reflected: ' + sum);
    step('wsFilters', { opcodeOptions: await page.locator('#ws-opcode option').evaluateAll((os) => os.map((o) => o.value)), summary: sum.slice(0, 160) });
    await page.screenshot({ path: path.join(SHOT_DIR, 'r78c6b-remainder.png') });
  } catch (e) {
    results.errors.push(String(e && e.message || e));
    console.error('R78 C6 REMAINDER SMOKE FAILED: ' + (e && e.message || e));
    await page.screenshot({ path: path.join(SHOT_DIR, 'r78c6b-fail.png') }).catch(() => {});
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
