// R79 P65 — Java extension importer smoke. Extensions → APIs → "Import a Java extension": pick a
// .java file, Inspect (Go parses the Burp interfaces/callbacks), then Install & enable — the generated
// dkproxy JavaScript extension lands in the Script library and its hooks register, so the "Extension
// tabs (uiTab hooks)" block (which said "No uiTab hook registered") now lists the tab.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19247';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
const tidy = (t) => String(t || '').replace(/\s+/g, ' ').trim();
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(250); }
async function extTab(page, tab) { await page.locator(`#ext-tabs .subtab[data-exttab="${tab}"]`).click(); await page.waitForTimeout(350); }

const JAVA_SRC = `package com.example;

import burp.*;
import java.util.List;

public class DemoExt implements IBurpExtender, IHttpListener, ITab, IScannerCheck {
    public void registerExtenderCallbacks(IBurpExtenderCallbacks callbacks) {
        callbacks.registerHttpListener(this);
        callbacks.addSuiteTab(this);
    }
    public void processHttpMessage(int toolFlag, boolean messageIsRequest, IHttpRequestResponse messageInfo) {
    }
    public String getTabCaption() { return "Demo Tab"; }
    public List<IScanIssue> doPassiveScan(byte[] baseRequest) { return null; }
    public List<IScanIssue> doActiveScan(byte[] baseRequest, IScannerInsertionPoint insertionPoint) { return null; }
    public void extensionUnloaded() { }
}
`;

const MONTOYA_SRC = `package com.example;

import burp.api.montoya.BurpExtension;
import burp.api.montoya.MontoyaApi;
import burp.api.montoya.http.handler.HttpHandler;
import burp.api.montoya.http.handler.HttpRequestToBeSent;
import burp.api.montoya.http.handler.HttpResponseReceived;
import burp.api.montoya.http.handler.RequestToBeSentAction;
import burp.api.montoya.http.handler.ResponseReceivedAction;

public class MontExt implements BurpExtension {
    public void initialize(MontoyaApi api) {
        api.http().registerHttpHandler(new Handler());
    }

    static class Handler implements HttpHandler {
        public RequestToBeSentAction handleHttpRequestToBeSent(HttpRequestToBeSent request) {
            return RequestToBeSentAction.continueWith(request);
        }

        public ResponseReceivedAction handleHttpResponseReceived(HttpResponseReceived response) {
            return ResponseReceivedAction.continueWith(response);
        }
    }
}
`;

(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const javaFile = path.join(SHOT_DIR, 'DemoExt.java');
  fs.writeFileSync(javaFile, JAVA_SRC, 'utf8');
  const montoyaFile = path.join(SHOT_DIR, 'MontExt.java');
  fs.writeFileSync(montoyaFile, MONTOYA_SRC, 'utf8');
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'javaext-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(600);

    // ---- 1) Extensions → APIs: the importer is there, and the uiTab block explains itself ----
    await nav(page, 'extensions');
    await page.waitForSelector('#ext-tabs .subtab', { timeout: 10000 });
    await extTab(page, 'apis');
    await page.waitForSelector('#ext-java-import', { timeout: 8000 });
    const emptyBefore = tidy(await page.locator('#ext-api-tabs').innerText());
    if (!/No uiTab hook registered/.test(emptyBefore)) throw new Error('expected the empty uiTab block on a fresh project: ' + emptyBefore);
    if (!/api\.uiTab/.test(emptyBefore)) throw new Error('the empty uiTab message should point at api.uiTab(): ' + emptyBefore);
    step('importerVisible', { emptyUiTabBlock: emptyBefore.slice(0, 110) });

    // ---- 2) Inspect a .java file ----
    await page.locator('#ext-java-file').setInputFiles(javaFile);
    await page.locator('#ext-java-inspect').click();
    await page.waitForSelector('#ext-java-report:not([hidden]) .ext-java-sum', { timeout: 15000 });
    const report = tidy(await page.locator('#ext-java-report').innerText());
    for (const want of ['DemoExt.java', 'java', 'IBurpExtender', 'IHttpListener', 'ITab', 'IScannerCheck', 'initialize', 'onRequest', 'onResponse', 'scanCheck', 'uiTab', 'Demo Tab']) {
      if (!report.includes(want)) throw new Error('report is missing "' + want + '": ' + report.slice(0, 400));
    }
    if (!/Not mapped/.test(report) || !/doActiveScan/.test(report)) throw new Error('unmapped methods not reported: ' + report.slice(0, 400));
    if (!/"Demo Tab"|getTabCaption/.test(report)) throw new Error('caption provenance missing: ' + report.slice(0, 400));
    const genPreview = await page.locator('#ext-java-report .ext-java-code').textContent();
    if (!/function initialize\(api\)/.test(genPreview) || !/api\.uiTab\("Demo Tab"/.test(genPreview)) throw new Error('generated extension preview wrong: ' + String(genPreview).slice(0, 200));
    if (await page.locator('#ext-java-install').isDisabled()) throw new Error('Install should be enabled after a clean inspect');
    step('inspect', { summary: tidy(await page.locator('#ext-java-report .ext-java-sum').innerText()).slice(0, 150), generatedBytes: genPreview.length });

    // ---- 3) Install & enable ----
    await page.locator('#ext-java-install').click();
    await page.waitForFunction(() => /Imported /.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 20000 });
    const toastText = tidy(await page.locator('#toast').innerText());
    if (!/Imported Demo Tab/.test(toastText) || !/uiTab/.test(toastText)) throw new Error('import toast wrong: ' + toastText);
    // the Extension tabs block now lists the tab (it said "No uiTab hook registered" a minute ago)
    await page.waitForSelector('#ext-api-tabs .ext-api-tab', { timeout: 10000 });
    const tabsBlock = await page.evaluate(() => Array.from(document.querySelectorAll('#ext-api-tabs .ext-api-tab')).map((d) => ({ title: d.dataset.title, ext: d.dataset.ext, frame: !!d.querySelector('iframe') })));
    if (!tabsBlock.some((t) => t.title === 'Demo Tab' && t.frame)) throw new Error('the uiTab is not listed under Extension tabs: ' + JSON.stringify(tabsBlock));
    const uiTabHook = await page.evaluate(() => {
      const row = Array.from(document.querySelectorAll('#ext-hooks .ext-hook')).find((el) => /uiTab/.test(el.querySelector('.ext-hook-top code')?.textContent || ''));
      return row ? row.querySelector('.ext-hook-top .badge')?.textContent.trim() : '';
    });
    if (!/^available · 1 registered/.test(uiTabHook || '')) throw new Error('uiTab hook row wrong: ' + uiTabHook);
    // the tab is rendered as HTML by the runtime
    const frameText = await page.frameLocator('#ext-api-tabs .ext-api-tab iframe').first().locator('body').innerText();
    if (!/Demo Tab/.test(frameText)) throw new Error('uiTab HTML wrong: ' + tidy(frameText).slice(0, 120));
    // and it is a real suite tab in the nav strip too
    const extNav = await page.evaluate(() => Array.from(document.querySelectorAll('#nav-tabs .nav-tab-ext')).map((b) => b.textContent.trim()));
    if (!extNav.includes('Demo Tab')) throw new Error('imported uiTab is not in the nav strip: ' + JSON.stringify(extNav));
    step('install', { toast: toastText.slice(0, 120), tabsBlock, uiTabHook, navTab: extNav[0] });

    // ---- 4) the generated extension is a real Script library item ----
    await extTab(page, 'scripts');
    await page.waitForSelector('#ext-scripts-list, .ext-script-row, #ext-list', { timeout: 8000 }).catch(() => {});
    const libText = tidy(await page.locator('#view').innerText());
    if (!/Demo Tab — imported Java extension/.test(libText)) throw new Error('imported extension is not in the Script library: ' + libText.slice(0, 300));
    if (!/javascript/i.test(libText)) throw new Error('imported item language is not javascript: ' + libText.slice(0, 300));
    step('scriptLibrary', { listed: true, language: 'javascript' });

    // ---- 5) a Montoya-API extension (burp.api.montoya.*) — R79 P66 ----
    await extTab(page, 'apis');
    await page.waitForSelector('#ext-java-import', { timeout: 8000 });
    await page.locator('#ext-java-file').setInputFiles(montoyaFile);
    await page.locator('#ext-java-inspect').click();
    await page.waitForFunction(() => /MontExt\.java/.test(document.querySelector('#ext-java-report')?.innerText || ''), null, { timeout: 15000 });
    const mReport = tidy(await page.locator('#ext-java-report').innerText());
    for (const want of ['MontExt.java', 'BurpExtension', 'burp.api.montoya', 'HttpHandler', 'handleHttpRequestToBeSent']) {
      if (!mReport.includes(want)) throw new Error('Montoya report is missing "' + want + '": ' + mReport.slice(0, 500));
    }
    // the generated extension lives in a collapsed <details>: read its textContent, not innerText
    const mGen = await page.locator('#ext-java-report .ext-java-code').textContent();
    for (const want of ['//@hooks: initialize, onRequest, onResponse', 'burp.api.montoya.http.handler.HttpHandler.handleHttpRequestToBeSent', '// Java: Handler', 'api.onRequest(function (request)', 'api.onResponse(function (request, response)']) {
      if (!String(mGen).includes(want)) throw new Error('Montoya generated extension is missing "' + want + '": ' + String(mGen).slice(0, 400));
    }
    if (String(mGen).includes('api.uiTab(')) throw new Error('a Montoya extension without ITab must not register a uiTab');
    const mHooks = await page.evaluate(() => Array.from(document.querySelectorAll('#ext-java-report .ext-java-sum .badge')).map((b) => b.textContent.trim()));
    if (JSON.stringify(mHooks) !== JSON.stringify(['initialize', 'onRequest', 'onResponse'])) throw new Error('Montoya hooks wrong: ' + JSON.stringify(mHooks));
    const mIfaces = await page.evaluate(() => Array.from(document.querySelectorAll('#ext-java-report .ext-java-table tbody tr')).map((r) => r.innerText.replace(/\s+/g, ' ').trim()));
    if (!mIfaces.some((r) => /^BurpExtension burp\.api\.montoya full /.test(r))) throw new Error('BurpExtension row wrong: ' + JSON.stringify(mIfaces));
    await page.locator('#ext-java-install').click();
    await page.waitForFunction(() => /Imported MontExt/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 20000 });
    const mToast = tidy(await page.locator('#toast').innerText());
    if (!/hooks: initialize, onRequest, onResponse\./.test(mToast)) throw new Error('Montoya import toast wrong: ' + mToast);
    await extTab(page, 'scripts');
    await page.waitForSelector('#view', { timeout: 8000 });
    const mLib = tidy(await page.locator('#view').innerText());
    if (!/MontExt — imported Java extension/.test(mLib)) throw new Error('Montoya extension is not in the Script library: ' + mLib.slice(0, 200));
    step('montoyaApi', { hooks: mHooks, interfaceRow: mIfaces[0].slice(0, 90), toast: mToast.slice(0, 110) });
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79p66-montoya-import.png') });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('JAVA IMPORT SMOKE FAILED:', results.failure);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r79p65-java-import-failure.png') }); } catch (_) {}
  } finally { await browser.close(); }
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
