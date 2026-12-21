// Page side of the engine telemetry records built by telemetry.js (Kokoro)
// and kitten.js (Kitten). A Worker or card cannot run metrics.js, so it sends
// {type:"td", kind, model_id, stage, ms, fields, err} records and the page
// passes each one through the same bounded metrics calls as its own events.
// Anything unexpected is dropped. This never throws into the caller.
import { metric, reportError, setBackend } from "../../ui/metrics.js";
import { MODEL_STAGES, ERROR_STAGES, MODEL_IDS, BACKENDS, ASSET_KINDS, TRANSFER_KINDS, errorFields } from "../../telemetry/vocab.js";
import { modelLabels } from "../../telemetry/vocab.js";

// Worker records come from the in-repo JavaScript engines (Kokoro and
// Moonshine Q8, versioned by the app build) and from Kitten on onnxruntime-web.
// Kitten records name their file in `nano`: both files are int8 dynamically
// quantized (Q8) with FP16 elsewhere.
export const LABELS = {
  kokoro: modelLabels("Kokoro-82M-v1.0-ONNX", "q8", "tooldrawer-js"),
  moonshine: modelLabels("moonshine-tiny-ONNX", "q8", "tooldrawer-js"),
  kitten: modelLabels("KittenML/kitten-tts-nano-0.2", "q8", "onnxruntime-web@1.22.0"),
  phonon: modelLabels("gradium/phonon-31m-en", "q8", "phonon-tts@0.10.0"),
};
export const KITTEN_LABELS = {
  "0.8": modelLabels("KittenML/kitten-tts-nano-0.8-int8", "q8", "onnxruntime-web@1.22.0"),
  "0.2": LABELS.kitten,
};

const INTS = {
  ms: 86400000, fetch_ms: 86400000, verify_ms: 86400000, decode_ms: 86400000, session_ms: 86400000,
  first_infer_ms: 86400000, load_ms: 86400000, attempt: 10, bytes_mb: 1024,
};
const FLAGS = ["cache", "fallback"];
const TOOL = /^[a-z][a-z0-9_]{0,31}$/;
// Worker records already carry worker-timed stages and totals, so they skip
// modelTimer (which would re-time totals on the page clock) and keep a budget
// of their own per page.
let budget = 120;

// Rebuild an error the classifiers can read: name, reason, status, message.
function rebuild(e) {
  const err = new Error(typeof e?.msg === "string" ? e.msg.slice(0, 300) : "");
  if (typeof e?.name === "string" && e.name) err.name = e.name.slice(0, 40);
  if (typeof e?.code === "string") err.code = e.code;
  if (Number.isInteger(e?.status)) err.status = e.status;
  return err;
}

function bounded(fields, context) {
  const out = {};
  if (context.tool && TOOL.test(context.tool)) out.tool = context.tool;
  if (Number.isInteger(context.attempt)) out.attempt = context.attempt;
  const f = fields && typeof fields === "object" ? fields : {};
  for (const k in INTS) {
    const v = k === "attempt" && out.attempt !== undefined ? undefined : f[k];
    if (typeof v === "number" && Number.isFinite(v)) out[k] = Math.min(INTS[k], Math.max(0, Math.round(v)));
  }
  for (const k of FLAGS) if (typeof f[k] === "boolean") out[k] = f[k];
  if (BACKENDS.includes(f.backend) && f.backend !== "other") out.backend = f.backend;
  // Which file and how it arrived: fixed labels, anything else is "other".
  if (typeof f.asset === "string") out.asset = ASSET_KINDS.includes(f.asset) ? f.asset : "other";
  if (typeof f.transfer === "string") out.transfer = TRANSFER_KINDS.includes(f.transfer) ? f.transfer : "other";
  return out;
}

function forwardOne(r, context) {
  if (!r || r.type !== "td" || budget <= 0) return;
  const model_id = MODEL_IDS.includes(r.model_id) ? r.model_id : "other";
  if (r.kind === "model_load" && MODEL_STAGES.includes(r.stage)) {
    budget--;
    const labels = model_id === "kitten" ? KITTEN_LABELS[r.fields?.nano] ?? LABELS.kitten : LABELS[model_id];
    const fields = { ...bounded({ ...r.fields, ms: r.ms }, context), model_id, ...labels };
    if ((model_id === "kokoro" || model_id === "phonon") && ["used", "cached"].includes(r.fields?.compact)) {
      fields.compact = r.fields.compact;
      fields.model_variant = "compact";
    }
    if (r.err && (r.stage === "failed" || r.stage === "fallback")) {
      const { err_name, err_code, status } = errorFields(rebuild(r.err));
      Object.assign(fields, { err_name, err_code }, status ? { status } : {});
    }
    metric("model_load", r.stage, fields);
    if (r.stage === "ready" && fields.backend) setBackend(fields.backend, undefined, fields.tool);
  } else if (r.kind === "error" && ERROR_STAGES.includes(r.stage)) {
    budget--;
    const { tool, attempt, backend, fallback, asset, transfer, bytes_mb } = bounded(r.fields, context);
    reportError(r.stage, rebuild(r.err), { tool, attempt, backend, fallback, model_id, asset, transfer, bytes_mb });
  }
}

// `records` is one {type:"td"} worker message or card report, or an array of
// them. `context` adds the page's own {tool, attempt}.
export function forwardTd(records, context = {}) {
  try {
    const list = Array.isArray(records) ? records.slice(0, 64) : [records];
    for (const r of list) forwardOne(r, context || {});
  } catch { /* Telemetry is best effort. */ }
}
