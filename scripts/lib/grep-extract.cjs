// R79 P30 — helpers for Burp's "Define extract grep item" dialog (Intruder → Settings → Grep – Extract).
// The dialog fetches the live response for the Intruder request, so every helper waits for the fetch
// status before touching the fields.
const STATUS_SETTLED = () => {
  const t = (document.querySelector('#ge-status') || {}).textContent || '';
  return /ms ·|Failed|failed/.test(t);
};

async function openGrepExtractDialog(page) {
  if (!(await page.locator('#grep-extract-dialog').count())) await page.locator('#it-extract-add').click();
  await page.waitForSelector('#grep-extract-dialog .grep-extract-dialog', { timeout: 8000 });
  await page.waitForFunction(STATUS_SETTLED, null, { timeout: 25000 });
  return page.locator('#grep-extract-dialog');
}

// addRegex adds one "Extract from regex group" item and waits for the dialog to close.
async function addGrepExtractRegex(page, regex, opts = {}) {
  await openGrepExtractDialog(page);
  await page.locator('#ge-mode-regex').check();
  await page.locator('#ge-regex').fill(regex);
  if (opts.caseSensitive) await page.locator('#ge-case-sensitive').check();
  if (opts.excludeHeaders) await page.locator('#ge-exclude-headers').check();
  await page.locator('#ge-ok').click();
  await page.waitForSelector('#grep-extract-dialog', { state: 'detached', timeout: 8000 });
}

// addGrepExtractStartEnd adds one "Define start and end" item.
async function addGrepExtractStartEnd(page, startAfter, endDelimiter) {
  await openGrepExtractDialog(page);
  if (!(await page.locator('#ge-mode-start-end').isChecked())) await page.locator('#ge-mode-start-end').check();
  await page.locator('#ge-start-after').fill(startAfter);
  await page.locator('#ge-end').fill(endDelimiter);
  await page.locator('#ge-ok').click();
  await page.waitForSelector('#grep-extract-dialog', { state: 'detached', timeout: 8000 });
}

// selectInResponse selects [start, end) in the dialog's response pane and fires the events the
// dialog listens for, which is what "Update config based on selection below" reacts to.
async function selectInGrepExtractResponse(page, needle) {
  const ok = await page.evaluate((n) => {
    const ta = document.querySelector('#ge-response');
    if (!ta) return false;
    const i = ta.value.indexOf(n);
    if (i < 0) return false;
    ta.focus();
    ta.setSelectionRange(i, i + n.length);
    ta.dispatchEvent(new Event('select', { bubbles: true }));
    return true;
  }, needle);
  if (!ok) throw new Error('could not select ' + JSON.stringify(needle) + ' in the fetched response');
  await page.waitForTimeout(350);
}

module.exports = { openGrepExtractDialog, addGrepExtractRegex, addGrepExtractStartEnd, selectInGrepExtractResponse };
