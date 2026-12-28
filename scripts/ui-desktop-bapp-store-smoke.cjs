// R79 P62 — BApp Store ports smoke: the Store lists the ported Burp extensions (real .js Extender-API
// extensions embedded from dkproxy/bapp/*.js), installing one copies it into the project library, and
// its scanCheck hook reports the upstream issue on a live response:
//   Retire.js        → identifies jquery 1.12.4 from the URL/body and reports its advisories
//   JS Link Finder   → extracts the links from a .js response
//   JS Miner         → endpoints / secrets / cloud URLs in the same file
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const ORIGIN_PORT = 19861;
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
const tidy = (t) => String(t || '').replace(/\s+/g, ' ').trim();
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(250); }
async function extTab(page, tab) { await page.locator(`#ext-tabs .subtab[data-exttab="${tab}"]`).click(); await page.waitForTimeout(350); }
function sendViaProxy(proxy, url) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = http.request({ host: proxy.host, port: proxy.port, method: 'GET', path: u.href, headers: { Host: u.host, Accept: '*/*', Connection: 'close' } }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject); req.setTimeout(12000, () => req.destroy(new Error('timeout'))); req.end();
  });
}
const JQUERY_JS = "/*! jQuery v1.12.4 | (c) jQuery Foundation | jquery.org/license */\n" +
  "!function(e,t){e.fn.jquery='1.12.4';}(window,document);";
// a non-jquery bundle: the Link Finder / JS Miner fixture (upstream excludes jquery URLs)
const APP_JS = "/* app bundle */\n" +
  "!function(e,t){var shopLine='https://shop-assets.s3.amazonaws.com/v2/app.js';var apiToken='wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY';" +
  "e.get('/api/v1/orders');e.post('/api/v1/login');var cfg='config.json';var abs='https://cdn1.example.test/lib.js';}(window,document);";
(async () => {
  const origin = http.createServer((req, res) => {
    res.setHeader('Server', 'Apache/2.4.49 (Unix)');
    if (req.url.startsWith('/static/js/jquery-1.12.4.min.js')) {
      res.writeHead(200, { 'Content-Type': 'application/javascript' });
      res.end(JQUERY_JS);
      return;
    }
    if (req.url.startsWith('/static/js/app-1.0.js')) {
      res.writeHead(200, { 'Content-Type': 'application/javascript' });
      res.end(APP_JS);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ok');
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'bapp-store-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(700);
    const proxyText = tidy(await page.locator('#proxy-addr-text').innerText());
    const [ph, pp] = proxyText.split(':');
    const proxy = { host: ph || '127.0.0.1', port: Number(pp || 8080) };

    // ---- 1) the Store lists every ported BApp extension with its upstream author + source ----
    await nav(page, 'extensions');
    await page.waitForSelector('#ext-tabs .subtab', { timeout: 10000 });
    await extTab(page, 'store');
    await page.waitForSelector('#ext-store-grid .ext-store-card', { timeout: 8000 });
    const cards = await page.evaluate(() => Array.from(document.querySelectorAll('.ext-store-card')).map((el) => ({
      id: el.dataset.storeId,
      name: el.querySelector('.ext-store-top b')?.textContent.trim(),
      meta: el.querySelector('.ext-store-meta')?.textContent.trim(),
      desc: el.querySelector('.ext-store-desc')?.textContent.trim().slice(0, 80),
    })));
    const bapp = cards.filter((c) => /^bapp-/.test(c.id));
    if (bapp.length < 11) throw new Error('expected at least 11 BApp ports in the Store, got ' + bapp.length + ' (' + bapp.map((c) => c.id).join(',') + ')');
    const wanted = ['bapp-js-miner', 'bapp-retire-js', 'bapp-sensitive-discoverer', 'bapp-json-web-tokens', 'bapp-jwt-editor', 'bapp-js-link-finder', 'bapp-hackvertor', 'bapp-csrf-scanner'];
    for (const id of wanted) {
      if (!cards.some((c) => c.id === id)) throw new Error('Store is missing ' + id);
    }
    const miner = cards.find((c) => c.id === 'bapp-js-miner');
    if (!/Mina M\. Edwar/.test(miner.meta || '')) throw new Error('JS Miner store card lost its upstream author: ' + miner.meta);
    if (!/payloads|payload|javascript/i.test(miner.desc || '')) throw new Error('JS Miner description wrong: ' + miner.desc);
    step('storeListsPorts', { bappCards: bapp.length, total: cards.length, sample: bapp.slice(0, 4).map((c) => c.id + ' · ' + c.meta) });

    // ---- 2) preview shows the ported .js body (the file is shipped, not a stub) ----
    await page.locator('.ext-store-card[data-store-id="bapp-retire-js"] .ext-store-preview').click();
    await page.waitForFunction(() => !document.querySelector('#ext-store-body-bapp-retire-js')?.hidden, null, { timeout: 4000 });
    const preview = await page.locator('#ext-store-body-bapp-retire-js').innerText();
    if (!/retirejs|Retire\.js/.test(preview)) throw new Error('retire-js preview body is not the ported script');
    if (!/@source: https:\/\/github\.com\/PortSwigger\/retire-js/.test(preview)) throw new Error('retire-js header lost its upstream source');
    step('storePreview', { bytes: preview.length, head: tidy(preview.slice(0, 90)) });

    // ---- 3) install three ports ----
    for (const id of ['bapp-retire-js', 'bapp-js-link-finder', 'bapp-js-miner']) {
      await page.locator(`.ext-store-card[data-store-id="${id}"] .ext-store-install`).click();
      await page.waitForFunction((sid) => /Installed/.test(document.querySelector(`.ext-store-card[data-store-id="${sid}"]`)?.innerText || ''), id, { timeout: 8000 });
    }
    const installed = await page.evaluate(() => Array.from(document.querySelectorAll('.ext-store-card')).filter((el) => /^bapp-/.test(el.dataset.storeId) && /Installed/.test(el.innerText)).length);
    if (installed !== 3) throw new Error('expected 3 installed ports, got ' + installed);
    step('installed', { installed });

    // ---- 4) the ports load and register their hooks ----
    await extTab(page, 'apis');
    await page.waitForSelector('#ext-loaded .ext-loaded-item', { timeout: 8000 });
    const loaded = await page.evaluate(() => Array.from(document.querySelectorAll('#ext-loaded .ext-loaded-item')).map((el) => ({
      name: el.querySelector('.ext-loaded-top b')?.textContent.trim(),
      badges: Array.from(el.querySelectorAll('.ext-loaded-top .badge')).map((b) => b.textContent.trim()),
      errors: el.innerText.match(/[1-9]\d* error/)?.[0] || null,
    })));
    if (loaded.length !== 3) throw new Error('expected 3 loaded extensions, got ' + loaded.length + ' (' + JSON.stringify(loaded) + ')');
    for (const l of loaded) {
      if (!l.badges.includes('scanCheck')) throw new Error(l.name + ' should register scanCheck: ' + JSON.stringify(l.badges));
      if (l.errors) throw new Error(l.name + ' reported errors: ' + l.errors);
    }
    step('portsLoaded', { extensions: loaded.map((l) => l.name + ' [' + l.badges.join(',') + ']') });

    // ---- 5) proxy the jQuery file through the app ----
    const js = await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/static/js/jquery-1.12.4.min.js`);
    if (js.status !== 200 || !/jQuery v1\.12\.4/.test(js.body)) throw new Error('fixture response wrong: ' + JSON.stringify(js).slice(0, 200));
    const js2 = await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/static/js/app-1.0.js`);
    if (js2.status !== 200 || !/api\/v1\/orders/.test(js2.body)) throw new Error('app.js fixture wrong: ' + JSON.stringify(js2).slice(0, 200));
    await page.waitForTimeout(800);

    // ---- 6) passive scan → the ports' issues land in Target → Issues ----
    await page.keyboard.press('Control+Shift+K');
    await page.waitForSelector('#qs-overlay', { timeout: 6000 });
    await page.waitForSelector('#qs-input', { timeout: 6000 });
    await page.locator('#qs-input').fill('Run passive scan');
    await page.waitForTimeout(450);
    await page.waitForFunction(() => Array.from(document.querySelectorAll('#qs-results .qs-item')).some((el) => /Run passive scan/i.test(el.textContent || '')), null, { timeout: 8000 });
    await page.locator('#qs-results .qs-item', { hasText: 'Run passive scan' }).first().click();
    await page.waitForFunction(() => /Passive scan:/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 30000 });
    const scan = tidy(await page.locator('#toast').innerText());
    await nav(page, 'target');
    await page.locator('.subtab[data-tsub="issues"]').click();
    await page.waitForFunction(() => Array.from(document.querySelectorAll('#sc-issue-wrap tbody tr')).some((tr) => /Retire\.js: jquery/.test(tr.innerText)), null, { timeout: 12000 });
    const issueRows = await page.evaluate(() => Array.from(document.querySelectorAll('#sc-issue-wrap tbody tr')).map((tr) => tr.innerText.replace(/\s+/g, ' ').trim()));
    const pick = (re) => issueRows.filter((t) => re.test(t));
    const retire = pick(/Retire\.js: jquery 1\.12\.4/);
    const links = pick(/Linkfinder Analysed JS files/);
    const minerRows = pick(/\[JS Miner\]/);
    if (!retire.length) throw new Error('Retire.js issue missing: ' + JSON.stringify(issueRows.slice(0, 10)));
    if (!links.length) throw new Error('Link Finder issue missing: ' + JSON.stringify(issueRows.slice(0, 10)));
    if (minerRows.length < 3) throw new Error('JS Miner issues missing (expected endpoints/secrets/cloud): ' + JSON.stringify(minerRows));
    step('scanIssues', { scan, retire: retire[0].slice(0, 110), linkfinder: links[0].slice(0, 110), jsMiner: minerRows.slice(0, 3).map((t) => t.slice(0, 80)) });

    // evidence of one issue carries the ported data
    await page.locator('#sc-issue-wrap tbody tr', { hasText: 'Retire.js: jquery 1.12.4' }).first().click();
    await page.waitForTimeout(400);
    const detail = tidy(await page.locator('#sc-issue-detail, #issue-detail, .issue-detail').first().innerText().catch(() => ''));
    results.steps.issueDetail = detail.slice(0, 160);
    console.log('issue detail:', detail.slice(0, 160));

    await page.screenshot({ path: path.join(SHOT_DIR, 'r79p62-bapp-store-issues.png') });
    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('BAPP STORE SMOKE FAILED:', results.failure);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r79p62-bapp-store-failure.png') }); } catch (_) {}
  } finally { await browser.close(); origin.close(); }
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
