import { auditRun, deliverPostHogRaw } from "./observability.js";
import { ERROR_CODES, FALLBACK_REASONS } from "../telemetry/vocab.js";
import { validQaRun } from "../telemetry/qa-run.js";

const labels = {
  tool: ["speak","transcribe","upscale","cutout","clean-audio","ocr","redact","youtube","convert-image","image-info"],
  os: ["linux","darwin","win32","other"],
  surface: ["cli","stdio"],
  agent: ["terminal","claude-code","claude","codex","cursor","gemini","vscode","windsurf","openclaw","t3","other"],
};
const limits = {hits:1000, attempts:1000, bytes:2**32, download_ms:86400000, ms:86400000};

// return_band is optional: packages up to 0.5.2 send the 11 keys without it.
export const RETURN_BANDS = ["first","same_day","week","month","later","unknown"];
// Optional fixed labels from newer packages: why a failed run failed, and why
// a model download fell back to another path (src/telemetry/fallback.js).
const optional = {return_band: RETURN_BANDS, err_code: ERROR_CODES, fallback_reason: FALLBACK_REASONS};

export function validLocalEvent(row) {
  if (!row || typeof row !== "object" || Array.isArray(row)) return false;
  let extra = 0;
  for (const [k, values] of Object.entries(optional)) {
    if (!Object.hasOwn(row, k)) continue;
    if (!values.includes(row[k])) return false;
    extra++;
  }
  if (Object.hasOwn(row, "err_code") && row.ok !== false) return false;
  return Object.keys(row).length === 11 + extra &&
    typeof row.ok === "boolean" && typeof row.version === "string" &&
    /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(row.version) &&
    Object.entries(labels).every(([k, values]) => values.includes(row[k])) &&
    Object.entries(limits).every(([k, max]) => Number.isSafeInteger(row[k]) && row[k]>=0 && row[k]<=max);
}

export async function localEvents(request, env, ctx) {
  const reply = status => new Response(null, {status, headers:{"Cache-Control":"no-store"}});
  if (env.APP_METRICS !== "on" || !env.POSTHOG_PROJECT_TOKEN) return reply(404);
  if (request.method !== "POST" || request.headers.has("origin") ||
      request.headers.get("content-type") !== "application/json") return reply(403);
  const length = Number(request.headers.get("content-length"));
  if (!length || length > 512 || !request.body) return reply(413);
  const limiter = env.EVENT_LIMIT || env.EVENT_IP_LIMIT;
  if (limiter && !(await limiter.limit({key:"cli:" + (request.headers.get("CF-Connecting-IP") || "local")})).success)
    return reply(429);
  const row = await request.json().catch(() => null);
  if (!validLocalEvent(row)) return reply(400);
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
