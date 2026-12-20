// Send-to extras smoke (clone R13): Repeater and Scanner-issue parity for the cross-tool
// send-to actions added in R11.
// - Repeater toolbar: Send to Comparer (request/response → persisted shelf item) and Send to
//   Intruder (new attack tab holding the edited Repeater request).
// - Scanner issue detail: Send to Repeater / Send to Intruder / Send to Comparer for the
//   issue's linked flow.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const net = require('net');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(300); }
function freePort() { return new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); }); }
function sendViaProxy(proxy, target, method, headers, body) {
  return new Promise((resolve, reject) => {
    const u = new URL(target);
    const req = http.request({ host: proxy.host, port: proxy.port, method: method || 'GET', path: target, headers: Object.assign({ Host: u.host, Connection: 'close' }, headers || {}), timeout: 12000 }, (res) => {
      let b = ''; res.on('data', (d) => b += d); res.on('end', () => resolve({ status: res.statusCode, body: b }));
    });
    req.on('error', reject); req.setTimeout(12000, () => req.destroy(new Error('timeout')));
    if (body) req.write(body); req.end();
  });
}
async function openIssueWithFlow(page) {
  await nav(page, 'scanner');
  if (await page.locator('#sc-issue-detail #sc-issue-repeater').count() === 0) {
    if (await page.locator('#view .subtab[data-scsub="issues"]').count()) await page.locator('#view .subtab[data-scsub="issues"]').click();
    await page.waitForSelector('#issue-table tbody tr', { timeout: 12000 });
    const n = await page.locator('#issue-table tbody tr').count();
    for (let i = 0; i < n; i++) {
      await page.locator('#issue-table tbody tr').nth(i).click();
      await page.waitForTimeout(250);
      if (await page.locator('#sc-issue-detail #sc-issue-repeater').count()) return i;
    }
    throw new Error('no issue with a linked flow found among ' + n + ' issues');
  }
  return 0;
}
(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const originPort = await freePort();
  const origin = http.createServer((req, res) => {
    let b = ''; req.on('data', (d) => b += d);
    req.on('end', () => {
      if (req.url.startsWith('/rp-send')) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ rp: 'ok', path: req.url, body: b })); }
      else if (req.url.startsWith('/issue-flow')) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end('<html><body>issue flow page</body></html>'); }
      else { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('ok'); }
    });
  });
  await new Promise((r) => origin.listen(originPort, '127.0.0.1', r));
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'send-to-extra-' + Date.now();
  const itemCount = () => page.locator('#cmp-items .cmp-item').count();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(650);
    const proxyText = (await page.locator('#proxy-addr-text').innerText()).trim();
    const [ph, pp] = proxyText.split(':');
    const proxy = { host: ph || '127.0.0.1', port: Number(pp || 8080) };
    // A proxy flow so the passive scan has something to report on.
    await sendViaProxy(proxy, `http://127.0.0.1:${originPort}/issue-flow?src=proxy`, 'GET', { Accept: 'text/html' });
    await page.waitForTimeout(700);

    // ---- Repeater toolbar: Send to Comparer / Send to Intruder ----
    await nav(page, 'repeater');
    await page.waitForSelector('#rp-host', { timeout: 12000 });
    await page.locator('#rp-host').fill('127.0.0.1');
    await page.locator('#rp-port').fill(String(originPort));
    await page.waitForSelector('#rp-grid textarea.msg-textarea', { timeout: 8000 });
    const rpRaw = 'POST /rp-send-test?y=2 HTTP/1.1\nHost: 127.0.0.1\nContent-Type: text/plain\n\nrp-body-marker';
    await page.locator('#rp-grid textarea.msg-textarea').first().fill(rpRaw);
    await page.waitForTimeout(200);
    if (await page.locator('#rp-send-intruder').count() !== 1 || await page.locator('#rp-send-comparer').count() !== 1) throw new Error('Repeater toolbar missing send-to buttons');
    await page.locator('#rp-send').click();
    await page.waitForFunction(() => {
      const tas = [...document.querySelectorAll('#rp-grid textarea.msg-textarea')];
      return tas.length >= 2 && /rp-body-marker/.test(tas[1].value) && /"rp": "ok"/.test(tas[1].value);
    }, null, { timeout: 15000 });
    step('repeaterSend', { request: rpRaw.replace(/\n/g, ' | ').slice(0, 80), responseHasRpOk: true });

    await page.locator('#rp-send-comparer').click();
    await page.waitForSelector('#cmp-shelf', { timeout: 10000 });
    await page.waitForFunction(() => document.querySelectorAll('#cmp-items .cmp-item').length === 1, null, { timeout: 8000 });
    let itemsText = (await page.locator('#cmp-items .cmp-item').allInnerTexts()).map((s) => s.replace(/\s+/g, ' '));
    if (!/POST \/rp-send-test\?y=2 · whole response/.test(itemsText[0])) throw new Error('Repeater → Comparer item name wrong: ' + JSON.stringify(itemsText));
    await page.locator('#cmp-items .cmp-item .cmp-item-use-a').first().click();
    await page.waitForFunction(() => /rp-body-marker/.test(document.querySelector('#cmp-left')?.value || '') && /"rp"\s*:\s*"ok"/.test(document.querySelector('#cmp-left')?.value || ''), null, { timeout: 5000 });
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(SHOT_DIR, '91-repeater-send-to-comparer.png') });
    step('repeaterToComparer', { item: itemsText[0].slice(0, 80), aHasBody: true });

    await nav(page, 'repeater');
    await page.waitForSelector('#rp-send-intruder', { timeout: 10000 });
    await page.locator('#rp-send-intruder').click();
    await page.waitForSelector('#it-tabs', { timeout: 10000 });
    await page.waitForFunction(() => document.querySelectorAll('#it-tabs .it-tab').length === 2, null, { timeout: 6000 });
    const tab2 = (await page.locator('#it-tabs .it-tab.active .it-tab-title').innerText()).trim();
    if (tab2 !== 'Attack 2') throw new Error('Repeater → Intruder should open Attack 2, got ' + tab2);
    if (await page.locator('#it-host').inputValue() !== '127.0.0.1' || Number(await page.locator('#it-port').inputValue()) !== originPort) throw new Error('Repeater → Intruder target wrong');
    const itRaw = await page.locator('#it-grid textarea.msg-textarea').first().inputValue();
    if (!itRaw.includes('POST /rp-send-test?y=2') || !itRaw.includes('rp-body-marker')) throw new Error('Repeater → Intruder request wrong: ' + itRaw.slice(0, 200));
    if (itRaw.includes('§')) throw new Error('Repeater → Intruder request must not have position markers');
    step('repeaterToIntruder', { tab: tab2, target: 'http://127.0.0.1:' + originPort, raw: itRaw.replace(/\r?\n/g, ' | ').slice(0, 100) });

    // ---- Scanner issue detail: send the linked flow to Repeater / Intruder / Comparer ----
    await nav(page, 'scanner');
    await page.locator('#view .subtab[data-scsub="scan"]').click();
    await page.waitForSelector('#sc-passive', { timeout: 10000 });
    await page.waitForFunction(() => /Captured flows: [1-9]/.test(document.querySelector('#sc-passive-hint')?.textContent || ''), null, { timeout: 8000 });
    await page.locator('#sc-passive').click();
    await page.waitForFunction(() => /passive scan finished/i.test(document.querySelector('#sc-outcome')?.textContent || ''), null, { timeout: 15000 });
    await page.locator('#sc-view-issues').click();
    await page.waitForSelector('#issue-table tbody tr', { timeout: 12000 });
    let issueIdx = 0;
    {
      const n = await page.locator('#issue-table tbody tr').count();
      let found = -1;
      for (let i = 0; i < n; i++) {
        await page.locator('#issue-table tbody tr').nth(i).click();
        await page.waitForTimeout(250);
        if (await page.locator('#sc-issue-detail #sc-issue-repeater').count()) { found = i; break; }
      }
      if (found < 0) throw new Error('no passive issue has a linked flow among ' + n + ' issues');
      issueIdx = found;
    }
    for (const id of ['#sc-issue-repeater', '#sc-issue-intruder', '#sc-issue-comparer']) {
      if (await page.locator(id).count() !== 1) throw new Error('issue detail missing ' + id);
    }
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(SHOT_DIR, '92-scanner-issue-send-to.png') });
    step('issueButtons', { issueIdx, repeater: true, intruder: true, comparer: true });

    await page.locator('#sc-issue-comparer').click();
    await page.waitForSelector('#cmp-shelf', { timeout: 8000 });
    await page.waitForFunction(() => document.querySelectorAll('#cmp-items .cmp-item').length === 2, null, { timeout: 8000 });
    itemsText = (await page.locator('#cmp-items .cmp-item').allInnerTexts()).map((s) => s.replace(/\s+/g, ' '));
    if (!/#\d+ GET \/issue-flow\?src=proxy · whole response/.test(itemsText[1])) throw new Error('issue → Comparer item wrong: ' + JSON.stringify(itemsText));
    step('issueToComparer', { items: 2, item: itemsText[1].slice(0, 80) });

    // Issue → Repeater opens a new Repeater tab from the linked flow.
    await openIssueWithFlow(page);
    await page.locator('#sc-issue-repeater').click();
    await page.waitForSelector('#rp-grid', { timeout: 10000 });
    await page.waitForFunction(() => document.querySelectorAll('.rtab').length === 2, null, { timeout: 6000 });
    const rpReq = await page.locator('#rp-grid textarea.msg-textarea').first().inputValue();
    if (!rpReq.includes('GET /issue-flow?src=proxy')) throw new Error('issue → Repeater request wrong: ' + rpReq.slice(0, 160));
    step('issueToRepeater', { tabs: 2, request: rpReq.replace(/\r?\n/g, ' | ').slice(0, 80) });

    // Issue → Intruder opens another attack tab from the linked flow.
    await openIssueWithFlow(page);
    await page.locator('#sc-issue-intruder').click();
    await page.waitForSelector('#it-tabs', { timeout: 10000 });
    await page.waitForFunction(() => document.querySelectorAll('#it-tabs .it-tab').length === 3, null, { timeout: 6000 });
    const tab3 = (await page.locator('#it-tabs .it-tab.active .it-tab-title').innerText()).trim();
    if (tab3 !== 'Attack 3') throw new Error('issue → Intruder should open Attack 3, got ' + tab3);
    const it3 = await page.locator('#it-grid textarea.msg-textarea').first().inputValue();
    if (!it3.includes('GET /issue-flow?src=proxy')) throw new Error('issue → Intruder request wrong: ' + it3.slice(0, 160));
    step('issueToIntruder', { tab: tab3, request: it3.replace(/\r?\n/g, ' | ').slice(0, 80) });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('SEND-TO EXTRAS SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '93-send-to-extra-failure.png') }); } catch (_) {}
  } finally { await browser.close(); try { origin.close(); } catch (_) {} }
  fs.writeFileSync(path.join(SHOT_DIR, 'send-to-extra-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
