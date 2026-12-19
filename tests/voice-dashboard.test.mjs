import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { QA_WINDOWS, outsideQa, qaWindow, voiceDashboard } from "../scripts/analytics/voice-dashboard.mjs";
import { eventSchema } from "../src/worker/observability.js";
import { ADOPTION_SQL, NOT_DEBUG_SQL } from "../scripts/posthog-scope.mjs";

const script = fileURLToPath(new URL("../scripts/analytics/voice-dashboard.mjs", import.meta.url));
const cli = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
const trends = (d) => d.insights.filter((i) => i.query.kind === "TrendsQuery");
const sql = (d) => d.insights.find((i) => i.query.kind === "DataVisualizationNode").query.source.query;
const known = new Set(["action", ...Object.keys(eventSchema.options), ...eventSchema.binary, ...Object.keys(eventSchema.numeric)]);
// Evaluate the generated HogQL span list the way ClickHouse would for whole UTC seconds.
const excluded = (expression, iso) => {
  const t = Math.floor(Date.parse(iso) / 1000);
  return [...expression.matchAll(/>= (\d+) AND toUnixTimestamp\(timestamp\) < (\d+)/g)].some(
    ([, lo, hi]) => t >= Number(lo) && t < Number(hi),
  );
};

test("every chart says what it counts and where its denominator stops", () => {
  const d = voiceDashboard();
  const names = d.insights.map((i) => i.name);
  assert.equal(new Set(names).size, names.length);
  assert.match(d.dashboard.description, /unless they say runs/);
  assert.match(d.dashboard.description, /release local.*audit_release.*QA windows.*coincident/);
  assert.match(d.dashboard.description, /under 30 runs are anecdotal/);
  for (const insight of d.insights) {
    assert.match(insight.name, /^Voice · /);
    const [, counts] = insight.description.match(/^Counts: (.+?)\. Limits: [A-Z]/) ?? [];
    assert.ok(counts, insight.name);
    if (insight.query.kind !== "TrendsQuery") continue;
    const maths = new Set(insight.query.series.map((s) => s.math));
    if (maths.has("hogql")) assert.match(counts, /runs/, insight.name);
    if (maths.has("total")) assert.match(counts, /events/, insight.name);
    if (maths.has("p95")) assert.match(counts, /95th percentile/, insight.name);
    if (insight.query.series.length > 1) assert.ok(insight.query.series.every((s) => s.custom_name), insight.name);
  }
  const denominators = trends(d).find((i) => i.name === "Voice · Run denominators").query;
  assert.deepEqual(denominators.series.map((s) => s.event), [
    "td_run_started", "td_run_finished", "td_run_finished", "td_playback", "td_playback", "td_export",
  ]);
  assert.ok(denominators.series.every((s) => s.math_hogql === "count(DISTINCT properties.run)"));
  assert.deepEqual(trends(d).find((i) => i.name === "Voice · Runs with blocked playback").query.breakdownFilter,
    denominators.breakdownFilter, "blocked runs and their denominators need the same groups");
});

test("every series is a Voice event with schema actions and excludes local, audit, debug and QA traffic", () => {
  const d = voiceDashboard();
  const qa = outsideQa(QA_WINDOWS);
  const covered = new Set();
  for (const { name, query } of trends(d)) {
    assert.deepEqual(query.dateRange, { date_from: "-30d" });
    for (const p of query.breakdownFilter?.breakdowns ?? []) assert.ok(known.has(p.property), name + " " + p.property);
    for (const s of query.series) {
      const event = s.event.replace(/^td_/, "");
      const actions = eventSchema.actions[event];
      assert.ok(actions, name + " " + s.event);
      const [release, audit, debug, window, tool, ...rest] = s.properties;
      assert.deepEqual(release, { type: "event", key: "release", value: "local", operator: "is_not" });
      assert.deepEqual(audit, { type: "event", key: "audit_release", operator: "is_not_set" });
      assert.deepEqual(debug, { type: "hogql", key: NOT_DEBUG_SQL });
      assert.deepEqual(window, { type: "hogql", key: qa });
      assert.deepEqual(tool, { type: "event", key: "tool", value: "voice", operator: "exact" });
      for (const f of rest) {
        if (f.key === "action") {
          const values = f.operator === "regex" ? f.value.match(/^\^\((.+)\)\$$/)[1].split("|") : [f.value];
          assert.ok(values.every((v) => actions.includes(v)), name + " " + f.value);
          if (f.operator === "regex") for (const v of actions) assert.equal(new RegExp(f.value).test(v), values.includes(v));
          else assert.equal(f.operator, "exact");
          values.forEach((v) => covered.add(event + ":" + v));
        } else {
          assert.ok(eventSchema.binary.has(f.key), name + " " + f.key);
          assert.deepEqual([f.value, f.operator], ["true", "exact"]);
        }
      }
      if (s.math === "p95") assert.ok(Object.hasOwn(eventSchema.numeric, s.math_property));
      else if (s.math === "hogql") assert.equal(s.math_hogql, "count(DISTINCT properties.run)");
      else assert.equal(s.math, "total");
    }
  }
  for (const action of eventSchema.actions.playback) assert.ok(covered.has("playback:" + action), action);
  for (const action of ["requested", "cancelled", "ready", "restored"])
    assert.ok([...covered].some((k) => k.endsWith(":" + action)), action);
});

test("QA windows exclude whole UTC seconds in half-open bounds and keep the gaps", () => {
  assert.deepEqual(QA_WINDOWS.map((w) => w.from.slice(11, 19) + "-" + w.to.slice(11, 19)), [
    "20:13:00-20:14:30", "20:14:30-20:16:55", "20:16:55-20:19:10", "20:48:10-20:51:30", "20:24:00-20:25:58",
    "21:29:40-21:30:15", "21:31:16-21:34:38", "21:39:51-21:41:46", "21:42:16-21:43:47", "21:43:47-21:44:44", "21:46:43-21:47:33", "21:49:17-21:50:20",
    "22:25:36-22:27:36", "22:27:42-22:29:01", "22:29:01-22:30:17",
    "23:38:51-23:41:50", "23:41:54-23:43:21", "23:43:24-23:44:06", "23:44:11-23:45:35", "00:29:17-00:33:44",
  ]);
  assert.ok(QA_WINDOWS.every((w) => /^2026-12-1[45]T/.test(w.from)));
  const qa = outsideQa(QA_WINDOWS);
  assert.match(qa, /^NOT \(\(toUnixTimestamp\(timestamp\) >= 1797279180 AND /);
  const at = (time) => excluded(qa, "2026-12-14T" + time + "Z");
  for (const time of ["20:13:00", "20:14:30.500", "20:19:09.999", "20:24:00", "20:25:57.900"]) assert.ok(at(time), time);
  for (const time of ["20:12:59.999", "20:19:10", "20:23:59.999", "20:25:58"]) assert.ok(!at(time), time);
  assert.ok(!excluded(qa, "2026-12-15T20:14:00Z"));
});

test("the recovery table orders the last start after the last block with the same exclusions", () => {
  const query = sql(voiceDashboard());
  for (const part of [
    "event = 'td_playback' AND properties.tool = 'voice'",
    ADOPTION_SQL + " AND properties.run IS NOT NULL",
    "timestamp >= now() - INTERVAL 30 DAY",
    "maxIf(timestamp, properties.action = 'started') > maxIf(timestamp, properties.action = 'blocked')",
    "HAVING countIf(properties.action = 'blocked') > 0",
    "count() AS runs",
  ]) assert.ok(query.includes(part), part);
  assert.doesNotMatch(query, /;|--/);
});

test("added QA windows are checked before they reach HogQL", () => {
  const added = qaWindow("2026-12-15T10:00:00Z/2026-12-15T10:20:00Z");
  assert.deepEqual(added, { from: "2026-12-15T10:00:00Z", to: "2026-12-15T10:20:00Z", label: "added" });
  for (const bad of [
    "2026-12-15T10:20:00Z/2026-12-15T10:00:00Z",
    "2026-12-15T10:00:00Z/2026-12-15T10:00:00Z",
    "2026-12-15T10:00:00Z/2026-12-16T10:00:01Z",
    "2026-12-15T10:00:00.000Z/2026-12-15T10:20:00Z",
    "2026-12-15 10:00:00/2026-12-15 10:20:00",
    "2026-02-31T10:00:00Z/2026-02-31T10:20:00Z",
    "2026-12-15T10:00:00Z/2026-12-15T10:20:00Z/x",
    "2026-12-15T10:00:00Z/2026-12-15T10:20:00Z') OR 1=1",
    "",
  ]) assert.throws(() => qaWindow(bad), /UTC seconds/, bad);
  const d = voiceDashboard({ qaWindows: [added] });
  const qa = outsideQa([...QA_WINDOWS, added]);
  assert.equal(d.exclusions.qa_windows.length, QA_WINDOWS.length + 1);
  assert.ok(trends(d).every((i) => i.query.series.every((s) => s.properties[3].key === qa)));
  assert.ok(sql(d).includes(qa));
  assert.ok(excluded(qa, "2026-12-15T10:10:00Z"));
  assert.throws(() => voiceDashboard({ qaWindows: [{ from: "2026-12-15T10:00:00Z", to: "soon" }] }), /UTC seconds/);
});

test("the command prints the same payload offline and rejects other arguments", () => {
  const plain = cli();
  assert.equal(plain.status, 0, plain.stderr);
  assert.deepEqual(JSON.parse(plain.stdout), voiceDashboard());
  const added = cli("--qa-window", "2026-12-15T10:00:00Z/2026-12-15T10:20:00Z");
  assert.equal(added.status, 0, added.stderr);
  assert.equal(JSON.parse(added.stdout).exclusions.qa_windows.at(-1).to, "2026-12-15T10:20:00Z");
  for (const args of [["--qa-window"], ["--project", "1"], ["--qa-window", "yesterday"]]) {
    const r = cli(...args);
    assert.equal(r.status, 1, args.join(" "));
    assert.equal(r.stdout, "");
    assert.match(r.stderr, /Usage: node scripts\/analytics\/voice-dashboard\.mjs/);
  }
  assert.doesNotMatch(readFileSync(script, "utf8"), /fetch\(|process\.env|node:(?:https?|net|fs|child_process)/);
});
