import test from "node:test";
import assert from "node:assert/strict";
import { journeys, TOOL_IDS, METHODS } from "../scripts/analytics/journeys.mjs";

const tools = new Set(["caption", "redact", "voice"]);
const methods = new Set(["find_tool", "open_tool", "caption", "redact", "read_aloud"]);
const opts = { tools, methods, minCount: 1 };
const base = Date.parse("2026-12-01T10:00:00.000Z");
let n = 0;
function row(session, sec, props, extra = {}) {
  n++;
  return {
    uuid: "u" + n,
    timestamp: new Date(base + sec * 1000).toISOString(),
    event: "$mcp_tool_call",
    distinct_id: "person-" + session,
    properties: { $session_id: session, session_evidence: "continued", call_id: n, ...props },
    ...extra,
  };
}
const search = (s, t, top, outcome = "matches") =>
  row(s, t, { route: "search", $mcp_tool_name: "find_tool", outcome, top_match: top ?? "none", tool: "none" });
const open = (s, t, tool, outcome = "panel_offered", extra = {}) =>
  row(s, t, { route: "open", $mcp_tool_name: "open_tool", outcome, tool, ...extra });

test("search followed by the top suggestion, another tool or a new search", () => {
  const r = journeys(
    [
      search("a", 0, "caption"),
      open("a", 5, "caption"),
      search("b", 0, "caption"),
      open("b", 5, "redact"),
      search("c", 0, "caption"),
      search("c", 5, "redact"),
      search("d", 0, null, "no_matches"),
    ],
    opts,
  );
  assert.equal(r.searches.total, 5);
  assert.equal(r.searches.took_top, 1);
  assert.equal(r.searches.took_other, 1);
  assert.equal(r.searches.searched_again, 1);
  assert.equal(r.searches.no_matches, 1);
  assert.equal(r.searches.with_suggestion, 4);
  assert.equal(r.searches.no_follow_up, 1);
});

test("rejection corrected with the same method, switched or failed again", () => {
  const bad = (s, t, method = "open_tool") =>
    row(s, t, { route: "rejected", $mcp_tool_name: method, outcome: "-32602", tool: "none" });
  const r = journeys(
    [
      bad("a", 0),
      open("a", 3, "voice"),
      bad("b", 0),
      row("b", 3, { route: "direct", $mcp_tool_name: "caption", outcome: "ok", tool: "caption" }),
      bad("c", 0),
      bad("c", 3),
    ],
    opts,
  );
  assert.equal(r.rejections.total, 4);
  assert.equal(r.rejections.corrected_same_method, 1);
  assert.equal(r.rejections.switched_method, 1);
  assert.equal(r.rejections.failed_again, 1);
  assert.equal(r.rejections.no_follow_up, 1);
  assert.deepEqual(r.rejections.corrected_by_method, { open_tool: 1 });
});

test("duplicates, gaps, batch ties and malformed rows are not attributed", () => {
  const first = search("a", 0, "caption");
  const rows = [
    first,
    { ...first },
    open("a", 3600, "caption"),
    search("b", 0, "caption"),
    open("b", 0, "caption", "panel_offered", { batch: true }),
    { event: "$mcp_tool_call", timestamp: "not a date", properties: { $session_id: "x" } },
    { event: "$pageview", timestamp: first.timestamp, properties: { $session_id: "a" } },
    null,
    row(undefined, 1, { route: "search", outcome: "matches", top_match: "caption" }),
  ];
  const r = journeys(rows, opts);
  assert.equal(r.rows.total, 9);
  assert.equal(r.rows.duplicates, 1);
  assert.equal(r.rows.skipped, 4);
  assert.equal(r.searches.gap, 1);
  assert.equal(r.searches.ambiguous, 1);
  assert.equal(r.searches.took_top, 0);
});

test("multi-tool paths only count continued sessions and fold rare paths", () => {
  const r = journeys(
    [
      open("a", 0, "caption"),
      open("a", 5, "caption"),
      open("a", 9, "redact"),
      open("b", 0, "caption"),
      open("b", 4, "redact"),
      open("c", 0, "voice", "panel_offered", { session_evidence: "request" }),
      open("c", 4, "redact", "panel_offered", { session_evidence: "request" }),
      open("d", 0, "voice"),
      open("d", 4, "voice", "error"),
      open("d", 8, "caption"),
    ],
    { ...opts, minCount: 2 },
  );
  assert.equal(r.sessions.total, 4);
  assert.equal(r.sessions.continued, 3);
  assert.equal(r.sessions.continued_multi_tool, 3);
  assert.deepEqual(r.paths.top, { "caption > redact": 2 });
  assert.equal(r.paths.suppressed, 1);
});

test("output carries no raw ids, text or unlisted values", () => {
  const secret = "my tax return for jane@example.com";
  const r = journeys(
    [
      row("sess-secret", 0, {
        route: "search",
        $mcp_tool_name: secret,
        outcome: "matches",
        top_match: secret,
        query: secret,
      }),
      row("sess-secret", 2, { route: "open", $mcp_tool_name: secret, outcome: "-32602", tool: secret }),
      row("sess-secret", 4, { route: "open", $mcp_tool_name: secret, outcome: "ok", tool: "caption" }),
      open("sess-secret", 6, "redact"),
    ],
    opts,
  );
  const text = JSON.stringify(r);
  for (const leak of [secret, "sess-secret", "person-", "u1", "2026-12"]) assert.ok(!text.includes(leak), leak);
  assert.equal(r.rejections.switched_method, 1);
});

test("default allowlists come from the live catalog", () => {
  assert.ok(TOOL_IDS.size > 0 && METHODS.has("find_tool") && METHODS.has("open_tool"));
  assert.ok(!TOOL_IDS.has("none") && !TOOL_IDS.has("home"));
  assert.deepEqual(journeys(undefined).rows, { total: 0, valid: 0, duplicates: 0, skipped: 0 });
});
