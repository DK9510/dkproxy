// R79 P16 smoke — the dkproxy logo in the app itself.
//
// Proves in the running UI:
//   · the top-bar brand mark is the logo tile (white 22x22 rounded tile carrying the PNG), not the old
//     orange "d" letter square;
//   · the mark image is a real PNG that decodes (64x64 source, drawn into 22 px);
//   · the document favicon is the logo PNG data URI (the Chromium app window takes its taskbar/title
//     icon from the page favicon);
//   · the mark is visible in both themes (opaque, non-zero box, inside the top bar).
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }

(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1400, height: 800 }, deviceScaleFactor: 2 });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'brand-logo-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    if (!(await page.locator('#new-project-name').count())) await page.locator('#project-btn').click();
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(500);

    // ---- 1. the brand mark is the logo tile ----
    const mark = await page.evaluate(() => {
      const el = document.querySelector('.brand-mark');
      if (!el) return null;
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      const top = document.querySelector('.topbar').getBoundingClientRect();
      return {
        w: cs.width, h: cs.height, radius: cs.borderTopLeftRadius, bg: cs.backgroundColor,
        img: cs.backgroundImage, text: (el.textContent || '').trim(), alt: el.getAttribute('aria-label'),
        box: { x: r.x, y: r.y, w: r.width, h: r.height }, insideTopbar: r.left >= top.left && r.right <= top.right && r.top >= top.top && r.bottom <= top.bottom,
        size: cs.backgroundSize,
      };
    });
    if (!mark) throw new Error('no .brand-mark in the top bar');
    if (mark.w !== '22px' || mark.h !== '22px') throw new Error('brand mark box wrong: ' + JSON.stringify(mark));
    if (mark.text !== '') throw new Error('the old letter mark is still rendered: ' + JSON.stringify(mark.text));
    if (mark.bg !== 'rgb(255, 255, 255)') throw new Error('brand mark tile should be the white logo tile: ' + mark.bg);
    const m = /^url\("?(data:image\/png;base64,[^")]+)"?\)$/.exec(mark.img);
    if (!m) throw new Error('brand mark background is not an inline PNG: ' + mark.img.slice(0, 60));
    if (!mark.insideTopbar || mark.box.w < 20 || mark.box.h < 20) throw new Error('brand mark not laid out inside the top bar: ' + JSON.stringify(mark.box));

    // ---- 2. the image really decodes, at 64x64 ----
    const imgDim = await page.evaluate((uri) => new Promise((res, rej) => {
      const i = new Image();
      i.onload = () => res({ w: i.naturalWidth, h: i.naturalHeight });
      i.onerror = () => rej(new Error('brand image failed to decode'));
      i.src = uri;
    }), m[1]);
    if (imgDim.w !== 64 || imgDim.h !== 64) throw new Error('brand mark source is not the 64px tile: ' + JSON.stringify(imgDim));
    step('brandMark', { size: mark.w + '×' + mark.h, radius: mark.radius, tile: mark.bg, source: imgDim.w + '×' + imgDim.h, alt: mark.alt, inTopbar: mark.insideTopbar });

    // ---- 3. favicon is the logo PNG (the app window's taskbar icon comes from it) ----
    const fav = await page.evaluate(() => {
      const l = document.querySelector('link[rel="icon"]');
      return l ? { type: l.getAttribute('type'), href: l.href } : null;
    });
    if (!fav || fav.type !== 'image/png' || !fav.href.startsWith('data:image/png;base64,')) throw new Error('favicon is not the logo PNG: ' + JSON.stringify(fav));
    const favDim = await page.evaluate((href) => new Promise((res, rej) => {
      const i = new Image();
      i.onload = () => res({ w: i.naturalWidth, h: i.naturalHeight });
      i.onerror = () => rej(new Error('favicon failed to decode'));
      i.src = href;
    }), fav.href);
    if (favDim.w !== 64) throw new Error('favicon is not the 64px logo tile: ' + JSON.stringify(favDim));
    step('favicon', { type: fav.type, bytes: fav.href.length, decoded: favDim.w + '×' + favDim.h });

    // ---- 4. readable in both themes ----
    await page.screenshot({ path: path.join(SHOT_DIR, '44-brand-logo-light.png'), clip: { x: 0, y: 0, width: 320, height: 110 } });
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
    await page.waitForTimeout(350);
    const dark = await page.evaluate(() => {
      const cs = getComputedStyle(document.querySelector('.brand-mark'));
      const top = getComputedStyle(document.querySelector('.topbar'));
      return { tile: cs.backgroundColor, img: cs.backgroundImage.startsWith('url("data:image/png'), topBg: top.backgroundColor };
    });
    if (dark.tile !== 'rgb(255, 255, 255)' || !dark.img) throw new Error('brand mark lost in the dark theme: ' + JSON.stringify(dark));
    await page.screenshot({ path: path.join(SHOT_DIR, '44-brand-logo-dark.png'), clip: { x: 0, y: 0, width: 320, height: 110 } });
    step('bothThemes', dark);

    if (results.errors.length) throw new Error('page errors: ' + JSON.stringify(results.errors));
    console.log('RESULT_JSON=' + JSON.stringify({ ok: true, steps: Object.keys(results.steps), errors: results.errors }));
  } catch (e) {
    results.ok = false; results.failure = e.message;
    console.error('BRAND LOGO SMOKE FAILED: ' + e.message);
    console.log('RESULT_JSON=' + JSON.stringify({ ok: false, failure: e.message, steps: Object.keys(results.steps), errors: results.errors }));
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
})();
