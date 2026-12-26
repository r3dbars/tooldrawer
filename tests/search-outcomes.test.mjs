import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { spawnSync } from "node:child_process";
import { searchQuery, searchReport, searchConsole } from "../scripts/analytics/search-outcomes.mjs";
import { ADOPTION_SQL } from "../scripts/posthog-scope.mjs";

const until = "2026-12-20";
const time = Date.parse("2026-12-18T00:00:00Z") / 1000;
const entry = (id, fields) => ({ distinct_id: id, event: "td_page_viewed", ref_cat: "search", ...fields });
const run = (id, name, action, fields) => ({ distinct_id: id, event: "td_run_" + name, action,
  seq: name === "started" ? 1 : 2, run: "attempt", view_id: "view", tool: "voice", ...fields });
const start = (id, fields) => run(id, "started", "script", fields);
const finish = (id, fields) => run(id, "finished", "ready", fields);

// Exercise the generated joins, groups, window and predicates offline. SQLite
// gets flat property columns and the three HogQL conversions used by the query.
function execute(events, tool) {
  const sql = searchQuery({ until, tool });
  assert.equal(sql.split(ADOPTION_SQL).length, 3);
  const db = new DatabaseSync(":memory:");
  try {
    db.function("toUnixTimestamp", x => x);
    db.function("toString", x => x === null ? null : String(x));
    db.function("toFloat", x => x === null ? null : Number(x));
    const keys = ["timestamp", "distinct_id", "event", "release", "audit_release", "debug", "surface",
      "ref_cat", "via", "device_class", "return_band", "basic", "run", "view_id", "tool", "action", "seq", "err_code"];
    db.exec(`create table events (${keys.join(",")})`);
    const insert = db.prepare(`insert into events values (${keys.map(() => "?")})`);
    for (const event of events) {
      const row = { timestamp: time, release: "abc1234", surface: "web", device_class: "computer", ...event };
      insert.run(...keys.map(k => row[k] ?? null));
    }
    return db.prepare(sql.replaceAll("properties.", "")).all();
  } finally { db.close(); }
}

test("retries count once per visit, with entry device, observed failures and opted-in returns", () => {
  const rows = execute([
    entry("one", { return_band: "week" }), entry("one", { ref_cat: null, return_band: "same_day" }),
    start("one"), finish("one", { action: "failed", err_code: "wasm_memory" }),
    start("one", { run: "retry" }), finish("one", { run: "retry" }),
    start("one", { run: "again" }), finish("one", { run: "again" }),
    entry("two", { return_band: "first" }), start("two", { action: "sample" }), finish("two", { action: "step_complete" }),
    entry("three", { basic: "true", return_band: "week" }), start("three"),
    finish("three", { action: "failed", err_code: "network" }),
    entry("four", { return_band: "unknown", device_class: "iphone" }),
    entry("five", { ref_cat: "ai_chat", return_band: "month" }),
  ]);
  const result = searchReport(rows);
  assert.equal(result.traffic, "unattributed");
  assert.deepEqual(result.channels.search.total, {
    entries: 4, started: 3, results: 2, input_results: 1, failures: 2, device_failures: 1,
    empty: 0, possible_abandonment: 0, possible_abandonment_per_start: 0, cancelled: 0, closed: 0, interrupted: 0, unresolved: 0, banded: 2, returned_7d: 1, return_results: 1, result_per_return: 1,
    result_per_entry: 0.5, device_failure_per_start: 1 / 3, return_per_banded: 0.5,
  });
  assert.equal(result.channels.search.by_device.iphone.return_per_banded, null);
  assert.equal(result.channels.search.by_device.iphone.device_failure_per_start, null);
  assert.equal(result.channels.ai_chat.total.return_per_banded, 0);
  assert.doesNotMatch(JSON.stringify(result), /attempt|retry|view|three|distinct_id/);
});

test("hide or no finish is unresolved, closure and interruption are signals, a restored run can finish", () => {
  const [row] = execute([
    ...["silent", "hidden", "closed", "lost", "restored", "cancel", "empty"].flatMap(id => [entry(id), start(id)]),
    run("hidden", "hidden", "work"), run("closed", "closed", "work"),
    run("lost", "interrupted", "reload", { view_id: "next" }),
    run("restored", "closed", "work"), finish("restored"),
    finish("cancel", { action: "cancelled" }), finish("empty", { action: "empty" }),
  ]);
  assert.equal(row.possible_abandonment, 2);
  assert.equal(row.empty, 1);
  assert.deepEqual([row.started, row.results, row.cancelled, row.unresolved, row.closed, row.interrupted], [7, 1, 1, 4, 1, 1]);
});

test("a successful retry removes the abandonment signal and late endings stay unresolved", () => {
  const [row] = execute([entry("retry"), start("retry"), finish("retry", { action: "cancelled" }),
    start("retry", { run: "next" }), finish("retry", { run: "next" }),
    entry("long"), start("long"), finish("long", { timestamp: time + 86400 })]);
  assert.deepEqual([row.started, row.results, row.cancelled, row.possible_abandonment, row.unresolved], [2, 1, 1, 0, 1]);
});

test("both query legs exclude QA, listing, non-web and out-of-window traffic", () => {
  const qa = [{ debug: "true" }, { audit_release: "abc1234" }, { release: "local" },
    { timestamp: Date.parse("2026-12-14T20:13:01Z") / 1000 }, { surface: "panel" }];
  const events = [...qa, { via: "newsletter" }, { ref_cat: "internal" }, { ref_cat: "direct" },
    { timestamp: Date.parse(until) / 1000 }, { timestamp: time - 28 * 86400 }].map((fields, i) => entry(String(i), fields));
  assert.deepEqual(execute(events), []);
  const [row] = execute(qa.flatMap((fields, i) => [entry(String(i), { timestamp: time - 6 * 86400 }),
    start(String(i), fields), finish(String(i), fields)]));
  assert.equal(row.entries, qa.length);
  assert.equal(row.started, 0);
});

test("ambiguous or unmatched evidence cannot produce success, late starts stay out", () => {
  const [row] = execute([
    entry("earlier"), start("earlier", { timestamp: time - 1 }), finish("earlier"),
    entry("late"), start("late", { timestamp: time + 86400 }), finish("late", { timestamp: time + 86401 }),
    entry("duplicate"), start("duplicate"), finish("duplicate"), finish("duplicate", { action: "failed" }),
    entry("orphan"), finish("orphan"), entry("wrong"), start("wrong"), finish("wrong", { tool: "cutout" }),
    entry("reverse"), start("reverse", { seq: 3 }), finish("reverse"),
    entry("view"), start("view"), finish("view", { view_id: "next" }),
    entry("switch"), start("switch", { tool: "cutout" }), finish("switch", { tool: "cutout" }),
    entry("ambiguous"), entry("ambiguous", { ref_cat: "direct" }), start("ambiguous"), finish("ambiguous"),
  ], "voice");
  assert.deepEqual([row.entries, row.started, row.results, row.unresolved], [8, 4, 0, 4]);
  const last = Date.parse(until) / 1000 - 1;
  assert.equal(execute([entry("cross", { timestamp: last }), start("cross", { timestamp: last }),
    finish("cross", { timestamp: last + 10 })])[0].results, 1);
});

test("aggregate reader rejects impossible counts, extra labels, duplicate cells, mixed windows and partial data", () => {
  const [row] = execute([entry("one")]);
  const response = { columns: Object.keys(row), results: [Object.values(row).map(String)] };
  assert.equal(searchReport(JSON.stringify(response)).channels.search.total.entries, 1);
  assert.equal(searchReport([]).window, null);
  assert.throws(() => searchReport([row, { ...row, tool_scope: "voice", device: "iphone" }]));
  assert.throws(() => searchReport([row, { ...row, since_day: "2026-11-21", until_day: "2026-12-19", device: "iphone" }]));
  for (const input of [[row, row], { ...response, hasMore: true }, ...[
    { results: 1 }, { entries: -1 }, { banded: true }, { returned_7d: 1 }, { device: "private" },
    { query: "private" }, { tool_scope: "unknown" }, { since_day: "2025-01-01" }, { channel: "direct" },
  ].map(change => [{ ...row, ...change }])]) assert.throws(() => searchReport(input));
  for (const args of [{ tool: "unlisted" }, { until: "2026-02-30" }, { until: "2099-01-01" }])
    assert.throws(() => searchQuery(args));
});

test("Search Console accepts only canonical public pages and never joins to outcomes", () => {
  const page = (path, clicks = 2, impressions = 5) => ({ keys: ["https://tooldrawer.app" + path], clicks, impressions });
  const input = { responseAggregationType: "byPage", rows: [page("/voice"), page("/free-text-to-speech", 0, 0),
    page("/voice?td_probe=audit"), page("/unknown"), page("/voice#private"), page(".example.com/voice")] };
  assert.deepEqual(searchConsole(input), { traffic: "unfiltered_search_console", skipped: 4, pages: [
    { page: "voice", clicks: 2, impressions: 5, ctr: 0.4 },
    { page: "free-text-to-speech", clicks: 0, impressions: 0, ctr: null },
  ] });
  for (const rows of [[page("/voice"), page("/voice")], [page("/voice", 5, 1)],
    [{ ...page("/voice"), keys: ["private", "voice"] }]]) assert.throws(() => searchConsole({ ...input, rows }));
  assert.throws(() => searchConsole({ ...input, responseAggregationType: "byProperty" }));
});

test("CLI refuses malformed private input without echoing contents or paths", () => {
  const proc = spawnSync(process.execPath, ["scripts/analytics/search-outcomes.mjs", "--report", "/private/absent-canary.json"],
    { encoding: "utf8" });
  assert.equal(proc.status, 2);
  assert.equal(proc.stdout, "");
  assert.doesNotMatch(proc.stderr, /canary|\/private/);
});
