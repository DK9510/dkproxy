// R79 P57 smoke — the search-bar buttons (`?`, gear, ← , →) were 20 × 19 px with an 11 px glyph and read
// as pinpricks next to Burp's (the image's enlarged copy on the right: ~26 × 24 px rounded-square
// arrows with a 13 px arrow glyph, a bare gear of ~20 px). This measures the rendered boxes, the glyph
// size and text, the rounding/background, and that the bigger buttons still navigate matches.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.ORIGIN_PORT || 19897);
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
// measure the four search-bar buttons of one message pane
function measure(scope, i) {
  return scope.locator('.msg-pane').nth(i).evaluate((p) => {
    const bar = p.querySelector('.msg-search');
    const barRect = bar.getBoundingClientRect();
    const one = (sel) => {
      const el = p.querySelector(sel);
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return {
        text: el.textContent.trim(), w: Math.round(r.width), h: Math.round(r.height),
        font: parseFloat(cs.fontSize), radius: parseFloat(cs.borderTopRightRadius),
        bg: cs.backgroundColor, color: cs.color,
        clip: el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1,
        centred: Math.abs((r.top + r.height / 2) - (barRect.top + barRect.height / 2)) <= 1.5,
      };
    };
    const input = p.querySelector('.ms-input');
    return {
      bar: { h: Math.round(barRect.height) },
      help: one('.ms-help'), gear: one('.ms-gear'), prev: one('.ms-prev'), next: one('.ms-next'),
      field: { h: Math.round(input.getBoundingClientRect().height), font: parseFloat(getComputedStyle(input).fontSize) },
      count: { font: parseFloat(getComputedStyle(p.querySelector('.ms-count')).fontSize) },
    };
  });
}
(async () => {
  const lines = [];
  for (let i = 1; i <= 60; i++) lines.push('line ' + String(i).padStart(3, '0') + ': filler');
  lines[5] = 'line 006: needle alpha';
  lines[29] = 'line 030: needle beta';
  lines[54] = 'line 055: needle gamma';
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
  const projectName = 'msbtn-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(600);
    await nav(page, 'proxy');
    await page.waitForTimeout(600);
    const proxyText = (await page.locator('#proxy-addr-text').innerText()).trim();
    const [ph, pp] = proxyText.split(':');
    const proxy = { host: ph || '127.0.0.1', port: Number(pp || 8080) };
    const first = await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/btn-size`);
    if (first.status !== 200) throw new Error('proxied request failed: ' + JSON.stringify(first));
    await page.waitForTimeout(700);

    // ============ 1. the bar is open on a history detail: measure the four buttons ============
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 12000 });
    await page.locator('#history-table tbody tr').first().click();
    await page.waitForSelector('#hd-grid .msg-pane .msg-search', { timeout: 8000 });
    await page.waitForTimeout(400);
    const hd = page.locator('#hd-grid');
    const m = await measure(hd, 0);
    const MIN_W = 26, MIN_H = 24, MIN_FONT = 15;
    for (const k of ['help', 'gear', 'prev', 'next']) {
      const b = m[k];
      if (b.w < MIN_W || b.h < MIN_H) throw new Error(`${k} button still small: ${b.w}×${b.h} (want ≥ ${MIN_W}×${MIN_H})`);
      if (b.font < MIN_FONT) throw new Error(`${k} glyph font-size ${b.font}px (want ≥ ${MIN_FONT}px)`);
      if (b.clip) throw new Error(`${k} glyph is clipped in its button: ${JSON.stringify(b)}`);
      if (!b.centred) throw new Error(`${k} is not centred in the bar: ${JSON.stringify(b)}`);
    }
    if (m.prev.text !== '←' || m.next.text !== '→') throw new Error('arrow glyphs should be ← and →, got ' + JSON.stringify([m.prev.text, m.next.text]));
    if (m.prev.font < 16 || m.next.font < 16) throw new Error('arrow glyphs should be 16px: ' + JSON.stringify([m.prev.font, m.next.font]));
    if (m.help.text !== '?' || m.gear.text !== '⚙') throw new Error('help/gear glyphs changed: ' + JSON.stringify([m.help.text, m.gear.text]));
    if (m.field.h < 24) throw new Error('search field is shorter than the buttons: ' + m.field.h);
    if (m.bar.h < 32) throw new Error('search bar too short for the bigger buttons: ' + m.bar.h);
    step('buttonSizes', { bar: m.bar.h, help: m.help.w + '×' + m.help.h + '@' + m.help.font, gear: m.gear.w + '×' + m.gear.h + '@' + m.gear.font, prev: m.prev.w + '×' + m.prev.h + '@' + m.prev.font + ' ' + m.prev.text, next: m.next.w + '×' + m.next.h + '@' + m.next.font + ' ' + m.next.text, field: m.field.h + '@' + m.field.font, count: m.count.font });
    // it is the same bar in the other pane and in Repeater (one MessageEditor)
    const m1 = await measure(hd, 1);
    if (m1.next.w !== m.next.w || m1.next.h !== m.next.h) throw new Error('response pane buttons differ: ' + JSON.stringify(m1.next));
    step('bothPanes', { req: m.next.w + '×' + m.next.h, resp: m1.next.w + '×' + m1.next.h });

    // ============ 2. bigger buttons still navigate (response pane: the body carries "needle") ============
    const respPane = hd.locator('.msg-pane').nth(1);
    await respPane.locator('.ms-input').fill('needle');
    await page.waitForFunction(() => {
      const p = document.querySelectorAll('#hd-grid .msg-pane')[1];
      return p?.querySelector('.ms-count')?.dataset.count === '3';
    }, null, { timeout: 8000 });
    const idx0 = await respPane.locator('.ms-count').getAttribute('data-index');
    await respPane.locator('.ms-next').click();
    await page.waitForFunction((i) => Number(document.querySelectorAll('#hd-grid .msg-pane')[1]?.querySelector('.ms-count')?.dataset.index) === Number(i) + 1, idx0, { timeout: 5000 });
    await respPane.locator('.ms-prev').click();
    await page.waitForFunction((i) => Number(document.querySelectorAll('#hd-grid .msg-pane')[1]?.querySelector('.ms-count')?.dataset.index) === Number(i), idx0, { timeout: 5000 });
    const counter = (await respPane.locator('.ms-count').innerText()).trim();
    const idxBack = await respPane.locator('.ms-count').getAttribute('data-index');
    if (counter !== '3 highlights' || idxBack !== idx0) throw new Error('counter after next+prev wrong: ' + JSON.stringify({ counter, idx0, idxBack }));
    const marks = await respPane.locator('mark.msg-hit').count();
    if (marks !== 3) throw new Error('highlights lost after stepping: ' + marks);
    // the gear popover sits above the taller bar and is still open/close-able
    await respPane.locator('.ms-gear').click();
    await respPane.locator('.ms-opts').waitFor({ state: 'visible', timeout: 5000 });
    const pop = await respPane.evaluate((p) => {
      const po = p.querySelector('.ms-opts').getBoundingClientRect();
      const bar = p.querySelector('.msg-search').getBoundingClientRect();
      return { above: Math.round(bar.top - po.bottom), inside: po.left >= 0 && po.right <= window.innerWidth };
    });
    if (pop.above < 0) throw new Error('options popover overlaps the taller search bar: ' + JSON.stringify(pop));
    if (!pop.inside) throw new Error('options popover runs off screen: ' + JSON.stringify(pop));
    await respPane.locator('.ms-gear').click();
    await respPane.locator('.ms-input').press('Escape');
    step('stillWorks', { startIndex: idx0, counter, popoverGap: pop.above });

    // ============ 3. dark theme: rounded badge on the arrow buttons (Burp's look) ============
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await page.waitForTimeout(200);
    const dk = await measure(hd, 0);
    const isTransparent = (c) => c === 'rgba(0, 0, 0, 0)' || c === 'transparent';
    if (isTransparent(dk.prev.bg) || isTransparent(dk.next.bg)) throw new Error('dark theme arrow buttons have no rounded badge background: ' + JSON.stringify([dk.prev.bg, dk.next.bg]));
    if (dk.prev.radius < 3) throw new Error('dark theme arrow buttons are not rounded: ' + dk.prev.radius);
    if (!isTransparent(dk.gear.bg)) throw new Error('the gear gained a badge background in dark theme: ' + dk.gear.bg);
    step('darkThemeBadge', { prevBg: dk.prev.bg, prevRadius: dk.prev.radius, glyph: dk.prev.font + 'px ' + dk.prev.color, gearBg: dk.gear.bg });
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79p57-search-buttons-dark.png') });

    // ============ 4. Repeater uses the same component → same sizes ============
    await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
    await nav(page, 'repeater');
    await page.waitForSelector('#rp-grid textarea.msg-textarea', { timeout: 10000 });
    const rp = await page.evaluate(() => {
      const bar = document.querySelector('#rp-grid .msg-pane .msg-search');
      const scope = bar.closest('.msg-pane');
      const b = scope.querySelector('.ms-next').getBoundingClientRect();
      const pv = scope.querySelector('.ms-prev').getBoundingClientRect();
      return { w: Math.round(b.width), h: Math.round(b.height), font: parseFloat(getComputedStyle(scope.querySelector('.ms-next')).fontSize), prevFont: parseFloat(getComputedStyle(scope.querySelector('.ms-prev')).fontSize), prevW: Math.round(pv.width) };
    });
    if (rp.w < MIN_W || rp.h < MIN_H || rp.font < 16 || rp.prevFont < 16) throw new Error('Repeater search buttons are not the same size: ' + JSON.stringify(rp));
    step('repeaterSame', rp);

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R79 P57 SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r79p57-failure.png') }); } catch (_) {}
  } finally { await context.close(); await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'r79p57-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
