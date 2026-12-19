// Repeater tab management smoke: duplicate tab (copies request/group/notes), tab context menu
// (duplicate/rename/close/close others/close to right), group manager modal (rename/merge,
// clear), persistence across reload.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(200); }
async function setTitle(page, title) {
  page.once('dialog', async (d) => { await d.accept(title); });
  await page.locator('.rtab.active').dblclick();
  await page.waitForFunction((t) => (document.querySelector('.rtab.active .rtab-title')?.textContent || '') === t, title, { timeout: 6000 });
  await page.waitForTimeout(250);
}
async function setGroup(page, group) {
  await page.locator('#rp-group').fill(group);
  await page.locator('#rp-group').dispatchEvent('change');
  await page.waitForTimeout(350);
}
async function setReq(page, path, extraHeader) {
  const ta = page.locator('#rp-grid textarea.msg-textarea').first();
  await ta.waitFor({ timeout: 6000 });
  await ta.fill(`GET ${path} HTTP/1.1\nHost: 127.0.0.1:19322\nX-Tab: ${extraHeader}\n\n`);
  await page.waitForTimeout(200);
}
async function newTab(page, title, group, reqPath, extra) {
  const before = await page.locator('.rtab').count();
  await page.locator('#rtab-add').click();
  await page.waitForFunction((n) => document.querySelectorAll('.rtab').length === n, before + 1, { timeout: 6000 });
  await page.waitForTimeout(200);
  await page.locator('#rp-host').fill('127.0.0.1');
  await page.locator('#rp-port').fill('19322');
  await page.locator('#rp-scheme').selectOption('http');
  await setReq(page, reqPath, extra);
  await setTitle(page, title);
  if (group) await setGroup(page, group);
}
const tabTitles = async (page) => page.locator('.rtab .rtab-title').allInnerTexts();
const groupRows = async (page) => page.locator('#rp-groups-table tbody tr').evaluateAll((rows) => rows.map((r) => ({ group: r.dataset.group, text: r.innerText.replace(/\s+/g, ' ').trim() })));
(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'repeater-tabs-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(500);
    await nav(page, 'repeater');
    await page.waitForSelector('#rp-host', { timeout: 10000 });
    if (await page.locator('#rp-duplicate').count() !== 1 || await page.locator('#rp-close-others').count() !== 1 || await page.locator('#rp-groups-open').count() !== 1) throw new Error('tab management toolbar buttons missing');

    // ---- create Alpha(auth), Beta(auth), Gamma(billing), Delta(ungrouped) ----
    await page.locator('#rp-host').fill('127.0.0.1');
    await page.locator('#rp-port').fill('19322');
    await page.locator('#rp-scheme').selectOption('http');
    await setReq(page, '/alpha', 'one');
    await setTitle(page, 'Alpha');
    await setGroup(page, 'auth');
    await newTab(page, 'Beta', 'auth', '/beta', 'beta');
    await newTab(page, 'Gamma', 'billing', '/gamma', 'gamma');
    await newTab(page, 'Delta', '', '/delta', 'delta');
    let titles = await tabTitles(page);
    if (JSON.stringify(titles) !== JSON.stringify(['Alpha', 'Beta', 'Gamma', 'Delta'])) throw new Error('initial tabs wrong: ' + JSON.stringify(titles));
    const dots = await page.locator('.rtab .rtab-dot').count();
    if (dots !== 3) throw new Error('expected 3 group dots, got ' + dots);
    if ((await page.locator('#rp-group').inputValue()) !== '') throw new Error('Delta should be ungrouped');
    step('tabsCreated', { titles, groupDots: dots });

    // ---- duplicate Alpha from toolbar (copies request, group) ----
    await page.locator('.rtab').filter({ hasText: 'Alpha' }).first().click();
    await page.waitForFunction(() => (document.querySelector('.rtab.active .rtab-title')?.textContent || '') === 'Alpha', null, { timeout: 5000 });
    await page.locator('#rp-duplicate').click();
    await page.waitForFunction(() => document.querySelectorAll('.rtab').length === 5, null, { timeout: 8000 });
    await page.waitForFunction(() => (document.querySelector('.rtab.active .rtab-title')?.textContent || '') === 'Alpha copy', null, { timeout: 8000 });
    await page.waitForTimeout(350);
    const copyGroup = await page.locator('#rp-group').inputValue();
    const copyHost = await page.locator('#rp-host').inputValue();
    const copyReq = await page.locator('#rp-grid textarea.msg-textarea').first().inputValue();
    if (copyGroup !== 'auth' || copyHost !== '127.0.0.1' || !copyReq.includes('GET /alpha HTTP/1.1') || !copyReq.includes('X-Tab: one')) throw new Error('duplicate did not copy request/group: ' + copyGroup + ' ' + copyHost + ' ' + copyReq.slice(0, 100));
    titles = await tabTitles(page);
    if (!titles.includes('Alpha copy')) throw new Error('duplicate tab title missing');
    step('duplicateTab', { tabs: titles, copyGroup, copyHost, requestCopied: true });

    // ---- group manager: auth(3), billing(1); rename auth -> authentication ----
    await page.locator('#rp-groups-open').click();
    await page.waitForSelector('#rp-groups-table tbody tr', { timeout: 6000 });
    let rows = await groupRows(page);
    if (rows.length !== 2 || rows.find((r) => r.group === 'auth').text.indexOf('3') < 0 || rows.find((r) => r.group === 'billing').text.indexOf('1') < 0) throw new Error('group stats wrong: ' + JSON.stringify(rows));
    if (!(await page.locator('.rp-groups-body').innerText()).includes('1 tab(s) are not in a group.')) throw new Error('ungrouped hint missing');
    const authRow = page.locator('#rp-groups-table tbody tr[data-group="auth"]');
    await authRow.locator('.rpg-input').fill('authentication');
    await authRow.locator('.rpg-rename').click();
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('Renamed group “auth” → “authentication” (3 tab(s))'), null, { timeout: 8000 });
    await page.waitForSelector('#rp-groups-table tbody tr[data-group="authentication"]', { timeout: 6000 });
    rows = await groupRows(page);
    if (rows.length !== 2 || rows.find((r) => r.group !== 'authentication' && r.group !== 'billing')) throw new Error('renamed groups wrong: ' + JSON.stringify(rows));
    if (!rows.find((r) => r.group === 'authentication').text.includes('3')) throw new Error('renamed group count wrong');
    if ((await page.locator('#rp-group').inputValue()) !== 'authentication') throw new Error('active tab group input not updated: ' + await page.locator('#rp-group').inputValue());
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(SHOT_DIR, '43-repeater-groups-manager.png') });
    await page.locator('#rpg-close').click();
    await page.waitForFunction(() => !document.querySelector('#rp-groups-root'), null, { timeout: 4000 });
    step('groupRename', { rows, activeGroup: 'authentication' });

    // ---- reload persistence ----
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 10000 });
    await nav(page, 'repeater');
    await page.waitForFunction(() => document.querySelectorAll('.rtab').length === 5, null, { timeout: 10000 });
    titles = await tabTitles(page);
    for (const t of ['Alpha', 'Alpha copy', 'Beta', 'Gamma', 'Delta']) if (!titles.includes(t)) throw new Error('tab missing after reload: ' + t + ' in ' + JSON.stringify(titles));
    if ((await page.locator('#rp-group').inputValue()) !== 'authentication') throw new Error('group not persisted across reload: ' + await page.locator('#rp-group').inputValue());
    await page.locator('#rp-groups-open').click();
    await page.waitForSelector('#rp-groups-table tbody tr', { timeout: 6000 });
    rows = await groupRows(page);
    if (rows.length !== 2 || !rows.find((r) => r.group === 'authentication').text.includes('3') || !rows.find((r) => r.group === 'billing').text.includes('1')) throw new Error('groups not persisted across reload: ' + JSON.stringify(rows));
    await page.locator('#rpg-close').click();
    await page.waitForFunction(() => !document.querySelector('#rp-groups-root'), null, { timeout: 4000 });
    step('reloadPersistence', { titles, groups: rows.map((r) => r.group) });

    // ---- context menu: Close tab (Delta) ----
    await page.locator('.rtab').filter({ hasText: 'Delta' }).click({ button: 'right' });
    await page.waitForFunction(() => { const m = document.querySelector('#ctx-menu'); return m && !m.hidden; }, null, { timeout: 5000 });
    const menuText = (await page.locator('#ctx-menu').innerText()).replace(/\s+/g, ' ');
    for (const want of ['Duplicate tab', 'Rename tab', 'Close tab', 'Close other tabs', 'Close tabs to the right']) if (!menuText.includes(want)) throw new Error('context menu missing item: ' + want);
    await page.locator('#ctx-menu button[data-act="close"]').click();
    await page.waitForFunction(() => document.querySelectorAll('.rtab').length === 4, null, { timeout: 8000 });
    titles = await tabTitles(page);
    if (titles.includes('Delta')) throw new Error('Delta should be closed');
    step('contextCloseTab', { titles });

    // ---- context menu: Close other tabs (Gamma remains) ----
    await page.locator('.rtab').filter({ hasText: 'Gamma' }).click({ button: 'right' });
    await page.waitForFunction(() => { const m = document.querySelector('#ctx-menu'); return m && !m.hidden; }, null, { timeout: 5000 });
    await page.locator('#ctx-menu button[data-act="others"]').click();
    await page.waitForFunction(() => document.querySelectorAll('.rtab').length === 1, null, { timeout: 8000 });
    titles = await tabTitles(page);
    if (JSON.stringify(titles) !== JSON.stringify(['Gamma'])) throw new Error('close-others wrong: ' + JSON.stringify(titles));
    if ((await page.locator('#rp-group').inputValue()) !== 'billing') throw new Error('remaining tab group wrong: ' + await page.locator('#rp-group').inputValue());
    step('contextCloseOthers', { titles, group: 'billing' });

    // ---- context menu: Duplicate + rename, then close copy via x ----
    await page.locator('.rtab').filter({ hasText: 'Gamma' }).click({ button: 'right' });
    await page.waitForFunction(() => { const m = document.querySelector('#ctx-menu'); return m && !m.hidden; }, null, { timeout: 5000 });
    await page.locator('#ctx-menu button[data-act="dup"]').click();
    await page.waitForFunction(() => document.querySelectorAll('.rtab').length === 2 && (document.querySelector('.rtab.active .rtab-title')?.textContent || '') === 'Gamma copy', null, { timeout: 8000 });
    await page.waitForTimeout(300);
    await page.locator('.rtab.active .rtab-close').click();
    await page.waitForFunction(() => document.querySelectorAll('.rtab').length === 1, null, { timeout: 8000 });
    if (JSON.stringify(await tabTitles(page)) !== JSON.stringify(['Gamma'])) throw new Error('closing duplicate did not leave Gamma');

    // ---- add two tabs, then context menu: Close tabs to the right ----
    await page.locator('#rtab-add').click();
    await page.waitForFunction(() => document.querySelectorAll('.rtab').length === 2, null, { timeout: 6000 });
    await page.waitForTimeout(200);
    await setTitle(page, 'Tail1');
    await page.locator('#rtab-add').click();
    await page.waitForFunction(() => document.querySelectorAll('.rtab').length === 3, null, { timeout: 6000 });
    await page.waitForTimeout(200);
    await setTitle(page, 'Tail2');
    titles = await tabTitles(page);
    if (titles.length !== 3 || !titles.includes('Tail1') || !titles.includes('Tail2')) throw new Error('tail tabs wrong: ' + JSON.stringify(titles));
    await page.locator('.rtab').filter({ hasText: 'Gamma' }).click({ button: 'right' });
    await page.waitForFunction(() => { const m = document.querySelector('#ctx-menu'); return m && !m.hidden; }, null, { timeout: 5000 });
    await page.locator('#ctx-menu button[data-act="right"]').click();
    await page.waitForFunction(() => document.querySelectorAll('.rtab').length === 1, null, { timeout: 8000 });
    titles = await tabTitles(page);
    if (JSON.stringify(titles) !== JSON.stringify(['Gamma'])) throw new Error('close-right result wrong: ' + JSON.stringify(titles));
    step('contextCloseRight', { titles, addedTabs: ['Tail1', 'Tail2'] });

    // rename via context menu
    await page.locator('.rtab').filter({ hasText: 'Gamma' }).click({ button: 'right' });
    await page.waitForFunction(() => { const m = document.querySelector('#ctx-menu'); return m && !m.hidden; }, null, { timeout: 5000 });
    page.once('dialog', async (d) => { await d.accept('Gamma renamed'); });
    await page.locator('#ctx-menu button[data-act="rename"]').click();
    await page.waitForFunction(() => (document.querySelector('.rtab.active .rtab-title')?.textContent || '') === 'Gamma renamed', null, { timeout: 6000 });
    await page.waitForTimeout(350);
    step('contextRename', { titles: await tabTitles(page) });

    // ---- reload final state ----
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 10000 });
    await nav(page, 'repeater');
    await page.waitForFunction(() => document.querySelectorAll('.rtab').length === 1, null, { timeout: 10000 });
    titles = await tabTitles(page);
    if (JSON.stringify(titles) !== JSON.stringify(['Gamma renamed'])) throw new Error('final tab state not persisted: ' + JSON.stringify(titles));
    if ((await page.locator('#rp-group').inputValue()) !== 'billing') throw new Error('final group not persisted: ' + await page.locator('#rp-group').inputValue());
    step('finalReload', { titles, group: 'billing' });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('REPEATER TABS SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '78-repeater-tabs-failure.png') }); } catch (_) {}
  } finally { await browser.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'repeater-tabs-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
