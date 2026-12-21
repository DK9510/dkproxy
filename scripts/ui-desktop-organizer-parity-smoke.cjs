// Organizer parity smoke (clone R5): Open Suite-style extras on top of the existing Organizer —
// collection search, tool filter, Length + Time columns, combined filter summary, status filter,
// and persistence. Seeds two proxy flows into Organizer via HTTP history → Send to Organizer.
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
    res.end('organizer parity origin body for ' + req.url + ' 0123456789');
  });
  await new Promise((r) => origin.listen(originPort, '127.0.0.1', r));
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  await __dlg.install(page);
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'org-parity-' + Date.now();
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

    // Send both captured flows to Organizer from HTTP history.
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 12000 });
    await page.waitForFunction(() => document.querySelectorAll('#history-table tbody tr').length >= 2, null, { timeout: 8000 });
    await page.locator('#history-table tbody tr').first().click();
    await flowCtx(page, 'organizer');
    await page.waitForTimeout(500);
    await page.locator('#history-table tbody tr').nth(1).click();
    await flowCtx(page, 'organizer');
    await page.waitForTimeout(500);
    await nav(page, 'organizer');
    await page.waitForSelector('#organizer-table tbody tr', { timeout: 10000 });
    await page.waitForFunction(() => document.querySelectorAll('#organizer-table tbody tr').length >= 2, null, { timeout: 8000 });

    // Columns: Open Suite adds length + time; our table now has Len and Time.
    const headers = (await page.locator('#organizer-table thead th').allInnerTexts()).map((s) => s.trim());
    for (const h of ['Length', 'Time', 'Tool', 'Status code', 'Notes']) if (!headers.includes(h)) throw new Error('organizer header missing ' + h + ': ' + headers.join(','));
    const cells = await page.locator('#organizer-table tbody tr').first().locator('td').count();
    if (cells !== headers.length) throw new Error(`organizer row cells ${cells} != headers ${headers.length}`);
    const rowText = (await page.locator('#organizer-table tbody').innerText()).replace(/\s+/g, ' ');
    if (!/proxy/i.test(rowText)) throw new Error('organizer row missing proxy tool');
    if (!/\/one|\/two/.test(rowText)) throw new Error('organizer row missing request path: ' + rowText.slice(0, 160));
    if (!headers.includes('Highlight')) throw new Error('highlight column missing');
    // R79 O1: Burp's Organizer column order (# Time Status Tool Method Host Path Query Param count
    // Status code Length Notes) with dkproxy's checkbox column first and Highlight last.
    const orgWant = ['', '#', 'Time', 'Status', 'Tool', 'Method', 'Host', 'Path', 'Query', 'Param count', 'Status code', 'Length', 'Notes', 'Highlight'];
    if (headers.join('|') !== orgWant.join('|')) throw new Error('organizer column order drifted from Burp: ' + headers.join('|'));
    step('tableColumns', { headers, rows: await page.locator('#organizer-table tbody tr').count() });

    // Tool filter.
    const toolOptions = (await page.locator('#org-tool option').allInnerTexts()).map((s) => s.trim());
    // R79 P24b: extension-generated traffic (Param Miner) is a filterable tool, like Burp's "Extension"
    if (toolOptions.join('|') !== 'All tools|Proxy|Repeater|Intruder|Param Miner') throw new Error('tool filter options wrong: ' + toolOptions.join('|'));
    await page.locator('#org-tool').selectOption('repeater');
    await page.waitForFunction(() => document.querySelector('#org-summary')?.textContent.includes('tool repeater'), null, { timeout: 5000 });
    if (await page.locator('#organizer-table tbody tr').count() !== 0) throw new Error('tool filter repeater should show 0 rows');
    const sumRepeater = await page.locator('#org-summary').innerText();
    if (!/0 item\(s\)/.test(sumRepeater)) throw new Error('summary should show 0 items: ' + sumRepeater);
    await page.locator('#org-tool').selectOption('proxy');
    await page.waitForFunction(() => document.querySelector('#org-summary')?.textContent.includes('tool proxy'), null, { timeout: 5000 });
    if (await page.locator('#organizer-table tbody tr').count() < 2) throw new Error('tool filter proxy should show the 2 captured rows');
    await page.locator('#org-tool').selectOption('');
    await page.waitForFunction(() => !document.querySelector('#org-summary')?.textContent.includes('tool '), null, { timeout: 5000 });
    step('toolFilter', { options: toolOptions, proxyRows: await page.locator('#organizer-table tbody tr').count(), repeaterRows: 0 });

    // New collection + collection search.
    await __dlg.plan(page, { accept: true, value: 'Follow-up' });
    await page.locator('#org-new-col').click();
    await page.waitForSelector('.org-col-item[data-col="Follow-up"]', { timeout: 6000 });
    await page.locator('#org-col-search').fill('follow');
    await page.waitForTimeout(250);
    let colLabels = (await page.locator('.org-col-item .org-col-name').allInnerTexts()).map((s) => s.trim());
    if (colLabels.join('|') !== 'All items|Follow-up') throw new Error('collection search "follow" wrong: ' + colLabels.join('|'));
    await page.locator('#org-col-search').fill('zzzz');
    await page.waitForTimeout(250);
    colLabels = (await page.locator('.org-col-item .org-col-name').allInnerTexts()).map((s) => s.trim());
    if (colLabels.join('|') !== 'All items|Follow-up') throw new Error('collection search no-match should hide Inbox but keep the active Follow-up: ' + colLabels.join('|'));
    if (await page.locator('.org-col-empty').count() !== 1) throw new Error('empty collection search hint missing');
    await page.locator('#org-col-search').fill('');
    await page.waitForTimeout(250);
    colLabels = (await page.locator('.org-col-item .org-col-name').allInnerTexts()).map((s) => s.trim());
    if (colLabels.join('|') !== 'All items|Inbox|Follow-up') throw new Error('collection search clear wrong: ' + colLabels.join('|'));
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(SHOT_DIR, '83-organizer-parity.png') });
    step('collectionSearch', { found: 'All items|Follow-up', noMatch: 'All items + active Follow-up', cleared: colLabels.join('|') });

    // Status filter + combined summary; then reset.
    // R27: the empty Follow-up collection shows the centred empty state (no filter bar); switch to Inbox first.
    await page.locator('.org-col-item[data-col="Inbox"]').click();
    await page.waitForFunction(() => document.querySelectorAll('#organizer-table tbody tr').length >= 2, null, { timeout: 6000 });
    await page.locator('#org-status').selectOption('Done');
    await page.waitForFunction(() => /0 item\(s\)/.test(document.querySelector('#org-summary')?.textContent || ''), null, { timeout: 6000 });
    if (await page.locator('#organizer-table tbody tr').count() !== 0) throw new Error('status Done should show 0 rows for new items');
    await page.locator('#org-status').selectOption('');
    await page.locator('.org-col-item[data-col="Inbox"]').click();
    await page.waitForFunction(() => document.querySelectorAll('#organizer-table tbody tr').length >= 2, null, { timeout: 6000 });
    await page.locator('#org-tool').selectOption('proxy');
    await page.waitForTimeout(300);
    const combined = await page.locator('#org-summary').innerText();
    if (!combined.includes('collection Inbox') || !combined.includes('tool proxy') || !combined.includes('2 item(s)')) throw new Error('combined summary wrong: ' + combined);
    await page.locator('#org-tool').selectOption('');
    step('statusAndSummary', { emptyDone: true, combined: combined.replace(/\s+/g, ' ').slice(0, 130) });

    // Reload: items persist, new columns and filters still available.
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#nav-tabs', { timeout: 12000 });
    await nav(page, 'organizer');
    await page.waitForSelector('#organizer-table tbody tr', { timeout: 10000 });
    await page.waitForFunction(() => document.querySelectorAll('#organizer-table tbody tr').length >= 2, null, { timeout: 8000 });
    if (await page.locator('#org-tool').count() !== 1 || await page.locator('#org-col-search').count() !== 1) throw new Error('organizer filters missing after reload');
    const h2 = (await page.locator('#organizer-table thead th').allInnerTexts()).map((s) => s.trim());
    if (!h2.includes('Length') || !h2.includes('Time')) throw new Error('columns lost after reload: ' + h2.join(','));
    await page.locator('.org-col-item[data-col="Follow-up"]').click();
    await page.waitForTimeout(400);
    if (!/0 item\(s\)/.test(await page.locator('#org-summary').innerText())) throw new Error('empty Follow-up collection summary wrong');
    // R79 O1: an empty collection still shows the table shell (header row) + the hint, no rows.
    if (await page.locator('#organizer-table thead th').count() !== 14) throw new Error('empty collection lost the Organizer table header');
    if (await page.locator('#organizer-table tbody tr').count() !== 0) throw new Error('empty collection should have zero rows');
    if (!(await page.locator('.org-empty-hint').count())) throw new Error('empty collection hint missing');
    step('reloadPersistence', { rows: 2, followUpEmpty: true, columns: h2.length });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('ORGANIZER PARITY SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '84-organizer-parity-failure.png') }); } catch (_) {}
  } finally { await browser.close(); try { origin.close(); } catch (_) {} }
  fs.writeFileSync(path.join(SHOT_DIR, 'organizer-parity-smoke-result.json'), JSON.stringify(results, null, 2));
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
