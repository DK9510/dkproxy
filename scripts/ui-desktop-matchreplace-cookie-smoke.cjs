// Match & Replace cookie rules smoke: request Cookie name/value + response Set-Cookie name/value
// through the proxy, origin/response/history reflection, reload persistence.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.ORIGIN_PORT || 19331);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(200); }
function sendViaProxy(proxy, target, method = 'GET', body = '', headers = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(target);
    const req = http.request({ host: proxy.host, port: proxy.port, method, path: target, headers: { Host: u.host, Connection: 'close', ...headers, ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}) }, timeout: 12000 }, (res) => {
      let b = ''; res.on('data', (d) => b += d); res.on('end', () => resolve({ status: res.statusCode, body: b, headers: res.headers }));
    });
    req.on('error', reject); req.setTimeout(12000, () => req.destroy(new Error('timeout'))); req.end(body || '');
  });
}
(async () => {
  let last = null;
  const origin = http.createServer((req, res) => {
    let b = ''; req.on('data', (d) => b += d); req.on('end', () => {
      last = { cookie: req.headers.cookie || '', xkeep: req.headers['x-keep'] || '' };
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Set-Cookie', ['sid=old; Path=/; HttpOnly', 'pref=old; Max-Age=3600']);
      res.setHeader('X-Other', 'theme=old');
      res.end('cookie=' + (req.headers.cookie || ''));
    });
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'mr-cookie-' + Date.now();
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

    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="matchreplace"]').click();
    await page.waitForSelector('#mr-add', { timeout: 10000 });
    await page.locator('#mr-add').click();
    await page.waitForSelector('.mr-kind', { timeout: 5000 });
    const kinds = await page.locator('.mr-kind').first().locator('option').evaluateAll((els) => els.map((e) => e.value));
    for (const k of ['request_cookie_name', 'request_cookie_value', 'response_cookie_name', 'response_cookie_value']) if (!kinds.includes(k)) throw new Error('cookie kind missing from select: ' + k + ' in ' + JSON.stringify(kinds));
    const defs = [
      ['request_cookie_name', 'literal', 'theme', 'mode', 'rename client cookie'],
      ['request_cookie_value', 'literal', 'old', 'new', 'rewrite client cookie value'],
      ['response_cookie_name', 'regex', '^sid$', 'sessionid', 'rename session cookie'],
      ['response_cookie_value', 'literal', 'old', 'fresh', 'rewrite set-cookie value'],
      ['response_cookie_name', 'regex', '^pref$', 'pref2', 'rename preference cookie'],
    ];
    for (let i = 0; i < defs.length - 1; i++) await page.locator('#mr-add').click();
    await page.waitForFunction(() => document.querySelectorAll('.mr-table tbody tr[data-idx]').length === 5, null, { timeout: 6000 });
    for (let i = 0; i < defs.length; i++) {
      const row = page.locator('.mr-table tbody tr[data-idx]').nth(i);
      const [kind, mode, pattern, repl, comment] = defs[i];
      await row.locator('.mr-kind').selectOption(kind);
      await row.locator('.mr-mode').selectOption(mode);
      await row.locator('.mr-pattern').fill(pattern);
      await row.locator('.mr-replacement').fill(repl);
      await row.locator('.mr-comment').fill(comment);
    }
    await page.locator('#mr-save').click();
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('Match & Replace rules saved'), null, { timeout: 8000 });
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(SHOT_DIR, '53-matchreplace-cookie-rules.png') });
    step('rulesSaved', { count: 5, kinds: await page.locator('.mr-kind').evaluateAll((els) => els.map((e) => e.value)) });

    // ---- proxy request with Cookie header; origin sees rewritten cookies; response Set-Cookie rewritten ----
    const res = await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/cookies`, 'GET', '', { Cookie: 'session=old; theme=dark; keep=a=b', 'X-Keep': 'theme=old' });
    await page.waitForTimeout(500);
    if (!last) throw new Error('origin never received request');
    const wantCookie = 'session=new; mode=dark; keep=a=b';
    if (last.cookie !== wantCookie) throw new Error('origin cookie header wrong: ' + JSON.stringify(last.cookie));
    if (last.xkeep !== 'theme=old') throw new Error('non-cookie header touched: ' + last.xkeep);
    if (res.body !== 'cookie=' + wantCookie) throw new Error('response body echo wrong: ' + res.body);
    const sc = Array.isArray(res.headers['set-cookie']) ? res.headers['set-cookie'] : [res.headers['set-cookie']];
    if (sc.length !== 2 || sc[0] !== 'sessionid=fresh; Path=/; HttpOnly' || sc[1] !== 'pref2=fresh; Max-Age=3600') throw new Error('rewritten Set-Cookie wrong: ' + JSON.stringify(sc));
    if (res.headers['x-other'] !== 'theme=old') throw new Error('unrelated response header touched: ' + res.headers['x-other']);
    step('proxyCookiesRewritten', { originCookie: last.cookie, setCookie: sc, body: res.body });

    // ---- history detail shows rewritten request/response headers ----
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 10000 });
    await page.locator('#history-table tbody tr').first().click();
    await page.waitForSelector('#hd-grid .msg-pane', { timeout: 8000 });
    await page.waitForTimeout(300);
    const hdReq = await page.locator('#hd-grid .msg-pane').nth(0).locator('textarea').first().inputValue();
    const hdResp = await page.locator('#hd-grid .msg-pane').nth(1).locator('textarea').first().inputValue();
    if (!hdReq.includes('Cookie: ' + wantCookie)) throw new Error('history request missing rewritten Cookie: ' + hdReq.slice(0, 300));
    if (!hdResp.includes('Set-Cookie: sessionid=fresh; Path=/; HttpOnly') || !hdResp.includes('Set-Cookie: pref2=fresh; Max-Age=3600')) throw new Error('history response missing rewritten Set-Cookie: ' + hdResp.slice(0, 500));
    if (!hdResp.includes('X-Other: theme=old')) throw new Error('history unrelated header changed: ' + hdResp.slice(0, 500));
    step('historyReflectsCookieRules', { requestCookie: wantCookie, responseHeaders: sc });

    // ---- reload persistence ----
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    if ((await page.locator('#project-name').innerText()).trim() !== projectName) throw new Error('project not reopened');
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="matchreplace"]').click();
    await page.waitForFunction(() => document.querySelectorAll('.mr-table tbody tr[data-idx]').length === 5, null, { timeout: 10000 });
    const savedKinds = await page.locator('.mr-kind').evaluateAll((els) => els.map((e) => e.value));
    const wantKinds = ['request_cookie_name', 'request_cookie_value', 'response_cookie_name', 'response_cookie_value', 'response_cookie_name'];
    if (JSON.stringify(savedKinds) !== JSON.stringify(wantKinds)) throw new Error('cookie kinds not persisted: ' + JSON.stringify(savedKinds));
    const savedModes = await page.locator('.mr-mode').evaluateAll((els) => els.map((e) => e.value));
    if (savedModes[2] !== 'regex' || savedModes[4] !== 'regex') throw new Error('regex modes not persisted: ' + JSON.stringify(savedModes));
    step('reloadPersistence', { kinds: savedKinds, modes: savedModes });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('MR COOKIE SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '69-mrcookie-failure.png') }); } catch (_) {}
  } finally { await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'matchreplace-cookie-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
