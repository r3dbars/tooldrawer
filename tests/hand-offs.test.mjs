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
