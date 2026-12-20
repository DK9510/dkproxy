// R72 smoke (new feature only) - Settings -> Project -> Automatic backup: Backup now, list, interval save, delete.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __dlg = require('./lib/app-dialog.cjs'); // R79 P10 in-app dialogs
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('OK ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(300); }
async function openBackup(page) {
  await nav(page, 'settings');
  await page.waitForSelector('.settings-side [data-settings-page="project-backup"]', { timeout: 8000 });
  await page.locator('.settings-side [data-settings-page="project-backup"]').click();
  await page.waitForSelector('#backup-now', { timeout: 6000 });
  await page.waitForTimeout(500);
}
async function save(page) { await page.locator('#btn-save-settings').click(); await page.waitForFunction(() => /Settings saved/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 7000 }); await page.waitForTimeout(400); }
function findFile(dir, name) {
  if (!fs.existsSync(dir)) return null;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isFile() && e.name === name) return p;
    if (e.isDirectory()) { const f = findFile(p, name); if (f) return f; }
  }
  return null;
}
(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  const page = await context.newPage();
  await __dlg.install(page);
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'r72-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(700);

    // 1. Project group has the Automatic backup page; controls + empty state
    await openBackup(page);
    if (!(await page.locator('#set-auto-backup-min').count()) || !(await page.locator('#backup-now').count())) throw new Error('backup controls missing');
    if ((await page.locator('#set-auto-backup-min').inputValue()) !== '0') throw new Error('interval should default to 0 (off): ' + await page.locator('#set-auto-backup-min').inputValue());
    await page.waitForFunction(() => /No backups yet/.test(document.querySelector('#backup-list')?.innerText || ''), null, { timeout: 6000 });
    const navItems = await page.locator('.settings-side').innerText();
    if (!/Automatic backup/.test(navItems)) throw new Error('Automatic backup nav item missing');
    step('pageAndDefaults', { interval: 0, emptyState: true, navHasAutomaticBackup: true });

    // 2. Backup now -> toast + one row + file on disk
    await page.locator('#backup-now').click();
    await page.waitForFunction(() => /Backup created: dkproxy-backup-/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 8000 });
    await page.waitForFunction(() => document.querySelectorAll('#backup-list tr').length === 1, null, { timeout: 6000 });
    const bname = (await page.locator('#backup-list .mono').first().innerText()).trim();
    if (!/^dkproxy-backup-.*\.db$/.test(bname)) throw new Error('backup file name wrong: ' + bname);
    const rowTxt = (await page.locator('#backup-list tr').first().innerText()).replace(/\s+/g, ' ').trim();
    if (!/KB/.test(rowTxt)) throw new Error('backup row should show size: ' + rowTxt);
    const appdata = process.env.APPDATA || 'D:/dkproxy/analysis/tmp/r72-appdata1';
    const found = findFile(path.join(appdata, 'dkproxy'), bname);
    if (!found) throw new Error('backup file not found on disk under appdata: ' + bname + ' (searched ' + path.join(appdata, 'dkproxy') + ')');
    const fsize = fs.statSync(found).size;
    if (fsize < 1024) throw new Error('backup file suspiciously small: ' + fsize);
    await page.screenshot({ path: path.join(SHOT_DIR, 'r72-automatic-backup.png') });
    step('backupNow', { file: bname, sizeBytes: fsize, onDisk: true, row: rowTxt.slice(0, 80) });

    // 3. Set interval 5, save, reload -> persisted; backup still listed
    await page.locator('#set-auto-backup-min').fill('5');
    await save(page);
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 10000 });
    await page.waitForTimeout(900);
    await openBackup(page);
    const afterReload = await page.locator('#set-auto-backup-min').inputValue();
    if (afterReload !== '5') throw new Error('auto backup interval not persisted after reload: ' + afterReload);
    await page.waitForFunction(() => document.querySelectorAll('#backup-list tr').length === 1 && /dkproxy-backup-/.test(document.querySelector('#backup-list')?.innerText || ''), null, { timeout: 6000 });
    step('intervalPersisted', { interval: 5, backupListedAfterReload: true });

    // 4. Second backup + delete first (confirm) -> one row left
    await page.locator('#backup-now').click();
    await page.waitForFunction(() => document.querySelectorAll('#backup-list tr').length === 2, null, { timeout: 8000 });
    await __dlg.plan(page, { accept: true });
    await page.locator('#backup-list .backup-del').first().click();
    await page.waitForFunction(() => /Backup deleted/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 7000 });
    await page.waitForFunction(() => document.querySelectorAll('#backup-list tr').length === 1, null, { timeout: 6000 });
    step('secondBackupAndDelete', { backupsAfterCreate: 2, backupsAfterDelete: 1 });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R72 SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r72-failure.png') }); } catch (_) {}
  } finally { await context.close(); await browser.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'r72-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
