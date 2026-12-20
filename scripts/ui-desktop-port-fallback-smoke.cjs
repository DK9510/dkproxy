// R78 A3 smoke (new feature only) - the configured proxy port being occupied must be visible:
// a persistent status-bar marker naming the configured port and the port actually in use.
// The fallback is made deterministic by occupying the configured port ourselves, so the result
// does not depend on whether Burp Suite happens to be running.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const CONFIGURED_PORT = Number(process.env.R78_CONFIGURED_PORT || 8080);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, configuredPort: CONFIGURED_PORT, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('OK ' + n + ': ' + JSON.stringify(v)); }

// Hold the configured port for the whole run. If something already owns it (e.g. Burp Suite),
// that is equally a fallback trigger, so the assertion still holds.
function occupy(port) {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => { res.writeHead(200); res.end('occupied'); });
    srv.once('error', (e) => resolve({ held: false, heldBy: 'someone-else', code: e.code }));
    srv.listen(port, '127.0.0.1', () => resolve({ held: true, heldBy: 'smoke', srv }));
  });
}

(async () => {
  const occ = await occupy(CONFIGURED_PORT);
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  const page = await context.newPage();
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'r78a3-' + Date.now();
  try {
    step('portOccupied', { port: CONFIGURED_PORT, ...occ, srv: undefined });
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    // A new project starts from the default settings, so its configured port is the one we hold.
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 15000 });

    // The marker must appear without the user doing anything else.
    await page.waitForSelector('#proxy-port-fallback', { timeout: 15000 });
    const marker = (await page.locator('#proxy-port-fallback').innerText()).replace(/\s+/g, ' ').trim();
    const addr = (await page.locator('#proxy-addr-text').innerText()).trim();
    const actualPort = Number(addr.split(':').pop());
    if (!marker.includes(String(CONFIGURED_PORT))) throw new Error('marker does not name the configured port: ' + marker);
    if (!/in use/i.test(marker)) throw new Error('marker does not say the port is in use: ' + marker);
    if (!Number.isFinite(actualPort) || actualPort === CONFIGURED_PORT) throw new Error('listener is still on the configured port: ' + addr);
    step('markerVisible', { marker, addr, actualPort });

    // It must be persistent, not a toast: still there after a re-render and a tab switch.
    await page.locator('#nav-tabs .nav-tab[data-tab="dashboard"]').click();
    await page.waitForTimeout(900);
    await page.locator('#nav-tabs .nav-tab[data-tab="proxy"]').click();
    await page.waitForTimeout(900);
    if (!(await page.locator('#proxy-port-fallback').isVisible())) throw new Error('marker disappeared after navigating');
    await page.screenshot({ path: path.join(SHOT_DIR, 'r78-port-fallback.png') });
    step('markerPersistsAcrossNavigation', { visible: true });

    // The event log must explain it too.
    const dock = (await page.locator('#bottom-dock').innerText()).replace(/\s+/g, ' ');
    await page.locator('#dock-logs').click();
    await page.waitForTimeout(600);
    const drawer = (await page.locator('.event-drawer-body').innerText()).replace(/\s+/g, ' ');
    if (!/listening on \d+ instead/i.test(drawer)) throw new Error('event log has no fallback line: ' + drawer.slice(0, 300));
    step('eventLogExplains', { line: (drawer.match(/[^]*?port \d+ busy[^]*?unchanged\)/) || [''])[0].slice(0, 200) });

    // The configured port must NOT have been rewritten to the fallback port. Assert through the
    // UI the user actually sees: Settings -> Tools -> Proxy -> Port.
    await page.locator('#dock-logs').click();
    await page.locator('#nav-tabs .nav-tab[data-tab="settings"]').click();
    await page.waitForSelector('.snav[data-settings-page="proxy"]', { timeout: 8000 });
    await page.locator('.snav[data-settings-page="proxy"]').click();
    await page.waitForSelector('#set-proxy-port', { timeout: 8000 });
    const configuredPort = Number(await page.locator('#set-proxy-port').inputValue());
    if (configuredPort === actualPort) throw new Error('configured port was silently rewritten to the fallback port: configured=' + configuredPort + ' actual=' + actualPort);
    if (configuredPort !== CONFIGURED_PORT) throw new Error('configured port changed unexpectedly: ' + configuredPort);
    step('configuredPortUnchanged', { configuredPort, actualPort, dock: dock.slice(-90) });

    // Leave the project non-empty. ui-desktop-projects-smoke asserts that the project which was
    // already active when it starts "retains its flows", and alphabetical ordering runs it
    // directly after this smoke — so a smoke that leaves an empty project behind breaks it.
    await new Promise((resolve) => {
      const req = http.request({ host: '127.0.0.1', port: actualPort, method: 'GET', path: 'http://127.0.0.1:19245/', headers: { Host: '127.0.0.1:19245', Connection: 'close' }, timeout: 15000 }, (res) => { res.resume(); res.on('end', resolve); });
      req.on('error', resolve);
      req.setTimeout(15000, () => { req.destroy(); resolve(); });
      req.end();
    });
    step('leavesNonEmptyProject', { via: actualPort });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R78A3 SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r78a3-failure.png') }); } catch (_) {}
  } finally {
    await context.close(); await browser.close();
    if (occ.held && occ.srv) occ.srv.close();
  }
  fs.writeFileSync(path.join(SHOT_DIR, 'r78a3-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
