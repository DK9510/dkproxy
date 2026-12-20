// R60 smoke (new feature only) — Repeater response diff (Burp: diff icon above the response →
// against the previous response / against the first response):
//   Diff… toolbar button enabled once a tab has ≥2 responses; modal shows line-level diff between
//   the current response body and the baseline (previous / first); added/removed/unchanged counts
//   and rows; mode switch; history-view comparisons; Esc/overlay/Close; identical-bodies state.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.R60_ORIGIN_PORT || 19671);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(300); }
async function setReq(page, target, pathAndQuery) {
  const ta = page.locator('#rp-grid textarea.msg-textarea').first();
  await ta.waitFor({ timeout: 8000 });
  await ta.fill(`GET ${pathAndQuery} HTTP/1.1\nHost: ${target}\n\n`);
  await page.waitForTimeout(300);
}
async function sendAndWait(page) {
  await page.locator('#rp-send').click();
  await page.waitForFunction(() => { const t = document.querySelector('#rp-status')?.textContent || ''; return /\d{3}/.test(t) && !/Sending/.test(t); }, null, { timeout: 12000 });
  await page.waitForTimeout(450);
}
async function diffInfo(page) {
  return page.evaluate(() => {
    const root = document.querySelector('#rp-diff-root');
    if (!root) return null;
    return {
      stats: (document.querySelector('#rp-diff-stats')?.innerText || '').replace(/\s+/g, ' ').trim(),
      sub: (document.querySelector('#rp-diff-sub')?.innerText || '').replace(/\s+/g, ' ').trim(),
      mode: document.querySelector('#rp-diff-mode')?.value || '',
      adds: Array.from(root.querySelectorAll('.dl-row.dl-add .dl-text')).map((e) => e.textContent),
      dels: Array.from(root.querySelectorAll('.dl-row.dl-del .dl-text')).map((e) => e.textContent),
      sames: Array.from(root.querySelectorAll('.dl-row.dl-same .dl-text')).map((e) => e.textContent),
      identical: !!root.querySelector('.rp-diff-identical'),
    };
  });
}
async function openDiff(page) {
  await page.waitForFunction(() => { const b = document.querySelector('#rp-diff-open'); return b && !b.disabled; }, null, { timeout: 8000 });
  await page.locator('#rp-diff-open').click();
  await page.waitForSelector('#rp-diff-root .rp-diff-modal', { timeout: 6000 });
  await page.waitForTimeout(250);
}
(async () => {
  let counter = 0;
  const origin = http.createServer((req, res) => {
    if (req.url.startsWith('/counter')) {
      counter++;
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(`line one\nline two\nvalue=${counter}\nline four`);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('constant body\nsecond line');
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  const page = await context.newPage();
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'r60-' + Date.now();
  const HOST = `127.0.0.1:${ORIGIN_PORT}`;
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
    await page.waitForSelector('#rp-diff-open', { timeout: 10000 });
    if (!(await page.locator('#rp-diff-open').isDisabled())) throw new Error('Diff should be disabled with no responses');
    step('initialDisabled', { diffDisabled: true });

    // 1) two responses → Diff enabled; prev diff = value 1 → 2
    await setReq(page, HOST, '/counter');
    await sendAndWait(page);
    if (!(await page.locator('#rp-diff-open').isDisabled())) throw new Error('Diff should still be disabled after only one response');
    await sendAndWait(page);
    await page.waitForFunction(() => { const b = document.querySelector('#rp-diff-open'); return b && !b.disabled; }, null, { timeout: 8000 });
    await openDiff(page);
    let d = await diffInfo(page);
    if (d.mode !== 'prev') throw new Error('default diff mode should be prev: ' + d.mode);
    if (!/\+1 added/.test(d.stats) || !/1 removed/.test(d.stats)) throw new Error('diff stats wrong (expected +1 / −1): ' + d.stats);
    if (JSON.stringify(d.adds) !== JSON.stringify(['value=2'])) throw new Error('added rows wrong: ' + JSON.stringify(d.adds));
    if (JSON.stringify(d.dels) !== JSON.stringify(['value=1'])) throw new Error('removed rows wrong: ' + JSON.stringify(d.dels));
    for (const same of ['line one', 'line two', 'line four']) if (!d.sames.includes(same)) throw new Error('unchanged line missing: ' + same + ' in ' + JSON.stringify(d.sames));
    if (!/Baseline: previous response/.test(d.sub) || !/Current/.test(d.sub) || !/status 200/.test(d.sub)) throw new Error('diff subtitle wrong: ' + d.sub);
    await page.screenshot({ path: path.join(SHOT_DIR, 'r60-repeater-response-diff.png') });
    step('previousDiffTwoResponses', { stats: d.stats, added: d.adds, removed: d.dels, unchanged: d.sames.length, sub: d.sub.slice(0, 150) });

    // 2) switch to first (same baseline with only two responses) then Esc closes
    await page.locator('#rp-diff-mode').selectOption('first');
    await page.waitForFunction(() => /Baseline: first response/.test(document.querySelector('#rp-diff-sub')?.innerText || ''), null, { timeout: 5000 });
    d = await diffInfo(page);
    if (JSON.stringify(d.adds) !== JSON.stringify(['value=2']) || JSON.stringify(d.dels) !== JSON.stringify(['value=1'])) throw new Error('first-vs-current diff wrong with two responses: ' + JSON.stringify(d));
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.getElementById('rp-diff-root'), null, { timeout: 5000 });
    step('modeSwitchAndEscape', { firstBaseline: 'value=1 → value=2', escClosed: true });

    // 3) third response: prev = 2→3, first = 1→3
    await sendAndWait(page);
    await openDiff(page);
    d = await diffInfo(page);
    if (JSON.stringify(d.adds) !== JSON.stringify(['value=3']) || JSON.stringify(d.dels) !== JSON.stringify(['value=2'])) throw new Error('prev diff with 3 responses wrong: ' + JSON.stringify(d));
    await page.locator('#rp-diff-mode').selectOption('first');
    await page.waitForFunction(() => /Baseline: first response/.test(document.querySelector('#rp-diff-sub')?.innerText || ''), null, { timeout: 5000 });
    d = await diffInfo(page);
    if (JSON.stringify(d.adds) !== JSON.stringify(['value=3']) || JSON.stringify(d.dels) !== JSON.stringify(['value=1'])) throw new Error('first diff with 3 responses wrong: ' + JSON.stringify(d));
    step('threeResponsesPrevVsFirst', { prev: { added: ['value=3'], removed: ['value=2'] }, first: { added: ['value=3'], removed: ['value=1'] } });

    // close via Close button
    await page.locator('#rp-diff-close').click();
    await page.waitForFunction(() => !document.getElementById('rp-diff-root'), null, { timeout: 5000 });

    // 4) viewing an earlier response from history: diff uses the viewed response as current
    // R79 P5: the history is the numbered ▾ list (newest first); pick the 2nd newest = response #2.
    await page.keyboard.press('Escape');
    await page.locator('#rp-hist-menu').click();
    await page.waitForSelector('#rp-hist-dropdown:not([hidden])', { timeout: 5000 });
    await page.locator('#rp-hist-dropdown .rp-dd-item').nth(1).click();
    await page.waitForTimeout(500);
    await openDiff(page);
    d = await diffInfo(page);
    if (JSON.stringify(d.adds) !== JSON.stringify(['value=2']) || JSON.stringify(d.dels) !== JSON.stringify(['value=1'])) throw new Error('history-view diff wrong (viewed #2 vs previous #1): ' + JSON.stringify(d));
    // overlay mousedown closes
    await page.mouse.click(5, 5);
    await page.waitForFunction(() => !document.getElementById('rp-diff-root'), null, { timeout: 5000 });
    step('historyViewDiff', { viewed: 'response #2', baseline: 'previous #1', added: d.adds, removed: d.dels, overlayClosed: true });

    // 5) identical bodies → "no textual differences", +0 −0
    // back to the newest entry (first row of the history list)
    await page.keyboard.press('Escape');
    await page.locator('#rp-hist-menu').click();
    await page.waitForSelector('#rp-hist-dropdown:not([hidden])', { timeout: 5000 });
    await page.locator('#rp-hist-dropdown .rp-dd-item').first().click();
    await page.waitForTimeout(450);
    await setReq(page, HOST, '/constant');
    await sendAndWait(page);
    await sendAndWait(page);
    await openDiff(page);
    d = await diffInfo(page);
    if (!/\+0 added/.test(d.stats) || !/0 removed/.test(d.stats)) throw new Error('identical diff stats should be +0 / −0: ' + d.stats);
    if (!d.identical) throw new Error('identical bodies should show the identical callout');
    if (d.adds.length || d.dels.length) throw new Error('identical bodies should have no add/del rows');
    await page.locator('#rp-diff-close').click();
    await page.waitForFunction(() => !document.getElementById('rp-diff-root'), null, { timeout: 5000 });
    step('identicalBodies', { stats: d.stats, identicalCallout: true, added: 0, removed: 0 });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R60 SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r60-failure.png') }); } catch (_) {}
  } finally { await context.close(); await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'r60-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
