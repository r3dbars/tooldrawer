import test from "node:test";
import assert from "node:assert/strict";
import { verifyVoice } from "../../scripts/analytics/voice.mjs";

const sha = "c".repeat(40), from = "2026-12-14T20:00:00Z", to = "2026-12-14T20:10:00Z";
const uuid = (prefix, n) => `${prefix}-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const visitor = uuid("11111111", 1), server = uuid("22222222", 1), call = uuid("33333333", 1);
const runs = [uuid("44444444", 1), uuid("44444444", 2)];
const takes = {
  nova: {chunks: 2, reused: [0, 1], player: "web_audio", save: "save_on_edit_only"},
  george: {chunks: 6, reused: [0, 5], player: "stream", save: "save_then_decline_on_first"},
};

// One offered call, then two takes in one visit. saves[i] lists the export
// actions the panel reports for take i, in arrival order.
function receipts(recipe, saves) {
  const {chunks, reused, player} = takes[recipe], rows = [];
  const add = (event, props) => rows.push({uuid: uuid("00000000", rows.length + 1),
    timestamp: new Date(Date.parse(from) + 1000 * rows.length).toISOString(),
    distinct_id: visitor, event, release: sha, tool: "voice", ...props});
  add("$mcp_tool_call", {distinct_id: server, surface: "mcp", $mcp_client_name: "openai",
    $mcp_tool_name: "read_aloud", call_id: call, outcome: "panel_offered"});
  runs.forEach((run, i) => {
    const panel = (event, action, extra = {}) =>
      add(event, {surface: "panel", client: "openai", run, action, ...extra});
    panel("td_run_started", "script");
    panel("td_run_finished", "ready",
      {chunks, reused: reused[i], edited: i > 0, silent: false, audio_s: 6, ms: 420});
    panel("td_playback", "started", {ms: 500, player});
    if (recipe === "george") panel(...[["td_action_taken", "copy_failed"], ["td_host", "context_sent"]][i]);
    for (const action of saves[i]) panel("td_export", action);
  });
  return rows;
}
const check = (recipe, saves) => verifyVoice(receipts(recipe, saves), sha, from, to, recipe);

test("positive control: one requested save with one host receipt on the edited take passes", () => {
  const r = check("nova", [[], ["requested", "host_confirmed"]]);
  assert.deepEqual(r.failed_checks, []);
  assert.equal(r.panel_checks_passed, true);
  assert.equal(r.out_of_scope, 0);
  assert.deepEqual([r.runs[1].requested, r.runs[1].confirmed, r.runs[1].exports_paired], [1, 1, true]);
});

test("nova rejects a missing, unrequested, duplicate or misplaced host export receipt", () => {
  for (const [name, saves] of [
    ["request without a receipt", [[], ["requested"]]],
    ["receipt without a request", [[], ["host_confirmed"]]],
    ["two receipts for one request", [[], ["requested", "host_confirmed", "host_confirmed"]]],
    ["the save pair repeated", [[], ["requested", "host_confirmed", "requested", "host_confirmed"]]],
    ["receipt on the first take only", [["requested", "host_confirmed"], []]],
  ]) {
    const r = check("nova", saves);
    assert.equal(r.panel_checks_passed, false, name);
    assert.deepEqual(r.failed_checks, [takes.nova.save], name);
  }
});

test("george rejects a missing or duplicated host receipt around the first-take decline", () => {
  for (const [name, saves] of [
    ["first request never confirmed", [["requested", "requested", "declined"], []]],
    ["two receipts for the first request", [["requested", "host_confirmed", "host_confirmed", "requested", "declined"], []]],
    ["second receipt instead of the decline", [["requested", "host_confirmed", "requested", "host_confirmed"], []]],
    ["receipt but no request or decline", [["host_confirmed"], []]],
  ]) {
    const r = check("george", saves);
    assert.equal(r.panel_checks_passed, false, name);
    assert.deepEqual(r.failed_checks, [takes.george.save], name);
  }
});

test("a host receipt row exported twice with the same event ID is refused", () => {
  const rows = receipts("nova", [[], ["requested", "host_confirmed"]]);
  assert.throws(() => verifyVoice([...rows, {...rows.at(-1)}], sha, from, to, "nova"),
    /duplicate event ID/);
});
