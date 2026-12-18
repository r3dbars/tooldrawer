import { deliverPostHogRaw } from "./observability.js";

const labels = {
  tool: ["speak","transcribe","cutout","clean-audio","ocr","redact","youtube","convert-image","image-info"],
  os: ["linux","darwin","win32","other"],
  surface: ["cli","stdio"],
  agent: ["terminal","claude-code","claude","codex","cursor","gemini","vscode","windsurf","openclaw","t3","other"],
};
const limits = {hits:1000, attempts:1000, bytes:2**32, download_ms:86400000, ms:86400000};

export function validLocalEvent(row) {
  return row && typeof row === "object" && Object.keys(row).length === 11 &&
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
  if (!env.PROBE && env.RELEASE_SHA && env.RELEASE_SHA !== "local") {
    const properties = {...row, release:env.RELEASE_SHA, distinct_id:crypto.randomUUID(),
      $geoip_disable:true, $process_person_profile:false};
    ctx.waitUntil(deliverPostHogRaw(env, JSON.stringify({api_key:env.POSTHOG_PROJECT_TOKEN,
      batch:[{event:"tooldrawer_local_run", properties}]})));
  }
  return reply(204);
}
