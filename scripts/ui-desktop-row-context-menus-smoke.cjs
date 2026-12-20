// R70 smoke (new feature only) — shared flow row context menus (History, Logger, Organizer, Target).
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.R70_ORIGIN_PORT || 19761);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('OK ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(400); }
function sendViaProxy(proxy, target) {
  return new Promise((resolve, reject) => {
    const u = new URL(target);
    const req = http.request({ host: proxy.host, port: proxy.port, method: 'GET', path: target, headers: { Host: u.host, Connection: 'close' }, timeout: 12000 }, (res) => { let b = ''; res.on('data', (d) => b += d); res.on('end', () => resolve({ status: res.statusCode, body: b })); });
    req.on('error', reject); req.setTimeout(12000, () => req.destroy(new Error('timeout'))); req.end();
  });
}
async function openRowMenu(page, rowSel) {
  await page.locator(rowSel).first().click({ button: 'right' });
  await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 5000 });
  await page.waitForTimeout(250);
}
async function menuActs(page) { return page.locator('#ctx-menu button[data-act]').evaluateAll((els) => els.map((e) => e.dataset.act)); }
async function clickMenu(page, act) { await page.locator(`#ctx-menu button[data-act="${act}"]`).click(); await page.waitForTimeout(500); }
async function toastTxt(page) { return (await page.locator('#toast').innerText()).replace(/\s+/g, ' ').trim(); }
(async () => {
  const origin = http.createServer((req, res) => {
    if (req.url === '/one') { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<html><body><a href="/next">next</a> one</body></html>'); return; }
    res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('two');
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1500, height: 1000 }, permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await context.newPage();
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'r70-' + Date.now();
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
    await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/one`);
    await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/two`);

    // ===== 1. HTTP history row menu: new extras + highlight =====
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForFunction(() => document.querySelectorAll('#history-table tbody tr').length >= 2, null, { timeout: 12000 });
    await openRowMenu(page, '#history-table tbody tr');
    const histActs = await menuActs(page);
    for (const need of ['repeater', 'intruder', 'comparer', 'comparer-req', 'organizer', 'sequencer', 'decoder', 'copy-url', 'copy-curl', 'copy-links', 'csrf-poc', 'clickjack-poc', 'add-scope', 'hl-red', 'hl-orange', 'hl-yellow', 'hl-green', 'hl-', 'note', 'delete']) if (!histActs.includes(need)) throw new Error('history row menu missing ' + need + ': ' + JSON.stringify(histActs));
    const hlRow = await page.locator('#ctx-menu .ctx-hl-row button').count();
    if (hlRow !== 5) throw new Error('expected 5 highlight buttons, got ' + hlRow);
    step('historyMenuStructure', { actions: histActs.length, hasDecoder: true, hasCopyLinks: true, highlightButtons: hlRow });
    await clickMenu(page, 'hl-red');
    const t1 = await toastTxt(page);
    if (!/Highlight: red/i.test(t1)) throw new Error('highlight red toast wrong: ' + t1);
    // R79: the highlight tints the whole row (it used to draw only a dot in a hidden column).
    const hlTint = await page.evaluate(() => {
      const tr = document.querySelector('#history-table tbody tr.hl-row-red');
      if (!tr) return null;
      const cs = getComputedStyle(tr.querySelector('td'));
      return { cls: tr.className, bg: cs.backgroundColor };
    });
    if (!hlTint) throw new Error('history row should carry the hl-row-red class after the highlight');
    if (!/rgb\(/.test(hlTint.bg) || hlTint.bg === 'rgba(0, 0, 0, 0)') throw new Error('highlighted history row has no background tint: ' + JSON.stringify(hlTint));
    await openRowMenu(page, '#history-table tbody tr');
    const redOn = await page.locator('#ctx-menu button[data-act="hl-red"]').evaluate((el) => el.classList.contains('on'));
    if (!redOn) throw new Error('reopened history menu should mark red highlight active');
    await page.keyboard.press('Escape');
    step('historyHighlight', { toast: t1.slice(0, 40), redActiveOnReopen: true, rowTint: hlTint });

    // ===== 2. Logger row menu =====
    await nav(page, 'logger');
    await page.waitForSelector('#lg-table-wrap tr[data-id]', { timeout: 12000 });
    await openRowMenu(page, '#lg-table-wrap tr[data-id]');
    const logActs = await menuActs(page);
    if (!logActs.includes('decoder') || !logActs.includes('hl-orange')) throw new Error('logger row menu is not the flow menu: ' + JSON.stringify(logActs));
    await clickMenu(page, 'hl-orange');
    const t2 = await toastTxt(page);
    if (!/Highlight: orange/i.test(t2)) throw new Error('logger highlight orange toast wrong: ' + t2);
    await openRowMenu(page, '#lg-table-wrap tr[data-id]');
    if (!(await page.locator('#ctx-menu button[data-act="hl-orange"]').evaluate((el) => el.classList.contains('on')))) throw new Error('logger menu should mark orange highlight active');
    await clickMenu(page, 'decoder');
    await page.waitForFunction(() => { const a = document.querySelector('#nav-tabs .nav-tab.active'); return a && a.dataset.tab === 'decoder'; }, null, { timeout: 6000 });
    step('loggerRowMenu', { highlightOrange: true, sendToDecoderSwitchedTab: true });

    // ===== 3. Organizer row menu =====
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForFunction(() => document.querySelectorAll('#history-table tbody tr').length >= 2, null, { timeout: 12000 });
    await openRowMenu(page, '#history-table tbody tr');
    await clickMenu(page, 'organizer');
    await nav(page, 'organizer');
    await page.waitForSelector('#org-table-wrap tr[data-id]', { timeout: 12000 });
    await openRowMenu(page, '#org-table-wrap tr[data-id]');
    const orgActs = await menuActs(page);
    if (!orgActs.includes('hl-green') || !orgActs.includes('decoder')) throw new Error('organizer row menu is not the flow menu: ' + JSON.stringify(orgActs));
    await clickMenu(page, 'hl-green');
    const t3 = await toastTxt(page);
    if (!/Highlight: green/i.test(t3)) throw new Error('organizer highlight green toast wrong: ' + t3);
    await openRowMenu(page, '#org-table-wrap tr[data-id]');
    if (!(await page.locator('#ctx-menu button[data-act="hl-green"]').evaluate((el) => el.classList.contains('on')))) throw new Error('organizer menu should mark green highlight active');
    await clickMenu(page, 'repeater');
    const t4 = await toastTxt(page);
    if (!/Sent to Repeater/i.test(t4)) throw new Error('organizer row Send to Repeater toast wrong: ' + t4);
    step('organizerRowMenu', { highlightGreen: true, sendToRepeater: t4.slice(0, 40) });

    // ===== 4. Target contents row menu =====
    await nav(page, 'target');
    await page.waitForSelector('#tg-tree .target-host', { timeout: 10000 });
    await page.locator('#tg-tree .target-host').first().click();
    await page.waitForSelector('#tg-table-wrap tr[data-id]', { timeout: 10000 });
    await openRowMenu(page, '#tg-table-wrap tr[data-id]');
    const tgActs = await menuActs(page);
    if (!tgActs.includes('decoder') || !tgActs.includes('hl-yellow')) throw new Error('target row menu is not the flow menu: ' + JSON.stringify(tgActs));
    await page.screenshot({ path: path.join(SHOT_DIR, 'r70-target-row-menu.png') });
    await clickMenu(page, 'hl-yellow');
    const t5 = await toastTxt(page);
    if (!/Highlight: yellow/i.test(t5)) throw new Error('target highlight yellow toast wrong: ' + t5);
    await openRowMenu(page, '#tg-table-wrap tr[data-id]');
    if (!(await page.locator('#ctx-menu button[data-act="hl-yellow"]').evaluate((el) => el.classList.contains('on')))) throw new Error('target menu should mark yellow highlight active');
    await page.keyboard.press('Escape');
    step('targetRowMenu', { actions: tgActs.length, highlightYellow: true });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R70 SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r70-failure.png') }); } catch (_) {}
  } finally { await context.close(); await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'r70-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
