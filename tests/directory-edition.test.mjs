// The Claude directory edition (/mcp/claude and DIRECTORY_HTML) must not offer
// or reach YouTube: directory policy requires us to own or control every
// endpoint the software connects to (src/edition.js). The full /mcp edition
// and the website keep YouTube Transcript.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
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

  // The full edition still offers it, so the checks above test the edition gate.
  const full = await client("/mcp");
  await full("initialize", initParams);
  const fullTools = (await full("tools/list")).result.tools;
  assert(fullTools.some(t => t.name === "youtube_transcript"), "full edition lists youtube_transcript");
});

test("Claude edition bundle ships no YouTube lookup or tab audio", { skip }, async () => {
  const { DIRECTORY_HTML, UI_HTML } = withBuildFiles(await import(generatedUrl.href));
  for (const name of [...YOUTUBE, "yt-form", "tooldrawer.app/youtube"]) {
    assert(!DIRECTORY_HTML.includes(name), `DIRECTORY_HTML contains ${name}`);
  }
  // The full chat resource keeps the YouTube panel.
  for (const name of YOUTUBE) assert(UI_HTML.includes(name), `UI_HTML lost ${name}`);

  const focused = await client("/mcp/claude");
  await focused("initialize", initParams);
  const { resources } = (await focused("resources/list")).result;
  const read = await focused("resources/read", { uri: resources[0].uri });
  assert.equal(read.result.contents[0].text, DIRECTORY_HTML, "/mcp/claude serves the directory bundle");
});
