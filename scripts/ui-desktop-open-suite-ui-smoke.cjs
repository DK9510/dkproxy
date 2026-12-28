// Open Suite-style shell smoke (orange & white redesign):
// palette/tokens, title/menu row, white tab strip in Open Suite order without Collaborator/Discover,
// View/Help menus, status bar with memory meter, theme toggle, wrapped tabs at narrow widths
// (none hidden, no horizontal overflow, last tab still clickable), screenshots normal + narrow.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.ORIGIN_PORT || 19332);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(250); }
function sendViaProxy(proxy, target) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: proxy.host, port: proxy.port, method: 'GET', path: target, headers: { Host: `127.0.0.1:${ORIGIN_PORT}`, Connection: 'close' }, timeout: 10000 }, (res) => {
      let b = ''; res.on('data', (d) => b += d); res.on('end', () => resolve({ status: res.statusCode, body: b }));
    });
    req.on('error', reject); req.setTimeout(10000, () => req.destroy(new Error('timeout'))); req.end();
  });
}
(async () => {
  const origin = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'X-Demo': 'open-suite-ui' });
    res.end(`<!doctype html><html><head><title>demo ${req.url}</title></head><body><h1>dkproxy UI demo</h1><a href="/ui/next">next</a></body></html>`);
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'os-ui-' + Date.now();
  const wantTabs = ['Target', 'Dashboard', 'Proxy', 'Repeater', 'Intruder', 'Collaborator', 'Sequencer', 'Decoder', 'JWT Editor', 'Comparer', 'Logger', 'Organizer', 'Agents', 'Locator', 'Extensions', 'Discover', 'Settings'];
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(700);

    // ---- palette / title row / white tab strip ----
    const tokens = await page.evaluate(() => {
      const cs = getComputedStyle(document.documentElement);
      const top = getComputedStyle(document.querySelector('.topbar'));
      const body = getComputedStyle(document.body);
      const strip = getComputedStyle(document.querySelector('.nav-strip'));
      const brand = getComputedStyle(document.querySelector('.brand-mark'));
      const dock = getComputedStyle(document.querySelector('#bottom-dock'));
      return {
        bg: cs.getPropertyValue('--bg').trim(), accent: cs.getPropertyValue('--accent').trim(), accentDark: cs.getPropertyValue('--accent-dark').trim(),
        panel: cs.getPropertyValue('--panel').trim(), text: cs.getPropertyValue('--text').trim(),
        topH: top.height, topBg: top.backgroundColor, bodyBg: body.backgroundColor, stripBg: strip.backgroundColor, stripBorder: strip.borderBottomColor,
        brandBg: brand.backgroundColor, brandImg: brand.backgroundImage, dockBg: dock.backgroundColor, dockH: dock.height,
      };
    });
    if (tokens.bg !== '#fbf8f5' || tokens.accent !== '#e87722' || tokens.accentDark !== '#b85712' || (tokens.panel !== '#ffffff' && tokens.panel !== '#fff')) throw new Error('orange/white palette tokens wrong: ' + JSON.stringify(tokens));
    if (tokens.topH !== '36px' || tokens.topBg !== 'rgb(251, 248, 245)' || tokens.bodyBg !== 'rgb(251, 248, 245)') throw new Error('title row/body not warm white: ' + JSON.stringify(tokens));
    if (tokens.stripBg !== 'rgb(255, 255, 255)' || tokens.brandBg !== 'rgb(255, 255, 255)' || tokens.dockBg !== 'rgb(255, 255, 255)') throw new Error('white strip/brand/dock colours wrong: ' + JSON.stringify(tokens));
    // R79 P16: the brand mark is the dkproxy logo tile (white tile PNG), not the old orange "d" square
    if (!/^url\("data:image\/png/.test(tokens.brandImg)) throw new Error('brand mark is not the logo image: ' + tokens.brandImg.slice(0, 60));
    if (tokens.dockH !== '29px') throw new Error('status bar height wrong: ' + tokens.dockH);

    // ---- tab order: Open Suite tools minus Collaborator & Discover, Settings last ----
    const tabs = (await page.locator('#nav-tabs .nav-tab').allInnerTexts()).map((s) => s.replace(/\s+/g, ' ').trim());
    if (JSON.stringify(tabs) !== JSON.stringify(wantTabs)) throw new Error('tab list/order wrong: ' + JSON.stringify(tabs));
    for (const t of ['collaborator', 'agents', 'extensions', 'discover']) if (await page.locator(`#nav-tabs .nav-tab[data-tab="${t}"]`).count() !== 1) throw new Error('missing Open Suite tool tab: ' + t);
    // R78 D3: the menu row is Project · Intruder · Repeater · View · Help, and the project name is
    // shown in ONE place (the Project button) — the old centre-title copy (#tb-project) is gone.
    if (await page.locator('.menu-btn').count() !== 4) throw new Error('Intruder/Repeater/View/Help menu buttons missing');
    for (const id of ['#intruder-menu-btn', '#repeater-menu-btn', '#view-menu-btn', '#help-menu-btn']) if (!(await page.locator(id).isVisible())) throw new Error('menu button not visible: ' + id);
    if ((await page.locator('#project-name').innerText()).trim() !== projectName) throw new Error('Project button project label wrong: ' + (await page.locator('#project-name').innerText()));
    if (await page.locator('#tb-project').count() !== 0) throw new Error('the duplicated centre-title project label should be gone');
    const projectNameCopies = await page.evaluate((n) => {
      const body = document.body.innerText.split(String.fromCharCode(10)).filter((l) => l.trim() === n);
      return body.length;
    }, projectName);
    if (projectNameCopies > 1) throw new Error(`project name is shown in ${projectNameCopies} places; D3 wants one`);
    await nav(page, 'proxy');
    const active = await page.evaluate(() => {
      const el = document.querySelector('#nav-tabs .nav-tab.active');
      const cs = getComputedStyle(el);
      return { text: el.textContent.trim(), color: cs.color, weight: cs.fontWeight, underline: cs.borderBottomColor, width: cs.borderBottomWidth, bg: cs.backgroundColor };
    });
    if (active.text !== 'Proxy' || active.underline !== 'rgb(232, 119, 34)' || active.width !== '3px' || active.bg !== 'rgb(251, 248, 245)') throw new Error('active tab orange underline/page fill wrong: ' + JSON.stringify(active));
    // Primary button in the orange scheme (R79 P35: the Dashboard's New scan button is gone, so the
    // check uses the Target → Issues New scan CTA, the same .btn.primary).
    await nav(page, 'target');
    await page.locator('.subtab[data-tsub="issues"]').click();
    await page.waitForSelector('#sc-issues-new-scan', { timeout: 10000 });
    const primary = await page.locator('#sc-issues-new-scan').evaluate((el) => { const cs = getComputedStyle(el); return { bg: cs.backgroundColor, color: cs.color, img: cs.backgroundImage }; });
    // R79 P9: the primary button keeps its flat orange fill but carries the dark ink label (Burp's Send) — white on #e87722 was only 2.9:1.
    if (primary.bg !== 'rgb(232, 119, 34)' || primary.color !== 'rgb(31, 19, 9)' || primary.img !== 'none') throw new Error('primary button not flat orange with the dark label: ' + JSON.stringify(primary));
    step('orangeThemeAndTabs', { tokens, active, primary, tabs });

    // ---- status bar: Event log / All issues / Flows + memory readout & orange meter ----
    await page.waitForFunction(() => /Memory:\s*\d+\s*MB/.test(document.querySelector('#dock-memory')?.innerText || ''), null, { timeout: 8000 });
    const memText = (await page.locator('#dock-memory').innerText()).replace(/\s+/g, ' ');
    const memTitle = await page.locator('#dock-memory').getAttribute('title');
    if (!/^Memory: \d+ MB( of [\d.]+ GB)?$/.test(memText) || !/Resident memory/.test(memTitle || '')) throw new Error('memory readout wrong: ' + memText + ' / ' + memTitle);
    if (!(await page.locator('#dock-logs').innerText()).includes('Event log') || !(await page.locator('#dock-issues').innerText()).includes('All issues') || !(await page.locator('#dock-flows').innerText()).includes('Flows')) throw new Error('dock items missing');
    const meter = await page.locator('#dock-mem-meter i').evaluate((el) => { const cs = getComputedStyle(el); return { width: el.getBoundingClientRect().width, bg: cs.backgroundColor, styleWidth: el.style.width }; });
    if (!(meter.width > 0) || meter.bg !== 'rgb(232, 119, 34)') throw new Error('memory meter not orange: ' + JSON.stringify(meter));
    step('statusBarMemory', { memory: memText, meter });

    // ---- View / Help menus ----
    await page.locator('#view-menu-btn').click();
    await page.waitForSelector('#shell-menu:not([hidden])', { timeout: 5000 });
    const viewItems = (await page.locator('#shell-menu').innerText()).replace(/\s+/g, ' ');
    for (const t of wantTabs) if (!viewItems.includes(t)) throw new Error('View menu missing ' + t + ': ' + viewItems);
    if (!viewItems.includes('Quick Search') || !viewItems.includes('Command Palette') || !viewItems.includes('Toggle light / dark theme')) throw new Error('View menu actions missing');
    await page.locator('#shell-menu button[data-act="tab:locator"]').click();
    await page.waitForFunction(() => document.querySelector('#nav-tabs .nav-tab.active')?.dataset.tab === 'locator', null, { timeout: 5000 });
    await page.waitForTimeout(250);
    if (await page.locator('#shell-menu').isVisible()) throw new Error('View menu should close after selecting a tool');
    await page.locator('#help-menu-btn').click();
    await page.waitForSelector('#shell-menu:not([hidden])', { timeout: 5000 });
    if (!(await page.locator('#shell-menu').innerText()).includes('About dkproxy')) throw new Error('Help menu missing About');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#shell-menu')?.hidden === true, null, { timeout: 4000 });
    step('viewHelpMenus', { tools: wantTabs.length, openedLocatorFromView: true, helpAbout: true });

    // ---- Target pane: Open Suite inner order Site map / Scope / Issues; R79 P23 removed the crawl views ----
    await nav(page, 'target');
    // R79 P35: the New scan CTA check above left the Target pane on Issues — go back to Site map.
    await page.locator('.subtab[data-tsub="sitemap"]').click();
    await page.waitForTimeout(250);
    const tsubs = (await page.locator('.subbar .subtab').allInnerTexts()).map((x) => x.trim());
    if (JSON.stringify(tsubs) !== JSON.stringify(['Site map', 'Scope', 'Issues'])) throw new Error('Target inner tabs/order wrong: ' + JSON.stringify(tsubs));
    // R79 P23: the crawl (URL view / Crawl paths view) switch is gone — Site map renders directly.
    if (await page.locator('.target-vbtn').count() !== 0 || await page.locator('#tg-view-crawl').count() !== 0) throw new Error('the crawl view switch should be gone from Site map');
    await page.waitForSelector('#target-sitemap-wrap', { timeout: 6000 });
    // R79 P5: the Scanner tab is gone — Target → Issues is the findings list itself (filters,
    // export and the issue detail pane), not the check catalogue it used to show.
    await page.locator('.subtab[data-tsub="issues"]').click();
    await page.waitForSelector('#sc-issues-layout', { timeout: 10000 });
    await page.waitForFunction(() => /Showing \d+ of \d+ issue/.test(document.querySelector('#sc-issue-summary')?.textContent || ''), null, { timeout: 8000 });
    const issueSummary = (await page.locator('#sc-issue-summary').innerText()).replace(/\s+/g, ' ').trim();
    for (const f of ['#sc-severity', '#sc-check', '#sc-search', '#sc-export-csv', '#sc-export-html']) {
      if (await page.locator(f).count() !== 1) throw new Error('Issues control missing under Target → Issues: ' + f);
    }
    if (await page.locator('#nav-tabs .nav-tab[data-tab="scanner"]').count() !== 0) throw new Error('Scanner tab is back in the nav strip');
    step('targetIssues', { innerTabs: tsubs, summary: issueSummary, controls: 5, scannerTab: false });

    // ---- seed 3 proxy flows; normal screenshot on Proxy HTTP history ----
    await nav(page, 'proxy');
    const proxyText = (await page.locator('#proxy-addr-text').innerText()).trim();
    const [ph, pp] = proxyText.split(':');
    const proxy = { host: ph || '127.0.0.1', port: Number(pp || 8080) };
    await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/ui/account`);
    await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/ui/orders?page=2`);
    await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/ui/profile?tab=security`);
    await page.waitForTimeout(700);
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForFunction(() => document.querySelectorAll('#history-table tbody tr').length === 3, null, { timeout: 10000 });
    await page.locator('#history-table tbody tr').nth(1).click();
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(SHOT_DIR, '65-open-suite-orange.png') });
    step('proxyHistoryScreenshot', { rows: 3, shot: '65-open-suite-orange.png' });

    // ---- narrow window: tabs wrap onto rows; nothing hidden; last tab clickable ----
    await page.setViewportSize({ width: 620, height: 860 });
    await page.waitForTimeout(450);
    const narrow = await page.evaluate(() => {
      const nav = document.querySelector('#nav-tabs');
      const strip = document.querySelector('#nav-strip');
      const top = document.querySelector('.topbar');
      const tabs = [...document.querySelectorAll('#nav-tabs .nav-tab')].map((el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return { tab: el.dataset.tab, top: Math.round(r.top), left: Math.round(r.left), right: Math.round(r.right), w: Math.round(r.width), h: Math.round(r.height), display: cs.display, vis: cs.visibility }; });
      const rows = [...new Set(tabs.map((t) => t.top))];
      return { vw: innerWidth, tabs, rows, navH: Math.round(nav.getBoundingClientRect().height), stripH: Math.round(strip.getBoundingClientRect().height), navScrollW: nav.scrollWidth, navClientW: nav.clientWidth, topScrollW: top.scrollWidth, topClientW: top.clientWidth, topH: Math.round(top.getBoundingClientRect().height) };
    });
    if (narrow.tabs.length !== wantTabs.length) throw new Error('narrow: tab count changed');
    for (const t of narrow.tabs) {
      if (t.w < 20 || t.h < 20 || t.display === 'none' || t.vis === 'hidden') throw new Error('narrow: tab hidden: ' + JSON.stringify(t));
      if (t.left < 0 || t.right > narrow.vw + 0.5 || t.top < 0) throw new Error('narrow: tab clipped outside viewport: ' + JSON.stringify(t));
    }
    if (narrow.rows.length < 2) throw new Error('narrow: tabs did not wrap onto multiple rows: ' + JSON.stringify(narrow.rows));
    if (narrow.navScrollW > narrow.navClientW + 1) throw new Error('narrow: tab strip still overflows horizontally: ' + narrow.navScrollW + '>' + narrow.navClientW);
    if (narrow.topScrollW > narrow.topClientW + 1) throw new Error('narrow: title row overflows horizontally: ' + narrow.topScrollW + '>' + narrow.topClientW);
    if (narrow.stripH <= 70) throw new Error('narrow: strip height did not grow for wrapped rows: ' + narrow.stripH);
    // Scroll down the page so the wrapped strip is fully shown; click last wrapped tab and verify navigation.
    await page.locator('#nav-tabs .nav-tab[data-tab="settings"]').click();
    await page.waitForFunction(() => document.querySelector('#nav-tabs .nav-tab.active')?.dataset.tab === 'settings', null, { timeout: 5000 });
    await page.waitForTimeout(250);
    if (!(await page.locator('#view').innerText()).toLowerCase().includes('settings')) throw new Error('narrow: clicking wrapped last tab did not open Settings');
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table', { timeout: 6000 });
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(SHOT_DIR, '66-open-suite-narrow.png') });
    step('narrowWrappedTabs', { viewport: 620, rows: narrow.rows.length, tabs: narrow.tabs.length, stripH: narrow.stripH, navScrollW: narrow.navScrollW, navClientW: narrow.navClientW, lastTabClickable: true, shot: '66-open-suite-narrow.png' });

    // ---- extra-small viewport: wrapped tabs and wrapped inner sub-tabs stay reachable ----
    await page.setViewportSize({ width: 460, height: 820 });
    await page.waitForTimeout(450);
    const tiny = await page.evaluate(() => {
      const nav = document.querySelector('#nav-tabs'); const strip = document.querySelector('#nav-strip'); const top = document.querySelector('.topbar');
      const tabs = [...document.querySelectorAll('#nav-tabs .nav-tab')].map((el) => { const r = el.getBoundingClientRect(); return { tab: el.dataset.tab, top: Math.round(r.top), left: Math.round(r.left), right: Math.round(r.right) }; });
      const sub = document.querySelector('.subbar');
      const subtabs = sub ? [...sub.querySelectorAll('.subtab')].map((el) => { const r = el.getBoundingClientRect(); return { sub: el.dataset.sub, left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top) }; }) : [];
      return { vw: innerWidth, tabs, rows: [...new Set(tabs.map((t) => t.top))].length, stripH: Math.round(strip.getBoundingClientRect().height), navScrollW: nav.scrollWidth, navClientW: nav.clientWidth, topScrollW: top.scrollWidth, topClientW: top.clientWidth, sub, subtabs, subScrollW: sub ? sub.scrollWidth : 0, subClientW: sub ? sub.clientWidth : 0 };
    });
    for (const t of tiny.tabs) if (t.left < 0 || t.right > tiny.vw + 0.5) throw new Error('460px: tab clipped: ' + JSON.stringify(t));
    if (tiny.rows < 2) throw new Error('460px: main tabs did not wrap');
    if (tiny.navScrollW > tiny.navClientW + 1 || tiny.topScrollW > tiny.topClientW + 1) throw new Error('460px: horizontal overflow in shell: ' + JSON.stringify({ nav: [tiny.navScrollW, tiny.navClientW], top: [tiny.topScrollW, tiny.topClientW] }));
    for (const t of tiny.subtabs) if (t.left < 0 || t.right > tiny.vw + 0.5) throw new Error('460px: inner sub-tab clipped: ' + JSON.stringify(t));
    if (tiny.sub && tiny.subScrollW > tiny.subClientW + 1) throw new Error('460px: sub-tab bar overflows horizontally: ' + tiny.subScrollW + '>' + tiny.subClientW);
    step('extraNarrowWrapped', { viewport: 460, rows: tiny.rows, stripH: tiny.stripH, subTabs: tiny.subtabs.length, subRows: [...new Set(tiny.subtabs.map((t) => t.top))].length, noHorizontalOverflow: true });
    await page.setViewportSize({ width: 1500, height: 1000 });
    await page.waitForTimeout(350);

    // ---- R3 responsive sweep at desktop/tablet/compact widths: no clipped tabs or horizontal overflow ----
    const sweep = [];
    for (const w of [1100, 800, 620]) {
      await page.setViewportSize({ width: w, height: 840 });
      await page.waitForTimeout(350);
      const info = await page.evaluate(() => {
        const nav = document.querySelector('#nav-tabs'); const top = document.querySelector('.topbar'); const strip = document.querySelector('#nav-strip');
        const tabs = [...document.querySelectorAll('#nav-tabs .nav-tab')].map((el) => { const r = el.getBoundingClientRect(); return { tab: el.dataset.tab, left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), w: Math.round(r.width) }; });
        return { vw: innerWidth, tabs, rows: [...new Set(tabs.map((t) => t.top))].length, stripH: Math.round(strip.getBoundingClientRect().height), navOverflow: nav.scrollWidth > nav.clientWidth + 1, topOverflow: top.scrollWidth > top.clientWidth + 1 };
      });
      for (const t of info.tabs) if (t.w < 20 || t.left < 0 || t.right > info.vw + 0.5) throw new Error('sweep ' + w + 'px: tab clipped ' + JSON.stringify(t));
      if (info.navOverflow || info.topOverflow) throw new Error('sweep ' + w + 'px: horizontal overflow ' + JSON.stringify(info));
      sweep.push({ width: w, rows: info.rows, stripH: info.stripH });
    }
    step('responsiveSweep', { widths: sweep, noClippedTabs: true, noHorizontalOverflow: true });
    await page.setViewportSize({ width: 1500, height: 1000 });
    await page.waitForTimeout(300);

    // ---- dark theme keeps orange accents; toggle back ----
    await page.locator('#theme-btn').click();
    await page.waitForFunction(() => document.documentElement.getAttribute('data-theme') === 'dark', null, { timeout: 4000 });
    const dark = await page.evaluate(() => { const cs = getComputedStyle(document.documentElement); const body = getComputedStyle(document.body); const tab = getComputedStyle(document.querySelector('#nav-tabs .nav-tab.active')); return { accent: cs.getPropertyValue('--accent').trim(), bodyBg: body.backgroundColor, underline: tab.borderBottomColor }; });
    // R79 P58 softened the dark palette (accent #f59a4b -> #e28f4d, page #1c1917 -> #1f1d1c) so the dark
    // theme stops being 14:1 contrast; the orange accent family is unchanged.
    if (dark.accent !== '#e28f4d' || dark.bodyBg !== 'rgb(31, 29, 28)' || dark.underline !== 'rgb(226, 143, 77)') throw new Error('dark orange theme wrong: ' + JSON.stringify(dark));
    await page.locator('#theme-btn').click();
    await page.waitForFunction(() => document.documentElement.getAttribute('data-theme') !== 'dark', null, { timeout: 4000 });
    step('themeToggle', { dark });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('OPEN SUITE UI SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '68-os-ui-failure.png') }); } catch (_) {}
  } finally { await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'open-suite-ui-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
