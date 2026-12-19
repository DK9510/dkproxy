// R76 smoke (new feature only) - Wave B B2: Settings navigation filter.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('OK ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(300); }
async function visibleNav(page) { return page.locator('#settings-nav-list .snav').evaluateAll((els) => els.filter((e) => e.style.display !== 'none').map((e) => e.textContent.trim())); }
async function visibleGroups(page) { return page.locator('#settings-nav-list .settings-group').evaluateAll((els) => els.filter((e) => e.style.display !== 'none').map((e) => e.textContent.trim())); }
(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  const page = await context.newPage();
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'r76-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(700);
    await nav(page, 'settings');
    await page.waitForSelector('#settings-nav-filter', { timeout: 8000 });
    await page.waitForSelector('#set-theme', { timeout: 6000 });
    const all = await visibleNav(page);
    if (all.length < 15) throw new Error('expected the full settings nav, got ' + all.length + ': ' + JSON.stringify(all));
    if (!(await page.locator('#settings-nav-empty').isHidden())) throw new Error('empty state should be hidden initially');
    if (!(await page.locator('#settings-nav-clear').isHidden())) throw new Error('Clear button should be hidden with an empty filter');
    step('filterBoxPresent', { navItems: all.length });

    // ===== 1. Filter "backup" narrows to Automatic backup (Project group only) =====
    await page.locator('#settings-nav-filter').fill('backup');
    await page.waitForTimeout(300);
    let vis = await visibleNav(page);
    let grp = await visibleGroups(page);
    if (JSON.stringify(vis) !== JSON.stringify(['Automatic backup'])) throw new Error('filter "backup" should leave only Automatic backup: ' + JSON.stringify(vis));
    if (JSON.stringify(grp) !== JSON.stringify(['Project'])) throw new Error('only the Project group should stay visible: ' + JSON.stringify(grp));
    if (await page.locator('#settings-nav-clear').isHidden()) throw new Error('Clear button should be visible when a filter is active');
    if (!(await page.locator('#settings-nav-empty').isHidden())) throw new Error('empty state should be hidden when there are matches');
    await page.screenshot({ path: path.join(SHOT_DIR, 'r76-settings-nav-filter.png') });
    step('filterBackup', { visible: vis, groups: grp, clearVisible: true });

    // ===== 2. Click the filtered page (Automatic backup) =====
    await page.locator('#settings-nav-list .snav', { hasText: 'Automatic backup' }).click();
    await page.waitForSelector('#backup-now', { timeout: 7000 });
    if ((await page.locator('#settings-nav-filter').inputValue()) !== '') throw new Error('filter should reset after navigating');
    step('navigateFilteredPage', { page: 'Automatic backup', heading: await page.locator('.settings-card h3').first().innerText() });

    // ===== 3. No matches -> empty state, Clear restores =====
    await page.locator('#settings-nav-filter').fill('zzzz');
    await page.waitForTimeout(300);
    vis = await visibleNav(page);
    grp = await visibleGroups(page);
    if (vis.length !== 0 || grp.length !== 0) throw new Error('no-match filter should hide all items and groups: ' + JSON.stringify({ vis, grp }));
    if (await page.locator('#settings-nav-empty').isHidden()) throw new Error('empty state should be visible with no matches');
    const emptyTxt = (await page.locator('#settings-nav-empty').innerText()).trim();
    await page.locator('#settings-nav-clear').click();
    await page.waitForTimeout(300);
    vis = await visibleNav(page);
    if (vis.length !== all.length) throw new Error('Clear should restore the full nav: ' + vis.length + ' vs ' + all.length);
    if ((await page.locator('#settings-nav-filter').inputValue()) !== '') throw new Error('Clear should empty the filter input');
    if (!(await page.locator('#settings-nav-empty').isHidden())) throw new Error('empty state should hide after Clear');
    step('noMatchesAndClear', { emptyText: emptyTxt.slice(0, 60), restored: vis.length });

    // ===== 4. Group-name match ("network" shows its 4 pages) + Esc clears =====
    await page.locator('#settings-nav-filter').fill('network');
    await page.waitForTimeout(300);
    vis = await visibleNav(page);
    grp = await visibleGroups(page);
    if (JSON.stringify(vis) !== JSON.stringify(['Connections', 'DNS', 'TLS', 'HTTP'])) throw new Error('filter "network" should show the 4 Network pages: ' + JSON.stringify(vis));
    if (JSON.stringify(grp) !== JSON.stringify(['Network'])) throw new Error('only Network group should show: ' + JSON.stringify(grp));
    await page.locator('#settings-nav-filter').press('Escape');
    await page.waitForTimeout(250);
    if ((await page.locator('#settings-nav-filter').inputValue()) !== '') throw new Error('Escape should clear the filter input');
    vis = await visibleNav(page);
    if (vis.length !== all.length) throw new Error('Escape should restore the full nav');
    step('groupMatchAndEscape', { networkGroup: ['Connections', 'DNS', 'TLS', 'HTTP'], escapeRestored: vis.length });

    // ===== 5. Filter "tls" -> open TLS page -> page intact; hotkeys page still opens =====
    await page.locator('#settings-nav-filter').fill('tls');
    await page.waitForTimeout(300);
    vis = await visibleNav(page);
    if (JSON.stringify(vis) !== JSON.stringify(['TLS'])) throw new Error('filter "tls" should leave TLS: ' + JSON.stringify(vis));
    await page.locator('#settings-nav-list .snav', { hasText: 'TLS' }).click();
    await page.waitForSelector('#set-tls-min', { timeout: 7000 });
    if (await page.locator('#client-cert-rules').count() !== 1) throw new Error('TLS page should still render its controls after navigation');
    await page.locator('#settings-nav-list .snav', { hasText: 'Hotkeys' }).click();
    await page.waitForTimeout(500);
    if (!(await page.locator('.settings-side').innerText()).includes('Hotkeys')) throw new Error('Hotkeys page should still open after filter changes');
    step('openTlsAndHotkeys', { tlsControls: true, hotkeysOpened: true });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R76 SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r76-failure.png') }); } catch (_) {}
  } finally { await context.close(); await browser.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'r76-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
