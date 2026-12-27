// R79 P54 smoke — Settings → User interface → Message editor → Font → "Select font…":
// Burp's Select font dialog (font family list of installed fonts, size list, "Use font smoothing",
// live sample "<Font> <size>px", OK / Cancel) and the chosen font applied to every message editor
// (.msg-textarea + .msg-highlight overlay + Raw line numbers + Hex views), persisted and restorable.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __autosave = require('./lib/settings-autosave.cjs');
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
  await page.waitForSelector('#btn-editor-select-font', { timeout: 6000 });
}
async function save(page) { await __autosave.saved(page); await page.waitForTimeout(350); }
async function openDialog(page) {
  await page.locator('#btn-editor-select-font').click();
  await page.waitForSelector('#select-font-dialog #sfd-fonts .sfd-opt', { timeout: 6000 });
}
const dialogState = (page) => page.evaluate(() => {
  const s = document.querySelector('#sfd-sample');
  const cs = s ? getComputedStyle(s) : null;
  return {
    title: document.querySelector('#sfd-title')?.textContent.trim(),
    fonts: Array.from(document.querySelectorAll('#sfd-fonts .sfd-opt')).map((b) => b.dataset.family),
    fontLabels: Array.from(document.querySelectorAll('#sfd-fonts .sfd-opt')).map((b) => b.textContent.trim()),
    selectedFont: document.querySelector('#sfd-fonts .sfd-opt.selected')?.dataset.family,
    sizes: Array.from(document.querySelectorAll('#sfd-sizes .sfd-opt')).map((b) => b.dataset.size),
    selectedSize: document.querySelector('#sfd-sizes .sfd-opt.selected')?.dataset.size,
    smooth: document.querySelector('#sfd-smooth')?.checked,
    sample: s ? s.textContent.trim() : null,
    sampleFont: cs ? cs.fontFamily : null,
    sampleSize: cs ? cs.fontSize : null,
    sampleSmoothing: cs ? cs.webkitFontSmoothing : null,
    note: document.querySelector('#sfd-count')?.textContent.trim(),
    buttons: Array.from(document.querySelectorAll('#select-font-dialog .app-dialog-foot button')).map((b) => b.textContent.trim()),
  };
});
// Independent re-probe of the font list inside the page: every family the dialog lists (except the
// "(default)" entry) must really measure differently from the generic families on this machine.
const reprobe = (page, families) => page.evaluate((list) => {
  const ctx = document.createElement('canvas').getContext('2d');
  const probe = 'mmmmmmmmmmlliWWMWQ@#0123456789';
  const avail = (name) => {
    for (const base of ['monospace', 'serif', 'sans-serif']) {
      ctx.font = '72px ' + base;
      const w0 = ctx.measureText(probe).width;
      ctx.font = '72px "' + name + '", ' + base;
      const w1 = ctx.measureText(probe).width;
      if (Math.abs(w1 - w0) > 0.5) return true;
    }
    return false;
  };
  const out = {};
  for (const f of list) out[f] = f === '' ? null : avail(f);
  return out;
}, families);
const editorStyles = (page, scope) => page.evaluate((sel) => {
  const root = document.querySelector(sel) || document;
  const ta = root.querySelector('textarea.msg-textarea');
  const hl = root.querySelector('.msg-highlight');
  const ln = root.querySelector('.msg-lineno');
  const hex = root.querySelector('.hex-view, .hex-textarea');
  const pick = (el) => (el ? { fontFamily: getComputedStyle(el).fontFamily, fontSize: getComputedStyle(el).fontSize, smoothing: getComputedStyle(el).webkitFontSmoothing } : null);
  return {
    varFont: getComputedStyle(document.documentElement).getPropertyValue('--editor-font').trim(),
    varSize: getComputedStyle(document.documentElement).getPropertyValue('--editor-font-size').trim(),
    bodySmoothOff: document.body.classList.contains('editor-font-smooth-off'),
    ta: pick(ta), hl: pick(hl), lineno: pick(ln), hex: pick(hex),
  };
}, scope);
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

    // ================= 1. the Font row on Settings → Message editor =================
    await openEditorSettings(page);
    const row = await page.evaluate(() => ({
      readout: document.querySelector('#set-editor-font-readout')?.textContent.trim(),
      btn: document.querySelector('#btn-editor-select-font')?.textContent.trim(),
      fam: document.querySelector('#set-editor-font-family')?.value,
      size: document.querySelector('#set-editor-font-size')?.value,
      sizeTag: document.querySelector('#set-editor-font-size')?.tagName,
      smooth: document.querySelector('#set-editor-font-smoothing')?.value,
      oldSelect: !!document.querySelector('select#set-editor-font-size'),
      label: document.querySelector('#set-editor-font-readout')?.closest('.field')?.querySelector('label')?.textContent.trim(),
    }));
    if (row.label !== 'Font' || row.btn !== 'Select font…') throw new Error('Font row wrong: ' + JSON.stringify(row));
    if (row.readout !== 'Default (Cascadia Mono) · 11.5 px · font smoothing on') throw new Error('readout wrong: ' + row.readout);
    if (row.fam !== '' || row.size !== '11.5' || row.smooth !== 'on' || row.sizeTag !== 'INPUT' || row.oldSelect) throw new Error('font fields wrong: ' + JSON.stringify(row));
    step('fontRow', row);

    // ================= 2. the dialog: Burp's Select font layout, real installed-font list =========
    await openDialog(page);
    const d0 = await dialogState(page);
    if (d0.title !== 'Select font') throw new Error('dialog title wrong: ' + d0.title);
    if (JSON.stringify(d0.buttons) !== JSON.stringify(['Cancel', 'OK'])) throw new Error('dialog buttons wrong: ' + JSON.stringify(d0.buttons));
    if (d0.fontLabels[0] !== '(default) Cascadia Mono') throw new Error('first font entry should be the default stack: ' + d0.fontLabels[0]);
    if (d0.selectedFont !== '' || d0.selectedSize !== '11.5' || d0.smooth !== true) throw new Error('dialog initial selection wrong: ' + JSON.stringify({ f: d0.selectedFont, s: d0.selectedSize, sm: d0.smooth }));
    if (d0.sample !== 'Cascadia Mono 11.5px') throw new Error('sample text wrong: ' + d0.sample);
    if (!/Cascadia Mono/.test(d0.sampleFont) || d0.sampleSize !== '11.5px') throw new Error('sample font/size wrong: ' + JSON.stringify({ f: d0.sampleFont, s: d0.sampleSize }));
    if (d0.sampleSmoothing !== 'antialiased') throw new Error('sample smoothing wrong: ' + d0.sampleSmoothing);
    if (JSON.stringify(d0.sizes) !== JSON.stringify(['8', '9', '10', '11', '11.5', '12', '13', '14', '15', '16', '17', '18', '20', '22', '24'])) throw new Error('size list wrong: ' + JSON.stringify(d0.sizes));
    const listed = d0.fonts.filter((f) => f !== '');
    if (listed.length < 3) throw new Error('expected several installed fonts listed, got ' + JSON.stringify(listed));
    if (JSON.stringify(d0.fontLabels.slice(1).map((l) => l.toLowerCase())) !== JSON.stringify(listed.map((l) => l.toLowerCase()).slice().sort())) throw new Error('font list not alphabetical: ' + JSON.stringify(d0.fontLabels));
    const checks = await reprobe(page, d0.fonts);
    const bogus = Object.keys(checks).filter((f) => checks[f] === false);
    if (bogus.length) throw new Error('dialog lists fonts the browser cannot resolve: ' + JSON.stringify(bogus));
    if (!/installed font\(s\) detected/.test(d0.note || '') || !new RegExp('^' + listed.length + ' installed').test(d0.note)) throw new Error('dialog note wrong: ' + d0.note);
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79p54-select-font-dialog.png') });
    step('dialogLayout', { title: d0.title, fonts: d0.fontLabels, sizes: d0.sizes, smooth: d0.smooth, sample: d0.sample, sampleFont: d0.sampleFont, note: d0.note, buttons: d0.buttons, reprobedInstalled: listed.length });

    // ================= 3. live sample follows the selection =================
    // computed font-family is `Consolas, "Cascadia Mono", ...` (identifier names lose their quotes),
    // so compare the FIRST family of the stack instead of matching the raw string.
    const fam1 = (ff) => (String(ff || '').split(',')[0] || '').replace(/["']/g, '').trim();
    const target = listed.includes('Consolas') ? 'Consolas' : listed[listed.length - 1];
    await page.locator(`#sfd-fonts .sfd-opt[data-family="${target}"]`).click();
    await page.locator('#sfd-sizes .sfd-opt[data-size="13"]').click();
    await page.locator('#sfd-smooth').uncheck();
    const d1 = await dialogState(page);
    if (d1.sample !== `${target} 13px`) throw new Error('sample did not follow font/size: ' + d1.sample);
    if (fam1(d1.sampleFont) !== target || d1.sampleSize !== '13px') throw new Error('sample style wrong: ' + JSON.stringify({ f: d1.sampleFont, s: d1.sampleSize }));
    if (d1.sampleSmoothing !== 'none') throw new Error('sample smoothing did not switch off: ' + d1.sampleSmoothing);
    await page.locator('#sfd-smooth').check();
    const d1b = await dialogState(page);
    if (d1b.sampleSmoothing !== 'antialiased') throw new Error('sample smoothing did not switch on: ' + d1b.sampleSmoothing);
    step('liveSample', { font: target, picked: { sample: d1.sample, fontFamily: d1.sampleFont, fontSize: d1.sampleSize, smoothingOff: d1.sampleSmoothing, smoothingOn: d1b.sampleSmoothing } });

    // ================= 4. OK applies: settings, CSS vars, message editor + overlay =================
    await page.locator('#sfd-smooth').uncheck();
    await page.locator('#sfd-ok').click();
    await page.waitForSelector('#select-font-dialog', { state: 'detached', timeout: 5000 });
    await save(page);
    const applied = await page.evaluate(() => ({
      readout: document.querySelector('#set-editor-font-readout')?.textContent.trim(),
      fam: document.querySelector('#set-editor-font-family')?.value,
      size: document.querySelector('#set-editor-font-size')?.value,
      smooth: document.querySelector('#set-editor-font-smoothing')?.value,
    }));
    if (applied.readout !== `${target} · 13 px · font smoothing off`) throw new Error('readout after OK wrong: ' + applied.readout);
    if (applied.fam !== target || applied.size !== '13' || applied.smooth !== 'off') throw new Error('hidden fields after OK wrong: ' + JSON.stringify(applied));
    await nav(page, 'repeater');
    await page.waitForSelector('#rp-grid textarea.msg-textarea', { timeout: 10000 });
    await page.waitForTimeout(400);
    const st1 = await editorStyles(page, '#rp-grid');
    if (fam1(st1.varFont) !== target || st1.varSize !== '13px' || !st1.bodySmoothOff) throw new Error('CSS vars not applied: ' + JSON.stringify(st1));
    if (fam1(st1.ta.fontFamily) !== target || st1.ta.fontSize !== '13px') throw new Error('textarea font not applied: ' + JSON.stringify(st1.ta));
    if (!st1.hl || fam1(st1.hl.fontFamily) !== target || st1.hl.fontSize !== '13px') throw new Error('highlight overlay font not synced: ' + JSON.stringify(st1.hl));
    if (st1.ta.smoothing !== 'none' || st1.hl.smoothing !== 'none') throw new Error('font smoothing off not applied: ' + JSON.stringify({ ta: st1.ta.smoothing, hl: st1.hl.smoothing }));
    // Raw view: the line-number gutter follows the same family + size, Hex too.
    await page.locator('#rp-grid .msg-pane').first().locator('.editor-tab[data-view="raw"]').click();
    await page.waitForTimeout(400);
    const stRaw = await editorStyles(page, '#rp-grid');
    if (!stRaw.lineno) throw new Error('Raw gutter missing');
    if (fam1(stRaw.lineno.fontFamily) !== target || stRaw.lineno.fontSize !== '13px') throw new Error('Raw line-number gutter does not follow the font: ' + JSON.stringify(stRaw.lineno));
    await page.locator('#rp-grid .msg-pane').first().locator('.editor-tab[data-view="hex"]').click();
    await page.waitForTimeout(400);
    const stHex = await editorStyles(page, '#rp-grid');
    if (!stHex.hex || fam1(stHex.hex.fontFamily) !== target) throw new Error('Hex view does not follow the font: ' + JSON.stringify(stHex.hex));
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79p54-repeater-font-applied.png') });
    step('applyOnOk', { applied, varFont: st1.varFont, varSize: st1.varSize, bodySmoothOff: st1.bodySmoothOff, textarea: st1.ta, overlay: st1.hl, rawGutter: stRaw.lineno, hex: stHex.hex });

    // ================= 5. Cancel discards =================
    await openEditorSettings(page);
    await openDialog(page);
    const d2 = await dialogState(page);
    if (d2.selectedFont !== target || d2.selectedSize !== '13' || d2.smooth !== false) throw new Error('dialog does not reopen on the current font: ' + JSON.stringify({ f: d2.selectedFont, s: d2.selectedSize, sm: d2.smooth }));
    const other = listed.includes('Cascadia Code') && target !== 'Cascadia Code' ? 'Cascadia Code' : (listed.find((f) => f !== target) || target);
    await page.locator(`#sfd-fonts .sfd-opt[data-family="${other}"]`).click();
    await page.locator('#sfd-sizes .sfd-opt[data-size="16"]').click();
    await page.locator('#sfd-smooth').check();
    await page.locator('#sfd-cancel').click();
    await page.waitForSelector('#select-font-dialog', { state: 'detached', timeout: 5000 });
    await page.waitForTimeout(300);
    const afterCancel = await page.evaluate(() => ({
      readout: document.querySelector('#set-editor-font-readout')?.textContent.trim(),
      fam: document.querySelector('#set-editor-font-family')?.value,
      size: document.querySelector('#set-editor-font-size')?.value,
      smooth: document.querySelector('#set-editor-font-smoothing')?.value,
      varFont: getComputedStyle(document.documentElement).getPropertyValue('--editor-font').trim(),
      varSize: getComputedStyle(document.documentElement).getPropertyValue('--editor-font-size').trim(),
    }));
    if (afterCancel.fam !== target || afterCancel.size !== '13' || afterCancel.smooth !== 'off' || afterCancel.varSize !== '13px' || fam1(afterCancel.varFont) !== target) throw new Error('Cancel changed the font: ' + JSON.stringify(afterCancel));
    // Escape also cancels
    await openDialog(page);
    await page.keyboard.press('Escape');
    await page.waitForSelector('#select-font-dialog', { state: 'detached', timeout: 5000 });
    step('cancelDiscards', { triedFont: other, triedSize: 16, kept: afterCancel });

    // ================= 6. persisted across a reload =================
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 10000 });
    await page.waitForTimeout(900);
    await nav(page, 'repeater');
    await page.waitForSelector('#rp-grid textarea.msg-textarea', { timeout: 10000 });
    await page.waitForTimeout(400);
    const st2 = await editorStyles(page, '#rp-grid');
    if (fam1(st2.ta.fontFamily) !== target || st2.ta.fontSize !== '13px' || !st2.bodySmoothOff || st2.ta.smoothing !== 'none') throw new Error('font not restored after reload: ' + JSON.stringify(st2));
    await openEditorSettings(page);
    const readoutReload = (await page.locator('#set-editor-font-readout').innerText()).trim();
    if (readoutReload !== `${target} · 13 px · font smoothing off`) throw new Error('readout not persisted: ' + readoutReload);
    await openDialog(page);
    const d3 = await dialogState(page);
    if (d3.selectedFont !== target || d3.selectedSize !== '13' || d3.smooth !== false) throw new Error('dialog after reload wrong: ' + JSON.stringify({ f: d3.selectedFont, s: d3.selectedSize, sm: d3.smooth }));
    step('persistReload', { textarea: st2.ta, readout: readoutReload, dialogReopened: { font: d3.selectedFont, size: d3.selectedSize, smooth: d3.smooth } });

    // ================= 7. back to the default stack =================
    await page.locator('#sfd-fonts .sfd-opt[data-family=""]').click();
    await page.locator('#sfd-sizes .sfd-opt[data-size="11.5"]').click();
    await page.locator('#sfd-smooth').check();
    await page.locator('#sfd-ok').click();
    await page.waitForSelector('#select-font-dialog', { state: 'detached', timeout: 5000 });
    await save(page);
    await nav(page, 'repeater');
    await page.waitForSelector('#rp-grid textarea.msg-textarea', { timeout: 8000 });
    await page.waitForTimeout(400);
    const st3 = await editorStyles(page, '#rp-grid');
    if (st3.varFont !== '"Cascadia Mono", Consolas, "Courier New", monospace' || st3.varSize !== '11.5px' || st3.bodySmoothOff) throw new Error('defaults not restored: ' + JSON.stringify({ v: st3.varFont, s: st3.varSize, off: st3.bodySmoothOff }));
    if (st3.ta.fontSize !== '11.5px' || fam1(st3.ta.fontFamily) === target) throw new Error('textarea still on the custom font: ' + JSON.stringify(st3.ta));
    await openEditorSettings(page);
    const readoutReset = (await page.locator('#set-editor-font-readout').innerText()).trim();
    if (readoutReset !== 'Default (Cascadia Mono) · 11.5 px · font smoothing on') throw new Error('readout after reset wrong: ' + readoutReset);
    step('resetDefault', { varFont: st3.varFont, varSize: st3.varSize, textarea: st3.ta, readout: readoutReset });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R79 P54 SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r79p54-failure.png') }); } catch (_) {}
  } finally { await context.close(); await browser.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'r79p54-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
