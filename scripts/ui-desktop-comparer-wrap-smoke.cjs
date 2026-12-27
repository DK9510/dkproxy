// R79 P59 smoke — the Comparer's aligned diff must never paint A over B.
// Reported: with a minified response body (one 68 kB line) the aligned cells did not wrap, so the text ran
// out of its own column, across the other side's gutter and over B (the wrapper scrolled ~7300 px wide).
// Fix: `.cmp-aligned td.cmp-cell` wraps (`white-space: pre-wrap; overflow-wrap: anywhere`) by default so
// A and B each wrap inside their own half, plus a Wrap chip in the footer for the one-long-line /
// horizontal-scroll mode.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }

(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'r79p59-' + Date.now();
  const bigBody = (tag) => { const items = []; for (let i = 0; i < 400; i++) items.push({ id: i, name: 'lead-' + i, email: 'user' + i + '@example.com', note: tag + '-' + i }); return JSON.stringify({ total: 400, items }); };
  const A = 'HTTP/1.1 200 OK\nDate: Sun, 27 Dec 2026 14:46:38 GMT\nContent-Type: application/json\nX-Frame-Options: DENY\n\n' + bigBody('A');
  const B = 'HTTP/1.1 200 OK\nDate: Sun, 27 Dec 2026 14:45:59 GMT\nContent-Type: application/json\nX-Frame-Options: DENY\n\n' + bigBody('B');
  const geometry = () => page.evaluate(() => {
    const wrap = document.querySelector('#cmp-aligned-wrap');
    const table = document.querySelector('#cmp-aligned');
    const cells = Array.from(table.querySelectorAll('td.cmp-cell'));
    const wr = wrap.getBoundingClientRect();
    const cols = cells.map((c) => { const r = c.getBoundingClientRect(); return { x: Math.round(r.x), w: Math.round(r.width), h: Math.round(r.height), sw: c.scrollWidth, cw: c.clientWidth, ws: getComputedStyle(c).whiteSpace }; });
    // A columns are the odd indices (0,2,4…), B the even ones (1,3,5…)
    const aCols = cols.filter((_, i) => i % 2 === 0), bCols = cols.filter((_, i) => i % 2 === 1);
    const overlaps = aCols.filter((a, i) => a.x + a.w > bCols[i].x + 1).length;
    const overflowing = cols.filter((c) => c.sw > c.cw + 1).length;
    return { wrapW: Math.round(wr.width), wrapSW: wrap.scrollWidth, tableCls: table.className,
      a: aCols[0].w, b: bCols[0].w, overlaps, overflowing, cells: cols.length,
      tallRows: cols.filter((c) => c.h > 200).length, maxH: Math.max(...cols.map((c) => c.h)),
      ws: cols[0].ws, rows: table.querySelectorAll('tbody tr').length };
  });
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(600);
    await page.locator('#nav-tabs .nav-tab[data-tab="comparer"]').click();
    await page.waitForSelector('#cmp-left', { timeout: 10000 });

    await page.locator('#cmp-left').fill(A);
    await page.locator('#cmp-right').fill(B);
    const t0 = Date.now();
    await page.locator('#cmp-run').click();
    await page.waitForSelector('#cmp-aligned', { timeout: 20000 });
    await page.waitForTimeout(400);
    const g = await geometry();

    // 1. A and B stay in their own halves; nothing overflows its cell; the wrapper no longer scrolls sideways
    if (g.a !== g.b) throw new Error(`A and B columns are not equal width: A ${g.a} B ${g.b}`);
    if (g.overlaps > 0) throw new Error(`${g.overlaps} A column(s) run into the B column`);
    if (g.overflowing > 0) throw new Error(`${g.overflowing} aligned cell(s) overflow their column (text would paint over the other side)`);
    if (g.wrapSW > g.wrapW + 2) throw new Error(`the diff wrapper still scrolls horizontally with wrap on: ${g.wrapSW} > ${g.wrapW}`);
    if (g.ws !== 'pre-wrap') throw new Error('aligned cells should wrap by default, white-space is ' + g.ws);
    if (g.tallRows < 2) throw new Error('the long JSON line did not wrap into a multi-line row: ' + JSON.stringify(g));
    step('noOverlapByDefault', { wrapW: g.wrapW, wrapSW: g.wrapSW, a: g.a, b: g.b, overlaps: g.overlaps, overflowing: g.overflowing, ws: g.ws, rows: g.rows, maxH: g.maxH, ms: Date.now() - t0 });

    // 2. row alignment intact: line numbers still one per logical line on each side
    const rows = await page.locator('#cmp-aligned tbody tr').evaluateAll((trs) => trs.map((tr) => ({
      kind: tr.dataset.cmpKind,
      ln: Array.from(tr.querySelectorAll('td.cmp-ln')).map((td) => td.textContent.trim()),
      marks: Array.from(tr.querySelectorAll('td.cmp-mark')).map((td) => td.textContent.trim()),
    })));
    if (rows[0].kind !== 'equal' || rows[0].ln.join(',') !== '1,1') throw new Error('first equal row broken: ' + JSON.stringify(rows[0]));
    if (rows[1].kind !== 'change' || rows[1].ln.join(',') !== '2,2' || rows[1].marks.join('|') !== '−|+') throw new Error('changed Date row broken: ' + JSON.stringify(rows[1]));
    if (rows[rows.length - 1].kind !== 'change' || rows[rows.length - 1].ln.join(',') !== '6,6') throw new Error('long JSON row broken: ' + JSON.stringify(rows[rows.length - 1]));
    if (rows.length !== 6) throw new Error('expected 6 aligned rows, got ' + rows.length);
    step('rowAlignment', { kinds: rows.map((r) => r.kind), lastLn: rows[rows.length - 1].ln });

    // 3. Wrap chip: on by default, off restores the horizontal scroll, back on restores the wrap
    const chipDefault = await page.locator('#cmp-chip-wrap').evaluate((b) => ({ active: b.classList.contains('active'), pressed: b.getAttribute('aria-pressed'), text: b.textContent.trim() }));
    if (!chipDefault.active || chipDefault.pressed !== 'true') throw new Error('the Wrap chip should be pressed by default: ' + JSON.stringify(chipDefault));
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79p59-comparer-wrap.png') });
    await page.locator('#cmp-chip-wrap').click();
    await page.waitForTimeout(250);
    const off = await geometry();
    if (!/cmp-nowrap/.test(off.tableCls)) throw new Error('Wrap off should add .cmp-nowrap to the table: ' + off.tableCls);
    if (off.ws !== 'pre') throw new Error('Wrap off should use white-space: pre, got ' + off.ws);
    if (off.wrapSW <= off.wrapW) throw new Error('Wrap off should bring back the horizontal scroll: ' + JSON.stringify(off));
    const chipOff = await page.locator('#cmp-chip-wrap').evaluate((b) => ({ active: b.classList.contains('active'), pressed: b.getAttribute('aria-pressed') }));
    if (chipOff.active || chipOff.pressed !== 'false') throw new Error('Wrap chip should be unpressed when off: ' + JSON.stringify(chipOff));
    await page.locator('#cmp-chip-wrap').click();
    await page.waitForTimeout(250);
    const on = await geometry();
    if (/cmp-nowrap/.test(on.tableCls) || on.overflowing !== 0 || on.wrapSW > on.wrapW + 2) throw new Error('Wrap back on did not restore the wrapped layout: ' + JSON.stringify(on));
    step('wrapChip', { default: chipDefault, off: { cls: off.tableCls, ws: off.ws, wrapSW: off.wrapSW }, backOn: { cls: on.tableCls, ws: on.ws, wrapSW: on.wrapSW, overflowing: on.overflowing } });

    // 4. dark theme: the wrapped bands still read (red band / green band, wrapping cell keeps its colour)
    await page.locator('#theme-btn').click();
    await page.waitForFunction(() => document.documentElement.getAttribute('data-theme') === 'dark', null, { timeout: 4000 });
    await page.waitForTimeout(300);
    const dk = await page.evaluate(() => {
      const cells = document.querySelectorAll('#cmp-aligned td.cmp-cell');
      const del = document.querySelector('#cmp-aligned td.cmp-del'), add = document.querySelector('#cmp-aligned td.cmp-add');
      const gs = (el) => { const c = getComputedStyle(el); return { bg: c.backgroundColor, color: c.color, ws: c.whiteSpace }; };
      return { n: cells.length, del: del ? gs(del) : null, add: add ? gs(add) : null, wrapW: Math.round(document.querySelector('#cmp-aligned-wrap').getBoundingClientRect().width), wrapSW: document.querySelector('#cmp-aligned-wrap').scrollWidth };
    });
    if (!dk.del || !dk.add) throw new Error('dark: red/green bands missing');
    if (dk.del.ws !== 'pre-wrap' || dk.add.ws !== 'pre-wrap') throw new Error('dark: cells stopped wrapping: ' + JSON.stringify(dk));
    if (dk.wrapSW > dk.wrapW + 2) throw new Error('dark: wrapped diff scrolls horizontally: ' + JSON.stringify(dk));
    step('darkThemeWrap', dk);
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79p59-comparer-wrap-dark.png') });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R79 P59 SMOKE FAILED:', results.failure);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r79p59-failure.png') }); } catch (_) {}
  } finally { await browser.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'r79p59-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
