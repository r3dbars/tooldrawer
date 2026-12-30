import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import {
  DELIVERY_FAILURE_KINDS, deliveryFailureStats, flushPipelineCounts, forward, observeServerError, observeServerResponse,
  pipelineCountsPending,
} from "../src/worker/observability.js";
import { newQaRun } from "../src/telemetry/qa-run.js";
import { ERROR_CODES } from "../src/telemetry/vocab.js";

const SITE = "https://tooldrawer.app";
const DSN = "https://" + "a".repeat(32) + "@o1.ingest.sentry.io/1";
const PH = { POSTHOG_PROJECT_TOKEN: "synthetic", POSTHOG_REGION: "us" };
const PRIVATE_BITS = ["avery.example", "avery@example.com", "/Users/avery", "secret-query", "Quarterly plan", "SKILL.md"];

function privateError() {
  return new TypeError('Failed to fetch https://avery.example/?q=secret-query for avery@example.com at /Users/avery "Quarterly plan"');
}
function assertNoPrivate(text) {
  for (const bit of PRIVATE_BITS) assert.ok(!text.includes(bit), "leaked " + bit);
}
function usage() {
  const points = [];
  return { points, writeDataPoint: (p) => points.push(p) };
}
function withClock(t, start) {
  let now = start;
  t.mock.method(Date, "now", () => now);
  return { advance: (ms) => { now += ms; } };
}
// A fake network: `reply(url)` picks the answer per destination.
function network(t, reply = () => new Response("{}")) {
  const sent = [];
  const fake = async (url, init) => {
    sent.push({ url: String(url), body: init.body });
    return reply(String(url));
  };
  t.mock.method(globalThis, "fetch", fake);
  return { sent, fake };
}
const ctx = () => { const jobs = []; return { jobs, waitUntil: (p) => jobs.push(p), settle: () => Promise.all(jobs.splice(0)) }; };
const isSentry = (b) => b.url.includes("sentry.io");
const isPostHog = (b) => b.url.includes("posthog.com");
function envelope(body) {
  const [head, type, item] = body.split("\n").filter(Boolean).map((l) => JSON.parse(l));
  return { head, type, item };
}
const releaseEnv = (extra = {}) => ({ APP_METRICS: "on", MCP_METRICS: "on", RELEASE_SHA: "abc1234", SENTRY_DSN: DSN, ...PH, ...extra });

test("a Worker exception reaches Sentry grouped by route, error name and status, with no content", async (t) => {
  withClock(t, 1_000_000_000);
  const { sent } = network(t);
  const { default: worker } = await import("../src/worker/index.js");
  const ae = usage();
  const boom = privateError();
  const c = ctx();
  const env = releaseEnv({ MCP_USAGE: ae, ASSETS: { fetch: async () => { throw boom; } } });
  await assert.rejects(worker.fetch(new Request(SITE + "/.well-known/agent-skills/avery/SKILL.md?secret-query=1"), env, c),
    (err) => err === boom);
  await c.settle();

  const sentry = sent.filter(isSentry);
  assert.equal(sentry.length, 1);
  assert.equal(sentry[0].url, "https://o1.ingest.sentry.io/api/1/envelope/");
  const { head, type, item } = envelope(sentry[0].body);
  assert.equal(head.event_id, item.event_id);
  assert.match(item.event_id, /^[0-9a-f]{32}$/);
  assert.deepEqual(type, { type: "event" });
  assert.deepEqual(item.fingerprint, ["discovery", "TypeError", "500"]);
  assert.equal(item.release, "abc1234");
  assert.equal(item.environment, "production");
  assert.equal(item.level, "error");
  assert.equal(item.message, "td_server_error discovery TypeError 500");
  assert.deepEqual(item.tags, { runtime: "worker", route: "discovery", err_name: "TypeError", err_code: "fetch_failed", status: "500", kind: "thrown" });
  assert.deepEqual(item.extra, { repeats: 0 });
  assert.deepEqual(Object.keys(item).sort(),
    ["environment", "event_id", "extra", "fingerprint", "level", "logger", "message", "platform", "release", "tags", "timestamp"]);
  assertNoPrivate(sentry[0].body);

  // The existing sinks still get it.
  assert.equal(ae.points.filter((p) => p.blobs[0] === "server_error").length, 1);
  assert.equal(sent.filter(isPostHog).filter((b) => b.body.includes("td_server_error")).length, 1);
  for (const b of sent) assertNoPrivate(b.body);
});

test("a 5xx a route returns is recorded in every sink as err_name none, and the reply is unchanged", async (t) => {
  withClock(t, 2_000_000_000);
  const { sent } = network(t);
  const { default: worker } = await import("../src/worker/index.js");
  const ae = usage();
  const c = ctx();
  const env = releaseEnv({ MCP_USAGE: ae, ASSETS: { fetch: async () => new Response("upstream down", { status: 503 }) } });
  const reply = await worker.fetch(new Request(SITE + "/.well-known/agent-skills/avery/SKILL.md?secret-query=1"), env, c);
  await c.settle();
  assert.equal(reply.status, 503);
  assert.equal(await reply.text(), "upstream down");

  const point = ae.points.find((p) => p.blobs[0] === "server_error");
  assert.deepEqual(point.blobs, ["server_error", "discovery", "none", "http_503", "none", "none", "none", "none", "abc1234", "error"]);
  assert.deepEqual(point.doubles, [0, 0, 503]);
  const ph = sent.filter(isPostHog).map((b) => JSON.parse(b.body).batch[0]).find((e) => e.event === "td_server_error");
  assert.equal(ph.properties.err_name, "none");
  assert.equal(ph.properties.err_code, "http_503");
  assert.equal(ph.properties.status, 503);
  const { item } = envelope(sent.find(isSentry).body);
  assert.deepEqual(item.fingerprint, ["discovery", "none", "503"]);
  assert.equal(item.tags.kind, "returned");
  for (const b of sent) assertNoPrivate(b.body);

  // A 4xx is not a server failure.
  const before = sent.length;
  const notFound = await worker.fetch(new Request(SITE + "/.well-known/agent-skills/x"),
    releaseEnv({ MCP_USAGE: ae, ASSETS: { fetch: async () => new Response("", { status: 404 }) } }), c);
  await c.settle();
  assert.equal(notFound.status, 404);
  assert.equal(sent.length, before);
});

test("an MCP request from the audit connector reports a failure in the Sentry audit environment", async (t) => {
  withClock(t, 3_500_000_000);
  const { sent } = network(t);
  const { default: worker } = await import("../src/worker/index.js");
  const c = ctx();
  const env = releaseEnv();
  // A JSON null body is an invalid request, answered as JSON-RPC, not a crash.
  const nullBody = await worker.fetch(new Request(SITE + "/mcp?td_probe=audit", { method: "POST", headers: { "content-type": "application/json" },
    body: "null" }), env, c);
  assert.equal(nullBody.status, 200);
  assert.equal((await nullBody.json()).error.code, -32600);
  const batchNull = await worker.fetch(new Request(SITE + "/mcp?td_probe=audit", { method: "POST", headers: { "content-type": "application/json" },
    body: "[null]" }), env, c);
  assert.equal(batchNull.status, 200);
  // A real handler failure still reaches Sentry in the audit environment. The
  // Worker parses the capped body text itself, so the failing message comes from JSON.parse.
  const text = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { marker: "handler-failure" } });
  const request = new Request(SITE + "/mcp?td_probe=audit", { method: "POST", headers: { "content-type": "application/json" }, body: text });
  const parse = JSON.parse;
  t.mock.method(JSON, "parse", (source, ...rest) => {
    if (source !== text) return parse(source, ...rest);
    const x = { jsonrpc: "2.0", id: 1 };
    Object.defineProperty(x, "method", { get() { throw new TypeError("boom"); } });
    return x;
  });
  await assert.rejects(worker.fetch(request, env, c), TypeError);
  await c.settle();
  const items = sent.filter(isSentry).map((b) => envelope(b.body).item);
  assert.equal(items.length, 1);
  assert.equal(items[0].environment, "audit");
  assert.deepEqual(items[0].fingerprint, ["mcp", "TypeError", "500"]);
  assert.equal(sent.filter(isPostHog).length, 0, "MCP failures add no td_server_error");
});

test("an MCP failure goes to Sentry only, because each call is already in Analytics Engine and PostHog", async (t) => {
  withClock(t, 4_000_000_000);
  const { sent } = network(t);
  const ae = usage();
  const c = ctx();
  const env = releaseEnv({ MCP_USAGE: ae, MCP_POSTHOG: "on" });
  observeServerError(env, c, "mcp", new RangeError("Too large"), 500);
  observeServerResponse(env, c, "mcp", 502);
  await c.settle();
  assert.equal(ae.points.length, 0);
  assert.equal(sent.filter(isPostHog).length, 0);
  const items = sent.filter(isSentry).map((b) => envelope(b.body).item);
  assert.deepEqual(items.map((i) => i.fingerprint), [["mcp", "RangeError", "500"], ["mcp", "none", "502"]]);
  assert.deepEqual(items.map((i) => i.tags.err_code), ["too_large", "http_502"]);
});

test("Worker Sentry events are rate limited like td_server_error and respect probes and switches", async (t) => {
  const clock = withClock(t, 5_000_000_000);
  const { sent } = network(t);
  const c = ctx();
  const env = releaseEnv();
  for (let i = 0; i < 3; i++) observeServerError(env, c, "page", privateError(), 500);
  await c.settle();
  assert.equal(sent.filter(isSentry).length, 1, "repeats within a minute are folded");
  clock.advance(61_000);
  observeServerError(env, c, "page", privateError(), 500);
  await c.settle();
  const sentry = sent.filter(isSentry);
  assert.equal(sentry.length, 2);
  assert.deepEqual(envelope(sentry[1].body).item.extra, { repeats: 2 });

  clock.advance(61_000);
  const before = sent.filter(isSentry).length;
  for (let i = 0; i < 40; i++) observeServerResponse(env, c, "asset", 500 + (i % 100));
  await c.settle();
  assert.equal(sent.filter(isSentry).length - before, 20, "at most 20 Worker Sentry events per minute per isolate");
  for (const b of sent.filter(isSentry)) assert.ok(ERROR_CODES.includes(envelope(b.body).item.tags.err_code));

  // Audit probes go to the audit environment; smoke probes, missing switches or no DSN send nothing.
  clock.advance(61_000);
  sent.length = 0;
  observeServerError({ ...env, PROBE: "audit" }, c, "health", Error("x"), 500);
  observeServerError({ ...env, PROBE: "smoke" }, c, "home", Error("x"), 500);
  observeServerError({ SENTRY_DSN: DSN, RELEASE_SHA: "abc1234" }, c, "home", Error("x"), 500);
  observeServerError(releaseEnv({ SENTRY_DSN: "" }), c, "compare", Error("x"), 500);
  observeServerError(releaseEnv({ SENTRY_DSN: "https://example.com/not-a-dsn" }), c, "sample", Error("x"), 500);
  await c.settle();
  const items = sent.filter(isSentry).map((b) => envelope(b.body).item);
  assert.equal(items.length, 1);
  assert.equal(items[0].environment, "audit");
  assert.equal(items[0].release, "abc1234");
});

const batch = () => [
  { event: "error", action: "model_fetch", tool: "voice", surface: "web", edition: "full", visit: randomUUID(), id: randomUUID(),
    err_name: "TypeError", err_code: "http_503" },
];

test("PostHog and Sentry delivery failures are counted by destination and status class", async (t) => {
  withClock(t, 6_000_000_000);
  const env = { ...PH, SENTRY_DSN: DSN, RELEASE_SHA: "abc1234" };
  const warn = t.mock.method(console, "warn", () => {});
  const answers = [
    [() => new Response("", { status: 503 }), () => { throw new TypeError("fetch failed avery.example"); }],
    [() => new Response("", { status: 401 }), () => { throw new DOMException("The operation timed out.", "TimeoutError"); }],
    [() => new Response("", { status: 302 }), () => new Response("", { status: 500 })],
  ];
  for (const [posthog, sentry] of answers) {
    await forward(env, batch(), async (url) => (String(url).includes("posthog") ? posthog() : sentry()));
  }
  // A broken DSN is a local build failure, not a network one.
  await forward({ ...PH, SENTRY_DSN: "not a url" }, batch(), async () => new Response("{}"));
  assert.deepEqual(deliveryFailureStats(), {
    posthog_5xx: 1, posthog_4xx: 1, posthog_3xx: 1,
    sentry_transport: 1, sentry_timeout: 1, sentry_5xx: 1, sentry_build: 1,
  });
  for (const key of Object.keys(deliveryFailureStats())) {
    const [, dest, kind] = /^(posthog|sentry)_(.+)$/.exec(key);
    assert.ok(dest && DELIVERY_FAILURE_KINDS.includes(kind), key);
  }
  assert.ok(pipelineCountsPending());
  // Log lines carry the destination and a status or class only.
  for (const call of warn.mock.calls) {
    assert.equal(call.arguments[0], "Telemetry delivery failed");
    assert.match(String(call.arguments[1]), /^(posthog|sentry)$/);
    assert.match(String(call.arguments[2]), /^(\d{3}|timeout|transport|build)$/);
    assertNoPrivate(call.arguments.join(" "));
  }
});

test("delivery failures flush once a minute to PostHog, with a Sentry copy when PostHog failed, from any request", async (t) => {
  const clock = withClock(t, 7_000_000_000);
  t.mock.method(console, "warn", () => {});
  const env = releaseEnv();
  // Drain anything left from an earlier count in this process.
  clock.advance(120_000);
  flushPipelineCounts({}, null);
  assert.deepEqual(deliveryFailureStats(), {});

  // PostHog down for one batch.
  await forward(env, batch(), async (url) => (String(url).includes("posthog") ? new Response("", { status: 502 }) : new Response("{}")));
  assert.deepEqual(deliveryFailureStats(), { posthog_5xx: 1 });

  const { sent } = network(t);
  const { default: worker } = await import("../src/worker/index.js");
  const c = ctx();
  // Within the minute nothing is sent, and probes never flush.
  clock.advance(30_000);
  await worker.fetch(new Request(SITE + "/health"), env, c);
  clock.advance(40_000);
  await worker.fetch(new Request(SITE + "/health", { headers: { "X-ToolDrawer-Probe": "smoke" } }), env, c);
  await c.settle();
  assert.equal(sent.length, 0);
  assert.deepEqual(deliveryFailureStats(), { posthog_5xx: 1 });

  // The next ordinary request, on any route, sends the summary.
  await worker.fetch(new Request(SITE + "/health"), env, c);
  await c.settle();
  const summary = sent.filter(isPostHog).map((b) => JSON.parse(b.body).batch[0]);
  assert.equal(summary.length, 1);
  assert.equal(summary[0].event, "td_delivery_failures");
  assert.deepEqual(Object.keys(summary[0].properties).sort(),
    ["$geoip_disable", "$process_person_profile", "distinct_id", "posthog_5xx", "release", "schema", "window_s"]);
  assert.equal(summary[0].properties.posthog_5xx, 1);
  assert.equal(summary[0].properties.window_s, 70);
  assert.equal(summary[0].properties.distinct_id, "tooldrawer-worker");
  const copy = sent.filter(isSentry).map((b) => envelope(b.body).item);
  assert.equal(copy.length, 1);
  assert.equal(copy[0].level, "warning");
  assert.deepEqual(copy[0].fingerprint, ["td_delivery_failures", "posthog"]);
  assert.deepEqual(copy[0].tags, { runtime: "worker", destination: "posthog" });
  assert.deepEqual(copy[0].extra, { posthog_5xx: 1, window_s: 70 });
  assert.deepEqual(deliveryFailureStats(), {});
  assert.equal(pipelineCountsPending(), false);

  // Sentry down only: PostHog carries the count, Sentry gets no copy.
  await forward(env, batch(), async (url) => (String(url).includes("sentry") ? new Response("", { status: 429 }) : new Response("{}")));
  clock.advance(60_000);
  sent.length = 0;
  flushPipelineCounts(env, c);
  await c.settle();
  assert.equal(sent.filter(isSentry).length, 0);
  assert.equal(JSON.parse(sent.find(isPostHog).body).batch[0].properties.sentry_4xx, 1);

  // A summary that cannot be delivered is counted again for the next minute.
  await forward(env, batch(), async () => new Response("", { status: 503 }));
  clock.advance(60_000);
  t.mock.method(globalThis, "fetch", async () => new Response("", { status: 503 }));
  flushPipelineCounts(env, c);
  await c.settle();
  assert.deepEqual(deliveryFailureStats(), { posthog_5xx: 1, sentry_5xx: 1 });
});

test("Workers Logs keep request URLs and invocation details out, and every Worker log line is a fixed label", () => {
  const toml = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");
  const block = /\n\[observability\]\n([\s\S]*?)(?=\n\[(?!observability)|$)/.exec(toml)?.[1] || "";
  assert.match(block, /^enabled = true$/m);
  assert.match(block, /^head_sampling_rate = 1$/m);
  assert.match(block, /^redact_query_string = true$/m);
  assert.match(block, /\[observability\.logs\]\ninvocation_logs = false$/m);
  assert.doesNotMatch(block, /traces|destinations/);

  // The one console call in the Worker logs a destination and a status or class.
  const dir = new URL("../src/worker/", import.meta.url);
  const calls = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".js") || name.includes("generated")) continue;
    const src = readFileSync(new URL(name, dir), "utf8");
    for (const m of src.matchAll(/console\.\w+\([^;]*\);/g)) calls.push(name + ": " + m[0]);
  }
  assert.deepEqual(calls, [
    'observability.js: console.warn("Telemetry delivery failed", service, status === undefined ? kind : status);',
  ]);
});

test("forward sends one 3-line Sentry envelope per failure, cancels upstream bodies, and skips unconfigured PostHog", async (t) => {
  const clock = withClock(t, 8_000_000_000);
  t.mock.method(console, "warn", () => {});
  clock.advance(120_000);
  flushPipelineCounts({}, null);

  // Empty batch sends nothing.
  let fetchCalls = 0;
  await forward({ ...PH, SENTRY_DSN: DSN }, [], async () => { fetchCalls++; return new Response("{}"); });
  assert.equal(fetchCalls, 0);

  // 3 Sentry-worthy events + 1 routine event -> 1 PostHog batch + 3 spec-compliant single-event Sentry envelopes,
  // with every upstream Response.body cancelled (both 200 and non-OK, even if cancel rejects).
  const events = [
    { event: "page_viewed", action: "home", tool: "home", surface: "web", edition: "full", visit: randomUUID(), id: randomUUID() },
    { event: "error", action: "model_fetch", tool: "voice", surface: "web", edition: "full", visit: randomUUID(), id: randomUUID(), err_name: "TypeError", err_code: "http_503" },
    { event: "error", action: "infer", tool: "cutout", surface: "web", edition: "full", visit: randomUUID(), id: randomUUID(), err_name: "RangeError", err_code: "oom" },
    { event: "run_finished", action: "timeout", tool: "transcribe", surface: "web", edition: "full", visit: randomUUID(), id: randomUUID() },
  ];
  const sent = [];
  let cancels = 0;
  await forward({ ...PH, SENTRY_DSN: DSN, RELEASE_SHA: "abc1234" }, events, async (url, init) => {
    sent.push({ url: String(url), body: init.body });
    const status = sent.length === 2 ? 503 : 200;
    const res = new Response('{"ok":true}', { status });
    const origCancel = res.body.cancel.bind(res.body);
    res.body.cancel = () => {
      cancels++;
      if (sent.length === 1) return Promise.reject(new Error("already closed"));
      return origCancel();
    };
    return res;
  });
  assert.equal(sent.filter(isPostHog).length, 1);
  const sentryPosts = sent.filter(isSentry);
  assert.equal(sentryPosts.length, 3, "each Sentry-worthy event gets its own 3-line envelope");
  for (const post of sentryPosts) {
    const lines = post.body.split("\n").filter(Boolean);
    assert.equal(lines.length, 3, "standard 3-line single-event envelope");
    const { head, type, item } = envelope(post.body);
    assert.deepEqual(type, { type: "event" });
    assert.equal(head.event_id, item.event_id, "envelope header event_id matches item event_id");
  }
  assert.equal(cancels, 4, "every upstream Response.body is cancelled cleanly");
  assert.deepEqual(deliveryFailureStats(), { sentry_5xx: 1 }, "cancel rejection does not cause false delivery failure");

  // Unconfigured PostHog skips PostHog completely while still delivering Sentry.
  const noPhSent = [];
  await forward({ SENTRY_DSN: DSN, RELEASE_SHA: "abc1234" }, events.slice(0, 2), async (url, init) => {
    noPhSent.push({ url: String(url), body: init.body });
    return new Response("{}");
  });
  assert.equal(noPhSent.filter(isPostHog).length, 0);
  assert.equal(noPhSent.filter(isSentry).length, 1);

  // Invalid DSN in a multi-error batch records build failure once (no repeated warn spam per item).
  clock.advance(120_000);
  flushPipelineCounts({}, null);
  await forward({ SENTRY_DSN: "not-a-dsn" }, events.slice(1), async () => new Response("{}"));
  assert.deepEqual(deliveryFailureStats(), { sentry_build: 1 });

  // Valid DSN with one malformed event isolates the build error so subsequent valid errors still reach Sentry.
  clock.advance(120_000);
  flushPipelineCounts({}, null);
  const mixed = [
    { event: "error", action: "model_fetch", tool: "voice", surface: "web", edition: "full", visit: randomUUID(), id: null },
    events[2],
  ];
  const isolated = [];
  await forward({ SENTRY_DSN: DSN, RELEASE_SHA: "abc1234" }, mixed, async (url, init) => {
    isolated.push({ url: String(url), body: init.body });
    return new Response("{}");
  });
  assert.equal(isolated.filter(isSentry).length, 1, "valid error still sent after sibling build failure");
  assert.deepEqual(deliveryFailureStats(), { sentry_build: 1 });
});

test("Worker sinks share one validated read of exception fields even when getters change or throw", async t => {
  const { sent } = network(t);
  const c = ctx(), ae = usage();
  const run = newQaRun();
  const env = releaseEnv({ PROBE: "audit", PROBE_RUN: run, MCP_USAGE: ae });
  const nested = { content: [PRIVATE_BITS], toString: () => "timeout" };
  let names = 0, codes = 0;
  observeServerError(env, c, "page", {
    constructor: { get name() { return ++names <= 2 ? "TypeError" : nested; } },
    get code() { return ++codes <= 2 ? "timeout" : nested; },
  });
  observeServerError(env, c, "asset", new Proxy({}, { get() { throw Error("synthetic"); } }));
  await c.settle();
  assertNoPrivate(JSON.stringify({ sent, points: ae.points }));
  assert.deepEqual([names, codes], [1, 1]);
  const expected = [["TypeError", "timeout"], ["other", "unknown"]];
  assert.deepEqual(ae.points.map(p => [p.blobs[4], p.blobs[3]]), expected);
  assert.ok(ae.points.every(p => p.blobs.at(-1) === run));
  const pair = e => [e.err_name, e.err_code];
  assert.deepEqual(sent.filter(isSentry).map(b => pair(envelope(b.body).item.tags)), expected);
  assert.deepEqual(sent.filter(isPostHog).map(b => pair(JSON.parse(b.body).batch[0].properties)), expected);
});

test("MCP and Sentry use the same snapshot and rethrow the original exception", async t => {
  const { sent } = network(t);
  const { default: worker } = await import("../src/worker/index.js");
  const { DEV_FAULT } = await import("../src/worker/dev-fault.js");
  const c = ctx(), run = newQaRun();
  let reads = 0;
  const thrown = { get code() { return ++reads === 1 ? "timeout" : "cancelled"; } };
  const env = releaseEnv({ MCP_POSTHOG: "on", [DEV_FAULT]() { throw thrown; } });
  const request = new Request(SITE + "/mcp?td_probe=audit&td_qa_run=" + run, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  await assert.rejects(worker.fetch(request, env, c), err => err === thrown);
  await c.settle();
  assert.equal(reads, 1);
  const [row] = sent.filter(isPostHog).flatMap(b => JSON.parse(b.body).batch);
  assert.equal(row.properties.qa_run, run);
  assert.equal(row.properties.err_code, "timeout");
  assert.equal(envelope(sent.find(isSentry).body).item.tags.err_code, "timeout");
});
