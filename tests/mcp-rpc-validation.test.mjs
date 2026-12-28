// JSON-RPC shape checks on POST /mcp: malformed messages get -32600 instead of
// a Worker exception, and oversized bodies or batches are refused early.
import test from "node:test";
import assert from "node:assert/strict";

const ORIGIN = "https://tooldrawer.app";
const { default: worker } = await import("../src/worker/index.js");
const { TOOLS_CATALOG } = await import("../src/worker/catalog.js");
const { directoryIds } = await import("../src/edition.js");

function post(body, { path = "/mcp", headers = {}, env = {} } = {}) {
  const init = { method: "POST", headers: { "content-type": "application/json", ...headers } };
  init.body = typeof body === "string" ? body : JSON.stringify(body);
  return worker.fetch(new Request(ORIGIN + path, init), env, { waitUntil() {}, passThroughOnException() {} });
}

const INVALID = { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } };

test("non-object messages are Invalid Request, not a Worker exception", async () => {
  for (const body of ["null", "1", '"x"', "true", "[null]", "[1]", '[[]]']) {
    const res = await post(body);
    assert.equal(res.status, 200, body);
    const reply = await res.json();
    assert.deepEqual(body.startsWith("[") ? reply[0] : reply, INVALID, body);
  }
});

test("requests need jsonrpc 2.0, a string method and a string or number id", async () => {
  const bad = [
    { id: 1, method: "ping" },
    { jsonrpc: "1.0", id: 1, method: "ping" },
    { jsonrpc: "2.0", id: 1 },
    { jsonrpc: "2.0", id: 1, method: 7 },
    { jsonrpc: "2.0", id: null, method: "ping" },
    { jsonrpc: "2.0", id: null, method: "tools/call", params: { name: "open_tool", arguments: { tool_id: "home" } } },
    { jsonrpc: "2.0", id: true, method: "ping" },
    { jsonrpc: "2.0", id: { a: 1 }, method: "ping" },
    { jsonrpc: "2.0", id: [1], method: "ping" },
  ];
  for (const msg of bad) {
    const res = await post(msg);
    assert.equal(res.status, 200, JSON.stringify(msg));
    assert.deepEqual(await res.json(), INVALID, JSON.stringify(msg));
  }
  for (const id of [0, 7, "a", ""]) {
    const res = await post({ jsonrpc: "2.0", id, method: "ping" });
    assert.deepEqual(await res.json(), { jsonrpc: "2.0", id, result: {} });
  }
});

// The reply to a wrong argument is how an agent finds the right one. What it sent can be a
// private path or sentence, so none of it comes back.
test("a refused argument says what the call takes and repeats nothing", async () => {
  for (const path of ["/mcp", "/mcp/claude"]) {
    const send = async (method, params) => (await post({ jsonrpc: "2.0", id: 1, method, params }, { path })).json();
    const refused = async (name, args) => {
      const { error } = await send("tools/call", { name, arguments: args });
      assert.equal(error?.code, -32602, `${path} ${name}`);
      assert.doesNotMatch(error.message, /canary/i, `${path} ${name}`);
      return error.message;
    };
    const schemas = Object.fromEntries((await send("tools/list")).result.tools.map((tool) => [tool.name, tool.inputSchema]));
    for (const [name, { properties, required = [] }] of Object.entries(schemas)) {
      const needed = Object.fromEntries(required.map((key) => [key, "voice"]));
      const message = await refused(name, { ...needed, canaryPath: "/private/canary.wav" });
      const takes = Object.keys(properties);
      if (takes.length) assert.equal(message, `${name} takes only these arguments: ${takes.join(", ")}.`);
      else assert.match(message, new RegExp(`^${name} takes no arguments\\. It takes no file path: the user picks the file in its panel\\.`));
      for (const key of required) assert.match(await refused(name, {}), new RegExp(`requires ${key}\\b`));
    }
    const missing = await refused("open_tool", {});
    const offered = path === "/mcp" ? ["home", ...TOOLS_CATALOG.map((tool) => tool.id)] : ["home", ...directoryIds];
    for (const id of offered) assert.ok(missing.includes(id), `${path} leaves out ${id}`);
    for (const tool of TOOLS_CATALOG) {
      if (!offered.includes(tool.id) || tool.id === "voice") continue;
      for (const key of ["inputPath", "/private/canary.wav"]) {
        const message = await refused("open_tool", { tool_id: tool.id, [key]: "/private/canary.wav" });
        assert.ok(message.startsWith(`open_tool takes only tool_id for ${tool.id}.`));
        assert.match(message, /picks the file in its panel/);
      }
    }
    if (path === "/mcp") {
      assert.match(await refused("open_tool", { tool_id: "cutout", text: "canary" }), /takes only tool_id for cutout\. It takes no file path.*npx -y tooldrawer cutout /);
      for (const [name, args] of [["read_aloud", { text: "Hello" }], ["open_tool", { tool_id: "voice" }]]) {
        const message = await refused(name, { ...args, voice: "canary" });
        for (const voice of schemas.read_aloud.properties.voice.enum) assert.ok(message.includes(voice), `${path} ${name} leaves out ${voice}`);
      }
    } else {
      assert.match(await refused("open_tool", { tool_id: "cutout", text: "canary" }), /takes only these arguments: tool_id/);
      assert.match(await refused("read_aloud", { text: "Hello" }), /Unknown tool/);
    }
    for (const [method, list] of [["skills/get", "skills/list"], ["resources/read", "resources/list"]]) {
      const { error } = await send(method, { uri: "ui://canary" });
      assert.match(error.message, new RegExp(`Call ${list} for `));
      assert.doesNotMatch(error.message, /canary/);
    }
  }
});

test("only a missing id is a notification", async () => {
  const res = await post({ jsonrpc: "2.0", method: "notifications/initialized" });
  assert.equal(res.status, 202);
  assert.equal(await res.text(), "");
});

test("an invalid envelope cannot disappear as a notification", async () => {
  for (const path of ["/mcp", "/mcp/claude"]) {
    const malformed = [{}, { jsonrpc: "2.0" }, { jsonrpc: "1.0", method: "ping" },
      { jsonrpc: "2.0", method: 7 }, { jsonrpc: "2.0", method: "notifications/initialized", params: false }];
    for (const msg of malformed) assert.deepEqual(await (await post(msg, { path })).json(), INVALID);
    const quiet = { jsonrpc: "2.0", method: "notifications/initialized" };
    const ping = { jsonrpc: "2.0", id: "next", method: "ping" };
    const result = await post([quiet, ...malformed, ping], { path });
    assert.deepEqual(await result.json(), [...malformed.map(() => INVALID), { jsonrpc: "2.0", id: "next", result: {} }]);
  }
});

test("an id too large to echo exactly cannot be mistaken for another request", async () => {
  // JSON.parse rounds the large integer and turns the exponent into infinity.
  for (const id of ["9007199254740993", "-9007199254740993", "1e400", "-1e400"]) {
    const res = await post('{"jsonrpc":"2.0","method":"ping","id":' + id + '}');
    assert.deepEqual(await res.json(), INVALID);
    const exact = { jsonrpc: "2.0", method: "ping", id };
    assert.deepEqual(await (await post(exact)).json(), { jsonrpc: "2.0", id, result: {} });
  }
});

test("malformed parameters fail before a cached reply and the next request still works", async () => {
  for (const path of ["/mcp", "/mcp/claude"]) {
    for (const method of ["initialize", "ping", "tools/list", "skills/list", "resources/list", "resources/templates/list"]) {
      for (const params of [null, 0, true, "canary", ["canary"]]) {
        const bad = { jsonrpc: "2.0", id: 3, method, params };
        const reply = await (await post(bad, { path })).json();
        assert.equal(reply.id, 3);
        assert.equal(reply.error?.code, -32602, method);
        assert.doesNotMatch(reply.error.message, /canary/);
      }
      const ok = await post({ jsonrpc: "2.0", id: 4, method, params: {} }, { path });
      assert.ok((await ok.json()).result, method);
    }
  }
});

test("an empty batch is Invalid Request and a notification-only batch gets a bare 202", async () => {
  const empty = await post([]);
  assert.equal(empty.status, 200);
  assert.deepEqual(await empty.json(), INVALID);

  const quiet = await post([
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 1 } },
  ]);
  assert.equal(quiet.status, 202);
  assert.equal(await quiet.text(), "");

  const mixed = await post([{ jsonrpc: "2.0", method: "notifications/initialized" }, { jsonrpc: "2.0", id: 1, method: "ping" }, null]);
  assert.equal(mixed.status, 200);
  assert.deepEqual(await mixed.json(), [{ jsonrpc: "2.0", id: 1, result: {} }, INVALID]);
});

test("batches over 50 messages are refused", async () => {
  const ping = (i) => ({ jsonrpc: "2.0", id: i, method: "ping" });
  const ok = await post(Array.from({ length: 50 }, (_, i) => ping(i)));
  assert.equal((await ok.json()).length, 50);
  const res = await post(Array.from({ length: 51 }, (_, i) => ping(i)));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), INVALID);
});

test("bodies over 2 MB get 413 by declared or actual length", async () => {
  const call = (text) => ({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read_aloud", arguments: { text } } });
  // A long draft well under the cap still opens the panel.
  const draft = await post(call("Sample sentence for the narrator. ".repeat(20000)));
  assert.equal(draft.status, 200);
  assert.equal((await draft.json()).result.isError, undefined);

  const huge = JSON.stringify(call("x".repeat(2 * 1024 * 1024)));
  const actual = await post(huge);
  assert.equal(actual.status, 413);
  assert.equal((await actual.json()).error.code, -32600);

  const declared = await post(JSON.stringify(call("short")), { headers: { "content-length": String(3 * 1024 * 1024) } });
  assert.equal(declared.status, 413);
});

test("non-JSON content types are 415 and never parsed", async () => {
  for (const type of ["text/plain", "application/x-www-form-urlencoded", "multipart/form-data", ""]) {
    const res = await post('{"jsonrpc":"2.0","id":1,"method":"ping"}', { headers: { "content-type": type } });
    assert.equal(res.status, 415, type);
    assert.deepEqual(await res.json(), { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Unsupported Media Type" } });
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  }
  const charset = await post({ jsonrpc: "2.0", id: 1, method: "ping" }, { headers: { "content-type": "application/json; charset=utf-8" } });
  assert.deepEqual(await charset.json(), { jsonrpc: "2.0", id: 1, result: {} });
  assert.equal(charset.headers.get("strict-transport-security"), "max-age=31536000; includeSubDomains");
  const missing = await worker.fetch(new Request(ORIGIN + "/mcp", { method: "POST", body: '{"jsonrpc":"2.0","id":1,"method":"ping"}' }), {}, { waitUntil() {} });
  assert.equal(missing.status, 415);
});

test("malformed content-length is refused as too large", async () => {
  // Fetch Request drops non-numeric Content-Length, so the Worker must see the
  // raw header the way the edge would: mock get() the same way the throw path does.
  for (const length of ["-1", "1e7", "0x200000", " 32", "2_000_000"]) {
    const req = new Request(ORIGIN + "/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{"jsonrpc":"2.0","id":1,"method":"ping"}',
    });
    const real = req.headers;
    Object.defineProperty(req, "headers", {
      value: { get: (name) => (name.toLowerCase() === "content-length" ? length : real.get(name)) },
    });
    const res = await worker.fetch(req, {}, { waitUntil() {} });
    assert.equal(res.status, 413, length);
  }
});

test("unknown methods do not echo unbounded or hostile names", async () => {
  const ok = await post({ jsonrpc: "2.0", id: 10, method: "sampling/createMessage" });
  assert.deepEqual(await ok.json(), { jsonrpc: "2.0", id: 10, error: { code: -32601, message: "Method not found: sampling/createMessage" } });
  const hostile = "x".repeat(200) + "<script>";
  const res = await post({ jsonrpc: "2.0", id: 11, method: hostile });
  const { error } = await res.json();
  assert.equal(error.code, -32601);
  assert.equal(error.message, "Method not found: unknown");
  assert.doesNotMatch(error.message, /script/i);
  assert.ok(!error.message.includes(hostile.slice(0, 40)));
});

test("an MCP failure outside the recorded call path reaches the server error metric", async () => {
  const points = [];
  const env = { MCP_METRICS: "on", MCP_USAGE: { writeDataPoint: (p) => points.push(p) } };
  const req = new Request(ORIGIN + "/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  const boom = new TypeError("synthetic read failure");
  const real = req.headers;
  const headers = { get: (name) => { if (name === "content-length") throw boom; return real.get(name); } };
  Object.defineProperty(req, "headers", { value: headers });
  await assert.rejects(worker.fetch(req, env, { waitUntil() {} }), (err) => err === boom);
  const failures = points.filter((p) => p.blobs[0] === "server_error");
  assert.equal(failures.length, 1);
  assert.equal(failures[0].blobs[1], "mcp");
});

test("a streamed body without a length stops at the cap", async () => {
  let pulled = 0;
  const chunk = new Uint8Array(256 * 1024).fill(32);
  const body = new ReadableStream({
    pull(controller) {
      pulled++;
      if (pulled > 64) controller.close();
      else controller.enqueue(chunk);
    },
  });
  const req = new Request(ORIGIN + "/mcp", { method: "POST", body, duplex: "half", headers: { "content-type": "application/json" } });
  assert.equal(req.headers.get("content-length"), null);
  const res = await worker.fetch(req, {}, { waitUntil() {} });
  assert.equal(res.status, 413);
  assert.ok(pulled < 20, "stopped reading soon after 2 MB");

  const parts = ['{"jsonrpc":"2.0",', '"id":"s","method":"ping"}'].map((t) => new TextEncoder().encode(t));
  const small = new ReadableStream({ pull(c) { parts.length ? c.enqueue(parts.shift()) : c.close(); } });
  const ok = await worker.fetch(new Request(ORIGIN + "/mcp", { method: "POST", body: small, duplex: "half", headers: { "content-type": "application/json" } }), {}, { waitUntil() {} });
  assert.deepEqual(await ok.json(), { jsonrpc: "2.0", id: "s", result: {} });
});

test("invalid UTF-8 is a parse error, not a Worker exception", async () => {
  const res = await worker.fetch(new Request(ORIGIN + "/mcp", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: new Uint8Array([0x7b, 0xff, 0x7d]),
  }), {}, { waitUntil() {} });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
});
