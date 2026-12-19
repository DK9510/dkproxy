// R67 smoke (new feature only) — Proxy TLS pass through.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const https = require('https');
const tls = require('tls');
const net = require('net');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.R67_ORIGIN_PORT || 19731);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('? ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(300); }
async function openProxySettings(page) {
  await nav(page, 'settings');
  await page.waitForSelector('.settings-side [data-settings-page="proxy"]', { timeout: 8000 });
  await page.locator('.settings-side [data-settings-page="proxy"]').click();
  await page.waitForSelector('#tls-pt-rules', { timeout: 6000 });
  await page.waitForTimeout(300);
}
async function save(page) { await page.locator('#btn-save-settings').click(); await page.waitForFunction(() => /Settings saved/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 7000 }); await page.waitForTimeout(450); }
function httpsViaProxy(proxy, host, port, reqPath, rejectUnauthorized) {
  return new Promise((resolve, reject) => {
    const conn = net.connect(proxy.port, proxy.host);
    let buf = Buffer.alloc(0);
    let done = false;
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
      const tlsSock = tls.connect({ socket: conn, rejectUnauthorized: !!rejectUnauthorized });
      tlsSock.on('error', fail);
      tlsSock.on('secureConnect', () => {
        const cert = tlsSock.getPeerCertificate(true) || {};
        tlsSock.write(`GET ${reqPath} HTTP/1.1\r\nHost: ${host}:${port}\r\nConnection: close\r\n\r\n`);
        let raw = Buffer.alloc(0);
        tlsSock.on('data', (x) => { raw = Buffer.concat([raw, x]); });
        tlsSock.on('end', () => {
          if (done) return;
          done = true;
          const s = raw.toString('latin1');
          const j = s.indexOf('\r\n\r\n');
          const body = j >= 0 ? s.slice(j + 4) : '';
          resolve({ fingerprint: cert.fingerprint256 || '', subject: (cert.subject && cert.subject.CN) || '', issuer: (cert.issuer && cert.issuer.CN) || '', status: Number((s.match(/^HTTP\/1\.1 (\d+)/) || [])[1] || 0), body });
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
  const originFp = new crypto.X509Certificate(CERT_PEM).fingerprint256;
  const origin = https.createServer({ key: KEY_PEM, cert: CERT_PEM }, (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('tls-origin ' + req.url);
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  const page = await context.newPage();
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'r67-' + Date.now();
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

    await openProxySettings(page);
    if (!(await page.locator('.settings-card h3', { hasText: 'TLS pass through' }).count())) throw new Error('TLS pass through heading missing');
    if (await page.locator('#tls-pt-rules tbody tr').count() !== 0) throw new Error('pass-through table should start empty');
    if (await page.locator('#set-tls-pt-auto').isChecked()) throw new Error('auto-on-fail should default unchecked');
    if ((await page.locator('#tls-pt-rules thead th').allInnerTexts()).map((x) => x.trim()).join('|') !== 'On|Host / IP pattern|Port (0 = any)|') throw new Error('pass-through table headers wrong');
    step('sectionAndDefaults', { heading: true, rules: 0, autoOnFail: false });

    const mitm = await httpsViaProxy(proxy, '127.0.0.1', ORIGIN_PORT, '/tls-mitm', false);
    if (mitm.status !== 200 || mitm.body !== 'tls-origin /tls-mitm') throw new Error('baseline HTTPS via proxy failed: ' + JSON.stringify(mitm));
    if (mitm.fingerprint === originFp) throw new Error('baseline should be MITM (forged dkproxy cert), not origin cert');
    step('baselineMitm', { status: mitm.status, bodyOk: true, peerCertIssuer: mitm.issuer });

    await page.locator('.tpt-add[data-target="#tls-pt-rules"]').click();
    const row = page.locator('#tls-pt-rules tbody tr').first();
    await row.locator('.tpt-host').fill('127\\.0\\.0\\.1');
    await row.locator('.tpt-port').fill(String(ORIGIN_PORT));
    await page.waitForTimeout(200);
    await page.locator('#tls-pt-rules').scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(SHOT_DIR, 'r67-tls-pass-through.png') });
    await save(page);
    const pt = await httpsViaProxy(proxy, '127.0.0.1', ORIGIN_PORT, '/tls-pt', false);
    if (pt.status !== 200 || !pt.body.includes('tls-origin /tls-pt')) throw new Error('pass-through HTTPS request failed: ' + JSON.stringify(pt));
    if (pt.fingerprint !== originFp) throw new Error('pass-through client should see the origin certificate; got issuer ' + pt.issuer);
    if (!/virtual\.test/.test(pt.subject)) throw new Error('pass-through peer cert subject should be origin CN virtual.test, got ' + pt.subject);
    step('rulePassThrough', { rule: { host: '127\\.0\\.0\\.1', port: ORIGIN_PORT }, status: pt.status, peerCertMatchesOrigin: true, subject: pt.subject, issuer: pt.issuer });

    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 12000 });
    await page.waitForFunction(() => Array.from(document.querySelectorAll('#history-table tbody tr')).some((tr) => tr.innerText.includes('/tls-mitm')), null, { timeout: 10000 });
    const hist = await page.locator('#history-table tbody tr').evaluateAll((els) => els.map((e) => e.innerText.replace(/\s+/g, ' ')));
    if (!hist.some((t) => t.includes('/tls-mitm'))) throw new Error('MITM request should be in history');
    if (hist.some((t) => t.includes('/tls-pt'))) throw new Error('pass-through request must not appear in HTTP history: ' + JSON.stringify(hist));
    step('historyMitmOnly', { mitmRecorded: true, passThroughRecorded: false, rows: hist.length });

    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 10000 });
    await page.waitForTimeout(900);
    await openProxySettings(page);
    let rows = await page.locator('#tls-pt-rules tbody tr').count();
    let hostVal = await page.locator('#tls-pt-rules .tpt-host').first().inputValue();
    let portVal = await page.locator('#tls-pt-rules .tpt-port').first().inputValue();
    if (rows !== 1 || hostVal !== '127\\.0\\.0\\.1' || portVal !== String(ORIGIN_PORT)) throw new Error('rule not persisted after reload: ' + JSON.stringify({ rows, hostVal, portVal }));
    step('reloadPersistence', { rules: rows, hostPattern: hostVal, port: portVal });

    await page.locator('.tpt-remove').first().click();
    await page.waitForTimeout(150);
    await page.locator('#set-tls-pt-auto').check();
    await save(page);
    let strictFailed = false;
    try { await httpsViaProxy(proxy, '127.0.0.1', ORIGIN_PORT, '/tls-strict', true); } catch (_) { strictFailed = true; }
    if (!strictFailed) throw new Error('strict client should reject the forged dkproxy cert');
    await page.waitForTimeout(700);
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 10000 });
    await page.waitForTimeout(900);
    await openProxySettings(page);
    rows = await page.locator('#tls-pt-rules tbody tr').count();
    const autoHost = rows ? await page.locator('#tls-pt-rules .tpt-host').first().inputValue() : '';
    const autoPort = rows ? await page.locator('#tls-pt-rules .tpt-port').first().inputValue() : '';
    const autoChecked = await page.locator('#set-tls-pt-auto').isChecked();
    if (!autoChecked) throw new Error('auto-on-fail checkbox should persist as checked');
    if (rows !== 1 || !autoHost.includes('127') || autoPort !== String(ORIGIN_PORT)) throw new Error('auto-on-fail should add a rule for 127.0.0.1:' + ORIGIN_PORT + ' ? ' + JSON.stringify({ rows, autoHost, autoPort }));
    await page.locator('#tls-pt-rules').scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(SHOT_DIR, 'r67-tls-auto-rule.png') });
    const retry = await httpsViaProxy(proxy, '127.0.0.1', ORIGIN_PORT, '/tls-retry', false);
    if (retry.status !== 200 || !retry.body.includes('tls-origin /tls-retry')) throw new Error('retry after auto-add failed: ' + JSON.stringify(retry));
    if (retry.fingerprint !== originFp) throw new Error('retry after auto-added rule should pass through and see the origin certificate');
    step('autoOnFail', { strictClientRejectedFirst: true, autoRuleAdded: { hostPattern: autoHost, port: autoPort }, checkboxPersisted: true, retryPassedThrough: true, retryPeerCertIsOrigin: true });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R67 SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r67-failure.png') }); } catch (_) {}
  } finally { await context.close(); await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'r67-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
