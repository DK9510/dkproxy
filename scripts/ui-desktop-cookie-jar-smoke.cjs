// R63 smoke (new feature only) — Cookie jar manager (Repeater tab tools → Cookies…):
//   list cookies set by responses when "Use cookie jar" is on; edit a cookie value; add a cookie;
//   delete a cookie; clear the jar — each verified end-to-end by what the origin receives in the
//   Cookie header on the next jar-carrying request; empty state; Esc closes.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __dlg = require('./lib/app-dialog.cjs'); // R79 P10 in-app dialogs
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.R63_ORIGIN_PORT || 19701);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(300); }
async function setReq(page, target, pathAndQuery) {
  const ta = page.locator('#rp-grid textarea.msg-textarea').first();
  await ta.waitFor({ timeout: 8000 });
  await ta.fill(`GET ${pathAndQuery} HTTP/1.1\nHost: ${target}\n\n`);
  await page.waitForTimeout(300);
}
async function sendAndWait(page) {
  await page.locator('#rp-send').click();
  await page.waitForFunction(() => { const t = document.querySelector('#rp-status')?.textContent || ''; return /\d{3}/.test(t) && !/Sending/.test(t); }, null, { timeout: 12000 });
  await page.waitForTimeout(450);
}
async function respText(page) { return page.evaluate(() => { const ps = document.querySelectorAll('#rp-grid .msg-pane'); const ta = ps[1] && ps[1].querySelector('textarea.msg-textarea'); return ta ? ta.value : ''; }); }
async function jarRows(page) { return page.evaluate(() => Array.from(document.querySelectorAll('#cj-table tbody tr')).map((tr) => tr.innerText.replace(/\s+/g, ' ').trim())); }
async function openJar(page) {
  await page.locator('#rp-cookie-jar-open').click();
  await page.waitForSelector('#cj-root .cj-modal', { timeout: 6000 });
  await page.waitForTimeout(350);
}
(async () => {
  const origin = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (u.pathname === '/set-cookie') {
      res.setHeader('Set-Cookie', ['sid=abc123; Path=/; HttpOnly', 'theme=dark; Path=/']);
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('cookies set');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('cookie:' + (req.headers.cookie || ''));
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  const page = await context.newPage();
  await __dlg.install(page);
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'r63-' + Date.now();
  const HOST = `127.0.0.1:${ORIGIN_PORT}`;
  const DOMAIN = '127.0.0.1';
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(700);

    await nav(page, 'repeater');
    await page.waitForSelector('#rp-cookie-jar-open', { timeout: 10000 });
    if (!(await page.locator('#rp-cookiejar').isChecked())) await page.locator('#rp-cookiejar').check();
    await setReq(page, HOST, '/set-cookie');
    await sendAndWait(page);
    await setReq(page, HOST, '/check');
    await sendAndWait(page);
    let body = await respText(page);
    if (!body.includes('sid=abc123') || !body.includes('theme=dark')) throw new Error('origin should receive both cookies: ' + body.slice(0, 200));
    step('cookiesSeeded', { originSaw: 'sid=abc123 + theme=dark' });

    // ================= 1. Open Cookies… → list =================
    await openJar(page);
    await page.waitForSelector('#cj-table tbody tr', { timeout: 8000 });
    let rows = await jarRows(page);
    if (rows.length !== 2) throw new Error('expected 2 jar rows: ' + JSON.stringify(rows));
    const sidRow = rows.find((r) => r.includes('sid')) || '';
    const themeRow = rows.find((r) => r.includes('theme')) || '';
    if (!sidRow.includes('abc123') || !sidRow.includes(DOMAIN) || !sidRow.includes('✓')) throw new Error('sid row wrong (value/domain/httponly): ' + sidRow);
    if (!themeRow.includes('dark')) throw new Error('theme row wrong: ' + themeRow);
    if ((await page.locator('#cj-count').innerText()).trim() !== '2 cookie(s)') throw new Error('count pill wrong: ' + await page.locator('#cj-count').innerText());
    await page.screenshot({ path: path.join(SHOT_DIR, 'r63-cookie-jar.png') });
    step('listJar', { count: rows.length, sid: sidRow, theme: themeRow });

    // ================= 2. Edit theme dark → light =================
    await page.locator('#cj-table tbody tr').filter({ hasText: 'theme' }).locator('.cj-edit').click();
    await page.waitForTimeout(300);
    if ((await page.locator('#cj-f-name').inputValue()) !== 'theme' || (await page.locator('#cj-f-value').inputValue()) !== 'dark') throw new Error('edit form not prefilled: name=' + await page.locator('#cj-f-name').inputValue() + ' value=' + await page.locator('#cj-f-value').inputValue());
    if (!(await page.locator('#cj-form .cj-form-title').innerText()).includes('Edit cookie')) throw new Error('form title should say Edit cookie');
    await page.locator('#cj-f-value').fill('light');
    await page.locator('#cj-save').click();
    await page.waitForFunction(() => /Cookie saved: theme/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 6000 });
    await page.waitForTimeout(350);
    rows = await jarRows(page);
    if (!rows.some((r) => r.includes('theme') && r.includes('light')) || rows.some((r) => r.includes('theme') && r.includes('dark'))) throw new Error('edited cookie not shown: ' + JSON.stringify(rows));
    await page.locator('#cj-close').click();
    await page.waitForTimeout(300);
    await setReq(page, HOST, '/check');
    await sendAndWait(page);
    body = await respText(page);
    if (!body.includes('theme=light') || body.includes('theme=dark') || !body.includes('sid=abc123')) throw new Error('origin should see edited cookie theme=light: ' + body.slice(0, 200));
    step('editCookie', { theme: 'dark → light', originSawEdited: true });

    // ================= 3. Add cookie extra=xyz =================
    await openJar(page);
    await page.waitForSelector('#cj-table tbody tr', { timeout: 8000 });
    if (!(await page.locator('#cj-form .cj-form-title').innerText()).includes('Add cookie')) throw new Error('form should be in Add mode after edit');
    await page.locator('#cj-f-domain').fill(DOMAIN);
    await page.locator('#cj-f-path').fill('/');
    await page.locator('#cj-f-name').fill('extra');
    await page.locator('#cj-f-value').fill('xyz');
    await page.locator('#cj-save').click();
    await page.waitForFunction(() => /Cookie saved: extra/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 6000 });
    await page.waitForTimeout(350);
    rows = await jarRows(page);
    if (rows.length !== 3 || !rows.some((r) => r.includes('extra') && r.includes('xyz'))) throw new Error('added cookie not listed: ' + JSON.stringify(rows));
    await page.locator('#cj-close').click();
    await page.waitForTimeout(300);
    await setReq(page, HOST, '/check');
    await sendAndWait(page);
    body = await respText(page);
    if (!body.includes('extra=xyz') || !body.includes('theme=light') || !body.includes('sid=abc123')) throw new Error('origin should see added cookie extra=xyz: ' + body.slice(0, 220));
    step('addCookie', { added: 'extra=xyz', originSawAdded: true });

    // ================= 4. Delete theme =================
    await openJar(page);
    await page.waitForSelector('#cj-table tbody tr', { timeout: 8000 });
    await page.locator('#cj-table tbody tr').filter({ hasText: 'theme' }).locator('.cj-del').click();
    await page.waitForFunction(() => /Cookie deleted: theme/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 6000 });
    await page.waitForFunction(() => document.querySelectorAll('#cj-table tbody tr').length === 2, null, { timeout: 6000 });
    rows = await jarRows(page);
    if (rows.some((r) => r.includes('theme'))) throw new Error('deleted cookie still listed: ' + JSON.stringify(rows));
    await page.locator('#cj-close').click();
    await page.waitForTimeout(300);
    await setReq(page, HOST, '/check');
    await sendAndWait(page);
    body = await respText(page);
    if (body.includes('theme=') || !body.includes('sid=abc123') || !body.includes('extra=xyz')) throw new Error('origin should not see deleted cookie theme: ' + body.slice(0, 220));
    step('deleteCookie', { deleted: 'theme', originStillSees: 'sid=abc123 + extra=xyz' });

    // ================= 5. Clear jar =================
    await openJar(page);
    await page.waitForSelector('#cj-table tbody tr', { timeout: 8000 });
    await __dlg.plan(page, { accept: true });
    await page.locator('#cj-clear').click();
    await page.waitForFunction(() => /Cookie jar cleared/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 6000 });
    await page.waitForSelector('#cj-empty', { timeout: 6000 });
    if ((await page.locator('#cj-count').innerText()).trim() !== '0 cookie(s)') throw new Error('count should be 0 after clear: ' + await page.locator('#cj-count').innerText());
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.getElementById('cj-root'), null, { timeout: 5000 });
    await setReq(page, HOST, '/check');
    await sendAndWait(page);
    body = await respText(page);
    if (!/cookie:\s*$/.test(body.replace(/\r/g, '')) && !body.includes('cookie:\n') && !/cookie:$/.test(body.trim())) throw new Error('origin should receive no cookies after clear: ' + JSON.stringify(body.slice(-80)));
    if (body.includes('sid=') || body.includes('extra=')) throw new Error('origin still sees cookies after clear: ' + body.slice(0, 200));
    // reopen → empty state
    await openJar(page);
    await page.waitForSelector('#cj-empty', { timeout: 6000 });
    await page.locator('#cj-close').click();
    step('clearJar', { cleared: true, originSawNoCookies: true, emptyState: true, escClosedEarlier: true });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R63 SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r63-failure.png') }); } catch (_) {}
  } finally { await context.close(); await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'r63-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
