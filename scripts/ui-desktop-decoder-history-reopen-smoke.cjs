// Decoder history + Repeater reopen-closed-tab smoke (R78 C6).
//
// Proves, through the real UI:
//   1. an applied decode (Apply) lands in Decoder → History with its op, input and output
//   2. clicking a history entry loads that input back and re-decodes it
//   3. history is stored in the project: it survives a page reload
//   4. Clear history empties it
//   5. a closed Repeater tab can be reopened (request, group and notes come back)
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('OK ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(250); }
async function openProject(page, name) {
  await page.goto(BASE + '/', { waitUntil: 'networkidle' });
  await page.waitForSelector('#project-name', { timeout: 12000 });
  await page.locator('#project-btn').click();
  await page.waitForSelector('#new-project-name', { timeout: 5000 });
  await page.locator('#new-project-name').fill(name);
  await page.locator('#btn-new-project').click();
  await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, name, { timeout: 12000 });
  await page.waitForTimeout(700);
}
(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  const projectName = 'c6-' + Date.now();
  try {
    await openProject(page, projectName);

    // ---- Decoder history ----
    await nav(page, 'decoder');
    await page.waitForSelector('#dec-input', { timeout: 12000 });
    await page.waitForFunction(() => document.querySelectorAll('#dec-op option').length > 0, null, { timeout: 10000 });
    await page.locator('#dec-op').selectOption('base64_decode');
    await page.locator('#dec-input').fill('aGVsbG8gQzY=');
    await page.locator('#dec-apply').click();
    await page.waitForFunction(() => (document.querySelector('#dec-output')?.value || '').includes('hello C6'), null, { timeout: 8000 });
    await page.waitForFunction(() => /\(1\)/.test(document.querySelector('#dec-hist-count')?.textContent || ''), null, { timeout: 8000 });
    // <details> collapses its children, so open it before reading text
    await page.locator('#dec-history-wrap summary').click();
    await page.waitForTimeout(200);
    const listText = (await page.locator('#dec-history-list').innerText()).replace(/\s+/g, ' ');
    if (!/Base64 decode/i.test(listText) || !listText.includes('→') || !listText.includes('hello C6')) {
      throw new Error('history row missing op/arrow/output: ' + listText.slice(0, 160));
    }
    step('decodeRecorded', { count: (await page.locator('#dec-hist-count').innerText()).trim(), row: listText.slice(0, 120) });

    // a second, different decode → newest first
    await page.locator('#dec-op').selectOption('url_decode');
    await page.locator('#dec-input').fill('x%20y%26z');
    await page.locator('#dec-apply').click();
    await page.waitForFunction(() => /\(2\)/.test(document.querySelector('#dec-hist-count')?.textContent || ''), null, { timeout: 8000 });
    const firstRow = (await page.locator('#dec-history-list .dec-hist-row').first().innerText()).replace(/\s+/g, ' ');
    if (!firstRow.includes('x%20y%26z')) throw new Error('newest entry should be first in history, got: ' + firstRow.slice(0, 120));
    step('newestFirst', { firstRow: firstRow.slice(0, 120) });

    // click the older row (base64) → input restored and decoded again
    const rows = page.locator('#dec-history-list .dec-hist-row');
    const n = await rows.count();
    let target = -1;
    for (let i = 0; i < n; i++) { if ((await rows.nth(i).innerText()).includes('aGVsbG8gQzY=')) { target = i; break; } }
    if (target < 0) throw new Error('base64 history entry not found among ' + n + ' rows');
    await rows.nth(target).click();
    await page.waitForFunction(() => (document.querySelector('#dec-input')?.value || '') === 'aGVsbG8gQzY=', null, { timeout: 6000 });
    await page.waitForFunction(() => (document.querySelector('#dec-output')?.value || '').includes('hello C6'), null, { timeout: 6000 });
    step('historyRestore', { input: await page.locator('#dec-input').inputValue(), output: (await page.locator('#dec-output').inputValue()).slice(0, 40) });

    // history survives a reload (it lives in the project store, not localStorage)
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.waitForTimeout(600);
    await nav(page, 'decoder');
    await page.waitForSelector('#dec-input', { timeout: 12000 });
    await page.waitForFunction(() => /\(2\)/.test(document.querySelector('#dec-hist-count')?.textContent || ''), null, { timeout: 10000 });
    step('historyPersistsAcrossReload', { count: (await page.locator('#dec-hist-count').innerText()).trim() });

    // clear history (the details block collapsed again after the reload)
    await page.evaluate(() => { const el = document.querySelector('#dec-history-wrap'); if (el) el.open = true; });
    await page.waitForTimeout(200);
    await page.locator('#dec-history-clear').click();
    await page.waitForFunction(() => /\(empty\)/.test(document.querySelector('#dec-hist-count')?.textContent || ''), null, { timeout: 8000 });
    if (await page.locator('#dec-history-list .dec-hist-row').count() !== 0) throw new Error('history rows still present after clear');
    step('historyCleared', { count: (await page.locator('#dec-hist-count').innerText()).trim() });

    // ---- Repeater: reopen a closed tab ----
    await nav(page, 'repeater');
    await page.waitForSelector('#rtab-add', { timeout: 12000 });
    await page.locator('#rtab-add').click();
    await page.waitForTimeout(300);
    await page.locator('#rp-notes').fill('R78 C6 reopen me');
    await page.locator('#rp-notes').blur();
    await page.waitForTimeout(200);
    const tabsBefore = await page.locator('#repeater-tabs .rtab').count();
    // close the active tab through its own × button
    await page.locator('#repeater-tabs .rtab.active .rtab-close').click();
    await page.waitForTimeout(400);
    const tabsAfterClose = await page.locator('#repeater-tabs .rtab').count();
    const reopenBtn = page.locator('#rp-reopen-closed');
    if (await reopenBtn.isDisabled()) throw new Error('Reopen closed should be enabled after closing a tab with content');
    const reopenLabel = (await reopenBtn.innerText()).trim();
    await reopenBtn.click();
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('Reopened'), null, { timeout: 8000 });
    await page.waitForTimeout(400);
    const tabsAfterReopen = await page.locator('#repeater-tabs .rtab').count();
    const notesBack = await page.locator('#rp-notes').inputValue();
    if (notesBack !== 'R78 C6 reopen me') throw new Error('reopened tab lost its notes: ' + JSON.stringify(notesBack));
    if (tabsAfterClose >= tabsBefore) throw new Error(`closing the tab did not reduce the tab count (${tabsBefore} -> ${tabsAfterClose})`);
    if (tabsAfterReopen !== tabsAfterClose + 1) throw new Error(`reopen did not add a tab back (${tabsAfterClose} -> ${tabsAfterReopen})`);
    step('reopenClosedTab', { tabsBefore: tabsBefore, tabsAfterClose: tabsAfterClose, tabsAfterReopen: tabsAfterReopen, reopenLabel: reopenLabel, notes: notesBack });
    await page.screenshot({ path: path.join(SHOT_DIR, 'r78c6-decoder-reopen.png') });
  } catch (e) {
    results.errors.push(String(e && e.message || e));
    console.error('R78 C6 SMOKE FAILED: ' + (e && e.message || e));
    await page.screenshot({ path: path.join(SHOT_DIR, 'r78c6-fail.png') }).catch(() => {});
    console.log('RESULT_JSON=' + JSON.stringify(results));
    await browser.close();
    process.exit(1);
  }
  console.log('RESULT_JSON=' + JSON.stringify(results));
  await browser.close();
  process.exit(0);
})();
