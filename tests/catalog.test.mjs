import test from "node:test";
import assert from "node:assert/strict";
import { getToolById, searchCatalog, TOOLS_CATALOG } from "../src/worker/catalog.js";
import { resolveTool } from "../src/tools/registry.js";

const calls = {
  read_aloud: "voice",
  transcribe_audio: "transcribe",
  clean_audio: "clean-audio",
  cutout: "cutout",
  upscale: "upscale",
  edit_video: "edit-video",
  add_captions: "add-captions",
  reframe_video: "reframe-video",
  find_moments: "find-moments",
  identify_speakers: "identify-speakers",
  remove_music: "remove-music",
};

test("each live tool has one direct MCP call and one catalog entry", () => {
  const { liveMatches, upcomingMatches, totalLive, totalCatalog } = searchCatalog("");
  assert.equal(totalLive, Object.keys(calls).length);
  assert.equal(liveMatches.length, totalLive);
  assert.equal(totalCatalog, TOOLS_CATALOG.length);
  assert.equal(new Set(TOOLS_CATALOG.map((tool) => tool.id)).size, totalCatalog);
  assert.ok(upcomingMatches.every((tool) => tool.mcpToolName === null));
  for (const [name, id] of Object.entries(calls)) {
    const entry = getToolById(id);
    assert.equal(entry.mcpToolName, name);
    assert.equal(getToolById(name), entry);
    assert.equal(resolveTool(name)?.id, id);
    const result = searchCatalog(`  ${name.toUpperCase()}  `);
    assert.deepEqual(result.liveMatches, [entry], name);
    assert.deepEqual(result.upcomingMatches, []);
  }
});

test("every live example prompt finds its own tool first", () => {
  for (const entry of searchCatalog("").liveMatches) {
    assert.equal(searchCatalog(entry.examplePrompt).liveMatches[0]?.id, entry.id, entry.examplePrompt);
  }
});

for (const [query, expected] of [
  ["Can you read this email out loud before I send it?", "read_aloud"],
  ["Turn my meeting recording into a written transcript", "transcribe_audio"],
  ["Remove the hiss from my voice memo", "clean_audio"],
  ["Make the background of my headshot transparent", "cutout"],
  ["Enlarge this tiny image 3x", "upscale"],
  ["Turn my wide interview into a vertical video that follows the speaker", "reframe_video"],
]) {
  test(`top discovery match for "${query}"`, () => {
    assert.equal(searchCatalog(query).liveMatches[0]?.mcpToolName, expected);
  });
}

test("outcome searches distinguish similar audio and image tasks", () => {
  for (const [query, name] of [
    ["read", "read_aloud"],
    ["turn text into speech", "read_aloud"],
    ["dictation", "transcribe_audio"],
    ["Extract the spoken words from my MP4", "transcribe_audio"],
    ["remove background noise", "clean_audio"],
    ["remove the background from a picture", "cutout"],
    ["enlarge a small photo", "upscale"],
  ]) {
    const { liveMatches } = searchCatalog(query);
    assert.equal(liveMatches[0]?.mcpToolName, name, query);
    assert.equal(new Set(liveMatches.map((entry) => entry.id)).size, liveMatches.length);
  }
});

test("natural discovery questions list the drawer and prioritize the requested outcome", () => {
  for (const query of ["Which tools are available today?", "Which ToolDrawer tools are ready?", "List all available tools", "What can ToolDrawer do?"]) {
    const result = searchCatalog(query);
    assert.equal(result.liveMatches.length, result.totalLive, query);
    assert.equal(result.upcomingMatches.length, 0);
  }
  for (const [query, id] of [
    ["Read this quote aloud", "voice"],
    ["Remove background chatter from my voice memo", "clean-audio"],
    ["Turn this voice memo into a transcript", "transcribe"],
    ["Remove background noise from my video", "clean-audio"],
    ["Can you read this draft aloud?", "voice"],
    ["Make a transparent PNG from this photo", "cutout"],
    ["Upscale a small photo", "upscale"],
  ]) assert.equal(searchCatalog(query).liveMatches[0]?.id, id, query);
});

test("spoken words from a video route to speech recognition and former names resolve", () => {
  for (const query of ["Extract spoken words from an MP4", "Extract spoken words from a video", "Transcribe a voice memo"])
    assert.equal(searchCatalog(query).liveMatches[0]?.id, "transcribe", query);
  for (const id of ["Clean Audio", "clean audio", "clean_audio", "clean-audio"])
    assert.equal(getToolById(id)?.id, "clean-audio", id);
});

test("the site, chat and MCP share one name per tool, and former names still resolve", async () => {
  const { websiteApps } = await import("../src/website.js");
  const { TOOL_REGISTRY } = await import("../src/tools/registry.js");
  for (const [id, name] of Object.entries(websiteApps)) {
    assert.equal(getToolById(id)?.name, name, id);
    assert.equal(TOOL_REGISTRY.find(t => t.id === id)?.label, name, id);
  }
  for (const [former, id] of [
    ["Transcribe", "transcribe"], ["Audio Transcriber", "transcribe"], ["Clean Audio", "clean-audio"], ["Audio Enhancer", "clean-audio"],
    ["Cutout", "cutout"], ["photo upscaler", "upscale"],
  ]) {
    assert.equal(getToolById(former)?.id, id, former);
    assert.equal(resolveTool(former)?.id, id, former);
    assert.equal(searchCatalog(former).liveMatches[0]?.id, id, former);
  }
  for (const [path, call, id] of [["/transcribe", "transcribe_audio", "transcribe"], ["/clean-audio", "clean_audio", "clean-audio"],
    ["/cutout", "cutout", "cutout"], ["/upscale", "upscale", "upscale"]]) {
    const tool = getToolById(id);
    assert.equal(tool.path, path, id);
    assert.equal(tool.mcpToolName, call, id);
  }
});

test("entry screens describe privacy and download size without model names", async () => {
  const { downloadHint, privacyLine } = await import("../src/tools/studio.js");
  const { TOOL_REGISTRY } = await import("../src/tools/registry.js");
  for (const tool of TOOL_REGISTRY) {
    const hint = downloadHint(tool);
    if (hint) assert.match(hint, /^(First use downloads about [\d.–]+ (KB|MB)|No download needed)$/, tool.id);
    const line = privacyLine(tool);
    assert.match(line, /^Your [a-zA-Z ]+ stays? on this device$/, tool.id);
    for (const text of [hint, line]) if (text) assert.ok(!text.includes(tool.model), tool.id + ": " + text);
  }
  assert.equal(privacyLine(getToolById("cutout")), "Your photo stays on this device");
  assert.equal(privacyLine(getToolById("clean-audio")), "Your recording stays on this device");
  assert.equal(downloadHint(getToolById("cutout")), "First use downloads about 30 MB");
});
