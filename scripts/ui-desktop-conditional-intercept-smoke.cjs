// R66 smoke (new feature only) — Proxy conditional interception rules:
//   Settings → Tools → Proxy → Request / response interception rules tables. Add URL + method rules
//   (AND), reorder/remove; only matching requests are held in Proxy → Intercept; switch operator to
//   OR → GET held too; response rule status=404 holds only 404 responses; reload persistence.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.R66_ORIGIN_PORT || 19721);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(300); }
async function openProxySettings(page) {
  await nav(page, 'settings');
  await page.waitForSelector('.settings-side [data-settings-page="proxy"]', { timeout: 8000 });
  await page.locator('.settings-side [data-settings-page="proxy"]').click();
  await page.waitForSelector('#ic-req-rules', { timeout: 6000 });
  await page.waitForTimeout(300);
}
async function save(page) { await page.locator('#btn-save-settings').click(); await page.waitForFunction(() => /Settings saved/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 7000 }); await page.waitForTimeout(450); }
async function openIntercept(page) { await nav(page, 'proxy'); await page.locator('.subtab[data-sub="intercept"]').click(); await page.waitForTimeout(400); }
function sendViaProxy(proxy, target, method = 'GET') {
  return new Promise((resolve, reject) => {
    const u = new URL(target);
    const req = http.request({ host: proxy.host, port: proxy.port, method, path: target, headers: { Host: u.host, Connection: 'close', 'Content-Type': 'text/plain' }, timeout: 15000 }, (res) => {
      let b = ''; res.on('data', (d) => b += d); res.on('end', () => resolve({ status: res.statusCode, body: b }));
    });
    req.on('error', reject); req.setTimeout(15000, () => req.destroy(new Error('timeout')));
    if (method === 'POST') req.write('a=1');
    req.end();
  });
}
async function rows(page, sel) { return page.locator(sel + ' tbody tr').count(); }
async function addRule(page, tbl, { type, rel, cond, operator, enabled = true }) {
  await page.locator(`.ir-add[data-target="${tbl}"]`).click();
  const tr = page.locator(`${tbl} tbody tr`).last();
  await tr.locator('.ir-type').selectOption(type);
  if (rel) await tr.locator('.ir-rel').selectOption(rel);
  if (operator) await tr.locator('.ir-operator').selectOption(operator);
  if (cond !== undefined) await tr.locator('.ir-condition').fill(cond);
  if (!enabled) await tr.locator('.ir-enabled').uncheck();
  await page.waitForTimeout(150);
  return tr;
}
async function queueTexts(page) { return page.locator('#intercept-queue .queue-item').evaluateAll((els) => els.map((e) => e.innerText.replace(/\s+/g, ' ').trim())); }
(async () => {
  const originLog = [];
  const origin = http.createServer((req, res) => {
    originLog.push(req.method + ' ' + req.url);
    if (req.url === '/notfound') { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('missing-404'); return; }
    res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('origin ' + req.method + ' ' + req.url);
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  const page = await context.newPage();
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'r66-' + Date.now();
  const target = `http://127.0.0.1:${ORIGIN_PORT}`;
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(700);
    const proxyText = (await page.locator('#proxy-addr-text').innerText()).trim();
    const [ph, pp] = proxyText.split(':');
    const proxy = { host: ph || '127.0.0.1', port: Number(pp || 8080) };

    // ================= 1. Section + two empty rule tables =================
    await openProxySettings(page);
    const hasHeading = await page.locator('.settings-card h3', { hasText: 'Request / response interception rules' }).count();
    if (!hasHeading) throw new Error('conditional interception rules heading missing');
    if (await rows(page, '#ic-req-rules') !== 0 || await rows(page, '#ic-resp-rules') !== 0) throw new Error('rule tables should start empty');
    if (await page.locator('#ic-req-rules .ir-row').count() !== 0) throw new Error('no rule rows expected initially');
    if (!(await page.locator('.ic-rules-empty').first().isVisible())) throw new Error('empty rule hint should be visible');
    if ((await page.locator('#ic-req-rules thead th').allInnerTexts()).map((x) => x.trim()).join('|') !== 'On|Boolean|Match type|Relationship|Condition|') throw new Error('request rule table headers wrong');
    step('sectionAndEmptyTables', { heading: true, reqRows: 0, respRows: 0, headers: ['On', 'Boolean', 'Match type', 'Relationship', 'Condition'] });

    // ================= 2. Add rules + reorder + remove =================
    // temp rule: host, then move up, then remove
    await addRule(page, '#ic-req-rules', { type: 'host', cond: 'temp\\.test' });
    await addRule(page, '#ic-req-rules', { type: 'url', cond: '/holdme$' });
    if (await rows(page, '#ic-req-rules') !== 2) throw new Error('two rule rows expected after adding');
    // move the URL rule (row 2) up
    await page.locator('#ic-req-rules tbody tr').nth(1).locator('.ir-up').click();
    await page.waitForTimeout(150);
    let types = await page.locator('#ic-req-rules .ir-type').evaluateAll((els) => els.map((e) => e.value));
    if (types.join(',') !== 'url,host') throw new Error('up button did not reorder rules: ' + JSON.stringify(types));
    await page.locator('#ic-req-rules tbody tr').nth(0).locator('.ir-down').click();
    await page.waitForTimeout(150);
    types = await page.locator('#ic-req-rules .ir-type').evaluateAll((els) => els.map((e) => e.value));
    if (types.join(',') !== 'host,url') throw new Error('down button did not reorder rules: ' + JSON.stringify(types));
    // remove the temp host rule (first row)
    await page.locator('#ic-req-rules tbody tr').first().locator('.ir-remove').click();
    await page.waitForTimeout(150);
    if (await rows(page, '#ic-req-rules') !== 1) throw new Error('remove button should leave 1 rule row');
    // add second rule: method POST with AND; fix the URL rule values
    const first = page.locator('#ic-req-rules tbody tr').first();
    await first.locator('.ir-type').selectOption('url');
    await first.locator('.ir-rel').selectOption('matches');
    await first.locator('.ir-condition').fill('/holdme$');
    await addRule(page, '#ic-req-rules', { type: 'method', operator: 'and', cond: '^POST$' });
    // response rule: status 404
    await addRule(page, '#ic-resp-rules', { type: 'status', cond: '404' });
    await page.locator('#set-ic-req').check();
    await page.locator('#set-ic-resp').check();
    await page.waitForTimeout(200);
    await page.locator('#ic-req-rules').scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(SHOT_DIR, 'r66-interception-rules.png') });
    const ruleState = await page.evaluate(() => ({
      req: Array.from(document.querySelectorAll('#ic-req-rules tbody tr')).map((tr) => ({ en: tr.querySelector('.ir-enabled').checked, op: tr.querySelector('.ir-operator').value, ty: tr.querySelector('.ir-type').value, rel: tr.querySelector('.ir-rel').value, c: tr.querySelector('.ir-condition').value })),
      resp: Array.from(document.querySelectorAll('#ic-resp-rules tbody tr')).map((tr) => ({ en: tr.querySelector('.ir-enabled').checked, op: tr.querySelector('.ir-operator').value, ty: tr.querySelector('.ir-type').value, c: tr.querySelector('.ir-condition').value })),
    }));
    if (ruleState.req.length !== 2 || ruleState.req[1].op !== 'and' || ruleState.req[1].ty !== 'method' || ruleState.req[0].c !== '/holdme$') throw new Error('request rules not built correctly: ' + JSON.stringify(ruleState.req));
    if (ruleState.resp.length !== 1 || ruleState.resp[0].ty !== 'status' || ruleState.resp[0].c !== '404') throw new Error('response rule not built correctly: ' + JSON.stringify(ruleState.resp));
    step('addReorderRemove', { tempRuleMovedUpDownAndRemoved: true, requestRules: ruleState.req, responseRules: ruleState.resp });

    // ================= 3. Save + AND rule: GET /holdme passes, POST /holdme is held =================
    await save(page);
    await openIntercept(page);
    const pass1 = await sendViaProxy(proxy, target + '/holdme', 'GET');
    if (pass1.status !== 200 || !pass1.body.includes('origin GET /holdme')) throw new Error('GET /holdme should pass unheld under AND rule: ' + JSON.stringify(pass1));
    await page.waitForTimeout(400);
    if (await page.locator('#intercept-queue .queue-item').count() !== 0) throw new Error('GET /holdme must not be held (url AND method POST)');
    step('andRuleNonMatchingPasses', { request: 'GET /holdme', intercepted: false, status: pass1.status });

    const postPromise = sendViaProxy(proxy, target + '/holdme', 'POST');
    await page.waitForSelector('#intercept-queue .queue-item', { timeout: 12000 });
    let qtexts = await queueTexts(page);
    if (!qtexts.some((t) => /request/i.test(t) && t.includes('/holdme'))) throw new Error('POST /holdme should be held as request: ' + JSON.stringify(qtexts));
    await page.locator('#intercept-queue .queue-item').first().click();
    await page.waitForTimeout(500);
    await page.locator('#ic-forward').click();
    const postRes = await postPromise;
    if (postRes.status !== 200 || !postRes.body.includes('origin POST /holdme')) throw new Error('forwarded POST /holdme response wrong: ' + JSON.stringify(postRes));
    await page.waitForFunction(() => document.querySelectorAll('#intercept-queue .queue-item').length === 0, null, { timeout: 8000 });
    step('andRuleMatchingHeld', { request: 'POST /holdme', intercepted: true, queueText: qtexts[0].slice(0, 80), forwardedStatus: postRes.status });

    // ================= 4. Switch second rule to OR → GET /holdme now held =================
    await openProxySettings(page);
    await page.locator('#ic-req-rules tbody tr').nth(1).locator('.ir-operator').selectOption('or');
    await save(page);
    await openIntercept(page);
    const getPromise = sendViaProxy(proxy, target + '/holdme', 'GET');
    await page.waitForSelector('#intercept-queue .queue-item', { timeout: 12000 });
    qtexts = await queueTexts(page);
    if (!qtexts.some((t) => /request/i.test(t) && t.includes('/holdme'))) throw new Error('GET /holdme should now be held under OR: ' + JSON.stringify(qtexts));
    await page.locator('#intercept-queue .queue-item').first().click();
    await page.waitForTimeout(500);
    await page.locator('#ic-forward').click();
    const getRes = await getPromise;
    if (getRes.status !== 200 || !getRes.body.includes('origin GET /holdme')) throw new Error('forwarded GET /holdme response wrong: ' + JSON.stringify(getRes));
    await page.waitForFunction(() => document.querySelectorAll('#intercept-queue .queue-item').length === 0, null, { timeout: 8000 });
    step('orRuleHeld', { request: 'GET /holdme', operator: 'or', intercepted: true, forwardedStatus: getRes.status });

    // ================= 5. Response rule: status 404 only =================
    await openProxySettings(page);
    await page.locator('#set-ic-req').uncheck(); // keep Intercept responses only
    await save(page);
    await openIntercept(page);
    const okRes = await sendViaProxy(proxy, target + '/ok', 'GET');
    if (okRes.status !== 200) throw new Error('GET /ok should return 200: ' + JSON.stringify(okRes));
    await page.waitForTimeout(400);
    if (await page.locator('#intercept-queue .queue-item').count() !== 0) throw new Error('200 response must not be held (status rule 404)');
    const nfPromise = sendViaProxy(proxy, target + '/notfound', 'GET');
    await page.waitForSelector('#intercept-queue .queue-item', { timeout: 12000 });
    qtexts = await queueTexts(page);
    if (!qtexts.some((t) => /response/i.test(t) && t.includes('/notfound'))) throw new Error('404 response should be held as response: ' + JSON.stringify(qtexts));
    await page.locator('#intercept-queue .queue-item').first().click();
    await page.waitForTimeout(500);
    const heldTxt = (await page.locator('#intercept-editor-wrap').innerText()).slice(0, 500);
    if (!/404/.test(heldTxt)) throw new Error('held response editor should show 404: ' + heldTxt.slice(0, 160));
    await page.locator('#ic-forward').click();
    const nfRes = await nfPromise;
    if (nfRes.status !== 404 || !nfRes.body.includes('missing-404')) throw new Error('forwarded 404 response wrong: ' + JSON.stringify(nfRes));
    await page.waitForFunction(() => document.querySelectorAll('#intercept-queue .queue-item').length === 0, null, { timeout: 8000 });
    step('responseRuleStatus', { ok200Held: false, notFoundHeld: true, queueText: qtexts[0].slice(0, 80), forwardedStatus: nfRes.status });

    // ================= 6. Reload persistence =================
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 10000 });
    await page.waitForTimeout(900);
    await openProxySettings(page);
    const persisted = await page.evaluate(() => ({
      req: Array.from(document.querySelectorAll('#ic-req-rules tbody tr')).map((tr) => ({ op: tr.querySelector('.ir-operator').value, ty: tr.querySelector('.ir-type').value, c: tr.querySelector('.ir-condition').value, en: tr.querySelector('.ir-enabled').checked })),
      resp: Array.from(document.querySelectorAll('#ic-resp-rules tbody tr')).map((tr) => ({ ty: tr.querySelector('.ir-type').value, c: tr.querySelector('.ir-condition').value })),
      icReq: document.querySelector('#set-ic-req').checked, icResp: document.querySelector('#set-ic-resp').checked,
    }));
    if (persisted.req.length !== 2 || persisted.req[1].op !== 'or' || persisted.req[0].c !== '/holdme$' || persisted.req[1].c !== '^POST$') throw new Error('request rules not persisted after reload: ' + JSON.stringify(persisted.req));
    if (persisted.resp.length !== 1 || persisted.resp[0].c !== '404') throw new Error('response rule not persisted after reload: ' + JSON.stringify(persisted.resp));
    if (persisted.icReq || !persisted.icResp) throw new Error('master switches not persisted after reload: ' + JSON.stringify(persisted));
    step('reloadPersistence', persisted);

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R66 SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r66-failure.png') }); } catch (_) {}
  } finally { await context.close(); await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'r66-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
