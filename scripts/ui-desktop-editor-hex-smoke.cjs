// Editable hex smoke: Repeater Hex view exposes a hex-byte textarea for editable messages,
// valid edits apply to the draft (visible in Raw and sent to origin), invalid hex / non-UTF-8 /
// malformed HTTP are reported inline and never applied. Read-only hex stays a formatted dump.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.ORIGIN_PORT || 19326);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(200); }
function hexPairs(text) {
  const buf = Buffer.from(text, 'utf8');
  const lines = [];
  for (let i = 0; i < buf.length; i += 16) lines.push(Array.from(buf.slice(i, i + 16)).map((b) => b.toString(16).padStart(2, '0')).join(' '));
  return lines.join('\n');
}
(async () => {
  let lastBody = '';
  const origin = http.createServer((req, res) => {
    let b = ''; req.on('data', (d) => b += d); req.on('end', () => {
      lastBody = b;
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('received:' + b);
    });
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'editor-hex-' + Date.now();
  const pane = page.locator('#rp-grid .msg-pane').first();
  const hexTa = pane.locator('textarea.hex-textarea');
  const status = pane.locator('.hex-edit-status');
  const hexTab = pane.locator('.editor-tab[data-view="hex"]');
  const rawTab = pane.locator('.editor-tab[data-view="raw"]');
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
    await page.locator('#rp-host').fill('127.0.0.1');
    await page.locator('#rp-port').fill(String(ORIGIN_PORT));
    await page.locator('#rp-scheme').selectOption('http');
    const reqRaw = `POST /hex HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\nContent-Type: text/plain\n\nbody=ABC123`;
    await pane.locator('textarea.msg-textarea').fill(reqRaw);
    await page.waitForTimeout(200);
    // R79 P42 — with Update Content-Length on (the default) the request text itself gains the
    // Content-Length header for the body, so the hex view shows that line too.
    const shownRaw = await pane.locator('textarea.msg-textarea').inputValue();
    if (!/Content-Length: 11\b/.test(shownRaw)) throw new Error('Update Content-Length should add the header line to the request text: ' + JSON.stringify(shownRaw.slice(0, 220)));

    // ---- editable hex view initial state ----
    await hexTab.click();
    await page.waitForSelector('#rp-grid textarea.hex-textarea', { timeout: 6000 });
    if (await pane.locator('pre.hex-view').count()) throw new Error('editable hex should use the hex textarea, not the read-only dump');
    const initial = await hexTa.inputValue();
    if (initial !== hexPairs(shownRaw)) throw new Error('initial editable hex differs from UTF-8 bytes of message:\n' + initial.slice(0, 200));
    if (!initial.replace(/\n/g, ' ').includes('62 6f 64 79 3d 41 42 43 31 32 33')) throw new Error('body hex missing ABC123');
    const st0 = (await status.innerText()).replace(/\s+/g, ' ');
    if (!st0.startsWith('Valid — ') || !st0.includes(`${Buffer.byteLength(shownRaw)} byte(s)`)) throw new Error('initial hex status wrong: ' + st0);
    step('editableHexInitial', { bytes: Buffer.byteLength(shownRaw), status: st0, sample: initial.split('\n')[0] });

    // ---- valid hex edit: ABC -> xyz (41 42 43 -> 78 79 7a) ----
    const edited = initial.replace('41 42 43', '78 79 7a');
    await hexTa.fill(edited);
    await page.waitForFunction(() => (document.querySelector('#rp-grid .hex-edit-status')?.textContent || '').includes('applied'), null, { timeout: 5000 });
    const st1 = (await status.innerText()).replace(/\s+/g, ' ');
    if (st1.includes('Valid') === false) throw new Error('valid edit status wrong: ' + st1);
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(SHOT_DIR, '47-editor-editable-hex.png') });
    await rawTab.click();
    await page.waitForSelector('#rp-grid textarea.msg-textarea', { timeout: 5000 });
    const rawAfterEdit = await pane.locator('textarea.msg-textarea').inputValue();
    if (!rawAfterEdit.includes('body=xyz123') || !rawAfterEdit.startsWith('POST /hex HTTP/1.1')) throw new Error('hex edit not reflected in Raw: ' + rawAfterEdit.slice(0, 160));
    step('validHexEdit', { status: st1, rawBody: rawAfterEdit.slice(rawAfterEdit.indexOf('body=')) });

    // ---- invalid UTF-8 bytes rejected, draft unchanged ----
    await hexTab.click();
    await page.waitForSelector('#rp-grid textarea.hex-textarea', { timeout: 5000 });
    const currentHex = await hexTa.inputValue();
    await hexTa.fill(currentHex.replace('78 79 7a', 'ff fe fd'));
    await page.waitForFunction(() => { const s = document.querySelector('#rp-grid .hex-edit-status'); return s && s.classList.contains('err') && s.textContent.includes('not valid UTF-8'); }, null, { timeout: 5000 });
    const errUtf8 = (await status.innerText()).replace(/\s+/g, ' ');
    await rawTab.click();
    await page.waitForSelector('#rp-grid textarea.msg-textarea', { timeout: 5000 });
    const rawAfterUtf8 = await pane.locator('textarea.msg-textarea').inputValue();
    if (!rawAfterUtf8.includes('body=xyz123')) throw new Error('invalid UTF-8 hex should not change draft: ' + rawAfterUtf8.slice(-60));
    step('invalidUtf8Rejected', { error: errUtf8, rawUnchanged: true });

    // ---- odd / non-hex text rejected ----
    await hexTab.click();
    await page.waitForSelector('#rp-grid textarea.hex-textarea', { timeout: 5000 });
    await hexTa.fill('62 6');
    await page.waitForFunction(() => { const s = document.querySelector('#rp-grid .hex-edit-status'); return s && s.classList.contains('err') && s.textContent.includes('odd number'); }, null, { timeout: 5000 });
    const errOdd = (await status.innerText()).replace(/\s+/g, ' ');
    await hexTa.fill('zz 01');
    await page.waitForFunction(() => { const s = document.querySelector('#rp-grid .hex-edit-status'); return s && s.classList.contains('err') && s.textContent.includes('only 0-9 and A-F'); }, null, { timeout: 5000 });
    const errChars = (await status.innerText()).replace(/\s+/g, ' ');
    step('invalidHexRejected', { odd: errOdd, nonHex: errChars });

    // ---- malformed HTTP (valid hex/UTF-8, bad start line) rejected ----
    // remove the colon after Content-Type -> header line has no colon -> parseRawMessage rejects it
    await hexTa.fill(currentHex.replace('54 79 70 65 3a', '54 79 70 65 20'));
    await page.waitForFunction(() => { const s = document.querySelector('#rp-grid .hex-edit-status'); return s && s.classList.contains('err') && s.textContent.includes('Not a valid HTTP message'); }, null, { timeout: 5000 });
    const errHttp = (await status.innerText()).replace(/\s+/g, ' ');
    await rawTab.click();
    await page.waitForSelector('#rp-grid textarea.msg-textarea', { timeout: 5000 });
    const rawAfterBadHttp = await pane.locator('textarea.msg-textarea').inputValue();
    if (!rawAfterBadHttp.startsWith('POST /hex') || !rawAfterBadHttp.includes('body=xyz123')) throw new Error('malformed HTTP hex should not change draft: ' + rawAfterBadHttp.slice(0, 80));
    step('malformedHttpRejected', { error: errHttp, rawUnchanged: true });

    // ---- final valid hex edit: 123 -> 456, then send (draft from hex used by Send) ----
    await hexTab.click();
    await page.waitForSelector('#rp-grid textarea.hex-textarea', { timeout: 5000 });
    const hexFinal = await hexTa.inputValue();
    // R79 P42 — the Content-Length line shifts the 16-byte wrap, so 31 32 / 33 can straddle a line
    // break: match across whitespace instead of a literal three-pair string.
    if (!/31\s+32\s+33/.test(hexFinal)) throw new Error('final hex: 123 bytes not found across the wrap');
    await hexTa.fill(hexFinal.replace(/31\s+32\s+33/, '34 35 36'));
    await page.waitForFunction(() => (document.querySelector('#rp-grid .hex-edit-status')?.textContent || '').includes('applied'), null, { timeout: 5000 });
    await page.locator('#rp-send').click();
    await page.waitForFunction(() => (document.querySelector('#rp-status')?.textContent || '').includes('200'), null, { timeout: 12000 });
    if (lastBody !== 'body=xyz456') throw new Error('origin body after hex edit wrong: ' + JSON.stringify(lastBody));
    const respText = await page.locator('#rp-grid .msg-pane').nth(1).locator('textarea.msg-textarea').first().inputValue().catch(() => '');
    if (!respText.includes('received:body=xyz456')) throw new Error('response preview missing edited echo: ' + respText.slice(0, 120));
    step('finalHexEditAndSend', { originBody: lastBody, status: (await page.locator('#rp-status').innerText()).replace(/\s+/g, ' ') });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('EDITOR HEX SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '74-editor-hex-failure.png') }); } catch (_) {}
  } finally { await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'editor-hex-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
