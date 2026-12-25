// R47 smoke — Host header in raw requests (Proxy / Repeater / Intruder + Logger), Repeater
// SNI override + HTTP/2 protocol sending (TLS ALPN h2, HTTP/1.1 fallback/force, h2c prior
// knowledge), raw Host header edits retargeting the request, Intruder HTTP/2 + Host payloads,
// and Repeater tab persistence of protocol/SNI.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const http2 = require('http2');
const tls = require('tls');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_A_PORT = Number(process.env.ORIGIN_A_PORT || 19401);
const ORIGIN_B_PORT = Number(process.env.ORIGIN_B_PORT || 19402);
const H2_TLS_PORT = Number(process.env.H2_TLS_PORT || 19403);
const H2C_PORT = Number(process.env.H2C_PORT || 19404);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const KEY_PEM = `-----BEGIN PRIVATE KEY-----
MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQDgwmO2r9aVeetB
7YeeWyWnNNAlyo58GthlEMtld3K6xme5BQopaOJ4dsh27ONfDQ567e7rfC+ml2s4
WVSXfJkPlFBnCVSAd4rBMdsyd7RWPem+DKh/gDqJ8mjcSkliPtdW9yPAmodiw4jr
UvlAsogeoY2ErivH1l9dK9TaI2yGwRxTgaQiMaioBbMt1JTi/tkSvUsTx+6cZY7I
VCic9rgtD0hFJ3W1N6YiSi8xMxYZ3dkIi9y50acjiv4A0C0TboL3N12COxdYEc0i
XHFp+HWPwTEYNA5JAOV5EjefIpoA2hKe8cu3gByWcWDM/k4ludqFBVlP7e23S82t
bYIb74XVAgMBAAECggEAAIz/zFsCWwI3rSt7pJizYlIcnHflmrCm84BzolkFL/Ri
g3woRtFNLl+XWCtDPcb9A37nxS31ulVh26599ZN5lvJiTA5XmN6YhkBGbQlvQkxx
vf4VjGwJ0kkeY3cCVqCx/sv2PqrIrPMVUWmC10GL8djfGhvvJ+5pJ2pL4dXD/Orx
2fl3hacXFk/Ny6hlN1hShyvFhPQdHyR7kxu3jEyWSwxMO18JyE/BTd6/mW3hfh4Q
//Cr+k1//nbjIYuuuV/45GH3Jkqh+5Kb4MJOeSJUvZwgCvLQquIqiqD+YX9Udtg3
dsn9rulcNmufHsOuWgtQGeUhWY0YkmG2moxqAtB81QKBgQD96ceW/qHL3ylHEV4r
y/JTq2DNIpXn9i47iIhZte8Os+xb3o/7rLPkWE8bHimqrTeRrLXxEN0l6qC5JOdM
xC2wesRBhBy/DsA19i1UxLaaUzLJiFaDp5hRv+WvjtCopnjUV8/IxtpggvijcpUb
saHOJfPACdxSbxYknufkKXtWhwKBgQDim0WIpPoexipbwPrqTQZY8O0Vz/yqbNMI
qc/c53O/u8fvzC21F5kXgdjbC0H4+fH3pa8oRgB3E83nE/9mb0yC21yVDCySnnPw
zsyMzMhFz70vVcAvnTXY6Wqu0BBUirWNpq/Dp0DLaNtYUIapKvwUpcsSSiPmtwSW
d7LzqPi7wwKBgQD0q0PvRPhFioms+Jhk3YZph3ek09HdjkQoi7zPrVdpNIjqUcEu
g9FolIvNlrgRxg4I6oL7gwOGmNs87MmRGGzqZLIea56DoEQo+0ndKBzJAqiquByd
im5lP+Ok0ppQGPHPs7n+P1eIrkvGvA/ger9u9PU3NIlASdjtes369tnpmwKBgC06
AC69fo4Vzu5xHaMVrGaj7y2jTTJWdegMvEfCif+CYu0hOx4hj5R5feZ54Ljoabqb
ftHy5rTdZwLvotG29PZJAbldrKe2qD0viPOxC2ejhoaj/q+CGPUp4Pjy3c+Bv6p9
0iaigvQWAXEm4TlyMs2MKXOFCJVLgcbmLPkkiEAxAoGAcHRm9B8sREyZemXe9yEE
KFqtb8fkn+MZuQDjjk9iz1Lh4tguoA7oxPaVt9YfbJnXCIaDOyveZbDI+xRSDpJa
CYvyrdxRSC0MSU9wcX6JFi+ys13WeltIPUqWjn0AOaSKbJxIJzOUfJA3hVCnahC5
z83n9nc2lRDE+6j0HTT2SZ0=
-----END PRIVATE KEY-----`;
const CERT_PEM = `-----BEGIN CERTIFICATE-----
MIIDOTCCAiGgAwIBAgIUTi9Kq59KTkNFas1qF1zKYvzYdvAwDQYJKoZIhvcNAQEL
BQAwFzEVMBMGA1UEAwwMdmlydHVhbC50ZXN0MB4XDTI2MTIxODE3NTEwMVoXDTM2
MTIxNTE3NTEwMVowFzEVMBMGA1UEAwwMdmlydHVhbC50ZXN0MIIBIjANBgkqhkiG
9w0BAQEFAAOCAQ8AMIIBCgKCAQEA4MJjtq/WlXnrQe2HnlslpzTQJcqOfBrYZRDL
ZXdyusZnuQUKKWjieHbIduzjXw0Oeu3u63wvppdrOFlUl3yZD5RQZwlUgHeKwTHb
Mne0Vj3pvgyof4A6ifJo3EpJYj7XVvcjwJqHYsOI61L5QLKIHqGNhK4rx9ZfXSvU
2iNshsEcU4GkIjGoqAWzLdSU4v7ZEr1LE8funGWOyFQonPa4LQ9IRSd1tTemIkov
MTMWGd3ZCIvcudGnI4r+ANAtE26C9zddgjsXWBHNIlxxafh1j8ExGDQOSQDleRI3
nyKaANoSnvHLt4AclnFgzP5OJbnahQVZT+3tt0vNrW2CG++F1QIDAQABo30wezAd
BgNVHQ4EFgQUyz4jznkHwg8ydO1u7hoSkvQbSmEwHwYDVR0jBBgwFoAUyz4jznkH
wg8ydO1u7hoSkvQbSmEwDwYDVR0TAQH/BAUwAwEB/zAoBgNVHREEITAfggx2aXJ0
dWFsLnRlc3SCCWxvY2FsaG9zdIcEfwAAATANBgkqhkiG9w0BAQsFAAOCAQEARoCx
iAZPCz9AJsbq7FQSiz4P7FycussZ7r4i0toX2FNU3/a/BPnfLiBlc+7q9kwIK34u
zFce6+w0SwlpfF93hiRHljUtyHqtZqsm6+YkkgY0hSSAecPYXN6qfvb0T7vEZLiL
PITWV4xMrTqNy6l7Xq5j9g+t5KGYzfCfP6vuh/bnthRDfZcaY0b4oLWk/dDjQrlR
kCTBluSrDO7QZp8HtQO6tjKuWuBuVXnBhjIOOtiahYY9xtA4gogFGuiYlFP66IR6
N4yO6cS1hoIvlmRhl7CT/0NM9U8X3iJUr66qXVgzq5xLmjsG1SfbNy/YRqNUU50C
EJ4i4M15EvRMn558CQ==
-----END CERTIFICATE-----`;
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(280); }
function sendViaProxy(proxy, target) {
  return new Promise((resolve, reject) => {
    const u = new URL(target);
    const req = http.request({ host: proxy.host, port: proxy.port, method: 'GET', path: target, headers: { Host: u.host, Connection: 'close' }, timeout: 15000 }, (res) => {
      let b = ''; res.on('data', (d) => b += d); res.on('end', () => resolve({ status: res.statusCode, body: b }));
    });
    req.on('error', reject); req.setTimeout(15000, () => req.destroy(new Error('timeout'))); req.end();
  });
}
function httpHandler(label, state) {
  return (req, res) => {
    state.reqs.push({ method: req.method, url: req.url, host: req.headers.host || '', xTest: req.headers['x-test'] || '', xVal: req.headers['x-val'] || '' });
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(`${label} proto=${req.httpVersion} host=${req.headers.host || ''} path=${req.url}`);
  };
}
function h2Handler(label, state, sniState) {
  return (req, res) => {
    let body = '';
    req.on('data', (d) => body += d);
    req.on('end', () => {
      const httpVersion = req.httpVersion;
      const host = req.headers[':authority'] || req.headers.host || '';
      const sni = sniState.lastSni;
      state.reqs.push({ httpVersion, host, sni, method: req.method, url: req.url, xTest: req.headers['x-test'] || '', xVal: req.headers['x-val'] || '' });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ origin: label, httpVersion, host, sni, path: req.url, xTest: req.headers['x-test'] || null, xVal: req.headers['x-val'] || null }));
    });
  };
}
async function closeNodeServer(srv) { if (!srv) return; await new Promise((r) => { try { srv.close(() => r()); } catch (_) { r(); } setTimeout(r, 500); }); }
async function fillRaw(page, selector, text) {
  const loc = page.locator(selector).first();
  await loc.waitFor({ timeout: 8000 });
  await loc.fill(text);
  await page.waitForTimeout(220);
}
async function replaceHostInRaw(page, selector, fromHost, toHost) {
  const loc = page.locator(selector).first();
  const ok = await loc.evaluate((el, a) => {
    if (!el.value.includes(a.from)) return false;
    el.focus();
    el.value = el.value.split(a.from).join(a.to);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }, { from: fromHost, to: toHost });
  if (!ok) throw new Error('Host text not found in raw editor: ' + fromHost);
  await page.waitForTimeout(220);
}

(async () => {
  const stateA = { reqs: [] }, stateB = { reqs: [] }, tlsState = { reqs: [], lastSni: null, sniEvents: [] }, h2cState = { reqs: [] };
  const originA = http.createServer(httpHandler('originA', stateA));
  const originB = http.createServer(httpHandler('originB', stateB));
  const secureCtx = tls.createSecureContext({ key: KEY_PEM, cert: CERT_PEM });
  const h2tls = http2.createSecureServer({
    key: KEY_PEM, cert: CERT_PEM, allowHTTP1: true,
    SNICallback: (servername, cb) => { tlsState.lastSni = servername; tlsState.sniEvents.push(servername); cb(null, secureCtx); },
  }, h2Handler('h2tls', tlsState, tlsState));
  const h2c = http2.createServer(h2Handler('h2c', h2cState, { get lastSni() { return null; } }));
  await new Promise((r) => originA.listen(ORIGIN_A_PORT, '127.0.0.1', r));
  await new Promise((r) => originB.listen(ORIGIN_B_PORT, '127.0.0.1', r));
  await new Promise((r) => h2tls.listen(H2_TLS_PORT, '127.0.0.1', r));
  await new Promise((r) => h2c.listen(H2C_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'r47-' + Date.now();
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
    const seeded = await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_A_PORT}/seed-host`);
    if (seeded.status !== 200 || !seeded.body.includes('originA')) throw new Error('proxy seed failed: ' + JSON.stringify(seeded));
    await page.waitForTimeout(650);

    // ================= 1. Proxy → HTTP history raw request includes synthesized Host =================
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 10000 });
    await page.waitForFunction(() => (document.querySelector('#history-detail')?.innerText || '').includes('/seed-host'), null, { timeout: 8000 });
    const reqPane = page.locator('#hd-grid .msg-pane').first();
    await reqPane.waitFor({ timeout: 6000 });
    let reqText = await reqPane.locator('textarea.msg-textarea').inputValue();
    if (!/^GET \/seed-host HTTP\/1\.1\nHost: 127\.0\.0\.1:19401\n/.test(reqText)) throw new Error('history raw request missing Host: ' + JSON.stringify(reqText.slice(0, 140)));
    if ((reqText.match(/^Host:/gim) || []).length !== 1) throw new Error('history request should have exactly one Host header');
    // Raw view (editable hex uses the same raw text) + Pretty both carry Host
    await reqPane.locator('.editor-tab[data-view="raw"]').click();
    await page.waitForTimeout(250);
    reqText = await page.locator('#hd-grid .msg-pane').first().locator('textarea.msg-textarea').inputValue();
    if (!reqText.includes('\nHost: 127.0.0.1:19401\n') || !reqText.startsWith('GET /seed-host HTTP/1.1\n')) throw new Error('history Raw view missing Host: ' + JSON.stringify(reqText.slice(0, 140)));
    // Logger detail request also synthesizes Host
    await nav(page, 'logger');
    await page.waitForSelector('#lg-table tbody tr', { timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(500);
    const loggerReq = await page.locator('#view textarea.msg-textarea').first().inputValue().catch(() => '');
    if (!loggerReq.includes('Host: 127.0.0.1:19401')) throw new Error('Logger request detail missing Host: ' + JSON.stringify(loggerReq.slice(0, 140)));
    // Intruder default template / Repeater new tab: Host synthesized in raw preview as well
    step('rawHostProxyLogger', { proxyHistory: 'GET /seed-host HTTP/1.1 + Host: 127.0.0.1:19401', rawView: true, loggerHost: true });

    // ================= 2. Repeater: synthesized Host from a sent-to-repeater flow; raw Host edit retargets =================
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 10000 });
    await page.waitForFunction(() => (document.querySelector('#history-detail')?.innerText || '').includes('/seed-host'), null, { timeout: 8000 });
    await flowCtx(page, 'repeater');
    await page.waitForFunction(() => document.querySelector('#nav-tabs .nav-tab.active')?.dataset.tab === 'repeater', null, { timeout: 8000 });
    await page.waitForSelector('#rp-grid textarea.msg-textarea', { timeout: 8000 });
    let rpRaw = await page.locator('#rp-grid textarea.msg-textarea').first().inputValue();
    if (!/^GET \/seed-host HTTP\/1\.1\nHost: 127\.0\.0\.1:19401\n/.test(rpRaw)) throw new Error('Repeater raw request missing synthesized Host: ' + JSON.stringify(rpRaw.slice(0, 140)));
    if ((await page.locator('#rp-protocol').inputValue()) !== 'http1.1') throw new Error('flow-derived tab should preserve HTTP/1.1 protocol: ' + await page.locator('#rp-protocol').inputValue());
    if ((await page.locator('#rp-sni').inputValue()) !== '') throw new Error('new tab SNI should be empty');
    // Edit the raw Host header to origin B → retargets #rp-host/#rp-port and routes the send to origin B
    stateA.reqs.length = 0; stateB.reqs.length = 0;
    await replaceHostInRaw(page, '#rp-grid textarea.msg-textarea', 'Host: 127.0.0.1:19401', 'Host: 127.0.0.1:19402');
    if ((await page.locator('#rp-host').inputValue()) !== '127.0.0.1' || (await page.locator('#rp-port').inputValue()) !== '19402') throw new Error('raw Host edit did not sync target inputs: ' + await page.locator('#rp-host').inputValue() + ':' + await page.locator('#rp-port').inputValue());
    await page.locator('#rp-send').click();
    await page.waitForFunction(() => /200/.test(document.querySelector('#rp-status')?.textContent || '') && !/Sending/.test(document.querySelector('#rp-status')?.textContent || ''), null, { timeout: 15000 });
    await page.waitForFunction(() => Array.from(document.querySelectorAll('#rp-grid textarea.msg-textarea')).some((t) => (t.value || '').includes('originB')), null, { timeout: 8000 });
    if (!stateB.reqs.length || stateB.reqs[stateB.reqs.length - 1].url !== '/seed-host' || stateB.reqs[stateB.reqs.length - 1].host !== '127.0.0.1:19402') throw new Error('raw Host edit did not reroute to origin B: ' + JSON.stringify(stateB.reqs));
    if (stateA.reqs.some((r) => r.url === '/seed-host')) throw new Error('origin A should not have received the retargeted request');
    // Target inputs drive the raw Host line: changing port rewrites it in the editor
    await page.locator('#rp-port').fill('19401');
    await page.waitForTimeout(250);
    rpRaw = await page.locator('#rp-grid textarea.msg-textarea').first().inputValue();
    if (!rpRaw.includes('Host: 127.0.0.1:19401')) throw new Error('#rp-port change did not refresh the raw Host line: ' + JSON.stringify(rpRaw.slice(0, 140)));
    if ((await page.locator('#rp-host').inputValue()) !== '127.0.0.1') throw new Error('raw Host edit changed #rp-host unexpectedly');
    step('repeaterRawHost', { synthesizedHost: '127.0.0.1:19401', rawEditRetargeted: '127.0.0.1:19402 → originB', portInputRewroteHostLine: '127.0.0.1:19401' });

    // ================= 3. Repeater HTTP/2 over TLS + SNI override =================
    await page.locator('#rtab-add').click();
    await page.waitForTimeout(350);
    await page.waitForSelector('#rp-grid textarea.msg-textarea', { timeout: 8000 });
    await page.locator('#rp-scheme').selectOption('https');
    await page.waitForTimeout(200);
    await page.locator('#rp-host').fill('127.0.0.1');
    await page.locator('#rp-port').fill(String(H2_TLS_PORT));
    await page.waitForTimeout(200);
    const tlsReqRaw = `GET /h2-tls?x=1 HTTP/1.1\nHost: 127.0.0.1:${H2_TLS_PORT}\nX-Test: h2-tls\n\n`;
    await fillRaw(page, '#rp-grid textarea.msg-textarea', tlsReqRaw);
    if ((await page.locator('#rp-host').inputValue()) !== '127.0.0.1' || (await page.locator('#rp-port').inputValue()) !== String(H2_TLS_PORT)) throw new Error('TLS tab target mismatch');
    await page.locator('#rp-sni').fill('virtual.test');
    await page.locator('#rp-protocol').selectOption('http2');
    await page.waitForTimeout(280);
    rpRaw = await page.locator('#rp-grid textarea.msg-textarea').first().inputValue();
    if (!rpRaw.startsWith('GET /h2-tls?x=1 HTTP/2\nHost: 127.0.0.1:' + H2_TLS_PORT + '\n')) throw new Error('protocol selector did not rewrite raw request line/Host: ' + JSON.stringify(rpRaw.slice(0, 160)));
    await page.locator('#rp-sni').blur();
    tlsState.reqs.length = 0; tlsState.lastSni = null; tlsState.sniEvents.length = 0;
    await page.locator('#rp-send').click();
    await page.waitForFunction(() => /200/.test(document.querySelector('#rp-status')?.textContent || '') && !/Sending/.test(document.querySelector('#rp-status')?.textContent || ''), null, { timeout: 15000 });
    let respRaw = await page.locator('#rp-grid .msg-pane').nth(1).locator('textarea.msg-textarea').first().inputValue();
    if (!respRaw.startsWith('HTTP/2 200 OK\n')) throw new Error('HTTP/2 response raw start line wrong: ' + JSON.stringify(respRaw.slice(0, 120)));
    if (!respRaw.includes('"httpVersion": "2.0"') || !respRaw.includes('"sni": "virtual.test"') || !respRaw.includes('"host": "127.0.0.1:' + H2_TLS_PORT + '"') || !respRaw.includes('"xTest": "h2-tls"')) throw new Error('HTTP/2+SNI response body wrong: ' + respRaw.slice(-320));
    let obs = tlsState.reqs[tlsState.reqs.length - 1];
    if (!obs || obs.httpVersion !== '2.0' || obs.sni !== 'virtual.test' || obs.host !== '127.0.0.1:' + H2_TLS_PORT || obs.url !== '/h2-tls?x=1' || obs.xTest !== 'h2-tls') throw new Error('TLS h2 origin observation wrong: ' + JSON.stringify(obs));
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(SHOT_DIR, 'r47-repeater-h2-sni.png') });
    step('repeaterH2TlsSni', { protocol: 'http2', sni: 'virtual.test', requestLine: 'GET /h2-tls?x=1 HTTP/2', responseLine: 'HTTP/2 200 OK', originSaw: { httpVersion: obs.httpVersion, sni: obs.sni, host: obs.host, xTest: obs.xTest } });

    // ---- protocol switching on the same TLS origin: auto+SNI → h2; HTTP/1.1 → h1; auto → h2 ----
    // auto with SNI override (ALPN h2)
    await page.locator('#rp-protocol').selectOption('auto');
    await page.waitForTimeout(250);
    if (!(await page.locator('#rp-sni').inputValue()).includes('virtual.test')) throw new Error('SNI override lost on protocol switch');
    respRaw = await page.locator('#rp-grid .msg-pane').nth(1).locator('textarea.msg-textarea').first().inputValue();
    tlsState.reqs.length = 0; tlsState.lastSni = null; tlsState.sniEvents.length = 0;
    await page.locator('#rp-send').click();
    await page.waitForFunction(() => /200/.test(document.querySelector('#rp-status')?.textContent || '') && !/Sending/.test(document.querySelector('#rp-status')?.textContent || ''), null, { timeout: 15000 });
    // status includes previous history count; wait until the origin has the new request
    await page.waitForFunction(() => true, null, { timeout: 200 }).catch(() => {});
    for (let i = 0; i < 80 && tlsState.reqs.length < 1; i++) await page.waitForTimeout(100);
    obs = tlsState.reqs[tlsState.reqs.length - 1];
    if (!obs || obs.httpVersion !== '2.0' || obs.sni !== 'virtual.test') throw new Error('auto + SNI override did not negotiate h2 with SNI: ' + JSON.stringify(obs));
    respRaw = await page.locator('#rp-grid .msg-pane').nth(1).locator('textarea.msg-textarea').first().inputValue();
    if (!respRaw.startsWith('HTTP/2 200 OK\n') || !respRaw.includes('"httpVersion": "2.0"')) throw new Error('auto+SNI response not HTTP/2: ' + JSON.stringify(respRaw.slice(0, 80)));
    // HTTP/1.1 forced, SNI cleared: origin sees HTTP/1.1 and no SNI
    await page.locator('#rp-protocol').selectOption('http1.1');
    await page.locator('#rp-sni').fill('');
    await page.waitForTimeout(250);
    rpRaw = await page.locator('#rp-grid textarea.msg-textarea').first().inputValue();
    if (!rpRaw.startsWith('GET /h2-tls?x=1 HTTP/1.1\n')) throw new Error('HTTP/1.1 selection did not rewrite raw start line: ' + JSON.stringify(rpRaw.slice(0, 80)));
    tlsState.reqs.length = 0; tlsState.lastSni = null; tlsState.sniEvents.length = 0;
    await page.locator('#rp-send').click();
    for (let i = 0; i < 100 && tlsState.reqs.length < 1; i++) await page.waitForTimeout(100);
    obs = tlsState.reqs[tlsState.reqs.length - 1];
    if (!obs || obs.httpVersion !== '1.1' || obs.sni !== null) throw new Error('forced HTTP/1.1 wrong at origin: ' + JSON.stringify(obs));
    await page.waitForFunction(() => Array.from(document.querySelectorAll('#rp-grid .msg-pane')).length === 2, null, { timeout: 8000 });
    await page.waitForTimeout(350);
    respRaw = await page.locator('#rp-grid .msg-pane').nth(1).locator('textarea.msg-textarea').first().inputValue();
    if (!respRaw.startsWith('HTTP/1.1 200 OK\n') || !respRaw.includes('"httpVersion": "1.1"') || !respRaw.includes('"sni": null')) throw new Error('forced HTTP/1.1 response wrong: ' + JSON.stringify(respRaw.slice(0, 200)));
    // auto with no SNI: ALPN negotiates h2, Go omits SNI for the IP target
    await page.locator('#rp-protocol').selectOption('auto');
    await page.waitForTimeout(250);
    tlsState.reqs.length = 0; tlsState.lastSni = null; tlsState.sniEvents.length = 0;
    await page.locator('#rp-send').click();
    for (let i = 0; i < 100 && tlsState.reqs.length < 1; i++) await page.waitForTimeout(100);
    obs = tlsState.reqs[tlsState.reqs.length - 1];
    if (!obs || obs.httpVersion !== '2.0' || obs.sni !== null) throw new Error('auto ALPN negotiation wrong at origin: ' + JSON.stringify(obs));
    await page.waitForTimeout(350);
    respRaw = await page.locator('#rp-grid .msg-pane').nth(1).locator('textarea.msg-textarea').first().inputValue();
    if (!respRaw.startsWith('HTTP/2 200 OK\n') || !respRaw.includes('"httpVersion": "2.0"') || !respRaw.includes('"sni": null')) throw new Error('auto response wrong: ' + JSON.stringify(respRaw.slice(0, 200)));
    step('repeaterProtocolSwitch', { autoPlusSni: { proto: '2.0', sni: 'virtual.test' }, forcedHttp11: { proto: '1.1', sni: null, responseLine: 'HTTP/1.1 200 OK' }, auto: { proto: '2.0', sni: null, responseLine: 'HTTP/2 200 OK' } });

    // ---- persistence: re-establish HTTP/2 + SNI, send, reload the app, verify tab restored ----
    await page.locator('#rp-sni').fill('virtual.test');
    await page.locator('#rp-protocol').selectOption('http2');
    await page.waitForTimeout(250);
    tlsState.reqs.length = 0; tlsState.lastSni = null;
    await page.locator('#rp-send').click();
    for (let i = 0; i < 100 && tlsState.reqs.length < 1; i++) await page.waitForTimeout(100);
    await page.waitForTimeout(400);
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 10000 });
    await page.waitForTimeout(600);
    await nav(page, 'repeater');
    await page.waitForSelector('#rp-grid textarea.msg-textarea', { timeout: 10000 });
    let restored = false;
    for (let i = 0; i < 40; i++) {
      const v = await page.locator('#rp-grid textarea.msg-textarea').first().inputValue().catch(() => '');
      if (v.includes('/h2-tls?x=1')) { restored = true; break; }
      await page.waitForTimeout(120);
    }
    if (!restored) throw new Error('saved Repeater h2 tab was not restored after reload');
    if ((await page.locator('#rp-protocol').inputValue()) !== 'http2') throw new Error('protocol not restored after reload: ' + await page.locator('#rp-protocol').inputValue());
    if ((await page.locator('#rp-sni').inputValue()) !== 'virtual.test') throw new Error('SNI override not restored after reload: ' + await page.locator('#rp-sni').inputValue());
    rpRaw = await page.locator('#rp-grid textarea.msg-textarea').first().inputValue();
    if (!rpRaw.startsWith('GET /h2-tls?x=1 HTTP/2\nHost: 127.0.0.1:' + H2_TLS_PORT + '\n')) throw new Error('restored raw request wrong: ' + JSON.stringify(rpRaw.slice(0, 140)));
    step('repeaterPersistence', { afterReload: { protocol: 'http2', sni: 'virtual.test', requestLine: 'GET /h2-tls?x=1 HTTP/2', host: '127.0.0.1:' + H2_TLS_PORT } });

    // ================= 4. Repeater HTTP/2 cleartext (h2c prior knowledge) =================
    await page.locator('#rp-scheme').selectOption('http');
    await page.waitForTimeout(200);
    await page.locator('#rp-host').fill('127.0.0.1');
    await page.locator('#rp-port').fill(String(H2C_PORT));
    await page.waitForTimeout(200);
    await page.locator('#rp-protocol').selectOption('http2');
    await page.waitForTimeout(220);
    await fillRaw(page, '#rp-grid textarea.msg-textarea', `GET /h2c-rep?q=2 HTTP/2\nHost: 127.0.0.1:${H2C_PORT}\nX-Test: h2c\n\n`);
    rpRaw = await page.locator('#rp-grid textarea.msg-textarea').first().inputValue();
    if (!rpRaw.startsWith('GET /h2c-rep?q=2 HTTP/2\nHost: 127.0.0.1:' + H2C_PORT + '\n')) throw new Error('h2c raw request wrong: ' + JSON.stringify(rpRaw.slice(0, 140)));
    h2cState.reqs.length = 0;
    await page.locator('#rp-send').click();
    await page.waitForFunction(() => /200/.test(document.querySelector('#rp-status')?.textContent || '') && !/Sending/.test(document.querySelector('#rp-status')?.textContent || ''), null, { timeout: 15000 });
    await page.waitForTimeout(350);
    respRaw = await page.locator('#rp-grid .msg-pane').nth(1).locator('textarea.msg-textarea').first().inputValue();
    obs = h2cState.reqs[h2cState.reqs.length - 1];
    if (!obs || obs.httpVersion !== '2.0' || obs.url !== '/h2c-rep?q=2' || obs.host !== '127.0.0.1:' + H2C_PORT || obs.xTest !== 'h2c') throw new Error('h2c origin observation wrong: ' + JSON.stringify(obs));
    if (!respRaw.startsWith('HTTP/2 200 OK\n') || !respRaw.includes('"origin": "h2c"') || !respRaw.includes('"httpVersion": "2.0"')) throw new Error('h2c response wrong: ' + JSON.stringify(respRaw.slice(0, 220)));
    step('repeaterH2C', { combo: 'HTTP/2 over cleartext (h2c prior knowledge)', requestLine: 'GET /h2c-rep?q=2 HTTP/2', responseLine: 'HTTP/2 200 OK', originSaw: { httpVersion: obs.httpVersion, host: obs.host, xTest: obs.xTest } });

    // ================= 5. Proxy → Intercept: Host present in raw; editing it reroutes the forwarded request =================
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="intercept"]').click();
    await page.waitForSelector('#ic-pill', { timeout: 8000 });
    const pillOn = (await page.locator('#ic-pill').innerText()).includes('Intercept on');
    if (!pillOn) { await page.locator('#ic-pill').click(); await page.waitForFunction(() => (document.querySelector('#ic-pill')?.textContent || '').includes('Intercept on'), null, { timeout: 6000 }); }
    stateA.reqs.length = 0; stateB.reqs.length = 0;
    const heldPromise = sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_A_PORT}/intercepted-host`);
    await page.waitForFunction(() => Array.from(document.querySelectorAll('#ic-grid textarea.msg-textarea')).some((t) => (t.value || '').includes('/intercepted-host')), null, { timeout: 12000 });
    const icSel = '#ic-grid textarea.msg-textarea';
    let icRaw = await page.locator(icSel).first().inputValue();
    if (!/^GET \/intercepted-host HTTP\/1\.1\nHost: 127\.0\.0\.1:19401\n/.test(icRaw)) throw new Error('intercept raw request missing Host: ' + JSON.stringify(icRaw.slice(0, 160)));
    await replaceHostInRaw(page, icSel, 'Host: 127.0.0.1:19401', 'Host: 127.0.0.1:19402');
    icRaw = await page.locator(icSel).first().inputValue();
    if (!icRaw.includes('Host: 127.0.0.1:19402')) throw new Error('intercept raw Host edit missing: ' + JSON.stringify(icRaw.slice(0, 160)));
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(SHOT_DIR, 'r47-proxy-intercept-host.png') });
    await page.locator('#ic-forward').click();
    const heldRes = await heldPromise;
    if (heldRes.status !== 200 || !heldRes.body.includes('originB') || !heldRes.body.includes('/intercepted-host')) throw new Error('intercept forward after Host edit did not reach origin B: ' + JSON.stringify(heldRes).slice(0, 220));
    const bLast = stateB.reqs[stateB.reqs.length - 1];
    if (!bLast || bLast.host !== '127.0.0.1:19402' || bLast.url !== '/intercepted-host') throw new Error('intercept Host edit routing wrong at origin B: ' + JSON.stringify(bLast));
    if (stateA.reqs.some((r) => r.url === '/intercepted-host')) throw new Error('origin A received the intercept-edited request it should not have');
    await page.waitForTimeout(500);
    // turn interception back off
    await page.waitForSelector('#ic-pill', { timeout: 6000 });
    if ((await page.locator('#ic-pill').innerText()).includes('Intercept on')) { await page.locator('#ic-pill').click(); await page.waitForFunction(() => (document.querySelector('#ic-pill')?.textContent || '').includes('Intercept off'), null, { timeout: 6000 }); }
    step('proxyInterceptHost', { rawHost: '127.0.0.1:19401', editedTo: '127.0.0.1:19402', forwardedTo: 'originB', responseStatus: heldRes.status, interceptOffAgain: true });

    // ================= 6. Intruder: HTTP/2 template + Host header in raw/preview; h2c attack with Host payload =================
    await nav(page, 'intruder');
    await page.waitForSelector('#it-grid textarea.msg-textarea', { timeout: 10000 });
    await page.locator('#it-scheme').selectOption('http');
    await page.locator('#it-host').fill('127.0.0.1');
    await page.locator('#it-port').fill(String(H2C_PORT));
    await page.locator('#it-protocol').selectOption('http2');
    await page.waitForTimeout(250);
    await page.locator('#it-attack').selectOption('battering_ram');
    await fillRaw(page, '#it-grid textarea.msg-textarea', `GET /it-h2/~p~ HTTP/2\nHost: 127.0.0.1:${H2C_PORT}\nX-Val: ~p~\n\n`);
    const itRaw = await page.locator('#it-grid textarea.msg-textarea').first().inputValue();
    if (!itRaw.startsWith('GET /it-h2/~p~ HTTP/2\nHost: 127.0.0.1:' + H2C_PORT + '\n')) throw new Error('Intruder raw template wrong: ' + JSON.stringify(itRaw.slice(0, 160)));
    await page.waitForFunction((port) => (document.querySelector('#it-pos-preview')?.innerText || '').includes('Host: 127.0.0.1:' + port), H2C_PORT, { timeout: 5000 });
    const posPreview = (await page.locator('#it-pos-preview').innerText()).replace(/\s+/g, ' ');
    if (!posPreview.includes('GET /it-h2/~p~ HTTP/2') || !posPreview.includes('Host: 127.0.0.1:' + H2C_PORT)) throw new Error('Intruder template preview missing Host/HTTP2: ' + posPreview.slice(0, 160));
    h2cState.reqs.length = 0;
    await page.locator('#it-start').click();
    await page.waitForSelector('#it-result-popup', { timeout: 20000 });
    await page.waitForFunction(() => /3 request\(s\)/.test(document.querySelector('#it-status')?.textContent || ''), null, { timeout: 8000 });
    await page.waitForSelector('#it-result-detail .msg-pane', { timeout: 8000 });
    // R79 P49 — row 0 is the baseline request (the template as written), payload rows follow
    await page.waitForFunction(() => Array.from(document.querySelectorAll('#it-result-detail textarea.msg-textarea')).some((t) => (t.value || '').includes('/it-h2/~p~')), null, { timeout: 8000 });
    await page.locator('#intruder-table tbody tr').nth(1).click();
    await page.waitForFunction(() => Array.from(document.querySelectorAll('#it-result-detail textarea.msg-textarea')).some((t) => (t.value || '').includes('/it-h2/a')), null, { timeout: 8000 });
    let itReqs = h2cState.reqs.slice();
    if (itReqs.length !== 3) throw new Error('Intruder h2c attack should send 3 requests (baseline + 2 payloads), origin saw ' + JSON.stringify(itReqs));
    const seenPaths = itReqs.map((r) => r.url).sort();
    if (JSON.stringify(seenPaths) !== JSON.stringify(['/it-h2/a', '/it-h2/b', '/it-h2/~p~'])) throw new Error('Intruder h2c paths wrong: ' + JSON.stringify(seenPaths));
    if (itReqs.some((r) => r.httpVersion !== '2.0' || r.host !== '127.0.0.1:' + H2C_PORT || r.xVal !== r.url.split('/').pop())) throw new Error('Intruder h2c request details wrong: ' + JSON.stringify(itReqs));
    const itDetailReq = await page.locator('#it-result-detail .msg-pane').first().locator('textarea.msg-textarea').first().inputValue();
    if (!/^GET \/it-h2\/(a|b) HTTP\/2\nHost: 127\.0\.0\.1:19404\nX-Val: (a|b)\n/.test(itDetailReq)) throw new Error('Intruder result viewer request raw missing Host/HTTP2: ' + JSON.stringify(itDetailReq.slice(0, 160)));
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(SHOT_DIR, 'r47-http2-intruder.png') });
    step('intruderHttp2', { protocol: 'http2 (h2c prior knowledge)', requestLine: 'GET /it-h2/~p~ HTTP/2', templateHasHost: true, previewHasHost: true, originSaw: itReqs, resultViewerRawHasHostAndHttp2: true });

    // ---- Intruder Host header payload: Host: ~p~.vhost.test is rendered & sent as :authority while dialing the target ----
    await page.locator('#it-popup-close').click();
    await page.waitForFunction(() => !document.getElementById('it-result-popup'), null, { timeout: 6000 });
    await page.waitForTimeout(250);
    h2cState.reqs.length = 0;
    await fillRaw(page, '#it-grid textarea.msg-textarea', `GET /it-vhost HTTP/2\nHost: ~p~.vhost.test\nX-Val: fixed\n\n`);
    await page.waitForTimeout(300);
    if ((await page.locator('#it-host').inputValue()) !== '127.0.0.1' || (await page.locator('#it-port').inputValue()) !== String(H2C_PORT)) throw new Error('templated Host header must not change the dial target: ' + await page.locator('#it-host').inputValue() + ':' + await page.locator('#it-port').inputValue());
    await page.locator('#it-start').click();
    await page.waitForSelector('#it-result-popup', { timeout: 20000 });
    await page.waitForFunction(() => /3 request\(s\)/.test(document.querySelector('#it-status')?.textContent || ''), null, { timeout: 8000 });
    itReqs = h2cState.reqs.slice();
    // R79 P49 — the baseline sends the templated Host verbatim (~p~.vhost.test), then the payloads
    const vhosts = itReqs.map((r) => r.host).sort();
    if (itReqs.length !== 3 || JSON.stringify(vhosts) !== JSON.stringify(['a.vhost.test', 'b.vhost.test', '~p~.vhost.test'])) throw new Error('Intruder Host payload did not reach :authority: ' + JSON.stringify(itReqs));
    if (itReqs.some((r) => r.url !== '/it-vhost' || r.httpVersion !== '2.0' || r.xVal !== 'fixed')) throw new Error('Intruder Host payload requests wrong: ' + JSON.stringify(itReqs));
    await page.locator('#it-popup-close').click();
    await page.waitForFunction(() => !document.getElementById('it-result-popup'), null, { timeout: 6000 });
    step('intruderHostPayload', { rawHost: 'Host: ~p~.vhost.test', dialTarget: '127.0.0.1:' + H2C_PORT, authoritySeen: vhosts, protocol: 'HTTP/2' });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R47 SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r47-failure.png') }); } catch (_) {}
  } finally {
    await browser.close(); originA.close(); originB.close();
    await closeNodeServer(h2tls); await closeNodeServer(h2c);
  }
  fs.writeFileSync(path.join(SHOT_DIR, 'r47-smoke-result.json'), JSON.stringify(results, null, 2));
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
