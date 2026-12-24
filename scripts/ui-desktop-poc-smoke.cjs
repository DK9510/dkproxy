// Engagement PoCs smoke: CSRF form POST (auto-submit toggle, copy), JSON fetch PoC,
// clickjacking overlay (target URL, opacity/offsets/decoy, regenerate), history context menu.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.ORIGIN_PORT || 19336);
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
  const origin = http.createServer((req, res) => {
    let b = ''; req.on('data', (d) => b += d); req.on('end', () => {
      if (req.url.startsWith('/page')) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end('<html><title>victim page</title><body><button>Delete account</button></body></html>'); return; }
      res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('ok ' + req.method + ' ' + req.url);
    });
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'poc-' + Date.now();
  const htmlValue = async () => await page.locator('#poc-html').inputValue();
  const waitHtml = async (substr) => page.waitForFunction((s) => (document.querySelector('#poc-html')?.value || '').includes(s), substr, { timeout: 8000 });
  const clickRow = async (text) => { await page.locator('#history-table tbody tr').filter({ hasText: text }).first().click(); await page.waitForSelector('#history-detail .inspector', { timeout: 6000 }); await page.waitForTimeout(250); };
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
    await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/page?q=hello+world&x=1`);
    await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/api/items?src=form`, 'POST', 'name=Alice+Smith&role=admin&x=%3Ctag%3E', { 'Content-Type': 'application/x-www-form-urlencoded' });
    await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/api/json?src=json`, 'POST', '{"user":"bob","note":"</script><b>x</b>"}', { 'Content-Type': 'application/json; charset=utf-8' });
    await page.waitForTimeout(700);
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForFunction(() => document.querySelectorAll('#history-table tbody tr').length === 3, null, { timeout: 10000 });

    // ---- CSRF: form-urlencoded POST ----
    await clickRow('/api/items');
    // R79: PoC actions live in the row context menu (the detail toolbar buttons were removed).
    await page.locator('#history-table tbody tr.selected').first().click({ button: 'right' });
    await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 6000 });
    const menuActs = await page.locator('#ctx-menu button[data-act]').evaluateAll((els) => els.map((e) => e.dataset.act));
    if (!menuActs.includes('csrf-poc') || !menuActs.includes('clickjack-poc')) throw new Error('flow context menu is missing the PoC actions: ' + menuActs.join(','));
    await page.locator('#ctx-menu button[data-act="csrf-poc"]').click();
    await page.waitForTimeout(300);
    await page.waitForSelector('#poc-root', { timeout: 6000 });
    await waitHtml('<form action=');
    let html = await htmlValue();
    for (const want of [
      '<form action="http://127.0.0.1:' + ORIGIN_PORT + '/api/items?src=form" method="POST">',
      'name="name" value="Alice Smith"', 'name="role" value="admin"', 'name="x" value="&lt;tag&gt;"',
      'onload="document.forms[0].submit()"', '<input type="submit" value="Submit request">',
    ]) if (!html.includes(want)) throw new Error('CSRF form HTML missing ' + want + ':\n' + html);
    const mode1 = (await page.locator('#poc-mode').innerText()).trim();
    if (mode1 !== 'Mode: form-post') throw new Error('CSRF form mode wrong: ' + mode1);
    // Auto-submit toggle regenerates without onload.
    await page.locator('#poc-auto').uncheck();
    await page.waitForFunction(() => !(document.querySelector('#poc-html')?.value || '').includes('onload=') && (document.querySelector('#poc-html')?.value || '').includes('<form action='), null, { timeout: 8000 });
    html = await htmlValue();
    if (!html.includes('type="submit"') || !html.includes('method="POST"')) throw new Error('manual CSRF HTML wrong');
    await page.locator('#poc-auto').check();
    await waitHtml('onload="document.forms[0].submit()"');
    // Copy HTML to clipboard.
    await page.locator('#poc-copy').click();
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('PoC HTML copied'), null, { timeout: 6000 });
    const clip = await page.evaluate(async () => await navigator.clipboard.readText());
    const clipNorm = clip.replace(/\r\n/g, '\n');
    if (clipNorm !== (await htmlValue()).replace(/\r\n/g, '\n')) throw new Error('PoC clipboard content differs from preview: clip=' + clip.slice(0, 80) + ' preview=' + (await htmlValue()).slice(0, 80));
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(SHOT_DIR, '61-poc-csrf.png') });
    step('csrfForm', { mode: mode1, autoSubmitToggle: true, clipboardMatches: true, len: html.length });
    await page.locator('#poc-close').click();
    await page.waitForFunction(() => !document.querySelector('#poc-root'), null, { timeout: 4000 });

    // ---- CSRF: JSON POST -> fetch() ----
    await clickRow('/api/json');
    await flowCtx(page, 'csrf-poc');
    await page.waitForSelector('#poc-root', { timeout: 6000 });
    await waitHtml('fetch(');
    html = await htmlValue();
    for (const want of [
      'fetch("http://127.0.0.1:' + ORIGIN_PORT + '/api/json?src=json", {',
      'method: "POST",', "mode: 'no-cors',", "credentials: 'include',",
      `'Content-Type': "application/json; charset=utf-8"`, '\\u003c/script\\u003e',
    ]) if (!html.includes(want)) throw new Error('CSRF fetch HTML missing ' + want + ':\n' + html);
    if ((html.match(/<\/script>/g) || []).length !== 1) throw new Error('fetch PoC must contain exactly one closing script tag');
    const mode2 = (await page.locator('#poc-mode').innerText()).trim();
    if (mode2 !== 'Mode: fetch') throw new Error('CSRF fetch mode wrong: ' + mode2);
    step('csrfFetch', { mode: mode2, safeScriptClose: true, len: html.length });
    await page.locator('#poc-close').click();
    await page.waitForFunction(() => !document.querySelector('#poc-root'), null, { timeout: 4000 });

    // ---- Clickjacking on the GET page ----
    await clickRow('/page');
    await flowCtx(page, 'clickjack-poc');
    await page.waitForSelector('#poc-root', { timeout: 6000 });
    await waitHtml('<iframe');
    const targetVal = await page.locator('#poc-target').inputValue();
    if (!targetVal.includes('/page?q=hello+world&x=1')) throw new Error('clickjack target prefill wrong: ' + targetVal);
    let cj = await htmlValue();
    if (!cj.includes('<iframe id="target" src="' + targetVal.replace(/&/g, '&amp;') + '"></iframe>') || !cj.includes('opacity: 0.7;')) throw new Error('initial clickjack HTML wrong:\n' + cj);
    await page.locator('#poc-opacity').fill('40');
    await page.locator('#poc-offx').fill('30');
    await page.locator('#poc-offy').fill('-12');
    await page.locator('#poc-decoy').fill('Open <b>prize</b> & win');
    await page.locator('#poc-regen').click();
    await page.waitForFunction(() => { const v = document.querySelector('#poc-html')?.value || ''; return v.includes('opacity: 0.4;') && v.includes('top: -12px; left: 30px;'); }, null, { timeout: 8000 });
    cj = await htmlValue();
    if (!cj.includes('<div id="decoy">Open &lt;b&gt;prize&lt;/b&gt; &amp; win</div>') || !cj.includes('X-Frame-Options') || !cj.includes('frame-ancestors')) throw new Error('regenerated clickjack HTML wrong:\n' + cj);
    const mode3 = (await page.locator('#poc-mode').innerText()).trim();
    if (mode3 !== 'Mode: iframe overlay') throw new Error('clickjack mode wrong: ' + mode3);
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(SHOT_DIR, '62-poc-clickjack.png') });
    step('clickjack', { target: targetVal, opacity: '0.4', offsets: [30, -12], decoyEscaped: true, mode: mode3 });
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#poc-root'), null, { timeout: 4000 });

    // ---- history context menu entry + Escape close ----
    await page.locator('#history-table tbody tr').filter({ hasText: '/api/items' }).first().click({ button: 'right' });
    await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 5000 });
    const menuText = (await page.locator('#ctx-menu').innerText()).replace(/\s+/g, ' ');
    if (!menuText.includes('CSRF PoC') || !menuText.includes('Clickjacking PoC')) throw new Error('context menu PoC entries missing: ' + menuText);
    await page.locator('#ctx-menu button[data-act="csrf-poc"]').click();
    await page.waitForSelector('#poc-root', { timeout: 6000 });
    await waitHtml('<form action="http://127.0.0.1:' + ORIGIN_PORT + '/api/items');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#poc-root'), null, { timeout: 4000 });
    step('contextMenu', { entries: true, openedFromMenu: true, escClosed: true });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('POC SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '64-poc-failure.png') }); } catch (_) {}
  } finally { await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'poc-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();

// R79: the Proxy detail toolbar buttons moved into the flow row context menu. Open that menu on the
// selected (or first) history row and click the action.
async function flowCtx(page, act) {
  const sel = page.locator('#history-table tbody tr.selected').first();
  const row = (await sel.count()) ? sel : page.locator('#history-table tbody tr').first();
  await row.click({ button: 'right' });
  await page.waitForSelector(`#ctx-menu:not([hidden]) button[data-act="${act}"]`, { timeout: 6000 });
  await page.locator(`#ctx-menu button[data-act="${act}"]`).click();
  await page.waitForTimeout(350);
}
