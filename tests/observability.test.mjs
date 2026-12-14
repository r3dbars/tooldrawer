import test from "node:test";
import assert from "node:assert/strict";
import { collect, forward, observeRpc, tagReply, validEvent } from "../src/worker/observability.js";

const site = "https://tooldrawer.app";
const request = (events, origin = site, method = "POST") =>
  new Request(site + "/api/events", {
    method,
    headers: { origin, "Content-Type": "application/json" },
    body: events && JSON.stringify(events),
  });
const event = {
  event: "run_finished",
  action: "failed",
  tool: "voice",
  surface: "web",
  edition: "full",
  visit: crypto.randomUUID(),
  id: crypto.randomUUID(),
  run: crypto.randomUUID(),
  ms: 4321,
  stage: "infer",
  problem: "quota",
};

test("collector enforces the event contract, opt-in configuration, size and origins", async () => {
  const env = { APP_METRICS: "on" };
  const ctx = { waitUntil() {} };
  const status = async (events, config = env, origin = site, method) =>
    (await collect(request(events, origin, method), config, ctx)).status;
  assert.equal(await status([event], {}), 404);
  assert.equal(await status([event]), 202);
  assert.equal(await status([event], env, "null"), 403);
  assert.equal(await status([event], env, "https://example.com"), 403);
  assert.equal(await status(null, env, "https://example.com", "OPTIONS"), 403);
  assert.equal(await status([event], { ...env, RELEASE_SHA: "prod" }), 503);
  assert.equal(await status([event], { ...env, EVENT_LIMIT: { limit: async () => ({ success: false }) } }), 429);
  assert.equal(await status([{ ...event, message: "x".repeat(8500) }]), 413);
  assert.equal(await status(Array(9).fill(event)), 400);
  const panel = { ...event, surface: "panel" };
  assert.equal(await status([panel]), 400);
  const allow = { ...env, PANEL_ORIGINS: "https://panel.example" };
  assert.equal(await status([panel], allow, "https://panel.example"), 202);
  assert.equal(await status([event], allow, "https://panel.example"), 400);
  for (const bad of [
    { url: "canary" },
    { event: "constructor" },
    { event: ["run_finished"] },
    { tool: "canary" },
    { id: ["test"] },
    { stage: "canary" },
    { ram: 33 },
    { audio_s: -1 },
    { ms: 1.5 },
    { gpu: "yes" },
    { visit: "canary" },
    { action: "script" },
  ]) {
    assert.equal(await status([event, { ...event, ...bad }]), 400, JSON.stringify(bad));
  }
});

test("server receives only safe MCP dimensions even when HTTP success contains an RPC error", () => {
  const points = [];
  const env = { MCP_METRICS: "on", MCP_USAGE: { writeDataPoint: (p) => points.push(p) } };
  const req = new Request(site + "/mcp/claude");
  const msg = {
    method: "tools/call",
    params: { name: "open_tool", arguments: { tool_id: "extract", text: "canary", hint: "canary" } },
  };
  const reply = tagReply(new Response("canary"), null, -32602);
  observeRpc({}, req, msg, reply, 3, null);
  assert.equal(points.length, 0);
  observeRpc(env, req, msg, reply, 3, null);
  assert.deepEqual(points[0].blobs.slice(0, 7), [
    "tools/call",
    "open",
    "extract",
    "-32602",
    "other",
    "unknown",
    "prefill",
  ]);
  assert.deepEqual(points[0].doubles, [3, 0, 200]);
  observeRpc(
    env,
    req,
    { method: "initialize", params: { clientInfo: { name: "Claude Desktop canary" } } },
    reply,
    2,
    null,
  );
  assert.equal(points[1].blobs[4], "claude");
  observeRpc(
    env,
    req,
    { method: "tools/call", params: { name: "find_tool", arguments: { query: "canary" } } },
    tagReply(new Response(), { structuredContent: { readyNow: [{ id: "voice" }] } }),
    8,
    "openai",
    true,
  );
  assert.equal(points[2].blobs[1], "search");
  assert.equal(points[2].blobs[7], "voice");
  assert.equal(points[2].doubles[1], 1);
  assert.ok(!JSON.stringify(points).includes("canary"));
  observeRpc(
    {
      ...env,
      MCP_USAGE: {
        writeDataPoint() {
          throw Error();
        },
      },
    },
    req,
    msg,
    reply,
    1,
    null,
  );
});

test("PostHog groups visits and Sentry receives only a typed fault with no join keys", async () => {
  const env = {
    POSTHOG_PROJECT_TOKEN: "synthetic",
    POSTHOG_REGION: "eu",
    SENTRY_DSN: "https://" + "a".repeat(32) + "@o42.ingest.us.sentry.io/101",
  };
  const calls = [];
  const send = async (url, init) => {
    calls.push([url, init]);
    return new Response();
  };
  await forward(env, [event, { ...event, id: crypto.randomUUID(), action: "ready" }], send);
  assert.equal(calls.length, 2);
  const [ph, sentry] = calls;
  assert.equal(ph[0], "https://eu.i.posthog.com/batch/");
  const { batch } = JSON.parse(ph[1].body);
  assert.equal(batch.length, 2);
  assert.equal(batch[0].properties.distinct_id, event.visit);
  assert.equal(batch[0].properties.$process_person_profile, false);
  assert.equal(batch[0].properties.$geoip_disable, true);
  assert.equal(batch[0].uuid, event.id);
  assert.equal(sentry[0], "https://o42.ingest.us.sentry.io/api/101/envelope/");
  const data = JSON.parse(sentry[1].body.split("\n")[2]);
  assert.equal(data.tags.tool, "voice");
  for (const id of [event.run, event.visit]) assert.ok(!sentry[1].body.includes(id));
  assert.equal(validEvent({ ...event, stack: "canary" }), false);
});
