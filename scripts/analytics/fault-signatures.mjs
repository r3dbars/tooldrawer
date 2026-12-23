// Fault signatures: which telemetry pattern names which fault. Each fault is a fixed label with a
// fixed stage and one or more signatures, one per source that can see it:
//
//   posthog  rows of the diagnostics aggregate (scripts/analytics/diagnostics-summary.mjs). `num`
//            selects the fault's rows and `den` the rows it is a share of. The screen in
//            diagnosticsSummary() tests each signature's rise and names the cohort.
//   sentry   a finding from npm run analytics:sentry, matched on its cohort tags.
//   edge     a finding from npm run analytics:mcp-edge, matched on its metric and cohort.
//
// The table is the documented contract in docs/telemetry.md (Fault signatures). Labels only: a
// signature never reads a message, a URL or anything a person typed. Add a fault by adding a row
// here, a fault to scripts/faults/catalog.mjs that injects it, and a line to the docs table.
import { COHORT_KEYS } from "../loop/contracts.mjs";
import { MCP_METHODS } from "../../src/worker/observability.js";

// Stages a cause can name: the error stages (src/telemetry/vocab.js ERROR_STAGES), the run stages
// a tab note keeps (RUN_MARK_STAGES), and three for the server: `mcp` (an MCP request failed),
// `server` (a Worker route failed) and `delivery` (telemetry could not reach PostHog or Sentry).
export const SERVER_STAGES = Object.freeze(["mcp", "server", "delivery"]);

const HTTP_5XX_LIST = ["http_500", "http_502", "http_503", "http_504", "http_5xx"];
const HTTP_5XX = HTTP_5XX_LIST;
const HTTP_CODES = ["http_400", "http_401", "http_403", "http_404", "http_408", "http_410", "http_413", "http_429", "http_4xx", ...HTTP_5XX_LIST];
const NETWORK = ["fetch_failed", "offline", "dns_failed", "tls_failed", "connection_reset", "timeout", "stalled"];
const notHttp = v => typeof v === "string" && !/^http_/.test(v);
const absent = v => v == null || v === "none";
// MCP methods as the edge reader names them in a metric (mcp.<method>.*): the Worker's edge label
// (MCP_METHODS lower case, `unsupported` for any other method string, `other` for no method)
// with each slash as an underscore. The Worker answers these; every other request method gets
// -32601 Method not found (src/worker/mcp.js handleRpc). `other` (no method) and `parse_error`
// (a body that did not parse) are malformed requests.
const metricMethod = m => m.toLowerCase().replace(/[^a-z0-9_.:-]/g, "_");
export const ANSWERED_METHODS = Object.freeze(["initialize", "ping", "tools/list", "tools/call", "resources/list",
  "resources/read", "resources/templates/list"].map(metricMethod));
const MALFORMED = ["other", "parse_error"];
const UNANSWERED_METHODS = [...MCP_METHODS.filter(m => !m.startsWith("notifications/")).map(metricMethod)
  .filter(m => !ANSWERED_METHODS.includes(m) && !MALFORMED.includes(m)), "unsupported"];
const methodRate = (methods, rate) => new RegExp("^mcp\\.(" + methods.map(m => m.replace(/\./g, "\\.")).join("|") + ")\\." + rate + "$");
// A compact model file that could not be used: it failed to decode, decoded to the wrong size or
// failed its pinned hash (src/tools/delivery.js expand), so the original file served the load.
const COMPACT_REJECTED = ["decode", "size", "hash"];
// Every reason a tried compact file fell back (diagnostics-summary.mjs COMPACT_FELL_BACK).
const COMPACT_TRIED = new Set(["download", "hash", "decode", "size", "memory", "patch_stalled"]);

// num/den keys are diagnostics row labels. A list means "one of"; a function tests the value.
export const SIGNATURES = Object.freeze([
  { fault: "mirror_http_4xx", stage: "model_fetch", doc: "The model mirror refused a file (404, 410, other 4xx); the backup host served it.",
    posthog: { num: { event: "td_model_load", action: ["ready"], fallback_reason: ["mirror_http_4xx"] }, den: "loads" } },
  { fault: "mirror_http_5xx", stage: "model_fetch", doc: "The model mirror failed with a 5xx; the backup host served the file.",
    posthog: { num: { event: "td_model_load", action: ["ready"], fallback_reason: ["mirror_http_5xx"] }, den: "loads" } },
  { fault: "mirror_timeout", stage: "model_fetch", doc: "The model mirror timed out; the backup host served the file.",
    posthog: { num: { event: "td_model_load", action: ["ready"], fallback_reason: ["mirror_timeout"] }, den: "loads" } },
  { fault: "mirror_bad_bytes", stage: "model_verify", doc: "The mirror's bytes failed the pinned hash or size; the backup host served verified bytes.",
    posthog: { num: { event: "td_model_load", action: ["ready"], fallback_reason: ["hash_mismatch", "size_mismatch", "truncated"] }, den: "loads" } },
  { fault: "model_download_failed", stage: "model_fetch", doc: "No host could deliver a model file (network failure, refusal or 5xx on every host); the load failed.",
    posthog: { num: { event: "td_error", action: ["model_fetch"], err_code: [...NETWORK, ...HTTP_CODES] }, den: "loads" },
    sentry: { stage: ["model_fetch"], err_code: [...NETWORK, ...HTTP_CODES] } },
  { fault: "compact_file_rejected", stage: "model_verify", doc: "A compact model file failed to decode or verify, so the original file served the load.",
    posthog: { num: { event: "td_model_load", action: ["ready"], compact: COMPACT_REJECTED }, den: "compact_loads" } },
  { fault: "download_integrity_failed", stage: "model_verify", doc: "Every host served bytes that failed verification; the load failed.",
    posthog: { num: { event: "td_error", action: ["model_verify"], err_code: ["hash_mismatch", "size_mismatch"] }, den: "loads" },
    sentry: { stage: ["model_verify"], err_code: ["hash_mismatch", "size_mismatch"] } },
  { fault: "webgpu_unavailable", stage: "model_session", doc: "The browser exposed no WebGPU or no adapter, so models ran on the CPU.",
    posthog: { num: { event: "td_capability", action: ["backend"], cpu_reason: ["no_webgpu", "no_adapter"] }, den: "backend_choices" } },
  { fault: "webgpu_device_lost", stage: "from_row", doc: "The GPU device was lost while preparing or running the model.",
    posthog: { num: { event: "td_error", action: ["model_infer", "model_session"], err_code: ["webgpu_device_lost"] }, recovered: true, den: "webgpu_loads" },
    sentry: { err_code: ["webgpu_device_lost"] } },
  { fault: "gpu_out_of_memory", stage: "model_session", doc: "The GPU ran out of memory; the engine retried on the CPU.",
    posthog: { num: { event: "td_model_load", action: ["fallback"], fallback_reason: ["gpu_oom"] }, den: "webgpu_loads" },
    sentry: { err_code: ["webgpu_oom", "out_of_memory"], backend: ["webgpu"] } },
  { fault: "tab_killed", stage: "from_row", doc: "The page died mid-run without pagehide and reloaded: the closest sign of a memory kill.",
    posthog: { num: { event: "td_run_interrupted", action: ["reload"] }, den: "runs" } },
  { fault: "wasm_compile_blocked", stage: "model_session", doc: "The page could not compile WebAssembly (a content security policy or a broken module).",
    posthog: { num: { event: "td_error", action: ["model_session"], err_code: ["wasm_compile"] }, den: "loads" },
    sentry: { stage: ["model_session"], err_code: ["wasm_compile"] } },
  { fault: "session_out_of_memory", stage: "model_session", doc: "Creating the model session ran out of memory.",
    posthog: { num: { event: "td_error", action: ["model_session"], err_code: ["out_of_memory", "wasm_memory"] }, den: "loads" },
    sentry: { stage: ["model_session"], err_code: ["out_of_memory", "wasm_memory"], backend: v => v !== "webgpu" } },
  { fault: "storage_quota", stage: "model_cache", doc: "Browser storage was full when the model was cached.",
    posthog: { num: { event: "td_error", action: ["model_cache"], err_code: ["quota_exceeded"] }, den: "loads", recovered: true },
    sentry: { stage: ["model_cache"], err_code: ["quota_exceeded"] } },
  { fault: "model_cache_write_failed", stage: "model_cache", doc: "The model cache could not be opened or written (Cache Storage, IndexedDB, OPFS).",
    posthog: { num: { event: "td_error", action: ["model_cache"], err_code: ["cache_unavailable", "idb_failed", "opfs_unavailable", "storage_blocked"] }, den: "loads", recovered: true },
    sentry: { stage: ["model_cache"], err_code: ["cache_unavailable", "idb_failed", "opfs_unavailable", "storage_blocked"] } },
  { fault: "model_worker_crash", stage: "worker", doc: "The model's Web Worker crashed after it started.",
    posthog: { num: { event: "td_error", action: ["worker"], err_code: ["worker_crashed"] }, den: "loads" },
    sentry: { stage: ["worker"], err_code: ["worker_crashed"] } },
  { fault: "codec_unsupported", stage: "input_decode", doc: "The browser could not decode the chosen file's audio or video.",
    posthog: { num: { event: "td_error", action: ["input_decode"], err_code: ["decode_failed", "unsupported_format"] }, den: "runs" },
    sentry: { stage: ["input_decode"], err_code: ["decode_failed", "unsupported_format"] } },
  { fault: "panel_handshake_failed", stage: "panel", doc: "A chat card's handshake with its host failed or timed out.",
    posthog: { num: { event: "td_panel", action: ["handshake_failed", "handshake_timeout"] }, den: "handshakes" } },
  { fault: "host_no_model_context", stage: "host", doc: "The chat host refused or did not support the model-context update a card sends after a run.",
    posthog: { num: { event: "td_error", action: ["host"], err_code: ["host_unsupported"] }, den: "runs" },
    sentry: { stage: ["host"], err_code: ["host_unsupported"] } },
  { fault: "worker_exception", stage: "server", doc: "A Worker route threw.",
    sentry: { runtime: ["worker"], err_code: notHttp, destination: absent, route: route => route !== "mcp" },
    edge: { metric: /^edge\.[a-z_]+\.server_errors_per_day$/, runtime: ["worker"], err_code: notHttp } },
  { fault: "worker_5xx", stage: "server", doc: "A Worker route answered with a 5xx.",
    sentry: { runtime: ["worker"], err_code: HTTP_5XX, destination: absent },
    edge: { metric: /^edge\.[a-z_]+\.server_errors_per_day$/, runtime: ["worker"], err_code: HTTP_5XX } },
  { fault: "posthog_down", stage: "delivery", doc: "The Worker could not deliver events to PostHog; Sentry got the failure summary.",
    sentry: { destination: ["posthog"] } },
  { fault: "sentry_down", stage: "delivery", doc: "The Worker could not deliver events to Sentry; PostHog got the failure summary.",
    posthog: { num: { event: "td_delivery_failures", action: ["sentry", "both"] }, den: null } },
  { fault: "cli_network_down", stage: "model_fetch", doc: "The local package could not reach any model host.",
    posthog: { num: { event: "tooldrawer_local_run", action: ["failed"], err_code: NETWORK }, den: "local_runs" } },
  { fault: "cli_cache_unusable", stage: "model_cache", doc: "The local package's model cache folder could not be used (not a folder, unwritable or full).",
    posthog: { num: { event: "tooldrawer_local_run", action: ["failed"], err_code: ["cache_unavailable", "permission_denied", "quota_exceeded"] }, den: "local_runs" } },
  { fault: "mcp_invalid_params", stage: "mcp", doc: "MCP clients sent requests to methods the server answers and had them rejected as invalid (-32602 and other request rejections).",
    edge: { metric: methodRate([...ANSWERED_METHODS, ...MALFORMED], "rejected_rate") } },
  { fault: "mcp_method_not_found", stage: "mcp", doc: "MCP clients called a method the server does not answer (a spec method such as prompts/list, or any other method): -32601.",
    edge: { metric: methodRate(UNANSWERED_METHODS, "rejected_rate") } },
  { fault: "mcp_server_error", stage: "mcp", doc: "MCP tool calls failed on the server (exception or -32603).",
    sentry: { runtime: ["worker"], err_code: notHttp, destination: absent, route: ["mcp"] },
    edge: { metric: /^mcp\.[a-z_]+\.error_rate$/ } },
]);

export const FAULTS = Object.freeze(SIGNATURES.map(s => s.fault));
const BY_FAULT = new Map(SIGNATURES.map(s => [s.fault, s]));
export const signatureOf = fault => BY_FAULT.get(fault);

// The denominators a posthog signature can name, over diagnostics rows.
export const DENOMINATORS = Object.freeze({
  loads: r => r.event === "td_model_load" && r.action === "start",
  webgpu_loads: r => r.event === "td_model_load" && r.action === "start" && r.backend === "webgpu",
  runs: r => r.event === "td_run_started",
  handshakes: r => r.event === "td_panel" && r.action === "handshake_start",
  backend_choices: r => r.event === "td_capability" && r.action === "backend",
  local_runs: r => r.event === "tooldrawer_local_run",
  // Ready loads that tried a compact file: it served, or the original did instead.
  compact_loads: r => r.event === "td_model_load" && r.action === "ready" && (r.compact === "used" || COMPACT_TRIED.has(r.compact)),
});

// Row labels a cause may name as its cohort, and the finding key each maps to.
export const CAUSE_DIMS = Object.freeze({ tool: "tool", model_id: "model", backend: "backend", gpu_vendor: "gpu_vendor",
  host_app: "host_app", client: "client", surface: "surface", browser: "browser", platform: "platform",
  device_class: "device_class", app_build: "app_build", release: "release",
  // The load's pinned file, weight variant and library, and the system and browser versions.
  model_rev: "model_rev", model_variant: "model_variant", runtime: "runtime", os_major: "os_major", major: "major" });
// A value names the cohort when it holds this share of the fault's events and less than this
// share of the denominator: concentrated in the fault, not simply most of the traffic.
export const CONCENTRATION = 0.9;
// A dimension is judged only when the denominator carries it for at least this share of events.
export const KNOWN_SHARE = 0.5;

function matches(spec, value) {
  if (typeof spec === "function") return spec(value);
  if (Array.isArray(spec)) return spec.includes(value);
  return spec === value;
}
const matchAll = (spec, obj) => Object.entries(spec).every(([k, want]) => matches(want, obj[k]));

// Rows a posthog signature counts. A td_error flagged `fallback` is a recovery (a GPU failure the
// CPU retry may rescue, a cache write the load went on without), so only a signature marked
// `recovered` counts it: storage failures and device losses that may recover.
export const numeratorOf = sig => r => matchAll(sig.posthog.num, r) &&
  (sig.posthog.recovered || !(r.event === "td_error" && r.fallback === "true"));
export const denominatorOf = sig => sig.posthog.den ? DENOMINATORS[sig.posthog.den] : null;

const sum = rows => rows.reduce((n, r) => n + r.events, 0);
function tallyBy(rows, key) {
  const by = new Map();
  for (const r of rows) by.set(r[key], (by.get(r[key]) ?? 0) + r.events);
  return by;
}

// The cohort a fault's rows concentrate in, one value per dimension at most.
export function concentratedCohort(numRows, denRows) {
  const k = sum(numRows), n = denRows ? sum(denRows) : 0;
  const cohort = {};
  if (!k) return cohort;
  for (const [dim, key] of Object.entries(CAUSE_DIMS)) {
    let best = null, most = 0;
    for (const [v, c] of tallyBy(numRows, dim)) if (v !== "none" && v !== "other" && c > most) { best = v; most = c; }
    if (!best || most < CONCENTRATION * k) continue;
    if (denRows) {
      const by = tallyBy(denRows, dim);
      const known = n - (by.get("none") ?? 0);
      if (!n || known < KNOWN_SHARE * n) continue;
      if ((by.get(best) ?? 0) >= CONCENTRATION * n) continue;
    }
    cohort[key] = best;
  }
  return cohort;
}

// Device errors carry their stage in action. Interrupted runs carry it in stage.
export function causeStage(sig, numRows) {
  if (sig.stage !== "from_row") return sig.stage;
  const by = tallyBy(numRows, sig.fault === "webgpu_device_lost" ? "action" : "stage");
  let best = "none", most = 0;
  for (const [v, c] of by) if (v !== "none" && c > most) { best = v; most = c; }
  return best === "none" ? "run" : best;
}

// ---- Findings from the Sentry and MCP edge readers ----

const ACTIONABLE = new Set(["regressed", "new"]);

// The fault a Sentry or edge finding names, or null. Sentry findings carry metric
// sentry.*issue_events_per_day; edge findings mcp.<method>.* or edge.<route>.server_errors_per_day.
export function faultOfFinding(f) {
  if (!f || !ACTIONABLE.has(f.direction)) return null;
  const source = /^sentry\./.test(f.metric) ? "sentry" : /^(mcp|edge)\./.test(f.metric) ? "edge" : null;
  if (!source) return null;
  const hits = SIGNATURES.filter(s => {
    const spec = s[source];
    if (!spec) return false;
    const { metric, ...cohort } = spec;
    if (metric && !metric.test(f.metric)) return false;
    return matchAll(cohort, f.cohort ?? {});
  });
  // Two signatures for one finding would be an ambiguous table; tests keep it unique.
  return hits.length === 1 ? hits[0].fault : null;
}

const COHORT_SET = new Set(COHORT_KEYS);
// Keys that describe the fault itself rather than who it hit.
const FAULT_KEYS = new Set(["stage", "err_code", "runtime", "destination", "fallback_reason", "cpu_reason"]);

export function causesFromFindings(findings = []) {
  const out = [];
  for (const f of findings) {
    const fault = faultOfFinding(f);
    if (!fault) continue;
    const sig = BY_FAULT.get(fault);
    const cohort = {};
    for (const [k, v] of Object.entries(f.cohort ?? {})) if (COHORT_SET.has(k) && !FAULT_KEYS.has(k)) cohort[k] = v;
    // An MCP edge metric names its method (mcp.<method>.<rate>): `unsupported` for a method
    // outside the spec, else the spec method the clients called.
    const method = /^mcp\.([a-z0-9_.:-]+)\.[a-z_]+$/.exec(f.metric)?.[1];
    if (method && COHORT_SET.has("method")) cohort.method = method;
    const stage = fault === "webgpu_device_lost"
      ? (["model_session", "model_infer"].includes(f.cohort?.stage) ? f.cohort.stage : "run") : sig.stage;
    out.push({ fault, stage, cohort, source: /^sentry\./.test(f.metric) ? "sentry" : "edge",
      evidence: [{ source: /^sentry\./.test(f.metric) ? "sentry" : "edge", id: f.id, metric: f.metric }],
      ...(f.cohort?.err_code && { err_code: f.cohort.err_code }) });
  }
  return out;
}

// One cause per fault, with every source that saw it as evidence. The cohort comes from the
// best source only: posthog (denominators and the concentration rule), then edge (rates per
// client and tool), then Sentry (tags on 90% of an issue's events, with no denominator). Two
// findings of that source that disagree on a key (two clients both rose) name neither value.
const PRIORITY = { posthog: 0, edge: 1, sentry: 2 };
export function mergeCauses(list = []) {
  const by = new Map();
  for (const c of [...list].sort((a, b) => PRIORITY[a.source] - PRIORITY[b.source])) {
    let m = by.get(c.fault);
    if (!m) by.set(c.fault, m = { ...c, cohort: { ...c.cohort }, sources: [], evidence: [], conflicts: new Set() });
    else if (c.source === m.source) {
      for (const [k, v] of Object.entries(c.cohort ?? {})) {
        if (m.conflicts.has(k)) continue;
        if (!(k in m.cohort)) m.cohort[k] = v;
        else if (m.cohort[k] !== v) { delete m.cohort[k]; m.conflicts.add(k); }
      }
    }
    if (!m.sources.includes(c.source)) m.sources.push(c.source);
    m.evidence.push(...(c.evidence ?? []));
    m.err_code ??= c.err_code;
  }
  return [...by.values()].map(({ source, conflicts, ...rest }) => rest).sort((a, b) => (a.fault < b.fault ? -1 : 1));
}
