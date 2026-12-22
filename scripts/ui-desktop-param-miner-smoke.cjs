// R79 P24/P24b — Param Miner smoke (embedded port of burpsuite/param-miner).
//
// Covers: the flow-row context menu block (Guess headers / query params / cookies / body params /
// everything!), the Repeater request-editor path (Extensions → Param Miner → Guess …), the result
// card, the issues in Target → Issues, the Logger rows every probe produces (Tool column
// "Param Miner", Comment "Param Miner probe — …" / "Param Miner HIT — …", tool filter), and a
// second run adding no duplicate issue.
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
async function waitCard(page) {
  await page.waitForSelector('#pm-result', { timeout: 40000 });
  await page.waitForFunction(() => document.querySelectorAll('#pm-hits tbody tr').length >= 1 || document.querySelector('#pm-hits-empty'), null, { timeout: 20000 });
  return page.evaluate(() => ({
    tested: Number(document.querySelector('#pm-tested')?.textContent || 0),
    hits: Number(document.querySelector('#pm-hit-count')?.textContent || 0),
    issues: Number(document.querySelector('#pm-issue-count')?.textContent || 0),
    kinds: (document.querySelector('#pm-result .app-dialog-msg')?.textContent || '').match(/\(([^)]*params[^)]*)\)/)?.[1] || '',
    rows: Array.from(document.querySelectorAll('#pm-hits tbody tr')).map((tr) => ({
      kind: tr.dataset.kind, name: tr.dataset.name, state: tr.children[2].textContent.trim(), confirmed: tr.classList.contains('confirmed'),
      evidence: tr.children[3].textContent.trim(),
    })),
  }));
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
  // second origin for the cache-key actions: caches by path+query and echoes the Host it saw
  const cache = new Map();
  const cacheOrigin = http.createServer((req, res) => {
    const key = req.url;
    if (cache.has(key)) { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end(cache.get(key)); return; }
    const body = 'page served for host ' + (req.headers.host || '');
    cache.set(key, body);
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end(body);
  });
  await new Promise((r) => cacheOrigin.listen(ORIGIN_PORT + 1, '127.0.0.1', r));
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

    // ---- 1) flow-row context menu carries the five Param Miner entries ----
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
    // R79 P35: the Attack config entry leads the block (Burp: Extensions → Param Miner → Attack config).
    if (JSON.stringify(menu.items.map((i) => i.act)) !== JSON.stringify(['pm-config', 'pm-headers', 'pm-params', 'pm-cookies', 'pm-body', 'pm-all'])) throw new Error('Param Miner menu items wrong: ' + JSON.stringify(menu.items));
    if (JSON.stringify(menu.items.map((i) => i.text)) !== JSON.stringify(['Attack config…', 'Guess headers', 'Guess query params', 'Guess cookies', 'Guess body params', 'Guess everything!'])) throw new Error('Param Miner menu labels wrong: ' + JSON.stringify(menu.items));
    const actionItems = await page.evaluate(() => Array.from(document.querySelectorAll('#ctx-menu button[data-act^="pmx-"]')).map((b) => b.dataset.act));
    if (actionItems.length !== 11) throw new Error('flow menu should carry the 11 Param Miner actions: ' + JSON.stringify(actionItems));
    step('flowMenu', { heading: menu.heading, guessItems: menu.items.map((i) => i.text), actionItems });

    // ---- 2) Guess everything! → result card: exactly the three hidden names, all confirmed, 3 new issues ----
    await page.locator('#ctx-menu button[data-act="pm-all"]').click();
    const card = await waitCard(page);
    if (card.tested < 300) throw new Error('expected all four candidate wordlists to be probed, tested=' + card.tested);
    if (!/params, bodyparams, cookies, headers/.test(card.kinds)) throw new Error('everything should report the four kinds: ' + card.kinds);
    if (card.hits !== 3 || card.issues !== 3) throw new Error('expected 3 hits / 3 new issues: ' + JSON.stringify(card));
    const found = card.rows.map((r) => r.kind + ':' + r.name).sort();
    if (JSON.stringify(found) !== JSON.stringify(['cookie:admin', 'header:X-Forwarded-Host', 'param:debug'])) throw new Error('Param Miner found the wrong names: ' + JSON.stringify(found));
    if (!card.rows.every((r) => r.confirmed && r.state === 'confirmed')) throw new Error('every hit must be confirmed by the re-test: ' + JSON.stringify(card.rows));
    if (!card.rows.every((r) => /baseline \d+ \d+ B → probe \d+ \d+ B/.test(r.evidence))) throw new Error('evidence text wrong: ' + JSON.stringify(card.rows.map((r) => r.evidence)));
    step('guessEverything', { tested: card.tested, hits: card.hits, issues: card.issues, kinds: card.kinds, rows: card.rows.map((r) => r.kind + ':' + r.name + ' ' + r.state) });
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
    step('issuesInTarget', { count: issues.length, titles: issues.map((t) => t.slice(0, 60)) });

    // ---- 4) every probe is logged: Logger shows the run as Tool "Param Miner" ----
    await nav(page, 'logger');
    await page.waitForSelector('#lg-table-wrap table tbody tr', { timeout: 12000 });
    const logger = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('#lg-table-wrap table tbody tr'));
      const badge = rows.map((tr) => tr.querySelector('.badge')?.textContent.trim() || '');
      return { rows: rows.length, paramMiner: badge.filter((b) => b === 'Param Miner').length, badges: Array.from(new Set(badge)) };
    });
    if (logger.paramMiner < card.tested) throw new Error(`Logger should list every probe (tested ${card.tested}), saw ${logger.paramMiner} Param Miner rows of ${logger.rows}`);
    if (!logger.badges.includes('Param Miner')) throw new Error('Logger Tool column does not label the extension traffic: ' + JSON.stringify(logger.badges));
    // the tool filter offers Param Miner and filters to it
    const toolOptions = await page.evaluate(() => Array.from(document.querySelectorAll('#lg-tool option')).map((o) => ({ v: o.value, t: o.textContent.trim() })));
    if (!toolOptions.some((o) => o.v === 'param-miner' && o.t === 'Param Miner')) throw new Error('Logger tool filter is missing Param Miner: ' + JSON.stringify(toolOptions));
    await page.selectOption('#lg-tool', 'param-miner');
    await page.waitForTimeout(500);
    const filtered = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('#lg-table-wrap table tbody tr'));
      return { rows: rows.length, foreign: rows.filter((tr) => (tr.querySelector('.badge')?.textContent.trim() || '') !== 'Param Miner').length };
    });
    if (filtered.rows < card.tested || filtered.foreign !== 0) throw new Error('the Param Miner filter is wrong: ' + JSON.stringify(filtered));
    // the Comment column carries the probe note; the hit probes are marked HIT
    await page.waitForSelector('#lg-detail', { timeout: 8000 });
    const commentTexts = await page.evaluate(() => Array.from(document.querySelectorAll('#lg-table-wrap table tbody tr')).slice(0, 40).map((tr) => tr.innerText.replace(/\s+/g, ' ').trim()));
    const noteHeading = await page.evaluate(() => { const d = document.querySelector('#lg-detail'); return d ? d.innerText.slice(0, 400) : ''; });
    if (!/Param Miner (probe|HIT)/.test(commentTexts.join(' ') + ' ' + noteHeading)) throw new Error('Logger rows carry no Param Miner note: ' + commentTexts.slice(0, 3).join(' | ').slice(0, 300));
    step('loggerRows', { total: logger.rows, paramMiner: logger.paramMiner, badges: logger.badges, filtered: filtered.rows, toolOptions: toolOptions.map((o) => o.v) });
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79p24-param-miner-logger.png') });
    await page.selectOption('#lg-tool', '');
    await page.waitForTimeout(300);

    // ---- 5) Repeater: right-click the request → Extensions → Param Miner → Guess everything! ----
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 10000 });
    await page.locator('#history-table tbody tr').last().click({ button: 'right' });
    await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 6000 });
    await page.locator('#ctx-menu button[data-act="repeater"]').click();
    await page.waitForTimeout(900);
    await nav(page, 'repeater');
    await page.waitForSelector('#rp-grid .msg-pane textarea.msg-textarea', { timeout: 10000 });
    await page.locator('#rp-grid .msg-pane').first().locator('textarea.msg-textarea').first().click({ button: 'right' });
    await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 6000 });
    if (!(await page.locator('#ctx-ext-open').count())) throw new Error('Extensions submenu row missing from the Repeater request menu');
    await page.locator('#ctx-ext-open').click();
    await page.waitForSelector('#ctx-menu-sub:not([hidden])', { timeout: 5000 });
    const sub = await page.evaluate(() => ({
      heading: Array.from(document.querySelectorAll('#ctx-menu-sub .ctx-heading')).map((h) => h.textContent.trim()),
      items: Array.from(document.querySelectorAll('#ctx-menu-sub button[data-sub-act]')).map((b) => ({ act: b.dataset.subAct, text: b.textContent.replace(/^✓/, '').trim() })),
    }));
    if (JSON.stringify(sub.heading) !== JSON.stringify(['Param Miner'])) throw new Error('Extensions submenu heading wrong: ' + JSON.stringify(sub.heading));
    const subLabels = sub.items.map((i) => i.text);
    const wantLabels = ['Attack config…', 'Guess headers', 'Guess query params', 'Guess cookies', 'Guess body params', 'Guess everything!',
      'Unkeyed param', 'fat GET', 'input transformation', 'normalised param', 'normalised path', 'rails param cloaking scan',
      'port-DoS', 'identify header smuggling mutations', 'Detect server-side injection', 'Detect scoped-SSRF', 'Exploit scoped-SSRF'];
    if (JSON.stringify(subLabels) !== JSON.stringify(wantLabels)) throw new Error('Repeater submenu items wrong: ' + JSON.stringify(subLabels));
    step('repeaterSubmenu', { heading: sub.heading, items: subLabels });
    await page.locator('#ctx-menu-sub button[data-sub-act="pm:everything"]').click();
    const rcard = await waitCard(page);
    if (rcard.hits !== 3) throw new Error('Repeater run should find the same 3 hidden names: ' + JSON.stringify(rcard));
    if (rcard.issues !== 0) throw new Error('Repeater run must not duplicate the issues: ' + JSON.stringify(rcard));
    if (!rcard.rows.every((r) => r.confirmed)) throw new Error('Repeater hits must be confirmed: ' + JSON.stringify(rcard.rows));
    step('repeaterRun', { tested: rcard.tested, hits: rcard.hits, issues: rcard.issues, rows: rcard.rows.map((r) => r.kind + ':' + r.name).sort() });
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79p24-param-miner-repeater.png') });
    await page.locator('#pm-ok').click();
    await page.waitForFunction(() => !document.querySelector('#pm-result'), null, { timeout: 4000 });
    // and those probes are in the Logger too
    await nav(page, 'logger');
    await page.waitForSelector('#lg-table-wrap table tbody tr', { timeout: 12000 });
    await page.selectOption('#lg-tool', 'param-miner');
    await page.waitForTimeout(600);
    const afterRepeater = await page.evaluate(() => document.querySelectorAll('#lg-table-wrap table tbody tr').length);
    // the Logger lists the newest 1,000 rows, so the total saturates there
    const expectAfter = Math.min(1000, logger.paramMiner + rcard.tested);
    if (afterRepeater < expectAfter) throw new Error(`Repeater probes are missing from the Logger: before=${logger.paramMiner} after=${afterRepeater} expected ${expectAfter}`);
    step('repeaterProbesLogged', { before: logger.paramMiner, after: afterRepeater, added: afterRepeater - logger.paramMiner });
    await page.selectOption('#lg-tool', '');

    // ---- 5b) a cache-key action from the Repeater submenu: port-DoS ----
    const seeded2 = await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT + 1}/pd?x=1`);
    if (seeded2.status !== 200) throw new Error('cache-origin seed failed: ' + JSON.stringify(seeded2));
    await page.waitForTimeout(600);
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 10000 });
    await page.locator('#history-table tbody tr').first().click({ button: 'right' });
    await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 6000 });
    await page.locator('#ctx-menu button[data-act="repeater"]').click();
    await page.waitForTimeout(900);
    await nav(page, 'repeater');
    await page.waitForSelector('#rp-grid .msg-pane textarea.msg-textarea', { timeout: 10000 });
    await page.locator('#rp-grid .msg-pane').first().locator('textarea.msg-textarea').first().click({ button: 'right' });
    await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 6000 });
    await page.locator('#ctx-ext-open').click();
    await page.waitForSelector('#ctx-menu-sub:not([hidden])', { timeout: 5000 });
    await page.locator('#ctx-menu-sub button[data-sub-act="pmx:port-dos"]').click();
    const acard = await page.evaluate(async () => {
      const t0 = Date.now();
      while (Date.now() - t0 < 30000) {
        if (document.querySelector('#pm-result')) break;
        await new Promise((r) => setTimeout(r, 200));
      }
      const root = document.querySelector('#pm-result');
      return root ? {
        head: (root.querySelector('.app-dialog-head')?.textContent || '').trim(),
        msg: (root.querySelector('.app-dialog-msg')?.textContent || '').replace(/\s+/g, ' ').trim(),
        tested: Number(root.querySelector('#pm-tested')?.textContent || 0),
        hits: Number(root.querySelector('#pm-hit-count')?.textContent || 0),
        issues: Number(root.querySelector('#pm-issue-count')?.textContent || 0),
        rows: Array.from(root.querySelectorAll('#pm-hits tbody tr')).map((tr) => ({ kind: tr.dataset.kind, name: tr.dataset.name, title: (tr.querySelector('.pm-hit-title')?.textContent || '').trim(), evidence: tr.children[3].textContent.trim() })),
      } : null;
    });
    if (!acard) throw new Error('port-DoS result card did not open');
    if (acard.hits !== 1 || !/port-DoS/.test(acard.head)) throw new Error('port-DoS action card wrong: ' + JSON.stringify(acard));
    if (!/:41810/.test(acard.rows[0].name) || !/unkeyed port/i.test(acard.rows[0].title)) throw new Error('port-DoS finding wrong: ' + JSON.stringify(acard.rows));
    if (!/cache key/.test(acard.rows[0].evidence)) throw new Error('port-DoS evidence wrong: ' + JSON.stringify(acard.rows[0]));
    if (acard.tested < 7) throw new Error('port-DoS should send the poison, 5 repeats and the victim: tested=' + acard.tested);
    step('portDosFromRepeater', { head: acard.head.slice(0, 60), tested: acard.tested, hits: acard.hits, issues: acard.issues, finding: acard.rows[0].kind + ' ' + acard.rows[0].name + ' → ' + acard.rows[0].title });
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79p24c-param-miner-port-dos.png') });
    await page.locator('#pm-ok').click();
    await page.waitForFunction(() => !document.querySelector('#pm-result'), null, { timeout: 4000 });
    // the action's failed/skipped reason is shown when nothing is found: run fat GET on the POST-less
    // flow menu entry (a GET flow) — it must report a card without crashing
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 10000 });
    await page.locator('#history-table tbody tr').last().click({ button: 'right' });
    await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 6000 });
    await page.locator('#ctx-menu button[data-act="pmx-normalised-path"]').click();
    const pcard = await page.evaluate(async () => {
      const t0 = Date.now();
      while (Date.now() - t0 < 20000) {
        if (document.querySelector('#pm-result')) break;
        await new Promise((r) => setTimeout(r, 200));
      }
      const root = document.querySelector('#pm-result');
      return root ? { head: (root.querySelector('.app-dialog-head')?.textContent || '').trim(), msg: (root.querySelector('.app-dialog-msg')?.textContent || '').replace(/\s+/g, ' ').trim(), hits: Number(root.querySelector('#pm-hit-count')?.textContent || 0) } : null;
    });
    if (!pcard || !/normalised path/.test(pcard.head)) throw new Error('normalised path action card wrong: ' + JSON.stringify(pcard));
    step('normalisedPathFromFlowMenu', { head: pcard.head.slice(0, 70), hits: pcard.hits, msg: pcard.msg.slice(0, 110) });
    await page.locator('#pm-ok').click();
    await page.waitForFunction(() => !document.querySelector('#pm-result'), null, { timeout: 4000 });

    // ---- 6) a params-only rerun on the first flow (/guess?keep=1) finds debug again but adds no
    // duplicate issue (pick the /guess row explicitly: the newest history row is the cache origin) ----
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 10000 });
    await page.locator('#history-table tbody tr', { hasText: '/guess' }).last().click({ button: 'right' });
    await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 6000 });
    await page.locator('#ctx-menu button[data-act="pm-params"]').click();
    await page.waitForSelector('#pm-result', { timeout: 40000 });
    await page.waitForFunction(() => document.querySelectorAll('#pm-hits tbody tr').length === 1, null, { timeout: 20000 });
    const second = await page.evaluate(() => ({
      hits: Number(document.querySelector('#pm-hit-count')?.textContent || 0),
      issues: Number(document.querySelector('#pm-issue-count')?.textContent || 0),
      name: document.querySelector('#pm-hits tbody tr')?.dataset.name,
    }));
    if (second.hits !== 1 || second.name !== 'debug' || second.issues !== 0) throw new Error('second (query-params-only) run wrong: ' + JSON.stringify(second));
    step('paramsOnlyRerun', second);
    await page.locator('#pm-ok').click();

    // ---- 7) R79 P35: the issue detail carries BOTH request/response pairs — Request 1/Response 1
    //         without the hidden parameter (baseline) and Request 2/Response 2 with it ----
    await nav(page, 'target');
    await page.locator('.subtab[data-tsub="issues"]').click();
    await page.waitForFunction(() => document.querySelectorAll('#sc-issue-wrap tbody tr').length >= 3, null, { timeout: 12000 });
    await page.locator('#sc-issue-wrap tbody tr', { hasText: 'debug' }).first().click();
    await page.waitForSelector('#sc-issue-msg-tabs .im-tab', { timeout: 12000 });
    const msgShape = await page.evaluate(() => ({
      tabs: Array.from(document.querySelectorAll('#sc-issue-msg-tabs .im-tab')).map((b) => b.textContent.trim()),
      caption: (document.querySelector('#sc-issue-msg-caption')?.textContent || '').trim(),
      body: document.querySelector('#sc-issue-msg-body')?.textContent || '',
    }));
    if (JSON.stringify(msgShape.tabs) !== JSON.stringify(['Request 1', 'Response 1', 'Request 2', 'Response 2'])) {
      throw new Error('issue detail request/response tabs wrong: ' + JSON.stringify(msgShape.tabs));
    }
    if (!/Without parameter/.test(msgShape.caption)) throw new Error('Request 1 caption should say "Without parameter": ' + msgShape.caption);
    if (!/^GET \//.test(msgShape.body) || /debug=/.test(msgShape.body)) throw new Error('Request 1 (baseline) must be the plain request without the hidden parameter: ' + msgShape.body.slice(0, 200));
    // Response 1 = the plain body, Request 2 = the same request with debug=<value>, Response 2 = the debug body
    const readTab = async (id) => {
      await page.locator(`#sc-issue-msg-tabs .im-tab[data-im="${id}"]`).click();
      await page.waitForFunction((want) => document.querySelector(`#sc-issue-msg-tabs .im-tab[data-im="${want}"]`)?.classList.contains('active'), id, { timeout: 5000 });
      return page.evaluate(() => ({
        caption: (document.querySelector('#sc-issue-msg-caption')?.textContent || '').trim(),
        body: document.querySelector('#sc-issue-msg-body')?.textContent || '',
      }));
    };
    const resp1 = await readTab('resp-0');
    if (!/^HTTP\/1\.1 200/.test(resp1.body) || !/\bbase\b/.test(resp1.body) || /debug mode enabled/.test(resp1.body)) {
      throw new Error('Response 1 should be the un-modified baseline response: ' + resp1.body.slice(0, 200));
    }
    const req2 = await readTab('req-1');
    if (!/debug=/.test(req2.body)) throw new Error('Request 2 must carry the hidden parameter: ' + req2.body.slice(0, 220));
    if (!/With parameter: debug=/.test(req2.caption)) throw new Error('Request 2 caption wrong: ' + req2.caption);
    const resp2 = await readTab('resp-1');
    if (!/debug mode enabled/.test(resp2.body)) throw new Error('Response 2 should be the changed response: ' + resp2.body.slice(0, 200));
    step('issueRequestResponsePairs', { tabs: msgShape.tabs, request1: msgShape.caption, request2: req2.caption.slice(0, 60), response2: resp2.body.split('\r\n').pop().slice(0, 40) });

    // ---- 8) R79 P35: the Attack config dialog (Burp: Extensions → Param Miner → Attack config) is
    //         reachable from the flow menu, shows Burp's fields and its settings really drive the
    //         engine: max param length = 2 makes the wordlist unable to probe `debug` ----
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 10000 });
    await page.locator('#history-table tbody tr', { hasText: '/guess' }).last().click({ button: 'right' });
    await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 6000 });
    if (!(await page.locator('#ctx-menu button[data-act="pm-config"]').count())) throw new Error('the flow row menu has no Param Miner Attack config entry');
    await page.locator('#ctx-menu button[data-act="pm-config"]').click();
    await page.waitForSelector('#pm-config-dialog .pm-cfg-dialog', { timeout: 8000 });
    const cfgShape = await page.evaluate(() => {
      const val = (id) => document.querySelector(`#pm-config-dialog .pm-cfg[data-pm="${id}"]`)?.value;
      return {
        title: (document.querySelector('#pm-config-dialog .app-dialog-head')?.textContent || '').replace(/[^\x20-\x7e]+/g, ' ').trim(),
        controls: document.querySelectorAll('#pm-config-dialog .pm-cfg').length,
        checks: document.querySelectorAll('#pm-config-dialog .pm-cfg[data-kind="check"]').length,
        confirmations: val('confirmations'),
        threadPool: val('threadPoolSize'),
        baseline: val('baselineSize'),
        maxParamLength: val('maxParamLength'),
        rotationInterval: val('rotationInterval'),
        rotationIncrement: val('rotationIncrement'),
        canary: val('canary'),
        buttons: Array.from(document.querySelectorAll('#pm-config-dialog .pm-cfg-foot button')).map((b) => b.textContent.trim()).filter(Boolean),
        note: (document.querySelector('#pm-cfg-note')?.textContent || '').slice(0, 48),
      };
    });
    if (!/Attack config/.test(cfgShape.title)) throw new Error('attack config dialog title wrong: ' + cfgShape.title);
    if (cfgShape.controls < 45) throw new Error('attack config dialog is missing fields: ' + JSON.stringify(cfgShape));
    if (cfgShape.confirmations !== '5' || cfgShape.threadPool !== '8' || cfgShape.baseline !== '4' || cfgShape.maxParamLength !== '32' ||
        cfgShape.rotationInterval !== '999' || cfgShape.rotationIncrement !== '4') {
      throw new Error('attack config defaults are not Burp\'s: ' + JSON.stringify(cfgShape));
    }
    if (!cfgShape.canary) throw new Error('attack config has no canary value');
    if (JSON.stringify(cfgShape.buttons) !== JSON.stringify(['Reset Visible Settings', 'Cancel', 'OK'])) throw new Error('attack config buttons wrong: ' + JSON.stringify(cfgShape.buttons));
    if (!/Not in this build/.test(cfgShape.note)) throw new Error('the dialog should name what it does not implement: ' + cfgShape.note);
    step('attackConfigDialog', { controls: cfgShape.controls, checks: cfgShape.checks, confirmations: cfgShape.confirmations, threadPool: cfgShape.threadPool, canary: cfgShape.canary, buttons: cfgShape.buttons });

    // save a config that must change behaviour: max param length 2 → `debug` can never be probed
    await page.locator('#pm-config-dialog .pm-cfg[data-pm="maxParamLength"]').fill('2');
    await page.locator('#pm-config-dialog .pm-cfg[data-pm="confirmations"]').fill('1');
    await page.locator('#pm-config-dialog .pm-cfg[data-pm="baselineSize"]').fill('1');
    await page.locator('#pm-config-dialog .pm-cfg[data-pm="quantitativeDiffKeys"]').fill('');
    await page.locator('#pm-cfg-ok').click();
    await page.waitForSelector('#pm-config-dialog', { state: 'detached', timeout: 8000 });
    await page.waitForFunction(() => /attack config saved/i.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 8000 });
    // the saved config comes back when the dialog is reopened
    await page.locator('#history-table tbody tr', { hasText: '/guess' }).last().click({ button: 'right' });
    await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 6000 });
    await page.locator('#ctx-menu button[data-act="pm-config"]').click();
    await page.waitForSelector('#pm-config-dialog .pm-cfg-dialog', { timeout: 8000 });
    const reopened = await page.evaluate(() => ({
      max: document.querySelector('#pm-config-dialog .pm-cfg[data-pm="maxParamLength"]')?.value,
      conf: document.querySelector('#pm-config-dialog .pm-cfg[data-pm="confirmations"]')?.value,
    }));
    if (reopened.max !== '2' || reopened.conf !== '1') throw new Error('the saved attack config did not come back: ' + JSON.stringify(reopened));
    await page.locator('#pm-cfg-cancel').click();
    await page.waitForSelector('#pm-config-dialog', { state: 'detached', timeout: 8000 });
    // run with max param length 2: no candidates long enough to be `debug`, so no hits
    await page.locator('#history-table tbody tr', { hasText: '/guess' }).last().click({ button: 'right' });
    await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 6000 });
    await page.locator('#ctx-menu button[data-act="pm-params"]').click();
    await page.waitForSelector('#pm-result', { timeout: 60000 });
    const capped = await page.evaluate(() => ({
      tested: Number(document.querySelector('#pm-tested')?.textContent || 0),
      hits: Number(document.querySelector('#pm-hit-count')?.textContent || 0),
    }));
    if (capped.hits !== 0) throw new Error('max param length 2 must not find `debug`: ' + JSON.stringify(capped));
    if (capped.tested === 0) throw new Error('max param length 2 should still probe the short candidates: ' + JSON.stringify(capped));
    await page.locator('#pm-ok').click();
    await page.waitForFunction(() => !document.querySelector('#pm-result'), null, { timeout: 4000 });
    step('attackConfigDrivesEngine', { maxParamLength: 2, tested: capped.tested, hits: capped.hits });

    // Reset Visible Settings + OK restores the Go defaults, and `debug` is found again
    await page.locator('#history-table tbody tr', { hasText: '/guess' }).last().click({ button: 'right' });
    await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 6000 });
    await page.locator('#ctx-menu button[data-act="pm-config"]').click();
    await page.waitForSelector('#pm-config-dialog .pm-cfg-dialog', { timeout: 8000 });
    await page.locator('#pm-cfg-reset').click();
    await page.waitForFunction(() => document.querySelector('#pm-config-dialog .pm-cfg[data-pm="maxParamLength"]')?.value === '32', null, { timeout: 8000 });
    await page.locator('#pm-cfg-ok').click();
    await page.waitForSelector('#pm-config-dialog', { state: 'detached', timeout: 8000 });
    await page.waitForTimeout(300);
    await page.locator('#history-table tbody tr', { hasText: '/guess' }).last().click({ button: 'right' });
    await page.waitForSelector('#ctx-menu:not([hidden])', { timeout: 6000 });
    await page.locator('#ctx-menu button[data-act="pm-params"]').click();
    await page.waitForSelector('#pm-result', { timeout: 60000 });
    await page.waitForFunction(() => document.querySelectorAll('#pm-hits tbody tr').length >= 1, null, { timeout: 30000 });
    const restored = await page.evaluate(() => ({ hits: Number(document.querySelector('#pm-hit-count')?.textContent || 0), name: document.querySelector('#pm-hits tbody tr')?.dataset.name }));
    if (restored.hits !== 1 || restored.name !== 'debug') throw new Error('resetting the attack config should restore the default probing: ' + JSON.stringify(restored));
    step('attackConfigResetRestoresDefaults', restored);
    await page.locator('#pm-ok').click();
    await page.waitForFunction(() => !document.querySelector('#pm-result'), null, { timeout: 4000 });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('PARAM MINER SMOKE FAILED:', results.failure);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r79p24-param-miner-failure.png') }); } catch (_) {}
  } finally { await browser.close(); origin.close(); cacheOrigin.close(); }
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
