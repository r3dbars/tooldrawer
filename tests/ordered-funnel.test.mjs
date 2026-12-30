import test from "node:test";
import assert from "node:assert/strict";
import { orderedFunnel } from "../scripts/analytics/ordered-funnel.mjs";
import { QA_WINDOWS } from "../scripts/posthog-scope.mjs";

let next = 0;
function row(event, seq, action, extra = {}) {
  return {
    uuid: "event-" + ++next, timestamp: "2026-12-23T00:00:00Z", distinct_id: "private-visit", event,
    properties: { release: "build", surface: "web", tool: "voice", view_id: "private-view",
      run: "private-run", seq, action, ...extra },
  };
}
const start = extra => row("td_run_started", 2, "sample", extra);
const end = (action, extra) => row("td_run_finished", 5, action, extra);
const save = (seq, action, extra) => row("td_export", seq, action, extra);

test("sequence orders shuffled runs and distinguishes preview, completion and export", () => {
  const events = [
    start(), row("td_ttfv", 3, "first_preview"), save(4, "requested"), end("ready"),
    save(6, "browser_started"), save(7, "browser_started"), save(8, "host_confirmed"),
    start({ run: "b" }), row("td_ttfv", 3, "first_audio", { run: "b" }), end("failed", { run: "b" }),
    save(7, "browser_started", { run: "b" }),
    start({ run: "c" }), end("step_complete", { run: "c" }), save(5, "host_confirmed", { run: "c" }),
    start({ run: "d" }), row("td_ttfv", 1, "first_preview", { run: "d" }),
    end("ready", { run: "d", seq: 1 }),
  ];
  const report = orderedFunnel(events.reverse());
  assert.deepEqual(report.runs, [{
    surface: "web", tool: "voice", origin: "sample", starts: 4, firstValue: 2, firstPreview: 1,
    ready: 1, stepComplete: 1, completed: 2, failed: 1, otherEnd: 0, missingEnd: 1, ambiguousEnd: 0, requested: 1,
    browserStarted: 1, hostConfirmed: 1, exported: 1, completionPerStart: 0.5, exportPerCompletion: 0.5,
  }]);
  assert.doesNotMatch(JSON.stringify(report), /private-|event-/);
});

test("missing, mismatched or ambiguous evidence cannot manufacture conversion", () => {
  const report = orderedFunnel([
    start(), end("ready", { view_id: "other" }), end("ready", { surface: "panel" }),
    end("ready", { tool: "cutout" }), { ...end("ready"), distinct_id: "another" },
    start({ view_id: "" }), start({ run: null }), start({ seq: null }),
    start({ run: "b" }), start({ run: "b" }), end("ready", { run: "b" }),
    start({ run: "c" }), end("ready", { run: "c" }), end("failed", { run: "c" }),
    ...["empty", "timeout", "cancelled", "blocked"].flatMap(run => [start({ run }), end(run, { run })]),
  ]);
  assert.deepEqual(report.dropped, { invalid: 0, duplicates: 0, unkeyed: 3, withoutStart: 4, ambiguousStarts: 1 });
  const [r] = report.runs;
  assert.equal(r.starts, 6);
  assert.equal(r.failed, 2);
  assert.equal(r.otherEnd, 2);
  assert.equal(r.ambiguousEnd, 1);
  assert.equal(r.exportPerCompletion, null);
});

test("hosted outcomes require a matching offered tool and bound panel start, once per call", () => {
  const offer = (call_id, extra) => row("$mcp_tool_call", null, null, { call_id, outcome_category: "panel", surface: "mcp", ...extra });
  const panel = { surface: "panel", call_id: "a" };
  const events = [offer("a"), offer("a"), offer("b"), offer("c", { debug: true }),
    row("$mcp_tool_call", null, null, { outcome_category: "ok", call_id: "other" }),
    start(panel), end("ready", panel), save(6, "browser_started", panel),
    start({ ...panel, run: "retry" }), end("ready", { ...panel, run: "retry" }),
    start({ ...panel, tool: "cutout", call_id: "b" }), start({ call_id: "b" }),
    start({ ...panel, call_id: "b", debug: true, run: "debug" })];
  assert.deepEqual(orderedFunnel(events).hosted, [
    { tool: "voice", offers: 2, started: 1, completed: 1, exported: 1, completionPerOffer: 0.5 },
  ]);
});

test("return bands weight detailed page reports and local invocations separately", () => {
  const page = (return_band, extra) => row("td_page_viewed", 1, "app", { return_band, ...extra });
  const local = (surface, tool, ok, return_band) => row("tooldrawer_local_run", null, null, { surface, tool, ok, return_band });
  const first = page("first");
  const report = orderedFunnel([first, first, page("week"), page("same_day"), page("unknown"),
    page("week", { basic: true }), page("week", { surface: "panel" }), page("week", { debug: "true" }),
    local("cli", "speak", true, "week"), local("cli", "speak", false, "unknown"),
    local("stdio", "batch", false, "same_day"), local("cli", "private-label", true, "week")]);
  assert.equal(report.dropped.duplicates, 1);
  assert.equal(report.webPages.weekShare, 1 / 3);
  assert.equal(report.webPages.same_day, 1);
  assert.equal(report.local.length, 2);
  const [cli, stdio] = report.local;
  assert.equal(cli.tool, "voice");
  assert.equal(cli.successPerReport, 0.5);
  assert.equal(cli.recency.weekShare, 1);
  assert.equal(stdio.tool, "batch");
  assert.equal(stdio.successful, 0);
  assert.equal(stdio.recency.weekShare, 0);
  assert.deepEqual(report.runs, []);
  assert.equal(orderedFunnel([]).webPages.weekShare, null);
});

test("shared traffic scope applies before linking, including every historical QA window", () => {
  const report = orderedFunnel([
    ...[{ release: "local" }, { audit_release: "build" }, { debug: true }, { debug: "true" }, { qa_run: "probe" }].map(start),
    ...QA_WINDOWS.map(({ from }) => ({ ...start(), timestamp: from })),
    { ...start(), timestamp: QA_WINDOWS.at(-1).to }, end("ready", { audit_release: "build" }),
    { ...start(), timestamp: "invalid" }, start({ release: undefined }),
  ]);
  assert.equal(report.dropped.invalid, 2);
  assert.equal(report.runs[0].starts, 1);
  assert.equal(report.runs[0].missingEnd, 1);
});

test("releases, visits and panel calls cannot be mixed to complete a run", () => {
  const offer = extra => row("$mcp_tool_call", null, null, {
    surface: "mcp", call_id: "call", outcome_category: "panel", outcome: "panel_offered", ...extra,
  });
  const panel = { surface: "panel", call_id: "call" };
  const report = orderedFunnel([
    start(), end("ready", { release: "other" }), save(9, "browser_started"),
    offer({ release: "other" }), offer({ surface: "web" }), offer({ outcome: "error" }),
    start(panel), end("ready", panel), save(6, "host_confirmed", { surface: "panel" }),
    start({ run: "second", distinct_id: "different-visit" }),
  ]);
  assert.deepEqual(report.hosted, [
    { tool: "voice", offers: 1, started: 0, completed: 0, exported: 0, completionPerOffer: 0 },
  ]);
  const web = report.runs.find(r => r.surface === "web");
  assert.deepEqual([web.starts, web.completed, web.exported], [1, 0, 0]);
  assert.equal(report.dropped.unkeyed, 1);
  const conflict = orderedFunnel([offer(), start(panel), end("ready", { ...panel, call_id: "different" }),
    save(6, "host_confirmed", { surface: "panel" })]);
  assert.equal(conflict.hosted[0].started, 1);
  assert.equal(conflict.hosted[0].completed, 0);
  assert.equal(conflict.hosted[0].exported, 0);
});

test("the earliest useful result by page sequence determines whether it was a preview", () => {
  for (const previewFirst of [true, false]) {
    const events = [
      start(), row("td_ttfv", 3, "other"),
      row("td_ttfv", 4, previewFirst ? "first_preview" : "first_audio"), end("ready"),
      row("td_ttfv", 6, previewFirst ? "first_audio" : "first_preview"),
    ];
    for (const input of [events, events.toReversed()]) {
      const [run] = orderedFunnel(input).runs;
      assert.deepEqual([run.firstValue, run.firstPreview, run.completed], [1, Number(previewFirst), 1]);
    }
  }
});

test("a request, an unsuccessful save or an export before completion is never a kept result", () => {
  const evidence = [start(), save(4, "browser_started"), end("ready"), row("td_ttfv", 6, "first_audio"),
    ...["requested", "dialog_opened", "approved", "host_requested", "declined", "unconfirmed",
      "timeout", "unsupported", "failed"].map((action, i) => save(7 + i, action))];
  const [r] = orderedFunnel(evidence).runs;
  assert.deepEqual([r.requested, r.exported, r.firstValue, r.firstPreview, r.ready, r.stepComplete], [1, 0, 1, 0, 1, 0]);
});

test("raw probes, malformed dates and invalid local result labels stay out", () => {
  const result = orderedFunnel([start({ probe: "audit" }), { ...start(), timestamp: "2026-02-30T00:00:00Z" },
    { ...start(), timestamp: "2026-12-23T00:00:00-06:00" },
    row("tooldrawer_local_run", null, null, { surface: "cli", tool: "speak", ok: "unknown" })]);
  assert.deepEqual(result.runs, []);
  assert.deepEqual(result.local, []);
  assert.equal(result.dropped.invalid, 3);
});

test("ambiguous event IDs fail closed in either arrival order without printing private fields", () => {
  const finish = end("ready"), other = { ...end("failed"), uuid: finish.uuid };
  for (const rows of [[finish, other], [other, finish]]) {
    assert.throws(() => orderedFunnel([start(), ...rows]), /^Error: Conflicting event IDs$/);
  }
  assert.throws(() => orderedFunnel(new Array(200_001)), /window/i);
});

test("all live tools accept original collector fields, with no identifiers in output", async () => {
  const { LIVE_TOOL_IDS } = await import("../scripts/analytics/tool-labels.mjs");
  const { postHogRecord } = await import("../src/worker/observability.js");
  const rows = [];
  for (const tool of LIVE_TOOL_IDS) {
    const panel = { tool, surface: "panel", call_id: "private-" + tool };
    for (const item of [
      row("$mcp_tool_call", null, null, { ...panel, surface: "mcp", outcome_category: "panel", outcome: "panel_offered" }),
      start(panel), end("step_complete", panel), save(6, "host_confirmed", { tool, surface: "panel" }),
      row("tooldrawer_local_run", null, null, { surface: "cli", tool: tool === "voice" ? "speak" : tool, ok: true }),
    ]) {
      for (const probe of [undefined, "audit"]) {
        const record = postHogRecord({ RELEASE_SHA: "private-release", PROBE: probe },
          item.event, item.uuid + (probe ?? ""), item.distinct_id, item.properties);
        rows.push({ ...record, timestamp: "2026-12-23 00:00:00.123456+00:00" });
      }
    }
  }
  const result = orderedFunnel(rows.reverse());
  for (const key of ["runs", "hosted", "local"]) assert.equal(result[key].length, LIVE_TOOL_IDS.length);
  assert.ok(result.runs.every(r => r.starts === 1 && r.stepComplete === 1 && r.ready === 0 && r.exported === 1));
  assert.ok(result.hosted.every(r => r.offers === 1 && r.completed === 1 && r.exported === 1));
  assert.ok(result.local.every(r => r.reported === 1 && r.successful === 1));
  assert.doesNotMatch(JSON.stringify(result), /private-|event-/);
});

test("a sequence beyond the collector limit cannot prove completion or export", () => {
  const [run] = orderedFunnel([
    start(), end("ready", { seq: 1_000_000_001 }),
    start({ run: "b" }), end("ready", { run: "b", seq: 1_000_000_000 }),
    save(1_000_000_001, "host_confirmed", { run: "b" }),
  ]).runs;
  assert.equal(run.completed, 1);
  assert.equal(run.exported, 0);
});
