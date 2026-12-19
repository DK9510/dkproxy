// Decoder Smart decode + Comparer Masks smoke (clone R6): Open Suite parity features.
// - Smart decode detects Base64, hex, JWT, URL and rejects plain text.
// - Comparer "Masks…" ignores dates/times, UUIDs, hex ids and numbers on both sides; a
//   before/after capture diff drops to 0 differences; JSON semantic mode stays valid.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(300); }
function b64u(s) { return Buffer.from(s, 'utf8').toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_'); }
(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'dec-cmp-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(650);

    // ---------- Decoder: Smart decode ----------
    await nav(page, 'decoder');
    await page.waitForSelector('#dec-smart', { timeout: 10000 });
    const plain = 'hello smart decode smoke';
    await page.locator('#dec-input').fill(Buffer.from(plain, 'utf8').toString('base64'));
    await page.locator('#dec-smart').click();
    await page.waitForFunction((want) => document.querySelector('#dec-output')?.value === want, plain, { timeout: 8000 });
    let note = (await page.locator('#dec-note').innerText()).trim();
    if (!/Smart decode/i.test(note) || !/Base64/i.test(note)) throw new Error('smart decode note wrong: ' + note);
    if (await page.locator('#dec-op').inputValue() !== 'base64_decode') throw new Error('operation should switch to base64_decode: ' + await page.locator('#dec-op').inputValue());
    if (await page.locator('#dec-error').innerText() !== '') throw new Error('unexpected decoder error');
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(SHOT_DIR, '85-decoder-smart.png') });
    step('smartBase64', { output: plain, note: note.slice(0, 90), op: 'base64_decode' });

    await page.locator('#dec-input').fill('68656c6c6f20736d617274');
    await page.locator('#dec-smart').click();
    await page.waitForFunction(() => document.querySelector('#dec-output')?.value === 'hello smart', null, { timeout: 6000 });
    note = (await page.locator('#dec-note').innerText()).trim();
    if (!/Hex/i.test(note) || await page.locator('#dec-op').inputValue() !== 'hex_decode') throw new Error('hex smart decode wrong: ' + note);
    step('smartHex', { output: 'hello smart', note: note.slice(0, 90) });

    const jwt = b64u('{"alg":"HS256","typ":"JWT"}') + '.' + b64u('{"sub":"smoke","name":"Smart"}') + '.c2ln';
    await page.locator('#dec-input').fill(jwt);
    await page.locator('#dec-smart').click();
    await page.waitForFunction(() => /HS256/.test(document.querySelector('#dec-output')?.value || '') && /Smart/.test(document.querySelector('#dec-output')?.value || ''), null, { timeout: 6000 });
    note = (await page.locator('#dec-note').innerText()).trim();
    if (!/JWT/i.test(note) || await page.locator('#dec-op').inputValue() !== 'jwt_decode') throw new Error('jwt smart decode wrong: ' + note);
    step('smartJwt', { op: 'jwt_decode', note: note.slice(0, 80) });

    await page.locator('#dec-input').fill('hello%20world%21');
    await page.locator('#dec-smart').click();
    await page.waitForFunction(() => document.querySelector('#dec-output')?.value === 'hello world!', null, { timeout: 6000 });
    note = (await page.locator('#dec-note').innerText()).trim();
    if (!/URL/i.test(note) || await page.locator('#dec-op').inputValue() !== 'url_decode') throw new Error('url smart decode wrong: ' + note);
    step('smartUrl', { output: 'hello world!', op: 'url_decode' });

    // Plain text: clear error, no forced decode.
    await page.locator('#dec-input').fill('just a sentence, not an encoding.');
    await page.locator('#dec-smart').click();
    await page.waitForFunction(() => /Could not detect an encoding/i.test(document.querySelector('#dec-error')?.textContent || ''), null, { timeout: 6000 });
    if ((await page.locator('#dec-output').inputValue()) !== '') throw new Error('plain text should not produce decoder output');
    step('smartRejectsPlain', { error: (await page.locator('#dec-error').innerText()).replace(/\s+/g, ' ').slice(0, 100) });

    // ---------- Comparer: Masks ----------
    await nav(page, 'comparer');
    await page.waitForSelector('#cmp-masks', { timeout: 10000 });
    if (await page.locator('#cmp-run').isVisible() !== true) throw new Error('comparer controls missing');
    const left = '{"id": "3f2a1c4e-8b9d-4c2a-9f0e-1a2b3c4d5e6f", "when": "2026-12-18T10:22:01Z", "count": 41, "name": "Alice"}';
    const right = '{"id": "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", "when": "2026-12-18T10:23:59Z", "count": 42, "name": "Alice"}';
    await page.locator('#cmp-left').fill(left);
    await page.locator('#cmp-right').fill(right);
    await page.locator('#cmp-run').click();
    await page.waitForFunction(() => /difference\(s\)/.test(document.querySelector('#cmp-summary')?.textContent || ''), null, { timeout: 8000 });
    let sum = (await page.locator('#cmp-summary').innerText()).replace(/\s+/g, ' ');
    const dm = /(\d+) difference/.exec(sum);
    if (!dm || Number(dm[1]) === 0) throw new Error('unmasked compare should report differences: ' + sum);
    if (/masks:/.test(sum)) throw new Error('no masks should be listed before enabling them: ' + sum);
    const diffBefore = Number(dm[1]);
    step('compareBeforeMasks', { summary: sum.slice(0, 120), differences: diffBefore });

    // Enable Dates & times, UUIDs, Numbers → rerun automatically via change handlers.
    await page.locator('#cmp-masks summary').click();
    await page.locator('#cmp-mask-dates').check();
    await page.locator('#cmp-mask-uuids').check();
    await page.locator('#cmp-mask-numbers').check();
    await page.waitForFunction(() => /masks:/.test(document.querySelector('#cmp-summary')?.textContent || ''), null, { timeout: 8000 });
    await page.waitForFunction(() => /0 difference\(s\)/.test(document.querySelector('#cmp-summary')?.textContent || ''), null, { timeout: 8000 });
    sum = (await page.locator('#cmp-summary').innerText()).replace(/\s+/g, ' ');
    if (!/masks: dates & times, UUIDs, numbers/.test(sum)) throw new Error('mask list missing from summary: ' + sum);
    if ((await page.locator('#cmp-result').innerText()).includes('cmp-del') || (await page.locator('#cmp-result').innerText()).includes('cmp-add')) throw new Error('masked equal texts should not show add/delete rows');
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(SHOT_DIR, '86-comparer-masks.png') });
    step('masksZeroDiff', { summary: sum.slice(0, 140), differences: 0 });

    // Semantic (JSON) mode: numeric mask becomes 0 so the masked text stays valid JSON.
    await page.locator('#cmp-mode').selectOption('semantic');
    await page.waitForFunction(() => /Semantic \(JSON\) compare/.test(document.querySelector('#cmp-summary')?.textContent || ''), null, { timeout: 8000 });
    await page.waitForFunction(() => /0 difference\(s\)/.test(document.querySelector('#cmp-summary')?.textContent || ''), null, { timeout: 8000 });
    sum = (await page.locator('#cmp-summary').innerText()).replace(/\s+/g, ' ');
    if (!/masks:/.test(sum)) throw new Error('semantic summary should mention masks: ' + sum);
    if (/error/i.test(sum)) throw new Error('masked JSON should stay valid: ' + sum);
    step('masksSemantic', { summary: sum.slice(0, 150) });

    // Uncheck all masks → differences return.
    await page.locator('#cmp-mask-dates').uncheck();
    await page.locator('#cmp-mask-uuids').uncheck();
    await page.locator('#cmp-mask-numbers').uncheck();
    await page.waitForFunction(() => !/masks:/.test(document.querySelector('#cmp-summary')?.textContent || ''), null, { timeout: 8000 });
    await page.locator('#cmp-mode').selectOption('lines');
    await page.waitForFunction(() => /Lines compare/.test(document.querySelector('#cmp-summary')?.textContent || ''), null, { timeout: 8000 });
    sum = (await page.locator('#cmp-summary').innerText()).replace(/\s+/g, ' ');
    const dm2 = /(\d+) difference/.exec(sum);
    if (!dm2 || Number(dm2[1]) === 0) throw new Error('unmasked compare after unchecking should report differences: ' + sum);
    step('masksOff', { summary: sum.slice(0, 110), differences: Number(dm2[1]) });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('DECODER/COMPARER PARITY SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '87-dec-cmp-parity-failure.png') }); } catch (_) {}
  } finally { await browser.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'dec-cmp-parity-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
