// R79 P77 smoke — the Agents (MCP) registry is GLOBAL to the dkproxy install.
//
// Before this, agents, their bearer tokens and the MCP port lived in the project database, so the
// agent's MCP config (url + "Authorization: Bearer <token>") stopped working the moment another
// project was opened — it had to be redone for every new project and the server started again.
// Now one registry at <config dir>/dkproxy/agents.db serves every project and the server starts
// itself when a project opens.
//
// What is measured here:
//   1. A freshly opened project shows the shared-registry note with the agents.db path.
//   2. The MCP server is running without anyone clicking "Start server" (auto-start on open).
//   3. An agent created in this project lands in <config dir>/dkproxy/agents.db — and the project
//      database holds 0 agent rows (the registry is not per project).
//   4. Its token authenticates and reports THIS project through tools/call dkproxy_status.
//   5. Opening a NEW project from the project menu keeps the agent listed, the server up on the
//      same port and the token working — dkproxy_status now names the new project.
//   6. Reopening the FIRST project from the Recent list does the same again (R79 P79: an agent
//      created in the browser in server mode works in every project opened after it).
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __dlg = require('./lib/app-dialog.cjs');
const fs = require('fs');
const path = require('path');
const http = require('http');
const { DatabaseSync } = require('node:sqlite');

const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
function appDataDir() {
  const base = process.env.APPDATA || (process.env.HOME ? path.join(process.env.HOME, 'AppData', 'Roaming') : '');
  if (!base) throw new Error('APPDATA is not set — the smoke needs it to find the config directory');
  return base;
}
function mcp(port, token, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, path: '/mcp', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), ...(token ? { Authorization: 'Bearer ' + token } : {}) } }, (res) => {
      let b = ''; res.on('data', (d) => b += d); res.on('end', () => { let j = null; try { j = JSON.parse(b); } catch (_) {} resolve({ status: res.statusCode, body: b, json: j }); });
    });
    req.on('error', reject); req.setTimeout(8000, () => req.destroy(new Error('timeout'))); req.end(data);
  });
}

// statusProject calls dkproxy_status with the agent token and returns the project it reports.
async function statusProject(port, token) {
  const call = await mcp(port, token, { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'dkproxy_status', arguments: {} } });
  if (call.status !== 200) throw new Error('tools/call failed: ' + call.status + ' ' + call.body.slice(0, 160));
  const txt = (call.json && call.json.result && call.json.result.content && call.json.result.content[0] && call.json.result.content[0].text) || '';
  const h = JSON.parse(txt).health;
  return h && h.projectName;
}
async function openNewProject(page, name) {
  await page.locator('#project-btn').click();
  await page.waitForSelector('#new-project-name', { timeout: 6000 });
  await page.locator('#new-project-name').fill(name);
  await page.locator('#btn-new-project').click();
  await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, name, { timeout: 15000 });
  await page.waitForTimeout(700);
}

(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  await __dlg.install(page, { accept: true });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'agglob-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 15000 });
    await page.waitForTimeout(700);

    // ---- 1. shared-registry note ----
    await page.locator('#nav-tabs .nav-tab[data-tab="agents"]').click();
    await page.waitForSelector('#agents-wrap', { timeout: 10000 });
    await page.waitForSelector('#agents-global-note', { timeout: 10000 });
    const note = ((await page.locator('#agents-global-note').innerText()) || '').replace(/\s+/g, ' ').trim();
    const cfgDir = appDataDir();
    if (!/Shared by every project/.test(note)) throw new Error('note does not say the registry is shared: ' + note.slice(0, 120));
    if (!note.includes(String(path.join(cfgDir, 'dkproxy', 'agents.db')))) throw new Error('note does not name ' + path.join(cfgDir, 'dkproxy', 'agents.db') + ': ' + note.slice(0, 200));
    if (!/starts automatically/.test(note)) throw new Error('note does not mention auto-start: ' + note.slice(0, 200));
    step('registryNote', { text: note.slice(0, 150) });

    // ---- 2. the MCP server came up with the project (auto-start, no click) ----
    const state = ((await page.locator('.agents-server-state').innerText()) || '').replace(/\s+/g, ' ').trim();
    if (!/MCP server (running|listening)/.test(state)) throw new Error('MCP server was not auto-started for the new project: ' + state);
    // The endpoint is printed in the server-state line whether or not an agent exists yet; the
    // selected agent's detail panel (.agents-endpoint) shows the same URL once one is created.
    const sm = /(http:\/\/[^\s]+\/mcp)/.exec(state);
    if (!sm) throw new Error('no endpoint in the server state: ' + state);
    const endpoint = sm[1];
    const m = /^http:\/\/([^/]+)\/mcp$/.exec(endpoint);
    if (!m) throw new Error('bad endpoint text: ' + endpoint);
    const mport = parseInt((m[1].split(':')[1] || '80'), 10);
    step('autoStart', { state: state.slice(0, 90), endpoint, port: mport });

    // ---- 3. create an agent, then look where it was stored ----
    const agentName = 'GlobalProbe-' + Date.now();
    if (await page.locator('#ag-connect-first').count()) {
      await page.locator('#ag-connect-first').click();
    } else {
      await page.locator('#ag-add-open').click();
    }
    await page.waitForSelector('#ag-new-name', { timeout: 6000 });
    await page.locator('#ag-new-name').fill(agentName);
    await page.locator('#ag-create-submit').click();
    await page.waitForSelector('#ag-token-banner', { timeout: 10000 });
    const token = ((await page.locator('#ag-token-value').innerText()) || '').trim();
    if (token.length !== 48) throw new Error('unexpected token length ' + token.length);

    const regPath = path.join(cfgDir, 'dkproxy', 'agents.db');
    if (!fs.existsSync(regPath)) throw new Error('registry file missing: ' + regPath);
    const reg = new DatabaseSync(regPath, { readOnly: true });
    const inReg = reg.prepare('SELECT id,name,token_hint FROM agents WHERE token_hint=?').all(token.slice(-4));
    const regCount = reg.prepare('SELECT COUNT(*) AS c FROM agents').get().c;
    reg.close();
    if (!inReg.some((r) => r.name === agentName)) throw new Error('agent not in the global registry: ' + JSON.stringify(inReg));
    step('storedInRegistry', { registry: regPath, agentsInRegistry: regCount, row: inReg[0] });

    const projDb = path.join(cfgDir, 'dkproxy', 'projects', projectName, 'dkproxy.db');
    if (!fs.existsSync(projDb)) throw new Error('project database missing: ' + projDb);
    const pdb = new DatabaseSync(projDb, { readOnly: true });
    const projAgents = pdb.prepare('SELECT COUNT(*) AS c FROM agents').get().c;
    pdb.close();
    if (projAgents !== 0) throw new Error('project database still stores ' + projAgents + ' agent row(s)');
    step('notInProjectDb', { projectDb: projDb, agentRows: projAgents });

    // ---- 4. the token authenticates and reports this project ----
    const init = await mcp(mport, token, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'agents-global-smoke', version: '1' } } });
    if (init.status !== 200) throw new Error('initialize failed: ' + init.status + ' ' + init.body.slice(0, 160));
    const call = await mcp(mport, token, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'dkproxy_status', arguments: {} } });
    if (call.status !== 200) throw new Error('tools/call failed: ' + call.status + ' ' + call.body.slice(0, 160));
    const txt = (call.json && call.json.result && call.json.result.content && call.json.result.content[0] && call.json.result.content[0].text) || '';
    let health = null; try { health = JSON.parse(txt).health; } catch (_) {}
    if (!health || health.projectName !== projectName) throw new Error('dkproxy_status did not report this project: ' + txt.slice(0, 200));
    step('tokenWorksOnThisProject', { projectName: health.projectName, status: health.status, version: health.version });

    // ---- 5. open a NEW project: the same agent + endpoint follow the switch ----
    const second = 'agglob2-' + Date.now();
    await openNewProject(page, second);
    await page.locator('#nav-tabs .nav-tab[data-tab="agents"]').click();
    await page.waitForSelector('#agents-wrap', { timeout: 10000 });
    await page.waitForTimeout(800);
    const listedSecond = await page.locator('.agent-card-top b').allInnerTexts();
    if (!listedSecond.includes(agentName)) throw new Error('agent not listed in the new project: ' + JSON.stringify(listedSecond));
    const stateSecond = ((await page.locator('.agents-server-state').innerText()) || '').replace(/\s+/g, ' ').trim();
    if (!/MCP server (running|listening)/.test(stateSecond)) throw new Error('MCP server down in the new project: ' + stateSecond);
    const projSecond = await statusProject(mport, token);
    if (projSecond !== second) throw new Error('dkproxy_status reported ' + projSecond + ' instead of ' + second);
    step('followsNewProject', { project: second, listed: listedSecond, state: stateSecond.slice(0, 60), toolProject: projSecond });

    // ---- 6. reopen the FIRST project from the Recent list: still the same agent + token ----
    await page.locator('#project-btn').click();
    await page.waitForSelector('.project-item', { timeout: 6000 });
    const first = page.locator('.project-item').filter({ hasText: projectName }).first();
    if (!(await first.count())) throw new Error('first project is not in the Recent list');
    await first.click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 15000 });
    await page.waitForTimeout(700);
    await page.locator('#nav-tabs .nav-tab[data-tab="agents"]').click();
    await page.waitForSelector('#agents-wrap', { timeout: 10000 });
    await page.waitForTimeout(800);
    const listedBack = await page.locator('.agent-card-top b').allInnerTexts();
    if (!listedBack.includes(agentName)) throw new Error('agent not listed after reopening: ' + JSON.stringify(listedBack));
    const projBack = await statusProject(mport, token);
    if (projBack !== projectName) throw new Error('dkproxy_status reported ' + projBack + ' instead of ' + projectName);
    step('followsReopenedProject', { project: projectName, listed: listedBack, toolProject: projBack });

    await page.screenshot({ path: path.join(SHOT_DIR, 'p77-agents-global.png') });
    results.ok = results.errors.length === 0;
    console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, steps: Object.keys(results.steps), errors: results.errors }));
    if (!results.ok) process.exitCode = 1;
  } catch (e) {
    results.ok = false;
    results.errors.push(String(e && e.stack || e));
    console.log('RESULT_JSON=' + JSON.stringify({ ok: false, steps: Object.keys(results.steps), errors: results.errors }));
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
})();
