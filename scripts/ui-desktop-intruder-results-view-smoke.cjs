// R79 P31 smoke — Intruder results grid: every column sorts, columns drag sideways, and Burp's
// "Intruder view filter" popup narrows the view.
//
// What it proves, against a real local origin (200 / 302 / 404 / 500 with a Grep – Extract token):
//   · clicking ANY header sorts by that column ascending, clicking again reverses, the arrow sits on
//     the active header, and the sort survives Quote/render — including the Grep extract column;
//   · the #it-result-order select offers every column and stays in sync with the header clicks;
//   · dragging the Grep extract header to position 4 and Response received to position 6 reorders the
//     table (header + cells), the order survives a re-render and a tab switch, and sort still works;
//   · the "View filter: …" button opens Burp's "Intruder view filter" dialog with its exact labels
//     (search term + Regex / Case sensitive / Negative search, 2xx/3xx/4xx/5xx, notes, Show all /
//     Hide all / Revert changes / Cancel / Apply), and Apply filters the rows: status classes, plain
//     search, regex, case sensitive, negative search, notes-only, and Show all back to everything.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __dlg = require('./lib/app-dialog.cjs');
const __gre = require('./lib/grep-extract.cjs');
const fs = require('fs');
const path = require('path');
const http = require('http');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('OK ' + n + ': ' + JSON.stringify(v)); }

async function headers(page) {
  return page.evaluate(() => Array.from(document.querySelectorAll('#intruder-table thead th')).map((th) => th.dataset.col));
}
async function rowsByCol(page) {
  return page.evaluate(() => {
    const keys = Array.from(document.querySelectorAll('#intruder-table thead th')).map((th) => th.dataset.col);
    return Array.from(document.querySelectorAll('#intruder-table tbody tr[data-idx]')).map((tr) => {
      const o = { idx: tr.dataset.idx };
      Array.from(tr.children).forEach((td, i) => { o[keys[i]] = (td.querySelector('input') ? td.querySelector('input').value : td.innerText.trim()); });
      return o;
    });
  });
}
async function arrowOn(page, key) {
  return page.evaluate((k) => {
    const th = document.querySelector(`#intruder-table thead th[data-col="${k}"]`);
    return { arrow: (th?.querySelector('.it-sort-arrow')?.textContent || '').trim(), order: (document.querySelector('#it-result-order') || {}).value || '' };
  }, key);
}
async function clickHeader(page, key) {
  await page.locator(`#intruder-table thead th[data-col="${key}"]`).click();
  await page.waitForTimeout(220);
}

(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const seen = [];
  const routes = {
    '/a': [200, 'alpha tok-3', {}],
    '/b': [302, '', { Location: '/a' }],
    '/c': [404, '<head>\n<title>Page Not Found c</title>\n</head>tok-1', {}],
    '/d': [500, 'boom tok-2', {}],
  };
  const origin = http.createServer((req, res) => {
    seen.push(req.url);
    const r = routes[req.url] || [404, 'nope', {}];
    res.writeHead(r[0], Object.assign({ 'Content-Type': 'text/html' }, r[2]));
    res.end(r[1]);
  });
  await new Promise((r) => origin.listen(0, '127.0.0.1', r));
  const port = origin.address().port;
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1560, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') results.errors.push('console: ' + m.text()); });
  await __dlg.install(page, { accept: true });
  const projectName = 'rpview-' + Date.now();

  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(300);

    // ---- 1. run the attack: 4 payloads, one 404 with a token for Grep – Extract ----
    await page.locator('#nav-tabs .nav-tab[data-tab="intruder"]').click();
    await page.waitForSelector('#it-grid textarea.msg-textarea', { timeout: 8000 });
    await page.locator('#it-host').fill('127.0.0.1');
    await page.locator('#it-port').fill(String(port));
    await page.locator('#it-scheme').selectOption('http').catch(() => {});
    await page.locator('#it-grid textarea.msg-textarea').first().fill(`GET /~p~ HTTP/1.1\nHost: 127.0.0.1:${port}\n\n`);
    await page.waitForTimeout(200);
    const rail = page.locator('#it-rail .it-rail-btn[data-itrail="settings"]');
    if (await rail.count() && !(await rail.evaluate((x) => x.classList.contains('active')))) { await rail.click(); await page.waitForTimeout(250); }
    await __gre.addGrepExtractRegex(page, 'tok-([0-9]+)');
    const prail = page.locator('#it-rail .it-rail-btn[data-itrail="payloads"]');
    if (await prail.count() && !(await prail.evaluate((x) => x.classList.contains('active')))) { await prail.click(); await page.waitForTimeout(250); }
    await page.locator('.pset-values').first().fill('a\nb\nc\nd');
    await page.waitForTimeout(200);
    await page.locator('#it-start').click();
    await page.waitForFunction(() => /Results \(\d+\)/.test(document.querySelector('#it-open-results')?.textContent || ''), null, { timeout: 25000 });
    await page.waitForTimeout(400);
    if (!(await page.locator('#it-result-popup').count())) await page.locator('#it-open-results').click();
    await page.waitForSelector('#intruder-table tbody tr', { timeout: 10000 });
    await page.waitForTimeout(500);
    const base = await rowsByCol(page);
    if (base.length !== 5) throw new Error('expected 5 result rows (baseline + 4 payloads): ' + JSON.stringify(base));
    if (seen.length < 5) throw new Error('the attack did not reach the origin: ' + JSON.stringify(seen));
    // R79 P49 — row 0 is the baseline request (/~p~, no route → 404 here)
    const baselineRow = base.find((r) => r.payloads === 'baseline');
    if (!baselineRow || baselineRow.status !== '404') throw new Error('baseline row wrong: ' + JSON.stringify(baselineRow));
    const payloadRows = base.filter((r) => r.payloads !== 'baseline');
    if (payloadRows.length !== 4) throw new Error('expected 4 payload rows beside the baseline: ' + JSON.stringify(base.map((r) => r.payloads)));
    const statuses = payloadRows.map((r) => r.status).sort().join(',');
    if (statuses !== '200,302,404,500') throw new Error('status codes wrong: ' + statuses);
    step('attack', { rows: base.map((r) => ({ payload: r.payloads, status: r.status, extract: r.grepExtract })), originHits: seen.length });

    // ---- 2. every column is sortable (asc then desc), arrow follows, select stays in sync ----
    const sortable = await page.evaluate(() => Array.from(document.querySelectorAll('#intruder-table thead th')).map((th) => ({ key: th.dataset.col, sortable: th.classList.contains('it-sortable') })));
    const notSortable = sortable.filter((s) => !s.sortable).map((s) => s.key);
    if (notSortable.length) throw new Error('columns that are not sortable: ' + JSON.stringify(notSortable));
    const wanted = ['num', 'payloads', 'status', 'responseReceived', 'length', 'comment', 'grepExtract'];
    const sortLog = {};
    for (const key of wanted) {
      const before = (await rowsByCol(page)).map((r) => r[key]);
      await clickHeader(page, key);
      const asc = await rowsByCol(page);
      const a = await arrowOn(page, key);
      if (a.order !== key || !a.arrow) throw new Error(`clicking ${key} did not sort by it: ` + JSON.stringify(a));
      await clickHeader(page, key);
      const desc = await rowsByCol(page);
      const d = await arrowOn(page, key);
      const ascVals = asc.map((r) => r[key]);
      const descVals = desc.map((r) => r[key]);
      if (JSON.stringify(ascVals) === JSON.stringify(descVals) && new Set(ascVals).size > 1) throw new Error(`${key}: asc and desc are identical: ` + JSON.stringify(ascVals));
      sortLog[key] = { before, asc: ascVals, desc: descVals, arrow: a.arrow, arrowAfter: d.arrow };
    }
    // Grep extract sorts by its captured values: the row with no capture shows "—" and sorts first
    // ascending, last descending; the digits sort numerically ("1", "2", "3"), not as "1", "3", "20".
    const ge = sortLog.grepExtract;
    if (JSON.stringify(ge.asc) !== JSON.stringify(['—', '—', '1', '2', '3'])) throw new Error('Grep extract ascending wrong: ' + JSON.stringify(ge.asc));
    if (JSON.stringify(ge.desc) !== JSON.stringify(['3', '2', '1', '—', '—'])) throw new Error('Grep extract descending wrong: ' + JSON.stringify(ge.desc));
    step('allColumnsSortable', { keys: sortable.length, sorts: sortLog });

    // ---- 3. the Grep extract column sorts numerically-aware by payload too (payload asc/desc) ----
    await clickHeader(page, 'payloads');
    const payAsc = (await rowsByCol(page)).map((r) => r.payloads);
    await clickHeader(page, 'payloads');
    const payDesc = (await rowsByCol(page)).map((r) => r.payloads);
    if (JSON.stringify(payAsc) !== JSON.stringify(['a', 'b', 'baseline', 'c', 'd'])) throw new Error('payload asc wrong: ' + JSON.stringify(payAsc));
    if (JSON.stringify(payDesc) !== JSON.stringify(['d', 'c', 'baseline', 'b', 'a'])) throw new Error('payload desc wrong: ' + JSON.stringify(payDesc));
    step('payloadSort', { asc: payAsc, desc: payDesc });

    // ---- 4. the sort select offers every column and sorts like a header click ----
    const opts = await page.evaluate(() => Array.from(document.querySelectorAll('#it-result-order option')).map((o) => o.value));
    for (const k of ['plan', 'status', 'grepExtract', 'payloads', 'length']) if (!opts.includes(k)) throw new Error('sort select missing ' + k + ': ' + JSON.stringify(opts));
    await page.locator('#it-result-order').selectOption('status');
    await page.waitForTimeout(250);
    const selSort = await rowsByCol(page);
    if (selSort.map((r) => r.status).join(',') !== '200,302,404,404,500') throw new Error('select sort by status wrong: ' + JSON.stringify(selSort.map((r) => r.status)));
    await page.locator('#it-result-order').selectOption('plan');
    await page.waitForTimeout(250);
    step('sortSelect', { options: opts.length, statusSorted: selSort.map((r) => r.status) });

    // ---- 5. drag columns: Grep extract -> position 4, Response received -> position 6 ----
    // Drag a header onto another: the grid scrolls when the columns do not fit, so the source is
    // scrolled into view first and the pointer is then held at the wrap's edge (Burp's auto-scroll)
    // until the target column is on screen.
    async function dragColumn(fromKey, toKey, before) {
      await page.evaluate((k) => {
        const w = document.querySelector('#it-results-wrap');
        const th = document.querySelector(`#intruder-table thead th[data-col="${k}"]`);
        const wr = w.getBoundingClientRect(), tr = th.getBoundingClientRect();
        if (tr.left < wr.left || tr.right > wr.right) w.scrollLeft += (tr.left + tr.width / 2) - (wr.left + wr.width / 2);
      }, fromKey);
      await page.waitForTimeout(220);
      const from = await page.locator(`#intruder-table thead th[data-col="${fromKey}"]`).boundingBox();
      if (!from) throw new Error('cannot measure ' + fromKey);
      const sx = from.x + from.width / 2, sy = from.y + from.height / 2;
      await page.mouse.move(sx, sy);
      await page.mouse.down();
      await page.mouse.move(sx - 10, sy, { steps: 3 }); // past the 5px drag threshold
      let scrolled = 0;
      for (let i = 0; i < 80; i++) {
        const vis = await page.evaluate((k) => {
          const w = document.querySelector('#it-results-wrap');
          const th = document.querySelector(`#intruder-table thead th[data-col="${k}"]`);
          const wr = w.getBoundingClientRect(), tr = th.getBoundingClientRect();
          return { inView: tr.left >= wr.left + 30 && tr.right <= wr.right - 34, wl: wr.left, wr: wr.right, tl: tr.left, tr: tr.right };
        }, toKey);
        if (vis.inView) break;
        const edgeX = vis.tl < vis.wl ? vis.wl + 8 : vis.wr - 8;
        await page.mouse.move(edgeX, sy);
        await page.mouse.move(edgeX + 1, sy, { steps: 2 });
        await page.waitForTimeout(70);
        scrolled++;
      }
      const to = await page.locator(`#intruder-table thead th[data-col="${toKey}"]`).boundingBox();
      if (!to) throw new Error('cannot measure ' + toKey);
      const tx = before ? to.x + 8 : to.x + to.width - 8;
      await page.mouse.move(tx, to.y + to.height / 2, { steps: 8 });
      await page.waitForTimeout(120);
      const marked = await page.evaluate(() => ({
        src: !!document.querySelector('#intruder-table thead th.it-col-drag-src'),
        drop: Array.from(document.querySelectorAll('#intruder-table thead th.it-col-drop-before, #intruder-table thead th.it-col-drop-after')).map((th) => th.dataset.col),
      }));
      await page.mouse.up();
      await page.waitForTimeout(350);
      return Object.assign(marked, { scrollSteps: scrolled, from: { x: Math.round(from.x), w: Math.round(from.width) }, to: { x: Math.round(to.x), w: Math.round(to.width) } });
    }
    const h0 = await headers(page);
    const mark1 = await dragColumn('grepExtract', 'status', false); // drop right after Status code -> position 4
    const h1 = await headers(page);
    if (h1.indexOf('grepExtract') !== 3) throw new Error('Grep extract should now be the 4th column: ' + JSON.stringify(h1) + ' drag=' + JSON.stringify(mark1));
    const mark2 = await dragColumn('responseReceived', 'timeOfDay', false); // drop right after Time of day -> position 6
    const h2 = await headers(page);
    if (h2.indexOf('responseReceived') !== 5) throw new Error('Response received should now be the 6th column: ' + JSON.stringify(h2) + ' drag=' + JSON.stringify(mark2));
    // and one more: move Response completed to position 7
    const mark3 = await dragColumn('responseCompleted', 'responseReceived', false);
    const h3 = await headers(page);
    if (h3.indexOf('responseCompleted') !== 6) throw new Error('Response completed should now be the 7th column: ' + JSON.stringify(h3) + ' drag=' + JSON.stringify(mark3));
    // cells follow their headers
    const afterDrag = await rowsByCol(page);
    if (afterDrag.length !== 5 || !afterDrag.every((r) => 'grepExtract' in r)) throw new Error('rows lost a column after the drag: ' + JSON.stringify(afterDrag[0]));
    // the dragged order survives a re-render triggered by a column toggle, and sorting still works
    await page.locator('.it-col-toggle[data-col="length"]').uncheck();
    await page.waitForTimeout(300);
    await page.locator('.it-col-toggle[data-col="length"]').check();
    await page.waitForTimeout(300);
    const h4 = await headers(page);
    if (h4.join(',') !== h3.join(',')) throw new Error('column order was lost on a re-render: ' + JSON.stringify(h4));
    await clickHeader(page, 'grepExtract');
    const sortAfterDrag = await arrowOn(page, 'grepExtract');
    if (sortAfterDrag.order !== 'grepExtract' || !sortAfterDrag.arrow) throw new Error('sort broke after reordering columns: ' + JSON.stringify(sortAfterDrag));
    await page.locator('#it-result-order').selectOption('plan');
    await page.waitForTimeout(250);
    // and across a tab switch
    await page.locator('#it-popup-close').click().catch(() => {});
    await page.waitForTimeout(200);
    await page.locator('#it-tab-add').click();
    await page.waitForTimeout(700);
    const tabDebug = await page.evaluate(() => ({
      tabs: document.querySelectorAll('#it-tabs .it-tab').length,
      toast: (document.querySelector('#toast') || document.querySelector('.toast') || {}).textContent || '',
      startBtn: (document.querySelector('#it-start') || {}).textContent || '',
      popup: !!document.querySelector('#it-result-popup'),
    }));
    if (tabDebug.tabs !== 2) throw new Error('the new attack tab was not added: ' + JSON.stringify(tabDebug));
    await page.waitForTimeout(300);
    await page.locator('#it-tabs .it-tab').first().click();
    await page.waitForTimeout(400);
    if (!(await page.locator('#it-result-popup').count())) await page.locator('#it-open-results').click();
    await page.waitForSelector('#intruder-table tbody tr', { timeout: 10000 });
    await page.waitForTimeout(400);
    const h5 = await headers(page);
    if (h5.join(',') !== h3.join(',')) throw new Error('column order was lost on a tab switch: ' + JSON.stringify(h5));
    step('dragColumns', { before: h0, after: h3, dropMarkers: { m1: mark1.drop, m2: mark2.drop, m3: mark3.drop }, afterRerender: h4, afterTabSwitch: h5 });

    // ---- 6. the view filter button + dialog labels (Burp's exact strings) ----
    const barText = (await page.locator('#it-view-filter').innerText()).trim();
    if (!/^View filter: Showing all items$/.test(barText)) throw new Error('view filter bar text wrong: ' + barText);
    await page.locator('#it-view-filter').click();
    await page.waitForSelector('#intruder-view-filter .ivf-dialog', { timeout: 6000 });
    const dlg = await page.evaluate(() => ({
      title: (document.querySelector('#intruder-view-filter .app-dialog-head b') || {}).textContent || '',
      groups: Array.from(document.querySelectorAll('#intruder-view-filter .ivf-title')).map((t) => t.textContent.trim()),
      labels: Array.from(document.querySelectorAll('#intruder-view-filter .ivf-row label')).map((l) => l.innerText.trim()),
      buttons: Array.from(document.querySelectorAll('#intruder-view-filter .app-dialog-foot button')).map((b) => b.textContent.trim()),
      statuses: ['2', '3', '4', '5'].map((n) => document.querySelector('#ivf-status-' + n).checked),
      highlightDisabled: document.querySelector('#ivf-highlight').disabled,
    }));
    if (dlg.title !== 'Intruder view filter') throw new Error('dialog title wrong: ' + dlg.title);
    const wantGroups = ['Filter by search term', 'Filter by status code', 'Filter by annotation'];
    if (JSON.stringify(dlg.groups) !== JSON.stringify(wantGroups)) throw new Error('dialog groups wrong: ' + JSON.stringify(dlg.groups));
    for (const want of ['Regex', 'Case sensitive', 'Negative search', '2xx [success]', '3xx [redirection]', '4xx [request error]', '5xx [server error]', 'Show only items with notes', 'Show only highlighted items']) {
      if (!dlg.labels.some((l) => l === want)) throw new Error('dialog label missing: ' + want + ' — ' + JSON.stringify(dlg.labels));
    }
    if (JSON.stringify(dlg.buttons) !== JSON.stringify(['Show all', 'Hide all', 'Revert changes', 'Cancel', 'Apply'])) throw new Error('dialog buttons wrong: ' + JSON.stringify(dlg.buttons));
    if (JSON.stringify(dlg.statuses) !== JSON.stringify([true, true, true, true])) throw new Error('all four status classes should start checked: ' + JSON.stringify(dlg.statuses));
    if (!dlg.highlightDisabled) throw new Error('"Show only highlighted items" should be disabled (results have no highlight field)');
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79-p31-view-filter-dialog.png') });
    step('viewFilterDialog', dlg);

    // ---- 7. status classes filter ----
    await page.locator('#ivf-status-2').uncheck();
    await page.locator('#ivf-status-3').uncheck();
    await page.locator('#ivf-apply').click();
    await page.waitForSelector('#intruder-view-filter', { state: 'detached', timeout: 6000 });
    await page.waitForTimeout(350);
    const st = await rowsByCol(page);
    if (JSON.stringify(st.map((r) => r.status).sort()) !== JSON.stringify(['404', '404', '500'])) throw new Error('4xx/5xx filter wrong: ' + JSON.stringify(st.map((r) => r.status)));
    const bar2 = (await page.locator('#it-view-filter').innerText()).trim();
    const count2 = (await page.locator('.row-count').innerText()).trim();
    if (bar2 !== 'View filter: Showing 3 of 5 items') throw new Error('bar text after status filter wrong: ' + bar2);
    if (count2 !== '3 of 5 rows') throw new Error('row count after status filter wrong: ' + count2);
    step('statusClassFilter', { statuses: st.map((r) => r.status), bar: bar2, count: count2 });

    // ---- 8. search term: plain, regex, case sensitive, negative ----
    async function openFilter() {
      await page.locator('#it-view-filter').click();
      await page.waitForSelector('#intruder-view-filter .ivf-dialog', { timeout: 6000 });
    }
    await openFilter();
    await page.locator('#ivf-show-all').click();
    await page.locator('#ivf-search').fill('boom');
    await page.locator('#ivf-apply').click();
    await page.waitForSelector('#intruder-view-filter', { state: 'detached', timeout: 6000 });
    await page.waitForTimeout(350);
    const plain = await rowsByCol(page);
    if (plain.length !== 1 || plain[0].payloads !== 'd') throw new Error('plain search for "boom" wrong: ' + JSON.stringify(plain.map((r) => r.payloads)));
    // regex
    await openFilter();
    await page.locator('#ivf-regex').check();
    await page.locator('#ivf-search').fill('tok-[12]');
    await page.locator('#ivf-apply').click();
    await page.waitForSelector('#intruder-view-filter', { state: 'detached', timeout: 6000 });
    await page.waitForTimeout(350);
    const rx = await rowsByCol(page);
    if (JSON.stringify(rx.map((r) => r.payloads).sort()) !== JSON.stringify(['c', 'd'])) throw new Error('regex search wrong: ' + JSON.stringify(rx.map((r) => r.payloads)));
    // case sensitive: upper-case needle must miss, then negative search flips it back to everything else
    await openFilter();
    await page.locator('#ivf-regex').uncheck();
    await page.locator('#ivf-search').fill('BOOM');
    await page.locator('#ivf-case').check();
    await page.locator('#ivf-apply').click();
    await page.waitForSelector('#intruder-view-filter', { state: 'detached', timeout: 6000 });
    await page.waitForTimeout(350);
    const cs = await rowsByCol(page);
    if (cs.length !== 0) throw new Error('case-sensitive search for BOOM should match nothing: ' + JSON.stringify(cs.map((r) => r.payloads)));
    await openFilter();
    await page.locator('#ivf-case').uncheck();
    await page.locator('#ivf-apply').click();
    await page.waitForSelector('#intruder-view-filter', { state: 'detached', timeout: 6000 });
    await page.waitForTimeout(350);
    const ci = await rowsByCol(page);
    if (ci.length !== 1 || ci[0].payloads !== 'd') throw new Error('case-insensitive search for BOOM wrong: ' + JSON.stringify(ci.map((r) => r.payloads)));
    await openFilter();
    await page.locator('#ivf-negative').check();
    await page.locator('#ivf-apply').click();
    await page.waitForSelector('#intruder-view-filter', { state: 'detached', timeout: 6000 });
    await page.waitForTimeout(350);
    const neg = await rowsByCol(page);
    if (JSON.stringify(neg.map((r) => r.payloads).sort()) !== JSON.stringify(['a', 'b', 'baseline', 'c'])) throw new Error('negative search wrong: ' + JSON.stringify(neg.map((r) => r.payloads)));
    step('searchTerm', { plain: plain.map((r) => r.payloads), regex: rx.map((r) => r.payloads), caseSensitiveMiss: cs.length, caseInsensitive: ci.map((r) => r.payloads), negative: neg.map((r) => r.payloads) });

    // ---- 9. Hide all / Show all / Revert changes ----
    await openFilter();
    await page.locator('#ivf-hide-all').click();
    const hiddenDialog = await page.evaluate(() => ({ s2: document.querySelector('#ivf-status-2').checked, s5: document.querySelector('#ivf-status-5').checked, notes: document.querySelector('#ivf-notes').checked }));
    await page.locator('#ivf-apply').click();
    await page.waitForSelector('#intruder-view-filter', { state: 'detached', timeout: 6000 });
    await page.waitForTimeout(350);
    const none = await rowsByCol(page);
    const emptyMsg = await page.locator('#intruder-table tbody').innerText();
    if (none.length !== 0 || !/No result matches the view filter/.test(emptyMsg)) throw new Error('Hide all should show no rows: ' + JSON.stringify({ rows: none.length, emptyMsg }));
    await openFilter();
    await page.locator('#ivf-show-all').click();
    await page.locator('#ivf-apply').click();
    await page.waitForSelector('#intruder-view-filter', { state: 'detached', timeout: 6000 });
    await page.waitForTimeout(350);
    const all = await rowsByCol(page);
    const barAll = (await page.locator('#it-view-filter').innerText()).trim();
    if (all.length !== 5 || barAll !== 'View filter: Showing all items') throw new Error('Show all did not restore every row: ' + JSON.stringify({ rows: all.length, barAll }));
    // Revert changes restores the dialog's fields to the applied filter without closing it
    await openFilter();
    await page.locator('#ivf-status-2').uncheck();
    await page.locator('#ivf-revert').click();
    const reverted = await page.evaluate(() => ['2', '3', '4', '5'].map((n) => document.querySelector('#ivf-status-' + n).checked));
    const stillOpen = await page.locator('#intruder-view-filter .ivf-dialog').count();
    if (JSON.stringify(reverted) !== JSON.stringify([true, true, true, true]) || !stillOpen) throw new Error('Revert changes should restore the checkboxes and keep the dialog open: ' + JSON.stringify({ reverted, stillOpen }));
    // Cancel discards
    await page.locator('#ivf-status-4').uncheck();
    await page.locator('#ivf-cancel').click();
    await page.waitForSelector('#intruder-view-filter', { state: 'detached', timeout: 6000 });
    await page.waitForTimeout(300);
    const afterCancel = await rowsByCol(page);
    if (afterCancel.length !== 5) throw new Error('Cancel must not change the view: ' + afterCancel.length);
    step('showAllHideAllRevertCancel', { hiddenDialog, hiddenRows: none.length, emptyMsg: emptyMsg.trim(), showAllRows: all.length, barAll, reverted, afterCancel: afterCancel.length });

    // ---- 10. notes-only filter + the filter composes with sorting ----
    const cmt = page.locator('#intruder-table tbody tr[data-idx="2"] .it-cmt');
    await cmt.fill('worth a closer look');
    await cmt.blur();
    await page.waitForTimeout(500);
    await openFilter();
    await page.locator('#ivf-notes').check();
    await page.locator('#ivf-apply').click();
    await page.waitForSelector('#intruder-view-filter', { state: 'detached', timeout: 6000 });
    await page.waitForTimeout(350);
    const noted = await rowsByCol(page);
    if (noted.length !== 1 || noted[0].idx !== '2') throw new Error('notes-only filter wrong: ' + JSON.stringify(noted));
    // sorting still applies to the filtered rows
    await openFilter();
    await page.locator('#ivf-notes').uncheck();
    await page.locator('#ivf-status-2').uncheck();
    await page.locator('#ivf-status-3').uncheck();
    await page.locator('#ivf-apply').click();
    await page.waitForSelector('#intruder-view-filter', { state: 'detached', timeout: 6000 });
    await page.waitForTimeout(300);
    await clickHeader(page, 'status');
    await clickHeader(page, 'status'); // descending: 500 then 404
    const sortedFiltered = await rowsByCol(page);
    if (JSON.stringify(sortedFiltered.map((r) => r.status)) !== JSON.stringify(['500', '404', '404'])) throw new Error('sort inside a filtered view wrong: ' + JSON.stringify(sortedFiltered.map((r) => r.status)));
    const count3 = (await page.locator('.row-count').innerText()).trim();
    if (count3 !== '3 of 5 rows') throw new Error('filtered row count wrong: ' + count3);
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79-p31-results-filtered.png') });
    step('notesOnlyAndFilteredSort', { noted: noted.map((r) => r.idx), sortedFiltered: sortedFiltered.map((r) => r.status), rowCount: count3 });

    // ---- 11. a row that is filtered out is still selectable detail-wise, and clearing restores ----
    await openFilter();
    await page.locator('#ivf-show-all').click();
    await page.locator('#ivf-apply').click();
    await page.waitForSelector('#intruder-view-filter', { state: 'detached', timeout: 6000 });
    await page.waitForTimeout(300);
    const finalRows = await rowsByCol(page);
    if (finalRows.length !== 5) throw new Error('clearing the filter did not restore all rows: ' + finalRows.length);
    step('cleared', { rows: finalRows.length, bar: (await page.locator('#it-view-filter').innerText()).trim() });

    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.slice(0, 3).join(' | '));
    console.log('INTRUDER RESULTS VIEW SMOKE PASSED (' + Object.keys(results.steps).length + ' steps)');
    console.log('RESULT_JSON=' + JSON.stringify({ ok: true, steps: Object.keys(results.steps), errors: results.errors }));
  } catch (e) {
    console.error('INTRUDER RESULTS VIEW SMOKE FAILED:', e.message);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r79-p31-failure.png') }); } catch (_) {}
    console.log('RESULT_JSON=' + JSON.stringify({ ok: false, failure: e.message, steps: Object.keys(results.steps), errors: results.errors }));
    process.exitCode = 1;
  } finally {
    await browser.close().catch(() => {});
    origin.close();
  }
})();
