// R79 P11 smoke — the dark theme keeps every visible string at WCAG AA.
//
// The user's report: in dark mode headings, labels, hints and some strips were dark-on-dark, so the
// text was not clearly readable. Instead of trusting a handful of spot checks, this smoke walks
// EVERY visible element that owns text in the dark theme, resolves its effective background by
// walking ancestors (alpha and opacity blended), and fails below the WCAG AA bar — 4.5:1 for body
// text, 3.0:1 for large text. It sweeps Dashboard, Repeater (with a real request + JSON response so
// the syntax highlight is rendered), Proxy, Intruder, Logger, Organizer, Target and four Settings
// pages.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const __dlg = require('./lib/app-dialog.cjs'); // R79 P10 in-app dialogs
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }

// Runs in the page: returns the failing text elements in the current view.
const SWEEP = () => {
  const parse = (s) => { const m = String(s).match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(',').map(Number); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
  const over = (fg, bg) => ({ r: fg.r * fg.a + bg.r * (1 - fg.a), g: fg.g * fg.a + bg.g * (1 - fg.a), b: fg.b * fg.a + bg.b * (1 - fg.a), a: 1 });
  const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
  const contrast = (a, b) => { const la = lum(a), lb = lum(b); return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05); };
  const bgOf = (el) => {
    let e = el, acc = null;
    while (e) {
      const c = parse(getComputedStyle(e).backgroundColor);
      if (c && c.a > 0) { acc = acc ? over(acc, c) : c; if (acc.a >= 0.999) return acc; }
      e = e.parentElement;
    }
    return acc || { r: 255, g: 255, b: 255, a: 1 };
  };
  const vis = (el) => { const r = el.getBoundingClientRect(); if (r.width < 2 || r.height < 2) return false; const cs = getComputedStyle(el); return cs.visibility !== 'hidden' && cs.display !== 'none' && cs.opacity !== '0'; };
  const path = (el) => { const bits = []; let e = el; for (let i = 0; i < 3 && e; i++, e = e.parentElement) bits.unshift(e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (e.className && typeof e.className === 'string' ? '.' + e.className.split(/\s+/).slice(0, 2).join('.') : '')); return bits.join('>'); };
  const out = [];
  let checked = 0, min = 99;
  for (const el of Array.from(document.querySelectorAll('*'))) {
    if (!vis(el)) continue;
    const own = Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent.trim().length > 0);
    if (!own) continue;
    const cs = getComputedStyle(el);
    const fg0 = parse(cs.color); if (!fg0) continue;
    checked++;
    const bg = bgOf(el);
    let op = 1, e = el; while (e) { op *= parseFloat(getComputedStyle(e).opacity || '1'); e = e.parentElement; }
    const fg = over({ ...fg0, a: fg0.a * op }, bg);
    const ratio = contrast(fg, bg);
    if (ratio < min) min = ratio;
    const size = parseFloat(cs.fontSize); const weight = parseInt(cs.fontWeight, 10) || 400;
    const need = (size >= 18.66 || (size >= 14 && weight >= 700)) ? 3.0 : 4.5;
    if (ratio < need) out.push({ sel: path(el), text: (el.textContent || '').trim().slice(0, 48), ratio: +ratio.toFixed(2), need, color: cs.color, bg: `rgb(${Math.round(bg.r)},${Math.round(bg.g)},${Math.round(bg.b)})` });
  }
  return { checked, min: +min.toFixed(2), failures: out };
};

(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const origin = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': 'sid=abc123; Path=/' });
    res.end(JSON.stringify({ message: 'Internal Server Error', assetInput: 'bb1009', ok: false, count: 3 }));
  });
  await new Promise((r) => origin.listen(0, '127.0.0.1', r));
  const oport = origin.address().port;
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') results.errors.push('console: ' + m.text()); });
  await __dlg.install(page, { accept: true });
  const projectName = 'rpdark-' + Date.now();
  const sweep = async (label) => {
    const r = await page.evaluate(SWEEP);
    if (r.failures.length) {
      const worst = r.failures.sort((a, b) => a.ratio - b.ratio).slice(0, 5).map((f) => `${f.ratio}<${f.need} ${f.color} on ${f.bg} ${f.sel}`);
      throw new Error(`dark contrast failures in ${label} (${r.failures.length}): ` + worst.join(' | '));
    }
    results.steps['sweep:' + label] = { checked: r.checked, minRatio: r.min };
    return r;
  };
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(400);

    // ---- dark theme on ----
    await page.locator('#theme-btn').click();
    await page.waitForTimeout(200);
    if ((await page.evaluate(() => document.documentElement.getAttribute('data-theme'))) !== 'dark') {
      await page.locator('#theme-btn').click();
      await page.waitForTimeout(200);
    }
    const tokens = await page.evaluate(() => {
      const cs = getComputedStyle(document.documentElement);
      return { theme: document.documentElement.getAttribute('data-theme'), text: cs.getPropertyValue('--text').trim(), muted: cs.getPropertyValue('--muted').trim() };
    });
    if (tokens.theme !== 'dark') throw new Error('dark theme did not turn on: ' + JSON.stringify(tokens));
    step('darkTokens', tokens);

    const sweeps = {};
    let minRatio = 99, total = 0;
    const run = async (label) => { const r = await sweep(label); sweeps[label] = { checked: r.checked, minRatio: r.min }; minRatio = Math.min(minRatio, r.min); total += r.checked; };

    await run('dashboard');
    // Repeater with a real request/response so the editors, syntax colours and inspector render
    await page.locator('#nav-tabs .nav-tab[data-tab="repeater"]').click();
    await page.waitForSelector('#rp-toolbar', { timeout: 8000 });
    await page.locator('#rp-host').fill('127.0.0.1');
    await page.locator('#rp-port').fill(String(oport));
    await page.locator('#rp-grid textarea.msg-textarea').first().fill(`POST /api/validateAsset HTTP/1.1\nHost: 127.0.0.1:${oport}\nContent-Type: application/json\n\n{"assetInput":"bb1009","socketId":"hgpftf","timeZone":"US/Central","ok":true}`);
    await page.waitForTimeout(250);
    await page.locator('#rp-send').click();
    await page.waitForFunction(() => /Internal Server Error|"ok"/.test(document.body.innerText), null, { timeout: 12000 });
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79-p11-dark-repeater.png') });
    await run('repeater');
    for (const tab of ['proxy', 'intruder', 'logger', 'organizer', 'target', 'settings']) {
      await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click();
      await page.waitForTimeout(400);
      await run(tab);
    }
    await page.locator('#nav-tabs .nav-tab[data-tab="settings"]').click();
    await page.waitForSelector('.settings-side', { timeout: 8000 });
    for (const pg of ['network-connections', 'network-dns', 'repeater-tools', 'appearance']) {
      const el = page.locator(`.settings-side [data-settings-page="${pg}"]`).first();
      if (await el.count()) {
        await el.click();
        await page.waitForTimeout(350);
        await run('settings-' + pg);
      }
    }
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79-p11-dark-settings.png') });

    // ---- the Intruder attack window (R79 P12) is new UI too: its Results and Positions tabs are
    // swept in the dark theme as well, so the tabs, the results grid and the resizable headers are
    // held to the same AA bar.
    await page.locator('#nav-tabs .nav-tab[data-tab="intruder"]').click();
    await page.waitForSelector('#it-grid textarea.msg-textarea', { timeout: 8000 });
    await page.locator('#it-host').fill('127.0.0.1');
    await page.locator('#it-port').fill(String(oport));
    await page.waitForTimeout(150);
    await page.locator('#it-grid textarea.msg-textarea').first().fill(`GET /~p~ HTTP/1.1\nHost: 127.0.0.1:${oport}\n\n`);
    await page.waitForTimeout(200);
    await page.locator('.pset-values').first().fill('a\nb');
    await page.waitForTimeout(150);
    await page.locator('#it-start').click();
    await page.waitForFunction(() => /Results \(\d+\)/.test(document.querySelector('#it-open-results')?.textContent || ''), null, { timeout: 20000 });
    await page.waitForTimeout(400);
    if (!(await page.locator('#it-result-popup').count())) await page.locator('#it-open-results').click();
    await page.waitForSelector('#intruder-table tbody tr', { timeout: 10000 });
    await page.waitForTimeout(300);
    await run('intruder-results-window');
    await page.locator('#it-win-tabs .it-win-tab[data-itwin="positions"]').click();
    await page.waitForSelector('#it-pop-grid textarea.msg-textarea', { timeout: 8000 });
    await page.waitForTimeout(300);
    await run('intruder-positions-tab');
    await page.locator('#it-popup-close').click();
    await page.waitForTimeout(300);
    // tokens must be the light ones Burp uses, not the dim originals
    // R79 P58 softened the dark theme: --text is #dcd6d0 now (was #f4f1ee, 14:1 on the old page). Still a
    // light ink — 0xd0 keeps the guard meaningful (a dark text colour fails here).
    if (parseInt(tokens.text.slice(1, 3), 16) < 0xd0) throw new Error('dark --text is not a light colour: ' + tokens.text);
    step('sweeps', { views: Object.keys(sweeps).length, textElements: total, lowestRatio: +minRatio.toFixed(2), sweeps });

    // ---- back to the light theme so the next smoke starts from the default ----
    await page.locator('#theme-btn').click();
    await page.waitForFunction(() => document.documentElement.getAttribute('data-theme') !== 'dark', null, { timeout: 4000 });

    const failed = results.errors.length;
    fs.writeFileSync(path.join(SHOT_DIR, 'dark-contrast-smoke-result.json'), JSON.stringify(results, null, 2));
    console.log('DARK CONTRAST SMOKE ' + (failed ? 'FAILED' : 'PASSED') + ' (' + Object.keys(results.steps).length + ' steps)');
    console.log('RESULT_JSON=' + JSON.stringify({ ok: failed === 0, steps: Object.keys(results.steps), errors: results.errors }));
    await browser.close();
    origin.close();
    process.exit(failed ? 1 : 0);
  } catch (e) {
    console.error('DARK CONTRAST SMOKE FAILED:', e.message);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r79-p11-dark-failure.png') }); } catch (_) {}
    console.log('RESULT_JSON=' + JSON.stringify({ ok: false, failure: e.message, steps: Object.keys(results.steps), errors: results.errors }));
    await browser.close().catch(() => {});
    origin.close();
    process.exit(1);
  }
})();
