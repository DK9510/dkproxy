// R79 P58 smoke — three UI reports in one pass:
//   1. the sub-tab rows (Proxy's Intercept / HTTP history / WebSockets history …, and the same row on
//      every other main tab) must look like the main tab row on hover and when active — same 38 px
//      height, 12.5 px label, hover wash, active fill and 3 px orange underline — and in dark mode the
//      hover must not flash the light #f4f4f4 wash nor lose the underline;
//   2. the Decoder in dark mode: the main panel and the operations rail were white with light-on-dark
//      labels (Input / Output / Operation / History unreadable), now everything is dark and legible,
//      the editors use the mono font and there is no white panel left inside the view;
//   3. the dark theme itself is softer: text #dcd6d0 on #1f1d1c instead of #f4f1ee on #1c1917 (14:1),
//      softer control edges, still WCAG AA for body text.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }

const CSSHELP = `
  const parse = (s) => { const m = String(s).match(/rgba?\\(([^)]+)\\)/); if (!m) return null; const p = m[1].split(',').map(Number); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
  const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
  const ratio = (a, b) => { const la = lum(a), lb = lum(b); return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05); };
  const style = (el) => { const cs = getComputedStyle(el); const r = el.getBoundingClientRect(); return {
    w: Math.round(r.width), h: Math.round(r.height), font: parseFloat(cs.fontSize), weight: cs.fontWeight,
    padding: cs.padding, bg: cs.backgroundColor, color: cs.color, bbw: cs.borderBottomWidth, bbc: cs.borderBottomColor }; };
`;

(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'r79p58-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(500);

    // ================= 1. sub-tabs are the main tabs' twin (light) =================
    await page.locator('#nav-tabs .nav-tab[data-tab="proxy"]').click();
    await page.waitForSelector('.subbar .subtab', { timeout: 8000 });
    await page.waitForTimeout(300);
    const light = await page.evaluate((help) => {
      const H = new Function(help + '; return { parse, lum, ratio, style };')();
      const nav = H.style(document.querySelector('#nav-tabs .nav-tab.active'));
      const navIdle = H.style(document.querySelector('#nav-tabs .nav-tab[data-tab="repeater"]'));
      const sub = H.style(document.querySelector('.subbar .subtab.active'));
      const subIdle = H.style(document.querySelector('.subbar .subtab:not(.active)'));
      return { nav, navIdle, sub, subIdle, subbarH: Math.round(document.querySelector('.subbar').getBoundingClientRect().height) };
    }, CSSHELP);
    for (const k of ['h', 'font', 'padding', 'weight', 'bg', 'bbc', 'bbw']) {
      if (light.nav[k] !== light.sub[k]) throw new Error(`active sub-tab ${k} differs from the active main tab: nav=${light.nav[k]} sub=${light.sub[k]}`);
    }
    if (light.navIdle.font !== light.subIdle.font || light.navIdle.weight !== light.subIdle.weight) throw new Error('idle sub-tab font/weight differs from an idle main tab: ' + JSON.stringify({ navIdle: light.navIdle, subIdle: light.subIdle }));
    if (light.sub.bbc !== 'rgb(232, 119, 34)') throw new Error('active sub-tab lost the orange underline: ' + light.sub.bbc);
    // hover: the sub-tab wash is the main tab wash
    await page.locator('#nav-tabs .nav-tab[data-tab="repeater"]').hover();
    await page.waitForTimeout(200);
    const navHover = await page.evaluate((help) => { const H = new Function(help + '; return { parse, lum, ratio, style };')(); return H.style(document.querySelector('#nav-tabs .nav-tab[data-tab="repeater"]')); }, CSSHELP);
    await page.locator('.subbar .subtab:not(.active)').first().hover();
    await page.waitForTimeout(200);
    const subHover = await page.evaluate((help) => { const H = new Function(help + '; return { parse, lum, ratio, style };')(); return H.style(document.querySelector('.subbar .subtab:not(.active)')); }, CSSHELP);
    if (subHover.bg !== navHover.bg) throw new Error(`sub-tab hover wash ${subHover.bg} != main tab hover wash ${navHover.bg}`);
    if (subHover.bg === 'rgb(244, 244, 244)') throw new Error('sub-tab hover is still the old grey wash');
    step('subtabsMatchMainTabs', { nav: light.nav.h + 'px ' + light.nav.font + 'px ' + light.nav.padding, sub: light.sub.h + 'px ' + light.sub.font + 'px ' + light.sub.padding, underline: light.sub.bbc, activeBg: light.sub.bg, hoverWash: subHover.bg, subbarH: light.subbarH });

    // ================= 2. every main tab that has sub-tabs renders the same row =================
    const tabs = await page.evaluate(() => Array.from(document.querySelectorAll('#nav-tabs .nav-tab')).map((b) => b.dataset.tab));
    const rows = [];
    for (const t of tabs) {
      await page.locator(`#nav-tabs .nav-tab[data-tab="${t}"]`).click();
      await page.waitForTimeout(220);
      const info = await page.evaluate((help) => {
        const H = new Function(help + '; return { parse, lum, ratio, style };')();
        const bar = document.querySelector('#view .subbar');
        if (!bar) return null;
        const idle = bar.querySelector('.subtab:not(.active)');
        const act = bar.querySelector('.subtab.active');
        return { barBg: getComputedStyle(bar).backgroundColor, n: bar.querySelectorAll('.subtab').length,
          active: act ? H.style(act) : null, idle: idle ? H.style(idle) : null, labels: Array.from(bar.querySelectorAll('.subtab')).map((b) => b.textContent.trim()) };
      }, CSSHELP);
      if (!info) continue;
      if (info.active) {
        if (info.active.bbc !== 'rgb(232, 119, 34)') throw new Error(`${t}: active sub-tab has no orange underline (${info.active.bbc})`);
        if (info.active.h !== light.nav.h || info.active.font !== light.nav.font) throw new Error(`${t}: sub-tab size differs from the main tabs: ${JSON.stringify(info.active)}`);
      }
      rows.push({ tab: t, n: info.n, labels: info.labels.slice(0, 3) });
    }
    if (rows.length < 3) throw new Error('expected the sub-tab row on several main tabs, saw ' + JSON.stringify(rows));
    step('everyMainTabSubbar', { rows: rows.map((r) => r.tab + ':' + r.n), sample: rows[0].labels });

    // ================= 3. dark theme: same active treatment, dark hover, no light flash =================
    await page.locator('#nav-tabs .nav-tab[data-tab="proxy"]').click();
    await page.waitForTimeout(300);
    await page.locator('#theme-btn').click();
    await page.waitForFunction(() => document.documentElement.getAttribute('data-theme') === 'dark', null, { timeout: 4000 });
    await page.waitForTimeout(300);
    const dark = await page.evaluate((help) => {
      const H = new Function(help + '; return { parse, lum, ratio, style };')();
      const nav = H.style(document.querySelector('#nav-tabs .nav-tab.active'));
      const sub = H.style(document.querySelector('.subbar .subtab.active'));
      const cs = getComputedStyle(document.documentElement);
      return { nav, sub, tokens: { text: cs.getPropertyValue('--text').trim(), muted: cs.getPropertyValue('--muted').trim(), bg: cs.getPropertyValue('--bg').trim(), panel: cs.getPropertyValue('--panel').trim(), accent: cs.getPropertyValue('--accent').trim(), ctl: cs.getPropertyValue('--ctl-border').trim(), border: cs.getPropertyValue('--border').trim(), panel2: cs.getPropertyValue('--panel-2').trim(), header: cs.getPropertyValue('--header').trim(), rowhover: cs.getPropertyValue('--row-hover').trim() } };
    }, CSSHELP);
    if (dark.sub.bbc !== dark.nav.bbc) throw new Error(`dark: active sub-tab underline ${dark.sub.bbc} != main tab ${dark.nav.bbc}`);
    if (dark.sub.bbc !== 'rgb(226, 143, 77)') throw new Error('dark: active sub-tab should carry the accent underline: ' + dark.sub.bbc);
    if (dark.sub.bg !== dark.nav.bg) throw new Error(`dark: active sub-tab fill ${dark.sub.bg} != main tab ${dark.nav.bg}`);
    await page.locator('.subbar .subtab:not(.active)').first().hover();
    await page.waitForTimeout(250);
    const dkHover = await page.evaluate((help) => { const H = new Function(help + '; return { parse, lum, ratio, style };')(); const el = document.querySelector('.subbar .subtab:not(.active)'); const s = H.style(el); const c = H.parse(s.bg); return { ...s, channelMax: c ? Math.max(c.r, c.g, c.b) : 0 }; }, CSSHELP);
    if (dkHover.channelMax > 90) throw new Error('dark: sub-tab hover is a light block: ' + JSON.stringify(dkHover));
    if (dkHover.color !== 'rgb(255, 255, 255)') throw new Error('dark: hovered sub-tab text should go white like the main tab: ' + dkHover.color);
    step('darkSubtabs', { underline: dark.sub.bbc, activeBg: dark.sub.bg, hoverBg: dkHover.bg, hoverText: dkHover.color });

    // ================= 4. dark palette is softer but still AA =================
    const pal = await page.evaluate((help) => {
      const H = new Function(help + '; return { parse, lum, ratio, style };')();
      const cs = getComputedStyle(document.documentElement);
      const t = cs.getPropertyValue('--text').trim(), m = cs.getPropertyValue('--muted').trim(), bg = cs.getPropertyValue('--bg').trim(), p = cs.getPropertyValue('--panel').trim(), p2 = cs.getPropertyValue('--panel-2').trim(), hd = cs.getPropertyValue('--header').trim(), acc = cs.getPropertyValue('--accent').trim(), ctl = cs.getPropertyValue('--ctl-border').trim(), bd = cs.getPropertyValue('--border').trim();
      const hex = (x) => ({ r: parseInt(x.slice(1, 3), 16), g: parseInt(x.slice(3, 5), 16), b: parseInt(x.slice(5, 7), 16), a: 1 });
      const T = hex(t), M = hex(m), BG = hex(bg), P = hex(p), P2 = hex(p2), HD = hex(hd), ACC = hex(acc), CTL = hex(ctl), BD = hex(bd);
      return { tokens: { text: t, muted: m, bg, panel: p, panel2: p2, header: hd, accent: acc, ctl, border: bd },
        textOnBg: +H.ratio(T, BG).toFixed(2), textOnPanel: +H.ratio(T, P).toFixed(2), mutedOnPanel: +H.ratio(M, P).toFixed(2), mutedOnPanel2: +H.ratio(M, P2).toFixed(2), mutedOnHeader: +H.ratio(M, HD).toFixed(2), accentOnPanel: +H.ratio(ACC, P).toFixed(2), edgeVsPanel: +H.ratio(CTL, P).toFixed(2), borderVsPanel2: +H.ratio(BD, P2).toFixed(2) };
    }, CSSHELP);
    if (pal.tokens.text !== '#dcd6d0' || pal.tokens.bg !== '#1f1d1c') throw new Error('dark palette not applied: ' + JSON.stringify(pal.tokens));
    if (pal.textOnBg >= 13) throw new Error('dark text/bg is still the 14:1 contrast pair: ' + pal.textOnBg);
    if (pal.textOnBg < 9) throw new Error('dark text/bg fell below the comfortable band: ' + pal.textOnBg);
    if (pal.mutedOnPanel < 4.5 || pal.mutedOnPanel2 < 4.5 || pal.mutedOnHeader < 4.5) throw new Error('dark muted text below AA on a surface: ' + JSON.stringify(pal));
    if (pal.edgeVsPanel >= 3) throw new Error('dark control edges still cut out of the panel: ' + pal.edgeVsPanel);
    step('darkPalette', pal);

    // ================= 5. Decoder in dark mode is dark and legible =================
    await page.locator('#nav-tabs .nav-tab[data-tab="decoder"]').click();
    await page.waitForSelector('.dec-main textarea#dec-input', { timeout: 8000 });
    await page.waitForTimeout(500);
    await page.locator('#dec-input').fill('SGVsbG8gZGVjb2RlciAtIFI3OSBQNTg=');
    await page.locator('#dec-apply').click();
    await page.waitForFunction(() => (document.querySelector('#dec-output')?.value || '').includes('Hello decoder'), null, { timeout: 8000 });
    const dec = await page.evaluate((help) => {
      const H = new Function(help + '; return { parse, lum, ratio, style };')();
      const q = (s) => document.querySelector(s);
      const panelBg = H.parse(getComputedStyle(q('.dec-main')).backgroundColor);
      const label = getComputedStyle(q('.dec-main .pane-label'));
      const ta = getComputedStyle(q('#dec-input'));
      const out = getComputedStyle(q('#dec-output'));
      const rail = getComputedStyle(q('.dec-rail'));
      const railOp = q('.dec-rail-op:not(.active)') ? getComputedStyle(q('.dec-rail-op:not(.active)')) : null;
      const railAct = q('.dec-rail-op.active') ? getComputedStyle(q('.dec-rail-op.active')) : null;
      // any big light block left in the decoder view?
      const whites = [];
      for (const el of Array.from(document.querySelectorAll('.dec-wrap *'))) {
        const r = el.getBoundingClientRect(); if (r.width * r.height < 5000) continue;
        const c = H.parse(getComputedStyle(el).backgroundColor); if (!c || c.a < 0.5) continue;
        if (H.lum(c) > 0.55) whites.push(el.tagName.toLowerCase() + '.' + String(el.className || '').split(' ')[0] + ' ' + getComputedStyle(el).backgroundColor);
      }
      return {
        panelBg: getComputedStyle(q('.dec-main')).backgroundColor, panelLum: +H.lum(panelBg).toFixed(3),
        labelColor: label.color, labelRatio: +H.ratio(H.parse(label.color), panelBg).toFixed(2),
        inputBg: ta.backgroundColor, inputColor: ta.color, inputRatio: +H.ratio(H.parse(ta.color), H.parse(ta.backgroundColor)).toFixed(2), inputFont: ta.fontFamily.split(',')[0], inputSize: parseFloat(ta.fontSize),
        outputBg: out.backgroundColor, outputRatio: +H.ratio(H.parse(out.color), H.parse(out.backgroundColor)).toFixed(2), outputVal: q('#dec-output').value.slice(0, 40),
        railBg: rail.backgroundColor, railRatio: railOp ? +H.ratio(H.parse(railOp.color), H.parse(rail.backgroundColor)).toFixed(2) : null,
        activeOp: railAct ? { bg: railAct.backgroundColor, color: railAct.color, ratio: +H.ratio(H.parse(railAct.color), H.parse(railAct.backgroundColor)).toFixed(2) } : null,
        whites, histColor: getComputedStyle(q('.dec-history > summary')).color,
      };
    }, CSSHELP);
    if (dec.panelLum > 0.06) throw new Error('Decoder main panel is still light in dark mode: ' + dec.panelBg);
    if (dec.labelRatio < 4.5) throw new Error('Decoder Input/Output label unreadable: ' + dec.labelColor + ' on ' + dec.panelBg + ' = ' + dec.labelRatio);
    if (dec.inputRatio < 4.5 || dec.outputRatio < 4.5) throw new Error('Decoder editor text below AA: ' + JSON.stringify({ input: dec.inputRatio, output: dec.outputRatio }));
    if (dec.railRatio < 4.5) throw new Error('Decoder operations rail text below AA: ' + dec.railRatio);
    if (!/Mono|Consolas|Courier/i.test(dec.inputFont) || dec.inputSize < 12) throw new Error('Decoder editors should be monospace 12px+: ' + dec.inputFont + ' @' + dec.inputSize);
    if (!dec.outputVal.includes('Hello decoder')) throw new Error('Decoder output not rendered: ' + dec.outputVal);
    if (dec.whites.length) throw new Error('light panels still sit inside the dark Decoder: ' + JSON.stringify(dec.whites));
    if (dec.activeOp && dec.activeOp.ratio < 4.5) throw new Error('active operation in the rail below AA: ' + JSON.stringify(dec.activeOp));
    step('decoderDark', dec);
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79p58-decoder-dark.png') });

    // ================= 6. light theme untouched by the dark retune =================
    await page.locator('#theme-btn').click();
    await page.waitForFunction(() => document.documentElement.getAttribute('data-theme') !== 'dark', null, { timeout: 4000 });
    await page.waitForTimeout(300);
    const back = await page.evaluate(() => {
      const main = document.querySelector('.dec-main');
      const cs = getComputedStyle(main);
      const ta = getComputedStyle(document.querySelector('#dec-input'));
      const body = getComputedStyle(document.body);
      return { panel: cs.backgroundColor, input: ta.backgroundColor, bodyBg: body.backgroundColor, text: body.color };
    });
    if (back.panel !== 'rgb(255, 255, 255)' || back.input !== 'rgb(255, 255, 255)' || back.bodyBg !== 'rgb(251, 248, 245)') throw new Error('light theme changed: ' + JSON.stringify(back));
    step('lightUnchanged', back);

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R79 P58 SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r79p58-failure.png') }); } catch (_) {}
  } finally { await browser.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'r79p58-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
