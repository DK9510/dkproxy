// R56 smoke (new feature only) — Repeater redirects (Burp parity):
//   Redirects select Never / On-site only / In-scope only / Always; "Follow redirection" manual step
//   button on an unfollowed 3xx; same-domain vs in-scope vs always following; cookies set on a
//   redirect response are processed on the followed hop; Settings → Tools → Repeater default
//   redirect mode feeds new tabs; per-tab mode persists across reload.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.R56_ORIGIN_PORT || 19641);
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
  await page.waitForFunction(() => { const t = document.querySelector('#rp-status')?.textContent || ''; return /\d{3}|error/i.test(t) && !/Sending/.test(t); }, null, { timeout: 12000 });
  await page.waitForTimeout(350);
}
async function status(page) { return (await page.locator('#rp-status').innerText()).trim(); }
async function respText(page) { return page.evaluate(() => { const ps = document.querySelectorAll('#rp-grid .msg-pane'); const ta = ps[1] && ps[1].querySelector('textarea.msg-textarea'); return ta ? ta.value : ''; }); }
async function setMode(page, mode) {
  await page.locator('#rp-redirect-mode').selectOption(mode);
  await page.waitForTimeout(200);
}
async function saveSettings(page) { await page.locator('#btn-save-settings').click(); await page.waitForFunction(() => /Settings saved/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 7000 }); await page.waitForTimeout(300); }
(async () => {
  const origin = http.createServer((req, res) => {
    const u = new URL(req.url, `http://127.0.0.1:${ORIGIN_PORT}`);
    if (u.pathname === '/start' || u.pathname === '/offsite' || u.pathname === '/cookie') {
      const host = req.headers.host || '';
      let to = '/end';
      if (u.pathname === '/offsite') to = `http://localhost:${ORIGIN_PORT}/elsewhere`;
      if (u.pathname === '/cookie') { res.setHeader('Set-Cookie', 'sid=abc123; Path=/'); to = '/cookie-end'; }
      res.writeHead(302, { Location: to, 'Content-Type': 'text/plain' });
      res.end('redirecting to ' + to + ' (host ' + host + ')');
      return;
    }
    if (u.pathname === '/end') { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('REDIRECT-LANDED'); return; }
    if (u.pathname === '/elsewhere') { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('OFFSITE-LANDED'); return; }
    if (u.pathname === '/cookie-end') { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('cookie-end saw: ' + (req.headers.cookie || '(none)')); return; }
    res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('plain ' + u.pathname);
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  const page = await context.newPage();
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'r56-' + Date.now();
  const HOST = `127.0.0.1:${ORIGIN_PORT}`;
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
    await page.waitForSelector('#rp-redirect-mode', { timeout: 10000 });
    const modeOpts = (await page.locator('#rp-redirect-mode option').allInnerTexts()).map((x) => x.trim());
    if (JSON.stringify(modeOpts) !== JSON.stringify(['Never', 'On-site only', 'In-scope only', 'Always'])) throw new Error('redirect mode options wrong: ' + JSON.stringify(modeOpts));
    if ((await page.locator('#rp-redirect-mode').inputValue()) !== 'never') throw new Error('default tab redirect mode should be never');
    step('redirectModeControl', { options: modeOpts, defaultMode: 'never' });

    // 1) never + manual Follow redirection
    await setReq(page, HOST, '/start');
    await sendAndWait(page);
    if (!(await status(page)).startsWith('302')) throw new Error('never mode should return 302: ' + await status(page));
    if (!(await page.locator('#rp-follow-redirect').count())) throw new Error('Follow redirection button missing on unfollowed 302');
    const btnTxt = (await page.locator('#rp-follow-redirect').innerText()).trim();
    if (!/Follow redirection/i.test(btnTxt)) throw new Error('follow button label wrong: ' + btnTxt);
    await page.screenshot({ path: path.join(SHOT_DIR, 'r56-repeater-follow-redirection.png') });
    await page.locator('#rp-follow-redirect').click();
    await page.waitForFunction(() => /REDIRECT-LANDED/.test(Array.from(document.querySelectorAll('#rp-grid textarea.msg-textarea')).map((t) => t.value).join('\n')), null, { timeout: 12000 });
    await page.waitForTimeout(500);
    const afterFollowReq = await page.locator('#rp-grid textarea.msg-textarea').first().inputValue();
    if (!afterFollowReq.startsWith(`GET /end HTTP/1.1`) || !afterFollowReq.includes(`Host: ${HOST}`)) throw new Error('manual follow did not step to /end with Host: ' + JSON.stringify(afterFollowReq.slice(0, 120)));
    if (!(await status(page)).startsWith('200')) throw new Error('manual follow final status not 200: ' + await status(page));
    if (await page.locator('#rp-follow-redirect').count()) throw new Error('Follow redirection button should disappear after landing');
    step('neverAndManualFollow', { firstSend: '302 with Follow redirection button', buttonLabel: btnTxt, manualStepRequest: 'GET /end HTTP/1.1', landed: '200 REDIRECT-LANDED' });

    // 2) Always
    await setReq(page, HOST, '/start');
    await setMode(page, 'always');
    await sendAndWait(page);
    if (!(await status(page)).startsWith('200') || !(await respText(page)).includes('REDIRECT-LANDED')) throw new Error('always mode should auto-follow: ' + await status(page));
    if (await page.locator('#rp-follow-redirect').count()) throw new Error('follow button should not show in always mode');
    step('alwaysMode', { status: await status(page), body: 'REDIRECT-LANDED', followButton: false });

    // 3) On-site only
    await setMode(page, 'onsite');
    await setReq(page, HOST, '/offsite');
    await sendAndWait(page);
    if (!(await status(page)).startsWith('302')) throw new Error('onsite should not follow off-site redirect: ' + await status(page));
    if (!(await page.locator('#rp-follow-redirect').count())) throw new Error('follow button missing for blocked off-site redirect');
    await setReq(page, HOST, '/start');
    await sendAndWait(page);
    if (!(await status(page)).startsWith('200') || !(await respText(page)).includes('REDIRECT-LANDED')) throw new Error('onsite should follow same-host redirect: ' + await status(page));
    step('onsiteMode', { offsite: '302 not followed + follow button', sameHost: '200 followed' });

    // 4) In-scope only
    // scope includes only 127.0.0.1 → same-host redirect followed, localhost redirect blocked
    await nav(page, 'settings');
    await page.waitForSelector('.settings-side [data-settings-page="project-scope"]', { timeout: 8000 });
    await page.locator('.settings-side [data-settings-page="project-scope"]').click();
    await page.waitForSelector('#set-scope-include', { timeout: 6000 });
    await page.locator('#set-scope-include').fill(`http://127.0.0.1:${ORIGIN_PORT}/*`);
    await saveSettings(page);
    await nav(page, 'repeater');
    await page.waitForSelector('#rp-redirect-mode', { timeout: 8000 });
    await setMode(page, 'inscope');
    await setReq(page, HOST, '/offsite');
    await sendAndWait(page);
    if (!(await status(page)).startsWith('302')) throw new Error('inscope should not follow out-of-scope localhost redirect: ' + await status(page));
    if (!(await page.locator('#rp-follow-redirect').count())) throw new Error('follow button missing for out-of-scope redirect');
    await setReq(page, HOST, '/start');
    await sendAndWait(page);
    if (!(await status(page)).startsWith('200')) throw new Error('inscope should follow in-scope same-host redirect: ' + await status(page));
    // widen scope to localhost → offsite followed
    await nav(page, 'settings');
    await page.locator('.settings-side [data-settings-page="project-scope"]').click();
    await page.waitForSelector('#set-scope-include', { timeout: 6000 });
    await page.locator('#set-scope-include').fill(`http://127.0.0.1:${ORIGIN_PORT}/*\nhttp://localhost:${ORIGIN_PORT}/*`);
    await saveSettings(page);
    await nav(page, 'repeater');
    await page.waitForSelector('#rp-redirect-mode', { timeout: 8000 });
    await setReq(page, HOST, '/offsite');
    await sendAndWait(page);
    await page.waitForFunction(() => /OFFSITE-LANDED/.test(Array.from(document.querySelectorAll('#rp-grid textarea.msg-textarea')).map((t) => t.value).join('\n')), null, { timeout: 10000 });
    if (!(await status(page)).startsWith('200')) throw new Error('inscope should follow after scope widened: ' + await status(page));
    step('inscopeMode', { outOfScope: '302 not followed + follow button', inScopeSameHost: '200 followed', inScopeWidened: '200 OFFSITE-LANDED' });

    // 5) Cookies processed in redirects (no cookie jar needed)
    await setMode(page, 'always');
    await setReq(page, HOST, '/cookie');
    await sendAndWait(page);
    const cookieResp = await respText(page);
    if (!cookieResp.includes('cookie-end saw: sid=abc123')) throw new Error('cookie set on redirect was not sent to the target hop: ' + cookieResp.slice(0, 200));
    step('cookiesInRedirects', { redirectSetCookie: 'sid=abc123', nextHopSaw: 'sid=abc123' });

    // 6) Settings → Tools → Repeater default redirect mode for new tabs
    await nav(page, 'settings');
    await page.waitForSelector('.settings-side [data-settings-page="repeater-tools"]', { timeout: 8000 });
    await page.locator('.settings-side [data-settings-page="repeater-tools"]').click();
    await page.waitForSelector('#set-repeater-redirect-mode', { timeout: 6000 });
    await page.locator('#set-repeater-redirect-mode').selectOption('onsite');
    await saveSettings(page);
    await nav(page, 'repeater');
    await page.waitForSelector('#rtab-add', { timeout: 8000 });
    await page.locator('#rtab-add').click();
    await page.waitForTimeout(400);
    if ((await page.locator('#rp-redirect-mode').inputValue()) !== 'onsite') throw new Error('new tab default mode should be onsite: ' + await page.locator('#rp-redirect-mode').inputValue());
    if (await page.locator('#rp-follow').isChecked()) throw new Error('legacy follow checkbox should be unchecked for onsite');
    await page.locator('#rtab-add').click();
    await page.waitForTimeout(400);
    if ((await page.locator('#rp-redirect-mode').inputValue()) !== 'onsite') throw new Error('second new tab should also default onsite');
    step('settingsDefaultMode', { setting: 'onsite', newTabMode: 'onsite', legacyFollowChecked: false });

    // 7) Reload: per-tab mode (always on the tab we used earlier / onsite) persists
    // current active tab is the second new tab with onsite; set always on first tab to verify both
    await page.locator('#repeater-tabs .rtab').first().click();
    await page.waitForTimeout(350);
    await setMode(page, 'always');
    await page.waitForTimeout(300);
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 10000 });
    await page.waitForTimeout(900);
    await nav(page, 'repeater');
    await page.waitForSelector('#rp-redirect-mode', { timeout: 10000 });
    await page.waitForTimeout(300);
    const restoredFirst = await page.locator('#rp-redirect-mode').inputValue();
    if (restoredFirst !== 'always') throw new Error('saved tab redirect mode not restored: ' + restoredFirst);
    if (!(await page.locator('#rp-follow').isChecked())) throw new Error('legacy follow mirror should be checked for always');
    step('reloadPersistence', { restoredMode: restoredFirst, legacyFollowMirror: true });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R56 SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r56-failure.png') }); } catch (_) {}
  } finally { await context.close(); await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'r56-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
