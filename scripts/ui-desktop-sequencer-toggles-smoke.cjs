// R64 smoke (new feature only) — Sequencer per-test toggles + Redo analysis + live capture
// threads/throttle:
//   Settings pane lists 10 tests with enable checkboxes; disabling monobit + poker makes the next
//   analysis run 8 of 10 tests (result rows + section label); Redo analysis re-runs with the
//   current selection after enabling monobit again (9 tests); all-disabled is refused with a toast;
//   Disable all / Enable all toggle; live capture accepts Threads + Throttle inputs and captures
//   tokens with 2 threads.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.R64_ORIGIN_PORT || 19711);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(300); }
async function sub(page, name) { await page.locator(`#seq-subbar .subtab[data-ssub="${name}"]`).click(); await page.waitForTimeout(350); }
async function testCount(page) { return page.locator('#seq-results .seq-test').count(); }
async function testKeys(page) { return page.locator('#seq-results .seq-test').evaluateAll((els) => els.map((e) => e.dataset.test)); }
async function waitTests(page, n) { await page.waitForFunction((n) => document.querySelectorAll('#seq-results .seq-test').length === n, n, { timeout: 12000 }); await page.waitForTimeout(200); }
async function toggle(page, key, on) { const cb = page.locator(`#seq-settings-tests .seq-test-toggle[data-key="${key}"]`); if (on) await cb.check(); else await cb.uncheck(); await page.waitForTimeout(350); }
async function analyze(page) { await page.locator('#seq-analyze').click(); await page.waitForSelector('#seq-verdict', { timeout: 12000 }); await page.waitForTimeout(500); }
(async () => {
  let tokN = 0;
  const origin = http.createServer((req, res) => {
    if (req.url.startsWith('/tok')) {
      tokN++;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ token: 'tok-' + String(tokN).padStart(4, '0') }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('ok');
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  const page = await context.newPage();
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'r64-' + Date.now();
  const tokens = Array.from({ length: 60 }, (_, i) => ((BigInt(i + 1) * 7919n + 0x9e3779b97f4a7c15n) & 0xffffffffffffffffn).toString(16).padStart(16, '0'));
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(700);

    await nav(page, 'sequencer');
    await page.waitForSelector('#seq-subbar', { timeout: 10000 });
    await sub(page, 'settings');
    await page.waitForSelector('#seq-settings-tests .seq-setting-test', { timeout: 6000 });
    const nTests = await page.locator('#seq-settings-tests .seq-setting-test').count();
    if (nTests !== 10) throw new Error('expected 10 test defs, got ' + nTests);
    if ((await page.locator('#seq-settings-tests .seq-test-toggle').count()) !== 10) throw new Error('expected 10 test checkboxes');
    const allChecked = await page.locator('#seq-settings-tests .seq-test-toggle').evaluateAll((els) => els.every((e) => e.checked));
    if (!allChecked) throw new Error('all test toggles should be checked by default');
    if ((await page.locator('#seq-tests-enabled-count').innerText()).trim() !== '10 of 10 enabled · offline only') throw new Error('enabled count label wrong: ' + await page.locator('#seq-tests-enabled-count').innerText());
    if ((await page.locator('#seq-toggle-all-tests').innerText()).trim() !== 'Disable all') throw new Error('toggle-all label should be Disable all');
    step('settingsToggles', { tests: nTests, checkboxes: 10, allChecked: true, label: '10 of 10 enabled' });

    // ================= 1. Disable monobit + poker → 8 tests run =================
    await toggle(page, 'monobit', false);
    await toggle(page, 'poker', false);
    if ((await page.locator('#seq-tests-enabled-count').innerText()).trim() !== '8 of 10 enabled · offline only') throw new Error('enabled count after disabling 2 wrong: ' + await page.locator('#seq-tests-enabled-count').innerText());
    const dis = await page.locator('#seq-settings-tests .seq-setting-test.disabled').evaluateAll((els) => els.map((e) => e.dataset.key));
    if (JSON.stringify(dis.sort()) !== JSON.stringify(['monobit', 'poker'])) throw new Error('disabled rows wrong: ' + JSON.stringify(dis));
    await page.screenshot({ path: path.join(SHOT_DIR, 'r64-sequencer-test-toggles.png') });

    await sub(page, 'manual');
    await page.waitForSelector('#seq-tokens', { timeout: 6000 });
    await page.locator('#seq-tokens').fill(tokens.join('\n'));
    await page.waitForTimeout(250);
    await analyze(page);
    await waitTests(page, 8);
    let keys = await testKeys(page);
    if (keys.includes('monobit') || keys.includes('poker')) throw new Error('disabled tests still ran: ' + JSON.stringify(keys));
    if (!keys.includes('entropy') || !keys.includes('runs')) throw new Error('enabled tests missing from results: ' + JSON.stringify(keys));
    const resultsText1 = (await page.locator('#seq-results').innerText()).replace(/\s+/g, ' ');
    if (!resultsText1.includes('8 of 10 tests run')) throw new Error('results should state 8 of 10 tests run: ' + resultsText1.slice(0, 220));
    step('filteredAnalysis', { testsRan: keys.length, keys, label: '8 of 10 tests run', disabledExcluded: ['monobit', 'poker'] });

    // ================= 2. Enable monobit only → Redo analysis → 9 tests =================
    await sub(page, 'settings');
    await toggle(page, 'monobit', true);
    if ((await page.locator('#seq-tests-enabled-count').innerText()).trim() !== '9 of 10 enabled · offline only') throw new Error('count after re-enable wrong: ' + await page.locator('#seq-tests-enabled-count').innerText());
    await sub(page, 'manual');
    await page.waitForSelector('#seq-redo', { timeout: 6000 });
    await page.locator('#seq-redo').click();
    await waitTests(page, 9);
    keys = await testKeys(page);
    if (!keys.includes('monobit') || keys.includes('poker')) throw new Error('Redo analysis did not apply the updated selection (expect monobit, no poker): ' + JSON.stringify(keys));
    const resultsText2 = (await page.locator('#seq-results').innerText()).replace(/\s+/g, ' ');
    if (!resultsText2.includes('9 of 10 tests run')) throw new Error('results should state 9 of 10 tests run after redo: ' + resultsText2.slice(0, 220));
    step('redoAnalysis', { testsRan: keys.length, includesMonobit: true, excludesPoker: true, label: '9 of 10 tests run' });

    // ================= 3. Disable all → analyze refused with toast; Enable all restores =================
    await sub(page, 'settings');
    // one test (poker) is still disabled here → first click "Enable all" brings it to 10/10,
    // then the button reads "Disable all" → second click disables all 10.
    if ((await page.locator('#seq-toggle-all-tests').innerText()).trim() !== 'Enable all') throw new Error('toggle-all should offer Enable all while one test is disabled');
    await page.locator('#seq-toggle-all-tests').click();
    await page.waitForTimeout(400);
    if ((await page.locator('#seq-tests-enabled-count').innerText()).trim() !== '10 of 10 enabled · offline only') throw new Error('enable-all should restore 10 of 10: ' + await page.locator('#seq-tests-enabled-count').innerText());
    if ((await page.locator('#seq-toggle-all-tests').innerText()).trim() !== 'Disable all') throw new Error('toggle-all should offer Disable all when all enabled');
    await page.locator('#seq-toggle-all-tests').click();
    await page.waitForTimeout(400);
    if ((await page.locator('#seq-tests-enabled-count').innerText()).trim() !== '0 of 10 enabled · offline only') throw new Error('count after disable all wrong: ' + await page.locator('#seq-tests-enabled-count').innerText());
    if ((await page.locator('#seq-toggle-all-tests').innerText()).trim() !== 'Enable all') throw new Error('toggle-all label should be Enable all when all disabled');
    await sub(page, 'manual');
    await page.locator('#seq-analyze').click();
    await page.waitForFunction(() => /Enable at least one test/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 6000 });
    const toastTxt = (await page.locator('#toast').innerText()).replace(/\s+/g, ' ').trim();
    await sub(page, 'settings');
    await page.locator('#seq-toggle-all-tests').click();
    await page.waitForTimeout(400);
    if ((await page.locator('#seq-tests-enabled-count').innerText()).trim() !== '10 of 10 enabled · offline only') throw new Error('count after enable all wrong: ' + await page.locator('#seq-tests-enabled-count').innerText());
    step('disableEnableAll', { allDisabledRefused: toastTxt.slice(0, 60), enableAllRestored: '10 of 10 enabled' });

    // ================= 4. Live capture: Threads + Throttle =================
    await sub(page, 'live');
    await page.waitForSelector('#seq-cap-threads', { timeout: 6000 });
    if ((await page.locator('#seq-cap-threads').inputValue()) !== '1' || (await page.locator('#seq-cap-throttle').inputValue()) !== '0') throw new Error('threads/throttle defaults should be 1 / 0');
    await page.locator('#seq-cap-url').fill(`http://127.0.0.1:${ORIGIN_PORT}/tok`);
    await page.locator('#seq-cap-method').selectOption('GET');
    await page.locator('#seq-cap-regex').fill('"token":"([^"]+)"');
    await page.locator('#seq-cap-count').fill('4');
    await page.locator('#seq-cap-threads').fill('2');
    await page.locator('#seq-cap-throttle').fill('25');
    await page.waitForTimeout(200);
    await page.locator('#seq-capture').click();
    await page.waitForFunction(() => (document.querySelector('#seq-cap-status')?.textContent || '').includes('Collected 4 tokens'), null, { timeout: 20000 });
    const capStatus = (await page.locator('#seq-cap-status').innerText()).replace(/\s+/g, ' ').trim();
    await page.waitForSelector('#seq-tokens', { timeout: 6000 });
    const captured = (await page.locator('#seq-tokens').inputValue()).split('\n').filter(Boolean);
    if (captured.length !== 4 || !captured.every((t) => /^tok-\d{4}$/.test(t))) throw new Error('threaded capture tokens wrong: ' + JSON.stringify(captured));
    step('liveCaptureThreadsThrottle', { inputs: { threads: 2, throttleMs: 25, requests: 4 }, status: capStatus.slice(0, 70), tokens: captured });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R64 SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r64-failure.png') }); } catch (_) {}
  } finally { await context.close(); await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'r64-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
