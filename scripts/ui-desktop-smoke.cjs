// Headless end-to-end smoke for the Wails/Go desktop MVP. Runs the same embedded frontend + Go
// bindings through Wails server-mode (test harness only; the shipped app is desktop-only).
// Usage: node scripts/ui-desktop-smoke.cjs [baseUrl]
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __pane = require('./lib/intruder-pane.cjs'); // R79 P13 side panels
const __gre = require('./lib/grep-extract.cjs'); // R79 P30 Grep – Extract dialog
const http = require('http');
const net = require('net');
const fs = require('fs');
const path = require('path');

const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
// The fixture origin takes a free ephemeral port unless ORIGIN_PORT pins one: a fixed 19301 collided
// with the smoke harness itself when the harness ran on that port (EADDRINUSE, audit 118/119).
let ORIGIN_PORT = Number(process.env.ORIGIN_PORT || 0);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, originPort: ORIGIN_PORT, steps: {}, errors: [] };
function step(name, value) { results.steps[name] = value; console.log('✓ ' + name + ': ' + (typeof value === 'string' ? value : JSON.stringify(value))); }
function fail(name, err) { results.steps[name] = 'FAIL: ' + (err && err.message ? err.message : String(err)); console.error('✗ ' + name + ': ' + results.steps[name]); throw err; }
function sendViaProxy(proxy, target) {
  return new Promise((resolve, reject) => {
    const u = new URL(target);
    const req = http.request({ host: proxy.host, port: proxy.port, method: 'GET', path: target, headers: { Host: u.host, Connection: 'close' }, timeout: 15000 }, (res) => {
      let body = ''; res.on('data', (d) => body += d); res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject); req.on('timeout', () => req.destroy(new Error('proxy request timed out'))); req.end();
  });
}

(async () => {
  const originLog = [];
  const origin = http.createServer((req, res) => {
    let body = ''; req.on('data', (d) => body += d);
    req.on('end', () => {
      originLog.push(req.method + ' ' + req.url + (body ? ' body=' + body : ''));
      if (req.url.startsWith('/redir')) { res.writeHead(302, { Location: '/final' }); res.end('redirect'); return; }
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Origin': 'smoke' });
      if (req.url.startsWith('/int/')) res.end('intruder ok ' + req.url + ' hdr=' + (req.headers['x-test'] || '') + ' body=' + body);
      else res.end('origin got ' + req.method + ' ' + req.url + (body ? ' body=' + body : ''));
    });
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  ORIGIN_PORT = origin.address().port;
  results.originPort = ORIGIN_PORT;
  fs.mkdirSync(SHOT_DIR, { recursive: true });

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });

  try {
    // 1. load app shell
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#nav-tabs .nav-tab', { timeout: 15000 });
    results.title = await page.title();
    const tabs = await page.locator('#nav-tabs .nav-tab').allInnerTexts();
    step('shell', { title: results.title, tabs, project: await page.locator('#project-name').innerText(), proxy: await page.locator('#proxy-addr-text').innerText() });
    if (tabs.join(',').replace(/\s+/g, '') !== 'Target,Dashboard,Proxy,Repeater,Intruder,Collaborator,Sequencer,Decoder,JWTEditor,Comparer,Logger,Organizer,Agents,Locator,Extensions,Discover,Settings') throw new Error('unexpected tabs: ' + tabs.join(','));
    if ((await page.locator('#proxy-state').innerText()).includes('not listening')) throw new Error('proxy listener is not running');
    await page.screenshot({ path: path.join(SHOT_DIR, '01-startup-proxy-intercept.png') });

    const proxyText = (await page.locator('#proxy-addr-text').innerText()).trim();
    const [proxyHost, proxyPortStr] = proxyText.split(':');
    const proxy = { host: proxyHost || '127.0.0.1', port: Number(proxyPortStr || 18080) };
    results.proxy = proxy;

    // 2. enable request interception through the UI (persists settings)
    await page.locator('#ic-req').check();
    await page.waitForFunction(() => document.querySelector('#ic-pill') && document.querySelector('#ic-pill').textContent.includes('on'), null, { timeout: 8000 });
    step('interceptEnabled', await page.locator('#ic-pill').innerText());

    // 3. send request through proxy -> appears in intercept queue; edit via MessageEditor Pretty textarea -> Forward
    const reqPromise = sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/original?x=1`);
    await page.waitForSelector('#intercept-queue .queue-item', { timeout: 12000 });
    step('interceptQueued', (await page.locator('#intercept-queue .queue-item').first().innerText()).replace(/\n/g, ' | '));
    await page.locator('#intercept-queue .queue-item').first().click();
    const ta = page.locator('#intercept-editor-wrap textarea.msg-textarea').first();
    await ta.waitFor({ timeout: 8000 });
    const before = await ta.inputValue();
    if (!before.includes('/original?x=1')) throw new Error('intercept request editor did not contain original path: ' + before.slice(0, 120));
    await ta.fill(before.replace('/original?x=1', '/edited-by-ui?from=intercept'));
    // switch to Raw view then back, to exercise the Pretty/Raw editor tabs
    await page.locator('#intercept-editor-wrap .editor-tab[data-view="raw"]').first().click();
    await page.waitForSelector('#intercept-editor-wrap textarea.msg-textarea');
    await page.locator('#intercept-editor-wrap .editor-tab[data-view="hex"]').first().click();
    await page.waitForSelector('#intercept-editor-wrap .hex-view');
    await page.locator('#intercept-editor-wrap .editor-tab[data-view="pretty"]').first().click();
    await page.waitForSelector('#intercept-editor-wrap textarea.msg-textarea');
    await page.screenshot({ path: path.join(SHOT_DIR, '02-intercept-editing.png') });
    await page.locator('#ic-forward').click();
    const pr = await reqPromise;
    step('interceptForwarded', { proxyStatus: pr.status, originSaw: originLog[originLog.length - 1] });
    if (!originLog.some((l) => l.includes('/edited-by-ui?from=intercept'))) throw new Error('edited request was not delivered to origin');
    await page.waitForFunction(() => document.querySelectorAll('#intercept-queue .queue-item').length === 0, null, { timeout: 8000 });

    // 4. HTTP history: row, detail, Pretty/Raw/Hex/Render tabs, Inspector, Send to Repeater
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 12000 });
    await page.waitForSelector('#history-detail .msg-pane', { timeout: 8000 });
    const histRows = await page.locator('#history-table tbody tr').count();
    const histText = await page.locator('#history-detail').innerText();
    if (!/Edited|edited-by-ui/.test(histText) && !histText.includes('edited-by-ui')) throw new Error('history detail missing edited flow');
    if (!(await page.locator('#history-detail .inspector').count())) throw new Error('Inspector missing in history detail');
    if (!(await page.locator('#history-detail .msg-pane').count()) >= 2) throw new Error('request/response panes missing');
    step('history', { rows: histRows, selected: (await page.locator('#history-table tbody tr.selected').innerText()).replace(/\s+/g, ' ').slice(0, 160) });
    await page.screenshot({ path: path.join(SHOT_DIR, '03-http-history-detail.png') });
    // Response editor tabs
    const respEditor = page.locator('#hd-grid .msg-pane').nth(1);
    await respEditor.locator('.editor-tab[data-view="render"]').click();
    await respEditor.locator('.editor-tab[data-view="hex"]').click();
    await respEditor.locator('.editor-tab[data-view="pretty"]').click();
    // Send to Repeater — R79: via the flow row context menu (the detail toolbar buttons moved there)
    await page.locator('#history-table tbody tr.selected').first().click({ button: 'right' });
    await page.waitForSelector('#ctx-menu:not([hidden]) button[data-act="repeater"]', { timeout: 6000 });
    await page.locator('#ctx-menu button[data-act="repeater"]').click();
    await page.waitForSelector('#rp-host', { timeout: 8000 });
    const rpHost = await page.locator('#rp-host').inputValue();
    const rpPort = await page.locator('#rp-port').inputValue();
    step('sentToRepeater', { host: rpHost, port: rpPort });
    if (rpHost !== '127.0.0.1' || Number(rpPort) !== ORIGIN_PORT) throw new Error('Send to Repeater target wrong: ' + rpHost + ':' + rpPort);
    // Repeater sends via Go backend
    await page.locator('#rp-send').click();
    await page.waitForFunction(() => document.querySelector('#rp-status') && /200/.test(document.querySelector('#rp-status').textContent), null, { timeout: 12000 });
    await page.waitForSelector('#rp-grid > .msg-pane:last-child .msg-textarea', { timeout: 8000 });
    const rpBody = await page.locator('#rp-grid .msg-pane').nth(1).locator('textarea.msg-textarea').inputValue();
    if (!rpBody.includes('origin got GET /edited-by-ui?from=intercept')) throw new Error('Repeater response wrong: ' + rpBody.slice(0, 200));
    step('repeater', { status: await page.locator('#rp-status').innerText(), title: await page.locator('.rtab.active .rtab-title').innerText() });
    await page.waitForTimeout(600);
    await page.screenshot({ path: path.join(SHOT_DIR, '04-repeater.png') });

    // 5. persistence: reload keeps saved Repeater tab + flows
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#nav-tabs .nav-tab', { timeout: 12000 });
    await page.locator('#nav-tabs .nav-tab[data-tab="repeater"]').click();
    await page.waitForSelector('#repeater-tabs .rtab', { timeout: 12000 });
    const savedTabs = await page.locator('#repeater-tabs .rtab-title').allInnerTexts();
    step('reloadPersistence', { repeaterTabs: savedTabs });
    if (!savedTabs.some((t) => t.includes('/edited-by-ui'))) throw new Error('Repeater tab not persisted across reload: ' + savedTabs.join(','));
    await page.locator('#nav-tabs .nav-tab[data-tab="proxy"]').click();
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 12000 });
    const persistedRows = await page.locator('#history-table tbody tr').count();
    if (persistedRows < 1) throw new Error('proxy flows not persisted across reload: ' + persistedRows);
    step('reloadHistoryRows', persistedRows);

    // 6. Intruder UI: template with ~ markers, list payloads, run, results table
    await page.locator('#nav-tabs .nav-tab[data-tab="intruder"]').click();
    await page.waitForSelector('#it-host', { timeout: 8000 });
    await page.locator('#it-host').fill('127.0.0.1');
    await page.locator('#it-port').fill(String(ORIGIN_PORT));
    await page.locator('#it-scheme').selectOption('http');
    const itTa = page.locator('#it-grid textarea.msg-textarea').first();
    await itTa.waitFor({ timeout: 8000 });
    await itTa.fill(`GET /int/~x~ HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\nX-Test: ~t~\n\n`);
    await __pane.showPane(page, 'payloads');
    // R79 P14 — payload processing is Burp's rules table + dialog now (was a `prefix:` textarea).
    await page.locator('#it-proc-add').click();
    await page.waitForSelector('#proc-dialog .proc-dialog', { timeout: 5000 });
    await page.locator('#proc-fields [data-proc-field="value"]').fill('pre_');
    await page.locator('#proc-ok').click();
    await page.waitForTimeout(200);
    await __pane.showPane(page, 'settings');
    await page.locator('#it-grep').fill('intruder ok [^ ]+');
    await __gre.addGrepExtractRegex(page, 'intruder ok (/int/[^ ]+)');
    await __pane.showPane(page, 'payloads');
    await page.locator('.pset-values').first().fill('alpha\nbeta');
    await page.locator('#it-start').click();
    await page.waitForSelector('#intruder-table tbody tr', { timeout: 15000 });
    const itRows = await page.locator('#intruder-table tbody tr').count();
    const itHead = await page.locator('#it-results-head').innerText();
    const itBody = await page.locator('#intruder-table tbody').innerText();
    if (itRows < 2) throw new Error('Intruder results rows missing: ' + itRows);
    if (!itBody.includes('pre_alpha') || !itBody.includes('pre_beta')) throw new Error('Intruder payloads/preprocessing wrong: ' + itBody.slice(0, 300));
    const itThead = (await page.locator('#intruder-table thead').innerText()).replace(/\s+/g, ' ');
// R79 P12: the results grid is Burp's — Status code, Time of day, Response received, Response completed,
// Error, Timeout, Length, Comment — plus dkproxy's Grep columns when the run produced values.
for (const need of ['Payload', 'Status code', 'Time of day', 'Response received', 'Response completed', 'Error', 'Timeout', 'Length', 'Comment', 'Grep match', 'Grep extract']) {
  if (!itThead.includes(need)) throw new Error('Intruder results header missing ' + need + ': ' + itThead);
}
if (/Body preview/i.test(itThead)) throw new Error('Intruder results header wrong: ' + itThead);
const itGrep = itBody.replace(/\s+/g, ' ');
if (!itGrep.includes('intruder ok /int/pre_alpha') || !itGrep.includes('/int/pre_alpha')) throw new Error('grep match/extract not shown in the results table: ' + itGrep.slice(0, 400));
await page.locator('#intruder-table tbody tr').nth(1).click(); // R79 P49: row 0 is the baseline request
await page.waitForSelector('#it-result-detail .msg-pane', { timeout: 8000 });
await page.waitForFunction(() => (document.querySelector('#it-result-detail')?.innerText || '').includes('intruder ok /int/pre_alpha'), null, { timeout: 8000 });
    step('intruder', { rows: itRows, header: itHead.replace(/\s+/g, ' '), status: await page.locator('#it-status').innerText() });
    await page.screenshot({ path: path.join(SHOT_DIR, '05-intruder-results.png') });
    if (await page.locator('#it-popup-close').count()) { await page.locator('#it-popup-close').click(); await page.waitForTimeout(220); }

    // 7. Settings / CA
    await page.locator('#nav-tabs .nav-tab[data-tab="settings"]').click();
    await page.waitForSelector('.settings-side [data-settings-page="ca"]', { timeout: 8000 });
    await page.locator('.settings-side [data-settings-page="ca"]').click();
    await page.waitForSelector('#ca-pem', { timeout: 8000 });
    await page.waitForFunction(() => { const el = document.querySelector('#ca-pem'); return el && el.value.includes('BEGIN CERTIFICATE'); }, null, { timeout: 8000 });
    const caPem = await page.locator('#ca-pem').inputValue();
    if (!caPem.includes('BEGIN CERTIFICATE')) throw new Error('CA PEM not shown in Settings');
    const caPath = await page.locator('#ca-path').innerText();
    await page.locator('.settings-side [data-settings-page="proxy"]').click();
    await page.waitForSelector('#set-proxy-port', { timeout: 8000 });
    step('settings', { caPath, caPemLen: caPem.length, proxyPort: await page.locator('#set-proxy-port').inputValue() });
    await page.screenshot({ path: path.join(SHOT_DIR, '06-settings-ca.png') });

    results.ok = results.errors.length === 0;
    results.originLog = originLog;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('SMOKE FAILED:', results.failure);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '99-failure.png') }); } catch (_) {}
  } finally {
    await browser.close();
    origin.close();
  }
  fs.writeFileSync(path.join(SHOT_DIR, 'smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
