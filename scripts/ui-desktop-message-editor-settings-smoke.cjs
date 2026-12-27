// R51 smoke (new feature only) — Settings → User interface → Message editor:
//   font size (10–16 px) + "Wrap text in message editors" applied live to every message
//   editor (Repeater/history/Logger share .msg-textarea), persisted after reload, restorable.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __autosave = require('./lib/settings-autosave.cjs');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(300); }
async function editorStyles(page) {
  return page.evaluate(() => {
    const ta = document.querySelector('#rp-grid textarea.msg-textarea');
    if (!ta) return null;
    const cs = getComputedStyle(ta);
    const hl = document.querySelector('#rp-grid .msg-highlight');
    return { fontSize: cs.fontSize, whiteSpace: cs.whiteSpace, hlFontSize: hl ? getComputedStyle(hl).fontSize : null, bodyWrapOff: document.body.classList.contains('editor-wrap-off'), bodyCustom: document.body.classList.contains('editor-font-custom') };
  });
}
async function openEditorSettings(page) {
  await nav(page, 'settings');
  await page.waitForSelector('.settings-side [data-settings-page="message-editor"]', { timeout: 8000 });
  await page.locator('.settings-side [data-settings-page="message-editor"]').click();
  await page.waitForSelector('#btn-editor-select-font', { timeout: 6000 });
}
async function save(page) {
  await __autosave.saved(page);
  await page.waitForTimeout(350);
}
// R79 P54 — the font size is chosen in Burp's "Select font" dialog now (Font row → Select font…).
async function pickFont(page, opts) {
  const o = opts || {};
  await page.locator('#btn-editor-select-font').click();
  await page.waitForSelector('#select-font-dialog #sfd-fonts .sfd-opt', { timeout: 5000 });
  if (o.family !== undefined) await page.locator(`#sfd-fonts .sfd-opt[data-family="${o.family}"]`).click();
  if (o.size !== undefined) await page.locator(`#sfd-sizes .sfd-opt[data-size="${o.size}"]`).click();
  if (o.smoothing !== undefined) { const c = page.locator('#sfd-smooth'); if (o.smoothing) await c.check(); else await c.uncheck(); }
  await page.locator('#sfd-ok').click();
  await page.waitForSelector('#select-font-dialog', { state: 'detached', timeout: 5000 });
}
(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  const page = await context.newPage();
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'r51-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(700);

    // ================= 1. Settings → User interface → Message editor page =================
    await nav(page, 'settings');
    await page.waitForSelector('#set-theme', { timeout: 8000 });
    const uiGroup = await page.evaluate(() => {
      const groups = [...document.querySelectorAll('.settings-side .settings-group')];
      const g = groups.find((x) => /USER INTERFACE/i.test(x.textContent));
      const out = [];
      let el = g && g.nextElementSibling;
      while (el && !el.classList.contains('settings-group')) { if (el.classList.contains('snav')) out.push(el.textContent.trim()); el = el.nextElementSibling; }
      return out;
    });
    // R78 B4 added User interface -> Performance (memory meter) as a fifth entry.
    if (JSON.stringify(uiGroup) !== JSON.stringify(['Appearance', 'Display', 'Message editor', 'Hotkeys', 'Performance'])) throw new Error('User interface nav wrong: ' + JSON.stringify(uiGroup));
    await page.locator('.settings-side [data-settings-page="message-editor"]').click();
    await page.waitForSelector('#btn-editor-select-font', { timeout: 6000 });
    if ((await page.locator('.settings-card h2').innerText()).trim() !== 'Message editor') throw new Error('page heading wrong');
    if (!(await page.locator('.settings-crumb').innerText()).includes('User interface › Message editor')) throw new Error('breadcrumb wrong');
    const readout = (await page.locator('#set-editor-font-readout').innerText()).trim();
    if (readout !== 'Default (Cascadia Mono) · 11.5 px · font smoothing on') throw new Error('font readout wrong: ' + readout);
    if ((await page.locator('#set-editor-font-size').inputValue()) !== '11.5') throw new Error('default font size should be 11.5');
    await page.locator('#btn-editor-select-font').click();
    await page.waitForSelector('#select-font-dialog #sfd-sizes .sfd-opt', { timeout: 5000 });
    const fontOpts = (await page.locator('#sfd-sizes .sfd-opt').allInnerTexts()).map((x) => x.trim());
    if (JSON.stringify(fontOpts) !== JSON.stringify(['8', '9', '10', '11', '11.5', '12', '13', '14', '15', '16', '17', '18', '20', '22', '24'])) throw new Error('font size options wrong: ' + JSON.stringify(fontOpts));
    if (!(await page.locator('#sfd-smooth').isChecked())) throw new Error('Use font smoothing should default to checked');
    if ((await page.locator('#sfd-sample').innerText()).trim() !== 'Cascadia Mono 11.5px') throw new Error('sample text wrong: ' + await page.locator('#sfd-sample').innerText());
    await page.locator('#sfd-cancel').click();
    await page.waitForSelector('#select-font-dialog', { state: 'detached', timeout: 5000 });
    if (!(await page.locator('#set-editor-wrap').isChecked())) throw new Error('wrap should default to checked');
    await page.screenshot({ path: path.join(SHOT_DIR, 'r51-settings-message-editor.png') });
    step('settingsPage', { userInterfaceNav: uiGroup, fontReadout: readout, dialogSizes: fontOpts, defaultFont: '11.5 px', defaultWrap: true, crumb: 'User interface › Message editor' });

    // ================= 2. Defaults applied in Repeater =================
    await nav(page, 'repeater');
    await page.waitForSelector('#rp-grid textarea.msg-textarea', { timeout: 10000 });
    await page.waitForTimeout(400);
    const s0 = await editorStyles(page);
    if (s0.fontSize !== '11.5px' || s0.whiteSpace !== 'pre-wrap' || s0.bodyWrapOff) throw new Error('default editor styles wrong: ' + JSON.stringify(s0));
    step('defaultStyles', s0);

    // ================= 3. Change font to 14 px + wrap off → live apply =================
    await openEditorSettings(page);
    await pickFont(page, { size: 14 });
    await page.locator('#set-editor-wrap').uncheck();
    await save(page);
    await nav(page, 'repeater');
    await page.waitForSelector('#rp-grid textarea.msg-textarea', { timeout: 8000 });
    await page.waitForTimeout(400);
    const s1 = await editorStyles(page);
    if (s1.fontSize !== '14px') throw new Error('font size not applied: ' + JSON.stringify(s1));
    if (s1.whiteSpace !== 'pre') throw new Error('wrap off not applied (white-space): ' + JSON.stringify(s1));
    if (!s1.bodyWrapOff || !s1.bodyCustom) throw new Error('body classes not set: ' + JSON.stringify(s1));
    if (s1.hlFontSize && s1.hlFontSize !== '14px') throw new Error('highlight overlay font not synced: ' + JSON.stringify(s1));
    await page.screenshot({ path: path.join(SHOT_DIR, 'r51-repeater-font-14.png') });
    step('applyFontAndWrap', s1);

    // ================= 4. Reload → persisted and still applied =================
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 10000 });
    await page.waitForTimeout(900);
    await nav(page, 'repeater');
    await page.waitForSelector('#rp-grid textarea.msg-textarea', { timeout: 10000 });
    await page.waitForTimeout(400);
    const s2 = await editorStyles(page);
    if (s2.fontSize !== '14px' || s2.whiteSpace !== 'pre' || !s2.bodyWrapOff) throw new Error('editor prefs not restored after reload: ' + JSON.stringify(s2));
    await openEditorSettings(page);
    if ((await page.locator('#set-editor-font-size').inputValue()) !== '14') throw new Error('font select not persisted: ' + await page.locator('#set-editor-font-size').inputValue());
    if (await page.locator('#set-editor-wrap').isChecked()) throw new Error('wrap checkbox should be unchecked after reload');
    step('reloadPersistence', { appliedAfterReload: { fontSize: s2.fontSize, whiteSpace: s2.whiteSpace, bodyWrapOff: s2.bodyWrapOff }, selectValue: '14', wrapChecked: false });

    // ================= 5. Restore defaults (11.5 + wrap on) =================
    await pickFont(page, { size: 11.5 });
    await page.locator('#set-editor-wrap').check();
    await save(page);
    await nav(page, 'repeater');
    await page.waitForSelector('#rp-grid textarea.msg-textarea', { timeout: 8000 });
    await page.waitForTimeout(400);
    const s3 = await editorStyles(page);
    if (s3.fontSize !== '11.5px' || s3.whiteSpace !== 'pre-wrap' || s3.bodyWrapOff || s3.bodyCustom) throw new Error('restore defaults failed: ' + JSON.stringify(s3));
    step('restoreDefaults', s3);

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R51 SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r51-failure.png') }); } catch (_) {}
  } finally { await context.close(); await browser.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'r51-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
