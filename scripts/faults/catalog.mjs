// The fault suite's catalog: template visits, the baseline mix both windows share, and the
// faults, each injected into the current window only. See docs/telemetry.md (Fault suite).
//
// A template is one visit or request, captured once through the real code (capture.mjs). A window
// is a list of [template, weight]: weight copies of the visit, each with its own random IDs, the
// way a week of field traffic repeats the same few paths. Every weight is per seven-day window.

const CLAUDE = { origin: "https://0123456789abcdef0123456789abcdef.claudemcpcontent.com", client: "Claude" };
const CHATGPT = { origin: "https://tooldrawer-app.web-sandbox.oaiusercontent.com", client: "ChatGPT" };

const browser = (id, ua, tool, extra = {}) => ({ id, kind: "browser", ua, tool, ...extra });
export const TEMPLATES = [
  // Healthy traffic.
  browser("web_voice_mac", "chrome_mac", "voice", { gpu: "apple" }),
  browser("web_voice_windows", "chrome_windows", "voice", { gpu: "nvidia" }),
  browser("web_voice_edge", "edge_windows", "voice", { gpu: "intel" }),
  browser("web_voice_iphone", "safari_iphone", "voice"),
  browser("web_voice_android", "chrome_android", "voice"),
  browser("web_voice_firefox", "firefox_linux", "voice"),
  // The voice model's compact copy decodes and verifies: the GPU's FP32 file on a Mac, Q8 on iPhone.
  browser("web_voice_mac_compact", "chrome_mac", "voice", { gpu: "apple", model: { kind: "compact" } }),
  browser("web_voice_iphone_compact", "safari_iphone", "voice", { model: { kind: "compact" } }),
  browser("web_transcribe_windows", "chrome_windows", "transcribe", { gpu: "nvidia" }),
  browser("web_transcribe_linux", "firefox_linux", "transcribe"),
  browser("panel_voice_claude", "chrome_mac", "voice", { gpu: "apple", embedded: CLAUDE }),
  browser("panel_transcribe_chatgpt", "chrome_windows", "transcribe", { gpu: "nvidia", embedded: CHATGPT }),
  { id: "cli_speak_terminal", kind: "cli", cli: "ok", tool: "speak" },
  { id: "cli_transcribe_stdio", kind: "cli", cli: "ok", tool: "transcribe", client: "claude-code" },
  { id: "mcp_find_claude", kind: "mcp", call: "find" },
  { id: "mcp_read_claude", kind: "mcp", call: "read_claude" },
  { id: "mcp_read_openai", kind: "mcp", call: "read_openai" },
];

const variant = (base, id, extra) => ({ ...TEMPLATES.find(t => t.id === base), id, ...extra });

// Fault visits: a healthy template with one thing broken.
export const FAULT_TEMPLATES = [
  ...["web_voice_mac", "web_voice_windows", "web_voice_edge", "web_voice_iphone", "web_voice_android", "web_voice_firefox", "panel_voice_claude"]
    .map(b => variant(b, b + "__mirror_404", { model: { kind: "mirror", fault: "http_404" } })),
  ...["web_voice_mac", "web_voice_iphone", "web_transcribe_windows", "web_transcribe_linux", "panel_voice_claude", "panel_transcribe_chatgpt"]
    .map(b => variant(b, b + "__mirror_503", { model: { kind: "mirror", fault: "http_503" } })),
  variant("web_voice_android", "web_voice_android__mirror_timeout", { model: { kind: "mirror", fault: "timeout" } }),
  ...["web_transcribe_windows", "web_transcribe_linux", "panel_transcribe_chatgpt"]
    .map(b => variant(b, b + "__mirror_bad_bytes", { model: { kind: "mirror", fault: "bad_bytes" } })),
  variant("web_transcribe_linux", "web_transcribe_linux__offline", { model: { kind: "every_host", fault: "offline" } }),
  variant("web_voice_mac", "web_voice_mac__offline", { model: { kind: "every_host", fault: "offline" } }),
  variant("web_voice_iphone", "web_voice_iphone__integrity", { model: { kind: "every_host", fault: "bad_bytes" } }),
  // The Q8 compact copy decodes to bytes that fail the pinned hash; the original Q8 file serves.
  variant("web_voice_iphone_compact", "web_voice_iphone__compact_hash", { model: { kind: "compact", fault: "hash" } }),
  variant("web_voice_android", "web_voice_android__compact_hash", { model: { kind: "compact", fault: "hash" } }),
  // Compute.
  variant("web_voice_edge", "web_voice_edge__no_webgpu", { gpu: undefined }),
  variant("web_voice_edge", "web_voice_edge__device_lost", { model: { kind: "gpu_error", error: "device_lost" } }),
  variant("web_voice_windows", "web_voice_windows__gpu_oom", { model: { kind: "gpu_error", error: "gpu_oom" } }),
  variant("panel_transcribe_chatgpt", "panel_transcribe_chatgpt__wasm_csp", { model: { kind: "error", error: "wasm_csp" } }),
  variant("web_voice_iphone", "web_voice_iphone__wasm_memory", { model: { kind: "error", error: "wasm_memory" } }),
  variant("web_voice_android", "web_voice_android__crash", { model: { kind: "crash" } }),
  // The tab dies mid-load; the next load in the tab reports it.
  variant("web_voice_iphone", "web_voice_iphone__killed", { model: { kind: "hang" }, die: true }),
  // Storage.
  variant("web_voice_iphone", "web_voice_iphone__quota", { model: { kind: "cache", cache: "quota" } }),
  variant("web_voice_firefox", "web_voice_firefox__no_cache", { model: { kind: "cache", cache: "unavailable" } }),
  // Input and host.
  variant("web_transcribe_linux", "web_transcribe_linux__codec", { program: "decode_fail" }),
  variant("panel_voice_claude", "panel_voice_claude__handshake", { handshake: "fail" }),
  variant("panel_voice_claude", "panel_voice_claude__no_context", { program: "context_refused" }),
  // Server.
  { id: "route_throws", kind: "route", route: "throw" },
  { id: "route_503", kind: "route", route: "status", status: 503 },
  { id: "route_502", kind: "route", route: "status", status: 502 },
  { id: "posthog_down", kind: "delivery", dest: "posthog", via: "web_voice_mac" },
  { id: "sentry_down", kind: "delivery", dest: "sentry", via: "web_voice_mac__offline" },
  // Local package.
  { id: "cli_speak_terminal__network_down", kind: "cli", cli: "network_down", tool: "speak" },
  { id: "cli_transcribe_stdio__cache_unusable", kind: "cli", cli: "cache_unusable", tool: "transcribe", client: "claude-code" },
  // MCP.
  { id: "mcp_bad_openai", kind: "mcp", call: "bad_openai" },
  { id: "mcp_thrown_claude", kind: "rpc_thrown", call: "read_claude" },
  { id: "mcp_prompts_claude", kind: "mcp", call: "prompts_claude" },
];
export const ALL_TEMPLATES = [...TEMPLATES, ...FAULT_TEMPLATES];
export const template = id => ALL_TEMPLATES.find(t => t.id === id);

// Both windows: the healthy mix plus a little background trouble that does not change between
// windows, so a cause must rise above it. Weights are visits per seven days.
export const BASELINE = [
  ["web_voice_mac", 500], ["web_voice_windows", 200], ["web_voice_edge", 250], ["web_voice_iphone", 400],
  ["web_voice_android", 250], ["web_voice_firefox", 150], ["web_transcribe_windows", 300], ["web_transcribe_linux", 150],
  ["panel_voice_claude", 300], ["panel_transcribe_chatgpt", 250], ["web_voice_mac_compact", 150], ["web_voice_iphone_compact", 150],
  ["cli_speak_terminal", 300], ["cli_transcribe_stdio", 300],
  ["mcp_find_claude", 1500], ["mcp_read_claude", 1000], ["mcp_read_openai", 1000],
  // Background: a few failed downloads, failed handshakes, upstream 502s and rejected calls.
  ["web_voice_mac__offline", 4], ["panel_voice_claude__handshake", 2], ["route_502", 3], ["mcp_bad_openai", 3],
];

// Each fault: what is injected (templates and weights added to the current window), how, and what
// the loop must name. `cohort` lists the dimensions that define who was hit; the named cohort may
// add others only when every injected visit carries them (checked by the suite). `method`: real
// (the emitting code runs, inputs faked at the browser, network or binding boundary) or builder
// (the Worker's own row builder, called with the arguments the code path passes).
export const FAULTS = [
  { fault: "mirror_http_4xx", stage: "model_fetch", cohort: { tool: "voice", model: "kokoro" }, method: "real",
    path: "src/tools/delivery.js: the mirror answers 404 for the Kokoro file; the backup host serves it",
    inject: ["web_voice_mac", "web_voice_windows", "web_voice_edge", "web_voice_iphone", "web_voice_android", "web_voice_firefox", "panel_voice_claude"]
      .map(b => [b + "__mirror_404", 20]) },
  { fault: "mirror_http_5xx", stage: "model_fetch", cohort: {}, method: "real",
    path: "src/tools/delivery.js: the mirror answers 503 for every model; the backup host serves them",
    inject: [["web_voice_mac__mirror_503", 30], ["web_voice_iphone__mirror_503", 25], ["web_transcribe_windows__mirror_503", 20],
      ["web_transcribe_linux__mirror_503", 10], ["panel_voice_claude__mirror_503", 20], ["panel_transcribe_chatgpt__mirror_503", 15]] },
  { fault: "mirror_timeout", stage: "model_fetch", cohort: { platform: "android" }, method: "real",
    path: "src/tools/delivery.js: the mirror times out (TimeoutError) on Android; the backup host serves the file",
    inject: [["web_voice_android__mirror_timeout", 50]] },
  { fault: "mirror_bad_bytes", stage: "model_verify", cohort: { tool: "transcribe", model: "moonshine" }, method: "real",
    path: "src/tools/delivery.js: the mirror serves bytes that fail the pinned hash; the backup host serves verified bytes",
    inject: [["web_transcribe_windows__mirror_bad_bytes", 30], ["web_transcribe_linux__mirror_bad_bytes", 15], ["panel_transcribe_chatgpt__mirror_bad_bytes", 25]] },
  { fault: "model_download_failed", stage: "model_fetch", cohort: { browser: "firefox", tool: "transcribe" }, method: "real",
    path: "src/tools/delivery.js: every host fails with TypeError Failed to fetch (a blocked network on one browser)",
    inject: [["web_transcribe_linux__offline", 40]] },
  { fault: "compact_file_rejected", stage: "model_verify", cohort: { model_variant: "q8" }, method: "real",
    path: "src/tools/delivery.js expand: the Q8 compact copy decodes to bytes that fail the pinned hash; the original Q8 file serves the load",
    inject: [["web_voice_iphone__compact_hash", 40], ["web_voice_android__compact_hash", 30]] },
  { fault: "download_integrity_failed", stage: "model_verify", cohort: { device_class: "iphone" }, method: "real",
    path: "src/tools/delivery.js: every host serves bytes that fail verification; the load fails with hash_mismatch",
    inject: [["web_voice_iphone__integrity", 40]] },
  { fault: "webgpu_unavailable", stage: "model_session", cohort: { browser: "edge" }, method: "real",
    path: "src/tools/engine.js voice backend choice: navigator.gpu is missing on one browser",
    inject: [["web_voice_edge__no_webgpu", 120]] },
  { fault: "webgpu_device_lost", stage: "model_infer", cohort: { gpu_vendor: "intel" }, method: "real",
    path: "src/tools/engine.js: the model worker reports a lost GPU device; the engine retries on the CPU",
    inject: [["web_voice_edge__device_lost", 60]] },
  { fault: "gpu_out_of_memory", stage: "model_session", cohort: { gpu_vendor: "nvidia" }, method: "real",
    path: "src/tools/engine.js: the model worker reports GPUOutOfMemoryError; the engine retries on the CPU",
    inject: [["web_voice_windows__gpu_oom", 50]] },
  { fault: "tab_killed", stage: "load", cohort: { device_class: "iphone" }, method: "real",
    path: "src/ui/metrics.js run markers: the tab dies mid-load without pagehide; the reload reports run_interrupted",
    inject: [["web_voice_iphone__killed", 60]] },
  { fault: "wasm_compile_blocked", stage: "model_session", cohort: { host_app: "chatgpt_web" }, method: "real",
    path: "src/tools/engine.js: the model worker reports CompileError from a content security policy in one chat host",
    inject: [["panel_transcribe_chatgpt__wasm_csp", 50]] },
  { fault: "session_out_of_memory", stage: "model_session", cohort: { device_class: "iphone" }, method: "real",
    path: "src/tools/engine.js: WebAssembly.Memory cannot allocate while creating the session on iPhone",
    inject: [["web_voice_iphone__wasm_memory", 50]] },
  { fault: "storage_quota", stage: "model_cache", cohort: { device_class: "iphone" }, method: "real",
    path: "src/tools/cached-model.js: Cache Storage put throws QuotaExceededError (JavaScript Kokoro worker records)",
    inject: [["web_voice_iphone__quota", 60]] },
  { fault: "model_cache_write_failed", stage: "model_cache", cohort: { browser: "firefox" }, method: "real",
    path: "src/tools/cached-model.js: caches.open throws UnknownError (Cache Storage unavailable)",
    inject: [["web_voice_firefox__no_cache", 50]] },
  { fault: "model_worker_crash", stage: "worker", cohort: { platform: "android" }, method: "real",
    path: "src/tools/engine.js: the model Web Worker fires an error event after it started",
    inject: [["web_voice_android__crash", 50]] },
  { fault: "codec_unsupported", stage: "input_decode", cohort: { browser: "firefox", tool: "transcribe" }, method: "real",
    path: "src/tools/transcribe-chunks.js decodeFailure: decodeAudioData rejects with EncodingError",
    inject: [["web_transcribe_linux__codec", 40]] },
  { fault: "panel_handshake_failed", stage: "panel", cohort: { host_app: "claude_web" }, method: "real",
    path: "src/ui/panel-app.js watchPanel: the host's connect() rejects",
    inject: [["panel_voice_claude__handshake", 60]] },
  { fault: "host_no_model_context", stage: "host", cohort: { host_app: "claude_web" }, method: "real",
    path: "src/ui/host-input.js reportHostError: ui/update-model-context answers -32601 Method not found",
    inject: [["panel_voice_claude__no_context", 60]] },
  { fault: "worker_exception", stage: "server", cohort: {}, method: "real",
    path: "src/worker/index.js: a discovery route's asset fetch throws",
    inject: [["route_throws", 40]] },
  { fault: "worker_5xx", stage: "server", cohort: {}, method: "real",
    path: "src/worker/index.js: a discovery route answers 503",
    inject: [["route_503", 40]] },
  { fault: "posthog_down", stage: "delivery", cohort: {}, method: "real",
    path: "src/worker/observability.js: PostHog answers 503; the minute's failure summary goes to Sentry",
    inject: [["posthog_down", 30]] },
  { fault: "sentry_down", stage: "delivery", cohort: {}, method: "real",
    path: "src/worker/observability.js: Sentry answers 503; the minute's failure summary goes to PostHog",
    inject: [["sentry_down", 30]] },
  { fault: "cli_network_down", stage: "model_fetch", cohort: { surface: "cli", tool: "speak" }, method: "real",
    path: "packages/tooldrawer assets.mjs fetchAsset: every model host refuses the connection (ECONNREFUSED)",
    inject: [["cli_speak_terminal__network_down", 40]] },
  { fault: "cli_cache_unusable", stage: "model_cache", cohort: { client: "claude-code" }, method: "real",
    path: "packages/tooldrawer model-lock.mjs: the cache folder is a file, so creating the lock fails (ENOTDIR)",
    inject: [["cli_transcribe_stdio__cache_unusable", 40]] },
  { fault: "mcp_invalid_params", stage: "mcp", cohort: { client: "openai" }, method: "real",
    path: "src/worker/index.js MCP handler: one client sends read_aloud with a number for text (-32602)",
    inject: [["mcp_bad_openai", 150]] },
  { fault: "mcp_method_not_found", stage: "mcp", cohort: { method: "prompts_list", client: "claude" }, method: "real",
    path: "src/worker/index.js handleRpc: one client calls prompts/list, which the server does not answer (-32601)",
    inject: [["mcp_prompts_claude", 60]] },
  { fault: "mcp_server_error", stage: "mcp", cohort: {}, method: "builder",
    path: "src/worker/observability.js observeRpc with no response, as the MCP handler calls it when a handler throws",
    inject: [["mcp_thrown_claude", 60]] },
];
