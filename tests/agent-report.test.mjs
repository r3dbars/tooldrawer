import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { example, report } from "../scripts/agent-report.mjs";
import { exportQuery } from "../scripts/analytics/export.mjs";

test("production event names link to explicit steps and later workflow exports", () => {
  const data = example();
  const [, offer, , start, end, , save] = data;
  const step = structuredClone(start);
  const workflow = start.properties.run;
  start.properties.workflow = workflow;
  step.uuid = randomUUID();
  step.timestamp = end.timestamp;
  step.properties = { action:"step", surface:"panel", tool:"voice", run:randomUUID(), workflow, release:"deadbeef" };
  Object.assign(save.properties, { run:step.properties.run, workflow });
  data.push(step);
  const r = report([...data, offer, {...offer, uuid:randomUUID(), properties:{...offer.properties, release:"local"}}]);
  assert.equal(r.coverage.skipped, 2);
  assert.equal(r.journeys.searches.took_top, 1);
  assert.equal(r.handoffs.run_started, 1);
  assert.equal(r.handoffs.endings.ready, 1);
  assert.equal(r.handoffs.exports.host_confirmed, 1);
  assert.equal(r.runs.rows[0].unknown, 1);
  assert.equal(r.quality.feedback[0].helpful, 1);
  assert.doesNotMatch(JSON.stringify(r), new RegExp(workflow));
  step.distinct_id = randomUUID();
  end.properties.tool = "redact";
  const mismatch = report(data);
  assert.equal(mismatch.handoffs.exported, 0);
  assert.equal(mismatch.handoffs.ended, 0);
});

test("stateless searches are unlinked and audit rows and arbitrary values never reach output", () => {
  const data = example();
  const canary = "private-canary-8432";
  data[0].properties.session_evidence = "request";
  data[1].properties.$mcp_client_name = canary;
  data[1].properties.audit_release = "abcd123";
  data[4].properties.tool = canary;
  data[5].properties.text = canary;
  const r = report(data, data);
  assert.equal(r.handoffs.offered, 0);
  assert.equal(r.journeys.searches.unlinked, 1);
  assert.equal(r.journeys.searches.no_follow_up, 0);
  assert.doesNotMatch(JSON.stringify(r), /private-canary|[a-f0-9]{8}-[a-f0-9]{4}-4/);
  assert.throws(() => report({results:data, hasMore:true}));
});

test("a rise in starts missing endings survives the comparison", () => {
  const samples = Array.from({length:100}, () => example());
  const r = report(samples.flatMap((rows,i) => i < 40 ? rows.slice(0,4) : rows), samples.flat());
  assert.equal(r.regression.regressions[0].kind, "unfinished");
  assert.equal(r.regression.regressions[0].current.count, 40);
  assert.equal(r.runs.rows[0].unknown, 40);
});

test("projected PostHog columns work with both complete windows", () => {
  const data = example().map(({properties,...row}) => ({...row,...properties}));
  const columns = [...new Set(data.flatMap(row => Object.keys(row)))];
  assert.equal(report({columns,results:data.map(r => columns.map(k => r[k] ?? null))}).handoffs.ended, 1);
  assert.match(exportQuery(), /INTERVAL 7 DAY/);
  assert.match(exportQuery(true), /INTERVAL 14 DAY/);
  assert.doesNotMatch(exportQuery(), /SELECT \*|\bperson\b|\$(?:ip|current_url)|arguments|\btext\b/);
});

test("connector results preserve booleans and numeric types and reject partial rows", async () => {
  const { columns } = await import("../scripts/analytics/export.mjs");
  const rows = example().map(({properties,...row}) => ({...row,...properties, $mcp_session_id:properties.$session_id}));
  rows[1].$mcp_client_name = "claude-code";
  const results = ["<taxonomy_warnings></taxonomy_warnings>", columns.join("|"),
    ...rows.map(r => columns.map(k => r[k] === false ? "False" : r[k] ?? "(null)").join("|"))].join("\n");
  const r = report({results});
  assert.equal(r.clients["claude-code"].continued,1);
  assert.deepEqual(r.handoffs.by_client_tool, [{
    client:"claude-code",tool:"voice",offered:1,result:1,run_started:1,ended:1,
    ready:1,step_complete:0,host_confirmed:1,context_sent:0,
  }]);
  assert.equal(r.journeys.searches.took_top, 1);
  assert.equal(r.runs.rows[0].p95_ms, 1500);
  assert.equal(r.handoffs.ended, 1);
  assert.throws(() => report({results:results + "\n..."}));
});

test("ChatGPT release advice isolates stale runs even when only one receipt lacks a build", () => {
  const build = "f".repeat(12);
  const run = () => {
    const [, , , start, end] = example();
    const playback = {...end, uuid:randomUUID(), event:"td_playback", properties:{...end.properties, action:"started"}};
    for (const row of [start,end,playback]) Object.assign(row.properties, {client:"openai", app_build:build});
    return [start,end,playback];
  };
  const stale = run(), mixed = run();
  delete stale[2].properties.app_build;
  stale[2].properties.action = "blocked";
  mixed[0].properties.app_build = "a".repeat(12);
  const data = [...run(), ...stale, ...mixed];
  const r = report(data, null, {build});
  assert.equal(r.chatgpt_voice.runs, 1);
  assert.equal(r.chatgpt_voice.started, 1);
  assert.equal(r.chatgpt_voice.blocked_without_start, 0);
  assert.equal(r.chatgpt_panels.stale_or_unknown.runs, 2);
  assert.equal(r.chatgpt_panels.stale_or_unknown.blocked_without_start, 1);
  assert.equal(report(data).chatgpt_voice.runs, 3);
  assert.throws(() => report(data, null, {build:"bad"}));
});

test("rows without a release are skipped even before the first valid release", async () => {
  const { columns } = await import("../scripts/analytics/export.mjs");
  const data = example();
  delete data[0].properties.release;
  data[1].properties.release = null;
  const r = report(data);
  assert.deepEqual([r.coverage.accepted, r.coverage.skipped], [data.length - 2, 2]);
  assert.equal(r.journeys.searches.total, 0);

  const flat = data.map(({properties,...row}) => ({...row,...properties}));
  const results = ["<taxonomy_warnings></taxonomy_warnings>", columns.join("|"),
    ...flat.map(row => columns.map(k => row[k] === false ? "False" : row[k] ?? "(null)").join("|"))].join("\n");
  assert.deepEqual([report({results}).coverage.accepted, report({results}).coverage.skipped], [data.length - 2, 2]);
  const projected = [...new Set(flat.flatMap(row => Object.keys(row))), "release"];
  const arrays = report({columns:projected, results:flat.map(row => projected.map(k => row[k] ?? null))});
  assert.deepEqual([arrays.coverage.accepted, arrays.coverage.skipped], [data.length - 2, 2]);
});

test("diagnostic events never count as accepted run rows", () => {
  const data = example();
  const base = data[0];
  const diagnostics = [
    ["td_error", { action: "model_fetch", err_name: "TypeError" }],
    ["td_model_load", { action: "cache_hit", model_id: "kokoro" }],
    ["td_panel", { action: "mount" }],
    ["td_control", { action: "voice.play" }],
  ].map(([event, props]) => ({ ...structuredClone(base), uuid: randomUUID(), event,
    properties: { ...structuredClone(base.properties), ...props } }));
  const plain = report(data), mixed = report([...data, ...diagnostics]);
  assert.equal(mixed.coverage.accepted, plain.coverage.accepted);
  assert.equal(mixed.coverage.accepted + mixed.coverage.skipped, data.length + diagnostics.length);
});

test("projected debug flags exclude the same rows as nested properties on both windows", () => {
  const columns = ["uuid", "timestamp", "distinct_id", "event", "release", "debug"];
  const rows = example().map((e, i) => ({ ...e, properties: { ...e.properties, debug: [true, "tRuE", "TRUE", "true", false, "false", null][i] } }));
  const projected = { columns, results: rows.map(e => columns.map(k => e[k] ?? e.properties[k])) };
  const { coverage } = report(projected, rows);
  assert.equal(coverage.skipped, 4);
  assert.equal(coverage.baseline_skipped, 4);
  assert.match(exportQuery(), /properties.`debug` AS `debug`/);
});
