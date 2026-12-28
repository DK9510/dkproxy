// R79 P64 — JWT Editor smoke: the top-level JWT Editor tab (key store: generate / import / export /
// delete), the token workshop (decode · edit · sign · verify · the Attack menu · weak-secret crack)
// and the "JSON Web Token" tab inside the Repeater message editor, where Apply writes the edited
// token back into the request. Also checks the scanner advertises the JWT checks.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const crypto = require('crypto');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19246';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
const tidy = (t) => String(t || '').replace(/\s+/g, ' ').trim();
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(250); }
const b64u = (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
function hs256(payload, secret) {
  const h = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const p = b64u(JSON.stringify(payload));
  const sig = crypto.createHmac('sha256', secret).update(h + '.' + p).digest();
  return h + '.' + p + '.' + b64u(sig);
}
const partsOf = (tok) => String(tok || '').split('.');
function b64uDec(x) { return Buffer.from(String(x || '').replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'); }
function decodeJwt(tok) {
  const [h, p, sg] = partsOf(tok);
  let hdr = '', alg = '';
  try { hdr = b64uDec(h); alg = JSON.parse(hdr).alg || ''; } catch (_) {}
  let payload = '';
  try { payload = b64uDec(p); } catch (_) {}
  return { headerJson: hdr, payloadJson: payload, algorithm: alg, signatureHex: Buffer.from(String(sg || '').replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('hex'), signatureB64: String(sg || '') };
}
const ORIGIN_PORT = 19864;
(async () => {
  // a tiny origin so the Repeater send (and the passive scan that follows) has somewhere to go
  const origin = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ user: 'alice', role: req.headers.authorization ? 'admin' : 'none' }));
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'jwt-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(600);

    // ---- 1) the JWT Editor tab exists and starts with an empty key store ----
    const tabLabels = await page.evaluate(() => Array.from(document.querySelectorAll('#nav-tabs .nav-tab')).map((b) => b.textContent.trim()));
    if (!tabLabels.includes('JWT Editor')) throw new Error('JWT Editor tab missing from the nav strip: ' + tabLabels.join('|'));
    await nav(page, 'jwt');
    await page.waitForSelector('#view .jwt-view .jwt-panel', { timeout: 8000 });
    await page.waitForSelector('[data-jwk="table"] tbody tr', { timeout: 8000 });
    const emptyText = tidy(await page.locator('[data-jwk="table"] tbody').innerText());
    if (!/No keys/.test(emptyText)) throw new Error('key store should start empty: ' + emptyText);
    step('jwtEditorTab', { tabIn: tabLabels.length, emptyStore: emptyText.slice(0, 48) });

    // ---- 2) generate an oct key and an RSA key ----
    await page.locator('[data-jwk="kind"]').selectOption('oct');
    await page.locator('[data-jwk="bits"]').fill('256');
    await page.locator('[data-jwk-act="gen"]').click();
    await page.waitForFunction(() => document.querySelectorAll('[data-jwk="table"] tbody tr[data-key-id]').length === 1, null, { timeout: 15000 });
    await page.locator('[data-jwk="kind"]').selectOption('rsa');
    await page.locator('[data-jwk="bits"]').fill('2048');
    await page.locator('[data-jwk-act="gen"]').click();
    await page.waitForFunction(() => document.querySelectorAll('[data-jwk="table"] tbody tr[data-key-id]').length === 2, null, { timeout: 30000 });
    const keyRows = await page.evaluate(() => Array.from(document.querySelectorAll('[data-jwk="table"] tbody tr[data-key-id]')).map((tr) => tr.innerText.replace(/\s+/g, ' ').trim()));
    if (!keyRows.some((r) => /oct/.test(r) && /HS256/.test(r))) throw new Error('oct key row missing: ' + JSON.stringify(keyRows));
    if (!keyRows.some((r) => /rsa/.test(r) && /RS256/.test(r))) throw new Error('rsa key row missing: ' + JSON.stringify(keyRows));
    step('generateKeys', { rows: keyRows.map((r) => r.slice(0, 44)) });

    // ---- 3) decode a token, crack its weak secret, edit the payload and sign it ----
    const original = hs256({ sub: 1001, name: 'alice', role: 'user' }, 'secret');
    const tokInput = page.locator('.jwt-view .jwt-panel [data-jwt="token"]');
    await tokInput.fill(original);
    await page.locator('.jwt-view .jwt-panel [data-jwt-act="decode"]').click();
    await page.waitForFunction(() => /HS256/.test(document.querySelector('.jwt-view .jwt-panel [data-jwt="header"]')?.value || ''), null, { timeout: 8000 });
    const decoded = {
      header: await page.locator('.jwt-view .jwt-panel [data-jwt="header"]').inputValue(),
      payload: await page.locator('.jwt-view .jwt-panel [data-jwt="payload"]').inputValue(),
      sig: tidy(await page.locator('.jwt-view .jwt-panel [data-jwt="sig"]').innerText()),
      status: tidy(await page.locator('.jwt-view .jwt-panel [data-jwt="status"]').innerText()),
    };
    if (!/"role":"user"/.test(decoded.payload.replace(/\s/g, ''))) throw new Error('payload not decoded: ' + decoded.payload);
    if (!/^[0-9a-f]{64}$/.test(decoded.sig)) throw new Error('signature hex wrong: ' + decoded.sig);
    step('decodeToken', { header: decoded.header, payload: decoded.payload.replace(/\s+/g, ' '), status: decoded.status.slice(0, 70) });

    await page.locator('.jwt-view .jwt-panel [data-jwt-act="crack"]').click();
    await page.waitForFunction(() => /weak secret found/.test(document.querySelector('.jwt-view .jwt-panel [data-jwt="status"]')?.textContent || ''), null, { timeout: 30000 });
    const crackMsg = tidy(await page.locator('.jwt-view .jwt-panel [data-jwt="status"]').innerText());
    if (!/weak secret found: \\?"?secret/.test(crackMsg)) throw new Error('crack result wrong: ' + crackMsg);
    step('crackSecret', { result: crackMsg.slice(0, 90) });

    await page.locator('.jwt-view .jwt-panel [data-jwt="payload"]').fill(JSON.stringify({ sub: 1001, name: 'alice', role: 'admin' }, null, 2));
    // the oct key signs HS256 — pick it explicitly
    const octId = await page.evaluate(() => [...document.querySelectorAll('.jwt-view .jwt-panel [data-jwt="key"] option')].find((o) => /oct/.test(o.textContent)).value);
    await page.locator('.jwt-view .jwt-panel [data-jwt="key"]').selectOption(octId);
    await page.locator('.jwt-view .jwt-panel [data-jwt="alg"]').selectOption('HS256');
    await page.locator('.jwt-view .jwt-panel [data-jwt-act="sign"]').click();
    await page.waitForFunction((orig) => { const v = document.querySelector('.jwt-view .jwt-panel [data-jwt="token"]')?.value || ''; return v && v !== orig; }, original, { timeout: 12000 });
    const signed = await tokInput.inputValue();
    const signedDec = decodeJwt(signed);
    const signedPayload = JSON.parse(signedDec.payloadJson);
    if (signedPayload.role !== 'admin' || signedPayload.name !== 'alice') throw new Error('signed payload wrong: ' + JSON.stringify(signedPayload));
    const signStatus = tidy(await page.locator('.jwt-view .jwt-panel [data-jwt="status"]').innerText());
    if (!/signed HS256/.test(signStatus)) throw new Error('sign status wrong: ' + signStatus);
    await page.locator('.jwt-view .jwt-panel [data-jwt-act="verify"]').click();
    await page.waitForFunction(() => /valid/.test(document.querySelector('.jwt-view .jwt-panel [data-jwt="status"]')?.textContent || ''), null, { timeout: 8000 });
    const verifyMsg = tidy(await page.locator('.jwt-view .jwt-panel [data-jwt="status"]').innerText());
    if (!/✔ valid/.test(verifyMsg)) throw new Error('verify did not report valid: ' + verifyMsg);
    step('signAndVerify', { tokenLen: signed.length, payload: JSON.stringify(signedPayload), signStatus: signStatus.slice(0, 60), verify: verifyMsg.slice(0, 70) });

    // ---- 4) the Attack menu ----
    const runAttack = async (kind, param) => {
      await page.locator('.jwt-view .jwt-panel [data-jwt="attack"]').selectOption(kind);
      if (param !== undefined) await page.locator('.jwt-view .jwt-panel [data-jwt="attack-param"]').fill(param);
      const before = await tokInput.inputValue();
      await page.locator('.jwt-view .jwt-panel [data-jwt-act="attack"]').click();
      await page.waitForFunction((b) => { const v = document.querySelector('.jwt-view .jwt-panel [data-jwt="token"]')?.value || ''; return v && v !== b; }, before, { timeout: 12000 });
      const tok = await tokInput.inputValue();
      return { tok, parts: decodeJwt(tok), status: tidy(await page.locator('.jwt-view .jwt-panel [data-jwt="status"]').innerText()) };
    };
    // none: alg none + empty signature
    let a = await runAttack('none');
    if (!/^none$/i.test(a.parts.algorithm) || a.parts.signatureB64 !== '' || partsOf(a.tok).length !== 3) throw new Error('none attack wrong: ' + JSON.stringify(a.parts));
    // embedded JWK signed with the RSA key in the store
    const rsaId = await page.evaluate(() => [...document.querySelectorAll('.jwt-view .jwt-panel [data-jwt="key"] option')].find((o) => /rsa/.test(o.textContent)).value);
    await page.locator('.jwt-view .jwt-panel [data-jwt="key"]').selectOption(rsaId);
    a = await runAttack('embedded-jwk');
    if (!/"jwk"/.test(a.parts.headerJson) || !/RS256/.test(a.parts.algorithm)) throw new Error('embedded-jwk attack wrong: ' + a.parts.headerJson.slice(0, 200));
    // key confusion: RS256 token re-signed HS256 with the public PEM
    a = await runAttack('key-confusion');
    if (!/^HS256$/.test(a.parts.algorithm)) throw new Error('key-confusion attack wrong: ' + a.parts.headerJson);
    const confuseSig = a.parts.signatureHex;
    // psychic signature (needs an ES* alg — the attack sets ES256 itself)
    a = await runAttack('psychic');
    if (a.parts.signatureHex !== '300402000200') throw new Error('psychic signature wrong: ' + a.parts.signatureHex);
    // jku / kid params
    a = await runAttack('jku', 'collab.example');
    if (!/"jku":"https:\/\/collab.example\/jwks.json"/.test(a.parts.headerJson)) throw new Error('jku attack wrong: ' + a.parts.headerJson);
    a = await runAttack('kid', "../../../../dev/null");
    if (!/"kid":"\.\.\/\.\.\/\.\.\/\.\.\/dev\/null"/.test(a.parts.headerJson)) throw new Error('kid attack wrong: ' + a.parts.headerJson);
    step('attacks', { none: 'alg none, empty sig', embeddedJwk: 'jwk in header, RS256', keyConfusion: 'HS256 over the public PEM', psychic: '300402000200', jku: 'https://collab.example/jwks.json', kid: '../../../../dev/null', sigPrefix: confuseSig.slice(0, 16) });
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79p64-jwt-editor-tab.png') });

    // ---- 5) export a key ----
    await page.locator('[data-jwk="table"] tbody tr[data-key-id] input[type=radio]').nth(1).check();
    await page.locator('[data-jwk="export-fmt"]').selectOption('jwk-private');
    await page.locator('[data-jwk-act="export"]').click();
    await page.waitForSelector('[data-jwk="export-out"]:not([hidden])', { timeout: 8000 });
    const exported = tidy(await page.locator('[data-jwk="export-out"]').innerText());
    if (!/"d":/.test(exported) || !/"kty": "RSA"/.test(exported)) throw new Error('private JWK export wrong: ' + exported.slice(0, 120));
    step('exportKey', { bytes: exported.length, head: exported.slice(0, 60) });

    // ---- 6) the JSON Web Token tab in the Repeater message editor: edit → sign → Apply ----
    await nav(page, 'repeater');
    await page.waitForSelector('#rp-toolbar', { timeout: 10000 });
    const rawReq = `GET /api/me HTTP/1.1\r\nHost: 127.0.0.1:${ORIGIN_PORT}\r\nAuthorization: Bearer ${original}\r\nAccept: */*\r\n\r\n`;
    await page.locator('#rp-grid textarea.msg-textarea').first().fill(rawReq);
    await page.locator('#rp-grid textarea.msg-textarea').first().press('Tab');
    await page.waitForTimeout(400);
    const jwtTabCount = await page.locator('#rp-grid .editor-tab[data-view="jwt"]').count();
    if (jwtTabCount !== 1) throw new Error('the JWT tab should appear once in the request editor, got ' + jwtTabCount);
    if (await page.locator('#rp-grid .editor-tab[data-view="jwt"]').first().innerText() !== 'JWT') throw new Error('JWT tab label wrong');
    await page.locator('#rp-grid .editor-tab[data-view="jwt"]').first().click();
    await page.waitForSelector('#rp-grid .jwt-panel', { timeout: 8000 });
    await page.waitForFunction(() => /"role":"user"/.test(document.querySelector('#rp-grid .jwt-panel [data-jwt="payload"]')?.value.replace(/\s/g, '') || ''), null, { timeout: 8000 });
    await page.locator('#rp-grid .jwt-panel [data-jwt="payload"]').fill(JSON.stringify({ sub: 1001, name: 'alice', role: 'root' }, null, 2));
    await page.waitForTimeout(400);
    await page.locator('#rp-grid .jwt-panel [data-jwt-act="sign"]').click();
    await page.waitForFunction((o) => (document.querySelector('#rp-grid .jwt-panel [data-jwt="token"]')?.value || '') !== o, original, { timeout: 12000 });
    const newTok = await page.locator('#rp-grid .jwt-panel [data-jwt="token"]').inputValue();
    await page.locator('#rp-grid .jwt-panel [data-jwt-act="apply"]').click();
    await page.waitForFunction(() => /JWT applied to the request/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 8000 });
    // the Raw view now carries the new token, and the old one is gone
    await page.locator('#rp-grid .editor-tab[data-view="raw"]').first().click();
    await page.waitForTimeout(400);
    const rawAfter = await page.locator('#rp-grid textarea.msg-textarea').first().inputValue();
    if (rawAfter.includes(original)) throw new Error('the original token is still in the request after Apply');
    if (!rawAfter.includes(newTok)) throw new Error('the new token is not in the request after Apply');
    const appliedPayload = JSON.parse(decodeJwt(newTok).payloadJson);
    if (appliedPayload.role !== 'root') throw new Error('applied token payload wrong: ' + JSON.stringify(appliedPayload));
    step('messageEditorTab', { tabVisible: jwtTabCount, applied: appliedPayload.role, rawHasToken: true, toast: 'JWT applied to the request' });
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79p64-jwt-message-editor.png') });

    // ---- 7) a real passive scan over the captured traffic flags the weak HMAC secret ----
    // The applied token is signed with the freshly generated (strong) key, so send a request that
    // carries the ORIGINAL weak-secret token: that is the flow the passive jwt-weak-secret check cracks.
    await page.locator('#rp-grid .editor-tab[data-view="raw"]').first().click();
    await page.waitForTimeout(300);
    await page.locator('#rp-grid textarea.msg-textarea').first().fill(`GET /api/weak HTTP/1.1
Host: 127.0.0.1:${ORIGIN_PORT}
Authorization: Bearer ${original}

`);
    await page.waitForTimeout(400);
    await page.locator('#rp-scheme').selectOption('http');
    await page.locator('#rp-host').fill('127.0.0.1');
    await page.locator('#rp-port').fill(String(ORIGIN_PORT));
    await page.locator('#rp-send').click();
    await page.waitForFunction(() => /200/.test(document.querySelector('#rp-status')?.textContent || ''), null, { timeout: 20000 });
    await page.keyboard.press('Control+Shift+K');
    await page.waitForSelector('#qs-input', { timeout: 6000 });
    await page.locator('#qs-input').fill('Run passive scan');
    await page.waitForFunction(() => Array.from(document.querySelectorAll('#qs-results .qs-item')).some((el) => /Run passive scan/i.test(el.textContent || '')), null, { timeout: 8000 });
    await page.locator('#qs-results .qs-item', { hasText: 'Run passive scan' }).first().click();
    await page.waitForFunction(() => /Passive scan:/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 60000 });
    const scanToast = tidy(await page.locator('#toast').innerText());
    await nav(page, 'target');
    await page.locator('.subtab[data-tsub="issues"]').click();
    await page.waitForFunction(() => Array.from(document.querySelectorAll('#sc-issue-wrap tbody tr')).some((tr) => /weak HMAC secret/i.test(tr.innerText)), null, { timeout: 20000 });
    const jwtIssues = await page.evaluate(() => Array.from(document.querySelectorAll('#sc-issue-wrap tbody tr')).map((tr) => tr.innerText.replace(/\s+/g, ' ').trim()).filter((t) => /JWT/i.test(t)));
    if (!jwtIssues.some((t) => /jwt-weak-secret/.test(t) || /weak HMAC secret/i.test(t))) throw new Error('the weak-secret JWT issue is missing from Target → Issues: ' + JSON.stringify(jwtIssues));
    if (!jwtIssues.some((t) => /secret/i.test(t) && /HS256/.test(t))) throw new Error('the weak-secret evidence should name the secret and the algorithm: ' + JSON.stringify(jwtIssues));
    step('passiveScanJwtIssue', { toast: scanToast, issues: jwtIssues.map((t) => t.slice(0, 130)) });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('JWT SMOKE FAILED:', results.failure);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r79p64-jwt-failure.png') }); } catch (_) {}
  } finally { await browser.close(); origin.close(); }
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
