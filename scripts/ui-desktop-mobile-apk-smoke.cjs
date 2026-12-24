// R79 P44 smoke - Settings -> Tools -> Mobile / APK: the device-usable listener address, the CA
// certificate for a device install (fingerprint + Android store file name) and the command blocks.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __autosave = require('./lib/settings-autosave.cjs');
const __dlg = require('./lib/app-dialog.cjs');
const fs = require('fs');
const crypto = require('crypto');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('OK ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(300); }
async function openMobile(page) {
  await nav(page, 'settings');
  await page.waitForSelector('.settings-side [data-settings-page="proxy-mobile"]', { timeout: 8000 });
  await page.locator('.settings-side [data-settings-page="proxy-mobile"]').click();
  await page.waitForSelector('#set-mobile-lan', { timeout: 6000 });
  await page.waitForFunction(() => /Listening on /.test(document.querySelector('#mobile-listener-line')?.textContent || ''), null, { timeout: 8000 });
  await page.waitForTimeout(300);
}
async function openCA(page) {
  await nav(page, 'settings');
  await page.waitForSelector('.settings-side [data-settings-page="ca"]', { timeout: 8000 });
  await page.locator('.settings-side [data-settings-page="ca"]').click();
  await page.waitForFunction(() => /BEGIN CERTIFICATE/.test(document.querySelector('#ca-pem')?.value || ''), null, { timeout: 8000 });
}
async function save(page) { await __autosave.saved(page); await page.waitForTimeout(400); }
function pemToDerSha256(pem) {
  const b64 = pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  return crypto.createHash('sha256').update(Buffer.from(b64, 'base64')).digest('hex');
}

(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  const page = await context.newPage();
  await __dlg.install(page);
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'r79p44m-' + Date.now();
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
    const proxyPort = proxyAddr.split(':')[1];

    // 1. the page exists in the settings nav and reports the live listener
    await openMobile(page);
    const sideText = await page.locator('.settings-side').innerText();
    if (!/Mobile \/ APK/.test(sideText)) throw new Error('Mobile / APK nav entry missing');
    const line = (await page.locator('#mobile-listener-line').innerText()).trim();
    if (!line.includes(proxyAddr)) throw new Error('listener line does not show the live address ' + proxyAddr + ': ' + line);
    if (!/loopback only/.test(line)) throw new Error('a 127.0.0.1 listener should be reported as loopback-only: ' + line);
    const addrsBox = await page.locator('#mobile-addrs').innerText();
    if (!/loopback-only/.test(addrsBox)) throw new Error('the loopback warning is missing: ' + addrsBox);
    const emu = (await page.locator('#mobile-emulator-addr').innerText()).trim();
    if (emu !== `10.0.2.2:${proxyPort}`) throw new Error('emulator alias wrong: ' + emu);
    step('pageAndListener', { listenerLine: line, emulatorAlias: emu, loopbackWarning: true });

    // 2. the CA values on the page are the project CA (fingerprint recomputed from the PEM)
    await openCA(page);
    const pem = await page.locator('#ca-pem').inputValue();
    const fp = pemToDerSha256(pem);
    await openMobile(page);
    const shownFp = (await page.locator('#mobile-ca-fingerprint').innerText()).trim();
    if (shownFp !== fp) throw new Error('CA fingerprint does not match the certificate PEM: ' + shownFp + ' vs ' + fp);
    const caPath = (await page.locator('#mobile-ca-path').innerText()).trim();
    if (!/dkproxy-ca\.pem$/.test(caPath)) throw new Error('CA path wrong: ' + caPath);
    const devFile = (await page.locator('#mobile-ca-devicefile').innerText()).trim();
    if (!/^[0-9a-f]{8}\.0$/.test(devFile)) throw new Error('Android system-store file name wrong: ' + devFile);
    step('caValues', { fingerprint: fp.slice(0, 16) + '…', caPath, androidFile: devFile });

    // 3. write the .crt for the device: the button returns a real path and the file is the same certificate
    await page.locator('#btn-mobile-ca').click();
    await page.waitForFunction(() => /written: /.test(document.querySelector('#mobile-ca-written')?.textContent || ''), null, { timeout: 8000 });
    const written = (await page.locator('#mobile-ca-written').innerText()).trim().replace(/^written:\s*/, '');
    if (!/dkproxy-ca\.crt$/.test(written)) throw new Error('written cert path wrong: ' + written);
    if (!fs.existsSync(written)) throw new Error('written cert file does not exist: ' + written);
    const crt = fs.readFileSync(written, 'utf8');
    if (pemToDerSha256(crt) !== fp) throw new Error('the written .crt is not the project CA');
    step('deviceCertWritten', { path: written, sameCertificate: true });

    // 4. the command block is built from the live values, not placeholders
    const cmdsText = await page.locator('#mobile-commands').innerText();
    const cmdCount = await page.locator('#mobile-commands .mobile-cmd').count();
    if (cmdCount < 8) throw new Error('expected the full device setup command set, got ' + cmdCount);
    for (const needle of ['adb shell settings put global http_proxy :0', `10.0.2.2:${proxyPort}`, 'dkproxy-ca.crt', devFile, 'Support invisible proxying', 'iptables', 'frida']) {
      if (!cmdsText.includes(needle)) throw new Error('command block is missing: ' + needle);
    }
    if (!cmdsText.includes(proxyAddr) && !cmdsText.includes(`tcp:${proxyPort}`)) throw new Error('command block does not mention the live listener ' + proxyAddr);
    if (await page.locator('#mobile-commands .mobile-copy').count() !== cmdCount) throw new Error('every command should have a copy button');
    step('commands', { count: cmdCount, hasClearProxy: true, hasEmulatorAlias: true, hasAndroidFile: devFile, hasIptables: true, hasFrida: true });

    // 5. "Listen on all interfaces (0.0.0.0)" really moves the listener
    await page.locator('#set-mobile-lan').check();
    await save(page);
    await page.waitForFunction(() => /0\.0\.0\.0:/.test(document.querySelector('#mobile-listener-line')?.textContent || ''), null, { timeout: 10000 });
    const lanLine = (await page.locator('#mobile-listener-line').innerText()).trim();
    if (/loopback only/.test(lanLine)) throw new Error('0.0.0.0 listener still reported as loopback-only: ' + lanLine);
    if (!/reachable from devices/.test(lanLine)) throw new Error('all-interfaces listener should be reported reachable: ' + lanLine);
    const lanAddrs = await page.locator('#mobile-addrs .mobile-proxy-addr').allInnerTexts();
    step('listenOnAllInterfaces', { line: lanLine, lanAddrs: lanAddrs.slice(0, 3) });

    // 6. back to loopback: the other smokes and the desktop use assume 127.0.0.1
    await page.locator('#set-mobile-lan').uncheck();
    await save(page);
    await page.waitForFunction(() => /127\.0\.0\.1:/.test(document.querySelector('#mobile-listener-line')?.textContent || ''), null, { timeout: 10000 });
    const backLine = (await page.locator('#mobile-listener-line').innerText()).trim();
    if (!/loopback only/.test(backLine)) throw new Error('listener did not return to loopback: ' + backLine);
    step('backToLoopback', { line: backLine });

    // 7. the request-handling summary mirrors the live listener options
    const handling = (await page.locator('#mobile-handling').innerText()).trim();
    if (!/no redirect/.test(handling)) throw new Error('handling summary wrong: ' + handling);
    step('handlingSummary', { text: handling });

    results.ok = results.errors.length === 0;
  } catch (e) {
    results.ok = false; results.error = String(e && e.stack || e); console.error('MOBILE APK SMOKE FAILED: ' + e);
  } finally {
    try { await page.screenshot({ path: SHOT_DIR + '/r79p44-mobile-apk.png', fullPage: false }); } catch (_) {}
    await browser.close();
    console.log('RESULT_JSON ' + JSON.stringify(results));
    process.exit(results.ok ? 0 : 1);
  }
})();
