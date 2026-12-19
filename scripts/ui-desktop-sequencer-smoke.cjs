// Sequencer smoke: validation error, poor sample verdict, random demo sample (10 tests,
// pass), live capture from a repeated request, report copy; screenshots.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.ORIGIN_PORT || 19333);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(250); }
(async () => {
  // Pool of random Base64 tokens (16 random bytes each) returned one per /token request.
  const pool = [];
  for (let i = 0; i < 240; i++) pool.push(crypto.randomBytes(16).toString('base64'));
  let tokenHits = 0;
  const origin = http.createServer((req, res) => {
    if (req.url.startsWith('/token')) {
      tokenHits++;
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(pool[(tokenHits - 1) % pool.length]);
      return;
    }
    res.writeHead(404); res.end('no');
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'sequencer-' + Date.now();
  const testCount = async () => page.locator('.seq-test').count();
  const failCount = async () => page.locator('.seq-test[data-status="fail"]').count();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(600);
    await nav(page, 'sequencer');
    await page.waitForSelector('#sequencer-wrap', { timeout: 10000 });
    if (!(await page.locator('#sequencer-wrap').count()) || !(await page.locator('#nav-tabs .nav-tab.active').innerText()).includes('Sequencer')) throw new Error('Sequencer workspace missing');
    // R3: Open Suite inner tabs Live capture / Manual load / Sequencer settings (Live capture default).
    const seqTabs = (await page.locator('#seq-subbar .subtab').allInnerTexts()).map((x) => x.trim());
    if (JSON.stringify(seqTabs) !== JSON.stringify(['Live capture', 'Manual load', 'Sequencer settings'])) throw new Error('Sequencer inner tabs wrong: ' + JSON.stringify(seqTabs));
    if ((await page.locator('#seq-subbar .subtab.active').innerText()).trim() !== 'Live capture') throw new Error('default Sequencer tab should be Live capture');
    if (await page.locator('#seq-capture').count() !== 1 || await page.locator('#seq-tokens').count() !== 0) throw new Error('Live capture controls missing');
    if (await page.locator('#seq-results .seq-empty').count() !== 0) throw new Error('live capture should not show the manual No analysis yet block');
if (await page.locator('#seq-pick').count() !== 1) throw new Error('Select live capture request section missing');
if (await page.locator('#seq-loc-row input[name="seq-loc"]').count() !== 3) throw new Error('Token location radios missing');
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(SHOT_DIR, '69-sequencer-live.png') });
    // Manual load tab: sample textarea + options + Analyze.
    await page.locator('#seq-subbar .subtab[data-ssub="manual"]').click();
    await page.waitForSelector('#seq-tokens', { timeout: 6000 });
    if (await page.locator('#seq-analyze').count() !== 1 || await page.locator('#seq-b64').count() !== 1 || await page.locator('#seq-results .seq-empty').count() !== 1) throw new Error('Manual load controls missing');
    // Sequencer settings tab: token-handling options and the 10 applied tests.
    await page.locator('#seq-subbar .subtab[data-ssub="settings"]').click();
    await page.waitForSelector('#seq-settings-tests .seq-setting-test', { timeout: 6000 });
    const seqSettingsTests = await page.locator('#seq-settings-tests .seq-setting-test').count();
    if (seqSettingsTests !== 10 || await page.locator('#seq-pad').count() !== 1 || await page.locator('#seq-open-app-settings').count() !== 1) throw new Error('Sequencer settings tab incomplete: tests=' + seqSettingsTests);
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(SHOT_DIR, '70-sequencer-settings.png') });
    await page.locator('#seq-subbar .subtab[data-ssub="manual"]').click();
    await page.waitForSelector('#seq-tokens', { timeout: 6000 });
    step('layout', { heading: (await page.locator('#nav-tabs .nav-tab.active').innerText()).trim(), tabs: seqTabs, defaultTab: 'Live capture', settingsTests: seqSettingsTests, emptyState: true });

    // ---- empty sample → validation error ----
    await page.locator('#seq-analyze').click();
    await page.waitForSelector('#seq-results .seq-error', { timeout: 6000 });
    const errText = (await page.locator('#seq-results').innerText()).replace(/\s+/g, ' ');
    if (!errText.includes('enter at least one token')) throw new Error('empty sample validation missing: ' + errText.slice(0, 160));
    step('validation', { error: errText.slice(0, 110) });

    // ---- poor sample: 20 x "aaaaaaaa" ----
    const poor = Array(20).fill('aaaaaaaa').join('\n');
    await page.locator('#seq-tokens').fill(poor);
    await page.waitForFunction(() => document.querySelector('#seq-sample-count')?.textContent.includes('20 tokens'), null, { timeout: 5000 });
    await page.locator('#seq-analyze').click();
    await page.waitForSelector('#seq-verdict', { timeout: 8000 });
    await page.waitForFunction(() => document.querySelectorAll('.seq-test').length === 10, null, { timeout: 8000 });
    const poorVerdict = (await page.locator('#seq-verdict').innerText()).trim();
    const poorFails = await failCount();
    if (!/Poor randomness|Weak randomness/.test(poorVerdict) || poorFails < 2) throw new Error('poor sample verdict wrong: ' + poorVerdict + ' fails=' + poorFails);
    const poorHtml = await page.locator('#seq-results').innerText();
    const firstChar = (await page.locator('.seq-char').first().innerText()).replace(/\s+/g, ' ');
    if (!poorHtml.includes('Shannon entropy') || !poorHtml.includes('FIPS 140-2 monobit') || !firstChar.includes('a') || !firstChar.includes('100.0%')) throw new Error('poor sample report content missing: ' + poorHtml.slice(0, 300) + ' firstChar=' + firstChar);
    step('poorSample', { verdict: poorVerdict, testCount: await testCount(), fails: poorFails, chars: 'a 100.0%', warningsShown: poorHtml.includes('Small sample') });

    // ---- random demo sample: 120 base64 tokens, auto Decode Base64, should pass ----
    await page.locator('#seq-demo').click();
    await page.waitForFunction(() => document.querySelector('#seq-tokens')?.value.split('\n').filter(Boolean).length === 120, null, { timeout: 6000 });
    if (!(await page.locator('#seq-b64').isChecked())) throw new Error('demo did not enable Decode Base64');
    await page.locator('#seq-analyze').click();
    await page.waitForFunction(() => document.querySelectorAll('.seq-test').length === 10 && document.querySelector('#seq-verdict'), null, { timeout: 8000 });
    await page.waitForFunction(() => !/Poor randomness|Weak randomness/.test(document.querySelector('#seq-verdict')?.textContent || ''), null, { timeout: 8000 });
    const demoVerdict = (await page.locator('#seq-verdict').innerText()).trim();
    const demoFails = await failCount();
    const demoTestKeys = await page.locator('.seq-test').evaluateAll((els) => els.map((e) => e.dataset.test));
    if (demoFails !== 0) throw new Error('random demo sample had failed tests: ' + demoFails + ' verdict=' + demoVerdict);
    for (const k of ['entropy', 'transitions', 'monobit', 'poker', 'runs', 'long_run', 'chi_square', 'serial', 'spectral', 'compression']) if (!demoTestKeys.includes(k)) throw new Error('test missing: ' + k);
    const demoText = await page.locator('#seq-results').innerText();
    const demoLower = demoText.toLowerCase();
    if (!demoLower.includes('pass') || !demoLower.includes('sample reliability') || !demoLower.includes('entropy')) throw new Error('demo report text missing expected labels: ' + demoText.slice(0, 500));
    // expand the monobit test to verify detail is present and readable
    await page.locator('.seq-test[data-test="monobit"] summary').click();
    await page.waitForTimeout(200);
    const monoDetail = await page.locator('.seq-test[data-test="monobit"] pre').innerText();
    if (!monoDetail.includes('FIPS 140-2 monobit test') || !monoDetail.includes('FIPS result')) throw new Error('monobit detail missing');
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(SHOT_DIR, '56-sequencer.png') });
    step('randomDemo', { verdict: demoVerdict, testCount: await testCount(), fails: demoFails, testKeys: demoTestKeys, monobitDetail: monoDetail.split('\n')[0] });

    // ---- live capture from repeated request (Live capture tab -> auto-switch to Manual load + auto-analyze) ----
    await page.locator('#seq-subbar .subtab[data-ssub="live"]').click();
    await page.waitForSelector('#seq-cap-url', { timeout: 6000 });
    await page.locator('details.seq-more summary').click().catch(() => {});
    await page.locator('#seq-cap-url').fill(`http://127.0.0.1:${ORIGIN_PORT}/token`);
    await page.locator('#seq-cap-regex').fill('^([A-Za-z0-9+/=]+)');
    await page.locator('#seq-cap-count').fill('80');
    await page.locator('#seq-capture').click();
    await page.waitForFunction(() => (document.querySelector('#seq-cap-status')?.textContent || '').includes('Collected 80 tokens'), null, { timeout: 20000 });
    await page.waitForFunction(() => document.querySelector('#seq-tokens')?.value.split('\n').filter(Boolean).length === 80 && document.querySelectorAll('.seq-test').length === 10 && document.querySelector('#seq-verdict'), null, { timeout: 12000 });
    await page.waitForFunction(() => !/Poor randomness|Weak randomness/.test(document.querySelector('#seq-verdict')?.textContent || ''), null, { timeout: 8000 });
    const capStatus = (await page.locator('#seq-cap-status').innerText()).replace(/\s+/g, ' ');
    const capVerdict = (await page.locator('#seq-verdict').innerText()).trim();
    const capFails = await failCount();
    if (tokenHits !== 80 || !capStatus.includes('80 requests') || capFails !== 0) throw new Error('live capture wrong: hits=' + tokenHits + ' status=' + capStatus + ' fails=' + capFails + ' verdict=' + capVerdict);
    const capCount = await page.locator('#seq-sample-count').innerText();
    if (!capCount.startsWith('80 tokens · ')) throw new Error('captured sample count wrong: ' + capCount);
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(SHOT_DIR, '57-sequencer-capture.png') });
    step('liveCapture', { tokenHits, status: capStatus, verdict: capVerdict, fails: capFails, sample: await page.locator('#seq-sample-count').innerText() });

    // ---- copy report to clipboard ----
    await page.locator('#seq-report-copy').click();
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('Sequencer report copied'), null, { timeout: 6000 });
    const clip = await page.evaluate(async () => { try { return await navigator.clipboard.readText(); } catch (e) { return 'ERR:' + e.message; } });
    if (!clip.includes('dkproxy Sequencer report') || !clip.includes('FIPS 140-2 monobit') || !clip.includes('Verdict:')) throw new Error('copied report wrong: ' + clip.slice(0, 160));
    step('copyReport', { chars: clip.length, firstLine: clip.split('\n')[0], hasMonobit: clip.includes('FIPS 140-2 monobit') });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('SEQUENCER SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '67-sequencer-failure.png') }); } catch (_) {}
  } finally { await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'sequencer-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
