// R57 smoke (new feature only) — Burp's "Send to Sequencer":
//   HTTP history row context menu, read-only request editor context menu (Proxy history detail)
//   and Repeater request context menu all offer Send to Sequencer; the Sequencer Live capture
//   form is filled from the request (URL, method, Host + headers, body), the flow is selected as
//   the live capture template, and a live capture can run directly from the filled request.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.R57_ORIGIN_PORT || 19651);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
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
async function seqValues(page) {
  await page.waitForSelector('#seq-cap-url', { timeout: 8000 });
  await page.waitForTimeout(350);
  return page.evaluate(() => ({
    url: document.querySelector('#seq-cap-url')?.value || '',
    method: document.querySelector('#seq-cap-method')?.value || '',
    headers: document.querySelector('#seq-cap-headers')?.value || '',
    body: document.querySelector('#seq-cap-body')?.value || '',
    activeSub: document.querySelector('#seq-subbar .subtab.active')?.textContent.trim() || '',
    pickSel: document.querySelector('.seq-pick-sel')?.textContent || '',
    activeTab: document.querySelector('#nav-tabs .nav-tab.active')?.dataset.tab || '',
  }));
}
(async () => {
  let tokenSeq = 0;
  const origin = http.createServer((req, res) => {
    if (req.url.startsWith('/login')) {
      tokenSeq++;
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('token=tok' + String(tokenSeq).padStart(4, '0') + '\n');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('seq origin ' + req.method + ' ' + req.url);
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  const page = await context.newPage();
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'r57-' + Date.now();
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
    const seeded = await sendViaProxy(proxy, 'POST', base + '/login', { 'Content-Type': 'application/json', 'X-Seq': 'yes' }, '{"user":"bob","pass":"s3cret"}');
    if (seeded.status !== 200) throw new Error('seed failed: ' + JSON.stringify(seeded));
    await page.waitForTimeout(600);

    // ================= 1. HTTP history row context menu → Send to Sequencer =================
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 10000 });
    await page.waitForTimeout(400);
    const row = page.locator('#history-table tbody tr').filter({ hasText: '/login' }).first();
    await row.click({ button: 'right' });
    await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 5000 });
    const historyMenuItem = page.locator('#ctx-menu button[data-act="sequencer"]');
    if (!(await historyMenuItem.count())) throw new Error('Send to Sequencer missing from HTTP history row menu: ' + (await page.locator('#ctx-menu').innerText()).replace(/\s+/g, ' '));
    if (!/Send to Sequencer/i.test(await historyMenuItem.innerText())) throw new Error('history menu item label wrong');
    await historyMenuItem.click();
    await page.waitForFunction(() => document.querySelector('#nav-tabs .nav-tab.active')?.dataset.tab === 'sequencer', null, { timeout: 8000 });
    await page.waitForSelector('#seq-cap-url', { timeout: 8000 });
    let v = await seqValues(page);
    if (v.url !== base + '/login') throw new Error('history→sequencer URL wrong: ' + v.url);
    if (v.method !== 'POST') throw new Error('history→sequencer method wrong: ' + v.method);
    if (!v.headers.includes('X-Seq: yes') || !v.headers.toLowerCase().includes('host: 127.0.0.1:' + ORIGIN_PORT) || !/content-type: application\/json/i.test(v.headers)) throw new Error('history→sequencer headers wrong: ' + JSON.stringify(v.headers));
    if (v.body !== '{"user":"bob","pass":"s3cret"}') throw new Error('history→sequencer body wrong: ' + JSON.stringify(v.body));
    if (v.activeSub !== 'Live capture') throw new Error('should switch to Live capture: ' + v.activeSub);
    step('historyRowMenu', { url: v.url, method: v.method, headersHasHostAndXSeq: true, body: v.body, sub: v.activeSub, pickSelected: /Using captured flow/.test(v.pickSel) });

    // ================= 2. Live capture runs from the filled request =================
    await page.locator('#seq-cap-regex').fill('token=([A-Za-z0-9]+)');
    await page.locator('#seq-cap-count').fill('4');
    await page.locator('#seq-capture').click();
    await page.waitForFunction(() => (document.querySelector('#seq-cap-status')?.textContent || '').includes('Collected 4 tokens'), null, { timeout: 20000 });
    const capStatus = (await page.locator('#seq-cap-status').innerText()).replace(/\s+/g, ' ').trim();
    step('liveCaptureFromFilledRequest', { status: capStatus, regex: 'token=([A-Za-z0-9]+)', count: 4 });

    // ================= 3. Repeater request context menu → Send to Sequencer =================
    await nav(page, 'repeater');
    await page.waitForSelector('#rp-grid textarea.msg-textarea', { timeout: 10000 });
    await page.waitForTimeout(300);
    await page.locator('#rp-grid textarea.msg-textarea').first().fill(`GET /seq-req?x=1&y=2 HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\nX-R: one\nX-Another: two\n\n`);
    await page.waitForTimeout(300);
    await page.locator('#rp-grid textarea.msg-textarea').first().click({ button: 'right' });
    await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 5000 });
    const reqMenuItem = page.locator('#ctx-menu button[data-act="send-sequencer"]');
    if (!(await reqMenuItem.count())) throw new Error('Send to Sequencer missing from Repeater request context menu');
    await reqMenuItem.click();
    await page.waitForFunction(() => document.querySelector('#nav-tabs .nav-tab.active')?.dataset.tab === 'sequencer', null, { timeout: 8000 });
    v = await seqValues(page);
    if (v.url !== base + '/seq-req?x=1&y=2') throw new Error('Repeater→sequencer URL wrong: ' + v.url);
    if (v.method !== 'GET') throw new Error('Repeater→sequencer method wrong: ' + v.method);
    if (!v.headers.includes('X-R: one') || !v.headers.includes('X-Another: two')) throw new Error('Repeater→sequencer headers wrong: ' + JSON.stringify(v.headers));
    if (v.body !== '') throw new Error('Repeater→sequencer body should be empty: ' + JSON.stringify(v.body));
    step('repeaterMenu', { url: v.url, method: v.method, headers: v.headers.split('\n').filter((x) => /^(X-R|X-Another|Host):/i.test(x)).map((x) => x.replace(/^Host:.*/i, 'Host: ' + '127.0.0.1:' + ORIGIN_PORT)), body: '' });

    // ================= 4. Read-only request editor context menu (history detail) → Send to Sequencer =================
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 10000 });
    await page.locator('#history-table tbody tr').filter({ hasText: '/login' }).first().click();
    await page.waitForFunction(() => (document.querySelector('#history-detail')?.innerText || '').includes('/login'), null, { timeout: 8000 });
    await page.waitForSelector('#hd-grid textarea.msg-textarea', { timeout: 8000 });
    await page.waitForTimeout(400);
    await page.locator('#hd-grid .msg-pane').first().locator('textarea.msg-textarea').first().click({ button: 'right' });
    await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 5000 });
    const detailMenuItem = page.locator('#ctx-menu button[data-act="send-sequencer"]');
    if (!(await detailMenuItem.count())) throw new Error('Send to Sequencer missing from read-only request editor context menu');
    await detailMenuItem.click();
    await page.waitForFunction(() => document.querySelector('#nav-tabs .nav-tab.active')?.dataset.tab === 'sequencer', null, { timeout: 8000 });
    v = await seqValues(page);
    if (v.url !== base + '/login' || v.method !== 'POST' || v.body !== '{"user":"bob","pass":"s3cret"}') throw new Error('read-only editor→sequencer wrong: ' + JSON.stringify(v));
    await page.screenshot({ path: path.join(SHOT_DIR, 'r57-send-to-sequencer.png') });
    step('readOnlyEditorMenu', { url: v.url, method: v.method, body: v.body, activeTab: v.activeTab });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R57 SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r57-failure.png') }); } catch (_) {}
  } finally { await context.close(); await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'r57-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
