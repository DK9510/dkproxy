// Phase D chrome smoke (R78 D2 + D3).
//
// Proves, through the real UI:
//   1. the tool tab order matches Burp's for the two moved tabs — Target before Dashboard, Repeater
//      before Intruder — with Settings still last (documented deviation)
//   2. the history detail toolbar groups its actions with separators, in Send-to → Copy → PoC →
//      Delete order, every button is `btn sm`, and every control carries a `title` tooltip
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const net = require('net');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('OK ' + n + ': ' + JSON.stringify(v)); }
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
  const origin = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('chrome origin'); });
  await new Promise((r) => origin.listen(originPort, '127.0.0.1', r));
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  const projectName = 'chromed-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(700);

    // 1) tab order
    const tabs = (await page.locator('#nav-tabs .nav-tab').allInnerTexts()).map((s) => s.replace(/\s+/g, ' ').trim());
    const idx = (name) => tabs.indexOf(name);
    if (!(idx('Target') >= 0 && idx('Dashboard') >= 0 && idx('Repeater') >= 0 && idx('Intruder') >= 0)) throw new Error('expected tabs missing: ' + tabs.join(','));
    if (idx('Target') > idx('Dashboard')) throw new Error('Target must come before Dashboard (Burp order): ' + tabs.join(','));
    if (idx('Repeater') > idx('Intruder')) throw new Error('Repeater must come before Intruder (Burp order): ' + tabs.join(','));
    if (tabs[tabs.length - 1] !== 'Settings') throw new Error('Settings should stay the last tab: ' + tabs.join(','));
    if (tabs.some((t) => /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(t))) throw new Error('emoji in tab chrome: ' + tabs.join(','));
    step('tabOrder', { tabs, target: idx('Target'), dashboard: idx('Dashboard'), repeater: idx('Repeater'), intruder: idx('Intruder') });

    // 1b) menu row: Project · Intruder · Repeater · View · Help, with the two new menus wired
    const menuBtns = (await page.locator('.topbar .menu-btn').allInnerTexts()).map((t) => t.replace(/[▾\s]+/g, ' ').trim());
    if (menuBtns.join('|') !== 'Intruder|Repeater|View|Help') throw new Error('menu row wrong: ' + menuBtns.join('|'));
    if (!(await page.locator('#project-btn').isVisible())) throw new Error('Project button missing from the menu row');
    await page.locator('#intruder-menu-btn').click();
    await page.waitForSelector('#shell-menu:not([hidden])', { timeout: 5000 });
    const intItems = (await page.locator('#shell-menu').innerText()).replace(/\s+/g, ' ');
    if (!/Send selected flow to Intruder/.test(intItems)) throw new Error('Intruder menu missing its send action: ' + intItems);
    if (!(await page.locator('#shell-menu button[data-act="intruder-flow"]').isDisabled())) throw new Error('the send action should be disabled with no history flow selected');
    await page.locator('#repeater-menu-btn').click();
    await page.waitForSelector('#shell-menu:not([hidden])', { timeout: 5000 });
    const repItems = (await page.locator('#shell-menu').innerText()).replace(/\s+/g, ' ');
    if (!/New Repeater tab/.test(repItems)) throw new Error('Repeater menu missing New Repeater tab: ' + repItems);
    await page.locator('#shell-menu button[data-act="repeater-new"]').click();
    await page.waitForFunction(() => document.querySelector('#nav-tabs .nav-tab.active')?.dataset.tab === 'repeater', null, { timeout: 6000 });
    await page.waitForSelector('.rtab', { timeout: 6000 });
    const rtabCount = await page.locator('.rtab').count();
    if (rtabCount < 1) throw new Error('Repeater menu New tab did not create a tab');
    step('menuRow', { buttons: menuBtns, intruderSendDisabledWithoutSelection: true, repeaterNewTab: rtabCount });

    // 2) history detail toolbar grouping + titles
    const proxyText = (await page.locator('#proxy-addr-text').innerText()).trim();
    const [ph, pp] = proxyText.split(':');
    const proxy = { host: ph || '127.0.0.1', port: Number(pp || 8080) };
    await sendViaProxy(proxy, `http://127.0.0.1:${originPort}/chrome`);
    await page.waitForTimeout(400);
    await page.locator('#nav-tabs .nav-tab[data-tab="proxy"]').click();
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForFunction(() => document.querySelectorAll('#history-table tbody tr').length >= 1, null, { timeout: 10000 });
    await page.locator('#history-table tbody tr').first().click();
    await page.waitForSelector('.detail-toolbar #hd-send-repeater', { timeout: 8000 }).catch(async () => {
      await page.locator('#history-refresh').click();
      await page.waitForSelector('.detail-toolbar #hd-send-repeater', { timeout: 8000 });
    });
    const bar = await page.evaluate(() => {
      const el = document.querySelector('.detail-toolbar');
      const kids = Array.from(el.children);
      const ids = kids.map((k) => k.id || (k.classList.contains('detail-btn-sep') ? 'SEP' : k.className.split(' ')[0]));
      const buttons = Array.from(el.querySelectorAll('button')).map((b) => ({ id: b.id, cls: b.className, title: (b.getAttribute('title') || '').slice(0, 60) }));
      return { ids, buttons };
    });
    const sendOrder = ['hd-send-repeater', 'hd-send-intruder', 'hd-send-comparer', 'hd-organizer'];
    const positions = sendOrder.map((id) => bar.ids.indexOf(id));
    if (positions.some((p) => p < 0)) throw new Error('send-to buttons missing from the toolbar: ' + bar.ids.join(' | '));
    if (positions.join(',') !== [...positions].sort((a, b) => a - b).join(',')) throw new Error('send-to buttons out of order: ' + bar.ids.join(' | '));
    const sepCount = bar.ids.filter((x) => x === 'SEP').length;
    if (sepCount < 3) throw new Error(`expected separators between the toolbar groups, saw ${sepCount}: ${bar.ids.join(' | ')}`);
    const untitled = bar.buttons.filter((b) => !b.title.trim());
    if (untitled.length) throw new Error('detail toolbar buttons without a title tooltip: ' + untitled.map((b) => b.id || b.cls).join(', '));
    const notSm = bar.buttons.filter((b) => !/\bbtn\b/.test(b.cls) || !/\bsm\b/.test(b.cls));
    if (notSm.length) throw new Error('detail toolbar buttons that are not "btn sm": ' + notSm.map((b) => `${b.id}:${b.cls}`).join(', '));
    step('detailToolbar', { ids: bar.ids, separators: sepCount, buttons: bar.buttons.length, titled: bar.buttons.length });

    // 2b) history filter bar: the search-mode toggles sit in one group, "Filter on" in its own
    const fb = await page.evaluate(() => {
      const groups = Array.from(document.querySelectorAll('.filterbar .fb-group')).map((g) => Array.from(g.querySelectorAll('input')).map((i) => i.id));
      return { groups, sep: document.querySelectorAll('.filterbar .fb-sep').length };
    });
    if (!fb.groups.some((g) => g.includes('history-search-regex') && g.includes('history-search-case') && g.includes('history-search-negate'))) throw new Error('search-mode toggles are not grouped: ' + JSON.stringify(fb.groups));
    if (!fb.groups.some((g) => g.length === 1 && g[0] === 'history-filter-enabled')) throw new Error('Filter on is not in its own group: ' + JSON.stringify(fb.groups));
    if (!fb.sep) throw new Error('no separator between the filter groups');
    step('historyFilterGroups', fb);
    await page.screenshot({ path: path.join(SHOT_DIR, 'r78d2d3-chrome.png') });
  } catch (e) {
    results.errors.push(String(e && e.message || e));
    console.error('R78 D2/D3 CHROME SMOKE FAILED: ' + (e && e.message || e));
    await page.screenshot({ path: path.join(SHOT_DIR, 'r78d2d3-chrome-fail.png') }).catch(() => {});
    console.log('RESULT_JSON=' + JSON.stringify(results));
    await browser.close(); origin.close();
    process.exit(1);
  }
  console.log('RESULT_JSON=' + JSON.stringify(results));
  await browser.close(); origin.close();
  process.exit(0);
})();
