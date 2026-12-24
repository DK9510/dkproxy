// R79 P44 smoke - Settings -> Tools -> Proxy: Burp's "Edit proxy listener -> Request handling"
// options (Redirect to host / Redirect to port / Force use of TLS / Support invisible proxying), live.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __autosave = require('./lib/settings-autosave.cjs');
const __dlg = require('./lib/app-dialog.cjs');
const fs = require('fs');
const http = require('http');
const net = require('net');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('OK ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(300); }
async function openProxySettings(page) {
  await nav(page, 'settings');
  await page.waitForSelector('.settings-side [data-settings-page="proxy"]', { timeout: 8000 });
  await page.locator('.settings-side [data-settings-page="proxy"]').click();
  await page.waitForSelector('#set-proxy-redirect-host', { timeout: 6000 });
  await page.waitForTimeout(400);
}
async function save(page) { await __autosave.saved(page); await page.waitForTimeout(400); }

// one proxy-style request (absolute URI in the request line) through the listener
function viaProxy(proxyAddr, absUrl, hostHeader) {
  return new Promise((res, rej) => {
    const [h, p] = proxyAddr.split(':');
    const rq = http.request({ host: h, port: Number(p), method: 'GET', path: absUrl, headers: { Host: hostHeader, Connection: 'close' }, timeout: 9000 }, (rs) => {
      let b = ''; rs.setEncoding('utf8'); rs.on('data', (c) => { b += c; }); rs.on('end', () => res({ status: rs.statusCode, body: b }));
    });
    rq.on('error', rej); rq.setTimeout(9000, () => rq.destroy(new Error('proxy timeout'))); rq.end();
  });
}
// a request that is NOT proxy-style: relative URI straight to the listener (what an "invisible" client sends)
function relativeToListener(proxyAddr, path, hostHeader) {
  return new Promise((res, rej) => {
    const [h, p] = proxyAddr.split(':');
    const s = net.connect(Number(p), h, () => {
      s.write(`GET ${path} HTTP/1.1\r\nHost: ${hostHeader}\r\nConnection: close\r\n\r\n`);
    });
    let b = '';
    s.setEncoding('utf8');
    s.setTimeout(9000, () => s.destroy(new Error('relative request timeout')));
    s.on('data', (c) => { b += c; });
    s.on('end', () => res(b));
    s.on('error', rej);
  });
}

(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  const page = await context.newPage();
  await __dlg.install(page);
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'r79p44-' + Date.now();
  let origin = null;
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(700);
    const proxyAddr = (await page.locator('#proxy-addr-text').innerText()).trim();
    if (!/^127\.0\.0\.1:\d+$/.test(proxyAddr)) throw new Error('proxy address not available: ' + proxyAddr);

    // origin the redirect points at (records Host + path of what actually arrives)
    const seen = [];
    origin = http.createServer((req, res) => {
      seen.push({ host: req.headers.host || '', path: req.url || '', method: req.method || '' });
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('listener-origin:' + req.url);
    });
    await new Promise((r) => origin.listen(0, '127.0.0.1', r));
    const OPORT = origin.address().port;

    // 1. the four Burp controls exist on Settings -> Tools -> Proxy with their defaults
    await openProxySettings(page);
    for (const id of ['#set-proxy-redirect-host', '#set-proxy-redirect-port', '#set-proxy-force-tls', '#set-proxy-invisible']) {
      if (!(await page.locator(id).count())) throw new Error('control missing: ' + id);
    }
    if ((await page.locator('#set-proxy-redirect-host').inputValue()) !== '') throw new Error('Redirect to host should default to empty');
    if ((await page.locator('#set-proxy-redirect-port').inputValue()) !== '0') throw new Error('Redirect to port should default to 0');
    if (await page.locator('#set-proxy-force-tls').isChecked()) throw new Error('Force use of TLS should default to unchecked');
    if (await page.locator('#set-proxy-invisible').isChecked()) throw new Error('Support invisible proxying should default to unchecked');
    const bodyText = await page.locator('.settings-card').innerText();
    for (const words of ['Request handling', 'Redirect to host', 'Redirect to port', 'Force use of TLS', 'Invisible proxying', 'Support invisible proxying (enable only if needed)']) {
      if (!bodyText.includes(words)) throw new Error('page is missing the Burp text: ' + words);
    }
    step('controlsAndDefaults', { redirectHost: '', redirectPort: 0, forceTLS: false, invisible: false, burpWording: true });

    // 2. Redirect to host + port: a request for a name that cannot resolve still lands on the origin
    await page.locator('#set-proxy-redirect-host').fill('127.0.0.1');
    await page.locator('#set-proxy-redirect-port').fill(String(OPORT));
    await save(page);
    const r1 = await viaProxy(proxyAddr, 'http://bk-redirect.invalid/redirected?x=1', 'bk-redirect.invalid');
    if (r1.status !== 200 || r1.body !== 'listener-origin:/redirected?x=1') throw new Error('redirected request did not reach the origin: ' + JSON.stringify(r1));
    if (!seen.length || seen[seen.length - 1].path !== '/redirected?x=1') throw new Error('origin did not record the redirected path: ' + JSON.stringify(seen));
    if (seen[seen.length - 1].host !== `127.0.0.1:${OPORT}`) throw new Error('Host header was not rewritten to the redirect target: ' + seen[seen.length - 1].host);
    step('redirectHostAndPort', { status: r1.status, originSawHost: seen[seen.length - 1].host, originSawPath: seen[seen.length - 1].path });

    // 3. Redirect to port only (host empty) keeps the host of the request and changes the port
    await page.locator('#set-proxy-redirect-host').fill('');
    await page.locator('#set-proxy-redirect-port').fill(String(OPORT));
    await save(page);
    const r2 = await viaProxy(proxyAddr, 'http://127.0.0.1:80/port-only', '127.0.0.1');
    if (r2.status !== 200 || r2.body !== 'listener-origin:/port-only') throw new Error('port-only redirect failed: ' + JSON.stringify(r2));
    step('redirectPortOnly', { status: r2.status, originSawHost: seen[seen.length - 1].host });

    // 4. clear the redirect, enable invisible proxying: a non-proxy-style request straight to the listener
    await page.locator('#set-proxy-redirect-port').fill('0');
    await page.locator('#set-proxy-invisible').check();
    await save(page);
    const raw = await relativeToListener(proxyAddr, '/invisible-direct?y=2', `127.0.0.1:${OPORT}`);
    if (!/200 OK/.test(raw)) throw new Error('invisible relative request failed: ' + raw.slice(0, 120));
    if (!/listener-origin:\/invisible-direct\?y=2/.test(raw)) throw new Error('invisible request body wrong: ' + raw.slice(-80));
    if (!seen.some((x) => x.path === '/invisible-direct?y=2')) throw new Error('origin never saw the invisible request');
    step('invisibleProxyingRelative', { status: 200, originSawPath: '/invisible-direct?y=2' });

    // 5. the options persist across a reload
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    await page.waitForTimeout(900);
    await openProxySettings(page);
    if (!(await page.locator('#set-proxy-invisible').isChecked())) throw new Error('Support invisible proxying did not persist');
    if ((await page.locator('#set-proxy-redirect-host').inputValue()) !== '' || (await page.locator('#set-proxy-redirect-port').inputValue()) !== '0') throw new Error('redirect fields should still be empty/0');
    step('optionsPersisted', { invisible: true, redirectHost: '', redirectPort: 0 });

    // 6. put the listener back the way the other smokes expect
    await page.locator('#set-proxy-invisible').uncheck();
    await save(page);
    const after = await viaProxy(proxyAddr, `http://127.0.0.1:${OPORT}/back-to-normal`, `127.0.0.1:${OPORT}`);
    if (after.status !== 200 || after.body !== 'listener-origin:/back-to-normal') throw new Error('listener did not work normally after the reset: ' + JSON.stringify(after));
    step('resetToDefaults', { invisible: false, normalProxyStillWorks: true });

    results.ok = results.errors.length === 0;
  } catch (e) {
    results.ok = false; results.error = String(e && e.stack || e); console.error('LISTENER OPTIONS SMOKE FAILED: ' + e);
  } finally {
    try { await page.screenshot({ path: SHOT_DIR + '/r79p44-proxy-listener-options.png', fullPage: false }); } catch (_) {}
    if (origin) try { origin.close(); } catch (_) {}
    await browser.close();
    console.log('RESULT_JSON ' + JSON.stringify(results));
    process.exit(results.ok ? 0 : 1);
  }
})();
