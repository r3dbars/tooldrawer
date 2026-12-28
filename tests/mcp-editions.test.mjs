// The full (/mcp) and focused Claude (/mcp/claude) editions are built by one
// function. Their wording must only route to tools the edition lists.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";

const generatedUrl = new URL("../src/worker/html.generated.js", import.meta.url);
const skip = !existsSync(generatedUrl) && "run npm run build:ui first";

async function rpc(path, method, params = {}) {
  const { default: worker } = await import("../src/worker/index.js");
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
  const req = new Request("https://tooldrawer.app" + path, { method: "POST", headers: { "content-type": "application/json" }, body });
  const res = await worker.fetch(req, {}, { waitUntil() {}, passThroughOnException() {} });
  return (await res.json()).result;
}

const init = path => rpc(path, "initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "example-client" } });
const list = async path => (await rpc(path, "tools/list")).tools;

test("the panel description names the tools available in that edition", { skip }, async () => {
  const { LIVE_TOOLS } = await import("../src/worker/shared.js");
  const { directoryIds } = await import("../src/edition.js");
  for (const path of ["/mcp", "/mcp/claude"]) {
    const { resources: [panel] } = await rpc(path, "resources/list");
    for (const tool of LIVE_TOOLS) {
      assert.equal(panel.description.includes(tool.name), path === "/mcp" || directoryIds.includes(tool.id), path + " " + tool.name);
    }
  }
});

test("focused instructions name only tools the focused edition lists", { skip }, async () => {
  const names = new Set((await list("/mcp/claude")).map(t => t.name));
  for (const pv of ["2025-06-18", "2025-03-26", "2025-11-25", "1999-01-01"]) {
    const { instructions } = await rpc("/mcp/claude", "initialize", { protocolVersion: pv });
    for (const called of instructions.match(/\b[a-z]+_[a-z_]+\b/g) ?? []) assert.ok(names.has(called), `${called} is listed`);
  }
  const full = (await init("/mcp")).instructions;
  assert.match(full, /read_aloud/);
  assert.doesNotMatch(full, /caption|audiobook|redact/);
});

test("focused tool descriptions do not route to unlisted tools", { skip }, async () => {
  const focused = await list("/mcp/claude");
  const names = new Set(focused.map(t => t.name));
  const allNames = (await list("/mcp")).map(t => t.name).filter(n => !names.has(n));
  // A route names the call ("use takes", "call caption"), lists it as a value or
  // spells a call name with an underscore. Plain words such as "it takes 2
  // replies" are not routes.
  for (const tool of focused) {
    const json = JSON.stringify(tool);
    for (const other of allNames) {
      const route = new RegExp(`\\b(?:use|call|with) ${other}\\b|"${other}"`);
      assert.ok(!(other.includes("_") ? json.includes(other) : route.test(json)), `${tool.name} routes to ${other}`);
    }
  }
});

test("script calls explain the server and link before a client sends text", { skip }, async () => {
  const tools = await list("/mcp");
  const text = "A paper boat on the river.";
  for (const name of ["read_aloud", "open_tool"]) {
    const { description } = tools.find(t => t.name === name);
    assert.match(description, /text .*reaches the server/i, name);
    assert.match(description, /webUrl may include (?:it|that text)/i, name);
    assert.match(description, /private script.*tool_id voice.*omit text/i, name);
    const args = name === "open_tool" ? { tool_id: "voice", text } : { text };
    const { structuredContent } = await rpc("/mcp", "tools/call", { name, arguments: args });
    const url = new URL(structuredContent.webUrl);
    assert.equal(url.search, "");
    assert.equal(new URLSearchParams(url.hash.slice(1)).get("text"), text);
  }
  const { structuredContent: blank } = await rpc("/mcp", "tools/call", { name: "open_tool", arguments: { tool_id: "voice" } });
  assert.equal(blank.text, "");
  assert.equal(new URL(blank.webUrl).hash, "");
});

test("open_tool offers the read_aloud voices and names every text-capable panel", { skip }, async () => {
  const tools = await list("/mcp");
  const byName = new Map(tools.map(t => [t.name, t]));
  const open = byName.get("open_tool").inputSchema.properties;
  assert.deepEqual(open.voice.enum, byName.get("read_aloud").inputSchema.properties.voice.enum);
  assert.equal(
    open.text.description,
    "Optional text already in chat for Text to Speech. Omit for private scripts so the user can paste them in the local panel."
  );
  // Every drawer with a text argument is named, so the list cannot drift.
  const { getToolById } = await import("../src/worker/catalog.js");
  for (const tool of tools) {
    if (tool.name === "open_tool" || tool.name === "read_aloud" || !tool.inputSchema.properties.text) continue;
    const name = getToolById(tool.name).name;
    assert.ok(open.text.description.includes(name), `${tool.name} (${name}) is named`);
  }
});

test("open_tool keeps accepting voice names at runtime", { skip }, async () => {
  const call = args => rpc("/mcp", "tools/call", { name: "open_tool", arguments: args });
  const voice = await call({ tool_id: "voice", text: "Hello from Example Co.", voice: "George" });
  assert.equal(voice.structuredContent.voice, "bm_george");
  const cutout = await call({ tool_id: "cutout" });
  assert.equal(cutout.structuredContent.tab, "cutout");
});
