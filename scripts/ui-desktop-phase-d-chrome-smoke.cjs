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
    // R79 P53: the history detail toolbar box (the "#472 · POST https://…" meta line and its hint)
    // is gone — the panes sit directly under the history table, and every action lives in the flow
    // row context menu.
    await page.waitForSelector('#hd-grid .msg-pane', { timeout: 8000 });
    const bar = await page.evaluate(() => {
      const host = document.querySelector('#hd-grid').closest('#history-detail') || document.querySelector('#hd-grid').parentElement.parentElement;
      return {
        toolbars: host.querySelectorAll('.detail-toolbar').length,
        metas: host.querySelectorAll('.detail-meta').length,
        hint: !!host.querySelector('.detail-ctx-hint'),
        buttons: Array.from(host.querySelectorAll('.detail-toolbar button')).map((b) => b.id).filter(Boolean),
        panes: host.querySelectorAll('#hd-grid .msg-pane').length,
      };
    });
    if (bar.toolbars || bar.metas || bar.hint || bar.buttons.length) throw new Error('history detail toolbar box should be gone: ' + JSON.stringify(bar));
    if (bar.panes < 2) throw new Error('history detail request/response panes missing: ' + JSON.stringify(bar));
    // the same actions live in the row context menu
    await page.locator('#history-table tbody tr').first().click({ button: 'right' });
    await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 6000 });
    const menu = await page.locator('#ctx-menu button[data-act]').evaluateAll((els) => els.map((e) => ({ act: e.dataset.act, text: e.innerText.trim() })));
    const acts = menu.map((m) => m.act);
    for (const need of ['repeater', 'intruder', 'comparer', 'comparer-req', 'organizer', 'copy-curl', 'csrf-poc', 'clickjack-poc', 'delete']) {
      if (!acts.includes(need)) throw new Error('flow context menu is missing ' + need + ': ' + acts.join(','));
    }
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    step('detailToolbarRemoved', { toolbars: bar.toolbars, metas: bar.metas, hint: bar.hint, panes: bar.panes, menuActs: acts.length });

    // 2b) history filter bar (R79 P32): Burp's summary link + search box, "Filter on" in its own group
    const fb = await page.evaluate(() => {
      const groups = Array.from(document.querySelectorAll('.filterbar .fb-group')).map((g) => Array.from(g.querySelectorAll('input')).map((i) => i.id));
      return {
        groups, sep: document.querySelectorAll('.filterbar .fb-sep').length,
        link: !!document.querySelector('#history-filter-open'),
        summaryInLink: !!document.querySelector('#history-filter-open #history-filter-summary'),
        search: !!document.querySelector('#history-search'),
        inlineGone: ['#history-mime', '#history-status', '#history-method', '#history-params-only', '#history-has-response', '#history-annotated', '#history-scope-only'].filter((s) => document.querySelector(s)).length,
      };
    });
    if (!fb.link || !fb.summaryInLink || !fb.search) throw new Error('the history filter bar is missing its summary link or search box: ' + JSON.stringify(fb));
    if (fb.inlineGone) throw new Error('inline filter controls are still in the bar: ' + JSON.stringify(fb));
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
