import test from "node:test";
import assert from "node:assert/strict";
import { handoffs } from "../../scripts/analytics/handoffs.mjs";

let n = 0;
const id = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
const at = s => new Date(Date.UTC(2026, 11, 1, 0, 0, s)).toISOString();
const ev = (event, s, properties, distinct_id) => ({ event, uuid: id(), timestamp: at(s), distinct_id, properties });

const tool = "voice";

// Two Read Aloud panels from two clients, interleaved, plus noise that must not
// be credited to either: an offer nobody answered, a result for a call never
// offered, a standalone run's export, and an export naming the other panel's run.
function scene() {
  const panelA = id(), panelB = id(), callA = id(), callB = id(), runA = id(), runB = id();
  const lone = id(), orphan = id(), standalone = id();
  const legitB = ev("export", 5, { action: "host_confirmed", tool, run: runB, workflow: runB }, panelB);
  const events = [
    ev("$mcp_tool_call", 0, { outcome: "panel_offered", tool, call_id: callA, $mcp_client_name: "claude-desktop" }, id()),
    ev("$mcp_tool_call", 0, { outcome: "panel_offered", tool, call_id: lone, $mcp_client_name: "vscode" }, id()),
    ev("$mcp_tool_call", 1, { outcome: "panel_offered", tool, call_id: callB, $mcp_client_name: "chatgpt" }, id()),
    ev("host", 1, { action: "result", tool, call_id: callA }, panelA),
    ev("host", 2, { action: "result", tool, call_id: callB }, panelB),
    ev("host", 2, { action: "result", tool, call_id: orphan }, panelA),
    ev("run_started", 2, { action: "paste", tool, run: runA, workflow: runA, call_id: callA }, panelA),
    ev("run_started", 3, { action: "paste", tool, run: runB, workflow: runB, call_id: callB }, panelB),
    ev("run_finished", 3, { action: "ready", tool, run: runA, workflow: runA }, panelA),
    ev("run_finished", 4, { action: "ready", tool, run: runB, workflow: runB }, panelB),
    legitB,
    // Panel A starts a run of its own with no call bound and exports it.
    ev("run_started", 6, { action: "file", tool, run: standalone, workflow: standalone }, panelA),
    ev("export", 7, { action: "host_confirmed", tool, run: standalone, workflow: standalone }, panelA),
    // Panel A reports an export naming panel B's run.
    ev("export", 8, { action: "requested", tool, run: runB, workflow: runB }, panelA),
  ];
  return { events, legitB };
}

const series = (r, client) => r.by_client_tool.find(s => s.client === client && s.tool === tool);

test("two panels sharing a tool credit only their own offer and export", () => {
  const { events } = scene();
  const r = handoffs(events);
  assert.equal(r.offered, 3);
  assert.equal(r.result, 2);
  assert.equal(r.run_started, 2);
  assert.equal(r.ended, 2);
  assert.equal(r.endings.ready, 2);
  assert.equal(r.exported, 1);
  assert.deepEqual(
    Object.entries(r.exports).filter(([, v]) => v),
    [["host_confirmed", 1]],
  );
  assert.deepEqual(r.dropped, {});

  assert.deepEqual(series(r, "claude-desktop"), {
    client: "claude-desktop", tool, offered: 1, result: 1, run_started: 1, ended: 1,
    ready: 1, step_complete: 0, host_confirmed: 0, context_sent: 0,
  });
  assert.deepEqual(series(r, "chatgpt"), {
    client: "chatgpt", tool, offered: 1, result: 1, run_started: 1, ended: 1,
    ready: 1, step_complete: 0, host_confirmed: 1, context_sent: 0,
  });
  assert.deepEqual(series(r, "vscode"), {
    client: "vscode", tool, offered: 1, result: 0, run_started: 0, ended: 0,
    ready: 0, step_complete: 0, host_confirmed: 0, context_sent: 0,
  });
});

test("without panel B's own export, no stray export is credited to either panel", () => {
  const { events, legitB } = scene();
  const r = handoffs(events.filter(e => e !== legitB));
  assert.equal(r.run_started, 2);
  assert.equal(r.exported, 0);
  assert.ok(Object.values(r.exports).every(v => v === 0));
  assert.ok(r.by_client_tool.every(s => s.host_confirmed === 0));
  assert.deepEqual(r.dropped, {});
});
