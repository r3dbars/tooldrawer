import assert from "node:assert/strict";
import test from "node:test";
import { mcpResponse } from "../src/worker/mcp.js";

async function rpc(method, params, flag, path = "/mcp") {
  const url = new URL(path, "https://example.com");
  const request = new Request(url, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  return (await mcpResponse(request, { FLUX_BETA: flag }, {}, url, url.pathname)).json();
}

const find = (query, flag, path) => rpc("tools/call", { name: "find_tool", arguments: { query } }, flag, path);

test("image discovery gives a local browser handoff without offering a panel or execution", async () => {
  for (const query of ["generate-image", "Text to image", "image generator", "create a picture from text"]) {
    const { result } = await find(query, "1", "/mcp?prompt=secret&token=private");
    const data = result.structuredContent;
    assert.deepEqual(JSON.parse(result.content[0].text), data);
    assert.equal(result._meta, undefined);
    assert.deepEqual(data.readyNow, []);
    assert.deepEqual(data.comingSoon, []);
    assert.equal(data.unsupported, "no-tool");
    assert.match(data.note, /Nothing has run/);
    assert.match(data.note, /locally.*WebGPU.*PNG/);
    assert.deepEqual(data.note.match(/https?:\S+/g), ["https://example.com/generate-image"]);
    assert.doesNotMatch(JSON.stringify(result), /secret|private/);
  }
  const audit = await find("generate an image", "1", "/mcp?td_probe=audit&prompt=secret");
  assert.ok(audit.result.structuredContent.note.endsWith("/generate-image?td_probe=audit"));
});

test("only the full endpoint and explicit string flag enable the link", async () => {
  const original = await find("generate image");
  assert.doesNotMatch(JSON.stringify(original), /generate-image/);
  for (const flag of [1, true, "true", "0"]) assert.deepEqual(await find("generate image", flag), original);
  assert.deepEqual(await find("generate image", "1", "/mcp/claude"), await find("generate image", undefined, "/mcp/claude"));
  for (const query of ["", "image generator.png", "generate image then upscale", "remove photo background", "generate image of a red kite"]) {
    assert.deepEqual(await find(query, "1"), await find(query));
  }
});

test("the beta adds no callable tool or panel", async () => {
  assert.deepEqual(await rpc("tools/list", {}, "1"), await rpc("tools/list", {}));
  const direct = await rpc("tools/call", { name: "generate_image", arguments: {} }, "1");
  assert.ok(direct.error || direct.result.isError);
  const open = await rpc("tools/call", { name: "open_tool", arguments: { tool_id: "generate-image" } }, "1");
  assert.equal(open.result.structuredContent.status, "not_found");
});
