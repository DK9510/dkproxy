// Message editor polish smoke: raw-view line numbers + scroll sync, find bar (find/next/prev/
// case/Enter/Esc), Ctrl+F from textarea, find from Hex switches to Raw, editable Repeater raw
// line numbers update while typing.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.ORIGIN_PORT || 19314);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(200); }
function sendViaProxy(proxy, target) {
  return new Promise((resolve, reject) => {
    const u = new URL(target);
    const req = http.request({ host: proxy.host, port: proxy.port, method: 'GET', path: target, headers: { Host: u.host, Connection: 'close' }, timeout: 12000 }, (res) => {
      let b = ''; res.on('data', (d) => b += d); res.on('end', () => resolve({ status: res.statusCode, body: b }));
    });
    req.on('error', reject); req.setTimeout(12000, () => req.destroy(new Error('timeout'))); req.end();
  });
}
const BODY_LINES = [
  'line 01: alpha', 'line 02: needle one', 'line 03: filler', 'line 04: Needle Two', 'line 05: beta',
  'line 06: needle three', 'line 07: filler filler', 'line 08: NEEDLE FOUR', 'line 09: gamma', 'line 10: needle five',
  'line 11: filler', 'line 12: filler filler', 'line 13: omega', 'line 14: filler', 'line 15: end of report',
];
(async () => {
  for (let i = 16; i <= 48; i++) BODY_LINES.push('line ' + String(i).padStart(2, '0') + ': filler');
  const origin = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Needle': 'header-needle' });
    res.end(BODY_LINES.join('\n'));
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'editor-' + Date.now();
  const rp = () => page.locator('#hd-grid .msg-pane').nth(1);
  const rq = () => page.locator('#hd-grid .msg-pane').nth(0);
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
    await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/find?q=needle`);
    await page.waitForTimeout(600);
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 12000 });
    await page.locator('#history-table tbody tr').first().click();
    await page.waitForSelector('#hd-grid .msg-pane', { timeout: 8000 });
    await page.waitForTimeout(300);
    if ((await page.locator('#hd-grid .msg-pane').count()) < 2) throw new Error('message panes missing');

    // R79 H6/R4: Burp's editor tabs — request Pretty/Raw/Hex, response adds Render.
    const tabSets = await page.evaluate(() => Array.from(document.querySelectorAll('#hd-grid .msg-pane')).map((p) => Array.from(p.querySelectorAll('.editor-tab')).map((b) => b.dataset.view)));
    if (tabSets[0].includes('render')) throw new Error('request editor must not offer a Render tab: ' + JSON.stringify(tabSets[0]));
    if (!tabSets[1].includes('render')) throw new Error('response editor must offer a Render tab: ' + JSON.stringify(tabSets[1]));
    for (const want of ['pretty', 'raw', 'hex']) {
      if (!tabSets[0].includes(want)) throw new Error('request editor missing ' + want + ': ' + JSON.stringify(tabSets[0]));
      if (!tabSets[1].includes(want)) throw new Error('response editor missing ' + want + ': ' + JSON.stringify(tabSets[1]));
    }
    step('editorTabsBurp', { request: tabSets[0], response: tabSets[1] });

    // ---- raw view line numbers + scroll sync ----
    await rp().locator('.editor-tab[data-view="raw"]').click();
    await rp().locator('.msg-textarea-wrap').waitFor({ timeout: 6000 });
    const rawInfo = await page.evaluate(() => {
      const panes = document.querySelectorAll('#hd-grid .msg-pane');
      const p = panes[1];
      const gut = p.querySelector('.msg-lineno');
      const ta = p.querySelector('textarea.msg-textarea');
      return { gutter: gut ? gut.textContent : '', lines: ta ? ta.value.split('\n').length : 0, wrap: !!p.querySelector('.msg-textarea-wrap') };
    });
    const gLines = rawInfo.gutter.split('\n');
    if (!rawInfo.wrap) throw new Error('raw view wrapper missing');
    if (rawInfo.lines < 30) throw new Error('expected multi-line raw response, got ' + rawInfo.lines);
    if (gLines.length !== rawInfo.lines || gLines[0] !== '1' || gLines[gLines.length - 1] !== String(rawInfo.lines)) throw new Error(`gutter line numbers wrong: ${gLines.length} vs ${rawInfo.lines}, first=${gLines[0]}, last=${gLines[gLines.length - 1]}`);
    const scroll = await page.evaluate(() => {
      const p = document.querySelectorAll('#hd-grid .msg-pane')[1];
      const ta = p.querySelector('textarea.msg-textarea'); const gut = p.querySelector('.msg-lineno');
      ta.scrollTop = 72; ta.dispatchEvent(new Event('scroll'));
      return { ta: ta.scrollTop, gut: gut.scrollTop };
    });
    if (scroll.ta <= 0 || Math.abs(scroll.ta - scroll.gut) > 2) throw new Error('line-number scroll sync failed: ' + JSON.stringify(scroll));
    step('rawLineNumbers', { lines: rawInfo.lines, gutterFirst: gLines[0], gutterLast: gLines[gLines.length - 1], scrollSync: scroll });

    // Pretty view intentionally has no gutter (wrapped lines would misalign).
    await rp().locator('.editor-tab[data-view="pretty"]').click();
    await page.waitForTimeout(200);
    if (await rp().locator('.msg-lineno').count()) throw new Error('pretty view should not show line-number gutter');
    await rp().locator('.editor-tab[data-view="raw"]').click();
    await rp().locator('.msg-lineno').waitFor({ timeout: 6000 });

// ---- find via button: 1/7 -> next 2/7 -> prev 1/7 -> case 1/4 -> Enter 2/4 ----
    await rp().locator('.find-btn').click();
    await rp().locator('.msg-find').waitFor({ timeout: 6000 });
    if (!(await rp().locator('.find-input').evaluate((el) => el === document.activeElement))) throw new Error('find input not focused');
    await rp().locator('.find-input').fill('needle');
    await page.waitForFunction(() => document.querySelectorAll('#hd-grid .msg-pane')[1]?.querySelector('.find-count')?.textContent === '1/7', null, { timeout: 6000 });
    const sel1 = await rp().locator('textarea.msg-textarea').evaluate((ta) => ({ start: ta.selectionStart, end: ta.selectionEnd, text: ta.value.slice(ta.selectionStart, ta.selectionEnd) }));
    if (sel1.text.toLowerCase() !== 'needle') throw new Error('first match selection wrong: ' + JSON.stringify(sel1));
    await rp().locator('.find-next').click();
    await page.waitForFunction(() => document.querySelectorAll('#hd-grid .msg-pane')[1]?.querySelector('.find-count')?.textContent === '2/7', null, { timeout: 6000 });
    const sel2 = await rp().locator('textarea.msg-textarea').evaluate((ta) => ({ start: ta.selectionStart, end: ta.selectionEnd, text: ta.value.slice(ta.selectionStart, ta.selectionEnd) }));
    if (sel2.text.toLowerCase() !== 'needle' || sel2.start <= sel1.start) throw new Error('second match selection wrong: ' + JSON.stringify(sel2));
    await page.screenshot({ path: path.join(SHOT_DIR, '35-message-editor-find.png') });
    await rp().locator('.find-prev').click();
    await page.waitForFunction(() => document.querySelectorAll('#hd-grid .msg-pane')[1]?.querySelector('.find-count')?.textContent === '1/7', null, { timeout: 6000 });
    await rp().locator('.find-case').click();
    await page.waitForFunction(() => document.querySelectorAll('#hd-grid .msg-pane')[1]?.querySelector('.find-count')?.textContent === '1/4', null, { timeout: 6000 });
    const selCase = await rp().locator('textarea.msg-textarea').evaluate((ta) => ta.value.slice(ta.selectionStart, ta.selectionEnd));
    if (selCase !== 'needle') throw new Error('case-sensitive first match wrong: ' + selCase);
    await rp().locator('.find-input').press('Enter');
    await page.waitForFunction(() => document.querySelectorAll('#hd-grid .msg-pane')[1]?.querySelector('.find-count')?.textContent === '2/4', null, { timeout: 6000 });
    await rp().locator('.find-case').click();
    await page.waitForFunction(() => document.querySelectorAll('#hd-grid .msg-pane')[1]?.querySelector('.find-count')?.textContent === '1/7', null, { timeout: 6000 });
    await rp().locator('.find-input').press('Escape');
    await page.waitForFunction(() => !document.querySelectorAll('#hd-grid .msg-pane')[1]?.querySelector('.msg-find'), null, { timeout: 5000 });
    step('findBar', { total: 7, first: sel1.text, second: sel2.text, caseInsensitive: '1/7 → 2/7 → 1/7', caseSensitive: '1/4 → 2/4', escaped: true });

    // ---- Ctrl+F from request textarea + editable? (proxy history is read-only) ----
    await rq().locator('textarea.msg-textarea').click();
    await page.keyboard.press('Control+f');
    await rq().locator('.msg-find').waitFor({ timeout: 5000 });
    await rq().locator('.find-input').fill('GET /find');
    await page.waitForFunction(() => document.querySelectorAll('#hd-grid .msg-pane')[0]?.querySelector('.find-count')?.textContent === '1/1', null, { timeout: 6000 });
    const reqSel = await rq().locator('textarea.msg-textarea').evaluate((ta) => ta.value.slice(ta.selectionStart, ta.selectionEnd));
    if (reqSel !== 'GET /find') throw new Error('Ctrl+F request selection wrong: ' + reqSel);
    await rq().locator('.find-input').press('Escape');
    await page.waitForFunction(() => !document.querySelectorAll('#hd-grid .msg-pane')[0]?.querySelector('.msg-find'), null, { timeout: 5000 });
    step('ctrlFFromTextarea', { query: 'GET /find', count: '1/1', selected: reqSel });

    // ---- find from Hex view switches to Raw ----
    await rp().locator('.editor-tab[data-view="hex"]').click();
    await rp().locator('.hex-view').waitFor({ timeout: 5000 });
    await rp().locator('.find-btn').click();
    await rp().locator('.msg-find').waitFor({ timeout: 5000 });
    await rp().locator('.msg-lineno').waitFor({ timeout: 5000 });
    if (!(await rp().locator('.editor-tab[data-view="raw"]').evaluate((b) => b.classList.contains('active')))) throw new Error('find from hex did not switch to raw');
    await page.waitForFunction(() => document.querySelectorAll('#hd-grid .msg-pane')[1]?.querySelector('.find-count')?.textContent === '1/7', null, { timeout: 6000 });
    await rp().locator('.find-close').click();
    await page.waitForFunction(() => !document.querySelectorAll('#hd-grid .msg-pane')[1]?.querySelector('.msg-find'), null, { timeout: 5000 });
    step('findFromHex', { switchedToRaw: true, count: '1/7', closed: true });

    // ---- editable Repeater raw line numbers update while typing ----
    await nav(page, 'repeater');
    await page.waitForSelector('#rp-grid .msg-pane', { timeout: 10000 });
    const rqPane = page.locator('#rp-grid .msg-pane').first();
    await rqPane.locator('.editor-tab[data-view="raw"]').click();
    await rqPane.locator('.msg-lineno').waitFor({ timeout: 6000 });
    const beforeLines = (await rqPane.locator('.msg-lineno').innerText()).split('\n').length;
    await rqPane.locator('textarea.msg-textarea').fill('POST /editor-test HTTP/1.1\nHost: example.com\nX-A: 1\n\nbody\nline2');
    // R79 P42 — with Update Content-Length on the POST gains a Content-Length line, so the raw
    // gutter counts 7 lines here (request line, Host, X-A, Content-Length, blank, body, line2).
    await page.waitForFunction(() => { const p = document.querySelector('#rp-grid .msg-pane'); return p && p.querySelector('.msg-lineno') && p.querySelector('.msg-lineno').textContent.split('\n').length === 7; }, null, { timeout: 8000 });
    const afterGutter = await rqPane.locator('.msg-lineno').innerText();
    if (afterGutter !== '1\n2\n3\n4\n5\n6\n7') throw new Error('editable gutter wrong after typing: ' + JSON.stringify(afterGutter));
    step('editableGutterUpdate', { beforeLines, afterLines: 7 });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('MESSAGE EDITOR SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '86-editor-failure.png') }); } catch (_) {}
  } finally { await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'message-editor-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
