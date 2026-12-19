// Comparer draft persistence smoke (clone R19): A/B text, mode and mask checkboxes are saved
// to SQLite (comparer_draft) and restored when the Comparer opens; Clear empties text but keeps
// mode/masks; a new project starts with a clean draft.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(300); }
async function newProject(page, name) {
  await page.locator('#project-btn').click();
  await page.waitForSelector('#new-project-name', { timeout: 5000 });
  await page.locator('#new-project-name').fill(name);
  await page.locator('#btn-new-project').click();
  await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, name, { timeout: 12000 });
  await page.waitForTimeout(650);
}
(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const stamp = Date.now();
  const projectName = 'cmp-draft-' + stamp;
  const leftText = 'alpha line\nbeta value=1\ngamma tail';
  const rightText = 'alpha line\nbeta value=2\ngamma tail';
  const state = async () => ({
    left: await page.locator('#cmp-left').inputValue(),
    right: await page.locator('#cmp-right').inputValue(),
    mode: await page.locator('#cmp-mode').inputValue(),
    dates: await page.locator('#cmp-mask-dates').isChecked(),
    uuids: await page.locator('#cmp-mask-uuids').isChecked(),
  });
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await newProject(page, projectName);

    await nav(page, 'comparer');
    await page.waitForSelector('#cmp-left', { timeout: 10000 });
    await page.waitForTimeout(300);
    let s = await state();
    if (s.left !== '' || s.right !== '' || s.mode !== 'lines' || s.dates) throw new Error('fresh project should have an empty default draft: ' + JSON.stringify(s));

    // Fill A/B, switch mode to Words, tick the Dates mask.
    await page.locator('#cmp-left').fill(leftText);
    await page.locator('#cmp-right').fill(rightText);
    await page.locator('#cmp-mode').selectOption('words');
    await page.locator('#cmp-masks summary').click();
    await page.locator('#cmp-mask-dates').check();
    await page.locator('#cmp-run').click();
    await page.waitForSelector('#cmp-result .cmp-inline', { timeout: 8000 });
    await page.waitForTimeout(800); // debounce (350 ms) + save

    // ---- reload: text, mode and masks are restored ----
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#nav-tabs', { timeout: 12000 });
    await nav(page, 'comparer');
    await page.waitForFunction((t) => document.querySelector('#cmp-left')?.value === t, leftText, { timeout: 8000 });
    s = await state();
    if (s.right !== rightText || s.mode !== 'words' || s.dates !== true || s.uuids !== false) throw new Error('draft not fully restored: ' + JSON.stringify(s));
    step('restoredAfterReload', { mode: s.mode, dates: s.dates, leftLen: s.left.length, rightLen: s.right.length });
    await page.screenshot({ path: path.join(SHOT_DIR, '95-comparer-draft-restored.png') });

    // ---- Clear empties text; mode + mask settings persist across reload ----
    await page.locator('#cmp-clear').click();
    await page.waitForTimeout(800);
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#nav-tabs', { timeout: 12000 });
    await nav(page, 'comparer');
    await page.waitForSelector('#cmp-left', { timeout: 10000 });
    await page.waitForFunction(() => document.querySelector('#cmp-left')?.value === '' && document.querySelector('#cmp-right')?.value === '', null, { timeout: 8000 });
    await page.waitForTimeout(250);
    s = await state();
    if (s.mode !== 'words' || s.dates !== true || s.uuids !== false) throw new Error('mode/masks should survive Clear + reload: ' + JSON.stringify(s));
    step('clearKeepsModeMasks', { mode: s.mode, dates: s.dates, left: s.left, right: s.right });

    // ---- a new project starts with a clean draft (defaults) ----
    await newProject(page, 'cmp-draft-other-' + stamp);
    await nav(page, 'comparer');
    await page.waitForSelector('#cmp-left', { timeout: 10000 });
    await page.waitForTimeout(400);
    s = await state();
    if (s.left !== '' || s.right !== '' || s.mode !== 'lines' || s.dates !== false) throw new Error('new project should not inherit the previous draft: ' + JSON.stringify(s));
    step('newProjectClean', { mode: s.mode, dates: s.dates });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('COMPARER DRAFT SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '97-comparer-draft-failure.png') }); } catch (_) {}
  } finally { await browser.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'comparer-draft-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
