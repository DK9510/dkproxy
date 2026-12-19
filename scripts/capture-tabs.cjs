// R79: capture one PNG per dkproxy top-level tab at Burp's window size, so a vision model can
// compare the two apps view-by-view.
//
//   UI_BASE=http://127.0.0.1:19245 node scripts/capture-tabs.cjs [outDir]
//
// Deliberately NOT named ui-desktop-*.cjs: the audit loop globs that prefix and this is a capture
// tool, not an assertion suite.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const fs = require('fs');
const path = require('path');

const BASE = process.env.UI_BASE || 'http://127.0.0.1:19245';
const OUT = process.argv[2] || 'D:/dkproxy/analysis/tmp/dkproxy-r79';
const TABS = ['target', 'dashboard', 'proxy', 'scanner', 'repeater', 'intruder', 'collaborator',
  'sequencer', 'decoder', 'comparer', 'logger', 'organizer', 'agents', 'locator', 'extensions',
  'discover', 'settings'];

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1030 } });
  await page.goto(BASE + '/', { waitUntil: 'networkidle' });
  await page.waitForTimeout(1500);
  const results = [];
  for (let i = 0; i < TABS.length; i++) {
    const tab = TABS[i];
    const sel = `#nav-tabs .nav-tab[data-tab="${tab}"]`;
    if (await page.locator(sel).count() === 0) {
      results.push({ tab, skipped: 'no such tab' });
      continue;
    }
    await page.locator(sel).click();
    await page.waitForTimeout(1300);
    const name = `${String(i).padStart(2, '0')}-${tab}`;
    const file = path.join(OUT, name + '.png');
    await page.screenshot({ path: file });
    results.push({ tab, file, activeTab: await page.locator('#nav-tabs .nav-tab.active').getAttribute('data-tab') });
  }
  fs.writeFileSync(path.join(OUT, 'index.json'), JSON.stringify({ base: BASE, shots: results }, null, 2));
  console.log(JSON.stringify(results.map((r) => r.tab + ':' + (r.activeTab || r.skipped)), null, 0));
  await browser.close();
})().catch((e) => { console.error('CAPTURE FAILED', e.message); process.exit(1); });
