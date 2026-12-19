// R62 smoke (new feature only) — Proxy response modification rules (Settings → Tools → Proxy):
//   nine opt-in HTML/Set-Cookie rewrite rules applied to proxied responses (and echoed in the
//   captured history): unhide hidden fields + highlight, enable disabled fields, remove maxlength,
//   remove JS form validation, remove all JS, remove <object>, HTTPS→HTTP links, unsecure cookies.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.R62_ORIGIN_PORT || 19691);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(300); }
async function openProxySettings(page) {
  await nav(page, 'settings');
  await page.waitForSelector('.settings-side [data-settings-page="proxy"]', { timeout: 8000 });
  await page.locator('.settings-side [data-settings-page="proxy"]').click();
  await page.waitForSelector('#set-rm-unhide', { timeout: 6000 });
  await page.waitForTimeout(300);
}
async function save(page) { await page.locator('#btn-save-settings').click(); await page.waitForFunction(() => /Settings saved/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 7000 }); await page.waitForTimeout(350); }
function proxyGet(proxy, target) {
  return new Promise((resolve, reject) => {
    const u = new URL(target);
    const req = http.request({ host: proxy.host, port: proxy.port, method: 'GET', path: target, headers: { Host: u.host, Connection: 'close' }, timeout: 12000 }, (res) => {
      let b = ''; res.on('data', (d) => b += d); res.on('end', () => resolve({ status: res.statusCode, body: b, headers: res.headers }));
    });
    req.on('error', reject); req.setTimeout(12000, () => req.destroy(new Error('timeout'))); req.end();
  });
}
const FIXTURE = `<html><body>
<form action="https://shop.example.test/login" method="post" onsubmit="return validate()">
  <input type="hidden" name="csrf" value="tok123">
  <input type="text" name="user" maxlength="5" disabled>
  <select name="role" disabled><option value="user" selected>User</option></select>
  <textarea name="bio" maxlength="10"></textarea>
  <button type="submit" onclick="go()">Go</button>
</form>
<script>function validate(){return false}</script>
<a href="https://evil.example.test/next" onclick="steal()">next</a>
<object data="https://cdn.example.test/x.swf"><param name="a" value="b"></object>
<img src="https://img.example.test/a.png">
</body></html>`;
const RM_IDS = ['#set-rm-unhide', '#set-rm-highlight', '#set-rm-enable', '#set-rm-maxlength', '#set-rm-jsvalidation', '#set-rm-js', '#set-rm-object', '#set-rm-https2http', '#set-rm-cookies'];
(async () => {
  const origin = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Set-Cookie': ['sid=abc; Path=/; Secure; HttpOnly', 'theme=dark; Secure'] });
    res.end(FIXTURE);
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  const page = await context.newPage();
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'r62-' + Date.now();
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
    const target = `http://127.0.0.1:${ORIGIN_PORT}`;

    // ================= 1. Section + 9 controls default off =================
    await openProxySettings(page);
    for (const id of RM_IDS) if (!(await page.locator(id).count())) throw new Error('missing response-modification control ' + id);
    for (const id of RM_IDS) if (await page.locator(id).isChecked()) throw new Error(id + ' should default unchecked');
    if (!(await page.locator('#set-rm-unhide').evaluate((el) => !!el.closest('.settings-card')))) throw new Error('rules not in Proxy settings page');
    step('controlsDefaultOff', { rules: RM_IDS.length, allUnchecked: true });

    // Baseline: rules off → proxied response untouched
    const plain = await proxyGet(proxy, target + '/rm-plain');
    if (!plain.body.includes('type="hidden"') || !plain.body.includes('<script>') || plain.headers['set-cookie'].join(';').toLowerCase().indexOf('secure') < 0) throw new Error('baseline (rules off) response should be untouched');
    step('baselineUntouched', { hiddenField: true, script: true, secureCookie: true });

    // ================= 2. Enable all rules → proxied response rewritten =================
    for (const id of RM_IDS) await page.locator(id).check();
    await save(page);
    await page.locator('#set-rm-unhide').scrollIntoViewIfNeeded();
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(SHOT_DIR, 'r62-settings-response-modification.png') });
    const on = await proxyGet(proxy, target + '/rm-all');
    const low = on.body.toLowerCase();
    for (const bad of ['type="hidden"', 'disabled', 'maxlength', 'onsubmit', 'onclick', '<script', '<object', 'https://']) if (low.includes(bad)) throw new Error('proxied response should not contain ' + bad + ': ' + on.body.slice(0, 300));
    for (const want of ['data-dk-unhidden="1"', 'background:#fff3a3', 'action="http://shop.example.test/login"', 'href="http://evil.example.test/next"', 'src="http://img.example.test/a.png"']) if (!on.body.includes(want)) throw new Error('proxied response missing ' + want + ': ' + on.body.slice(0, 400));
    const cookieHdr = (on.headers['set-cookie'] || []).join(' | ');
    if (/secure/i.test(cookieHdr)) throw new Error('Secure flag should be removed from proxied Set-Cookie: ' + cookieHdr);
    if (!/sid=abc; Path=\/; HttpOnly/.test(cookieHdr) || !/theme=dark/.test(cookieHdr)) throw new Error('cookies altered unexpectedly: ' + cookieHdr);
    step('allRulesAppliedToClient', { status: on.status, unhiddenHighlighted: true, disabledRemoved: true, maxlengthRemoved: true, jsRemoved: true, objectRemoved: true, httpsToHttp: true, setCookie: cookieHdr });

    // Captured flow / history detail shows the modified response as well
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 10000 });
    await page.locator('#history-table tbody tr').filter({ hasText: '/rm-all' }).first().click();
    await page.waitForFunction(() => (document.querySelector('#history-detail')?.innerText || '').includes('/rm-all'), null, { timeout: 8000 });
    await page.waitForSelector('#hd-grid textarea.msg-textarea', { timeout: 8000 });
    await page.waitForTimeout(400);
    const detailTxt = await page.evaluate(() => { const ps = document.querySelectorAll('#hd-grid .msg-pane'); return ps[1] ? ps[1].querySelector('textarea.msg-textarea').value : ''; });
    if (!detailTxt.includes('data-dk-unhidden="1"') || detailTxt.toLowerCase().includes('type="hidden"')) throw new Error('history detail response should be the modified HTML: ' + detailTxt.slice(0, 200));
    if (/;\s*secure/i.test(detailTxt)) throw new Error('history detail Set-Cookie still has Secure: ' + detailTxt.slice(0, 400));
    step('modifiedFlowInHistory', { unhiddenMarkerShown: true, secureFlagStripped: true });

    // ================= 3. Partial rules: JS off / HTTPS→HTTP off / cookies off =================
    await openProxySettings(page);
    await page.locator('#set-rm-js').uncheck();
    await page.locator('#set-rm-https2http').uncheck();
    await page.locator('#set-rm-cookies').uncheck();
    await save(page);
    const part = await proxyGet(proxy, target + '/rm-partial');
    const pl = part.body.toLowerCase();
    if (!part.body.includes('<script>') || !part.body.includes('onclick="go()"')) throw new Error('with Remove all JS off the script + onclick must stay: ' + part.body.slice(0, 300));
    if (!part.body.includes('https://evil.example.test/next') || !part.body.includes('https://img.example.test/a.png')) throw new Error('with HTTPS→HTTP off the https links must stay');
    if (part.body.includes('onsubmit')) throw new Error('Remove JS form validation still on: onsubmit should be stripped');
    if (!part.body.includes('data-dk-unhidden="1"') || pl.includes('maxlength') || pl.includes('disabled')) throw new Error('other rules should still apply in partial mode: ' + part.body.slice(0, 300));
    if (!/secure/i.test((part.headers['set-cookie'] || []).join(' | '))) throw new Error('with unsecure-cookies off the Secure flag must stay');
    step('partialRules', { scriptKept: true, onclickKept: true, httpsLinksKept: true, onsubmitStillStripped: true, unhideAndOthersStillApplied: true, secureCookieKept: true });

    // ================= 4. Reload → rule checkboxes persisted =================
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 10000 });
    await page.waitForTimeout(900);
    await openProxySettings(page);
    const persisted = {};
    for (const id of RM_IDS) persisted[id] = await page.locator(id).isChecked();
    for (const off of ['#set-rm-js', '#set-rm-https2http', '#set-rm-cookies']) if (persisted[off]) throw new Error(off + ' should be unchecked after reload');
    for (const onId of ['#set-rm-unhide', '#set-rm-highlight', '#set-rm-enable', '#set-rm-maxlength', '#set-rm-jsvalidation', '#set-rm-object']) if (!persisted[onId]) throw new Error(onId + ' should be checked after reload');
    step('reloadPersistence', persisted);

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R62 SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r62-failure.png') }); } catch (_) {}
  } finally { await context.close(); await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'r62-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
