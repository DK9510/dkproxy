// Match & Replace parameter-name/value rules smoke: add request_parameter_name (literal) and
// request_parameter_value (regex) rules via UI, save, rewrite a POST query + form body through
// the proxy, inspect origin + HTTP history, reload persistence.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.ORIGIN_PORT || 19317);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(200); }
function sendViaProxy(proxy, target, method = 'GET', body = '', headers = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(target);
    const req = http.request({ host: proxy.host, port: proxy.port, method, path: target, headers: { Host: u.host, Connection: 'close', ...headers, ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}) }, timeout: 12000 }, (res) => {
      let b = ''; res.on('data', (d) => b += d); res.on('end', () => resolve({ status: res.statusCode, body: b }));
    });
    req.on('error', reject); req.setTimeout(12000, () => req.destroy(new Error('timeout'))); req.end(body || '');
  });
}
(async () => {
  let last = null;
  const origin = http.createServer((req, res) => {
    let b = ''; req.on('data', (d) => b += d); req.on('end', () => {
      last = { method: req.method, path: req.url, body: b, ct: req.headers['content-type'] || '' };
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(`echo path=${last.path} body=${last.body} ct=${last.ct}`);
    });
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'mr-param-' + Date.now();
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

    // ---- add rules via UI ----
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="matchreplace"]').click();
    await page.waitForSelector('#mr-add', { timeout: 10000 });
    await page.locator('#mr-add').click();
    await page.locator('#mr-add').click();
    await page.waitForFunction(() => document.querySelectorAll('.mr-table tbody tr[data-idx]').length === 2, null, { timeout: 6000 });
    const rows = page.locator('.mr-table tbody tr[data-idx]');
    await rows.nth(0).locator('.mr-kind').selectOption('request_parameter_name');
    await rows.nth(0).locator('.mr-mode').selectOption('literal');
    await rows.nth(0).locator('.mr-pattern').fill('q');
    await rows.nth(0).locator('.mr-replacement').fill('query');
    await rows.nth(0).locator('.mr-comment').fill('rename q parameter');
    await rows.nth(1).locator('.mr-kind').selectOption('request_parameter_value');
    await rows.nth(1).locator('.mr-mode').selectOption('regex');
    await rows.nth(1).locator('.mr-pattern').fill('old');
    await rows.nth(1).locator('.mr-replacement').fill('new');
    await rows.nth(1).locator('.mr-comment').fill('rewrite old values');
    await page.locator('#mr-save').click();
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('Match & Replace rules saved'), null, { timeout: 8000 });
    await page.waitForTimeout(300);
    step('rulesSaved', { kinds: await page.locator('.mr-kind').evaluateAll((els) => els.map((e) => e.value)), patterns: await page.locator('.mr-pattern').evaluateAll((els) => els.map((e) => e.value)) });

    // ---- proxy POST with query + form body ----
    const target = `http://127.0.0.1:${ORIGIN_PORT}/search?q=old+value&keep=a%20b`;
    const res = await sendViaProxy(proxy, target, 'POST', 'token=oldsecret&keep=2', { 'Content-Type': 'application/x-www-form-urlencoded' });
    await page.waitForTimeout(600);
    if (!last) throw new Error('origin never received request');
    if (last.path !== '/search?query=new+value&keep=a%20b') throw new Error('origin path wrong: ' + last.path);
    if (last.body !== 'token=newsecret&keep=2') throw new Error('origin body wrong: ' + last.body);
    if (!res.body.includes('echo path=/search?query=new+value&keep=a%20b body=token=newsecret&keep=2')) throw new Error('response echo wrong: ' + res.body.slice(0, 220));
    step('proxyRewritten', { originPath: last.path, originBody: last.body, contentType: last.ct });

    // ---- HTTP history shows rewritten path + response ----
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 12000 });
    const histRow = (await page.locator('#history-table tbody tr').first().innerText()).replace(/\s+/g, ' ');
    if (!histRow.includes('/search?query=new+value&keep=a%20b')) throw new Error('history row not rewritten: ' + histRow);
    await page.locator('#history-table tbody tr').first().click();
    await page.waitForSelector('#hd-grid .msg-pane', { timeout: 8000 });
    await page.waitForTimeout(300);
    const respText = await page.locator('#hd-grid .msg-pane').nth(1).locator('textarea').first().inputValue();
    if (!respText.includes('echo path=/search?query=new+value&keep=a%20b body=token=newsecret&keep=2')) throw new Error('history response missing rewritten echo: ' + respText.slice(0, 200));
    const reqText = await page.locator('#hd-grid .msg-pane').nth(0).locator('textarea').first().inputValue();
    if (!reqText.includes('/search?query=new+value&keep=a%20b')) throw new Error('history request not rewritten: ' + reqText.slice(0, 160));
    step('historyReflectsRule', { row: histRow.slice(0, 100) });

    // ---- reload: new kinds persisted ----
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    if ((await page.locator('#project-name').innerText()).trim() !== projectName) throw new Error('project not reopened');
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="matchreplace"]').click();
    await page.waitForFunction(() => document.querySelectorAll('.mr-table tbody tr[data-idx]').length === 2, null, { timeout: 10000 });
    const kinds = await page.locator('.mr-kind').evaluateAll((els) => els.map((e) => e.value));
    if (kinds[0] !== 'request_parameter_name' || kinds[1] !== 'request_parameter_value') throw new Error('rule kinds not persisted: ' + JSON.stringify(kinds));
    const pats = await page.locator('.mr-pattern').evaluateAll((els) => els.map((e) => e.value));
    if (pats[0] !== 'q' || pats[1] !== 'old') throw new Error('patterns not persisted: ' + JSON.stringify(pats));
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(SHOT_DIR, '38-matchreplace-params.png') });
    step('reloadPersistence', { kinds, patterns: pats, rows: 2 });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('MR PARAMS SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '83-mrparams-failure.png') }); } catch (_) {}
  } finally { await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'matchreplace-params-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
