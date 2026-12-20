// R79 P13 — Intruder side panels: the Payloads / Resource pool / Settings panels show one at a time
// and the side tab toggles the panel (Burp's behaviour). Smokes that drive controls in one panel
// call showPane(page, name) to bring it into view before interacting with it.
async function showPane(page, name) {
  const btn = page.locator(`#it-rail .it-rail-btn[data-itrail="${name}"]`).first();
  if (!(await btn.count())) return;
  const active = await btn.evaluate((b) => b.classList.contains('active'));
  if (!active) {
    await btn.click();
    await page.waitForTimeout(220);
  }
  await page
    .waitForFunction((n) => {
      const p = document.querySelector(`#it-right .it-pane[data-itpane="${n}"]`);
      return !!p && !p.hidden;
    }, name, { timeout: 6000 })
    .catch(() => {});
}

// Which side panel holds a given Intruder control, so smokes can ask for the right one.
const PANE_OF = {
  'it-grep': 'settings', 'it-extract': 'settings', 'it-concurrency': 'settings', 'it-delay': 'settings',
  'it-max': 'settings', 'it-follow': 'settings', 'it-record': 'settings', 'it-retries': 'settings',
  'it-retry-delay': 'settings', 'it-grep-payloads': 'settings', 'it-grep-case': 'settings',
  'it-grep-exclude-headers': 'settings', 'it-auto-match': 'settings', 'it-auto-error': 'settings',
  'it-save-attack': 'settings', 'it-delete-attack': 'settings', 'it-export-attack': 'settings',
  'it-import-attack': 'settings', 'it-saved': 'settings',
  'pool-new': 'pool', 'pool-name': 'pool', 'pool-max': 'pool', 'pool-delay': 'pool', 'pool-random': 'pool',
  'pool-increment': 'pool', 'pool-throttle': 'pool', 'pool-save': 'pool', 'pool-cancel': 'pool',
  'pool-edit': 'pool', 'it-pool-table': 'pool',
  'it-processing': 'payloads', 'it-pos-filter': 'payloads', 'it-type-summary': 'payloads', 'it-add-set': 'payloads',
  'it-url-encode': 'payloads', 'it-url-chars': 'payloads',
};

module.exports = { showPane, PANE_OF };
