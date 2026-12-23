// The privacy page says exactly what basic diagnostics send. The lists come
// from the code: every basic event and field in src/telemetry/basic.js, the
// collector schema that enforces them (src/worker/observability.js) and the
// run outcomes it accepts. A field sent but not described fails here, and so
// does a description of something basic diagnostics do not send. The same
// holds for the Basic events and Basic fields lists in docs/telemetry.md.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { BASIC_DATA, BASIC_DEVICE, BASIC_ENTRY, BASIC_ENVELOPE, BASIC_EVENTS, BASIC_FIELDS, BASIC_HOST_ACTIONS, BASIC_LINK } from "../src/telemetry/basic.js";
import { eventSchema, schemaFields } from "../src/worker/observability.js";

const source = readFileSync(new URL("../src/worker/pages.js", import.meta.url), "utf8");
const start = source.indexOf('<h3 id="usage">');
const end = source.indexOf('<h3 id="detailed">');
const basic = source.slice(start, end).replace(/\s+/g, " ");
// The paragraph that lists what is sent, one clause per kind of fact.
const listed = basic.slice(basic.indexOf("<p>Basic diagnostics say"), basic.indexOf("</p>", basic.indexOf("<p>Basic diagnostics say")));

// Words on /privacy that disclose each basic field. Every basic field needs an
// entry, and every entry must be a basic field.
const FIELDS = {
  // Envelope: what every report carries.
  event: "names its event and step", action: "names its event and step", tool: "the tool",
  client: "which chat app family opened the card", surface: "whether it came from the website or a card",
  edition: "whether the full or focused set of tools served it", visit: "random IDs for the visit",
  id: "the page view and the report", view_id: "the page view and the report", seq: "its order",
  elapsed_ms: "the time since the page opened", missing_events: "how many earlier reports were lost",
  basic: "that it is a basic report", debug: "a debug flag",
  // Device.
  app_build: "App build", platform: "platform", device_class: "device type", browser: "browser and major version",
  major: "major version", os_major: "OS major version", host_app: "host app", ram: "rough memory",
  cores: "processor bands", gpu: "GPU", worker: "worker", isolated: "isolation support", touch: "touch",
  width: "screen width band",
  // Runs, models, playback, errors, panels, first value and capabilities.
  run: "when a run starts", stage: "stage timings", problem: "how it ends", backend: "processing backend",
  gpu_vendor: "GPU", execution: "processing backend", player: "playback state",
  ms: "stage timings", load_ms: "load times", load_pct: "model loading steps", first_ms: "first useful result",
  compute_ms: "stage timings", download_ms: "load times", init_ms: "load times", read_ms: "stage timings",
  import_ms: "load times", decode_ms: "stage timings", encode_ms: "stage timings", fetch_ms: "load times",
  verify_ms: "load times", session_ms: "load times", first_infer_ms: "load times", ttfb_ms: "stage timings",
  mount_ms: "card start-up",
  model_id: "model loading steps", cache: "browser cache or the network", transfer: "browser cache or the network",
  asset: "model loading steps", bytes_mb: "size in whole megabytes", mb: "model sizes", attempt: "model loading steps",
  fallback: "processing backend", warm: "model loading steps", compact: "smaller model file was used",
  mirror_fallback: "backup download source", fallback_reason: "fixed reason code for the switch",
  generation_pct: "stage timings", audio_s: "length of the audio", stalls: "pauses and gaps", stall_ms: "pauses and gaps",
  rate_pct: "speed", position_s: "position", direction: "position", jump_s: "position",
  blocked_ms: "page responsiveness", long_tasks: "page responsiveness", heap_pct: "memory", hidden: "page visibility",
  format: "broad type", reused: "stage timings",
  err_name: "error types", err_code: "fixed error code", err_site: "which part of the app’s own code caught the error", status: "status", online: "connection changes",
  mode: "card start-up", handshake_ms: "connection steps", on: "card start-up",
  ttfv_ms: "first useful result", ttfv_stage: "first useful result", input_kind: "how the input arrived",
  setup_ms: "first useful result", gaps: "pauses and gaps", gap_ms: "pauses and gaps", gap_max_ms: "pauses and gaps",
  model_rev: "version of the app’s model file", model_variant: "weight format", runtime: "model library version",
  load: "random ID for each model load",
  elapsed_band: "rough band for how long ago it started",
  wasm_simd: "WebAssembly SIMD", wasm_threads: "threads support", sab: "shared memory",
  persisted: "storage is persistent",
  rec_audio: "recording formats", rec_mp4: "recording formats", rec_webm: "recording formats", canvas_stream: "recording formats",
  gpu_adapter: "GPU adapter", gpu_probe: "GPU adapter", gpu_fallback: "software GPU", gpu_f16: "two GPU features",
  gpu_subgroups: "two GPU features",
  cpu_reason: "why a model ran on the processor",
  // The server's random call ID on a card's run start and finish.
  call_id: "a random ID that ToolDrawer’s server created for the request that opened the card",
  call_link: "whether it carries that ID or why not",
  // How a website visit arrived, on its first page view.
  ref_cat: "how you arrived, as one broad category", via: "that listing’s short name",
};

// Words that disclose each basic event (and the basic host actions).
const EVENTS = {
  page_viewed: "which page or tool opened", tool_opened: "which page or tool opened",
  run_started: "when a run starts", run_finished: "how it ends",
  run_hidden: "still running when the page was hidden or closed", run_closed: "still running when the page was hidden or closed",
  run_interrupted: "the next page load in the same tab found it unfinished",
  voice_load: "model loading steps", model_load: "model loading steps", playback: "playback state",
  export: "save and export outcomes", error: "error types", issue: "error types", lifecycle: "page visibility",
  panel: "card start-up", ttfv: "time to the first useful result", capability: "device capability bands",
  "host:connected": "connection steps", "host:failed": "connection steps", "host:launch_failed": "card start-up",
};
// How a run can end, as the page words it. Derived from the collector schema.
const OUTCOMES = {
  ready: "ready", failed: "failed", timeout: "timed out", blocked: "blocked", cancelled: "cancelled", empty: "empty",
  step_complete: "a finished workflow step",
};

const sentEvents = [...BASIC_EVENTS.filter((e) => e !== "host"), ...BASIC_HOST_ACTIONS.map((a) => "host:" + a)];

test("every basic field sent is described on /privacy", () => {
  assert.ok(start > 0 && end > start, "basic diagnostics section found");
  for (const field of BASIC_FIELDS) {
    const words = FIELDS[field];
    assert.ok(words, `basic field ${field} needs a line on /privacy and an entry here`);
    assert.ok(basic.includes(words), `/privacy does not disclose ${field} ("${words}")`);
  }
});

test("every basic event sent is described on /privacy", () => {
  for (const event of sentEvents) {
    assert.ok(EVENTS[event], `basic event ${event} needs a line on /privacy and an entry here`);
    assert.ok(basic.includes(EVENTS[event]), `/privacy does not disclose ${event} ("${EVENTS[event]}")`);
  }
  for (const action of eventSchema.actions.run_finished) {
    assert.ok(OUTCOMES[action], `run outcome ${action} needs a word on /privacy and an entry here`);
    assert.ok(listed.includes(OUTCOMES[action]), `/privacy does not list the run outcome ${action}`);
  }
});

test("/privacy describes nothing basic diagnostics do not send", () => {
  const fields = new Set(BASIC_FIELDS);
  for (const field of Object.keys(FIELDS)) assert.ok(fields.has(field), `/privacy describes ${field}, which basic diagnostics do not send`);
  for (const event of Object.keys(EVENTS)) assert.ok(sentEvents.includes(event), `/privacy describes ${event}, which is not a basic event`);
  for (const action of Object.keys(OUTCOMES))
    assert.ok(eventSchema.actions.run_finished.includes(action), `/privacy lists ${action}, which is not a run outcome`);
  // The outcome list on the page names nothing more than the schema has.
  const outcomes = listed.match(/how it ends \(([^)]*)\)/)?.[1];
  assert.ok(outcomes, "the run outcome list is on the page");
  const words = outcomes.replace(/\bor\b/g, ",").split(",").map((w) => w.trim()).filter(Boolean);
  assert.deepEqual(words.sort(), Object.values(OUTCOMES).sort());
  // Each clause of the list is backed by a field or event that is sent.
  const phrases = [...Object.values(FIELDS), ...Object.values(EVENTS)];
  const clauses = listed.replace(/<[^>]+>/g, "").split(/; |\. /);
  assert.ok(clauses.length >= 15, "the list splits into clauses");
  for (const clause of clauses) assert.ok(phrases.some((p) => clause.includes(p)), `/privacy describes something no basic field or event backs: "${clause}"`);
});

test("the collector schema enforces the same basic list", () => {
  const kinds = schemaFields();
  for (const field of BASIC_FIELDS) assert.ok(kinds[field], `basic field ${field} is not in the collector schema`);
  for (const event of BASIC_EVENTS) assert.ok(eventSchema.actions[event], `basic event ${event} is not in the collector schema`);
  for (const action of BASIC_HOST_ACTIONS) assert.ok(eventSchema.actions.host.includes(action), action);
  assert.deepEqual([...BASIC_FIELDS].sort(), [...new Set([...BASIC_ENVELOPE, ...BASIC_DEVICE, ...BASIC_DATA, ...BASIC_LINK, ...BASIC_ENTRY])].sort());
});

test("docs/telemetry.md lists exactly the basic events and fields", () => {
  const docs = readFileSync(new URL("../docs/telemetry.md", import.meta.url), "utf8");
  const line = docs.split("\n").find((l) => l.startsWith("Basic events:"));
  assert.ok(line, "Basic events line found");
  const named = [...line.matchAll(/`([a-z0-9_]+)`/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(named)].sort(), [...new Set([...BASIC_EVENTS, ...BASIC_HOST_ACTIONS])].sort());
  const table = docs.slice(docs.indexOf("Basic fields:"), docs.indexOf("Never basic:"));
  const rows = table.split("\n").filter((l) => l.startsWith("| ") && !l.startsWith("| Group") && !l.startsWith("| ---"));
  const fields = rows.flatMap((row) => [...row.split("|")[2].matchAll(/`([a-z0-9_]+)`/g)].map((m) => m[1]))
    // Event names in a row say where a field appears; they are not fields.
    .filter((f) => !BASIC_EVENTS.includes(f) && !f.startsWith("td_"));
  assert.deepEqual([...new Set(fields)].sort(), [...BASIC_FIELDS].sort());
});

test("the privacy page discloses the unfinished-run note in tab storage", () => {
  for (const words of ["still running when the page was hidden or closed", "small note in tab storage",
    "removed when the run ends"])
    assert.ok(basic.includes(words), words);
});

test("the privacy page discloses the server's random call ID on card runs", () => {
  for (const w of ["a random ID that ToolDrawer’s server created for the request that opened the card",
    "When a card’s run starts and ends", "holds no text, account or personal details",
    "kept only in the card’s memory", "never sent when basic diagnostics are off"])
    assert.ok(basic.includes(w), `/privacy does not disclose call_id ("${w}")`);
});

test("the MCP disclosure agrees with basic card reporting and covers argument metadata", () => {
  const start = source.indexOf("<summary>3. Remote MCP requests</summary>");
  assert.ok(start > 0);
  const section = source.slice(start, source.indexOf("</details>", start)).replace(/\s+/g, " ");
  assert.match(section, /argument names and types/);
  assert.match(section, /length ranges/);
  assert.match(section, /Basic diagnostics are on by default/);
  assert.match(section, /random call ID/);
  assert.doesNotMatch(section, /If you opt in inside a panel|before opting in/);
});

test("the privacy page keeps its never-sent list", () => {
  for (const words of ["your text", "audio", "file contents", "filenames", "links", "search words", "error messages",
    "which buttons or controls you use", "voice choices", "the chat app’s own request IDs"])
    assert.ok(basic.includes(words), words);
});

test("the privacy page discloses server failure records, their Sentry copy and the Worker's own log lines", () => {
  const i = source.indexOf("<summary>8. Infrastructure</summary>");
  assert.ok(i > 0, "infrastructure section found");
  const infra = source.slice(i, source.indexOf("</details>", i + 1)).replace(/\s+/g, " ");
  for (const words of ["MCP request fails on the server", "sends that category to Sentry", "failed report deliveries",
    "server’s own log lines", "never include the address, query, request content or error message"])
    assert.ok(infra.includes(words), words);
});
