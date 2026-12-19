// R59 smoke (new feature only) — Decoder multi-step recipes (Burp 2026.12 recipe panel):
//   Recipe panel with Add step, per-step operation select, enable/disable, move up/down, remove,
//   Run recipe, Reverse recipe, Clear recipe, Library presets, Auto-run, step outputs, final
//   output in Output with "Recipe: …" note, localStorage persistence; single-op decoder unchanged.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(300); }
async function out(page) { return page.locator('#dec-output').inputValue(); }
async function stepOps(page) { return page.locator('#dec-steps .dec-step-op').evaluateAll((els) => els.map((e) => e.value)); }
async function waitOut(page, want) { await page.waitForFunction((w) => document.querySelector('#dec-output')?.value === w, want, { timeout: 10000 }); await page.waitForTimeout(200); }
async function clickStep(page, idx, cls) { await page.locator('#dec-steps .dec-step').nth(idx).locator('.' + cls).click(); await page.waitForTimeout(350); }
(async () => {
  const plain = 'recipe works!';
  const gzB64 = zlib.gzipSync(Buffer.from(plain, 'utf8')).toString('base64');
  const b64HelloUrlEnc = encodeURIComponent(Buffer.from('hello', 'utf8').toString('base64')); // aGVsbG8%3D
  const urlJson = encodeURIComponent('{"a":1}'); // %7B%22a%22%3A1%7D
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  const page = await context.newPage();
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'r59-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(700);

    // ================= 1. Recipe panel exists with controls + empty state =================
    await nav(page, 'decoder');
    await page.waitForSelector('#dec-recipe', { timeout: 10000 });
    await page.waitForSelector('#dec-op option', { state: 'attached', timeout: 10000 });
    for (const id of ['#dec-add-op', '#dec-add-step', '#dec-recipe-library', '#dec-run-recipe', '#dec-reverse-recipe', '#dec-clear-recipe', '#dec-recipe-auto']) if (!(await page.locator(id).count())) throw new Error('missing recipe control ' + id);
    const libOpts = (await page.locator('#dec-recipe-library option').allInnerTexts()).map((x) => x.trim());
    if (libOpts.length !== 8 || !libOpts[1].includes('Base64 decode') || !libOpts.some((x) => x.includes('Gzip'))) throw new Error('library options wrong: ' + JSON.stringify(libOpts));
    if (!(await page.locator('#dec-run-recipe').isDisabled())) throw new Error('Run recipe should be disabled with no steps');
    if ((await page.locator('#dec-recipe-count').innerText()).trim() !== 'multi-step encode / decode chain') throw new Error('empty recipe count label wrong');
    if (!(await page.locator('.dec-step-empty').count())) throw new Error('empty recipe hint missing');
    step('recipePanel', { libraryPresets: libOpts.length, runDisabledWhenEmpty: true, controls: ['Add step', 'Run recipe', 'Reverse recipe', 'Clear recipe', 'Auto-run', 'Library'] });

    // ================= 2. Library preset: Base64 decode → Gzip decode, auto-run on input =================
    await page.locator('#dec-recipe-library').selectOption('0');
    await page.waitForFunction(() => document.querySelectorAll('#dec-steps .dec-step').length === 2, null, { timeout: 6000 });
    let ops = await stepOps(page);
    if (JSON.stringify(ops) !== JSON.stringify(['base64_decode', 'gzip_decode'])) throw new Error('library preset steps wrong: ' + JSON.stringify(ops));
    await page.locator('#dec-input').fill(gzB64);
    await waitOut(page, plain);
    const note1 = (await page.locator('#dec-note').innerText()).trim();
    if (!/Recipe: Base64 decode → Gzip decode \(2 steps\)/.test(note1)) throw new Error('recipe note wrong: ' + note1);
    const stepOuts = await page.locator('#dec-steps .dec-step-out').count();
    if (stepOuts !== 2) throw new Error('per-step outputs should be shown for both steps: ' + stepOuts);
    await page.screenshot({ path: path.join(SHOT_DIR, 'r59-decoder-recipe.png') });
    step('libraryPresetAutoRun', { preset: 'Base64 decode → Gzip decode', steps: ops, output: plain, note: note1, perStepOutputs: stepOuts });

    // ================= 3. Add step, change its op, move up/down, disable, remove =================
    // Switch to URL decode → JSON pretty print preset for a text-friendly chain.
    await page.locator('#dec-input').fill('');
    await page.locator('#dec-recipe-library').selectOption('5');
    await page.waitForFunction(() => document.querySelectorAll('#dec-steps .dec-step').length === 2, null, { timeout: 6000 });
    ops = await stepOps(page);
    if (JSON.stringify(ops) !== JSON.stringify(['url_decode', 'json_pretty'])) throw new Error('preset 5 steps wrong: ' + JSON.stringify(ops));
    await page.locator('#dec-input').fill(urlJson);
    await waitOut(page, '{\n  "a": 1\n}');
    const prettyOut = '{\n  "a": 1\n}';
    // add a reverse step
    await page.locator('#dec-add-op').selectOption('reverse');
    await page.locator('#dec-add-step').click();
    await page.waitForFunction(() => document.querySelectorAll('#dec-steps .dec-step').length === 3, null, { timeout: 6000 });
    ops = await stepOps(page);
    if (JSON.stringify(ops) !== JSON.stringify(['url_decode', 'json_pretty', 'reverse'])) throw new Error('add step wrong: ' + JSON.stringify(ops));
    await waitOut(page, prettyOut.split('').reverse().join(''));
    const reversedOut = await out(page);
    // move reverse up → [url_decode, reverse, json_pretty] → invalid JSON error at step 3
    await clickStep(page, 2, 'dec-step-up');
    ops = await stepOps(page);
    if (JSON.stringify(ops) !== JSON.stringify(['url_decode', 'reverse', 'json_pretty'])) throw new Error('move up wrong: ' + JSON.stringify(ops));
    await page.waitForFunction(() => /Recipe: step 3 \(json_pretty\)/.test(document.querySelector('#dec-error')?.innerText || ''), null, { timeout: 8000 });
    if ((await out(page)) !== '') throw new Error('failed recipe should clear output');
    const errTxt = (await page.locator('#dec-error').innerText()).replace(/\s+/g, ' ').trim().slice(0, 90);
    if (!(await page.locator('#dec-steps .dec-step.err').count())) throw new Error('failed step should be marked');
    // move back down → success again
    await clickStep(page, 1, 'dec-step-down');
    ops = await stepOps(page);
    if (JSON.stringify(ops) !== JSON.stringify(['url_decode', 'json_pretty', 'reverse'])) throw new Error('move down wrong: ' + JSON.stringify(ops));
    await waitOut(page, reversedOut);
    if ((await page.locator('#dec-error').innerText()).trim() !== '') throw new Error('error should clear after successful run');
    // disable reverse → output back to pretty JSON
    await page.locator('#dec-steps .dec-step').nth(2).locator('.dec-step-enabled').uncheck();
    await page.waitForTimeout(300);
    await waitOut(page, prettyOut);
    if (!(await page.locator('#dec-steps .dec-step').nth(2).evaluate((el) => el.classList.contains('disabled')))) throw new Error('disabled step should be greyed/marked');
    // remove reverse
    await clickStep(page, 2, 'dec-step-remove');
    await page.waitForFunction(() => document.querySelectorAll('#dec-steps .dec-step').length === 2, null, { timeout: 6000 });
    step('editSteps', { added: 'reverse → output reversed pretty JSON', movedUp: { order: ['url_decode', 'reverse', 'json_pretty'], error: errTxt }, movedDown: 'ok again', disabled: 'reverse skipped → pretty JSON', removed: 'back to 2 steps' });

    // ================= 4. Reverse recipe (URL decode → Base64 decode) =================
    await page.locator('#dec-input').fill('');
    await page.locator('#dec-recipe-library').selectOption('1');
    await page.waitForFunction(() => document.querySelectorAll('#dec-steps .dec-step').length === 2, null, { timeout: 6000 });
    await page.locator('#dec-input').fill(b64HelloUrlEnc);
    await waitOut(page, 'hello');
    await page.locator('#dec-reverse-recipe').click();
    await page.waitForTimeout(350);
    ops = await stepOps(page);
    if (JSON.stringify(ops) !== JSON.stringify(['base64_decode', 'url_decode'])) throw new Error('reverse recipe order wrong: ' + JSON.stringify(ops));
    // reverse back
    await page.locator('#dec-reverse-recipe').click();
    await page.waitForTimeout(350);
    ops = await stepOps(page);
    if (JSON.stringify(ops) !== JSON.stringify(['url_decode', 'base64_decode'])) throw new Error('reverse back order wrong: ' + JSON.stringify(ops));
    await waitOut(page, 'hello');
    step('reverseRecipe', { forward: ['url_decode', 'base64_decode'], reversed: ['base64_decode', 'url_decode'], restored: 'hello' });

    // ================= 5. Reload persistence (recipe restored, auto-run on new input) =================
    const stored = await page.evaluate(() => localStorage.getItem('dkproxy.decoder.recipe.v1'));
    if (!stored || JSON.parse(stored).steps.length !== 2) throw new Error('recipe not stored in localStorage: ' + stored);
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 10000 });
    await page.waitForTimeout(900);
    await nav(page, 'decoder');
    await page.waitForSelector('#dec-recipe', { timeout: 10000 });
    await page.waitForFunction(() => document.querySelectorAll('#dec-steps .dec-step').length === 2, null, { timeout: 8000 });
    ops = await stepOps(page);
    if (JSON.stringify(ops) !== JSON.stringify(['url_decode', 'base64_decode'])) throw new Error('recipe not restored after reload: ' + JSON.stringify(ops));
    await page.locator('#dec-input').fill(b64HelloUrlEnc);
    await waitOut(page, 'hello');
    step('reloadPersistence', { restoredSteps: ops, autoRunOutput: 'hello', localStorage: JSON.parse(stored) });

    // ================= 6. Clear recipe → single-op decoder still works =================
    await page.locator('#dec-clear-recipe').click();
    await page.waitForTimeout(350);
    if (await page.locator('#dec-steps .dec-step').count()) throw new Error('clear recipe left steps');
    if (!(await page.locator('#dec-run-recipe').isDisabled())) throw new Error('Run recipe should be disabled after clear');
    await page.locator('#dec-op').selectOption('base64_decode');
    await page.locator('#dec-input').fill('aGVsbG8=');
    await page.locator('#dec-apply').click();
    await waitOut(page, 'hello');
    const noteSingle = (await page.locator('#dec-note').innerText()).trim();
    if (/Recipe:/.test(noteSingle)) throw new Error('single-op output should not show a recipe note: ' + noteSingle);
    step('clearAndSingleOp', { recipeCleared: true, singleOpApply: 'aGVsbG8= → hello', note: noteSingle });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R59 SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r59-failure.png') }); } catch (_) {}
  } finally { await context.close(); await browser.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'r59-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
