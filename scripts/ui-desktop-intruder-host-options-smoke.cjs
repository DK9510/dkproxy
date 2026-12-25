// R79 P48 smoke — Burp's Intruder target options on the Intruder config toolbar:
//   "Update Host header to match target"  → every attack request's Host header becomes the target
//                                           authority (host, plus :port when it is not the default)
//   "Set SNI to match the Host header"    → the upstream TLS handshake carries the request's Host
//                                           header as SNI instead of the dial target
// Both are proven against real origins (a plain HTTP server records the Host header it received; a
// TLS server records the SNI of every handshake) and both survive save → reload of the attack.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __pane = require('./lib/intruder-pane.cjs');
const __dlg = require('./lib/app-dialog.cjs');
const http = require('http');
const https = require('https');
const tls = require('tls');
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
  await page.waitForTimeout(200);
}
async function closePopup(page) {
  const btn = page.locator('#it-popup-close');
  if (await btn.count()) { await btn.click(); await page.waitForTimeout(250); }
}
async function waitRows(page, n) {
  await page.waitForFunction((k) => document.querySelectorAll('#intruder-table tbody tr').length === k, n, { timeout: 20000 });
  await page.waitForTimeout(400);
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

  // a self-signed certificate for the TLS origin (openssl ships with git-bash)
  const certDir = path.join('D:/dkproxy/analysis/tmp', 'p48-sni-' + Date.now());
  fs.mkdirSync(certDir, { recursive: true });
  const keyPath = path.join(certDir, 'key.pem');
  const certPath = path.join(certDir, 'cert.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', keyPath, '-out', certPath, '-days', '2', '-subj', '/CN=vhost.test', '-addext', 'subjectAltName=DNS:vhost.test,DNS:*.vhost.test,IP:127.0.0.1'], { stdio: 'ignore' });
  const tlsPort = await freePort();
  const tlsSeen = [];
  const tlsServer = https.createServer({ key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) }, (req, res) => {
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

    // 2. plain HTTP origin: with the option off the template's Host header is sent as written
    await page.locator('#it-scheme').selectOption('http');
    await page.locator('#it-host').fill('127.0.0.1');
    await page.locator('#it-port').fill(String(plainPort));
    // The editor keeps the request's Host header in step with the Host field, so the template carries
    // a Host header that still resolves to the origin: "localhost". With the option off the origin
    // receives exactly that; with it on the Host header is rewritten to the target authority.
    await setTemplate(page, `GET /host/~x~ HTTP/1.1\nHost: localhost\n\n`);
    await __pane.showPane(page, 'payloads');
    await page.locator('.pset-values').first().fill('a\nb');
    await __pane.showPane(page, 'settings');
    await page.locator('#it-concurrency').fill('1');
    await page.locator('#it-start').click();
    await waitRows(page, 2);
    await closePopup(page);
    if (plainSeen.length !== 2 || plainSeen[0] !== 'localhost' || plainSeen[1] !== 'localhost') throw new Error('option off should send the template Host header, origin saw ' + JSON.stringify(plainSeen));
    step('hostHeaderUnchangedByDefault', { host: plainSeen.slice() });

    // 3. tick "Update Host header to match target" → the Host header becomes host:port
    await page.locator('#it-update-host').check();
    await page.waitForTimeout(150);
    await page.locator('#it-start').click();
    await waitRows(page, 2);
    const wantAuthority = `localhost:${plainPort}`;
    if (plainSeen.length !== 4 || plainSeen[2] !== wantAuthority || plainSeen[3] !== wantAuthority) throw new Error('option on should send Host ' + wantAuthority + ', origin saw ' + JSON.stringify(plainSeen));
    const body = (await page.locator('#it-result-detail').innerText()) || '';
    if (!body.includes('host=' + wantAuthority)) throw new Error('the result viewer should show the rewritten Host header: ' + body.slice(0, 200));
    await closePopup(page);
    step('updateHostHeaderToMatchTarget', { originSaw: plainSeen.slice(2), authority: wantAuthority });

    // 4. TLS origin: tick "Set SNI to match the Host header" → the handshake carries Host as SNI
    await page.locator('#it-update-host').uncheck();
    await page.locator('#it-scheme').selectOption('https');
    await page.locator('#it-host').fill('127.0.0.1');
    await page.locator('#it-port').fill(String(tlsPort));
    await page.locator('#it-protocol').selectOption('http1.1');
    // A Host header containing a payload position (~x~) keeps the dial target at the Host/Port
    // fields while the Host header itself is attacker-controlled — exactly the case the SNI option
    // exists for: the handshake must follow the Host header, not the dial target.
    await __pane.showPane(page, 'payloads');
    await page.locator('.pset-values').first().fill('alpha');
    await __pane.showPane(page, 'settings');
    await setTemplate(page, `GET /sni HTTP/1.1\nHost: ~x~.vhost.test\n\n`);
    await page.locator('#it-sni-host').check();
    await page.waitForTimeout(150);
    await page.locator('#it-start').click();
    await waitRows(page, 1);
    await closePopup(page);
    if (tlsSeen.length !== 1 || tlsSeen[0] !== 'alpha.vhost.test') throw new Error('SNI should follow the Host header, TLS server saw ' + JSON.stringify(tlsSeen));
    step('sniFromHostHeader', { tlsServerSaw: tlsSeen.slice() });

    // 5. with the option off the SNI is the dial target (an IP literal sends no SNI at all)
    await page.locator('#it-sni-host').uncheck();
    await page.waitForTimeout(150);
    await page.locator('#it-start').click();
    await waitRows(page, 1);
    await closePopup(page);
    if (tlsSeen.length !== 2 || tlsSeen[1] !== '') throw new Error('with the option off no SNI should be sent for an IP target, TLS server saw ' + JSON.stringify(tlsSeen));
    step('sniOffSendsNone', { tlsServerSaw: tlsSeen.slice(1) });

    // 6. both options survive Save attack → reload → select the saved attack
    await page.locator('#it-update-host').check();
    await page.locator('#it-sni-host').check();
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
    // pick the attack saved a moment ago (the newest option that is not the placeholder)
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
