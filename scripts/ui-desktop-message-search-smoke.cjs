// R79 P53 smoke — Burp's message search bar (image_fb9a3c):
//   ? help · gear (Case sensitive / Regex / Auto-scroll to match when text changes) · ‹ › prev/next ·
//   Search field (placeholder "Search", magnifier) · "N highlights".
// Typing highlights EVERY match in the message at once (marks in the highlight overlay, the current
// one in a stronger colour); the counter says how many; Ctrl+S focuses the field; Esc clears.
// The old "Find" button + top find bar (Enter … 1/7) are gone. The same bar is in the Proxy history
// request/response panes, Repeater, Logger and Organizer (one MessageEditor component).
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.ORIGIN_PORT || 19899);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(250); }
function sendViaProxy(proxy, target) {
  return new Promise((resolve, reject) => {
    const u = new URL(target);
    const req = http.request({ host: proxy.host, port: proxy.port, method: 'GET', path: target, headers: { Host: u.host, Connection: 'close' }, timeout: 12000 }, (res) => {
      let b = ''; res.on('data', (d) => b += d); res.on('end', () => resolve({ status: res.statusCode, body: b }));
    });
    req.on('error', reject); req.setTimeout(12000, () => req.destroy(new Error('timeout'))); req.end();
  });
}
(async () => {
  // 300-line text body: 5 "needle" (one uppercase), a unique tailmarker on the last line and codes.
  const lines = [];
  for (let i = 1; i <= 300; i++) lines.push('line ' + String(i).padStart(3, '0') + ': filler content');
  lines[3] = 'line 004: needle alpha';
  lines[59] = 'line 060: needle beta';
  lines[119] = 'line 120: NEEDLE gamma';
  lines[249] = 'line 250: needle delta';
  lines[272] = 'line 273: code=42 and code=7 here';
  lines[298] = 'line 299: tailmarker at the very end, with needle epsilon';
  const BODY = lines.join('\n');
  const origin = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(BODY);
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  const page = await context.newPage();
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'msgsearch-' + Date.now();
  const paneOf = (scope, i) => scope.locator('.msg-pane').nth(i);
  const counter = (scope, i) => paneOf(scope, i).locator('.ms-count');
  const surface = (scope, i) => paneOf(scope, i).evaluate((p) => ({
    count: p.querySelector('.ms-count')?.dataset.count,
    index: p.querySelector('.ms-count')?.dataset.index,
    text: p.querySelector('.ms-count')?.textContent.trim(),
    marks: p.querySelectorAll('mark.msg-hit').length,
    cur: p.querySelector('mark.msg-hit.cur')?.textContent || null,
    curTop: Math.round(p.querySelector('mark.msg-hit.cur')?.getBoundingClientRect().top ?? -1),
    searching: p.classList.contains('search-on'),
    scrollTop: Math.round(p.querySelector('textarea.msg-textarea')?.scrollTop ?? -1),
  }));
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
    const first = await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/search-me`);
    if (first.status !== 200) throw new Error('proxied request failed: ' + JSON.stringify(first));
    await page.waitForTimeout(700);

    // ================= 1. layout: the bar is always there, the old Find UI is gone =================
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 12000 });
    await page.locator('#history-table tbody tr').first().click();
    await page.waitForSelector('#hd-grid .msg-pane', { timeout: 8000 });
    await page.waitForTimeout(400);
    const hd = page.locator('#hd-grid');
    if (await page.locator('.find-btn').count() || await page.locator('.msg-find').count() || await page.locator('.msg-tool').count()) throw new Error('the old Find button / find bar is still rendered');
    const layout = await page.evaluate(() => Array.from(document.querySelectorAll('#hd-grid .msg-pane')).map((p) => {
      const bar = p.querySelector('.msg-search');
      return {
        hasBar: !!bar,
        kids: bar ? Array.from(bar.children).map((k) => k.className.split(' ')[0]) : [],
        placeholder: bar?.querySelector('.ms-input')?.getAttribute('placeholder'),
        icon: bar?.querySelector('.ms-icon')?.textContent,
        count: bar?.querySelector('.ms-count')?.textContent.trim(),
        optsHidden: bar?.querySelector('.ms-opts')?.hidden,
        helpHidden: bar?.querySelector('.ms-help-pop')?.hidden,
        pressed: bar?.querySelector('.ms-count')?.dataset.count,
      };
    }));
    if (layout.length !== 2) throw new Error('expected 2 history panes: ' + layout.length);
    for (const l of layout) {
      if (!l.hasBar) throw new Error('search bar missing in a history pane');
      const want = ['ms-btn', 'ms-btn', 'ms-pop', 'ms-pop', 'ms-btn', 'ms-btn', 'ms-field', 'ms-count'];
      if (JSON.stringify(l.kids) !== JSON.stringify(want)) throw new Error('search bar control order wrong: ' + JSON.stringify(l.kids));
      if (l.placeholder !== 'Search') throw new Error('search placeholder should be "Search": ' + l.placeholder);
      if (l.count !== '0 highlights' || l.pressed !== '0') throw new Error('empty search counter wrong: ' + JSON.stringify(l));
      if (!l.optsHidden || !l.helpHidden) throw new Error('popovers must start closed');
    }
    // the gear's options, exactly Burp's three
    await paneOf(hd, 0).locator('.ms-gear').click();
    await paneOf(hd, 0).locator('.ms-opts').waitFor({ state: 'visible', timeout: 5000 });
    const optLabels = (await paneOf(hd, 0).locator('.ms-opts .ms-opt').allInnerTexts()).map((x) => x.trim());
    if (JSON.stringify(optLabels) !== JSON.stringify(['Case sensitive', 'Regex', 'Auto-scroll to match when text changes'])) throw new Error('search options wrong: ' + JSON.stringify(optLabels));
    const autoDefault = await paneOf(hd, 0).locator('.ms-opt-autoscroll').isChecked();
    await paneOf(hd, 0).locator('.ms-gear').click();
    // `?` help popover
    await paneOf(hd, 0).locator('.ms-help').click();
    await paneOf(hd, 0).locator('.ms-help-pop').waitFor({ state: 'visible', timeout: 5000 });
    const helpText = (await paneOf(hd, 0).locator('.ms-help-pop').innerText()).replace(/\s+/g, ' ').trim();
    if (!/Ctrl\+S/.test(helpText) || !/Ctrl\+Period/.test(helpText)) throw new Error('help popover lacks the shortcuts: ' + helpText);
    await page.locator('#history-table tbody tr').first().click(); // click away closes the popover
    await page.waitForFunction(() => document.querySelector('#hd-grid .msg-pane .ms-help-pop')?.hidden === true, null, { timeout: 4000 });
    step('searchBarLayout', { panes: layout.length, controls: layout[0].kids, options: optLabels, autoScrollDefault: autoDefault, help: helpText.slice(0, 80) });

    // ================= 2. typing highlights EVERY match at once =================
    const respPane = paneOf(hd, 1);
    const reqPane = paneOf(hd, 0);
    await respPane.locator('.ms-input').click();
    await page.keyboard.type('need', { delay: 30 });
    await page.waitForFunction(() => {
      const p = document.querySelectorAll('#hd-grid .msg-pane')[1];
      return p && p.querySelector('.ms-count')?.dataset.count === '5';
    }, null, { timeout: 6000 });
    const partial = await surface(hd, 1);
    await page.keyboard.type('le', { delay: 30 });
    await page.waitForFunction(() => document.querySelectorAll('#hd-grid .msg-pane')[1]?.querySelector('.ms-count')?.textContent.trim() === '5 highlights', null, { timeout: 6000 });
    const full = await surface(hd, 1);
    if (full.marks !== 5) throw new Error('every match must be highlighted at once — marks: ' + full.marks + ' vs 5');
    const markTexts = await paneOf(hd, 1).evaluate((p) => Array.from(p.querySelectorAll('mark.msg-hit')).map((m) => m.textContent.toLowerCase()));
    if (markTexts.some((t) => t !== 'needle')) throw new Error('a highlight mark is not the matched text: ' + JSON.stringify(markTexts));
    if (!full.searching) throw new Error('pane not marked search-on');
    if (full.cur?.toLowerCase() !== 'needle' || full.index !== '1') throw new Error('current match wrong: ' + JSON.stringify(full));
    const paint = await paneOf(hd, 1).evaluate((p) => {
      const ta = p.querySelector('textarea.msg-textarea');
      const hl = p.querySelector('.msg-highlight');
      const cs = getComputedStyle(hl);
      return {
        fill: getComputedStyle(ta).webkitTextFillColor,
        hlDisplay: cs.display,
        markBg: getComputedStyle(p.querySelector('mark.msg-hit:not(.cur)')).backgroundColor,
        curBg: getComputedStyle(p.querySelector('mark.msg-hit.cur')).backgroundColor,
      };
    });
    if (!/rgba\(0, 0, 0, 0\)|transparent/.test(paint.fill)) throw new Error('textarea text must be transparent while searching: ' + paint.fill);
    if (paint.hlDisplay === 'none') throw new Error('highlight overlay hidden while searching');
    if (paint.markBg === paint.curBg) throw new Error('current match must be a stronger colour than the others: ' + JSON.stringify(paint));
    // the other pane is untouched
    const reqAfter = await surface(hd, 0);
    if (reqAfter.marks !== 0 || reqAfter.count !== '0') throw new Error('the request pane must keep its own empty search: ' + JSON.stringify(reqAfter));
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79p53-all-highlights.png') });
    step('liveHighlights', { typing: { partial: partial.count, full: full.count }, marks: full.marks, markTexts, current: full.cur, readableText: /transparent|rgba\(0, 0, 0, 0\)/.test(paint.fill), paint });

    // ================= 3. next / prev step the current match and scroll to it =================
    const top1 = full.curTop;
    await respPane.locator('.ms-next').click();
    await page.waitForFunction(() => document.querySelectorAll('#hd-grid .msg-pane')[1]?.querySelector('.ms-count')?.dataset.index === '2', null, { timeout: 5000 });
    const second = await surface(hd, 1);
    if (second.curTop <= top1) throw new Error('next did not move the current match down: ' + JSON.stringify({ top1, second }));
    if (second.scrollTop <= full.scrollTop) throw new Error('auto-scroll did not scroll to the next match: ' + JSON.stringify({ before: full.scrollTop, after: second.scrollTop }));
    await respPane.locator('.ms-prev').click();
    await page.waitForFunction(() => document.querySelectorAll('#hd-grid .msg-pane')[1]?.querySelector('.ms-count')?.dataset.index === '1', null, { timeout: 5000 });
    await respPane.locator('.ms-input').press('Enter');
    await page.waitForFunction(() => document.querySelectorAll('#hd-grid .msg-pane')[1]?.querySelector('.ms-count')?.dataset.index === '2', null, { timeout: 5000 });
    await respPane.locator('.ms-input').press('Shift+Enter');
    await page.waitForFunction(() => document.querySelectorAll('#hd-grid .msg-pane')[1]?.querySelector('.ms-count')?.dataset.index === '1', null, { timeout: 5000 });
    // wraps: prev from the first match lands on the last
    await respPane.locator('.ms-prev').click();
    await page.waitForFunction(() => document.querySelectorAll('#hd-grid .msg-pane')[1]?.querySelector('.ms-count')?.dataset.index === '5', null, { timeout: 5000 });
    const wrap = await surface(hd, 1);
    step('stepMatches', { next: 'index 2 lower + scrolled', scroll: { before: full.scrollTop, after: second.scrollTop }, enter: '2', shiftEnter: '2 → 1', wrapPrev: wrap.index, lastMatchTop: wrap.curTop });

    // ================= 4. Auto-scroll option (default on) =================
    await respPane.locator('.ms-input').press('Escape');
    await page.waitForFunction(() => document.querySelectorAll('#hd-grid .msg-pane')[1]?.querySelector('.ms-count')?.dataset.count === '0', null, { timeout: 5000 });
    await paneOf(hd, 1).evaluate((p) => { const ta = p.querySelector('textarea.msg-textarea'); ta.scrollTop = 0; ta.dispatchEvent(new Event('scroll')); });
    await respPane.locator('.ms-input').click();
    await page.keyboard.type('tailmarker', { delay: 20 });
    await page.waitForFunction(() => document.querySelectorAll('#hd-grid .msg-pane')[1]?.querySelector('.ms-count')?.dataset.count === '1', null, { timeout: 5000 });
    const autoOn = await surface(hd, 1);
    if (autoOn.scrollTop <= 0) throw new Error('auto-scroll on should scroll to the match on the last line: ' + JSON.stringify(autoOn));
    // off → the same query leaves the view where it was
    await respPane.locator('.ms-input').press('Escape');
    await paneOf(hd, 1).locator('.ms-gear').click();
    await paneOf(hd, 1).locator('.ms-opt-autoscroll').uncheck();
    await page.waitForTimeout(150);
    await paneOf(hd, 1).evaluate((p) => { const ta = p.querySelector('textarea.msg-textarea'); ta.scrollTop = 0; ta.dispatchEvent(new Event('scroll')); });
    await respPane.locator('.ms-input').click();
    await page.keyboard.type('tailmarker', { delay: 20 });
    await page.waitForFunction(() => document.querySelectorAll('#hd-grid .msg-pane')[1]?.querySelector('.ms-count')?.dataset.count === '1', null, { timeout: 5000 });
    const autoOff = await surface(hd, 1);
    if (autoOff.scrollTop !== 0) throw new Error('auto-scroll off must not move the view: ' + JSON.stringify(autoOff));
    if (autoOff.marks !== 1) throw new Error('the match must still be highlighted with auto-scroll off');
    await paneOf(hd, 1).locator('.ms-opt-autoscroll').check();
    await page.waitForTimeout(120);
    await paneOf(hd, 1).locator('.ms-gear').click();
    step('autoScrollOption', { defaultOn: autoDefault, on: { count: autoOn.count, scrollTop: autoOn.scrollTop }, off: { count: autoOff.count, scrollTop: autoOff.scrollTop, marks: autoOff.marks } });

    // ================= 5. Regex option =================
    await respPane.locator('.ms-input').press('Escape');
    await paneOf(hd, 1).locator('.ms-gear').click();
    await paneOf(hd, 1).locator('.ms-opt-regex').check();
    await page.waitForTimeout(120);
    await respPane.locator('.ms-input').fill('code=\\d+');
    await page.waitForFunction(() => document.querySelectorAll('#hd-grid .msg-pane')[1]?.querySelector('.ms-count')?.dataset.count === '2', null, { timeout: 5000 });
    const rx = await surface(hd, 1);
    const rxMarks = await paneOf(hd, 1).evaluate((p) => Array.from(p.querySelectorAll('mark.msg-hit')).map((m) => m.textContent));
    if (JSON.stringify(rxMarks) !== JSON.stringify(['code=42', 'code=7'])) throw new Error('regex matches wrong: ' + JSON.stringify(rxMarks));
    // invalid regex is reported, not thrown
    await respPane.locator('.ms-input').fill('([a-z+');
    await page.waitForFunction(() => document.querySelectorAll('#hd-grid .msg-pane')[1]?.querySelector('.ms-count')?.textContent.trim() === 'invalid regex', null, { timeout: 5000 });
    const bad = await paneOf(hd, 1).evaluate((p) => ({ text: p.querySelector('.ms-count').textContent.trim(), count: p.querySelector('.ms-count').dataset.count, marks: p.querySelectorAll('mark.msg-hit').length, err: p.querySelector('.ms-count').classList.contains('err') }));
    if (bad.count !== '0' || bad.marks !== 0 || !bad.err) throw new Error('invalid regex state wrong: ' + JSON.stringify(bad));
    await paneOf(hd, 1).locator('.ms-opt-regex').uncheck();
    await page.waitForTimeout(120);
    await paneOf(hd, 1).locator('.ms-gear').click();
    step('regexOption', { literal: { count: rx.count, marks: rxMarks }, invalidRegex: bad });

    // ================= 6. Case sensitive option =================
    await respPane.locator('.ms-input').press('Escape');
    await respPane.locator('.ms-input').fill('NEEDLE');
    await page.waitForFunction(() => document.querySelectorAll('#hd-grid .msg-pane')[1]?.querySelector('.ms-count')?.dataset.count === '5', null, { timeout: 5000 });
    await paneOf(hd, 1).locator('.ms-gear').click();
    await paneOf(hd, 1).locator('.ms-opt-case').check();
    await page.waitForFunction(() => document.querySelectorAll('#hd-grid .msg-pane')[1]?.querySelector('.ms-count')?.dataset.count === '1', null, { timeout: 5000 });
    const cs = await surface(hd, 1);
    if (cs.cur !== 'NEEDLE') throw new Error('case-sensitive match should be the uppercase NEEDLE: ' + JSON.stringify(cs));
    await paneOf(hd, 1).locator('.ms-opt-case').uncheck();
    await page.waitForFunction(() => document.querySelectorAll('#hd-grid .msg-pane')[1]?.querySelector('.ms-count')?.dataset.count === '5', null, { timeout: 5000 });
    await paneOf(hd, 1).locator('.ms-gear').click();
    step('caseOption', { insensitive: 5, sensitive: cs.count, sensitiveMatch: cs.cur });

    // ================= 7. Ctrl+S focuses the field; Esc clears =================
    await respPane.locator('.ms-input').press('Escape');
    await page.waitForFunction(() => {
      const p = document.querySelectorAll('#hd-grid .msg-pane')[1];
      return p && p.querySelector('.ms-input').value === '' && p.querySelector('.ms-count').textContent.trim() === '0 highlights' && p.querySelectorAll('mark.msg-hit').length === 0 && !p.classList.contains('search-on');
    }, null, { timeout: 5000 });
    const focusBack = await page.evaluate(() => document.activeElement?.tagName + '.' + (document.activeElement?.className || ''));
    if (!/textarea/i.test(focusBack)) throw new Error('Esc should return focus to the message textarea: ' + focusBack);
    await page.keyboard.press('Control+s');
    await page.waitForFunction(() => document.activeElement && document.activeElement.classList.contains('ms-input'), null, { timeout: 5000 });
    await page.keyboard.type('needle');
    await page.waitForFunction(() => document.querySelectorAll('#hd-grid .msg-pane')[1]?.querySelector('.ms-count')?.dataset.count === '5', null, { timeout: 5000 });
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelectorAll('#hd-grid .msg-pane')[1]?.querySelector('.ms-input')?.value === '', null, { timeout: 5000 });
    step('ctrlSAndEscape', { escCleared: true, focusReturnedTo: focusBack, ctrlS: 'focuses the search field and typing highlights 5' });

    // ================= 8. the same bar in Repeater, Logger and Organizer (one component) ==========
    await nav(page, 'repeater');
    await page.waitForSelector('#rp-grid textarea.msg-textarea', { timeout: 10000 });
    const rp = page.locator('#rp-grid');
    await paneOf(rp, 0).locator('textarea.msg-textarea').fill('GET /r53 HTTP/1.1\nHost: example.com\nX-A: alpha\nX-B: alpha two\n\nalpha body');
    await page.waitForTimeout(200);
    await paneOf(rp, 0).locator('.ms-input').fill('alpha');
    await page.waitForFunction(() => document.querySelectorAll('#rp-grid .msg-pane')[0]?.querySelector('.ms-count')?.dataset.count === '3', null, { timeout: 6000 });
    const rpState = await surface(rp, 0);
    if (rpState.marks !== 3) throw new Error('Repeater request search marks wrong: ' + JSON.stringify(rpState));
    // the editable field still takes edits while searching
    await paneOf(rp, 0).locator('textarea.msg-textarea').click();
    await page.keyboard.type('!');
    await page.waitForTimeout(300);
    await paneOf(rp, 0).locator('.ms-input').press('Escape');
    // Logger detail
    await nav(page, 'logger');
    await page.waitForSelector('#lg-table-wrap tr[data-id]', { timeout: 10000 });
    await page.locator('#lg-table-wrap tr[data-id]').first().click();
    await page.waitForSelector('#lg-detail .msg-pane', { timeout: 8000 });
    await page.waitForTimeout(300);
    const lg = page.locator('#lg-detail');
    if (await lg.locator('.msg-search').count() !== 2) throw new Error('Logger detail panes missing the search bar: ' + await lg.locator('.msg-search').count());
    await paneOf(lg, 1).locator('.ms-input').fill('filler');
    await page.waitForFunction(() => (Number(document.querySelectorAll('#lg-detail .msg-pane')[1]?.querySelector('.ms-count')?.dataset.count || '0')) > 50, null, { timeout: 8000 });
    const lgState = await surface(lg, 1);
    await paneOf(lg, 1).locator('.ms-input').press('Escape');
    // Organizer detail
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 10000 });
    await page.locator('#history-table tbody tr').first().click({ button: 'right' });
    await page.waitForSelector('#ctx-menu:not([hidden]) button[data-act="organizer"]', { timeout: 6000 });
    await page.locator('#ctx-menu button[data-act="organizer"]').click();
    await page.waitForTimeout(500);
    await nav(page, 'organizer');
    await page.waitForSelector('#organizer-table tbody tr', { timeout: 10000 });
    await page.locator('#organizer-table tbody tr').first().click();
    await page.waitForSelector('#org-detail .msg-pane', { timeout: 8000 });
    await page.waitForTimeout(300);
    const org = page.locator('#org-detail');
    if (await org.locator('.msg-search').count() < 1) throw new Error('Organizer detail panes missing the search bar');
    await paneOf(org, 0).locator('.ms-input').fill('search-me');
    await page.waitForFunction(() => document.querySelectorAll('#org-detail .msg-pane')[0]?.querySelector('.ms-count')?.dataset.count === '1', null, { timeout: 6000 });
    const orgState = await surface(org, 0);
    if (orgState.marks !== 1) throw new Error('Organizer detail highlights wrong: ' + JSON.stringify(orgState));
    step('sameBarEverywhere', { repeater: { count: rpState.count, marks: rpState.marks }, logger: { count: lgState.count, marks: lgState.marks }, organizer: { count: orgState.count, marks: orgState.marks } });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R79 P53 SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r79p53-failure.png') }); } catch (_) {}
  } finally { await context.close(); await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'r79p53-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
