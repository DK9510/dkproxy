// Extensions six-tab smoke + Discover sub-tabs (clone R3):
// Installed · Store (install built-in templates) · APIs · Custom scan checks · Script library ·
// Extensions settings; Discover = Getting started | Roadmap. Verifies persistence.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __dlg = require('./lib/app-dialog.cjs'); // R79 P10 in-app dialogs
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(300); }
async function extTab(page, tab) { await page.locator(`#ext-tabs .subtab[data-exttab="${tab}"]`).click(); await page.waitForTimeout(300); }
(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  await __dlg.install(page);
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'ext-tabs-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(650);

    // ---- six tabs, default Installed ----
    await nav(page, 'extensions');
    await page.waitForSelector('#ext-tabs .subtab', { timeout: 10000 });
    const tabs = (await page.locator('#ext-tabs .subtab').allInnerTexts()).map((s) => s.trim());
    const wantTabs = ['Installed', 'Store', 'APIs', 'Custom scan checks', 'Script library', 'Extensions settings'];
    if (tabs.join('|') !== wantTabs.join('|')) throw new Error('extensions tabs wrong: ' + tabs.join('|'));
    const activeTab = (await page.locator('#ext-tabs .subtab.active').innerText()).trim();
    if (activeTab !== 'Installed') throw new Error('default extensions tab should be Installed, got ' + activeTab);
    await page.waitForSelector('.ext-empty', { timeout: 8000 });
    step('sixTabs', { tabs, defaultTab: activeTab });

    // ---- Store: bundled catalogue + preview + install ----
    await extTab(page, 'store');
    await page.waitForSelector('#ext-store-grid .ext-store-card', { timeout: 8000 });
    const storeCount = await page.locator('.ext-store-card').count();
    if (storeCount < 8) throw new Error('store should list at least 8 templates, got ' + storeCount);
    if (await page.locator('.ext-store-card .badge').filter({ hasText: /^Installed$/ }).count() !== 0) throw new Error('no store item should be installed yet');
    const corsCard = page.locator('.ext-store-card[data-store-id="check-cors-wildcard"]');
    if (!(await corsCard.innerText()).includes('CORS wildcard with credentials check')) throw new Error('CORS store card missing');
    await corsCard.locator('.ext-store-preview').click();
    await page.waitForFunction(() => !document.querySelector('#ext-store-body-check-cors-wildcard')?.hidden, null, { timeout: 4000 });
    if (!(await page.locator('#ext-store-body-check-cors-wildcard').innerText()).toLowerCase().includes('access-control-allow-origin')) throw new Error('store preview body missing');
    await page.screenshot({ path: path.join(SHOT_DIR, '78-extensions-store.png') });
    await corsCard.locator('.ext-store-install').click();
    await page.waitForFunction(() => (document.querySelector('.ext-store-card[data-store-id="check-cors-wildcard"]')?.innerText || '').includes('Installed'), null, { timeout: 8000 });
    if (await page.locator('.ext-store-card[data-store-id="check-cors-wildcard"] .ext-store-install').count() !== 0) throw new Error('installed card should not offer Install again');
    step('storeInstall', { templates: storeCount, installed: 'check-cors-wildcard', preview: true });

    // ---- Installed: installed check appears, select it ----
    await extTab(page, 'installed');
    await page.waitForFunction(() => (document.querySelector('.ext-list')?.innerText || '').includes('CORS wildcard with credentials check'), null, { timeout: 6000 });
    await page.locator('.ext-item').first().click();
    await page.waitForSelector('#ext-detail', { timeout: 5000 });
    const det = await page.locator('#ext-detail').innerText();
    if (!det.includes('CORS wildcard allows credentials') || !det.includes('json')) throw new Error('installed check detail wrong: ' + det.slice(0, 200));
    if (await page.locator('#ext-enable').isChecked() !== true) throw new Error('installed entry should start enabled');
    step('installedTab', { entries: await page.locator('.ext-item').count(), detail: true, enabled: true });

    // ---- Extensions settings: default language go + autoEnable off ----
    await extTab(page, 'settings');
    await page.waitForSelector('#ext-set-language', { timeout: 5000 });
    if (!(await page.locator('.ext-runtime-note').innerText()).includes('pure Go')) throw new Error('runtime note missing');
    await page.locator('#ext-set-language').selectOption('go');
    await page.locator('#ext-set-autoenable').uncheck();
    await page.locator('#ext-set-save').click();
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('Extension settings saved'), null, { timeout: 6000 });
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(SHOT_DIR, '79-extensions-settings.png') });
    // a new entry picks up go + disabled
    await extTab(page, 'installed');
    await page.waitForSelector('#ext-new', { timeout: 5000 });
    await page.locator('#ext-new').click();
    await page.waitForSelector('#ext-name', { timeout: 5000 });
    if (await page.locator('#ext-language').inputValue() !== 'go') throw new Error('new entry should default to go language: ' + await page.locator('#ext-language').inputValue());
    await page.locator('#ext-name').fill('Go helper note');
    await page.locator('#ext-desc').fill('A Go-language script note created after changing defaults');
    await page.locator('#ext-body-text').fill('// go helper note\nfunc helper() {}');
    await page.locator('#ext-save').click();
    await page.waitForFunction(() => (document.querySelector('.ext-list')?.innerText || '').includes('Go helper note'), null, { timeout: 8000 });
    if (await page.locator('.ext-item').count() !== 2) throw new Error('expected 2 installed entries, got ' + await page.locator('.ext-item').count());
    const goItem = page.locator('.ext-item').filter({ hasText: 'Go helper note' });
    if (!(await goItem.innerText()).includes('disabled')) throw new Error('new entry should be disabled with autoEnable off: ' + await goItem.innerText());
    await goItem.click();
    await page.waitForSelector('#ext-enable', { timeout: 5000 });
    if (await page.locator('#ext-enable').isChecked() !== false) throw new Error('new entry should show disabled');
    await page.locator('#ext-enable').check();
    await page.waitForFunction(() => (document.querySelector('.ext-detail')?.innerText || '').includes('enabled'), null, { timeout: 6000 });
    step('settingsAndNew', { defaultLanguage: 'go', autoEnable: false, newEntryDisabled: true, enabledAfterToggle: true });

    // ---- Custom scan checks: only check entries; New check defaults kind=check ----
    await extTab(page, 'checks');
    await page.waitForSelector('.ext-item', { timeout: 6000 });
    const checkItems = await page.locator('.ext-item').allInnerTexts();
    if (checkItems.length !== 1 || !checkItems[0].includes('CORS wildcard with credentials check')) throw new Error('Custom scan checks should list only checks: ' + JSON.stringify(checkItems.map((s) => s.slice(0, 40))));
    if (!(await page.locator('.ext-lib-blurb').innerText()).toLowerCase().includes('json rule')) throw new Error('checks blurb missing');
    await page.locator('#ext-new').click();
    await page.waitForSelector('#ext-kind', { timeout: 5000 });
    if (await page.locator('#ext-kind').inputValue() !== 'check') throw new Error('New check should preset kind=check');
    if (await page.locator('#ext-language').inputValue() !== 'go') throw new Error('New check should use default language go');
    await page.locator('#ext-cancel').click();
    // ---- Script library: script/template entries only ----
    await extTab(page, 'scripts');
    await page.waitForSelector('.ext-item', { timeout: 6000 });
    const scriptItems = await page.locator('.ext-item').allInnerTexts();
    if (scriptItems.length !== 1 || !scriptItems[0].includes('Go helper note')) throw new Error('Script library should list the script entry: ' + JSON.stringify(scriptItems.map((s) => s.slice(0, 40))));
    if ((await page.locator('#ext-new').innerText()).trim() !== '+ New script') throw new Error('script new button label wrong');
    step('scopedTabs', { checks: checkItems.length, scripts: scriptItems.length, checkKindPreset: true });

    // ---- APIs tab: five hooks ----
    await extTab(page, 'apis');
    await page.waitForSelector('.ext-hook', { timeout: 5000 });
    if (await page.locator('.ext-hook').count() !== 5) throw new Error('APIs tab should show 5 hooks');
    const apiText = (await page.locator('.ext-apis-grid').innerText()).replace(/\s+/g, ' ');
    // R79 P25: the traffic hooks are live now — the APIs tab documents initialize(api) and marks
    // every extension point available (the placeholder wording is gone).
    for (const w of ['Extender APIs', 'onRequest', 'scanCheck', 'uiTab', 'Library entry', 'initialize(api)', 'available']) if (!apiText.includes(w)) throw new Error('APIs tab missing ' + w);
    if (/planned/i.test(apiText)) throw new Error('APIs tab still advertises a planned hook: ' + apiText.replace(/\s+/g, ' ').slice(0, 240));
    step('apisTab', { hooks: 5, runtime: 'pure Go' });

    // ---- Discover: Getting started | Roadmap subtabs ----
    await nav(page, 'discover');
    await page.waitForSelector('#discover-tabs .subtab', { timeout: 8000 });
    const dTabs = (await page.locator('#discover-tabs .subtab').allInnerTexts()).map((s) => s.trim());
    if (dTabs.join('|') !== 'Getting started|Roadmap') throw new Error('discover tabs wrong: ' + dTabs.join('|'));
    if ((await page.locator('#discover-tabs .subtab.active').innerText()).trim() !== 'Getting started') throw new Error('discover should open on Getting started');
    if (!(await page.locator('.os-hero').isVisible())) throw new Error('hero should be visible on Getting started');
    if (await page.locator('#ds-roadmap').isVisible()) throw new Error('roadmap pane should be hidden on Getting started');
    // R79 P5: the Scanner tab is gone, so its Discover tool card is gone too (13 cards).
    if (await page.locator('.os-cards .os-card').count() < 13) throw new Error('tool cards should stay on Getting started');
    if ((await page.locator('.os-cards .os-card').allInnerTexts()).some((t) => /^Scanner/.test(t.trim()))) throw new Error('the Scanner tool card should be gone');
    await page.locator('#discover-tabs .subtab[data-dstab="roadmap"]').click();
    await page.waitForTimeout(300);
    if (await page.locator('.os-hero').isVisible()) throw new Error('hero should be hidden on Roadmap');
    if (!(await page.locator('#ds-roadmap').isVisible())) throw new Error('roadmap pane should be visible');
    const roadText = (await page.locator('#ds-roadmap').innerText()).replace(/\s+/g, ' ');
    for (const w of ['In this build', 'Full tool set', 'Next / not yet cloned', 'Scanner rule policy']) if (!roadText.includes(w)) throw new Error('roadmap missing ' + w + ': ' + roadText.slice(0, 200));
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(SHOT_DIR, '80-discover-roadmap.png') });
    await page.locator('#discover-tabs .subtab[data-dstab="started"]').click();
    await page.waitForTimeout(300);
    if (!(await page.locator('.os-hero').isVisible()) || await page.locator('#ds-roadmap').isVisible()) throw new Error('switching back to Getting started failed');
    step('discoverTabs', { tabs: dTabs, cards: await page.locator('.os-cards .os-card').count(), roadmap: ['In this build', 'Next / not yet cloned'] });

    // ---- reload persistence: Store installed, entries, settings, Discover default ----
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#nav-tabs', { timeout: 12000 });
    await nav(page, 'extensions');
    await page.waitForSelector('#ext-tabs .subtab', { timeout: 8000 });
    if ((await page.locator('#ext-tabs .subtab.active').innerText()).trim() !== 'Installed') throw new Error('after reload extensions should open on Installed');
    await page.waitForFunction(() => document.querySelectorAll('.ext-item').length === 2, null, { timeout: 8000 });
    await extTab(page, 'store');
    await page.waitForFunction(() => (document.querySelector('.ext-store-card[data-store-id="check-cors-wildcard"]')?.innerText || '').includes('Installed'), null, { timeout: 6000 });
    await extTab(page, 'settings');
    await page.waitForSelector('#ext-set-language', { timeout: 5000 });
    if (await page.locator('#ext-set-language').inputValue() !== 'go' || await page.locator('#ext-set-autoenable').isChecked() !== false) throw new Error('extensions settings did not persist');
    await nav(page, 'discover');
    await page.waitForSelector('#discover-tabs .subtab', { timeout: 8000 });
    if ((await page.locator('#discover-tabs .subtab.active').innerText()).trim() !== 'Getting started') throw new Error('discover should default to Getting started after reload');
    step('reloadPersistence', { installedEntryPersisted: true, storeInstalledPersisted: true, settingsPersisted: 'go / autoEnable off', discoverDefault: 'Getting started' });

    // ---- narrow: six extension subtabs wrap; no horizontal overflow ----
    await nav(page, 'extensions');
    await page.setViewportSize({ width: 620, height: 900 });
    await page.waitForTimeout(450);
    const narrow = await page.evaluate(() => {
      const bar = document.querySelector('#ext-tabs');
      const tabs = Array.from(bar.querySelectorAll('.subtab')).map((t) => { const r = t.getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top) }; });
      return { vw: innerWidth, tabs, rows: new Set(tabs.map((t) => t.top)).size, docOverflowX: document.documentElement.scrollWidth > innerWidth + 1, wrap: getComputedStyle(bar).flexWrap };
    });
    for (const t of narrow.tabs) if (t.left < 0 || t.right > narrow.vw + 0.5) throw new Error('extension subtab clipped at 620: ' + JSON.stringify(t));
    if (narrow.docOverflowX) throw new Error('extensions page overflows at 620px');
    await page.setViewportSize({ width: 1500, height: 1000 });
    step('narrow620', { tabs: narrow.tabs.length, rows: narrow.rows, noOverflow: true });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('EXTENSIONS TABS SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '81-extensions-tabs-failure.png') }); } catch (_) {}
  } finally { await browser.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'extensions-tabs-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
