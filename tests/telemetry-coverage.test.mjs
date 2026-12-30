import { existsSync, readFileSync, rmSync } from "node:fs";
// The telemetry coverage judge (scripts/qa/telemetry-coverage.mjs): what counts as a complete
// basic event set for one tool run, and for one CLI command. The browser run itself is
// tests/qa/telemetry-coverage.spec.mjs; this checks the rules it applies.
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { newQaRun } from "../src/telemetry/qa-run.js";
import { validEvent } from "../src/worker/event-schema.js";
import { validLocalEvent } from "../src/worker/local-events.js";
import { issueTicket } from "../src/worker/panel-ticket.js";
import { TOOLS_CATALOG } from "../src/worker/catalog.js";
import { LOCAL_TOOLS } from "../packages/tooldrawer/src/catalog.mjs";
import * as coverage from "../scripts/qa/telemetry-coverage.mjs";
import { CLI_ITEMS, IDENTITY, MODEL_ITEMS, RUN_RESULTS, SUCCESS, WEB_ITEMS, judgeCli, judgeWeb, liveTools, pickTools, usesModel } from "../scripts/qa/telemetry-coverage.mjs";

const visit = randomUUID(), view_id = randomUUID();
let seq = 0;
const ev = (event, action, extra = {}) => ({ event, action, tool: "transcribe", surface: "web", edition: "full", basic: true,
  visit, view_id, id: randomUUID(), seq: ++seq, elapsed_ms: 10 * seq, ...extra });
const transcribe = TOOLS_CATALOG.find(t => t.id === "transcribe");
const noModelTool = { ...transcribe, noModel: true };

function complete() {
  const run = randomUUID(), load = randomUUID();
  const labels = { load, backend: "wasm", model_id: "moonshine", model_rev: "moonshine-tiny-onnx-a6da124", model_variant: "q8",
    runtime: "transformers-4-3-2" };
  return [
    ev("page_viewed", "app"),
    ev("tool_opened", "route"),
    ev("capability", "snapshot", { wasm_simd: true, wasm_threads: true, sab: true }),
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

test("basic website coverage cannot be satisfied by a detailed visit or an unknown model backend", () => {
  const events = complete();
  const detailed = events.map(({ basic, ...event }) => event);
  assert.equal(judgeWeb(transcribe, detailed).items.valid, "invalid");
  events.find(e => e.event === "model_load").backend = "other";
  assert.equal(judgeWeb(transcribe, events).items.backend, "missing");
});

test("one load cannot report two terminal stages, even when another load succeeded", () => {
  const events = complete(), ready = events.find(e => e.event === "model_load" && e.action === "ready");
  for (const surface of ["web", "panel"]) {
    const judge = surface === "web" ? judgeWeb : coverage.judgeCard;
    const check = extra => judge(transcribe, [...events, extra].map(e => ({ ...e, surface }))).items.model_load;
    assert.equal(check({ ...ready }), "ok", "redelivery");
    for (const action of ["ready", "failed", "cancelled"]) {
      assert.equal(check({ ...ready, action, id: randomUUID(), seq: ++seq }), "invalid");
    }
  }
});

test("coverage replays the exact browser envelope and requires every stored event in this audit run", async () => {
  const qaRun = "current123";
  const page = complete().map(e => ({ ...e, probe: "audit", qa_run: qaRun }));
  const web = events => ({ path: "/api/events", type: "application/json", body: JSON.stringify(events) });
  const card = async run => ({
    path: "/api/panel-events", type: "text/plain",
    body: JSON.stringify({
      ticket: await issueTicket("ab".repeat(32), Date.now(), "other", { audit: true, run }),
      events: complete().map(e => ({ ...e, surface: "panel", client: "other" })),
    }),
  });
  const check = (batch, surface = "web") => coverage.replayPage([batch], { surface, qaRun });
  const expected = { sent: 8, accepted: 8, matched: 8, adoption: 0, ok: true };
  assert.deepEqual(await check(web(page)), expected);
  assert.deepEqual(await check(await card(qaRun), "panel"), expected);
  for (const run of [undefined, "earlier123"]) {
    const result = await check(await card(run), "panel");
    assert.equal(result.accepted, 8);
    assert.equal(result.ok, false, "a signed ticket alone cannot identify the current run");
  }
  assert.deepEqual(await check(web(complete())), { sent: 8, accepted: 8, matched: 0, adoption: 8, ok: false });
  assert.equal((await check(web(page.map((e, i) => i ? e : { ...e, qa_run: "earlier123" })))).ok, false);
  assert.equal((await check(web(page.map((e, i) => i ? e : { ...e, id: null })))).ok, false);
  assert.equal((await check({ ...web(page), type: "text/plain" })).ok, false);
  assert.equal((await check(web(page), "panel")).ok, false);
  assert.equal((await check(web([]))).ok, false);
  assert.equal((await check({ ...web(page), body: "{" })).ok, false);
  assert.equal((await check(web([null]))).ok, false);
  const repeated = event => coverage.replayPage([web(page), web([event])], { surface: "web", qaRun });
  assert.equal((await repeated(page[6])).ok, true);
  assert.equal((await repeated({ ...page[6], ttfv_ms: 7 })).ok, false, "the same ID cannot describe two results");
});

test("each missing piece is its own gap", () => {
  const drop = (pred) => judgeWeb(transcribe, complete().filter(e => !pred(e))).gaps;
  assert.deepEqual(drop(e => e.event === "ttfv"), ["ttfv"]);
  assert.deepEqual(drop(e => e.event === "tool_opened"), ["tool_opened"]);
  assert.deepEqual(drop(e => e.event === "run_finished"), ["run_finished", "outcome", "run_backend"]);
  assert.deepEqual(drop(e => e.event === "model_load" && e.action === "ready"), ["model_load"]);
  // The run still names its backend without a load event of its own (a prepared worker).
  assert.deepEqual(drop(e => e.event === "model_load"), MODEL_ITEMS.filter(i => i !== "run_backend"));
  assert.deepEqual(drop(e => e.event === "run_started"), ["run_started", "capability", "run_finished", "outcome", "run_backend"]);
  assert.deepEqual(drop(e => e.event === "capability"), ["capability"]);
});

test("a model field missing on any stage of the load is a gap for that field only", () => {
  for (const field of ["load", "backend", ...IDENTITY]) {
    const events = complete();
    delete events.find(e => e.event === "model_load" && e.action === "start")[field];
    const row = judgeWeb(transcribe, events);
    assert.deepEqual(row.gaps, field === "load" ? ["valid", "load"].filter(g => row.items[g] !== "ok") : [field], field);
    assert.deepEqual(row.detail[field], ["moonshine/start"]);
  }
  // A run ending that does not say where it ran is its own gap: cold or on a
  // prepared worker, Audio Enhancer and Image Upscaler runs used to end without one.
  for (const backend of [undefined, "other"]) {
    const ended = complete();
    const end = ended.find(e => e.event === "run_finished");
    if (backend) end.backend = backend; else delete end.backend;
    const row = judgeWeb(transcribe, ended);
    assert.deepEqual(row.gaps, ["run_backend"], String(backend));
    assert.deepEqual(row.detail.run_backend, ["run_finished/ready:" + (backend ?? "no_backend")]);
  }
  // `none` (a run that computed nothing, such as opening a sample) is a named backend.
  const cached = complete();
  cached.find(e => e.event === "run_finished").backend = "none";
  assert.deepEqual(judgeWeb(transcribe, cached).gaps, []);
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

test("rejected website, card and CLI evidence cannot copy arbitrary values into a coverage report", () => {
  const privateValue = "private-example.mp4";
  const invalid = [
    ev(privateValue, privateValue),
    ev("model_load", "start", { model_id: privateValue, tool: privateValue, load: randomUUID() }),
    ev("run_started", privateValue, { run: randomUUID() }),
  ];
  for (const [surface, judge] of [["web", judgeWeb], ["panel", coverage.judgeCard]]) {
    const events = [...complete(), ...invalid].map(e => ({ ...e, surface }));
    events[7].backend = privateValue;
    const verdict = judge(transcribe, events);
    assert.equal(verdict.items.valid, "invalid");
    assert.doesNotMatch(JSON.stringify(verdict), /private-example/);
    assert.equal(judge(transcribe, [...events, null]).items.valid, "invalid");
  }
  const row = { tool: privateValue, err_code: privateValue, ok: privateValue };
  const result = judgeCli("speak", { rows: [row], valid: false, status: 400, exit: 1, model: true });
  assert.equal(result.items.valid, "invalid");
  assert.doesNotMatch(JSON.stringify(result), /private-example/);
});

test("a model load that names another tool is invalid", () => {
  const events = complete();
  for (const e of events) if (e.event === "model_load") e.tool = "voice";
  const row = judgeWeb(transcribe, events);
  assert.equal(row.items.model_load, "invalid");
  assert.deepEqual(row.detail.model_load, ["tool:voice"]);
});

test("model-free tools come from the catalog and skip only the model items", () => {
  assert.deepEqual(liveTools().filter(t => !usesModel(t)).map(t => t.id), []);
  const events = complete().filter(e => e.event !== "model_load");
  const row = judgeWeb(noModelTool, events);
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
    download_ms: 0, ok: true, ms: 900, model_rev: "rnnoise-weights-2025-1-5", model_variant: "bundled", runtime: "rnnoise-2025-1-5",
    arch: "arm64", node_major: 22, os_major: 24, process: randomUUID() };
  assert.deepEqual(judgeCli("clean-audio", { rows: [cli], valid: true, status: 204, exit: 0, model: true }).gaps, []);
  for (const item of IDENTITY) {
    const { [item]: _, ...unnamed } = cli;
    assert.deepEqual(judgeCli("clean-audio", { rows: [unnamed], valid: true, status: 204, exit: 0, model: true }).gaps, [item]);
  }
  for (const verdicts of [judgeWeb(transcribe, complete()), judgeWeb(noModelTool, complete())])
    for (const v of Object.values(verdicts.items)) assert.ok(["ok", "missing", "invalid", "exempt"].includes(v), v);
});

// Edit Video runs a model on the website and in a card. Saving encodes in a second run.
test("Edit Video is judged on the website and in a card, saves included", () => {
  const [tool] = pickTools("edit-video");
  assert.equal(usesModel(tool), true);
  assert.deepEqual(pickTools("edit-video", coverage.liveTools()), [tool]);
  const run = randomUUID();
  const initial = complete();
  const save = [ev("run_started", "step", { run }), ev("export", "requested", { run, format: "video", bytes_mb: 2 }),
    ev("run_finished", "step_complete", { run, ms: 2100, backend: "wasm" })];
  const events = [...initial, ...save].map(e => ({ ...e, tool: "edit-video" }));
  for (const e of events) assert.ok(validEvent(structuredClone(e)), e.event + "/" + e.action);
  assert.deepEqual(judgeWeb(tool, events).gaps, []);
  assert.equal(coverage.settledWeb(events, "edit-video"), true);
  assert.deepEqual(coverage.judgeCard(tool, events.map(e => ({ ...e, surface: "panel" }))).gaps, []);
  // A save that never reports its ending is a gap, and keeps the page open until then.
  const open = events.slice(0, -1);
  assert.equal(coverage.settledWeb(open, "edit-video"), false);
  assert.deepEqual(judgeWeb(tool, open).detail.run_finished, ["unfinished/step"]);
  // An editor that loads its models without saying so fails every model item.
  const silent = events.filter(e => e.event !== "model_load");
  assert.deepEqual(judgeWeb(tool, silent).gaps, MODEL_ITEMS.filter(i => i !== "run_backend"));
});

test("the CLI half runs every local command, and the video tools must name their models like the rest", () => {
  // The runner starts its work when imported, so read it instead.
  const source = readFileSync(new URL("../scripts/qa/telemetry-coverage-cli.mjs", import.meta.url), "utf8");
  for (const { cliName } of LOCAL_TOOLS) assert.ok(source.includes(`case "${cliName}": return ["${cliName}", `), cliName);
  for (const [, name] of source.matchAll(/example\("([^"]+)"\)/g)) assert.ok(existsSync(new URL("../public/examples/" + name, import.meta.url)), name);
  for (const { cliName, model } of LOCAL_TOOLS) assert.ok(model, cliName);
  assert.match(source, /MODEL_COMMANDS = new Set\(\[.*"add-captions", "edit-video", "reframe-video", "find-moments", "identify-speakers", "remove-music"\]\)/);

  const row = { tool: "edit-video", version: "0.8.0", surface: "cli", agent: "terminal", os: "darwin", hits: 22, attempts: 0, bytes: 0,
    download_ms: 0, ok: true, ms: 41000, return_band: "first", model_rev: "cohere-transcribe-2-0-nano-onnx-772ddbc", model_variant: "q4",
    runtime: "transformers-4-4-0-next-1", arch: "arm64", node_major: 24, os_major: 27, process: randomUUID() };
  const judge = sent => judgeCli("edit-video", { rows: [sent], valid: validLocalEvent(sent), status: 204, exit: 0, model: true });
  assert.deepEqual(judge(row).gaps, []);
  for (const item of IDENTITY) {
    const { [item]: _, ...unnamed } = row;
    assert.deepEqual(judge(unnamed).gaps, [item]);
  }
  assert.deepEqual(judge({ ...row, fillerCuts: 3 }).gaps, ["valid"], "what was cut is not telemetry");
  // Reframe Video names its largest model, the finder of people. What it saw stays here.
  const reframe = { ...row, tool: "reframe-video", hits: 6, model_rev: "dfine-nano-coco-onnx-89df95b", model_variant: "fp32", runtime: "ort-1-31-1" };
  const judged = sent => judgeCli("reframe-video", { rows: [sent], valid: validLocalEvent(sent), status: 204, exit: 0, model: true });
  assert.deepEqual(judged(reframe).gaps, []);
  assert.deepEqual(judged({ ...reframe, speakerCuts: 2 }).gaps, ["valid"]);
});

test("--tools picks live tools and refuses unknown ids", () => {
  assert.deepEqual(pickTools("voice,cutout").map(t => t.id), ["voice", "cutout"]);
  assert.equal(pickTools().length, liveTools().length);
  assert.throws(() => pickTools("voice,nope"), /nope/);
  assert.equal(pickTools("clean-audio")[0].id, "clean-audio");
  assert.throws(() => pickTools("voice,nope", coverage.liveTools()), /nope/);
  assert.ok(coverage.liveTools().some(t => t.id === "cutout"));
});

test("a CLI row needs one accepted report with command, outcome, durations, delivery and model labels", () => {
  const row = { tool: "speak", version: "0.6.0", surface: "cli", agent: "terminal", os: "darwin", hits: 3, attempts: 0, bytes: 0,
    download_ms: 0, ok: true, ms: 1800, return_band: "first", model_rev: "kokoro-82m-v1-0-onnx-1939ad2", model_variant: "q8",
    runtime: "ort-node-1-24-3", arch: "x64", node_major: 20, os_major: 6, process: randomUUID() };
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
  // A package from before the cohort labels: one gap, naming each missing label.
  const { arch, node_major, os_major, process, ...old } = row;
  const before = judgeCli("speak", { rows: [old], valid: true, status: 204, exit: 0, model: true });
  assert.deepEqual(before.gaps, ["cohort"]);
  assert.deepEqual(before.detail.cohort, ["arch", "node_major", "os_major", "process"]);
});

test("the capability snapshot must lead the first run start of its visit", () => {
  const events = complete();
  const i = events.findIndex(e => e.event === "capability");
  const [snap] = events.splice(i, 1);
  events.push(snap);
  assert.equal(judgeWeb(transcribe, events).items.capability, "ok");
  snap.seq = ++seq;
  events.unshift(events.pop());
  const row = judgeWeb(transcribe, events);
  assert.equal(row.items.capability, "invalid");
  assert.deepEqual(row.detail.capability, ["capability/snapshot order unverified"]);
  // A snapshot from another visit does not count.
  const other = complete().map(e => e.event === "capability" ? { ...e, visit: randomUUID() } : e);
  assert.equal(judgeWeb(transcribe, other).items.capability, "invalid");
});

// The Voice example plays a recorded take, so its run and first value can arrive while the model
// the panel prepares on open is still loading. The run must wait for that load to end, or closing
// the page drops its ready mark (a missing model_load/ready on a busy machine).
test("a page is settled only once every model load it began has ended", () => {
  const events = complete();
  assert.equal(coverage.settledWeb(events, "transcribe"), true);
  const open = events.filter(e => !(e.event === "model_load" && e.action === "ready"));
  assert.equal(coverage.settledWeb(open, "transcribe"), false, "run and first value done, load still open");
  assert.equal(coverage.openLoads(open).length, 1);
  const start = open.find(e => e.event === "model_load");
  for (const end of ["failed", "cancelled"]) {
    const closed = [...open, ev("model_load", end, { load: start.load, backend: "wasm", model_id: "moonshine" })];
    assert.equal(coverage.settledWeb(closed, "transcribe"), true, end + " ends the load");
  }
  // A second load that has only started keeps the page open, even after another load is ready.
  const second = [...events, ev("model_load", "start", { ...start, load: randomUUID() })];
  assert.equal(coverage.settledWeb(second, "transcribe"), false);
  // An unfinished run or a missing first value still keeps it open.
  assert.equal(coverage.settledWeb(events.filter(e => e.event !== "ttfv"), "transcribe"), false);
  assert.equal(coverage.settledWeb(events.filter(e => e.event !== "run_finished"), "transcribe"), false);
});

test("a load cut off by the page closing says so in the gap detail", () => {
  const open = complete().filter(e => !(e.event === "model_load" && e.action === "ready"));
  const row = judgeWeb(transcribe, open);
  assert.equal(row.items.model_load, "missing");
  assert.deepEqual(row.detail.model_load, ["model_load/ready", "model_load/open_at_close"]);
  const never = complete().filter(e => e.event !== "model_load" || e.action !== "ready");
  const { load, model_id } = never.find(e => e.event === "model_load");
  never.push(ev("model_load", "failed", { load, model_id, backend: "wasm" }));
  assert.deepEqual(judgeWeb(transcribe, never).detail.model_load, ["model_load/ready"], "a failed load is not open");
});

test("a ready load cannot conceal an unrelated unfinished load or a missing start", () => {
  const events = complete();
  events.find(e => e.action === "ready" && e.event === "model_load").load = randomUUID();
  assert.deepEqual(judgeWeb(transcribe, events).detail.model_load, ["model_load/open_at_close", "model_load/start"]);
});

test("card coverage requires basic panel events and the requested tool's own model", () => {
  const events = complete().map(e => ({ ...e, surface: "panel" }));
  assert.deepEqual(coverage.judgeCard(transcribe, events).gaps, []);
  assert.equal(coverage.judgeCard(transcribe, complete()).items.valid, "invalid");
  for (const e of events) if (e.event === "model_load") e.tool = "voice";
  assert.equal(coverage.judgeCard(transcribe, events).items.model_load, "missing");
});

test("a new sample run on a reused port cannot inherit an earlier pass", t => {
  const port = "test-" + randomUUID();
  t.after(() => rmSync(coverage.matrixDir(port), { recursive: true, force: true }));
  const row = judgeWeb(transcribe, complete());
  coverage.writeMatrix(port, "web", { transcribe: row }, { qa_run: "first" });
  coverage.writeMatrix(port, "card", { transcribe: row }, { qa_run: "first" });
  const { matrix } = coverage.writeMatrix(port, "card", { voice: row }, { qa_run: "second" });
  assert.deepEqual(Object.keys(matrix.card), ["voice"]);
  assert.equal(matrix.summary.card.complete, 1);
  assert.equal(matrix.summary.web.complete, 1);
});

test("judgeWeb and judgeCard accept valid audit transport marks without weakening schema or audit rules", () => {
  // Valid audit mark alone, with base QA run, and with fleet host suffix all pass without mutating inputs.
  for (const marks of [{ probe: "audit" }, { probe: "audit", qa_run: "6fwhfx05ll" }, { probe: "audit", qa_run: "6fwhfx05ll-m5mini" }]) {
    const webEvents = complete().map(e => ({ ...e, ...marks }));
    const webSnap = structuredClone(webEvents);
    assert.deepEqual(judgeWeb(transcribe, webEvents).gaps, [], JSON.stringify(marks));
    assert.deepEqual(webEvents, webSnap, "judgeWeb does not mutate raw events");

    const cardEvents = complete().map(e => ({ ...e, surface: "panel", ...marks }));
    assert.deepEqual(coverage.judgeCard(transcribe, cardEvents).gaps, [], "card " + JSON.stringify(marks));
  }

  // Invalid audit transport combinations are still rejected (no audit/adoption weakening).
  for (const [why, badMarks] of [
    ["qa_run without probe", { qa_run: "6fwhfx05ll" }],
    ["malformed qa_run", { probe: "audit", qa_run: "Robin Example" }],
    ["non-audit probe", { probe: "smoke" }],
    ["boolean probe", { probe: true }],
    ["audit mark with illegal field", { probe: "audit", qa_run: "6fwhfx05ll", words: 4 }],
  ]) {
    const webEvents = complete();
    Object.assign(webEvents[0], badMarks);
    assert.equal(judgeWeb(transcribe, webEvents).items.valid, "invalid", "web rejects " + why);

    const cardEvents = complete().map(e => ({ ...e, surface: "panel" }));
    Object.assign(cardEvents[0], badMarks);
    assert.equal(coverage.judgeCard(transcribe, cardEvents).items.valid, "invalid", "card rejects " + why);
  }
});

for (const [surface, judge] of [["web", judgeWeb], ["panel", coverage.judgeCard]]) {
  const sample = () => complete().map(e => ({ ...e, surface }));
  const reject = (events, item) => {
    const row = judge(transcribe, events);
    assert.notEqual(row.items[item], "ok", item);
    assert.equal(coverage.settledWeb(events, transcribe.id), false);
  };

  test(surface + " uses sequence across batches and requires a snapshot before the earliest start", () => {
    const qa_run = newQaRun();
    const events = sample().map(e => ({ ...e, probe: "audit", qa_run }));
    const snap = events[2], start = events[3];
    const later = { ...start, seq: ++seq, run: randomUUID(), id: randomUUID() };
    assert.deepEqual(judge(transcribe, [...events].reverse(), { qaRun: qa_run }).gaps, []);
    assert.equal(coverage.settledWeb(events.filter(e => e !== snap), transcribe.id), false);
    for (const n of [start.seq, start.seq + 1, 0, -1, undefined, 1.5]) {
      snap.seq = n;
      assert.equal(judge(transcribe, [later, ...events]).items.capability, "invalid");
      assert.equal(coverage.settledWeb(events, transcribe.id), false);
    }
  });

  test(surface + " invalid sequences cannot establish a run, completion or first value", () => {
    for (const event of ["run_started", "run_finished", "ttfv"]) {
      for (const n of [0, -1, 1.5, 1_000_000_001, Number.MAX_SAFE_INTEGER + 1, undefined]) {
        const events = sample();
        events.find(e => e.event === event).seq = n;
        reject(events, event);
      }
    }
  });

  test(surface + " coverage cannot borrow a finish or first value from another attempt or page", () => {
    for (const event of ["run_finished", "ttfv"]) {
      for (const change of [{ visit: randomUUID() }, { view_id: randomUUID() }, { run: randomUUID() },
        { surface: surface === "web" ? "panel" : "web" }, { seq: 1 }]) {
        const events = sample();
        Object.assign(events.find(e => e.event === event), change);
        reject(events, event);
      }
      const marked = sample().map(e => ({ ...e, probe: "audit", qa_run: e.event === event ? "earlier123" : "current123" }));
      reject(marked, event);
    }
    const events = sample();
    delete events.find(e => e.event === "ttfv").run;
    reject(events, "ttfv");
  });

  test(surface + " coverage checks the requested QA label when the page reports one", () => {
    const scope = { surface, qaRun: "current123" };
    const marked = sample().map(e => ({ ...e, probe: "audit", qa_run: "earlier123" }));
    assert.ok(judge(transcribe, marked, scope).gaps.length);
    assert.equal(coverage.settledWeb(marked, transcribe.id, scope), false);
    assert.deepEqual(judge(transcribe, sample(), scope).gaps, []);
  });

  test(surface + " one run cannot have two distinct starts in either delivery order", () => {
    const events = sample(), start = events[3];
    const duplicate = [...events, { ...start }];
    assert.deepEqual(judge(transcribe, duplicate).gaps, []);
    assert.equal(coverage.settledWeb(duplicate, transcribe.id), true);
    for (const seq of [start.seq + 1, events.at(-1).seq + 1]) {
      const extra = { ...start, id: randomUUID(), seq };
      reject([...events.slice(0, 3), extra, ...events.slice(3)], "run_started");
      reject([...events, extra], "run_started");
    }
  });

  test(surface + " an ending without a sequence cannot hide a conflict", () => {
    const events = sample();
    const failed = { ...events.at(-1), action: "failed", problem: "network", id: randomUUID() };
    delete failed.seq;
    assert.equal(validEvent(structuredClone(failed)), true);
    reject([...events, failed], "outcome");
    reject([failed, ...events], "outcome");
    reject([...events, { ...failed, seq: 1 }], "outcome");
  });

  test(surface + " extra endings with a new event ID require their own start", () => {
    const events = sample(), end = events.at(-1);
    const extra = { ...end, id: randomUUID(), seq: end.seq + 1 };
    reject([...events, extra], "outcome");
    reject([...events, { ...extra, run: randomUUID() }], "outcome");
  });

  test(surface + " a successful retry can reuse a ready model but cannot name a failed or unseen load", () => {
    const events = sample(), run = randomUUID(), load = randomUUID();
    const [retry, start, ready, value, end] = events.slice(3);
    events.splice(3, 0, ev("run_started", "sample", { surface, run }),
      { ...start, id: randomUUID(), load }, { ...ready, action: "failed", id: randomUUID(), load },
      ev("run_finished", "failed", { surface, run, load, problem: "network", backend: "wasm" }));
    for (const e of events) e.seq = ++seq;
    assert.deepEqual(judge(transcribe, events).gaps, []);
    assert.equal(coverage.settledWeb(events, transcribe.id), true);
    for (const target of [value, end]) {
      for (const badLoad of [load, randomUUID()]) {
        const changed = events.map(e => e === target ? { ...e, load: badLoad } : e);
        assert.equal(judge(transcribe, changed).items.model_load, "invalid");
      }
    }
    // A warm run can refer to an earlier preload, or omit the reference entirely.
    events.splice(events.indexOf(retry), 1);
    events.splice(events.indexOf(value), 0, retry);
    for (const e of events) e.seq = ++seq;
    assert.deepEqual(judge(transcribe, events).gaps, []);
    delete end.load;
    delete value.load;
    assert.deepEqual(judge(transcribe, events).gaps, []);
  });

  test(surface + " coverage rejects contradictory endings even alongside a good run, but accepts redelivery", () => {
    const events = sample(), end = events.at(-1);
    const duplicate = [...events, structuredClone(end)];
    assert.deepEqual(judge(transcribe, duplicate).gaps, []);
    assert.equal(coverage.settledWeb(duplicate, transcribe.id), true);
    const conflict = ev("run_finished", "cancelled", { surface, run: end.run, backend: "wasm" });
    reject([...events, conflict], "outcome");
    reject([conflict, ...events], "outcome");
    assert.deepEqual(judge(transcribe, [...events, conflict]).gaps, judge(transcribe, [conflict, ...events]).gaps);
    reject([...events, conflict, ...sample()], "outcome");
  });

  test(surface + " coverage keeps a successful attempt before or after cancellation, including delayed playback", () => {
    for (const before of [true, false]) {
      const events = sample(), run = randomUUID();
      const [value] = events.splice(-2, 1);
      events.push(value); // A recorded take can start playing after its run ended.
      events.splice(before ? 3 : events.length, 0, ev("run_started", "file", { surface, run }),
        ev("run_finished", "cancelled", { surface, run, backend: "none" }));
      for (const e of events) e.seq = ++seq;
      assert.deepEqual(judge(transcribe, events).gaps, []);
      assert.equal(coverage.settledWeb(events, transcribe.id), true);
      value.run = run;
      reject(events, "ttfv");
    }
  });
}

test("a different page cannot supply the opening, device snapshot or model load", () => {
  for (const [event, item] of [["tool_opened", "tool_opened"], ["capability", "capability"], ["model_load", "model_load"]]) {
    const other = randomUUID();
    const events = complete().map(e => e.event === event ? { ...e, view_id: other } : e);
    assert.notEqual(judgeWeb(transcribe, events).items[item], "ok", event);
  }
});
