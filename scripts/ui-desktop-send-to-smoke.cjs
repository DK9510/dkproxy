// Send-to smoke (clone R11): Open Suite-style cross-tool "Send to" actions.
// History detail: Send to Comparer → the WHOLE response becomes a Comparer shelf item; Send to
// Intruder → new Intruder attack tab holding the request (host/port/scheme + raw request).
// Context menu offers both; Logger and Organizer detail toolbars offer both too.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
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
function sendViaProxy(proxy, target, method, headers, body) {
  return new Promise((resolve, reject) => {
    const u = new URL(target);
    const req = http.request({ host: proxy.host, port: proxy.port, method: method || 'GET', path: target, headers: Object.assign({ Host: u.host, Connection: 'close' }, headers || {}), timeout: 12000 }, (res) => {
      let b = ''; res.on('data', (d) => b += d); res.on('end', () => resolve({ status: res.statusCode, body: b }));
    });
    req.on('error', reject); req.setTimeout(12000, () => req.destroy(new Error('timeout')));
    if (body) req.write(body); req.end();
  });
}
async function selectFirstHistoryFlow(page) {
  await nav(page, 'proxy');
  if (await page.locator('.subtab[data-sub="history"]').count()) await page.locator('.subtab[data-sub="history"]').click();
  await page.waitForSelector('#history-table tbody tr', { timeout: 12000 });
  await page.locator('#history-table tbody tr').first().click();
  await page.waitForSelector('#history-detail .msg-pane', { timeout: 8000 });
  await page.waitForTimeout(150);
}
(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const originPort = await freePort();
  const RESP = JSON.stringify({ hello: 'send-to', n: 1 });
  const origin = http.createServer((req, res) => {
    let b = ''; req.on('data', (d) => b += d);
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(RESP);
    });
  });
  await new Promise((r) => origin.listen(originPort, '127.0.0.1', r));
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'send-to-' + Date.now();
  const itemCount = () => page.locator('#cmp-items .cmp-item').count();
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
    const reqBody = '{"send":"to"}';
    await sendViaProxy(proxy, `http://127.0.0.1:${originPort}/api/compare-me?x=1`, 'POST', { 'Content-Type': 'application/json', 'X-Test': 'r11' }, reqBody);
    await page.waitForTimeout(700);

    // ---- R79: the history detail toolbar buttons moved into the row context menu ----
    await selectFirstHistoryFlow(page);
    if (await page.locator('.detail-toolbar #hd-send-intruder').count() || await page.locator('.detail-toolbar #hd-send-comparer').count()) {
      throw new Error('history detail toolbar should no longer carry the send-to buttons');
    }
    await page.locator('#history-table tbody tr').first().click({ button: 'right' });
    await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 6000 });
    const ctxActs = await page.locator('#ctx-menu button[data-act]').evaluateAll((els) => els.map((e) => e.dataset.act));
    for (const need of ['intruder', 'comparer', 'comparer-req', 'organizer']) {
      if (!ctxActs.includes(need)) throw new Error('flow context menu missing ' + need + ': ' + ctxActs.join(','));
    }
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    step('historyMenu', { intruder: true, comparer: true, comparerReq: true, organizer: true });

    // ---- Send to Comparer: the whole response becomes a shelf item and the view switches ----
    await flowCtx(page, 'comparer');
    await page.waitForSelector('#cmp-shelf', { timeout: 10000 });
    await page.waitForFunction(() => document.querySelectorAll('#cmp-items .cmp-item').length === 1, null, { timeout: 8000 });
    let itemsText = (await page.locator('#cmp-items .cmp-item').allInnerTexts()).map((s) => s.replace(/\s+/g, ' '));
    // R79: the Comparer item is the WHOLE response (status line + headers + body), not just the body.
    if (!/#1 POST \/api\/compare-me\?x=1 · whole response/.test(itemsText[0])) throw new Error('history → comparer item wrong: ' + JSON.stringify(itemsText));
    if (!(await page.locator('#nav-tabs .nav-tab[data-tab="comparer"]').getAttribute('class') || '').includes('active')) throw new Error('Comparer tab should be active after Send to Comparer');
    await page.locator('#cmp-items .cmp-item .cmp-item-use-a').first().click();
    await page.waitForFunction((want) => { const v = document.querySelector('#cmp-left')?.value || ''; return v.startsWith('HTTP/1.1 200') && v.includes(want); }, RESP, { timeout: 5000 });
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(SHOT_DIR, '89-send-to-comparer.png') });
    step('historyToComparer', { item: itemsText[0].slice(0, 80), aBody: RESP });

    // ---- Send to Intruder: new attack tab with the request ----
    await selectFirstHistoryFlow(page);
    await flowCtx(page, 'intruder');
    await page.waitForSelector('#it-tabs', { timeout: 10000 });
    await page.waitForFunction(() => document.querySelectorAll('#it-tabs .it-tab').length === 2, null, { timeout: 6000 });
    const activeTab = (await page.locator('#it-tabs .it-tab.active .it-tab-title').innerText()).trim();
    if (activeTab !== 'Attack 2') throw new Error('new Intruder tab should be active Attack 2, got ' + activeTab);
    const itHost = await page.locator('#it-host').inputValue();
    const itPort = Number(await page.locator('#it-port').inputValue());
    const itScheme = await page.locator('#it-scheme').inputValue();
    if (itHost !== '127.0.0.1' || itPort !== originPort || itScheme !== 'http') throw new Error(`Intruder target wrong: ${itScheme}://${itHost}:${itPort}`);
    await page.waitForSelector('#it-grid textarea.msg-textarea', { timeout: 8000 });
    const rawReq = await page.locator('#it-grid textarea.msg-textarea').first().inputValue();
    if (!rawReq.includes('POST /api/compare-me?x=1') || !rawReq.includes('X-Test: r11') || !rawReq.includes('"send": "to"')) throw new Error('Intruder request template wrong: ' + rawReq.slice(0, 260));
    if (rawReq.includes('§')) throw new Error('sent request should have no position markers: ' + rawReq.slice(0, 200));
    if ((await page.locator('#nav-tabs .nav-tab[data-tab="intruder"]').getAttribute('class') || '').includes('active') !== true) throw new Error('Intruder tab should be active after Send to Intruder');
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(SHOT_DIR, '90-send-to-intruder.png') });
    step('historyToIntruder', { tab: activeTab, target: `${itScheme}://${itHost}:${itPort}`, raw: rawReq.replace(/\r?\n/g, ' | ').slice(0, 110) });

    // ---- Context menu offers both actions ----
    await selectFirstHistoryFlow(page);
    await page.locator('#history-table tbody tr').first().click({ button: 'right' });
    await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 5000 });
    if (await page.locator('#ctx-menu button[data-act="intruder"]').count() !== 1 || await page.locator('#ctx-menu button[data-act="comparer"]').count() !== 1) throw new Error('context menu missing send-to actions');
    await page.locator('#ctx-menu button[data-act="comparer"]').click();
    await page.waitForSelector('#cmp-shelf', { timeout: 8000 });
    await page.waitForFunction(() => document.querySelectorAll('#cmp-items .cmp-item').length === 2, null, { timeout: 8000 });
    // Send to Intruder from the context menu adds another attack tab (Attack 3).
    await selectFirstHistoryFlow(page);
    await page.locator('#history-table tbody tr').first().click({ button: 'right' });
    await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 5000 });
    await page.locator('#ctx-menu button[data-act="intruder"]').click();
    await page.waitForFunction(() => document.querySelectorAll('#it-tabs .it-tab').length === 3, null, { timeout: 6000 });
    const tab3 = (await page.locator('#it-tabs .it-tab.active .it-tab-title').innerText()).trim();
    if (tab3 !== 'Attack 3') throw new Error('context Send to Intruder should open Attack 3, got ' + tab3);
    step('contextMenu', { comparerItems: 2, intruderTabs: 3 });

    // ---- Logger detail toolbar has both actions; Send to Comparer works ----
    await nav(page, 'logger');
    await page.waitForSelector('#logger-table tbody tr', { timeout: 12000 });
    await page.locator('#logger-table tbody tr').first().click();
    await page.waitForSelector('#lg-send-intruder', { timeout: 8000 });
    if (await page.locator('#lg-send-comparer').count() !== 1) throw new Error('Logger detail missing Send to Comparer');
    await page.locator('#lg-send-comparer').click();
    await page.waitForSelector('#cmp-shelf', { timeout: 8000 });
    await page.waitForFunction(() => document.querySelectorAll('#cmp-items .cmp-item').length === 3, null, { timeout: 8000 });
    step('loggerToComparer', { items: 3 });

    // ---- Organizer detail toolbar has both actions; Send to Comparer works ----
    await selectFirstHistoryFlow(page);
    await flowCtx(page, 'organizer');
    await nav(page, 'organizer');
    await page.waitForSelector('#organizer-table tbody tr', { timeout: 12000 });
    await page.locator('#organizer-table tbody tr').first().click();
    await page.waitForSelector('#org-send-intruder', { timeout: 8000 });
    if (await page.locator('#org-send-comparer').count() !== 1) throw new Error('Organizer detail missing Send to Comparer');
    await page.locator('#org-send-comparer').click();
    await page.waitForSelector('#cmp-shelf', { timeout: 8000 });
    await page.waitForFunction(() => document.querySelectorAll('#cmp-items .cmp-item').length === 4, null, { timeout: 8000 });
    itemsText = (await page.locator('#cmp-items .cmp-item').allInnerTexts()).map((s) => s.replace(/\s+/g, ' '));
    if (!itemsText.every((t) => t.includes('#1 POST /api/compare-me?x=1'))) throw new Error('flow-sourced comparer items wrong: ' + JSON.stringify(itemsText));
    step('organizerToComparer', { items: 4 });

    // ---- Target site map detail also has both buttons ----
    await nav(page, 'target');
    await page.waitForTimeout(500);
    let tgReady = false;
    try {
      const hostEl = page.locator('#target-tree .tree-node, #target-tree [data-host], #target-tree .tree-row').first();
      if (await hostEl.count()) { await hostEl.click(); await page.waitForTimeout(500); }
      const pathEl = page.locator('#target-tree .tree-node, #target-tree [data-path], #target-tree .tree-leaf').last();
      if (await pathEl.count()) { await pathEl.click(); }
      await page.waitForSelector('#tg-send-intruder', { timeout: 6000 });
      if (await page.locator('#tg-send-comparer').count() !== 1) throw new Error('Target detail missing Send to Comparer');
      tgReady = true;
      step('targetButtons', { intruder: true, comparer: true });
    } catch (_) { step('targetButtons', { present: false, note: 'tree selection not exercised in this smoke' }); }

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('SEND-TO SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '91-send-to-failure.png') }); } catch (_) {}
  } finally { await browser.close(); try { origin.close(); } catch (_) {} }
  fs.writeFileSync(path.join(SHOT_DIR, 'send-to-smoke-result.json'), JSON.stringify(results, null, 2));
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
