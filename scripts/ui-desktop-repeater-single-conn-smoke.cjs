// Repeater single-connection group smoke: 3 tabs in one group sent sequentially over ONE
// persistent HTTP/1.1 connection (server connection id + remote socket identical for all),
// each tab gets its response/history; mixed-target error toast with no requests; Logger rows.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __dlg = require('./lib/app-dialog.cjs'); // R79 P10 in-app dialogs
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.ORIGIN_PORT || 19327);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(200); }
async function setTitle(page, title) {
  await __dlg.plan(page, { accept: true, value: title });
  await page.locator('.rtab.active .rtab-title').dblclick();
  await page.waitForFunction((t) => (document.querySelector('.rtab.active .rtab-title')?.textContent || '') === t, title, { timeout: 6000 });
  await page.waitForTimeout(250);
}
// R79 P5: groups are set from the tab context menu; the group sends live in the Send ▾ menu.
// R79 P6: the tab's groups moved into the "Add tab to group ▸" flyout (Burp's tab context menu).
// R79 P7: the tab's groups live in the nested "Add tab to group" menu (#ctx-menu-sub).
async function openGroupFlyout(page) {
  if (await page.locator('#ctx-tab-group-open').count() !== 1) throw new Error('tab context menu has no "Add tab to group" item');
  await page.locator('#ctx-tab-group-open').click();
  await page.waitForSelector('#ctx-menu-sub:not([hidden])', { timeout: 4000 });
}
async function setGroup(page, group) {
  await page.locator('.rtab.active').click({ button: 'right' });
  await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 5000 });
  await openGroupFlyout(page);
  const existing = page.locator(`#ctx-menu-sub button[data-sub-act="set-group:${group}"]`);
  if (await existing.count()) await existing.first().click();
  else {
    await __dlg.plan(page, { accept: true, value: group });
    await page.locator('#ctx-menu-sub button[data-sub-act="set-group:__new__"]').click();
  }
  await page.waitForTimeout(350);
}
async function sendGroupMode(page, id) {
  await page.locator('#rp-send-menu').click();
  await page.waitForSelector('#rp-send-dropdown:not([hidden])', { timeout: 5000 });
  await page.locator('#' + id).click();
}
async function setReq(page, p) {
  const ta = page.locator('#rp-grid textarea.msg-textarea').first();
  await ta.waitFor({ timeout: 6000 });
  await ta.fill(`GET ${p} HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\nX-Tab: ${p}\n\n`);
  await page.waitForTimeout(200);
}
(async () => {
  const conns = [];
  const connOf = new WeakMap();
  const hits = [];
  let connSeq = 0;
  const origin = http.createServer((req, res) => {
    const cid = connOf.get(req.socket);
    hits.push({ path: req.url, conn: cid });
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('X-Conn', String(cid));
    res.end(`conn=${cid} path=${req.url}`);
  });
  origin.on('connection', (sock) => { connSeq++; connOf.set(sock, connSeq); conns.push(connSeq); });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  await __dlg.install(page);
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'single-conn-' + Date.now();
  const tabByTitle = (t) => page.locator('.rtab').filter({ hasText: t }).first();
  const respText = async () => page.locator('#rp-grid .msg-pane').nth(1).locator('textarea.msg-textarea').first().inputValue().catch(() => '');
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(500);
    await nav(page, 'repeater');
    await page.waitForSelector('#rp-host', { timeout: 10000 });
    if (await page.locator('#rp-send-group-single').count() !== 1) throw new Error('single-connection group button missing');
    if (!(await page.locator('#rp-send-group-single').isDisabled())) throw new Error('single-connection button should start disabled (no group)');
    // Tab One
    await page.locator('#rp-host').fill('127.0.0.1');
    await page.locator('#rp-port').fill(String(ORIGIN_PORT));
    await page.locator('#rp-scheme').selectOption('http');
    await setReq(page, '/one');
    await setTitle(page, 'One');
    await setGroup(page, 'single');
    // Tab Two
    await page.locator('#rtab-add').click();
    await page.waitForFunction(() => document.querySelectorAll('.rtab').length === 2, null, { timeout: 6000 });
    await page.waitForTimeout(200);
    await page.locator('#rp-host').fill('127.0.0.1'); await page.locator('#rp-port').fill(String(ORIGIN_PORT)); await page.locator('#rp-scheme').selectOption('http');
    await setReq(page, '/two'); await setTitle(page, 'Two'); await setGroup(page, 'single');
    // Tab Three
    await page.locator('#rtab-add').click();
    await page.waitForFunction(() => document.querySelectorAll('.rtab').length === 3, null, { timeout: 6000 });
    await page.waitForTimeout(200);
    await page.locator('#rp-host').fill('127.0.0.1'); await page.locator('#rp-port').fill(String(ORIGIN_PORT)); await page.locator('#rp-scheme').selectOption('http');
    await setReq(page, '/three'); await setTitle(page, 'Three'); await setGroup(page, 'single');
    if (await page.locator('#rp-send-group-single').isDisabled()) throw new Error('single-connection button should be enabled for grouped tabs');
    step('tabsReady', { tabs: await page.locator('.rtab .rtab-title').allInnerTexts(), group: 'single' });

    // ---- send group over a single connection ----
    await sendGroupMode(page, 'rp-send-group-single');
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('3/3 sent (single connection)'), null, { timeout: 15000 });
    await page.waitForFunction(() => document.querySelector('#rp-status')?.textContent.includes('200'), null, { timeout: 8000 });
    await page.waitForTimeout(300);
    if (hits.length !== 3 || conns.length !== 1) throw new Error(`expected 3 requests over 1 connection, got hits=${hits.length} conns=${conns.length}`);
    if (hits.map((h) => h.path).join(',') !== '/one,/two,/three') throw new Error('request order wrong: ' + JSON.stringify(hits));
    if (!hits.every((h) => h.conn === 1)) throw new Error('requests were not on the same server connection: ' + JSON.stringify(hits));
    // each tab shows its own response from connection 1
    for (const [title, pathName] of [['One', '/one'], ['Two', '/two'], ['Three', '/three']]) {
      await tabByTitle(title).click();
      await page.waitForFunction((t) => (document.querySelector('.rtab.active .rtab-title')?.textContent || '') === t, title, { timeout: 5000 });
      await page.waitForTimeout(300);
      const text = await respText();
      if (!text.includes(`conn=1 path=${pathName}`)) throw new Error(`tab ${title} response wrong: ${text.slice(0, 120)}`);
      const st = (await page.locator('#rp-status').innerText()).replace(/\s+/g, ' ');
      if (!st.includes('200')) throw new Error(`tab ${title} status wrong: ${st}`);
    }
    await tabByTitle('Two').click();
    await page.waitForTimeout(350);
    await page.screenshot({ path: path.join(SHOT_DIR, '48-repeater-single-connection.png') });
    await page.locator('#rp-hist-menu').click();
    await page.waitForSelector('#rp-hist-dropdown:not([hidden])', { timeout: 5000 });
    const histOpts = (await page.locator('#rp-hist-dropdown .rp-dd-item').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim());
    await page.keyboard.press('Escape');
    if (histOpts.length !== 1) throw new Error('per-tab history not recorded: ' + JSON.stringify(histOpts));
    step('singleConnectionGroup', { hits, serverConnections: conns.length, tabResponses: ['/one', '/two', '/three'], historyOptions: histOpts });

    // ---- mixed target rejected before any request ----
    await page.locator('#rp-port').fill(String(ORIGIN_PORT + 1));
    await page.waitForTimeout(150);
    await sendGroupMode(page, 'rp-send-group-single');
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('same scheme/host/port'), null, { timeout: 8000 });
    await page.waitForTimeout(350);
    if (hits.length !== 3 || conns.length !== 1) throw new Error('mixed-target send must not reach origin: ' + JSON.stringify({ hits: hits.length, conns: conns.length }));
    step('mixedTargetRejected', { toast: (await page.locator('#toast').innerText()).replace(/\s+/g, ' ').slice(0, 140) });
    await page.locator('#rp-port').fill(String(ORIGIN_PORT));
    await page.waitForTimeout(150);

    // ---- Logger shows 3 repeater flows ----
    await nav(page, 'logger');
    await page.waitForSelector('#logger-table tbody tr', { timeout: 10000 });
    const lgRows = await page.locator('#logger-table tbody tr').count();
    const lgText = (await page.locator('#logger-table tbody').innerText()).replace(/\s+/g, ' ');
    if (lgRows !== 3 || !lgText.includes('repeater') || !lgText.includes('/one') || !lgText.includes('/two') || !lgText.includes('/three')) throw new Error('Logger rows wrong: ' + lgRows + ' ' + lgText.slice(0, 200));
    step('loggerFlows', { rows: lgRows });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('SINGLE CONN SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '73-singleconn-failure.png') }); } catch (_) {}
  } finally { await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'repeater-single-conn-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
