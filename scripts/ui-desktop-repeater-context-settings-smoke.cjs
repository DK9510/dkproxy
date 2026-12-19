// R48 smoke — Repeater layout (tab settings above request/response), Repeater + global request
// context menus (GET↔POST, JSON↔XML, Copy URL, Copy as curl, Send to Comparer/Organizer/Intruder,
// CSRF PoC from a raw request), and the Burp-style Settings workspace (Tools / Network /
// User interface / Project) with working Network → Connections (timeouts + upstream HTTP proxy
// rules), DNS overrides, TLS minimum version, HTTP default protocol and Tools defaults.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.R48_ORIGIN_PORT || 19501);
const PROXY_PORT = Number(process.env.R48_PROXY_PORT || 19502);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(280); }
function sendViaProxy(proxy, target) {
  return new Promise((resolve, reject) => {
    const u = new URL(target);
    const req = http.request({ host: proxy.host, port: proxy.port, method: 'GET', path: target, headers: { Host: u.host, Connection: 'close' }, timeout: 12000 }, (res) => {
      let b = ''; res.on('data', (d) => b += d); res.on('end', () => resolve({ status: res.statusCode, body: b }));
    });
    req.on('error', reject); req.setTimeout(12000, () => req.destroy(new Error('timeout'))); req.end();
  });
}
async function fillRaw(page, selector, text) { const loc = page.locator(selector).first(); await loc.waitFor({ timeout: 8000 }); await loc.fill(text); await page.waitForTimeout(240); }
async function rawVal(page) { return page.locator('#rp-grid textarea.msg-textarea').first().inputValue(); }
async function menuWait(page) { await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 5000 }); }
async function menuClick(page, act) { await page.locator(`#ctx-menu button[data-act="${act}"]`).click(); await page.waitForTimeout(280); }
async function rightClickRaw(page, paneIndex = 0) {
  await page.locator('#rp-grid .msg-pane').nth(paneIndex).locator('textarea.msg-textarea').first().click({ button: 'right' });
  await menuWait(page);
}
async function settingsPage(page, id) {
  await page.locator(`.settings-side [data-settings-page="${id}"]`).click();
  await page.waitForTimeout(300);
}
async function saveSettings(page) {
  await page.locator('#btn-save-settings').click();
  await page.waitForFunction(() => /Settings saved/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 7000 });
  await page.waitForTimeout(300);
}

(async () => {
  const originLog = [];
  const origin = http.createServer((req, res) => {
    originLog.push({ method: req.method, url: req.url, host: req.headers.host || '', xTest: req.headers['x-test'] || '' });
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(`originA ${req.method} ${req.url} host=${req.headers.host || ''}`);
  });
  const proxyLog = [];
  const mockProxy = http.createServer((req, res) => {
    proxyLog.push({ method: req.method, url: req.url, host: req.headers.host || '' });
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('upstream-proxy-ok ' + req.url);
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  await new Promise((r) => mockProxy.listen(PROXY_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1500, height: 1000 }, permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await context.newPage();
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'r48-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(700);
    const proxyText = (await page.locator('#proxy-addr-text').innerText()).trim();
    const [ph, pp] = proxyText.split(':');
    const proxy = { host: ph || '127.0.0.1', port: Number(pp || 8080) };

    // ================= 1. Repeater layout: tab settings above request/response =================
    await nav(page, 'repeater');
    await page.waitForSelector('#rp-grid textarea.msg-textarea', { timeout: 10000 });
    const layout = await page.evaluate(() => {
      const tools = document.querySelector('#rp-tools'), grid = document.querySelector('#rp-grid'), body = document.querySelector('.repeater-body');
      const orderOk = !!(tools && grid && (tools.compareDocumentPosition(grid) & Node.DOCUMENT_POSITION_FOLLOWING));
      const tb = tools.getBoundingClientRect(), gb = grid.getBoundingClientRect();
      const ids = ['rp-redirect-mode', 'rp-cookiejar', 'rp-sni', 'rp-send-intruder', 'rp-send-comparer', 'rp-notes', 'rp-group'];
      const above = ids.every((id) => { const el = document.getElementById(id); if (!el) return false; const r = el.getBoundingClientRect(); return r.height > 0 && r.bottom <= gb.top + 1; });
      const proto = document.getElementById('rp-protocol').getBoundingClientRect();
      return { orderOk, toolsTop: Math.round(tb.top), toolsBottom: Math.round(tb.bottom), gridTop: Math.round(gb.top), controlsAbove: above, protocolAbove: proto.bottom <= gb.top + 1 };
    });
    if (!layout.orderOk || layout.toolsBottom > layout.gridTop + 1 || !layout.controlsAbove || !layout.protocolAbove) throw new Error('Repeater tab settings are not above request/response: ' + JSON.stringify(layout));
    step('repeaterLayout', { toolsAboveResponse: true, controlsAboveGrid: ['Follow redirects', 'Cookie jar', 'SNI override', 'Send to Intruder', 'Send to Comparer', 'Notes', 'Group'], protocolInToolbar: true, geometry: { toolsBottom: layout.toolsBottom, gridTop: layout.gridTop } });

    // ================= 2. Repeater request context menu: GET↔POST, JSON↔XML =================
    const reqRaw = `GET /ctx-conv?alpha=1&beta=two HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\n\n`;
    await fillRaw(page, '#rp-grid textarea.msg-textarea', reqRaw);
    await rightClickRaw(page);
    const menuActs = await page.locator('#ctx-menu button[data-act]').evaluateAll((els) => els.map((e) => ({ act: e.dataset.act, disabled: e.disabled, text: e.innerText.trim() })));
    const actMap = Object.fromEntries(menuActs.map((m) => [m.act, m]));
    for (const need of ['get2post', 'post2get', 'json2xml', 'xml2json', 'copy-url', 'copy-curl', 'send-intruder', 'send-comparer', 'send-organizer', 'csrf-poc', 'clickjack-poc']) if (!actMap[need]) throw new Error('context menu missing ' + need + ': ' + JSON.stringify(menuActs));
    if (actMap.get2post.disabled || !actMap.post2get.disabled || !actMap.json2xml.disabled || !actMap.xml2json.disabled) throw new Error('GET menu disabled states wrong: ' + JSON.stringify(actMap));
    if (!actMap['send-repeater']) throw new Error('editable Repeater menu should offer Send to Repeater');
    await menuClick(page, 'get2post');
    await page.waitForFunction(() => (document.querySelector('#rp-grid textarea.msg-textarea')?.value || '').startsWith('POST /ctx-conv HTTP/1.1'), null, { timeout: 6000 });
    let v = await rawVal(page);
    if (!v.includes('Content-Type: application/x-www-form-urlencoded') || !v.includes('Content-Length: 16') || !v.trimEnd().endsWith('alpha=1&beta=two') || !v.includes('Host: 127.0.0.1:' + ORIGIN_PORT)) throw new Error('GET→POST conversion wrong: ' + JSON.stringify(v.slice(0, 260)));
    await rightClickRaw(page);
    if (await page.locator('#ctx-menu button[data-act="post2get"]').isDisabled()) throw new Error('POST→GET should be enabled after conversion');
    await menuClick(page, 'post2get');
    await page.waitForFunction(() => (document.querySelector('#rp-grid textarea.msg-textarea')?.value || '').startsWith('GET /ctx-conv?alpha=1&beta=two HTTP/1.1'), null, { timeout: 6000 });
    v = await rawVal(page);
    if (/Content-Length/i.test(v) || /Content-Type/i.test(v) || /alpha=1&beta=two/.test(v.split('\n\n')[1] || '')) throw new Error('POST→GET conversion left body/headers: ' + JSON.stringify(v));
    step('convertMethod', { getToPost: 'POST /ctx-conv + form body (Content-Length 16, Content-Type)', postToGet: 'GET /ctx-conv?alpha=1&beta=two (no body/Content-Length)' });

    // JSON → XML → JSON on the body
    const jsonBody = '{"user":{"name":"alice","id":7},"tags":["a","b"],"active":true}';
    await fillRaw(page, '#rp-grid textarea.msg-textarea', `POST /ctx-json HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\nContent-Type: application/json\n\n${jsonBody}`);
    await rightClickRaw(page);
    if (await page.locator('#ctx-menu button[data-act="json2xml"]').isDisabled()) throw new Error('JSON→XML should be enabled for a JSON body');
    if (!(await page.locator('#ctx-menu button[data-act="xml2json"]').isDisabled())) throw new Error('XML→JSON should be disabled for a JSON body');
    await menuClick(page, 'json2xml');
    await page.waitForFunction(() => (document.querySelector('#rp-grid textarea.msg-textarea')?.value || '').includes('<?xml version="1.0" encoding="UTF-8"?>'), null, { timeout: 6000 });
    v = await rawVal(page);
    const xmlBody = '<?xml version="1.0" encoding="UTF-8"?>\n<root><user><name>alice</name><id>7</id></user><tags>a</tags><tags>b</tags><active>true</active></root>';
    if (!v.includes(xmlBody) || !v.includes('Content-Type: application/xml') || !v.includes('Content-Length: ' + Buffer.byteLength(xmlBody))) throw new Error('JSON→XML conversion wrong: ' + JSON.stringify(v.slice(0, 420)));
    await rightClickRaw(page);
    if (await page.locator('#ctx-menu button[data-act="xml2json"]').isDisabled()) throw new Error('XML→JSON should be enabled for an XML body');
    await menuClick(page, 'xml2json');
    await page.waitForFunction(() => (document.querySelector('#rp-grid textarea.msg-textarea')?.value || '').includes('"name": "alice"'), null, { timeout: 6000 });
    v = await rawVal(page);
    const bodyOut = v.split('\n\n').slice(1).join('\n\n');
    const parsed = JSON.parse(bodyOut);
    if (JSON.stringify(parsed) !== JSON.stringify({ user: { name: 'alice', id: 7 }, tags: ['a', 'b'], active: true })) throw new Error('XML→JSON round-trip wrong: ' + bodyOut);
    if (!v.includes('Content-Type: application/json') || !v.includes('Content-Length: ' + Buffer.byteLength(bodyOut))) throw new Error('XML→JSON headers wrong: ' + JSON.stringify(v.slice(0, 220)));
    step('convertBody', { jsonToXml: xmlBody.slice(0, 82) + '…', xmlToJson: { user: parsed.user, tags: parsed.tags, active: parsed.active }, contentTypeUpdated: true });

    // ================= 3. Copy URL / Copy as curl / Send to … / CSRF PoC from context menu =================
    await rightClickRaw(page);
    await menuClick(page, 'copy-url');
    await page.waitForFunction(() => /Copied URL/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 5000 });
    let clip = await page.evaluate(() => navigator.clipboard.readText());
    if (clip !== `http://127.0.0.1:${ORIGIN_PORT}/ctx-json`) throw new Error('Copy URL clipboard wrong: ' + clip);
    const curlRaw = `GET /curl-me?x=1 HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\nX-Test: one\n\n`;
    await fillRaw(page, '#rp-grid textarea.msg-textarea', curlRaw);
    await rightClickRaw(page);
    await menuClick(page, 'copy-curl');
    await page.waitForFunction(() => /Copied curl command/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 5000 });
    clip = await page.evaluate(() => navigator.clipboard.readText());
    for (const want of ['curl -X GET', "-H 'X-Test: one'", `'http://127.0.0.1:${ORIGIN_PORT}/curl-me?x=1'`]) if (!clip.includes(want)) throw new Error('Copy as curl clipboard missing ' + want + ': ' + clip);
    step('copyUrlAndCurl', { url: `http://127.0.0.1:${ORIGIN_PORT}/ctx-json`, curl: clip.slice(0, 120) });

    // Send to Comparer (from raw request; no stored flow needed)
    await rightClickRaw(page);
    await menuClick(page, 'send-comparer');
    await page.waitForFunction(() => document.querySelector('#nav-tabs .nav-tab.active')?.dataset.tab === 'comparer', null, { timeout: 7000 });
    await page.waitForFunction(() => /flow #0 GET \/curl-me\?x=1/.test(document.querySelector('#view')?.innerText || ''), null, { timeout: 6000 });
    await nav(page, 'repeater');
    // Send to Organizer
    await page.waitForSelector('#rp-grid textarea.msg-textarea', { timeout: 8000 });
    await rightClickRaw(page);
    await menuClick(page, 'send-organizer');
    await page.waitForFunction(() => /Saved to Organizer/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 7000 });
    const orgToast = (await page.locator('#toast').innerText()).replace(/\s+/g, ' ').slice(0, 70);
    await nav(page, 'organizer');
    await page.waitForFunction(() => /curl-me/.test(document.querySelector('#view')?.innerText || ''), null, { timeout: 7000 });
    await nav(page, 'repeater');
    // Send to Intruder
    await page.waitForSelector('#rp-grid textarea.msg-textarea', { timeout: 8000 });
    await rightClickRaw(page);
    await menuClick(page, 'send-intruder');
    await page.waitForFunction(() => document.querySelector('#nav-tabs .nav-tab.active')?.dataset.tab === 'intruder', null, { timeout: 7000 });
    await page.waitForSelector('#it-grid textarea.msg-textarea', { timeout: 8000 });
    const itTpl = await page.locator('#it-grid textarea.msg-textarea').first().inputValue();
    if (!itTpl.includes('GET /curl-me?x=1 HTTP/1.1') || !itTpl.includes('Host: 127.0.0.1:' + ORIGIN_PORT) || !itTpl.includes('X-Test: one')) throw new Error('Send to Intruder from context menu wrong: ' + JSON.stringify(itTpl.slice(0, 200)));
    await nav(page, 'repeater');
    // CSRF PoC generated from the raw Repeater request (no stored flow)
    await page.waitForSelector('#rp-grid textarea.msg-textarea', { timeout: 8000 });
    await fillRaw(page, '#rp-grid textarea.msg-textarea', `POST /csrf-ctx HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\nContent-Type: application/x-www-form-urlencoded\n\nuser=alice&role=admin`);
    await rightClickRaw(page);
    await menuClick(page, 'csrf-poc');
    await page.waitForSelector('#poc-root textarea#poc-html', { timeout: 8000 });
    await page.waitForFunction(() => (document.querySelector('#poc-html')?.value || '').includes('csrf-ctx'), null, { timeout: 8000 });
    const pocHtml = await page.locator('#poc-html').inputValue();
    for (const want of [`action="http://127.0.0.1:${ORIGIN_PORT}/csrf-ctx"`, 'method="POST"', 'name="user"', 'value="alice"', 'name="role"', 'value="admin"']) if (!pocHtml.includes(want)) throw new Error('CSRF PoC from request missing ' + want + ': ' + pocHtml.slice(0, 300));
    const pocPill = (await page.locator('.poc-head .pill').innerText()).trim();
    if (pocPill !== 'Request') throw new Error('request-based CSRF PoC pill should read Request: ' + pocPill);
    await page.locator('#poc-close').click();
    await page.waitForFunction(() => !document.getElementById('poc-root'), null, { timeout: 5000 });
    step('sendToAndCsrf', { comparer: '/curl-me + X-Test header', organizer: orgToast, intruder: 'GET /curl-me?x=1 + Host + X-Test', csrfRequestBased: { pill: pocPill, action: `http://127.0.0.1:${ORIGIN_PORT}/csrf-ctx`, fields: ['user=alice', 'role=admin'] } });

    // ================= 4. Repeater tab context menu + global (read-only) request context menu =================
    const beforeTabs = await page.locator('#repeater-tabs .rtab').count();
    await page.locator('#repeater-tabs .rtab.active').click({ button: 'right' });
    await menuWait(page);
    const tabActs = await page.locator('#ctx-menu button[data-act]').evaluateAll((els) => els.map((e) => e.dataset.act));
    for (const need of ['get2post', 'post2get', 'copy-url', 'copy-curl', 'send-comparer', 'send-organizer', 'csrf-poc', 'dup', 'rename', 'close']) if (!tabActs.includes(need)) throw new Error('tab context menu missing ' + need + ': ' + JSON.stringify(tabActs));
    await menuClick(page, 'dup');
    await page.waitForFunction((n) => document.querySelectorAll('#repeater-tabs .rtab').length === n + 1, beforeTabs, { timeout: 6000 });
    await page.locator('#repeater-tabs .rtab.active').click({ button: 'right' });
    await menuWait(page);
    await menuClick(page, 'close');
    await page.waitForFunction((n) => document.querySelectorAll('#repeater-tabs .rtab').length === n, beforeTabs, { timeout: 6000 });
    step('repeaterTabMenu', { requestActions: 9, tabActions: ['dup', 'rename', 'close'], duplicateAndClose: true, tabs: beforeTabs });

    // Seed a proxy flow for the global read-only request context menu
    const seeded = await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/global-ctx`);
    if (seeded.status !== 200) throw new Error('proxy seed failed');
    await page.waitForTimeout(500);
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 10000 });
    await page.waitForFunction(() => (document.querySelector('#history-detail')?.innerText || '').includes('/global-ctx'), null, { timeout: 8000 });
    await page.locator('#hd-grid .msg-pane').first().locator('textarea.msg-textarea').first().click({ button: 'right' });
    await menuWait(page);
    const globalActs = await page.locator('#ctx-menu button[data-act]').evaluateAll((els) => els.map((e) => e.dataset.act));
    if (globalActs.includes('get2post')) throw new Error('read-only global menu must not offer conversions: ' + JSON.stringify(globalActs));
    for (const need of ['copy-url', 'copy-curl', 'send-repeater', 'send-intruder', 'send-comparer', 'send-organizer', 'csrf-poc', 'clickjack-poc']) if (!globalActs.includes(need)) throw new Error('global context menu missing ' + need + ': ' + JSON.stringify(globalActs));
    await menuClick(page, 'send-repeater');
    await page.waitForFunction(() => document.querySelector('#nav-tabs .nav-tab.active')?.dataset.tab === 'repeater', null, { timeout: 8000 });
    await page.waitForSelector('#rp-grid textarea.msg-textarea', { timeout: 8000 });
    const rpGlobal = await rawVal(page);
    if (!rpGlobal.includes('GET /global-ctx HTTP/1.1') || !rpGlobal.includes('Host: 127.0.0.1:' + ORIGIN_PORT)) throw new Error('Send to Repeater from global menu wrong: ' + JSON.stringify(rpGlobal.slice(0, 140)));
    step('globalRequestMenu', { actions: globalActs.filter((a) => !a.startsWith('send-') || a === 'send-repeater').length, noConversionsWhenReadOnly: true, sendToRepeater: 'GET /global-ctx + Host' });

    // ================= 5. Settings workspace: grouped tabs + Network tabs =================
    await nav(page, 'settings');
    await page.waitForSelector('#set-theme', { timeout: 8000 });
    const groups = (await page.locator('.settings-side .settings-group').allInnerTexts()).map((x) => x.trim());
    if (JSON.stringify(groups) !== JSON.stringify(['TOOLS', 'NETWORK', 'USER INTERFACE', 'PROJECT'])) throw new Error('settings groups wrong: ' + JSON.stringify(groups));
    const navItems = (await page.locator('.settings-side .snav').allInnerTexts()).map((x) => x.trim());
    for (const want of ['Proxy', 'Repeater', 'Intruder', 'Connections', 'DNS', 'TLS', 'HTTP', 'Appearance', 'Hotkeys', 'Certificate authority', 'Project']) if (!navItems.includes(want)) throw new Error('settings nav missing ' + want + ': ' + JSON.stringify(navItems));
    if (!(await page.locator('.settings-crumb').innerText()).includes('User interface › Appearance')) throw new Error('appearance crumb wrong');
    await settingsPage(page, 'proxy');
    for (const id of ['#set-proxy-host', '#set-proxy-port', '#set-ic-req', '#set-ic-resp', '#set-ic-scope']) if (!(await page.locator(id).count())) throw new Error('Tools→Proxy missing ' + id);
    await settingsPage(page, 'project-scope');
    for (const id of ['#set-scope-include', '#set-scope-exclude']) if (!(await page.locator(id).count())) throw new Error('Project→Scope missing ' + id);
    await settingsPage(page, 'project-logging');
    if (!(await page.locator('#set-logging').count())) throw new Error('Project→Logging missing #set-logging');
    await settingsPage(page, 'proxy');
    await settingsPage(page, 'network-connections');
    await page.waitForSelector('#set-connect-timeout', { timeout: 6000 });
    const netHead = (await page.locator('.settings-card h2').innerText()).trim();
    if (netHead !== 'Network' || !(await page.locator('.settings-crumb').innerText()).includes('Network › Connections')) throw new Error('Network→Connections header/crumb wrong: ' + netHead);
    if ((await page.locator('#set-connect-timeout').inputValue()) !== '120' || (await page.locator('#set-response-timeout').inputValue()) !== '120') throw new Error('default timeout values wrong');
    await page.locator('#net-proxy-add').click();
    await page.waitForFunction(() => document.querySelectorAll('#net-proxy-rules tbody tr').length === 1, null, { timeout: 5000 });
    await page.locator('#net-proxy-rules .np-dest').first().fill('nomatch.invalid');
    await page.locator('#net-proxy-rules .np-host').first().fill('127.0.0.1');
    await page.locator('#net-proxy-rules .np-port').first().fill(String(PROXY_PORT));
    await page.locator('#net-proxy-rules .np-desc').first().fill('smoke proxy');
    await saveSettings(page);
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(SHOT_DIR, 'r48-settings-network-connections.png') });
    // non-matching rule → direct to origin
    await nav(page, 'repeater');
    await page.waitForSelector('#rp-grid textarea.msg-textarea', { timeout: 8000 });
    await fillRaw(page, '#rp-grid textarea.msg-textarea', `GET /net-direct HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\n\n`);
    await page.locator('#rp-send').click();
    await page.waitForFunction(() => /200/.test(document.querySelector('#rp-status')?.textContent || '') && !/Sending/.test(document.querySelector('#rp-status')?.textContent || ''), null, { timeout: 12000 });
    await page.waitForTimeout(350);
    if (!originLog.some((r) => r.url === '/net-direct' && r.host === `127.0.0.1:${ORIGIN_PORT}`) || proxyLog.length !== 0) throw new Error('non-matching upstream proxy rule should stay direct');
    // rule "*" → via mock upstream HTTP proxy
    await nav(page, 'settings');
    await settingsPage(page, 'network-connections');
    await page.waitForSelector('#net-proxy-rules tbody tr', { timeout: 6000 });
    if ((await page.locator('#net-proxy-rules .np-host').first().inputValue()) !== '127.0.0.1' || (await page.locator('#net-proxy-rules .np-port').first().inputValue()) !== String(PROXY_PORT)) throw new Error('upstream proxy rule not persisted after save');
    await page.locator('#net-proxy-rules .np-dest').first().fill('*');
    await saveSettings(page);
    await nav(page, 'repeater');
    await page.waitForSelector('#rp-grid textarea.msg-textarea', { timeout: 8000 });
    await fillRaw(page, '#rp-grid textarea.msg-textarea', `GET /net-via-proxy HTTP/1.1\nHost: 127.0.0.1:${ORIGIN_PORT}\n\n`);
    await page.locator('#rp-send').click();
    await page.waitForFunction(() => /200/.test(document.querySelector('#rp-status')?.textContent || '') && !/Sending/.test(document.querySelector('#rp-status')?.textContent || ''), null, { timeout: 12000 });
    await page.waitForFunction(() => Array.from(document.querySelectorAll('#rp-grid textarea.msg-textarea')).some((t) => (t.value || '').includes('upstream-proxy-ok')), null, { timeout: 8000 });
    const proxySeen = proxyLog[proxyLog.length - 1];
    if (!proxySeen || proxySeen.url !== `http://127.0.0.1:${ORIGIN_PORT}/net-via-proxy` || proxySeen.host !== `127.0.0.1:${ORIGIN_PORT}` || proxySeen.method !== 'GET') throw new Error('upstream proxy did not receive the expected absolute-form request: ' + JSON.stringify(proxySeen));
    if (originLog.some((r) => r.url === '/net-via-proxy')) throw new Error('origin should not be contacted when a matching upstream proxy rule is active');
    // disable rule for subsequent direct tests
    await nav(page, 'settings');
    await settingsPage(page, 'network-connections');
    await page.waitForSelector('#net-proxy-rules tbody tr', { timeout: 6000 });
    await page.locator('#net-proxy-rules .np-enabled').first().uncheck();
    await saveSettings(page);
    step('networkUpstreamProxy', { ruleTable: 'enabled/destination/proxy host/port/user/pass/desc', nonMatchingDest: 'direct → originA /net-direct', wildcardDest: 'via mock proxy → ' + proxySeen.url, originUntouched: true });

    // ================= 6. Network → DNS override =================
    await settingsPage(page, 'network-dns');
    await page.waitForSelector('#net-dns-add', { timeout: 6000 });
    if (!(await page.locator('.settings-crumb').innerText()).includes('Network › DNS')) throw new Error('DNS crumb wrong');
    await page.locator('#net-dns-add').click();
    await page.waitForFunction(() => document.querySelectorAll('#net-dns-rules tbody tr').length === 1, null, { timeout: 5000 });
    await page.locator('#net-dns-rules .nd-hostname').first().fill('pinned.test');
    await page.locator('#net-dns-rules .nd-ip').first().fill('127.0.0.1');
    await page.locator('#net-dns-rules .nd-remove').first().isVisible();
    await saveSettings(page);
    await nav(page, 'repeater');
    await page.waitForSelector('#rp-grid textarea.msg-textarea', { timeout: 8000 });
    await page.locator('#rtab-add').click();
    await page.waitForTimeout(350);
    await fillRaw(page, '#rp-grid textarea.msg-textarea', `GET /pinned-path HTTP/1.1\nHost: pinned.test:${ORIGIN_PORT}\n\n`);
    if ((await page.locator('#rp-host').inputValue()) !== 'pinned.test' || (await page.locator('#rp-port').inputValue()) !== String(ORIGIN_PORT)) throw new Error('raw Host did not sync pinned.test target: ' + await page.locator('#rp-host').inputValue() + ':' + await page.locator('#rp-port').inputValue());
    const beforePin = originLog.length;
    await page.locator('#rp-send').click();
    await page.waitForFunction(() => /200/.test(document.querySelector('#rp-status')?.textContent || '') && !/Sending/.test(document.querySelector('#rp-status')?.textContent || ''), null, { timeout: 12000 });
    await page.waitForTimeout(350);
    const pinnedHit = originLog.slice(beforePin).find((r) => r.url === '/pinned-path');
    if (!pinnedHit || pinnedHit.host !== `pinned.test:${ORIGIN_PORT}`) throw new Error('DNS override request did not reach origin with original Host: ' + JSON.stringify(originLog.slice(beforePin)));
    step('networkDnsOverride', { mapping: 'pinned.test → 127.0.0.1', originSaw: { path: pinnedHit.url, host: pinnedHit.host }, note: 'Host header/TLS name keep original hostname' });

    // ================= 7. HTTP default protocol + Tools defaults =================
    await nav(page, 'settings');
    await settingsPage(page, 'network-http');
    await page.waitForSelector('#set-http-default-protocol', { timeout: 6000 });
    if (!(await page.locator('.settings-crumb').innerText()).includes('Network › HTTP')) throw new Error('HTTP crumb wrong');
    await page.locator('#set-http-default-protocol').selectOption('http2');
    await saveSettings(page);
    await settingsPage(page, 'repeater-tools');
    await page.waitForSelector('#set-repeater-redirect-mode', { timeout: 6000 });
    await page.locator('#set-repeater-redirect-mode').selectOption('always');
    await page.locator('#set-repeater-cookiejar').check();
    await saveSettings(page);
    await settingsPage(page, 'intruder-tools');
    await page.waitForSelector('#set-intruder-concurrency', { timeout: 6000 });
    await page.locator('#set-intruder-concurrency').fill('3');
    await page.locator('#set-intruder-follow').check();
    await saveSettings(page);
    await nav(page, 'repeater');
    await page.waitForSelector('#rp-grid textarea.msg-textarea', { timeout: 8000 });
    await page.locator('#rtab-add').click();
    await page.waitForTimeout(350);
    const newTabState = { protocol: await page.locator('#rp-protocol').inputValue(), follow: await page.locator('#rp-follow').isChecked(), jar: await page.locator('#rp-cookiejar').isChecked(), firstLine: (await rawVal(page)).split('\n')[0] };
    if (newTabState.protocol !== 'http2' || !newTabState.follow || !newTabState.jar || !/ HTTP\/2$/.test(newTabState.firstLine)) throw new Error('new Repeater tab defaults from Settings not applied: ' + JSON.stringify(newTabState));
    await nav(page, 'intruder');
    await page.waitForSelector('#it-tab-add', { timeout: 8000 });
    await page.locator('#it-tab-add').click();
    await page.waitForTimeout(400);
    const itState = { protocol: await page.locator('#it-protocol').inputValue(), concurrency: await page.locator('#it-concurrency').inputValue(), follow: await page.locator('#it-follow').isChecked() };
    if (itState.protocol !== 'http2' || itState.concurrency !== '3' || !itState.follow) throw new Error('new Intruder attack tab defaults from Settings not applied: ' + JSON.stringify(itState));
    step('toolDefaults', { newRepeaterTab: newTabState, newIntruderTab: itState });

    // ================= 8. TLS tab + reload persistence =================
    await nav(page, 'settings');
    await settingsPage(page, 'network-tls');
    await page.waitForSelector('#set-tls-min', { timeout: 6000 });
    if (!(await page.locator('#settings-card, .settings-card').count())) throw new Error('settings card missing');
    if (!(await page.locator('.settings-crumb').innerText()).includes('Network › TLS')) throw new Error('TLS crumb wrong');
    await page.locator('#set-tls-min').selectOption('1.3');
    await saveSettings(page);
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 10000 });
    await page.waitForTimeout(700);
    await nav(page, 'settings');
    await page.waitForSelector('#set-theme', { timeout: 8000 });
    await settingsPage(page, 'network-tls');
    await page.waitForSelector('#set-tls-min', { timeout: 6000 });
    if ((await page.locator('#set-tls-min').inputValue()) !== '1.3') throw new Error('TLS minimum version not persisted: ' + await page.locator('#set-tls-min').inputValue());
    await settingsPage(page, 'network-connections');
    await page.waitForSelector('#set-connect-timeout', { timeout: 6000 });
    const persistedRow = await page.locator('#net-proxy-rules tbody tr').first().evaluate((tr) => ({ dest: tr.querySelector('.np-dest').value, host: tr.querySelector('.np-host').value, port: tr.querySelector('.np-port').value, enabled: tr.querySelector('.np-enabled').checked }));
    if (persistedRow.dest !== '*' || persistedRow.host !== '127.0.0.1' || persistedRow.port !== String(PROXY_PORT) || persistedRow.enabled) throw new Error('upstream proxy rule not restored after reload: ' + JSON.stringify(persistedRow));
    await page.screenshot({ path: path.join(SHOT_DIR, 'r48-settings-network.png') });
    await settingsPage(page, 'network-dns');
    await page.waitForSelector('#net-dns-rules tbody tr', { timeout: 6000 });
    const dnsRow = await page.locator('#net-dns-rules tbody tr').first().evaluate((tr) => ({ host: tr.querySelector('.nd-hostname').value, ip: tr.querySelector('.nd-ip').value }));
    if (dnsRow.host !== 'pinned.test' || dnsRow.ip !== '127.0.0.1') throw new Error('DNS override not persisted: ' + JSON.stringify(dnsRow));
    await settingsPage(page, 'network-http');
    if ((await page.locator('#set-http-default-protocol').inputValue()) !== 'http2') throw new Error('HTTP default protocol not persisted');
    await settingsPage(page, 'fundamental').catch(() => {});
    await settingsPage(page, 'general');
    if (!(await page.locator('#set-theme').count())) throw new Error('Appearance page theme select missing');
    step('persistence', { tlsMin: '1.3', proxyRule: persistedRow, dnsOverride: dnsRow, httpDefaultProtocol: 'http2' });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R48 SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r48-failure.png') }); } catch (_) {}
  } finally {
    await context.close(); await browser.close(); origin.close(); mockProxy.close();
  }
  fs.writeFileSync(path.join(SHOT_DIR, 'r48-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
