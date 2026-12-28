// R79 P61 smoke — the Match and replace page in Burp's shape and the "Add / Edit match/replace rule"
// dialog.
//
// Reported: "The dkproxy's Match and replace should looks like this attached iamge and have functions
// like that, IMplement them" — the images show Burp's page (HTTP rules table with Enabled/Item/Name/
// Match/Replace/Type/Comment, a WebSocket rules table with Enabled/Direction/Match/Replace, each with
// its own "Only apply to in-scope items" switch and Add/Edit/Remove/Up/Down toolbar) and the rule
// dialog (Settings mode | Script mode, Type, Comment, Match, Replace, Regex match, and the
// Original → Auto-modified preview with line numbers, a reset button and a Test button).
//
// Proved here through the real UI:
//   1. both sections, their tables, columns, toolbars and in-scope switches
//   2. the dialog's shape (tabs, fields, placeholders, preview panes, Test/Reset)
//   3. the live preview: a User-Agent regex rewrite shows in "Auto-modified request" as you type
//   4. blank Match + "Name: value" Replace adds the header (preview note + real proxied request)
//   5. blank Replace removes the matched header
//   6. an invalid regex is refused in the dialog (it stays open, the message names the error)
//   7. Script mode: the JS body runs in the Go engine for the preview AND for a real proxied request
//   8. Edit / Up / Down / Remove on the selected rule, and everything persists across a reload
//   9. the WebSocket section: its own kinds, Direction column, preview and a stored ws rule
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const net = require('net');
const fs = require('fs');
const path = require('path');
const mrh = require('./lib/matchreplace.cjs');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
function freePort() { return new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); }); }
function sendViaProxy(proxy, target, headers) {
  return new Promise((resolve, reject) => {
    const u = new URL(target);
    const req = http.request({ host: proxy.host, port: proxy.port, method: 'GET', path: target, headers: Object.assign({ Host: u.host, Connection: 'close' }, headers || {}), timeout: 12000 }, (res) => {
      let b = ''; res.on('data', (d) => b += d); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: b }));
    });
    req.on('error', reject); req.setTimeout(12000, () => req.destroy(new Error('timeout'))); req.end();
  });
}
(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const originPort = await freePort();
  let lastReq = null;
  const origin = http.createServer((req, res) => {
    lastReq = { method: req.method, url: req.url, headers: req.headers };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, ua: req.headers['user-agent'] || '', added: req.headers['x-added'] || '', referer: req.headers['referer'] || '' }));
  });
  await new Promise((r) => origin.listen(originPort, '127.0.0.1', r));
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'r79p61-' + Date.now();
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
    await mrh.openMatchReplace(page);

    // 1. the page: two sections, Burp's columns, toolbars, in-scope switches
    const layout = await page.evaluate(() => ({
      titles: Array.from(document.querySelectorAll('.mr-h2')).map((h) => h.textContent.replace(/\s+/g, ' ').replace('?', '').trim()),
      httpHeads: Array.from(document.querySelectorAll('#mr-http-table thead th')).map((t) => t.textContent.trim()),
      wsHeads: Array.from(document.querySelectorAll('#mr-ws-table thead th')).map((t) => t.textContent.trim()),
      tools: Array.from(document.querySelectorAll('.mr-tools')).map((t) => Array.from(t.querySelectorAll('button')).map((b) => b.textContent.trim())),
      inScope: [!!document.querySelector('#mr-inscope'), !!document.querySelector('#mrws-inscope')],
      descs: Array.from(document.querySelectorAll('.mr-card .desc')).map((d) => d.textContent.trim()),
    }));
    if (JSON.stringify(layout.titles) !== JSON.stringify(['⚙ HTTP match and replace rules', '⚙ WebSocket match and replace rules'])) throw new Error('section titles wrong: ' + JSON.stringify(layout.titles));
    if (JSON.stringify(layout.httpHeads) !== JSON.stringify(['Enabled', 'Item', 'Name', 'Match', 'Replace', 'Type', 'Comment'])) throw new Error('HTTP rule columns wrong: ' + JSON.stringify(layout.httpHeads));
    if (JSON.stringify(layout.wsHeads) !== JSON.stringify(['Enabled', 'Direction', 'Match', 'Replace'])) throw new Error('WebSocket rule columns wrong: ' + JSON.stringify(layout.wsHeads));
    for (const t of layout.tools) if (JSON.stringify(t) !== JSON.stringify(['Add', 'Edit', 'Remove', 'Up', 'Down'])) throw new Error('toolbar wrong: ' + JSON.stringify(t));
    if (layout.tools.length !== 2) throw new Error('expected a toolbar per section, saw ' + layout.tools.length);
    if (!layout.inScope[0] || !layout.inScope[1]) throw new Error('both sections need an "Only apply to in-scope items" switch');
    step('pageLayout', layout);

    // the WebSocket in-scope switch is its own setting and persists
    await page.locator('#mrws-inscope').check();
    await page.waitForTimeout(700);
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await mrh.openMatchReplace(page);
    const wsInScope = await page.locator('#mrws-inscope').isChecked();
    if (!wsInScope) throw new Error('the WebSocket in-scope switch did not persist');
    const httpInScope = await page.locator('#mr-inscope').isChecked();
    if (httpInScope) throw new Error('the HTTP in-scope switch should still be off (separate settings)');
    await page.locator('#mrws-inscope').uncheck();
    await page.waitForTimeout(500);

    // 2. the dialog's shape
    await page.locator('#mr-add').click();
    await page.waitForSelector('#mr-dialog-overlay .mr-dialog', { timeout: 8000 });
    await page.waitForTimeout(350);
    const dlg = await page.evaluate(() => ({
      title: document.querySelector('#mr-dlg-title').textContent.trim(),
      tabs: Array.from(document.querySelectorAll('.mr-mode-tab')).map((t) => t.textContent.trim()),
      activeTab: (document.querySelector('.mr-mode-tab.active') || {}).textContent.trim(),
      kinds: Array.from(document.querySelectorAll('#mr-f-kind option')).map((o) => o.value),
      placeholders: { match: document.querySelector('#mr-f-pattern').placeholder, replace: document.querySelector('#mr-f-replacement').placeholder },
      regex: !!document.querySelector('#mr-f-regex'),
      panes: [document.querySelector('#mr-sample-label').textContent.trim(), document.querySelector('#mr-auto-label').textContent.trim()],
      sample: document.querySelector('#mr-orig').value.split('\n').slice(0, 5),
      gutters: [document.querySelector('#mr-orig-ln').textContent.trim().split('\n').length, document.querySelector('#mr-auto-ln').textContent.trim().split('\n').length],
      buttons: Array.from(document.querySelectorAll('#mr-dialog-overlay .mr-pane-head button, #mr-dialog-overlay .app-dialog-foot button')).map((b) => b.textContent.trim()),
    }));
    if (dlg.title !== 'Add match/replace rule') throw new Error('dialog title wrong: ' + dlg.title);
    if (JSON.stringify(dlg.tabs) !== JSON.stringify(['Settings mode', 'Script mode']) || dlg.activeTab !== 'Settings mode') throw new Error('mode tabs wrong: ' + JSON.stringify({ t: dlg.tabs, a: dlg.activeTab }));
    const wantKinds = ['request_header', 'request_body', 'response_header', 'response_body', 'request_parameter_name', 'request_parameter_value', 'request_first_line'];
    if (JSON.stringify(dlg.kinds.slice(0, 7)) !== JSON.stringify(wantKinds)) throw new Error('Type list should start with Burp\'s order: ' + JSON.stringify(dlg.kinds.slice(0, 8)));
    if (!/leave blank to add a new header/.test(dlg.placeholders.match)) throw new Error('Match placeholder wrong: ' + dlg.placeholders.match);
    if (!/leave blank to remove/.test(dlg.placeholders.replace)) throw new Error('Replace placeholder wrong: ' + dlg.placeholders.replace);
    if (!dlg.regex) throw new Error('the Regex match checkbox is missing');
    if (JSON.stringify(dlg.panes) !== JSON.stringify(['Original request', 'Auto-modified request'])) throw new Error('preview pane titles wrong: ' + JSON.stringify(dlg.panes));
    if (dlg.gutters[0] < 8) throw new Error('the original pane should carry line numbers: ' + JSON.stringify(dlg.gutters));
    for (const b of ['Test', 'Cancel', 'OK']) if (!dlg.buttons.includes(b)) throw new Error('dialog button missing: ' + b);
    if (!dlg.sample[0].startsWith('POST /update HTTP/2') || !dlg.sample[1].startsWith('Host: example.com')) throw new Error('default sample wrong: ' + JSON.stringify(dlg.sample));
    step('dialogShape', { title: dlg.title, tabs: dlg.tabs, kinds: dlg.kinds.length, panes: dlg.panes, sample: dlg.sample[0], buttons: dlg.buttons });

    // 3. live preview as you type + the Test button
    await page.locator('#mr-f-pattern').fill('^User-Agent:.*$');
    await page.locator('#mr-f-replacement').fill('User-Agent: Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)');
    await page.waitForFunction(() => /iPhone/.test(document.querySelector('#mr-auto').value), null, { timeout: 8000 });
    const prev1 = await page.evaluate(() => ({ auto: document.querySelector('#mr-auto').value, note: document.querySelector('#mr-preview-note').textContent.trim(), lines: document.querySelector('#mr-auto-ln').textContent.trim().split('\n').length }));
    if (/Windows NT/.test(prev1.auto)) throw new Error('the preview did not replace the User-Agent: ' + prev1.auto.slice(0, 200));
    if (!/iPhone/.test(prev1.auto)) throw new Error('the preview is missing the replacement');
    if (!prev1.note) throw new Error('the preview should say whether it matched');
    if (prev1.lines < 8) throw new Error('the auto-modified pane should carry line numbers');
    // Reset restores the sample, and Test re-runs the rule
    await page.locator('#mr-orig').fill('GET /other HTTP/1.1\nHost: example.com\nUser-Agent: curl/8.0\n\n');
    await page.waitForFunction(() => /GET \/other/.test(document.querySelector('#mr-auto').value), null, { timeout: 8000 });
    await page.locator('#mr-sample-reset').click();
    await page.waitForFunction(() => /POST \/update/.test(document.querySelector('#mr-orig').value), null, { timeout: 8000 });
    await page.locator('#mr-test').click();
    await page.waitForFunction(() => /iPhone/.test(document.querySelector('#mr-auto').value), null, { timeout: 8000 });
    step('livePreview', { autoLine4: prev1.auto.split('\n')[3], note: prev1.note, gutterLines: prev1.lines, resetAndTest: true });

    // 4. blank Match + "Name: value" Replace adds the header — preview note + real proxy
    await page.locator('#mr-f-pattern').fill('');
    await page.locator('#mr-f-replacement').fill('X-Added: yes');
    await page.waitForFunction(() => /X-Added: yes/.test(document.querySelector('#mr-auto').value), null, { timeout: 8000 });
    const addNote = (await page.locator('#mr-preview-note').innerText()).trim();
    if (!/added as a new header/i.test(addNote)) throw new Error('the preview should explain the add: ' + addNote);
    await page.locator('#mr-ok').click();
    await page.waitForFunction(() => !document.querySelector('#mr-dialog-overlay'), null, { timeout: 8000 });
    await page.waitForTimeout(600);
    const r1 = await sendViaProxy(proxy, `http://127.0.0.1:${originPort}/p61-add`, { Referer: 'http://ref.example/' });
    if (!/X-Added: yes/i.test(r1.body) && lastReq.headers['x-added'] !== 'yes') throw new Error('the add-header rule did not reach the origin: ' + JSON.stringify({ body: r1.body, added: lastReq.headers['x-added'] }));
    step('blankMatchAddsHeader', { note: addNote, originSawAdded: lastReq.headers['x-added'] });

    // 5. blank Replace removes the matched header (preview + proxy)
    await mrh.addRule(page, { kind: 'request_header', mode: 'regex', pattern: '^Referer:.*$', replacement: '', comment: 'Hide Referer header' });
    await page.waitForTimeout(600);
    const r2 = await sendViaProxy(proxy, `http://127.0.0.1:${originPort}/p61-rm`, { Referer: 'http://ref.example/' });
    if (lastReq.headers['referer']) throw new Error('the remove-header rule did not apply: ' + JSON.stringify(lastReq.headers['referer']));
    step('blankReplaceRemovesHeader', { originSawReferer: lastReq.headers['referer'] || '(removed)', rules: await mrh.ruleCount(page, 'http') });

    // 6. an invalid regex is refused inside the dialog
    await page.locator('#mr-add').click();
    await mrh.dialogFill(page, { kind: 'request_header', mode: 'regex', pattern: '(', replacement: 'X: y' });
    await page.locator('#mr-ok').click();
    await page.waitForFunction(() => /Invalid regular expression/i.test(document.querySelector('#mr-dlg-err')?.textContent || ''), null, { timeout: 6000 });
    const errMsg = (await page.locator('#mr-dlg-err').innerText()).trim();
    const stillOpen = await page.locator('#mr-dialog-overlay .mr-dialog').count();
    if (!stillOpen) throw new Error('the dialog closed on an invalid regex');
    await page.locator('#mr-cancel').click();
    await page.waitForFunction(() => !document.querySelector('#mr-dialog-overlay'), null, { timeout: 6000 });
    if ((await mrh.ruleCount(page, 'http')) !== 2) throw new Error('the refused rule was saved anyway');
    step('invalidRegexRefused', { message: errMsg.slice(0, 90), rules: await mrh.ruleCount(page, 'http') });

    // 7. Script mode: preview and a real proxied request rewritten by the JavaScript body
    await page.locator('#mr-add').click();
    await page.waitForSelector('#mr-dialog-overlay .mr-dialog', { timeout: 8000 });
    await page.locator('#mr-tab-script').click();
    await page.locator('#mr-f-kind').selectOption('request_header');
    await page.locator('#mr-f-script').fill('return text.replace(/^User-Agent:.*$/, "User-Agent: scripted-by-dkproxy");');
    await page.waitForFunction(() => /scripted-by-dkproxy/.test(document.querySelector('#mr-auto').value), null, { timeout: 8000 });
    const scriptPrev = (await page.locator('#mr-auto').inputValue()).split('\n')[3];
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79p61-dialog-script.png') });
    await page.locator('#mr-ok').click();
    await page.waitForFunction(() => !document.querySelector('#mr-dialog-overlay'), null, { timeout: 8000 });
    await page.waitForTimeout(600);
    const types = await mrh.ruleCol(page, 'http', 'Type');
    if (!types.includes('Script')) throw new Error('the script rule should show Type = Script: ' + JSON.stringify(types));
    const r3 = await sendViaProxy(proxy, `http://127.0.0.1:${originPort}/p61-script`, { 'User-Agent': 'curl/8.4.0' });
    if (lastReq.headers['user-agent'] !== 'scripted-by-dkproxy') throw new Error('the script rule did not rewrite the proxied request: ' + JSON.stringify(lastReq.headers['user-agent']));
    step('scriptMode', { previewLine4: scriptPrev, types, originSawUA: lastReq.headers['user-agent'] });

    // 8. Edit shows the stored values; Up/Down reorder; Remove deletes; all persist
    const order0 = await mrh.ruleCol(page, 'http', 'Match');
    const idxScript = (await mrh.ruleTable(page, 'http')).rows.find((r) => r.cells[5] === 'Script').idx;
    await page.locator(`#mr-http-table tbody tr[data-idx="${idxScript}"]`).click();
    await page.locator('#mr-edit').click();
    await page.waitForSelector('#mr-dialog-overlay .mr-dialog', { timeout: 8000 });
    const editState = await page.evaluate(() => ({
      title: document.querySelector('#mr-dlg-title').textContent.trim(),
      scriptTab: document.querySelector('#mr-tab-script').classList.contains('active'),
      script: document.querySelector('#mr-f-script').value,
      kind: document.querySelector('#mr-f-kind').value,
    }));
    if (editState.title !== 'Edit match/replace rule') throw new Error('edit title wrong: ' + editState.title);
    if (!editState.scriptTab || !/scripted-by-dkproxy/.test(editState.script)) throw new Error('the script was not loaded into the dialog: ' + JSON.stringify(editState));
    await page.locator('#mr-cancel').click();
    await page.waitForFunction(() => !document.querySelector('#mr-dialog-overlay'), null, { timeout: 6000 });
    await page.locator('#mr-up').click();
    await page.waitForTimeout(500);
    const orderAfterUp = await mrh.ruleCol(page, 'http', 'Match');
    const movedTo = orderAfterUp.indexOf('script');
    if (movedTo !== (await mrh.ruleTable(page, 'http')).rows.find((r) => r.cells[5] === 'Script').idx) throw new Error('the script row index moved unexpectedly');
    if (orderAfterUp[1] !== 'script') throw new Error('Up did not move the selected rule: ' + JSON.stringify({ before: order0, after: orderAfterUp }));
    await page.locator('#mr-remove').click();
    await page.waitForTimeout(500);
    const afterRemove = await mrh.ruleCount(page, 'http');
    if (afterRemove !== 2) throw new Error('Remove did not delete the selected rule: ' + afterRemove);
    await page.waitForTimeout(600);
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await mrh.openMatchReplace(page);
    await page.waitForFunction(() => document.querySelectorAll('#mr-http-table tbody tr[data-idx]').length === 2, null, { timeout: 10000 });
    const persisted = await mrh.ruleTable(page, 'http');
    if (persisted.rows.length !== 2) throw new Error('rules not persisted: ' + persisted.rows.length);
    step('editReorderRemove', { order0, orderAfterUp, editTitle: editState.title, removed: true, persistedRows: persisted.rows.length });

    // 9. the WebSocket section: its own kinds, Direction column, preview, stored rule
    const wsKinds = await mrh.kindValues(page, 'ws');
    if (!wsKinds.includes('ws_to_server') || !wsKinds.includes('ws_to_client')) throw new Error('WS kinds missing: ' + JSON.stringify(wsKinds));
    await page.locator('#mrws-add').click();
    await page.waitForSelector('#mr-dialog-overlay .mr-dialog', { timeout: 8000 });
    await page.waitForTimeout(300);
    const wsDlg = await page.evaluate(() => ({ label: document.querySelector('#mr-sample-label').textContent.trim(), sample: document.querySelector('#mr-orig').value }));
    if (wsDlg.label !== 'Original WebSocket message') throw new Error('WS preview label wrong: ' + wsDlg.label);
    await page.locator('#mr-f-kind').selectOption('ws_to_server');
    await page.locator('#mr-f-pattern').fill('secret');
    await page.locator('#mr-f-replacement').fill('[redacted]');
    await page.waitForFunction(() => /\[redacted\]/.test(document.querySelector('#mr-auto').value), null, { timeout: 8000 });
    const wsPrev = await page.locator('#mr-auto').inputValue();
    await page.locator('#mr-ok').click();
    await page.waitForFunction(() => !document.querySelector('#mr-dialog-overlay'), null, { timeout: 8000 });
    await page.waitForTimeout(600);
    const wsRows = await mrh.ruleRows(page, 'ws');
    if (wsRows.length !== 1 || wsRows[0][1] !== 'To server' || !wsRows[0][2].includes('secret')) throw new Error('WS rule row wrong: ' + JSON.stringify(wsRows));
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79p61-page.png') });
    step('wsSection', { kinds: wsKinds.length, preview: wsPrev, row: wsRows[0] });

    await page.locator('#theme-btn').click();
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79p61-page-dark.png') });
    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R79 P61 SMOKE FAILED:', results.failure);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r79p61-failure.png') }); } catch (_) {}
  } finally { await browser.close(); try { origin.close(); } catch (_) {} }
  fs.writeFileSync(path.join(SHOT_DIR, 'r79p61-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
