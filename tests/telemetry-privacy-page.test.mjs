// The privacy page must describe every field that basic diagnostics send by
// default. Each basic data field maps to the words on /privacy that disclose
// it, so adding a field to src/telemetry/basic.js without updating the page
// fails here.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { BASIC_DATA, BASIC_DEVICE, BASIC_LINK } from "../src/telemetry/basic.js";

const source = readFileSync(new URL("../src/worker/pages.js", import.meta.url), "utf8");
const start = source.indexOf('<h3 id="usage">');
const end = source.indexOf('<h3 id="detailed">');
const basic = source.slice(start, end).replace(/\s+/g, " ");

const DISCLOSED = {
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
  err_name: "error types", err_code: "fixed error code", status: "status", online: "connection changes",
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
};

test("the privacy page discloses every basic data field", () => {
  assert.ok(start > 0 && end > start, "basic diagnostics section found");
  for (const field of BASIC_DATA) {
    const words = DISCLOSED[field];
    assert.ok(words, `basic field ${field} needs a line on /privacy and an entry here`);
    assert.ok(basic.includes(words), `/privacy does not disclose ${field} ("${words}")`);
  }
});

test("the privacy page names every basic device category", () => {
  const words = {
    app_build: "App build", platform: "platform", device_class: "device type", browser: "browser and major version",
    major: "major version", os_major: "OS major version", host_app: "host app", ram: "rough memory",
    cores: "processor bands", gpu: "GPU", worker: "worker", isolated: "isolation support", touch: "touch",
    width: "screen width band",
  };
  for (const field of BASIC_DEVICE) {
    assert.ok(words[field], `basic device field ${field} needs a line on /privacy and an entry here`);
    assert.ok(basic.includes(words[field]), `/privacy does not disclose ${field}`);
  }
});

test("the privacy page discloses the unfinished-run note in tab storage", () => {
  for (const words of ["still running when the page was hidden or closed", "small note in tab storage",
    "removed when the run ends"])
    assert.ok(basic.includes(words), words);
});

test("the privacy page discloses the server's random call ID on card runs", () => {
  const words = {
    call_id: ["a random ID that ToolDrawer’s server created for the request that opened the card",
      "When a card’s run starts and ends", "holds no text, account or personal details",
      "kept only in the card’s memory", "never sent when basic diagnostics are off"],
  };
  for (const field of BASIC_LINK) {
    assert.ok(words[field], `basic link field ${field} needs a line on /privacy and an entry here`);
    for (const w of words[field]) assert.ok(basic.includes(w), `/privacy does not disclose ${field} ("${w}")`);
  }
});

test("the privacy page keeps its never-sent list", () => {
  for (const words of ["your text", "audio", "file contents", "filenames", "links", "search words", "error messages",
    "which buttons or controls you use", "voice choices", "the chat app’s own request IDs"])
    assert.ok(basic.includes(words), words);
});

test("the privacy page discloses server failure records, their Sentry copy and the Worker's own log lines", () => {
  const i = source.indexOf("<h2>8. Infrastructure</h2>");
  assert.ok(i > 0, "infrastructure section found");
  const infra = source.slice(i, source.indexOf("<h2", i + 1)).replace(/\s+/g, " ");
  for (const words of ["MCP request fails on the server", "sends that category to Sentry", "failed report deliveries",
    "server’s own log lines", "never include the address, query, request content or error message"])
    assert.ok(infra.includes(words), words);
});
