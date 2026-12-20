// Organizer collection rename/delete smoke (clone R19): rename a user collection (items move
// with it), case-insensitive conflict refused, delete moves items to Inbox, Inbox cannot be
// edited/deleted; state persists across reload.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __dlg = require('./lib/app-dialog.cjs'); // R79 P10 in-app dialogs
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
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('organizer collection edit origin body for ' + req.url);
  });
  await new Promise((r) => origin.listen(originPort, '127.0.0.1', r));
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  await __dlg.install(page);
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  // The conflict test deliberately triggers a Wails 422 (Go error) — the UI shows the toast; ignore that transport log.
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource.*422/.test(m.text())) { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'org-col-edit-' + Date.now();
  const colNames = async () => (await page.locator('.org-col-item .org-col-name').allInnerTexts()).map((s) => s.trim());
  const rowCount = () => page.locator('#organizer-table tbody tr').count();
  const toastText = async () => (await page.locator('#toast').innerText().catch(() => '')).replace(/\s+/g, ' ');
  const waitRows = async (n) => { await page.waitForFunction((k) => document.querySelectorAll('#organizer-table tbody tr').length === k, n, { timeout: 8000 }); };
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
    for (const p of ['/one', '/two']) {
      const r = await sendViaProxy(proxy, `http://127.0.0.1:${originPort}${p}`);
      if (r.status !== 200) throw new Error('origin through proxy failed: ' + r.status);
    }
    await page.waitForTimeout(700);
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 12000 });
    await page.waitForFunction(() => document.querySelectorAll('#history-table tbody tr').length >= 2, null, { timeout: 8000 });
    for (let i = 0; i < 2; i++) {
      await page.locator('#history-table tbody tr').nth(i).click();
      await flowCtx(page, 'organizer');
      await page.waitForTimeout(450);
    }
    await nav(page, 'organizer');
    await page.waitForSelector('#organizer-table tbody tr', { timeout: 10000 });
    await waitRows(2);

    // Create two user collections.
    await __dlg.plan(page, { accept: true, value: 'Follow-up' });
    await page.locator('#org-new-col').click();
    await page.waitForSelector('.org-col-item[data-col="Follow-up"]', { timeout: 6000 });
    await __dlg.plan(page, { accept: true, value: 'Engagement' });
    await page.locator('#org-new-col').click();
    await page.waitForSelector('.org-col-item[data-col="Engagement"]', { timeout: 6000 });
    let cols = await colNames();
    if (!cols.includes('Follow-up') || !cols.includes('Engagement') || !cols.includes('Inbox')) throw new Error('collections after create wrong: ' + JSON.stringify(cols));

    // Move one Inbox item to Follow-up and the other to Engagement.
    await page.locator('.org-col-item[data-col="Inbox"]').click();
    await waitRows(2);
    await page.locator('#organizer-table tbody tr').first().click();
    await page.waitForSelector('#org-item-save', { timeout: 8000 });
    await page.locator('#org-item-collection').selectOption('Follow-up');
    await page.locator('#org-item-save').click();
    await page.waitForTimeout(600);
    if (await rowCount() !== 1) throw new Error('Inbox should have 1 item left after moving the first');
    await page.locator('#organizer-table tbody tr').first().click();
    await page.waitForSelector('#org-item-save', { timeout: 8000 });
    await page.locator('#org-item-collection').selectOption('Engagement');
    await page.locator('#org-item-save').click();
    await page.waitForTimeout(600);
    await page.waitForFunction(() => document.querySelectorAll('#organizer-table tbody tr').length === 0, null, { timeout: 6000 });
    step('movedItems', { inbox: 0, collections: await colNames() });

    // ---- rename Follow-up → Triage (items follow the name) ----
    await __dlg.plan(page, { accept: true, value: 'Triage' });
    await page.locator('.org-col-item[data-col="Follow-up"] .org-col-act[data-col-act="rename"]').click();
    await page.waitForSelector('.org-col-item[data-col="Triage"]', { timeout: 8000 });
    cols = await colNames();
    if (cols.includes('Follow-up') || !cols.includes('Triage') || !cols.includes('Engagement') || !cols.includes('Inbox')) throw new Error('rename list wrong: ' + JSON.stringify(cols));
    await page.locator('.org-col-item[data-col="Triage"]').click();
    await waitRows(1);
    const triageRow = (await page.locator('#organizer-table tbody').innerText()).replace(/\s+/g, ' ');
    if (!/\/one|\/two/.test(triageRow)) throw new Error('renamed collection lost its item: ' + triageRow.slice(0, 160));
    step('renamed', { collections: cols, rows: await rowCount(), row: triageRow.slice(0, 90) });
    await page.screenshot({ path: path.join(SHOT_DIR, '96-organizer-collection-edit.png') });

    // ---- conflict refused (case-insensitive) ----
    await __dlg.plan(page, { accept: true, value: 'ENGAGEMENT' });
    await page.locator('.org-col-item[data-col="Triage"] .org-col-act[data-col-act="rename"]').click();
    await page.waitForFunction(() => /already exists/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 6000 });
    cols = await colNames();
    if (!cols.includes('Triage') || cols.filter((c) => c.toLowerCase() === 'engagement').length !== 1) throw new Error('conflicting rename should leave collections unchanged: ' + JSON.stringify(cols));
    step('conflictRefused', { collections: cols, toast: (await toastText()).slice(0, 80) });

    // ---- delete Triage: its item moves to Inbox ----
    await __dlg.plan(page, { accept: true });
    await page.locator('.org-col-item[data-col="Triage"] .org-col-act[data-col-act="delete"]').click();
    await page.waitForFunction(() => !document.querySelector('.org-col-item[data-col="Triage"]'), null, { timeout: 8000 });
    await page.waitForTimeout(500);
    cols = await colNames();
    if (cols.includes('Triage') || !cols.includes('Inbox') || !cols.includes('Engagement')) throw new Error('delete list wrong: ' + JSON.stringify(cols));
    await page.locator('.org-col-item[data-col="Inbox"]').click();
    await waitRows(1);
    const inboxRow = (await page.locator('#organizer-table tbody').innerText()).replace(/\s+/g, ' ');
    if (!/\/one|\/two/.test(inboxRow)) throw new Error('deleted collection item should be in Inbox: ' + inboxRow.slice(0, 160));
    step('deletedMovesToInbox', { collections: cols, inboxRows: await rowCount() });

    // No edit buttons on the built-in Inbox / All items rows.
    if (await page.locator('.org-col-item[data-col="Inbox"] .org-col-act').count() !== 0) throw new Error('Inbox should not have rename/delete buttons');
    if (await page.locator('.org-col-item[data-col="__all__"] .org-col-act').count() !== 0) throw new Error('All items should not have rename/delete buttons');

    // ---- persists across reload ----
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#nav-tabs', { timeout: 12000 });
    await nav(page, 'organizer');
    await page.waitForSelector('#organizer-table tbody tr', { timeout: 10000 });
    await page.waitForTimeout(400);
    cols = await colNames();
    if (cols.includes('Triage') || cols.includes('Follow-up') || !cols.includes('Inbox') || !cols.includes('Engagement')) throw new Error('collection edits did not persist: ' + JSON.stringify(cols));
    await page.locator('.org-col-item[data-col="Engagement"]').click();
    await waitRows(1);
    step('persistedAfterReload', { collections: cols, engagementRows: await rowCount() });

    // Delete the last user collection; only Inbox/All items remain and both items are in Inbox.
    await __dlg.plan(page, { accept: true });
    await page.locator('.org-col-item[data-col="Engagement"] .org-col-act[data-col-act="delete"]').click();
    await page.waitForFunction(() => !document.querySelector('.org-col-item[data-col="Engagement"]'), null, { timeout: 8000 });
    await page.waitForTimeout(500);
    await page.locator('.org-col-item[data-col="Inbox"]').click();
    await waitRows(2);
    step('deleteLastUserCollection', { collections: await colNames(), inboxRows: await rowCount() });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('ORGANIZER COLLECTION EDIT SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '98-organizer-collection-edit-failure.png') }); } catch (_) {}
  } finally { await browser.close(); try { origin.close(); } catch (_) {} }
  fs.writeFileSync(path.join(SHOT_DIR, 'organizer-collection-edit-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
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
