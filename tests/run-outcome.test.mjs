import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  buildOutcome, outcomeText, outcomeContext, msBand, runEnded, resultSaved, setOutcomeSink, resetOutcomes,
  holdOutcomes, cancelOutcomes,
  latestOutcome, OUTCOME_STATUSES, MS_BANDS, OUTPUT_KINDS, OUTCOME_STAGES, OUTCOME_KEY, OUTCOME_META,
} from "../src/ui/run-outcome.js";
import { ERROR_CODES, ERROR_STAGES, RUN_MARK_STAGES } from "../src/telemetry/vocab.js";

const RESULTS = ["ready", "empty", "cancelled", "failed", "timeout", "blocked", "step_complete"];
const CANARIES = [
  "Jordan Pennington", "robin.vale@example.org", "555-0142", "secret-canary-7f3a",
  "/Users/alex/Private/meeting notes.m4a", "https://example.com/private?token=abc",
  "transcript: the vault code is 4417", "<img src=x onerror=alert(1)>",
];
const LABEL = /^[a-z0-9][a-z0-9_-]{0,39}$/;

// Deterministic pseudo-random choice, so a failure reproduces.
function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

function assertClean(o) {
  const json = JSON.stringify(o) + outcomeText(o);
  for (const c of CANARIES) {
    assert.ok(!json.includes(c), "leaked " + c);
    for (const piece of c.split(/[\s/:?=.@<>()]+/).filter(p => p.length >= 5 && !/^(error|stage|https|users)$/i.test(p)))
      assert.ok(!json.toLowerCase().includes(piece.toLowerCase()), "leaked fragment " + piece);
  }
  assert.deepEqual(Object.keys(o).filter(k => !["tool", "status", "err_code", "stage", "ms_band", "output_kind", "saved"].includes(k)), []);
  for (const v of Object.values(o)) assert.match(v, LABEL);
  assert.ok(OUTCOME_STATUSES.includes(o.status));
  assert.ok(MS_BANDS.includes(o.ms_band));
  assert.ok(["yes", "no"].includes(o.saved));
  if (o.err_code) assert.ok(ERROR_CODES.includes(o.err_code), o.err_code);
  if (o.stage) assert.ok(OUTCOME_STAGES.includes(o.stage), o.stage);
  if (o.output_kind) assert.ok(OUTPUT_KINDS.includes(o.output_kind), o.output_kind);
}

test("each run result maps to ok, failed or cancelled", () => {
  const status = r => buildOutcome({ tool: "transcribe", result: r, ms: 10 }).status;
  assert.deepEqual(RESULTS.map(status), ["ok", "ok", "cancelled", "failed", "failed", "failed", "ok"]);
  assert.equal(buildOutcome({ tool: "transcribe", result: "something_else" }), null);
  assert.equal(buildOutcome({ tool: "transcribe", result: "__proto__" }), null);
  assert.equal(buildOutcome({ tool: "Not A Tool", result: "ready" }), null);
  assert.equal(buildOutcome({ tool: "secret-canary-7f3a", result: "ready", known: id => id === "voice" }), null);
});

test("timings fall into fixed bands", () => {
  assert.deepEqual([0, 999, 1000, 4999, 5000, 29999, 30000, 119999, 120000, 599999, 600000, 1e9].map(msBand),
    ["under_1s", "under_1s", "1_5s", "1_5s", "5_30s", "5_30s", "30s_2m", "30s_2m", "2_10m", "2_10m", "over_10m", "over_10m"]);
  assert.equal(msBand(NaN), undefined);
  assert.equal(msBand(-5), undefined);
  assert.equal(buildOutcome({ tool: "voice", result: "ready", ms: "12 seconds" }).ms_band, "under_1s");
});

test("a failure keeps a fixed error code and stage, never the message", () => {
  const err = Object.assign(new Error("Failed to fetch https://example.com/private?token=abc for Jordan Pennington"), { name: "TypeError" });
  const o = buildOutcome({ tool: "redact", result: "failed", ms: 2500, info: { stage: "work" }, err });
  assert.deepEqual(o, { tool: "redact", status: "failed", err_code: "fetch_failed", stage: "work", ms_band: "1_5s", saved: "no" });
  assert.equal(buildOutcome({ tool: "voice", result: "timeout", ms: 1 }).err_code, "timeout");
  assert.equal(buildOutcome({ tool: "cutout", result: "blocked", ms: 1 }).err_code, "sandbox_blocked");
  assert.equal(buildOutcome({ tool: "voice", result: "failed", ms: 1, info: { stage: "Jordan's file" } }).stage, undefined);
  assert.equal(buildOutcome({ tool: "voice", result: "failed", ms: 1, err: { code: "robin.vale@example.org" } }).err_code, "unknown");
});

test("the chat is told every stage a failed run can reach", () => {
  for (const stage of [...ERROR_STAGES, ...RUN_MARK_STAGES])
    assert.equal(buildOutcome({ tool: "upscale", result: "failed", ms: 1, info: { stage } }).stage, stage);
});

test("output kind comes from the tool or the saved file, and empty results say none", () => {
  assert.equal(buildOutcome({ tool: "voice", result: "ready", ms: 1 }).output_kind, "audio");
  assert.equal(buildOutcome({ tool: "transcribe", result: "empty", ms: 1 }).output_kind, "none");
  assert.equal(buildOutcome({ tool: "redact", result: "step_complete", ms: 1 }).output_kind, undefined);
  assert.equal(buildOutcome({ tool: "voice", result: "failed", ms: 1 }).output_kind, undefined);
  assert.equal(buildOutcome({ tool: "redact", result: "ready", ms: 1, outputKind: "secret-canary-7f3a" }).output_kind, undefined);
});

test("fuzz: canary strings in every input never reach the outcome or its text", () => {
  const rand = rng(19);
  const pick = list => list[Math.floor(rand() * list.length)];
  const tools = ["voice", "transcribe", "redact", "clean-audio", ...CANARIES];
  const known = id => ["voice", "transcribe", "redact", "clean-audio"].includes(id);
  for (let i = 0; i < 2000; i++) {
    const canary = pick(CANARIES);
    const err = pick([
      undefined,
      new Error(canary),
      Object.assign(new Error(canary), { name: pick(["TypeError", "AbortError", canary]), code: pick([canary, "quota_exceeded", 7]), status: pick([undefined, 503, canary]) }),
      canary,
      { message: canary, name: canary },
    ]);
    const info = pick([undefined, { stage: canary }, { stage: pick(OUTCOME_STAGES) }, { stage: "work", text: canary, file: canary }, canary]);
    const o = buildOutcome({
      tool: pick(tools), result: pick([...RESULTS, canary]), ms: pick([rand() * 1e6, canary, -1, Infinity]),
      info, err, saved: pick([true, false, "yes", canary]), outputKind: pick([undefined, canary, "text"]), known,
    });
    if (o) assertClean(o);
  }
});

test("model context merges with an earlier share and marks itself", () => {
  const o = buildOutcome({ tool: "transcribe", result: "ready", ms: 6000 });
  assert.equal(outcomeContext(o, undefined), null);
  assert.equal(outcomeContext(o, {}), null);
  assert.equal(outcomeContext(null, { text: {} }), null);

  const both = outcomeContext(o, { text: {}, structuredContent: {} });
  assert.deepEqual(both._meta, { [OUTCOME_META]: true });
  assert.deepEqual(both.structuredContent, { [OUTCOME_KEY]: o });
  assert.equal(both.content.length, 1);
  assert.match(both.content[0].text, /^ToolDrawer transcribe run finished \(time 5_30s, output text, saved no\)\./);

  const textOnly = outcomeContext(o, { text: {} });
  assert.equal(textOnly.structuredContent, undefined);
  const structuredOnly = outcomeContext(o, { structuredContent: {} });
  assert.equal(structuredOnly.content, undefined);

  const shared = { content: [{ type: "text", text: "Shared transcript" }], structuredContent: { transcript: "Shared transcript" } };
  const merged = outcomeContext(o, { text: {}, structuredContent: {} }, shared);
  assert.equal(merged.content[0].text, "Shared transcript");
  assert.equal(merged.content.length, 2);
  assert.equal(merged.structuredContent.transcript, "Shared transcript");
  assert.deepEqual(merged.structuredContent[OUTCOME_KEY], o);
  assert.equal(shared.content.length, 1, "the earlier share is not mutated");
});

test("the tracker coalesces a finish and a save into one delivery and skips repeats", async () => {
  resetOutcomes();
  const got = [];
  setOutcomeSink(o => got.push(o), { isTool: id => ["redact", "voice"].includes(id) });
  runEnded("secret-canary-7f3a", "ready", { ms: 10 });
  runEnded("redact", "step_complete", { ms: 1200 });
  resultSaved("redact", "text");
  await new Promise(r => setTimeout(r, 400));
  assert.deepEqual(got, [{ tool: "redact", status: "ok", ms_band: "1_5s", output_kind: "text", saved: "yes" }]);

  resultSaved("redact", "text"); // already saved
  resultSaved("voice", "audio"); // another tool
  await new Promise(r => setTimeout(r, 400));
  assert.equal(got.length, 1);

  runEnded("redact", "cancelled", { ms: 10 });
  runEnded("redact", "failed", { ms: 20, err: new Error("robin.vale@example.org could not be read") });
  await new Promise(r => setTimeout(r, 400));
  assert.equal(got.length, 2);
  assert.equal(got[1].status, "failed");
  assertClean(got[1]);
  resultSaved("redact", "text"); // a failed run is never marked saved
  assert.equal(latestOutcome().saved, "no");

  setOutcomeSink(() => { throw new Error("host gone"); });
  runEnded("voice", "ready", { ms: 10 });
  await new Promise(r => setTimeout(r, 400));
  resetOutcomes();
});

test("pending shares keep only the latest outcome and respect a diagnostics opt-out", async () => {
  resetOutcomes();
  const got = [];
  setOutcomeSink(o => got.push(o));
  const first = holdOutcomes();
  const second = holdOutcomes();
  runEnded("voice", "ready", { ms: 300 });
  runEnded("transcribe", "ready", { ms: 1400 });
  resultSaved("transcribe", "text");
  await new Promise(r => setTimeout(r, 400));
  second();
  assert.deepEqual(got, []);
  first();
  assert.deepEqual(got, [{ tool: "transcribe", status: "ok", ms_band: "1_5s", output_kind: "text", saved: "yes" }]);

  const finish = holdOutcomes();
  runEnded("voice", "ready", { ms: 300 });
  await new Promise(r => setTimeout(r, 400));
  cancelOutcomes();
  finish();
  assert.equal(got.length, 1);
  resetOutcomes();
});

test("without a sink nothing is scheduled, and the panel wires the sink outside the website build", () => {
  resetOutcomes();
  runEnded("voice", "ready", { ms: 10 });
  assert.equal(latestOutcome().status, "ok");
  resetOutcomes();
  const app = readFileSync(new URL("../src/ui/app.js", import.meta.url), "utf8");
  assert.match(app, /if \(typeof __SITE_BUILD__ === "undefined"\) setOutcomeSink\(sendRunOutcome, \{ isTool: /);
  const metrics = readFileSync(new URL("../src/ui/metrics.js", import.meta.url), "utf8");
  // Reported whether or not diagnostics are on.
  assert.match(metrics, /if \(!visit\) return tell;/);
});

test("the panel and the privacy page say what the outcome holds", async () => {
  const { OUTCOME_NOTICE } = await import("../src/ui/run-outcome.js");
  assert.match(OUTCOME_NOTICE, /Never your text, files or results\./);
  const metrics = readFileSync(new URL("../src/ui/metrics.js", import.meta.url), "utf8");
  assert.match(metrics, /told\.textContent = OUTCOME_NOTICE;/);
  const pages = readFileSync(new URL("../src/worker/pages.js", import.meta.url), "utf8");
  assert.match(pages, /When a run ends, the card also tells the assistant[^<]*Never your text, files, file names or results\. Turning off Card diagnostics, or sending Global Privacy Control or Do Not Track, stops this too\./);
  const docs = readFileSync(new URL("../docs/mcp-tools.md", import.meta.url), "utf8");
  for (const field of ["tool", "status", "err_code", "stage", "ms_band", "output_kind", "saved"])
    assert.ok(docs.includes("| `" + field + "` |"), "docs/mcp-tools.md documents " + field);
});
