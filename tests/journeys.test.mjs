import test from "node:test";
import assert from "node:assert/strict";
import { journeys, TOOL_IDS, METHODS } from "../scripts/analytics/journeys.mjs";

const tools = new Set(["transcribe", "cutout", "voice"]);
const methods = new Set(["find_tool", "open_tool", "transcribe_audio", "cutout", "read_aloud"]);
const base = Date.parse("2026-12-01T10:00:00.000Z");
// The export closes a day later, so a last reply is a finished visit.
const opts = { tools, methods, minCount: 1, end: base + 24 * 3600 * 1000 };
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
      search("a", 0, "transcribe"),
      open("a", 5, "transcribe"),
      search("b", 0, "transcribe"),
      open("b", 5, "cutout"),
      search("c", 0, "transcribe"),
      search("c", 5, "cutout"),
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
      row("b", 3, { route: "direct", $mcp_tool_name: "transcribe_audio", outcome: "ok", tool: "transcribe" }),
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
  const first = search("a", 0, "transcribe");
  const rows = [
    first,
    { ...first },
    open("a", 3600, "transcribe"),
    search("b", 0, "transcribe"),
    open("b", 0, "transcribe", "panel_offered", { batch: true }),
    { event: "$mcp_tool_call", timestamp: "not a date", properties: { $session_id: "x" } },
    { event: "$pageview", timestamp: first.timestamp, properties: { $session_id: "a" } },
    null,
    row(undefined, 1, { route: "search", outcome: "matches", top_match: "transcribe" }),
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
      open("a", 0, "transcribe"),
      open("a", 5, "transcribe"),
      open("a", 9, "cutout"),
      open("b", 0, "transcribe"),
      open("b", 4, "cutout"),
      open("c", 0, "voice", "panel_offered", { session_evidence: "request" }),
      open("c", 4, "cutout", "panel_offered", { session_evidence: "request" }),
      open("d", 0, "voice"),
      open("d", 4, "voice", "error"),
      open("d", 8, "transcribe"),
    ],
    { ...opts, minCount: 2 },
  );
  assert.equal(r.sessions.total, 4);
  assert.equal(r.sessions.continued, 3);
  assert.equal(r.sessions.continued_multi_tool, 3);
  assert.deepEqual(r.paths.top, { "transcribe > cutout": 2 });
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
      row("sess-secret", 4, { route: "open", $mcp_tool_name: secret, outcome: "ok", tool: "transcribe" }),
      open("sess-secret", 6, "cutout"),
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

// Production call ids are UUIDs, so they never order rows that share a timestamp.
const uuid = (i) => "00000000-0000-4000-8000-" + String(i).padStart(12, "0");
const voice = (s, t, outcome = "panel_offered", extra = {}) => {
  const route = outcome === "-32602" ? "rejected" : "direct";
  return row(s, t, { route, $mcp_tool_name: "read_aloud", outcome, tool: "voice", ...extra });
};

test("calls sharing a batch timestamp are ambiguous in any row order", () => {
  const batch = { batch: true };
  const data = [
    // Two parallel searches, then Read Aloud: either reply could explain it.
    search("a", 0, "voice"),
    ((r) => ({ ...r, properties: { ...r.properties, ...batch } }))(search("a", 0, "transcribe")),
    voice("a", 5),
    // One search, then a parallel batch that includes Voice.
    search("b", 0, "voice"),
    voice("b", 5, "panel_offered", batch),
    open("b", 5, "transcribe", "panel_offered", batch),
    // A rejected call answered in the same batch as another call.
    voice("c", 0, "-32602", batch),
    voice("c", 0, "panel_offered", batch),
    voice("c", 7),
    // Parallel opens produce one path label.
    open("d", 0, "transcribe", "panel_offered", batch),
    open("d", 0, "cutout", "panel_offered", batch),
  ].map((r, i) => ({ ...r, properties: { ...r.properties, call_id: uuid(i) } }));
  const forward = journeys(data, opts);
  assert.deepEqual(journeys([...data].reverse(), opts), forward);
  assert.deepEqual(journeys([data[1], data[0], ...data.slice(2, 9), data[10], data[9]], opts), forward);
  assert.equal(forward.searches.with_suggestion, 3);
  assert.equal(forward.searches.ambiguous, 3);
  assert.equal(forward.searches.took_top + forward.searches.took_other, 0);
  assert.equal(forward.rejections.ambiguous, 1);
  assert.equal(forward.rejections.corrected_same_method, 0);
  assert.deepEqual(forward.paths.top, { "cutout > transcribe": 1, "transcribe > voice": 1 });
});

test("a reply near the end of the export stays unresolved", () => {
  const data = [
    search("a", 0, "voice"),
    voice("b", 20 * 60, "-32602"),
    search("c", 0, "voice"),
    voice("c", 5),
    // The latest row marks the end when no window is given.
    open("z", 45 * 60, "transcribe"),
  ];
  const r = journeys(data, { ...opts, end: undefined });
  assert.equal(r.searches.no_follow_up, 1);
  assert.equal(r.searches.cutoff, 0);
  assert.equal(r.rejections.cutoff, 1);
  assert.equal(r.rejections.no_follow_up, 0);
  assert.equal(r.searches.took_top, 1);
  const early = journeys(data.slice(0, 1), { ...opts, end: new Date(base + 10 * 60 * 1000).toISOString() });
  assert.equal(early.searches.cutoff, 1);
  assert.equal(early.searches.no_follow_up, 0);
  const late = journeys(data, opts);
  assert.equal(late.rejections.no_follow_up, 1);
  assert.equal(late.searches.cutoff + late.rejections.cutoff, 0);
});

test("a failed Voice pick and a rejected search are attributed, not ambiguous", () => {
  const r = journeys(
    [
      search("a", 0, "voice"),
      voice("a", 4, "-32602"),
      search("b", 0, "voice"),
      open("b", 4, "transcribe", "error"),
      search("c", 0, "voice"),
      row("c", 4, { route: "rejected", $mcp_tool_name: "find_tool", outcome: "-32602", tool: "none" }),
      search("d", 0, "voice"),
      open("d", 4, "voice"),
    ],
    opts,
  );
  assert.equal(r.searches.took_top_failed, 1);
  assert.equal(r.searches.took_other_failed, 1);
  assert.equal(r.searches.searched_again, 1);
  assert.equal(r.searches.took_top, 1);
  assert.equal(r.searches.ambiguous, 0);
});

test("a rejection is corrected only when the same method reaches the same tool", () => {
  const bad = (s, t, tool = "voice") =>
    row(s, t, { route: "rejected", $mcp_tool_name: "open_tool", outcome: "-32602", tool });
  const r = journeys(
    [
      // Switching method and failing again is not a recovery.
      voice("a", 0, "-32602"),
      row("a", 3, { route: "rejected", $mcp_tool_name: "open_tool", outcome: "-32602", tool: "voice" }),
      // A method name passed as a tool id validates but opens nothing.
      bad("b", 0),
      open("b", 3, "none", "not_found"),
      bad("c", 0),
      open("c", 3, "transcribe"),
      voice("d", 0, "-32602"),
      voice("d", 3),
      voice("e", 0, "-32602"),
      open("e", 3, "voice"),
      bad("f", 0, "none"),
      open("f", 3, "voice"),
    ],
    opts,
  );
  assert.equal(r.rejections.total, 7);
  assert.equal(r.rejections.failed_again, 2);
  assert.equal(r.rejections.switched_tool, 1);
  assert.equal(r.rejections.switched_method, 1);
  assert.equal(r.rejections.corrected_same_method, 2);
  assert.deepEqual(r.rejections.corrected_by_method, { open_tool: 1, read_aloud: 1 });
  assert.equal(r.rejections.no_follow_up, 1);
});

test("export timestamps without a zone are read as UTC", () => {
  const tz = process.env.TZ;
  process.env.TZ = "America/Chicago";
  try {
    const at = (r, timestamp) => ({ ...r, timestamp });
    const r = journeys(
      [
        // 15 minutes apart in UTC, but local parsing crosses the DST change.
        at(search("a", 0, "voice"), "2026-11-01 01:50:00.000000"),
        at(voice("a", 0), "2026-11-01 02:05:00.000000"),
        // A mixed export must not reorder the pair.
        at(search("b", 0, "voice"), "2026-12-01 10:00:00"),
        at(voice("b", 0), "2026-12-01T10:00:05.000Z"),
      ],
      { ...opts, end: "2026-12-02T00:00:00Z" },
    );
    assert.equal(r.rows.valid, 4);
    assert.equal(r.searches.took_top, 2);
    assert.equal(r.searches.gap, 0);
  } finally {
    if (tz === undefined) delete process.env.TZ;
    else process.env.TZ = tz;
  }
});
