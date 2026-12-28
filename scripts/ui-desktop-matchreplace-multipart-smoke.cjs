// Match & Replace completion smoke (R78 C4).
//
// Proves the three things the UI used to say were "not implemented yet":
//   1. multipart/form-data part rules — the ORIGIN sees the rewritten part name and part value
//   2. response form parameter rules — the CLIENT sees the rewritten response body
//   3. parameter filters — a rule with a name filter only touches the parameters/parts it names
// Plus: the new kinds and the Name filter column exist in the UI and survive a reload.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __autosave = require('./lib/settings-autosave.cjs');
const __dlg = require('./lib/app-dialog.cjs'); // R79 P10 in-app dialogs
const http = require('http');
const net = require('net');
const fs = require('fs');
const mrh = require('./lib/matchreplace.cjs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('OK ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(300); }
function freePort() { return new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); }); }
function sendViaProxy(proxy, { method = 'GET', target, headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const u = new URL(target);
    const req = http.request({ host: proxy.host, port: proxy.port, method, path: target, headers: Object.assign({ Host: u.host, Connection: 'close' }, headers), timeout: 15000 }, (res) => {
      let b = ''; res.on('data', (d) => b += d); res.on('end', () => resolve({ status: res.statusCode, body: b, headers: res.headers }));
    });
    req.on('error', reject); req.setTimeout(15000, () => req.destroy(new Error('timeout')));
    if (body) req.write(body);
    req.end();
  });
}
// Add one Match & Replace rule through Burp's "Add match/replace rule" dialog (R79 P61).
async function addRule(page, { kind, mode = 'literal', pattern, replacement, filter = '' }) {
  await mrh.addRule(page, { kind, mode, pattern, replacement, filter });
  return (await mrh.ruleCount(page, 'http')) - 1;
}
(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const originPort = await freePort();
  let lastBody = null;
  const origin = http.createServer((req, res) => {
    const u = new URL(req.url, `http://127.0.0.1:${originPort}`);
    if (u.pathname === '/last') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ lastBody }));
      return;
    }
    if (u.pathname === '/rform') {
      res.setHeader('Content-Type', 'application/x-www-form-urlencoded');
      res.setHeader('Cache-Control', 'no-store');
      res.end('state=abc&user=bob&keep=raw%20value');
      return;
    }
    let b = '';
    req.on('data', (d) => b += d);
    req.on('end', () => {
      lastBody = b;
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end('<html><body>ok</body></html>');
    });
  });
  await new Promise((r) => origin.listen(originPort, '127.0.0.1', r));
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  await __dlg.install(page);
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'mr-multipart-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(650);

    const proxyText = (await page.locator('#proxy-addr-text').innerText()).trim();
    const [ph, pp] = proxyText.split(':');
    const proxy = { host: ph || '127.0.0.1', port: Number(pp || 8080) };

    // ---- UI: the new kinds and the Name filter column exist -------------------------------
    // Match & Replace is Proxy -> Match and replace (a Proxy sub-tab, not a Settings page).
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="matchreplace"]').click();
    await page.waitForSelector('#mr-add', { timeout: 10000 });
    // R79 P61 — the rule list is read-only; kinds and the Name filter live in the rule dialog.
    const kinds = await mrh.kindValues(page, 'http');
    for (const k of ['request_multipart_name', 'request_multipart_value', 'response_parameter_name', 'response_parameter_value']) {
      if (!kinds.includes(k)) throw new Error('rule kind missing from the UI: ' + k);
    }
    await page.locator('#mr-add').click();
    await page.waitForSelector('#mr-dialog-overlay .mr-dialog', { timeout: 6000 });
    if (await page.locator('#mr-f-filter').count() !== 1) throw new Error('Name filter field missing from the rule dialog');
    const dlgText = (await page.locator('#mr-dialog-overlay').innerText()).replace(/\s+/g, ' ');
    if (!/Name filter/i.test(dlgText)) throw new Error('Name filter label missing from the rule dialog: ' + dlgText.slice(0, 160));
    await page.locator('#mr-cancel').click();
    await page.waitForFunction(() => !document.querySelector('#mr-dialog-overlay'), null, { timeout: 6000 });
    const helpText = (await page.locator('.settings-card').first().innerText()).replace(/\s+/g, ' ');
    if (/not implemented yet/i.test(helpText)) throw new Error('the rules page still says part of this is not implemented');
    step('uiSurface', { kinds: kinds.length, newKinds: 4, filterField: true, staleNoteRemoved: true });

    // ---- rule 1 + 2: multipart part name and (filtered) part value ------------------------
    await addRule(page, { kind: 'request_multipart_name', pattern: 'username', replacement: 'user_name' });
    await addRule(page, { kind: 'request_multipart_value', pattern: 'user', replacement: 'admin', filter: '^role$' });
    // ---- rule 3 + 4: response form parameter name and (filtered) value --------------------
    await addRule(page, { kind: 'response_parameter_name', pattern: 'state', replacement: 'status' });
    await addRule(page, { kind: 'response_parameter_value', pattern: 'bob', replacement: 'alice', filter: '^user$' });
    await __autosave.mrSaved(page);
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(SHOT_DIR, '94-matchreplace-multipart-rules.png') });
    step('rulesSaved', { rules: await mrh.ruleCount(page, 'http'), items: await mrh.ruleCol(page, 'http', 'Item') });

    // ---- multipart request: the ORIGIN sees the rewritten body ----------------------------
    const boundary = 'X1';
    const mpBody = `--${boundary}\r\nContent-Disposition: form-data; name="username"\r\n\r\nalice\r\n--${boundary}\r\nContent-Disposition: form-data; name="role"\r\n\r\nuser\r\n--${boundary}--\r\n`;
    const sent = await sendViaProxy(proxy, {
      method: 'POST', target: `http://127.0.0.1:${originPort}/form`,
      headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}`, 'Content-Length': Buffer.byteLength(mpBody) },
      body: mpBody,
    });
    if (sent.status !== 200) throw new Error('multipart POST through the proxy failed: ' + sent.status);
    await page.waitForTimeout(300);
    const seen = await new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port: originPort, path: '/last' }, (res) => {
        let b = ''; res.on('data', (d) => b += d); res.on('end', () => resolve(JSON.parse(b)));
      }).on('error', reject);
    });
    const got = String(seen.lastBody || '');
    if (!got.includes('name="user_name"')) throw new Error('part name not rewritten for the origin: ' + JSON.stringify(got));
    if (!/\r\n\r\nadmin\r\n/.test(got)) throw new Error('role part value not rewritten for the origin: ' + JSON.stringify(got));
    if (!got.includes('\r\n\r\nalice\r\n')) throw new Error('username part value must be untouched (name filter ^role$): ' + JSON.stringify(got));
    if (!got.startsWith(`--${boundary}\r\n`) || !got.endsWith(`--${boundary}--\r\n`)) throw new Error('multipart framing changed: ' + JSON.stringify(got));
    step('multipartRewrittenAtOrigin', { nameRenamed: true, valueRewritten: true, otherPartUntouched: true, framing: 'preserved' });

    // ---- response form: the CLIENT sees the rewritten body --------------------------------
    const resp = await sendViaProxy(proxy, { target: `http://127.0.0.1:${originPort}/rform` });
    if (resp.status !== 200) throw new Error('form response through the proxy failed: ' + resp.status);
    const rb = resp.body;
    if (!rb.startsWith('status=abc&')) throw new Error('response parameter name not rewritten for the client: ' + JSON.stringify(rb));
    if (!rb.includes('user=alice')) throw new Error('response parameter value not rewritten: ' + JSON.stringify(rb));
    if (!rb.includes('keep=raw%20value')) throw new Error('an unfiltered parameter was re-encoded: ' + JSON.stringify(rb));
    step('responseFormRewrittenAtClient', { body: rb });

    // ---- reload: rules and their name filters persist -------------------------------------
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#nav-tabs', { timeout: 12000 });
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="matchreplace"]').click();
    await page.waitForSelector('#mr-http-table tbody tr[data-idx]', { timeout: 10000 });
    // the Name filter lives in the dialog now: open each rule and read it back
    const n = await mrh.ruleCount(page, 'http');
    const filters = [];
    for (let i = 0; i < n; i++) {
      await page.locator(`#mr-http-table tbody tr[data-idx="${i}"]`).click();
      await page.locator('#mr-edit').click();
      await page.waitForSelector('#mr-dialog-overlay .mr-dialog', { timeout: 6000 });
      filters.push(await page.locator('#mr-f-filter').inputValue());
      await page.locator('#mr-cancel').click();
      await page.waitForFunction(() => !document.querySelector('#mr-dialog-overlay'), null, { timeout: 6000 });
    }
    if (!filters.includes('^role$') || !filters.includes('^user$')) throw new Error('name filters did not persist: ' + JSON.stringify(filters));
    const kindsAfter = await mrh.ruleCol(page, 'http', 'Item');
    if (!kindsAfter.includes('Request multipart part value') || !kindsAfter.includes('Response form parameter name')) throw new Error('rule kinds did not persist: ' + JSON.stringify(kindsAfter));
    step('persistsAcrossReload', { filters, rules: kindsAfter.length });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R78 C4 MATCHREPLACE SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '95-matchreplace-multipart-failure.png') }); } catch (_) {}
  } finally { await browser.close(); try { origin.close(); } catch (_) {} }
  fs.writeFileSync(path.join(SHOT_DIR, 'matchreplace-multipart-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
