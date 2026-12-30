import test from "node:test";
import assert from "node:assert/strict";
import { plan, publish, contains, saveable } from "../scripts/posthog-publish.mjs";
import * as people from "../scripts/people-dashboard.mjs";
import { ADOPTION_FILTERS, ADOPTION_SQL } from "../scripts/posthog-scope.mjs";
import { eventSchema } from "../src/worker/event-schema.js";

test("every definition has one name, a dashboard and a description PostHog accepts", () => {
  const { boards, insights } = plan();
  assert.equal(new Set(insights.map(i => i.name)).size, insights.length);
  const names = new Set(boards.map(b => b.name));
  for (const i of insights) {
    assert.ok(i.dashboards.length && i.dashboards.every(d => names.has(d)), i.name);
    assert.ok(i.description.length <= 400, i.name);
  }
  // Every dashboard script's charts are planned, so none is left unsaved.
  for (const b of boards) assert.ok(insights.some(i => i.dashboards.includes(b.name)), b.name);
});

test("the top dashboard answers what people do, without local, audit or debug traffic", () => {
  const { insights } = plan();
  const top = insights.filter(i => i.dashboards.includes(people.dashboard.name)).map(i => i.name);
  assert.deepEqual(top.sort(), [...people.order].sort());
  for (const want of [/^Time to first value · By tool/, /^Time to first value · By client/, /^Time to first value · By device/,
    /first words/, /Gaps while streaming/, /Runs started, finished and failed by tool/, /MCP tool calls by client and tool/, /Errors by stage/])
    assert.ok(top.some(n => want.test(n)), String(want));
  for (const t of people.insights) {
    const q = t.query.source.query;
    assert.ok(q.includes(ADOPTION_SQL), t.name);
    for (const [, name] of q.matchAll(/event='td_([a-z_]+)'/g)) assert.ok(Object.hasOwn(eventSchema.actions, name), name);
    for (const [, a] of q.matchAll(/properties\.action IN \(([^)]*)\)/g))
      for (const [, v] of a.matchAll(/'([a-z_]+)'/g)) assert.ok(eventSchema.actions.run_finished.includes(v), v);
  }
  // Check each read, including subqueries and definitions kept off the dashboards.
  for (const i of [...insights, ...plan().parked]) {
    if (i.query.kind === "TrendsQuery") {
      for (const s of i.query.series) assert.deepEqual(s.properties.slice(0, ADOPTION_FILTERS.length), ADOPTION_FILTERS, i.name);
      continue;
    }
    const sql = i.query.source.query;
    const reads = sql.split(/\bFROM events\b/i).slice(1);
    assert.ok(reads.length && reads.every(read => read.includes(ADOPTION_SQL)), i.name);
  }
  assert.match(ADOPTION_SQL, /release != 'local'.*audit_release IS NULL.*debug.*toUnixTimestamp\(timestamp\)/);
});

test("a saved query matches when PostHog only added defaults around it", () => {
  const def = { kind: "TrendsQuery", series: [{ event: "td_ttfv", properties: [{ key: "release" }] }] };
  const saved = { kind: "InsightVizNode", source: { ...def, filterTestAccounts: false, series: [{ ...def.series[0], math: "total" }] } };
  assert.ok(contains(saved, saveable(def)));
  assert.ok(!contains(saved, saveable({ ...def, series: [{ event: "td_ttfv", properties: [] }] })));
  const table = { kind: "DataVisualizationNode", source: { kind: "HogQLQuery", query: "SELECT 1" } };
  assert.equal(saveable(table), table);
});

// A small in-memory PostHog: dashboards, saved insights and the query endpoint.
function fakePostHog(seed = []) {
  const dashboards = [], insights = seed.map(i => ({ ...i })), calls = [];
  let next = 100;
  const reply = (status, body) => ({ ok: status < 300, status, headers: { get: () => null }, text: async () => JSON.stringify(body) });
  const fetch = async (url, { method, headers, body }) => {
    const path = new URL(url).pathname.replace(/^\/api\/projects\/\d+\//, "");
    const data = body && JSON.parse(body);
    calls.push({ method, path, auth: headers.Authorization });
    if (method === "GET" && path === "dashboards/") return reply(200, { results: dashboards, next: null });
    if (method === "POST" && path === "dashboards/") { const d = { id: next++, ...data }; dashboards.push(d); return reply(201, d); }
    const board = /^dashboards\/(\d+)\/$/.exec(path);
    if (board && method === "GET") {
      const id = +board[1];
      return reply(200, { id, tiles: insights.filter(i => i.dashboards.includes(id)).map(i => ({ id: i.id + 1e6, insight: { name: i.name }, layouts: {} })) });
    }
    if (board && method === "PATCH") return reply(200, {});
    if (method === "GET" && path === "insights/") return reply(200, { results: insights, next: null });
    if (method === "POST" && path === "insights/") { const i = { id: next++, ...data }; insights.push(i); return reply(201, i); }
    const one = /^insights\/(\d+)\/$/.exec(path);
    if (one && method === "PATCH") { Object.assign(insights.find(i => i.id === +one[1]), data); return reply(200, {}); }
    if (method === "POST" && path === "query/")
      return reply(200, { results: data.query.kind === "HogQLQuery" ? [["voice", 3]] : [{ data: [0, 2] }] });
    return reply(404, { detail: "Not found" });
  };
  return { fetch, dashboards, insights, calls };
}

test("publishing twice saves each chart once and the second run changes nothing", async () => {
  const key = "phx_synthetic_key_for_tests";
  const usage = plan().insights.find(i => i.name === "ToolDrawer · Starts by tool");
  // One chart already exists on a dashboard the scripts do not know about.
  const api = fakePostHog([{ id: 7, name: usage.name, description: "old", query: saveable(usage.query), dashboards: [42] }]);
  const lines = [];
  const first = await publish({ key, apply: true, fetch: api.fetch, log: l => lines.push(l) });
  const total = plan().insights.length;
  assert.equal(api.insights.length, total);
  assert.equal(new Set(api.insights.map(i => i.name)).size, total);
  assert.equal(api.dashboards.length, plan().boards.length);
  assert.equal(first.insights.filter(i => i.action === "created").length, total - 1);
  const kept = api.insights.find(i => i.id === 7);
  assert.equal(kept.description, usage.description);
  assert.ok(kept.dashboards.includes(42), "keeps dashboards it was already on");
  assert.ok(api.insights.every(i => i.saved !== false));
  // Trends are wrapped the way PostHog stores them.
  assert.ok(api.insights.every(i => ["InsightVizNode", "DataVisualizationNode"].includes(i.query.kind)));

  const writes = api.calls.length;
  const second = await publish({ key, apply: true, fetch: api.fetch, log: l => lines.push(l) });
  assert.ok(second.insights.every(i => i.action === "unchanged"), second.insights.find(i => i.action !== "unchanged")?.name);
  const after = api.calls.slice(writes).filter(c => c.method !== "GET" && c.path !== "query/");
  assert.deepEqual(after.map(c => c.path).filter(p => p.startsWith("insights")), []);
  assert.equal(api.insights.length, total);
  // The key goes only into the Authorization header, never into output.
  assert.ok(api.calls.every(c => c.auth === "Bearer " + key));
  assert.ok(lines.every(l => !l.includes(key)));
});

test("a read-only check writes nothing and a missing key stops before any request", async () => {
  const api = fakePostHog();
  const r = await publish({ key: "k", apply: false, fetch: api.fetch, log: () => {} });
  assert.ok(r.insights.every(i => i.action === "would create"));
  assert.ok(api.calls.every(c => c.method === "GET" || c.path === "query/"));
  await assert.rejects(publish({ key: "", fetch: api.fetch, log: () => {} }), /POSTHOG_PERSONAL_API_KEY/);
});

test("parked charts stay in code with a reason and are never published", () => {
  const { insights, parked } = plan();
  assert.ok(parked.length > 0);
  const published = new Set(insights.map(i => i.name));
  for (const p of parked) {
    assert.ok(!published.has(p.name), p.name);
    assert.ok(p.reason.length > 20 && p.reason.length <= 400, p.name);
    assert.ok(p.query, p.name);
  }
  // The MCP duration chart reads 0 under the Worker clock, so it is parked, not shown.
  assert.ok(parked.some(p => p.name === "MCP · Processing time" && /Worker clock/.test(p.reason)));
  // Transcription seconds sums a basic field, so it can have production data.
  const seconds = insights.find(i => i.name === "ToolDrawer · Transcription seconds");
  assert.equal(seconds.query.series[0].math_property, "audio_s");
});

test("a check counts the events behind each chart and names why a saved chart would change", async () => {
  const parkedName = plan().parked[0].name;
  const starts = plan().insights.find(i => i.name === "ToolDrawer · Starts by tool");
  const p95 = plan().insights.find(i => i.query.series?.[0]?.math === "p95");
  const api = fakePostHog([
    { id: 7, name: starts.name, description: "old", query: saveable(starts.query), dashboards: [] },
    { id: 8, name: parkedName, description: "x", query: {}, dashboards: [] },
  ]);
  const lines = [];
  const r = await publish({ key: "k", apply: false, fetch: api.fetch, log: l => lines.push(l) });
  const s = r.insights.find(i => i.name === starts.name);
  assert.equal(s.action, "would update");
  assert.deepEqual(s.why, ["description"]);
  assert.equal(s.events, 2);
  // A percentile chart is counted again with math total, so a flat zero is told apart from no events.
  const q = r.insights.find(i => i.name === p95.name);
  assert.equal(q.events, 2);
  const totals = api.calls.filter(c => c.path === "query/").length;
  assert.ok(totals > plan().insights.length, "percentile charts run a second, counting query");
  assert.equal(r.parked.find(p => p.name === parkedName).action, "parked");
  assert.match(lines.at(-1), /^\d+ published charts: \d+ with data, \d+ all zero, \d+ empty, 0 failed\. \d+ parked, 0 still on a dashboard\.$/);
  assert.ok(api.calls.every(c => c.method === "GET" || c.path === "query/"), "a check writes nothing");
});

test("--prune takes a parked chart off managed dashboards only, and never deletes it", async () => {
  const parkedName = plan().parked[0].name;
  const api = fakePostHog();
  await publish({ key: "k", apply: true, fetch: api.fetch, log: () => {} });
  const board = api.dashboards[0].id;
  api.insights.push({ id: 900, name: parkedName, description: "x", query: {}, dashboards: [board, 4242] });
  const check = await publish({ key: "k", apply: false, fetch: api.fetch, log: () => {} });
  assert.deepEqual(check.parked.find(p => p.name === parkedName).on, [board]);
  assert.equal(check.parked.find(p => p.name === parkedName).action, "would detach");
  const plain = await publish({ key: "k", apply: true, fetch: api.fetch, log: () => {} });
  assert.equal(plain.parked.find(p => p.name === parkedName).action, "would detach", "--apply alone keeps parked tiles");
  const pruned = await publish({ key: "k", apply: true, prune: true, fetch: api.fetch, log: () => {} });
  assert.equal(pruned.parked.find(p => p.name === parkedName).action, "detached");
  const kept = api.insights.find(i => i.id === 900);
  assert.deepEqual(kept.dashboards, [4242], "keeps dashboards the publisher does not manage");
  assert.ok(!api.calls.some(c => c.method === "DELETE"));
});
