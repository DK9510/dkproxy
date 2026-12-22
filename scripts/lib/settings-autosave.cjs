// R79 P34 — settings pages save themselves; there is no Save settings button any more.
// A change marks the page dirty SYNCHRONOUSLY (body.dataset.*Dirty = "1") and the debounced write
// clears it once SaveSettings has returned, so waiting for "not dirty" is race-free: it resolves
// either when the pending write lands or immediately when nothing was pending.
//
//   const auto = require('./lib/settings-autosave.cjs');
//   await page.locator('#set-proxy-port').fill('8099');
//   await auto.saved(page);            // wait for the autosave to land
async function waitClean(page, flag, timeout) {
  await page.waitForFunction((k) => document.body.dataset[k] !== '1', flag, { timeout: timeout || 10000 });
  await page.waitForTimeout(60);
}
module.exports = {
  saved: (page, opts) => waitClean(page, 'settingsDirty', opts && opts.timeout),
  mrSaved: (page, opts) => waitClean(page, 'mrDirty', opts && opts.timeout),
  extSaved: (page, opts) => waitClean(page, 'extSettingsDirty', opts && opts.timeout),
  bcSaved: (page, opts) => waitClean(page, 'bcSettingsDirty', opts && opts.timeout),
};
