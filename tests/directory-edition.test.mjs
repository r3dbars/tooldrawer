// The Claude directory edition (/mcp/claude and DIRECTORY_HTML) must not offer
// or reach YouTube: directory policy requires us to own or control every
// endpoint the software connects to (src/edition.js). The full /mcp edition and
// its chat panel leave it out too, for OpenAI's plugin review (hostedMcpOmits).
// The website and the CLI keep YouTube Transcript.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { directoryIds } from "../src/edition.js";
import { withBuildFiles } from "./build-output.mjs";

const generatedUrl = new URL("../src/worker/html.generated.js", import.meta.url);
const skip = !existsSync(generatedUrl) && "run npm run build:ui first";
const ORIGIN = "https://tooldrawer.app";
// Names and paths that only the YouTube feature uses.
const YOUTUBE = ["youtube_transcript", "youtube_url", "/api/youtube"];

async function client(path) {
  const { default: worker } = await import("../src/worker/index.js");
  let id = 0, session;
  return async (method, params) => {
    const headers = { "content-type": "application/json", ...(session && { "mcp-session-id": session }) };
    const body = JSON.stringify({ jsonrpc: "2.0", id: ++id, method, ...(params && { params }) });
    const res = await worker.fetch(new Request(ORIGIN + path, { method: "POST", headers, body }), {}, { waitUntil() {}, passThroughOnException() {} });
    session ??= res.headers.get("mcp-session-id") ?? undefined;
    return JSON.parse(await res.text());
  };
}

const initParams = { protocolVersion: "2025-06-18", capabilities: { extensions: { "io.modelcontextprotocol/ui": {} } }, clientInfo: { name: "claude-ai", version: "1.0.0" } };

// Directory policy §4B excludes software that uses AI models to generate audio
// or edit images. Adding a tool here needs Anthropic's written permission first
// (docs/connector-submission.md#claude).
test("Claude edition offers only Speech to Text and mentions no audio or image generation", { skip }, async () => {
  assert.deepEqual(directoryIds, ["transcribe"]);
  const focused = await client("/mcp/claude");
  const init = await focused("initialize", initParams);
  const { tools } = (await focused("tools/list")).result;
  const { resources } = (await focused("resources/list")).result;
  const text = JSON.stringify({ instructions: init.result.instructions, tools, about: resources[0].description });
  assert.doesNotMatch(text, /read_aloud|clean_audio|clean-audio|cutout|upscale|voiceover|text to speech|voice id|kokoro|photo/i);
  for (const [name, id] of [["read_aloud", "voice"], ["clean_audio", "clean-audio"], ["cutout", "cutout"], ["upscale", "upscale"]]) {
    assert.equal((await focused("tools/call", { name, arguments: name === "read_aloud" ? { text: "Hello" } : {} })).error?.code, -32602, name);
    assert.equal((await focused("tools/call", { name: "open_tool", arguments: { tool_id: id } })).error?.code, -32602, id);
  }
  for (const query of ["", "make a voiceover", "remove a photo background", "reduce noise in a recording", "enlarge a small photo"]) {
    const found = (await focused("tools/call", { name: "find_tool", arguments: { query } })).result.structuredContent;
    const offered = JSON.stringify([found.readyNow, found.comingSoon, found.instead ?? []]);
    assert.doesNotMatch(offered, /read_aloud|clean_audio|cutout|upscale/, `find_tool ${JSON.stringify(query)}`);
  }
});

test("Claude edition tool list, schemas and instructions omit YouTube", { skip }, async () => {
  const focused = await client("/mcp/claude");
  const init = await focused("initialize", initParams);
  const { tools } = (await focused("tools/list")).result;
  const text = JSON.stringify({ instructions: init.result.instructions, tools }).toLowerCase();
  for (const name of YOUTUBE) assert(!text.includes(name), `focused edition mentions ${name}`);
  assert(!text.includes("youtube"), "focused edition mentions YouTube");
  const transcribe = tools.find(t => t.name === "transcribe_audio");
  assert(transcribe, "focused edition lists transcribe_audio");
  assert(!("youtube_url" in transcribe.inputSchema.properties));
  assert(!tools.find(t => t.name === "open_tool").inputSchema.properties.tool_id.enum.includes("youtube"));

  // Every way in is closed, not only hidden from the list.
  for (const call of [
    { name: "youtube_transcript", arguments: { youtube_url: "https://youtu.be/abcDE123_-4" } },
    { name: "open_tool", arguments: { tool_id: "youtube" } },
    { name: "transcribe_audio", arguments: { youtube_url: "https://youtu.be/abcDE123_-4" } },
  ]) assert.equal((await focused("tools/call", call)).error?.code, -32602, `focused edition rejects ${call.name}`);
  for (const query of ["youtube transcript", "video link captions", ""]) {
    const found = (await focused("tools/call", { name: "find_tool", arguments: { query } })).result.structuredContent;
    const offered = JSON.stringify([found.readyNow, found.comingSoon]).toLowerCase();
    assert(!offered.includes("youtube"), `find_tool ${JSON.stringify(query)} offers YouTube in the focused edition`);
  }

});

test("full /mcp edition omits YouTube from its calls, search and instructions", { skip }, async () => {
  const full = await client("/mcp");
  const init = await full("initialize", initParams);
  const { tools } = (await full("tools/list")).result;
  const text = JSON.stringify({ instructions: init.result.instructions, tools }).toLowerCase();
  assert(!text.includes("youtube"), "/mcp tool list or instructions mention YouTube");
  for (const call of [
    { name: "youtube_transcript", arguments: { youtube_url: "https://youtu.be/abcDE123_-4" } },
    { name: "youtube_transcript" },
    { name: "transcribe_audio", arguments: { youtube_url: "https://youtu.be/abcDE123_-4" } },
  ]) assert.equal((await full("tools/call", call)).error?.code, -32602, `/mcp rejects ${call.name} ${JSON.stringify(call.arguments ?? {})}`);
  for (const tool_id of ["youtube", "YouTube Transcript"]) {
    const res = await full("tools/call", { name: "open_tool", arguments: { tool_id } });
    assert.equal(res.result?.structuredContent?.status, "not_found", `/mcp does not open ${tool_id}`);
  }
  for (const query of ["", "video link captions", "unknown thing"]) {
    const found = (await full("tools/call", { name: "find_tool", arguments: { query } })).result.structuredContent;
    assert(!JSON.stringify([found.readyNow, found.comingSoon, found.instead ?? []]).toLowerCase().includes("youtube"), `find_tool ${JSON.stringify(query)} offers YouTube`);
  }
  const missing = (await full("tools/call", { name: "open_tool", arguments: { tool_id: "nope" } })).result.structuredContent;
  assert(!JSON.stringify(missing).toLowerCase().includes("youtube"), "open_tool suggestions offer YouTube");
  // YouTube route is removed everywhere.
  const { default: worker } = await import("../src/worker/index.js");
  assert.equal((await worker.fetch(new Request(ORIGIN + "/youtube"), {}, { waitUntil() {}, passThroughOnException() {} })).status, 404);
});

test("Claude edition bundle ships no YouTube lookup or tab audio", { skip }, async () => {
  const { DIRECTORY_HTML, UI_HTML } = withBuildFiles(await import(generatedUrl.href));
  for (const name of [...YOUTUBE, "yt-form", "tooldrawer.app/youtube"]) {
    assert(!DIRECTORY_HTML.includes(name), `DIRECTORY_HTML contains ${name}`);
  }
  // Neither does the /mcp chat resource (hostedMcpOmits).
  for (const name of ["youtube_transcript", "/api/youtube", "yt-form", "tooldrawer.app/youtube"])
    assert(!UI_HTML.includes(name), `UI_HTML contains ${name}`);

  const focused = await client("/mcp/claude");
  await focused("initialize", initParams);
  const { resources } = (await focused("resources/list")).result;
  const read = await focused("resources/read", { uri: resources[0].uri });
  assert.equal(read.result.contents[0].text, DIRECTORY_HTML, "/mcp/claude serves the directory bundle");
});

test("the full chat library starts with only available panels", async () => {
  const { websiteApps } = await import("../src/website.js");
  globalThis.__CHAT_RESOURCE__ = true;
  try {
    const { startingTools } = await import("../src/tools/registry.js?full-chat");
    assert.deepEqual(startingTools.map(tool => tool?.id), Object.keys(websiteApps).filter(id => id !== "youtube"));
  } finally {
    delete globalThis.__CHAT_RESOURCE__;
  }
});
