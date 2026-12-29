import test from "node:test";
import assert from "node:assert/strict";
import { MCP_ERROR_MESSAGES, mcpAnalytics, mcpErrorMessage } from "../src/worker/mcp-analytics.js";
import { tagReply } from "../src/worker/observability.js";
import { TOOLS_CATALOG } from "../src/worker/catalog.js";
import { skills } from "../packages/tooldrawer/src/skills.mjs";

const live = TOOLS_CATALOG.find((t) => t.status === "live" && t.mcpToolName);
const env = {
  MCP_POSTHOG: "on",
  MCP_SESSION_KEY: "ab".repeat(32),
  POSTHOG_PROJECT_TOKEN: "phc_test_offline",
  POSTHOG_REGION: "us",
};
const tools = [
  { name: "find_tool", description: "Find a tool", inputSchema: { properties: { query: {} } } },
  {
    name: "open_tool",
    description: "Open a tool",
    inputSchema: { required: ["tool_id"], properties: { tool_id: {}, text: {}, youtube_url: {} } },
  },
  {
    name: live.mcpToolName,
    description: "Direct live tool",
    inputSchema: { properties: { text: {}, youtube_url: {} } },
  },
];
const server = { name: "tooldrawer-test", version: "1.0.0" };
const ok = (structuredContent, body = "{}") => tagReply(new Response(body), { structuredContent });
const err = (body = "{}") => tagReply(new Response(body), { isError: true });
const rejected = (body = "{}") => tagReply(new Response(body), undefined, -32602);

async function runOffline(entries, { url = "https://tooldrawer.test/mcp", headers = {}, batch = false } = {}) {
  const rawBodies = [];
  const events = [];
  const pending = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (target, init) => {
    assert.equal(target, "https://us.i.posthog.com/batch/");
    rawBodies.push(init.body);
    events.push(...JSON.parse(init.body).batch);
    return new Response("{}");
  };
  try {
    const request = new Request(url, { method: "POST", headers });
    const body = batch ? entries.map(([msg]) => msg) : entries[0][0];
    const analytics = await mcpAnalytics(
      env,
      { waitUntil: (p) => pending.push(p) },
      request,
      body,
      tools,
      server,
    );
    assert.ok(analytics, "expected mcpAnalytics collector");
    for (const [msg, response] of entries) {
      analytics.record(msg, response, 7, crypto.randomUUID());
    }
    analytics.flush();
    await Promise.all(pending);
  } finally {
    globalThis.fetch = realFetch;
  }
  return { raw: rawBodies.join("\n"), events };
}

function assertNoCanaries(raw, canaries) {
  const lower = raw.toLowerCase();
  for (const canary of canaries) {
    assert.ok(!lower.includes(canary.toLowerCase()), `canary leaked to sink: ${canary}`);
  }
}

test("find_tool raw query canaries never leak to the analytics sink", async () => {
  const canaries = [
    "canary_qmatch_9f2a",
    "canary_qmiss_7b4e",
    "canary_qobj_3c8d",
    "canary_matchid_4c2f",
    "canary_resp_7e1c",
  ];
  const entries = [
    [
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "find_tool", arguments: { query: `Translate ${canaries[0]} private contract` } },
      },
      ok({ readyNow: [{ id: live.id }] }, canaries[4]),
    ],
    [
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "find_tool", arguments: { query: `${canaries[1]} secret memo` } },
      },
      ok({ readyNow: [] }),
    ],
    [
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "find_tool", arguments: { query: { nested: canaries[2] } } },
      },
      rejected(),
    ],
    [
      {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "find_tool", arguments: { query: "audio" } },
      },
      ok({ readyNow: [{ id: canaries[3] }] }),
    ],
  ];

  const { raw, events } = await runOffline(entries, { batch: true });
  assert.equal(events.length, 4);
  assert.equal(events[0].properties.intent, "translation");
  assert.equal(events[0].properties.intent_source, "query");
  assert.equal(events[1].properties.intent, "unknown");
  assert.equal(events[1].properties.missing_capability, "no_match");
  assert.equal(events[2].properties.$mcp_error_message, "wrong_type");
  assert.equal(events[3].properties.top_match, "none");
  assertNoCanaries(raw, canaries);
});

test("raw argument values and arbitrary argument keys never leak to the analytics sink", async () => {
  const canaries = [
    "canary_text_4d1f",
    "canary_url_8e2b",
    "canary_tid_5a9c",
    "canary_argkey_6b3a",
    "canary_argval_2f7c",
    "canary_arr_1c5d",
    "canary_objval_9d3b",
  ];
  const entries = [
    [
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: live.mcpToolName, arguments: { text: canaries[0] } },
      },
      ok({}),
    ],
    [
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "open_tool",
          arguments: { tool_id: live.id, youtube_url: `https://youtu.be/${canaries[1]}` },
        },
      },
      ok({}),
    ],
    [
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "open_tool", arguments: { tool_id: canaries[2] } },
      },
      ok({ status: "not_found" }),
    ],
    [
      {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "open_tool", arguments: { tool_id: live.id, [canaries[3]]: canaries[4] } },
      },
      rejected(),
    ],
    [
      {
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: { name: live.mcpToolName, arguments: [canaries[5]] },
      },
      rejected(),
    ],
    [
      {
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: { name: live.mcpToolName, arguments: { text: { secret: canaries[6] } } },
      },
      rejected(),
    ],
  ];

  const { raw, events } = await runOffline(entries, { batch: true });
  assert.equal(events.length, 6);
  assert.deepEqual(events[0].properties.$mcp_input_keys, ["text"]);
  assert.equal(events[0].properties.input_kind, "prefill");
  assert.equal(events[1].properties.input_kind, "launch");
  assert.equal(events[2].properties.tool, "none");
  assert.equal(events[2].properties.missing_capability, "unknown_tool");
  assert.deepEqual(events[3].properties.$mcp_input_keys, ["tool_id"]);
  assert.equal(events[3].properties.missing_capability, "unknown_input_key");
  assert.equal(events[4].properties.$mcp_error_message, "object_required");
  assert.equal(events[5].properties.$mcp_error_message, "wrong_type");
  assertNoCanaries(raw, canaries);
});

test("fake tool names and their arguments never leak to the analytics sink", async () => {
  const canaries = [
    "canary_faketool_1e9d",
    "canary_fakekey_8a4c",
    "canary_fakeval_3d6e",
    "canary_faketool_ok_2a7f",
  ];
  const entries = [
    [
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: canaries[0], arguments: { [canaries[1]]: canaries[2] } },
      },
      rejected(),
    ],
    [
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: canaries[3], arguments: { query: canaries[2] } },
      },
      err(),
    ],
  ];

  const { raw, events } = await runOffline(entries, { batch: true });
  assert.equal(events.length, 2);
  for (const event of events) {
    assert.equal(event.event, "$mcp_tool_call");
    assert.equal(event.properties.$mcp_tool_name, "unknown");
    assert.equal(event.properties.tool, "none");
    assert.equal(event.properties.intent, "unknown");
    assert.equal(event.properties.missing_capability, "unknown_tool");
    assert.deepEqual(event.properties.$mcp_input_keys, []);
  }
  assertNoCanaries(raw, canaries);
});

test("protocol envelope fields, request metadata and signed session headers never leak", async () => {
  const canaries = [
    "canary_client_9c1b",
    "canary_ver_5e8f",
    "canary_proto_4f3c",
    "canary_uri_6a7b",
    "canary_qs_2b9e",
    "canary_ua_7c3d",
    "canary_hdr_8c4d",
    "canary_rpcid_3f5a",
    "canary_unknown_client_5d2a",
  ];
  const initReply = ok({});
  const initRun = await runOffline(
    [
      [
        {
          jsonrpc: "2.0",
          id: canaries[7],
          method: "initialize",
          params: {
            protocolVersion: canaries[2],
            clientInfo: { name: `Claude Desktop ${canaries[0]}`, version: `2.4.9-${canaries[1]}` },
            capabilities: { custom: { secret: canaries[0] } },
          },
        },
        initReply,
      ],
    ],
    {
      url: `https://tooldrawer.test/mcp?token=${canaries[4]}`,
      headers: { "user-agent": `CustomClient ${canaries[5]}` },
    },
  );
  const sessionHeader = initReply.headers.get("Mcp-Session-Id");
  assert.ok(sessionHeader, "expected signed Mcp-Session-Id header");
  assert.equal(initRun.events.length, 1);
  assert.equal(initRun.events[0].properties.$mcp_client_name, "claude-desktop");
  assert.equal(initRun.events[0].properties.$mcp_client_version, "2.4");
  assertNoCanaries(initRun.raw, [...canaries, sessionHeader]);

  const unknownClientRun = await runOffline([
    [
      {
        jsonrpc: "2.0",
        id: canaries[7],
        method: "initialize",
        params: {
          protocolVersion: canaries[2],
          clientInfo: { name: `PrivateHost ${canaries[8]}`, version: canaries[1] },
        },
      },
      ok({}),
    ],
  ]);
  assert.equal(unknownClientRun.events.length, 1);
  assert.equal(unknownClientRun.events[0].properties.$mcp_client_name, "unlisted", "a name off the allowlist is kept apart from no name, never sent raw");
  assert.equal(unknownClientRun.events[0].properties.$mcp_client_version, undefined);
  assertNoCanaries(unknownClientRun.raw, canaries);

  const followRun = await runOffline(
    [
      [
        {
          jsonrpc: "2.0",
          id: canaries[7],
          method: "resources/read",
          params: { uri: `ui://tooldrawer/${canaries[3]}` },
        },
        ok({}),
      ],
    ],
    {
      url: `https://tooldrawer.test/mcp?token=${canaries[4]}`,
      headers: { "mcp-session-id": `forged.${canaries[6]}` },
    },
  );
  assert.equal(followRun.events.length, 1);
  assert.equal(followRun.events[0].event, "$mcp_resource_read");
  assert.equal(followRun.events[0].properties.$mcp_resource_name, "tool_panel");
  assertNoCanaries(followRun.raw, canaries);
});

test("reading a skill is distinct from fetching a panel and never records the URI", async () => {
  const { uri } = skills[0];
  const canary = "canary_private_resource";
  const read = (id, uri) => ({ jsonrpc: "2.0", id, method: "resources/read", params: { uri } });
  const { raw, events } = await runOffline([
    [read(1, uri), ok({})],
    [read(2, "ui://tooldrawer/app.html"), ok({})],
    [read(3, "skill://tooldrawer/" + canary), rejected()],
    [read(4, uri), rejected()],
  ], { batch: true, headers: { "x-tooldrawer-probe": "audit" } });
  assert.deepEqual(events.map(e => e.properties.$mcp_resource_name), ["skill", "tool_panel", "unknown", "unknown"]);
  assertNoCanaries(raw, [uri, canary, "ui://tooldrawer/"]);
});

test("$mcp_error_message is always a fixed label or a JSON-RPC code", async () => {
  const canary = "canary_errmsg_5e1b";
  const call = (id, name, args) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
  const entries = [
    [call(1, live.mcpToolName, { text: canary }), err(`{"error":"${canary}"}`)],
    [call(2, live.mcpToolName, { text: canary }), tagReply(new Response("{}"), null, -32601)],
    [call(3, live.mcpToolName, { text: canary }), tagReply(new Response("{}"), null, -32001)],
    [call(4, live.mcpToolName, { text: canary }), tagReply(new Response("{}"), null, -1)],
    [call(6, live.mcpToolName, { text: canary }), new Response("oops", { status: 500 })],
    [call(7, "open_tool", {}), rejected()],
    [call(8, "open_tool", { tool_id: null }), rejected()],
    [call(9, live.mcpToolName, { [canary]: 1 }), tagReply(new Response("{}"), null, -32602, canary)],
    [call(10, `fake_${canary}`, { text: canary }), rejected()],
  ];
  const { raw, events } = await runOffline(entries, { batch: true });
  assert.equal(events.length, entries.length);
  const messages = events.map((e) => e.properties.$mcp_error_message);
  for (const m of messages) {
    assert.ok(MCP_ERROR_MESSAGES.includes(m) || /^-32\d{3}$/.test(m), `unexpected $mcp_error_message ${m}`);
  }
  assert.deepEqual(messages, [
    "error", "-32601", "-32001", "other", "exception",
    "missing", "null_value", "unsupported_key", "unknown_tool",
  ]);
  assertNoCanaries(raw, [canary]);
  assert.equal(mcpErrorMessage("-32700"), "-32700");
  assert.equal(mcpErrorMessage("-39999"), "other");
  assert.equal(mcpErrorMessage(`-${canary}`), "other");
  assert.equal(mcpErrorMessage({}), "other");
});
