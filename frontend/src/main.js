import { App } from "../bindings/dkproxy";
import { Events } from "@wailsio/runtime";
import "./style.css";

const NATIVE_MENU_EVENT = "dkproxy:menu";

// ---------------------------------------------------------------------------
// dkproxy desktop frontend — one embedded WebView, Go backend via Wails bindings.
// No web server / REST / browser mode. Light dense UI; own assets/text.
// ---------------------------------------------------------------------------

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const clone = (obj) => JSON.parse(JSON.stringify(obj));
function esc(s) {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
function errorMsg(e) {
  if (!e) return "unknown error";
  if (typeof e === "string") return e;
  if (e.message) return e.message;
  try { return JSON.stringify(e); } catch (_) { return String(e); }
}
let toastTimer = null;
// ---------------------------------------------------------------------------
// R79 P10 — in-app dialogs (Burp-style) instead of window.prompt / confirm / alert
// ---------------------------------------------------------------------------
// The browser's native boxes render as "127.0.0.1:59270 says …" popups, which look like an
// injected alert rather than part of the app. Every prompt / confirm / alert goes through these
// helpers: a titled card with a message, an optional text field and Cancel / Confirm buttons
// (Burp's "Rename task" dialog). The promise resolves with { ok, value }.
let appDialogOpen = null;

function appDialogEnsure() {
  let root = $("#app-dialog-overlay");
  if (root) return root;
  root = document.createElement("div");
  root.id = "app-dialog-overlay";
  root.className = "app-dialog-overlay";
  root.hidden = true;
  root.innerHTML = `<div class="app-dialog" role="dialog" aria-modal="true" aria-labelledby="app-dialog-title">
      <div class="app-dialog-head"><b id="app-dialog-title"></b></div>
      <div class="app-dialog-body">
        <div class="app-dialog-msg" id="app-dialog-msg"></div>
        <label class="app-dialog-field" id="app-dialog-field"><span id="app-dialog-label"></span><input type="text" id="app-dialog-input" spellcheck="false" autocomplete="off"></label>
      </div>
      <div class="app-dialog-foot"><button type="button" class="btn sm" id="app-dialog-cancel">Cancel</button><button type="button" class="btn sm primary" id="app-dialog-ok">Confirm</button></div>
    </div>`;
  document.body.appendChild(root);
  root.addEventListener("mousedown", (e) => { if (e.target === root) appDialogFinish(false); });
  $("#app-dialog-cancel", root).addEventListener("click", () => appDialogFinish(false));
  $("#app-dialog-ok", root).addEventListener("click", () => appDialogFinish(true));
  root.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); appDialogFinish(false); }
    else if (e.key === "Enter") {
      if (e.target && e.target.id === "app-dialog-cancel") return; // the button's own click handles it
      e.preventDefault(); e.stopPropagation(); appDialogFinish(true);
    }
  });
  return root;
}

function appDialogFinish(ok) {
  const cur = appDialogOpen;
  if (!cur) return;
  appDialogOpen = null;
  const root = $("#app-dialog-overlay");
  const val = cur.opts.kind === "prompt" ? String($("#app-dialog-input").value) : "";
  if (root) root.hidden = true;
  cur.resolve(ok ? { ok: true, value: val } : { ok: false, value: "" });
}

function appDialog(opts) {
  const o = Object.assign({ kind: "confirm", title: "", message: "", label: "", value: "", placeholder: "", okLabel: "Confirm", cancelLabel: "Cancel" }, opts || {});
  return new Promise((resolve) => {
    if (appDialogOpen) appDialogFinish(false); // one dialog at a time
    const root = appDialogEnsure();
    $("#app-dialog-title", root).textContent = o.title || "dkproxy";
    const msg = $("#app-dialog-msg", root);
    msg.textContent = o.message || "";
    msg.hidden = !o.message;
    const isPrompt = o.kind === "prompt";
    $("#app-dialog-field", root).hidden = !isPrompt;
    const okBtn = $("#app-dialog-ok", root), cancelBtn = $("#app-dialog-cancel", root);
    okBtn.textContent = o.okLabel || (isPrompt ? "OK" : "Confirm");
    cancelBtn.textContent = o.cancelLabel || "Cancel";
    cancelBtn.hidden = o.kind === "alert";
    if (isPrompt) {
      const lab = $("#app-dialog-label", root);
      lab.textContent = o.label || "";
      lab.hidden = !o.label;
      const inp = $("#app-dialog-input", root);
      inp.value = o.value == null ? "" : String(o.value);
      inp.placeholder = o.placeholder || "";
    }
    appDialogOpen = { resolve, opts: o };
    root.hidden = false;
    const focusEl = isPrompt ? $("#app-dialog-input", root) : okBtn;
    setTimeout(() => { try { focusEl.focus(); if (isPrompt) focusEl.select(); } catch (_) {} }, 0);
  });
}

// appPrompt resolves with the entered string, or null when cancelled (like window.prompt).
async function appPrompt(opts) { const r = await appDialog(Object.assign({ kind: "prompt", okLabel: "OK" }, opts || {})); return r.ok ? r.value : null; }
// appConfirm resolves true/false (like window.confirm).
async function appConfirm(opts) { const r = await appDialog(Object.assign({ kind: "confirm" }, typeof opts === "string" ? { message: opts } : (opts || {}))); return r.ok; }
// appAlert resolves when acknowledged (like window.alert, one Close button).
async function appAlert(opts) { await appDialog(Object.assign({ kind: "alert", okLabel: "Close" }, typeof opts === "string" ? { message: opts } : (opts || {}))); }

function toast(message, kind = "") {
  const el = $("#toast");
  if (!el) return;
  el.textContent = message;
  el.className = "toast " + kind;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3200);
}
async function call(fn, ...args) {
  try { return await fn(...args); }
  catch (e) { const msg = errorMsg(e); toast(msg, "error"); throw e; }
}
const STATUS_TEXT = {
  100: "Continue", 101: "Switching Protocols", 200: "OK", 201: "Created", 204: "No Content", 206: "Partial Content",
  301: "Moved Permanently", 302: "Found", 303: "See Other", 304: "Not Modified", 307: "Temporary Redirect", 308: "Permanent Redirect",
  400: "Bad Request", 401: "Unauthorized", 403: "Forbidden", 404: "Not Found", 405: "Method Not Allowed", 408: "Request Timeout", 413: "Payload Too Large", 429: "Too Many Requests",
  500: "Internal Server Error", 501: "Not Implemented", 502: "Bad Gateway", 503: "Service Unavailable", 504: "Gateway Timeout",
};
function statusText(code) { return STATUS_TEXT[code] || ""; }
function fmtTime(ms) {
  if (!ms) return "";
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
function fmtSize(n) {
  n = Number(n) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} kB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}
function hasQuery(path) { return String(path || "").includes("?"); }
function headerVal(headers, name) {
  for (const h of headers || []) if (String(h.name).toLowerCase() === name.toLowerCase()) return h.value;
  return "";
}
function parseQueryPairs(path) {
  const q = String(path || "").split("?")[1];
  if (!q) return [];
  const out = [];
  for (const part of q.split("&")) {
    if (!part) continue;
    const i = part.indexOf("=");
    let k = i >= 0 ? part.slice(0, i) : part;
    let v = i >= 0 ? part.slice(i + 1) : "";
    try { k = decodeURIComponent(k.replace(/\+/g, " ")); } catch (_) {}
    try { v = decodeURIComponent(v.replace(/\+/g, " ")); } catch (_) {}
    out.push([k, v]);
  }
  return out;
}
function parseCookieHeader(cookie) {
  if (!cookie) return [];
  return cookie.split(";").map((s) => s.trim()).filter(Boolean).map((s) => {
    const i = s.indexOf("=");
    return i >= 0 ? [s.slice(0, i), s.slice(i + 1)] : [s, ""];
  });
}

// ---------------------------------------------------------------------------
// state
// ---------------------------------------------------------------------------
const state = {
  tab: "proxy",
  proxySub: "intercept",
  health: { status: "loading", proxyRunning: false, proxyAddr: "", flows: 0, pendingIntercepts: 0 },
  settings: null,
  project: null,
  projects: [],
  projectMenuOpen: false,

  flows: [],
  totalFlows: 0,
  selectedFlowId: null,
  selectedFlow: null,
  historyQuery: "",
  historyMethod: "",
  historyScopeOnly: false,
  historyMethods: [],
  historyMime: "",
  historyStatus: "",
  historyParamsOnly: false,
  historyHasResponse: false,
  historyAnnotated: false,
  historySearchRegex: false,
  historySearchCase: false,
  historySearchNegate: false,
  historyFilterEnabled: true,
  historyFilterLoaded: false,
  historyLoading: false,

  intercepts: [],
  selectedInterceptId: null,
  interceptEdit: null,
  interceptEditors: { req: null, resp: null },
  interceptKey: "",
  interceptBusy: false,

  logs: [],
  showLogs: false,
  logsOpen: false,

  repeater: {
    loaded: false, loading: false, tabs: [], activeId: null, nextLocalId: -1, busy: false, responseByTabId: {}, historyByTabId: {}, historyLoaded: {}, sendMode: "tab", ddDocBound: false, inFlightKeys: [], status: "",
    closedTabs: [], collapsedGroups: [],
  },
  intruder: {
    attackType: "sniper",
    request: { scheme: "http", host: "example.com", port: 80, method: "GET", path: "/~position~", headers: [], bodyText: "", protocol: "auto" },
    payloadSets: [{ type: "list", valuesText: "a\nb", path: "", from: 1, to: 10, step: 1, pad: 0, caseMode: "upper", charset: "", minLen: 1, maxLen: 2, dateFormat: "yyyy-MM-dd", fromDate: "2026-01-01", toDate: "2026-01-05", count: 5 }],
    processingText: "",
    concurrency: 8,
    delayMs: 0,
    maxRequests: 1000,
    grepMatch: "",
    grepExtract: "", grepPayloads: false, grepCaseSensitive: false, grepExcludeHeaders: false,
    recordFlows: true,
    followRedirects: false,
    retries: 0,
    retryDelayMs: 100,
  resourcePoolId: 0,
  autoPauseOnMatch: false,
  autoPauseOnError: false,
  paused: false, pauseReason: "", pausedIndex: -1, runKey: "", pollTimer: null, stopping: false,
  savedAttacks: [],
    resourcePools: [],
    attackName: "", selectedAttackId: 0,
    metaLoaded: false,
    popup: { open: false, title: "", status: "", result: null, selectedIndex: null, flowCache: {}, runId: 0, taskId: 0, source: "" },
    poolDraft: null,
    result: null,
    runs: [], runsLoaded: false, displayedRunId: 0, resultPersisted: false,
    tabs: null, activeTabId: null, nextTabId: 1,
    busy: false,
    status: "",
    editor: null,
  },
  collaborator: {
    loaded: false, running: false, stateBind: "127.0.0.1", statePort: 8099, stateBaseURL: "", listenerAddr: "", error: "",
    bind: "127.0.0.1", port: 8099, baseURL: "", payloads: [], mintCount: 3,
    interactions: [], total: 0, selectedId: null, polling: true, lastSync: 0, busy: false,
    proto: "all", search: "", is: null, isMintCount: 3, isBusy: false, isPolling: false, isSaving: false, isLastPoll: 0,
  },
  locator: {
    type: "text", text: "", regex: false, matchCase: false, invert: false,
    requestHeaders: true, requestBody: true, responseHeaders: true, responseBody: true,
    scopeOnly: false, limit: 200, result: null, busy: false, selectedFlowId: null, watch: null, watchLoaded: false, watchEpoch: 0, saved: [], savedLoaded: false, selectedSavedId: 0,
  },
  poc: {
    kind: "csrf", flowId: 0, flowLabel: "", html: "", mode: "", error: "", busy: false,
    autoSubmit: true, targetUrl: "", opacity: 70, offsetX: 0, offsetY: 0, decoyText: "Click here",
  },

  agents: { loaded: false, state: null, selectedId: 0, newToken: "", newAgentName: "", formOpen: false, newName: "", error: "" },
  extensions: { loaded: false, items: [], hooks: [], store: [], settings: { defaultLanguage: "javascript", autoEnable: true }, tab: "installed", selectedId: 0, editing: null, isNew: false, error: "", nextStep: "" },
  scanWizard: {
    open: false, loaded: false, loading: false, step: 1, profile: "balanced",
    profiles: [], activeChecks: [], passiveCount: 0, targetUrl: "", recentTargets: [],
    customChecks: null, maxRequests: 80, busy: false, canceling: false, runKey: "",
    startedAt: 0, outcome: null, error: "",
  },
  sequencer: {
    sub: "live", text: "", decodeBase64: false, deviation: 5, padShort: false, padChar: "0", result: null, busy: false,
    capture: { url: "", method: "GET", regex: "", count: 40, delayMs: 0, headers: "", body: "", status: "", error: "", threads: 1, throttleMs: 0 },
    disabledTests: [],
  },
  settingsSaveStatus: "",

  target: {
    sub: "sitemap", flows: [], hosts: [], selectedHost: "", selectedFlowId: null, selectedFlow: null,
    crawlDepth: 2, crawlMaxUrls: 40, crawling: false, crawlKey: "", lastCrawl: null,
    selectedPath: "__host__", selectedPathKind: "host", collapsed: [], issues: [], issuesLoading: false, view: "url", search: "", selectedIssueId: 0,
    hide4xx: false, hideStatic: false, hideNonGet: false, includeDraft: null, excludeDraft: null, scopeStatus: "", loading: false,
  },
  logger: {
    flows: [], total: 0, tool: "", method: "", query: "", selectedFlowId: null, selectedFlow: null,
    hideNonGet: false, loading: false,
    mode: "http", wsMessages: [], wsTotal: 0, wsDirection: "", selectedWsId: null, wsSelected: null,
  },
  organizer: {
    items: [], collections: ["Inbox"], collection: "Inbox", status: "", query: "", tool: "", collectionSearch: "", selectedId: null, selectedItem: null, loading: false,
    checkedIds: [], moveTarget: "",
  },
  dashboard: { tasks: [], health: null, loaded: false, filter: "", selectedTaskId: 0, rightTab: "summary", issues: [], issuesTotal: 0, issuesLoaded: false, issuesLoading: false, issuesError: "" },
  matchReplace: { rules: null, inScopeOnly: false, status: "" },
  decoder: { ops: null, op: "base64_decode", input: "", output: "", error: "", binary: false, hints: [], hintTimer: null,
    recipe: [], recipeLoaded: false, recipeAuto: true, recipeResults: [], recipeNote: "", recipeTimer: null,
    history: [], historyLoaded: false },
  comparer: { mode: "lines", left: "", right: "", result: null, hexResult: null, flows: null, error: "", activeSide: "", masks: { dates: false, uuids: false, hex: false, numbers: false }, maskApplied: false, maskSummary: [], items: [], nextItemId: 1, selectedItemId: null, draftLoaded: false, draftDirty: false, sourceFilter: "all", itemSearch: "", syncScroll: false },
  ws: { messages: [], total: 0, direction: "", opcode: "", editedOnly: false, query: "", selectedId: null, selected: null, loading: false, view: "pretty", pending: [], pendingSelectedId: null, pendingDraftId: null, pendingText: "", pendingBase64: "", pendingBusy: false, sendOpen: false, sendUrl: "", sendOpcode: "text", sendPayload: "", sendTimeout: 1500, sendMax: 10, sendBusy: false, sendResult: null, sendError: "", sendSession: "", sendSessionUrl: "", sendSent: 0 },
  scanner: {
    sub: "checks", catalog: null, runs: [], flows: null, targetFlowId: "", targetUrl: "", activeTarget: null, policy: null, policyError: "", ruleFilter: "", activeRuleFilter: "",
    issues: [], issueTotal: 0, filterSeverity: "", filterCheck: "", filterQuery: "", selectedIssueId: null, selectedIssue: null,
    selectedChecks: null, activeRunKey: "", canceling: false, paused: false,
    passiveBusy: false, activeBusy: false, status: "", lastOutcome: null, loading: false,
  },
  theme: "light",
  quickSearch: { open: false, scope: "all", query: "", results: [], selected: 0, loading: false, seq: 0, hint: "" },
  settingsPage: "general",
  hotkeys: { overrides: {}, search: "", editing: null },
};

// ---------------------------------------------------------------------------
// HTTP message helpers (Pretty / Raw / Hex / Render + editing)
// ---------------------------------------------------------------------------
// ---- Request target, Host header and HTTP protocol helpers (R47) ----
// Raw requests (Repeater, Intruder, Proxy intercept/history, Logger, Target, ...) always show a
// Host header like Burp Suite: drafts carry the target host/port/scheme separately, so the Host
// line is synthesized first whenever the stored headers do not already include one. Editing the
// raw Host header parses it back into host/port, and raw start lines can carry HTTP/1.1 or HTTP/2.
function normalizeHttpVersionText(v) {
  const t = String(v || "").trim().toUpperCase();
  if (!t) return "HTTP/1.1";
  if (t === "HTTP/2" || t === "HTTP/2.0") return "HTTP/2";
  if (/^HTTP\/[\d.]+$/.test(t)) return t;
  return "HTTP/1.1";
}
function normalizeProtocol(p) {
  const s = String(p || "").trim().toLowerCase();
  if (!s || s === "auto" || s === "negotiate" || s === "default") return "auto";
  if (["http2", "http/2", "http/2.0", "h2", "h2c", "2"].includes(s)) return "http2";
  if (["http1.1", "http/1.1", "http1", "1.1", "h1"].includes(s)) return "http1.1";
  return "auto";
}
function protocolHttpVersion(p) { return normalizeProtocol(p) === "http2" ? "HTTP/2" : "HTTP/1.1"; }
// R56 — Repeater redirect modes (Burp): never | onsite (same domain) | inscope (project scope) | always.
function normalizeRedirectMode(m) {
  const s = String(m || "").trim().toLowerCase();
  if (["never", "none", "false", "off", "no"].includes(s)) return "never";
  if (["onsite", "on-site", "on_site", "on site", "same-site", "same site", "same-site-only"].includes(s)) return "onsite";
  if (["inscope", "in-scope", "in_scope", "in scope", "scope"].includes(s)) return "inscope";
  if (["always", "true", "on", "yes", "follow"].includes(s)) return "always";
  return "";
}
function protocolFromVersion(v) { return /^HTTP\/2(\.|$)/i.test(String(v || "").trim()) ? "http2" : "http1.1"; }
function flowProtocol(flow) {
  if (flow && flow.protocol) return normalizeProtocol(flow.protocol);
  const hv = String((flow && flow.httpVersion) || "").trim();
  if (/^HTTP\/2/i.test(hv)) return "http2";
  if (/^HTTP\/1/i.test(hv)) return "http1.1";
  return "auto";
}
function requestHostHeaderValue(host, port, scheme) {
  const h = String(host || "").trim();
  if (!h) return "";
  const def = defaultPort(scheme === "https" ? "https" : "http");
  const p = parseInt(port, 10) || def;
  const shown = h.includes(":") && !h.startsWith("[") ? "[" + h + "]" : h;
  return p !== def ? shown + ":" + p : shown;
}
function requestHeadersWithHost(headers, host, port, scheme) {
  const list = (headers || []).filter((h) => h && h.name != null).map((h) => ({ name: h.name, value: h.value == null ? "" : h.value }));
  const hasHost = list.some((h) => /^host$/i.test(String(h.name).trim()) && String(h.value).trim() !== "");
  if (hasHost) return list;
  const hv = requestHostHeaderValue(host, port, scheme);
  const rest = list.filter((h) => !/^host$/i.test(String(h.name).trim()));
  return hv ? [{ name: "Host", value: hv }, ...rest] : rest;
}
function parseHostHeaderValue(value) {
  let v = String(value == null ? "" : value).trim();
  if (!v) return null;
  let host = v, port = 0, explicitPort = false;
  if (v.startsWith("[")) {
    const end = v.indexOf("]");
    if (end < 0) return null;
    host = v.slice(1, end);
    const rest = v.slice(end + 1);
    if (rest.startsWith(":")) { const p = parseInt(rest.slice(1), 10); if (!(p > 0 && p < 65536)) return null; port = p; explicitPort = true; }
    else if (rest) return null;
  } else {
    const i = v.lastIndexOf(":");
    if (i >= 0) { const p = parseInt(v.slice(i + 1), 10); if (!(p > 0 && p < 65536)) return null; host = v.slice(0, i); port = p; explicitPort = true; }
  }
  if (!host) return null;
  return { host, port, explicitPort };
}
function editorTextarea(editor) { try { return editor && editor.root ? editor.root.querySelector("textarea.msg-textarea") : null; } catch (_) { return null; } }
// Keep the raw editor's Host line in sync when the target host/port/scheme inputs change.
function refreshRequestEditorHost(editor, host, port, scheme) {
  const ta = editorTextarea(editor);
  if (!ta) return;
  const hv = requestHostHeaderValue(host, port, scheme);
  const lines = ta.value.split("\n");
  let idx = -1;
  for (let i = 1; i < lines.length; i++) { if (lines[i] === "") break; if (/^host\s*:/i.test(lines[i])) { idx = i; break; } }
  if (hv) { if (idx >= 0) lines[idx] = "Host: " + hv; else lines.splice(1, 0, "Host: " + hv); }
  else if (idx >= 0) lines.splice(idx, 1);
  const next = lines.join("\n");
  if (editor.draft) { editor.draft.host = host || ""; editor.draft.port = Number(port) || 0; editor.draft.scheme = scheme === "https" ? "https" : "http"; }
  if (next !== ta.value) { ta.value = next; ta.dispatchEvent(new Event("input", { bubbles: true })); }
}
// Rewrite the request-line version token (e.g. "GET / HTTP/1.1" -> "GET / HTTP/2") when the
// Protocol selector changes; the input event makes the editor re-sync its draft.
function setEditorRequestVersion(editor, version) {
  const ta = editorTextarea(editor);
  if (!ta) return;
  const lines = ta.value.split("\n");
  if (!lines.length) return;
  const v = normalizeHttpVersionText(version);
  const first = /\sHTTP\/[\d.]+\s*$/i.test(lines[0]) ? lines[0].replace(/\sHTTP\/[\d.]+\s*$/i, " " + v) : lines[0] + " " + v;
  if (editor.draft) editor.draft.httpVersion = v;
  if (first !== lines[0]) { lines[0] = first; ta.value = lines.join("\n"); ta.dispatchEvent(new Event("input", { bubbles: true })); }
}

function draftFromFlowRequest(flow) {
  const scheme = flow.scheme === "https" ? "https" : "http";
  return {
    // R78 C5: flowId + the per-message note + the raw body let the editor offer the Notes tab, the
    // Pretty decompression and binary-safe hex editing without a second lookup.
    flowId: flow.id || 0,
    note: flow.requestNote || "",
    bodyBase64: (flow.request && flow.request.bodyBase64) || "",
    kind: "request",
    method: flow.method || "GET",
    path: flow.path || "/",
    httpVersion: normalizeHttpVersionText(flow.httpVersion || "HTTP/1.1"),
    scheme,
    host: flow.host || "",
    port: flow.port || defaultPort(scheme),
    headers: clone((flow.request && flow.request.headers) || []),
    bodyText: (flow.request && flow.request.bodyText) || "",
  };
}
function draftFromFlowResponse(flow) {
  if (!flow || !flow.hasResponse) return { kind: "response", empty: true };
  return {
    flowId: flow.id || 0,
    note: flow.responseNote || "",
    bodyBase64: (flow.response && flow.response.bodyBase64) || "",
    kind: "response",
    httpVersion: normalizeHttpVersionText(flow.httpVersion || "HTTP/1.1"),
    status: flow.status || 0,
    statusText: statusText(flow.status || 0),
    headers: clone((flow.response && flow.response.headers) || []),
    bodyText: (flow.response && flow.response.bodyText) || "",
  };
}
function draftFromRequest(req) {
  const scheme = req.scheme === "https" ? "https" : "http";
  return {
    kind: "request",
    method: req.method || "GET",
    path: req.path || "/",
    httpVersion: protocolHttpVersion(req.protocol),
    scheme,
    host: req.host || "",
    port: req.port || defaultPort(scheme),
    headers: clone(req.headers || []),
    bodyText: req.bodyText || "",
    // R78 C5: a binary request body (no bodyText) so the hex editor can edit it as bytes.
    bodyBase64: req.bodyBase64 || "",
  };
}
function prettyBody(body, headers) {
  if (!body) return "";
  const ct = headerVal(headers, "content-type").toLowerCase();
  if (ct.includes("json") || /^\s*[\[{]/.test(body)) {
    try { return JSON.stringify(JSON.parse(body), null, 2); } catch (_) {}
  }
  return body;
}
function rawTextOf(draft, pretty = false, bodyOverride = null) {
  if (!draft || draft.empty) return "";
  const headers = draft.kind === "request" ? requestHeadersWithHost(draft.headers, draft.host, draft.port, draft.scheme) : (draft.headers || []);
  const hs = headers.map((h) => `${h.name}: ${h.value}`).join("\n");
  const body = bodyOverride !== null ? bodyOverride : (pretty ? prettyBody(draft.bodyText || "", headers) : (draft.bodyText || ""));
  if (draft.kind === "response") {
    return `${normalizeHttpVersionText(draft.httpVersion)} ${draft.status || 0} ${draft.statusText || statusText(draft.status || 0)}\n${hs ? hs + "\n" : ""}\n${body}`;
  }
  return `${draft.method || "GET"} ${draft.path || "/"} ${normalizeHttpVersionText(draft.httpVersion)}\n${hs ? hs + "\n" : ""}\n${body}`;
}
function parseRawMessage(text, kind) {
  const norm = String(text || "").replace(/\r\n/g, "\n");
  let idx = norm.indexOf("\n\n");
  let head = idx >= 0 ? norm.slice(0, idx) : norm;
  let body = idx >= 0 ? norm.slice(idx + 2) : "";
  const lines = head.split("\n");
  const first = (lines.shift() || "").trim();
  if (!first) return null;
  const headers = [];
  for (const l of lines) {
    if (!l.trim()) continue;
    const i = l.indexOf(":");
    if (i <= 0) return null;
    headers.push({ name: l.slice(0, i).trim(), value: l.slice(i + 1).trim() });
  }
  if (kind === "response") {
    const m = first.match(/^(HTTP\/[\d.]+)\s+(\d{3})(?:\s+(.*))?$/i);
    if (!m) return null;
    return { kind: "response", httpVersion: normalizeHttpVersionText(m[1]), status: parseInt(m[2], 10), statusText: m[3] || statusText(parseInt(m[2], 10)), headers, bodyText: body };
  }
  const m = first.match(/^(\S+)\s+(\S+)(?:\s+(HTTP\/[\d.]+))?/);
  if (!m) return null;
  return { kind: "request", method: m[1], path: m[2], httpVersion: normalizeHttpVersionText(m[3] || "HTTP/1.1"), headers, bodyText: body };
}
function base64ToBytes(b64) {
  try {
    const bin = atob(b64 || "");
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return u8;
  } catch (_) { return new Uint8Array(); }
}
function bytesToBase64(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}
function hexDumpBytes(bytes) {
  bytes = bytes || new Uint8Array();
  const max = Math.min(bytes.length, 32768);
  const lines = [];
  for (let off = 0; off < max; off += 16) {
    const chunk = bytes.slice(off, Math.min(off + 16, max));
    const hex = Array.from(chunk).map((b) => b.toString(16).padStart(2, "0")).join(" ").padEnd(16 * 3 - 1, " ");
    const ascii = Array.from(chunk).map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : ".")).join("");
    lines.push(`${off.toString(16).padStart(8, "0")}  ${hex}  |${ascii}|`);
  }
  if (bytes.length > max) lines.push(`… truncated (${bytes.length} bytes total)`);
  return lines.join("\n");
}
function hexDump(str) {
  return hexDumpBytes(new TextEncoder().encode(str || ""));
}

// Editable-hex helpers: bytes → 16-per-line hex pairs; hex text → bytes/error.
function bytesToHexPairs(bytes) {
  const lines = [];
  for (let i = 0; i < bytes.length; i += 16) lines.push(Array.from(bytes.slice(i, i + 16)).map((b) => b.toString(16).padStart(2, "0")).join(" "));
  return lines.join("\n");
}

function hexTextToBytes(text) {
  const clean = String(text || "").replace(/\s+/g, "");
  if (clean === "") return { error: "Enter hex bytes (pairs like 47 45 54 …)." };
  if (!/^[0-9a-fA-F]+$/.test(clean)) return { error: "Invalid hex: only 0-9 and A-F are allowed." };
  if (clean.length % 2 !== 0) return { error: "Invalid hex: odd number of hex digits — each byte needs two digits." };
  const bytes = new Uint8Array(clean.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return { bytes };
}

// Read-only syntax-highlight overlay for Pretty/Raw message panes: HTTP start line, header
// names/values, and JSON body keys/strings/numbers/booleans inside the body. The textarea stays
// the source of truth; when focused (or while Find is open) the overlay is covered by the
// textarea's normal text so editing/selection remains fully visible.
// R78 C5: HTML / XML highlighting — tags, attribute names and quoted values, and comments, with
// everything else escaped. Works on any markup-ish body (HTML, XML, SVG, SOAP).
function highlightMarkupBody(text) {
  const s = String(text || "");
  const re = /<!--[\s\S]*?-->|<\/?[A-Za-z][^>]*>|<![^>]*>/g;
  let out = "", last = 0, m;
  while ((m = re.exec(s))) {
    out += esc(s.slice(last, m.index));
    const tok = m[0];
    if (tok.startsWith("<!--")) {
      out += `<span class="hl-comment">${esc(tok)}</span>`;
    } else {
      // Split the tag into "<name", the attributes, and ">".
      const tm = /^(<\/?)([A-Za-z][^\s/>]*)([\s\S]*?)(\/?>)$/.exec(tok);
      if (!tm) out += `<span class="hl-tag">${esc(tok)}</span>`;
      else {
        const [, open, name, attrs, close] = tm;
        let attrHtml = "";
        let aLast = 0, am;
        const are = /([A-Za-z_:@][-\w:.]*)(\s*=\s*)("[^"]*"|'[^']*'|[^\s"'=<>\`]+)/g;
        while ((am = are.exec(attrs))) {
          attrHtml += esc(attrs.slice(aLast, am.index));
          attrHtml += `<span class="hl-attr">${esc(am[1])}</span><span class="hl-punct">${esc(am[2])}</span><span class="hl-str">${esc(am[3])}</span>`;
          aLast = am.index + am[0].length;
        }
        attrHtml += esc(attrs.slice(aLast));
        out += `<span class="hl-punct">${esc(open)}</span><span class="hl-tag">${esc(name)}</span>${attrHtml}<span class="hl-punct">${esc(close)}</span>`;
      }
    }
    last = m.index + tok.length;
  }
  out += esc(s.slice(last));
  return out;
}

// form/query body: a=1&b=2 — names, "=" and values coloured, "&" left as punctuation.
function highlightFormBody(text) {
  const parts = String(text || "").split("&");
  return parts.map((part) => {
    const i = part.indexOf("=");
    if (i < 0) return `<span class="hl-key">${esc(part)}</span>`;
    return `<span class="hl-key">${esc(part.slice(0, i))}</span><span class="hl-punct">=</span><span class="hl-str">${esc(part.slice(i + 1))}</span>`;
  }).join(`<span class="hl-punct">&amp;</span>`);
}

function highlightJSONBody(text) {
  const re = /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g;
  let out = "", last = 0, m;
  while ((m = re.exec(text))) {
    out += esc(text.slice(last, m.index));
    if (m[1] !== undefined) {
      if (m[2] !== undefined) out += `<span class="hl-key">${esc(m[1])}</span><span class="hl-punct">${esc(m[2])}</span>`;
      else out += `<span class="hl-str">${esc(m[1])}</span>`;
    } else if (m[3] !== undefined) out += `<span class="hl-bool">${esc(m[3])}</span>`;
    else if (m[4] !== undefined) out += `<span class="hl-num">${esc(m[4])}</span>`;
    last = m.index + m[0].length;
  }
  out += esc(text.slice(last));
  return out;
}

function highlightHttpMessage(text) {
  const s = String(text || "");
  const idx = s.indexOf("\n\n");
  const head = idx >= 0 ? s.slice(0, idx) : s;
  const body = idx >= 0 ? s.slice(idx + 2) : "";
  const lines = head.split("\n");
  let out = "";
  lines.forEach((line, i) => {
    if (i === 0) out += `<span class="hl-start">${esc(line)}</span>`;
    else if (/^[!#$%&'*+.^_`|~0-9A-Za-z-]+:/.test(line)) {
      const c = line.indexOf(":");
      out += `<span class="hl-hname">${esc(line.slice(0, c))}</span><span class="hl-punct">:</span><span class="hl-hval">${esc(line.slice(c + 1))}</span>`;
    } else out += `<span class="hl-hval">${esc(line)}</span>`;
    if (i < lines.length - 1) out += "\n";
  });
  if (idx >= 0) {
    out += "\n\n";
    const trimmed = body.trim();
    const ct = (/^content-type:\s*(.*)$/im.exec(head) || ["", ""])[1].toLowerCase();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try { JSON.parse(trimmed); out += highlightJSONBody(body); } catch (_) { out += esc(body); }
    } else if (ct.includes("html") || ct.includes("xml") || /^<(!doctype|\?xml|[a-z])/i.test(trimmed)) {
      out += highlightMarkupBody(body);
    } else if (ct.includes("x-www-form-urlencoded")) {
      out += highlightFormBody(body);
    } else out += esc(body);
  }
  return out;
}

// ===========================================================================
// R50 — resizable Request | Response splitter (Burp-style drag handle) for every
// .msg-grid (Repeater, Proxy history/intercept, Logger, Target, Organizer,
// Intruder results, ...). The ratio is kept per grid in localStorage and the
// splitter is re-created automatically when a grid is re-rendered.
// ===========================================================================
const MSG_SPLITTER_WIDTH = 9;
function msgGridPanes(grid) {
  return Array.from(grid.children).filter((el) => el.classList && el.classList.contains("msg-pane"));
}
function applyMsgGridSplit(grid, ratio) {
  const panes = msgGridPanes(grid);
  if (!panes.length) return;
  const r = Math.max(0.12, Math.min(0.88, Number(ratio) || 0.5));
  grid.dataset.splitRatio = String(r);
  if (panes.length === 1) { panes[0].style.flex = "1 1 0"; return; }
  const total = Math.max(120, (grid.clientWidth || 0) - MSG_SPLITTER_WIDTH);
  const w = Math.round(total * r);
  panes[0].style.flex = "0 0 " + w + "px";
  for (let i = 1; i < panes.length; i++) panes[i].style.flex = "1 1 0";
}
function msgGridStorageKey(grid) {
  if (!grid.__splitKey) {
    const id = grid.id || "";
    let key = id || ("anon-" + Array.from(document.querySelectorAll(".msg-grid")).indexOf(grid));
    grid.__splitKey = "dkproxy.split." + key;
  }
  return grid.__splitKey;
}
function ensureMsgGridSplitter(grid) {
  if (!grid || !grid.classList || !grid.classList.contains("msg-grid")) return;
  const panes = msgGridPanes(grid);
  if (panes.length < 2) return;
  let sp = Array.from(grid.children).find((el) => el.classList && el.classList.contains("msg-splitter"));
  if (!sp) {
    sp = document.createElement("div");
    sp.className = "msg-splitter";
    sp.setAttribute("role", "separator");
    sp.setAttribute("aria-orientation", "vertical");
    sp.setAttribute("aria-label", "Drag to resize Request and Response panes; double-click to reset");
    sp.title = "Drag to resize Request | Response · double-click resets · ←/→ keys move";
    sp.tabIndex = 0;
    sp.innerHTML = '<span class="msg-splitter-grip" aria-hidden="true">&#8249;&#8250;</span>';
    grid.insertBefore(sp, panes[1]);
  }
  if (grid.__splitBoundEl !== sp) {
    grid.__splitBoundEl = sp;
    let dragging = false;
    const apply = (ratio, save) => {
      const r = Math.max(0.12, Math.min(0.88, ratio));
      applyMsgGridSplit(grid, r);
      if (save) { try { localStorage.setItem(msgGridStorageKey(grid), String(r)); } catch (_) {} }
    };
    const ratioFromClientX = (clientX) => {
      const rect = grid.getBoundingClientRect();
      const total = Math.max(120, rect.width - MSG_SPLITTER_WIDTH);
      const w = clientX - rect.left - MSG_SPLITTER_WIDTH / 2;
      return Math.max(0.12, Math.min(0.88, w / total));
    };
    const currentRatio = () => {
      const ps = msgGridPanes(grid);
      if (ps.length < 2) return 0.5;
      const total = grid.clientWidth - MSG_SPLITTER_WIDTH;
      if (total <= 0) return 0.5;
      return ps[0].getBoundingClientRect().width / total;
    };
    sp.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      dragging = true;
      try { sp.setPointerCapture(e.pointerId); } catch (_) {}
      sp.classList.add("dragging");
      document.body.classList.add("msg-splitter-dragging");
    });
    sp.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      apply(ratioFromClientX(e.clientX), false);
    });
    const endDrag = (e) => {
      if (!dragging) return;
      dragging = false;
      sp.classList.remove("dragging");
      document.body.classList.remove("msg-splitter-dragging");
      try { sp.releasePointerCapture(e.pointerId); } catch (_) {}
      if (e.type === "pointerup") apply(ratioFromClientX(e.clientX), true);
      else { try { const v = parseFloat(localStorage.getItem(msgGridStorageKey(grid)) || ""); apply(Number.isFinite(v) ? v : 0.5, false); } catch (_) {} }
    };
    sp.addEventListener("pointerup", endDrag);
    sp.addEventListener("pointercancel", endDrag);
    sp.addEventListener("dblclick", (e) => { e.preventDefault(); apply(0.5, true); });
    sp.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.preventDefault();
      const step = e.shiftKey ? 0.05 : 0.02;
      apply(currentRatio() + (e.key === "ArrowRight" ? step : -step), true);
    });
  }
  // restore saved ratio (first time), then keep it when the grid is resized
  if (!grid.__splitInit) {
    grid.__splitInit = true;
    let saved = null;
    try { saved = parseFloat(localStorage.getItem(msgGridStorageKey(grid)) || ""); } catch (_) {}
    if (Number.isFinite(saved) && saved > 0.12 && saved < 0.88) applyMsgGridSplit(grid, saved);
    if (window.ResizeObserver && !grid.__splitRO) {
      grid.__splitRO = new ResizeObserver(() => {
        const r = parseFloat(grid.dataset.splitRatio || "");
        if (Number.isFinite(r)) applyMsgGridSplit(grid, r);
      });
      grid.__splitRO.observe(grid);
    }
  }
  if (!grid.__splitMO) {
    grid.__splitMO = new MutationObserver(() => ensureMsgGridSplitter(grid));
    grid.__splitMO.observe(grid, { childList: true });
  }
}
function scheduleMsgGridSplitter(grid) {
  if (grid && grid.classList && grid.classList.contains("msg-grid")) ensureMsgGridSplitter(grid);
}

// ===========================================================================
// R79 — vertical resize slider between a flow table and the Request/Response panes:
// HTTP history, Logger and the Intruder attack-results popup. A horizontal handle the user drags
// up/down (Burp's table/editor divider). The split ratio is kept per view in localStorage,
// double-click resets it and arrow keys nudge it while the handle has focus.
// ===========================================================================
const VSPLIT_H = 9;
function vsplitPanes(box) {
  const o = box && box.__vsplitOpts;
  if (o && o.top && o.bottom) {
    const t = box.querySelector(o.top), b = box.querySelector(o.bottom);
    if (t && b) return [t, b];
  }
  return Array.from(box.children).filter((el) => el.classList && !el.classList.contains("v-splitter"));
}
// Height available to the two panes: the box height minus the handle and minus whatever sits above
// the top pane (the Organizer filter bar, for example) — otherwise the split drifts by that offset.
function vsplitSpace(box) {
  const ps = vsplitPanes(box);
  if (ps.length < 2) return 0;
  const br = box.getBoundingClientRect();
  const tr = ps[0].getBoundingClientRect();
  const above = Math.max(0, tr.top - br.top);
  return Math.max(140, (box.clientHeight || 0) - VSPLIT_H - above);
}
function applyVSplitRatio(box, ratio) {
  const ps = vsplitPanes(box);
  if (ps.length < 2) return;
  const r = Math.max(0.15, Math.min(0.85, Number(ratio) || 0.45));
  box.dataset.vsplitRatio = String(r);
  const total = vsplitSpace(box);
  const top = Math.round(total * r);
  ps[0].style.flex = "0 0 " + top + "px";
  ps[0].style.maxHeight = "none";
  ps[0].style.minHeight = "0";
  ps[1].style.flex = "1 1 0";
  ps[1].style.minHeight = "0";
}
function ensureVerticalSplitter(box, key, opts) {
  if (!box) return;
  if (opts && (opts.top || opts.bottom)) box.__vsplitOpts = opts;
  const ps = vsplitPanes(box);
  if (ps.length < 2) return;
  const sKey = "dkproxy.vsplit." + (key || box.id || "anon");
  let sp = Array.from(box.children).find((el) => el.classList && el.classList.contains("v-splitter"));
  if (!sp) {
    sp = document.createElement("div");
    sp.className = "v-splitter";
    sp.setAttribute("role", "separator");
    sp.setAttribute("aria-orientation", "horizontal");
    sp.setAttribute("aria-label", "Drag to resize the table and the Request/Response panes; double-click to reset");
    sp.title = "Drag up/down to resize the table and the Request/Response panes · double-click resets · up/down keys move";
    sp.tabIndex = 0;
    sp.innerHTML = '<span class="v-splitter-grip" aria-hidden="true">&#9652;&#9662;</span>';
    box.insertBefore(sp, ps[1]);
  }
  if (box.__vsplitBoundEl !== sp) {
    box.__vsplitBoundEl = sp;
    let dragging = false;
    const ratioFromClientY = (clientY) => {
      const ps = vsplitPanes(box);
      const total = vsplitSpace(box);
      const topY = ps.length ? ps[0].getBoundingClientRect().top : box.getBoundingClientRect().top;
      const h = clientY - topY - VSPLIT_H / 2;
      return Math.max(0.15, Math.min(0.85, h / total));
    };
    const currentRatio = () => {
      const cur = vsplitPanes(box);
      const total = vsplitSpace(box);
      if (cur.length < 2 || total <= 0) return 0.45;
      return cur[0].getBoundingClientRect().height / total;
    };
    const apply = (r, save) => {
      applyVSplitRatio(box, r);
      if (save) { try { localStorage.setItem(sKey, String(r)); } catch (_) {} }
    };
    sp.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      dragging = true;
      try { sp.setPointerCapture(e.pointerId); } catch (_) {}
      sp.classList.add("dragging");
      document.body.classList.add("v-splitter-dragging");
    });
    sp.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      apply(ratioFromClientY(e.clientY), false);
    });
    const endDrag = (e) => {
      if (!dragging) return;
      dragging = false;
      sp.classList.remove("dragging");
      document.body.classList.remove("v-splitter-dragging");
      try { sp.releasePointerCapture(e.pointerId); } catch (_) {}
      if (e.type === "pointerup") apply(ratioFromClientY(e.clientY), true);
    };
    sp.addEventListener("pointerup", endDrag);
    sp.addEventListener("pointercancel", endDrag);
    sp.addEventListener("dblclick", (e) => { e.preventDefault(); apply(0.45, true); });
    sp.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
      e.preventDefault();
      const step = e.shiftKey ? 0.05 : 0.02;
      apply(currentRatio() + (e.key === "ArrowDown" ? step : -step), true);
    });
  }
  if (!box.__vsplitInit) {
    box.__vsplitInit = true;
    let saved = null;
    try { saved = parseFloat(localStorage.getItem(sKey) || ""); } catch (_) {}
    if (Number.isFinite(saved) && saved > 0.14 && saved < 0.86) applyVSplitRatio(box, saved);
    if (window.ResizeObserver && !box.__vsplitRO) {
      box.__vsplitRO = new ResizeObserver(() => {
        const r = parseFloat(box.dataset.vsplitRatio || "");
        if (Number.isFinite(r)) applyVSplitRatio(box, r);
      });
      box.__vsplitRO.observe(box);
    }
  }
}

class MessageEditor {
  constructor(parent, opts) {
    this.opts = opts || {};
    this.kind = opts.kind || "request";
    this.title = opts.title || (this.kind === "response" ? "Response" : "Request");
    this.editable = !!opts.editable;
    this.draft = clone(opts.draft || { kind: this.kind });
    this.onChange = opts.onChange || (() => {});
    this.view = opts.view || "pretty";
    this.findOpen = false;
    this.findQuery = "";
    this.findCase = !!(state && state.settings && state.settings.editorSearchCase);
    this.findIndex = 0;
    this.onSelect = opts.onSelect || null;
    this.root = document.createElement("div");
    this.root.className = "msg-pane";
    this.root.__msgEditor = this;
    parent.appendChild(this.root);
    this.render();
    if (parent && parent.classList && parent.classList.contains("msg-grid")) scheduleMsgGridSplitter(parent);
  }
  effectiveDraft() { return this.draft || {}; }
  sync() {
    if (!this.editable) return;
    const ta = this.root.querySelector("textarea.msg-textarea");
    if (!ta) return;
    const parsed = parseRawMessage(ta.value, this.kind);
    const hint = this.root.querySelector(".msg-hint");
    if (!parsed) {
      if (hint) { hint.textContent = "Invalid HTTP message — fix the start line/header syntax; edits are not applied yet."; hint.style.color = "#b42318"; }
      return;
    }
    const nextDraft = Object.assign({}, this.draft, parsed);
    if (this.kind === "request") {
      const hv = (parsed.headers || []).find((h) => /^host$/i.test(String(h.name || "").trim()));
      const hp = hv ? parseHostHeaderValue(hv.value) : null;
      if (hp) { nextDraft.host = hp.host; if (hp.explicitPort) nextDraft.port = hp.port; }
    }
    this.draft = nextDraft;
    if (hint) { hint.textContent = this.editable ? "Editable — changes are applied when you Forward / Send." : "Read-only"; hint.style.color = ""; }
    this.onChange(this.draft);
  }
  getDraft() { this.sync(); return this.draft; }
  switchView(view) {
    if (view === this.view) return;
    this.sync();
    this.view = view;
    this.findOpen = false;
    this.render();
  }
  openFind() {
    this.sync();
    if (this.findOpen) {
      const input = this.root.querySelector(".find-input");
      if (input) { input.focus(); input.select(); }
      return;
    }
    if (this.view === "hex" || this.view === "render") this.view = "raw";
    // Seed from a short single-line selection in the current textarea, if any.
    let seed = this.findQuery || "";
    const taOld = this.root.querySelector("textarea.msg-textarea");
    if (taOld && taOld.value && taOld.selectionEnd > taOld.selectionStart) {
      const sel = taOld.value.slice(taOld.selectionStart, taOld.selectionEnd);
      if (sel && sel.length <= 80 && !sel.includes("\n")) seed = sel;
    }
    this.findQuery = seed;
    this.findIndex = -1;
    this.findOpen = true;
    this.render();
    const input = this.root.querySelector(".find-input");
    if (input) { input.focus(); input.select(); }
  }
  closeFind(focus = true) {
    this.findOpen = false;
    this.render();
    if (focus) { const ta = this.root.querySelector("textarea.msg-textarea"); if (ta) ta.focus(); }
  }
  findMatches(text, q, caseSensitive) {
    if (!q) return [];
    const hay = caseSensitive ? text : text.toLowerCase();
    const needle = caseSensitive ? q : q.toLowerCase();
    const out = [];
    let pos = 0;
    while (out.length < 2000) {
      const i = hay.indexOf(needle, pos);
      if (i < 0) break;
      out.push([i, i + needle.length]);
      pos = i + Math.max(1, needle.length);
    }
    return out;
  }
  applyFind(delta = 0, keepFocus = false) {
    const input = this.root.querySelector(".find-input");
    const cnt = this.root.querySelector(".find-count");
    const ta = this.root.querySelector("textarea.msg-textarea");
    if (!input) return;
    const q = input.value;
    this.findQuery = q;
    if (!ta) { if (cnt) cnt.textContent = "0/0"; return; }
    if (!q) {
      this.findIndex = -1; this.findCount = 0;
      if (cnt) cnt.textContent = "0/0";
      return;
    }
    const matches = this.findMatches(ta.value, q, this.findCase);
    this.findCount = matches.length;
    if (!matches.length) { this.findIndex = -1; if (cnt) cnt.textContent = "0/0"; return; }
    if (this.findIndex < 0) this.findIndex = 0;
    else if (delta !== 0) this.findIndex = (this.findIndex + delta + matches.length) % matches.length;
    if (this.findIndex >= matches.length) this.findIndex = 0;
    const m = matches[this.findIndex];
    if (cnt) cnt.textContent = `${this.findIndex + 1}/${matches.length}`;
    // Chromium only updates a textarea's selection reliably while it is focused; briefly
    // focus it, set the range, then restore the find input so typing keeps going there.
    const active = document.activeElement;
    if (!keepFocus || active !== ta) ta.focus();
    ta.setSelectionRange(m[0], m[1]);
    if (keepFocus && active && active !== ta) { try { active.focus(); } catch (_) {} }
    const before = ta.value.slice(0, m[0]);
    const targetLine = before.split("\n").length - 1;
    const lh = parseFloat(getComputedStyle(ta).lineHeight) || 16;
    ta.scrollTop = Math.max(0, (targetLine - 2) * lh);
    const gutter = this.root.querySelector(".msg-lineno");
    if (gutter) gutter.scrollTop = ta.scrollTop;
    const hl = this.root.querySelector(".msg-highlight");
    if (hl) { hl.scrollTop = ta.scrollTop; hl.scrollLeft = ta.scrollLeft; }
  }
  render() {
    const d = this.effectiveDraft();
    // R78 C5: a response that carries Content-Encoding holds compressed bytes; the Pretty tab asks
    // the backend to undo it (gzip / deflate / br / zstd) once and caches the result for this draft.
    if (this.view === "pretty" && d.kind === "response" && !this.decodeTried) {
      const enc = String(headerVal(d.headers || [], "content-encoding") || "").trim();
      const b64 = String(d.bodyBase64 || "");
      if (enc && b64) {
        this.decodeTried = true;
        App.DecodeBodyForPretty(b64, enc).then((r) => { this.decodedBody = r; this.render(); }).catch(() => {});
      }
    }
    if (this.kind === "response" && d.empty) {
      this.root.innerHTML = `<div class="msg-head"><span class="msg-title">${esc(this.title)}</span></div><div class="empty">No response yet.</div>`;
      return;
    }
    // R79 H6/R4: Burp's editor tabs — a REQUEST offers Pretty/Raw/Hex, a RESPONSE adds Render.
    // ("notes" stays: it is dkproxy's own per-message note, flagged as a deviation in the plan.)
    const views = ["pretty", "raw", "hex"].concat(this.kind === "response" ? ["render"] : []).concat(["notes"]);
    const tabs = views.map((v) => `<button type="button" class="editor-tab ${v === this.view ? "active" : ""}" data-view="${v}">${v[0].toUpperCase() + v.slice(1)}</button>`).join("");
    const findBar = this.findOpen ? `<div class="msg-find"><input type="text" class="find-input" placeholder="Find in message…" spellcheck="false" value="${esc(this.findQuery || "")}"><span class="find-count">0/0</span><button type="button" class="find-prev" title="Previous match (Shift+Enter)">‹</button><button type="button" class="find-next" title="Next match (Enter)">›</button><button type="button" class="find-case ${this.findCase ? "active" : ""}" title="Match case">Aa</button><button type="button" class="find-close" title="Close (Esc)">×</button></div>` : "";
    this.root.innerHTML = `<div class="msg-head"><span class="msg-title">${esc(this.title)}</span>${tabs}<button type="button" class="msg-tool find-btn" title="Find in message (Ctrl+F)">Find</button></div>${findBar}<div class="msg-body"></div>` + (this.editable ? `<div class="msg-hint">Editable — changes are applied when you Forward / Send.</div>` : "");
    const body = this.root.querySelector(".msg-body");
    this.root.querySelectorAll(".editor-tab").forEach((btn) => {
      btn.addEventListener("click", () => this.switchView(btn.dataset.view));
    });
    this.root.querySelector(".find-btn").addEventListener("click", () => this.openFind());
    if (this.findOpen) {
      const input = this.root.querySelector(".find-input");
      const prev = this.root.querySelector(".find-prev");
      const next = this.root.querySelector(".find-next");
      const caseBtn = this.root.querySelector(".find-case");
      const closeBtn = this.root.querySelector(".find-close");
      input.addEventListener("input", () => { this.findIndex = -1; this.applyFind(1, true); });
      input.addEventListener("keydown", (e) => {
        if (e.key === "Escape") { e.preventDefault(); this.closeFind(); }
        else if (e.key === "Enter") { e.preventDefault(); this.applyFind(e.shiftKey ? -1 : 1, true); }
      });
      prev.addEventListener("click", () => { this.applyFind(-1, false); });
      next.addEventListener("click", () => { this.applyFind(1, false); });
      caseBtn.addEventListener("click", () => { this.findCase = !this.findCase; caseBtn.classList.toggle("active", this.findCase); this.findIndex = -1; this.applyFind(1, true); });
      closeBtn.addEventListener("click", () => this.closeFind());
    }
    if (this.view === "notes") {
      // R78 C5: per-message notes (request / response), saved on the flow independently of the
      // whole-flow note shown in the history table.
      const wrap = document.createElement("div");
      wrap.className = "msg-notes";
      const head = document.createElement("div");
      head.className = "msg-notes-head";
      head.textContent = `Notes for this ${this.kind} — saved on the flow, shown here only.`;
      const nta = document.createElement("textarea");
      nta.className = "msg-textarea msg-notes-text";
      nta.id = `msg-notes-${this.kind}`;
      nta.spellcheck = true;
      nta.placeholder = "Anything worth remembering about this message…";
      nta.value = String(d.note || "");
      const status = document.createElement("div");
      status.className = "msg-notes-status";
      status.id = `msg-notes-status-${this.kind}`;
      status.textContent = d.flowId ? "Saved automatically." : "Not saved — this message is not stored on a flow yet.";
      let noteTimer = null;
      nta.addEventListener("input", () => {
        d.note = nta.value;
        if (!d.flowId) { status.textContent = "Not saved — this message is not stored on a flow yet."; return; }
        status.textContent = "Saving…";
        clearTimeout(noteTimer);
        noteTimer = setTimeout(async () => {
          try { await App.UpdateFlowMessageNote(Number(d.flowId), this.kind, nta.value); status.textContent = "Saved."; }
          catch (e) { status.textContent = "Could not save: " + errorMsg(e); }
        }, 350);
      });
      wrap.appendChild(head);
      wrap.appendChild(nta);
      wrap.appendChild(status);
      body.appendChild(wrap);
    } else if (this.view === "hex") {
      if (!this.editable) {
        const pre = document.createElement("pre");
        pre.className = "hex-view";
        // R78 C5: a binary body has no bodyText, so the dump must come from the stored bytes —
        // otherwise the Hex tab of a binary message showed an empty body.
        const binBytes = (!d.bodyText && d.bodyBase64) ? base64ToBytes(d.bodyBase64) : null;
        if (binBytes) {
          const headText = rawTextOf(d, false);
          const headOnly = headText.slice(0, headText.length - (d.bodyText || "").length);
          const headBytes = new TextEncoder().encode(headOnly);
          const all = new Uint8Array(headBytes.length + binBytes.length);
          all.set(headBytes, 0);
          all.set(binBytes, headBytes.length);
          pre.textContent = hexDumpBytes(all);
        } else {
          pre.textContent = hexDump(rawTextOf(d, false));
        }
        body.appendChild(pre);
      } else {
        // Editable hex. R78 C5: for a binary body the hex edits the BODY BYTES (stored back as
        // Base64) instead of demanding UTF-8 text — so a binary message can be edited safely.
        const binaryBody = !!(d.bodyBase64 && !d.bodyText);
        const wrap = document.createElement("div");
        wrap.className = "hex-view hex-edit-wrap";
        const head = document.createElement("div");
        head.className = "hex-edit-head";
        head.textContent = binaryBody
          ? "Editable hex — BODY BYTES of a binary message (stored as Base64), 16 pairs per line, whitespace ignored. The headers above are not editable here. Invalid hex is reported below and never applied."
          : "Editable hex — UTF-8 text bytes, 16 pairs per line, whitespace ignored. Invalid hex / non-UTF-8 bytes / malformed HTTP are reported below and not applied until fixed.";
        const hta = document.createElement("textarea");
        hta.className = "hex-textarea";
        hta.spellcheck = false;
        hta.setAttribute("aria-label", "Editable hex bytes");
        const initialBytes = binaryBody ? base64ToBytes(d.bodyBase64) : new TextEncoder().encode(rawTextOf(d, false));
        hta.value = bytesToHexPairs(initialBytes);
        const hstat = document.createElement("div");
        hstat.className = "hex-edit-status";
        const setHStatus = (msg, isErr) => { hstat.textContent = msg; hstat.classList.toggle("err", !!isErr); };
        setHStatus(`Valid — ${initialBytes.length} byte(s).`);
        const applyHex = () => {
          const parsedHex = hexTextToBytes(hta.value);
          if (parsedHex.error) { setHStatus(parsedHex.error, true); return; }
          if (binaryBody) {
            // Binary-safe path: the edited bytes become the message body, whatever they are.
            this.draft = Object.assign({}, this.draft, { bodyBase64: bytesToBase64(parsedHex.bytes), bodyText: "", bodyLen: parsedHex.bytes.length });
            this.onChange(this.draft);
            setHStatus(`Valid — ${parsedHex.bytes.length} byte(s) · applied to the body.`);
            return;
          }
          let text;
          try { text = new TextDecoder("utf-8", { fatal: true }).decode(parsedHex.bytes); }
          catch (_) { setHStatus("Bytes are not valid UTF-8 — this message is text; use Raw for text edits.", true); return; }
          const parsed = parseRawMessage(text, this.kind);
          if (!parsed) { setHStatus("Not a valid HTTP message — fix the start line/header syntax; edits are not applied yet.", true); return; }
          this.draft = Object.assign({}, this.draft, parsed);
          this.onChange(this.draft);
          setHStatus(`Valid — ${parsedHex.bytes.length} byte(s) · applied to the message.`);
        };
        hta.addEventListener("input", applyHex);
        hta.addEventListener("keydown", (e) => {
          if ((e.ctrlKey || e.metaKey) && String(e.key || "").toLowerCase() === "f") { e.preventDefault(); this.openFind(); }
        });
        wrap.appendChild(head);
        wrap.appendChild(hta);
        wrap.appendChild(hstat);
        body.appendChild(wrap);
      }
    } else if (this.view === "render") {
      const ct = headerVal(d.headers || [], "content-type").toLowerCase();
      if (this.kind === "response" && ct.includes("html")) {
        const f = document.createElement("iframe");
        f.className = "render-frame";
        f.setAttribute("sandbox", "");
        f.srcdoc = d.bodyText || "";
        body.appendChild(f);
      } else {
        const pre = document.createElement("pre");
        pre.className = "hex-view";
        pre.textContent = d.bodyText || "(empty body)";
        body.appendChild(pre);
      }
    } else {
      const ta = document.createElement("textarea");
      ta.className = "msg-textarea" + (this.view === "pretty" ? " pretty" : "");
      ta.spellcheck = false;
      ta.readOnly = !this.editable;
      const decodedOk = this.view === "pretty" && this.decodedBody && this.decodedBody.ok;
      ta.value = rawTextOf(d, this.view === "pretty", decodedOk ? prettyBody(this.decodedBody.text, d.headers || []) : null);
      ta.addEventListener("keydown", (e) => {
        if ((e.ctrlKey || e.metaKey) && String(e.key || "").toLowerCase() === "f") { e.preventDefault(); this.openFind(); }
      });
      // R79 P8: report the textarea selection so the Repeater Inspector can show Burp's
      // "Selection" panel (selected text + auto decoding + Apply changes).
      const fireSel = () => {
        if (!this.onSelect) return;
        this.onSelect({ editor: this, start: ta.selectionStart, end: ta.selectionEnd, text: ta.value.slice(ta.selectionStart, ta.selectionEnd) });
      };
      ta.addEventListener("select", fireSel);
      ta.addEventListener("mouseup", fireSel);
      ta.addEventListener("keyup", fireSel);
      const codeWrap = document.createElement("div");
      codeWrap.className = "msg-code";
      const hl = document.createElement("pre");
      hl.className = "msg-highlight" + (this.view === "pretty" ? " pretty" : "");
      hl.setAttribute("aria-hidden", "true");
      const syncHL = () => {
        hl.scrollTop = ta.scrollTop;
        hl.scrollLeft = ta.scrollLeft;
        if (this.view === "pretty") {
          const extra = Math.max(0, ta.offsetWidth - ta.clientWidth);
          hl.style.paddingRight = (7 + extra) + "px";
        }
      };
      const refreshHL = () => {
        hl.innerHTML = highlightHttpMessage(ta.value);
        syncHL();
      };
      refreshHL();
      if (this.view === "raw") {
        const wrap = document.createElement("div");
        wrap.className = "msg-textarea-wrap";
        const gutter = document.createElement("pre");
        gutter.className = "msg-lineno";
        gutter.setAttribute("aria-hidden", "true");
        const updateGutter = () => {
          const n = ta.value.split("\n").length;
          gutter.textContent = Array.from({ length: Math.max(1, n) }, (_, i) => i + 1).join("\n");
          gutter.scrollTop = ta.scrollTop;
        };
        wrap.appendChild(gutter);
        codeWrap.appendChild(hl);
        codeWrap.appendChild(ta);
        wrap.appendChild(codeWrap);
        body.appendChild(wrap);
        updateGutter();
        ta.addEventListener("scroll", () => { gutter.scrollTop = ta.scrollTop; syncHL(); });
        ta.addEventListener("input", () => { updateGutter(); refreshHL(); this.sync(); if (this.findOpen && this.findQuery) { this.findIndex = -1; this.applyFind(1, true); } });
      } else {
        codeWrap.appendChild(hl);
        codeWrap.appendChild(ta);
        body.appendChild(codeWrap);
        ta.addEventListener("scroll", syncHL);
        ta.addEventListener("input", () => { refreshHL(); this.sync(); if (this.findOpen && this.findQuery) { this.findIndex = -1; this.applyFind(1, true); } });
        setTimeout(syncHL, 0);
      }
    }
    if (this.findOpen) this.applyFind(0, true);
  }
}

// Inspector
// ---------------------------------------------------------------------------
function kvRows(pairs) {
  if (!pairs.length) return `<div class="insp-empty">None</div>`;
  return `<table class="insp-table">${pairs.map(([k, v]) => `<tr><td class="k">${esc(k)}</td><td class="v">${esc(v)}</td></tr>`).join("")}</table>`;
}
function buildInspector(flow) {
  if (!flow) return `<aside class="inspector"><div class="inspector-head">Inspector</div><div class="insp-empty">Select a flow to inspect.</div></aside>`;
  const reqHeaders = (flow.request && flow.request.headers) || [];
  const respHeaders = (flow.response && flow.response.headers) || [];
  const cookie = headerVal(reqHeaders, "cookie");
  const reqAttrs = [
    ["Method", flow.method || ""], ["Path", flow.path || ""], ["Scheme", flow.scheme || ""],
    ["Host", flow.host || ""], ["Port", String(flow.port || "")], ["Version", flow.httpVersion || ""],
  ];
  const respAttrs = flow.hasResponse ? [["Status", String(flow.status || "")], ["MIME", flow.mime || ""], ["Length", fmtSize((flow.response || {}).bodyLen || 0)]] : [];
  const query = parseQueryPairs(flow.path || "");
  const cookies = parseCookieHeader(cookie);
  const sec = (title, rows, open = false) => `<details class="insp-section" ${open ? "open" : ""}><summary>${esc(title)}</summary>${kvRows(rows)}</details>`;
  return `<aside class="inspector">
    <div class="inspector-head">Inspector</div>
    ${sec("Request attributes", reqAttrs, true)}
    ${sec("Request query parameters", query, query.length > 0)}
    ${sec("Request cookies", cookies, cookies.length > 0)}
    ${sec("Request headers", reqHeaders.map((h) => [h.name, h.value]), true)}
    ${sec("Response attributes", respAttrs, respAttrs.length > 0)}
    ${sec("Response headers", respHeaders.map((h) => [h.name, h.value]), false)}
  </aside>`;
}

// ---------------------------------------------------------------------------
// R79 P8 — Inspector "Selection" panel (Repeater)
// ---------------------------------------------------------------------------
// Burp's Inspector shows the text selected in a message editor, auto-decodes it (URL encoding,
// HTML, Base64, Hex) and lets the decoded value be edited; "Apply changes" re-encodes it with the
// same decoder and replaces the selection in the editor.
const RP_DECODERS = [
  ["url", "URL encoding"],
  ["html", "HTML"],
  ["base64", "Base64"],
  ["hex", "Hex"],
  ["none", "None"],
];

function rpUrlDecode(s) {
  const text = String(s || "");
  const bytes = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "%" && /^[0-9a-fA-F]{2}$/.test(text.slice(i + 1, i + 3))) {
      bytes.push(parseInt(text.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      for (const b of new TextEncoder().encode(ch)) bytes.push(b);
    }
  }
  try { return new TextDecoder("utf-8").decode(new Uint8Array(bytes)); } catch (_) { return text; }
}

function rpUrlEncode(s) {
  let out = "";
  for (const b of new TextEncoder().encode(String(s || ""))) {
    const c = String.fromCharCode(b);
    out += /[A-Za-z0-9\-._~]/.test(c) ? c : "%" + b.toString(16).toUpperCase().padStart(2, "0");
  }
  return out;
}

const RP_HTML_ENTITIES = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: "\u00a0" };

function rpHtmlDecode(s) {
  return String(s || "").replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]*);/g, (m, e) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    const v = RP_HTML_ENTITIES[e.toLowerCase()];
    return v == null ? m : v;
  });
}

function rpHtmlEncode(s) {
  return String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function rpHexDecode(s) {
  const hex = String(s || "").replace(/\s+/g, "");
  if (!hex || hex.length % 2 || !/^[0-9a-fA-F]+$/.test(hex)) return null;
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch (_) { return null; }
}

function rpHexEncode(s) {
  return Array.from(new TextEncoder().encode(String(s || ""))).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function rpBase64Decode(s) {
  const raw = String(s || "").trim().replace(/-/g, "+").replace(/_/g, "/");
  if (!raw) return null;
  const pad = raw + "=".repeat((4 - (raw.length % 4)) % 4);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(pad)) return null;
  try {
    const bin = atob(pad);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (_) { return null; }
}

function rpBase64Encode(s) {
  let bin = "";
  for (const b of new TextEncoder().encode(String(s || ""))) bin += String.fromCharCode(b);
  return btoa(bin);
}

function rpDecodeWith(decoder, text) {
  switch (decoder) {
    case "url": return rpUrlDecode(text);
    case "html": return rpHtmlDecode(text);
    case "base64": { const d = rpBase64Decode(text); return d == null ? String(text || "") : d; }
    case "hex": { const d = rpHexDecode(text); return d == null ? String(text || "") : d; }
    default: return String(text || "");
  }
}

function rpEncodeWith(decoder, text) {
  switch (decoder) {
    case "url": return rpUrlEncode(text);
    case "html": return rpHtmlEncode(text);
    case "base64": return rpBase64Encode(text);
    case "hex": return rpHexEncode(text);
    default: return String(text || "");
  }
}

// rpDetectDecoder picks the decoder the way Burp's "Decoded from" auto-detection does: a %XX pair
// means URL encoding, an HTML entity means HTML, all-hex means Hex, otherwise Base64 when it
// decodes to text; anything else is shown as-is.
function rpDetectDecoder(text) {
  const t = String(text || "").trim();
  if (!t) return "none";
  if (/%[0-9a-fA-F]{2}/.test(t)) return "url";
  if (/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]*);/.test(t)) return "html";
  if (/^[0-9a-fA-F]+$/.test(t) && t.length % 2 === 0) {
    const d = rpHexDecode(t);
    if (d && /[\x20-\x7e]/.test(d)) return "hex";
  }
  if (t.length >= 4 && t.length % 4 === 0) {
    const d = rpBase64Decode(t);
    if (d && !/[^\x09\x0a\x0d\x20-\x7e\u00a0-\uffff]/.test(d)) return "base64";
  }
  return "none";
}

function rpSelectionOf(tab) {
  const sel = state.repeater.selection;
  if (!sel || !tab || sel.tabId !== tab.id || !sel.text) return null;
  return sel;
}

// noteRepeaterSelection stores the editor selection and re-renders the Inspector once the
// selection settles (debounced), so the message editors keep focus while dragging.
function noteRepeaterSelection(tab, s) {
  const cur = state.repeater.selection;
  const isResp = !!(state.repeaterEditors && s && s.editor === state.repeaterEditors.resp);
  const next = s && s.text ? {
    tabId: tab.id, editor: isResp ? "response" : "request", start: s.start, end: s.end, text: s.text,
    decoder: rpDetectDecoder(s.text),
  } : null;
  if (!next && !cur) return;
  if (next && cur && cur.tabId === next.tabId && cur.editor === next.editor && cur.start === next.start && cur.end === next.end && cur.text === next.text) return;
  state.repeater.selection = next;
  clearTimeout(noteRepeaterSelection._t);
  noteRepeaterSelection._t = setTimeout(() => {
    const t = activeRepeaterTab();
    if (t && t.id === tab.id && (state.repeater.rail || "inspector") === "inspector") renderRepeaterInspector();
  }, 120);
}

function rpSelectionHtml(sel) {
  const len = sel.text.length;
  const dec = sel.decoder || rpDetectDecoder(sel.text);
  const shown = rpDecodeWith(dec, sel.text);
  const editable = sel.editor !== "response";
  const opts = RP_DECODERS.map(([v, label]) => `<option value="${v}" ${dec === v ? "selected" : ""}>${esc(label)}</option>`).join("");
  return `<details class="insp-section rp-sel" id="rp-sel" open>
      <summary>Selection <span class="rp-sel-len" id="rp-sel-len">${len} (0x${len.toString(16)})</span></summary>
      <div class="rp-sel-label">Selected text</div>
      <textarea id="rp-sel-raw" class="rp-sel-text" spellcheck="false" readonly>${esc(sel.text)}</textarea>
      <div class="rp-sel-decrow"><span class="rp-sel-label">Decoded from:</span><select id="rp-sel-decoder" title="Decoder used to show and re-encode the selection">${opts}</select></div>
      <textarea id="rp-sel-decoded" class="rp-sel-text" spellcheck="false" ${editable ? "" : "readonly"} title="${editable ? "Edit this decoded value and press Apply changes — the re-encoded text replaces the selection in the request." : "The response pane is read-only — select text in the request editor to apply a change."}">${esc(shown)}</textarea>
      <div class="rp-sel-actions"><button type="button" class="btn sm" id="rp-sel-cancel" title="Clear the selection panel">Cancel</button><button type="button" class="btn sm primary" id="rp-sel-apply" ${editable ? "" : "disabled"} title="Re-encode the edited value and replace the selected text in the request">Apply changes</button></div>
    </details>`;
}

function bindRpSelection(tab) {
  const root = $("#rp-sel");
  if (!root) return;
  const sel = state.repeater.selection;
  if (!sel) return;
  const decSel = $("#rp-sel-decoder");
  const decTa = $("#rp-sel-decoded");
  const apply = $("#rp-sel-apply");
  const cancel = $("#rp-sel-cancel");
  if (decSel) decSel.addEventListener("change", () => {
    sel.decoder = decSel.value;
    if (decTa) decTa.value = rpDecodeWith(sel.decoder, sel.text);
  });
  if (cancel) cancel.addEventListener("click", () => {
    const ed = state.repeaterEditors && state.repeaterEditors[sel.editor === "response" ? "resp" : "req"];
    state.repeater.selection = null;
    renderRepeaterInspector();
    // Collapse the caret instead of re-selecting: a real selection would fire "select" again and
    // bring the panel straight back.
    const ta = ed && ed.root && ed.root.querySelector("textarea.msg-textarea");
    if (ta) { ta.focus(); ta.setSelectionRange(sel.start, sel.start); }
  });
  if (apply) apply.addEventListener("click", () => {
    if (sel.editor === "response") return;
    const ed = state.repeaterEditors && state.repeaterEditors.req;
    const ta = ed && ed.root && ed.root.querySelector("textarea.msg-textarea");
    if (!ta) { toast("The request editor is not open — switch back to the request Pretty/Raw view.", "error"); return; }
    const dec = (decSel && decSel.value) || sel.decoder || rpDetectDecoder(sel.text);
    const newText = rpEncodeWith(dec, decTa ? decTa.value : "");
    if (ta.value.slice(sel.start, sel.end) !== sel.text) {
      toast("The selected text changed since it was shown — select it again.", "error");
      return;
    }
    ta.value = ta.value.slice(0, sel.start) + newText + ta.value.slice(sel.end);
    ta.focus();
    ta.setSelectionRange(sel.start, sel.start + newText.length);
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    state.repeater.selection = { tabId: tab.id, editor: "request", start: sel.start, end: sel.start + newText.length, text: newText, decoder: dec };
    renderRepeaterInspector();
    toast(`Applied ${dec === "none" ? "plain text" : dec} change · ${newText.length} byte(s)`, "ok");
  });
}

// ---------------------------------------------------------------------------
// shell / topbar / dock
// ---------------------------------------------------------------------------
// R78 D3: Burp's tab order — Target before Dashboard, Repeater before Intruder. R79 P5: the Scanner
// tab is gone from the navigation (the scan engine still parses captured flows; findings live
// under Target → Issues, the workspace Burp gives them). Settings stays the last tab.
const TABS = [
  { id: "target", label: "Target" },
  { id: "dashboard", label: "Dashboard" },
  { id: "proxy", label: "Proxy" },
  { id: "repeater", label: "Repeater" },
  { id: "intruder", label: "Intruder" },
  { id: "collaborator", label: "Collaborator" },
  { id: "sequencer", label: "Sequencer" },
  { id: "decoder", label: "Decoder" },
  { id: "comparer", label: "Comparer" },
  { id: "logger", label: "Logger" },
  { id: "organizer", label: "Organizer" },
  { id: "agents", label: "Agents" },
  { id: "locator", label: "Locator" },
  { id: "extensions", label: "Extensions" },
  { id: "discover", label: "Discover" },
  { id: "settings", label: "Settings" },
];
let shellMenuKind = "";

function initShell() {
  const app = $("#app");
  app.innerHTML = `
    <header class="topbar" id="topbar">
      <div class="tb-left">
        <span class="brand" title="dkproxy — desktop interception workbench"><span class="brand-mark">d</span></span>
        <button type="button" class="project-btn" id="project-btn" title="Project menu — new / open / recent projects"><span class="project-label">Project</span><span class="project-name" id="project-name">…</span><span class="project-chev">▾</span></button>
        <button type="button" class="menu-btn" id="intruder-menu-btn" title="Intruder — open the tool or reuse the selected history request">Intruder <span class="menu-chev">▾</span></button>
        <button type="button" class="menu-btn" id="repeater-menu-btn" title="Repeater — open the tool, add a tab or reuse the selected history request">Repeater <span class="menu-chev">▾</span></button>
        <button type="button" class="menu-btn" id="view-menu-btn" title="View — jump to a tool">View <span class="menu-chev">▾</span></button>
        <button type="button" class="menu-btn" id="help-menu-btn" title="Help and shortcuts">Help <span class="menu-chev">▾</span></button>
      </div>
      <div class="tb-title" id="tb-title" title="dkproxy — desktop interception workbench"><span class="tb-title-app">dkproxy</span></div>
      <div class="tb-right">
        <span class="proxy-state" id="proxy-state"><span class="dot" id="proxy-dot"></span><span id="proxy-addr-text">starting…</span><span class="dock-warn proxy-port-fallback" id="proxy-port-fallback" hidden></span></span>
        <button type="button" class="quick-search-box" id="qs-open" title="Quick Search (Ctrl+K) — flows, tabs, organizer, attacks, commands"><span class="qs-ico">⌕</span><span class="qs-label">Search</span><kbd>Ctrl+K</kbd></button>
        <button type="button" class="icon-btn" id="cmd-open" title="Command Palette (Ctrl+Shift+K)">⌘</button>
        <button type="button" class="icon-btn" id="theme-btn" title="Toggle light/dark theme">◐</button>
        <button type="button" class="icon-btn" id="btn-settings" title="Settings">⚙</button>
      </div>
    </header>
    <div class="nav-strip" id="nav-strip"><nav class="nav-tabs" id="nav-tabs" role="tablist" aria-label="Tools"></nav></div>
    <div id="project-menu-slot"></div>
    <div id="shell-menu" class="ctx-menu shell-menu" hidden></div>
    <main class="view" id="view"></main>
    <footer class="bottom-dock" id="bottom-dock"></footer>
    <div id="event-drawer-slot"></div>
    <div id="qs-root"></div>
    <div id="startup-root"></div>
  `;
  renderTopbar();
  renderDock();
  bindShellEvents();
}

function renderTopbar() {
  const nav = $("#nav-tabs");
  if (!nav) return;
  nav.innerHTML = TABS.map((t) => {
    const badge = t.id === "proxy" && state.intercepts.length > 0 ? `<span class="nav-badge">${state.intercepts.length}</span>` : "";
    return `<button type="button" class="nav-tab ${state.tab === t.id ? "active" : ""}" data-tab="${t.id}" role="tab" aria-selected="${state.tab === t.id}">${esc(t.label)}${badge}</button>`;
  }).join("");
  nav.querySelectorAll(".nav-tab").forEach((b) => b.addEventListener("click", () => switchTab(b.dataset.tab)));
  const projName = state.project ? state.project.name : "No project";
  // R78 D3: the project name lives in ONE place — the Project button. The centre title and the
  // status-bar copy were removed (it used to be shown three times).
  $("#project-name").textContent = projName;
  const tbTitle = $("#tb-title"); if (tbTitle) tbTitle.title = state.project ? state.project.path || state.project.name : "";
  const addr = state.health && state.health.proxyAddr ? state.health.proxyAddr : "not listening";
  $("#proxy-addr-text").textContent = addr;
  const dot = $("#proxy-dot");
  dot.className = "dot " + (state.health && state.health.proxyRunning ? "on" : "warn");
  $("#btn-settings").onclick = () => switchTab("settings");
}

function renderProjectMenu() {
  const slot = $("#project-menu-slot");
  if (!slot) return;
  if (!state.projectMenuOpen) { slot.innerHTML = ""; return; }
  const cur = state.project || {};
  const paused = !!(state.startupInfo && state.startupInfo.automationPaused);
  const items = state.projects.map((p) => `<div class="project-item ${p.current ? "current" : ""}" data-path="${esc(p.path)}"><span class="pi-name">${esc(p.name)}${p.current ? " · current" : ""}</span><span class="pi-path">${esc(p.path)}</span></div>`).join("");
  slot.innerHTML = `<div class="project-menu" id="project-menu">
    <h3>Current project</h3>
    <div class="pm-current"><div class="pi-name">${esc(cur.name || "")}</div><div class="pm-path">${esc(cur.path || "")}</div><div class="hint">Flows, Repeater tabs and settings are saved automatically in this project folder.</div></div>
    <h3>Recent projects</h3>
    ${items || `<div class="hint">No recent projects yet.</div>`}
    <div class="project-actions">
      <h3 style="margin:0">New project</h3>
      <div class="row"><input type="text" id="new-project-name" class="wide" placeholder="project name (e.g. client-engagement)" style="flex:1"><button type="button" class="btn primary" id="btn-new-project">Create</button></div>
      <button type="button" class="btn" id="btn-open-project-dialog">Open existing project folder…</button>
      <div class="hint">Choose any folder; dkproxy creates/uses <span class="mono">dkproxy.db</span> and <span class="mono">ca/</span> there.</div>
      <h3 style="margin:8px 0 0">Project file (.dk)</h3>
      <div class="row"><button type="button" class="btn" id="btn-save-bundle" title="Write this project to a single .dk file">Save project as .dk…</button><button type="button" class="btn" id="btn-open-bundle" title="Import and open a .dk project file">Open .dk file…</button></div>
      <div class="hint">A .dk file is one portable file (project database + CA). Double-clicking it, or <span class="mono">dkproxy &lt;file.dk&gt;</span>, opens it straight away.</div>
      ${paused ? `<button type="button" class="btn" id="btn-resume-tasks" title="Restart the automated tasks paused at startup">Resume automated tasks</button><div class="hint">Automated tasks (automatic backups) are paused for this session.</div>` : ""}
    </div>
  </div>`;
  $$(".project-item", slot).forEach((el) => el.addEventListener("click", async () => {
    state.projectMenuOpen = false;
    renderProjectMenu();
    await switchProject(() => App.OpenProject(el.dataset.path));
  }));
  $("#btn-new-project", slot).addEventListener("click", async () => {
    const name = ($("#new-project-name", slot).value || "").trim();
    if (!name) { toast("Enter a project name", "error"); return; }
    state.projectMenuOpen = false;
    renderProjectMenu();
    await switchProject(() => App.NewProject(name));
  });
  $("#btn-open-project-dialog", slot).addEventListener("click", async () => {
    state.projectMenuOpen = false;
    renderProjectMenu();
    await switchProject(() => App.OpenProjectDialog(), true);
  });
  $("#new-project-name", slot).addEventListener("keydown", (e) => { if (e.key === "Enter") $("#btn-new-project", slot).click(); });
  const saveBtn = $("#btn-save-bundle", slot);
  if (saveBtn) saveBtn.addEventListener("click", async () => {
    state.projectMenuOpen = false; renderProjectMenu();
    try {
      const r = await App.SaveProjectBundleDialog();
      toast(`Saved ${r.name} (${Math.max(1, Math.round((r.bytes || 0) / 1024))} KB)`, "ok");
    } catch (e) { if (!/cancel/i.test(errorMsg(e))) toast(errorMsg(e), "error"); }
  });
  const openBtn = $("#btn-open-bundle", slot);
  if (openBtn) openBtn.addEventListener("click", async () => {
    state.projectMenuOpen = false; renderProjectMenu();
    await switchProject(() => App.OpenProjectBundleDialog(true), true);
  });
  const resumeBtn = $("#btn-resume-tasks", slot);
  if (resumeBtn) resumeBtn.addEventListener("click", async () => {
    state.projectMenuOpen = false; renderProjectMenu();
    try {
      await App.ResumeAutomatedTasks();
      try { state.startupInfo = await App.GetStartupState(); } catch (_) {}
      toast("Automated tasks resumed", "ok");
      renderProjectMenu();
    } catch (e) { toast(errorMsg(e), "error"); }
  });
}

async function switchProject(fn, allowCancel = false) {
  try {
    const proj = await fn();
    await reloadProject();
    toast(`Project: ${proj.name}`, "ok");
  } catch (e) {
    if (allowCancel && /cancel/i.test(errorMsg(e))) return;
    toast(errorMsg(e), "error");
  }
}

async function reloadProject() {
  state.selectedFlowId = null; state.selectedFlow = null;
  state.flows = []; state.totalFlows = 0;
    state.repeater.loaded = false; state.repeater.tabs = []; state.repeater.activeId = null; state.repeater.responseByTabId = {}; state.repeater.historyByTabId = {}; state.repeater.historyLoaded = {}; state.repeater.inFlightKeys = [];
  state.intercepts = []; state.selectedInterceptId = null; state.interceptEdit = null; state.interceptKey = "";
  state.logs = []; state.showLogs = false;
  state.target = { sub: state.target.sub || "sitemap", flows: [], hosts: [], selectedHost: "", selectedFlowId: null, selectedFlow: null, selectedPath: "__host__", selectedPathKind: "host", collapsed: [], issues: [], issuesLoading: false, hide4xx: false, hideStatic: false, hideNonGet: false, includeDraft: null, excludeDraft: null, scopeStatus: "", loading: false, crawlDepth: 2, crawlMaxUrls: 40, crawling: false, crawlKey: "", lastCrawl: null };
  state.logger = { flows: [], total: 0, tool: "", method: "", query: "", selectedFlowId: null, selectedFlow: null, hideNonGet: false, loading: false, mode: "http", wsMessages: [], wsTotal: 0, wsDirection: "", selectedWsId: null, wsSelected: null };
  state.organizer = { items: [], collections: ["Inbox"], collection: "Inbox", status: "", query: "", tool: "", collectionSearch: "", selectedId: null, selectedItem: null, loading: false, extraCollections: [] };
  state.dashboard = { tasks: [], health: null, loaded: false, filter: "", selectedTaskId: 0, rightTab: "summary", issues: [], issuesTotal: 0, issuesLoaded: false, issuesLoading: false, issuesError: "" };
  state.matchReplace = { rules: null, inScopeOnly: false, status: "" };
  state.intruder.metaLoaded = false; state.intruder.savedAttacks = []; state.intruder.resourcePools = []; state.intruder.selectedAttackId = 0; state.intruder.poolDraft = null; state.intruder.result = null; state.intruder.runs = []; state.intruder.runsLoaded = false; state.intruder.displayedRunId = 0; state.intruder.resultPersisted = false; state.intruder.status = ""; state.intruder.tabs = null; state.intruder.activeTabId = null; state.intruder.nextTabId = 1; state.intruder.attackName = "";
  state.sequencer.sub = "live"; state.sequencer.text = ""; state.sequencer.decodeBase64 = false; state.sequencer.deviation = 5; state.sequencer.padShort = false; state.sequencer.padChar = "0"; state.sequencer.result = null; state.sequencer.busy = false; state.sequencer.capture = { url: "", method: "GET", regex: "", count: 40, delayMs: 0, headers: "", body: "", status: "", error: "" };
  state.collaborator = { loaded: false, running: false, stateBind: "127.0.0.1", statePort: 8099, stateBaseURL: "", listenerAddr: "", error: "", bind: "127.0.0.1", port: 8099, baseURL: "", payloads: [], mintCount: 3, interactions: [], total: 0, selectedId: null, polling: true, lastSync: 0, busy: false, proto: "all", search: "", is: null, isMintCount: 3, isBusy: false, isPolling: false, isSaving: false, isLastPoll: 0 };
  state.locator.result = null; state.locator.busy = false; state.locator.selectedFlowId = null; state.locator.text = ""; state.locator.watch = null; state.locator.watchLoaded = false; state.locator.watchEpoch = (state.locator.watchEpoch || 0) + 1; state.locator.saved = []; state.locator.savedLoaded = false; state.locator.selectedSavedId = 0;
  state.agents = { loaded: false, state: null, selectedId: 0, newToken: "", newAgentName: "", formOpen: false, newName: "", error: "" };
  state.extensions = { loaded: false, items: [], hooks: [], store: [], settings: { defaultLanguage: "javascript", autoEnable: true }, tab: "installed", selectedId: 0, editing: null, isNew: false, error: "", nextStep: "" };
  if (state.scanWizard.open) closeScanWizard(); state.scanWizard.open = false; state.scanWizard.step = 1; state.scanWizard.profile = "balanced"; state.scanWizard.targetUrl = ""; state.scanWizard.recentTargets = []; state.scanWizard.customChecks = null; state.scanWizard.outcome = null; state.scanWizard.error = ""; state.scanWizard.busy = false; state.scanWizard.runKey = "";
  state.comparer.flows = null; state.comparer.result = null; state.comparer.hexResult = null; state.comparer.error = ""; state.comparer.draftLoaded = false; state.comparer.draftDirty = false; state.comparer.left = ""; state.comparer.right = ""; state.comparer.mode = "lines"; state.comparer.masks = { dates: false, uuids: false, hex: false, numbers: false };
  state.ws = { messages: [], total: 0, direction: "", query: "", selectedId: null, selected: null, loading: false, view: "pretty", pending: [], pendingSelectedId: null, pendingDraftId: null, pendingText: "", pendingBase64: "", pendingBusy: false, sendOpen: false, sendUrl: "", sendOpcode: "text", sendPayload: "", sendTimeout: 1500, sendMax: 10, sendBusy: false, sendResult: null, sendError: "" };
  state.scanner = { sub: state.scanner.sub || "checks", catalog: state.scanner.catalog || null, policy: state.scanner.policy || null, policyError: state.scanner.policyError || "", ruleFilter: state.scanner.ruleFilter || "", activeRuleFilter: state.scanner.activeRuleFilter || "", runs: [], flows: null, targetFlowId: "", targetUrl: "", activeTarget: null, issues: [], issueTotal: 0, filterSeverity: "", filterCheck: "", filterQuery: "", selectedIssueId: null, selectedIssue: null, selectedChecks: null, activeRunKey: "", canceling: false, passiveBusy: false, activeBusy: false, status: "", lastOutcome: null, loading: false };
  await Promise.all([refreshSettings(), refreshProject(), refreshHealth(), refreshLogs()]);
  if (state.tab === "repeater") { await loadRepeaterTabs(); }
  renderTopbar();
  renderDock();
  renderView();
}

function renderShellMenu() {
  const menu = $("#shell-menu");
  if (!menu) return;
  if (!shellMenuKind) { menu.hidden = true; menu.innerHTML = ""; return; }
  const item = (act, label, extra = "") => `<button type="button" data-act="${act}" title="${esc(label)}">${label}${extra}</button>`;
  const selFlow = state.selectedFlow && state.selectedFlow.id ? state.selectedFlow : null;
  const selHint = selFlow ? "" : `<span class="menu-note">select a history flow first</span>`;
  let items = "";
  if (shellMenuKind === "intruder") {
    items += `<div class="menu-heading">Intruder</div>`;
    items += item("tab:intruder", "Open Intruder");
    items += `<div class="ctx-sep"></div>`;
    items += `<button type="button" data-act="intruder-flow" ${selFlow ? "" : "disabled"} title="Open a new Intruder attack tab with the selected history request">Send selected flow to Intruder</button>`;
    if (!selFlow) items += selHint;
  } else if (shellMenuKind === "repeater") {
    items += `<div class="menu-heading">Repeater</div>`;
    items += item("tab:repeater", "Open Repeater");
    items += item("repeater-new", "New Repeater tab");
    items += `<div class="ctx-sep"></div>`;
    items += `<button type="button" data-act="repeater-flow" ${selFlow ? "" : "disabled"} title="Open the selected history request in a new Repeater tab">Send selected flow to Repeater</button>`;
    if (!selFlow) items += selHint;
  } else if (shellMenuKind === "view") {
    items += `<div class="menu-heading">Tools</div>`;
    for (const t of TABS) {
      items += `<button type="button" data-act="tab:${t.id}" class="${state.tab === t.id ? "active" : ""}"><span>${esc(t.label)}</span>${state.tab === t.id ? `<span class="menu-check">●</span>` : ""}</button>`;
    }
    items += `<div class="ctx-sep"></div>`;
    items += item("search", `Quick Search… ${hotkeyMenuKbd("Open search window")}`);
    items += item("commands", `Command Palette… ${hotkeyMenuKbd("Open command palette")}`);
    items += item("theme", "Toggle light / dark theme");
  } else {
    items += `<div class="menu-heading">dkproxy ${esc((state.health && state.health.version) || "")}</div>`;
    items += item("search", `Quick Search… ${hotkeyMenuKbd("Open search window")}`);
    items += item("commands", `Command Palette… ${hotkeyMenuKbd("Open command palette")}`);
    items += item("settings", "Settings");
    items += item("hotkeys", `Hotkeys… ${hotkeyMenuKbd("Open hotkeys settings")}`);
    items += `<div class="ctx-sep"></div>`;
    items += item("about", "About dkproxy");
  }
  menu.innerHTML = items;
  menu.hidden = false;
  const anchor = shellMenuKind === "intruder" ? $("#intruder-menu-btn")
    : shellMenuKind === "repeater" ? $("#repeater-menu-btn")
    : shellMenuKind === "view" ? $("#view-menu-btn") : $("#help-menu-btn");
  if (anchor) {
    const r = anchor.getBoundingClientRect();
    menu.style.left = Math.max(4, Math.min(window.innerWidth - 248, r.left)) + "px";
    menu.style.top = (r.bottom + 1) + "px";
  }
  menu.querySelectorAll("button").forEach((b) => b.addEventListener("click", (e) => {
    e.stopPropagation();
    const act = b.dataset.act || "";
    shellMenuKind = ""; renderShellMenu();
    if (act.startsWith("tab:")) switchTab(act.slice(4));
    else if (act === "intruder-flow") { if (state.selectedFlow) sendFlowToIntruder(state.selectedFlow); }
    else if (act === "repeater-flow") { if (state.selectedFlow) sendFlowToRepeater(state.selectedFlow); }
    else if (act === "repeater-new") {
      // switch first, then add the tab once the Repeater view has loaded its tabs
      switchTab("repeater");
      const addTab = () => {
        const t = newRepeaterTab();
        state.repeater.tabs.push(t);
        state.repeater.activeId = t.id;
        renderRepeaterView();
      };
      if (state.repeater.loaded) addTab();
      else setTimeout(() => { if (state.tab === "repeater") addTab(); }, 120);
    }
    else if (act === "search") qsOpen("all");
    else if (act === "commands") qsOpen("commands");
    else if (act === "theme") cycleTheme();
    else if (act === "settings") switchTab("settings");
    else if (act === "hotkeys") openSettingsPage("hotkeys");
    else if (act === "about") toast("dkproxy — desktop interception workbench · Wails v3 + Go · Open Suite–style UI", "ok");
  }));
}

function renderDock() {
  const dock = $("#bottom-dock");
  if (!dock) return;
  const memMB = state.health && state.health.memoryMB ? Number(state.health.memoryMB) : 0;
  const totalMB = state.health && state.health.totalMemoryMB ? Number(state.health.totalMemoryMB) : 0;
  const memPct = totalMB > 0 ? Math.max(0, Math.min(100, (memMB / totalMB) * 100)) : 0;
  const memApp = memMB > 0 ? fmtMemMB(memMB) : "—";
  const memTotal = totalMB > 0 ? ` of ${fmtMemMB(totalMB)}` : "";
  dock.innerHTML = `
    <button type="button" class="dock-item" id="dock-logs">Event log <span class="cnt">(${state.logs.length})</span></button>
    <button type="button" class="dock-item" id="dock-issues">All issues <span class="cnt">(${state.health.issues ?? 0})</span></button>
    <button type="button" class="dock-item" id="dock-flows">Flows <span class="cnt">(${state.health.flows ?? state.totalFlows})</span></button>
    <button type="button" class="dock-item" id="dock-intercepts" title="Messages currently held in Proxy → Intercept (click to open the intercept queue)">Intercepts <span class="cnt">(${state.health.pendingIntercepts || 0})</span></button>
    <span class="dock-right">
      <span class="dock-item" id="dock-memory" style="cursor:default" title="Resident memory of the dkproxy process (Go backend + embedded WebView host). WebView2 helper processes are not included.">Memory: <span class="cnt">${esc(memApp + memTotal)}</span></span>
      ${(state.settings && state.settings.showMemoryMeter === false) ? "" : `<span class="mem-meter" id="dock-mem-meter" title="Share of system memory used by dkproxy"><i style="width:${memPct.toFixed(1)}%"></i></span>`}
    </span>`;
  $("#dock-logs").addEventListener("click", () => { state.showLogs = !state.showLogs; renderEventDrawer(); });
  $("#dock-flows").addEventListener("click", () => { switchTab("proxy"); state.proxySub = "history"; renderView(); });
  $("#dock-intercepts").addEventListener("click", () => { state.tab = "proxy"; state.proxySub = "intercept"; renderTopbar(); renderView(); });
  $("#dock-issues").addEventListener("click", () => { state.target.sub = "issues"; state.scanner.sub = "issues"; switchTab("target"); });
  renderEventDrawer();
}

function fmtMemMB(mb) {
  if (!mb || mb <= 0) return "—";
  if (mb >= 1024) return (mb / 1024).toFixed(2) + " GB";
  return mb + " MB";
}

function renderEventDrawer() {
  const slot = $("#event-drawer-slot");
  if (!slot) return;
  if (!state.showLogs) { slot.innerHTML = ""; return; }
  const rows = state.logs.length ? state.logs.slice().reverse().map(esc).join("\n") : "No events yet.";
  slot.innerHTML = `<div class="event-drawer"><div class="event-drawer-head"><span>Event log</span><span class="muted">${state.logs.length} events</span><span class="spacer"></span><button type="button" class="btn sm" id="ev-clear">Clear</button><button type="button" class="btn sm" id="ev-close">Close</button></div><div class="event-drawer-body">${rows}</div></div>`;
  $("#ev-close").onclick = () => { state.showLogs = false; renderEventDrawer(); };
  $("#ev-clear").onclick = async () => { try { await App.ClearLogs(); await refreshLogs(); } catch (_) {} };
}

function bindShellEvents() {
  const qsBtn = $("#qs-open"); if (qsBtn) qsBtn.addEventListener("click", () => qsOpen("all"));
  const cmdBtn = $("#cmd-open"); if (cmdBtn) cmdBtn.addEventListener("click", () => qsOpen("commands"));
  const themeBtn = $("#theme-btn"); if (themeBtn) themeBtn.addEventListener("click", cycleTheme);
  $("#project-btn").addEventListener("click", async (e) => {
    e.stopPropagation();
    shellMenuKind = ""; renderShellMenu();
    state.projectMenuOpen = !state.projectMenuOpen;
    if (state.projectMenuOpen) {
      try { state.projects = await App.GetProjects(); } catch (_) {}
      try { state.startupInfo = await App.GetStartupState(); } catch (_) {}
    }
    renderProjectMenu();
  });
  for (const [id, kind] of [["#intruder-menu-btn", "intruder"], ["#repeater-menu-btn", "repeater"], ["#view-menu-btn", "view"], ["#help-menu-btn", "help"]]) {
    const btn = $(id); if (!btn) continue;
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      state.projectMenuOpen = false; renderProjectMenu();
      shellMenuKind = shellMenuKind === kind ? "" : kind;
      renderShellMenu();
    });
  }
  document.addEventListener("click", (e) => {
    if (state.projectMenuOpen && !e.target.closest("#project-menu") && !e.target.closest("#project-btn")) {
      state.projectMenuOpen = false; renderProjectMenu();
    }
    if (shellMenuKind && !e.target.closest("#shell-menu") && !e.target.closest(".menu-btn")) {
      shellMenuKind = ""; renderShellMenu();
    }
    const ctx = $("#ctx-menu");
    if (ctx && !ctx.hidden && !e.target.closest("#ctx-menu")) { ctx.hidden = true; closeCtxSubmenu(); }
    const csub = $("#ctx-menu-sub");
    if (csub && !csub.hidden && !e.target.closest("#ctx-menu-sub") && !e.target.closest("#ctx-tab-group-row")) closeCtxSubmenu();
  });
  document.addEventListener("keydown", (e) => {
    // Ctrl+K (Quick Search) / Ctrl+Shift+K (Command Palette) and every other rebindable shortcut are
    // dispatched by initHotkeys() (capture phase) using the bindings from Settings → Hotkeys.
    if (e.key === "Escape" && document.getElementById("sw-root")) { e.preventDefault(); if (!state.scanWizard.busy) closeScanWizard(); return; }
    if (e.key === "Escape" && document.getElementById("poc-root")) { e.preventDefault(); closePocModal(); return; }
    if (e.key === "Escape" && document.getElementById("lg-columns-root")) { e.preventDefault(); closeLoggerColumnsModal(); return; }
    if (e.key === "Escape" && document.getElementById("hc-columns-root")) { e.preventDefault(); closeHistoryColumnsModal(); return; }
    if (e.key === "Escape" && document.getElementById("rpg-edit-root")) { e.preventDefault(); closeEditRepeaterGroupModal(); return; }
    if (e.key === "Escape" && state.ws && state.ws.sendOpen && !state.ws.sendBusy) { e.preventDefault(); closeWSSendDialog(); return; }
    if (e.key === "Escape") { $("#ctx-menu").hidden = true; closeCtxSubmenu(); state.projectMenuOpen = false; renderProjectMenu(); shellMenuKind = ""; renderShellMenu(); }
  });
  bindRequestContextMenus();
  bindFlowRowContextMenus();
}

function switchTab(tab) {
  if ($("#it-result-popup")) closeIntruderResultsPopup(false);
  // R79 P5: the Scanner tab is gone — anything that still asks for it lands on Target → Issues.
  if (tab === "scanner") { tab = "target"; state.target.sub = "issues"; }
  if (tab === "settings") state.settingsPage = "general";
  state.tab = tab;
  state.showLogs = state.showLogs && false;
  renderTopbar();
  renderView();
}

// ---------------------------------------------------------------------------
// polling / refresh helpers
// ---------------------------------------------------------------------------
async function refreshHealth() {
  try {
    state.health = await App.GetHealth();
  } catch (_) { state.health = Object.assign({}, state.health, { status: "offline" }); }
  const addr = $("#proxy-addr-text"); if (addr) addr.textContent = state.health.proxyAddr || "not listening";
  // R79 T10/P6: the port-fallback warning lives next to the proxy indicator in the top bar now —
  // Burp's status bar carries only Event log / All issues / Memory.
  const pf = $("#proxy-port-fallback");
  if (pf) {
    const h = state.health || {};
    if (h.proxyPortFallback) {
      pf.hidden = false;
      pf.textContent = `⚠ port ${h.proxyPortRequested} in use → ${String(h.proxyAddr || "").split(":")[1] || ""}`;
      pf.title = `The configured proxy port ${h.proxyPortRequested} was already in use, so dkproxy is listening on ${h.proxyAddr || ""} instead. The configured port is unchanged and is retried on every start — change it in Settings → Proxy if you want a fixed address.`;
    } else { pf.hidden = true; pf.textContent = ""; }
  }
  if (typeof renderDock === "function") renderDock();
  const dot = $("#proxy-dot"); if (dot) dot.className = "dot " + (state.health.proxyRunning ? "on" : "warn");
}
async function refreshProject() {
  try { state.project = await App.GetProject(); } catch (_) {}
}
// R51 — Settings → User interface → Message editor: font size + Pretty-view line wrapping.
function applyEditorPreferences() {
  const st = state.settings || {};
  const size = Number(st.editorFontSize) || 11.5;
  const wrap = st.editorWrapText !== "nowrap";
  document.documentElement.style.setProperty("--editor-font-size", size + "px");
  document.body.classList.toggle("editor-wrap-off", !wrap);
  document.body.classList.toggle("editor-font-custom", Math.abs(size - 11.5) > 0.01);
  document.body.classList.toggle("editor-highlight-off", st.editorHighlight === "off");
}
// R61 — Settings → User interface → Display: menu/UI font size and table zebra stripes.
function applyDisplayPreferences() {
  const st = state.settings || {};
  let size = Number(st.uiFontSize) || 12;
  if (size < 11 || size > 14) size = 12;
  document.documentElement.style.setProperty("--ui-font-size", size + "px");
  document.body.classList.toggle("ui-font-custom", size !== 12);
  document.body.classList.toggle("table-zebra-off", st.tableZebra === "off");
}
async function refreshSettings() {
  try { state.settings = await App.GetSettings(); } catch (_) { state.settings = null; }
  applyEditorPreferences();
  applyDisplayPreferences();
}
async function refreshLogs() {
  try { state.logs = await App.GetLogs(); } catch (_) { state.logs = []; }
  renderDock();
}
async function poll() {
  await refreshHealth();
  await refreshLogs();
  // R79 P1: double-clicking a .dk while dkproxy is running opens it in this instance — the project
  // changes underneath the UI, so pick that up and reload.
  if (Date.now() - (state.lastProjectSync || 0) > 2000) {
    state.lastProjectSync = Date.now();
    try {
      const p = await App.GetProject();
      if (p && p.path && state.project && state.project.path && p.path !== state.project.path) {
        await reloadProject();
        toast(`Project: ${p.name}`, "ok");
      }
    } catch (_) {}
  }
  if (state.tab === "proxy" && state.proxySub === "history") await refreshHistory(false);
  if (state.tab === "proxy" && state.proxySub === "intercept") await pollIntercepts();
  if (state.tab === "proxy" && state.proxySub === "websockets") { await refreshWSHistory(false); await refreshWSPending(); }
  if (state.tab === "logger") await refreshLogger(false);
  if (state.tab === "dashboard") await refreshDashboard();
  if (state.tab === "collaborator" && state.collaborator.loaded && state.collaborator.polling) {
    const now = Date.now();
    const cIs = state.collaborator.is || {};
    if (cIs.running && !state.collaborator.isPolling && now - (state.collaborator.isLastPoll || 0) >= Math.max(1000, (Number(cIs.pollInterval) || 5) * 1000)) {
      await pollInteractsh(false);
    }
    if (now - (state.collaborator.lastSync || 0) > 1200) { state.collaborator.lastSync = now; await refreshCollaborator(true); }
  }
  if (state.tab === "agents" && state.agents && state.agents.loaded) {
    const now = Date.now();
    if (now - (state.agents.approvalSync || 0) > 900) {
      state.agents.approvalSync = now;
      try {
        const pend = await App.GetAgentApprovals();
        const sig = (pend || []).map((x) => x.id + ":" + x.status).join(",");
        if (sig !== (state.agents.approvalSig || "")) { state.agents.approvalSig = sig; await refreshAgents(); }
      } catch (_) {}
    }
  }
  // Locator Watch keeps checking new traffic even while another tool is open.
  if (state.locator.watch && state.locator.watch.active && !state.locator.watch.paused) {
    const now = Date.now();
    if (now - (state.locator.watch.lastPoll || 0) >= 1600) { state.locator.watch.lastPoll = now; await pollLocatorWatch(); }
  }
}
let lastPollAt = 0;
async function tick() {
  const now = Date.now();
  if (now - lastPollAt < 850) return;
  lastPollAt = now;
  try { await poll(); } catch (_) {}
}

// ---------------------------------------------------------------------------
// view router
// ---------------------------------------------------------------------------
function renderView() {
  const view = $("#view");
  if (!view) return;
  if (state.ws && state.ws.sendOpen && !(state.tab === "proxy" && state.proxySub === "websockets")) closeWSSendDialog();
  if (state.tab !== "logger" && document.getElementById("lg-columns-root")) closeLoggerColumnsModal();
  if (document.getElementById("poc-root")) closePocModal();
  if (document.getElementById("sw-root") && !state.scanWizard.busy) closeScanWizard();
  if (!view.dataset.tab || view.dataset.tab !== state.tab) view.innerHTML = "";
  view.dataset.tab = state.tab;
  if (state.tab === "target") renderTargetView();
  else if (state.tab === "dashboard") renderDashboardView();
  else if (state.tab === "proxy") renderProxyView();
  else if (state.tab === "repeater") renderRepeaterView();
  else if (state.tab === "collaborator") renderCollaboratorView();
  else if (state.tab === "intruder") renderIntruderView();
  else if (state.tab === "sequencer") renderSequencerView();
  else if (state.tab === "decoder") renderDecoderView();
  else if (state.tab === "comparer") renderComparerView();
  else if (state.tab === "logger") renderLoggerView();
  else if (state.tab === "organizer") renderOrganizerView();
  else if (state.tab === "agents") renderAgentsView();
  else if (state.tab === "locator") renderLocatorView();
  else if (state.tab === "extensions") renderExtensionsView();
  else if (state.tab === "discover") renderDiscoverView();
  else if (state.tab === "settings") renderSettingsView();
}

// ===========================================================================
// PROXY
// ===========================================================================
function renderProxyView() {
  const view = $("#view");
  if (state.ws && state.ws.sendOpen && state.proxySub !== "websockets") closeWSSendDialog();
  view.innerHTML = `
    <div class="subbar">
      <button type="button" class="subtab ${state.proxySub === "intercept" ? "active" : ""}" data-sub="intercept">Intercept</button>
      <button type="button" class="subtab ${state.proxySub === "history" ? "active" : ""}" data-sub="history">HTTP history</button>
      <button type="button" class="subtab ${state.proxySub === "websockets" ? "active" : ""}" data-sub="websockets">WebSockets history</button>
      <button type="button" class="subtab ${state.proxySub === "matchreplace" ? "active" : ""}" data-sub="matchreplace">Match and replace</button>
      <button type="button" class="subtab ${state.proxySub === "settings" ? "active" : ""}" data-sub="settings">Proxy settings</button>
    </div>
    <div id="proxy-content" style="flex:1;min-height:0;display:flex;flex-direction:column;overflow:hidden"></div>`;
  view.querySelectorAll(".subtab").forEach((b) => b.addEventListener("click", () => {
    state.proxySub = b.dataset.sub;
    if (state.proxySub === "matchreplace") state.matchReplace.rules = null;
    if (state.proxySub === "settings") state.settingsPage = "proxy";
    renderProxyView();
    if (state.proxySub === "history") refreshHistory(true);
    if (state.proxySub === "intercept") pollIntercepts(true);
    if (state.proxySub === "websockets") refreshWSHistory(true);
  }));
  if (state.proxySub === "intercept") renderInterceptView();
  else if (state.proxySub === "history") renderHistoryView();
  else if (state.proxySub === "websockets") renderWSHistoryView();
  else if (state.proxySub === "matchreplace") renderMatchReplaceView();
  else { state.settingsPage = "proxy"; renderSettingsView($("#proxy-content")); }
}

// Open a Chromium-based browser through the proxy (see browser.go), used by Proxy > Intercept.
async function openProxyBrowserNow() {
  try {
    const res = await App.OpenProxyBrowser();
    if (!res || !res.ok) { toast((res && res.error) || "Could not open a browser", "error"); return; }
    toast(res.fallback ? "Opened the system default browser — configure it to use this proxy to capture traffic" : ("Opened " + res.browser + " through proxy " + res.proxy), "ok");
  } catch (e) { toast(errorMsg(e), "error"); }
}

const INTERCEPT_ART = `<svg width="96" height="96" viewBox="0 0 96 96" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
  <rect x="20" y="12" width="56" height="72" rx="10" fill="#fff" stroke="#e9c9ab" stroke-width="2"/>
  <rect x="29" y="24" width="38" height="6" rx="3" fill="#f3e6da"/>
  <rect x="29" y="36" width="26" height="6" rx="3" fill="#f3e6da"/>
  <rect x="29" y="54" width="38" height="18" rx="9" fill="#fdf0e5" stroke="#e87722" stroke-width="2"/>
  <circle cx="58" cy="63" r="5" fill="#e87722"/>
  <circle cx="28" cy="63" r="3" fill="#f3e6da"/>
  <circle cx="14" cy="48" r="3" fill="#e87722"/>
  <circle cx="82" cy="48" r="3" fill="#e87722"/>
</svg>`;
// ---------- Proxy > Intercept ----------
function renderInterceptView() {
  const root = $("#proxy-content");
  if (!root) return;
  const s = state.settings || { interceptRequests: false, interceptResponses: false };
  const on = s.interceptRequests || s.interceptResponses;
  root.innerHTML = `
    <div class="intercept-layout">
      <div class="intercept-queue"><div class="queue-head">Intercept queue</div><div class="queue-list" id="intercept-queue"></div></div>
      <div class="intercept-main">
        <div class="intercept-toolbar">
          <button type="button" class="btn ic-toggle ${on ? "on" : ""}" id="ic-pill" title="Click to toggle request interception"><span class="ic-dot"></span>Intercept ${on ? "on" : "off"}</button>
          <span class="sep"></span>
          <button type="button" class="btn" id="ic-forward">Forward</button>
          <button type="button" class="btn" id="ic-drop">Drop</button>
          <button type="button" class="btn" id="ic-forward-all">Forward all</button>
          <button type="button" class="btn" id="ic-drop-all">Drop all</button>
          <span class="spacer"></span>
          <label class="inline"><input type="checkbox" id="ic-req" ${s.interceptRequests ? "checked" : ""}> Intercept requests</label>
          <label class="inline"><input type="checkbox" id="ic-resp" ${s.interceptResponses ? "checked" : ""}> Intercept responses</label>
          <span class="sep"></span>
          <button type="button" class="btn" id="ic-open-browser" title="Launch a browser routed through this proxy (dedicated profile)">Open browser</button>
        </div>
        <div class="intercept-editor-wrap" id="intercept-editor-wrap"></div>
      </div>
    </div>`;
  const setToggle = async (req, resp) => {
    try {
      if (!state.settings) return;
      const next = clone(state.settings);
      next.interceptRequests = req; next.interceptResponses = resp;
      state.settings = await App.SaveSettings(next);
      renderInterceptView();
      pollIntercepts(true);
    } catch (e) { toast(errorMsg(e), "error"); }
  };
  const openBrowserBtn = $("#ic-open-browser");
  if (openBrowserBtn) openBrowserBtn.addEventListener("click", openProxyBrowserNow);
  const pillBtn = $("#ic-pill");
  if (pillBtn) pillBtn.addEventListener("click", () => {
    const curOn = !!(state.settings && (state.settings.interceptRequests || state.settings.interceptResponses));
    setToggle(!curOn, false);
  });
  $("#ic-req").addEventListener("change", (e) => setToggle(e.target.checked, !!($("#ic-resp") && $("#ic-resp").checked)));
  $("#ic-resp").addEventListener("change", (e) => setToggle(!!($("#ic-req") && $("#ic-req").checked), e.target.checked));
  $("#ic-forward").addEventListener("click", () => interceptAction("resume", false));
  $("#ic-drop").addEventListener("click", () => interceptAction("drop", false));
  $("#ic-forward-all").addEventListener("click", () => interceptAction("resume", true));
  $("#ic-drop-all").addEventListener("click", () => interceptAction("drop", true));
  renderInterceptQueue();
  renderInterceptEditor();
}

function renderInterceptQueue() {
  const el = $("#intercept-queue");
  if (!el) return;
  const layoutEl = $(".intercept-layout");
  if (layoutEl) layoutEl.classList.toggle("queue-empty", !state.intercepts.length);
  if (!state.intercepts.length) {
    el.innerHTML = `<div class="queue-empty">No messages are held.</div>`;
    return;
  }
  el.innerHTML = state.intercepts.map((p) => `<div class="queue-item ${p.id === state.selectedInterceptId ? "active" : ""}" data-id="${p.id}">
    <div class="qi-line"><span class="qi-dir ${esc(p.direction)}">${esc(p.direction)}</span><span class="mono small">#${p.id}</span><span class="spacer"></span><span class="muted small">${esc(p.flow.method)}</span></div>
    <div class="qi-url" title="${esc(p.flow.url)}">${esc(p.flow.url)}</div></div>`).join("");
  el.querySelectorAll(".queue-item").forEach((it) => it.addEventListener("click", () => {
    state.selectedInterceptId = Number(it.dataset.id);
    state.interceptEdit = null;
    renderInterceptQueue();
    renderInterceptEditor();
  }));
}

function renderInterceptEditor() {
  const wrap = $("#intercept-editor-wrap");
  if (!wrap) return;
  const p = state.intercepts.find((x) => x.id === state.selectedInterceptId);
  const s = state.settings || {};
  if (!p) {
    state.interceptEditors = { req: null, resp: null };
    const on = s.interceptRequests || s.interceptResponses;
    wrap.innerHTML = `<div class="intercept-empty">
      <div class="intercept-art">${INTERCEPT_ART}</div>
      <h2>${on ? "Waiting for requests" : "Intercept is off"}</h2>
      <p>${on ? "Intercept is on — traffic matching the rules stops here and is held until you Forward or Drop it." : "With Intercept on, messages passing between your browser and your target servers stop here, where you can study and change them before forwarding them."}</p>
      <p class="muted small">Browser proxy <span class="mono">${esc(state.health.proxyAddr || "127.0.0.1:18080")}</span> · for HTTPS install the dkproxy CA certificate in Settings → Certificate authority.</p>
      <div class="intercept-actions">
        <button type="button" class="btn" id="ic-learn">Learn more</button>
        ${on ? "" : `<button type="button" class="btn" id="ic-turn-on">Turn intercept on</button>`}
        <button type="button" class="btn primary" id="ic-open-browser-empty">Open browser</button>
      </div></div>`;
    const btn = $("#ic-turn-on");
    if (btn) btn.addEventListener("click", async () => {
      try {
        const next = clone(state.settings || {}); next.interceptRequests = true;
        state.settings = await App.SaveSettings(next);
        renderInterceptView(); pollIntercepts(true);
      } catch (e) { toast(errorMsg(e), "error"); }
    });
    const learn = $("#ic-learn");
    if (learn) learn.addEventListener("click", () => switchTab("discover"));
    const openBrowserEmpty = $("#ic-open-browser-empty");
    if (openBrowserEmpty) openBrowserEmpty.addEventListener("click", openProxyBrowserNow);
    const openSettings = $("#ic-open-settings");
    if (openSettings) openSettings.addEventListener("click", () => { state.proxySub = "settings"; renderProxyView(); });
    return;
  }
  state.interceptEdit = clone(p.flow);
  if (!state.interceptEdit.hasResponse && state.interceptEdit.response) state.interceptEdit.hasResponse = false;
  wrap.innerHTML = `<div class="intercept-editors">
      <div class="detail-toolbar">
        <span class="muted">Held ${esc(p.direction)} · #${p.id}</span>
        <span class="detail-meta mono">${esc(p.flow.method)} ${esc(p.flow.url)}</span>
        <span class="spacer"></span>
        <span class="muted small">Editing applies on Forward</span>
      </div>
      <div class="msg-grid" id="ic-grid"></div>
    </div>`;
  const grid = $("#ic-grid");
  const flow = state.interceptEdit;
  const reqEditable = p.direction === "request";
  const reqEditor = new MessageEditor(grid, {
    kind: "request", title: "Request", editable: reqEditable, draft: draftFromFlowRequest(flow),
    onChange: (d) => {
      const f0 = state.interceptEdit;
      f0.method = d.method; f0.path = d.path; f0.httpVersion = d.httpVersion;
      if (d.host) f0.host = d.host;
      if (d.port) f0.port = Number(d.port);
      f0.request.headers = d.headers; f0.request.bodyText = d.bodyText; f0.request.bodyBase64 = ""; f0.request.bodyLen = new TextEncoder().encode(d.bodyText).length;
      // Editing the raw Host header retargets the forwarded request (host/port/URL), like Burp.
      const isch = f0.scheme === "https" ? "https" : "http";
      const idef = defaultPort(isch);
      const ip = Number(f0.port) || idef;
      const ih = requestHostHeaderValue(f0.host || "", ip, isch);
      f0.url = `${isch}://${ih}${f0.path || "/"}`;
      f0.edited = true;
    },
  });
  let respEditor = null;
  if (flow.hasResponse || p.direction === "response") {
    respEditor = new MessageEditor(grid, {
      kind: "response", title: "Response", editable: p.direction === "response", draft: draftFromFlowResponse(flow),
      onChange: (d) => {
        state.interceptEdit.httpVersion = d.httpVersion; state.interceptEdit.status = d.status; state.interceptEdit.statusText = d.statusText;
        state.interceptEdit.response.headers = d.headers; state.interceptEdit.response.bodyText = d.bodyText; state.interceptEdit.response.bodyBase64 = ""; state.interceptEdit.response.bodyLen = new TextEncoder().encode(d.bodyText).length;
        state.interceptEdit.hasResponse = true; state.interceptEdit.edited = true;
      },
    });
  }
  state.interceptEditors = { req: reqEditor, resp: respEditor };
}

async function pollIntercepts(force = false) {
  let list;
  try { list = await App.GetIntercepts(); } catch (_) { return; }
  const key = list.map((p) => `${p.id}:${p.direction}:${p.flow.id}`).join(",");
  const changed = key !== state.interceptKey;
  state.intercepts = list || [];
  if (state.health) state.health.pendingIntercepts = state.intercepts.length;
  const selectedExists = list.some((p) => p.id === state.selectedInterceptId);
  if (!selectedExists) {
    state.selectedInterceptId = list.length ? list[0].id : null;
    state.interceptEdit = null;
  }
  renderTopbar();
  if (state.tab === "proxy" && state.proxySub === "intercept") {
    renderInterceptQueue();
    if (changed || force || !selectedExists) {
      state.interceptKey = key;
      renderInterceptEditor();
    } else if (!list.length && !$("#intercept-editor-wrap .intercept-empty")) {
      renderInterceptEditor();
    }
  }
  renderDock();
}

async function interceptAction(action, all) {
  if (state.interceptBusy) return;
  if (!state.intercepts.length) { toast("No held messages"); return; }
  state.interceptBusy = true;
  try {
    const targets = all ? state.intercepts.slice() : state.intercepts.filter((p) => p.id === state.selectedInterceptId);
    if (!targets.length) { toast("Select a held message first"); return; }
    for (const p of targets) {
      let flow;
      if (action === "drop") flow = clone(p.flow);
      else if (p.id === state.selectedInterceptId && state.interceptEdit) {
        if (state.interceptEditors.req) { const d = state.interceptEditors.req.getDraft(); state.interceptEdit.method = d.method; state.interceptEdit.path = d.path; state.interceptEdit.httpVersion = d.httpVersion; state.interceptEdit.request.headers = d.headers; state.interceptEdit.request.bodyText = d.bodyText; }
        if (state.interceptEditors.resp) { const d = state.interceptEditors.resp.getDraft(); state.interceptEdit.httpVersion = d.httpVersion; state.interceptEdit.status = d.status; state.interceptEdit.statusText = d.statusText; state.interceptEdit.response.headers = d.headers; state.interceptEdit.response.bodyText = d.bodyText; state.interceptEdit.hasResponse = true; }
        flow = clone(state.interceptEdit);
      } else flow = clone(p.flow);
      await App.ResolveIntercept(p.id, action, flow);
    }
    state.selectedInterceptId = null; state.interceptEdit = null;
    await pollIntercepts(true);
    if (action === "drop") toast(all ? "Dropped all held messages" : "Dropped held message");
  } catch (e) { toast(errorMsg(e), "error"); }
  finally { state.interceptBusy = false; }
}

// ---------- Proxy > HTTP history ----------
function loadHistoryFilters() {
  if (state.historyFilterLoaded) return;
  state.historyFilterLoaded = true;
  try {
    const o = JSON.parse(localStorage.getItem("dkproxy.historyFilter.v1") || "null");
    if (o && typeof o === "object") {
      if (typeof o.historyMethod === "string") state.historyMethod = o.historyMethod;
      if (typeof o.historyMime === "string") state.historyMime = o.historyMime;
      if (typeof o.historyStatus === "string") state.historyStatus = o.historyStatus;
      if (typeof o.historyQuery === "string") state.historyQuery = o.historyQuery;
      for (const k of ["historyScopeOnly", "historyParamsOnly", "historyHasResponse", "historyAnnotated", "historySearchRegex", "historySearchCase", "historySearchNegate"]) if (typeof o[k] === "boolean") state[k] = o[k];
      if (typeof o.historyFilterEnabled === "boolean") state.historyFilterEnabled = o.historyFilterEnabled;
    }
  } catch (_) {}
}
function saveHistoryFilters() {
  try {
    localStorage.setItem("dkproxy.historyFilter.v1", JSON.stringify({ historyMethod: state.historyMethod || "", historyMime: state.historyMime || "", historyStatus: state.historyStatus || "", historyQuery: state.historyQuery || "", historyScopeOnly: !!state.historyScopeOnly, historyParamsOnly: !!state.historyParamsOnly, historyHasResponse: !!state.historyHasResponse, historyAnnotated: !!state.historyAnnotated, historySearchRegex: !!state.historySearchRegex, historySearchCase: !!state.historySearchCase, historySearchNegate: !!state.historySearchNegate, historyFilterEnabled: state.historyFilterEnabled !== false }));
  } catch (_) {}
}
// ---- R78 B1: live streaming (SSE) responses ----
// Polls App.ListStreams() and renders a compact panel above the HTTP history table. The finished
// flow is also stored in history with its full body, so nothing is only visible here.
async function pollStreams() {
  try {
    const list = await App.ListStreams();
    state.streams = Array.isArray(list) ? list : [];
  } catch (_) {
    state.streams = state.streams || [];
  }
  renderStreamPanel();
}

function renderStreamPanel() {
  const host = $("#stream-panel");
  if (!host) return;
  const list = state.streams || [];
  if (!list.length) { host.hidden = true; host.innerHTML = ""; return; }
  host.hidden = false;
  const live = list.filter((s) => !s.done).length;
  host.innerHTML =
    `<div class="stream-head"><strong>Streaming responses</strong> <span class="muted small" id="stream-summary">${list.length} total, ${live} live</span></div>` +
    list.map((s) => `<div class="stream-row${s.done ? " done" : " live"}" id="stream-row-${s.id}" data-stream="${s.id}">` +
      `<span class="stream-badge">${s.done ? (s.err ? "stopped" : "done") : "live"}</span>` +
      `<span class="stream-url">${esc((s.method || "") + " " + (s.url || ""))}</span>` +
      `<span class="muted small">${esc(String(s.status || ""))} · ${esc(String(s.bytes || 0))} B · ${(s.chunks || []).length} chunk(s)</span>` +
      (s.done ? "" : `<button type="button" class="btn sm" data-stream-cancel="${s.id}">Stop</button>`) +
      `</div>`).join("");
  $$("[data-stream-cancel]", host).forEach((b) => b.addEventListener("click", async (e) => {
    e.stopPropagation();
    try { await App.CancelStream(Number(b.dataset.streamCancel)); } catch (_) {}
    pollStreams();
  }));
  $$(".stream-row", host).forEach((row) => row.addEventListener("click", async () => {
    const nxt = row.nextElementSibling;
    if (nxt && nxt.classList.contains("stream-body")) { nxt.remove(); return; }
    let st;
    try { st = await App.GetStream(Number(row.dataset.stream), 0); } catch (_) { return; }
    const body = (st.chunks || []).map((c) => c.data).join("");
    row.insertAdjacentHTML("afterend", `<pre class="stream-body" id="stream-body">${esc(body)}</pre>`);
  }));
}

function renderHistoryView() {
  const root = $("#proxy-content");
  if (!root) return;
  loadHistoryFilters();
  root.innerHTML = `
    <div class="filterbar">
      <span class="filter-summary" id="history-filter-summary">Loading…</span>
      <label class="inline">Method <select id="history-method"><option value="">All methods</option><option>GET</option><option>POST</option><option>PUT</option><option>PATCH</option><option>DELETE</option><option>HEAD</option><option>OPTIONS</option></select></label>
      <label class="inline"><input type="checkbox" id="history-scope-only"> In scope only</label>
      <input type="text" id="history-search" placeholder="Search URL, headers, body, notes…" style="width:200px">
      <span class="fb-group" title="Search mode — how the search text is matched">
        <label class="inline" title="Treat the search text as a regular expression"><input type="checkbox" id="history-search-regex"> Regex</label>
        <label class="inline" title="Match case"><input type="checkbox" id="history-search-case"> Aa</label>
        <label class="inline" title="Show items that do NOT match the search text"><input type="checkbox" id="history-search-negate"> Not</label>
      </span>
      <select id="history-mime" title="Filter by MIME type"><option value="">All MIME types</option><option value="html">HTML</option><option value="script">Script</option><option value="xml">XML</option><option value="json">JSON</option><option value="text">Other text</option><option value="image">Images</option><option value="other">Other binary</option></select>
      <select id="history-status" title="Filter by status code class"><option value="">All status codes</option><option value="2">2xx</option><option value="3">3xx</option><option value="4">4xx</option><option value="5">5xx</option></select>
      <label class="inline" title="Only requests with parameters (query, form, JSON, cookies)"><input type="checkbox" id="history-params-only"> Only parameterized</label>
      <label class="inline" title="Hide items without a response"><input type="checkbox" id="history-has-response"> Only with responses</label>
      <label class="inline" title="Only items with a note or highlight colour"><input type="checkbox" id="history-annotated"> Annotated</label>
      <span class="fb-sep" aria-hidden="true"></span>
      <span class="fb-group fb-group-toggle" title="Master switch for every filter in this bar">
        <label class="inline" title="Turn filtering on/off without losing the filter criteria"><input type="checkbox" id="history-filter-enabled" checked> Filter on</label>
      </span>
      <button type="button" class="btn sm" id="history-columns" title="Choose the columns shown in the HTTP history table">Columns…</button>
      <button type="button" class="btn sm" id="history-refresh">Refresh</button>
      <button type="button" class="btn sm" id="history-clear">Clear all</button>
    </div>
    <div class="stream-panel" id="stream-panel" hidden></div>
    <div class="history-layout" id="history-layout">
      <div class="history-top">
        <div class="table-wrap" id="history-table-wrap"></div>
      </div>
      <div class="history-bottom">
        <div class="history-detail" id="history-detail"></div>
      </div>
    </div>`;
  ensureVerticalSplitter($("#history-layout"), "history");
  $("#history-method").value = state.historyMethod || "";
  $("#history-scope-only").checked = !!state.historyScopeOnly;
  $("#history-search").value = state.historyQuery || "";
  let t = null;
  $("#history-search").addEventListener("input", (e) => {
    clearTimeout(t);
    t = setTimeout(() => { state.historyQuery = e.target.value; saveHistoryFilters(); refreshHistory(true); }, 250);
  });
  $("#history-search").addEventListener("keydown", (e) => { if (e.key === "Enter") { state.historyQuery = e.target.value; saveHistoryFilters(); refreshHistory(true); } });
  $("#history-search-regex").checked = !!state.historySearchRegex;
  $("#history-search-case").checked = !!state.historySearchCase;
  $("#history-search-negate").checked = !!state.historySearchNegate;
  $("#history-mime").value = state.historyMime || "";
  $("#history-status").value = state.historyStatus || "";
  $("#history-params-only").checked = !!state.historyParamsOnly;
  $("#history-has-response").checked = !!state.historyHasResponse;
  $("#history-annotated").checked = !!state.historyAnnotated;
  $("#history-filter-enabled").checked = state.historyFilterEnabled !== false;
  const histRe = () => { state.historySearchRegex = $("#history-search-regex").checked; state.historySearchCase = $("#history-search-case").checked; state.historySearchNegate = $("#history-search-negate").checked; saveHistoryFilters(); refreshHistory(true); };
  $("#history-search-regex").addEventListener("change", histRe);
  $("#history-search-case").addEventListener("change", histRe);
  $("#history-search-negate").addEventListener("change", histRe);
  $("#history-mime").addEventListener("change", (e) => { state.historyMime = e.target.value; saveHistoryFilters(); renderHistoryTable(); });
  $("#history-status").addEventListener("change", (e) => { state.historyStatus = e.target.value; saveHistoryFilters(); renderHistoryTable(); });
  $("#history-params-only").addEventListener("change", (e) => { state.historyParamsOnly = e.target.checked; saveHistoryFilters(); renderHistoryTable(); });
  $("#history-has-response").addEventListener("change", (e) => { state.historyHasResponse = e.target.checked; saveHistoryFilters(); renderHistoryTable(); });
  $("#history-annotated").addEventListener("change", (e) => { state.historyAnnotated = e.target.checked; saveHistoryFilters(); renderHistoryTable(); });
  $("#history-filter-enabled").addEventListener("change", (e) => { state.historyFilterEnabled = e.target.checked; saveHistoryFilters(); renderHistoryTable(); });
  $("#history-method").addEventListener("change", (e) => { state.historyMethod = e.target.value; saveHistoryFilters(); refreshHistory(true); });
  $("#history-scope-only").addEventListener("change", (e) => { state.historyScopeOnly = e.target.checked; refreshHistory(true); });
  $("#history-columns").addEventListener("click", () => openHistoryColumnsModal());
  $("#history-refresh").addEventListener("click", () => refreshHistory(true));
  $("#history-clear").addEventListener("click", async () => {
    if (!(await appConfirm({ title: "Clear HTTP history", message: "Clear all captured flows in this project? This cannot be undone.", okLabel: "Clear" }))) return;
    try { await App.ClearFlows(); state.selectedFlowId = null; state.selectedFlow = null; await refreshHistory(true); toast("Flows cleared"); } catch (e) { toast(errorMsg(e), "error"); }
  });
  $("#history-table-wrap").addEventListener("contextmenu", (e) => {
    const tr = e.target.closest("tr[data-id]");
    if (!tr) return;
    e.preventDefault();
    const f = state.flows.find((x) => String(x.id) === tr.dataset.id);
    if (!f) return;
    showHistoryContextMenu(e.clientX, e.clientY, f);
  });
  refreshHistory(true);
}

function historyMimeOf(f) {
  const raw = String(f.mime || "").toLowerCase();
  const m = raw.split(";")[0].trim();
  if (m === "application/json" || m.endsWith("+json")) return "json";
  if (m === "application/xml" || m === "text/xml" || m.endsWith("+xml")) return "xml";
  if (m === "text/html" || m === "application/xhtml+xml") return "html";
  if (m.startsWith("text/")) return /javascript|ecmascript/.test(m) ? "script" : "text";
  if (m.startsWith("image/")) return "image";
  if (/javascript|ecmascript/.test(m)) return "script";
  if (!m) return "other";
  return "other";
}
function flowAnnotated(f) { return !!((f.note && String(f.note).trim()) || (f.highlight && String(f.highlight).trim())); }
function flowHasParams(f) {
  const req = f.request || {};
  const headers = req.headers || [];
  if (String(f.path || "").includes("?")) return true;
  const body = String(req.bodyText || "").trim();
  if (body) return true;
  return headers.some((h) => /^cookie$/i.test(String(h.name || "").trim()) && String(h.value || "").trim());
}
function historyFlowHaystack(f) {
  const req = f.request || {}, resp = f.response || {};
  const lines = [f.url || "", f.host || "", String(f.method || ""), f.path || "", f.note || "", String(f.mime || ""), String(f.status || "")];
  for (const h of (req.headers || [])) lines.push(String(h.name || "") + ": " + String(h.value || ""));
  lines.push(String(req.bodyText || ""));
  for (const h of (resp.headers || [])) lines.push(String(h.name || "") + ": " + String(h.value || ""));
  lines.push(String(resp.bodyText || ""));
  return lines.join("\n");
}
function historySearchMatch(f) {
  const q = String(state.historyQuery || "").trim();
  if (!q) return true;
  let re;
  if (state.historySearchRegex) {
    try { re = new RegExp(q, state.historySearchCase ? "" : "i"); } catch (_) { re = null; }
  }
  let hit;
  if (re) hit = re.test(historyFlowHaystack(f));
  else {
    const hay = state.historySearchCase ? historyFlowHaystack(f) : historyFlowHaystack(f).toLowerCase();
    const needle = state.historySearchCase ? q : q.toLowerCase();
    hit = hay.includes(needle);
  }
  return state.historySearchNegate ? !hit : hit;
}
function filteredFlows() {
  let list = state.flows;
  if (state.historyFilterEnabled === false) return list;
  if (state.historyMethod) list = list.filter((f) => String(f.method).toUpperCase() === state.historyMethod);
  if (state.historyScopeOnly) list = list.filter((f) => f.inScope);
  if (state.historyMime) list = list.filter((f) => historyMimeOf(f) === state.historyMime);
  if (state.historyStatus) list = list.filter((f) => String(Math.floor((Number(f.status) || 0) / 100)) === String(state.historyStatus));
  if (state.historyParamsOnly) list = list.filter(flowHasParams);
  if (state.historyHasResponse) list = list.filter((f) => !!f.hasResponse);
  if (state.historyAnnotated) list = list.filter(flowAnnotated);
  if (String(state.historyQuery || "").trim()) list = list.filter(historySearchMatch);
  return list;
}

function resetHistoryFilters() {
  state.historyMethod = ""; state.historyMime = ""; state.historyStatus = ""; state.historyQuery = "";
  state.historyScopeOnly = false; state.historyParamsOnly = false; state.historyHasResponse = false; state.historyAnnotated = false;
  state.historySearchRegex = false; state.historySearchCase = false; state.historySearchNegate = false; state.historyFilterEnabled = true;
  saveHistoryFilters();
  renderHistoryView();
  refreshHistory(true);
}
// R78 D1: HTTP history column model. Order follows Burp's header row. Columns the product has no
// data for (Title, IP, Listener port — the Flow carries none of them) are omitted rather than
// rendered blank; TLS, Extension, Cookies and Annotations are all derived from what a Flow has.
// R79 H1: Burp's HTTP history column order — # Host Method URL Params Edited Status code Length
// MIME type Extension TLS Title Notes IP Cookies Time. dkproxy has no IP on a Flow yet (that needs
// a Go-side field, H1b), and "Annotations" is dkproxy's own highlight column: kept last and hidden.
const HISTORY_COLUMNS = [
  ["id", "#"], ["host", "Host"], ["method", "Method"], ["url", "URL"], ["params", "Params"],
  ["edited", "Edited"], ["status", "Status code"], ["length", "Length"], ["mime", "MIME type"],
  ["ext", "Extension"], ["tls", "TLS"], ["title", "Title"], ["notes", "Notes"], ["ip", "IP"], ["cookies", "Cookies"],
  ["time", "Time"], ["highlight", "Annotations"],
];
// Burp shows its columns by default; only dkproxy's own Annotations column starts hidden.
const HISTORY_DEFAULT_HIDDEN = ["highlight"];

function historyHiddenColumns() {
  const s = state.settings;
  return s && Array.isArray(s.historyHiddenColumns) ? s.historyHiddenColumns : [];
}

function historyFlowExt(pathname) {
  const seg = String(pathname || "").split("?")[0].split("/").filter(Boolean).pop() || "";
  const m = /\.[A-Za-z0-9]{1,8}$/.exec(seg);
  return m ? m[0].slice(1).toLowerCase() : "";
}

function historyFlowHasCookie(f) {
  const hs = (f && f.request && f.request.headers) || [];
  return hs.some((h) => /^cookie$/i.test(String((h && h.name) || "").trim()));
}

function historyColumnCell(f, key) {
  const len = f.hasResponse && f.response ? f.response.bodyLen : 0;
  const params = String(f.path || "").includes("?") ? "✓" : "";
  const hostPort = f.port && !((f.scheme === "http" && f.port === 80) || (f.scheme === "https" && f.port === 443)) ? `${f.host}:${f.port}` : f.host;
  const urlCell = `${f.scheme || "http"}://${hostPort || ""}${f.path || "/"}`;
  switch (key) {
    case "id": return `<td class="num">${f.id}</td>`;
    case "host": return `<td title="${esc(hostPort || "")}">${esc(hostPort || "")}</td>`;
    case "method": return `<td>${esc(String(f.method || "").toUpperCase())}</td>`;
    case "url": return `<td class="url" title="${esc(urlCell)}">${esc(f.path || "/")}</td>`;
    case "params": return `<td>${params}</td>`;
    case "edited": return `<td>${f.edited ? "✓" : ""}</td>`;
    case "status": return `<td class="num ${f.status ? `st-${String(f.status)[0]}` : ""}">${f.status || ""}</td>`;
    case "length": return `<td class="num">${len || ""}</td>`;
    // R79 H1b: the IP the response came from (Go Flow.IP).
    case "ip": return `<td class="mono">${esc(f.ip || "")}</td>`;
    case "mime": return `<td>${esc(f.mime || "")}</td>`;
    case "ext": return `<td>${esc(historyFlowExt(f.path))}</td>`;
    case "tls": return `<td title="${esc(f.scheme || "")}">${String(f.scheme || "").toLowerCase() === "https" ? "✓" : ""}</td>`;
    case "title": return `<td class="hist-title" title="${esc(flowTitleOf(f))}">${esc(flowTitleOf(f))}</td>`;
    case "cookies": return `<td>${historyFlowHasCookie(f) ? "✓" : ""}</td>`;
    case "notes": return `<td>${esc(f.note || "")}</td>`;
    case "highlight": return `<td>${f.highlight ? `<span class="hl-dot hl-${esc(f.highlight)}"></span>${esc(f.highlight)}` : ""}</td>`;
    case "time": return `<td>${esc(fmtTime(f.startedAt))}</td>`;
    default: return "<td></td>";
  }
}

function historyVisibleColumns() {
  const hidden = historyHiddenColumns();
  return HISTORY_COLUMNS.filter(([key]) => !hidden.includes(key));
}

function historyTableHead() {
  return `<thead><tr>${historyVisibleColumns().map(([, label]) => `<th>${esc(label)}</th>`).join("")}</tr></thead>`;
}

function renderHistoryTable() {
  const wrap = $("#history-table-wrap");
  if (!wrap) return;
  const list = filteredFlows();
  const parts = [];
  if (state.historyFilterEnabled === false) parts.push("filter off");
  else {
    parts.push(state.historyScopeOnly ? "in-scope items only" : "showing all scopes");
    if (state.historyMethod) parts.push("method " + state.historyMethod); else parts.push("all methods");
    if (state.historyMime) parts.push("MIME " + state.historyMime);
    if (state.historyStatus) parts.push("status " + state.historyStatus + "xx");
    if (state.historyParamsOnly) parts.push("only parameterized");
    if (state.historyHasResponse) parts.push("only with responses");
    if (state.historyAnnotated) parts.push("annotated only");
  }
  if (state.historyQuery) parts.push((state.historySearchNegate ? "NOT " : "") + "search " + (state.historySearchRegex ? "regex " : "") + "\u201c" + state.historyQuery + "\u201d");
  const summary = "Filter settings: " + parts.join("; ");
  const sumEl = $("#history-filter-summary"); if (sumEl) sumEl.textContent = summary;
  if (!list.length) {
    // Burp keeps the header row on an empty table; dkproxy used to drop it entirely.
    const head = `<table class="data-table" id="history-table">${historyTableHead()}<tbody></tbody></table>`;
    if (state.flows.length) {
      wrap.innerHTML = `${head}<div class="empty"><strong>No items match the current filter</strong>Adjust the filter settings above (or turn filtering off) to see the ${state.flows.length} captured item(s). <button type="button" class="btn sm" id="history-reset-filters" style="margin-left:6px">Clear filters</button></div>`;
      const rb = wrap.querySelector("#history-reset-filters");
      if (rb) rb.addEventListener("click", resetHistoryFilters);
    } else {
      wrap.innerHTML = `${head}<div class="empty"><strong>No HTTP history yet</strong>Configure your external browser to proxy through dkproxy, then browse your target. Captured requests and responses will appear here automatically.</div>`;
    }
    return;
  }
  const cols = historyVisibleColumns();
  // R79: a flow's highlight colour now tints the whole row (it used to draw only a dot in the
  // Highlight column, which is hidden by default — so the highlight did nothing visible).
  const hlRow = (h) => (h ? " hl-row-" + esc(String(h)) : "");
  const rows = list.map((f) => `<tr data-id="${f.id}" class="${f.id === state.selectedFlowId ? "selected" : ""}${hlRow(f.highlight)}">${cols.map(([key]) => historyColumnCell(f, key)).join("")}</tr>`).join("");
  wrap.innerHTML = `<table class="data-table" id="history-table">${historyTableHead()}<tbody>${rows}</tbody></table>`;
  wrap.querySelectorAll("tr[data-id]").forEach((tr) => {
    tr.addEventListener("click", () => selectHistoryFlow(Number(tr.dataset.id)));
  });
}

async function refreshHistory(forceDetail = false) {
  if (!state.settings) { try { await refreshSettings(); } catch (_) {} }
  try {
    const res = await App.GetFlowsBySource("proxy", 1000, 0, "");
    state.flows = (res && res.flows) || [];
    state.totalFlows = (res && res.total) || 0;
    if (state.selectedFlowId && !state.flows.some((f) => f.id === state.selectedFlowId)) {
      state.selectedFlowId = null; state.selectedFlow = null;
    }
    if (state.tab === "proxy" && state.proxySub === "history") {
      renderHistoryTable();
      if (state.selectedFlowId) {
        if (forceDetail || !state.selectedFlow) await selectHistoryFlow(state.selectedFlowId, true);
        else updateHistorySelectionUI();
      } else if (state.flows.length) {
        const visible = filteredFlows();
        if (visible.length) await selectHistoryFlow(visible[0].id);
        else renderHistoryDetailPlaceholder();
      } else {
        renderHistoryDetailPlaceholder();
      }
    }
  } catch (e) { /* poll errors are non-fatal */ }
}

function updateHistorySelectionUI() {
  $$("#history-table-wrap tr[data-id]").forEach((tr) => tr.classList.toggle("selected", Number(tr.dataset.id) === state.selectedFlowId));
}

function renderHistoryDetailPlaceholder() {
  const el = $("#history-detail");
  if (!el) return;
  el.innerHTML = `<div class="empty"><strong>Select a flow</strong>Choose a request from the history table above to inspect the request, response and Inspector details.</div>`;
}

async function selectHistoryFlow(id, silent = false) {
  state.selectedFlowId = id;
  updateHistorySelectionUI();
  try {
    const flow = await App.GetFlow(id);
    state.selectedFlow = flow;
    renderHistoryDetail(flow);
  } catch (e) {
    if (!silent) toast(errorMsg(e), "error");
  }
}

function renderHistoryDetail(flow) {
  const el = $("#history-detail");
  if (!el || !flow) return;
  const statusClass = flow.status ? `st-${String(flow.status)[0]}` : "";
  el.innerHTML = `
    <div class="detail-toolbar">
      <span class="detail-meta"><b>#${flow.id}</b> · <span class="mono">${esc(String(flow.method || "").toUpperCase())}</span> <span class="mono">${esc(flow.url || "")}</span> · <span class="${statusClass}"><b>${flow.status || "—"}</b></span> · ${esc(String(flow.durationMs || 0))} ms · ${esc(flow.source || "")}</span>
      <span class="spacer"></span>
      <span class="muted small detail-ctx-hint" title="Right-click a flow row for Send to (Repeater / Intruder / Comparer / Organizer), Copy, PoC, Highlight and Delete">Right-click a flow row for Send to / Copy / Comparer / PoC / Delete</span>
    </div>
    <div class="detail-toolbar" style="gap:6px">
      <label class="inline muted" title="A note shown in the history table for this flow">Notes <input type="text" id="hd-note" value="${esc(flow.note || "")}" placeholder="Add a note…" style="width:260px" title="Note shown in the history table for this flow"></label>
      <label class="inline muted" title="Colour marker shown in the history table">Highlight <select id="hd-highlight" title="Colour marker shown in the history table"><option value="">None</option><option value="red">Red</option><option value="orange">Orange</option><option value="yellow">Yellow</option><option value="green">Green</option><option value="blue">Blue</option></select></label>
      <button type="button" class="btn sm" id="hd-save-meta" title="Save the note and highlight for this flow">Save</button>
      ${flow.error ? `<span class="badge err" title="${esc(flow.error)}">error</span>` : ""}
    </div>
    <div class="detail-body" style="flex:1;min-height:0;display:flex;overflow:hidden">
      <div class="msg-grid" id="hd-grid"></div>
      ${buildInspector(flow)}
    </div>`;
  const sel = $("#hd-highlight"); if (sel) sel.value = flow.highlight || "";
  const grid = $("#hd-grid");
  state.historyEditors = {
    req: new MessageEditor(grid, { kind: "request", title: "Request", editable: false, draft: draftFromFlowRequest(flow) }),
    resp: new MessageEditor(grid, { kind: "response", title: "Response", editable: false, draft: draftFromFlowResponse(flow) }),
  };
  $("#hd-save-meta").addEventListener("click", async () => {
    try {
      await App.UpdateFlowNote(flow.id, $("#hd-note").value, $("#hd-highlight").value);
      flow.note = $("#hd-note").value; flow.highlight = $("#hd-highlight").value;
      await refreshHistory(false);
      toast("Saved", "ok");
    } catch (e) { toast(errorMsg(e), "error"); }
  });
}

function copyAsCurl(flow) {
  const parts = ["curl", "-X", flow.method || "GET"];
  const headers = (flow.request && flow.request.headers) || [];
  const scheme = flow.scheme === "https" ? "https" : "http";
  const defaultHost = requestHostHeaderValue(flow.host || "", flow.port || defaultPort(scheme), scheme);
  for (const h of headers) {
    if (/^content-length$/i.test(String(h.name || "").trim())) continue;
    if (/^host$/i.test(String(h.name || "").trim()) && String(h.value || "").trim() === defaultHost) continue;
    parts.push("-H", `'${String(h.name)}: ${String(h.value).replace(/'/g, "'\\''")}'`);
  }
  const body = (flow.request && flow.request.bodyText) || "";
  if (body) parts.push("--data-raw", `'${body.replace(/'/g, "'\\''")}'`);
  parts.push(`'${flow.url}'`);
  const cmd = parts.join(" ");
  navigator.clipboard?.writeText(cmd).then(() => toast("Copied curl command", "ok")).catch(() => toast("Could not copy to clipboard", "error"));
}
function showFlowRowMenu(x, y, flow, opts = {}) {
  const menu = $("#ctx-menu");
  const hl = String(flow.highlight || "");
  const hlBtn = (color, label) => `<button type="button" data-act="hl-${color}" class="ctx-hl ${hl === color ? "on" : ""}" title="Highlight ${label}">${label}</button>`;
  menu.innerHTML = `<button type="button" data-act="repeater">Send to Repeater</button>
    <button type="button" data-act="intruder">Send to Intruder</button>
    <button type="button" data-act="comparer" title="Add the whole response (status line + headers + body) as a Comparer shelf item — or the whole request when the flow has no response">Send to Comparer</button>
    <button type="button" data-act="comparer-req" title="Add the whole request (request line + headers + body) as a Comparer shelf item">Req → Comparer</button>
    <button type="button" data-act="organizer">Send to Organizer</button>
    <button type="button" data-act="sequencer">Send to Sequencer</button>
    <button type="button" data-act="decoder">Send to Decoder</button>
    <button type="button" data-act="copy-url">Copy URL</button>
    <button type="button" data-act="copy-curl">Copy as curl</button>
    <button type="button" data-act="copy-links">Copy links in response</button>
    <button type="button" data-act="csrf-poc">CSRF PoC…</button>
    <button type="button" data-act="clickjack-poc">Clickjacking PoC…</button>
    <button type="button" data-act="add-scope">Add to scope</button>
    <div class="ctx-sep"></div>
    <div class="ctx-heading">Highlight</div>
    <div class="ctx-hl-row">${hlBtn("red", "Red")}${hlBtn("orange", "Orange")}${hlBtn("yellow", "Yellow")}${hlBtn("green", "Green")}${hlBtn("", "None")}</div>
    <div class="ctx-sep"></div>
    <button type="button" data-act="note">Add / edit note…</button>
    <button type="button" data-act="delete">Delete flow</button>`;
  menu.hidden = false;
  menu.style.left = Math.min(x, window.innerWidth - 260) + "px";
  menu.style.top = Math.min(y, window.innerHeight - 430) + "px";
  menu.querySelectorAll("button").forEach((b) => b.addEventListener("click", async () => {
    menu.hidden = true;
    const act = b.dataset.act;
    if (act === "repeater") sendFlowToRepeater(flow);
    else if (act === "intruder") sendFlowToIntruder(flow);
    else if (act === "comparer") sendFlowToComparer(flow);
    else if (act === "comparer-req") sendRequestToComparer(flow);
    else if (act === "organizer") sendFlowToOrganizer(flow);
    else if (act === "sequencer") sendFlowToSequencer(flow);
    else if (act === "decoder") { try { await sendRequestTextToDecoder(rawRequestTextOfFlow(flow)); } catch (e) { toast(errorMsg(e), "error"); } }
    else if (act === "copy-url") navigator.clipboard?.writeText(flow.url).then(() => toast("Copied URL", "ok")).catch(() => {});
    else if (act === "copy-curl") copyAsCurl(flow);
    else if (act === "copy-links") {
      const links = responseLinks(flow.response || null);
      if (!links.length) toast("No links found in the response", "ok");
      else copyTextToClipboard(links.join("\n"), "Copied " + links.length + " link(s)");
    }
    else if (act === "csrf-poc") openPocModal("csrf", flow);
    else if (act === "clickjack-poc") openPocModal("clickjack", flow);
    else if (act === "add-scope") addRequestToScope({ scheme: flow.scheme, host: flow.host, port: flow.port });
    else if (act && act.indexOf("hl-") === 0) {
      const color = act === "hl-" ? "" : act.slice(3);
      try {
        await App.UpdateFlowNote(flow.id, flow.note || "", color);
        flow.highlight = color;
        const orgItem = (state.organizer.items || []).find((it) => it && it.flow && it.flow.id === flow.id);
        if (orgItem) orgItem.highlight = color;
        if (state.tab === "logger") await refreshLogger(false);
        else if (state.tab === "organizer") { renderOrganizerTable(); if (state.organizer.selectedItem && state.organizer.selectedItem.flow && state.organizer.selectedItem.flow.id === flow.id) renderOrganizerDetail(state.organizer.selectedItem); }
        else if (state.tab === "target") { try { renderTargetContents(); } catch (_) {} }
        else if (state.tab === "proxy") await refreshHistory(false);
        toast(color ? "Highlight: " + color : "Highlight cleared", "ok");
      } catch (e) { toast(errorMsg(e), "error"); }
    }
    else if (act === "note") { selectHistoryFlow(flow.id).then(() => { const n = $("#hd-note"); if (n) n.focus(); }); }
    else if (act === "delete") {
      if (await appConfirm({ title: "Delete flow", message: `Delete flow #${flow.id}?`, okLabel: "Delete" })) {
        try {
          await App.DeleteFlow(flow.id);
          if (state.selectedFlowId === flow.id) { state.selectedFlowId = null; state.selectedFlow = null; }
          if (state.tab === "logger") await refreshLogger(false);
          else if (state.tab === "organizer") await refreshOrganizer(false);
          else if (state.tab === "target") { try { renderTargetContents(); } catch (_) {} }
          else await refreshHistory(true);
        } catch (e) { toast(errorMsg(e), "error"); }
      }
    }
  }));
}
function showHistoryContextMenu(x, y, flow) { showFlowRowMenu(x, y, flow, { history: true }); }

// R70 — shared row context menus for Logger, Organizer, Target contents and Intruder results
// (Burp: context menu on rows in those tools). The same flow actions as HTTP history are
// available, including Send to Decoder, Copy links in response, Highlight colours and Delete.
function bindFlowRowContextMenus() {
  const view = $("#view");
  if (!view || view.dataset.rowCtxBound) return;
  view.dataset.rowCtxBound = "1";
  view.addEventListener("contextmenu", async (e) => {
    const tr = e.target.closest && e.target.closest("tr[data-id], tr[data-idx]");
    if (!tr) return;
    let flow = null;
    if (tr.closest("#lg-table-wrap")) {
      flow = (state.logger.flows || []).find((x) => String(x.id) === tr.dataset.id) || null;
    } else if (tr.closest("#tg-table-wrap")) {
      flow = (state.target.flows || []).find((x) => String(x.id) === tr.dataset.id) || null;
    } else if (tr.closest("#org-table-wrap")) {
      const it = (state.organizer.items || []).find((x) => String(x.id) === tr.dataset.id);
      if (it && it.flow) {
        flow = it.flow;
        if (it.highlight !== undefined && !flow.highlight) flow.highlight = it.highlight || "";
        if (it.note !== undefined && !flow.note) flow.note = it.note || "";
      }
    } else if (tr.closest("#it-results-wrap")) {
      const pop = intruderPopupState();
      const results = (pop.result && pop.result.results) || [];
      const r = results.find((x) => String(x.index) === tr.dataset.idx);
      if (r && r.flowId) {
        const cached = pop.flowCache && pop.flowCache[r.flowId];
        if (cached && cached.flow) flow = cached.flow;
        else { try { flow = await App.GetFlow(r.flowId); } catch (_) { flow = null; } }
      }
    }
    if (!flow) return;
    e.preventDefault();
    showFlowRowMenu(e.clientX, e.clientY, flow, { row: true });
  });
}
async function ensureRepeaterLoaded() {
  if (state.repeater.loaded) return;
  let tries = 0;
  while (state.repeater.loading && tries < 60) { await new Promise((r) => setTimeout(r, 100)); tries++; }
  if (!state.repeater.loaded) await loadRepeaterTabs();
}

async function sendFlowToRepeater(flow) {
  if ($("#it-result-popup")) closeIntruderResultsPopup(false);
  await ensureRepeaterLoaded();
  const req = {
    scheme: flow.scheme || "http", host: flow.host || "", port: flow.port || defaultPort(flow.scheme || "http"),
    method: flow.method || "GET", path: flow.path || "/",
    headers: clone(((flow.request && flow.request.headers) || []).filter((h) => !/^(host|content-length)$/i.test(h.name))),
    bodyText: (flow.request && flow.request.bodyText) || "",
    bodyBase64: (flow.request && flow.request.bodyBase64) || "",
    followRedirects: false, useCookieJar: false,
    protocol: flowProtocol(flow), sni: "",
  };
  const tab = newRepeaterTab({ title: `${req.method} ${req.path}`.slice(0, 48), request: req });
  state.repeater.tabs.unshift(tab);
  state.repeater.activeId = tab.id;
  state.tab = "repeater";
  renderTopbar();
  renderRepeaterView();
  toast("Sent to Repeater (unsaved tab)", "ok");
}

async function sendFlowToOrganizer(flow, collection) {
  try {
    const col = collection || (state.organizer.collection && state.organizer.collection !== "__all__" ? state.organizer.collection : "Inbox");
    const item = {
      id: 0, flowId: flow.id || 0, collection: col, status: "New", note: flow.note || "", highlight: flow.highlight || "",
      createdAt: 0, updatedAt: 0, flow: clone(flow),
    };
    const saved = await App.SaveOrganizerItem(item);
    toast(`Saved to Organizer · ${saved.collection} (#${saved.id})`, "ok");
    if (state.tab === "organizer") await refreshOrganizer(true);
    else { state.organizer.loadedFor = null; }
    return saved;
  } catch (e) { toast(errorMsg(e), "error"); return null; }
}

// Send to Intruder: open a new Intruder attack tab holding this flow's request (Open Suite's
// Intruder sink: a new tab with the request, no positions yet — mark with ~…~).
async function sendFlowToIntruder(flow) {
  if ($("#it-result-popup")) closeIntruderResultsPopup(false);
  const it = state.intruder;
  if (it.busy) { toast("Wait for the running attack to finish before sending to Intruder", "error"); return; }
  ensureIntruderTabs();
  captureIntruderActiveTab();
  const id = it.nextTabId || 1;
  it.nextTabId = id + 1;
  const cfg = defaultIntruderTabConfig();
  cfg.request = {
    scheme: flow.scheme || "http", host: flow.host || "", port: flow.port || defaultPort(flow.scheme || "http"),
    method: flow.method || "GET", path: flow.path || "/",
    headers: clone(((flow.request && flow.request.headers) || []).filter((h) => !/^(host|content-length)$/i.test(h.name))),
    bodyText: (flow.request && flow.request.bodyText) || "",
    protocol: flowProtocol(flow),
  };
  const tab = { id, name: "Attack " + id, config: cfg, result: null, status: "", displayedRunId: 0, resultPersisted: false };
  it.tabs.push(tab);
  it.activeTabId = id;
  applyIntruderTab(tab);
  state.tab = "intruder";
  renderTopbar();
  renderIntruderView();
  toast("Sent to Intruder (new attack tab “" + tab.name + "” — mark positions with ~…~)", "ok");
}

// What "Send to Comparer" puts on the shelf: the response body when there is one, else the
// request body, else the response/request headers as text (Open Suite's Comparer accepts one
// item per send).
// R79: the Comparer takes the WHOLE message — start line + headers + body — never just the body.
// `which` picks the side explicitly ("request" | "response"); with no side, a flow that has a
// response sends its whole response, otherwise its whole request.
function flowComparerPayload(flow, which) {
  const wantRequest = which === "request" || (!which && !flow.hasResponse);
  if (!wantRequest && flow.hasResponse) {
    const text = rawTextOf(draftFromFlowResponse(flow), false);
    if (text.trim()) return { text, kind: "whole response", source: "response" };
  }
  const text = rawTextOf(draftFromFlowRequest(flow), false);
  if (text.trim()) return { text, kind: "whole request", source: "request" };
  return { text: "", kind: "", source: "" };
}

async function sendFlowToSequencer(flow) {
  const sq = state.sequencer;
  const cap = sq.capture || (sq.capture = { url: "", method: "GET", regex: "", count: 40, delayMs: 0, headers: "", body: "", status: "", error: "" });
  const scheme = flow.scheme === "https" ? "https" : "http";
  const port = flow.port || defaultPort(scheme);
  const portSuffix = ((scheme === "http" && port === 80) || (scheme === "https" && port === 443)) ? "" : ":" + port;
  cap.url = scheme + "://" + (flow.host || "") + portSuffix + (flow.path || "/");
  cap.method = String(flow.method || "GET").toUpperCase();
  const hs = requestHeadersWithHost((flow.request && flow.request.headers) || [], flow.host || "", flow.port || port, scheme);
  cap.headers = hs.map((h) => `${h.name}: ${h.value}`).join("\n");
  cap.body = (flow.request && flow.request.bodyText) || "";
  cap.status = ""; cap.error = "";
  sq.sub = "live";
  if (flow.id) {
    sq.pickFlowId = flow.id;
    if (Array.isArray(sq.pickFlows) && !sq.pickFlows.some((x) => x && x.id === flow.id)) sq.pickFlows.unshift(flow);
  }
  state.tab = "sequencer";
  renderTopbar();
  renderSequencerView();
  toast("Sent to Sequencer — live capture request filled (choose a token location / regex, then Collect tokens)", "ok");
}
async function sendFlowToComparer(flow, which) {
  if ($("#it-result-popup")) closeIntruderResultsPopup(false);
  const payload = flowComparerPayload(flow, which);
  if (!payload.text || !payload.text.trim()) { toast("This flow has no request or response to compare", "error"); return; }
  const name = ("flow #" + flow.id + " " + String(flow.method || "").toUpperCase() + " " + (flow.path || "/") + " · " + payload.kind).slice(0, 150);
  try {
    const it = await App.AddComparerShelfItem(name, payload.text, payload.source || "other");
    state.comparer.items = (state.comparer.items || []).filter((x) => x.id !== it.id).concat([{ id: it.id, name: it.name, text: it.text, source: it.source, size: it.size, createdAt: it.createdAt }]);
    state.comparer.itemsLoaded = true;
    state.comparer.selectedItemId = it.id;
    state.tab = "comparer";
    renderTopbar();
    renderComparerView();
    toast("Sent to Comparer as item #" + it.id + " (" + payload.kind + ")", "ok");
  } catch (e) { toast(errorMsg(e), "error"); }
}

// R79: send the whole REQUEST (request line + headers + body) to the Comparer explicitly.
async function sendRequestToComparer(flow) { return sendFlowToComparer(flow, "request"); }

function defaultPort(scheme) { return scheme === "https" ? 443 : 80; }

// ---------- Proxy > WebSockets history ----------
function wsDirectionLabel(d) { return d === "to_server" ? "To server" : d === "to_client" ? "To client" : d; }
function wsBytes(m) {
  if (m.opcode === "binary" && !m.payloadText) return base64ToBytes(m.payloadBase64 || "");
  return new TextEncoder().encode(m.payloadText || "");
}
function wsRawText(m) {
  if (m.opcode === "text" || m.payloadText) return m.payloadText || "";
  return `[binary message: ${m.length} bytes; base64]\n${m.payloadBase64 || ""}`;
}
function wsPrettyText(m) {
  if (m.opcode === "text" || m.payloadText) {
    const t = m.payloadText || "";
    try { return JSON.stringify(JSON.parse(t), null, 2); } catch (_) { return t; }
  }
  return `[binary message: ${m.length} bytes; shown as base64 — use Raw or Hex]\n${m.payloadBase64 || ""}`;
}

async function saveWSInterceptSetting(key, value) {
  try {
    if (!state.settings) await refreshSettings();
    const next = Object.assign({}, clone(state.settings), { [key]: !!value });
    state.settings = await App.SaveSettings(next);
    toast(`WebSocket interception ${value ? "on" : "off"} (${key === "interceptWsClientToServer" ? "client→server" : "server→client"})`, "ok");
    refreshWSPending(true);
  } catch (e) { toast(errorMsg(e), "error"); }
}

async function refreshWSPending(force = false) {
  if (!force && (state.tab !== "proxy" || state.proxySub !== "websockets")) return;
  try { state.ws.pending = (await App.GetWSPending()) || []; } catch (_) { return; }
  const ids = state.ws.pending.map((p) => p.id);
  if (!ids.includes(state.ws.pendingSelectedId)) { state.ws.pendingSelectedId = ids.length ? ids[0] : null; state.ws.pendingDraftId = null; }
  renderWSInterceptPanel();
}

function renderWSInterceptPanel() {
  const el = $("#ws-intercept-panel");
  if (!el) return;
  const ws = state.ws, pending = ws.pending || [];
  const c2s = state.settings && state.settings.interceptWsClientToServer, s2c = state.settings && state.settings.interceptWsServerToClient;
  if (!pending.length) {
    el.innerHTML = (c2s || s2c) ? `<div class="ws-pending-idle">WebSocket interception is ON (${c2s ? "client→server" : ""}${c2s && s2c ? " + " : ""}${s2c ? "server→client" : ""}) — data messages pause here until forwarded or dropped. A fragmented message is reassembled first and held whole; if you send it on edited it goes out as one frame, if you forward it unchanged it keeps its original fragments.</div>` : "";
    return;
  }
  const sel = pending.find((p) => p.id === ws.pendingSelectedId) || pending[0];
  ws.pendingSelectedId = sel.id;
  if (ws.pendingDraftId !== sel.id) { ws.pendingDraftId = sel.id; ws.pendingText = sel.payloadText || ""; ws.pendingBase64 = sel.payloadBase64 || ""; }
  const isBin = sel.opcode === "binary";
  const preview = (p) => (p.opcode === "binary" ? `[binary ${p.length || 0} B]` : (p.payloadText || "").slice(0, 40).replace(/\n/g, " "));
  el.innerHTML = `<div class="ws-pending-panel" id="ws-pending-panel">
    <div class="ws-pending-head"><b>Held WebSocket messages</b> <span class="muted">${pending.length} held — the connection is paused until each message is forwarded or dropped</span></div>
    <div class="ws-pending-body">
      <div class="ws-pending-list">${pending.map((p) => `<button type="button" class="ws-pending-item ${p.id === sel.id ? "selected" : ""}" data-pending-id="${p.id}"><span class="ws-pending-id">#${p.id}</span><span class="badge kind-${p.direction === "to_server" ? "request" : "response"}">${esc(wsDirectionLabel(p.direction))}</span><span class="ws-pending-preview">${esc(preview(p))}</span><span class="muted small">${p.length || 0} B</span></button>`).join("")}</div>
      <div class="ws-pending-edit">
        <div class="ws-pending-meta">#${sel.id} · ${esc(wsDirectionLabel(sel.direction))} · ${esc(sel.opcode)} · ${esc(sel.url || "")}${isBin ? ` · <span class="muted">binary payload shown as Base64</span>` : ""}</div>
        <textarea id="ws-pending-text" class="msg-textarea" spellcheck="false" style="min-height:64px;max-height:130px;height:70px">${esc(isBin ? ws.pendingBase64 : ws.pendingText)}</textarea>
        <div class="ws-pending-actions">
          <button type="button" class="btn primary sm" id="ws-pending-forward" ${ws.pendingBusy ? "disabled" : ""}>Forward</button>
          <button type="button" class="btn sm danger" id="ws-pending-drop" ${ws.pendingBusy ? "disabled" : ""}>Drop</button>
          <button type="button" class="btn sm" id="ws-pending-forward-all" ${ws.pendingBusy ? "disabled" : ""}>Forward all</button>
          <button type="button" class="btn sm" id="ws-pending-drop-all" ${ws.pendingBusy ? "disabled" : ""}>Drop all</button>
          <span class="muted small">Edit the payload, then Forward — edits are marked “Edited” in history. Drop discards the message without forwarding.</span>
        </div>
      </div>
    </div>
  </div>`;
  const ta = $("#ws-pending-text");
  if (ta) ta.addEventListener("input", (e) => { if (isBin) ws.pendingBase64 = e.target.value; else ws.pendingText = e.target.value; });
  el.querySelectorAll(".ws-pending-item").forEach((b) => b.addEventListener("click", () => { ws.pendingSelectedId = Number(b.dataset.pendingId); ws.pendingDraftId = null; renderWSInterceptPanel(); }));
  $("#ws-pending-forward").addEventListener("click", () => wsResolvePending(sel, "resume"));
  $("#ws-pending-drop").addEventListener("click", () => wsResolvePending(sel, "drop"));
  $("#ws-pending-forward-all").addEventListener("click", () => wsResolveAllPending("resume"));
  $("#ws-pending-drop-all").addEventListener("click", () => wsResolveAllPending("drop"));
}

async function wsResolvePending(p, action) {
  const ws = state.ws;
  if (ws.pendingBusy) return;
  ws.pendingBusy = true;
  try {
    let msg = {};
    const wasEdited = p.opcode !== "binary" && ws.pendingText !== p.payloadText;
    if (action !== "drop") msg = p.opcode === "binary" ? { opcode: "binary", payloadBase64: ws.pendingBase64, payloadText: "" } : { opcode: "text", payloadText: ws.pendingText, payloadBase64: "" };
    await App.ResolveWSIntercept(p.id, action, msg);
    ws.pendingBusy = false; ws.pendingDraftId = null; ws.pendingSelectedId = null;
    await refreshWSPending(true); await refreshWSHistory(true);
    toast(action === "drop" ? `WebSocket message #${p.id} dropped` : `WebSocket message #${p.id} forwarded${wasEdited ? " (edited)" : ""}`, "ok");
  } catch (e) { ws.pendingBusy = false; toast(errorMsg(e), "error"); renderWSInterceptPanel(); }
}

async function wsResolveAllPending(action) {
  const ws = state.ws;
  if (ws.pendingBusy) return;
  ws.pendingBusy = true;
  try {
    const list = (ws.pending || []).slice();
    for (const p of list) {
      let msg = {};
      if (action !== "drop" && p.id === ws.pendingSelectedId) msg = p.opcode === "binary" ? { opcode: "binary", payloadBase64: ws.pendingBase64, payloadText: "" } : { opcode: "text", payloadText: ws.pendingText, payloadBase64: "" };
      else if (action !== "drop") msg = p.opcode === "binary" ? { opcode: "binary", payloadBase64: p.payloadBase64, payloadText: "" } : { opcode: "text", payloadText: p.payloadText, payloadBase64: "" };
      await App.ResolveWSIntercept(p.id, action, msg);
    }
    ws.pendingBusy = false; ws.pendingDraftId = null; ws.pendingSelectedId = null;
    await refreshWSPending(true); await refreshWSHistory(true);
    toast(`${list.length} WebSocket message(s) ${action === "drop" ? "dropped" : "forwarded"}`, "ok");
  } catch (e) { ws.pendingBusy = false; toast(errorMsg(e), "error"); renderWSInterceptPanel(); }
}

function wsSendSeededPayload(msg) {
  if (!msg) return "";
  return msg.opcode === "binary" ? (msg.payloadBase64 || "") : (msg.payloadText || "");
}

function openWSSendDialog(seedMsg) {
  const ws = state.ws;
  const msg = seedMsg || ws.selected || (ws.messages && ws.messages[0]) || null;
  ws.sendOpen = true; ws.sendBusy = false; ws.sendResult = null; ws.sendError = "";
  if (msg) {
    ws.sendUrl = msg.url || "";
    ws.sendOpcode = msg.opcode === "binary" ? "binary" : "text";
    ws.sendPayload = wsSendSeededPayload(msg);
  } else if (!ws.sendUrl) {
    ws.sendUrl = "ws://127.0.0.1:8080/";
  }
  if (!ws.sendTimeout) ws.sendTimeout = 1500;
  if (!ws.sendMax) ws.sendMax = 10;
  renderWSSendDialog();
}

function closeWSSendDialog() {
  state.ws.sendOpen = false;
  state.ws.sendBusy = false;
  const root = $("#ws-send-root");
  if (root) root.innerHTML = "";
}

function renderWSSendDialog() {
  let root = $("#ws-send-root");
  if (!root) { root = document.createElement("div"); root.id = "ws-send-root"; document.body.appendChild(root); }
  const ws = state.ws;
  if (!ws.sendOpen) { root.innerHTML = ""; return; }
  let resultHtml = "";
  if (ws.sendError) {
    resultHtml = `<div class="callout error" id="ws-send-error">${esc(ws.sendError)}</div>`;
  } else if (ws.sendResult) {
    const r = ws.sendResult, resps = r.responses || [];
    let html = `<div class="ws-send-summary" id="ws-send-summary">Sent <b>${esc(r.opcode || "text")}</b> ${r.sentLength || 0} byte(s) · ${resps.length} response(s) · ${r.durationMs || 0} ms${r.timedOut ? " · timed out waiting for more" : ""}</div>`;
    if (!resps.length) html += `<div class="muted small">No data messages were received before the timeout/close.</div>`;
    resps.forEach((m, i) => {
      const body = m.opcode === "binary" ? (m.payloadText ? `${m.payloadText}\n\n[Base64] ${m.payloadBase64 || ""}` : (m.payloadBase64 || "")) : (m.payloadText || "");
      html += `<div class="ws-send-resp"><div class="ws-send-resp-head"><b>#${i + 1}</b> · ${esc(m.opcode || "text")} · ${m.length || 0} bytes · ${esc(fmtTime(m.timestamp))}</div><pre class="ws-pre" style="max-height:150px">${esc(body)}</pre></div>`;
    });
    resultHtml = html;
  }
  root.innerHTML = `<div class="ws-send-overlay" id="ws-send-overlay"><div class="ws-send-modal" role="dialog" aria-modal="true" aria-label="Send WebSocket message">
    <div class="ws-send-head"><b>WebSocket repeater</b><span class="muted small" id="ws-send-conn">${ws.sendSession ? `session ${esc(ws.sendSession)} · ${ws.sendSent || 0} sent` : "no connection yet"}</span><span class="spacer"></span><button type="button" class="btn sm" id="ws-send-x">Close</button></div>
    <div class="ws-send-body">
      <div class="field-row"><label style="flex:1">URL <input type="text" id="ws-send-url" value="${esc(ws.sendUrl || "")}" placeholder="ws://127.0.0.1:9001/echo or wss://host/path" spellcheck="false" style="width:100%;font-family:var(--mono)"></label></div>
      <div class="field-row"><label>Opcode <select id="ws-send-opcode"><option value="text">text</option><option value="binary">binary (payload is Base64)</option></select></label><label>Timeout (ms) <input type="number" id="ws-send-timeout" min="200" max="10000" value="${ws.sendTimeout || 1500}" style="width:76px"></label><label>Max responses <input type="number" id="ws-send-max" min="1" max="50" value="${ws.sendMax || 10}" style="width:60px"></label></div>
      <label style="display:block">Payload <span class="muted small" id="ws-send-op-hint">${ws.sendOpcode === "binary" ? "Binary payload is Base64-encoded text." : "Text payload is sent as UTF-8."}</span><textarea id="ws-send-payload" class="msg-textarea" spellcheck="false" style="min-height:70px;max-height:160px;height:84px;border:1px solid var(--border) !important;width:100%">${esc(ws.sendPayload || "")}</textarea></label>
      <div class="hint">The connection stays open between sends: the first Send dials this URL (upstream TLS follows Settings → Verify upstream) and later Sends — with the payload edited — go out on the same socket, which is what makes this a repeater. Changing the URL closes the old connection and opens a new one. Fragmented replies are reassembled; ping gets a pong; a close ends the session. The exchange is not added to WebSocket history.</div>
      <div class="ws-send-actions"><button type="button" class="btn primary" id="ws-send-go" ${ws.sendBusy ? "disabled" : ""}>${ws.sendBusy ? "Sending…" : (ws.sendSession ? "Send on this connection" : "Connect and send")}</button><button type="button" class="btn" id="ws-send-close-conn" ${ws.sendSession ? "" : "disabled"}>Close connection</button><span class="muted small">Ctrl+Enter sends while editing the payload.</span></div>
      <div id="ws-send-result">${resultHtml}</div>
    </div></div></div>`;
  const sync = () => {
    ws.sendUrl = $("#ws-send-url").value;
    ws.sendOpcode = $("#ws-send-opcode").value;
    ws.sendPayload = $("#ws-send-payload").value;
    ws.sendTimeout = parseInt($("#ws-send-timeout").value, 10) || 1500;
    ws.sendMax = parseInt($("#ws-send-max").value, 10) || 10;
  };
  $("#ws-send-url").addEventListener("input", sync);
  $("#ws-send-payload").addEventListener("input", sync);
  $("#ws-send-timeout").addEventListener("input", sync);
  $("#ws-send-max").addEventListener("input", sync);
  $("#ws-send-opcode").value = ws.sendOpcode === "binary" ? "binary" : "text";
  $("#ws-send-opcode").addEventListener("change", (e) => {
    sync();
    const h = $("#ws-send-op-hint");
    if (h) h.textContent = e.target.value === "binary" ? "Binary payload is Base64-encoded text." : "Text payload is sent as UTF-8.";
  });
  $("#ws-send-x").addEventListener("click", closeWSSendDialog);
  const overlay = $("#ws-send-overlay");
  overlay.addEventListener("mousedown", (e) => { if (e.target === overlay) closeWSSendDialog(); });
  const ta = $("#ws-send-payload");
  ta.addEventListener("keydown", (e) => { if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); sendWSFromDialog(); } });
  $("#ws-send-go").addEventListener("click", sendWSFromDialog);
  const cc = $("#ws-send-close-conn");
  if (cc) cc.addEventListener("click", async () => {
    if (!ws.sendSession) return;
    try { await App.WSCloseRepeater(ws.sendSession); } catch (_) {}
    ws.sendSession = ""; ws.sendSessionUrl = ""; ws.sendSent = 0; ws.sendResult = null;
    toast("WebSocket connection closed", "ok");
    renderWSSendDialog();
  });
  root.querySelector(".ws-send-modal").addEventListener("keydown", (e) => { if (e.key === "Escape" && !ws.sendBusy) { e.preventDefault(); closeWSSendDialog(); } });
}

async function sendWSFromDialog() {
  const ws = state.ws;
  if (ws.sendBusy) return;
  ws.sendUrl = $("#ws-send-url").value.trim();
  ws.sendOpcode = $("#ws-send-opcode").value;
  ws.sendPayload = $("#ws-send-payload").value;
  ws.sendTimeout = parseInt($("#ws-send-timeout").value, 10) || 1500;
  ws.sendMax = parseInt($("#ws-send-max").value, 10) || 10;
  if (!ws.sendUrl) { ws.sendError = "URL is required"; ws.sendResult = null; renderWSSendDialog(); return; }
  ws.sendBusy = true; ws.sendError = ""; renderWSSendDialog();
  try {
    // R78 C2: keep one connection open for repeated sends. A different URL closes the old session
    // and opens a new one; the same URL reuses it, so an edited frame replays on the same socket.
    if (ws.sendSession && ws.sendSessionUrl !== ws.sendUrl) {
      try { await App.WSCloseRepeater(ws.sendSession); } catch (_) {}
      ws.sendSession = ""; ws.sendSessionUrl = ""; ws.sendSent = 0;
    }
    if (!ws.sendSession) {
      const opened = await App.WSOpenRepeater(ws.sendUrl);
      if (!opened || opened.error || !opened.sessionId) {
        ws.sendResult = null; ws.sendError = (opened && opened.error) || "could not open the WebSocket connection";
        toast(ws.sendError, "error");
        ws.sendBusy = false; renderWSSendDialog(); return;
      }
      ws.sendSession = opened.sessionId; ws.sendSessionUrl = opened.url || ws.sendUrl; ws.sendSent = 0;
    }
    const res = await App.WSSendRepeater(ws.sendSession, ws.sendOpcode === "binary" ? "binary" : "text",
      ws.sendOpcode === "binary" ? "" : ws.sendPayload,
      ws.sendOpcode === "binary" ? ws.sendPayload.trim() : "", ws.sendMax, ws.sendTimeout);
    if (res && res.error) {
      ws.sendResult = null; ws.sendError = res.error;
      toast(ws.sendError, "error");
    } else {
      ws.sendResult = res; ws.sendError = ""; ws.sendSent = (ws.sendSent || 0) + 1;
      toast(`WebSocket message sent on the open connection · ${(res.responses || []).length} response(s) in ${res.durationMs || 0} ms`, "ok");
    }
  } catch (e) { ws.sendError = errorMsg(e); ws.sendResult = null; toast(ws.sendError, "error"); }
  ws.sendBusy = false;
  renderWSSendDialog();
}

function renderWSHistoryView() {
  const root = $("#proxy-content");
  if (!root) return;
  const ws = state.ws;
  root.innerHTML = `
    <div class="filterbar">
      <span class="filter-summary" id="ws-summary">Filter settings: Showing all items</span>
      <label class="inline">Direction <select id="ws-direction"><option value="">All directions</option><option value="to_server">To server</option><option value="to_client">To client</option></select></label>
      <label class="inline" title="Show only text or only binary WebSocket messages">Type <select id="ws-opcode"><option value="">Text + binary</option><option value="text">Text</option><option value="binary">Binary</option></select></label>
      <label class="inline" title="Show only messages that were edited when they were forwarded"><input type="checkbox" id="ws-edited-only" ${ws.editedOnly ? "checked" : ""}> Edited only</label>
      <input type="text" id="ws-search" placeholder="Search URL, payload, notes…" style="width:210px" value="${esc(ws.query || "")}">
      <button type="button" class="btn sm" id="ws-refresh">Refresh</button>
      <button type="button" class="btn sm" id="ws-send-open" title="Send a text or binary WebSocket message on a fresh connection to a ws:// or wss:// URL">Send message…</button>
      <button type="button" class="btn sm" id="ws-clear">Clear all</button>
      <span class="ws-int-divider"></span>
      <label class="inline ws-int-toggle" title="Hold client→server WebSocket messages for editing (a fragmented message is reassembled and held whole)"><input type="checkbox" id="ws-int-c2s" ${state.settings && state.settings.interceptWsClientToServer ? "checked" : ""}> Intercept client→server</label>
      <label class="inline ws-int-toggle" title="Hold server→client WebSocket messages for editing (a fragmented message is reassembled and held whole)"><input type="checkbox" id="ws-int-s2c" ${state.settings && state.settings.interceptWsServerToClient ? "checked" : ""}> Intercept server→client</label>
    </div>
    <div id="ws-intercept-panel"></div>
    <div class="history-layout" id="ws-layout">
      <div class="history-top"><div class="table-wrap" id="ws-table-wrap"></div></div>
      <div class="history-bottom" style="flex:1.15"><div class="history-detail" id="ws-detail"></div></div>
    </div>`;
  ensureVerticalSplitter($("#ws-layout"), "ws-history");
  $("#ws-direction").value = ws.direction || "";
  $("#ws-direction").addEventListener("change", (e) => { ws.direction = e.target.value; renderWSTable(); });
  $("#ws-opcode").value = ws.opcode || "";
  $("#ws-opcode").addEventListener("change", (e) => { ws.opcode = e.target.value; renderWSTable(); });
  $("#ws-edited-only").addEventListener("change", (e) => { ws.editedOnly = e.target.checked; renderWSTable(); });
  let timer = null;
  $("#ws-search").addEventListener("input", (e) => { clearTimeout(timer); timer = setTimeout(() => { ws.query = e.target.value; refreshWSHistory(true); }, 250); });
  $("#ws-search").addEventListener("keydown", (e) => { if (e.key === "Enter") { ws.query = e.target.value; refreshWSHistory(true); } });
  $("#ws-refresh").addEventListener("click", () => refreshWSHistory(true));
  $("#ws-send-open").addEventListener("click", () => openWSSendDialog());
  $("#ws-int-c2s").addEventListener("change", (e) => saveWSInterceptSetting("interceptWsClientToServer", e.target.checked));
  $("#ws-int-s2c").addEventListener("change", (e) => saveWSInterceptSetting("interceptWsServerToClient", e.target.checked));
  $("#ws-clear").addEventListener("click", async () => {
    if (!(await appConfirm({ title: "Clear WebSocket history", message: "Clear all captured WebSocket messages in this project? This cannot be undone.", okLabel: "Clear" }))) return;
    try { await App.ClearWSMessages(); state.ws.selectedId = null; state.ws.selected = null; await refreshWSHistory(true); toast("WebSocket history cleared"); } catch (e) { toast(errorMsg(e), "error"); }
  });
  refreshWSHistory(true);
  refreshWSPending(true);
}

function wsFilteredMessages() {
  const ws = state.ws;
  let list = ws.messages || [];
  if (ws.direction) list = list.filter((m) => m.direction === ws.direction);
  // R78 C6: opcode + edited filters (the message rows already carry both fields).
  if (ws.opcode) list = list.filter((m) => String(m.opcode || "text") === ws.opcode);
  if (ws.editedOnly) list = list.filter((m) => !!m.edited);
  return list;
}

function renderWSTable() {
  const wrap = $("#ws-table-wrap");
  if (!wrap) return;
  const ws = state.ws;
  const sum = $("#ws-summary");
  if (sum) sum.textContent = `Filter settings: ${ws.direction ? "direction " + wsDirectionLabel(ws.direction) : "Showing all items"}${ws.opcode ? ` · type ${ws.opcode}` : ""}${ws.editedOnly ? " · edited only" : ""}${ws.query ? `; search “${ws.query}”` : ""} · ${ws.total || 0} message(s)`;
  const list = wsFilteredMessages();
  if (!list.length) {
    wrap.innerHTML = `<div class="empty"><strong>No WebSocket messages captured yet</strong>Configure your external browser to use the dkproxy proxy, then open a <span class="mono">ws://</span> or <span class="mono">wss://</span> connection. Text and binary messages in both directions will appear here; control frames are not recorded.<br><span class="muted">Filter: ${esc(ws.direction ? wsDirectionLabel(ws.direction) : "all directions")}${ws.query ? ` · search “${esc(ws.query)}”` : ""}</span></div>`;
    return;
  }
  const rows = list.map((m) => `<tr data-id="${m.id}" class="${m.id === ws.selectedId ? "selected" : ""}">
      <td class="num">${m.id}</td><td class="url" title="${esc(m.url || "")}">${esc(m.url || "")}</td>
      <td>${esc(wsDirectionLabel(m.direction))}</td><td>${m.edited ? "✓" : ""}</td><td class="num">${m.length || 0}</td>
      <td>${esc(m.notes || "")}</td><td>${esc(fmtTime(m.startedAt))}</td><td class="num">${m.listenerPort || ""}</td>
    </tr>`).join("");
  wrap.innerHTML = `<table class="data-table" id="ws-table"><thead><tr><th>#</th><th>URL</th><th>Direction</th><th>Edited</th><th>Length</th><th>Notes</th><th>Time</th><th>Listener port</th></tr></thead><tbody>${rows}</tbody></table>`;
  wrap.querySelectorAll("tr[data-id]").forEach((tr) => tr.addEventListener("click", () => {
    const m = list.find((x) => x.id === Number(tr.dataset.id));
    if (!m) return;
    ws.selectedId = m.id; ws.selected = m;
    renderWSTable(); renderWSDetail(m);
  }));
}

function buildWSInspector(m) {
  const sec = (title, rows, open = false) => `<details class="insp-section" ${open ? "open" : ""}><summary>${esc(title)}</summary>${kvRows(rows)}</details>`;
  const attrs = [
    ["URL", m.url || ""], ["Host", m.host || ""], ["Port", String(m.port || "")], ["Direction", wsDirectionLabel(m.direction)],
    ["Opcode", m.opcode || ""], ["Length", `${m.length || 0} bytes`], ["Edited", m.edited ? "true" : "false"],
    ["Listener port", String(m.listenerPort || "")], ["Time", fmtTime(m.startedAt)],
  ];
  let decoded = [];
  try {
    const j = JSON.parse(m.payloadText || "");
    if (j && typeof j === "object" && !Array.isArray(j)) decoded = Object.keys(j).slice(0, 40).map((k) => [k, typeof j[k] === "object" ? JSON.stringify(j[k]).slice(0, 120) : String(j[k])]);
  } catch (_) {}
  const note = m.notes ? [["Notes", m.notes]] : [];
  return `<aside class="inspector">
    <div class="inspector-head">Inspector</div>
    ${sec("Message attributes", attrs, true)}
    ${decoded.length ? sec("Top-level JSON fields", decoded, true) : ""}
    ${note.length ? sec("Notes", note, true) : ""}
    <details class="insp-section"><summary>Inspector help</summary><div class="insp-empty">The message inspector shows metadata for the selected WebSocket message. Use Pretty/Raw/Hex to decode the payload; select a row to inspect another message.</div></details>
  </aside>`;
}

function renderWSPayload(m) {
  const view = state.ws.view || "pretty";
  const body = $("#ws-body");
  if (!body) return;
  if (view === "hex") {
    const pre = document.createElement("pre");
    pre.className = "hex-view";
    pre.textContent = hexDumpBytes(wsBytes(m));
    body.innerHTML = ""; body.appendChild(pre);
  } else if (view === "raw") {
    const pre = document.createElement("pre");
    pre.className = "ws-pre";
    pre.textContent = wsRawText(m);
    body.innerHTML = ""; body.appendChild(pre);
  } else {
    const pre = document.createElement("pre");
    pre.className = "ws-pre pretty";
    pre.textContent = wsPrettyText(m);
    body.innerHTML = ""; body.appendChild(pre);
  }
}

function renderWSDetail(m) {
  const el = $("#ws-detail");
  if (!el) return;
  const ws = state.ws;
  if (!m) {
    el.innerHTML = `<div class="empty"><strong>Select a WebSocket message</strong>Choose a row above to view the payload with Pretty / Raw / Hex and Inspector details.</div>`;
    return;
  }
  const view = ws.view || "pretty";
  el.innerHTML = `
    <div class="detail-toolbar">
      <span class="detail-meta"><b>#${m.id}</b> · ${esc(wsDirectionLabel(m.direction))} · <span class="mono">${esc(m.opcode || "text")}</span> · ${m.length || 0} bytes · <span class="mono">${esc(m.url || "")}</span></span>
      <span class="spacer"></span>
      <button type="button" class="btn sm" id="ws-copy">Copy payload</button>
      <button type="button" class="btn sm danger" id="ws-delete">Delete message</button>
    </div>
    <div class="detail-toolbar" style="gap:6px">
      <label class="inline muted">Notes <input type="text" id="ws-note" value="${esc(m.notes || "")}" placeholder="Add a note…" style="width:280px"></label>
      <button type="button" class="btn sm" id="ws-save-note">Save note</button>
    </div>
    <div class="detail-body" style="flex:1;min-height:0;display:flex;overflow:hidden">
      <div class="msg-pane ws-pane">
        <div class="msg-head"><span class="msg-title">Message</span>
          <button type="button" class="editor-tab ${view === "pretty" ? "active" : ""}" data-wsview="pretty">Pretty</button>
          <button type="button" class="editor-tab ${view === "raw" ? "active" : ""}" data-wsview="raw">Raw</button>
          <button type="button" class="editor-tab ${view === "hex" ? "active" : ""}" data-wsview="hex">Hex</button>
        </div>
        <div class="msg-body" id="ws-body"></div>
      </div>
      ${buildWSInspector(m)}
    </div>`;
  renderWSPayload(m);
  el.querySelectorAll(".editor-tab[data-wsview]").forEach((b) => b.addEventListener("click", () => {
    ws.view = b.dataset.wsview;
    el.querySelectorAll(".editor-tab[data-wsview]").forEach((x) => x.classList.toggle("active", x.dataset.wsview === ws.view));
    renderWSPayload(m);
  }));
  $("#ws-copy").addEventListener("click", () => { navigator.clipboard?.writeText(wsRawText(m)).then(() => toast("Payload copied", "ok")).catch(() => toast("Could not copy", "error")); });
  $("#ws-save-note").addEventListener("click", async () => {
    const notes = $("#ws-note").value || "";
    try { await App.UpdateWSMessageNote(m.id, notes); m.notes = notes; ws.selected = m; renderWSTable(); toast("Note saved", "ok"); } catch (e) { toast(errorMsg(e), "error"); }
  });
  $("#ws-delete").addEventListener("click", async () => {
    if (!(await appConfirm({ title: "Delete WebSocket message", message: `Delete WebSocket message #${m.id}?`, okLabel: "Delete" }))) return;
    try { await App.DeleteWSMessage(m.id); ws.selectedId = null; ws.selected = null; await refreshWSHistory(true); toast("WebSocket message deleted"); } catch (e) { toast(errorMsg(e), "error"); }
  });
}

async function refreshWSHistory(force = false) {
  const ws = state.ws;
  if (ws.loading) return;
  ws.loading = true;
  try {
    const res = await App.GetWSMessages(1000, 0, ws.query || "");
    ws.messages = (res && res.messages) || [];
    ws.total = (res && res.total) || 0;
  } catch (_) { ws.loading = false; return; }
  ws.loading = false;
  if (state.tab !== "proxy" || state.proxySub !== "websockets") return;
  renderWSTable();
  const list = wsFilteredMessages();
  const cur = list.find((m) => m.id === ws.selectedId);
  if (cur) {
    if (force || !ws.selected || ws.selected.id !== cur.id) { ws.selected = cur; renderWSDetail(cur); }
  } else if (list.length) {
    ws.selectedId = list[0].id; ws.selected = list[0]; renderWSDetail(list[0]);
  } else {
    ws.selectedId = null; ws.selected = null; renderWSDetail(null);
  }
}

// ---------- Proxy > Match and replace ----------
const MR_KINDS = [
  ["request_first_line", "Request first line"],
  ["request_header", "Request header"],
  ["request_cookie_name", "Request cookie name"],
  ["request_cookie_value", "Request cookie value"],
  ["request_parameter_name", "Request parameter name"],
  ["request_parameter_value", "Request parameter value"],
  ["request_multipart_name", "Request multipart part name"],
  ["request_multipart_value", "Request multipart part value"],
  ["request_json_name", "Request JSON name"],
  ["request_json_value", "Request JSON value"],
  ["request_body", "Request body"],
  ["response_first_line", "Response first line"],
  ["response_header", "Response header"],
  ["response_cookie_name", "Response Set-Cookie name"],
  ["response_cookie_value", "Response Set-Cookie value"],
  ["response_parameter_name", "Response form parameter name"],
  ["response_parameter_value", "Response form parameter value"],
  ["response_json_name", "Response JSON name"],
  ["response_json_value", "Response JSON value"],
  ["response_body", "Response body"],
  ["ws_to_server", "WebSocket to server (text)"],
  ["ws_to_client", "WebSocket to client (text)"],
  ["ws_to_server_parameter_name", "WebSocket to server parameter name"],
  ["ws_to_server_parameter_value", "WebSocket to server parameter value"],
  ["ws_to_server_json_name", "WebSocket to server JSON name"],
  ["ws_to_server_json_value", "WebSocket to server JSON value"],
  ["ws_to_client_parameter_name", "WebSocket to client parameter name"],
  ["ws_to_client_parameter_value", "WebSocket to client parameter value"],
  ["ws_to_client_json_name", "WebSocket to client JSON name"],
  ["ws_to_client_json_value", "WebSocket to client JSON value"],
];
function newMatchReplaceRule() {
  return { id: "mr-" + Date.now() + "-" + Math.floor(Math.random() * 100000), enabled: true, kind: "request_header", mode: "regex", pattern: "", replacement: "", comment: "" };
}

function refreshMRRowValidation(row) {
  if (!row) return;
  const i = Number(row.dataset.idx);
  const r = state.matchReplace && state.matchReplace.rules ? state.matchReplace.rules[i] : null;
  const msg = row.querySelector(".mr-regex-msg");
  if (!r || !msg) return;
  if (String(r.mode || "").toLowerCase() !== "regex" || !r.pattern) {
    msg.textContent = "";
    msg.classList.remove("err");
    return;
  }
  App.ValidateRegex(r.pattern).then((err) => {
    if (!msg.isConnected) return;
    msg.textContent = err ? "invalid regex — skipped at runtime: " + err : "";
    msg.classList.toggle("err", !!err);
  }).catch(() => {});
}

function renderMatchReplaceView() {
  const root = $("#proxy-content");
  if (!root) return;
  if (!state.settings) { root.innerHTML = `<div class="empty">Loading rules…</div>`; refreshSettings().then(() => { if (state.tab === "proxy" && state.proxySub === "matchreplace") renderMatchReplaceView(); }); return; }
  if (!state.matchReplace || state.matchReplace.rules === null) {
    state.matchReplace = { rules: clone(state.settings.matchReplace || []), inScopeOnly: !!state.settings.matchReplaceInScopeOnly, status: "" };
  }
  const mr = state.matchReplace;
  const rows = mr.rules.length ? mr.rules.map((r, i) => {
    const kindOpts = MR_KINDS.map(([v, l]) => `<option value="${v}" ${r.kind === v ? "selected" : ""}>${l}</option>`).join("");
    return `<tr data-idx="${i}">
      <td><input type="checkbox" class="mr-enabled" data-idx="${i}" ${r.enabled ? "checked" : ""} title="Enabled"></td>
      <td><select class="mr-kind" data-idx="${i}">${kindOpts}</select></td>
      <td><select class="mr-mode" data-idx="${i}"><option value="regex" ${r.mode !== "literal" ? "selected" : ""}>Regex</option><option value="literal" ${r.mode === "literal" ? "selected" : ""}>Literal</option></select></td>
      <td><input type="text" class="mr-pattern" data-idx="${i}" value="${esc(r.pattern || "")}" placeholder="e.g. ^Host: foo\\.example\\.org$" spellcheck="false"><div class="mr-regex-msg" data-idx="${i}"></div></td>
      <td><input type="text" class="mr-filter" data-idx="${i}" value="${esc(r.paramFilter || "")}" placeholder="any name" spellcheck="false" title="Optional name filter (regex) — parameter / part rules only match parameters whose name matches"></td>
      <td><input type="text" class="mr-replacement" data-idx="${i}" value="${esc(r.replacement || "")}" placeholder="replacement" spellcheck="false"></td>
      <td><input type="text" class="mr-comment" data-idx="${i}" value="${esc(r.comment || "")}" placeholder="comment"></td>
      <td class="nowrap"><button type="button" class="btn sm mr-up" data-idx="${i}" title="Move up">↑</button> <button type="button" class="btn sm mr-down" data-idx="${i}" title="Move down">↓</button> <button type="button" class="btn sm danger mr-remove" data-idx="${i}">Remove</button></td>
    </tr>`;
  }).join("") : `<tr><td colspan="8" class="muted" style="padding:12px">No rules yet. Click “Add rule” to create one — e.g. rewrite a request header or response body for new Proxy / Repeater / Intruder traffic.</td></tr>`;
  root.innerHTML = `
    <div class="settings-wrap">
      <div class="settings-card" style="max-width:1350px">
        <h2>HTTP match and replace rules</h2>
        <p class="desc">Use these settings to automatically replace parts of HTTP requests and responses. Rules run in list order on Proxy traffic and on Repeater/Intruder sends. <b>Header</b> rules match the full <span class="mono">Name: value</span> line; an empty replacement removes the header. <b>Request parameter name / value</b> rules operate on decoded URL query parameters and <span class="mono">application/x-www-form-urlencoded</span> body parameters (changed components are re-encoded; untouched parameters keep their raw encoding). <b>Request cookie name / value</b> rules rewrite pairs in the <span class="mono">Cookie</span> request header (raw names/values; untouched pairs keep original formatting). <b>Response Set-Cookie name / value</b> rules rewrite only the leading <span class="mono">name=value</span> pair of each <span class="mono">Set-Cookie</span> response header; attributes (Path, HttpOnly, Max-Age, SameSite, …) are preserved. <b>Request / Response JSON name / value</b> rules rewrite object keys and string values at any depth in <span class="mono">application/json</span> (or <span class="mono">+json</span>) bodies; changed JSON is re-encoded compact (keys sorted, numbers/booleans preserved). <b>Regex</b> uses Go RE2 syntax with <span class="mono">$1</span> capture references; <b>Literal</b> does plain text replacement. <b>WebSocket text rules</b> (WebSocket to server / to client) rewrite unfragmented text messages in that direction; binary messages are untouched. Changes apply to new traffic after Save.</p>
        <div class="field"><label class="inline"><input type="checkbox" id="mr-inscope" ${mr.inScopeOnly ? "checked" : ""}> Only apply to in-scope items</label><span class="muted small">Uses the include/exclude globs from Target → Scope.</span></div>
        <div class="table-wrap" style="border:1px solid var(--border); max-height:54vh; margin-top:8px">
          <table class="data-table mr-table"><thead><tr><th style="width:34px">On</th><th>Item</th><th>Match type</th><th>Match</th><th title="Optional regex on the parameter / part name">Name filter</th><th>Replace</th><th>Comment</th><th style="width:118px">Actions</th></tr></thead><tbody>${rows}</tbody></table>
        </div>
        <div class="settings-actions"><button type="button" class="btn" id="mr-add">+ Add rule</button><span class="muted small">Example: <b>Request header</b> regex <span class="mono">^Host: foo\\.example\\.org$</span> → <span class="mono">Host: bar.example.org</span>; or <b>Response body</b> literal for a token swap.</span></div>
        <div class="settings-actions"><button type="button" class="btn primary" id="mr-save">Save rules</button><button type="button" class="btn" id="mr-revert">Revert changes</button><button type="button" class="btn" id="mr-export" title="Export non-empty rules + in-scope flag to a JSON file">Export…</button><button type="button" class="btn" id="mr-import" title="Import rules from a JSON file (new rules appended, exact duplicates skipped)">Import…</button><span class="muted small" id="mr-status">${esc(mr.status || "")}</span></div>
        <div class="callout" style="margin:10px 0 0"><b>Request parameter name / value</b> rules cover URL query parameters and application/x-www-form-urlencoded request bodies (decoded match, changed components re-encoded, untouched parameters keep raw encoding). <b>Request / Response JSON name / value</b> rules cover application/json and +json bodies: object keys and string values at any nesting depth are matched (arrays traversed; numbers/booleans/null preserved; bare strings inside arrays are not value-rewritten; only changed bodies are re-encoded compact with sorted keys; key collisions overwrite). <b>Request cookie name / value</b> rules edit the <span class="mono">Cookie</span> header pairs raw (no URL-decoding; parts re-joined with <span class="mono">; </span>; untouched pairs keep their raw text; pairs without <span class="mono">=</span> are matched by name only). <b>Response Set-Cookie name / value</b> rules rewrite only the leading <span class="mono">name=value</span> pair of each <span class="mono">Set-Cookie</span> header; attributes after the first <span class="mono">;</span> are preserved verbatim; multiple <span class="mono">Set-Cookie</span> headers are handled independently. <b>Request multipart part name / value</b> rules rewrite <span class="mono">multipart/form-data</span> request parts: the part name (<span class="mono">Content-Disposition name=</span>) or the part body; boundary, per-part headers, part order and the closing boundary are preserved byte for byte, and part values are matched raw (multipart values are not URL-encoded). <b>Response form parameter name / value</b> rules do for an <span class="mono">application/x-www-form-urlencoded</span> response body what the request parameter rules do for a request (decoded match, changed components re-encoded, untouched parameters keep raw encoding). <b>Name filter</b> is an optional regex on the parameter or part name: it narrows a parameter, multipart or form rule to matching names (empty = every name; an expression that does not compile skips the rule rather than matching everything). <b>WebSocket rules</b> (WebSocket to server / to client text) apply to text messages, including a fragmented message that has been reassembled — a rewritten fragmented message goes back out as one unfragmented frame, an untouched one keeps its original fragments; binary messages are not rewritten; <b>WebSocket parameter name / value</b> rules rewrite an <span class="mono">a=1&amp;b=2</span> text message, and <b>WebSocket JSON name / value</b> rules rewrite keys / string values in a JSON text message (each runs only when the payload has that shape, and the Name filter applies to the key or parameter name); for intercepted messages the rule runs on the payload that is actually forwarded (after the intercept edit/drop decision); a changed message is re-framed with correct masking, flagged Edited ✓ and appears rewritten in WebSockets history and Logger; fragmented messages are captured reassembled but not rewritten; in-scope-only honours Target → Scope against the WebSocket URL. Rules run in kind groups (request first line → headers → cookies → query/form parameters → JSON → body; then response first line → headers → Set-Cookie → JSON → body), preserving list order inside a kind. Inline warnings flag invalid regex patterns, which are still skipped at runtime; empty-pattern rows are dropped on Save. <b>Export…</b> writes non-empty rules + the in-scope flag as versioned JSON; <b>Import…</b> validates the file, appends new rules, skips exact duplicates, and keeps the existing in-scope flag when the file omits it.</div>
      </div>
    </div>`;
  root.querySelectorAll(".mr-enabled").forEach((el) => el.addEventListener("change", (e) => { mr.rules[Number(e.target.dataset.idx)].enabled = e.target.checked; }));
  root.querySelectorAll(".mr-kind").forEach((el) => el.addEventListener("change", (e) => { mr.rules[Number(e.target.dataset.idx)].kind = e.target.value; }));
  root.querySelectorAll(".mr-mode").forEach((el) => el.addEventListener("change", (e) => { mr.rules[Number(e.target.dataset.idx)].mode = e.target.value; refreshMRRowValidation(el.closest("tr")); }));
  root.querySelectorAll(".mr-pattern").forEach((el) => el.addEventListener("input", (e) => { mr.rules[Number(e.target.dataset.idx)].pattern = e.target.value; refreshMRRowValidation(el.closest("tr")); }));
  root.querySelectorAll(".mr-replacement").forEach((el) => el.addEventListener("input", (e) => { mr.rules[Number(e.target.dataset.idx)].replacement = e.target.value; }));
  root.querySelectorAll(".mr-filter").forEach((el) => el.addEventListener("input", (e) => { mr.rules[Number(e.target.dataset.idx)].paramFilter = e.target.value; }));
  root.querySelectorAll(".mr-comment").forEach((el) => el.addEventListener("input", (e) => { mr.rules[Number(e.target.dataset.idx)].comment = e.target.value; }));
  $("#mr-inscope").addEventListener("change", (e) => { mr.inScopeOnly = e.target.checked; });
  root.querySelectorAll(".mr-remove").forEach((b) => b.addEventListener("click", (e) => { mr.rules.splice(Number(e.target.dataset.idx), 1); renderMatchReplaceView(); }));
  root.querySelectorAll(".mr-up").forEach((b) => b.addEventListener("click", (e) => {
    const i = Number(e.target.dataset.idx); if (i <= 0) return;
    [mr.rules[i - 1], mr.rules[i]] = [mr.rules[i], mr.rules[i - 1]]; renderMatchReplaceView();
  }));
  root.querySelectorAll(".mr-down").forEach((b) => b.addEventListener("click", (e) => {
    const i = Number(e.target.dataset.idx); if (i >= mr.rules.length - 1) return;
    [mr.rules[i + 1], mr.rules[i]] = [mr.rules[i], mr.rules[i + 1]]; renderMatchReplaceView();
  }));
  $("#mr-add").addEventListener("click", () => { mr.rules.push(newMatchReplaceRule()); renderMatchReplaceView(); });
  $("#mr-revert").addEventListener("click", () => { state.matchReplace = { rules: clone(state.settings.matchReplace || []), inScopeOnly: !!state.settings.matchReplaceInScopeOnly, status: "" }; renderMatchReplaceView(); });
  $("#mr-save").addEventListener("click", async () => {
    const next = clone(state.settings);
    next.matchReplace = mr.rules.map((r) => ({ ...r, pattern: r.pattern || "", replacement: r.replacement || "", comment: r.comment || "" })).filter((r) => String(r.pattern || "").trim() !== "");
    next.matchReplaceInScopeOnly = mr.inScopeOnly;
    try {
      state.settings = await App.SaveSettings(next);
      const status = "Saved " + new Date().toLocaleTimeString();
      state.matchReplace = { rules: clone(state.settings.matchReplace || []), inScopeOnly: !!state.settings.matchReplaceInScopeOnly, status };
      renderMatchReplaceView();
      toast("Match & Replace rules saved", "ok");
    } catch (e) { toast(errorMsg(e), "error"); }
  });
  $("#mr-export").addEventListener("click", async () => {
    try {
      const p = await App.ExportMatchReplaceRules();
      if (p) toast("Match & Replace rules exported: " + p, "ok");
    } catch (e) { if (!/cancel/i.test(errorMsg(e))) toast(errorMsg(e), "error"); }
  });
  $("#mr-import").addEventListener("click", async () => {
    try {
      const res = await App.ImportMatchReplaceRules();
      if (!res || !res.rules) return;
      const status = `Imported ${res.imported} rule(s)` + (res.skipped ? `, skipped ${res.skipped} duplicate(s)` : "");
      state.matchReplace = { rules: clone(res.rules), inScopeOnly: !!res.inScopeOnly, status };
      renderMatchReplaceView();
      toast(`Match & Replace: ${status}`, "ok");
    } catch (e) { if (!/cancel/i.test(errorMsg(e))) toast(errorMsg(e), "error"); }
  });
  root.querySelectorAll(".mr-table tbody tr[data-idx]").forEach((tr) => refreshMRRowValidation(tr));
}

// ===========================================================================
// REPEATER
// ===========================================================================
// R79 P7: Burp names new Repeater tabs with plain numbers ("1", "2", …); the user renames if wanted.
function nextRepeaterTabTitle() {
  const used = new Set((state.repeater.tabs || []).map((t) => String(t.title == null ? "" : t.title).trim()));
  let n = 1;
  while (used.has(String(n))) n++;
  return String(n);
}
function newRepeaterTab(overrides = {}) {
  const id = state.repeater.nextLocalId--;
  const hasTitle = !!(overrides && overrides.title !== undefined && overrides.title !== null);
  return Object.assign({
    id, title: hasTitle ? String(overrides.title) : nextRepeaterTabTitle(), autoTitle: !hasTitle, saved: false, group: "", groupColor: "", notes: "", viewHistory: null,
    request: { scheme: "http", host: "example.com", port: 80, method: "GET", path: "/", headers: [{ name: "Host", value: "example.com" }], bodyText: "", bodyBase64: "", followRedirects: normalizeRedirectMode((state.settings && state.settings.repeaterRedirectMode) || ((state.settings && state.settings.repeaterFollowRedirects) ? "always" : "never")) === "always", redirectMode: normalizeRedirectMode((state.settings && state.settings.repeaterRedirectMode) || ((state.settings && state.settings.repeaterFollowRedirects) ? "always" : "never")) || "never", useCookieJar: !!(state.settings && state.settings.repeaterUseCookieJar), protocol: normalizeProtocol((state.settings && state.settings.httpDefaultProtocol) || "auto"), sni: "" },
    response: null, status: "",
  }, overrides);
}

async function loadRepeaterTabs() {
  if (state.repeater.loading) return;
  state.repeater.loading = true;
  try {
    const list = (await App.ListRepeaterTabs()) || [];
    const tabs = list.map((t, i) => ({ id: t.id, title: t.title || String(i + 1), autoTitle: false, saved: true, group: t.group || "", groupColor: t.groupColor || "", notes: t.notes || "", viewHistory: null, request: normalizeRepeaterRequest(t.request), response: state.repeater.responseByTabId[t.id] || null, status: "" }));
    state.repeater.tabs = tabs;
    if (!tabs.length) state.repeater.tabs = [newRepeaterTab()];
    if (!state.repeater.tabs.some((t) => t.id === state.repeater.activeId)) state.repeater.activeId = state.repeater.tabs[0].id;
    state.repeater.loaded = true;
  } catch (e) { toast(errorMsg(e), "error"); state.repeater.loaded = true; state.repeater.tabs = [newRepeaterTab()]; state.repeater.activeId = state.repeater.tabs[0].id; }
  finally { state.repeater.loading = false; }
}

function normalizeRepeaterRequest(r) {
  r = r || {};
  const scheme = r.scheme === "https" ? "https" : "http";
  return {
    scheme, host: r.host || "example.com", port: r.port || defaultPort(scheme), method: r.method || "GET", path: r.path || "/",
    headers: Array.isArray(r.headers) ? r.headers : [], bodyText: r.bodyText || "", bodyBase64: r.bodyBase64 || "",
    followRedirects: normalizeRedirectMode(r.redirectMode || (r.followRedirects ? "always" : "never")) === "always", redirectMode: normalizeRedirectMode(r.redirectMode || (r.followRedirects ? "always" : "never")) || "never", useCookieJar: !!r.useCookieJar,
    protocol: normalizeProtocol(r.protocol), sni: r.sni || "",
    settings: r.settings || null,
  };
}

function activeRepeaterTab() {
  return state.repeater.tabs.find((t) => t.id === state.repeater.activeId) || state.repeater.tabs[0];
}

// Snapshot the current Repeater draft/response as a flow-like object for Send to Intruder /
// Comparer (uses the response being viewed if it is a history entry).
function repeaterSendFlow(req, resp) {
  const scheme = req.scheme === "https" ? "https" : "http";
  const port = req.port || defaultPort(scheme);
  const hostPart = (scheme === "https" && port === 443) || (scheme === "http" && port === 80) ? req.host : req.host + ":" + port;
  const path = req.path || "/";
  return {
    id: resp && resp.id ? resp.id : 0,
    scheme, host: req.host || "", port, method: req.method || "GET", path,
    url: resp && resp.url ? resp.url : scheme + "://" + hostPart + path,
    request: { headers: requestHeadersWithHost(req.headers, req.host, req.port, req.scheme), bodyText: req.bodyText || "" },
    httpVersion: protocolHttpVersion(req.protocol), protocol: normalizeProtocol(req.protocol),
    response: resp && resp.response ? resp.response : null,
    hasResponse: !!(resp && resp.hasResponse),
    status: resp && resp.status ? resp.status : 0,
    mime: resp && resp.mime ? resp.mime : "",
  };
}

// R79 P5: Burp's Repeater keeps a per-tab history of past requests/responses — the ‹ ▾ › controls
// and the numbered list behind the ▾. Entries carry the request draft that was sent and the
// response flow it produced; they are stored in the project DB per tab (capped at 50).
const REPEATER_HISTORY_CAP = 50;
const REPEATER_HISTORY_LABEL = 12;

function repeaterHistoryUrl(req, flow) {
  const r = req || {};
  const scheme = r.scheme === "https" ? "https" : "http";
  const port = parseInt(r.port, 10) || defaultPort(scheme);
  const hostPart = (scheme === "https" && port === 443) || (scheme === "http" && port === 80) ? r.host : r.host + ":" + port;
  if (flow && flow.url) return flow.url;
  return `${scheme}://${hostPart}${r.path || "/"}`;
}

async function loadRepeaterHistory(tab) {
  const r = state.repeater;
  r.historyByTabId = r.historyByTabId || {};
  r.historyLoaded = r.historyLoaded || {};
  if (!tab || !tab.saved || r.historyLoaded[tab.id]) return;
  r.historyLoaded[tab.id] = true;
  try {
    const list = (await App.ListRepeaterHistory(tab.id)) || [];
    r.historyByTabId[tab.id] = list.map((e) => ({ id: e.id, flow: e.flow, at: e.at, request: e.request, url: e.url }));
  } catch (_) {
    r.historyByTabId[tab.id] = r.historyByTabId[tab.id] || [];
  }
  const cur = activeRepeaterTab();
  if (state.tab === "repeater" && cur && cur.id === tab.id) renderRepeaterView();
}

// recordRepeaterHistory appends one send to the tab's history: in memory for the current view and
// in the project DB so the list survives a reload.
async function recordRepeaterHistory(tab, reqSnapshot, flow) {
  const r = state.repeater;
  const hist = r.historyByTabId[tab.id] || (r.historyByTabId[tab.id] = []);
  const req = clone(reqSnapshot || tab.request || {});
  const entry = { flow, at: Date.now(), request: req, url: repeaterHistoryUrl(req, flow) };
  hist.push(entry);
  while (hist.length > REPEATER_HISTORY_CAP) hist.shift();
  if (tab.viewHistory != null) tab.viewHistory = Math.min(Number(tab.viewHistory), hist.length - 1);
  if (tab.saved) {
    try {
      const saved = await App.AddRepeaterHistory({ id: 0, tabId: tab.id, at: entry.at, url: entry.url, request: entry.request, flow: entry.flow });
      if (saved && saved.id) entry.id = saved.id;
    } catch (_) { /* the in-memory entry still serves this session */ }
  }
  return entry;
}

// viewRepeaterHistoryEntry shows one stored entry: its request goes back into the editor and its
// response into the response pane. Sending again appends a new entry.
function viewRepeaterHistoryEntry(tab, i) {
  const hist = state.repeater.historyByTabId[tab.id] || [];
  const e = hist[i];
  if (!e) return;
  if (e.request) tab.request = normalizeRepeaterRequest(clone(e.request));
  if (e.flow) {
    tab.response = e.flow;
    tab.status = `${e.flow.status || "error"} ${statusText(e.flow.status || 0)} · ${e.flow.durationMs || 0} ms${e.flow.error ? " · " + e.flow.error : ""}`;
  }
  tab.viewHistory = i >= hist.length - 1 ? null : i;
  renderRepeaterView();
}

// Clicking outside (or Escape) closes the Repeater dropdowns. Bound once per session.
function bindRepeaterDropdownDismiss() {
  if (state.repeater.ddDocBound) return;
  state.repeater.ddDocBound = true;
  const closeBoth = () => {
    for (const [dd, btn] of [["#rp-send-dropdown", "#rp-send-menu"], ["#rp-hist-dropdown", "#rp-hist-menu"]]) {
      const el = $(dd);
      if (el && !el.hidden) el.hidden = true;
      const b = $(btn);
      if (b) b.setAttribute("aria-expanded", "false");
    }
  };
  document.addEventListener("click", closeBoth);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeBoth(); });
}

// R79 P8 — Burp's per-tab "Repeater settings for this tab". A tab with its own set keeps it; a tab
// without one inherits the global defaults (Settings → Tools → Repeater). "Restore global defaults"
// clears the tab's set again.
function rpBool(v, def) { return v === null || v === undefined ? def : !!v; }

function rpGlobalSettings() {
  const s = state.settings || {};
  return {
    updateContentLength: rpBool(s.repeaterUpdateContentLength, true),
    unpackCompressed: rpBool(s.repeaterUnpackCompressed, true),
    processCookiesInRedirects: rpBool(s.repeaterProcessCookiesInRedirects, true),
    normalizeLineEndings: rpBool(s.repeaterNormalizeLineEndings, true),
    http1ConnectionReuse: rpBool(s.repeaterHttp1ConnectionReuse, true),
    http2ConnectionReuse: rpBool(s.repeaterHttp2ConnectionReuse, true),
  };
}

function rpEffectiveSettings(tab) {
  const req = (tab && tab.request) || {};
  const base = rpGlobalSettings();
  return req.settings ? Object.assign(base, req.settings) : base;
}

function rpRedirectModeLabel(mode) {
  const m = normalizeRedirectMode(mode) || "never";
  return { never: "Never", onsite: "On-site only", inscope: "In-scope only", always: "Always" }[m] || "Never";
}

function rpRow(set, key, label, id) {
  const on = !!set[key];
  return `<button type="button" role="menuitemcheckbox" data-rp-set="${key}" id="${id}" data-on="${on ? "true" : "false"}" title="${esc(label)} — right-click for tab settings, applied to this tab only"><span class="rp-dd-check" aria-hidden="true">${on ? "✓" : ""}</span>${esc(label)}</button>`;
}

function renderRepeaterView() {
  const view = $("#view");
  if (!view) return;
  if (!state.repeater.loaded) {
    view.innerHTML = `<div class="empty">Loading Repeater tabs…</div>`;
    loadRepeaterTabs().then(() => { if (state.tab === "repeater") renderRepeaterView(); });
    return;
  }
  const tab = activeRepeaterTab();
  if (!tab) return;
  const req = tab.request;
  const resp = tab.response;
  if (tab.saved) loadRepeaterHistory(tab);
  const hist = state.repeater.historyByTabId[tab.id] || [];
  const histCurIdx = tab.viewHistory == null ? hist.length - 1 : Math.min(Number(tab.viewHistory), hist.length - 1);
  const histPrevOff = !(hist.length && histCurIdx > 0);
  const histNextOff = !(hist.length && histCurIdx < hist.length - 1);
  const histItems = hist.map((h, i) => ({ h, i })).reverse().map(({ h, i }) => `<button type="button" role="menuitem" class="rp-dd-item ${i === histCurIdx ? "active" : ""}" data-hist="${i}" title="${esc(h.url || "")}">${i + 1}. ${esc(h.url || (h.flow && h.flow.url) || "")}</button>`).join("");
  const sendMode = state.repeater.sendMode || "tab";
  const rpSet = rpEffectiveSettings(tab);
  const rpRedirectMode = normalizeRedirectMode(req.redirectMode || (req.followRedirects ? "always" : "never")) || "never";
  const groupReady = !!(tab.group || "").trim() && !state.repeater.busy;
  const viewResp = tab.viewHistory != null && hist[tab.viewHistory] ? hist[tab.viewHistory].flow : resp;
  const diffCtx = repeaterDiffContext(tab);
  const diffEnabled = !!(diffCtx && diffCtx.cur && ((diffCtx.prev && diffCtx.prev !== diffCtx.cur) || (diffCtx.first && diffCtx.first !== diffCtx.cur)));
  view.innerHTML = `
    <div class="repeater-tabs" id="repeater-tabs"></div>
    <div class="repeater-target rp-primary" id="rp-toolbar">
      <span class="rp-send-split" id="rp-send-split">
        <button type="button" class="btn primary rp-send" id="rp-send" title="Send the request (Ctrl+Space)">Send</button>
        <button type="button" class="btn primary rp-send-caret" id="rp-send-menu" title="Group send options" aria-haspopup="menu" aria-expanded="false">▾</button>
        <div class="rp-dropdown" id="rp-send-dropdown" role="menu" hidden>
          <div class="rp-dd-head"><span class="rp-dd-q" aria-hidden="true">?</span> Group send options</div>
          <div class="rp-dd-sep"></div>
          <button type="button" role="menuitemradio" data-send-mode="tab" id="rp-send-current" aria-checked="${sendMode === "tab" ? "true" : "false"}">Send (current tab)<span class="rp-dd-keys">Ctrl+Space</span></button>
          <button type="button" role="menuitemradio" data-send-mode="seq-conn" id="rp-send-group-single" aria-checked="${sendMode === "seq-conn" ? "true" : "false"}" ${groupReady ? "" : "disabled"}>Send group in sequence (single connection)</button>
          <button type="button" role="menuitemradio" data-send-mode="seq-sep" id="rp-send-group-seq" aria-checked="${sendMode === "seq-sep" ? "true" : "false"}" ${groupReady ? "" : "disabled"}>Send group in sequence (separate connections)</button>
          <button type="button" role="menuitemradio" data-send-mode="par" id="rp-send-group-par" aria-checked="${sendMode === "par" ? "true" : "false"}" ${groupReady ? "" : "disabled"}>Send group in parallel (single-packet attack)</button>
          <div class="rp-dd-sep"></div>
          <div class="rp-dd-sethead" id="rp-set-head"><span class="rp-dd-gear" aria-hidden="true">⚙</span> Repeater settings for this tab<button type="button" class="rp-dd-restore" id="rp-set-restore" title="Put this tab back on the global Repeater defaults (Settings → Tools → Repeater)">Restore global defaults</button></div>
          ${rpRow(rpSet, "updateContentLength", "Update Content-Length", "rp-set-update-cl")}
          ${rpRow(rpSet, "unpackCompressed", "Unpack compressed responses", "rp-set-unpack")}
          <button type="button" role="menuitem" data-rp-set="redirects" id="rp-set-redirects" title="Follow redirects: Never / On-site only / In-scope only / Always"><span class="rp-dd-check" aria-hidden="true">${rpRedirectMode === "never" ? "" : "✓"}</span>Follow redirects<span class="rp-dd-hint">${esc(rpRedirectModeLabel(rpRedirectMode))}</span><span class="rp-dd-arrow" aria-hidden="true">▸</span></button>
          ${rpRow(rpSet, "processCookiesInRedirects", "Process cookies in redirects", "rp-set-cookies-redirects")}
          ${rpRow(rpSet, "normalizeLineEndings", "Normalize HTTP/1 line endings", "rp-set-normalize-eol")}
          ${rpRow(rpSet, "http1ConnectionReuse", "Enable HTTP/1 connection reuse", "rp-set-http1-reuse")}
          ${rpRow(rpSet, "http2ConnectionReuse", "Enable HTTP/2 connection reuse", "rp-set-http2-reuse")}
        </div>
      </span>
      <button type="button" class="btn sm" id="rp-cancel" title="Cancel the in-flight Repeater request(s)" disabled>Cancel</button>
      <span class="rp-hist" id="rp-hist">
        <button type="button" class="btn sm rp-hist-btn" id="rp-hist-prev" title="Older request (history)" ${histPrevOff ? "disabled" : ""}>‹</button>
        <button type="button" class="btn sm rp-hist-btn rp-hist-menu-btn" id="rp-hist-menu" title="Repeater request history" aria-haspopup="menu" aria-expanded="false" ${hist.length ? "" : "disabled"}>▾</button>
        <button type="button" class="btn sm rp-hist-btn" id="rp-hist-next" title="Newer request (history)" ${histNextOff ? "disabled" : ""}>›</button>
        <div class="rp-dropdown rp-hist-dropdown" id="rp-hist-dropdown" role="menu" hidden>${histItems}</div>
      </span>
      <span class="sep"></span>
      <span class="rp-target-label">Target:</span>
      <select id="rp-scheme" title="Scheme"><option value="http">http</option><option value="https">https</option></select>
      <input type="text" id="rp-host" value="${esc(req.host || "")}" placeholder="host" style="width:210px" spellcheck="false" title="Target host">
      <span class="rp-colon">:</span>
      <input type="number" id="rp-port" value="${req.port || 80}" min="1" max="65535" style="width:68px" title="Target port">
      <label class="inline" title="HTTP protocol sent to the server: Auto negotiates HTTP/2 via TLS ALPN (falls back to HTTP/1.1); HTTP/2 forces ALPN h2 for https:// or h2c prior knowledge for http://; HTTP/1.1 forces HTTP/1.1.">Protocol <select id="rp-protocol"><option value="auto">Auto</option><option value="http1.1">HTTP/1.1</option><option value="http2">HTTP/2</option></select></label>
      <span class="spacer"></span>
      <span class="inline-status small muted" id="rp-status">${esc(tab.status || "")}</span>
      ${repeaterRedirectFollow(tab, viewResp) ? '<button type="button" class="btn sm rp-redirect-btn" id="rp-follow-redirect" title="Follow this redirect response to its Location target (manual step)">Follow redirection</button>' : ""}
      <button type="button" class="btn sm" id="rp-diff-open" title="Show differences between the current response and an earlier response from this tab's history (first / previous response)" ${diffEnabled ? "" : "disabled"}>Diff…</button>
    </div>
      <details class="rp-tools" id="rp-tools" open>
        <summary title="Tab tools: options and notes"><span class="rp-tools-title">Tab tools</span><span class="muted small">options · notes</span></summary>
        <div class="rp-tools-row">
          <label class="inline" title="Repeater redirect handling: Never / On-site only (same domain) / In-scope only (project scope) / Always — Burp-style redirect modes"><span>Redirects</span> <select id="rp-redirect-mode"><option value="never">Never</option><option value="onsite">On-site only</option><option value="inscope">In-scope only</option><option value="always">Always</option></select><input type="checkbox" id="rp-follow" ${req.followRedirects ? "checked" : ""} hidden></label>
          <label class="inline" title="Use the project cookie jar for Repeater sends"><input type="checkbox" id="rp-cookiejar" ${req.useCookieJar ? "checked" : ""}> Use cookie jar</label>
          <button type="button" class="btn sm" id="rp-cookie-jar-open" title="Open the project cookie jar: view, add, edit, remove or clear cookies">Cookies…</button>
          <label class="inline" title="TLS SNI override (also used as the certificate hostname) for HTTPS sends — leave empty to use the target host"><span>SNI override</span> <input type="text" id="rp-sni" value="${esc(req.sni || "")}" placeholder="default: target host" style="width:158px" spellcheck="false" autocomplete="off"></label>
          <button type="button" class="btn sm" id="rp-duplicate" title="Duplicate this tab (request, group and notes)">Duplicate</button>
          <button type="button" class="btn sm" id="rp-close-others" title="Close all Repeater tabs except this one">Close others</button>
          <button type="button" class="btn sm" id="rp-reopen-closed" title="Reopen the last closed Repeater tab (request, group and notes)" ${(state.repeater.closedTabs || []).length ? "" : "disabled"}>Reopen closed${(state.repeater.closedTabs || []).length ? ` (${state.repeater.closedTabs.length})` : ""}</button>
          <span class="sep"></span>
          <label>Notes <input type="text" id="rp-notes" value="${esc(tab.notes || "")}" placeholder="tab notes…" style="width:150px" spellcheck="false"></label>
        </div>
      </details>
    <div class="repeater-body">
      <div class="repeater-main" id="rp-main">
        <div class="msg-grid" id="rp-grid"></div>
        <div id="rp-inspector-slot" class="rp-insp-slot"></div>
      </div>
    </div>`;
    renderRepeaterTabsBar();
  $("#rp-scheme").value = req.scheme;
  $("#rp-protocol").value = normalizeProtocol(req.protocol);
  bindRepeaterTarget(req, tab);
  const grid = $("#rp-grid");
  const reqEditor = new MessageEditor(grid, {
    kind: "request", title: "Request", editable: true, draft: draftFromRequest(req),
    onSelect: (s) => noteRepeaterSelection(tab, s),
    onChange: (d) => {
      const r = tab.request;
      r.method = d.method; r.path = d.path; r.headers = d.headers; r.bodyText = d.bodyText;
      r.bodyBase64 = d.bodyBase64 || "";
      if (d.host && d.host !== r.host) { r.host = d.host; const hi = $("#rp-host"); if (hi && hi.value !== d.host) hi.value = d.host; }
      if (d.port && Number(d.port) !== Number(r.port)) { r.port = Number(d.port); const pi = $("#rp-port"); if (pi && pi.value !== String(d.port)) pi.value = String(d.port); }
      if (d.httpVersion && d.httpVersion !== protocolHttpVersion(r.protocol)) {
        const p = protocolFromVersion(d.httpVersion);
        if (p !== r.protocol) { r.protocol = p; const ps = $("#rp-protocol"); if (ps) ps.value = p; }
      }
    },
  });
  const respEditor = new MessageEditor(grid, { kind: "response", title: viewResp !== resp ? "Response (history)" : "Response", editable: false, onSelect: (s) => noteRepeaterSelection(tab, s), draft: viewResp ? draftFromFlowResponse(viewResp) : { kind: "response", empty: true } });
  state.repeaterEditors = { req: reqEditor, resp: respEditor };
  if (state.repeater.selection && state.repeater.selection.tabId !== tab.id) state.repeater.selection = null;
  renderRepeaterInspector();
  // Send split button: the caret opens Burp's "Group send options"; Send runs the mode picked
  // there (Send (current tab) unless a group mode is selected).
  const runRepeaterSend = () => {
    const mode = state.repeater.sendMode || "tab";
    if (mode === "seq-conn") return sendRepeaterGroupSingle();
    if (mode === "seq-sep") return sendRepeaterGroup(false);
    if (mode === "par") return sendRepeaterGroup(true);
    return sendCurrentRepeater();
  };
  $("#rp-send").addEventListener("click", () => runRepeaterSend());
  const sendMenuBtn = $("#rp-send-menu"), sendDropdown = $("#rp-send-dropdown");
  const closeSendDropdown = () => { if (sendDropdown) sendDropdown.hidden = true; if (sendMenuBtn) sendMenuBtn.setAttribute("aria-expanded", "false"); const sub = $("#ctx-menu-sub"); if (sub) sub.hidden = true; };
  if (sendMenuBtn && sendDropdown) {
    sendMenuBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const willOpen = sendDropdown.hidden;
      if (histDropdown) histDropdown.hidden = true;
      sendDropdown.hidden = !willOpen;
      sendMenuBtn.setAttribute("aria-expanded", String(willOpen));
    });
    sendDropdown.querySelectorAll("button[data-send-mode]").forEach((b) => b.addEventListener("click", (e) => {
      e.stopPropagation();
      state.repeater.sendMode = b.dataset.sendMode || "tab";
      sendDropdown.querySelectorAll("button[data-send-mode]").forEach((x) => x.setAttribute("aria-checked", String(x === b)));
      closeSendDropdown();
      runRepeaterSend();
    }));
    // R79 P8 — "Repeater settings for this tab": clicking a row writes the whole set onto the tab
    // (request.settings) so it stops inheriting the global defaults; the menu stays open, like
    // Burp's, so several toggles can be flipped in one visit.
    const syncRpSettingsUi = () => {
      const set = rpEffectiveSettings(tab);
      sendDropdown.querySelectorAll("button[data-rp-set]").forEach((b) => {
        const key = b.dataset.rpSet;
        const chk = b.querySelector(".rp-dd-check");
        if (key === "redirects") {
          const m = normalizeRedirectMode(tab.request.redirectMode || (tab.request.followRedirects ? "always" : "never")) || "never";
          if (chk) chk.textContent = m === "never" ? "" : "✓";
          const hint = b.querySelector(".rp-dd-hint");
          if (hint) hint.textContent = rpRedirectModeLabel(m);
          return;
        }
        const on = !!set[key];
        b.dataset.on = String(on);
        if (chk) chk.textContent = on ? "✓" : "";
      });
      const restore = $("#rp-set-restore");
      if (restore) restore.disabled = !tab.request.settings;
    };
    sendDropdown.querySelectorAll("button[data-rp-set]").forEach((b) => b.addEventListener("click", async (e) => {
      e.stopPropagation();
      const key = b.dataset.rpSet;
      if (key === "redirects") {
        const cur = normalizeRedirectMode(tab.request.redirectMode || (tab.request.followRedirects ? "always" : "never")) || "never";
        const sub = openCtxSubmenu(b, ["never", "onsite", "inscope", "always"].map((m) => ({ act: "rp-redirect:" + m, label: rpRedirectModeLabel(m), checked: cur === m })));
        if (!sub) return;
        sub.querySelectorAll("button[data-sub-act]").forEach((sb) => sb.addEventListener("click", async (ev) => {
          ev.stopPropagation();
          const m = String(sb.dataset.subAct || "").replace("rp-redirect:", "");
          tab.request.redirectMode = m;
          tab.request.followRedirects = m === "always";
          await persistRepeaterTab(tab);
          sub.hidden = true;
          const sel = $("#rp-redirect-mode"); if (sel) sel.value = m;
          syncRpSettingsUi();
        }));
        return;
      }
      const cur = rpEffectiveSettings(tab);
      tab.request.settings = Object.assign({}, cur, { [key]: !cur[key] });
      await persistRepeaterTab(tab);
      syncRpSettingsUi();
    }));
    const restoreBtn = $("#rp-set-restore");
    if (restoreBtn) restoreBtn.addEventListener("click", async (e) => {
      e.stopPropagation();
      tab.request.settings = null;
      const gs = state.settings || {};
      const gm = normalizeRedirectMode(gs.repeaterRedirectMode || (gs.repeaterFollowRedirects ? "always" : "never")) || "never";
      tab.request.redirectMode = gm;
      tab.request.followRedirects = gm === "always";
      tab.request.useCookieJar = !!gs.repeaterUseCookieJar;
      await persistRepeaterTab(tab);
      const sel = $("#rp-redirect-mode"); if (sel) sel.value = gm;
      const cj = $("#rp-cookiejar"); if (cj) cj.checked = !!gs.repeaterUseCookieJar;
      syncRpSettingsUi();
      toast("Repeater settings restored to the global defaults", "ok");
    });
    syncRpSettingsUi();
  }
  const rpFollowBtn = $("#rp-follow-redirect");
  if (rpFollowBtn) rpFollowBtn.addEventListener("click", () => { followRepeaterRedirection(tab, viewResp); });
  const rpDiffBtn = $("#rp-diff-open");
  if (rpDiffBtn) rpDiffBtn.addEventListener("click", () => openRepeaterDiff(tab, "prev"));
  $("#rp-cancel").addEventListener("click", () => cancelRepeaterSend());
  const notesInput = $("#rp-notes");
  notesInput.addEventListener("input", (e) => { tab.notes = e.target.value; const full = $("#rp-notes-full"); if (full && full.value !== tab.notes) full.value = tab.notes; });
  notesInput.addEventListener("change", async () => { if (tab.saved) await persistRepeaterTab(tab); });
  // History: ‹ ▾ › over the tab's stored request/response pairs (Burp's numbered history list).
  const histMenuBtn = $("#rp-hist-menu"), histDropdown = $("#rp-hist-dropdown");
  const closeHistDropdown = () => { if (histDropdown) histDropdown.hidden = true; if (histMenuBtn) histMenuBtn.setAttribute("aria-expanded", "false"); };
  if (histMenuBtn && histDropdown) {
    histMenuBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const willOpen = histDropdown.hidden;
      if (sendDropdown) sendDropdown.hidden = true;
      histDropdown.hidden = !willOpen;
      histMenuBtn.setAttribute("aria-expanded", String(willOpen));
    });
    histDropdown.querySelectorAll("button[data-hist]").forEach((b) => b.addEventListener("click", (e) => {
      e.stopPropagation();
      closeHistDropdown();
      viewRepeaterHistoryEntry(tab, Number(b.dataset.hist));
    }));
  }
  const rpHistStep = (dir) => viewRepeaterHistoryEntry(tab, histCurIdx + dir);
  const rpPrev = $("#rp-hist-prev"); if (rpPrev) rpPrev.addEventListener("click", () => rpHistStep(-1));
  const rpNext = $("#rp-hist-next"); if (rpNext) rpNext.addEventListener("click", () => rpHistStep(1));
  $("#rp-duplicate").addEventListener("click", () => duplicateRepeaterTab(tab));
  $("#rp-close-others").addEventListener("click", () => closeOtherRepeaterTabs(tab.id));
  const reopenBtn = $("#rp-reopen-closed");
  if (reopenBtn) reopenBtn.addEventListener("click", () => reopenClosedRepeaterTab());
  bindRepeaterDropdownDismiss();
  updateRepeaterBusyUI();
  updateRepeaterBusyUI();
}

// R79 P7: Burp-style tab-group colours — pastel chips with a darker badge/foreground, picked in the
// Edit group dialog and stored on the tab (RepeaterTab.groupColor). Empty means "derive from the
// group name" so a group created from the context menu still gets a stable colour.
const GROUP_COLORS = [
  { id: "green", bg: "#d7f5e0", bd: "#8ed6a8", fg: "#14532d" },
  { id: "blue", bg: "#dbeafe", bd: "#a5c8f7", fg: "#1e40af" },
  { id: "purple", bg: "#ede9fe", bd: "#c4b5fd", fg: "#4c1d95" },
  { id: "pink", bg: "#fce7f3", bd: "#f6b7d6", fg: "#9d174d" },
  { id: "orange", bg: "#ffedd5", bd: "#fdba74", fg: "#9a3412" },
  { id: "yellow", bg: "#fef9c3", bd: "#fde68a", fg: "#854d0e" },
  { id: "teal", bg: "#ccfbf1", bd: "#5eead4", fg: "#115e59" },
  { id: "red", bg: "#fee2e2", bd: "#fca5a5", fg: "#991b1b" },
  { id: "slate", bg: "#e5e7eb", bd: "#cbd5e1", fg: "#334155" },
];
function groupColorEntry(group, color) {
  const g = String(group || "").trim();
  if (!g) return null;
  const explicit = String(color || "").trim();
  if (explicit) {
    const hit = GROUP_COLORS.find((c) => c.bg.toLowerCase() === explicit.toLowerCase());
    if (hit) return hit;
    return { id: "custom", bg: explicit, bd: "rgba(0,0,0,.22)", fg: "#2f2117" };
  }
  let h = 0; for (const ch of g) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return GROUP_COLORS[h % GROUP_COLORS.length];
}
function groupColor(group, color) {
  const e = groupColorEntry(group, color);
  return e ? e.bg : "";
}
// The colour stored on any tab of the group (all members share it), or "" when none was picked.
function repeaterGroupColor(name) {
  const g = String(name || "").trim();
  if (!g) return "";
  const t = state.repeater.tabs.find((x) => String(x.group || "").trim() === g && String(x.groupColor || "").trim());
  return t ? String(t.groupColor).trim() : "";
}
function tabGroupEntry(t) {
  if (!t || !String(t.group || "").trim()) return null;
  return groupColorEntry(t.group, t.groupColor || repeaterGroupColor(t.group));
}

function renderRepeaterTabsBar() {
  const bar = $("#repeater-tabs");
  if (!bar) return;
  const r = state.repeater;
  const tabs = r.tabs || [];
  const collapsed = r.collapsedGroups || (r.collapsedGroups = []);
  const groupCounts = {};
  tabs.forEach((t) => { const g = String(t.group || "").trim(); if (g) groupCounts[g] = (groupCounts[g] || 0) + 1; });
  const emitted = new Set();
  let html = "";
  for (const t of tabs) {
    const g = String(t.group || "").trim();
    const col = g ? tabGroupEntry(t) : null;
    const vars = col ? `--g-bg:${col.bg};--g-bd:${col.bd};--g-fg:${col.fg}` : "";
    // Burp shows one coloured chip per group, in front of its tabs: icon, name, member count, caret.
    if (g && !emitted.has(g)) {
      emitted.add(g);
      const off = collapsed.includes(g);
      html += `<div class="rtab-group-chip ${off ? "collapsed" : ""}" data-group="${esc(g)}" style="${vars}" title="Group ${esc(g)} — click to edit the group"><span class="rtgc-icon" aria-hidden="true">▦</span><span class="rtgc-name">${esc(g)}</span><span class="rtgc-count">${groupCounts[g]}</span><button type="button" class="rtgc-caret" data-group-toggle="${esc(g)}" title="${off ? "Show" : "Hide"} the tabs in this group" aria-label="Toggle group">${off ? "▸" : "▾"}</button></div>`;
    }
    if (g && collapsed.includes(g)) continue;
    html += `<div class="rtab ${t.id === r.activeId ? "active" : ""} ${g ? "rtab-grouped" : ""}" data-id="${t.id}" ${g ? `style="${vars}"` : ""} title="Double-click to rename${g ? ` · group ${esc(g)}` : ""}">` +
      `${g ? `<span class="rtab-dot" style="background:${col.fg}" title="Group: ${esc(g)}"></span>` : ""}<span class="rtab-title">${esc(t.title || "")}</span><button type="button" class="rtab-close" data-close="${t.id}" title="Close tab">×</button></div>`;
  }
  bar.innerHTML = html + `<button type="button" class="btn sm" id="rtab-add" title="New Repeater tab" aria-label="New Repeater tab">+</button>`;
  bar.querySelectorAll(".rtab").forEach((el) => {
    el.addEventListener("click", async (e) => {
      if (e.target.closest(".rtab-close")) return;
      const id = Number(el.dataset.id);
      // Clicking the tab that is already active is a no-op: re-rendering here replaced the element
      // between the two clicks of a double-click, so the native dblclick (rename) never landed.
      if (state.repeater.activeId === id) return;
      state.repeater.activeId = id;
      renderRepeaterView();
    });
    el.addEventListener("dblclick", async () => {
      const tab = state.repeater.tabs.find((x) => x.id === Number(el.dataset.id));
      if (tab) await renameRepeaterTab(tab);
    });
    el.addEventListener("contextmenu", (e) => { e.preventDefault(); showRepeaterTabContextMenu(e.clientX, e.clientY, Number(el.dataset.id)); });
  });
  bar.querySelectorAll(".rtab-close").forEach((btn) => btn.addEventListener("click", async (e) => {
    e.stopPropagation();
    // R78 C6: one close path — closeRepeaterTabsByIds records the closed-tab snapshot so the tab
    // can be reopened, deletes the saved row and fixes up the active tab.
    await closeRepeaterTabsByIds([Number(btn.dataset.close)]);
  }));
  // Group chip: click = Edit group dialog (name / member checkboxes / colour), caret = collapse.
  bar.querySelectorAll(".rtab-group-chip").forEach((chip) => {
    chip.addEventListener("click", (e) => {
      if (e.target.closest(".rtgc-caret")) return;
      openEditRepeaterGroupModal(chip.dataset.group);
    });
    chip.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      const g = chip.dataset.group;
      const first = state.repeater.tabs.find((t) => String(t.group || "").trim() === g);
      if (first) showRepeaterTabContextMenu(e.clientX, e.clientY, first.id);
    });
  });
  bar.querySelectorAll(".rtgc-caret").forEach((btn) => btn.addEventListener("click", (e) => {
    e.stopPropagation();
    const g = btn.dataset.groupToggle;
    if (!g) return;
    if (!Array.isArray(state.repeater.collapsedGroups)) state.repeater.collapsedGroups = [];
    const at = state.repeater.collapsedGroups.indexOf(g);
    if (at >= 0) state.repeater.collapsedGroups.splice(at, 1); else state.repeater.collapsedGroups.push(g);
    renderRepeaterTabsBar();
  }));
  const addBtn = $("#rtab-add");
  if (addBtn) addBtn.addEventListener("click", () => {
    const t = newRepeaterTab();
    state.repeater.tabs.push(t);
    state.repeater.activeId = t.id;
    renderRepeaterView();
  });
}

async function renameRepeaterTab(tab) {
  const title = await appPrompt({ title: "Rename tab", message: "Enter a new title for this Repeater tab", label: "Tab title", value: tab.title || "", okLabel: "Rename" });
  if (title === null) return;
  const next = String(title).trim().slice(0, 60);
  if (!next || next === String(tab.title || "")) return;
  tab.title = next;
  tab.autoTitle = false;
  await persistRepeaterTab(tab);
  renderRepeaterTabsBar();
}

async function duplicateRepeaterTab(tab) {
  const r = state.repeater;
  if (!tab) return;
  if (tab.id === r.activeId && state.repeaterEditors.req) state.repeaterEditors.req.getDraft();
  const copy = newRepeaterTab({
    title: (String(tab.title || "") + " copy").slice(0, 60), autoTitle: false,
    group: tab.group || "", groupColor: tab.groupColor || "", notes: tab.notes || "",
    request: { ...clone(tab.request), headers: clone(tab.request.headers || []), settings: tab.request.settings ? clone(tab.request.settings) : null },
  });
  const idx = r.tabs.findIndex((t) => t.id === tab.id);
  r.tabs.splice(idx + 1, 0, copy);
  r.activeId = copy.id;
  renderRepeaterView();
  const saved = await persistRepeaterTab(copy);
  if (saved) {
    r.activeId = copy.id;
    renderRepeaterView();
    toast(`Duplicated tab as “${copy.title}”`, "ok");
  }
}

async function closeRepeaterTabsByIds(ids) {
  const r = state.repeater;
  const set = new Set((ids || []).map(Number));
  if (!set.size) return;
  const activeIdx = r.tabs.findIndex((t) => t.id === r.activeId);
  const activeWasClosed = set.has(r.activeId);
  const toClose = r.tabs.filter((t) => set.has(t.id));
  for (const tab of toClose) {
    try { if (tab.saved) await App.DeleteRepeaterTab(tab.id); } catch (_) {}
  }
  // R78 C6: keep a snapshot of what was closed so it can be reopened (newest first, cap 10).
  // A pristine "New tab" (never sent, nothing typed) is not worth remembering.
  for (const tab of toClose) {
    const req = tab.request || {};
    const pristine = !tab.saved && !!tab.autoTitle && !req.bodyText && !req.bodyBase64 && (req.path || "/") === "/"
      && !String(tab.notes || "").trim() && !String(tab.group || "").trim()
      && !(req.headers || []).some((h) => String(h.name || "").toLowerCase() !== "host");
    if (pristine) continue;
    r.closedTabs = r.closedTabs || [];
    r.closedTabs.unshift({ title: tab.title || "", autoTitle: !!tab.autoTitle, group: tab.group || "", groupColor: tab.groupColor || "", notes: tab.notes || "", request: clone(tab.request || {}) });
    while (r.closedTabs.length > 10) r.closedTabs.pop();
  }
  r.tabs = r.tabs.filter((t) => !set.has(t.id));
  if (!r.tabs.length) r.tabs.push(newRepeaterTab());
  if (activeWasClosed || !r.tabs.some((t) => t.id === r.activeId)) r.activeId = r.tabs[Math.min(Math.max(activeIdx, 0), r.tabs.length - 1)].id;
  for (const id of set) { delete r.responseByTabId[id]; delete r.historyByTabId[id]; if (r.historyLoaded) delete r.historyLoaded[id]; }
  renderRepeaterView();
}

// R78 C6: reopen the most recently closed Repeater tab from the in-memory snapshot stack.
async function reopenClosedRepeaterTab() {
  const r = state.repeater;
  const snap = (r.closedTabs || []).shift();
  if (!snap) { toast("No closed Repeater tab to reopen", "error"); renderRepeaterView(); return; }
  await ensureRepeaterLoaded();
  const tab = newRepeaterTab({ title: snap.title || nextRepeaterTabTitle(), autoTitle: !!snap.autoTitle, group: snap.group || "", groupColor: snap.groupColor || "", notes: snap.notes || "", request: normalizeRepeaterRequest(clone(snap.request || {})), saved: false });
  r.tabs.push(tab);
  r.activeId = tab.id;
  await persistRepeaterTab(tab);
  renderRepeaterView();
  toast(`Reopened: ${tab.title}`, "ok");
}

async function closeOtherRepeaterTabs(tabId) {
  const r = state.repeater;
  if (!r.tabs.some((t) => t.id === tabId)) return;
  await closeRepeaterTabsByIds(r.tabs.filter((t) => t.id !== tabId).map((t) => t.id));
  toast("Closed other tabs", "ok");
}

// R79 P7 — Repeater tab context menu as Burp shows it (image_174351): the tab actions, then
// "Add tab to group ▸" whose nested menu is rendered in #ctx-menu-sub (openCtxSubmenu) so it is a
// real nested context menu rather than a clipped panel inside the scrolling #ctx-menu, then
// Reopen closed tab. Request actions live on the message editors (right-click in the request).
function showRepeaterTabContextMenu(x, y, tabId) {
  const menu = $("#ctx-menu");
  if (!menu) return;
  const r = state.repeater;
  const idx = r.tabs.findIndex((t) => t.id === tabId);
  if (idx < 0) return;
  const tab = r.tabs[idx];
  const leftCount = idx;
  const rightCount = r.tabs.length - idx - 1;
  const grp = String(tab.group || "").trim();
  const groups = Array.from(new Set(r.tabs.map((t) => String(t.group || "").trim()).filter(Boolean)));
  const closed = (r.closedTabs || []).length;
  menu.innerHTML = `<button type="button" data-act="rename">Rename tab</button>
    <button type="button" data-act="dup">Duplicate tab</button>
    <button type="button" data-act="close">Close tab</button>
    <button type="button" data-act="others" ${r.tabs.length > 1 ? "" : "disabled"}>Close other tabs</button>
    <button type="button" data-act="left" ${leftCount > 0 ? "" : "disabled"}>Close tabs to the left</button>
    <button type="button" data-act="right" ${rightCount > 0 ? "" : "disabled"}>Close tabs to the right</button>
    <div class="ctx-sep"></div>
    <div class="ctx-row has-sub" id="ctx-tab-group-row">
      <button type="button" id="ctx-tab-group-open" aria-haspopup="menu" aria-expanded="false">Add tab to group<span class="ctx-caret">▸</span></button>
    </div>
    <button type="button" data-act="reopen" ${closed ? "" : "disabled"}>Reopen closed tab</button>`;
  placeCtxMenu(menu, x, y);
  const run = async (act, arg) => {
    const cur = r.tabs.find((t) => t.id === tabId);
    if (!cur) return;
    try {
      if (act === "dup") await duplicateRepeaterTab(cur);
      else if (act === "rename") await renameRepeaterTab(cur);
      else if (act === "close") await closeRepeaterTabsByIds([tabId]);
      else if (act === "others") await closeOtherRepeaterTabs(tabId);
      else if (act === "left") { const k = r.tabs.findIndex((t) => t.id === tabId); if (k > 0) await closeRepeaterTabsByIds(r.tabs.slice(0, k).map((t) => t.id)); }
      else if (act === "right") { const k = r.tabs.findIndex((t) => t.id === tabId); if (k >= 0) await closeRepeaterTabsByIds(r.tabs.slice(k + 1).map((t) => t.id)); }
      else if (act === "reopen") await reopenClosedRepeaterTab();
      else if (act === "set-group") {
        let name = String(arg || "");
        if (name === "__new__") {
          const existing = Array.from(new Set(r.tabs.map((t) => String(t.group || "").trim()).filter(Boolean)));
          const v = await appPrompt({ title: "Set tab group", message: existing.length ? `Existing groups: ${existing.join(", ")}` : "The tab group name (leave empty to ungroup the tab)", label: "Group name", value: String(cur.group || ""), okLabel: "Set group" });
          if (v === null) return;
          name = v.trim();
        }
        if (!name) { toast("Group name cannot be empty", "error"); return; }
        await setRepeaterTabGroup(cur, name);
      }
      else if (act === "edit-group") openEditRepeaterGroupModal(String(cur.group || "").trim());
      else if (act === "ungroup") await setRepeaterTabGroup(cur, "");
      else if (act === "close-group") { const g = String(cur.group || "").trim(); await closeRepeaterTabsByIds(r.tabs.filter((t) => String(t.group || "").trim() === g).map((t) => t.id)); }
    } catch (err) { toast(errorMsg(err), "error"); }
  };
  // Nested "Add tab to group" menu: New tab group…, every group (the tab's own ticked), then the
  // group actions when the tab is in one.
  const groupItems = () => {
    const items = [{ act: "set-group:__new__", label: "New tab group…" }];
    for (const g of groups) items.push({ act: `set-group:${g}`, label: g, checked: g === grp });
    if (grp) items.push({ sep: true }, { act: "edit-group", label: "Edit group…" }, { act: "ungroup", label: "Remove from group" }, { act: "close-group", label: "Close all tabs in group" });
    return items;
  };
  const row = menu.querySelector("#ctx-tab-group-open");
  const openSub = () => {
    const sub = openCtxSubmenu(row, groupItems());
    if (!sub || !row) return;
    row.setAttribute("aria-expanded", "true");
    row.classList.add("sub-open");
    sub.querySelectorAll("button[data-sub-act]").forEach((b) => b.addEventListener("click", async (e) => {
      e.stopPropagation();
      menu.hidden = true;
      closeCtxSubmenu();
      const raw = b.dataset.subAct || "";
      if (raw.startsWith("set-group:")) await run("set-group", raw.slice("set-group:".length));
      else await run(raw, "");
    }));
  };
  if (row) {
    row.addEventListener("mouseenter", openSub);
    row.addEventListener("click", (e) => { e.stopPropagation(); openSub(); });
  }
  // Hovering another top-level item closes the nested menu, like a native menu chain.
  menu.querySelectorAll("button[data-act]").forEach((b) => b.addEventListener("mouseenter", () => { closeCtxSubmenu(); row?.classList.remove("sub-open"); }));
  menu.querySelectorAll("button[data-act]").forEach((b) => b.addEventListener("click", async (e) => {
    e.stopPropagation();
    menu.hidden = true;
    closeCtxSubmenu();
    await run(b.dataset.act, b.dataset.group || "");
  }));
}

// R56 — "Follow redirection": manual one-step follow for a 3xx response that was not auto-followed.
function responseHeaderValue(flow, name) {
  const hs = (flow && flow.response && flow.response.headers) || [];
  const h = hs.find((x) => String(x.name || "").toLowerCase() === String(name || "").toLowerCase());
  return h ? String(h.value || "") : "";
}
function repeaterRedirectFollow(tab, flow) {
  if (!tab || !flow || !flow.hasResponse) return null;
  const st = Number(flow.status || 0);
  if (![301, 302, 303, 307, 308].includes(st)) return null;
  const loc = responseHeaderValue(flow, "location").trim();
  if (!loc) return null;
  const req = tab.request || {};
  const mode = normalizeRedirectMode(req.redirectMode || (req.followRedirects ? "always" : "never")) || "never";
  if (mode === "always") return null;
  return loc;
}
function buildRedirectRequest(req, flow, loc) {
  const from = requestTargetUrl(req);
  const next = new URL(loc, from);
  const st = Number(flow.status || 0);
  const method0 = String(req.method || "GET").toUpperCase();
  const dropBody = st === 303 || ((st === 301 || st === 302) && method0 === "POST");
  const nextScheme = next.protocol === "https:" ? "https" : "http";
  const nextPort = Number(next.port) || defaultPort(nextScheme);
  let headers = clone(req.headers || []);
  headers = setReqHeader(headers, "Host", requestHostHeaderValue(next.hostname, nextPort, nextScheme));
  if (dropBody) {
    headers = setReqHeader(headers, "Content-Length", null);
    if (method0 === "POST") headers = setReqHeader(headers, "Content-Type", null);
  }
  return normalizeRepeaterRequest(Object.assign({}, req, {
    scheme: nextScheme, host: next.hostname, port: nextPort,
    method: dropBody ? "GET" : req.method,
    path: (next.pathname || "/") + (next.search || ""),
    headers, bodyText: dropBody ? "" : (req.bodyText || ""),
  }));
}
async function followRepeaterRedirection(tab, flow) {
  const loc = repeaterRedirectFollow(tab, flow);
  if (!loc) { toast("No unfollowed redirection to follow", "error"); return; }
  let nextReq;
  try { nextReq = buildRedirectRequest(tab.request, flow, loc); } catch (e) { toast("Invalid Location header: " + errorMsg(e), "error"); return; }
  tab.request = nextReq;
  tab.viewHistory = null;
  if (state.tab === "repeater") renderRepeaterView();
  const cur = state.repeater.tabs.find((t) => t.id === tab.id) || tab;
  await sendRepeaterTab(cur, false);
  if (state.tab === "repeater") renderRepeaterView();
}
// ===========================================================================
// R60 — Repeater response diff (Burp: diff icon above the response → against the first response /
// against the previous response). Line-based LCS over the response bodies of the tab's in-session
// response history (state.repeater.historyByTabId).
// ===========================================================================
function repeaterDiffContext(tab) {
  if (!tab) return null;
  const hist = state.repeater.historyByTabId[tab.id] || [];
  if (!hist.length) return { hist, curIdx: -1, cur: null, prev: null, first: null };
  const curIdx = tab.viewHistory != null && hist[tab.viewHistory] ? Number(tab.viewHistory) : hist.length - 1;
  const cur = hist[curIdx] ? hist[curIdx].flow : (tab.response || null);
  return { hist, curIdx, cur, prev: curIdx > 0 ? (hist[curIdx - 1] ? hist[curIdx - 1].flow : null) : null, first: hist[0] ? hist[0].flow : null };
}
function diffBodyOfFlow(flow) {
  try { return String((draftFromFlowResponse(flow) || {}).bodyText || ""); } catch (_) { return ""; }
}
function diffLines(aText, bText) {
  const a = String(aText == null ? "" : aText).replace(/\r\n/g, "\n").split("\n");
  const b = String(bText == null ? "" : bText).replace(/\r\n/g, "\n").split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length, endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const midA = a.slice(start, endA), midB = b.slice(start, endB);
  const out = [];
  for (let i = 0; i < start; i++) out.push({ t: "same", text: a[i], aNo: i + 1, bNo: i + 1 });
  const n = midA.length, m = midB.length;
  let ai = start, bi = start;
  if (n * m <= 4e6 && n > 0 && m > 0) {
    const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) dp[i][j] = midA[i] === midB[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (midA[i] === midB[j]) { out.push({ t: "same", text: midA[i], aNo: ++ai, bNo: ++bi }); i++; j++; }
      else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push({ t: "del", text: midA[i], aNo: ++ai, bNo: null }); i++; }
      else { out.push({ t: "add", text: midB[j], aNo: null, bNo: ++bi }); j++; }
    }
    while (i < n) { out.push({ t: "del", text: midA[i++], aNo: ++ai, bNo: null }); }
    while (j < m) { out.push({ t: "add", text: midB[j++], aNo: null, bNo: ++bi }); }
  } else {
    for (const x of midA) out.push({ t: "del", text: x, aNo: ++ai, bNo: null });
    for (const y of midB) out.push({ t: "add", text: y, aNo: null, bNo: ++bi });
  }
  for (let k = endA; k < a.length; k++) out.push({ t: "same", text: a[k], aNo: ++ai, bNo: ++bi });
  return out;
}
function closeRepeaterDiff() {
  const r = document.getElementById("rp-diff-root");
  if (r) r.remove();
  if (state.repeater && state.repeater._diffKeyHandler) {
    document.removeEventListener("keydown", state.repeater._diffKeyHandler);
    state.repeater._diffKeyHandler = null;
  }
}
function openRepeaterDiff(tab, mode) {
  const ctx = repeaterDiffContext(tab);
  if (!ctx || !ctx.cur || (!ctx.prev && !ctx.first)) { toast("Need at least two responses in this tab's history to diff", "error"); return; }
  const m = mode === "first" ? "first" : "prev";
  const base = m === "first" ? ctx.first : ctx.prev;
  const cur = ctx.cur;
  if (!base || base === cur) { toast("No earlier response to compare against", "error"); return; }
  const baseBody = diffBodyOfFlow(base), curBody = diffBodyOfFlow(cur);
  const ops = diffLines(baseBody, curBody);
  let added = 0, removed = 0, same = 0;
  let rows = "";
  for (const op of ops) {
    if (op.t === "add") added++; else if (op.t === "del") removed++; else same++;
    const cls = op.t === "add" ? "dl-add" : op.t === "del" ? "dl-del" : "dl-same";
    const sign = op.t === "add" ? "+" : op.t === "del" ? "-" : " ";
    rows += `<div class="dl-row ${cls}"><span class="dl-no">${op.aNo == null ? "" : op.aNo}</span><span class="dl-no">${op.bNo == null ? "" : op.bNo}</span><span class="dl-sign">${sign}</span><span class="dl-text">${esc(op.text)}</span></div>`;
  }
  const baseIdx = m === "first" ? 0 : ctx.curIdx - 1;
  const baseTime = ctx.hist[baseIdx] ? fmtTime(ctx.hist[baseIdx].at) : "";
  const curTime = ctx.hist[ctx.curIdx] ? fmtTime(ctx.hist[ctx.curIdx].at) : "";
  closeRepeaterDiff();
  const root = document.createElement("div");
  root.id = "rp-diff-root";
  document.body.appendChild(root);
  root.innerHTML = `<div class="rp-diff-overlay" id="rp-diff-overlay"><div class="rp-diff-modal" role="dialog" aria-modal="true" aria-label="Repeater response diff">
    <div class="rp-diff-head"><b>Response diff</b><span class="pill">${esc(tab.title || "Repeater tab")}</span>
      <label class="inline" title="Choose the baseline response to compare against">Compare against <select id="rp-diff-mode"><option value="prev" ${m === "prev" ? "selected" : ""}>Previous response</option><option value="first" ${m === "first" ? "selected" : ""}>First response</option></select></label>
      <span class="muted small rp-diff-stat" id="rp-diff-stats"><span class="df-add">+${added} added</span> · <span class="df-del">−${removed} removed</span> · ${same} unchanged</span>
      <span class="spacer"></span><button type="button" class="btn sm" id="rp-diff-close" title="Close the diff view (Esc)">Close</button></div>
    <div class="rp-diff-sub" id="rp-diff-sub">Baseline: <b>${m === "first" ? "first response" : "previous response"}</b>${baseTime ? " · " + esc(baseTime) : ""} (status ${esc(String(base.status || "—"))}) → Current${curTime ? " · " + esc(curTime) : ""} (status ${esc(String(cur.status || "—"))}) · comparing response bodies</div>
    ${added || removed ? "" : '<div class="callout rp-diff-identical" style="margin:6px 10px 0">The response bodies are identical — no textual differences.</div>'}
    <div class="rp-diff-body" id="rp-diff-body"><div class="rp-diff-lines">${rows}</div></div>
    <div class="rp-diff-foot"><span class="dl-legend dl-add-legend">+ added in current</span><span class="dl-legend dl-del-legend">− removed from baseline</span><span class="muted small">Line numbers: baseline | current</span></div>
  </div></div>`;
  $("#rp-diff-close").addEventListener("click", closeRepeaterDiff);
  $("#rp-diff-overlay").addEventListener("mousedown", (e) => { if (e.target && e.target.id === "rp-diff-overlay") closeRepeaterDiff(); });
  $("#rp-diff-mode").addEventListener("change", (e) => openRepeaterDiff(tab, e.target.value));
  state.repeater._diffKeyHandler = (e) => { if (e.key === "Escape") closeRepeaterDiff(); };
  document.addEventListener("keydown", state.repeater._diffKeyHandler);
}
// ===========================================================================
// R63 — Cookie jar manager modal (Burp: Sessions → Cookie jar → Open cookie jar). Opened from
// Repeater tab tools "Cookies…" — lists the project jar via App.GetCookieJar and supports
// add/edit (App.SaveCookieJarEntry), delete (App.DeleteCookieJarEntry) and clear (App.ClearCookieJar).
// ===========================================================================
function closeCookieJarModal() {
  const r = document.getElementById("cj-root");
  if (r) r.remove();
  if (state.repeater && state.repeater._cjKey) {
    document.removeEventListener("keydown", state.repeater._cjKey);
    state.repeater._cjKey = null;
  }
}
async function refreshCookieJarModal() {
  try { state.cookieJar = await App.GetCookieJar(); } catch (e) { state.cookieJar = { entries: [], error: errorMsg(e) }; }
  renderCookieJarModal();
}
function openCookieJarModal(editEntry) {
  closeCookieJarModal();
  const root = document.createElement("div");
  root.id = "cj-root";
  document.body.appendChild(root);
  state.cookieJar = state.cookieJar || { entries: [] };
  state.cookieJarEdit = editEntry || null;
  renderCookieJarModal();
  refreshCookieJarModal();
  state.repeater._cjKey = (e) => { if (e.key === "Escape") closeCookieJarModal(); };
  document.addEventListener("keydown", state.repeater._cjKey);
}
function renderCookieJarModal() {
  const root = document.getElementById("cj-root");
  if (!root) return;
  const j = state.cookieJar || { entries: [] };
  const entries = Array.isArray(j.entries) ? j.entries : [];
  const editing = !!state.cookieJarEdit;
  const e = state.cookieJarEdit || { domain: "", path: "/", name: "", value: "", secure: false, httpOnly: false, expires: 0 };
  const rows = entries.map((c, i) => `<tr data-i="${i}" class="${editing && e.domain === c.domain && e.path === c.path && e.name === c.name ? "selected" : ""}">
      <td>${esc(c.domain || "(host only)")}</td><td>${esc(c.path || "/")}</td><td class="mono">${esc(c.name)}</td><td class="mono cj-val" title="${esc(c.value)}">${esc(c.value)}</td>
      <td>${c.secure ? "✓" : ""}</td><td>${c.httpOnly ? "✓" : ""}</td><td class="nowrap">${c.expires ? esc(new Date(c.expires * 1000).toLocaleString()) : "session"}</td>
      <td class="nowrap"><button type="button" class="btn sm cj-edit" data-i="${i}">Edit</button> <button type="button" class="btn sm cj-del" data-i="${i}">Delete</button></td></tr>`).join("");
  root.innerHTML = `<div class="cj-overlay" id="cj-overlay"><div class="cj-modal" role="dialog" aria-modal="true" aria-label="Cookie jar">
    <div class="cj-head"><b>Cookie jar</b><span class="pill" id="cj-count">${entries.length} cookie(s)</span><span class="muted small">Project cookie jar (in-memory for this session) — used by Repeater / Intruder “Use cookie jar”</span><span class="spacer"></span><button type="button" class="btn sm" id="cj-refresh" title="Reload the cookie jar">Refresh</button><button type="button" class="btn sm danger" id="cj-clear" ${entries.length ? "" : "disabled"} title="Remove every cookie from the project jar">Clear jar</button><button type="button" class="btn sm" id="cj-close" title="Close (Esc)">Close</button></div>
    <div class="cj-body">
      <div class="cj-list">${entries.length ? `<div class="table-wrap"><table class="data-table" id="cj-table"><thead><tr><th>Domain</th><th>Path</th><th>Name</th><th>Value</th><th title="Secure">Sec</th><th title="HttpOnly">Http</th><th>Expires</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>` : `<div class="empty" id="cj-empty"><strong>Cookie jar is empty</strong>Send a request with “Use cookie jar” enabled (e.g. Repeater) and Set-Cookie responses appear here. You can also add a cookie manually below.</div>`}</div>
      <div class="cj-form" id="cj-form">
        <div class="cj-form-title">${editing ? "Edit cookie" : "Add cookie"}</div>
        <div class="field-row"><label>Domain <input type="text" id="cj-f-domain" value="${esc(e.domain || "")}" placeholder="example.com or 127.0.0.1" spellcheck="false" style="width:170px"></label><label>Path <input type="text" id="cj-f-path" value="${esc(e.path || "/")}" style="width:70px" spellcheck="false"></label><label>Name <input type="text" id="cj-f-name" value="${esc(e.name || "")}" spellcheck="false" style="width:130px"></label></div>
        <div class="field-row"><label>Value <input type="text" id="cj-f-value" value="${esc(e.value || "")}" spellcheck="false" style="width:360px"></label></div>
        <div class="field-row"><label class="inline"><input type="checkbox" id="cj-f-secure" ${e.secure ? "checked" : ""}> Secure</label><label class="inline"><input type="checkbox" id="cj-f-httponly" ${e.httpOnly ? "checked" : ""}> HttpOnly</label><label>Expires (unix s, blank = session) <input type="text" id="cj-f-expires" value="${e.expires ? e.expires : ""}" style="width:130px" spellcheck="false"></label></div>
        <div class="cj-form-actions"><button type="button" class="btn primary" id="cj-save">${editing ? "Save changes" : "Add cookie"}</button>${editing ? '<button type="button" class="btn" id="cj-cancel-edit">Cancel edit</button>' : ""}<span class="muted small" id="cj-msg"></span></div>
      </div>
    </div>
  </div></div>`;
  const overlay = $("#cj-overlay");
  if (overlay) overlay.addEventListener("mousedown", (ev) => { if (ev.target && ev.target.id === "cj-overlay") closeCookieJarModal(); });
  $("#cj-close").addEventListener("click", closeCookieJarModal);
  $("#cj-refresh").addEventListener("click", () => refreshCookieJarModal());
  $("#cj-clear").addEventListener("click", async () => {
    if (!(await appConfirm({ title: "Clear cookie jar", message: "Remove every cookie from the project cookie jar?", okLabel: "Clear" }))) return;
    try { await App.ClearCookieJar(); state.cookieJarEdit = null; await refreshCookieJarModal(); toast("Cookie jar cleared", "ok"); } catch (err) { toast(errorMsg(err), "error"); }
  });
  root.querySelectorAll(".cj-edit").forEach((b) => b.addEventListener("click", () => {
    const c = entries[Number(b.dataset.i)]; if (!c) return;
    state.cookieJarEdit = { domain: c.domain, path: c.path, name: c.name, value: c.value, secure: !!c.secure, httpOnly: !!c.httpOnly, expires: c.expires || 0 };
    renderCookieJarModal();
  }));
  root.querySelectorAll(".cj-del").forEach((b) => b.addEventListener("click", async () => {
    const c = entries[Number(b.dataset.i)]; if (!c) return;
    try { await App.DeleteCookieJarEntry(c.domain, c.path, c.name); if (state.cookieJarEdit && state.cookieJarEdit.name === c.name && state.cookieJarEdit.path === c.path) state.cookieJarEdit = null; await refreshCookieJarModal(); toast("Cookie deleted: " + c.name, "ok"); } catch (err) { toast(errorMsg(err), "error"); }
  }));
  const cancelEdit = $("#cj-cancel-edit");
  if (cancelEdit) cancelEdit.addEventListener("click", () => { state.cookieJarEdit = null; renderCookieJarModal(); });
  const save = $("#cj-save");
  if (save) save.addEventListener("click", async () => {
    const req = { domain: ($("#cj-f-domain").value || "").trim(), path: ($("#cj-f-path").value || "/").trim() || "/", name: ($("#cj-f-name").value || "").trim(), value: $("#cj-f-value").value || "", secure: $("#cj-f-secure").checked, httpOnly: $("#cj-f-httponly").checked, expires: parseInt($("#cj-f-expires").value, 10) || 0 };
    const msg = $("#cj-msg");
    if (!req.name) { if (msg) msg.textContent = "Name is required"; return; }
    if (!req.domain) { if (msg) msg.textContent = "Domain is required"; return; }
    const old = state.cookieJarEdit;
    try {
      if (old && (old.domain !== req.domain || old.path !== req.path || old.name !== req.name)) await App.DeleteCookieJarEntry(old.domain, old.path, old.name);
      await App.SaveCookieJarEntry(req);
      state.cookieJarEdit = null;
      await refreshCookieJarModal();
      toast("Cookie saved: " + req.name, "ok");
    } catch (err) { if (msg) msg.textContent = errorMsg(err); toast(errorMsg(err), "error"); }
  });
}
function repeaterGroupStats() {
  const map = new Map();
  for (const t of state.repeater.tabs) {
    const g = String(t.group || "").trim();
    if (!g) continue;
    if (!map.has(g)) map.set(g, []);
    map.get(g).push(t);
  }
  return Array.from(map.entries()).sort((a, b) => a[0].localeCompare(b[0]));
}

// setRepeaterTabGroup puts one tab in a group (empty name removes it) — Burp's tab context menu
// "Add to group" / "Remove from group". The Send ▾ menu acts on the active tab's group.
async function setRepeaterTabGroup(tab, name) {
  if (!tab) return;
  const g = String(name || "").trim();
  tab.group = g;
  // Every member of a group shares the group's colour; a new group takes the palette colour for its name.
  tab.groupColor = g ? (repeaterGroupColor(g) || groupColorEntry(g).bg) : "";
  try { await persistRepeaterTab(tab); } catch (e) { toast(errorMsg(e), "error"); }
  renderRepeaterView();
  toast(tab.group ? `Tab “${tab.title}” is in group “${tab.group}”` : `Tab “${tab.title}” removed from its group`, "ok");
}

// R79 P7 — the Edit group dialog's Save: rename the group, set exactly which tabs are in it (the
// checkbox list) and set its colour. Tabs ticked from another group move into this one.
async function saveRepeaterGroup(oldName, newName, tabIds, color) {
  const r = state.repeater;
  oldName = String(oldName || "").trim();
  newName = String(newName || "").trim();
  if (!oldName) return { ok: false, error: "Group not found" };
  if (!newName) return { ok: false, error: "Group name cannot be empty" };
  if (newName.length > 40) newName = newName.slice(0, 40);
  if (newName !== oldName && r.tabs.some((t) => String(t.group || "").trim() === newName)) {
    return { ok: false, error: `A group named “${newName}” already exists` };
  }
  const ids = new Set((tabIds || []).map(Number));
  const col = String(color || "").trim().toLowerCase() || (repeaterGroupColor(oldName) || groupColorEntry(newName).bg).toLowerCase();
  const touched = [];
  for (const t of r.tabs) {
    const inGroup = String(t.group || "").trim() === oldName;
    if (ids.has(t.id)) { t.group = newName; t.groupColor = col; touched.push(t); }
    else if (inGroup) { t.group = ""; t.groupColor = ""; touched.push(t); }
  }
  if (!touched.length) return { ok: false, error: "Pick at least one tab for the group" };
  if (newName !== oldName) {
    const cg = Array.isArray(r.collapsedGroups) ? r.collapsedGroups : [];
    const at = cg.indexOf(oldName);
    if (at >= 0) { cg.splice(at, 1); if (!cg.includes(newName)) cg.push(newName); }
    r.collapsedGroups = cg;
  }
  for (const t of touched) { try { await persistRepeaterTab(t); } catch (e) { toast(errorMsg(e), "error"); } }
  // A group with no tabs left disappears.
  if (Array.isArray(r.collapsedGroups)) r.collapsedGroups = r.collapsedGroups.filter((g) => r.tabs.some((t) => String(t.group || "").trim() === g));
  renderRepeaterView();
  return { ok: true, newName, renamed: newName !== oldName, members: r.tabs.filter((t) => String(t.group || "").trim() === newName).length, color: col };
}

async function renameRepeaterGroup(oldName, newName) {
  oldName = String(oldName || "").trim();
  newName = String(newName || "").trim();
  if (!oldName || !newName) return;
  if (oldName === newName) { toast("Group name unchanged"); return; }
  const members = state.repeater.tabs.filter((t) => String(t.group || "").trim() === oldName).map((t) => t.id);
  if (!members.length) { toast("Group not found", "error"); return; }
  const res = await saveRepeaterGroup(oldName, newName, members, repeaterGroupColor(oldName));
  if (!res.ok) { toast(res.error, "error"); return; }
  toast(`Renamed group “${oldName}” → “${newName}” (${res.members} tab(s))`, "ok");
}

// R79 P7 — Burp's "Edit group" dialog (image_9deb49): group name, a checkbox per Repeater tab
// ("Add tabs to group:" with a Select all link), the pastel colour swatches, Cancel / Save.
function closeEditRepeaterGroupModal() {
  const root = $("#rpg-edit-root");
  if (root) root.remove();
}

function openEditRepeaterGroupModal(groupName) {
  const g = String(groupName || "").trim();
  if (!g) return;
  const r = state.repeater;
  const members = new Set(r.tabs.filter((t) => String(t.group || "").trim() === g).map((t) => t.id));
  const colorNow = String(repeaterGroupColor(g) || groupColorEntry(g).bg).toLowerCase();
  closeEditRepeaterGroupModal();
  const root = document.createElement("div");
  root.id = "rpg-edit-root";
  root.className = "rp-groups-overlay";
  root.innerHTML = `<div class="rp-groups-modal rpg-edit-modal" role="dialog" aria-modal="true" aria-label="Edit group">
      <div class="rp-groups-head"><b id="rpg-edit-title">Edit group</b><span class="spacer"></span><button type="button" class="btn sm" id="rpg-edit-x" title="Close">×</button></div>
      <div class="rp-groups-body">
        <div class="rpg-edit-field"><label for="rpg-edit-name">Group name:</label><input type="text" id="rpg-edit-name" class="rpg-edit-name-input" value="${esc(g)}" maxlength="40" autocomplete="off" spellcheck="false"></div>
        <div class="rpg-edit-tabshead"><span>Add tabs to group:</span><span class="spacer"></span><button type="button" class="rpg-edit-selectall" id="rpg-edit-selectall">Select all</button></div>
        <div class="rpg-edit-list" id="rpg-edit-list" role="group" aria-label="Tabs">
          ${r.tabs.map((t) => `<label class="rpg-edit-row"><input type="checkbox" class="rpg-edit-cb" data-tab="${t.id}" ${members.has(t.id) ? "checked" : ""}><span class="rpg-edit-tabtitle">${esc(t.title || "")}</span></label>`).join("")}
        </div>
        <div class="rpg-edit-colors" id="rpg-edit-colors" role="radiogroup" aria-label="Group colour">
          ${GROUP_COLORS.map((c) => `<button type="button" class="rpg-swatch ${c.bg.toLowerCase() === colorNow ? "on" : ""}" data-color="${c.bg}" style="background:${c.bg};border-color:${c.bd}" title="${c.id}" aria-label="${c.id}" aria-pressed="${c.bg.toLowerCase() === colorNow ? "true" : "false"}"></button>`).join("")}
        </div>
      </div>
      <div class="rpg-edit-foot"><button type="button" class="btn" id="rpg-edit-cancel">Cancel</button><button type="button" class="btn primary" id="rpg-edit-save">Save</button></div>
    </div>`;
  document.body.appendChild(root);
  const nameEl = $("#rpg-edit-name");
  if (nameEl) { nameEl.focus(); nameEl.select(); }
  let picked = colorNow;
  root.querySelectorAll(".rpg-swatch").forEach((sw) => sw.addEventListener("click", () => {
    picked = String(sw.dataset.color || "").toLowerCase();
    root.querySelectorAll(".rpg-swatch").forEach((x) => { const on = x === sw; x.classList.toggle("on", on); x.setAttribute("aria-pressed", on ? "true" : "false"); });
  }));
  const selectAll = $("#rpg-edit-selectall");
  if (selectAll) selectAll.addEventListener("click", () => {
    const boxes = Array.from(root.querySelectorAll(".rpg-edit-cb"));
    const allOn = boxes.every((b) => b.checked);
    boxes.forEach((b) => { b.checked = !allOn; });
    selectAll.textContent = allOn ? "Select all" : "Select none";
  });
  root.querySelectorAll(".rpg-edit-cb").forEach((cb) => cb.addEventListener("change", () => {
    const boxes = Array.from(root.querySelectorAll(".rpg-edit-cb"));
    if (selectAll) selectAll.textContent = boxes.every((b) => b.checked) ? "Select none" : "Select all";
  }));
  const close = () => closeEditRepeaterGroupModal();
  const xBtn = $("#rpg-edit-x"); if (xBtn) xBtn.addEventListener("click", close);
  const cancelBtn = $("#rpg-edit-cancel"); if (cancelBtn) cancelBtn.addEventListener("click", close);
  root.addEventListener("mousedown", (e) => { if (e.target === root) close(); });
  const saveBtn = $("#rpg-edit-save");
  if (saveBtn) saveBtn.addEventListener("click", async () => {
    const name = String($("#rpg-edit-name")?.value || "").trim();
    const ids = Array.from(root.querySelectorAll(".rpg-edit-cb:checked")).map((b) => Number(b.dataset.tab));
    const res = await saveRepeaterGroup(g, name, ids, picked);
    if (!res.ok) { toast(res.error, "error"); return; }
    close();
    toast(`Saved group “${res.newName}” · ${res.members} tab(s)`, "ok");
  });
}

function rpInspectorEmptyHtml() {
  return `<div class="rp-insp-empty" id="rp-insp-empty">
    <svg class="rp-insp-art" viewBox="0 0 64 48" aria-hidden="true"><rect x="12" y="7" width="34" height="34" rx="3" fill="none" stroke="#c9b8a8" stroke-width="1.6"/><path d="M18 16h22M18 22h16M18 28h20M18 34h10" stroke="#d9c6b4" stroke-width="1.6" stroke-linecap="round"/><circle cx="47" cy="33" r="8" fill="#fff" stroke="#e8872a" stroke-width="1.8"/><path d="M47 29v8M43 33h8" stroke="#e8872a" stroke-width="1.8" stroke-linecap="round"/></svg>
    <h3>Inspector</h3>
    <p>The Inspector breaks the current message into its parts, such as parameters, cookies and headers, which can be read and edited there without touching the raw text.</p>
    <button type="button" class="btn sm" id="rp-insp-learn">Learn more</button>
    <div class="rp-insp-help" id="rp-insp-help" hidden><b>Reading the Inspector</b><br>Attributes, query parameters, cookies and headers are grouped per request and response. Send the request (or choose a History entry) to populate the Inspector. Use <b>Notes</b> for tab notes saved with the tab, and <b>Custom actions</b> for quick actions on the current message.</div>
  </div>`;
}

function renderRepeaterInspector() {
  const slot = $("#rp-inspector-slot");
  if (!slot) return;
  const tab = activeRepeaterTab();
  if (!tab) return;
  const rail = state.repeater.rail || "inspector";
  const hist = state.repeater.historyByTabId[tab.id] || [];
  const viewResp = tab.viewHistory != null && hist[tab.viewHistory] ? hist[tab.viewHistory].flow : tab.response;
  let body = "";
  if (rail === "notes") {
    body = `<div class="rp-rail-pane" id="rp-rail-notes"><div class="rp-rail-title">Notes</div><div class="muted small" style="margin-bottom:5px">Tab notes are saved with the tab in this project.</div><textarea id="rp-notes-full" spellcheck="false" placeholder="Notes for this tab — e.g. what you are testing or what to try next…">${esc(tab.notes || "")}</textarea></div>`;
  } else if (rail === "actions") {
    body = `<div class="rp-rail-pane" id="rp-rail-actions"><div class="rp-rail-title">Custom actions</div><div class="muted small" style="margin-bottom:6px">Quick actions for the current request / response.</div>
      <div class="rp-action-list">
        <button type="button" class="btn sm rp-action" data-rp-act="curl" title="Copy the request in curl syntax">Copy request as curl</button>
        <button type="button" class="btn sm rp-action" data-rp-act="intruder" title="Open a new Intruder attack tab with this request">Send to Intruder</button>
        <button type="button" class="btn sm rp-action" data-rp-act="comparer" title="Add this request/response to the Comparer">Send to Comparer</button>
        <button type="button" class="btn sm rp-action" data-rp-act="duplicate" title="Duplicate this tab">Duplicate tab</button>
      </div>
      <div class="rp-insp-help"><b>Custom actions</b> run against the current Repeater message. Built-in actions are listed above; the Tab tools strip below the editors has the same send-to actions.</div>
    </div>`;
  } else {
    const sel = rpSelectionOf(tab);
    const selHtml = sel ? rpSelectionHtml(sel) : "";
    if (viewResp) {
      body = buildInspector(viewResp).replace('<div class="inspector-head">Inspector</div>', '<div class="inspector-head">Inspector</div>' + selHtml);
    } else if (selHtml) {
      body = `<aside class="inspector"><div class="inspector-head">Inspector</div>${selHtml}</aside>`;
    } else {
      body = rpInspectorEmptyHtml();
    }
  }
  slot.innerHTML = `<div class="rp-insp-body" id="rp-insp-body">${body}</div>
    <aside class="rp-rail" id="rp-rail" aria-label="Repeater inspector rail">
      <button type="button" class="rp-rail-btn ${rail === "inspector" ? "active" : ""}" data-rp-rail="inspector" title="Inspector — parsed request and response parts">Inspector</button>
      <button type="button" class="rp-rail-btn ${rail === "notes" ? "active" : ""}" data-rp-rail="notes" title="Notes — tab notes saved with the tab">Notes</button>
      <button type="button" class="rp-rail-btn ${rail === "actions" ? "active" : ""}" data-rp-rail="actions" title="Custom actions">Custom actions</button>
    </aside>`;
  slot.querySelectorAll(".rp-rail-btn").forEach((b) => b.addEventListener("click", () => { state.repeater.rail = b.dataset.rpRail; renderRepeaterInspector(); }));
  const learn = $("#rp-insp-learn");
  if (learn) learn.addEventListener("click", () => { const h = $("#rp-insp-help"); if (h) h.hidden = !h.hidden; });
  bindRpSelection(tab);
  const full = $("#rp-notes-full");
  if (full) {
    full.addEventListener("input", (e) => { tab.notes = e.target.value; const top = $("#rp-notes"); if (top && top.value !== tab.notes) top.value = tab.notes; });
    full.addEventListener("change", async () => { if (tab.saved) await persistRepeaterTab(tab); });
  }
  slot.querySelectorAll("[data-rp-act]").forEach((b) => b.addEventListener("click", () => {
    const act = b.dataset.rpAct;
    const flow = repeaterSendFlow(tab.request, viewResp || tab.response);
    if (act === "curl") copyAsCurl(flow);
    else if (act === "intruder") sendFlowToIntruder(flow);
    else if (act === "comparer") sendFlowToComparer(flow);
    else if (act === "duplicate") duplicateRepeaterTab(tab);
  }));
}

function bindRepeaterTarget(req, tab) {
  const syncHostLine = () => refreshRequestEditorHost(state.repeaterEditors && state.repeaterEditors.req, req.host, req.port, req.scheme);
  $("#rp-scheme").addEventListener("change", (e) => {
    req.scheme = e.target.value === "https" ? "https" : "http";
    const def = defaultPort(req.scheme);
    if (!req.port || req.port === 80 || req.port === 443) { req.port = def; $("#rp-port").value = String(def); }
    syncHostLine();
  });
  $("#rp-host").addEventListener("input", (e) => { req.host = e.target.value.trim(); syncHostLine(); });
  $("#rp-port").addEventListener("input", (e) => { const p = parseInt(e.target.value, 10); if (p > 0 && p < 65536) { req.port = p; syncHostLine(); } });
  $("#rp-protocol").addEventListener("change", (e) => {
    req.protocol = normalizeProtocol(e.target.value);
    e.target.value = req.protocol;
    const ed = state.repeaterEditors && state.repeaterEditors.req;
    if (ed) setEditorRequestVersion(ed, protocolHttpVersion(req.protocol));
  });
  const sniInput = $("#rp-sni");
  if (sniInput) {
    sniInput.addEventListener("input", (e) => { req.sni = e.target.value.trim(); });
    sniInput.addEventListener("change", async () => { if (tab.saved) await persistRepeaterTab(tab); });
  }
  const rpRedir = $("#rp-redirect-mode");
  if (rpRedir) {
    req.redirectMode = normalizeRedirectMode(req.redirectMode || (req.followRedirects ? "always" : "never")) || "never";
    req.followRedirects = req.redirectMode === "always";
    rpRedir.value = req.redirectMode;
    const followCb = $("#rp-follow"); if (followCb) followCb.checked = req.followRedirects;
    rpRedir.addEventListener("change", async () => {
      req.redirectMode = normalizeRedirectMode(rpRedir.value) || "never";
      req.followRedirects = req.redirectMode === "always";
      if (followCb) followCb.checked = req.followRedirects;
      if (tab.saved) await persistRepeaterTab(tab);
    });
  }
  const rpFollowCb = $("#rp-follow");
  if (rpFollowCb) rpFollowCb.addEventListener("change", (e) => { req.followRedirects = e.target.checked; req.redirectMode = req.followRedirects ? "always" : "never"; if (rpRedir) rpRedir.value = req.redirectMode; });
  $("#rp-cookiejar").addEventListener("change", (e) => { req.useCookieJar = e.target.checked; });
  const rpCookieJarOpen = $("#rp-cookie-jar-open");
  if (rpCookieJarOpen) rpCookieJarOpen.addEventListener("click", () => openCookieJarModal());
}

async function persistRepeaterTab(tab) {
  try {
    const oldId = tab.id;
    const saved = await App.SaveRepeaterTab({ id: tab.saved ? tab.id : 0, title: tab.title, group: tab.group || "", groupColor: tab.groupColor || "", notes: tab.notes || "", request: tab.request, updatedAt: 0 });
    tab.id = saved.id; tab.saved = true; tab.title = saved.title;
    if (state.repeater.activeId === oldId) state.repeater.activeId = tab.id;
    return saved;
  } catch (e) { toast("Could not save Repeater tab: " + errorMsg(e), "error"); return null; }
}

// Send one Repeater tab. The optional syncEditor flag reads the active request editor first.
async function sendRepeaterTab(tab, syncEditor = false) {
  if (syncEditor && tab.id === state.repeater.activeId && state.repeaterEditors.req) state.repeaterEditors.req.getDraft();
  const req = tab.request;
  if (!req.host) throw new Error("Target host is required");
  const scheme = req.scheme === "https" ? "https" : "http";
  const port = parseInt(req.port, 10) || defaultPort(scheme);
  const key = `rp-${tab.id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  state.repeater.inFlightKeys.push(key);
  try {
    const flow = await App.SendRepeaterCancelable({
      scheme, host: req.host, port, method: req.method, path: req.path, headers: req.headers, bodyText: req.bodyText, bodyBase64: req.bodyBase64 || "",
      followRedirects: normalizeRedirectMode(req.redirectMode || (req.followRedirects ? "always" : "never")) === "always", redirectMode: normalizeRedirectMode(req.redirectMode || (req.followRedirects ? "always" : "never")) || "never", useCookieJar: !!req.useCookieJar,
      protocol: normalizeProtocol(req.protocol), sni: req.sni || "",
      settings: req.settings || null,
    }, key);
    if (flow && flow.canceled) { tab.status = "Canceled"; return flow; }
    tab.response = flow;
    tab.status = `${flow.status || "error"} ${statusText(flow.status || 0)} · ${flow.durationMs || 0} ms${flow.error ? " · " + flow.error : ""}`;
    tab.viewHistory = null;
    const saved = await persistRepeaterTab(tab);
    if (saved) state.repeater.responseByTabId[tab.id] = flow;
    await recordRepeaterHistory(tab, req, flow);
    return flow;
  } finally {
    const i = state.repeater.inFlightKeys.indexOf(key);
    if (i >= 0) state.repeater.inFlightKeys.splice(i, 1);
  }
}

function updateRepeaterBusyUI() {
  const busy = !!state.repeater.busy;
  const send = $("#rp-send");
  if (send) { send.disabled = busy; send.textContent = busy ? "Sending…" : "Send"; }
  const cancel = $("#rp-cancel");
  if (cancel) cancel.disabled = !busy;
  const tab = activeRepeaterTab();
  const hasGroup = !!(tab && String(tab.group || "").trim());
  ["#rp-send-group-seq", "#rp-send-group-par", "#rp-send-group-single"].forEach((id) => { const b = $(id); if (b) b.disabled = busy || !hasGroup; });
}

async function cancelRepeaterSend() {
  if (!state.repeater.busy) return;
  const keys = (state.repeater.inFlightKeys || []).slice();
  if (!keys.length) { toast("Nothing in flight to cancel", "error"); return; }
  const cancelBtn = $("#rp-cancel");
  if (cancelBtn) { cancelBtn.disabled = true; cancelBtn.textContent = "Canceling…"; }
  try {
    for (const k of keys) { try { await App.CancelRepeater(k); } catch (_) {} }
    toast(`Canceling ${keys.length} Repeater request(s)…`, "ok");
  } catch (e) { toast(errorMsg(e), "error"); }
}

async function sendCurrentRepeater() {
  if (state.repeater.busy) return;
  const tab = activeRepeaterTab();
  if (!tab) return;
  state.repeater.busy = true;
  updateRepeaterBusyUI();
  const status = $("#rp-status"); if (status) status.textContent = "Sending…";
  try {
    const flow = await sendRepeaterTab(tab, true);
    renderRepeaterView();
    refreshHistory(false).catch(() => {});
    refreshHealth().catch(() => {});
    if (flow && flow.canceled) toast("Request canceled", "ok");
    else if (flow && flow.error) toast("Upstream error: " + flow.error, "error");
  } catch (e) { toast(errorMsg(e), "error"); if (status) status.textContent = "Error: " + errorMsg(e); }
  finally {
    state.repeater.busy = false;
    updateRepeaterBusyUI();
  }
}

async function sendRepeaterGroup(parallel) {
  if (state.repeater.busy) return;
  const active = activeRepeaterTab();
  const group = String((active && active.group) || "").trim();
  if (!group) { toast("Assign a group name to this tab first", "error"); return; }
  const groupTabs = state.repeater.tabs.filter((t) => String(t.group || "").trim() === group);
  if (!groupTabs.length) return;
  state.repeater.busy = true;
  updateRepeaterBusyUI();
  const status = $("#rp-status"); if (status) status.textContent = `Sending group “${group}” (${groupTabs.length} tab(s), ${parallel ? "parallel" : "sequence"})…`;
  let okCount = 0; const errors = []; const canceled = [];
  const one = async (t) => {
    try {
      const f = await sendRepeaterTab(t, t.id === state.repeater.activeId);
      if (f && f.canceled) { canceled.push(t.title); t.status = "Canceled"; return { ok: false, canceled: true }; }
      okCount++;
      return { ok: true, flow: f };
    } catch (e) {
      const msg = errorMsg(e);
      t.status = "Error: " + msg;
      errors.push(`${t.title}: ${msg}`);
      return { ok: false, error: msg };
    }
  };
  try {
    if (parallel) await Promise.all(groupTabs.map((t) => one(t)));
    else { for (const t of groupTabs) await one(t); }
    renderRepeaterView();
    refreshHistory(false).catch(() => {});
    refreshHealth().catch(() => {});
    if (canceled.length) toast(`Group “${group}”: ${canceled.length} canceled · ${okCount}/${groupTabs.length} sent`, "ok");
    else if (errors.length) toast(`Group “${group}”: ${okCount}/${groupTabs.length} sent; ${errors.length} error(s) — ${errors[0]}`, "error");
    else toast(`Group “${group}”: ${okCount}/${groupTabs.length} sent (${parallel ? "parallel" : "sequence"})`, "ok");
  } catch (e) { toast(errorMsg(e), "error"); }
  finally {
    state.repeater.busy = false;
    updateRepeaterBusyUI();
    renderRepeaterTabsBar();
  }
}

// Send all tabs in the current group sequentially over ONE persistent HTTP/1.1 connection
// (backend SendRepeaterGroupSingle). All members must share scheme/host/port; no redirects,
// cookie jar or cancel; per-tab errors are stored on each tab and its response history.
async function sendRepeaterGroupSingle() {
  if (state.repeater.busy) return;
  const active = activeRepeaterTab();
  const group = String((active && active.group) || "").trim();
  if (!group) { toast("Assign a group name to this tab first", "error"); return; }
  const groupTabs = state.repeater.tabs.filter((t) => String(t.group || "").trim() === group);
  if (!groupTabs.length) return;
  for (const t of groupTabs) {
    if (!String((t.request && t.request.host) || "").trim()) { toast(`Tab “${t.title}” has no target host`, "error"); return; }
  }
  if (state.repeaterEditors.req) state.repeaterEditors.req.getDraft();
  const payload = groupTabs.map((t) => {
    const r = t.request;
    const scheme = r.scheme === "https" ? "https" : "http";
    return { scheme, host: r.host, port: parseInt(r.port, 10) || defaultPort(scheme), method: r.method, path: r.path || "/", headers: r.headers || [], bodyText: r.bodyText || "", followRedirects: false, useCookieJar: false };
  });
  state.repeater.busy = true;
  updateRepeaterBusyUI();
  const status = $("#rp-status"); if (status) status.textContent = `Sending group “${group}” (${groupTabs.length} tab(s), single connection)…`;
  let okCount = 0; const errors = [];
  try {
    const res = await App.SendRepeaterGroupSingle(payload);
    if (res && res.error) {
      toast(res.error, "error");
      renderRepeaterView();
      return;
    }
    const flows = (res && res.flows) || [];
    for (let i = 0; i < groupTabs.length; i++) {
      const t = groupTabs[i];
      const f = flows[i];
      if (!f) { t.status = "Error: no response"; errors.push(`${t.title}: no response`); continue; }
      if (f.error) { t.status = "Error: " + f.error; errors.push(`${t.title}: ${f.error}`); }
      else okCount++;
      t.response = f;
      t.status = `${f.status || "error"} ${statusText(f.status || 0)} · ${f.durationMs || 0} ms${f.error ? " · " + f.error : ""}`;
      t.viewHistory = null;
      const saved = await persistRepeaterTab(t);
      if (saved) state.repeater.responseByTabId[t.id] = f;
      await recordRepeaterHistory(t, t.request, f);
    }
    renderRepeaterView();
    refreshHistory(false).catch(() => {});
    refreshHealth().catch(() => {});
    if (errors.length) toast(`Group “${group}”: ${okCount}/${groupTabs.length} sent (single connection); ${errors.length} error(s) — ${errors[0]}`, "error");
    else toast(`Group “${group}”: ${okCount}/${groupTabs.length} sent (single connection)`, "ok");
  } catch (e) {
    toast(errorMsg(e), "error");
    renderRepeaterView();
  } finally {
    state.repeater.busy = false;
    updateRepeaterBusyUI();
    renderRepeaterTabsBar();
  }
}

// ===========================================================================
// INTRUDER
// ===========================================================================
const INTRUDER_PAYLOAD_TYPES = [
  ["list", "Simple list"], ["file", "Runtime file"], ["directory_file", "Directory payload list"], ["numbers", "Numbers"],
  ["case_modification", "Case modification"], ["character_frobber", "Character frobber"],
  ["character_blocks", "Character blocks"], ["dates", "Dates"], ["brute_forcer", "Brute forcer"],
  ["null_payloads", "Null payloads"],
  // R78 B3 (P1-13)
  ["custom_iterator", "Custom iterator"], ["character_substitution", "Character substitution"],
  ["recursive_grep", "Recursive grep"], ["illegal_unicode", "Illegal Unicode"],
  ["username_generator", "Username generator"], ["bit_flipper", "Bit flipper"],
];
const INTRUDER_UNSUPPORTED_TYPES = [];
// R78 B3: one custom-iterator position per line — "a,b,c" is a value list, "1-5" / "1-9:2" a range.
function parseIteratorParts(text) {
  const out = [];
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const range = /^(-?\d+)\s*-\s*(-?\d+)(?::(\d+))?$/.exec(line);
    if (range) {
      const from = Number(range[1]), to = Number(range[2]), step = Math.abs(Number(range[3]) || 1);
      const vals = [];
      for (let v = from; v <= to; v += step) vals.push(String(v));
      out.push({ from, to, step, values: vals });
    } else if (line.includes(",")) {
      out.push({ values: line.split(",").map((x) => x.trim()).filter((x) => x !== "") });
    } else {
      out.push({ values: [line] });
    }
  }
  return out;
}
const INTRUDER_CASE_MODES = [["upper", "upper"], ["lower", "lower"], ["capitalize", "capitalize"], ["invert", "invert"]];
const INTRUDER_DATE_FORMATS = [["yyyy-MM-dd", "yyyy-MM-dd"], ["dd/MM/yyyy", "dd/MM/yyyy"], ["MM/dd/yyyy", "MM/dd/yyyy"], ["yyyyMMdd", "yyyyMMdd"], ["yyyy-MM-dd HH:mm:ss", "yyyy-MM-dd HH:mm:ss"], ["unix", "Unix timestamp"], ["iso", "ISO 8601"]];

function newIntruderPayloadSet() {
  return { type: "list", valuesText: "a\nb", path: "", from: 1, to: 10, step: 1, pad: 0, caseMode: "upper", charset: "", minLen: 1, maxLen: 2, dateFormat: "yyyy-MM-dd", fromDate: "2026-01-01", toDate: "2026-01-05", count: 5 };
}

function payloadSetFromModel(s) {
  s = s || {};
  return {
    type: s.type || "list", valuesText: (s.values || []).join("\n"), path: s.path || "",
    from: s.from ?? 1, to: s.to ?? 10, step: s.step || 1, pad: s.pad || 0,
    caseMode: s.caseMode || "upper", charset: s.charset || "", minLen: s.minLen || 1, maxLen: s.maxLen || 2,
    dateFormat: s.dateFormat || "yyyy-MM-dd", fromDate: s.fromDate || "2026-01-01", toDate: s.toDate || "2026-01-05", count: s.count ?? 5,
    // R78 B3 (P1-13)
    dir: s.dir || "", file: s.file || "", dirFiles: [], dirStatus: "",
    template: s.template || "",
    partsText: (s.parts || []).map((pt) => (pt.values && pt.values.length ? pt.values.join(",") : `${pt.from ?? 0}-${pt.to ?? 0}${pt.step && Number(pt.step) !== 1 ? ":" + pt.step : ""}`)).join("\\n"),
    base: s.base || "", subs: s.subs || "",
    namesText: (s.names || []).join("\\n"), numericSuffix: s.numericSuffix || 0,
    pattern: s.pattern || "", maxDepth: s.maxDepth || 1,
  };
}

function processingRulesToText(rules) {
  return (rules || []).map((r) => {
    const kind = String(r.kind || "").toLowerCase();
    if (kind === "replace" || kind === "regex_replace") return `${kind}:${r.find || ""}=>${r.replace || ""}`;
    return `${kind}:${r.value || ""}`;
  }).join("\n");
}

function parseProcessing(text) {
  const rules = [];
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    let kind = line, value = "", find = "", replace = "";
    const i = line.indexOf(":");
    if (i >= 0) {
      kind = line.slice(0, i).trim();
      const rest = line.slice(i + 1);
      if (kind === "replace" || kind === "regex_replace") {
        const j = rest.indexOf("=>");
        if (j >= 0) { find = rest.slice(0, j); replace = rest.slice(j + 2); } else { find = rest; }
      } else value = rest;
    }
    rules.push({ kind, value, find, replace });
  }
  return rules;
}

async function ensureIntruderMeta(force = false) {
  const it = state.intruder;
  if (it.metaLoaded && !force) return;
  try {
    const [attacks, pools] = await Promise.all([App.GetIntruderAttacks(), App.GetResourcePools()]);
    it.savedAttacks = attacks || [];
    it.resourcePools = pools || [];
    it.metaLoaded = true;
  } catch (e) { it.metaLoaded = true; }
  if (state.tab === "intruder") populateIntruderMetaSelects();
}

function populateIntruderMetaSelects() {
  const it = state.intruder;
  const saved = $("#it-saved");
  if (saved) {
    saved.innerHTML = `<option value="0">— choose saved attack —</option>` + (it.savedAttacks || []).map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join("");
    saved.value = String(it.selectedAttackId || 0);
  }
  const pool = $("#it-pool");
  if (pool) {
    pool.innerHTML = `<option value="0">Default options (no pool)</option>` + (it.resourcePools || []).map((p) => `<option value="${p.id}">${esc(p.name)} · ${p.maxConcurrent} conc · ${p.delayMs} ms${p.randomDelayMs ? ` +0-${p.randomDelayMs} ms` : ""}${p.throttleCodes ? ` · throttle ${esc(p.throttleCodes)}` : ""}</option>`).join("");
    pool.value = String(it.resourcePoolId || 0);
  }
  const hint = $("#it-pool-active");
  if (hint) {
    const p = (it.resourcePools || []).find((x) => x.id === Number(it.resourcePoolId || 0));
    hint.textContent = p ? `Active pool: ${p.name} — overrides concurrency/delay; random delay ${p.randomDelayMs} ms; throttle codes ${p.throttleCodes || "none"}.` : "Active: default options (concurrency & delay from Settings).";
  }
}

// ---- Intruder attack tabs: multiple in-memory attack workspaces (config + results per tab) ----
const INTRUDER_TAB_FIELDS = ["attackType", "request", "payloadSets", "processingText", "concurrency", "delayMs", "maxRequests", "grepMatch", "grepExtract", "grepPayloads", "grepCaseSensitive", "grepExcludeHeaders", "recordFlows", "followRedirects", "retries", "retryDelayMs", "resourcePoolId", "autoPauseOnMatch", "autoPauseOnError", "attackName", "selectedAttackId"];

function defaultIntruderTabConfig() {
  const st = state.settings || {};
  return {
    attackType: "sniper",
    request: { scheme: "http", host: "example.com", port: 80, method: "GET", path: "/~position~", headers: [], bodyText: "", protocol: normalizeProtocol(st.httpDefaultProtocol || "auto") },
    payloadSets: [{ type: "list", valuesText: "a\nb", path: "", from: 1, to: 10, step: 1, pad: 0, caseMode: "upper", charset: "", minLen: 1, maxLen: 2, dateFormat: "yyyy-MM-dd", fromDate: "2026-01-01", toDate: "2026-01-05", count: 5 }],
    processingText: "", concurrency: Number(st.intruderConcurrency) || 8, delayMs: 0, maxRequests: 1000, grepMatch: "", grepExtract: "", grepPayloads: false, grepCaseSensitive: false, grepExcludeHeaders: false, recordFlows: true, followRedirects: !!st.intruderFollowRedirects, retries: 0, retryDelayMs: 100, resourcePoolId: 0, autoPauseOnMatch: false, autoPauseOnError: false, attackName: "", selectedAttackId: 0,
  };
}

function activeIntruderTab() {
  const it = state.intruder;
  if (!Array.isArray(it.tabs) || !it.tabs.length) return null;
  return it.tabs.find((t) => t.id === it.activeTabId) || it.tabs[0];
}

function captureIntruderActiveTab() {
  const it = state.intruder;
  if (!Array.isArray(it.tabs) || !it.tabs.length) return;
  const tab = activeIntruderTab();
  if (!tab) return;
  if (it.editor) { try { it.editor.getDraft(); } catch (_) {} }
  const def = defaultIntruderTabConfig();
  const cfg = {};
  for (const f of INTRUDER_TAB_FIELDS) cfg[f] = it[f] === undefined ? clone(def[f]) : clone(it[f]);
  tab.config = cfg;
  tab.result = it.result ? clone(it.result) : null;
  tab.status = it.status || "";
  tab.displayedRunId = it.displayedRunId || 0;
  tab.resultPersisted = !!it.resultPersisted;
}

function applyIntruderTab(tab) {
  const it = state.intruder;
  const def = defaultIntruderTabConfig();
  for (const f of INTRUDER_TAB_FIELDS) it[f] = tab.config && tab.config[f] !== undefined ? clone(tab.config[f]) : clone(def[f]);
  it.result = tab.result ? clone(tab.result) : null;
  it.selectedResultIndex = null; it.resultFlowCache = {};
  it.status = tab.status || "";
  it.displayedRunId = tab.displayedRunId || 0;
  it.resultPersisted = !!tab.resultPersisted;
  it.paused = false; it.pauseReason = ""; it.pausedIndex = -1; it.stopping = false;
}

function ensureIntruderTabs() {
  const it = state.intruder;
  if (Array.isArray(it.tabs) && it.tabs.length && it.activeTabId) return;
  const def = defaultIntruderTabConfig();
  const cfg = {};
  for (const f of INTRUDER_TAB_FIELDS) cfg[f] = clone(it[f] === undefined ? def[f] : it[f]);
  const id = it.nextTabId || 1;
  const tab = { id, name: "Attack 1", config: cfg, result: it.result ? clone(it.result) : null, status: it.status || "", displayedRunId: it.displayedRunId || 0, resultPersisted: !!it.resultPersisted };
  it.nextTabId = id + 1; it.tabs = [tab]; it.activeTabId = id;
}

function renderIntruderTabsBar() {
  const el = $("#it-tabs");
  if (!el) return;
  const it = state.intruder;
  el.querySelectorAll(".it-tab[data-it-tab]").forEach((tabEl) => {
    const t = (it.tabs || []).find((x) => x.id === Number(tabEl.dataset.itTab));
    if (!t) return;
    tabEl.classList.toggle("active", t.id === it.activeTabId);
    const title = tabEl.querySelector(".it-tab-title");
    if (title) title.textContent = t.name || "Attack";
  });
}

function addIntruderAttackTab() {
  const it = state.intruder;
  closeIntruderResultsPopup(false);
  if (it.busy) { toast("Wait for the running attack to finish before adding a tab", "error"); return; }
  ensureIntruderTabs();
  captureIntruderActiveTab();
  const id = it.nextTabId || 1;
  it.nextTabId = id + 1;
  const tab = { id, name: `Attack ${id}`, config: defaultIntruderTabConfig(), result: null, status: "", displayedRunId: 0, resultPersisted: false };
  it.tabs.push(tab);
  it.activeTabId = id;
  applyIntruderTab(tab);
  renderIntruderView();
  toast(`New attack tab “${tab.name}”`, "ok");
}

function switchIntruderAttackTab(id) {
  const it = state.intruder;
  closeIntruderResultsPopup(false);
  if (id === it.activeTabId) return;
  if (it.busy) { toast("Wait for the running attack to finish before switching attack tabs", "error"); return; }
  ensureIntruderTabs();
  const target = (it.tabs || []).find((t) => t.id === id);
  if (!target) return;
  captureIntruderActiveTab();
  it.activeTabId = id;
  applyIntruderTab(target);
  renderIntruderView();
}

async function renameIntruderAttackTab(tab) {
  if (!tab) return;
  const name = await appPrompt({ title: "Rename attack tab", label: "Attack tab name", value: tab.name || "Attack", okLabel: "Rename" });
  if (name === null) return;
  tab.name = name.trim() || "Attack";
  renderIntruderTabsBar();
}

async function closeIntruderAttackTab(id) {
  const it = state.intruder;
  closeIntruderResultsPopup(false);
  if (it.busy) { toast("Wait for the running attack to finish before closing an attack tab", "error"); return; }
  ensureIntruderTabs();
  if (it.tabs.length <= 1) { toast("At least one attack tab is required", "error"); return; }
  const tab = it.tabs.find((t) => t.id === id);
  if (!tab) return;
  if (!(await appConfirm({ title: "Close attack tab", message: `Close attack tab “${tab.name || "Attack"}”? Its unsaved configuration and in-memory results will be lost (saved attacks remain, and the latest persisted run is restored after reload).`, okLabel: "Close tab" }))) return;
  const idx = it.tabs.findIndex((t) => t.id === id);
  if (id === it.activeTabId) captureIntruderActiveTab();
  it.tabs.splice(idx, 1);
  if (id === it.activeTabId) {
    const next = it.tabs[Math.min(idx, it.tabs.length - 1)];
    it.activeTabId = next.id;
    applyIntruderTab(next);
  }
  renderIntruderView();
}

function renderIntruderView() {
  const view = $("#view");
  if (!view) return;
  const it = state.intruder;
  ensureIntruderTabs();
  view.innerHTML = `
    <div class="it-tabs" id="it-tabs" title="Attack tabs hold separate configs/results in memory; saved attacks persist and the latest run is restored after reload.">
      ${it.tabs.map((t) => `<div class="it-tab ${t.id === it.activeTabId ? "active" : ""}" data-it-tab="${t.id}" title="Double-click to rename"><span class="it-tab-title">${esc(t.name || "Attack")}</span><button type="button" class="it-tab-close" data-it-tab-close="${t.id}" title="Close attack tab">×</button></div>`).join("")}
      <button type="button" class="btn sm it-tab-add" id="it-tab-add" title="New attack tab (blank default configuration)">+ New attack</button>
    </div>
    <div class="toolbar intruder-top it-row-compact">
      <label class="inline">Attack <select id="it-attack" title="Attack type: which payload positions each payload set fills">
        <option value="sniper">Sniper attack</option><option value="battering_ram">Battering ram</option><option value="pitchfork">Pitchfork</option><option value="cluster_bomb">Cluster bomb</option>
      </select></label>
      <span class="sep"></span>
      <label class="inline">Scheme <select id="it-scheme"><option value="http">http</option><option value="https">https</option></select></label>
      <label class="inline">Host <input type="text" id="it-host" value="${esc(it.request.host || "")}" style="width:175px" spellcheck="false" placeholder="example.com"></label>
      <label class="inline">Port <input type="number" id="it-port" value="${it.request.port || 80}" min="1" max="65535" style="width:64px"></label>
      <label class="inline" title="HTTP protocol for attack requests: Auto negotiates HTTP/2 via TLS ALPN (falls back to HTTP/1.1); HTTP/2 forces ALPN h2 for https:// or h2c prior knowledge for http://; HTTP/1.1 forces HTTP/1.1.">Protocol <select id="it-protocol"><option value="auto">Auto</option><option value="http1.1">HTTP/1.1</option><option value="http2">HTTP/2</option></select></label>
      <span class="sep"></span>
      <button type="button" class="btn primary" id="it-start" title="Send every request generated from the positions and payloads">▶ Start attack</button>
      <button type="button" class="btn sm" id="it-pause" title="Pause new requests after in-flight requests finish" disabled>Pause</button>
      <button type="button" class="btn sm danger" id="it-stop" title="Stop the attack; unsent requests are skipped" disabled>Stop</button>
      <span class="it-pause-banner" id="it-pause-banner" hidden></span>
      <span class="inline-status small muted" id="it-status">${esc(it.status || "")}</span>
      <button type="button" class="btn sm" id="it-open-results" title="Open the Attack results popup — results table + Request | Response viewer. Runs stay attached to their Dashboard task." ${it.result ? "" : "hidden"}>▤ Results${it.result && it.result.results ? ` (${it.result.results.length})` : ""}</button>
    </div>
    <div class="intruder-layout">
      <div class="intruder-left">
        <div class="it-pos-bar" id="it-positions">
          <span class="it-pos-label">Positions</span>
          <button type="button" class="btn sm" id="it-pos-add" title="Wrap the selected text in ~ markers (or insert a new ~ position at the cursor)">Add ~</button>
          <button type="button" class="btn sm" id="it-pos-clear" title="Remove every ~ marker from the request template">Clear ~</button>
          <button type="button" class="btn sm" id="it-pos-auto" title="Auto-mark query-string, form and JSON body values as payload positions">Auto ~</button>
          <span class="spacer"></span>
          <span class="it-pos-counts" id="it-pos-counts"></span>
        </div>
        <div class="msg-grid" id="it-grid" style="flex:1"></div>
        <div class="it-pos-preview" id="it-pos-preview" title="Template preview — payload positions (~…~) are highlighted"></div>
      </div>
      <div class="intruder-right" id="it-right" title="Payloads, resource pool and attack options — use the rail on the right to jump"></div>
      <aside class="it-rail" id="it-rail" aria-label="Intruder panes">
        <button type="button" class="it-rail-btn active" data-itrail="payloads" title="Payloads and payload processing">Payloads</button>
        <button type="button" class="it-rail-btn" data-itrail="pool" title="Resource pool">Resource pool</button>
        <button type="button" class="it-rail-btn" data-itrail="settings" title="Attack options and plan">Settings</button>
      </aside>
    </div>
`;
  $("#it-attack").value = it.attackType || "sniper";
  $("#it-scheme").value = it.request.scheme === "https" ? "https" : "http";
  $("#it-protocol").value = normalizeProtocol(it.request.protocol);
  $("#it-attack").addEventListener("change", (e) => { it.attackType = e.target.value; updateIntruderSummaryCounts(); });
  const syncItHostLine = () => refreshRequestEditorHost(it.editor, it.request.host, it.request.port, it.request.scheme);
  $("#it-scheme").addEventListener("change", (e) => { it.request.scheme = e.target.value; const def = defaultPort(it.request.scheme); if (!it.request.port || it.request.port === 80 || it.request.port === 443) { it.request.port = def; $("#it-port").value = String(def); } syncItHostLine(); });
  $("#it-host").addEventListener("input", (e) => { it.request.host = e.target.value.trim(); syncItHostLine(); });
  $("#it-port").addEventListener("input", (e) => { const p = parseInt(e.target.value, 10); if (p > 0 && p < 65536) { it.request.port = p; syncItHostLine(); } });
  $("#it-protocol").addEventListener("change", (e) => {
    it.request.protocol = normalizeProtocol(e.target.value);
    e.target.value = it.request.protocol;
    if (it.editor) setEditorRequestVersion(it.editor, protocolHttpVersion(it.request.protocol));
  });
  const grid = $("#it-grid");
  const draft = { kind: "request", method: it.request.method || "GET", path: it.request.path || "/", httpVersion: protocolHttpVersion(it.request.protocol), headers: clone(it.request.headers || []), bodyText: it.request.bodyText || "", scheme: it.request.scheme === "https" ? "https" : "http", host: it.request.host || "", port: it.request.port || 0 };
  it.editor = new MessageEditor(grid, {
    kind: "request", title: "Request template", editable: true, draft, view: "pretty",
    onChange: (d) => {
      const r = it.request;
      r.method = d.method; r.path = d.path; r.headers = d.headers; r.bodyText = d.bodyText;
      const hostHdr = (d.headers || []).find((h) => /^host$/i.test(String(h.name || "").trim()));
      const templatedHost = !!(hostHdr && String(hostHdr.value || "").includes("~"));
      if (d.host && !templatedHost && d.host !== r.host) { r.host = d.host; const hi = $("#it-host"); if (hi && hi.value !== d.host) hi.value = d.host; }
      if (d.port && !templatedHost && Number(d.port) !== Number(r.port)) { r.port = Number(d.port); const pi = $("#it-port"); if (pi && pi.value !== String(d.port)) pi.value = String(d.port); }
      if (d.httpVersion && d.httpVersion !== protocolHttpVersion(r.protocol)) {
        const p = protocolFromVersion(d.httpVersion);
        if (p !== r.protocol) { r.protocol = p; const ps = $("#it-protocol"); if (ps) ps.value = p; }
      }
      renderIntruderPositions();
    },
  });
  renderIntruderRight();
  renderIntruderResults();
  renderIntruderPositions();
  // Positions toolbar (Open Suite: Add ~ / Clear ~ / Auto ~ above the request template).
  const posAdd = $("#it-pos-add"); if (posAdd) posAdd.addEventListener("click", intruderAddPosition);
  const posClear = $("#it-pos-clear"); if (posClear) posClear.addEventListener("click", intruderClearPositions);
  const posAuto = $("#it-pos-auto"); if (posAuto) posAuto.addEventListener("click", intruderAutoMark);
  bindIntruderRail();
  view.querySelectorAll("#it-tabs .it-tab[data-it-tab]").forEach((el) => {
    el.addEventListener("click", (e) => { if (e.target.closest(".it-tab-close")) return; switchIntruderAttackTab(Number(el.dataset.itTab)); });
    el.addEventListener("dblclick", (e) => { if (e.target.closest(".it-tab-close")) return; const t = (it.tabs || []).find((x) => x.id === Number(el.dataset.itTab)); renameIntruderAttackTab(t); });
  });
  view.querySelectorAll("#it-tabs .it-tab-close").forEach((b) => b.addEventListener("click", (e) => { e.stopPropagation(); closeIntruderAttackTab(Number(b.dataset.itTabClose)); }));
  $("#it-tab-add").addEventListener("click", addIntruderAttackTab);
  $("#it-start").addEventListener("click", startIntruderAttack);
  $("#it-pause").addEventListener("click", toggleIntruderPause);
  $("#it-stop").addEventListener("click", stopIntruderAttack);
  const openResBtn = $("#it-open-results"); if (openResBtn) openResBtn.addEventListener("click", openIntruderResultsPopup);
  updateIntruderRunButtons();
  updateIntruderResultsButton();
  populateIntruderMetaSelects();
  ensureIntruderMeta();
  loadIntruderRunsInitial();
}

// ---- Intruder positions & template preview ----
function intruderTemplateString(it) {
  const r = it.request || {};
  const headers = requestHeadersWithHost(r.headers, r.host, r.port, r.scheme).map((h) => `${h.name}: ${h.value || ""}`).join("\n");
  const body = r.bodyText || "";
  return `${String(r.method || "GET").toUpperCase()} ${r.path || "/"} ${protocolHttpVersion(r.protocol)}` + (headers ? "\n" + headers : "") + (body ? "\n\n" + body : "");
}

function intruderPositionCount(it) {
  const r = it.request || {};
  const fields = [r.path || "", ...(r.headers || []).map((h) => h.value || ""), r.bodyText || ""];
  let n = 0;
  for (const f of fields) n += (String(f).match(/~[^~]*~/g) || []).length;
  return n;
}

function intruderPayloadCount(s) {
  const type = (s && s.type) || "list";
  const lines = () => String((s && s.valuesText) || "").split(/\r?\n/).filter((x) => x !== "");
  if (type === "list" || type === "case_modification" || type === "character_frobber") return lines().length;
  if (type === "numbers") { const from = Number(s.from) || 0, to = Number(s.to) || 0, step = Number(s.step) || 1; return to >= from && step > 0 ? Math.floor((to - from) / step) + 1 : 0; }
  if (type === "null_payloads") return Number(s.count) || 1;
  // R78 B3 generators
  if (type === "directory_file") { const f = Array.isArray(s.dirFiles) ? s.dirFiles.find((x) => x.name === s.file) : null; return f ? f.lines : 0; }
  if (type === "custom_iterator") { const parts = parseIteratorParts(s.partsText); return parts.length ? parts.reduce((n, p) => n * p.values.length, 1) : 0; }
  if (type === "character_substitution") return String(s.base || "").length * String(s.subs || "").length;
  if (type === "illegal_unicode") { const n = Number(s.count) || 0; return n > 0 ? n : 18; }
  if (type === "username_generator") {
    const names = String(s.namesText || "").split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
    const suf = Math.max(1, Number(s.numericSuffix) || 0);
    return names.reduce((n, nm) => n + (/[ ._]/.test(nm) ? 5 : 1) * suf, 0);
  }
  if (type === "bit_flipper") return String(s.base || "").length * 8;
  if (type === "recursive_grep") return String(s.valuesText || "").split(/\r?\n/).filter((x) => x !== "").length;
  if (type === "character_blocks" || type === "brute_forcer") {
    const cs = String(s.charset || "").length, min = Number(s.minLen) || 1, max = Math.max(min, Number(s.maxLen) || min);
    if (!cs || max > 8) return 0;
    let n = 0; for (let l = min; l <= max; l++) n += Math.pow(cs, l);
    return n;
  }
  if (type === "dates") {
    const a = Date.parse(s.fromDate || ""), b = Date.parse(s.toDate || "");
    if (isNaN(a) || isNaN(b) || b < a) return 0;
    return Math.floor((b - a) / 86400000) + 1;
  }
  return 0; // file / runtime-file: unknown until run
}

function intruderRequestCountEstimate(it) {
  const counts = (it.payloadSets || []).map(intruderPayloadCount);
  if (!counts.length || counts.every((c) => !c)) return 0;
  const pos = intruderPositionCount(it);
  const type = it.attackType || "sniper";
  if (type === "battering_ram") return counts[0];
  if (type === "pitchfork") return Math.max(...counts);
  if (type === "cluster_bomb") return counts.reduce((a, c) => a * (c || 1), 1);
  return Math.max(1, pos) * counts[0];
}

function updateIntruderSummaryCounts() {
  const it = state.intruder;
  const p = $("#it-payload-count"), r = $("#it-request-count");
  if (p) p.textContent = String((it.payloadSets || []).reduce((a, s) => a + intruderPayloadCount(s), 0));
  if (r) r.textContent = String(intruderRequestCountEstimate(it));
}

function renderIntruderPositions() {
  const it = state.intruder;
  const tpl = intruderTemplateString(it);
  const pairs = tpl.match(/~[^~]*~/g) || [];
  const rawMarks = (tpl.match(/~/g) || []).length;
  const counts = $("#it-pos-counts");
  if (counts) counts.innerHTML = `<b>${pairs.length}</b> payload position${pairs.length === 1 ? "" : "s"} · ${pairs.length} highlight${pairs.length === 1 ? "" : "s"} · Length: ${tpl.length}${rawMarks % 2 ? ` · <span class="it-pos-warn">unclosed ~</span>` : ""}`;
  const pv = $("#it-pos-preview");
  if (pv) {
    let html = esc(tpl).replace(/~([^~]*)~/g, (m, a) => `<mark class="it-pos-mark">~${a}~</mark>`);
    if (rawMarks % 2) html = html.replace(/~(?![^~<]*~)/g, `<span class="it-pos-warn">~</span>`);
    pv.innerHTML = `<span class="it-pv-label">Template preview</span><code class="it-pv-code">${html}</code>`;
  }
  updateIntruderSummaryCounts();
}

function intruderAddPosition() {
  const grid = $("#it-grid");
  if (!grid) return;
  let host = grid.contains(document.activeElement) ? document.activeElement : null;
  if (!host || !(host.tagName === "TEXTAREA" || host.tagName === "INPUT")) host = grid.querySelector("textarea.msg-textarea") || grid.querySelector("input, textarea");
  if (!host) { toast("Focus the request template first, then click Add ~", "error"); return; }
  const v = host.value || "";
  const hasSel = typeof host.selectionStart === "number";
  const start = hasSel ? host.selectionStart : v.length;
  const end = hasSel ? host.selectionEnd : start;
  const sel = v.slice(start, end);
  host.value = v.slice(0, start) + "~" + sel + "~" + v.slice(end);
  host.dispatchEvent(new Event("input", { bubbles: true }));
  try { host.focus(); const pos = sel ? start + sel.length + 2 : start + 1; host.setSelectionRange(pos, pos); } catch (_) {}
  renderIntruderPositions();
}

function intruderClearPositions() {
  const it = state.intruder;
  const r = it.request || {};
  const strip = (s) => String(s || "").replace(/~/g, "");
  r.path = strip(r.path);
  (r.headers || []).forEach((h) => { h.value = strip(h.value); });
  r.bodyText = strip(r.bodyText);
  renderIntruderView();
  toast("Cleared all payload positions", "ok");
}

function intruderAutoMark() {
  const it = state.intruder;
  const r = it.request || {};
  let n = 0;
  // query-string values in the path
  r.path = String(r.path || "/").replace(/([?&][^=&#\s]+=)([^&#\s~]+)/g, (m, a, b) => { n++; return a + "~" + b + "~"; });
  const body = String(r.bodyText || "");
  if (body) {
    const trimmed = body.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        const j = JSON.parse(body);
        let c = 0;
        const walk = (o) => {
          if (Array.isArray(o)) return o.map(walk);
          if (o && typeof o === "object") { const out = {}; for (const k of Object.keys(o)) out[k] = walk(o[k]); return out; }
          if (typeof o === "string" && o && !o.includes("~")) { c++; return "~" + o + "~"; }
          return o;
        };
        const jj = walk(j);
        r.bodyText = JSON.stringify(jj); n += c;
      } catch (_) {}
    } else if (/^[^=<>\s&]+=[^\n]*$/m.test(body) && !/<[a-z]/i.test(body)) {
      r.bodyText = body.replace(/(^|&)([^=&\s]+)=([^&\s]+)/g, (m, pre, k, v) => { if (v.includes("~")) return m; n++; return pre + k + "=~" + v + "~"; });
    } else {
      r.bodyText = body.replace(/([A-Za-z0-9_\-\[\]\.]+)=([^&\s#~<>"']+)/g, (m, k, v) => { if (v.includes("~")) return m; n++; return k + "=~" + v + "~"; });
    }
  }
  if (!n) { toast("No query-string, form or JSON values found to auto-mark — select a value and use Add ~", "error"); return; }
  renderIntruderView();
  toast(`Auto-marked ${n} payload position${n === 1 ? "" : "s"}`, "ok");
}

function bindIntruderRail() {
  const rail = $("#it-rail"), right = $("#it-right");
  if (!rail || !right) return;
  const targets = { payloads: "#it-sec-payloads", pool: "#it-sec-pool", settings: "#it-sec-settings" };
  const secTop = (s) => s.getBoundingClientRect().top - right.getBoundingClientRect().top + right.scrollTop;
  rail.querySelectorAll(".it-rail-btn").forEach((b) => b.addEventListener("click", () => {
    rail.dataset.lock = String(Date.now());
    rail.querySelectorAll(".it-rail-btn").forEach((x) => x.classList.toggle("active", x === b));
    const sec = right.querySelector(targets[b.dataset.itrail] || "");
    if (sec) {
      if (sec.tagName === "DETAILS") sec.open = true;
      right.scrollTo({ top: Math.max(0, secTop(sec) - 2), behavior: "smooth" });
    }
  }));
  right.addEventListener("scroll", () => {
    if (!right.clientHeight) return;
    if (rail.dataset.lock && Date.now() - Number(rail.dataset.lock) < 900) return;
    let cur = "payloads";
    for (const k of ["payloads", "pool", "settings"]) {
      const s = right.querySelector(targets[k]);
      if (s && secTop(s) <= right.scrollTop + 26) cur = k;
    }
    rail.querySelectorAll(".it-rail-btn").forEach((x) => x.classList.toggle("active", x.dataset.itrail === cur));
  });
}

function applyIntruderConfig(cfg) {
  const it = state.intruder;
  const o = cfg.options || {}, r = cfg.request || {};
  it.request = { scheme: r.scheme === "https" ? "https" : "http", host: r.host || "", port: r.port || 80, method: r.method || "GET", path: r.path || "/", headers: clone(r.headers || []), bodyText: r.bodyText || "", protocol: normalizeProtocol(r.protocol) };
  it.attackType = o.attackType || "sniper";
  it.payloadSets = (o.payloadSets && o.payloadSets.length ? o.payloadSets : [{ type: "list", values: [] }]).map(payloadSetFromModel);
  it.processingText = processingRulesToText(o.processing || []);
  it.concurrency = o.concurrency || 8;
  it.delayMs = o.delayMs || 0;
  it.maxRequests = o.maxRequests || 1000;
  it.grepMatch = (o.grepMatch || []).join("\n");
  const exList = (o.grepExtractAll && o.grepExtractAll.length ? o.grepExtractAll : (o.grepExtract ? [o.grepExtract] : [])).map((x) => String(x || "").trim()).filter(Boolean);
  it.grepExtract = exList.join("\n");
  it.grepPayloads = !!o.grepPayloads;
  it.grepCaseSensitive = !!o.grepCaseSensitive;
  it.grepExcludeHeaders = !!o.grepExcludeHeaders;
  it.recordFlows = !!o.recordFlows;
  it.followRedirects = !!o.followRedirects;
  it.retries = o.retries || 0;
  it.retryDelayMs = o.retryDelayMs || 100;
  it.resourcePoolId = o.resourcePoolId || 0;
  it.autoPauseOnMatch = !!o.autoPauseOnMatch;
  it.autoPauseOnError = !!o.autoPauseOnError;
  // R78 B3 results options travel with the saved attack.
  it.resultOrder = o.resultOrder || "plan";
  it.resultColumns = (o.resultColumns && o.resultColumns.length) ? o.resultColumns : ["payloads", "status", "duration", "length", "grep"];
  it.result = null; it.selectedResultIndex = null; it.resultFlowCache = {}; closeIntruderResultsPopup(false);
  it.status = `Loaded “${cfg.name}”`;
  it.attackName = cfg.name || "";
  const activeTab = activeIntruderTab();
  if (activeTab) activeTab.name = cfg.name || activeTab.name;
}

function psetFieldsHtml(s, idx) {
  const type = s.type || "list";
  if (type === "list") return `<textarea class="pset-values" data-idx="${idx}" spellcheck="false" placeholder="one payload per line&#10;a&#10;b">${esc(s.valuesText || "")}</textarea>`;
  if (type === "file") return `<input type="text" class="pset-field wide" data-idx="${idx}" data-k="path" value="${esc(s.path || "")}" placeholder="Path on this computer (one payload per line)" spellcheck="false">`;
  if (type === "numbers") return `<div class="num-row"><label>From<input type="number" class="pset-field" data-idx="${idx}" data-k="from" data-num="1" value="${s.from ?? 1}"></label><label>To<input type="number" class="pset-field" data-idx="${idx}" data-k="to" data-num="1" value="${s.to ?? 10}"></label><label>Step<input type="number" class="pset-field" data-idx="${idx}" data-k="step" data-num="1" value="${s.step ?? 1}"></label><label>Pad<input type="number" class="pset-field" data-idx="${idx}" data-k="pad" data-num="1" value="${s.pad ?? 0}"></label></div>`;
  if (type === "case_modification") return `<textarea class="pset-values" data-idx="${idx}" spellcheck="false" placeholder="base values, one per line&#10;alice&#10;bob">${esc(s.valuesText || "")}</textarea><div class="field-row" style="margin-top:4px"><label>Case <select class="pset-field" data-idx="${idx}" data-k="caseMode">${INTRUDER_CASE_MODES.map(([v, l]) => `<option value="${v}" ${s.caseMode === v ? "selected" : ""}>${l}</option>`).join("")}</select></label></div>`;
  if (type === "character_frobber") return `<textarea class="pset-values" data-idx="${idx}" spellcheck="false" placeholder="base values, one per line&#10;admin">${esc(s.valuesText || "")}</textarea><div class="field-row" style="margin-top:4px"><label>Charset <input type="text" class="pset-field" data-idx="${idx}" data-k="charset" value="${esc(s.charset || "")}" placeholder="aA0!" style="width:110px;font-family:var(--mono)"></label><span class="hint">Each character position is replaced with each charset char.</span></div>`;
  if (type === "character_blocks") return `<div class="field-row"><label>Charset <input type="text" class="pset-field" data-idx="${idx}" data-k="charset" value="${esc(s.charset || "")}" placeholder="a" style="width:110px;font-family:var(--mono)"></label><label>Min len <input type="number" class="pset-field" data-idx="${idx}" data-k="minLen" data-num="1" min="1" value="${s.minLen ?? 1}" style="width:56px"></label><label>Max len <input type="number" class="pset-field" data-idx="${idx}" data-k="maxLen" data-num="1" min="1" value="${s.maxLen ?? 2}" style="width:56px"></label></div>`;
  if (type === "dates") return `<div class="field-row"><label>From <input type="date" class="pset-field" data-idx="${idx}" data-k="fromDate" value="${esc(s.fromDate || "2026-01-01")}"></label><label>To <input type="date" class="pset-field" data-idx="${idx}" data-k="toDate" value="${esc(s.toDate || "2026-01-05")}"></label><label>Step (days) <input type="number" class="pset-field" data-idx="${idx}" data-k="step" data-num="1" min="1" value="${s.step ?? 1}" style="width:54px"></label><label>Format <select class="pset-field" data-idx="${idx}" data-k="dateFormat">${INTRUDER_DATE_FORMATS.map(([v, l]) => `<option value="${v}" ${s.dateFormat === v ? "selected" : ""}>${l}</option>`).join("")}</select></label></div>`;
  if (type === "brute_forcer") return `<div class="field-row"><label>Charset <input type="text" class="pset-field" data-idx="${idx}" data-k="charset" value="${esc(s.charset || "")}" placeholder="abcdefghijklmnopqrstuvwxyz0123456789" style="width:200px;font-family:var(--mono)"></label><label>Min len <input type="number" class="pset-field" data-idx="${idx}" data-k="minLen" data-num="1" min="1" value="${s.minLen ?? 1}" style="width:56px"></label><label>Max len <input type="number" class="pset-field" data-idx="${idx}" data-k="maxLen" data-num="1" min="1" value="${s.maxLen ?? 2}" style="width:56px"></label></div><div class="hint">Generates all combinations of the charset for lengths min..max. Keep short (large spaces explode quickly).</div>`;
  if (type === "null_payloads") return `<div class="field-row"><label>Count <input type="number" class="pset-field" data-idx="${idx}" data-k="count" data-num="1" min="1" max="10000" value="${s.count ?? 5}" style="width:70px"></label><span class="hint">Sends the same request N times with an empty payload.</span></div>`;
  // R78 B3 (P1-13) generators + directory payload lists
  if (type === "directory_file") {
    const files = Array.isArray(s.dirFiles) ? s.dirFiles : [];
    const fileOpts = files.length
      ? files.map((f) => `<option value="${esc(f.name)}" ${s.file === f.name ? "selected" : ""}>${esc(f.name)} · ${f.lines} line(s)</option>`).join("")
      : `<option value="">— list the directory first —</option>`;
    return `<div class="field-row"><label>Directory <input type="text" class="pset-field wide" data-idx="${idx}" data-k="dir" value="${esc(s.dir || "")}" placeholder="C:\\payloads" spellcheck="false"></label><button type="button" class="btn sm pset-listdir" data-idx="${idx}">List files</button></div><div class="field-row"><label>File <select class="pset-field" data-idx="${idx}" data-k="file">${fileOpts}</select></label>${files.length ? `<span class="hint" id="pset-dir-status">${esc(s.dirStatus || `${files.length} file(s)`)}</span>` : ""}</div>`;
  }
  if (type === "custom_iterator") return `<div class="field-row"><label>Template <input type="text" class="pset-field" data-idx="${idx}" data-k="template" value="${esc(s.template || "")}" placeholder="{0}-{1}" spellcheck="false"></label></div><textarea class="pset-field" data-idx="${idx}" data-k="partsText" spellcheck="false" placeholder="one part per line: a,b,c  or  1-5  or  1-9:2">${esc(s.partsText || "")}</textarea><div class="hint">Each line is one position. A line with commas is a value list; <span class="mono">1-5</span> or <span class="mono">1-9:2</span> is a numeric range. The template uses {0}, {1}, … and defaults to concatenating the parts.</div>`;
  if (type === "character_substitution") return `<div class="field-row"><label>Base <input type="text" class="pset-field" data-idx="${idx}" data-k="base" value="${esc(s.base || "")}" placeholder="admin" spellcheck="false"></label><label>Substitutions <input type="text" class="pset-field" data-idx="${idx}" data-k="subs" value="${esc(s.subs || "")}" placeholder="aA0!" spellcheck="false"></label></div><div class="hint">Each character position of the base is replaced with each substitution character.</div>`;
  if (type === "illegal_unicode") return `<div class="field-row"><label>Count <input type="number" class="pset-field" data-idx="${idx}" data-k="count" data-num="1" min="0" max="18" value="${s.count ?? 0}" style="width:70px"></label><span class="hint">0 = the whole fixed set (overlong UTF-8, surrogates, percent-encoded forms, bidi/fullwidth lookalikes).</span></div>`;
  if (type === "username_generator") return `<textarea class="pset-field" data-idx="${idx}" data-k="namesText" spellcheck="false" placeholder="one name per line&#10;John Doe&#10;jane.doe">${esc(s.namesText || "")}</textarea><div class="field-row"><label>Numeric suffixes <input type="number" class="pset-field" data-idx="${idx}" data-k="numericSuffix" data-num="1" min="0" max="20" value="${s.numericSuffix ?? 0}" style="width:70px"></label><span class="hint">first.last, flast, f.last, first_last, firstlast — 0 = no numeric suffixes.</span></div>`;
  if (type === "bit_flipper") return `<div class="field-row"><label>Base <input type="text" class="pset-field" data-idx="${idx}" data-k="base" value="${esc(s.base || "")}" placeholder="A" spellcheck="false"></label><span class="hint">One payload per bit of every base byte (base length × 8).</span></div>`;
  if (type === "recursive_grep") return `<div class="field-row"><label>Pattern <input type="text" class="pset-field" data-idx="${idx}" data-k="pattern" value="${esc(s.pattern || "")}" placeholder="next=([\\w-]+)" spellcheck="false"></label><label>Max rounds <input type="number" class="pset-field" data-idx="${idx}" data-k="maxDepth" data-num="1" min="1" max="5" value="${s.maxDepth ?? 1}" style="width:64px"></label></div><textarea class="pset-values" data-idx="${idx}" spellcheck="false" placeholder="seed payloads, one per line">${esc(s.valuesText || "")}</textarea><div class="hint">Seeds are sent first; each match of the pattern in a response body becomes a payload for the next round.</div>`;
  return `<div class="hint">Unsupported payload type in saved config: ${esc(type)}</div>`;
}

function bindIntruderSavedControls(root) {
  const it = state.intruder;
  const el = root || $("#it-right");
  if (!el) return;
  const savedSel = el.querySelector("#it-saved");
  if (savedSel) savedSel.addEventListener("change", (e) => {
    const id = Number(e.target.value) || 0;
    it.selectedAttackId = id;
    if (!id) return;
    const cfg = (it.savedAttacks || []).find((c) => c.id === id);
    if (cfg) { applyIntruderConfig(cfg); renderIntruderView(); toast(`Loaded attack “${cfg.name}”`, "ok"); }
  });
  const bind = (sel, fn) => { const b = el.querySelector(sel); if (b) b.addEventListener("click", fn); };
  bind("#it-save-attack", saveCurrentIntruderAttack);
  bind("#it-delete-attack", deleteSelectedIntruderAttack);
  bind("#it-export-attack", exportSelectedIntruderAttack);
  bind("#it-import-attack", importIntruderAttack);
}

function renderIntruderRight() {
  const el = $("#it-right");
  if (!el) return;
  const it = state.intruder;
  const setsHtml = it.payloadSets.map((s, idx) => {
    const type = s.type || "list";
    const opts = INTRUDER_PAYLOAD_TYPES.map(([v, l]) => `<option value="${v}" ${type === v ? "selected" : ""}>${l}</option>`).join("") + INTRUDER_UNSUPPORTED_TYPES.map(([v, l]) => `<option value="${v}" disabled>${l} (not yet)</option>`).join("");
    const listOps = type === "list" ? `<div class="pset-ops"><button type="button" class="btn sm pset-op" data-idx="${idx}" data-op="paste" title="Append lines from the clipboard">Paste</button><button type="button" class="btn sm pset-op" data-idx="${idx}" data-op="load" title="Load a text file: one payload per line">Load…</button><button type="button" class="btn sm pset-op" data-idx="${idx}" data-op="remove" title="Remove the selected lines (or the last line)">Remove</button><button type="button" class="btn sm pset-op" data-idx="${idx}" data-op="clear" title="Empty this payload list">Clear</button><button type="button" class="btn sm pset-op" data-idx="${idx}" data-op="dedupe" title="Remove duplicate payloads">Deduplicate</button></div><div class="pset-addrow"><input type="text" class="pset-item" data-idx="${idx}" placeholder="Enter a new item" spellcheck="false" autocomplete="off"><button type="button" class="btn sm pset-add-btn" data-idx="${idx}">Add</button></div>` : "";
    return `<div class="pset">
      <div class="pset-head"><span class="pset-title">Payload position ${idx + 1}</span><select class="pset-type" data-idx="${idx}" title="Payload type for this set">${opts}</select>${it.payloadSets.length > 1 ? `<button type="button" class="btn sm pset-remove" data-idx="${idx}">Remove</button>` : ""}</div>${psetFieldsHtml(s, idx)}${listOps}</div>`;
  }).join("");
  const pools = it.resourcePools || [];
  const selectedPool = Number(it.resourcePoolId || 0);
  const poolOpts = `<option value="0">Default options (no pool)</option>` + pools.map((p) => `<option value="${p.id}">${esc(p.name)} · ${p.maxConcurrent} conc · ${p.delayMs} ms${p.randomDelayMs ? ` +0-${p.randomDelayMs} ms` : ""}${p.throttleCodes ? ` · throttle ${esc(p.throttleCodes)}` : ""}</option>`).join("");
  let poolEditor = "";
  if (it.poolDraft) {
    const d = it.poolDraft;
    poolEditor = `<div class="pset"><div class="pset-head"><span class="pset-title">${d.id ? "Edit resource pool" : "New resource pool"}</span></div>
      <div class="field-row"><label>Name <input type="text" id="pool-name" value="${esc(d.name || "")}" style="width:130px"></label><label>Max concurrent <input type="number" id="pool-max" min="1" max="64" value="${d.maxConcurrent || 8}" style="width:56px"></label><label>Delay ms <input type="number" id="pool-delay" min="0" value="${d.delayMs || 0}" style="width:62px"></label><label>Random delay ms <input type="number" id="pool-random" min="0" value="${d.randomDelayMs || 0}" style="width:62px"></label></div>
      <div class="field-row"><label>Throttle status codes (CSV) <input type="text" id="pool-throttle" value="${esc(d.throttleCodes || "")}" placeholder="429,503" style="width:120px"></label></div>
      <div class="settings-actions"><button type="button" class="btn sm primary" id="pool-save">Save pool</button><button type="button" class="btn sm" id="pool-cancel">Cancel</button></div></div>`;
  }
  const poolEditorButtons = `<div class="settings-actions"><button type="button" class="btn sm" id="pool-new">+ New pool</button>${selectedPool ? `<button type="button" class="btn sm" id="pool-edit">Edit selected pool</button>` : ""}</div>`;
  const posCount = intruderPositionCount(it);
  const payloadCount = it.payloadSets.reduce((a, s) => a + intruderPayloadCount(s), 0);
  const requestCount = intruderRequestCountEstimate(it);
  const firstType = (it.payloadSets[0] && it.payloadSets[0].type) || "list";
  const firstTypeOpts = INTRUDER_PAYLOAD_TYPES.map(([v, l]) => `<option value="${v}" ${firstType === v ? "selected" : ""}>${l}</option>`).join("") + INTRUDER_UNSUPPORTED_TYPES.map(([v, l]) => `<option value="${v}" disabled>${l} (not yet)</option>`).join("");
  el.innerHTML = `
    <details class="ipanel" open id="it-sec-payloads"><summary>Payloads</summary><div class="ipanel-body">
      <div class="it-psum">
        <label>Payload position <select id="it-pos-filter"><option value="all">All payload positions${posCount ? ` (${posCount})` : ""}</option>${Array.from({ length: posCount }, (_, i) => `<option value="${i}">Payload position ${i + 1}</option>`).join("")}</select></label>
        <label>Payload type <select id="it-type-summary">${firstTypeOpts}</select></label>
        <div class="it-pcounts"><span>Payload count: <b id="it-payload-count">${payloadCount}</b></span><span>Request count: <b id="it-request-count">${requestCount}</b></span></div>
      </div>
      ${setsHtml}
      <button type="button" class="btn sm" id="it-add-set">+ Add payload set</button>
      <div class="hint">Payloads fill the highlighted <span class="mono">~…~</span> positions in the template above. Extra positions cycle through sets.</div>
    </div></details>
    <details class="ipanel" open id="it-sec-processing"><summary>Payload processing</summary><div class="ipanel-body">
      <div class="hint">One rule per line: <span class="mono">prefix:text</span>, <span class="mono">suffix:text</span>, <span class="mono">replace:find=&gt;new</span>, <span class="mono">regex_replace:find=&gt;new</span>, <span class="mono">upper</span>, <span class="mono">lower</span>, <span class="mono">trim</span>, <span class="mono">url_encode</span>, <span class="mono">base64_encode</span>.</div>
      <textarea id="it-processing" rows="3" spellcheck="false" placeholder="prefix:&#10;upper">${esc(it.processingText || "")}</textarea>
    </div></details>
    <details class="ipanel" open id="it-sec-settings"><summary>Settings</summary><div class="ipanel-body">
      <div class="it-saved-block" id="it-saved-block">
        <div class="it-saved-title">Saved attacks</div>
        <div class="field-row it-saved-row"><label class="inline">Saved attack <select id="it-saved" style="max-width:210px"></select></label></div>
        <div class="field-row it-saved-btns">
          <button type="button" class="btn sm primary" id="it-save-attack" title="Save current request, payload sets, processing and options to this project">Save attack</button>
          <button type="button" class="btn sm danger" id="it-delete-attack" title="Delete the selected saved attack">Delete</button>
          <button type="button" class="btn sm" id="it-export-attack" title="Export the selected saved attack to a JSON file">Export…</button>
          <button type="button" class="btn sm" id="it-import-attack" title="Import a saved attack from a dkproxy JSON file">Import…</button>
        </div>
        <div class="hint">Save the current request, payload sets, processing and options to this project — saved attacks stay available from this list.</div>
      </div>
      <div class="field-row"><label>Concurrency <input type="number" id="it-concurrency" min="1" max="64" value="${it.concurrency || 8}" style="width:56px"></label><label>Delay (ms) <input type="number" id="it-delay" min="0" value="${it.delayMs || 0}" style="width:62px"></label><label>Max requests <input type="number" id="it-max" min="1" value="${it.maxRequests || 1000}" style="width:72px"></label></div>
      <div class="field-row"><label class="inline"><input type="checkbox" id="it-follow" ${it.followRedirects ? "checked" : ""}> Follow redirects</label><label>Retries on network failure <input type="number" id="it-retries" min="0" max="10" value="${it.retries || 0}" style="width:52px"></label><label>Retry delay (ms) <input type="number" id="it-retry-delay" min="0" value="${it.retryDelayMs || 100}" style="width:64px"></label></div>
      <label class="inline" title="Store each request and its response in the project traffic log so results can show the Request/Response viewer and Send-to actions"><input type="checkbox" id="it-record" ${it.recordFlows ? "checked" : ""}> Record results as flows <span class="muted small">(for Request/Response viewer &amp; Send to)</span></label>
      <label>Grep – match (one regex per line)<textarea id="it-grep" rows="2" spellcheck="false">${esc(it.grepMatch || "")}</textarea></label>
      <label>Grep – extract (one regex per line, capture group 1)<textarea id="it-extract" rows="2" spellcheck="false" placeholder="token=([A-Za-z0-9_-]+)">${esc(it.grepExtract || "")}</textarea></label>
      <div class="field-row" style="margin-top:4px">
        <label class="inline" title="Grep – Payloads: flag any payload that is reflected in the response"><input type="checkbox" id="it-grep-payloads" ${it.grepPayloads ? "checked" : ""}> Grep – Payloads (reflected)</label>
        <label class="inline" title="Make Grep – match / extract case sensitive (default: case-insensitive, like Burp)"><input type="checkbox" id="it-grep-case" ${it.grepCaseSensitive ? "checked" : ""}> Case sensitive</label>
        <label class="inline" title="Search only the response body (ignore response headers)"><input type="checkbox" id="it-grep-exclude-headers" ${it.grepExcludeHeaders ? "checked" : ""}> Exclude response headers</label>
      </div>
      <div class="field-row" style="margin-top:5px">
        <label class="inline" title="Pause the attack when a result matches any Grep – match regex"><input type="checkbox" id="it-auto-match" ${it.autoPauseOnMatch ? "checked" : ""}> Auto-pause on grep match</label>
        <label class="inline" title="Pause the attack when a request errors or returns HTTP 5xx"><input type="checkbox" id="it-auto-error" ${it.autoPauseOnError ? "checked" : ""}> Auto-pause on error / 5xx</label>
      </div>
      <div class="hint" style="margin-top:3px">Auto-pause keeps the attack open: in-flight requests finish, new requests wait until you click <b>Resume</b> or <b>Stop</b>. Auto-pause on grep match needs at least one Grep – match regex. Results so far can be reviewed while paused.</div>
    </div></details>
    <details class="ipanel" open id="it-sec-pool"><summary>Resource pool</summary><div class="ipanel-body">
      <label>Use existing pool <select id="it-pool">${poolOpts}</select></label>
      <div class="hint">A selected pool overrides Concurrency/Delay above, adds a random delay (0..N ms per request) and applies a 1 s back-off for listed throttle status codes. Leave “Default options” to use the fields above.</div>
      ${poolEditor}
      ${poolEditorButtons}
      <div class="hint" id="it-pool-active"></div>
    </div></details>
    <details class="ipanel" id="it-sec-plan"><summary>Attack plan</summary><div class="ipanel-body"><div class="hint">Positions are detected from <span class="mono">~…~</span> markers when the attack runs. Directory payload lists read one file out of a chosen folder (the server resolves the path and refuses traversal). Recursive grep sends its seeds first and feeds matches from each response body back in for up to Max rounds.</div></div></details>`;
  // payload set bindings
  el.querySelectorAll(".pset-type").forEach((sel) => sel.addEventListener("change", (e) => { it.payloadSets[Number(e.target.dataset.idx)].type = e.target.value; renderIntruderRight(); }));
  el.querySelectorAll(".pset-values").forEach((ta) => ta.addEventListener("input", (e) => { it.payloadSets[Number(e.target.dataset.idx)].valuesText = e.target.value; updateIntruderSummaryCounts(); }));
  el.querySelectorAll(".pset-field").forEach((inp) => {
    const ev = inp.tagName === "SELECT" ? "change" : "input";
    inp.addEventListener(ev, (e) => {
      const idx = Number(e.target.dataset.idx), k = e.target.dataset.k;
      const v = e.target.dataset.num ? parseInt(e.target.value, 10) || 0 : e.target.value;
      it.payloadSets[idx][k] = v;
      updateIntruderSummaryCounts();
    });
  });
  el.querySelectorAll(".pset-remove").forEach((b) => b.addEventListener("click", (e) => { it.payloadSets.splice(Number(b.dataset.idx), 1); renderIntruderRight(); }));
  // R78 B3: resolve a payload directory server-side and offer its files.
  el.querySelectorAll(".pset-listdir").forEach((b) => b.addEventListener("click", async () => {
    const idx = Number(b.dataset.idx);
    const set = it.payloadSets[idx]; if (!set) return;
    try {
      const files = await App.ListPayloadDirectory(set.dir || "");
      set.dirFiles = Array.isArray(files) ? files : [];
      if ((!set.file || !set.dirFiles.some((f) => f.name === set.file)) && set.dirFiles.length) set.file = set.dirFiles[0].name;
      set.dirStatus = set.dirFiles.length ? `${set.dirFiles.length} file(s) in ${set.dir || ""}` : "no usable files in that directory";
      renderIntruderRight();
    } catch (e) {
      set.dirFiles = []; set.dirStatus = errorMsg(e);
      renderIntruderRight(); toast(errorMsg(e), "error");
    }
  }));
  const addSet = $("#it-add-set"); if (addSet) addSet.addEventListener("click", () => { it.payloadSets.push(newIntruderPayloadSet()); renderIntruderRight(); });
  // payload list operations: Paste / Load… / Remove / Clear / Deduplicate + Add item
  el.querySelectorAll(".pset-op").forEach((b) => b.addEventListener("click", () => {
    const idx = Number(b.dataset.idx), op = b.dataset.op;
    const set = it.payloadSets[idx]; if (!set) return;
    const linesOf = () => String(set.valuesText || "").split(/\r?\n/).filter((x, i, arr) => !(i === arr.length - 1 && x === ""));
    const ta = el.querySelector(`.pset-values[data-idx="${idx}"]`);
    const write = (lines) => { set.valuesText = lines.join("\n"); renderIntruderRight(); };
    if (op === "clear") write([]);
    else if (op === "dedupe") { const before = linesOf().length; const uniq = Array.from(new Set(linesOf())); write(uniq); toast(`Deduplicated payload list — ${before - uniq.length} duplicate(s) removed`, "ok"); }
    else if (op === "remove") {
      const ls = linesOf(); if (!ls.length) return;
      if (ta && ta.selectionEnd > ta.selectionStart) {
        const selected = ta.value.slice(ta.selectionStart, ta.selectionEnd);
        const selLines = selected.split(/\r?\n/);
        const keep = ls.filter((x) => !selLines.includes(x));
        write(keep);
      } else { ls.pop(); write(ls); }
    } else if (op === "paste") {
      const done = (txt) => { const add = String(txt || "").split(/\r?\n/).filter((x) => x !== ""); if (!add.length) { toast("Clipboard has no text", "error"); return; } write(linesOf().concat(add)); toast(`Pasted ${add.length} payload(s)`, "ok"); };
      if (navigator.clipboard && navigator.clipboard.readText) navigator.clipboard.readText().then(done).catch(() => toast("Clipboard access is not available — focus the list and press Ctrl+V to paste", "error"));
      else toast("Clipboard access is not available — focus the list and press Ctrl+V to paste", "error");
    } else if (op === "load") {
      const fi = document.createElement("input"); fi.type = "file"; fi.accept = ".txt,.lst,.csv,text/plain"; fi.style.display = "none";
      fi.addEventListener("change", () => { const f = fi.files && fi.files[0]; if (!f) return; const rd = new FileReader(); rd.onload = () => { const add = String(rd.result || "").split(/\r?\n/).filter((x) => x !== ""); write(linesOf().concat(add)); toast(`Loaded ${add.length} payload(s) from ${f.name}`, "ok"); }; rd.readAsText(f); });
      document.body.appendChild(fi); fi.click(); setTimeout(() => fi.remove(), 1000);
    }
  }));
  const addPayloadItem = (idx) => {
    const inp = el.querySelector(`.pset-item[data-idx="${idx}"]`); const set = it.payloadSets[idx]; if (!inp || !set) return;
    const v = inp.value.trim(); if (!v) { inp.focus(); return; }
    const cur = String(set.valuesText || ""); const ls = cur ? cur.split(/\r?\n/).filter((x, i, arr) => !(i === arr.length - 1 && x === "")) : [];
    ls.push(v); set.valuesText = ls.join("\n"); renderIntruderRight();
    const again = el.querySelector(`.pset-item[data-idx="${idx}"]`); if (again) again.focus();
  };
  el.querySelectorAll(".pset-add-btn").forEach((b) => b.addEventListener("click", () => addPayloadItem(Number(b.dataset.idx))));
  el.querySelectorAll(".pset-item").forEach((inp) => inp.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); addPayloadItem(Number(inp.dataset.idx)); } }));
  const typeSummary = $("#it-type-summary");
  if (typeSummary) typeSummary.addEventListener("change", (e) => { if (it.payloadSets[0]) { it.payloadSets[0].type = e.target.value; renderIntruderRight(); } });
  const bindInput = (id, key, number = false) => { const x = $(id); if (x) x.addEventListener("input", (e) => { it[key] = number ? (parseInt(e.target.value, 10) || 0) : e.target.value; }); };
  bindInput("#it-processing", "processingText");
  bindInput("#it-concurrency", "concurrency", true);
  bindInput("#it-delay", "delayMs", true);
  bindInput("#it-max", "maxRequests", true);
  bindInput("#it-retries", "retries", true);
  bindInput("#it-retry-delay", "retryDelayMs", true);
  bindInput("#it-grep", "grepMatch");
  bindInput("#it-extract", "grepExtract");
  const bindCheck = (id, key) => { const x = $(id); if (x) x.addEventListener("change", (e) => { it[key] = e.target.checked; }); };
  bindCheck("#it-record", "recordFlows"); bindCheck("#it-follow", "followRedirects");
  bindCheck("#it-auto-match", "autoPauseOnMatch"); bindCheck("#it-auto-error", "autoPauseOnError");
  bindCheck("#it-grep-payloads", "grepPayloads"); bindCheck("#it-grep-case", "grepCaseSensitive"); bindCheck("#it-grep-exclude-headers", "grepExcludeHeaders");
  // resource pool bindings
  const poolSel = $("#it-pool");
  if (poolSel) poolSel.addEventListener("change", (e) => { it.resourcePoolId = Number(e.target.value) || 0; it.poolDraft = null; renderIntruderRight(); });
  const poolNew = $("#pool-new"); if (poolNew) poolNew.addEventListener("click", () => { it.poolDraft = { id: 0, name: "", maxConcurrent: 8, delayMs: 0, randomDelayMs: 0, throttleCodes: "" }; renderIntruderRight(); });
  const poolEdit = $("#pool-edit"); if (poolEdit) poolEdit.addEventListener("click", () => { const p = (it.resourcePools || []).find((x) => x.id === Number(it.resourcePoolId || 0)); if (p) { it.poolDraft = clone(p); renderIntruderRight(); } });
  const poolCancel = $("#pool-cancel"); if (poolCancel) poolCancel.addEventListener("click", () => { it.poolDraft = null; renderIntruderRight(); });
  const poolSave = $("#pool-save");
  if (poolSave) poolSave.addEventListener("click", async () => {
    const d = it.poolDraft || {};
    d.name = ($("#pool-name")?.value || "").trim() || "Resource pool";
    d.maxConcurrent = parseInt($("#pool-max")?.value, 10) || 8;
    d.delayMs = Math.max(0, parseInt($("#pool-delay")?.value, 10) || 0);
    d.randomDelayMs = Math.max(0, parseInt($("#pool-random")?.value, 10) || 0);
    d.throttleCodes = ($("#pool-throttle")?.value || "").trim();
    try {
      const saved = await App.SaveResourcePool(d);
      it.poolDraft = null; it.resourcePoolId = saved.id; it.metaLoaded = false;
      await ensureIntruderMeta(true);
      renderIntruderRight();
      toast(`Resource pool “${saved.name}” saved`, "ok");
    } catch (e) { toast(errorMsg(e), "error"); }
  });
  bindIntruderSavedControls(el);
  populateIntruderMetaSelects();
}

function buildIntruderPayloadSets() {
  const out = [];
  for (const s of state.intruder.payloadSets) {
    const type = s.type || "list";
    const base = { type, values: [], path: "", from: 0, to: 0, step: 0, pad: 0, caseMode: "", charset: "", minLen: 0, maxLen: 0, dateFormat: "", fromDate: "", toDate: "", count: 0 };
    const lines = () => String(s.valuesText || "").split(/\r?\n/).map((x) => x).filter((x) => x !== "");
    if (type === "list") { base.values = lines(); }
    else if (type === "file") { base.path = s.path || ""; }
    else if (type === "numbers") { base.from = Number(s.from) || 0; base.to = Number(s.to) || 0; base.step = Number(s.step) || 1; base.pad = Number(s.pad) || 0; }
    else if (type === "case_modification") { base.values = lines(); base.caseMode = s.caseMode || "upper"; }
    else if (type === "character_frobber") { base.values = lines(); base.charset = s.charset || ""; }
    else if (type === "character_blocks") { base.charset = s.charset || ""; base.minLen = Number(s.minLen) || 1; base.maxLen = Number(s.maxLen) || 2; }
    else if (type === "dates") { base.fromDate = s.fromDate || ""; base.toDate = s.toDate || ""; base.step = Number(s.step) || 1; base.dateFormat = s.dateFormat || "yyyy-MM-dd"; }
    else if (type === "brute_forcer") { base.charset = s.charset || ""; base.minLen = Number(s.minLen) || 1; base.maxLen = Number(s.maxLen) || 2; }
    else if (type === "null_payloads") { base.count = Number(s.count) || 1; }
    // R78 B3
    else if (type === "directory_file") { base.dir = s.dir || ""; base.file = s.file || ""; }
    else if (type === "custom_iterator") { base.template = s.template || ""; base.parts = parseIteratorParts(s.partsText).map((p) => ({ values: p.values })); }
    else if (type === "character_substitution") { base.base = s.base || ""; base.subs = s.subs || ""; }
    else if (type === "illegal_unicode") { base.count = Number(s.count) || 0; }
    else if (type === "username_generator") { base.names = String(s.namesText || "").split(/\r?\n/).map((x) => x.trim()).filter(Boolean); base.numericSuffix = Number(s.numericSuffix) || 0; }
    else if (type === "bit_flipper") { base.base = s.base || ""; }
    else if (type === "recursive_grep") { base.seed = lines(); base.pattern = s.pattern || ""; base.maxDepth = Number(s.maxDepth) || 1; }
    else { base.values = lines(); }
    out.push(base);
  }
  return out;
}

function buildIntruderPayload() {
  const it = state.intruder;
  const scheme = it.request.scheme === "https" ? "https" : "http";
  const port = parseInt(it.request.port, 10) || defaultPort(scheme);
  return {
    request: { scheme, host: it.request.host, port, method: it.request.method || "GET", path: it.request.path || "/", headers: it.request.headers || [], bodyText: it.request.bodyText || "", protocol: normalizeProtocol(it.request.protocol) },
    options: {
      attackType: it.attackType || "sniper", payloadSets: buildIntruderPayloadSets(), processing: parseProcessing(it.processingText),
      concurrency: parseInt(it.concurrency, 10) || 8, delayMs: parseInt(it.delayMs, 10) || 0, maxRequests: parseInt(it.maxRequests, 10) || 1000,
      grepMatch: String(it.grepMatch || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean), grepExtract: (String(it.grepExtract || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0] || ""),
      grepExtractAll: String(it.grepExtract || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean), grepPayloads: !!it.grepPayloads, grepCaseSensitive: !!it.grepCaseSensitive, grepExcludeHeaders: !!it.grepExcludeHeaders,
      recordFlows: !!it.recordFlows, followRedirects: !!it.followRedirects, retries: parseInt(it.retries, 10) || 0, retryDelayMs: parseInt(it.retryDelayMs, 10) || 0,
      resourcePoolId: Number(it.resourcePoolId) || 0,
      autoPauseOnMatch: !!it.autoPauseOnMatch,
      autoPauseOnError: !!it.autoPauseOnError,
      resultOrder: it.resultOrder || "plan",
      resultColumns: (it.resultColumns && it.resultColumns.length) ? it.resultColumns : ["payloads", "status", "duration", "length", "grep"],
    },
  };
}

async function saveCurrentIntruderAttack() {
  const it = state.intruder;
  if (it.editor) it.editor.getDraft();
  const suggested = it.attackName || `${it.attackType || "sniper"} ${String(it.request.method || "GET").toUpperCase()} ${it.request.host || ""}${it.request.path || ""}`.slice(0, 60);
  const name = await appPrompt({ title: "Save attack as", label: "Attack name", value: suggested, okLabel: "Save" });
  if (name === null) return;
  const clean = name.trim() || "Untitled attack";
  try {
    const payload = buildIntruderPayload();
    const saved = await App.SaveIntruderAttack({ id: 0, name: clean, request: payload.request, options: payload.options, updatedAt: 0 });
    it.attackName = saved.name;
    const tab = activeIntruderTab();
    if (tab) tab.name = saved.name;
    renderIntruderTabsBar();
    it.metaLoaded = false;
    await ensureIntruderMeta(true);
    it.selectedAttackId = saved.id;
    populateIntruderMetaSelects();
    toast(`Attack saved: ${saved.name}`, "ok");
  } catch (e) { toast(errorMsg(e), "error"); }
}

async function deleteSelectedIntruderAttack() {
  const it = state.intruder;
  const id = Number(it.selectedAttackId || 0);
  if (!id) { toast("Select a saved attack first", "error"); return; }
  const cfg = (it.savedAttacks || []).find((c) => c.id === id);
  if (!(await appConfirm({ title: "Delete saved attack", message: `Delete saved attack “${cfg ? cfg.name : id}”?`, okLabel: "Delete" }))) return;
  try {
    await App.DeleteIntruderAttack(id);
    it.selectedAttackId = 0; it.metaLoaded = false;
    await ensureIntruderMeta(true);
    populateIntruderMetaSelects();
    toast("Saved attack deleted");
  } catch (e) { toast(errorMsg(e), "error"); }
}

function updateIntruderRunButtons() {
  const it = state.intruder;
  const start = $("#it-start");
  if (start) { start.disabled = !!it.busy; start.textContent = it.busy ? "Running…" : "Start attack"; }
  const pause = $("#it-pause");
  if (pause) { pause.disabled = !it.busy; pause.textContent = it.paused ? "Resume" : "Pause"; pause.title = it.paused ? "Resume the paused attack" : "Pause new requests after in-flight requests finish"; }
  const stop = $("#it-stop");
  if (stop) { stop.disabled = !it.busy; stop.textContent = it.stopping ? "Stopping…" : "Stop"; }
  const banner = $("#it-pause-banner");
  if (banner) {
    if (it.busy && it.paused) {
      banner.hidden = false;
      banner.textContent = `Paused${it.pauseReason ? " — " + it.pauseReason : ""} · in-flight requests finish; no new requests start. Resume or Stop.`;
    } else { banner.hidden = true; banner.textContent = ""; }
  }
  const st = $("#it-status");
  if (st) {
    if (it.busy) st.textContent = it.stopping ? "Stopping…" : it.paused ? `Paused${it.pauseReason ? " — " + it.pauseReason : ""}` : (it.status || "Running attack…");
    else st.textContent = it.status || "";
  }
}

function stopIntruderPolling() {
  const it = state.intruder;
  if (it.pollTimer) { clearInterval(it.pollTimer); it.pollTimer = null; }
}

function startIntruderPolling(runKey) {
  const it = state.intruder;
  stopIntruderPolling();
  it.pollTimer = setInterval(async () => {
    try {
      const st = await App.GetIntruderRunStatus(runKey);
      if (it.runKey !== runKey || !it.busy) return;
      if (st && st.running && st.paused && !it.paused) {
        it.paused = true; it.pauseReason = st.reason || "Paused"; it.pausedIndex = st.pausedIndex;
        updateIntruderRunButtons();
        toast(st.autoPaused ? `Intruder paused: ${st.reason}` : "Intruder paused", "ok");
      } else if (st && st.running && !st.paused && it.paused) {
        it.paused = false; it.pauseReason = ""; it.pausedIndex = -1;
        updateIntruderRunButtons();
      }
    } catch (_) {}
  }, 180);
}

async function toggleIntruderPause() {
  const it = state.intruder;
  if (!it.busy || !it.runKey) return;
  try {
    if (it.paused) {
      await App.ResumeIntruder(it.runKey);
      it.paused = false; it.pauseReason = ""; it.pausedIndex = -1;
      updateIntruderRunButtons();
      toast("Resuming attack…", "ok");
    } else {
      const ok = await App.PauseIntruder(it.runKey);
      if (ok) toast("Pausing after in-flight requests…", "ok");
    }
  } catch (e) { toast(errorMsg(e), "error"); }
}

async function stopIntruderAttack() {
  const it = state.intruder;
  if (!it.busy || !it.runKey) return;
  it.stopping = true;
  updateIntruderRunButtons();
  try {
    await App.StopIntruder(it.runKey);
    toast("Stopping attack — unsent requests will be skipped", "ok");
  } catch (e) { it.stopping = false; updateIntruderRunButtons(); toast(errorMsg(e), "error"); }
}

async function startIntruderAttack() {
  const it = state.intruder;
  if (it.busy) return;
  if (!it.request.host) { toast("Host is required", "error"); return; }
  if (it.editor) it.editor.getDraft();
  for (let i = 0; i < it.payloadSets.length; i++) {
    const s = it.payloadSets[i];
    const lines = String(s.valuesText || "").split(/\r?\n/).filter((l) => l !== "");
    if ((s.type === "list" || s.type === "case_modification" || s.type === "character_frobber") && !lines.length) { toast(`Set ${i + 1}: provide at least one ${s.type === "list" ? "payload value" : "base value"}`, "error"); return; }
    if (s.type === "numbers" && Number(s.step) === 0) { toast(`Set ${i + 1}: step must not be zero`, "error"); return; }
    if (s.type === "file" && !String(s.path || "").trim()) { toast(`Set ${i + 1}: file path is required`, "error"); return; }
    if (s.type === "brute_forcer" && (!String(s.charset || "").trim() || Number(s.maxLen) < Number(s.minLen))) { toast(`Set ${i + 1}: brute forcer needs a charset and max length ≥ min length`, "error"); return; }
    if (s.type === "character_blocks" && Number(s.maxLen) < Number(s.minLen)) { toast(`Set ${i + 1}: character blocks max length must be ≥ min length`, "error"); return; }
  }
  if (it.editor) it.editor.getDraft();
  const payload = buildIntruderPayload();
  const runKey = `it-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  it.runKey = runKey;
  it.busy = true; it.paused = false; it.pauseReason = ""; it.pausedIndex = -1; it.stopping = false;
  it.status = "Running attack…";
  // Clear any restored/last run so a new run is never mixed with stale results; the popup opens when it finishes.
  closeIntruderResultsPopup(false);
  it.result = null; it.displayedRunId = 0; it.resultPersisted = false; it.selectedResultIndex = null; it.resultFlowCache = {};
  updateIntruderResultsButton();
  populateIntruderRunSelect();
  const stEl = $("#it-status"); if (stEl) stEl.textContent = it.status;
  updateIntruderRunButtons();
  startIntruderPolling(runKey);
  try {
    const res = await App.RunIntruderWithKey(payload, runKey);
    it.result = res;
    it.displayedRunId = res.runId || 0;
    it.resultPersisted = false;
    if (res.error) it.status = "Error: " + res.error;
    else if (res.stopped) it.status = `${res.attackType || it.attackType} · ${res.completed || 0}/${res.totalRequests || 0} request(s) · stopped · ${(res.results || []).length} result(s)`;
    else it.status = `${res.attackType || it.attackType} · ${(res.positions || []).length} position(s) · ${res.totalRequests || 0} request(s)${res.paused ? " · paused during run" : ""}`;
    it.paused = false; it.pauseReason = "";
    updateIntruderResultsButton();
    openIntruderResultsPopup();
    refreshHealth().catch(() => {});
    await refreshIntruderRuns();
    if (res.error) toast(res.error, "error");
    else if (res.stopped) toast(`Attack stopped: ${res.completed || 0}/${res.totalRequests || 0} request(s) completed`, "ok");
    else if (res.paused) toast(`Attack finished after pause: ${res.completed || res.totalRequests || 0} request(s)`, "ok");
  } catch (e) { it.status = "Error: " + errorMsg(e); toast(errorMsg(e), "error"); }
  finally {
    stopIntruderPolling();
    if (it.runKey === runKey) { it.runKey = ""; }
    it.busy = false; it.paused = false; it.pauseReason = ""; it.pausedIndex = -1; it.stopping = false;
    updateIntruderRunButtons();
    const s = $("#it-status"); if (s) s.textContent = it.status;
    updateIntruderResultsButton();
    captureIntruderActiveTab();
  }
}

function populateIntruderRunSelect() {
  const it = state.intruder;
  const sel = $("#it-run-history");
  if (!sel) return;
  const runs = it.runs || [];
  sel.innerHTML = `<option value="0">${runs.length ? "— choose a saved run —" : "— no saved runs yet —"}</option>` + runs.map((r) => `<option value="${r.id}">#${r.id} · ${esc(r.attackType || "")} · ${esc(String(r.target || "").slice(0, 60))} · ${r.completed || 0}/${r.totalRequests || 0} · ${esc(r.status || "")}</option>`).join("");
  if (it.displayedRunId && runs.some((r) => r.id === it.displayedRunId)) sel.value = String(it.displayedRunId);
  else sel.value = "0";
}

async function loadIntruderRunsInitial() {
  const it = state.intruder;
  if (it.runsLoaded) { populateIntruderRunSelect(); return; }
  try {
    const runs = (await App.GetIntruderRuns(20)) || [];
    if (it.runsLoaded) return;
    it.runs = runs;
    it.runsLoaded = true;
    populateIntruderRunSelect();
    if (!it.result && !it.busy && it.runs.length) await loadIntruderRun(it.runs[0].id);
  } catch (_) { it.runsLoaded = true; }
}

async function refreshIntruderRuns() {
  const it = state.intruder;
  try { it.runs = (await App.GetIntruderRuns(20)) || []; it.runsLoaded = true; } catch (_) {}
  populateIntruderRunSelect();
}

async function loadIntruderRun(id) {
  const it = state.intruder;
  if (it.busy) { toast("Wait for the running attack to finish before loading a saved run", "error"); populateIntruderRunSelect(); return; }
  try {
    const run = await App.GetIntruderRun(id);
    if (it.busy) { populateIntruderRunSelect(); return; }
    if (!run || !run.id) { toast("Saved run not found", "error"); return; }
    it.result = { attackType: run.attackType, positions: [], totalRequests: run.totalRequests, results: run.results || [], error: run.error || "", stopped: run.stopped, paused: run.paused, completed: run.completed, runId: run.id };
    it.displayedRunId = run.id;
    it.resultPersisted = true;
    it.selectedResultIndex = null; it.resultFlowCache = {};
    it.status = `Saved run #${run.id} · ${run.attackType} · ${run.completed || 0}/${run.totalRequests || 0} request(s) · ${run.status}`;
    populateIntruderRunSelect();
    const sel = $("#it-run-history"); if (sel) sel.value = String(run.id);
      updateIntruderResultsButton();
    const st = $("#it-status"); if (st) st.textContent = it.status;
  } catch (e) { toast(errorMsg(e), "error"); }
}

async function exportSelectedIntruderAttack() {
  const it = state.intruder;
  const id = Number(($("#it-saved") && $("#it-saved").value) || it.selectedAttackId) || 0;
  if (!id) { toast("Select a saved attack first", "error"); return; }
  try {
    const p = await App.ExportIntruderAttack(id);
    if (p) toast("Saved attack exported: " + p, "ok");
  } catch (e) { if (!/cancel/i.test(errorMsg(e))) toast(errorMsg(e), "error"); }
}

async function importIntruderAttack() {
  try {
    const cfg = await App.ImportIntruderAttack();
    if (!cfg || !cfg.id) return;
    await ensureIntruderMeta(true);
    const it = state.intruder;
    it.selectedAttackId = cfg.id;
    applyIntruderConfig(cfg);
    populateIntruderMetaSelects();
    renderIntruderView();
    toast(`Imported attack “${cfg.name}”`, "ok");
  } catch (e) { if (!/cancel/i.test(errorMsg(e))) toast(errorMsg(e), "error"); }
}

// ---- Attack results popup (table + selected result Request | Response viewer) ----
// Results are shown in a floating popup (opened automatically when an attack finishes, or via
// the Results button / a Dashboard Intruder task). Every run is also attached to a Dashboard
// task (task.refId = run id) so closing the popup never loses the results.
function intruderPopupState() {
  const it = state.intruder;
  if (!it.popup) it.popup = { open: false, title: "", status: "", result: null, selectedIndex: null, flowCache: {}, runId: 0, taskId: 0, source: "" };
  return it.popup;
}

function ensureIntruderResultsPopupDom() {
  if ($("#it-result-popup")) return;
  const el = document.createElement("div");
  el.className = "it-popup-overlay"; el.id = "it-result-popup";
  el.setAttribute("role", "dialog"); el.setAttribute("aria-modal", "true"); el.setAttribute("aria-label", "Attack results");
  el.innerHTML = `<div class="it-popup">
      <div class="it-popup-head">
        <span class="it-popup-ico" aria-hidden="true">▤</span>
        <span class="it-popup-title">Attack results</span>
        <span class="it-popup-sub" id="it-popup-sub"></span>
        <span class="spacer"></span>
        <span class="muted small it-popup-run" id="it-popup-run"></span>
        <button type="button" class="btn sm" id="it-popup-close" title="Close the results popup (Esc) — the run stays attached to its Dashboard task">Close ×</button>
      </div>
      <div class="intruder-results-head" id="it-results-head">Attack results</div>
      <div class="it-results-body" id="it-results-body">
        <div class="table-wrap it-results-table" id="it-results-wrap"></div>
        <div class="it-result-detail" id="it-result-detail"></div>
      </div>
    </div>`;
  document.body.appendChild(el);
  ensureVerticalSplitter(el.querySelector("#it-results-body"), "intruder-results");
  el.addEventListener("mousedown", (e) => { if (e.target === el) closeIntruderResultsPopup(true); });
  const closeBtn = el.querySelector("#it-popup-close");
  if (closeBtn) closeBtn.addEventListener("click", () => closeIntruderResultsPopup(true));
}

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && $("#it-result-popup")) { e.preventDefault(); closeIntruderResultsPopup(true); }
});

function updateIntruderResultsButton() {
  const b = $("#it-open-results");
  if (!b) return;
  const it = state.intruder;
  const n = it.result && it.result.results ? it.result.results.length : 0;
  b.hidden = !it.result;
  b.textContent = it.result ? `▤ Results (${n})` : "▤ Results";
}

function showIntruderResultsPopup() {
  const pop = intruderPopupState();
  pop.open = true;
  ensureIntruderResultsPopupDom();
  const sub = $("#it-popup-sub"); if (sub) sub.textContent = pop.title ? "— " + pop.title : "";
  const runEl = $("#it-popup-run");
  if (runEl) runEl.textContent = pop.runId ? `run #${pop.runId}` + (pop.source === "dashboard" ? " · opened from Dashboard" : " · attached to the Dashboard task") : (pop.source === "dashboard" ? "opened from Dashboard" : "attached to the Dashboard task");
  renderIntruderResults();
}

function openIntruderResultsPopup() {
  const it = state.intruder;
  const pop = intruderPopupState();
  if (!it.result) { toast("No attack results yet — start an attack first", "error"); return; }
  const tab = activeIntruderTab();
  pop.result = it.result;
  pop.title = (tab && tab.name) || it.attackName || "Intruder";
  pop.status = it.status || "";
  pop.runId = it.displayedRunId || 0;
  pop.taskId = 0;
  pop.source = "intruder";
  pop.selectedIndex = null;
  pop.flowCache = {};
  showIntruderResultsPopup();
}

function closeIntruderResultsPopup(userClosed) {
  const pop = intruderPopupState();
  const el = $("#it-result-popup");
  if (el) el.remove();
  const wasOpen = pop.open;
  const src = pop.source;
  pop.open = false;
  if (userClosed && wasOpen && src === "intruder") {
    toast("Results closed — this run stays attached to its Dashboard task; open the task to view it again", "ok");
  }
}

// Open the results popup for a Dashboard Intruder task: loads the attached persisted run.
async function openIntruderTaskResults(task) {
  const pop = intruderPopupState();
  let run = null;
  if (task && task.refId) {
    try { run = await App.GetIntruderRun(task.refId); } catch (_) { run = null; }
  }
  if (!run && task) {
    // Older tasks created before refId existed: match a persisted run by its target text.
    try {
      const runs = (await App.GetIntruderRuns(50)) || [];
      const t = String(task.title || "");
      run = runs.find((r) => r.target && t.endsWith(String(r.target).trim())) || null;
    } catch (_) {}
  }
  if (!run || !run.id) { toast("No saved run is attached to this task — run the attack again to attach its results", "error"); return; }
  pop.result = { attackType: run.attackType, positions: [], totalRequests: run.totalRequests, results: run.results || [], error: run.error || "", stopped: run.stopped, paused: run.paused, completed: run.completed, runId: run.id };
  pop.title = task ? task.title : ((run.attackType || "Intruder") + " attack");
  pop.status = `Saved run #${run.id} · ${run.attackType || ""} · ${run.completed || 0}/${run.totalRequests || 0} request(s) · ${run.status || "finished"}`;
  pop.runId = run.id;
  pop.taskId = task ? task.id : 0;
  pop.source = "dashboard";
  pop.selectedIndex = null;
  pop.flowCache = {};
  showIntruderResultsPopup();
}

function renderIntruderResults() {
  const wrap = $("#it-results-wrap");
  const head = $("#it-results-head");
  const detail = $("#it-result-detail");
  if (!wrap || !head) return;
  const pop = intruderPopupState();
  const res = pop.result;
  if (!res) {
    pop.selectedIndex = null;
    head.innerHTML = `<span>Attack results</span><span class="muted small" style="font-weight:400">No attack run yet. Configure positions/payloads and click Start attack.</span>`;
    wrap.innerHTML = `<div class="empty">Attack results will appear here after you click <b>Start attack</b>.</div>`;
    if (detail) detail.innerHTML = "";
    return;
  }
  const results = res.results || [];
  // R78 B3 (P1-13) results options: row ordering + column visibility, persisted with the attack.
  const order = pop.resultOrder || state.intruder.resultOrder || "plan";
  const colList = (pop.resultColumns && pop.resultColumns.length ? pop.resultColumns : (state.intruder.resultColumns && state.intruder.resultColumns.length ? state.intruder.resultColumns : ["payloads", "status", "duration", "length", "grep"]));
  const col = (name) => colList.includes(name);
  const ordered = results.slice();
  if (order === "status") ordered.sort((a, b) => (Number(a.status) || 0) - (Number(b.status) || 0));
  else if (order === "length") ordered.sort((a, b) => (Number(a.bodyLen) || 0) - (Number(b.bodyLen) || 0));
  else if (order === "duration") ordered.sort((a, b) => (Number(a.durationMs) || 0) - (Number(b.durationMs) || 0));
  if (pop.selectedIndex == null || !results.some((r) => r.index === pop.selectedIndex)) pop.selectedIndex = results.length ? results[0].index : null;
  const anyFlow = results.some((r) => r.flowId);
  head.innerHTML = `<span>Attack results</span><span class="muted small" style="font-weight:400">${esc(pop.status || "")}</span><span class="spacer"></span><select id="it-result-order" title="Sort the result rows"><option value="plan" ${order === "plan" ? "selected" : ""}>Plan order</option><option value="status" ${order === "status" ? "selected" : ""}>Status</option><option value="length" ${order === "length" ? "selected" : ""}>Length</option><option value="duration" ${order === "duration" ? "selected" : ""}>Response time</option></select><span class="it-col-toggles">${[["payloads", "Payloads"], ["status", "Status"], ["duration", "Time"], ["length", "Length"], ["grep", "Grep"]].map(([v, l]) => `<label class="inline small"><input type="checkbox" class="it-col-toggle" data-col="${v}" ${col(v) ? "checked" : ""}> ${l}</label>`).join("")}</span><span class="row-count">${results.length} rows${results.length > 500 ? " (showing first 500)" : ""}</span>` + (anyFlow ? "" : ` <span class="muted small" style="font-weight:400">Enable “Record results as flows” in Settings to view request/response and send results to other tools.</span>`);
  if (res.error) {
    wrap.innerHTML = `<div class="callout error">${esc(res.error)}</div>`;
    if (detail) detail.innerHTML = "";
    return;
  }
  // Body preview is gone (the Request | Response viewer below the table shows the actual payload body).
  // Response time + Content length are explicit columns; grep match/extract appear right in the table
  // above the viewer when the run's grep produced values.
  const hasGrep = results.some((r) => (r.grepMatch && r.grepMatch.length) || (r.grepExtract && r.grepExtract.length) || (r.grepPayloads && r.grepPayloads.length));
  const hasGrepPayloads = results.some((r) => r.grepPayloads && r.grepPayloads.length);
  const grepHeads = hasGrep ? `<th title="Regex matches found in the response (headers + body unless excluded)">Grep match</th><th title="Values captured by the Grep – extract regex(es)">Grep extract</th>` + (hasGrepPayloads ? `<th title="Payloads reflected in the response (Grep – Payloads)">Grep payloads</th>` : "") : "";
  const grepCells = (r) => hasGrep ? `<td class="it-grep-match">${esc((r.grepMatch || []).join(", ")) || `<span class="muted">—</span>`}</td><td class="it-grep-extract">${esc((r.grepExtract || []).join(", ")) || `<span class="muted">—</span>`}</td>` + (hasGrepPayloads ? `<td class="it-grep-payloads">${esc((r.grepPayloads || []).join(", ")) || `<span class="muted">—</span>`}</td>` : "") : "";
  const rows = ordered.slice(0, 500).map((r) => `<tr data-idx="${r.index}" class="${r.index === pop.selectedIndex ? "selected" : ""}">
      <td class="num">${r.index + 1}</td>
      ${col("payloads") ? `<td>${esc((r.payloads || []).filter((x) => x !== "").join(" | "))}</td>` : ""}
      ${col("status") ? `<td class="num st-${String(r.status || 0)[0]}">${r.status || ""}${r.error ? `<br><span class="badge err">${esc(r.error)}</span>` : ""}${r.redirected ? `<br><span class="badge" title="Followed to ${esc(r.finalUrl || "")}">↪ ${esc((r.finalUrl || "").replace(/^https?:\/\/[^/]+/, ""))}</span>` : ""}</td>` : ""}
      ${col("duration") ? `<td class="num it-rt" title="Response time in milliseconds">${Number(r.durationMs) || 0} ms</td>` : ""}
      ${col("length") ? `<td class="num it-cl" title="Content length = response body size in bytes">${Number(r.bodyLen) || 0} B</td>` : ""}
      ${col("grep") ? grepCells(r) : ""}
      <td class="nowrap it-row-actions" title="${r.flowId ? "Send this result (flow #" + r.flowId + ") to another tool" : "Enable “Record results as flows” in Settings before the run to send this result to another tool"}">${r.flowId ? `<button type="button" class="btn sm it-row-send" data-dest="repeater" data-idx="${r.index}" title="Open this result's actual request in Repeater">→ Repeater</button><button type="button" class="btn sm it-row-send" data-dest="intruder" data-idx="${r.index}" title="Open this result's actual request in a new attack tab">→ Intruder</button><button type="button" class="btn sm it-row-send" data-dest="comparer" data-idx="${r.index}" title="Compare this result's whole response (status line + headers + body) in Comparer">→ Comparer</button>` : `<span class="muted small">—</span>`}</td>
    </tr>`).join("");
  const thead = `<th>#</th>${col("payloads") ? "<th>Payloads</th>" : ""}${col("status") ? "<th>Status</th>" : ""}${col("duration") ? `<th title="Response time = time from request sent to response received">Response time</th>` : ""}${col("length") ? `<th title="Content length = response body size in bytes">Content length</th>` : ""}${col("grep") ? grepHeads : ""}<th>Send to</th>`;
  const colCount = 2 + ["payloads", "status", "duration", "length"].filter(col).length + (col("grep") && hasGrep ? (hasGrepPayloads ? 3 : 2) : 0);
  wrap.innerHTML = `<table class="data-table" id="intruder-table"><thead><tr>${thead}</tr></thead><tbody>${rows || `<tr><td colspan="${colCount}">No results</td></tr>`}</tbody></table>`;
  const ordSel = head.querySelector("#it-result-order");
  if (ordSel) ordSel.addEventListener("change", (e) => { state.intruder.resultOrder = e.target.value; pop.resultOrder = e.target.value; renderIntruderResults(); });
  head.querySelectorAll(".it-col-toggle").forEach((cb) => cb.addEventListener("change", () => {
    const picked = Array.from(head.querySelectorAll(".it-col-toggle")).filter((x) => x.checked).map((x) => x.dataset.col);
    state.intruder.resultColumns = picked; pop.resultColumns = picked; renderIntruderResults();
  }));
  wrap.querySelectorAll("#intruder-table tbody tr[data-idx]").forEach((tr) => tr.addEventListener("click", (e) => {
    if (e.target.closest(".it-row-send")) return;
    pop.selectedIndex = Number(tr.dataset.idx);
    renderIntruderResults();
  }));
  wrap.querySelectorAll(".it-row-send").forEach((b) => b.addEventListener("click", async () => {
    const idx = Number(b.dataset.idx);
    const r = ((pop.result && pop.result.results) || []).find((x) => x.index === idx);
    if (!r || !r.flowId) { toast("This result has no saved flow — enable “Record results as flows” in Settings and run the attack again", "error"); return; }
    try {
      const flow = await App.GetFlow(r.flowId);
      if (b.dataset.dest === "repeater") await sendFlowToRepeater(flow);
      else if (b.dataset.dest === "intruder") await sendFlowToIntruder(flow);
      else if (b.dataset.dest === "comparer") await sendFlowToComparer(flow);
    } catch (e) { toast(errorMsg(e), "error"); }
  }));
  renderIntruderResultDetail();
}

// Side-by-side Request | Response viewer for the selected attack result (same MessageEditor as Repeater).
function renderIntruderResultDetail() {
  const host = $("#it-result-detail");
  if (!host) return;
  const pop = intruderPopupState();
  const results = (pop.result && pop.result.results) || [];
  const r = results.find((x) => x.index === pop.selectedIndex);
  if (!r) { host.innerHTML = `<div class="it-rd-empty muted small">Select a result row to see its request and response side by side.</div>`; return; }
  const payloadTxt = (r.payloads || []).filter((x) => x !== "").join(" | ");
  const meta = `<div class="it-rd-head"><b>Result #${r.index + 1}</b>${payloadTxt ? `<span class="mono it-rd-payload">${esc(payloadTxt)}</span>` : ""}<span class="muted small">status ${esc(String(r.status || "—"))} · response time ${Number(r.durationMs) || 0} ms · content length ${Number(r.bodyLen) || 0} bytes</span><span class="spacer"></span>${r.flowId ? `<span class="muted small">recorded flow #${r.flowId} · read-only · same viewer as Repeater</span>` : ""}</div>`;
  if (!r.flowId) {
    host.innerHTML = meta + `<div class="it-rd-empty">This result has no stored request/response. Turn on <b>Record results as flows</b> in <b>Settings</b> before running the attack, then select a row to inspect its Request and Response here.</div>`;
    return;
  }
  const cache = pop.flowCache || (pop.flowCache = {});
  const entry = cache[r.flowId];
  if (!entry || entry.loading) {
    host.innerHTML = meta + `<div class="it-rd-empty"><span class="sw-spinner"></span> Loading flow #${r.flowId}…</div>`;
    if (!entry) {
      cache[r.flowId] = { loading: true };
      App.GetFlow(r.flowId).then((flow) => {
        cache[r.flowId] = { flow };
        if ($("#it-result-popup") && intruderPopupState().selectedIndex === r.index) renderIntruderResultDetail();
      }).catch((e) => {
        cache[r.flowId] = { error: errorMsg(e) };
        if ($("#it-result-popup") && intruderPopupState().selectedIndex === r.index) renderIntruderResultDetail();
      });
    }
    return;
  }
  if (entry.error) { host.innerHTML = meta + `<div class="it-rd-empty"><span class="badge err">${esc(entry.error)}</span></div>`; return; }
  const flow = entry.flow;
  host.innerHTML = meta + `<div class="msg-grid it-rd-grid" id="it-result-grid"></div>`;
  const grid = $("#it-result-grid");
  if (!grid) return;
  new MessageEditor(grid, { kind: "request", title: "Request", editable: false, draft: draftFromFlowRequest(flow) });
  new MessageEditor(grid, { kind: "response", title: "Response", editable: false, draft: draftFromFlowResponse(flow) });
}

// ===========================================================================
// LOGGER
// ===========================================================================
function toolBadge(source) {
  const s = String(source || "").toLowerCase();
  return `<span class="badge tool-${s === "proxy" || s === "repeater" || s === "intruder" || s === "crawler" ? s : "other"}">${esc(source || "?")}</span>`;
}

function applyLoggerPreset(p) {
  const lg = state.logger;
  lg.mode = p.mode === "ws" ? "ws" : "http";
  lg.tool = p.tool || "";
  lg.method = p.method || "";
  lg.query = p.query || "";
  lg.hideNonGet = !!p.hideNonGet;
  lg.wsDirection = p.wsDirection || "";
  lg.selectedFlowId = null; lg.selectedFlow = null;
  lg.selectedWsId = null; lg.wsSelected = null;
  renderLoggerView();
  const presets = state.settings && Array.isArray(state.settings.loggerPresets) ? state.settings.loggerPresets : [];
  const idx = presets.findIndex((x) => x && x.name === p.name);
  const sel = $("#lg-preset");
  if (sel && idx >= 0) sel.value = String(idx);
  toast(`Applied Logger filter “${p.name}”`, "ok");
}

async function saveLoggerPreset() {
  const lg = state.logger;
  const suggested = lg.mode === "ws"
    ? `WS ${lg.wsDirection || "all directions"}${lg.query ? " · " + lg.query : ""}`
    : [lg.tool || "all tools", lg.method || "all methods", lg.hideNonGet ? "GET/HEAD" : "", lg.query ? `“${lg.query}”` : ""].filter(Boolean).join(" · ");
  const name = await appPrompt({ title: "Save Logger filter as", label: "Filter name", value: suggested, okLabel: "Save" });
  if (name === null) return;
  const clean = name.trim() || suggested || "Saved filter";
  const preset = { name: clean, mode: lg.mode === "ws" ? "ws" : "http", tool: lg.tool || "", method: lg.method || "", query: lg.query || "", hideNonGet: !!lg.hideNonGet, wsDirection: lg.wsDirection || "" };
  const ok = await saveLoggerSettings((next) => {
    const list = Array.isArray(next.loggerPresets) ? next.loggerPresets.slice() : [];
    const idx = list.findIndex((p) => p && p.name === clean);
    if (idx >= 0) list[idx] = preset; else list.push(preset);
    next.loggerPresets = list;
  });
  if (ok) { renderLoggerView(); toast(`Logger filter saved: ${clean}`, "ok"); }
}

async function deleteLoggerPreset() {
  const sel = $("#lg-preset");
  const presets = state.settings && Array.isArray(state.settings.loggerPresets) ? state.settings.loggerPresets : [];
  const idx = sel ? Number(sel.value) : NaN;
  if (!sel || sel.value === "" || !presets[idx]) { toast("Choose a saved filter first", "error"); return; }
  const name = presets[idx].name;
  if (!(await appConfirm({ title: "Delete saved filter", message: `Delete saved Logger filter “${name}”?`, okLabel: "Delete" }))) return;
  const ok = await saveLoggerSettings((next) => { next.loggerPresets = (next.loggerPresets || []).filter((_, i) => i !== idx); });
  if (ok) { renderLoggerView(); toast(`Deleted Logger filter “${name}”`, "ok"); }
}

// R78 D1: HTTP history column picker — the Logger columns modal pattern, persisted in project settings.
function closeHistoryColumnsModal() {
  const root = document.getElementById("hc-columns-root");
  if (root) root.remove();
}

function openHistoryColumnsModal() {
  closeHistoryColumnsModal();
  const root = document.createElement("div");
  root.id = "hc-columns-root";
  document.body.appendChild(root);
  renderHistoryColumnsModal();
}

function renderHistoryColumnsModal() {
  const root = document.getElementById("hc-columns-root");
  if (!root) return;
  const hidden = historyHiddenColumns();
  root.innerHTML = `<div class="rp-groups-overlay" id="hc-columns-overlay"><div class="rp-groups-modal" role="dialog" aria-modal="true" aria-label="HTTP history columns">
    <div class="rp-groups-head"><b>HTTP history columns</b><span class="muted small">Choose visible columns for the HTTP history table; changes save immediately. At least one column must stay visible. Title is derived from the response body; IP and Listener port are not offered: a captured flow records none of them yet.</span><span class="spacer"></span><button type="button" class="btn sm" id="hc-columns-close">Close</button></div>
    <div class="rp-groups-body">
      <div class="lg-col-grid">${HISTORY_COLUMNS.map(([key, label]) => `<label class="inline lg-col-check"><input type="checkbox" class="hc-col-toggle" data-col="${key}" ${hidden.includes(key) ? "" : "checked"}> ${esc(label)}</label>`).join("")}</div>
      <div class="hint" style="margin-top:8px">Hidden: ${hidden.length ? esc(hidden.join(", ")) : "(none)"} · visible: ${HISTORY_COLUMNS.length - hidden.length}/${HISTORY_COLUMNS.length}</div>
    </div></div></div>`;
  const overlay = $("#hc-columns-overlay");
  overlay.addEventListener("mousedown", (e) => { if (e.target === overlay) closeHistoryColumnsModal(); });
  $("#hc-columns-close").addEventListener("click", closeHistoryColumnsModal);
  root.querySelectorAll(".hc-col-toggle").forEach((cb) => cb.addEventListener("change", async () => {
    const checked = Array.from(root.querySelectorAll(".hc-col-toggle:checked")).map((x) => x.dataset.col);
    if (!checked.length) { cb.checked = true; toast("At least one HTTP history column must stay visible", "error"); return; }
    const nextHidden = HISTORY_COLUMNS.map(([k]) => k).filter((k) => !checked.includes(k));
    const ok = await saveLoggerSettings((next) => { next.historyHiddenColumns = nextHidden; });
    if (!ok) { cb.checked = !cb.checked; return; }
    renderHistoryTable();
    renderHistoryColumnsModal();
  }));
}

function closeLoggerColumnsModal() {
  const root = document.getElementById("lg-columns-root");
  if (root) root.remove();
}

function openLoggerColumnsModal() {
  closeLoggerColumnsModal();
  const root = document.createElement("div");
  root.id = "lg-columns-root";
  document.body.appendChild(root);
  renderLoggerColumnsModal();
}

function renderLoggerColumnsModal() {
  const root = document.getElementById("lg-columns-root");
  if (!root) return;
  const hidden = loggerHiddenColumns();
  root.innerHTML = `<div class="rp-groups-overlay" id="lg-columns-overlay"><div class="rp-groups-modal" role="dialog" aria-modal="true" aria-label="Logger columns">
    <div class="rp-groups-head"><b>Logger columns</b><span class="muted small">Choose visible columns for HTTP flows; changes save immediately. At least one column must stay visible. WebSocket messages use a fixed column set.</span><span class="spacer"></span><button type="button" class="btn sm" id="lg-columns-close">Close</button></div>
    <div class="rp-groups-body">
      <div class="lg-col-grid">${LOGGER_COLUMNS.map(([key, label]) => `<label class="inline lg-col-check"><input type="checkbox" class="lg-col-toggle" data-col="${key}" ${hidden.includes(key) ? "" : "checked"}> ${label}</label>`).join("")}</div>
      <div class="hint" style="margin-top:8px">Hidden: ${hidden.length ? esc(hidden.join(", ")) : "(none)"} · visible: ${LOGGER_COLUMNS.length - hidden.length}/${LOGGER_COLUMNS.length}</div>
    </div></div></div>`;
  const overlay = $("#lg-columns-overlay");
  overlay.addEventListener("mousedown", (e) => { if (e.target === overlay) closeLoggerColumnsModal(); });
  $("#lg-columns-close").addEventListener("click", closeLoggerColumnsModal);
  root.querySelectorAll(".lg-col-toggle").forEach((cb) => cb.addEventListener("change", async () => {
    const checked = Array.from(root.querySelectorAll(".lg-col-toggle:checked")).map((x) => x.dataset.col);
    if (!checked.length) { cb.checked = true; toast("At least one Logger column must stay visible", "error"); return; }
    const nextHidden = LOGGER_COLUMNS.map(([k]) => k).filter((k) => !checked.includes(k));
    const ok = await saveLoggerSettings((next) => { next.loggerHiddenColumns = nextHidden; });
    if (!ok) { cb.checked = !cb.checked; return; }
    renderLoggerTable();
    renderLoggerColumnsModal();
  }));
}

async function exportLoggerRows(format) {
  const lg = state.logger;
  const kind = lg.mode === "ws" ? "ws" : "http";
  const ids = kind === "ws" ? loggerFilteredWS().map((m) => m.id) : loggerFilteredFlows().map((f) => f.id);
  if (!ids.length) { toast("No rows to export in the current filter", "error"); return; }
  try {
    const p = await App.ExportLogger(ids, kind, format);
    if (p) toast(`${format.toUpperCase()} export saved: ${p}`, "ok");
  } catch (e) { if (!/cancel/i.test(errorMsg(e))) toast(errorMsg(e), "error"); }
}

function renderLoggerView() {
  const view = $("#view");
  if (!view) return;
  const lg = state.logger;
  const on = !state.settings || state.settings.loggingEnabled !== false;
  const ws = lg.mode === "ws";
  const presets = state.settings && Array.isArray(state.settings.loggerPresets) ? state.settings.loggerPresets : [];
  const httpFilters = `<label class="inline">Tool <select id="lg-tool"><option value="">All tools</option><option value="proxy">Proxy</option><option value="repeater">Repeater</option><option value="intruder">Intruder</option><option value="crawler">Crawler</option></select></label>
      <label class="inline">Method <select id="lg-method"><option value="">All methods</option><option>GET</option><option>POST</option><option>PUT</option><option>PATCH</option><option>DELETE</option><option>HEAD</option><option>OPTIONS</option></select></label>
      <label class="inline"><input type="checkbox" id="lg-hide-nonget" ${lg.hideNonGet ? "checked" : ""}> Hide non-GET/HEAD</label>`;
  const wsFilters = `<label class="inline">Direction <select id="lg-ws-direction"><option value="">All directions</option><option value="to_server">To server (client→server)</option><option value="to_client">To client (server→client)</option></select></label>`;
  view.innerHTML = `
    <div class="filterbar">
      <button type="button" class="btn sm ${on ? "primary" : ""}" id="lg-toggle" title="Toggle capture of new flows (proxy, Repeater, Intruder, Crawler and WebSocket)">${on ? "Logging on" : "Logging off"}</button>
      <span class="filter-summary" id="lg-capture-summary"></span>
      <button type="button" class="btn sm ${ws ? "" : "primary"}" id="lg-mode-http" title="HTTP flows from Proxy, Repeater, Intruder and Crawler">HTTP flows</button>
      <button type="button" class="btn sm ${ws ? "primary" : ""}" id="lg-mode-ws" title="Captured WebSocket messages (same project store as Proxy → WebSockets history)">WebSocket messages</button>
      ${ws ? wsFilters : httpFilters}
      <input type="text" id="lg-search" placeholder="${ws ? "Search URL, payload, notes…" : "Search URL, headers, body…"}" style="width:210px" value="${esc(lg.query || "")}">
      <button type="button" class="btn sm" id="lg-refresh">Refresh</button>
    </div>
    <div class="filterbar" style="border-top:0;padding-top:2px">
      <label class="inline">Saved filter <select id="lg-preset"><option value="">— choose saved filter —</option>${presets.map((p, i) => `<option value="${i}">${esc(p.name)}</option>`).join("")}</select></label>
      <button type="button" class="btn sm" id="lg-preset-save" title="Save the current Logger filter (mode, tool, method, search, hide-non-GET / WS direction) with a name">Save filter…</button>
      <button type="button" class="btn sm danger" id="lg-preset-del" title="Delete the selected saved filter">Delete filter</button>
      <button type="button" class="btn sm" id="lg-columns-open" title="Choose which HTTP Logger columns are visible (saved per project)">Columns…</button>
      <span class="spacer"></span>
      <button type="button" class="btn sm" id="lg-export-csv" title="Export the currently filtered Logger rows as CSV via native save dialog">Export CSV…</button>
      <button type="button" class="btn sm" id="lg-export-json" title="Export the currently filtered Logger rows as JSON via native save dialog">Export JSON…</button>
      ${ws ? "" : `<button type="button" class="btn sm" id="lg-export-har" title="Export the currently filtered HTTP flows as HAR 1.2 via native save dialog">Export HAR…</button>`}
      <span class="muted small">Exports the current filtered ${ws ? "WebSocket messages" : "HTTP flows"} rows, not the raw capture.</span>
    </div>
    <div class="history-layout" id="lg-layout">
      <div class="history-top"><div class="table-wrap" id="lg-table-wrap"></div></div>
      <div class="history-bottom" style="flex:1.1"><div class="history-detail" id="lg-detail"></div></div>
    </div>`;
  ensureVerticalSplitter($("#lg-layout"), "logger");
  if (!ws) {
    $("#lg-tool").value = lg.tool || "";
    $("#lg-method").value = lg.method || "";
    $("#lg-tool").addEventListener("change", (e) => { lg.tool = e.target.value; renderLoggerTable(); });
    $("#lg-method").addEventListener("change", (e) => { lg.method = e.target.value; renderLoggerTable(); });
    $("#lg-hide-nonget").addEventListener("change", (e) => { lg.hideNonGet = e.target.checked; renderLoggerTable(); });
  } else {
    $("#lg-ws-direction").value = lg.wsDirection || "";
    $("#lg-ws-direction").addEventListener("change", (e) => { lg.wsDirection = e.target.value; renderLoggerWSTable(); });
  }
  $("#lg-toggle").addEventListener("click", async () => {
    if (!state.settings) return;
    const next = clone(state.settings);
    next.loggingEnabled = !(state.settings.loggingEnabled !== false);
    try {
      state.settings = await App.SaveSettings(next);
      toast(`Logging ${state.settings.loggingEnabled ? "on" : "off"}`, "ok");
      renderLoggerView();
    } catch (e) { toast(errorMsg(e), "error"); }
  });
  const setMode = (mode) => {
    if (lg.mode === mode) return;
    lg.mode = mode;
    lg.query = "";
    lg.selectedFlowId = null; lg.selectedFlow = null;
    lg.selectedWsId = null; lg.wsSelected = null;
    renderLoggerView();
  };
  $("#lg-mode-http").addEventListener("click", () => setMode("http"));
  $("#lg-mode-ws").addEventListener("click", () => setMode("ws"));
  let searchTimer = null;
  $("#lg-search").addEventListener("input", (e) => { clearTimeout(searchTimer); searchTimer = setTimeout(() => { lg.query = e.target.value; refreshLogger(true); }, 250); });
  $("#lg-search").addEventListener("keydown", (e) => { if (e.key === "Enter") { lg.query = e.target.value; refreshLogger(true); } });
  $("#lg-refresh").addEventListener("click", () => refreshLogger(true));
  $("#lg-preset").addEventListener("change", (e) => {
    if (e.target.value === "") return;
    const p = presets[Number(e.target.value)];
    if (!p) return;
    applyLoggerPreset(p);
  });
  $("#lg-preset-save").addEventListener("click", saveLoggerPreset);
  $("#lg-preset-del").addEventListener("click", deleteLoggerPreset);
  $("#lg-columns-open").addEventListener("click", openLoggerColumnsModal);
  $("#lg-export-csv").addEventListener("click", () => exportLoggerRows("csv"));
  $("#lg-export-json").addEventListener("click", () => exportLoggerRows("json"));
  $("#lg-export-har")?.addEventListener("click", () => exportLoggerRows("har"));
  refreshLogger(true);
}

function loggerFilteredFlows() {
  const lg = state.logger;
  let list = lg.flows || [];
  if (lg.tool) list = list.filter((f) => f.source === lg.tool);
  if (lg.method) list = list.filter((f) => String(f.method || "").toUpperCase() === lg.method);
  if (lg.hideNonGet) list = list.filter((f) => ["GET", "HEAD"].includes(String(f.method || "").toUpperCase()));
  return list;
}

// R79 L1: Burp's Logger column order — # Time Tool Method Host IP Path Query Param count
// Status code Length Start response timer Comment. IP needs a Go Flow field (H1b) so it is absent.
const LOGGER_COLUMNS = [["idx", "#"], ["time", "Time"], ["tool", "Tool"], ["method", "Method"], ["host", "Host"], ["ip", "IP"], ["path", "Path"], ["query", "Query"], ["params", "Param count"], ["status", "Status code"], ["length", "Length"], ["ms", "Start response timer"], ["comment", "Comment"]];

function loggerHiddenColumns() {
  const s = state.settings;
  return s && Array.isArray(s.loggerHiddenColumns) ? s.loggerHiddenColumns : [];
}

function loggerVisibleColumns() {
  const hidden = loggerHiddenColumns();
  const cols = LOGGER_COLUMNS.filter(([k]) => !hidden.includes(k));
  return cols.length ? cols : [LOGGER_COLUMNS[0]];
}

async function saveLoggerSettings(apply) {
  if (!state.settings) return false;
  const next = clone(state.settings);
  apply(next);
  try {
    state.settings = await App.SaveSettings(next);
    return true;
  } catch (e) { toast(errorMsg(e), "error"); return false; }
}

function renderLoggerTable() {
  const wrap = $("#lg-table-wrap");
  if (!wrap) return;
  const lg = state.logger;
  const on = !state.settings || state.settings.loggingEnabled !== false;
  const sumEl = $("#lg-capture-summary");
  if (sumEl) sumEl.textContent = `Capture filter: ${on ? "Logging on — capturing all tools" : "Logging off — capture paused"} · source ${lg.tool || "all tools"} · newest 1,000 rows`;
  const list = loggerFilteredFlows();
  const cols = loggerVisibleColumns();
  if (!list.length) {
    wrap.innerHTML = `<div class="empty"><strong>No logged traffic</strong>${(lg.flows || []).length ? "No rows match the current view filter." : "Browse through dkproxy, send a Repeater request or run Intruder — all captured tool traffic is listed here."}</div>`;
    return;
  }
  const rows = list.map((f) => {
    const qi = String(f.path || "").indexOf("?");
    const query = qi >= 0 ? String(f.path).slice(qi + 1) : "";
    const qcount = query ? parseQueryPairs(f.path).length : 0;
    const len = f.hasResponse && f.response ? f.response.bodyLen : 0;
    const sc = f.status ? `st-${String(f.status)[0]}` : "";
    const cells = {
      idx: `<td class="num">${f.id}</td>`,
      time: `<td class="nowrap">${esc(fmtTime(f.startedAt))}</td>`,
      tool: `<td>${toolBadge(f.source)}</td>`,
      method: `<td>${esc(String(f.method || "").toUpperCase())}</td>`,
      host: `<td title="${esc(f.host || "")}">${esc(f.host || "")}</td>`,
      ip: `<td class="mono">${esc(f.ip || "")}</td>`,
      path: `<td title="${esc(f.url || "")}">${esc(qi >= 0 ? String(f.path).slice(0, qi) : (f.path || "/"))}</td>`,
      query: `<td title="${esc(query)}">${esc(query)}</td>`,
      params: `<td class="num">${qcount || ""}</td>`,
      status: `<td class="num ${sc}">${f.status || ""}</td>`,
      length: `<td class="num">${len || ""}</td>`,
      ms: `<td class="num">${f.durationMs || 0}</td>`,
      comment: `<td>${esc(f.note || "")}</td>`,
    };
    return `<tr data-id="${f.id}" class="${f.id === lg.selectedFlowId ? "selected" : ""}">${cols.map(([k]) => cells[k] || "<td></td>").join("")}</tr>`;
  }).join("");
  wrap.innerHTML = `<table class="data-table" id="logger-table"><thead><tr>${cols.map(([, label]) => `<th>${label}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table>`;
  wrap.querySelectorAll("tr[data-id]").forEach((tr) => tr.addEventListener("click", () => {
    const f = list.find((x) => x.id === Number(tr.dataset.id));
    if (!f) return;
    state.logger.selectedFlowId = f.id; state.logger.selectedFlow = f;
    renderLoggerTable(); renderLoggerDetail(f);
  }));
}

function renderLoggerDetail(flow) {
  const el = $("#lg-detail");
  if (!el) return;
  if (!flow) {
    el.innerHTML = `<div class="empty"><strong>Select a log entry</strong>All captured tool traffic is listed above. Select a row to view its request, response and Inspector details.</div>`;
    return;
  }
  const sc = flow.status ? `st-${String(flow.status)[0]}` : "";
  el.innerHTML = `
    <div class="detail-toolbar">
      <span class="detail-meta"><b>#${flow.id}</b> ${toolBadge(flow.source)} · <span class="mono">${esc(String(flow.method || "").toUpperCase())}</span> <span class="mono">${esc(flow.url || "")}</span> · <span class="${sc}"><b>${flow.status || "—"}</b></span> · ${esc(String(flow.durationMs || 0))} ms</span>
      <span class="spacer"></span>
      <span class="detail-btn-sep" aria-hidden="true"></span>
      <button type="button" class="btn sm" id="lg-copy-curl" title="Copy this request as a curl command">Copy as curl</button>
<button type="button" class="btn sm" id="lg-csrf-poc" title="Generate a CSRF proof of concept from this request">CSRF PoC</button>
<button type="button" class="btn sm" id="lg-clickjack-poc" title="Generate a clickjacking proof of concept for this URL">Clickjacking PoC</button>
</div>
    <div class="detail-body" style="flex:1;min-height:0;display:flex;overflow:hidden">
      <div class="msg-grid" id="lg-grid"></div>
      ${buildInspector(flow)}
    </div>`;
  const grid = $("#lg-grid");
  new MessageEditor(grid, { kind: "request", title: "Request", editable: false, draft: draftFromFlowRequest(flow) });
  new MessageEditor(grid, { kind: "response", title: "Response", editable: false, draft: draftFromFlowResponse(flow) });
$("#lg-copy-curl").addEventListener("click", () => copyAsCurl(flow));
$("#lg-csrf-poc").addEventListener("click", () => openPocModal("csrf", flow));
$("#lg-clickjack-poc").addEventListener("click", () => openPocModal("clickjack", flow));
}

function loggerFilteredWS() {
  const lg = state.logger;
  let list = lg.wsMessages || [];
  if (lg.wsDirection) list = list.filter((m) => String(m.direction || "") === lg.wsDirection);
  return list;
}

function loggerWSPayload(m) {
  if (!m) return "";
  if (m.opcode === "binary") return m.payloadText ? `${m.payloadText}\n\n[Base64]\n${m.payloadBase64 || ""}` : `[binary ${m.length || 0} bytes — Base64]\n${m.payloadBase64 || ""}`;
  return m.payloadText || "";
}

function renderLoggerWSTable() {
  const wrap = $("#lg-table-wrap");
  if (!wrap) return;
  const lg = state.logger;
  const on = !state.settings || state.settings.loggingEnabled !== false;
  const sumEl = $("#lg-capture-summary");
  if (sumEl) sumEl.textContent = `WebSocket capture: ${on ? "logging on" : "logging off — capture paused"} · newest 1,000 messages · direction ${lg.wsDirection || "all"}`;
  const list = loggerFilteredWS();
  if (!list.length) {
    wrap.innerHTML = `<div class="empty"><strong>No WebSocket messages</strong>${(lg.wsMessages || []).length ? "No messages match the current direction filter." : "Capture ws:// or wss:// traffic through the proxy and messages will appear here (same project store as Proxy → WebSockets history)."}</div>`;
    return;
  }
  const rows = list.map((m) => `<tr data-wsid="${m.id}" class="${m.id === lg.selectedWsId ? "selected" : ""}">
      <td class="num">${m.id}</td><td class="nowrap">${esc(fmtTime(m.startedAt))}</td>
      <td><span class="badge ${m.direction === "to_server" ? "tool-proxy" : "tool-repeater"}">${m.direction === "to_server" ? "To server" : "To client"}</span></td>
      <td title="${esc(m.url || "")}">${esc(m.url || "")}</td><td>${esc(m.opcode || "text")}</td><td class="num">${m.length || 0}</td>
      <td>${m.edited ? "Edited ✓" : ""}</td><td>${esc(m.notes || "")}</td>
    </tr>`).join("");
  wrap.innerHTML = `<table class="data-table" id="logger-ws-table"><thead><tr><th>#</th><th>Time</th><th>Direction</th><th>URL</th><th>Opcode</th><th>Length</th><th>Edited</th><th>Notes</th></tr></thead><tbody>${rows}</tbody></table>`;
  wrap.querySelectorAll("tr[data-wsid]").forEach((tr) => tr.addEventListener("click", () => {
    const m = list.find((x) => x.id === Number(tr.dataset.wsid));
    if (!m) return;
    lg.selectedWsId = m.id; lg.wsSelected = m;
    renderLoggerWSTable(); renderLoggerWSDetail(m);
  }));
}

function renderLoggerWSDetail(msg) {
  const el = $("#lg-detail");
  if (!el) return;
  if (!msg) {
    el.innerHTML = `<div class="empty"><strong>Select a WebSocket message</strong>Messages captured for this project are listed above. Select one to view its payload, direction, opcode, length and notes. Editing, interception and sending live in Proxy → WebSockets history.</div>`;
    return;
  }
  const payload = loggerWSPayload(msg);
  const isBin = msg.opcode === "binary";
  el.innerHTML = `<div class="detail-toolbar">
      <span class="detail-meta"><b>#${msg.id}</b> <span class="badge tool-other">websocket</span> · ${msg.direction === "to_server" ? "To server (client→server)" : "To client (server→client)"} · <span class="mono">${esc(msg.opcode || "text")}</span> · ${msg.length || 0} bytes · ${esc(fmtTime(msg.startedAt))}${msg.edited ? " · Edited ✓" : ""}</span>
      <span class="spacer"></span>
      <button type="button" class="btn sm" id="lg-ws-copy">Copy payload</button>
      <button type="button" class="btn sm" id="lg-ws-open">Open in WebSockets history</button>
    </div>
    <div class="detail-body" style="padding:8px 10px;overflow:auto">
      <div class="detail-meta" style="margin-bottom:6px"><span class="mono">${esc(msg.url || "")}</span></div>
      ${msg.notes ? `<div class="hint" style="margin-bottom:6px">Notes: ${esc(msg.notes)}</div>` : ""}
      <div class="ws-subhead">Payload ${isBin ? "(binary — UTF-8 text shown if valid, plus Base64)" : "(text)"}</div>
      <pre class="ws-pre" id="lg-ws-payload" style="max-height:260px;white-space:pre-wrap;word-break:break-word">${esc(payload || "(empty payload)")}</pre>
    </div>`;
  $("#lg-ws-copy").addEventListener("click", () => {
    navigator.clipboard?.writeText(isBin ? (msg.payloadBase64 || "") : (msg.payloadText || "")).then(() => toast("Copied WebSocket payload", "ok")).catch(() => toast("Could not copy to clipboard", "error"));
  });
  $("#lg-ws-open").addEventListener("click", () => {
    state.proxySub = "websockets";
    state.ws.direction = ""; state.ws.query = ""; state.ws.selectedId = msg.id; state.ws.selected = null;
    switchTab("proxy");
  });
}

async function refreshLogger(force = false) {
  const lg = state.logger;
  const seq = (lg.reqSeq || 0) + 1;
  lg.reqSeq = seq;
  lg.loading = true;
  if (lg.mode === "ws") {
    try {
      const res = await App.GetWSMessages(1000, 0, lg.query || "");
      if (seq !== lg.reqSeq) return;
      lg.wsMessages = (res && res.messages) || [];
      lg.wsTotal = (res && res.total) || 0;
    } catch (_) { if (seq === lg.reqSeq) lg.loading = false; return; }
    if (seq !== lg.reqSeq || state.tab !== "logger" || lg.mode !== "ws") return;
    lg.loading = false;
    renderLoggerWSTable();
    const list = loggerFilteredWS();
    const cur = list.find((m) => m.id === lg.selectedWsId);
    if (cur) { lg.wsSelected = cur; renderLoggerWSDetail(cur); }
    else if (list.length) { lg.selectedWsId = list[0].id; lg.wsSelected = list[0]; renderLoggerWSDetail(list[0]); }
    else { lg.selectedWsId = null; lg.wsSelected = null; renderLoggerWSDetail(null); }
    return;
  }
  try {
    const res = await App.GetFlows(1000, 0, lg.query || "");
    if (seq !== lg.reqSeq) return;
    lg.flows = (res && res.flows) || [];
    lg.total = (res && res.total) || 0;
  } catch (_) { if (seq === lg.reqSeq) lg.loading = false; return; }
  if (seq !== lg.reqSeq || state.tab !== "logger" || lg.mode !== "http") return;
  lg.loading = false;
  renderLoggerTable();
  const list = loggerFilteredFlows();
  const cur = list.find((f) => f.id === lg.selectedFlowId);
  if (cur) {
    if (force || !lg.selectedFlow) { lg.selectedFlow = cur; renderLoggerDetail(cur); }
  } else if (list.length) {
    lg.selectedFlowId = list[0].id; lg.selectedFlow = list[0]; renderLoggerDetail(list[0]);
  } else {
    lg.selectedFlowId = null; lg.selectedFlow = null; renderLoggerDetail(null);
  }
}

// ===========================================================================
// ORGANIZER
// ===========================================================================
const ORG_STATUSES = ["New", "In progress", "Postponed", "Done", "Ignored"];
const ORG_HIGHLIGHTS = ["", "red", "orange", "yellow", "green", "blue"];

function orgCollectionsAll() {
  const set = new Set(["Inbox", ...(state.organizer.collections || []), ...(state.organizer.extraCollections || [])]);
  return Array.from(set).filter(Boolean);
}

function renderOrganizerView() {
  const view = $("#view");
  if (!view) return;
  const org = state.organizer;
  view.innerHTML = `
    <div class="org-layout">
      <aside class="org-side">
        <div class="org-side-head"><span class="org-side-title"><svg class="org-ico" viewBox="0 0 16 16" aria-hidden="true"><path d="M2 9l1.6-5.2h8.8L14 9v3.6a.9.9 0 0 1-.9.9H2.9a.9.9 0 0 1-.9-.9z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M2 9h3.4l.8 1.7h3.6l.8-1.7H14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>Collections</span><button type="button" class="btn sm org-new-col" id="org-new-col" title="Create a collection">+ New</button></div>
        <div class="org-col-search"><input type="text" id="org-col-search" placeholder="Search" value="${esc(state.organizer.collectionSearch || "")}" autocomplete="off" spellcheck="false" aria-label="Search collections"><svg class="org-search-ico" viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.4" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M10.4 10.4L14 14" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg></div>
        <div id="org-collections"></div>
      </aside>
      <div class="org-main">
        <div class="filterbar">
          <span class="filter-summary" id="org-summary">Filter settings: showing all items</span>
          <label class="inline">Status <select id="org-status"><option value="">All statuses</option>${ORG_STATUSES.map((s) => `<option>${esc(s)}</option>`).join("")}</select></label>
          <label class="inline">Tool <select id="org-tool"><option value="">All tools</option><option value="proxy">Proxy</option><option value="repeater">Repeater</option><option value="intruder">Intruder</option><option value="crawler">Crawler</option></select></label>
          <input type="text" id="org-search" placeholder="Search notes, host, URL…" style="width:210px" value="${esc(org.query || "")}">
          <span class="sep"></span>
          <label class="inline" title="Collection the checked items are moved into">Move to <select id="org-move-target" style="max-width:170px"><option value="">Choose collection…</option>${orgCollectionsAll().map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join("")}</select></label>
          <button type="button" class="btn sm" id="org-move" disabled title="Move every checked item into the chosen collection">Move checked (0)</button>
          <button type="button" class="btn sm" id="org-refresh">Refresh</button>
        </div>
        <div class="table-wrap" id="org-table-wrap" style="flex:1.05"></div>
        <div class="org-detail-wrap"><div class="history-detail" id="org-detail"></div></div>
        <div class="org-empty" id="org-empty"></div>
      </div>
    </div>`;
  ensureVerticalSplitter(document.querySelector(".org-main"), "organizer", { top: "#org-table-wrap", bottom: ".org-detail-wrap" });
  $("#org-status").value = org.status || "";
  renderOrganizerCollections();
  $("#org-new-col").addEventListener("click", async () => {
    const name = await appPrompt({ title: "New collection", message: "Enter a name for the new collection", label: "New collection name", value: "Collection", okLabel: "OK" });
    if (name === null) return;
    const clean = name.trim();
    if (!clean) return;
    try {
      const cols = await App.CreateOrganizerCollection(clean);
      org.collections = cols || org.collections;
      org.extraCollections = Array.from(new Set([...(org.extraCollections || []), clean]));
      org.collection = clean;
      renderOrganizerView();
      toast("Collection created", "ok");
    } catch (e) { toast(errorMsg(e), "error"); }
  });
  $("#org-status").addEventListener("change", (e) => { org.status = e.target.value; refreshOrganizer(true); });
  $("#org-tool").value = org.tool || "";
  $("#org-tool").addEventListener("change", (e) => { org.tool = e.target.value; renderOrganizerTable(); });
  $("#org-col-search").addEventListener("input", (e) => { org.collectionSearch = e.target.value; renderOrganizerCollections(); });
  let st = null;
  $("#org-search").addEventListener("input", (e) => { clearTimeout(st); st = setTimeout(() => { org.query = e.target.value; refreshOrganizer(true); }, 250); });
  $("#org-search").addEventListener("keydown", (e) => { if (e.key === "Enter") { org.query = e.target.value; refreshOrganizer(true); } });
  $("#org-refresh").addEventListener("click", () => refreshOrganizer(true));
  refreshOrganizer(true);
}

function renderOrganizerCollections() {
  const el = $("#org-collections");
  if (!el) return;
  const org = state.organizer;
  const colQ = (org.collectionSearch || "").trim().toLowerCase();
  const allCols = orgCollectionsAll();
  const matchCols = allCols.filter((c) => !colQ || c.toLowerCase().includes(colQ));
  const visibleCols = allCols.filter((c) => !colQ || c.toLowerCase().includes(colQ) || c === org.collection);
  const cols = ["__all__", ...visibleCols];
  const colIco = (c) => c === "__all__"
    ? `<svg class="org-col-ico" viewBox="0 0 16 16" aria-hidden="true"><rect x="2" y="2" width="5" height="5" rx="1" fill="none" stroke="currentColor" stroke-width="1.4"/><rect x="9" y="2" width="5" height="5" rx="1" fill="none" stroke="currentColor" stroke-width="1.4"/><rect x="2" y="9" width="5" height="5" rx="1" fill="none" stroke="currentColor" stroke-width="1.4"/><rect x="9" y="9" width="5" height="5" rx="1" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>`
    : `<svg class="org-col-ico" viewBox="0 0 16 16" aria-hidden="true"><path d="M2 9l1.6-5.2h8.8L14 9v3.6a.9.9 0 0 1-.9.9H2.9a.9.9 0 0 1-.9-.9z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M2 9h3.4l.8 1.7h3.6l.8-1.7H14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>`;
  el.innerHTML = cols.map((c) => `<div class="org-col-item ${org.collection === c ? "active" : ""}" data-col="${esc(c)}">${colIco(c)}<span class="org-col-name">${c === "__all__" ? "All items" : esc(c)}</span>${(c === "__all__" || c === "Inbox") ? "" : `<span class="org-col-acts"><button type="button" class="org-col-act" data-col-act="rename" data-col="${esc(c)}" title="Rename collection">✎</button><button type="button" class="org-col-act" data-col-act="delete" data-col="${esc(c)}" title="Delete collection">×</button></span>`}</div>`).join("") + (colQ && !matchCols.length ? `<div class="org-col-empty muted small">No collections match “${esc(org.collectionSearch)}”</div>` : "");
  el.querySelectorAll(".org-col-item").forEach((it) => it.addEventListener("click", () => {
    org.collection = it.dataset.col;
    org.selectedId = null; org.selectedItem = null;
    renderOrganizerView();
  }));
  // R78 C6: drop Organizer rows onto a collection to move them there ("All items" is not a target).
  el.querySelectorAll(".org-col-item").forEach((it) => {
    const col = it.dataset.col;
    if (col === "__all__") return;
    it.addEventListener("dragover", (e) => {
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
      it.classList.add("org-drop");
    });
    it.addEventListener("dragleave", () => it.classList.remove("org-drop"));
    it.addEventListener("drop", async (e) => {
      e.preventDefault();
      it.classList.remove("org-drop");
      let ids = [];
      try { ids = JSON.parse((e.dataTransfer && e.dataTransfer.getData("application/x-dkproxy-org-ids")) || "[]") || []; } catch (_) { ids = []; }
      if (!Array.isArray(ids) || !ids.length) { if ((state.organizer.dragIds || []).length) ids = state.organizer.dragIds.slice(); }
      if (!ids.length) return;
      try {
        const moved = await App.MoveOrganizerItems(ids, col);
        state.organizer.checkedIds = [];
        state.organizer.moveTarget = col;
        await refreshOrganizer(true);
        toast(`Moved ${moved} item(s) to ${col}`, "ok");
      } catch (err) { toast(errorMsg(err), "error"); }
    });
  });
  el.querySelectorAll(".org-col-act").forEach((b) => b.addEventListener("click", async (e) => {
    e.stopPropagation();
    const c = b.dataset.col; const act = b.dataset.colAct;
    if (act === "rename") {
      const nn = await appPrompt({ title: "Rename collection", message: `Enter a new name for collection “${c}”`, label: "New collection name", value: c, okLabel: "Confirm" });
      if (nn === null) return;
      const clean = nn.trim();
      if (!clean || clean === c) return;
      try {
        const cols = await App.RenameOrganizerCollection(c, clean);
        org.collections = cols || org.collections;
        org.extraCollections = (org.extraCollections || []).map((x) => (x === c ? clean : x));
        if (org.collection === c) org.collection = clean;
        toast("Collection renamed", "ok");
        await refreshOrganizer(true);
      } catch (err) { toast(errorMsg(err), "error"); }
    } else if (act === "delete") {
      if (!(await appConfirm({ title: "Delete collection", message: "Delete collection “" + c + "”? Items in it move to Inbox.", okLabel: "Delete" }))) return;
      try {
        const cols = await App.DeleteOrganizerCollection(c);
        org.collections = cols || org.collections;
        org.extraCollections = (org.extraCollections || []).filter((x) => x !== c);
        if (org.collection === c) org.collection = "Inbox";
        toast("Collection deleted", "ok");
        await refreshOrganizer(true);
      } catch (err) { toast(errorMsg(err), "error"); }
    }
  }));
}

// R79 O1: Burp renders the Organizer table shell even when the collection is empty, with the
// guidance as a line under it instead of a hero illustration.
function organizerTableHead() {
  return `<table class="data-table" id="organizer-table"><thead><tr><th class="org-check-cell"><input type="checkbox" id="org-check-all" aria-label="Select all visible items"></th><th>#</th><th>Time</th><th>Status</th><th>Tool</th><th>Method</th><th>Host</th><th>Path</th><th>Query</th><th>Param count</th><th>Status code</th><th>Length</th><th>Notes</th><th>Highlight</th></tr></thead>`;
}

function organizerEmptyHint() {
  return `<div class="org-empty-hint">To begin, select a flow in Logger or HTTP history and click <b>Send to Organizer</b> to keep a snapshot here for follow-up.</div>`;
}

function renderOrganizerTable() {
  const wrap = $("#org-table-wrap");
  if (!wrap) return;
  const org = state.organizer;
  const sum = $("#org-summary");
  if (sum) sum.textContent = `Filter settings: collection ${org.collection === "__all__" ? "all" : org.collection} · ${org.status || "all statuses"}${org.query ? ` · search “${org.query}”` : ""} · ${org.items.length} item(s)`;
  const allOrgItems = org.items || [];
  const toolFilter = org.tool || "";
  const list = toolFilter ? allOrgItems.filter((it) => String((it.flow && it.flow.source) || "").toLowerCase() === toolFilter) : allOrgItems;
  if (sum) sum.textContent = `Filter settings: collection ${org.collection === "__all__" ? "all" : org.collection} · ${org.status || "all statuses"}${toolFilter ? ` · tool ${toolFilter}` : ""}${org.query ? ` · search “${org.query}”` : ""} · ${list.length} item(s)`;
  const isEmptyCollection = !list.length && !org.status && !org.query && !toolFilter;
  const main = document.querySelector(".org-main");
  if (main) main.classList.remove("org-is-empty");
  const head = organizerTableHead();
  if (isEmptyCollection) {
    wrap.innerHTML = head + "<tbody></tbody></table>" + organizerEmptyHint();
    return;
  }
  if (!list.length) {
    wrap.innerHTML = `<div class="empty"><strong>No items match these filters</strong>Clear the status, tool or search filter to see this collection again.</div>`;
    return;
  }
  const rows = list.map((it) => {
    const f = it.flow || {};
    const respObj = f.response || {};
    const len = respObj.bodyLen != null ? respObj.bodyLen : (f.bodyLen != null ? f.bodyLen : "");
    const hl = it.highlight ? `<span class="hl-dot hl-${esc(it.highlight)}"></span>${esc(it.highlight)}` : "";
    const qi = String(f.path || "").indexOf("?");
    const orgQuery = qi >= 0 ? String(f.path).slice(qi + 1) : "";
    const orgPath = qi >= 0 ? String(f.path).slice(0, qi) : (f.path || "/");
    const orgQCount = orgQuery ? parseQueryPairs(f.path).length : 0;
    return `<tr data-id="${it.id}" draggable="true" class="${it.id === org.selectedId ? "selected" : ""}${it.highlight ? " hl-row-" + esc(String(it.highlight)) : ""}">
      <td class="org-check-cell"><input type="checkbox" class="org-check" data-id="${it.id}" ${(org.checkedIds || []).includes(it.id) ? "checked" : ""} aria-label="Select item ${it.id}"></td>
      <td class="num">${it.id}</td>
      <td class="nowrap">${esc(fmtTime(it.updatedAt))}</td>
      <td><span class="badge org-st-${esc(String(it.status || "New").replace(/\s+/g, "-").toLowerCase())}">${esc(it.status || "New")}</span></td>
      <td>${toolBadge(f.source)}</td>
      <td>${esc(String(f.method || "").toUpperCase())}</td>
      <td title="${esc(f.host || "")}">${esc(f.host || "")}</td>
      <td title="${esc(f.url || "")}">${esc(orgPath)}</td>
      <td title="${esc(orgQuery)}">${esc(orgQuery)}</td>
      <td class="num">${orgQCount || ""}</td>
      <td class="num st-${String(f.status || 0)[0]}">${f.status || ""}</td>
      <td class="num">${len}</td>
      <td title="${esc(it.note || "")}">${esc(it.note || "")}</td>
      <td>${hl}</td>
    </tr>`;
  }).join("");
  wrap.innerHTML = head + `<tbody>${rows}</tbody></table>`;
  const syncMoveBtn = () => {
    const n = (org.checkedIds || []).length;
    const btn = $("#org-move");
    if (btn) { btn.disabled = !n; btn.textContent = `Move checked (${n})`; }
    const all = $("#org-check-all");
    if (all) all.checked = !!list.length && n === list.length;
  };
  syncMoveBtn();
  const setChecked = (ids) => { org.checkedIds = Array.from(new Set(ids)); syncMoveBtn(); };
  wrap.querySelectorAll(".org-check").forEach((cb) => cb.addEventListener("click", (e) => e.stopPropagation()));
  wrap.querySelectorAll(".org-check").forEach((cb) => cb.addEventListener("change", () => {
    const id = Number(cb.dataset.id);
    const cur = new Set(org.checkedIds || []);
    if (cb.checked) cur.add(id); else cur.delete(id);
    setChecked(Array.from(cur));
  }));
  const allCb = $("#org-check-all");
  if (allCb) allCb.addEventListener("change", () => { setChecked(allCb.checked ? list.map((x) => x.id) : []); renderOrganizerTable(); });
  const moveBtn = $("#org-move");
  if (moveBtn) moveBtn.addEventListener("click", async () => {
    const target = $("#org-move-target") ? $("#org-move-target").value : (org.moveTarget || "");
    const ids = (org.checkedIds || []).slice();
    if (!ids.length) { toast("Check at least one item to move", "error"); return; }
    if (!target) { toast("Choose the collection to move them into", "error"); return; }
    try {
      const moved = await App.MoveOrganizerItems(ids, target);
      org.checkedIds = []; org.moveTarget = target;
      await refreshOrganizer(true);
      toast(`Moved ${moved} item(s) to ${target}`, "ok");
    } catch (e) { toast(errorMsg(e), "error"); }
  });
  const moveSel = $("#org-move-target");
  if (moveSel) {
    if (org.moveTarget && Array.from(moveSel.options).some((o) => o.value === org.moveTarget)) moveSel.value = org.moveTarget;
    moveSel.addEventListener("change", (e) => { org.moveTarget = e.target.value; });
  }
  wrap.querySelectorAll("tr[data-id]").forEach((tr) => tr.addEventListener("click", () => {
    const it = list.find((x) => x.id === Number(tr.dataset.id));
    if (!it) return;
    org.selectedId = it.id; org.selectedItem = it;
    renderOrganizerTable(); renderOrganizerDetail(it);
  }));
  // R78 C6: drag a row (or the checked set) onto a collection to move it there.
  wrap.querySelectorAll("tr[data-id]").forEach((tr) => {
    tr.addEventListener("dragstart", (e) => {
      const id = Number(tr.dataset.id);
      const checked = org.checkedIds || [];
      const ids = checked.includes(id) && checked.length > 1 ? checked.slice() : [id];
      org.dragIds = ids;
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = "move";
        try { e.dataTransfer.setData("application/x-dkproxy-org-ids", JSON.stringify(ids)); } catch (_) {}
        e.dataTransfer.setData("text/plain", String(ids.length));
      }
      tr.classList.add("org-dragging");
    });
    tr.addEventListener("dragend", () => { tr.classList.remove("org-dragging"); org.dragIds = null; });
  });
}

function renderOrganizerDetail(item) {
  const el = $("#org-detail");
  if (!el) return;
  const org = state.organizer;
  if (!item) {
    el.innerHTML = `<div class="empty"><strong>Select an Organizer item</strong>Choose an item above to review its snapshot, notes, status and collection.</div>`;
    return;
  }
  const f = item.flow || {};
  const cols = orgCollectionsAll();
  const colOpts = cols.map((c) => `<option value="${esc(c)}" ${c === item.collection ? "selected" : ""}>${esc(c)}</option>`).join("");
  const statusOpts = ORG_STATUSES.map((s) => `<option ${s === item.status ? "selected" : ""}>${esc(s)}</option>`).join("");
  const hlOpts = ORG_HIGHLIGHTS.map((h) => `<option value="${esc(h)}" ${h === item.highlight ? "selected" : ""}>${h || "None"}</option>`).join("");
  el.innerHTML = `
    <div class="detail-toolbar">
      <span class="detail-meta"><b>Organizer #${item.id}</b> · flow #${item.flowId} · ${toolBadge(f.source)} · <span class="mono">${esc(String(f.method || "").toUpperCase())}</span> <span class="mono">${esc(f.url || "")}</span> · ${esc(String(f.status || "—"))}</span>
      <span class="spacer"></span>
      <span class="detail-btn-sep" aria-hidden="true"></span>
      <button type="button" class="btn sm danger" id="org-delete" title="Delete this Organizer item">Delete</button>
    </div>
    <div class="detail-toolbar" style="gap:6px">
      <label class="inline muted">Collection <select id="org-item-collection">${colOpts}</select></label>
      <label class="inline muted">Status <select id="org-item-status">${statusOpts}</select></label>
      <label class="inline muted">Highlight <select id="org-item-highlight">${hlOpts}</select></label>
      <label class="inline muted">Notes <input type="text" id="org-item-note" value="${esc(item.note || "")}" placeholder="Add a note…" style="width:240px"></label>
      <button type="button" class="btn sm primary" id="org-item-save">Save</button>
      <span class="muted small" id="org-item-saved"></span>
    </div>
    <div class="detail-body" style="flex:1;min-height:0;display:flex;overflow:hidden">
      <div class="msg-grid" id="org-grid"></div>
      ${buildInspector(f)}
    </div>`;
  const grid = $("#org-grid");
  new MessageEditor(grid, { kind: "request", title: "Request", editable: false, draft: draftFromFlowRequest(f) });
  new MessageEditor(grid, { kind: "response", title: "Response", editable: false, draft: draftFromFlowResponse(f) });
  $("#org-item-save").addEventListener("click", async () => {
    const updated = clone(item);
    updated.collection = $("#org-item-collection").value || "Inbox";
    updated.status = $("#org-item-status").value || "New";
    updated.highlight = $("#org-item-highlight").value || "";
    updated.note = $("#org-item-note").value || "";
    try {
      const saved = await App.SaveOrganizerItem(updated);
      org.selectedId = saved.id; org.selectedItem = saved;
      await refreshOrganizer(true);
      toast("Organizer item saved", "ok");
    } catch (e) { toast(errorMsg(e), "error"); }
  });
  $("#org-delete").addEventListener("click", async () => {
    if (!(await appConfirm({ title: "Delete Organizer item", message: `Delete Organizer item #${item.id}? The original flow in history is not affected.`, okLabel: "Delete" }))) return;
    try { await App.DeleteOrganizerItem(item.id); org.selectedId = null; org.selectedItem = null; await refreshOrganizer(true); toast("Organizer item deleted"); } catch (e) { toast(errorMsg(e), "error"); }
  });
}

async function refreshOrganizer(force = false) {
  const org = state.organizer;
  if (org.loading) return;
  org.loading = true;
  try {
    const filterCol = org.collection === "__all__" ? "" : org.collection;
    const [items, cols] = await Promise.all([
      App.GetOrganizerItems(filterCol, org.status || "", org.query || ""),
      App.GetOrganizerCollections(),
    ]);
    org.items = items || [];
    org.collections = cols || ["Inbox"];
  } catch (e) { org.loading = false; toast(errorMsg(e), "error"); return; }
  org.loading = false;
  if (state.tab !== "organizer") return;
  renderOrganizerCollections();
  renderOrganizerTable();
  const cur = org.items.find((x) => x.id === org.selectedId);
  if (cur) {
    if (force || !org.selectedItem || org.selectedItem.id !== cur.id) { org.selectedItem = cur; renderOrganizerDetail(cur); }
  } else if (org.items.length) {
    org.selectedId = org.items[0].id; org.selectedItem = org.items[0]; renderOrganizerDetail(org.items[0]);
  } else {
    org.selectedId = null; org.selectedItem = null; renderOrganizerDetail(null);
  }
}

// ===========================================================================
// TARGET (site map + scope)
// ===========================================================================
function hostKeyOf(flow) {
  const scheme = flow.scheme || "http";
  const port = flow.port || defaultPort(scheme);
  const suffix = (scheme === "http" && port === 80) || (scheme === "https" && port === 443) ? "" : `:${port}`;
  return `${scheme}://${flow.host || ""}${suffix}`;
}

function renderTargetView() {
  const view = $("#view");
  if (!view) return;
  // Crawl paths is now a view switch inside Site map (Open Suite: URL view / Crawl paths view);
  // keep the legacy sub value working for old callers.
  if (state.target.sub === "crawl") { state.target.sub = "sitemap"; state.target.view = "crawl"; }
  view.innerHTML = `
    <div class="subbar">
      <button type="button" class="subtab ${state.target.sub === "sitemap" ? "active" : ""}" data-tsub="sitemap">Site map</button>
      <button type="button" class="subtab ${state.target.sub === "scope" ? "active" : ""}" data-tsub="scope">Scope</button>
      <button type="button" class="subtab ${state.target.sub === "issues" ? "active" : ""}" data-tsub="issues">Issues</button>
    </div>
    <div id="target-content" style="flex:1;min-height:0;display:flex;flex-direction:column;overflow:hidden"></div>`;
  view.querySelectorAll(".subtab").forEach((b) => b.addEventListener("click", () => { state.target.sub = b.dataset.tsub; renderTargetView(); }));
  if (state.target.sub === "scope") renderTargetScope();
  else if (state.target.sub === "issues") renderTargetIssues();
  else renderTargetSitemap();
}

// R79 P5: Target → Issues shows the findings themselves. The Scanner tab that used to hold this
// list (and its passive-rules / active-policy / scan sub-tabs) is gone from the navigation; the
// engine still parses every captured flow and fills this list.
function renderTargetIssues() {
  const root = $("#target-content");
  if (!root) return;
  if (!state.scanner.catalog) ensureScannerCatalog().then(() => { if (scannerIssuesVisible()) scannerPopulateCheckFilter(); });
  renderScannerIssues();
}

function flowTitleOf(f) {
  if (!f || !f.response) return "";
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(String(f.response.bodyText || ""));
  if (m) return m[1].replace(/\s+/g, " ").trim().slice(0, 80);
  const ct = String(f.mime || "");
  if (ct.includes("json")) {
    try { const j = JSON.parse(f.response.bodyText || ""); if (j && typeof j === "object" && j.title) return String(j.title).slice(0, 80); } catch (_) {}
  }
  return "";
}

function renderTargetSitemap() {
  const root = $("#target-content");
  if (!root) return;
  const t = state.target;
  const view = t.view === "crawl" ? "crawl" : "url";
  root.innerHTML = `
    <div class="target-viewbar">
      <div class="target-vswitch" role="tablist" aria-label="Site map view">
        <button type="button" class="target-vbtn ${view === "url" ? "active" : ""}" id="tg-view-url" data-tview="url">URL view</button>
        <button type="button" class="target-vbtn ${view === "crawl" ? "active" : ""}" id="tg-view-crawl" data-tview="crawl">Crawl paths view</button>
      </div>
    </div>
    <div id="target-sitemap-wrap" class="target-sitemap-wrap"></div>`;
  root.querySelectorAll(".target-vbtn").forEach((b) => b.addEventListener("click", () => { t.view = b.dataset.tview; renderTargetSitemap(); }));
  const wrap = $("#target-sitemap-wrap");
  if (view === "crawl") {
    renderTargetCrawl(wrap);
    loadTargetFlows(true);
    return;
  }
  wrap.innerHTML = `
    <div class="filterbar">
      <span class="filter-summary" id="tg-summary">Loading site map…</span>
      <label class="inline"><input type="checkbox" id="tg-hide-4xx" ${t.hide4xx ? "checked" : ""}> Hide 4xx</label>
      <label class="inline"><input type="checkbox" id="tg-hide-static" ${t.hideStatic ? "checked" : ""}> Hide static files</label>
      <label class="inline"><input type="checkbox" id="tg-hide-nonget" ${t.hideNonGet ? "checked" : ""}> Hide non-GET/HEAD</label>
      <button type="button" class="btn sm" id="tg-refresh">Refresh</button>
    </div>
    <div class="target-layout">
      <div class="target-main-row">
        <aside class="target-tree"><div id="tg-tree" class="target-tree-body"></div></aside>
        <div class="target-contents">
          <div class="target-contents-head"><span class="tch-title">Contents</span><span class="spacer"></span>
            <input type="text" id="tg-search" placeholder="Search" value="${esc(t.search || "")}" aria-label="Search" spellcheck="false" autocomplete="off">
            <button type="button" class="btn sm" id="tg-search-clear" title="Clear the contents search" ${t.search ? "" : "hidden"}>×</button>
            <button type="button" class="btn sm" id="tg-more" title="Contents actions" aria-haspopup="menu" aria-expanded="false">⋮</button>
            <div class="tg-more-menu" id="tg-more-menu" role="menu" hidden>
              <button type="button" class="tg-more-item" data-tgact="refresh" role="menuitem">Refresh site map</button>
              <button type="button" class="tg-more-item" data-tgact="clearsearch" role="menuitem">Clear search</button>
            </div>
          </div>
          <div class="table-wrap" id="tg-table-wrap"></div>
        </div>
        <aside class="target-issues-pane" id="tg-issues-pane" aria-label="Issues on the selected host"></aside>
      </div>
      <div class="target-detail-wrap"><div class="history-detail" id="tg-detail"></div></div>
    </div>`;
  ensureVerticalSplitter(document.querySelector(".target-layout"), "target-contents");
  const rerender = () => { renderTargetTree(); renderTargetContents(); };
  $("#tg-hide-4xx").addEventListener("change", (e) => { t.hide4xx = e.target.checked; rerender(); });
  $("#tg-hide-static").addEventListener("change", (e) => { t.hideStatic = e.target.checked; rerender(); });
  $("#tg-hide-nonget").addEventListener("change", (e) => { t.hideNonGet = e.target.checked; rerender(); });
  $("#tg-refresh").addEventListener("click", () => loadTargetFlows(true));
  const search = $("#tg-search");
  if (search) search.addEventListener("input", (e) => { t.search = e.target.value; const clr = $("#tg-search-clear"); if (clr) clr.hidden = !t.search; renderTargetContents(); });
  const clr = $("#tg-search-clear");
  if (clr) clr.addEventListener("click", () => { t.search = ""; renderTargetSitemap(); const el = $("#tg-search"); if (el) el.focus(); });
  // R79 T3: the Contents kebab — real actions only (refresh / clear the search).
  const moreBtn = $("#tg-more");
  const moreMenu = $("#tg-more-menu");
  if (moreBtn && moreMenu) {
    moreBtn.addEventListener("click", (e) => { e.stopPropagation(); moreMenu.hidden = !moreMenu.hidden; moreBtn.setAttribute("aria-expanded", String(!moreMenu.hidden)); });
    moreMenu.querySelectorAll(".tg-more-item").forEach((b) => b.addEventListener("click", () => {
      moreMenu.hidden = true; moreBtn.setAttribute("aria-expanded", "false");
      if (b.dataset.tgact === "refresh") loadTargetFlows(true);
      else if (b.dataset.tgact === "clearsearch") { t.search = ""; renderTargetSitemap(); }
    }));
    document.addEventListener("click", () => { if (!moreMenu.hidden) { moreMenu.hidden = true; moreBtn.setAttribute("aria-expanded", "false"); } }, { once: true });
  }
  loadTargetFlows(true);
}

function isStaticPath(path) {
  return /\.(css|js|mjs|map|png|jpe?g|gif|svg|ico|webp|woff2?|ttf|eot|otf|mp4|webm|mp3|pdf)(\?|$)/i.test(String(path || ""));
}

// ---- path-level site map helpers ----

function targetPathname(p) {
  let s = String(p || "/");
  const q = s.indexOf("?");
  if (q >= 0) s = s.slice(0, q);
  const h = s.indexOf("#");
  if (h >= 0) s = s.slice(0, h);
  if (!s.startsWith("/")) s = "/" + s;
  return s || "/";
}

function targetBuildPathTree(flows) {
  const root = { name: "/", path: "/", flows: [], children: new Map(), count: 0 };
  for (const f of flows) {
    const pn = targetPathname(f.path);
    const segs = pn.split("/").filter(Boolean);
    let node = root;
    node.count++;
    for (const seg of segs) {
      const p = (node.path === "/" ? "" : node.path) + "/" + seg;
      if (!node.children.has(seg)) node.children.set(seg, { name: seg, path: p, flows: [], children: new Map(), count: 0 });
      node = node.children.get(seg);
      node.count++;
    }
    node.flows.push(f);
  }
  return root;
}

function targetFindNode(host, path) {
  const root = targetBuildPathTree(host.flows);
  if (path === "/") return root;
  let node = root;
  for (const seg of String(path).split("/").filter(Boolean)) {
    if (!node.children.has(seg)) return null;
    node = node.children.get(seg);
  }
  return node;
}

function targetIssueHost(is) {
  let h = String(is.host || "");
  if (!h && is.url) { try { h = new URL(is.url).hostname; } catch (_) {} }
  return String(h || "").split(":")[0].toLowerCase();
}

function targetIssuePath(is) {
  if (is.path && String(is.path).startsWith("/")) return targetPathname(is.path);
  try { return new URL(is.url).pathname; } catch (_) { return ""; }
}

function targetHostIssues(host) {
  const t = state.target;
  if (!host || !t.issues || !t.issues.length) return [];
  const hk = String(host.key || "").replace(/^[a-z]+:\/\//i, "").split(":")[0].toLowerCase();
  return t.issues.filter((is) => targetIssueHost(is) === hk);
}

function targetNodeIssueCount(host, node) {
  const list = targetHostIssues(host);
  if (!list.length) return 0;
  if (node.flows && node.flows.length) return list.filter((is) => targetIssuePath(is) === node.path).length;
  return list.filter((is) => { const p = targetIssuePath(is); return p === node.path || (node.path !== "/" && p.startsWith(node.path + "/")); }).length;
}

function targetPathIssueCount(host, pathname) {
  return targetHostIssues(host).filter((is) => targetIssuePath(is) === pathname).length;
}

function targetSelectedIssueCount() {
  const t = state.target;
  const host = t.hosts.find((h) => h.key === t.selectedHost);
  if (!host) return 0;
  if (t.selectedPathKind === "host") return targetHostIssues(host).length;
  const node = targetFindNode(host, t.selectedPath);
  return node ? targetNodeIssueCount(host, node) : 0;
}

function targetSelectedLabel() {
  const t = state.target;
  const host = t.hosts.find((h) => h.key === t.selectedHost);
  if (!host) return "";
  if (t.selectedPathKind === "host") return host.key;
  return host.key + (t.selectedPath || "/");
}

function targetVisibleFlows() {
  const t = state.target;
  const host = t.hosts.find((h) => h.key === t.selectedHost);
  let list = host ? host.flows.slice() : [];
  if (t.selectedPathKind !== "host" && t.selectedPath) {
    if (t.selectedPathKind === "endpoint") list = list.filter((f) => targetPathname(f.path) === t.selectedPath);
    else list = list.filter((f) => { const p = targetPathname(f.path); return p === t.selectedPath || p.startsWith(t.selectedPath + "/"); });
  }
  if (t.hide4xx) list = list.filter((f) => !(f.status >= 400 && f.status < 500));
  if (t.hideStatic) list = list.filter((f) => !isStaticPath(f.path));
  if (t.hideNonGet) list = list.filter((f) => ["GET", "HEAD"].includes(String(f.method || "").toUpperCase()));
  if (t.search && String(t.search).trim()) {
    const q = String(t.search).trim().toLowerCase();
    list = list.filter((f) => [f.host, f.method, f.path, f.url, f.note, f.mime, flowTitleOf(f), String(f.status || "")].join(" ").toLowerCase().includes(q));
  }
  return list;
}

async function loadTargetFlows(force = false) {
  const t = state.target;
  if (t.loading) return;
  t.loading = true;
  t.issuesLoading = true;
  try {
    const [res, iss] = await Promise.all([
      App.GetFlows(2000, 0, ""),
      App.GetIssues("", "", "").catch(() => ({ issues: [] })),
    ]);
    t.flows = (res && res.flows) || [];
    t.issues = (iss && iss.issues) || [];
  } catch (e) { toast(errorMsg(e), "error"); t.loading = false; t.issuesLoading = false; return; }
  t.loading = false;
  t.issuesLoading = false;
  if (state.tab !== "target" || !["sitemap", "crawl"].includes(state.target.sub)) return;
  const map = new Map();
  for (const f of t.flows) {
    const k = hostKeyOf(f);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(f);
  }
  t.hosts = Array.from(map.entries()).map(([key, flows]) => ({ key, flows })).sort((a, b) => a.key.localeCompare(b.key));
  if (!t.selectedHost || !map.has(t.selectedHost)) {
    t.selectedHost = t.hosts.length ? t.hosts[0].key : "";
    t.selectedFlowId = null; t.selectedFlow = null;
    t.selectedPathKind = "host"; t.selectedPath = "__host__";
  }
  if (t.selectedPathKind !== "host") {
    const host = t.hosts.find((h) => h.key === t.selectedHost);
    const node = host ? targetFindNode(host, t.selectedPath) : null;
    if (!node) { t.selectedPathKind = "host"; t.selectedPath = "__host__"; }
  }
  if (state.target.sub === "sitemap" && state.target.view === "crawl") { renderTargetCrawl($("#target-sitemap-wrap")); return; }
  if (state.target.sub === "crawl") { renderTargetCrawl(); return; }
  renderTargetTree();
  renderTargetContents();
}

function renderTargetTree() {
  const el = $("#tg-tree");
  if (!el) return;
  const t = state.target;
  const host = t.hosts.find((h) => h.key === t.selectedHost);
  const hostIssueTotal = host ? targetHostIssues(host).length : 0;
  if (!t.hosts.length) { el.innerHTML = `<div class="queue-empty">No hosts yet. Browse through the proxy, then refresh.</div>`; return; }
  if (!t.collapsed) t.collapsed = [];
  const isCollapsed = (key) => t.collapsed.includes(key);
  const toggle = (key) => { const i = t.collapsed.indexOf(key); if (i >= 0) t.collapsed.splice(i, 1); else t.collapsed.push(key); renderTargetTree(); };
  const renderNode = (h, node, depth) => {
    const key = `${h.key}||${node.path}`;
    const hasChildren = node.children.size > 0;
    const collapsedHere = isCollapsed(key);
    const isSel = t.selectedHost === h.key && t.selectedPath === node.path && t.selectedPathKind !== "host";
    const kind = node.flows.length ? "endpoint" : "folder";
    const methods = Array.from(new Set(node.flows.map((f) => String(f.method || "GET").toUpperCase()))).slice(0, 4);
    const issueCount = targetNodeIssueCount(h, node);
    let html = `<div class="target-node ${kind} ${isSel ? "selected" : ""}" data-path="${esc(node.path)}" data-kind="${kind}" style="padding-left:${8 + depth * 13}px" title="${esc(node.path)}">`;
    html += hasChildren ? `<span class="tn-caret" data-caret="${esc(key)}" title="Expand / collapse">${collapsedHere ? "▸" : "▾"}</span>` : `<span class="tn-caret tn-caret-none"></span>`;
    html += `<span class="tn-name mono">${esc(node.name)}${kind === "folder" ? "/" : ""}</span>`;
    if (methods.length) html += `<span class="tn-methods">${methods.map((m) => `<span class="tn-method m-${esc(m.toLowerCase())}">${esc(m)}</span>`).join("")}</span>`;
    if (issueCount) html += `<span class="tn-issue-count" title="${issueCount} scanner issue(s) on this path">!${issueCount}</span>`;
    html += `<span class="tn-count" title="${node.count} flow(s) under this path">${node.count}</span></div>`;
    if (hasChildren && !collapsedHere) {
      for (const child of Array.from(node.children.values()).sort((a, b) => a.path.localeCompare(b.path))) html += renderNode(h, child, depth + 1);
    }
    return html;
  };
  el.innerHTML = t.hosts.map((h) => {
    const key = `host||${h.key}`;
    const col = isCollapsed(key);
    const tree = targetBuildPathTree(h.flows);
    const ic = targetHostIssues(h).length;
    let html = `<div class="target-host ${h.key === t.selectedHost ? "active" : ""}" data-key="${esc(h.key)}" title="${esc(h.key)}"><span class="th-caret" data-caret="${esc(key)}" title="Expand / collapse host">${col ? "▸" : "▾"}</span><span class="th-label mono">${esc(h.key)}</span>${ic ? `<span class="tn-issue-count" title="${ic} scanner issue(s) on this host">!${ic}</span>` : ""}<span class="th-count">${h.flows.length}</span></div>`;
    if (!col) {
      for (const child of Array.from(tree.children.values()).sort((a, b) => a.path.localeCompare(b.path))) html += renderNode(h, child, 0);
      if (tree.flows.length) {
        const sel = t.selectedHost === h.key && t.selectedPath === "/" && t.selectedPathKind === "endpoint";
        const methods = Array.from(new Set(tree.flows.map((f) => String(f.method || "GET").toUpperCase()))).slice(0, 4);
        html += `<div class="target-node endpoint ${sel ? "selected" : ""}" data-path="/" data-kind="endpoint" style="padding-left:8px"><span class="tn-caret tn-caret-none"></span><span class="tn-name mono">/</span><span class="tn-methods">${methods.map((m) => `<span class="tn-method m-${esc(m.toLowerCase())}">${esc(m)}</span>`).join("")}</span><span class="tn-count">${tree.flows.length}</span></div>`;
      }
    }
    return html;
  }).join("");
  el.querySelectorAll("[data-caret]").forEach((c) => c.addEventListener("click", (e) => { e.stopPropagation(); toggle(c.dataset.caret); }));
  el.querySelectorAll(".target-host").forEach((hEl) => hEl.addEventListener("click", () => {
    t.selectedHost = hEl.dataset.key;
    t.selectedPathKind = "host"; t.selectedPath = "__host__";
    t.selectedFlowId = null; t.selectedFlow = null; t.selectedIssueId = 0;
    renderTargetTree(); renderTargetContents();
  }));
  el.querySelectorAll(".target-node").forEach((nEl) => nEl.addEventListener("click", () => {
    t.selectedPath = nEl.dataset.path; t.selectedPathKind = nEl.dataset.kind;
    t.selectedFlowId = null; t.selectedFlow = null; t.selectedIssueId = 0;
    renderTargetTree(); renderTargetContents();
  }));
}

function targetFilterSummary() {
  const t = state.target;
  // R79 T2: Burp's Site map filter summary — same "Site map filter: " prefix and the same
  // clause wording/polarity for the three filters dkproxy really has.
  const parts = [];
  parts.push(t.hide4xx ? "hiding 4xx responses" : "showing 4xx responses");
  parts.push(t.hideStatic ? "hiding CSS, image and general binary content" : "showing CSS, image and general binary content");
  parts.push(t.hideNonGet ? "hiding POST, PUT, PATCH, DELETE, HEAD, OPTIONS and other-method requests" : "showing POST, PUT, PATCH, DELETE, HEAD, OPTIONS and other-method requests");
  let s = "Site map filter: " + parts.join("; ");
  if (t.selectedHost) {
    const iss = targetSelectedIssueCount();
    s += ` · node ${targetSelectedLabel()}${t.selectedPathKind !== "host" && t.selectedPathKind !== "endpoint" ? "/" : ""}${iss ? ` · !${iss} issue(s)` : ""}`;
  }
  return s;
}

function targetOpenIssuesForPath(path) {
  state.scanner.sub = "issues";
  state.scanner.filterQuery = path;
  state.scanner.filterCheck = "";
  state.scanner.filterSeverity = "";
  state.scanner.selectedIssueId = null;
  state.scanner.selectedIssue = null;
  state.target.sub = "issues";
  state.tab = "target";
  renderTopbar();
  renderTargetView();
}

function renderTargetContents() {
  const wrap = $("#tg-table-wrap");
  if (!wrap) return;
  const t = state.target;
  renderTargetIssuesPane();
  const sum = $("#tg-summary"); if (sum) sum.textContent = targetFilterSummary();
  const list = targetVisibleFlows();
  // R79 T1: Burp Target ▸ Site map Contents columns, exact order (Host, Method, URL, Params,
  // Length, MIME type, Status code, Title) — Notes/Time requested are not Burp columns here.
  const head = `<table class="data-table" id="target-table"><thead><tr><th>Host</th><th>Method</th><th>URL</th><th>Params</th><th>Length</th><th>MIME type</th><th>Status code</th><th>Title</th></tr></thead><tbody>`;
  if (!t.selectedHost || !list.length) {
    wrap.innerHTML = head + `<tr class="empty-row"><td colspan="8">${t.selectedHost ? `No requests match the current filters for ${esc(targetSelectedLabel())} — relax the checkboxes, clear the search or pick another path node.` : "No site map data yet — captured proxy traffic grouped by host and URL path will appear here."}</td></tr></tbody></table>`;
    renderTargetDetail(null);
    return;
  }
  const rows = list.map((f) => {
    const len = f.hasResponse && f.response ? f.response.bodyLen : 0;
    const pc = parseQueryPairs(f.path).length;
    const title = flowTitleOf(f);
    return `<tr data-id="${f.id}" class="${f.id === t.selectedFlowId ? "selected" : ""}${f.highlight ? " hl-row-" + esc(String(f.highlight)) : ""}">
      <td title="${esc(f.host || "")}">${esc(f.host || "")}</td><td>${esc(String(f.method || "").toUpperCase())}</td>
      <td class="url" title="${esc(f.url || "")}">${esc(f.path || "/")}</td>
      <td class="num">${pc || ""}</td>
      <td class="num">${len || ""}</td>
      <td>${esc(f.mime || "")}</td>
      <td class="num st-${String(f.status || 0)[0]}">${f.status || ""}</td>
      <td class="tg-title" title="${esc(title)}">${esc(title)}</td>
    </tr>`;
  }).join("");
  wrap.innerHTML = head + rows + `</tbody></table>`;
  wrap.querySelectorAll("tr[data-id]").forEach((tr) => tr.addEventListener("click", () => {
    const f = list.find((x) => x.id === Number(tr.dataset.id));
    if (!f) return;
    t.selectedFlowId = f.id; t.selectedFlow = f;
    wrap.querySelectorAll("tr[data-id]").forEach((r) => r.classList.toggle("selected", Number(r.dataset.id) === f.id));
    renderTargetDetail(f);
  }));
  const cur = list.find((f) => f.id === t.selectedFlowId);
  if (cur) { t.selectedFlow = cur; renderTargetDetail(cur); }
  else { t.selectedFlowId = list[0].id; t.selectedFlow = list[0]; wrap.querySelector("tr[data-id]")?.classList.add("selected"); renderTargetDetail(list[0]); }
}

// Target → persistent right-hand Issues pane (Open Suite keeps issues beside the Contents table).
function renderTargetIssuesPane() {
  const el = $("#tg-issues-pane");
  if (!el) return;
  const t = state.target;
  const host = t.hosts.find((h) => h.key === t.selectedHost);
  let list = host ? targetHostIssues(host) : [];
  // R78 C3: the pane follows the site-map selection — an endpoint shows its own issues, a folder
  // shows its subtree. "Whole host" widens it back without changing the selection.
  const selPath = t.selectedPathKind !== "host" ? String(t.selectedPath || "") : "";
  const narrowed = !!(selPath && t.issueScope !== "host");
  if (narrowed) {
    list = list.filter((is) => {
      const p = targetIssuePath(is);
      return t.selectedPathKind === "endpoint" ? p === selPath : (p === selPath || p.startsWith(selPath.replace(/\/$/, "") + "/"));
    });
  }
  const scopeLabel = narrowed ? targetSelectedLabel() : (host ? host.key : "");
  const groups = new Map();
  for (const is of list) {
    const k = String(is.checkId || is.title || "issue");
    if (!groups.has(k)) groups.set(k, { key: k, title: is.title || is.checkId || "Issue", severity: is.severity || "", confidence: is.confidence || "", items: [] });
    groups.get(k).items.push(is);
  }
  const rows = Array.from(groups.values()).map((g) => {
    const first = g.items[0];
    const isSel = t.selectedIssueId && g.items.some((x) => x.id === t.selectedIssueId);
    return `<div class="tgi-row ${isSel ? "selected" : ""}" data-issue="${first.id}" title="${esc(g.title)}"><span class="tgi-sev sev-${esc(String(g.severity || "").toLowerCase())}"></span><span class="tgi-title">${esc(g.title)}</span>${g.items.length > 1 ? `<span class="tgi-count">[${g.items.length}]</span>` : ""}</div>`;
  }).join("");
  let adv = "";
  if (t.selectedIssueId) {
    const is = list.find((x) => x.id === t.selectedIssueId);
    if (is) {
      adv = `<div class="tgi-advisory" id="tg-issue-advisory">
        <div class="tgi-adv-head"><b>${esc(is.title || "Issue")}</b></div>
        <div class="tgi-adv-meta muted small">${esc(is.severity || "")}${is.confidence ? " · confidence " + esc(is.confidence) : ""}${is.status ? " · " + esc(is.status) : ""}${is.checkId ? " · " + esc(is.checkId) : ""}</div>
        ${is.url ? `<div class="tgi-adv-url mono small">${esc(is.url)}</div>` : ""}
        ${is.evidence ? `<pre class="tgi-adv-pre">${esc(String(is.evidence).slice(0, 700))}</pre>` : ""}
        ${is.description ? `<div class="tgi-adv-text">${esc(String(is.description).slice(0, 500))}</div>` : ""}
        ${is.remediation ? `<div class="tgi-adv-text"><b>Remediation:</b> ${esc(String(is.remediation).slice(0, 400))}</div>` : ""}
      </div>`;
    }
  }
  const scopeBtn = (!t.selectedPathKind || t.selectedPathKind === "host") ? "" : `<button type="button" class="btn sm" id="tg-issue-scope" title="Show issues for the whole host instead of the selected site-map entry">${narrowed ? "Whole host" : "Selected only"}</button>`;
  el.innerHTML = `<div class="tgi-head"><b>Issues</b><span class="muted small">${list.length ? `${list.length} on ${esc(scopeLabel)}` : `none on ${esc(scopeLabel)}`}</span>${scopeBtn}</div>
    <div class="tgi-list">${rows || `<div class="tgi-empty muted small">${narrowed ? "No issues on this site-map entry. Use Whole host to see the host's issues." : "No issues on the selected host yet. The scan engine adds findings here as traffic is captured."}</div>`}</div>${adv}`;
  const scopeEl = $("#tg-issue-scope");
  if (scopeEl) scopeEl.addEventListener("click", () => { t.issueScope = narrowed ? "host" : "path"; renderTargetIssuesPane(); });
  el.querySelectorAll(".tgi-row").forEach((r) => r.addEventListener("click", () => {
    const id = Number(r.dataset.issue);
    const is = list.find((x) => x.id === id);
    t.selectedIssueId = t.selectedIssueId === id ? 0 : id;
    if (t.selectedIssueId && is && is.flowId) {
      const f = (t.flows || []).find((x) => x.id === is.flowId);
      if (f) { t.selectedFlowId = f.id; t.selectedFlow = f; }
    }
    renderTargetContents();
  }));
}

function renderTargetDetail(flow) {
  const el = $("#tg-detail");
  if (!el) return;
  if (!flow) {
    el.innerHTML = `<div class="empty"><strong>Select a URL</strong>Pick a row above to view request/response and Inspector details for that site-map entry.</div>`;
    return;
  }
  const t = state.target;
  const host = t.hosts.find((h) => h.key === t.selectedHost);
  const pn = targetPathname(flow.path);
  const issueCount = host ? targetPathIssueCount(host, pn) : 0;
  el.innerHTML = `
    <div class="detail-toolbar">
      <span class="detail-meta"><b>#${flow.id}</b> · <span class="mono">${esc(String(flow.method || "").toUpperCase())}</span> <span class="mono">${esc(flow.url || "")}</span> · <b>${flow.status || "—"}</b> · ${esc(String(flow.durationMs || 0))} ms</span>
      <span class="spacer"></span>
      ${issueCount ? `<button type="button" class="btn sm" id="tg-view-issues" title="Open Target → Issues filtered to this path">Issues !${issueCount}</button>` : ""}
      <button type="button" class="btn sm" id="tg-send-repeater" title="Open this path's request in a new Repeater tab">Send to Repeater</button>
      <button type="button" class="btn sm" id="tg-send-intruder" title="Open a new Intruder attack tab with this request">Send to Intruder</button>
      <button type="button" class="btn sm" id="tg-send-comparer" title="Add this flow as a Comparer shelf item">Send to Comparer</button>
      <button type="button" class="btn sm" id="tg-organizer" title="Save a snapshot of this flow in Organizer">Send to Organizer</button>
      <span class="detail-btn-sep" aria-hidden="true"></span>
      <button type="button" class="btn sm" id="tg-copy-curl" title="Copy this request as a curl command">Copy as curl</button>
    </div>
    <div class="detail-body" style="flex:1;min-height:0;display:flex;overflow:hidden">
      <div class="msg-grid" id="tg-grid"></div>
      ${buildInspector(flow)}
    </div>`;
  const grid = $("#tg-grid");
  new MessageEditor(grid, { kind: "request", title: "Request", editable: false, draft: draftFromFlowRequest(flow) });
  new MessageEditor(grid, { kind: "response", title: "Response", editable: false, draft: draftFromFlowResponse(flow) });
  const vib = $("#tg-view-issues");
  if (vib) vib.addEventListener("click", () => targetOpenIssuesForPath(pn));
  $("#tg-send-repeater").addEventListener("click", () => sendFlowToRepeater(flow));
  $("#tg-send-intruder").addEventListener("click", () => sendFlowToIntruder(flow));
  $("#tg-send-comparer").addEventListener("click", () => sendFlowToComparer(flow));
  $("#tg-organizer").addEventListener("click", () => sendFlowToOrganizer(flow));
  $("#tg-copy-curl").addEventListener("click", () => copyAsCurl(flow));
}

// ---- Crawl paths: discover links/API paths from captured responses, optionally fetch them ----
const CRAWL_MAX_PER_HOST = 500;

function crawlDecodeEntities(s) {
  return String(s || "").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
}

function crawlTryResolve(raw, baseUrl) {
  try {
    const u = new URL(crawlDecodeEntities(raw).trim(), baseUrl);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    u.hash = "";
    return u;
  } catch (_) { return null; }
}

function crawlResponseBody(flow) {
  const r = flow.response || {};
  if (r.bodyText) return String(r.bodyText);
  if (r.bodyBase64) {
    try {
      const bin = atob(r.bodyBase64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    } catch (_) {}
  }
  return "";
}

function crawlExtractCandidates(flow) {
  const out = [];
  if (!flow || !flow.hasResponse || !flow.url) return out;
  let resp;
  try { resp = new URL(flow.url); } catch (_) { return out; }
  const add = (raw, kind) => {
    if (!raw) return;
    const u = crawlTryResolve(raw, flow.url);
    if (!u || u.origin !== resp.origin) return; // same host only: external links ignored
    const p = u.pathname + u.search;
    if (!p || p === "/" || p.length > 320) return;
    out.push({ path: p, url: u.toString(), kind, foundIn: flow.path || "/" });
  };
  const headers = (flow.response && flow.response.headers) || [];
  const ctHeader = headers.find((h) => String(h.name || "").toLowerCase() === "content-type");
  for (const h of headers) if (String(h.name || "").toLowerCase() === "location") add(h.value, "redirect");
  const r = flow.response || {};
  const size = r.bodyLen || 0;
  if (size > 1000000) return out;
  const body = crawlResponseBody(flow);
  if (!body) return out;
  const lct = (String(flow.mime || "") + " " + String((ctHeader && ctHeader.value) || "")).toLowerCase();
  if (lct.includes("text/html") || lct.includes("application/xhtml")) {
    const re = /(?:href|src|action|poster|data-url)\s*=\s*["']([^"'<>]+)["']/gi;
    let m;
    while ((m = re.exec(body))) add(m[1], "link");
  }
  if (lct.includes("javascript") || lct.includes("ecmascript") || lct.includes("text/html") || lct.includes("application/json") || lct.includes("text/plain") || lct.includes("xml")) {
    const re2 = /["'`](\/[A-Za-z0-9_\-./~%?=&+:@!#$,;]{1,220})["'`]/g;
    let m, count = 0;
    while ((m = re2.exec(body)) && count < 180) { add(m[1], "script/api"); count++; }
  }
  return out;
}

function crawlPathsForHost(host) {
  const map = new Map();
  if (!host) return [];
  for (const f of host.flows) {
    for (const c of crawlExtractCandidates(f)) {
      let e = map.get(c.path);
      if (!e) {
        e = { path: c.path, url: c.url, kind: c.kind, foundIn: new Set(), requestedExact: false, requestedPath: false };
        map.set(c.path, e);
      }
      e.foundIn.add(c.foundIn);
      if (c.kind === "redirect") e.kind = "redirect";
      if (map.size >= CRAWL_MAX_PER_HOST * 2) break;
    }
  }
  const items = Array.from(map.values()).slice(0, CRAWL_MAX_PER_HOST);
  for (const e of items) {
    for (const f of host.flows) {
      const fp = String(f.path || "/");
      if (fp === e.path) { e.requestedExact = true; e.requestedPath = true; break; }
      if (targetPathname(fp) === targetPathname(e.path)) e.requestedPath = true;
    }
  }
  return items.sort((a, b) => a.path.localeCompare(b.path));
}

function crawlHostParts(hostKey, path) {
  try {
    const u = new URL(hostKey);
    const scheme = u.protocol === "https:" ? "https" : "http";
    return { scheme, host: u.hostname, port: Number(u.port) || defaultPort(scheme), path };
  } catch (_) { return null; }
}

// R78 C3: recursive crawl of the selected host from its root, server-side (App.StartCrawl). Every
// fetched URL is persisted as a flow with source "crawler", so the discovered paths show up in this
// table after the flow reload.
async function startCrawlFromTarget(host) {
  const t = state.target;
  const parts = crawlHostParts(host.key);
  if (!parts) return;
  const depthEl = $("#tc-depth"), maxEl = $("#tc-maxurls");
  const depth = Math.max(1, Math.min(5, parseInt(depthEl && depthEl.value, 10) || 2));
  const maxUrls = Math.max(1, Math.min(200, parseInt(maxEl && maxEl.value, 10) || 40));
  t.crawlDepth = depth; t.crawlMaxUrls = maxUrls;
  const key = `crawl-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  t.crawlKey = key; t.crawling = true;
  const btn = $("#tc-crawl"), stop = $("#tc-stop");
  if (btn) { btn.disabled = true; btn.textContent = "Crawling…"; }
  if (stop) stop.disabled = false;
  try {
    const res = await App.StartCrawl({ scheme: parts.scheme, host: parts.host, port: parts.port, path: "/", method: "GET", headers: [], maxDepth: depth, maxUrls, crossHost: false }, key);
    t.lastCrawl = res;
    await loadTargetFlows(true);
    refreshHealth().catch(() => {});
    if (res.error) toast(res.error, "error");
    else toast(`Crawl ${res.canceled ? "stopped" : "done"}: ${res.fetched} fetched, ${res.discovered} discovered${res.truncated ? " (URL cap reached)" : ""}`, "ok");
  } catch (e) { toast(errorMsg(e), "error"); }
  finally { t.crawling = false; t.crawlKey = ""; renderTargetCrawl(); }
}

async function fetchCrawlPaths(paths) {
  const t = state.target;
  const host = (t.hosts || []).find((h) => h.key === t.selectedHost);
  if (!host || !paths || !paths.length) return;
  const parts = crawlHostParts(host.key);
  if (!parts) return;
  const btn = $("#tc-fetch");
  if (btn) { btn.disabled = true; btn.textContent = "Fetching…"; }
  let ok = 0, fail = 0;
  for (const p of paths) {
    try {
      await App.FetchCrawlPath({ scheme: parts.scheme, host: parts.host, port: parts.port, method: "GET", path: p, headers: [], bodyText: "" });
      ok++;
    } catch (_) { fail++; }
  }
  await loadTargetFlows(true);
  refreshHealth().catch(() => {});
  toast(`Crawl fetched ${ok} path(s)${fail ? `, ${fail} error(s)` : ""}`, fail ? "error" : "ok");
}

async function sendCrawlPathToRepeater(hostKey, path) {
  const parts = crawlHostParts(hostKey, path);
  if (!parts) return;
  await ensureRepeaterLoaded();
  const tab = newRepeaterTab({
    title: `GET ${path}`.slice(0, 48),
    request: { scheme: parts.scheme, host: parts.host, port: parts.port, method: "GET", path, headers: [], bodyText: "", followRedirects: false, useCookieJar: false },
  });
  state.repeater.tabs.push(tab);
  state.repeater.activeId = tab.id;
  switchTab("repeater");
  toast(`Sent ${path} to Repeater`, "ok");
}

function renderTargetCrawl(container) {
  const root = container || $("#target-content");
  if (!root) return;
  const t = state.target;
  const hosts = t.hosts || [];
  if (!hosts.length) {
    root.innerHTML = `<div class="empty"><strong>No crawl paths yet</strong>Capture traffic through the proxy first. Crawl paths are discovered from captured HTML links, quoted /paths in HTML/JS/JSON, and Location redirects on the selected host. <button type="button" class="btn sm" id="tc-refresh-empty">Refresh</button></div>`;
    const b = $("#tc-refresh-empty"); if (b) b.addEventListener("click", () => loadTargetFlows(true));
    return;
  }
  if (!t.selectedHost || !hosts.some((h) => h.key === t.selectedHost)) t.selectedHost = hosts[0].key;
  const host = hosts.find((h) => h.key === t.selectedHost);
  const items = crawlPathsForHost(host);
  const unrequested = items.filter((x) => !x.requestedExact);
  const exactReq = items.filter((x) => x.requestedExact).length;
  root.innerHTML = `
    <div class="filterbar">
      <span class="filter-summary" id="tc-summary"></span>
      <label class="inline">Host <select id="tc-host">${hosts.map((h) => `<option value="${esc(h.key)}">${esc(h.key)}</option>`).join("")}</select></label>
      <label class="inline" title="How many link levels the crawl follows from the host root (1-5)">Depth <input type="number" id="tc-depth" min="1" max="5" value="${t.crawlDepth || 2}" style="width:52px"></label>
      <label class="inline" title="Stop the crawl after this many requests (1-200)">Max URLs <input type="number" id="tc-maxurls" min="1" max="200" value="${t.crawlMaxUrls || 40}" style="width:60px"></label>
      <button type="button" class="btn sm" id="tc-crawl" ${t.crawling ? "disabled" : ""} title="Recursive crawl from the host root: fetch a page, follow its HTML links, form actions, quoted /paths in scripts and Location redirects, up to this depth. Plain HTTP — JavaScript is not executed.">${t.crawling ? "Crawling…" : "Crawl to depth"}</button>
      <button type="button" class="btn sm danger" id="tc-stop" ${t.crawling ? "" : "disabled"} title="Stop the running crawl; what it already fetched is kept">Stop</button>
      <button type="button" class="btn sm" id="tc-refresh">Refresh</button>
      <button type="button" class="btn primary sm" id="tc-fetch" ${unrequested.length ? "" : "disabled"} title="Request discovered paths that have not been requested yet (up to 25 per click)">Fetch unrequested (${Math.min(unrequested.length, 25)})</button>
    </div>
    <div class="hint" style="padding:4px 10px">Crawl paths are discovered from captured responses on this host: HTML href/src/action, quoted <span class="mono">/paths</span> in HTML/JS/JSON/text, and <span class="mono">Location</span> redirects. External origins are ignored. “Requested” compares exact path+query against captured flows (any source). <b>Fetch</b> sends GET directly with source <span class="mono">crawler</span>; new responses may reveal further paths.</div>
    <div class="table-wrap" id="tc-table-wrap" style="border-top:1px solid var(--border)"></div>`;
  $("#tc-host").value = t.selectedHost;
  const sum = $("#tc-summary");
  if (sum) sum.textContent = `Crawl paths: ${items.length} discovered · ${exactReq} requested · ${unrequested.length} not requested` + (t.lastCrawl ? ` · last crawl: ${t.lastCrawl.canceled ? "stopped" : "done"}, ${t.lastCrawl.fetched} fetched, ${t.lastCrawl.discovered} discovered${t.lastCrawl.truncated ? " (cap reached)" : ""}` : "");
  const wrap = $("#tc-table-wrap");
  if (!items.length) {
    wrap.innerHTML = `<div class="empty"><strong>No paths discovered yet</strong>Responses captured for ${esc(host.key)} did not contain HTML links, quoted paths or redirects. Capture a page with links/scripts, then Refresh.</div>`;
  } else {
    wrap.innerHTML = `<table class="data-table" id="crawl-table"><thead><tr><th>#</th><th>Path</th><th>Kind</th><th>Found in</th><th>Requested</th><th>Actions</th></tr></thead><tbody>${items.map((it, i) => `<tr data-path="${esc(it.path)}"><td class="num">${i + 1}</td><td class="url mono" title="${esc(it.url)}">${esc(it.path)}</td><td><span class="badge crawl-kind">${esc(it.kind)}</span></td><td class="small">${esc(Array.from(it.foundIn).slice(0, 3).join(", "))}${it.foundIn.size > 3 ? ` +${it.foundIn.size - 3}` : ""}</td><td>${it.requestedExact ? "✓" : it.requestedPath ? "path ✓" : "—"}</td><td class="nowrap"><button type="button" class="btn sm tc-rep" data-path="${esc(it.path)}">Send to Repeater</button> <button type="button" class="btn sm tc-fetch-one" data-path="${esc(it.path)}" ${it.requestedExact ? "disabled" : ""}>Fetch</button></td></tr>`).join("")}</tbody></table>`;
    wrap.querySelectorAll(".tc-rep").forEach((b) => b.addEventListener("click", () => sendCrawlPathToRepeater(host.key, b.dataset.path)));
    wrap.querySelectorAll(".tc-fetch-one").forEach((b) => b.addEventListener("click", () => fetchCrawlPaths([b.dataset.path])));
  }
  $("#tc-host").addEventListener("change", (e) => { t.selectedHost = e.target.value; renderTargetCrawl(); });
  const crawlBtn = $("#tc-crawl");
  if (crawlBtn) crawlBtn.addEventListener("click", () => startCrawlFromTarget(host));
  const stopBtn = $("#tc-stop");
  if (stopBtn) stopBtn.addEventListener("click", async () => {
    if (!t.crawling || !t.crawlKey) return;
    try { await App.CancelCrawl(t.crawlKey); toast("Stopping crawl…", "ok"); } catch (e) { toast(errorMsg(e), "error"); }
  });
  $("#tc-refresh").addEventListener("click", () => loadTargetFlows(true));
  const fetchBtn = $("#tc-fetch");
  if (fetchBtn) fetchBtn.addEventListener("click", () => fetchCrawlPaths(unrequested.slice(0, 25).map((x) => x.path)));
}

function renderTargetScope() {
  const root = $("#target-content");
  if (!root) return;
  const t = state.target;
  if (!state.settings) { root.innerHTML = `<div class="empty">Loading scope…</div>`; refreshSettings().then(() => { if (state.tab === "target" && state.target.sub === "scope") renderTargetScope(); }); return; }
  if (t.includeDraft === null || t.includeDraft === undefined) t.includeDraft = clone(state.settings.scopeInclude || []);
  if (t.excludeDraft === null || t.excludeDraft === undefined) t.excludeDraft = clone(state.settings.scopeExclude || []);
  const rowsFor = (arr, kind) => arr.length ? arr.map((p, i) => `<tr><td><input type="text" class="scope-pattern" data-kind="${kind}" data-idx="${i}" value="${esc(p)}" placeholder="https://*.example.com/*" style="width:100%;font-family:var(--mono)"></td><td style="width:74px"><button type="button" class="btn sm scope-remove" data-kind="${kind}" data-idx="${i}">Remove</button></td></tr>`).join("") : `<tr><td colspan="2" class="muted" style="padding:8px">No patterns — ${kind === "include" ? "everything is in scope" : "nothing excluded"}.</td></tr>`;
  root.innerHTML = `
    <div class="settings-wrap">
      <div class="settings-card" style="max-width:1050px">
        <h2>Target scope</h2>
        <p class="desc">Use these settings to define exactly what hosts and URLs constitute the target for your current work. Scope affects the <b>In scope</b> flag on captured flows, the Logger/history scope filter and “Only intercept in-scope items”. Patterns are full-URL globs, one per row; an empty include list means everything is in scope; exclude patterns always win. Changes apply to future captures and interception.</p>
        <h3>Include in scope</h3>
        <table class="data-table" style="width:100%"><thead><tr><th>Pattern (full-URL glob)</th><th>Actions</th></tr></thead><tbody>${rowsFor(t.includeDraft, "include")}</tbody></table>
        <div class="settings-actions"><button type="button" class="btn sm" id="scope-add-include">+ Add include pattern</button><span class="muted small">e.g. <span class="mono">https://*.example.com/*</span> or <span class="mono">http://127.0.0.1:*/*</span></span></div>
        <h3>Exclude from scope</h3>
        <table class="data-table" style="width:100%"><thead><tr><th>Pattern (full-URL glob)</th><th>Actions</th></tr></thead><tbody>${rowsFor(t.excludeDraft, "exclude")}</tbody></table>
        <div class="settings-actions"><button type="button" class="btn sm" id="scope-add-exclude">+ Add exclude pattern</button><span class="muted small">e.g. <span class="mono">https://*.example.com/logout*</span></span></div>
        <div class="settings-actions" style="margin-top:16px">
          <button type="button" class="btn primary" id="scope-save">Save scope</button>
          <button type="button" class="btn" id="scope-revert">Revert changes</button>
          <span class="muted small" id="scope-status">${esc(t.scopeStatus || "")}</span>
        </div>
      </div>
    </div>`;
  root.querySelectorAll(".scope-pattern").forEach((inp) => inp.addEventListener("input", (e) => {
    const arr = e.target.dataset.kind === "include" ? t.includeDraft : t.excludeDraft;
    arr[Number(e.target.dataset.idx)] = e.target.value;
  }));
  root.querySelectorAll(".scope-remove").forEach((b) => b.addEventListener("click", (e) => {
    const kind = e.target.dataset.kind; const arr = kind === "include" ? t.includeDraft : t.excludeDraft;
    arr.splice(Number(e.target.dataset.idx), 1); renderTargetScope();
  }));
  $("#scope-add-include").addEventListener("click", () => { t.includeDraft.push(""); renderTargetScope(); });
  $("#scope-add-exclude").addEventListener("click", () => { t.excludeDraft.push(""); renderTargetScope(); });
  $("#scope-revert").addEventListener("click", () => { t.includeDraft = null; t.excludeDraft = null; t.scopeStatus = ""; renderTargetScope(); });
  $("#scope-save").addEventListener("click", async () => {
    const next = clone(state.settings);
    next.scopeInclude = (t.includeDraft || []).map((x) => x.trim()).filter(Boolean);
    next.scopeExclude = (t.excludeDraft || []).map((x) => x.trim()).filter(Boolean);
    try {
      state.settings = await App.SaveSettings(next);
      t.includeDraft = clone(state.settings.scopeInclude || []); t.excludeDraft = clone(state.settings.scopeExclude || []);
      t.scopeStatus = "Saved " + new Date().toLocaleTimeString();
      renderTargetScope();
      toast("Scope saved", "ok");
    } catch (e) { toast(errorMsg(e), "error"); }
  });
}

// ===========================================================================
// DASHBOARD
// ===========================================================================
function renderDashboardView() {
  const view = $("#view");
  if (!view) return;
  const d = state.dashboard;
  d.filter = d.filter || "";
  d.rightTab = d.rightTab || "summary";
  d.issuesLoaded = false; d.issuesLoading = false; d.issuesError = "";
  view.innerHTML = `
    <div class="dash-split">
      <aside class="dash-left" aria-label="Tasks">
        <div class="dash-left-head"><h2>Tasks</h2><span class="spacer"></span><button type="button" class="btn primary" id="dash-new-scan" title="Start a scan with a target, profile (Lightweight/Fast/Balanced/Deep/Custom) and review step">New scan</button><button type="button" class="btn" id="dash-new-live" title="Live audit tasks capture every flow that passes through the proxy — select the live audit task">New live task</button></div>
        <div class="dash-left-tools"><input type="text" id="dash-task-filter" placeholder="Filter tasks…" value="${esc(d.filter)}" aria-label="Filter tasks"><button type="button" class="btn sm" id="dash-clear-tasks" title="Delete all Dashboard tasks from this project">Clear</button></div>
        <div class="dash-task-summary muted small" id="dash-task-summary"></div>
        <div class="dash-task-list" id="dash-tasks-wrap"></div>
      </aside>
      <section class="dash-right" aria-label="Task detail">
        <div class="dash-right-head">
          <div><h1 id="dash-right-title">Dashboard</h1><p class="muted" id="dash-right-sub">Project overview, tool activity and tasks — all state is saved in the current project.</p></div>
          <div class="dash-right-actions"><button type="button" class="btn sm" id="dash-new-intruder">New Intruder attack</button><button type="button" class="btn sm" id="dash-new-repeater">New Repeater tab</button><button type="button" class="btn sm" id="dash-open-project">Projects…</button></div>
        </div>
        <div class="dash-task-tabs" id="dash-task-tabs" role="tablist" aria-label="Dashboard views">
          <button type="button" class="dash-ttab" data-dtab="summary" role="tab">Summary</button>
          <button type="button" class="dash-ttab" data-dtab="issues" role="tab">Issues</button>
          <button type="button" class="dash-ttab" data-dtab="eventlog" role="tab">Event log</button>
        </div>
        <div id="dash-right-body"></div>
      </section>
    </div>`;
  $("#dash-new-scan").addEventListener("click", openScanWizard);
  const newLive = $("#dash-new-live");
  if (newLive) newLive.addEventListener("click", async () => {
    const pick = () => (state.dashboard.tasks || []).find((t) => t.kind === "live" && !/crawl/i.test(t.title)) || (state.dashboard.tasks || []).find((t) => t.kind === "live");
    try { await App.RestoreLiveTasks(); await refreshDashboard(); } catch (_) {}
    const live = pick();
    if (live) {
      state.dashboard.selectedTaskId = live.id; state.dashboard.rightTab = "summary";
      renderDashboardTasks(); renderDashboardRight();
      toast("Live tasks capture while you browse through the proxy — open Proxy to see traffic", "ok");
    } else toast("Live tasks appear once the proxy has captured traffic", "error");
  });
  $("#dash-new-intruder").addEventListener("click", () => switchTab("intruder"));
  $("#dash-new-repeater").addEventListener("click", async () => {
    await ensureRepeaterLoaded();
    const t = newRepeaterTab();
    state.repeater.tabs.push(t); state.repeater.activeId = t.id;
    switchTab("repeater");
    renderRepeaterView();
  });
  $("#dash-open-project").addEventListener("click", async () => { state.projectMenuOpen = true; try { state.projects = await App.GetProjects(); } catch (_) {} renderProjectMenu(); });
  $("#dash-task-filter").addEventListener("input", (e) => { state.dashboard.filter = e.target.value; renderDashboardTasks(); });
  $("#dash-clear-tasks").addEventListener("click", async () => {
    if (!state.dashboard.tasks.length) return;
    if (!(await appConfirm({ title: "Clear tasks", message: "Delete all Dashboard tasks from this project?", okLabel: "Clear" }))) return;
    try { await App.ClearTasks(); state.dashboard.selectedTaskId = 0; await refreshDashboard(); toast("Tasks cleared"); } catch (e) { toast(errorMsg(e), "error"); }
  });
  refreshDashboard();
}

async function refreshDashboard() {
  let tasks = [], health = null;
  try {
    [tasks, health] = await Promise.all([App.GetTasks(100), App.GetHealth()]);
  } catch (e) { if (state.tab === "dashboard") toast(errorMsg(e), "error"); return; }
  const prevIds = (state.dashboard.tasks || []).map((t) => `${t.id}:${t.updatedAt}`).join(",");
  const nextIds = (tasks || []).map((t) => `${t.id}:${t.updatedAt}`).join(",");
  if (prevIds !== nextIds) { state.dashboard.issuesLoaded = false; state.dashboard.issuesLoading = false; }
  state.dashboard.tasks = tasks || [];
  state.dashboard.health = health || state.health;
  state.dashboard.loaded = true;
  const d = state.dashboard;
  if (!d.tasks.some((t) => t.id === d.selectedTaskId)) d.selectedTaskId = d.tasks.length ? d.tasks[0].id : 0;
  if (state.tab !== "dashboard") return;
  renderDashboardTasks();
  renderDashboardRight();
}

function renderDashboardRight() {
  const d = state.dashboard;
  const task = (d.tasks || []).find((t) => t.id === d.selectedTaskId);
  const title = $("#dash-right-title");
  if (title) title.textContent = task ? task.title : "Dashboard";
  const sub = $("#dash-right-sub");
  if (sub) sub.textContent = task ? `${task.kind} task · ${task.status} · ${task.detail || "no details"} · updated ${fmtTime(task.updatedAt)}` : "Project overview, tool activity and tasks — all state is saved in the current project.";
  const tabs = $("#dash-task-tabs");
  if (tabs) {
    tabs.hidden = false;
    tabs.querySelectorAll(".dash-ttab").forEach((b) => {
      const on = b.dataset.dtab === d.rightTab;
      b.classList.toggle("active", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
      b.onclick = () => { d.rightTab = b.dataset.dtab; renderDashboardRight(); };
    });
  }
  const body = $("#dash-right-body");
  if (!body) return;
  if (d.rightTab === "issues") { renderDashboardIssues(); return; }
  if (d.rightTab === "eventlog") { renderDashboardEventLog(); return; }
  renderDashboardSummary();
}

function dashStatusClass(status) { return status === "finished" ? "ok" : status === "error" ? "err" : status === "running" ? "warn" : ""; }

function dashOpenTask(task) {
  if (!task) return;
  if (task.kind === "scan") { state.target.sub = "issues"; state.scanner.sub = "issues"; switchTab("target"); }
  else if (task.kind === "intruder") { openIntruderTaskResults(task); }
  else if (task.kind === "live") {
    if (/crawl/i.test(task.title || "")) { state.target.sub = "sitemap"; state.target.view = "url"; switchTab("target"); }
    else { state.target.sub = "issues"; state.scanner.sub = "issues"; switchTab("target"); }
  }
}

function dashOpenIssue(id) {
  state.target.sub = "issues";
  state.scanner.sub = "issues"; state.scanner.filterSeverity = ""; state.scanner.filterCheck = ""; state.scanner.filterQuery = "";
  state.scanner.selectedIssueId = Number(id); state.scanner.selectedIssue = null;
  switchTab("target");
}

function renderDashboardTasks() {
  const wrap = $("#dash-tasks-wrap");
  if (!wrap) return;
  const d = state.dashboard;
  const all = d.tasks || [];
  const filter = String(d.filter || "").toLowerCase().trim();
  let tasks = all;
  if (filter) tasks = all.filter((t) => `${t.kind} ${t.title} ${t.status} ${t.detail}`.toLowerCase().includes(filter));
  const sum = $("#dash-task-summary"); if (sum) sum.textContent = `${tasks.length} of ${all.length} task(s)`;
  if (!tasks.length) {
    wrap.innerHTML = `<div class="empty"><strong>${all.length ? "No tasks match the filter" : "No tasks yet"}</strong>${all.length ? "Try a different filter." : "Use + New scan (or open an Intruder attack); each run appears here as a task card."}</div>`;
    return;
  }
  wrap.innerHTML = tasks.map((t) => {
    const sel = t.id === d.selectedTaskId;
    const sc = dashStatusClass(t.status);
    const openLabel = t.kind === "scan" ? "Open issues →" : t.kind === "intruder" ? "Open results →" : "Open →";
    const stLabel = t.kind === "live" ? "Capturing" : t.status;
    const pct = t.status === "finished" ? 100 : t.kind === "live" ? Math.min(100, 12 + Math.min(78, ((state.dashboard.health || state.health || {}).flows || 0) * 6)) : 40;
    const idx = all.indexOf(t) + 1;
    return `<div class="dash-task-card ${sel ? "selected" : ""} ${t.kind === "live" ? "live" : ""}" data-id="${t.id}" tabindex="0" role="button" aria-pressed="${sel}">
      <div class="dtc-top"><span class="dtc-num">${idx}.</span><span class="dtc-title">${esc(t.title)}</span><span class="dtc-status ${sc}">${esc(stLabel)}</span><span class="spacer"></span><span class="dtc-id">#${t.id}</span></div>
      <div class="dtc-detail">${esc(t.detail || "")}</div>
      <div class="dtc-progress"><span style="width:${pct}%"></span></div>
      <div class="dtc-meta"><span class="badge kind-${esc(t.kind)}">${esc(t.kind)}</span><span>Updated ${esc(fmtTime(t.updatedAt))}</span><span class="spacer"></span><button type="button" class="btn sm" data-act="open" data-id="${t.id}">${openLabel}</button><button type="button" class="btn sm dtc-kebab" data-act="menu" data-id="${t.id}" title="Task actions" aria-haspopup="menu" aria-label="Task actions">⋮</button></div>
    </div>`;
  }).join("");
  const selectCard = (id) => { d.selectedTaskId = Number(id); renderDashboardTasks(); renderDashboardRight(); };
  wrap.querySelectorAll(".dash-task-card").forEach((card) => {
    card.addEventListener("click", (e) => { if (e.target.closest("button")) return; selectCard(card.dataset.id); });
    card.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); selectCard(card.dataset.id); } });
  });
  wrap.querySelectorAll('button[data-act="open"]').forEach((b) => b.addEventListener("click", (e) => {
    e.stopPropagation();
    d.selectedTaskId = Number(b.dataset.id);
    dashOpenTask(all.find((x) => x.id === d.selectedTaskId));
  }));
  wrap.querySelectorAll('button[data-act="menu"]').forEach((b) => b.addEventListener("click", (e) => {
    e.stopPropagation();
    const rect = b.getBoundingClientRect();
    showDashboardTaskMenu(rect.left, rect.bottom + 2, Number(b.dataset.id));
  }));
  wrap.querySelectorAll(".dash-task-card").forEach((card) => {
    card.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      showDashboardTaskMenu(e.clientX, e.clientY, Number(card.dataset.id));
    });
  });
}

// R79 P6 — Dashboard task menu (image_20fb02): Burp's task card "⋮" offers Delete / Rename task.
function showDashboardTaskMenu(x, y, id) {
  const menu = $("#ctx-menu");
  if (!menu) return;
  const task = (state.dashboard.tasks || []).find((t) => t.id === Number(id));
  if (!task) return;
  menu.innerHTML = `<button type="button" data-act="dash-delete">Delete</button>
    <button type="button" data-act="dash-rename">Rename task</button>`;
  placeCtxMenu(menu, x, y);
  menu.querySelectorAll("button[data-act]").forEach((b) => b.addEventListener("click", async (e) => {
    e.stopPropagation();
    menu.hidden = true;
    try {
      if (b.dataset.act === "dash-delete") await deleteDashboardTask(task.id);
      else if (b.dataset.act === "dash-rename") await renameDashboardTask(task);
    } catch (err) { toast(errorMsg(err), "error"); }
  }));
}

async function renameDashboardTask(task) {
  if (!task) return;
  const v = await appPrompt({ title: "Rename task", message: `Enter a new name for task ${task.id || ""}`.trim(), label: "Task name", value: task.title || "", okLabel: "Confirm" });
  if (v === null) return;
  const title = String(v).trim();
  if (!title) { toast("Task name cannot be empty", "error"); return; }
  try {
    await App.RenameTask(task.id, title);
    toast(`Renamed task to “${title}”`, "ok");
    await refreshDashboard();
    renderDashboardTasks(); renderDashboardRight();
  } catch (e) { toast(errorMsg(e), "error"); }
}

// Delete one Dashboard task (live tasks are hidden server-side so SyncLiveTasks keeps them deleted).
async function deleteDashboardTask(id) {
  const d = state.dashboard;
  const t = (d.tasks || []).find((x) => x.id === id);
  if (!t) return;
  const extra = t.kind === "live" ? " Live tasks stay hidden until you use New live task." : "";
  if (!(await appConfirm({ title: "Delete task", message: `Delete task “${t.title}”?${extra}`, okLabel: "Delete" }))) return;
  try {
    await App.DeleteTask(id);
    if (d.selectedTaskId === id) d.selectedTaskId = 0;
    await refreshDashboard();
    if (!d.selectedTaskId && d.tasks.length) d.selectedTaskId = d.tasks[0].id;
    renderDashboardTasks(); renderDashboardRight();
    toast("Task deleted", "ok");
  } catch (e) { toast(errorMsg(e), "error"); }
}

let dashSummaryIssuesSeq = 0;
function renderDashboardSummary() {
  const body = $("#dash-right-body");
  if (!body) return;
  body.innerHTML = `<div class="dash-summary-grid">
    <div class="dash-summary-main">
      <div class="dash-sec-head"><span class="dash-sec-title"><span class="dash-sec-ico">⚠</span> Most serious vulnerabilities found (live)</span><span class="spacer"></span><button type="button" class="btn sm" id="dash-view-all-issues">View all</button></div>
      <div class="dash-panel dash-top-issues-panel"><div id="dash-top-issues"></div></div>
    </div>
    <div class="dash-summary-side">
      <div class="dash-side-card"><div class="dsh-title">Task configuration</div><div id="dash-task-config"></div></div>
      <div class="dash-side-card"><div class="dsh-title">Task progress</div><div id="dash-task-progress"></div></div>
      <div class="dash-side-card"><div class="dsh-title">Task log</div><div id="dash-task-log" class="dash-task-log"></div></div>
    </div>
  </div>`;
  renderDashboardTaskPanels();
  const all = $("#dash-view-all-issues");
  if (all) all.addEventListener("click", () => { state.dashboard.rightTab = "issues"; renderDashboardRight(); });
  loadDashboardTopIssues();
}

async function loadDashboardTopIssues() {
  const d = state.dashboard; const el = $("#dash-top-issues");
  if (!el) return;
  const seq = ++dashSummaryIssuesSeq;
  el.innerHTML = `<div class="dash-tab-loading"><span class="sw-spinner"></span>Loading findings…</div>`;
  try {
    const res = await App.GetIssues("", "", "");
    if (seq !== dashSummaryIssuesSeq) return;
    d.issues = (res && res.issues) || [];
    d.issuesTotal = (res && res.total) || d.issues.length;
    d.issuesLoaded = true; d.issuesError = "";
  } catch (e) {
    if (seq === dashSummaryIssuesSeq) el.innerHTML = `<div class="callout error">${esc(errorMsg(e))}</div>`;
    return;
  }
  if (seq !== dashSummaryIssuesSeq || state.tab !== "dashboard") return;
  renderDashboardTopIssuesTable();
}

function renderDashboardTopIssuesTable() {
  const d = state.dashboard; const el = $("#dash-top-issues");
  if (!el) return;
  const rank = { high: 0, medium: 1, low: 2, info: 3 };
  const issues = (d.issues || []).slice().sort((a, b) => (rank[String(a.severity || "info").toLowerCase()] ?? 9) - (rank[String(b.severity || "info").toLowerCase()] ?? 9) || (b.createdAt || 0) - (a.createdAt || 0));
  if (!issues.length) {
    el.innerHTML = `<div class="dash-empty-findings"><strong>No findings yet</strong><span class="muted small">Passive checks run on captured flows; run a scan from New scan to see serious issues here.</span></div>`;
    return;
  }
  const top = issues.slice(0, 8);
  el.innerHTML = `<table class="data-table dash-top-table"><thead><tr><th>Issue type</th><th>Host</th><th>Time</th></tr></thead><tbody>${top.map((i) => `<tr data-id="${i.id}" tabindex="0"><td class="dtt-title"><span class="dtt-sev sev-${esc(String(i.severity || "info").toLowerCase())}"></span>${esc(i.title || i.checkId || "Issue")}</td><td>${esc(i.host || "")}</td><td class="num">${esc(fmtTime(i.createdAt))}</td></tr>`).join("")}</tbody></table>`;
  el.querySelectorAll("tr[data-id]").forEach((tr) => {
    tr.addEventListener("click", () => dashOpenIssue(tr.dataset.id));
    tr.addEventListener("keydown", (e) => { if (e.key === "Enter") dashOpenIssue(tr.dataset.id); });
  });
}

function renderDashboardTaskPanels() {
  const d = state.dashboard;
  const cfg = $("#dash-task-config"), prog = $("#dash-task-progress"), log = $("#dash-task-log");
  if (!cfg || !prog || !log) return;
  const h = d.health || state.health || {};
  const task = (d.tasks || []).find((t) => t.id === d.selectedTaskId);
  if (!task) {
    cfg.innerHTML = `<div class="muted small">No task selected — pick a task on the left or start a scan.</div>`;
    prog.innerHTML = ""; log.innerHTML = `<div class="muted small">No events yet.</div>`;
    return;
  }
  const kindLabel = task.kind === "live" ? (/crawl/i.test(task.title || "") ? "Live passive crawl" : "Live audit") : task.kind === "scan" ? "Scan" : task.kind === "intruder" ? "Intruder attack" : task.kind;
  cfg.innerHTML = `<div class="dsk-row"><span class="dsk-k">Task type:</span><span class="dsk-v">${esc(kindLabel)}</span></div>
    <div class="dsk-row"><span class="dsk-k">Status:</span><span class="dsk-v">${esc(task.status === "running" ? "Capturing" : task.status)}</span></div>
    <div class="dsk-row"><span class="dsk-k">Details:</span><span class="dsk-v">${esc(task.detail || "—")}</span></div>
    <div class="dsk-row"><span class="dsk-k">Created:</span><span class="dsk-v">${esc(fmtTime(task.createdAt))}</span></div>
    <div class="dsk-row"><span class="dsk-k">Updated:</span><span class="dsk-v">${esc(fmtTime(task.updatedAt))}</span></div>`;
  const pct = task.status === "finished" ? 100 : task.kind === "live" ? Math.min(100, 12 + Math.min(78, (h.flows || 0) * 6)) : 40;
  prog.innerHTML = `<div class="dsk-row"><span class="dsk-k">Requests:</span><span class="dsk-v">${esc(String(h.flows ?? 0))}</span></div>
    <div class="dsk-row"><span class="dsk-k">Issues:</span><span class="dsk-v">${esc(String(h.issues ?? 0))}</span></div>
    <div class="dsk-progress"><span style="width:${pct}%"></span></div>`;
  const logs = (state.logs || []).slice().reverse().slice(0, 6);
  log.innerHTML = logs.length ? logs.map((l) => `<div class="dsl-line">&gt; ${esc(String(l).slice(0, 160))}</div>`).join("") : `<div class="muted small">No events yet.</div>`;
}

function renderDashboardDetail() {
  const el = $("#dash-detail");
  if (!el) return;
  const d = state.dashboard;
  const task = (d.tasks || []).find((t) => t.id === d.selectedTaskId);
  if (!task) {
    el.innerHTML = `<div class="dash-detail-empty"><strong>No task selected</strong><span>Start a scan with <b>+ New scan</b> or open an Intruder attack; tasks and their results are listed on the left.</span></div>`;
    return;
  }
  const sc = dashStatusClass(task.status);
  el.innerHTML = `<div class="dash-detail-head"><span class="badge kind-${esc(task.kind)}">${esc(task.kind)}</span><b id="dash-detail-title">${esc(task.title)}</b><span class="badge ${sc}">${esc(task.status)}</span><span class="spacer"></span><button type="button" class="btn sm" id="dash-detail-open">${task.kind === "scan" ? "Open in Scanner →" : task.kind === "intruder" ? "Open results →" : "Open →"}</button></div>
    <div class="dash-detail-grid">
      <div><span class="ddk">Details</span><span class="ddv">${esc(task.detail || "—")}</span></div>
      <div><span class="ddk">Updated</span><span class="ddv">${esc(fmtTime(task.updatedAt))}</span></div>
      <div><span class="ddk">Created</span><span class="ddv">${esc(fmtTime(task.createdAt))}</span></div>
      <div><span class="ddk">Task ID</span><span class="ddv">#${task.id}</span></div>
    </div>`;
  const btn = $("#dash-detail-open"); if (btn) btn.addEventListener("click", () => dashOpenTask(task));
}

function renderDashboardIssues() {
  const d = state.dashboard;
  const body = $("#dash-right-body");
  if (!body) return;
  if (!d.issuesLoaded) {
    if (!d.issuesLoading) {
      d.issuesLoading = true; d.issuesError = "";
      body.innerHTML = `<div class="dash-tab-loading"><span class="sw-spinner"></span>Loading issues…</div>`;
      App.GetIssues("", "", "").then((res) => {
        d.issues = (res && res.issues) || []; d.issuesTotal = (res && res.total) || d.issues.length;
        d.issuesLoaded = true; d.issuesLoading = false;
        if (state.tab === "dashboard" && state.dashboard.rightTab === "issues") renderDashboardIssues();
      }).catch((e) => {
        d.issuesLoading = false; d.issuesError = errorMsg(e); d.issuesLoaded = true;
        if (state.tab === "dashboard" && state.dashboard.rightTab === "issues") renderDashboardIssues();
      });
    }
    return;
  }
  if (d.issuesError) { body.innerHTML = `<div class="callout error" style="margin:0 0 8px">${esc(d.issuesError)}</div>`; return; }
  const issues = d.issues || [];
  const counts = { high: 0, medium: 0, low: 0, info: 0 };
  for (const i of issues) { const k = String(i.severity || "info").toLowerCase(); if (k in counts) counts[k]++; }
  const sevBadge = (s) => { const k = String(s || "info").toLowerCase(); return `<span class="badge sev-badge sev-badge-${esc(k)}">${esc(s || "info")}</span>`; };
  body.innerHTML = `<div class="dash-issues-toolbar"><span class="muted small">Showing <b>${issues.length}</b> of ${d.issuesTotal || issues.length} issue(s)</span><span class="dash-sev-sum"><span class="badge sev-badge sev-badge-high">High ${counts.high}</span><span class="badge sev-badge sev-badge-medium">Medium ${counts.medium}</span><span class="badge sev-badge sev-badge-low">Low ${counts.low}</span><span class="badge sev-badge sev-badge-info">Info ${counts.info}</span></span><span class="spacer"></span><button type="button" class="btn sm" id="dash-refresh-issues">Refresh</button><button type="button" class="btn sm primary" id="dash-open-scanner">Open in Scanner →</button></div>
    ${issues.length ? `<div class="table-wrap dash-issues-wrap"><table class="data-table" id="dash-issue-table"><thead><tr><th>Severity</th><th>Check</th><th>URL / path</th><th>Parameter</th><th>Status</th><th>Evidence</th></tr></thead><tbody>${issues.map((i) => `<tr data-id="${i.id}" tabindex="0"><td>${sevBadge(i.severity)}</td><td title="${esc(i.checkId || "")}">${esc(i.title || i.checkId || "")}</td><td class="mono url" title="${esc(i.url || "")}">${esc(i.url || i.path || "")}</td><td class="mono">${esc(i.parameter || "")}</td><td>${esc(i.status || "New")}</td><td class="mono" title="${esc(i.evidence || "")}">${esc(i.evidence || "")}</td></tr>`).join("")}</tbody></table></div>` : `<div class="empty"><strong>No issues yet</strong>Run a scan with <b>+ New scan</b> or the Scanner; findings appear here and in Scanner → Issues.</div>`}`;
  const rb = $("#dash-refresh-issues"); if (rb) rb.addEventListener("click", () => { d.issuesLoaded = false; renderDashboardIssues(); });
  const ob = $("#dash-open-scanner"); if (ob) ob.addEventListener("click", () => { state.target.sub = "issues"; state.scanner.sub = "issues"; state.scanner.filterSeverity = ""; state.scanner.filterCheck = ""; state.scanner.filterQuery = ""; switchTab("target"); });
  body.querySelectorAll("#dash-issue-table tbody tr").forEach((tr) => {
    tr.addEventListener("click", () => dashOpenIssue(tr.dataset.id));
    tr.addEventListener("keydown", (e) => { if (e.key === "Enter") dashOpenIssue(tr.dataset.id); });
  });
}

function renderDashboardEventLog() {
  const body = $("#dash-right-body");
  if (!body) return;
  const logs = (state.logs || []).slice().reverse();
  body.innerHTML = `<div class="dash-issues-toolbar"><span class="muted small">${logs.length} event(s) — newest first</span><span class="spacer"></span><button type="button" class="btn sm" id="dash-refresh-log">Refresh</button><button type="button" class="btn sm" id="dash-open-events">Open event drawer</button></div>
    <div class="dash-eventlog" id="dash-eventlog">${logs.length ? logs.map((l, i) => `<div class="dash-evline"><span class="dash-evnum">${logs.length - i}</span><span class="mono">${esc(l)}</span></div>`).join("") : `<div class="empty"><strong>No events yet</strong>Project, proxy and scan activity will be listed here.</div>`}</div>`;
  const rb = $("#dash-refresh-log"); if (rb) rb.addEventListener("click", async () => { await refreshLogs(); renderDashboardRight(); });
  const ob = $("#dash-open-events"); if (ob) ob.addEventListener("click", () => { state.showLogs = true; renderEventDrawer(); });
}

// ===========================================================================
// DECODER
// ===========================================================================
async function ensureDecoderOps() {
  const d = state.decoder;
  if (d.ops) return;
  try { d.ops = await App.GetDecoderOperations(); } catch (_) { d.ops = []; }
}

// ===========================================================================
// R59 — Decoder multi-step recipes (Burp 2026.12 Decoder recipe panel): an ordered list of
// operations (add / change / enable-disable / move up-down / remove), Run, Reverse recipe,
// Library presets, Auto-run; persisted in localStorage. Each step calls App.Decode in sequence.
// ===========================================================================
const DECODER_RECIPE_LIBRARY = [
  { name: "Base64 decode → Gzip decode", ops: ["base64_decode", "gzip_decode"] },
  { name: "URL decode → Base64 decode", ops: ["url_decode", "base64_decode"] },
  { name: "Hex decode → Zlib decode", ops: ["hex_decode", "zlib_decode"] },
  { name: "Base64 decode → Hex decode", ops: ["base64_decode", "hex_decode"] },
  { name: "JWT decode → JSON pretty print", ops: ["jwt_decode", "json_pretty"] },
  { name: "URL decode → JSON pretty print", ops: ["url_decode", "json_pretty"] },
  { name: "Base64 decode → Inflate (raw deflate)", ops: ["base64_decode", "deflate_decode"] },
];
function loadDecoderRecipe() {
  const d = state.decoder;
  if (d.recipeLoaded) return;
  d.recipeLoaded = true;
  try {
    const o = JSON.parse(localStorage.getItem("dkproxy.decoder.recipe.v1") || "null");
    if (o && Array.isArray(o.steps)) {
      d.recipe = o.steps.filter((x) => x && x.op).map((x) => ({ op: String(x.op), disabled: !!x.disabled }));
      if (typeof o.auto === "boolean") d.recipeAuto = o.auto;
    }
  } catch (_) {}
  if (!Array.isArray(d.recipe)) d.recipe = [];
}
function saveDecoderRecipe() {
  const d = state.decoder;
  try { localStorage.setItem("dkproxy.decoder.recipe.v1", JSON.stringify({ steps: (d.recipe || []).map((x) => ({ op: x.op, disabled: !!x.disabled })), auto: d.recipeAuto !== false })); } catch (_) {}
}
function decoderOpLabel(op) {
  const o = (state.decoder.ops || []).find((x) => x.id === op);
  return o ? o.label : op;
}
function scheduleDecoderRecipeRun(delay = 220) {
  const d = state.decoder;
  if (!d.recipe || !d.recipe.some((x) => x && x.op && !x.disabled) || d.recipeAuto === false) return;
  clearTimeout(d.recipeTimer);
  d.recipeTimer = setTimeout(() => { runDecoderRecipe(); }, delay);
}
async function runDecoderRecipe(record = false) {
  const d = state.decoder;
  const inp = $("#dec-input"); if (inp) d.input = inp.value;
  const all = d.recipe || [];
  const steps = all.map((x, i) => ({ op: x.op, disabled: !!x.disabled, i })).filter((x) => x.op && !x.disabled);
  if (!steps.length) { toast("Add at least one enabled step to the recipe", "error"); return; }
  const clearAll = () => { d.output = ""; d.error = ""; d.binary = false; d.smartNote = ""; d.recipeNote = ""; d.recipeResults = new Array(all.length).fill(""); d.errorStep = -1; renderDecoderResult(); renderDecoderRecipe(); };
  if (!String(d.input || "")) { clearAll(); return; }
  let r = null;
  try { r = await App.DecodeRecipe(steps.map((st) => st.op), d.input); } catch (e) { r = { error: errorMsg(e), steps: [] }; }
  const results = new Array(all.length).fill("");
  const byStep = (r && r.steps) || [];
  let errIdx = -1;
  for (let k = 0; k < steps.length; k++) {
    const sr = byStep[k]; if (!sr) break;
    results[steps[k].i] = sr.binary ? (String(sr.output || "") + "  (binary, shown as Base64)") : String(sr.output || "");
    if (sr.error) { errIdx = steps[k].i; break; }
  }
  if (r && r.error) {
    d.output = ""; d.binary = false; d.smartNote = ""; d.recipeNote = ""; d.recipeResults = results;
    d.errorStep = errIdx >= 0 ? errIdx : steps[0].i;
    d.error = "Recipe: " + r.error;
    renderDecoderResult(); renderDecoderRecipe(); return;
  }
  d.output = (r && r.output) || ""; d.binary = !!(r && r.binary); d.error = ""; d.errorStep = -1;
  d.recipeResults = results; d.smartNote = "";
  d.recipeNote = "Recipe: " + steps.map((st) => decoderOpLabel(st.op)).join(" → ") + " (" + steps.length + " step" + (steps.length === 1 ? "" : "s") + ")";
  renderDecoderResult(); renderDecoderRecipe();
  if (record) recordDecoderHistory(steps.map((st) => st.op).join(" > "), d.input, d.output, d.error);
}
function renderDecoderRecipe() {
  const d = state.decoder;
  const el = $("#dec-recipe");
  if (!el) return;
  const ops = d.ops || [];
  const groups = {};
  for (const o of ops) (groups[o.group] = groups[o.group] || []).push(o);
  const opts = (sel) => Object.entries(groups).map(([g, os]) => `<optgroup label="${esc(g)}">${os.map((o) => `<option value="${esc(o.id)}" ${o.id === sel ? "selected" : ""}>${esc(o.label)}</option>`).join("")}</optgroup>`).join("");
  const steps = d.recipe || [];
  const enabled = steps.filter((x) => !x.disabled).length;
  const stepsHtml = steps.length ? steps.map((st, i) => {
    const out = (d.recipeResults || [])[i];
    return `<div class="dec-step ${st.disabled ? "disabled" : ""} ${d.errorStep === i ? "err" : ""}" data-i="${i}">
      <span class="dec-step-n" title="Step ${i + 1}">${i + 1}</span>
      <select class="dec-step-op" data-i="${i}" title="Operation for this step">${opts(st.op)}</select>
      <label class="inline dec-step-en" title="Enable / disable this step (disabled steps are skipped)"><input type="checkbox" class="dec-step-enabled" data-i="${i}" ${st.disabled ? "" : "checked"}> Enabled</label>
      <button type="button" class="btn sm dec-step-up" data-i="${i}" title="Move step up" ${i === 0 ? "disabled" : ""}>↑</button>
      <button type="button" class="btn sm dec-step-down" data-i="${i}" title="Move step down" ${i === steps.length - 1 ? "disabled" : ""}>↓</button>
      <button type="button" class="btn sm dec-step-remove" data-i="${i}" title="Remove this step">Remove</button>
      ${out ? `<div class="dec-step-out" title="Output after step ${i + 1}">${esc(String(out).slice(0, 300))}${String(out).length > 300 ? "…" : ""}</div>` : ""}
    </div>`;
  }).join("") : `<div class="muted small dec-step-empty">No steps yet — add operations below (or load a preset from the library) to build a recipe. The recipe runs each enabled step in order, top to bottom, and writes the final value to Output.</div>`;
  el.innerHTML = `<div class="dec-recipe-head"><span class="dec-recipe-title">Recipe</span><span class="muted small" id="dec-recipe-count">${steps.length ? steps.length + " step(s) · " + enabled + " enabled" : "multi-step encode / decode chain"}</span><span class="spacer"></span>
      <label class="inline" title="Re-run the recipe as you edit the input"><input type="checkbox" id="dec-recipe-auto" ${d.recipeAuto !== false ? "checked" : ""}> Auto-run</label>
      <button type="button" class="btn sm primary" id="dec-run-recipe" title="Run the recipe on the input (top to bottom)" ${steps.length ? "" : "disabled"}>Run recipe</button>
      <button type="button" class="btn sm" id="dec-reverse-recipe" title="Reverse the order of the recipe steps" ${steps.length > 1 ? "" : "disabled"}>Reverse recipe</button>
      <button type="button" class="btn sm" id="dec-clear-recipe" title="Remove all recipe steps" ${steps.length ? "" : "disabled"}>Clear recipe</button></div>
    <div class="dec-steps" id="dec-steps">${stepsHtml}</div>
    <div class="dec-recipe-add"><select id="dec-add-op" title="Operation to append to the recipe">${opts(ops[0] ? ops[0].id : "base64_decode")}</select><button type="button" class="btn sm" id="dec-add-step">+ Add step</button>
      <span class="spacer"></span><label class="inline">Library <select id="dec-recipe-library" title="Load a ready-made recipe"><option value="">Load recipe from library…</option>${DECODER_RECIPE_LIBRARY.map((r, i) => `<option value="${i}">${esc(r.name)}</option>`).join("")}</select></label></div>`;
  const rerun = () => { renderDecoderRecipe(); scheduleDecoderRecipeRun(0); };
  el.querySelectorAll(".dec-step-op").forEach((sel) => sel.addEventListener("change", () => { d.recipe[Number(sel.dataset.i)].op = sel.value; d.recipeResults = []; d.recipeNote = ""; saveDecoderRecipe(); rerun(); }));
  el.querySelectorAll(".dec-step-enabled").forEach((c) => c.addEventListener("change", () => { d.recipe[Number(c.dataset.i)].disabled = !c.checked; d.recipeResults = []; saveDecoderRecipe(); rerun(); }));
  el.querySelectorAll(".dec-step-up").forEach((b) => b.addEventListener("click", () => { const i = Number(b.dataset.i); if (i <= 0) return; const t = d.recipe[i - 1]; d.recipe[i - 1] = d.recipe[i]; d.recipe[i] = t; d.recipeResults = []; saveDecoderRecipe(); rerun(); }));
  el.querySelectorAll(".dec-step-down").forEach((b) => b.addEventListener("click", () => { const i = Number(b.dataset.i); if (i >= d.recipe.length - 1) return; const t = d.recipe[i + 1]; d.recipe[i + 1] = d.recipe[i]; d.recipe[i] = t; d.recipeResults = []; saveDecoderRecipe(); rerun(); }));
  el.querySelectorAll(".dec-step-remove").forEach((b) => b.addEventListener("click", () => { d.recipe.splice(Number(b.dataset.i), 1); d.recipeResults = []; d.recipeNote = ""; saveDecoderRecipe(); rerun(); }));
  const add = $("#dec-add-step");
  if (add) add.addEventListener("click", () => { const sel = $("#dec-add-op"); if (!sel || !sel.value) return; d.recipe.push({ op: sel.value, disabled: false }); d.recipeResults = []; d.recipeNote = ""; saveDecoderRecipe(); rerun(); });
  const run = $("#dec-run-recipe"); if (run) run.addEventListener("click", () => runDecoderRecipe(true));
  const rev = $("#dec-reverse-recipe");
  if (rev) rev.addEventListener("click", () => { d.recipe.reverse(); d.recipeResults = []; saveDecoderRecipe(); rerun(); });
  const clr = $("#dec-clear-recipe");
  if (clr) clr.addEventListener("click", () => { d.recipe = []; d.recipeResults = []; d.recipeNote = ""; d.recipeAuto = true; saveDecoderRecipe(); renderDecoderRecipe(); });
  const auto = $("#dec-recipe-auto"); if (auto) auto.addEventListener("change", () => { d.recipeAuto = auto.checked; saveDecoderRecipe(); });
  const lib = $("#dec-recipe-library");
  if (lib) lib.addEventListener("change", () => { const i = Number(lib.value); if (lib.value === "" || !DECODER_RECIPE_LIBRARY[i]) return; d.recipe = DECODER_RECIPE_LIBRARY[i].ops.map((op) => ({ op, disabled: false })); d.recipeResults = []; d.recipeNote = ""; saveDecoderRecipe(); rerun(); });
}

function renderDecoderView() {
  const view = $("#view");
  if (!view) return;
  const d = state.decoder;
  loadDecoderRecipe();
  view.innerHTML = `
    <div class="settings-wrap dec-wrap">
      <div class="dec-layout">
        <div class="dec-main">
          <div class="field-row dec-controls">
            <label>Operation <select id="dec-op" style="min-width:220px"></select></label>
            <button type="button" class="btn" id="dec-smart" title="Detect the encoding (JWT, JSON, URL, HTML, hex, Base64) and decode one layer">Smart decode</button>
            <button type="button" class="btn primary" id="dec-apply">Apply</button>
            <button type="button" class="btn" id="dec-swap" title="Copy output into the input">Output → Input</button>
            <button type="button" class="btn" id="dec-clear">Clear</button>
            <span class="spacer"></span>
            <button type="button" class="btn sm" id="dec-copy" title="Copy the output to the clipboard">Copy output</button>
          </div>
          <div class="dec-recipe" id="dec-recipe"></div>
          <div class="pane-label">Input</div>
          <textarea id="dec-input" rows="9" spellcheck="false" placeholder="Paste text, Base64, URL-encoded text, hex, a JWT…">${esc(d.input || "")}</textarea>
          <div id="dec-hints" class="dec-hints"></div>
          <div class="pane-label">Output <span id="dec-note" class="muted small" style="font-weight:400"></span></div>
          <textarea id="dec-output" rows="9" readonly spellcheck="false" placeholder="Result appears here">${esc(d.output || "")}</textarea>
          <div id="dec-error"></div>
          <details class="dec-history" id="dec-history-wrap">
            <summary>History <span id="dec-hist-count" class="muted small"></span></summary>
            <div id="dec-history-list" class="dec-history-list"></div>
            <button type="button" class="btn sm" id="dec-history-clear">Clear history</button>
          </details>
        </div>
        <aside class="dec-rail" id="dec-rail" aria-label="Decoder operations"></aside>
      </div>
    </div>`;
  if (!d.ops) {
    ensureDecoderOps().then(() => { if (state.tab === "decoder") { renderDecoderView(); if (state.decoder.input) runDecoder(); } });
    return;
  }
  const groups = {};
  for (const o of d.ops) { (groups[o.group] = groups[o.group] || []).push(o); }
  $("#dec-op").innerHTML = Object.entries(groups).map(([g, ops]) => `<optgroup label="${esc(g)}">${ops.map((o) => `<option value="${esc(o.id)}">${esc(o.label)}</option>`).join("")}</optgroup>`).join("");
  $("#dec-op").value = d.ops.some((o) => o.id === d.op) ? d.op : (d.ops[0] ? d.ops[0].id : "base64_decode");
  renderDecoderRail();
  renderDecoderResult();
  renderDecoderHints();
  renderDecoderRecipe();
  renderDecoderHistory();
  const histClear = $("#dec-history-clear");
  if (histClear) histClear.addEventListener("click", async () => {
    try { await App.ClearDecoderHistory(); d.history = []; d.historyLoaded = true; renderDecoderHistory(); toast("Decoder history cleared", "ok"); }
    catch (e) { toast(errorMsg(e), "error"); }
  });
  if (!d.historyLoaded) loadDecoderHistory().then(() => { if (state.tab === "decoder" && state.decoder === d) renderDecoderHistory(); });
  const input = $("#dec-input");
  input.addEventListener("input", (e) => {
    d.input = e.target.value; d.smartNote = "";
    clearTimeout(d.hintTimer);
    d.hintTimer = setTimeout(async () => {
      try { d.hints = await App.DecoderHints(d.input); } catch (_) { d.hints = []; }
      renderDecoderHints();
    }, 220);
    scheduleDecoderRecipeRun(280);
  });
  input.addEventListener("keydown", (e) => { if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); runDecoder(true); } });
  $("#dec-op").addEventListener("change", (e) => { d.op = e.target.value; d.smartNote = ""; markDecoderRailActive(); });
  $("#dec-apply").addEventListener("click", () => { if ((state.decoder.recipe || []).some((x) => x && x.op && !x.disabled) && (state.decoder.recipeAuto !== false || true)) { const inp2 = $("#dec-input"); if (inp2) state.decoder.input = inp2.value; runDecoderRecipe(true); } else runDecoder(true); });
  $("#dec-smart").addEventListener("click", runSmartDecode);
  $("#dec-swap").addEventListener("click", () => { d.input = d.output || ""; d.output = ""; d.error = ""; d.binary = false; renderDecoderView(); });
  $("#dec-clear").addEventListener("click", () => { d.input = ""; d.output = ""; d.error = ""; d.binary = false; d.hints = []; d.recipeResults = []; d.recipeNote = ""; d.smartNote = ""; renderDecoderView(); });
  $("#dec-copy").addEventListener("click", () => { const v = d.output || ""; navigator.clipboard?.writeText(v).then(() => toast("Output copied", "ok")).catch(() => toast("Could not copy", "error")); });
  if (d.input) { if ((d.recipe || []).some((x) => x && x.op && !x.disabled) && d.recipeAuto !== false) runDecoderRecipe(); else runDecoder(); }
}

function markDecoderRailActive() {
  const d = state.decoder;
  document.querySelectorAll("#dec-rail .dec-rail-op").forEach((b) => b.classList.toggle("active", b.dataset.op === d.op));
}

function renderDecoderRail() {
  const rail = $("#dec-rail");
  if (!rail) return;
  const d = state.decoder;
  if (!d.ops || !d.ops.length) return;
  const groups = {};
  for (const o of d.ops) (groups[o.group] = groups[o.group] || []).push(o);
  rail.innerHTML = `<div class="dec-rail-head">Operations</div>` + Object.entries(groups).map(([g, ops]) => `<div class="dec-rail-group"><div class="dec-rail-title">${esc(g)}</div>${ops.map((o) => `<button type="button" class="dec-rail-op ${o.id === d.op ? "active" : ""}" data-op="${esc(o.id)}" title="${esc(o.label)}">${esc(o.label)}</button>`).join("")}</div>`).join("");
  rail.querySelectorAll(".dec-rail-op").forEach((b) => b.addEventListener("click", () => {
    d.op = b.dataset.op; d.smartNote = "";
    const sel = $("#dec-op"); if (sel) sel.value = d.op;
    markDecoderRailActive();
    runDecoder();
  }));
}

function renderDecoderResult() {
  const d = state.decoder;
  const out = $("#dec-output"), note = $("#dec-note"), err = $("#dec-error");
  if (!out) return;
  out.value = d.output || "";
  if (note) note.textContent = [d.smartNote || "", d.recipeNote || "", d.binary ? "Binary output shown as Base64." : ""].filter(Boolean).join(" · ");
  if (err) err.innerHTML = d.error ? `<div class="callout error" style="margin:8px 0 0">${esc(d.error)}</div>` : "";
}

function renderDecoderHints() {
  const el = $("#dec-hints");
  if (!el) return;
  const d = state.decoder;
  const hints = (d.hints || []).filter((id) => (d.ops || []).some((o) => o.id === id));
  if (!hints.length) { el.innerHTML = ""; return; }
  el.innerHTML = `<span class="muted small">Suggested:</span>` + hints.map((id) => { const o = d.ops.find((x) => x.id === id); return `<button type="button" class="btn sm dec-hint" data-op="${esc(id)}">${esc(o ? o.label : id)}</button>`; }).join("");
  el.querySelectorAll(".dec-hint").forEach((b) => b.addEventListener("click", () => { const sel = $("#dec-op"); if (sel) sel.value = b.dataset.op; d.op = b.dataset.op; runDecoder(); }));
}

async function runDecoder(record = false) {
  const d = state.decoder;
  const sel = $("#dec-op"), inp = $("#dec-input");
  if (sel) d.op = sel.value;
  if (inp) d.input = inp.value;
  d.smartNote = "";
  try {
    const r = await App.Decode(d.op, d.input);
    d.output = r.output || "";
    d.error = r.error || "";
    d.binary = !!r.binary;
  } catch (e) { d.output = ""; d.error = errorMsg(e); d.binary = false; }
  renderDecoderResult();
  // R78 C6: only explicit actions land in the decoder history (typing decodes live).
  if (record) recordDecoderHistory(d.op, d.input, d.output, d.error);
}

// R78 C6: decoder history — the applied decodes, newest first, kept by the project store.
async function recordDecoderHistory(op, input, output, error) {
  const d = state.decoder;
  const text = String(input || "");
  if (!text) return;
  try {
    await App.RecordDecoderHistory(op || "", text, String(output || ""), String(error || ""));
    d.historyLoaded = false;
    await loadDecoderHistory();
    renderDecoderHistory();
  } catch (_) {}
}

async function loadDecoderHistory() {
  const d = state.decoder;
  try { d.history = (await App.GetDecoderHistory(40)) || []; } catch (_) { d.history = []; }
  d.historyLoaded = true;
}

function renderDecoderHistory() {
  const d = state.decoder;
  const list = $("#dec-history-list"), count = $("#dec-hist-count");
  if (!list) return;
  const rows = d.history || [];
  if (count) count.textContent = rows.length ? `(${rows.length})` : "(empty)";
  if (!rows.length) {
    list.innerHTML = `<div class="hint">Apply a decode (Apply / Run recipe / Smart decode) and it is listed here with its input and output. Click an entry to load it back.</div>`;
    return;
  }
  const clip = (s, n) => { const t = String(s || "").replace(/\s+/g, " "); return t.length > n ? t.slice(0, n) + "…" : t; };
  list.innerHTML = rows.map((h, i) => `<div class="dec-hist-row" data-i="${i}" title="${esc(String(h.input || "").slice(0, 300))}">
      <span class="dec-hist-op">${esc(decoderOpLabel(h.op))}</span>
      <span class="dec-hist-io mono">${esc(clip(h.input, 28))} → ${esc(clip(h.error || h.output, 28))}</span>
      <span class="dec-hist-time muted">${esc(histTime(h.createdAt))}</span>
    </div>`).join("");
  list.querySelectorAll(".dec-hist-row").forEach((r) => r.addEventListener("click", () => {
    const h = rows[Number(r.dataset.i)];
    if (!h) return;
    d.op = h.op || d.op;
    d.input = h.input || "";
    const sel = $("#dec-op"), inp = $("#dec-input");
    if (sel) sel.value = d.op;
    if (inp) inp.value = d.input;
    runDecoder();
    toast("Loaded from decoder history", "ok");
  }));
}

function histTime(ms) {
  try { return new Date(Number(ms) || Date.now()).toLocaleTimeString(); } catch (_) { return ""; }
}

// Smart decode: ask the Go backend to detect the encoding and decode one layer.
async function runSmartDecode() {
  const d = state.decoder;
  const inp = $("#dec-input"); if (inp) d.input = inp.value;
  d.error = ""; d.smartNote = "";
  try {
    const r = await App.SmartDecode(d.input || "");
    if (r && r.error) { d.output = ""; d.binary = false; d.error = r.error; }
    else {
      d.output = (r && r.output) || "";
      d.binary = !!(r && r.binary);
      d.error = "";
      if (r && r.operation) { d.op = r.operation; const sel = $("#dec-op"); if (sel) sel.value = r.operation; }
      d.smartNote = r && r.label ? "Smart decode: " + r.label + " — one layer decoded" : "Smart decode: one layer decoded";
    }
  } catch (e) { d.output = ""; d.error = errorMsg(e); d.binary = false; }
  renderDecoderResult();
}

// ===========================================================================
// COMPARER
// ===========================================================================
// Draft persistence (R19): the A/B text, mode and masks are restored when the Comparer opens
// and saved a moment after every edit (SQLite comparer_draft; the item shelf is separate).
let _comparerDraftTimer = null;
async function ensureComparerDraft(force = false) {
  const c = state.comparer;
  if (c.draftLoaded && !force) return;
  c.draftLoaded = true;
  try {
    const d = await App.GetComparerDraft();
    if (d && d.updatedAt > 0 && !c.draftDirty) {
      c.left = d.left || ""; c.right = d.right || ""; c.mode = d.mode || "lines";
      c.masks = Object.assign({ dates: false, uuids: false, hex: false, numbers: false }, d.masks || {});
      c.syncScroll = !!d.syncScroll;
      if (state.tab === "comparer") renderComparerView();
    }
  } catch (_) {}
}
function scheduleComparerDraftSave() {
  const c = state.comparer;
  c.draftDirty = true;
  clearTimeout(_comparerDraftTimer);
  _comparerDraftTimer = setTimeout(async () => {
    try { await App.SaveComparerDraft({ left: c.left || "", right: c.right || "", mode: c.mode || "lines", masks: c.masks || {}, syncScroll: !!c.syncScroll }); } catch (_) {}
  }, 350);
}

async function ensureComparerFlows(force = false) {
  const c = state.comparer;
  if (c.flows && !force) return;
  try { const res = await App.GetFlows(200, 0, ""); c.flows = (res && res.flows) || []; } catch (_) { c.flows = []; }
  if (state.tab === "comparer") populateComparerFlowSelects();
}

function comparerNormalizeSource(source) {
  const s = String(source || "").trim().toLowerCase();
  if (s === "request" || s === "requests") return "request";
  if (s === "response" || s === "responses") return "response";
  if (s === "file" || s === "files") return "file";
  return "other";
}

function comparerSourceLabel(source) {
  return { request: "Request", response: "Response", file: "File", other: "Other" }[comparerNormalizeSource(source)];
}

function populateComparerFlowSelects() {
  const c = state.comparer;
  const flows = c.flows || [];
  // Responses stay first (and keep the familiar "load from captured response" entries) so the
  // existing response picker behaviour is unchanged; each flow also offers its raw request.
  const respOpts = flows.filter((f) => f.hasResponse).map((f) => `<option value="${f.id}:response">#${f.id} ${esc(String(f.method || "").toUpperCase())} ${esc(String(f.path || "").slice(0, 60))} (${f.status || "—"}) ${esc(String(f.source || ""))} · Response</option>`).join("");
  const reqOpts = flows.map((f) => `<option value="${f.id}:request">#${f.id} ${esc(String(f.method || "").toUpperCase())} ${esc(String(f.path || "").slice(0, 60))} · Request</option>`).join("");
  const opts = `<option value="">choose a captured request or response…</option>` + (respOpts ? `<optgroup label="Responses (body)">${respOpts}</optgroup>` : "") + (reqOpts ? `<optgroup label="Requests (raw)">${reqOpts}</optgroup>` : "");
  for (const id of ["#cmp-left-flow", "#cmp-right-flow"]) {
    const sel = $(id);
    if (sel) { sel.innerHTML = opts; sel.value = ""; }
  }
}

function comparerMaskSummary(masks) {
  const out = [];
  if (!masks) return out;
  if (masks.dates) out.push("dates & times");
  if (masks.uuids) out.push("UUIDs");
  if (masks.hex) out.push("hex tokens");
  if (masks.numbers) out.push("numbers");
  return out;
}

// Replace values that commonly change between captures (dates, UUIDs, long hex ids, numbers)
// with placeholders on both sides before comparing. In semantic (JSON) mode numbers become 0
// so the masked text stays valid JSON.
function comparerApplyMasks(text, masks, jsonSafe) {
  let out = String(text || "");
  if (!masks) return out;
  if (masks.dates) {
    out = out.replace(/\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?\b/g, "<date>");
    out = out.replace(/\b(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT\b/g, "<date>");
    out = out.replace(/\b\d{2}:\d{2}:\d{2}(?:\.\d+)?\b/g, "<time>");
  }
  if (masks.uuids) out = out.replace(/\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/g, "<uuid>");
  if (masks.hex) out = out.replace(/\b[0-9a-fA-F]{16,}\b/g, "<hex>");
  if (masks.numbers) out = out.replace(/(^|[^\w.])(-?\d+(?:\.\d+)?)(?![\w.])/g, jsonSafe ? "$1" + "0" : "$1<num>");
  return out;
}

function comparerShelfName(prefix, text) {
  const oneLine = String(text || "").replace(/\s+/g, " ").trim();
  return prefix + ": " + (oneLine.slice(0, 44) || "(empty)") + (oneLine.length > 44 ? "…" : "");
}

// The Comparer shelf is stored with the project (SQLite comparer_items); the frontend keeps a
// copy in state.comparer.items for rendering and refreshes it when the Comparer view opens.
async function ensureComparerItems(force = false) {
  const c = state.comparer;
  if (c.itemsLoaded && !force) return;
  try {
    const list = await App.GetComparerItems();
    c.items = (list || []).map((it) => ({ id: it.id, name: it.name, text: it.text, source: comparerNormalizeSource(it.source), size: it.size, createdAt: it.createdAt }));
    c.itemsLoaded = true;
    if (c.selectedItemId && !c.items.some((x) => x.id === c.selectedItemId)) c.selectedItemId = null;
  } catch (_) { c.items = c.items || []; }
  renderComparerShelf();
}

async function comparerShelfAdd(name, text, source = "other") {
  const c = state.comparer;
  const val = String(text == null ? "" : text);
  if (!val.trim()) { toast("Nothing to add — the text is empty", "error"); return null; }
  if ((c.items || []).length >= 50) { toast("Comparer shelf is limited to 50 items", "error"); return null; }
  try {
    const it = await App.AddComparerShelfItem(String(name || "Item"), val, comparerNormalizeSource(source));
    const item = { id: it.id, name: it.name, text: it.text, source: comparerNormalizeSource(it.source), size: it.size, createdAt: it.createdAt };
    c.items = (c.items || []).filter((x) => x.id !== it.id).concat([item]);
    c.selectedItemId = item.id;
    renderComparerShelf();
    return item;
  } catch (e) { toast(errorMsg(e), "error"); return null; }
}

function renderComparerShelf() {
  const wrap = $("#cmp-items");
  if (!wrap) return;
  const c = state.comparer;
  const items = c.items || [];
  const counts = { all: items.length, request: 0, response: 0, file: 0, other: 0 };
  for (const it of items) counts[comparerNormalizeSource(it.source)]++;
  if (!["all", "request", "response", "file", "other"].includes(c.sourceFilter)) c.sourceFilter = "all";
  const filters = $("#cmp-source-filters");
  if (filters) {
    filters.innerHTML = [["all", "All"], ["request", "Requests"], ["response", "Responses"], ["file", "Files"], ["other", "Other"]].map(([key, label]) => `<button type="button" class="cmp-source-filter ${c.sourceFilter === key ? "active" : ""}" data-cmp-source="${key}" aria-pressed="${c.sourceFilter === key ? "true" : "false"}" title="Show ${label.toLowerCase()} shelf items">${label} <span class="cmp-source-count">${counts[key]}</span></button>`).join("");
  }
  if (!items.length) {
    wrap.innerHTML = '<div class="cmp-shelf-empty muted small">No shelf items yet. <b>Add A</b> / <b>Add B</b> take the text above, <b>Paste</b> takes the clipboard, <b>Load file…</b> reads a file. Then use an item as A or B to compare it.</div>';
    return;
  }
  const q = String(c.itemSearch || "").trim().toLowerCase();
  const filtered = items.filter((it) => {
    const src = comparerNormalizeSource(it.source);
    if (c.sourceFilter !== "all" && src !== c.sourceFilter) return false;
    if (!q) return true;
    return String(it.name || "").toLowerCase().includes(q) || comparerSourceLabel(src).toLowerCase().includes(q);
  });
  if (!filtered.length) {
    const bits = [];
    if (c.sourceFilter !== "all") bits.push("source " + comparerSourceLabel(c.sourceFilter));
    if (q) bits.push("text “" + c.itemSearch + "”");
    wrap.innerHTML = `<div class="cmp-shelf-empty muted small">No shelf items match ${esc(bits.join(" and "))}. Choose <b>All</b> or clear the filter.</div>`;
    return;
  }
  wrap.innerHTML = '<div class="cmp-item-list">' + filtered.map((it) => {
    const src = comparerNormalizeSource(it.source);
    return '<div class="cmp-item ' + (c.selectedItemId === it.id ? "selected" : "") + '" data-id="' + it.id + '"><span class="cmp-item-idx">#' + it.id + '</span><span class="cmp-src-badge cmp-src-' + src + '">' + comparerSourceLabel(src) + '</span><span class="cmp-item-name" title="' + esc(it.name) + '">' + esc(it.name) + '</span><span class="muted small">' + it.size + ' chars</span><span class="spacer"></span><button type="button" class="btn sm cmp-item-use-a" data-id="' + it.id + '">Use as A</button><button type="button" class="btn sm cmp-item-use-b" data-id="' + it.id + '">Use as B</button><button type="button" class="btn sm danger cmp-item-remove" data-id="' + it.id + '">Remove</button></div>';
  }).join("") + '</div>';
  wrap.querySelectorAll(".cmp-item").forEach((el) => el.addEventListener("click", (e) => { if (e.target.closest("button")) return; c.selectedItemId = Number(el.dataset.id); renderComparerShelf(); }));
  const use = (id, side) => {
    const it = items.find((x) => x.id === Number(id)); if (!it) return;
    if (side === "a") { c.left = it.text; const l = $("#cmp-left"); if (l) l.value = it.text; }
    else { c.right = it.text; const r = $("#cmp-right"); if (r) r.value = it.text; }
    c.selectedItemId = it.id;
    renderComparerShelf();
    if (c.result || c.hexResult) runComparer();
    toast("Item #" + it.id + " loaded into " + side.toUpperCase(), "ok");
  };
  wrap.querySelectorAll(".cmp-item-use-a").forEach((b) => b.addEventListener("click", () => use(b.dataset.id, "a")));
  wrap.querySelectorAll(".cmp-item-use-b").forEach((b) => b.addEventListener("click", () => use(b.dataset.id, "b")));
  wrap.querySelectorAll(".cmp-item-remove").forEach((b) => b.addEventListener("click", async () => {
    const id = Number(b.dataset.id);
    try { await App.DeleteComparerItem(id); } catch (e) { toast(errorMsg(e), "error"); return; }
    c.items = items.filter((x) => x.id !== id);
    if (c.selectedItemId === id) c.selectedItemId = null;
    renderComparerShelf(); toast("Item removed");
  }));
}

async function comparerShelfPaste() {
  const c = state.comparer;
  try {
    const text = await navigator.clipboard.readText();
    if (!text || !text.trim()) { toast("Clipboard is empty", "error"); return; }
    const it = await comparerShelfAdd(comparerShelfName("Clipboard " + ((c.items || []).length + 1), text), text);
    if (it) toast("Clipboard added as item #" + it.id, "ok");
  } catch (_) { toast("Clipboard not available — paste into A or B, then Add A / Add B", "error"); }
}

function bindComparerShelf() {
  const c = state.comparer;
  const on = (id, fn) => { const el = $(id); if (el) el.addEventListener("click", fn); };
  on("#cmp-item-add-a", async () => { const l = $("#cmp-left"); c.left = l ? l.value : c.left || ""; const it = await comparerShelfAdd(comparerShelfName("A", c.left), c.left); if (it) toast("Added to shelf as item #" + it.id, "ok"); });
  on("#cmp-item-add-b", async () => { const r = $("#cmp-right"); c.right = r ? r.value : c.right || ""; const it = await comparerShelfAdd(comparerShelfName("B", c.right), c.right); if (it) toast("Added to shelf as item #" + it.id, "ok"); });
  on("#cmp-item-paste", comparerShelfPaste);
  on("#cmp-item-load", () => { const f = $("#cmp-file-input"); if (f) { f.value = ""; f.click(); } });
  on("#cmp-item-clear", async () => {
    if (!(c.items || []).length) return;
    try { await App.ClearComparerItems(); } catch (e) { toast(errorMsg(e), "error"); return; }
    c.items = []; c.selectedItemId = null; renderComparerShelf(); toast("Shelf cleared");
  });
  const filters = $("#cmp-source-filters");
  if (filters) filters.addEventListener("click", (e) => {
    const b = e.target.closest(".cmp-source-filter");
    if (!b) return;
    c.sourceFilter = b.dataset.cmpSource || "all";
    renderComparerShelf();
  });
  const search = $("#cmp-item-search");
  if (search) {
    search.value = c.itemSearch || "";
    search.addEventListener("input", () => { c.itemSearch = search.value; renderComparerShelf(); });
  }
  const file = $("#cmp-file-input");
  if (file) file.addEventListener("change", async () => {
    const f = file.files && file.files[0]; if (!f) return;
    try { const text = await f.text(); const it = await comparerShelfAdd("File: " + f.name, text, "file"); if (it) toast("Loaded " + f.name + " as item #" + it.id, "ok"); }
    catch (e) { toast("Could not read the file: " + errorMsg(e), "error"); }
  });
  renderComparerShelf();
}

function renderComparerView() {
  const view = $("#view");
  if (!view) return;
  const c = state.comparer;
  view.innerHTML = `
    <div class="settings-wrap">
      <div class="settings-card cmp-card">
        <div class="field-row cmp-controls">
          <label>Mode <select id="cmp-mode"><option value="lines">Lines</option><option value="words">Words</option><option value="semantic">Semantic (JSON)</option><option value="hex">Hex</option></select></label>
          <button type="button" class="btn primary" id="cmp-run">Compare</button>
          <button type="button" class="btn" id="cmp-words" title="Compare the two items word by word">Words</button>
          <button type="button" class="btn" id="cmp-bytes" title="Compare the two items byte by byte (hex)">Bytes</button>
          <button type="button" class="btn" id="cmp-swap">Swap A/B</button>
          <button type="button" class="btn" id="cmp-export" title="Save this comparison as a text report (mode, counts and every diff line)">Export diff</button>
          <button type="button" class="btn" id="cmp-clear">Clear</button>
          <details class="cmp-masks cmp-masks-inline" id="cmp-masks">
            <summary>Masks…</summary>
            <div class="cmp-mask-opts">
              <label class="inline"><input type="checkbox" id="cmp-mask-dates"> Dates &amp; times</label>
              <label class="inline"><input type="checkbox" id="cmp-mask-uuids"> UUIDs</label>
              <label class="inline"><input type="checkbox" id="cmp-mask-hex"> Long hex tokens</label>
              <label class="inline"><input type="checkbox" id="cmp-mask-numbers"> Numbers</label>
              <span class="muted small">Masked values are replaced with a placeholder (&lt;date&gt;, &lt;time&gt;, &lt;uuid&gt;, &lt;hex&gt;, &lt;num&gt;; 0 in JSON mode) on both sides. Hex mode ignores masks.</span>
            </div>
          </details>
          <label class="inline cmp-sync-label" title="Scroll A and B together to the same relative position"><input type="checkbox" id="cmp-sync-scroll"> Sync scroll</label>
          <span class="spacer"></span>
          <label class="inline" title="Load a captured response body or raw request into A">A <select id="cmp-left-flow" style="max-width:260px"></select></label>
          <label class="inline" title="Load a captured response body or raw request into B">B <select id="cmp-right-flow" style="max-width:260px"></select></label>
        </div>
        <div class="cmp-shelf" id="cmp-shelf">
          <div class="cmp-shelf-head"><b>Items</b><span class="muted small">A shelf of items — add text, paste, or load files, then use items as A and B.</span><span class="spacer"></span>
            <button type="button" class="btn sm" id="cmp-item-add-a" title="Add the text in A as a shelf item">Add A</button>
            <button type="button" class="btn sm" id="cmp-item-add-b" title="Add the text in B as a shelf item">Add B</button>
            <button type="button" class="btn sm" id="cmp-item-paste" title="Add the clipboard contents as a shelf item">Paste</button>
            <button type="button" class="btn sm" id="cmp-item-load" title="Add the contents of a file as a shelf item">Load file…</button>
            <button type="button" class="btn sm danger" id="cmp-item-clear" title="Remove every shelf item (A and B text stay)">Clear items</button>
            <input type="file" id="cmp-file-input" hidden accept=".txt,.json,.xml,.html,.htm,.js,.css,.csv,.log,.md,text/*">
          </div>
          <div class="cmp-shelf-filters">
            <div id="cmp-source-filters" class="cmp-source-filters" role="group" aria-label="Filter Comparer items by source"></div>
            <input type="search" id="cmp-item-search" class="cmp-item-search" placeholder="Filter items…" title="Filter shelf items by name or source" autocomplete="off">
          </div>
          <div id="cmp-items" class="cmp-items"></div>
        </div>
        <div class="cmp-grid">
          <div><div class="pane-label">A — left / original</div><textarea id="cmp-left" rows="9" spellcheck="false" placeholder="Paste text, JSON or a response body here…">${esc(c.left || "")}</textarea></div>
          <div><div class="pane-label">B — right / modified</div><textarea id="cmp-right" rows="9" spellcheck="false" placeholder="Paste the other text / response body here…">${esc(c.right || "")}</textarea></div>
        </div>
        <div id="cmp-summary" class="cmp-summary"></div>
        <div id="cmp-result" class="cmp-result"></div>
      </div>
    </div>`;
  $("#cmp-mode").value = c.mode || "lines";
  const maskBoxes = { dates: "#cmp-mask-dates", uuids: "#cmp-mask-uuids", hex: "#cmp-mask-hex", numbers: "#cmp-mask-numbers" };
  c.masks = c.masks || { dates: false, uuids: false, hex: false, numbers: false };
  for (const k of Object.keys(maskBoxes)) { const el = $(maskBoxes[k]); if (el) { el.checked = !!c.masks[k]; el.addEventListener("change", () => { c.masks[k] = el.checked; if (c.result || c.hexResult) runComparer(); scheduleComparerDraftSave(); }); } }
  const left = $("#cmp-left"), right = $("#cmp-right");
  left.addEventListener("input", (e) => { c.left = e.target.value; scheduleComparerDraftSave(); });
  right.addEventListener("input", (e) => { c.right = e.target.value; scheduleComparerDraftSave(); });
  const syncBox = $("#cmp-sync-scroll");
  if (syncBox) {
    syncBox.checked = !!c.syncScroll;
    syncBox.addEventListener("change", () => { c.syncScroll = syncBox.checked; scheduleComparerDraftSave(); if (c.syncScroll) left.dispatchEvent(new Event("scroll")); });
  }
  // Link A and B vertical scroll positions proportionally. The guard stops the synthetic scroll
  // event on the other pane from feeding back into the pane the user is moving.
  let cmpSyncFrom = null;
  let cmpSyncTimer = null;
  const linkCmpScroll = (from, to) => {
    if (!c.syncScroll || cmpSyncFrom === to) return;
    const rangeFrom = from.scrollHeight - from.clientHeight;
    const rangeTo = to.scrollHeight - to.clientHeight;
    if (rangeFrom <= 0 || rangeTo <= 0) return;
    cmpSyncFrom = from;
    to.scrollTop = Math.round((from.scrollTop / rangeFrom) * rangeTo);
    clearTimeout(cmpSyncTimer);
    cmpSyncTimer = setTimeout(() => { cmpSyncFrom = null; }, 60);
  };
  left.addEventListener("scroll", () => linkCmpScroll(left, right));
  right.addEventListener("scroll", () => linkCmpScroll(right, left));
  $("#cmp-mode").addEventListener("change", (e) => { c.mode = e.target.value; if (c.result || c.hexResult) runComparer(); scheduleComparerDraftSave(); });
  $("#cmp-run").addEventListener("click", runComparer);
  $("#cmp-words").addEventListener("click", () => { c.mode = "words"; $("#cmp-mode").value = "words"; runComparer(); scheduleComparerDraftSave(); });
  $("#cmp-bytes").addEventListener("click", () => { c.mode = "hex"; $("#cmp-mode").value = "hex"; runComparer(); scheduleComparerDraftSave(); });
  $("#cmp-swap").addEventListener("click", () => {
  $("#cmp-export").addEventListener("click", async () => {
    const cur = state.comparer;
    try {
      const p = await App.ExportComparerDiff(cur.left || "", cur.right || "", cur.mode || "lines");
      if (p) toast("Comparer diff exported: " + p, "ok");
    } catch (e) { if (!/cancel/i.test(errorMsg(e))) toast(errorMsg(e), "error"); }
  });
    const tmp = c.left; c.left = c.right; c.right = tmp;
    if (left) left.value = c.left; if (right) right.value = c.right;
    if (c.result || c.hexResult) runComparer();
    scheduleComparerDraftSave();
  });
  $("#cmp-clear").addEventListener("click", () => { c.left = ""; c.right = ""; c.result = null; c.hexResult = null; c.error = ""; left.value = ""; right.value = ""; renderComparerResult(); scheduleComparerDraftSave(); });
  const loadFlow = (side) => {
    const sel = side === "left" ? $("#cmp-left-flow") : $("#cmp-right-flow");
    const value = String(sel.value || "");
    const sep = value.lastIndexOf(":");
    const flowId = sep >= 0 ? value.slice(0, sep) : value;
    const kind = sep >= 0 ? value.slice(sep + 1) : "response";
    const f = (c.flows || []).find((x) => String(x.id) === flowId);
    if (!f) return;
    // Responses keep the original body-only behaviour (JSON semantic compare works directly);
    // requests are supplied as the full raw request message.
    const text = kind === "request" ? rawTextOf(draftFromFlowRequest(f)) : ((f.response && f.response.bodyText) || "");
    if (side === "left") { c.left = text; left.value = text; } else { c.right = text; right.value = text; }
    sel.value = "";
    runComparer();
    scheduleComparerDraftSave();
  };
  $("#cmp-left-flow").addEventListener("change", () => loadFlow("left"));
  $("#cmp-right-flow").addEventListener("change", () => loadFlow("right"));
  const mode = c.mode || "lines";
  if (mode === "hex") populateComparerFlowSelects(); else populateComparerFlowSelects();
  ensureComparerFlows();
  bindComparerShelf();
  ensureComparerItems(true);
  ensureComparerDraft();
  renderComparerResult();
}

async function runComparer() {
  const c = state.comparer;
  const mode = ($("#cmp-mode") && $("#cmp-mode").value) || "lines";
  const leftEl = $("#cmp-left"), rightEl = $("#cmp-right");
  if (leftEl) c.left = leftEl.value;
  if (rightEl) c.right = rightEl.value;
  c.mode = mode; c.error = "";
  c.masks = { dates: !!($("#cmp-mask-dates") && $("#cmp-mask-dates").checked), uuids: !!($("#cmp-mask-uuids") && $("#cmp-mask-uuids").checked), hex: !!($("#cmp-mask-hex") && $("#cmp-mask-hex").checked), numbers: !!($("#cmp-mask-numbers") && $("#cmp-mask-numbers").checked) };
  try {
    if (mode === "hex") { c.hexResult = await App.CompareHex(c.left || "", c.right || ""); c.result = null; c.maskApplied = false; c.maskSummary = []; }
    else {
      const summary = comparerMaskSummary(c.masks);
      const lv = summary.length ? comparerApplyMasks(c.left || "", c.masks, mode === "semantic") : (c.left || "");
      const rv = summary.length ? comparerApplyMasks(c.right || "", c.masks, mode === "semantic") : (c.right || "");
      c.maskApplied = summary.length > 0; c.maskSummary = summary;
      c.result = await App.CompareText(lv, rv, mode); c.hexResult = null; if (c.result && c.result.error) c.error = c.result.error;
    }
  } catch (e) { c.error = errorMsg(e); c.result = null; c.hexResult = null; }
  renderComparerResult();
}

function renderComparerResult() {
  const c = state.comparer;
  const sum = $("#cmp-summary"), out = $("#cmp-result");
  if (!sum || !out) return;
  if (!c.result && !c.hexResult) {
    sum.textContent = "";
    out.innerHTML = `<div class="empty">Paste text in A and B (or load captured responses), choose a mode, then click <b>Compare</b>.</div>`;
    return;
  }
  if (c.hexResult) {
    const h = c.hexResult;
    sum.textContent = `Hex compare · A ${h.leftLen} bytes · B ${h.rightLen} bytes · ${h.differingBytes} differing byte(s)${h.firstDifference >= 0 ? ` · first difference at offset ${h.firstDifference}` : " · identical"}`;
    const ranges = (h.ranges || []).length ? `<table class="cmp-table" style="margin-top:8px"><thead><tr><th>Offset</th><th>A bytes (hex)</th><th>B bytes (hex)</th></tr></thead><tbody>${h.ranges.map((r) => `<tr><td style="width:90px">${r.offset}</td><td class="cmp-del" style="font-family:var(--mono)">${esc(r.left || "(none)")}</td><td class="cmp-add" style="font-family:var(--mono)">${esc(r.right || "(none)")}</td></tr>`).join("")}</tbody></table>` : `<div class="callout" style="margin-top:8px">Byte sequences are identical.</div>`;
    out.innerHTML = `<div class="cmp-hex-cols"><div><div class="pane-label">A — first 256 bytes (hex)</div><pre class="cmp-pre">${esc(h.leftHex || "(empty)")}</pre></div><div><div class="pane-label">B — first 256 bytes (hex)</div><pre class="cmp-pre">${esc(h.rightHex || "(empty)")}</pre></div></div>${ranges}`;
    return;
  }
  const r = c.result;
  if (c.error || r.error) {
    sum.textContent = "Comparison error";
    out.innerHTML = `<div class="callout error">${esc(c.error || r.error)}</div>`;
    return;
  }
  const modeLabel = { lines: "Lines", words: "Words", semantic: "Semantic (JSON)" }[r.mode] || r.mode;
  sum.textContent = `${modeLabel} compare · ${r.differences} difference(s) — +${r.added} added, −${r.removed} removed, ${r.unchanged} unchanged${r.note ? " · " + r.note : ""}`;
  if (c.maskApplied && c.maskSummary && c.maskSummary.length) sum.textContent += ` · masks: ${c.maskSummary.join(", ")}`;
  let body = "";
  if (r.mode === "words") {
    const spans = (r.lines || []).map((l) => l.tag === "insert" ? `<span class="cmp-inline-add">${esc(l.value)}</span>` : l.tag === "delete" ? `<span class="cmp-inline-del">${esc(l.value)}</span>` : `<span class="cmp-inline-eq">${esc(l.value)}</span>`).join("");
    body = `<pre class="cmp-inline">${spans}</pre>`;
  } else {
    const rows = (r.lines || []).map((l) => {
      if (l.tag === "equal") return `<tr><td class="cmp-eq">${esc(l.value)}</td><td class="cmp-eq">${esc(l.value)}</td></tr>`;
      if (l.tag === "delete") return `<tr><td class="cmp-del">${esc(l.value)}</td><td class="cmp-empty"></td></tr>`;
      return `<tr><td class="cmp-empty"></td><td class="cmp-add">${esc(l.value)}</td></tr>`;
    }).join("");
    body = `<table class="cmp-table"><thead><tr><th>A — left / original</th><th>B — right / modified</th></tr></thead><tbody>${rows}</tbody></table>`;
  }
  out.innerHTML = body;
}

// ===========================================================================
// SCANNER
// ===========================================================================
const SCAN_SEVERITIES = ["high", "medium", "low", "info"];
const SCAN_STATUSES = ["New", "Confirmed", "False positive", "Fixed"];

async function ensureScannerCatalog(force = false) {
  const sc = state.scanner;
  if (sc.catalog && !force) return;
  try { sc.catalog = await App.GetScanCatalog(); } catch (_) { sc.catalog = []; }
}
async function ensureScannerFlows(force = false) {
  const sc = state.scanner;
  if (sc.flows && !force) return;
  try { const res = await App.GetFlows(200, 0, ""); sc.flows = (res && res.flows) || []; } catch (_) { sc.flows = []; }
}
async function loadScanRuns() {
  try { state.scanner.runs = (await App.GetScanRuns(50)) || []; } catch (_) { state.scanner.runs = []; }
}
function scannerSeverityBadge(sev) {
  const s = String(sev || "info");
  return `<span class="badge sev-badge sev-badge-${esc(s)}">${esc(s)}</span>`;
}

function renderScannerView() {
  const view = $("#view");
  if (!view) return;
  view.innerHTML = `
    <div class="subbar scan-subbar" id="scanner-subbar">
      <button type="button" class="subtab ${state.scanner.sub === "checks" ? "active" : ""}" data-scsub="checks">Passive rules</button>
      <button type="button" class="subtab ${state.scanner.sub === "active" ? "active" : ""}" data-scsub="active">Active policy</button>
      <button type="button" class="subtab ${state.scanner.sub === "issues" ? "active" : ""}" data-scsub="issues">Issues</button>
      <button type="button" class="subtab ${state.scanner.sub === "scan" ? "active" : ""}" data-scsub="scan">Scan</button>
      <span class="spacer"></span>
      <button type="button" class="btn primary sm scan-new-cta" id="sc-new-scan" title="Open the New scan wizard: target, profile (Lightweight/Fast/Balanced/Deep/Custom) and review">+ New scan…</button>
    </div>
    <div id="scanner-content" style="flex:1;min-height:0;display:flex;flex-direction:column;overflow:hidden"></div>`;
  view.querySelectorAll(".subtab").forEach((b) => b.addEventListener("click", () => { state.scanner.sub = b.dataset.scsub; renderScannerView(); }));
  const newScan = $("#sc-new-scan"); if (newScan) newScan.addEventListener("click", openScanWizard);
  if (state.scanner.sub === "scan") renderScannerScan();
  else if (state.scanner.sub === "issues") renderScannerIssues();
  else if (state.scanner.sub === "active") renderScannerActivePolicy();
  else renderScannerChecks();
  // Re-read the rule policy whenever a policy tab is opened so changes made in Extensions
  // (custom-check enable switch) or another window are reflected.
  if (state.scanner.sub === "checks" || state.scanner.sub === "active") {
    refreshScanRulePolicy().then(() => {
      if (state.tab !== "scanner") return;
      if (state.scanner.sub === "checks") renderScannerChecks();
      else if (state.scanner.sub === "active") renderScannerActivePolicy();
    });
  }
}

function scannerParseUrl(raw) {
  try {
    const u = new URL(String(raw || "").trim());
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    const scheme = u.protocol === "https:" ? "https" : "http";
    return { scheme, host: u.hostname, port: Number(u.port) || defaultPort(scheme), method: "GET", path: (u.pathname || "/") + (u.search || ""), headers: [], bodyText: "" };
  } catch (_) { return null; }
}

function scannerUpdateTargetInfo() {
  const el = $("#sc-target-info");
  if (!el) return;
  const sc = state.scanner, t = sc.activeTarget;
  if (!t) { el.textContent = "Active target: not set — enter a target URL or load a captured flow."; return; }
  const url = `${t.scheme}://${t.host}${((t.scheme === "http" && t.port === 80) || (t.scheme === "https" && t.port === 443)) ? "" : ":" + t.port}${t.path || "/"}`;
  el.textContent = `Active target: ${String(t.method || "GET").toUpperCase()} ${url} · ${(t.headers || []).length} header(s), ${(t.bodyText || "").length} body byte(s). Must match Target → Scope include rules.`;
}

function scannerPopulateTargetFlows() {
  const sel = $("#sc-target-flow");
  if (!sel) return;
  const sc = state.scanner;
  const flows = sc.flows || [];
  sel.innerHTML = `<option value="">— choose a captured flow —</option>` + flows.map((f) => `<option value="${f.id}">#${f.id} ${String(f.method || "").toUpperCase()} ${esc((f.path || "").slice(0, 55))} (${f.status || "—"})</option>`).join("");
  sel.value = sc.targetFlowId || "";
}

function scannerRenderRuns() {
  const el = $("#sc-runs");
  if (!el) return;
  const runs = state.scanner.runs || [];
  if (!runs.length) { el.innerHTML = `<div class="empty" style="padding:14px">No scans yet in this project.</div>`; return; }
  el.innerHTML = `<table class="data-table" id="scan-runs-table"><thead><tr><th>#</th><th>Kind</th><th>Target</th><th>Status</th><th>New issues</th><th>Requests</th><th>Finished</th><th>Actions</th></tr></thead><tbody>${runs.map((r) => `<tr data-run-id="${r.id}"><td class="num">${r.id}</td><td><span class="badge kind-${esc(r.kind)}">${esc(r.kind)}</span></td><td title="${esc(r.target)}">${esc(r.target || "")}</td><td><span class="badge ${r.status === "finished" ? "ok" : r.status === "canceled" ? "" : "err"}">${esc(r.status)}</span></td><td class="num">${r.issuesCount || 0}</td><td class="num">${r.requestsSent || 0}</td><td>${esc(fmtTime(r.finishedAt))}</td><td><button type="button" class="btn sm sc-del-run" data-run-id="${r.id}" title="Delete this scan-run history row (issues are kept)">Delete</button></td></tr>`).join("")}</tbody></table>`;
  el.querySelectorAll(".sc-del-run").forEach((b) => b.addEventListener("click", async (e) => {
    e.stopPropagation();
    const id = Number(b.dataset.runId);
    if (!(await appConfirm({ title: "Delete scan run", message: `Delete scan run #${id} from the history? Issues it found are kept.`, okLabel: "Delete" }))) return;
    try { await App.DeleteScanRun(id); await loadScanRuns(); scannerRenderRuns(); toast("Scan run deleted"); } catch (err) { toast(errorMsg(err), "error"); }
  }));
}

function renderScannerScan() {
  const root = $("#scanner-content");
  if (!root) return;
  const sc = state.scanner;
  if (!sc.catalog) {
    root.innerHTML = `<div class="empty">Loading check catalogue…</div>`;
    ensureScannerCatalog().then(() => { if (state.tab === "scanner" && state.scanner.sub === "scan") renderScannerScan(); });
    return;
  }
  const activeDefs = (sc.catalog || []).filter((c) => c.kind === "active");
  const activeIds = activeDefs.map((c) => c.id);
  if (!Array.isArray(sc.selectedChecks)) sc.selectedChecks = activeIds.slice();
  sc.selectedChecks = sc.selectedChecks.filter((id) => activeIds.includes(id));
  let outcomeHtml = "";
  if (sc.lastOutcome) {
    const o = sc.lastOutcome;
    if (o.error) outcomeHtml = `<div class="callout error">Scan error: ${esc(o.error)}</div>`;
    else if (o.canceled) outcomeHtml = `<div class="callout warn">active scan canceled — <b>${o.newIssues ?? 0} new issue(s)</b>, ${o.totalIssues ?? 0} total in project, ${o.requestsSent ?? 0} request(s) sent before cancel. Partial issues were kept and the run is recorded as canceled. <button type="button" class="btn link" id="sc-view-issues">View issues →</button></div>`;
    else outcomeHtml = `<div class="callout">${esc(o.kind || "scan")} scan finished — <b>${o.newIssues ?? 0} new issue(s)</b>, ${o.totalIssues ?? 0} total in project${o.kind === "active" ? `, ${o.requestsSent ?? 0} request(s) sent` : `, ${o.flowsScanned ?? 0} flow(s) scanned`}. <button type="button" class="btn link" id="sc-view-issues">View issues →</button></div>`;
  }
  root.innerHTML = `
    <div class="settings-wrap">
      <div class="settings-card scan-card">
        <h2>Scanner</h2>
        <p class="desc">A lean, high-signal scanner ported from the legacy dkproxy scanner: <b>14 passive checks + 14 light-active probes</b>. It is honest about scope — no crawling, no JavaScript taint analysis, no OAST/collaborator, no plugins or BChecks. Passive checks analyse captured flows; active probes only run against the explicit target below, and only if it matches Target → Scope. Findings are deduplicated and stored in this project with triage status and CSV/HTML export.</p>
        <h3>Passive scan <span class="badge">14 checks · no network traffic</span></h3>
        <p class="desc">Analyse all captured flows in this project (Proxy, Repeater, Intruder) for missing security headers, insecure cookie flags, cache-control on sensitive responses, stack traces, server banners, directory listings, source-map references, secret patterns and CORS wildcards.</p>
        <div class="settings-actions">
          <button type="button" class="btn primary" id="sc-passive" ${sc.passiveBusy ? "disabled" : ""}>${sc.passiveBusy ? "Scanning flows…" : "Run passive scan"}</button>
          <span class="muted small" id="sc-passive-hint">Captured flows: ${sc.flows ? sc.flows.length : "…"}</span>
        </div>
        <h3>Active scan <span class="badge">14 light probes · ≤200 requests</span></h3>
        <p class="desc">Sends a small bounded set of probes: CORS origin reflection / null origin, forwarded-host reflection, exposed <span class="mono">.git</span> / <span class="mono">.env</span> / backup / API-doc files, reflected HTML injection, SQL error signatures, path traversal, CRLF header injection, open redirect, TRACE and OPTIONS risky methods. Probes do not persist as flows; issues are stored. Only run this against targets you are authorised to test.</p>
        <details class="scan-checks" id="sc-checks-details">
          <summary>Active checks — <b id="sc-checks-count">${sc.selectedChecks.length}/${activeDefs.length} selected</b> <span class="muted small">(uncheck to run only specific probes — rules disabled in Active policy are skipped)</span></summary>
          <div class="scan-check-grid">${activeDefs.map((c) => `<label class="inline scan-check" title="${esc(c.id)}"><input type="checkbox" class="sc-check" data-check-id="${esc(c.id)}" ${sc.selectedChecks.includes(c.id) ? "checked" : ""}> ${esc(c.title.replace(/^Missing /, "Missing "))}</label>`).join("")}</div>
          <div class="settings-actions"><button type="button" class="btn sm" id="sc-checks-all">Select all</button><button type="button" class="btn sm" id="sc-checks-none">Select none</button><span class="muted small">Empty selection cannot start — choose at least one check. Selection applies to the next active scan.</span></div>
        </details>
        <div class="field-row">
          <label>Target URL <input type="text" id="sc-target-url" value="${esc(sc.targetUrl || "")}" placeholder="http://127.0.0.1:19309/search?q=test&amp;next=home" style="width:430px;font-family:var(--mono)" spellcheck="false"></label>
          <label>From captured flow <select id="sc-target-flow" style="max-width:250px"></select></label>
          <label>Max requests <input type="number" id="sc-max-req" min="1" max="200" value="${sc.maxRequests || 80}" style="width:64px"></label>
          <button type="button" class="btn primary" id="sc-active" ${sc.activeBusy ? "disabled" : ""}>${sc.activeBusy ? "Running active probes…" : "Start active scan"}</button>
          <button type="button" class="btn sm" id="sc-pause" title="Pause the running active scan: no new probes are sent until Resume; collected issues and the request count are kept" ${sc.activeBusy && !sc.canceling ? "" : "disabled"}>${sc.paused ? "Resume" : "Pause"}</button>
          <button type="button" class="btn sm danger" id="sc-cancel" title="Cancel the running active scan; no new probes are sent and the in-flight probe aborts" ${sc.activeBusy ? "" : "disabled"}>${sc.canceling ? "Canceling…" : "Cancel"}</button>
        </div>
        <div class="hint" id="sc-target-info" style="margin-top:4px"></div>
        <div id="sc-outcome">${outcomeHtml}</div>
      </div>
      <div class="settings-card" style="margin-top:10px">
        <h3 style="margin-top:0">Scan runs</h3>
        <div id="sc-runs"></div>
      </div>
    </div>`;
  scannerPopulateTargetFlows();
  scannerUpdateTargetInfo();
  scannerRenderRuns();
  $("#sc-target-url").addEventListener("input", (e) => { sc.targetUrl = e.target.value; sc.activeTarget = scannerParseUrl(sc.targetUrl); sc.targetFlowId = ""; const sel = $("#sc-target-flow"); if (sel) sel.value = ""; scannerUpdateTargetInfo(); });
  $("#sc-target-flow").addEventListener("change", (e) => {
    const f = (sc.flows || []).find((x) => String(x.id) === String(e.target.value));
    if (!f) { sc.targetFlowId = ""; return; }
    sc.targetFlowId = String(f.id);
    sc.activeTarget = { scheme: f.scheme === "https" ? "https" : "http", host: f.host || "", port: f.port || defaultPort(f.scheme || "http"), method: f.method || "GET", path: f.path || "/", headers: clone((f.request && f.request.headers) || []), bodyText: (f.request && f.request.bodyText) || "" };
    sc.targetUrl = f.url || `${sc.activeTarget.scheme}://${sc.activeTarget.host}${sc.activeTarget.path}`;
    const inp = $("#sc-target-url"); if (inp) inp.value = sc.targetUrl;
    scannerUpdateTargetInfo();
  });
  $("#sc-max-req").addEventListener("input", (e) => { sc.maxRequests = parseInt(e.target.value, 10) || 80; });
  const scUpdateChecksCount = () => { const el = $("#sc-checks-count"); if (el) el.textContent = `${(sc.selectedChecks || []).length}/${activeDefs.length} selected`; };
  document.querySelectorAll(".sc-check").forEach((el) => el.addEventListener("change", () => { sc.selectedChecks = Array.from(document.querySelectorAll(".sc-check:checked")).map((x) => x.dataset.checkId); scUpdateChecksCount(); }));
  $("#sc-checks-all").addEventListener("click", () => { sc.selectedChecks = activeIds.slice(); document.querySelectorAll(".sc-check").forEach((x) => { x.checked = true; }); scUpdateChecksCount(); });
  $("#sc-checks-none").addEventListener("click", () => { sc.selectedChecks = []; document.querySelectorAll(".sc-check").forEach((x) => { x.checked = false; }); scUpdateChecksCount(); });
  $("#sc-pause").addEventListener("click", async () => {
    if (!sc.activeBusy || !sc.activeRunKey) return;
    const btn = $("#sc-pause");
    try {
      if (!sc.paused) {
        const ok = await App.PauseActiveScan(sc.activeRunKey);
        if (!ok) { toast("The scan is no longer running", "error"); return; }
        sc.paused = true; sc.status = "Active scan paused"; if (btn) { btn.textContent = "Resume"; btn.disabled = true; }
        toast("Active scan paused", "ok");
      } else {
        const ok = await App.ResumeActiveScan(sc.activeRunKey);
        if (!ok) { toast("The scan is no longer paused", "error"); return; }
        sc.paused = false; sc.status = "Running active probes…"; if (btn) { btn.textContent = "Pause"; btn.disabled = true; }
        toast("Active scan resumed", "ok");
      }
      if (btn) btn.disabled = false;
    } catch (e) { toast(errorMsg(e), "error"); if (btn) btn.disabled = false; }
  });
  $("#sc-cancel").addEventListener("click", async () => {
    if (!sc.activeBusy || !sc.activeRunKey) return;
    sc.canceling = true;
    const b = $("#sc-cancel"); if (b) { b.disabled = true; b.textContent = "Canceling…"; }
    try { await App.CancelActiveScan(sc.activeRunKey); toast("Canceling active scan…", "ok"); } catch (e) { sc.canceling = false; toast(errorMsg(e), "error"); }
  });
  const viewIssues = $("#sc-view-issues");
  if (viewIssues) viewIssues.addEventListener("click", () => { state.scanner.sub = "issues"; renderScannerView(); });
  $("#sc-passive").addEventListener("click", async () => {
    if (sc.passiveBusy) return;
    sc.passiveBusy = true; sc.status = "Running passive scan…"; sc.lastOutcome = null; renderScannerScan();
    try {
      const out = await App.RunPassiveScan();
      sc.lastOutcome = { kind: "passive", newIssues: out.newIssues, totalIssues: out.totalIssues, flowsScanned: out.flowsScanned, requestsSent: 0 };
      await Promise.all([ensureScannerFlows(true), loadScanRuns(), refreshHealth()]);
      sc.passiveBusy = false; renderDock(); renderScannerScan();
      toast(`Passive scan: ${out.newIssues} new issue(s), ${out.totalIssues} total`, "ok");
    } catch (e) { sc.passiveBusy = false; sc.lastOutcome = { kind: "passive", error: errorMsg(e) }; renderScannerScan(); toast(errorMsg(e), "error"); }
  });
  $("#sc-active").addEventListener("click", async () => {
    if (sc.activeBusy) return;
    const target = sc.activeTarget || scannerParseUrl(sc.targetUrl);
    if (!target) { toast("Enter a valid http(s) target URL or choose a captured flow", "error"); return; }
    const chosen = activeIds.filter((id) => (sc.selectedChecks || []).includes(id));
    if (!chosen.length) { toast("Select at least one active check (or click Select all)", "error"); return; }
    const selectedArg = chosen.length === activeIds.length ? [] : chosen.slice();
    sc.activeTarget = target;
    sc.activeRunKey = `scan-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    sc.canceling = false; sc.paused = false;
    sc.activeBusy = true; sc.status = "Running active probes…"; sc.lastOutcome = null; renderScannerScan();
    try {
      const out = await App.RunActiveScanWithKey(target, selectedArg, parseInt(sc.maxRequests, 10) || 80, sc.activeRunKey);
      if (out.error) sc.lastOutcome = { kind: "active", error: out.error, newIssues: out.newIssues, totalIssues: out.totalIssues, requestsSent: out.requestsSent || 0 };
      else if (out.canceled) sc.lastOutcome = { kind: "active", canceled: true, newIssues: out.newIssues, totalIssues: out.totalIssues, requestsSent: out.requestsSent || 0, flowsScanned: 0 };
      else sc.lastOutcome = { kind: "active", newIssues: out.newIssues, totalIssues: out.totalIssues, requestsSent: out.requestsSent || 0, flowsScanned: 0 };
      await Promise.all([loadScanRuns(), refreshHealth()]);
      sc.activeBusy = false; sc.canceling = false; sc.paused = false; sc.activeRunKey = ""; renderDock(); renderScannerScan();
      if (out.error) toast(out.error, "error");
      else if (out.canceled) toast(`Active scan canceled: ${out.newIssues} new issue(s), ${out.requestsSent || 0} request(s) sent`, "ok");
      else toast(`Active scan: ${out.newIssues} new issue(s), ${out.requestsSent} request(s)`, "ok");
    } catch (e) { sc.activeBusy = false; sc.canceling = false; sc.paused = false; sc.activeRunKey = ""; sc.lastOutcome = { kind: "active", error: errorMsg(e) }; renderScannerScan(); toast(errorMsg(e), "error"); }
  });
  Promise.all([ensureScannerFlows(), loadScanRuns(), ensureScannerCatalog()]).then(() => {
    if (state.tab !== "scanner" || state.scanner.sub !== "scan") return;
    scannerPopulateTargetFlows(); scannerRenderRuns();
    const hint = $("#sc-passive-hint"); if (hint) hint.textContent = `Captured flows: ${(state.scanner.flows || []).length}`;
  });
}

function scannerPopulateCheckFilter() {
  const sel = $("#sc-check");
  if (!sel) return;
  const cat = state.scanner.catalog || [];
  sel.innerHTML = `<option value="">All checks</option>` + cat.map((c) => `<option value="${esc(c.id)}">${esc(c.severity)} · ${esc(c.title)}</option>`).join("");
  sel.value = state.scanner.filterCheck || "";
}

// R79 P5: the findings list now renders inside Target → Issues (#target-content); #scanner-content
// only exists if the scanner view is ever rendered again.
function renderScannerIssues() {
  const root = $("#scanner-content") || $("#target-content");
  if (!root) return;
  const sc = state.scanner;
  root.innerHTML = `
    <div class="filterbar">
      <span class="filter-summary" id="sc-issue-summary">Loading issues…</span>
      <label class="inline">Severity <select id="sc-severity"><option value="">All severities</option>${SCAN_SEVERITIES.map((s) => `<option value="${s}">${s}</option>`).join("")}</select></label>
      <label class="inline">Check <select id="sc-check" style="max-width:260px"></select></label>
      <input type="text" id="sc-search" placeholder="Search title, URL, evidence…" style="width:200px" value="${esc(sc.filterQuery || "")}">
      <button type="button" class="btn sm" id="sc-refresh-issues">Refresh</button>
      <button type="button" class="btn sm" id="sc-export-csv" title="Export the currently filtered issues as CSV">Export CSV…</button>
      <button type="button" class="btn sm" id="sc-export-html" title="Export the currently filtered issues as an HTML report">Export HTML…</button>
      <button type="button" class="btn sm" id="sc-clear-issues">Clear all</button>
    </div>
    <div class="history-layout" id="sc-issues-layout">
      <div class="history-top"><div class="table-wrap" id="sc-issue-wrap"></div></div>
      <div class="history-bottom" style="flex:1.2"><div class="history-detail" id="sc-issue-detail"></div></div>
    </div>`;
  ensureVerticalSplitter($("#sc-issues-layout"), "scanner-issues");
  $("#sc-severity").value = sc.filterSeverity || "";
  scannerPopulateCheckFilter();
  $("#sc-severity").addEventListener("change", (e) => { sc.filterSeverity = e.target.value; refreshIssues(true); });
  $("#sc-check").addEventListener("change", (e) => { sc.filterCheck = e.target.value; refreshIssues(true); });
  let timer = null;
  $("#sc-search").addEventListener("input", (e) => { clearTimeout(timer); timer = setTimeout(() => { sc.filterQuery = e.target.value; refreshIssues(true); }, 260); });
  $("#sc-search").addEventListener("keydown", (e) => { if (e.key === "Enter") { sc.filterQuery = e.target.value; refreshIssues(true); } });
  $("#sc-refresh-issues").addEventListener("click", () => refreshIssues(true));
  $("#sc-clear-issues").addEventListener("click", async () => {
    if (!(await appConfirm({ title: "Clear issues", message: "Delete all issues in this project? This cannot be undone.", okLabel: "Clear" }))) return;
    try { await App.ClearIssues(); sc.selectedIssueId = null; sc.selectedIssue = null; await Promise.all([refreshIssues(true), refreshHealth()]); renderDock(); toast("Issues cleared"); } catch (e) { toast(errorMsg(e), "error"); }
  });
  $("#sc-export-csv").addEventListener("click", async () => { try { const p = await App.ExportIssuesFiltered("csv", sc.filterSeverity || "", sc.filterCheck || "", sc.filterQuery || ""); if (p) toast("CSV report saved: " + p, "ok"); } catch (e) { if (!/cancel/i.test(errorMsg(e))) toast(errorMsg(e), "error"); } });
  $("#sc-export-html").addEventListener("click", async () => { try { const p = await App.ExportIssuesFiltered("html", sc.filterSeverity || "", sc.filterCheck || "", sc.filterQuery || ""); if (p) toast("HTML report saved: " + p, "ok"); } catch (e) { if (!/cancel/i.test(errorMsg(e))) toast(errorMsg(e), "error"); } });
  if (!sc.catalog) ensureScannerCatalog().then(() => { if (scannerIssuesVisible()) scannerPopulateCheckFilter(); });
  refreshIssues(true);
}

function issueRow(issue) {
  return `<tr data-id="${issue.id}" class="${issue.id === state.scanner.selectedIssueId ? "selected" : ""}">
    <td class="num">${issue.id}</td><td>${scannerSeverityBadge(issue.severity)}</td><td>${esc(issue.confidence || "")}</td>
    <td title="${esc(issue.checkId)}">${esc(issue.title || issue.checkId)}<br><span class="muted small mono">${esc(issue.checkId)}</span></td>
    <td class="url" title="${esc(issue.url || "")}">${esc(issue.path || issue.url || "")}</td><td>${esc(issue.parameter || "")}</td>
    <td><span class="badge st-issue-${esc(String(issue.status || "New").replace(/\s+/g, "-").toLowerCase())}">${esc(issue.status || "New")}</span></td>
    <td class="nowrap">${esc(fmtTime(issue.createdAt))}</td>
  </tr>`;
}

function renderIssueTable() {
  const wrap = $("#sc-issue-wrap");
  if (!wrap) return;
  const sc = state.scanner;
  const sum = $("#sc-issue-summary");
  if (sum) sum.textContent = `Showing ${sc.issues.length} of ${sc.issueTotal} issue(s)${sc.filterSeverity ? ` · severity ${sc.filterSeverity}` : ""}${sc.filterCheck ? ` · check ${sc.filterCheck}` : ""}${sc.filterQuery ? ` · search “${sc.filterQuery}”` : ""}`;
  if (!sc.issues.length) {
    wrap.innerHTML = `<div class="empty"><strong>No issues${sc.issueTotal ? " match the filters" : " yet"}</strong>${sc.issueTotal ? "Relax the severity/check/search filters." : "Run a passive scan over captured flows or an active scan against a target in Scanner → Scan. Findings appear here with evidence and remediation."}</div>`;
    return;
  }
  wrap.innerHTML = `<table class="data-table" id="issue-table"><thead><tr><th>#</th><th>Severity</th><th>Conf.</th><th>Check</th><th>URL / path</th><th>Parameter</th><th>Status</th><th>Found</th></tr></thead><tbody>${sc.issues.map(issueRow).join("")}</tbody></table>`;
  wrap.querySelectorAll("tr[data-id]").forEach((tr) => tr.addEventListener("click", () => {
    const it = sc.issues.find((x) => x.id === Number(tr.dataset.id));
    if (!it) return;
    sc.selectedIssueId = it.id; sc.selectedIssue = it;
    renderIssueTable(); renderIssueDetail(it);
  }));
}

function renderIssueDetail(issue) {
  const el = $("#sc-issue-detail");
  if (!el) return;
  const sc = state.scanner;
  if (!issue) {
    el.innerHTML = `<div class="empty"><strong>Select an issue</strong>Choose an issue above to read its evidence, description, remediation and triage status.</div>`;
    return;
  }
  const refs = (issue.references || []).map((r) => `<a href="${esc(r)}" target="_blank" rel="noreferrer">${esc(r)}</a>`).join("<br>") || `<span class="muted">None</span>`;
  el.innerHTML = `
    <div class="detail-toolbar">
      <span class="detail-meta"><b>#${issue.id}</b> ${scannerSeverityBadge(issue.severity)} · confidence <b>${esc(issue.confidence || "")}</b> · <span class="mono">${esc(issue.checkId)}</span> · ${esc(issue.kind || "")} / ${esc(issue.family || "")}</span>
      <span class="spacer"></span>
      ${issue.flowId ? `<button type="button" class="btn sm" id="sc-issue-repeater" title="Open this issue's flow in Repeater">Send to Repeater</button><button type="button" class="btn sm" id="sc-issue-intruder" title="Open a new Intruder attack tab with this issue's request">Send to Intruder</button><button type="button" class="btn sm" id="sc-issue-comparer" title="Add this issue's flow to the Comparer shelf">Send to Comparer</button>` : ""}
      <label class="inline muted">Status <select id="sc-issue-status">${SCAN_STATUSES.map((s) => `<option ${s === (issue.status || "New") ? "selected" : ""}>${esc(s)}</option>`).join("")}</select></label>
      <button type="button" class="btn sm" id="sc-issue-status-save">Save status</button>
      <button type="button" class="btn sm danger" id="sc-issue-delete">Delete</button>
    </div>
    <div class="issue-detail-body">
      <div class="issue-title">${esc(issue.title || issue.checkId)}</div>
      <h4>Description</h4><p>${esc(issue.description || "")}</p>
      <h4>Remediation</h4><p>${esc(issue.remediation || "")}</p>
      <h4>Evidence</h4><pre class="ws-pre" style="max-height:170px;border:1px solid var(--border-light)">${esc(issue.evidence || "(no evidence)")}</pre>
      <h4>Location</h4>
      <table class="insp-table" style="table-layout:fixed"><tr><td class="k">URL</td><td class="v">${esc(issue.url || "")}</td></tr><tr><td class="k">Method / path</td><td class="v">${esc(issue.method || "")} ${esc(issue.path || "")}</td></tr><tr><td class="k">Parameter</td><td class="v">${esc(issue.parameter || "—")}</td></tr><tr><td class="k">Flow</td><td class="v">${issue.flowId ? "#" + issue.flowId : "(active probe — not persisted as a flow)"}</td></tr><tr><td class="k">First seen</td><td class="v">${esc(fmtTime(issue.createdAt))}</td></tr></table>
      <h4>References</h4><div class="small">${refs}</div>
      <p class="muted small" style="margin-top:10px">Lean scanner finding: validate manually before treating as a confirmed vulnerability. Triage status is stored in this project; re-scans do not overwrite it.</p>
    </div>`;
    // Send the linked flow to another tool (Open Suite-style send-to on findings).
  const issueFlow = async () => {
    if (!issue.flowId) { toast("This issue has no linked flow", "error"); return null; }
    try { return await App.GetFlow(issue.flowId); } catch (e) { toast("Could not load the issue's flow: " + errorMsg(e), "error"); return null; }
  };
  const ir = $("#sc-issue-repeater"); if (ir) ir.addEventListener("click", async () => { const f = await issueFlow(); if (f && f.id) sendFlowToRepeater(f); });
  const ii = $("#sc-issue-intruder"); if (ii) ii.addEventListener("click", async () => { const f = await issueFlow(); if (f && f.id) sendFlowToIntruder(f); });
  const ic = $("#sc-issue-comparer"); if (ic) ic.addEventListener("click", async () => { const f = await issueFlow(); if (f && f.id) sendFlowToComparer(f); });
$("#sc-issue-status-save").addEventListener("click", async () => {
    const status = $("#sc-issue-status").value || "New";
    try { await App.UpdateIssueStatus(issue.id, status); issue.status = status; sc.selectedIssue = issue; renderIssueTable(); toast("Issue status saved", "ok"); } catch (e) { toast(errorMsg(e), "error"); }
  });
  $("#sc-issue-delete").addEventListener("click", async () => {
    if (!(await appConfirm({ title: "Delete issue", message: `Delete issue #${issue.id}?`, okLabel: "Delete" }))) return;
    try { await App.DeleteIssue(issue.id); sc.selectedIssueId = null; sc.selectedIssue = null; await Promise.all([refreshIssues(true), refreshHealth()]); renderDock(); toast("Issue deleted"); } catch (e) { toast(errorMsg(e), "error"); }
  });
}

// scannerIssuesVisible reports whether the findings list is the view on screen — Target → Issues
// (the Scanner tab that used to host it is gone, R79 P5).
function scannerIssuesVisible() {
  return (state.tab === "scanner" && state.scanner.sub === "issues") || (state.tab === "target" && state.target.sub === "issues");
}

async function refreshIssues(force = false) {
  const sc = state.scanner;
  if (sc.loading) return;
  sc.loading = true;
  try {
    const res = await App.GetIssues(sc.filterSeverity || "", sc.filterCheck || "", sc.filterQuery || "");
    sc.issues = (res && res.issues) || [];
    sc.issueTotal = (res && res.total) || 0;
  } catch (_) { sc.loading = false; return; }
  sc.loading = false;
  if (!scannerIssuesVisible()) return;
  renderIssueTable();
  const cur = sc.issues.find((i) => i.id === sc.selectedIssueId);
  if (cur) {
    if (force || !sc.selectedIssue || sc.selectedIssue.id !== cur.id) { sc.selectedIssue = cur; renderIssueDetail(cur); }
  } else if (sc.issues.length) {
    sc.selectedIssueId = sc.issues[0].id; sc.selectedIssue = sc.issues[0]; renderIssueDetail(sc.issues[0]);
  } else {
    sc.selectedIssueId = null; sc.selectedIssue = null; renderIssueDetail(null);
  }
}

// ---------------------------------------------------------------------------
// SCANNER RULE POLICY — Open Suite's "passive rules" / "active policy" tabs
// (clone R2). Every check has an enabled switch, a threshold and a strength;
// the policy is stored per project and applied by every passive/active scan.
// ---------------------------------------------------------------------------
const SC_RULE_THRESHOLDS = ["DEFAULT", "OFF", "LOW", "MEDIUM", "HIGH"];
const SC_RULE_STRENGTHS = ["DEFAULT", "LOW", "MEDIUM", "HIGH", "INSANE"];

async function refreshScanRulePolicy() {
  const sc = state.scanner;
  try {
    const pol = await App.GetScanRulePolicy();
    sc.policy = pol || null;
    sc.policyError = pol && pol.error ? pol.error : "";
  } catch (e) { sc.policy = null; sc.policyError = errorMsg(e); }
  return sc.policy;
}

function scPolicyNote(pol) {
  return (pol && pol.note) || "Policy applies to every passive and active scan launched from Scanner, the New scan wizard and Agents.";
}

function scRuleMatches(r, q) {
  if (!q) return true;
  const s = (r.id + " " + r.title + " " + r.family + " " + r.severity).toLowerCase();
  return s.includes(String(q).toLowerCase());
}

function scApplyRuleFilter(kind) {
  const table = $("#" + (kind === "passive" ? "sc-catalog-table" : "sc-active-policy-table"));
  if (!table) return;
  const input = $("#" + (kind === "passive" ? "sc-rule-filter" : "sc-active-rule-filter"));
  const q = (input && input.value || "").trim();
  const pol = state.scanner.policy || {};
  const rules = kind === "passive" ? (pol.passive || []) : (pol.active || []);
  const byId = {}; rules.forEach((r) => { byId[r.id] = r; });
  let visible = 0, enabledVisible = 0;
  table.querySelectorAll("tbody tr").forEach((tr) => {
    const r = byId[tr.dataset.checkId] || {};
    const show = scRuleMatches(r, q);
    tr.style.display = show ? "" : "none";
    if (show) { visible++; if (r.enabled) enabledVisible++; }
  });
  const sum = $("#" + (kind === "passive" ? "sc-rule-summary" : "sc-active-rule-summary"));
  if (sum) sum.textContent = `${enabledVisible} of ${visible} ${kind} rule${visible === 1 ? "" : "s"} enabled`;
}

function scRuleRowHtml(r, kind) {
  const thr = SC_RULE_THRESHOLDS.map((t) => `<option value="${t}" ${r.threshold === t ? "selected" : ""}>${t}</option>`).join("");
  const str = kind === "active" ? `<td><select class="sc-rule-strength" data-id="${esc(r.id)}" title="Attack strength for this rule">${SC_RULE_STRENGTHS.map((t) => `<option value="${t}" ${r.strength === t ? "selected" : ""}>${t}</option>`).join("")}</select></td>` : "";
  return `<tr data-check-id="${esc(r.id)}" class="${r.enabled ? "" : "rule-off"}">
    <td><input type="checkbox" class="sc-rule-enabled" data-id="${esc(r.id)}" ${r.enabled ? "checked" : ""} title="Enable or disable this rule"></td>
    <td class="mono sc-rule-id">${esc(r.id)}</td>
    <td><div class="sc-rule-title">${esc(r.title)}</div><div class="muted small sc-rule-family">${esc(r.family || "")}</div></td>
    <td>${scannerSeverityBadge(r.severity)}</td>
    ${str}
    <td><select class="sc-rule-threshold" data-id="${esc(r.id)}" title="Alert threshold for this rule">${thr}</select></td>
  </tr>`;
}

function scRuleTableHtml(kind, rules) {
  const isActive = kind === "active";
  return `<div class="table-wrap scan-rules-table-wrap"><table class="data-table scan-rules-table" id="${isActive ? "sc-active-policy-table" : "sc-catalog-table"}">
    <thead><tr><th style="width:62px">Enabled</th><th style="width:190px">ID</th><th>Rule</th><th style="width:90px">Severity</th>${isActive ? `<th style="width:110px">Strength</th>` : ""}<th style="width:110px">Threshold</th></tr></thead>
    <tbody>${rules.map((r) => scRuleRowHtml(r, kind)).join("")}</tbody>
  </table>${rules.length ? "" : `<div class="empty">No ${kind} rules in the catalogue.</div>`}</div>`;
}

function bindScanRuleTable(kind) {
  const root = $("#scanner-content");
  if (!root) return;
  const isActive = kind === "active";
  const apply = async (promise) => {
    try {
      const pol = await promise;
      state.scanner.policy = pol || null;
      state.scanner.policyError = pol && pol.error ? pol.error : "";
      if (pol && pol.error) toast(pol.error, "error");
      if (isActive) renderScannerActivePolicy(); else renderScannerChecks();
    } catch (e) { toast(errorMsg(e), "error"); }
  };
  root.querySelectorAll(".sc-rule-enabled").forEach((cb) => cb.addEventListener("change", () => {
    apply(App.SetScanRuleEnabled(cb.dataset.id, cb.checked));
  }));
  root.querySelectorAll(".sc-rule-threshold").forEach((sel) => sel.addEventListener("change", () => {
    apply(App.SetScanRuleThreshold(sel.dataset.id, sel.value));
  }));
  root.querySelectorAll(".sc-rule-strength").forEach((sel) => sel.addEventListener("change", () => {
    apply(App.SetScanRuleStrength(sel.dataset.id, sel.value));
  }));
  const filter = $("#" + (isActive ? "sc-active-rule-filter" : "sc-rule-filter"));
  if (filter) {
    filter.addEventListener("input", () => {
      if (isActive) state.scanner.activeRuleFilter = filter.value; else state.scanner.ruleFilter = filter.value;
      scApplyRuleFilter(kind);
    });
    filter.addEventListener("keydown", (e) => { if (e.key === "Escape") { filter.value = ""; filter.dispatchEvent(new Event("input")); } });
  }
  const clear = $("#" + (isActive ? "sc-active-rule-clear" : "sc-rule-clear"));
  if (clear) clear.addEventListener("click", () => {
    if (filter) { filter.value = ""; filter.dispatchEvent(new Event("input")); filter.focus(); }
  });
  const on = (id, fn) => { const el = $("#" + id); if (el) el.addEventListener("click", fn); };
  if (!isActive) {
    on("sc-rule-enable-all", () => apply(App.SetScanRulesEnabled("passive", true)));
    on("sc-rule-disable-all", () => apply(App.SetScanRulesEnabled("passive", false)));
    const setAll = $("#sc-rule-set-all");
    if (setAll) setAll.addEventListener("change", () => { if (setAll.value) apply(App.SetScanRulesThreshold("passive", setAll.value)); });
  } else {
    on("sc-active-rule-enable-all", () => apply(App.SetScanRulesEnabled("active", true)));
    on("sc-active-rule-disable-all", () => apply(App.SetScanRulesEnabled("active", false)));
    on("sc-active-rule-reset", () => apply(App.ResetScanRulePolicy("active")));
    const setStrength = $("#sc-active-set-strength");
    if (setStrength) setStrength.addEventListener("change", () => { if (setStrength.value) apply(App.SetScanRulesStrength("active", setStrength.value)); });
  }
  on(isActive ? "sc-active-rule-refresh" : "sc-rule-refresh", async () => {
    await refreshScanRulePolicy();
    if (isActive) renderScannerActivePolicy(); else renderScannerChecks();
    toast("Rule policy refreshed", "ok");
  });
}

function renderScannerChecks() {
  const root = $("#scanner-content");
  if (!root) return;
  const sc = state.scanner;
  if (!sc.policy && !sc.policyError) {
    root.innerHTML = `<div class="empty">Loading passive rules…</div>`;
    (async () => {
      await Promise.all([ensureScannerCatalog(), refreshScanRulePolicy()]);
      if (state.tab === "scanner" && state.scanner.sub === "checks") renderScannerChecks();
    })();
    return;
  }
  const pol = sc.policy || { passive: [], passiveEnabled: 0, passiveTotal: 0 };
  const err = sc.policyError ? `<div class="callout error" style="margin:0 0 8px">${esc(sc.policyError)}</div>` : "";
  root.innerHTML = `<div class="scan-rules" id="sc-passive-rules">
    <div class="scan-rules-head"><div><h1>Passive rules</h1><div class="scan-rules-sub">${pol.passiveTotal || 0} passive checks · analyse captured traffic, no network requests</div></div><span class="seq-chip">Policy · per project</span></div>
    <details class="scan-rules-help" id="sc-rule-help"><summary>How thresholds and disabled rules work</summary>    <p class="scan-rules-note" id="sc-rule-note">${esc(scPolicyNote(pol))} A disabled rule (or threshold <b>OFF</b>) never reports. Threshold <b>LOW</b> / <b>MEDIUM</b> / <b>HIGH</b> reports only findings at or above that severity. Custom JSON checks from Extensions → Custom scan checks appear here as <span class="mono">custom-&lt;id&gt;</span> rows and follow the same policy (the Extensions enable switch is kept in sync).</p></details>
    ${err}
    <div class="scan-rules-top">
      <div class="scan-rules-filter"><label class="inline">Filter <input type="text" id="sc-rule-filter" value="${esc(sc.ruleFilter || "")}" placeholder="filter by id, rule or family" autocomplete="off" spellcheck="false"></label><button type="button" class="btn sm" id="sc-rule-clear">Clear</button></div>
      <span class="scan-rules-summary" id="sc-rule-summary">${pol.passiveEnabled || 0} of ${pol.passiveTotal || 0} passive rules enabled</span>
    </div>
    <div class="scan-rules-btns">
      <button type="button" class="btn sm" id="sc-rule-enable-all">Enable all</button>
      <button type="button" class="btn sm" id="sc-rule-disable-all">Disable all</button>
      <span class="scan-rules-sep"></span>
      <label class="inline scan-rules-setall"><span class="muted small">Set all thresholds</span> <select id="sc-rule-set-all" title="Apply one threshold to every passive rule"><option value="">Choose a level…</option><option value="LOW">Low — weaker evidence, more false positives</option><option value="MEDIUM">Medium — balanced</option><option value="HIGH">High — strong evidence only</option><option value="DEFAULT">Default — every rule's own</option></select></label>
      <span class="scan-rules-sep"></span>
      <button type="button" class="btn sm" id="sc-rule-refresh" title="Reload the rule policy from the project">Refresh</button>
    </div>
    ${scRuleTableHtml("passive", pol.passive || [])}
    <div class="scan-rules-foot muted small">Passive rules run on all captured flows from Scanner → Scan, the New scan wizard, and the Agents <span class="mono">dkproxy_run_passive_scan</span> tool.</div>
  </div>`;
  bindScanRuleTable("passive");
  scApplyRuleFilter("passive");
}

function renderScannerActivePolicy() {
  const root = $("#scanner-content");
  if (!root) return;
  const sc = state.scanner;
  if (!sc.policy && !sc.policyError) {
    root.innerHTML = `<div class="empty">Loading active policy…</div>`;
    (async () => {
      await refreshScanRulePolicy();
      if (state.tab === "scanner" && state.scanner.sub === "active") renderScannerActivePolicy();
    })();
    return;
  }
  const pol = sc.policy || { active: [], activeEnabled: 0, activeTotal: 0 };
  const err = sc.policyError ? `<div class="callout error" style="margin:0 0 8px">${esc(sc.policyError)}</div>` : "";
  root.innerHTML = `<div class="scan-rules" id="sc-active-policy">
    <div class="scan-rules-head"><div><h1>Active policy</h1><div class="scan-rules-sub">${pol.activeTotal || 0} active checks · bounded probes against an explicitly supplied in-scope target</div></div><span class="seq-chip">Policy · per project</span></div>
    <details class="scan-rules-help" id="sc-active-rule-help"><summary>How thresholds and disabled rules work</summary>    <p class="scan-rules-note" id="sc-active-rule-note">${esc(scPolicyNote(pol))} Only enabled rules are probed, even if they are ticked on the Scan tab. <b>Strength</b> scales the probe budget (LOW 0.5×, DEFAULT / MEDIUM 1×, HIGH 2×, INSANE 4×, never above the 200-request cap). <b>Threshold</b> filters the findings that are reported.</p></details>
    ${err}
    <div class="scan-rules-top">
      <div class="scan-rules-filter"><label class="inline">Filter <input type="text" id="sc-active-rule-filter" value="${esc(sc.activeRuleFilter || "")}" placeholder="filter by id, rule or family" autocomplete="off" spellcheck="false"></label><button type="button" class="btn sm" id="sc-active-rule-clear">Clear</button></div>
      <span class="scan-rules-summary" id="sc-active-rule-summary">${pol.activeEnabled || 0} of ${pol.activeTotal || 0} active rules enabled</span>
    </div>
    <div class="scan-rules-btns">
      <button type="button" class="btn sm" id="sc-active-rule-enable-all">Enable all</button>
      <button type="button" class="btn sm" id="sc-active-rule-disable-all">Disable all</button>
      <span class="scan-rules-sep"></span>
      <button type="button" class="btn sm" id="sc-active-rule-reset" title="Restore all active rules to enabled, DEFAULT strength and DEFAULT threshold">Reset defaults</button>
      <label class="inline scan-rules-setall"><span class="muted small">Set all strengths</span> <select id="sc-active-set-strength" title="Apply one attack strength to every active rule"><option value="">Choose a level…</option>${SC_RULE_STRENGTHS.map((v) => `<option value="${v}">${v}</option>`).join("")}</select></label>
      <span class="scan-rules-sep"></span>
      <button type="button" class="btn sm" id="sc-active-rule-refresh" title="Reload the rule policy from the project">Refresh</button>
    </div>
    ${scRuleTableHtml("active", pol.active || [])}
    <div class="scan-rules-foot muted small">Strength and threshold are stored with the project. An active scan whose selected rules are all disabled finishes with 0 requests and 0 issues.</div>
  </div>`;
  bindScanRuleTable("active");
  scApplyRuleFilter("active");
}

// ===========================================================================
// THEME + QUICK SEARCH / COMMAND PALETTE
// ===========================================================================
function storedTheme() {
  try { const t = localStorage.getItem("dkproxy.theme"); return ["light", "dark", "system"].includes(t) ? t : "light"; } catch (_) { return "light"; }
}
function effectiveTheme(t) {
  if (t === "system") { try { return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"; } catch (_) { return "light"; } }
  return t === "dark" ? "dark" : "light";
}
function applyTheme(t, persist = true) {
  state.theme = ["light", "dark", "system"].includes(t) ? t : "light";
  const eff = effectiveTheme(state.theme);
  document.documentElement.dataset.theme = eff;
  if (persist) { try { localStorage.setItem("dkproxy.theme", state.theme); } catch (_) {} }
  const btn = $("#theme-btn");
  if (btn) { btn.title = `Theme: ${state.theme} (${eff}) — click to cycle light / dark / system`; btn.textContent = eff === "dark" ? "☀" : "◐"; }
  const sel = $("#set-theme");
  if (sel) sel.value = state.theme;
  const dsel = $("#set-display-theme");
  if (dsel) dsel.value = state.theme;
}
function cycleTheme() {
  const order = ["light", "dark", "system"];
  const i = order.indexOf(state.theme || "light");
  applyTheme(order[(i + 1) % order.length]);
  toast(`Theme: ${state.theme}`, "ok");
}
function initTheme() {
  applyTheme(storedTheme(), false);
  try { window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { if (state.theme === "system") applyTheme("system", false); }); } catch (_) {}
}

const QS_SCOPES = [["all", "All"], ["flows", "Flows"], ["repeater", "Repeater"], ["organizer", "Organizer"], ["attacks", "Saved attacks"], ["commands", "Commands"]];
const QS_TYPE_LABEL = { flow: "Flows", repeater: "Repeater tabs", organizer: "Organizer", attack: "Saved attacks", decode: "Decoder", command: "Commands" };
const QS_DECODE_LABELS = { jwt_decode: "JWT decode", base64_decode: "Base64 decode", base64url_decode: "Base64URL decode", hex_decode: "Hex decode", url_decode: "URL decode", html_decode: "HTML decode" };

function quickCommands() {
  const nav = (tab, setup) => () => { state.tab = tab; if (setup) setup(); renderTopbar(); renderView(); };
  return [
    { id: "go-dashboard", title: "Go to Dashboard", subtitle: "Project overview, tasks and cards", group: "Navigate", keywords: "dashboard tasks home", run: nav("dashboard") },
    { id: "go-intercept", title: "Go to Proxy → Intercept", subtitle: "Hold, edit and forward requests/responses", group: "Navigate", keywords: "proxy intercept pause forward drop", run: nav("proxy", () => { state.proxySub = "intercept"; }) },
    { id: "go-history", title: "Go to Proxy → HTTP history", subtitle: "Captured browser HTTP flows", group: "Navigate", keywords: "proxy http history flows", run: nav("proxy", () => { state.proxySub = "history"; }) },
    { id: "go-websockets", title: "Go to Proxy → WebSockets history", subtitle: "Captured WebSocket messages", group: "Navigate", keywords: "proxy websocket ws wss messages", run: nav("proxy", () => { state.proxySub = "websockets"; }) },
    { id: "go-matchreplace", title: "Go to Proxy → Match and replace", subtitle: "HTTP rewrite rules", group: "Navigate", keywords: "proxy match replace rewrite rules", run: nav("proxy", () => { state.proxySub = "matchreplace"; state.matchReplace.rules = null; }) },
    { id: "go-repeater", title: "Go to Repeater", subtitle: "Manual request tabs and groups", group: "Navigate", keywords: "repeater tabs send group", run: nav("repeater") },
    { id: "go-intruder", title: "Go to Intruder", subtitle: "Automated payload attacks", group: "Navigate", keywords: "intruder attack sniper payload", run: nav("intruder") },
    { id: "go-logger", title: "Go to Logger", subtitle: "All-tools traffic log", group: "Navigate", keywords: "logger traffic all tools", run: nav("logger") },
    { id: "go-organizer", title: "Go to Organizer", subtitle: "Saved flows, notes, statuses", group: "Navigate", keywords: "organizer inbox collections notes", run: nav("organizer") },
    { id: "go-target", title: "Go to Target site map", subtitle: "Hosts, URLs and scope", group: "Navigate", keywords: "target site map scope", run: nav("target", () => { state.target.sub = "sitemap"; state.target.selectedHost = ""; }) },
    { id: "go-issues", title: "Go to Issues", subtitle: "Triage findings under Target → Issues and export reports", group: "Navigate", keywords: "issues triage report scanner", run: nav("target", () => { state.target.sub = "issues"; state.scanner.sub = "issues"; }) },
    { id: "go-decoder", title: "Go to Decoder", subtitle: "Encode/decode/hash/JWT tools", group: "Navigate", keywords: "decoder base64 url hex jwt", run: nav("decoder") },
    { id: "go-comparer", title: "Go to Comparer", subtitle: "Diff texts or captured responses", group: "Navigate", keywords: "comparer diff compare", run: nav("comparer") },
    { id: "go-settings", title: "Go to Settings", subtitle: "Proxy, scope, CA, theme", group: "Navigate", keywords: "settings proxy scope ca theme", run: nav("settings", () => { state.settingsPage = "general"; }) },
    { id: "go-hotkeys", title: "Go to Settings → Hotkeys", subtitle: "Rebindable keyboard shortcuts", group: "Navigate", keywords: "hotkeys shortcuts keys keyboard bindings", run: () => openSettingsPage("hotkeys") },
    { id: "new-repeater", title: "New Repeater tab", subtitle: "Create and open a blank Repeater tab", group: "Actions", keywords: "new repeater tab create", run: async () => { await ensureRepeaterLoaded(); const t = newRepeaterTab(); state.repeater.tabs.push(t); state.repeater.activeId = t.id; state.tab = "repeater"; renderTopbar(); renderRepeaterView(); } },
    { id: "toggle-intercept", title: "Toggle request interception", subtitle: "Turn Proxy request interception on/off", group: "Actions", keywords: "intercept toggle pause proxy", run: async () => { if (!state.settings) await refreshSettings(); if (!state.settings) return; const next = clone(state.settings); next.interceptRequests = !next.interceptRequests; state.settings = await App.SaveSettings(next); toast(`Request interception ${next.interceptRequests ? "on" : "off"}`, "ok"); if (state.tab === "proxy" && state.proxySub === "intercept") renderInterceptView(); pollIntercepts(true).catch(() => {}); } },
    { id: "toggle-theme", title: "Toggle theme (light / dark / system)", subtitle: "Cycle the application appearance", group: "Actions", keywords: "theme light dark system appearance", run: async () => { cycleTheme(); } },
    { id: "run-passive", title: "Run passive scan", subtitle: "Analyse all captured flows (no network traffic)", group: "Actions", keywords: "scanner passive scan issues", run: async () => { const out = await App.RunPassiveScan(); await refreshHealth(); renderDock(); await loadScanRuns(); toast(`Passive scan: ${out.newIssues} new issue(s), ${out.totalIssues} total`, "ok"); if (state.tab === "scanner" && state.scanner.sub === "scan") { state.scanner.lastOutcome = { kind: "passive", newIssues: out.newIssues, totalIssues: out.totalIssues, flowsScanned: out.flowsScanned }; state.scanner.passiveBusy = false; renderScannerScan(); } } },
    { id: "save-bundle", title: "Save project file (.dk)…", subtitle: "Write a single-file .dk bundle of this project", group: "Actions", keywords: "project save bundle dk export file", run: async () => { try { const r = await App.SaveProjectBundleDialog(); toast(`Saved ${r.name} (${Math.max(1, Math.round((r.bytes || 0) / 1024))} KB)`, "ok"); } catch (e) { if (!/cancel/i.test(errorMsg(e))) toast(errorMsg(e), "error"); } } },
    { id: "open-bundle", title: "Open project file (.dk)…", subtitle: "Import a .dk project bundle and open it", group: "Actions", keywords: "project open bundle dk import file", run: async () => { await switchProject(() => App.OpenProjectBundleDialog(true), true); } },
    { id: "new-project", title: "Project menu (new / open / recent)", subtitle: "Switch or create a project", group: "Actions", keywords: "project new open recent folder", run: async () => { state.projectMenuOpen = true; try { state.projects = await App.GetProjects(); } catch (_) {} renderProjectMenu(); } },
  ];
}

function qsCommandsFiltered(q) {
  const s = String(q || "").toLowerCase();
  return quickCommands().filter((c) => !s || (`${c.title} ${c.subtitle} ${c.group} ${c.keywords}`.toLowerCase().includes(s)));
}

// Native application menu (File / Edit / View / Actions / Help) routes actions through the
// "dkproxy:menu" Wails event. "cmd:<id>" maps onto the same command implementations as the
// Command Palette, so behaviour stays in one place.
async function handleMenuAction(action) {
  if (!action) return;
  const a = String(action);
  if (a.startsWith("cmd:")) {
    const id = a.slice(4);
    const c = quickCommands().find((x) => x.id === id);
    if (!c) { toast("Unknown menu command: " + id, "error"); return; }
    Promise.resolve().then(() => c.run()).catch((e) => toast(errorMsg(e), "error"));
    return;
  }
  if (a === "ui:quicksearch") { qsOpen("all"); return; }
  if (a === "ui:palette") { qsOpen("commands"); return; }
  if (a === "ui:about") { await appAlert({ title: "About dkproxy", message: "dkproxy 0.2.0 — desktop interception workbench\n\nWails v3 + Go with an embedded WebView; own UI assets/text.\nExternal browser via proxy; no bundled Chromium.\n\nProxy · Repeater · Intruder · Logger · Organizer · Target · Scanner · Decoder · Comparer" }); return; }
  toast("Unknown menu action: " + a, "error");
}

function initNativeMenuBridge() {
  try { Events.On(NATIVE_MENU_EVENT, (ev) => { Promise.resolve(handleMenuAction(ev && ev.data)).catch((e) => toast(errorMsg(e), "error")); }); } catch (_) {}
  // Automation hook: emits the same backend event as a native menu click (used by the UI smoke).
  window.dkproxyMenuAction = (action) => App.DispatchMenuAction(String(action)).catch((e) => toast(errorMsg(e), "error"));
}

function qsOpen(mode = "all") {
  const qs = state.quickSearch;
  qs.open = true;
  qs.scope = mode === "commands" ? "commands" : "all";
  qs.query = "";
  qs.results = [];
  qs.selected = 0;
  qs.hint = "";
  qs.seq++;
  const root = $("#qs-root");
  if (!root) return;
  root.innerHTML = `<div class="qs-overlay" id="qs-overlay">
    <div class="qs-modal" role="dialog" aria-modal="true" aria-label="Quick Search">
      <div class="qs-head"><span class="qs-icon">⌕</span><input id="qs-input" type="text" autocomplete="off" spellcheck="false" placeholder="${mode === "commands" ? "Type a command…" : "Search flows, Repeater tabs, Organizer, saved attacks, commands…"}"><kbd>Esc</kbd></div>
      <div class="qs-scopes" id="qs-scopes">${QS_SCOPES.map(([v, l]) => `<button type="button" class="qs-scope ${qs.scope === v ? "active" : ""}" data-scope="${v}">${l}</button>`).join("")}<span class="spacer"></span><span class="qs-hint" id="qs-hint"></span></div>
      <div class="qs-results" id="qs-results"></div>
      <div class="qs-foot"><span>↑↓ navigate</span><span>Enter open</span><span>Esc close</span><span><kbd>Ctrl+K</kbd> Quick Search</span><span><kbd>Ctrl+Shift+K</kbd> Command Palette</span></div>
    </div>
  </div>`;
  overlayBind();
  const input = $("#qs-input");
  if (input) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
  runQuickSearch();
}

function overlayBind() {
  const overlay = $("#qs-overlay");
  if (!overlay) return;
  overlay.addEventListener("mousedown", (e) => { if (e.target === overlay) closeQuickSearch(); });
  const input = $("#qs-input");
  let timer = null;
  input.addEventListener("input", (e) => {
    state.quickSearch.query = e.target.value;
    clearTimeout(timer);
    timer = setTimeout(() => runQuickSearch(), 110);
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); closeQuickSearch(); return; }
    if (e.key === "ArrowDown") { e.preventDefault(); qsMove(1); return; }
    if (e.key === "ArrowUp") { e.preventDefault(); qsMove(-1); return; }
    if (e.key === "Enter") { e.preventDefault(); executeQuickSearchResult(state.quickSearch.selected); return; }
  });
  overlay.querySelectorAll(".qs-scope").forEach((b) => b.addEventListener("click", () => {
    state.quickSearch.scope = b.dataset.scope;
    overlay.querySelectorAll(".qs-scope").forEach((x) => x.classList.toggle("active", x === b));
    input.placeholder = state.quickSearch.scope === "commands" ? "Type a command…" : "Search flows, Repeater tabs, Organizer, saved attacks, commands…";
    runQuickSearch();
    input.focus();
  }));
}

function closeQuickSearch() {
  state.quickSearch.open = false;
  state.quickSearch.seq++;
  const root = $("#qs-root");
  if (root) root.innerHTML = "";
}

function qsMove(delta) {
  const qs = state.quickSearch;
  if (!qs.results.length) return;
  qs.selected = (qs.selected + delta + qs.results.length) % qs.results.length;
  renderQuickSearchResults();
  const el = document.querySelector(`#qs-results .qs-item[data-idx="${qs.selected}"]`);
  if (el) el.scrollIntoView({ block: "nearest" });
}

function renderQuickSearchResults() {
  const wrap = $("#qs-results");
  if (!wrap) return;
  const qs = state.quickSearch;
  const hint = $("#qs-hint");
  if (qs.loading && !qs.results.length) { if (hint) hint.textContent = "Searching…"; wrap.innerHTML = `<div class="qs-empty">Searching…</div>`; return; }
  if (!qs.results.length) {
    if (hint) hint.textContent = "";
    wrap.innerHTML = `<div class="qs-empty">No matches${qs.query ? ` for “${esc(qs.query)}”` : ""}. Try a URL fragment, method, tab name, organizer note, saved attack or command (e.g. <span class="mono">intercept</span>, <span class="mono">history</span>).</div>`;
    return;
  }
  if (hint) hint.textContent = `${qs.results.length} result(s)`;
  let html = "", lastType = "";
  qs.results.forEach((r, i) => {
    if (r.type !== lastType) { lastType = r.type; html += `<div class="qs-group">${esc(QS_TYPE_LABEL[r.type] || r.type)}</div>`; }
    html += `<button type="button" class="qs-item ${i === qs.selected ? "selected" : ""}" data-idx="${i}" title="${esc(r.title + " — " + (r.subtitle || ""))}">
      <span class="qs-kind">${esc(QS_TYPE_LABEL[r.type] || r.type)}</span>
      <span class="qs-main"><span class="qs-title">${esc(r.title)}</span><span class="qs-sub">${esc(r.subtitle || "")}</span></span>
      ${r.type === "command" ? `<span class="qs-enter">↵</span>` : ""}
    </button>`;
  });
  wrap.innerHTML = html;
  wrap.querySelectorAll(".qs-item").forEach((b) => {
    b.addEventListener("click", () => executeQuickSearchResult(Number(b.dataset.idx)));
    b.addEventListener("mousemove", () => {
      const idx = Number(b.dataset.idx);
      if (state.quickSearch.selected !== idx) { state.quickSearch.selected = idx; wrap.querySelectorAll(".qs-item").forEach((x) => x.classList.toggle("selected", Number(x.dataset.idx) === idx)); }
    });
  });
  const sel = wrap.querySelector(".qs-item.selected");
  if (sel) sel.scrollIntoView({ block: "nearest" });
}

async function runQuickSearch() {
  const qs = state.quickSearch;
  const seq = ++qs.seq;
  const q = qs.query.trim();
  const ql = q.toLowerCase();
  const scope = qs.scope;
  qs.loading = true;
  if (qs.results.length === 0) renderQuickSearchResults();
  const [flowsRes, tabsRes, orgRes, attacksRes, hintsRes] = await Promise.all([
    (scope === "all" || scope === "flows") ? App.GetFlows(q ? 80 : 8, 0, q).catch(() => ({ flows: [] })) : Promise.resolve({ flows: [] }),
    (scope === "all" || scope === "repeater") ? App.ListRepeaterTabs().catch(() => []) : Promise.resolve([]),
    (scope === "all" || scope === "organizer") ? App.GetOrganizerItems("", "", q).catch(() => []) : Promise.resolve([]),
    (scope === "all" || scope === "attacks") ? App.GetIntruderAttacks().catch(() => []) : Promise.resolve([]),
    (q && (scope === "all" || scope === "flows")) ? App.DecoderHints(q).catch(() => []) : Promise.resolve([]),
  ]);
  if (seq !== qs.seq || !qs.open) return;
  const flows = (flowsRes && flowsRes.flows) || [];
  const tabs = (tabsRes || []).filter((t) => !ql || `${t.title || ""} ${t.group || ""} ${t.request && t.request.host || ""} ${t.request && t.request.path || ""}`.toLowerCase().includes(ql)).slice(0, 20);
  const orgs = (orgRes || []).filter((it) => !ql || `${it.note || ""} ${it.status || ""} ${it.collection || ""}`.toLowerCase().includes(ql)).slice(0, 20);
  const attacks = (attacksRes || []).filter((c) => !ql || `${c.name || ""} ${c.request && c.request.host || ""} ${c.request && c.request.path || ""} ${c.options && c.options.attackType || ""}`.toLowerCase().includes(ql)).slice(0, 20);
  const hints = (hintsRes || []).filter((h) => QS_DECODE_LABELS[h]);
  const cmds = (scope === "commands" || scope === "all") ? qsCommandsFiltered(q).slice(0, 30) : [];
  const results = [];
  for (const f of flows) {
    const path = f.path || "/";
    results.push({ type: "flow", flowId: f.id, source: f.source, title: `${String(f.method || "GET").toUpperCase()} ${path}`, subtitle: `#${f.id} · ${f.status || "—"} · ${f.host || ""} · ${f.source || "proxy"}` });
  }
  for (const t of tabs) results.push({ type: "repeater", id: t.id, title: t.title || "Repeater tab", subtitle: `Repeater · ${(t.request && t.request.method || "GET")} ${t.request && t.request.host || ""}${t.request && t.request.path || ""}${t.group ? " · group " + t.group : ""}` });
  for (const it of orgs) results.push({ type: "organizer", id: it.id, title: `${it.flow && it.flow.method ? String(it.flow.method).toUpperCase() : "Item"} ${it.flow && it.flow.path || "/"}`, subtitle: `Organizer #${it.id} · ${it.collection || "Inbox"} · ${it.status || "New"}${it.note ? " · " + it.note : ""}` });
  for (const c of attacks) results.push({ type: "attack", id: c.id, title: c.name || "Saved attack", subtitle: `Saved attack · ${c.options && c.options.attackType || ""} · ${c.request && c.request.host || ""}${c.request && c.request.path || ""}` });
  for (const h of hints) results.push({ type: "decode", op: h, title: "Decode as " + (QS_DECODE_LABELS[h] || h), subtitle: "Decoder suggestion for current query" });
  for (const c of cmds) results.push({ type: "command", cmd: c, title: c.title, subtitle: c.subtitle });
  qs.results = results;
  qs.selected = 0;
  qs.loading = false;
  renderQuickSearchResults();
}

async function openFlowFromSearch(res) {
  if (res.source === "proxy") {
    state.tab = "proxy"; state.proxySub = "history"; state.selectedFlowId = res.flowId; state.selectedFlow = null;
    renderTopbar(); renderProxyView();
  } else {
    state.tab = "logger"; state.logger.tool = ""; state.logger.method = ""; state.logger.hideNonGet = false; state.logger.query = ""; state.logger.selectedFlowId = res.flowId; state.logger.selectedFlow = null;
    renderTopbar(); renderLoggerView();
  }
}

async function executeQuickSearchResult(i) {
  const qs = state.quickSearch;
  const r = qs.results[i];
  if (!r) return;
  const query = qs.query.trim();
  closeQuickSearch();
  try {
    if (r.type === "flow") await openFlowFromSearch(r);
    else if (r.type === "command") await r.cmd.run();
    else if (r.type === "repeater") {
      await ensureRepeaterLoaded();
      const tab = state.repeater.tabs.find((t) => t.id === r.id);
      if (tab) { state.repeater.activeId = tab.id; state.tab = "repeater"; renderTopbar(); renderRepeaterView(); }
    } else if (r.type === "organizer") {
      state.organizer.collection = "__all__"; state.organizer.status = ""; state.organizer.query = ""; state.organizer.selectedId = r.id; state.organizer.selectedItem = null;
      state.tab = "organizer"; renderTopbar(); renderOrganizerView();
    } else if (r.type === "attack") {
      await ensureIntruderMeta();
      const cfg = (state.intruder.savedAttacks || []).find((c) => c.id === r.id);
      if (cfg) { applyIntruderConfig(cfg); state.intruder.selectedAttackId = cfg.id; state.tab = "intruder"; renderTopbar(); renderIntruderView(); toast(`Loaded attack “${cfg.name}”`, "ok"); }
    } else if (r.type === "decode") {
      state.decoder.input = query; state.decoder.op = r.op; state.decoder.output = ""; state.decoder.error = ""; state.decoder.hints = [];
      state.tab = "decoder"; renderTopbar(); renderDecoderView();
    }
  } catch (e) { toast(errorMsg(e), "error"); }
}


// ===========================================================================
// AGENTS — MCP server for local AI tools (pure Go; Open Suite Agents tab)
// ===========================================================================
function agentsEnsureState() {
  const ag = state.agents;
  if (!ag.state) ag.state = { agents: [], calls: [], totalCalls: 0, allPaused: false, running: false, addr: "", port: 9333, error: "", newToken: "", newAgentName: "", tools: [], protocol: "mcp-jsonrpc-2.0", bind: "127.0.0.1", lanAddrs: [] };
  return ag.state;
}

async function refreshAgents() {
  const ag = state.agents;
  try {
    const st = await App.GetAgentsState();
    if (st && st.error) { ag.error = st.error; }
    else {
      ag.error = "";
      const keepToken = ag.newToken; const keepName = ag.newAgentName;
      ag.state = Object.assign(agentsEnsureState(), st);
      ag.state.newToken = keepToken; ag.state.newAgentName = keepName;
      ag.approvalSig = (st.approvals || []).map((x) => x.id + ":" + x.status).join(",");
    }
  } catch (e) { ag.error = errorMsg(e); }
  ag.loaded = true;
  if (state.tab === "agents") renderAgentsBody();
}

function renderAgentsView() {
  const view = $("#view");
  if (!view) return;
  const ag = state.agents;
  view.innerHTML = `<div class="agents-wrap" id="agents-wrap">
    <div class="agents-head">
      <div><h1>Agents</h1><p class="agents-lead">Let AI tools on this computer — or other machines on your network — such as Claude Code and Codex, work with dkproxy through its MCP server.</p></div>
    </div>
    <div id="agents-body"></div>
  </div>`;
  if (!ag.loaded) { renderAgentsBody(); refreshAgents(); } else { renderAgentsBody(); refreshAgents(); }
}

function agentsSelected() {
  const ag = state.agents; const st = agentsEnsureState();
  let sel = (st.agents || []).find((a) => a.id === ag.selectedId);
  if (!sel && st.agents && st.agents.length) { sel = st.agents[0]; ag.selectedId = sel.id; }
  return sel || null;
}

function renderAgentsBody() {
  const root = $("#agents-body");
  if (!root) return;
  const ag = state.agents; const st = agentsEnsureState();
  if (ag.error) { root.innerHTML = `<div class="callout error">${esc(ag.error)}</div>`; return; }
  if (!ag.loaded) { root.innerHTML = `<div class="dash-tab-loading"><span class="sw-spinner"></span>Loading agents…</div>`; return; }
  const agents = st.agents || [];
  const sel = agentsSelected();
  const serverOn = !!st.running;
  const agentBind = st.bind === "0.0.0.0" ? "0.0.0.0" : "127.0.0.1";
  const agentAllIfaces = agentBind === "0.0.0.0";
  const agentLan = Array.isArray(st.lanAddrs) ? st.lanAddrs : [];
  const agentLanFirst = agentLan[0] || "";
  const serverAddr = serverOn ? (agentAllIfaces ? (agentLanFirst || `0.0.0.0:${st.port || 9333}`) : st.addr) : `127.0.0.1:${st.port || 9333}`;
  const bindSelect = `<label class="inline ag-bind-label" title="Listen only on this computer (localhost) or on all network interfaces (0.0.0.0) so other machines on your network can connect — each agent still needs its bearer token"><span class="muted small">Listen on</span> <select id="ag-bind" ${serverOn ? "disabled" : ""}><option value="127.0.0.1" ${agentAllIfaces ? "" : "selected"}>localhost (127.0.0.1)</option><option value="0.0.0.0" ${agentAllIfaces ? "selected" : ""}>all interfaces (0.0.0.0) — network</option></select></label>`;
  const serverStateHtml = serverOn
    ? (agentAllIfaces
      ? `MCP server listening on all interfaces at <span class="mono">http://${esc(st.addr)}/mcp</span>${agentLanFirst ? ` — network URL <span class="mono">http://${esc(agentLanFirst)}/mcp</span>` : " — no LAN IPv4 address found"}`
      : `MCP server running at <span class="mono">http://${esc(st.addr)}/mcp</span>`)
    : "MCP server stopped";
  const header = `<div class="agents-bar">
      <div class="agents-server-state ${serverOn ? "on" : "off"}"><span class="dot ${serverOn ? "on" : "warn"}"></span>${serverStateHtml}</div>
      <label class="inline">Port <input type="number" id="ag-port" min="1" max="65535" value="${esc(String(st.port || 9333))}" style="width:74px" ${serverOn ? "disabled" : ""}></label>
      ${bindSelect}
      <button type="button" class="btn sm ${serverOn ? "" : "primary"}" id="ag-server-toggle">${serverOn ? "Stop server" : "Start server"}</button>
      <label class="inline ag-all"><input type="checkbox" id="ag-all-paused" ${st.allPaused ? "checked" : ""}> All agents paused</label>
    </div>`;
  if (!agents.length) {
    const form = ag.formOpen ? `<div class="agents-create">
        <label class="seq-field">Agent name <input type="text" id="ag-new-name" value="${esc(ag.newName || "")}" placeholder="e.g. Claude Code" maxlength="80" autocomplete="off"></label>
        <button type="button" class="btn primary" id="ag-create-submit">Create agent</button>
        <button type="button" class="btn" id="ag-create-cancel">Cancel</button>
      </div>` : "";
    const serverBar = `<div class="agents-bar agents-empty-server" id="agents-empty-server">
        <div class="agents-server-state ${serverOn ? "on" : "off"}"><span class="dot ${serverOn ? "on" : "warn"}"></span>${serverStateHtml}</div>
        <label class="inline">Port <input type="number" id="ag-port" min="1" max="65535" value="${esc(String(st.port || 9333))}" style="width:74px" ${serverOn ? "disabled" : ""}></label>
      ${bindSelect}
        <button type="button" class="btn sm ${serverOn ? "" : "primary"}" id="ag-server-toggle">${serverOn ? "Stop server" : "Start server"}</button>
        <label class="inline ag-all" title="Pause tool calls for every agent"><input type="checkbox" id="ag-all-paused" ${st.allPaused ? "checked" : ""} ${agents.length ? "" : "disabled"}> All agents paused</label>
      </div>`;
    root.innerHTML = `<div class="agents-empty-full" id="agents-empty-full">
      <div class="agents-empty-art" aria-hidden="true"><svg viewBox="0 0 132 104"><circle cx="66" cy="52" r="30" fill="#fff7ee" stroke="#f3c99c" stroke-width="1.6"/><circle cx="66" cy="52" r="16" fill="#e8872a" opacity=".92"/><path d="M60 46h12M60 52h12M60 58h8" stroke="#fff" stroke-width="2" stroke-linecap="round"/><circle cx="22" cy="26" r="9" fill="#fff" stroke="#d8c6b4" stroke-width="1.6"/><circle cx="110" cy="26" r="9" fill="#fff" stroke="#d8c6b4" stroke-width="1.6"/><circle cx="20" cy="80" r="7" fill="#fff" stroke="#d8c6b4" stroke-width="1.6"/><circle cx="112" cy="80" r="7" fill="#fff" stroke="#d8c6b4" stroke-width="1.6"/><path d="M30 31 L49 43 M102 31 L83 43 M27 76 L49 61 M105 76 L83 61" stroke="#e6d3c0" stroke-width="1.6" stroke-dasharray="3 3"/><circle cx="22" cy="26" r="3" fill="#e8872a"/><circle cx="110" cy="26" r="3" fill="#b0561c"/><circle cx="20" cy="80" r="2.4" fill="#b0561c"/><circle cx="112" cy="80" r="2.4" fill="#e8872a"/></svg></div>
      <h2>Agents</h2>
      <p>No agents yet. Create one to get a bearer token; then add this dkproxy MCP endpoint to Claude Code, Codex or any MCP client that supports streamable HTTP. Each agent has its own token, a pause switch and a record of every call it makes.</p>
      ${form}
      <div class="agents-empty-cta">
        <button type="button" class="btn primary" id="ag-connect-first" ${ag.formOpen ? "hidden" : ""}>Connect MCP agent</button>
        ${serverOn ? "" : `<span class="muted small" id="ag-cta-note">The MCP server is stopped — start it below so agents can connect.</span>`}
      </div>
      ${serverBar}
    </div>`;
    bindAgentsControls(header);
    const first = $("#ag-connect-first"); if (first) first.addEventListener("click", () => { ag.formOpen = true; ag.newName = ""; renderAgentsBody(); const inp = $("#ag-new-name"); if (inp) inp.focus(); });
    const cancel = $("#ag-create-cancel"); if (cancel) cancel.addEventListener("click", () => { ag.formOpen = false; renderAgentsBody(); });
    const submit = $("#ag-create-submit"); if (submit) submit.addEventListener("click", createAgentNow);
    const nameInp = $("#ag-new-name"); if (nameInp) nameInp.addEventListener("keydown", (e) => { if (e.key === "Enter") createAgentNow(); });
    return;
  }
  const tokenBanner = ag.newToken ? `<div class="agents-token" id="ag-token-banner"><div><b>New token for ${esc(ag.newAgentName || "agent")} — copy it now, it is shown only once:</b><div class="mono agents-token-val" id="ag-token-value">${esc(ag.newToken)}</div></div><button type="button" class="btn sm primary" id="ag-token-copy">Copy token</button><button type="button" class="btn sm" id="ag-token-dismiss">Dismiss</button></div>` : "";
  const approvals = st.approvals || [];
  const approvalsHtml = approvals.length ? `<div class="agents-approvals" id="ag-approvals"><div class="agents-approvals-head"><b>Pending tool-call approvals</b><span class="muted small">${approvals.length} waiting — the agent's request is blocked until you decide (30 s timeout)</span></div>${approvals.map((ap) => `<div class="agent-approval" data-approval-id="${ap.id}"><span class="badge">${esc(ap.agentName || ("agent #" + ap.agentId))}</span><code class="mono">${esc(ap.tool)}</code><span class="mono agent-approval-args" title="${esc(ap.args || "")}">${esc(ap.args || "")}</span><span class="muted small">${esc(fmtTime(ap.at))}</span><span class="spacer"></span><button type="button" class="btn sm primary ag-approval-approve" data-id="${ap.id}">Approve</button><button type="button" class="btn sm danger ag-approval-deny" data-id="${ap.id}">Deny</button></div>`).join("")}</div>` : "";
  const cards = agents.map((a) => `<div class="agent-card ${sel && sel.id === a.id ? "selected" : ""}" data-id="${a.id}" tabindex="0" role="button">
      <div class="agent-card-top"><b>${esc(a.name)}</b><span class="spacer"></span><label class="inline agents-pause" title="Kill switch for this agent: pause or resume its tool calls"><input type="checkbox" class="ag-pause-box" data-id="${a.id}" ${a.paused ? "checked" : ""}> Kill switch</label></div>
      <div class="agent-card-meta"><span class="mono">#${a.id}</span> · token ends <span class="mono">…${esc(a.tokenHint || "")}</span> · ${a.calls || 0} call(s)${a.lastCallAt ? ` · last ${esc(fmtTime(a.lastCallAt))}` : ""}</div>
      <div class="agent-card-actions"><button type="button" class="btn sm" data-ag-act="rotate" data-id="${a.id}" title="Issue a new token; the old token stops working">Rotate token</button><button type="button" class="btn sm danger" data-ag-act="delete" data-id="${a.id}">Delete</button></div>
    </div>`).join("");
  const allToolNames = (st.tools || []).map((t) => t.name);
  let detail = "";
  if (sel) {
    const restricted = Array.isArray(sel.tools) && sel.tools.length > 0;
    const allowedSet = new Set(restricted ? sel.tools : allToolNames);
    const connectSnippet = `{\n  "mcpServers": {\n    "dkproxy": {\n      "type": "http",\n      "url": "http://${serverAddr}/mcp",\n      "headers": { "Authorization": "Bearer ${ag.newToken || "<agent token>"}" }\n    }\n  }\n}`;
    const calls = (st.calls || []).filter((c) => c.agentId === sel.id);
    const callsHtml = calls.length ? `<div class="table-wrap agents-calls-wrap"><table class="data-table" id="ag-calls-table"><thead><tr><th>#</th><th>Time</th><th>Tool</th><th>Args</th><th>Result</th><th>ms</th></tr></thead><tbody>${calls.map((c) => `<tr><td class="num">${c.id}</td><td class="nowrap">${esc(fmtTime(c.at))}</td><td class="mono">${esc(c.tool)}</td><td class="mono ag-args" title="${esc(c.args || "")}">${esc(c.args || "")}</td><td><span class="badge ${c.ok ? "ok" : "err"}">${c.ok ? "ok" : "error"}</span>${c.error ? ` <span class="muted small" title="${esc(c.error)}">${esc(c.error.slice(0, 48))}</span>` : ""}</td><td class="num">${c.durationMs || 0}</td></tr>`).join("")}</tbody></table></div>` : `<div class="agents-calls-empty muted small">No calls yet from this agent. The next tool call will appear here.</div>`;
    detail = `<div class="agent-detail" id="agents-detail">
        <div class="agent-detail-head"><h3>${esc(sel.name)}</h3><span class="muted small">agent #${sel.id}</span><span class="spacer"></span><button type="button" class="btn sm" id="ag-clear-calls" data-id="${sel.id}">Clear calls</button></div>
        <div class="agent-detail-section"><h4>Connect</h4>
          <div class="agents-connect-row"><span class="muted small">MCP endpoint</span><code class="mono agents-endpoint">http://${esc(serverAddr)}/mcp</code>${serverOn ? "" : `<span class="muted small">— start the server to connect</span>`}</div>
          <div class="muted small">Authorization: <span class="mono">Bearer &lt;agent token&gt;</span> · ${sel.paused ? `<b>This agent is paused.</b>` : "Active"}${st.allPaused ? " · <b>all agents are paused</b>" : ""}${ag.newToken ? "" : " · rotate the token to get a fresh one (shown once)"}</div>
          <pre class="agents-snippet" id="ag-connect-snippet">${esc(connectSnippet)}</pre>
          <div class="agents-connect-actions"><button type="button" class="btn sm" id="ag-copy-snippet">Copy config snippet</button><button type="button" class="btn sm" id="ag-copy-curl">Copy curl test</button></div>
        </div>
        <div class="agent-detail-section" id="agent-tools-perm">
          <h4>Tool permissions <span class="muted small" id="ag-perm-summary">${restricted ? `${sel.tools.length} of ${allToolNames.length} allowed` : "all tools allowed"}</span></h4>
          <label class="inline"><input type="checkbox" id="ag-allow-all" ${restricted ? "" : "checked"}> Allow all tools (including future tools)</label>
          <div class="agent-tools" id="ag-tool-perms">${(st.tools || []).map((t) => `<label class="agent-tool ag-tool-perm"><input type="checkbox" class="ag-tool-cb" data-tool="${esc(t.name)}" ${allowedSet.has(t.name) ? "checked" : ""}><span><code class="mono">${esc(t.name)}</code><span class="muted small">${esc(t.description || "")}</span></span></label>`).join("")}</div>
          <div class="hint">Calls to a tool that is not allowed return an MCP error result ("not permitted for this agent") and are recorded as failed calls. Unrestricted agents may use every current and future tool.</div>
        </div>
        <div class="agent-detail-section" id="agent-approval-section">
          <h4>Approval prompts</h4>
          <label class="inline"><input type="checkbox" id="ag-approval" ${sel.approval ? "checked" : ""}> Ask before each tool call (approval prompt)</label>
          <div class="hint">When on, every MCP tools/call from this agent waits (up to 30 s) for you to Approve or Deny it here. Denied or timed-out calls return an MCP error result and are recorded as failed calls. Off by default.</div>
        </div>
        <div class="agent-detail-section"><h4>Call record <span class="muted small">${calls.length} shown · newest first</span></h4>${callsHtml}</div>
      </div>`;
  }
  root.innerHTML = header + tokenBanner + approvalsHtml + `<div class="agents-grid"><div class="agents-list">${cards}<div class="agents-add-row"><button type="button" class="btn sm" id="ag-add-open">+ Add agent</button></div></div>${detail}</div>`;
  bindAgentsControls(header);

  root.querySelectorAll(".agent-card").forEach((card) => {
    card.addEventListener("click", (e) => { if (e.target.closest("button, input, label")) return; ag.selectedId = Number(card.dataset.id); renderAgentsBody(); });
    card.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); ag.selectedId = Number(card.dataset.id); renderAgentsBody(); } });
  });
  root.querySelectorAll(".ag-pause-box").forEach((cb) => cb.addEventListener("change", async () => {
    try { const st2 = await App.SetAgentPaused(Number(cb.dataset.id), cb.checked); st.agents = st2.agents || []; ag.error = st2.error || ""; if (!ag.error) { ag.state = Object.assign(agentsEnsureState(), st2); ag.state.newToken = ag.newToken; ag.state.newAgentName = ag.newAgentName; } renderAgentsBody(); } catch (e) { toast(errorMsg(e), "error"); }
  }));
  root.querySelectorAll("button[data-ag-act]").forEach((b) => b.addEventListener("click", async (e) => {
    e.stopPropagation();
    const id = Number(b.dataset.id);
    const act = b.dataset.agAct;
    if (act === "delete") {
      if (!(await appConfirm({ title: "Delete agent", message: "Delete this agent and its call record?", okLabel: "Delete" }))) return;
      try { const st2 = await App.DeleteAgent(id); ag.state = Object.assign(agentsEnsureState(), st2); ag.error = st2.error || ""; if (ag.selectedId === id) ag.selectedId = 0; renderAgentsBody(); toast("Agent deleted"); } catch (err) { toast(errorMsg(err), "error"); }
    } else if (act === "rotate") {
      if (!(await appConfirm({ title: "Rotate agent token", message: "Rotate this agent's token? Its current token will stop working.", okLabel: "Rotate" }))) return;
      try { ag.newToken = ""; const st2 = await App.RotateAgentToken(id); ag.newToken = st2.newToken || ""; ag.newAgentName = st2.newAgentName || ""; ag.selectedId = id; ag.state = Object.assign(agentsEnsureState(), st2); ag.state.newToken = ag.newToken; ag.state.newAgentName = ag.newAgentName; ag.error = st2.error || ""; renderAgentsBody(); toast("Token rotated — copy it now", "ok"); } catch (err) { toast(errorMsg(err), "error"); }
    }
  }));
  const add = $("#ag-add-open"); if (add) add.addEventListener("click", () => { ag.formOpen = true; renderAgentsBody(); promptAgentName(); });
  const tokCopy = $("#ag-token-copy"); if (tokCopy) tokCopy.addEventListener("click", async () => { try { await navigator.clipboard.writeText(ag.newToken); toast("Agent token copied", "ok"); } catch (e) { toast("Clipboard unavailable", "error"); } });
  const tokDismiss = $("#ag-token-dismiss"); if (tokDismiss) tokDismiss.addEventListener("click", () => { ag.newToken = ""; ag.newAgentName = ""; if (ag.state) { ag.state.newToken = ""; ag.state.newAgentName = ""; } renderAgentsBody(); });
  const clearCalls = $("#ag-clear-calls"); if (clearCalls) clearCalls.addEventListener("click", async () => { try { const st2 = await App.ClearAgentCalls(Number(clearCalls.dataset.id)); ag.state = Object.assign(agentsEnsureState(), st2); ag.state.newToken = ag.newToken; ag.state.newAgentName = ag.newAgentName; renderAgentsBody(); toast("Call record cleared"); } catch (e) { toast(errorMsg(e), "error"); } });
  const snip = $("#ag-copy-snippet"); if (snip) snip.addEventListener("click", async () => { const el = $("#ag-connect-snippet"); try { await navigator.clipboard.writeText(el ? el.innerText : ""); toast("Config snippet copied", "ok"); } catch (e) { toast("Clipboard unavailable", "error"); } });
  const curlBtn = $("#ag-copy-curl"); if (curlBtn) curlBtn.addEventListener("click", async () => {
    const cmd = `curl -s http://${serverAddr}/mcp -H "Authorization: Bearer ${ag.newToken || "<agent token>"}" -H "Content-Type: application/json" -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"dkproxy_status","arguments":{}}}'`;
    try { await navigator.clipboard.writeText(cmd); toast("curl test copied", "ok"); } catch (e) { toast("Clipboard unavailable", "error"); }
  });
  const permBox = $("#agent-tools-perm");
  if (permBox && sel) {
    const applyTools = async (names) => {
      try {
        const st2 = await App.SetAgentTools(sel.id, names);
        if (st2.error) { toast(st2.error, "error"); return; }
        ag.state = Object.assign(agentsEnsureState(), st2);
        const cur = (st2.agents || []).find((x) => x.id === sel.id);
        if (cur) ag.selectedId = cur.id;
        ag.error = "";
        renderAgentsBody();
        toast("Tool permissions saved", "ok");
      } catch (e) { toast(errorMsg(e), "error"); }
    };
    const allowAll = $("#ag-allow-all");
    if (allowAll) allowAll.addEventListener("change", () => { applyTools(allowAll.checked ? [] : allToolNames); });
    root.querySelectorAll(".ag-tool-cb").forEach((cb) => cb.addEventListener("change", () => {
      const checked = Array.from(root.querySelectorAll(".ag-tool-cb")).filter((x) => x.checked).map((x) => x.dataset.tool);
      if (!checked.length) { cb.checked = true; toast("An agent needs at least one allowed tool — or tick “Allow all tools”", "error"); return; }
      applyTools(checked.length === allToolNames.length ? [] : checked);
    }));
  }
  const apv = $("#ag-approval");
  if (apv && sel) apv.addEventListener("change", async () => {
    try {
      const st2 = await App.SetAgentApproval(sel.id, apv.checked);
      if (st2.error) { toast(st2.error, "error"); return; }
      ag.state = Object.assign(agentsEnsureState(), st2);
      ag.error = "";
      renderAgentsBody();
      toast(apv.checked ? "Approval prompts on — tool calls wait for your decision" : "Approval prompts off — tool calls run immediately", "ok");
    } catch (e) { toast(errorMsg(e), "error"); }
  });
  root.querySelectorAll(".ag-approval-approve, .ag-approval-deny").forEach((b) => b.addEventListener("click", async () => {
    const apId = Number(b.dataset.id);
    const approve = b.classList.contains("ag-approval-approve");
    b.disabled = true;
    try {
      const st2 = await App.DecideAgentApproval(apId, approve);
      if (st2.error) { toast(st2.error, "error"); b.disabled = false; return; }
      ag.state = Object.assign(agentsEnsureState(), st2);
      ag.error = "";
      ag.approvalSig = (st2.approvals || []).map((x) => x.id + ":" + x.status).join(",");
      renderAgentsBody();
      toast(approve ? "Tool call approved" : "Tool call denied", "ok");
    } catch (e) { toast(errorMsg(e), "error"); b.disabled = false; }
  }));
}

function promptAgentName() {
  // After "+ Add agent" the create form replaces the empty-state CTA: show an inline prompt bar.
  const root = $("#agents-body"); if (!root) return;
  if ($("#ag-add-form")) return;
  const bar = document.createElement("div"); bar.id = "ag-add-form"; bar.className = "agents-create agents-create-inline";
  bar.innerHTML = `<label class="seq-field">Agent name <input type="text" id="ag-new-name" placeholder="e.g. Codex" maxlength="80" autocomplete="off"></label><button type="button" class="btn primary" id="ag-create-submit">Create agent</button><button type="button" class="btn" id="ag-create-cancel">Cancel</button>`;
  root.appendChild(bar);
  const inp = $("#ag-new-name"); if (inp) inp.focus();
  const cancel = $("#ag-create-cancel"); if (cancel) cancel.addEventListener("click", () => { bar.remove(); state.agents.formOpen = false; });
  const submit = $("#ag-create-submit"); if (submit) submit.addEventListener("click", createAgentNow);
  if (inp) inp.addEventListener("keydown", (e) => { if (e.key === "Enter") createAgentNow(); });
}

async function createAgentNow() {
  const ag = state.agents;
  const inp = $("#ag-new-name");
  const name = (inp && inp.value ? inp.value : "").trim();
  if (!name) { toast("Enter an agent name", "error"); if (inp) inp.focus(); return; }
  try {
    const st = await App.CreateAgent(name);
    if (st.error) { toast(st.error, "error"); return; }
    ag.newToken = st.newToken || ""; ag.newAgentName = st.newAgentName || name; ag.formOpen = false; ag.newName = "";
    ag.state = Object.assign(agentsEnsureState(), st); ag.state.newToken = ag.newToken; ag.state.newAgentName = ag.newAgentName;
    ag.selectedId = (st.agents && st.agents.length) ? st.agents[st.agents.length - 1].id : 0;
    renderAgentsBody();
    toast(`Agent “${name}” created — copy its token now`, "ok");
  } catch (e) { toast(errorMsg(e), "error"); }
}

function bindAgentsControls(header) {
  const ag = state.agents; const st = agentsEnsureState();
  const toggle = $("#ag-server-toggle");
  if (toggle) toggle.addEventListener("click", async () => {
    try {
      if (st.running) { const s = await App.StopAgentServer(); ag.state = Object.assign(agentsEnsureState(), s); ag.state.newToken = ag.newToken; ag.state.newAgentName = ag.newAgentName; ag.error = s.error || ""; renderAgentsBody(); toast("MCP server stopped"); }
      else {
        const port = parseInt(($("#ag-port") && $("#ag-port").value) || "9333", 10) || 9333;
        const bindHost = ($("#ag-bind") && $("#ag-bind").value) || "127.0.0.1";
        const s = await App.StartAgentServer(port, bindHost); ag.state = Object.assign(agentsEnsureState(), s); ag.state.newToken = ag.newToken; ag.state.newAgentName = ag.newAgentName; ag.error = s.error || ""; renderAgentsBody(); if (!s.error) { if (s.bind === "0.0.0.0") toast(`MCP server listening on all interfaces (0.0.0.0:${s.port}) — network URL http://${(s.lanAddrs && s.lanAddrs[0]) || s.addr}/mcp`, "ok"); else toast(`MCP server running at http://${s.addr}/mcp`, "ok"); } else toast(s.error, "error");
      }
    } catch (e) { toast(errorMsg(e), "error"); }
  });
  const all = $("#ag-all-paused");
  if (all) all.addEventListener("change", async () => {
    try { const s = await App.SetAllAgentsPaused(all.checked); ag.state = Object.assign(agentsEnsureState(), s); ag.state.newToken = ag.newToken; ag.state.newAgentName = ag.newAgentName; ag.error = s.error || ""; renderAgentsBody(); } catch (e) { toast(errorMsg(e), "error"); }
  });
}

// ===========================================================================
// EXTENSIONS — six tabs like Open Suite: Installed · Store · APIs ·
// Custom scan checks · Script library · Extensions settings (clone R3)
// ===========================================================================
function extensionsState() { return state.extensions; }
const EXT_TABS = [["installed", "Installed"], ["store", "Store"], ["apis", "APIs"], ["checks", "Custom scan checks"], ["scripts", "Script library"], ["settings", "Extensions settings"]];

function applyExtState(st) {
  const ex = state.extensions;
  if (!st) return;
  ex.items = st.items || []; ex.hooks = st.hooks || ex.hooks || []; ex.store = st.store || ex.store || [];
  ex.settings = st.settings || ex.settings || { defaultLanguage: "javascript", autoEnable: true };
  ex.error = st.error || ""; ex.nextStep = st.nextStep || ex.nextStep || "";
  if (ex.selectedId && !ex.items.some((i) => i.id === ex.selectedId) && !ex.editing) ex.selectedId = 0;
}

async function refreshExtensions() {
  const ex = state.extensions;
  try { applyExtState(await App.GetExtensionsState()); }
  catch (e) { ex.error = errorMsg(e); }
  ex.loaded = true;
  if (state.tab === "extensions") renderExtensionsBody();
}

function renderExtensionsView() {
  const view = $("#view");
  if (!view) return;
  const ex = state.extensions;
  view.innerHTML = `<div class="ext-wrap" id="ext-wrap">
    <div class="ext-head"><div><h1>Extensions</h1><p class="ext-lead">Scripts, custom scan checks and templates for this project — pure Go + Wails (Open Suite's Java jar extensions cannot load here).</p></div><span class="muted small ext-head-note">6 tabs · script &amp; check library</span></div>
    <div class="subbar ext-subbar" id="ext-tabs">${EXT_TABS.map(([id, label]) => `<button type="button" class="subtab ${((ex.tab || "installed") === id) ? "active" : ""}" data-exttab="${id}">${label}</button>`).join("")}</div>
    <div id="ext-body"></div>
  </div>`;
  view.querySelectorAll("#ext-tabs .subtab").forEach((b) => b.addEventListener("click", () => {
    ex.tab = b.dataset.exttab; ex.editing = null; ex.isNew = false; ex.error = ""; ex.search = ""; renderExtensionsBody();
  }));
  renderExtensionsBody();
  refreshExtensions();
}

function extMarkTab(tab) {
  document.querySelectorAll("#ext-tabs .subtab").forEach((b) => b.classList.toggle("active", b.dataset.exttab === tab));
}

function extKindBadge(k) { return `<span class="badge ext-kind ext-kind-${esc(k || "script")}">${esc(k || "script")}</span>`; }

function renderExtensionsBody() {
  const root = $("#ext-body");
  if (!root) return;
  const ex = state.extensions;
  const tab = ex.tab || "installed";
  extMarkTab(tab);
  if (!ex.loaded) { root.innerHTML = `<div class="dash-tab-loading"><span class="sw-spinner"></span>Loading extensions…</div>`; return; }
  if (tab === "store") return renderExtStoreTab(root);
  if (tab === "apis") return renderExtApisTab(root);
  if (tab === "settings") return renderExtSettingsTab(root);
  return renderExtLibraryTab(root, tab);
}

function renderExtLibraryTab(root, scope) {
  const ex = state.extensions;
  const items = ex.items || [];
  const scopeItems = scope === "checks" ? items.filter((i) => i.kind === "check") : scope === "scripts" ? items.filter((i) => i.kind !== "check") : items;
  const meta = scope === "checks"
    ? { title: "Custom scan checks", blurb: "Extend the scanner with your own checks. A JSON rule (language json) or a JavaScript check (language javascript) inspects each captured response during passive scans and reports issues. JavaScript runs in a sandbox with a 2 s and 256 MiB cap; what it logged and where it failed appear under Output | Errors. Go entries stay as stored outlines. Enabled checks run on the next Run passive scan — see the JSON rule format below.", newLabel: "+ New check", newKind: "check", empty: "No custom scan checks yet. Create one or install a check from the Store." }
    : scope === "scripts"
      ? { title: "Script library", blurb: "Small scripts and templates that a tool can run to do a job: a filter, a custom action, a column or a scan check. The library keeps them in one place, ready for the tools that will take them.", newLabel: "+ New script", newKind: "script", empty: "No scripts or templates yet. Create one or install one from the Store." }
      : { title: "Installed", blurb: "Everything in this project's extension library — scripts, custom scan checks and templates. Enable, edit or remove entries here; install more from the Store tab.", newLabel: "+ New entry", newKind: "script", empty: "No library entries yet. Add a script, a custom-scan-check definition or a template, or install one from the Store." };
  const ed = ex.editing;
  const extQ = String(ex.search || "").trim().toLowerCase();
  const shown = extQ ? scopeItems.filter((i) => [i.name, i.description, i.language, i.kind, i.body].join(" ").toLowerCase().includes(extQ)) : scopeItems;
  const selItem = ed || scopeItems.find((i) => i.id === ex.selectedId) || null;
  const list = shown.length ? shown.map((i) => `<div class="ext-item ${selItem && selItem.id === i.id && !ex.isNew ? "selected" : ""}" data-id="${i.id}" tabindex="0" role="button">
        <div class="ext-item-top"><b>${esc(i.name)}</b><span class="spacer"></span>${extKindBadge(i.kind)}<span class="badge ${i.enabled ? "ok" : ""}">${i.enabled ? "enabled" : "disabled"}</span></div>
        <div class="ext-item-desc">${esc(i.description || "(no description)")}</div>
        <div class="ext-item-meta">${esc(i.language || "")} · updated ${esc(fmtTime(i.updatedAt))}${i.body ? ` · ${i.body.length} chars` : ""}</div>
      </div>`).join("") : `<div class="ext-empty"><strong>${extQ ? "No entries match" : scope === "installed" ? "No library entries yet" : scope === "checks" ? "No custom scan checks yet" : "No scripts yet"}</strong><span>${esc(extQ ? "Clear the search to see every entry in this library." : meta.empty)}</span></div>`;
  let panel = "";
  if (ed) {
    const isNew = !ed.id;
    panel = `<div class="ext-editor" id="ext-editor">
      <div class="ext-editor-head"><h3>${isNew ? `New ${scope === "checks" ? "scan check" : scope === "scripts" ? "script" : "library entry"}` : `Edit entry #${ed.id}`}</h3><span class="spacer"></span><button type="button" class="btn sm" id="ext-cancel">Cancel</button></div>
      <div class="ext-form-row"><label class="seq-field grow">Name <input type="text" id="ext-name" value="${esc(ed.name || "")}" placeholder="${scope === "checks" ? "e.g. Missing X-Flag header check" : "e.g. Auth header helper"}" maxlength="120" autocomplete="off"></label><label class="seq-field">Kind <select id="ext-kind">${["script", "check", "template"].map((k) => `<option ${ed.kind === k ? "selected" : ""}>${k}</option>`).join("")}</select></label><label class="seq-field">Language <select id="ext-language">${["javascript", "json", "go", "text"].map((k) => `<option ${ed.language === k ? "selected" : ""}>${k}</option>`).join("")}</select></label></div>
      <label class="seq-field">Description <input type="text" id="ext-desc" value="${esc(ed.description || "")}" placeholder="What is this entry for?" maxlength="300"></label>
      <label class="seq-field">Body <textarea id="ext-body-text" class="ext-textarea" spellcheck="false" placeholder="// paste your script, check definition or notes here…">${esc(ed.body || "")}</textarea></label>
      <div class="ext-actions"><button type="button" class="btn primary" id="ext-save">${isNew ? "Create entry" : "Save changes"}</button><button type="button" class="btn" id="ext-cancel-2">Cancel</button><span class="muted small">Stored in the project database; never sent anywhere.</span></div>
    </div>`;
  } else if (selItem) {
    panel = `<div class="ext-detail" id="ext-detail">
      <div class="ext-detail-head"><h3>${esc(selItem.name)}</h3>${extKindBadge(selItem.kind)}<span class="badge ${selItem.enabled ? "ok" : ""}">${selItem.enabled ? "enabled" : "disabled"}</span><span class="spacer"></span><button type="button" class="btn sm" id="ext-edit" data-id="${selItem.id}">Edit</button><button type="button" class="btn sm danger" id="ext-delete" data-id="${selItem.id}">Delete</button></div>
      <div class="ext-detail-meta">${esc(selItem.language || "")} · ${esc(selItem.description || "(no description)")} · created ${esc(fmtTime(selItem.createdAt))} · updated ${esc(fmtTime(selItem.updatedAt))}</div>
      <div class="ext-detail-row"><label class="inline"><input type="checkbox" id="ext-enable" data-id="${selItem.id}" ${selItem.enabled ? "checked" : ""}> Enabled</label><span class="muted small">Disabled entries stay in the library but are scheduled for nothing.</span></div>
      <pre class="ext-body-preview" id="ext-body-preview">${esc(selItem.body || "(empty body)")}</pre>
      <div class="ext-runs" id="ext-runs">
        <div class="ext-runs-head"><b>Run log</b>
          <button type="button" class="btn sm ext-run-tab${(state.extRunPane || "output") === "output" ? " active" : ""}" data-pane="output">Output</button>
          <button type="button" class="btn sm ext-run-tab${state.extRunPane === "errors" ? " active" : ""}" data-pane="errors">Errors<span class="ext-run-count" id="ext-runs-err-count"></span></button>
          <span class="spacer"></span>
          <button type="button" class="btn sm" id="ext-runs-refresh">Refresh</button>
          <button type="button" class="btn sm" id="ext-runs-clear">Clear log</button>
        </div>
        <pre class="ext-runs-pane" id="ext-runs-pane">Loading run log…</pre>
      </div>
    </div>`;
  } else {
    const hint = scope === "installed" ? ` Pick an entry to view or edit it, or create a new one.` : scope === "checks" ? ` Create a custom scan check to keep it with this project.` : ` Create a script or template to keep it with this project.`;
    panel = `<div class="ext-detail ext-detail-empty"><strong>Select an entry</strong><span>${hint}</span>${scope === "installed" ? `<span class="muted small">Looking for ready-made entries? Open the <b>Store</b> tab. Extension hook points are documented under <b>APIs</b>.</span>` : ""}</div>`;
  }
  root.innerHTML = `<div class="ext-toolbar"><button type="button" class="btn primary" id="ext-new">${meta.newLabel}</button><span class="muted small">${scopeItems.length} entr${scopeItems.length === 1 ? "y" : "ies"} · ${scopeItems.filter((i) => i.enabled).length} enabled${extQ ? ` · showing ${shown.length}` : ""}</span><span class="spacer"><label class="inline ext-search-wrap"><input type="text" id="ext-search" value="${esc(ex.search || "")}" placeholder="Search entries…" spellcheck="false" autocomplete="off" aria-label="Search extensions"></label></span><span class="ext-lib-title">${esc(meta.title)}</span></div>
    <p class="ext-lib-blurb">${esc(meta.blurb)}</p>
    ${scope === "checks" ? `<details class="ext-rule-help" id="ext-rule-help">
      <summary>JSON rule format <span class="muted small">— all conditions are ANDed; at least one is required</span></summary>
      <pre>{ "title": "CORS wildcard allows credentials", "severity": "medium", "confidence": "certain",
  "description": "…", "remediation": "…",
  "match": { "status": [200],
             "responseHeaderContains": { "access-control-allow-origin": "*" },
             "bodyContains": "token" } }</pre>
      <div class="muted small">Match keys: status, method, urlContains, requestHeaderPresent, requestHeaderMissing, responseHeaderPresent, responseHeaderMissing, responseHeaderContains, responseHeaderEquals, contentTypeContains, bodyContains, bodyNotContains, bodyRegex. Severity: info / low / medium / high / critical · confidence: certain / firm / tentative. JSON checks run in passive scans. JavaScript checks run too, in a sandbox: report(title, severity, detail) raises an issue, log()/console.log() fills the Output pane, and a throw or a timeout is recorded in the Errors pane without stopping the scan. Go entries are stored outlines only.</div>
    </details>` : ""}
    ${ex.error ? `<div class="callout error" style="margin:0 0 8px">${esc(ex.error)}</div>` : ""}
    <div class="ext-grid"><div class="ext-list">${list}</div><div class="ext-right">${panel}</div></div>`;
  const on = (sel, fn) => { const el = $(sel); if (el) el.addEventListener("click", fn); };
  // R78 C1 (P1-15): the run log behind Output | Errors. Loaded once per render, then repainted when
  // the tab changes; the Errors tab lists failures across EVERY check so one bad script cannot hide
  // behind another entry's selection.
  if ($("#ext-runs-pane")) {
    const paintRuns = () => {
      const pane = $("#ext-runs-pane");
      if (!pane) return;
      const mine = (state.extensionRuns || []).filter((r) => r.extensionId === Number(ex.selectedId || 0));
      const all = state.extensionRuns || [];
      const bad = all.filter((r) => (r.errors || []).length);
      const cnt = $("#ext-runs-err-count");
      if (cnt) cnt.textContent = bad.length ? " (" + bad.length + ")" : "";
      const tab = state.extRunPane || "output";
      let lines = [];
      if (tab === "errors") {
        if (!bad.length) lines.push("No errors — every recorded run so far finished cleanly.");
        else for (const r of bad) for (const e of r.errors) lines.push(`${r.name || "check"} · #${r.flowId} ${r.url} — ${e}`);
      } else {
        for (const r of mine) {
          lines.push(`#${r.flowId} ${r.url} · ${r.ok ? "ok" : "failed"}${r.timedOut ? " · timed out" : ""} · ${r.durationMs} ms`);
          for (const o of r.output || []) lines.push("  " + o);
          for (const p of r.reports || []) lines.push("  reported " + p);
        }
        if (!mine.length) lines.push("No runs yet for this entry — run a passive scan (Quick commands → Run passive scan) and its output lands here.");
      }
      const head = mine.length
        ? `${mine.length} run(s) for this entry · ${bad.length} run(s) with errors in total · newest first`
        : `${bad.length} run(s) with errors in total`;
      pane.textContent = head + "\n\n" + lines.join("\n");
    };
    const loadRuns = async () => {
      try { state.extensionRuns = await App.ExtensionRuns(100); } catch (_) { state.extensionRuns = []; }
      paintRuns();
    };
    root.querySelectorAll(".ext-run-tab").forEach((b) => b.addEventListener("click", () => {
      state.extRunPane = b.dataset.pane;
      root.querySelectorAll(".ext-run-tab").forEach((x) => x.classList.toggle("active", x === b));
      paintRuns();
    }));
    const rf = $("#ext-runs-refresh"); if (rf) rf.addEventListener("click", () => { loadRuns(); });
    const cl = $("#ext-runs-clear"); if (cl) cl.addEventListener("click", async () => {
      try { await App.ClearExtensionRuns(); await loadRuns(); toast("Run log cleared", "ok"); } catch (e) { toast(errorMsg(e), "error"); }
    });
    paintRuns();
    loadRuns();
  }
  const extSearch = $("#ext-search");
  if (extSearch) extSearch.addEventListener("input", () => { ex.search = extSearch.value; renderExtensionsBody(); const n = $("#ext-search"); if (n) { n.focus(); try { n.setSelectionRange(n.value.length, n.value.length); } catch (_) {} } });
  on("#ext-new", () => { ex.editing = { id: 0, name: "", kind: meta.newKind, language: (ex.settings && ex.settings.defaultLanguage) || "javascript", description: "", body: "", enabled: true }; ex.isNew = true; ex.error = ""; ex.selectedId = 0; renderExtensionsBody(); const inp = $("#ext-name"); if (inp) inp.focus(); });
  root.querySelectorAll(".ext-item").forEach((card) => {
    card.addEventListener("click", () => { ex.editing = null; ex.isNew = false; ex.selectedId = Number(card.dataset.id); renderExtensionsBody(); });
    card.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); ex.editing = null; ex.isNew = false; ex.selectedId = Number(card.dataset.id); renderExtensionsBody(); } });
  });
  on("#ext-edit", () => { const it = (ex.items || []).find((i) => i.id === Number(ex.selectedId)); if (it) { ex.editing = Object.assign({}, it); ex.isNew = false; renderExtensionsBody(); } });
  on("#ext-cancel", () => { ex.editing = null; ex.isNew = false; renderExtensionsBody(); });
  on("#ext-cancel-2", () => { ex.editing = null; ex.isNew = false; renderExtensionsBody(); });
  on("#ext-save", async () => {
    if (!ex.editing) return;
    const ed2 = Object.assign({}, ex.editing);
    ed2.name = ($("#ext-name") && $("#ext-name").value || "").trim();
    ed2.kind = ($("#ext-kind") && $("#ext-kind").value) || meta.newKind;
    ed2.language = ($("#ext-language") && $("#ext-language").value) || "javascript";
    ed2.description = ($("#ext-desc") && $("#ext-desc").value || "").trim();
    ed2.body = ($("#ext-body-text") && $("#ext-body-text").value) || "";
    ex.editing = ed2;
    if (!ed2.name) { toast("Name is required", "error"); return; }
    try {
      const st = await App.SaveExtension(ed2);
      applyExtState(st);
      if (st && st.error) { toast(st.error, "error"); renderExtensionsBody(); return; }
      ex.editing = null; ex.isNew = false;
      const match = ex.items.find((i) => i.name === ed2.name);
      if (match) ex.selectedId = match.id;
      renderExtensionsBody(); toast(ed2.id ? "Entry saved" : "Entry created", "ok");
    } catch (e) { toast(errorMsg(e), "error"); }
  });
  on("#ext-delete", async () => {
    const id = Number(ex.selectedId);
    if (!id || !(await appConfirm({ title: "Delete extension", message: "Delete this library entry?", okLabel: "Delete" }))) return;
    try { const st = await App.DeleteExtension(id); applyExtState(st); ex.selectedId = 0; ex.editing = null; ex.isNew = false; renderExtensionsBody(); toast("Entry deleted"); } catch (e) { toast(errorMsg(e), "error"); }
  });
  const en = $("#ext-enable");
  if (en) en.addEventListener("change", async () => {
    try { const st = await App.SetExtensionEnabled(Number(en.dataset.id), en.checked); applyExtState(st); renderExtensionsBody(); } catch (e) { toast(errorMsg(e), "error"); }
  });
}

function renderExtStoreTab(root) {
  const ex = state.extensions;
  const store = ex.store || [];
  const installed = store.filter((s) => s.installed).length;
  root.innerHTML = `<div class="ext-toolbar"><span class="muted small">${store.length} built-in templates · ${installed} installed · bundled with dkproxy, nothing is downloaded</span><span class="spacer"></span><button type="button" class="btn sm" id="ext-store-refresh">Refresh</button></div>
    ${ex.error ? `<div class="callout error" style="margin:0 0 8px">${esc(ex.error)}</div>` : ""}
    <div class="ext-store-grid" id="ext-store-grid">${store.map((s) => `<article class="ext-store-card" data-store-id="${esc(s.id)}">
        <div class="ext-store-top"><b>${esc(s.name)}</b><span class="spacer"></span>${extKindBadge(s.kind)}<span class="badge ${s.installed ? "ok" : ""}">${s.installed ? "Installed" : "Not installed"}</span></div>
        <div class="ext-store-desc">${esc(s.description)}</div>
        <div class="ext-store-meta">${esc(s.language)} · v${esc(s.version)} · ${esc(s.author)}</div>
        <div class="ext-store-actions">${s.installed ? `<span class="muted small">Already in your library — see Installed.</span>` : `<button type="button" class="btn sm primary ext-store-install" data-id="${esc(s.id)}">Install</button>`}<button type="button" class="btn sm ext-store-preview" data-id="${esc(s.id)}">Preview</button></div>
        <pre class="ext-store-body" id="ext-store-body-${esc(s.id)}" hidden>${esc(s.body)}</pre>
      </article>`).join("")}</div>`;
  root.querySelectorAll(".ext-store-preview").forEach((b) => b.addEventListener("click", () => {
    const pre = $("#ext-store-body-" + b.dataset.id); if (!pre) return; pre.hidden = !pre.hidden; b.textContent = pre.hidden ? "Preview" : "Hide preview";
  }));
  root.querySelectorAll(".ext-store-install").forEach((b) => b.addEventListener("click", async () => {
    try {
      const st = await App.InstallExtensionTemplate(b.dataset.id);
      applyExtState(st);
      if (st && st.error) { toast(st.error, "error"); renderExtensionsBody(); return; }
      const it = (st.items || []).find((i) => i.name === (st.store || []).find((s) => s.id === b.dataset.id)?.name);
      renderExtensionsBody(); toast("Installed — find it in the Installed tab" + (it ? ` (${it.enabled ? "enabled" : "disabled"})` : ""), "ok");
    } catch (e) { toast(errorMsg(e), "error"); }
  }));
  const rf = $("#ext-store-refresh"); if (rf) rf.addEventListener("click", async () => { await refreshExtensions(); toast("Store refreshed", "ok"); });
}

function renderExtApisTab(root) {
  const ex = state.extensions;
  const hooks = ex.hooks || [];
  root.innerHTML = `<div class="ext-apis-grid">
    <div class="ext-apis-doc"><h3>Extender APIs</h3><p class="muted small">The contract a dkproxy extension attaches to. One hook is available today (the project library); the traffic hooks are the planned compatibility points for Open Suite's <span class="mono">onRequest</span>, <span class="mono">onResponse</span>, <span class="mono">scanCheck</span> and <span class="mono">uiTab</span> APIs.</p>
      <ul class="os-list ext-api-list"><li><b>Library entry</b> — stored with the project, enabled/disabled, edited and deleted in Installed / Script library / Custom scan checks.</li><li><b>onRequest / onResponse</b> — planned: inspect or rewrite traffic before it is sent or stored.</li><li><b>scanCheck</b> — planned: custom checks attached to Scanner's passive rules.</li><li><b>uiTab</b> — planned: build-time Go plugins contributing a tab.</li></ul>
      <p class="muted small">${esc(ex.nextStep || "")}</p></div>
    <div class="ext-hooks" id="ext-hooks"><h3>Extension points</h3>${hooks.map((h) => `<div class="ext-hook"><div class="ext-hook-top"><code class="mono">${esc(h.name)}</code><span class="badge ${h.status === "available" ? "ok" : ""}">${esc(h.status)}</span></div><div class="ext-hook-stage">${esc(h.stage)}</div><div class="muted small">${esc(h.description)}</div></div>`).join("")}</div>
  </div>`;
}

function renderExtSettingsTab(root) {
  const ex = state.extensions;
  const s = ex.settings || { defaultLanguage: "javascript", autoEnable: true };
  root.innerHTML = `<div class="ext-settings-card" id="ext-settings-card">
    <h3>Extensions settings</h3>
    <p class="muted small">Defaults for new library entries and for templates installed from the Store.</p>
    ${ex.error ? `<div class="callout error" style="margin:0 0 8px">${esc(ex.error)}</div>` : ""}
    <div class="ext-form-row"><label class="seq-field">Default language for new entries <select id="ext-set-language">${["javascript", "json", "go", "text"].map((k) => `<option ${s.defaultLanguage === k ? "selected" : ""}>${k}</option>`).join("")}</select></label></div>
    <label class="inline ext-set-check"><input type="checkbox" id="ext-set-autoenable" ${s.autoEnable ? "checked" : ""}> Enable new and installed entries automatically</label>
    <div class="ext-actions"><button type="button" class="btn primary" id="ext-set-save">Save settings</button></div>
    <div class="callout ext-runtime-note"><b>Runtime:</b> dkproxy is a pure Go + Wails build, so Open Suite's Java, Python and Ruby extension runtimes and Java jar loading are not available here. Entries in this library are stored definitions; executing them through the onRequest / onResponse / scanCheck hooks is planned.</div>
  </div>`;
  const save = $("#ext-set-save");
  if (save) save.addEventListener("click", async () => {
    const lang = $("#ext-set-language") ? $("#ext-set-language").value : "javascript";
    const auto = !!($("#ext-set-autoenable") && $("#ext-set-autoenable").checked);
    try {
      const st = await App.SaveExtensionSettings(lang, auto);
      applyExtState(st);
      if (st && st.error) { toast(st.error, "error"); renderExtensionsBody(); return; }
      renderExtensionsBody(); toast("Extension settings saved", "ok");
    } catch (e) { toast(errorMsg(e), "error"); }
  });
}

// ===========================================================================
// SETTINGS
// ===========================================================================
// ===========================================================================
// SETTINGS — Burp-style grouped settings workspace (R48):
//   Tools: Proxy · Repeater · Intruder
//   Network: Connections · DNS · TLS · HTTP
//   User interface: Appearance · Hotkeys
//   Project: Certificate authority · Project
// ===========================================================================
const SETTINGS_NAV = [
  { label: "Tools", items: [["proxy", "Proxy"], ["repeater-tools", "Repeater"], ["intruder-tools", "Intruder"], ["tools-comparer", "Comparer"], ["tools-sequencer", "Sequencer"]] },
  { label: "Network", items: [["network-connections", "Connections"], ["network-dns", "DNS"], ["network-tls", "TLS"], ["network-http", "HTTP"]] },
  { label: "User interface", items: [["general", "Appearance"], ["display", "Display"], ["message-editor", "Message editor"], ["hotkeys", "Hotkeys"], ["performance", "Performance"]] },
  { label: "Project", items: [["project-scope", "Scope"], ["project-logging", "Logging"], ["ca", "Certificate authority"], ["project", "Project"], ["project-backup", "Automatic backup"], ["manage-settings", "Save / load settings"]] },
];
function settingsNavHas(page) { return SETTINGS_NAV.some((g) => g.items.some((it) => it[0] === page)); }
function settingsSideNavHtml(page) {
  const active = settingsNavHas(page) ? page : "general";
  return SETTINGS_NAV.map((g) => `<div class="settings-group">${esc(g.label)}</div>` + g.items.map(([id, label]) => `<div class="snav ${id === active ? "active" : ""}" data-settings-page="${id}" role="tab" tabindex="0" aria-selected="${id === active}">${esc(label)}</div>`).join("")).join("");
}
function openSettingsPage(page) {
  const want = settingsNavHas(page) ? page : "general";
  if (state.tab !== "settings") switchTab("settings");
  state.settingsPage = want;
  if (state.tab === "settings") { renderView(); renderShellMenu(); }
  return true;
}
function settingsCrumb(crumb) { return `<div class="settings-crumb">${esc(crumb)}</div>`; }
function settingsSaveBar() {
  return `<div class="settings-actions"><button type="button" class="btn primary" id="btn-save-settings">Save settings</button><span class="muted small" id="settings-save-status">${esc(state.settingsSaveStatus || "")}</span></div>`;
}
function settingsProxyRuleRow(r) {
  const d = r || {};
  return `<tr data-id="${d.id || 0}">
    <td><input type="checkbox" class="np-enabled" ${d.enabled !== false ? "checked" : ""} title="Enable rule"></td>
    <td><input type="text" class="np-dest" value="${esc(d.destinationHost || "*")}" placeholder="* (all hosts)" spellcheck="false" style="width:120px"></td>
    <td><input type="text" class="np-host" value="${esc(d.proxyHost || "")}" placeholder="127.0.0.1" spellcheck="false" style="width:120px"></td>
    <td><input type="number" class="np-port" value="${d.proxyPort || 8080}" min="1" max="65535" style="width:68px"></td>
    <td><input type="text" class="np-user" value="${esc(d.username || "")}" placeholder="(optional)" spellcheck="false" autocomplete="off" style="width:84px"></td>
    <td><input type="password" class="np-pass" value="${esc(d.password || "")}" placeholder="(optional)" autocomplete="new-password" style="width:84px"></td>
    <td><input type="text" class="np-desc" value="${esc(d.description || "")}" placeholder="description" spellcheck="false" style="width:120px"></td>
    <td><button type="button" class="btn sm np-remove" title="Remove this upstream proxy rule">Remove</button></td>
  </tr>`;
}
function settingsDnsRow(r) {
  const d = r || {};
  return `<tr>
    <td><input type="text" class="nd-hostname" value="${esc(d.hostname || "")}" placeholder="example.test or *.example.test" spellcheck="false" style="width:220px"></td>
    <td><input type="text" class="nd-ip" value="${esc(d.ip || "")}" placeholder="127.0.0.1" spellcheck="false" style="width:150px"></td>
    <td><button type="button" class="btn sm nd-remove" title="Remove this DNS override">Remove</button></td>
  </tr>`;
}
function settingsPageHtml(page, s) {
  const p = page || "general";
  const theme = state.theme || "light";
  const sel = (v, w) => (String(v || "") === String(w) ? "selected" : "");
  if (p === "general") {
    return `<h2>Appearance</h2>
      <p class="desc">User-interface preferences saved for this user in the app (not the project). Theme changes apply immediately; the light theme matches the provided screenshots.</p>
      ${settingsCrumb("User interface › Appearance")}
      <h3>Theme</h3>
      <div class="field"><label>Theme</label><select id="set-theme"><option value="light" ${sel(theme, "light")}>Light</option><option value="dark" ${sel(theme, "dark")}>Dark</option><option value="system" ${sel(theme, "system")}>Follow OS</option></select><span class="muted small">Light is the default orange-accent workbench theme; Dark is a comfortable inversion; Follow OS tracks the system colour scheme.</span></div>
      <h3>Layout</h3>
      <p class="desc">Tool tabs run across the top (Dashboard → Settings); each tool's own tabs and toolbars sit beneath. Repeater tab settings (group, follow redirects, cookie jar, SNI override, send-to, notes) live above the request/response editors. Right-click a request/response or anywhere in a Repeater tab for the request context menu.</p>
      ${settingsSaveBar()}`;
  }
  if (p === "proxy") {
    return `<h2>Proxy</h2>
      <p class="desc">Configure the dkproxy proxy listener, interception behaviour, logging and scope. Changes are saved to this project. External browsers can use this listener as their HTTP/HTTPS proxy; no bundled browser is included.</p>
      ${settingsCrumb("Tools › Proxy")}
      <h3>Proxy listeners</h3>
      <div class="field"><label>Interface host</label><input type="text" id="set-proxy-host" value="${esc(s.proxyHost || "127.0.0.1")}" style="width:160px"><span class="muted small">Keep loopback unless you really need LAN exposure.</span></div>
      <div class="field"><label>Port</label><input type="number" id="set-proxy-port" value="${s.proxyPort || 8080}" min="1" max="65535" style="width:88px"><span class="muted small">Saved changes to host/port restart the listener.</span></div>
      <h3>Request interception rules</h3>
      <div class="field"><label class="inline"><input type="checkbox" id="set-ic-req" ${s.interceptRequests ? "checked" : ""}> Intercept requests</label><span class="muted small">Hold matching requests for editing in Proxy → Intercept.</span></div>
      <div class="field"><label class="inline"><input type="checkbox" id="set-ic-resp" ${s.interceptResponses ? "checked" : ""}> Intercept responses</label></div>
      <div class="field"><label class="inline"><input type="checkbox" id="set-ic-scope" ${s.interceptInScopeOnly ? "checked" : ""}> Only intercept in-scope items</label></div>
      <p class="desc">Scope and logging live under <b>Project → Scope</b> and <b>Project → Logging</b>, matching Burp's Settings tree.</p>
      ${interceptRuleTablesHtml(s)}
      ${tlsPassThroughTablesHtml(s)}
      <h3>Response modification rules</h3>
      <p class="desc">Automatically rewrite HTML responses as they pass through the Proxy (Burp: Proxy → Response modification rules). Applied before response interception, so the intercepted and client-delivered response both carry the change; the modified flow is stored. All rules are off by default.</p>
      <div class="field"><label class="inline"><input type="checkbox" id="set-rm-unhide" ${s.respModUnhideFields ? "checked" : ""}> Unhide hidden form fields</label></div>
      <div class="field" style="margin-left:18px"><label class="inline"><input type="checkbox" id="set-rm-highlight" ${s.respModHighlightFields ? "checked" : ""}> Prominently highlight unhidden fields</label><span class="muted small">Only takes effect with "Unhide hidden form fields" (adds a yellow highlight style and a data-dk-unhidden marker).</span></div>
      <div class="field"><label class="inline"><input type="checkbox" id="set-rm-enable" ${s.respModEnableFields ? "checked" : ""}> Enable disabled form fields</label></div>
      <div class="field"><label class="inline"><input type="checkbox" id="set-rm-maxlength" ${s.respModRemoveMaxLength ? "checked" : ""}> Remove input field length limits (maxlength)</label></div>
      <div class="field"><label class="inline"><input type="checkbox" id="set-rm-jsvalidation" ${s.respModRemoveJSValidation ? "checked" : ""}> Remove JavaScript form validation (on* handlers on &lt;form&gt;)</label></div>
      <div class="field"><label class="inline"><input type="checkbox" id="set-rm-js" ${s.respModRemoveJS ? "checked" : ""}> Remove all JavaScript (&lt;script&gt; blocks, javascript: links, inline on* handlers)</label></div>
      <div class="field"><label class="inline"><input type="checkbox" id="set-rm-object" ${s.respModRemoveObject ? "checked" : ""}> Remove &lt;object&gt; tags</label></div>
      <div class="field"><label class="inline"><input type="checkbox" id="set-rm-https2http" ${s.respModHTTPS2HTTP ? "checked" : ""}> Convert HTTPS links to HTTP</label></div>
      <div class="field"><label class="inline"><input type="checkbox" id="set-rm-cookies" ${s.respModUnsecureCookies ? "checked" : ""}> Remove Secure flag from cookies (Set-Cookie)</label><span class="muted small">HTML transforms apply to text/html and application/xhtml+xml responses; the cookie rule applies to every response with Set-Cookie headers.</span></div>
      <h3>External browser setup</h3>
      <p class="desc">Configure your normal browser (or a dedicated browser profile) to use HTTP and HTTPS proxy <span class="mono">${esc(state.health.proxyAddr || "127.0.0.1:18080")}</span>. For HTTPS interception, install the dkproxy CA certificate (Project → Certificate authority). dkproxy does not bundle Chromium.</p>
      ${settingsSaveBar()}`;
  }
  if (p === "repeater-tools") {
    return `<h2>Repeater</h2>
      <p class="desc">Defaults applied to newly created Repeater tabs. Each tab can still override them in its Tab settings above the request/response editors.</p>
      ${settingsCrumb("Tools › Repeater")}
      <h3>New tab defaults</h3>
      <div class="field"><label>Redirects for new tabs</label><select id="set-repeater-redirect-mode"><option value="never" ${(s.repeaterRedirectMode || (s.repeaterFollowRedirects ? "always" : "never")) === "never" ? "selected" : ""}>Never</option><option value="onsite" ${s.repeaterRedirectMode === "onsite" ? "selected" : ""}>On-site only (same domain)</option><option value="inscope" ${s.repeaterRedirectMode === "inscope" ? "selected" : ""}>In-scope only (project scope)</option><option value="always" ${(s.repeaterRedirectMode || (s.repeaterFollowRedirects ? "always" : "never")) === "always" ? "selected" : ""}>Always</option></select><span class="muted small">Default redirect handling for new Repeater tabs (each tab can override it with its own Redirects selector). Burp-style: Never / On-site only (same domain) / In-scope only (project scope) / Always. When a 3xx is not auto-followed, a <b>Follow redirection</b> button appears in the Repeater toolbar to step through the redirect chain manually; cookies set in a redirect response are processed on the followed hop (Use cookie jar keeps them for later requests).</span></div>
      <div class="field"><label>Repeater tab setting defaults</label>
        <div class="rp-def-grid">
          <label class="inline"><input type="checkbox" id="set-rp-update-content-length" ${rpBool(s.repeaterUpdateContentLength, true) ? "checked" : ""} title="Recompute Content-Length from the request body (off sends the request's own Content-Length header verbatim over HTTP/1.1)"> Update Content-Length</label>
          <label class="inline"><input type="checkbox" id="set-rp-unpack-compressed" ${rpBool(s.repeaterUnpackCompressed, true) ? "checked" : ""} title="Decode gzip / deflate / br / zstd response bodies and drop Content-Encoding"> Unpack compressed responses</label>
          <label class="inline"><input type="checkbox" id="set-rp-process-cookies-redirects" ${rpBool(s.repeaterProcessCookiesInRedirects, true) ? "checked" : ""} title="Send a Set-Cookie from a 3xx hop on the next hop of the redirect chain"> Process cookies in redirects</label>
          <label class="inline"><input type="checkbox" id="set-rp-normalize-line-endings" ${rpBool(s.repeaterNormalizeLineEndings, true) ? "checked" : ""} title="Send an HTTP/1 body pasted with bare LF as CRLF"> Normalize HTTP/1 line endings</label>
          <label class="inline"><input type="checkbox" id="set-rp-http1-reuse" ${rpBool(s.repeaterHttp1ConnectionReuse, true) ? "checked" : ""} title="Reuse the HTTP/1 connection between Repeater sends (off closes it after each request)"> Enable HTTP/1 connection reuse</label>
          <label class="inline"><input type="checkbox" id="set-rp-http2-reuse" ${rpBool(s.repeaterHttp2ConnectionReuse, true) ? "checked" : ""} title="Reuse the HTTP/2 connection between Repeater sends (off closes it after each request)"> Enable HTTP/2 connection reuse</label>
        </div>
        <span class="muted small">These are Burp's <b>Repeater settings for this tab</b> defaults: every Repeater tab uses them until you change that tab's own settings in the Send ▾ menu (the tab then keeps its own set; <b>Restore global defaults</b> there puts it back on these).</span>
      </div>
      <div class="field"><label class="inline"><input type="checkbox" id="set-repeater-cookiejar" ${s.repeaterUseCookieJar ? "checked" : ""}> Use the project cookie jar by default</label><span class="muted small">Send/receive cookies with Repeater requests unless overridden per tab.</span></div>
      <p class="desc">The default HTTP protocol for new Repeater tabs is configured under <b>Network → HTTP</b>. Per-tab controls (Group, Group sends, Follow redirects, Use cookie jar, SNI override, Send to Intruder, Send to Comparer, Duplicate, Close others, Notes) render above the request/response panes; the Protocol selector stays in the Repeater toolbar.</p>
      ${settingsSaveBar()}`;
  }
  if (p === "intruder-tools") {
    return `<h2>Intruder</h2>
      <p class="desc">Defaults for newly created Intruder attack tabs. Existing tabs keep their own settings.</p>
      ${settingsCrumb("Tools › Intruder")}
      <h3>Attack defaults</h3>
      <div class="field"><label>Concurrency</label><input type="number" id="set-intruder-concurrency" value="${s.intruderConcurrency || 8}" min="1" max="64" style="width:84px"><span class="muted small">Number of parallel request workers for new attack tabs (1–64).</span></div>
      <div class="field"><label class="inline"><input type="checkbox" id="set-intruder-follow" ${s.intruderFollowRedirects ? "checked" : ""}> Follow redirects by default</label><span class="muted small">Follow 3xx redirects for Intruder attack requests unless overridden per tab.</span></div>
      <p class="desc">The default HTTP protocol for new Intruder attack tabs is configured under <b>Network → HTTP</b>. Per-tab protocol is selectable in the Intruder toolbar.</p>
      ${settingsSaveBar()}`;
  }
  if (p === "network-connections") {
    return `<h2>Network</h2>
      <p class="desc">Connections · timeouts and upstream proxy routing for all outgoing requests (Proxy upstream, Repeater, Intruder, Scanner, Crawler).</p>
      ${settingsCrumb("Network › Connections")}
      <h3>Timeouts</h3>
      <p class="desc">Timeouts in seconds for network tasks. Connect applies to new TCP connections; Normal applies to waiting for response headers.</p>
      <div class="field"><label>Connect timeout (s)</label><input type="number" id="set-connect-timeout" value="${s.connectTimeoutSec || 120}" min="1" max="600" style="width:88px"><span class="muted small">TCP connect timeout (default 120 s).</span></div>
      <div class="field"><label>Normal timeout (s)</label><input type="number" id="set-response-timeout" value="${s.responseTimeoutSec || 120}" min="1" max="600" style="width:88px"><span class="muted small">Response-header timeout for upstream requests (default 120 s).</span></div>
      <h3>Upstream proxy servers</h3>
      <p class="desc">Route outgoing requests through an upstream HTTP proxy instead of connecting directly. The first enabled rule whose destination host matches is used; use <span class="mono">*</span> (or leave empty) to send all traffic to one proxy. Rules apply to Proxy upstream, Repeater, Intruder, Scanner and Crawler sends. Bulk requests keep the Host of the destination; the proxy receives absolute-form requests. Basic credentials are sent as <span class="mono">Proxy-Authorization</span>.</p>
      <div class="table-wrap"><table class="data-table settings-table" id="net-proxy-rules"><thead><tr><th>Enabled</th><th>Destination host</th><th>Proxy host</th><th>Proxy port</th><th>Username</th><th>Password</th><th>Description</th><th></th></tr></thead><tbody>${(s.upstreamProxyRules || []).map(settingsProxyRuleRow).join("")}</tbody></table></div>
      <div class="settings-actions"><button type="button" class="btn sm" id="net-proxy-add">+ Add rule</button><span class="muted small">A rule with no proxy host or an invalid port is ignored on save. SOCKS proxies are not supported in this build.</span></div>
      ${settingsSaveBar()}`;
  }
  if (p === "network-dns") {
    return `<h2>Network</h2>
      <p class="desc">DNS · hostname resolution overrides for all outgoing requests.</p>
      ${settingsCrumb("Network › DNS")}
      <h3>Hostname resolution overrides</h3>
      <p class="desc">Map a hostname to an IP address for every outgoing connection (Proxy upstream, Repeater, Intruder, Scanner, Crawler). Exact hostnames and <span class="mono">*.suffix</span> wildcards are supported. TLS SNI, certificate checks and the <span class="mono">Host</span> header still use the original hostname, so virtual-host routing and SNI overrides keep working.</p>
      <div class="table-wrap"><table class="data-table settings-table" id="net-dns-rules"><thead><tr><th>Hostname</th><th>IP address</th><th></th></tr></thead><tbody>${(s.dnsOverrides || []).map(settingsDnsRow).join("")}</tbody></table></div>
      <div class="settings-actions"><button type="button" class="btn sm" id="net-dns-add">+ Add mapping</button><span class="muted small">Rows with an empty hostname or an invalid IP address are ignored on save.</span></div>
      ${settingsSaveBar()}`;
  }
  if (p === "network-tls") {
    const minV = s.tlsMinVersion === "1.3" ? "1.3" : "1.2";
    return `<h2>Network</h2>
      <p class="desc">TLS · upstream transport security for HTTPS targets.</p>
      ${settingsCrumb("Network › TLS")}
      <h3>TLS settings</h3>
      <div class="field"><label class="inline"><input type="checkbox" id="set-verify" ${s.verifyUpstream ? "checked" : ""}> Verify upstream TLS certificates</label><span class="muted small">Off by default (matches Burp-style testing against self-signed targets). When on, the system trust store is used and the certificate hostname must match the target host — or the Repeater tab's SNI override when set.</span></div>
      <div class="field"><label>Minimum TLS version</label><select id="set-tls-min"><option value="1.2" ${sel(minV, "1.2")}>TLS 1.2</option><option value="1.3" ${sel(minV, "1.3")}>TLS 1.3</option></select><span class="muted small">Applied to upstream HTTPS connections (Proxy upstream, Repeater, Intruder, Scanner, Crawler).</span></div>
      ${clientCertRulesHtml(s)}
      <p class="desc">Per-tab SNI override (Repeater → Tab settings) overrides the TLS SNI extension and certificate hostname without changing the TCP target.</p>
      ${settingsSaveBar()}`;
  }
  if (p === "network-http") {
    const dp = normalizeProtocol(s.httpDefaultProtocol || "auto");
    return `<h2>Network</h2>
      <p class="desc">HTTP · protocol defaults for interactive tools.</p>
      ${settingsCrumb("Network › HTTP")}
      <h3>HTTP protocol</h3>
      <div class="field"><label>Default protocol</label><select id="set-http-default-protocol"><option value="auto" ${sel(dp, "auto")}>Auto (ALPN HTTP/2 → HTTP/1.1)</option><option value="http1.1" ${sel(dp, "http1.1")}>HTTP/1.1</option><option value="http2" ${sel(dp, "http2")}>HTTP/2 (ALPN h2 / h2c prior knowledge)</option></select><span class="muted small">Default for new Repeater tabs and new Intruder attack tabs. Auto negotiates HTTP/2 via TLS ALPN and falls back to HTTP/1.1; HTTP/2 forces ALPN h2 over TLS or h2c prior knowledge for plaintext http:// targets; HTTP/1.1 forces HTTP/1.1.</span></div>
      <p class="desc">Every Repeater tab and Intruder attack tab has its own Protocol selector (Auto / HTTP/1.1 / HTTP/2) in its toolbar; editing the HTTP/2 or HTTP/1.1 token in the raw request line updates it too.</p>
      ${settingsSaveBar()}`;
  }
  if (p === "project-backup") {
    const mins = Number.isFinite(Number(s.autoBackupMinutes)) ? Number(s.autoBackupMinutes) : 0;
    return `<h2>Project</h2>
      <p class="desc">Automatic backups - periodic snapshots of this project's SQLite database (Burp: Settings -> Project -> Automatic backup).</p>
      ${settingsCrumb("Project > Automatic backup")}
      <h3>Automatic backup</h3>
      <div class="field"><label>Backup every</label><input type="number" id="set-auto-backup-min" min="0" max="1440" value="${mins}" style="width:72px"> <span class="muted small">minutes - 0 disables automatic backups (default). While the project is open a snapshot is written to the project's <span class="mono">backups/</span> folder using SQLite VACUUM INTO (a consistent single-file copy of flows, settings, tabs, attacks...).</span></div>
      <div class="field"><button type="button" class="btn" id="backup-now" title="Take a backup snapshot right now">Backup now</button><span class="muted small">Manual snapshot of the current project database.</span></div>
      <h3>Existing backups</h3>
      <div class="table-wrap"><table class="data-table" id="backup-table"><thead><tr><th>File</th><th>Size</th><th>Created</th><th></th></tr></thead><tbody id="backup-list"><tr><td colspan="4" class="muted small">Loading...</td></tr></tbody></table></div>
      <p class="desc">To restore a backup, close the project and replace the project's database file with the chosen backup <span class="mono">.db</span> (renamed to the project database file name in the project folder), then reopen the project.</p>
      ${settingsSaveBar()}`;
  }
  if (p === "project-scope") {
    return `<h2>Project</h2>
      <p class="desc">Scope · which in-scope URLs are used for interception filtering, logging and scanner targeting.</p>
      ${settingsCrumb("Project › Scope")}
      <h3>Scope</h3>
      <p class="desc">Glob patterns, one per line. Include rules: empty = everything in scope. Excluded URLs always match out of scope.</p>
      <div class="field" style="align-items:flex-start"><label>Include in scope</label><textarea id="set-scope-include" spellcheck="false" placeholder="https://*.example.com/*">${esc((s.scopeInclude || []).join("\n"))}</textarea></div>
      <div class="field" style="align-items:flex-start"><label>Exclude from scope</label><textarea id="set-scope-exclude" spellcheck="false" placeholder="https://*.example.com/logout*">${esc((s.scopeExclude || []).join("\n"))}</textarea></div>
      <p class="desc">"Only intercept in-scope items" is configured on <b>Tools → Proxy</b>. Scope changes apply to new traffic and to Proxy interception / Logger filtering.</p>
      ${settingsSaveBar()}`;
  }
  if (p === "project-logging") {
    return `<h2>Project</h2>
      <p class="desc">Logging · which traffic is captured and stored.</p>
      ${settingsCrumb("Project › Logging")}
      <h3>Logging</h3>
      <div class="field"><label class="inline"><input type="checkbox" id="set-logging" ${s.loggingEnabled !== false ? "checked" : ""}> Capture and log new flows</label><span class="muted small">Controls Logger / HTTP history capture (all tools). When off, traffic still flows but is not stored. Can also be toggled in Logger.</span></div>
      <div class="field"><label>Keep at most</label><input type="number" id="set-logger-max-flows" min="0" max="1000000" value="${Number(s.loggerMaxFlows) || 0}" style="width:96px"><span class="muted small">Captured flows kept in this project; the oldest are deleted as new ones arrive. 0 = unlimited (default). Issues already raised stay readable after their flow is pruned.</span></div>
      <p class="desc">Logger display options (hidden columns, saved filters) live in the Logger tab toolbar; per-tool request defaults live under <b>Tools</b>.</p>
      ${settingsSaveBar()}`;
  }
  if (p === "display") {
    const fsz = Number(s.uiFontSize) || 12;
    const theme = state.theme || "light";
    return `<h2>Display</h2>
      <p class="desc">Display · appearance and layout of the dkproxy desktop UI (Burp's Settings → User interface → Display).</p>
      ${settingsCrumb("User interface › Display")}
      <h3>Appearance</h3>
      <div class="field"><label>Theme</label><select id="set-display-theme"><option value="light" ${theme === "light" ? "selected" : ""}>Light</option><option value="dark" ${theme === "dark" ? "selected" : ""}>Dark</option><option value="system" ${theme === "system" ? "selected" : ""}>Follow OS</option></select><span class="muted small">Same user preference as User interface → Appearance (kept on the landing page for quick access); changes apply immediately.</span></div>
      <div class="field"><label>Menu / UI font size</label><select id="set-ui-font-size">${[[11, "11 px — Small"], [12, "12 px — Normal (default)"], [13, "13 px — Large"], [14, "14 px — Extra large"]].map(([v, l]) => `<option value="${v}" ${fsz === v ? "selected" : ""}>${l}</option>`).join("")}</select><span class="muted small">Font size for the top tab strip, menus and form controls. HTTP message text has its own setting under Message editor.</span></div>
      <h3>Tables</h3>
      <div class="field"><label class="inline"><input type="checkbox" id="set-table-zebra" ${s.tableZebra !== "off" ? "checked" : ""}> Zebra stripes on data tables</label><span class="muted small">Alternate row shading across HTTP history, Logger, Target, Intruder results, Organizer, etc. Off = uniform rows (hover and selection are still highlighted).</span></div>
      <h3>Scaling &amp; title bar</h3>
      <p class="desc">dkproxy is a native desktop window: display scaling follows the operating system DPI settings, and the title bar / window controls are drawn by the OS — there is no separate in-app scaling factor or merged-menu option like Burp's Java window. Tune on-screen density with <b>Menu / UI font size</b> here and <b>Message editor → Font size</b> for HTTP messages.</p>
      ${settingsSaveBar()}`;
  }
  if (p === "message-editor") {
    const fsz = Number(s.editorFontSize) || 11.5;
    const wrapOn = s.editorWrapText !== "nowrap";
    return `<h2>Message editor</h2>
      <p class="desc">How HTTP messages are displayed in every message editor — Repeater, Proxy history/intercept, Logger, Target, Organizer, Intruder results. User preference, applied immediately and kept with the project settings.</p>
      ${settingsCrumb("User interface › Message editor")}
      <h3>HTTP message display</h3>
      <div class="field"><label>Font size</label><select id="set-editor-font-size">${[10, 11, 11.5, 12, 13, 14, 16].map((v) => `<option value="${v}" ${Math.abs(fsz - v) < 0.01 ? "selected" : ""}>${v} px</option>`).join("")}</select><span class="muted small">Font size for HTTP message text in the Pretty / Raw views (request and response panes). Burp's default message font is a monospace font; dkproxy uses Cascadia Mono / Consolas.</span></div>
      <div class="field"><label class="inline"><input type="checkbox" id="set-editor-wrap" ${wrapOn ? "checked" : ""}> Wrap text in message editors</label><span class="muted small">On: long lines wrap in the Pretty view. Off: lines stay on one line and scroll horizontally, like Burp with wrapping disabled.</span></div>
      <h3>Highlight &amp; search</h3>
      <div class="field"><label class="inline"><input type="checkbox" id="set-editor-highlight" ${s.editorHighlight !== "off" ? "checked" : ""}> Highlight request / response syntax</label><span class="muted small">Colourises HTTP message text in the Pretty / Raw views (method, headers, strings, numbers). Off = plain monochrome text, like Burp with syntax highlighting disabled.</span></div>
      <div class="field"><label class="inline"><input type="checkbox" id="set-editor-search-case" ${s.editorSearchCase ? "checked" : ""}> Case-sensitive search by default</label><span class="muted small">When on, the Find bar (Ctrl+F in an editor) starts with the Aa case-sensitive toggle active; it can still be toggled per search.</span></div>
      <h3>Views</h3>
      <p class="desc">Every message editor shows Pretty / Raw / Hex (response also Render) tabs; the Pretty and Raw views use the font size above and follow the highlight setting, Hex keeps its own fixed-width table view. Search (Ctrl+F inside an editor, Ctrl+S with Hotkeys) and the highlight overlay follow the chosen font size.</p>
      ${settingsSaveBar()}`;
  }
  if (p === "manage-settings") {
    return `<h2>Save / load settings</h2>
      <p class="desc">Export the current effective settings (listener, interception, network routing + timeouts, TLS, HTTP default, scope, logging, tool defaults, message-editor preferences) to a JSON file, load a previously saved file back, or restore the built-in defaults — the dkproxy equivalent of Burp's Settings → Manage global settings → Save settings / Load settings / Restore default settings.</p>
      ${settingsCrumb("Project › Save / load settings")}
      <div class="settings-actions">
        <button type="button" class="btn" id="btn-settings-export">Save settings to file…</button>
        <button type="button" class="btn" id="btn-settings-import">Load settings from file…</button>
        <button type="button" class="btn danger" id="btn-settings-reset">Restore defaults</button>
      </div>
      <div class="muted small" id="settings-io-status" style="margin-top:6px"></div>

      <h3 id="config-library-heading">Configuration library</h3>
      <p class="desc">Named configurations stored in this project — logger presets, decoder recipes, project and suite settings, scanner profiles. Built-in entries are read-only. <b>Apply</b> writes a saved configuration into the current project settings; <b>Export</b> puts it in the box below so it can be imported into another project.</p>
      <div class="config-lib" id="config-library"><span class="muted small">Loading…</span></div>
      <div class="config-lib-form">
        <label class="inline">Name <input type="text" id="cfg-name" placeholder="My preset"></label>
        <label class="inline">Category <select id="cfg-category">
          <option value="logger-preset">logger-preset</option>
          <option value="decoder-recipe">decoder-recipe</option>
          <option value="project-settings">project-settings</option>
          <option value="suite-settings">suite-settings</option>
          <option value="scanner-profile">scanner-profile</option>
        </select></label>
        <button type="button" class="btn sm" id="cfg-create" title="Fill the payload box from the current settings">Add from current…</button>
      </div>
      <textarea id="cfg-payload" placeholder='{"payload": "JSON — or an exported import envelope"}' spellcheck="false" style="min-height:70px"></textarea>
      <div class="settings-actions">
        <button type="button" class="btn sm" id="cfg-save">Save entry</button>
        <select id="cfg-conflict" title="What to do when the imported name already exists"><option value="">Refuse duplicates</option><option value="rename">Rename on conflict</option><option value="overwrite">Overwrite on conflict</option></select>
        <button type="button" class="btn sm" id="cfg-import">Import JSON…</button>
      </div>
      <div class="muted small" id="cfg-status"></div>
      <h3>About the settings file</h3>
      <p class="desc">The file is JSON with a small wrapper: <span class="mono">{ app, version, savedAt, settings }</span>. Loading validates and normalises values first (ports, timeouts clamp, TLS version, HTTP protocol, upstream proxy rules, DNS overrides, tool defaults); a file with a different listener host/port restarts the proxy listener, like Save settings. Foreign or empty JSON is rejected without changing the current settings. <b>Upstream proxy passwords are written to the file in plain text</b> — keep it somewhere safe.</p>
      ${settingsSaveBar()}`;
  }
  // R78 B4 (P1-14): pages backed by real behaviour only.
  if (p === "tools-comparer") {
    const s = state.settings || {};
    return `<h2>Comparer</h2>
      <p class="desc">Defaults for the Comparer tool. Linked scrolling keeps the two panes aligned while you scroll; it can still be toggled per comparison.</p>
      ${settingsCrumb("Tools › Comparer")}
      <div class="field"><label class="inline"><input type="checkbox" id="set-comparer-sync-scroll" ${s.comparerSyncScrollDefault ? "checked" : ""}> Link scrolling by default in new comparisons</label><span class="muted small">Applies to a comparison that has not been saved yet. A saved comparison keeps whatever you last chose for it.</span></div>
      ${settingsSaveBar()}`;
  }
  if (p === "tools-sequencer") {
    const s = state.settings || {};
    return `<h2>Sequencer</h2>
      <p class="desc">Defaults for live token capture. Threads above 1 fetch tokens in parallel; the throttle adds a pause between requests (useful against a production target). Analysis runs on the captured tokens afterwards.</p>
      ${settingsCrumb("Tools › Sequencer")}
      <div class="field"><label>Capture threads <input type="number" id="set-seq-threads" min="1" max="16" value="${s.sequencerCaptureThreads ?? 1}" style="width:70px"></label><span class="muted small">1..16. Applied when a capture request does not specify its own value.</span></div>
      <div class="field"><label>Throttle (ms) <input type="number" id="set-seq-throttle" min="0" max="60000" value="${s.sequencerCaptureThrottleMs ?? 0}" style="width:90px"></label><span class="muted small">Extra pause per request, 0..60000 ms.</span></div>
      <h3>Analysis defaults</h3>
      <p class="desc">Randomness analysis runs FIPS-style frequency, runs, poker and autocorrelation tests over the captured token characters. It has no settings of its own — the token regex and sample size are part of each capture.</p>
      ${settingsSaveBar()}`;
  }
  if (p === "performance") {
    const s = state.settings || {};
    return `<h2>Performance</h2>
      <p class="desc">How much the interface shows about resource use.</p>
      ${settingsCrumb("User interface › Performance")}
      <div class="field"><label class="inline"><input type="checkbox" id="set-show-memory-meter" ${s.showMemoryMeter ? "checked" : ""}> Show the memory meter in the status bar</label><span class="muted small">The meter shows dkproxy's memory use as a share of system memory. Turning it off only hides the meter — nothing else changes.</span></div>
      ${settingsSaveBar()}`;
  }
  if (p === "ca") {
    return `<h2>Certificate authority</h2>
      <p class="desc">Install the dkproxy CA certificate in a dedicated test browser or OS profile. The private key stays in the project <span class="mono">ca/</span> folder and is never exposed by the app.</p>
      ${settingsCrumb("Project › Certificate authority")}
      <div class="ca-path" id="ca-path">…</div>
      <div class="settings-actions"><button type="button" class="btn" id="btn-export-ca">Export CA certificate…</button><button type="button" class="btn" id="btn-copy-ca">Copy PEM</button></div>
      <textarea id="ca-pem" readonly spellcheck="false" style="margin-top:7px"></textarea>
      <p class="desc">For HTTPS interception, configure the browser to trust this CA, then browse through the proxy listener (Tools → Proxy).</p>`;
  }
  // project
  return `<h2>Project</h2>
    <p class="desc">Project-wide information and workspace storage. Project data lives in the SQLite database in the project folder; user preferences (theme, hotkeys) stay with the app.</p>
    ${settingsCrumb("Project › Project")}
    <h3>Current project</h3>
    <div class="field"><label>Name</label><span class="mono" id="settings-project-name">${esc((state.project && state.project.name) || "Temporary Project")}</span></div>
    <div class="field"><label>Database</label><span class="mono" id="settings-project-path">${esc((state.project && state.project.path) || (state.health && state.health.projectPath) || "—")}</span></div>
    <h3>External browser setup</h3>
    <p class="desc">Configure your normal browser (or a dedicated browser profile) to use HTTP and HTTPS proxy <span class="mono">${esc(state.health.proxyAddr || "127.0.0.1:18080")}</span>. Install the CA certificate from <b>Project → Certificate authority</b> for HTTPS interception. dkproxy does not bundle Chromium.</p>
    <h3>Workspace</h3>
    <p class="desc">Network routing (timeouts, upstream proxies, DNS overrides, TLS, default HTTP protocol) is configured under <b>Network</b>; per-tool defaults under <b>Tools</b>; theme and hotkeys under <b>User interface</b>.</p>`;
}
// ---- R78 B2 (P1-12): configuration library ----
// Backed by App.GetConfigLibrary / SaveConfigLibrary / DeleteConfigLibrary / ExportConfigLibrary /
// ImportConfigLibrary / ApplyConfigLibrary. Built-in rows are read-only and the UI offers no
// edit/delete button for them.
const CFG_CATEGORIES = ["logger-preset", "decoder-recipe", "project-settings", "suite-settings", "scanner-profile"];

async function loadConfigLibrary() {
  const host = $("#config-library");
  if (!host) return;
  let items = [];
  try { items = await App.GetConfigLibrary(""); } catch (e) { host.innerHTML = `<span class="muted small">${esc(errorMsg(e))}</span>`; return; }
  state.configLibrary = Array.isArray(items) ? items : [];
  renderConfigLibrary();
}

function renderConfigLibrary() {
  const host = $("#config-library");
  if (!host) return;
  const items = state.configLibrary || [];
  if (!items.length) { host.innerHTML = `<span class="muted small">No configurations yet.</span>`; return; }
  host.innerHTML = `<table class="data-table" id="config-library-table"><thead><tr><th>Name</th><th>Category</th><th>Source</th><th>Actions</th></tr></thead><tbody>` +
    items.map((it) => `<tr data-cfg-id="${it.id}" data-cfg-source="${esc(it.source)}"><td>${esc(it.name)}</td><td><span class="mono small">${esc(it.category)}</span></td>` +
      `<td><span class="cfg-source${it.readOnly ? " builtin" : ""}">${esc(it.source)}</span></td>` +
      `<td class="cfg-actions">${it.readOnly ? "" : `<button type="button" class="btn sm danger" data-cfg-delete="${it.id}">Delete</button>`}` +
      `<button type="button" class="btn sm" data-cfg-apply="${it.id}">Apply</button>` +
      `<button type="button" class="btn sm" data-cfg-export="${it.id}">Export</button></td></tr>`).join("") +
    `</tbody></table>`;
  $$("[data-cfg-apply]", host).forEach((b) => b.addEventListener("click", async () => {
    try {
      await App.ApplyConfigLibrary(Number(b.dataset.cfgApply));
      state.settings = await App.GetSettings();
      applyDisplayPreferences();
      applyEditorPreferences();
      cfgStatus("Applied — the project settings were updated.", "ok");
      toast("Configuration applied", "ok");
    } catch (e) { cfgStatus(errorMsg(e), "error"); }
  }));
  $$("[data-cfg-export]", host).forEach((b) => b.addEventListener("click", async () => {
    try {
      const env = await App.ExportConfigLibrary(Number(b.dataset.cfgExport));
      const ta = $("#cfg-payload");
      if (ta) ta.value = env;
      cfgStatus("Exported into the payload box — copy it to another project.", "ok");
    } catch (e) { cfgStatus(errorMsg(e), "error"); }
  }));
  $$("[data-cfg-delete]", host).forEach((b) => b.addEventListener("click", async () => {
    try {
      await App.DeleteConfigLibrary(Number(b.dataset.cfgDelete));
      await loadConfigLibrary();
      cfgStatus("Deleted.", "ok");
    } catch (e) { cfgStatus(errorMsg(e), "error"); }
  }));
}

function cfgStatus(text, kind) {
  const el = $("#cfg-status");
  if (!el) return;
  el.textContent = text;
  el.className = "small " + (kind === "error" ? "error-text" : "ok-text");
}

function bindConfigLibrary() {
  if (!$("#config-library")) return;
  const cat = $("#cfg-category");
  const fill = $("#cfg-payload");
  const fromCurrent = $("#cfg-create");
  if (fromCurrent) fromCurrent.addEventListener("click", () => {
    const c = cat ? cat.value : "project-settings";
    let payload = "{}";
    if (c === "project-settings" || c === "suite-settings") {
      payload = JSON.stringify(state.settings || {}, null, 2);
    } else if (c === "logger-preset") {
      payload = JSON.stringify({ name: "My preset", mode: "http", tool: "", method: "", query: "" }, null, 2);
    } else if (c === "decoder-recipe") {
      payload = JSON.stringify({ ops: ["base64_decode"] }, null, 2);
    } else if (c === "scanner-profile") {
      payload = JSON.stringify({ profile: "default" }, null, 2);
    }
    if (fill) fill.value = payload;
    cfgStatus("Filled from the current state — edit, name it, then Save entry.", "ok");
  });
  const save = $("#cfg-save");
  if (save) save.addEventListener("click", async () => {
    const name = ($("#cfg-name") || {}).value || "";
    try {
      await App.SaveConfigLibrary({ id: 0, name: name.trim(), category: cat ? cat.value : "", payload: fill ? fill.value : "" });
      await loadConfigLibrary();
      cfgStatus("Saved.", "ok");
    } catch (e) { cfgStatus(errorMsg(e), "error"); }
  });
  const imp = $("#cfg-import");
  if (imp) imp.addEventListener("click", async () => {
    const onConflict = ($("#cfg-conflict") || {}).value || "";
    try {
      const it = await App.ImportConfigLibrary((fill ? fill.value : ""), onConflict);
      await loadConfigLibrary();
      cfgStatus("Imported as " + it.name + " (" + it.source + ").", "ok");
    } catch (e) { cfgStatus(errorMsg(e), "error"); }
  });
  loadConfigLibrary();
}

function bindSettingsRuleRemovals(view) {
  if (!view) return;
  view.querySelectorAll(".np-remove, .nd-remove").forEach((b) => {
    if (b.dataset.bound) return;
    b.dataset.bound = "1";
    b.addEventListener("click", () => { const tr = b.closest("tr"); if (tr) tr.remove(); });
  });
}
// --- R66: conditional interception rules (Settings → Tools → Proxy) ---
const INTERCEPT_MATCH_TYPES = [["url", "URL"], ["host", "Host"], ["path", "Path"], ["method", "HTTP method"], ["file_extension", "File extension"], ["status", "Status code"], ["content_type", "Content-Type header"], ["header", "Any header"], ["in_scope", "In scope"], ["was_modified", "Was modified"], ["was_intercepted", "Was intercepted"]];
function interceptRuleRowHtml(r) {
  r = r || { enabled: true, operator: "and", matchType: "url", relationship: "matches", condition: "" };
  return `<tr class="ir-row"><td><input type="checkbox" class="ir-enabled" ${r.enabled !== false ? "checked" : ""} title="Enable this rule"></td>
    <td><select class="ir-operator" title="Boolean operator combining this rule with the rule above"><option value="and" ${r.operator === "or" ? "" : "selected"}>AND</option><option value="or" ${r.operator === "or" ? "selected" : ""}>OR</option></select></td>
    <td><select class="ir-type" title="What to match">${INTERCEPT_MATCH_TYPES.map(([v, l]) => `<option value="${v}" ${r.matchType === v ? "selected" : ""}>${esc(l)}</option>`).join("")}</select></td>
    <td><select class="ir-rel" title="Match relationship"><option value="matches" ${r.relationship === "does_not_match" ? "" : "selected"}>Matches</option><option value="does_not_match" ${r.relationship === "does_not_match" ? "selected" : ""}>Does not match</option></select></td>
    <td><input type="text" class="ir-condition" value="${esc(r.condition || "")}" placeholder="regex or text (case-insensitive)" spellcheck="false" style="width:210px"></td>
    <td class="nowrap"><button type="button" class="btn sm ir-up" title="Move rule up">↑</button> <button type="button" class="btn sm ir-down" title="Move rule down">↓</button> <button type="button" class="btn sm ir-remove" title="Remove this rule">Remove</button></td></tr>`;
}
function interceptRuleTablesHtml(s) {
  const t = (id, title, hint, rules) => `<div class="ic-rules-head"><b>${esc(title)}</b><span class="muted small">${esc(hint)}</span><span class="spacer"></span><button type="button" class="btn sm ir-add" data-target="#${id}">+ Add rule</button></div>
    <div class="table-wrap"><table class="data-table ic-rules-table" id="${id}"><thead><tr><th title="Enabled">On</th><th title="Boolean operator with the rule above">Boolean</th><th>Match type</th><th>Relationship</th><th>Condition</th><th></th></tr></thead><tbody>${(rules || []).map(interceptRuleRowHtml).join("")}</tbody></table></div>
    ${(rules || []).length ? "" : `<div class="muted small ic-rules-empty">No ${esc(title.toLowerCase())} yet — with no enabled rule, the master switch intercepts all matching traffic (old behaviour). Add a rule to filter by URL, host, method, status, Content-Type, header, scope, modified/intercepted state.</div>`}`;
  return `<h3>Request / response interception rules</h3>
    <p class="desc">Fine-grained conditional interception (Burp: Settings → Proxy → Request / Response interception rules). When at least one rule is enabled for a direction, a message is held only if the ordered expression evaluates true — each rule is combined with the rule above using its Boolean operator (AND / OR). Rules are evaluated top to bottom; disabled rules are skipped. With no enabled rules the master switches above intercept all (in-scope) traffic as before.</p>
    ${t("ic-req-rules", "Request interception rules", "evaluated for requests before they are sent upstream", s.interceptRequestRules)}
    ${t("ic-resp-rules", "Response interception rules", "evaluated for responses returned by the server", s.interceptResponseRules)}`;
}
function readInterceptRules(sel) {
  return Array.from(document.querySelectorAll(sel + " tbody tr")).map((tr) => ({
    enabled: !!(tr.querySelector(".ir-enabled") && tr.querySelector(".ir-enabled").checked),
    operator: (tr.querySelector(".ir-operator") || {}).value || "and",
    matchType: (tr.querySelector(".ir-type") || {}).value || "url",
    relationship: (tr.querySelector(".ir-rel") || {}).value || "matches",
    condition: ((tr.querySelector(".ir-condition") || {}).value || "").trim(),
  }));
}
function bindInterceptRules(view) {
  if (!view) return;
  const refreshEmpty = () => {
    view.querySelectorAll(".ic-rules-table").forEach((tbl) => {
      const wrap = tbl.closest(".table-wrap");
      const empty = wrap && wrap.nextElementSibling;
      if (empty && empty.classList.contains("ic-rules-empty")) empty.style.display = tbl.querySelectorAll("tbody tr").length ? "none" : "";
    });
  };
  view.addEventListener("click", (e) => {
    const add = e.target.closest(".ir-add");
    if (add) {
      const tbl = view.querySelector(add.dataset.target + " tbody");
      if (!tbl) return;
      tbl.insertAdjacentHTML("beforeend", interceptRuleRowHtml({ enabled: true, operator: "and", matchType: "url", relationship: "matches", condition: "" }));
      refreshEmpty();
      const rows = tbl.querySelectorAll("tr"); const last = rows[rows.length - 1]; if (last) { const c = last.querySelector(".ir-condition"); if (c) c.focus(); }
      return;
    }
    const rm = e.target.closest(".ir-remove");
    if (rm) { const tr = rm.closest("tr"); if (tr) tr.remove(); refreshEmpty(); return; }
    const up = e.target.closest(".ir-up");
    if (up) { const tr = up.closest("tr"); if (tr && tr.previousElementSibling) tr.parentNode.insertBefore(tr, tr.previousElementSibling); return; }
    const down = e.target.closest(".ir-down");
    if (down) { const tr = down.closest("tr"); if (tr && tr.nextElementSibling) tr.parentNode.insertBefore(tr.nextElementSibling, tr); return; }
  });
  refreshEmpty();
}

// --- R67: TLS pass through (Settings → Tools → Proxy) ---
function tlsPassThroughRowHtml(r) {
  r = r || { enabled: true, hostPattern: "", port: 0 };
  return `<tr class="tpt-row"><td><input type="checkbox" class="tpt-enabled" ${r.enabled !== false ? "checked" : ""} title="Enable this rule"></td>
    <td><input type="text" class="tpt-host" value="${esc(r.hostPattern || "")}" placeholder="e.g. \.bank\.example$ or 10\.0\.0\.1" spellcheck="false" style="width:280px"></td>
    <td><input type="number" class="tpt-port" min="0" max="65535" value="${Number(r.port) || 0}" style="width:76px" title="Target port; 0 = any port"></td>
    <td class="nowrap"><button type="button" class="btn sm tpt-remove" title="Remove this rule">Remove</button></td></tr>`;
}
function tlsPassThroughTablesHtml(s) {
  const rules = s.tlsPassThroughRules || [];
  return `<h3>TLS pass through</h3>
    <p class="desc">Hosts that should not be decrypted: matching CONNECT tunnels are relayed raw to the origin (no forged certificate, no HTTP history entry) — Burp: Settings → Proxy → TLS pass through. Host / IP patterns are case-insensitive regexes (literal text also works); port 0 means any port.</p>
    <div class="field"><label class="inline"><input type="checkbox" id="set-tls-pt-auto" ${s.tlsPassThroughAutoOnFail ? "checked" : ""}> Automatically add to this list on client TLS negotiation failure</label><span class="muted small">If a client rejects the dkproxy CA certificate for a host, the host:port is added here automatically so the retry is tunneled; the rule is saved with the project settings.</span></div>
    <div class="ic-rules-head"><b>Pass-through rules</b><span class="small muted">enabled rules are matched against the CONNECT host (or TLS SNI) + port</span><span class="spacer"></span><button type="button" class="btn sm tpt-add" data-target="#tls-pt-rules">+ Add rule</button></div>
    <div class="table-wrap"><table class="data-table" id="tls-pt-rules"><thead><tr><th title="Enabled">On</th><th>Host / IP pattern</th><th>Port (0 = any)</th><th></th></tr></thead><tbody>${rules.map(tlsPassThroughRowHtml).join("")}</tbody></table></div>
    ${rules.length ? "" : '<div class="muted small tpt-empty">No TLS pass-through rules — all CONNECT traffic is intercepted with the dkproxy CA (default MITM).</div>'}`;
}
function readTlsPassThroughRules() {
  return Array.from(document.querySelectorAll("#tls-pt-rules tbody tr")).map((tr) => ({
    enabled: !!(tr.querySelector(".tpt-enabled") && tr.querySelector(".tpt-enabled").checked),
    hostPattern: ((tr.querySelector(".tpt-host") || {}).value || "").trim(),
    port: Math.max(0, Math.min(65535, parseInt((tr.querySelector(".tpt-port") || {}).value, 10) || 0)),
  })).filter((r) => r.hostPattern);
}
function bindTlsPassThrough(view) {
  if (!view) return;
  const refreshEmpty = () => {
    const tbl = view.querySelector("#tls-pt-rules");
    if (!tbl) return;
    const wrap = tbl.closest(".table-wrap");
    if (!wrap) return;
    let hint = wrap.nextElementSibling;
    if (!hint || !hint.classList.contains("tpt-empty")) {
      hint = document.createElement("div");
      hint.className = "muted small tpt-empty";
      hint.textContent = "No TLS pass-through rules — all CONNECT traffic is intercepted with the dkproxy CA (default MITM).";
      wrap.insertAdjacentElement("afterend", hint);
    }
    hint.style.display = tbl.querySelectorAll("tbody tr").length ? "none" : "";
  };
  view.addEventListener("click", (e) => {
    const add = e.target.closest(".tpt-add");
    if (add) {
      const tbl = view.querySelector(add.dataset.target + " tbody");
      if (!tbl) return;
      tbl.insertAdjacentHTML("beforeend", tlsPassThroughRowHtml({ enabled: true, hostPattern: "", port: 0 }));
      refreshEmpty();
      const rows = tbl.querySelectorAll("tr"); const last = rows[rows.length - 1];
      if (last) { const h = last.querySelector(".tpt-host"); if (h) h.focus(); }
      return;
    }
    const rm = e.target.closest(".tpt-remove");
    if (rm) { const tr = rm.closest("tr"); if (tr) tr.remove(); refreshEmpty(); }
  });
  refreshEmpty();
}

﻿// --- R68: Client TLS certificates (mTLS) ---
function clientCertRowHtml(r) {
  r = r || { enabled: true, hostPattern: "", certPath: "", keyPath: "" };
  return `<tr class="cc-row"><td><input type="checkbox" class="cc-enabled" ${r.enabled !== false ? "checked" : ""} title="Enable this rule"></td>
    <td><input type="text" class="cc-host" value="${esc(r.hostPattern || "")}" placeholder="*.mtls.example.com or api.example.com" spellcheck="false" style="width:190px"></td>
    <td><input type="text" class="cc-cert" value="${esc(r.certPath || "")}" placeholder="C:\certs\client.pem (certificate chain)" spellcheck="false" style="width:240px"></td>
    <td><input type="text" class="cc-key" value="${esc(r.keyPath || "")}" placeholder="C:\certs\client.key (blank = combined PEM)" spellcheck="false" style="width:220px"></td>
    <td class="nowrap"><button type="button" class="btn sm cc-remove" title="Remove this rule">Remove</button></td></tr>`;
}
function clientCertRulesHtml(s) {
  const rules = s.clientTlsCerts || [];
  return `<h3>Client TLS certificates (mTLS)</h3>
    <p class="desc">Present a client certificate when the destination host matches — Burp: Settings → Network → TLS → Client TLS certificates, for servers that require mutual TLS. Host patterns are case-insensitive wildcards (* and ?), e.g. <span class="mono">*.mtls.example.com</span>. Certificates and private keys must be PEM files; PKCS#12 / PKCS#11 stores are not supported (export as PEM first). Rules apply to HTTPS traffic sent through the Proxy and from Repeater / Intruder / Scanner.</p>
    <div class="ic-rules-head"><b>Client certificate rules</b><span class="small muted">first enabled rule whose host matches the target (or SNI) is used</span><span class="spacer"></span><button type="button" class="btn sm cc-add" data-target="#client-cert-rules">+ Add rule</button></div>
    <div class="table-wrap"><table class="data-table" id="client-cert-rules"><thead><tr><th title="Enabled">On</th><th>Destination host (wildcard)</th><th>Certificate (PEM) path</th><th>Private key (PEM) path</th><th></th></tr></thead><tbody>${rules.map(clientCertRowHtml).join("")}</tbody></table></div>
    ${rules.length ? "" : '<div class="muted small cc-empty">No client certificate rules — upstream TLS connections present no client certificate.</div>'}`;
}
function readClientCertRules() {
  return Array.from(document.querySelectorAll("#client-cert-rules tbody tr")).map((tr) => ({
    enabled: !!(tr.querySelector(".cc-enabled") && tr.querySelector(".cc-enabled").checked),
    hostPattern: ((tr.querySelector(".cc-host") || {}).value || "").trim(),
    certPath: ((tr.querySelector(".cc-cert") || {}).value || "").trim(),
    keyPath: ((tr.querySelector(".cc-key") || {}).value || "").trim(),
  })).filter((r) => r.hostPattern && r.certPath);
}
function bindClientCertRules(view) {
  if (!view) return;
  const refreshEmpty = () => {
    const tbl = view.querySelector("#client-cert-rules");
    if (!tbl) return;
    const wrap = tbl.closest(".table-wrap");
    if (!wrap) return;
    let hint = wrap.nextElementSibling;
    if (!hint || !hint.classList.contains("cc-empty")) {
      hint = document.createElement("div");
      hint.className = "muted small cc-empty";
      hint.textContent = "No client certificate rules — upstream TLS connections present no client certificate.";
      wrap.insertAdjacentElement("afterend", hint);
    }
    hint.style.display = tbl.querySelectorAll("tbody tr").length ? "none" : "";
  };
  view.addEventListener("click", (e) => {
    const add = e.target.closest(".cc-add");
    if (add) {
      const tbl = view.querySelector(add.dataset.target + " tbody");
      if (!tbl) return;
      tbl.insertAdjacentHTML("beforeend", clientCertRowHtml({ enabled: true, hostPattern: "", certPath: "", keyPath: "" }));
      refreshEmpty();
      const rows = tbl.querySelectorAll("tr"); const last = rows[rows.length - 1];
      if (last) { const h = last.querySelector(".cc-host"); if (h) h.focus(); }
      return;
    }
    const rm = e.target.closest(".cc-remove");
    if (rm) { const tr = rm.closest("tr"); if (tr) tr.remove(); refreshEmpty(); }
  });
  refreshEmpty();
}

function bindSettingsPage(page, view) {
  const saveBtn = $("#btn-save-settings");
  if (saveBtn) saveBtn.addEventListener("click", saveSettingsFromForm);
  const themeSel = $("#set-theme");
  if (themeSel) { themeSel.value = state.theme || "light"; themeSel.addEventListener("change", (e) => applyTheme(e.target.value)); }
  if (page === "ca") {
    (async () => {
      try {
        const pem = await App.GetCACertPEM();
        const pathEl = $("#ca-path"), pemEl = $("#ca-pem");
        if (pathEl) pathEl.textContent = await App.GetCACertPath();
        if (pemEl) pemEl.value = pem || "";
      } catch (_) {}
    })();
    const ex = $("#btn-export-ca"); if (ex) ex.addEventListener("click", async () => { try { const p = await App.ExportCACert(); if (p) toast("CA certificate exported to " + p, "ok"); } catch (e) { if (!/cancel/i.test(errorMsg(e))) toast(errorMsg(e), "error"); } });
    const cp = $("#btn-copy-ca"); if (cp) cp.addEventListener("click", () => { const v = $("#ca-pem").value; navigator.clipboard?.writeText(v).then(() => toast("CA PEM copied", "ok")).catch(() => toast("Could not copy", "error")); });
  }
  if (page === "display") {
    const dTheme = $("#set-display-theme");
    if (dTheme) { dTheme.value = state.theme || "light"; dTheme.addEventListener("change", (e) => applyTheme(e.target.value)); }
  }
  if (page === "project-backup") {
    const paintBackups = (list) => {
      const tbody = $("#backup-list");
      if (!tbody) return;
      if (!Array.isArray(list) || !list.length) { tbody.innerHTML = '<tr><td colspan="4" class="muted small">No backups yet - click "Backup now" or set an interval above and save.</td></tr>'; return; }
      tbody.innerHTML = list.map((b) => `<tr><td class="mono">${esc(b.name)}</td><td>${Math.max(1, Math.round(Number(b.size || 0) / 1024))} KB</td><td>${esc(new Date(Number(b.createdAt) || 0).toLocaleString())}</td><td><button type="button" class="btn sm backup-del" data-name="${esc(b.name)}">Delete</button></td></tr>`).join("");
      tbody.querySelectorAll(".backup-del").forEach((btn) => btn.addEventListener("click", async () => {
        if (!(await appConfirm({ title: "Delete backup", message: "Delete backup " + btn.dataset.name + "?", okLabel: "Delete" }))) return;
        try { await App.DeleteBackup(btn.dataset.name); paintBackups(await App.ListBackups()); toast("Backup deleted", "ok"); } catch (e) { toast(errorMsg(e), "error"); }
      }));
    };
    const bn = $("#backup-now");
    if (bn) bn.addEventListener("click", async () => {
      try { const b = await App.CreateBackup(); toast("Backup created: " + b.name, "ok"); paintBackups(await App.ListBackups()); } catch (e) { toast(errorMsg(e), "error"); }
    });
    Promise.resolve().then(() => App.ListBackups()).then(paintBackups).catch(() => {});
  }
  if (page === "network-connections") {
    const add = $("#net-proxy-add");
    if (add) add.addEventListener("click", () => {
      const tb = $("#net-proxy-rules tbody");
      if (!tb) return;
      tb.insertAdjacentHTML("beforeend", settingsProxyRuleRow({ enabled: true, destinationHost: "*", proxyHost: "", proxyPort: 8080, username: "", password: "", description: "" }));
      bindSettingsRuleRemovals(view);
      const rows = tb.querySelectorAll("tr");
      const last = rows[rows.length - 1]; if (last) { const inp = last.querySelector(".np-host"); if (inp) inp.focus(); }
    });
    bindSettingsRuleRemovals(view);
  }
  if (page === "network-dns") {
    const add = $("#net-dns-add");
    if (add) add.addEventListener("click", () => {
      const tb = $("#net-dns-rules tbody");
      if (!tb) return;
      tb.insertAdjacentHTML("beforeend", settingsDnsRow({ hostname: "", ip: "" }));
      bindSettingsRuleRemovals(view);
      const rows = tb.querySelectorAll("tr");
      const last = rows[rows.length - 1]; if (last) { const inp = last.querySelector(".nd-hostname"); if (inp) inp.focus(); }
    });
    bindSettingsRuleRemovals(view);
  }
  if (page === "manage-settings") {
    const status = $("#settings-io-status");
    const setStatus = (t) => { if (status) status.textContent = t; };
    bindConfigLibrary();
    const ex = $("#btn-settings-export");
    if (ex) ex.addEventListener("click", async () => {
      try {
        const p = await App.SaveSettingsDialog();
        if (p) { setStatus("Saved settings to " + p); toast("Settings saved to " + p, "ok"); }
      } catch (e) { if (!/cancel/i.test(errorMsg(e))) toast(errorMsg(e), "error"); }
    });
    const im = $("#btn-settings-import");
    if (im) im.addEventListener("click", async () => {
      try {
        const loaded = await App.LoadSettingsDialog();
        if (loaded) {
          state.settings = loaded;
          applyEditorPreferences();
          applyDisplayPreferences();
          await refreshHealth();
          renderSettingsView();
          toast("Settings loaded", "ok");
        }
      } catch (e) { if (!/cancel/i.test(errorMsg(e))) toast(errorMsg(e), "error"); }
    });
    const rs = $("#btn-settings-reset");
    if (rs) rs.addEventListener("click", async () => {
      if (!(await appConfirm({ title: "Restore default settings", message: "Restore all settings to their default values? (listener 127.0.0.1:8080, interception off, network/scope/logging defaults, 11.5 px message editor, wrap on)", okLabel: "Restore" }))) return;
      try {
        state.settings = await App.ResetSettings();
        applyEditorPreferences();
        applyDisplayPreferences();
        await refreshHealth();
        renderSettingsView();
        toast("Settings restored to defaults", "ok");
      } catch (e) { toast(errorMsg(e), "error"); }
    });
  }
}
function renderSettingsView(target) {
  const view = target || $("#view");
  if (!view) return;
  if (!state.settings) {
    view.innerHTML = `<div class="empty">Loading settings…</div>`;
    refreshSettings().then(() => renderSettingsView(target));
    return;
  }
  const page = settingsNavHas(state.settingsPage) ? state.settingsPage : "general";
  state.settingsPage = page;
  if (page === "hotkeys") { renderHotkeysSettingsView(view); return; }
  view.innerHTML = `<div class="settings-wrap"><div class="settings-cols"><div class="settings-side"><div class="settings-filter-wrap"><input type="text" id="settings-nav-filter" placeholder="Filter settings..." spellcheck="false" autocomplete="off" aria-label="Filter settings"><button type="button" class="btn sm" id="settings-nav-clear" title="Clear filter" hidden>Clear</button></div><div id="settings-nav-list">${settingsSideNavHtml(page)}</div><div class="settings-nav-empty muted small" id="settings-nav-empty" hidden>No settings match this filter.</div></div><div class="settings-card settings-page-${esc(page)}" data-settings-page-active="${esc(page)}">${settingsPageHtml(page, state.settings)}</div></div></div>`;
  bindSettingsSideNav(view);
  bindSettingsPage(page, view);
  if (page === "proxy") { bindInterceptRules(view); bindTlsPassThrough(view); }
  if (page === "network-tls") bindClientCertRules(view);
}
function applyToolDefaultsToInitialState() {
  const st = state.settings || {};
  const it = state.intruder;
  if (it && !it.busy && !(Array.isArray(it.tabs) && it.tabs.length)) {
    it.concurrency = Number(st.intruderConcurrency) || 8;
    it.followRedirects = !!st.intruderFollowRedirects;
    if (it.request) it.request.protocol = normalizeProtocol(st.httpDefaultProtocol || "auto");
  }
}
function readSettingsProxyRules() {
  return Array.from(document.querySelectorAll("#net-proxy-rules tbody tr")).map((tr) => ({
    id: Number(tr.dataset.id) || 0,
    enabled: !!(tr.querySelector(".np-enabled") && tr.querySelector(".np-enabled").checked),
    destinationHost: ((tr.querySelector(".np-dest") || {}).value || "").trim() || "*",
    proxyHost: ((tr.querySelector(".np-host") || {}).value || "").trim(),
    proxyPort: parseInt((tr.querySelector(".np-port") || {}).value, 10) || 0,
    username: ((tr.querySelector(".np-user") || {}).value || "").trim(),
    password: ((tr.querySelector(".np-pass") || {}).value || ""),
    description: ((tr.querySelector(".np-desc") || {}).value || "").trim(),
  })).filter((r) => r.proxyHost && r.proxyPort > 0);
}
function readSettingsDnsOverrides() {
  return Array.from(document.querySelectorAll("#net-dns-rules tbody tr")).map((tr) => ({
    hostname: ((tr.querySelector(".nd-hostname") || {}).value || "").trim(),
    ip: ((tr.querySelector(".nd-ip") || {}).value || "").trim(),
  })).filter((r) => r.hostname && r.ip);
}
async function saveSettingsFromForm() {
  const s = clone(state.settings || {});
  const has = (id) => !!$(id);
  if (has("#set-proxy-host")) s.proxyHost = ($("#set-proxy-host").value || "127.0.0.1").trim();
  if (has("#set-proxy-port")) s.proxyPort = parseInt($("#set-proxy-port").value, 10) || 8080;
  if (has("#set-ic-req")) s.interceptRequests = $("#set-ic-req").checked;
  if (has("#set-ic-resp")) s.interceptResponses = $("#set-ic-resp").checked;
  if (has("#set-ic-scope")) s.interceptInScopeOnly = $("#set-ic-scope").checked;
  if (has("#ic-req-rules")) s.interceptRequestRules = readInterceptRules("#ic-req-rules");
  if (has("#ic-resp-rules")) s.interceptResponseRules = readInterceptRules("#ic-resp-rules");
  if (has("#tls-pt-rules")) s.tlsPassThroughRules = readTlsPassThroughRules();
  if (has("#set-tls-pt-auto")) s.tlsPassThroughAutoOnFail = $("#set-tls-pt-auto").checked;
  if (has("#set-auto-backup-min")) s.autoBackupMinutes = Math.max(0, Math.min(1440, parseInt($("#set-auto-backup-min").value, 10) || 0));
  if (has("#set-rm-unhide")) s.respModUnhideFields = $("#set-rm-unhide").checked;
  if (has("#set-rm-highlight")) s.respModHighlightFields = $("#set-rm-highlight").checked;
  if (has("#set-rm-enable")) s.respModEnableFields = $("#set-rm-enable").checked;
  if (has("#set-rm-maxlength")) s.respModRemoveMaxLength = $("#set-rm-maxlength").checked;
  if (has("#set-rm-jsvalidation")) s.respModRemoveJSValidation = $("#set-rm-jsvalidation").checked;
  if (has("#set-rm-js")) s.respModRemoveJS = $("#set-rm-js").checked;
  if (has("#set-rm-object")) s.respModRemoveObject = $("#set-rm-object").checked;
  if (has("#set-rm-https2http")) s.respModHTTPS2HTTP = $("#set-rm-https2http").checked;
  if (has("#set-rm-cookies")) s.respModUnsecureCookies = $("#set-rm-cookies").checked;
  if (has("#set-verify")) s.verifyUpstream = $("#set-verify").checked;
  if (has("#set-logging")) s.loggingEnabled = $("#set-logging").checked;
  if (has("#set-logger-max-flows")) s.loggerMaxFlows = Math.max(0, parseInt($("#set-logger-max-flows").value, 10) || 0);
  if (has("#set-scope-include")) s.scopeInclude = ($("#set-scope-include").value || "").split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  if (has("#set-scope-exclude")) s.scopeExclude = ($("#set-scope-exclude").value || "").split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  if (has("#set-connect-timeout")) s.connectTimeoutSec = Math.max(1, parseInt($("#set-connect-timeout").value, 10) || 120);
  if (has("#set-response-timeout")) s.responseTimeoutSec = Math.max(1, parseInt($("#set-response-timeout").value, 10) || 120);
  if (has("#net-proxy-rules")) s.upstreamProxyRules = readSettingsProxyRules();
  if (has("#net-dns-rules")) s.dnsOverrides = readSettingsDnsOverrides();
  if (has("#set-tls-min")) s.tlsMinVersion = $("#set-tls-min").value === "1.3" ? "1.3" : "1.2";
  if (has("#client-cert-rules")) s.clientTlsCerts = readClientCertRules();
  if (has("#set-http-default-protocol")) s.httpDefaultProtocol = normalizeProtocol($("#set-http-default-protocol").value);
  if (has("#set-repeater-follow")) s.repeaterFollowRedirects = $("#set-repeater-follow").checked;
  if (has("#set-repeater-redirect-mode")) { s.repeaterRedirectMode = normalizeRedirectMode($("#set-repeater-redirect-mode").value) || "never"; s.repeaterFollowRedirects = s.repeaterRedirectMode === "always"; }
  if (has("#set-rp-update-content-length")) {
    s.repeaterUpdateContentLength = !!$("#set-rp-update-content-length").checked;
    s.repeaterUnpackCompressed = !!$("#set-rp-unpack-compressed").checked;
    s.repeaterProcessCookiesInRedirects = !!$("#set-rp-process-cookies-redirects").checked;
    s.repeaterNormalizeLineEndings = !!$("#set-rp-normalize-line-endings").checked;
    s.repeaterHttp1ConnectionReuse = !!$("#set-rp-http1-reuse").checked;
    s.repeaterHttp2ConnectionReuse = !!$("#set-rp-http2-reuse").checked;
  }
  if (has("#set-repeater-cookiejar")) s.repeaterUseCookieJar = $("#set-repeater-cookiejar").checked;
  if (has("#set-intruder-concurrency")) s.intruderConcurrency = Math.min(64, Math.max(1, parseInt($("#set-intruder-concurrency").value, 10) || 8));
  if (has("#set-intruder-follow")) s.intruderFollowRedirects = $("#set-intruder-follow").checked;
  // R78 B4 (P1-14): the small pages whose behaviour exists
  if (has("#set-comparer-sync-scroll")) s.comparerSyncScrollDefault = $("#set-comparer-sync-scroll").checked;
  if (has("#set-seq-threads")) s.sequencerCaptureThreads = Math.min(16, Math.max(1, parseInt($("#set-seq-threads").value, 10) || 1));
  if (has("#set-seq-throttle")) s.sequencerCaptureThrottleMs = Math.min(60000, Math.max(0, parseInt($("#set-seq-throttle").value, 10) || 0));
  if (has("#set-show-memory-meter")) s.showMemoryMeter = $("#set-show-memory-meter").checked;
  if (has("#set-editor-font-size")) s.editorFontSize = parseFloat($("#set-editor-font-size").value) || 11.5;
  if (has("#set-editor-wrap")) s.editorWrapText = $("#set-editor-wrap").checked ? "wrap" : "nowrap";
  if (has("#set-editor-highlight")) s.editorHighlight = $("#set-editor-highlight").checked ? "on" : "off";
  if (has("#set-editor-search-case")) s.editorSearchCase = $("#set-editor-search-case").checked;
  if (has("#set-ui-font-size")) s.uiFontSize = Math.min(14, Math.max(11, parseInt($("#set-ui-font-size").value, 10) || 12));
  if (has("#set-table-zebra")) s.tableZebra = $("#set-table-zebra").checked ? "on" : "off";
  try {
    state.settings = await App.SaveSettings(s);
    applyEditorPreferences();
    applyDisplayPreferences();
    state.settingsSaveStatus = "Saved " + new Date().toLocaleTimeString();
    await refreshHealth();
    const st = $("#settings-save-status"); if (st) st.textContent = state.settingsSaveStatus;
    toast("Settings saved", "ok");
    renderTopbar();
  } catch (e) { toast(errorMsg(e), "error"); }
}

// ===========================================================================
// R48 — Request context menus (Repeater + global request editors), GET↔POST /
// JSON↔XML conversions, Copy URL / curl, Send-to and CSRF PoC from raw requests.
// ===========================================================================
function requestTargetUrl(req) {
  const scheme = req.scheme === "https" ? "https" : "http";
  const hostPort = requestHostHeaderValue(req.host || "", req.port || defaultPort(scheme), scheme) || String(req.host || "");
  return `${scheme}://${hostPort}${req.path || "/"}`;
}
function copyTextToClipboard(text, okMsg) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(() => toast(okMsg || "Copied to clipboard", "ok")).catch(() => toast("Could not copy to clipboard", "error"));
  } else toast("Clipboard unavailable", "error");
}
function xmlEscapeText(v) { return String(v == null ? "" : v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
function xmlEscapeAttr(v) { return xmlEscapeText(v).replace(/"/g, "&quot;"); }
function xmlTagName(name) { return String(name == null ? "item" : name).replace(/[^A-Za-z0-9_.-]/g, "_") || "item"; }
function jsonToXmlNode(name, value) {
  const tag = xmlTagName(name);
  if (Array.isArray(value)) return value.map((v) => jsonToXmlNode(tag, v)).join("");
  if (value && typeof value === "object") {
    let attrs = "", inner = "";
    for (const k of Object.keys(value)) {
      if (k.startsWith("@")) attrs += ` ${xmlTagName(k.slice(1))}="${xmlEscapeAttr(value[k])}"`;
      else inner += jsonToXmlNode(k, value[k]);
    }
    return `<${tag}${attrs}>${inner}</${tag}>`;
  }
  if (value === null || value === undefined) return `<${tag}/>`;
  return `<${tag}>${xmlEscapeText(typeof value === "object" ? "" : String(value))}</${tag}>`;
}
function convertJsonToXmlText(text) {
  const trimmed = String(text == null ? "" : text).trim();
  if (!trimmed) throw new Error("the request body is empty");
  let value;
  try { value = JSON.parse(trimmed); } catch (_) { throw new Error("the request body is not valid JSON"); }
  if (value === null || typeof value !== "object") throw new Error("the JSON body must be an object or array");
  let xml;
  if (Array.isArray(value)) xml = `<root>${value.map((v) => jsonToXmlNode("item", v)).join("")}</root>`;
  else xml = `<root>${Object.keys(value).map((k) => jsonToXmlNode(k, value[k])).join("")}</root>`;
  return `<?xml version="1.0" encoding="UTF-8"?>\n${xml}`;
}
function coerceXmlText(t) {
  if (t === "") return "";
  if (/^-?(0|[1-9]\d*)(\.\d+)?$/.test(t)) return Number(t);
  if (t === "true") return true;
  if (t === "false") return false;
  if (t === "null") return null;
  return t;
}
function convertXmlToJsonText(text) {
  const trimmed = String(text == null ? "" : text).trim();
  if (!trimmed) throw new Error("the request body is empty");
  let doc;
  try { doc = new DOMParser().parseFromString(trimmed, "application/xml"); } catch (_) { doc = null; }
  const rootEl = doc && doc.documentElement;
  if (!doc || !rootEl || doc.querySelector("parsererror")) throw new Error("the request body is not valid XML");
  const toVal = (el) => {
    const attrs = {};
    for (const a of Array.from(el.attributes || [])) attrs["@" + a.name] = a.value;
    const kids = Array.from(el.children || []);
    const text = Array.from(el.childNodes).filter((n) => n.nodeType === 3 || n.nodeType === 4).map((n) => n.textContent).join("").trim();
    if (!kids.length && !Object.keys(attrs).length) return coerceXmlText(text);
    if (!kids.length) { const o = Object.assign({}, attrs); if (text !== "") o["#text"] = coerceXmlText(text); return o; }
    const out = Object.assign({}, attrs);
    for (const k of kids) {
      const name = k.localName || k.nodeName;
      const val = toVal(k);
      if (Object.prototype.hasOwnProperty.call(out, name)) { if (!Array.isArray(out[name])) out[name] = [out[name]]; out[name].push(val); }
      else out[name] = val;
    }
    if (text !== "") out["#text"] = coerceXmlText(text);
    return out;
  };
  const rootVal = toVal(rootEl);
  let result = rootVal;
  if ((rootEl.localName || rootEl.nodeName || "").toLowerCase() === "root" && rootVal && typeof rootVal === "object" && !Array.isArray(rootVal)) {
    const keys = Object.keys(rootVal);
    if (keys.length === 1 && keys[0] === "item") result = Array.isArray(rootVal.item) ? rootVal.item : [rootVal.item];
    else if (keys.every((k) => k.startsWith("@") || k === "#text")) result = rootVal["#text"] !== undefined ? rootVal["#text"] : rootVal;
    else { result = {}; for (const k of keys) if (!k.startsWith("@") && k !== "#text") result[k] = rootVal[k]; }
  } else {
    result = { [rootEl.localName || rootEl.nodeName]: rootVal };
  }
  return JSON.stringify(result, null, 2);
}
function isJsonBody(body) {
  const t = String(body || "").trim();
  if (!t || !/^[\[{]/.test(t)) return false;
  try { const v = JSON.parse(t); return v !== null && typeof v === "object"; } catch (_) { return false; }
}
function isXmlBody(body) {
  const t = String(body || "").trim();
  if (!t.startsWith("<")) return false;
  try { const doc = new DOMParser().parseFromString(t, "application/xml"); return !!doc.documentElement && !doc.querySelector("parsererror"); } catch (_) { return false; }
}
function reqFromDraft(draft) {
  const d = draft || {};
  const scheme = d.scheme === "https" ? "https" : "http";
  let host = d.host || "";
  if (!host) {
    const hv = (d.headers || []).find((h) => /^host$/i.test(String(h.name || "").trim()));
    const hp = hv ? parseHostHeaderValue(hv.value) : null;
    if (hp) host = hp.host;
  }
  const port = Number(d.port) || defaultPort(scheme);
  return {
    scheme, host, port, method: d.method || "GET", path: d.path || "/",
    headers: clone(d.headers || []), bodyText: d.bodyText || "",
    protocol: normalizeProtocol(d.protocol || protocolFromVersion(d.httpVersion)), sni: "",
  };
}
function flowFromRequest(req, resp) {
  const f = repeaterSendFlow(req, resp || null);
  f.request.headers = requestHeadersWithHost(req.headers, req.host, req.port, req.scheme);
  return f;
}
function setReqHeader(headers, name, value) {
  const out = (headers || []).filter((h) => !new RegExp("^" + name + "$", "i").test(String(h.name || "").trim()));
  if (value !== null && value !== undefined) out.push({ name, value: String(value) });
  return out;
}
// Convert the active Repeater request between GET and POST, moving query string ↔ form body like
// Burp's "Change request method".
function convertRepeaterMethodTo(tab, target) {
  if (!tab) return;
  const req = tab.request;
  const cur = String(req.method || "GET").toUpperCase();
  if (cur === target) { toast(`Request is already ${target}`, "ok"); return; }
  let path = req.path || "/";
  let headers = clone(req.headers || []);
  let body = req.bodyText || "";
  if (target === "POST") {
    const qi = path.indexOf("?");
    const query = qi >= 0 ? path.slice(qi + 1) : "";
    if (query && !body) {
      path = qi > 0 ? path.slice(0, qi) : "/";
      body = query;
      if (!headerVal(headers, "content-type")) headers = setReqHeader(headers, "Content-Type", "application/x-www-form-urlencoded");
      headers = setReqHeader(headers, "Content-Length", String(new TextEncoder().encode(body).length));
    } else if (body || headerVal(headers, "content-type")) {
      headers = setReqHeader(headers, "Content-Length", String(new TextEncoder().encode(body).length));
    }
    req.method = "POST"; req.path = path || "/"; req.bodyText = body; req.headers = headers;
  } else {
    const ct = headerVal(headers, "content-type").toLowerCase();
    const formLike = !!body && (ct.includes("application/x-www-form-urlencoded") || (!ct && /^[^\s=&]+=[^&]*(?:&[^\s=&]+=[^&]*)*$/.test(body.trim()) && !/\s/.test(body.trim())));
    if (formLike) {
      const qi = path.indexOf("?");
      const base = qi >= 0 ? path.slice(0, qi) : path;
      const existing = qi >= 0 ? path.slice(qi + 1) : "";
      const merged = [existing, body].filter(Boolean).join("&");
      path = (base || "/") + (merged ? "?" + merged : "");
      body = "";
      headers = setReqHeader(headers, "Content-Type", null);
      headers = setReqHeader(headers, "Content-Length", null);
    } else if (!body) {
      headers = setReqHeader(headers, "Content-Length", null);
    }
    req.method = "GET"; req.path = path || "/"; req.bodyText = body; req.headers = headers;
  }
  state.repeater.activeId = tab.id;
  renderRepeaterView();
  toast(`Converted ${cur} ${target === "POST" ? "to" : "to"} ${target}`, "ok");
}
﻿// --- R69: Change body encoding (URL-encoded form ↔ multipart/form-data ↔ JSON) ---
function decodeFormPart(s) { try { return decodeURIComponent(String(s).replace(/\+/g, " ")); } catch (_) { return String(s); } }
function parseFormBody(body) {
  const out = [];
  for (const part of String(body || "").split("&")) {
    if (!part) continue;
    const i = part.indexOf("=");
    const k = i >= 0 ? part.slice(0, i) : part;
    const v = i >= 0 ? part.slice(i + 1) : "";
    out.push([decodeFormPart(k), decodeFormPart(v)]);
  }
  return out;
}
function formPairsToString(pairs) {
  const enc = (s) => encodeURIComponent(String(s)).replace(/%20/g, "+");
  return pairs.map(([k, v]) => enc(k) + "=" + enc(v)).join("&");
}
function formPairsToJson(pairs) {
  const obj = {};
  for (const [k, v] of pairs) {
    if (Object.prototype.hasOwnProperty.call(obj, k)) {
      if (Array.isArray(obj[k])) obj[k].push(v); else obj[k] = [obj[k], v];
    } else obj[k] = v;
  }
  return JSON.stringify(obj, null, 2);
}
function jsonToFormPairs(text) {
  const data = JSON.parse(text);
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("JSON body must be an object for form encoding");
  const pairs = [];
  const val = (v) => (v === null || v === undefined) ? "" : (typeof v === "object" ? JSON.stringify(v) : String(v));
  for (const k of Object.keys(data)) {
    const v = data[k];
    if (Array.isArray(v)) for (const item of v) pairs.push([k, val(item)]);
    else pairs.push([k, val(v)]);
  }
  return pairs;
}
function formPairsToMultipart(pairs, boundary) {
  const b = boundary || ("----dkproxyBoundary" + Math.random().toString(16).slice(2, 10));
  const lines = [];
  for (const [k, v] of pairs) {
    lines.push("--" + b, 'Content-Disposition: form-data; name="' + String(k).replace(/"/g, '\\"') + '"', "", String(v));
  }
  lines.push("--" + b + "--", "");
  return { body: lines.join("\r\n"), boundary: b, contentType: "multipart/form-data; boundary=" + b };
}
function parseMultipartBody(body, contentType) {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(String(contentType || ""));
  const boundary = m ? String(m[1] || m[2]).trim() : "";
  if (!boundary) throw new Error("multipart Content-Type has no boundary");
  const parts = String(body || "").split("--" + boundary).slice(1);
  const pairs = [];
  for (let p of parts) {
    if (p.startsWith("--")) break;
    p = p.replace(/^\r?\n/, "");
    const idx = p.indexOf("\r\n\r\n") >= 0 ? p.indexOf("\r\n\r\n") : p.indexOf("\n\n");
    if (idx < 0) continue;
    const head = p.slice(0, idx);
    const sepLen = p.slice(idx, idx + 4) === "\r\n\r\n" ? 4 : 2;
    let value = p.slice(idx + sepLen).replace(/\r?\n$/, "");
    const nm = /name="([^"]*)"/i.exec(head);
    if (!nm) continue;
    pairs.push([nm[1], value]);
  }
  return pairs;
}
function bodyEncodingKind(body, contentType) {
  const ct = String(contentType || "").toLowerCase();
  const t = String(body || "").trim();
  if (ct.includes("multipart/form-data") || (t.startsWith("--") && /content-disposition:\s*form-data/i.test(t))) return "multipart";
  if (ct.includes("application/json") || ct.includes("+json")) return "json";
  if (ct.includes("application/x-www-form-urlencoded")) return "form";
  if (!t) return "";
  if ((t.startsWith("{") && t.endsWith("}")) || (t.startsWith("[") && t.endsWith("]"))) { try { JSON.parse(t); return "json"; } catch (_) {} }
  if (/^[^\s=&]+=[^&]*(?:&[^\s=&]+=[^&]*)*$/.test(t)) return "form";
  return "";
}
function convertRepeaterBodyEncoding(tab, mode) {
  if (!tab) return;
  const req = tab.request || {};
  const body = String(req.bodyText || "");
  const ct = headerVal(req.headers || [], "content-type");
  const src = bodyEncodingKind(body, ct);
  if (!src) { toast("Unsupported body encoding for conversion", "error"); return; }
  let dst = "";
  if (mode === "toggle") dst = src === "form" ? "multipart" : src === "multipart" ? "json" : "form";
  else if (mode.endsWith("2json")) dst = "json";
  else if (mode.endsWith("2multipart")) dst = "multipart";
  else if (mode.endsWith("2form")) dst = "form";
  if (!dst || dst === src) { toast("Body is already " + src + " encoded", "ok"); return; }
  let out = "", outCt = "";
  try {
    if (src === "form" && dst === "json") { out = formPairsToJson(parseFormBody(body)); outCt = "application/json"; }
    else if (src === "form" && dst === "multipart") { const mm = formPairsToMultipart(parseFormBody(body)); out = mm.body; outCt = mm.contentType; }
    else if (src === "json" && dst === "form") { out = formPairsToString(jsonToFormPairs(body)); outCt = "application/x-www-form-urlencoded"; }
    else if (src === "json" && dst === "multipart") { const mm = formPairsToMultipart(jsonToFormPairs(body)); out = mm.body; outCt = mm.contentType; }
    else if (src === "multipart" && dst === "form") { out = formPairsToString(parseMultipartBody(body, ct)); outCt = "application/x-www-form-urlencoded"; }
    else if (src === "multipart" && dst === "json") { out = formPairsToJson(parseMultipartBody(body, ct)); outCt = "application/json"; }
    else throw new Error("unsupported conversion " + src + " → " + dst);
  } catch (e) { toast("Conversion failed: " + errorMsg(e), "error"); return; }
  let headers = clone(req.headers || []);
  headers = setReqHeader(headers, "Content-Type", outCt);
  headers = setReqHeader(headers, "Content-Length", String(new TextEncoder().encode(out).length));
  req.headers = headers;
  req.bodyText = out;
  state.repeater.activeId = tab.id;
  renderRepeaterView();
  toast("Changed body encoding: " + src + " → " + dst, "ok");
}

function convertRepeaterBody(tab, mode) {
  if (!tab) return;
  const req = tab.request;
  let out;
  try {
    out = mode === "json2xml" ? convertJsonToXmlText(req.bodyText || "") : convertXmlToJsonText(req.bodyText || "");
  } catch (e) { toast("Conversion failed: " + errorMsg(e), "error"); return; }
  let headers = clone(req.headers || []);
  headers = setReqHeader(headers, "Content-Type", mode === "json2xml" ? "application/xml" : "application/json");
  headers = setReqHeader(headers, "Content-Length", String(new TextEncoder().encode(out).length));
  req.headers = headers;
  req.bodyText = out;
  state.repeater.activeId = tab.id;
  renderRepeaterView();
  toast(mode === "json2xml" ? "Converted JSON body to XML" : "Converted XML body to JSON", "ok");
}
function requestContextItems(req, editable, hasSelection) {
  const method = String((req && req.method) || "GET").toUpperCase();
  const body = String((req && req.bodyText) || "");
  const bk = typeof bodyEncodingKind === "function" ? bodyEncodingKind(body, headerVal((req && req.headers) || [], "content-type")) : "";
  const sel = !!hasSelection;
  let html = `<div class="ctx-heading">Send to</div>`;
  html += `<button type="button" data-act="send-repeater">${editable ? "Send to Repeater (new tab)" : "Send to Repeater"}</button>
    <button type="button" data-act="send-intruder">Send to Intruder</button>
    <button type="button" data-act="send-comparer">Send to Comparer</button>
    <button type="button" data-act="send-organizer">Send to Organizer</button>
    <button type="button" data-act="send-decoder">Send to Decoder</button>
    <button type="button" data-act="send-sequencer">Send to Sequencer</button>
    <div class="ctx-sep"></div>`;
  if (editable) {
    let toggleLabel = "Change request method (GET ↔ POST)";
    if (method === "GET") toggleLabel = "Change request method (GET → POST)";
    else if (method === "POST") toggleLabel = "Change request method (POST → GET)";
    html += `<div class="ctx-heading">Change request</div>
      <button type="button" data-act="toggle-method" ${method === "GET" || method === "POST" ? "" : "disabled"}>${toggleLabel}</button>
      <button type="button" data-act="get2post" ${method === "GET" ? "" : "disabled"}>Convert GET to POST</button>
      <button type="button" data-act="post2get" ${method === "POST" ? "" : "disabled"}>Convert POST to GET</button>
      <button type="button" data-act="json2xml" ${isJsonBody(body) ? "" : "disabled"}>Convert JSON body to XML</button>
      <button type="button" data-act="xml2json" ${isXmlBody(body) ? "" : "disabled"}>Convert XML body to JSON</button>
      <div class="ctx-sep"></div>
      <div class="ctx-heading">Change body encoding</div>
      <button type="button" data-act="body-form2json" ${bk === "form" ? "" : "disabled"}>URL-encoded form → JSON</button>
      <button type="button" data-act="body-form2multipart" ${bk === "form" ? "" : "disabled"}>URL-encoded form → multipart</button>
      <button type="button" data-act="body-json2form" ${bk === "json" ? "" : "disabled"}>JSON → URL-encoded form</button>
      <button type="button" data-act="body-json2multipart" ${bk === "json" ? "" : "disabled"}>JSON → multipart</button>
      <button type="button" data-act="body-multipart2form" ${bk === "multipart" ? "" : "disabled"}>multipart → URL-encoded form</button>
      <button type="button" data-act="body-multipart2json" ${bk === "multipart" ? "" : "disabled"}>multipart → JSON</button>
      <button type="button" data-act="body-toggle" ${bk ? "" : "disabled"}>Toggle body encoding</button>
      <div class="ctx-sep"></div>
      <button type="button" data-act="paste-url">Paste host / URL as request</button>
      <div class="ctx-sep"></div>
      <div class="ctx-heading">Convert selection</div>
      <button type="button" data-act="sel-url-encode" ${sel ? "" : "disabled"}>URL-encode selection</button>
      <button type="button" data-act="sel-url-decode" ${sel ? "" : "disabled"}>URL-decode selection</button>
      <button type="button" data-act="sel-html-encode" ${sel ? "" : "disabled"}>HTML-encode selection</button>
      <button type="button" data-act="sel-html-decode" ${sel ? "" : "disabled"}>HTML-decode selection</button>
      <button type="button" data-act="sel-b64-encode" ${sel ? "" : "disabled"}>Base64-encode selection</button>
      <button type="button" data-act="sel-b64-decode" ${sel ? "" : "disabled"}>Base64-decode selection</button>
      <button type="button" data-act="sel-hex-encode" ${sel ? "" : "disabled"}>Hex-encode selection</button>
      <button type="button" data-act="sel-hex-decode" ${sel ? "" : "disabled"}>Hex-decode selection</button>
      <div class="ctx-sep"></div>`;
  }
  html += `<div class="ctx-heading">Copy</div>
    <button type="button" data-act="copy-url">Copy URL</button>
    <button type="button" data-act="copy-curl">Copy as curl command</button>
    ${editable ? '<button type="button" data-act="copy-pretty">Copy prettified request</button>' : ""}
    <button type="button" data-act="copy-links">Copy links in response</button>
    <button type="button" data-act="add-scope">Add to scope</button>
    <div class="ctx-sep"></div>
    <div class="ctx-heading">Engagement tools</div>
    <button type="button" data-act="csrf-poc">CSRF PoC…</button>
    <button type="button" data-act="clickjack-poc">Clickjacking PoC…</button>
    <div class="ctx-sep"></div>
    <button type="button" data-act="open-browser">Open response in browser</button>`;
  return html;
}
function editorSelectionText(ta) {
  if (!ta || ta.selectionStart == null || ta.selectionEnd == null) return "";
  return ta.value.slice(ta.selectionStart, ta.selectionEnd) || "";
}
function transformEditorSelectionText(ta, fn, label) {
  const sel = editorSelectionText(ta);
  if (!sel) { toast("Select some text in the editor first", "error"); return false; }
  let out;
  try { out = fn(sel); } catch (e) { toast("Conversion failed: " + errorMsg(e), "error"); return false; }
  const start = ta.selectionStart, end = ta.selectionEnd;
  ta.value = ta.value.slice(0, start) + out + ta.value.slice(end);
  try { ta.setSelectionRange(start, start + out.length); } catch (_) {}
  ta.dispatchEvent(new Event("input", { bubbles: true }));
  toast("Converted selection: " + (label || "done"), "ok");
  return true;
}
function htmlEncodeText(v) { return String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;"); }
function htmlDecodeText(v) { const d = document.createElement("textarea"); d.innerHTML = String(v); return d.value; }
function hexEncodeText(v) { const b = new TextEncoder().encode(String(v)); let o = ""; for (let i = 0; i < b.length; i++) o += b[i].toString(16).padStart(2, "0"); return o; }
function hexDecodeText(v) { const h = String(v).replace(/\s+/g, ""); if (!/^[0-9a-fA-F]*$/.test(h) || h.length % 2) throw new Error("the selection is not valid hex"); const b = new Uint8Array(h.length / 2); for (let i = 0; i < b.length; i++) b[i] = parseInt(h.substr(i * 2, 2), 16); return new TextDecoder().decode(b); }
function selectionConvertFn(act) {
  switch (act) {
    case "sel-url-encode": return (v) => encodeURIComponent(v);
    case "sel-url-decode": return (v) => decodeURIComponent(v.replace(/\+/g, " "));
    case "sel-html-encode": return htmlEncodeText;
    case "sel-html-decode": return htmlDecodeText;
    case "sel-b64-encode": return hkB64Encode;
    case "sel-b64-decode": return hkB64Decode;
    case "sel-hex-encode": return hexEncodeText;
    case "sel-hex-decode": return hexDecodeText;
    default: return null;
  }
}
function selectionConvertLabel(act) {
  const m = { "sel-url-encode": "URL-encode", "sel-url-decode": "URL-decode", "sel-html-encode": "HTML-encode", "sel-html-decode": "HTML-decode", "sel-b64-encode": "Base64-encode", "sel-b64-decode": "Base64-decode", "sel-hex-encode": "Hex-encode", "sel-hex-decode": "Hex-decode" };
  return m[act] || act;
}
function rawRequestTextOfFlow(flow) {
  try { return rawTextOf(draftFromFlowRequest(flow), false); } catch (_) { return ""; }
}
async function pasteUrlAsRepeaterRequest(tab) {
  let text = "";
  try { text = String((await navigator.clipboard.readText()) || "").trim(); } catch (_) { toast("Clipboard unavailable", "error"); return; }
  if (!text) { toast("Clipboard is empty", "error"); return; }
  let raw = "";
  let pasteScheme = "";
  if (/^[A-Za-z]+ \S+ HTTP\/\d(\.\d)?/.test(text)) raw = text;
  else {
    let u;
    try { u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : "http://" + text); } catch (_) { toast("Clipboard does not contain a URL or HTTP request", "error"); return; }
    if (!/^https?:$/.test(u.protocol)) { toast("Only http:// and https:// URLs are supported", "error"); return; }
    const hp = u.port ? u.hostname + ":" + u.port : u.hostname;
    raw = "GET " + (u.pathname || "/") + (u.search || "") + " HTTP/1.1\nHost: " + hp + "\n\n";
    pasteScheme = u.protocol.replace(":", "");
  }
  const ta = document.querySelector("#rp-grid textarea.msg-textarea");
  if (!ta) { toast("Open a Repeater request tab first", "error"); return; }
  ta.value = raw;
  ta.dispatchEvent(new Event("input", { bubbles: true }));
  if (pasteScheme) {
    const sel = document.querySelector("#rp-scheme");
    if (sel && sel.value !== pasteScheme) { sel.value = pasteScheme; sel.dispatchEvent(new Event("change", { bubbles: true })); }
  }
  try { ta.focus(); } catch (_) {}
  toast("Pasted request from clipboard", "ok");
}
function responseLinks(flow) {
  const body = (flow && flow.response && flow.response.bodyText) || "";
  const out = [];
  const seen = new Set();
  const add = (v) => { const t = String(v || "").trim().replace(/[),.;]+$/, ""); if (t && !seen.has(t)) { seen.add(t); out.push(t); } };
  let m;
  const abs = /https?:\/\/[^\s"'<>\\)]+/g;
  while ((m = abs.exec(body)) !== null) add(m[0]);
  {
    const attr = /(?:href|action|src)\s*=\s*["']([^"'<>]+)["']/gi;
    while ((m = attr.exec(body)) !== null) add(m[1]);
  }
  return out;
}
async function sendRequestTextToDecoder(text) {
  const t = String(text || "");
  if (!t.trim()) { toast("Nothing to send to Decoder", "error"); return; }
  state.decoder.input = t;
  state.decoder.output = ""; state.decoder.error = ""; state.decoder.hints = [];
  switchTab("decoder");
  if (state.tab === "decoder") { try { renderDecoderView(); } catch (_) {} }
  toast("Sent to Decoder", "ok");
}
async function addRequestToScope(req) {
  const scheme = req && req.scheme === "https" ? "https" : "http";
  const host = String((req && req.host) || "").trim();
  if (!host) { toast("No target host to add to scope", "error"); return; }
  const port = Number(req.port) || defaultPort(scheme);
  const hostPort = requestHostHeaderValue(host, port, scheme) || host;
  const pattern = scheme + "://" + hostPort + "/*";
  const settings = clone(state.settings || {});
  const list = Array.isArray(settings.scopeInclude) ? settings.scopeInclude.slice() : [];
  const already = list.some((x) => String(x).trim() === pattern);
  if (already) { toast("Already in scope: " + pattern, "ok"); return; }
  list.push(pattern);
  settings.scopeInclude = list;
  try {
    state.settings = await App.SaveSettings(settings);
    toast("Added to scope: " + pattern, "ok");
  } catch (e) { toast(errorMsg(e), "error"); }
}
async function openResponseInBrowser(req) {
  const u = requestTargetUrl(req);
  try { await App.OpenExternalURL(u); toast("Opened in the system browser: " + u, "ok"); }
  catch (e) { toast(errorMsg(e), "error"); }
}
async function runRequestContextAction(act, opts) {
  const req = opts.req || {};
  const tab = opts.tab || null;
  const ta = opts.ta || null;
  if (act === "get2post" || act === "post2get") { if (tab) convertRepeaterMethodTo(tab, act === "get2post" ? "POST" : "GET"); return true; }
  if (act === "toggle-method") {
    if (tab) { const cur = String(req.method || "GET").toUpperCase(); convertRepeaterMethodTo(tab, cur === "POST" ? "GET" : "POST"); }
    return true;
  }
  if (act === "json2xml" || act === "xml2json") { if (tab) convertRepeaterBody(tab, act); return true; }
  if (act && act.indexOf("body-") === 0) { if (tab) convertRepeaterBodyEncoding(tab, act.slice(5)); return true; }
  if (act === "paste-url") { if (tab || ta) await pasteUrlAsRepeaterRequest(tab); return true; }
  if (act && act.indexOf("sel-") === 0) {
    const fn = selectionConvertFn(act);
    if (fn) { if (ta) transformEditorSelectionText(ta, fn, selectionConvertLabel(act)); else toast("Selection conversion needs an editable request editor", "error"); }
    return true;
  }
  if (act === "copy-pretty") {
    const raw = ta ? ta.value : "";
    if (!raw) { toast("Nothing to copy", "error"); return true; }
    copyTextToClipboard(raw, "Copied prettified request");
    return true;
  }
  if (act === "copy-links") {
    const links = responseLinks(tab ? tab.response : null);
    if (!links.length) { toast("No links found in the response", "ok"); return true; }
    copyTextToClipboard(links.join("\n"), "Copied " + links.length + " link(s)");
    return true;
  }
  if (act === "add-scope") { await addRequestToScope(req); return true; }
  if (act === "send-decoder") {
    let text = "";
    if (ta) text = editorSelectionText(ta) || ta.value || "";
    if (!text) text = rawRequestTextOfFlow(flowFromRequest(req, tab && tab.response ? tab.response : null));
    await sendRequestTextToDecoder(text);
    return true;
  }
  if (act === "open-browser") { await openResponseInBrowser(req); return true; }
  const flow = flowFromRequest(req, tab && tab.response ? tab.response : null);
  if (act === "copy-url") { copyTextToClipboard(requestTargetUrl(req), "Copied URL"); return true; }
  if (act === "copy-curl") { copyAsCurl(flow); return true; }
  if (act === "send-repeater") { await sendFlowToRepeater(flow); return true; }
  if (act === "send-intruder") { await sendFlowToIntruder(flow); return true; }
  if (act === "send-comparer") { await sendFlowToComparer(flow); return true; }
  if (act === "send-organizer") { await sendFlowToOrganizer(flow); return true; }
  if (act === "send-sequencer") { await sendFlowToSequencer(flow); return true; }
  if (act === "csrf-poc") { openPocFromRequest("csrf", req); return true; }
  if (act === "clickjack-poc") { openPocFromRequest("clickjack", req); return true; }
  return false;
}
// R79 P7: nested context menus are rendered in their own fixed element (#ctx-menu-sub) instead of
// inside #ctx-menu — #ctx-menu scrolls (overflow-y:auto), which clipped any child panel into a
// strip. Items: { act, label, checked, disabled } or { sep: true }.
function closeCtxSubmenu() {
  const sub = $("#ctx-menu-sub");
  if (!sub) return;
  sub.hidden = true;
  sub.innerHTML = "";
}
function openCtxSubmenu(anchor, items) {
  const sub = $("#ctx-menu-sub");
  if (!sub || !anchor) return null;
  sub.innerHTML = items.map((it) => it.sep ? `<div class="ctx-sep"></div>`
    : `<button type="button" data-sub-act="${esc(it.act || "")}" ${it.disabled ? "disabled" : ""}><span class="ctx-check">${it.checked ? "✓" : ""}</span>${esc(it.label)}</button>`).join("");
  sub.hidden = false;
  sub.style.left = "0px"; sub.style.top = "0px";
  const r = anchor.getBoundingClientRect();
  const w = sub.offsetWidth || 200, h = sub.offsetHeight || 120;
  // Open to the right of the row like a nested menu; flip left when it would leave the viewport.
  let left = r.right + 1;
  if (left + w > window.innerWidth - 6) left = Math.max(4, r.left - w - 1);
  let top = r.top - 5;
  if (top + h > window.innerHeight - 6) top = Math.max(4, window.innerHeight - h - 6);
  sub.style.left = Math.round(left) + "px";
  sub.style.top = Math.round(top) + "px";
  return sub;
}
function placeCtxMenu(menu, x, y) {
  menu.hidden = false;
  menu.style.left = "0px"; menu.style.top = "0px";
  const w = menu.offsetWidth || 230, h = menu.offsetHeight || 320;
  menu.style.left = Math.max(4, Math.min(x, window.innerWidth - w - 6)) + "px";
  menu.style.top = Math.max(4, Math.min(y, window.innerHeight - h - 6)) + "px";
}
function openRequestContextMenu(x, y, opts) {
  const menu = $("#ctx-menu");
  if (!menu) return;
  const editable = !!opts.editable && !!opts.tab;
  const ta = opts.ta || null;
  let hasSel = false;
  if (editable && ta) { try { hasSel = ta.selectionEnd > ta.selectionStart; } catch (_) {} }
  menu.innerHTML = requestContextItems(opts.req, editable, hasSel);
  placeCtxMenu(menu, x, y);
  menu.querySelectorAll("button[data-act]").forEach((b) => b.addEventListener("click", async (e) => {
    e.stopPropagation();
    menu.hidden = true;
    try { await runRequestContextAction(b.dataset.act, opts); } catch (err) { toast(errorMsg(err), "error"); }
  }));
}
function bindRequestContextMenus() {
  document.addEventListener("contextmenu", (e) => {
    const t = e.target;
    if (!t || !t.closest) return;
    if (t.closest("#ctx-menu, #project-menu, #shell-menu, #qs-root, .poc-modal, .hk-edit-modal, .modal, .ws-send-modal, .startup-modal, .app-dialog-overlay")) return;
    const formCtl = t.closest("input, select, textarea:not(.msg-textarea), button, a, label, summary");
    // Repeater tab items keep their own context menu (which now includes the request actions).
    if (t.closest(".rtab")) return;
    const pane = t.closest(".msg-pane");
    if (pane && pane.__msgEditor) {
      const ed = pane.__msgEditor;
      if (state.tab === "repeater" && pane.closest("#rp-grid")) {
        const tab = activeRepeaterTab(); if (!tab) return;
        try { ed.getDraft(); } catch (_) {}
        e.preventDefault(); e.stopPropagation();
        openRequestContextMenu(e.clientX, e.clientY, { req: clone(tab.request), editable: true, tab, ta: ed.root.querySelector('textarea.msg-textarea') });
        return;
      }
      if (ed.kind === "request" && !formCtl) {
        let draft = ed.draft;
        try { if (ed.editable && ed.getDraft) draft = ed.getDraft(); } catch (_) {}
        const req = reqFromDraft(draft);
        if (!req.host) return;
        e.preventDefault(); e.stopPropagation();
        openRequestContextMenu(e.clientX, e.clientY, { req, editable: false, tab: null });
        return;
      }
      return;
    }
    if (formCtl) return;
    // Blank workspace / tools row inside Repeater (not on a tab item or form control).
    if (state.tab === "repeater") {
      const inRepeater = t.closest("#view");
      if (!inRepeater) return;
      if (t.closest("#rp-toolbar, .rp-tools, .repeater-body, #repeater-tabs, #rp-grid, #rp-main")) {
        const tab = activeRepeaterTab(); if (!tab) return;
        if (state.repeaterEditors && state.repeaterEditors.req) { try { state.repeaterEditors.req.getDraft(); } catch (_) {} }
        e.preventDefault(); e.stopPropagation();
        openRequestContextMenu(e.clientX, e.clientY, { req: clone(tab.request), editable: true, tab, ta: state.repeaterEditors && state.repeaterEditors.req ? state.repeaterEditors.req.root.querySelector('textarea.msg-textarea') : null });
      }
    }
  }, false);
}
function openPocFromRequest(kind, req) {
  const p = state.poc;
  const isCsrf = kind !== "clickjack";
  p.kind = isCsrf ? "csrf" : "clickjack";
  p.flowId = 0;
  p.pocReq = clone(req);
  p.flowLabel = `${String(req.method || "GET").toUpperCase()} ${requestTargetUrl(req)}`;
  p.html = ""; p.mode = ""; p.error = ""; p.busy = false;
  if (!isCsrf) p.targetUrl = requestTargetUrl(req);
  closePocModal();
  const root = document.createElement("div");
  root.id = "poc-root";
  document.body.appendChild(root);
  renderPocModal();
  regeneratePoc();
}

// ===========================================================================
// HOTKEYS — Open Suite–style rebindable shortcuts (Settings → Hotkeys)
//   Model: an action list (name / category / default binding) like Open Suite's Hotkeys.ACTIONS,
//   user overrides stored per user (localStorage), a capture-phase key dispatcher, and a
//   Settings → Hotkeys page where an action is rebound by pressing the new key combo
//   (conflicts unassign the other action, defaults can be restored/cleared, filter over the table).
// ===========================================================================
const HOTKEYS_STORAGE_KEY = "dkproxy.hotkeys.v1";
const HOTKEY_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(String(navigator.platform || navigator.userAgent || ""));

function loadHotkeyOverrides() {
  try {
    const raw = window.localStorage.getItem(HOTKEYS_STORAGE_KEY);
    const obj = raw ? JSON.parse(raw) : {};
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return {};
    const out = {};
    for (const k of Object.keys(obj)) if (typeof obj[k] === "string") out[k] = obj[k];
    return out;
  } catch (_) { return {}; }
}
function persistHotkeyOverrides() {
  try { window.localStorage.setItem(HOTKEYS_STORAGE_KEY, JSON.stringify(state.hotkeys.overrides || {})); } catch (_) {}
}
function hotkeyDefault(a) { return (HOTKEY_MAC && a.macDef) ? a.macDef : (a.def || ""); }
function hotkeyBinding(a) {
  const ov = state.hotkeys.overrides || {};
  return Object.prototype.hasOwnProperty.call(ov, a.name) ? String(ov[a.name] || "") : hotkeyDefault(a);
}
function hotkeySetOverride(name, value) {
  const ov = state.hotkeys.overrides || (state.hotkeys.overrides = {});
  if (value === null || value === undefined) delete ov[name]; else ov[name] = String(value);
  persistHotkeyOverrides();
}
function hotkeyActionByName(name) { return HOTKEY_ACTIONS.find((a) => a.name === name) || null; }
function hotkeyMenuKbd(name) {
  const a = hotkeyActionByName(name);
  const b = a ? hotkeyBinding(a) : "";
  return b ? `<span class="menu-kbd">${esc(b)}</span>` : "";
}

// Key → canonical name (mirrors Open Suite's Hotkeys.text(): letters/digits + Equals/Minus/…).
function hotkeyKeyName(e) {
  const code = String(e.code || "");
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^F([1-9]|1[0-2])$/.test(code)) return code;
  const map = {
    Equal: "Equals", Minus: "Minus", Period: "Period", Comma: "Comma", Space: "Space", Backspace: "Backspace", Delete: "Delete",
    Enter: "Enter", NumpadEnter: "Enter", Tab: "Tab", ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right",
    Home: "Home", End: "End", PageUp: "PageUp", PageDown: "PageDown", BracketLeft: "[", BracketRight: "]", Backslash: "\\",
    Semicolon: ";", Quote: "'", Slash: "/", Backquote: "`", NumpadAdd: "Plus", NumpadSubtract: "Minus", NumpadDecimal: "Period",
  };
  if (map[code]) return map[code];
  const k = String(e.key || "");
  if (!k) return "";
  if (k === " ") return "Space";
  if (k.length === 1) return k.toUpperCase();
  if (k === "Esc") return "Escape";
  return k;
}
function hotkeyModifierOnly(e) {
  return ["Control", "Shift", "Alt", "Meta", "CapsLock", "AltGraph", "OS", "ContextMenu", "Dead", "Process", "Unidentified"].includes(String(e.key || ""));
}
function hotkeyEventToText(e) {
  if (!(e.ctrlKey || e.metaKey)) return "";
  const k = hotkeyKeyName(e);
  if (!k) return "";
  return "Ctrl+" + (e.shiftKey ? "Shift+" : "") + (e.altKey ? "Alt+" : "") + k;
}

// ---- text-editing helpers (used by the Edit-category actions) ----
function hotkeyEditableTarget() {
  const el = document.activeElement;
  if (!el) return null;
  if (el.tagName === "TEXTAREA") return el;
  if (el.tagName === "INPUT") {
    const t = String(el.type || "text").toLowerCase();
    return ["text", "search", "url", "tel", "email", "password", "number"].includes(t) ? el : null;
  }
  if (el.isContentEditable) return el;
  return null;
}
function hotkeyFocusedEditor() {
  const el = document.activeElement;
  if (!el || !el.closest) return null;
  const pane = el.closest(".msg-pane");
  return pane && pane.__msgEditor ? pane.__msgEditor : null;
}
function hkB64Encode(s) {
  const bytes = new TextEncoder().encode(String(s));
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}
function hkB64Decode(s) {
  const clean = String(s).replace(/\s+/g, "");
  if (!clean) return "";
  let bin;
  try { bin = atob(clean); } catch (_) { throw new Error("the selection is not valid Base64"); }
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}
function hotkeyTransform(fn) {
  const el = hotkeyEditableTarget();
  if (!el) return false;
  if (el.tagName === "TEXTAREA" || el.tagName === "INPUT") {
    const start = el.selectionStart == null ? el.value.length : el.selectionStart;
    const end = el.selectionEnd == null ? el.value.length : el.selectionEnd;
    const sel = el.value.slice(start, end);
    if (!sel) return false;
    let out;
    try { out = fn(sel); } catch (err) { toast("Hotkey failed: " + errorMsg(err), "error"); return true; }
    if (out === null || out === undefined) return true;
    el.value = el.value.slice(0, start) + out + el.value.slice(end);
    try { el.setSelectionRange(start, start + out.length); } catch (_) {}
    el.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  }
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount || sel.isCollapsed) return false;
  let out;
  try { out = fn(sel.toString()); } catch (err) { toast("Hotkey failed: " + errorMsg(err), "error"); return true; }
  if (out === null || out === undefined) return true;
  const range = sel.getRangeAt(0);
  range.deleteContents();
  const node = document.createTextNode(out);
  range.insertNode(node);
  sel.removeAllRanges();
  const r2 = document.createRange(); r2.setStartAfter(node); r2.collapse(true); sel.addRange(r2);
  el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: out }));
  return true;
}
function hotkeyDeleteLine() {
  const el = hotkeyEditableTarget();
  if (!el || (el.tagName !== "TEXTAREA" && el.tagName !== "INPUT")) return false;
  const v = el.value;
  const pos = el.selectionStart == null ? v.length : el.selectionStart;
  let ls = v.lastIndexOf("\n", Math.max(0, pos - 1));
  ls = ls < 0 ? 0 : ls + 1;
  let le = v.indexOf("\n", pos);
  const hadNL = le >= 0;
  if (le < 0) le = v.length;
  if (!hadNL && ls > 0) ls -= 1; // last line: drop its leading newline too
  el.value = v.slice(0, ls) + v.slice(le + (hadNL ? 1 : 0));
  const p = Math.min(ls, el.value.length);
  try { el.setSelectionRange(p, p); } catch (_) {}
  el.dispatchEvent(new Event("input", { bubbles: true }));
  return true;
}
function hotkeyEditorFind() {
  const ed = hotkeyFocusedEditor();
  if (!ed) return false;
  ed.openFind();
  return true;
}
function hotkeyEditorFindStep(delta) {
  const ed = hotkeyFocusedEditor();
  if (!ed) return false;
  if (!ed.findOpen) { ed.openFind(); return true; }
  const ae = document.activeElement;
  const keep = !!(ae && ae.classList && ae.classList.contains("find-input"));
  ed.applyFind(delta, keep);
  return true;
}

// ---- context helpers for the Send / Export / Intercept actions ----
function hotkeySelectedFlow() {
  if (state.tab === "proxy" && state.proxySub === "history" && state.selectedFlow && state.selectedFlow.id) return state.selectedFlow;
  return null;
}
// The message the Send / Export hotkeys act on. Burp's Ctrl+I sends the request that is in front,
// so outside Proxy → HTTP history the active Repeater tab's draft is the one: Ctrl+I (to Intruder),
// Ctrl+O (to Organizer), Ctrl+R (a new Repeater tab) and Copy URL / curl all work from Repeater.
function hotkeyContextFlow() {
  const f = hotkeySelectedFlow();
  if (f) return f;
  if (state.tab === "repeater") {
    const tab = activeRepeaterTab();
    if (tab && tab.request && (tab.request.host || tab.request.path)) {
      const hist = state.repeater.historyByTabId[tab.id] || [];
      const viewResp = tab.viewHistory != null && hist[tab.viewHistory] ? hist[tab.viewHistory].flow : tab.response;
      return repeaterSendFlow(tab.request, viewResp || tab.response);
    }
  }
  return null;
}
function hotkeyInterceptReady() {
  return state.tab === "proxy" && state.proxySub === "intercept" && Array.isArray(state.intercepts) && state.intercepts.length > 0;
}
function hotkeyRunCommand(id) {
  const c = quickCommands().find((x) => x.id === id);
  if (!c) return false;
  Promise.resolve().then(() => c.run()).catch((e) => toast(errorMsg(e), "error"));
  return true;
}
function hotkeyGoTab(tabId) {
  const c = quickCommands().find((x) => x.id === "go-" + tabId);
  if (c) { Promise.resolve().then(() => c.run()).catch((e) => toast(errorMsg(e), "error")); return true; }
  switchTab(tabId);
  return true;
}
function hotkeyStepTab(delta) {
  const i = TABS.findIndex((t) => t.id === state.tab);
  if (i < 0) return false;
  const next = TABS[(i + delta + TABS.length) % TABS.length];
  if (next && next.id !== state.tab) { if (state.tab === "settings") state.settingsPage = "general"; switchTab(next.id); }
  return true;
}
function hotkeySendFlow(kind) {
  const f = hotkeyContextFlow();
  if (!f) return false;
  let p = null;
  if (kind === "repeater") p = sendFlowToRepeater(f);
  else if (kind === "intruder") p = sendFlowToIntruder(f);
  else if (kind === "organizer") p = sendFlowToOrganizer(f);
  else return false;
  Promise.resolve(p).catch((e) => toast(errorMsg(e), "error"));
  return true;
}
function hotkeyCopyFlowUrl() {
  const f = hotkeyContextFlow();
  if (!f) return false;
  const url = f.url || ((f.scheme || "http") + "://" + (f.host || "") + (f.path || "/"));
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(() => toast("URL copied to clipboard", "ok")).catch(() => toast("Could not copy URL", "error"));
  else toast(url, "ok");
  return true;
}
function hotkeyCopyFlowCurl() {
  const f = hotkeyContextFlow();
  if (!f) return false;
  Promise.resolve(copyAsCurl(f)).catch((e) => toast(errorMsg(e), "error"));
  return true;
}

// ---- The actions: name / category / default binding. Defaults follow Open Suite's
// Settings → User interface → Hotkeys table where dkproxy has the same action; actions without
// an Open Suite default are left unbound for the user to assign. ----
const HOTKEY_ACTIONS = [
  // Switch tab — Open Suite defaults: Proxy Ctrl+Shift+P, Repeater Ctrl+Shift+R, Logger Ctrl+Shift+L,
  // Organizer Ctrl+Shift+O. Intruder is Ctrl+Shift+I (Burp's Intruder shortcut; the Chromium-host
  // build swallows it at the OS level before Chrome's DevTools sees it — see hotkeys_windows.go).
  { name: "Go to Dashboard", category: "Switch tab", def: "", run: () => hotkeyGoTab("dashboard") },
  { name: "Go to Target", category: "Switch tab", def: "", run: () => hotkeyGoTab("target") },
  { name: "Go to Proxy", category: "Switch tab", def: "Ctrl+Shift+P", run: () => hotkeyGoTab("proxy") },
  { name: "Go to Proxy > HTTP history", category: "Switch tab", def: "", run: () => hotkeyRunCommand("go-history") },
  { name: "Go to Proxy > Intercept", category: "Switch tab", def: "", run: () => hotkeyRunCommand("go-intercept") },
  { name: "Go to Proxy > WebSockets history", category: "Switch tab", def: "", run: () => hotkeyRunCommand("go-websockets") },
  { name: "Go to Proxy > Match and replace", category: "Switch tab", def: "", run: () => hotkeyRunCommand("go-matchreplace") },
  { name: "Go to Issues", category: "Switch tab", def: "", run: () => hotkeyRunCommand("go-issues") },
  { name: "Go to Intruder", category: "Switch tab", def: "Ctrl+Shift+I", run: () => hotkeyGoTab("intruder") },
  { name: "Go to Repeater", category: "Switch tab", def: "Ctrl+Shift+R", run: () => hotkeyGoTab("repeater") },
  { name: "Go to Collaborator", category: "Switch tab", def: "", run: () => hotkeyGoTab("collaborator") },
  { name: "Go to Sequencer", category: "Switch tab", def: "", run: () => hotkeyGoTab("sequencer") },
  { name: "Go to Decoder", category: "Switch tab", def: "", run: () => hotkeyGoTab("decoder") },
  { name: "Go to Comparer", category: "Switch tab", def: "", run: () => hotkeyGoTab("comparer") },
  { name: "Go to Logger", category: "Switch tab", def: "Ctrl+Shift+L", run: () => hotkeyGoTab("logger") },
  { name: "Go to Organizer", category: "Switch tab", def: "Ctrl+Shift+O", run: () => hotkeyGoTab("organizer") },
  { name: "Go to Agents", category: "Switch tab", def: "", run: () => hotkeyGoTab("agents") },
  { name: "Go to Locator", category: "Switch tab", def: "", run: () => hotkeyGoTab("locator") },
  { name: "Go to Extensions", category: "Switch tab", def: "", run: () => hotkeyGoTab("extensions") },
  { name: "Go to Discover", category: "Switch tab", def: "", run: () => hotkeyGoTab("discover") },
  // Tab
  { name: "Go to next tab", category: "Tab", def: "Ctrl+Equals", run: () => hotkeyStepTab(1) },
  { name: "Go to previous tab", category: "Tab", def: "Ctrl+Minus", run: () => hotkeyStepTab(-1) },
  // Open
  { name: "Open search window", category: "Open", def: "Ctrl+K", run: () => { if (state.quickSearch.open) closeQuickSearch(); else qsOpen("all"); return true; } },
  { name: "Open command palette", category: "Open", def: "Ctrl+Shift+K", run: () => { if (state.quickSearch.open) closeQuickSearch(); else qsOpen("commands"); return true; } },
  { name: "Open settings window", category: "Open", def: "", run: () => { switchTab("settings"); return true; } },
  { name: "Open hotkeys settings", category: "Open", def: "", run: () => openSettingsPage("hotkeys") },
  { name: "Open new scan launcher", category: "Open", def: "", run: () => { openScanWizard(); return true; } },
  // Intercept
  { name: "Toggle interception on/off", category: "Intercept", def: "Ctrl+T", run: () => hotkeyRunCommand("toggle-intercept") },
  { name: "Forward intercepted message", category: "Intercept", def: "Ctrl+F", run: () => { if (hotkeyEditableTarget()) return false; if (!hotkeyInterceptReady()) return false; interceptAction("resume", false); return true; } },
  { name: "Forward all intercepted messages", category: "Intercept", def: "", run: () => { if (!hotkeyInterceptReady()) return false; interceptAction("resume", true); return true; } },
  { name: "Drop intercepted message", category: "Intercept", def: "", run: () => { if (hotkeyEditableTarget()) return false; if (!hotkeyInterceptReady()) return false; interceptAction("drop", false); return true; } },
  { name: "Drop all intercepted messages", category: "Intercept", def: "", run: () => { if (!hotkeyInterceptReady()) return false; interceptAction("drop", true); return true; } },
  // Repeater / Create
  { name: "Send Repeater request", category: "Repeater", def: "Ctrl+Space", macDef: "Ctrl+Enter", run: () => { if (state.tab !== "repeater" || state.repeater.busy || !activeRepeaterTab()) return false; sendCurrentRepeater(); return true; } },
  { name: "New Repeater tab", category: "Create", def: "", run: () => hotkeyRunCommand("new-repeater") },
  // Send (acts on the selected flow in Proxy → HTTP history)
  { name: "Send to Repeater", category: "Send", def: "Ctrl+R", run: () => hotkeySendFlow("repeater") },
  { name: "Send to Intruder", category: "Send", def: "Ctrl+I", run: () => hotkeySendFlow("intruder") },
  { name: "Send to Organizer", category: "Send", def: "Ctrl+O", run: () => hotkeySendFlow("organizer") },
  // Export
  { name: "Copy URL", category: "Export", def: "", run: () => hotkeyCopyFlowUrl() },
  { name: "Copy as curl command (bash)", category: "Export", def: "", run: () => hotkeyCopyFlowCurl() },
  // Edit — text editing inside a focused message editor or text field
  { name: "Base64-encode", category: "Edit", def: "Ctrl+B", run: () => hotkeyTransform((s) => hkB64Encode(s)) },
  { name: "Base64-decode", category: "Edit", def: "Ctrl+Shift+B", run: () => hotkeyTransform((s) => hkB64Decode(s)) },
  { name: "URL-encode key characters", category: "Edit", def: "Ctrl+U", run: () => hotkeyTransform((s) => encodeURIComponent(s)) },
  { name: "URL-decode", category: "Edit", def: "Ctrl+Shift+U", run: () => hotkeyTransform((s) => { try { return decodeURIComponent(s); } catch (_) { throw new Error("the selection is not valid URL encoding"); } }) },
  { name: "Delete line", category: "Edit", def: "Ctrl+D", run: () => hotkeyDeleteLine() },
  { name: "Search in editor", category: "Edit", def: "Ctrl+S", run: () => hotkeyEditorFind() },
  { name: "Next search result in editor", category: "Edit", def: "Ctrl+Period", run: () => hotkeyEditorFindStep(1) },
  { name: "Previous search result in editor", category: "Edit", def: "Ctrl+Comma", run: () => hotkeyEditorFindStep(-1) },
  // Scan
  { name: "Run passive scan", category: "Scan", def: "", run: () => hotkeyRunCommand("run-passive") },
  // View
  { name: "Toggle theme", category: "View", def: "", run: () => { cycleTheme(); return true; } },
];

// Capture-phase dispatcher: one bound combo → one action. Returns without preventing the default
// when the action declines the current context (e.g. Forward outside the intercept view, or a
// text-editing action with no text field focused).
function initHotkeys() {
  document.addEventListener("keydown", (e) => {
    try {
      if (e.defaultPrevented) return;
      if (!(e.ctrlKey || e.metaKey)) return;
      if (e.isComposing) return;
      const tgt = e.target;
      if (tgt && tgt.closest && tgt.closest("#hk-edit-overlay")) return;
      if (document.getElementById("hk-edit-overlay")) return;
      const pressed = hotkeyEventToText(e);
      if (!pressed) return;
      const a = HOTKEY_ACTIONS.find((x) => hotkeyBinding(x) === pressed);
      if (!a) return;
      if (state.quickSearch && state.quickSearch.open && a.name !== "Open search window" && a.name !== "Open command palette") return;
      e.preventDefault();
      if (e.repeat) return;
      const handled = a.run({ editable: !!hotkeyEditableTarget(), editor: hotkeyFocusedEditor(), event: e });
      if (handled === false) return;
      if (handled && typeof handled.catch === "function") handled.catch((err) => toast(errorMsg(err), "error"));
    } catch (err) { /* a hotkey must never break typing */ }
  }, true);
}

// ---- Settings → Hotkeys page ----
// Wave B (B2) — filter the grouped settings navigation (Burp's Settings dialog search). Hides
// non-matching pages and any group heading left empty; Clear / Esc restore the full list.
function bindSettingsNavFilter(view) {
  const inp = view && view.querySelector ? view.querySelector("#settings-nav-filter") : null;
  if (!inp) return;
  const side = inp.closest(".settings-side");
  const clear = view.querySelector("#settings-nav-clear");
  const empty = view.querySelector("#settings-nav-empty");
  const apply = () => {
    const q = String(inp.value || "").trim().toLowerCase();
    if (clear) clear.hidden = !q;
    let any = 0;
    if (side) {
      side.querySelectorAll(".settings-group").forEach((g) => {
        const groupLabel = (g.textContent || "").toLowerCase();
        let groupHas = false;
        let el = g.nextElementSibling;
        while (el && !el.classList.contains("settings-group")) {
          if (el.classList.contains("snav")) {
            const match = !q || groupLabel.includes(q) || (el.textContent || "").toLowerCase().includes(q);
            el.style.display = match ? "" : "none";
            if (match) groupHas = true;
          }
          el = el.nextElementSibling;
        }
        g.style.display = groupHas ? "" : "none";
        if (groupHas) any++;
      });
    }
    if (empty) empty.hidden = any > 0;
  };
  inp.addEventListener("input", apply);
  inp.addEventListener("keydown", (e) => { if (e.key === "Escape") { inp.value = ""; apply(); } });
  if (clear) clear.addEventListener("click", () => { inp.value = ""; apply(); inp.focus(); });
}
function bindSettingsSideNav(view) {
  bindSettingsNavFilter(view);
  const scope = view && view.querySelectorAll ? view : document;
  scope.querySelectorAll(".settings-side [data-settings-page]").forEach((el) => {
    const go = () => {
      const page = settingsNavHas(el.dataset.settingsPage) ? el.dataset.settingsPage : "general";
      if (state.settingsPage === page) return;
      state.settingsPage = page;
      renderSettingsView(view && view.id && view.id !== "view" ? view : undefined);
      renderShellMenu();
    };
    el.addEventListener("click", go);
    el.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); } });
  });
}
function renderHotkeysSettingsView(view) {
  const hk = state.hotkeys;
  view.innerHTML = `<div class="settings-wrap">
      <div class="settings-cols">
        <div class="settings-side">${settingsSideNavHtml("hotkeys")}</div>
        <div class="settings-card settings-hotkeys" id="hotkeys-card">
          <h2>Hotkeys</h2>
          <p class="desc">Keyboard shortcuts for common actions. Bindings are saved for this user (not the project) and apply everywhere in the app.</p>
          <div class="hk-toolbar">
            <input type="text" id="hk-search" placeholder="Filter actions, categories or hotkeys…" value="${esc(hk.search || "")}" spellcheck="false" autocomplete="off" style="width:260px">
            <span class="muted small" id="hk-count"></span>
            <span class="spacer"></span>
            <button type="button" class="btn sm" id="hk-reset-all">Reset all to defaults</button>
          </div>
          <div class="hk-note">Double-click an action to give it a different hotkey. Every hotkey must include the Control key (the Command key on a Mac) and may add modifiers such as Shift.</div>
          <div class="table-wrap hk-table-wrap"><table class="data-table hk-table" id="hotkeys-table"><thead><tr><th>Action</th><th>Category</th><th>Hotkey</th></tr></thead><tbody id="hk-tbody"></tbody></table></div>
          <div class="hk-legacy-note muted small">The message editors also keep <b>Ctrl+F</b> for Find; clipboard, undo/redo and caret movement stay native to text fields. Open Suite actions that have no dkproxy equivalent (detached windows, tab groups, WebSocket tab actions) are not listed.</div>
        </div>
      </div>
    </div>`;
  bindSettingsSideNav(view);
  const search = $("#hk-search");
  if (search) search.addEventListener("input", () => { state.hotkeys.search = search.value; renderHotkeyRows(); });
  const resetAll = $("#hk-reset-all");
  if (resetAll) resetAll.addEventListener("click", () => {
    state.hotkeys.overrides = {};
    persistHotkeyOverrides();
    renderHotkeyRows();
    renderShellMenu();
    toast("All hotkeys reset to defaults", "ok");
  });
  renderHotkeyRows();
}
function hotkeyVisibleActions() {
  const q = String((state.hotkeys && state.hotkeys.search) || "").trim().toLowerCase();
  return HOTKEY_ACTIONS.filter((a) => !q || `${a.name} ${a.category} ${hotkeyBinding(a)}`.toLowerCase().includes(q));
}
function renderHotkeyRows() {
  const tbody = $("#hk-tbody");
  if (!tbody) return;
  const list = hotkeyVisibleActions();
  const total = HOTKEY_ACTIONS.length;
  const overrides = state.hotkeys.overrides || {};
  const cnt = $("#hk-count");
  if (cnt) cnt.textContent = `${list.length} of ${total} action${total === 1 ? "" : "s"}${Object.keys(overrides).length ? ` · ${Object.keys(overrides).length} custom` : ""}`;
  if (!list.length) { tbody.innerHTML = `<tr><td colspan="3"><div class="collab-empty"><b>No actions match</b><span>Clear the filter to see every hotkey.</span></div></td></tr>`; return; }
  tbody.innerHTML = list.map((a) => {
    const b = hotkeyBinding(a);
    const custom = Object.prototype.hasOwnProperty.call(overrides, a.name);
    return `<tr data-hk-name="${esc(a.name)}" class="hk-row${custom ? " hk-custom" : ""}" tabindex="0" title="Double-click to change this hotkey"><td><span class="hk-action-name">${esc(a.name)}</span>${custom ? `<span class="hk-custom-tag" title="Custom binding">custom</span>` : ""}</td><td class="hk-cat">${esc(a.category)}</td><td><span class="hk-pill${b ? "" : " hk-none"}">${esc(b || "—")}</span></td></tr>`;
  }).join("");
  tbody.querySelectorAll("tr.hk-row").forEach((tr) => {
    tr.addEventListener("dblclick", () => openHotkeyEdit(tr.dataset.hkName));
    tr.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); openHotkeyEdit(tr.dataset.hkName); } });
  });
}
function closeHotkeyEdit() {
  const root = document.getElementById("hk-edit-overlay");
  if (root) root.remove();
  state.hotkeys.editing = null;
}
function openHotkeyEdit(name) {
  const a = hotkeyActionByName(name);
  if (!a) return;
  closeHotkeyEdit();
  state.hotkeys.editing = name;
  const root = document.createElement("div");
  root.id = "hk-edit-overlay"; root.className = "hk-edit-overlay";
  root.innerHTML = `<div class="hk-edit-modal" role="dialog" aria-modal="true" aria-label="Edit hotkey">
      <div class="hk-edit-head"><b>Edit hotkey</b><span class="pill">${esc(a.category)}</span><span class="spacer"></span><button type="button" class="btn sm" id="hk-edit-x" title="Close">Close</button></div>
      <div class="hk-edit-body">
        <div class="hk-edit-label">Press the new hotkey for “<b>${esc(a.name)}</b>”:</div>
        <input type="text" id="hk-capture" class="hk-capture mono" readonly value="${esc(hotkeyBinding(a))}" placeholder="Press Ctrl + a key…" aria-label="New hotkey" spellcheck="false" autocomplete="off">
        <div class="hk-problem" id="hk-problem" aria-live="polite"> </div>
        <div class="muted small hk-edit-hint">The hotkey must include the Control key (the Command key on a Mac) and may add Shift or Alt. Current default: <span class="mono">${esc(hotkeyDefault(a) || "none")}</span>.</div>
        <div class="hk-actions"><button type="button" class="btn sm" id="hk-reset-default">Reset to default</button><button type="button" class="btn sm" id="hk-clear">Clear</button><span class="spacer"></span><button type="button" class="btn primary" id="hk-save">Save</button><button type="button" class="btn" id="hk-cancel">Cancel</button></div>
      </div>
    </div>`;
  document.body.appendChild(root);
  const cap = $("#hk-capture"), problem = $("#hk-problem");
  const setProblem = (msg, warn) => { problem.textContent = msg || " "; problem.className = "hk-problem" + (warn ? " warn" : ""); };
  cap.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeHotkeyEdit(); return; }
    if (e.key === "Tab") return;
    if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); saveHotkeyEdit(); return; }
    if (hotkeyModifierOnly(e)) { e.stopPropagation(); return; }
    e.preventDefault(); e.stopPropagation();
    const pressed = hotkeyEventToText(e);
    if (!pressed) { setProblem(HOTKEY_MAC ? "A hotkey must use the Command or Control key." : "A hotkey must use the Control key.", true); return; }
    cap.value = pressed;
    const other = HOTKEY_ACTIONS.find((o) => o.name !== a.name && hotkeyBinding(o) === pressed);
    if (other) setProblem(`Already assigned to “${other.name}”, which will be unassigned.`, true); else setProblem(" ");
  });
  root.addEventListener("mousedown", (e) => { if (e.target === root) closeHotkeyEdit(); });
  $("#hk-edit-x").addEventListener("click", closeHotkeyEdit);
  $("#hk-cancel").addEventListener("click", closeHotkeyEdit);
  $("#hk-reset-default").addEventListener("click", () => { cap.value = hotkeyDefault(a); setProblem(" "); cap.focus(); });
  $("#hk-clear").addEventListener("click", () => { cap.value = ""; setProblem(" "); cap.focus(); });
  $("#hk-save").addEventListener("click", saveHotkeyEdit);
  cap.focus(); cap.select();
}
function saveHotkeyEdit() {
  const name = state.hotkeys.editing;
  const a = name ? hotkeyActionByName(name) : null;
  if (!a) { closeHotkeyEdit(); return; }
  const cap = $("#hk-capture");
  const chosen = String(cap ? cap.value : "").trim();
  if (chosen) {
    for (const other of HOTKEY_ACTIONS) {
      if (other.name !== a.name && hotkeyBinding(other) === chosen) hotkeySetOverride(other.name, "");
    }
  }
  if (chosen === hotkeyDefault(a)) hotkeySetOverride(a.name, null); else hotkeySetOverride(a.name, chosen);
  closeHotkeyEdit();
  renderHotkeyRows();
  renderShellMenu();
  toast(chosen ? `Hotkey for “${a.name}” set to ${chosen}` : `Hotkey cleared for “${a.name}”`, "ok");
}

// ===========================================================================
// ENGAGEMENT PoCs — CSRF self-submitting form/fetch + clickjacking overlay (P5)
// ===========================================================================
function syncPocInputs() {
  const p = state.poc;
  const auto = $("#poc-auto"); if (auto) p.autoSubmit = auto.checked;
  const target = $("#poc-target"); if (target) p.targetUrl = target.value;
  const op = $("#poc-opacity"); if (op) p.opacity = Number(op.value);
  const ox = $("#poc-offx"); if (ox) p.offsetX = Number(ox.value);
  const oy = $("#poc-offy"); if (oy) p.offsetY = Number(oy.value);
  const decoy = $("#poc-decoy"); if (decoy) p.decoyText = decoy.value;
}

function closePocModal() {
  const root = document.getElementById("poc-root");
  if (root) root.remove();
}

function openPocModal(kind, flow) {
  if (!flow || !flow.id) { toast("Select a flow first", "error"); return; }
  const p = state.poc;
  p.kind = kind === "clickjack" ? "clickjack" : "csrf";
  p.flowId = flow.id;
  p.pocReq = null;
  p.flowLabel = `${String(flow.method || "").toUpperCase()} ${flow.url || ""}`.trim();
  p.html = ""; p.mode = ""; p.error = ""; p.busy = false;
  if (p.kind === "clickjack") p.targetUrl = flow.url || p.targetUrl || "";
  closePocModal();
  const root = document.createElement("div");
  root.id = "poc-root";
  document.body.appendChild(root);
  renderPocModal();
  regeneratePoc();
}

function renderPocModal() {
  const root = document.getElementById("poc-root");
  if (!root) return;
  const p = state.poc;
  const isCsrf = p.kind === "csrf";
  root.innerHTML = `<div class="poc-overlay" id="poc-overlay"><div class="poc-modal" role="dialog" aria-modal="true" aria-label="${isCsrf ? "CSRF proof of concept" : "Clickjacking proof of concept"}">
    <div class="poc-head"><b>${isCsrf ? "CSRF proof of concept" : "Clickjacking proof of concept"}</b><span class="pill">${p.flowId ? `Flow #${p.flowId}` : "Request"}</span><span class="muted small mono poc-flow" title="${esc(p.flowLabel)}">${esc(p.flowLabel)}</span><span class="spacer"></span><button type="button" class="btn sm" id="poc-close">Close</button></div>
    <div class="poc-body">
      ${isCsrf
        ? `<div class="poc-options"><label class="inline"><input type="checkbox" id="poc-auto" ${p.autoSubmit ? "checked" : ""}> Auto-submit the form on load</label><span class="muted small">GET and form/multipart POSTs become a self-submitting HTML form; other methods or bodies (JSON, XML, PUT/PATCH/DELETE…) become a fetch() call. Only use on systems you are authorised to test.</span></div>`
        : `<div class="poc-options poc-cj-opts"><label class="seq-field grow">Target URL <input type="text" id="poc-target" value="${esc(p.targetUrl || "")}" spellcheck="false"></label><label class="seq-field">Opacity % <input type="number" id="poc-opacity" min="0" max="100" value="${esc(String(Math.round(Number(p.opacity) || 0)))}" style="width:68px"></label><label class="seq-field">Offset X <input type="number" id="poc-offx" min="-2000" max="2000" value="${esc(String(Math.round(Number(p.offsetX) || 0)))}" style="width:78px"></label><label class="seq-field">Offset Y <input type="number" id="poc-offy" min="-2000" max="2000" value="${esc(String(Math.round(Number(p.offsetY) || 0)))}" style="width:78px"></label><label class="seq-field grow">Decoy text <input type="text" id="poc-decoy" value="${esc(p.decoyText || "Click here")}" spellcheck="false"></label></div>`}
      <div class="poc-actions"><button type="button" class="btn primary" id="poc-regen">Regenerate</button><button type="button" class="btn" id="poc-copy" ${p.html ? "" : "disabled"}>Copy HTML</button><button type="button" class="btn" id="poc-save" ${p.html ? "" : "disabled"}>Save HTML…</button><span class="poc-mode muted small" id="poc-mode"></span><span class="poc-error seq-err small" id="poc-error"></span></div>
      <textarea id="poc-html" class="poc-pre" readonly spellcheck="false" aria-label="Generated HTML"></textarea>
      <div class="hint">${isCsrf ? "Host or open this HTML on another origin while logged in to the target. SameSite cookies, CSRF tokens and Origin checks may still block the request — that is what the test reveals. fetch() PoCs use no-cors, so cross-origin responses are opaque; check the target's state or logs." : "Open the saved HTML in a browser. If the target renders inside the frame, it may be clickjacking-prone; a blank frame usually means X-Frame-Options or CSP frame-ancestors blocked framing. Adjust opacity and offsets so the decoy lines up over the target control."}</div>
    </div></div></div>`;
  updatePocOutput();
  const overlay = $("#poc-overlay");
  overlay.addEventListener("mousedown", (e) => { if (e.target === overlay) closePocModal(); });
  $("#poc-close").addEventListener("click", closePocModal);
  if (isCsrf) {
    $("#poc-auto").addEventListener("change", (e) => { p.autoSubmit = e.target.checked; regeneratePoc(); });
  } else {
    for (const id of ["#poc-target", "#poc-opacity", "#poc-offx", "#poc-offy", "#poc-decoy"]) {
      const el = $(id); if (el) el.addEventListener("input", syncPocInputs);
    }
  }
  $("#poc-regen").addEventListener("click", () => { syncPocInputs(); regeneratePoc(); });
  $("#poc-copy").addEventListener("click", async () => {
    if (!p.html) return;
    try { await navigator.clipboard.writeText(p.html); toast("PoC HTML copied to clipboard", "ok"); }
    catch (e) { toast("Clipboard unavailable: " + errorMsg(e), "error"); }
  });
  $("#poc-save").addEventListener("click", async () => {
    if (!p.html) return;
    try { const path = await App.SavePocHTML(p.kind, p.html); if (path) toast("PoC saved: " + path, "ok"); }
    catch (e) { if (!/cancel/i.test(errorMsg(e))) toast(errorMsg(e), "error"); }
  });
}

function updatePocOutput() {
  const p = state.poc;
  const ta = $("#poc-html");
  if (ta) ta.value = p.html || "";
  const mode = $("#poc-mode");
  if (mode) mode.textContent = p.busy ? "Generating…" : (p.error ? "" : (p.mode ? (p.kind === "clickjack" ? "Mode: iframe overlay" : "Mode: " + p.mode) : ""));
  const err = $("#poc-error");
  if (err) err.textContent = p.error || "";
  const copy = $("#poc-copy"), save = $("#poc-save");
  if (copy) copy.disabled = !p.html || !!p.busy;
  if (save) save.disabled = !p.html || !!p.busy;
}

async function regeneratePoc() {
  const p = state.poc;
  p.busy = true; p.error = "";
  updatePocOutput();
  try {
    if (p.kind === "csrf") {
      const r = p.pocReq ? await App.GenerateCsrfPocFromRequest(p.pocReq, !!p.autoSubmit) : await App.GenerateCsrfPoc(p.flowId, !!p.autoSubmit);
      p.html = r.html || ""; p.mode = r.mode || ""; p.error = r.error || "";
    } else {
      const r = await App.GenerateClickjackPoc({
        flowId: p.flowId, targetUrl: p.targetUrl || "", opacity: Math.round(Number(p.opacity) || 0),
        offsetX: Math.round(Number(p.offsetX) || 0), offsetY: Math.round(Number(p.offsetY) || 0), decoyText: p.decoyText || "",
      });
      p.html = r.html || ""; p.mode = "iframe"; p.error = r.error || "";
    }
  } catch (e) { p.error = errorMsg(e); p.html = ""; p.mode = ""; }
  p.busy = false;
  updatePocOutput();
}

// ===========================================================================
// LOCATOR — project traffic search: text, comments, scripts, references, parameters (P4)
// ===========================================================================
const LOCATOR_HINTS = {
  text: "Searches the selected parts of each flow. Pattern is required; Invert returns flows that do NOT contain it. Regex uses Go RE2; otherwise literal text.",
  comments: "Extracts HTML <!-- -->, JS/CSS /* */ and // comments from response bodies. Pattern is optional and narrows the extracted comments (Regex/Match case apply).",
  scripts: "Extracts external <script src> URLs and inline <script> bodies from responses. Pattern is optional and narrows the extracted scripts.",
  references: "Extracts href/src/action/formaction/poster/data-url attributes, CSS url(...) and absolute URLs from responses. Pattern is optional and narrows the references.",
  parameters: "Extracts URL query pairs, application/x-www-form-urlencoded fields, JSON keys/values and Cookie pairs from requests. Pattern is optional and narrows the parameters (Regex/Match case apply).",
};

function updateLocatorModeUi() {
  const loc = state.locator;
  const isText = loc.type === "text";
  // R79 LO9: the per-type explanation is a tooltip on the criteria helper line (Burp shows only the
  // one-line descriptor; the long paragraph under the form is gone).
  const critHelp = $("#loc-crit-help");
  if (critHelp) critHelp.title = LOCATOR_HINTS[loc.type] || "";
  for (const id of ["#loc-reqh", "#loc-reqb", "#loc-resh", "#loc-resb", "#loc-invert"]) {
    const el = $(id);
    if (!el) continue;
    el.disabled = !isText;
    const lab = el.closest("label");
    if (lab) lab.classList.toggle("loc-disabled", !isText);
  }
  const text = $("#loc-text");
  if (text) text.placeholder = isText ? "Text to search for"
    : loc.type === "parameters" ? "Narrow parameter name/value (optional)…"
    : `Narrow ${loc.type} (optional)…`;
  // R79 LO2: Burp heads the criteria block with the search type in bold.
  const critTitle = $("#loc-crit-title");
  if (critTitle) {
    const sel = $("#loc-type");
    const opt = sel && sel.options[sel.selectedIndex];
    critTitle.textContent = opt ? opt.textContent : "Text";
  }
}

function renderLocatorView() {
  const view = $("#view");
  if (!view) return;
  const loc = state.locator;
  ensureLocatorWatchLoaded();
  const opts = [["text", "Text"], ["comments", "Comments"], ["scripts", "Scripts"], ["references", "References"], ["parameters", "Parameters"]];
  view.innerHTML = `<div class="locator-wrap" id="locator-wrap">
    <section class="seq-panel locator-search-panel">
      <div class="loc-crit-head"><b id="loc-crit-title">${esc((opts.find(([v]) => v === loc.type) || ["text", "Text"])[1])}</b><select id="loc-type" class="loc-crit-type" aria-label="Search type">${opts.map(([v, l]) => `<option value="${v}" ${loc.type === v ? "selected" : ""}>${l}</option>`).join("")}</select></div>
      <div class="loc-crit-help" id="loc-crit-help">Lists items whose requests, responses or notes contain your text.</div>
      <div class="locator-search-row">
        <span class="seq-field grow loc-text-wrap"><input type="text" id="loc-text" value="${esc(loc.text || "")}" placeholder="Text to search for" spellcheck="false" autocomplete="off">
          <span class="loc-toggles"><label class="loc-toggle" title="Regular expression"><input type="checkbox" id="loc-regex" ${loc.regex ? "checked" : ""}>.*</label><label class="loc-toggle" title="Match case"><input type="checkbox" id="loc-case" ${loc.matchCase ? "checked" : ""}>Aa</label></span>
        </span>
        <button type="button" class="btn" id="loc-watch-btn" title="Keep this search running on new traffic and keep what it finds (Open Suite Locator Watch)">Watch</button>
        <button type="button" class="btn primary" id="loc-search" ${loc.busy ? "disabled" : ""}>Search</button>
      </div>
      <div class="locator-opts">
        <label class="inline" title="Only for Text searches"><input type="checkbox" id="loc-invert" ${loc.invert ? "checked" : ""}> Invert <span class="muted small">(Text only)</span></label>
        <span class="sep"></span>
        <span class="muted small">Look in:</span>
        <label class="inline"><input type="checkbox" id="loc-reqh" ${loc.requestHeaders ? "checked" : ""}> Request headers</label>
        <label class="inline"><input type="checkbox" id="loc-reqb" ${loc.requestBody ? "checked" : ""}> Request body</label>
        <label class="inline"><input type="checkbox" id="loc-resh" ${loc.responseHeaders ? "checked" : ""}> Response headers</label>
        <label class="inline"><input type="checkbox" id="loc-resb" ${loc.responseBody ? "checked" : ""}> Response body</label>
        <span class="sep"></span>
        <label class="inline"><input type="checkbox" id="loc-scope" ${loc.scopeOnly ? "checked" : ""}> In scope only</label>
        <label class="inline">Limit <input type="number" id="loc-limit" min="1" max="500" value="${esc(String(loc.limit || 200))}" style="width:62px"></label>
      </div>
      <div class="locator-saved-row" id="loc-saved-row">
        <span class="muted small">Saved searches:</span>
        <select id="loc-saved" style="min-width:170px" title="Named saved Locator searches from this project"></select>
        <button type="button" class="btn sm" id="loc-saved-load" title="Apply the selected saved search and run it">Load</button>
        <input type="text" id="loc-saved-name" placeholder="name for this search…" maxlength="80" spellcheck="false" autocomplete="off" style="width:180px">
        <button type="button" class="btn sm" id="loc-saved-save" title="Save the current search settings under a name (same name updates it)">Save search</button>
        <button type="button" class="btn sm danger" id="loc-saved-del" title="Delete the selected saved search">Delete</button>
        <span class="muted small" id="loc-saved-msg"></span>
      </div>
    </section>
    <div class="locator-status muted small" id="loc-status"></div>
    <div class="locator-watch small" id="loc-watch"></div>
    <section class="seq-panel locator-results-panel">
      <div class="locator-split">
        <div class="locator-hits" id="loc-hits"></div>
        <div class="locator-detail" id="loc-detail"></div>
      </div>
    </section>
  </div>`;
  const loc0 = state.locator;
  $("#loc-type").addEventListener("change", (e) => {
    loc0.type = e.target.value; loc0.result = null; loc0.selectedFlowId = null; loc0.watch = null; forgetLocatorWatch();
    renderLocatorView();
  });
  $("#loc-text").addEventListener("input", (e) => { loc0.text = e.target.value; });
  $("#loc-text").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); searchLocatorNow(); } });
  const bindCheck = (id, key) => { const el = $(id); if (el) el.addEventListener("change", () => { loc0[key] = el.checked; }); };
  bindCheck("#loc-regex", "regex"); bindCheck("#loc-case", "matchCase"); bindCheck("#loc-invert", "invert");
  bindCheck("#loc-reqh", "requestHeaders"); bindCheck("#loc-reqb", "requestBody"); bindCheck("#loc-resh", "responseHeaders"); bindCheck("#loc-resb", "responseBody"); bindCheck("#loc-scope", "scopeOnly");
  $("#loc-limit").addEventListener("input", (e) => { loc0.limit = Number(e.target.value) || 200; });
  $("#loc-search").addEventListener("click", searchLocatorNow);
  $("#loc-watch-btn").addEventListener("click", startLocatorWatch);
  // ---- saved searches: named Locator queries stored with the project ----
  fillLocatorSavedSelect();
  ensureLocatorSaved(true);
  const savedSel = $("#loc-saved");
  if (savedSel) savedSel.addEventListener("change", () => { state.locator.selectedSavedId = Number(savedSel.value) || 0; });
  $("#loc-saved-load")?.addEventListener("click", () => {
    const id = Number(($("#loc-saved") || {}).value || 0);
    const it = (state.locator.saved || []).find((x) => x.id === id);
    if (!it) { toast("Choose a saved search first", "error"); return; }
    state.locator.selectedSavedId = it.id;
    applyLocatorSavedParams(it.params || {});
    state.locator.selectedSavedId = it.id;
    renderLocatorView();
    searchLocatorNow();
  });
  $("#loc-saved-save")?.addEventListener("click", async () => {
    const nameInp = $("#loc-saved-name");
    const name = (nameInp && nameInp.value ? nameInp.value : "").trim();
    if (!name) { toast("Enter a name for this saved search", "error"); if (nameInp) nameInp.focus(); return; }
    try {
      const saved = await App.SaveLocatorSaved(name, locatorWatchParams());
      const list = (state.locator.saved || []).filter((x) => x.id !== saved.id && String(x.name).toLowerCase() !== String(saved.name).toLowerCase());
      list.push(saved);
      list.sort((a, b) => String(a.name).toLowerCase().localeCompare(String(b.name).toLowerCase()) || a.id - b.id);
      state.locator.saved = list; state.locator.savedLoaded = true; state.locator.selectedSavedId = saved.id;
      fillLocatorSavedSelect();
      const sel2 = $("#loc-saved"); if (sel2) sel2.value = String(saved.id);
      if (nameInp) nameInp.value = "";
      toast("Saved search \u201c" + saved.name + "\u201d", "ok");
    } catch (e) { toast(errorMsg(e), "error"); }
  });
  $("#loc-saved-del")?.addEventListener("click", async () => {
    const id = Number(($("#loc-saved") || {}).value || 0);
    if (!id) { toast("Choose a saved search to delete", "error"); return; }
    try {
      await App.DeleteLocatorSaved(id);
      state.locator.saved = (state.locator.saved || []).filter((x) => x.id !== id);
      if (state.locator.selectedSavedId === id) state.locator.selectedSavedId = 0;
      fillLocatorSavedSelect();
      toast("Saved search deleted");
    } catch (e) { toast(errorMsg(e), "error"); }
  });
  updateLocatorModeUi();
  renderLocatorResults();
  renderLocatorWatchBar();
}

function renderLocatorResults() {
  const hitsWrap = $("#loc-hits");
  const det = $("#loc-detail");
  const statusEl = $("#loc-status");
  if (!hitsWrap || !det) return;
  const loc = state.locator;
  const r = loc.result;
  if (!r) {
    if (statusEl) statusEl.textContent = "";
    hitsWrap.innerHTML = `<div class="collab-empty collab-empty-lg loc-empty"><div class="collab-empty-ico" aria-hidden="true"><svg viewBox="0 0 64 48" width="64" height="48"><circle cx="27" cy="21" r="12" fill="none" stroke="#d9c6b4" stroke-width="2"/><path d="M36 30l15 13" stroke="#e8872a" stroke-width="2.4" stroke-linecap="round"/><path d="M20 17h14M20 22h10" stroke="#d9c6b4" stroke-width="1.8" stroke-linecap="round"/><path d="M46 12l2.4 4.8L53 19l-4.6 2.2L46 26l-2.4-4.8L39 19l4.6-2.2z" fill="#f3b47a"/></svg></div><b>Search captured traffic</b><span>Type text and press <b>Search</b> (Enter works too), or pick <b>Comments</b>, <b>Scripts</b>, <b>References</b> or <b>Parameters</b> and press Search with the pattern empty to list everything extracted from the newest 2,000 flows.</span></div>`;
    det.innerHTML = "";
    return;
  }
  if (r.error) {
    if (statusEl) statusEl.textContent = "";
    hitsWrap.innerHTML = `<div class="seq-empty seq-error"><div class="seq-empty-mark">!</div><h3>Search could not run</h3><p>${esc(r.error)}</p></div>`;
    det.innerHTML = `<div class="collab-empty small">Fix the search options and try again.</div>`;
    return;
  }
  const items = Array.isArray(r.hits) ? r.hits : [];
  if (statusEl) statusEl.textContent = `${r.count} hit${r.count === 1 ? "" : "s"} · ${r.scanned} flow${r.scanned === 1 ? "" : "s"} scanned · ${r.flowsLoaded} loaded${r.totalFlows > r.flowsLoaded ? ` of ${r.totalFlows} in project` : ""} · ${r.durationMs} ms${r.truncated ? " · hit limit reached — narrow the search" : ""}`;
  // R79 LO1: Burp's Locator results table keeps its 8-column header visible with zero hits.
  const locHead = `<table class="data-table locator-table" id="loc-table"><thead><tr><th>Source</th><th>Host</th><th>URL</th><th>Status code</th><th>Length</th><th>Matches</th><th>Match</th><th>Time requested</th></tr></thead>`;
  if (!items.length) {
    hitsWrap.innerHTML = locHead + `<tbody></tbody></table>` + `<div class="collab-empty"><b>No matches</b><span>${r.scanned} flow${r.scanned === 1 ? "" : "s"} scanned. Try another pattern, tick more <b>Look in</b> parts, or turn off <b>In scope only</b>.</span></div>`;
    det.innerHTML = `<div class="collab-empty small">Nothing to show for this search.</div>`;
    return;
  }
  let selected = items.find((h) => h.flowId === loc.selectedFlowId) || items[0];
  loc.selectedFlowId = selected.flowId;
  const rows = items.map((h) => `<tr data-id="${h.flowId}" class="${h.flowId === selected.flowId ? "selected" : ""}">` +
    `<td>${esc(h.source || "proxy")}${h.isNew ? ` <span class="badge loc-new-badge">new</span>` : ""}</td>` +
    `<td class="mono">${esc(h.host || "")}</td>` +
    `<td class="mono loc-url" title="${esc(h.url || "")}">${esc(h.url || h.path || "")}</td>` +
    `<td class="num">${h.status || ""}</td>` +
    `<td class="num">${h.length || ""}</td>` +
    `<td class="num">${h.count}</td>` +
    `<td class="loc-preview" title="${esc(h.preview || "")}">${esc(h.preview || "")}</td>` +
    `<td class="nowrap">${esc(fmtTime(h.startedAt))}</td></tr>`).join("");
  hitsWrap.innerHTML = locHead + `<tbody>${rows}</tbody></table>`;
  hitsWrap.querySelectorAll("tr[data-id]").forEach((tr) => tr.addEventListener("click", () => { loc.selectedFlowId = Number(tr.dataset.id); renderLocatorResults(); }));
  const typeLabel = loc.type === "text" ? "Matched text" : `Extracted ${loc.type}`;
  const matches = Array.isArray(selected.matches) ? selected.matches : [];
  const matchesHtml = matches.length
    ? matches.map((m, i) => `<div class="loc-match"><span class="loc-match-n">${i + 1}</span><code>${esc(m)}</code></div>`).join("")
    : `<div class="muted small">(no snippets)</div>`;
  det.innerHTML = `<div class="loc-detail-head"><b>Flow #${selected.flowId}</b><span class="pill">${esc(selected.source || "proxy")}</span><span class="muted small">${esc(fmtTime(selected.startedAt))}</span><span class="spacer"></span><button type="button" class="btn sm primary" id="loc-open-flow">Open flow →</button></div><div class="loc-detail-url mono">${esc(selected.url || "")}</div><div class="collab-kv"><span>Method</span><span>${esc(selected.method || "")}</span><span>Status</span><span>${selected.status || "—"}</span><span>Host</span><span class="mono">${esc(selected.host || "")}</span><span>Path</span><span class="mono">${esc(selected.path || "")}</span><span>In scope</span><span>${selected.inScope ? "yes" : "no"}</span><span>Matches</span><span>${selected.count}${selected.count > matches.length ? ` (showing first ${matches.length})` : ""}</span></div><div class="collab-detail-section">${esc(typeLabel)}</div><div class="loc-matches">${matchesHtml}</div>`;
  $("#loc-open-flow").addEventListener("click", () => openFlowFromSearch({ source: selected.source || "proxy", flowId: selected.flowId }));
}

async function searchLocatorNow() {
  const loc = state.locator;
  if (loc.busy) return;
  const textEl = $("#loc-text");
  if (textEl) loc.text = textEl.value;
  loc.watch = null;
  forgetLocatorWatch();
  loc.busy = true;
  const btn = $("#loc-search");
  if (btn) btn.disabled = true;
  try {
    const r = await App.SearchLocator({
      type: loc.type, text: loc.text, regex: !!loc.regex, matchCase: !!loc.matchCase, invert: !!loc.invert,
      requestHeaders: !!loc.requestHeaders, requestBody: !!loc.requestBody,
      responseHeaders: !!loc.responseHeaders, responseBody: !!loc.responseBody,
      scopeOnly: !!loc.scopeOnly, limit: Number(loc.limit) || 200,
    });
    loc.busy = false;
    loc.result = r;
    loc.selectedFlowId = r && Array.isArray(r.hits) && r.hits.length ? r.hits[0].flowId : null;
    if (btn) btn.disabled = false;
    renderLocatorResults();
    if (r && r.error) toast(r.error, "error");
  } catch (e) {
    loc.busy = false;
    if (btn) btn.disabled = false;
    toast(errorMsg(e), "error");
  }
}

function fillLocatorSavedSelect() {
  const sel = $("#loc-saved");
  if (!sel) return;
  const list = state.locator.saved || [];
  const cur = sel.value || (state.locator.selectedSavedId ? String(state.locator.selectedSavedId) : "");
  sel.innerHTML = '<option value="">\u2014 choose saved search \u2014</option>' + list.map((s) => '<option value="' + s.id + '">' + esc(s.name) + '</option>').join("");
  if (cur && list.some((s) => String(s.id) === cur)) sel.value = cur;
  else if (state.locator.selectedSavedId && list.some((s) => s.id === state.locator.selectedSavedId)) sel.value = String(state.locator.selectedSavedId);
}

async function ensureLocatorSaved(force = false) {
  const loc = state.locator;
  if (loc.savedLoaded && !force) return;
  try { loc.saved = (await App.GetLocatorSaved()) || []; loc.savedLoaded = true; } catch (_) { loc.saved = loc.saved || []; }
  fillLocatorSavedSelect();
}

function applyLocatorSavedParams(p) {
  const loc = state.locator;
  for (const k of ["type", "text", "regex", "matchCase", "invert", "requestHeaders", "requestBody", "responseHeaders", "responseBody", "scopeOnly", "limit"]) if (p && p[k] !== undefined) loc[k] = p[k];
}

function locatorWatchParams() {
  const loc = state.locator;
  return {
    type: loc.type, text: loc.text, regex: !!loc.regex, matchCase: !!loc.matchCase, invert: !!loc.invert,
    requestHeaders: !!loc.requestHeaders, requestBody: !!loc.requestBody,
    responseHeaders: !!loc.responseHeaders, responseBody: !!loc.responseBody,
    scopeOnly: !!loc.scopeOnly, limit: Number(loc.limit) || 200,
  };
}

// Persist the active watch in SQLite (locator_watch, one row) so it survives reload and
// project switches; a cleared/removed watch deletes the row.
function persistLocatorWatch() {
  const w = state.locator.watch;
  if (!w || !w.active) return Promise.resolve();
  try {
    return App.SaveLocatorWatch({
      active: true, paused: !!w.paused, params: w.params || locatorWatchParams(),
      initialIds: (w.initialIds || []).slice(),
      hits: (w.hits || []).map((h) => ({ flowId: h.flowId, count: h.count || 0, preview: h.preview || "", kind: h.kind || "", matches: h.matches || [], method: h.method || "", url: h.url || "", host: h.host || "", path: h.path || "", source: h.source || "", status: h.status || 0, startedAt: h.startedAt || 0, inScope: !!h.inScope })),
      newCount: w.newCount || 0, sig: w.sig || "", startedAt: w.startedAt || Date.now(), lastCheck: w.lastCheck || Date.now(),
    }).catch(() => {});
  } catch (_) { return Promise.resolve(); }
}

function forgetLocatorWatch() {
  state.locator.watchEpoch = (state.locator.watchEpoch || 0) + 1;
  try { return App.DeleteLocatorWatch().catch(() => {}); } catch (_) { return Promise.resolve(); }
}

// Called when Locator opens: if this project has an active stored watch and none is running in
// page state, restore it (params, hits, new flags from initialIds, paused flag) and resume.
function ensureLocatorWatchLoaded() {
  const loc = state.locator;
  if (loc.watchLoaded) return;
  loc.watchLoaded = true;
  const epoch = loc.watchEpoch || 0;
  App.GetLocatorWatch().then((w) => {
    if (!w || !w.active || state.locator.watch || (state.locator.watchEpoch || 0) !== epoch) return;
    const initial = Array.isArray(w.initialIds) ? w.initialIds : [];
    const hits = (Array.isArray(w.hits) ? w.hits : []).map((h) => Object.assign({}, h, { isNew: !initial.includes(h.flowId) }));
    const params = w.params || locatorWatchParams();
    for (const k of ["type", "text", "regex", "matchCase", "invert", "requestHeaders", "requestBody", "responseHeaders", "responseBody", "scopeOnly", "limit"]) if (params[k] !== undefined) state.locator[k] = params[k];
    state.locator.watch = { active: true, paused: !!w.paused, params, hits, initialIds: initial, newCount: hits.filter((h) => h.isNew).length, sig: w.sig || locatorWatchSig(hits), lastPoll: 0, lastCheck: w.lastCheck || Date.now(), busy: false, startedAt: w.startedAt || Date.now() };
    state.locator.result = { type: params.type || state.locator.type, hits, count: hits.length, scanned: 0, totalFlows: 0, flowsLoaded: 0, truncated: false, durationMs: 0 };
    state.locator.selectedFlowId = hits.length ? hits[0].flowId : null;
    if (state.tab === "locator") renderLocatorView();
    toast("Restored Locator watch — " + hits.length + " hit(s)", "ok");
  }).catch(() => {});
}

function locatorWatchSig(hits) { return (hits || []).map((h) => h.flowId + ":" + h.count).join("|"); }

function renderLocatorWatchBar() {
  const el = $("#loc-watch");
  const w = state.locator.watch;
  const btn = $("#loc-watch-btn");
  if (!el) return;
  if (!w || !w.active) {
    el.innerHTML = ""; el.style.display = "none";
    if (btn) { btn.textContent = "Watch"; btn.classList.remove("active"); btn.disabled = false; }
    return;
  }
  el.style.display = "";
  if (btn) { btn.textContent = w.paused ? "Watching (paused)" : "Watching…"; btn.classList.add("active"); btn.disabled = true; }
  const pat = w.params && w.params.type === "text" && w.params.text ? "“" + esc(w.params.text) + "”" : (w.params ? esc(w.params.type) : "");
  el.innerHTML = '<span class="loc-watch-dot' + (w.paused ? " paused" : "") + '"></span><b>' + (w.paused ? "Watch paused" : "Watching") + '</b> ' + pat + ' · ' + w.hits.length + ' hit(s) · <b>' + w.newCount + '</b> new since start · last check ' + esc(fmtTime(w.lastCheck || Date.now())) + '<span class="spacer"></span><button type="button" class="btn sm" id="loc-watch-pause">' + (w.paused ? "Resume" : "Pause") + '</button><button type="button" class="btn sm danger" id="loc-watch-remove">Remove watch</button>';
  const pb = $("#loc-watch-pause");
  if (pb) pb.addEventListener("click", () => { w.paused = !w.paused; if (!w.paused) w.lastPoll = 0; renderLocatorWatchBar(); persistLocatorWatch(); toast(w.paused ? "Watch paused — new traffic is not checked" : "Watch resumed", "ok"); });
  const rb = $("#loc-watch-remove");
  if (rb) rb.addEventListener("click", async () => { state.locator.watch = null; state.locator.result = null; state.locator.selectedFlowId = null; await forgetLocatorWatch(); renderLocatorView(); toast("Watch removed — its findings were forgotten"); });
}

async function startLocatorWatch() {
  const loc = state.locator;
  const textEl = $("#loc-text"); if (textEl) loc.text = textEl.value;
  if (loc.watch && loc.watch.active) { toast("Already watching this search", "ok"); return; }
  if (loc.type === "text" && !String(loc.text || "").trim()) { toast("Enter a pattern to watch for", "error"); if (textEl) textEl.focus(); return; }
  const params = locatorWatchParams();
  try {
    const r = await App.SearchLocator(params);
    if (r && r.error) { toast(r.error, "error"); return; }
    const hits = Array.isArray(r.hits) ? r.hits : [];
    const now = Date.now();
    loc.result = Object.assign({}, r, { hits, count: hits.length });
    loc.selectedFlowId = hits.length ? hits[0].flowId : null;
    loc.watch = { active: true, paused: false, params, hits: hits.map((h) => Object.assign({}, h, { isNew: false })), initialIds: hits.map((h) => h.flowId), newCount: 0, sig: locatorWatchSig(hits), lastPoll: now, lastCheck: now, busy: false, startedAt: now };
    loc.watchEpoch = (loc.watchEpoch || 0) + 1;
    persistLocatorWatch();
    renderLocatorView();
    toast("Watching for new matches — " + hits.length + " hit(s) so far", "ok");
  } catch (e) { toast(errorMsg(e), "error"); }
}

async function pollLocatorWatch() {
  const w = state.locator.watch;
  if (!w || !w.active || w.paused || w.busy) return;
  w.busy = true;
  let changed = false;
  try {
    const r = await App.SearchLocator(w.params);
    w.lastCheck = Date.now();
    if (r && !r.error && Array.isArray(r.hits)) {
      const sig = locatorWatchSig(r.hits);
      if (sig !== w.sig) {
        const freshIds = new Set(r.hits.map((h) => h.flowId));
        const merged = r.hits.map((h) => Object.assign({}, h, { isNew: !w.initialIds.includes(h.flowId) }));
        for (const old of w.hits) if (!freshIds.has(old.flowId)) merged.push(old);
        w.hits = merged;
        w.newCount = w.hits.filter((h) => h.isNew).length;
        w.sig = sig;
        const loc = state.locator;
        loc.result = Object.assign({}, r, { hits: w.hits, count: w.hits.length });
        if (!w.hits.some((h) => h.flowId === loc.selectedFlowId)) loc.selectedFlowId = w.hits.length ? w.hits[0].flowId : null;
        changed = true;
        persistLocatorWatch();
      }
    }
  } catch (_) { /* transient errors: keep watching, the next poll retries */ }
  w.busy = false;
  if (state.tab === "locator" && (changed || w.lastCheck)) { renderLocatorWatchBar(); if (changed) renderLocatorResults(); }
}

// ===========================================================================
// NEW SCAN WIZARD + PROFILES — Lightweight / Fast / Balanced / Deep / Custom (P6)
// ===========================================================================
let scanWizardTimer = null;

function wizardProfileLabel(key) {
  const p = (state.scanWizard.profiles || []).find((x) => x.key === key);
  return p ? p.label : (key || "Scan");
}

function wizardActiveChecks() {
  const w = state.scanWizard;
  if (w.profile === "custom") {
    const valid = new Set((w.activeChecks || []).map((c) => c.id));
    return (w.customChecks || []).filter((id) => valid.has(id));
  }
  const p = (w.profiles || []).find((x) => x.key === w.profile);
  return p && Array.isArray(p.activeChecks) ? p.activeChecks.slice() : [];
}

function wizardNeedsTarget() {
  const w = state.scanWizard;
  if (w.profile === "custom") return wizardActiveChecks().length > 0;
  const p = (w.profiles || []).find((x) => x.key === w.profile);
  return !!(p && p.needsTarget);
}

function wizardTargetObject() {
  const w = state.scanWizard;
  const raw = String(w.targetUrl || "").trim();
  if (!raw) return null;
  try { return scannerParseUrl(raw); } catch (_) { return null; }
}

function closeScanWizard() {
  if (scanWizardTimer) { clearInterval(scanWizardTimer); scanWizardTimer = null; }
  const root = document.getElementById("sw-root");
  if (root) root.remove();
  const w = state.scanWizard;
  w.open = false; w.busy = false; w.canceling = false; w.runKey = "";
}

async function openScanWizard() {
  const w = state.scanWizard;
  w.open = true; w.loading = true; w.step = 1; w.busy = false; w.canceling = false; w.outcome = null; w.error = ""; w.runKey = "";
  if (!w.profile) w.profile = "balanced";
  renderScanWizard();
  try {
    const [pr, flowsRes] = await Promise.all([App.GetScanProfiles(), App.GetFlowsBySource("", 80, 0, "")]);
    w.profiles = (pr && pr.profiles) || [];
    w.activeChecks = (pr && pr.activeChecks) || [];
    w.passiveCount = (pr && pr.passiveCount) || 0;
    if (!w.profiles.some((p) => p.key === w.profile)) w.profile = "balanced";
    if (!Array.isArray(w.customChecks)) w.customChecks = [];
    if (w.profile === "custom" && !w.customChecks.length) w.customChecks = w.activeChecks.map((c) => c.id);
    const flows = (flowsRes && flowsRes.flows) || [];
    const seen = new Set(); const targets = [];
    for (const f of flows) {
      try {
        const u = new URL(f.url);
        if (!seen.has(u.origin)) { seen.add(u.origin); targets.push(f.url); }
      } catch (_) {}
      if (targets.length >= 5) break;
    }
    w.recentTargets = targets;
    if (!w.targetUrl && targets.length) w.targetUrl = targets[0];
    w.loaded = true; w.loading = false;
    if (w.open && w.step === 1 && !w.busy && !w.outcome) renderScanWizard();
  } catch (e) { w.loading = false; w.error = errorMsg(e); renderScanWizard(); }
}

function scanWizardNext() {
  const w = state.scanWizard;
  if (w.busy) return;
  w.error = "";
  if (w.step === 1) { w.step = 2; renderScanWizard(); return; }
  if (w.step === 2) {
    if (wizardNeedsTarget() && !wizardTargetObject()) {
      w.error = "Enter a valid http(s) target URL in step 1 — this profile runs active probes against the target.";
      w.step = 1; renderScanWizard(); return;
    }
    w.step = 3; renderScanWizard();
  }
}

function scanWizardBack() {
  const w = state.scanWizard;
  if (w.busy) return;
  w.error = ""; w.step = Math.max(1, w.step - 1); renderScanWizard();
}

function scanWizardSelectProfile(key) {
  const w = state.scanWizard;
  if (w.busy) return;
  const p = (w.profiles || []).find((x) => x.key === key);
  if (!p) return;
  w.profile = key; w.error = "";
  w.maxRequests = p.maxRequests > 0 ? p.maxRequests : 80;
  if (key === "custom" && (!Array.isArray(w.customChecks) || !w.customChecks.length)) w.customChecks = (w.activeChecks || []).map((c) => c.id);
  renderScanWizard();
}

async function scanWizardStart() {
  const w = state.scanWizard;
  if (w.busy) return;
  w.error = "";
  const needs = wizardNeedsTarget();
  const target = needs ? wizardTargetObject() : null;
  if (needs && !target) {
    w.error = "Enter a valid http(s) target URL in step 1 — this profile runs active probes against the target.";
    w.step = 1; renderScanWizard(); return;
  }
  const profileKey = w.profile;
  const custom = profileKey === "custom" ? wizardActiveChecks() : [];
  const maxReq = Number(w.maxRequests) || 0;
  w.busy = true; w.canceling = false; w.outcome = null; w.runKey = "wizard-" + Date.now() + "-" + Math.random().toString(36).slice(2, 7);
  w.startedAt = Date.now();
  renderScanWizard();
  if (scanWizardTimer) clearInterval(scanWizardTimer);
  scanWizardTimer = setInterval(() => {
    const el = document.getElementById("sw-progress");
    if (el) el.textContent = Math.max(0, Math.floor((Date.now() - w.startedAt) / 1000)) + "s elapsed";
  }, 250);
  try {
    const out = await App.RunScanProfile(profileKey, target || {}, custom, maxReq, w.runKey);
    if (scanWizardTimer) { clearInterval(scanWizardTimer); scanWizardTimer = null; }
    w.busy = false; w.canceling = false; w.runKey = ""; w.outcome = out || {};
    renderScanWizard();
    refreshHealth().catch(() => {});
    refreshDashboard().catch(() => {});
    if (out && out.error) toast(out.error, "error");
    else if (out && out.canceled) toast(`Scan canceled: ${out.newIssues || 0} new issue(s)`, "ok");
    else toast(`${wizardProfileLabel(profileKey)} scan: ${(out && out.newIssues) || 0} new issue(s)`, "ok");
  } catch (e) {
    if (scanWizardTimer) { clearInterval(scanWizardTimer); scanWizardTimer = null; }
    w.busy = false; w.canceling = false; w.runKey = ""; w.error = errorMsg(e);
    renderScanWizard(); toast(errorMsg(e), "error");
  }
}

async function scanWizardCancel() {
  const w = state.scanWizard;
  if (!w.busy || !w.runKey) return;
  w.canceling = true;
  const b = $("#sw-cancel"); if (b) { b.disabled = true; b.textContent = "Canceling…"; }
  try { await App.CancelActiveScan(w.runKey); toast("Canceling scan…", "ok"); }
  catch (e) { w.canceling = false; toast(errorMsg(e), "error"); }
}

function scanWizardViewIssues() {
  closeScanWizard();
  state.target.sub = "issues";
  state.scanner.sub = "issues"; state.scanner.filterSeverity = ""; state.scanner.filterCheck = ""; state.scanner.filterQuery = "";
  switchTab("target");
}

function renderScanWizard() {
  const w = state.scanWizard;
  let root = document.getElementById("sw-root");
  if (!w.open) { if (root) root.remove(); return; }
  if (!root) { root = document.createElement("div"); root.id = "sw-root"; document.body.appendChild(root); }
  const phase = w.busy ? "busy" : w.outcome ? "result" : "form";
  const step = w.step;
  const stepChip = (n, label) => {
    const cls = phase === "form" ? (step === n ? "active" : step > n ? "done" : "") : (phase === "busy" || n <= 3 ? "done" : "");
    return `<span class="sw-step ${cls}"><i>${n}</i>${esc(label)}</span>`;
  };
  let body = "";
  if (w.loading) {
    body = `<div class="sw-loading"><span class="sw-spinner"></span>Loading scan profiles and captured targets…</div>`;
  } else if (phase === "result") {
    const out = w.outcome || {};
    const title = out.canceled ? "Scan canceled" : (out.error ? "Scan finished with an error" : "Scan finished");
    const level = out.canceled ? "review" : (out.error ? "poor" : "good");
    const stats = [
      ["New issues", out.newIssues || 0, "passive + active"],
      ["Passive new", out.passiveNewIssues || 0, "from captured flows"],
      ["Active new", out.activeNewIssues || 0, "from probes"],
      ["Requests sent", out.requestsSent || 0, "active probes"],
      ["Flows scanned", out.flowsScanned || 0, "passive pass"],
      ["Total issues", out.totalIssues || 0, "project total"],
    ];
    body = `<div class="sw-result" id="sw-outcome">
      <div class="sw-verdict ${esc(level)}"><span class="sw-verdict-dot"></span><div><h2>${esc(title)}</h2><p>${esc(wizardProfileLabel(out.profile || w.profile))} profile${wizardNeedsTarget() ? ` · <span class="mono">${esc(String(w.targetUrl || ""))}</span>` : " · passive only"}</p></div></div>
      ${out.error ? `<div class="callout error">${esc(out.error)}</div>` : ""}
      <div class="sw-stats">${stats.map(([k, v, s]) => `<div class="sw-stat"><div class="sw-stat-k">${esc(k)}</div><div class="sw-stat-v">${esc(String(v))}</div><div class="sw-stat-s">${esc(s)}</div></div>`).join("")}</div>
      ${out.run && out.run.id ? `<div class="muted small" style="margin-top:6px">Run #${out.run.id} · ${esc(out.run.kind || "")} · ${esc(out.run.status || "")}${out.run.target ? " · " + esc(out.run.target) : ""}</div>` : ""}
      <div class="sw-actions"><button type="button" class="btn primary" id="sw-view-issues">View issues →</button><button type="button" class="btn" id="sw-again">Scan again</button><button type="button" class="btn" id="sw-close">Close</button></div>
    </div>`;
  } else if (phase === "busy") {
    const label = wizardProfileLabel(w.profile);
    const needs = wizardNeedsTarget();
    body = `<div class="sw-running" id="sw-running">
      <div class="sw-running-head"><span class="sw-spinner"></span><div><h2>Running ${esc(label)} scan…</h2><p>${needs ? `Target <span class="mono">${esc(String(w.targetUrl || ""))}</span>` : "Passive only — captured flows are analysed, no requests are sent."}</p></div></div>
      <div class="sw-running-steps"><div class="sw-run-step done">✓ Passive checks over captured flows</div>${needs ? `<div class="sw-run-step active">● Active probes (${wizardActiveChecks().length} check${wizardActiveChecks().length === 1 ? "" : "s"}, max ${Number(w.maxRequests) || 0} requests)</div>` : ""}</div>
      <div class="muted small"><span id="sw-progress">0s elapsed</span> · the scan keeps running if this dialog stays open; cancel stops new probes and aborts the in-flight probe.</div>
      <div class="sw-actions">${needs ? `<button type="button" class="btn danger" id="sw-cancel" ${w.canceling ? "disabled" : ""}>${w.canceling ? "Canceling…" : "Cancel scan"}</button>` : `<span class="muted small">Passive checks are in-memory analysis and finish quickly.</span>`}</div>
    </div>`;
  } else if (step === 1) {
    const chips = (w.recentTargets || []).map((t) => `<button type="button" class="sw-chip mono" data-url="${esc(t)}" title="${esc(t)}">${esc(t)}</button>`).join("");
    body = `<div class="sw-step-body">
      <h3>Where should active probes go?</h3>
      <p class="sw-lead">Captured traffic is always checked passively. Profiles with active checks also send probes to a target URL — only targets inside <b>Target → Scope</b> are allowed. Leave the URL empty if you plan to run a passive-only profile (Lightweight or a Custom selection with no active checks).</p>
      <label class="seq-field">Target URL <input type="text" id="sw-target" value="${esc(w.targetUrl || "")}" placeholder="https://target.example/path?param=1" spellcheck="false" autocomplete="off"></label>
      ${w.recentTargets && w.recentTargets.length ? `<div class="sw-recent"><span class="muted small">From captured traffic:</span>${chips}</div>` : `<div class="muted small">No captured flows yet — you can still paste a URL, or capture traffic first in Proxy.</div>`}
      ${w.error ? `<div class="callout error" id="sw-error">${esc(w.error)}</div>` : ""}
      <div class="sw-actions"><button type="button" class="btn" id="sw-close">Cancel</button><span class="spacer"></span><button type="button" class="btn primary" id="sw-next">Next: choose profile →</button></div>
    </div>`;
  } else if (step === 2) {
    const profiles = w.profiles || [];
    const customCount = wizardActiveChecks().length;
    const cards = profiles.map((p) => `<button type="button" class="sw-profile ${w.profile === p.key ? "selected" : ""}" data-key="${esc(p.key)}">
        <div class="sw-profile-top"><b>${esc(p.label)}</b><span class="sw-badge">${esc(p.badge)}</span></div>
        <p>${esc(p.description)}</p>
        <div class="sw-profile-meta">${p.isCustom ? `${p.passiveCount} passive + chosen active` : `${p.passiveCount} passive + ${p.activeCount} active · ${p.totalChecks} checks`}</div>
      </button>`).join("");
    const customPanel = w.profile === "custom" ? `<div class="sw-custom" id="sw-custom"><div class="sw-custom-head"><b>Active checks</b><span class="muted small" id="sw-custom-count">${customCount}/${(w.activeChecks || []).length} selected</span><button type="button" class="btn sm" id="sw-checks-all">Select all</button><button type="button" class="btn sm" id="sw-checks-none">Select none</button><span class="muted small">${w.passiveCount} passive checks always run.</span></div><div class="sw-checks">${(w.activeChecks || []).map((c) => `<label class="inline sw-check" title="${esc(c.id)}"><input type="checkbox" class="sw-check-box" data-id="${esc(c.id)}" ${(w.customChecks || []).includes(c.id) ? "checked" : ""}> ${esc(c.title)} <span class="muted small">${esc(c.severity)}</span></label>`).join("")}</div></div>` : "";
    body = `<div class="sw-step-body">
      <h3>How thorough should the scan be?</h3>
      <p class="sw-lead">Profiles combine passive checks (no requests) with growing sets of active probes. Active probes are sent to the target from step 1 and recorded as a scan run, issues and Dashboard tasks.</p>
      <div class="sw-profiles">${cards}</div>
      ${customPanel}
      <div class="sw-row"><label class="inline">Max active requests <input type="number" id="sw-maxreq" min="1" max="200" value="${esc(String(w.maxRequests || 80))}" style="width:70px"></label><span class="muted small">Upper bound on probes for the active pass (1–200). Ignored for passive-only runs.</span></div>
      ${w.error ? `<div class="callout error" id="sw-error">${esc(w.error)}</div>` : ""}
      <div class="sw-actions"><button type="button" class="btn" id="sw-back">← Back</button><span class="spacer"></span><button type="button" class="btn primary" id="sw-next">Next: review →</button></div>
    </div>`;
  } else {
    const p = (w.profiles || []).find((x) => x.key === w.profile) || { label: w.profile };
    const active = wizardActiveChecks(); const needs = wizardNeedsTarget();
    const target = wizardTargetObject();
    const activeTitles = active.map((id) => { const c = (w.activeChecks || []).find((x) => x.id === id); return c ? c.title : id; });
    body = `<div class="sw-step-body">
      <h3>Review &amp; start</h3>
      <div class="sw-review">
        <div class="sw-review-row"><span>Profile</span><b>${esc(p.label || w.profile)}${p.isCustom ? " (custom active checks)" : ""}</b></div>
        <div class="sw-review-row"><span>Target</span><span class="mono">${needs ? esc(target ? target.scheme + "://" + target.host + (target.port && !((target.scheme === "http" && target.port === 80) || (target.scheme === "https" && target.port === 443)) ? ":" + target.port : "") + (target.path || "/") : String(w.targetUrl || "")) : "— (passive only; no target needed)"}</span></div>
        <div class="sw-review-row"><span>Passive checks</span><span>${w.passiveCount} checks over all captured flows (no requests)</span></div>
        <div class="sw-review-row"><span>Active probes</span><span>${active.length ? `${active.length} check${active.length === 1 ? "" : "s"} · max ${Number(w.maxRequests) || 0} requests` : "none — passive only"}</span></div>
        ${activeTitles.length ? `<div class="sw-review-row"><span>Active set</span><span class="sw-active-titles">${activeTitles.map((t) => `<span class="pill">${esc(t)}</span>`).join(" ")}</span></div>` : ""}
      </div>
      <p class="sw-lead">A passive run and (when active checks are selected) an active run are recorded as scan runs and Dashboard tasks; findings land in Target → Issues. You can cancel while active probes are running.</p>
      ${w.error ? `<div class="callout error" id="sw-error">${esc(w.error)}</div>` : ""}
      <div class="sw-actions"><button type="button" class="btn" id="sw-back">← Back</button><span class="spacer"></span><button type="button" class="btn" id="sw-close">Cancel</button><button type="button" class="btn primary" id="sw-start">Start scan</button></div>
    </div>`;
  }
  root.innerHTML = `<div class="sw-overlay" id="sw-overlay"><div class="sw-modal" role="dialog" aria-modal="true" aria-label="New scan wizard">
    <div class="sw-head"><b>New scan</b><div class="sw-steps">${stepChip(1, "Target")}<span class="sw-arrow">→</span>${stepChip(2, "Profile")}<span class="sw-arrow">→</span>${stepChip(3, "Review & start")}</div><span class="spacer"></span><button type="button" class="btn sm" id="sw-close-x" ${w.busy ? "disabled" : ""} title="${w.busy ? "Cancel the scan first" : "Close wizard"}">Close</button></div>
    <div class="sw-body">${body}</div>
  </div></div>`;
  const overlay = $("#sw-overlay");
  if (overlay) overlay.addEventListener("mousedown", (e) => { if (e.target === overlay && !w.busy) closeScanWizard(); });
  for (const id of ["#sw-close", "#sw-close-x"]) { const el = $(id); if (el) el.addEventListener("click", () => { if (!w.busy) closeScanWizard(); }); }
  const bindClick = (id, fn) => { const el = $(id); if (el) el.addEventListener("click", fn); };
  bindClick("#sw-next", scanWizardNext);
  bindClick("#sw-back", scanWizardBack);
  bindClick("#sw-start", scanWizardStart);
  bindClick("#sw-cancel", scanWizardCancel);
  bindClick("#sw-view-issues", scanWizardViewIssues);
  bindClick("#sw-again", () => { w.outcome = null; w.error = ""; w.step = 1; renderScanWizard(); });
  const targetEl = $("#sw-target");
  if (targetEl) targetEl.addEventListener("input", (e) => { w.targetUrl = e.target.value; });
  root.querySelectorAll(".sw-chip").forEach((b) => b.addEventListener("click", () => { w.targetUrl = b.dataset.url || ""; const inp = $("#sw-target"); if (inp) inp.value = w.targetUrl; w.error = ""; }));
  root.querySelectorAll(".sw-profile").forEach((b) => b.addEventListener("click", () => scanWizardSelectProfile(b.dataset.key)));
  const maxEl = $("#sw-maxreq");
  if (maxEl) maxEl.addEventListener("input", (e) => { w.maxRequests = Number(e.target.value) || 0; });
  root.querySelectorAll(".sw-check-box").forEach((cb) => cb.addEventListener("change", () => {
    const id = cb.dataset.id;
    const cur = new Set(wizardActiveChecks());
    if (cb.checked) cur.add(id); else cur.delete(id);
    w.customChecks = (w.activeChecks || []).map((c) => c.id).filter((x) => cur.has(x));
    renderScanWizard();
  }));
  bindClick("#sw-checks-all", () => { w.customChecks = (w.activeChecks || []).map((c) => c.id); renderScanWizard(); });
  bindClick("#sw-checks-none", () => { w.customChecks = []; renderScanWizard(); });
}

// ===========================================================================
// COLLABORATOR — local HTTP callback listener (Open Suite parity P3; own implementation)
// ===========================================================================
function collabStatusInfo() {
  const c = state.collaborator;
  if (c.error) return { text: c.error, cls: "err" };
  if (c.running) return { text: `Listening on ${c.listenerAddr} · base ${c.stateBaseURL}`, cls: "on" };
  return { text: "Listener stopped", cls: "" };
}

function applyCollabState(st, syncInputs) {
  const c = state.collaborator;
  c.running = !!st.running;
  c.stateBind = st.bind || "127.0.0.1";
  c.statePort = st.port || 8099;
  c.stateBaseURL = st.baseURL || "";
  c.listenerAddr = st.listenerAddr || "";
  c.error = st.error || "";
  c.payloads = Array.isArray(st.payloads) ? st.payloads : [];
  if (syncInputs) { c.bind = c.stateBind; c.port = c.statePort; c.baseURL = c.stateBaseURL; }
}

function renderCollaboratorView() {
  const view = $("#view");
  if (!view) return;
  const c = state.collaborator;
  c.is = c.is || collabInteractshDefaults();
  if (!c.loaded) {
    view.innerHTML = `<div class="collab-wrap"><div class="seq-panel seq-empty"><div class="seq-empty-mark">◌</div><h3>Loading Collaborator…</h3><p>Fetching listener state and recorded interactions.</p></div></div>`;
    refreshCollaborator(false);
    return;
  }
  const status = collabStatusInfo();
  view.innerHTML = `<div class="collab-wrap" id="collab-wrap">
    <div class="collab-head">
      <div><h1>Collaborator</h1><p class="collab-lead">Catch out-of-band callbacks for blind testing: a local HTTP listener, or the Interactsh client for HTTP(S)/DNS/SMTP/LDAP interactions through a public or self-hosted server.</p></div>
      <span class="muted small collab-proto-note">Local HTTP listener · Interactsh client (HTTP/HTTPS/DNS/SMTP/LDAP)</span>
    </div>
    <div class="collab-guidance"><span class="muted small">TCP port-forward or tunnel your own listener if the target is remote — no external service is involved.</span><button type="button" class="btn link" id="collab-learn">How it works</button></div>
    <div class="callout collab-note" id="collab-note-full" hidden><b>How it works:</b> the listener records any HTTP request it receives; the token is the first path segment (or <span class="mono">?token=</span>). It is reachable from this machine on <span class="mono">127.0.0.1</span> (or bind <span class="mono">0.0.0.0</span> for LAN access). For a remote target, expose the port with your own tunnel or port-forward and put that public URL in <b>Base URL</b>; the listener itself stays local. Payloads and the running listener are session-only; recorded interactions persist in the project.</div>
    <div class="collab-grid">
      <section class="seq-panel collab-panel">
        <div class="seq-panel-head"><h3>1 · Listener</h3><span class="collab-status ${esc(status.cls)}" id="collab-status">${esc(status.text)}</span></div>
        <div class="seq-actions collab-listener-actions"><button type="button" class="btn primary" id="collab-start">${c.running ? "Restart listener" : "Start listener"}</button><button type="button" class="btn" id="collab-stop" ${c.running ? "" : "disabled"}>Stop</button><span class="muted small">Use <span class="mono">0.0.0.0</span> to accept LAN/external requests; Base URL can be a tunnel address.</span></div>
        <details class="collab-listener" id="collab-listener" ${c.running ? "" : "open"}>
          <summary>Listener settings <span class="muted small mono">${esc(c.bind || "127.0.0.1")}:${esc(String(c.port || 8099))}</span></summary>
          <div class="collab-form-row">
            <label class="seq-field">Bind host <input type="text" id="collab-bind" value="${esc(c.bind || "127.0.0.1")}" placeholder="127.0.0.1" spellcheck="false" style="width:120px"></label>
            <label class="seq-field">Port <input type="number" id="collab-port" min="1" max="65535" value="${esc(String(c.port || 8099))}" style="width:82px"></label>
            <label class="seq-field grow">Base URL <input type="text" id="collab-base" value="${esc(c.baseURL || "")}" placeholder="auto: http://127.0.0.1:${esc(String(c.statePort || 8099))}" spellcheck="false"></label>
          </div>
        </details>
      </section>
      <section class="seq-panel collab-panel">
        <div class="seq-panel-head"><h3>2 · Payloads</h3><span class="muted small">unique tokens for your test parameters</span></div>
        <div class="seq-actions"><label class="seq-field">How many <input type="number" id="collab-mint-count" min="1" max="20" value="${esc(String(c.mintCount || 3))}" style="width:60px"></label><button type="button" class="btn primary" id="collab-mint" ${c.running ? "" : "disabled"}>Generate &amp; copy</button><span class="muted small">${c.running ? `Payload base: <span class="mono">${esc(c.stateBaseURL)}</span>` : "Start the listener to generate payloads."}</span></div>
        <div class="collab-payloads" id="collab-payloads"></div>
      </section>
    </div>
    ${collabInteractshPanelHtml()}
    <section class="seq-panel collab-panel collab-interactions">
      <div class="seq-panel-head collab-int-head"><h3>3 · Interactions</h3><span class="muted small" id="collab-count"></span><span class="spacer"></span>${collabProtoChipsHtml()}<input type="text" id="collab-search" class="collab-search" placeholder="Search interactions…" value="${esc(c.search || "")}" spellcheck="false" autocomplete="off" aria-label="Search interactions"><label class="inline"><input type="checkbox" id="collab-auto" ${c.polling ? "checked" : ""}> Poll automatically</label><button type="button" class="btn sm" id="collab-refresh">Poll now</button><button type="button" class="btn sm danger" id="collab-clear">Clear all</button></div>
      <div class="collab-split"><div class="table-wrap collab-table-wrap" id="collab-table-wrap"></div><div class="collab-detail" id="collab-detail"></div></div>
    </section>
  </div>`;
  renderCollabPayloads();
  renderInteractshPayloads();
  renderCollabInteractions();
  const bindIn = (id, key, num) => { const el = $(id); if (el) el.addEventListener("input", () => { c[key] = num ? Number(el.value) : el.value; }); };
  bindIn("#collab-bind", "bind"); bindIn("#collab-port", "port", true); bindIn("#collab-base", "baseURL"); bindIn("#collab-mint-count", "mintCount", true);
  $("#collab-start").addEventListener("click", startCollaborator);
  $("#collab-stop").addEventListener("click", stopCollaborator);
  $("#collab-mint").addEventListener("click", () => mintCollaboratorPayloads(true));
  $("#collab-refresh").addEventListener("click", async () => {
    c.lastSync = 0;
    const isNow = c.is || {};
    if (isNow.running && !c.isPolling) { await pollInteractsh(true); return; }
    await refreshCollaborator(false);
  });
  $("#collab-auto").addEventListener("change", (e) => { c.polling = e.target.checked; });
  $("#collab-clear").addEventListener("click", clearCollabInteractions);
  const collabSearch = $("#collab-search");
  if (collabSearch) collabSearch.addEventListener("input", (e) => { c.search = e.target.value; renderCollabInteractions(); });
  view.querySelectorAll(".collab-chip").forEach((b) => b.addEventListener("click", () => {
    c.proto = b.dataset.proto;
    view.querySelectorAll(".collab-chip").forEach((x) => x.classList.toggle("active", x === b));
    renderCollabInteractions();
  }));
  const collabLearn = $("#collab-learn");
  if (collabLearn) collabLearn.addEventListener("click", () => { const n = $("#collab-note-full"); if (n) n.hidden = !n.hidden; });
  bindInteractshControls();
}

function renderCollabPayloads() {
  const root = $("#collab-payloads");
  if (!root) return;
  const c = state.collaborator;
  const list = (c.payloads || []).slice().reverse();
  if (!list.length) {
    root.innerHTML = `<div class="collab-empty"><b>No payloads yet</b><span>Start the listener, then <b>Generate &amp; copy</b> to mint unique callback URLs.</span></div>`;
    return;
  }
  root.innerHTML = list.map((p) => `<div class="collab-payload" data-token="${esc(p.token)}"><span class="collab-token mono">${esc(p.token)}</span><input type="text" readonly class="mono collab-payload-url" value="${esc(p.url)}" aria-label="Payload URL" spellcheck="false"><button type="button" class="btn sm collab-copy">Copy</button></div>`).join("");
  root.querySelectorAll(".collab-copy").forEach((b) => b.addEventListener("click", () => {
    const url = b.closest(".collab-payload").querySelector("input").value;
    copyCollab(url, "Payload URL copied to clipboard");
  }));
}

function renderCollabInteractions() {
  const wrap = $("#collab-table-wrap");
  const detail = $("#collab-detail");
  const cnt = $("#collab-count");
  if (!wrap || !detail) return;
  const c = state.collaborator;
  const allItems = c.interactions || [];
  const q = String(c.search || "").trim().toLowerCase();
  const proto = c.proto || "all";
  const items = allItems.filter((m) => {
    if (proto !== "all" && collabProtoOf(m) !== proto) return false;
    if (!q) return true;
    return [m.token, m.method, m.path, m.query || "", m.bodyText || "", m.remoteAddr || "", String(m.status || ""), collabProtoOf(m), m.host || "", m.source || "", fmtTime(m.receivedAt)].join(" ").toLowerCase().includes(q);
  });
  if (cnt) cnt.textContent = `${Number(c.total) || 0} interaction${(Number(c.total) || 0) === 1 ? "" : "s"}${(Number(c.total) || 0) > allItems.length ? ` (newest ${allItems.length})` : ""}${(q || proto !== "all") ? ` · showing ${items.length}` : ""}`;
  const collabEmptyHtml = (title, body, withIcon) => `<div class="collab-empty collab-empty-lg">${withIcon ? `<div class="collab-empty-ico" aria-hidden="true"><svg viewBox="0 0 64 48" width="64" height="48"><rect x="8" y="10" width="48" height="30" rx="4" fill="none" stroke="#d9c6b4" stroke-width="1.8"/><path d="M8 20h15l4 6h10l4-6h15" fill="none" stroke="#e8872a" stroke-width="1.8" stroke-linejoin="round"/><circle cx="48" cy="12" r="3" fill="#e8872a"/></svg></div>` : ""}<b>${title}</b><span>${body}</span></div>`;
  if (!allItems.length) {
    wrap.innerHTML = collabEmptyHtml("Your interactions will appear here", "Send a request to one of the payload URLs above, or point a target at the listener. Hits appear here automatically when polling is on.", true);
    detail.innerHTML = "";
    return;
  }
  if (!items.length) {
    wrap.innerHTML = collabEmptyHtml("No interactions match", "Clear the search or switch the protocol filter to All to see every recorded hit.", false);
    detail.innerHTML = "";
    return;
  }
  const rows = items.map((m) => { const p = collabProtoOf(m); return `<tr data-id="${m.id}" class="${m.id === c.selectedId ? "selected" : ""}"><td class="nowrap">${esc(fmtTime(m.receivedAt))}</td><td><span class="collab-proto collab-proto-${esc(p)}" title="${esc(m.source === "interactsh" ? "Interactsh client" : "Local listener")}">${esc(p.toUpperCase())}</span></td><td class="mono collab-token-cell" title="${esc(m.token || "")}"><span class="collab-token-text">${esc(m.token || "")}</span></td><td>${esc(m.method || "")}</td><td class="mono" title="${esc(m.path || "")}">${esc(m.path || "")}</td><td class="mono" title="${esc(m.query || "")}">${esc(m.query || "")}</td><td class="mono">${esc(m.remoteAddr || "")}</td><td class="num">${Number(m.bodyLen) || 0}</td></tr>`; }).join("");
  wrap.innerHTML = `<table class="data-table collab-table" id="collab-table"><thead><tr><th>Received</th><th>Proto</th><th>Token / ID</th><th>Method</th><th>Path</th><th>Query</th><th>Remote addr</th><th>Body</th></tr></thead><tbody>${rows}</tbody></table>`;
  wrap.querySelectorAll("tr[data-id]").forEach((tr) => tr.addEventListener("click", () => { c.selectedId = Number(tr.dataset.id); renderCollabInteractions(); }));
  const sel = items.find((x) => x.id === c.selectedId) || null;
  if (!sel) { detail.innerHTML = `<div class="collab-empty small">Select an interaction to see its headers and body.</div>`; return; }
  detail.innerHTML = collabDetailHtml(sel);
  $("#collab-del-selected").addEventListener("click", deleteCollabInteraction);
}

async function refreshCollaborator(silent) {
  const c = state.collaborator;
  if (c.busy) return;
  try {
    const [st, page, ist] = await Promise.all([App.GetCollaboratorState(), App.GetCollaboratorInteractions(500), App.GetInteractshState().catch(() => null)]);
    const wasRunning = c.running, wasErr = c.error, oldPayloadCount = c.payloads.length;
    const prevIs = c.is || {};
    const wasIsRunning = !!prevIs.running, wasIsErr = prevIs.error || "";
    applyCollabState(st, !silent && !c.loaded);
    applyInteractshState(ist, !(c.is && c.is.cfgLoaded));
    c.loaded = true;
    c.interactions = page && Array.isArray(page.items) ? page.items : [];
    c.total = page && Number.isFinite(Number(page.total)) ? Number(page.total) : c.interactions.length;
    if (page && page.error) c.error = page.error;
    if (c.selectedId && !c.interactions.some((x) => x.id === c.selectedId)) c.selectedId = null;
    if (state.tab !== "collaborator") return;
    if (!silent || wasRunning !== c.running || wasErr !== c.error || oldPayloadCount !== c.payloads.length || wasIsRunning !== !!(c.is && c.is.running) || wasIsErr !== ((c.is && c.is.error) || "")) {
      renderCollaboratorView();
      return;
    }
    updateCollabStatusEls();
    renderCollabInteractions();
  } catch (e) {
    if (!silent) { c.loaded = true; c.error = errorMsg(e); if (state.tab === "collaborator") renderCollaboratorView(); }
  }
}

async function startCollaborator() {
  const c = state.collaborator;
  if (c.busy) return;
  c.busy = true;
  const port = Number(c.port);
  try {
    const st = await App.StartCollaborator(String(c.bind || "").trim() || "127.0.0.1", Number.isFinite(port) ? Math.round(port) : 8099, String(c.baseURL || "").trim());
    c.busy = false;
    applyCollabState(st, true);
    if (state.tab === "collaborator") renderCollaboratorView();
    if (st.error) toast(st.error, "error"); else toast(`Callback listener running on ${st.listenerAddr}`, "ok");
  } catch (e) { c.busy = false; c.error = errorMsg(e); if (state.tab === "collaborator") renderCollaboratorView(); toast(errorMsg(e), "error"); }
}

async function stopCollaborator() {
  const c = state.collaborator;
  if (c.busy) return;
  c.busy = true;
  try {
    const st = await App.StopCollaborator();
    c.busy = false;
    applyCollabState(st, false);
    if (state.tab === "collaborator") renderCollaboratorView();
    toast("Collaborator listener stopped", "ok");
  } catch (e) { c.busy = false; toast(errorMsg(e), "error"); }
}

async function mintCollaboratorPayloads(autoCopy) {
  const c = state.collaborator;
  if (c.busy) return;
  const count = Math.max(1, Math.min(20, Number(c.mintCount) || 3));
  c.busy = true;
  try {
    const before = c.payloads.length;
    const st = await App.MintCollaboratorPayloads(count);
    c.busy = false;
    applyCollabState(st, false);
    if (state.tab === "collaborator") renderCollaboratorView();
    if (st.error) { toast(st.error, "error"); return; }
    const fresh = c.payloads.slice(before);
    if (autoCopy && fresh.length) await copyCollab(fresh.map((p) => p.url).join("\n"), `Copied ${fresh.length} payload URL${fresh.length === 1 ? "" : "s"} to clipboard`);
  } catch (e) { c.busy = false; toast(errorMsg(e), "error"); }
}

async function copyCollab(text, message) {
  try {
    await navigator.clipboard.writeText(text);
    toast(message || "Copied to clipboard", "ok");
  } catch (e) { toast("Clipboard unavailable: " + errorMsg(e), "error"); }
}

async function deleteCollabInteraction() {
  const c = state.collaborator;
  if (!c.selectedId) return;
  const id = c.selectedId;
  try {
    await App.DeleteCollaboratorInteraction(id);
    c.selectedId = null; c.lastSync = 0;
    await refreshCollaborator(true);
    if (state.tab === "collaborator") renderCollabInteractions();
  } catch (e) { toast(errorMsg(e), "error"); }
}

async function clearCollabInteractions() {
  const c = state.collaborator;
  const total = Number(c.total) || 0;
  if (!total) { toast("No interactions to clear", "error"); return; }
  if (!(await appConfirm({ title: "Clear collaborator interactions", message: `Clear all ${total} recorded collaborator interaction${total === 1 ? "" : "s"}?`, okLabel: "Clear" }))) return;
  try {
    await App.ClearCollaboratorInteractions();
    c.interactions = []; c.total = 0; c.selectedId = null; c.lastSync = 0;
    if (state.tab === "collaborator") renderCollabInteractions();
    toast("Collaborator interactions cleared", "ok");
  } catch (e) { toast(errorMsg(e), "error"); }
}

// ---- Interactsh client (Collaborator tab): server domain, token, poll interval, payloads, filters ----
const COLLAB_IS_DOMAINS = ["oast.pro", "oast.live", "oast.site", "oast.online", "oast.fun", "oast.me", "interact.sh"];

function collabInteractshDefaults() {
  return { running: false, domain: "oast.pro", serverURL: "https://oast.pro", host: "oast.pro", token: "", pollInterval: 5, correlationId: "", payloads: [], lastPollAt: 0, lastNew: 0, lastError: "", error: "", cfgLoaded: false };
}

function collabProtoOf(m) { return String((m && m.protocol) || "http").toLowerCase(); }

function collabProtoChipsHtml() {
  const cur = state.collaborator.proto || "all";
  const all = [["all", "All"], ["http", "HTTP"], ["https", "HTTPS"], ["dns", "DNS"], ["smtp", "SMTP"], ["ldap", "LDAP"]];
  return `<span class="collab-chips" role="group" aria-label="Protocol filter">` + all.map((x) => `<button type="button" class="collab-chip${cur === x[0] ? " active" : ""}" data-proto="${x[0]}">${x[1]}</button>`).join("") + `</span>`;
}

function applyInteractshState(st, syncConfig) {
  if (!st) return;
  const c = state.collaborator;
  const is = c.is || (c.is = collabInteractshDefaults());
  is.running = !!st.running;
  is.domain = st.domain || is.domain || "oast.pro";
  is.serverURL = st.serverURL || "";
  is.host = st.host || is.host || "";
  is.correlationId = st.correlationId || "";
  is.payloads = Array.isArray(st.payloads) ? st.payloads : [];
  is.lastPollAt = Number(st.lastPollAt) || 0;
  is.lastNew = Number(st.lastNew) || 0;
  is.lastError = st.lastError || "";
  is.error = st.error || "";
  if (syncConfig || !is.cfgLoaded) {
    is.token = st.token || "";
    is.pollInterval = Number(st.pollInterval) > 0 ? Number(st.pollInterval) : 5;
    is.cfgLoaded = true;
  }
}

function interactshStatusInfo() {
  const is = state.collaborator.is || {};
  if (is.error) return { text: is.error, cls: "err" };
  if (is.running) return { text: `Connected · ${is.serverURL || is.domain} · correlation ${is.correlationId || ""}`, cls: "on" };
  if (is.lastError) return { text: "Not connected · " + is.lastError, cls: "err" };
  return { text: "Not connected", cls: "" };
}

function updateCollabStatusEls() {
  const c = state.collaborator;
  const stEl = $("#collab-status");
  if (stEl) { const s = collabStatusInfo(); stEl.textContent = s.text; stEl.className = "collab-status " + s.cls; }
  const isEl = $("#is-status");
  if (isEl) { const s = interactshStatusInfo(); isEl.textContent = s.text; isEl.className = "collab-status " + s.cls; }
}

function interactshFormValues() {
  const c = state.collaborator; const is = c.is || {};
  const dsel = $("#is-domain");
  const dom = is.domain || "oast.pro";
  const choice = dsel ? dsel.value : (COLLAB_IS_DOMAINS.includes(dom) ? dom : "custom");
  const customEl = $("#is-server");
  const tokenEl = $("#is-token");
  const pollEl = $("#is-poll");
  let domain = choice === "custom" ? String(customEl ? customEl.value : dom).trim() : choice;
  if (choice !== "custom" && !domain) domain = dom;
  const token = tokenEl ? tokenEl.value.trim() : String(is.token || "").trim();
  let poll = parseInt(pollEl ? pollEl.value : String(is.pollInterval || 5), 10);
  if (!Number.isFinite(poll) || poll < 1) poll = 5;
  if (poll > 3600) poll = 3600;
  return { choice, domain, token, pollInterval: poll };
}

function collabInteractshPanelHtml() {
  const c = state.collaborator;
  const is = c.is || collabInteractshDefaults();
  const status = interactshStatusInfo();
  const curDom = is.domain || "oast.pro";
  const choice = COLLAB_IS_DOMAINS.includes(curDom) ? curDom : "custom";
  const domainOpts = COLLAB_IS_DOMAINS.map((d) => `<option value="${d}" ${choice === d ? "selected" : ""}>${d}</option>`).join("") + `<option value="custom" ${choice === "custom" ? "selected" : ""}>Custom server URL…</option>`;
  const running = !!is.running;
  const payloadDomain = running && is.host ? is.host : "";
  const hint = running
    ? `Connected to <span class="mono">${esc(is.serverURL || is.domain)}</span>${is.lastError ? ` · <span class="collab-status err">last poll error: ${esc(is.lastError)}</span>` : " · polling uses the interval above"}. Poll interval changes apply immediately; domain/token changes apply on Reconnect.`
    : `Presets: <span class="mono">oast.pro</span>, <span class="mono">oast.live</span>, <span class="mono">oast.site</span>, <span class="mono">oast.online</span>, <span class="mono">oast.fun</span>, <span class="mono">oast.me</span>, <span class="mono">interact.sh</span> — or pick <b>Custom server URL…</b> for a self-hosted server (e.g. <span class="mono">http://127.0.0.1:8443</span>).`;
  return `
    <div class="collab-guidance"><span class="muted small">Interactsh client: choose an Interactsh server domain, connect, mint payloads and poll for HTTP(S)/DNS/SMTP/LDAP callbacks. Interactions land in the same table below with a protocol badge.</span><button type="button" class="btn link" id="is-learn">How it works</button></div>
    <div class="callout collab-note" id="is-note-full" hidden><b>How it works:</b> the client registers a fresh correlation ID and RSA key with the Interactsh server (<span class="mono">/register</span>), then polls <span class="mono">/poll</span> every <b>Poll interval</b> seconds while “Poll automatically” is on and this tab is open, decrypting each interaction with its private key (RSA-OAEP + AES-256-CTR; PKCS#1 v1.5 + AES-CFB fallback for older servers). Payloads are <span class="mono">&lt;correlationID&gt;&lt;nonce&gt;.&lt;domain&gt;</span> hosts and <span class="mono">http://…</span> URLs. The auth token is optional and sent as <span class="mono">Authorization</span>. Connection and payloads are session-only; interactions persist in this project. Use only servers you are allowed to use.</div>
    <section class="seq-panel collab-panel collab-is-panel" id="collab-is">
      <div class="seq-panel-head"><h3>Interactsh client</h3><span class="collab-status ${esc(status.cls)}" id="is-status">${esc(status.text)}</span></div>
      <div class="seq-actions collab-listener-actions">
        <button type="button" class="btn primary" id="is-connect" ${c.isBusy ? "disabled" : ""}>${running ? "Reconnect" : "Connect"}</button>
        <button type="button" class="btn" id="is-disconnect" ${running ? "" : "disabled"}>Disconnect</button>
        <span class="muted small">${running ? `Correlation ID <span class="mono">${esc(is.correlationId || "")}</span>${is.lastNew ? ` · last poll: <b>${is.lastNew}</b> new` : ""}` : "Pick a domain (or a custom server URL), then connect."}</span>
      </div>
      <div class="collab-form-row collab-is-form">
        <label class="seq-field">Server domain <select id="is-domain" ${running ? "disabled" : ""}>${domainOpts}</select></label>
        <label class="seq-field grow" id="is-custom-wrap" ${choice === "custom" ? "" : "hidden"}>Custom server URL <input type="text" id="is-server" value="${esc(choice === "custom" ? curDom : "")}" placeholder="oast.pro or https://your.server:8443" spellcheck="false" autocomplete="off"></label>
        <label class="seq-field">Auth token <input type="password" id="is-token" value="${esc(is.token || "")}" placeholder="optional" autocomplete="off" spellcheck="false" style="width:140px" ${running ? "disabled" : ""}></label>
        <label class="seq-field">Poll interval <input type="number" id="is-poll" min="1" max="3600" value="${esc(String(is.pollInterval || 5))}" style="width:68px"> sec</label>
      </div>
      <div class="hint collab-is-hint" id="is-hint">${hint}</div>
    </section>
    <div class="collab-grid collab-is-grid">
      <section class="seq-panel collab-panel">
        <div class="seq-panel-head"><h3>Interactsh payloads</h3><span class="muted small">unique hosts &amp; URLs for OOB tests</span></div>
        <div class="seq-actions"><label class="seq-field">How many <input type="number" id="is-mint-count" min="1" max="20" value="${esc(String(c.isMintCount || 3))}" style="width:60px"></label><button type="button" class="btn primary" id="is-mint" ${running ? "" : "disabled"}>Generate &amp; copy</button><span class="muted small">${running ? `Payload domain: <span class="mono">${esc(payloadDomain || is.host || "")}</span>` : "Connect to an Interactsh server first."}</span></div>
        <div class="collab-payloads" id="is-payloads"></div>
      </section>
      <section class="seq-panel collab-panel collab-is-tips">
        <div class="seq-panel-head"><h3>Supported protocols</h3><span class="muted small">rendered &amp; filterable above the table</span></div>
        <div class="collab-is-tip-body">
          <p class="muted small">Interactsh callbacks appear in the <b>Interactions</b> table below with a protocol badge. Use the filter chips to show only one protocol:</p>
          <div class="collab-proto-legend"><span class="collab-proto collab-proto-http">HTTP</span><span class="collab-proto collab-proto-https">HTTPS</span><span class="collab-proto collab-proto-dns">DNS</span><span class="collab-proto collab-proto-smtp">SMTP</span><span class="collab-proto collab-proto-ldap">LDAP</span></div>
          <p class="muted small">Embed a payload host in a <b>Host header</b> or HTTP URL, a <b>DNS name</b>, an <b>email address</b> (SMTP) or an <b>LDAP URL</b>. Search matches protocol, token, method, path, query, host, body, remote address and time.</p>
        </div>
      </section>
    </div>`;
}

function renderInteractshPayloads() {
  const root = $("#is-payloads");
  if (!root) return;
  const c = state.collaborator;
  const is = c.is || collabInteractshDefaults();
  const list = (is.payloads || []).slice().reverse();
  if (!list.length) {
    root.innerHTML = `<div class="collab-empty"><b>No Interactsh payloads yet</b><span>${is.running ? "Click <b>Generate &amp; copy</b> to mint payload hosts and URLs for this session." : "Connect to an Interactsh server, then <b>Generate &amp; copy</b>."}</span></div>`;
    return;
  }
  root.innerHTML = list.map((p) => `<div class="is-payload" data-token="${esc(p.id)}">
      <div class="is-payload-row"><span class="collab-token mono is-payload-token" title="payload id ${esc(p.id)}">${esc(String(p.id || "").slice(-13))}</span><input type="text" readonly class="mono is-payload-url" value="${esc(p.url || "")}" aria-label="Interactsh payload URL" spellcheck="false"><button type="button" class="btn sm is-payload-copy" data-kind="url" title="Copy the URL payload">Copy URL</button></div>
      <div class="is-payload-row"><span class="muted small is-payload-hostlabel">host</span><input type="text" readonly class="mono is-payload-host" value="${esc(p.host || "")}" aria-label="Interactsh payload host" spellcheck="false"><button type="button" class="btn sm is-payload-copy" data-kind="host" title="Copy the host payload (DNS, SMTP, LDAP)">Copy host</button></div>
    </div>`).join("");
  root.querySelectorAll(".is-payload-copy").forEach((b) => b.addEventListener("click", () => {
    const row = b.closest(".is-payload");
    const isHost = b.dataset.kind === "host";
    const val = isHost ? row.querySelector(".is-payload-host").value : row.querySelector(".is-payload-url").value;
    copyCollab(val, isHost ? "Payload host copied to clipboard" : "Payload URL copied to clipboard");
  }));
}

function bindInteractshControls() {
  const c = state.collaborator;
  const connect = $("#is-connect"); if (connect) connect.addEventListener("click", startInteractsh);
  const disc = $("#is-disconnect"); if (disc) disc.addEventListener("click", stopInteractsh);
  const mint = $("#is-mint"); if (mint) mint.addEventListener("click", () => mintInteractshPayloads(true));
  const domainSel = $("#is-domain");
  if (domainSel) domainSel.addEventListener("change", () => {
    const wrap = $("#is-custom-wrap");
    if (wrap) wrap.hidden = domainSel.value !== "custom";
    if (domainSel.value === "custom") { const inp = $("#is-server"); if (inp) inp.focus(); }
    saveInteractshConfig(false);
  });
  const serverEl = $("#is-server"); if (serverEl) serverEl.addEventListener("change", () => saveInteractshConfig(false));
  const tokenEl = $("#is-token"); if (tokenEl) tokenEl.addEventListener("change", () => saveInteractshConfig(false));
  const pollEl = $("#is-poll");
  if (pollEl) {
    pollEl.addEventListener("input", () => { const v = parseInt(pollEl.value, 10); if (Number.isFinite(v) && v >= 1 && v <= 3600) { c.is.pollInterval = v; } });
    pollEl.addEventListener("change", () => { saveInteractshConfig(false); });
  }
  const mintCountEl = $("#is-mint-count");
  if (mintCountEl) mintCountEl.addEventListener("input", () => { const n = parseInt(mintCountEl.value, 10); if (Number.isFinite(n)) c.isMintCount = Math.max(1, Math.min(20, n)); });
  const learn = $("#is-learn");
  if (learn) learn.addEventListener("click", () => { const n = $("#is-note-full"); if (n) n.hidden = !n.hidden; });
}

async function saveInteractshConfig(showToast) {
  const c = state.collaborator;
  if (c.isSaving) return;
  c.isSaving = true;
  try {
    const f = interactshFormValues();
    const st = await App.SaveInteractshConfig(f.domain, f.token, f.pollInterval);
    if (st && !st.running) {
      // keep the form's editable token/poll values; adopt the saved domain/endpoint
      const keepToken = c.is.token, keepPoll = c.is.pollInterval, keepDomain = c.is.domain;
      applyInteractshState(st, false);
      c.is.token = keepToken; c.is.pollInterval = keepPoll; c.is.domain = keepDomain || st.domain;
    } else if (st) {
      applyInteractshState(st, false);
    }
    if (showToast) toast("Interactsh settings saved", "ok");
  } catch (e) { if (showToast) toast(errorMsg(e), "error"); }
  finally { c.isSaving = false; }
}

async function startInteractsh() {
  const c = state.collaborator; const is = c.is || (c.is = collabInteractshDefaults());
  if (c.isBusy) return;
  const f = interactshFormValues();
  if (f.choice === "custom" && !f.domain) { toast("Enter a custom Interactsh server URL or pick a domain preset", "error"); return; }
  c.isBusy = true;
  const btn = $("#is-connect"); if (btn) { btn.disabled = true; btn.textContent = "Connecting…"; }
  try {
    const st = await App.StartInteractsh(f.domain, f.token, f.pollInterval);
    c.isBusy = false;
    applyInteractshState(st, true);
    c.isLastPoll = Date.now();
    if (st.error) toast("Interactsh: " + st.error, "error");
    else toast(`Interactsh connected · ${st.serverURL || f.domain} · correlation ${st.correlationId || ""}`, "ok");
    if (state.tab === "collaborator") renderCollaboratorView();
  } catch (e) {
    c.isBusy = false; is.error = errorMsg(e);
    if (state.tab === "collaborator") renderCollaboratorView();
    toast(errorMsg(e), "error");
  }
}

async function stopInteractsh() {
  const c = state.collaborator;
  if (c.isBusy) return;
  c.isBusy = true;
  try {
    const st = await App.StopInteractsh();
    c.isBusy = false;
    applyInteractshState(st, false);
    toast("Interactsh client disconnected", "ok");
    if (state.tab === "collaborator") renderCollaboratorView();
  } catch (e) { c.isBusy = false; toast(errorMsg(e), "error"); }
}

async function mintInteractshPayloads(autoCopy) {
  const c = state.collaborator; const is = c.is || (c.is = collabInteractshDefaults());
  if (c.isBusy) return;
  const count = Math.max(1, Math.min(20, Number(c.isMintCount) || 3));
  c.isBusy = true;
  try {
    const before = (is.payloads || []).length;
    const st = await App.MintInteractshPayloads(count);
    c.isBusy = false;
    applyInteractshState(st, false);
    if (state.tab === "collaborator") renderCollaboratorView();
    if (st.error) { toast(st.error, "error"); return; }
    const fresh = (is.payloads || []).slice(before);
    if (autoCopy && fresh.length) await copyCollab(fresh.map((p) => p.url).join("\n"), `Copied ${fresh.length} payload URL${fresh.length === 1 ? "" : "s"} to clipboard`);
  } catch (e) { c.isBusy = false; toast(errorMsg(e), "error"); }
}

async function pollInteractsh(manual) {
  const c = state.collaborator; const is = c.is || {};
  if (!is.running) { if (manual) toast("Connect the Interactsh client first", "error"); return; }
  if (c.isPolling) return;
  c.isPolling = true;
  try {
    const res = await App.PollInteractsh();
    c.isLastPoll = Date.now();
    if (res && res.state) applyInteractshState(res.state, false);
    if (res && res.new > 0) toast(`Interactsh: ${res.new} new interaction${res.new === 1 ? "" : "s"}`, "ok");
    if (res && res.error && manual) toast("Interactsh poll failed: " + res.error, "error");
    await refreshCollaborator(true);
    if (state.tab === "collaborator") { renderCollabInteractions(); updateCollabStatusEls(); }
  } catch (e) { if (manual) toast(errorMsg(e), "error"); }
  finally { c.isPolling = false; }
}

function collabDetailHtml(sel) {
  const p = collabProtoOf(sel);
  const isInteractsh = String(sel.source || "") === "interactsh";
  const hdrs = (sel.headers || []).map((h) => `${h.name}: ${h.value}`).join("\n");
  const hasBody = !!(sel.bodyText || sel.bodyBase64);
  const bodyBlock = sel.bodyBase64
    ? `<div class="muted small">Binary body (${Number(sel.bodyLen) || 0} bytes) — Base64</div><pre class="collab-pre">${esc(sel.bodyBase64)}</pre>`
    : (sel.bodyText ? `<pre class="collab-pre">${esc(sel.bodyText)}</pre>` : `<div class="muted small">(empty body)</div>`);
  const kv = `<div class="collab-kv">
      <span>Protocol</span><span><span class="collab-proto collab-proto-${esc(p)}">${esc(p.toUpperCase())}</span></span>
      <span>Source</span><span>${isInteractsh ? "Interactsh client" : "Local listener"}</span>
      <span>Token / ID</span><span class="mono">${esc(sel.token || "")}</span>
      <span>Method</span><span>${esc(sel.method || "")}</span>
      <span>Path</span><span class="mono">${esc(sel.path || "—")}</span>
      <span>Query</span><span class="mono">${esc(sel.query || "—")}</span>
      <span>Host</span><span class="mono">${esc(sel.host || "—")}</span>
      <span>Remote address</span><span class="mono">${esc(sel.remoteAddr || "—")}</span>
    </div>`;
  const headerSection = (sel.headers && sel.headers.length) ? `<div class="collab-detail-section">Headers</div><pre class="collab-pre">${esc(hdrs || "(none)")}</pre>` : "";
  const bodySection = (!isInteractsh || hasBody) ? `<div class="collab-detail-section">Body</div>${bodyBlock}` : "";
  const rawSection = (isInteractsh && sel.rawText) ? `<div class="collab-detail-section">Raw interaction</div><pre class="collab-pre collab-raw">${esc(sel.rawText)}</pre>` : "";
  return `<div class="collab-detail-head"><b>Interaction #${sel.id}</b><span class="muted small">${esc(fmtTime(sel.receivedAt))}</span><span class="spacer"></span><button type="button" class="btn sm danger" id="collab-del-selected">Delete</button></div>${kv}${headerSection}${bodySection}${rawSection}`;
}

// ===========================================================================
// SEQUENCER — token randomness analysis (Open Suite parity P2; own implementation)
// ===========================================================================
function seqTokenLines() {
  return String(state.sequencer.text || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
}

function seqUpdateCount() {
  const el = $("#seq-sample-count");
  if (!el) return;
  const lines = seqTokenLines();
  const chars = lines.reduce((a, s) => a + s.length, 0);
  el.textContent = `${lines.length} token${lines.length === 1 ? "" : "s"} · ${chars.toLocaleString()} character${chars === 1 ? "" : "s"}`;
}

function seqStatusLabel(s) {
  return s === "pass" ? "PASS" : s === "weak" ? "REVIEW" : s === "fail" ? "FAIL" : "INFO";
}

function seqReadOptions() {
  const sq = state.sequencer;
  const dev = Number(sq.deviation);
  return {
    decodeBase64: !!sq.decodeBase64,
    ignoreLengthDeviation: Number.isFinite(dev) ? Math.max(0, Math.min(100, Math.round(dev))) : 5,
    padShort: !!sq.padShort,
    padChar: String(sq.padChar || "0"),
    enabledTests: seqEnabledTests(), // null = all tests enabled; [] = none enabled; array = subset
  };
}

function seqCaptureRegex(loc, name) {
  const n = String(name || "").trim();
  if (!n) return "";
  const esc = n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (loc === "cookie") return `${esc}=([^;\\s]+)`;
  if (loc === "form") return `${esc}=([^&\\s]+)`;
  return "";
}

function seqApplyLocation(cap) {
  if (cap.loc === "cookie" || cap.loc === "form") cap.regex = seqCaptureRegex(cap.loc, cap.locName);
}

async function loadSeqPickFlows(force) {
  const sq = state.sequencer;
  if (sq.pickLoading || (sq.pickLoaded && !force)) return;
  sq.pickLoading = true;
  try {
    const res = await App.GetFlows(200, 0, "");
    sq.pickFlows = (res && res.flows) || [];
    sq.pickLoaded = true;
  } catch (_) { sq.pickFlows = sq.pickFlows || []; sq.pickLoaded = true; }
  sq.pickLoading = false;
  if (state.tab === "sequencer" && state.sequencer.sub === "live") renderSeqPickBody();
}

function renderSeqPickBody() {
  const el = $("#seq-pick-body");
  if (!el) return;
  const sq = state.sequencer;
  if (!sq.pickLoaded) { if (!sq.pickLoading) { el.innerHTML = `<div class="hint">Loading captured flows…</div>`; loadSeqPickFlows(false); } return; }
  const flows = (sq.pickFlows || []).filter((f) => f && f.host);
  const selected = flows.find((f) => f.id === sq.pickFlowId) || null;
  const selNote = selected ? `<div class="seq-pick-sel">Using captured flow #${selected.id} — <span class="mono">${esc(String(selected.method || "GET").toUpperCase())} ${esc(selected.url || ((selected.host || "") + (selected.path || "/")))}</span> <button type="button" class="btn sm" id="seq-pick-clear">Clear</button></div>` : "";
  if (!flows.length) {
    el.innerHTML = `<div class="hint">No captured flows yet — send a request through the proxy first, then reopen this list. You can still type the URL, headers and body below.</div>`;
    return;
  }
  const list = flows.slice(0, 12);
  el.innerHTML = selNote + `<div class="table-wrap seq-pick-wrap"><table class="data-table seq-pick-table" id="seq-pick-table"><thead><tr><th>#</th><th>Host</th><th>Method</th><th>Request</th><th>Time</th><th></th></tr></thead><tbody>${list.map((f) => `<tr data-id="${f.id}" class="${f.id === sq.pickFlowId ? "selected" : ""}"><td class="num">${f.id}</td><td>${esc(f.host || "")}</td><td>${esc(String(f.method || "GET").toUpperCase())}</td><td class="mono" title="${esc(f.url || "")}">${esc(f.path || "/")}</td><td class="nowrap">${esc(fmtTime(f.startedAt))}</td><td><button type="button" class="btn sm seq-pick-use" data-id="${f.id}">Use</button></td></tr>`).join("")}</tbody></table></div>`;
  el.querySelectorAll(".seq-pick-use").forEach((b) => b.addEventListener("click", () => seqUseCapturedFlow(Number(b.dataset.id))));
  const clr = $("#seq-pick-clear");
  if (clr) clr.addEventListener("click", () => { sq.pickFlowId = 0; renderSeqPickBody(); });
}

function seqUseCapturedFlow(id) {
  const sq = state.sequencer;
  const cap = sq.capture;
  const f = (sq.pickFlows || []).find((x) => x.id === id);
  if (!f || !cap) return;
  const scheme = f.scheme === "https" ? "https" : "http";
  const port = f.port || (scheme === "https" ? 443 : 80);
  const portSuffix = ((scheme === "http" && port === 80) || (scheme === "https" && port === 443)) ? "" : `:${port}`;
  cap.url = `${scheme}://${f.host || ""}${portSuffix}${f.path || "/"}`;
  cap.method = String(f.method || "GET").toUpperCase();
  const hs = (f.request && f.request.headers) || [];
  cap.headers = hs.map((h) => `${h.name}: ${h.value}`).join("\n");
  cap.body = (f.request && f.request.bodyText) || "";
  cap.status = ""; cap.error = "";
  sq.pickFlowId = f.id;
  renderSequencerView();
  toast(`Using captured flow #${f.id} as the live capture request`, "ok");
}

// R64 — Sequencer test keys (per-test toggles) + enabled list for AnalyzeSequencer.
const SEQ_TEST_KEYS = ["entropy", "transitions", "monobit", "poker", "runs", "long_run", "chi_square", "serial", "spectral", "compression"];
function seqEnabledTests() {
  const sq = state.sequencer;
  const dis = Array.isArray(sq.disabledTests) ? sq.disabledTests : [];
  const enabled = SEQ_TEST_KEYS.filter((k) => !dis.includes(k));
  return enabled.length === SEQ_TEST_KEYS.length ? null : enabled;
}
function renderSequencerView() {
  const view = $("#view");
  if (!view) return;
  const sq = state.sequencer;
  sq.sub = sq.sub || "live";
  if (!["live", "manual", "settings"].includes(sq.sub)) sq.sub = "live";
  const cap = sq.capture || (sq.capture = { url: "", method: "GET", regex: "", count: 40, delayMs: 0, headers: "", body: "", status: "", error: "" });
  const loc = cap.loc || "custom"; cap.loc = loc; cap.locName = cap.locName || "";
  const sub = sq.sub;
  const optRow = `<div class="seq-options">
      <label class="inline"><input type="checkbox" id="seq-b64" ${sq.decodeBase64 ? "checked" : ""}> Decode Base64 first</label>
      <label class="inline">Ignore tokens whose length deviates by ±<input type="number" id="seq-dev" min="0" max="100" value="${Number.isFinite(Number(sq.deviation)) ? sq.deviation : 5}" style="width:52px" title="Discard tokens whose length differs from the most common length by more than this many characters"> chars</label>
      <label class="inline"><input type="checkbox" id="seq-pad" ${sq.padShort ? "checked" : ""}> Pad short tokens to the longest</label>
      <label class="inline">with <input type="text" id="seq-padchar" value="${esc(sq.padChar || "0")}" maxlength="2" style="width:42px" title="Single character or 2-digit hex code (e.g. 30 for '0')"></label>
    </div>`;
  let pane = "";
  if (sub === "live") {
    pane = `<section class="seq-panel seq-live-panel" id="seq-live-panel">
        <div class="seq-panel-head"><h3>Live capture · collect from a repeated request</h3><span class="muted small">direct requests, not recorded in history</span></div>
        <p class="seq-note">Send the same request repeatedly and extract a token from each response body (capture group 1 if your regex has one, otherwise the whole match). Use a login or register endpoint that returns a fresh token each time. Collected tokens move to <b>Manual load</b> and are analysed automatically.</p>
        <details class="seq-pick" id="seq-pick" open><summary>Select live capture request <span class="muted small">— reuse a captured request as the template (optional)</span></summary><div class="seq-pick-body" id="seq-pick-body"><div class="hint">Loading captured flows…</div></div></details>
        <div class="seq-live-row"><label class="seq-field grow">URL <input type="text" id="seq-cap-url" value="${esc(cap.url || "")}" placeholder="https://target.example/login" spellcheck="false" autocomplete="off"></label><label class="seq-field">Method <select id="seq-cap-method">${["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"].map((m) => `<option ${String(cap.method || "GET").toUpperCase() === m ? "selected" : ""}>${m}</option>`).join("")}</select></label></div>
        <div class="seq-loc-row" id="seq-loc-row"><span class="seq-loc-label">Token location within response</span>
          <label class="inline"><input type="radio" name="seq-loc" id="seq-loc-cookie" value="cookie" ${loc === "cookie" ? "checked" : ""}> Cookie</label>
          <label class="inline"><input type="radio" name="seq-loc" id="seq-loc-form" value="form" ${loc === "form" ? "checked" : ""}> Form field</label>
          <label class="inline"><input type="radio" name="seq-loc" id="seq-loc-custom" value="custom" ${loc === "custom" ? "checked" : ""}> Custom regex</label>
          ${loc !== "custom" ? `<input type="text" id="seq-loc-name" class="seq-loc-name" placeholder="${loc === "cookie" ? "cookie name, e.g. sessionid" : "form field name, e.g. token"}" value="${esc(cap.locName || "")}" spellcheck="false" autocomplete="off">` : ""}
          <span class="muted small" id="seq-loc-hint">${loc === "custom" ? "Regex with a capture group; group 1 (or the whole match) is the token." : (cap.locName ? `Regex: <span class="mono">${esc(cap.regex)}</span>` : "Enter the name to build the extraction regex.")}</span>
        </div>
        <div class="seq-live-row"><label class="seq-field grow">Token regex <input type="text" id="seq-cap-regex" value="${esc(cap.regex || "")}" placeholder='token=([A-Za-z0-9_-]+)' spellcheck="false" autocomplete="off"></label><label class="seq-field">Requests <input type="number" id="seq-cap-count" min="1" max="200" value="${Number(cap.count) || 40}" style="width:64px"></label><label class="seq-field">Delay (ms) <input type="number" id="seq-cap-delay" min="0" max="5000" value="${Number(cap.delayMs) || 0}" style="width:68px"></label><label class="seq-field" title="Parallel capture workers (1–16); tokens stay in request order">Threads <input type="number" id="seq-cap-threads" min="1" max="16" value="${Number(cap.threads) || 1}" style="width:54px"></label><label class="seq-field" title="Extra pause before each request per worker (ms), added to Delay">Throttle (ms) <input type="number" id="seq-cap-throttle" min="0" max="10000" value="${Number(cap.throttleMs) || 0}" style="width:68px"></label></div>
        <details class="seq-more" ${cap.headers || cap.body ? "open" : ""}><summary>Headers and body (optional)</summary><label class="seq-field">Headers — one <span class="mono">Name: value</span> per line <textarea id="seq-cap-headers" class="seq-textarea-sm" spellcheck="false" placeholder="Content-Type: application/json&#10;Cookie: session=…">${esc(cap.headers || "")}</textarea></label><label class="seq-field">Body <textarea id="seq-cap-body" class="seq-textarea-sm" spellcheck="false" placeholder='{"username":"alice","password":"…"}'>${esc(cap.body || "")}</textarea></label></details>
        <div class="seq-actions"><button type="button" class="btn primary" id="seq-capture" ${sq.busy ? "disabled" : ""}>${sq.busy ? "Collecting tokens…" : "Collect tokens"}</button><button type="button" class="btn" id="seq-open-manual">Open Manual load →</button><span class="small ${cap.error ? "seq-err" : "muted"}" id="seq-cap-status">${esc(cap.error || cap.status || "")}</span></div>
      </section>`;
  } else if (sub === "manual") {
    pane = `<section class="seq-panel seq-manual-panel" id="seq-manual-panel">
        <div class="seq-panel-head"><h3>Manual load · token sample</h3><span class="muted small">one token per line</span><span class="spacer"></span><button type="button" class="btn sm" id="seq-demo" title="Fill 120 random Base64 tokens (auto-decodes Base64)">Random demo</button><button type="button" class="btn sm" id="seq-clear">Clear</button></div>
        ${cap.status || cap.error ? `<div class="callout ${cap.error ? "error" : ""}" style="margin:0 0 8px">${cap.error ? esc(cap.error) : `<span id="seq-cap-status">${esc(cap.status)}</span>`}</div>` : ""}
        <textarea id="seq-tokens" class="seq-textarea" spellcheck="false" placeholder="Paste tokens here — one per line&#10;e.g. eyJhbGciOi...&#10;or 9f2a1c...">${esc(sq.text || "")}</textarea>
        <div class="seq-count-row"><span id="seq-sample-count" class="muted small"></span><span class="spacer"></span><span class="muted small">Blank lines are ignored</span></div>
        ${optRow}
        <div class="seq-actions"><button type="button" class="btn" id="seq-open-settings">Sequencer settings</button><span class="spacer"></span><span class="small muted" id="seq-analyze-state"></span><button type="button" class="btn" id="seq-report-copy" ${sq.result && !sq.result.error ? "" : "disabled"}>Copy report</button><button type="button" class="btn primary" id="seq-analyze" ${sq.busy ? "disabled" : ""}>Analyze now</button></div>
      </section>`;
  } else {
    const tests = [["entropy", "Count (frequency)", "Character distribution, Shannon entropy and entropy per token."], ["transitions", "Transitions", "Bit transitions between consecutive bits."], ["monobit", "FIPS 140-2 monobit", "Ones vs zeroes, 20,000-bit sample, pass window 9,726–10,274."], ["poker", "FIPS 140-2 poker", "Chi-square on overlapping 4-bit nibbles."], ["runs", "FIPS 140-2 runs", "Runs of equal bits within 20,000 bits."], ["long_run", "FIPS 140-2 long run", "Longest run of identical bits."], ["chi_square", "Chi-square (bit uniformity)", "Chi-square goodness-of-fit for bit balance."], ["serial", "Serial correlation (lag-1)", "Correlation between each bit and the previous bit."], ["spectral", "Spectral test (FFT)", "FFT-based spectral randomness test."], ["compression", "Compression (gzip ratio)", "Tests whether the token bytes are compressible."]];
    pane = `<section class="seq-panel seq-settings-panel" id="seq-settings-panel">
        <div class="seq-panel-head"><h3>Sequencer settings</h3><span class="muted small">token handling + tests applied</span></div>
        <p class="seq-note">These options control how the token sample is prepared and which statistical tests run. Enable/disable individual tests below — the verdict counts only the enabled tests; <b>Redo analysis</b> on the results re-runs with the current selection.</p>
        ${optRow}
        <div class="seq-section-title" style="margin-top:10px">Tests applied <span class="muted small" id="seq-tests-enabled-count">${SEQ_TEST_KEYS.filter((k) => !(sq.disabledTests || []).includes(k)).length} of ${tests.length} enabled · offline only</span><span class="spacer"></span><button type="button" class="btn sm" id="seq-toggle-all-tests">${(sq.disabledTests || []).length ? "Enable all" : "Disable all"}</button></div>
        <div class="seq-settings-tests" id="seq-settings-tests">${tests.map(([key, name, desc], i) => `<div class="seq-setting-test ${(sq.disabledTests || []).includes(key) ? "disabled" : ""}" data-key="${esc(key)}"><label class="inline" title="Run this test"><input type="checkbox" class="seq-test-toggle" data-key="${esc(key)}" ${(sq.disabledTests || []).includes(key) ? "" : "checked"}></label><span class="seq-setting-n">${i + 1}</span><b>${esc(name)}</b><span class="muted small">${esc(desc)}</span></div>`).join("")}</div>
        <div class="seq-actions"><button type="button" class="btn" id="seq-open-manual-2">Open Manual load →</button><span class="spacer"></span><button type="button" class="btn" id="seq-open-app-settings">Open Settings →</button></div>
      </section>`;
  }
  view.innerHTML = `<div class="sequencer-wrap" id="sequencer-wrap">
    <div class="subbar seq-subbar" id="seq-subbar" role="tablist" aria-label="Sequencer views">
      <button type="button" class="subtab ${sub === "live" ? "active" : ""}" data-ssub="live" role="tab" aria-selected="${sub === "live"}">Live capture</button>
      <button type="button" class="subtab ${sub === "manual" ? "active" : ""}" data-ssub="manual" role="tab" aria-selected="${sub === "manual"}">Manual load</button>
      <button type="button" class="subtab ${sub === "settings" ? "active" : ""}" data-ssub="settings" role="tab" aria-selected="${sub === "settings"}">Sequencer settings</button>
    </div>
    <div class="seq-tab-body">${pane}</div>
    <section id="seq-results" class="seq-results"></section>
  </div>`;
  renderSequencerResults();
  renderSeqPickBody();
  if (sub === "live" && !sq.pickLoaded) loadSeqPickFlows(false);
  if (sub === "manual") seqUpdateCount();
  view.querySelectorAll("#seq-subbar .subtab").forEach((b) => b.addEventListener("click", () => { sq.sub = b.dataset.ssub; renderSequencerView(); }));

  // ---- tab-conditional bindings ----
  const on = (sel, ev, fn) => { const el = $(sel); if (el) el.addEventListener(ev, fn); };
  on("#seq-tokens", "input", (e) => { sq.text = e.target.value; seqUpdateCount(); });
  view.querySelectorAll(".seq-test-toggle").forEach((cb) => cb.addEventListener("change", () => {
    const key = cb.dataset.key;
    const dis = new Set(Array.isArray(sq.disabledTests) ? sq.disabledTests : []);
    if (cb.checked) dis.delete(key); else dis.add(key);
    sq.disabledTests = Array.from(dis);
    renderSequencerView();
  }));
  const seqToggleAll = $("#seq-toggle-all-tests");
  if (seqToggleAll) seqToggleAll.addEventListener("click", () => { sq.disabledTests = (sq.disabledTests || []).length ? [] : SEQ_TEST_KEYS.slice(); renderSequencerView(); });
  on("#seq-b64", "change", (e) => { sq.decodeBase64 = e.target.checked; });
  on("#seq-dev", "change", (e) => { sq.deviation = Number(e.target.value); });
  on("#seq-pad", "change", (e) => { sq.padShort = e.target.checked; });
  on("#seq-padchar", "input", (e) => { sq.padChar = e.target.value; });
  on("#seq-demo", "click", () => {
    // R79: a reproducible demo sample — fixed-seed xorshift32, so "Random demo" always yields the
    // same 120 Base64 tokens. crypto.getRandomValues made the randomness battery flaky: a genuinely
    // random 120-token sample is sometimes (correctly) flagged "Poor randomness", which broke
    // ui-desktop-sequencer-smoke intermittently (clone-r79c).
    let s = 0x1234567;
    const nextByte = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s & 0xff; };
    const parts = [];
    for (let i = 0; i < 120; i++) {
      let bin = ""; for (let b = 0; b < 16; b++) bin += String.fromCharCode(nextByte());
      parts.push(btoa(bin));
    }
    sq.text = parts.join("\n"); sq.decodeBase64 = true; sq.result = null;
    renderSequencerView();
    toast("Random demo sample ready (120 Base64 tokens) — click Analyze now", "ok");
  });
  on("#seq-clear", "click", () => { sq.text = ""; sq.result = null; cap.status = ""; cap.error = ""; renderSequencerView(); });
  on("#seq-analyze", "click", analyzeSequencerNow);
  on("#seq-capture", "click", captureSequencerNow);
  on("#seq-report-copy", "click", copySequencerReport);
  on("#seq-open-manual", "click", () => { sq.sub = "manual"; renderSequencerView(); });
  on("#seq-open-manual-2", "click", () => { sq.sub = "manual"; renderSequencerView(); });
  on("#seq-open-settings", "click", () => { sq.sub = "settings"; renderSequencerView(); });
  on("#seq-open-app-settings", "click", () => switchTab("settings"));
  const bindCap = (id, key, num) => { const el = $(id); if (el) el.addEventListener("input", () => { cap[key] = num ? Number(el.value) : el.value; }); };
  view.querySelectorAll('input[name="seq-loc"]').forEach((r) => r.addEventListener("change", () => { cap.loc = r.value; if (cap.loc !== "custom") seqApplyLocation(cap); renderSequencerView(); }));
  const locName = $("#seq-loc-name");
  if (locName) locName.addEventListener("input", () => { cap.locName = locName.value; seqApplyLocation(cap); const rx = $("#seq-cap-regex"); if (rx) rx.value = cap.regex; const h = $("#seq-loc-hint"); if (h) h.innerHTML = cap.locName ? `Regex: <span class="mono">${esc(cap.regex)}</span>` : "Enter the name to build the extraction regex."; });
  bindCap("#seq-cap-url", "url"); bindCap("#seq-cap-method", "method"); bindCap("#seq-cap-regex", "regex");
  bindCap("#seq-cap-count", "count", true); bindCap("#seq-cap-delay", "delayMs", true); bindCap("#seq-cap-headers", "headers"); bindCap("#seq-cap-body", "body");
bindCap("#seq-cap-threads", "threads", true); bindCap("#seq-cap-throttle", "throttleMs", true);
}

function seqStat(label, value, sub) {
  return `<div class="seq-stat"><div class="seq-stat-label">${esc(label)}</div><div class="seq-stat-value">${esc(value)}</div><div class="seq-stat-sub">${esc(sub || "")}</div></div>`;
}

function renderSequencerResults() {
  const root = $("#seq-results");
  if (!root) return;
  const sq = state.sequencer;
  const r = sq.result;
  if (!r) {
    if (state.sequencer.sub !== "manual") { root.innerHTML = ""; return; }
    root.innerHTML = `<div class="seq-panel seq-empty"><div class="seq-empty-mark">∿</div><h3>No analysis yet</h3><p>Paste a token sample above (or collect tokens from a request), then choose <b>Analyze now</b>. The report shows Shannon entropy, character frequencies, FIPS 140-2 tests, chi-square, serial correlation, spectral and compression checks.</p><div class="seq-empty-hint"><b>Quick start:</b> click <b>Random demo sample</b> → <b>Analyze now</b> to see a good sample, or try a poor one with a few lines of <span class="mono">aaaaaaaa</span>.</div></div>`;
    return;
  }
  if (r.error) {
    root.innerHTML = `<div class="seq-panel seq-empty seq-error"><div class="seq-empty-mark">!</div><h3>Could not analyse this sample</h3><p>${esc(r.error)}</p></div>`;
    return;
  }
  const tests = Array.isArray(r.tests) ? r.tests : [];
  const chars = Array.isArray(r.chars) ? r.chars : [];
  const warnings = Array.isArray(r.warnings) ? r.warnings : [];
  const level = r.verdictLevel || "good";
  const testsHtml = tests.map((t) => `<details class="seq-test st-${esc(t.status)}" data-test="${esc(t.key)}" data-status="${esc(t.status)}"><summary><span class="seq-pill ${esc(t.status)}">${seqStatusLabel(t.status)}</span><b>${esc(t.name)}</b><span class="seq-test-value">${esc(t.value || "")}</span></summary><p>${esc(t.summary || "")}</p><pre>${esc(t.detail || "")}</pre></details>`).join("");
  const charsHtml = chars.slice(0, 32).map((c) => `<div class="seq-char" title="byte ${Number(c.byte)}"><span class="seq-char-ch mono">${esc(c.display)}</span><span class="seq-char-bar"><i style="width:${Math.min(100, Number(c.percent) || 0).toFixed(1)}%"></i></span><span class="seq-char-num">${Number(c.count)} · ${Number(c.percent).toFixed(1)}%</span></div>`).join("");
  root.innerHTML = `<div class="seq-panel seq-report">
    <div class="seq-verdict ${esc(level)}">
      <div class="seq-verdict-main"><span class="seq-verdict-dot"></span><div><h2 id="seq-verdict">${esc(r.verdict || "")}</h2><p>${esc(r.verdictDetail || "")}</p></div></div>
      <div class="seq-counts"><span class="seq-count pass"><b>${Number(r.passed) || 0}</b> passed</span><span class="seq-count weak"><b>${Number(r.weak) || 0}</b> review</span><span class="seq-count fail"><b>${Number(r.failed) || 0}</b> failed</span><span class="seq-count info"><b>${Number(r.info) || 0}</b> info / n/a</span></div>
    </div>
    <div class="seq-stats">
      ${seqStat("Tokens analysed", String(Number(r.tokenCount) || 0), `of ${Number(r.inputCount) || 0} input${r.filteredCount ? ` · ${r.filteredCount} filtered` : ""}${r.paddedCount ? ` · ${r.paddedCount} padded` : ""}`)}
      ${seqStat("Token length", r.shortest === r.longest ? String(r.shortest) : `${r.shortest}–${r.longest}`, `most common ${r.commonLength} chars`)}
      ${seqStat("Usable bits", String(Number(r.bitCount) || 0), `${Number(r.totalBytes) || 0} bytes${Number(r.bitCount) === 20000 ? " · capped at 20,000" : ""}`)}
      ${seqStat("Shannon entropy", `${Number(r.entropy).toFixed(2)} bits/char`, `${(Number(r.entropyRatio) * 100).toFixed(1)}% of max ${Number(r.maxEntropy).toFixed(2)} · ${Number(r.uniqueChars) || 0} distinct bytes`)}
      ${seqStat("Entropy per token", `${Number(r.entropyPerToken).toFixed(1)} bits`, String(r.entropyGrade || ""))}
      ${seqStat("Sample reliability", String(r.reliability || ""), `${Number(r.tokenCount) || 0} tokens`)}
    </div>
    ${warnings.length ? `<div class="seq-warnings">${warnings.map((w) => `<div class="seq-warning">⚠ ${esc(w)}</div>`).join("")}</div>` : ""}
    <div class="seq-section-title">Tests <span class="muted small">click a test to see its calculation and interpretation${r.testsRun ? ` · ${r.testsRun} of ${r.testsTotal || r.testsRun} tests run` : ""}</span><span class="spacer"></span><button type="button" class="btn sm" id="seq-redo" title="Re-run the analysis with the current token-handling options and enabled tests">Redo analysis</button></div>
    <div class="seq-tests">${testsHtml}</div>
    <div class="seq-section-title">Character frequency <span class="muted small">byte distribution across all tokens${chars.length > 32 ? ` · top 32 of ${chars.length}` : ""}</span></div>
    <div class="seq-chars">${charsHtml || '<div class="muted small">No character data.</div>'}</div>
  </div>`;
  const seqRedo = $("#seq-redo");
  if (seqRedo) seqRedo.addEventListener("click", () => analyzeSequencerNow());
}

async function analyzeSequencerNow() {
  const sq = state.sequencer;
  if (sq.busy) return;
  const tokens = seqTokenLines();
  const opt = seqReadOptions();
  if (Array.isArray(opt.enabledTests) && opt.enabledTests.length === 0) { toast("Enable at least one test in Sequencer settings", "error"); return; }
  sq.busy = true;
  const b = $("#seq-analyze"); if (b) b.disabled = true;
  const c = $("#seq-capture"); if (c) c.disabled = true;
  const st = $("#seq-analyze-state"); if (st) st.textContent = "Analysing…";
  try {
    const res = await App.AnalyzeSequencer({ tokens, options: { decodeBase64: opt.decodeBase64, ignoreLengthDeviation: opt.ignoreLengthDeviation, padShort: opt.padShort, padChar: opt.padChar, enabledTests: opt.enabledTests || [] } });
    sq.result = res;
    sq.busy = false;
    const b2 = $("#seq-analyze"); if (b2) b2.disabled = false;
    const c2 = $("#seq-capture"); if (c2) c2.disabled = false;
    const st2 = $("#seq-analyze-state"); if (st2) st2.textContent = "";
    const cp = $("#seq-report-copy"); if (cp) cp.disabled = !!res.error;
    renderSequencerResults();
    if (res.error) toast(res.error, "error");
  } catch (e) {
    sq.busy = false;
    const b2 = $("#seq-analyze"); if (b2) b2.disabled = false;
    const c2 = $("#seq-capture"); if (c2) c2.disabled = false;
    const st2 = $("#seq-analyze-state"); if (st2) st2.textContent = "";
    toast(errorMsg(e), "error");
  }
}

async function captureSequencerNow() {
  const sq = state.sequencer;
  const cap = sq.capture;
  if (sq.busy) return;
  const headers = String(cap.headers || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => {
    const i = l.indexOf(":");
    if (i < 0) return { name: l, value: "" };
    return { name: l.slice(0, i).trim(), value: l.slice(i + 1).trim() };
  });
  sq.busy = true; cap.status = "Collecting…"; cap.error = "";
  renderSequencerView();
  try {
    const res = await App.CaptureSequencerTokens({ url: cap.url || "", method: cap.method || "GET", headers, body: cap.body || "", tokenRegex: cap.regex || "", count: Number(cap.count) || 40, delayMs: Number(cap.delayMs) || 0, threads: Number(cap.threads) || 1, throttleMs: Number(cap.throttleMs) || 0 });
    sq.busy = false;
    if (res.error) {
      cap.error = res.error; cap.status = "";
      renderSequencerView();
      toast(res.error, "error");
      return;
    }
    sq.text = (res.tokens || []).join("\n");
    cap.status = `Collected ${res.tokens.length} token${res.tokens.length === 1 ? "" : "s"} (${res.requests} request${res.requests === 1 ? "" : "s"}${res.failures ? `, ${res.failures} failed` : ""})${res.detail ? " — " + res.detail : ""}`;
    cap.error = "";
    sq.sub = "manual";
    renderSequencerView();
    await analyzeSequencerNow();
  } catch (e) {
    sq.busy = false; cap.error = errorMsg(e); cap.status = "";
    renderSequencerView();
    toast(errorMsg(e), "error");
  }
}

function sequencerReportText(r) {
  const lines = [];
  lines.push("dkproxy Sequencer report");
  lines.push("=========================");
  lines.push(`Verdict: ${r.verdict} (${r.verdictDetail})`);
  lines.push(`Tokens: ${r.tokenCount} analysed of ${r.inputCount} input; lengths ${r.shortest}..${r.longest} (most common ${r.commonLength})`);
  lines.push(`Usable bits: ${r.bitCount}; bytes: ${r.totalBytes}; distinct bytes: ${r.uniqueChars}`);
  lines.push(`Shannon entropy: ${Number(r.entropy).toFixed(4)} bits/char (${(Number(r.entropyRatio) * 100).toFixed(1)}% of max ${Number(r.maxEntropy).toFixed(4)}); per token ${Number(r.entropyPerToken).toFixed(2)} bits (${r.entropyGrade})`);
  lines.push(`Sample reliability: ${r.reliability}; passed ${r.passed}, review ${r.weak}, failed ${r.failed}, info ${r.info}`);
  if (Array.isArray(r.warnings) && r.warnings.length) { lines.push(""); lines.push("Warnings:"); r.warnings.forEach((w) => lines.push("  - " + w)); }
  lines.push(""); lines.push("Tests:");
  (r.tests || []).forEach((t) => { lines.push(`  [${seqStatusLabel(t.status)}] ${t.name}: ${t.value}`); if (t.summary) lines.push(`      ${t.summary}`); });
  lines.push(""); lines.push("Character frequencies:");
  (r.chars || []).forEach((c) => lines.push(`  ${c.display === " " ? "(space)" : c.display}\t${c.count}\t${Number(c.percent).toFixed(2)}%`));
  return lines.join("\n");
}

async function copySequencerReport() {
  const r = state.sequencer.result;
  if (!r || r.error) return;
  try {
    await navigator.clipboard.writeText(sequencerReportText(r));
    toast("Sequencer report copied to clipboard", "ok");
  } catch (e) { toast("Clipboard unavailable: " + errorMsg(e), "error"); }
}

// ===========================================================================
// DISCOVER — getting started guide, feature tour, roadmap (own copy/design)
// ===========================================================================
function renderDiscoverView() {
  const view = $("#view");
  if (!view) return;
  const proxyAddr = state.health && state.health.proxyAddr ? state.health.proxyAddr : "127.0.0.1:8080";
  const cards = [
    ["proxy", "Proxy", "Intercept requests and responses, browse HTTP and WebSocket history, and reshape traffic with Match & Replace.", "Intercept · history · M&R"],
    ["repeater", "Repeater", "Edit and resend requests in tabs and groups — sequence, parallel or a single reused connection — with session history and notes.", "Tabs · groups · history"],
    ["intruder", "Intruder", "Automate payload attacks with four attack types, generators, processing rules, resource pools, pause/resume, a Request | Response result viewer and saved attacks.", "Payloads · pools · results"],
    ["target", "Target & Scope", "See the site as a host → folder → path tree, spot issue badges, crawl discovered paths and decide what is in scope.", "Site map · scope · crawl"],
    ["logger", "Logger", "Review every tool's traffic in one table: HTTP flows or WebSocket messages, columns, saved filters and CSV/JSON export.", "Columns · filters · export"],
    ["organizer", "Organizer", "Keep interesting requests in collections with statuses, notes and highlights so findings do not get lost.", "Inbox · collections · notes"],
    ["collaborator", "Collaborator", "Catch out-of-band HTTP callbacks for blind testing: a local listener, unique payload URLs and an auto-polled interactions log.", "Listener · payloads · callbacks"],
    ["sequencer", "Sequencer", "Test session-token randomness with ten statistical tests, manual samples and live capture from a repeated request.", "Entropy · FIPS · live capture"],
    ["locator", "Locator", "Search traffic for text or extract comments, scripts, references and parameters; jump from a hit to the flow.", "Text · scripts · params"],
    ["decoder", "Decoder", "Chain encode, decode and hash transforms: Base64, URL, HTML, hex, gzip, JWT, JSON pretty-print, SHA-256/512.", "21 operations"],
    ["comparer", "Comparer", "Diff lines, words, JSON semantics or hex bytes between requests, responses or arbitrary items.", "Lines · words · JSON · hex"],
    ["agents", "Agents", "Connect local AI tools such as Claude Code or Codex through the built-in MCP server: per-agent tokens, pause switch and call record.", "MCP · tokens · calls"],
    ["extensions", "Extensions", "Keep scripts, custom-check definitions and templates in a project library, with the extension points they will hook into.", "Library · checks · hooks"],
  ];
  const cardHtml = cards.map(([tab, title, desc, meta]) => `<article class="os-card"><div class="os-card-top"><h3>${esc(title)}</h3><span class="os-card-meta">${esc(meta)}</span></div><p>${esc(desc)}</p><button type="button" class="btn sm" data-goto="${tab}">Open ${esc(title.split(" ")[0])} →</button></article>`).join("");
  view.innerHTML = `<div class="discover-scroll" id="discover-scroll">
    <section class="os-hero">
      <div class="os-hero-copy">
        <div class="os-eyebrow">DKPROXY · DESKTOP WORKBENCH</div>
        <h1>Every request, <span class="os-accent">in plain sight.</span></h1>
        <p class="os-lead">dkproxy sits between your browser and the web: capture HTTP, HTTPS and WebSocket traffic, pause and edit it, replay it, fuzz it, and keep the useful parts in a project that reopens where you left off.</p>
        <div class="os-hero-actions">
          <button type="button" class="btn primary" id="ds-start">Get started</button>
          <button type="button" class="btn" data-goto="proxy">Open Proxy</button>
          <button type="button" class="btn" data-goto="dashboard">Dashboard</button>
        </div>
        <div class="os-hero-note">Desktop only · Wails v3 + Go · your own external browser uses the proxy at <span class="mono">${esc(proxyAddr)}</span></div>
      </div>
      <div class="os-hero-art" aria-hidden="true">
        <div class="os-art-card">
          <div class="os-art-bar"><span class="os-art-dot"></span><span class="os-art-dot"></span><span class="os-art-dot"></span><span class="os-art-title">HTTP history</span><span class="os-art-pill">Live</span></div>
          <div class="os-art-row"><span class="os-art-m get">GET</span><span class="os-art-path">/account/settings</span><span class="os-art-code ok">200</span></div>
          <div class="os-art-row"><span class="os-art-m post">POST</span><span class="os-art-path">/api/profile</span><span class="os-art-code ok">200</span></div>
          <div class="os-art-row selected"><span class="os-art-m get">GET</span><span class="os-art-path">/api/orders?page=2</span><span class="os-art-code ok">200</span></div>
          <div class="os-art-row"><span class="os-art-m del">DELETE</span><span class="os-art-path">/api/cart/42</span><span class="os-art-code warn">403</span></div>
          <div class="os-art-split"><span class="os-art-line w70"></span><span class="os-art-line w45"></span><span class="os-art-line w85"></span><span class="os-art-line w60"></span><span class="os-art-line w70"></span></div>
        </div>
      </div>
    </section>

    <section class="os-section os-explore">
      <div class="os-section-head"><h2>Explore</h2><span class="muted small">Guides, roadmap and where to go next</span></div>
      <div class="os-tiles">
        <button type="button" class="os-tile" data-res="docs"><span class="os-tile-ico"><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M5 4.5h9a3 3 0 0 1 3 3V20H8a3 3 0 0 1-3-3z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M8 8h6M8 11.5h6M8 15h4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><path d="M17 8.5h2v11.5l-2-1.3-2 1.3V8.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg></span><span class="os-tile-text"><b>Documentation</b><span>Getting started guide</span></span></button>
        <button type="button" class="os-tile" data-res="roadmap"><span class="os-tile-ico"><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M4 18l5-6 4 3 6-8" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/><circle cx="4" cy="18" r="1.6" fill="currentColor"/><circle cx="9" cy="12" r="1.6" fill="currentColor"/><circle cx="13" cy="15" r="1.6" fill="currentColor"/><circle cx="19" cy="7" r="1.6" fill="currentColor"/></svg></span><span class="os-tile-text"><b>Roadmap</b><span>What is in this build and what is next</span></span></button>
        <button type="button" class="os-tile" data-res="issues"><span class="os-tile-ico"><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M12 3.5l9 15.5H3z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M12 9.5v4.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><circle cx="12" cy="16.6" r="1" fill="currentColor"/></svg></span><span class="os-tile-text"><b>Issues</b><span>Triage findings in Scanner → Issues</span></span></button>
        <button type="button" class="os-tile" data-res="releases"><span class="os-tile-ico"><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M4 7.5l8 4.5 8-4.5M12 12v9" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg></span><span class="os-tile-text"><b>Releases</b><span>Shipped highlights in this build</span></span></button>
        <button type="button" class="os-tile" data-res="contributing"><span class="os-tile-ico"><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><circle cx="9" cy="8" r="3" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M3.5 19c.6-3.2 2.8-5 5.5-5s4.9 1.8 5.5 5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><circle cx="17" cy="9.5" r="2.2" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M16.2 14.6c2.2.3 3.8 1.7 4.3 4.4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg></span><span class="os-tile-text"><b>Contributing</b><span>Project notes, credits and licence</span></span></button>
      </div>
    </section>

    <section class="os-section os-feature-sec">
      <div class="os-section-head"><h2>Discover more</h2><span class="muted small">Features worth knowing about</span></div>
      <div class="os-features">
        <article class="os-feature">
          <div class="os-feature-visual os-fv-palette"><kbd>Ctrl</kbd><kbd>K</kbd><span class="os-fv-input">Jump to tool, flow or action…</span></div>
          <h3>Command palette</h3><p>Jump to any tool, search flows and run actions from one box — press Ctrl+K anywhere.</p>
          <button type="button" class="btn sm" data-qs="1">Open palette</button>
        </article>
        <article class="os-feature">
          <div class="os-feature-visual os-fv-code"><pre>report("Missing nosniff", "low");</pre></div>
          <h3>Scripts &amp; custom checks</h3><p>Add your own passive checks as JSON rules or scripts from the Extensions library.</p>
          <button type="button" class="btn sm" data-goto="extensions">Open Extensions</button>
        </article>
        <article class="os-feature">
          <div class="os-feature-visual os-fv-mcp"><pre>dkproxy_search_flows({"query":"token"})</pre></div>
          <h3>MCP agents</h3><p>Let Claude Code or Codex call dkproxy tools over the built-in MCP server — localhost only or exposed to your whole network (0.0.0.0) — with one token per agent.</p>
          <button type="button" class="btn sm" data-goto="agents">Open Agents</button>
        </article>
        <article class="os-feature">
          <div class="os-feature-visual os-fv-insp"><span><i>Method</i><b>GET</b></span><span><i>Path</i><b>/api/orders</b></span><span><i>Status</i><b>200</b></span></div>
          <h3>Inspector</h3><p>Break requests and responses into attributes, parameters, cookies and headers without reading the raw text.</p>
          <button type="button" class="btn sm" data-goto="target">Open Target</button>
        </article>
      </div>
    </section>

    <section class="os-section" id="ds-steps">
      <div class="os-section-head"><h2>Getting started</h2><span class="muted small">From a fresh install to your first finding in four steps.</span></div>
      <div class="os-steps">
        <div class="os-step"><div class="os-step-num">1</div><h3>Point your browser at dkproxy</h3><p>Configure your normal browser (or a separate profile) to use HTTP and HTTPS proxy <span class="mono">${esc(proxyAddr)}</span>. For HTTPS sites, export and trust the dkproxy CA certificate from <button type="button" class="btn link" data-goto="settings">Settings</button> — or turn on Verify upstream if you only want to observe plain HTTP.</p></div>
        <div class="os-step"><div class="os-step-num">2</div><h3>Capture and pause</h3><p>Open <button type="button" class="btn link" data-goto="proxy">Proxy</button>. Browse in the external browser: flows land in HTTP history, WebSockets in their own history. Switch on Intercept to hold requests or responses, edit them in Pretty/Raw/Hex and forward or drop.</p></div>
        <div class="os-step"><div class="os-step-num">3</div><h3>Replay, fuzz and reshape</h3><p>Right-click a flow to <b>Send to Repeater</b> or <b>Send to Intruder</b>, or use <b>Match &amp; Replace</b> to rewrite headers, parameters, cookies, JSON and WebSocket text on the fly. Repeater groups can send sequentially, in parallel or over one reused connection.</p></div>
        <div class="os-step"><div class="os-step-num">4</div><h3>Scan, triage and keep evidence</h3><p>Open <button type="button" class="btn link" data-goto="target">Target</button>: the scan engine parses every captured flow and its findings are listed under <b>Target → Issues</b>, where you can triage them and export a filtered report. Use <button type="button" class="btn link" data-goto="organizer">Organizer</button> to keep the evidence.</p></div>
      </div>
    </section>

    <section class="os-section">
      <div class="os-section-head"><h2>All tools</h2><span class="muted small">Every tool shares the same project, traffic log and scope.</span></div>
      <div class="os-cards">${cardHtml}</div>
    </section>

    <section class="os-section">
      <div class="os-section-head"><h2>Roadmap</h2><span class="muted small">The full Open Suite toolset, rebuilt in Go + Wails as dkproxy.</span></div>
      <div class="os-two-col">
        <div class="os-panel">
          <h3>In this build</h3>
          <ul class="os-list">
            <li><b>Full tool set</b> — Dashboard, Target, Proxy, Repeater, Intruder, Collaborator, Sequencer, Decoder, Comparer, Logger, Organizer, Agents, Locator, Extensions, Discover. <span class="os-tag done">Delivered</span></li>
            <li><b>Orange &amp; white Open Suite layout</b> — title/menu row, white wrapping tab strip, status bar with memory meter, wrapped tabs at small widths. <span class="os-tag done">Delivered</span></li>
            <li><b>Agents (MCP)</b> — pure Go JSON-RPC MCP server on loopback or 0.0.0.0 (whole network option): per-agent tokens, pause switches, ten dkproxy_* tools (status, flows, search, issue, policy, decode, passive scan, Repeater send), call record. <span class="os-tag done">Delivered</span></li>
            <li><b>Extensions library</b> — scripts, custom-check definitions and templates per project, plus the extension points they will use. <span class="os-tag done">Delivered</span></li>
            <li><b>Dashboard, Target, Sequencer, Logger</b> — task cards + Summary/Issues/Event log tabs, Site map/Scope/Issues/Crawl paths, Live capture/Manual load/Settings tabs, capture/view info strip. <span class="os-tag done">Delivered</span></li>
            <li><b>Scanner rule policy</b> — the active scan policy (enabled, threshold, strength) is stored per project and enforced by the Go scan engine; the Scanner tab is gone, its findings live under Target → Issues. <span class="os-tag done">Delivered</span></li>
          </ul>
        </div>
        <div class="os-panel">
          <h3>Next / not yet cloned</h3>
          <ul class="os-list">
            <li>ZAP-equivalent crawl/audit depth: JS-rendered crawler, active-policy tuning, login-aware scan macros and DOM XSS tracing.</li>
            <li>Java jar extension loading and the full MCP agent feature set (tool permissions per agent, approval prompts, SSE transport).</li>
            <li>Public Interactsh servers with DNS/SMTP callbacks — Collaborator here is a local HTTP listener.</li>
            <li>HTTP/2 proxying, bundled Chromium and a Java runtime; macOS/Linux GUI validation and packaging.</li>
          </ul>
          <p class="muted small" style="margin:8px 0 0">Already shipped beyond the core phases: Match &amp; Replace (parameters, JSON, cookies, WebSocket text), WebSocket interception and one-shot replay, 28-check Scanner, crawl paths, Logger columns/presets/exports, message editor highlighting and Hex, CSRF and clickjacking PoCs, scan wizard profiles.</p>
        </div>
      </div>
    </section>

    <div class="os-foot">Feature and UX study reference: <span class="mono">open-web-security/open-suite</span> (AGPL-3.0). dkproxy is an independent Wails v3 + Go implementation with its own code, wording and assets; no Open Suite source code, icons or screenshots are included. <button type="button" class="btn link" id="ds-proxy-settings">Proxy settings</button></div>
  </div>`;
  view.querySelectorAll("[data-goto]").forEach((b) => b.addEventListener("click", () => switchTab(b.dataset.goto)));
  view.querySelectorAll("[data-res]").forEach((b) => b.addEventListener("click", () => {
    const k = b.dataset.res;
    if (k === "docs") { const el = $("#ds-steps"); if (el) el.scrollIntoView({ behavior: "smooth", block: "start" }); }
    else if (k === "roadmap") { const rb = document.querySelector('#discover-tabs .subtab[data-dstab="roadmap"]'); if (rb) rb.click(); }
    else if (k === "releases") { const rb = document.querySelector('#discover-tabs .subtab[data-dstab="roadmap"]'); if (rb) rb.click(); const el = $("#ds-roadmap"); if (el) el.scrollIntoView({ block: "start" }); }
    else if (k === "issues") { state.scanner.sub = "issues"; switchTab("scanner"); }
    else if (k === "contributing") { const el = document.querySelector(".os-foot"); if (el) el.scrollIntoView({ behavior: "smooth", block: "center" }); }
  }));
  view.querySelectorAll("[data-qs]").forEach((b) => b.addEventListener("click", () => qsOpen("all")));
  $("#ds-start").onclick = () => { const el = $("#ds-steps"); if (el) el.scrollIntoView({ behavior: "smooth", block: "start" }); };
  // Clone R3: Open Suite Discover has two sub-tabs — Getting started · Roadmap.
  const dsScroll = $("#discover-scroll");
  if (dsScroll) {
    const sections = Array.from(dsScroll.querySelectorAll(":scope > section"));
    const roadmapSec = sections.find((sec) => (sec.querySelector("h2")?.textContent || "").trim() === "Roadmap");
    const startedPane = document.createElement("div"); startedPane.className = "ds-pane"; startedPane.id = "ds-started";
    const roadmapPane = document.createElement("div"); roadmapPane.className = "ds-pane"; roadmapPane.id = "ds-roadmap";
    const foot = dsScroll.querySelector(":scope > .os-foot");
    for (const sec of sections) (sec === roadmapSec ? roadmapPane : startedPane).appendChild(sec);
    dsScroll.insertBefore(startedPane, foot || null);
    if (roadmapSec) dsScroll.insertBefore(roadmapPane, foot || null);
    const dsBar = document.createElement("div"); dsBar.className = "subbar ds-subbar"; dsBar.id = "discover-tabs";
    dsBar.innerHTML = '<button type="button" class="subtab" data-dstab="started">Getting started</button><button type="button" class="subtab" data-dstab="roadmap">Roadmap</button>';
    const viewEl2 = $("#view"); viewEl2.insertBefore(dsBar, dsScroll);
    const setDsTab = (t) => {
      state.discoverTab = t === "roadmap" ? "roadmap" : "started";
      dsBar.querySelectorAll(".subtab").forEach((b) => b.classList.toggle("active", b.dataset.dstab === state.discoverTab));
      startedPane.style.display = state.discoverTab === "started" ? "" : "none";
      roadmapPane.style.display = state.discoverTab === "roadmap" ? "" : "none";
      dsScroll.scrollTop = 0;
    };
    dsBar.querySelectorAll(".subtab").forEach((b) => b.addEventListener("click", () => setDsTab(b.dataset.dstab)));
    setDsTab(state.discoverTab || "started");
  }
  const dsStartBtn = $("#ds-start");
  if (dsStartBtn) dsStartBtn.onclick = () => {
    const bar = $("#discover-tabs"); const rb = bar && bar.querySelector('.subtab[data-dstab="started"]');
    if (rb && !rb.classList.contains("active")) rb.click();
    const el = $("#ds-steps"); if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  $("#ds-proxy-settings").onclick = () => { state.tab = "proxy"; state.proxySub = "settings"; renderTopbar(); renderView(); };
}

// ===========================================================================
// INIT
// ===========================================================================
// ===========================================================================
// R79 P1 — startup project chooser and .dk project files
// ===========================================================================
// The Burp-style "New project" screen shown when dkproxy opens (the desktop shell loads the UI
// with ?startup=1): Temporary project in memory · New project on disk (Location) · Open existing
// project (recent projects, a project folder or a .dk file). A .dk bundle is one file holding a
// snapshot of the project database, its CA and a manifest; double-clicking one (or
// `dkproxy <file.dk>` / `dkproxy --open <file.dk>`) opens it directly, skipping this screen.

function startupRequested() {
  try { return new URLSearchParams(location.search).get("startup") === "1"; } catch (_) { return false; }
}

function startupState() {
  if (!state.startup) {
    state.startup = {
      open: false, loaded: false, busy: false, error: "", kind: "temp",
      location: "", selectedPath: "", pickedPath: "", bundlePath: "",
      trust: false, pause: false, projects: [], projectsRoot: "", currentPath: "",
    };
  }
  return state.startup;
}

async function openStartupDialog() {
  const st = startupState();
  st.open = true; st.loaded = false; st.busy = false; st.error = "";
  st.kind = "temp"; st.location = ""; st.bundlePath = ""; st.pickedPath = "";
  st.trust = false; st.pause = false; st.projects = []; st.selectedPath = "";
  renderStartupDialog();
  try { st.projects = (await App.GetProjects()) || []; } catch (_) { st.projects = []; }
  try {
    const info = await App.GetStartupState();
    st.projectsRoot = (info && info.projectsRoot) || "";
    st.currentPath = (info && info.current && info.current.path) || "";
  } catch (_) {}
  st.selectedPath = st.projects.length ? (st.projects[0].path || "") : "";
  st.loaded = true;
  renderStartupDialog();
}

function startupSelectedLabel(st) {
  if (st.bundlePath) return "Project file: " + st.bundlePath;
  if (st.pickedPath) return "Project folder: " + st.pickedPath;
  if (st.selectedPath) return "Project folder: " + st.selectedPath;
  return "";
}

function startupActivePath(st) { return st.bundlePath || st.pickedPath || st.selectedPath || ""; }

function renderStartupDialog() {
  const root = $("#startup-root");
  if (!root) return;
  const st = startupState();
  if (!st.open) { root.innerHTML = ""; return; }
  const baseName = (p) => String(p || "").split(/[\\/]/).filter(Boolean).pop() || String(p || "");
  const picked = st.pickedPath && !st.projects.some((p) => p.path === st.pickedPath)
    ? `<tr data-path="${esc(st.pickedPath)}" class="${st.pickedPath === startupActivePath(st) ? "selected" : ""}"><td>${esc(baseName(st.pickedPath))}</td><td class="mono">${esc(st.pickedPath)}</td><td>picked</td></tr>`
    : "";
  const rows = st.projects.map((p) => `<tr data-path="${esc(p.path)}" class="${p.path === startupActivePath(st) ? "selected" : ""}"><td>${esc(p.name)}${p.current ? " · current" : ""}</td><td class="mono">${esc(p.path)}</td><td>${p.updatedAt ? esc(fmtTime(p.updatedAt)) : ""}</td></tr>`).join("") + picked;
  const sel = startupSelectedLabel(st);
  root.innerHTML = `<div class="startup-overlay" id="startup-overlay">
    <div class="startup-modal" role="dialog" aria-modal="true" aria-labelledby="startup-title">
      <div class="startup-head"><h2 id="startup-title">New project</h2><span class="muted small">dkproxy ${esc((state.health && state.health.version) || "")}</span></div>
      <div class="startup-body">
        <div class="startup-opt" data-kind="temp">
          <label class="startup-radio"><input type="radio" name="startup-kind" value="temp" id="startup-kind-temp" ${st.kind === "temp" ? "checked" : ""}> <b>Temporary project in memory</b></label>
          <div class="startup-hint">A scratch project in a temporary folder — it is deleted when dkproxy closes and is not added to your recent projects.</div>
        </div>
        <div class="startup-opt" data-kind="disk">
          <label class="startup-radio"><input type="radio" name="startup-kind" value="disk" id="startup-kind-disk" ${st.kind === "disk" ? "checked" : ""}> <b>New project on disk</b></label>
          <div class="startup-row"><label class="startup-loc-label" for="startup-location">Location</label>
            <input type="text" id="startup-location" class="wide mono" placeholder="${esc(st.projectsRoot || "folder for the new project")}" value="${esc(st.location)}" spellcheck="false" autocomplete="off">
            <button type="button" class="btn sm" id="startup-browse" title="Choose the folder for the new project">Browse…</button></div>
          <div class="startup-hint">The project is created in that folder (<span class="mono">dkproxy.db</span> + <span class="mono">ca/</span>). An existing project there is never overwritten.</div>
        </div>
        <div class="startup-opt" data-kind="existing">
          <label class="startup-radio"><input type="radio" name="startup-kind" value="existing" id="startup-kind-existing" ${st.kind === "existing" ? "checked" : ""}> <b>Open existing project</b></label>
          <div class="startup-table-wrap">
            <table class="data-table startup-table" id="startup-recent"><thead><tr><th>Name</th><th>Location</th><th>Last opened</th></tr></thead>
            <tbody>${rows || `<tr class="empty-row"><td colspan="3">No recent projects — open a .dk project file or a project folder below.</td></tr>`}</tbody></table>
          </div>
          <div class="startup-row">
            <button type="button" class="btn sm" id="startup-open-bundle">Open project file (.dk)…</button>
            <button type="button" class="btn sm" id="startup-open-folder">Open project folder…</button>
            <span class="muted small mono" id="startup-selected" title="${esc(sel)}">${esc(sel)}</span>
          </div>
          <div class="startup-hint">A <span class="mono">.dk</span> file is a single-file project bundle (database + CA). Trust it only if it came from someone you trust — an untrusted file has its extensions disabled.</div>
        </div>
        ${st.error ? `<div class="startup-error" id="startup-error" role="alert">${esc(st.error)}</div>` : ""}
      </div>
      <div class="startup-foot">
        <label class="startup-check" title="When unchecked, extensions saved inside the project are disabled so their JavaScript does not run"><input type="checkbox" id="startup-trust" ${st.trust ? "checked" : ""}> Trust this project file</label>
        <label class="startup-check" title="When checked, automatic backups stay off until you resume automated tasks"><input type="checkbox" id="startup-pause" ${st.pause ? "checked" : ""}> Pause automated tasks</label>
        <span class="spacer"></span>
        <button type="button" class="btn" id="startup-cancel">Cancel</button>
        <button type="button" class="btn primary" id="startup-next" ${st.busy ? "disabled" : ""}>${st.busy ? "Opening…" : "Next"}</button>
      </div>
    </div>
  </div>`;
  syncStartupDialog();
  bindStartupDialog();
}

function syncStartupDialog() {
  const root = $("#startup-root");
  const st = startupState();
  if (!root || !st.open) return;
  root.querySelectorAll('input[name="startup-kind"]').forEach((r) => { r.checked = r.value === st.kind; });
  root.querySelectorAll(".startup-opt").forEach((el) => el.classList.toggle("active", el.dataset.kind === st.kind));
  const loc = $("#startup-location"); if (loc) loc.disabled = st.kind !== "disk";
  const browse = $("#startup-browse"); if (browse) browse.disabled = st.kind !== "disk";
  const trust = $("#startup-trust"); if (trust) trust.checked = !!st.trust;
  const pause = $("#startup-pause"); if (pause) pause.checked = !!st.pause;
  const sel = $("#startup-selected"); if (sel) { const label = startupSelectedLabel(st); sel.textContent = label; sel.title = label; }
  root.querySelectorAll("#startup-recent tbody tr[data-path]").forEach((tr) => tr.classList.toggle("selected", tr.dataset.path === startupActivePath(st)));
}

function bindStartupDialog() {
  const root = $("#startup-root");
  if (!root) return;
  const st = startupState();
  root.querySelectorAll('input[name="startup-kind"]').forEach((r) => r.addEventListener("change", () => {
    st.kind = r.value; st.error = "";
    if (st.kind === "existing" && !startupActivePath(st) && st.projects.length) st.selectedPath = st.projects[0].path || "";
    renderStartupDialog();
  }));
  const loc = $("#startup-location");
  if (loc) {
    loc.addEventListener("input", () => { st.location = loc.value; });
    loc.addEventListener("focus", () => { if (st.kind !== "disk") { st.kind = "disk"; syncStartupDialog(); } });
    loc.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); startupNext(); } });
  }
  const browse = $("#startup-browse");
  if (browse) browse.addEventListener("click", async () => {
    try {
      const p = await App.PickProjectLocation();
      if (p) { st.location = p; st.kind = "disk"; st.error = ""; renderStartupDialog(); }
    } catch (e) { st.error = errorMsg(e); renderStartupDialog(); }
  });
  root.querySelectorAll("#startup-recent tbody tr[data-path]").forEach((tr) => tr.addEventListener("click", () => {
    st.kind = "existing"; st.bundlePath = ""; st.pickedPath = ""; st.selectedPath = tr.dataset.path; st.error = "";
    renderStartupDialog();
  }));
  const openBundle = $("#startup-open-bundle");
  if (openBundle) openBundle.addEventListener("click", async () => {
    try {
      const p = await App.PickProjectBundle();
      if (p) { st.kind = "existing"; st.bundlePath = p; st.pickedPath = ""; st.selectedPath = ""; st.error = ""; renderStartupDialog(); }
    } catch (e) { st.error = errorMsg(e); renderStartupDialog(); }
  });
  const openFolder = $("#startup-open-folder");
  if (openFolder) openFolder.addEventListener("click", async () => {
    try {
      const p = await App.PickProjectLocation();
      if (p) { st.kind = "existing"; st.bundlePath = ""; st.pickedPath = p; st.selectedPath = ""; st.error = ""; renderStartupDialog(); }
    } catch (e) { st.error = errorMsg(e); renderStartupDialog(); }
  });
  const trust = $("#startup-trust"); if (trust) trust.addEventListener("change", () => { st.trust = trust.checked; });
  const pause = $("#startup-pause"); if (pause) pause.addEventListener("change", () => { st.pause = pause.checked; });
  const next = $("#startup-next"); if (next) next.addEventListener("click", () => startupNext());
  const cancel = $("#startup-cancel"); if (cancel) cancel.addEventListener("click", () => { st.open = false; st.error = ""; renderStartupDialog(); toast("Kept the current project", "ok"); });
}

async function startupNext() {
  const st = startupState();
  if (st.busy) return;
  let open = null;
  if (st.kind === "temp") {
    open = () => App.NewTemporaryProject();
  } else if (st.kind === "disk") {
    if (!String(st.location || "").trim()) { st.error = "Enter or browse to a folder for the new project"; renderStartupDialog(); return; }
    open = () => App.NewProjectAt(String(st.location).trim());
  } else if (st.bundlePath) {
    open = () => App.OpenProjectBundle(st.bundlePath, !!st.trust);
  } else if (st.pickedPath || st.selectedPath) {
    const p = st.pickedPath || st.selectedPath;
    open = () => App.OpenProjectWithTrust(p, !!st.trust);
  } else {
    st.error = "Choose a recent project, a project folder or a .dk file"; renderStartupDialog(); return;
  }
  st.busy = true; st.error = "";
  renderStartupDialog();
  try {
    await App.SetAutomationPaused(!!st.pause);
    const proj = await open();
    st.busy = false; st.open = false;
    renderStartupDialog();
    await reloadProject();
    try { state.startupInfo = await App.GetStartupState(); } catch (_) {}
    toast(`Project: ${proj.name}${proj.temp ? " (temporary)" : ""}${st.pause ? " · automated tasks paused" : ""}`, "ok");
  } catch (e) {
    st.busy = false; st.error = errorMsg(e);
    renderStartupDialog();
  }
}

async function init() {
  initTheme();
  state.hotkeys.overrides = loadHotkeyOverrides();
  initHotkeys();
  await Promise.all([refreshSettings(), refreshProject(), refreshHealth(), refreshLogs()]);
  applyToolDefaultsToInitialState();
  initShell();
  initNativeMenuBridge();
  renderView();
  // R79 P1: the desktop shell loads the UI with ?startup=1 — show the project chooser.
  if (startupRequested()) await openStartupDialog();
  setInterval(tick, 300);
setInterval(pollStreams, 1000); // R78 B1: live streaming (SSE) panel
}
init().catch((e) => {
  document.body.innerHTML = `<div style="padding:24px;font-family:Segoe UI,sans-serif"><h2>dkproxy failed to start</h2><pre>${esc(errorMsg(e))}</pre></div>`;
});
