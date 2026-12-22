// R79 P26 — headless server mode: `dkproxy --server 127.0.0.1 --port N` must serve the whole
// workbench over plain HTTP with no window, and the browser must be able to start work from the
// startup chooser (New project on disk) and then use the proxy engine for real.
//
// The smoke launches the binary itself (never the audit's harness): DKPROXY_BIN, else
// bin/dkproxy-server.exe, else the newest bin/dkproxy-dev*.exe. It gets its own APPDATA so it
// cannot disturb the audit's projects, and its own free UI port.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const dlg = require('./lib/app-dialog.cjs'); // R79 P28: the in-app path prompt
const { spawn } = require('child_process');
const http = require('http');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const results = { steps: {}, errors: [] };
function step(name, value) { results.steps[name] = value; console.log('✓ ' + name + ': ' + (typeof value === 'string' ? value : JSON.stringify(value))); }
function fail(name, err) { results.steps[name] = 'FAIL: ' + (err && err.message ? err.message : String(err)); console.error('✗ ' + name + ': ' + results.steps[name]); throw err; }

function pickBinary() {
  if (process.env.DKPROXY_BIN && fs.existsSync(process.env.DKPROXY_BIN)) return process.env.DKPROXY_BIN;
  const srv = path.join(ROOT, 'bin', 'dkproxy-server.exe');
  if (fs.existsSync(srv)) return srv;
  const devs = fs.readdirSync(path.join(ROOT, 'bin')).filter((f) => /^dkproxy-dev\d+\.exe$/.test(f))
    .map((f) => ({ f, t: fs.statSync(path.join(ROOT, 'bin', f)).mtimeMs }))
    .sort((a, b) => b.t - a.t);
  if (!devs.length) throw new Error('no -tags server binary found in bin/ (build one: go build -tags server -o bin/dkproxy-devNN.exe .)');
  return path.join(ROOT, 'bin', devs[0].f);
}
function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}
function get(url) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: 2000 }, (res) => { let b = ''; res.on('data', (d) => b += d); res.on('end', () => resolve({ status: res.statusCode, body: b })); });
    req.on('error', () => resolve({ status: 0, body: '' }));
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, body: '' }); });
  });
}
function sendViaProxy(proxy, target) {
  return new Promise((resolve, reject) => {
    const u = new URL(target);
    const req = http.request({ host: proxy.host, port: proxy.port, method: 'GET', path: target, headers: { Host: u.host, Connection: 'close' }, timeout: 15000 }, (res) => {
      let body = ''; res.on('data', (d) => body += d); res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('proxy request timed out')));
    req.end();
  });
}

(async () => {
  const bin = pickBinary();
  const port = await freePort();
  const originPort = await freePort();
  const appdata = path.join(os.tmpdir(), 'dkproxy-server-smoke-' + process.pid);
  fs.rmSync(appdata, { recursive: true, force: true });
  fs.mkdirSync(path.join(appdata, 'projects'), { recursive: true });

  const origin = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('server-mode origin got ' + req.method + ' ' + req.url); });
  await new Promise((r) => origin.listen(originPort, '127.0.0.1', r));

  let out = '';
  const child = spawn(bin, ['--server', '127.0.0.1', '--port', String(port)], { env: { ...process.env, APPDATA: appdata }, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (d) => { out += String(d); });
  child.stderr.on('data', (d) => { out += String(d); });
  const exited = new Promise((r) => child.on('exit', (code) => r(code)));
  let browser;
  try {
    // 1. the server answers on the requested port, with the banner naming the URL to open
    let up = false;
    for (let i = 0; i < 60; i++) {
      const h = await get(`http://127.0.0.1:${port}/health`);
      if (h.status === 200) { up = true; break; }
      await new Promise((r) => setTimeout(r, 500));
    }
    if (!up) throw new Error('server never answered /health on ' + port + '\n' + out.slice(0, 600));
    const wantUrl = `open http://127.0.0.1:${port}/?startup=1`;
    if (!out.includes(wantUrl)) throw new Error('banner missing "' + wantUrl + '":\n' + out.slice(0, 400));
    const index = await get(`http://127.0.0.1:${port}/`);
    if (index.status !== 200 || !/<title>dkproxy<\/title>/.test(index.body)) throw new Error('root did not serve the embedded UI (status ' + index.status + ')');
    const noWindow = !/chromium|--app=http/i.test(out);
    step('serverUp', { bin: path.basename(bin), port, health: 200, index: index.status, banner: wantUrl, noChromiumWindow: noWindow });
    if (!noWindow) throw new Error('server mode launched a browser window');

    // 2. the browser starts work through the startup chooser, as a user would
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
    dlg.install(page);
    page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); });
    page.on('console', (m) => { if (m.type() === 'error') results.errors.push('console: ' + m.text()); });
    await page.goto(`http://127.0.0.1:${port}/?startup=1`, { waitUntil: 'networkidle' });
    await page.waitForSelector('#startup-overlay', { timeout: 15000 });
    const chooser = await page.locator('#startup-overlay').innerText();
    for (const label of ['Temporary project in memory', 'New project on disk', 'Open existing project']) {
      if (!chooser.includes(label)) throw new Error('startup chooser missing "' + label + '"');
    }
    const projectDir = path.join(appdata, 'projects', 'websmoke');
    await page.locator('#startup-kind-disk').check();
    await page.locator('#startup-location').fill(projectDir);
    await page.locator('#startup-next').click();
    await page.waitForSelector('#startup-overlay', { state: 'detached', timeout: 20000 });
    await page.waitForSelector('#nav-tabs .nav-tab', { timeout: 15000 });
    if (!fs.existsSync(path.join(projectDir, 'dkproxy.db'))) throw new Error('project was not created on disk at ' + projectDir);
    const shell = { project: await page.locator('#project-name').innerText(), tabs: (await page.locator('#nav-tabs .nav-tab').allInnerTexts()).length, proxy: (await page.locator('#proxy-addr-text').innerText()).trim(), file: 'dkproxy.db' };
    step('startupChooserToProject', shell);

    // 3. the proxy engine behind the browser UI is live and logs traffic
    const [proxyHost, proxyPortStr] = shell.proxy.split(':');
    const proxy = { host: proxyHost || '127.0.0.1', port: Number(proxyPortStr || 18080) };
    if ((await page.locator('#proxy-state').innerText()).includes('not listening')) throw new Error('proxy listener is not running in server mode');
    const viaProxy = await sendViaProxy(proxy, `http://127.0.0.1:${originPort}/srv-mode?x=1`);
    if (viaProxy.status !== 200 || !/server-mode origin got GET \/srv-mode\?x=1/.test(viaProxy.body)) throw new Error('proxy request failed: ' + JSON.stringify(viaProxy));
    await page.locator('#nav-tabs .nav-tab[data-tab="proxy"]').click();
    await page.waitForTimeout(400);
    const sub = page.locator('.subtab[data-sub="history"]');
    if (await sub.count()) { await sub.first().click(); }
    await page.waitForFunction(() => document.body.innerText.includes('/srv-mode?x=1'), null, { timeout: 15000 }).catch(() => {});
    const rows = await page.evaluate(() => document.body.innerText.includes('/srv-mode?x=1'));
    step('proxyThroughBrowserUi', { proxy: shell.proxy, origin: viaProxy.status, captured: rows });
    if (!rows) throw new Error('proxied request did not appear in the browser UI history');

    // 4. a second tab on the same server sees the same project (multi-client, no extra process)
    const page2 = await browser.newPage({ viewport: { width: 1300, height: 900 } });
    await page2.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'networkidle' });
    await page2.waitForSelector('#nav-tabs .nav-tab', { timeout: 15000 });
    const shared = { project: await page2.locator('#project-name').innerText(), proxy: (await page2.locator('#proxy-addr-text').innerText()).trim() };
    step('secondBrowserTab', shared);
    if (shared.project !== shell.project) throw new Error('second tab shows a different project: ' + shared.project);
    await page2.close();


    // ---- R79 P28: recents capped at 2, typed paths, in-app path prompt instead of OS dialogs ----
    const startupUrl = `http://127.0.0.1:${port}/?startup=1`;
    for (const name of ['p2', 'p3']) {
      await page.goto(startupUrl, { waitUntil: 'networkidle' });
      await page.waitForSelector('#startup-overlay', { timeout: 15000 });
      await page.locator('#startup-kind-disk').check();
      const prefilled = await page.locator('#startup-location').inputValue();
      if (!prefilled) throw new Error('the new-project Location field is not prefilled with a default folder');
      await page.locator('#startup-location').fill(path.join(appdata, 'projects', name));
      await page.locator('#startup-next').click();
      await page.waitForSelector('#startup-overlay', { state: 'detached', timeout: 20000 });
    }
    step('threeProjectsCreated', { current: await page.locator('#project-name').innerText(), prefilledLocation: true });

    // the recent list shows only the 2 most recent (3 exist now), with a note naming the total
    await page.goto(startupUrl, { waitUntil: 'networkidle' });
    await page.waitForSelector('#startup-overlay', { timeout: 15000 });
    const recentRows = await page.locator('#startup-recent tbody tr').count();
    const recentNames = await page.locator('#startup-recent tbody tr td:first-child').allInnerTexts();
    const note = await page.locator('#startup-recent-note').innerText().catch(() => '');
    step('recentsCapped', { rows: recentRows, names: recentNames, note });
    if (recentRows !== 2) throw new Error('recent projects list shows ' + recentRows + ' rows, want 2');
    if (!/Showing the 2 most recent of \d+/.test(note)) throw new Error('missing the "2 most recent of N" note: ' + note);
    if (recentNames.some((n) => /^websmoke/.test(n))) throw new Error('the oldest project is still listed: ' + recentNames.join(','));

    // opening an existing project folder by typing its path (there is no OS folder picker here)
    await page.locator('#startup-kind-existing').check();
    await page.locator('#startup-existing-path').fill(projectDir);
    await page.locator('#startup-next').click();
    await page.waitForSelector('#startup-overlay', { state: 'detached', timeout: 20000 });
    // The overlay hides a moment before the opened project's name lands in the top bar (the open is
    // asynchronous under load) — wait for the name instead of sampling it once.
    await page.waitForFunction((want) => (document.querySelector('#project-name')?.textContent || '').trim() === want, 'websmoke', { timeout: 8000 }).catch(() => {});
    const reopened = await page.locator('#project-name').innerText();
    step('openExistingByTypedPath', { project: reopened });
    if (reopened !== 'websmoke') throw new Error('typed-path open landed on ' + reopened);

    // Browse… with no OS dialogs asks for the path in-app rather than failing
    await page.goto(startupUrl, { waitUntil: 'networkidle' });
    await page.waitForSelector('#startup-overlay', { timeout: 15000 });
    await page.locator('#startup-kind-disk').check();
    const promptedDir = path.join(appdata, 'projects', 'typed-by-prompt');
    await dlg.plan(page, { accept: true, value: promptedDir });
    await page.locator('#startup-browse').click();
    await page.waitForFunction((want) => (document.querySelector('#startup-location') || {}).value === want, promptedDir, { timeout: 8000 });
    const locAfterPrompt = await page.locator('#startup-location').inputValue();
    await page.locator('#startup-cancel').click();
    step('browseFallsBackToInAppPrompt', { location: locAfterPrompt });
    if (locAfterPrompt !== promptedDir) throw new Error('Browse… prompt did not set the location: ' + locAfterPrompt);

    // the Project menu: same 2-row cap, and "Open existing project folder…" asks for the path
    await page.locator('#project-btn').click();
    await page.waitForSelector('#project-menu', { timeout: 8000 });
    const menuRows = await page.locator('#project-menu .project-item').count();
    await dlg.plan(page, { accept: true, value: path.join(appdata, 'projects', 'p2') });
    await page.locator('#btn-open-project-dialog').click();
    await page.waitForFunction(() => (document.querySelector('#project-name') || {}).textContent === 'p2', null, { timeout: 15000 });
    const switched = await page.locator('#project-name').innerText();
    step('projectMenuInServerMode', { recentRows: menuRows, opened: switched });
    if (menuRows !== 2) throw new Error('project menu lists ' + menuRows + ' recents, want 2');
    if (switched !== 'p2') throw new Error('menu open landed on ' + switched);

    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.slice(0, 3).join(' | '));
    console.log('SERVER MODE SMOKE PASSED');
  } catch (e) {
    fail('serverModeSmoke', e);
    process.exitCode = 1;
  } finally {
    if (browser) await browser.close().catch(() => {});
    child.kill();
    await Promise.race([exited, new Promise((r) => setTimeout(r, 4000))]);
    origin.close();
    fs.rmSync(appdata, { recursive: true, force: true });
  }
})();
