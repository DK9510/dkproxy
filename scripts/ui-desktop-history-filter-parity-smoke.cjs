// R55 smoke, rewritten for R79 P32 — Proxy → HTTP history filter is Burp's dialog now.
//
// The tab's bar is Burp's: "Filter settings: <summary>" (a link that opens the dialog), the search
// box, the "Filter on" master switch and the Columns / Refresh / Clear all buttons. The old inline
// selects and checkboxes are gone. What this proves, against a real local origin (6 seeded flows:
// text/plain, JSON 404, image 500, HTML query, .png, .css):
//   · the bar shape (summary link + search + Filter on, no inline filter controls);
//   · the dialog carries Burp's dialog label for label: HTTP history filter, Settings mode / Script
//     mode, Filter by request type / method / MIME type / status code / search term / file extension
//     / annotation / listener, and Show all / Hide all / Revert changes / Convert to script / Cancel
//     / Apply / Apply & close;
//   · every settings-mode checkbox filters for real (methods, MIME classes, status classes, request
//     type, Show only / Hide extensions, notes, highlight, listener port) and the bar summary says so;
//   · the search box in the bar and the dialog's search term are the same value (literal, case
//     sensitive, regex, negative);
//   · Apply commits and keeps the dialog open, Apply & close commits and closes, Revert changes
//     restores the last applied state, Cancel discards the edits, Show all / Hide all do what they say;
//   · the filter is saved to localStorage (v2) and restored after a reload;
//   · Script mode runs a JS predicate per row, Convert to script renders the settings as a script, and
//     an invalid script is refused with an error instead of closing;
//   · the filtered empty state offers Clear filters, which resets everything.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.R55_ORIGIN_PORT || 19631);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('OK ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(300); }
function sendViaProxy(proxy, method, target, headers, body) {
  return new Promise((resolve, reject) => {
    const u = new URL(target);
    const req = http.request({ host: proxy.host, port: proxy.port, method, path: target, headers: Object.assign({ Host: u.host, Connection: 'close' }, headers || {}), timeout: 12000 }, (res) => {
      let b = ''; res.on('data', (d) => b += d); res.on('end', () => resolve({ status: res.statusCode, body: b }));
    });
    req.on('error', reject); req.setTimeout(12000, () => req.destroy(new Error('timeout'))); if (body) req.write(body); req.end();
  });
}
async function rows(page) {
  return page.evaluate(() => Array.from(document.querySelectorAll('#history-table tbody tr')).map((tr) => tr.innerText.replace(/\s+/g, ' ').trim()));
}
async function waitRows(page, n) {
  await page.waitForFunction((n) => document.querySelectorAll('#history-table tbody tr').length === n, n, { timeout: 8000 });
  await page.waitForTimeout(150);
}
async function bar(page) { return (await page.locator('#history-filter-open').innerText()).replace(/[\u25a4]/g, ' ').replace(/\s+/g, ' ').trim(); }
async function typeSearch(page, text) {
  await page.locator('#history-search').fill(text);
  await page.waitForTimeout(500);
}
async function openDialog(page) {
  await page.locator('#history-filter-open').click();
  await page.waitForSelector('#history-filter-dialog .hfd-dialog', { timeout: 8000 });
  await page.waitForTimeout(200);
}
async function applyClose(page) {
  await page.locator('#hfd-apply-close').click();
  await page.waitForSelector('#history-filter-dialog', { state: 'detached', timeout: 8000 });
  await page.waitForTimeout(400);
}
async function applyOpen(page) {
  await page.locator('#hfd-apply').click();
  await page.waitForTimeout(400);
}
async function showAllThenApplyClose(page) {
  await openDialog(page);
  await page.locator('#hfd-show-all').click();
  await applyClose(page);
}
// seed a note / highlight on one flow so the annotation filters have something to find
async function annotate(page, rowText, note, highlight) {
  const row = page.locator('#history-table tbody tr').filter({ hasText: rowText });
  await row.click();
  await page.waitForFunction((t) => (document.querySelector('#history-detail')?.innerText || '').includes(t), rowText, { timeout: 8000 });
  // R79 P46 — the note editor lives behind the Inspector rail's Notes tab now.
  await page.waitForSelector('#hd-insp-tab-notes', { timeout: 8000 });
  await page.locator('#hd-insp-tab-notes').click();
  await page.waitForSelector('#hd-note', { state: 'visible', timeout: 8000 });
  await page.waitForTimeout(300);
  await page.locator('#hd-note').fill(note || '');
  if (highlight !== undefined) await page.locator('#hd-highlight').selectOption(highlight);
  await page.locator('#hd-save-meta').click();
  await page.waitForFunction(() => /Saved/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 6000 });
  await page.waitForTimeout(400);
}

(async () => {
  const origin = http.createServer((req, res) => {
    if (req.url.startsWith('/beta-json')) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end('{"ok":false,"reason":"Missing Widget"}'); return; }
    if (req.url.startsWith('/gamma-image')) { res.writeHead(500, { 'Content-Type': 'image/png' }); res.end(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x01, 0x02])); return; }
    if (req.url.startsWith('/delta-html')) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end('<html><body><h1>Hello DELTA</h1><p id="marker">unique-token-xyz</p></body></html>'); return; }
    if (req.url.startsWith('/assets/logo.png')) { res.writeHead(200, { 'Content-Type': 'image/png' }); res.end(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x03, 0x04])); return; }
    if (req.url.startsWith('/style.css')) { res.writeHead(200, { 'Content-Type': 'text/css' }); res.end('body{color:#111}'); return; }
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('ALPHA plain body ' + req.method + ' ' + req.url);
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  const page = await context.newPage();
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'r55-' + Date.now();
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
    const base = `http://127.0.0.1:${ORIGIN_PORT}`;
    const sent = [
      await sendViaProxy(proxy, 'GET', base + '/alpha-text'),
      await sendViaProxy(proxy, 'POST', base + '/beta-json', { 'Content-Type': 'application/json' }, '{"name":"widget","count":2}'),
      await sendViaProxy(proxy, 'GET', base + '/gamma-image'),
      await sendViaProxy(proxy, 'GET', base + '/delta-html?page=2'),
      await sendViaProxy(proxy, 'GET', base + '/assets/logo.png'),
      await sendViaProxy(proxy, 'GET', base + '/style.css'),
    ];
    if (!sent.every((x) => x.status >= 200)) throw new Error('seed failed');
    await page.waitForTimeout(600);

    // ---- 1. the bar is Burp's: summary link + search + Filter on, and no inline filter controls ----
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 10000 });
    await waitRows(page, 6);
    const bar1 = await bar(page);
    if (bar1 !== 'Filter settings: showing all items') throw new Error('bar summary wrong: ' + bar1);
    for (const gone of ['#history-method', '#history-scope-only', '#history-mime', '#history-status', '#history-params-only', '#history-has-response', '#history-annotated', '#history-search-regex', '#history-search-case', '#history-search-negate']) {
      if (await page.locator(gone).count()) throw new Error('the inline filter control ' + gone + ' is still in the bar');
    }
    for (const need of ['#history-filter-open', '#history-filter-summary', '#history-search', '#history-filter-enabled']) {
      if (!(await page.locator(need).count())) throw new Error('missing bar control ' + need);
    }
    let r = await rows(page);
    if (r.length !== 6 || !r.some((x) => x.includes('/beta-json')) || !r.some((x) => x.includes('/style.css'))) throw new Error('expected 6 seeded rows: ' + JSON.stringify(r));
    step('bar', { summary: bar1, rows: 6, inlineControlsGone: 10 });

    // ---- 2. the dialog carries Burp's dialog label for label ----
    await openDialog(page);
    const dlg = await page.evaluate(() => ({
      title: (document.querySelector('#history-filter-dialog .app-dialog-head b') || {}).textContent || '',
      modes: Array.from(document.querySelectorAll('#history-filter-dialog .hfd-mode')).map((b) => b.textContent.trim()),
      activeMode: (document.querySelector('#history-filter-dialog .hfd-mode.active') || {}).textContent.trim(),
      sections: Array.from(document.querySelectorAll('#hfd-settings .hfd-title')).map((t) => t.textContent.trim()),
      labels: Array.from(document.querySelectorAll('#hfd-settings label')).map((l) => l.innerText.replace(/\s+/g, ' ').trim()),
      buttons: Array.from(document.querySelectorAll('#history-filter-dialog .app-dialog-foot button')).map((b) => b.textContent.trim()),
      methods: Array.from(document.querySelectorAll('#hfd-settings input[id^="hfd-method-"]')).map((i) => i.id.replace('hfd-method-', '') + ':' + i.checked),
      mimes: Array.from(document.querySelectorAll('#hfd-settings input[id^="hfd-mime-"]')).map((i) => i.id.replace('hfd-mime-', '') + ':' + i.checked),
      statuses: Array.from(document.querySelectorAll('#hfd-settings input[id^="hfd-status-"]')).map((i) => i.id.replace('hfd-status-', '') + ':' + i.checked),
      showExt: document.querySelector('#hfd-showext').value, hideExt: document.querySelector('#hfd-hideext').value,
      showExtOn: document.querySelector('#hfd-showext-on').checked, hideExtOn: document.querySelector('#hfd-hideext-on').checked,
      port: document.querySelector('#hfd-port').value,
      scriptHidden: document.querySelector('#hfd-script-wrap').hidden,
    }));
    if (dlg.title !== 'HTTP history filter') throw new Error('dialog title wrong: ' + dlg.title);
    if (JSON.stringify(dlg.modes) !== JSON.stringify(['Settings mode', 'Script mode']) || dlg.activeMode !== 'Settings mode') throw new Error('dialog modes wrong: ' + JSON.stringify(dlg.modes) + ' active=' + dlg.activeMode);
    const wantSections = ['Filter by request type', 'Filter by method', 'Filter by MIME type', 'Filter by status code', 'Filter by search term', 'Filter by file extension', 'Filter by annotation', 'Filter by listener'];
    if (JSON.stringify(dlg.sections) !== JSON.stringify(wantSections)) throw new Error('dialog sections wrong: ' + JSON.stringify(dlg.sections));
    const wantLabels = ['Show only in-scope items', 'Hide items without responses', 'Show only parameterized requests', 'GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'Other',
      'HTML', 'Script', 'XML', 'CSS', 'Other text', 'Images', 'Flash', 'Other binary',
      '2xx [success]', '3xx [redirection]', '4xx [request error]', '5xx [server error]',
      'Regex', 'Case sensitive', 'Negative search', 'Show only:', 'Hide:', 'Show only items with notes', 'Show only highlighted items', 'Port'];
    for (const want of wantLabels) {
      if (!dlg.labels.some((l) => l === want || l.startsWith(want + ' ') || l === want + ' ')) throw new Error('dialog label missing: ' + want + ' — ' + JSON.stringify(dlg.labels));
    }
    if (JSON.stringify(dlg.buttons) !== JSON.stringify(['Show all', 'Hide all', 'Revert changes', 'Convert to script', 'Cancel', 'Apply', 'Apply & close'])) throw new Error('dialog buttons wrong: ' + JSON.stringify(dlg.buttons));
    if (dlg.methods.some((x) => !x.endsWith(':true')) || dlg.mimes.some((x) => !x.endsWith(':true')) || dlg.statuses.some((x) => !x.endsWith(':true'))) throw new Error('every box should start ticked: ' + JSON.stringify({ m: dlg.methods, mi: dlg.mimes, s: dlg.statuses }));
    if (dlg.showExt !== 'asp,aspx,jsp,php' || dlg.hideExt !== 'png,ico,css,woff,woff2,ttf,svg') throw new Error('extension boxes should be prefilled with Burp defaults: ' + JSON.stringify([dlg.showExt, dlg.hideExt]));
    if (dlg.showExtOn || dlg.hideExtOn) throw new Error('the extension checkboxes should start unticked');
    if (dlg.port !== '' || !dlg.scriptHidden) throw new Error('port should be empty and the script pane hidden in settings mode');
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79-p32-history-filter-dialog.png') });
    step('dialogShape', { title: dlg.title, modes: dlg.modes, sections: dlg.sections.length, labels: dlg.labels.length, buttons: dlg.buttons });

    // ---- 3. Filter by method ----
    for (const m of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'Other']) await page.locator('#hfd-method-' + m).uncheck();
    await applyClose(page);
    await waitRows(page, 5);
    r = await rows(page);
    if (r.some((x) => x.includes('/beta-json'))) throw new Error('GET-only filter should hide the POST: ' + JSON.stringify(r));
    const methodBar = await bar(page);
    if (!/hiding POST, PUT, PATCH, DELETE, HEAD, OPTIONS and Other requests/.test(methodBar)) throw new Error('summary should name the hidden methods: ' + methodBar);
    await showAllThenApplyClose(page);
    await waitRows(page, 6);
    await openDialog(page);
    await page.locator('#hfd-method-POST').uncheck();
    await applyClose(page);
    await waitRows(page, 5);
    step('methodFilter', { getOnly: 5, withoutPost: 5, summary: methodBar });

    // ---- 4. Filter by MIME type (Burp's classes: JSON counts as Other text) ----
    await openDialog(page);
    await page.locator('#hfd-show-all').click();
    await page.locator('#hfd-mime-image').uncheck();
    await applyClose(page);
    await waitRows(page, 4); // gamma-image + logo.png gone
    r = await rows(page);
    if (r.some((x) => x.includes('/gamma-image') || x.includes('/assets/logo.png'))) throw new Error('MIME Images filter wrong: ' + JSON.stringify(r));
    const mimeBar = await bar(page);
    await openDialog(page);
    await page.locator('#hfd-mime-text').uncheck(); // Other text: text/plain + JSON
    await applyClose(page);
    await waitRows(page, 2); // only delta-html + style.css left
    r = await rows(page);
    if (!r.some((x) => x.includes('/delta-html')) || !r.some((x) => x.includes('/style.css'))) throw new Error('MIME Other text filter wrong: ' + JSON.stringify(r));
    step('mimeFilter', { imagesHidden: 4, otherTextHidden: 2, summary: mimeBar });

    // ---- 5. Filter by status code ----
    await openDialog(page);
    await page.locator('#hfd-show-all').click();
    await page.locator('#hfd-status-2').uncheck();
    await page.locator('#hfd-status-3').uncheck();
    await applyClose(page);
    await waitRows(page, 2);
    r = await rows(page);
    if (!r.some((x) => x.includes('404')) || !r.some((x) => x.includes('500'))) throw new Error('status filter wrong: ' + JSON.stringify(r));
    const statusBar = await bar(page);
    if (!/hiding 2xx and 3xx responses/.test(statusBar)) throw new Error('status summary wrong: ' + statusBar);
    step('statusFilter', { rows: 2, summary: statusBar });

    // ---- 6. Filter by request type ----
    await openDialog(page);
    await page.locator('#hfd-show-all').click();
    await page.locator('#hfd-scope').check();
    await applyClose(page);
    await waitRows(page, 6); // nothing is out of scope in a fresh project
    const scopeBar = await bar(page);
    if (!/hiding out of scope items/.test(scopeBar)) throw new Error('scope summary wrong: ' + scopeBar);
    await openDialog(page);
    await page.locator('#hfd-params').check();
    await page.locator('#hfd-noresponse').check();
    await applyClose(page);
    await waitRows(page, 2); // POST body + the ?page=2 request
    r = await rows(page);
    if (!r.some((x) => x.includes('/beta-json')) || !r.some((x) => x.includes('/delta-html'))) throw new Error('parameterized filter wrong: ' + JSON.stringify(r));
    const paramBar = await bar(page);
    if (!/showing only parameterized requests/.test(paramBar) || !/hiding items without responses/.test(paramBar)) throw new Error('request-type summary wrong: ' + paramBar);
    step('requestTypeFilter', { inScopeOnly: 6, parameterized: 2, summary: paramBar });

    // ---- 7. Filter by file extension ----
    await openDialog(page);
    await page.locator('#hfd-show-all').click();
    await page.locator('#hfd-hideext').fill('png,css');
    await page.locator('#hfd-hideext-on').check();
    await applyClose(page);
    await waitRows(page, 4);
    r = await rows(page);
    if (r.some((x) => x.includes('logo.png') || x.includes('style.css'))) throw new Error('hide-extension filter wrong: ' + JSON.stringify(r));
    const extBar = await bar(page);
    if (!/hiding specific extensions/.test(extBar)) throw new Error('hide-extension summary wrong: ' + extBar);
    await openDialog(page);
    await page.locator('#hfd-hideext-on').uncheck();
    await page.locator('#hfd-showext').fill('png');
    await page.locator('#hfd-showext-on').check();
    await applyClose(page);
    await waitRows(page, 1);
    r = await rows(page);
    if (!r[0].includes('logo.png')) throw new Error('show-only-extension filter wrong: ' + JSON.stringify(r));
    step('extensionFilter', { hidePngCss: 4, showOnlyPng: 1, summary: extBar });

    // ---- 8. Filter by annotation ----
    await showAllThenApplyClose(page);
    await waitRows(page, 6);
    await annotate(page, '/delta-html', 'R55 annotated flow — unique-note-abc');
    await annotate(page, '/alpha-text', '', 'green');
    await openDialog(page);
    await page.locator('#hfd-show-all').click();
    await page.locator('#hfd-notes').check();
    await applyClose(page);
    await waitRows(page, 1);
    r = await rows(page);
    if (!r[0].includes('/delta-html')) throw new Error('notes-only filter wrong: ' + JSON.stringify(r));
    await openDialog(page);
    await page.locator('#hfd-notes').uncheck();
    await page.locator('#hfd-highlight').check();
    await applyClose(page);
    await waitRows(page, 1);
    r = await rows(page);
    if (!r[0].includes('/alpha-text')) throw new Error('highlight-only filter wrong: ' + JSON.stringify(r));
    step('annotationFilter', { noted: 'delta-html', highlighted: 'alpha-text' });

    // ---- 9. Filter by listener port (dkproxy records the target port per flow) ----
    await openDialog(page);
    await page.locator('#hfd-show-all').click();
    await page.locator('#hfd-port').fill(String(ORIGIN_PORT));
    await applyClose(page);
    await waitRows(page, 6);
    await openDialog(page);
    await page.locator('#hfd-port').fill('1');
    await applyClose(page);
    await page.waitForFunction(() => /No items match the current filter/.test(document.querySelector('#history-table-wrap')?.innerText || ''), null, { timeout: 8000 });
    const portBar = await bar(page);
    if (!/showing only listener port 1/.test(portBar)) throw new Error('port summary wrong: ' + portBar);
    step('portFilter', { matchingPort: 6, wrongPort: 0, summary: portBar });

    // ---- 10. search: bar box and dialog field are one value ----
    await openDialog(page);
    await page.locator('#hfd-show-all').click();
    await page.locator('#hfd-port').fill('');
    await applyClose(page);
    await waitRows(page, 6);
    await typeSearch(page, 'WIDGET');
    await waitRows(page, 1);
    r = await rows(page);
    if (!r[0].includes('/beta-json')) throw new Error('literal search "WIDGET" should match the JSON body: ' + JSON.stringify(r));
    await openDialog(page);
    const shared = await page.locator('#hfd-search').inputValue();
    if (shared !== 'WIDGET') throw new Error('dialog search field does not mirror the bar: ' + shared);
    await page.locator('#hfd-case').check(); // case sensitive, applied from the dialog
    await applyClose(page);
    await page.waitForFunction(() => /No items match the current filter/.test(document.querySelector('#history-table-wrap')?.innerText || ''), null, { timeout: 8000 });
    await openDialog(page);
    await page.locator('#hfd-case').uncheck();
    await page.locator('#hfd-search').fill('unique-token-xyz');
    await applyClose(page);
    await waitRows(page, 1);
    r = await rows(page);
    if (!r[0].includes('/delta-html')) throw new Error('search in HTML body wrong: ' + JSON.stringify(r));
    await openDialog(page);
    await page.locator('#hfd-regex').check();
    await page.locator('#hfd-search').fill('(beta|gamma)-');
    await applyClose(page);
    await waitRows(page, 2);
    await openDialog(page);
    await page.locator('#hfd-negative').check();
    await applyClose(page);
    await waitRows(page, 4);
    r = await rows(page);
    if (r.some((x) => x.includes('/beta-json') || x.includes('/gamma-image'))) throw new Error('negative regex should exclude beta/gamma: ' + JSON.stringify(r));
    await typeSearch(page, 'alpha'); // plain negate from the bar, regex still on → "(alpha)" negated → 5 rows
    await waitRows(page, 5);
    step('searchShared', { barMirrorsDialog: shared, caseSensitiveNoMatch: true, bodySearch: 'delta-html', regexNegate: 4, plainNegate: 5 });

    // ---- 11. Apply keeps the dialog open, Revert restores, Cancel discards, Show all / Hide all ----
    await openDialog(page);
    await page.locator('#hfd-show-all').click();
    await page.locator('#hfd-search').fill('');
    await page.locator('#hfd-regex').uncheck();
    await page.locator('#hfd-negative').uncheck();
    await page.locator('#hfd-method-GET').uncheck();
    await page.locator('#hfd-method-POST').uncheck();
    await page.locator('#hfd-method-PUT').uncheck();
    await page.locator('#hfd-method-PATCH').uncheck();
    await page.locator('#hfd-method-DELETE').uncheck();
    await page.locator('#hfd-method-HEAD').uncheck();
    await page.locator('#hfd-method-OPTIONS').uncheck();
    await page.locator('#hfd-method-Other').uncheck();
    await applyOpen(page);
    const stillOpen = await page.locator('#history-filter-dialog .hfd-dialog').count();
    if (!stillOpen) throw new Error('Apply must keep the dialog open');
    await waitRows(page, 0);
    const allHiddenMsg = await page.locator('#history-table-wrap').innerText();
    if (!/No items match the current filter/.test(allHiddenMsg)) throw new Error('ticking no method should hide everything: ' + allHiddenMsg.slice(0, 120));
    await page.locator('#hfd-method-GET').check(); // an uncommitted edit
    await page.locator('#hfd-revert').click();
    const reverted = await page.evaluate(() => ({
      get: document.querySelector('#hfd-method-GET').checked, other: document.querySelector('#hfd-method-Other').checked,
      applyLabel: document.querySelector('#hfd-apply').textContent.trim(),
    }));
    if (reverted.get || reverted.other) throw new Error('Revert changes should restore the last applied state (every method unticked): ' + JSON.stringify(reverted));
    await page.locator('#hfd-status-2').uncheck();
    await page.locator('#hfd-cancel').click();
    await page.waitForSelector('#history-filter-dialog', { state: 'detached', timeout: 8000 });
    await page.waitForTimeout(300);
    await openDialog(page);
    const afterCancel = await page.evaluate(() => ({ s2: document.querySelector('#hfd-status-2').checked, g: document.querySelector('#hfd-method-GET').checked }));
    if (!afterCancel.s2 || afterCancel.g) throw new Error('Cancel must discard the edits: ' + JSON.stringify(afterCancel));
    await page.locator('#hfd-hide-all').click();
    const hiddenBoxes = await page.evaluate(() => ({ m: document.querySelector('#hfd-method-GET').checked, notes: document.querySelector('#hfd-notes').checked, hi: document.querySelector('#hfd-highlight').checked }));
    if (hiddenBoxes.m || !hiddenBoxes.notes || !hiddenBoxes.hi) throw new Error('Hide all should untick everything and keep notes+highlight only: ' + JSON.stringify(hiddenBoxes));
    await applyClose(page);
    await page.waitForFunction(() => /No items match the current filter/.test(document.querySelector('#history-table-wrap')?.innerText || ''), null, { timeout: 8000 });
    await showAllThenApplyClose(page);
    await waitRows(page, 6);
    step('applyRevertCancelShowHide', { applyKeepsOpen: !!stillOpen, reverted, afterCancel, hiddenBoxes, backTo: 6 });

    // ---- 12. Filter on/off master switch ----
    await openDialog(page);
    await page.locator('#hfd-show-all').click();
    await page.locator('#hfd-method-GET').uncheck(); // only the POST stays visible
    await applyClose(page);
    await waitRows(page, 1);
    await page.locator('#history-filter-enabled').uncheck();
    await waitRows(page, 6);
    if ((await bar(page)) !== 'Filter settings: filter off') throw new Error('filter-off summary wrong: ' + await bar(page));
    await page.locator('#history-filter-enabled').check();
    await waitRows(page, 1);
    step('filterOnOff', { off: 6, on: 1, summaryOff: 'Filter settings: filter off' });

    // ---- 13. persistence across a reload ----
    const savedRaw = await page.evaluate(() => localStorage.getItem('dkproxy.historyFilter.v2'));
    if (!savedRaw) throw new Error('the filter was not saved to localStorage (v2)');
    const saved = JSON.parse(savedRaw);
    if (saved.filter.methods.GET !== false || saved.filter.methods.POST !== true) throw new Error('saved filter wrong: ' + JSON.stringify(saved.filter.methods));
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 10000 });
    await page.waitForTimeout(900);
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 10000 });
    await waitRows(page, 1);
    await openDialog(page);
    const restored = await page.evaluate(() => ({ get: document.querySelector('#hfd-method-GET').checked, post: document.querySelector('#hfd-method-POST').checked }));
    if (restored.get || !restored.post) throw new Error('method boxes not restored after reload: ' + JSON.stringify(restored));
    await page.locator('#hfd-cancel').click();
    await page.waitForSelector('#history-filter-dialog', { state: 'detached', timeout: 8000 });
    step('persistence', { localStorage: 'v2', rowsAfterReload: 1, restored });

    // ---- 14. Script mode: a JS predicate per row, Convert to script, invalid script refused ----
    await openDialog(page);
    await page.locator('#hfd-mode-script').click();
    const scriptMode = await page.evaluate(() => ({ settingsHidden: document.querySelector('#hfd-settings').hidden, scriptShown: !document.querySelector('#hfd-script-wrap').hidden, active: document.querySelector('#hfd-mode-script').classList.contains('active') }));
    if (!scriptMode.settingsHidden || !scriptMode.scriptShown || !scriptMode.active) throw new Error('Script mode did not switch the panes: ' + JSON.stringify(scriptMode));
    await page.locator('#hfd-script').fill('return flow.status >= 400;');
    await applyClose(page);
    await waitRows(page, 2);
    r = await rows(page);
    if (!r.some((x) => x.includes('/beta-json')) || !r.some((x) => x.includes('/gamma-image'))) throw new Error('script filter wrong: ' + JSON.stringify(r));
    if ((await bar(page)) !== 'Filter settings: custom filter script') throw new Error('script summary wrong: ' + await bar(page));
    const scriptBar = await bar(page);
    // Convert to script: settings (2xx+3xx hidden) become a script that filters the same rows
    await openDialog(page);
    await page.locator('#hfd-mode-settings').click();
    await page.locator('#hfd-show-all').click();
    await page.locator('#hfd-status-2').uncheck();
    await page.locator('#hfd-status-3').uncheck();
    await page.locator('#hfd-convert').click();
    const converted = await page.locator('#hfd-script').inputValue();
    if (!/return true;/.test(converted) || !/\[2,3\]/.test(converted)) throw new Error('Convert to script did not render the settings: ' + converted.slice(0, 200));
    if (await page.locator('#hfd-settings').isVisible()) throw new Error('Convert to script should switch to Script mode');
    await applyClose(page);
    await waitRows(page, 2);
    // an invalid script is refused, the dialog stays open with the error
    await openDialog(page);
    await page.locator('#hfd-mode-script').click();
    await page.locator('#hfd-script').fill('return (;');
    await page.locator('#hfd-apply-close').click();
    await page.waitForTimeout(400);
    const badScript = await page.evaluate(() => ({ open: !!document.querySelector('#history-filter-dialog .hfd-dialog'), error: (document.querySelector('#hfd-error') || {}).textContent || '' }));
    if (!badScript.open || !/Invalid script/.test(badScript.error)) throw new Error('an invalid script should be refused with an error and keep the dialog open: ' + JSON.stringify(badScript));
    await page.locator('#hfd-script').fill("return flow.method === 'POST';");
    await applyClose(page);
    await waitRows(page, 1);
    r = await rows(page);
    if (!r[0].includes('/beta-json')) throw new Error('script mode POST filter wrong: ' + JSON.stringify(r));
    step('scriptMode', { scriptRows: 2, summary: scriptBar, convertedFirstLines: converted.split('\n').slice(0, 3), invalidRefused: badScript.error, postOnly: r[0].slice(0, 50) });

    // ---- 15. filtered empty state → Clear filters resets everything ----
    await openDialog(page);
    await page.locator('#hfd-mode-settings').click();
    await page.locator('#hfd-show-all').click();
    await applyClose(page);
    await waitRows(page, 6);
    await typeSearch(page, 'no-such-thing-zzz');
    await page.waitForFunction(() => /No items match the current filter/.test(document.querySelector('#history-table-wrap')?.innerText || ''), null, { timeout: 8000 });
    await page.screenshot({ path: path.join(SHOT_DIR, 'r55-history-filter-empty.png') });
    await page.locator('#history-reset-filters').click();
    await waitRows(page, 6);
    if ((await page.locator('#history-search').inputValue()) !== '') throw new Error('Clear filters did not clear the search box');
    if ((await bar(page)) !== 'Filter settings: showing all items') throw new Error('Clear filters did not reset the summary: ' + await bar(page));
    step('clearFilters', { resetTo: 6, summary: await bar(page), searchCleared: true });

    // ---- 16. R79 P33 — "Show only in-scope items" uses the scope on screen, not the flag the Go
    //          side froze at capture time: a scope set AFTER the traffic was captured must still hide
    //          the out-of-scope rows ----
    await openDialog(page);
    await page.locator('#hfd-mode-settings').click();
    await page.locator('#hfd-show-all').click();
    await applyClose(page);
    await waitRows(page, 6);
    // three more flows to a second hostname (localhost is the same origin) so scope can separate them
    for (const p of ['/local-one', '/local-two', '/local-three']) await sendViaProxy(proxy, 'GET', `http://localhost:${ORIGIN_PORT}${p}`);
    await page.waitForTimeout(500);
    await page.locator('#history-refresh').click();
    await waitRows(page, 9);
    // set the scope NOW — after every flow already exists — to include only localhost
    await nav(page, 'target');
    await page.locator('.subtab[data-tsub="scope"]').click();
    await page.waitForSelector('#scope-include-table', { timeout: 8000 });
    await page.locator('#scope-advanced').check();
    await page.waitForSelector('#scope-logging-prompt .oos-dialog', { timeout: 8000 });
    await page.locator('#oos-no').click();
    await page.waitForSelector('#scope-logging-prompt', { state: 'detached', timeout: 8000 });
    await page.locator('#scope-include-add').click();
    await page.waitForSelector('#scope-dialog', { timeout: 8000 });
    await page.locator('#scope-dlg-host').fill('^localhost$');
    await page.locator('#scope-dlg-ok').click();
    await page.waitForFunction(() => !document.querySelector('#scope-dialog'), null, { timeout: 8000 });
    await page.waitForSelector('#scope-logging-prompt .oos-dialog', { timeout: 8000 });
    await page.locator('#oos-no').click();
    await page.waitForSelector('#scope-logging-prompt', { state: 'detached', timeout: 8000 });
    await page.waitForFunction(() => /^Saved /.test((document.querySelector('#scope-status')?.textContent || '').trim()), null, { timeout: 8000 });
    // back to Proxy history: tick "Show only in-scope items"
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 10000 });
    await page.waitForTimeout(600);
    await openDialog(page);
    await page.locator('#hfd-scope').check();
    await applyClose(page);
    await waitRows(page, 3);
    r = await rows(page);
    if (!r.every((x) => x.includes('localhost'))) throw new Error('Show only in-scope items still shows out-of-scope rows: ' + JSON.stringify(r.map((x) => x.slice(0, 60))));
    const scopeBarP33 = await bar(page);
    if (!/hiding out of scope items/.test(scopeBarP33)) throw new Error('scope summary wrong: ' + scopeBarP33);
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79-p33-in-scope-only.png') });
    // and unticking brings the other six back
    await openDialog(page);
    await page.locator('#hfd-scope').uncheck();
    await applyClose(page);
    await waitRows(page, 9);
    step('inScopeOnlyUsesLiveScope', { inScope: 3, allRows: 9, summary: scopeBarP33, rowSample: r[0].slice(0, 60) });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R55 SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r55-failure.png') }); } catch (_) {}
  } finally { await context.close(); await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'r55-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
