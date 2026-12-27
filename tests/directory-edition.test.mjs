// The Claude directory edition (/mcp/claude and DIRECTORY_HTML) serves only the
// tools listed in src/edition.js. That list is Speech to Text today. This file
// checks the production filter and fails if another tool is added without a
// policy decision (docs/connector-submission.md#claude).
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { directoryIds } from "../src/edition.js";
import { withBuildFiles } from "./build-output.mjs";

const LEFT_OUT = { id: "reframe-video", call: "reframe_video", request: "make a horizontal video vertical" };
const generatedUrl = new URL("../src/worker/html.generated.js", import.meta.url);
const skip = !existsSync(generatedUrl) && "run npm run build:ui first";

async function client(path) {
  const { default: worker } = await import("../src/worker/index.js");
  let id = 0, session;
  const send = async (method, params) => {
    const headers = { "content-type": "application/json", ...(session && { "mcp-session-id": session }) };
    const body = JSON.stringify({ jsonrpc: "2.0", id: ++id, method, ...(params && { params }) });
    const res = await worker.fetch(new Request("https://tooldrawer.app" + path, { method: "POST", headers, body }), {}, { waitUntil() {}, passThroughOnException() {} });
    session ??= res.headers.get("mcp-session-id") ?? undefined;
    return JSON.parse(await res.text());
  };
  const { result } = await send("initialize", { protocolVersion: "2025-06-18", capabilities: { extensions: { "io.modelcontextprotocol/ui": {} } }, clientInfo: { name: "claude-ai", version: "1.0.0" } });
  return {
    instructions: result.instructions,
    send,
    tools: async () => (await send("tools/list")).result.tools,
    call: (name, args) => send("tools/call", { name, arguments: args }),
  };
}
const idsFound = reply => reply.result.structuredContent.readyNow.map(tool => tool.id);
const editionText = async () => {
  const claude = await client("/mcp/claude");
  const tools = await claude.tools();
  const { resources } = (await claude.send("resources/list")).result;
  return JSON.stringify({ instructions: claude.instructions, tools, resource: resources[0] });
};

test("the Claude directory edition is Speech to Text until Anthropic agrees otherwise", () => {
  assert.deepEqual(directoryIds, ["transcribe"]);
});

test("a tool left off the edition list cannot be seen, opened or found in the Claude edition", { skip }, async () => {
  const claude = await client("/mcp/claude"), tools = await claude.tools();
  assert.ok(!tools.some(tool => tool.name === LEFT_OUT.call), "tools/list still has it");
  assert.ok(!tools.find(tool => tool.name === "open_tool").inputSchema.properties.tool_id.enum.includes(LEFT_OUT.id), "open_tool still offers it");
  for (const { name, description } of tools) assert.ok(!description.includes(LEFT_OUT.call), `${name} still points to it`);
  assert.equal((await claude.call(LEFT_OUT.call, {})).error?.code, -32602, "it can still be called");
  const { status, suggestions } = (await claude.call("open_tool", { tool_id: LEFT_OUT.id })).result.structuredContent;
  assert.equal(status, "not_found", "it can still be opened");
  assert.ok(!suggestions.some(tool => tool.id === LEFT_OUT.id), "open_tool still suggests it");
  for (const query of [LEFT_OUT.request, LEFT_OUT.id, ""]) {
    const reply = await claude.call("find_tool", { query });
    assert.ok(!idsFound(reply).includes(LEFT_OUT.id), `find_tool ${JSON.stringify(query)} still offers it`);
    assert.equal(reply.result.structuredContent.totalLive, tools.length - 2, "the count leaves out find_tool and open_tool");
  }
});

test("the full connector still serves a tool the Claude edition leaves out", { skip }, async () => {
  const full = await client("/mcp");
  assert.ok((await full.tools()).some(tool => tool.name === LEFT_OUT.call));
  assert.equal((await full.call("open_tool", { tool_id: LEFT_OUT.id })).result.structuredContent.tab, LEFT_OUT.id);
  assert.equal(idsFound(await full.call("find_tool", { query: LEFT_OUT.request }))[0], LEFT_OUT.id);
});

test("focused wording never names a call the edition does not list", { skip }, async () => {
  const text = await editionText();
  assert.doesNotMatch(text, /read_aloud|clean_audio|cutout|upscale|edit_video|add_captions|reframe_video|find_moments|identify_speakers|remove_music|kokoro|photo background/i);
  assert.match(text, /transcribe_audio/);
  assert.match(text, /Speech to Text/);
});

test("both endpoints refuse a removed tool and an old argument that chats may still send", { skip }, async () => {
  for (const path of ["/mcp", "/mcp/claude"]) {
    const { call, tools, instructions } = await client(path);
    assert.ok(!JSON.stringify([instructions, await tools()]).toLowerCase().includes("youtube"), path);
    const link = { youtube_url: "https://youtu.be/abcDE123_-4" };
    for (const name of ["youtube_transcript", "transcribe_audio"])
      assert.equal((await call(name, link)).error?.code, -32602, `${path} ${name}`);
  }
});

test("/mcp/claude serves the directory bundle", { skip }, async () => {
  const { DIRECTORY_HTML } = withBuildFiles(await import(generatedUrl.href));
  const { send } = await client("/mcp/claude");
  const { resources } = (await send("resources/list")).result;
  const read = await send("resources/read", { uri: resources[0].uri });
  assert.equal(read.result.contents[0].text, DIRECTORY_HTML);
});

test("the full chat library starts with only available panels", async () => {
  const { websiteApps } = await import("../src/website.js");
  const { startingTools } = await import("../src/tools/registry.js");
  assert.deepEqual(startingTools.map(tool => tool?.id), Object.keys(websiteApps));
});
