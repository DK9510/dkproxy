// R79 P37 — verify dkproxy's own browser, end to end, against a running app UI.
//
// Not part of the audit suite (the audit glob is scripts/ui-desktop-*.cjs on purpose): this script
// launches a real browser window through the dkproxy proxy, which the 122-smoke audit must not do.
//
// What it proves:
//   1. Proxy > Intercept "Open browser" (#ic-open-browser) succeeds and the toast names the browser
//      dkproxy picked — on a shipped package that is "dkproxy bundled Chrome <ver>".
//   2. A Chrome process exists whose command line carries --proxy-server=http://<proxy>, the
//      dedicated --user-data-dir and --ignore-certificate-errors-spki-list=<pin> (NOT the blanket
//      --ignore-certificate-errors), i.e. the proxy browser is the bundled one, routed through
//      dkproxy with no system browser and no OS proxy configuration.
//   3. That pin is the SHA-256 of the current project's dkproxy CA public key (read from
//      <APPDATA>/dkproxy/projects/*/ca/dkproxy-ca.pem): the browser trusts exactly dkproxy's CA, and
//      nothing was installed into the OS trust store or a browser policy (the store state is
//      printed for the record).
//
// Usage:
//   UI_BASE=http://127.0.0.1:19290 node scripts/verify-bundled-browser.cjs
//   (start the app first: bin/dkproxy.exe with WAILS_SERVER_PORT=19290, or a dev harness build)
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const { execFileSync } = require('child_process');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';

// proxyBrowserCommandLines lists the command lines of browser processes started with --proxy-server.
function proxyBrowserCommandLines() {
  try {
    if (process.platform === 'win32') {
      const ps = "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*--proxy-server*' -or $_.CommandLine -like '*camoufox*' } | ForEach-Object { $_.CommandLine }";
      return execFileSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8' }).split(/\r?\n/).filter(Boolean);
    }
    return execFileSync('ps', ['-Ao', 'command'], { encoding: 'utf8' }).split(/\r?\n/).filter((l) => l.includes('--proxy-server') || l.includes('camoufox'));
  } catch (e) {
    return ['process scan failed: ' + e.message];
  }
}

// projectCAPins returns the base64 SHA-256 of the SPKI of every dkproxy CA under
// <APPDATA>/dkproxy/projects — what the launched browser's --ignore-certificate-errors-spki-list
// must carry for the current project.
function projectCAPins() {
  const crypto = require('crypto');
  const fs = require('fs');
  const path = require('path');
  const appdata = process.env.APPDATA || '';
  const out = [];
  const projectsDir = path.join(appdata, 'dkproxy', 'projects');
  let names = [];
  try { names = fs.readdirSync(projectsDir); } catch (e) { return out; }
  for (const n of names) {
    const pem = path.join(projectsDir, n, 'ca', 'dkproxy-ca.pem');
    try {
      const cert = new crypto.X509Certificate(fs.readFileSync(pem));
      out.push(crypto.createHash('sha256').update(cert.publicKey.export({ type: 'spki', format: 'der' })).digest('base64'));
    } catch (e) { /* no CA in this project dir */ }
  }
  return out;
}

// chromePolicyHasDkproxyCA reads the per-user Chrome policy value dkproxy writes and checks it is
// the dkproxy CA (base64 DER, so the DER bytes carry the "dkproxy CA" common name).
function chromePolicyHasDkproxyCA() {
  try {
    let b64 = '';
    if (process.platform === 'win32') {
      const out = execFileSync('reg', ['query', 'HKCU\\Software\\Policies\\Google\\Chrome\\CACertificates', '/v', '1'], { encoding: 'utf8' });
      const m = out.match(/REG_SZ\s+([A-Za-z0-9+/=]+)/);
      b64 = m ? m[1] : '';
    } else if (process.platform === 'darwin') {
      const out = execFileSync('defaults', ['read', 'com.google.Chrome', 'CACertificates'], { encoding: 'utf8' });
      const m = out.match(/([A-Za-z0-9+/=]{40,})/);
      b64 = m ? m[1] : '';
    } else {
      return false; // Linux: Chrome reads CA policy only from /etc/opt/chrome/policies (root)
    }
    if (!b64) return false;
    const der = Buffer.from(b64, 'base64');
    return der.includes(Buffer.from('dkproxy CA'));
  } catch (e) {
    return false;
  }
}

// caTrustedInStore checks the user trust store Camoufox reads (security.enterprise_roots.enabled)
// for a "dkproxy CA" certificate.
function caTrustedInStore() {
  try {
    if (process.platform === 'win32') {
      const out = execFileSync('certutil', ['-user', '-store', 'Root'], { encoding: 'utf8', maxBuffer: 8 << 20 });
      return /dkproxy CA/i.test(out);
    }
    if (process.platform === 'darwin') {
      const out = execFileSync('security', ['find-certificate', '-a', '-c', 'dkproxy CA', '-p'], { encoding: 'utf8' });
      return /BEGIN CERTIFICATE/.test(out);
    }
    const fs = require('fs');
    const os = require('os');
    const path = require('path');
    const db = path.join(os.homedir(), '.pki', 'nssdb');
    if (!fs.existsSync(db)) return false;
    const out = execFileSync('certutil', ['-L', '-d', 'sql:' + db], { encoding: 'utf8' });
    return /dkproxy CA/i.test(out);
  } catch (e) {
    return false;
  }
}

(async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const name = 'bundled-browser-' + Date.now();
  await page.goto(BASE + '/', { waitUntil: 'networkidle' });
  await page.waitForSelector('#project-name', { timeout: 15000 });
  await page.locator('#project-btn').click();
  await page.waitForSelector('#new-project-name', { timeout: 5000 });
  await page.locator('#new-project-name').fill(name);
  await page.locator('#btn-new-project').click();
  await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, name, { timeout: 15000 });
  await page.waitForTimeout(800);
  const proxyText = (await page.locator('#proxy-addr-text').innerText()).trim();
  console.log('proxy address:', proxyText);

  await page.locator('#nav-tabs .nav-tab[data-tab="proxy"]').click();
  await page.waitForTimeout(400);
  await page.locator('.subtab[data-sub="intercept"]').click();
  await page.waitForTimeout(500);
  const before = proxyBrowserCommandLines().length;
  await page.locator('#ic-open-browser').click();
  await page.waitForFunction(() => /Opened|Could not|could not/i.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 90000 });
  await page.waitForTimeout(1500);
  const toast = (await page.locator('#toast').innerText()).trim();
  console.log('toast:', toast);
  const cmds = proxyBrowserCommandLines();
  console.log('proxy-routed browser processes:', cmds.length, '(new:', cmds.length - before + ')');
  cmds.slice(0, 3).forEach((l) => console.log('  ', l.slice(0, 400)));
  console.log('page errors:', errors.length ? errors : 'none');

  const okToast = /Opened .+ through proxy /.test(toast) && /bundled Chrome/i.test(toast);
  // R79 P39: the proxy browser is the bundled Chrome, launched through the dkproxy proxy with the
  // dkproxy CA pinned on the command line — no OS/browser trust-store install.
  const launched = cmds.find((l) => /chrome(\.exe)?\s/i.test(l) || /google chrome/i.test(l)) || '';
  const okProc = !!launched && /--proxy-server=http:\/\/127\.0\.0\.1:\d+/.test(launched) && /--user-data-dir=/.test(launched);
  const pinned = (launched.match(/--ignore-certificate-errors-spki-list=([A-Za-z0-9+/=,]+)/) || [])[1] || '';
  const blanket = /--ignore-certificate-errors(?!-spki-list)/.test(launched);
  const pins = projectCAPins();
  const okPin = !!pinned && pins.includes(pinned.split(',')[0]);
  console.log('launched:', launched ? launched.slice(0, 260) : '(none)');
  console.log('spki pin:', pinned || '(none)', '| matches project CA:', okPin, '| blanket ignore flag:', blanket, '| store install:', caTrustedInStore());
  const okCA = okPin && !blanket;
  console.log('RESULT toast=' + okToast + ' proc=' + okProc + ' ca=' + okCA);
  await browser.close();
  process.exit(okToast && okProc && okCA ? 0 : 1);
})().catch((e) => { console.error('FAILED', e); process.exit(1); });
