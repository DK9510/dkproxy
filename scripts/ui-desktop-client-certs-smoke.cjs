// R68 smoke (new feature only) — Client TLS certificates (mTLS): Settings → Network → TLS table.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const https = require('https');
const tls = require('tls');
const net = require('net');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.R68_ORIGIN_PORT || 19741);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const CERTS_DIR = 'D:/dkproxy/analysis/tmp/r68-smoke-certs';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(300); }
async function openTlsSettings(page) {
  await nav(page, 'settings');
  await page.waitForSelector('.settings-side [data-settings-page="network-tls"]', { timeout: 8000 });
  await page.locator('.settings-side [data-settings-page="network-tls"]').click();
  await page.waitForSelector('#client-cert-rules', { timeout: 6000 });
  await page.waitForTimeout(300);
}
async function save(page) { await page.locator('#btn-save-settings').click(); await page.waitForFunction(() => /Settings saved/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 7000 }); await page.waitForTimeout(450); }
function httpsViaProxy(proxy, host, port, reqPath) {
  return new Promise((resolve, reject) => {
    const conn = net.connect(proxy.port, proxy.host);
    let buf = Buffer.alloc(0); let done = false;
    const fail = (e) => { if (!done) { done = true; try { conn.destroy(); } catch (_) {} reject(e); } };
    conn.on('error', fail);
    conn.on('connect', () => conn.write(`CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\n\r\n`));
    const onData = (d) => {
      buf = Buffer.concat([buf, d]);
      const i = buf.indexOf('\r\n\r\n');
      if (i < 0) return;
      conn.removeListener('data', onData);
      const head = buf.slice(0, i).toString('latin1');
      if (!/^HTTP\/1\.1 200/.test(head)) return fail(new Error('CONNECT failed: ' + head.slice(0, 100)));
      const tlsSock = tls.connect({ socket: conn, rejectUnauthorized: false });
      tlsSock.on('error', fail);
      tlsSock.on('secureConnect', () => {
        const cert = tlsSock.getPeerCertificate(true) || {};
        tlsSock.write(`GET ${reqPath} HTTP/1.1\r\nHost: ${host}:${port}\r\nConnection: close\r\n\r\n`);
        let raw = Buffer.alloc(0);
        tlsSock.on('data', (x) => { raw = Buffer.concat([raw, x]); });
        tlsSock.on('end', () => {
          if (done) return; done = true;
          const s = raw.toString('latin1'); const j = s.indexOf('\r\n\r\n');
          resolve({ subject: (cert.subject && cert.subject.CN) || '', status: Number((s.match(/^HTTP\/1\.1 (\d+)/) || [])[1] || 0), body: j >= 0 ? s.slice(j + 4) : '' });
        });
      });
    };
    conn.on('data', onData);
  });
}
(async () => {
  const src = fs.readFileSync(path.join(__dirname, 'ui-desktop-host-h2-sni-smoke.cjs'), 'utf8');
  const CERT_PEM = /const CERT_PEM = `([\s\S]*?)`;/.exec(src)[1];
  const KEY_PEM = /const KEY_PEM = `([\s\S]*?)`;/.exec(src)[1];
  fs.mkdirSync(CERTS_DIR, { recursive: true });
  const certPath = path.join(CERTS_DIR, 'client.pem');
  const keyPath = path.join(CERTS_DIR, 'client.key');
  fs.writeFileSync(certPath, CERT_PEM);
  fs.writeFileSync(keyPath, KEY_PEM);
  // HTTPS origin that requires a client certificate trusted via the self-signed cert (also its own CA)
  const origin = https.createServer({ key: KEY_PEM, cert: CERT_PEM, requestCert: true, rejectUnauthorized: true, ca: CERT_PEM }, (req, res) => {
    let authorized = false; let cn = '';
    try { authorized = !!req.socket.authorized; cn = req.socket.getPeerCertificate().subject.CN || ''; } catch (_) {}
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end(`mtls-ok authorized=${authorized} cn=${cn}`);
  });
  origin.on('tlsClientError', () => {});
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  const page = await context.newPage();
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'r68-' + Date.now();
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

    // 1. Section + empty table
    await openTlsSettings(page);
    if (!(await page.locator('.settings-card h3', { hasText: 'Client TLS certificates (mTLS)' }).count())) throw new Error('client cert heading missing');
    if (await page.locator('#client-cert-rules tbody tr').count() !== 0) throw new Error('client cert table should start empty');
    if ((await page.locator('#client-cert-rules thead th').allInnerTexts()).map((x) => x.trim()).join('|') !== 'On|Destination host (wildcard)|Certificate (PEM) path|Private key (PEM) path|') throw new Error('client cert table headers wrong');
    step('sectionAndDefaults', { heading: true, rules: 0 });

    // 2. Baseline: origin requires mTLS → upstream fails
    const base = await httpsViaProxy(proxy, '127.0.0.1', ORIGIN_PORT, '/mtls');
    if (base.status === 200 && base.body.includes('mtls-ok')) throw new Error('origin requiring mTLS should reject a request without a client certificate: ' + JSON.stringify(base));
    step('baselineRejected', { status: base.status, body: base.body.replace(/\s+/g, ' ').slice(0, 80) });

    // 3. Add rule → mTLS succeeds
    await page.locator('.cc-add[data-target="#client-cert-rules"]').click();
    const row = page.locator('#client-cert-rules tbody tr').first();
    await row.locator('.cc-host').fill('127.0.0.1');
    await row.locator('.cc-cert').fill(certPath);
    await row.locator('.cc-key').fill(keyPath);
    await page.waitForTimeout(200);
    await page.locator('#client-cert-rules').scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(SHOT_DIR, 'r68-client-certs.png') });
    await save(page);
    const ok = await httpsViaProxy(proxy, '127.0.0.1', ORIGIN_PORT, '/mtls');
    if (ok.status !== 200 || !ok.body.includes('mtls-ok authorized=true cn=virtual.test')) throw new Error('mTLS request with client cert should succeed: ' + JSON.stringify(ok));
    step('ruleClientCertAccepted', { host: '127.0.0.1', status: ok.status, body: ok.body.replace(/\s+/g, ' ').slice(0, 80), peerCert: ok.subject });

    // 4. Disable rule → rejected again; re-enable → accepted
    await openTlsSettings(page);
    await page.locator('#client-cert-rules .cc-enabled').first().uncheck();
    await save(page);
    const off = await httpsViaProxy(proxy, '127.0.0.1', ORIGIN_PORT, '/mtls');
    if (off.status === 200 && off.body.includes('mtls-ok')) throw new Error('disabled client-cert rule should not present the certificate');
    await openTlsSettings(page);
    await page.locator('#client-cert-rules .cc-enabled').first().check();
    await save(page);
    const on2 = await httpsViaProxy(proxy, '127.0.0.1', ORIGIN_PORT, '/mtls');
    if (on2.status !== 200 || !on2.body.includes('mtls-ok authorized=true')) throw new Error('re-enabled client-cert rule should present the certificate again: ' + JSON.stringify(on2));
    step('disableEnableRule', { disabledRejected: true, reenabledAccepted: true });

    // 5. Reload persistence
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 10000 });
    await page.waitForTimeout(900);
    await openTlsSettings(page);
    const rows = await page.locator('#client-cert-rules tbody tr').count();
    const hostVal = rows ? await page.locator('#client-cert-rules .cc-host').first().inputValue() : '';
    const certVal = rows ? await page.locator('#client-cert-rules .cc-cert').first().inputValue() : '';
    const keyVal = rows ? await page.locator('#client-cert-rules .cc-key').first().inputValue() : '';
    if (rows !== 1 || hostVal !== '127.0.0.1' || certVal !== certPath || keyVal !== keyPath) throw new Error('client cert rule not persisted after reload: ' + JSON.stringify({ rows, hostVal, certVal, keyVal }));
    step('reloadPersistence', { rules: rows, hostPattern: hostVal, certPath: certVal, keyPath: keyVal });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R68 SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r68-failure.png') }); } catch (_) {}
  } finally { await context.close(); await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'r68-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
