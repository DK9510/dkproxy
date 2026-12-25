// R79 P29 smoke — Intruder payload sets the Burp way + Burp's built-in payload lists + Ctrl+E.
//   1. payload set count follows the ~...~ positions; "Payload set:" dropdown picks the set that is
//      edited (one set rendered at a time, no "+ Add payload set", no dead "Payload position" select),
//   2. position 1 and position 2 keep their own lists (the Burp screenshot's cluster bomb case),
//   3. "Add from list..." appends one of Burp's built-in payload lists (Go side, from burpsuite.jar),
//   4. Ctrl+E wraps the selection in the request template into ~...~ and the set count follows,
//   5. a cluster bomb run proves every position sends its own set's payloads.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.R79P29_ORIGIN_PORT || 19893);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('OK ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(250); }
async function setTemplate(page, text) { const ta = page.locator('#it-grid textarea.msg-textarea').first(); await ta.waitFor({ timeout: 8000 }); await ta.fill(text); await page.waitForTimeout(200); }
async function closeResultsPopup(page) { const b = page.locator('#it-popup-close'); if (await b.count()) { await b.click(); await page.waitForTimeout(250); } }
async function showWindowPane(page, name) {
  const btn = page.locator(`#it-win-rail .it-rail-btn[data-itrail="${name}"]`);
  if (await btn.count() && !(await btn.evaluate((b) => b.classList.contains('active')))) { await btn.click(); await page.waitForTimeout(250); }
}
async function toastText(page) { const t = page.locator('.toast').last(); return (await t.count()) ? (await t.innerText()).replace(/\s+/g, ' ').trim() : ''; }
async function setOpts(page) { return page.locator('#it-payload-set option').evaluateAll((os) => os.map((o) => o.textContent.trim())); }
async function payloadValues(page) { return page.locator('#it-right .pset-values').first().inputValue(); }

(async () => {
  const seen = [];
  const origin = http.createServer((req, res) => { seen.push(req.url); res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('ran=' + req.url); });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  const page = await context.newPage();
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'r79p29-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(500);

    await nav(page, 'intruder');
    await page.waitForSelector('#it-host', { timeout: 10000 });
    await page.locator('#it-host').fill('127.0.0.1');
    await page.locator('#it-port').fill(String(ORIGIN_PORT));
    await page.locator('#it-scheme').selectOption('http');
    await page.locator('#it-attack').selectOption('cluster_bomb');
    await page.waitForTimeout(150);
    // the Burp screenshot's cluster bomb request: 4 positions (2 in the query string, 2 in the body)
    await setTemplate(page, `POST /example?p1=~p1val~&p2=~p2val~ HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\nCookie: c=cval\nContent-Type: application/x-www-form-urlencoded\n\np3=~p3val~&p4=~p4val~`);
    await page.waitForTimeout(300);

    // ---- 1. one payload set per position, picked from the "Payload set:" dropdown ----
    const opts = await setOpts(page);
    if (opts.length !== 4) throw new Error('cluster bomb with 4 positions should offer 4 payload sets, got ' + JSON.stringify(opts));
    if (opts[0] !== '1 \u2014 p1val' || opts[1] !== '2 \u2014 p2val' || opts[2] !== '3 \u2014 p3val' || opts[3] !== '4 \u2014 p4val') throw new Error('payload set options should name the position they replace: ' + JSON.stringify(opts));
    const layout = await page.evaluate(() => ({
      label: (document.querySelector('label[for="it-payload-set"]') || {}).textContent || '',
      sets: document.querySelectorAll('#it-right .pset').length,
      types: document.querySelectorAll('#it-right .pset-type').length,
      sub: (document.querySelector('#it-right .pset-sub') || {}).textContent || '',
      addSet: !!document.querySelector('#it-add-set'),
      deadSelect: !!document.querySelector('#it-pos-filter'),
      addList: !!document.querySelector('#it-right .pset-addlist-sel'),
      addFromList: (document.querySelector('#it-right .pset-addlist-sel') || {}).options ? Array.from(document.querySelector('#it-right .pset-addlist-sel').options).slice(0, 3).map((o) => o.textContent) : [],
    }));
    if (layout.label !== 'Payload set:') throw new Error('the payload set selector label should be "Payload set:", got ' + layout.label);
    if (layout.sets !== 1 || layout.types !== 1) throw new Error('only the selected payload set should be rendered: ' + JSON.stringify(layout));
    if (layout.addSet) throw new Error('#it-add-set still exists — payload sets must follow the positions');
    if (layout.deadSelect) throw new Error('#it-pos-filter (the dead "All payload positions" select) is still rendered');
    if (layout.sub !== 'Payload set 1 of 4') throw new Error('missing the "Payload set 1 of 4" tag: ' + layout.sub);
    if (!layout.addList) throw new Error('the "Add from list..." dropdown is missing');
    step('payloadSetsFollowPositions', { options: opts, ...layout });

    // ---- 2. position 1 and position 2 hold their own lists ----
    const p1 = 'test\ntestq2424\ntest235rt324r\ntest325';
    await page.locator('#it-right .pset-values').first().fill(p1);
    await page.waitForTimeout(200);
    const count1 = await page.locator('#it-payload-count').innerText();
    if (count1 !== '4') throw new Error('Payload count should be the selected set\'s 4 payloads, got ' + count1);
    await page.locator('#it-payload-set').selectOption('1');
    await page.waitForTimeout(250);
    if ((await payloadValues(page)) !== '') throw new Error('payload set 2 should start empty for its own list');
    await page.locator('#it-right .pset-values').first().fill('secondA\nsecondB\nsecondC');
    await page.waitForTimeout(200);
    const count2 = await page.locator('#it-payload-count').innerText();
    if (count2 !== '3') throw new Error('Payload count should follow the selected set (3), got ' + count2);
    await page.locator('#it-payload-set').selectOption('0');
    await page.waitForTimeout(250);
    const back1 = await payloadValues(page);
    if (back1 !== p1) throw new Error('payload set 1 lost its list: ' + JSON.stringify(back1));
    await page.locator('#it-payload-set').selectOption('1');
    await page.waitForTimeout(250);
    const back2 = await payloadValues(page);
    if (back2 !== 'secondA\nsecondB\nsecondC') throw new Error('payload set 2 lost its list: ' + JSON.stringify(back2));
    step('perPositionPayloadLists', { set1: p1.split('\n').length, set2: back2.split('\n').length, count1, count2 });

    // ---- 3. "Add from list..." appends a built-in Burp payload list ----
    const sel = page.locator('#it-right .pset-addlist-sel');
    if (!(await sel.count())) throw new Error('"Add from list..." is not in the Payloads pane');
    // the dropdown is built from the Go catalogue (App.IntruderWordlists): two optgroups, Burp's 14
    // sample lists first, and the counts come from the embedded files
    const dd = await sel.evaluate((s) => ({
      groups: Array.from(s.querySelectorAll('optgroup')).map((g) => ({ label: g.label, n: g.querySelectorAll('option').length })),
      sample: Array.from(s.querySelectorAll('optgroup')[0] ? s.querySelectorAll('optgroup')[0].querySelectorAll('option') : []).map((o) => o.textContent.trim()),
      all: Array.from(s.options).map((o) => o.textContent.trim()),
    }));
    if (dd.groups.length !== 2 || dd.groups[0].n !== 14) throw new Error('the dropdown should carry Burp\'s 14 sample lists in the first group: ' + JSON.stringify(dd.groups));
    for (const need of ['Fuzzing - quick', 'Fuzzing - full', 'Usernames', 'Passwords', 'Short words', 'a-z', 'A-Z', '0-9', 'Directories - short', 'Directories - long', 'Filenames - short', 'Filenames - long', 'Extensions - short', 'Extensions - long']) {
      if (!dd.sample.some((x) => x.startsWith(need + ' ('))) throw new Error('Burp\'s dropdown list is missing: ' + need + ' in ' + JSON.stringify(dd.sample));
    }
    if (!dd.all.some((x) => /^a-z \(26\)$/.test(x)) || !dd.all.some((x) => /^Short words \(27771\)$/.test(x)) || !dd.all.some((x) => /^Passwords \(3424\)$/.test(x))) throw new Error('dropdown entries/counts wrong: ' + JSON.stringify(dd.all.slice(0, 10)));
    const lists = { n: dd.all.length, samples: dd.sample };
    await sel.selectOption('a-z');
    await page.waitForFunction(() => (document.querySelector('#it-right .pset-values') || {}).value.split('\n').length === 29, null, { timeout: 8000 });
    const afterAdd = await payloadValues(page);
    const addToast = await toastText(page);
    if (!/Added 26 payload\(s\) from .a-z./.test(addToast)) throw new Error('missing the add-from-list toast: ' + addToast);
    if (!afterAdd.startsWith('secondA\nsecondB\nsecondC\na\nb\nc') || !afterAdd.endsWith('\nz')) throw new Error('the a-z list was not appended to payload set 2: ' + JSON.stringify(afterAdd.slice(0, 40)));
    if ((await page.locator('#it-payload-count').innerText()) !== '29') throw new Error('payload count after Add from list should be 29');
    step('addFromBurpList', { lists: lists.n, samples: lists.samples.length, appended: 26, total: 29, toast: addToast });

    // ---- 4. Ctrl+E wraps the selection into ~...~ and the set count follows ----
    await page.locator('#it-attack').selectOption('sniper');
    await page.waitForTimeout(200);
    await setTemplate(page, `GET /a?x=foo&y=~y~ HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\n\n`);
    await page.waitForTimeout(250);
    const before = await setOpts(page);
    if (before.length !== 1) throw new Error('sniper should offer 1 payload set, got ' + JSON.stringify(before));
    await page.evaluate(() => {
      const t = document.querySelector('#it-grid textarea.msg-textarea');
      const i = t.value.indexOf('foo');
      t.focus(); t.setSelectionRange(i, i + 3);
    });
    await page.keyboard.press('Control+e');
    await page.waitForTimeout(350);
    const tpl = await page.locator('#it-grid textarea.msg-textarea').first().inputValue();
    if (!tpl.includes('x=~foo~')) throw new Error('Ctrl+E did not wrap the selection: ' + JSON.stringify(tpl.split('\n')[0]));
    const after = await setOpts(page);
    if (after.length !== 1 || after[0] !== '1 \u2014 foo') throw new Error('the sniper payload set should now name the wrapped position: ' + JSON.stringify(after));
    await page.locator('#it-attack').selectOption('pitchfork');
    await page.waitForTimeout(250);
    const afterPitchfork = await setOpts(page);
    if (afterPitchfork.length !== 2 || afterPitchfork[0] !== '1 \u2014 foo' || afterPitchfork[1] !== '2 \u2014 y') throw new Error('pitchfork should offer one payload set per position after Ctrl+E: ' + JSON.stringify(afterPitchfork));
    const ctrlToast = await toastText(page);
    if (!/Added payload position around .foo./.test(ctrlToast)) throw new Error('missing the Ctrl+E toast: ' + ctrlToast);
    step('ctrlEWrapsSelection', { line: tpl.split('\n')[0], sniperSets: after, pitchforkSets: afterPitchfork, toast: ctrlToast });

    // ---- 5. cluster bomb: every position sends its own set's payloads ----
    await page.locator('#it-attack').selectOption('cluster_bomb');
    await setTemplate(page, `GET /cb?a=~a~&b=~b~ HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\n\n`);
    await page.waitForTimeout(300);
    await page.locator('#it-payload-set').selectOption('0');
    await page.waitForTimeout(200);
    await page.locator('#it-right .pset-values').first().fill('A1\nA2');
    await page.locator('#it-payload-set').selectOption('1');
    await page.waitForTimeout(200);
    await page.locator('#it-right .pset-values').first().fill('B1\nB2\nB3');
    await page.waitForTimeout(200);
    const reqCount = await page.locator('#it-request-count').innerText();
    if (reqCount !== '7') throw new Error('cluster bomb 2x3 should estimate 7 requests (6 payloads + baseline), got ' + reqCount);
    seen.length = 0;
    await page.locator('#it-start').click();
    await page.waitForFunction(() => document.querySelectorAll('#intruder-table tbody tr').length === 7, null, { timeout: 30000 });
    await page.waitForFunction(() => !document.querySelector('#it-stop') || document.querySelector('#it-stop').disabled, null, { timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(400);
    const urls = seen.slice().sort().join(' ');
    for (const want of ['/cb?a=A1&b=B1', '/cb?a=A1&b=B2', '/cb?a=A1&b=B3', '/cb?a=A2&b=B1', '/cb?a=A2&b=B2', '/cb?a=A2&b=B3']) {
      if (!urls.includes(want)) throw new Error('cluster bomb did not send ' + want + ': ' + urls);
    }
    step('clusterBombPerPositionPayloads', { requests: seen.length, urls: seen.slice(0, 6) });

    // ---- 6. the attack window's Payloads panel speaks the same language ----
    await showWindowPane(page, 'payloads');
    const win = await page.evaluate(() => ({
      label: (document.querySelector('label[for="itw-set"]') || {}).textContent || '',
      opts: Array.from(document.querySelectorAll('#itw-set option')).map((o) => o.textContent.trim()),
      addList: !!document.querySelector('#itw-add-from-list'),
      allOption: Array.from(document.querySelectorAll('#itw-set option')).some((o) => o.value === 'all'),
    }));
    if (win.label !== 'Payload set:') throw new Error('attack window selector label should be "Payload set:", got ' + win.label);
    if (win.opts.length !== 2 || win.opts[0] !== '1 \u2014 a' || win.opts[1] !== '2 \u2014 b') throw new Error('attack window payload set options wrong: ' + JSON.stringify(win.opts));
    if (win.allOption) throw new Error('the dead "All payload positions" option is still in the attack window');
    if (!win.addList) throw new Error('the attack window has no "Add from list..." dropdown');
    await page.locator('#itw-set').selectOption('1');
    await page.waitForTimeout(300);
    const winVals = await page.locator('#itw-values').inputValue();
    if (winVals !== 'B1\nB2\nB3') throw new Error('attack window payload set 2 shows ' + JSON.stringify(winVals));
    step('attackWindowPayloadSets', { ...win, values: winVals.split('\n').length });
    await closeResultsPopup(page);
    await page.screenshot({ path: path.join(SHOT_DIR, 'p29-intruder-payload-sets.png') });

    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.slice(0, 3).join(' | '));
    console.log('INTRUDER PAYLOAD SETS SMOKE PASSED');
  } catch (e) {
    console.error('INTRUDER PAYLOAD SETS SMOKE FAILED:', e.message);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'p29-intruder-payload-sets-fail.png') }); } catch (_) {}
    process.exitCode = 1;
  } finally {
    console.log('RESULT_JSON=' + JSON.stringify({ ok: !process.exitCode, steps: Object.keys(results.steps), errors: results.errors.slice(0, 5) }));
    await browser.close().catch(() => {});
    origin.close();
  }
})();
