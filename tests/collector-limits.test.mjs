import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { collect, collectorRejectStats } from "../src/worker/observability.js";
import { issueTicket } from "../src/worker/panel-ticket.js";
import worker from "../src/worker/index.js";

const SITE = "https://tooldrawer.app";
const PH = { POSTHOG_PROJECT_TOKEN: "synthetic", POSTHOG_REGION: "us" };

// A Cloudflare rate limit binding within one period: a fixed budget per key.
function limiter(limit) {
  const used = new Map();
  return { limit: async ({ key }) => { used.set(key, (used.get(key) || 0) + 1); return { success: used.get(key) <= limit }; }, used };
}
// The limits in wrangler.toml, so the tests follow the deployed numbers.
const toml = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");
const configured = name => +new RegExp(`name = "${name}"[^\\[]*?limit = (\\d+), period = 60`).exec(toml)[1];

const event = (visit, extra = {}) => ({ event: "page_viewed", action: "home", tool: "home", surface: "web", edition: "full",
  visit, id: randomUUID(), ...extra });
function post(events, ip = "198.51.100.7", headers = {}) {
  return new Request(SITE + "/api/events", { method: "POST",
    headers: { origin: SITE, "content-type": "application/json", "CF-Connecting-IP": ip, ...headers },
    body: JSON.stringify(events) });
}
function capture(t) {
  const bodies = [];
  t.mock.method(globalThis, "fetch", async (url, init) => { bodies.push({ url: String(url), body: init.body }); return new Response("{}"); });
  return bodies;
}
const ctx = () => { const jobs = []; return { jobs, waitUntil: p => jobs.push(p) }; };

test("the deployed budgets are a per-visit limit under a larger per-address cap", () => {
  const visit = configured("EVENT_LIMIT"), address = configured("EVENT_IP_LIMIT");
  assert.ok(visit >= 120, "a busy page sends a batch every half second at most");
  assert.ok(address > visit && address <= 600, "one address stays bounded");
});

test("many cards and a website tab behind one address keep every event under heavy use", async t => {
  capture(t);
  // Twelve cards plus a website tab, each sending 59 events in batches of up to eight at once.
  const views = Array.from({ length: 13 }, () => randomUUID());
  const batches = views.flatMap(v => Array.from({ length: 8 }, (_, i) => Array.from({ length: i < 7 ? 8 : 3 }, () => event(v))));
  assert.equal(batches.reduce((n, b) => n + b.length, 0), 13 * 59);
  const deliver = async env => {
    const c = ctx();
    const replies = await Promise.all(batches.map(b => collect(post(b), env, c)));
    await Promise.all(c.jobs);
    return replies.reduce((n, r, i) => n + (r.status === 202 ? batches[i].length : 0), 0);
  };
  const env = { APP_METRICS: "on", RELEASE_SHA: "abc123", ...PH,
    EVENT_LIMIT: limiter(configured("EVENT_LIMIT")), EVENT_IP_LIMIT: limiter(configured("EVENT_IP_LIMIT")) };
  assert.equal(await deliver(env), 13 * 59);
  // The previous single limit of 60 requests per address dropped part of the same load.
  assert.ok(await deliver({ APP_METRICS: "on", RELEASE_SHA: "abc123", ...PH, EVENT_LIMIT: limiter(60) }) < 13 * 59);
});

test("one noisy page cannot use up another page's budget at the same address", async t => {
  capture(t);
  const env = { APP_METRICS: "on", ...PH, EVENT_LIMIT: limiter(120), EVENT_IP_LIMIT: limiter(300) };
  const noisy = randomUUID(), quiet = randomUUID();
  const statuses = [];
  for (let i = 0; i < 130; i++) statuses.push((await collect(post([event(noisy)]), env, ctx())).status);
  assert.equal(statuses.filter(s => s === 202).length, 120);
  assert.equal(statuses.at(-1), 429);
  assert.equal((await collect(post([event(quiet)]), env, ctx())).status, 202);
  // The visit budget is per address, so the same visit ID from elsewhere is separate.
  assert.equal((await collect(post([event(noisy)], "203.0.113.9"), env, ctx())).status, 202);
});

test("a rate limiter that fails is answered with 503, which the page retries, and not as a bad report", async t => {
  const bodies = capture(t);
  const broken = { limit: async () => { throw new Error("synthetic limiter failure"); } };
  let now = 8_000_000_000;
  t.mock.method(Date, "now", () => now);
  for (const limits of [{ EVENT_LIMIT: broken }, { EVENT_LIMIT: broken, EVENT_IP_LIMIT: limiter(300) }, { EVENT_LIMIT: limiter(120), EVENT_IP_LIMIT: broken }]) {
    now += 120_000; // Each kind of server error is reported once a minute.
    const points = [], c = ctx(), refused = collectorRejectStats();
    const env = { APP_METRICS: "on", RELEASE_SHA: "abc123", MCP_METRICS: "on", MCP_USAGE: { writeDataPoint: point => points.push(point) }, ...PH, ...limits };
    assert.equal((await worker.fetch(post([event(randomUUID())]), env, c)).status, 503);
    await Promise.all(c.jobs);
    assert.deepEqual(collectorRejectStats(), refused);
    assert.deepEqual(points.filter(p => p.blobs[0] === "server_error").map(p => p.blobs[1]), ["events"]);
    const sent = bodies.splice(0).flatMap(b => JSON.parse(b.body).batch);
    assert.deepEqual(sent.map(e => [e.event, e.properties.route, e.properties.status]), [["td_server_error", "events", 503]]);
  }
  // A body that breaks off or is not JSON is still the sender's.
  const env = { APP_METRICS: "on", ...PH, EVENT_LIMIT: limiter(120), EVENT_IP_LIMIT: limiter(300) };
  const cut = new Request(SITE + "/api/events", { method: "POST", headers: { origin: SITE, "content-type": "application/json" }, body: '[{"event":' });
  assert.equal((await worker.fetch(cut, env, ctx())).status, 400);
});

test("rotating visit IDs still stops at the address cap", async t => {
  capture(t);
  const env = { APP_METRICS: "on", ...PH, EVENT_LIMIT: limiter(120), EVENT_IP_LIMIT: limiter(300) };
  let accepted = 0;
  for (let i = 0; i < 320; i++) if ((await collect(post([event(randomUUID())]), env, ctx())).status === 202) accepted++;
  assert.equal(accepted, 300);
  // An invalid visit shares one bucket instead of making new ones.
  const other = { APP_METRICS: "on", ...PH, EVENT_LIMIT: limiter(120), EVENT_IP_LIMIT: limiter(300) };
  for (let i = 0; i < 3; i++) await collect(post([{ visit: "not-a-uuid-" + i }]), other, ctx());
  assert.deepEqual([...other.EVENT_LIMIT.used.keys()], ["198.51.100.7|none"]);
});

test("without the address cap the visit limit keys on the address, as before", async t => {
  capture(t);
  const env = { APP_METRICS: "on", ...PH, EVENT_LIMIT: limiter(2) };
  const codes = [];
  for (let i = 0; i < 3; i++) codes.push((await collect(post([event(randomUUID())]), env, ctx())).status);
  assert.deepEqual(codes, [202, 202, 429]);
  assert.deepEqual([...env.EVENT_LIMIT.used.keys()], ["198.51.100.7"]);
});

test("an audit mark in the body labels the batch like the probe header and is never forwarded", async t => {
  const bodies = capture(t);
  const env = { APP_METRICS: "on", RELEASE_SHA: "abc123", ...PH, EVENT_LIMIT: limiter(100), EVENT_IP_LIMIT: limiter(100) };
  const send = async (events, headers) => {
    const c = ctx();
    const env2 = headers ? Object.assign(Object.create(env), { PROBE: "audit" }) : env;
    const reply = await collect(post(events, undefined, headers), env2, c);
    await Promise.all(c.jobs);
    const sent = bodies.splice(0).filter(b => b.url.includes("posthog")).map(b => b.body).join("");
    return { reply, sent };
  };
  const visit = randomUUID();
  // A report sent as the page closes: no header, but the page remembered it is a probe.
  const closing = await send([event(visit, { probe: "audit" }), event(visit, { event: "lifecycle", action: "exit", probe: "audit" })]);
  assert.equal(closing.reply.status, 202);
  assert.equal(closing.reply.headers.get("X-Accepted-Events"), "2");
  const rows = JSON.parse(closing.sent).batch;
  assert.equal(rows.length, 2);
  for (const r of rows) {
    assert.equal(r.properties.release, "local");
    assert.equal(r.properties.audit_release, "abc123");
  }
  assert.doesNotMatch(closing.sent, /"probe"/);
  assert.equal(closing.reply.headers.get("X-ToolDrawer-Probe"), "audit");
  assert.match(closing.reply.headers.get("Access-Control-Expose-Headers"), /X-ToolDrawer-Probe/);

  // Ordinary traffic keeps its release, and any other mark value is dropped without effect.
  for (const extra of [{}, { probe: "smoke" }, { probe: "yes" }]) {
    const plain = await send([event(randomUUID(), extra)]);
    assert.equal(plain.reply.status, 202);
    const [row] = JSON.parse(plain.sent).batch;
    assert.equal(row.properties.release, "abc123");
    assert.equal(row.properties.audit_release, undefined);
    assert.doesNotMatch(plain.sent, /"probe"/);
    assert.equal(plain.reply.headers.get("X-ToolDrawer-Probe"), null);
  }

  // A request with the probe header tells the page, so later reports carry the mark.
  const headed = await send([event(randomUUID())], { "X-ToolDrawer-Probe": "audit" });
  assert.equal(headed.reply.headers.get("X-ToolDrawer-Probe"), "audit");
  assert.equal(JSON.parse(headed.sent).batch[0].properties.release, "local");
});

test("a probe-marked failure reaches Sentry in the audit environment and its receipt reconciles one to one", async t => {
  const bodies = capture(t);
  const { reconcileSentry } = await import("../scripts/analytics/sentry-receipts.mjs");
  const release = "abc1234def";
  const env = { APP_METRICS: "on", RELEASE_SHA: release, ...PH, SENTRY_DSN: "https://" + "a".repeat(32) + "@o1.ingest.sentry.io/1",
    EVENT_LIMIT: limiter(100), EVENT_IP_LIMIT: limiter(100) };
  const visit = randomUUID(), run = randomUUID();
  // Sent as the page closes: no probe header, only the page's own mark.
  const batch = [
    event(visit, { probe: "audit" }),
    event(visit, { event: "error", action: "model_fetch", tool: "voice", err_name: "TypeError", err_code: "http_503", status: 503, probe: "audit" }),
    event(visit, { event: "run_finished", action: "failed", tool: "voice", run, probe: "audit" }),
  ];
  const c = ctx();
  const reply = await collect(post(batch), env, c);
  await Promise.all(c.jobs);
  assert.equal(reply.status, 202);
  assert.equal(reply.headers.get("X-Accepted-Events"), "3");
  const sent = bodies.splice(0);
  assert.doesNotMatch(sent.map(b => b.body).join(""), /"probe"/);
  const events = sent.filter(b => b.url.includes("posthog")).flatMap(b => JSON.parse(b.body).batch);
  assert.equal(events.length, 3);
  for (const e of events) {
    assert.equal(e.properties.release, "local");
    assert.equal(e.properties.audit_release, release);
  }
  // One Sentry envelope per failure; the page view never goes to Sentry.
  const rows = sent.filter(b => b.url.includes("sentry")).map(b => {
    const parts = b.body.split("\n").filter(Boolean).map(line => JSON.parse(line));
    const item = parts.find(p => "environment" in p);
    return { event_id: parts[0].event_id, release: item.release, environment: item.environment };
  });
  assert.equal(rows.length, 2);
  for (const row of rows) assert.deepEqual([row.release, row.environment], [release, "audit"]);

  const audit = reconcileSentry(events, rows, { environment: "audit" });
  assert.equal(audit.failures, 2);
  assert.equal(audit.verified, 2);
  assert.equal(audit.ok, true);
  // The same rows never pass as production evidence.
  assert.equal(reconcileSentry(events, rows).ok, false);
});

test("the collector echoes the same audit run it forwards on the first unmarked event", async t => {
  const bodies = capture(t);
  const env = { APP_METRICS: "on", ...PH, RELEASE_SHA: "abc123", EVENT_LIMIT: limiter(100), MCP_SESSION_KEY: randomUUID() };
  const query = "a1b2c3d4e5", header = "k3j4h5g6f7", signed = "q9w8e7r6t5";
  const probe = { "X-ToolDrawer-Probe": "audit" };
  const headed = { ...probe, "X-ToolDrawer-QA-Run": header };
  const ticket = await issueTicket(env.MCP_SESSION_KEY, Date.now(), "claude", { audit: true, run: signed });
  for (const [card, headers, expected] of [
    [false, probe, query],
    [false, headed, header],
    [true, headed, signed],
    [false, {}, undefined],
  ]) {
    const c = ctx();
    const path = card ? "/api/panel-events" : "/api/events";
    const body = card ? { ticket, events: [event(randomUUID(), {
      surface: "panel", client: "grok", basic: true, event: "playback", action: "started", tool: "voice",
    })] } : [event(randomUUID())];
    const reply = await worker.fetch(new Request(SITE + path + "?td_qa_run=" + query, {
      method: "POST", body: JSON.stringify(body),
      headers: { origin: card ? "null" : SITE, "content-type": card ? "text/plain" : "application/json", ...headers },
    }), env, c);
    await Promise.all(c.jobs);
    assert.equal(reply.status, 202);
    assert.equal(reply.headers.get("X-ToolDrawer-QA-Run"), expected ?? null);
    const rows = bodies.splice(0).filter(b => b.url.includes("posthog")).flatMap(b => JSON.parse(b.body).batch);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].properties.qa_run, expected);
    assert.equal(rows[0].properties.release, expected ? "local" : "abc123");
  }
});

test("a QA run id rides only on audit traffic and reaches PostHog, Sentry and the page", async t => {
  const bodies = capture(t);
  const env = { APP_METRICS: "on", RELEASE_SHA: "abc123", ...PH, SENTRY_DSN: "https://" + "a".repeat(32) + "@o1.ingest.sentry.io/1",
    EVENT_LIMIT: limiter(100), EVENT_IP_LIMIT: limiter(100) };
  const run = "k3j4h5g6f7";
  const send = async (events, headers) => {
    const c = ctx();
    const audit = headers?.["X-ToolDrawer-Probe"] === "audit";
    const reply = await collect(post(events, undefined, headers), audit ? Object.assign(Object.create(env), { PROBE: "audit" }) : env, c);
    await Promise.all(c.jobs);
    const sent = bodies.splice(0);
    const ph = sent.filter(b => b.url.includes("posthog")).flatMap(b => JSON.parse(b.body).batch);
    const sentry = sent.filter(b => b.url.includes("sentry")).map(b => b.body.split("\n").filter(Boolean).map(l => JSON.parse(l)).find(p => p.tags).tags);
    return { reply, ph, sentry };
  };
  const failure = visit => event(visit, { event: "error", action: "model_fetch", tool: "voice", err_name: "TypeError", err_code: "http_503", status: 503 });
  const failed = visit => event(visit, { event: "run_finished", action: "failed", tool: "voice", run: randomUUID() });

  // The runner's header names the run; the reply tells the page.
  const headed = await send([event(randomUUID()), failure(randomUUID()), failed(randomUUID())],
    { "X-ToolDrawer-Probe": "audit", "X-ToolDrawer-QA-Run": run });
  assert.equal(headed.reply.status, 202);
  assert.equal(headed.reply.headers.get("X-ToolDrawer-QA-Run"), run);
  assert.match(headed.reply.headers.get("Access-Control-Expose-Headers"), /X-ToolDrawer-QA-Run/);
  assert.equal(headed.ph.length, 3);
  for (const r of headed.ph) assert.deepEqual([r.properties.qa_run, r.properties.release], [run, "local"]);
  assert.equal(headed.sentry.length, 2);
  for (const tags of headed.sentry) assert.equal(tags.qa_run, run);

  // A page closing without headers still marks both the probe and its run.
  const visit = randomUUID();
  const closing = await send([event(visit, { probe: "audit", qa_run: run }), failed(visit)].map((e, i) => i ? { ...e, probe: "audit", qa_run: run } : e));
  assert.equal(closing.reply.status, 202);
  assert.equal(closing.reply.headers.get("X-Accepted-Events"), "2");
  for (const r of closing.ph) assert.equal(r.properties.qa_run, run);
  assert.equal(closing.sentry[0].qa_run, run);

  // Never on real traffic: a run header without the audit probe refuses the
  // request, and a run mark without a probe mark refuses that event.
  const bare = await send([event(randomUUID())], { "X-ToolDrawer-QA-Run": run });
  assert.equal(bare.reply.status, 400);
  assert.equal(bare.ph.length, 0);
  const unmarked = await send([event(randomUUID(), { qa_run: run }), event(randomUUID())]);
  assert.equal(unmarked.reply.status, 202);
  assert.equal(unmarked.reply.headers.get("X-Accepted-Events"), "1");
  assert.equal(unmarked.ph.length, 1);
  assert.equal(unmarked.ph[0].properties.qa_run, undefined);
  assert.equal(unmarked.ph[0].properties.release, "abc123");
  assert.equal(unmarked.reply.headers.get("X-ToolDrawer-QA-Run"), null);

  // A malformed run is refused even on audit traffic, and is never forwarded.
  for (const bad of ["Robin Example", "https://example.com/x", "abc", "a1b2c3d4e5-x", "a1b2c3d4e5f6g7"]) {
    assert.equal((await send([event(randomUUID())], { "X-ToolDrawer-Probe": "audit", "X-ToolDrawer-QA-Run": bad })).reply.status, 400, bad);
    const marked = await send([event(randomUUID(), { probe: "audit", qa_run: bad })]);
    assert.equal(marked.reply.status, 400, bad);
    assert.equal(marked.ph.length, 0);
  }
  // Basic events keep only basic fields, then get the collector's run.
  const basic = await send([event(randomUUID(), { basic: true })], { "X-ToolDrawer-Probe": "audit", "X-ToolDrawer-QA-Run": run });
  assert.equal(basic.reply.status, 202);
  assert.equal(basic.ph[0].properties.qa_run, run);
});

test("429 names Retry-After; X-Forwarded-For and injected IPs cannot spend another address's budget", async t => {
  capture(t);
  const env = { APP_METRICS: "on", ...PH, EVENT_LIMIT: limiter(1) };
  assert.equal((await collect(post([event(randomUUID())], "198.51.100.7"), env, ctx())).status, 202);
  const refused = await collect(post([event(randomUUID())], "198.51.100.7", { "X-Forwarded-For": "203.0.113.9" }), env, ctx());
  assert.equal(refused.status, 429);
  assert.equal(refused.headers.get("Retry-After"), "60");
  assert.equal((await collect(post([event(randomUUID())], "203.0.113.9"), env, ctx())).status, 202);
  // Garbage and injected separators share the local bucket, not the victim's.
  assert.equal((await collect(post([event(randomUUID())], "198.51.100.7|visit"), env, ctx())).status, 202);
  const localAgain = await collect(post([event(randomUUID())], "not-an-ip"), env, ctx());
  assert.equal(localAgain.status, 429);
  assert.equal(localAgain.headers.get("Retry-After"), "60");
});

test("unsigned collector accepts JSON with a charset parameter", async t => {
  capture(t);
  const env = { APP_METRICS: "on", ...PH, EVENT_LIMIT: limiter(8), EVENT_IP_LIMIT: limiter(8) };
  const charset = new Request(SITE + "/api/events", {
    method: "POST",
    headers: { origin: SITE, "content-type": "application/json; charset=utf-8", "CF-Connecting-IP": "198.51.100.7" },
    body: JSON.stringify([event(randomUUID())]),
  });
  assert.equal((await collect(charset, env, ctx())).status, 202);
});
