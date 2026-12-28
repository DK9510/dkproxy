// New scan wizard smoke: target prefill, 5 profiles, custom checklist, Fast combined scan
// (passive + active issues), result stats, View issues, Dashboard tasks, Custom passive-only
// run with no target, and target validation for active profiles.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.ORIGIN_PORT || 19337);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(250); }
function sendViaProxy(proxy, target) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: proxy.host, port: proxy.port, method: 'GET', path: target, headers: { Host: `127.0.0.1:${ORIGIN_PORT}`, Connection: 'close' }, timeout: 10000 }, (res) => {
      let b = ''; res.on('data', (d) => b += d); res.on('end', () => resolve({ status: res.statusCode, body: b }));
    });
    req.on('error', reject); req.setTimeout(10000, () => req.destroy(new Error('timeout'))); req.end();
  });
}
(async () => {
  const origin = http.createServer((req, res) => {
    const o = req.headers['origin'];
    if (o) { res.setHeader('Access-Control-Allow-Origin', o); res.setHeader('Access-Control-Allow-Credentials', 'true'); }
    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<html><body>wizard target page</body></html>');
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'wizard-' + Date.now();
  const statMap = async () => Object.fromEntries(await page.locator('#sw-root .sw-stat').evaluateAll((els) => els.map((e) => [e.querySelector('.sw-stat-k').innerText.trim().toLowerCase(), e.querySelector('.sw-stat-v').innerText.trim()])));
  const waitOutcome = async () => { await page.waitForSelector('#sw-outcome', { timeout: 30000 }); await page.waitForFunction(() => !document.querySelector('#sw-running'), null, { timeout: 5000 }); await page.waitForTimeout(250); };
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(600);
    const proxyText = (await page.locator('#proxy-addr-text').innerText()).trim();
    const [ph, pp] = proxyText.split(':');
    const proxy = { host: ph || '127.0.0.1', port: Number(pp || 8080) };
    await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/page`);
    await page.waitForTimeout(700);
    // R79 P35: the Dashboard's New scan button was removed — the wizard opens from Target → Issues.
    await nav(page, 'dashboard');
    await page.waitForSelector('#dash-tasks-wrap', { timeout: 8000 });
    if (await page.locator('#dash-new-scan').count()) throw new Error('the Dashboard New scan button must be gone');
    await nav(page, 'target');
    await page.locator('.subtab[data-tsub="issues"]').click();
    await page.waitForSelector('#sc-issues-new-scan', { timeout: 10000 });
    if (!(await page.locator('#sc-issues-new-scan').innerText()).includes('New scan')) throw new Error('Target → Issues New scan button missing');

    // ---- open wizard: target prefill from captured traffic; step 2 profiles ----
    // the wizard's own navigation may have left Target → Issues: go back before clicking its CTA
    await nav(page, 'target');
    await page.locator('.subtab[data-tsub="issues"]').click();
    await page.waitForSelector('#sc-issues-new-scan', { timeout: 10000 });
    await page.locator('#sc-issues-new-scan').click();
    await page.waitForSelector('#sw-root', { timeout: 8000 });
    await page.waitForSelector('#sw-target', { timeout: 10000 });
    await page.waitForFunction(() => document.querySelectorAll('.sw-chip').length >= 1, null, { timeout: 10000 });
    const prefill = await page.locator('#sw-target').inputValue();
    if (!prefill.startsWith(`http://127.0.0.1:${ORIGIN_PORT}/page`)) throw new Error('wizard target prefill wrong: ' + prefill);
    if (await page.locator('.sw-chip').count() < 1) throw new Error('recent target chip missing');
    await page.locator('#sw-next').click();
    await page.waitForSelector('.sw-profiles', { timeout: 6000 });
    const labels = (await page.locator('.sw-profile-top b').allInnerTexts()).map((s) => s.trim());
    if (JSON.stringify(labels) !== JSON.stringify(['Lightweight', 'Fast', 'Balanced', 'Deep', 'Custom'])) throw new Error('profile labels wrong: ' + JSON.stringify(labels));
    let selected = await page.locator('.sw-profile.selected').getAttribute('data-key');
    if (selected !== 'balanced') throw new Error('default profile should be balanced: ' + selected);
    const balancedText = (await page.locator('.sw-profile[data-key="balanced"]').innerText()).replace(/\s+/g, ' ');
    if (!balancedText.includes('16 passive + 8 active') || !balancedText.includes('24 checks')) throw new Error('balanced counts wrong: ' + balancedText);
    if (await page.locator('#sw-maxreq').inputValue() !== '80') throw new Error('balanced default max requests wrong');
    // Custom: 18 active checkboxes; none → 0/18; pick http-trace → 1/18.
    await page.locator('.sw-profile[data-key="custom"]').click();
    await page.waitForSelector('.sw-checks', { timeout: 6000 });
    if (await page.locator('.sw-check-box').count() !== 18) throw new Error('custom active checklist should have 18 checks');
    if (!(await page.locator('#sw-custom-count').innerText()).includes('18/18')) throw new Error('custom default selection wrong: ' + await page.locator('#sw-custom-count').innerText());
    await page.locator('#sw-checks-none').click();
    await page.waitForFunction(() => (document.querySelector('#sw-custom-count')?.innerText || '').includes('0/18'), null, { timeout: 5000 });
    await page.locator('.sw-check-box[data-id="http-trace"]').check();
    await page.waitForFunction(() => (document.querySelector('#sw-custom-count')?.innerText || '').includes('1/18'), null, { timeout: 6000 });
    // Back to Fast for the real combined scan.
    await page.locator('.sw-profile[data-key="fast"]').click();
    await page.waitForFunction(() => document.querySelector('.sw-profile.selected')?.dataset.key === 'fast' && !document.querySelector('.sw-checks'), null, { timeout: 5000 });
    if (await page.locator('#sw-maxreq').inputValue() !== '40') throw new Error('fast default max requests wrong: ' + await page.locator('#sw-maxreq').inputValue());
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(SHOT_DIR, '63-scan-wizard.png') });
    step('wizardProfiles', { prefill, labels, default: 'balanced', customChecks: '18/18 → 0/18 → 1/18', selected: 'fast', maxRequests: 40 });

    // ---- review + run Fast (passive + 4 active) ----
    await page.locator('#sw-next').click();
    await page.waitForSelector('.sw-review', { timeout: 6000 });
    const review = (await page.locator('.sw-review').innerText()).replace(/\s+/g, ' ');
    if (!review.includes('Fast') || !review.includes(`127.0.0.1:${ORIGIN_PORT}`) || !review.includes('16 checks over all captured flows') || !review.includes('4 checks · max 40 requests')) throw new Error('review summary wrong: ' + review.slice(0, 500));
    await page.locator('#sw-start').click();
    await page.waitForSelector('#sw-running', { timeout: 6000 });
    await waitOutcome();
    const title1 = (await page.locator('#sw-outcome .sw-verdict h2').innerText()).trim();
    if (title1 !== 'Scan finished') throw new Error('Fast scan title wrong: ' + title1 + ' text=' + (await page.locator('#sw-outcome').innerText()).slice(0, 300));
    const s1 = await statMap();
    const num = (k) => parseInt(String(s1[k] || '0').replace(/[^0-9-]/g, ''), 10) || 0;
    if (!(num('new issues') > 0) || !(num('passive new') > 0) || !(num('active new') > 0) || !(num('requests sent') > 0)) throw new Error('Fast scan stats unexpected: ' + JSON.stringify(s1));
    if (num('new issues') !== num('passive new') + num('active new')) throw new Error('new issues not passive+active: ' + JSON.stringify(s1));
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(SHOT_DIR, '64-scan-wizard-result.png') });
    step('fastScanResult', { title: title1, stats: s1 });

    // ---- View issues → Scanner issues table; Dashboard now has scan tasks ----
    await page.locator('#sw-view-issues').click();
    await page.waitForFunction(() => document.querySelector('#nav-tabs .nav-tab.active')?.dataset.tab === 'target', null, { timeout: 8000 });
    await page.waitForFunction(() => document.querySelectorAll('#sc-issue-wrap tbody tr').length > 0, null, { timeout: 10000 });
    const issueRows = await page.locator('#sc-issue-wrap tbody tr').count();
    const issueSummary = (await page.locator('#sc-issue-summary').innerText()).replace(/\s+/g, ' ');
    await nav(page, 'dashboard');
    await page.waitForFunction(() => document.querySelectorAll('#dash-tasks-wrap .dash-task-card').length >= 2, null, { timeout: 10000 });
    const tasksText = (await page.locator('#dash-tasks-wrap').innerText()).replace(/\s+/g, ' ');
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(SHOT_DIR, '67-open-suite-dashboard.png') });
    if (!tasksText.includes('Active scan') || !tasksText.includes('Passive scan')) throw new Error('Dashboard scan tasks missing: ' + tasksText.slice(0, 300));
    if (await page.locator('#sw-root').count() !== 0) throw new Error('wizard should be closed after View issues');
    // R2: Dashboard right pane tabs (Summary / Issues / Event log) like Open Suite's selected-task tabs.
    if (await page.locator('#dash-task-tabs .dash-ttab').count() !== 3) throw new Error('Dashboard task tabs missing');
// R23: the Tasks rail now always lists the two live tasks too; select a scan task before checking the title.
await page.locator('#dash-tasks-wrap .dash-task-card').filter({ hasText: /Active scan|Passive scan/ }).first().click();
await page.waitForTimeout(450);
    const rightTitle = (await page.locator('#dash-right-title').innerText()).trim();
    if (!/Active scan|Passive scan/.test(rightTitle)) throw new Error('Dashboard right title should show selected task: ' + rightTitle);
    await page.locator('#dash-task-tabs [data-dtab="issues"]').click();
    await page.waitForFunction(() => document.querySelectorAll('#dash-issue-table tbody tr').length >= 2, null, { timeout: 10000 });
    const dashIssueRows = await page.locator('#dash-issue-table tbody tr').count();
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(SHOT_DIR, '68-open-suite-dashboard-issues.png') });
    await page.locator('#dash-task-tabs [data-dtab="eventlog"]').click();
    await page.waitForSelector('#dash-eventlog .dash-evline', { timeout: 6000 });
    const dashLogLines = await page.locator('#dash-eventlog .dash-evline').count();
    if (!(dashLogLines >= 1)) throw new Error('Dashboard event log empty');
    await page.locator('#dash-task-tabs [data-dtab="summary"]').click();
    await page.waitForSelector('.dash-split', { timeout: 6000 });
    // R4: Dashboard at compact width (620 px) — panes stack, tabs/cards fit, no horizontal overflow.
    await page.setViewportSize({ width: 620, height: 900 });
    await page.waitForTimeout(450);
    const dashNarrow = await page.evaluate(() => {
      const split = document.querySelector('.dash-split'); const left = document.querySelector('.dash-left'); const right = document.querySelector('.dash-right');
      const ttabs = [...document.querySelectorAll('.dash-ttab')].map((el) => { const r = el.getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top) }; });
      const cards = [...document.querySelectorAll('#dash-cards .dash-card')].map((el) => { const r = el.getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right) }; });
      return { vw: innerWidth, dir: getComputedStyle(split).flexDirection, leftW: Math.round(left.getBoundingClientRect().width), rightTop: Math.round(right.getBoundingClientRect().top), leftBottom: Math.round(left.getBoundingClientRect().bottom), ttabs, cards, splitOverflowX: split.scrollWidth > split.clientWidth + 1, docOverflowX: document.documentElement.scrollWidth > innerWidth + 1 };
    });
    if (dashNarrow.dir !== 'column') throw new Error('Dashboard did not stack at 620px: ' + dashNarrow.dir);
    for (const t of dashNarrow.ttabs) if (t.left < 0 || t.right > dashNarrow.vw + 0.5) throw new Error('Dashboard tab clipped at 620px: ' + JSON.stringify(t));
    for (const c of dashNarrow.cards) if (c.left < 0 || c.right > dashNarrow.vw + 0.5) throw new Error('Dashboard card clipped at 620px: ' + JSON.stringify(c));
    if (dashNarrow.splitOverflowX || dashNarrow.docOverflowX) throw new Error('Dashboard horizontal overflow at 620px: ' + JSON.stringify(dashNarrow));
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(SHOT_DIR, '71-open-suite-dashboard-narrow.png') });
    await page.setViewportSize({ width: 1500, height: 1000 });
    await page.waitForTimeout(350);
    step('viewIssuesAndTasks', { issueRows, issueSummary: issueSummary.slice(0, 90), dashboardHasPassiveAndActiveTasks: true, dashTabs: 3, dashIssueRows, dashLogLines, rightTitle: rightTitle.slice(0, 80), narrow620: { dir: dashNarrow.dir, leftW: dashNarrow.leftW, tabs: dashNarrow.ttabs.length, cards: dashNarrow.cards.length, overflow: false } });

    // ---- Custom passive-only with empty target (should not require a URL) ----
    // the wizard's own navigation may have left Target → Issues: go back before clicking its CTA
    await nav(page, 'target');
    await page.locator('.subtab[data-tsub="issues"]').click();
    await page.waitForSelector('#sc-issues-new-scan', { timeout: 10000 });
    await page.locator('#sc-issues-new-scan').click();
    await page.waitForSelector('#sw-root', { timeout: 8000 });
    await page.waitForFunction(() => document.querySelectorAll('.sw-profile').length === 5 || document.querySelector('#sw-target'), null, { timeout: 10000 });
    await page.waitForSelector('#sw-target', { timeout: 8000 });
    await page.locator('#sw-target').fill('');
    await page.locator('#sw-next').click();
    await page.waitForSelector('.sw-profiles', { timeout: 6000 });
    await page.locator('.sw-profile[data-key="custom"]').click();
    await page.waitForSelector('.sw-checks', { timeout: 6000 });
    await page.locator('#sw-checks-none').click();
    await page.waitForFunction(() => (document.querySelector('#sw-custom-count')?.innerText || '').includes('0/18'), null, { timeout: 5000 });
    await page.locator('#sw-next').click();
    await page.waitForSelector('.sw-review', { timeout: 6000 });
    const review2 = (await page.locator('.sw-review').innerText()).replace(/\s+/g, ' ');
    if (!review2.includes('passive only') || !review2.includes('none — passive only')) throw new Error('custom passive-only review wrong: ' + review2.slice(0, 400));
    await page.locator('#sw-start').click();
    await waitOutcome();
    const s2 = await statMap();
    const n2 = (k) => parseInt(String(s2[k] || '0').replace(/[^0-9-]/g, ''), 10) || 0;
    if (n2('active new') !== 0 || n2('requests sent') !== 0) throw new Error('custom passive-only should send no requests: ' + JSON.stringify(s2));
    if (n2('new issues') !== n2('passive new')) throw new Error('passive-only new issues mismatch: ' + JSON.stringify(s2));
    const title2 = (await page.locator('#sw-outcome .sw-verdict h2').innerText()).trim();
    if (title2 !== 'Scan finished') throw new Error('custom scan title wrong: ' + title2);
    await page.locator('#sw-outcome #sw-close').click();
    await page.waitForFunction(() => !document.querySelector('#sw-root'), null, { timeout: 5000 });
    step('customPassiveOnly', { title: title2, stats: s2, noTarget: true, sent: 0 });

    // ---- validation: Fast without target is rejected and returns to step 1 ----
    // the wizard's own navigation may have left Target → Issues: go back before clicking its CTA
    await nav(page, 'target');
    await page.locator('.subtab[data-tsub="issues"]').click();
    await page.waitForSelector('#sc-issues-new-scan', { timeout: 10000 });
    await page.locator('#sc-issues-new-scan').click();
    await page.waitForSelector('#sw-root', { timeout: 8000 });
    await page.waitForSelector('#sw-target', { timeout: 8000 });
    await page.locator('#sw-target').fill('');
    await page.locator('#sw-next').click();
    await page.waitForSelector('.sw-profiles', { timeout: 6000 });
    await page.locator('.sw-profile[data-key="fast"]').click();
    await page.locator('#sw-next').click();
    await page.waitForSelector('#sw-error', { timeout: 6000 });
    const errTxt = (await page.locator('#sw-error').innerText()).replace(/\s+/g, ' ');
    if (!errTxt.includes('valid http(s) target URL')) throw new Error('target validation error wrong: ' + errTxt);
    if (await page.locator('#sw-target').count() !== 1) throw new Error('validation should return to target step');
    await page.locator('#sw-close').click();
    await page.waitForFunction(() => !document.querySelector('#sw-root'), null, { timeout: 5000 });
    step('targetValidation', { error: errTxt.slice(0, 100), returnedToStep: 1 });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('SCAN WIZARD SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '65-scan-wizard-failure.png') }); } catch (_) {}
  } finally { await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'scan-wizard-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
