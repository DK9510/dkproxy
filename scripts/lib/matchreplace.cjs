// R79 P61 — shared helpers for the Burp-style Match and replace page: rules are created and edited
// through the "Add / Edit match/replace rule" dialog (Settings mode: regex | literal, Script mode),
// the two rule lists are read-only tables (HTTP rules + WebSocket rules).
//
// Smoke code that used to type into inline cells now calls addRule()/editRule() and reads the rows
// back with ruleRows()/ruleTable().

const MODE_LABEL = { regex: 'Regex', literal: 'Literal', script: 'Script' };

async function openMatchReplace(page) {
  await page.locator('#nav-tabs .nav-tab[data-tab="proxy"]').click();
  await page.locator('.subtab[data-sub="matchreplace"]').click();
  await page.waitForSelector('#mr-add', { timeout: 10000 });
  await page.waitForTimeout(300);
}

async function dialogFill(page, def) {
  const mode = def.mode || 'regex';
  await page.waitForSelector('#mr-dialog-overlay .mr-dialog', { timeout: 8000 });
  if (def.kind) await page.locator('#mr-f-kind').selectOption(def.kind);
  if (def.name !== undefined) await page.locator('#mr-f-name').fill(def.name);
  if (def.comment !== undefined) await page.locator('#mr-f-comment').fill(def.comment);
  await page.locator(mode === 'script' ? '#mr-tab-script' : '#mr-tab-settings').click();
  if (mode === 'script') {
    await page.locator('#mr-f-script').fill(def.script || '');
  } else {
    await page.locator('#mr-f-pattern').fill(def.pattern || '');
    await page.locator('#mr-f-replacement').fill(def.replacement || '');
    const box = page.locator('#mr-f-regex');
    if (mode === 'regex' && !(await box.isChecked())) await box.check();
    if (mode === 'literal' && (await box.isChecked())) await box.uncheck();
    if (def.filter !== undefined) await page.locator('#mr-f-filter').fill(def.filter);
  }
  await page.waitForTimeout(150);
}

async function addRule(page, def) {
  const scope = def.scope === 'ws' ? 'ws' : 'http';
  await page.locator(scope === 'ws' ? '#mrws-add' : '#mr-add').click();
  await dialogFill(page, def);
  await page.locator('#mr-ok').click();
  await page.waitForFunction(() => !document.querySelector('#mr-dialog-overlay'), null, { timeout: 8000 });
  await page.waitForTimeout(200);
}

async function editRule(page, scope, index, def) {
  const tableSel = scope === 'ws' ? '#mr-ws-table' : '#mr-http-table';
  const row = page.locator(`${tableSel} tbody tr[data-idx="${index}"]`);
  await row.click();
  await page.waitForTimeout(120);
  await page.locator(scope === 'ws' ? '#mrws-edit' : '#mr-edit').click();
  await dialogFill(page, def);
  await page.locator('#mr-ok').click();
  await page.waitForFunction(() => !document.querySelector('#mr-dialog-overlay'), null, { timeout: 8000 });
  await page.waitForTimeout(200);
}

async function ruleTable(page, scope) {
  const tableSel = scope === 'ws' ? '#mr-ws-table' : '#mr-http-table';
  return page.evaluate((sel) => {
    const t = document.querySelector(sel);
    if (!t) return { heads: [], rows: [] };
    const heads = Array.from(t.querySelectorAll('thead th')).map((th) => th.textContent.trim());
    const rows = Array.from(t.querySelectorAll('tbody tr')).filter((tr) => tr.dataset.idx !== undefined).map((tr) => ({
      idx: Number(tr.dataset.idx),
      cells: Array.from(tr.cells).map((c) => (c.querySelector('input') ? (c.querySelector('input').checked ? 'on' : 'off') : c.textContent.trim())),
    }));
    return { heads, rows };
  }, tableSel);
}

// ruleCells returns the rows of a scope as plain arrays (the Enabled checkbox reads "on"/"off").
async function ruleRows(page, scope) {
  const t = await ruleTable(page, scope || 'http');
  return t.rows.map((r) => r.cells);
}

// ruleCol returns one column of a scope's rows, picked by header label.
async function ruleCol(page, scope, head) {
  const t = await ruleTable(page, scope || 'http');
  const i = t.heads.indexOf(head);
  if (i < 0) throw new Error(`column ${head} not in ${JSON.stringify(t.heads)}`);
  return t.rows.map((r) => r.cells[i]);
}

async function ruleCount(page, scope) {
  return (await ruleTable(page, scope || 'http')).rows.length;
}

// kindValues opens the dialog for a scope, reads the Type select's option values, and cancels.
async function kindValues(page, scope) {
  await page.locator(scope === 'ws' ? '#mrws-add' : '#mr-add').click();
  await page.waitForSelector('#mr-dialog-overlay .mr-dialog', { timeout: 8000 });
  const values = await page.locator('#mr-f-kind option').evaluateAll((els) => els.map((e) => e.value));
  await page.locator('#mr-cancel').click();
  await page.waitForFunction(() => !document.querySelector('#mr-dialog-overlay'), null, { timeout: 8000 });
  await page.waitForTimeout(150);
  return values;
}

module.exports = { openMatchReplace, addRule, editRule, ruleTable, ruleRows, ruleCol, ruleCount, kindValues, dialogFill, MODE_LABEL };
