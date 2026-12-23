// R79 P37 — verify dkproxy's own browser, end to end, against a running app UI.
//
// Not part of the audit suite (the audit glob is scripts/ui-desktop-*.cjs on purpose): this script
// launches a real browser window through the dkproxy proxy, which the 122-smoke audit must not do.
//
// What it proves:
//   1. Proxy > Intercept "Open browser" (#ic-open-browser) succeeds and the toast names the browser
//      dkproxy picked — on a shipped package that is "dkproxy bundled Chromium <ver>".
//   2. A browser process actually exists whose command line carries --proxy-server=http://<proxy>,
//      the dedicated --user-data-dir and --ignore-certificate-errors-spki-list=<dkproxy CA pin>
//      (NOT the blanket --ignore-certificate-errors), i.e. the proxy browser is the bundled one,
//      routed through dkproxy (no system browser, no OS proxy configuration).
//   3. The pin in that command line is the SHA-256 of the current project's dkproxy CA public key
//      (read from <APPDATA>/dkproxy/projects/*/ca/dkproxy-ca.pem), i.e. the browser was handed the
//      CA itself, not a blanket "ignore every certificate error".
//   4. Where the platform allows it (Chrome's per-user CACertificates policy; macOS), that policy
//      is checked too — reported, and required when it is writable (non-Windows).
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
      const ps = "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*--proxy-server*' } | ForEach-Object { $_.CommandLine }";
      return execFileSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8' }).split(/\r?\n/).filter(Boolean);
    }
    return execFileSync('ps', ['-Ao', 'command'], { encoding: 'utf8' }).split(/\r?\n/).filter((l) => l.includes('--proxy-server'));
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
  await page.waitForFunction(() => /Opened|Could not|could not/i.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 20000 });
  await page.waitForTimeout(1500);
  const toast = (await page.locator('#toast').innerText()).trim();
  console.log('toast:', toast);
  const cmds = proxyBrowserCommandLines();
  console.log('proxy-routed browser processes:', cmds.length, '(new:', cmds.length - before + ')');
  cmds.slice(0, 3).forEach((l) => console.log('  ', l.slice(0, 400)));
  console.log('page errors:', errors.length ? errors : 'none');

  const okToast = /Opened .+ through proxy /.test(toast) && /bundled Chromium/i.test(toast);
  const pins = projectCAPins();
  console.log('project CA pins:', pins.length ? pins.join(', ') : '(none found)');
  const pinned = cmds.find((l) => /--proxy-server=http:\/\//.test(l)
    && /--ignore-certificate-errors-spki-list=/.test(l)
    && !/--ignore-certificate-errors(\s|$)/.test(l));
  const usedPin = pinned ? (pinned.match(/--ignore-certificate-errors-spki-list=([A-Za-z0-9+/=]+)/) || [])[1] : '';
  const okProc = !!pinned && pins.includes(usedPin);
  // R79 P40: the CA is pinned for the launch only — nothing is written to an OS trust store or a
  // Chrome policy, so the assertion is the project-CA pin plus the absence of a blanket flag.
  const policy = chromePolicyHasDkproxyCA();
  console.log('browser pinned the project CA:', okProc, 'pin=' + usedPin);
  console.log('policy/trust-store install (must be false):', policy);
  const okCA = okProc && !policy;
  console.log('RESULT toast=' + okToast + ' proc=' + okProc + ' ca=' + okCA + ' policy=' + policy);
  await browser.close();
  process.exit(okToast && okProc && okCA ? 0 : 1);
})().catch((e) => { console.error('FAILED', e); process.exit(1); });
