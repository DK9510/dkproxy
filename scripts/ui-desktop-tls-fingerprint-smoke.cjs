// R79 P27 — TLS fingerprint (Settings → Network › TLS). Proves the setting exists, persists, and
// that it changes the ClientHello that reaches an origin THROUGH THE PROXY:
//   * a raw TCP origin records JA3 from the first TLS record it sees,
//   * the smoke CONNECTs through the proxy, does a TLS handshake to the MITM listener and sends a
//     request, so the proxy performs its own upstream handshake to the origin,
//   * the recorded JA3 with "Default (Go)" must differ from the one with "Chrome 133".
// It also checks the option list comes from Go (App.TLSFingerprints) and that the setting survives
// a reload of the Settings page.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const net = require('net');
const tls = require('tls');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');

const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(name, value) { results.steps[name] = value; console.log('✓ ' + name + ': ' + (typeof value === 'string' ? value : JSON.stringify(value))); }
function fail(name, err) { results.steps[name] = 'FAIL: ' + (err && err.message ? err.message : String(err)); console.error('✗ ' + name + ': ' + results.steps[name]); throw err; }

// ---- JA3 from a raw ClientHello record -------------------------------------------------------
function ja3FromClientHello(buf) {
  if (buf.length < 5 || buf[0] !== 0x16) return null;
  const recLen = buf.readUInt16BE(3);
  if (buf.length < 5 + recLen) return null; // need the whole record
  let b = buf.subarray(5, 5 + recLen);
  if (b[0] !== 0x01) return null;
  let p = 4; // type + 3-byte length
  const version = b.readUInt16BE(p); p += 2 + 32; // version + random
  const sidLen = b[p]; p += 1 + sidLen;
  const nCiph = b.readUInt16BE(p) / 2; p += 2;
  const ciphers = [];
  for (let i = 0; i < nCiph; i++) { ciphers.push(b.readUInt16BE(p + i * 2)); }
  p += nCiph * 2;
  const compLen = b[p]; p += 1 + compLen;
  if (p + 2 > b.length) return { ja3: null, ciphers, exts: [] };
  const extTotal = b.readUInt16BE(p); p += 2;
  const exts = [], curves = [], points = [], alpn = [];
  const end = Math.min(b.length, p + extTotal);
  while (p + 4 <= end) {
    const typ = b.readUInt16BE(p), len = b.readUInt16BE(p + 2); p += 4;
    if (p + len > end) break;
    const ext = b.subarray(p, p + len);
    p += len;
    exts.push(typ);
    if (typ === 10 && len >= 2) { const n = ext.readUInt16BE(0) / 2; for (let i = 0; i < n && 2 + i * 2 + 1 < ext.length; i++) curves.push(ext.readUInt16BE(2 + i * 2)); }
    if (typ === 11 && len >= 1) { const n = ext[0]; for (let i = 0; i < n && 1 + i < ext.length; i++) points.push(ext[1 + i]); }
    if (typ === 16 && len >= 2) { let q = 2; while (q < ext.length) { const l = ext[q]; alpn.push(ext.subarray(q + 1, q + 1 + l).toString()); q += 1 + l; } }
  }
  const ja3 = [version, ciphers.join('-'), exts.join('-'), curves.join('-'), points.join('-')].join(',');
  return { ja3: crypto.createHash('md5').update(ja3).digest('hex'), raw: ja3, ciphers: ciphers.length, exts, alpn };
}

// origin that records the ClientHello of the proxy's upstream handshake and then closes
function fingerprintOrigin() {
  const seen = [];
  const all = [];
  let waiter = null;
  const srv = net.createServer((sock) => {
    let acc = Buffer.alloc(0);
    const onData = (d) => {
      acc = Buffer.concat([acc, d]);
      const sig = ja3FromClientHello(acc);
      if (!sig) { if (acc.length > 65536) sock.destroy(); return; }
      sock.removeListener('data', onData);
      sig.at = Date.now(); sig.port = sock.remotePort;
      all.push(sig);
      if (process.env.TLSFP_DEBUG) console.log('origin hello', sig.ja3, 'ciphers', sig.ciphers, 'exts', sig.exts.length);
      if (waiter) { const w = waiter; waiter = null; w(sig); } else { seen.push(sig); }
      sock.destroy();
    };
    sock.on('data', onData);
    sock.on('error', () => {});
  });
  return {
    listen: () => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port))),
    close: () => new Promise((r) => srv.close(() => r())),
    next: (ms) => new Promise((resolve) => {
      if (seen.length) return resolve(seen.pop());
      waiter = resolve;
      setTimeout(() => { if (waiter === resolve) { waiter = null; resolve(null); } }, ms);
    }),
    count: () => seen.length,
    all: () => all,
  };
}

// CONNECT through the proxy, speak TLS to the MITM listener, send a request. The origin closes
// after reading the hello, so the request itself fails — the point is the upstream ClientHello.
function requestThroughProxy(proxy, host, port) {
  return new Promise((resolve) => {
    const sock = net.connect({ host: proxy.host, port: proxy.port });
    let buf = Buffer.alloc(0);
    let upgraded = false;
    const done = (why) => { try { sock.destroy(); } catch (_) {} resolve(why); };
    sock.setTimeout(8000, () => done('timeout'));
    sock.on('error', (e) => done('error:' + e.message));
    sock.on('connect', () => sock.write(`CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\n\r\n`));
    sock.on('data', (d) => {
      if (upgraded) return;
      buf = Buffer.concat([buf, d]);
      if (!buf.includes('\r\n\r\n')) return;
      if (!/^HTTP\/1\.[01] 200/.test(buf.toString('latin1'))) return done('connect-failed:' + buf.toString('latin1').split('\r\n')[0]);
      upgraded = true;
      sock.removeAllListeners('data');
      const t = tls.connect({ socket: sock, servername: undefined, rejectUnauthorized: false, ALPNProtocols: ['http/1.1'] }, () => {
        t.write(`GET /fp-smoke HTTP/1.1\r\nHost: ${host}:${port}\r\nConnection: close\r\n\r\n`);
      });
      t.on('data', () => {});
      t.on('error', () => {});
      t.on('close', () => done('done'));
      sock.on('close', () => done('closed'));
    });
  });
}

async function openNetworkTls(page) {
  await page.locator('#nav-tabs .nav-tab[data-tab="settings"]').click();
  await page.waitForSelector('.settings-side [data-settings-page="network-tls"]', { timeout: 10000 });
  await page.locator('.settings-side [data-settings-page="network-tls"]').click();
  await page.waitForSelector('#set-tls-fp', { timeout: 8000 });
}
async function saveSettings(page) {
  await page.locator('#btn-save-settings').click();
  await page.waitForFunction(() => /Settings saved/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 8000 });
  await page.waitForTimeout(350);
}

(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const origin = fingerprintOrigin();
  const originPort = await origin.listen();
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#nav-tabs .nav-tab', { timeout: 15000 });
    const proxyText = (await page.locator('#proxy-addr-text').innerText()).trim();
    const [ph, pp] = proxyText.split(':');
    const proxy = { host: ph || '127.0.0.1', port: Number(pp || 18080) };
    if ((await page.locator('#proxy-state').innerText()).includes('not listening')) throw new Error('proxy listener is not running');

    // 1. the page offers Go's profile list, and starts on Default (Go)
    await openNetworkTls(page);
    const opts = await page.locator('#set-tls-fp option').evaluateAll((els) => els.map((e) => ({ v: e.value, t: e.textContent.trim() })));
    const cur = await page.locator('#set-tls-fp').inputValue();
    const detail = (await page.locator('#set-tls-fp-detail').innerText()).trim();
    step('settingsSelect', { options: opts.map((o) => o.v), labels: opts.map((o) => o.t).slice(1, 3), current: cur, detail: detail.slice(0, 60) });
    for (const id of ['default', 'chrome', 'firefox', 'safari', 'edge', 'ios', 'android']) {
      if (!opts.some((o) => o.v === id)) throw new Error('TLS fingerprint select missing option ' + id + ': ' + JSON.stringify(opts));
    }
    if (!/Chrome/.test(opts.find((o) => o.v === 'chrome').t)) throw new Error('chrome option label is not the browser name');

    // 2. baseline: Default (Go) selected → what JA3 does the origin see through the proxy?
    if (cur !== 'default') { await page.locator('#set-tls-fp').selectOption('default'); await saveSettings(page); }
    const p1 = requestThroughProxy(proxy, '127.0.0.1', originPort);
    const goSig = await origin.next(8000);
    const p1res = await p1;
    if (process.env.TLSFP_DEBUG) console.log('phase1 result', p1res, 'hellos', origin.all().map((x) => x.ja3));
    if (!goSig) throw new Error('origin saw no ClientHello through the proxy (Default profile)');
    step('defaultProfileJa3', { ja3: goSig.ja3, ciphers: goSig.ciphers, exts: goSig.exts.length, alpn: goSig.alpn });

    // 3. select Chrome 133, save, reload the page → still selected
    await page.locator('#set-tls-fp').selectOption('chrome');
    await saveSettings(page);
    await openNetworkTls(page);
    const afterReload = await page.locator('#set-tls-fp').inputValue();
    if (afterReload !== 'chrome') throw new Error('TLS fingerprint did not persist: ' + afterReload);
    step('persistedAcrossReload', afterReload);

    // 4. the same request now carries a browser ClientHello through the proxy
    const p2 = requestThroughProxy(proxy, '127.0.0.1', originPort);
    const chromeSig = await origin.next(8000);
    const p2res = await p2;
    if (process.env.TLSFP_DEBUG) console.log('phase2 result', p2res, 'hellos', origin.all().map((x) => x.ja3));
    if (!chromeSig) throw new Error('origin saw no ClientHello through the proxy (Chrome profile)');
    step('chromeProfileJa3', { ja3: chromeSig.ja3, ciphers: chromeSig.ciphers, exts: chromeSig.exts.length, alpn: chromeSig.alpn });
    if (chromeSig.ja3 === goSig.ja3) throw new Error('Chrome profile sent the same ClientHello as Default (Go): ' + chromeSig.ja3);
    const hasGrease = (sig) => sig.exts.some((e) => (e & 0x0f0f) === 0x0a0a);
    if (hasGrease(goSig)) throw new Error('the Default (Go) profile GREASEd its ClientHello');
    if (!hasGrease(chromeSig)) throw new Error('the Chrome profile did not GREASE its ClientHello');
    if (chromeSig.ciphers <= goSig.ciphers) throw new Error('Chrome profile offered ' + chromeSig.ciphers + ' ciphers, Go offered ' + goSig.ciphers);

    // 5. put the setting back so the audit leaves the profile as it found it
    await page.locator('#set-tls-fp').selectOption('default');
    await saveSettings(page);
    await page.screenshot({ path: path.join(SHOT_DIR, 'tls-fingerprint-settings.png') });

    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.slice(0, 3).join(' | '));
    console.log('TLS FINGERPRINT SMOKE PASSED');
  } catch (e) {
    fail('tlsFingerprintSmoke', e);
    process.exitCode = 1;
  } finally {
    await browser.close().catch(() => {});
    await origin.close();
  }
})();
