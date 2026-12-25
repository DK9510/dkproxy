// R79 P21 — attack window header: Attack ▾ menu (Pause / Resume / Stop the running attack) and
// Save ▾ (results table as CSV / run as JSON) + the bottom state/progress bar.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __pane = require('./lib/intruder-pane.cjs');
const http = require('http');
const fs = require('fs');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.ORIGIN_PORT || 19319);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(200); }
(async () => {
  const origin = http.createServer((req, res) => {
    const u = new URL(req.url, `http://127.0.0.1:${ORIGIN_PORT}`);
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ok ' + (u.searchParams.get('x') || ''));
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'it-atkmenu-' + Date.now();
  const menu = async () => page.evaluate(() => ({
    hidden: document.querySelector('#it-pop-attack-menu')?.hidden,
    toggle: (document.querySelector('#it-pop-attack-toggle')?.textContent || '').trim(),
    toggleDisabled: !!document.querySelector('#it-pop-attack-toggle')?.disabled,
    stopDisabled: !!document.querySelector('#it-pop-attack-stop')?.disabled,
  }));
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(500);
    await nav(page, 'intruder');
    await page.waitForSelector('#it-host', { timeout: 10000 });
    await page.locator('#it-host').fill('127.0.0.1');
    await page.locator('#it-port').fill(String(ORIGIN_PORT));
    await page.locator('#it-scheme').selectOption('http');
    const ta = page.locator('#it-grid textarea.msg-textarea').first();
    await ta.waitFor({ timeout: 8000 });
    await ta.fill(`GET /search?x=~x~ HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\n\n`);
    await __pane.showPane(page, 'payloads');
    await page.locator('.pset-values').first().fill(Array.from({ length: 12 }, (_, i) => 'p' + i).join('\n'));
    await __pane.showPane(page, 'settings');
    await page.locator('#it-concurrency').fill('1');
    await page.locator('#it-delay').fill('220');

    // ---- 1) start the attack and open the results window while it is running ----
    await page.locator('#it-start').click();
    await page.waitForSelector('#it-open-results:not([hidden])', { timeout: 12000 });
    await page.locator('#it-open-results').click();
    await page.waitForSelector('#it-result-popup', { timeout: 8000 });
    await page.waitForFunction(() => /Running attack/.test(document.querySelector('#it-status')?.textContent || ''), null, { timeout: 8000 });
    const head = await page.evaluate(() => ({
      attack: (document.querySelector('#it-pop-attack-btn')?.textContent || '').trim(),
      save: (document.querySelector('#it-pop-save-btn')?.textContent || '').trim(),
      state: (document.querySelector('#it-win-state')?.textContent || '').trim(),
      cls: document.querySelector('#it-win-status')?.className || '',
    }));
    if (!/Attack/.test(head.attack) || !/Save/.test(head.save)) throw new Error('header buttons missing: ' + JSON.stringify(head));
    if (!/Running \d+\/13/.test(head.state)) throw new Error('status bar should show the running count: ' + JSON.stringify(head));
    step('windowHeader', head);

    // ---- 2) Attack ▾ shows Pause (enabled) + Stop (enabled) while running ----
    await page.locator('#it-pop-attack-btn').click();
    const open1 = await menu();
    if (open1.hidden !== false || open1.toggle !== 'Pause' || open1.toggleDisabled || open1.stopDisabled) throw new Error('running menu wrong: ' + JSON.stringify(open1));
    step('attackMenuRunning', open1);

    // ---- 3) Pause, then the same item becomes Resume; Resume continues the run ----
    await page.locator('#it-pop-attack-toggle').click();
    await page.waitForFunction(() => (document.querySelector('#it-pause')?.textContent || '') === 'Resume' && /Paused/.test(document.querySelector('#it-win-state')?.textContent || ''), null, { timeout: 10000 });
    const paused = await page.evaluate(() => ({ state: (document.querySelector('#it-win-state')?.textContent || '').trim(), cls: document.querySelector('#it-win-status')?.className || '', toolbar: (document.querySelector('#it-status')?.textContent || '').trim() }));
    await page.locator('#it-pop-attack-btn').click();
    const open2 = await menu();
    if (open2.toggle !== 'Resume') throw new Error('paused menu should offer Resume: ' + JSON.stringify(open2));
    step('paused', { ...paused, menu: open2 });
    await page.locator('#it-pop-attack-toggle').click();
    await page.waitForFunction(() => (document.querySelector('#it-pause')?.textContent || '') === 'Pause', null, { timeout: 6000 });

    // ---- 4) run to completion: status bar says Finished with a full bar, menu items disable ----
    await page.waitForFunction(() => { const b = document.querySelector('#it-start'); return b && !b.disabled && b.textContent.includes('Start attack'); }, null, { timeout: 60000 });
    await page.waitForTimeout(400);
    const done = await page.evaluate(() => ({
      state: (document.querySelector('#it-win-state')?.textContent || '').trim(),
      pct: (document.querySelector('#it-win-pct')?.textContent || '').trim(),
      fill: document.querySelector('#it-win-prog-fill')?.style.width || '',
      cls: document.querySelector('#it-win-status')?.className || '',
      rows: document.querySelectorAll('#intruder-table tbody tr').length,
    }));
    if (!/Finished — 13\/13/.test(done.state) || done.pct !== '100%' || done.fill !== '100%') throw new Error('finished status bar wrong: ' + JSON.stringify(done));
    if (!/ ok/.test(done.cls) || done.rows !== 13) throw new Error('finished state class/rows wrong: ' + JSON.stringify(done));
    await page.locator('#it-pop-attack-btn').click();
    const idle = await menu();
    if (!idle.toggleDisabled || !idle.stopDisabled) throw new Error('menu should be disabled when nothing runs: ' + JSON.stringify(idle));
    await page.locator('#it-pop-attack-btn').click();
    step('finished', { ...done, idleMenu: idle });

    // ---- 5) Save ▾ exports the results table as CSV and the run as JSON ----
    await page.locator('#it-pop-save-btn').click();
    const saveMenu = await page.evaluate(() => ({
      hidden: document.querySelector('#it-pop-save-menu')?.hidden,
      csv: (document.querySelector('#it-pop-save-csv')?.textContent || '').trim(),
      json: (document.querySelector('#it-pop-save-json')?.textContent || '').trim(),
      disabled: !!document.querySelector('#it-pop-save-btn')?.disabled,
    }));
    if (saveMenu.hidden !== false || saveMenu.disabled) throw new Error('save menu wrong: ' + JSON.stringify(saveMenu));
    await page.locator('#it-pop-save-csv').click();
    await page.waitForFunction(() => /\.csv|Error|cancel|Saved run/i.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 15000 }).catch(async () => {
      throw new Error('no save toast; toast=' + (await page.evaluate(() => (document.querySelector('#toast')?.textContent || '').trim())) + ' run=' + (await page.evaluate(() => (document.querySelector('#it-popup-run')?.textContent || '').trim())));
    });
    const csvToast = (await page.locator('#toast').innerText()).replace(/\s+/g, ' ').trim();
    const csvPath = (csvToast.match(/— (.+\.csv)/) || [])[1];
    if (!csvPath || !fs.existsSync(csvPath)) throw new Error('CSV export file missing: ' + csvToast);
    const csvLines = fs.readFileSync(csvPath, 'utf8').trim().split('\n');
    if (!/^Request #,Payload,Status code/.test(csvLines[0]) || csvLines.length !== 14) throw new Error('CSV content wrong (' + csvLines.length + ' lines): ' + csvLines[0]);
    await page.locator('#it-pop-save-btn').click();
    await page.locator('#it-pop-save-json').click();
    await page.waitForFunction(() => /\.json/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 15000 });
    const jsonToast = (await page.locator('#toast').innerText()).replace(/\s+/g, ' ').trim();
    const jsonPath = (jsonToast.match(/— (.+\.json)/) || [])[1];
    if (!jsonPath || !fs.existsSync(jsonPath)) throw new Error('JSON export file missing: ' + jsonToast);
    const parsed = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    if (!Array.isArray(parsed.results) || parsed.results.length !== 13) throw new Error('JSON export results wrong: ' + JSON.stringify(Object.keys(parsed)));
    step('saveExport', { csv: csvPath, csvRows: csvLines.length - 1, json: jsonPath, jsonResults: parsed.results.length, csvHead: csvLines[0].slice(0, 80) });

    results.ok = results.errors.length === 0;
  } catch (e) {
    console.error('ATTACK MENU SMOKE FAILED: ' + e.message);
    results.ok = false; results.failure = e.message;
  }
  try { await browser.close(); } catch (_) {}
  try { origin.close(); } catch (_) {}
  console.log('RESULT_JSON=' + JSON.stringify(results));
  process.exit(results.ok ? 0 : 1);
})();
