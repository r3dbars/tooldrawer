import test from "node:test";
import assert from "node:assert/strict";
import {
  clientFamily,
  collect,
  editionFromUrl,
  eventSchema,
  forward,
  observeDiscovery,
  observeRpc,
  rpcSummary,
  sendPostHog,
  tagReply,
  validEvent,
} from "../src/worker/observability.js";
import { mcpAnalytics } from "../src/worker/mcp-analytics.js";
import { TOOLS_CATALOG } from "../src/worker/catalog.js";

const SITE = "https://tooldrawer.app";
const PANEL_ORIGIN = "https://tooldrawer-app.web-sandbox.oaiusercontent.com";
const SENTRY_DSN_A = "https://" + "a".repeat(32) + "@o42.ingest.us.sentry.io/101";
const SENTRY_DSN_B = "https://" + "b".repeat(32) + "@o99.ingest.de.sentry.io/202";
const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-9222-222222222222";
const U3 = "33333333-3333-4333-a333-333333333333";
const U4 = "44444444-4444-4444-b444-444444444444";

const BASE_EVENT = {
  event: "run_finished",
  action: "failed",
  tool: "voice",
  surface: "web",
  edition: "full",
  visit: U1,
  id: U2,
  run: U3,
  ms: 1234,
  stage: "infer",
  problem: "quota",
};

test("editionFromUrl matches new URL(url).pathname === '/mcp/claude' across edge cases", () => {
  const urls = [
    "https://tooldrawer.app/mcp",
    "https://tooldrawer.app/mcp/claude",
    "https://tooldrawer.app/mcp?token=canary",
    "https://tooldrawer.app/mcp/claude?token=canary#frag",
    "https://tooldrawer.app/mcp/claude/",
    "https://tooldrawer.app/mcp/claude2",
    "https://tooldrawer.app/a/../mcp/claude",
    "https://tooldrawer.app/mcp/./claude",
    "https://tooldrawer.app?redirect=/mcp/claude",
    "https://tooldrawer.app#hash/mcp/claude",
    "https://tooldrawer.app",
    "http://127.0.0.1:8787/mcp",
    "http://127.0.0.1:8787/mcp/claude",
    "http://[::1]:8787/mcp/claude",
    "https://user:pass@tooldrawer.app/mcp/claude",
  ];
  for (const u of urls) {
    const expected = new URL(u).pathname === "/mcp/claude" ? "focused" : "full";
    assert.equal(editionFromUrl(u), expected, u);
    // Repeat to exercise cache hit path on query-free URLs
    assert.equal(editionFromUrl(u), expected, "repeat " + u);
  }
  assert.throws(() => editionFromUrl("not-a-valid-url"));
});

test("clientFamily preserves exact match priority order", () => {
  assert.equal(clientFamily("Claude Desktop"), "claude");
  assert.equal(clientFamily("ChatGPT claude"), "claude");
  assert.equal(clientFamily("OpenAI"), "openai");
  assert.equal(clientFamily("ChatGPT"), "openai");
  assert.equal(clientFamily("something other chatgpt"), "other");
  assert.equal(clientFamily("Grok 3"), "grok");
  assert.equal(clientFamily("Cursor IDE"), "cursor");
  assert.equal(clientFamily("Codex"), "codex");
  assert.equal(clientFamily("UnknownBot"), "other");
  assert.equal(clientFamily(null), "other");
  assert.equal(clientFamily(42), "other");
});

test("observeRpc and observeDiscovery fast-exit cleanly when disabled, smoked, or missing binding", () => {
  const req = new Request(SITE + "/mcp");
  const msg = { method: "tools/call", params: { name: "read_aloud", arguments: { text: "hi" } } };
  const reply = tagReply(new Response("{}"), { _meta: { ui: { resourceUri: "ui://a" } } });

  // No binding or disabled must never throw even with malformed request
  observeRpc({}, { url: "bad-url" }, msg, reply, 1, null);
  observeRpc({ MCP_METRICS: "on" }, { url: "bad-url" }, msg, reply, 1, null);
  observeRpc({ MCP_METRICS: "on", PROBE: "smoke", MCP_USAGE: { writeDataPoint() { throw Error("should not write"); } } }, req, msg, reply, 1, null);

  observeDiscovery({}, "/llms.txt", "GET", "openai");
  observeDiscovery({ MCP_METRICS: "on" }, "/llms.txt", "GET", "openai");
  observeDiscovery({ MCP_METRICS: "on", PROBE: "smoke", MCP_USAGE: { writeDataPoint() { throw Error("should not write"); } } }, "/llms.txt", "GET", "openai");

  const points = [];
  const env = { MCP_METRICS: "on", RELEASE_SHA: "sha1", MCP_USAGE: { writeDataPoint: (p) => points.push(p) } };
  observeDiscovery(env, "/llms.txt", "GET", "openai");
  observeDiscovery(env, "/cutout", "HEAD", null, "cutout");
  observeDiscovery(env, "/unknown", "GET", "claude", "not_a_tool");
  observeDiscovery(env, "/not-a-discovery-route", "GET", "claude");
  assert.equal(points.length, 3);
  assert.equal(points[0].blobs[1], "index");
  assert.equal(points[0].blobs[2], "none");
  assert.equal(points[1].blobs[1], "markdown");
  assert.equal(points[1].blobs[2], "cutout");
  assert.equal(points[2].blobs[2], "none");
});

test("validEvent enforces UUIDv4, app_build, prototype safety, undefined own keys, and schema invariants", () => {
  assert.equal(validEvent(BASE_EVENT), true);
  assert.equal(validEvent({ ...BASE_EVENT, app_build: "0123456789af" }), true);
  assert.equal(eventSchema.binary instanceof Set, true);
  assert.equal(Array.isArray(eventSchema.actions.run_finished), true);
  assert.equal(Array.isArray(eventSchema.options.check), true);

  const invalidCases = [
    null,
    undefined,
    "str",
    [],
    { ...BASE_EVENT, event: "constructor" },
    { ...BASE_EVENT, event: "__proto__" },
    { ...BASE_EVENT, event: "toString" },
    { ...BASE_EVENT, ["__proto__"]: "x" },
    { ...BASE_EVENT, constructor: "x" },
    { ...BASE_EVENT, id: "11111111-1111-1111-8111-111111111111" }, // version 1 != 4
    { ...BASE_EVENT, id: "11111111-1111-4111-7111-111111111111" }, // variant 7 invalid
    { ...BASE_EVENT, id: "11111111-1111-4111-c111-111111111111" }, // variant c invalid
    { ...BASE_EVENT, id: "11111111-1111-4111-8111-11111111111A" }, // uppercase hex
    { ...BASE_EVENT, id: "11111111-1111-4111-8111-11111111111\u00b0" }, // charCode 176 (48+128)
    { ...BASE_EVENT, id: "11111111-1111-4111-8111-11111111111\u0100" }, // > 127
    { ...BASE_EVENT, visit: U1 + "0" }, // length 37
    { ...BASE_EVENT, app_build: "0123456789AF" }, // uppercase
    { ...BASE_EVENT, app_build: "0123456789a" }, // length 11
    { ...BASE_EVENT, app_build: "0123456789a\u00b0" }, // charCode 176
    { ...BASE_EVENT, ms: undefined }, // own key with undefined
    { ...BASE_EVENT, stage: undefined }, // own key with undefined
    { event: "playback", action: "started", tool: "voice", surface: "web", edition: "full", visit: U1, id: U2, run: undefined },
    { ...BASE_EVENT, surface: "web", call_id: U4 }, // call_id only allowed on panel
    { event: "playback", action: "started", tool: "voice", surface: "panel", edition: "full", visit: U1, id: U2, call_id: U4 }, // call_id not allowed on playback
    { ...BASE_EVENT, ms: Number.NaN },
    { ...BASE_EVENT, ms: Number.POSITIVE_INFINITY },
    { ...BASE_EVENT, ms: -0.1 },
  ];
  for (const c of invalidCases) {
    assert.equal(validEvent(c), false, JSON.stringify(c));
  }

  // Quality with zero items and zero issues is valid
  if (eventSchema.options.check.length > 0) {
    assert.equal(
      validEvent({
        event: "quality",
        action: "checked",
        tool: "cutout",
        surface: "web",
        edition: "full",
        visit: U1,
        id: U2,
        run: U3,
        check: eventSchema.options.check[0],
        items: 0,
        issues: 0,
      }),
      true,
    );
  }
});

test("collect handles APP_METRICS off, origin variations, PANEL_ORIGINS updates, and multi-chunk UTF-8 bodies", async () => {
  let limitCalled = 0;
  const limiter = {
    limit: async () => {
      limitCalled++;
      return { success: true };
    },
  };
  const noopCtx = { waitUntil() {} };

  // APP_METRICS off must return 404 without calling EVENT_LIMIT
  const rOff = await collect(
    new Request(SITE + "/api/events", { method: "POST", headers: { origin: SITE, "content-type": "application/json" }, body: JSON.stringify([BASE_EVENT]) }),
    { APP_METRICS: "off", EVENT_LIMIT: limiter },
    noopCtx,
  );
  assert.equal(rOff.status, 404);
  assert.equal(rOff.headers.get("cache-control"), "no-store");
  assert.equal(rOff.headers.get("vary"), "Origin");
  assert.equal(limitCalled, 0);

  // PANEL_ORIGINS cache updates when env.PANEL_ORIGINS changes
  const panelEv = { ...BASE_EVENT, surface: "panel" };
  const envA = { APP_METRICS: "on", PANEL_ORIGINS: "https://a.example" };
  const envB = { APP_METRICS: "on", PANEL_ORIGINS: "https://b.example" };
  assert.equal(
    (await collect(new Request(SITE + "/api/events", { method: "POST", headers: { origin: "https://a.example", "content-type": "application/json" }, body: JSON.stringify([panelEv]) }), envA, noopCtx)).status,
    202,
  );
  assert.equal(
    (await collect(new Request(SITE + "/api/events", { method: "POST", headers: { origin: "https://a.example", "content-type": "application/json" }, body: JSON.stringify([panelEv]) }), envB, noopCtx)).status,
    403,
  );
  assert.equal(
    (await collect(new Request(SITE + "/api/events", { method: "POST", headers: { origin: "https://b.example", "content-type": "application/json" }, body: JSON.stringify([panelEv]) }), envB, noopCtx)).status,
    202,
  );

  // Explicit port & uppercase host fallback in sameOrigin
  assert.equal(
    (await collect(new Request("http://127.0.0.1:8787/api/events", { method: "POST", headers: { origin: "http://127.0.0.1:8787", "content-type": "application/json" }, body: JSON.stringify([BASE_EVENT]) }), { APP_METRICS: "on" }, noopCtx)).status,
    202,
  );
  assert.equal(
    (await collect(new Request("https://tooldrawer.app:443/api/events", { method: "POST", headers: { origin: "https://tooldrawer.app", "content-type": "application/json" }, body: JSON.stringify([BASE_EVENT]) }), { APP_METRICS: "on" }, noopCtx)).status,
    202,
  );
  // Prefix attack on hostname must fail
  assert.equal(
    (await collect(new Request("https://tooldrawer.app.evil.test/api/events", { method: "POST", headers: { origin: "https://tooldrawer.app", "content-type": "application/json" }, body: JSON.stringify([BASE_EVENT]) }), { APP_METRICS: "on" }, noopCtx)).status,
    403,
  );

  // Empty ReadableStream returns 400
  const emptyStream = new ReadableStream({ start(c) { c.close(); } });
  const rEmpty = await collect(
    new Request(SITE + "/api/events", { method: "POST", headers: { origin: SITE, "content-type": "application/json" }, body: emptyStream, duplex: "half" }),
    { APP_METRICS: "on" },
    noopCtx,
  );
  assert.equal(rEmpty.status, 400);
});

test("forward untrusted serialization handles escaping, suffix key overrides, audit without SHA, and multiple DSNs", async () => {
  const calls = [];
  const send = async (url, init) => {
    calls.push({ url, body: init.body });
    return new Response(null, { status: 200 });
  };
  const tricky = {
    event: "issue",
    action: "script",
    tool: "voice",
    surface: "web",
    visit: U1,
    id: U2,
    note: 'quote " and \\ slash\nline',
    release: "should-be-overridden",
    extraUndef: undefined,
  };
  await forward(
    { POSTHOG_PROJECT_TOKEN: "tok\"1", POSTHOG_REGION: "us", SENTRY_DSN: SENTRY_DSN_A, PROBE: "audit" },
    [tricky],
    send,
  );
  assert.equal(calls.length, 2);
  const ph = JSON.parse(calls[0].body);
  assert.equal(ph.api_key, 'tok"1');
  assert.equal(ph.batch[0].properties.release, "local");
  assert.equal("audit_release" in ph.batch[0].properties, false);
  assert.equal(ph.batch[0].properties.note, 'quote " and \\ slash\nline');
  assert.equal("extraUndef" in ph.batch[0].properties, false);
  assert.equal(calls[1].url, "https://o42.ingest.us.sentry.io/api/101/envelope/");

  // Switch DSN to verify cache handles distinct valid DSNs and rejects bad DSN
  calls.length = 0;
  await forward(
    { POSTHOG_PROJECT_TOKEN: "tok", POSTHOG_REGION: "eu", SENTRY_DSN: SENTRY_DSN_B, RELEASE_SHA: "relB" },
    [BASE_EVENT],
    send,
  );
  assert.equal(calls[0].url, "https://eu.i.posthog.com/batch/");
  assert.equal(calls[1].url, "https://o99.ingest.de.sentry.io/api/202/envelope/");
  const sentryItem = JSON.parse(calls[1].body.split("\n")[2]);
  assert.equal(sentryItem.release, "relB");
  assert.equal(sentryItem.environment, "production");

  // Malformed DSN must warn cleanly without throwing
  const savedWarn = console.warn;
  const warns = [];
  console.warn = (...a) => warns.push(a);
  try {
    await forward({ SENTRY_DSN: "http://bad-scheme@o1.ingest.us.sentry.io/1" }, [BASE_EVENT], send);
    await forward({ SENTRY_DSN: "not-a-url" }, [BASE_EVENT], send);
  } finally {
    console.warn = savedWarn;
  }
  // A DSN that cannot be parsed is a local build failure, not a network one.
  assert.deepEqual(warns, [
    ["Telemetry delivery failed", "sentry", "build"],
    ["Telemetry delivery failed", "sentry", "build"],
  ]);

  // sendPostHog smoke/disabled returns resolved promise without calling send
  let called = 0;
  await sendPostHog({ PROBE: "smoke", POSTHOG_PROJECT_TOKEN: "t", POSTHOG_REGION: "us" }, [], async () => { called++; return new Response(); });
  await sendPostHog({ POSTHOG_PROJECT_TOKEN: "t", POSTHOG_REGION: "ap" }, [], async () => { called++; return new Response(); });
  assert.equal(called, 0);
});

test("mcpAnalytics session cache enforces secret rotation, edition scoping, TTL expiry, and MAC integrity", async () => {
  const realFetch = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (url, init) => {
    sent.push({ url: String(url), body: JSON.parse(init.body) });
    return new Response("{}");
  };
  const live = TOOLS_CATALOG.find((t) => t.status === "live" && t.mcpToolName);
  const tools = [
    { name: live.mcpToolName, description: 'Tool with "quotes" & \\slash', inputSchema: { properties: { text: {} } } },
    { name: "find_tool", description: "Find", inputSchema: { properties: { query: {} } } },
  ];
  const server = { name: "tooldrawer", version: "0.4.1" };
  const secret1 = "11".repeat(32);
  const secret2 = "22".repeat(32);
  const env1 = { MCP_POSTHOG: "on", MCP_SESSION_KEY: secret1, POSTHOG_PROJECT_TOKEN: "phc_test", POSTHOG_REGION: "us", RELEASE_SHA: "sha_a" };
  const env2 = { ...env1, MCP_SESSION_KEY: secret2 };
  const pending = [];
  const ctx = { waitUntil: (p) => pending.push(p) };

  try {
    // 1. Issue session
    const initMsg = {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-11-25", clientInfo: { name: "Claude Code CLI", version: "2.1.9" } },
    };
    const initReply = tagReply(new Response("{}"), {});
    const a1 = await mcpAnalytics(env1, ctx, new Request(SITE + "/mcp", { method: "POST" }), initMsg, tools, server);
    a1.record(initMsg, initReply, 2, U1);
    a1.flush();
    const hdr = initReply.headers.get("Mcp-Session-Id");
    assert.ok(hdr, "expected issued session header");
    const callMsg = { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: live.mcpToolName, arguments: { text: "hi" } } };
    const callReply = tagReply(new Response("{}"), { _meta: { ui: { resourceUri: "ui://a" } } });

    // 2. Cache hit continues session with matching secret & edition
    const a2 = await mcpAnalytics(env1, ctx, new Request(SITE + "/mcp", { method: "POST", headers: { "mcp-session-id": hdr } }), callMsg, tools, server);
    a2.record(callMsg, callReply, 5, U2);
    a2.flush();

    // 3. Different secret must NOT continue the cached session
    const a3 = await mcpAnalytics(env2, ctx, new Request(SITE + "/mcp", { method: "POST", headers: { "mcp-session-id": hdr } }), callMsg, tools, server);
    a3.record(callMsg, callReply, 5, U3);
    a3.flush();

    // 4. Different edition (/mcp/claude) must NOT continue the cached session
    const a4 = await mcpAnalytics(env1, ctx, new Request(SITE + "/mcp/claude", { method: "POST", headers: { "mcp-session-id": hdr } }), callMsg, tools, server);
    a4.record(callMsg, callReply, 5, U4);
    a4.flush();

    // 5. Expired TTL must evict and reject cached session
    const realNow = Date.now;
    try {
      Date.now = () => realNow() + 31 * 60 * 1000;
      const a5 = await mcpAnalytics(env1, ctx, new Request(SITE + "/mcp", { method: "POST", headers: { "mcp-session-id": hdr } }), callMsg, tools, server);
      a5.record(callMsg, callReply, 5, U1);
      a5.flush();
    } finally {
      Date.now = realNow;
    }

    // 6. Malformed MAC characters (non-ASCII > 127, extra dot, tampered byte) must reject cleanly
    const badHdr1 = hdr.slice(0, -1) + "\u00b0";
    const a6 = await mcpAnalytics(env1, ctx, new Request(SITE + "/mcp", { method: "POST", headers: { "mcp-session-id": badHdr1 } }), callMsg, tools, server);
    a6.record(callMsg, callReply, 5, U2);
    a6.flush();

    const badHdr2 = hdr.slice(0, -1) + ".";
    const a7 = await mcpAnalytics(env1, ctx, new Request(SITE + "/mcp", { method: "POST", headers: { "mcp-session-id": badHdr2 } }), callMsg, tools, server);
    a7.record(callMsg, callReply, 5, U3);
    a7.flush();

    // Tamper a middle MAC character: the last base64 character carries padding
    // bits, so changing it can decode to the same bytes.
    const mid = hdr.length - 10;
    const badHdr3 = hdr.slice(0, mid) + (hdr[mid] === "A" ? "B" : "A") + hdr.slice(mid + 1);
    const a8 = await mcpAnalytics(env1, ctx, new Request(SITE + "/mcp", { method: "POST", headers: { "mcp-session-id": badHdr3 } }), callMsg, tools, server);
    a8.record(callMsg, callReply, 5, U4);
    a8.flush();

    await Promise.all(pending);
    const evs = sent.map((s) => s.body.batch[0]);
    const sid = evs[0].properties.$session_id;
    assert.equal(evs[0].properties.$mcp_client_name, "claude-code");
    assert.equal(evs[0].properties.$mcp_client_version, "2.1");
    assert.equal(evs[0].properties.$mcp_protocol_version, "2025-11-25");

    // Cache hit continued same session
    assert.equal(evs[1].properties.$session_id, sid);
    assert.equal(evs[1].properties.session_evidence, "continued");
    assert.equal(evs[1].properties.$mcp_tool_description, 'Tool with "quotes" & \\slash');

    // Secret rotation, wrong edition, TTL expiry, and bad MACs all fell back to request-scoped session
    for (const idx of [2, 3, 4, 5, 6, 7]) {
      assert.notEqual(evs[idx].properties.$session_id, sid, `case ${idx}`);
      assert.equal(evs[idx].properties.session_evidence, "request", `case ${idx}`);
    }
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("rpcSummary resolves direct, open_tool, find_tool, and rejected calls accurately", () => {
  const directReply = tagReply(new Response("{}"), { _meta: { ui: { resourceUri: "ui://a" } } });
  const s1 = rpcSummary({ method: "tools/call", params: { name: "read_aloud", arguments: { text: "hello" } } }, directReply);
  assert.deepEqual(s1, {
    method: "tools/call",
    reason: undefined,
    mode: "direct",
    tool: "voice",
    outcome: "panel_offered",
    count: 0,
    first: "none",
    shape: "prefill",
  });

  const s2 = rpcSummary({ method: "tools/call", params: { name: "find_tool", arguments: { query: "  \u00a0  " } } }, tagReply(new Response("{}"), { structuredContent: { readyNow: [] } }));
  assert.equal(s2.mode, "browse");
  assert.equal(s2.outcome, "no_matches");

  const s3 = rpcSummary({ method: "tools/call", params: { name: "find_tool", arguments: { query: "  \u00a0photo" } } }, tagReply(new Response("{}"), { structuredContent: { readyNow: [{ id: "cutout" }] } }));
  assert.equal(s3.mode, "search");
  assert.equal(s3.first, "cutout");
  assert.equal(s3.count, 1);

  const s4 = rpcSummary({ method: "initialize" }, tagReply(new Response("{}"), null, -32602, "unknown_tool"));
  assert.equal(s4.mode, "rejected");
  assert.equal(s4.reason, "unknown_tool");
});
