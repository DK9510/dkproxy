// Collaborator smoke (R79 P17 layout): tab strip (Settings | 1 × | +), local listener in the
// Settings tab, payloads minted there land on the active payload tab, callbacks auto-polled into
// the tab's interaction table (# / Time / Type / Payload / Source IP address / Comment), detail
// tabs (Description | Request to Collaborator | Response from Collaborator), comment column,
// reload persistence, delete one + clear the tab, stop the listener.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __dlg = require('./lib/app-dialog.cjs'); // R79 P10 in-app dialogs
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const COLLAB_PORT = Number(process.env.COLLAB_PORT || 19334);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(250); }
async function settingsTab(page) {
  await page.locator('.collab-ctab-main').click();
  await page.waitForSelector('#collab-is', { timeout: 8000 });
  await page.waitForSelector('#collab-status', { timeout: 8000 });
}
async function payloadTab(page) {
  await page.locator('#collab-tabstrip .collab-ctab .collab-ctab-name').first().click();
  await page.waitForSelector('#collab-tabpane', { timeout: 8000 });
}
function sendCallback(target, method = 'GET', headers = {}, body = '') {
  return new Promise((resolve, reject) => {
    const u = new URL(target);
    const req = http.request({ host: u.hostname, port: u.port, method, path: u.pathname + u.search, headers: { Connection: 'close', ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}), ...headers }, timeout: 6000 }, (res) => {
      let b = ''; res.on('data', (d) => b += d); res.on('end', () => resolve({ status: res.statusCode, body: b }));
    });
    req.on('error', reject); req.setTimeout(6000, () => req.destroy(new Error('timeout'))); req.end(body || '');
  });
}
(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  await __dlg.install(page);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'collab-' + Date.now();
  const rows = async () => page.locator('#collab-table tbody tr').count();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(600);
    await nav(page, 'collaborator');
    await page.waitForSelector('#collab-tabstrip', { timeout: 10000 });

    // ---- P17: the tab strip shows Settings + an auto-created payload tab "1" and a "+" ----
    const tabNames = await page.locator('#collab-tabstrip .collab-ctab .collab-ctab-name').allInnerTexts();
    if (JSON.stringify(tabNames) !== JSON.stringify(['1'])) throw new Error('expected one auto-created tab "1": ' + JSON.stringify(tabNames));
    if (!(await page.locator('#collab-tabstrip .collab-ctab-main').innerText()).includes('Settings')) throw new Error('Settings main tab missing');
    if (await page.locator('#collab-tab-add').count() !== 1) throw new Error('+ add-tab button missing');
    const tbBtns = await page.locator('#collab-toolbar .btn').allInnerTexts();
    for (const want of ['Interactsh payload', 'Burp Collaborator payload', 'Copy to clipboard', 'Poll now']) {
      if (!tbBtns.some((t) => t.includes(want))) throw new Error('toolbar button missing: ' + want + ' in ' + JSON.stringify(tbBtns));
    }
    if (!(await page.locator('#collab-tabpane').getAttribute('data-tab-id'))) throw new Error('payload tab pane not active on open');
    if (await page.locator('#collab-table-wrap .collab-empty').count() !== 1) throw new Error('empty interactions state missing');
    if (await page.locator('.collab-ctab[data-ctab].active').count() !== 1) throw new Error('payload tab should be the active one');
    step('tabsAndToolbar', { tabs: tabNames, buttons: tbBtns, active: 'tab 1' });

    // ---- Settings tab: listener stopped, mint disabled; start it on a fixed port ----
    await settingsTab(page);
    // a previous run in this app process may have left its listener running: stop it first
    if ((await page.locator('#collab-status').innerText()).includes('Listening on')) {
      await page.locator('#collab-stop').click();
      await page.waitForFunction(() => (document.querySelector('#collab-status')?.textContent || '').includes('Listener stopped'), null, { timeout: 8000 });
    }
    if ((await page.locator('#collab-status').innerText()).includes('Listening on')) throw new Error('listener still running after Stop');
    if (!(await page.locator('#collab-start').innerText()).includes('Start listener')) throw new Error('start button missing');
    if (await page.locator('#collab-mint').isDisabled() !== true) throw new Error('mint should be disabled while stopped');
    const bcPanel = await page.evaluate(() => ({
      domain: document.querySelector('#bc-domain')?.value, poll: document.querySelector('#bc-pollhost')?.value,
      interval: document.querySelector('#bc-poll')?.value, status: document.querySelector('#bc-status')?.textContent || '',
    }));
    // the interval is remembered app-wide, so an earlier smoke run may have changed it: only check it is a sane number
    if (bcPanel.domain !== 'oastify.com' || bcPanel.poll !== 'polling.oastify.com' || !(Number(bcPanel.interval) >= 1 && Number(bcPanel.interval) <= 3600)) throw new Error('Burp Collaborator settings panel wrong: ' + JSON.stringify(bcPanel));
    if (!bcPanel.status.includes('Session ready')) throw new Error('Burp Collaborator status should report the session: ' + bcPanel.status);
    step('settings', { listener: 'stopped', burpCollab: bcPanel });

    await page.locator('#collab-port').fill(String(COLLAB_PORT));
    await page.locator('#collab-start').click();
    await page.waitForFunction((p) => (document.querySelector('#collab-status')?.textContent || '').includes('Listening on 127.0.0.1:' + p), COLLAB_PORT, { timeout: 8000 });
    const startStatus = (await page.locator('#collab-status').innerText()).replace(/\s+/g, ' ');
    if (!startStatus.includes('base http://127.0.0.1:' + COLLAB_PORT)) throw new Error('status base URL wrong: ' + startStatus);
    if (await page.locator('#collab-mint').isDisabled() !== false) throw new Error('mint should be enabled after start');
    if (!(await page.locator('#collab-start').innerText()).includes('Restart listener')) throw new Error('start button did not switch to Restart');
    if (await page.locator('#collab-listener').getAttribute('open') !== null) throw new Error('listener settings should collapse once the listener is running');
    step('listenerStarted', { status: startStatus });

    // ---- mint 3 listener payloads (auto copy all URLs) → they are stored on the active tab ----
    await page.locator('#collab-mint-count').fill('3');
    await page.locator('#collab-mint').click();
    await page.waitForFunction(() => document.querySelectorAll('.collab-payload').length === 3, null, { timeout: 8000 });
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('Copied 3 payload URLs'), null, { timeout: 6000 });
    const payloads = await page.locator('.collab-payload-url').evaluateAll((els) => els.map((e) => e.value));
    const tokens = await page.locator('.collab-payload .collab-token').allInnerTexts();
    for (const u of payloads) if (!u.startsWith(`http://127.0.0.1:${COLLAB_PORT}/`)) throw new Error('payload URL wrong: ' + u);
    if (new Set(tokens).size !== 3 || tokens.some((t) => t.length !== 16)) throw new Error('payload tokens not unique 16-hex: ' + JSON.stringify(tokens));
    const clip = await page.evaluate(async () => await navigator.clipboard.readText());
    for (const u of payloads) if (!clip.includes(u)) throw new Error('clipboard missing payload URL: ' + u);
    step('payloadsMinted', { count: payloads.length, tokens, copiedAll: true });

    // ---- the payloads landed on tab 1 (payload chips), table columns are Burp's ----
    await payloadTab(page);
    await page.waitForFunction(() => document.querySelectorAll('#collab-tab-payloads .collab-pchip').length === 3, null, { timeout: 8000 });
    const chipTokens = await page.locator('#collab-tab-payloads .collab-pchip').evaluateAll((els) => els.map((e) => e.dataset.token));
    for (const t of tokens) if (!chipTokens.includes(t)) throw new Error('tab payload chips missing ' + t + ': ' + JSON.stringify(chipTokens));
    const thead = (await page.locator('#collab-table thead').innerText()).replace(/\s+/g, ' ').trim();
    if (thead !== '# Time Type Payload Source IP address Comment') throw new Error('interactions table header wrong: ' + thead);
    step('tabPayloads', { chips: chipTokens.length, header: thead });

    // ---- send 3 callbacks ----
    const r1 = await sendCallback(payloads[0] + '/webhook?src=csrf&n=1', 'POST', { 'X-Probe': 'alpha', 'Content-Type': 'text/plain' }, 'probe=alpha');
    const r2 = await sendCallback(payloads[1] + '?x=1', 'GET');
    const r3 = await sendCallback(payloads[2] + '/nested', 'PUT', { 'Content-Type': 'text/plain' }, 'third=1');
    if (r1.status !== 200 || r2.status !== 200 || r3.status !== 200 || r1.body !== 'ok\n') throw new Error('callback responses wrong: ' + JSON.stringify([r1, r2, r3]));
    await page.waitForFunction(() => document.querySelectorAll('#collab-table tbody tr').length === 3, null, { timeout: 15000 });
    const tableText = (await page.locator('#collab-table tbody').innerText()).replace(/\s+/g, ' ');
    for (const t of tokens) if (!tableText.includes(t)) throw new Error('missing token in table: ' + t);
    if (!tableText.includes('127.0.0.1')) throw new Error('missing source IP in table: ' + tableText.slice(0, 200));
    if (!(await page.locator('#collab-count').innerText()).includes('3 interactions')) throw new Error('count label wrong: ' + await page.locator('#collab-count').innerText());
    const chipProtos = await page.locator('.collab-chip').evaluateAll((els) => els.map((e) => e.dataset.proto));
    for (const cp of ['all', 'http', 'https', 'dns', 'smtp', 'ldap']) if (!chipProtos.includes(cp)) throw new Error('missing protocol filter chip: ' + cp);
    if (await page.locator('#collab-table .collab-proto').count() !== 3) throw new Error('local rows should carry an HTTP protocol badge');
    if (!(await page.locator('#collab-table .collab-proto').first().innerText()).trim().includes('HTTP')) throw new Error('local badge should be HTTP');
    step('interactionsAutoPolled', { rows: 3, tokens: tokens.length, count: await page.locator('#collab-count').innerText() });

    // ---- select the POST row: Description tab has the kv, Request tab has headers + body ----
    await page.locator('#collab-table tbody tr').filter({ hasText: tokens[0] }).click();
    await page.waitForFunction(() => (document.querySelector('#collab-detail')?.innerText || '').includes('Interaction #'), null, { timeout: 5000 });
    const dtabs = await page.locator('#collab-detail .collab-dtab').allInnerTexts();
    if (JSON.stringify(dtabs) !== JSON.stringify(['Description', 'Request to Collaborator', 'Response from Collaborator'])) throw new Error('detail tabs wrong: ' + JSON.stringify(dtabs));
    await page.locator('#collab-detail .collab-dtab[data-dtab="description"]').click();
    await page.waitForTimeout(200);
    const desc = (await page.locator('#collab-detail').innerText()).replace(/\s+/g, ' ');
    for (const want of [tokens[0], 'POST', '/webhook', 'src=csrf&n=1', '127.0.0.1', 'Local listener', 'Interaction #']) {
      if (!desc.includes(want)) throw new Error('description tab missing ' + want + ': ' + desc.slice(0, 300));
    }
    await page.locator('#collab-detail .collab-dtab[data-dtab="request"]').click();
    await page.waitForSelector('#collab-dview-raw', { timeout: 4000 });
    const reqTxt = (await page.locator('#collab-detail').innerText()).replace(/\s+/g, ' ');
    for (const want of [tokens[0], `POST /${tokens[0]}/webhook?src=csrf&n=1 HTTP/1.1`, 'X-Probe: alpha', 'probe=alpha']) {
      if (!reqTxt.includes(want)) throw new Error('request tab missing ' + want + ': ' + reqTxt.slice(0, 400));
    }
    await page.screenshot({ path: path.join(SHOT_DIR, '58-collaborator.png') });
    step('detailTabs', { tabs: dtabs, descriptionHasKv: true, requestHasHeaders: true, requestHasBody: true });

    // ---- Comment column: editable, saved to the project row ----
    const postRow = page.locator('#collab-table tbody tr').filter({ hasText: tokens[0] });
    await postRow.locator('.collab-comment').fill('the admin bot hit it');
    await postRow.locator('.collab-comment').press('Tab');
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('Comment saved'), null, { timeout: 6000 });
    step('commentSaved', { comment: 'the admin bot hit it' });

    // ---- reload: tabs + their payloads + interactions + comment persist ----
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 10000 });
    await nav(page, 'collaborator');
    await page.waitForSelector('#collab-tabstrip', { timeout: 10000 });
    const tabNames2 = await page.locator('#collab-tabstrip .collab-ctab .collab-ctab-name').allInnerTexts();
    if (JSON.stringify(tabNames2) !== JSON.stringify(['1'])) throw new Error('tab did not persist across reload: ' + JSON.stringify(tabNames2));
    await page.waitForFunction(() => document.querySelectorAll('#collab-tab-payloads .collab-pchip').length === 3, null, { timeout: 8000 });
    await page.waitForFunction(() => document.querySelectorAll('#collab-table tbody tr').length === 3, null, { timeout: 8000 });
    const commentAfter = await page.locator('#collab-table tbody tr').filter({ hasText: tokens[0] }).locator('.collab-comment').inputValue();
    if (commentAfter !== 'the admin bot hit it') throw new Error('comment not persisted across reload: ' + commentAfter);
    await settingsTab(page);
    const afterStatus = (await page.locator('#collab-status').innerText()).replace(/\s+/g, ' ').trim();
    if (!afterStatus.includes(`Listening on 127.0.0.1:${COLLAB_PORT}`)) throw new Error('listener should still be running after a page reload: ' + afterStatus);
    if (await page.locator('.collab-payload').count() !== 3) throw new Error('listener payloads should survive a reload (app-process state): ' + await page.locator('.collab-payload').count());
    step('reloadPersistence', { rows: 3, tabPayloads: 3, listenerPayloads: 3, tabs: tabNames2, comment: commentAfter, status: afterStatus, note: 'tab payloads, interactions and comments persist in the project; the listener + its payloads are app-process state' });

    // ---- delete selected + clear the tab ----
    await payloadTab(page);
    await page.locator('#collab-table tbody tr').filter({ hasText: tokens[0] }).click();
    await page.waitForSelector('#collab-del-selected', { timeout: 5000 });
    await page.locator('#collab-del-selected').click();
    await page.waitForFunction(() => document.querySelectorAll('#collab-table tbody tr').length === 2, null, { timeout: 8000 });
    await __dlg.plan(page, { accept: true });
    await page.locator('#collab-clear').click();
    await page.waitForFunction(() => document.querySelector('#collab-table-wrap .collab-empty') && (document.querySelector('#toast')?.textContent || '').includes('Tab interactions cleared'), null, { timeout: 8000 });
    if (!(await page.locator('#collab-count').innerText()).includes('0 interactions')) throw new Error('count after clear wrong: ' + await page.locator('#collab-count').innerText());
    if (await page.locator('#collab-tab-payloads .collab-pchip').count() !== 3) throw new Error('clearing interactions must not remove the tab payloads');
    step('deleteAndClear', { afterDeleteRows: 2, afterClear: 0, payloadsKept: 3 });

    // ---- stop listener ----
    await settingsTab(page);
    await page.locator('#collab-stop').click();
    await page.waitForFunction(() => (document.querySelector('#collab-status')?.textContent || '').includes('Listener stopped'), null, { timeout: 6000 });
    if (await page.locator('#collab-mint').isDisabled() !== true) throw new Error('mint should be disabled after stop');
    if (await page.locator('#collab-listener').getAttribute('open') === null) throw new Error('listener settings should reopen when the listener stops');
    let unreachable = false;
    try { await sendCallback(payloads[0], 'GET'); } catch (_) { unreachable = true; }
    if (!unreachable) throw new Error('callback should fail after stopping the listener');
    step('listenerStopped', { status: 'Listener stopped', unreachable: true });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('COLLABORATOR SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '66-collaborator-failure.png') }); } catch (_) {}
  } finally { await browser.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'collaborator-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
