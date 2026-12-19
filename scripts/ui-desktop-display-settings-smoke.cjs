// R61 smoke (new feature only) — Settings → User interface → Display:
//   page with Theme (= Appearance), Menu / UI font size (11/12/13/14 px), Table zebra stripes;
//   applies live (body font-size + --ui-font-size, nav-tab size, body.ui-font-custom,
//   body.table-zebra-off → history even rows transparent), persists across reload, restores.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.R61_ORIGIN_PORT || 19681);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(300); }
async function openDisplay(page) {
  await nav(page, 'settings');
  await page.waitForSelector('.settings-side [data-settings-page="display"]', { timeout: 8000 });
  await page.locator('.settings-side [data-settings-page="display"]').click();
  await page.waitForSelector('#set-ui-font-size', { timeout: 6000 });
  await page.waitForTimeout(300);
}
async function save(page) { await page.locator('#btn-save-settings').click(); await page.waitForFunction(() => /Settings saved/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 7000 }); await page.waitForTimeout(350); }
async function bodyState(page) {
  return page.evaluate(() => ({
    fontSize: getComputedStyle(document.body).fontSize,
    navTabFont: getComputedStyle(document.querySelector('.nav-tab')).fontSize,
    uiVar: getComputedStyle(document.documentElement).getPropertyValue('--ui-font-size').trim(),
    bodyFontCustom: document.body.classList.contains('ui-font-custom'),
    zebraOff: document.body.classList.contains('table-zebra-off'),
    theme: document.documentElement.dataset.theme,
  }));
}
async function evenRowBg(page) {
  return page.evaluate(() => {
    const rows = document.querySelectorAll('#history-table tbody tr');
    const even = rows[1];
    if (!even) return null;
    return getComputedStyle(even).backgroundColor;
  });
}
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
  const origin = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('display origin ' + req.url); });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  const page = await context.newPage();
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'r61-' + Date.now();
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
    await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/zebra-one`);
    await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/zebra-two`);
    await page.waitForTimeout(600);

    // ================= 1. Display page + controls + defaults =================
    await nav(page, 'settings');
    await page.waitForSelector('#set-theme', { timeout: 8000 });
    const uiGroup = await page.evaluate(() => {
      const groups = [...document.querySelectorAll('.settings-side .settings-group')];
      const g = groups.find((x) => /USER INTERFACE/i.test(x.textContent));
      const out = []; let el = g && g.nextElementSibling;
      while (el && !el.classList.contains('settings-group')) { if (el.classList.contains('snav')) out.push(el.textContent.trim()); el = el.nextElementSibling; }
      return out;
    });
    // R78 B4 added the User interface -> Performance page (memory meter), so the group now has a
    // fifth entry. Pinned in order rather than as a set: the nav order is the product surface.
    if (JSON.stringify(uiGroup) !== JSON.stringify(['Appearance', 'Display', 'Message editor', 'Hotkeys', 'Performance'])) throw new Error('UI nav wrong: ' + JSON.stringify(uiGroup));
    await openDisplay(page);
    if ((await page.locator('.settings-card h2').innerText()).trim() !== 'Display') throw new Error('heading wrong');
    if (!(await page.locator('.settings-crumb').innerText()).includes('User interface › Display')) throw new Error('crumb wrong');
    for (const id of ['#set-display-theme', '#set-ui-font-size', '#set-table-zebra']) if (!(await page.locator(id).count())) throw new Error('missing control ' + id);
    const fontOpts = (await page.locator('#set-ui-font-size option').allInnerTexts()).map((x) => x.trim());
    if (JSON.stringify(fontOpts) !== JSON.stringify(['11 px — Small', '12 px — Normal (default)', '13 px — Large', '14 px — Extra large'])) throw new Error('font options wrong: ' + JSON.stringify(fontOpts));
    if ((await page.locator('#set-display-theme').inputValue()) !== 'light') throw new Error('display theme default wrong');
    if ((await page.locator('#set-ui-font-size').inputValue()) !== '12') throw new Error('font default should be 12');
    if (!(await page.locator('#set-table-zebra').isChecked())) throw new Error('zebra should default to checked');
    let st = await bodyState(page);
    if (st.fontSize !== '12px' || st.uiVar !== '12px' || st.navTabFont !== '12.5px' || st.bodyFontCustom || st.zebraOff) throw new Error('default display state wrong: ' + JSON.stringify(st));
    step('displayPageAndDefaults', { nav: uiGroup, fontOptions: fontOpts, defaults: { theme: 'light', font: '12', zebra: true }, body: st });

    // zebra before (history even row #fafafa)
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 10000 });
    await page.waitForFunction(() => document.querySelectorAll('#history-table tbody tr').length >= 2, null, { timeout: 8000 });
    const bgBefore = await evenRowBg(page);
    if (bgBefore !== 'rgb(250, 250, 250)') throw new Error('light zebra even row should be rgb(250, 250, 250): ' + bgBefore);
    step('zebraOnByDefault', { evenRowBg: bgBefore });

    // ================= 2. Change: dark theme + 14 px + zebra off → live apply =================
    await openDisplay(page);
    await page.locator('#set-display-theme').selectOption('dark');
    await page.waitForTimeout(300);
    await page.locator('#set-ui-font-size').selectOption('14');
    await page.locator('#set-table-zebra').uncheck();
    await save(page);
    st = await bodyState(page);
    if (st.theme !== 'dark') throw new Error('theme dark not applied: ' + JSON.stringify(st));
    if (st.fontSize !== '14px' || st.uiVar !== '14px') throw new Error('UI font size not applied: ' + JSON.stringify(st));
    if (st.navTabFont !== '14.5px') throw new Error('nav-tab font should scale (14.5px): ' + JSON.stringify(st));
    if (!st.bodyFontCustom || !st.zebraOff) throw new Error('body classes not set: ' + JSON.stringify(st));
    await page.screenshot({ path: path.join(SHOT_DIR, 'r61-settings-display.png') });
    step('applyDarkFont14ZebraOff', st);

    // Appearance page theme select stays in sync with Display
    await page.locator('.settings-side [data-settings-page="general"]').click();
    await page.waitForSelector('#set-theme', { timeout: 6000 });
    if ((await page.locator('#set-theme').inputValue()) !== 'dark') throw new Error('Appearance #set-theme not synced with Display theme: ' + await page.locator('#set-theme').inputValue());

    // history even row no longer shaded (zebra off) in dark theme
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 10000 });
    await page.waitForFunction(() => document.querySelectorAll('#history-table tbody tr').length >= 2, null, { timeout: 8000 });
    const bgOff = await evenRowBg(page);
    if (bgOff !== 'rgba(0, 0, 0, 0)' && bgOff !== 'transparent') throw new Error('zebra off even row should be transparent: ' + bgOff);
    step('zebraOffApplied', { evenRowBg: bgOff });

    // ================= 3. Reload → persisted and applied =================
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 10000 });
    await page.waitForTimeout(900);
    st = await bodyState(page);
    if (st.theme !== 'dark' || st.fontSize !== '14px' || !st.zebraOff || !st.bodyFontCustom) throw new Error('display prefs not restored after reload: ' + JSON.stringify(st));
    await openDisplay(page);
    if ((await page.locator('#set-display-theme').inputValue()) !== 'dark' || (await page.locator('#set-ui-font-size').inputValue()) !== '14' || await page.locator('#set-table-zebra').isChecked()) throw new Error('display controls not restored after reload');
    step('reloadPersistence', { theme: st.theme, fontSize: st.fontSize, zebraOff: st.zebraOff, controlsRestored: true });

    // ================= 4. Restore defaults =================
    await page.locator('#set-display-theme').selectOption('light');
    await page.locator('#set-ui-font-size').selectOption('12');
    await page.locator('#set-table-zebra').check();
    await save(page);
    st = await bodyState(page);
    if (st.theme !== 'light' || st.fontSize !== '12px' || st.navTabFont !== '12.5px' || st.bodyFontCustom || st.zebraOff) throw new Error('display defaults not restored: ' + JSON.stringify(st));
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 10000 });
    await page.waitForTimeout(400);
    const bgBack = await evenRowBg(page);
    if (bgBack !== 'rgb(250, 250, 250)') throw new Error('zebra not restored after defaults: ' + bgBack);
    step('restoreDefaults', { body: st, evenRowBg: bgBack });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R61 SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r61-failure.png') }); } catch (_) {}
  } finally { await context.close(); await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'r61-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
