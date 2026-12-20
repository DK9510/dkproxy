// Repeater groups smoke: colored/persisted tab groups (set from the tab context menu, R79 P5),
// and the two group send modes in the Send ▾ menu ("Send group in sequence (separate
// connections)" and "Send group in parallel (single-packet attack)").
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __dlg = require('./lib/app-dialog.cjs'); // R79 P10 in-app dialogs
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.ORIGIN_PORT || 19305);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(200); }
// R79 P5: groups come from the tab context menu (Add to group “X” / Add to a new group…).
// R79 P6: the tab's groups moved into the "Add tab to group ▸" flyout (Burp's tab context menu).
// R79 P7: the tab's groups live in the nested "Add tab to group" menu (#ctx-menu-sub).
async function openGroupFlyout(page) {
  if (await page.locator('#ctx-tab-group-open').count() !== 1) throw new Error('tab context menu has no "Add tab to group" item');
  await page.locator('#ctx-tab-group-open').click();
  await page.waitForSelector('#ctx-menu-sub:not([hidden])', { timeout: 4000 });
}
async function setGroup(page, group) {
  await page.locator('#repeater-tabs .rtab.active').click({ button: 'right' });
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
async function sendMode(page, id) {
  await page.locator('#rp-send-menu').click();
  await page.waitForSelector('#rp-send-dropdown:not([hidden])', { timeout: 5000 });
  await page.locator('#' + id).click();
}
async function fillTab(page, reqPath, group) {
  await page.locator('#rp-host').fill('127.0.0.1');
  await page.locator('#rp-port').fill(String(ORIGIN_PORT));
  await page.locator('#rp-scheme').selectOption('http');
  const ta = page.locator('#rp-grid .msg-pane').first().locator('textarea.msg-textarea');
  await ta.waitFor({ timeout: 8000 });
  await ta.fill(`GET ${reqPath} HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\n\n`);
  await page.waitForTimeout(120);
  if (group) await setGroup(page, group);
}
async function sendAndWait(page) {
  await page.locator('#rp-send').click();
  await page.waitForFunction(() => /200/.test(document.querySelector('#rp-status')?.textContent || ''), null, { timeout: 12000 });
}
(async () => {
  const originLog = [];
  const origin = http.createServer((req, res) => {
    originLog.push(req.url);
    const delay = (req.url === '/group/a' || req.url === '/group/b') ? 350 : 0;
    setTimeout(() => { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('group origin ' + req.url); }, delay);
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  await __dlg.install(page);
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'groups-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await nav(page, 'repeater');
    await page.waitForSelector('#rp-host', { timeout: 10000 });

    // tab 1: /group/a in group Alpha
    await fillTab(page, '/group/a', 'Alpha');
    await sendAndWait(page);
    // tab 2: /group/b in group Alpha
    await page.locator('#rtab-add').click();
    await page.waitForSelector('#rp-host', { timeout: 6000 });
    await fillTab(page, '/group/b', 'Alpha');
    await sendAndWait(page);
    // tab 3: /group/c in group Beta
    await page.locator('#rtab-add').click();
    await page.waitForSelector('#rp-host', { timeout: 6000 });
    await fillTab(page, '/group/c', 'Beta');
    await sendAndWait(page);
    await page.waitForTimeout(400);
    const tabCount = await page.locator('#repeater-tabs .rtab').count();
    const alphaTabs = await page.locator('#repeater-tabs .rtab[title*="group Alpha"]').count();
    const betaTabs = await page.locator('#repeater-tabs .rtab[title*="group Beta"]').count();
    const groupDots = await page.locator('#repeater-tabs .rtab-dot').count();
    if (tabCount !== 3 || alphaTabs !== 2 || betaTabs !== 1 || groupDots < 3) throw new Error(`group tabs wrong: tabs=${tabCount} alpha=${alphaTabs} beta=${betaTabs} dots=${groupDots}`);
    step('groupsCreated', { tabCount, alphaTabs, betaTabs, groupDots });

    // select /group/a tab (group Alpha) and send group in sequence (separate connections)
    // R79 P7: tabs keep their numeric default names, so select the group's first tab by position.
    await page.locator('#repeater-tabs .rtab').first().click();
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(SHOT_DIR, '15-repeater-groups.png') });
    const beforeSeq = originLog.length;
    const seqStart = Date.now();
    await sendMode(page, 'rp-send-group-seq');
    await page.waitForFunction(() => document.querySelector('#toast')?.textContent.includes('2/2 sent (sequence)'), null, { timeout: 12000 });
    const seqMs = Date.now() - seqStart;
    const seqLog = originLog.slice(beforeSeq);
    if (seqLog.join(',') !== '/group/a,/group/b') throw new Error('sequence order wrong: ' + seqLog.join(','));
    if (seqMs < 600) throw new Error('sequence group send finished too fast to be sequential: ' + seqMs + 'ms');
    step('groupSequence', { ms: seqMs, order: seqLog });

    // send group in parallel (single-packet attack option in the Send menu)
    await page.waitForTimeout(250);
    const beforePar = originLog.length;
    const parStart = Date.now();
    await sendMode(page, 'rp-send-group-par');
    await page.waitForFunction(() => document.querySelector('#toast')?.textContent.includes('2/2 sent (parallel)'), null, { timeout: 12000 });
    const parMs = Date.now() - parStart;
    const parLog = originLog.slice(beforePar);
    if (parLog.length !== 2 || !parLog.includes('/group/a') || !parLog.includes('/group/b')) throw new Error('parallel group results wrong: ' + parLog.join(','));
    if (!(parMs < seqMs)) throw new Error(`parallel (${parMs}ms) should be faster than sequence (${seqMs}ms)`);
    step('groupParallel', { ms: parMs, order: parLog });

    // reload: groups/tabs persist
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    await nav(page, 'repeater');
    await page.waitForSelector('#repeater-tabs .rtab', { timeout: 12000 });
    const tabsAfter = await page.locator('#repeater-tabs .rtab').count();
    const alphaAfter = await page.locator('#repeater-tabs .rtab[title*="group Alpha"]').count();
    if (tabsAfter !== 3 || alphaAfter !== 2) throw new Error(`groups not persisted: tabs=${tabsAfter} alpha=${alphaAfter}`);
    // R79 P7: tabs keep their numeric default names, so select the group's first tab by position.
    await page.locator('#repeater-tabs .rtab').first().click();
    await page.waitForTimeout(400);
    await page.locator('#repeater-tabs .rtab.active').click({ button: 'right' });
    await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 5000 });
    await openGroupFlyout(page);
    const ctx = (await page.locator('#ctx-menu-sub').innerText()).replace(/\s+/g, ' ');
    const ticked = (await page.locator('#ctx-menu-sub button[data-sub-act="set-group:Alpha"] .ctx-check').innerText()).trim();
    await page.keyboard.press('Escape');
    if (!/Alpha/.test(ctx) || !/Remove from group/.test(ctx)) throw new Error('persisted tab group not shown in the "Add tab to group" flyout: ' + ctx.slice(-260));
    if (ticked !== '✓') throw new Error('the tab’s persisted group should be ticked, got ' + JSON.stringify(ticked));
    step('reloadPersistence', { tabs: tabsAfter, alphaTabs: alphaAfter, group: 'Alpha', ticked });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('GROUPS SMOKE FAILED:', results.failure);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '95-groups-failure.png') }); } catch (_) {}
  } finally { await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'repeater-groups-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
