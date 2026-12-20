// Locator smoke: text/regex/match-case/invert/validation, Comments/Scripts/References/
// Parameters extraction, detail matches, open flow in Proxy history, state preserved on return.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.ORIGIN_PORT || 19335);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(250); }
function sendViaProxy(proxy, target, method = 'GET', body = '', headers = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(target);
    const req = http.request({ host: proxy.host, port: proxy.port, method, path: target, headers: { Host: u.host, Connection: 'close', ...headers, ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}) }, timeout: 10000 }, (res) => {
      let b = ''; res.on('data', (d) => b += d); res.on('end', () => resolve({ status: res.statusCode, body: b }));
    });
    req.on('error', reject); req.setTimeout(10000, () => req.destroy(new Error('timeout'))); req.end(body || '');
  });
}
(async () => {
  const html = `<html><!-- needle-comment --><script src="/assets/app.js"></script><script>var marker = "needle_inline"; // line-comment-here\n</script><a href="/admin/panel">Admin</a><form action="/submit"></form><style>body{background:url('/img/bg.png')}</style><p>UNIQUE_BODY_NEEDLE_42</p></html>`;
  const origin = http.createServer((req, res) => {
    if (req.url.startsWith('/api/login')) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(html); return; }
    if (req.url.startsWith('/public/hello')) { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('hello public needle'); return; }
    res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('nothing special');
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'locator-' + Date.now();
  const rows = async () => page.locator('#loc-table tbody tr').count();
  const setText = async (text) => { await page.locator('#loc-text').fill(text); };
  const search = async () => { await page.locator('#loc-search').click(); };
  const waitRows = async (n) => page.waitForFunction((want) => document.querySelectorAll('#loc-table tbody tr').length === want, n, { timeout: 10000 });
  const status = async () => (await page.locator('#loc-status').innerText()).replace(/\s+/g, ' ');
  const detail = async () => (await page.locator('#loc-detail').innerText()).replace(/\s+/g, ' ');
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
    await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/api/login?user=alice&role=admin`, 'POST', '{"username":"bob","token":"tok_9f2a"}', { 'Content-Type': 'application/json', 'X-Debug': 'LOCATOR_SECRET_77', Cookie: 'sid=alpha; theme=dark' });
    await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/public/hello`);
    await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/plain`);
    await page.waitForTimeout(700);

    await nav(page, 'locator');
    await page.waitForSelector('#locator-wrap', { timeout: 10000 });
    if (!(await page.locator('#locator-wrap').count()) || !(await page.locator('#nav-tabs .nav-tab.active').innerText()).includes('Locator')) throw new Error('Locator workspace missing');
    if (await page.locator('#loc-type').inputValue() !== 'text') throw new Error('default Locator type should be text');
    // R79 LO2 / LO10: Burp's criteria block — bold type heading, helper sentence, inline .*/Aa toggles,
    // placeholder 'Text to search for', Watch left of Search and no Clear button.
    const locCrit = {
      title: (await page.locator('#loc-crit-title').innerText()).trim(),
      help: (await page.locator('#loc-crit-help').innerText()).trim(),
      placeholder: await page.locator('#loc-text').getAttribute('placeholder'),
      toggles: (await page.locator('.loc-toggle').allInnerTexts()).map((x) => x.trim()),
      buttons: await page.locator('.locator-search-row .btn').evaluateAll((els) => els.filter((e) => !e.hidden).map((e) => e.textContent.trim())),
      clearButtons: await page.locator('#loc-clear').count(),
    };
    if (locCrit.title !== 'Text') throw new Error('criteria heading wrong: ' + locCrit.title);
    if (locCrit.help !== 'Lists items whose requests, responses or notes contain your text.') throw new Error('criteria helper wrong: ' + locCrit.help);
    if (locCrit.placeholder !== 'Text to search for') throw new Error('search placeholder wrong: ' + locCrit.placeholder);
    if (locCrit.toggles.join('|') !== '.*|Aa') throw new Error('inline toggles wrong: ' + locCrit.toggles.join('|'));
    if (locCrit.buttons.slice(0, 2).join('|') !== 'Watch|Search') throw new Error('Search/Watch order wrong: ' + locCrit.buttons.join('|'));
    if (locCrit.clearButtons !== 0) throw new Error('Clear button should be gone');
    step('locatorCriteriaBurp', locCrit);
    if (await page.locator('#loc-hits .collab-empty').count() !== 1) throw new Error('initial Locator empty state missing');
    // R79 LO9: no paragraph under the form — the per-type explanation is the criteria helper's tooltip.
    if (await page.locator('#loc-hint').count() !== 0) throw new Error('the old helper paragraph should be gone');
    if (!((await page.locator('#loc-crit-help').getAttribute('title')) || '').includes('Searches the selected parts')) throw new Error('text help tooltip missing');
    if ((await page.locator('#loc-status').innerText()).trim() !== '') throw new Error('the idle Ready line should be gone');
    const partsDisabledInText = await page.locator('#loc-reqh').isDisabled();
    if (partsDisabledInText) throw new Error('parts should be enabled in Text mode');
    step('layout', { heading: 'Locator', defaultType: 'text', emptyState: true });

    // ---- text search across all default parts: "needle" hits flow1 (several matches) + flow2 ----
    await setText('needle');
    await search();
    await waitRows(2);
    const st1 = await status();
    if (!st1.includes('2 hits') || !st1.includes('3 flows scanned')) throw new Error('text search status wrong: ' + st1);
    const locHeaders = (await page.locator('#loc-table thead th').allInnerTexts()).map((x) => x.trim());
    if (locHeaders.join('|') !== 'Source|Host|URL|Status code|Length|Matches|Match|Time requested') throw new Error('Locator columns drifted from Burp: ' + locHeaders.join('|'));
    step('locatorColumnsBurp', { headers: locHeaders });
    const t1 = (await page.locator('#loc-table tbody').innerText()).replace(/\s+/g, ' ');
    if (!t1.includes('/api/login?user=alice&role=admin') || !t1.includes('/public/hello')) throw new Error('text search rows wrong: ' + t1.slice(0, 300));
    await page.locator('#loc-table tbody tr').filter({ hasText: '/api/login' }).click();
    await page.waitForFunction(() => (document.querySelector('#loc-detail')?.innerText || '').includes('needle-comment'), null, { timeout: 6000 });
    const d1 = await detail();
    if (!d1.includes('needle-comment') || !d1.includes('UNIQUE_BODY_NEEDLE_42') || !d1.includes('Open flow')) throw new Error('text detail missing matches: ' + d1.slice(0, 400));
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(SHOT_DIR, '59-locator.png') });
    step('textSearch', { status: st1, rows: 2, detailHasCommentAndBody: true });

    // ---- match case + regex + invalid regex + invert ----
    await page.locator('#loc-case').check();
    await setText('unique_body_needle');
    await search();
    await page.waitForFunction(() => (document.querySelector('#loc-hits .collab-empty')?.innerText || '').includes('No matches'), null, { timeout: 8000 });
    if (await page.locator('#loc-table thead th').count() !== 8) throw new Error('Locator header should stay rendered with zero hits');
    if (await page.locator('#loc-table tbody tr').count() !== 0) throw new Error('zero-hit Locator search should render no rows');
    const zeroSt = await status();
    if (!zeroSt.includes('0 hits')) throw new Error('match-case zero status wrong: ' + zeroSt);
    await page.locator('#loc-case').uncheck();
    await page.locator('#loc-regex').check();
    await setText('UNIQUE_BODY_NEEDLE_\\d+');
    await search();
    await waitRows(1);
    if (!(await detail()).includes('UNIQUE_BODY_NEEDLE_42')) throw new Error('regex search detail wrong');
    await page.locator('#loc-regex').uncheck();
    await page.locator('#loc-regex').check();
    await setText('[');
    await search();
    await page.waitForFunction(() => (document.querySelector('#loc-hits .seq-error')?.innerText || '').includes('Invalid regular expression'), null, { timeout: 8000 });
    const errText = (await page.locator('#loc-hits').innerText()).replace(/\s+/g, ' ');
    if (!errText.includes('Search could not run')) throw new Error('regex error panel missing');
    await page.locator('#loc-regex').uncheck();
    await page.locator('#loc-invert').check();
    await setText('hello');
    await search();
    await waitRows(2);
    const invRows = (await page.locator('#loc-table tbody').innerText()).replace(/\s+/g, ' ');
    if (invRows.includes('/public/hello') || !invRows.includes('/api/login')) throw new Error('invert should exclude hello flow and keep other 2: ' + invRows.slice(0, 240));
    await page.locator('#loc-invert').uncheck();
    step('caseRegexInvert', { matchCaseZero: zeroSt, regexHit: 'UNIQUE_BODY_NEEDLE_42', invalidRegexError: true, invertRows: 2 });

    // ---- helper: switch extraction mode and search ----
    const setType = async (type) => { await page.locator('#loc-type').selectOption(type); await page.waitForTimeout(250); };
    // Comments
    await setType('comments');
    if (!(await page.locator('#loc-reqh').isDisabled())) throw new Error('parts should be disabled in Comments mode');
    if (!((await page.locator('#loc-crit-help').getAttribute('title')) || '').includes('HTML <!-- -->')) throw new Error('comments help tooltip missing');
    await setText('needle');
    await search();
    await waitRows(1);
    const cRow = (await page.locator('#loc-table tbody').innerText()).replace(/\s+/g, ' ');
    const cDet = await detail();
    if (!cRow.includes('HTML comment: needle-comment') || !cDet.includes('needle-comment') || !cDet.includes('Extracted comments')) throw new Error('comments detail wrong: row=' + cRow.slice(0, 200) + ' detail=' + cDet.slice(0, 300));
    await setText('line-comment');
    await search();
    await waitRows(1);
    await page.waitForFunction(() => (document.querySelector('#loc-detail')?.innerText || '').includes('line-comment-here'), null, { timeout: 6000 });
    if (!(await detail()).includes('Extracted comments')) throw new Error('line comment detail wrong');
    // Scripts: external then inline
    await setType('scripts');
    await setText('app.js');
    await search();
    await waitRows(1);
    const sRow = (await page.locator('#loc-table tbody').innerText()).replace(/\s+/g, ' ');
    const s1 = await detail();
    if (!sRow.includes('External script: /assets/app.js') || !s1.includes('/assets/app.js') || !s1.includes('Extracted scripts')) throw new Error('scripts external wrong: row=' + sRow.slice(0, 200) + ' detail=' + s1.slice(0, 300));
    await setText('needle_inline');
    await search();
    await page.waitForFunction(() => (document.querySelector('#loc-table tbody')?.innerText || '').includes('Inline script:'), null, { timeout: 8000 });
    const s2Row = (await page.locator('#loc-table tbody').innerText()).replace(/\s+/g, ' ');
    const s2 = await detail();
    if (!s2Row.includes('Inline script:') || !s2.includes('var marker = "needle_inline"')) throw new Error('scripts inline wrong: row=' + s2Row.slice(0, 200) + ' detail=' + s2.slice(0, 300));
    // References
    await setType('references');
    await setText('admin');
    await search();
    await waitRows(1);
    if (!(await page.locator('#loc-detail').innerText()).includes('/admin/panel')) throw new Error('references admin wrong');
    await setText('');
    await search();
    await page.waitForFunction(() => document.querySelectorAll('#loc-table tbody tr').length === 1 && document.querySelector('#loc-detail') && document.querySelectorAll('.loc-match').length >= 4, null, { timeout: 10000 });
    const refDetail = await detail();
    for (const want of ['/assets/app.js', '/admin/panel', '/submit', '/img/bg.png']) if (!refDetail.includes(want)) throw new Error('references empty search missing ' + want + ': ' + refDetail.slice(0, 400));
    // Parameters
    await setType('parameters');
    await setText('token');
    await search();
    await waitRows(1);
    const pDet = await detail();
    if (!pDet.includes('token=tok_9f2a') || !pDet.includes('Extracted parameters')) throw new Error('parameters token detail wrong: ' + pDet.slice(0, 400));
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(SHOT_DIR, '60-locator-parameters.png') });
    await setText('sid');
    await search();
    await page.waitForFunction(() => (document.querySelector('#loc-detail')?.innerText || '').includes('sid=alpha'), null, { timeout: 8000 });
    if (!(await page.locator('#loc-table tbody').innerText()).includes('/api/login')) throw new Error('parameters sid row wrong');
    const p2 = await detail();
    if (!p2.includes('sid=alpha')) throw new Error('parameters cookie matches wrong: ' + p2.slice(0, 300));
    await setText('role');
    await search();
    await page.waitForFunction(() => (document.querySelector('#loc-detail')?.innerText || '').includes('role=admin'), null, { timeout: 8000 });
    step('extractionModes', { comments: 'needle-comment + line-comment-here', externalScript: '/assets/app.js', inlineScript: true, references: ['/assets/app.js', '/admin/panel', '/submit', '/img/bg.png'], parameters: ['token=tok_9f2a', 'Cookie: sid=alpha', 'role=admin'] });

    // ---- open flow in Proxy history ----
    const before = await detail();
    if (!before.includes('role=admin')) throw new Error('role search detail missing before open');
    await page.locator('#loc-open-flow').click();
    await page.waitForFunction(() => document.querySelector('#nav-tabs .nav-tab.active')?.dataset.tab === 'proxy' && document.querySelector('.subtab.active')?.dataset.sub === 'history', null, { timeout: 8000 });
    await page.waitForSelector('#history-table tbody tr.selected', { timeout: 8000 });
    const selUrl = (await page.locator('#history-table tbody tr.selected').innerText()).replace(/\s+/g, ' ');
    if (!selUrl.includes('/api/login')) throw new Error('opened flow wrong: ' + selUrl.slice(0, 200));
    await nav(page, 'locator');
    await page.waitForSelector('#locator-wrap', { timeout: 8000 });
    await page.waitForFunction(() => (document.querySelector('#loc-status')?.innerText || '').includes('1 hit') && document.querySelectorAll('#loc-table tbody tr').length === 1, null, { timeout: 8000 });
    if (!(await page.locator('#loc-type').inputValue()).includes('parameters')) throw new Error('Locator state not preserved on return');
    step('openFlow', { selectedHistoryFlow: selUrl.slice(0, 100), locatorStatePreserved: true });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('LOCATOR SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '65-locator-failure.png') }); } catch (_) {}
  } finally { await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'locator-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
