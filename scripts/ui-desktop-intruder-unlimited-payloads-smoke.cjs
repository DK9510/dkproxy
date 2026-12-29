// R79 P68 — no payload-count limit: a 250,001-line wordlist (over the old 200,000 cap) and an
// 11 MB wordlist (over the old 10 MiB file cap) both load into a Runtime file payload set with the
// real payload count, and Max requests defaults to 0 = unlimited.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const fs = require('fs');
const path = require('path');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
const tidy = (t) => String(t || '').replace(/\s+/g, ' ').trim();
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(300); }
async function setTemplate(page, text) { const ta = page.locator('#it-grid textarea.msg-textarea').first(); await ta.waitFor({ timeout: 8000 }); await ta.fill(text); await page.waitForTimeout(200); }

(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const dir = fs.mkdtempSync(path.join(SHOT_DIR, 'r79p68-'));
  const many = path.join(dir, 'many.txt');
  const manyLines = 250001;
  const manyBody = Array.from({ length: manyLines }, (_, i) => 'word' + i).join('\n') + '\n';
  fs.writeFileSync(many, manyBody);
  const huge = path.join(dir, 'huge.txt');
  const longLine = 'A'.repeat(55000);
  const hugeLines = 200;
  fs.writeFileSync(huge, Array.from({ length: hugeLines }, () => longLine).join('\n') + '\n'); // ~11 MB

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'r79p68-' + Date.now();
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(600);

    await nav(page, 'intruder');
    await page.waitForSelector('#it-host', { timeout: 10000 });
    await page.locator('#it-host').fill('127.0.0.1');
    await page.locator('#it-port').fill('19768');
    await page.locator('#it-scheme').selectOption('http');
    await setTemplate(page, 'GET /i?p=~p~ HTTP/1.1\nHost: 127.0.0.1:19768\n\n');
    await page.locator('.pset-type').first().selectOption('file');
    await page.waitForSelector('.pset-browse', { timeout: 6000 });

    // ---- 1) Max requests defaults to 0 = unlimited ----
    const maxVal = await page.locator('#it-max').inputValue();
    const maxPh = await page.locator('#it-max').getAttribute('placeholder');
    if (maxVal !== '0') throw new Error('Max requests default should be 0 (unlimited): ' + maxVal);
    if (!/unlimited/i.test(maxPh || '')) throw new Error('Max requests placeholder should say 0 = unlimited: ' + maxPh);
    step('maxRequestsUnlimited', { value: maxVal, placeholder: maxPh });

    // ---- 2) a 250,001-line wordlist: the real count shows, no cap ----
    const pathInput = page.locator('.pset-field[data-k="path"]').first();
    await pathInput.fill(many);
    await pathInput.press('Tab');
    await page.waitForFunction((n) => (document.querySelector('#it-payload-count')?.textContent || '').trim() === String(n), manyLines, { timeout: 20000 });
    const st1 = tidy(await page.locator('.pset-file-status').first().innerText());
    if (!new RegExp('^' + manyLines + ' payload\\(s\\) · \\d+ bytes$').test(st1)) throw new Error('status line for the 250k file: ' + st1);
    if (/limit|more than|too large/i.test(st1)) throw new Error('a limit message is still shown: ' + st1);
    step('manyLinesAccepted', { lines: manyLines, count: tidy(await page.locator('#it-payload-count').innerText()), status: st1 });

    // ---- 3) an 11 MB wordlist (over the old 10 MiB cap) ----
    await pathInput.fill(huge);
    await pathInput.press('Tab');
    await page.waitForFunction((n) => (document.querySelector('#it-payload-count')?.textContent || '').trim() === String(n), hugeLines, { timeout: 30000 });
    const st2 = tidy(await page.locator('.pset-file-status').first().innerText());
    if (!new RegExp('^' + hugeLines + ' payload\\(s\\) · \\d+ bytes$').test(st2)) throw new Error('status line for the 11 MB file: ' + st2);
    const sizeText = Number((/· (\d+) bytes/.exec(st2) || [])[1] || 0);
    if (sizeText <= 10 * 1024 * 1024) throw new Error('fixture should be over 10 MiB: ' + st2);
    step('bigFileAccepted', { lines: hugeLines, bytes: sizeText, status: st2 });

    await page.screenshot({ path: path.join(SHOT_DIR, 'r79p68-unlimited-payloads.png') });
    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R79P68 SMOKE FAILED:', results.failure);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r79p68-failure.png') }); } catch (_) {}
  } finally {
    await browser.close();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
