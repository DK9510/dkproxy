// R78 B2 smoke (new feature only) — Settings → Save / load settings → Configuration library.
//   built-in rows seeded + read-only (no Delete button), create user entry, duplicate-name refusal,
//   apply mutates project settings, export -> import (rename conflict), delete, persistence.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('OK ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(300); }
async function openPage(page, id) { await page.locator(`.settings-side [data-settings-page="${id}"]`).click(); await page.waitForTimeout(350); }
const rowCount = (page) => page.locator('#config-library-table tbody tr').count();

(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  const page = await context.newPage();
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() !== 'error') return; const t = m.text(); if (/Failed to load resource/.test(t) && /422/.test(t)) return; results.errors.push('console: ' + t); console.error('console error:', t); });
  const projectName = 'r78b2-' + Date.now();
  const entryName = 'smoke-preset-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(500);

    await nav(page, 'settings');
    await page.waitForSelector('.settings-side [data-settings-page="manage-settings"]', { timeout: 8000 });
    await openPage(page, 'manage-settings');
    await page.waitForSelector('#config-library-table', { timeout: 8000 });

    // 1) built-ins seeded and read-only
    const rows = await rowCount(page);
    const builtinRows = await page.locator('#config-library-table tbody tr[data-cfg-source="builtin"]').count();
    if (builtinRows < 4) throw new Error('expected seeded built-ins, got ' + builtinRows + ' of ' + rows);
    const builtinDeletes = await page.locator('#config-library-table tbody tr[data-cfg-source="builtin"] [data-cfg-delete]').count();
    if (builtinDeletes !== 0) throw new Error('built-in rows must not offer a Delete button');
    const userRowsBefore = await page.locator('#config-library-table tbody tr[data-cfg-source="user"]').count();
    step('builtinsSeededReadOnly', { rows, builtinRows, builtinDeletes, userRowsBefore });

    // 2) create a user entry
    await page.locator('#cfg-name').fill(entryName);
    await page.locator('#cfg-category').selectOption('logger-preset');
    await page.locator('#cfg-payload').fill(`{"name":"${entryName}","mode":"http","method":"PATCH"}`);
    await page.locator('#cfg-save').click();
    await page.waitForFunction((n) => [...document.querySelectorAll('#config-library-table tbody tr')].some((tr) => tr.innerText.includes(n)), entryName, { timeout: 8000 });
    const userRows = await page.locator('#config-library-table tbody tr[data-cfg-source="user"]').count();
    if (userRows !== userRowsBefore + 1) throw new Error('new entry did not appear');
    const newRow = page.locator('#config-library-table tbody tr').filter({ hasText: entryName }).first();
    if (!(await newRow.locator('[data-cfg-delete]').count())) throw new Error('user row should offer Delete');
    step('userEntryCreated', { userRows, status: (await page.locator('#cfg-status').innerText()).slice(0, 60) });

    // 3) duplicate name refused
    await page.locator('#cfg-name').fill(entryName);
    await page.locator('#cfg-category').selectOption('logger-preset');
    await page.locator('#cfg-payload').fill('{"name":"dup"}');
    await page.locator('#cfg-save').click();
    await page.waitForFunction(() => /already exists/i.test(document.querySelector('#cfg-status')?.textContent || ''), null, { timeout: 6000 });
    step('duplicateRefused', { status: (await page.locator('#cfg-status').innerText()).slice(0, 80) });

    // 4) apply a built-in project-settings entry -> the real intercept switch turns off
    // Turn interception on first, through the same UI a user would use.
    await nav(page, 'proxy');
    await page.waitForSelector('#ic-req', { timeout: 8000 });
    if (!(await page.locator('#ic-req').isChecked())) { await page.locator('#ic-req').check(); await page.waitForTimeout(700); }
    const onBefore = await page.locator('#ic-req').isChecked();
    if (!onBefore) throw new Error('could not turn request interception on before the apply check');

    await nav(page, 'settings');
    await page.waitForSelector('.settings-side [data-settings-page="manage-settings"]', { timeout: 8000 });
    await openPage(page, 'manage-settings');
    await page.waitForSelector('#config-library-table', { timeout: 8000 });
    const projectRow = page.locator('#config-library-table tbody tr').filter({ hasText: 'project-settings' }).filter({ hasText: 'Stop intercepting traffic' }).first();
    if (!(await projectRow.count())) throw new Error('built-in project-settings entry not found');
    await projectRow.locator('[data-cfg-apply]').click();
    await page.waitForFunction(() => /Applied/i.test(document.querySelector('#cfg-status')?.textContent || ''), null, { timeout: 8000 });

    await nav(page, 'proxy');
    await page.waitForSelector('#ic-req', { timeout: 8000 });
    const onAfter = await page.locator('#ic-req').isChecked();
    if (onAfter) throw new Error('apply did not clear request interception in the UI');
    step('applyMutatesSettings', { interceptOnBefore: onBefore, interceptOnAfter: onAfter });

    // back to the library for the remaining checks
    await nav(page, 'settings');
    await page.waitForSelector('.settings-side [data-settings-page="manage-settings"]', { timeout: 8000 });
    await openPage(page, 'manage-settings');
    await page.waitForSelector('#config-library-table', { timeout: 8000 });

    // 5) export -> envelope in the payload box
    await newRow.locator('[data-cfg-export]').click();
    await page.waitForFunction(() => /"version"/.test(document.querySelector('#cfg-payload')?.value || ''), null, { timeout: 6000 });
    const exported = await page.locator('#cfg-payload').inputValue();
    const env = JSON.parse(exported);
    if (env.version !== 1 || env.name !== entryName || env.category !== 'logger-preset') throw new Error('bad export envelope: ' + exported.slice(0, 120));
    step('exportedEnvelope', { version: env.version, name: env.name, category: env.category });

    // 6) import the same envelope with conflict=rename -> a second row appears
    await page.locator('#cfg-conflict').selectOption('rename');
    await page.locator('#cfg-payload').fill(exported);
    await page.locator('#cfg-import').click();
    await page.waitForFunction((n) => [...document.querySelectorAll('#config-library-table tbody tr')].some((tr) => tr.innerText.includes(n + ' (2)')), entryName, { timeout: 8000 });
    step('importRename', { status: (await page.locator('#cfg-status').innerText()).slice(0, 80) });

    // 7) import a bad envelope -> refused, nothing new
    await page.locator('#cfg-payload').fill('{"version":99,"name":"bad","category":"logger-preset","payload":"{}"}');
    await page.locator('#cfg-import').click();
    await page.waitForFunction(() => /version/i.test(document.querySelector('#cfg-status')?.textContent || ''), null, { timeout: 6000 });
    step('badImportRefused', { status: (await page.locator('#cfg-status').innerText()).slice(0, 80) });

    // 8) reload: the user entries survive
    const beforeReload = await page.locator('#config-library-table tbody tr[data-cfg-source="user"]').count();
    await page.reload({ waitUntil: 'networkidle' });
    await nav(page, 'settings');
    await page.waitForSelector('.settings-side [data-settings-page="manage-settings"]', { timeout: 8000 });
    await openPage(page, 'manage-settings');
    await page.waitForSelector('#config-library-table', { timeout: 8000 });
    const afterReload = await page.locator('#config-library-table tbody tr[data-cfg-source="user"]').count();
    if (afterReload < beforeReload) throw new Error(`user entries lost on reload: ${beforeReload} -> ${afterReload}`);
    step('survivesReload', { beforeReload, afterReload });

    // 9) delete the user entries we created
    for (const name of [entryName, entryName + ' (2)']) {
      const r = page.locator('#config-library-table tbody tr').filter({ hasText: name }).first();
      if (await r.count()) { await r.locator('[data-cfg-delete]').click(); await page.waitForTimeout(600); }
    }
    const userRowsAfter = await page.locator('#config-library-table tbody tr[data-cfg-source="user"]').count();
    if (userRowsAfter >= afterReload) throw new Error('delete did not remove the user entries');
    step('deleted', { userRowsAfter });
    await page.screenshot({ path: path.join(SHOT_DIR, 'r78-config-library.png') });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R78B2 SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r78b2-failure.png') }); } catch (_) {}
  } finally {
    await context.close(); await browser.close();
  }
  fs.writeFileSync(path.join(SHOT_DIR, 'r78b2-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
