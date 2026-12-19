// Custom scan checks smoke (clone R4): install the CORS-wildcard JSON check from Extensions →
// Store, inspect the JSON rule-format help, see an invalid JSON edit rejected without losing
// the body, then capture a CORS-wildcard response through the proxy and run Scanner → Passive
// scan; the custom finding must appear in Issues with its custom-* check id.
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
async function extTab(page, tab) { await page.locator(`#ext-tabs .subtab[data-exttab="${tab}"]`).click(); await page.waitForTimeout(300); }
function freePort() { return new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); }); }
function sendViaProxy(proxy, target) {
  return new Promise((resolve, reject) => {
    const u = new URL(target);
    const req = http.request({ host: proxy.host, port: proxy.port, method: 'GET', path: target, headers: { Host: u.host, Connection: 'close' }, timeout: 12000 }, (res) => {
      let b = ''; res.on('data', (d) => b += d); res.on('end', () => resolve({ status: res.statusCode, body: b }));
    });
    req.on('error', reject); req.setTimeout(12000, () => req.destroy(new Error('timeout'))); req.end();
  });
}
(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const originPort = await freePort();
  const origin = http.createServer((req, res) => {
    const u = new URL(req.url, `http://127.0.0.1:${originPort}`);
    if (u.pathname === '/cors') {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Cache-Control', 'no-store');
      res.end('{"ok":true,"data":[1,2,3]}');
      return;
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<html><body>hello</body></html>');
  });
  await new Promise((r) => origin.listen(originPort, '127.0.0.1', r));
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('dialog', (d) => d.accept());
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'custom-check-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(650);

    // Capture a CORS wildcard+credentials response through the proxy.
    const proxyText = (await page.locator('#proxy-addr-text').innerText()).trim();
    const [ph, pp] = proxyText.split(':');
    const proxy = { host: ph || '127.0.0.1', port: Number(pp || 8080) };
    const proxied = await sendViaProxy(proxy, `http://127.0.0.1:${originPort}/cors`);
    if (proxied.status !== 200) throw new Error('origin through proxy failed: ' + proxied.status);
    await page.waitForTimeout(700);

    // Install the CORS wildcard check from the Store.
    await nav(page, 'extensions');
    await page.waitForSelector('#ext-tabs .subtab', { timeout: 10000 });
    await extTab(page, 'store');
    await page.waitForSelector('.ext-store-card[data-store-id="check-cors-wildcard"]', { timeout: 8000 });
    await page.locator('.ext-store-card[data-store-id="check-cors-wildcard"] .ext-store-install').click();
    await page.waitForFunction(() => (document.querySelector('.ext-store-card[data-store-id="check-cors-wildcard"]')?.innerText || '').includes('Installed'), null, { timeout: 8000 });
    const storeCardText = (await page.locator('.ext-store-card[data-store-id="check-cors-wildcard"]').innerText()).replace(/\s+/g, ' ');
    if (!/json/i.test(storeCardText)) throw new Error('store check card should show json language: ' + storeCardText.slice(0, 120));
    step('installedFromStore', { template: 'check-cors-wildcard', language: 'json' });

    // R5: the custom rule joins Scanner → Passive rules and follows the same policy; the
    // policy checkbox and the Extensions enable switch stay in sync.
    await nav(page, 'scanner');
    await page.waitForSelector('#sc-catalog-table tbody tr', { timeout: 10000 });
    await page.waitForFunction(() => (document.querySelector('#sc-rule-summary')?.textContent || '').includes('15 of 15'), null, { timeout: 8000 });
    const customRow = page.locator('#sc-catalog-table tbody tr[data-check-id^="custom-"]');
    if (await customRow.count() !== 1) throw new Error('custom rule row missing from Passive rules');
    const customRowText = (await customRow.first().innerText()).replace(/\s+/g, ' ');
    if (!customRowText.includes('CORS wildcard allows credentials') || !/custom/i.test(customRowText)) throw new Error('custom rule row wrong: ' + customRowText.slice(0, 160));
    await customRow.first().locator('.sc-rule-enabled').uncheck();
    await page.waitForFunction(() => (document.querySelector('#sc-rule-summary')?.textContent || '').includes('14 of 15'), null, { timeout: 8000 });
    await nav(page, 'extensions');
    await page.waitForSelector('#ext-tabs .subtab', { timeout: 8000 });
    await extTab(page, 'installed');
    await page.waitForFunction(() => (document.querySelector('.ext-list')?.innerText || '').includes('CORS wildcard with credentials check'), null, { timeout: 6000 });
    await page.locator('.ext-item').first().click();
    await page.waitForSelector('#ext-enable', { timeout: 5000 });
    if (await page.locator('#ext-enable').isChecked() !== false) throw new Error('disabling the custom rule in Passive rules should disable the Extensions entry');
    await page.locator('#ext-enable').check();
    await page.waitForTimeout(450);
    await nav(page, 'scanner');
    await page.waitForSelector('#sc-catalog-table tbody tr', { timeout: 10000 });
    await page.waitForFunction(() => (document.querySelector('#sc-rule-summary')?.textContent || '').includes('15 of 15'), null, { timeout: 8000 });
    if (await page.locator('#sc-catalog-table tbody tr[data-check-id^="custom-"] .sc-rule-enabled').isChecked() !== true) throw new Error('re-enabling the Extensions entry should re-enable the custom rule row');
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(SHOT_DIR, '84-scanner-custom-rule-policy.png') });
    step('customRuleInPolicy', { row: true, summary: '15 of 15', togglePolicyDisablesExtension: true, toggleExtensionReenablesPolicy: true });
    await nav(page, 'extensions');
    await page.waitForSelector('#ext-tabs .subtab', { timeout: 8000 });
    await extTab(page, 'checks');
    await page.waitForFunction(() => (document.querySelector('.ext-list')?.innerText || '').includes('CORS wildcard with credentials check'), null, { timeout: 6000 });

    // Custom scan checks tab: entry present, rule-format help, JSON preview.
    await extTab(page, 'checks');
    await page.waitForFunction(() => (document.querySelector('.ext-list')?.innerText || '').includes('CORS wildcard with credentials check'), null, { timeout: 6000 });
    if (!(await page.locator('.ext-lib-blurb').innerText()).includes('JSON rule')) throw new Error('checks blurb should explain JSON rules');
    if (await page.locator('#ext-rule-help').count() !== 1) throw new Error('JSON rule format help missing');
    await page.locator('#ext-rule-help summary').click();
    const helpText = (await page.locator('#ext-rule-help').innerText()).replace(/\s+/g, ' ');
    for (const w of ['JSON rule format', 'responseHeaderContains', 'bodyContains', 'at least one']) if (!helpText.includes(w)) throw new Error('rule help missing ' + w + ': ' + helpText.slice(0, 200));
    await page.locator('.ext-item').first().click();
    await page.waitForSelector('#ext-detail', { timeout: 5000 });
    const det = await page.locator('#ext-detail').innerText();
    if (!det.includes('"responseHeaderContains"') || !det.includes('access-control-allow-origin')) throw new Error('JSON rule body not shown in detail: ' + det.slice(0, 200));
    if (!det.includes('json')) throw new Error('detail should show json language');
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(SHOT_DIR, '81-custom-check-rule.png') });
    step('checksTab', { help: true, jsonPreview: true });

    // Invalid JSON edit is rejected without losing the edited body.
    await page.locator('#ext-edit').click();
    await page.waitForSelector('#ext-body-text', { timeout: 5000 });
    if (await page.locator('#ext-language').inputValue() !== 'json') throw new Error('edit form should show json language: ' + await page.locator('#ext-language').inputValue());
    const originalBody = await page.locator('#ext-body-text').inputValue();
    if (!originalBody.trim().startsWith('{')) throw new Error('rule body should be JSON');
    await page.locator('#ext-body-text').fill('{ this is not valid json');
    await page.locator('#ext-save').click();
    await page.waitForFunction(() => /invalid JSON rule|custom check rule/i.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 6000 });
    await page.waitForTimeout(250);
    if (await page.locator('#ext-body-text').count() !== 1) throw new Error('editor should stay open after rejected save');
    if ((await page.locator('#ext-body-text').inputValue()) !== '{ this is not valid json') throw new Error('edited body should be preserved after rejected save');
    if (await page.locator('#ext-body .callout.error').count() === 0) throw new Error('editor should show the rule validation error');
    await page.locator('#ext-cancel').click();
    await page.waitForSelector('#ext-detail', { timeout: 5000 });
    if (!(await page.locator('#ext-body-preview').innerText()).includes('responseHeaderContains')) throw new Error('rejected edit must not change the saved rule');
    step('invalidRuleRejected', { errorShown: true, bodyPreserved: true, savedRuleUnchanged: true });

    // Passive scan on the captured CORS flow → custom finding in Issues.
    await nav(page, 'scanner');
    await page.waitForSelector('#sc-catalog-table tbody tr', { timeout: 10000 });
    await page.locator('#view .subtab[data-scsub="scan"]').click();
    await page.waitForSelector('#sc-passive', { timeout: 10000 });
    await page.waitForFunction(() => /Captured flows: 1/.test(document.querySelector('#sc-passive-hint')?.textContent || ''), null, { timeout: 8000 });
    await page.locator('#sc-passive').click();
    await page.waitForFunction(() => /passive scan finished/i.test(document.querySelector('#sc-outcome')?.textContent || ''), null, { timeout: 15000 });
    const outcome = (await page.locator('#sc-outcome').innerText()).replace(/\s+/g, ' ');
    await page.locator('#sc-view-issues').click();
    await page.waitForSelector('#issue-table tbody tr', { timeout: 10000 });
    await page.waitForTimeout(400);
    const issueText = (await page.locator('#issue-table tbody').innerText()).replace(/\s+/g, ' ');
    if (!issueText.includes('CORS wildcard allows credentials')) throw new Error('custom CORS issue missing: ' + issueText.slice(0, 300));
    if (!/custom-\d+/.test(issueText)) throw new Error('custom check id missing from issue table: ' + issueText.slice(0, 300));
    if (!/medium/i.test(issueText)) throw new Error('custom issue severity badge missing');
    await page.screenshot({ path: path.join(SHOT_DIR, '82-custom-check-issue.png') });
    step('customCheckInScan', { outcome: outcome.slice(0, 120), rows: await page.locator('#issue-table tbody tr').count(), finding: 'CORS wildcard allows credentials', checkId: 'custom-*' });

    // Issue detail shows the custom rule description/remediation.
    await page.locator('#issue-table tbody tr').filter({ hasText: 'CORS wildcard allows credentials' }).first().click();
    await page.waitForSelector('#sc-issue-detail .issue-title', { timeout: 6000 });
    const dText = await page.locator('#sc-issue-detail').innerText();
    if (!dText.includes('CORS wildcard allows credentials') || !dText.includes('Allow-list specific origins')) throw new Error('custom issue detail missing description/remediation: ' + dText.slice(0, 240));
    step('customIssueDetail', { title: (await page.locator('#sc-issue-detail .issue-title').innerText()).slice(0, 70), hasRemediation: true });

    // Reload: custom check entry and issue persist; scanner Issues still shows the finding.
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#nav-tabs', { timeout: 12000 });
    await nav(page, 'extensions');
    await page.waitForSelector('#ext-tabs .subtab', { timeout: 8000 });
    await extTab(page, 'checks');
    await page.waitForFunction(() => (document.querySelector('.ext-list')?.innerText || '').includes('CORS wildcard with credentials check'), null, { timeout: 6000 });
    await nav(page, 'scanner');
    await page.waitForSelector('#sc-catalog-table tbody tr', { timeout: 10000 });
    await page.locator('#view .subtab[data-scsub="issues"]').click();
    await page.waitForSelector('#issue-table tbody tr', { timeout: 10000 });
    await page.waitForTimeout(300);
    if (!(await page.locator('#issue-table tbody').innerText()).includes('CORS wildcard allows credentials')) throw new Error('custom issue did not persist after reload');
    step('reloadPersistence', { rule: true, issue: true });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('CUSTOM CHECKS SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '83-custom-checks-failure.png') }); } catch (_) {}
  } finally { await browser.close(); try { origin.close(); } catch (_) {} }
  fs.writeFileSync(path.join(SHOT_DIR, 'custom-checks-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
