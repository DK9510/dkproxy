// JavaScript extension runtime smoke (R78 C1 / P1-15).
//
// Proves the three acceptance criteria of C1 against the running app, not against the unit tests:
//   1. a JavaScript check that reports on a matching response produces an issue in Scanner -> Issues
//   2. a throwing script surfaces in Extensions -> Errors and does not break the capture pipeline
//   3. a runaway loop is killed at the cap, and the scan still finishes
// Plus: syntax errors are refused at save, and the run log survives a reload.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __dlg = require('./lib/app-dialog.cjs'); // R79 P10 in-app dialogs
const http = require('http');
const net = require('net');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('OK ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(300); }

// R79 P5: the Scanner tab is gone. A passive scan is started from the command palette and the
// findings list is Target → Issues.
async function runPassiveScan(page) {
  await page.keyboard.press('Control+Shift+K');
  await page.waitForSelector('#qs-input', { timeout: 6000 });
  await page.locator('#qs-input').fill('Run passive scan');
  await page.waitForTimeout(400);
  const item = page.locator('#qs-results .qs-item').filter({ hasText: 'Run passive scan' }).first();
  await item.waitFor({ timeout: 6000 });
  await item.click();
  await page.waitForFunction(() => /Passive scan: \d+ new issue/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 40000 });
  const text = (await page.locator('#toast').innerText()).replace(/\s+/g, ' ').trim();
  const m = /Passive scan: (\d+) new issue\(s\), (\d+) total/.exec(text);
  return { text, newIssues: m ? Number(m[1]) : -1, total: m ? Number(m[2]) : -1 };
}
async function openIssuesView(page) {
  await page.locator('#nav-tabs .nav-tab[data-tab="target"]').click();
  await page.waitForTimeout(260);
  await page.locator('#view .subtab[data-tsub="issues"]').click();
  await page.waitForSelector('#sc-issues-layout', { timeout: 10000 });
  await page.waitForFunction(() => /Showing \d+ of \d+ issue/.test(document.querySelector('#sc-issue-summary')?.textContent || ''), null, { timeout: 10000 });
}
async function extTab(page, tab) { await page.locator(`#ext-tabs .subtab[data-exttab="${tab}"]`).click(); await page.waitForTimeout(300); }
function freePort() { return new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); }); }
function sendViaProxy(proxy, target) {
  return new Promise((resolve, reject) => {
    const u = new URL(target);
    const req = http.request({ host: proxy.host, port: proxy.port, method: 'GET', path: target, headers: { Host: u.host, Connection: 'close' }, timeout: 12000 }, (res) => {
      let b = ''; res.on('data', (d) => b += d); res.on('end', () => resolve({ status: res.statusCode, body: b }));
    });
    req.on('error', reject); req.setTimeout(12000, () => req.destroy(new Error('timeout'))); req.end();
  });
}
// Create one custom check from the Custom scan checks tab and leave it selected.
async function newCheck(page, name, body) {
  await extTab(page, 'checks');
  await page.waitForSelector('#ext-new', { timeout: 8000 });
  await page.locator('#ext-new').click();
  await page.waitForSelector('#ext-name', { timeout: 6000 });
  await page.locator('#ext-name').fill(name);
  await page.locator('#ext-kind').selectOption('check');
  await page.locator('#ext-language').selectOption('javascript');
  await page.locator('#ext-body-text').fill(body);
  await page.locator('#ext-save').click();
  await page.waitForFunction((n) => (document.querySelector('.ext-list')?.innerText || '').includes(n), name, { timeout: 8000 });
  await page.waitForTimeout(300);
}
(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const originPort = await freePort();
  const origin = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.end('{"order":{"secret":"AKIA1234EXAMPLE","user":"alice"}}');
  });
  await new Promise((r) => origin.listen(originPort, '127.0.0.1', r));
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  await __dlg.install(page);
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'js-runtime-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(650);

    // One captured flow for the checks to inspect.
    const proxyText = (await page.locator('#proxy-addr-text').innerText()).trim();
    const [ph, pp] = proxyText.split(':');
    const proxy = { host: ph || '127.0.0.1', port: Number(pp || 8080) };
    const proxied = await sendViaProxy(proxy, `http://127.0.0.1:${originPort}/orders`);
    if (proxied.status !== 200) throw new Error('origin through proxy failed: ' + proxied.status);
    await page.waitForTimeout(700);
    step('flowCaptured', { status: proxied.status, bodyLen: proxied.body.length, proxyPort: proxy.port });

    await nav(page, 'extensions');
    await page.waitForSelector('#ext-tabs .subtab', { timeout: 10000 });

    // 1. A working JavaScript check.
    await newCheck(page, 'js-key-leak', [
      'log("scanned", request.method, request.url);',
      'if (response.status === 200 && response.body.indexOf("AKIA") !== -1) {',
      '  report("JS: key leaked in order payload", "high", "AKIA found at " + request.path);',
      '  log("hit", response.status, response.body.length);',
      '} else { log("miss"); }',
    ].join('\n'));
    const detail = await page.locator('#ext-detail').innerText();
    if (!detail.includes('javascript')) throw new Error('detail should show the javascript language');
    if (await page.locator('#ext-runs-pane').count() !== 1) throw new Error('run log pane missing from the check detail');
    step('jsCheckCreated', { name: 'js-key-leak', language: 'javascript', runLogPane: true });

    // A syntax error is refused at save, and the editor keeps what was typed.
    await page.locator('#ext-edit').click();
    await page.waitForSelector('#ext-body-text', { timeout: 6000 });
    await page.locator('#ext-body-text').fill('if (response.status === 200 { report("broken"); }');
    await page.locator('#ext-save').click();
    await page.waitForFunction(() => /custom check script|javascript/i.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 6000 });
    if (await page.locator('#ext-body-text').count() !== 1) throw new Error('editor should stay open after a rejected JavaScript save');
    await page.locator('#ext-cancel').click();
    await page.waitForSelector('#ext-detail', { timeout: 6000 });
    if (!(await page.locator('#ext-body-preview').innerText()).includes('AKIA')) throw new Error('a rejected edit must not change the saved script');
    step('syntaxErrorRefusedAtSave', { errorShown: true, savedScriptUnchanged: true });

    // 2. A throwing script.
    await newCheck(page, 'js-throws', 'throw new Error("script exploded on purpose");');
    // 3. A runaway loop.
    await newCheck(page, 'js-loop', 'while (true) { }');

    // Passive scan: the loop check must be killed at the cap and the scan must still finish.
    // R79 P5: started from the command palette — the Scanner tab is gone.
    const scanStart = Date.now();
    await runPassiveScan(page);
    const scanMs = Date.now() - scanStart;
    if (scanMs > 20000) throw new Error('scan took ' + scanMs + ' ms — the runaway loop was not killed at the cap');
    step('scanFinishedDespiteRunawayScript', { scanMs: scanMs, killedAtCap: scanMs < 20000 });

    // The JavaScript finding is in Issues with a custom-* id and the severity the script chose.
    await openIssuesView(page);
    await page.waitForSelector('#issue-table tbody tr', { timeout: 10000 });
    await page.waitForTimeout(400);
    const issueText = (await page.locator('#issue-table tbody').innerText()).replace(/\s+/g, ' ');
    if (!issueText.includes('JS: key leaked in order payload')) throw new Error('JavaScript finding missing from Issues: ' + issueText.slice(0, 300));
    if (!/custom-\d+/.test(issueText)) throw new Error('custom check id missing from the issue table: ' + issueText.slice(0, 300));
    if (!/high/i.test(issueText)) throw new Error('severity chosen by the script is not shown: ' + issueText.slice(0, 300));
    await page.screenshot({ path: path.join(SHOT_DIR, '90-js-check-issue.png') });
    step('jsIssueInScanner', { finding: 'JS: key leaked in order payload', severity: 'high', rows: await page.locator('#issue-table tbody tr').count() });

    // The capture pipeline survived both broken scripts: the flow is still in HTTP history.
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table-wrap', { timeout: 10000 });
    await page.waitForFunction(() => document.querySelectorAll('#history-table tbody tr').length >= 1, null, { timeout: 8000 });
    const histText = (await page.locator('#history-table tbody').innerText()).replace(/\s+/g, ' ');
    if (!histText.includes('/orders')) throw new Error('captured flow lost after broken scripts: ' + histText.slice(0, 200));
    step('capturePipelineIntact', { historyRows: await page.locator('#history-table tbody tr').count() });

    // Output pane: what the working check logged.
    await nav(page, 'extensions');
    await page.waitForSelector('#ext-tabs .subtab', { timeout: 8000 });
    await extTab(page, 'checks');
    await page.locator('.ext-item').filter({ hasText: 'js-key-leak' }).first().click();
    await page.waitForSelector('#ext-runs-pane', { timeout: 6000 });
    await page.locator('.ext-run-tab[data-pane="output"]').click();
    await page.waitForFunction(() => /scanned GET/.test(document.querySelector('#ext-runs-pane')?.textContent || ''), null, { timeout: 8000 });
    const outText = await page.locator('#ext-runs-pane').innerText();
    if (!/scanned GET/.test(outText)) throw new Error('output pane missing the logged line: ' + outText.slice(0, 200));
    if (!/hit 200/.test(outText)) throw new Error('output pane missing the second logged line: ' + outText.slice(0, 200));
    if (!/reported \[high\]/.test(outText)) throw new Error('output pane missing the report line: ' + outText.slice(0, 200));
    if (!/ok ·/.test(outText)) throw new Error('output pane missing the run summary: ' + outText.slice(0, 200));
    await page.screenshot({ path: path.join(SHOT_DIR, '91-js-check-output.png') });
    step('outputPane', { lines: outText.split('\n').filter((l) => l.trim()).length, showsLog: true, showsReport: true });

    // Errors pane: both broken scripts, in the pane the plan named.
    await page.locator('.ext-run-tab[data-pane="errors"]').click();
    await page.waitForFunction(() => /script exploded on purpose|time limit exceeded/.test(document.querySelector('#ext-runs-pane')?.textContent || ''), null, { timeout: 8000 });
    const errText = await page.locator('#ext-runs-pane').innerText();
    if (!errText.includes('script exploded on purpose')) throw new Error('throwing script not surfaced in the Errors pane: ' + errText.slice(0, 300));
    if (!/time limit exceeded/i.test(errText)) throw new Error('runaway loop not surfaced in the Errors pane: ' + errText.slice(0, 300));
    if (!/js-throws/.test(errText) || !/js-loop/.test(errText)) throw new Error('Errors pane should name the checks that failed: ' + errText.slice(0, 300));
    await page.screenshot({ path: path.join(SHOT_DIR, '92-js-check-errors.png') });
    step('errorsPane', { throw: true, timeout: true, namesChecks: true, text: errText.replace(/\s+/g, ' ').slice(0, 180) });

    // Reload: the run log is persisted with the project, not kept in page memory.
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#nav-tabs', { timeout: 12000 });
    await nav(page, 'extensions');
    await page.waitForSelector('#ext-tabs .subtab', { timeout: 8000 });
    await extTab(page, 'checks');
    await page.locator('.ext-item').filter({ hasText: 'js-key-leak' }).first().click();
    await page.waitForSelector('#ext-runs-pane', { timeout: 6000 });
    await page.waitForFunction(() => /scanned GET/.test(document.querySelector('#ext-runs-pane')?.textContent || ''), null, { timeout: 8000 });
    step('runLogPersistsAcrossReload', { output: true });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R78 C1 JS SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '93-js-check-failure.png') }); } catch (_) {}
  } finally { await browser.close(); try { origin.close(); } catch (_) {} }
  fs.writeFileSync(path.join(SHOT_DIR, 'extensions-js-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
