// The real Worker answers a simulated ChatGPT session offline. PostHog and the
// Cloudflare dataset are in-memory sinks, and any other outbound request fails.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { normalizeProperties } from "../scripts/analytics/export.mjs";
import { journeys } from "../scripts/analytics/journeys.mjs";
import { handoffs } from "../scripts/analytics/handoffs.mjs";
import { verifyVoice } from "../scripts/analytics/voice.mjs";
import { eventSchema } from "../src/worker/observability.js";
import { report } from "../scripts/agent-report.mjs";

// html.generated.js is a git-ignored UI build. Replace only that module, so the
// test runs on a clean checkout before `npm run build:ui`. Protocol and
// analytics code are unchanged.
const workerDir = new URL("../src/worker/", import.meta.url);
const generated = new URL("html.generated.js", workerDir).href;
const exported = new Set();
for (const file of readdirSync(workerDir).filter((f) => f.endsWith(".js"))) {
  const source = readFileSync(new URL(file, workerDir), "utf8");
  for (const [, list] of source.matchAll(/import\s*{([^}]*)}\s*from\s*"\.\/html\.generated\.js"/g))
    for (const name of list.split(",").map((n) => n.trim()).filter(Boolean)) {
      assert.match(name, /^[A-Z_]+$/);
      exported.add(name);
    }
}
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "./html.generated.js" && context.parentURL?.startsWith(workerDir.href))
      return { url: generated, shortCircuit: true };
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url !== generated) return next(url, context);
    const source = [...exported]
      .map((n) => `export const ${n} = ${n === "CHUNKS" ? "{}" : '"stub"'};`)
      .join("\n");
    return { format: "module", source, shortCircuit: true };
  },
});
const { default: worker } = await import("../src/worker/index.js");

const SHA = "c".repeat(40);
const KEY = "5e".repeat(32);
const FROM = "2026-12-14T20:00:00Z";
const TO = "2026-12-14T20:05:00Z";
const UA = "openai-mcp/1.0.0";
const SCRIPT = "never-forward-this-voice-script";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ANALYTICS = ["$mcp_initialize", "$mcp_tools_list", "$mcp_tool_call", "$mcp_tool_call", "$mcp_tool_call"];

// One ChatGPT-style connection. `echo` decides whether later requests return
// the Mcp-Session-Id that initialize issued.
async function chatgpt({ echo, clientName }) {
  const sink = [], points = [], stray = [], tasks = [], calls = {};
  const env = {
    MCP_METRICS: "on",
    MCP_USAGE: { writeDataPoint: (p) => points.push(structuredClone(p)) },
    MCP_POSTHOG: "on",
    MCP_SESSION_KEY: KEY,
    POSTHOG_REGION: "us",
    POSTHOG_PROJECT_TOKEN: "synthetic",
    RELEASE_SHA: SHA,
  };
  const ctx = { waitUntil: (p) => tasks.push(p) };
  let header = null;
  async function send(message) {
    const headers = { "user-agent": UA, "content-type": "application/json" };
    if (echo && header) headers["mcp-session-id"] = header;
    const response = await worker.fetch(
      new Request("https://tooldrawer.app/mcp", { method: "POST", headers, body: JSON.stringify(message) }),
      env,
      ctx,
    );
    await Promise.all(tasks.splice(0));
    return response;
  }
  const call = async (id, name, args) => {
    const reply = await (await send({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } })).json();
    calls[name] = reply.result;
  };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (url !== "https://us.i.posthog.com/batch/") {
      stray.push(String(url));
      throw Error("offline test");
    }
    const body = JSON.parse(init.body);
    assert.equal(body.api_key, "synthetic");
    sink.push(...body.batch);
    return new Response(null, { status: 200 });
  };
  try {
    const init = await send({
      jsonrpc: "2.0",
      id: 0,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: clientName, version: "1.0.0" } },
    });
    assert.equal(init.status, 200);
    header = init.headers.get("mcp-session-id");
    assert.equal((await send({ jsonrpc: "2.0", method: "notifications/initialized" })).status, 202);
    const listed = (await (await send({ jsonrpc: "2.0", id: 1, method: "tools/list" })).json()).result.tools;
    for (const name of ["find_tool", "read_aloud", "open_tool"]) assert.ok(listed.some((t) => t.name === name));
    await call(2, "find_tool", { query: "read this text aloud" });
    await call(3, "read_aloud", { text: SCRIPT });
    await call(4, "open_tool", { tool_id: "voice", text: SCRIPT });
  } finally {
    globalThis.fetch = realFetch;
  }
  return { header, sink, points, stray, calls };
}
const cache = new Map();
function run(echo, clientName = "openai-mcp") {
  const key = echo + "|" + clientName;
  if (!cache.has(key)) cache.set(key, chatgpt({ echo, clientName }));
  return cache.get(key);
}

// PostHog stamps arrival time. Give the export rows one second apart, in order.
const rows = (sink) =>
  sink.map((e, i) => ({
    uuid: e.uuid,
    event: e.event,
    distinct_id: e.properties.distinct_id,
    timestamp: new Date(Date.parse(FROM) + (i + 1) * 1000).toISOString(),
    properties: e.properties,
  }));
const flat = (sink) => rows(sink).map(({ properties, ...row }) => ({ ...row, ...properties }));
const toolCalls = (sink) => sink.filter((e) => e.event === "$mcp_tool_call");
const without = (obj, keys) => Object.fromEntries(Object.entries(obj).filter(([k]) => !keys.includes(k)));

test("ChatGPT gets the same search, Read Aloud and open_tool replies with or without an echoed session", async () => {
  const [echoed, stateless] = [await run(true), await run(false)];
  for (const r of [echoed, stateless]) {
    assert.deepEqual(r.stray, []);
    assert.match(r.header, /^[0-9a-f-]{36}\.\d+\.openai\.2025-06-18\.full\.[\w-]{43}$/);
    assert.deepEqual(r.sink.map((e) => e.event), ANALYTICS);
    assert.equal(r.calls.find_tool.structuredContent.readyNow[0].id, "voice");
    for (const name of ["read_aloud", "open_tool"]) {
      const result = r.calls[name];
      assert.equal(result.structuredContent.tab, "voice");
      assert.equal(result.structuredContent.text, SCRIPT);
      assert.equal(result._meta["openai/outputTemplate"], result._meta.ui.resourceUri);
      // The panel's call ID is the analytics event that offered it.
      const id = result._meta["tooldrawer/call"];
      assert.match(id, uuid);
      const offer = toolCalls(r.sink).find((e) => e.properties.call_id === id);
      assert.equal(offer.uuid, id);
      assert.equal(offer.properties.$mcp_tool_name, name);
      assert.equal(offer.properties.outcome, "panel_offered");
    }
  }
  for (const name of ["find_tool", "read_aloud", "open_tool"])
    assert.deepEqual(
      without(stateless.calls[name], ["_meta"]),
      without(echoed.calls[name], ["_meta"]),
    );
  assert.deepEqual(
    without(stateless.calls.read_aloud._meta, ["tooldrawer/call"]),
    without(echoed.calls.read_aloud._meta, ["tooldrawer/call"]),
  );
});

test("an echoed signed session continues one group; without it every request stands alone", async () => {
  const echoed = await run(true);
  const session = echoed.header.split(".")[0];
  assert.deepEqual(echoed.sink.map((e) => e.properties.session_evidence), ["issued", ...Array(4).fill("continued")]);
  for (const { properties: p } of echoed.sink) {
    assert.equal(p.$session_id, session);
    assert.equal(p.$mcp_session_id, session);
    assert.equal(p.distinct_id, session);
    assert.equal(p.$mcp_client_name, "openai");
    assert.equal(p.client_evidence, "reported");
    assert.equal(p.$mcp_protocol_version, "2025-06-18");
  }

  const stateless = await run(false);
  const [init, ...later] = stateless.sink.map((e) => e.properties);
  assert.equal(init.session_evidence, "issued");
  assert.equal(init.client_evidence, "reported");
  assert.equal(new Set(stateless.sink.map((e) => e.properties.$session_id)).size, 5);
  for (const p of later) {
    assert.equal(p.session_evidence, "request");
    assert.equal(p.$mcp_session_id, p.$session_id);
    assert.equal(p.distinct_id, p.$session_id);
    // The user agent still names the host family, at lower confidence.
    assert.equal(p.$mcp_client_name, "openai");
    assert.equal(p.client_evidence, "hint");
    assert.equal(p.$mcp_protocol_version, undefined);
  }

  // Journeys follow the search into Read Aloud only through a continued session.
  const linked = journeys(rows(echoed.sink));
  assert.deepEqual(linked.sessions, { total: 1, continued: 1, continued_multi_tool: 0 });
  assert.equal(linked.searches.with_suggestion, 1);
  assert.equal(linked.searches.took_top, 1);
  assert.equal(linked.searches.unlinked, 0);
  const alone = journeys(rows(stateless.sink));
  assert.deepEqual(alone.sessions, { total: 3, continued: 0, continued_multi_tool: 0 });
  assert.equal(alone.searches.with_suggestion, 1);
  assert.equal(alone.searches.took_top, 0);
  assert.equal(alone.searches.unlinked, 1);

  assert.deepEqual(report(rows(echoed.sink)).clients, { openai: { calls: 3, continued: 3, rejected: 0, offered: 2 } });
  assert.deepEqual(report(rows(stateless.sink)).clients, { openai: { calls: 3, continued: 0, rejected: 0, offered: 2 } });
});

test("normalized events, offers and Cloudflare points match apart from session fields", async () => {
  const [echoed, stateless] = [await run(true), await run(false)];
  // Only these raw properties may depend on whether the session was echoed.
  const sessionKeys = [
    "$session_id", "$mcp_session_id", "distinct_id", "session_evidence",
    "client_evidence", "$mcp_protocol_version", "call_id", "$mcp_duration_ms",
  ];
  echoed.sink.forEach((a, i) => {
    const b = stateless.sink[i];
    assert.equal(b.event, a.event);
    assert.deepEqual(without(b.properties, sessionKeys), without(a.properties, sessionKeys));
    const strip = (e) => without(normalizeProperties(e.properties), ["$mcp_session_id", "session_evidence", "call_id"]);
    assert.deepEqual(strip(b), strip(a));
  });
  assert.deepEqual(
    toolCalls(echoed.sink).map((e) => normalizeProperties(e.properties)).map((p) => [p.$mcp_tool_name, p.route, p.tool, p.outcome, p.top_match, p.intent_source]),
    [
      ["find_tool", "search", "none", "matches", "voice", "query"],
      ["read_aloud", "direct", "voice", "panel_offered", "none", "tool"],
      ["open_tool", "open", "voice", "panel_offered", "none", "tool"],
    ],
  );
  // The raw query never leaves. Only a bounded category does.
  assert.ok(eventSchema.options.intent.includes(toolCalls(echoed.sink)[0].properties.intent));

  // Cloudflare counts never read the session, so both runs write the same points.
  assert.equal(stateless.points.length, echoed.points.length);
  echoed.points.forEach((a, i) => {
    const b = stateless.points[i];
    assert.deepEqual([b.indexes, b.blobs, b.doubles.slice(1)], [a.indexes, a.blobs, a.doubles.slice(1)]);
  });
  assert.deepEqual(
    echoed.points.map((p) => p.blobs.slice(0, 6)),
    [
      ["initialize", "none", "none", "ok", "openai", "reported"],
      ["notifications/initialized", "none", "none", "notification", "openai", "hint"],
      ["tools/list", "none", "none", "ok", "openai", "hint"],
      ["tools/call", "search", "none", "matches", "openai", "hint"],
      ["tools/call", "direct", "voice", "panel_offered", "openai", "hint"],
      ["tools/call", "open", "voice", "panel_offered", "openai", "hint"],
    ],
  );

  for (const r of [echoed, stateless]) {
    const funnel = handoffs(rows(r.sink));
    assert.equal(funnel.offered, 2);
    assert.deepEqual(funnel.by_client_tool.map((g) => [g.client, g.tool, g.offered]), [["openai", "voice", 2]]);
    // The release voice check selects read_aloud offers only, not open_tool voice.
    const check = verifyVoice(flat(r.sink), SHA, FROM, TO, "inspect");
    assert.equal(check.offers, 1);
    assert.equal(check.panel_checks_passed, null);
  }
});

test("neither sink receives the script, signed header, session key or raw client name", async () => {
  for (const r of [await run(true), await run(false)]) {
    const sent = JSON.stringify([r.sink, r.points]);
    for (const secret of [SCRIPT, r.header, r.header.split(".").at(-1), KEY, UA, "openai-mcp"])
      assert.ok(!sent.includes(secret), "leaked " + secret.slice(0, 12));
    for (const { properties: p } of r.sink) {
      assert.equal(p.$process_person_profile, false);
      assert.equal(p.$geoip_disable, true);
      assert.equal(p.release, SHA);
    }
  }
});

test("a client reporting ChatGPT is labelled by echo, and the voice check counts its offer either way", async () => {
  const [echoed, stateless] = [await run(true, "ChatGPT"), await run(false, "ChatGPT")];
  const label = (r) => toolCalls(r.sink).map((e) => [e.properties.$mcp_client_name, e.properties.client_evidence]);
  assert.deepEqual(label(echoed), Array(3).fill(["chatgpt", "reported"]));
  assert.deepEqual(label(stateless), Array(3).fill(["openai", "hint"]));
  // Per-client reports split the same host across two labels. Merge them when
  // reporting ChatGPT traffic.
  assert.deepEqual(Object.keys(report(rows(echoed.sink)).clients), ["chatgpt"]);
  assert.deepEqual(Object.keys(report(rows(stateless.sink)).clients), ["openai"]);
  for (const r of [echoed, stateless]) {
    assert.deepEqual(r.stray, []);
    assert.equal(verifyVoice(flat(r.sink), SHA, FROM, TO, "inspect").offers, 1);
  }
});
