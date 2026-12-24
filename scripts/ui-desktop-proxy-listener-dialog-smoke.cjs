// R79 P45 smoke - Burp's "Edit proxy listener" dialog on Settings -> Tools -> Proxy: one modal with
// the dialog's five tabs (Binding, Request handling, Certificate, TLS protocols, HTTP), each option
// driving real listener behaviour.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __autosave = require('./lib/settings-autosave.cjs');
const __dlg = require('./lib/app-dialog.cjs');
const fs = require('fs');
const http = require('http');
const net = require('net');
const tls = require('tls');
const crypto = require('crypto');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('OK ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(300); }
async function openProxySettings(page) {
  await nav(page, 'settings');
  await page.waitForSelector('.settings-side [data-settings-page="proxy"]', { timeout: 8000 });
  await page.locator('.settings-side [data-settings-page="proxy"]').click();
  await page.waitForSelector('#pl-edit', { timeout: 8000 });
  await page.waitForTimeout(300);
}
async function openDialog(page, tab) {
  await page.locator('#pl-edit').click();
  await page.waitForSelector('#pl-dialog-overlay .pl-dialog', { timeout: 6000 });
  if (tab) { await page.locator(`#pl-dialog-overlay .pl-tab[data-pl-tab="${tab}"]`).click(); await page.waitForTimeout(120); }
}
async function okDialog(page) {
  await page.locator('#pl-ok').click();
  await page.waitForFunction(() => !document.querySelector('#pl-dialog-overlay'), null, { timeout: 8000 });
  await page.waitForTimeout(700);
}
function viaProxy(proxyAddr, absUrl, hostHeader) {
  return new Promise((res, rej) => {
    const [h, p] = proxyAddr.split(':');
    const rq = http.request({ host: h, port: Number(p), method: 'GET', path: absUrl, headers: { Host: hostHeader, Connection: 'close' }, timeout: 9000 }, (rs) => {
      let b = ''; rs.setEncoding('utf8'); rs.on('data', (c) => { b += c; }); rs.on('end', () => res({ status: rs.statusCode, body: b }));
    });
    rq.on('error', rej); rq.setTimeout(9000, () => rq.destroy(new Error('proxy timeout'))); rq.end();
  });
}
function relativeToListener(proxyAddr, path, hostHeader) {
  return new Promise((res, rej) => {
    const [h, p] = proxyAddr.split(':');
    const s = net.connect(Number(p), h, () => s.write(`GET ${path} HTTP/1.1\r\nHost: ${hostHeader}\r\nConnection: close\r\n\r\n`));
    let b = ''; s.setEncoding('utf8');
    s.setTimeout(9000, () => s.destroy(new Error('relative request timeout')));
    s.on('data', (c) => { b += c; }); s.on('end', () => res(b)); s.on('error', rej);
  });
}
// TLS through the proxy's CONNECT tunnel: returns the established tls socket (for cert / ALPN checks)
function tlsViaProxy(proxyAddr, hostPort, options) {
  return new Promise((res, rej) => {
    const [ph, pp] = proxyAddr.split(':');
    const sock = net.connect(Number(pp), ph, () => sock.write(`CONNECT ${hostPort} HTTP/1.1\r\nHost: ${hostPort}\r\n\r\n`));
    let buf = Buffer.alloc(0);
    const onData = (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const i = buf.indexOf('\r\n\r\n');
      if (i < 0) return;
      sock.removeListener('data', onData);
      const head = buf.slice(0, i).toString('latin1');
      if (!/^HTTP\/1\.1 200/.test(head)) { sock.destroy(); rej(new Error('CONNECT failed: ' + head.split('\r\n')[0])); return; }
      const rest = buf.slice(i + 4);
      if (rest.length) sock.unshift(rest);
      const t = tls.connect(Object.assign({ socket: sock }, options), () => res(t));
      t.on('error', rej);
    };
    sock.on('data', onData);
    sock.on('error', rej);
    sock.setTimeout(9000, () => { sock.destroy(); rej(new Error('proxy CONNECT timeout')); });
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
  const projectName = 'r79p45-' + Date.now();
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

    const seen = [];
    origin = http.createServer((req, res) => {
      seen.push({ host: req.headers.host || '', path: req.url || '' });
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('listener-origin:' + req.url);
    });
    await new Promise((r) => origin.listen(0, '127.0.0.1', r));
    const OPORT = origin.address().port;
    const originHostPort = `127.0.0.1:${OPORT}`;

    // 1. the Proxy settings page lists the listener with an Edit button that opens Burp's dialog
    await openProxySettings(page);
    if (!(await page.locator('#pl-table').count())) throw new Error('Proxy listeners table missing');
    const rowAddr = (await page.locator('#pl-row-addr').innerText()).trim();
    if (rowAddr !== proxyAddr) throw new Error('listener row shows ' + rowAddr + ', live listener is ' + proxyAddr);
    await openDialog(page);
    const tabs = (await page.locator('#pl-dialog-overlay .pl-tab').allInnerTexts()).map((s) => s.trim());
    if (JSON.stringify(tabs) !== JSON.stringify(['Binding', 'Request handling', 'Certificate', 'TLS protocols', 'HTTP'])) throw new Error('dialog tabs wrong: ' + JSON.stringify(tabs));
    if ((await page.locator('#pl-dialog-title').innerText()).trim() !== 'Edit proxy listener') throw new Error('dialog title wrong');
    if (!(await page.locator('#pl-panel-binding').isVisible())) throw new Error('Binding tab should be the first panel');
    if (!(await page.locator('#pl-port').count()) || (await page.locator('#pl-addr-loopback').isChecked()) !== true) throw new Error('Binding tab controls missing/wrong default');
    if (!(await page.locator('#pl-ok').count()) || !(await page.locator('#pl-cancel').count())) throw new Error('OK/Cancel buttons missing');
    step('dialogOpensWithTabs', { tabs, title: 'Edit proxy listener', rowAddr, bindDefault: 'loopback' });

    // 2. every tab shows its Burp controls
    await page.locator('#pl-dialog-overlay .pl-tab[data-pl-tab="request"]').click();
    for (const id of ['#pl-redirect-host', '#pl-redirect-port', '#pl-force-tls', '#pl-invisible']) if (!(await page.locator(id).isVisible())) throw new Error('Request handling tab missing ' + id);
    await page.locator('#pl-dialog-overlay .pl-tab[data-pl-tab="certificate"]').click();
    for (const id of ['#pl-cert-selfsigned', '#pl-cert-perhost', '#pl-cert-fixed', '#pl-cert-hostname', '#pl-cert-custom', '#pl-cert-file', '#pl-key-file']) if (!(await page.locator(id).count())) throw new Error('Certificate tab missing ' + id);
    if (!(await page.locator('#pl-cert-perhost').isChecked())) throw new Error('Generate CA-signed per-host certificates should be the default');
    if (!(await page.locator('#pl-cert-hostname').isDisabled()) || !(await page.locator('#pl-cert-file').isDisabled())) throw new Error('fixed-hostname / custom inputs should start disabled');
    await page.locator('#pl-cert-fixed').check();
    if (await page.locator('#pl-cert-hostname').isDisabled()) throw new Error('picking the fixed hostname option should enable its input');
    await page.locator('#pl-cert-perhost').check();
    await page.locator('#pl-dialog-overlay .pl-tab[data-pl-tab="tls"]').click();
    if (!(await page.locator('#pl-tls-default').isChecked())) throw new Error('Use the default protocols should be the default choice');
    if (!(await page.locator('#pl-tls-12').isDisabled())) throw new Error('protocol checkboxes should start disabled while the default is chosen');
    await page.locator('#pl-tls-custom').check();
    if (await page.locator('#pl-tls-12').isDisabled() || !(await page.locator('#pl-tls-12').isChecked()) || !(await page.locator('#pl-tls-13').isChecked())) throw new Error('custom protocols should enable the checkboxes with 1.2/1.3 ticked');
    await page.locator('#pl-tls-default').check();
    await page.locator('#pl-dialog-overlay .pl-tab[data-pl-tab="http"]').click();
    if (!(await page.locator('#pl-http2').isChecked())) throw new Error('Allow clients to use HTTP/2 should be ticked by default');
    step('allFiveTabs', { request: 4, certificate: 4, tlsProtocols: 4, http: 1 });

    // 3. Request handling: Redirect to host + port really moves the request
    await page.locator('#pl-dialog-overlay .pl-tab[data-pl-tab="request"]').click();
    await page.locator('#pl-redirect-host').fill('127.0.0.1');
    await page.locator('#pl-redirect-port').fill(String(OPORT));
    await okDialog(page);
    const r1 = await viaProxy(proxyAddr, 'http://bk-redirect.invalid:80/redirected?x=1', 'bk-redirect.invalid');
    if (r1.status !== 200 || r1.body !== 'listener-origin:/redirected?x=1') throw new Error('redirected request did not reach the origin: ' + JSON.stringify(r1));
    if (seen[seen.length - 1].host !== originHostPort) throw new Error('Host header was not rewritten to the redirect target: ' + seen[seen.length - 1].host);
    const summary = (await page.locator('#pl-row-options').innerText()).trim();
    if (!/redirect → 127\.0\.0\.1:/.test(summary)) throw new Error('listener row options should mention the redirect: ' + summary);
    step('requestHandlingRedirect', { status: r1.status, originSawHost: seen[seen.length - 1].host, summary });

    // 4. reopen: the dialog shows what was saved; clear the redirect and enable invisible proxying
    await openDialog(page, 'request');
    if ((await page.locator('#pl-redirect-host').inputValue()) !== '127.0.0.1' || (await page.locator('#pl-redirect-port').inputValue()) !== String(OPORT)) throw new Error('reopened dialog does not show the saved redirect');
    await page.locator('#pl-redirect-host').fill('');
    await page.locator('#pl-redirect-port').fill('0');
    await page.locator('#pl-invisible').check();
    await okDialog(page);
    const raw = await relativeToListener(proxyAddr, '/invisible-direct?y=2', originHostPort);
    if (!/listener-origin:\/invisible-direct\?y=2/.test(raw)) throw new Error('invisible relative request failed: ' + raw.slice(-90));
    step('requestHandlingInvisible', { originSawPath: '/invisible-direct?y=2' });
    await openDialog(page, 'request');
    await page.locator('#pl-invisible').uncheck();
    await okDialog(page);

    // 5. Certificate tab: self-signed certificate is presented to clients, then back to CA-signed per host
    await openDialog(page, 'certificate');
    await page.locator('#pl-cert-selfsigned').check();
    await okDialog(page);
    let t = await tlsViaProxy(proxyAddr, originHostPort, { servername: 'selfsigned.example', rejectUnauthorized: false });
    let peer = t.getPeerCertificate();
    t.destroy();
    if (!peer || peer.issuer.CN !== peer.subject.CN || peer.subject.CN !== 'selfsigned.example') throw new Error('self-signed mode: certificate is not self-signed for the SNI host: ' + JSON.stringify({ issuer: peer && peer.issuer, subject: peer && peer.subject }));
    await openDialog(page, 'certificate');
    await page.locator('#pl-cert-perhost').check();
    await okDialog(page);
    const caPage = await page.evaluate(() => document.querySelector('#ca-pem')?.value || '');
    void caPage;
    t = await tlsViaProxy(proxyAddr, originHostPort, { servername: 'perhost.example', rejectUnauthorized: false });
    peer = t.getPeerCertificate();
    t.destroy();
    if (peer.issuer.CN === peer.subject.CN || peer.subject.CN !== 'perhost.example') throw new Error('per-host mode: certificate should be CA-signed for the SNI host: ' + JSON.stringify({ issuer: peer.issuer, subject: peer.subject }));
    const caIssuer = peer.issuer.CN;
    step('certificateModes', { selfSigned: { cn: 'selfsigned.example', issuerEqualsSubject: true }, perHost: { cn: 'perhost.example', issuer: caIssuer } });

    // 6. Certificate tab: "a specific hostname" — one CA-signed certificate for every host
    await openDialog(page, 'certificate');
    await page.locator('#pl-cert-fixed').check();
    await page.locator('#pl-cert-hostname').fill('fixed.example');
    await okDialog(page);
    t = await tlsViaProxy(proxyAddr, originHostPort, { servername: 'anything.test', rejectUnauthorized: false });
    peer = t.getPeerCertificate();
    t.destroy();
    if (peer.subject.CN !== 'fixed.example') throw new Error('fixed hostname mode: presented CN = ' + peer.subject.CN);
    step('certificateFixedHostname', { cn: peer.subject.CN, sni: 'anything.test' });
    await openDialog(page, 'certificate');
    await page.locator('#pl-cert-perhost').check();
    await okDialog(page);

    // 7. TLS protocols tab: custom {TLSv1.3} refuses a TLS 1.2 client; default accepts it again
    await openDialog(page, 'tls');
    await page.locator('#pl-tls-custom').check();
    await page.locator('#pl-tls-12').uncheck();
    await page.locator('#pl-tls-13').check();
    await okDialog(page);
    let refused = false;
    try { const c = await tlsViaProxy(proxyAddr, originHostPort, { servername: 'tls13.example', rejectUnauthorized: false, maxVersion: 'TLSv1.2' }); c.destroy(); }
    catch (e) { refused = true; }
    if (!refused) throw new Error('with custom protocols {TLSv1.3} a TLS 1.2 client must be refused');
    let ok13 = await tlsViaProxy(proxyAddr, originHostPort, { servername: 'tls13.example', rejectUnauthorized: false, minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3' });
    const v13 = ok13.alpnProtocol || '(none)';
    const cipher13 = ok13.getCipher().version || ok13.getCipher().name;
    ok13.destroy();
    await openDialog(page, 'tls');
    await page.locator('#pl-tls-default').check();
    await okDialog(page);
    const c12 = await tlsViaProxy(proxyAddr, originHostPort, { servername: 'tls12.example', rejectUnauthorized: false, maxVersion: 'TLSv1.2' });
    c12.destroy();
    step('tlsProtocols', { custom13RefusedTls12: refused, tls13Accepted: true, defaultAcceptsTls12: true, seenProto: v13, cipher: cipher13 });

    // 8. HTTP tab: with HTTP/2 allowed the listener negotiates h2, with it off only http/1.1
    t = await tlsViaProxy(proxyAddr, originHostPort, { servername: 'h2.example', rejectUnauthorized: false, ALPNProtocols: ['h2', 'http/1.1'] });
    const protoOn = t.alpnProtocol;
    t.destroy();
    if (protoOn !== 'h2') throw new Error('with Allow clients to use HTTP/2 ticked the listener should negotiate h2, got ' + protoOn);
    await openDialog(page, 'http');
    await page.locator('#pl-http2').uncheck();
    await okDialog(page);
    t = await tlsViaProxy(proxyAddr, originHostPort, { servername: 'h2.example', rejectUnauthorized: false, ALPNProtocols: ['h2', 'http/1.1'] });
    const protoOff = t.alpnProtocol;
    t.destroy();
    if (protoOff !== 'http/1.1') throw new Error('with Allow clients to use HTTP/2 off the listener should negotiate http/1.1, got ' + protoOff);
    const summaryOff = (await page.locator('#pl-row-options').innerText()).trim();
    if (!/HTTP\/1\.1 only/.test(summaryOff)) throw new Error('listener row should say HTTP/1.1 only: ' + summaryOff);
    await openDialog(page, 'http');
    await page.locator('#pl-http2').check();
    await okDialog(page);
    step('http2Option', { allowed: protoOn, disabled: protoOff });

    // 9. Binding tab: binding to all interfaces really moves the listener, then back to loopback
    await openDialog(page, 'binding');
    await page.locator('#pl-addr-all').check();
    await page.waitForTimeout(150);
    if (await page.locator('#pl-addr-warning').isHidden()) throw new Error('the non-loopback warning should be visible for all interfaces');
    await okDialog(page);
    // Windows reports a 0.0.0.0 bind through net.Listener as the dual-stack wildcard [::]:port
    await page.waitForFunction(() => /^(0\.0\.0\.0|\[::\]):/.test(document.querySelector('#pl-row-addr')?.textContent || ''), null, { timeout: 10000 });
    const allRow = (await page.locator('#pl-row-addr').innerText()).trim();
    await openDialog(page, 'binding');
    await page.locator('#pl-addr-loopback').check();
    await okDialog(page);
    await page.waitForFunction(() => /^127\.0\.0\.1:/.test(document.querySelector('#pl-row-addr')?.textContent || ''), null, { timeout: 10000 });
    const loopRow = (await page.locator('#pl-row-addr').innerText()).trim();
    step('bindingAddress', { allInterfaces: allRow, backToLoopback: loopRow });

    // 10. Cancel discards the draft; OK persists across a reload
    await openDialog(page, 'binding');
    const portBefore = await page.locator('#pl-port').inputValue();
    await page.locator('#pl-port').fill('65530');
    await page.locator('#pl-cancel').click();
    await page.waitForFunction(() => !document.querySelector('#pl-dialog-overlay'), null, { timeout: 5000 });
    await openDialog(page, 'binding');
    if ((await page.locator('#pl-port').inputValue()) !== portBefore) throw new Error('Cancel must discard the edited port');
    await page.locator('#pl-cancel').click();
    const normal = await viaProxy(proxyAddr, `http://${originHostPort}/still-works`, originHostPort);
    if (normal.status !== 200 || normal.body !== 'listener-origin:/still-works') throw new Error('listener stopped working after the dialog round: ' + JSON.stringify(normal));
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    await page.waitForTimeout(900);
    await openProxySettings(page);
    await openDialog(page, 'request');
    if (await page.locator('#pl-invisible').isChecked()) throw new Error('invisible proxying should still be off after reload');
    await page.locator('#pl-dialog-overlay .pl-tab[data-pl-tab="http"]').click();
    await page.waitForTimeout(120);
    if (!(await page.locator('#pl-http2').isChecked())) throw new Error('Allow clients to use HTTP/2 should be on after reload');
    await page.locator('#pl-cancel').click();
    step('cancelAndPersist', { cancelDiscarded: true, portBefore, normalProxyWorks: true });

    results.ok = results.errors.length === 0;
  } catch (e) {
    results.ok = false; results.error = String(e && e.stack || e); console.error('LISTENER DIALOG SMOKE FAILED: ' + e);
  } finally {
    try { await page.screenshot({ path: SHOT_DIR + '/r79p45-proxy-listener-dialog.png', fullPage: false }); } catch (_) {}
    if (origin) try { origin.close(); } catch (_) {}
    await browser.close();
    console.log('RESULT_JSON ' + JSON.stringify(results));
    process.exit(results.ok ? 0 : 1);
  }
})();
