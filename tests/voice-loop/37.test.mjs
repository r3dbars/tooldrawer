// MCP analytics for rejected read_aloud calls. An unknown argument key and an
// unsupported voice must reach PostHog as distinct bounded reasons, and neither
// the raw key, its value, the voice value nor the script may leave the worker.
// Every sink is in memory: PostHog fetch, MCP_USAGE and console.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";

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
    const source = [...exported]
      .map((n) => `export const ${n} = ${n === "CHUNKS" ? "{}" : '"stub"'};`)
      .join("\n");
    return { format: "module", source, shortCircuit: true };
  },
});
const { default: worker } = await import("../../src/worker/index.js");

const TOKEN = "phc_synthetic_project_token";
const KEY = "7a".repeat(32);
const SCRIPT = "Synthetic script quokka-ledger-4471 must stay on this device.";
const ODD_KEY = "private_param_zephyr";
const ODD_VALUE = "hidden-value-marmot-0918";
const NESTED = "nested-secret-otter-5523";
const BAD_VOICE = "qx_unlisted_voice_heron";
const SECRETS = [SCRIPT, "quokka-ledger-4471", ODD_KEY, ODD_VALUE, NESTED, BAD_VOICE, "heron", KEY, TOKEN];

// One MCP session against the real worker with every outbound path captured.
async function session(calls) {
  const sink = [], points = [], stray = [], logs = [], tasks = [], replies = [];
  const env = {
    MCP_METRICS: "on",
    MCP_USAGE: { writeDataPoint: (p) => points.push(structuredClone(p)) },
    MCP_POSTHOG: "on",
    MCP_SESSION_KEY: KEY,
    POSTHOG_REGION: "us",
    POSTHOG_PROJECT_TOKEN: TOKEN,
    RELEASE_SHA: "d".repeat(40),
  };
  const ctx = { waitUntil: (p) => tasks.push(p) };
  let header = null;
  const send = async (message) => {
    const headers = { "content-type": "application/json", "user-agent": "claude-code/2.0.0" };
    if (header) headers["mcp-session-id"] = header;
    const response = await worker.fetch(
      new Request("https://tooldrawer.app/mcp", { method: "POST", headers, body: JSON.stringify(message) }),
      env,
      ctx,
    );
    await Promise.all(tasks.splice(0));
    return response;
  };
  const realFetch = globalThis.fetch;
  const realConsole = {};
  for (const level of ["log", "info", "warn", "error", "debug"]) {
    realConsole[level] = console[level];
    console[level] = (...args) => logs.push([level, ...args]);
  }
  globalThis.fetch = async (url, init) => {
    if (String(url) !== "https://us.i.posthog.com/batch/") {
      stray.push(String(url));
      throw Error("offline test");
    }
    const body = JSON.parse(init.body);
    assert.equal(body.api_key, TOKEN);
    sink.push(...body.batch);
    return new Response(null, { status: 200 });
  };
  try {
    const init = await send({
      jsonrpc: "2.0",
      id: 0,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude-code", version: "2.0.0" } },
    });
    assert.equal(init.status, 200);
    header = init.headers.get("mcp-session-id");
    for (const [i, args] of calls.entries()) {
      const r = await send({ jsonrpc: "2.0", id: 10 + i, method: "tools/call", params: { name: "read_aloud", arguments: args } });
      replies.push(await r.json());
    }
  } finally {
    globalThis.fetch = realFetch;
    Object.assign(console, realConsole);
  }
  return { sink, points, stray, logs, replies, header };
}

const calls = (sink) => sink.filter((e) => e.event === "$mcp_tool_call").map((e) => e.properties);

function assertNoLeak(run) {
  assert.deepEqual(run.stray, [], "only the PostHog batch endpoint may be called");
  // The project token is the batch api_key and must not be copied into events.
  const texts = {
    posthog: JSON.stringify(run.sink),
    usage: JSON.stringify(run.points),
    console: run.logs.map((l) => l.map((x) => (typeof x === "string" ? x : x?.stack || JSON.stringify(x))).join(" ")).join("\n"),
  };
  for (const [where, text] of Object.entries(texts))
    for (const secret of SECRETS) assert.ok(!text.includes(secret), `${where} leaked ${secret}`);
  // A key name can only appear as a property value through $mcp_input_keys,
  // and only for declared read_aloud inputs.
  for (const p of calls(run.sink))
    for (const k of p.$mcp_input_keys) assert.ok(["text", "voice"].includes(k), `undeclared key ${k} exported`);
}

test("unknown read_aloud argument and unsupported voice export distinct bounded reasons", async () => {
  const run = await session([
    { text: SCRIPT, [ODD_KEY]: ODD_VALUE },
    { text: SCRIPT, voice: BAD_VOICE },
  ]);
  assert.match(run.header || "", /\./, "initialize issued a session handle");

  // Both are JSON-RPC validation errors, and neither reply echoes the input.
  for (const reply of run.replies) {
    assert.equal(reply.error?.code, -32602);
    for (const secret of SECRETS) assert.ok(!reply.error.message.includes(secret));
  }
  assert.notEqual(run.replies[0].error.message, run.replies[1].error.message);

  const [unknownKey, badVoice, ...rest] = calls(run.sink);
  assert.equal(rest.length, 0);
  const shared = {
    $mcp_tool_name: "read_aloud",
    $mcp_is_error: true,
    $mcp_error_type: "validation",
    outcome: "-32602",
    route: "rejected",
    $mcp_tool_category: "rejected",
    input_kind: "none",
    tool: "voice",
    intent: "voice",
    intent_source: "tool",
    session_evidence: "continued",
    $mcp_client_name: "claude-code",
    surface: "mcp",
    edition: "full",
  };
  for (const p of [unknownKey, badVoice]) for (const [k, v] of Object.entries(shared)) assert.equal(p[k], v, k);
  assert.equal(unknownKey.$session_id, badVoice.$session_id);

  assert.equal(unknownKey.$mcp_error_message, "unsupported_key");
  assert.equal(unknownKey.missing_capability, "unknown_input_key");
  assert.deepEqual(unknownKey.$mcp_input_keys, ["text"]);

  assert.equal(badVoice.$mcp_error_message, "invalid_value");
  assert.equal(badVoice.missing_capability, undefined, "a bad voice is not a missing capability");
  assert.deepEqual(badVoice.$mcp_input_keys, ["text", "voice"]);

  // Analytics Engine rows mirror the rejection without arguments.
  const rejected = run.points.filter((p) => p.blobs[0] === "tools/call");
  assert.equal(rejected.length, 2);
  for (const p of rejected) assert.deepEqual(p.blobs.slice(1, 4), ["rejected", "voice", "-32602"]);
  assertNoLeak(run);
});

test("an unknown key wins over a bad voice and nested or non-string values stay private", async () => {
  const run = await session([
    { voice: BAD_VOICE, text: SCRIPT, [ODD_KEY]: ODD_VALUE },
    { text: SCRIPT, [ODD_KEY]: { inner: NESTED, list: [NESTED] } },
    { text: SCRIPT, voice: { name: BAD_VOICE } },
  ]);
  const [both, nested, wrongVoiceType] = calls(run.sink);
  assert.equal(run.replies.length, 3);
  for (const reply of run.replies) assert.equal(reply.error?.code, -32602);

  assert.equal(both.$mcp_error_message, "unsupported_key");
  assert.equal(both.missing_capability, "unknown_input_key");
  assert.deepEqual(both.$mcp_input_keys, ["text", "voice"]);

  assert.equal(nested.$mcp_error_message, "unsupported_key");
  assert.equal(nested.missing_capability, "unknown_input_key");
  assert.deepEqual(nested.$mcp_input_keys, ["text"]);

  assert.equal(wrongVoiceType.$mcp_error_message, "wrong_type");
  assert.equal(wrongVoiceType.missing_capability, undefined);
  assertNoLeak(run);
});
