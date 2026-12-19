// Comparer item shelf smoke (clone R8/R9, Open Suite Comparer "items" workflow):
// Add A / Add B → shelf, Use as A / Use as B → compare, Paste (clipboard), Load file…,
// Remove, Clear items; shelf survives tab switches, reload and projects (SQLite comparer_items); A/B text is left alone by Clear items.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(300); }
(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const plainFile = 'file based comparer shelf sample\nsecond line for the diff';
  const filePath = 'D:/dkproxy/analysis/tmp/cmp-shelf-file.txt';
  fs.writeFileSync(filePath, plainFile, 'utf8');
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  let clipboardOk = true;
  try { await ctx.grantPermissions(['clipboard-read', 'clipboard-write']); } catch (_) { clipboardOk = false; }
  const page = await ctx.newPage();
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'cmp-shelf-' + Date.now();
  const itemCount = () => page.locator('#cmp-items .cmp-item').count();
  const itemTexts = async () => (await page.locator('#cmp-items .cmp-item').allInnerTexts()).map((s) => s.replace(/\s+/g, ' '));
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(650);

    await nav(page, 'comparer');
    await page.waitForSelector('#cmp-shelf', { timeout: 10000 });
    if (await page.locator('#cmp-items .cmp-shelf-empty').count() !== 1) throw new Error('empty shelf hint missing');
    const left = '{"user":"alice","role":"viewer","ts":"2026-12-18T10:00:00Z"}';
    const right = '{"user":"alice","role":"admin","ts":"2026-12-18T10:00:00Z"}';
    await page.locator('#cmp-left').fill(left);
    await page.locator('#cmp-right').fill(right);
    await page.locator('#cmp-item-add-a').click();
    await page.waitForFunction(() => document.querySelectorAll('#cmp-items .cmp-item').length === 1, null, { timeout: 5000 });
    await page.locator('#cmp-item-add-b').click();
    await page.waitForFunction(() => document.querySelectorAll('#cmp-items .cmp-item').length === 2, null, { timeout: 5000 });
    let itemsText = await itemTexts();
    if (!/A: \{"user":"alice"/.test(itemsText[0]) || !/B: \{"user":"alice"/.test(itemsText[1])) throw new Error('shelf item names wrong: ' + JSON.stringify(itemsText));
    step('addFromAB', { count: 2, names: itemsText.map((s) => s.slice(0, 46)) });

    // Clear A/B does not clear the shelf.
    await page.locator('#cmp-clear').click();
    await page.waitForTimeout(200);
    if ((await page.locator('#cmp-left').inputValue()) !== '' || (await page.locator('#cmp-right').inputValue()) !== '') throw new Error('Clear should empty A and B textareas');
    if (await itemCount() !== 2) throw new Error('Clear A/B must not clear shelf items');
    if (await page.locator('#cmp-result .cmp-table').count() !== 0) throw new Error('Clear should clear the compare result');
    step('clearKeepsShelf', { items: await itemCount() });

    // Use shelf items as A and B, then compare.
    await page.locator('#cmp-items .cmp-item').nth(0).locator('.cmp-item-use-a').click();
    await page.waitForFunction((want) => document.querySelector('#cmp-left')?.value === want, left, { timeout: 5000 });
    await page.locator('#cmp-items .cmp-item').nth(1).locator('.cmp-item-use-b').click();
    await page.waitForFunction((want) => document.querySelector('#cmp-right')?.value === want, right, { timeout: 5000 });
    await page.locator('#cmp-run').click();
    await page.waitForFunction(() => /difference\(s\)/.test(document.querySelector('#cmp-summary')?.textContent || ''), null, { timeout: 8000 });
    const sum = (await page.locator('#cmp-summary').innerText()).replace(/\s+/g, ' ');
    const dm = /(\d+) difference/.exec(sum);
    if (!dm || Number(dm[1]) === 0) throw new Error('shelf A/B compare should report a difference: ' + sum);
    step('useAsAB', { summary: sum.slice(0, 110), differences: Number(dm[1]) });

    // Paste from clipboard (if the webview grants clipboard-read; Chromium with permission does).
    let pasteWorks = false;
    if (clipboardOk) {
      try {
        await page.evaluate(() => navigator.clipboard.writeText('pasted shelf item value'));
        await page.locator('#cmp-item-paste').click();
        await page.waitForFunction(() => document.querySelectorAll('#cmp-items .cmp-item').length === 3, null, { timeout: 5000 });
        itemsText = await itemTexts();
        if (!itemsText[2].includes('pasted shelf item value')) throw new Error('pasted item text missing: ' + itemsText[2]);
        pasteWorks = true;
      } catch (e) {
        // Clipboard can be unavailable in some webviews — the shelf must still offer a clear toast.
        const toastText = (await page.locator('#toast').innerText().catch(() => '')).replace(/\s+/g, ' ');
        if (!/Clipboard not available/i.test(toastText)) throw e;
      }
    }
    step('pasteItem', { clipboardOk, pasted: pasteWorks, count: await itemCount() });

    // Load a file into the shelf.
    const beforeFile = await itemCount();
    await page.locator('#cmp-file-input').setInputFiles(filePath);
    await page.waitForFunction((n) => document.querySelectorAll('#cmp-items .cmp-item').length === n, beforeFile + 1, { timeout: 6000 });
    itemsText = await itemTexts();
    const fileRow = itemsText.find((t) => t.includes('File: cmp-shelf-file.txt'));
    if (!fileRow || !fileRow.includes(String(plainFile.length))) throw new Error('file shelf item wrong: ' + JSON.stringify(itemsText.slice(-1)));
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(SHOT_DIR, '88-comparer-shelf.png') });
    step('loadFile', { fileItem: fileRow.slice(0, 80), count: await itemCount() });

    // ---- Shelf items persist with the project (SQLite): reload and reopen Comparer ----
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#nav-tabs', { timeout: 12000 });
    await nav(page, 'comparer');
    await page.waitForSelector('#cmp-shelf', { timeout: 10000 });
    await page.waitForFunction((n) => document.querySelectorAll('#cmp-items .cmp-item').length === n, 4, { timeout: 8000 });
    itemsText = await itemTexts();
    if (!itemsText.some((t) => t.includes('File: cmp-shelf-file.txt'))) throw new Error('file item missing after reload: ' + JSON.stringify(itemsText));
    if (!itemsText.some((t) => t.includes('pasted shelf item value'))) throw new Error('pasted item missing after reload: ' + JSON.stringify(itemsText));
    step('shelfSurvivesReload', { count: 4, items: itemsText.map((t) => t.slice(0, 44)) });

    // Use file item as A.
    const fileIdx = (await itemTexts()).findIndex((t) => t.includes('File: cmp-shelf-file.txt'));
    await page.locator('#cmp-items .cmp-item').nth(fileIdx).locator('.cmp-item-use-a').click();
    await page.waitForFunction((want) => document.querySelector('#cmp-left')?.value === want, plainFile, { timeout: 5000 });
    // After a reload there is no result yet; the first Solve runs the compare explicitly below.
    await page.locator('#cmp-run').click();
    await page.waitForFunction(() => /difference\(s\)/.test(document.querySelector('#cmp-summary')?.textContent || ''), null, { timeout: 8000 });

    // Shelf survives switching tabs.
    const total = await itemCount();
    await nav(page, 'dashboard');
    await nav(page, 'comparer');
    await page.waitForSelector('#cmp-shelf', { timeout: 8000 });
    await page.waitForFunction((n) => document.querySelectorAll('#cmp-items .cmp-item').length === n, total, { timeout: 6000 });
    step('shelfSurvivesTabs', { count: total });

    // Remove one item, then clear the shelf; A text stays.
    await page.locator('#cmp-items .cmp-item').nth(fileIdx).locator('.cmp-item-remove').click();
    await page.waitForFunction((n) => document.querySelectorAll('#cmp-items .cmp-item').length === n, total - 1, { timeout: 5000 });
    await page.locator('#cmp-item-clear').click();
    await page.waitForFunction(() => document.querySelectorAll('#cmp-items .cmp-item').length === 0, null, { timeout: 5000 });
    if (await page.locator('#cmp-items .cmp-shelf-empty').count() !== 1) throw new Error('empty shelf hint should return after Clear items');
    if ((await page.locator('#cmp-left').inputValue()) !== plainFile) throw new Error('Clear items must not clear the A textarea');
    step('removeAndClear', { afterRemove: total - 1, afterClear: 0, aKept: true });

    // Clear is persisted too: reload and the shelf stays empty.
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#nav-tabs', { timeout: 12000 });
    await nav(page, 'comparer');
    await page.waitForSelector('#cmp-shelf', { timeout: 10000 });
    await page.waitForTimeout(900);
    if (await itemCount() !== 0) throw new Error('cleared shelf should stay empty after reload');
    if (await page.locator('#cmp-items .cmp-shelf-empty').count() !== 1) throw new Error('empty hint should show after reload');
    step('clearPersists', { count: 0 });

    // Empty Add A is refused with a toast.
    await page.locator('#cmp-left').fill('');
    await page.locator('#cmp-item-add-a').click();
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('Nothing to add'), null, { timeout: 5000 });
    if (await itemCount() !== 0) throw new Error('empty A should not add a shelf item');
    step('emptyAddRefused', { count: 0 });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('COMPARER SHELF SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '89-comparer-shelf-failure.png') }); } catch (_) {}
  } finally { await browser.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'comparer-shelf-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
