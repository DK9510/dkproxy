// R79 P52 smoke — the four message-editor toolbar buttons (Burp's per-pane controls at the right
// end of the Pretty/Raw/Hex row), in the Proxy tab's request/response panes AND Repeater:
//   1. hide / unhide common HTTP headers (Accept-Encoding, Accept-Language, Sec-Fetch-*, User-Agent …)
//   2. line wrapping on / off (same setting as Settings → User interface → Message editor)
//   3. show / hide non-printable characters (CR, LF, control characters as ␍ ␊ ␀-␟)
//   4. editor options — opens the same menu a right-click in the message opens
// Hiding / non-printables are display-only: a Repeater send with both ON must reach the origin
// with every header intact (the origin records what it received).
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __autosave = require('./lib/settings-autosave.cjs');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.ORIGIN_PORT || 19897);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(250); }
function sendViaProxy(proxy, target, headers) {
  return new Promise((resolve, reject) => {
    const u = new URL(target);
    const req = http.request({ host: proxy.host, port: proxy.port, method: 'GET', path: target, headers: { Host: u.host, Connection: 'close', ...headers }, timeout: 12000 }, (res) => {
      let b = ''; res.on('data', (d) => b += d); res.on('end', () => resolve({ status: res.statusCode, body: b }));
    });
    req.on('error', reject); req.setTimeout(12000, () => req.destroy(new Error('timeout'))); req.end();
  });
}
const BROWSER_HEADERS = {
  'Accept-Encoding': 'gzip, deflate, br',
  'Accept-Language': 'en-GB,en-US;q=0.9,en;q=0.8',
  'Sec-Fetch-Site': 'none',
  'Sec-Fetch-Mode': 'navigate',
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) toolbar-smoke',
  'X-Keep': 'visible-header',
};
(async () => {
  const received = [];
  const origin = http.createServer((req, res) => {
    received.push({ url: req.url, headers: req.headers, raw: req.rawHeaders.slice() });
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('toolbar-origin ok ' + req.url);
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  const page = await context.newPage();
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'editor-tb-' + Date.now();
  const taOf = (scope, i) => scope.locator('.msg-pane').nth(i).locator('textarea.msg-textarea');
  const optOf = (scope, i, opt) => scope.locator('.msg-pane').nth(i).locator(`.msg-opt[data-msgopt="${opt}"]`);
  const menuItems = () => page.evaluate(() => Array.from(document.querySelectorAll('#ctx-menu button[data-act]')).map((b) => b.dataset.act));
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(600);
    const proxyText = (await page.locator('#proxy-addr-text').innerText()).trim();
    const [ph, pp] = proxyText.split(':');
    const proxy = { host: ph || '127.0.0.1', port: Number(pp || 8080) };
    const first = await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/p52-history`, BROWSER_HEADERS);
    if (first.status !== 200) throw new Error('proxied request failed: ' + JSON.stringify(first));
    await page.waitForTimeout(700);

    // ================= 1. Proxy → HTTP history: both panes carry the 4 buttons =================
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 12000 });
    await page.locator('#history-table tbody tr').first().click();
    await page.waitForSelector('#hd-grid .msg-pane', { timeout: 8000 });
    await page.waitForTimeout(400);
    const hd = page.locator('#hd-grid');
    if ((await hd.locator('.msg-pane').count()) < 2) throw new Error('history request/response panes missing');
    const tb = await page.evaluate(() => Array.from(document.querySelectorAll('#hd-grid .msg-pane')).map((p) => ({
      opts: Array.from(p.querySelectorAll('.msg-opt')).map((b) => b.dataset.msgopt),
      pressed: Object.fromEntries(Array.from(p.querySelectorAll('.msg-opt')).map((b) => [b.dataset.msgopt, b.getAttribute('aria-pressed')])),
      titles: Object.fromEntries(Array.from(p.querySelectorAll('.msg-opt')).map((b) => [b.dataset.msgopt, (b.title || '').slice(0, 40)])),
    })));
    if (tb.length !== 2) throw new Error('expected 2 panes, got ' + tb.length);
    for (const p of tb) {
      if (JSON.stringify(p.opts) !== JSON.stringify(['hideHeaders', 'wrap', 'nonPrint', 'menu'])) throw new Error('toolbar buttons wrong: ' + JSON.stringify(p.opts));
      if (p.pressed.hideHeaders !== 'false' || p.pressed.nonPrint !== 'false') throw new Error('hide/non-printable must start off: ' + JSON.stringify(p.pressed));
      if (p.pressed.wrap !== 'true') throw new Error('wrap must start on (settings default): ' + JSON.stringify(p.pressed));
      for (const k of ['hideHeaders', 'wrap', 'nonPrint', 'menu']) if (!p.titles[k]) throw new Error('missing tooltip for ' + k);
    }
    step('toolbarButtons', { history: tb });

    // ================= 2. Hide / unhide common headers (history request pane) =================
    const origReq = await taOf(hd, 0).inputValue();
    for (const n of ['Accept-Encoding: gzip, deflate, br', 'Accept-Language: en-GB', 'Sec-Fetch-Site: none', 'Sec-Fetch-Mode: navigate', 'User-Agent: Mozilla/5.0']) {
      if (!origReq.includes(n)) throw new Error('precondition: request text missing ' + n + '\n' + origReq);
    }
    await optOf(hd, 0, 'hideHeaders').click();
    await page.waitForTimeout(250);
    const hidden = await taOf(hd, 0).inputValue();
    for (const n of ['accept-encoding:', 'accept-language:', 'sec-fetch-site:', 'sec-fetch-mode:', 'user-agent:']) {
      if (hidden.toLowerCase().includes(n)) throw new Error('common header still visible: ' + n + '\n' + hidden);
    }
    for (const n of ['Host: 127.0.0.1', 'X-Keep: visible-header']) {
      if (!hidden.includes(n)) throw new Error('non-common header was hidden: ' + n + '\n' + hidden);
    }
    if (!hidden.startsWith('GET /p52-history HTTP/1.1')) throw new Error('start line lost while hiding headers: ' + hidden.slice(0, 60));
    if ((await optOf(hd, 0, 'hideHeaders').getAttribute('aria-pressed')) !== 'true') throw new Error('hide button not pressed');
    const hhTitle = await optOf(hd, 0, 'hideHeaders').getAttribute('title');
    if (!/5 hidden/.test(hhTitle)) throw new Error('hidden count missing from tooltip: ' + hhTitle);
    // the response pane has its own toolbar state — untouched by the request pane toggle
    const respStill = await taOf(hd, 1).inputValue();
    if (!/Content-Type: text\/plain/i.test(respStill)) throw new Error('response pane header vanished: ' + respStill.slice(0, 120));
    if ((await optOf(hd, 1, 'hideHeaders').getAttribute('aria-pressed')) !== 'false') throw new Error('response pane toggle should stay off');
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79p52-history-hide-headers.png') });
    await optOf(hd, 0, 'hideHeaders').click();
    await page.waitForTimeout(250);
    const unhidden = await taOf(hd, 0).inputValue();
    if (unhidden !== origReq) throw new Error('unhide did not restore the message exactly\n--- before\n' + origReq + '\n--- after\n' + unhidden);
    if ((await optOf(hd, 0, 'hideHeaders').getAttribute('aria-pressed')) !== 'false') throw new Error('hide button still pressed after unhide');
    step('hideCommonHeaders', {
      before: { lines: origReq.split('\n').length, hasAcceptEncoding: origReq.includes('Accept-Encoding:') },
      hidden: { lines: hidden.split('\n').length, text: hidden.split('\n').slice(0, 4) },
      restoredExactly: unhidden === origReq,
      tooltip: hhTitle.slice(0, 120),
    });

    // ================= 3. Line wrapping toggle =================
    const wrapBefore = await taOf(hd, 0).evaluate((ta) => getComputedStyle(ta).whiteSpace);
    if (wrapBefore !== 'pre-wrap') throw new Error('default pretty wrapping should be pre-wrap: ' + wrapBefore);
    await optOf(hd, 0, 'wrap').click();
    await page.waitForFunction(() => document.body.classList.contains('editor-wrap-off'), null, { timeout: 6000 });
    await page.waitForTimeout(200);
    const wrapOff = await page.evaluate(() => ({
      whiteSpace: getComputedStyle(document.querySelector('#hd-grid .msg-pane textarea.msg-textarea')).whiteSpace,
      bodyOff: document.body.classList.contains('editor-wrap-off'),
      pressed: document.querySelector('#hd-grid .msg-pane .msg-opt[data-msgopt="wrap"]').getAttribute('aria-pressed'),
    }));
    if (wrapOff.whiteSpace !== 'pre' || !wrapOff.bodyOff || wrapOff.pressed !== 'false') throw new Error('wrap off not applied: ' + JSON.stringify(wrapOff));
    // the same state as Settings → User interface → Message editor → Wrap text in message editors
    await nav(page, 'settings');
    await page.waitForSelector('.settings-side [data-settings-page="message-editor"]', { timeout: 8000 });
    await page.locator('.settings-side [data-settings-page="message-editor"]').click();
    await page.waitForSelector('#set-editor-wrap', { timeout: 6000 });
    if (await page.locator('#set-editor-wrap').isChecked()) throw new Error('settings wrap checkbox should be unchecked after the toolbar toggle');
    await page.locator('#set-editor-wrap').check();
    await __autosave.saved(page);
    await page.waitForTimeout(250);
    if (await page.evaluate(() => document.body.classList.contains('editor-wrap-off'))) throw new Error('checking the settings box did not restore wrapping');
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 10000 });
    await page.locator('#history-table tbody tr').first().click();
    await page.waitForSelector('#hd-grid .msg-pane textarea.msg-textarea', { timeout: 8000 });
    await page.waitForTimeout(300);
    const wrapBack = await taOf(hd, 0).evaluate((ta) => getComputedStyle(ta).whiteSpace);
    const wrapPressed = await optOf(hd, 0, 'wrap').getAttribute('aria-pressed');
    if (wrapBack !== 'pre-wrap' || wrapPressed !== 'true') throw new Error('wrap not restored: ' + JSON.stringify({ wrapBack, wrapPressed }));
    step('wrapToggle', { before: wrapBefore, off: wrapOff, settingsCheckboxAfterToolbar: false, restored: { whiteSpace: wrapBack, pressed: wrapPressed } });

    // ================= 4. Non-printable characters (Repeater request editor) =================
    await nav(page, 'repeater');
    await page.waitForSelector('#rp-grid textarea.msg-textarea', { timeout: 10000 });
    const rp = page.locator('#rp-grid');
    const rawReq = [
      'GET /p52-repeater HTTP/1.1',
      `Host: 127.0.0.1:${ORIGIN_PORT}`,
      'Accept-Encoding: gzip, deflate, br',
      'Accept-Language: en-GB,en-US;q=0.9,en;q=0.8',
      'Sec-Fetch-Site: none',
      'Sec-Fetch-Mode: navigate',
      'User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) toolbar-smoke',
      'X-Keep: visible-header',
      'Connection: close',
      '',
      '',
    ].join('\n');
    await page.locator('#rp-host').fill('127.0.0.1');
    await page.locator('#rp-port').fill(String(ORIGIN_PORT));
    await taOf(rp, 0).fill(rawReq);
    await page.waitForTimeout(250);
    const beforeNp = await taOf(rp, 0).inputValue();
    await optOf(rp, 0, 'nonPrint').click();
    await page.waitForTimeout(250);
    const shownNp = await taOf(rp, 0).inputValue();
    if (shownNp.includes('\n')) throw new Error('non-printable view must not contain raw line feeds');
    // the editor text is LF-delimited (a textarea normalises CRLF), so the glyph that shows up is ␊
    if (!shownNp.includes('\u240a')) throw new Error('non-printable glyph missing ␊ in ' + shownNp.slice(0, 80));
    if (shownNp.includes('\u240d')) throw new Error('no CR should be present in an LF-only message: ' + shownNp.slice(0, 80));
    if (!shownNp.startsWith('GET /p52-repeater HTTP/1.1\u240a')) throw new Error('start line not terminated by ␊: ' + shownNp.slice(0, 80));
    if ((await optOf(rp, 0, 'nonPrint').getAttribute('aria-pressed')) !== 'true') throw new Error('non-printable button not pressed');
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79p52-repeater-nonprint.png') });
    await optOf(rp, 0, 'nonPrint').click();
    await page.waitForTimeout(250);
    const backNp = await taOf(rp, 0).inputValue();
    if (backNp !== beforeNp) throw new Error('turning non-printables off did not restore the message\n--- before\n' + beforeNp + '\n--- after\n' + backNp);
    step('nonPrintable', { glyphs: shownNp.length, linesWhileOn: shownNp.split('\n').length, linesWhileOff: backNp.split('\n').length, restoredExactly: backNp === beforeNp, sample: shownNp.slice(0, 90) });

    // ================= 5. Display-only: send with both toggles ON, origin must get every header ====
    await optOf(rp, 0, 'hideHeaders').click();
    await page.waitForTimeout(150);
    await optOf(rp, 0, 'nonPrint').click();
    await page.waitForTimeout(200);
    const bothOn = await taOf(rp, 0).inputValue();
    if (bothOn.includes('Accept-Encoding') || bothOn.includes('\n')) throw new Error('both toggles should reshape the display text: ' + bothOn.slice(0, 120));
    received.length = 0;
    await page.locator('#rp-send').click();
    await page.waitForFunction(() => {
      const t = document.querySelectorAll('#rp-grid textarea.msg-textarea');
      return t.length > 1 && /toolbar-origin ok \/p52-repeater/.test(t[1].value || '');
    }, null, { timeout: 15000 });
    if (!received.length) throw new Error('origin received nothing');
    const got = received[received.length - 1].headers;
    const want = {
      'accept-encoding': 'gzip, deflate, br',
      'accept-language': 'en-GB,en-US;q=0.9,en;q=0.8',
      'sec-fetch-site': 'none',
      'sec-fetch-mode': 'navigate',
      'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) toolbar-smoke',
      'x-keep': 'visible-header',
    };
    for (const [k, v] of Object.entries(want)) if (got[k] !== v) throw new Error(`hidden header did not reach the origin: ${k} = ${JSON.stringify(got[k])} (want ${JSON.stringify(v)})`);
    if (got.host !== `127.0.0.1:${ORIGIN_PORT}`) throw new Error('Host header wrong at the origin: ' + got.host);
    await page.waitForTimeout(200);
    // toggles back off — the message text comes back whole
    await optOf(rp, 0, 'hideHeaders').click();
    await page.waitForTimeout(150);
    await optOf(rp, 0, 'nonPrint').click();
    await page.waitForTimeout(250);
    const afterSend = await taOf(rp, 0).inputValue();
    if (afterSend !== beforeNp) throw new Error('message text changed by the displayed-only round trip\n--- before\n' + beforeNp + '\n--- after\n' + afterSend);
    step('displayOnlySend', { originHeaders: Object.keys(got).sort(), kept: Object.keys(want), bothOnExcerpt: bothOn.slice(0, 70), textRestored: afterSend === beforeNp });

    // ================= 6. Context-menu button == right-click =================
    const menuBtn = optOf(rp, 0, 'menu');
    const geo = await page.evaluate(() => {
      const b = document.querySelector('#rp-grid .msg-pane .msg-opt[data-msgopt="menu"]').getBoundingClientRect();
      return { left: b.left, bottom: b.bottom, right: b.right };
    });
    await menuBtn.click();
    await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 6000 });
    const btnItems = await menuItems();
    const menuGeo = await page.evaluate(() => { const r = document.querySelector('#ctx-menu').getBoundingClientRect(); return { top: r.top, left: r.left }; });
    if (!btnItems.includes('send-repeater') || !btnItems.includes('copy-curl')) throw new Error('editor-options menu looks wrong: ' + JSON.stringify(btnItems));
    if (Math.abs(menuGeo.left - geo.left) > 6 && menuGeo.left < geo.left - 6) throw new Error('menu not placed at the button: ' + JSON.stringify({ geo, menuGeo }));
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
    if (await page.locator('#ctx-menu:not([hidden])').count()) throw new Error('Escape did not close the editor-options menu');
    await taOf(rp, 0).click({ button: 'right' });
    await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 6000 });
    const rightItems = await menuItems();
    if (JSON.stringify(btnItems) !== JSON.stringify(rightItems)) throw new Error('button menu differs from right-click menu\nbutton: ' + JSON.stringify(btnItems) + '\nright:  ' + JSON.stringify(rightItems));
    await page.keyboard.press('Escape');
    // history response pane: the button opens the flow's request menu too
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 10000 });
    await page.locator('#history-table tbody tr').first().click();
    await page.waitForSelector('#hd-grid .msg-pane textarea.msg-textarea', { timeout: 8000 });
    await page.waitForTimeout(300);
    await optOf(hd, 1, 'menu').click();
    await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 6000 });
    const respItems = await menuItems();
    if (!respItems.includes('send-repeater') || !respItems.includes('copy-url')) throw new Error('response-pane menu wrong: ' + JSON.stringify(respItems));
    await page.keyboard.press('Escape');
    step('contextMenuButton', { repeaterItems: btnItems.length, sameAsRightClick: JSON.stringify(btnItems) === JSON.stringify(rightItems), sample: btnItems.slice(0, 6), menuAt: menuGeo, buttonAt: ganchor(geo), responsePaneItems: respItems.length });

    // ================= 7. Sticky prefs: hide stays on for a fresh editor after reload ============
    await optOf(hd, 0, 'hideHeaders').click();
    await page.waitForTimeout(200);
    const stored = await page.evaluate(() => localStorage.getItem('dkproxy.msgview.v1'));
    if (!/"hideHeaders":true/.test(stored || '')) throw new Error('prefs not persisted: ' + stored);
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(800);
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 10000 });
    await page.locator('#history-table tbody tr').first().click();
    await page.waitForSelector('#hd-grid .msg-pane textarea.msg-textarea', { timeout: 8000 });
    await page.waitForTimeout(300);
    const afterReload = await page.evaluate(() => {
      const p = document.querySelectorAll('#hd-grid .msg-pane')[0];
      return { pressed: p.querySelector('.msg-opt[data-msgopt="hideHeaders"]').getAttribute('aria-pressed'), text: p.querySelector('textarea.msg-textarea').value };
    });
    if (afterReload.pressed !== 'true' || afterReload.text.includes('Accept-Encoding')) throw new Error('hide-headers pref not restored after reload: ' + JSON.stringify(afterReload).slice(0, 200));
    await optOf(hd, 0, 'hideHeaders').click();
    await page.waitForTimeout(200);
    step('prefsSticky', { stored, afterReload: { pressed: afterReload.pressed, headersHidden: !afterReload.text.includes('Accept-Encoding') } });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R79 P52 SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r79p52-failure.png') }); } catch (_) {}
  } finally { await context.close(); await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'r79p52-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
function ganchor(g) { return { left: Math.round(g.left), bottom: Math.round(g.bottom) }; }
