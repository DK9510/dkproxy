// R79 P1 — startup project chooser + .dk project file wiring.
//
// The desktop shell loads the UI with ?startup=1, so this smoke opens that URL to get the
// Burp-style "New project" chooser: Temporary project in memory (default) / New project on disk
// with a Location / Open existing project (recent projects). It drives all three roads through
// Next, checks "Pause automated tasks" reaches the project menu's "Resume automated tasks", and
// checks the Project menu carries the .dk save/open entries.
//
// The .dk bundle itself (zip layout, manifest, hostile archives, trust gating, temp cleanup, pause
// behaviour) is covered by bundle_test.go — a native save/open dialog cannot be driven headless.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const dlg = require('./lib/app-dialog.cjs'); // R79 P28: in-app path prompts (no OS dialogs here)
const fs = require('fs');
const os = require('os');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  dlg.install(page);
  page.on('pageerror', (e) => results.errors.push('pageerror: ' + e.message));
  // Clicking "Save project as .dk…" in server mode raises a deliberate Wails 422 ("file dialogs not
  // available in server mode") which the browser logs as a failed resource; the toast reports it.
  // The bundle itself is covered by bundle_test.go.
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource.*422/.test(m.text())) results.errors.push('console: ' + m.text()); });
  const projName = async () => (await page.locator('#project-name').innerText()).trim();
  const toastText = async () => {
    try { return (await page.locator('.toast').first().innerText({ timeout: 1500 })).trim(); } catch (_) { return ''; }
  };
  const openChooser = async () => {
    await page.goto(BASE + '/?startup=1', { waitUntil: 'networkidle' });
    await page.waitForSelector('#startup-overlay', { timeout: 12000 });
    await page.waitForFunction(() => document.querySelectorAll('#startup-recent tbody tr').length > 0 || !!document.querySelector('#startup-recent'), { timeout: 8000 });
  };
  try {
    // ---- the chooser itself -------------------------------------------------
    await openChooser();
    const shape = await page.evaluate(() => ({
      title: document.querySelector('#startup-title').textContent.trim(),
      labels: [...document.querySelectorAll('.startup-radio b')].map((b) => b.textContent.trim()),
      radios: [...document.querySelectorAll('#startup-root input[name="startup-kind"]')].map((r) => ({ value: r.value, checked: r.checked })),
      checks: [...document.querySelectorAll('.startup-check')].map((c) => c.textContent.trim()),
      buttons: [...document.querySelectorAll('.startup-foot button')].map((b) => b.textContent.trim()),
      locationDisabled: document.querySelector('#startup-location').disabled,
      hasBrowse: !!document.querySelector('#startup-browse'),
      recentCols: [...document.querySelectorAll('#startup-recent thead th')].map((t) => t.textContent.trim()),
      hasBundleOpen: !!document.querySelector('#startup-open-bundle'),
      hasFolderOpen: !!document.querySelector('#startup-open-folder'),
      hasTrust: !!document.querySelector('#startup-trust'),
      hasPause: !!document.querySelector('#startup-pause'),
    }));
    if (shape.title !== 'New project') throw new Error('chooser title wrong: ' + shape.title);
    const wantLabels = ['Temporary project in memory', 'New project on disk', 'Open existing project'];
    if (JSON.stringify(shape.labels) !== JSON.stringify(wantLabels)) throw new Error('chooser options wrong: ' + JSON.stringify(shape.labels));
    if (!shape.radios.find((r) => r.value === 'temp').checked) throw new Error('Temporary project in memory should be the default choice');
    if (JSON.stringify(shape.buttons) !== JSON.stringify(['Cancel', 'Next'])) throw new Error('chooser buttons wrong: ' + JSON.stringify(shape.buttons));
    if (!shape.hasTrust || !shape.hasPause) throw new Error('Trust this project file / Pause automated tasks checkboxes missing');
    if (!shape.locationDisabled) throw new Error('Location should be disabled while Temporary project is selected');
    if (!shape.hasBrowse || !shape.hasBundleOpen || !shape.hasFolderOpen) throw new Error('chooser is missing its Browse / open buttons');
    step('chooser', shape);
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79-startup-chooser.png') });

    // ---- New project on disk (+ Pause automated tasks) ----------------------
    const loc = path.join(os.tmpdir(), 'dkproxy-smoke-startup-' + Date.now());
    await page.locator('#startup-kind-disk').check();
    if (await page.locator('#startup-location').isDisabled()) throw new Error('Location should be enabled for New project on disk');
    await page.locator('#startup-location').fill(loc);
    await page.locator('#startup-pause').check();
    await page.locator('#startup-next').click();
    await page.waitForFunction(() => !document.querySelector('#startup-overlay'), { timeout: 20000 });
    const diskName = path.basename(loc);
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, diskName, { timeout: 20000 });
    if (!fs.existsSync(path.join(loc, 'dkproxy.db'))) throw new Error('New project on disk did not create dkproxy.db at ' + loc);
    step('newOnDisk', { project: await projName(), dir: loc, toast: await toastText() });

    // pause must be visible in the Project menu and resumable
    await page.locator('#project-btn').click();
    await page.waitForSelector('#project-menu', { timeout: 6000 });
    if (!(await page.locator('#btn-resume-tasks').count())) throw new Error('paused session should offer Resume automated tasks in the Project menu');
    await page.locator('#btn-resume-tasks').click();
    await page.waitForFunction(() => !document.querySelector('#btn-resume-tasks'), { timeout: 6000 });
    step('pauseResume', { toast: await toastText() });
    await page.locator('#project-btn').click(); // open it again for the .dk entries
    await page.waitForSelector('#project-menu', { timeout: 6000 });
    const menuHas = await page.evaluate(() => ({
      save: !!document.querySelector('#btn-save-bundle'),
      open: !!document.querySelector('#btn-open-bundle'),
    }));
    if (!menuHas.save || !menuHas.open) throw new Error('Project menu is missing the .dk save/open entries: ' + JSON.stringify(menuHas));
    // R79 P28: with no OS dialogs the menu asks for the path in-app and the bundle is written
    // there (it used to be a Wails 422 toast in server mode).
    const dkPath = path.join(os.tmpdir(), 'dkproxy-smoke-' + Date.now() + '.dk');
    await dlg.plan(page, { accept: true, value: dkPath });
    await page.locator('#btn-save-bundle').click();
    await page.waitForSelector('#app-dialog-overlay', { state: 'hidden', timeout: 8000 }); // the overlay stays in the DOM, hidden, after answering
    for (let i = 0; i < 40 && !fs.existsSync(dkPath); i++) await sleep(150);
    if (!fs.existsSync(dkPath)) throw new Error('Save project as .dk did not write ' + dkPath);
    step('saveBundleInApp', { file: dkPath, bytes: fs.statSync(dkPath).size });
    try { fs.unlinkSync(dkPath); } catch (_) {}
    await page.locator('#project-btn').click();
    await page.waitForSelector('#project-menu', { timeout: 6000 });
    if (!(await page.locator('#btn-save-bundle').count())) throw new Error('Project menu did not reopen after the save');
    await page.locator('#project-btn').click();
    await sleep(300);
    step('bundleMenu', menuHas);

    // ---- Temporary project in memory ---------------------------------------
    await openChooser();
    await page.locator('#startup-next').click();
    await page.waitForFunction(() => !document.querySelector('#startup-overlay'), { timeout: 20000 });
    await page.waitForFunction(() => /^tmp-/.test((document.querySelector('#project-name')?.textContent || '').trim()), null, { timeout: 20000 });
    const tempName = await projName();
    const tempToast = await toastText();
    if (!/temporary/.test(tempToast)) throw new Error('temporary project toast should say so: ' + tempToast);
    step('temporary', { project: tempName, toast: tempToast });

    // ---- Open existing project (recent list) --------------------------------
    await openChooser();
    await page.locator('#startup-kind-existing').check();
    const rows = await page.locator('#startup-recent tbody tr[data-path]').evaluateAll((els) => els.map((e) => e.dataset.path));
    if (!rows.length) throw new Error('Open existing project should list recent projects');
    const target = page.locator('#startup-recent tbody tr[data-path]').filter({ hasText: diskName }).first();
    if (!(await target.count())) throw new Error('the project created above should be in the recent list: ' + JSON.stringify(rows));
    await target.click();
    const selLabel = (await page.locator('#startup-selected').innerText()).trim();
    if (!selLabel.includes(loc)) throw new Error('selected project should be shown: ' + selLabel);
    await page.locator('#startup-next').click();
    await page.waitForFunction(() => !document.querySelector('#startup-overlay'), { timeout: 20000 });
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, diskName, { timeout: 20000 });
    step('openExisting', { project: await projName(), selected: selLabel });

    // ---- Cancel keeps what was open ----------------------------------------
    await openChooser();
    const before = await projName();
    await page.locator('#startup-cancel').click();
    await page.waitForFunction(() => !document.querySelector('#startup-overlay'), { timeout: 6000 });
    if ((await projName()) !== before) throw new Error('Cancel should keep the current project open');
    step('cancel', { kept: await projName() });

    // ---- a normal launch (no ?startup=1) must NOT show the chooser ----------
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await sleep(1200);
    if (await page.locator('#startup-overlay').count()) throw new Error('the chooser should only appear when the shell asks for it (?startup=1)');
    step('noChooserOnPlainLaunch', { project: await projName() });

    results.ok = results.errors.length === 0;
    console.log('RESULT_JSON=' + JSON.stringify(results));
    if (!results.ok) throw new Error('page errors: ' + results.errors.join(' | '));
    console.log('PROJECT STARTUP SMOKE OK');
  } catch (e) {
    console.error('PROJECT STARTUP SMOKE FAILED: ' + (e && e.message));
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r79-startup-failure.png') }); } catch (_) {}
    console.log('RESULT_JSON=' + JSON.stringify(results));
    process.exitCode = 1;
  } finally {
    await browser.close().catch(() => {});
  }
})();
