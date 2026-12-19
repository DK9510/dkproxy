// R50 smoke — Burp-style draggable Request | Response splitter on every message grid:
//   Repeater (#rp-grid), Proxy HTTP history detail (#hd-grid), Logger detail (#lg-grid),
//   plus the generic .msg-splitter contract (drag, keyboard arrows, double-click reset,
//   localStorage persistence per grid, arrow grip).
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(300); }
async function widths(page, gridSel) {
  return page.evaluate((sel) => {
    const g = document.querySelector(sel);
    if (!g) return null;
    const ps = Array.from(g.children).filter((el) => el.classList.contains('msg-pane'));
    const sp = g.querySelector(':scope > .msg-splitter');
    if (ps.length < 2 || !sp) return { panes: ps.length, splitter: !!sp };
    const a = Math.round(ps[0].getBoundingClientRect().width), b = Math.round(ps[1].getBoundingClientRect().width);
    return { a, b, total: Math.round(g.getBoundingClientRect().width), splitterW: Math.round(sp.getBoundingClientRect().width), ratio: +(a / (a + b)).toFixed(3), order: g.children[0] === ps[0] && g.children[1] === sp && g.children[2] === ps[1] };
  }, gridSel);
}
async function dragSplitter(page, gridSel, dx) {
  const sp = page.locator(`${gridSel} > .msg-splitter`).first();
  const bb = await sp.boundingBox();
  if (!bb) throw new Error('splitter has no box in ' + gridSel);
  const cx = bb.x + bb.width / 2, cy = bb.y + Math.min(Math.max(bb.height * 0.25, 40), 160);
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + dx, cy, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(300);
}
function sendViaProxy(proxy, target) {
  return new Promise((resolve, reject) => {
    const u = new URL(target);
    const req = http.request({ host: proxy.host, port: proxy.port, method: 'GET', path: target, headers: { Host: u.host, Connection: 'close' }, timeout: 12000 }, (res) => {
      let b = ''; res.on('data', (d) => b += d); res.on('end', () => resolve({ status: res.statusCode, body: b }));
    });
    req.on('error', reject); req.setTimeout(12000, () => req.destroy(new Error('timeout'))); req.end();
  });
}
(async () => {
  const origin = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('splitter origin hit: ' + req.method + ' ' + req.url);
  });
  const ORIGIN_PORT = Number(process.env.R50_ORIGIN_PORT || 19611);
  await new Promise((r) => origin.listen(ORIGIN_PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  const page = await context.newPage();
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'r50-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(700);
    const proxyText = (await page.locator('#proxy-addr-text').innerText()).trim();
    const [ph, pp] = proxyText.split(':');
    const proxy = { host: ph || '127.0.0.1', port: Number(pp || 8080) };

    // ================= 1. Repeater splitter: exists, ordered, grip, drag =================
    await nav(page, 'repeater');
    await page.waitForSelector('#rp-grid .msg-splitter', { timeout: 10000 });
    const rp0 = await widths(page, '#rp-grid');
    if (rp0.panes !== undefined || !rp0.order || rp0.splitterW < 5 || rp0.splitterW > 16) throw new Error('rp-grid splitter wrong: ' + JSON.stringify(rp0));
    if (Math.abs(rp0.a - rp0.b) > 12) throw new Error('repeater panes should start 50/50: ' + JSON.stringify(rp0));
    const grip = await page.locator('#rp-grid > .msg-splitter .msg-splitter-grip').innerText();
    if (!grip || !/[\u2039\u203a<>]/.test(grip)) throw new Error('splitter arrow grip missing: ' + JSON.stringify(grip));
    await dragSplitter(page, '#rp-grid', 190);
    const rp1 = await widths(page, '#rp-grid');
    if (!(rp1.a > rp0.a + 150 && rp1.b < rp0.b - 150)) throw new Error('drag did not resize Repeater panes: before=' + JSON.stringify(rp0) + ' after=' + JSON.stringify(rp1));
    if (Math.abs((rp1.a + rp1.b + rp1.splitterW) - rp0.total) > 4) throw new Error('total width changed after drag: ' + rp0.total + ' vs ' + JSON.stringify(rp1));
    const savedRp = await page.evaluate(() => localStorage.getItem('dkproxy.split.rp-grid'));
    if (!savedRp || Math.abs(parseFloat(savedRp) - rp1.ratio) > 0.03) throw new Error('rp-grid ratio not saved: ' + savedRp + ' vs ' + rp1.ratio);
    await page.screenshot({ path: path.join(SHOT_DIR, 'r50-repeater-split-dragged.png') });
    step('repeaterDrag', { before: { a: rp0.a, b: rp0.b }, after: { a: rp1.a, b: rp1.b }, total: rp0.total, splitterWidth: rp1.splitterW, grip: grip.trim(), savedRatio: savedRp });

    // double-click resets to 50/50
    const spBox = await page.locator('#rp-grid > .msg-splitter').boundingBox();
    await page.mouse.dblclick(spBox.x + spBox.width / 2, spBox.y + 60);
    await page.waitForTimeout(350);
    const rpReset = await widths(page, '#rp-grid');
    if (Math.abs(rpReset.a - rpReset.b) > 14) throw new Error('double-click did not reset splitter: ' + JSON.stringify(rpReset));
    // keyboard arrows move by 2%
    await page.locator('#rp-grid > .msg-splitter').focus();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(250);
    const rpKey = await widths(page, '#rp-grid');
    if (!(rpKey.ratio > 0.52 && rpKey.ratio < 0.58)) throw new Error('keyboard ArrowRight did not widen request pane by 2% steps: ' + JSON.stringify(rpKey));
    await page.locator('#rp-grid > .msg-splitter').focus();
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await page.waitForTimeout(250);
    const rpKey2 = await widths(page, '#rp-grid');
    if (!(rpKey2.ratio < rpKey.ratio)) throw new Error('keyboard ArrowLeft did not narrow request pane: ' + JSON.stringify(rpKey2));
    step('resetAndKeyboard', { reset: { a: rpReset.a, b: rpReset.b }, afterArrowRight: { ratio: rpKey.ratio, a: rpKey.a }, afterArrowLeft: { ratio: rpKey2.ratio, a: rpKey2.a } });
    // leave a distinct ratio for reload persistence check on repeater
    await dragSplitter(page, '#rp-grid', -120);
    const rpSaved = await widths(page, '#rp-grid');

    // ================= 2. Proxy HTTP history detail splitter =================
    const seeded = await sendViaProxy(proxy, `http://127.0.0.1:${ORIGIN_PORT}/split-history`);
    if (seeded.status !== 200) throw new Error('proxy seed failed: ' + JSON.stringify(seeded));
    await page.waitForTimeout(500);
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 10000 });
    await page.waitForSelector('#hd-grid .msg-splitter', { timeout: 10000 });
    await page.waitForFunction(() => (document.querySelector('#history-detail')?.innerText || '').includes('/split-history'), null, { timeout: 8000 });
    const hd0 = await widths(page, '#hd-grid');
    if (!hd0.order) throw new Error('history grid splitter order wrong: ' + JSON.stringify(hd0));
    await dragSplitter(page, '#hd-grid', -170);
    const hd1 = await widths(page, '#hd-grid');
    if (!(hd1.a < hd0.a - 130 && hd0.a > 0)) throw new Error('history splitter drag did not shrink request pane: before=' + JSON.stringify(hd0) + ' after=' + JSON.stringify(hd1));
    const savedHd = await page.evaluate(() => localStorage.getItem('dkproxy.split.hd-grid'));
    if (!savedHd || Math.abs(parseFloat(savedHd) - hd1.ratio) > 0.03) throw new Error('hd-grid ratio not saved: ' + savedHd + ' vs ' + hd1.ratio);
    await page.screenshot({ path: path.join(SHOT_DIR, 'r50-history-split.png') });
    step('historyDetailDrag', { before: { a: hd0.a, b: hd0.b, ratio: hd0.ratio }, after: { a: hd1.a, b: hd1.b, ratio: hd1.ratio }, savedRatio: savedHd, gripVisible: true });

    // ================= 3. Logger detail splitter =================
    await nav(page, 'logger');
    await page.waitForSelector('#logger-table tbody tr', { timeout: 10000 });
    await page.locator('#logger-table tbody tr').first().click();
    await page.waitForSelector('#lg-grid .msg-splitter', { timeout: 10000 });
    const lg0 = await widths(page, '#lg-grid');
    if (!lg0.order) throw new Error('logger grid splitter order wrong: ' + JSON.stringify(lg0));
    await dragSplitter(page, '#lg-grid', 150);
    const lg1 = await widths(page, '#lg-grid');
    if (!(lg1.a > lg0.a + 110)) throw new Error('logger splitter drag did not widen request pane: before=' + JSON.stringify(lg0) + ' after=' + JSON.stringify(lg1));
    const savedLg = await page.evaluate(() => localStorage.getItem('dkproxy.split.lg-grid'));
    if (!savedLg || Math.abs(parseFloat(savedLg) - lg1.ratio) > 0.03) throw new Error('lg-grid ratio not saved: ' + savedLg + ' vs ' + lg1.ratio);
    await page.screenshot({ path: path.join(SHOT_DIR, 'r50-logger-split.png') });
    step('loggerDetailDrag', { before: { a: lg0.a, b: lg0.b, ratio: lg0.ratio }, after: { a: lg1.a, b: lg1.b, ratio: lg1.ratio }, savedRatio: savedLg });

    // ================= 3b. Target site-map detail splitter (same generic mechanism) =================
    await nav(page, 'target');
    await page.waitForSelector('#tg-tree .target-node', { timeout: 12000 });
    if (await page.locator('#tg-tree .target-node[data-kind="endpoint"]').count()) {
      await page.locator('#tg-tree .target-node[data-kind="endpoint"]').first().click();
      await page.waitForSelector('#tg-grid .msg-splitter', { timeout: 8000 });
      const tg0 = await widths(page, '#tg-grid');
      await dragSplitter(page, '#tg-grid', 120);
      const tg1 = await widths(page, '#tg-grid');
      if (!tg0.order || !(tg1.a > tg0.a + 80)) throw new Error('target splitter drag failed: ' + JSON.stringify(tg0) + ' → ' + JSON.stringify(tg1));
      step('targetDetailDrag', { before: { a: tg0.a, b: tg0.b, ratio: tg0.ratio }, after: { a: tg1.a, b: tg1.b, ratio: tg1.ratio } });
    }

    // ================= 4. Reload: ratio persists for history + repeater; re-render keeps splitter =================
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 10000 });
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 10000 });
    await page.waitForTimeout(900);
    // Repeater after reload
    await nav(page, 'repeater');
    await page.waitForSelector('#rp-grid .msg-splitter', { timeout: 10000 });
    await page.waitForTimeout(400);
    const rpReload = await widths(page, '#rp-grid');
    if (Math.abs(rpReload.ratio - rpSaved.ratio) > 0.04) throw new Error('repeater split ratio not restored after reload: saved=' + rpSaved.ratio + ' now=' + JSON.stringify(rpReload));
    // History after reload: click the seeded flow row, splitter must come back with saved ratio
    await nav(page, 'proxy');
    await page.locator('.subtab[data-sub="history"]').click();
    await page.waitForSelector('#history-table tbody tr', { timeout: 10000 });
    await page.locator('#history-table tbody tr').first().click();
    await page.waitForSelector('#hd-grid .msg-splitter', { timeout: 10000 });
    await page.waitForTimeout(400);
    const hdReload = await widths(page, '#hd-grid');
    if (Math.abs(hdReload.ratio - hd1.ratio) > 0.04) throw new Error('history split ratio not restored after reload: saved=' + hd1.ratio + ' now=' + JSON.stringify(hdReload));
    // Logger after reload
    await nav(page, 'logger');
    await page.waitForSelector('#logger-table tbody tr', { timeout: 10000 });
    await page.locator('#logger-table tbody tr').first().click();
    await page.waitForSelector('#lg-grid .msg-splitter', { timeout: 10000 });
    await page.waitForTimeout(400);
    const lgReload = await widths(page, '#lg-grid');
    if (Math.abs(lgReload.ratio - lg1.ratio) > 0.04) throw new Error('logger split ratio not restored after reload: saved=' + lg1.ratio + ' now=' + JSON.stringify(lgReload));
    step('reloadPersistence', { repeater: { saved: rpSaved.ratio, restored: rpReload.ratio }, history: { saved: hd1.ratio, restored: hdReload.ratio }, logger: { saved: lg1.ratio, restored: lgReload.ratio }, splittersRecreated: true });

    // ================= 5. Re-render after another send keeps the splitter (mutation observer path) =================
    await nav(page, 'repeater');
    await page.waitForSelector('#rp-grid textarea.msg-textarea', { timeout: 10000 });
    await page.waitForTimeout(300);
    await page.locator('#rp-send').click();
    await page.waitForFunction(() => !/Sending/.test(document.querySelector('#rp-status')?.textContent || '') && /\d{3}|error/i.test(document.querySelector('#rp-status')?.textContent || ''), null, { timeout: 12000 }).catch(() => {});
    await page.waitForTimeout(600);
    const rpAfterSend = await widths(page, '#rp-grid');
    if (!rpAfterSend.order) throw new Error('splitter missing after Repeater re-render: ' + JSON.stringify(rpAfterSend));
    if (Math.abs(rpAfterSend.ratio - rpReload.ratio) > 0.05) throw new Error('ratio lost after re-render: ' + JSON.stringify(rpAfterSend));
    step('rerenderKeepsSplitter', { ratioBefore: rpReload.ratio, ratioAfter: rpAfterSend.ratio, splitterStillBetweenPanes: true });

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R50 SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r50-failure.png') }); } catch (_) {}
  } finally {
    await context.close(); await browser.close(); origin.close();
  }
  fs.writeFileSync(path.join(SHOT_DIR, 'r50-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
