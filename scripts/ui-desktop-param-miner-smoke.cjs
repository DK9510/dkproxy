// R79 P24 — Param Miner smoke (embedded port of burpsuite/param-miner): the flow-row context menu
// carries Guess params / cookies / headers / all; the fixture origin only reacts to three hidden
// names (query `debug`, cookie `admin`, header `X-Forwarded-Host`), so the run must find exactly
// those, confirm them, list them with evidence, write the issues to Target → Issues, and a second
// run must not duplicate them.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const ORIGIN_PORT = 19631;
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
const tidy = (t) => String(t || '').replace(/\s+/g, ' ').trim();
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(250); }
function sendViaProxy(proxy, url) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = http.request({ host: proxy.host, port: proxy.port, method: 'GET', path: u.href, headers: { Host: u.host, Accept: '*/*' } }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    req.setTimeout(12000, () => req.destroy(new Error('timeout')));
    req.end();
  });
}
(async () => {
  const hasCookie = (req, name) => String(req.headers.cookie || '').split(';').some((c) => c.split('=')[0].trim() === name);
  const origin = http.createServer((req, res) => {
    if (/(\?|&)debug=/.test(req.url)) { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('debug mode enabled: verbose trace output for development (much longer body)'); return; }
    if (req.headers['x-forwarded-host']) { res.writeHead(302, { 'Content-Type': 'text/plain', Location: '/moved' }); res.end('moved'); return; }
    if (hasCookie(req, 'admin')) { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('admin session recognised'); return; }
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('base');
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'param-miner-' + Date.now();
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
    const seeded = await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/guess?keep=1`);
    if (seeded.status !== 200 || seeded.body !== 'base') throw new Error('seed through the proxy failed: ' + JSON.stringify(seeded));
    await page.waitForTimeout(600);

    // ---- 1) flow-row context menu carries the Param Miner entries ----
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 10000 });
    await page.locator('#history-table tbody tr').first().click({ button: 'right' });
    await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 6000 });
    const menu = await page.evaluate(() => ({
      heading: Array.from(document.querySelectorAll('#ctx-menu .ctx-heading')).map((h) => h.textContent.trim()),
      items: Array.from(document.querySelectorAll('#ctx-menu button[data-act^="pm-"]')).map((b) => ({ act: b.dataset.act, text: b.textContent.trim() })),
    }));
    if (!menu.heading.includes('Param Miner')) throw new Error('Param Miner heading missing from the flow menu: ' + JSON.stringify(menu.heading));
    if (JSON.stringify(menu.items.map((i) => i.act)) !== JSON.stringify(['pm-params', 'pm-cookies', 'pm-headers', 'pm-all'])) throw new Error('Param Miner menu items wrong: ' + JSON.stringify(menu.items));
    if (JSON.stringify(menu.items.map((i) => i.text)) !== JSON.stringify(['Guess params', 'Guess cookies', 'Guess headers', 'Guess all'])) throw new Error('Param Miner menu labels wrong: ' + JSON.stringify(menu.items));
    step('flowMenu', menu);

    // ---- 2) Guess all → result card: exactly the three hidden names, all confirmed, 3 new issues ----
    await page.locator('#ctx-menu button[data-act="pm-all"]').click();
    await page.waitForSelector('#pm-result', { timeout: 30000 });
    await page.waitForFunction(() => document.querySelectorAll('#pm-hits tbody tr').length >= 1, null, { timeout: 15000 });
    const card = await page.evaluate(() => ({
      tested: Number(document.querySelector('#pm-tested')?.textContent || 0),
      hits: Number(document.querySelector('#pm-hit-count')?.textContent || 0),
      issues: Number(document.querySelector('#pm-issue-count')?.textContent || 0),
      msg: (document.querySelector('#pm-result .app-dialog-msg')?.textContent || '').replace(/\s+/g, ' ').trim(),
      rows: Array.from(document.querySelectorAll('#pm-hits tbody tr')).map((tr) => ({
        kind: tr.dataset.kind, name: tr.dataset.name, state: tr.children[2].textContent.trim(), confirmed: tr.classList.contains('confirmed'),
        evidence: tr.children[3].textContent.trim(),
      })),
    }));
    if (card.tested < 100) throw new Error('expected the candidate wordlists to be probed, tested=' + card.tested);
    if (card.hits !== 3 || card.issues !== 3) throw new Error('expected 3 hits / 3 new issues: ' + JSON.stringify(card));
    const found = card.rows.map((r) => r.kind + ':' + r.name).sort();
    if (JSON.stringify(found) !== JSON.stringify(['cookie:admin', 'header:X-Forwarded-Host', 'param:debug'])) throw new Error('Param Miner found the wrong names: ' + JSON.stringify(found));
    if (!card.rows.every((r) => r.confirmed && r.state === 'confirmed')) throw new Error('every hit must be confirmed by the re-test: ' + JSON.stringify(card.rows));
    if (!card.rows.every((r) => /baseline \d+ \d+ B → probe \d+ \d+ B/.test(r.evidence))) throw new Error('evidence text wrong: ' + JSON.stringify(card.rows.map((r) => r.evidence)));
    step('guessAll', { tested: card.tested, hits: card.hits, issues: card.issues, rows: card.rows.map((r) => r.kind + ':' + r.name + ' ' + r.state), msg: card.msg.slice(0, 120) });
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79p24-param-miner-result.png') });
    await page.locator('#pm-ok').click();
    await page.waitForFunction(() => !document.querySelector('#pm-result'), null, { timeout: 4000 });

    // ---- 3) the confirmed names are Target → Issues (checkId param-miner-*, parameter named) ----
    await nav(page, 'target');
    await page.locator('.subtab[data-tsub="issues"]').click();
    await page.waitForFunction(() => document.querySelectorAll('#sc-issue-wrap tbody tr').length >= 3, null, { timeout: 12000 });
    const issues = await page.evaluate(() => Array.from(document.querySelectorAll('#sc-issue-wrap tbody tr')).map((tr) => tr.innerText.replace(/\s+/g, ' ').trim()).filter((t) => /Param Miner/.test(t)));
    if (issues.length !== 3) throw new Error('expected 3 Param Miner issues in Target → Issues, got ' + issues.length + ': ' + JSON.stringify(issues));
    for (const want of ['debug', 'admin', 'X-Forwarded-Host']) {
      if (!issues.some((t) => t.includes(want))) throw new Error('issues are missing “' + want + '”: ' + JSON.stringify(issues));
    }
    step('issuesInTarget', { count: issues.length, titles: issues.map((t) => t.slice(0, 70)) });

    // ---- 4) a second run on params only finds debug again but adds no duplicate issue ----
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 10000 });
    await page.locator('#history-table tbody tr').first().click({ button: 'right' });
    await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 6000 });
    await page.locator('#ctx-menu button[data-act="pm-params"]').click();
    await page.waitForSelector('#pm-result', { timeout: 30000 });
    await page.waitForFunction(() => document.querySelectorAll('#pm-hits tbody tr').length === 1, null, { timeout: 15000 });
    const second = await page.evaluate(() => ({
      hits: Number(document.querySelector('#pm-hit-count')?.textContent || 0),
      issues: Number(document.querySelector('#pm-issue-count')?.textContent || 0),
      name: document.querySelector('#pm-hits tbody tr')?.dataset.name,
    }));
    if (second.hits !== 1 || second.name !== 'debug' || second.issues !== 0) throw new Error('second (params-only) run wrong: ' + JSON.stringify(second));
    step('paramsOnlyRerun', second);
    await page.locator('#pm-ok').click();

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('PARAM MINER SMOKE FAILED:', results.failure);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r79p24-param-miner-failure.png') }); } catch (_) {}
  } finally { await browser.close(); origin.close(); }
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
