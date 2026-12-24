// R79 P46 smoke — Burp's Inspector rail in HTTP history (plan items T5 / H9): the five section
// headers in Burp's order with real item counts, the Protocol row, the Inspector | Notes tabs with
// the flow's note editor, the gear popup (hide/show sections persisted, expand/collapse all) and the
// rail collapse / reopen.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __dlg = require('./lib/app-dialog.cjs');
const fs = require('fs');
const http = require('http');
const net = require('net');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('OK ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(300); }
async function openHistory(page) {
  await nav(page, 'proxy');
  const sub = page.locator('.subtab[data-sub="history"]');
  if (await sub.count()) await sub.click();
  await page.waitForSelector('#history-table tbody tr', { timeout: 10000 });
  await page.waitForTimeout(500);
}
// one raw HTTP request through the proxy, with exactly the headers given
function rawThroughProxy(proxyAddr, hostPort, path, extraHeaders) {
  return new Promise((res, rej) => {
    const [h, p] = proxyAddr.split(':');
    const s = net.connect(Number(p), h, () => {
      s.write(`GET http://${hostPort}${path} HTTP/1.1\r\nHost: ${hostPort}\r\n${extraHeaders.join('\r\n')}\r\nConnection: close\r\n\r\n`);
    });
    let b = ''; s.setEncoding('utf8');
    s.setTimeout(9000, () => s.destroy(new Error('proxy request timeout')));
    s.on('data', (c) => { b += c; }); s.on('end', () => res(b)); s.on('error', rej);
  });
}
(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  const page = await context.newPage();
  await __dlg.install(page);
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'insp-' + Date.now();
  let origin = null;
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(700);
    const proxyAddr = (await page.locator('#proxy-addr-text').innerText()).trim();
    if (!/^127\.0\.0\.1:\d+$/.test(proxyAddr)) throw new Error('proxy address not available: ' + proxyAddr);

    origin = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Resp-A': 'one', 'X-Resp-B': 'two' });
      if (req.url.startsWith('/insp')) res.end('inspector-ok');
      else if (req.url.startsWith('/insp2')) res.end('inspector-ok-2');
      else res.end('other');
    });
    await new Promise((r) => origin.listen(0, '127.0.0.1', r));
    const hostPort = `127.0.0.1:${origin.address().port}`;

    // 1. capture two flows with known shapes: 5 request headers, 2 query params, 2 cookies
    await rawThroughProxy(proxyAddr, hostPort, '/insp?alpha=1&beta=2', ['Cookie: sid=abc; theme=dark', 'X-One: 1', 'X-Two: 2']);
    await rawThroughProxy(proxyAddr, hostPort, '/insp2?only=1', ['Cookie: sid=abc']);
    await openHistory(page);
    const row = page.locator('#history-table tbody tr').filter({ hasText: '/insp?alpha=1' }).first();
    if (!(await row.count())) throw new Error('captured /insp request is not in HTTP history');
    await row.click();
    await page.waitForSelector('#flow-inspector', { timeout: 8000 });
    await page.waitForTimeout(400);

    // 2. Burp's five sections, in Burp's order, and no "Response attributes" section
    const titles = await page.locator('#flow-inspector .insp-section > summary .insp-sec-title').allInnerTexts();
    const want = ['Request attributes', 'Request query parameters', 'Request cookies', 'Request headers', 'Response headers'];
    if (JSON.stringify(titles.map((t) => t.trim())) !== JSON.stringify(want)) throw new Error('Inspector sections wrong: ' + JSON.stringify(titles));
    if ((await page.locator('#flow-inspector').innerText()).includes('Response attributes')) throw new Error('the old Response attributes section must be gone (Burp has no such section)');
    step('sectionsInBurpOrder', { titles: titles.map((t) => t.trim()) });

    // 3. the counts are the real item counts
    const counts = {};
    for (const key of ['request-attributes', 'request-query', 'request-cookies', 'request-headers', 'response-headers']) {
      const sec = page.locator(`#flow-inspector details[data-insp-sec="${key}"]`);
      const badge = (await sec.locator('.insp-count').innerText()).trim();
      const rows = await sec.locator('.insp-table tr').count();
      if (String(rows) !== badge) throw new Error(`${key}: count badge ${badge} does not match ${rows} table rows`);
      counts[key] = rows;
    }
    // The request we sent had Host, Cookie, X-One, X-Two and Connection. The proxy stores Host in the
    // request attributes (not as a header) and drops the hop-by-hop Connection header, so the captured
    // request headers are exactly Cookie, X-One, X-Two = 3 — with 2 query params and 2 cookies.
    if (counts['request-query'] !== 2 || counts['request-cookies'] !== 2 || counts['request-headers'] !== 3) {
      throw new Error('counts do not match the sent request: ' + JSON.stringify(counts));
    }
    if (counts['response-headers'] < 4) throw new Error('response headers count too low: ' + counts['response-headers']);
    step('sectionCounts', counts);

    // 4. the Protocol row lives in Request attributes (H9), with the captured protocol + target IP
    const attrs = await page.locator('#flow-inspector details[data-insp-sec="request-attributes"] .insp-table').innerText();
    if (!/\bProtocol\b/.test(attrs) || !/HTTP\/1\.1/.test(attrs)) throw new Error('Request attributes has no Protocol row: ' + attrs.replace(/\n/g, ' | '));
    if (!/Target IP/.test(attrs) || !/127\.0\.0\.1/.test(attrs)) throw new Error('Request attributes has no Target IP row: ' + attrs.replace(/\n/g, ' | '));
    if (!/Method/.test(attrs) || !/GET/.test(attrs)) throw new Error('Request attributes has no Method row');
    step('attributesDetail', { protocolRow: true, targetIP: '127.0.0.1' });

    // 5. the cookies / query rows carry the real values
    const cookieText = String(await page.locator('#flow-inspector details[data-insp-sec="request-cookies"] .insp-table').textContent());
    if (!/sid/.test(cookieText) || !/theme/.test(cookieText) || !/dark/.test(cookieText)) throw new Error('cookie rows wrong: ' + cookieText);
    const queryText = String(await page.locator('#flow-inspector details[data-insp-sec="request-query"] .insp-table').textContent());
    if (!/alpha/.test(queryText) || !/beta/.test(queryText)) throw new Error('query rows wrong: ' + queryText);
    const reqHdrText = String(await page.locator('#flow-inspector details[data-insp-sec="request-headers"] .insp-table').textContent());
    if (!/X-One/.test(reqHdrText) || !/X-Two/.test(reqHdrText)) throw new Error('request header rows wrong: ' + reqHdrText);
    const respHdrText = String(await page.locator('#flow-inspector details[data-insp-sec="response-headers"] .insp-table').textContent());
    if (!/X-Resp-A/.test(respHdrText) || !/X-Resp-B/.test(respHdrText)) throw new Error('response header rows wrong: ' + respHdrText);
    step('sectionContent', { cookies: 2, query: 2, reqHeaders: 3 });

    // 6. Notes tab: the rail switches to the note editor; saving writes the note + highlight to the flow
    await page.locator('#hd-insp-tab-notes').click();
    await page.waitForSelector('#hd-note', { state: 'visible', timeout: 6000 });
    if (await page.locator('#flow-inspector .insp-pane[data-insp-pane="inspector"]').isVisible()) throw new Error('the Inspector pane should be hidden while Notes is selected');
    await page.locator('#hd-note').fill('inspector rail note');
    await page.locator('#hd-highlight').selectOption('green');
    await page.locator('#hd-save-meta').click();
    await page.waitForFunction(() => /Saved/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 8000 });
    await page.waitForTimeout(700);
    const rowText = await row.innerText();
    if (!/inspector rail note/.test(rowText)) throw new Error('saved note is not in the history row: ' + rowText);
    if (!(await row.evaluate((e) => e.className)).includes('hl-row-green')) throw new Error('saved highlight is not on the history row');
    step('notesTabSave', { note: 'inspector rail note', highlight: 'green' });

    // 7. back to the Inspector tab, the sections are there again
    await page.locator('#hd-insp-tab-inspector').click();
    await page.waitForTimeout(200);
    if (!(await page.locator('#flow-inspector details[data-insp-sec="request-headers"]').isVisible())) throw new Error('Inspector pane should be visible after switching back');

    // 8. gear: hide "Response headers" → the section disappears and the choice persists
    await page.locator('#hd-insp-gear').click();
    await page.waitForSelector('#hd-insp-gear-pop', { state: 'visible', timeout: 4000 });
    const gearChecks = await page.locator('#hd-insp-gear-pop input[data-insp-show]').count();
    if (gearChecks !== 5) throw new Error('gear popup should list the 5 sections, got ' + gearChecks);
    await page.locator('#hd-insp-gear-pop input[data-insp-show="response-headers"]').uncheck();
    await page.waitForTimeout(200);
    if (await page.locator('#flow-inspector details[data-insp-sec="response-headers"]').isVisible()) throw new Error('unchecking a section in the gear popup must hide it');
    await page.locator('#proxy-table, #history-table').first().click({ position: { x: 5, y: 5 } }).catch(() => {});
    await nav(page, 'target');
    await openHistory(page);
    await page.locator('#history-table tbody tr').filter({ hasText: '/insp?alpha=1' }).first().click();
    await page.waitForSelector('#flow-inspector', { timeout: 8000 });
    await page.waitForTimeout(400);
    if (await page.locator('#flow-inspector details[data-insp-sec="response-headers"]').isVisible()) throw new Error('the hidden section should stay hidden after re-selecting the flow');
    const remaining = await page.locator('#flow-inspector .insp-section:visible > summary .insp-sec-title').allInnerTexts();
    if (remaining.length !== 4) throw new Error('4 sections should be shown once one is hidden, got ' + JSON.stringify(remaining));
    // put it back
    await page.locator('#hd-insp-gear').click();
    await page.locator('#hd-insp-gear-pop input[data-insp-show="response-headers"]').check();
    await page.waitForTimeout(200);
    if (!(await page.locator('#flow-inspector details[data-insp-sec="response-headers"]').isVisible())) throw new Error('re-checking the section must show it again');
    step('gearHideShow', { listed: gearChecks, hiddenThenShown: 'response-headers' });

    // 9. Expand all / Collapse all
    await page.locator('#hd-insp-gear-pop [data-insp-act="collapse"]').click();
    await page.waitForTimeout(150);
    const openAfterCollapse = await page.locator('#flow-inspector details[data-insp-sec][open]').count();
    if (openAfterCollapse !== 0) throw new Error('Collapse all left ' + openAfterCollapse + ' section(s) open');
    await page.locator('#hd-insp-gear-pop [data-insp-act="expand"]').click();
    await page.waitForTimeout(150);
    const openAfterExpand = await page.locator('#flow-inspector details[data-insp-sec][open]').count();
    if (openAfterExpand !== 5) throw new Error('Expand all opened ' + openAfterExpand + ' of 5 sections');
    step('expandCollapseAll', { closed: openAfterCollapse, opened: openAfterExpand });

    // 10. the rail collapses to a thin reopen strip and comes back
    await page.locator('#hd-insp-collapse').click();
    await page.waitForSelector('#hd-insp-reopen', { timeout: 6000 });
    if (await page.locator('#flow-inspector').count()) throw new Error('the rail should be gone after collapsing it');
    await page.waitForTimeout(300);
    await page.locator('#hd-insp-reopen').click();
    await page.waitForSelector('#flow-inspector', { timeout: 6000 });
    await page.waitForTimeout(300);
    if (!(await page.locator('#hd-insp-tab-inspector').count())) throw new Error('reopen should show the Inspector rail again');
    step('collapseReopen', { collapsed: true, reopened: true });

    // 11. the editors still render next to the rail (no regression in the detail layout)
    if ((await page.locator('#hd-grid .msg-head').count()) !== 2) throw new Error('Request/Response editors missing beside the rail');
    if (!/Protocol|Request attributes/.test(await page.locator('#flow-inspector').innerText())) throw new Error('the reopened rail lost its sections');
    results.ok = results.errors.length === 0;
  } catch (e) {
    results.ok = false; results.error = String(e && e.stack || e); console.error('INSPECTOR RAIL SMOKE FAILED: ' + e);
  } finally {
    try { await page.screenshot({ path: SHOT_DIR + '/r79p46-inspector-rail.png', fullPage: false }); } catch (_) {}
    if (origin) try { origin.close(); } catch (_) {}
    await browser.close();
    console.log('RESULT_JSON ' + JSON.stringify(results));
    process.exit(results.ok ? 0 : 1);
  }
})();
