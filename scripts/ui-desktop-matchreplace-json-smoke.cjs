// Match & Replace JSON rules + inline regex validation + persistence smoke: request JSON
// name/value rules, response JSON name/value rules, literal/regex, invalid regex warning,
// proxy send, origin + history reflection, reload persistence.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.ORIGIN_PORT || 19323);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(200); }
function sendViaProxy(proxy, target, method = 'GET', body = '', headers = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(target);
    const req = http.request({ host: proxy.host, port: proxy.port, method, path: target, headers: { Host: u.host, Connection: 'close', ...headers, ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}) }, timeout: 12000 }, (res) => {
      let b = ''; res.on('data', (d) => b += d); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: b }));
    });
    req.on('error', reject); req.setTimeout(12000, () => req.destroy(new Error('timeout'))); req.end(body || '');
  });
}
(async () => {
  let last = null;
  const origin = http.createServer((req, res) => {
    let b = ''; req.on('data', (d) => b += d); req.on('end', () => {
      last = { method: req.method, path: req.url, body: b, ct: req.headers['content-type'] || '' };
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end('{"reply":"oldvalue","user":"user","count":3}');
    });
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'mr-json-' + Date.now();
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
    if (await page.locator('#mr-export').count() !== 1 || await page.locator('#mr-import').count() !== 1) throw new Error('export/import rule buttons missing');
    const defs = [
      ['request_json_name', 'literal', 'user', 'username', 'rename key'],
      ['request_json_value', 'literal', 'oldvalue', 'newvalue', 'rewrite value'],
      ['response_json_name', 'regex', '^reply$', 'answer', 'rename response key'],
      ['response_json_value', 'literal', 'oldvalue', 'newvalue', 'response value'],
      ['response_json_value', 'regex', '^user$', 'admin', 'role escalation'],
    ];
    for (let i = 0; i < defs.length; i++) await page.locator('#mr-add').click();
    await page.waitForFunction(() => document.querySelectorAll('.mr-table tbody tr[data-idx]').length === 5, null, { timeout: 6000 });
    const kinds = await page.locator('.mr-kind').first().locator('option').evaluateAll((els) => els.map((e) => e.value));
    for (const k of ['request_json_name', 'request_json_value', 'response_json_name', 'response_json_value']) if (!kinds.includes(k)) throw new Error('kind missing from select: ' + k + ' in ' + JSON.stringify(kinds));
    for (let i = 0; i < defs.length; i++) {
      const row = page.locator('.mr-table tbody tr[data-idx]').nth(i);
      const [kind, mode, pattern, repl, comment] = defs[i];
      await row.locator('.mr-kind').selectOption(kind);
      await row.locator('.mr-mode').selectOption(mode);
      await row.locator('.mr-pattern').fill(pattern);
      await row.locator('.mr-replacement').fill(repl);
      await row.locator('.mr-comment').fill(comment);
    }
    // ---- inline regex validation: invalid then fixed ----
    await page.locator('#mr-add').click();
    await page.waitForFunction(() => document.querySelectorAll('.mr-table tbody tr[data-idx]').length === 6, null, { timeout: 5000 });
    const badRow = page.locator('.mr-table tbody tr[data-idx]').nth(5);
    await badRow.locator('.mr-kind').selectOption('request_header');
    await badRow.locator('.mr-mode').selectOption('regex');
    await badRow.locator('.mr-pattern').fill('(');
    await page.waitForFunction(() => { const m = document.querySelectorAll('.mr-regex-msg')[5]; return m && m.classList.contains('err') && m.textContent.includes('invalid regex'); }, null, { timeout: 6000 });
    const errTxt = (await page.locator('.mr-regex-msg').nth(5).innerText()).replace(/\s+/g, ' ');
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(SHOT_DIR, '44-matchreplace-json.png') });
    step('inlineRegexWarning', { warning: errTxt.slice(0, 120) });
    await badRow.locator('.mr-pattern').fill('^X-Test: .+$');
    await page.waitForFunction(() => { const m = document.querySelectorAll('.mr-regex-msg')[5]; return m && !m.classList.contains('err') && m.textContent === ''; }, null, { timeout: 6000 });
    await badRow.locator('.mr-replacement').fill('X-Test: patched');
    await badRow.locator('.mr-comment').fill('valid after fix');
    await page.locator('#mr-save').click();
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('Match & Replace rules saved'), null, { timeout: 8000 });
    await page.waitForTimeout(300);
    step('rulesSaved', { count: 6, kinds: await page.locator('.mr-kind').evaluateAll((els) => els.map((e) => e.value)) });

    // ---- proxy POST JSON: request & response rewritten ----
    const reqBody = '{"user":"oldvalue","count":3,"nested":{"role":"user"},"list":[{"name":"oldvalue"},"oldvalue"]}';
    const res = await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/api?q=1`, 'POST', reqBody, { 'Content-Type': 'application/json; charset=utf-8' });
    await page.waitForTimeout(500);
    if (!last) throw new Error('origin never received request');
    if (last.body.includes('"user":"oldvalue"') || last.body.includes('"name":"oldvalue"')) throw new Error('origin got unrewritten request body: ' + last.body);
    const sent = JSON.parse(last.body);
    if (sent.username !== 'newvalue' || sent.user !== undefined || sent.count !== 3 || sent.nested.role !== 'user' || sent.list[0].name !== 'newvalue' || sent.list[1] !== 'oldvalue') throw new Error('request JSON rewrite wrong: ' + last.body);
    let resp; try { resp = JSON.parse(res.body); } catch (e) { throw new Error('proxy response not JSON: ' + res.body.slice(0, 200)); }
    if (resp.answer !== 'newvalue' || resp.reply !== undefined || resp.user !== 'admin' || resp.count !== 3) throw new Error('response JSON rewrite wrong: ' + res.body);
    step('proxyJsonRewritten', { originBody: last.body, responseBody: res.body });

    // ---- history detail shows rewritten request/response ----
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 10000 });
    await page.locator('#history-table tbody tr').first().click();
    await page.waitForSelector('#hd-grid .msg-pane', { timeout: 8000 });
    await page.waitForTimeout(300);
    const hdReq = await page.locator('#hd-grid .msg-pane').nth(0).locator('textarea').first().inputValue();
    const hdResp = await page.locator('#hd-grid .msg-pane').nth(1).locator('textarea').first().inputValue();
    const hq = JSON.parse(hdReq.slice(hdReq.indexOf('{'), hdReq.lastIndexOf('}') + 1));
    if (hq.username !== 'newvalue' || hq.user !== undefined || hq.count !== 3 || hq.nested.role !== 'user' || hq.list[0].name !== 'newvalue' || hq.list[1] !== 'oldvalue') throw new Error('history request not rewritten: ' + JSON.stringify(hq));
    const hr = JSON.parse(hdResp.slice(hdResp.indexOf('{'), hdResp.lastIndexOf('}') + 1));
    if (hr.answer !== 'newvalue' || hr.reply !== undefined || hr.user !== 'admin' || hr.count !== 3) throw new Error('history response not rewritten: ' + JSON.stringify(hr));
    step('historyReflectsJsonRules', { request: { username: hq.username, count: hq.count }, response: hr });

    // ---- reload persistence of JSON kinds + regex modes ----
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    if ((await page.locator('#project-name').innerText()).trim() !== projectName) throw new Error('project not reopened');
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="matchreplace"]').click();
    await page.waitForFunction(() => document.querySelectorAll('.mr-table tbody tr[data-idx]').length === 6, null, { timeout: 10000 });
    const savedKinds = await page.locator('.mr-kind').evaluateAll((els) => els.map((e) => e.value));
    for (const want of ['request_json_name', 'request_json_value', 'response_json_name', 'response_json_value', 'response_json_value']) if (!savedKinds.includes(want)) throw new Error('JSON kind not persisted: ' + JSON.stringify(savedKinds));
    const savedModes = await page.locator('.mr-mode').evaluateAll((els) => els.map((e) => e.value));
    if (savedModes[2] !== 'regex' || savedModes[4] !== 'regex' || savedModes[5] !== 'regex') throw new Error('regex modes not persisted: ' + JSON.stringify(savedModes));
    step('reloadPersistence', { kinds: savedKinds, modes: savedModes });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('MR JSON SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '77-mrjson-failure.png') }); } catch (_) {}
  } finally { await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'matchreplace-json-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
