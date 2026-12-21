import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  REJECT_REASONS, SERVER_ROUTES, collect, collectorRejectStats, observeServerError, serverRoute,
} from "../src/worker/observability.js";
import { youtubeResponse } from "../src/worker/youtube.js";
import { ERROR_CODES, ERROR_NAMES } from "../src/telemetry/vocab.js";

const SITE = "https://tooldrawer.app";
const PH = { POSTHOG_PROJECT_TOKEN: "synthetic", POSTHOG_REGION: "us" };
const PRIVATE_BITS = ["avery.example", "avery@example.com", "/Users/avery", "secret-query", "Quarterly plan"];

function usage() {
  const points = [];
  return { points, writeDataPoint: (p) => points.push(p) };
}

function capture(t) {
  const bodies = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    bodies.push({ url: String(url), body: init.body });
    return new Response("{}");
  });
  return bodies;
}

function withClock(t, start) {
  let now = start;
  t.mock.method(Date, "now", () => now);
  return { advance: (ms) => { now += ms; } };
}

function privateError() {
  return new TypeError('Failed to fetch https://avery.example/?q=secret-query for avery@example.com at /Users/avery "Quarterly plan"');
}

function assertNoPrivate(text) {
  for (const bit of PRIVATE_BITS) assert.ok(!text.includes(bit), "leaked " + bit);
}

test("serverRoute maps paths to a bounded category and never echoes the path", () => {
  const cases = {
    "/": "home", "/api/events": "events", "/api/panel-events": "panel_events", "/api/youtube/abc": "youtube",
    "/mcp": "mcp", "/mcp/claude": "mcp", "/live-api/panel": "live_panel", "/compare-apps": "compare",
    "/health": "health", "/examples/podcast.mp3": "sample", "/robots.txt": "discovery", "/llms.txt": "discovery",
    "/.well-known/agent-skills/x/SKILL.md": "discovery", "/voice.md": "discovery", "/privacy": "page",
    "/voice": "tool_page", "/claude/voice": "directory", "/fonts/inter.woff2": "asset",
    "/avery@example.com/secret-query": "other", [undefined]: "other",
  };
  for (const [path, want] of Object.entries(cases)) {
    assert.equal(serverRoute(path === "undefined" ? undefined : path), want, path);
  }
  for (const r of SERVER_ROUTES) assert.match(r, /^[a-z_]+$/);
});

test("observeServerError writes a bounded Analytics Engine point and a coalesced PostHog event", async (t) => {
  const bodies = capture(t);
  const clock = withClock(t, 1_000_000_000);
  const ae = usage();
  const jobs = [];
  const ctx = { waitUntil: (p) => jobs.push(p) };
  const env = { MCP_METRICS: "on", MCP_USAGE: ae, APP_METRICS: "on", RELEASE_SHA: "abc123", ...PH };

  observeServerError(env, ctx, "page", privateError(), 500);
  observeServerError(env, ctx, "page", privateError(), 500);
  observeServerError(env, ctx, "page", privateError(), 500);
  await Promise.all(jobs);

  assert.equal(ae.points.length, 3, "Analytics Engine sees every occurrence");
  const [p] = ae.points;
  assert.deepEqual(p.indexes, ["server"]);
  assert.deepEqual(p.blobs, ["server_error", "page", "none", "fetch_failed", "TypeError", "none", "none", "none", "abc123", "error"]);
  assert.deepEqual(p.doubles, [0, 0, 500]);
  assertNoPrivate(JSON.stringify(ae.points));

  assert.equal(bodies.length, 1, "repeats within a minute are folded");
  const first = JSON.parse(bodies[0].body).batch[0];
  assert.equal(first.event, "td_server_error");
  assert.deepEqual(
    Object.keys(first.properties).sort(),
    ["$geoip_disable", "$process_person_profile", "distinct_id", "err_code", "err_name", "release", "repeats", "route", "schema", "status"],
  );
  assert.equal(first.properties.route, "page");
  assert.equal(first.properties.err_name, "TypeError");
  assert.equal(first.properties.err_code, "fetch_failed");
  assert.equal(first.properties.status, 500);
  assert.equal(first.properties.repeats, 0);
  assert.equal(first.properties.release, "abc123");
  assertNoPrivate(bodies[0].body);

  clock.advance(61_000);
  observeServerError(env, ctx, "page", privateError(), 500);
  await Promise.all(jobs);
  assert.equal(bodies.length, 2);
  assert.equal(JSON.parse(bodies[1].body).batch[0].properties.repeats, 2);
});

test("server errors respect probes, switches, labels and the per-minute cap", async (t) => {
  const bodies = capture(t);
  const clock = withClock(t, 2_000_000_000);
  const jobs = [];
  const ctx = { waitUntil: (p) => jobs.push(p) };

  const smoke = usage();
  observeServerError({ PROBE: "smoke", MCP_METRICS: "on", MCP_USAGE: smoke, APP_METRICS: "on", ...PH }, ctx, "home", Error("x"));
  assert.equal(smoke.points.length, 0);

  const off = usage();
  observeServerError({ MCP_USAGE: off, ...PH }, ctx, "home", Error("x"));
  assert.equal(off.points.length, 0, "no Analytics Engine write without MCP_METRICS");

  const audit = usage();
  observeServerError({ PROBE: "audit", MCP_METRICS: "on", MCP_USAGE: audit, MCP_POSTHOG: "on", RELEASE_SHA: "def456", ...PH },
    ctx, "made_up_route", new RangeError("Too large"), 999);
  await Promise.all(jobs);
  assert.equal(audit.points[0].blobs[1], "other");
  assert.equal(audit.points[0].blobs[8], "audit-def456");
  assert.equal(audit.points[0].doubles[2], 500);
  const auditRow = JSON.parse(bodies.at(-1).body).batch[0].properties;
  assert.equal(auditRow.release, "local");
  assert.equal(auditRow.audit_release, "def456");
  assert.equal(auditRow.err_code, "too_large");

  clock.advance(61_000);
  const before = bodies.length;
  for (let i = 0; i < 40; i++) observeServerError({ APP_METRICS: "on", ...PH }, ctx, "asset", Error("e" + i), 400 + i);
  await Promise.all(jobs);
  assert.equal(bodies.length - before, 20, "at most 20 server events per minute per isolate");

  // Never throws, even for odd input.
  observeServerError(undefined, ctx, "home", Error("x"));
  observeServerError({ APP_METRICS: "on", ...PH }, null, "home", null);
  observeServerError({ APP_METRICS: "on", ...PH }, { waitUntil() { throw Error("no"); } }, "page", "string error");
  for (const b of bodies) {
    const row = JSON.parse(b.body).batch[0].properties;
    assert.ok(ERROR_NAMES.includes(row.err_name));
    assert.ok(ERROR_CODES.includes(row.err_code));
  }
});

test("the Worker records a non-MCP exception and rethrows it unchanged", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response("{}"));
  const { default: worker } = await import("../src/worker/index.js");
  const ae = usage();
  const boom = privateError();
  const env = { MCP_METRICS: "on", MCP_USAGE: ae, ASSETS: { fetch: async () => { throw boom; } } };
  await assert.rejects(
    worker.fetch(new Request(SITE + "/.well-known/agent-skills/avery/SKILL.md?secret-query=1"), env, { waitUntil() {} }),
    (err) => err === boom,
  );
  const failures = ae.points.filter((p) => p.blobs[0] === "server_error");
  assert.equal(failures.length, 1);
  assert.equal(failures[0].blobs[1], "discovery");
  assert.equal(failures[0].blobs[3], "fetch_failed");
  assertNoPrivate(JSON.stringify(ae.points));

  // A smoke probe still fails the same way but writes nothing.
  const quiet = usage();
  await assert.rejects(worker.fetch(new Request(SITE + "/.well-known/agent-skills/x", { headers: { "X-ToolDrawer-Probe": "smoke" } }),
    { ...env, MCP_USAGE: quiet }, { waitUntil() {} }));
  assert.equal(quiet.points.length, 0);
});

test("YouTube lookups report unexpected failures with a fixed code and keep the reply", async (t) => {
  const seen = [];
  const failing = async () => { throw privateError(); };
  const res = await youtubeResponse("abcDE123_-4", failing, {}, (err) => seen.push(err));
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), { error: "unavailable" });
  assert.equal(seen.length, 1);

  const upstream = async () => new Response("nope", { status: 502 });
  seen.length = 0;
  await youtubeResponse("abcDE123_-4", upstream, {}, (err) => seen.push(err));
  assert.equal(seen[0].status, 502);

  // A known caption outcome is not a server failure.
  seen.length = 0;
  const blocked = async () => new Response("", { status: 429 });
  const r2 = await youtubeResponse("abcDE123_-4", blocked, {}, (err) => seen.push(err));
  assert.equal(r2.status, 503);
  assert.equal(seen.length, 0);

  // A throwing hook never changes the reply.
  const r3 = await youtubeResponse("abcDE123_-4", failing, {}, () => { throw Error("hook"); });
  assert.equal(r3.status, 503);

  // Through the Worker the failure lands in Analytics Engine as route youtube, status 503.
  t.mock.method(globalThis, "fetch", async () => new Response("bad gateway", { status: 502 }));
  const { default: worker } = await import("../src/worker/index.js");
  const ae = usage();
  const reply = await worker.fetch(new Request(SITE + "/api/youtube/abcDE123_-4"), { MCP_METRICS: "on", MCP_USAGE: ae }, { waitUntil() {} });
  assert.equal(reply.status, 503);
  const point = ae.points.find((p) => p.blobs[0] === "server_error");
  assert.equal(point.blobs[1], "youtube");
  assert.equal(point.blobs[3], "http_502");
  assert.equal(point.doubles[2], 503);
});

function eventsRequest(body, headers = {}) {
  return new Request(SITE + "/api/events", {
    method: "POST",
    headers: { origin: SITE, "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

test("collector rejections are counted by reason and summarised at most once a minute", async (t) => {
  const bodies = capture(t);
  const clock = withClock(t, 3_000_000_000);
  const jobs = [];
  const ctx = { waitUntil: (p) => jobs.push(p) };
  const env = { APP_METRICS: "on", ...PH };

  // Drain anything earlier tests left behind.
  clock.advance(120_000);
  await collect(eventsRequest("{"), env, ctx);
  await Promise.all(jobs.splice(0));
  clock.advance(120_000);
  await collect(eventsRequest("{"), env, ctx);
  await Promise.all(jobs.splice(0));
  bodies.length = 0;
  assert.deepEqual(collectorRejectStats(), {});

  const valid = () => ({ event: "page_viewed", action: "home", tool: "home", surface: "web", edition: "full", visit: randomUUID(), id: randomUUID() });
  assert.equal((await collect(eventsRequest([{ nope: 1 }]), env, ctx)).status, 400);
  assert.equal((await collect(eventsRequest("x".repeat(9000)), env, ctx)).status, 413);
  assert.equal((await collect(eventsRequest([valid()], { origin: "https://avery.example" }), env, ctx)).status, 403);
  assert.equal((await collect(eventsRequest([valid()], { "content-type": "text/plain" }), env, ctx)).status, 415);
  assert.equal((await collect(eventsRequest([valid()]), { ...env, EVENT_LIMIT: { limit: async () => ({ success: false }) } }, ctx)).status, 429);
  assert.equal((await collect(eventsRequest([valid()]), { ...env, RELEASE_SHA: "abc" }, ctx)).status, 503);
  const card = new Request(SITE + "/api/panel-events", { method: "POST", headers: { origin: "null", "content-type": "text/plain" },
    body: JSON.stringify({ ticket: "bad", events: [] }) });
  assert.equal((await collect(card, { ...env, MCP_SESSION_KEY: "k".repeat(32) }, ctx, true)).status, 403);
  const badCardOrigin = new Request(SITE + "/api/panel-events", { method: "POST",
    headers: { origin: "https://avery.example", "content-type": "text/plain" },
    body: JSON.stringify({ ticket: "bad", events: [] }) });
  assert.equal((await collect(badCardOrigin, { ...env, MCP_SESSION_KEY: "k".repeat(32) }, ctx, true)).status, 403);
  const badMsg = { ...valid(), event: "error", action: "ui", err_msg: "mail avery@example.com" };
  assert.equal((await collect(eventsRequest([valid(), { bad: true }, badMsg]), env, ctx)).status, 202);
  // Probes are never counted.
  await collect(eventsRequest("{"), { ...env, PROBE: "audit" }, ctx);
  await collect(eventsRequest("{"), { ...env, PROBE: "smoke" }, ctx);
  await Promise.all(jobs.splice(0));

  assert.deepEqual(collectorRejectStats(), {
    web_schema: 1, web_size: 1, web_origin: 1, web_type: 1, web_rate: 1, web_config: 1, panel_ticket: 1, panel_origin: 1,
    dropped_events: 2, msg_stripped: 1,
  });
  assert.equal(bodies.filter((b) => b.body.includes("td_collector_rejects")).length, 0, "nothing before a minute passes");

  clock.advance(60_000);
  await collect(eventsRequest("{"), env, ctx);
  await Promise.all(jobs.splice(0));
  const summaries = bodies.filter((b) => b.body.includes("td_collector_rejects"));
  assert.equal(summaries.length, 1);
  const row = JSON.parse(summaries[0].body).batch[0];
  assert.equal(row.event, "td_collector_rejects");
  assert.equal(row.properties.web_schema, 2);
  assert.equal(row.properties.panel_ticket, 1);
  assert.equal(row.properties.dropped_events, 2);
  assert.equal(row.properties.window_s, 60);
  assert.equal(row.properties.distinct_id, "tooldrawer-worker");
  assertNoPrivate(summaries[0].body);
  for (const key of Object.keys(row.properties)) {
    const [, reason] = /^(?:web|panel)_(.+)$/.exec(key) || [];
    if (reason) assert.ok(REJECT_REASONS.includes(reason), key);
  }
  assert.deepEqual(collectorRejectStats(), {});
});
