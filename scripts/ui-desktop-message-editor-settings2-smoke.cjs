// R54 smoke (new feature only) — Settings → Message editor part 2:
//   "Highlight request / response syntax" toggle (body.editor-highlight-off → monochrome, overlay hidden)
//   and "Case-sensitive search by default" (Find bar's Aa toggle starts active).
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(300); }
async function openEditorSettings(page) {
  await nav(page, 'settings');
  await page.waitForSelector('.settings-side [data-settings-page="message-editor"]', { timeout: 8000 });
  await page.locator('.settings-side [data-settings-page="message-editor"]').click();
  await page.waitForSelector('#set-editor-highlight', { timeout: 6000 });
}
async function save(page) { await page.locator('#btn-save-settings').click(); await page.waitForFunction(() => /Settings saved/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 7000 }); await page.waitForTimeout(350); }
async function editorState(page) {
  return page.evaluate(() => {
    const hl = document.querySelector('#rp-grid .msg-highlight');
    const ta = document.querySelector('#rp-grid textarea.msg-textarea');
    return { bodyOff: document.body.classList.contains('editor-highlight-off'), hlDisplay: hl ? getComputedStyle(hl).display : null, taColor: ta ? getComputedStyle(ta).color : null, taFill: ta ? getComputedStyle(ta).webkitTextFillColor : null };
  });
}
async function openReqFind(page) {
  await page.locator('#rp-grid .msg-pane').first().locator('.find-btn').click();
  await page.waitForSelector('#rp-grid .msg-find', { timeout: 5000 });
  const active = await page.locator('#rp-grid .msg-pane').first().locator('.find-case').evaluate((el) => el.classList.contains('active'));
  await page.locator('#rp-grid .msg-pane').first().locator('.find-close').click();
  await page.waitForTimeout(200);
  return active;
}
(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  const page = await context.newPage();
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'r54-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(700);

    // 1) controls exist with defaults
    await openEditorSettings(page);
    if (!(await page.locator('#set-editor-highlight').isChecked())) throw new Error('highlight should default to checked');
    if (await page.locator('#set-editor-search-case').isChecked()) throw new Error('search-case should default to unchecked');
    step('controls', { highlightDefault: true, searchCaseDefault: false });

    // 2) defaults in Repeater: highlight overlay visible, find not case-sensitive
    await nav(page, 'repeater');
    await page.waitForSelector('#rp-grid textarea.msg-textarea', { timeout: 10000 });
    await page.waitForTimeout(400);
    const s0 = await editorState(page);
    if (s0.bodyOff || s0.hlDisplay === 'none') throw new Error('highlight should be on by default: ' + JSON.stringify(s0));
    const f0 = await openReqFind(page);
    if (f0) throw new Error('Find should start case-insensitive by default');
    step('defaults', { highlight: { bodyOff: false, hlDisplay: s0.hlDisplay }, findCaseActive: f0 });

    // 3) turn highlight off + case-sensitive search on
    await openEditorSettings(page);
    await page.locator('#set-editor-highlight').uncheck();
    await page.locator('#set-editor-search-case').check();
    await save(page);
    await nav(page, 'repeater');
    await page.waitForSelector('#rp-grid textarea.msg-textarea', { timeout: 8000 });
    await page.waitForTimeout(400);
    const s1 = await editorState(page);
    if (!s1.bodyOff) throw new Error('editor-highlight-off body class missing');
    if (s1.hlDisplay !== 'none') throw new Error('highlight overlay should be hidden: ' + JSON.stringify(s1));
    if (!s1.taColor || /rgba?\(0, 0, 0, 0\)/.test(s1.taColor) || s1.taFill === 'rgba(0, 0, 0, 0)') throw new Error('textarea text should be visible when highlight off: ' + JSON.stringify(s1));
    const f1 = await openReqFind(page);
    if (!f1) throw new Error('Find should start case-sensitive when setting on');
    await page.screenshot({ path: path.join(SHOT_DIR, 'r54-repeater-highlight-off.png') });
    step('highlightOffAndSearchCase', { bodyOff: s1.bodyOff, hlDisplay: s1.hlDisplay, taColor: s1.taColor, findCaseActive: f1 });

    // 4) reload → persisted + applied
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 10000 });
    await page.waitForTimeout(900);
    await nav(page, 'repeater');
    await page.waitForSelector('#rp-grid textarea.msg-textarea', { timeout: 10000 });
    await page.waitForTimeout(400);
    const s2 = await editorState(page);
    if (!s2.bodyOff || s2.hlDisplay !== 'none') throw new Error('highlight-off not persisted after reload: ' + JSON.stringify(s2));
    const f2 = await openReqFind(page);
    if (!f2) throw new Error('search-case default not persisted after reload');
    await openEditorSettings(page);
    if (await page.locator('#set-editor-highlight').isChecked()) throw new Error('highlight checkbox should be unchecked after reload');
    if (!(await page.locator('#set-editor-search-case').isChecked())) throw new Error('search-case checkbox should be checked after reload');
    step('reloadPersistence', { applied: { bodyOff: s2.bodyOff, hlDisplay: s2.hlDisplay }, findCaseActive: f2, controlsPersisted: true });

    // 5) restore defaults
    await page.locator('#set-editor-highlight').check();
    await page.locator('#set-editor-search-case').uncheck();
    await save(page);
    await nav(page, 'repeater');
    await page.waitForSelector('#rp-grid textarea.msg-textarea', { timeout: 8000 });
    await page.waitForTimeout(400);
    const s3 = await editorState(page);
    if (s3.bodyOff || s3.hlDisplay === 'none') throw new Error('highlight not restored: ' + JSON.stringify(s3));
    if (await openReqFind(page)) throw new Error('find should be case-insensitive again after restore');
    step('restoreDefaults', { bodyOff: s3.bodyOff, hlDisplay: s3.hlDisplay, findCaseActive: false });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R54 SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r54-failure.png') }); } catch (_) {}
  } finally { await context.close(); await browser.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'r54-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
