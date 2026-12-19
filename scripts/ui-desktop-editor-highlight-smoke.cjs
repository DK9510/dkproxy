// Message editor syntax highlighting smoke: Pretty/Raw highlight overlay for request/response
// HTTP start line, header names/values, JSON keys/strings/numbers/booleans; overlay matches
// textarea text & scroll; transparent textarea when idle, normal text on focus; editable
// Repeater overlay updates on input; screenshot.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.ORIGIN_PORT || 19325);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(200); }
function sendViaProxy(proxy, target, method = 'GET', body = '', headers = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(target);
    const req = http.request({ host: proxy.host, port: proxy.port, method, path: target, headers: { Host: u.host, Connection: 'close', ...headers, ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}) }, timeout: 12000 }, (res) => {
      let b = ''; res.on('data', (d) => b += d); res.on('end', () => resolve({ status: res.statusCode, body: b }));
    });
    req.on('error', reject); req.setTimeout(12000, () => req.destroy(new Error('timeout'))); req.end(body || '');
  });
}
(async () => {
  const items = [];
  for (let i = 1; i <= 26; i++) items.push({ id: i, name: 'item-' + i, active: i % 2 === 0, score: i * 1.5 });
  const respObj = { user: 'alice', count: 3, ok: true, nested: { role: 'admin', tags: ['a', 'b'] }, items };
  const respBody = JSON.stringify(respObj);
  let lastBody = '';
  const origin = http.createServer((req, res) => {
    let b = ''; req.on('data', (d) => b += d); req.on('end', () => {
      if (req.method === 'POST') lastBody = b;
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'X-Demo': 'yes' });
      res.end(respBody);
    });
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'editor-hl-' + Date.now();
  const pane = (i) => page.locator('#hd-grid .msg-pane').nth(i);
  const styleOf = async (loc) => loc.evaluate((ta) => { const cs = getComputedStyle(ta); return { color: cs.color, bg: cs.backgroundColor, fill: cs.webkitTextFillColor }; });
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(600);
    const proxyText = (await page.locator('#proxy-addr-text').innerText()).trim();
    const [ph, pp] = proxyText.split(':');
    const proxy = { host: ph || '127.0.0.1', port: Number(pp || 8080) };
    const reqBody = '{"name":"bob","n":1,"flag":false,"list":["x",2,null]}';
    await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/json?x=1`, 'POST', reqBody, { 'Content-Type': 'application/json' });
    await page.waitForTimeout(700);
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 10000 });
    await page.locator('#history-table tbody tr').first().click();
    await page.waitForSelector('#hd-grid .msg-pane', { timeout: 8000 });
    await page.waitForTimeout(500);

    // ---- response Pretty highlight ----
    const rp = pane(1);
    if (await rp.locator('.msg-highlight').count() !== 1) throw new Error('response Pretty highlight overlay missing');
    const prettyInfo = await rp.evaluate((p) => {
      const ta = p.querySelector('textarea.msg-textarea'); const hl = p.querySelector('.msg-highlight');
      const count = (sel) => hl.querySelectorAll(sel).length;
      return {
        equal: hl.textContent === ta.value, cls: hl.className,
        tokens: { start: count('.hl-start'), hname: count('.hl-hname'), hval: count('.hl-hval'), key: count('.hl-key'), str: count('.hl-str'), num: count('.hl-num'), bool: count('.hl-bool'), punct: count('.hl-punct') },
        hasKeyUser: Array.from(hl.querySelectorAll('.hl-key')).some((s) => s.textContent === '"user"'),
        hasStrAlice: Array.from(hl.querySelectorAll('.hl-str')).some((s) => s.textContent === '"alice"'),
        hasNum3: Array.from(hl.querySelectorAll('.hl-num')).some((s) => s.textContent === '3'),
        hasBoolTrue: Array.from(hl.querySelectorAll('.hl-bool')).some((s) => s.textContent === 'true'),
        hasNull: Array.from(hl.querySelectorAll('.hl-bool')).some((s) => s.textContent === 'null'),
        hlText: hl.textContent.slice(0, 70),
      };
    });
    if (!prettyInfo.equal) throw new Error('overlay text differs from textarea text (Pretty)');
    if (!prettyInfo.cls.includes('pretty')) throw new Error('pretty highlight class missing');
    for (const [k, v] of Object.entries(prettyInfo.tokens)) if (!v) throw new Error('missing token ' + k + ': ' + JSON.stringify(prettyInfo.tokens));
    if (!prettyInfo.hasKeyUser || !prettyInfo.hasStrAlice || !prettyInfo.hasNum3 || !prettyInfo.hasBoolTrue) throw new Error('JSON token colors incomplete: ' + JSON.stringify(prettyInfo));
    const stIdle = await styleOf(rp.locator('textarea.msg-textarea'));
    if (stIdle.color !== 'rgba(0, 0, 0, 0)') throw new Error('idle textarea text should be transparent (overlay visible): ' + JSON.stringify(stIdle));
    await rp.locator('textarea.msg-textarea').click();
    await page.waitForTimeout(150);
    const stFocus = await styleOf(rp.locator('textarea.msg-textarea'));
    if (stFocus.color === 'rgba(0, 0, 0, 0)' || stFocus.webkitTextFillColor === 'rgba(0, 0, 0, 0)') throw new Error('focused textarea text should be visible: ' + JSON.stringify(stFocus));
    if (stFocus.bg === 'rgba(0, 0, 0, 0)') throw new Error('focused textarea should cover overlay with opaque background: ' + JSON.stringify(stFocus));
    await rp.locator('textarea.msg-textarea').evaluate((el) => el.blur());
    await page.waitForTimeout(150);
    const stBlur = await styleOf(rp.locator('textarea.msg-textarea'));
    if (stBlur.color !== 'rgba(0, 0, 0, 0)') throw new Error('blurred textarea should return to transparent: ' + JSON.stringify(stBlur));
    step('responsePrettyHighlight', { tokens: prettyInfo.tokens, overlayMatchesText: true, idle: stIdle.color, focus: stFocus.color, blur: stBlur.color });

    // ---- scroll sync: textarea scrollTop -> overlay scrollTop ----
    const scrollInfo = await rp.evaluate((p) => {
      const ta = p.querySelector('textarea.msg-textarea'); const hl = p.querySelector('.msg-highlight');
      ta.scrollTop = 120; ta.dispatchEvent(new Event('scroll'));
      return { taTop: ta.scrollTop, hlTop: hl.scrollTop, taH: ta.scrollHeight, taClient: ta.clientHeight, max: ta.scrollHeight - ta.clientHeight };
    });
    if (scrollInfo.max < 40) throw new Error('response Pretty not scrollable enough for scroll test: ' + JSON.stringify(scrollInfo));
    if (Math.abs(scrollInfo.taTop - scrollInfo.hlTop) > 1) throw new Error('highlight overlay scroll not synced: ' + JSON.stringify(scrollInfo));
    await page.screenshot({ path: path.join(SHOT_DIR, '46-editor-syntax-highlight.png') });
    step('scrollSync', scrollInfo);

    // ---- request Pretty highlight (JSON request body) ----
    const rq = pane(0);
    const reqInfo = await rq.evaluate((p) => {
      const ta = p.querySelector('textarea.msg-textarea'); const hl = p.querySelector('.msg-highlight');
      return { has: !!hl, equal: hl ? hl.textContent === ta.value : false, keys: hl ? hl.querySelectorAll('.hl-key').length : 0, nulls: hl ? Array.from(hl.querySelectorAll('.hl-bool')).filter((x) => x.textContent === 'null').length : 0, start: hl ? hl.querySelector('.hl-start')?.textContent : '', hname: hl ? Array.from(hl.querySelectorAll('.hl-hname')).map((x) => x.textContent) : [], text: (hl ? hl.textContent : '').slice(0, 90) };
    });
    if (!reqInfo.has || !reqInfo.equal || reqInfo.keys < 4 || reqInfo.nulls < 1 || reqInfo.start !== 'POST /json?x=1 HTTP/1.1') throw new Error('request Pretty highlight wrong: ' + JSON.stringify(reqInfo));
    if (!reqInfo.hname.includes('Content-Type')) throw new Error('request header highlight wrong: ' + JSON.stringify(reqInfo.hname));
    step('requestPrettyHighlight', { keys: reqInfo.keys, start: reqInfo.start, headers: reqInfo.hname.slice(0, 4) });

    // ---- Raw view highlight + gutter + scroll sync ----
    await rp.locator('.editor-tab[data-view="raw"]').click();
    await rp.locator('.msg-textarea-wrap').waitFor({ timeout: 6000 });
    await page.waitForTimeout(250);
    const rawInfo = await rp.evaluate((p) => {
      const ta = p.querySelector('textarea.msg-textarea'); const hl = p.querySelector('.msg-highlight'); const gut = p.querySelector('.msg-lineno');
      ta.scrollTop = 40; ta.dispatchEvent(new Event('scroll'));
      return { equal: !!hl && hl.textContent === ta.value, keys: hl ? hl.querySelectorAll('.hl-key').length : 0, start: hl ? hl.querySelector('.hl-start')?.textContent : '', gutter: gut ? gut.textContent.split('\n').length : 0, lines: ta.value.split('\n').length, taTop: ta.scrollTop, hlTop: hl ? hl.scrollTop : -1, gutterTop: gut ? gut.scrollTop : -1 };
    });
    if (!rawInfo.equal || rawInfo.keys < 10 || rawInfo.start !== 'HTTP/1.1 200 OK') throw new Error('Raw highlight wrong: ' + JSON.stringify(rawInfo));
    if (rawInfo.gutter !== rawInfo.lines || Math.abs(rawInfo.taTop - rawInfo.hlTop) > 1 || Math.abs(rawInfo.taTop - rawInfo.gutterTop) > 1) throw new Error('Raw scroll/gutter sync wrong: ' + JSON.stringify(rawInfo));
    step('rawHighlight', { keys: rawInfo.keys, lines: rawInfo.lines, start: rawInfo.start, scroll: { ta: rawInfo.taTop, hl: rawInfo.hlTop, gutter: rawInfo.gutterTop } });

    // ---- editable Repeater: overlay present, updates on input ----
    await nav(page, 'repeater');
    await page.waitForSelector('#rp-grid textarea.msg-textarea', { timeout: 10000 });
    await page.locator('#rp-host').fill('127.0.0.1');
    await page.locator('#rp-port').fill(String(ORIGIN_PORT));
    await page.locator('#rp-scheme').selectOption('http');
    const rta = page.locator('#rp-grid textarea.msg-textarea').first();
    await rta.fill(`POST /edit HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\nContent-Type: application/json\n\n{"user":"bob","count":2,"ok":false}`);
    await page.waitForTimeout(200);
    await page.locator('#rp-grid .editor-tab[data-view="pretty"]').click();
    await page.waitForTimeout(250);
    const editBefore = await page.locator('#rp-grid .msg-pane').first().evaluate((p) => {
      const ta = p.querySelector('textarea.msg-textarea'); const hl = p.querySelector('.msg-highlight');
      return { has: !!hl, equal: hl ? hl.textContent === ta.value : false, keys: hl ? hl.querySelectorAll('.hl-key').length : 0, start: hl ? hl.querySelector('.hl-start')?.textContent : '' };
    });
    if (!editBefore.has || !editBefore.equal || editBefore.keys < 3 || editBefore.start !== 'POST /edit HTTP/1.1') throw new Error('editable Pretty highlight wrong: ' + JSON.stringify(editBefore));
    await page.locator('#rp-grid textarea.msg-textarea').click();
    await page.waitForTimeout(120);
    const edFocus = await styleOf(page.locator('#rp-grid textarea.msg-textarea'));
    if (edFocus.color === 'rgba(0, 0, 0, 0)') throw new Error('editable textarea text hidden on focus: ' + JSON.stringify(edFocus));
    await page.keyboard.press('Control+End');
    await page.keyboard.type(' ');
    await page.waitForTimeout(150);
    await page.locator('#rp-grid textarea.msg-textarea').evaluate((el) => el.blur());
    await page.waitForTimeout(250);
    const editAfter = await page.locator('#rp-grid .msg-pane').first().evaluate((p) => {
      const ta = p.querySelector('textarea.msg-textarea'); const hl = p.querySelector('.msg-highlight');
      return { equal: hl ? hl.textContent === ta.value : false, endsSpace: ta.value.endsWith(' '), keys: hl ? hl.querySelectorAll('.hl-key').length : 0 };
    });
    if (!editAfter.equal || !editAfter.endsSpace || editAfter.keys < 3) throw new Error('editable overlay did not update after typing: ' + JSON.stringify(editAfter));
    // send and confirm the edited JSON (trailing space) reached origin and response got highlighted
    await page.locator('#rp-send').click();
    await page.waitForFunction(() => (document.querySelector('#rp-status')?.textContent || '').includes('200'), null, { timeout: 12000 });
    if (!lastBody.startsWith('{"user":"bob"') || !lastBody.trim().endsWith('}')) throw new Error('edited request body not sent: ' + lastBody);
    await page.waitForTimeout(400);
    const rpHighlight = await page.locator('#rp-grid .msg-pane').nth(1).locator('.msg-highlight').count();
    if (rpHighlight !== 1) throw new Error('repeater response highlight missing');
    step('editableRepeaterHighlight', { before: editBefore.keys, after: editAfter.keys, overlayUpdated: true, sentBodyLength: lastBody.length });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('EDITOR HIGHLIGHT SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '75-editor-hl-failure.png') }); } catch (_) {}
  } finally { await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'editor-highlight-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
