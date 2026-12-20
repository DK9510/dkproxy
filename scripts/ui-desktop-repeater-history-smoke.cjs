// Repeater history + Burp Send menu smoke (R79 P5):
//   - the Scanner tab is gone from the nav strip, and Target → Issues hosts the findings list
//   - Repeater toolbar: Send split button with Burp's "Group send options" dropdown, and the
//     ‹ ▾ › history control listing past request/response pairs as "N. url"
//   - every send is stored per tab (project DB): the list, back/forward and the panes survive
//     a page reload
//   - tabs are grouped from the tab context menu (Add to group / Remove from group) and the
//     group send modes in the Send menu act on the active tab's group
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.ORIGIN_PORT || 19391);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(260); }
const tidy = (s) => String(s || '').replace(/\s+/g, ' ').trim();

(async () => {
  const hits = [];
  const origin = http.createServer((req, res) => {
    hits.push(req.url);
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('history-origin ' + req.url);
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  let dialogValue = 'grp-one';
  page.on('dialog', async (d) => { try { await d.accept(dialogValue); } catch (_) {} });
  const projectName = 'rphist-' + Date.now();
  const setTemplate = async (raw) => {
    await page.locator('#rp-grid textarea.msg-textarea').first().fill(raw);
    await page.waitForTimeout(120);
  };
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(600);

    // ---- 1. Scanner tab gone, Issues live under Target ----
    const tabIds = await page.locator('#nav-tabs .nav-tab').evaluateAll((els) => els.map((e) => e.dataset.tab));
    if (tabIds.includes('scanner')) throw new Error('Scanner tab is still in the nav: ' + tabIds.join(','));
    if (!tabIds.includes('target')) throw new Error('Target tab missing: ' + tabIds.join(','));
    step('scannerTabRemoved', { tabs: tabIds.length, hasScanner: false });
    await nav(page, 'target');
    await page.locator('#view .subtab[data-tsub="issues"]').click();
    await page.waitForSelector('#sc-issues-layout', { timeout: 8000 });
    await page.waitForFunction(() => /Showing \d+ of \d+ issue/.test(document.querySelector('#sc-issue-summary')?.textContent || ''), null, { timeout: 10000 });
    const issuesHead = tidy(await page.locator('#sc-issue-summary').innerText());
    if (!/Showing \d+ of \d+ issue/.test(issuesHead)) throw new Error('Target → Issues did not render the findings list: ' + issuesHead);
    step('targetIssues', { summary: issuesHead, subTabs: await page.locator('#view .subtab[data-tsub]').evaluateAll((e) => e.map((x) => x.dataset.tsub)) });

    // ---- 2. Repeater toolbar: Send split button + history control ----
    await nav(page, 'repeater');
    await page.waitForSelector('#rp-toolbar', { timeout: 10000 });
    for (const id of ['#rp-send', '#rp-send-menu', '#rp-hist-menu', '#rp-hist-prev', '#rp-hist-next', '#rp-send-dropdown', '#rp-hist-dropdown']) {
      if (await page.locator(id).count() !== 1) throw new Error('Repeater toolbar control missing: ' + id);
    }
    if (await page.locator('#rp-send-group-seq').isVisible()) throw new Error('group send buttons must live in the Send dropdown, not the toolbar');
    if (await page.locator('#rp-history').count() !== 0) throw new Error('the old History <select> is still rendered');
    step('toolbar', { send: true, sendMenu: true, history: true, legacyGroupButtons: false });

    // ---- 3. Send twice: the history list grows, numbered newest-first by URL ----
    await page.locator('#rp-scheme').selectOption('http');
    await page.locator('#rp-host').fill('127.0.0.1');
    await page.locator('#rp-port').fill(String(ORIGIN_PORT));
    await setTemplate(`GET /first/~x~ HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\n\n`);
    await page.locator('#rp-send').click();
    await page.waitForFunction(() => /200/.test(document.querySelector('#rp-status')?.textContent || ''), null, { timeout: 15000 });
    await setTemplate(`GET /second HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\n\n`);
    await page.locator('#rp-send').click();
    await page.waitForFunction(() => /second/.test(document.querySelector('#rp-main')?.innerText || '') && /200/.test(document.querySelector('#rp-status')?.textContent || ''), null, { timeout: 15000 });
    await page.waitForTimeout(300);
    await page.locator('#rp-hist-menu').click();
    await page.waitForSelector('#rp-hist-dropdown:not([hidden])', { timeout: 5000 });
    const entries = await page.locator('#rp-hist-dropdown .rp-dd-item').allInnerTexts();
    if (entries.length !== 2) throw new Error('want 2 history entries, got ' + JSON.stringify(entries));
    if (!entries[0].startsWith('2. ') || !entries[1].startsWith('1. ')) throw new Error('history list is not numbered newest-first: ' + JSON.stringify(entries));
    if (!entries[0].includes('/second') || !entries[1].includes('/first')) throw new Error('history entries do not show the URLs: ' + JSON.stringify(entries));
    step('historyList', { entries: entries.map(tidy), numberedNewestFirst: true });
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79-repeater-history-menu.png') });

    // ---- 4. Picking a past entry restores that request AND its response ----
    await page.locator('#rp-hist-dropdown .rp-dd-item').nth(1).click();
    await page.waitForTimeout(500);
    const reqText = await page.locator('#rp-grid textarea.msg-textarea').first().inputValue();
    const respText = await page.locator('#rp-grid textarea.msg-textarea').nth(1).inputValue().catch(() => '');
    if (!/\/first/.test(reqText)) throw new Error('history entry did not restore the request: ' + reqText.slice(0, 120));
    if (!/history-origin \/first/.test(respText)) throw new Error('history entry did not restore its response: ' + respText.slice(0, 160));
    step('entryRestoresBoth', { request: '/first', responseMatches: true });

    // ---- 5. ‹ / › step through the history ----
    await page.locator('#rp-hist-next').click();
    await page.waitForTimeout(500);
    const afterNext = await page.locator('#rp-grid textarea.msg-textarea').first().inputValue();
    if (!/\/second/.test(afterNext)) throw new Error('forward arrow did not return to the newest entry: ' + afterNext.slice(0, 120));
    await page.locator('#rp-hist-prev').click();
    await page.waitForTimeout(500);
    const afterPrev = await page.locator('#rp-grid textarea.msg-textarea').first().inputValue();
    if (!/\/first/.test(afterPrev)) throw new Error('back arrow did not go to the older entry: ' + afterPrev.slice(0, 120));
    step('historyArrows', { next: 'newest', prev: 'older' });

    // ---- 6. The history is stored: it survives a reload ----
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await nav(page, 'repeater');
    await page.waitForSelector('#rp-toolbar', { timeout: 10000 });
    await page.waitForFunction(() => !document.querySelector('#rp-hist-menu')?.disabled, null, { timeout: 8000 });
    await page.locator('#rp-hist-menu').click();
    await page.waitForSelector('#rp-hist-dropdown:not([hidden])', { timeout: 5000 });
    const afterReload = await page.locator('#rp-hist-dropdown .rp-dd-item').allInnerTexts();
    if (afterReload.length !== 2) throw new Error('history did not persist across reload: ' + JSON.stringify(afterReload));
    if (!afterReload[1].includes('/first')) throw new Error('persisted history lost the first request: ' + JSON.stringify(afterReload));
    step('historyPersisted', { entries: afterReload.map(tidy) });
    await page.keyboard.press('Escape');

    // ---- 7. Send ▾ : Burp's Group send options ----
    await page.locator('#rp-send-menu').click();
    await page.waitForSelector('#rp-send-dropdown:not([hidden])', { timeout: 5000 });
    const sendItems = (await page.locator('#rp-send-dropdown button[data-send-mode]').allInnerTexts()).map(tidy);
    const want = [
      'Send (current tab) Ctrl+Space',
      'Send group in sequence (single connection)',
      'Send group in sequence (separate connections)',
      'Send group in parallel (single-packet attack)',
    ];
    if (JSON.stringify(sendItems) !== JSON.stringify(want)) throw new Error('Send menu items wrong: ' + JSON.stringify(sendItems));
    const head = tidy(await page.locator('#rp-send-dropdown .rp-dd-head').innerText());
    if (!/Group send options/.test(head)) throw new Error('Send menu header missing: ' + head);
    // no group yet -> the three group modes are disabled, Send (current tab) is the checked one
    for (const id of ['#rp-send-group-single', '#rp-send-group-seq', '#rp-send-group-par']) {
      if (!(await page.locator(id).isDisabled())) throw new Error('group send option should be disabled without a group: ' + id);
    }
    if (await page.locator('#rp-send-current').getAttribute('aria-checked') !== 'true') throw new Error('Send (current tab) should be the current mode');
    step('sendMenu', { items: sendItems, header: head, groupDisabled: true });
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79-repeater-send-menu.png') });
    await page.keyboard.press('Escape');

    // ---- 8. Tab context menu (Burp shape) + "Add tab to group ▸" flyout ----
    await page.locator('#repeater-tabs .rtab').first().click({ button: 'right' });
    await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 5000 });
    const ctxText = tidy(await page.locator('#ctx-menu').innerText());
    const ctxItems = await page.locator('#ctx-menu > button[data-act]').evaluateAll((els) => els.map((e) => ({ act: e.dataset.act, text: e.innerText.trim(), disabled: e.disabled })));
    for (const want of ['Rename tab', 'Close tab', 'Close other tabs', 'Close tabs to the left', 'Close tabs to the right', 'Add tab to group', 'Reopen closed tab']) {
      if (!ctxText.includes(want)) throw new Error('tab context menu missing "' + want + '": ' + ctxText.slice(0, 240));
    }
    if (/Send to Intruder|Change request method|Copy as curl/.test(ctxText)) throw new Error('tab context menu should not carry the request actions (Burp keeps them on the message editor): ' + ctxText.slice(0, 200));
    if (ctxItems[0].act !== 'rename') throw new Error('first tab menu item should be Rename tab, got ' + JSON.stringify(ctxItems[0]));
    await page.locator('#ctx-tab-group-row .ctx-sub-toggle').click();
    await page.waitForFunction(() => { const sub = document.querySelector('#ctx-tab-group-sub'); return !!sub && sub.offsetParent !== null; }, null, { timeout: 4000 });
    const subText = tidy(await page.locator('#ctx-tab-group-sub').innerText());
    if (!/New tab group…/.test(subText)) throw new Error('Add tab to group flyout missing "New tab group…": ' + subText);
    dialogValue = 'grp-one';
    await page.locator('#ctx-tab-group-sub button[data-group="__new__"]').click();
    await page.waitForFunction(() => !!document.querySelector('#repeater-tabs .rtab .rtab-dot'), null, { timeout: 6000 });
    await page.locator('#rp-send-menu').click();
    await page.waitForSelector('#rp-send-dropdown:not([hidden])', { timeout: 5000 });
    if (await page.locator('#rp-send-group-seq').isDisabled()) throw new Error('group send options must enable once the tab is in a group');
    await page.keyboard.press('Escape');
    // A grouped tab: the flyout ticks its own group and adds Remove from group / Rename group / Close all.
    await page.locator('#repeater-tabs .rtab').first().click({ button: 'right' });
    await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 5000 });
    await page.locator('#ctx-tab-group-row .ctx-sub-toggle').click();
    await page.waitForFunction(() => { const sub = document.querySelector('#ctx-tab-group-sub'); return !!sub && sub.offsetParent !== null; }, null, { timeout: 4000 });
    const sub2 = tidy(await page.locator('#ctx-tab-group-sub').innerText());
    if (!/Remove from group/.test(sub2) || !/Rename group…/.test(sub2) || !/Close all tabs in group/.test(sub2)) throw new Error('grouped tab flyout missing group actions: ' + sub2);
    const ticked = (await page.locator('#ctx-tab-group-sub button[data-group="grp-one"] .ctx-check').innerText()).trim();
    if (ticked !== '\u2713') throw new Error('the tab\u2019s own group should be ticked in the flyout, got ' + JSON.stringify(ticked));
    step('tabGroupMenu', { items: ctxItems.map((i) => i.text), flyout: sub2.slice(0, 60), added: 'grp-one', ticked, groupSendEnabled: true, hasRemove: true });

    // ---- 9. Group send in sequence (separate connections) sends both tabs ----
    await page.keyboard.press('Escape');
    await page.locator('#rtab-add').click();
    await page.waitForTimeout(400);
    await page.locator('#rp-grid textarea.msg-textarea').first().fill(`GET /group-second HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\n\n`);
    await page.locator('#rp-scheme').selectOption('http');
    await page.locator('#rp-host').fill('127.0.0.1');
    await page.locator('#rp-port').fill(String(ORIGIN_PORT));
    await page.locator('#repeater-tabs .rtab').last().click({ button: 'right' });
    await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 5000 });
    await page.locator('#ctx-tab-group-row .ctx-sub-toggle').click();
    await page.waitForFunction(() => { const sub = document.querySelector('#ctx-tab-group-sub'); return !!sub && sub.offsetParent !== null; }, null, { timeout: 4000 });
    await page.locator('#ctx-tab-group-sub button[data-group="grp-one"]').click();
    await page.waitForTimeout(400);
    hits.length = 0;
    await page.locator('#rp-send-menu').click();
    await page.waitForSelector('#rp-send-dropdown:not([hidden])', { timeout: 5000 });
    await page.locator('#rp-send-group-seq').click();
    await page.waitForFunction(() => /2 of 2|group .* sent|sent \(sequence\)/i.test(document.body.innerText), null, { timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(1200);
    const groupHits = hits.slice();
    // tab 1 still holds the last draft it sent (/second); the new tab was given /group-second.
    if (!groupHits.some((h) => h.includes('/second')) || !groupHits.some((h) => h.includes('/group-second'))) {
      throw new Error('group send did not send every tab in the group: ' + JSON.stringify(groupHits));
    }
    step('groupSend', { hits: groupHits, mode: 'sequence (separate connections)' });

    const failed = results.errors.length;
    fs.writeFileSync(path.join(SHOT_DIR, 'repeater-history-smoke-result.json'), JSON.stringify(results, null, 2));
    console.log('REPEATER HISTORY SMOKE ' + (failed ? 'FAILED' : 'PASSED') + ' (' + Object.keys(results.steps).length + ' steps)');
    console.log('RESULT_JSON=' + JSON.stringify({ ok: failed === 0, steps: Object.keys(results.steps), errors: results.errors }));
    await browser.close();
    origin.close();
    process.exit(failed ? 1 : 0);
  } catch (e) {
    console.error('REPEATER HISTORY SMOKE FAILED:', e.message);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r79-repeater-history-failure.png') }); } catch (_) {}
    try { fs.writeFileSync(path.join(SHOT_DIR, 'repeater-history-smoke-result.json'), JSON.stringify(results, null, 2)); } catch (_) {}
    console.log('RESULT_JSON=' + JSON.stringify({ ok: false, failure: e.message, steps: Object.keys(results.steps), errors: results.errors }));
    await browser.close().catch(() => {});
    origin.close();
    process.exit(1);
  }
})();
