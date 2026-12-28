// R79 P34 — settings autosave. Every settings surface saves itself as the change happens: the
// "Save settings" button is gone from the Settings workspace (all pages), from Proxys Match and
// replace rules page, from Extensions -> Settings and from the Burp Collaborator server panel.
// This smoke asserts the buttons are absent, that a change writes itself (status line + reload) and
// that the rule-table and dialog-free surfaces behave the same way.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const mrh = require('./lib/matchreplace.cjs');
const auto = require('./lib/settings-autosave.cjs');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('\u2713 ' + n + ': ' + JSON.stringify(v)); }
const tidy = (t) => String(t || '').replace(/\s+/g, ' ').trim();
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(250); }
async function openSettings(page) { await nav(page, 'settings'); await page.waitForSelector('.settings-side .snav', { timeout: 10000 }); }
async function openPage(page, id) {
  await openSettings(page);
  await page.locator(`.settings-side [data-settings-page="${id}"]`).click();
  await page.waitForFunction((p) => document.querySelector(`.settings-card[data-settings-page-active="${p}"]`) || document.querySelector(`#view .settings-page-${p}`), id, { timeout: 10000 });
  await page.waitForTimeout(200);
}
const state = (page) => page.evaluate(() => ({
  seq: Number(document.body.dataset.settingsSeq || '0'),
  dirty: document.body.dataset.settingsDirty || '0',
  status: (document.querySelector('#settings-save-status')?.textContent || '').trim(),
  saveBtn: !!document.querySelector('#btn-save-settings'),
}));
(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1480, height: 980 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'settings-autosave-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(400);

    // ---- 1) every Settings page: no Save settings button, an autosave status line instead ----
    await openSettings(page);
    const pages = await page.evaluate(() => Array.from(document.querySelectorAll('.settings-side .snav')).map((n) => n.dataset.settingsPage));
    if (pages.length < 18) throw new Error('settings nav looks short: ' + JSON.stringify(pages));
    const walked = [];
    for (const id of pages) {
      await page.locator(`.settings-side [data-settings-page="${id}"]`).click();
      await page.waitForTimeout(140);
      const st = await page.evaluate(() => ({
        save: !!document.querySelector('#btn-save-settings, #mr-save, #ext-set-save, #bc-save'),
        saveLabel: Array.from(document.querySelectorAll('.settings-card button, #view button')).map((b) => b.textContent.trim()).filter((t) => /^save settings$/i.test(t)),
        bar: (document.querySelector('#settings-save-status')?.textContent || '').trim(),
      }));
      if (st.save || st.saveLabel.length) throw new Error(`page ${id} still has a Save settings control: ` + JSON.stringify(st));
      walked.push(id + ':' + (st.bar ? 'status' : '\u2014'));
    }
    step('noSaveButtonOnEverySettingsPage', { pages: pages.length, walked });

    // ---- 2) a change writes itself: status line + sequence counter, then survives a reload ----
    await openPage(page, 'display');
    const before = await state(page);
    await page.locator('#set-table-zebra').uncheck();
    await auto.saved(page);
    const after = await state(page);
    if (!/^Saved \d/.test(after.status)) throw new Error('display page did not autosave: ' + JSON.stringify(after));
    if (after.seq <= before.seq) throw new Error(`settings sequence did not advance (${before.seq} -> ${after.seq})`);
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79-p34-settings-autosave.png') });
    step('displayAutosave', { status: after.status, seq: [before.seq, after.seq] });

    // ---- 3) three more pages, all without any Save click ----
    await openPage(page, 'project-logging');
    await page.locator('#set-logger-max-flows').fill('777');
    await auto.saved(page);
    await openPage(page, 'repeater-tools');
    await page.locator('#set-repeater-cookiejar').uncheck();
    await auto.saved(page);
    await openPage(page, 'display');
    await page.locator('#set-ui-font-size').selectOption('13');
    await auto.saved(page);
    const seqAfter = (await state(page)).seq;
    step('threePagesAutosave', { seqAfter });

    // reload: every one of those four values must still be there, with no save click in between
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(400);
    await openPage(page, 'display');
    const zebra = await page.locator('#set-table-zebra').isChecked();
    await openPage(page, 'project-logging');
    const maxFlows = await page.locator('#set-logger-max-flows').inputValue();
    await openPage(page, 'repeater-tools');
    const cookiejar = await page.locator('#set-repeater-cookiejar').isChecked();
    await openPage(page, 'display');
    const uiFont = await page.locator('#set-ui-font-size').inputValue();
    if (zebra !== false) throw new Error('table zebra did not persist (still checked)');
    if (maxFlows !== '777') throw new Error('logger max flows did not persist: ' + maxFlows);
    if (cookiejar !== false) throw new Error('repeater cookie jar did not persist: ' + cookiejar);
    if (uiFont !== '13') throw new Error('ui font size did not persist: ' + uiFont);
    step('persistedWithoutSaveClick', { zebra, maxFlows, cookiejar, uiFont });

    // restore the two that would change the rest of the run's look / logging cap
    await page.locator('#set-ui-font-size').selectOption('12');
    await auto.saved(page);
    await page.locator('#set-table-zebra').check();
    await auto.saved(page);

    // ---- 4) Proxy -> Match and replace: no Save rules button, the rules page saves itself ----
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="matchreplace"]').click();
    await page.waitForSelector('#mr-add', { timeout: 10000 });
    const mrShape = await page.evaluate(() => ({
      save: !!document.querySelector('#mr-save'),
      status: (document.querySelector('#mr-status')?.textContent || '').trim(),
      revert: !!document.querySelector('#mr-revert'),
    }));
    if (mrShape.save) throw new Error('Match and replace still has a Save rules button');
    if (!mrShape.revert) throw new Error('Revert changes should stay on Match and replace');
    // R79 P61 — the rule is created through the dialog; the Enabled toggle stays inline in the list.
    await mrh.addRule(page, { kind: 'request_header', mode: 'regex', pattern: '^X-Autosave: 1$', replacement: 'X-Autosave: 2' });
    await page.locator('#mr-http-table .mr-enabled').first().uncheck();
    await page.locator('#mr-http-table .mr-enabled').first().check();
    await auto.mrSaved(page);
    const mrStatus = tidy(await page.locator('#mr-status').innerText());
    if (!/^Saved /.test(mrStatus)) throw new Error('match and replace did not autosave: ' + mrStatus);
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(400);
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="matchreplace"]').click();
    await page.waitForSelector('#mr-http-table tbody tr[data-idx]', { timeout: 10000 });
    const mrSaved = (await mrh.ruleCol(page, 'http', 'Match'))[0];
    if (mrSaved !== '^X-Autosave: 1$') throw new Error('the autosaved match-replace rule did not persist: ' + mrSaved);
    // clean the fixture rule up again: select it, then Remove
    await page.locator('#mr-http-table tbody tr[data-idx]').first().click();
    await page.locator('#mr-remove').click();
    await auto.mrSaved(page);
    step('matchReplaceAutosave', { ...mrShape, status: mrStatus, savedPattern: mrSaved });

    // ---- 5) Extensions -> Settings: no Save settings button, autosaves on change ----
    await nav(page, 'extensions');
    await page.waitForSelector('#ext-tabs .subtab', { timeout: 10000 });
    await page.locator('#ext-tabs .subtab[data-exttab="settings"]').click();
    await page.waitForSelector('#ext-set-language', { timeout: 8000 });
    if (await page.locator('#ext-set-save').count()) throw new Error('Extensions settings still has a Save settings button');
    await page.locator('#ext-set-language').selectOption('go');
    await auto.extSaved(page);
    const extStatus = tidy(await page.locator('#ext-set-status').innerText());
    if (!/^Saved /.test(extStatus)) throw new Error('extensions settings did not autosave: ' + extStatus);
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(400);
    await nav(page, 'extensions');
    await page.waitForSelector('#ext-tabs .subtab', { timeout: 10000 });
    await page.locator('#ext-tabs .subtab[data-exttab="settings"]').click();
    await page.waitForSelector('#ext-set-language', { timeout: 8000 });
    const extLang = await page.locator('#ext-set-language').inputValue();
    if (extLang !== 'go') throw new Error('extensions language did not persist: ' + extLang);
    await page.locator('#ext-set-language').selectOption('javascript');
    await auto.extSaved(page);
    step('extensionsSettingsAutosave', { status: extStatus, lang: extLang });

    // ---- 6) Collaborator: no Save settings button on the Burp Collaborator server panel ----
    await nav(page, 'collaborator');
    await page.waitForSelector('#collab-tabstrip', { timeout: 10000 });
    await page.locator('.collab-ctab-main').click();
    await page.waitForSelector('#collab-is', { timeout: 8000 });
    await page.waitForSelector('#bc-poll', { timeout: 10000 });
    if (await page.locator('#bc-save').count()) throw new Error('the Burp Collaborator panel still has a Save settings button');
    await page.locator('#bc-poll').fill('9');
    await auto.bcSaved(page);
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(400);
    await nav(page, 'collaborator');
    await page.waitForSelector('#collab-tabstrip', { timeout: 10000 });
    await page.locator('.collab-ctab-main').click();
    await page.waitForSelector('#bc-poll', { timeout: 10000 });
    const bcPoll = await page.locator('#bc-poll').inputValue();
    if (bcPoll !== '9') throw new Error('collaborator poll interval did not persist: ' + bcPoll);
    step('collaboratorAutosave', { pollInterval: bcPoll });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('SETTINGS AUTOSAVE SMOKE FAILED:', results.failure);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r79-p34-autosave-failure.png') }); } catch (_) {}
  } finally { await browser.close(); }
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
