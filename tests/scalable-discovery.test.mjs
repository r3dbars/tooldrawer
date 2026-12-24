// Unit tests for scalable two-stage MCP discovery, compact descriptors,
// exact ID/alias precedence, and self-retiring boundary primitives.
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker/index.js";
import { TOOLS_CATALOG, getToolById, searchCatalog } from "../src/worker/catalog.js";
import { searchTools } from "../src/worker/find-tool-search.js";
import { MAX_DIRECT_LIST_TOOLS, TOOLS, directoryTools } from "../src/worker/mcp.js";
import { matchingBoundaries, normalizeBoundaryText, searchBoundary } from "../src/tools/search-boundary.js";
import { moreBoundaryRules } from "../src/tools/search-boundary-more.js";
import { resolveTool } from "../src/tools/registry.js";

const ctx = { waitUntil() {}, passThroughOnException() {} };
async function rpc(path, method, params = {}) {
  const res = await worker.fetch(new Request("https://tooldrawer.app" + path, {
    method: "POST",
    headers: { "content-type": "application/json", "X-ToolDrawer-Probe": "audit" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }), {}, ctx);
  return await res.json();
}

test("hosted tools/list caps direct tools and keeps open_tool.tool_id compact on both endpoints", async () => {
  assert.ok(TOOLS.length <= MAX_DIRECT_LIST_TOOLS + 2);
  assert.ok(directoryTools.length <= MAX_DIRECT_LIST_TOOLS + 2);
  for (const path of ["/mcp", "/mcp/claude"]) {
    const { result: { tools } } = await rpc(path, "tools/list");
    assert.ok(tools.length <= MAX_DIRECT_LIST_TOOLS + 2, `${path} listed ${tools.length} tools`);
    const open = tools.find((t) => t.name === "open_tool");
    const find = tools.find((t) => t.name === "find_tool");
    assert.ok(open && find, `${path} must list find_tool and open_tool`);
    const idDesc = open.inputSchema.properties.tool_id.description;
    assert.ok(idDesc.length >= 30 && idDesc.length <= 160, `${path} tool_id description should stay compact (${idDesc.length} chars)`);
    assert.match(idDesc, /find_tool/, `${path} tool_id description should point agents to find_tool`);
    assert.match(find.description, /open_tool/, `${path} find_tool should route to open_tool`);
  }
});

test("two-stage find_tool -> open_tool and direct calls agree for every live tool", async () => {
  for (const entry of TOOLS_CATALOG.filter((t) => t.status === "live")) {
    const found = (await rpc("/mcp", "tools/call", { name: "find_tool", arguments: { query: entry.examplePrompt } })).result.structuredContent;
    assert.equal(found.readyNow[0]?.id, entry.id, `find_tool top-1 for ${entry.id}`);
    assert.deepEqual(found.readyNow[0].openArgs, { tool_id: entry.id });
    const opened = (await rpc("/mcp", "tools/call", { name: "open_tool", arguments: found.readyNow[0].openArgs })).result.structuredContent;
    assert.equal(opened.tab, entry.id);
    const directArgs = entry.mcpToolName === "read_aloud" ? { text: "Hello from Example Co." } : {};
    const direct = (await rpc("/mcp", "tools/call", { name: entry.mcpToolName, arguments: directArgs })).result.structuredContent;
    assert.equal(direct.tab, entry.id);
  }
});

test("exact canonical IDs, MCP names and display names resolve unambiguously across catalog and registry", () => {
  for (const entry of TOOLS_CATALOG.filter((t) => t.status === "live")) {
    assert.equal(getToolById(entry.id)?.id, entry.id);
    assert.equal(getToolById(entry.mcpToolName)?.id, entry.id);
    assert.equal(resolveTool(entry.id)?.id, entry.id);
    assert.equal(resolveTool(entry.mcpToolName)?.id, entry.id);
    assert.deepEqual(searchCatalog(`  ${entry.mcpToolName.toUpperCase()}  `).liveMatches.map((t) => t.id), [entry.id]);
    assert.deepEqual(searchCatalog(entry.id).liveMatches.map((t) => t.id), [entry.id]);
  }
});

test("matchingBoundaries preserves every shipped boundary and detects capability coverage accurately", () => {
  const hits = matchingBoundaries("stabilize shaky video and turn it into a gif", moreBoundaryRules);
  assert.ok(hits.some((h) => h.id === "media-edit"));
  assert.equal(searchBoundary("convert a PDF to Word")?.id, "word-file");

  // None of the 11 shipped tools should self-trigger any boundary rule on their job statements.
  for (const t of TOOLS_CATALOG.filter((entry) => entry.status === "live")) {
    const statements = [
      `${t.id.replaceAll("-", " ")} ${t.name} ${t.tagline}`,
      t.examplePrompt || "",
      t.description || "",
    ];
    for (const text of statements) {
      assert.deepEqual(matchingBoundaries(text, moreBoundaryRules), [], `${t.id} should not trigger a boundary on "${text}"`);
    }
  }

  // A boundary rule predicate matches a tool whose own job statement actually covers that job.
  const mediaRule = hits.find((h) => h.id === "media-edit").rule;
  assert.equal(mediaRule.test(normalizeBoundaryText("Stabilize shaky handheld video and save a steady MP4.")), true);
  assert.equal(mediaRule.test(normalizeBoundaryText("Remove the background from a photo and save a transparent PNG.")), false);
});

test("find_tool preserves safety boundaries and never emits undefined makes fields", async () => {
  for (const [query, expected] of [
    ["convert a PDF to Word", "word-file"],
    ["transcribe Japanese audio", "english-only"],
    ["get transcript of a youtube video", "youtube"],
    ["remove the background from a video", "video-background"],
    ["upscale a video to 4k", "video-upscale"],
    ["book a flight to Denver", "shopping"],
    ["what is the weather this weekend", "no-tool"],
  ]) {
    const res = searchTools(query);
    assert.deepEqual(res.liveMatches, [], query);
    const payload = (await rpc("/mcp", "tools/call", { name: "find_tool", arguments: { query } })).result.structuredContent;
    assert.deepEqual(payload.readyNow, [], query);
    assert.equal(payload.unsupported, expected, query);
    for (const item of payload.instead ?? []) {
      assert.equal(typeof item.makes, "string", `${query}: makes missing on ${item.id}`);
      assert.ok(item.makes.length > 0, `${query}: empty makes on ${item.id}`);
      assert.equal("webUrl" in item, false, "instead must not invite opening an unsupported tool");
      assert.equal("howToOpen" in item, false, "instead must not carry howToOpen");
    }
  }
});
