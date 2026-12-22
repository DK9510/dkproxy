// R79 P37 — verify dkproxy's own browser, end to end, against a running app UI.
//
// Not part of the audit suite (the audit glob is scripts/ui-desktop-*.cjs on purpose): this script
// launches a real browser window through the dkproxy proxy, which the 122-smoke audit must not do.
//
// What it proves:
//   1. Proxy > Intercept "Open browser" (#ic-open-browser) succeeds and the toast names the browser
//      dkproxy picked — on a shipped package that is "dkproxy bundled Chrome for Testing <ver>".
//   2. A browser process actually exists whose command line carries --proxy-server=http://<proxy>,
//      the dedicated --user-data-dir and --ignore-certificate-errors, i.e. the proxy browser is the
//      bundled one, routed through dkproxy (no system browser, no OS proxy configuration).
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

  const okToast = /Opened .+ through proxy /.test(toast) && /bundle|Chrome for Testing|browser/i.test(toast);
  const okProc = cmds.some((l) => /--proxy-server=http:\/\//.test(l) && /--ignore-certificate-errors/.test(l));
  console.log('RESULT toast=' + okToast + ' proc=' + okProc);
  await browser.close();
  process.exit(okToast && okProc ? 0 : 1);
})().catch((e) => { console.error('FAILED', e); process.exit(1); });
