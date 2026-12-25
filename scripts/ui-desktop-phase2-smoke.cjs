// Phase 2 end-to-end smoke: Logger, Target site map, Scope, Organizer, Intruder task recording,
// Dashboard, project persistence (reload). Runs against the Wails server-mode harness.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __pane = require('./lib/intruder-pane.cjs'); // R79 P13 side panels
const __dlg = require('./lib/app-dialog.cjs'); // R79 P10 in-app dialogs
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.ORIGIN_PORT || 19303);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(name, value) { results.steps[name] = value; console.log('✓ ' + name + ': ' + JSON.stringify(value)); }
function sendViaProxy(proxy, target, method = 'GET', body = '') {
  return new Promise((resolve, reject) => {
    const u = new URL(target);
    const req = http.request({ host: proxy.host, port: proxy.port, method, path: target, headers: { Host: u.host, Connection: 'close', 'Content-Type': 'text/plain', ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}) }, timeout: 15000 }, (res) => {
      let b = ''; res.on('data', (d) => b += d); res.on('end', () => resolve({ status: res.statusCode, body: b }));
    });
    req.on('error', reject); req.on('timeout', () => req.destroy(new Error('timeout'))); if (body) req.write(body); req.end();
  });
}
async function nav(page, tab) {
  await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click();
  await page.waitForTimeout(150);
}
async function waitRows(page, sel, min, timeout = 12000) {
  await page.waitForFunction(({ sel, min }) => document.querySelectorAll(sel).length >= min, { sel, min }, { timeout });
  return page.locator(sel).count();
}
(async () => {
  const origin = http.createServer((req, res) => {
    let body = ''; req.on('data', (d) => body += d);
    req.on('end', () => {
      if (req.url === '/missing') { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('not found'); return; }
      if (req.url === '/static/app.js') { res.writeHead(200, { 'Content-Type': 'application/javascript' }); res.end('console.log("phase2");'); return; }
      if (req.url.startsWith('/int/')) { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('phase2 intruder ' + req.url + ' body=' + body); return; }
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('phase2 origin ' + req.method + ' ' + req.url + (body ? ' body=' + body : ''));
    });
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  await __dlg.install(page);
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'phase2-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    // ---- new project (isolated, default settings: intercept off, logging on) ----
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(700);
    const proxyText = (await page.locator('#proxy-addr-text').innerText()).trim();
    const [ph, pp] = proxyText.split(':');
    const proxy = { host: ph || '127.0.0.1', port: Number(pp || 8080) };
    step('newProject', { project: projectName, proxy });

    // ---- traffic through proxy ----
    await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/alpha?x=1`);
    await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/missing`);
    await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/static/app.js`);
    await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/post`, 'POST', 'hello=world');
    await page.waitForTimeout(1000);

    // ---- Logger: all tools, filters, detail, logging toggle ----
    await nav(page, 'logger');
    await page.waitForSelector('#logger-table tbody tr', { timeout: 12000 });
    let lgRows = await page.locator('#logger-table tbody tr').count();
    let lgText = await page.locator('#logger-table tbody').innerText();
    if (lgRows < 4 || !/proxy/i.test(lgText)) throw new Error('Logger did not show proxy flows: rows=' + lgRows);
    if (!(await page.locator('#lg-detail .inspector').count())) throw new Error('Logger detail Inspector missing');
    const lgDetailTabs = await page.locator('#lg-detail .editor-tab').count();
    await page.screenshot({ path: path.join(SHOT_DIR, '08-logger.png') });
    step('loggerInitial', { rows: lgRows, detailTabs: lgDetailTabs, toggle: await page.locator('#lg-toggle').innerText() });

    // logging off -> new proxy traffic must not be captured
    await page.locator('#lg-toggle').click();
    await page.waitForFunction(() => document.querySelector('#lg-toggle')?.textContent.includes('Logging off'), null, { timeout: 8000 });
    const offRes = await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/not-logged`);
    if (offRes.status !== 200) throw new Error('logging-off request failed');
    await page.waitForTimeout(600);
    await page.locator('#lg-refresh').click();
    await page.waitForTimeout(700);
    const rowsOff = await page.locator('#logger-table tbody tr').count();
    if (rowsOff !== lgRows) throw new Error(`logging off still captured a flow: before=${lgRows} after=${rowsOff}`);
    step('loggingOff', { rows: rowsOff, response: offRes.body });
    // logging on -> new proxy traffic captured
    await page.locator('#lg-toggle').click();
    await page.waitForFunction(() => document.querySelector('#lg-toggle')?.textContent.includes('Logging on'), null, { timeout: 8000 });
    await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/after-on`);
    await page.waitForTimeout(700);
    await page.locator('#lg-refresh').click();
    await page.waitForFunction((n) => document.querySelectorAll('#logger-table tbody tr').length >= n, lgRows + 1, { timeout: 8000 });
    step('loggingOnAgain', { rows: await page.locator('#logger-table tbody tr').count() });

    // ---- Target site map ----
    await nav(page, 'target');
    await page.waitForSelector('#tg-tree .target-host', { timeout: 12000 });
    await page.waitForSelector('#target-table tbody tr', { timeout: 8000 });
    const hostLabel = (await page.locator('#tg-tree .target-host').first().innerText()).replace(/\s+/g, ' ');
    let tgRows = await page.locator('#target-table tbody tr').count();
    await page.screenshot({ path: path.join(SHOT_DIR, '10-target-sitemap.png') });
    if (!(await page.locator('#tg-detail .msg-pane').count()) >= 2) throw new Error('Target detail panes missing');
    if (!(await page.locator('#tg-detail .inspector').count())) throw new Error('Target detail Inspector missing');
    await page.locator('#tg-hide-4xx').check();
    await page.waitForTimeout(250);
    const rowsNo4xx = await page.locator('#target-table tbody tr').count();
    if (!(rowsNo4xx < tgRows)) throw new Error(`hide 4xx did not reduce rows: ${tgRows} -> ${rowsNo4xx}`);
    if ((await page.locator('#target-table tbody').innerText()).includes('/missing')) throw new Error('hide 4xx left /missing visible');
    await page.locator('#tg-hide-static').check();
    await page.waitForTimeout(250);
    const rowsNoStatic = await page.locator('#target-table tbody tr').count();
    if (!(rowsNoStatic < rowsNo4xx)) throw new Error(`hide static did not reduce rows: ${rowsNo4xx} -> ${rowsNoStatic}`);
    if ((await page.locator('#target-table tbody').innerText()).includes('/static/app.js')) throw new Error('hide static left static file visible');
    await page.locator('#tg-hide-4xx').uncheck(); await page.locator('#tg-hide-static').uncheck();
    await page.waitForTimeout(250);
    step('targetSitemap', { host: hostLabel, rows: tgRows, hide4xx: rowsNo4xx, hideStatic: rowsNoStatic });

    // Scope subtab (R79 P23: Burp's advanced rule table — add an include rule through the dialog)
    await page.locator('#view .subtab[data-tsub="scope"]').click();
    await page.waitForSelector('#scope-include-table', { timeout: 8000 });
    await page.screenshot({ path: path.join(SHOT_DIR, '11-target-scope.png') });
    await page.locator('#scope-include-add').click();
    await page.waitForSelector('#scope-dialog', { timeout: 6000 });
    await page.locator('#scope-dlg-protocol').selectOption('http');
    await page.locator('#scope-dlg-host').fill('127\\.0\\.0\\.1');
    await page.locator('#scope-dlg-port').fill(String(ORIGIN_PORT));
    await page.locator('#scope-dlg-ok').click();
    await page.waitForFunction(() => !document.querySelector('#scope-dialog'), null, { timeout: 6000 });
    // R79 P33: adding an include rule narrows the scope and pops Burp's "Proxy history logging";
    // No keeps logging (this smoke checks history below). The scope also auto-saves now — there is
    // no Save scope button any more, so #scope-status is the proof.
    await page.waitForSelector('#scope-logging-prompt .oos-dialog', { timeout: 8000 });
    await page.locator('#oos-no').click();
    await page.waitForSelector('#scope-logging-prompt', { state: 'detached', timeout: 8000 });
    await page.locator('#scope-advanced').check();
    await page.waitForSelector('#scope-logging-prompt .oos-dialog', { timeout: 8000 });
    await page.locator('#oos-no').click();
    await page.waitForSelector('#scope-logging-prompt', { state: 'detached', timeout: 8000 });
    await page.waitForFunction(() => /^Saved /.test((document.querySelector('#scope-status')?.textContent || '').trim()), null, { timeout: 8000 });
    step('scopeSaved', await page.locator('#scope-status').innerText());

    // ---- Organizer: send flow from history, edit status/note, new collection, persistence ----
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 12000 });
    await page.locator('#history-table tbody tr').first().click();
    await flowCtx(page, 'organizer');
    await page.waitForTimeout(700);
    await nav(page, 'organizer');
    await waitRows(page, '#organizer-table tbody tr', 1);
    let orgRows = await page.locator('#organizer-table tbody tr').count();
    let orgText = await page.locator('#organizer-table tbody').innerText();
    if (!/New/.test(orgText)) throw new Error('Organizer new item missing status: ' + orgText.slice(0, 200));
    await page.locator('#organizer-table tbody tr').first().click();
    await page.waitForSelector('#org-item-save', { timeout: 8000 });
    await page.locator('#org-item-status').selectOption('In progress');
    await page.locator('#org-item-highlight').selectOption('orange');
    await page.locator('#org-item-note').fill('phase2 follow-up');
    await page.locator('#org-item-save').click();
    await page.waitForTimeout(700);
    step('organizerInitialSave', { rows: orgRows, note: await page.locator('#org-item-note').inputValue(), status: await page.locator('#org-item-status').inputValue() });
    await page.screenshot({ path: path.join(SHOT_DIR, '09-organizer.png') });

    // new collection + move item
    await __dlg.plan(page, { accept: true, value: 'Follow-up' });
    await page.locator('#org-new-col').click();
    await page.waitForFunction(() => document.querySelector('.org-col-item.active .org-col-name')?.textContent.trim() === 'Follow-up', null, { timeout: 6000 });
    await page.locator('.org-col-item[data-col="Inbox"]').click();
    await waitRows(page, '#organizer-table tbody tr', 1);
    await page.locator('#organizer-table tbody tr').first().click();
    await page.waitForSelector('#org-item-save', { timeout: 8000 });
    await page.locator('#org-item-collection').selectOption('Follow-up');
    await page.locator('#org-item-status').selectOption('Done');
    await page.locator('#org-item-save').click();
    await page.waitForTimeout(700);
    await page.locator('.org-col-item[data-col="Follow-up"]').click();
    await waitRows(page, '#organizer-table tbody tr', 1);
    let followText = await page.locator('#organizer-table tbody').innerText();
    if (!/Done/.test(followText) || !/phase2 follow-up/.test(followText)) throw new Error('Organizer move/status/note not reflected: ' + followText.slice(0, 240));
    step('organizerMoved', { rows: await page.locator('#organizer-table tbody tr').count(), text: followText.replace(/\s+/g, ' ').slice(0, 160) });

    // ---- Intruder: record flows + creates a Dashboard task ----
    await nav(page, 'intruder');
    await page.waitForSelector('#it-host', { timeout: 8000 });
    await page.locator('#it-host').fill('127.0.0.1');
    await page.locator('#it-port').fill(String(ORIGIN_PORT));
    await page.locator('#it-scheme').selectOption('http');
    const itTa = page.locator('#it-grid textarea.msg-textarea').first();
    await itTa.waitFor({ timeout: 8000 });
    await itTa.fill(`GET /int/~x~ HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\n\n`);
    await __pane.showPane(page, 'settings');
    await page.locator('#it-record').check();
    await __pane.showPane(page, 'payloads');
    await page.locator('.pset-values').first().fill('one\ntwo');
    await page.locator('#it-start').click();
    await page.waitForSelector('#intruder-table tbody tr', { timeout: 15000 });
    const intrRows = await page.locator('#intruder-table tbody tr').count();
    if (intrRows !== 3) throw new Error('Intruder expected 3 results (baseline + 2 payloads), got ' + intrRows);
    step('intruderRecorded', { rows: intrRows, status: await page.locator('#it-status').innerText() });
    if (!(await page.locator('#it-result-popup').count())) throw new Error('intruder run should open the results popup');
    if (await page.locator('#it-popup-close').count()) { await page.locator('#it-popup-close').click(); await page.waitForTimeout(220); }

    // ---- Dashboard: task recorded; cards; persistence ----
    await nav(page, 'dashboard');
    await page.waitForSelector('#dash-tasks-wrap .dash-task-card', { timeout: 12000 });
    const dashText = await page.locator('#dash-tasks-wrap').innerText();
    if (!/sniper/i.test(dashText) || !/finished/i.test(dashText) || !/request\(s\)/.test(dashText)) throw new Error('Dashboard task missing/bad: ' + dashText.slice(0, 240));
    // R79 D7: no summary cards on the Dashboard; the live counters sit in the status-bar dock.
    if (await page.locator('#dash-cards .dash-card').count() !== 0) throw new Error('Dashboard summary cards should be gone');
    const cardText = (await page.locator('#bottom-dock').innerText()).replace(/\s+/g, ' ').trim();
    if (!/Flows \(/i.test(cardText) || !/Memory:/i.test(cardText)) throw new Error('dock counters missing: ' + cardText);
    await page.screenshot({ path: path.join(SHOT_DIR, '12-dashboard.png') });
    step('dashboard', { taskText: dashText.replace(/\s+/g, ' ').slice(0, 200), cards: cardText.replace(/\s+/g, ' ').slice(0, 200) });

    // Logger now includes intruder flows (recorded), history still only proxy flows
    await nav(page, 'logger');
    await page.waitForSelector('#logger-table tbody tr', { timeout: 12000 });
    await page.waitForTimeout(500);
    const loggerAllRows = await page.locator('#logger-table tbody tr').count();
    const loggerAllText = await page.locator('#logger-table tbody').innerText();
    if (loggerAllRows < 7 || !/intruder/i.test(loggerAllText)) throw new Error(`Logger missing recorded Intruder flows: rows=${loggerAllRows}`);
    step('loggerAfterIntruder', { rows: loggerAllRows });

    // ---- reload: project reopens; scope, organizer item, dashboard task persisted ----
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    const reopened = (await page.locator('#project-name').innerText()).trim();
    if (reopened !== projectName) throw new Error(`reload reopened ${reopened}, expected ${projectName}`);
    // scope persisted
    await nav(page, 'target');
    await page.waitForSelector('#tg-tree .target-host', { timeout: 12000 });
    await page.locator('#view .subtab[data-tsub="scope"]').click();
    await page.waitForSelector('#scope-include-table tbody tr.scope-row', { timeout: 8000 });
    const scopeRow = (await page.locator('#scope-include-table tbody tr.scope-row').first().innerText()).replace(/\s+/g, ' ').trim();
    if (!/^HTTP /.test(scopeRow) || !scopeRow.includes('127\\.0\\.0\\.1') || !scopeRow.includes(String(ORIGIN_PORT))) throw new Error('scope rule not persisted: ' + scopeRow);
    if (!(await page.locator('#scope-advanced').isChecked())) throw new Error('Use advanced scope control not persisted');
    // organizer persisted in Follow-up with Done + note
    await nav(page, 'organizer');
    await page.waitForSelector('.org-col-item', { timeout: 10000 });
    await page.locator('.org-col-item[data-col="Follow-up"]').click();
    await waitRows(page, '#organizer-table tbody tr', 1);
    const persistedOrg = await page.locator('#organizer-table tbody').innerText();
    if (!/Done/.test(persistedOrg) || !/phase2 follow-up/.test(persistedOrg)) throw new Error('organizer not persisted: ' + persistedOrg.slice(0, 240));
    // dashboard task persisted
    await nav(page, 'dashboard');
    await page.waitForSelector('#dash-tasks-wrap .dash-task-card', { timeout: 12000 });
    const persistedDash = await page.locator('#dash-tasks-wrap').innerText();
    if (!/sniper/i.test(persistedDash)) throw new Error('dashboard task not persisted: ' + persistedDash.slice(0, 200));
    // history is proxy-only; 5 proxy flows (not-logged excluded, after-on included)
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="history"]').click();
    await waitRows(page, '#history-table tbody tr', 5);
    await page.waitForTimeout(400);
    const histCount = await page.locator('#history-table tbody tr').count();
    const histText = await page.locator('#history-table tbody').innerText();
    if (histCount !== 5) throw new Error(`history should contain 5 proxy flows, got ${histCount}`);
    if (/\/int\//.test(histText)) throw new Error('history contains intruder flows (should be proxy-only)');
    step('reloadPersistence', { project: reopened, scope: scopeRow, organizer: 'Done/phase2 follow-up', historyRows: histCount, dashboardTask: 'sniper' });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('PHASE2 SMOKE FAILED:', results.failure);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '97-phase2-failure.png') }); } catch (_) {}
  } finally { await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'phase2-smoke-result.json'), JSON.stringify(results, null, 2));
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
