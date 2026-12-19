// Decoder + Comparer smoke: legacy decoder ops, hints/errors, Comparer lines/words/semantic/hex,
// and loading captured responses from the project as comparison inputs.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.ORIGIN_PORT || 19307);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(200); }
function sendViaProxy(proxy, target) {
  return new Promise((resolve, reject) => {
    const u = new URL(target);
    const req = http.request({ host: proxy.host, port: proxy.port, method: 'GET', path: target, headers: { Host: u.host, Connection: 'close' }, timeout: 12000 }, (res) => {
      let b = ''; res.on('data', (d) => b += d); res.on('end', () => resolve({ status: res.statusCode, body: b }));
    });
    req.on('error', reject); req.setTimeout(12000, () => req.destroy(new Error('timeout'))); req.end();
  });
}
(async () => {
  const origin = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (req.url === '/a') res.end('{"ok":true,"value":1,"items":[1,2,3]}'); else res.end('{"ok":true,"value":2,"items":[1,2,4]}');
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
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
    await page.waitForTimeout(600);
    // capture two responses for Comparer load-from-flow
    const proxyText = (await page.locator('#proxy-addr-text').innerText()).trim();
    const [ph, pp] = proxyText.split(':');
    const proxy = { host: ph || '127.0.0.1', port: Number(pp || 8080) };
    await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/a`);
    await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/b`);
    await page.waitForTimeout(800);

    // ---------------- Decoder ----------------
    await nav(page, 'decoder');
    await page.waitForSelector('#dec-op option', { state: 'attached', timeout: 10000 });
    const decApply = async (op, input) => {
      await page.locator('#dec-op').selectOption(op);
      await page.locator('#dec-input').fill(input);
      await page.locator('#dec-apply').click();
      await page.waitForTimeout(200);
      return page.locator('#dec-output').inputValue();
    };
    let out = await decApply('base64_encode', 'hello');
    if (out !== 'aGVsbG8=') throw new Error('base64_encode output wrong: ' + out);
    out = await decApply('base64_decode', 'aGVsbG8=');
    if (out !== 'hello') throw new Error('base64_decode output wrong: ' + out);
    out = await decApply('url_encode', 'a b&c');
    if (out !== 'a%20b%26c') throw new Error('url_encode output wrong: ' + out);
    out = await decApply('url_decode', 'a%20b%26c');
    if (out !== 'a b&c') throw new Error('url_decode output wrong: ' + out);
    out = await decApply('hex_decode', '68 69');
    if (out !== 'hi') throw new Error('hex_decode output wrong: ' + out);
    out = await decApply('sha256', 'abc');
    if (out !== 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad') throw new Error('sha256 output wrong: ' + out);
    const b64 = (s) => Buffer.from(s, 'utf8').toString('base64url');
    const jwt = b64('{"alg":"none","typ":"JWT"}') + '.' + b64('{"sub":"123","name":"Ada"}') + '.sig';
    out = await decApply('jwt_decode', jwt);
    if (!out.includes('"sub": "123"') || !out.includes('not verified')) throw new Error('jwt_decode output wrong: ' + out.slice(0, 200));
    out = await decApply('json_pretty', '{"a":1}');
    if (!out.includes('\n  "a": 1')) throw new Error('json_pretty output wrong: ' + out);
    // error path
    await decApply('base64_decode', '!!!not-base64!!!');
    const errText = await page.locator('#dec-error').innerText();
    if (!/illegal|error|invalid/i.test(errText)) throw new Error('decoder error not shown: ' + errText);
    // hints: paste base64 -> Suggested button appears
    await page.locator('#dec-op').selectOption('base64_decode');
    await page.locator('#dec-input').fill('aGVsbG8=');
    await page.waitForFunction(() => document.querySelectorAll('#dec-hints .dec-hint').length > 0, null, { timeout: 6000 });
    const hintTexts = await page.locator('#dec-hints .dec-hint').allInnerTexts();
    if (!hintTexts.some((t) => /Base64/i.test(t))) throw new Error('expected Base64 hint: ' + hintTexts.join(','));
    await page.locator('#dec-apply').click();
    await page.waitForFunction(() => document.querySelector('#dec-output')?.value === 'hello', null, { timeout: 6000 });
    await page.screenshot({ path: path.join(SHOT_DIR, '19-decoder.png') });
    step('decoder', { base64: 'ok', url: 'ok', hex: 'ok', sha256: 'ok', jwt: 'ok', jsonPretty: 'ok', errorShown: errText.slice(0, 80), hints: hintTexts });

    // ---------------- Comparer ----------------
    await nav(page, 'comparer');
    await page.waitForSelector('#cmp-left', { timeout: 10000 });
    await page.waitForFunction(() => document.querySelectorAll('#cmp-left-flow option').length > 2, null, { timeout: 10000 });
    const cmp = async (mode, left, right) => {
      await page.locator('#cmp-mode').selectOption(mode);
      await page.locator('#cmp-left').fill(left);
      await page.locator('#cmp-right').fill(right);
      await page.locator('#cmp-run').click();
      await page.waitForTimeout(350);
      return { sum: await page.locator('#cmp-summary').innerText(), html: await page.locator('#cmp-result').innerHTML() };
    };
    let r = await cmp('lines', 'alpha\nbeta\ngamma\n', 'alpha\nBETA\ngamma\n');
    if (!/difference/.test(r.sum) || !/\+1 added/.test(r.sum) || !/−1 removed/.test(r.sum)) throw new Error('lines summary wrong: ' + r.sum);
    const lineText = await page.locator('#cmp-result').innerText();
    if (!lineText.includes('beta') || !lineText.includes('BETA') || !(await page.locator('.cmp-del').count()) || !(await page.locator('.cmp-add').count())) throw new Error('lines diff missing rows');
    await page.screenshot({ path: path.join(SHOT_DIR, '20-comparer-lines.png') });
    step('comparerLines', { summary: r.sum, deletions: await page.locator('.cmp-del').count(), additions: await page.locator('.cmp-add').count() });

    r = await cmp('words', 'hello brave world', 'hello new world');
    if (!/Words compare/.test(r.sum) || !/\+1 added/.test(r.sum) || !/−1 removed/.test(r.sum)) throw new Error('words summary wrong: ' + r.sum);
    const wText = await page.locator('#cmp-result').innerText();
    if (!wText.includes('brave') || !wText.includes('new') || !(await page.locator('.cmp-inline-del').count()) || !(await page.locator('.cmp-inline-add').count())) throw new Error('words diff wrong: ' + wText.slice(0, 200));
    step('comparerWords', { summary: r.sum });

    r = await cmp('semantic', '{"a":1,"b":[2,3]}', '{\n  "a": 1,\n  "b": [2, 3]\n}');
    if (!/Semantic \(JSON\)/.test(r.sum) || !/0 difference/.test(r.sum)) throw new Error('semantic formatting diff should be zero: ' + r.sum);
    r = await cmp('semantic', '{"a":1,"b":[2,3]}', '{"a":2,"b":[2,3]}');
    if (!/Semantic \(JSON\)/.test(r.sum) || /0 difference/.test(r.sum)) throw new Error('semantic value diff not detected: ' + r.sum);
    step('comparerSemantic', { formattingIgnored: '0 differences', valueChange: r.sum.slice(0, 120) });

    r = await cmp('hex', 'abcdef', 'abXdef');
    if (!/Hex compare/.test(r.sum) || !/1 differing byte/.test(r.sum) || !/offset 2/.test(r.sum)) throw new Error('hex summary wrong: ' + r.sum);
    const hexText = await page.locator('#cmp-result').innerText();
    if (!hexText.includes('63') || !hexText.includes('58')) throw new Error('hex ranges missing 63/58: ' + hexText.slice(0, 200));
    await page.screenshot({ path: path.join(SHOT_DIR, '21-comparer-hex.png') });
    step('comparerHex', { summary: r.sum });

    // load captured responses into A/B and semantic compare with mode switched
    await page.locator('#cmp-mode').selectOption('semantic');
    const leftOpt = await page.locator('#cmp-left-flow option').evaluateAll((opts) => { const o = opts.find((x) => x.textContent.includes('/a')); return o ? o.value : ''; });
    const rightOpt = await page.locator('#cmp-right-flow option').evaluateAll((opts) => { const o = opts.find((x) => x.textContent.includes('/b')); return o ? o.value : ''; });
    if (!leftOpt || !rightOpt) throw new Error('captured flows not available in Comparer selects');
    await page.locator('#cmp-left-flow').selectOption(leftOpt);
    await page.waitForFunction(() => (document.querySelector('#cmp-left')?.value || '').includes('"value":1'), null, { timeout: 8000 });
    await page.locator('#cmp-right-flow').selectOption(rightOpt);
    await page.waitForFunction(() => (document.querySelector('#cmp-right')?.value || '').includes('"value":2'), null, { timeout: 8000 });
    await page.waitForFunction(() => /Semantic \(JSON\)/.test(document.querySelector('#cmp-summary')?.textContent || ''), null, { timeout: 8000 });
    const loadSum = await page.locator('#cmp-summary').innerText();
    if (/0 difference/.test(loadSum)) throw new Error('loaded captured responses should differ: ' + loadSum);
    step('comparerLoadFlows', { left: await page.locator('#cmp-left').inputValue(), right: await page.locator('#cmp-right').inputValue(), summary: loadSum.slice(0, 140) });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('DECODER/COMPARER SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '93-dec-cmp-failure.png') }); } catch (_) {}
  } finally { await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'decoder-comparer-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
