import { intentCategories } from "../tools/intent-category.js";
// Bounded Cloudflare dimensions and optional delivery to independent sinks.
import { TOOLS_CATALOG } from "./catalog.js";

const live = TOOLS_CATALOG.filter((t) => t.status === "live");
const ids = new Set(["home", ...live.map((t) => t.id)]);
const methods = new Set([
  "initialize",
  "tools/list",
  "tools/call",
  "resources/list",
  "resources/read",
  "resources/templates/list",
  "ping",
  "notifications/initialized",
  "parse_error",
]);
const clients = ["claude", "openai", "grok", "cursor", "codex", "other"];
export function clientFamily(name) {
  if (typeof name !== "string") return "other";
  const n = name.toLowerCase();
  return clients.find((c) => n.includes(c)) || (n.includes("chatgpt") ? "openai" : "other");
}

const results = new WeakMap();
export function tagReply(response, result, code, reason) {
  const data = result?.structuredContent;
  const outcome = code
    ? String(code)
    : result?.isError
      ? "error"
      : ["soon", "not_found"].includes(data?.status)
        ? data.status
        : data?.readyNow
          ? data.readyNow.length
            ? "matches"
            : "no_matches"
          : result?._meta?.ui
            ? "panel_offered"
            : "ok";
  results.set(response, [outcome, data?.readyNow?.length || 0, data?.readyNow?.[0]?.id, reason]);
  return response;
}

export function rpcSummary(msg, response) {
  const method = methods.has(msg?.method) ? msg.method : "other";
  const call = method === "tools/call" && msg.params;
  const name = call?.name;
  const args = call?.arguments;
  const mode = !call
    ? "none"
    : name === "find_tool"
      ? typeof args?.query === "string" && args.query.trim()
        ? "search"
        : "browse"
      : name === "open_tool"
        ? "open"
        : "direct";
  const id =
    mode === "open" && typeof args?.tool_id === "string"
      ? args.tool_id.trim().toLowerCase()
      : mode === "direct"
        ? live.find((t) => t.mcpToolName === name)?.id
        : undefined;
  const [outcome, count, first, reason] = results.get(response) || [
    response?.status === 202 ? "notification" : "exception",
    0,
  ];
  const shape =
    !call || mode === "search" || mode === "browse"
      ? "none"
      : typeof args?.youtube_url === "string"
        ? "video"
        : typeof args?.text === "string"
          ? "prefill"
          : "launch";
  return {
    method,
    reason: ["unsupported_key", "unavailable", "unknown_tool"].includes(reason) ? reason : undefined,
    mode: outcome === "-32602" ? "rejected" : mode,
    tool: ids.has(id) ? id : "none",
    outcome,
    count,
    first: ids.has(first) ? first : "none",
    shape: outcome === "-32602" ? "none" : shape,
  };
}

export function observeRpc(env, request, msg, response, elapsed, hostHint, batch = false) {
  if (env?.MCP_METRICS !== "on" || env.PROBE === "smoke") return;
  try {
    const { method, mode, tool, outcome, count, first, shape } = rpcSummary(msg, response);
    const reported = method === "initialize" ? clientFamily(msg.params?.clientInfo?.name) : "other";
    const host = reported === "other" ? hostHint || "other" : reported;
    const edition = new URL(request.url).pathname === "/mcp/claude" ? "focused" : "full";
    env.MCP_USAGE?.writeDataPoint({
      indexes: [edition],
      blobs: [
        method,
        mode,
        tool,
        outcome,
        host,
        reported !== "other" ? "reported" : hostHint ? "hint" : "unknown",
        shape,
        first,
        env.PROBE === "audit" ? "audit-" + (env.RELEASE_SHA || "local") : env.RELEASE_SHA || "local",
        batch ? "batch" : "single",
      ],
      doubles: [elapsed, count, response?.status || 500],
    });
  } catch {
    /* Measurements must never break protocol delivery. */
  }
}

// Only allow documented discovery routes, never the raw request path or query.
const discoveryRoutes = new Map([
  ["/.well-known/agent-skills/index.json", "agent_skills_index"],
  ["/.well-known/agent-skills/tooldrawer/SKILL.md", "agent_skill"],
  ["/robots.txt", "robots"],
  ["/sitemap.xml", "sitemap"],
  ["/tools.json", "catalog"],
  ["/llms.txt", "index"],
  ["/llms-full.txt", "reference"],
  ["/.well-known/ai-catalog.json", "ai_catalog"],
  ["/mcp/server-card", "server_card"],
]);
export function observeDiscovery(env, path, method, host, tool) {
  if (env?.MCP_METRICS !== "on" || env.PROBE === "smoke") return;
  const kind = tool ? "markdown" : discoveryRoutes.get(path);
  if (!kind) return;
  try {
    env.MCP_USAGE?.writeDataPoint({
      indexes: ["public"],
      blobs: [
        "discovery",
        kind,
        ids.has(tool) ? tool : "none",
        "requested",
        host || "other",
        host ? "hint" : "unknown",
        "none",
        "none",
        env.PROBE === "audit" ? "audit-" + (env.RELEASE_SHA || "local") : env.RELEASE_SHA || "local",
        method,
      ],
      doubles: [0, 0, 0],
    });
  } catch {
    /* Never delay or block the document. */
  }
}

const actions = {
  quality: ["checked"],
  feedback: ["helpful", "unhelpful"],
  artifact: ["restored"],
  page_viewed: ["home", "app", "panel"],
  action_taken: [
    "tour_skip",
    "tool_card",
    "setup",
    "copied",
    "copy_failed",
    "switch",
    "search_empty",
    "search_hit",
    "sample",
    "cache_clear", "cache_failed", "favorite", "unfavorite", "recent_clear",
    "tour_start", "tour_replay", "setup_host", "install_open", "library_filter",
    "tab_request", "tab_denied", "tab_missing_audio", "tab_started", "tab_failed",
    "mic_request", "mic_started", "mic_denied", "mic_unavailable", "mic_timeout", "picker_cancel",
  ],
  host: [
    "connected",
    "failed",
    "input",
    "result",
    "cancel",
    "closed",
    "context_sent",
    "context_failed",
    "launch_failed",
    "busy",
    "stale",
    "unchanged",
    "linked",
  ],
  tool_opened: ["route", "switch", "host", "library"],
  run_started: ["sample", "file", "mic", "tab", "script", "step", "paste", "captions"],
  run_finished: ["ready", "empty", "cancelled", "failed", "timeout", "blocked", "step_complete"],
  export: [
    "requested",
    "browser_started",
    "host_confirmed",
    "unconfirmed",
    "declined",
    "failed",
    "timeout",
    "unsupported",
  ],
  playback: ["started", "blocked", "paused", "resumed", "replayed", "seek", "speed", "ended"],
  issue: [
    "script",
    "promise",
    "recording_interrupted",
    "decode",
    "runtime",
    "lookup",
    "permission",
    "worker",
    "network",
  ],
};
const options = {
  intent: intentCategories,
  check: [
    "expression_frames", "sticker_output", "form_destinations", "handwriting_lines", "product_regions", "note_groups",
    "extract_pages", "redact_text_auto", "redact_auto", "redact_export_fixes", "sheet_rows", "receipt_rows", "sheet_fixes",
    "speech_word_times", "speaker_turn_times", "speaker_word_coverage", "clip_passage_times", "sound_label_frames",
    "subtitle_cue_translations", "audio_edit_first_preview", "ocr_pages_without_words", "face_photos_without_detection",
    "face_photos_export_unmasked", "face_photos_masks_adjusted", "contacts_merge_suggested", "receipts_unmatched_rows",
    "private_copy_names", "estimate_lines", "estimate_related", "audiobook_chapters", "queue_sections", "ticket_steps",
    "feedback_themes", "search_words", "search_related", "clean_audio_output", "clip_words", "caption_rows",
    "trace_blank_outline", "erase_unchanged_selection", "upscale_invalid_detail", "attention_flat_map", "grab_empty_mask",
    "board_default_corners", "charts_pages_without_figures", "takes_without_markers", "thread_excerpts", "compare_changes",
    "client_name_flags", "ocr_pages", "cutout_images",
  ],
  error: ["no_captions", "lookup_blocked", "busy", "video_unavailable", "other", "bad_json"],
  experiment: ["voice_startup"],
  variant: ["control", "treatment"],
  return_band: ["first", "same_day", "week", "month", "later", "unknown"],
  layout: ["receipts", "table"],
  target: ["claude", "chatgpt", "agents", "code", "mcp", "cursor", "vscode", "lmstudio", "claude-code", "codex", "gemini", "prompt", "snippet", "result", "favorites", "recent", "all"],
  browser: ["chrome", "safari", "firefox", "edge", "other"],
  platform: ["mac", "windows", "ios", "android", "linux", "other"],
  surface: ["web", "panel"],
  edition: ["full", "focused"],
  client: clients,
  model: ["auto", "fast", "small", "quick", "recording", "cached", "moonshine", "other"],
  requested: ["auto", "fast", "small", "quick", "recording"],
  execution: ["main", "worker", "bridge", "unknown"],
  player: ["media", "stream", "web_audio"],
  backend: ["webgpu", "wasm", "other"],
  stage: ["load", "read", "decode", "infer", "output", "work"],
  problem: ["compile", "abort", "quota", "security", "timeout", "network", "unknown", "encoding", "permission"],
  format: ["audio", "video", "image", "text", "application", "other"],
};
const binary = new Set([
  "save_only", "hidden", "edited", "regenerated", "retry", "silent", "mirror_fallback",
  "gpu",
  "fallback",
  "worker",
  "isolated",
  "cache",
  "share",
  "download",
  "touch",
  "warm",
  "sample",
  "saveData",
]);
const numeric = {
  items: 1000000, issues: 1000000, rank: 1000, words: 1000000, cues: 1000000, status: 599,
  heap_pct: 100, long_tasks: 100, blocked_ms: 600000, read_ms: 86400000, decode_ms: 86400000,
  import_ms: 86400000, init_ms: 86400000, load_ms: 86400000, download_ms: 86400000, verify_ms: 86400000, encode_ms: 86400000, transfer_kb: 10000000, threads: 64,
  ms: 86400000,
  compute_ms: 86400000,
  first_ms: 86400000,
  audio_s: 86400,
  processed_s: 86400,
  chunks: 10000,
  empty: 10000,
  reused: 10000,
  mb: 10000,
  cores: 16,
  ram: 16,
  width: 12,
  bytes_mb: 1024,
  major: 9999,
  files: 1000,
  matches: 1000,
  processed_ms: 86400000,
  rate_pct: 200,
  mount_ms: 86400000, ttfb_ms: 86400000,
  missing_events: 10000, stalls: 10000, stall_ms: 86400000,
};
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

export const eventSchema = {actions, options, binary, numeric};

export function validEvent(e) {
  if (
    !e ||
    typeof e !== "object" ||
    typeof e.event !== "string" ||
    !Object.hasOwn(actions, e.event) ||
    !actions[e.event].includes(e.action) ||
    !ids.has(e.tool) ||
    !e.surface ||
    !e.edition ||
    !e.visit ||
    !e.id ||
    (e.event === "quality" && (!e.check || e.items == null || e.issues == null)) ||
    ((e.event.startsWith("run_") || ["feedback","quality","artifact"].includes(e.event)) && !e.run) ||
    // A late opt-in links its first Voice run to an earlier panel result.
    (e.event === "host" && e.action === "linked" &&
      (e.surface !== "panel" || e.tool !== "voice" || !e.call_id || !e.run))
  )
    return false;
  return Object.entries(e).every(([key, value]) => {
    if (["event", "action", "tool"].includes(key)) return true;
    if (key === "call_id" && (e.surface !== "panel" || !["host", "run_started", "run_finished"].includes(e.event))) return false;
    if (["id", "visit", "run", "workflow", "call_id", "retry_of"].includes(key)) return typeof value === "string" && uuid.test(value);
    if (key === "app_build") return typeof value === "string" && /^[a-f0-9]{12}$/.test(value);
    if (binary.has(key)) return typeof value === "boolean";
    if (Object.hasOwn(numeric, key)) return Number.isInteger(value) && value >= 0 && value <= numeric[key];
    return Object.hasOwn(options, key) && options[key].includes(value);
  });
}

function sentry(env, e, release) {
  const dsn = new URL(env.SENTRY_DSN);
  if (
    !/^[a-f0-9]{16,64}$/.test(dsn.username) ||
    !/^o\d+\.ingest(?:\.[a-z]+)?\.sentry\.io$/.test(dsn.hostname) ||
    !/^\/\d+$/.test(dsn.pathname) ||
    dsn.protocol !== "https:" ||
    dsn.password ||
    dsn.port
  )
    return;
  const event_id = e.id.replaceAll("-", "");
  const fingerprint = [e.surface, e.tool, e.event, e.action, e.stage || "none", e.problem || "none"];
  const item = {
    event_id,
    platform: "javascript",
    timestamp: Date.now() / 1000,
    level: "error",
    environment: env.PROBE === "audit" ? "audit" : env.RELEASE_SHA ? "production" : "development",
    release,
    message: fingerprint.join(" / "),
    fingerprint,
    tags: {
      app_build: e.app_build,
      tool: e.tool,
      surface: e.surface,
      stage: e.stage,
      browser: e.browser,
      model: e.model,
      client: e.client,
    },
  };
  return [
    dsn.origin + "/api" + dsn.pathname + "/envelope/",
    [JSON.stringify({ event_id, dsn: dsn.href }), '{"type":"event"}', JSON.stringify(item)].join("\n") + "\n",
  ];
}

async function deliver(service, build, send) {
  try {
    const target = build();
    if (!target) throw Error();
    const [url, body] = target;
    const r = await send(url, {
      method: "POST",
      body,
      headers: { "Content-Type": service === "posthog" ? "application/json" : "application/x-sentry-envelope" },
      // workerd supports manual and follow only. Refuse every redirect via r.ok.
      redirect: "manual",
      signal: AbortSignal.timeout(3500),
    });
    if (!r.ok) console.warn("Telemetry delivery failed", service, r.status);
  } catch (err) {
    console.warn("Telemetry delivery failed", service, err?.name === "TimeoutError" ? "timeout" : "transport");
  }
}

export async function sendPostHog(env, events, send = fetch) {
  if (env.PROBE === "smoke") return;
  if (!env.POSTHOG_PROJECT_TOKEN || !["us", "eu"].includes(env.POSTHOG_REGION)) return;
  return deliver(
    "posthog",
    () => [
      "https://" + env.POSTHOG_REGION + ".i.posthog.com/batch/",
      JSON.stringify({
        api_key: env.POSTHOG_PROJECT_TOKEN,
        batch: events.map(({ event, id, visit, data }) => ({
          event,
          uuid: id,
          properties: {
            ...data,
            release: env.PROBE === "audit" ? "local" : env.RELEASE_SHA || "local",
            ...(env.PROBE === "audit" ? { audit_release: env.RELEASE_SHA } : {}),
            schema: 1,
            distinct_id: visit,
            $process_person_profile: false,
            $geoip_disable: true,
          },
        })),
      }),
    ],
    send,
  );
}

export async function forward(env, events, send = fetch) {
  const release = env.RELEASE_SHA || "local";
  const jobs = [];
  jobs.push(
    sendPostHog(
      env,
      events.map(({ event, id, visit, ...data }) => ({ event: "td_" + event, id, visit, data })),
      send,
    ),
  );
  if (env.PROBE !== "smoke" && env.SENTRY_DSN)
    for (const e of events) {
      if (e.event === "issue" || ["failed", "timeout", "blocked"].includes(e.action))
        jobs.push(deliver("sentry", () => sentry(env, e, release), send));
    }
  await Promise.all(jobs);
}

export async function collect(request, env, ctx) {
  const origin = request.headers.get("origin");
  const panel = origin !== new URL(request.url).origin;
  const allowed =
    origin &&
    origin !== "null" &&
    (!panel || (origin.startsWith("https://") && env?.PANEL_ORIGINS?.split(",").includes(origin)));
  const headers = { "Cache-Control": "no-store", Vary: "Origin" };
  const reply = (status) => new Response(null, { status, headers });
  if (env?.APP_METRICS !== "on") return reply(404);
  if (!allowed) return reply(403);
  headers["Access-Control-Allow-Origin"] = origin;
  if (request.method === "OPTIONS") {
    headers["Access-Control-Max-Age"] = "600";
    headers["Access-Control-Allow-Methods"] = "POST";
    headers["Access-Control-Allow-Headers"] = "content-type";
    return reply(204);
  }
  if (request.method !== "POST") return reply(405);
  if (request.headers.get("content-type") !== "application/json") return reply(415);
  if (!env.EVENT_LIMIT && env.RELEASE_SHA) return reply(503);
  if (
    env.EVENT_LIMIT &&
    !(await env.EVENT_LIMIT.limit({ key: request.headers.get("CF-Connecting-IP") || "local" })).success
  )
    return reply(429);
  if (!request.body) return reply(400);
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let text = "",
    bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if ((bytes += value.length) > 8192) {
        void reader.cancel();
        return reply(413);
      }
      text += decoder.decode(value, { stream: true });
    }
    const events = JSON.parse(text + decoder.decode());
    if (!Array.isArray(events) || !events.length || events.length > 8) return reply(400);
    const accepted = events.filter(e => validEvent(e) && (e.surface === "panel") === panel);
    if (!accepted.length) return reply(400);
    headers["Access-Control-Expose-Headers"] = "X-Accepted-Events";
    headers["X-Accepted-Events"] = String(accepted.length);
    ctx.waitUntil(forward(env, accepted));
    return reply(202);
  } catch {
    return reply(400);
  }
}
