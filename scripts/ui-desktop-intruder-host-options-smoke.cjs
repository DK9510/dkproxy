// R79 P48 smoke — Burp's Intruder target options on the Intruder config toolbar:
//   "Update Host header to match target"  OFF → each request's own Host header is sent verbatim
//                                               (vhost / vhost-enumeration payloads); ON → the Host
//                                               header becomes the target authority.
//   "Set SNI to match the Host header"    OFF → the TLS SNI follows the target (the dial host);
//                                               ON → the TLS SNI follows the request's Host header.
// It also pins the fix for the reported bug: editing the request's Host header must NOT rewrite the
// target Host/Port fields (which made the Host header difference impossible and so broke vhost
// enumeration), and changing the target must not delete a ~payload~ position in the Host header.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __pane = require('./lib/intruder-pane.cjs');
const __dlg = require('./lib/app-dialog.cjs');
const http = require('http');
const https = require('https');
const net = require('net');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('OK ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(250); }
function freePort() {
  return new Promise((res, rej) => { const s = net.createServer(); s.on('error', rej); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
}
async function setTemplate(page, text) {
  const ta = page.locator('#it-grid textarea.msg-textarea').first();
  await ta.waitFor({ timeout: 8000 });
  await ta.fill(text);
  await page.waitForTimeout(250);
}
async function waitRows(page, n) {
  await page.waitForFunction((k) => document.querySelectorAll('#intruder-table tbody tr').length === k, n, { timeout: 20000 });
  await page.waitForTimeout(400);
}
async function closePopup(page) {
  const btn = page.locator('#it-popup-close');
  if (await btn.count()) { await btn.click(); await page.waitForTimeout(250); }
}
(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  // ---- origins -------------------------------------------------------------------------------
  const plainPort = await freePort();
  const plainSeen = [];
  const plain = http.createServer((req, res) => {
    plainSeen.push(req.headers.host || '');
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('host=' + (req.headers.host || ''));
  });
  await new Promise((r) => plain.listen(plainPort, '127.0.0.1', r));

  const certDir = path.join('D:/dkproxy/analysis/tmp', 'p48-sni-' + Date.now());
  fs.mkdirSync(certDir, { recursive: true });
  const keyPath = path.join(certDir, 'key.pem');
  const certPath = path.join(certDir, 'cert.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', keyPath, '-out', certPath, '-days', '2', '-subj', '/CN=vhost.test', '-addext', 'subjectAltName=DNS:vhost.test,DNS:*.vhost.test,DNS:localhost,IP:127.0.0.1'], { stdio: 'ignore' });
  const tlsPort = await freePort();
  const tlsSeen = [];       // SNI per handshake ('' when no SNI extension was sent)
  const tlsHosts = [];      // Host header per request
  const tlsServer = https.createServer({ key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) }, (req, res) => {
    tlsHosts.push(req.headers.host || '');
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('tls host=' + (req.headers.host || ''));
  });
  tlsServer.on('secureConnection', (sock) => { tlsSeen.push(sock.servername || ''); });
  await new Promise((r) => tlsServer.listen(tlsPort, '127.0.0.1', r));

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  await __dlg.install(page);
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'intruder-host-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await nav(page, 'intruder');
    await page.waitForSelector('#it-host', { timeout: 10000 });

    // 1. the two options exist on the config toolbar, unchecked by default, with Burp's labels
    for (const id of ['#it-update-host', '#it-sni-host']) {
      if ((await page.locator(id).count()) !== 1) throw new Error('Intruder option missing: ' + id);
      if (await page.locator(id).isChecked()) throw new Error(id + ' should be unchecked by default');
    }
    const toolbar = (await page.locator('.intruder-top').innerText()).replace(/\s+/g, ' ');
    if (!toolbar.includes('Update Host header to match target')) throw new Error('toolbar lacks the "Update Host header to match target" label: ' + toolbar.slice(0, 200));
    if (!toolbar.includes('Set SNI to match the Host header')) throw new Error('toolbar lacks the "Set SNI to match the Host header" label');
    step('optionsPresent', { updateHostHeader: false, sniHostHeader: false });

    // 2. THE FIX (reported bug): editing the request's Host header must not move the target fields.
    await page.locator('#it-scheme').selectOption('http');
    await page.locator('#it-host').fill('127.0.0.1');
    await page.locator('#it-port').fill(String(plainPort));
    await __pane.showPane(page, 'payloads');
    await page.locator('.pset-values').first().fill('a\nb');
    await __pane.showPane(page, 'settings');
    await page.locator('#it-concurrency').fill('1');
    await setTemplate(page, `GET /host/~x~ HTTP/1.1\nHost: vhost.test\n\n`);
    const target = { host: await page.locator('#it-host').inputValue(), port: await page.locator('#it-port').inputValue(), scheme: await page.locator('#it-scheme').inputValue() };
    if (target.host !== '127.0.0.1' || target.port !== String(plainPort) || target.scheme !== 'http') {
      throw new Error('editing the request Host header must not rewrite the target, target is now ' + JSON.stringify(target));
    }
    const tplLine = await page.locator('#it-grid textarea.msg-textarea').first().inputValue();
    if (!/Host: vhost\.test/.test(tplLine)) throw new Error('the template lost its Host header: ' + tplLine.replace(/\n/g, ' | '));
    step('hostHeaderDoesNotMoveTarget', { target, templateHost: 'vhost.test' });

    // 3. vhost enumeration: option OFF → the Host header is sent verbatim to the target
    await page.locator('#it-start').click();
    await waitRows(page, 3);
    await closePopup(page);
    // R79 P49: the run starts with the baseline request, so 3 requests reach the origin.
    if (plainSeen.length !== 3 || plainSeen[0] !== 'vhost.test' || plainSeen[1] !== 'vhost.test' || plainSeen[2] !== 'vhost.test') {
      throw new Error('option off should send the template Host header verbatim, origin saw ' + JSON.stringify(plainSeen));
    }
    step('hostHeaderVerbatimWhenOff', { originSaw: plainSeen.slice() });

    // 4. option ON → the Host header becomes the target authority
    await page.locator('#it-update-host').check();
    await page.waitForTimeout(150);
    await page.locator('#it-start').click();
    await waitRows(page, 3);
    const wantAuthority = `127.0.0.1:${plainPort}`;
    const body = (await page.locator('#it-result-detail').innerText()) || '';
    if (!body.includes('host=' + wantAuthority)) throw new Error('the result viewer should show the rewritten Host header: ' + body.slice(0, 200));
    await closePopup(page);
    if (plainSeen.length !== 6 || plainSeen[3] !== wantAuthority || plainSeen[4] !== wantAuthority || plainSeen[5] !== wantAuthority) {
      throw new Error('option on should send Host ' + wantAuthority + ', origin saw ' + JSON.stringify(plainSeen));
    }
    step('updateHostHeaderToMatchTarget', { originSaw: plainSeen.slice(3), authority: wantAuthority });

    // 5. a ~payload~ position in the Host header survives a target edit (vhost enumeration template)
    await page.locator('#it-update-host').uncheck();
    await setTemplate(page, `GET /vhost HTTP/1.1\nHost: ~x~.vhost.test\n\n`);
    await page.locator('#it-port').fill(String(plainPort));
    await page.waitForTimeout(250);
    const templated = await page.locator('#it-grid textarea.msg-textarea').first().inputValue();
    if (!/Host: ~x~\.vhost\.test/.test(templated)) throw new Error('a target edit deleted the Host header position: ' + templated.replace(/\n/g, ' | '));
    step('hostPositionSurvivesTargetEdit', { templateHost: '~x~.vhost.test', targetPort: await page.locator('#it-port').inputValue() });

    // 6. SNI: with a hostname target, OFF → SNI is the target host; ON → SNI is the Host header
    await page.locator('#it-scheme').selectOption('https');
    await page.locator('#it-host').fill('localhost');
    await page.locator('#it-port').fill(String(tlsPort));
    await page.locator('#it-protocol').selectOption('http1.1');
    await __pane.showPane(page, 'payloads');
    await page.locator('.pset-values').first().fill('alpha');
    await __pane.showPane(page, 'settings');
    await setTemplate(page, `GET /sni HTTP/1.1\nHost: vhost.test\n\n`);
    // one marker so the attack has a position — in the path, the Host header stays static
    await setTemplate(page, `GET /sni/~x~ HTTP/1.1\nHost: vhost.test\n\n`);
    await page.locator('#it-start').click();
    await waitRows(page, 2);
    await closePopup(page);
    if (tlsSeen.length !== 1 || tlsSeen[0] !== 'localhost') throw new Error('with the SNI option off the handshake should use the target host (localhost), TLS server saw ' + JSON.stringify(tlsSeen));
    step('sniMatchesTargetWhenOff', { tlsServerSaw: tlsSeen.slice(), hostHeaderSeen: tlsHosts.slice() });

    await page.locator('#it-sni-host').check();
    await page.waitForTimeout(150);
    await page.locator('#it-start').click();
    await waitRows(page, 2);
    await closePopup(page);
    if (tlsSeen.length !== 2 || tlsSeen[1] !== 'vhost.test') throw new Error('with the SNI option on the handshake should use the Host header (vhost.test), TLS server saw ' + JSON.stringify(tlsSeen));
    step('sniMatchesHostHeaderWhenOn', { tlsServerSaw: tlsSeen.slice(1) });
    if (tlsHosts.length !== 4 || tlsHosts.some((h) => h !== 'vhost.test')) throw new Error('the Host header should be sent unchanged either way (baseline and payload), TLS server saw ' + JSON.stringify(tlsHosts));

    // 7. both options survive Save attack → reload → select the saved attack
    await page.locator('#it-update-host').check();
    await __pane.showPane(page, 'settings');
    await page.locator('#it-save-attack').click();
    await page.waitForFunction(() => /Saved|saved/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 8000 });
    await page.waitForTimeout(600);
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.waitForTimeout(900);
    await nav(page, 'intruder');
    await page.waitForSelector('#it-host', { timeout: 10000 });
    await __pane.showPane(page, 'settings');
    await page.waitForFunction(() => { const s = document.querySelector('#it-saved'); return s && s.offsetParent !== null && s.options.length > 1; }, null, { timeout: 10000 });
    await page.locator('#it-saved').selectOption({ index: 1 });
    await page.waitForTimeout(700);
    const savedValue = await page.locator('#it-saved').inputValue();
    if (!(await page.locator('#it-update-host').isChecked())) throw new Error('Update Host header to match target should be restored from the saved attack');
    if (!(await page.locator('#it-sni-host').isChecked())) throw new Error('Set SNI to match the Host header should be restored from the saved attack');
    step('persisted', { savedId: savedValue, updateHostHeader: true, sniHostHeader: true });

    results.ok = results.errors.length === 0;
  } catch (e) {
    results.ok = false; results.error = String(e && e.stack || e); console.error('INTRUDER HOST OPTIONS SMOKE FAILED: ' + e);
  } finally {
    try { await page.screenshot({ path: SHOT_DIR + '/r79p48-intruder-host-options.png', fullPage: false }); } catch (_) {}
    try { plain.close(); } catch (_) {}
    try { tlsServer.close(); } catch (_) {}
    await browser.close();
    console.log('RESULT_JSON ' + JSON.stringify(results));
    process.exit(results.ok ? 0 : 1);
  }
})();
