// Tool search then read_aloud through the real Worker, sent as one JSON-RPC
// batch or as later requests in a continued signed session. PostHog is an
// in-memory sink and any other outbound request fails. Each PostHog delivery
// gets one arrival stamp, as PostHog does, so calls in one batch share it.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { journeys } from "../../scripts/analytics/journeys.mjs";

// html.generated.js is a git-ignored UI build. Replace only that module so the
// test runs on a clean checkout. Protocol and analytics code are unchanged.
const workerDir = new URL("../../src/worker/", import.meta.url);
const generated = new URL("html.generated.js", workerDir).href;
const exported = new Set();
for (const file of readdirSync(workerDir).filter((f) => f.endsWith(".js"))) {
  const source = readFileSync(new URL(file, workerDir), "utf8");
  for (const [, list] of source.matchAll(/import\s*{([^}]*)}\s*from\s*"\.\/html\.generated\.js"/g))
    for (const name of list.split(",").map((n) => n.trim()).filter(Boolean)) exported.add(name);
}
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "./html.generated.js" && context.parentURL?.startsWith(workerDir.href))
      return { url: generated, shortCircuit: true };
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url !== generated) return next(url, context);
    const source = [...exported].map((n) => `export const ${n} = ${n === "CHUNKS" ? "{}" : '"stub"'};`).join("\n");
    return { format: "module", source, shortCircuit: true };
  },
});
const { default: worker } = await import("../../src/worker/index.js");

const KEY = "3c".repeat(32);
const FROM = Date.parse("2026-12-14T20:00:00Z");
const TEXT = "Synthetic note for Mara Quill: the north gate opens at nine.";
const SPEAK = { query: "read this text aloud" };
const HEAR = { query: "transcribe this voice memo" };
const NONE = {
  total: 0, no_matches: 0, with_suggestion: 0, took_top: 0, took_other: 0, took_top_failed: 0,
  took_other_failed: 0, searched_again: 0, no_follow_up: 0, unlinked: 0, ambiguous: 0, gap: 0, cutoff: 0,
};

// One agent connection that echoes the signed Mcp-Session-Id after initialize.
async function connect() {
  const deliveries = [], stray = [], tasks = [];
  const env = {
    MCP_POSTHOG: "on",
    MCP_SESSION_KEY: KEY,
    POSTHOG_REGION: "us",
    POSTHOG_PROJECT_TOKEN: "synthetic",
    RELEASE_SHA: "d".repeat(40),
  };
  const ctx = { waitUntil: (p) => tasks.push(p) };
  let header = null;
  let id = 0;
  async function post(body) {
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      if (url !== "https://us.i.posthog.com/batch/") {
        stray.push(String(url));
        throw Error("offline test");
      }
      deliveries.push(JSON.parse(init.body).batch);
      return new Response(null, { status: 200 });
    };
    try {
      const headers = { "content-type": "application/json", "user-agent": "synthetic-agent/1.0" };
      if (header) headers["mcp-session-id"] = header;
      const response = await worker.fetch(
        new Request("https://tooldrawer.app/mcp", { method: "POST", headers, body: JSON.stringify(body) }),
        env,
        ctx,
      );
      await Promise.all(tasks.splice(0));
      return response;
    } finally {
      globalThis.fetch = realFetch;
    }
  }
  const init = await post({
    jsonrpc: "2.0",
    id: id++,
    method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude-code", version: "2.1.0" } },
  });
  assert.equal(init.status, 200);
  header = init.headers.get("mcp-session-id");
  assert.ok(header);
  assert.equal((await post({ jsonrpc: "2.0", method: "notifications/initialized" })).status, 202);
  return {
    deliveries,
    stray,
    call: (name, args) => ({ jsonrpc: "2.0", id: id++, method: "tools/call", params: { name, arguments: args } }),
    list: () => ({ jsonrpc: "2.0", id: id++, method: "tools/list" }),
    send: async (body) => (await post(body)).json(),
  };
}

// Each journey is one connection: init, then `steps` (a body per request).
const cache = new Map();
function journey(name, steps) {
  if (!cache.has(name))
    cache.set(name, (async () => {
      const c = await connect();
      const replies = [];
      for (const step of steps(c)) replies.push(await c.send(step));
      return { ...c, replies };
    })());
  return cache.get(name);
}
const continued = () => journey("continued", (c) => [c.call("find_tool", SPEAK), c.call("read_aloud", { text: TEXT })]);
const sameBatch = () => journey("batch", (c) => [[c.call("find_tool", SPEAK), c.call("read_aloud", { text: TEXT })]]);
const batchedSearch = () => journey("batched-search", (c) => [[c.list(), c.call("find_tool", SPEAK)], c.call("read_aloud", { text: TEXT })]);
const otherTop = () => journey("other-top", (c) => [c.call("find_tool", HEAR), c.call("read_aloud", { text: TEXT })]);

// Export rows: delivery k arrives at FROM + k seconds (+ an optional skew).
const rows = (deliveries, skew = () => 0) =>
  deliveries.flatMap((batch, k) =>
    batch.map((e, j) => ({
      uuid: e.uuid,
      event: e.event,
      distinct_id: e.properties.distinct_id,
      timestamp: new Date(FROM + k * 1000 + skew(k, j)).toISOString(),
      properties: e.properties,
    })),
  );
const calls = (r) =>
  r.filter((e) => e.event === "$mcp_tool_call").map(({ properties: p }) =>
    [p.$mcp_tool_name, p.route, p.tool, p.outcome, p.top_match, p.batch, p.session_evidence]);
const sessionIds = (r) => new Set(r.map((e) => e.properties.$session_id));
const offered = (reply) => {
  assert.equal(reply.result.isError, undefined);
  assert.equal(reply.result.structuredContent.tab, "voice");
  assert.equal(reply.result.structuredContent.text, TEXT);
  assert.ok(reply.result._meta.ui.resourceUri);
};

test("continued session: search tops voice, a later read_aloud request takes the top choice", async () => {
  const j = await continued();
  assert.deepEqual(j.stray, []);
  const [search, read] = j.replies;
  assert.equal(search.result.structuredContent.readyNow[0].id, "voice");
  offered(read);
  // init, search and read_aloud each arrive in their own delivery.
  assert.deepEqual(j.deliveries.map((d) => d.length), [1, 1, 1]);
  const r = rows(j.deliveries);
  assert.equal(sessionIds(r).size, 1);
  assert.deepEqual(calls(r), [
    ["find_tool", "search", "none", "matches", "voice", false, "continued"],
    ["read_aloud", "direct", "voice", "panel_offered", "none", false, "continued"],
  ]);
  const out = journeys(r);
  assert.deepEqual(out.searches, { ...NONE, total: 1, with_suggestion: 1, took_top: 1 });
  assert.deepEqual(out.sessions, { total: 1, continued: 1, continued_multi_tool: 0 });
  assert.deepEqual(out.rows, { total: 3, valid: 2, duplicates: 0, skipped: 1 });
});

test("same batch: search and read_aloud sent together stay ambiguous in any export order", async () => {
  const j = await sameBatch();
  assert.deepEqual(j.stray, []);
  const [[search, read]] = j.replies;
  assert.equal(search.result.structuredContent.readyNow[0].id, "voice");
  offered(read);
  // One POST, one flush: both calls share a delivery and so an arrival stamp.
  assert.deepEqual(j.deliveries.map((d) => d.length), [1, 2]);
  const r = rows(j.deliveries);
  assert.equal(sessionIds(r).size, 1);
  assert.deepEqual(calls(r), [
    ["find_tool", "search", "none", "matches", "voice", true, "continued"],
    ["read_aloud", "direct", "voice", "panel_offered", "none", true, "continued"],
  ]);
  const [init, ...tie] = r;
  assert.equal(tie[0].timestamp, tie[1].timestamp);
  // The agent sent read_aloud before it saw the suggestion, so the pick is
  // never credited to the search, whichever row the export lists first.
  const ambiguous = { ...NONE, total: 1, with_suggestion: 1, ambiguous: 1 };
  assert.deepEqual(journeys(r).searches, ambiguous);
  assert.deepEqual(journeys([init, tie[1], tie[0]]).searches, ambiguous);
  // Sub-second stamp jitter inside the batch still cannot link the pair.
  for (const ms of [1, 500, 999])
    assert.deepEqual(journeys(rows(j.deliveries, (k, i) => (k === 1 && i === 1 ? ms : 0))).searches, ambiguous);
  assert.deepEqual(journeys(r).sessions, { total: 1, continued: 1, continued_multi_tool: 0 });
});

test("a batched search answered by a later read_aloud request still takes the top choice", async () => {
  const j = await batchedSearch();
  assert.deepEqual(j.stray, []);
  const [[listed, search], read] = j.replies;
  assert.ok(listed.result.tools.some((t) => t.name === "read_aloud"));
  assert.equal(search.result.structuredContent.readyNow[0].id, "voice");
  offered(read);
  assert.deepEqual(j.deliveries.map((d) => d.length), [1, 2, 1]);
  const r = rows(j.deliveries);
  assert.deepEqual(calls(r), [
    ["find_tool", "search", "none", "matches", "voice", true, "continued"],
    ["read_aloud", "direct", "voice", "panel_offered", "none", false, "continued"],
  ]);
  // Only tool calls can tie: tools/list in the same batch does not hide the pick.
  assert.deepEqual(journeys(r).searches, { ...NONE, total: 1, with_suggestion: 1, took_top: 1 });
});

test("continued session: search tops transcribe, so a later read_aloud is another tool, not the top", async () => {
  const j = await otherTop();
  assert.deepEqual(j.stray, []);
  const [search, read] = j.replies;
  const top = search.result.structuredContent.readyNow[0].id;
  assert.equal(top, "transcribe");
  offered(read);
  const r = rows(j.deliveries);
  assert.deepEqual(calls(r), [
    ["find_tool", "search", "none", "matches", "transcribe", false, "continued"],
    ["read_aloud", "direct", "voice", "panel_offered", "none", false, "continued"],
  ]);
  assert.deepEqual(journeys(r).searches, { ...NONE, total: 1, with_suggestion: 1, took_other: 1 });
});

test("one export holding all four overlapping sessions keeps each journey's verdict", async () => {
  const all = await Promise.all([continued(), sameBatch(), batchedSearch(), otherTop()]);
  const ids = all.map((j) => [...sessionIds(rows(j.deliveries))]);
  assert.equal(new Set(ids.flat()).size, 4);
  // Same clock for every session, interleaved by arrival as an export would be.
  const merged = all.flatMap((j) => rows(j.deliveries)).sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  const out = journeys(merged);
  assert.deepEqual(out.searches, { ...NONE, total: 4, with_suggestion: 4, took_top: 2, took_other: 1, ambiguous: 1 });
  assert.deepEqual(out.sessions, { total: 4, continued: 4, continued_multi_tool: 0 });
});
