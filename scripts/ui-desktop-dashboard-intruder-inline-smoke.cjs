// R79 P21 — Dashboard Intruder task view: selecting an Intruder task opens the attack window
// docked in the Dashboard detail pane (Burp's task view): header with Attack ▾ / Save ▾, Results |
// Positions tabs, results table, Request | Response viewer below and the Finished status bar.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __pane = require('./lib/intruder-pane.cjs');
const http = require('http');
const fs = require('fs');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.ORIGIN_PORT || 19320);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(250); }
(async () => {
  const origin = http.createServer((req, res) => {
    const u = new URL(req.url, `http://127.0.0.1:${ORIGIN_PORT}`);
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('RESP-BODY ' + (u.searchParams.get('msisdn') || ''));
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1560, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'dash-intr-' + Date.now();
  const snap = () => page.evaluate(() => {
    const pop = document.querySelector('#it-result-popup');
    return {
      popup: !!pop,
      inline: !!(pop && pop.classList.contains('it-popup-inline')),
      inDashBody: !!(pop && pop.closest('#dash-right-body')),
      dashHeadHidden: !!document.querySelector('.dash-right-head')?.hidden,
      dashTabsHidden: !!document.querySelector('#dash-task-tabs')?.hidden,
      rows: document.querySelectorAll('#intruder-table tbody tr').length,
      state: (document.querySelector('#it-win-state')?.textContent || '').trim(),
      attackBtn: (document.querySelector('#it-pop-attack-btn')?.textContent || '').trim(),
      saveBtn: (document.querySelector('#it-pop-save-btn')?.textContent || '').trim(),
      heads: Array.from(document.querySelectorAll('#intruder-table thead th')).map((t) => (t.textContent || '').replace(/[⇅▲▼\s]+/g, ' ').trim()).slice(0, 9),
      tasksVisible: document.querySelectorAll('.dash-task-card').length,
    };
  });
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(500);
    // run a 4-request attack from the Intruder tab (records flows so the viewer has a body)
    await nav(page, 'intruder');
    await page.waitForSelector('#it-host', { timeout: 10000 });
    await page.locator('#it-host').fill('127.0.0.1');
    await page.locator('#it-port').fill(String(ORIGIN_PORT));
    await page.locator('#it-scheme').selectOption('http');
    const ta = page.locator('#it-grid textarea.msg-textarea').first();
    await ta.waitFor({ timeout: 8000 });
    await ta.fill(`GET /thing?msisdn=~x~ HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\n\n`);
    await __pane.showPane(page, 'payloads');
    await page.locator('.pset-values').first().fill('730001001\n740001001\n750001001\n760001001');
    await __pane.showPane(page, 'settings');
    await page.locator('#it-concurrency').fill('4');
    await page.locator('#it-delay').fill('0');
    await page.locator('#it-start').click();
    await page.waitForFunction(() => { const b = document.querySelector('#it-start'); return b && !b.disabled && b.textContent.includes('Start attack'); }, null, { timeout: 30000 });
    await page.waitForTimeout(500);
    // close the floating results window the finished attack opened
    if (await page.locator('#it-popup-close').count()) { await page.locator('#it-popup-close').click(); await page.waitForTimeout(300); }
    if (await page.locator('#it-result-popup').count()) throw new Error('results window should be closed before opening the Dashboard');

    // ---- 1) Dashboard: selecting the task card shows the docked attack window ----
    await nav(page, 'dashboard');
    await page.waitForSelector('.dash-task-card', { timeout: 10000 });
    await page.waitForTimeout(600);
    const card = page.locator('.dash-task-card', { hasText: 'attack ·' }).first();
    if (!(await card.count())) throw new Error('no intruder task card on the Dashboard');
    await card.locator('button[data-act="open"]').click();
    await page.waitForSelector('#dash-right-body #it-result-popup', { timeout: 10000 });
    await page.waitForFunction(() => document.querySelectorAll('#intruder-table tbody tr').length === 5, null, { timeout: 10000 });
    await page.waitForTimeout(400);
    const inline = await snap();
    if (!inline.inline || !inline.inDashBody) throw new Error('attack window should be docked inside the Dashboard detail pane: ' + JSON.stringify(inline));
    if (!inline.dashHeadHidden || !inline.dashTabsHidden) throw new Error('Dashboard summary head/tabs should be hidden for the Intruder task view: ' + JSON.stringify(inline));
    if (!inline.tasksVisible) throw new Error('task list must stay visible beside the detail pane');
    if (!/Finished — 5\/5/.test(inline.state)) throw new Error('status bar wrong: ' + JSON.stringify(inline));
    if (!/Attack/.test(inline.attackBtn) || !/Save/.test(inline.saveBtn)) throw new Error('Attack/Save header buttons missing: ' + JSON.stringify(inline));
    const need = ['Payload', 'Status code', 'Time of day', 'Response received', 'Response completed', 'Error', 'Timeout', 'Length'];
    for (const h of need) if (!inline.heads.some((x) => x.startsWith(h))) throw new Error('results table column missing ' + h + ': ' + JSON.stringify(inline.heads));
    // R79 P22 — the docked window fills the whole detail pane: no empty area under the status bar,
    // and the Dashboard summary sections (Most serious vulnerabilities / Task configuration /
    // Task progress / Task log) are hidden while the results table is on screen.
    const fill = await page.evaluate(() => {
      const r = (el) => { const b = el.getBoundingClientRect(); return { top: Math.round(b.top), bottom: Math.round(b.bottom), h: Math.round(b.height) }; };
      const body = document.querySelector('#dash-right-body');
      const pop = document.querySelector('#it-result-popup');
      const bar = document.querySelector('#it-win-status');
      const sum = document.querySelector('.dash-summary-grid');
      return {
        bodyH: Math.round(body.getBoundingClientRect().height),
        popH: Math.round(pop.getBoundingClientRect().height),
        barBottom: Math.round(bar.getBoundingClientRect().bottom),
        bodyBottom: Math.round(body.getBoundingClientRect().bottom),
        summaryH: sum ? Math.round(sum.getBoundingClientRect().height) : null,
        secTitles: Array.from(document.querySelectorAll('.dash-sec-title,.dsh-title')).filter((x) => x.getBoundingClientRect().height > 0).map((x) => x.textContent.trim()),
        bodyKids: Array.from(body.children).filter((c) => c.getBoundingClientRect().height > 0).map((c) => c.className || c.id),
      };
    });
    if (Math.abs(fill.popH - fill.bodyH) > 2) throw new Error('docked window does not fill the detail pane: ' + JSON.stringify(fill));
    if (Math.abs(fill.barBottom - fill.bodyBottom) > 2) throw new Error('status bar is not on the bottom edge of the detail pane: ' + JSON.stringify(fill));
    // R79 P23: a fresh project has no summary rendered yet, so an absent grid counts as hidden too
    if (fill.summaryH || fill.secTitles.length) throw new Error('Dashboard summary sections must be hidden while the results table is shown: ' + JSON.stringify(fill));
    step('fillsDetailPane', fill);
    step('dashboardInlineWindow', inline);

    // ---- 2) clicking a row fills the Request | Response viewer below the table ----
    await page.locator('#intruder-table tbody tr').nth(3).click();
    await page.waitForFunction(() => { const t = document.querySelector('#it-result-detail')?.innerText || ''; return /GET \/thing\?msisdn=750001001/.test(t) && /RESP-BODY\s+750001001/.test(t); }, null, { timeout: 10000 });
    const det = await page.evaluate(() => {
      const t = document.querySelector('#it-result-detail')?.innerText || '';
      return { hasReq: t.includes('GET /thing?msisdn=750001001'), hasResp: /RESP-BODY\s+750001001/.test(t), len: t.length };
    });
    if (!det.hasReq || !det.hasResp) throw new Error('Request/Response viewer did not render the row: ' + JSON.stringify(det));
    step('rowViewer', det);

    // ---- 3) Positions tab works inside the docked window ----
    await page.locator('#it-win-tabs [data-itwin="positions"]').click();
    await page.waitForSelector('#it-pos-pane:not([hidden]) #it-pop-grid', { timeout: 6000 });
    const pos = await page.evaluate(() => ({
      paneShown: !document.querySelector('#it-pos-pane')?.hidden,
      resultsHidden: !!document.querySelector('#it-results-pane')?.hidden,
      hasTemplate: (document.querySelector('#it-pop-grid')?.innerText || '').includes('GET /thing?msisdn=~x~'),
      attackSelect: document.querySelector('#it-pop-attack')?.value || '',
    }));
    if (!pos.paneShown || !pos.resultsHidden || !pos.hasTemplate) throw new Error('positions tab wrong: ' + JSON.stringify(pos));
    step('positionsTab', pos);
    await page.locator('#it-win-tabs [data-itwin="results"]').click();
    await page.waitForSelector('#intruder-table tbody tr', { timeout: 6000 });

    // ---- 4) the Payloads side tab shows the run's own payloads ----
    await page.locator('#it-win-rail [data-itrail="payloads"]').click();
    await page.waitForSelector('#itw-run-values', { timeout: 6000 });
    const runSets = await page.evaluate(() => ({
      values: (document.querySelector('#itw-run-values')?.value || '').replace(/\n/g, ' | '),
      count: (document.querySelector('#itw-run-count')?.textContent || '').trim(),
      railed: !document.querySelector('#it-win-right')?.hidden,
    }));
    if (!/730001001/.test(runSets.values) || runSets.count !== '4') throw new Error('run payloads panel wrong: ' + JSON.stringify(runSets));
    step('payloadsRail', runSets);

    // ---- 5) Close returns to the Dashboard summary; re-selecting the card reopens the task view ----
    await page.locator('#it-popup-close').click();
    await page.waitForFunction(() => !document.querySelector('#it-result-popup'), null, { timeout: 6000 });
    await page.waitForTimeout(400);
    const afterClose = await page.evaluate(() => {
      const sum = document.querySelector('.dash-summary-grid');
      return {
        popup: !!document.querySelector('#it-result-popup'),
        dashHeadHidden: !!document.querySelector('.dash-right-head')?.hidden,
        summaryShown: /Summary/.test(document.querySelector('#dash-task-tabs')?.innerText || ''),
        summaryH: sum ? Math.round(sum.getBoundingClientRect().height) : 0,
        secTitles: Array.from(document.querySelectorAll('.dash-sec-title,.dsh-title')).filter((x) => x.getBoundingClientRect().height > 0).length,
      };
    });
    if (afterClose.popup || afterClose.dashHeadHidden || !afterClose.summaryShown) throw new Error('closing the task view should restore the Dashboard summary: ' + JSON.stringify(afterClose));
    if (afterClose.summaryH < 200 || afterClose.secTitles < 4) throw new Error('the Dashboard summary sections must come back after closing the task view: ' + JSON.stringify(afterClose));
    await page.locator('.dash-task-card', { hasText: 'attack ·' }).first().locator('button[data-act="open"]').click();
    await page.waitForSelector('#dash-right-body #it-result-popup', { timeout: 8000 });
    await page.waitForFunction(() => document.querySelectorAll('#intruder-table tbody tr').length === 5, null, { timeout: 8000 });
    step('closeAndReopen', afterClose);

    // ---- 6) leaving the Dashboard closes the docked window; returning reopens it ----
    await nav(page, 'proxy');
    await page.waitForTimeout(400);
    const goneAway = await page.evaluate(() => !!document.querySelector('#it-result-popup'));
    await nav(page, 'dashboard');
    await page.waitForSelector('#dash-right-body #it-result-popup', { timeout: 10000 });
    const back = await snap();
    if (goneAway) throw new Error('the docked window should close when leaving the Dashboard');
    if (!back.inline || back.rows !== 5) throw new Error('returning to the Dashboard should restore the task view: ' + JSON.stringify(back));
    step('leavingAndReturning', { closedOnLeave: !goneAway, rowsBack: back.rows });

    results.ok = results.errors.length === 0;
  } catch (e) {
    console.error('DASHBOARD INTRUDER VIEW SMOKE FAILED: ' + e.message);
    results.ok = false; results.failure = e.message;
  }
  try { await browser.close(); } catch (_) {}
  try { origin.close(); } catch (_) {}
  console.log('RESULT_JSON=' + JSON.stringify(results));
  process.exit(results.ok ? 0 : 1);
})();
