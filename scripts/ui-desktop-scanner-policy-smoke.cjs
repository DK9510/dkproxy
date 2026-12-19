// Scan rule policy smoke (clone R2): Scanner opens on the Open Suite-style "Passive rules"
// tab; 14 passive / 14 active rules; enable switches, thresholds, strengths, bulk buttons,
// filter/Clear, persistence across reload, reset defaults, and zero-checkbox/at-100% summary.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(300); }
async function summary(page, kind) {
  return (await page.locator(kind === 'active' ? '#sc-active-rule-summary' : '#sc-rule-summary').innerText()).trim();
}
async function visibleRows(page, tableSel) {
  return page.evaluate((sel) => Array.from(document.querySelectorAll(sel + ' tbody tr')).filter((tr) => tr.style.display !== 'none').length, tableSel);
}
(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('dialog', (d) => d.accept());
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'scanner-policy-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(650);

    // ---- Scanner opens on Passive rules; 4 subtabs ----
    await nav(page, 'scanner');
    await page.waitForSelector('#sc-catalog-table tbody tr', { timeout: 10000 });
    const tabLabels = await page.locator('#scanner-subbar .subtab').allInnerTexts();
    if (tabLabels.join('|') !== 'Passive rules|Active policy|Issues|Scan') throw new Error('scanner subtabs wrong: ' + tabLabels.join('|'));
    const activeTab = (await page.locator('#scanner-subbar .subtab.active').innerText()).trim();
    if (activeTab !== 'Passive rules') throw new Error('default scanner tab should be Passive rules: ' + activeTab);
    if (await page.locator('#sc-catalog-table tbody tr').count() !== 14) throw new Error('passive table should have 14 rows');
    if ((await summary(page, 'passive')) !== '14 of 14 passive rules enabled') throw new Error('passive summary wrong: ' + await summary(page, 'passive'));
    if (await page.locator('#sc-catalog-table thead th').count() !== 5) throw new Error('passive columns should be Enabled/ID/Rule/Severity/Threshold');
    if (await page.locator('#sc-catalog-table tbody tr[data-check-id="sec-csp"] .sc-rule-enabled').isChecked() !== true) throw new Error('sec-csp should start enabled');
    step('passiveDefault', { tabs: tabLabels, rows: 14, summary: await summary(page, 'passive') });

    // ---- single rule toggle + reload persistence ----
    await page.locator('#sc-catalog-table tbody tr[data-check-id="sec-csp"] .sc-rule-enabled').uncheck();
    await page.waitForFunction(() => document.querySelector('#sc-rule-summary')?.textContent.includes('13 of 14'), null, { timeout: 6000 });
    if (await page.locator('#sc-catalog-table tbody tr[data-check-id="sec-csp"]').getAttribute('class') !== 'rule-off') throw new Error('disabled row should get rule-off class');
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#nav-tabs', { timeout: 12000 });
    await nav(page, 'scanner');
    await page.waitForSelector('#sc-catalog-table tbody tr', { timeout: 10000 });
    if ((await summary(page, 'passive')) !== '13 of 14 passive rules enabled') throw new Error('disabled rule did not persist: ' + await summary(page, 'passive'));
    if (await page.locator('#sc-catalog-table tbody tr[data-check-id="sec-csp"] .sc-rule-enabled').isChecked() !== false) throw new Error('sec-csp checkbox should be unchecked after reload');
    await page.locator('#sc-catalog-table tbody tr[data-check-id="sec-csp"] .sc-rule-enabled').check();
    await page.waitForFunction(() => document.querySelector('#sc-rule-summary')?.textContent.includes('14 of 14'), null, { timeout: 6000 });
    step('toggleAndPersist', { disabled: 'sec-csp', persisted: true, reenabled: true });

    // ---- filter + clear ----
    await page.locator('#sc-rule-filter').fill('hsts');
    await page.waitForTimeout(200);
    const cookieRows = await visibleRows(page, '#sc-catalog-table');
    if (cookieRows !== 1) throw new Error('filter "hsts" should show 1 passive row, got ' + cookieRows);
    if ((await summary(page, 'passive')) !== '1 of 1 passive rule enabled') throw new Error('filtered summary wrong: ' + await summary(page, 'passive'));
    await page.locator('#sc-rule-clear').click();
    if (await visibleRows(page, '#sc-catalog-table') !== 14) throw new Error('Clear should show all 14 rows');
    // filter with no match → empty visible, summary 0 of 0
    await page.locator('#sc-rule-filter').fill('zzzz-no-such-rule');
    await page.waitForTimeout(150);
    if ((await summary(page, 'passive')) !== '0 of 0 passive rules enabled') throw new Error('empty filter summary wrong: ' + await summary(page, 'passive'));
    await page.locator('#sc-rule-clear').click();
    step('filter', { hstsRows: cookieRows, clear: 14, noMatchSummary: '0 of 0' });

// ---- R33: policy help is collapsed until asked; bulk threshold is one select ----
if (await page.locator('#sc-rule-help').getAttribute('open') !== null) throw new Error('policy help should start collapsed');
await page.locator('#sc-rule-help summary').click();
await page.waitForSelector('#sc-rule-note', { state: 'visible', timeout: 4000 });
if (!(await page.locator('#sc-rule-note').innerText()).includes('disabled rule')) throw new Error('policy note text missing after expanding help');
if (await page.locator('[data-sc-rule-thr]').count() !== 0) throw new Error('old threshold buttons should be replaced by the select');
step('policyHelp', { collapsedByDefault: true, expanded: true, bulkThresholdSelect: true });

    // ---- threshold: single rule OFF, bulk LOW, bulk DEFAULT ----
    await page.locator('#sc-catalog-table tbody tr[data-check-id="info-server-banner"] .sc-rule-threshold').selectOption('OFF');
    await page.waitForFunction(() => document.querySelector('#sc-catalog-table tbody tr[data-check-id="info-server-banner"] .sc-rule-threshold')?.value === 'OFF', null, { timeout: 6000 });
    await page.locator('#sc-rule-set-all').selectOption('LOW');
    await page.waitForFunction(() => Array.from(document.querySelectorAll('#sc-catalog-table .sc-rule-threshold')).every((s) => s.value === 'LOW'), null, { timeout: 8000 });
    const lows = await page.locator('#sc-catalog-table .sc-rule-threshold').evaluateAll((els) => els.map((e) => e.value));
    if (lows.length !== 14 || lows.some((v) => v !== 'LOW')) throw new Error('Threshold low should set all 14 passive thresholds');
    await page.locator('#sc-rule-set-all').selectOption('DEFAULT');
    await page.waitForFunction(() => Array.from(document.querySelectorAll('#sc-catalog-table .sc-rule-threshold')).every((s) => s.value === 'DEFAULT'), null, { timeout: 8000 });
    // threshold survives reload
    await page.locator('#sc-catalog-table tbody tr[data-check-id="sec-hsts"] .sc-rule-threshold').selectOption('HIGH');
    await page.waitForTimeout(500);
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#nav-tabs', { timeout: 12000 });
    await nav(page, 'scanner');
    await page.waitForSelector('#sc-catalog-table tbody tr', { timeout: 10000 });
    if (await page.locator('#sc-catalog-table tbody tr[data-check-id="sec-hsts"] .sc-rule-threshold').inputValue() !== 'HIGH') throw new Error('threshold did not persist');
    if (await page.locator('#sc-catalog-table tbody tr[data-check-id="sec-hsts"] .sc-rule-enabled').isChecked() !== true) throw new Error('changing threshold must not disable the rule');
    step('thresholds', { singleOff: true, bulkLow: 14, bulkDefault: 14, persistedHigh: 'sec-hsts' });

    // ---- Enable all / Disable all ----
    await page.locator('#sc-rule-disable-all').click();
    await page.waitForFunction(() => document.querySelector('#sc-rule-summary')?.textContent.includes('0 of 14'), null, { timeout: 8000 });
    if (await page.locator('#sc-catalog-table .sc-rule-enabled:checked').count() !== 0) throw new Error('Disable all left checked rules');
    await page.locator('#sc-rule-enable-all').click();
    await page.waitForFunction(() => document.querySelector('#sc-rule-summary')?.textContent.includes('14 of 14'), null, { timeout: 8000 });
    step('bulkEnable', { disabled: 0, enabled: 14 });

    // ---- Active policy ----
    await page.locator('#scanner-subbar .subtab[data-scsub="active"]').click();
    await page.waitForSelector('#sc-active-policy-table tbody tr', { timeout: 8000 });
    if (await page.locator('#sc-active-policy-table tbody tr').count() !== 14) throw new Error('active table should have 14 rows');
    if ((await summary(page, 'active')) !== '14 of 14 active rules enabled') throw new Error('active summary wrong: ' + await summary(page, 'active'));
    if (await page.locator('#sc-active-policy-table thead th').count() !== 6) throw new Error('active columns should be Enabled/ID/Rule/Severity/Strength/Threshold');
    const strengthVals = await page.locator('#sc-active-policy-table .sc-rule-strength').evaluateAll((els) => els.map((e) => e.value));
    if (strengthVals.length !== 14 || strengthVals.some((v) => v !== 'DEFAULT')) throw new Error('active strengths should default to DEFAULT');
    await page.locator('#sc-active-policy-table tbody tr[data-check-id="http-trace"] .sc-rule-strength').selectOption('HIGH');
    await page.locator('#sc-active-policy-table tbody tr[data-check-id="cors-origin-reflection"] .sc-rule-enabled').uncheck();
    await page.waitForFunction(() => document.querySelector('#sc-active-rule-summary')?.textContent.includes('13 of 14'), null, { timeout: 6000 });
    // filter on active table
    await page.locator('#sc-active-rule-filter').fill('sql');
    await page.waitForTimeout(200);
    if (await visibleRows(page, '#sc-active-policy-table') !== 1) throw new Error('active filter sql should show 1 row');
    await page.locator('#sc-active-rule-clear').click();
// R38: bulk strength select applies to every active rule, then a per-row override
await page.locator('#sc-active-set-strength').selectOption('LOW');
await page.waitForFunction(() => Array.from(document.querySelectorAll('#sc-active-policy-table .sc-rule-strength')).every((s) => s.value === 'LOW'), null, { timeout: 8000 });
const lowStr = await page.locator('#sc-active-policy-table .sc-rule-strength').evaluateAll((els) => els.map((e) => e.value));
if (lowStr.length !== 14 || lowStr.some((v) => v !== 'LOW')) throw new Error('Set all strengths LOW should set all 14 active rules');
await page.locator('#sc-active-policy-table tbody tr[data-check-id="http-trace"] .sc-rule-strength').selectOption('HIGH');
await page.waitForTimeout(400);
step('bulkStrength', { low: 14, override: 'http-trace=HIGH' });
    // strength survives reload, rule still disabled
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#nav-tabs', { timeout: 12000 });
    await nav(page, 'scanner');
    await page.waitForSelector('#sc-catalog-table tbody tr', { timeout: 10000 });
    await page.locator('#scanner-subbar .subtab[data-scsub="active"]').click();
    await page.waitForSelector('#sc-active-policy-table tbody tr', { timeout: 8000 });
    if (await page.locator('#sc-active-policy-table tbody tr[data-check-id="http-trace"] .sc-rule-strength').inputValue() !== 'HIGH') throw new Error('strength did not persist');
    if (await page.locator('#sc-active-policy-table tbody tr[data-check-id="cors-origin-reflection"] .sc-rule-enabled').isChecked() !== false) throw new Error('disabled active rule did not persist');
    if ((await summary(page, 'active')) !== '13 of 14 active rules enabled') throw new Error('active summary after reload wrong: ' + await summary(page, 'active'));
    // Disable all / enable all / reset defaults
    await page.locator('#sc-active-rule-disable-all').click();
    await page.waitForFunction(() => document.querySelector('#sc-active-rule-summary')?.textContent.includes('0 of 14'), null, { timeout: 8000 });
    await page.locator('#sc-active-rule-enable-all').click();
    await page.waitForFunction(() => document.querySelector('#sc-active-rule-summary')?.textContent.includes('14 of 14'), null, { timeout: 8000 });
    await page.locator('#sc-active-rule-reset').click();
    await page.waitForFunction(() => Array.from(document.querySelectorAll('#sc-active-policy-table .sc-rule-strength')).every((s) => s.value === 'DEFAULT'), null, { timeout: 8000 });
    const thrAfter = await page.locator('#sc-active-policy-table .sc-rule-threshold').evaluateAll((els) => els.map((e) => e.value));
    if (thrAfter.some((v) => v !== 'DEFAULT')) throw new Error('reset defaults should restore thresholds to DEFAULT');
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(SHOT_DIR, '76-scanner-active-policy-reset.png') });
    step('activePolicy', { rows: 14, strengthHighPersisted: 'http-trace', disabledPersisted: 'cors-origin-reflection', bulk: true, resetDefaults: true });

    // ---- narrow layout: subtabs wrap, table scrolls inside, no page overflow ----
    await page.setViewportSize({ width: 620, height: 900 });
    await page.waitForTimeout(500);
    const narrow = await page.evaluate(() => {
      const bar = document.querySelector('#scanner-subbar'); const tabs = Array.from(bar.querySelectorAll('.subtab')).map((t) => { const r = t.getBoundingClientRect(); return { left: r.left, right: r.right, top: Math.round(r.top) }; });
      return { vw: innerWidth, tabs, docOverflowX: document.documentElement.scrollWidth > innerWidth + 1, barWrap: getComputedStyle(bar).flexWrap };
    });
    for (const t of narrow.tabs) if (t.left < 0 || t.right > narrow.vw + 0.5) throw new Error('scanner subtab clipped at 620: ' + JSON.stringify(t));
    if (narrow.docOverflowX) throw new Error('scanner policy page overflows at 620px');
    await page.screenshot({ path: path.join(SHOT_DIR, '77-scanner-policy-narrow.png') });
    await page.setViewportSize({ width: 1500, height: 1000 });
    step('narrow620', { tabs: narrow.tabs.length, rows: new Set(narrow.tabs.map((t) => t.top)).size, noOverflow: true });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('SCANNER POLICY SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '78-scanner-policy-failure.png') }); } catch (_) {}
  } finally { await browser.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'scanner-policy-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
