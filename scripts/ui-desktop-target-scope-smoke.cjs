// R79 P23 — Target → Scope page in Burp's shape: "Target scope" heading + description,
// "Use advanced scope control", the Include in scope / Exclude from scope tables
// (Enabled | Protocol | Host / IP range | Port | File) with Add / Edit / Remove / Paste URL / Load …,
// and the "Add URL to include in scope" dialog (Protocol / Host or IP range / Port / File).
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __dlg = require('./lib/app-dialog.cjs');
const fs = require('fs');
const os = require('os');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
const tidy = (t) => String(t || '').replace(/\s+/g, ' ').trim();
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(250); }
async function openScope(page) {
  await nav(page, 'target');
  await page.locator('.subtab[data-tsub="scope"]').click();
  await page.waitForSelector('#scope-include-table', { timeout: 8000 });
}
const rowsOf = (page, kind) => page.evaluate((k) => Array.from(document.querySelectorAll(`#scope-${k}-table tbody tr.scope-row`)).map((tr) => ({
  en: !!tr.querySelector('input.scope-enabled')?.checked,
  cells: Array.from(tr.querySelectorAll('td')).slice(1).map((td) => td.textContent.trim()),
})), kind);
// R79 P33: a scope change that narrows the scope pops Burp's "Proxy history logging" prompt; answer
// it (Yes = stop logging out-of-scope traffic, No = keep logging) and wait for it to close.
async function answerLoggingPrompt(page, yes) {
  await page.waitForSelector('#scope-logging-prompt .oos-dialog', { timeout: 8000 });
  const title = (await page.locator('#scope-logging-prompt .app-dialog-head').innerText()).trim();
  const text = (await page.locator('#scope-logging-prompt .oos-msg').innerText()).replace(/\s+/g, ' ').trim();
  await page.locator(yes ? '#oos-yes' : '#oos-no').click();
  await page.waitForSelector('#scope-logging-prompt', { state: 'detached', timeout: 8000 });
  await page.waitForTimeout(300);
  return { title, text };
}
(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1480, height: 980 } });
  await __dlg.install(page);
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'target-scope-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(400);
    await openScope(page);

    // ---- 1) Burp's page shape: heading, description, checkbox, two sections with their columns + buttons ----
    const shape = await page.evaluate(() => ({
      head: (document.querySelector('.scope-head h2')?.textContent || '').trim(),
      desc: (document.querySelector('.scope-page .desc')?.textContent || '').trim().slice(0, 60),
      adv: document.querySelector('#scope-advanced')?.checked,
      advLabel: (document.querySelector('.scope-adv')?.textContent || '').trim(),
      sections: Array.from(document.querySelectorAll('.scope-sec h3')).map((h) => h.textContent.trim()),
      cols: Array.from(document.querySelectorAll('#scope-include-table thead th')).map((th) => th.textContent.trim()),
      incBtns: Array.from(document.querySelectorAll('#scope-include-sec .scope-btns button')).map((b) => b.textContent.trim()),
      excBtns: Array.from(document.querySelectorAll('#scope-exclude-sec .scope-btns button')).map((b) => b.textContent.trim()),
      editDisabled: document.querySelector('#scope-include-edit')?.disabled,
      removeDisabled: document.querySelector('#scope-include-remove')?.disabled,
      emptyRow: (document.querySelector('#scope-include-table tbody')?.innerText || '').trim().slice(0, 40),
    }));
    if (shape.head !== 'Target scope') throw new Error('scope heading wrong: ' + JSON.stringify(shape));
    if (!/Use advanced scope control/.test(shape.advLabel)) throw new Error('advanced checkbox label missing: ' + JSON.stringify(shape));
    if (JSON.stringify(shape.sections) !== JSON.stringify(['Include in scope', 'Exclude from scope', 'Out-of-scope traffic at the proxy'])) throw new Error('scope sections wrong: ' + JSON.stringify(shape.sections));
    const autoSave = await page.evaluate(() => ({
      save: !!document.querySelector('#scope-save'),
      revert: !!document.querySelector('#scope-revert'),
      radios: Array.from(document.querySelectorAll('#scope-oos-sec input[name="scope-oos"]')).map((r) => r.id + ':' + r.checked),
      hint: (document.querySelector('#scope-oos-hint')?.textContent || '').trim(),
    }));
    if (autoSave.save) throw new Error('the Save scope button should be gone - the scope auto-saves');
    if (!autoSave.revert) throw new Error('Revert changes should stay');
    if (JSON.stringify(autoSave.radios) !== JSON.stringify(['scope-oos-log:true', 'scope-oos-ignore:false', 'scope-oos-block:false'])) throw new Error('out-of-scope policy radios wrong: ' + JSON.stringify(autoSave.radios));
    if (!/recorded in Proxy history/.test(autoSave.hint)) throw new Error('policy hint missing: ' + autoSave.hint);
    if (JSON.stringify(shape.cols) !== JSON.stringify(['Enabled', 'Protocol', 'Host / IP range', 'Port', 'File'])) throw new Error('scope columns wrong: ' + JSON.stringify(shape.cols));
    const wantBtns = ['Add', 'Edit', 'Remove', 'Paste URL', 'Load …'];
    if (JSON.stringify(shape.incBtns) !== JSON.stringify(wantBtns) || JSON.stringify(shape.excBtns) !== JSON.stringify(wantBtns)) throw new Error('scope buttons wrong: ' + JSON.stringify(shape));
    if (!shape.editDisabled || !shape.removeDisabled) throw new Error('Edit/Remove must start disabled (nothing selected)');
    step('scopePageShape', { shape, autoSave });

    // ---- 2) Add → dialog in Burp's shape; an invalid regex is refused in place ----
    await page.locator('#scope-include-add').click();
    await page.waitForSelector('#scope-dialog', { timeout: 6000 });
    const dlg = await page.evaluate(() => ({
      title: (document.querySelector('#scope-dialog .app-dialog-head')?.textContent || '').trim(),
      msg: (document.querySelector('#scope-dialog .app-dialog-msg')?.textContent || '').trim(),
      proto: Array.from(document.querySelectorAll('#scope-dlg-protocol option')).map((o) => [o.value, o.textContent.trim()]),
      protoValue: document.querySelector('#scope-dlg-protocol')?.value,
      hostPh: document.querySelector('#scope-dlg-host')?.placeholder,
      portPh: document.querySelector('#scope-dlg-port')?.placeholder,
      filePh: document.querySelector('#scope-dlg-file')?.placeholder,
      buttons: Array.from(document.querySelectorAll('#scope-dialog .app-dialog-foot button')).map((b) => b.textContent.trim()),
    }));
    if (dlg.title !== 'Add URL to include in scope') throw new Error('dialog title wrong: ' + JSON.stringify(dlg));
    if (!/Specify a regular expression to match each URL component/.test(dlg.msg)) throw new Error('dialog help text wrong: ' + dlg.msg);
    if (JSON.stringify(dlg.proto) !== JSON.stringify([['', 'Any'], ['http', 'HTTP'], ['https', 'HTTPS']]) || dlg.protoValue !== '') throw new Error('protocol options wrong: ' + JSON.stringify(dlg.proto));
    if (dlg.hostPh !== 'Enter regex, IP range or leave blank' || dlg.portPh !== 'Enter regex or leave blank' || dlg.filePh !== 'Enter regex or leave blank') throw new Error('field placeholders wrong: ' + JSON.stringify(dlg));
    if (JSON.stringify(dlg.buttons) !== JSON.stringify(['Paste URL', 'OK', 'Cancel'])) throw new Error('dialog buttons wrong: ' + JSON.stringify(dlg.buttons));
    step('addDialog', dlg);

    await page.locator('#scope-dlg-host').fill('(');
    await page.locator('#scope-dlg-ok').click();
    await page.waitForFunction(() => /Invalid regular expression/.test(document.querySelector('#scope-dlg-error')?.textContent || ''), null, { timeout: 4000 });
    if (!(await page.locator('#scope-dialog').count())) throw new Error('invalid regex should keep the dialog open');
    const dlgErr = tidy(await page.locator('#scope-dlg-error').innerText());
    await page.locator('#scope-dlg-protocol').selectOption('https');
    await page.locator('#scope-dlg-host').fill('.*\\.example\\.com');
    await page.locator('#scope-dlg-port').fill('443');
    await page.locator('#scope-dlg-file').fill('^/api/');
    await page.locator('#scope-dlg-ok').click();
    await page.waitForFunction(() => !document.querySelector('#scope-dialog'), null, { timeout: 4000 });
    // the autosave round-trips through SaveSettings before the page re-renders: wait for the row
    await page.waitForFunction(() => document.querySelectorAll('#scope-include-table tbody tr.scope-row').length === 1, null, { timeout: 8000 });
    let inc = await rowsOf(page, 'include');
    if (inc.length !== 1 || inc[0].cells.join('|') !== 'HTTPS|.*\\.example\\.com|443|^/api/' || !inc[0].en) throw new Error('added include rule wrong: ' + JSON.stringify(inc));
    const promptText = await answerLoggingPrompt(page, false); // No: keep logging
    if (promptText.title !== 'Proxy history logging') throw new Error('logging prompt title wrong: ' + promptText.title);
    if (!/stop sending out-of-scope items to history and other tools/.test(promptText.text)) throw new Error('logging prompt text wrong: ' + promptText.text.slice(0, 200));
    step('invalidRegexRefused', { error: dlgErr, rule: inc[0], loggingPrompt: promptText.title + ' — ' + promptText.text.slice(0, 70) });

    // ---- 3) select → Edit enabled; editing rewrites the row ─---
    await page.locator('#scope-include-table tbody tr.scope-row').first().click();
    await page.waitForFunction(() => !document.querySelector('#scope-include-edit')?.disabled, null, { timeout: 4000 });
    await page.locator('#scope-include-edit').click();
    await page.waitForSelector('#scope-dialog', { timeout: 4000 });
    const editTitle = tidy(await page.locator('#scope-dialog .app-dialog-head').innerText());
    await page.locator('#scope-dlg-port').fill('8443');
    await page.locator('#scope-dlg-ok').click();
    await page.waitForFunction(() => !document.querySelector('#scope-dialog'), null, { timeout: 4000 });
    await page.waitForFunction(() => /8443/.test(document.querySelector('#scope-include-table tbody tr.scope-row td.scope-port')?.textContent || ''), null, { timeout: 8000 });
    inc = await rowsOf(page, 'include');
    if (inc[0].cells[2] !== '8443') throw new Error('edited rule not updated: ' + JSON.stringify(inc));
    await answerLoggingPrompt(page, false);
    step('editRule', { title: editTitle, row: inc[0] });

    // ---- 4) Paste URL fills the dialog fields from a URL (app-dialog answers the prompt) ----
    await __dlg.plan(page, { accept: true, value: 'https://shop.test:9443/cart?x=1' });
    await page.locator('#scope-include-paste').click();
    await page.waitForSelector('#scope-dialog', { timeout: 6000 });
    const pasted = await page.evaluate(() => ({
      proto: document.querySelector('#scope-dlg-protocol')?.value,
      host: document.querySelector('#scope-dlg-host')?.value,
      port: document.querySelector('#scope-dlg-port')?.value,
      file: document.querySelector('#scope-dlg-file')?.value,
    }));
    if (pasted.proto !== 'https' || pasted.host !== 'shop\\.test' || pasted.port !== '9443' || pasted.file !== '/cart\\?x=1') throw new Error('Paste URL did not fill the dialog: ' + JSON.stringify(pasted));
    await page.locator('#scope-dlg-ok').click();
    await page.waitForFunction(() => !document.querySelector('#scope-dialog'), null, { timeout: 4000 });
    await page.waitForFunction(() => document.querySelectorAll('#scope-include-table tbody tr.scope-row').length === 2, null, { timeout: 8000 });
    inc = await rowsOf(page, 'include');
    if (inc.length !== 2 || inc[1].cells[0] !== 'HTTPS') throw new Error('pasted rule missing: ' + JSON.stringify(inc));
    await answerLoggingPrompt(page, false);
    step('pasteURL', pasted);

    // ---- 5) Load … reads rules from a file (path prompt in the headless harness) ----
    const rulesFile = path.join(os.tmpdir(), 'dkproxy-scope-' + Date.now() + '.txt');
    fs.writeFileSync(rulesFile, '# scope rules\nhttps://static.example.com/assets/\nhttp\t10.0.0.0/24\t\t\n', 'utf8');
    await __dlg.plan(page, { accept: true, value: rulesFile });
    await page.locator('#scope-exclude-load').click();
    await page.waitForFunction(() => /Loaded 2 scope rule/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 8000 });
    const exc = await rowsOf(page, 'exclude');
    if (exc.length !== 2 || exc[0].cells[0] !== 'HTTPS' || exc[1].cells[1] !== '10.0.0.0/24' || exc[1].cells[0] !== 'HTTP') throw new Error('loaded exclude rules wrong: ' + JSON.stringify(exc));
    await answerLoggingPrompt(page, false);
    step('loadFromFile', { file: path.basename(rulesFile), rows: exc.map((r) => r.cells.join('|')) });

    // ---- 6) enabled toggle + Remove ----
    await page.locator('#scope-exclude-table tbody tr.scope-row').nth(1).locator('input.scope-enabled').uncheck();
    await page.waitForTimeout(200);
    exc[1] = null;
    const afterToggle = await rowsOf(page, 'exclude');
    if (afterToggle[1].en !== false) throw new Error('enabled toggle not recorded: ' + JSON.stringify(afterToggle));
    await page.locator('#scope-exclude-table tbody tr.scope-row').first().click();
    await page.waitForFunction(() => !document.querySelector('#scope-exclude-remove')?.disabled, null, { timeout: 4000 });
    await page.locator('#scope-exclude-remove').click();
    await page.waitForFunction(() => document.querySelectorAll('#scope-exclude-table tbody tr.scope-row').length === 1, null, { timeout: 4000 });
    const autoSaved = (await page.locator('#scope-status').innerText()).trim();
    if (!/^Saved /.test(autoSaved)) throw new Error('the scope did not auto-save: ' + autoSaved);
    if (await page.locator('#scope-logging-prompt').count()) throw new Error('removing an exclude rule widens the scope and must not prompt about logging');
    step('toggleAndRemove', { excludeRows: (await rowsOf(page, 'exclude')).length, keptDisabled: !(await rowsOf(page, 'exclude'))[0].en, autoSaved });

    // ---- 7) Export to EXACT expectation list for the next step ----
    const beforeSave = { include: await rowsOf(page, 'include'), exclude: await rowsOf(page, 'exclude') };

    // ---- 8) advanced checkbox auto-saves, the prompt's Yes stops logging out-of-scope traffic, and
    //         everything survives a reload (no Save button anywhere in the flow) ----
    await page.locator('#scope-advanced').check();
    const yesPrompt = await answerLoggingPrompt(page, true);
    const afterYes = await page.evaluate(() => ({
      policy: document.querySelector('#scope-oos-sec input[name="scope-oos"]:checked')?.value || '',
      status: (document.querySelector('#scope-status')?.textContent || '').trim(),
    }));
    if (afterYes.policy !== 'ignore') throw new Error('Yes on the logging prompt should switch the policy to ignore: ' + JSON.stringify(afterYes));
    if (!/^Saved /.test(afterYes.status)) throw new Error('the advanced switch did not auto-save: ' + JSON.stringify(afterYes));
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await openScope(page);
    const after = { advanced: await page.locator('#scope-advanced').isChecked(), include: await rowsOf(page, 'include'), exclude: await rowsOf(page, 'exclude'),
      policy: await page.evaluate(() => document.querySelector('#scope-oos-sec input[name="scope-oos"]:checked')?.value || '') };
    if (!after.advanced) throw new Error('Use advanced scope control did not persist');
    if (after.policy !== 'ignore') throw new Error('the out-of-scope policy did not persist: ' + after.policy);
    if (JSON.stringify(after.include) !== JSON.stringify(beforeSave.include) || JSON.stringify(after.exclude) !== JSON.stringify(beforeSave.exclude)) throw new Error('scope rules did not persist');
    step('persisted', { advanced: after.advanced, policy: after.policy, include: after.include.length, exclude: after.exclude.length, includeRows: after.include.map((r) => r.cells.join('|')), promptYes: yesPrompt.title });

    // ---- 9) the policy radios auto-save too: Block persists across a reload, then back to Log ----
    await page.locator('#scope-oos-block').check();
    await page.waitForFunction(() => /^Saved /.test((document.querySelector('#scope-status')?.textContent || '').trim()), null, { timeout: 6000 });
    await page.waitForTimeout(300);
    const hint = (await page.locator('#scope-oos-hint').innerText()).trim();
    if (!/answered 403/.test(hint)) throw new Error('Block hint wrong: ' + hint);
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await openScope(page);
    const savedPolicy = await page.evaluate(() => document.querySelector('#scope-oos-sec input[name="scope-oos"]:checked')?.value || '');
    if (savedPolicy !== 'block') throw new Error('Block did not survive a reload: ' + savedPolicy);
    await page.locator('#scope-oos-log').check();
    await page.waitForFunction(() => /^Saved /.test((document.querySelector('#scope-status')?.textContent || '').trim()), null, { timeout: 6000 });
    await page.waitForTimeout(300);
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await openScope(page);
    const backPolicy = await page.evaluate(() => document.querySelector('#scope-oos-sec input[name="scope-oos"]:checked')?.value || '');
    if (backPolicy !== 'log') throw new Error('switching back to Log did not survive a reload: ' + backPolicy);
    step('oosPolicyRadios', { block: savedPolicy, back: backPolicy, hint: hint.slice(0, 70) });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('TARGET SCOPE SMOKE FAILED:', results.failure);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'p23-target-scope-failure.png') }); } catch (_) {}
  } finally { await browser.close(); }
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
