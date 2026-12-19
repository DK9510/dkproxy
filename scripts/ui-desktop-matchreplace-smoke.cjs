// Match & Replace UI + engine smoke: add/save rules, reload persistence, apply to Proxy traffic,
// history reflects modified exchange, and disabling a rule stops only that rule.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.ORIGIN_PORT || 19304);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
function sendViaProxy(proxy, target, { method = 'GET', body = '', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(target);
    const h = { Host: u.host, Connection: 'close', ...headers };
    if (body) { h['Content-Length'] = Buffer.byteLength(body); }
    const req = http.request({ host: proxy.host, port: proxy.port, method, path: target, headers: h, timeout: 15000 }, (res) => {
      let b = ''; res.on('data', (d) => b += d); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: b }));
    });
    req.on('error', reject); req.on('timeout', () => req.destroy(new Error('timeout'))); if (body) req.write(body); req.end();
  });
}
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(150); }
(async () => {
  const origin = http.createServer((req, res) => {
    let body = ''; req.on('data', (d) => body += d);
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'text/plain', 'X-Origin': 'orig' });
      res.end(`orig-response method=${req.method} path=${req.url} hdr=${req.headers['x-test'] || ''} body=${body}`);
    });
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'mr-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    // fresh project
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(700);
    const proxyText = (await page.locator('#proxy-addr-text').innerText()).trim();
    const [ph, pp] = proxyText.split(':');
    const proxy = { host: ph || '127.0.0.1', port: Number(pp || 8080) };
    step('project', { name: projectName, proxy });

    // open Match and replace subtab
    await page.locator('.subtab[data-sub="matchreplace"]').click();
    await page.waitForSelector('#mr-add', { timeout: 8000 });
    const addRule = async (kind, mode, pattern, replacement, comment) => {
      await page.locator('#mr-add').click();
      const rows = page.locator('.mr-table tbody tr');
      const idx = (await rows.count()) - 1;
      const row = rows.nth(idx);
      await row.locator('.mr-kind').selectOption(kind);
      await row.locator('.mr-mode').selectOption(mode);
      await row.locator('.mr-pattern').fill(pattern);
      await row.locator('.mr-replacement').fill(replacement);
      await row.locator('.mr-comment').fill(comment);
    };
    await addRule('request_first_line', 'regex', '^POST /orig', 'PATCH /changed', 'rewrite start line');
    await addRule('request_header', 'regex', '^X-Test: old$', 'X-Test: new', 'rewrite request header');
    await addRule('request_body', 'literal', 'foo=123', 'foo=bar', 'rewrite request body');
    await addRule('response_header', 'literal', 'X-Origin: orig', 'X-Origin: rewritten', 'rewrite response header');
    await addRule('response_body', 'literal', 'orig-response', 'rewritten-response', 'rewrite response body');
    await addRule('response_first_line', 'regex', '^HTTP/1\\.1 200 OK$', 'HTTP/1.1 201 Created', 'rewrite status');
    const ruleCount = await page.locator('.mr-table tbody tr').count();
    if (ruleCount !== 6) throw new Error('expected 6 rules, got ' + ruleCount);
    await page.locator('#mr-save').click();
    await page.waitForFunction(() => document.querySelector('#mr-status')?.textContent.includes('Saved'), null, { timeout: 8000 });
    await page.screenshot({ path: path.join(SHOT_DIR, '13-match-replace.png') });
    step('rulesSaved', { count: ruleCount, status: await page.locator('#mr-status').innerText() });

    // reload persistence
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    if ((await page.locator('#project-name').innerText()).trim() !== projectName) throw new Error('project not reopened');
    await page.locator('.subtab[data-sub="matchreplace"]').click();
    await page.waitForSelector('#mr-add', { timeout: 8000 });
    await page.waitForSelector('.mr-table tbody tr', { timeout: 8000 });
    const persistedCount = await page.locator('.mr-table tbody tr').count();
    if (persistedCount !== 6) throw new Error('rules not persisted across reload: ' + persistedCount);
    const firstPattern = await page.locator('.mr-pattern').first().inputValue();
    if (firstPattern !== '^POST /orig') throw new Error('rule pattern not persisted: ' + firstPattern);
    step('rulesReloaded', { count: persistedCount, firstPattern });

    // send through proxy -> origin sees rewritten request, client sees rewritten response
    const r1 = await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/orig?x=1`, { method: 'POST', body: 'foo=123', headers: { 'X-Test': 'old', 'Content-Type': 'text/plain' } });
    const want1 = 'rewritten-response method=PATCH path=/changed?x=1 hdr=new body=foo=bar';
    if (r1.status !== 201) throw new Error('status rule not applied: ' + r1.status);
    if (r1.headers['x-origin'] !== 'rewritten') throw new Error('response header rule not applied: ' + r1.headers['x-origin']);
    if (r1.body !== want1) throw new Error('response body mismatch: ' + JSON.stringify(r1.body));
    step('proxyRulesApplied', { status: r1.status, xOrigin: r1.headers['x-origin'], body: r1.body });

    // history reflects the modified exchange
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 12000 });
    await page.locator('#history-table tbody tr').first().click();
    await page.waitForSelector('#hd-grid .msg-pane', { timeout: 8000 });
    const detailText = await page.locator('#history-detail').innerText();
    const reqPane = await page.locator('#hd-grid .msg-pane').first().locator('textarea.msg-textarea').inputValue();
    if (!reqPane.includes('PATCH /changed?x=1 HTTP/1.1') || !reqPane.includes('X-Test: new') || !reqPane.includes('foo=bar')) throw new Error('history request pane does not reflect rules: ' + reqPane.slice(0, 200));
    if (!detailText.includes('201')) throw new Error('history detail missing rewritten status 201');
    await page.screenshot({ path: path.join(SHOT_DIR, '14-match-replace-history.png') });
    step('historyReflectsRules', { requestLine: reqPane.split('\n')[0], has201: detailText.includes('201') });

    // disable response_body rule -> only that rule stops applying
    await page.locator('.subtab[data-sub="matchreplace"]').click();
    await page.waitForSelector('.mr-table tbody tr', { timeout: 8000 });
    await page.locator('.mr-table tbody tr').nth(4).locator('.mr-enabled').uncheck();
    await page.locator('#mr-save').click();
    await page.waitForFunction(() => document.querySelector('#mr-status')?.textContent.includes('Saved'), null, { timeout: 8000 });
    await page.waitForTimeout(250);
    const r2 = await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/orig?x=2`, { method: 'POST', body: 'foo=123', headers: { 'X-Test': 'old', 'Content-Type': 'text/plain' } });
    const want2 = 'orig-response method=PATCH path=/changed?x=2 hdr=new body=foo=bar';
    if (r2.status !== 201 || r2.headers['x-origin'] !== 'rewritten' || r2.body !== want2) throw new Error('disabling response_body rule broke other rules: ' + JSON.stringify({ status: r2.status, xo: r2.headers['x-origin'], body: r2.body }));
    step('disabledRuleIgnored', { status: r2.status, body: r2.body });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('MR SMOKE FAILED:', results.failure);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '96-mr-failure.png') }); } catch (_) {}
  } finally { await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'matchreplace-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
