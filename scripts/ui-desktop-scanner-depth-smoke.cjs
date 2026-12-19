// Scanner depth smoke: per-check selection (subset), none-selected guard, cancel active scan,
// partial/canceled run persistence, run history delete.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const ORIGIN_PORT = Number(process.env.ORIGIN_PORT || 19319);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(200); }
(async () => {
  let slowHits = 0;
  const origin = http.createServer((req, res) => {
    const u = new URL(req.url, `http://127.0.0.1:${ORIGIN_PORT}`);
    const q = u.searchParams.get('q') || '';
    const respond = () => {
      if (req.url === '/.git/HEAD') { res.end('ref: refs/heads/main\n'); return; }
      if (u.pathname === '/search') {
        if (req.method === 'OPTIONS') { res.setHeader('Allow', 'GET, POST, TRACE'); res.writeHead(200); res.end(); return; }
        if (req.method === 'TRACE') { res.writeHead(200); res.end('TRACE /search HTTP/1.1'); return; }
        const next = u.searchParams.get('next');
        if (next && next.startsWith('https://evil.example')) { res.writeHead(302, { Location: next }); res.end(); return; }
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        if (req.headers.origin) { res.setHeader('Access-Control-Allow-Origin', req.headers.origin); res.setHeader('Access-Control-Allow-Credentials', 'true'); }
        if (q.includes("'")) { res.end("<html><body>SQLSTATE[HY000]: You have an error in your SQL syntax</body></html>"); return; }
        let body = `<html><body>Results for: ${q} host=${req.headers['x-forwarded-host'] || ''}`;
        if (q.includes('etc/passwd')) body += ' root:x:0:0:root:/root:/bin/bash';
        body += '</body></html>';
        res.end(body); return;
      }
      res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('not found');
    };
    if (u.pathname === '/slow') {
      slowHits++;
      setTimeout(() => { try { if (!res.writableEnded) respond(); } catch (_) {} }, 450);
      return;
    }
    respond();
  });
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'scandepth-' + Date.now();
  const countText = async () => (await page.locator('#sc-checks-count').innerText()).trim();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(500);
    await nav(page, 'scanner');
    await page.waitForSelector('#sc-catalog-table tbody tr', { timeout: 10000 });
    await page.locator('#view .subtab[data-scsub="scan"]').click();
    await page.waitForSelector('#sc-passive', { timeout: 10000 });
    await page.waitForSelector('#sc-checks-details', { timeout: 10000 });
    if ((await page.locator('#sc-checks-details').getAttribute('open')) === null) await page.locator('#sc-checks-details summary').click();
    await page.waitForSelector('#sc-checks-none', { state: 'visible', timeout: 5000 });
    const totalChecks = await page.locator('.sc-check').count();
    if (totalChecks !== 14) throw new Error('expected 14 active check checkboxes, got ' + totalChecks);
    if ((await countText()) !== '14/14 selected') throw new Error('initial check count wrong: ' + await countText());
    await page.locator('#sc-target-url').fill(`http://127.0.0.1:${ORIGIN_PORT}/search?q=test&next=home`);
    await page.waitForTimeout(150);

    // ---- none selected -> guard toast, no run ----
    await page.locator('#sc-checks-none').click();
    if ((await countText()) !== '0/14 selected') throw new Error('select none failed: ' + await countText());
    await page.locator('#sc-active').click();
    await page.waitForFunction(() => (document.querySelector('#toast')?.textContent || '').includes('Select at least one active check'), null, { timeout: 5000 });
    if (await page.locator('#scan-runs-table tbody tr').count()) throw new Error('a run started with zero checks selected');
    step('noneGuard', { selected: await countText(), toast: 'Select at least one active check' });

    // ---- select subset: cors-origin-reflection + http-trace ----
    await page.locator('.sc-check[data-check-id="cors-origin-reflection"]').check();
    await page.locator('.sc-check[data-check-id="http-trace"]').check();
    if ((await countText()) !== '2/14 selected') throw new Error('subset count wrong: ' + await countText());
    await page.locator('#sc-active').click();
    await page.waitForFunction(() => /active scan finished/i.test(document.querySelector('#sc-outcome')?.textContent || ''), null, { timeout: 15000 });
    const out1 = (await page.locator('#sc-outcome').innerText()).replace(/\s+/g, ' ');
    const m1 = /(\d+) new issue/.exec(out1), m2 = /(\d+) request\(s\) sent/.exec(out1);
    if (!m1 || Number(m1[1]) !== 2 || !m2 || Number(m2[1]) !== 2) throw new Error('subset outcome wrong (expect 2 new issues / 2 requests): ' + out1);
    await page.waitForFunction(() => document.querySelectorAll('#scan-runs-table tbody tr').length === 1, null, { timeout: 8000 });
    const runRow = (await page.locator('#scan-runs-table tbody tr').first().innerText()).replace(/\s+/g, ' ');
    if (!runRow.includes('active') || !runRow.includes('finished')) throw new Error('subset run row wrong: ' + runRow);
    await page.screenshot({ path: path.join(SHOT_DIR, '40-scanner-selected-checks.png') });
    await page.locator('#sc-view-issues').click();
    await page.waitForSelector('#issue-table tbody tr', { timeout: 10000 });
    await page.waitForTimeout(300);
    const issText = (await page.locator('#issue-table tbody').innerText()).replace(/\s+/g, ' ');
    if (!issText.includes('CORS origin reflection') || !issText.includes('HTTP TRACE method enabled')) throw new Error('subset issues missing expected checks: ' + issText.slice(0, 260));
    for (const unwanted of ['Exposed .git', 'SQL injection', 'Reflected HTML injection', 'Open redirect']) if (issText.includes(unwanted)) throw new Error('unselected check produced issue: ' + unwanted);
    if ((await page.locator('#issue-table tbody tr').count()) !== 2) throw new Error('expected exactly 2 subset issues');
    step('subsetScan', { selected: '2/14', outcome: out1.slice(0, 120), runRow: runRow.slice(0, 90), issueRows: 2 });

    // ---- cancel active scan over /slow ----
    await page.locator('#view .subtab[data-scsub="scan"]').click();
    await page.waitForSelector('#sc-checks-details', { timeout: 8000 });
    if ((await page.locator('#sc-checks-details').getAttribute('open')) === null) await page.locator('#sc-checks-details summary').click();
    await page.waitForSelector('#sc-checks-all', { state: 'visible', timeout: 5000 });
    await page.locator('#sc-checks-all').click();
    if ((await countText()) !== '14/14 selected') throw new Error('select all failed: ' + await countText());
    await page.locator('#sc-target-url').fill(`http://127.0.0.1:${ORIGIN_PORT}/slow?q=test&next=home`);
    await page.waitForTimeout(150);
    slowHits = 0;
    await page.locator('#sc-active').click();
    await page.waitForFunction(() => document.querySelector('#sc-cancel') && !document.querySelector('#sc-cancel').disabled, null, { timeout: 8000 });
    await page.waitForTimeout(220);
    await page.locator('#sc-cancel').click();
    await page.waitForFunction(() => /active scan canceled/i.test(document.querySelector('#sc-outcome')?.textContent || ''), null, { timeout: 12000 });
    await page.waitForFunction(() => { const b = document.querySelector('#sc-active'); return b && !b.disabled && b.textContent.includes('Start active scan'); }, null, { timeout: 8000 });
    const out2 = (await page.locator('#sc-outcome').innerText()).replace(/\s+/g, ' ');
    const hitsAtCancel = slowHits;
    if (hitsAtCancel < 1 || hitsAtCancel > 8) throw new Error('unexpected slow probe hits at cancel: ' + hitsAtCancel);
    await page.waitForTimeout(800);
    if (slowHits !== hitsAtCancel) throw new Error('probes continued after cancel: ' + hitsAtCancel + ' -> ' + slowHits);
    await page.waitForFunction(() => document.querySelectorAll('#scan-runs-table tbody tr').length === 2, null, { timeout: 8000 });
    const runRows = await page.locator('#scan-runs-table tbody tr').allInnerTexts();
    const canceledRow = runRows.map((x) => x.replace(/\s+/g, ' ')).find((x) => x.includes('canceled'));
    if (!canceledRow) throw new Error('canceled run row missing: ' + JSON.stringify(runRows));
    if (!/request\(s\) sent before cancel/.test(out2)) throw new Error('canceled outcome text missing: ' + out2);
    step('cancelActiveScan', { hitsAtCancel, hitsAfter800ms: slowHits, outcome: out2.slice(0, 160), canceledRow: canceledRow.slice(0, 110) });

    // ---- delete canceled run from history (issues kept; only other run remains) ----
    page.once('dialog', async (d) => { await d.accept(); });
    await page.locator('#scan-runs-table tbody tr').filter({ hasText: 'canceled' }).locator('.sc-del-run').click();
    await page.waitForFunction(() => document.querySelectorAll('#scan-runs-table tbody tr').length === 1, null, { timeout: 8000 });
    const remain = (await page.locator('#scan-runs-table tbody tr').first().innerText()).replace(/\s+/g, ' ');
    if (remain.includes('canceled') || !remain.includes('finished')) throw new Error('wrong run remained after delete: ' + remain);
    step('deleteRun', { remaining: remain.slice(0, 90) });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('SCANNER DEPTH SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '81-scandepth-failure.png') }); } catch (_) {}
  } finally { await browser.close(); origin.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'scanner-depth-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
