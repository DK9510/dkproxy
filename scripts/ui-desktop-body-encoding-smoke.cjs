// R69 smoke (new feature only) � Request editor context menu ? Change body encoding.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('? ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(300); }
async function fillRaw(page, raw) { const ta = page.locator('#rp-grid textarea.msg-textarea').first(); await ta.waitFor({ timeout: 8000 }); await ta.fill(raw); await page.waitForTimeout(300); }
async function openMenu(page) { await page.locator('#rp-grid textarea.msg-textarea').first().click({ button: 'right' }); await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 5000 }); await page.waitForTimeout(200); }
async function menuState(page) { return page.locator('#ctx-menu button[data-act^="body-"]').evaluateAll((els) => Object.fromEntries(els.map((e) => [e.dataset.act, { disabled: e.disabled, text: e.innerText.trim() }]))); }
async function clickAct(page, actId, expectToast) { await page.locator(`#ctx-menu button[data-act="${actId}"]`).click(); await page.waitForTimeout(350); if (expectToast) await page.waitForFunction((t) => (document.querySelector('#toast')?.textContent || '').includes(t), expectToast, { timeout: 7000 }); }
async function rawParts(page) {
  return page.evaluate(() => {
    const v = document.querySelector('#rp-grid textarea.msg-textarea').value;
    const j = v.indexOf('\n\n');
    return { head: j >= 0 ? v.slice(0, j) : v, body: j >= 0 ? v.slice(j + 2) : '' };
  });
}
function hdr(head, name) {
  const line = head.split(/\r?\n/).find((l) => l.toLowerCase().startsWith(name.toLowerCase() + ':'));
  return line ? line.slice(line.indexOf(':') + 1).trim() : '';
}
function toastText(page) { return page.locator('#toast').innerText().then((t) => t.replace(/\s+/g, ' ').trim()); }
(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  const page = await context.newPage();
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'r69-' + Date.now();
  const originalBody = 'user=alice&role=admin&note=hello+world';
  const rawForm = `POST /submit HTTP/1.1\nHost: 127.0.0.1:19751\nContent-Type: application/x-www-form-urlencoded\nContent-Length: ${Buffer.byteLength(originalBody)}\n\n${originalBody}`;
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(700);
    await nav(page, 'repeater');
    await fillRaw(page, rawForm);

    // 1. Menu shows the Change body encoding section with form-only actions enabled
    await openMenu(page);
    const headings1 = (await page.locator('#ctx-menu .ctx-heading').allInnerTexts()).map((x) => x.trim());
    if (!headings1.map((x) => x.toLowerCase()).includes('change body encoding')) throw new Error('Change body encoding heading missing: ' + JSON.stringify(headings1));
    let ms = await menuState(page);
    for (const need of ['body-form2json', 'body-form2multipart', 'body-json2form', 'body-json2multipart', 'body-multipart2form', 'body-multipart2json', 'body-toggle']) if (!ms[need]) throw new Error('menu action missing ' + need);
    if (ms['body-form2json'].disabled || ms['body-form2multipart'].disabled || ms['body-toggle'].disabled) throw new Error('form conversions should be enabled for a URL-encoded body: ' + JSON.stringify(ms));
    if (!ms['body-json2form'].disabled || !ms['body-json2multipart'].disabled || !ms['body-multipart2form'].disabled || !ms['body-multipart2json'].disabled) throw new Error('non-form conversions should be disabled for a form body: ' + JSON.stringify(ms));
    step('menuItemsForForm', { heading: true, enabled: ['form2json', 'form2multipart', 'toggle'], text: ms['body-form2json'].text });
    await page.keyboard.press('Escape');

    // 2. form ? JSON
    await openMenu(page);
    await clickAct(page, 'body-form2json', 'Changed body encoding');
    let p = await rawParts(page);
    let ct = hdr(p.head, 'Content-Type');
    if (ct !== 'application/json') throw new Error('Content-Type should become application/json, got ' + ct);
    let cl = Number(hdr(p.head, 'Content-Length'));
    if (cl !== Buffer.byteLength(p.body)) throw new Error('Content-Length should match JSON body: ' + cl + ' vs ' + Buffer.byteLength(p.body));
    let j;
    try { j = JSON.parse(p.body); } catch (e) { throw new Error('JSON body does not parse: ' + p.body.slice(0, 120)); }
    if (j.user !== 'alice' || j.role !== 'admin' || j.note !== 'hello world') throw new Error('converted JSON values wrong: ' + JSON.stringify(j));
    step('formToJson', { contentType: ct, contentLength: cl, json: j });

    // 3. JSON ? form (menu now shows JSON conversions enabled; form ones disabled)
    await openMenu(page);
    ms = await menuState(page);
    if (ms['body-json2form'].disabled || ms['body-json2multipart'].disabled || ms['body-toggle'].disabled) throw new Error('JSON conversions should be enabled: ' + JSON.stringify(ms));
    if (!ms['body-form2json'].disabled || !ms['body-multipart2json'].disabled) throw new Error('form/multipart conversions should be disabled for JSON body');
    await clickAct(page, 'body-json2form', 'Changed body encoding');
    p = await rawParts(page);
    ct = hdr(p.head, 'Content-Type');
    if (ct !== 'application/x-www-form-urlencoded') throw new Error('Content-Type should become url-encoded form, got ' + ct);
    if (p.body !== originalBody) throw new Error('JSON ? form round trip differs: ' + p.body);
    cl = Number(hdr(p.head, 'Content-Length'));
    if (cl !== Buffer.byteLength(p.body)) throw new Error('Content-Length mismatch after json?form');
    step('jsonToFormRoundTrip', { contentType: ct, body: p.body, contentLength: cl });

    // 4. Toggle: form ? multipart
    await openMenu(page);
    await clickAct(page, 'body-toggle', 'Changed body encoding');
    p = await rawParts(page);
    ct = hdr(p.head, 'Content-Type');
    if (!/^multipart\/form-data; boundary=/.test(ct)) throw new Error('Content-Type should be multipart/form-data with boundary, got ' + ct);
    const boundary = ct.split('boundary=')[1].trim();
    if (!p.body.includes('--' + boundary)) throw new Error('multipart body missing boundary');
    if (!p.body.includes('Content-Disposition: form-data; name="user"') || !/\n\nalice/.test(p.body)) throw new Error('multipart body missing user field: ' + JSON.stringify(p.body.slice(0, 260)));
    if (!p.body.includes('name="note"') || !p.body.includes('hello world')) throw new Error('multipart body missing note field');
    if (!p.body.trimEnd().endsWith('--' + boundary + '--')) throw new Error('multipart body missing closing boundary');
    cl = Number(hdr(p.head, 'Content-Length'));
    // textarea normalises CRLF to LF; the wire body keeps CRLF for multipart lines
    if (cl !== Buffer.byteLength(p.body.replace(/\n/g, '\r\n'))) throw new Error('Content-Length mismatch after form-multipart: ' + cl + ' vs ' + Buffer.byteLength(p.body.replace(/\n/g, '\r\n')));
    step('toggleFormToMultipart', { contentType: ct, contentLength: cl, fields: ['user', 'role', 'note'] });

    // 5. Toggle: multipart ? JSON
    await openMenu(page);
    ms = await menuState(page);
    if (ms['body-multipart2json'].disabled || ms['body-multipart2form'].disabled || ms['body-toggle'].disabled) throw new Error('multipart conversions should be enabled: ' + JSON.stringify(ms));
    await clickAct(page, 'body-toggle', 'Changed body encoding');
    p = await rawParts(page);
    ct = hdr(p.head, 'Content-Type');
    if (ct !== 'application/json') throw new Error('multipart ? JSON Content-Type wrong: ' + ct);
    j = JSON.parse(p.body);
    if (j.user !== 'alice' || j.role !== 'admin' || j.note !== 'hello world') throw new Error('multipart ? JSON values wrong: ' + JSON.stringify(j));
    step('toggleMultipartToJson', { contentType: ct, json: j });

    // 6. Toggle: JSON ? form
    await openMenu(page);
    await clickAct(page, 'body-toggle', 'Changed body encoding');
    p = await rawParts(page);
    if (hdr(p.head, 'Content-Type') !== 'application/x-www-form-urlencoded' || p.body !== originalBody) throw new Error('JSON ? form toggle round trip differs: ' + p.body);
    step('toggleJsonToForm', { body: p.body });

    // 7. Duplicate keys + percent-encoded characters survive form ? JSON ? form
    const dupBody = 'a=1&a=2&b=x%26y&c=hi+there';
    await fillRaw(page, `POST /dup HTTP/1.1\nHost: 127.0.0.1:19751\nContent-Type: application/x-www-form-urlencoded\nContent-Length: ${Buffer.byteLength(dupBody)}\n\n${dupBody}`);
    await openMenu(page);
    await clickAct(page, 'body-form2json', 'Changed body encoding');
    p = await rawParts(page);
    j = JSON.parse(p.body);
    if (!Array.isArray(j.a) || j.a.length !== 2 || j.a[0] !== '1' || j.a[1] !== '2' || j.b !== 'x&y' || j.c !== 'hi there') throw new Error('duplicate/encoded form fields wrong in JSON: ' + JSON.stringify(j));
    await openMenu(page);
    await clickAct(page, 'body-json2form', 'Changed body encoding');
    p = await rawParts(page);
    if (p.body !== dupBody) throw new Error('duplicate-key round trip differs: ' + p.body);
    step('duplicateAndEncodedFields', { json: j, roundTrip: p.body });

    // 8. Invalid JSON ? conversion fails gracefully, body untouched
    const bad = '{bad';
    await fillRaw(page, `POST /bad HTTP/1.1\nHost: 127.0.0.1:19751\nContent-Type: application/json\nContent-Length: ${Buffer.byteLength(bad)}\n\n${bad}`);
    await openMenu(page);
    await clickAct(page, 'body-json2form', 'Conversion failed');
    const tt = await toastText(page);
    p = await rawParts(page);
    if (p.body !== bad || hdr(p.head, 'Content-Type') !== 'application/json') throw new Error('failed conversion should leave body + Content-Type untouched: ' + JSON.stringify(p));
    step('invalidJsonRejected', { toast: tt.slice(0, 80), bodyUnchanged: true });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R69 SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r69-failure.png') }); } catch (_) {}
  } finally { await context.close(); await browser.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'r69-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
