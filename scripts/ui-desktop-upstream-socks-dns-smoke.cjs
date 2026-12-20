// R79 P11 smoke — SOCKS5 upstream proxy and custom DNS servers, end to end.
//
// The smoke runs its own SOCKS5 proxy (RFC 1928, no auth) and its own UDP DNS server inside the
// test, so "the traffic really went through the proxy" and "the name really resolved through the
// configured DNS server" are measured facts rather than UI state:
//   · Settings → Network → Connections gets a Type column (HTTP / SOCKS5) that persists.
//   · A SOCKS5 rule saved in the UI carries a Repeater send — the fake proxy records the CONNECT.
//   · Disabling the rule puts the next send back on a direct connection.
//   · Settings → Network → DNS has the enable/disable toggle plus the server list, both persisting;
//     with it on, a hostname only the fake DNS knows resolves and the request reaches the origin;
//     with it off the same name fails.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __dlg = require('./lib/app-dialog.cjs'); // R79 P10 in-app dialogs
const fs = require('fs');
const path = require('path');
const net = require('net');
const http = require('http');
const dgram = require('dgram');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }

// ---- a minimal SOCKS5 proxy (no auth) that records every CONNECT target --------------------------
function startSocks() {
  const targets = [];
  const server = net.createServer((c) => {
    let stage = 0;
    let buf = Buffer.alloc(0);
    let upstream = null;
    c.on('error', () => {});
    c.on('data', (chunk) => {
      if (upstream) { upstream.write(chunk); return; }
      buf = Buffer.concat([buf, chunk]);
      if (stage === 0) {
        if (buf.length < 2) return;
        const n = buf[1];
        if (buf.length < 2 + n) return;
        buf = buf.subarray(2 + n);
        c.write(Buffer.from([0x05, 0x00]));
        stage = 1;
      }
      if (stage === 1) {
        if (buf.length < 5) return;
        const atyp = buf[3];
        let hostLen, off;
        if (atyp === 0x01) { hostLen = 4; off = 4; }
        else if (atyp === 0x04) { hostLen = 16; off = 4; }
        else if (atyp === 0x03) { hostLen = buf[4]; off = 5; }
        else { c.destroy(); return; }
        if (buf.length < off + hostLen + 2) return;
        let host;
        if (atyp === 0x03) host = buf.subarray(off, off + hostLen).toString();
        else if (atyp === 0x01) host = Array.from(buf.subarray(off, off + 4)).join('.');
        else host = 'ipv6';
        const port = buf.readUInt16BE(off + hostLen);
        buf = buf.subarray(off + hostLen + 2);
        targets.push(host + ':' + port);
        upstream = net.connect(port, host === 'ipv6' ? '::1' : host, () => {
          c.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
          if (buf.length) upstream.write(buf);
        });
        upstream.on('data', (d) => c.write(d));
        upstream.on('close', () => c.destroy());
        upstream.on('error', () => c.destroy());
        stage = 2;
      }
    });
    c.on('close', () => { if (upstream) upstream.destroy(); });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, targets })));
}

// ---- a minimal UDP DNS server: one A record for one name, NOERROR/empty for AAAA ---------------
function startDns(name, ip) {
  const queries = [];
  const sock = dgram.createSocket('udp4');
  sock.on('message', (msg, rinfo) => {
    let i = 12;
    const labels = [];
    while (i < msg.length && msg[i] !== 0) { const l = msg[i]; labels.push(msg.subarray(i + 1, i + 1 + l).toString()); i += 1 + l; }
    if (i + 5 > msg.length) return;
    const qtype = msg.readUInt16BE(i + 1);
    const qend = i + 5;
    const qname = labels.join('.').toLowerCase();
    queries.push(qname + '/' + qtype);
    const answer = qname === name.toLowerCase() && qtype === 1;
    const head = Buffer.alloc(12);
    msg.copy(head, 0, 0, 2);            // ID
    head.writeUInt16BE(0x8180, 2);      // response, RA, NOERROR
    head.writeUInt16BE(1, 4);           // QDCOUNT
    head.writeUInt16BE(answer ? 1 : 0, 6);
    const parts = [head, msg.subarray(12, qend)];
    if (answer) {
      const rr = Buffer.alloc(16);
      rr.writeUInt16BE(0xc00c, 0);      // pointer to the question name
      rr.writeUInt16BE(1, 2);           // TYPE A
      rr.writeUInt16BE(1, 4);           // CLASS IN
      rr.writeUInt32BE(60, 6);          // TTL
      rr.writeUInt16BE(4, 10);
      ip.split('.').forEach((o, k) => rr.writeUInt8(Number(o), 12 + k));
      parts.push(rr);
    }
    sock.send(Buffer.concat(parts), rinfo.port, rinfo.address);
  });
  return new Promise((resolve) => sock.bind(0, '127.0.0.1', () => resolve({ sock, port: sock.address().port, queries })));
}

(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const originHosts = [];
  const origin = http.createServer((req, res) => {
    originHosts.push(req.headers.host || '');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, host: req.headers.host, path: req.url }));
  });
  await new Promise((r) => origin.listen(0, '127.0.0.1', r));
  const oport = origin.address().port;
  const socks = await startSocks();
  const dns = await startDns('custom-dns.test', '127.0.0.1');

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
  page.on('dialog', async (d) => { results.errors.push('native dialog: ' + d.message()); try { await d.dismiss(); } catch (_) {} });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') results.errors.push('console: ' + m.text()); });
  await __dlg.install(page, { accept: true });
  const projectName = 'rpsocks-' + Date.now();

  const gotoPage = async (pg) => {
    if (!(await page.evaluate(() => document.querySelector('#nav-tabs .nav-tab[data-tab="settings"]')?.classList.contains('active')))) {
      await page.locator('#nav-tabs .nav-tab[data-tab="settings"]').click();
      await page.waitForSelector('.settings-side', { timeout: 8000 });
    }
    await page.locator(`.settings-side [data-settings-page="${pg}"]`).first().click();
    await page.waitForTimeout(350);
  };
  const saveSettings = async () => {
    await page.locator('#btn-save-settings').click();
    await page.waitForFunction(() => /Saved|saved/.test(document.querySelector('#settings-save-status')?.textContent || ''), null, { timeout: 8000 });
    await page.waitForTimeout(250);
  };
  const sendRepeater = async (host, port, rawPath, hostHeader) => {
    await page.locator('#nav-tabs .nav-tab[data-tab="repeater"]').click();
    await page.waitForSelector('#rp-send', { timeout: 8000 });
    await page.locator('#rp-host').fill(host);
    await page.locator('#rp-port').fill(String(port));
    await page.locator('#rp-grid textarea.msg-textarea').first().fill(`GET ${rawPath} HTTP/1.1\nHost: ${hostHeader || host + ':' + port}\n\n`);
    await page.waitForTimeout(150);
    await page.locator('#rp-send').click();
  };

  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(400);

    // ---- 1. Connections: the Type column exists and defaults to HTTP ----
    await gotoPage('network-connections');
    await page.waitForSelector('#net-proxy-rules', { timeout: 8000 });
    const headers = await page.locator('#net-proxy-rules thead th').evaluateAll((els) => els.map((e) => e.textContent.trim()));
    if (!headers.includes('Type')) throw new Error('upstream proxy table has no Type column: ' + JSON.stringify(headers));
    await page.locator('#net-proxy-add').click();
    await page.waitForTimeout(200);
    const row = page.locator('#net-proxy-rules tbody tr').last();
    const proto0 = await row.locator('.np-proto').inputValue();
    const opts = await row.locator('.np-proto option').evaluateAll((els) => els.map((e) => e.value));
    if (proto0 !== 'http' || JSON.stringify(opts) !== JSON.stringify(['http', 'socks5'])) throw new Error('Type select wrong: ' + proto0 + ' ' + JSON.stringify(opts));
    step('typeColumn', { headers, defaultProtocol: proto0, options: opts });

    // ---- 2. Save a SOCKS5 rule and prove a Repeater send goes through the proxy ----
    await row.locator('.np-dest').fill('*');
    await row.locator('.np-proto').selectOption('socks5');
    await row.locator('.np-host').fill('127.0.0.1');
    await row.locator('.np-port').fill(String(socks.port));
    await row.locator('.np-desc').fill('smoke socks5');
    await saveSettings();
    await gotoPage('general');
    await gotoPage('network-connections');
    const persisted = await page.locator('#net-proxy-rules tbody tr').last().locator('.np-proto').inputValue();
    if (persisted !== 'socks5') throw new Error('SOCKS5 protocol did not persist: ' + persisted);
    await sendRepeater('127.0.0.1', oport, '/via-socks', '127.0.0.1:' + oport);
    await page.waitForFunction(() => /"ok":\s*true/.test(document.body.innerText), null, { timeout: 12000 });
    if (!socks.targets.includes('127.0.0.1:' + oport)) throw new Error('the SOCKS5 proxy never saw the CONNECT: ' + JSON.stringify(socks.targets));
    if (!originHosts.length) throw new Error('origin got no request through the proxy');
    step('socks5CarriesSend', { persisted, proxyTargets: socks.targets.slice(0, 3), originRequests: originHosts.length });
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79-p11-socks5-connections.png') });

    // ---- 3. Disabling the rule returns the next send to a direct connection ----
    await gotoPage('network-connections');
    const before = socks.targets.length;
    await page.locator('#net-proxy-rules tbody tr').last().locator('.np-enabled').uncheck();
    await saveSettings();
    await sendRepeater('127.0.0.1', oport, '/direct', '127.0.0.1:' + oport);
    await page.waitForFunction((n) => document.body.innerText.includes('"path":"/direct"') || document.body.innerText.includes('/direct'), null, { timeout: 12000 });
    await page.waitForTimeout(400);
    if (socks.targets.length !== before) throw new Error('a disabled SOCKS5 rule still carried traffic: ' + JSON.stringify(socks.targets));
    step('ruleDisabledGoesDirect', { proxyTargets: socks.targets.length, before });

    // ---- 4. DNS: toggle + server list persist ----
    await gotoPage('network-dns');
    await page.waitForSelector('#net-dns-custom', { timeout: 8000 });
    if (await page.locator('#net-dns-custom').isChecked()) throw new Error('custom DNS should start disabled');
    await page.locator('#net-dns-custom').check();
    await page.locator('#net-dns-servers-add').click();
    await page.waitForTimeout(150);
    await page.locator('#net-dns-servers tbody tr').last().locator('.nds-addr').fill('127.0.0.1:' + dns.port);
    await saveSettings();
    await gotoPage('general');
    await gotoPage('network-dns');
    const dnsPersist = { on: await page.locator('#net-dns-custom').isChecked(), servers: await page.locator('#net-dns-servers .nds-addr').evaluateAll((els) => els.map((e) => e.value)) };
    if (!dnsPersist.on || dnsPersist.servers[0] !== '127.0.0.1:' + dns.port) throw new Error('custom DNS settings did not persist: ' + JSON.stringify(dnsPersist));
    step('dnsSettingsPersist', dnsPersist);
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79-p11-dns-settings.png') });

    // ---- 5. With the toggle on, a name only the custom server knows resolves and connects ----
    await sendRepeater('custom-dns.test', oport, '/via-custom-dns', 'custom-dns.test:' + oport);
    await page.waitForFunction(() => /"path":\s*"\/via-custom-dns"/.test(document.body.innerText), null, { timeout: 12000 });
    if (!dns.queries.some((q) => q.startsWith('custom-dns.test/'))) throw new Error('the custom DNS server was never asked: ' + JSON.stringify(dns.queries));
    if (!originHosts.some((h) => h.startsWith('custom-dns.test'))) throw new Error('origin did not see the Host header: ' + JSON.stringify(originHosts));
    step('customDnsResolves', { queries: dns.queries.slice(0, 4), host: 'custom-dns.test' });

    // ---- 6. With the toggle off the same name fails (system resolvers do not know it) ----
    await gotoPage('network-dns');
    await page.locator('#net-dns-custom').uncheck();
    await saveSettings();
    const originBefore = originHosts.length;
    await sendRepeater('custom-dns.test', oport, '/should-not-resolve', 'custom-dns.test:' + oport);
    await page.waitForTimeout(4000);
    if (originHosts.length !== originBefore) throw new Error('the name resolved with custom DNS disabled');
    step('toggleOffFailsToResolve', { originRequests: originHosts.length, originBefore });

    const failed = results.errors.length;
    fs.writeFileSync(path.join(SHOT_DIR, 'upstream-socks-dns-smoke-result.json'), JSON.stringify(results, null, 2));
    console.log('UPSTREAM SOCKS5 + DNS SMOKE ' + (failed ? 'FAILED' : 'PASSED') + ' (' + Object.keys(results.steps).length + ' steps)');
    console.log('RESULT_JSON=' + JSON.stringify({ ok: failed === 0, steps: Object.keys(results.steps), errors: results.errors }));
    await browser.close();
    socks.server.close();
    try { dns.sock.close(); } catch (_) {}
    origin.close();
    process.exit(failed ? 1 : 0);
  } catch (e) {
    console.error('UPSTREAM SOCKS5 + DNS SMOKE FAILED:', e.message);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r79-p11-socks5-failure.png') }); } catch (_) {}
    console.log('RESULT_JSON=' + JSON.stringify({ ok: false, failure: e.message, steps: Object.keys(results.steps), errors: results.errors }));
    await browser.close().catch(() => {});
    socks.server.close();
    try { dns.sock.close(); } catch (_) {}
    origin.close();
    process.exit(1);
  }
})();
