// Collaborator · Interactsh client smoke: domain choice + custom server URL + auth token + custom
// poll interval → register, mint payloads, poll HTTP/HTTPS/DNS/SMTP/LDAP interactions through a
// mock Interactsh server (real RSA-OAEP + AES-256-CTR crypto), protocol filter chips + search,
// raw interaction detail, auto-poll at the custom interval, reload persistence, disconnect.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const MOCK_PORT = Number(process.env.IS_MOCK_PORT || 19377);
const TOKEN = 'tok-smoke-77';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(250); }
// R79 P17: the Collaborator view has a Settings tab (OAST server settings) and numbered payload tabs
async function settingsTab(page) {
  await page.waitForSelector('#collab-tabstrip', { timeout: 10000 });
  await page.locator('.collab-ctab-main').click();
  await page.waitForSelector('#collab-is', { timeout: 8000 });
}
async function payloadTab(page) {
  await page.locator('#collab-tabstrip .collab-ctab .collab-ctab-name').first().click();
  await page.waitForSelector('#collab-tabpane', { timeout: 8000 });
}

(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  // ---- mock Interactsh server (protocol-compatible: /register, /poll, /deregister) ----
  const mock = { pubKey: null, corr: '', secret: '', registers: 0, polls: 0, deregs: 0, queue: [], pollAt: [], authSeen: [], deregBody: null };
  const readBody = (req) => new Promise((r) => { let b = ''; req.on('data', (d) => b += d); req.on('end', () => r(b)); });
  const server = http.createServer(async (req, res) => {
    const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    try {
      if (req.url.startsWith('/register') && req.method === 'POST') {
        const auth = req.headers.authorization || '';
        mock.authSeen.push('register:' + auth);
        if (auth !== TOKEN) { res.writeHead(401); res.end(); return; }
        const j = JSON.parse(await readBody(req));
        // The client sends a base64 PEM whose block label is "RSA PUBLIC KEY" but whose DER is
        // PKIX/SPKI (same as the official interactsh client) → parse by DER as spki.
        const pemTxt = Buffer.from(j['public-key'], 'base64').toString('utf8');
        const derB64 = pemTxt.split('\n').filter((l) => !l.startsWith('---')).join('');
        mock.pubKey = crypto.createPublicKey({ key: Buffer.from(derB64, 'base64'), format: 'der', type: 'spki' });
        mock.corr = j['correlation-id']; mock.secret = j['secret-key']; mock.registers++;
        send(200, { message: 'registration successful' }); return;
      }
      if (req.url.startsWith('/poll')) {
        const auth = req.headers.authorization || '';
        mock.authSeen.push('poll:' + auth);
        if (auth !== TOKEN) { res.writeHead(401); res.end(); return; }
        const u = new URL(req.url, 'http://x');
        if (u.searchParams.get('id') !== mock.corr || u.searchParams.get('secret') !== mock.secret) { send(400, { error: 'could not get interactions: invalid secret key passed for user' }); return; }
        mock.polls++; mock.pollAt.push(Date.now());
        const items = mock.queue; mock.queue = [];
        const out = { data: [], aes_key: '', extra: [], tlddata: [] };
        if (items.length) {
          const key = crypto.randomBytes(32);
          for (const it of items) {
            const iv = crypto.randomBytes(16);
            const c = crypto.createCipheriv('aes-256-ctr', key, iv);
            const ct = Buffer.concat([iv, c.update(Buffer.from(it, 'utf8')), c.final()]);
            out.data.push(ct.toString('base64'));
          }
          out.aes_key = crypto.publicEncrypt({ key: mock.pubKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, key).toString('base64');
        }
        send(200, out); return;
      }
      if (req.url.startsWith('/deregister') && req.method === 'POST') {
        mock.deregs++; mock.deregBody = JSON.parse((await readBody(req)) || '{}');
        send(200, { message: 'deregistration successful' }); return;
      }
      res.writeHead(404); res.end('nope');
    } catch (e) { res.writeHead(500); res.end(String(e)); }
  });
  await new Promise((r) => server.listen(MOCK_PORT, '127.0.0.1', r));
  const serverURL = `http://127.0.0.1:${MOCK_PORT}`;

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1050 } });
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'collab-is-' + Date.now();
  const rows = async () => page.locator('#collab-table tbody tr').count();
  const wire = (protocol, fullId, extra = {}) => JSON.stringify({
    protocol, 'unique-id': mock.corr, 'full-id': fullId, 'remote-address': '203.0.113.50:44000',
    timestamp: new Date(Date.now() - 1500).toISOString(), ...extra,
  });
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(500);
    await nav(page, 'collaborator');
    await page.waitForSelector('#collab-wrap', { timeout: 10000 });
    await settingsTab(page);
    // A previous smoke run may have left an Interactsh session alive in this app process: disconnect it first.
    if ((await page.locator('#is-status').innerText()).includes('Connected')) {
      await page.locator('#is-disconnect').click();
      await page.waitForFunction(() => (document.querySelector('#is-status')?.textContent || '').trim() === 'Not connected', null, { timeout: 8000 });
    }

    // R79 P72 — the Interactsh config is process-wide (not per project): ui-desktop-collaborator-smtp-mail-smoke
    // points it at its mock server with a 1 s poll, and whatever ran before in this app process stays
    // in memory. Reset the custom server / token / poll interval first so the defaults below measure
    // the product, not a previous smoke's leftovers.
    const priorCfg = await page.evaluate(() => ({
      domain: (document.querySelector('#is-domain') || {}).value || '',
      poll: (document.querySelector('#is-poll') || {}).value || '',
      token: (document.querySelector('#is-token') || {}).value || '',
    }));
    if (priorCfg.domain !== 'oast.pro' || priorCfg.poll !== '5' || priorCfg.token !== '') {
      if (priorCfg.domain !== 'oast.pro') { await page.locator('#is-domain').selectOption('custom'); await page.waitForTimeout(150); }
      if (priorCfg.domain !== 'oast.pro') await page.locator('#is-server').fill('');
      if (priorCfg.token !== '') await page.locator('#is-token').fill('');
      await page.locator('#is-domain').selectOption('oast.pro');
      await page.locator('#is-poll').fill('5');
      await page.locator('#is-poll').press('Tab');
      await page.waitForTimeout(250);
      results.steps.resetPriorConfig = priorCfg;
      console.log('· reset the process-wide Interactsh config left by a previous smoke: ' + JSON.stringify(priorCfg));
    }

    // ---- initial state: presets, defaults, buttons ----
    const opts = await page.locator('#is-domain option').evaluateAll((els) => els.map((e) => e.value));
    for (const d of ['oast.pro', 'oast.live', 'oast.site', 'oast.online', 'oast.fun', 'oast.me', 'interact.sh', 'custom']) {
      if (!opts.includes(d)) throw new Error('Interactsh domain preset missing: ' + d + ' in ' + JSON.stringify(opts));
    }
    if ((await page.locator('#is-domain').inputValue()) !== 'oast.pro') throw new Error('default domain should be oast.pro');
    if ((await page.locator('#is-poll').inputValue()) !== '5') throw new Error('default poll interval should be 5');
    if ((await page.locator('#is-status').innerText()).trim() !== 'Not connected') throw new Error('initial interactsh status wrong');
    if (!(await page.locator('#is-mint').isDisabled())) throw new Error('mint should be disabled before connecting');
    if (!(await page.locator('#is-disconnect').isDisabled())) throw new Error('disconnect should be disabled before connecting');
    if (await page.locator('#is-custom-wrap').isVisible()) throw new Error('custom server input should be hidden for a preset domain');
    await payloadTab(page);
    await page.waitForFunction(() => document.querySelectorAll('.collab-chip').length >= 6, null, { timeout: 5000 });
    const chipProtos = await page.locator('.collab-chip').evaluateAll((els) => els.map((e) => e.dataset.proto));
    for (const p of ['all', 'http', 'https', 'dns', 'smtp', 'ldap']) if (!chipProtos.includes(p)) throw new Error('missing protocol filter chip: ' + p);
    await settingsTab(page);
    step('initial', { presets: opts.length, defaultDomain: 'oast.pro', defaultPoll: 5, chips: chipProtos });

    // ---- choose domain: preset → custom URL; set token + custom poll interval ----
    await page.locator('#is-domain').selectOption('oast.live');
    await page.waitForTimeout(250);
    if (await page.locator('#is-custom-wrap').isVisible()) throw new Error('custom input should hide for oast.live');
    await page.locator('#is-domain').selectOption('custom');
    await page.waitForTimeout(250);
    if (!(await page.locator('#is-custom-wrap').isVisible())) throw new Error('custom server input should appear for Custom…');
    await page.locator('#is-server').fill(serverURL);
    await page.locator('#is-token').fill('wrong-token');
    await page.locator('#is-poll').fill('1');
    await page.locator('#is-poll').press('Tab');
    await page.waitForTimeout(300);

    // ---- wrong token → auth error surfaced, not connected ----
    await page.locator('#is-connect').click();
    await page.waitForFunction(() => (document.querySelector('#is-status')?.textContent || '').toLowerCase().includes('token'), null, { timeout: 10000 });
    await page.waitForFunction(() => document.querySelector('#is-connect')?.innerText.trim() === 'Connect', null, { timeout: 8000 });
    if (!(await page.locator('#is-mint').isDisabled())) throw new Error('mint should stay disabled after a failed connect');
    step('authError', { status: (await page.locator('#is-status').innerText()).replace(/\s+/g, ' ').slice(0, 100), registers: mock.registers });

    // ---- correct token → connected; correlation id from the mock ----
    await page.locator('#is-token').fill(TOKEN);
    await page.locator('#is-connect').click();
    await page.waitForFunction(() => (document.querySelector('#is-status')?.textContent || '').includes('Connected'), null, { timeout: 12000 });
    const connStatus = (await page.locator('#is-status').innerText()).replace(/\s+/g, ' ');
    if (await page.locator('#is-connect').innerText() !== 'Reconnect') throw new Error('connect button should say Reconnect');
    if (mock.corr.length !== 20 || !/^[0-9a-v]{20}$/.test(mock.corr)) throw new Error('correlation id wrong: ' + mock.corr);
    if (mock.secret.length < 8 || !mock.pubKey || mock.pubKey.asymmetricKeyType !== 'rsa') throw new Error('registration payload wrong (secret/key)');
    if (!connStatus.includes(mock.corr) || !connStatus.includes(serverURL)) throw new Error('connected status missing correlation/server: ' + connStatus);
    if (await page.locator('#is-mint').isDisabled()) throw new Error('mint should be enabled after connect');
    if (!(await page.locator('#is-domain').isDisabled())) throw new Error('domain select should lock while connected');
    step('connected', { correlationId: mock.corr, server: serverURL, status: connStatus.slice(0, 120), authHeaders: mock.authSeen.slice(0, 2) });

    // ---- mint 2 payloads at the custom domain ----
    await page.locator('#is-mint-count').fill('2');
    await page.locator('#is-mint').click();
    await page.waitForFunction(() => document.querySelectorAll('.is-payload').length === 2, null, { timeout: 8000 });
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('Copied 2 payload URLs'), null, { timeout: 6000 });
    const hosts = await page.locator('.is-payload-host').evaluateAll((els) => els.map((e) => e.value));
    const urls = await page.locator('.is-payload-url').evaluateAll((els) => els.map((e) => e.value));
    for (let i = 0; i < hosts.length; i++) {
      if (!hosts[i].startsWith(mock.corr) || hosts[i].length !== 33 + 1 + '127.0.0.1'.length || !hosts[i].endsWith('.127.0.0.1')) throw new Error('payload host wrong: ' + hosts[i]);
      if (urls[i] !== 'http://' + hosts[i]) throw new Error('payload URL wrong: ' + urls[i]);
    }
    const labels = hosts.map((h) => h.split('.')[0]);
    if (new Set(labels).size !== 2) throw new Error('payload labels not unique');
    const clip = await page.evaluate(async () => await navigator.clipboard.readText());
    if (!clip.includes(urls[0]) || !clip.includes(urls[1])) throw new Error('clipboard missing minted payload URLs');
    await page.locator('.is-payload-copy[data-kind="host"]').first().click();
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('Payload host copied'), null, { timeout: 5000 });
    const clipHost = await page.evaluate(async () => await navigator.clipboard.readText());
    if (!hosts.includes(clipHost)) throw new Error('Copy host clipboard wrong: ' + clipHost);
    step('payloadsMinted', { count: hosts.length, host: hosts[0], labelLen: labels[0].length, copiedUrls: true, copiedHost: true });

    // ---- queue one interaction per protocol: http, https, dns, smtp, ldap ----
    mock.queue.push(wire('http', labels[0], {
      'raw-request': `GET /oob/http?x=1 HTTP/1.1\r\nHost: ${hosts[0]}\r\nX-Test: http-hit\r\nUser-Agent: smoke\r\n\r\nbody=http`,
      'raw-response': 'HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\n\r\nok',
    }));
    mock.queue.push(wire('https', labels[0], {
      'raw-request': `POST /oob/https HTTP/1.1\r\nHost: ${hosts[0]}\r\nContent-Length: 9\r\n\r\nhttpsbody`,
      'raw-response': 'HTTP/1.1 200 OK\r\n\r\nok',
    }));
    mock.queue.push(wire('dns', hosts[1], { 'q-type': 'A', 'raw-request': `;; opcode: QUERY\n;; QUESTION SECTION:\n;${hosts[1]}.\tIN\t A\n`, 'raw-response': ';; ANSWER SECTION:\n' }));
    mock.queue.push(wire('smtp', hosts[1], { 'smtp-from': 'attacker@example.com', 'raw-request': 'EHLO attacker\r\nMAIL FROM:<attacker@example.com>\r\nDATA\r\nsubject: hi\r\n\r\nhello' }));
    mock.queue.push(wire('ldap', hosts[1], { 'raw-request': `ldap search base=dc=example,dc=com filter=(uid=${labels[1]})` }));
    await payloadTab(page);
    await page.locator('#collab-refresh').click();
    await page.waitForFunction(() => document.querySelectorAll('#collab-table tbody tr').length === 5, null, { timeout: 12000 });
    const cntTxt = (await page.locator('#collab-count').innerText()).replace(/\s+/g, ' ');
    if (!cntTxt.includes('5 interactions')) throw new Error('interaction count wrong: ' + cntTxt);
    const theadTxt = (await page.locator('#collab-table thead').innerText()).replace(/\s+/g, ' ');
    if (theadTxt.trim() !== '# Time Type Payload Source IP address Comment') throw new Error('collab table header wrong: ' + theadTxt);
    const tableTxt = (await page.locator('#collab-table tbody').innerText()).replace(/\s+/g, ' ');
    const badges = await page.locator('#collab-table .collab-proto').allInnerTexts();
    for (const p of ['HTTP', 'HTTPS', 'DNS', 'SMTP', 'LDAP']) {
      if (!badges.includes(p)) throw new Error('missing protocol badge in table: ' + p + ' (got ' + JSON.stringify(badges) + ')');
    }
    for (const want of ['203.0.113.50:44000', labels[0], labels[1]]) if (!tableTxt.includes(want)) throw new Error('table missing ' + want + ': ' + tableTxt.slice(0, 300));
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(SHOT_DIR, 'r45-collaborator-interactsh.png') });
    step('protocolsRendered', { rows: 5, badges, count: cntTxt, header: theadTxt.slice(0, 110) });

    // ---- protocol filter chips: each shows only its protocol row(s) ----
    const chip = (p) => page.locator(`.collab-chip[data-proto="${p}"]`);
    for (const [p, expectRows, mustHave, mustNotHave] of [
      ['http', 1, 'HTTP', 'DNS'], ['https', 1, 'HTTPS', 'DNS'],
      ['dns', 1, 'DNS', 'HTTPS'], ['smtp', 1, 'SMTP', 'HTTP'], ['ldap', 1, 'LDAP', 'HTTP'],
    ]) {
      await chip(p).click();
      await page.waitForFunction((n) => document.querySelectorAll('#collab-table tbody tr').length === n, expectRows, { timeout: 5000 });
      const t = (await page.locator('#collab-table tbody').innerText()).replace(/\s+/g, ' ');
      if (!t.includes(mustHave)) throw new Error(`filter ${p} missing ${mustHave}: ` + t.slice(0, 200));
      if (t.includes(mustNotHave)) throw new Error(`filter ${p} leaked ${mustNotHave}: ` + t.slice(0, 200));
      const c = (await page.locator('#collab-count').innerText()).replace(/\s+/g, ' ');
      if (!c.includes('showing 1')) throw new Error('count should say showing 1 while filtered: ' + c);
    }
    await chip('all').click();
    await page.waitForFunction(() => document.querySelectorAll('#collab-table tbody tr').length === 5, null, { timeout: 5000 });
    step('protocolFilters', { http: 1, https: 1, dns: 1, smtp: 1, ldap: 1, all: 5 });

    // ---- detail: Description tab shows the kv; Request to Collaborator shows the raw interaction ----
    await page.locator('#collab-table tbody tr').filter({ hasText: 'DNS' }).click();
    await page.waitForFunction(() => (document.querySelector('#collab-detail')?.innerText || '').includes('Interaction #'), null, { timeout: 5000 });
    const dtab = (id) => page.locator(`#collab-detail .collab-dtab[data-dtab="${id}"]`);
    await dtab('description').click();
    await page.waitForTimeout(200);
    const dnsDesc = (await page.locator('#collab-detail').innerText()).replace(/\s+/g, ' ');
    for (const want of ['DNS', 'Interactsh client', labels[1]]) {
      if (!dnsDesc.includes(want)) throw new Error('dns description missing ' + want + ': ' + dnsDesc.slice(0, 400));
    }
    await dtab('request').click();
    await page.waitForTimeout(200);
    const dnsDetail = (await page.locator('#collab-detail').innerText()).replace(/\s+/g, ' ');
    for (const want of ['protocol: dns', 'q-type: A', 'QUESTION SECTION', labels[1]]) {
      if (!dnsDetail.includes(want)) throw new Error('dns request tab missing ' + want + ': ' + dnsDetail.slice(0, 400));
    }
    await page.locator('#collab-table tbody tr').filter({ has: page.locator('.collab-proto-http') }).click();
    await page.waitForFunction(() => (document.querySelector('#collab-detail')?.innerText || '').includes('X-Test: http-hit'), null, { timeout: 5000 });
    const httpDetail = (await page.locator('#collab-detail').innerText()).replace(/\s+/g, ' ');
    for (const want of ['X-Test: http-hit', 'body=http']) {
      if (!httpDetail.includes(want)) throw new Error('http request tab (Pretty) missing ' + want + ': ' + httpDetail.slice(0, 500));
    }
    await page.locator('#collab-dview-raw').click();
    await page.waitForTimeout(200);
    const httpRaw = (await page.locator('#collab-detail').innerText()).replace(/\s+/g, ' ');
    for (const want of ['protocol: http', 'raw-request', 'raw-response']) {
      if (!httpRaw.includes(want)) throw new Error('http request tab (Raw) missing ' + want + ': ' + httpRaw.slice(0, 500));
    }
    await dtab('description').click();
    await page.waitForTimeout(200);
    const httpDesc = (await page.locator('#collab-detail').innerText()).replace(/\s+/g, ' ');
    for (const want of ['HTTP', 'Interactsh client']) {
      if (!httpDesc.includes(want)) throw new Error('http description missing ' + want + ': ' + httpDesc.slice(0, 500));
    }
    step('detailRendering', { dnsRaw: true, httpHeaders: true, httpBody: true, sourceLabel: 'Interactsh client' });

    // ---- custom poll interval: auto-poll picks up a new DNS interaction without clicking Poll now ----
    await page.locator('.collab-chip[data-proto="dns"]').click();
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(SHOT_DIR, 'r45-collaborator-interactsh-filter.png') });
    await page.locator('.collab-chip[data-proto="all"]').click();
    await page.waitForTimeout(300);
    const pollsBefore = mock.polls;
    mock.queue.push(wire('dns', labels[1], { 'q-type': 'TXT', 'raw-request': `;; opcode: QUERY\n;; QUESTION SECTION:\n;${hosts[1]}.\tIN\t TXT\n`, 'raw-response': ';; ANSWER SECTION:\n' }));
    await page.waitForFunction(() => document.querySelectorAll('#collab-table tbody tr').length === 6, null, { timeout: 12000 });
    if (mock.polls <= pollsBefore) throw new Error('auto-poll did not hit the mock server');
    const afterAuto = (await page.locator('#collab-count').innerText()).replace(/\s+/g, ' ');
    step('autoPoll', { rows: 6, polls: mock.polls, intervalSec: 1, count: afterAuto.slice(0, 60) });

    // ---- reload: config + connected session + payloads (session) + interactions (project) persist ----
    await page.waitForTimeout(600);
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 10000 });
    await nav(page, 'collaborator');
    await page.waitForSelector('#collab-wrap', { timeout: 10000 });
    await settingsTab(page);
    await page.waitForFunction(() => (document.querySelector('#is-status')?.textContent || '').includes('Connected'), null, { timeout: 10000 });
    if ((await page.locator('#is-domain').inputValue()) !== 'custom') throw new Error('custom domain choice not restored after reload');
    if ((await page.locator('#is-server').inputValue()) !== serverURL) throw new Error('custom server URL not restored: ' + await page.locator('#is-server').inputValue());
    if ((await page.locator('#is-token').inputValue()) !== TOKEN) throw new Error('token not restored after reload');
    if ((await page.locator('#is-poll').inputValue()) !== '1') throw new Error('poll interval not restored: ' + await page.locator('#is-poll').inputValue());
    if ((await page.locator('.is-payload').count()) !== 2) throw new Error('payloads did not survive reload');
    await payloadTab(page);
    await page.waitForFunction(() => document.querySelectorAll('#collab-table tbody tr').length === 6, null, { timeout: 10000 });
    await page.locator('.collab-chip[data-proto="dns"]').click();
    await page.waitForFunction(() => document.querySelectorAll('#collab-table tbody tr').length === 2, null, { timeout: 5000 });
    await page.locator('.collab-chip[data-proto="all"]').click();
    step('reloadPersistence', { running: true, customURL: serverURL, poll: 1, payloads: 2, interactions: 6, dnsFiltered: 2 });

    // ---- disconnect: deregisters, clears payloads, keeps interactions & config ----
    await settingsTab(page);
    await page.locator('#is-disconnect').click();
    await page.waitForFunction(() => (document.querySelector('#is-status')?.textContent || '').trim() === 'Not connected', null, { timeout: 8000 });
    if (await page.locator('#is-connect').innerText() !== 'Connect') throw new Error('connect button should say Connect after disconnect');
    if (!(await page.locator('#is-mint').isDisabled())) throw new Error('mint should be disabled after disconnect');
    if ((await page.locator('.is-payload').count()) !== 0) throw new Error('payloads should clear on disconnect');
    if (mock.deregs !== 1 || !mock.deregBody || mock.deregBody['correlation-id'] !== mock.corr) throw new Error('deregister call missing/wrong');
    await payloadTab(page);
    if ((await rows()) !== 6) throw new Error('interactions should remain after disconnect');
    step('disconnected', { deregistered: true, payloadsCleared: true, interactionsKept: 6 });

    // ---- preset domain is saved and restored ----
    await settingsTab(page);
    await page.locator('#is-domain').selectOption('oast.fun');
    await page.waitForTimeout(700);
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 10000 });
    await nav(page, 'collaborator');
    await page.waitForSelector('#collab-wrap', { timeout: 10000 });
    await settingsTab(page);
    await page.waitForSelector('#is-domain', { timeout: 8000 });
    await page.waitForFunction(() => (document.querySelector('#is-status')?.textContent || '').trim() === 'Not connected', null, { timeout: 8000 });
    if ((await page.locator('#is-domain').inputValue()) !== 'oast.fun') throw new Error('preset domain not persisted: ' + await page.locator('#is-domain').inputValue());
    if (await page.locator('#is-custom-wrap').isVisible()) throw new Error('custom input should be hidden for the saved preset');
    if ((await page.locator('#is-poll').inputValue()) !== '1') throw new Error('poll interval lost after preset reload');
    step('presetDomainPersisted', { domain: 'oast.fun', poll: 1 });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('COLLABORATOR INTERACTSH SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r45-collaborator-interactsh-failure.png') }); } catch (_) {}
  } finally { await browser.close(); server.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'collaborator-interactsh-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
