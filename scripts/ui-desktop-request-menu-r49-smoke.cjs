// R49 smoke — Burp-driven request context menu parity in dkproxy:
//   Send to Repeater (new tab) / Decoder, Change request method, Paste host / URL as request,
//   Convert selection (URL / HTML / Base64 / Hex encode+decode), Copy prettified request,
//   Copy links in response, Open response in browser menu entry, grouped Engagement tools;
//   Repeater group tab menu (Edit group / Ungroup tabs / Close all tabs in group);
//   Settings — Project → Scope and Project → Logging pages (Burp Settings tree).
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __autosave = require('./lib/settings-autosave.cjs');
const __dlg = require('./lib/app-dialog.cjs'); // R79 P10 in-app dialogs
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.R49_ORIGIN_PORT || 19601);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(300); }
async function fillRaw(page, text) { const ta = page.locator('#rp-grid textarea.msg-textarea').first(); await ta.waitFor({ timeout: 8000 }); await ta.fill(text); await page.waitForTimeout(240); }
async function rawVal(page) { return page.locator('#rp-grid textarea.msg-textarea').first().inputValue(); }
async function openMenuOnReq(page) {
  await page.locator('#rp-grid textarea.msg-textarea').first().click({ button: 'right' });
  await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 5000 });
}
async function menuClick(page, act) { await page.locator(`#ctx-menu button[data-act="${act}"]`).click(); await page.waitForTimeout(320); }
async function menuActs(page) { return page.locator('#ctx-menu button[data-act]').evaluateAll((els) => els.map((e) => ({ act: e.dataset.act, disabled: e.disabled, text: e.innerText.trim() }))); }
async function toastText(page) { return (await page.locator('#toast').innerText().catch(() => '')) || ''; }
// R79 P5: groups are set from the tab context menu (the Group field and Groups… modal are gone).
// R79 P6: the tab's groups moved into the "Add tab to group ▸" flyout (Burp's tab context menu).
// R79 P7: the tab's groups live in the nested "Add tab to group" menu (#ctx-menu-sub).
async function openGroupFlyout(page) {
  if (await page.locator('#ctx-tab-group-open').count() !== 1) throw new Error('tab context menu has no "Add tab to group" item');
  await page.locator('#ctx-tab-group-open').click();
  await page.waitForSelector('#ctx-menu-sub:not([hidden])', { timeout: 4000 });
}
async function setTabGroup(page, name) {
  await page.keyboard.press('Escape');
  await page.locator('#repeater-tabs .rtab.active').click({ button: 'right' });
  await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 5000 });
  await openGroupFlyout(page);
  await __dlg.plan(page, { accept: true, value: name });
  await page.locator('#ctx-menu-sub button[data-sub-act="set-group:__new__"]').click();
  await page.waitForTimeout(320);
  await page.waitForFunction(() => !!document.querySelector('#repeater-tabs .rtab.active .rtab-dot'), null, { timeout: 6000 });
}
async function activeTabGroup(page) {
  const t = await page.locator('#repeater-tabs .rtab.active').getAttribute('title');
  const m = /group ([^·]+)/.exec(String(t || ''));
  return m ? m[1].trim() : '';
}

(async () => {
  const originLog = [];
  const origin = http.createServer((req, res) => {
    originLog.push({ method: req.method, url: req.url, host: req.headers.host || '' });
    if (req.url.startsWith('/links')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<html><body><a href="http://127.0.0.1:${ORIGIN_PORT}/link-a">A</a> <a href="/link-b?x=1">B</a> <img src="http://127.0.0.1:${ORIGIN_PORT}/img.png"></body></html>`);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(`origin ${req.method} ${req.url}`);
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1500, height: 1000 }, permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await context.newPage();
  await __dlg.install(page);
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'r49-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(700);

    await nav(page, 'repeater');
    await page.waitForSelector('#rp-grid textarea.msg-textarea', { timeout: 10000 });
    await page.waitForTimeout(300);

    // ================= 1. Menu structure (Burp request context menu) =================
    await fillRaw(page, `GET /menu?q=1 HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\nX-Note: hello\n\n`);
    await openMenuOnReq(page);
    let acts = await menuActs(page);
    const am = Object.fromEntries(acts.map((a) => [a.act, a]));
    for (const need of ['send-repeater', 'send-intruder', 'send-comparer', 'send-organizer', 'send-decoder', 'toggle-method', 'get2post', 'post2get', 'json2xml', 'xml2json', 'paste-url', 'sel-url-encode', 'sel-html-encode', 'sel-b64-encode', 'sel-hex-encode', 'copy-url', 'copy-curl', 'copy-pretty', 'copy-links', 'csrf-poc', 'clickjack-poc', 'open-browser']) if (!am[need]) throw new Error('request menu missing ' + need);
    if (!/Change request method \(GET → POST\)/.test(am['toggle-method'].text)) throw new Error('toggle-method label wrong: ' + am['toggle-method'].text);
    if (am['sel-url-encode'].disabled !== true || am['sel-b64-decode'].disabled !== true) throw new Error('selection conversions should be disabled without a selection');
    const headings = await page.locator('#ctx-menu .ctx-heading').allInnerTexts();
    for (const h of ['Send to', 'Change request', 'Convert selection', 'Copy', 'Engagement tools']) if (!headings.map((x) => x.trim().toLowerCase()).includes(h.toLowerCase())) throw new Error('menu heading missing ' + h + ': ' + JSON.stringify(headings));
    await page.keyboard.press('Escape');
    step('menuStructure', { actions: acts.length, headings: headings.map((x) => x.trim()), newItems: ['Send to Repeater (new tab)', 'Send to Decoder', 'Change request method', 'Paste host / URL as request', 'Convert selection ×8', 'Copy prettified request', 'Copy links in response', 'Open response in browser'], selectionDisabledWithoutSelection: true });

    // ================= 2. Convert selection: URL / HTML / Base64 / Hex =================
    async function selectAndOpenMenu(text) {
      const ok = await page.evaluate((text) => {
        const ta = document.querySelector('#rp-grid textarea.msg-textarea');
        const i = ta.value.indexOf(text);
        if (i < 0) return false;
        ta.focus();
        ta.setSelectionRange(i, i + text.length);
        const r = ta.getBoundingClientRect();
        ta.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 20, clientY: r.top + 20 }));
        return true;
      }, text);
      if (!ok) throw new Error('selection target not found: ' + text);
      await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 5000 });
    }
    const selBody = 'hello world & <tag> "q"';
    await fillRaw(page, `POST /sel HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\nContent-Type: text/plain\n\n${selBody}`);
    // URL encode
    await selectAndOpenMenu(selBody);
    if (await page.locator('#ctx-menu button[data-act="sel-url-encode"]').isDisabled()) throw new Error('sel-url-encode should be enabled with a selection');
    await menuClick(page, 'sel-url-encode');
    await page.waitForFunction(() => (document.querySelector('#rp-grid textarea.msg-textarea')?.value || '').includes('hello%20world%20%26%20%3Ctag%3E%20%22q%22'), null, { timeout: 6000 });
    let v = await rawVal(page);
    // URL decode back
    const encBody = 'hello%20world%20%26%20%3Ctag%3E%20%22q%22';
    let okSel = await page.evaluate((text) => {
      const ta = document.querySelector('#rp-grid textarea.msg-textarea'); const i = ta.value.indexOf(text); if (i < 0) return false;
      ta.setSelectionRange(i, i + text.length); const r = ta.getBoundingClientRect();
      ta.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 20, clientY: r.top + 20 })); return true;
    }, encBody);
    if (!okSel) throw new Error('encoded selection not found');
    await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 5000 });
    await menuClick(page, 'sel-url-decode');
    await page.waitForFunction((want) => (document.querySelector('#rp-grid textarea.msg-textarea')?.value || '').includes(want), selBody, { timeout: 6000 });
    // HTML encode/decode
    await selectAndOpenMenu(selBody);
    await menuClick(page, 'sel-html-encode');
    await page.waitForFunction(() => (document.querySelector('#rp-grid textarea.msg-textarea')?.value || '').includes('hello world &amp; &lt;tag&gt; &quot;q&quot;'), null, { timeout: 6000 });
    // Base64 encode on the html-encoded body text
    const htmlBody = 'hello world &amp; &lt;tag&gt; &quot;q&quot;';
    await selectAndOpenMenu(htmlBody);
    await menuClick(page, 'sel-b64-encode');
    await page.waitForFunction(() => /\b[aGVsbG8gd29ybGQgJmFtcDs[A-Za-z0-9+/=]+/.test(document.querySelector('#rp-grid textarea.msg-textarea')?.value || ''), null, { timeout: 6000 });
    const b64Body = (await rawVal(page)).split('\n\n').slice(1).join('\n\n').trim();
    if (!/^[A-Za-z0-9+/=]+$/.test(b64Body) || Buffer.from(b64Body, 'base64').toString('utf8') !== htmlBody) throw new Error('Base64 selection encode wrong: ' + b64Body);
    await selectAndOpenMenu(b64Body);
    await menuClick(page, 'sel-b64-decode');
    await page.waitForFunction((want) => (document.querySelector('#rp-grid textarea.msg-textarea')?.value || '').includes(want), htmlBody, { timeout: 6000 });
    // Hex encode + decode on a short ASCII string
    await fillRaw(page, `GET /hex HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\n\nsecret`);
    await selectAndOpenMenu('secret');
    await menuClick(page, 'sel-hex-encode');
    await page.waitForFunction(() => (document.querySelector('#rp-grid textarea.msg-textarea')?.value || '').endsWith('736563726574'), null, { timeout: 6000 });
    await selectAndOpenMenu('736563726574');
    await menuClick(page, 'sel-hex-decode');
    await page.waitForFunction(() => (document.querySelector('#rp-grid textarea.msg-textarea')?.value || '').endsWith('secret'), null, { timeout: 6000 });
    const afterHex = await rawVal(page);
    // R79 P42 — a GET carrying a body now shows the Content-Length line (Update Content-Length on).
    if (afterHex !== `GET /hex HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\nContent-Length: 6\n\nsecret`) throw new Error('hex round-trip wrong: ' + JSON.stringify(afterHex));
    step('convertSelection', { url: 'hello world & <tag> "q" → hello%20world%20%26%20%3Ctag%3E%20%22q%22 → back', html: '& < > " → entities', base64: 'round-trip ok (' + b64Body.length + ' chars)', hex: 'secret → 736563726574 → secret' });

    // ================= 3. Change request method toggle =================
    await fillRaw(page, `POST /toggle HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\nContent-Type: application/x-www-form-urlencoded\n\nx=1&y=two`);
    await openMenuOnReq(page);
    const tl = await page.locator('#ctx-menu button[data-act="toggle-method"]').innerText();
    if (!/POST → GET/.test(tl)) throw new Error('toggle label should be POST → GET: ' + tl);
    await menuClick(page, 'toggle-method');
    await page.waitForFunction(() => (document.querySelector('#rp-grid textarea.msg-textarea')?.value || '').startsWith('GET /toggle?x=1&y=two'), null, { timeout: 6000 });
    let tv = await rawVal(page);
    if (!tv.includes('GET /toggle?x=1&y=two HTTP/1.1') || tv.split('\n\n')[1].trim() !== '') throw new Error('POST→GET toggle wrong: ' + JSON.stringify(tv.slice(0, 200)));
    await openMenuOnReq(page);
    const tl2 = await page.locator('#ctx-menu button[data-act="toggle-method"]').innerText();
    if (!/GET → POST/.test(tl2)) throw new Error('toggle label should be GET → POST: ' + tl2);
    await menuClick(page, 'toggle-method');
    await page.waitForFunction(() => (document.querySelector('#rp-grid textarea.msg-textarea')?.value || '').startsWith('POST /toggle HTTP/1.1'), null, { timeout: 6000 });
    tv = await rawVal(page);
    if (!tv.endsWith('x=1&y=two')) throw new Error('GET→POST toggle did not restore the form body: ' + JSON.stringify(tv.slice(0, 220)));
    step('changeRequestMethod', { postToGet: 'GET /toggle?x=1&y=two (body removed, Content-Length/Type dropped)', getToPost: 'POST /toggle + form body x=1&y=two' });

    // ================= 4. Paste host / URL as request =================
    await page.evaluate(() => navigator.clipboard.writeText('https://example.test:8443/pasted/path?x=1&y=2'));
    await openMenuOnReq(page);
    await menuClick(page, 'paste-url');
    await page.waitForFunction(() => (document.querySelector('#rp-grid textarea.msg-textarea')?.value || '').startsWith('GET /pasted/path?x=1&y=2 HTTP/1.1'), null, { timeout: 6000 });
    await page.waitForTimeout(350);
    let pv = await rawVal(page);
    if (!pv.includes('Host: example.test:8443') || (await page.locator('#rp-host').inputValue()) !== 'example.test' || (await page.locator('#rp-scheme').inputValue()) !== 'https' || (await page.locator('#rp-port').inputValue()) !== '8443') throw new Error('paste URL did not populate target: ' + JSON.stringify(pv.slice(0, 160)) + ' host=' + await page.locator('#rp-host').inputValue() + ' scheme=' + await page.locator('#rp-scheme').inputValue());
    // reset scheme to http before the raw-request paste (the URL paste just switched the tab to https)
    await page.locator('#rp-scheme').selectOption('http');
    await page.waitForTimeout(350);
    // raw request from clipboard
    await page.evaluate((port) => navigator.clipboard.writeText(`DELETE /from-clip HTTP/1.1\nHost: 127.0.0.1:${port}\nX-A: b\n\n`), ORIGIN_PORT);
    await openMenuOnReq(page);
    await menuClick(page, 'paste-url');
    await page.waitForFunction(() => (document.querySelector('#rp-grid textarea.msg-textarea')?.value || '').startsWith('DELETE /from-clip HTTP/1.1'), null, { timeout: 6000 });
    pv = await rawVal(page);
    if (!pv.includes('X-A: b')) throw new Error('paste raw request from clipboard failed');
    step('pasteHostUrl', { url: 'https://example.test:8443/pasted/path?x=1&y=2 → GET /pasted/path?x=1&y=2 + Host: example.test:8443 (target https:8443)', rawRequest: 'DELETE /from-clip + Host + X-A preserved' });

    // ================= 5. Copy prettified request =================
    await fillRaw(page, `POST /pretty HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\nContent-Type: application/json\n\n{"a":1,\n  "b":[1,2]}`);
    const prettyVal = await rawVal(page);
    await openMenuOnReq(page);
    await menuClick(page, 'copy-pretty');
    await page.waitForFunction(() => /Copied prettified request/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 5000 });
    const clipPretty = await page.evaluate(() => navigator.clipboard.readText());
    if (clipPretty.replace(/\r\n/g, '\n') !== prettyVal) throw new Error('copy prettified did not copy the current request text: clip=' + JSON.stringify(clipPretty.slice(0, 200)) + ' ta=' + JSON.stringify(prettyVal.slice(0, 200)));
    if (!clipPretty.startsWith('POST /pretty HTTP/1.1') || !clipPretty.includes('Host: 127.0.0.1:' + ORIGIN_PORT)) throw new Error('copy prettified missing request line/Host');
    step('copyPrettified', { bytes: clipPretty.length, startsWith: clipPretty.split('\n')[0], hasHost: true });

    // ================= 6. Copy links in response (real send to local origin) =================
    await fillRaw(page, `GET /links HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\n\n`);
    await page.locator('#rp-send').click();
    await page.waitForFunction(() => /200/.test(document.querySelector('#rp-status')?.textContent || '') && !/Sending/.test(document.querySelector('#rp-status')?.textContent || ''), null, { timeout: 12000 });
    await page.waitForTimeout(400);
    await openMenuOnReq(page);
    await menuClick(page, 'copy-links');
    await page.waitForFunction(() => /Copied \d+ link/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 5000 });
    const clipLinks = (await page.evaluate(() => navigator.clipboard.readText())) || '';
    for (const want of [`http://127.0.0.1:${ORIGIN_PORT}/link-a`, `/link-b?x=1`, `http://127.0.0.1:${ORIGIN_PORT}/img.png`]) if (!clipLinks.includes(want)) throw new Error('copy links missing ' + want + ': ' + clipLinks);
    step('copyLinksInResponse', { links: clipLinks.split('\n') });

    // ================= 7. Send to Decoder (selection) =================
    await fillRaw(page, `GET /dec HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\nX-Token: decme-token\n\n`);
    await selectAndOpenMenu('decme-token');
    await menuClick(page, 'send-decoder');
    await page.waitForFunction(() => document.querySelector('#nav-tabs .nav-tab.active')?.dataset.tab === 'decoder', null, { timeout: 7000 });
    await page.waitForSelector('#dec-input', { timeout: 8000 });
    await page.waitForFunction(() => (document.querySelector('#dec-input')?.value || '') === 'decme-token', null, { timeout: 6000 });
    step('sendToDecoder', { activeTab: 'decoder', decoderInput: await page.locator('#dec-input').inputValue() });

    // ================= 8. Send to Repeater (new tab) from editable menu =================
    await nav(page, 'repeater');
    await page.waitForSelector('#rp-grid textarea.msg-textarea', { timeout: 8000 });
    await page.waitForTimeout(300);
    const tabsBefore = await page.locator('#repeater-tabs .rtab').count();
    await fillRaw(page, `GET /dup-via-menu?k=v HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\nX-Dup: yes\n\n`);
    await openMenuOnReq(page);
    await menuClick(page, 'send-repeater');
    await page.waitForFunction((n) => document.querySelectorAll('#repeater-tabs .rtab').length === n + 1, tabsBefore, { timeout: 7000 });
    await page.waitForTimeout(400);
    const dupVal = await rawVal(page);
    if (!dupVal.includes('GET /dup-via-menu?k=v HTTP/1.1') || !dupVal.includes('X-Dup: yes')) throw new Error('Send to Repeater new tab has wrong request: ' + JSON.stringify(dupVal.slice(0, 160)));
    step('sendToRepeaterNewTab', { tabsBefore, tabsAfter: tabsBefore + 1, requestCopied: true });

    // ================= 9. Tab group menu (Burp: Edit group / ungroup tabs / Close all tabs in group) =================
    await setTabGroup(page, 'r49grp');
    if ((await activeTabGroup(page)) !== 'r49grp') throw new Error('tab group not set from the context menu: ' + await activeTabGroup(page));
    await page.keyboard.press('Escape');
    await page.locator('#repeater-tabs .rtab.active').click({ button: 'right' });
    await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 5000 });
    await openGroupFlyout(page);
    for (const need of ['edit-group', 'ungroup', 'close-group']) if (!(await page.locator(`#ctx-menu-sub button[data-sub-act="${need}"]`).count())) throw new Error('tab group menu missing ' + need);
    await page.locator('#ctx-menu-sub button[data-sub-act="ungroup"]').click();
    await page.waitForTimeout(320);
    await page.waitForTimeout(500);
    if ((await activeTabGroup(page)) !== '') throw new Error('Remove from group did not clear the group');
    // group again (two tabs in group r49del) and close all tabs in group
    await setTabGroup(page, 'r49del');
    await page.locator('#rtab-add').click();
    await page.waitForTimeout(500);
    await setTabGroup(page, 'r49del');
    const countBeforeClose = await page.locator('#repeater-tabs .rtab').count();
    await page.locator('#repeater-tabs .rtab.active').click({ button: 'right' });
    await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 5000 });
    await openGroupFlyout(page);
    if (!(await page.locator('#ctx-menu-sub button[data-sub-act="close-group"]').count())) throw new Error('close-group missing for a grouped tab');
    await page.locator('#ctx-menu-sub button[data-sub-act="close-group"]').click();
    await page.waitForTimeout(320);
    await page.waitForFunction((n) => document.querySelectorAll('#repeater-tabs .rtab').length <= n - 2, countBeforeClose, { timeout: 7000 });
    const countAfterClose = await page.locator('#repeater-tabs .rtab').count();
    if (countAfterClose > countBeforeClose - 2) throw new Error('close-group did not close the grouped tabs: before=' + countBeforeClose + ' after=' + countAfterClose);
    step('tabGroupMenu', { groupMenuItems: ['Rename group…', 'Remove from group', 'Close all tabs in group'], ungroupCleared: true, closeGroup: { before: countBeforeClose, after: countAfterClose } });

    // ================= 10. Settings: Project → Scope / Logging pages =================
    await nav(page, 'settings');
    await page.waitForSelector('#set-theme', { timeout: 8000 });
    const projectGroup = await page.evaluate(() => {
      const groups = [...document.querySelectorAll('.settings-side .settings-group')];
      const g = groups.find((x) => /PROJECT/i.test(x.textContent));
      const out = [];
      let el = g && g.nextElementSibling;
      while (el && !el.classList.contains('settings-group')) { if (el.classList.contains('snav')) out.push(el.textContent.trim()); el = el.nextElementSibling; }
      return out;
    });
    // R79 P51 — Project → Collaborator joined the Project group (Burp's Project → Collaborator page).
    if (JSON.stringify(projectGroup) !== JSON.stringify(['Scope', 'Logging', 'Certificate authority', 'Project', 'Collaborator', 'Automatic backup', 'Save / load settings'])) throw new Error('Project nav wrong: ' + JSON.stringify(projectGroup));
    await page.locator('.settings-side [data-settings-page="project-scope"]').click();
    await page.waitForSelector('#set-scope-include', { timeout: 6000 });
    if (!(await page.locator('.settings-crumb').innerText()).includes('Project › Scope')) throw new Error('Scope crumb wrong');
    await page.locator('#set-scope-include').fill('https://*.scope.test/*');
    await __autosave.saved(page);
    await page.locator('.settings-side [data-settings-page="project-logging"]').click();
    await page.waitForSelector('#set-logging', { timeout: 6000 });
    if (!(await page.locator('.settings-crumb').innerText()).includes('Project › Logging')) throw new Error('Logging crumb wrong');
    await page.locator('.settings-side [data-settings-page="proxy"]').click();
    await page.waitForSelector('#set-proxy-host', { timeout: 6000 });
    if (await page.locator('#set-scope-include').count()) throw new Error('Scope fields should have moved out of Tools → Proxy');
    if (await page.locator('#set-logging').count()) throw new Error('Logging field should have moved out of Tools → Proxy');
    // reload: persisted scope + pages still present
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 10000 });
    await page.waitForTimeout(800);
    await nav(page, 'settings');
    await page.waitForSelector('#set-theme', { timeout: 8000 });
    await page.locator('.settings-side [data-settings-page="project-scope"]').click();
    await page.waitForSelector('#set-scope-include', { timeout: 6000 });
    if ((await page.locator('#set-scope-include').inputValue()) !== 'https://*.scope.test/*') throw new Error('Scope include not persisted: ' + await page.locator('#set-scope-include').inputValue());
    await page.locator('.settings-side [data-settings-page="project-logging"]').click();
    await page.waitForSelector('#set-logging', { timeout: 6000 });
    if (!(await page.locator('#set-logging').isChecked())) throw new Error('Logging default should be checked after reload');
    await page.screenshot({ path: path.join(SHOT_DIR, 'r49-settings-project-logging.png') });
    await page.locator('.settings-side [data-settings-page="project-scope"]').click();
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(SHOT_DIR, 'r49-settings-project-scope.png') });
    step('settingsProjectPages', { projectGroup, scopeSaved: 'https://*.scope.test/*', loggingPage: true, proxyFieldsMoved: ['scope', 'logging'], persistedAfterReload: true });

    // Screenshot of the expanded Burp-like request menu (selection enabled)
    await nav(page, 'repeater');
    await page.waitForSelector('#rp-grid textarea.msg-textarea', { timeout: 8000 });
    await fillRaw(page, `POST /api/orders?draft=1 HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\nContent-Type: application/json\nX-Trace: r49\n\n{"order":{"id":42},"paid":true}`);
    await page.locator('#rp-grid textarea.msg-textarea').first().click({ button: 'right' });
    await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 5000 });
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(SHOT_DIR, 'r49-request-context-menu.png') });
    await page.keyboard.press('Escape');

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R49 SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r49-failure.png') }); } catch (_) {}
  } finally {
    await context.close(); await browser.close(); origin.close();
  }
  fs.writeFileSync(path.join(SHOT_DIR, 'r49-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
