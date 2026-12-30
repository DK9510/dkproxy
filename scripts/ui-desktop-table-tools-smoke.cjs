// R79 P60 smoke — every results table gets the Intruder grid's three gestures.
//
// Reported: "Make all the tables in proxy, logger, sitemap every place where the table came, there
// should be same function as intruder result table, able to sort the collumns and have slider so
// extend and compress width of the collumns, also able to move the collumns index via dragging same
// as intruder table."
//
// Proved here through the real UI (flows captured through the real proxy listener):
//   1. every `table.data-table` on every tab/sub-tab is decorated (resize handle per header)
//   2. HTTP history sorts by click (Status code asc 200→500, click again → 500→200) with the arrow
//   3. dragging a header edge resizes that column and only that column (+80 px measured)
//   4. dragging a header moves the whole column, and the row cells move with their header
//   5. sort/width/order survive the view re-rendering (proxy poll) and a tab switch
//   6. Logger and Target (sitemap) tables sort too, numeric columns included (Length 40→400)
//   7. editable config tables (Match and replace) and Organizer keep their own row order —
//      resize + move only, a header click does not reorder them
//   8. double-clicking a resize handle resets that column
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const net = require('net');
const fs = require('fs');
const mrh = require('./lib/matchreplace.cjs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
function freePort() { return new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); }); }
function sendViaProxy(proxy, target) {
  return new Promise((resolve, reject) => {
    const u = new URL(target);
    const req = http.request({ host: proxy.host, port: proxy.port, method: 'GET', path: target, headers: { Host: u.host, Connection: 'close' }, timeout: 12000 }, (res) => {
      let b = ''; res.on('data', (d) => b += d); res.on('end', () => resolve({ status: res.statusCode, body: b }));
    });
    req.on('error', reject); req.setTimeout(12000, () => req.destroy(new Error('timeout'))); req.end();
  });
}
const headState = (page, sel) => page.locator(sel).evaluate((t) => ({
  heads: Array.from(t.querySelectorAll('thead th')).map((th) => ({ col: th.dataset.ttCol, w: Math.round(th.getBoundingClientRect().width), cls: th.className, aria: th.getAttribute('aria-sort'), arrow: (th.querySelector('.tt-arrow') || {}).textContent || null, handle: !!th.querySelector('.tt-resize') })),
  cls: t.className, tw: Math.round(t.getBoundingClientRect().width), noSort: t.dataset.ttNoSort || null,
}));
const colValues = (page, sel, label) => page.locator(sel).evaluate((t, lab) => {
  const ths = Array.from(t.querySelectorAll('thead th'));
  const i = ths.findIndex((th) => (th.textContent || '').trim().startsWith(lab));
  if (i < 0) return { missing: lab, heads: ths.map((th) => th.textContent.trim()) };
  return { i, values: Array.from(t.querySelectorAll('tbody tr')).map((tr) => (tr.cells[i] ? tr.cells[i].textContent.trim() : '')) };
}, label);
async function clickHeader(page, sel, label) {
  const box = await page.locator(sel).evaluate((t, lab) => {
    const th = Array.from(t.querySelectorAll('thead th')).find((x) => (x.textContent || '').trim().startsWith(lab));
    if (!th) return null;
    const r = th.getBoundingClientRect();
    return { x: r.x + 10, y: r.y + r.height / 2 };
  }, label);
  if (!box) throw new Error('header not found: ' + label);
  await page.mouse.click(box.x, box.y);
  await page.waitForTimeout(350);
}
async function dragHandle(page, sel, label, dx) {
  const box = await page.locator(sel).evaluate((t, lab) => {
    const th = Array.from(t.querySelectorAll('thead th')).find((x) => (x.textContent || '').trim().startsWith(lab));
    if (!th) return null;
    const h = th.querySelector('.tt-resize').getBoundingClientRect();
    return { x: h.x + h.width / 2, y: h.y + h.height / 2 };
  }, label);
  if (!box) throw new Error('resize handle not found: ' + label);
  await page.mouse.move(box.x, box.y);
  await page.mouse.down();
  await page.mouse.move(box.x + dx, box.y, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(400);
}
async function dragHeader(page, sel, fromLabel, toLabel, toRightHalf) {
  const pts = await page.locator(sel).evaluate((t, args) => {
    const ths = Array.from(t.querySelectorAll('thead th'));
    const a = ths.find((x) => (x.textContent || '').trim().startsWith(args[0]));
    const b = ths.find((x) => (x.textContent || '').trim().startsWith(args[1]));
    if (!a || !b) return null;
    const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
    return { ax: ra.x + 10, ay: ra.y + ra.height / 2, bx: rb.x + rb.width * (args[2] ? 0.75 : 0.1), by: rb.y + rb.height / 2 };
  }, [fromLabel, toLabel, !!toRightHalf]);
  if (!pts) throw new Error(`headers not found: ${fromLabel} / ${toLabel}`);
  await page.mouse.move(pts.ax, pts.ay);
  await page.mouse.down();
  await page.mouse.move(pts.bx, pts.by, { steps: 12 });
  await page.waitForTimeout(150);
  await page.mouse.up();
  await page.waitForTimeout(450);
}

(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const originPort = await freePort();
  const bodies = { '/a': 40, '/b': 400, '/c': 120, '/d': 250 };
  const codes = { '/a': 200, '/b': 500, '/c': 404, '/d': 302 };
  const origin = http.createServer((req, res) => {
    const p = req.url.split('?')[0];
    res.writeHead(codes[p] || 200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ path: p, pad: 'z'.repeat((bodies[p] || 30) - 20) }));
  });
  await new Promise((r) => origin.listen(originPort, '127.0.0.1', r));
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'r79p60-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(700);
    await page.evaluate(() => { try { localStorage.removeItem('dkproxy.tableTools.v1'); } catch (_) {} });
    const proxyText = (await page.locator('#proxy-addr-text').innerText()).trim();
    const [ph, pp] = proxyText.split(':');
    const proxy = { host: ph || '127.0.0.1', port: Number(pp || 8080) };
    for (const p of ['/a', '/b', '/c', '/d']) await sendViaProxy(proxy, `http://127.0.0.1:${originPort}${p}`);

    await page.locator('#nav-tabs .nav-tab[data-tab="proxy"]').click();
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table', { timeout: 10000 });
    await page.waitForFunction(() => document.querySelectorAll('#history-table tbody tr').length >= 4, null, { timeout: 12000 });
    await page.waitForTimeout(900);

    // 1. the HTTP history table is decorated
    const h0 = await headState(page, '#history-table');
    if (!/tt-table/.test(h0.cls)) throw new Error('history table is not decorated: ' + h0.cls);
    if (!h0.heads.every((h) => h.handle)) throw new Error('some history headers have no resize handle: ' + JSON.stringify(h0.heads.filter((h) => !h.handle)));
    step('historyDecorated', { cols: h0.heads.length, handles: h0.heads.filter((h) => h.handle).length, tableWidth: h0.tw, noSort: h0.noSort });

    // 2. sort by Status code (click) then reverse
    await clickHeader(page, '#history-table', 'Status code');
    const asc = await colValues(page, '#history-table', 'Status code');
    if (JSON.stringify(asc.values) !== JSON.stringify(['200', '302', '404', '500'])) throw new Error('Status code ascending sort wrong: ' + JSON.stringify(asc));
    const hAsc = await headState(page, '#history-table');
    const scAsc = hAsc.heads.find((h) => (h.col || '').startsWith('Status code'));
    if (!/tt-asc/.test(scAsc.cls) || scAsc.aria !== 'ascending' || scAsc.arrow !== '▴') throw new Error('ascending header marks wrong: ' + JSON.stringify(scAsc));
    await clickHeader(page, '#history-table', 'Status code');
    const desc = await colValues(page, '#history-table', 'Status code');
    if (JSON.stringify(desc.values) !== JSON.stringify(['500', '404', '302', '200'])) throw new Error('Status code descending sort wrong: ' + JSON.stringify(desc));
    const hDesc = await headState(page, '#history-table');
    const scDesc = hDesc.heads.find((h) => (h.col || '').startsWith('Status code'));
    if (!/tt-desc/.test(scDesc.cls) || scDesc.aria !== 'descending' || scDesc.arrow !== '▾') throw new Error('descending header marks wrong: ' + JSON.stringify(scDesc));
    step('historySort', { asc: asc.values, desc: desc.values, arrow: scDesc.arrow, aria: scDesc.aria });

    // 3. drag the Method column's edge +80 px — only that column changes
    const before = await headState(page, '#history-table');
    const wBefore = before.heads.find((h) => (h.col || '') === 'Method').w;
    await dragHandle(page, '#history-table', 'Method', 80);
    const after = await headState(page, '#history-table');
    const wAfter = after.heads.find((h) => (h.col || '') === 'Method').w;
    if (Math.abs((wAfter - wBefore) - 80) > 3) throw new Error(`resize did not add ~80 px to Method: ${wBefore} -> ${wAfter}`);
    if (!/tt-fixed/.test(after.cls)) throw new Error('resized table should switch to table-layout: fixed: ' + after.cls);
    if (Math.abs(after.tw - (before.tw + 80)) > 4) throw new Error(`table width should grow by ~80 px: ${before.tw} -> ${after.tw}`);
    for (const h of before.heads) {
      if ((h.col || '') === 'Method') continue;
      const now = after.heads.find((x) => x.col === h.col);
      if (now && Math.abs(now.w - h.w) > 3) throw new Error(`resizing Method moved another column (${h.col}: ${h.w} -> ${now.w})`);
    }
    step('historyResize', { method: `${wBefore} -> ${wAfter}`, tableWidth: `${before.tw} -> ${after.tw}`, fixed: true });

    // 4. drag the Host header onto URL — the column (and its cells) move
    const preMove = await headState(page, '#history-table');
    const rowBefore = await page.locator('#history-table tbody tr').first().evaluate((tr) => Array.from(tr.cells).map((c) => (c.textContent || '').trim()));
    await dragHeader(page, '#history-table', 'Host', 'URL', true);
    const postMove = await headState(page, '#history-table');
    const colsBefore = preMove.heads.map((h) => h.col);
    const colsAfter = postMove.heads.map((h) => h.col);
    if (JSON.stringify(colsBefore) === JSON.stringify(colsAfter)) throw new Error('dragging the Host header did not move the column');
    if (colsAfter.indexOf('Host') <= colsBefore.indexOf('Host')) throw new Error('Host should have moved to the right: ' + JSON.stringify({ colsBefore, colsAfter }));
    const rowAfter = await page.locator('#history-table tbody tr').first().evaluate((tr) => Array.from(tr.cells).map((c) => (c.textContent || '').trim()));
    if (rowAfter.length !== rowBefore.length) throw new Error('row cell count changed after the column move');
    // the cell under the moved header must be the value that was under it before
    const hostIdxNow = colsAfter.indexOf('Host');
    const hostIdxOld = colsBefore.indexOf('Host');
    if (rowAfter[hostIdxNow] !== rowBefore[hostIdxOld]) throw new Error('cells did not follow their header on the column move');
    step('historyMoveColumn', { before: colsBefore.slice(0, 6), after: colsAfter.slice(0, 6), hostCell: rowAfter[hostIdxNow] });

    // 5. the state survives a poll re-render and a tab switch (the table element is rebuilt)
    await page.locator('#nav-tabs .nav-tab[data-tab="logger"]').click();
    await page.waitForTimeout(900);
    await page.locator('#nav-tabs .nav-tab[data-tab="proxy"]').click();
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table', { timeout: 10000 });
    await page.waitForTimeout(2200); // two proxy polls
    // R79 P74: the table can still be mid-rebuild right after the tab switch, and a header whose
    // ancestor is momentarily display:none measures 0 px — that read as "column width lost" once in
    // the full audit while the layout was fine. Wait for a real layout before measuring.
    let again = await headState(page, '#history-table');
    for (let i = 0; i < 40 && !(again.tw > 0 && again.heads.every((h) => h.w > 0)); i++) {
      await page.waitForTimeout(200);
      again = await headState(page, '#history-table');
    }
    if (!(again.tw > 0 && again.heads.every((h) => h.w > 0))) {
      throw new Error('history table never laid out after the tab switch: ' + JSON.stringify({ tw: again.tw, heads: again.heads.map((h) => h.w) }));
    }
    const colsAgain = again.heads.map((h) => h.col);
    if (JSON.stringify(colsAgain) !== JSON.stringify(colsAfter)) throw new Error('column order lost after re-render: ' + JSON.stringify(colsAgain.slice(0, 6)));
    const methodAgain = again.heads.find((h) => (h.col || '') === 'Method').w;
    if (Math.abs(methodAgain - wAfter) > 3) throw new Error(`column width lost after re-render: ${wAfter} -> ${methodAgain}`);
    const stAgain = await colValues(page, '#history-table', 'Status code');
    if (JSON.stringify(stAgain.values) !== JSON.stringify(['500', '404', '302', '200'])) throw new Error('sort lost after re-render: ' + JSON.stringify(stAgain.values));
    step('survivesRerender', { order: colsAgain.slice(0, 5), method: methodAgain, status: stAgain.values });

    // 6. Logger and Target tables are decorated and sort numerically
    await page.locator('#nav-tabs .nav-tab[data-tab="logger"]').click();
    await page.waitForSelector('#logger-table', { timeout: 10000 });
    await page.waitForTimeout(600);
    const lg0 = await headState(page, '#logger-table');
    if (!/tt-table/.test(lg0.cls) || !lg0.heads.every((h) => h.handle)) throw new Error('logger table not decorated: ' + JSON.stringify(lg0.heads.map((h) => h.handle)));
    await page.locator('#nav-tabs .nav-tab[data-tab="target"]').click();
    await page.waitForSelector('#target-table', { timeout: 10000 });
    await page.waitForFunction(() => document.querySelectorAll('#target-table tbody tr').length >= 4, null, { timeout: 10000 });
    await page.waitForTimeout(500);
    const tg0 = await headState(page, '#target-table');
    if (!/tt-table/.test(tg0.cls) || !tg0.heads.every((h) => h.handle)) throw new Error('target (sitemap) table not decorated');
    await clickHeader(page, '#target-table', 'Status code');
    const tgAsc = await colValues(page, '#target-table', 'Status code');
    if (JSON.stringify(tgAsc.values) !== JSON.stringify(['200', '302', '404', '500'])) throw new Error('sitemap Status code sort wrong: ' + JSON.stringify(tgAsc));
    await clickHeader(page, '#target-table', 'Length');
    const tgLen = await colValues(page, '#target-table', 'Length');
    const nums = tgLen.values.map((v) => parseFloat(String(v).replace(/[^\d.]/g, '')));
    if (nums.some((n, i) => i > 0 && n < nums[i - 1])) throw new Error('sitemap Length sort is not numeric ascending: ' + JSON.stringify(tgLen));
    step('loggerAndSitemap', { loggerCols: lg0.heads.length, sitemapCols: tg0.heads.length, status: tgAsc.values, length: tgLen.values });

    // 7. editable config tables keep their own row order: header click does not sort them
    await page.locator('#nav-tabs .nav-tab[data-tab="proxy"]').click();
    await page.locator('.subtab[data-sub="matchreplace"]').click();
    await page.waitForSelector('#mr-http-table', { timeout: 10000 });
    await page.waitForTimeout(400);
    // R79 P61 — rules are created in Burp's dialog now; the list keeps an inline Enabled checkbox, so
    // the table is still an editable config list (no sorting, resize + column move kept).
    await mrh.addRule(page, { kind: 'request_header', mode: 'regex', pattern: '^X-One:.*$', replacement: 'X-One: 1' });
    await mrh.addRule(page, { kind: 'request_header', mode: 'regex', pattern: '^X-Two:.*$', replacement: 'X-Two: 2' });
    await page.waitForTimeout(500);
    const mr0 = await headState(page, '#mr-http-table');
    if (mr0.noSort !== '1') throw new Error('Match and replace should be marked no-sort (editable config list): ' + mr0.noSort);
    if (!mr0.heads.every((h) => h.handle)) throw new Error('Match and replace headers should still be resizable');
    const mrInputs = await page.locator('#mr-http-table tbody input').count();
    if (mrInputs < 2) throw new Error('expected the Enabled checkboxes in the Match and replace rows, saw ' + mrInputs);
    const mrRowsBefore = await page.locator('#mr-http-table tbody tr').count();
    await clickHeader(page, '#mr-http-table', 'Item');
    const mrAfter = await page.locator('#mr-http-table tbody tr').count();
    const mrMarks = await page.locator('#mr-http-table thead th.tt-asc, #mr-http-table thead th.tt-desc').count();
    if (mrRowsBefore !== mrAfter || mrMarks !== 0) throw new Error('a header click sorted an editable config table: ' + JSON.stringify({ mrRowsBefore, mrAfter, mrMarks }));
    // Organizer: its rows are dragged into a plan, so sorting stays off — seed two items first
    await page.locator('#nav-tabs .nav-tab[data-tab="proxy"]').click();
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 10000 });
    await page.waitForTimeout(600);
    for (const i of [0, 1]) {
      await page.locator('#history-table tbody tr').nth(i).click({ button: 'right' });
      await page.waitForSelector('#ctx-menu:not([hidden]) button[data-act="organizer"]', { timeout: 6000 });
      await page.locator('#ctx-menu button[data-act="organizer"]').click();
      await page.waitForTimeout(450);
    }
    await page.locator('#nav-tabs .nav-tab[data-tab="organizer"]').click();
    await page.waitForSelector('#organizer-table', { timeout: 10000 });
    await page.waitForFunction(() => document.querySelectorAll('#organizer-table tbody tr').length >= 2, null, { timeout: 10000 });
    await page.waitForTimeout(600);
    const org0 = await headState(page, '#organizer-table');
    if (org0.noSort !== '1') throw new Error('Organizer should keep its plan order (no sort): ' + org0.noSort);
    if (!org0.heads.every((h) => h.handle)) throw new Error('Organizer headers should still be resizable');
    const orgOrder = () => page.locator('#organizer-table tbody tr').evaluateAll((trs) => trs.map((tr) => tr.dataset.id || tr.textContent.trim().slice(0, 40)));
    const orgBefore = await orgOrder();
    await clickHeader(page, '#organizer-table', 'Host');
    const orgAfterClick = await orgOrder();
    if (JSON.stringify(orgBefore) !== JSON.stringify(orgAfterClick)) throw new Error('a header click reordered the Organizer rows: ' + JSON.stringify({ orgBefore, orgAfterClick }));
    if (await page.locator('#organizer-table thead th.tt-asc, #organizer-table thead th.tt-desc').count()) throw new Error('Organizer header should not show a sort arrow');
    step('editableTablesKeepOrder', { matchReplace: { noSort: mr0.noSort, rows: mrAfter, inputs: mrInputs, handles: mr0.heads.filter((h) => h.handle).length }, organizer: { noSort: org0.noSort, cols: org0.heads.length, rows: orgAfterClick.length } });

    // 8. double-clicking a resize handle resets that column
    await page.locator('#nav-tabs .nav-tab[data-tab="proxy"]').click();
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table', { timeout: 10000 });
    await page.waitForTimeout(900);
    const wWide = (await headState(page, '#history-table')).heads.find((h) => (h.col || '') === 'Method').w;
    const hbox = await page.locator('#history-table').evaluate((t) => {
      const th = Array.from(t.querySelectorAll('thead th')).find((x) => (x.dataset.ttCol || '') === 'Method');
      const r = th.querySelector('.tt-resize').getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    });
    await page.mouse.dblclick(hbox.x, hbox.y);
    await page.waitForTimeout(500);
    const afterReset = await headState(page, '#history-table');
    const wReset = afterReset.heads.find((h) => (h.col || '') === 'Method').w;
    const stored = await page.evaluate(() => { try { return JSON.parse(localStorage.getItem('dkproxy.tableTools.v1') || '{}'); } catch (_) { return {}; } });
    const methodStored = stored['history-table'] ? stored['history-table'].widths['Method'] : 'missing';
    if (methodStored !== undefined) throw new Error('double-click did not clear the stored width for Method: ' + JSON.stringify(methodStored));
    if (wReset === wWide) throw new Error('double-click did not change the column width back: ' + wReset);
    step('doubleClickResets', { was: wWide, now: wReset, storedWidth: methodStored === undefined ? 'cleared' : methodStored });

    // 9. every data-table on every tab/sub-tab carries the handles
    const scan = [];
    const tabs = await page.evaluate(() => Array.from(document.querySelectorAll('#nav-tabs .nav-tab')).map((b) => b.dataset.tab));
    for (const t of tabs) {
      await page.locator(`#nav-tabs .nav-tab[data-tab="${t}"]`).click();
      await page.waitForTimeout(420);
      const subs = await page.evaluate(() => Array.from(document.querySelectorAll('.subbar .subtab')).map((b) => b.dataset.sub));
      for (const s of (subs.length ? subs : [null])) {
        if (s) { await page.locator(`.subbar .subtab[data-sub="${s}"]`).click(); await page.waitForTimeout(380); }
        const info = await page.evaluate(() => Array.from(document.querySelectorAll('table.data-table')).map((tb) => ({
          id: tb.id || (tb.dataset.ttKey || ''), cols: tb.querySelectorAll('thead th').length, handles: tb.querySelectorAll('thead .tt-resize').length, ready: tb.dataset.ttReady, noSort: tb.dataset.ttNoSort || null,
        })));
        info.filter((i) => i.cols > 0).forEach((i) => scan.push({ tab: t, sub: s || '-', ...i }));
      }
    }
    const bad = scan.filter((i) => i.ready !== '1' || i.handles !== i.cols);
    if (bad.length) throw new Error('tables without the table tools: ' + JSON.stringify(bad));
    const uniq = {};
    scan.forEach((i) => { uniq[i.id] = i; });
    if (Object.keys(uniq).length < 6) throw new Error('expected several tables across the app, saw ' + JSON.stringify(Object.keys(uniq)));
    step('everyTableDecorated', { views: new Set(scan.map((i) => i.tab + '/' + i.sub)).size, tables: Object.keys(uniq).length, noSort: Object.values(uniq).filter((i) => i.noSort === '1').map((i) => i.id) });

    await page.screenshot({ path: path.join(SHOT_DIR, 'r79p60-table-tools.png') });
    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R79 P60 SMOKE FAILED:', results.failure);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r79p60-failure.png') }); } catch (_) {}
  } finally { await browser.close(); try { origin.close(); } catch (_) {} }
  fs.writeFileSync(path.join(SHOT_DIR, 'r79p60-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
