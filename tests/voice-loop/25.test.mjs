import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { verifyVoice } from "../../scripts/analytics/voice.mjs";

const SHA = "a".repeat(40), OTHER = "b".repeat(40);
const FROM = "2026-12-14T21:00:00Z", TO = "2026-12-14T21:05:00Z";
const ready = (chunks, reused) => ({ chunks, reused, edited: reused > 0, silent: false, audio_s: 6, ms: 400 });

// [second, event, action, take, props]. Take -1 is the server-side panel offer.
const OFFER = [5, "$mcp_tool_call", null, -1];
const RECIPES = {
  nova: [OFFER,
    [10, "run_started", "script", 0], [11, "run_finished", "ready", 0, ready(2, 0)],
    [12, "playback", "started", 0, { ms: 500, player: "web_audio" }],
    [30, "run_started", "script", 1], [31, "run_finished", "ready", 1, ready(2, 1)],
    [32, "playback", "started", 1, { ms: 300, player: "web_audio" }],
    [40, "export", "requested", 1], [45, "export", "host_confirmed", 1]],
  george: [OFFER,
    [10, "run_started", "script", 0], [12, "run_finished", "ready", 0, ready(6, 0)],
    [13, "playback", "started", 0, { ms: 1700, player: "stream" }],
    [20, "export", "requested", 0], [22, "export", "host_confirmed", 0],
    [24, "export", "requested", 0], [26, "export", "declined", 0], [28, "action_taken", "copy_failed", 0],
    [40, "run_started", "script", 1], [41, "run_finished", "ready", 1, ready(6, 5)],
    [42, "playback", "started", 1, { ms: 400, player: "stream" }], [50, "host", "context_sent", 1]],
  retry: [
    [10, "run_started", "script", 0], [11, "run_finished", "cancelled", 0, { ms: 1400, reused: 0 }],
    [20, "run_started", "script", 1], [22, "playback", "started", 1, { ms: 1900, player: "stream" }],
    [25, "run_finished", "ready", 1, ready(6, 0)]],
};

// visitOf(take) picks which panel visit emits a take; patch(take, event, action) overrides row fields.
// A stray take 2 reuses take 1's run ID, so only its visit can separate them.
function build(recipe, { visitOf = () => 0, patch = () => ({}), extra = [] } = {}) {
  const visits = [randomUUID(), randomUUID(), randomUUID()], runs = [randomUUID(), randomUUID()];
  runs[2] = runs[1];
  const rows = [...RECIPES[recipe], ...extra].map(([s, event, action, take, props]) => {
    const base = { uuid: randomUUID(), timestamp: new Date(Date.parse(FROM) + s * 1000).toISOString(),
      release: SHA, tool: "voice" };
    const row = take === -1
      ? { ...base, distinct_id: randomUUID(), event, $mcp_client_name: "openai", $mcp_tool_name: "read_aloud",
        outcome: "panel_offered", call_id: randomUUID() }
      : { ...base, distinct_id: visits[visitOf(take)], event: "td_" + event, action, surface: "panel",
        client: "openai", run: take === null ? null : runs[take], ...props };
    return { ...row, ...patch(take, event, action) };
  });
  return rows.sort((x, y) => x.timestamp.localeCompare(y.timestamp));
}

const verify = (recipe, rows, sha = SHA) => verifyVoice(rows, sha, FROM, TO, recipe);
function rejected(recipe, rows, check, label, sha) {
  const r = verify(recipe, rows, sha);
  assert.equal(r.panel_checks_passed, false, `${recipe}: ${label}`);
  assert.ok(r.failed_checks.includes(check), `${recipe}: ${label} should fail ${check}, got ${r.failed_checks}`);
  return r;
}

test("each clean single-release, single-visit recipe passes, so later failures come from the blend", () => {
  for (const recipe of Object.keys(RECIPES)) {
    const r = verify(recipe, build(recipe));
    assert.deepEqual(r.failed_checks, [], recipe);
    assert.equal(r.panel_checks_passed, true, recipe);
    assert.equal(r.out_of_scope, 0, recipe);
    const visit = recipe === "retry" ? 1 : 2; // The offer's server-side ID takes visit 1 when present.
    assert.deepEqual(r.runs.map(x => x.visit), [visit, visit], recipe);
  }
});

test("a second take or offer from another release cannot complete the recipe under either SHA", () => {
  for (const recipe of Object.keys(RECIPES)) {
    const blends = {
      "second take on another release": t => t === 1 ? { release: OTHER } : {},
      "second take is an audit replay": t => t === 1 ? { audit_release: OTHER } : {},
      "only the second finish on another release": (t, e) => t === 1 && e === "run_finished" ? { release: OTHER } : {},
      "first take on another release": t => t === 0 ? { release: OTHER } : {},
    };
    if (recipe !== "retry") blends["offer from another release"] = t => t === -1 ? { release: OTHER } : {};
    for (const [label, patch] of Object.entries(blends)) {
      const rows = build(recipe, { patch });
      const r = rejected(recipe, rows, "export_scope", label);
      assert.ok(r.out_of_scope > 0, `${recipe}: ${label}`);
      // Scoring the same blend as the other release must not pass either.
      if (!label.includes("audit")) rejected(recipe, rows, "export_scope", label + " (other SHA)", OTHER);
    }
  }
});

test("rows from another surface, host or MCP client cannot stand in for a panel take", () => {
  for (const recipe of Object.keys(RECIPES)) {
    const blends = {
      "second take on the standalone web surface": t => t === 1 ? { surface: "web" } : {},
      "second take on the MCP surface": t => t === 1 ? { surface: "mcp" } : {},
      "second take in another host's panel": t => t === 1 ? { client: "claude" } : {},
      "first take's finish on the web surface": (t, e) => t === 0 && e === "run_finished" ? { surface: "web" } : {},
      "second take from another tool": t => t === 1 ? { tool: "audiobook" } : {},
    };
    if (recipe !== "retry") blends["offer from another MCP client"] =
      t => t === -1 ? { $mcp_client_name: "claude-desktop" } : {};
    for (const [label, patch] of Object.entries(blends))
      assert.ok(rejected(recipe, build(recipe, { patch }), "export_scope", label).out_of_scope > 0);
  }
});

test("takes from unconnected panel visits never add up to a complete recipe", () => {
  for (const recipe of Object.keys(RECIPES)) {
    // Each take is complete in its own visit; together they would satisfy every per-take check.
    const split = rejected(recipe, build(recipe, { visitOf: t => t }), "two_runs_one_visit", "takes in two visits");
    assert.equal(split.runs.length, 2, recipe);
    assert.notEqual(split.runs[0].visit, split.runs[1].visit, recipe);

    const stray = {
      "an extra complete take": [[60, "run_started", "script", 2], [61, "run_finished", "ready", 2, ready(2, 0)],
        [62, "playback", "started", 2, { ms: 500, player: "web_audio" }]],
      "playback only": [[60, "playback", "started", 2, { ms: 500, player: "stream" }]],
      "host context only": [[60, "host", "context_sent", 2]],
    };
    for (const [label, extra] of Object.entries(stray)) {
      const r = rejected(recipe, build(recipe, { extra, visitOf: t => t === 2 ? 1 : 0 }), "two_runs_one_visit",
        "complete recipe plus another visit with " + label);
      assert.equal(r.runs.length, 3, recipe + ": " + label);
    }

    const unbound = build(recipe, { extra: [[60, "run_started", "script", null]] });
    rejected(recipe, unbound, "unbound_events", "a run start with no run ID");
  }
});

test("a second visit borrowing the first take's run ID stays a separate run", () => {
  // The first take's exports and copy failure arrive from another visit under the same run ID.
  const STRAY = randomUUID();
  const moved = (t, e) => t === 0 && ["export", "action_taken"].includes(e) ? { distinct_id: STRAY } : {};
  const r = rejected("george", build("george", { patch: moved }), "two_runs_one_visit", "borrowed run ID");
  assert.equal(r.runs.length, 3);
  const first = r.runs.find(x => x.outcome === "ready" && x.reused === 0);
  assert.deepEqual([first.requested, first.confirmed, first.declined, first.copy_failed], [0, 0, 0, 0]);
});
