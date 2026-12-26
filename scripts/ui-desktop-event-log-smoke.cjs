// R79 P50 smoke — the Event log is the lifecycle log, not a traffic log.
//
// Reported: the Event log showed every proxied request ("GET /x -> 200 (12 ms)"), so 357 events were
// all requests and the real events were pushed out of the ring. What it must hold instead: the
// proxy listener starting (with the port it bound), the upstream HTTP / SOCKS5 proxy configuration
// in force, TLS negotiation failures, and extension load / unload.
//
// Measured here against the running app:
//   1. start: "proxy listening on http://<addr> (HTTP proxy + HTTPS CONNECT)" + "upstream proxy: none"
//   2. traffic through the proxy AND a Repeater send add ZERO events (cleared log stays empty)
//   3. a TLS negotiation failure is logged with host:port (CONNECT then plain junk instead of TLS)
//   4. a SOCKS5 upstream rule saved in Settings is logged at once (and its password is not)
//   5. creating / disabling / deleting a JavaScript extension logs created / loaded / unloaded / deleted
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __autosave = require('./lib/settings-autosave.cjs');
const __dlg = require('./lib/app-dialog.cjs');
const fs = require('fs');
const path = require('path');
const net = require('net');
const http = require('http');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }

function sendViaProxy(proxy, target) {
  return new Promise((resolve, reject) => {
    const u = new URL(target);
    const req = http.request({ host: proxy.host, port: proxy.port, method: 'GET', path: target, headers: { Host: u.host, Connection: 'close' }, timeout: 12000 }, (res) => {
      let b = ''; res.on('data', (d) => b += d); res.on('end', () => resolve({ status: res.statusCode, body: b }));
    });
    req.on('error', reject);
    req.setTimeout(12000, () => req.destroy(new Error('timeout')));
    req.end();
  });
}

// CONNECT to host:port through the proxy, then speak plain junk instead of a TLS ClientHello.
function tlsNegotiationFailure(proxy, hostPort) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(proxy.port, proxy.host, () => {
      sock.write(`CONNECT ${hostPort} HTTP/1.1\r\nHost: ${hostPort}\r\n\r\n`);
    });
    let buf = '';
    let sent = false;
    sock.on('data', (d) => {
      buf += d.toString('latin1');
      if (!sent && buf.includes('\r\n\r\n')) {
        sent = true;
        sock.write('this is not a TLS ClientHello\r\n');
        setTimeout(() => { sock.destroy(); resolve({ connectHead: buf.split('\r\n')[0] }); }, 300);
      }
    });
    sock.on('error', reject);
    sock.setTimeout(8000, () => { sock.destroy(); reject(new Error('connect timeout')); });
  });
}

async function openEventLog(page) {
  if (!(await page.locator('.event-drawer').count())) await page.locator('#dock-logs').click();
  await page.waitForSelector('.event-drawer-body', { timeout: 6000 });
}
async function closeEventLog(page) {
  if (await page.locator('.event-drawer').count()) await page.locator('#ev-close').click();
}
// Reads the drawer text after a fresh App.GetLogs() pull (the shell polls logs on an ~850 ms tick).
async function eventLines(page) {
  await openEventLog(page);
  await page.waitForTimeout(1100);
  const raw = await page.locator('.event-drawer-body').innerText();
  return raw.split('\n').map((s) => s.replace(/\r$/, '').trim()).filter(Boolean);
}
async function waitForEvent(page, needle) {
  const deadline = Date.now() + 9000;
  let lines = [];
  for (;;) {
    lines = await eventLines(page);
    if (lines.some((l) => l.includes(needle))) return lines;
    if (Date.now() > deadline) throw new Error(`event "${needle}" never appeared in the Event log: ${JSON.stringify(lines)}`);
    await page.waitForTimeout(400);
  }
}

(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const originHits = [];
  const origin = http.createServer((req, res) => {
    originHits.push(req.url);
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('event-log-origin');
  });
  await new Promise((r) => origin.listen(0, '127.0.0.1', r));
  const oport = origin.address().port;

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
  page.on('dialog', async (d) => { results.errors.push('native dialog: ' + d.message()); try { await d.dismiss(); } catch (_) {} });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  await __dlg.install(page, { accept: true });
  const projectName = 'eventlog-' + Date.now();

  const nav = async (tab) => { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(320); };
  const gotoPage = async (pg) => {
    if (!(await page.evaluate(() => document.querySelector('#nav-tabs .nav-tab[data-tab="settings"]')?.classList.contains('active')))) {
      await page.locator('#nav-tabs .nav-tab[data-tab="settings"]').click();
      await page.waitForSelector('.settings-side', { timeout: 8000 });
    }
    await page.locator(`.settings-side [data-settings-page="${pg}"]`).first().click();
    await page.waitForTimeout(350);
  };
  const saveSettings = async () => { await __autosave.saved(page); await page.waitForTimeout(250); };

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
    if (!proxy.port) throw new Error('no proxy address in the status bar: ' + proxyText);

    // ---- 1. the listener start is logged with the bound port, and the upstream state is named ----
    await openEventLog(page);
    const startLines = await waitForEvent(page, 'proxy listening on http://' + proxyText);
    const listening = startLines.find((l) => l.includes('proxy listening on http://' + proxyText));
    if (!listening.includes('(HTTP proxy + HTTPS CONNECT)')) throw new Error('listener line should state the modes it serves: ' + listening);
    if (!startLines.some((l) => l.includes('upstream proxy: none'))) throw new Error('upstream proxy state missing at start: ' + JSON.stringify(startLines));
    step('listenerStartLogged', { listening, upstream: startLines.find((l) => l.includes('upstream proxy')) });
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79-p50-event-log-start.png') });

    // ---- 2. traffic adds NO events: clear the log, run 3 proxied GETs + a Repeater send ----
    await page.locator('#ev-clear').click();
    await page.waitForFunction(() => /No events yet/.test(document.querySelector('.event-drawer-body')?.innerText || ''), null, { timeout: 6000 });
    await closeEventLog(page);
    for (let i = 0; i < 3; i++) {
      const r = await sendViaProxy(proxy, `http://127.0.0.1:${oport}/evt-probe-${i}`);
      if (r.status !== 200) throw new Error('proxied GET failed: ' + r.status);
    }
    await nav('repeater');
    await page.waitForSelector('#rp-send', { timeout: 8000 });
    await page.locator('#rp-host').fill('127.0.0.1');
    await page.locator('#rp-port').fill(String(oport));
    await page.locator('#rp-grid textarea.msg-textarea').first().fill(`GET /evt-probe-rep HTTP/1.1\nHost: 127.0.0.1:${oport}\n\n`);
    await page.waitForTimeout(200);
    await page.locator('#rp-send').click();
    await page.waitForFunction(() => /event-log-origin/.test(document.body.innerText || ''), null, { timeout: 12000 });
    await page.waitForTimeout(1200); // let the shell pull App.GetLogs() after the traffic
    const afterTraffic = await eventLines(page);
    const trafficShaped = afterTraffic.filter((l) => /(-> \d{3}|GET \/|POST \/|STREAM |BLOCK |repeater\(single\)|intercept |ws (to_client|to_server))/.test(l));
    if (trafficShaped.length) throw new Error('per-request traffic reached the Event log: ' + JSON.stringify(trafficShaped.slice(0, 5)));
    if (afterTraffic.some((l) => /evt-probe/.test(l))) throw new Error('the request URL reached the Event log: ' + JSON.stringify(afterTraffic));
    step('trafficAddsNoEvents', { proxiedGets: 3, repeaterSends: 1, originHits: originHits.slice(0, 5), eventsAfterTraffic: afterTraffic.length });
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79-p50-event-log-after-traffic.png') });

    // ---- 3. a TLS negotiation failure IS logged (host:port), not swallowed ----
    await closeEventLog(page);
    const neg = await tlsNegotiationFailure(proxy, `127.0.0.1:${oport}`);
    if (!/^HTTP\/1\.1 200/.test(neg.connectHead)) throw new Error('CONNECT did not succeed: ' + neg.connectHead);
    const tlsLines = await waitForEvent(page, 'TLS MITM handshake failed for 127.0.0.1:' + oport);
    const tlsLine = tlsLines.find((l) => l.includes('TLS MITM handshake failed for 127.0.0.1:' + oport));
    step('tlsFailureLogged', { connect: neg.connectHead, line: tlsLine });
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79-p50-event-log-tls.png') });

    // ---- 4. the SOCKS5 upstream proxy configuration is logged (and its password is not) ----
    await closeEventLog(page);
    await gotoPage('network-connections');
    await page.waitForSelector('#net-proxy-rules', { timeout: 8000 });
    await page.locator('#net-proxy-add').click();
    await page.waitForTimeout(200);
    const row = page.locator('#net-proxy-rules tbody tr').last();
    await row.locator('.np-dest').fill('*');
    await row.locator('.np-proto').selectOption('socks5');
    await row.locator('.np-host').fill('10.10.1.22');
    await row.locator('.np-port').fill('1080');
    await row.locator('.np-pass').fill('socks-secret-pw');
    await row.locator('.np-desc').fill('event log smoke');
    await saveSettings();
    const socksLines = await waitForEvent(page, 'upstream SOCKS5 proxy 10.10.1.22:1080');
    const socksLine = socksLines.find((l) => l.includes('upstream SOCKS5 proxy 10.10.1.22:1080'));
    if (!socksLine.includes('for all hosts')) throw new Error('SOCKS5 rule line should name the destinations: ' + socksLine);
    if (socksLines.some((l) => l.includes('socks-secret-pw'))) throw new Error('the SOCKS5 password must never reach the Event log');
    step('socksProxyLogged', { line: socksLine, passwordLogged: false });
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79-p50-event-log-socks5.png') });

    // disabling the rule is a lifecycle event of its own
    await closeEventLog(page);
    await row.locator('.np-enabled').uncheck();
    await saveSettings();
    const offLines = await waitForEvent(page, 'upstream proxy: none');
    step('socksProxyOffLogged', { line: offLines.filter((l) => l.includes('upstream proxy: none')).pop() });
    await closeEventLog(page);
    await page.locator('#net-proxy-rules tbody tr').last().locator('.np-remove').click();
    await saveSettings();

    // ---- 5. extension load / unload / delete are logged ----
    await nav('extensions');
    await page.waitForSelector('#ext-tabs .subtab', { timeout: 10000 });
    await page.locator('#ext-tabs .subtab[data-exttab="scripts"]').click();
    await page.waitForTimeout(300);
    await page.locator('#ext-new').click();
    await page.waitForSelector('#ext-name', { timeout: 6000 });
    await page.locator('#ext-name').fill('evt-log-ext');
    await page.locator('#ext-kind').selectOption('script');
    await page.locator('#ext-language').selectOption('javascript');
    await page.locator('#ext-body-text').fill('api.onRequest(function (request) { return request; });');
    await page.locator('#ext-save').click();
    await page.waitForFunction(() => (document.querySelector('.ext-list')?.innerText || '').includes('evt-log-ext'), null, { timeout: 8000 });
    let extLines = await waitForEvent(page, 'extension loaded: evt-log-ext (hooks: onRequest)');
    if (!extLines.some((l) => l.includes('extension created: evt-log-ext (script, javascript)'))) throw new Error('extension create not logged: ' + JSON.stringify(extLines));
    step('extensionLoadLogged', {
      created: extLines.find((l) => l.includes('extension created: evt-log-ext')),
      loaded: extLines.find((l) => l.includes('extension loaded: evt-log-ext')),
    });
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79-p50-event-log-ext-load.png') });
    await closeEventLog(page);

    await page.waitForSelector('#ext-enable', { timeout: 6000 });
    await page.locator('#ext-enable').uncheck();
    await page.waitForTimeout(500);
    const unloadLines = await waitForEvent(page, 'extension unloaded: evt-log-ext');
    step('extensionUnloadLogged', { line: unloadLines.find((l) => l.includes('extension unloaded: evt-log-ext')) });
    await closeEventLog(page);

    await page.locator('#ext-delete').click();
    await page.waitForFunction(() => /Entry deleted/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 8000 });
    const delLines = await waitForEvent(page, 'extension deleted: evt-log-ext (script)');
    step('extensionDeleteLogged', { line: delLines.find((l) => l.includes('extension deleted: evt-log-ext (script)')) });

    // the Event log still holds no request lines at the end of all of this
    const finalLines = await eventLines(page);
    const lateTraffic = finalLines.filter((l) => /(-> \d{3}|GET \/|POST \/|repeater\(single\))/.test(l));
    if (lateTraffic.length) throw new Error('per-request traffic reached the Event log: ' + JSON.stringify(lateTraffic.slice(0, 5)));
    step('lifecycleOnly', { events: finalLines.length, sample: finalLines.slice(-4) });
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79-p50-event-log-final.png') });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('EVENT LOG SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r79-p50-event-log-failure.png') }); } catch (_) {}
  } finally {
    await browser.close(); origin.close();
  }
  fs.writeFileSync(path.join(SHOT_DIR, 'r79-p50-event-log-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
