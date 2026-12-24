// R79 P47 smoke — Burp's Comparer diff pane (plan items C2 aligned diff, C5 pane footer, C7 no pane
// headings): line-number gutters, -/+ markers, red/green bands, inline token highlight, horizontal
// scroll, the footer's prev/next arrows, Search with a highlight count, "N differences" and the
// Only in L / Only in R chips.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const fs = require('fs');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('OK ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(300); }
(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'cmp-diff-' + Date.now();
  const A = ['header: ok', 'user=alice', 'role=viewer', 'same line', 'tail-A', 'only-left-line'].join('\n');
  const B = ['header: ok', 'user=bob', 'role=editor', 'same line', 'tail-B'].join('\n');
  const rowKinds = async () => page.locator('#cmp-aligned tbody tr').evaluateAll((trs) => trs.map((tr) => tr.dataset.cmpKind));
  const rowCount = async () => page.locator('#cmp-aligned tbody tr').count();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(650);
    await nav(page, 'comparer');
    await page.waitForSelector('#cmp-left', { timeout: 10000 });

    // 1. C7 — the A/B input panes carry no "A — left / original" headings any more
    const labels = await page.locator('.cmp-grid .pane-label').count();
    if (labels !== 0) throw new Error('the A/B pane headings should be gone (C7), found ' + labels);
    step('noPaneHeadings', { paneLabels: labels });

    // 2. line compare → aligned diff table with the line numbers, markers and bands
    await page.locator('#cmp-left').fill(A);
    await page.locator('#cmp-right').fill(B);
    await page.locator('#cmp-run').click();
    await page.waitForSelector('#cmp-aligned', { timeout: 10000 });
    await page.waitForTimeout(200);
    const kinds = await rowKinds();
    const want = ['equal', 'change', 'change', 'equal', 'change', 'delete'];
    if (JSON.stringify(kinds) !== JSON.stringify(want)) throw new Error('aligned rows wrong: ' + JSON.stringify(kinds));
    const row1 = await page.locator('#cmp-aligned tbody tr').nth(0).evaluate((tr) => ({
      ln: Array.from(tr.querySelectorAll('td.cmp-ln')).map((td) => td.textContent.trim()),
      marks: Array.from(tr.querySelectorAll('td.cmp-mark')).map((td) => td.textContent.trim()),
      cells: Array.from(tr.querySelectorAll('td.cmp-cell')).map((td) => td.className),
    }));
    if (row1.ln.join(',') !== '1,1' || row1.marks.join('') !== '') throw new Error('equal row gutters/markers wrong: ' + JSON.stringify(row1));
    const row2 = await page.locator('#cmp-aligned tbody tr').nth(1).evaluate((tr) => ({
      ln: Array.from(tr.querySelectorAll('td.cmp-ln')).map((td) => td.textContent.trim()),
      marks: Array.from(tr.querySelectorAll('td.cmp-mark')).map((td) => td.textContent.trim()),
      cells: Array.from(tr.querySelectorAll('td.cmp-cell')).map((td) => td.className),
      leftHtml: tr.querySelectorAll('td.cmp-cell')[0].innerHTML,
      rightHtml: tr.querySelectorAll('td.cmp-cell')[1].innerHTML,
    }));
    if (row2.ln.join(',') !== '2,2') throw new Error('change row line numbers wrong: ' + JSON.stringify(row2.ln));
    if (row2.marks[0] !== '−' || row2.marks[1] !== '+') throw new Error('change row markers wrong: ' + JSON.stringify(row2.marks));
    if (!/cmp-del/.test(row2.cells[0]) || !/cmp-add/.test(row2.cells[1])) throw new Error('change row bands wrong: ' + JSON.stringify(row2.cells));
    step('alignedRows', { rows: kinds.length, kinds, row1Ln: row1.ln, row2Ln: row2.ln, row2Marks: row2.marks });

    // 3. the last row is a line that exists only on the left: left number, - marker, empty right cell
    const lastRow = await page.locator('#cmp-aligned tbody tr').nth(5).evaluate((tr) => ({
      ln: Array.from(tr.querySelectorAll('td.cmp-ln')).map((td) => td.textContent.trim()),
      marks: Array.from(tr.querySelectorAll('td.cmp-mark')).map((td) => td.textContent.trim()),
      cells: Array.from(tr.querySelectorAll('td.cmp-cell')).map((td) => td.className + '|' + td.textContent),
    }));
    if (lastRow.ln[0] !== '6' || lastRow.ln[1] !== '') throw new Error('one-sided row gutters wrong: ' + JSON.stringify(lastRow.ln));
    if (lastRow.marks[0] !== '−' || lastRow.marks[1] !== '') throw new Error('one-sided row markers wrong: ' + JSON.stringify(lastRow.marks));
    if (!/cmp-empty/.test(lastRow.cells[1]) || !/only-left-line/.test(lastRow.cells[0])) throw new Error('one-sided row cells wrong: ' + JSON.stringify(lastRow.cells));
    step('oneSidedRow', { ln: lastRow.ln, marks: lastRow.marks });

    // 4. C2 — inline token highlight inside a changed line (the differing token only)
    if (!/cmp-tok-del/.test(row2.leftHtml) || !/cmp-tok-add/.test(row2.rightHtml)) throw new Error('changed line has no inline token highlight: ' + row2.leftHtml + ' | ' + row2.rightHtml);
    const tokDel = await page.locator('#cmp-aligned tbody tr').nth(1).locator('.cmp-tok-del').innerText();
    const tokAdd = await page.locator('#cmp-aligned tbody tr').nth(1).locator('.cmp-tok-add').innerText();
    if (tokDel.trim() !== 'alice' || tokAdd.trim() !== 'bob') throw new Error('inline token highlight wrong: ' + JSON.stringify({ tokDel, tokAdd }));
    const row2LeftText = await page.locator('#cmp-aligned tbody tr').nth(1).locator('td.cmp-cell').nth(0).textContent();
    if (!row2LeftText.startsWith('user=')) throw new Error('the unchanged token should stay outside the highlight: ' + row2LeftText);
    step('inlineTokenHighlight', { deleted: tokDel.trim(), added: tokAdd.trim(), prefix: 'user=' });

    // 5. C2 — horizontal scroll wrapper + the base classes the older smokes count on
    const wrap = await page.locator('#cmp-aligned-wrap').evaluate((el) => ({ overflowX: getComputedStyle(el).overflowX, overflowY: getComputedStyle(el).overflowY }));
    if (wrap.overflowX !== 'auto') throw new Error('the diff wrapper should scroll horizontally: ' + JSON.stringify(wrap));
    if (!(await page.locator('#cmp-aligned .cmp-del').count()) || !(await page.locator('#cmp-aligned .cmp-add').count())) throw new Error('cmp-del/cmp-add cells missing');
    step('scrollWrapper', wrap);

    // 6. C5 — the pane footer: counters, arrows, Search, chips
    const foot = page.locator('#cmp-diff-foot');
    if (!(await foot.isVisible())) throw new Error('the diff footer is missing');
    const diffCount = (await page.locator('#cmp-diff-count').innerText()).trim();
    const hitCount = (await page.locator('#cmp-hit-count').innerText()).trim();
    if (diffCount !== '4 difference(s)') throw new Error('difference counter wrong: ' + diffCount);
    if (hitCount !== '0 highlights') throw new Error('highlight counter should start at 0: ' + hitCount);
    if (!(await page.locator('#cmp-prev').isVisible()) || !(await page.locator('#cmp-next').isVisible())) throw new Error('prev/next arrows missing');
    step('footerCounters', { diffCount, hitCount });

    // 7. Search marks the matching rows and reports the highlight count
    await page.locator('#cmp-diff-search').fill('role');
    await page.waitForTimeout(200);
    const hitAfter = (await page.locator('#cmp-hit-count').innerText()).trim();
    const hitRows = await page.locator('#cmp-aligned tbody tr.cmp-row-hit').count();
    if (hitAfter !== '1 highlights' || hitRows !== 1) throw new Error('search should mark exactly one row: ' + JSON.stringify({ hitAfter, hitRows }));
    if ((await page.locator('#cmp-aligned tbody tr.cmp-row-hit').getAttribute('data-cmp-i')) !== '2') throw new Error('the highlighted row should be the "role=" change row');
    await page.locator('#cmp-next').click();
    await page.waitForTimeout(150);
    const cur = await page.locator('#cmp-aligned tbody tr.cmp-row-current').getAttribute('data-cmp-i');
    if (cur !== '2') throw new Error('the next arrow should jump to the highlighted row, got ' + cur);
    await page.locator('#cmp-diff-search').fill('');
    await page.waitForTimeout(200);
    if ((await page.locator('#cmp-hit-count').innerText()).trim() !== '0 highlights') throw new Error('clearing the search should reset the highlight count');
    step('searchHighlights', { query: 'role', highlights: 1, jumpedTo: cur });

    // 8. arrows cycle the differences
    await page.locator('#cmp-next').click();
    await page.waitForTimeout(120);
    const first = await page.locator('#cmp-aligned tbody tr.cmp-row-current').getAttribute('data-cmp-i');
    await page.locator('#cmp-next').click();
    await page.waitForTimeout(120);
    const second = await page.locator('#cmp-aligned tbody tr.cmp-row-current').getAttribute('data-cmp-i');
    await page.locator('#cmp-prev').click();
    await page.waitForTimeout(120);
    const back = await page.locator('#cmp-aligned tbody tr.cmp-row-current').getAttribute('data-cmp-i');
    if (first !== '1' || second !== '2' || back !== first) throw new Error('arrow navigation wrong: ' + JSON.stringify({ first, second, back }));
    step('arrowNavigation', { first, second, back });

    // 9. Only in L / Only in R chips filter the rows
    await page.locator('#cmp-chip-only-l').click();
    await page.waitForTimeout(200);
    const onlyL = await rowKinds();
    if (JSON.stringify(onlyL) !== JSON.stringify(['delete'])) throw new Error('Only in L should leave the left-only line: ' + JSON.stringify(onlyL));
    if ((await page.locator('#cmp-chip-only-l').getAttribute('aria-pressed')) !== 'true') throw new Error('Only in L chip should be pressed');
    await page.locator('#cmp-chip-only-r').click();
    await page.waitForTimeout(200);
    const both = await rowKinds();
    if (JSON.stringify(both) !== JSON.stringify(['change', 'change', 'change', 'delete'])) throw new Error('Only in L + Only in R should show the differing rows: ' + JSON.stringify(both));
    await page.locator('#cmp-chip-only-l').click();
    await page.waitForTimeout(200);
    const onlyR = await rowKinds();
    if (onlyR.length !== 0) throw new Error('Only in R alone should show no rows in this comparison: ' + JSON.stringify(onlyR));
    await page.locator('#cmp-chip-only-r').click();
    await page.waitForTimeout(200);
    const all = await rowCount();
    if (all !== 6) throw new Error('clearing the chips should restore all 6 rows, got ' + all);
    step('onlyInChips', { onlyL, both, all });

    // 10. semantic (JSON) mode goes through the same aligned renderer
    await page.locator('#cmp-mode').selectOption('semantic');
    await page.locator('#cmp-left').fill('{\n  "user": "alice",\n  "role": "viewer"\n}');
    await page.locator('#cmp-right').fill('{\n  "user": "alice",\n  "role": "admin"\n}');
    await page.locator('#cmp-run').click();
    await page.waitForSelector('#cmp-aligned', { timeout: 8000 });
    await page.waitForTimeout(200);
    const jk = await rowKinds();
    const jd = (await page.locator('#cmp-diff-count').innerText()).trim();
    const diffsInRows = jk.filter((k) => k !== 'equal').length;
    if (jd !== `${diffsInRows} difference(s)`) throw new Error('semantic mode counter does not match the rows: ' + JSON.stringify({ jd, diffsInRows }));
    if (!jk.includes('change')) throw new Error('semantic mode should show a changed row: ' + JSON.stringify(jk));
    step('semanticMode', { kinds: jk, diffCount: jd });

    results.ok = results.errors.length === 0;
  } catch (e) {
    results.ok = false; results.error = String(e && e.stack || e); console.error('COMPARER DIFF SMOKE FAILED: ' + e);
  } finally {
    try { await page.screenshot({ path: SHOT_DIR + '/r79p47-comparer-diff.png', fullPage: false }); } catch (_) {}
    await browser.close();
    console.log('RESULT_JSON ' + JSON.stringify(results));
    process.exit(results.ok ? 0 : 1);
  }
})();
