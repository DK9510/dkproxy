// R79 P2 — the native Windows file dialogs in the Chromium-host (server mode) build.
//
// The shipping exe runs Wails in server mode, where the Wails dialog service is a stub ("file
// dialogs not available in server mode"). dkproxy opens the OS dialog itself (dialogs_windows.go),
// so this smoke drives REAL Windows dialogs. That needs a desktop session and a chromiumhost build:
//
//   WAILS_SERVER_PORT=19246 APPDATA=<scratch> bin/dkproxy-dlgtest.exe &
//   DKPROXY_NATIVE_DIALOG_SMOKE=1 UI_BASE=http://127.0.0.1:19246 node scripts/ui-desktop-native-dialog-smoke.cjs
//
// Without DKPROXY_NATIVE_DIALOG_SMOKE=1 it prints SKIP and exits 0, so the audit suite (which runs
// against the headless server harness, where chromiumHost is false) stays green.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

if (process.env.DKPROXY_NATIVE_DIALOG_SMOKE !== '1') {
  console.log('SKIP native-dialog smoke: set DKPROXY_NATIVE_DIALOG_SMOKE=1 and run a chromiumhost build');
  process.exit(0);
}

const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19246';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/analysis/tmp';
const TOOL = path.join(__dirname, 'win-dialog.ps1');
const SCRATCH = process.env.DK_DIALOG_SCRATCH || path.join(require('os').tmpdir(), 'dkproxy-dlg-smoke');
const PICK = path.join(SCRATCH, 'picked-folder');
const BUNDLE = path.join(SCRATCH, 'saved-from-dialog.dk');
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function tool(action, args) {
  return execSync(`powershell -NoProfile -ExecutionPolicy Bypass -File "${TOOL}" -Action ${action} ${args}`, { encoding: 'utf8' }).trim();
}
function windows() { return tool('all', ''); }
async function waitWindow(title, tries = 50) {
  for (let i = 0; i < tries; i++) {
    const hit = windows().split('\n').find((l) => l.includes(title));
    if (hit) return hit;
    await sleep(400);
  }
  return '';
}

(async () => {
  fs.mkdirSync(PICK, { recursive: true });
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  if (fs.existsSync(BUNDLE)) fs.unlinkSync(BUNDLE);
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  page.on('pageerror', (e) => results.errors.push('pageerror: ' + e.message));
  try {
    // ---- 1. Browse for the new project folder: the OS folder picker opens and returns a path --
    await page.goto(BASE + '/?startup=1', { waitUntil: 'networkidle' });
    await page.waitForSelector('#startup-overlay', { timeout: 15000 });
    await page.check('#startup-kind-disk');
    const before = await page.inputValue('#startup-location');
    await page.click('#startup-browse');
    const folderDlg = await waitWindow('Choose a folder for the new dkproxy project');
    if (!folderDlg) throw new Error('clicking Browse did not open the native folder dialog');
    step('folderDialog', folderDlg.split('\t')[3]);

    // Cancel first: nothing changes and no error is shown.
    tool('click', `-Arg "Choose a folder for the new dkproxy project" -Arg2 Cancel`);
    await sleep(1200);
    const afterCancel = await page.inputValue('#startup-location');
    const errBox = await page.locator('#startup-error').count();
    if (afterCancel !== before) throw new Error(`cancel changed the location: ${JSON.stringify(afterCancel)}`);
    if (errBox) throw new Error('cancel raised an error box in the chooser');
    step('folderCancel', { location: afterCancel, errorBox: errBox });

    // Now really pick the folder.
    await page.click('#startup-browse');
    if (!(await waitWindow('Choose a folder for the new dkproxy project'))) throw new Error('the folder dialog did not reopen');
    tool('drive', `-Arg "Choose a folder for the new dkproxy project" -Arg2 "${PICK}" -Button "Select Folder"`);
    let picked = '';
    for (let i = 0; i < 30; i++) {
      picked = await page.inputValue('#startup-location');
      if (picked) break;
      await sleep(400);
    }
    if (path.normalize(picked || '').toLowerCase() !== path.normalize(PICK).toLowerCase()) {
      throw new Error(`the chooser did not take the picked folder: ${JSON.stringify(picked)}`);
    }
    step('folderPick', picked);

    // Next creates the project in the picked folder.
    await page.click('#startup-next');
    await page.waitForFunction(() => !document.querySelector('#startup-overlay'), { timeout: 20000 });
    const projName = (await page.locator('#project-name').innerText()).trim();
    if (projName !== path.basename(PICK)) throw new Error(`project name ${projName} != ${path.basename(PICK)}`);
    if (!fs.existsSync(path.join(PICK, 'dkproxy.db'))) throw new Error('no dkproxy.db in the picked folder');
    step('projectOnDisk', { name: projName, db: fs.existsSync(path.join(PICK, 'dkproxy.db')) });

    // ---- 2. Save the project as .dk through the native save dialog -----------------------------
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.click('#project-btn');
    await page.waitForSelector('#project-menu', { timeout: 6000 });
    await page.click('#btn-save-bundle');
    const saveDlg = await waitWindow('Save dkproxy project file');
    if (!saveDlg) throw new Error('"Save project as .dk…" did not open the native save dialog');
    step('saveDialog', saveDlg.split('\t')[3]);
    tool('shot', `-Arg "Save dkproxy project file" -Arg2 "${path.join(SHOT_DIR, 'native-save-dialog.png').replace(/\\/g, '/')}"`);
    tool('drive', `-Arg "Save dkproxy project file" -Arg2 "${BUNDLE}" -EditId 1001 -Button Save`);
    let wrote = false;
    for (let i = 0; i < 40; i++) {
      if (fs.existsSync(BUNDLE) && fs.statSync(BUNDLE).size > 0) { wrote = true; break; }
      await sleep(400);
    }
    if (!wrote) throw new Error(`the save dialog did not write ${BUNDLE}`);
    const magic = fs.readFileSync(BUNDLE).slice(0, 2).toString('latin1');
    if (magic !== 'PK') throw new Error('the saved .dk is not a zip: ' + magic);
    step('bundleWritten', { bytes: fs.statSync(BUNDLE).size, magic });

    if (results.errors.length) throw new Error('page errors: ' + results.errors.join(' | '));
    console.log(JSON.stringify({ ok: true, steps: Object.keys(results.steps) }));
  } catch (e) {
    console.log('✗ ' + e.message);
    console.log(JSON.stringify({ ok: false, error: e.message, steps: results.steps, errors: results.errors }));
    process.exitCode = 1;
  } finally {
    await browser.close().catch(() => {});
  }
})();
