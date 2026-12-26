import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildReport, errorEntries, formatEntry, formatError, formatModelLoad, headerLines, modelLoads, recentEntries, sinceClear,
} from "../src/ui/diagnostics-view.js";
import { CONTROL_SET } from "../src/telemetry/controls/index.js";

// Synthetic log only: fictional values, no real people, files or messages.
const summary = {
  visit: "1a2b3c4d", view: "5e6f7a8b", app_build: "0f1e2d3", host_app: "claude_ios", platform: "ios",
  browser: "safari", os_major: 18, backend: "webgpu", gpu_vendor: "apple", reporting: "basic", debug: false,
};

const RUN = "0b8f1c2e-4d5a-4f6b-9c7d-8e9fa0b1c2d3";
const log = [
  { t: 100, event: "panel", action: "mount", fields: { mode: "full", host_app: "claude_ios" }, sent: true },
  { t: 200, event: "model_load", action: "start", fields: { model_id: "kokoro", backend: "webgpu", attempt: 1, ms: 0 }, sent: true },
  { t: 1012, event: "model_load", action: "fetch_done", fields: { model_id: "kokoro", backend: "webgpu", attempt: 1, ms: 812, fetch_ms: 812 }, sent: true },
  { t: 1052, event: "model_load", action: "verify_done", fields: { model_id: "kokoro", backend: "webgpu", attempt: 1, ms: 40 }, sent: true },
  { t: 1060, event: "model_load", action: "failed", fields: { model_id: "kokoro", backend: "webgpu", attempt: 1, ms: 8, load_ms: 860, err_code: "offline", err_name: "TypeError" }, sent: true },
  { t: 1061, event: "error", action: "model_fetch", fields: {
    err_name: "TypeError", err_code: "offline", status: 0, model_id: "kokoro", backend: "webgpu", attempt: 1, online: false, run: RUN,
    err_msg: "Failed to fetch",
  }, sent: true },
  { t: 2000, event: "model_load", action: "start", fields: { model_id: "kokoro", backend: "wasm", attempt: 2, ms: 0 }, sent: false },
  { t: 2100, event: "model_load", action: "cache_hit", fields: { model_id: "kokoro", backend: "wasm", attempt: 2, ms: 100, cache: true }, sent: false },
  { t: 4100, event: "model_load", action: "ready", fields: { model_id: "kokoro", backend: "wasm", attempt: 2, ms: 2000, load_ms: 2100, cache: true }, sent: false },
  { t: 4500, event: "model_load", action: "first_infer", fields: { model_id: "kokoro", backend: "wasm", attempt: 2, ms: 400 }, sent: false },
  { t: 5000, event: "control", action: "voice.play", fields: { tool: "voice", run: RUN }, sent: false },
];

test("the header names build, host, OS, browser, backend, GPU, reporting, debug and short IDs", () => {
  assert.deepEqual(headerLines(summary), [
    "Build 0f1e2d3 · claude_ios · ios 18 · safari · webgpu (apple GPU)",
    "Reporting basic · debug off · visit 1a2b3c4d · view 5e6f7a8b",
  ]);
  assert.deepEqual(headerLines({}), [
    "Build dev · unknown host · unknown OS · unknown browser · no backend yet",
    "Reporting off · debug off · visit none · view none",
  ]);
});

test("errors show stage, name, code, status, model, backend and time", () => {
  const errors = errorEntries(log);
  assert.equal(errors.length, 1);
  assert.deepEqual(formatError(errors[0]), [
    "1.1s · model_fetch · TypeError · offline",
    "status 0 · model kokoro · webgpu · try 1 · offline · sent",
    "message: Failed to fetch",
  ]);
});

test("model loading groups stages per load, with a late first_infer kept on its load", () => {
  const loads = modelLoads(log);
  assert.equal(loads.length, 2);
  assert.deepEqual(formatModelLoad(loads[0]), [
    "0.2s · kokoro · webgpu · try 1 · failed (offline) in 860 ms",
    "start 0 ms > fetch_done 812 ms > verify_done 40 ms > failed 8 ms",
  ]);
  assert.deepEqual(formatModelLoad(loads[1]), [
    "2.0s · kokoro · wasm · try 2 · cached · ready in 2100 ms",
    "start 0 ms > cache_hit 100 ms > ready 2000 ms > first_infer 400 ms",
  ]);
});

test("recent events are newest first, capped at 100, with time offsets and short run IDs", () => {
  const many = Array.from({ length: 150 }, (_, i) => ({ t: i * 10, event: "panel", action: "resize", fields: {}, sent: false }));
  const recent = recentEntries(many);
  assert.equal(recent.length, 100);
  assert.equal(recent[0].t, 1490);
  assert.equal(formatEntry(log[10]), "    5.0s local control voice.play tool=voice run=0b8f1c2e");
});

test("Clear keeps only newer entries, also after the marker leaves the ring", () => {
  const marker = log[5];
  assert.equal(sinceClear(log, marker).length, 5);
  assert.equal(sinceClear(log.slice(7), marker).length, 4);
  assert.equal(sinceClear(log, undefined), log);
});

test("the copied report keeps every section and omits even legacy error messages", () => {
  const canary = "zz-canary-7f3a";
  const dirty = [...log, {
    t: 6000, event: "error", action: "input_read", sent: false, fields: {
      err_name: "NotReadableError", err_code: "unknown", message: "Quindle Meadow rehearsal.wav",
      // A message that slipped past the first scrub: quoted text, a path, a link and an email.
      err_msg: `Could not read "${canary} secret.wav" at /Users/someone/${canary}.wav from https://example.test/${canary} for ${canary}@example.test`,
      tool: "transcribe",
    },
  }, {
    t: 6100, event: "action_taken", action: "copied", sent: false, fields: {
      target: `"${canary}"`, note: `https://example.test/${canary}`, err_msg: "Quindle Meadow <file>",
      msg: "Quindle", stack: "Meadow", err_name: "Quindle Meadow", err_code: "quindle", err_site: "meadow",
    },
  }];
  const text = buildReport(dirty, summary, { now: 6200, wall: Date.UTC(2026, 11, 17, 12, 0, 0) });
  assert.ok(!text.includes(canary), text);
  assert.doesNotMatch(text, /someone|Quindle|Meadow/i);
  assert.ok(!text.includes(RUN), "full run IDs stay out");
  assert.match(text, /^ToolDrawer diagnostics report\nBuild 0f1e2d3 · claude_ios/);
  assert.match(text, /Page opened 2026-12-17T11:59:53Z · now \+6\.2s/);
  assert.match(text, /\nErrors \(2\)\n/);
  assert.match(text, /input_read · NotReadableError · unknown/);
  assert.doesNotMatch(text, /message:|err_msg|Could not read|Failed to fetch/);
  assert.match(text, /\nModel loading \(2\)\n/);
  assert.match(text, /\nRecent events, newest first \(13\)\n/);
  const lines = text.split("\n");
  assert.ok(lines.indexOf("Recent events, newest first (13)") < lines.findIndex(l => l.includes("voice.play")));
});

test("an empty log still produces a readable report", () => {
  const text = buildReport([], summary, {});
  assert.match(text, /Errors \(0\)\n  none/);
  assert.match(text, /Model loading \(0\)\n  none/);
});

test("the diagnostics buttons use known control IDs", () => {
  assert.ok(CONTROL_SET.has("diagnostics.copy_report"));
  assert.ok(CONTROL_SET.has("diagnostics.clear"));
});

test("the log shortens workflow and call IDs like run IDs", () => {
  const id = "4d2c9a10-7b3e-4f5a-9c1d-2e6f8a0b4c7d";
  const line = formatEntry({ t: 1000, event: "playback", action: "ended", fields: { tool: "voice", run: id, workflow: id, call_id: id, retry_of: id }, sent: true });
  assert.equal(line, "    1.0s sent  playback ended tool=voice run=4d2c9a10 workflow=4d2c9a10 call_id=4d2c9a10 retry_of=4d2c9a10");
  assert.doesNotMatch(line, /<id>/);
});
