// R79 P17 — Collaborator client tabs + Burp Collaborator payload generator smoke.
//
// Proves, against the real public Burp Collaborator server (polling.oastify.com):
//   · the tab strip: Settings (OAST settings) + numbered payload tabs + "+", close with "×"
//   · the two generator buttons: "Interactsh payload" (needs a connected client) and
//     "Burp Collaborator payload" (works offline)
//   · payloads are stored on the tab they were generated in; a second tab is isolated
//   · "Include Collaborator server location" toggles host vs bare payload id in the chip + copy
//   · a payload generated in tab 1 resolves and an HTTP hit is polled back into tab 1's table
//     (Burp Collaborator protocol: masked payload id derived from the session secret)
//   · the detail tabs show the recorded request and the Collaborator response
//   · the Comment column saves; closing tabs works; the Burp Collaborator settings persist
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __dlg = require('./lib/app-dialog.cjs');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(250); }
async function settingsTab(page) {
  await page.locator('.collab-ctab-main').click();
  await page.waitForSelector('#collab-is', { timeout: 8000 });
}
async function openTab(page, name) {
  await page.locator('#collab-tabstrip .collab-ctab .collab-ctab-name').filter({ hasText: new RegExp('^' + name + '$') }).first().click();
  await page.waitForSelector('#collab-tabpane', { timeout: 8000 });
}
function hit(host, p) {
  return new Promise((resolve) => {
    const r = http.get({ host, path: p, timeout: 15000, headers: { Connection: 'close' } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    r.on('error', () => resolve(0)); r.setTimeout(15000, () => { r.destroy(); resolve(0); });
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
  const projectName = 'collab-tabs-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await nav(page, 'collaborator');
    await page.waitForSelector('#collab-tabstrip', { timeout: 10000 });
    await page.waitForSelector('#collab-tabpane', { timeout: 8000 });

    // ---- 1. tab strip + the two generator buttons ----
    const names0 = await page.locator('#collab-tabstrip .collab-ctab .collab-ctab-name').allInnerTexts();
    if (JSON.stringify(names0) !== JSON.stringify(['1'])) throw new Error('first open should have tab 1: ' + JSON.stringify(names0));
    const btns = await page.locator('#collab-toolbar .btn').allInnerTexts();
    const genIs = page.locator('#collab-gen-interactsh');
    const genBurp = page.locator('#collab-gen-burp');
    if (!(await genIs.count()) || !(await genBurp.count())) throw new Error('the two generator buttons are missing: ' + JSON.stringify(btns));
    if ((await genIs.innerText()).trim() !== 'Interactsh payload' || (await genBurp.innerText()).trim() !== 'Burp Collaborator payload') throw new Error('generator button labels wrong: ' + JSON.stringify(btns));
    step('tabStrip', { tabs: names0, buttons: btns });

    // ---- 2. generate 2 Burp Collaborator payloads in tab 1 (the public server needs no registration) ----
    await page.locator('#collab-gen-count').fill('2');
    await genBurp.click();
    await page.waitForFunction(() => document.querySelectorAll('#collab-tab-payloads .collab-pchip').length === 2, null, { timeout: 10000 });
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('Copied 2 Burp Collaborator payloads'), null, { timeout: 6000 });
    const chips = await page.locator('#collab-tab-payloads .collab-pchip').evaluateAll((els) => els.map((e) => ({ token: e.dataset.token, provider: e.dataset.provider, text: e.querySelector('.collab-pchip-val').textContent.trim(), badge: e.querySelector('.collab-proto').textContent.trim() })));
    for (const ch of chips) {
      if (ch.provider !== 'burpcollab' || ch.badge !== 'BURP') throw new Error('payload chip provider/badge wrong: ' + JSON.stringify(ch));
      if (!/^[a-z0-9]{30}\.oastify\.com$/.test(ch.text)) throw new Error('Burp Collaborator payload is not <30-char id>.oastify.com: ' + ch.text);
      if (ch.token !== ch.text.split('.')[0]) throw new Error('chip token should be the payload id: ' + JSON.stringify(ch));
    }
    if (chips[0].token === chips[1].token) throw new Error('payload ids must be unique');
    const clip = await page.evaluate(async () => await navigator.clipboard.readText());
    for (const ch of chips) if (!clip.includes(ch.text)) throw new Error('clipboard missing payload ' + ch.text);
    step('burpPayloads', { ids: chips.map((c) => c.token), hosts: chips.map((c) => c.text), copied: true });

    // ---- 3. "Include Collaborator server location": off → chips + copy show the bare id ----
    await page.locator('#collab-include-server').uncheck();
    await page.waitForTimeout(250);
    const bare = await page.locator('#collab-tab-payloads .collab-pchip-val').evaluateAll((els) => els.map((e) => e.textContent.trim()));
    for (const b of bare) if (!/^[a-z0-9]{30}$/.test(b)) throw new Error('bare mode should show only the payload id: ' + b);
    await page.locator('#collab-copy-payloads').click();
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('Copied 2 payloads'), null, { timeout: 6000 });
    const clipBare = await page.evaluate(async () => await navigator.clipboard.readText());
    if (clipBare.includes('.oastify.com') || !clipBare.includes(bare[0])) throw new Error('bare copy should contain ids only: ' + clipBare.slice(0, 80));
    await page.locator('#collab-include-server').check();
    await page.waitForTimeout(250);
    step('includeServerLocation', { bare: bare[0], copiedBare: true });

    // ---- 4. second tab: "+" adds it, it is active and isolated from tab 1 ----
    await page.locator('#collab-tab-add').click();
    await page.waitForFunction(() => document.querySelectorAll('#collab-tabstrip .collab-ctab .collab-ctab-name').length === 2, null, { timeout: 8000 });
    const names2 = await page.locator('#collab-tabstrip .collab-ctab .collab-ctab-name').allInnerTexts();
    if (JSON.stringify(names2) !== JSON.stringify(['1', '2'])) throw new Error('second tab name wrong: ' + JSON.stringify(names2));
    const pane2 = await page.locator('#collab-tabpane').getAttribute('data-tab-id');
    if (await page.locator('#collab-tab-payloads .collab-pchip').count() !== 0) throw new Error('tab 2 should start without payloads');
    if (!(await page.locator('#collab-table-wrap').innerText()).includes('Tab 2 has no payloads yet')) throw new Error('tab 2 empty state wrong');
    await openTab(page, '1');
    await page.waitForFunction(() => document.querySelectorAll('#collab-tab-payloads .collab-pchip').length === 2, null, { timeout: 6000 });
    if (await page.locator('#collab-tabpane').getAttribute('data-tab-id') !== '1') throw new Error('tab 1 pane id wrong');
    step('tabs', { names: names2, tab2Empty: true, tab1Payloads: 2 });

    // ---- 5. hit payload #1 on the public Collaborator server, then Poll now ----
    const host = chips[0].text;
    const code = await hit(host, '/p17-tabs?who=smoke');
    if (code !== 200) throw new Error('payload host did not answer 200: ' + code);
    let rows = 0;
    for (let attempt = 0; attempt < 4 && rows === 0; attempt++) {
      await page.waitForTimeout(2500 + attempt * 1500);
      await page.locator('#collab-refresh').click();
      await page.waitForTimeout(1500);
      rows = await page.locator('#collab-table tbody tr[data-id]').count();
    }
    if (!rows) throw new Error('no interaction came back from polling.oastify.com for ' + host);
    const rowText = (await page.locator('#collab-table tbody').innerText()).replace(/\s+/g, ' ');
    if (!rowText.includes(chips[0].token)) throw new Error('interaction rows should carry the payload id: ' + rowText.slice(0, 200));
    const badges = await page.locator('#collab-table .collab-proto').allInnerTexts();
    if (!badges.includes('HTTP')) throw new Error('no HTTP badge in the rows: ' + JSON.stringify(badges));
    step('polledInteraction', { host, httpStatus: code, rows, badges, count: (await page.locator('#collab-count').innerText()).trim() });

    // ---- 6. detail tabs: the recorded request + the Collaborator response ----
    await page.locator('#collab-table tbody tr').filter({ has: page.locator('.collab-proto-http') }).first().click();
    await page.waitForFunction(() => (document.querySelector('#collab-detail')?.innerText || '').includes('Interaction #'), null, { timeout: 5000 });
    const dtabs = await page.locator('#collab-detail .collab-dtab').allInnerTexts();
    if (JSON.stringify(dtabs) !== JSON.stringify(['Description', 'Request to Collaborator', 'Response from Collaborator'])) throw new Error('detail tabs wrong: ' + JSON.stringify(dtabs));
    await page.locator('#collab-detail .collab-dtab[data-dtab="description"]').click();
    await page.waitForTimeout(200);
    const desc = (await page.locator('#collab-detail').innerText()).replace(/\s+/g, ' ');
    for (const want of ['Burp Collaborator', 'GET', '/p17-tabs', 'who=smoke', chips[0].token]) if (!desc.includes(want)) throw new Error('description missing ' + want + ': ' + desc.slice(0, 300));
    await page.locator('#collab-detail .collab-dtab[data-dtab="request"]').click();
    await page.waitForTimeout(200);
    const reqTxt = (await page.locator('#collab-detail').innerText()).replace(/\s+/g, ' ');
    if (!reqTxt.includes('GET /p17-tabs?who=smoke HTTP/1.1')) throw new Error('request tab missing the recorded request: ' + reqTxt.slice(0, 300));
    await page.locator('#collab-detail .collab-dtab[data-dtab="response"]').click();
    await page.waitForTimeout(200);
    const respTxt = (await page.locator('#collab-detail').innerText()).replace(/\s+/g, ' ');
    if (!/HTTP\/1\.1 200 OK/.test(respTxt)) throw new Error('response tab missing the Collaborator response: ' + respTxt.slice(0, 300));
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79-collaborator-tabs.png') });
    step('detail', { tabs: dtabs, description: true, request: true, response: true });

    // ---- 7. Comment column ----
    const httpRow = page.locator('#collab-table tbody tr').filter({ has: page.locator('.collab-proto-http') }).first();
    await httpRow.locator('.collab-comment').fill('tabs smoke comment');
    await httpRow.locator('.collab-comment').press('Tab');
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('Comment saved'), null, { timeout: 6000 });
    step('comment', { saved: 'tabs smoke comment' });

    // ---- 8. tab 2 sees none of tab 1's interactions ----
    await openTab(page, '2');
    if (await page.locator('#collab-table tbody tr[data-id]').count() !== 0) throw new Error('tab 2 must not list tab 1 interactions');
    await openTab(page, '1');
    await page.waitForFunction(() => document.querySelectorAll('#collab-table tbody tr[data-id]').length >= 1, null, { timeout: 6000 });
    step('tabIsolation', { tab2Rows: 0, tab1Rows: await page.locator('#collab-table tbody tr[data-id]').count() });

    // ---- 9. settings: Burp Collaborator config persists; New session key resets the payload counter ----
    await settingsTab(page);
    await page.locator('#bc-poll').fill('9');
    await page.locator('#bc-save').click();
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('Burp Collaborator settings saved'), null, { timeout: 6000 });
    const biidBefore = await page.locator('#bc-hint').innerText();
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 10000 });
    await nav(page, 'collaborator');
    await page.waitForSelector('#collab-tabstrip', { timeout: 10000 });
    await settingsTab(page);
    if ((await page.locator('#bc-poll').inputValue()) !== '9') throw new Error('Burp Collaborator poll interval did not persist: ' + await page.locator('#bc-poll').inputValue());
    if ((await page.locator('#bc-domain').inputValue()) !== 'oastify.com') throw new Error('Burp Collaborator domain changed unexpectedly');
    const namesAfter = await page.locator('#collab-tabstrip .collab-ctab .collab-ctab-name').allInnerTexts();
    if (JSON.stringify(namesAfter) !== JSON.stringify(['1', '2'])) throw new Error('tabs did not persist: ' + JSON.stringify(namesAfter));
    await __dlg.plan(page, { accept: true });
    await page.locator('#bc-newsession').click();
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('New Burp Collaborator session key'), null, { timeout: 6000 });
    const biidAfter = await page.locator('#bc-hint').innerText();
    if (biidAfter === biidBefore) throw new Error('new session key did not change the biid');
    if (!(await page.locator('#bc-status').innerText()).includes('0 payloads')) throw new Error('new session should reset the payload counter: ' + await page.locator('#bc-status').innerText());
    step('settingsAndSession', { pollInterval: 9, tabsPersisted: namesAfter, newSessionKey: true });

    // ---- 10. closing tabs: × removes tab 1 (the Settings tab is active after the reload), then tab 2 → falls back to Settings ----
    await page.locator('#collab-tabstrip .collab-ctab-close').first().click();
    await page.waitForFunction(() => document.querySelectorAll('#collab-tabstrip .collab-ctab .collab-ctab-name').length === 1, null, { timeout: 6000 });
    const namesAfterClose = await page.locator('#collab-tabstrip .collab-ctab .collab-ctab-name').allInnerTexts();
    if (JSON.stringify(namesAfterClose) !== JSON.stringify(['2'])) throw new Error('closing tab 1 should leave tab 2: ' + JSON.stringify(namesAfterClose));
    await page.locator('#collab-tabstrip .collab-ctab-close').first().click();
    await page.waitForFunction(() => !document.querySelector('#collab-tabstrip .collab-ctab'), null, { timeout: 6000 });
    await page.waitForSelector('#collab-start', { timeout: 6000 });
    step('closeTabs', { closed: '1', remaining: namesAfterClose, fallback: 'settings' });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('COLLABORATOR TABS SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r79-collaborator-tabs-failure.png') }); } catch (_) {}
  } finally { await browser.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'collaborator-tabs-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
