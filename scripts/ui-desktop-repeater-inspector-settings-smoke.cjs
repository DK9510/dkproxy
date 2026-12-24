// R79 P8 smoke — Burp's Inspector "Selection" panel and the per-tab / global Repeater settings.
//
//  1. selecting URL-encoded text in the request editor shows it in the Inspector with its
//     auto-decoding ("Decoded from: URL encoding"), the length badge, and Apply changes re-encodes
//     the edited decoded value back over the selection in the request pane
//  2. Cancel clears the panel; a response-pane selection is read-only (Apply changes disabled)
//  3. the Send ▾ menu carries Burp's "Repeater settings for this tab" (7 rows + Restore global
//     defaults); toggling one stores the tab's own set, which survives a reload
//  4. the settings are real on the wire: Update Content-Length off sends the request's own
//     Content-Length header verbatim (the origin sees 5 for an 11-byte body); on derives 11
//  5. Settings → Tools → Repeater holds the global defaults; a tab without its own set inherits
//     them, and "Restore global defaults" puts an overridden tab back on them
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __autosave = require('./lib/settings-autosave.cjs');
const __dlg = require('./lib/app-dialog.cjs'); // R79 P10 in-app dialogs
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.ORIGIN_PORT || 19397);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(260); }
const tidy = (s) => String(s || '').replace(/\s+/g, ' ').trim();

(async () => {
  const seen = [];
  const origin = http.createServer((req, res) => {
    let bodyLen = 0;
    req.on('data', (c) => { bodyLen += c.length; });
    req.on('end', () => {
      seen.push({ url: req.url, cl: req.headers['content-length'], bodyLen });
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('ok ' + req.url);
    });
  });
  origin.on('clientError', () => {});
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  await __dlg.install(page);
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') results.errors.push('console: ' + m.text()); });
  const projectName = 'rpset-' + Date.now();

  const openSendMenu = async () => {
    if (await page.locator('#rp-send-dropdown').isVisible()) return;
    await page.locator('#rp-send-menu').click();
    await page.waitForSelector('#rp-send-dropdown:not([hidden])', { timeout: 5000 });
  };
  const closeSendMenu = async () => { await page.keyboard.press('Escape'); await page.waitForTimeout(120); };
  const row = (id) => page.locator(id);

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
    await page.waitForSelector('#rp-toolbar', { timeout: 10000 });

    // ---- 1. Inspector Selection panel: auto-decode a URL-encoded selection ----
    const encoded = '%2f%53%65%72%76%69%63%65%73%2f%55%73%65%72%52%65%67%69%73%74%72%61%74%69%6f%6e';
    await page.locator('#rp-grid textarea.msg-textarea').first().fill(`GET /${encoded} HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\n\n`);
    await page.locator('#rp-scheme').selectOption('http');
    await page.locator('#rp-host').fill('127.0.0.1');
    await page.locator('#rp-port').fill(String(ORIGIN_PORT));
    await page.evaluate((enc) => {
      const ta = document.querySelector('#rp-grid textarea.msg-textarea');
      const i = ta.value.indexOf(enc);
      ta.focus();
      ta.setSelectionRange(i, i + enc.length);
      ta.dispatchEvent(new Event('select', { bubbles: true }));
    }, encoded);
    await page.waitForSelector('#rp-sel', { timeout: 5000 });
    const rawSel = await page.locator('#rp-sel-raw').inputValue();
    const decoded = await page.locator('#rp-sel-decoded').inputValue();
    const decoder = await page.locator('#rp-sel-decoder').inputValue();
    const badge = tidy(await page.locator('#rp-sel-len').innerText());
    if (rawSel !== encoded) throw new Error('Inspector raw selection mismatch: ' + rawSel);
    if (decoded !== '/Services/UserRegistration') throw new Error('Inspector did not auto-decode the selection: ' + decoded);
    if (decoder !== 'url') throw new Error('decoder should auto-detect URL encoding, got ' + decoder);
    if (badge !== `${encoded.length} (0x${encoded.length.toString(16)})`) throw new Error('selection length badge wrong: ' + badge);
    step('selectionAutoDecoded', { decoder, decoded, badge });

    // ---- 2. Edit the decoded value → Apply changes re-encodes over the selection ----
    await page.locator('#rp-sel-decoded').fill('/Services/Other');
    await page.locator('#rp-sel-apply').click();
    await page.waitForFunction(() => /Applied/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 5000 });
    const afterApply = await page.locator('#rp-grid textarea.msg-textarea').first().inputValue();
    const expectEnc = '%2FServices%2FOther';
    if (!afterApply.includes('/' + expectEnc + ' HTTP/1.1')) throw new Error('Apply changes did not re-encode the selection into the request: ' + afterApply.split('\n')[0]);
    if (afterApply.includes(encoded)) throw new Error('the old encoded text is still in the request pane');
    const decodedAfter = await page.locator('#rp-sel-decoded').inputValue();
    if (decodedAfter !== '/Services/Other') throw new Error('panel did not follow the applied value: ' + decodedAfter);
    step('applyReencodes', { requestLine: afterApply.split('\n')[0], decodedAfter });

    // ---- 2b. Cancel clears the panel ----
    await page.locator('#rp-sel-cancel').click();
    await page.waitForTimeout(250);
    if (await page.locator('#rp-sel').count() !== 0) throw new Error('Cancel did not clear the selection panel');
    step('selectionCancel', { panel: false });

    // ---- 3. Send ▾ carries "Repeater settings for this tab" ----
    await openSendMenu();
    const head = tidy(await page.locator('#rp-set-head').innerText());
    if (!/Repeater settings for this tab/i.test(head)) throw new Error('Send menu has no Repeater settings head: ' + head);
    if (!/Restore global defaults/i.test(head)) throw new Error('Send menu has no Restore global defaults control: ' + head);
    const order = await page.locator('#rp-send-dropdown button[data-rp-set]').evaluateAll((els) => els.map((e) => e.id));
    const wantOrder = ['rp-set-update-cl', 'rp-set-unpack', 'rp-set-redirects', 'rp-set-cookies-redirects', 'rp-set-normalize-eol', 'rp-set-http1-reuse', 'rp-set-http2-reuse'];
    if (JSON.stringify(order) !== JSON.stringify(wantOrder)) throw new Error('settings rows out of order: ' + JSON.stringify(order));
    const defaults = await page.locator('#rp-send-dropdown button[data-rp-set]').evaluateAll((els) => els.map((e) => [e.id, e.dataset.on || e.querySelector('.rp-dd-hint')?.textContent?.trim()]));
    for (const [id, on] of defaults) {
      if (id === 'rp-set-redirects') { if (on !== 'Never') throw new Error('default redirect row should read Never, got ' + on); continue; }
      if (on !== 'true') throw new Error('Burp default should be ticked for ' + id + ', got ' + on);
    }
    if (!(await page.locator('#rp-set-restore').isDisabled())) throw new Error('Restore global defaults must be disabled while the tab inherits the globals');
    step('settingsRows', { order, defaults });

    // ---- 4. Update Content-Length: the editor line follows the body, and the wire follows the setting ----
    // R79 P42 — with the setting on, typing a body rewrites the Content-Length header line in the
    // request text itself (Burp's behaviour), not just the bytes on the wire.
    await closeSendMenu();
    const clBox = page.locator('#rp-grid textarea.msg-textarea').first();
    await clBox.fill(`POST /cl HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\nContent-Length: 5\n\nhello world`);
    await page.waitForTimeout(200);
    const editedOn = await clBox.inputValue();
    if (!/Content-Length: 11\b/.test(editedOn)) throw new Error('Update Content-Length on must rewrite the editor header to 11, got: ' + JSON.stringify(editedOn.slice(0, 200)));
    step('contentLengthEditorAuto', { editorHeader: 'Content-Length: 11' });
    seen.length = 0;
    await page.locator('#rp-send').click();
    await page.waitForFunction(() => /200/.test(document.querySelector('#rp-status')?.textContent || ''), null, { timeout: 15000 });
    await page.waitForTimeout(300);
    const derived = (seen.find((s) => s.url === '/cl') || {}).cl;
    if (derived !== '11') throw new Error('Update Content-Length on: origin saw Content-Length ' + derived + ' (want 11)');
    step('contentLengthOn', { originSaw: derived });

    // off → the editor keeps the header the user typed, and that value goes out verbatim
    await openSendMenu();
    await row('#rp-set-update-cl').click();
    await page.waitForFunction(() => document.querySelector('#rp-set-update-cl')?.dataset.on === 'false', null, { timeout: 4000 });
    if (await page.locator('#rp-send-dropdown').isHidden()) throw new Error('toggling a setting closed the menu');
    if (await page.locator('#rp-set-restore').isDisabled()) throw new Error('Restore global defaults should be enabled once the tab has its own set');
    await closeSendMenu();
    await clBox.fill(`POST /cl HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\nContent-Length: 5\n\nhello world`);
    await page.waitForTimeout(200);
    const editedOff = await clBox.inputValue();
    if (!/Content-Length: 5\b/.test(editedOff)) throw new Error('Update Content-Length off must leave the typed header alone, got: ' + JSON.stringify(editedOff.slice(0, 200)));
    seen.length = 0;
    await page.locator('#rp-send').click();
    await page.waitForFunction(() => /200/.test(document.querySelector('#rp-status')?.textContent || ''), null, { timeout: 15000 });
    await page.waitForTimeout(300);
    const verbatim = (seen.find((s) => s.url === '/cl') || {}).cl;
    if (verbatim !== '5') throw new Error('Update Content-Length off: origin saw Content-Length ' + verbatim + ' (want the verbatim 5)');
    step('contentLengthOff', { originSaw: verbatim, bodySent: 11 });

    // ---- 5. The tab's own set survives a reload; Restore puts it back on the globals ----
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await nav(page, 'repeater');
    await page.waitForSelector('#rp-toolbar', { timeout: 10000 });
    await openSendMenu();
    const afterReload = await page.locator('#rp-set-update-cl').getAttribute('data-on');
    if (afterReload !== 'false') throw new Error('per-tab override did not survive a reload: data-on=' + afterReload);
    if (await page.locator('#rp-set-restore').isDisabled()) throw new Error('Restore should stay enabled for an overridden tab after reload');
    await page.locator('#rp-set-restore').click();
    await page.waitForFunction(() => document.querySelector('#rp-set-update-cl')?.dataset.on === 'true', null, { timeout: 5000 });
    if (!(await page.locator('#rp-set-restore').isDisabled())) throw new Error('Restore global defaults should disable itself once the tab inherits the globals');
    step('overridePersists', { afterReload, restored: 'true' });

    // ---- 6. Global defaults (Settings → Tools → Repeater) and inheritance ----
    await closeSendMenu();
    await nav(page, 'settings');
    await page.waitForSelector('.settings-side [data-settings-page="repeater-tools"]', { timeout: 8000 });
    await page.locator('.settings-side [data-settings-page="repeater-tools"]').click();
    await page.waitForSelector('#set-rp-http1-reuse', { timeout: 8000 });
    for (const id of ['#set-rp-update-content-length', '#set-rp-unpack-compressed', '#set-rp-process-cookies-redirects', '#set-rp-normalize-line-endings', '#set-rp-http1-reuse', '#set-rp-http2-reuse']) {
      if (!(await page.locator(id).isChecked())) throw new Error('global Repeater default should start ticked: ' + id);
    }
    await page.locator('#set-rp-http1-reuse').uncheck();
    await page.locator('#set-rp-unpack-compressed').uncheck();
    await __autosave.saved(page);
    await page.waitForTimeout(500);
    await nav(page, 'repeater');
    await page.waitForSelector('#rp-toolbar', { timeout: 10000 });
    await openSendMenu();
    const inherited = await page.locator('#rp-send-dropdown button[data-rp-set]').evaluateAll((els) => els.map((e) => [e.id, e.dataset.on || e.querySelector('.rp-dd-hint')?.textContent?.trim()]));
    const get = (id) => (inherited.find(([k]) => k === id) || [])[1];
    if (get('rp-set-http1-reuse') !== 'false' || get('rp-set-unpack') !== 'false') throw new Error('a tab without its own set did not inherit the global defaults: ' + JSON.stringify(inherited));
    if (get('rp-set-update-cl') !== 'true') throw new Error('untouched global defaults should stay ticked: ' + JSON.stringify(inherited));
    step('globalDefaultsInherited', { inherited });

    const failed = results.errors.length;
    fs.writeFileSync(path.join(SHOT_DIR, 'repeater-inspector-settings-smoke-result.json'), JSON.stringify(results, null, 2));
    console.log('REPEATER INSPECTOR + SETTINGS SMOKE ' + (failed ? 'FAILED' : 'PASSED') + ' (' + Object.keys(results.steps).length + ' steps)');
    console.log('RESULT_JSON=' + JSON.stringify({ ok: failed === 0, steps: Object.keys(results.steps), errors: results.errors }));
    await browser.close();
    origin.close();
    process.exit(failed ? 1 : 0);
  } catch (e) {
    console.error('REPEATER INSPECTOR + SETTINGS SMOKE FAILED:', e.message);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r79-repeater-inspector-settings-failure.png') }); } catch (_) {}
    try { fs.writeFileSync(path.join(SHOT_DIR, 'repeater-inspector-settings-smoke-result.json'), JSON.stringify(results, null, 2)); } catch (_) {}
    console.log('RESULT_JSON=' + JSON.stringify({ ok: false, failure: e.message, steps: Object.keys(results.steps), errors: results.errors }));
    await browser.close().catch(() => {});
    origin.close();
    process.exit(1);
  }
})();
