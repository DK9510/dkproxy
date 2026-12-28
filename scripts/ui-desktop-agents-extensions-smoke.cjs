// Agents (MCP) + Extensions smoke (full-clone round): create agent + one-time token, start MCP
// server, real JSON-RPC initialize/tools/list/tools/call over HTTP, per-agent tool permissions
// tools, stop server; Extensions library create/edit/enable/delete + extension points;
// Discover and Collaborator tabs restored and reachable.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __dlg = require('./lib/app-dialog.cjs'); // R79 P10 in-app dialogs
const http = require('http');
const net = require('net');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('âœ“ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(250); }
function freePort() { return new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); }); }
function mcp(port, token, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, path: '/mcp', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), ...(token ? { Authorization: 'Bearer ' + token } : {}) }, timeout: 8000 }, (res) => {
      let b = ''; res.on('data', (d) => b += d); res.on('end', () => { let j = null; try { j = JSON.parse(b); } catch (_) {} resolve({ status: res.statusCode, body: b, json: j }); });
    });
    req.on('error', reject); req.setTimeout(8000, () => req.destroy(new Error('timeout'))); req.end(data);
  });
}
function toolText(resp) { const c = resp && resp.json && resp.json.result && resp.json.result.content; return c && c.length ? c[0].text : ''; }
(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  await __dlg.install(page);
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'agents-ext-' + Date.now();
  let port = 0;
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(600);

    // ---- restored tabs: Collaborator + Discover reachable ----
    await nav(page, 'collaborator');
    await page.waitForSelector('#collaborator-wrap, .collab-wrap', { timeout: 8000 });
    if (!(await page.locator('#view').innerText()).includes('Collaborator')) throw new Error('Collaborator view not restored');
    await nav(page, 'discover');
    await page.waitForSelector('.os-hero', { timeout: 8000 });
    const disc = (await page.locator('.os-hero').innerText()).replace(/\s+/g, ' ');
    if (!disc.includes('Every request')) throw new Error('Discover hero not restored: ' + disc.slice(0, 120));
    if (!(await page.locator('.os-cards').innerText()).includes('Agents')) throw new Error('Discover cards missing Agents');
    step('restoredTabs', { collaborator: true, discoverHero: disc.slice(0, 70) });

    // ---- Agents: empty state â†’ create agent ----
    await nav(page, 'agents');
    await page.waitForSelector('#agents-wrap', { timeout: 8000 });
    await page.waitForSelector('#ag-connect-first', { timeout: 8000 });
    if (!(await page.locator('.agents-head h1').innerText()).includes('Agents')) throw new Error('Agents heading missing');
    // A previous smoke run may have left the app-level MCP server running: stop it first.
    if ((await page.locator('.agents-server-state').innerText()).includes('running')) {
      await page.locator('#ag-server-toggle').click();
      await page.waitForFunction(() => document.querySelector('#ag-server-toggle')?.innerText === 'Start server', null, { timeout: 8000 });
    }
    if (!(await page.locator('.agents-bar').innerText()).includes('MCP server stopped')) throw new Error('Server should start stopped');
    await page.screenshot({ path: path.join(SHOT_DIR, '72-agents-empty.png') });
    await page.locator('#ag-connect-first').click();
    await page.waitForSelector('#ag-new-name', { timeout: 5000 });
    await page.locator('#ag-new-name').fill('Claude Code');
    await page.locator('#ag-create-submit').click();
    await page.waitForSelector('#ag-token-banner', { timeout: 8000 });
    const token = (await page.locator('#ag-token-value').innerText()).trim();
    if (token.length !== 48) throw new Error('agent token should be 48 hex chars, got ' + token.length);
    if (await page.locator('.agent-card').count() !== 1) throw new Error('agent card missing');
    if (!(await page.locator('.agents-token').innerText()).includes('shown only once')) throw new Error('token banner missing one-time notice');
    step('agentCreated', { tokenLen: token.length, agent: 'Claude Code' });

    // ---- start MCP server on a free port via the UI ----
    port = await freePort();
    await page.locator('#ag-port').fill(String(port));
    await page.locator('#ag-server-toggle').click();
    await page.waitForFunction((p) => (document.querySelector('.agents-server-state')?.innerText || '').includes('127.0.0.1:' + p), port, { timeout: 8000 });
    if (await page.locator('#ag-server-toggle').innerText() !== 'Stop server') throw new Error('Start server button state wrong');
    if ((await page.locator('#ag-bind').inputValue()) !== '127.0.0.1') throw new Error('default MCP bind should be 127.0.0.1');
    if (!(await page.locator('.agents-server-state').innerText()).includes('127.0.0.1:' + port)) throw new Error('loopback state text missing');
    const endpoint = (await page.locator('.agents-endpoint').innerText()).trim();
    if (endpoint !== `http://127.0.0.1:${port}/mcp`) throw new Error('endpoint wrong: ' + endpoint);

    // ---- real MCP JSON-RPC over HTTP ----
    const init = await mcp(port, token, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', clientInfo: { name: 'smoke' } } });
    if (init.status !== 200 || init.json?.result?.serverInfo?.name !== 'dkproxy') throw new Error('initialize failed: ' + init.status + ' ' + init.body.slice(0, 200));
    const list = await mcp(port, token, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const tools = list.json?.result?.tools || [];
    const TOOL_TOTAL = 40; // R79 P18: 10 original + 25 history/Repeater/Intruder/Collaborator tools, R79 P24: +1 Param Miner (R79 P23 removed the crawl tool), R79 P41: +4 (delete_repeater_tab, send_raw, list_ws_messages, get_ws_message)
    for (const want of ['dkproxy_status', 'dkproxy_decode', 'dkproxy_search_flows', 'dkproxy_global_search', 'dkproxy_list_repeater_tabs', 'dkproxy_save_intruder_attack', 'dkproxy_run_intruder', 'dkproxy_get_intruder_run', 'dkproxy_collab_generate', 'dkproxy_collab_interactions', 'dkproxy_get_flow_body', 'dkproxy_delete_repeater_tab', 'dkproxy_send_raw', 'dkproxy_list_ws_messages', 'dkproxy_get_ws_message']) {
      if (!tools.some((t) => t.name === want)) throw new Error('tools/list is missing ' + want + ': ' + JSON.stringify(tools.map((t) => t.name)));
    }
    if (tools.length !== TOOL_TOTAL) throw new Error('tools/list should hold ' + TOOL_TOTAL + ' tools, got ' + tools.length + ': ' + JSON.stringify(tools.map((t) => t.name)));
    const stCall = await mcp(port, token, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'dkproxy_status', arguments: {} } });
    const stText = toolText(stCall);
    if (stCall.json?.result?.isError !== false || !stText.includes('"project"') || !stText.includes('"flows"')) throw new Error('status tool failed: ' + stText.slice(0, 200));
    const decCall = await mcp(port, token, { jsonrpc: '2.0', id: 30, method: 'tools/call', params: { name: 'dkproxy_decode', arguments: { input: 'aGVsbG8gYWdlbnQ=' } } });
    const decText = toolText(decCall);
    if (decCall.json?.result?.isError !== false || !decText.includes('hello agent')) throw new Error('decode tool failed: ' + decText.slice(0, 200));
    // ---- R79 P41: raw send, repository history search, tab delete, WebSocket history over MCP ----
    const rawTarget = http.createServer((req, res) => {
      let body = ''; req.on('data', (d) => body += d);
      req.on('end', () => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ dups: req.headers['x-dup'] || [], lower: req.headers['x-lower'] || '', body })); });
    });
    const rawPort = await freePort();
    await new Promise((r) => rawTarget.listen(rawPort, '127.0.0.1', r));
    try {
      const mcall = async (name, args) => {
        const r = await mcp(port, token, { jsonrpc: '2.0', id: 40, method: 'tools/call', params: { name, arguments: args || {} } });
        return { isErr: r.json?.result?.isError, text: toolText(r) };
      };
      const tabRes = await mcall('dkproxy_save_repeater_tab', { title: 'p41 tab', url: 'http://127.0.0.1:' + rawPort + '/p41', method: 'GET' });
      if (tabRes.isErr || !tabRes.text.includes('"saved": true')) throw new Error('p41 save_repeater_tab failed: ' + tabRes.text.slice(0, 200));
      const p41Tab = JSON.parse(tabRes.text).tab.id;
      const rawReq = 'POST /raw-p41 HTTP/1.1\r\nHost: 127.0.0.1:' + rawPort + '\r\nX-Dup: one\r\nX-Dup: two\r\nx-lower: keep\r\nContent-Length: 6\r\n\r\nrawp41';
      const rawRes = await mcall('dkproxy_send_raw', { raw: rawReq, tabId: p41Tab, note: 'p41 raw note' });
      if (rawRes.isErr || !rawRes.text.includes('"status": 200') || !rawRes.text.includes('one') || !rawRes.text.includes('two') || !rawRes.text.includes('rawp41')) throw new Error('p41 send_raw wrong: ' + rawRes.text.slice(0, 300));
      const histRes = await mcall('dkproxy_repeater_history', { query: 'raw-p41' });
      if (histRes.isErr || !histRes.text.includes('"count": 1') || !histRes.text.includes('raw-p41')) throw new Error('p41 repeater_history query wrong: ' + histRes.text.slice(0, 300));
      const delRes = await mcall('dkproxy_delete_repeater_tab', { id: p41Tab });
      if (delRes.isErr || !delRes.text.includes('"deleted": true')) throw new Error('p41 delete_repeater_tab wrong: ' + delRes.text.slice(0, 200));
      const listedTabs = await mcall('dkproxy_list_repeater_tabs', { query: 'p41 tab' });
      if (listedTabs.isErr || !listedTabs.text.includes('"count": 0')) throw new Error('p41 deleted tab still listed: ' + listedTabs.text.slice(0, 200));
      const wsRes = await mcall('dkproxy_list_ws_messages', { limit: 5 });
      if (wsRes.isErr || !wsRes.text.includes('"total"')) throw new Error('p41 list_ws_messages wrong: ' + wsRes.text.slice(0, 200));
      const wsGet = await mcall('dkproxy_get_ws_message', { id: 999999 });
      if (wsGet.isErr !== true) throw new Error('p41 get_ws_message unknown id should be an error: ' + wsGet.text.slice(0, 200));
      step('mcpP41Tools', { raw: true, history: true, deleteTab: true, wsList: true });
    } finally { rawTarget.close(); }
    const noAuth = await mcp(port, '', { jsonrpc: '2.0', id: 4, method: 'tools/list' });
    if (noAuth.status !== 401) throw new Error('unauthenticated MCP call should be 401, got ' + noAuth.status);
    const badToken = await mcp(port, 'deadbeef', { jsonrpc: '2.0', id: 5, method: 'tools/list' });
    if (badToken.status !== 401) throw new Error('bad token should be 401, got ' + badToken.status);
    step('mcpServer', { port, serverInfo: 'dkproxy', tools: tools.map((t) => t.name), statusOk: true, unauthStatus: noAuth.status });

    // ---- per-agent tool permissions (R16): deny decode via the UI, verified over MCP ----
    await page.waitForSelector('#agents-body .ag-tool-cb', { timeout: 8000 });
    await page.locator('#agents-body .ag-tool-cb[data-tool="dkproxy_decode"]').uncheck();
    await page.waitForFunction(() => /39 of 40 allowed/.test(document.querySelector('#ag-perm-summary')?.textContent || ''), null, { timeout: 8000 });
    const limited = await mcp(port, token, { jsonrpc: '2.0', id: 31, method: 'tools/list' });
    const limitedNames = (limited.json?.result?.tools || []).map((t) => t.name);
    if (limitedNames.length !== TOOL_TOTAL - 1 || limitedNames.includes('dkproxy_decode') || !limitedNames.includes('dkproxy_status')) throw new Error('restricted tools/list wrong: ' + JSON.stringify(limitedNames));
    const denied = await mcp(port, token, { jsonrpc: '2.0', id: 32, method: 'tools/call', params: { name: 'dkproxy_decode', arguments: { input: 'aGVsbG8=' } } });
    if (denied.json?.result?.isError !== true || !toolText(denied).includes('not permitted')) throw new Error('restricted tool should be denied: ' + denied.body.slice(0, 200));
    const allowedAfter = await mcp(port, token, { jsonrpc: '2.0', id: 33, method: 'tools/call', params: { name: 'dkproxy_status', arguments: {} } });
    if (allowedAfter.json?.result?.isError !== false) throw new Error('allowed tool should still work: ' + allowedAfter.body.slice(0, 200));
    await page.locator('#ag-allow-all').check();
    await page.waitForFunction(() => /all tools allowed/.test(document.querySelector('#ag-perm-summary')?.textContent || ''), null, { timeout: 8000 });
    const restored = await mcp(port, token, { jsonrpc: '2.0', id: 34, method: 'tools/list' });
    if ((restored.json?.result?.tools || []).length !== TOOL_TOTAL) throw new Error('allow-all should restore ' + TOOL_TOTAL + ' tools, got ' + JSON.stringify((restored.json?.result?.tools || []).map((t) => t.name)));
    step('toolPermissions', { limited: limitedNames.length, denied: true, restored: TOOL_TOTAL });

    // ---- approval prompts (R17): turn on, call in background, approve/deny in the UI ----
    await page.locator('#ag-approval').check();
    await page.waitForTimeout(500);
    const waitApproval = async (text) => {
      await page.waitForSelector('#ag-approvals .agent-approval', { timeout: 12000 });
      const t = (await page.locator('#ag-approvals').innerText()).replace(/\s+/g, ' ');
      if (!t.includes(text)) throw new Error('approval banner wrong: ' + t.slice(0, 200));
    };
    const pendingOk = mcp(port, token, { jsonrpc: '2.0', id: 35, method: 'tools/call', params: { name: 'dkproxy_status', arguments: {} } });
    await waitApproval('dkproxy_status');
    await page.locator('#ag-approvals .ag-approval-approve').first().click();
    const approvedRes = await pendingOk;
    if (approvedRes.json?.result?.isError !== false || !toolText(approvedRes).includes('"project"')) throw new Error('approved call failed: ' + approvedRes.body.slice(0, 200));
    await page.waitForFunction(() => !document.querySelector('#ag-approvals .agent-approval'), null, { timeout: 10000 });
    const pendingDeny = mcp(port, token, { jsonrpc: '2.0', id: 36, method: 'tools/call', params: { name: 'dkproxy_decode', arguments: { input: 'aGVsbG8=' } } });
    await waitApproval('dkproxy_decode');
    await page.locator('#ag-approvals .ag-approval-deny').first().click();
    const deniedRes = await pendingDeny;
    if (deniedRes.json?.result?.isError !== true || !toolText(deniedRes).toLowerCase().includes('denied')) throw new Error('denied call should be isError: ' + deniedRes.body.slice(0, 200));
    await page.waitForFunction(() => !document.querySelector('#ag-approvals .agent-approval'), null, { timeout: 10000 });
    await page.locator('#ag-approval').uncheck();
    await page.waitForTimeout(500);
    step('approvalPrompts', { approved: true, denied: true });

    // ---- reload tab to see calls; pause blocks the next call ----
    await nav(page, 'dashboard');
    await nav(page, 'agents');
    await page.waitForSelector('#ag-calls-table tbody tr', { timeout: 8000 });
    const callRows = await page.locator('#ag-calls-table tbody tr').count();
    const callsText = (await page.locator('#ag-calls-table').innerText()).replace(/\s+/g, ' ');
    if (!callsText.includes('dkproxy_status') || callRows < 1) throw new Error('call record wrong: ' + callsText.slice(0, 200));
    if (!(await page.locator('.agent-card-meta').innerText()).includes('call(s)')) throw new Error('agent card call count missing');
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(SHOT_DIR, '73-agents-mcp.png') });
    await page.locator('.ag-pause-box').check();
    await page.waitForTimeout(500);
    const pausedCall = await mcp(port, token, { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'dkproxy_status', arguments: {} } });
    if (pausedCall.json?.result?.isError !== true || !toolText(pausedCall).toLowerCase().includes('paused')) throw new Error('paused agent should block tools: ' + pausedCall.body.slice(0, 200));
    // all-agents pause + unpause
    await page.locator('#ag-all-paused').check();
    await page.waitForTimeout(300);
    if (!(await page.locator('.agents-bar').innerText()).includes('All agents paused')) throw new Error('all-paused label missing');
    await page.locator('#ag-all-paused').uncheck();
    await page.locator('.ag-pause-box').uncheck();
    await page.waitForTimeout(400);
    // stop server
    await page.locator('#ag-server-toggle').click();
    await page.waitForFunction(() => document.querySelector('#ag-server-toggle')?.innerText === 'Start server', null, { timeout: 8000 });
    const down = await mcp(port, token, { jsonrpc: '2.0', id: 7, method: 'tools/list' }).then(() => null).catch(() => 'refused');
    if (down !== 'refused') throw new Error('server still reachable after Stop');
    step('agentPauseAndStop', { callRows, pausedBlocked: true, allPausedToggle: true, stoppedReachable: false });

        // ---- MCP listen on 0.0.0.0 (whole network) ----
        await page.locator('#ag-bind').selectOption('0.0.0.0');
        await page.locator('#ag-port').fill(String(port));
        await page.locator('#ag-server-toggle').click();
        await page.waitForFunction((p) => { const t = document.querySelector('.agents-server-state')?.innerText || ''; return t.includes('all interfaces') && t.includes('0.0.0.0:' + p); }, port, { timeout: 8000 });
        const netState = (await page.locator('.agents-server-state').innerText()).replace(/\s+/g, ' ');
        const netEndpoint = (await page.locator('.agents-endpoint').innerText()).trim();
        if (!/^http:\/\/[^/]+:\d+\/mcp$/.test(netEndpoint)) throw new Error('network endpoint wrong: ' + netEndpoint);
        if (netEndpoint.includes('127.0.0.1:')) throw new Error('0.0.0.0 endpoint should advertise the network URL: ' + netEndpoint);
        const netInit = await mcp(port, token, { jsonrpc: '2.0', id: 31, method: 'initialize', params: { protocolVersion: '2025-03-26', clientInfo: { name: 'smoke-net' } } });
        if (netInit.status !== 200) throw new Error('MCP call failed on 0.0.0.0 listener: ' + netInit.status);
        if (!netState.includes('network URL http://') && !netState.includes('no LAN IPv4')) throw new Error('0.0.0.0 state should show the network URL: ' + netState);
        step('networkBind', { bind: '0.0.0.0', state: netState.slice(0, 140), endpoint: netEndpoint, mcpWorks: true });
        // stop → the chosen bind persists; restart keeps 0.0.0.0 without touching the select
        await page.locator('#ag-server-toggle').click();
        await page.waitForFunction(() => document.querySelector('#ag-server-toggle')?.innerText === 'Start server', null, { timeout: 8000 });
        if ((await page.locator('#ag-bind').inputValue()) !== '0.0.0.0') throw new Error('saved 0.0.0.0 bind not shown after stop');
        await page.locator('#ag-server-toggle').click();
        await page.waitForFunction((p) => (document.querySelector('.agents-server-state')?.innerText || '').includes('0.0.0.0:' + p), port, { timeout: 8000 });
        await page.locator('#ag-server-toggle').click();
        await page.waitForFunction(() => document.querySelector('#ag-server-toggle')?.innerText === 'Start server', null, { timeout: 8000 });

    // ---- Extensions ----
    await nav(page, 'extensions');
    await page.waitForSelector('#ext-wrap', { timeout: 8000 });
    await page.waitForSelector('#ext-new', { timeout: 8000 });
    if (!(await page.locator('.ext-head h1').innerText()).includes('Extensions')) throw new Error('Extensions heading missing');
    const extTabs = await page.locator('#ext-tabs .subtab').allInnerTexts();
    if (extTabs.join('|') !== 'Installed|Store|APIs|Custom scan checks|Script library|Extensions settings') throw new Error('extensions subtabs wrong: ' + extTabs.join('|'));
    await page.locator('#ext-tabs .subtab[data-exttab="apis"]').click();
    await page.waitForSelector('.ext-hook', { timeout: 5000 });
    if (await page.locator('.ext-hook').count() !== 10) throw new Error('extension points should be 10');
    const hooksText = (await page.locator('.ext-hooks').innerText()).replace(/\s+/g, ' ');
    if (!hooksText.includes('onRequest') || !hooksText.includes('scanCheck')) throw new Error('extension hooks text missing');
    await page.locator('#ext-tabs .subtab[data-exttab="installed"]').click();
    await page.waitForSelector('#ext-new', { timeout: 5000 });
    await page.locator('#ext-new').click();
    await page.waitForSelector('#ext-name', { timeout: 5000 });
    await page.locator('#ext-name').fill('Missing security header note');
    await page.locator('#ext-kind').selectOption('check');
    await page.locator('#ext-desc').fill('Custom check definition kept in the project library');
    await page.locator('#ext-body-text').fill('if (!response.headers["x-content-type-options"]) {\n  report("Missing nosniff", "low");\n}');
    await page.locator('#ext-save').click();
    await page.waitForFunction(() => (document.querySelector('.ext-list')?.innerText || '').includes('Missing security header note'), null, { timeout: 8000 });
    if (!(await page.locator('#ext-detail').innerText()).includes('report("Missing nosniff"')) throw new Error('extension detail body missing');
    if (await page.locator('#ext-enable').isChecked() !== true) throw new Error('new extension should be enabled');
    await page.locator('#ext-enable').uncheck();
    await page.waitForFunction(() => (document.querySelector('.ext-item .badge:last-child')?.innerText || '').includes('disabled'), null, { timeout: 6000 });
    await page.locator('#ext-enable').check();
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(SHOT_DIR, '74-extensions.png') });
    // edit
    await page.locator('#ext-edit').click();
    await page.waitForSelector('#ext-desc', { timeout: 5000 });
    await page.locator('#ext-desc').fill('Edited description');
    await page.locator('#ext-save').click();
    await page.waitForFunction(() => (document.querySelector('.ext-detail')?.innerText || '').includes('Edited description'), null, { timeout: 6000 });
    // persistence across reload
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#nav-tabs', { timeout: 12000 });
    await nav(page, 'extensions');
    await page.waitForFunction(() => (document.querySelector('.ext-list')?.innerText || '').includes('Missing security header note'), null, { timeout: 8000 });
    // delete
    await page.locator('.ext-item').first().click();
    await page.locator('#ext-delete').click();
    await page.waitForFunction(() => (document.querySelector('.ext-list')?.innerText || '').includes('No library entries yet'), null, { timeout: 6000 });
    step('extensions', { hooks: 10, created: true, toggled: true, edited: true, persistedAfterReload: true, deleted: true });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('AGENTS/EXTENSIONS SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, '75-agents-ext-failure.png') }); } catch (_) {}
    if (port) { try { await mcp(port, '', { jsonrpc: '2.0', id: 1, method: 'ping' }); } catch (_) {} }
  } finally { await browser.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'agents-extensions-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
