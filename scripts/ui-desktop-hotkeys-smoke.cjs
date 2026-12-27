// Hotkeys smoke — Open Suite–style rebindable shortcuts (Settings → Hotkeys):
// defaults (tab switching, next/prev tab, quick search/palette, interception toggle, send-to
// Repeater/Intruder/Organizer, Repeater send Ctrl+Space, Base64/URL transforms, Delete line,
// Search in editor + next/prev result), the Hotkeys settings page (table, filter, double-click
// capture dialog, conflict unassign, reset to default, clear, reset all), persistence across
// reload, the Help → Hotkeys… entry and the live kbd labels in the menus.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.ORIGIN_PORT || 19388);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(260); }
function sendViaProxy(proxy, target) {
  return new Promise((resolve, reject) => {
    const u = new URL(target);
    const req = http.request({ host: proxy.host, port: proxy.port, method: 'GET', path: target, headers: { Host: u.host, Connection: 'close' }, timeout: 12000 }, (res) => {
      let b = ''; res.on('data', (d) => b += d); res.on('end', () => resolve({ status: res.statusCode, body: b }));
    });
    req.on('error', reject); req.setTimeout(12000, () => req.destroy(new Error('timeout'))); req.end();
  });
}
async function press(page, combo) { await page.keyboard.press(combo); await page.waitForTimeout(180); }
async function activeTab(page) { return (await page.locator('#nav-tabs .nav-tab.active').getAttribute('data-tab')) || ''; }
async function waitTab(page, tab, timeout = 6000) {
  await page.waitForFunction((t) => document.querySelector('#nav-tabs .nav-tab.active')?.dataset.tab === t, tab, { timeout });
  await page.waitForTimeout(220);
}
async function rowBinding(page, name) {
  const row = page.locator(`tr.hk-row[data-hk-name="${name}"]`);
  if (await row.count() !== 1) throw new Error('hotkey row missing: ' + name);
  return (await row.locator('.hk-pill').innerText()).trim();
}
async function setSel(page, loc, text, occurrence = 0, collapse = false) {
  await loc.focus();
  const ok = await loc.evaluate((el, a) => {
    el.focus();
    const v = el.value || '';
    let idx = -1, from = 0;
    for (let i = 0; i <= a.occurrence; i++) { idx = v.indexOf(a.text, from); if (idx < 0) return false; from = idx + 1; }
    if (a.collapse) el.setSelectionRange(idx, idx); else el.setSelectionRange(idx, idx + a.text.length);
    return true;
  }, { text, occurrence, collapse });
  if (!ok) throw new Error('selection text not found: ' + text);
}

(async () => {
  const origin = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => body += d);
    req.on('end', () => {
      origin.last = { url: req.url, headers: req.headers, body };
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('hotkey-origin-ok ' + req.url);
    });
  });
  origin.last = null;
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'hotkeys-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(700);
    // seed a proxy flow in HTTP history (selected automatically) for the Send-to hotkeys
    const proxyText = (await page.locator('#proxy-addr-text').innerText()).trim();
    const [ph, pp] = proxyText.split(':');
    const proxy = { host: ph || '127.0.0.1', port: Number(pp || 8080) };
    const seeded = await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/hk-page?seed=1`);
    if (seeded.status !== 200) throw new Error('proxy seed failed: ' + seeded.status);
    await page.waitForTimeout(600);

    // ================= 1. Quick Search / Command Palette defaults =================
    await press(page, 'Control+k');
    await page.waitForSelector('#qs-input', { timeout: 5000 });
    await press(page, 'Escape');
    await page.waitForFunction(() => !document.getElementById('qs-input'), null, { timeout: 5000 });
    await press(page, 'Control+Shift+K');
    await page.waitForSelector('#qs-input', { timeout: 5000 });
    const scope = (await page.locator('#qs-scopes .qs-scope.active').innerText()).trim();
    if (!scope.includes('Commands')) throw new Error('Ctrl+Shift+K did not open the Command Palette: ' + scope);
    await press(page, 'Escape');
    await page.waitForFunction(() => !document.getElementById('qs-input'), null, { timeout: 5000 });
    step('openShortcuts', { ctrlK: 'Quick Search', ctrlShiftK: 'Command Palette' });

    // ================= 2. Tab hotkeys (Open Suite defaults) =================
    for (const [combo, tab] of [['Control+Shift+L', 'logger'], ['Control+Shift+O', 'organizer'], ['Control+Shift+P', 'proxy'], ['Control+Shift+R', 'repeater'], ['Control+Shift+I', 'intruder']]) {
      await press(page, combo);
      await waitTab(page, tab);
    }
    // next / previous tab (R78 D3 TABS order: … scanner → repeater → intruder → collaborator)
    await press(page, 'Control+Equal');
    await waitTab(page, 'collaborator');
    await press(page, 'Control+Minus');
    await waitTab(page, 'intruder');
    await press(page, 'Control+Minus');
    await waitTab(page, 'repeater');
    // an unbound combo must not navigate
    await press(page, 'Control+Shift+8');
    if ((await activeTab(page)) !== 'repeater') throw new Error('unbound Ctrl+Shift+8 navigated: ' + await activeTab(page));
    step('tabHotkeys', { gotoProxy: 'Ctrl+Shift+P', gotoRepeater: 'Ctrl+Shift+R', gotoLogger: 'Ctrl+Shift+L', gotoOrganizer: 'Ctrl+Shift+O', gotoIntruder: 'Ctrl+Shift+I', next: 'Ctrl+Equals', prev: 'Ctrl+Minus' });

    // ================= 3. Toggle interception Ctrl+T =================
    await press(page, 'Control+t');
    await page.waitForFunction(() => /Request interception on/i.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 6000 });
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="intercept"]').click();
    await page.waitForFunction(() => (document.querySelector('#ic-pill')?.textContent || '').includes('Intercept on'), null, { timeout: 6000 }).catch(async () => {
      // the intercept view renders the pill on tab open; a re-render may still be pending
      await page.waitForTimeout(500);
    });
    if (!(await page.locator('#ic-pill').innerText()).includes('Intercept on')) throw new Error('Ctrl+T did not turn interception on: ' + await page.locator('#ic-pill').innerText());
    await press(page, 'Control+t');
    await page.waitForFunction(() => (document.querySelector('#ic-pill')?.textContent || '').includes('Intercept off'), null, { timeout: 6000 });
    step('toggleIntercept', { on: 'Intercept on', off: 'Intercept off' });

    // ================= 4. Send to Repeater (Ctrl+R) from HTTP history =================
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 10000 });
    await page.waitForFunction(() => (document.querySelector('#history-detail')?.innerText || '').includes('/hk-page'), null, { timeout: 8000 });
    await press(page, 'Control+r');
    await waitTab(page, 'repeater');
    await page.waitForSelector('#rp-host', { timeout: 8000 });
    if ((await page.locator('#rp-host').inputValue()) !== '127.0.0.1') throw new Error('Ctrl+R did not send the selected flow to Repeater: host ' + await page.locator('#rp-host').inputValue());
    if ((await page.locator('#rp-port').inputValue()) !== String(ORIGIN_PORT)) throw new Error('Repeater port wrong after Ctrl+R: ' + await page.locator('#rp-port').inputValue());
    step('sendToRepeater', { combo: 'Ctrl+R', host: '127.0.0.1', port: ORIGIN_PORT });

    // ================= 5. Text-editing hotkeys in the Repeater request editor =================
    const ta = page.locator('#rp-grid textarea.msg-textarea').first();
    await ta.waitFor({ timeout: 8000 });
    await ta.fill(`GET /hk-page?k=1 HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\nX-Tag: a b\nX-Drop: remove-me\n\nbody=hk2`);
    await page.waitForTimeout(200);
    // Base64-encode Ctrl+B / decode Ctrl+Shift+B on the selected "a b"
    await setSel(page, ta, 'a b');
    await press(page, 'Control+b');
    let v = await ta.inputValue();
    if (!v.includes('X-Tag: YSBi')) throw new Error('Ctrl+B (Base64-encode) did not encode the selection: ' + v.slice(0, 160));
    await press(page, 'Control+Shift+B');
    v = await ta.inputValue();
    if (!v.includes('X-Tag: a b')) throw new Error('Ctrl+Shift+B (Base64-decode) did not restore the selection: ' + v.slice(0, 160));
    // URL-encode Ctrl+U / decode Ctrl+Shift+U
    await press(page, 'Control+u');
    v = await ta.inputValue();
    if (!v.includes('X-Tag: a%20b')) throw new Error('Ctrl+U (URL-encode) did not encode the selection: ' + v.slice(0, 160));
    await press(page, 'Control+Shift+U');
    v = await ta.inputValue();
    if (!v.includes('X-Tag: a b')) throw new Error('Ctrl+Shift+U (URL-decode) did not restore the selection: ' + v.slice(0, 160));
    step('encodeHotkeys', { base64: 'YSBi', url: 'a%20b', restored: true });

    // Delete line Ctrl+D (caret on the X-Drop line)
    await setSel(page, ta, 'X-Drop: remove-me', 0, true);
    await press(page, 'Control+d');
    v = await ta.inputValue();
    if (v.includes('X-Drop')) throw new Error('Ctrl+D did not delete the current line: ' + v.slice(0, 200));
    if (!v.includes('X-Tag: a b') || !v.includes('body=hk2')) throw new Error('Ctrl+D damaged neighbouring lines: ' + v.slice(0, 200));
    step('deleteLine', { combo: 'Ctrl+D', removed: 'X-Drop: remove-me' });

    // Search in editor Ctrl+S → the message's search field; typing highlights every match; next
    // Ctrl+Period / previous Ctrl+Comma step them; Esc clears the query (R79 P53).
    await ta.focus();
    await press(page, 'Control+s');
    await page.waitForFunction(() => document.activeElement && document.activeElement.classList.contains('ms-input'), null, { timeout: 5000 });
    await page.keyboard.type('hk');
    await page.waitForFunction(() => (document.querySelector('#rp-grid .ms-count')?.dataset.count || '') === '2', null, { timeout: 5000 });
    await page.waitForFunction(() => (document.querySelector('#rp-grid .ms-count')?.dataset.index || '') === '1', null, { timeout: 5000 });
    await press(page, 'Control+Period');
    await page.waitForFunction(() => (document.querySelector('#rp-grid .ms-count')?.dataset.index || '') === '2', null, { timeout: 5000 });
    await press(page, 'Control+Comma');
    await page.waitForFunction(() => (document.querySelector('#rp-grid .ms-count')?.dataset.index || '') === '1', null, { timeout: 5000 });
    await press(page, 'Escape');
    await page.waitForFunction(() => (document.querySelector('#rp-grid .ms-input')?.value || '') === '' && document.querySelector('#rp-grid .ms-count')?.dataset.count === '0', null, { timeout: 5000 });
    step('editorFindHotkeys', { search: 'Ctrl+S', next: 'Ctrl+Period', prev: 'Ctrl+Comma', count: '2 highlights, index 1 → 2 → 1', esc: true });

    // ================= 6. Send Repeater request Ctrl+Space =================
    await page.locator('#rp-grid textarea.msg-textarea').first().focus();
    await press(page, 'Control+Space');
    await page.waitForFunction(() => /200/.test(document.querySelector('#rp-status')?.textContent || '') && !/Sending/.test(document.querySelector('#rp-status')?.textContent || ''), null, { timeout: 15000 });
    await page.waitForFunction(() => Array.from(document.querySelectorAll('#rp-grid textarea.msg-textarea')).some((t) => (t.value || '').includes('hotkey-origin-ok')), null, { timeout: 8000 });
    if (!origin.last || origin.last.url !== '/hk-page?k=1') throw new Error('Ctrl+Space did not send the request: ' + JSON.stringify(origin.last));
    if (!String(origin.last.body || '').includes('body=hk2')) throw new Error('edited body was not sent: ' + String(origin.last.body || '').slice(0, 120));
    if (origin.last.headers['x-drop']) throw new Error('Ctrl+D deleted header was still sent');
    if (!String(origin.last.headers['x-tag'] || '').includes('a b')) throw new Error('X-Tag header wrong after edits: ' + origin.last.headers['x-tag']);
    const rpStatus = (await page.locator('#rp-status').innerText()).replace(/\s+/g, ' ');
    step('repeaterSend', { combo: 'Ctrl+Space', status: rpStatus.slice(0, 60), originSaw: origin.last.url, editedBodySent: true });

    // ================= 6b. Ctrl+I inside Repeater sends THAT request to Intruder =================
    // Burp's Ctrl+I sends the message in front: in Repeater it is the Repeater draft, not a flow
    // selected in Proxy → HTTP history.
    await nav(page, 'repeater');
    await page.waitForSelector('#rp-grid textarea.msg-textarea', { timeout: 8000 });
    await page.locator('#rp-grid textarea.msg-textarea').first().focus();
    await press(page, 'Control+i');
    await waitTab(page, 'intruder');
    await page.waitForSelector('#it-host', { timeout: 8000 });
    const itFromRepeater = await page.locator('#it-host').inputValue();
    if (itFromRepeater !== '127.0.0.1') throw new Error('Ctrl+I in Repeater did not send the Repeater request to Intruder: host ' + itFromRepeater);
    const itRepeaterTpl = await page.locator('#it-grid textarea.msg-textarea').first().inputValue();
    if (!itRepeaterTpl.includes('/hk-page')) throw new Error('the Intruder template is not the Repeater request: ' + itRepeaterTpl.slice(0, 160));
    step('repeaterCtrlI', { combo: 'Ctrl+I', from: 'Repeater', host: itFromRepeater, templateHasPath: true });

    // ================= 7. Send to Intruder Ctrl+I & Send to Organizer Ctrl+O =================
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 10000 });
    await page.waitForFunction(() => (document.querySelector('#history-detail')?.innerText || '').includes('/hk-page'), null, { timeout: 8000 });
    await press(page, 'Control+i');
    await waitTab(page, 'intruder');
    await page.waitForSelector('#it-host', { timeout: 8000 });
    if ((await page.locator('#it-host').inputValue()) !== '127.0.0.1') throw new Error('Ctrl+I did not send the flow to Intruder: host ' + await page.locator('#it-host').inputValue());
    if (!(await page.locator('#it-grid textarea.msg-textarea').first().inputValue()).includes('/hk-page')) throw new Error('Intruder request template missing the sent flow');
    step('sendToIntruder', { combo: 'Ctrl+I', host: '127.0.0.1', templateHasPath: true });

    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 10000 });
    await page.waitForFunction(() => (document.querySelector('#history-detail')?.innerText || '').includes('/hk-page'), null, { timeout: 8000 });
    await press(page, 'Control+o');
    await page.waitForFunction(() => /Saved to Organizer/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 6000 });
    const orgToast = (await page.locator('#toast').innerText()).replace(/\s+/g, ' ').slice(0, 100);
    await nav(page, 'organizer');
    await page.waitForFunction(() => /hk-page/.test(document.querySelector('#view')?.innerText || ''), null, { timeout: 8000 });
    step('sendToOrganizer', { combo: 'Ctrl+O', toast: orgToast.slice(0, 60), organizerHasFlow: true });

    // ================= 8. Settings → Hotkeys page =================
    await nav(page, 'settings');
    await page.waitForSelector('#set-theme', { timeout: 8000 });
    const sideTexts = await page.locator('.settings-side .snav').allInnerTexts();
    if (!sideTexts.map((x) => x.trim()).includes('Hotkeys')) throw new Error('settings side nav missing Hotkeys: ' + JSON.stringify(sideTexts));
    await page.locator('.settings-side [data-settings-page="hotkeys"]').click();
    await page.waitForSelector('#hotkeys-table', { timeout: 8000 });
    await page.waitForFunction(() => document.querySelectorAll('tr.hk-row').length >= 45, null, { timeout: 6000 });
    const totalRows = await page.locator('tr.hk-row').count();
    const countTxt = (await page.locator('#hk-count').innerText()).trim();
    if (!countTxt.includes(`of ${totalRows} action`)) throw new Error('hotkey count wrong: ' + countTxt);
    const headTxt = (await page.locator('#hotkeys-table thead').innerText()).replace(/\s+/g, ' ').trim();
    if (headTxt !== 'Action Category Hotkey') throw new Error('hotkeys table header wrong: ' + headTxt);
    const noteTxt = (await page.locator('.hk-note').innerText()).replace(/\s+/g, ' ');
    if (!noteTxt.includes('Double-click an action') || !noteTxt.includes('must include the Control key')) throw new Error('hotkeys note wrong: ' + noteTxt);
    if ((await page.locator('.settings-card h2').innerText()).trim() !== 'Hotkeys') throw new Error('hotkeys page heading wrong');
    const defaultsExpected = {
      'Go to Proxy': 'Ctrl+Shift+P', 'Go to Repeater': 'Ctrl+Shift+R', 'Go to Intruder': 'Ctrl+Shift+I', 'Go to Logger': 'Ctrl+Shift+L', 'Go to Organizer': 'Ctrl+Shift+O',
      'Send to Repeater': 'Ctrl+R', 'Send to Intruder': 'Ctrl+I', 'Send to Organizer': 'Ctrl+O',
      'Toggle interception on/off': 'Ctrl+T', 'Forward intercepted message': 'Ctrl+F',
      'Base64-encode': 'Ctrl+B', 'Base64-decode': 'Ctrl+Shift+B', 'URL-encode key characters': 'Ctrl+U', 'URL-decode': 'Ctrl+Shift+U', 'Delete line': 'Ctrl+D',
      'Search in editor': 'Ctrl+S', 'Next search result in editor': 'Ctrl+Period', 'Previous search result in editor': 'Ctrl+Comma',
      'Go to next tab': 'Ctrl+Equals', 'Go to previous tab': 'Ctrl+Minus', 'Open search window': 'Ctrl+K', 'Send Repeater request': 'Ctrl+Space',
    };
    for (const [name, want] of Object.entries(defaultsExpected)) {
      const got = await rowBinding(page, name);
      if (got !== want) throw new Error(`default hotkey for ${name}: got ${got}, want ${want}`);
    }
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(SHOT_DIR, 'r46-hotkeys-settings.png') });
    step('hotkeysPage', { rows: totalRows, count: countTxt, defaultsChecked: Object.keys(defaultsExpected).length, note: true });

    // filter: action name / category / hotkey
    await page.locator('#hk-search').fill('base64');
    await page.waitForFunction(() => document.querySelectorAll('tr.hk-row').length === 2, null, { timeout: 5000 });
    const filtered = await page.locator('tr.hk-row').evaluateAll((els) => els.map((e) => e.dataset.hkName));
    if (JSON.stringify(filtered) !== JSON.stringify(['Base64-encode', 'Base64-decode'])) throw new Error('filter base64 wrong: ' + JSON.stringify(filtered));
    await page.locator('#hk-search').fill('Switch tab');
    await page.waitForFunction(() => document.querySelectorAll('tr.hk-row').length >= 10, null, { timeout: 5000 });
    const cats = await page.locator('tr.hk-row .hk-cat').allInnerTexts();
    if (cats.some((c) => c.trim() !== 'Switch tab')) throw new Error('category filter leaked other rows: ' + JSON.stringify(cats));
    const switchCount = cats.length;
    await page.locator('#hk-search').fill('ctrl+shift+r');
    await page.waitForFunction(() => document.querySelectorAll('tr.hk-row').length === 1, null, { timeout: 5000 });
    const byKey = await page.locator('tr.hk-row').getAttribute('data-hk-name');
    if (byKey !== 'Go to Repeater') throw new Error('filter by hotkey wrong: ' + byKey);
    await page.locator('#hk-search').fill('');
    await page.waitForFunction((n) => document.querySelectorAll('tr.hk-row').length === n, totalRows, { timeout: 5000 });
    step('hotkeysFilter', { name: ['Base64-encode', 'Base64-decode'], category: switchCount, byKey: 'Go to Repeater' });

    // ---- edit: double-click row → capture Ctrl+Shift+9 → save ----
    const settingsRow = (name) => page.locator(`tr.hk-row[data-hk-name="${name}"]`);
    await settingsRow('Go to Decoder').dblclick();
    await page.waitForSelector('#hk-edit-overlay', { timeout: 5000 });
    if (!(await page.locator('.hk-edit-label').innerText()).includes('Go to Decoder')) throw new Error('edit dialog missing action name');
    if (!(await page.evaluate(() => document.activeElement?.id === 'hk-capture'))) throw new Error('capture field not focused');
    if ((await page.locator('#hk-capture').inputValue()) !== '') throw new Error('Go to Decoder should start unbound');
    // a key without Control is rejected
    await press(page, 'b');
    await page.waitForFunction(() => (document.querySelector('#hk-problem')?.textContent || '').includes('must use the Control key'), null, { timeout: 3000 });
    if ((await page.locator('#hk-capture').inputValue()) !== '') throw new Error('plain key should not be captured');
    await press(page, 'Control+Shift+9');
    if ((await page.locator('#hk-capture').inputValue()) !== 'Ctrl+Shift+9') throw new Error('capture value wrong: ' + await page.locator('#hk-capture').inputValue());
    if ((await page.locator('#hk-problem').innerText()).trim() !== '') throw new Error('unexpected conflict message for unassigned key');
    await page.locator('#hk-save').click();
    await page.waitForFunction(() => !document.getElementById('hk-edit-overlay'), null, { timeout: 5000 });
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('Hotkey for “Go to Decoder” set to Ctrl+Shift+9'), null, { timeout: 5000 });
    if ((await rowBinding(page, 'Go to Decoder')) !== 'Ctrl+Shift+9') throw new Error('new binding not shown');
    if ((await settingsRow('Go to Decoder').getAttribute('class') || '').includes('hk-custom') === false) throw new Error('custom row tag missing');
    if (!(await page.locator('#hk-count').innerText()).includes('1 custom')) throw new Error('custom count wrong: ' + await page.locator('#hk-count').innerText());
    // the new hotkey works: Ctrl+Shift+9 → Decoder
    await press(page, 'Control+Shift+9');
    await waitTab(page, 'decoder');
    step('rebindAndUse', { action: 'Go to Decoder', binding: 'Ctrl+Shift+9', navigated: 'decoder', plainKeyRejected: true });

    // ---- conflict: bind Go to Comparer to Ctrl+Shift+9 → Go to Decoder is unassigned ----
    await nav(page, 'settings');
    await page.locator('.settings-side [data-settings-page="hotkeys"]').click();
    await page.waitForSelector('#hotkeys-table', { timeout: 8000 });
    await settingsRow('Go to Comparer').dblclick();
    await page.waitForSelector('#hk-edit-overlay', { timeout: 5000 });
    await press(page, 'Control+Shift+9');
    await page.waitForFunction(() => /Already assigned to/.test(document.querySelector('#hk-problem')?.textContent || ''), null, { timeout: 4000 });
    const conflictTxt = (await page.locator('#hk-problem').innerText()).replace(/\s+/g, ' ');
    if (!conflictTxt.includes('Go to Decoder') || !conflictTxt.includes('will be unassigned')) throw new Error('conflict message wrong: ' + conflictTxt);
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(SHOT_DIR, 'r46-hotkeys-conflict.png') });
    await page.locator('#hk-save').click();
    await page.waitForFunction(() => !document.getElementById('hk-edit-overlay'), null, { timeout: 5000 });
    if ((await rowBinding(page, 'Go to Comparer')) !== 'Ctrl+Shift+9') throw new Error('Comparer should now own Ctrl+Shift+9');
    if ((await rowBinding(page, 'Go to Decoder')) !== '—') throw new Error('Decoder should be unassigned after the conflict: ' + await rowBinding(page, 'Go to Decoder'));
    await press(page, 'Control+Shift+9');
    await waitTab(page, 'comparer');
    step('conflictUnassign', { winner: 'Go to Comparer', loser: 'Go to Decoder', problem: conflictTxt.slice(0, 80) });

    // ---- reset to default / clear / escape-cancel ----
    await nav(page, 'settings');
    await page.locator('.settings-side [data-settings-page="hotkeys"]').click();
    await page.waitForSelector('#hotkeys-table', { timeout: 8000 });
    // customise Send to Repeater → Ctrl+Alt+9; then Reset to default → Ctrl+R
    await settingsRow('Send to Repeater').dblclick();
    await page.waitForSelector('#hk-edit-overlay', { timeout: 5000 });
    await press(page, 'Control+Alt+9');
    if ((await page.locator('#hk-capture').inputValue()) !== 'Ctrl+Alt+9') throw new Error('Ctrl+Alt capture wrong: ' + await page.locator('#hk-capture').inputValue());
    await page.locator('#hk-save').click();
    await page.waitForFunction(() => !document.getElementById('hk-edit-overlay'), null, { timeout: 5000 });
    if ((await rowBinding(page, 'Send to Repeater')) !== 'Ctrl+Alt+9') throw new Error('custom Send to Repeater not saved');
    await settingsRow('Send to Repeater').dblclick();
    await page.waitForSelector('#hk-edit-overlay', { timeout: 5000 });
    await page.locator('#hk-reset-default').click();
    if ((await page.locator('#hk-capture').inputValue()) !== 'Ctrl+R') throw new Error('Reset to default did not show Ctrl+R: ' + await page.locator('#hk-capture').inputValue());
    await page.locator('#hk-save').click();
    await page.waitForFunction(() => !document.getElementById('hk-edit-overlay'), null, { timeout: 5000 });
    if ((await rowBinding(page, 'Send to Repeater')) !== 'Ctrl+R') throw new Error('Send to Repeater not restored to default');
    // clear Go to Comparer → unbound; Ctrl+Shift+9 no longer navigates
    await settingsRow('Go to Comparer').dblclick();
    await page.waitForSelector('#hk-edit-overlay', { timeout: 5000 });
    await page.locator('#hk-clear').click();
    if ((await page.locator('#hk-capture').inputValue()) !== '') throw new Error('Clear did not empty the capture field');
    await page.locator('#hk-save').click();
    await page.waitForFunction(() => !document.getElementById('hk-edit-overlay'), null, { timeout: 5000 });
    if ((await rowBinding(page, 'Go to Comparer')) !== '—') throw new Error('Go to Comparer should show — after Clear');
    await press(page, 'Control+Shift+9');
    await page.waitForTimeout(350);
    if ((await activeTab(page)) !== 'settings') throw new Error('cleared hotkey still navigated: ' + await activeTab(page));
    // Escape cancels an edit without saving
    await settingsRow('Go to Sequencer').dblclick();
    await page.waitForSelector('#hk-edit-overlay', { timeout: 5000 });
    await press(page, 'Control+Shift+6');
    if ((await page.locator('#hk-capture').inputValue()) !== 'Ctrl+Shift+6') throw new Error('capture Ctrl+Shift+6 wrong');
    await press(page, 'Escape');
    await page.waitForFunction(() => !document.getElementById('hk-edit-overlay'), null, { timeout: 5000 });
    if ((await rowBinding(page, 'Go to Sequencer')) !== '—') throw new Error('Escape should cancel the edit without saving');
    step('resetClearCancel', { resetDefault: 'Ctrl+R', cleared: 'Go to Comparer', clearedKeyDead: true, escapeCancelled: true });

    // ---- persistence: custom binding survives reload; Reset all restores defaults ----
    await settingsRow('Go to Sequencer').dblclick();
    await page.waitForSelector('#hk-edit-overlay', { timeout: 5000 });
    await press(page, 'Control+Shift+7');
    await page.locator('#hk-save').click();
    await page.waitForFunction(() => !document.getElementById('hk-edit-overlay'), null, { timeout: 5000 });
    if ((await rowBinding(page, 'Go to Sequencer')) !== 'Ctrl+Shift+7') throw new Error('Sequencer custom binding not saved');
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 10000 });
    await page.waitForTimeout(500);
    await nav(page, 'settings');
    await page.locator('.settings-side [data-settings-page="hotkeys"]').click();
    await page.waitForSelector('#hotkeys-table', { timeout: 8000 });
    if ((await rowBinding(page, 'Go to Sequencer')) !== 'Ctrl+Shift+7') throw new Error('custom binding did not survive reload: ' + await rowBinding(page, 'Go to Sequencer'));
    await press(page, 'Control+Shift+7');
    await waitTab(page, 'sequencer');
    // Reset all to defaults
    await nav(page, 'settings');
    await page.locator('.settings-side [data-settings-page="hotkeys"]').click();
    await page.waitForSelector('#hotkeys-table', { timeout: 8000 });
    await page.locator('#hk-reset-all').click();
    await page.waitForFunction(() => !/custom/.test(document.querySelector('#hk-count')?.textContent || ''), null, { timeout: 5000 });
    if ((await rowBinding(page, 'Go to Sequencer')) !== '—') throw new Error('Reset all did not clear Sequencer binding');
    if ((await rowBinding(page, 'Go to Decoder')) !== '—' || (await rowBinding(page, 'Go to Comparer')) !== '—') throw new Error('Reset all left custom bindings behind');
    const stored = await page.evaluate(() => localStorage.getItem('dkproxy.hotkeys.v1'));
    if (stored !== '{}') throw new Error('Reset all did not clear stored overrides: ' + stored);
    step('persistAndResetAll', { customAfterReload: 'Ctrl+Shift+7', navigated: 'sequencer', resetAll: true, storedAfterReset: stored });

    // ---- Help menu: Hotkeys… entry + live kbd labels ----
    await press(page, 'Control+Shift+P');
    await waitTab(page, 'proxy');
    await page.locator('#view-menu-btn').click();
    await page.waitForSelector('#shell-menu:not([hidden])', { timeout: 5000 });
    const viewMenu = (await page.locator('#shell-menu').innerText()).replace(/\s+/g, ' ');
    if (!viewMenu.includes('Ctrl+K') || !viewMenu.includes('Ctrl+Shift+K')) throw new Error('View menu kbd labels missing: ' + viewMenu.slice(0, 200));
    await press(page, 'Escape');
    await page.locator('#help-menu-btn').click();
    await page.waitForSelector('#shell-menu:not([hidden])', { timeout: 5000 });
    const helpMenu = (await page.locator('#shell-menu').innerText()).replace(/\s+/g, ' ');
    if (!helpMenu.includes('Hotkeys…')) throw new Error('Help menu missing Hotkeys… entry');
    await page.locator('#shell-menu button[data-act="hotkeys"]').click();
    await page.waitForSelector('#hotkeys-table', { timeout: 8000 });
    // side nav back to Proxy → general settings page
    await page.locator('.settings-side [data-settings-page="general"]').click();
    await page.waitForSelector('#set-theme', { timeout: 6000 });
    step('menusAndNav', { viewKbd: ['Ctrl+K', 'Ctrl+Shift+K'], helpHotkeysEntry: true, backToGeneral: true });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('HOTKEYS SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r46-hotkeys-failure.png') }); } catch (_) {}
  } finally { await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'hotkeys-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
