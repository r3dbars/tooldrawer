// Upstream waits: Workers advance the clock only across I/O, so Date.now() on each side of an
// awaited upstream call is the real wait. These tests drive a fake clock that moves only when a
// fake upstream answers, exactly like the Worker runtime.
import test from "node:test";
import assert from "node:assert/strict";
import {
  UPSTREAMS, UPSTREAM_OUTCOMES, UPSTREAM_ROUTES, collect, deliverPostHogRaw, flushUpstreamTiming, observeUpstream,
  upstreamOutcome, upstreamWaitStats, upstreamWaitsPending,
} from "../src/worker/observability.js";

const SITE = "https://tooldrawer.app";
const DSN = "https://" + "a".repeat(32) + "@o1.ingest.sentry.io/1";
const PH = { POSTHOG_PROJECT_TOKEN: "synthetic", POSTHOG_REGION: "us" };
const LABEL = /^[a-z0-9][a-z0-9_.:/-]{0,39}$/;

function usage() {
  const points = [];
  return { points, writeDataPoint: (p) => points.push(p) };
}
function clock(t, start = 5_000_000_000) {
  let now = start;
  t.mock.method(Date, "now", () => now);
  return { advance: (ms) => { now += ms; }, get now() { return now; } };
}
const ctx = () => { const jobs = []; return { jobs, waitUntil: (p) => jobs.push(p), settle: () => Promise.all(jobs.splice(0)) }; };
const env = (extra = {}) => ({ MCP_METRICS: "on", RELEASE_SHA: "abc1234", ...extra });
const upstreamRows = (ae, shape) => ae.points.filter((p) => p.blobs[0] === "upstream" && (!shape || p.blobs[9] === shape));
// Each row holds fixed labels and numbers only: no URL, path, query or body.
function assertBounded(point) {
  assert.deepEqual(point.indexes, ["server"]);
  for (const b of point.blobs) assert.match(b, LABEL);
  assert.ok(UPSTREAM_ROUTES.includes(point.blobs[1]), point.blobs[1]);
  assert.ok(UPSTREAMS.includes(point.blobs[2]), point.blobs[2]);
  assert.ok(UPSTREAM_OUTCOMES.includes(point.blobs[3]), point.blobs[3]);
  for (const d of point.doubles) assert.ok(Number.isFinite(d) && d >= 0);
}
// Drain sums left by other tests in this file.
function drain(c) {
  c.advance(60_000);
  flushUpstreamTiming(env({ MCP_METRICS: "off" }));
  assert.equal(upstreamWaitsPending(), false);
}

test("outcome classes cover statuses and thrown errors", () => {
  assert.equal(upstreamOutcome(200), "2xx");
  assert.equal(upstreamOutcome(206), "2xx");
  assert.equal(upstreamOutcome(308), "3xx");
  assert.equal(upstreamOutcome(404), "4xx");
  assert.equal(upstreamOutcome(503), "5xx");
  assert.equal(upstreamOutcome(0, Object.assign(Error("t"), { name: "TimeoutError" })), "timeout");
  assert.equal(upstreamOutcome(0, TypeError("network")), "transport");
});

test("a sample clip records how long the asset store took, and the clip is unchanged", async (t) => {
  const c = clock(t);
  const { default: worker } = await import("../src/worker/index.js");
  const ae = usage();
  const ASSETS = { fetch: async () => { c.advance(37); return new Response("mp3-bytes", { headers: { "content-type": "audio/mpeg" } }); } };
  const res = await worker.fetch(new Request(SITE + "/examples/podcast.mp3"), env({ MCP_USAGE: ae, ASSETS }), ctx());
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "mp3-bytes");
  const [row] = upstreamRows(ae, "request");
  assertBounded(row);
  assert.deepEqual(row.blobs, ["upstream", "sample", "assets", "2xx", "none", "none", "none", "none", "abc1234", "request"]);
  assert.deepEqual(row.doubles, [37, 1, 200, 37]);

  // A byte range reads the body too, and that read is part of the wait.
  ae.points.length = 0;
  const ranged = { fetch: async () => { c.advance(20); return new Response(new Uint8Array(100)); } };
  const part = await worker.fetch(new Request(SITE + "/examples/clean.mp3", { headers: { range: "bytes=0-9" } }), env({ MCP_USAGE: ae, ASSETS: ranged }), ctx());
  assert.equal(part.status, 206);
  assert.deepEqual(upstreamRows(ae, "request")[0].doubles, [20, 1, 206, 20]);
});

test("a thrown asset fetch is recorded as a transport wait and still rethrows", async (t) => {
  const c = clock(t);
  const { default: worker } = await import("../src/worker/index.js");
  const ae = usage();
  const boom = TypeError("Failed to fetch https://avery.example/secret");
  const ASSETS = { fetch: async () => { c.advance(12); throw boom; } };
  await assert.rejects(worker.fetch(new Request(SITE + "/.well-known/agent-skills/index.json"), env({ MCP_USAGE: ae, ASSETS }), ctx()), (e) => e === boom);
  const [row] = upstreamRows(ae, "request");
  assertBounded(row);
  assert.deepEqual(row.blobs.slice(1, 4), ["discovery", "assets", "transport"]);
  assert.deepEqual(row.doubles, [12, 1, 0, 12]);
  assert.ok(!JSON.stringify(ae.points).includes("avery"));
});

test("a YouTube lookup records the upstream wait, its calls and the longest call", async (t) => {
  const c = clock(t);
  const { default: worker } = await import("../src/worker/index.js");
  const ae = usage();
  // YouTube is busy: a known outcome, 503 to the page, one upstream call of 140 ms.
  t.mock.method(globalThis, "fetch", async () => { c.advance(140); return new Response("", { status: 429 }); });
  const busy = await worker.fetch(new Request(SITE + "/api/youtube/dQw4w9WgXcQ"), env({ MCP_USAGE: ae }), ctx());
  assert.equal(busy.status, 503);
  const [row] = upstreamRows(ae, "request");
  assertBounded(row);
  assert.deepEqual(row.blobs.slice(1, 4), ["youtube", "youtube", "5xx"]);
  assert.deepEqual(row.doubles, [140, 1, 503, 140]);
  assert.equal(ae.points.filter((p) => p.blobs[0] === "server_error").length, 0);

  // A hosted caption origin is its own upstream.
  ae.points.length = 0;
  await worker.fetch(new Request(SITE + "/api/youtube/dQw4w9WgXcQ"),
    env({ MCP_USAGE: ae, CAPTION_ORIGIN: "https://captions.example.com", CAPTION_TOKEN: "f".repeat(64) }), ctx());
  assert.equal(upstreamRows(ae, "request")[0].blobs[2], "caption_origin");

  // An invalid id never reaches an upstream, so nothing is timed.
  ae.points.length = 0;
  const bad = await worker.fetch(new Request(SITE + "/api/youtube/not-an-id"), env({ MCP_USAGE: ae }), ctx());
  assert.equal(bad.status, 400);
  assert.equal(upstreamRows(ae).length, 0);
});

test("an unexpected YouTube failure carries the wait into Analytics Engine, PostHog and Sentry", async (t) => {
  const c = clock(t, 6_000_000_000);
  const { default: worker } = await import("../src/worker/index.js");
  const ae = usage();
  const sent = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (String(url).includes("youtube")) { c.advance(2300); return new Response("bad gateway", { status: 502 }); }
    sent.push({ url: String(url), body: init.body });
    return new Response("{}");
  });
  const k = ctx();
  const reply = await worker.fetch(new Request(SITE + "/api/youtube/dQw4w9WgXcQ"),
    env({ MCP_USAGE: ae, APP_METRICS: "on", SENTRY_DSN: DSN, ...PH }), k);
  await k.settle();
  assert.equal(reply.status, 503);
  const failure = ae.points.find((p) => p.blobs[0] === "server_error");
  assert.deepEqual(failure.doubles, [2300, 0, 503]);
  const ph = sent.filter((s) => s.url.includes("posthog")).map((s) => JSON.parse(s.body).batch[0]).find((e) => e.event === "td_server_error");
  assert.equal(ph.properties.upstream_ms, 2300);
  const sentry = sent.find((s) => s.url.includes("sentry"));
  const item = JSON.parse(sentry.body.split("\n").filter(Boolean)[2]);
  assert.deepEqual(item.extra, { repeats: 0, upstream_ms: 2300 });
  assert.deepEqual(upstreamRows(ae, "request")[0].doubles, [2300, 1, 503, 2300]);
});

test("telemetry delivery and the collector's rate limiter are summed per minute", async (t) => {
  const c = clock(t, 7_000_000_000);
  drain(c);
  // Two PostHog sends, 80 and 220 ms, one Sentry-shaped failure is not needed: PostHog only.
  for (const ms of [80, 220]) await deliverPostHogRaw(env(PH), "{}", async () => { c.advance(ms); return new Response("{}"); });
  await deliverPostHogRaw(env(PH), "{}", async () => { c.advance(3500); throw Object.assign(Error("slow"), { name: "TimeoutError" }); });
  // One collector request that waits 9 ms on the rate limiter.
  const limiter = { limit: async () => { c.advance(9); return { success: true }; } };
  await collect(new Request(SITE + "/api/events", { method: "POST", headers: { origin: SITE, "content-type": "application/json" }, body: "[]" }),
    env({ APP_METRICS: "on", EVENT_LIMIT: limiter }), ctx());
  assert.deepEqual(upstreamWaitStats(), {
    "background|posthog|2xx": { ms: 300, n: 2, max: 220 },
    "background|posthog|timeout": { ms: 3500, n: 1, max: 3500 },
    "events|ratelimit|2xx": { ms: 9, n: 1, max: 9 },
  });

  // Not yet a minute: nothing is written. Probes never flush.
  const ae = usage();
  flushUpstreamTiming(env({ MCP_USAGE: ae }));
  c.advance(60_000);
  flushUpstreamTiming(env({ MCP_USAGE: ae, PROBE: "audit" }));
  assert.equal(ae.points.length, 0);

  // The next ordinary request writes one row per route, upstream and outcome.
  const { default: worker } = await import("../src/worker/index.js");
  await worker.fetch(new Request(SITE + "/health"), env({ MCP_USAGE: ae }), ctx());
  const rows = upstreamRows(ae, "minute");
  assert.equal(rows.length, 3);
  rows.forEach(assertBounded);
  const by = Object.fromEntries(rows.map((r) => [r.blobs.slice(1, 4).join("|"), r.doubles]));
  assert.deepEqual(by["background|posthog|2xx"], [300, 2, 0, 220]);
  assert.deepEqual(by["background|posthog|timeout"], [3500, 1, 0, 3500]);
  assert.deepEqual(by["events|ratelimit|2xx"], [9, 1, 0, 9]);
  assert.equal(upstreamWaitsPending(), false);
});

test("smoke probes, switched-off metrics and unknown labels write nothing", (t) => {
  clock(t);
  const ae = usage();
  observeUpstream(env({ MCP_USAGE: ae, PROBE: "smoke" }), "sample", "assets", { ms: 5, status: 200 });
  observeUpstream(env({ MCP_USAGE: ae, MCP_METRICS: "off" }), "sample", "assets", { ms: 5, status: 200 });
  observeUpstream(env({ MCP_USAGE: ae }), "sample", "https://avery.example", { ms: 5, status: 200 });
  assert.equal(ae.points.length, 0);
  // An unknown route becomes other; waits are clamped to ten minutes.
  observeUpstream(env({ MCP_USAGE: ae, PROBE: "audit", PROBE_RUN: "a1b2c3d4e5" }), "/secret/path", "assets", { ms: 9e9, status: 200 });
  assert.deepEqual(ae.points[0].blobs, ["upstream", "other", "assets", "2xx", "none", "none", "none", "none", "audit-abc1234", "request", "a1b2c3d4e5"]);
  assert.deepEqual(ae.points[0].doubles, [600000, 1, 200, 600000]);
});
