// Repeater depth smoke: cancel in-flight single request, cancel parallel group send,
// per-tab response history (session), tab notes persistence across reload.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.ORIGIN_PORT || 19313);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('âœ“ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(200); }
async function fillRequest(page, pathName) {
  const ta = page.locator('#rp-grid .msg-pane').first().locator('textarea.msg-textarea');
  await ta.waitFor({ timeout: 8000 });
  await ta.fill(`GET ${pathName} HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\n\n`);
}
async function responseText(page) {
  const ta = page.locator('#rp-grid .msg-pane').nth(1).locator('textarea').first();
  if (!(await ta.count())) return '';
  return await ta.inputValue();
}
async function waitStatus(page, substr, timeout = 12000) {
  await page.waitForFunction((s) => (document.querySelector('#rp-status')?.textContent || '').includes(s), substr, { timeout });
}
async function fillTarget(page) {
  await page.locator('#rp-host').fill('127.0.0.1');
  await page.locator('#rp-port').fill(String(ORIGIN_PORT));
  await page.locator('#rp-scheme').selectOption('http');
}
(async () => {
  const origin = http.createServer((req, res) => {
    const u = new URL(req.url, `http://127.0.0.1:${ORIGIN_PORT}`);
    const send = (body, delay = 0) => setTimeout(() => { try { if (!res.writableEnded && !res.destroyed) { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end(body); } } catch (_) {} }, delay);
    if (u.pathname === '/slow') { send('slow-1', 4500); return; }
    if (u.pathname === '/fast') { send('fast-1'); return; }
    if (u.pathname === '/second') { send('second-1'); return; }
    if (u.pathname === '/fast-group') { send('fast-group-1'); return; }
    res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('not found');
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'rp-depth-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(500);
    await nav(page, 'repeater');
    await page.waitForSelector('#rp-host', { timeout: 10000 });
    await fillTarget(page);

    // ---- 1) cancel a single in-flight request ----
    await fillRequest(page, '/slow');
    await page.locator('#rp-send').click();
    await page.waitForFunction(() => document.querySelector('#rp-cancel') && !document.querySelector('#rp-cancel').disabled, null, { timeout: 8000 });
    if (!(await page.locator('#rp-send').isDisabled())) throw new Error('Send should be disabled while sending');
    await page.waitForTimeout(350);
    const cancelStart = Date.now();
    await page.locator('#rp-cancel').click();
    await waitStatus(page, 'Canceled', 6000);
    const cancelElapsed = Date.now() - cancelStart;
    if (cancelElapsed > 2000) throw new Error('cancel was not prompt: ' + cancelElapsed + ' ms');
    await page.waitForFunction(() => document.querySelector('#rp-cancel')?.disabled === true, null, { timeout: 5000 });
    const afterCancel = await responseText(page);
    if (afterCancel.includes('slow-1')) throw new Error('canceled slow request returned a response');
    if (await page.locator('#rp-history').count()) throw new Error('canceled request should not append history');
    await page.screenshot({ path: path.join(SHOT_DIR, '34-repeater-canceled.png') });
    step('singleCancel', { elapsedMs: cancelElapsed, status: (await page.locator('#rp-status').innerText()).trim(), noHistory: true });

    // ---- 2) send /fast -> response + history entry 1 ----
    await fillRequest(page, '/fast');
    await page.locator('#rp-send').click();
    await waitStatus(page, '200', 12000);
    await page.waitForFunction(() => (document.querySelectorAll('#rp-grid .msg-pane')[1]?.querySelector('textarea')?.value || '').includes('fast-1'), null, { timeout: 8000 });
    await page.waitForFunction(() => document.querySelectorAll('#rp-history option').length === 2, null, { timeout: 6000 });
    if (!(await responseText(page)).includes('fast-1')) throw new Error('fast response not displayed');
    step('firstResponse', { historyOptions: await page.locator('#rp-history option').allInnerTexts(), body: 'fast-1' });

    // ---- 3) send /second -> history entry 2; select old response, then current ----
    await fillRequest(page, '/second');
    await page.locator('#rp-send').click();
    await page.waitForFunction(() => document.querySelectorAll('#rp-history option').length === 3 && (document.querySelectorAll('#rp-grid .msg-pane')[1]?.querySelector('textarea')?.value || '').includes('second-1'), null, { timeout: 12000 });
    await page.locator('#rp-history').selectOption('0');
    await page.waitForFunction(() => (document.querySelectorAll('#rp-grid .msg-pane')[1]?.querySelector('textarea')?.value || '').includes('fast-1'), null, { timeout: 6000 });
    if (!(await page.locator('#rp-status').innerText()).includes('viewing old response')) throw new Error('history viewing status missing');
    // R39: history arrows step older -> newer -> current
    if (!(await page.locator('#rp-hist-prev').isDisabled())) throw new Error('prev arrow should be disabled on the oldest stored response');
    if (await page.locator('#rp-hist-next').isDisabled()) throw new Error('next arrow should be enabled on the oldest stored response');
    await page.locator('#rp-hist-next').click();
    await page.waitForFunction(() => document.querySelector('#rp-history')?.value === '1' && (document.querySelectorAll('#rp-grid .msg-pane')[1]?.querySelector('textarea')?.value || '').includes('second-1'), null, { timeout: 6000 });
    if (await page.locator('#rp-hist-prev').isDisabled()) throw new Error('prev arrow should be enabled when viewing an older stored response');
    await page.locator('#rp-hist-next').click();
    await page.waitForFunction(() => document.querySelector('#rp-history')?.value === '', null, { timeout: 6000 });
    if ((await page.locator('#rp-status').innerText()).includes('viewing old response')) throw new Error('arrow navigation back to current should clear the old-view status');
    await page.locator('#rp-hist-prev').click();
    await page.waitForFunction(() => document.querySelector('#rp-history')?.value === '1', null, { timeout: 6000 });
    await page.locator('#rp-history').selectOption('0');
    await page.waitForFunction(() => (document.querySelectorAll('#rp-grid .msg-pane')[1]?.querySelector('textarea')?.value || '').includes('fast-1'), null, { timeout: 6000 });
    step('historyArrows', { olderDisabled: true, stepped: ['0', '1', 'current'], backToOld: true });
    await page.locator('#rp-notes').fill('Check session rotation');
    await page.locator('#rp-notes').press('Tab');
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(SHOT_DIR, '33-repeater-history-notes.png') });
    await page.locator('#rp-history').selectOption('');
    await page.waitForFunction(() => (document.querySelectorAll('#rp-grid .msg-pane')[1]?.querySelector('textarea')?.value || '').includes('second-1'), null, { timeout: 6000 });
    step('historyAndNotes', { options: await page.locator('#rp-history option').allInnerTexts(), oldViewShows: 'fast-1', currentShows: 'second-1', notes: 'Check session rotation' });

    // ---- 4) group parallel send then cancel the slow tab ----
    await fillRequest(page, '/slow');
    await page.locator('#rp-group').fill('SlowGroup');
    await page.locator('#rp-group').press('Tab');
    page.once('dialog', async (d) => { await d.accept('Slow tab'); });
    await page.locator('#repeater-tabs .rtab.active').dblclick();
    await page.waitForFunction(() => (document.querySelector('#repeater-tabs .rtab.active .rtab-title')?.textContent || '') === 'Slow tab', null, { timeout: 6000 });
    await page.locator('#rtab-add').click();
    await page.waitForFunction(() => document.querySelectorAll('#repeater-tabs .rtab').length === 2, null, { timeout: 6000 });
    await fillTarget(page);
    await fillRequest(page, '/fast-group');
    await page.locator('#rp-group').fill('SlowGroup');
    await page.waitForFunction(() => document.querySelector('#rp-send-group-par') && !document.querySelector('#rp-send-group-par').disabled, null, { timeout: 6000 });
    await page.locator('#rp-send-group-par').click();
    await page.waitForFunction(() => document.querySelector('#rp-cancel') && !document.querySelector('#rp-cancel').disabled, null, { timeout: 8000 });
    await page.waitForTimeout(300);
    await page.locator('#rp-cancel').click();
    await page.waitForFunction(() => { const t = document.querySelector('#toast')?.textContent || ''; return t.includes('Group') && t.includes('canceled'); }, null, { timeout: 8000 });
    await page.waitForFunction(() => document.querySelector('#rp-cancel')?.disabled === true, null, { timeout: 8000 });
    const groupToast = (await page.locator('#toast').innerText()).replace(/\s+/g, ' ');
    // fast tab should have sent, slow tab should be Canceled
    await page.locator('#repeater-tabs .rtab').filter({ hasText: 'GET /fast-group' }).click();
    await page.waitForFunction(() => (document.querySelectorAll('#rp-grid .msg-pane')[1]?.querySelector('textarea')?.value || '').includes('fast-group-1'), null, { timeout: 8000 });
    await page.locator('#repeater-tabs .rtab').filter({ hasText: 'Slow tab' }).click();
    await waitStatus(page, 'Canceled', 6000);
    step('groupCancel', { toast: groupToast, fastTab: 'fast-group-1', slowTab: 'Canceled' });

    // ---- 5) reload: notes persisted, history is session-only ----
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    if ((await page.locator('#project-name').innerText()).trim() !== projectName) throw new Error('project not reopened');
    await nav(page, 'repeater');
    await page.waitForSelector('#repeater-tabs .rtab', { timeout: 10000 });
    const tabsAfter = await page.locator('#repeater-tabs .rtab').allInnerTexts();
    await page.locator('#repeater-tabs .rtab').filter({ hasText: 'Slow tab' }).click();
    await page.waitForSelector('#rp-notes', { timeout: 8000 });
    const notesAfter = await page.locator('#rp-notes').inputValue();
    if (notesAfter !== 'Check session rotation') throw new Error('notes not persisted: ' + notesAfter);
    if (await page.locator('#rp-history').count()) throw new Error('response history should not persist across reload');
    if (!(await page.locator('#rp-group').inputValue()).includes('SlowGroup')) throw new Error('group not persisted');
    step('reloadPersistence', { tabs: tabsAfter.map((t) => t.replace(/\s+/g, ' ').trim()), notes: notesAfter, historySessionOnly: true, group: 'SlowGroup' });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('REPEATER DEPTH SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '87-repeater-depth-failure.png') }); } catch (_) {}
  } finally { await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'repeater-depth-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
