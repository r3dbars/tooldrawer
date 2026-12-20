import test from "node:test";
import assert from "node:assert/strict";
import { handoffs, MAX_EVENTS } from "../scripts/analytics/handoffs.mjs";

let n = 0;
const id = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
const at = (s) => new Date(Date.UTC(2026, 11, 1, 0, 0, s)).toISOString();
const ev = (event, s, properties, distinct_id) => ({ event, uuid: id(), timestamp: at(s), distinct_id, properties });

function flow({ tool = "read_aloud", resultTool = tool, runTool = tool } = {}) {
  const call = id(), visit = id(), run = id();
  return {
    call, visit, run,
    events: [
      ev("$mcp_tool_call", 0, { outcome: "panel_offered", tool, call_id: call }, id()),
      ev("host", 1, { action: "result", tool: resultTool, call_id: call }, visit),
      ev("run_started", 2, { action: "paste", tool: runTool, run, call_id: call }, visit),
      ev("run_finished", 3, { action: "ready", tool, run, text: "raw output must not leak" }, visit),
      ev("export", 4, { action: "host_confirmed", tool, run }, visit),
      ev("host", 5, { action: "context_sent", tool }, visit),
    ],
  };
}

test("counts a complete hand-off", () => {
  const r = handoffs(flow().events);
  assert.equal(r.offered, 1);
  assert.equal(r.result, 1);
  assert.equal(r.run_started, 1);
  assert.equal(r.ended, 1);
  assert.equal(r.endings.ready, 1);
  assert.equal(r.exported, 1);
  assert.equal(r.exports.host_confirmed, 1);
  assert.equal(r.context, 1);
  assert.deepEqual(r.dropped, {});
  assert.doesNotMatch(JSON.stringify(r), /raw output|0000-4000/);
});

test("save milestones count once per run without implying a confirmed export", () => {
  const {events, visit, run} = flow({tool:"voice"});
  const steps = ["requested", "dialog_opened", "approved", "host_requested"];
  const pending = handoffs([...events.slice(0,4), ...steps.map((action,i) =>
    ev("export", 4+i, {action, tool:"voice", run}, visit))]);
  assert.equal(pending.exported, 1);
  for (const action of steps) assert.equal(pending.exports[action], 1);
  assert.equal(pending.exports.host_confirmed, 0);
});

test("drops joins across tools", () => {
  const r = handoffs(flow({ resultTool: "transcribe_audio" }).events);
  assert.equal(r.result, 0);
  assert.equal(r.dropped.result_tool_mismatch, 1);
  const s = handoffs(flow({ runTool: "transcribe_audio" }).events);
  assert.equal(s.result, 1);
  assert.equal(s.run_started, 0);
  assert.equal(s.dropped.run_visit_or_tool_mismatch, 1);
});

test("fails closed on duplicate call ids", () => {
  const f = flow();
  const extra = ev("host", 1, { action: "result", tool: "read_aloud", call_id: f.call }, id());
  const r = handoffs([...f.events, extra]);
  assert.equal(r.offered, 1);
  assert.equal(r.result, 0);
  assert.equal(r.dropped.result_duplicate_call, 1);

  const twice = ev("run_started", 2, { action: "file", tool: "read_aloud", run: id(), call_id: f.call }, f.visit);
  const s = handoffs([...f.events, twice]);
  assert.equal(s.run_started, 0);
  assert.equal(s.dropped.run_duplicate_call, 1);
});

test("drops out of order events and ambiguous context", () => {
  const f = flow();
  f.events[1].timestamp = at(-1);
  assert.equal(handoffs(f.events).dropped.result_before_offer, 1);

  const g = flow();
  const other = ev("run_started", 6, { action: "file", tool: "read_aloud", run: id() }, g.visit);
  const r = handoffs([...g.events, other]);
  assert.equal(r.run_started, 1);
  assert.equal(r.context, 0);
  assert.equal(r.dropped.context_ambiguous_run, 1);
});

test("ignores malformed and repeated events and bounds input", () => {
  const f = flow();
  const r = handoffs([null, { event: "host" }, ...f.events, f.events[0]]);
  assert.equal(r.skipped, 3);
  assert.equal(r.offered, 1);
  assert.equal(handoffs("nope").events, 0);
  const big = handoffs({ length: 0, [Symbol.iterator]: function* () { for (let i = 0; i <= MAX_EVENTS; i++) yield null; } });
  assert.equal(big.events, 0); // not an array: rejected outright
  const many = handoffs(Array(MAX_EVENTS + 1).fill(null));
  assert.equal(many.truncated, true);
  assert.equal(many.events, MAX_EVENTS);
});

test("credits a later call's retry and its steps to that call, not the first", () => {
  const tool = "read_aloud", visit = id(), first = id(), second = id(), a = id(), b = id(), step = id();
  const events = [
    ev("$mcp_tool_call", 0, { outcome: "panel_offered", tool, call_id: first }, id()),
    ev("host", 1, { action: "result", tool, call_id: first }, visit),
    ev("run_started", 2, { action: "paste", tool, run: a, workflow: a, call_id: first }, visit),
    ev("run_finished", 3, { action: "failed", tool, run: a, workflow: a }, visit),
    ev("export", 4, { action: "declined", tool, run: a, workflow: a }, visit),
    ev("host", 4, { action: "context_failed", tool, run: a, workflow: a }, visit),
    ev("$mcp_tool_call", 5, { outcome: "panel_offered", tool, call_id: second }, id()),
    ev("host", 6, { action: "result", tool, call_id: second }, visit),
    // The retry keeps the first run's workflow but binds the second call.
    ev("run_started", 7, { action: "paste", tool, run: b, workflow: a, retry_of: a, call_id: second }, visit),
    ev("run_finished", 8, { action: "ready", tool, run: b, workflow: a }, visit),
    ev("run_started", 9, { action: "step", tool, run: step, workflow: a }, visit),
    ev("export", 10, { action: "host_confirmed", tool, run: step, workflow: a }, visit),
    ev("host", 11, { action: "context_sent", tool, run: b, workflow: a }, visit),
  ];
  const r = handoffs(events);
  assert.equal(r.offered, 2);
  assert.equal(r.run_started, 2);
  assert.equal(r.exported, 2);
  assert.deepEqual([r.exports.declined, r.exports.host_confirmed], [1, 1]);
  assert.equal(r.context, 2);
  assert.deepEqual(r.contexts, { context_sent: 1, context_failed: 1 });

  // Without its own offer the later call is no hand-off, and the first earns nothing from it.
  const alone = handoffs(events.filter(e => e.properties.call_id !== second || e.event === "run_started"));
  assert.equal(alone.offered, 1);
  assert.equal(alone.exported, 1);
  assert.equal(alone.exports.host_confirmed, 0);
  assert.deepEqual(alone.contexts, { context_sent: 0, context_failed: 1 });
});

test("steps keep crediting the call that started their workflow", () => {
  const f = flow(), step = id();
  f.events[2].properties.workflow = f.run;
  const extra = [
    ev("run_started", 6, { action: "step", tool: "read_aloud", run: step, workflow: f.run }, f.visit),
    ev("export", 7, { action: "declined", tool: "read_aloud", run: step, workflow: f.run }, f.visit),
  ];
  const r = handoffs([...f.events.slice(0, 5), ...extra]);
  assert.equal(r.exported, 1);
  assert.deepEqual([r.exports.host_confirmed, r.exports.declined], [1, 1]);
});

test("counts run-scoped context in a multi-start visit and ignores other runs", () => {
  const f = flow(), other = id();
  const events = [
    ...f.events.slice(0, 5),
    ev("run_started", 6, { action: "file", tool: "read_aloud", run: other, workflow: other }, f.visit),
    ev("host", 7, { action: "context_failed", tool: "read_aloud", run: other, workflow: other }, f.visit),
    ev("host", 8, { action: "context_failed", tool: "read_aloud" }, f.visit),
    ev("host", 9, { action: "context_sent", tool: "read_aloud", run: f.run }, f.visit),
  ];
  const r = handoffs(events);
  assert.equal(r.context, 1);
  assert.deepEqual(r.contexts, { context_sent: 1, context_failed: 0 });
  assert.equal(r.dropped.context_ambiguous_run, undefined);

  // Only the other run's and unscoped acknowledgments: nothing is guessed.
  const s = handoffs(events.slice(0, -1));
  assert.equal(s.context, 0);
  assert.equal(s.dropped.context_ambiguous_run, 1);
});

test("does not credit a step whose order against a later call is unclear", () => {
  const tool = "read_aloud", visit = id(), first = id(), second = id(), a = id(), b = id(), step = id();
  const r = handoffs([
    ev("$mcp_tool_call", 0, { outcome: "panel_offered", tool, call_id: first }, id()),
    ev("host", 1, { action: "result", tool, call_id: first }, visit),
    ev("run_started", 2, { action: "paste", tool, run: a, workflow: a, call_id: first }, visit),
    ev("host", 3, { action: "result", tool, call_id: second }, visit),
    ev("run_started", 4, { action: "paste", tool, run: b, workflow: a, retry_of: a, call_id: second }, visit),
    ev("run_started", 4, { action: "step", tool, run: step, workflow: a }, visit),
    ev("export", 5, { action: "host_confirmed", tool, run: step, workflow: a }, visit),
    ev("host", 5, { action: "context_sent", tool, run: step, workflow: a }, visit),
  ]);
  assert.equal(r.run_started, 1);
  assert.equal(r.exported, 0);
  assert.equal(r.context, 0);
});

// A Voice panel that opted in after the result: no host.result, then host.linked
// queued with the first run_started, both naming the held call.
function lateLink({ linkAt = 5, startAt = 5, before = [] } = {}) {
  const tool = "voice", call = id(), visit = id(), run = id();
  const link = ev("host", linkAt, { action: "linked", tool, call_id: call, run }, visit);
  const start = ev("run_started", startAt, { action: "script", tool, run, workflow: run, call_id: call }, visit);
  return {
    call, visit, run, link, start,
    events: [
      ev("$mcp_tool_call", 0, { outcome: "panel_offered", tool, call_id: call }, id()),
      ...before.map(([s, p]) => ev("run_started", s, { action: "file", tool, ...p }, visit)),
      link,
      start,
      ev("run_finished", startAt + 2, { action: "ready", tool, run }, visit),
      ev("export", startAt + 3, { action: "host_confirmed", tool, run }, visit),
    ],
  };
}

test("credits a late link as the result beside its exact first run", () => {
  for (const [linkAt, startAt] of [[5, 5], [5, 6], [6, 5]]) {
    const r = handoffs(lateLink({ linkAt, startAt }).events);
    assert.deepEqual([r.offered, r.result, r.linked, r.run_started, r.ended, r.exported],
      [1, 1, 1, 1, 1, 1], `${linkAt}/${startAt}`);
    assert.equal(r.exports.host_confirmed, 1);
    assert.deepEqual(r.dropped, {});
  }
  // A plain host.result is not a link.
  assert.equal(handoffs(flow({ tool: "voice" }).events).linked, 0);
});

test("never credits a link twice or beside a host.result", () => {
  const f = lateLink();
  const result = ev("host", 1, { action: "result", tool: "voice", call_id: f.call }, f.visit);
  const r = handoffs([...f.events, result]);
  assert.deepEqual([r.result, r.linked, r.run_started], [0, 0, 0]);
  assert.equal(r.dropped.linked_with_result, 1);

  const again = { ...f.link, uuid: id() };
  const s = handoffs([...f.events, again]);
  assert.deepEqual([s.result, s.linked, s.run_started], [0, 0, 0]);
  assert.equal(s.dropped.linked_duplicate_call, 1);

  // The same event delivered twice is one event.
  const t = handoffs([...f.events, f.link]);
  assert.deepEqual([t.result, t.linked, t.run_started, t.skipped], [1, 1, 1, 1]);
});

test("drops a link that does not match its run, visit, tool or timing exactly", () => {
  const cases = {
    linked_unmatched_run: [
      f => { f.link.properties.run = id(); },
      f => { f.link.distinct_id = id(); },
      f => { f.start.properties.call_id = undefined; },
      f => { f.events.push({ ...f.start, uuid: id(), properties: { ...f.start.properties, run: id() } }); },
    ],
    linked_tool_mismatch: [
      f => { f.link.properties.tool = "transcribe"; },
      f => { for (const e of f.events) e.properties.tool = "transcribe"; },
    ],
    linked_before_offer: [
      f => { f.link.timestamp = at(-1); },
      f => { f.start.timestamp = at(-1); f.link.timestamp = at(-1); },
    ],
    linked_apart: [f => { f.start.timestamp = at(16); }],
  };
  for (const [reason, mutations] of Object.entries(cases))
    for (const mutate of mutations) {
      const f = lateLink();
      mutate(f);
      const r = handoffs(f.events);
      assert.deepEqual([r.result, r.linked, r.run_started], [0, 0, 0], reason);
      assert.equal(r.dropped[reason], 1, `${reason}: ${JSON.stringify(r.dropped)}`);
    }
});

test("drops a link whose run was not clearly the visit's first", () => {
  const earlier = id(), tied = id();
  for (const before of [[[3, { run: earlier, workflow: earlier }]], [[5, { run: tied, workflow: tied }]]]) {
    const r = handoffs(lateLink({ before }).events);
    assert.deepEqual([r.result, r.linked, r.run_started], [0, 0, 0]);
    assert.equal(r.dropped.linked_not_first_run, 1);
  }
  // Another tool's run in the same visit also spends the held call.
  const r = handoffs(lateLink({ before: [[3, { tool: "transcribe", run: id() }]] }).events);
  assert.equal(r.dropped.linked_not_first_run, 1);
});

test("the collector accepts host/linked only from a panel Voice run with both ids", async () => {
  const { validEvent } = await import("../src/worker/observability.js");
  const linked = { event: "host", action: "linked", tool: "voice", surface: "panel", edition: "full",
    visit: id(), id: id(), call_id: id(), run: id() };
  // As received: JSON drops keys left undefined.
  const wire = change => JSON.parse(JSON.stringify({ ...linked, ...change }));
  assert.ok(validEvent(wire({})));
  for (const change of [{ surface: "web" }, { tool: "transcribe" }, { tool: "home" }, { call_id: undefined },
    { run: undefined }, { call_id: "not-a-uuid" }, { call_id: {toString:null} },
    { run: "00000000-0000-1000-8000-000000000000" }])
    assert.equal(validEvent(wire(change)), false, JSON.stringify(change));
  assert.ok(validEvent(wire({ action: "result", run: undefined })), "host/result is unchanged");
  assert.ok(validEvent(wire({ action: "result", run: undefined, call_id: undefined })));
});

test("card run starts without a call ID are bucketed by the card's call_link reason", () => {
  const visit = id();
  const start = (s, props) => ev("td_run_started", s, { action: "script", tool: "voice", run: id(), surface: "panel", ...props }, visit);
  const r = handoffs([
    start(1, { call_id: id(), call_link: "linked" }),
    start(2, { call_link: "consumed" }),
    start(3, { call_link: "edited" }),
    start(4, { call_link: "edited" }),
    start(5, {}),
    start(6, { call_link: "Free text" }),
    // A website run never counts as a card run.
    ev("td_run_started", 7, { action: "script", tool: "voice", run: id(), surface: "web", call_link: "edited" }, visit),
  ]);
  assert.deepEqual(r.card_runs, { started: 6, with_call_id: 1, unlinked: { consumed: 1, edited: 2, not_sent: 1, invalid: 1 } });
  assert.doesNotMatch(JSON.stringify(r.card_runs), /Free text|0000-4000/);
});
