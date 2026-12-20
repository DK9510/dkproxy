// Collaborator smoke: start local listener, mint 3 payloads + clipboard, receive callbacks
// (POST/GET/PUT) auto-polled into interactions, detail with headers/body, stop, reload
// persistence, delete one + clear all.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __dlg = require('./lib/app-dialog.cjs'); // R79 P10 in-app dialogs
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const COLLAB_PORT = Number(process.env.COLLAB_PORT || 19334);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(250); }
function sendCallback(target, method = 'GET', headers = {}, body = '') {
  return new Promise((resolve, reject) => {
    const u = new URL(target);
    const req = http.request({ host: u.hostname, port: u.port, method, path: u.pathname + u.search, headers: { Connection: 'close', ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}), ...headers }, timeout: 6000 }, (res) => {
      let b = ''; res.on('data', (d) => b += d); res.on('end', () => resolve({ status: res.statusCode, body: b }));
    });
    req.on('error', reject); req.setTimeout(6000, () => req.destroy(new Error('timeout'))); req.end(body || '');
  });
}
(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  await __dlg.install(page);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'collab-' + Date.now();
  const rows = async () => page.locator('#collab-table tbody tr').count();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(600);
    await nav(page, 'collaborator');
    await page.waitForSelector('#collab-wrap', { timeout: 10000 });
    await page.waitForFunction(() => document.querySelector('#collab-status')?.textContent.includes('Listener stopped'), null, { timeout: 8000 });
    if (!(await page.locator('#collab-start').innerText()).includes('Start listener')) throw new Error('start button missing');
    if (await page.locator('#collab-mint').isDisabled() !== true) throw new Error('mint should be disabled while stopped');
    if (await page.locator('#collab-table-wrap .collab-empty').count() !== 1) throw new Error('empty interactions state missing');
    step('initial', { status: await page.locator('#collab-status').innerText(), empty: true });

    // ---- start listener on a fixed port ----
    await page.locator('#collab-port').fill(String(COLLAB_PORT));
    await page.locator('#collab-start').click();
    await page.waitForFunction((p) => (document.querySelector('#collab-status')?.textContent || '').includes('Listening on 127.0.0.1:' + p), COLLAB_PORT, { timeout: 8000 });
    const startStatus = (await page.locator('#collab-status').innerText()).replace(/\s+/g, ' ');
    if (!startStatus.includes('base http://127.0.0.1:' + COLLAB_PORT)) throw new Error('status base URL wrong: ' + startStatus);
    if (await page.locator('#collab-mint').isDisabled() !== false) throw new Error('mint should be enabled after start');
    if (!(await page.locator('#collab-start').innerText()).includes('Restart listener')) throw new Error('start button did not switch to Restart');
if (await page.locator('#collab-listener').getAttribute('open') !== null) throw new Error('listener settings should collapse once the listener is running');
    step('listenerStarted', { status: startStatus });

    // ---- mint 3 payloads (auto copy all URLs) ----
    await page.locator('#collab-mint-count').fill('3');
    await page.locator('#collab-mint').click();
    await page.waitForFunction(() => document.querySelectorAll('.collab-payload').length === 3, null, { timeout: 8000 });
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('Copied 3 payload URLs'), null, { timeout: 6000 });
    const payloads = await page.locator('.collab-payload-url').evaluateAll((els) => els.map((e) => e.value));
    const tokens = await page.locator('.collab-payload .collab-token').allInnerTexts();
    for (const u of payloads) if (!u.startsWith(`http://127.0.0.1:${COLLAB_PORT}/`)) throw new Error('payload URL wrong: ' + u);
    if (new Set(tokens).size !== 3 || tokens.some((t) => t.length !== 16)) throw new Error('payload tokens not unique 16-hex: ' + JSON.stringify(tokens));
    const clip = await page.evaluate(async () => await navigator.clipboard.readText());
    for (const u of payloads) if (!clip.includes(u)) throw new Error('clipboard missing payload URL: ' + u);
    step('payloadsMinted', { count: payloads.length, tokens, copiedAll: true });

    // ---- send 3 callbacks ----
    const r1 = await sendCallback(payloads[0] + '/webhook?src=csrf&n=1', 'POST', { 'X-Probe': 'alpha', 'Content-Type': 'text/plain' }, 'probe=alpha');
    const r2 = await sendCallback(payloads[1] + '?x=1', 'GET');
    const r3 = await sendCallback(payloads[2] + '/nested', 'PUT', { 'Content-Type': 'text/plain' }, 'third=1');
    if (r1.status !== 200 || r2.status !== 200 || r3.status !== 200 || r1.body !== 'ok\n') throw new Error('callback responses wrong: ' + JSON.stringify([r1, r2, r3]));
    await page.waitForFunction(() => document.querySelectorAll('#collab-table tbody tr').length === 3, null, { timeout: 15000 });
    const tableText = (await page.locator('#collab-table tbody').innerText()).replace(/\s+/g, ' ');
    for (const m of ['POST', 'GET', 'PUT']) if (!tableText.includes(m)) throw new Error('missing method row: ' + m);
    for (const u of tokens) if (!tableText.includes(u)) throw new Error('missing token in table: ' + u);
    if (!(await page.locator('#collab-count').innerText()).includes('3 interactions')) throw new Error('count label wrong: ' + await page.locator('#collab-count').innerText());
    const chipProtos = await page.locator('.collab-chip').evaluateAll((els) => els.map((e) => e.dataset.proto));
    for (const cp of ['all', 'http', 'https', 'dns', 'smtp', 'ldap']) if (!chipProtos.includes(cp)) throw new Error('missing protocol filter chip: ' + cp);
    const collabThead = (await page.locator('#collab-table thead').innerText()).replace(/\s+/g, ' ');
    if (!collabThead.includes('Proto') || !collabThead.includes('Token / ID')) throw new Error('collab table missing Proto header: ' + collabThead);
    if (await page.locator('#collab-table .collab-proto').count() !== 3) throw new Error('local rows should carry an HTTP protocol badge');
    if (!(await page.locator('#collab-table .collab-proto').first().innerText()).trim().includes('HTTP')) throw new Error('local badge should be HTTP');

    // ---- select POST row, verify detail (headers/body/query) ----
    await page.locator('#collab-table tbody tr').filter({ hasText: 'POST' }).click();
    await page.waitForFunction(() => (document.querySelector('#collab-detail')?.innerText || '').includes('Interaction #'), null, { timeout: 5000 });
    const detail = (await page.locator('#collab-detail').innerText()).replace(/\s+/g, ' ');
    for (const want of [tokens[0], 'POST', `/webhook`, 'src=csrf&n=1', '127.0.0.1', 'X-Probe: alpha', 'probe=alpha', 'Interaction #']) if (!detail.includes(want)) throw new Error('detail missing ' + want + ': ' + detail.slice(0, 400));
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(SHOT_DIR, '58-collaborator.png') });
    step('interactionsAutoPolled', { rows: 3, methods: ['POST', 'GET', 'PUT'], selected: 'POST', detailHasProbe: true, count: await page.locator('#collab-count').innerText() });

    // ---- single payload copy ----
    await page.locator('.collab-copy').first().click();
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('Payload URL copied'), null, { timeout: 6000 });
    const clip2 = await page.evaluate(async () => await navigator.clipboard.readText());
    if (!payloads.includes(clip2)) throw new Error('single copy clipboard wrong: ' + clip2);
    step('singleCopy', { copied: clip2 });

    // ---- stop listener ----
    await page.locator('#collab-stop').click();
    await page.waitForFunction(() => (document.querySelector('#collab-status')?.textContent || '').includes('Listener stopped'), null, { timeout: 6000 });
    if (await page.locator('#collab-mint').isDisabled() !== true) throw new Error('mint should be disabled after stop');
if (await page.locator('#collab-listener').getAttribute('open') === null) throw new Error('listener settings should reopen when the listener stops');
    let unreachable = false;
    try { await sendCallback(payloads[0], 'GET'); } catch (_) { unreachable = true; }
    if (!unreachable) throw new Error('callback should fail after stopping the listener');
    step('listenerStopped', { status: 'Listener stopped', unreachable: true });

    // ---- reload: interactions persist; listener/payloads are session-only ----
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 10000 });
    await nav(page, 'collaborator');
    await page.waitForFunction(() => document.querySelectorAll('#collab-table tbody tr').length === 3, null, { timeout: 10000 });
    const after = (await page.locator('#collab-status').innerText()).trim();
    if (after !== 'Listener stopped') throw new Error('listener should be stopped after reload: ' + after);
    const payloadCount = await page.locator('.collab-payload').count();
    if (payloadCount !== 3) throw new Error('payloads should remain available for the app session after reload: ' + payloadCount);
    step('reloadPersistence', { rows: 3, status: after, payloads: payloadCount, note: 'session memory survives a page reload; not in project DB' });

    // ---- delete selected + clear all ----
    await page.locator('#collab-table tbody tr').first().click();
    await page.waitForSelector('#collab-del-selected', { timeout: 5000 });
    await page.locator('#collab-del-selected').click();
    await page.waitForFunction(() => document.querySelectorAll('#collab-table tbody tr').length === 2, null, { timeout: 8000 });
    await __dlg.plan(page, { accept: true });
    await page.locator('#collab-clear').click();
    await page.waitForFunction(() => document.querySelector('#collab-table-wrap .collab-empty') && (document.querySelector('#toast')?.textContent || '').includes('Collaborator interactions cleared'), null, { timeout: 8000 });
    if (!(await page.locator('#collab-count').innerText()).includes('0 interactions')) throw new Error('count after clear wrong: ' + await page.locator('#collab-count').innerText());
    step('deleteAndClear', { afterDeleteRows: 2, afterClear: 0 });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('COLLABORATOR SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '66-collaborator-failure.png') }); } catch (_) {}
  } finally { await browser.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'collaborator-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
