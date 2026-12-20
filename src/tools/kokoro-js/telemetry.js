// Load and failure records for the JavaScript Kokoro engine. This code runs
// in a Worker or in a sandboxed card, where src/ui/metrics.js cannot run, so
// it only builds small records from fixed labels, timings and sizes. The page
// passes them to metrics through forward.js. A record never holds text, audio
// or voice data. An error message stays on the device until the page runs it
// through scrubMessage (reportError), so this pinned script does not carry
// the whole telemetry vocabulary.
//
// Record: {type:"td", kind:"model_load"|"error", model_id, stage, ms?,
//          fields:{bounded only}, err?:{name, code?, status?, msg?}}

const now = () => performance.now();
let sink = null;
// Errors already recorded, and where each one came from.
const seen = new WeakSet();
const origin = new WeakMap();

// One sink per engine instance. Without one every call here does nothing.
export function setTelemetrySink(fn) {
  sink = typeof fn === "function" ? fn : null;
}

export function emitRecord(record) {
  if (!sink) return;
  try { sink(record); } catch { /* Telemetry must never break speech. */ }
}

// Attach a fixed ERROR_CODES reason and HTTP status without changing the
// message, which the page still matches to choose what the person sees.
export function withCode(err, code, status) {
  try {
    if (code && err.code === undefined) err.code = code;
    if (Number.isInteger(status) && status >= 100 && status <= 599 && err.status === undefined) err.status = status;
  } catch { /* Frozen or primitive errors keep their default reason. */ }
  return err;
}

// Remember the first stage an error passed through. ERROR_STAGES values only.
export function tagError(err, stage, asset) {
  if (err && typeof err === "object" && !origin.has(err)) origin.set(err, { stage, asset });
  return err;
}

export const errorOrigin = err => (err && typeof err === "object" && origin.get(err)) || {};

export function isAbort(err, signal) {
  return err?.name === "AbortError" || !!signal?.aborted;
}

export function errInfo(err) {
  // The graph wraps a kernel error to add the node. Keep the original name.
  const inner = err?.name === "Error" && err.cause && typeof err.cause === "object" ? err.cause : err;
  const out = { name: String(inner?.name || inner?.constructor?.name || "Error").slice(0, 40) };
  const code = err?.code ?? inner?.code;
  if (typeof code === "string") out.code = code.slice(0, 40);
  const status = err?.status ?? inner?.status;
  if (Number.isInteger(status)) out.status = status;
  const msg = typeof err === "string" ? err : err?.message;
  if (typeof msg === "string" && msg) out.msg = msg.slice(0, 300);
  return out;
}

const round = n => Math.max(0, Math.round(n));

function clean(fields) {
  const out = {};
  for (const k in fields) {
    const v = fields[k];
    if (typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v))) out[k] = typeof v === "number" ? Math.round(v * 10) / 10 : v;
    else if (typeof v === "string" && /^[a-z0-9_]{1,24}$/.test(v)) out[k] = v;
  }
  return out;
}

// One error record, once per error object.
export function recordError(stage, err, model_id = "kokoro", fields = {}) {
  try {
    if (err && typeof err === "object") {
      if (seen.has(err)) return;
      seen.add(err);
    }
    const where = errorOrigin(err);
    emitRecord({
      type: "td", kind: "error", model_id, stage: where.stage || stage,
      fields: clean({ ...(where.asset ? { asset: where.asset } : {}), ...fields }), err: errInfo(err),
    });
  } catch {}
}

// A note sink for src/tools/cached-model.js. The cache swallows a storage failure (a full disk,
// Cache Storage denied, a stale entry) so the model still loads, which left it unreported. Each
// one becomes an error record marked fallback: a recovery, kept out of failure rates but counted
// with its fixed code (quota_exceeded, cache_unavailable, hash_mismatch, size_mismatch).
export function storageNote(model_id, asset) {
  return note => {
    try {
      if (note?.kind !== "error" || !note.err) return;
      const err = Object.assign(new Error(typeof note.err.msg === "string" ? note.err.msg : ""),
        { name: typeof note.err.name === "string" ? note.err.name : "Error", ...(typeof note.err.code === "string" && { code: note.err.code }) });
      recordError(note.stage, err, model_id, { ...(asset ? { asset } : {}), fallback: true });
    } catch { /* Telemetry must never break loading. */ }
  };
}

export const wasRecorded = err => !!(err && typeof err === "object" && seen.has(err));

const TOTALS = { verify_done: "verify_ms", decode_done: "decode_ms", session_created: "session_ms", first_infer: "first_infer_ms" };

// A per-load timeline. `ms` is the time since the previous mark unless the
// caller measured the stage itself. Cumulative totals ride on later marks.
export function loadRecorder(model_id, base = {}) {
  const start = now(), totals = {};
  let last = start, fetchStart, state = "open";
  const emit = (stage, fields, ms, err) => {
    const t = now();
    const took = round(ms ?? t - last);
    if (stage === "fetch_start") fetchStart = t;
    if (stage === "fetch_done") totals.fetch_ms = round(t - (fetchStart ?? start));
    else if (TOTALS[stage]) totals[TOTALS[stage]] = took;
    if (stage === "cache_hit" || stage === "cache_miss") totals.cache = stage === "cache_hit";
    if (stage === "ready" || stage === "failed" || stage === "cancelled") totals.load_ms = round(t - start);
    last = t;
    emitRecord({
      type: "td", kind: "model_load", model_id, stage, ms: took,
      fields: clean({ ...base, ...fields, ...totals }), ...(err ? { err: errInfo(err) } : {}),
    });
  };
  const recorder = {
    mark(stage, fields, ms) {
      try {
        if (state === "closed" || (state === "ready" && stage !== "first_infer")) return;
        if (stage === "ready") state = "ready";
        else if (stage === "cancelled" || state === "ready") state = "closed";
        emit(stage, fields, ms);
      } catch {}
    },
    // A failed load: one model_load "failed" record, then its error record.
    fail(err, signal, stage = "model_fetch") {
      try {
        if (state !== "open") return;
        if (isAbort(err, signal)) return recorder.mark("cancelled");
        state = "closed";
        const { asset } = errorOrigin(err);
        emit("failed", asset ? { asset } : {}, undefined, err);
        recordError(stage, err, model_id, base);
      } catch {}
    },
    get open() { return state === "open"; },
  };
  recorder.mark("start");
  return recorder;
}
