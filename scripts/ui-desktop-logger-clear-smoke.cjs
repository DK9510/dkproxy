// R79 P20 — Logger "Clear log…" button: clears captured rows (or keeps the newest N) and compacts
// the project database so a large project's log does not keep growing.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __pane = require('./lib/intruder-pane.cjs');
const http = require('http');
const fs = require('fs');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.ORIGIN_PORT || 19318);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(250); }
(async () => {
  const origin = http.createServer((req, res) => {
    const u = new URL(req.url, `http://127.0.0.1:${ORIGIN_PORT}`);
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('x'.repeat(2000) + ' ' + (u.searchParams.get('x') || ''));
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'logger-clear-' + Date.now();
  // Run a small Intruder attack so the Logger has captured flows to clear.
  const runAttack = async (n) => {
    await nav(page, 'intruder');
    await page.waitForSelector('#it-host', { timeout: 10000 });
    await page.locator('#it-host').fill('127.0.0.1');
    await page.locator('#it-port').fill(String(ORIGIN_PORT));
    await page.locator('#it-scheme').selectOption('http');
    const ta = page.locator('#it-grid textarea.msg-textarea').first();
    await ta.waitFor({ timeout: 8000 });
    await ta.fill(`GET /log?x=~x~ HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\n\n`);
    await __pane.showPane(page, 'payloads');
    await page.locator('.pset-values').first().fill(Array.from({ length: n }, (_, i) => 'v' + i).join('\n'));
    await __pane.showPane(page, 'settings');
    await page.locator('#it-concurrency').fill('4');
    await page.locator('#it-delay').fill('0');
    await page.locator('#it-start').click();
    await page.waitForFunction(() => { const b = document.querySelector('#it-start'); return b && !b.disabled && b.textContent.includes('Start attack'); }, null, { timeout: 30000 });
    await page.waitForTimeout(350);
    const close = page.locator('#it-popup-close');
    if (await close.count()) { await close.click(); await page.waitForTimeout(200); }
  };
  const loggerRows = async () => {
    await nav(page, 'logger');
    await page.waitForSelector('#lg-clear', { timeout: 8000 });
    await page.waitForTimeout(400);
    return page.evaluate(() => ({
      rows: document.querySelectorAll('#logger-table tbody tr').length,
      head: (document.querySelector('#lg-table-wrap thead')?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 120),
    }));
  };
  const doClear = async (keep) => {
    await page.locator('#lg-clear').click();
    await page.waitForSelector('#app-dialog-input', { timeout: 5000 });
    const dlg = await page.evaluate(() => ({
      title: (document.querySelector('#app-dialog-title')?.textContent || '').trim(),
      msg: (document.querySelector('#app-dialog-msg')?.textContent || '').trim(),
      label: (document.querySelector('#app-dialog-label')?.textContent || '').trim(),
      ok: (document.querySelector('#app-dialog-ok')?.textContent || '').trim(),
    }));
    await page.locator('#app-dialog-input').fill(String(keep));
    await page.locator('#app-dialog-ok').click();
    await page.waitForFunction(() => /Cleared|log entries?/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 15000 });
    await page.waitForTimeout(900);
    const toast = (await page.locator('#toast').innerText()).replace(/\s+/g, ' ').trim();
    return { dlg, toast };
  };
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(500);

    // ---- 1) capture 6 flows, Logger shows them and offers the Clear log button ----
    await runAttack(6);
    const before = await loggerRows();
    if (before.rows < 6) throw new Error('expected at least 6 Logger rows after the attack, got ' + before.rows);
    const btn = await page.evaluate(() => ({
      text: (document.querySelector('#lg-clear')?.textContent || '').trim(),
      title: (document.querySelector('#lg-clear')?.title || '').slice(0, 90),
    }));
    if (!/Clear log/.test(btn.text)) throw new Error('Clear log button text wrong: ' + JSON.stringify(btn));
    step('loggerRowsBefore', { ...before, button: btn });

    // ---- 2) keep the newest 2: only the older rows go ----
    const kept = await doClear(2);
    if (!/Clear WebSocket log|Clear log/.test(kept.dlg.title) || !/Keep the newest 2|Keep the newest N/.test(kept.dlg.label)) throw new Error('dialog text wrong: ' + JSON.stringify(kept.dlg));
    if (!/Cleared \d+ log entr/.test(kept.toast) || !/database /.test(kept.toast)) throw new Error('toast should report deleted/remaining/database sizes: ' + kept.toast);
    const afterKeep = await loggerRows();
    if (afterKeep.rows !== 2) throw new Error('expected 2 kept rows, got ' + afterKeep.rows);
    if (!/2 left/.test(kept.toast)) throw new Error('toast should say 2 left: ' + kept.toast);
    step('keptNewest2', { toast: kept.toast, rows: afterKeep.rows, dialog: kept.dlg });

    // ---- 3) keep 0 clears the rest, table empty, database compacted ----
    const cleared = await doClear(0);
    const afterClear = await loggerRows();
    if (afterClear.rows !== 0) throw new Error('expected the Logger table to be empty, got ' + afterClear.rows);
    const m = cleared.toast.match(/database ([\d.]+ \w+) → ([\d.]+ \w+)/);
    const mb = (s) => { const [v, u] = s.split(' '); const n = Number(v); return u === 'B' ? n : u === 'kB' ? n * 1024 : n * 1024 * 1024; };
    if (!m || mb(m[2]) > mb(m[1])) throw new Error('database should not grow after compacting: ' + cleared.toast);
    step('clearedAll', { toast: cleared.toast, rows: afterClear.rows, before: m[1], after: m[2] });

    // ---- 4) Cancel leaves the log alone ----
    await runAttack(3);
    await nav(page, 'logger');
    await page.waitForTimeout(500);
    const pre = await loggerRows();
    await page.locator('#lg-clear').click();
    await page.waitForSelector('#app-dialog-input', { timeout: 5000 });
    await page.locator('#app-dialog-cancel').click();
    await page.waitForTimeout(500);
    const post = await loggerRows();
    if (post.rows !== pre.rows || post.rows < 3) throw new Error('Cancel must not clear the log: ' + JSON.stringify({ pre: pre.rows, post: post.rows }));
    step('cancelKeepsLog', { rows: post.rows });

    // ---- 5) the WebSocket log gets the same button ----
    await page.locator('#lg-mode-ws').click();
    await page.waitForTimeout(400);
    const wsBtn = await page.evaluate(() => (document.querySelector('#lg-clear')?.textContent || '').trim());
    await page.locator('#lg-clear').click();
    await page.waitForSelector('#app-dialog-input', { timeout: 5000 });
    const wsTitle = (await page.locator('#app-dialog-title').innerText()).trim();
    await page.locator('#app-dialog-cancel').click();
    await page.waitForTimeout(300);
    if (!/Clear log/.test(wsBtn) || !/WebSocket/.test(wsTitle)) throw new Error('WS mode clear button/dialog wrong: ' + JSON.stringify({ wsBtn, wsTitle }));
    step('wsModeClear', { button: wsBtn, title: wsTitle });

    results.ok = results.errors.length === 0;
  } catch (e) {
    console.error('LOGGER CLEAR SMOKE FAILED: ' + e.message);
    results.ok = false; results.failure = e.message;
  }
  try { await browser.close(); } catch (_) {}
  try { origin.close(); } catch (_) {}
  console.log('RESULT_JSON=' + JSON.stringify(results));
  process.exit(results.ok ? 0 : 1);
})();
