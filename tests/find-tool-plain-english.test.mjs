import assert from "node:assert/strict";
import test from "node:test";
import { mcpResponse } from "../src/worker/mcp.js";
import { searchTools } from "../src/worker/find-tool-search.js";

async function find(query) {
  const url = new URL("https://example.com/mcp");
  const request = new Request(url, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "find_tool", arguments: { query } } }),
  });
  const response = await mcpResponse(request, {}, {}, url, url.pathname);
  const { result } = await response.json();
  assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
  assert.equal(result.structuredContent.query, query);
  return result.structuredContent;
}

for (const [id, query] of [
  ["upscale", "Make my photo twice its current size, please!"],
  ["cutout", "I only want the product from this picture"],
  ["add-captions", "I want the words on screen as they speak"],
  ["upscale", "Make my photo twice as big"],
  ["upscale", "Could you make this image twice as large?"],
  ["cutout", "Keep only the product in this picture"],
  ["cutout", "Keep only the subject in the image"],
  ["add-captions", "Put what they say on screen"],
  ["add-captions", "Show the words on screen as I talk"],
]) {
  test(`find_tool understands “${query}”`, async () => {
    const result = await find(query);
    assert.equal(result.readyNow[0]?.id, id);
    const hidden = searchTools(query, { transcribe: true, voice: true });
    assert.deepEqual(hidden.liveMatches.map(t => t.id), []);
    assert.equal(hidden.boundary?.id, "no-tool");
    assert.equal(searchTools(query, { [id]: true }).liveMatches[0]?.id, id);
  });
}

test("find_tool preserves alternate outputs, ambiguity and unsupported requests", async () => {
  assert.deepEqual((await find("captions")).readyNow.map(t => t.id), ["add-captions", "transcribe"]);
  assert.equal((await find("put what they say in a text file")).readyNow[0].id, "transcribe");
  for (const [query, reason] of [
    ["show the words on screen", "no-tool"],
    ["make the file twice as big", "no-tool"],
    ["make my photo twice as big and convert it to PDF", "no-tool"],
    ["remove the watermark from my photo", "object-removal"],
    ["translate what they say on screen into Spanish", "translate"],
  ]) {
    const result = await find(query);
    assert.deepEqual(result.readyNow, [], query);
    assert.equal(result.unsupported, reason, query);
  }
});
