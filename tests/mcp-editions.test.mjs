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

test("focused instructions name only tools the focused edition lists", { skip }, async () => {
  const names = new Set((await list("/mcp/claude")).map(t => t.name));
  for (const pv of ["2025-06-18", "2025-03-26", "2025-11-25", "1999-01-01"]) {
    const { instructions } = await rpc("/mcp/claude", "initialize", { protocolVersion: pv });
    assert.doesNotMatch(instructions, /caption|read_aloud|voice/, pv);
    for (const called of instructions.match(/\b[a-z]+_[a-z_]+\b/g)) assert.ok(names.has(called), `${called} is listed`);
  }
  const full = (await init("/mcp")).instructions;
  assert.match(full, /Reserve caption/);
  assert.match(full, /read_aloud/);
});

test("focused tool descriptions do not route to unlisted tools", { skip }, async () => {
  const focused = await list("/mcp/claude");
  const names = new Set(focused.map(t => t.name));
  const allNames = (await list("/mcp")).map(t => t.name).filter(n => !names.has(n));
  for (const tool of focused) {
    for (const other of allNames) assert.ok(!JSON.stringify(tool).includes(other), `${tool.name} mentions ${other}`);
  }
});
