// R79 P80 smoke — ONE certificate authority for the whole dkproxy install, with Regenerate.
//
// Before this, every project generated its own CA under <project>/ca/, so a browser profile or an
// Android device that trusted project A's certificate rejected project B's — the certificate had to
// be imported again per project. Now the CA lives once per install, next to settings.json /
// agents.db: <config dir>/dkproxy/ca/dkproxy-ca.pem.
//
// What is measured here:
//   1. Settings → Certificate authority shows the shared certificate: the path is under the dkproxy
//      config folder (not the project folder), SHA-256 matches the PEM shown, validity is printed.
//   2. Opening a NEW project from the project menu shows the very same path + fingerprint, and the
//      project folder gets no ca/ of its own.
//   3. "Regenerate CA certificate…" asks with the in-app dialog, then produces a new certificate:
//      fingerprint + PEM change, the file on disk changes with it, and the mobile/APK page (the
//      Android device's view) shows the new fingerprint.
//   4. Switching back to the first project still shows the regenerated CA — the rotation is global,
//      not per project.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __dlg = require('./lib/app-dialog.cjs');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
function appDataDir() {
  const base = process.env.APPDATA || (process.env.HOME ? path.join(process.env.HOME, 'Library', 'Application Support') : '');
  if (!base) throw new Error('APPDATA/HOME is not set — the smoke needs it to find the config directory');
  return base;
}
function pemToDerSha256(pem) {
  const b64 = String(pem).replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  return crypto.createHash('sha256').update(Buffer.from(b64, 'base64')).digest('hex');
}
async function openCA(page) {
  await page.locator('#nav-tabs .nav-tab[data-tab="settings"]').click();
  await page.waitForSelector('.settings-side [data-settings-page="ca"]', { timeout: 10000 });
  await page.locator('.settings-side [data-settings-page="ca"]').click();
  await page.waitForSelector('#ca-pem', { timeout: 8000 });
  await page.waitForFunction(() => /BEGIN CERTIFICATE/.test(document.querySelector('#ca-pem')?.value || ''), null, { timeout: 10000 });
  await page.waitForFunction(() => ((document.querySelector('#ca-fingerprint')?.textContent || '').trim().length >= 32), null, { timeout: 8000 });
  await page.waitForTimeout(250);
  return {
    path: ((await page.locator('#ca-path').innerText()) || '').trim(),
    fp: ((await page.locator('#ca-fingerprint').innerText()) || '').trim(),
    validity: ((await page.locator('#ca-validity').innerText()) || '').trim(),
    pem: await page.locator('#ca-pem').inputValue(),
  };
}
async function newProject(page, name) {
  await page.locator('#project-btn').click();
  await page.waitForSelector('#new-project-name', { timeout: 6000 });
  await page.locator('#new-project-name').fill(name);
  await page.locator('#btn-new-project').click();
  await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, name, { timeout: 15000 });
  await page.waitForTimeout(700);
}
async function reopen(page, name) {
  await page.locator('#project-btn').click();
  await page.waitForSelector('.project-item', { timeout: 6000 });
  await page.locator('.project-item').filter({ hasText: name }).first().click();
  await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, name, { timeout: 15000 });
  await page.waitForTimeout(700);
}

(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  await __dlg.install(page, null); // this smoke answers the cards itself (text assertions)
  page.on('pageerror', (e) => results.errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') results.errors.push('console: ' + m.text()); });
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 15000 });
    await page.waitForTimeout(700);
    const first = ((await page.locator('#project-name').innerText()) || '').trim();
    const cfgDir = appDataDir();

    // ---- 1. the shared CA on the settings page ----
    const ca1 = await openCA(page);
    const wantPath = path.join(cfgDir, 'dkproxy', 'ca', 'dkproxy-ca.pem');
    if (path.resolve(ca1.path) !== path.resolve(wantPath)) throw new Error('CA path is not the install CA: ' + ca1.path + ' (want ' + wantPath + ')');
    if (ca1.fp !== pemToDerSha256(ca1.pem)) throw new Error('shown SHA-256 does not match the shown PEM: ' + ca1.fp);
    if (!/\d{4}-\d\d-\d\d\s*→\s*\d{4}-\d\d-\d\d/.test(ca1.validity)) throw new Error('validity not shown: ' + ca1.validity);
    if (!fs.existsSync(ca1.path)) throw new Error('CA file missing at ' + ca1.path);
    step('sharedCert', { project: first, path: ca1.path, fingerprint: ca1.fp, validity: ca1.validity });

    // ---- 2. a NEW project gets the same certificate, and no ca/ folder of its own ----
    const second = 'caglob-' + Date.now();
    await newProject(page, second);
    const ca2 = await openCA(page);
    if (ca2.path !== ca1.path || ca2.fp !== ca1.fp) throw new Error('new project shows a different CA: ' + ca2.path + ' ' + ca2.fp);
    const projCa = path.join(cfgDir, 'dkproxy', 'projects', second, 'ca');
    if (fs.existsSync(projCa)) throw new Error('the new project still got its own ca/ folder: ' + projCa);
    step('sameCertInNewProject', { project: second, path: ca2.path, fingerprint: ca2.fp, projectCaFolder: false });

    // ---- 3. Regenerate: in-app confirm, new certificate everywhere ----
    await page.locator('#btn-regen-ca').click();
    const card = await __dlg.waitOpen(page);
    const dlgMsg = String((card && card.message) || '').replace(/\s+/g, ' ').trim();
    if (!/import/i.test(dlgMsg)) throw new Error('regenerate confirm does not warn about re-importing: ' + dlgMsg);
    if (!/Regenerate/i.test(String((card && card.ok) || ''))) throw new Error('confirm button is not Regenerate: ' + JSON.stringify(card && card.ok));
    await page.locator('#app-dialog-ok').click();
    await __dlg.waitClosed(page);
    await page.waitForFunction((old) => ((document.querySelector('#ca-fingerprint')?.textContent || '').trim() || old) !== old, ca1.fp, { timeout: 15000 });
    await page.waitForTimeout(400);
    const ca3 = await openCA(page);
    if (ca3.fp === ca1.fp) throw new Error('fingerprint did not change after regenerate');
    if (ca3.fp !== pemToDerSha256(ca3.pem)) throw new Error('shown SHA-256 does not match the regenerated PEM');
    const onDisk = fs.readFileSync(ca3.path, 'utf8');
    if (pemToDerSha256(onDisk) !== ca3.fp) throw new Error('file on disk is not the regenerated certificate');
    step('regenerated', { oldFingerprint: ca1.fp, newFingerprint: ca3.fp, fileOnDiskMatches: true, dialog: dlgMsg.slice(0, 90) });

    // the Android view of the CA follows the new certificate
    await page.locator('.settings-side [data-settings-page="proxy-mobile"]').click();
    await page.waitForSelector('#mobile-ca-fingerprint', { timeout: 8000 });
    await page.waitForFunction(() => ((document.querySelector('#mobile-ca-fingerprint')?.textContent || '').trim().length >= 32), null, { timeout: 10000 });
    const mobileFp = ((await page.locator('#mobile-ca-fingerprint').innerText()) || '').trim();
    const mobilePath = ((await page.locator('#mobile-ca-path').innerText()) || '').trim();
    if (mobileFp !== ca3.fp) throw new Error('mobile page shows another CA: ' + mobileFp + ' vs ' + ca3.fp);
    if (path.resolve(mobilePath) !== path.resolve(ca3.path)) throw new Error('mobile page CA path is not the shared CA: ' + mobilePath);
    step('mobileDeviceSeesNewCA', { fingerprint: mobileFp, path: mobilePath });

    // ---- 4. back in the first project the regenerated CA is in force too ----
    await reopen(page, first);
    const ca4 = await openCA(page);
    if (ca4.fp !== ca3.fp) throw new Error('first project did not switch to the regenerated CA: ' + ca4.fp);
    step('regenerationIsGlobal', { project: first, fingerprint: ca4.fp });

    await page.screenshot({ path: path.join(SHOT_DIR, 'p80-ca-global.png') });
    results.ok = results.errors.length === 0;
    if (!results.ok) throw new Error('console/page errors: ' + results.errors.join('; '));
    console.log('RESULT_JSON=' + JSON.stringify(results));
    await browser.close();
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.log('RESULT_JSON=' + JSON.stringify(results));
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'p80-ca-fail.png') }); } catch (_) {}
    await browser.close();
    process.exit(1);
  }
})();
