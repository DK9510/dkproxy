// R79 P51 smoke — global settings with per-project overrides (Burp: "Override options for this
// project only") + the Project → Collaborator page.
//
// Measured against the running app:
//   1. every overridable settings page shows the override bar; Network → Connections shows one per
//      section (Timeouts / Upstream proxy servers / SOCKS proxy) and the scope page shows none
//   2. a settings edit is GLOBAL: a brand new project opens with the same value
//   3. ticking "Override options for this project only" keeps the section's edits in this project
//      only — a third project still sees the global value
//   4. unticking drops the project's copy and the global value applies again
//   5. the target scope stays per project even with no override ticked
//   6. the SOCKS proxy section routes traffic: with it on, a proxied request is tunnelled through
//      the SOCKS5 proxy configured there (the mock proxy sees the CONNECT)
//   7. Project → Collaborator: "Use a private Collaborator server" + server location + "Poll over
//      unencrypted HTTP" persist per project, and "Run health check" reports against a local server
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __autosave = require('./lib/settings-autosave.cjs');
const __dlg = require('./lib/app-dialog.cjs');
const fs = require('fs');
const path = require('path');
const net = require('net');
const http = require('http');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }

// ---- a minimal SOCKS5 proxy (no auth) that records every CONNECT target --------------------------
function startSocks() {
  const targets = [];
  const server = net.createServer((c) => {
    let stage = 0;
    let buf = Buffer.alloc(0);
    let upstream = null;
    c.on('error', () => {});
    c.on('data', (chunk) => {
      if (upstream) { upstream.write(chunk); return; }
      buf = Buffer.concat([buf, chunk]);
      if (stage === 0) {
        if (buf.length < 2) return;
        const n = buf[1];
        if (buf.length < 2 + n) return;
        buf = buf.subarray(2 + n);
        c.write(Buffer.from([0x05, 0x00]));
        stage = 1;
      }
      if (stage === 1) {
        if (buf.length < 5) return;
        const atyp = buf[3];
        let hostLen, off;
        if (atyp === 0x01) { hostLen = 4; off = 4; }
        else if (atyp === 0x04) { hostLen = 16; off = 4; }
        else if (atyp === 0x03) { hostLen = buf[4]; off = 5; }
        else { c.destroy(); return; }
        if (buf.length < off + hostLen + 2) return;
        let host;
        if (atyp === 0x03) host = buf.subarray(off, off + hostLen).toString();
        else if (atyp === 0x01) host = Array.from(buf.subarray(off, off + 4)).join('.');
        else host = '::1';
        const port = buf.readUInt16BE(off + hostLen);
        buf = buf.subarray(off + hostLen + 2);
        targets.push(host + ':' + port);
        upstream = net.connect(port, host, () => {
          c.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
          if (buf.length) upstream.write(buf);
        });
        upstream.on('data', (d) => { try { c.write(d); } catch (_) {} });
        upstream.on('close', () => c.destroy());
        upstream.on('error', () => c.destroy());
        stage = 2;
      }
    });
    c.on('close', () => { if (upstream) upstream.destroy(); });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, targets })));
}

function sendViaProxy(proxy, target) {
  return new Promise((resolve, reject) => {
    const u = new URL(target);
    const req = http.request({ host: proxy.host, port: proxy.port, method: 'GET', path: target, headers: { Host: u.host, Connection: 'close' }, timeout: 12000 }, (res) => {
      let b = ''; res.on('data', (d) => b += d); res.on('end', () => resolve({ status: res.statusCode, body: b }));
    });
    req.on('error', reject);
    req.setTimeout(12000, () => req.destroy(new Error('timeout')));
    req.end();
  });
}

(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const originHits = [];
  const origin = http.createServer((req, res) => {
    originHits.push(req.url);
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('p51-origin ' + req.url);
  });
  await new Promise((r) => origin.listen(0, '127.0.0.1', r));
  const oport = origin.address().port;
  const socks = await startSocks();

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
  page.on('dialog', async (d) => { results.errors.push('native dialog: ' + d.message()); try { await d.dismiss(); } catch (_) {} });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  await __dlg.install(page, { accept: true });

  const stamp = Date.now();
  const nameA = 'p51-a-' + stamp, nameB = 'p51-b-' + stamp, nameC = 'p51-c-' + stamp;

  const ensureSettingsTab = async () => {
    if (!(await page.evaluate(() => document.querySelector('#nav-tabs .nav-tab[data-tab="settings"]')?.classList.contains('active')))) {
      await page.locator('#nav-tabs .nav-tab[data-tab="settings"]').click();
      await page.waitForSelector('.settings-side', { timeout: 10000 });
    }
  };
  const gotoPage = async (pg) => {
    await ensureSettingsTab();
    await page.locator(`.settings-side [data-settings-page="${pg}"]`).first().click();
    await page.waitForTimeout(320);
    await page.waitForSelector(`.settings-card.settings-page-${pg}`, { timeout: 8000 });
  };
  const newProject = async (name) => {
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 6000 });
    await page.locator('#new-project-name').fill(name);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, name, { timeout: 15000 });
    await page.waitForTimeout(900);
  };
  // The recent list shows only the 2 newest projects, so switch by folder path: the project menu's
  // "Open existing project folder..." asks for a typed path in server mode (appPrompt card).
  const openProject = async (name) => {
    const dir = path.join(process.env.APPDATA || '', 'dkproxy', 'projects', name);
    await page.locator('#project-btn').click();
    await page.waitForSelector('#project-menu', { timeout: 6000 });
    await __dlg.plan(page, { accept: true, value: dir });
    await page.locator('#btn-open-project-dialog').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, name, { timeout: 15000 });
    await page.waitForTimeout(900);
  };
  const savedSettings = async () => { await __autosave.saved(page); await page.waitForTimeout(260); };
  const proxyAddr = async () => {
    const t = (await page.locator('#proxy-addr-text').innerText()).trim();
    const [h, p] = t.split(':');
    return { host: h || '127.0.0.1', port: Number(p || 8080) };
  };

  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    const startedOn = (await page.locator('#project-name').innerText()).trim();
    await newProject(nameA);

    // ---- 1. override bars exist where the sections are ------------------------------------
    await gotoPage('network-connections');
    const bars = await page.locator('#view .ovr-bar').evaluateAll((els) => els.map((e) => ({ for: e.dataset.ovrFor, on: e.classList.contains('ovr-on'), checked: !!e.querySelector('.ovr-cb')?.checked })));
    const barIds = bars.map((b) => b.for).sort();
    if (JSON.stringify(barIds) !== JSON.stringify(['conn-socks', 'conn-timeouts', 'conn-upstream'])) {
      throw new Error('Connections override bars wrong: ' + JSON.stringify(bars));
    }
    if (bars.some((b) => b.on || b.checked)) throw new Error('override boxes must start unticked: ' + JSON.stringify(bars));
    for (const lp of ['network-dns', 'network-tls', 'proxy', 'project-logging', 'display', 'message-editor']) {
      await gotoPage(lp);
      const n = await page.locator('#view .ovr-bar').count();
      if (n < 1) throw new Error(`no override bar on the ${lp} page`);
    }
    await gotoPage('project-scope');
    if ((await page.locator('#view .ovr-bar').count()) !== 0) throw new Error('the scope page must not offer a project override (scope is always per project)');
    step('overrideBars', { connections: barIds, scopePageless: true });
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79-p51-override-bars.png') });

    // ---- 2. a settings edit is global: a brand new project inherits it --------------------
    await gotoPage('network-connections');
    await page.locator('#set-connect-timeout').fill('51');
    await savedSettings();
    await newProject(nameB);
    await gotoPage('network-connections');
    const timeoutB = await page.locator('#set-connect-timeout').inputValue();
    if (timeoutB !== '51') throw new Error('a new project did not inherit the global connect timeout: ' + timeoutB);
    const rulesB = await page.locator('#net-proxy-rules tbody tr').count();
    if (rulesB !== 0) throw new Error('a new project should have no upstream proxy rules, got ' + rulesB);
    step('globalSettingInherited', { project: nameB, connectTimeout: timeoutB, upstreamRules: rulesB });

    // ---- 3. override the upstream proxy section in project A ------------------------------
    await openProject(nameA);
    await gotoPage('network-connections');
    await page.locator('.ovr-cb[data-ovr-section="conn-upstream"]').check();
    await page.waitForFunction(() => document.querySelector('.ovr-bar[data-ovr-for="conn-upstream"]')?.classList.contains('ovr-on'), null, { timeout: 8000 });
    await page.waitForTimeout(300);
    await page.locator('#net-proxy-add').click();
    await page.waitForTimeout(200);
    const row = page.locator('#net-proxy-rules tbody tr').last();
    await row.locator('.np-dest').fill('*');
    await row.locator('.np-proto').selectOption('http');
    await row.locator('.np-host').fill('10.10.1.8');
    await row.locator('.np-port').fill('6005');
    await savedSettings();
    const rulesA = await page.locator('#net-proxy-rules tbody tr').evaluateAll((rs) => rs.map((r) => ({ host: r.querySelector('.np-host')?.value, port: r.querySelector('.np-port')?.value })));
    if (rulesA.length !== 1 || rulesA[0].host !== '10.10.1.8' || rulesA[0].port !== '6005') throw new Error('the overridden rule was not stored: ' + JSON.stringify(rulesA));
    step('projectOverrideStored', { project: nameA, overrideBarOn: true, rules: rulesA });

    // ---- 4. a third project still sees the global value (no upstream rule) ----------------
    await newProject(nameC);
    await gotoPage('network-connections');
    const rulesC = await page.locator('#net-proxy-rules tbody tr').count();
    if (rulesC !== 0) throw new Error('an overridden section leaked to another project: ' + rulesC + ' rule(s)');
    const timeoutC = await page.locator('#set-connect-timeout').inputValue();
    if (timeoutC !== '51') throw new Error('the global timeout was lost after the override: ' + timeoutC);
    const barsC = await page.locator('#view .ovr-bar').evaluateAll((els) => els.map((e) => ({ for: e.dataset.ovrFor, on: e.classList.contains('ovr-on') })));
    if (barsC.some((b) => b.on)) throw new Error('a new project must not inherit an override flag: ' + JSON.stringify(barsC));
    step('overrideIsolated', { project: nameC, upstreamRules: rulesC, connectTimeout: timeoutC, overrides: barsC.filter((b) => b.on).length });

    // ---- 5. the target scope stays per project -------------------------------------------
    await openProject(nameA);
    await gotoPage('project-scope');
    await page.locator('#set-scope-include').fill('https://a-only.test/*');
    await savedSettings();
    await openProject(nameC);
    await gotoPage('project-scope');
    const scopeC = (await page.locator('#set-scope-include').inputValue()).trim();
    if (scopeC !== '') throw new Error('the scope leaked to another project: ' + JSON.stringify(scopeC));
    await openProject(nameA);
    await gotoPage('project-scope');
    const scopeA = (await page.locator('#set-scope-include').inputValue()).trim();
    if (scopeA !== 'https://a-only.test/*') throw new Error('project A lost its own scope: ' + JSON.stringify(scopeA));
    step('scopeAlwaysPerProject', { projectA: scopeA, projectC: scopeC });

    // ---- 6. unticking reverts to the global value ----------------------------------------
    await gotoPage('network-connections');
    await page.locator('.ovr-cb[data-ovr-section="conn-upstream"]').uncheck();
    await page.waitForFunction(() => !document.querySelector('.ovr-bar[data-ovr-for="conn-upstream"]')?.classList.contains('ovr-on'), null, { timeout: 8000 });
    await page.waitForTimeout(400);
    const rulesAfter = await page.locator('#net-proxy-rules tbody tr').count();
    if (rulesAfter !== 0) throw new Error('unticking the override kept the project rules: ' + rulesAfter);
    step('untickRevertsToGlobal', { upstreamRules: rulesAfter });

    // ---- 7. the SOCKS proxy section routes traffic ----------------------------------------
    await page.locator('#set-socks-on').check();
    await page.locator('#set-socks-host').fill('127.0.0.1');
    await page.locator('#set-socks-port').fill(String(socks.port));
    if (!(await page.locator('#set-socks-dns').isChecked())) await page.locator('#set-socks-dns').check();
    await savedSettings();
    await page.waitForTimeout(400);
    const socksCfg = await page.evaluate(() => ({
      on: document.querySelector('#set-socks-on')?.checked, host: document.querySelector('#set-socks-host')?.value,
      port: document.querySelector('#set-socks-port')?.value, dns: document.querySelector('#set-socks-dns')?.checked,
    }));
    const proxy = await proxyAddr();
    const viaSocks = await sendViaProxy(proxy, `http://127.0.0.1:${oport}/p51-socks`);
    if (viaSocks.status !== 200 || !String(viaSocks.body).includes('p51-socks')) throw new Error('proxied request through the SOCKS section failed: ' + JSON.stringify(viaSocks));
    if (!socks.targets.some((t) => t === `127.0.0.1:${oport}`)) throw new Error('the SOCKS5 proxy did not see the CONNECT target: ' + JSON.stringify(socks.targets));
    step('socksSectionRoutes', { config: socksCfg, socksTargets: socks.targets.slice(0, 3), originHits: originHits.slice(-2) });
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79-p51-socks-section.png') });
    await page.locator('#set-socks-on').uncheck();
    await savedSettings();

    // ---- 8. Project → Collaborator --------------------------------------------------------
    await gotoPage('project-collaborator');
    const navLabel = await page.locator('.settings-side [data-settings-page="project-collaborator"]').innerText();
    if (navLabel.trim() !== 'Collaborator') throw new Error('collaborator page missing from the Project group: ' + navLabel);
    const cfg0 = await page.evaluate(() => ({
      priv: document.querySelector('#collab-use-private')?.checked, loc: document.querySelector('#collab-server-location')?.value,
      http: document.querySelector('#collab-poll-http')?.checked,
      interval: document.querySelector('#collab-poll-interval')?.value,
    }));
    if (cfg0.priv) throw new Error('collaborator page should start on the public server: ' + JSON.stringify(cfg0));
    // a location is required for a private server: ticking the box without one is refused in the
    // page itself (the checkbox reverts, the error says what is missing)
    // (a plain click: the handler reverts the box, so Playwright's check() would report the state
    // never changed)
    await page.locator('#collab-use-private').click();
    await page.waitForFunction(() => /hostname/i.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 8000 });
    const refused = await page.evaluate(() => ({ toast: document.querySelector('#toast')?.textContent || '', priv: document.querySelector('#collab-use-private')?.checked }));
    if (refused.priv) throw new Error('a private server with no location must not stay ticked: ' + JSON.stringify(refused));
    // typing a location selects the private server
    await page.locator('#collab-server-location').fill('x9.to');
    await page.waitForFunction(() => document.querySelector('#collab-use-private')?.checked === true, null, { timeout: 8000 });
    await page.waitForFunction(() => document.body.dataset.settingsDirty === '0', null, { timeout: 8000 });
    await page.waitForTimeout(300);
    await page.locator('#collab-poll-http').check();
    await page.waitForFunction(() => document.body.dataset.settingsDirty === '0', null, { timeout: 8000 });
    await page.waitForTimeout(250);
    await page.locator('#collab-poll-interval').fill('7');
    await page.locator('#collab-poll-interval').press('Tab'); // commits the edit (change event)
    await page.waitForFunction(() => document.body.dataset.settingsDirty === '0', null, { timeout: 8000 });
    await page.waitForTimeout(400);
    const cfg1 = await page.evaluate(() => ({
      priv: document.querySelector('#collab-use-private')?.checked, loc: document.querySelector('#collab-server-location')?.value,
      http: document.querySelector('#collab-poll-http')?.checked, interval: document.querySelector('#collab-poll-interval')?.value,
      text: document.querySelector('.settings-card')?.innerText || '',
    }));
    if (!cfg1.priv || cfg1.loc !== 'x9.to' || !cfg1.http || cfg1.interval !== '7') throw new Error('collaborator settings did not save: ' + JSON.stringify(cfg1));
    if (!cfg1.text.includes('polling.x9.to')) throw new Error('the page should show the derived poll host: ' + cfg1.text.slice(0, 300));
    step('collabPrivateServer', { config: { priv: cfg1.priv, loc: cfg1.loc, pollOverHTTP: cfg1.http, interval: cfg1.interval } });
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79-p51-collaborator.png') });

    // persisted per project: another project is still on the public server
    await openProject(nameB);
    await gotoPage('project-collaborator');
    const cfgB = await page.evaluate(() => ({ priv: document.querySelector('#collab-use-private')?.checked, loc: document.querySelector('#collab-server-location')?.value }));
    if (cfgB.priv || cfgB.loc !== '') throw new Error('the collaborator config leaked to another project: ' + JSON.stringify(cfgB));
    step('collabPerProject', { projectB: cfgB });

    // "Run health check" against a local server (Set the location to a local host:port? the page
    // only takes a hostname, so the check runs against the configured server and reports either
    // way — assert the status line gets a real answer)
    await openProject(nameA);
    await gotoPage('project-collaborator');
    await page.locator('#collab-health-check').click();
    await page.waitForFunction(() => {
      const t = document.querySelector('#collab-health-status')?.textContent || '';
      return t && !/health check/i.test(t);
    }, null, { timeout: 20000 });
    const health = await page.locator('#collab-health-status').innerText();
    if (!/collaborator server|not the collaborator poll api|could not connect|HTTP \d+/i.test(health)) throw new Error('health check reported nothing useful: ' + health);
    step('collabHealthCheck', { status: health.slice(0, 220) });

    // back to the public server
    await page.locator('#collab-use-private').uncheck();
    await page.waitForFunction(() => document.body.dataset.settingsDirty === '0', null, { timeout: 8000 });
    await page.waitForTimeout(400);
    const cfg2 = await page.evaluate(() => ({
      priv: document.querySelector('#collab-use-private')?.checked,
      text: document.querySelector('.settings-card')?.innerText || '',
    }));
    if (cfg2.priv || !cfg2.text.includes('polling.oastify.com')) throw new Error('switching back to the public server did not restore the defaults: ' + JSON.stringify(cfg2).slice(0, 300));
    step('collabBackToPublic', { priv: cfg2.priv });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('P51 SETTINGS SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r79-p51-failure.png') }); } catch (_) {}
  } finally {
    await browser.close(); origin.close(); socks.server.close();
  }
  fs.writeFileSync(path.join(SHOT_DIR, 'r79-p51-settings-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
