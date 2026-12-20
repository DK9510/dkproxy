// R79 P9 smoke — control borders and contrast across dkproxy (buttons, text boxes, dropdowns,
// tabs, search box) in the light and dark themes.
//
// Burp's controls carry a mid-grey 1px edge on a light grey fill, so a button reads as a button and
// a field reads as a field. This smoke measures the computed colours and turns them into contrast
// ratios, so the styling cannot silently regress to hairlines on the panel colour.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }

function rgbToLum(s) {
  const m = String(s).match(/rgba?\(([^)]+)\)/);
  if (!m) throw new Error('not a colour: ' + s);
  const [r, g, b] = m[1].split(',').slice(0, 3).map((x) => parseFloat(x) / 255);
  const lin = (c) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}
function contrast(a, b) {
  const la = rgbToLum(a), lb = rgbToLum(b);
  return +( (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05) ).toFixed(2);
}

(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') results.errors.push('console: ' + m.text()); });
  const projectName = 'rpcontrast-' + Date.now();

  const measure = () => page.evaluate(() => {
    const cs = (sel, prop) => { const el = document.querySelector(sel); return el ? getComputedStyle(el)[prop] : null; };
    const bgOf = (sel, skipSelf) => {
      let el = document.querySelector(sel);
      if (el && skipSelf) el = el.parentElement;
      while (el) {
        const bg = getComputedStyle(el).backgroundColor;
        if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') return bg;
        el = el.parentElement;
      }
      return getComputedStyle(document.body).backgroundColor;
    };
    return {
      theme: document.documentElement.getAttribute('data-theme') || 'light',
      btnBorder: cs('#rp-cancel', 'borderTopColor'), btnBg: cs('#rp-cancel', 'backgroundColor'), btnPanel: bgOf('#rp-cancel', true),
      selectBorder: cs('#rp-protocol', 'borderTopColor'), inputBorder: cs('#rp-sni', 'borderTopColor'),
      rtabBorder: cs('#repeater-tabs .rtab', 'borderTopColor'),
      qsBorder: cs('.quick-search-box', 'borderTopColor'),
      primaryBg: cs('#rp-send', 'backgroundColor'), primaryBorder: cs('#rp-send', 'borderTopColor'), primaryText: cs('#rp-send', 'color'),
      placeholder: getComputedStyle(document.querySelector('#rp-sni') || document.body, '::placeholder').color,
      vars: { border: getComputedStyle(document.documentElement).getPropertyValue('--border').trim(), ctl: getComputedStyle(document.documentElement).getPropertyValue('--ctl-border').trim() },
    };
  });

  const check = (label, m, minBorder) => {
    const out = {
      btn: contrast(m.btnBorder, m.btnPanel), btnFill: contrast(m.btnBg, m.btnPanel),
      select: contrast(m.selectBorder, m.btnPanel), input: contrast(m.inputBorder, m.btnPanel),
      rtab: contrast(m.rtabBorder, m.btnPanel), qs: contrast(m.qsBorder, m.btnPanel),
      primaryText: contrast(m.primaryText, m.primaryBg), primaryEdge: contrast(m.primaryBorder, m.btnPanel),
    };
    if (out.btn < minBorder) throw new Error(`${label}: button border contrast ${out.btn} < ${minBorder} (${m.btnBorder} on ${m.btnPanel})`);
    if (out.select < minBorder) throw new Error(`${label}: select border contrast ${out.select} < ${minBorder}`);
    if (out.input < minBorder) throw new Error(`${label}: input border contrast ${out.input} < ${minBorder}`);
    if (out.rtab < minBorder) throw new Error(`${label}: Repeater tab border contrast ${out.rtab} < ${minBorder}`);
    if (out.qs < minBorder) throw new Error(`${label}: search box border contrast ${out.qs} < ${minBorder}`);
    if (out.primaryText < 4.5) throw new Error(`${label}: primary button label contrast ${out.primaryText} < 4.5`);
    if (out.btnFill < 1.03) throw new Error(`${label}: secondary button fill is indistinguishable from its panel (${out.btnFill})`);
    return out;
  };

  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(500);

    await page.locator('#nav-tabs .nav-tab[data-tab="repeater"]').click();
    await page.waitForSelector('#rp-toolbar', { timeout: 10000 });
    await page.locator('#rp-sni').fill('');            // placeholder visible, input not focused
    await page.locator('#rp-toolbar').click({ position: { x: 400, y: 4 } });
    await page.waitForTimeout(250);
    const light = await measure();
    const lightOut = check('light', light, 2.5);
    if (!/^rgb/.test(String(light.placeholder))) throw new Error('placeholder colour did not resolve: ' + light.placeholder);
    if (contrast(light.placeholder, 'rgb(255,255,255)') < 3.5) throw new Error('placeholder contrast below 3.5: ' + contrast(light.placeholder, 'rgb(255,255,255)'));
    step('lightControls', { ...lightOut, border: light.vars.ctl, panelLine: light.vars.border, placeholder: light.placeholder });
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79-control-contrast-light.png') });

    // ---- dark theme ----
    await page.locator('#theme-btn').click();
    await page.waitForFunction(() => document.documentElement.getAttribute('data-theme') === 'dark', null, { timeout: 4000 });
    await page.waitForTimeout(300);
    const dark = await measure();
    const darkOut = check('dark', dark, 2.0);
    step('darkControls', { ...darkOut, border: dark.vars.ctl, placeholder: dark.placeholder });
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79-control-contrast-dark.png') });
    await page.locator('#theme-btn').click();
    await page.waitForFunction(() => document.documentElement.getAttribute('data-theme') !== 'dark', null, { timeout: 4000 });
    await page.waitForTimeout(200);

    // ---- app-wide: another tool's toolbar picks up the same control edge ----
    for (const tab of ['proxy', 'intruder', 'logger', 'settings']) {
      await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click();
      await page.waitForTimeout(320);
      const probe = await page.evaluate(() => {
        const pick = (sel) => document.querySelector(sel);
        const ctl = getComputedStyle(document.documentElement).getPropertyValue('--ctl-border').trim();
        const els = Array.from(document.querySelectorAll('.btn, input[type=text], select')).slice(0, 60);
        const bad = [];
        for (const el of els) {
          const cs = getComputedStyle(el);
          const bc = cs.borderTopColor;
          const m = bc.match(/rgba?\(([^)]+)\)/);
          if (!m) continue;
          const [r, g, b] = m[1].split(',').slice(0, 3).map(Number);
          // the control border must be the control token, not the pale layout line
          const isCtl = el.classList.contains('btn') || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA' || el.tagName === 'INPUT';
          // skip disabled controls (they dim by design) and check the resting border colour
          if (isCtl && !el.disabled && cs.borderTopWidth !== '0px' && (r > 200 && g > 195)) bad.push((el.id || el.className || el.tagName) + ':' + bc);
        }
        return { ctl, count: els.length, bad: bad.slice(0, 6) };
      });
      if (probe.bad.length) throw new Error(`${tab}: controls still on a pale border: ${JSON.stringify(probe.bad)} (ctl=${probe.ctl})`);
      step('tool-' + tab, { controls: probe.count, ctl: probe.ctl });
    }

    const failed = results.errors.length;
    fs.writeFileSync(path.join(SHOT_DIR, 'control-contrast-smoke-result.json'), JSON.stringify(results, null, 2));
    console.log('CONTROL CONTRAST SMOKE ' + (failed ? 'FAILED' : 'PASSED') + ' (' + Object.keys(results.steps).length + ' steps)');
    console.log('RESULT_JSON=' + JSON.stringify({ ok: failed === 0, steps: Object.keys(results.steps), errors: results.errors }));
    await browser.close();
    process.exit(failed ? 1 : 0);
  } catch (e) {
    console.error('CONTROL CONTRAST SMOKE FAILED:', e.message);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r79-control-contrast-failure.png') }); } catch (_) {}
    console.log('RESULT_JSON=' + JSON.stringify({ ok: false, failure: e.message, steps: Object.keys(results.steps), errors: results.errors }));
    await browser.close().catch(() => {});
    process.exit(1);
  }
})();
