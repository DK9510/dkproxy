// R72 smoke (new feature only) - Settings -> Project -> Automatic backup: Backup now, list, interval save, delete.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __autosave = require('./lib/settings-autosave.cjs');
const __dlg = require('./lib/app-dialog.cjs'); // R79 P10 in-app dialogs
const fs = require('fs');
const http = require('http');
const { DatabaseSync } = require('node:sqlite');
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
async function save(page) { await __autosave.saved(page); await page.waitForTimeout(400); }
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
    // R79 P43 - Burp's four Automatic backup options and their default states
    const defOn = await page.locator('#set-auto-backup-on').isChecked();
    const defScope = await page.locator('#set-auto-backup-inscope').isChecked();
    const defProg = await page.locator('#set-auto-backup-progress').isChecked();
    const defDel = await page.locator('#set-auto-backup-delete').isChecked();
    if (defOn) throw new Error('automatically back up should default to off (interval 0)');
    if (defScope) throw new Error('Include in-scope items only should default to unchecked');
    if (defProg) throw new Error('Show progress dialog should default to unchecked');
    if (!defDel) throw new Error('Delete backup file on clean shutdown should default to checked');
    step('pageAndDefaults', { interval: 0, emptyState: true, navHasAutomaticBackup: true, autoOn: defOn, inScopeOnly: defScope, showProgress: defProg, deleteOnCleanShutdown: defDel });

    const proxyAddr = (await page.locator('#proxy-addr-text').innerText()).trim();
    if (!/^127\.0\.0\.1:\d+$/.test(proxyAddr)) throw new Error('proxy address not available for the in-scope seeding step: ' + proxyAddr);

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

    // 5. R79 P43 - checkbox <-> minutes, and the Type column (manual vs automatic)
    await page.locator('#set-auto-backup-on').uncheck();
    await page.waitForFunction(() => document.querySelector('#set-auto-backup-min')?.value === '0', null, { timeout: 4000 });
    await save(page);
    await page.locator('#set-auto-backup-on').check();
    await page.waitForFunction(() => document.querySelector('#set-auto-backup-min')?.value === '30', null, { timeout: 4000 });
    await save(page);
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    await page.waitForTimeout(900);
    await openBackup(page);
    if ((await page.locator('#set-auto-backup-min').inputValue()) !== '30' || !(await page.locator('#set-auto-backup-on').isChecked())) throw new Error('ticking Automatically back up should store 30 minutes and stay ticked after reload');
    if (/Automatic/.test(await page.locator('#backup-list').innerText())) throw new Error('no automatic backup exists yet: type column should say Manual');
    if (!/Manual/.test(await page.locator('#backup-list').innerText())) throw new Error('manual snapshot row should read Type = Manual');
    step('autoCheckboxAndTypeColumn', { on: true, minutes: 30, listedType: 'Manual' });
    await page.locator('#set-auto-backup-on').uncheck();
    await save(page);

    // 6. R79 P43 - Include in-scope items only, end to end: exclude *bk-out*, seed two flows
    // through the proxy, back up, and count the flows inside the snapshot file itself.
    const origin = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('backup-origin ' + req.url); });
    await new Promise((r) => origin.listen(0, '127.0.0.1', r));
    const OPORT = origin.address().port;
    const viaProxy = (path) => new Promise((res, rej) => {
      const addr = proxyAddr.split(':');
      const rq = http.request({ host: addr[0], port: Number(addr[1]), path: 'http://127.0.0.1:' + OPORT + path, method: 'GET', headers: { Host: '127.0.0.1:' + OPORT }, timeout: 8000 }, (rs) => { rs.resume(); rs.on('end', () => res(rs.statusCode)); });
      rq.on('error', rej); rq.setTimeout(8000, () => rq.destroy(new Error('proxy timeout'))); rq.end();
    });
    await nav(page, 'settings');
    await page.waitForSelector('.settings-side [data-settings-page="project-scope"]', { timeout: 8000 });
    await page.locator('.settings-side [data-settings-page="project-scope"]').click();
    await page.waitForSelector('#set-scope-exclude', { timeout: 6000 });
    await page.locator('#set-scope-exclude').fill('*bk-out*');
    await save(page);
    if ((await viaProxy('/bk-in')) !== 200 || (await viaProxy('/bk-out')) !== 200) throw new Error('seeding flows through the proxy failed');
    await page.waitForTimeout(600);
    await openBackup(page);
    await page.locator('#set-auto-backup-inscope').check();
    await save(page);
    await page.locator('#backup-now').click();
    await page.waitForFunction(() => /Backup created: dkproxy-backup-/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 8000 });
    await page.waitForTimeout(500);
    const scopeName = (await page.locator('#backup-list .mono').first().innerText()).trim();
    const scopeFile = findFile(path.join(process.env.APPDATA || 'D:/dkproxy/analysis/tmp/r72-appdata1', 'dkproxy'), scopeName);
    if (!scopeFile) throw new Error('in-scope backup file not found: ' + scopeName);
    const sdb = new DatabaseSync(scopeFile, { readOnly: true });
    const kept = sdb.prepare('SELECT url FROM flows ORDER BY id').all().map((r) => String(r.url));
    sdb.close();
    if (kept.length !== 1 || !/bk-in/.test(kept[0])) throw new Error('Include in-scope items only: snapshot should keep only the in-scope flow, got ' + JSON.stringify(kept));
    step('inScopeOnlySnapshot', { keptFlows: kept.length, url: kept[0].replace(/127\.0\.0\.1:\d+/, '127.0.0.1:PORT'), snapshot: scopeName });
    origin.close();

    // 7. R79 P43 - Show progress dialog during backups: the modal appears with the result line
    await page.locator('#set-auto-backup-progress').check();
    await save(page);
    await page.locator('#backup-now').click();
    await page.waitForSelector('#backup-progress-overlay:not([hidden])', { timeout: 8000 });
    await page.waitForFunction(() => /Backup (saved|failed)|Backing up/.test(document.querySelector('#backup-progress-text')?.textContent || ''), null, { timeout: 6000 });
    const progText = (await page.locator('#backup-progress-text').innerText()).trim();
    await page.waitForFunction(() => document.querySelector('#backup-progress-overlay')?.hidden === true, null, { timeout: 8000 });
    step('progressDialog', { text: progText.slice(0, 90), appeared: true, closedAgain: true });

    // 8. R79 P43 - the options persist across a reload (in-scope on, progress on, delete off)
    await page.locator('#set-auto-backup-delete').uncheck();
    await save(page);
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    await page.waitForTimeout(900);
    await openBackup(page);
    if (!(await page.locator('#set-auto-backup-inscope').isChecked())) throw new Error('Include in-scope items only not persisted');
    if (!(await page.locator('#set-auto-backup-progress').isChecked())) throw new Error('Show progress dialog during backups not persisted');
    if (await page.locator('#set-auto-backup-delete').isChecked()) throw new Error('Delete backup file on clean shutdown should stay off after unticking + reload');
    if ((await page.locator('#set-auto-backup-min').inputValue()) !== '0') throw new Error('automatic backups should still be off (interval 0)');
    step('optionsPersisted', { inScopeOnly: true, showProgress: true, deleteOnCleanShutdown: false, minutes: 0 });
    await page.locator('#set-auto-backup-delete').check();
    await save(page);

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
