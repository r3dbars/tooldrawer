import { auditRun, deliverPostHogRaw } from "./observability.js";
import { ERROR_CODES, ERROR_STAGES, FALLBACK_REASONS, MODEL_REV_LABELS, MODEL_VARIANTS, RUNTIMES } from "../telemetry/vocab.js";
import { validQaRun } from "../telemetry/qa-run.js";
import { contentLengthExceeds, readCapped } from "./accept.js";
import { connectingIp, limited, limitHeaders } from "./rate-limit.js";

// Fixed labels a local run row may carry. The diagnostics aggregate reads them too.
export const LOCAL_EVENT_LABELS = Object.freeze({
  tool: ["speak","transcribe","upscale","cutout","clean-audio","edit-video","add-captions","reframe-video","find-moments","identify-speakers","remove-music","batch"],
  os: ["linux","darwin","win32","other"],
  surface: ["cli","stdio"],
  agent: ["terminal","claude-code","claude","codex","cursor","gemini","vscode","windsurf","openclaw","t3","other"],
});
const labels = LOCAL_EVENT_LABELS;
const limits = {hits:1000, attempts:1000, bytes:2**32, download_ms:86400000, ms:86400000};

// return_band is optional: packages up to 0.5.2 send the 11 keys without it.
export const LOCAL_EVENT_MAX_BYTES = 768;
export const RETURN_BANDS = ["first","same_day","week","month","later","unknown"];
// Optional fixed labels from newer packages: why a failed run failed, and why
// a model download fell back to another path (src/telemetry/fallback.js).
// Cohort labels from newer packages (packages/tooldrawer/src/core/diagnostics.mjs):
// CPU architecture, and on a failed run the step it failed in.
export const LOCAL_ARCHES = ["x64", "arm64", "other"];
const optional = {return_band: RETURN_BANDS, err_code: ERROR_CODES, fallback_reason: FALLBACK_REASONS,
  model_variant: MODEL_VARIANTS, arch: LOCAL_ARCHES, stage: ERROR_STAGES};
// Node and OS major versions, as small integers.
const optionalNumbers = {node_major: 999, os_major: 999};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// Which model and library ran (packages/tooldrawer/src/core/model-identity.mjs):
// the website's labels for the shared manifest, plus the package's own models
// and libraries. tests/local-events.test.mjs checks that every label the
// package can send is listed. A label-shaped value from a newer package that is
// not listed yet is stored as "other", so the row still counts.
export const LOCAL_MODEL_REVS = Object.freeze([...new Set([...MODEL_REV_LABELS,
  "super-resolution-10-395472c", "rnnoise-weights-2025-1-5"])]);
export const LOCAL_RUNTIMES = Object.freeze([...new Set([...RUNTIMES, "ort-node-1-24-3", "ort-node-1-31-1"])]);
const LABEL = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const identity = {model_rev: LOCAL_MODEL_REVS, runtime: LOCAL_RUNTIMES};

export function validLocalEvent(row) {
  if (!row || typeof row !== "object" || Array.isArray(row)) return false;
  let extra = 0;
  for (const [k, values] of Object.entries(optional)) {
    if (!Object.hasOwn(row, k)) continue;
    if (!values.includes(row[k])) return false;
    extra++;
  }
  for (const k of Object.keys(identity)) {
    if (!Object.hasOwn(row, k)) continue;
    if (typeof row[k] !== "string" || !LABEL.test(row[k])) return false;
    extra++;
  }
  for (const [k, max] of Object.entries(optionalNumbers)) {
    if (!Object.hasOwn(row, k)) continue;
    if (!Number.isSafeInteger(row[k]) || row[k] < 0 || row[k] > max) return false;
    extra++;
  }
  // One random ID per package process groups its rows. A UUID v4, nothing else.
  if (Object.hasOwn(row, "process")) {
    if (typeof row.process !== "string" || !UUID.test(row.process)) return false;
    extra++;
  }
  if ((Object.hasOwn(row, "err_code") || Object.hasOwn(row, "stage")) && row.ok !== false) return false;
  return Object.keys(row).length === 11 + extra &&
    typeof row.ok === "boolean" && typeof row.version === "string" &&
    /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(row.version) &&
    Object.entries(labels).every(([k, values]) => values.includes(row[k])) &&
    Object.entries(limits).every(([k, max]) => Number.isSafeInteger(row[k]) && row[k]>=0 && row[k]<=max);
}

export async function localEvents(request, env, ctx) {
  const reply = status => new Response(null, {status, headers: limitHeaders(status, {"Cache-Control":"no-store"})});
  if (env.APP_METRICS !== "on" || !env.POSTHOG_PROJECT_TOKEN) return reply(404);
  if (request.method !== "POST" || request.headers.has("origin") ||
      request.headers.get("content-type") !== "application/json") return reply(403);
  const declared = request.headers.get("content-length");
  // Packages up to 0.6 send at most 512 bytes; cohort labels add about 120.
  if (declared === null || declared === "0" || contentLengthExceeds(declared, LOCAL_EVENT_MAX_BYTES) || !request.body) return reply(413);
  const refused = await limited(env.EVENT_LIMIT || env.EVENT_IP_LIMIT, "cli:" + connectingIp(request));
  if (refused) return reply(refused);
  const raw = await readCapped(request, LOCAL_EVENT_MAX_BYTES);
  if (raw === null) return reply(413);
  let row;
  try { row = JSON.parse(new TextDecoder().decode(raw)); } catch { row = null; }
  if (!validLocalEvent(row)) return reply(400);
  for (const [k, known] of Object.entries(identity)) if (Object.hasOwn(row, k) && !known.includes(row[k])) row[k] = "other";
  // A QA run id belongs only on probe traffic and only in the strict format.
  const runHeader = request.headers.get("X-ToolDrawer-QA-Run");
  if (runHeader !== null && (!env.PROBE || !validQaRun(runHeader))) return reply(400);
  // Smoke checks send nothing. An audit run (a QA runner's CLI) is kept, marked
  // like other audit rows (release "local", audit_release, qa_run), so it stays
  // out of adoption counts but a QA run can still find its own rows.
  if (env.PROBE !== "smoke" && env.RELEASE_SHA && env.RELEASE_SHA !== "local") {
    const audit = env.PROBE === "audit";
    const run = auditRun(env);
    const properties = {...row, release:audit ? "local" : env.RELEASE_SHA,
      ...(audit ? {audit_release:env.RELEASE_SHA} : {}), ...(run ? {qa_run:run} : {}),
      distinct_id:crypto.randomUUID(), $geoip_disable:true, $process_person_profile:false};
    ctx.waitUntil(deliverPostHogRaw(env, JSON.stringify({api_key:env.POSTHOG_PROJECT_TOKEN,
      batch:[{event:"tooldrawer_local_run", properties}]})));
  }
  return reply(204);
}
