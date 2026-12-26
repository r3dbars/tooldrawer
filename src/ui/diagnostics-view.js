// Local diagnostics log viewer. Reads the in-memory log kept by metrics.js.
// Nothing here is stored or sent. "Copy report" puts plain text on the
// clipboard only when someone taps it, built from the bounded log alone.
// Even a scrubbed error can contain part of a filename. Only the local
// view displays the message.
import { ERROR_CODES, ERROR_NAMES, ERROR_SITES, scrubMessage } from "../telemetry/vocab.js";

const RECENT = 100;
const LOADS = 8;
const KEY = /^[a-z][a-z0-9_]{0,31}$/;
const RUN = /^[0-9a-f-]{8,}$/i;
const IDS = new Set(["run", "workflow", "retry_of", "call_id"]);

// One field value, safe to show. Strings pass the error scrubber; run, workflow and call IDs
// shrink to the same 8-character prefix the summary uses for visit and view.
function value(k, v) {
  if (typeof v === "number") return Number.isFinite(v) ? String(Math.round(v * 100) / 100) : undefined;
  if (typeof v === "boolean") return String(v);
  if (typeof v !== "string" || !v) return undefined;
  if (IDS.has(k)) return RUN.test(v) ? v.slice(0, 8) : undefined;
  return scrubMessage(v);
}

function fieldPairs(fields, skip = []) {
  const out = [];
  for (const [k, v] of Object.entries(fields || {})) {
    if (!KEY.test(k) || skip.includes(k)) continue;
    const s = value(k, v);
    if (s !== undefined) out.push(k + "=" + s);
  }
  return out;
}

const label = s => (typeof s === "string" && /^[a-z0-9_.-]{1,64}$/i.test(s) ? s : "?");
const seconds = t => ((Number(t) || 0) / 1000).toFixed(1) + "s";
const ms = n => (n >= 10000 ? (n / 1000).toFixed(1) + " s" : Math.round(n) + " ms");

// "   12.3s sent  model_load fetch_done model_id=kokoro ms=812"
export function formatEntry(e) {
  const fields = fieldPairs(e.fields).join(" ");
  return ((Number(e.t) || 0) / 1000).toFixed(1).padStart(7) + "s " + (e.sent ? "sent " : "local") + " " + label(e.event) + " " + label(e.action) + (fields ? " " + fields : "");
}

// Summary values come from metrics.js itself (build constant, user-agent
// classes, enums). Keep them short and printable anyway.
const plain = v => (v === undefined || v === null || v === "" ? undefined : String(v).replace(/[^\x20-\x7e]/g, "").slice(0, 40) || undefined);

// Two compact lines: what is running, then what is being reported.
export function headerLines(s = {}) {
  const os = [plain(s.platform), s.os_major ? plain(s.os_major) : undefined].filter(Boolean).join(" ");
  const gpu = plain(s.gpu_vendor);
  const what = [
    "Build " + (plain(s.app_build) ?? "dev"),
    plain(s.host_app) ?? "unknown host",
    os || "unknown OS",
    plain(s.browser) ?? "unknown browser",
    (plain(s.backend) ?? "no backend yet") + (gpu ? " (" + gpu + " GPU)" : ""),
  ];
  const how = [
    "Reporting " + (["off", "basic", "detailed"].includes(s.reporting) ? s.reporting : "off"),
    "debug " + (s.debug ? "on" : "off"),
    "visit " + (plain(s.visit) ?? "none"),
    "view " + (plain(s.view) ?? "none"),
  ];
  return [what.join(" · "), how.join(" · ")];
}

// Entries recorded after a Clear. The marker is the newest entry at the time
// of the Clear; once the ring buffer drops it, fall back to its time.
export function sinceClear(log, marker) {
  if (!marker) return log;
  const i = log.lastIndexOf(marker);
  return i >= 0 ? log.slice(i + 1) : log.filter(e => e.t > marker.t);
}

export const errorEntries = log => log.filter(e => e.event === "error");

// One error as two or three lines: where and what, then context, then the
// scrubbed message when the log has one.
export function formatError(e) {
  const f = e.fields || {};
  const head = [seconds(e.t), label(e.action), value("err_name", f.err_name) ?? "Error", value("err_code", f.err_code) ?? "unknown"].join(" · ");
  const context = [
    f.status !== undefined ? "status " + value("status", f.status) : undefined,
    f.model_id ? "model " + value("model_id", f.model_id) : undefined,
    f.backend ? value("backend", f.backend) : undefined,
    f.attempt ? "try " + value("attempt", f.attempt) : undefined,
    f.tool ? "tool " + value("tool", f.tool) : undefined,
    f.online === false ? "offline" : undefined,
    f.fallback ? "fallback" : undefined,
    e.sent ? "sent" : "local only",
  ].filter(Boolean).join(" · ");
  const msg = value("err_msg", f.err_msg);
  return [head, context, ...(msg ? ["message: " + msg] : [])];
}

// Group model_load entries into loads: a "start" (or the first stage of a
// model with nothing open) begins one; ready, failed or cancelled ends it. A
// first_infer after ready still belongs to that load.
export function modelLoads(log) {
  const loads = [], open = new Map();
  for (const e of log) {
    if (e.event !== "model_load") continue;
    const f = e.fields || {};
    const id = value("model_id", f.model_id) ?? "other";
    let load = open.get(id);
    const late = load?.result === "ready" && e.action === "first_infer";
    if (!load || e.action === "start" || (load.result && !late)) {
      load = { model_id: id, t: e.t, stages: [], result: undefined };
      loads.push(load);
      open.set(id, load);
    }
    load.backend = value("backend", f.backend) ?? load.backend;
    load.attempt = typeof f.attempt === "number" ? f.attempt : load.attempt;
    load.stages.push({ stage: label(e.action), ms: typeof f.ms === "number" ? f.ms : undefined });
    if (typeof f.load_ms === "number") load.load_ms = f.load_ms;
    if (f.cache !== undefined) load.cache = !!f.cache;
    if (["ready", "failed", "cancelled"].includes(e.action)) load.result = e.action;
    if (e.action === "failed") load.err_code = value("err_code", f.err_code);
  }
  return loads;
}

export function formatModelLoad(l) {
  const result = l.result === "failed"
    ? "failed" + (l.err_code ? " (" + l.err_code + ")" : "")
    : l.result ?? "loading";
  const head = [
    seconds(l.t), l.model_id, l.backend, l.attempt ? "try " + l.attempt : undefined,
    l.cache === true ? "cached" : l.cache === false ? "downloaded" : undefined,
    result + (l.load_ms !== undefined ? " in " + ms(l.load_ms) : ""),
  ].filter(Boolean).join(" · ");
  const steps = l.stages.map(s => s.stage + (s.ms !== undefined ? " " + ms(s.ms) : "")).join(" > ");
  return [head, steps];
}

export const recentEntries = (log, n = RECENT) => log.slice(-n).reverse();

// An error appears in both Errors and Recent events. Keep its fixed labels
// in both sections without changing the local log, even for older entries.
const errorLabels = { err_name: ERROR_NAMES, err_code: ERROR_CODES, err_site: ERROR_SITES };
function reportEntry(entry) {
  const fields = {};
  for (const [key, v] of Object.entries(entry.fields ?? {})) {
    if (Object.hasOwn(errorLabels, key)) {
      if (errorLabels[key].includes(v)) fields[key] = v;
    } else if (key !== "err_msg" && key !== "message" && key !== "msg" && key !== "stack") {
      fields[key] = v;
    }
  }
  return { ...entry, fields };
}

export function buildReport(entries, summary, { now, wall, cleared = false } = {}) {
  const log = entries.map(reportEntry);
  const errors = errorEntries(log), loads = modelLoads(log).slice(-LOADS), recent = recentEntries(log);
  const out = ["ToolDrawer diagnostics report", ...headerLines(summary)];
  if (Number.isFinite(now) && Number.isFinite(wall)) {
    const opened = new Date(wall - now);
    if (!Number.isNaN(opened.getTime())) out.push("Page opened " + opened.toISOString().slice(0, 19) + "Z · now +" + seconds(now));
  }
  out.push("Entries " + log.length + (cleared ? " since Clear" : ""), "", "Errors (" + errors.length + ")");
  if (!errors.length) out.push("  none");
  for (const e of errors) out.push(...formatError(e).map(s => "  " + s));
  out.push("", "Model loading (" + loads.length + ")");
  if (!loads.length) out.push("  none");
  for (const l of loads) out.push(...formatModelLoad(l).map(s => "  " + s));
  out.push("", "Recent events, newest first (" + recent.length + ")");
  for (const e of recent) out.push(formatEntry(e));
  return out.join("\n");
}

const CSS = `
.tdd{font-size:13px;line-height:1.4;padding:4px 0 8px;min-width:0;max-width:100%}
.tdd p{margin:0 0 6px}
.tdd .tdd-note{color:var(--mute,currentColor)}
.tdd .tdd-head{font:500 12px/1.45 var(--mono,ui-monospace,monospace);overflow-wrap:anywhere;margin:0 0 10px}
.tdd h3{font:600 13px/1.3 var(--sans,inherit);margin:12px 0 4px}
.tdd ol{list-style:none;margin:0;padding:0}
.tdd li{font:400 12px/1.4 var(--mono,ui-monospace,monospace);overflow-wrap:anywhere;padding:4px 0;border-top:1px solid var(--line,#8884)}
.tdd li span{display:block}
.tdd li span+span{color:var(--mute,currentColor)}
.tdd .tdd-empty{font-size:12px;color:var(--mute,currentColor)}
.tdd details{margin-top:10px}
.tdd summary{cursor:pointer;padding:12px 0;font-weight:600}
.tdd .tdd-events{max-height:18rem;overflow:auto;overscroll-behavior:contain}
.tdd .tdd-events li{white-space:pre-wrap}
.tdd .tdd-keys{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}
.tdd .tdd-keys button{flex:1 1 120px;min-height:44px;border:1px solid var(--line,#8886);border-radius:12px;background:transparent;color:inherit;font:600 14px var(--sans,inherit);cursor:pointer;touch-action:manipulation}
.tdd .tdd-keys button:focus-visible,.tdd summary:focus-visible{outline:2px solid currentColor;outline-offset:2px}
.tdd textarea{width:100%;min-height:8rem;margin-top:8px;font:400 12px/1.4 var(--mono,ui-monospace,monospace);color:inherit;background:transparent;border:1px solid var(--line,#8886);border-radius:8px}
.tdd [role=status]{font-size:12px;min-height:1.4em;margin-top:6px}
`;

function style(doc) {
  if (doc.getElementById("td-diagnostics-style")) return;
  const s = doc.createElement("style");
  s.id = "td-diagnostics-style";
  s.textContent = CSS;
  (doc.head || doc.body).append(s);
}

let headings = 0;

function item(doc, lines) {
  const li = doc.createElement("li");
  for (const line of lines) {
    const span = doc.createElement("span");
    span.textContent = line;
    li.append(span);
  }
  return li;
}

export function mountDiagnostics(container, { diagnosticLog, onDiagnostic, diagnosticSummary }) {
  const doc = container.ownerDocument || document;
  style(doc);
  const el = (tag, cls, text) => {
    const n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text) n.textContent = text;
    return n;
  };
  const heading = text => {
    const h = el("h3", "", text);
    h.id = "td-diag-h" + ++headings;
    return h;
  };
  const listFor = h => {
    const ol = el("ol");
    ol.setAttribute("aria-labelledby", h.id);
    return ol;
  };

  const root = el("div", "tdd");
  const note = el("p", "tdd-note", "Kept on this device only. Nothing here is sent. Copy the report to share it with support.");
  const head = el("p", "tdd-head");
  const errH = heading("Errors"), errList = listFor(errH), errEmpty = el("p", "tdd-empty");
  const loadH = heading("Model loading"), loadList = listFor(loadH);
  const events = el("details");
  const eventsSummary = el("summary", "", "Recent events");
  const eventsList = el("ol", "tdd-events");
  eventsList.setAttribute("aria-label", "Recent events, newest first");
  eventsList.tabIndex = 0;
  events.append(eventsSummary, eventsList);
  const keys = el("div", "tdd-keys");
  const copy = el("button", "", "Copy report");
  copy.type = "button";
  copy.dataset.tdControl = "diagnostics.copy_report";
  const clear = el("button", "", "Clear");
  clear.type = "button";
  clear.dataset.tdControl = "diagnostics.clear";
  keys.append(copy, clear);
  const status = el("div");
  status.setAttribute("role", "status");
  const fallback = el("textarea");
  fallback.readOnly = true;
  fallback.hidden = true;
  fallback.setAttribute("aria-label", "Diagnostics report");
  root.append(note, head, errH, errList, errEmpty, loadH, loadList, events, keys, status, fallback);
  container.replaceChildren(root);

  let marker, pending, dirty = false, copyTimer;
  const entries = () => sinceClear(diagnosticLog(), marker);
  const report = () => buildReport(entries(), diagnosticSummary(), { now: performance.now(), wall: Date.now(), cleared: !!marker });
  const hiddenNow = () => !root.isConnected || container.closest?.("details:not([open])");

  const render = () => {
    pending = undefined;
    if (hiddenNow()) { dirty = true; return; }
    dirty = false;
    const log = entries();
    const [what, how] = headerLines(diagnosticSummary());
    head.replaceChildren(what, el("br"), how);
    const errors = errorEntries(log);
    errH.textContent = "Errors (" + errors.length + ")";
    errList.replaceChildren(...errors.slice(-25).reverse().map(e => item(doc, formatError(e))));
    errEmpty.textContent = errors.length ? "" : marker ? "No errors since Clear." : "No errors since the page opened.";
    errEmpty.hidden = !!errors.length;
    const loads = modelLoads(log).slice(-LOADS).reverse();
    loadH.hidden = loadList.hidden = !loads.length;
    loadList.replaceChildren(...loads.map(l => item(doc, formatModelLoad(l))));
    const recent = recentEntries(log);
    eventsSummary.textContent = "Recent events (" + recent.length + ")";
    if (events.open) {
      const top = eventsList.scrollTop;
      eventsList.replaceChildren(...recent.map(e => item(doc, [formatEntry(e).trimStart()])));
      eventsList.scrollTop = top;
    }
  };

  events.addEventListener("toggle", () => { if (events.open) render(); });
  container.closest?.("details")?.addEventListener("toggle", e => { if (e.currentTarget.open && dirty) render(); });

  copy.onclick = async () => {
    const text = report();
    clearTimeout(copyTimer);
    try {
      await navigator.clipboard.writeText(text);
      fallback.hidden = true;
      copy.textContent = "Copied";
      status.textContent = "Report copied. It has no text, audio or file names.";
    } catch {
      // Some hosts block the clipboard. Show the report selected so the
      // person can copy it with the system menu.
      fallback.value = text;
      fallback.hidden = false;
      fallback.focus();
      fallback.select();
      copy.textContent = "Select and copy";
      status.textContent = "This app blocked copying. The report is selected below.";
    }
    copyTimer = setTimeout(() => { copy.textContent = "Copy report"; }, 1800);
  };
  clear.onclick = () => {
    const log = diagnosticLog();
    marker = log[log.length - 1] ?? marker;
    fallback.hidden = true;
    fallback.value = "";
    status.textContent = "Cleared. New events will appear here.";
    render();
  };

  render();
  const stop = onDiagnostic(() => { pending ??= setTimeout(render, 300); });
  return () => { stop(); clearTimeout(pending); clearTimeout(copyTimer); };
}
