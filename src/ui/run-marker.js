// Tell a run that took its tab down from one the person left. While a website
// run is active, this tab's sessionStorage holds a small note per tool: the
// tool, random run and visit IDs, the last stage, model and backend labels, a
// memory band, whether the page was hidden or closed, and when the run
// started. The note is local and never sent as is. A finished run removes it.
// pagehide marks it closed. If the next load in the same tab finds a note that
// was neither finished nor closed, the page died without a pagehide, which is
// what a browser memory kill looks like. Chat cards never call this: they keep
// nothing in web storage. Every storage failure degrades to doing nothing.
import { BACKENDS, MODEL_IDS, NAV_TYPES, ACTIVE_RUN_STAGES } from "../telemetry/vocab.js";
import { reportableTool } from "../telemetry/run-schema.js";

export const RUN_MARKER_KEY = "td-run-v1";
const MAX = 4;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const DAY = 86400000;

export function elapsedBand(ms) {
  if (!(ms >= 0)) return undefined;
  return ms < 10000 ? "under_10s" : ms < 60000 ? "under_1m" : ms < 300000 ? "under_5m" :
    ms < 1800000 ? "under_30m" : "over_30m";
}

// How this page was loaded. "reload" is the closest observable signal of a
// tab the browser killed and reloaded.
export function navType(perf = globalThis.performance) {
  try {
    const type = perf?.getEntriesByType?.("navigation")?.[0]?.type;
    if (type === "back_forward") return "back_forward";
    return NAV_TYPES.includes(type) ? type : "other";
  } catch {
    return "other";
  }
}

// Keep only fields with the expected shape. Anything else drops the note.
function valid(m, now) {
  if (!m || typeof m !== "object") return undefined;
  if (!reportableTool(m.tool, false) || !UUID.test(m.run) || !UUID.test(m.visit)) return undefined;
  if (!ACTIVE_RUN_STAGES.includes(m.stage) || !Number.isFinite(m.at) || m.at > now || now - m.at > DAY) return undefined;
  const out = { tool: m.tool, run: m.run, visit: m.visit, stage: m.stage, at: m.at };
  if (MODEL_IDS.includes(m.model_id)) out.model_id = m.model_id;
  if (BACKENDS.includes(m.backend)) out.backend = m.backend;
  if (Number.isInteger(m.heap_pct) && m.heap_pct >= 0 && m.heap_pct <= 100) out.heap_pct = m.heap_pct;
  if (m.hidden === true) out.hidden = true;
  if (m.closed === true) out.closed = true;
  return out;
}

// storage: a function returning sessionStorage, or null where it must not or
// cannot be used. now: wall clock in ms.
export function runMarkers({ storage, now = () => Date.now() } = {}) {
  const store = () => {
    try { return storage?.() || null; } catch { return null; }
  };
  const read = () => {
    try {
      const s = store();
      const list = s && JSON.parse(s.getItem(RUN_MARKER_KEY));
      if (!Array.isArray(list)) return [];
      const t = now();
      return list.slice(0, MAX).map(m => valid(m, t)).filter(Boolean);
    } catch {
      return [];
    }
  };
  const write = list => {
    try {
      const s = store();
      if (!s) return;
      if (list.length) s.setItem(RUN_MARKER_KEY, JSON.stringify(list.slice(-MAX)));
      else s.removeItem(RUN_MARKER_KEY);
    } catch {}
  };
  const update = (tool, run, change) => {
    const list = read();
    const m = list.find(m => m.tool === tool && m.run === run);
    if (!m) return;
    change(m);
    write(list);
  };
  return {
    // A run started. Replaces an earlier note for the same tool.
    start({ tool, run, visit, model_id, backend }) {
      const m = valid({ tool, run, visit, stage: "work", at: now(), model_id, backend }, now());
      if (m) write([...read().filter(o => o.tool !== tool), m]);
    },
    // The run moved on, or learned its model or backend.
    note(tool, run, fields) {
      update(tool, run, m => {
        if (ACTIVE_RUN_STAGES.includes(fields.stage)) m.stage = fields.stage;
        if (MODEL_IDS.includes(fields.model_id)) m.model_id = fields.model_id;
        if (BACKENDS.includes(fields.backend)) m.backend = fields.backend;
        if (Number.isInteger(fields.heap_pct)) m.heap_pct = fields.heap_pct;
        if (fields.hidden === true) m.hidden = true;
        if (typeof fields.closed === "boolean") m.closed = fields.closed || undefined;
      });
    },
    // Another page in this tab can consume the closed note while we are cached.
    suspend(tool, run) {
      const list = read();
      const note = list.find(m => m.tool === tool && m.run === run);
      if (!note) return;
      note.closed = true;
      write(list);
      return () => {
        delete note.closed;
        write([...read().filter(m => m.tool !== tool), note]);
      };
    },
    finish(tool, run) {
      const list = read();
      const rest = list.filter(m => !(m.tool === tool && m.run === run));
      if (rest.length !== list.length) write(rest);
    },
    clear() { write([]); },
    // On a new page load: remove every note and return the runs of this visit
    // that ended without run_finished or pagehide, ready to send.
    recover(visit) {
      const list = read();
      write([]);
      if (!UUID.test(visit)) return [];
      const t = now();
      return list.filter(m => m.visit === visit && !m.closed).map(m => {
        const out = { tool: m.tool, run: m.run, stage: m.stage, elapsed_band: elapsedBand(t - m.at), hidden: !!m.hidden };
        for (const k of ["model_id", "backend", "heap_pct"]) if (m[k] !== undefined) out[k] = m[k];
        return out;
      });
    },
  };
}
