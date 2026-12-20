// Quick Search (Ctrl+K), Command Palette (Ctrl+Shift+K), theme cycling smoke.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __pane = require('./lib/intruder-pane.cjs'); // R79 P13 side panels
const __dlg = require('./lib/app-dialog.cjs'); // R79 P10 in-app dialogs
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.ORIGIN_PORT || 19310);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(200); }
function sendViaProxy(proxy, target) {
  return new Promise((resolve, reject) => {
    const u = new URL(target);
    const req = http.request({ host: proxy.host, port: proxy.port, method: 'GET', path: target, headers: { Host: u.host, Connection: 'close' }, timeout: 12000 }, (res) => {
      let b = ''; res.on('data', (d) => b += d); res.on('end', () => resolve({ status: res.statusCode, body: b }));
    });
    req.on('error', reject); req.setTimeout(12000, () => req.destroy(new Error('timeout'))); req.end();
  });
}
async function openQS(page, mode = 'all') {
  if (mode === 'commands') await page.keyboard.press('Control+Shift+K'); else await page.keyboard.press('Control+K');
  await page.waitForSelector('#qs-overlay', { timeout: 5000 });
  await page.waitForSelector('#qs-input', { timeout: 5000 });
  await page.waitForTimeout(150);
}
async function typeQS(page, text) {
  await page.locator('#qs-input').fill(text);
  await page.waitForTimeout(350);
  await page.waitForFunction(() => !document.querySelector('.qs-empty')?.textContent.includes('Searching'), null, { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(250);
}
(async () => {
  const origin = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('qs origin ' + req.url); });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  await __dlg.install(page);
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'qs-' + Date.now();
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

    // --- seed data: proxy flows, Repeater saved tab, Organizer item with note, saved Intruder attack ---
    await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/alpha?q=quicksearch`);
    await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/beta`);
    await page.waitForTimeout(700);
    // Repeater tab saved via Send
    await nav(page, 'repeater');
    await page.waitForSelector('#rp-host', { timeout: 10000 });
    await page.locator('#rp-host').fill('127.0.0.1');
    await page.locator('#rp-port').fill(String(ORIGIN_PORT));
    await page.locator('#rp-scheme').selectOption('http');
    const rta = page.locator('#rp-grid .msg-pane').first().locator('textarea.msg-textarea');
    await rta.waitFor({ timeout: 8000 });
    await rta.fill(`GET /repeater-one HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\n\n`);
    await page.locator('#rp-send').click();
    await page.waitForFunction(() => /200/.test(document.querySelector('#rp-status')?.textContent || ''), null, { timeout: 12000 });
    // Organizer item with note
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 12000 });
    await page.locator('#history-table tbody tr').first().click();
    await flowCtx(page, 'organizer');
    await page.waitForTimeout(500);
    await nav(page, 'organizer');
    await page.waitForSelector('#organizer-table tbody tr', { timeout: 10000 });
    await page.locator('#organizer-table tbody tr').first().click();
    await page.waitForSelector('#org-item-note', { timeout: 6000 });
    await page.locator('#org-item-note').fill('needle-note for quicksearch');
    await page.locator('#org-item-save').click();
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('Organizer item saved'), null, { timeout: 6000 });
    // saved Intruder attack
    await nav(page, 'intruder');
    await page.waitForSelector('#it-host', { timeout: 10000 });
    await page.locator('#it-host').fill('127.0.0.1');
    await page.locator('#it-port').fill(String(ORIGIN_PORT));
    await page.locator('#it-scheme').selectOption('http');
    const ita = page.locator('#it-grid textarea.msg-textarea').first();
    await ita.waitFor({ timeout: 8000 });
    await ita.fill(`GET /qs-attack/~x~ HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\n\n`);
    await __dlg.plan(page, { accept: true, value: 'QS Attack' });
    await __pane.showPane(page, 'settings');
    await page.locator('#it-save-attack').click();
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('Attack saved'), null, { timeout: 8000 });
    await page.waitForTimeout(400);
    step('seeded', { flows: 2, repeater: 'GET /repeater-one', organizerNote: 'needle-note for quicksearch', attack: 'QS Attack' });

    // --- Quick Search: flow result -> HTTP history ---
    await openQS(page, 'all');
    await typeQS(page, 'alpha');
    await page.waitForFunction(() => { const s = document.querySelector('#qs-results .qs-item.selected'); return s && s.textContent.includes('/alpha?q=quicksearch'); }, null, { timeout: 8000 });
    const qsText = await page.locator('#qs-results').innerText();
    if (!qsText.includes('GET /alpha?q=quicksearch')) throw new Error('quick search missing flow: ' + qsText.slice(0, 300));
    if (!/flows/i.test(qsText)) throw new Error('quick search Flows group missing: ' + qsText.slice(0, 300));
    await page.screenshot({ path: path.join(SHOT_DIR, '26-quick-search.png') });
    step('quickSearchFlow', { results: (await page.locator('#qs-results .qs-item').count()), preview: qsText.replace(/\s+/g, ' ').slice(0, 180) });
    await page.locator('#qs-input').press('Enter');
    await page.waitForSelector('#history-table tbody tr.selected', { timeout: 10000 });
    const selHist = (await page.locator('#history-table tbody tr.selected').innerText()).replace(/\s+/g, ' ');
    if (!selHist.includes('/alpha')) throw new Error('flow result did not open/select in history: ' + selHist);
    await page.waitForSelector('#hd-grid .msg-pane', { timeout: 8000 });
    step('flowOpenedInHistory', { selected: selHist.slice(0, 100) });

    // --- Quick Search: Repeater tab ---
    await openQS(page, 'all');
    await typeQS(page, 'repeater-one');
    await page.waitForSelector('#qs-results .qs-item', { timeout: 8000 });
    const rpQs = await page.locator('#qs-results').innerText();
    if (!/repeater tabs/i.test(rpQs) || !rpQs.includes('GET /repeater-one')) throw new Error('Repeater result missing: ' + rpQs.slice(0, 300));
    await page.locator('#qs-results .qs-item').filter({ hasText: 'Repeater · GET 127.0.0.1/repeater-one' }).first().click();
    await page.waitForFunction(() => document.querySelector('#nav-tabs .nav-tab[data-tab="repeater"]')?.classList.contains('active'), null, { timeout: 8000 });
    await page.waitForSelector('#rp-host', { timeout: 8000 });
    const rpHost = await page.locator('#rp-host').inputValue();
    if (rpHost !== '127.0.0.1') throw new Error('Repeater tab not selected: host=' + rpHost);
    step('repeaterOpened', { host: rpHost, tab: await page.locator('#repeater-tabs .rtab.active .rtab-title').innerText() });

    // --- Quick Search: Organizer note ---
    await openQS(page, 'all');
    await typeQS(page, 'needle-note');
    const orgQs = await page.locator('#qs-results').innerText();
    if (!/organizer/i.test(orgQs) || !orgQs.includes('needle-note')) throw new Error('Organizer result missing: ' + orgQs.slice(0, 300));
    await page.locator('#qs-results .qs-item').filter({ hasText: 'needle-note' }).first().click();
    await page.waitForFunction(() => document.querySelector('#nav-tabs .nav-tab[data-tab="organizer"]')?.classList.contains('active'), null, { timeout: 8000 });
    await page.waitForSelector('#org-item-note', { timeout: 8000 });
    if ((await page.locator('#org-item-note').inputValue()) !== 'needle-note for quicksearch') throw new Error('Organizer item not selected');
    step('organizerOpened', { note: 'needle-note for quicksearch' });

    // --- Quick Search: saved Intruder attack ---
    await openQS(page, 'all');
    await typeQS(page, 'QS Attack');
    const atQs = await page.locator('#qs-results').innerText();
    if (!/saved attacks/i.test(atQs) || !atQs.includes('QS Attack')) throw new Error('Saved attack result missing: ' + atQs.slice(0, 300));
    await page.locator('#qs-results .qs-item').filter({ hasText: 'QS Attack' }).first().click();
    await page.waitForFunction(() => document.querySelector('#nav-tabs .nav-tab[data-tab="intruder"]')?.classList.contains('active'), null, { timeout: 8000 });
    await page.waitForSelector('#it-host', { timeout: 8000 });
    await page.waitForFunction(() => (document.querySelector('#it-grid textarea.msg-textarea')?.value || '').includes('/qs-attack/'), null, { timeout: 8000 });
    step('attackLoaded', { host: await page.locator('#it-host').inputValue(), saved: await page.locator('#it-saved option:checked').innerText() });

    // --- Quick Search: decode suggestion -> Decoder ---
    await openQS(page, 'all');
    await typeQS(page, 'aGVsbG8=');
    const decQs = await page.locator('#qs-results').innerText();
    if (!/decoder/i.test(decQs) || !decQs.includes('Base64 decode')) throw new Error('Decoder suggestion missing: ' + decQs.slice(0, 300));
    await page.locator('#qs-results .qs-item').filter({ hasText: 'Base64 decode' }).first().click();
    await page.waitForFunction(() => document.querySelector('#nav-tabs .nav-tab[data-tab="decoder"]')?.classList.contains('active'), null, { timeout: 8000 });
    await page.waitForFunction(() => document.querySelector('#dec-output')?.value === 'hello', null, { timeout: 8000 });
    step('decoderSuggestion', { input: 'aGVsbG8=', output: 'hello' });

    // --- keyboard navigation + scope + Escape + topbar button ---
    await openQS(page, 'all');
    await typeQS(page, 'scan');
    await page.waitForFunction(() => document.querySelectorAll('#qs-results .qs-item').length >= 2, null, { timeout: 6000 });
    const beforeSel = await page.locator('#qs-results .qs-item.selected').innerText();
    await page.locator('#qs-input').press('ArrowDown');
    const afterSel = await page.locator('#qs-results .qs-item.selected').innerText();
    if (beforeSel === afterSel) throw new Error('ArrowDown did not move selection');
    await page.locator('#qs-scopes .qs-scope[data-scope="commands"]').click();
    await page.waitForTimeout(300);
    if (!(await page.locator('#qs-scopes .qs-scope.active').innerText()).includes('Commands')) throw new Error('scope switch failed');
    await page.locator('#qs-input').press('Escape');
    await page.waitForFunction(() => !document.querySelector('#qs-overlay'), null, { timeout: 4000 });
    await page.locator('#qs-open').click();
    await page.waitForSelector('#qs-overlay', { timeout: 4000 });
    await page.locator('#qs-input').press('Escape');
    await page.waitForFunction(() => !document.querySelector('#qs-overlay'), null, { timeout: 4000 });
    step('keyboardAndScope', { arrowChanged: true, scopeCommands: true, escapeClosed: true, topbarOpened: true });

    // --- Command Palette: theme toggle ---
    await openQS(page, 'commands');
    const activeScope = await page.locator('#qs-scopes .qs-scope.active').innerText();
    if (!activeScope.includes('Commands')) throw new Error('command palette did not open in Commands scope: ' + activeScope);
    await page.waitForSelector('#qs-results .qs-item', { timeout: 6000 });
    await page.screenshot({ path: path.join(SHOT_DIR, '27-command-palette.png') });
    await page.locator('#qs-input').fill('theme');
    await page.waitForFunction(() => [...document.querySelectorAll('#qs-results .qs-item')].some((x) => x.textContent.includes('Toggle theme')), null, { timeout: 6000 });
    await page.locator('#qs-results .qs-item').filter({ hasText: 'Toggle theme' }).first().click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark', null, { timeout: 6000 });
    await page.waitForTimeout(400);
    const themeAfter = await page.evaluate(() => ({ theme: document.documentElement.dataset.theme, stored: localStorage.getItem('dkproxy.theme') }));
    if (themeAfter.theme !== 'dark' || themeAfter.stored !== 'dark') throw new Error('dark theme not applied: ' + JSON.stringify(themeAfter));
    await nav(page, 'dashboard');
    await page.screenshot({ path: path.join(SHOT_DIR, '28-theme-dark.png') });
    step('commandPaletteTheme', { commandPalette: true, theme: themeAfter });

    // --- Command Palette: navigation command (go to proxy history) ---
    await openQS(page, 'commands');
    await page.locator('#qs-input').fill('http history');
    await page.waitForTimeout(350);
    await page.locator('#qs-input').press('Enter');
    await page.waitForSelector('#history-table tbody tr', { timeout: 10000 });
    if (!(await page.locator('.subtab[data-sub="history"]').innerText()).includes('HTTP history')) throw new Error('navigation command failed');
    step('commandNavigate', { view: 'Proxy → HTTP history' });

    // --- theme via settings select back to light + topbar theme button cycles ---
    await nav(page, 'settings');
    await page.waitForSelector('#set-theme', { timeout: 8000 });
    await page.locator('#set-theme').selectOption('light');
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light', null, { timeout: 5000 });
    if ((await page.locator('#set-theme').inputValue()) !== 'light') throw new Error('theme select not set');
    await nav(page, 'proxy');
    await page.waitForSelector('#theme-btn', { timeout: 5000 });
    await page.locator('#theme-btn').click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark', null, { timeout: 5000 });
    await page.locator('#theme-btn').click();
    await page.waitForTimeout(200);
    const sysTheme = await page.evaluate(() => ({ stored: localStorage.getItem('dkproxy.theme'), effective: document.documentElement.dataset.theme }));
    if (sysTheme.stored !== 'system' || sysTheme.effective !== 'light') throw new Error('theme cycle to system/effective light wrong: ' + JSON.stringify(sysTheme));
    await page.locator('#theme-btn').click();
    await page.waitForFunction(() => localStorage.getItem('dkproxy.theme') === 'light', null, { timeout: 5000 });
    step('themeSettingsAndButton', { selectLight: true, cycleDark: true, cycleSystemLight: true, backToLight: true });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('QUICKSEARCH SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '90-qs-failure.png') }); } catch (_) {}
  } finally { await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'quicksearch-smoke-result.json'), JSON.stringify(results, null, 2));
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
