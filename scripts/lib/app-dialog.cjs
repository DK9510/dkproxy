// R79 P10 — smoke helper for dkproxy's in-app dialogs.
//
// dkproxy no longer calls window.prompt / confirm / alert (they render as "127.0.0.1:59270 says …"
// browser boxes). Every dialog is the app's own card (#app-dialog-overlay / #app-dialog-ok /
// #app-dialog-cancel / #app-dialog-input), so Playwright's page.on('dialog') never fires — smokes
// answer the card through this helper instead.
//
//   const dlg = require('./lib/app-dialog.cjs');
//   await dlg.install(page);                       // once, right after newPage() — auto-accepts
//   await dlg.plan(page, { accept: true, value: 'x' });  // one-shot answer (page.once('dialog'))
//   await dlg.setDefault(page, { accept: false });       // default for later cards (page.on)
//   const t = await dlg.text(page);                // { title, message, label, input, ok, cancel }
//
// The plan queue lives in Node (not in the page) so a plan registered before page.goto() still
// applies; a browser-side ticker asks Node for the next answer via page.exposeFunction.
const STATE = new WeakMap();

const TICKER = () => {
  if (window.__dkDialogTicker) return;
  window.__dkDialogTicker = setInterval(async () => {
    const ov = document.querySelector("#app-dialog-overlay");
    if (!ov || ov.hidden || window.__dkDialogBusy) return;
    window.__dkDialogBusy = true;
    try {
      const plan = await window.__dkDialogAsk();
      if (!plan) return;
      const input = ov.querySelector("#app-dialog-input");
      if (input && plan.value !== null && plan.value !== undefined) {
        input.value = String(plan.value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
      const btn = ov.querySelector(plan.accept === false ? "#app-dialog-cancel" : "#app-dialog-ok");
      if (btn) btn.click();
    } catch (_) {} finally {
      window.__dkDialogBusy = false;
    }
  }, 40);
};

async function install(page, def) {
  if (STATE.has(page)) return;
  // def:null (or false) = nothing is answered unless a plan is queued (the smoke drives the card itself).
  const st = { queue: [], def: def === null || def === false ? null : Object.assign({ accept: true, value: null }, def || {}), paused: false };
  STATE.set(page, st);
  await page.exposeFunction("__dkDialogAsk", () => (st.paused ? null : (st.queue.length ? st.queue.shift() : st.def)));
  await page.addInitScript(TICKER);
  try { await page.evaluate(TICKER); } catch (_) {}
}

function stateOf(page) {
  const st = STATE.get(page);
  if (!st) throw new Error("app-dialog.cjs: call install(page) first");
  return st;
}

async function plan(page, p) {
  stateOf(page).queue.push(Object.assign({ accept: true, value: null }, p || {}));
}

async function setDefault(page, p) {
  stateOf(page).def = Object.assign({ accept: true, value: null }, p || {});
}

async function pause(page) { stateOf(page).paused = true; }
async function resume(page) { stateOf(page).paused = false; }

// text() reads the card that is currently open (for assertions such as the About dialog).
async function text(page) {
  return await page.evaluate(() => {
    const ov = document.querySelector("#app-dialog-overlay");
    if (!ov || ov.hidden) return null;
    const q = (s) => ov.querySelector(s);
    return {
      title: q("#app-dialog-title") ? q("#app-dialog-title").textContent.trim() : "",
      message: q("#app-dialog-msg") && !q("#app-dialog-msg").hidden ? q("#app-dialog-msg").textContent : "",
      label: q("#app-dialog-label") && !q("#app-dialog-label").hidden ? q("#app-dialog-label").textContent.trim() : "",
      inputVisible: !!q("#app-dialog-field") && !q("#app-dialog-field").hidden,
      input: q("#app-dialog-input") ? q("#app-dialog-input").value : "",
      ok: q("#app-dialog-ok") ? q("#app-dialog-ok").textContent.trim() : "",
      cancel: q("#app-dialog-cancel") && !q("#app-dialog-cancel").hidden ? q("#app-dialog-cancel").textContent.trim() : "",
    };
  });
}

async function waitOpen(page, timeout = 5000) {
  await page.waitForFunction(() => {
    const ov = document.querySelector("#app-dialog-overlay");
    return !!ov && !ov.hidden;
  }, null, { timeout });
  return await text(page);
}

async function waitClosed(page, timeout = 5000) {
  await page.waitForFunction(() => {
    const ov = document.querySelector("#app-dialog-overlay");
    return !ov || ov.hidden;
  }, null, { timeout });
}

// answer() plans an answer, waits for the card, and waits for it to close again.
async function answer(page, p) {
  await plan(page, p);
  const t = await waitOpen(page);
  await waitClosed(page);
  return t;
}

module.exports = { install, plan, setDefault, text, waitOpen, waitClosed, answer, pause, resume };
