// R79 P10 smoke — dkproxy's own dialogs replace every window.prompt / confirm / alert.
//
// The browser's native boxes render as "127.0.0.1:59270 says …" popups, which look like an injected
// alert. This smoke proves (a) NO native dialog is raised anywhere on the exercised paths, and
// (b) each dialog is the app's own Burp-style card (#app-dialog-overlay): titled, with the action's
// name, the pre-filled field where one belongs, Cancel / Confirm on the footer, Escape = cancel,
// Enter = confirm, and that Cancel leaves the data alone while Confirm performs the action.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __dlg = require('./lib/app-dialog.cjs'); // R79 P10 in-app dialogs
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [], nativeDialogs: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }

(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
  // Any native browser dialog would be recorded here and fail the smoke at the end.
  page.on('dialog', async (d) => { results.nativeDialogs.push(d.type() + ': ' + d.message()); try { await d.dismiss(); } catch (_) {} });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') results.errors.push('console: ' + m.text()); });
  await __dlg.install(page, null); // nothing auto-answers: this smoke drives every card itself
  const projectName = 'rpdlg-' + Date.now();
  const cardOpen = () => page.waitForFunction(() => { const ov = document.querySelector('#app-dialog-overlay'); return !!ov && !ov.hidden; }, null, { timeout: 6000 });
  const cardClosed = () => page.waitForFunction(() => { const ov = document.querySelector('#app-dialog-overlay'); return !ov || ov.hidden; }, null, { timeout: 6000 });

  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(500);
    await page.locator('#nav-tabs .nav-tab[data-tab="repeater"]').click();
    await page.waitForSelector('#rp-toolbar', { timeout: 10000 });

    // ---- 1. prompt: rename a Repeater tab (title, label, pre-filled value, buttons) ----
    const openTabRename = async () => {
      await page.locator('#repeater-tabs .rtab').first().click({ button: 'right' });
      await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 5000 });
      await page.locator('#ctx-menu button[data-act="rename"]').click();
      await cardOpen();
      return await __dlg.text(page);
    };
    const card = await openTabRename();
    if (card.title !== 'Rename tab') throw new Error('prompt title wrong: ' + JSON.stringify(card));
    if (card.label !== 'Tab title' || !card.inputVisible) throw new Error('prompt field wrong: ' + JSON.stringify(card));
    if (!card.input) throw new Error('prompt did not pre-fill the current tab title: ' + JSON.stringify(card));
    if (card.cancel !== 'Cancel' || card.ok !== 'Rename') throw new Error('prompt buttons wrong: ' + JSON.stringify(card));
    const style = await page.evaluate(() => {
      const c = document.querySelector('.app-dialog');
      const cs = getComputedStyle(c);
      const r = c.getBoundingClientRect();
      const ctl = getComputedStyle(document.documentElement).getPropertyValue('--ctl-border').trim();
      return { border: cs.borderTopColor, ctl, z: Number(cs.zIndex || 0), overlayZ: getComputedStyle(document.querySelector('#app-dialog-overlay')).zIndex,
        centred: Math.abs((r.left + r.right) / 2 - window.innerWidth / 2) < 4 && Math.abs((r.top + r.bottom) / 2 - window.innerHeight / 2) < 40,
        shadow: cs.boxShadow !== 'none', titleWeight: getComputedStyle(document.querySelector('#app-dialog-title')).fontWeight };
    });
    if (!style.centred) throw new Error('dialog card is not centred: ' + JSON.stringify(style));
    if (Number(style.overlayZ) < 100) throw new Error('dialog overlay z-index too low: ' + JSON.stringify(style));
    step('promptCard', { card, style });
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79-app-dialog-rename.png') });

    // Cancel leaves the tab name untouched
    await page.locator('#app-dialog-cancel').click();
    await cardClosed();
    const tabTitle = async () => (await page.locator('#repeater-tabs .rtab').first().innerText()).replace(/\s*×\s*$/, '').trim();
    const before = await tabTitle();
    const again = await openTabRename();
    if (again.title !== 'Rename tab') throw new Error('second prompt title wrong');
    await page.locator('#app-dialog-input').fill('   ');
    await page.locator('#app-dialog-cancel').click();
    await cardClosed();
    if ((await tabTitle()) !== before) throw new Error('Cancel changed the tab title: ' + (await tabTitle()));
    step('promptCancel', { title: before });

    // Enter confirms, with the typed value
    const third = await openTabRename();
    if (!third.input) throw new Error('pre-fill missing on the third open');
    await page.locator('#app-dialog-input').fill('Checkout flow');
    await page.locator('#app-dialog-input').press('Enter');
    await cardClosed();
    await page.waitForFunction(() => [...document.querySelectorAll('#repeater-tabs .rtab')].some((e) => e.innerText.includes('Checkout flow')), null, { timeout: 6000 });
    step('promptConfirmEnter', { title: await tabTitle() });

    // Escape cancels without changing anything
    const fourth = await openTabRename();
    if (fourth.title !== 'Rename tab') throw new Error('fourth prompt title wrong');
    await page.locator('#app-dialog-input').fill('Should not apply');
    await page.keyboard.press('Escape');
    await cardClosed();
    if ((await tabTitle()) !== 'Checkout flow') throw new Error('Escape applied the rename: ' + (await tabTitle()));
    step('promptEscape', { title: await tabTitle() });

    // ---- 2. confirm: Clear HTTP history (title from the action, Cancel is safe, Confirm acts) ----
    await page.locator('#nav-tabs .nav-tab[data-tab="proxy"]').click();
    await page.waitForSelector('#view .subtab[data-sub="history"]', { timeout: 8000 });
    await page.locator('#view .subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-clear', { timeout: 8000 });
    await page.locator('#history-clear').click();
    await cardOpen();
    const c1 = await __dlg.text(page);
    if (c1.title !== 'Clear HTTP history') throw new Error('confirm title wrong: ' + JSON.stringify(c1));
    if (!/Clear all captured flows/.test(c1.message)) throw new Error('confirm message wrong: ' + JSON.stringify(c1));
    if (c1.inputVisible) throw new Error('a confirm dialog must not show a text field: ' + JSON.stringify(c1));
    if (c1.cancel !== 'Cancel' || c1.ok !== 'Clear') throw new Error('confirm buttons wrong: ' + JSON.stringify(c1));
    step('confirmCard', { card: c1 });
    await page.locator('#app-dialog-cancel').click();
    await cardClosed();
    if (/Flows cleared/.test(await page.locator('#toast').innerText())) throw new Error('Cancel still cleared the flows');
    await page.locator('#history-clear').click();
    await cardOpen();
    await page.locator('#app-dialog-ok').click();
    await cardClosed();
    await page.waitForFunction(() => /Flows cleared/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 6000 });
    step('confirmActs', { toast: 'Flows cleared' });

    // ---- 3. alert: About dkproxy (single Close button, no field) ----
    await page.evaluate(() => window.dkproxyMenuAction('ui:about'));
    const about = await __dlg.waitOpen(page);
    if (about.title !== 'About dkproxy') throw new Error('about title wrong: ' + JSON.stringify(about));
    if (!about.message.includes('dkproxy 0.2.3')) throw new Error('about message wrong: ' + about.message.slice(0, 60));
    if (about.inputVisible) throw new Error('an alert must not show a text field');
    if (about.cancel !== '' || about.ok !== 'Close') throw new Error('alert buttons wrong: ' + JSON.stringify(about));
    await page.locator('#app-dialog-ok').click();
    await cardClosed();
    step('alertCard', { card: about });

    // ---- 4. no native dialog was raised anywhere on these paths ----
    if (results.nativeDialogs.length) throw new Error('native browser dialogs fired: ' + JSON.stringify(results.nativeDialogs));
    step('noNativeDialogs', { nativeDialogs: results.nativeDialogs.length });

    const failed = results.errors.length;
    fs.writeFileSync(path.join(SHOT_DIR, 'app-dialogs-smoke-result.json'), JSON.stringify(results, null, 2));
    console.log('APP DIALOGS SMOKE ' + (failed ? 'FAILED' : 'PASSED') + ' (' + Object.keys(results.steps).length + ' steps)');
    console.log('RESULT_JSON=' + JSON.stringify({ ok: failed === 0, steps: Object.keys(results.steps), errors: results.errors }));
    await browser.close();
    process.exit(failed ? 1 : 0);
  } catch (e) {
    console.error('APP DIALOGS SMOKE FAILED:', e.message);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r79-app-dialog-failure.png') }); } catch (_) {}
    console.log('RESULT_JSON=' + JSON.stringify({ ok: false, failure: e.message, steps: Object.keys(results.steps), errors: results.errors, nativeDialogs: results.nativeDialogs }));
    await browser.close().catch(() => {});
    process.exit(1);
  }
})();
