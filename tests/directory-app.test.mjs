// Both chat resources (UI_HTML and DIRECTORY_HTML) replace the ext-apps App with
// src/ui/directory-app.js.
// Check that it accepts, rejects and transforms the same host data as the SDK
// schemas, and that both Apps send and dispatch the same things for the same
// host traffic.
import assert from "node:assert/strict";
import test from "node:test";
import * as core from "@modelcontextprotocol/core";
import * as ext from "@modelcontextprotocol/ext-apps";
import { App as LiteApp, PostMessageTransport, postTarget, testing as lite } from "../src/ui/directory-app.js";

// Deterministic pseudo-random numbers.
function rng(seed) {
  return () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Serialize with key order, undefined values and non-JSON numbers intact.
function show(value) {
  if (value === undefined) return "u";
  if (typeof value === "number") return Object.is(value, -0) ? "-0" : String(value);
  if (typeof value !== "object" || value === null) return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + Array.from(value, show).join(",") + "]";
  return "{" + Object.keys(value).map(k => JSON.stringify(k) + ":" + show(value[k])).join(",") + "}";
}

const styleVariables = {
  "--color-background-primary": "#ffffff", "--color-text-primary": "#111111", "--font-sans": "system-ui",
  "--border-radius-md": "8px", "--shadow-sm": "none", "--font-heading-2xl-line-height": "1.2",
};
const hostContext = {
  theme: "dark", styles: { variables: styleVariables, css: { fonts: "@font-face{font-family:x}" } },
  displayMode: "inline", availableDisplayModes: ["inline", "fullscreen"],
  containerDimensions: { maxHeight: 640, width: 700 }, locale: "en-US", timeZone: "America/Chicago",
  userAgent: "Host/1", platform: "desktop", deviceCapabilities: { touch: false, hover: true },
  safeAreaInsets: { top: 0, right: 0, bottom: 12, left: 0 },
  toolInfo: { id: "call-1", tool: { name: "extract", title: "Extract", description: "Copy text", inputSchema: {
    type: "object", properties: { text: { type: "string" }, hint: { type: "string", enum: ["a", "b"] } }, required: ["text"],
  }, annotations: { readOnlyHint: true }, _meta: { ui: { resourceUri: "ui://tooldrawer/x.html" } } } },
  extra: { kept: true },
};
const initResult = {
  protocolVersion: "2026-01-26", hostInfo: { name: "Host", version: "1.0", icons: [{ src: "a.png", sizes: ["48x48"] }] },
  hostCapabilities: {
    openLinks: {}, downloadFile: {}, updateModelContext: { text: {}, structuredContent: {} }, logging: {},
    serverTools: { listChanged: true }, sandbox: { csp: { connectDomains: ["https://a.example"] }, permissions: { microphone: {} } },
    experimental: { x: { y: 1 } }, unknownCapability: {},
  },
  hostContext,
  _meta: { "io.modelcontextprotocol/serverInfo": { name: "S", version: "2" } },
};
const toolResult = {
  content: [{ type: "text", text: '{"tab":"extract"}' }, { type: "image", data: "aGVsbG8=", mimeType: "image/png", annotations: { audience: ["user"], priority: 0.5, lastModified: "2026-12-16T10:00:00Z" } },
    { type: "resource", resource: { uri: "file:///a.txt", text: "hi" } }, { type: "resource_link", uri: "file:///b", name: "b", size: 3 }],
  structuredContent: { tab: "extract", webUrl: "https://example.invalid/claude/extract", note: "ready" },
  _meta: { "tooldrawer/call": "0b9b3b47-7f3c-4c5e-9d2e-3a4b5c6d7e8f", ui: { resourceUri: "ui://tooldrawer/claude-x.html" } },
  isError: false,
};
const seeds = {
  init: initResult, context: hostContext, caps: initResult.hostCapabilities, result: toolResult,
  input: { arguments: { tool_id: "extract", text: "Some text" } }, cancelled: { reason: "user" },
  request: { jsonrpc: "2.0", id: 4, method: "ping", params: { _meta: { progressToken: 3 } } },
  notification: { jsonrpc: "2.0", method: "ui/notifications/tool-result", params: toolResult },
  response: { jsonrpc: "2.0", id: 0, result: initResult },
  error: { jsonrpc: "2.0", id: 1, error: { code: -32001, message: "Request timed out", data: { a: 1 } } },
  cancel: { method: "notifications/cancelled", params: { requestId: 2, reason: "x" } },
  progress: { method: "notifications/progress", params: { progressToken: 1, progress: 0.5, total: 1 } },
  empty: { _meta: { progressToken: "t" } }, link: { isError: true, extra: 1 },
  badImage: { content: [{ type: "image", data: "not base64!", mimeType: "image/png" }] },
  badBlob: { content: [{ type: "resource", resource: { uri: "file:///a", blob: "%%%" } }] },
  badDate: { content: [{ type: "text", text: "t", annotations: { lastModified: "2026-02-30T10:00:00Z" } }] },
  goodDate: { content: [{ type: "text", text: "t", annotations: { lastModified: "2024-02-29T23:59:59.5+05:30", priority: 1 } }] },
};

const keys = ["jsonrpc", "id", "method", "params", "result", "error", "code", "message", "data", "_meta", "content", "type", "text",
  "structuredContent", "isError", "arguments", "reason", "tool", "toolInfo", "name", "version", "title", "icons", "src", "theme",
  "styles", "variables", "css", "fonts", "displayMode", "containerDimensions", "height", "maxHeight", "width", "maxWidth",
  "safeAreaInsets", "top", "left", "openLinks", "downloadFile", "updateModelContext", "experimental", "sandbox", "csp",
  "inputSchema", "properties", "required", "outputSchema", "$schema", "annotations", "audience", "priority", "lastModified",
  "resource", "uri", "blob", "mimeType", "progressToken", "progress", "requestId", "resultType", "__proto__", "constructor",
  "io.modelcontextprotocol/serverInfo", "io.modelcontextprotocol/related-task", "io.modelcontextprotocol/clientInfo",
  "--color-text-primary", "--not-a-variable", "platform", "locale", "hostInfo", "hostCapabilities", "hostContext", "protocolVersion"];
const strings = ["", "2.0", "1.0", "text", "image", "audio", "resource", "resource_link", "light", "dark", "inline", "pip",
  "object", "web", "mobile", "user", "assistant", "aGVsbG8=", "not base64!", "2026-12-16T10:00:00+01:00", "2026-02-30T10:00:00Z",
  "ping", "ui/resource-teardown", "x"];
const numbers = [0, -0, 1, -1, 0.5, 1.5, 2, 3, 640, 2 ** 53, -(2 ** 53), NaN, Infinity, -Infinity];

function randomValue(rand, depth) {
  const r = rand();
  if (r < 0.2) return strings[Math.floor(rand() * strings.length)];
  if (r < 0.35) return numbers[Math.floor(rand() * numbers.length)];
  if (r < 0.42) return rand() < 0.5;
  if (r < 0.47) return null;
  if (r < 0.52) return undefined;
  if (depth <= 0) return "leaf";
  if (r < 0.65) return Array.from({ length: Math.floor(rand() * 3) }, () => randomValue(rand, depth - 1));
  const out = {};
  for (let i = Math.floor(rand() * 4); i > 0; i--) out[keys[Math.floor(rand() * keys.length)]] = randomValue(rand, depth - 1);
  return out;
}
function mutate(value, rand, depth = 0) {
  if (rand() < 0.08 || depth > 6) return randomValue(rand, 2);
  if (Array.isArray(value)) {
    const out = value.map(v => rand() < 0.3 ? mutate(v, rand, depth + 1) : v);
    if (rand() < 0.1) out.push(randomValue(rand, 2));
    if (rand() < 0.1) out.pop();
    return out;
  }
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (rand() < 0.07) continue;
      out[k] = rand() < 0.35 ? mutate(v, rand, depth + 1) : v;
    }
    if (rand() < 0.12) out[keys[Math.floor(rand() * keys.length)]] = randomValue(rand, 2);
    return out;
  }
  return value;
}

// Parse a value with zod, or with the lite schema, as the SDK would.
function viaZod(schema, value) {
  try {
    const r = schema.safeParse(value);
    return r.success ? "ok " + show(r.data) : "fail";
  } catch (error) {
    return "throw";
  }
}
function viaLite(schema, value) {
  try {
    const [out, issues] = schema.r(value);
    return issues.length ? "fail" : "ok " + show(out);
  } catch {
    return "throw";
  }
}

const pairs = [
  ["JSON-RPC message", lite.rpcMessage, core.JSONRPCMessageSchema, ["request", "notification", "response", "error"]],
  ["JSON-RPC request", lite.rpcRequest, core.JSONRPCRequestSchema, ["request", "notification"]],
  ["JSON-RPC notification", lite.rpcNotification, core.JSONRPCNotificationSchema, ["notification", "request"]],
  ["JSON-RPC result", lite.rpcResult, core.JSONRPCResultResponseSchema, ["response", "error"]],
  ["JSON-RPC error", lite.rpcError, core.JSONRPCErrorResponseSchema, ["error", "response"]],
  ["initialize result", lite.initializeResult, ext.McpUiInitializeResultSchema, ["init"]],
  ["host context", lite.hostContext, ext.McpUiHostContextSchema, ["context"]],
  ["host capabilities", lite.hostCapabilities, ext.McpUiHostCapabilitiesSchema, ["caps"]],
  ["tool result", lite.callToolResult, ext.McpUiToolResultNotificationSchema.shape.params, ["result", "badImage", "badBlob", "badDate", "goodDate"]],
  ["tool input", lite.notificationParams["ui/notifications/tool-input"], ext.McpUiToolInputNotificationSchema.shape.params, ["input"]],
  ["tool cancelled", lite.notificationParams["ui/notifications/tool-cancelled"], ext.McpUiToolCancelledNotificationSchema.shape.params, ["cancelled"]],
  ["context changed", lite.notificationParams["ui/notifications/host-context-changed"], ext.McpUiHostContextChangedNotificationSchema.shape.params, ["context"]],
  ["empty result", lite.emptyResult, core.EmptyResultSchema, ["empty", "link"]],
  ["open link result", lite.isErrorResult, ext.McpUiOpenLinkResultSchema, ["link", "empty"]],
  ["download result", lite.isErrorResult, ext.McpUiDownloadFileResultSchema, ["link", "empty"]],
  ["implementation", lite.implementation, core.ImplementationSchema, ["init"]],
  ["cancelled notification", lite.cancelledNotification, core.CancelledNotificationSchema, ["cancel"]],
  ["progress notification", lite.progressNotification, core.ProgressNotificationSchema, ["progress"]],
];

for (const [name, mine, theirs, seedNames] of pairs) {
  test(`directory App validates ${name} like the SDK`, () => {
    const rand = rng(name.length * 7919);
    const inputs = seedNames.map(s => seeds[s]);
    if (name === "implementation") inputs.push(initResult.hostInfo);
    let accepted = 0;
    for (let i = 0; i < 4000; i++) {
      const base = inputs[i % inputs.length];
      const value = i < inputs.length ? base : i % 5 === 0 ? randomValue(rand, 4) : mutate(base, rand);
      const expected = viaZod(theirs, value);
      assert.equal(viaLite(mine, value), expected, `${name} #${i}: ${show(value)}`);
      if (expected.startsWith("ok")) accepted++;
    }
    assert.ok(accepted > 100, `${name} accepted only ${accepted} inputs`);
  });
}

// ---------- Protocol behavior side by side ----------
function environment() {
  const listeners = new Set();
  const log = [];
  const parent = { postMessage: message => log.push("send " + show(structuredClone(message))) };
  const frames = [];
  const win = {
    parent, innerWidth: 390,
    addEventListener: (type, fn) => type === "message" && listeners.add(fn),
    removeEventListener: (type, fn) => type === "message" && listeners.delete(fn),
  };
  const doc = { documentElement: { style: {}, getBoundingClientRect: () => ({ height: 480 }) }, body: {} };
  const globals = {
    window: win, document: doc,
    requestAnimationFrame: fn => frames.push(fn),
    ResizeObserver: class { observe() {} disconnect() {} },
  };
  return {
    log, frames, globals,
    deliver: (data, source = parent, origin = "https://host.example") => {
      for (const fn of [...listeners]) fn({ source, origin, data: structuredClone(data) });
    },
  };
}

async function run(AppClass, script) {
  const env = environment();
  const saved = {};
  for (const [k, v] of Object.entries(env.globals)) { saved[k] = globalThis[k]; Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true }); }
  const quiet = {};
  for (const level of ["debug", "log", "warn", "error"]) {
    quiet[level] = console[level];
    console[level] = (...args) => {
      // The SDK logs every payload it sends and parses; ours deliberately does not.
      if (level === "debug" && /^(Sending|Parsed) message/.test(args[0])) return;
      env.log.push(level + " " + (typeof args[0] === "string" ? args[0].split(":")[0] : ""));
    };
  }
  const settle = async () => { for (let i = 0; i < 20; i++) await null; };
  try {
    const app = new AppClass({ name: "tooldrawer", version: "0.4.1" }, {});
    const record = name => event => env.log.push(name + " " + show(event));
    app.ontoolinput = record("toolinput");
    app.ontoolresult = record("toolresult");
    app.onhostcontextchanged = record("hostcontextchanged");
    app.addEventListener("toolcancelled", record("toolcancelled"));
    app.onteardown = () => { env.log.push("teardown"); return {}; };
    const outcome = name => promise => promise.then(v => env.log.push(name + " resolved " + show(v)),
      e => env.log.push(name + " rejected " + e?.name + " " + String(e?.code) + " " + /timed? ?out/i.test(e?.message)));
    outcome("connect")(app.connect());
    await settle();
    await script({ app, env, settle, outcome });
    await settle();
    env.log.push("caps " + show(app.getHostCapabilities()), "host " + show(app.getHostVersion()), "context " + show(app.getHostContext()));
    for (const frame of env.frames.splice(0)) frame();
    await settle();
    // Closing rejects whatever is still pending and clears its timers.
    await app.close();
    await settle();
  } finally {
    for (const [k, v] of Object.entries(saved)) Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
    Object.assign(console, quiet);
  }
  return env.log;
}

const hostScripts = {
  "a normal launch, tool traffic, ping, teardown and unknown requests": async ({ env, settle }) => {
    env.deliver({ jsonrpc: "2.0", id: 0, result: initResult });
    await settle();
    env.deliver({ jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { arguments: { tool_id: "extract" }, stray: 1 } });
    env.deliver({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: toolResult });
    env.deliver({ jsonrpc: "2.0", method: "ui/notifications/host-context-changed", params: { theme: "light", safeAreaInsets: { top: 4, right: 0, bottom: 0, left: 0 } } });
    env.deliver({ jsonrpc: "2.0", method: "ui/notifications/tool-cancelled", params: { reason: "stopped" } });
    env.deliver({ jsonrpc: "2.0", method: "ui/notifications/tool-input-partial", params: { arguments: {} } });
    env.deliver({ jsonrpc: "2.0", id: 7, method: "ping" });
    env.deliver({ jsonrpc: "2.0", id: "8", method: "ping", params: { _meta: { progressToken: 1 } } });
    env.deliver({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "x" } });
    env.deliver({ jsonrpc: "2.0", id: 10, method: "nope/nothing" });
    env.deliver({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 9 } });
    env.deliver({ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken: 3, progress: 1 } });
    env.deliver({ jsonrpc: "2.0", id: 11, method: "ui/resource-teardown", params: { _meta: { "io.modelcontextprotocol/clientInfo": {} } } });
    await settle();
  },
  "malformed host messages and unknown sources": async ({ env, settle }) => {
    env.deliver({ jsonrpc: "2.0", id: 0, result: initResult }, {});
    env.deliver({ jsonrpc: "1.0", method: "x" });
    env.deliver("not an object");
    env.deliver({ jsonrpc: "2.0", method: "x", extra: true });
    env.deliver({ jsonrpc: "2.0", id: 0, result: { ...initResult, resultType: "complete" } });
    await settle();
    env.deliver({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { content: "bad" } });
    env.deliver({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { structuredContent: { tab: "redact", text: "x" } } });
    env.deliver({ jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { arguments: [] } });
    env.deliver({ jsonrpc: "2.0", method: "ui/notifications/host-context-changed", params: { theme: "blue" } });
    env.deliver({ jsonrpc: "2.0", id: 0, result: {} });
    env.deliver({ jsonrpc: "2.0", id: 44, error: { code: -1, message: "late" } });
    await settle();
  },
  "an initialize result the host schema rejects": async ({ env, settle }) => {
    env.deliver({ jsonrpc: "2.0", id: 0, result: { ...initResult, hostContext: { ...hostContext, styles: { variables: { "--made-up": "1" } } } } });
    await settle();
    env.deliver({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: toolResult });
  },
  "an initialize error": async ({ env, settle }) => {
    env.deliver({ jsonrpc: "2.0", id: 0, error: { code: -32601, message: "Method not found" } });
    await settle();
  },
  "host requests from the app: results, errors, timeouts and aborts": async ({ app, env, settle, outcome }) => {
    env.deliver({ jsonrpc: "2.0", id: 0, result: { protocolVersion: "x", hostInfo: { name: "H", version: "1" }, hostCapabilities: {}, hostContext: {} } });
    await settle();
    outcome("context")(app.updateModelContext({ content: [{ type: "text", text: "t" }] }, { timeout: 1000 }));
    outcome("link")(app.openLink({ url: "https://example.invalid" }, { timeout: 1000 }));
    outcome("save")(app.downloadFile({ contents: [] }, { timeout: 1000 }));
    outcome("context2")(app.updateModelContext({}, { timeout: 1000 }));
    outcome("link2")(app.openLink({ url: "https://example.invalid/2" }, { timeout: 5 }));
    const controller = new AbortController();
    outcome("save2")(app.downloadFile({ contents: [] }, { signal: controller.signal, timeout: 1000 }));
    const aborted = new AbortController();
    aborted.abort("gone");
    outcome("save3")(app.downloadFile({ contents: [] }, { signal: aborted.signal }));
    await settle();
    env.deliver({ jsonrpc: "2.0", id: 1, result: {} });
    env.deliver({ jsonrpc: "2.0", id: 2, result: { isError: true, extra: 1, resultType: "complete" } });
    env.deliver({ jsonrpc: "2.0", id: 3, error: { code: -32001, message: "Request timed out" } });
    env.deliver({ jsonrpc: "2.0", id: 4, result: { unexpected: 1 } });
    controller.abort("closed");
    await settle();
    await new Promise(r => setTimeout(r, 30));
    env.deliver({ jsonrpc: "2.0", id: 5, result: {} });
    env.deliver({ jsonrpc: "2.0", id: 6, result: {} });
    await settle();
  },
};

for (const [name, script] of Object.entries(hostScripts)) {
  test(`directory App matches the SDK App for ${name}`, async () => {
    const expected = await run(ext.App, script);
    const actual = await run(LiteApp, script);
    assert.deepEqual(actual, expected);
  });
}

test("directory App matches the SDK App over random host traffic", async () => {
  const rand = rng(42);
  const pool = [seeds.request, seeds.notification, seeds.error, seeds.response,
    { jsonrpc: "2.0", method: "ui/notifications/tool-input", params: seeds.input },
    { jsonrpc: "2.0", method: "ui/notifications/host-context-changed", params: hostContext },
    { jsonrpc: "2.0", method: "ui/notifications/tool-cancelled", params: seeds.cancelled },
    { jsonrpc: "2.0", id: 3, method: "ui/resource-teardown", params: {} }];
  for (let round = 0; round < 60; round++) {
    const messages = Array.from({ length: 8 }, () => {
      const base = pool[Math.floor(rand() * pool.length)];
      return rand() < 0.5 ? base : mutate(base, rand);
    });
    const init = rand() < 0.7 ? initResult : mutate(initResult, rand);
    const script = async ({ env, settle }) => {
      env.deliver({ jsonrpc: "2.0", id: 0, result: init });
      await settle();
      for (const message of messages) { env.deliver(message); await settle(); }
    };
    assert.deepEqual(await run(LiteApp, script), await run(ext.App, script), `round ${round}`);
  }
});

// ---------- Host origin pinning (ours only; the SDK posts to "*") ----------
function transportEnvironment() {
  const listeners = new Set();
  const sent = [];
  const parent = { postMessage: (message, target) => sent.push([message.method ?? message.id, target]) };
  const win = {
    parent,
    addEventListener: (type, fn) => type === "message" && listeners.add(fn),
    removeEventListener: (type, fn) => type === "message" && listeners.delete(fn),
  };
  const deliver = (data, origin, source = parent) => { for (const fn of [...listeners]) fn({ source, origin, data }); };
  return { win, parent, sent, deliver };
}

async function withWindow(win, fn) {
  const saved = globalThis.window, debug = console.debug;
  globalThis.window = win;
  console.debug = () => {};
  try { return await fn(); } finally { globalThis.window = saved; console.debug = debug; }
}

test("cancelling ui/initialize keeps the abort reason local", async () => {
  const controller = new AbortController();
  const sent = [];
  const parent = { postMessage(message, origin) {
    sent.push([message, origin]);
    if (message.method === "ui/initialize") controller.abort("canary-note.txt");
  } };
  await withWindow(new EventTarget(), async () => {
    const app = new LiteApp({ name: "Test", version: "1" });
    await assert.rejects(app.connect(new PostMessageTransport(parent, parent), {
      signal: controller.signal, timeout: 200,
    }), /canary-note\.txt/);
    assert.deepEqual(sent.slice(1), [[{
      jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: sent[0][0].id },
    }, "*"]]);
  });
});

test("transport pins the host origin from its first message", async () => {
  const env = transportEnvironment();
  await withWindow(env.win, async () => {
    const transport = new PostMessageTransport();
    const got = [];
    transport.onmessage = m => got.push(m.method ?? m.id);
    await transport.start();
    await transport.send({ jsonrpc: "2.0", id: 0, method: "ui/initialize", params: {} });
    env.deliver({ jsonrpc: "2.0", method: "x/stranger" }, "https://other.example", {});
    env.deliver({ jsonrpc: "2.0", id: 0, result: {} }, "https://host.example");
    env.deliver({ jsonrpc: "2.0", method: "x/spoof" }, "https://evil.example");
    env.deliver({ jsonrpc: "2.0", method: "x/real" }, "https://host.example");
    await transport.send({ jsonrpc: "2.0", method: "ui/notifications/initialized" });
    assert.deepEqual(got, [0, "x/real"]);
    assert.deepEqual(env.sent, [["ui/initialize", "*"], ["ui/notifications/initialized", "https://host.example"]]);
  });
});

test("transport keeps * for opaque and custom-scheme host origins", async () => {
  for (const origin of ["null", "sand-mcp-app://panel"]) {
    const env = transportEnvironment();
    await withWindow(env.win, async () => {
      const transport = new PostMessageTransport();
      const got = [];
      transport.onmessage = m => got.push(m.method);
      await transport.start();
      env.deliver({ jsonrpc: "2.0", method: "x/first" }, origin);
      env.deliver({ jsonrpc: "2.0", method: "x/other" }, "https://evil.example");
      await transport.send({ jsonrpc: "2.0", method: "x/reply" });
      assert.deepEqual(got, ["x/first"], origin);
      assert.deepEqual(env.sent, [["x/reply", "*"]], origin);
    });
  }
  assert.equal(postTarget("https://host.example"), "https://host.example");
  assert.equal(postTarget("http://localhost:8787"), "http://localhost:8787");
  assert.equal(postTarget(undefined), "*");
  assert.equal(postTarget("not a url"), "*");
});
