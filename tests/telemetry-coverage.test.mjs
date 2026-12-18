// The telemetry coverage judge (scripts/qa/telemetry-coverage.mjs): what counts as a complete
// basic event set for one tool run, and for one CLI command. The browser run itself is
// tests/qa/telemetry-coverage.spec.mjs; this checks the rules it applies.
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { validEvent } from "../src/worker/observability.js";
import { TOOLS_CATALOG } from "../src/worker/catalog.js";
import * as coverage from "../scripts/qa/telemetry-coverage.mjs";
import { CLI_ITEMS, IDENTITY, MODEL_ITEMS, RUN_RESULTS, SUCCESS, WEB_ITEMS, judgeCli, judgeWeb, liveTools, pickTools, usesModel } from "../scripts/qa/telemetry-coverage.mjs";

const visit = randomUUID(), view_id = randomUUID();
let seq = 0;
const ev = (event, action, extra = {}) => ({ event, action, tool: "transcribe", surface: "web", edition: "full", basic: true,
  visit, view_id, id: randomUUID(), seq: ++seq, elapsed_ms: 10 * seq, ...extra });
const transcribe = TOOLS_CATALOG.find(t => t.id === "transcribe");
const youtube = TOOLS_CATALOG.find(t => t.id === "youtube");

function complete() {
  const run = randomUUID(), load = randomUUID();
  const labels = { load, backend: "wasm", model_id: "moonshine", model_rev: "moonshine-tiny-onnx-a6da124", model_variant: "q8",
    runtime: "transformers-4-3-2" };
  return [
    ev("page_viewed", "app"),
    ev("tool_opened", "route"),
    ev("run_started", "sample", { run }),
    ev("model_load", "start", labels),
    ev("model_load", "ready", { ...labels, load_ms: 900 }),
    ev("ttfv", "first_words", { run, load, ttfv_ms: 1200, ttfv_stage: "first_words", input_kind: "sample" }),
    ev("run_finished", "ready", { run, load, ms: 1400, backend: "wasm" }),
  ];
}

test("the synthetic complete set is one the real collector accepts", () => {
  for (const e of complete()) assert.ok(validEvent(structuredClone(e)), e.event + "/" + e.action);
});

test("a complete run has no gaps, and every required item is judged", () => {
  const row = judgeWeb(transcribe, complete());
  assert.deepEqual(row.gaps, []);
  assert.deepEqual(Object.keys(row.items).sort(), [...WEB_ITEMS].sort());
  assert.ok(Object.values(row.items).every(v => v === "ok"));
});

test("each missing piece is its own gap", () => {
  const drop = (pred) => judgeWeb(transcribe, complete().filter(e => !pred(e))).gaps;
  assert.deepEqual(drop(e => e.event === "ttfv"), ["ttfv"]);
  assert.deepEqual(drop(e => e.event === "tool_opened"), ["tool_opened"]);
  assert.deepEqual(drop(e => e.event === "run_finished"), ["run_finished", "outcome"]);
  assert.deepEqual(drop(e => e.event === "model_load" && e.action === "ready"), ["model_load"]);
  assert.deepEqual(drop(e => e.event === "model_load"), MODEL_ITEMS);
  assert.deepEqual(drop(e => e.event === "run_started"), ["run_started", "run_finished", "outcome"]);
});

test("a model field missing on any stage of the load is a gap for that field only", () => {
  for (const field of ["load", "backend", ...IDENTITY]) {
    const events = complete();
    delete events.find(e => e.event === "model_load" && e.action === "start")[field];
    const row = judgeWeb(transcribe, events);
    assert.deepEqual(row.gaps, field === "load" ? ["valid", "load"].filter(g => row.items[g] !== "ok") : [field], field);
    assert.deepEqual(row.detail[field], ["moonshine/start"]);
  }
  // "other" means the client did not know the label: a gap, not a pass.
  const events = complete();
  for (const e of events) if (e.event === "model_load") e.runtime = "other";
  assert.deepEqual(judgeWeb(transcribe, events).gaps, ["runtime"]);
});

test("the outcome is the run_finished result; a failure must name its problem and the sample must succeed", () => {
  assert.deepEqual(SUCCESS, ["ready", "step_complete"]);
  for (const s of SUCCESS) assert.ok(RUN_RESULTS.includes(s));
  const failed = complete();
  failed.find(e => e.event === "run_finished").action = "failed";
  let row = judgeWeb(transcribe, failed);
  assert.equal(row.items.outcome, "invalid");
  assert.deepEqual(row.detail.outcome, ["run_finished/failed"]);
  // A run that never ends is an invalid pairing even when another run ended.
  const extra = [...complete(), ev("run_started", "file", { run: randomUUID() })];
  row = judgeWeb(transcribe, extra);
  assert.equal(row.items.run_finished, "invalid");
  assert.deepEqual(row.detail.run_finished, ["unfinished/file"]);
});

test("events the collector would reject make the set invalid, not quietly trimmed", () => {
  const events = complete();
  events.find(e => e.event === "ttfv").words = 4;
  const row = judgeWeb(transcribe, events);
  assert.equal(row.items.valid, "invalid");
  assert.deepEqual(row.detail.valid, ["ttfv/first_words"]);
});

test("a model load that names another tool is invalid", () => {
  const events = complete();
  for (const e of events) if (e.event === "model_load") e.tool = "voice";
  const row = judgeWeb(transcribe, events);
  assert.equal(row.items.model_load, "invalid");
  assert.deepEqual(row.detail.model_load, ["tool:voice"]);
});

test("model-free tools come from the catalog and skip only the model items", () => {
  assert.deepEqual(liveTools().filter(t => !usesModel(t)).map(t => t.id).sort(), ["clean-contacts", "fill-forms", "youtube"]);
  const events = complete().filter(e => e.event !== "model_load").map(e => ({ ...e, tool: "youtube" }));
  const row = judgeWeb(youtube, events);
  assert.deepEqual(row.gaps, []);
  for (const item of MODEL_ITEMS) assert.equal(row.items[item], "exempt");
});

test("there is no allowlist: a missing identity label is a gap for every model tool and command", () => {
  assert.equal("ALLOWLIST" in coverage, false);
  assert.equal("checkAllowlist" in coverage, false);
  for (const tool of liveTools().filter(usesModel)) {
    for (const item of IDENTITY) {
      const events = complete().map(e => e.event === "model_load" ? { ...e, tool: tool.id, [item]: undefined } : { ...e, tool: tool.id });
      const row = judgeWeb(tool, events);
      assert.equal(row.items[item], "missing", tool.id + "/" + item);
      assert.ok(row.gaps.includes(item), tool.id + "/" + item);
      assert.equal(judgeWeb(tool, events.map(e => e.event === "model_load" ? { ...e, [item]: "other" } : e)).items[item], "missing");
    }
  }
  const cli = { tool: "clean-audio", version: "0.6.0", surface: "cli", agent: "terminal", os: "darwin", hits: 0, attempts: 0, bytes: 0,
    download_ms: 0, ok: true, ms: 900, model_rev: "rnnoise-weights-2025-1-5", model_variant: "bundled", runtime: "rnnoise-2025-1-5" };
  assert.deepEqual(judgeCli("clean-audio", { rows: [cli], valid: true, status: 204, exit: 0, model: true }).gaps, []);
  for (const item of IDENTITY) {
    const { [item]: _, ...unnamed } = cli;
    assert.deepEqual(judgeCli("clean-audio", { rows: [unnamed], valid: true, status: 204, exit: 0, model: true }).gaps, [item]);
  }
  for (const verdicts of [judgeWeb(transcribe, complete()), judgeWeb(youtube, complete())])
    for (const v of Object.values(verdicts.items)) assert.ok(["ok", "missing", "invalid", "exempt"].includes(v), v);
});

test("--tools picks live tools and refuses unknown ids", () => {
  assert.deepEqual(pickTools("voice,clip").map(t => t.id), ["voice", "clip"]);
  assert.equal(pickTools().length, liveTools().length);
  assert.throws(() => pickTools("voice,nope"), /nope/);
});

test("a CLI row needs one accepted report with command, outcome, durations, delivery and model labels", () => {
  const row = { tool: "speak", version: "0.6.0", surface: "cli", agent: "terminal", os: "darwin", hits: 3, attempts: 0, bytes: 0,
    download_ms: 0, ok: true, ms: 1800, return_band: "first", model_rev: "kokoro-82m-v1-0-onnx-1939ad2", model_variant: "q8",
    runtime: "ort-node-1-24-3" };
  const good = judgeCli("speak", { rows: [row], valid: true, status: 204, exit: 0, model: true });
  assert.deepEqual(good.gaps, []);
  assert.deepEqual(Object.keys(good.items), CLI_ITEMS);
  assert.deepEqual(judgeCli("speak", { rows: [], exit: 0, model: true }).gaps, CLI_ITEMS);
  assert.deepEqual(judgeCli("speak", { rows: [{ ...row, ok: false, err_code: "unknown" }], valid: true, status: 204, exit: 1, model: true }).gaps,
    ["outcome"]);
  const { model_rev, ...unnamed } = row;
  assert.deepEqual(judgeCli("speak", { rows: [unnamed], valid: true, status: 204, exit: 0, model: true }).gaps, ["model_rev"]);
  assert.deepEqual(judgeCli("image-info", { rows: [{ ...unnamed, tool: "image-info" }], valid: true, status: 204, exit: 0, model: false }).gaps, []);
  assert.deepEqual(judgeCli("speak", { rows: [row], valid: false, status: 400, exit: 0, model: true }).gaps, ["valid", "accepted"]);
});
