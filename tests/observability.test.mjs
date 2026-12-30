import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { collect, forward, observeRpc, tagReply, MCP_METHODS, methodLabel, rpcSummary } from "../src/worker/observability.js";
import { audioControls, eventSchema, stripUnsafeFields, validEvent } from "../src/worker/event-schema.js";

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
    assert.equal(await status([{ ...event, ...bad }]), 400, JSON.stringify(bad));
    const partial = await collect(request([event, { ...event, ...bad }]), env, ctx);
    assert.equal(partial.status, 202);
    assert.equal(partial.headers.get("X-Accepted-Events"), "1");
  }
});

test("deployed panel allowlist accepts ToolDrawer in ChatGPT and Claude only at exact origins", async () => {
  const config = await readFile(new URL("../wrangler.toml", import.meta.url), "utf8");
  const origins = config.match(/^PANEL_ORIGINS\s*=\s*"([^"]+)"/m)?.[1];
  const env = { APP_METRICS: "on", PANEL_ORIGINS: origins };
  const panel = { ...event, surface: "panel", action: "ready", tool: "transcribe" };
  const ctx = { waitUntil() {} };
  const chat = "https://tooldrawer-app.web-sandbox.oaiusercontent.com";
  for (const origin of [
    chat,
    "https://3da28b88c7427c8a7884cee6973cfb50.claudemcpcontent.com",
    "https://e74a9ad090979cfb584a2afb5bd468cb.claudemcpcontent.com",
  ]) {
    const preflight = await collect(request(null, origin, "OPTIONS"), env, ctx);
    assert.equal(preflight.status, 204, origin);
    assert.equal(preflight.headers.get("access-control-allow-origin"), origin);
    const result = await collect(request([panel], origin), env, ctx);
    assert.equal(result.status, 202);
    assert.equal(result.headers.get("access-control-allow-origin"), origin);
    assert.equal(result.headers.get("x-accepted-events"), "1");
  }
  for (const origin of ["https://other.web-sandbox.oaiusercontent.com", chat + ".example.org", "null"]) {
    const denied = await collect(request(null, origin, "OPTIONS"), env, ctx);
    assert.equal(denied.status, 403);
    assert.equal(denied.headers.get("access-control-allow-origin"), null);
    assert.equal((await collect(request([panel], origin), env, ctx)).status, 403);
  }
});

test("server receives only safe MCP dimensions even when HTTP success contains an RPC error", () => {
  const points = [];
  const env = { MCP_METRICS: "on", MCP_USAGE: { writeDataPoint: (p) => points.push(p) } };
  const req = new Request(site + "/mcp/claude");
  const msg = {
    method: "tools/call",
    params: { name: "open_tool", arguments: { tool_id: "cutout", text: "canary", hint: "canary" } },
  };
  const reply = tagReply(new Response("canary"), null, -32602);
  observeRpc({}, req, msg, reply, 3, null);
  assert.equal(points.length, 0);
  observeRpc(env, req, msg, reply, 3, null);
  assert.deepEqual(points[0].blobs.slice(0, 7), [
    "tools/call",
    "rejected",
    "cutout",
    "-32602",
    "other",
    "unknown",
    "none",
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
  await forward({ ...env, PROBE: "smoke" }, [event], send);
  assert.equal(calls.length, 2);
  assert.ok(calls.every(([, init]) => init.redirect === "manual"));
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

test("only the unknown backend sentinel is mapped to the existing other label", () => {
  for (const basic of [true, false]) {
    const clean = backend => stripUnsafeFields({ ...event, ...(basic && { basic }), backend });
    const row = clean("unknown");
    assert.equal(row.backend, "other");
    assert.ok(validEvent(row));
    for (const b of eventSchema.options.backend) assert.equal(clean(b).backend, b);
    for (const b of ["unlisted", ["unknown"], 1]) assert.equal(validEvent(clean(b)), false);
  }
});

test("only panel starts can explain how a run links to its call", () => {
  for (const basic of [true, false]) for (const surface of ["web", "panel"]) {
    for (const start of [true, false]) {
      const row = { ...event, ...(basic && { basic }), surface, call_link: "linked",
        ...(start && { event: "run_started", action: "script" }) };
      const allowed = start && surface === "panel";
      assert.equal(validEvent(row), allowed);
      stripUnsafeFields(row);
      assert.equal(Object.hasOwn(row, "call_link"), allowed);
      assert.ok(validEvent(row));
    }
  }
});

test("quality checks belong to the tool that counted the results", () => {
  const quality = { ...event, event: "quality", action: "checked", items: 1, issues: 0 };
  for (const [tool, check] of [["cutout", "cutout_holes"], ["upscale", "upscale_invalid_detail"],
    ["edit-video", "edit_video_results"], ["add-captions", "add_captions_results"]]) {
    assert.ok(validEvent({ ...quality, tool, check }), check);
    assert.equal(validEvent({ ...quality, tool: "voice", check }), false, check);
  }
});

test("every reporting action, category and numeric bound survives the event contract", async () => {
  const { actions, options, binary, numeric } = eventSchema;
  const examples = [];
  for (const [name, variants] of Object.entries(actions)) {
    for (const action of variants) examples.push({
      ...event, id: crypto.randomUUID(), event: name, action,
      ...(name === "control" && action.startsWith("image.") && {tool:"generate-image"}),
      ...(name === "audio_control" && {tool:Object.keys(audioControls).find(id => audioControls[id].includes(action))}),
      ...(name === "quality" && {tool:"cutout",check:"cutout_images",items:1,issues:0}),
      ...(name === "host" && action === "linked" && {surface:"panel",call_id:crypto.randomUUID()}),
    });
  }
  for (const [key, values] of Object.entries(options)) {
    // How a visit arrived belongs only on a website page view.
    const base = key === "call_link" ? { ...event, event: "run_started", action: "script", surface: "panel" }
      : ["ref_cat", "via"].includes(key) ? {...event, event: "page_viewed", action: "home", surface: "web"} : event;
    for (const value of values) assert.ok(validEvent({...base, [key]: value}), key);
    assert.ok(!validEvent({...base, [key]: "unexpected"}));
  }
  for (const key of binary) {
    for (const value of [true, false]) assert.ok(validEvent({...event, [key]: value}), key);
    assert.ok(!validEvent({...event, [key]: 1}));
  }
  for (const [key, max] of Object.entries(numeric)) {
    for (const value of [0, max]) assert.ok(validEvent({...event, [key]: value}), key);
    for (const value of [-1, max + 1, 0.5]) assert.ok(!validEvent({...event, [key]: value}), key);
  }
  const batch = [];
  for (let i = 0; i < examples.length; i += 8) {
    const rows = examples.slice(i, i + 8);
    assert.ok(rows.every(validEvent));
    await forward({POSTHOG_REGION:"us", POSTHOG_PROJECT_TOKEN:"synthetic"}, rows, async (_, init) => {
      batch.push(...JSON.parse(init.body).batch);
      return new Response();
    });
  }
  assert.deepEqual(batch.map(e => [e.event, e.properties.action]), examples.map(e => ["td_" + e.event, e.action]));
});

test("every MCP spec method keeps its own edge label; other methods are unsupported, never their text", () => {
  const points = [];
  const env = { MCP_METRICS: "on", MCP_USAGE: { writeDataPoint: (p) => points.push(p) } };
  const req = new Request(site + "/mcp");
  const reply = tagReply(new Response(), null, -32601);
  for (const method of MCP_METHODS) {
    observeRpc(env, req, { method }, reply, 0, null);
    assert.equal(points.at(-1).blobs[0], method.toLowerCase(), method);
    assert.equal(rpcSummary({ method }, reply).method, method.toLowerCase());
  }
  for (const method of ["prompts/list", "completion/complete", "logging/setLevel", "notifications/cancelled", "notifications/roots/list_changed", "resources/subscribe"])
    assert.ok(MCP_METHODS.includes(method), method);
  observeRpc(env, req, { method: "Private Canary.example.com" }, reply, 0, null);
  assert.equal(points.at(-1).blobs[0], "unsupported");
  assert.equal(points.at(-1).blobs[3], "-32601");
  observeRpc(env, req, { id: 3, result: {} }, reply, 0, null);
  assert.equal(points.at(-1).blobs[0], "other");
  assert.equal(methodLabel(undefined), "other");
  assert.equal(methodLabel("tasks/get"), "tasks/get");
});
