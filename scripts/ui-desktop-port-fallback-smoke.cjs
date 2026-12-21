// R78 A3 smoke (new feature only) - the configured proxy port being occupied must be visible:
// a persistent status-bar marker naming the configured port and the port actually in use.
//
// Determinism: the smoke holds port 8081 itself for the whole run and points the project's
// configured proxy port at it (Settings -> Proxy -> Port, saved). 8081 is inside the fallback
// range (startEngine falls back for 8080 and 8081), so the app must fall back to 18080-18083 and
// show the marker — whether or not the app under test already grabbed 8080 at startup, and whether
// or not Burp Suite happens to be running.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const CONFIGURED_PORT = Number(process.env.R78_CONFIGURED_PORT || 8081);
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, configuredPort: CONFIGURED_PORT, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('OK ' + n + ': ' + JSON.stringify(v)); }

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
    // The configured port only has to be OCCUPIED when the app tries to bind it — holding it
    // ourselves is the tidy case, but a foreign listener (Burp Suite often sits on 8080/8081)
    // triggers the same fallback, so the run continues instead of failing on EADDRINUSE.
    if (!occ.held) {
      step('portHeldElsewhere', { port: CONFIGURED_PORT, code: occ.code });
    }
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 15000 });

    // Point the project's configured proxy port at the port this smoke holds, then save.
    await page.locator('#nav-tabs .nav-tab[data-tab="settings"]').click();
    await page.waitForSelector('.snav[data-settings-page="proxy"]', { timeout: 8000 });
    await page.locator('.snav[data-settings-page="proxy"]').click();
    await page.waitForSelector('#set-proxy-port', { timeout: 8000 });
    await page.locator('#set-proxy-port').fill(String(CONFIGURED_PORT));
    await page.locator('#btn-save-settings').click();
    await page.waitForFunction(() => /Settings saved/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 10000 });
    await page.locator('#nav-tabs .nav-tab[data-tab="proxy"]').click();
    await page.waitForTimeout(500);
    step('configuredPortSet', { port: CONFIGURED_PORT });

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
    await page.waitForTimeout(700);
    const drawer = (await page.locator('.event-drawer-body').innerText()).replace(/\s+/g, ' ');
    if (!/listening on \d+ instead/i.test(drawer)) throw new Error('event log has no fallback line: ' + drawer.slice(0, 300));
    step('eventLogExplains', { line: (drawer.match(/[^]*?port \d+ busy[^]*?unchanged\)/) || [''])[0].slice(0, 220) });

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
    // The proxied request targets the harness this smoke is actually running against (BASE).
    const target = new URL(BASE);
    const viaStatus = await new Promise((resolve) => {
      const req = http.request({ host: '127.0.0.1', port: actualPort, method: 'GET', path: target.origin + '/', headers: { Host: target.host, Connection: 'close' }, timeout: 15000 }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
      req.on('error', (e) => resolve('error: ' + e.message));
      req.setTimeout(15000, () => { req.destroy(); resolve('timeout'); });
      req.end();
    });
    await page.waitForTimeout(700);
    if (typeof viaStatus !== 'number') throw new Error('could not seed the project through the fallback listener: ' + viaStatus);
    step('leavesNonEmptyProject', { via: actualPort, to: target.origin, status: viaStatus });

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
