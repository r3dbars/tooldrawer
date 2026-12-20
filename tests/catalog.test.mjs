import test from "node:test";
import assert from "node:assert/strict";
import { getToolById, searchCatalog, TOOLS_CATALOG } from "../src/worker/catalog.js";
import { resolveTool } from "../src/tools/registry.js";
import { listedCall } from "../src/tools/call-modes.js";

const calls = {
  read_aloud: "voice",
  transcribe_audio: "transcribe",
  youtube_transcript: "youtube",
  redact: "redact",
  clean_audio: "clean-audio",
  cutout: "cutout",
  extract: "extract",
  spreadsheet: "spreadsheet",
  caption: "caption",
  audiobook: "audiobook",
  clip: "clip",
  trace: "trace",
  erase: "erase",
  compare: "compare",
  client_check: "client-check",
  fit_thread: "fit-thread",
  dumpling: "dumpling",
  attention: "attention",
  charts: "charts",
  grab: "grab",
  whiteboard: "whiteboard",
  takes: "takes",
  upscale: "upscale",
  cluster: "cluster",
  find_source: "find-source",
  private_copy: "private-copy",
  clip_proof: "clip-proof",
  missing_receipts: "missing-receipts",
  blur_faces: "blur-faces",
  support_ticket: "support-ticket",
  compare_estimates: "compare-estimates",
  speaker_turns: "speaker-turns",
  product_photos: "product-photos",
  searchable_pdf: "searchable-pdf",
  bleep: "bleep",
  clean_contacts: "clean-contacts",
  feedback: "feedback",
  translate_subtitles: "translate-subtitles",
  edit_audio: "edit-audio",
  fill_forms: "fill-forms",
  find_screenshot: "find-screenshot",
  handwriting: "handwriting",
  listening_queue: "listening-queue",
  find_sound: "find-sound",
  depth_pop: "depth-pop",
  split_song: "split-song",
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

// Seven tools share a hosted call with a close sibling (src/tools/call-modes.js).
// Their names above stay callable aliases; tools/list offers the call and a mode.
const absorbed = {
  clip_proof: ["clip", "context"],
  grab: ["cutout", "object"],
  handwriting: ["extract", "handwriting"],
  compare_estimates: ["compare", "estimates"],
  feedback: ["cluster", "feedback"],
  find_screenshot: ["find_source", "screenshots"],
  bleep: ["edit_audio", "mute"],
};

test("seven tools are listed as a sibling call with a mode", () => {
  for (const [name, id] of Object.entries(calls)) {
    const [call, mode] = absorbed[name] ?? [name];
    assert.deepEqual(listedCall(getToolById(id)), { name: call, args: mode ? { mode } : {} }, name);
  }
  assert.equal(new Set(Object.values(calls).map((id) => listedCall(getToolById(id)).name)).size, Object.keys(calls).length - 7);
});

test("every live example prompt finds its own tool first", () => {
  for (const entry of searchCatalog("").liveMatches) {
    assert.equal(searchCatalog(entry.examplePrompt).liveMatches[0]?.id, entry.id, entry.examplePrompt);
  }
});

for (const [query, expected] of [
  ["Can you read this email out loud before I send it?", "read_aloud"],
  ["Turn my meeting recording into a written transcript", "transcribe_audio"],
  ["Black out my phone number on this PDF", "redact"],
  ["Remove the hiss from my voice memo", "clean_audio"],
  ["Make the background of my headshot transparent", "cutout"],
  ["I need the words in this screenshot as editable text", "extract"],
  ["Put the line items from this receipt photo into Excel", "spreadsheet"],
  ["Make an SRT subtitle file for my interview recording", "caption"],
  ["I want to listen to this Markdown book chapter by chapter", "audiobook"],
  ["Save just the part of the meeting where we discussed pricing", "clip"],
]) {
  test(`top discovery match for "${query}"`, () => {
    assert.equal(searchCatalog(query).liveMatches[0]?.mcpToolName, expected);
  });
}

test("outcome searches distinguish similar audio and document tasks", () => {
  for (const [query, name] of [
    ["read", "read_aloud"],
    ["turn text into speech", "read_aloud"],
    ["dictation", "transcribe_audio"],
    ["mask personal information", "redact"],
    ["Extract the spoken words from my MP4", "transcribe_audio"],
    ["Extract words from a video screenshot", "extract"],
    ["remove background noise", "clean_audio"],
    ["remove the background from a picture", "cutout"],
    ["copy text from a scanned PDF", "extract"],
    ["extract a table from a PDF", "spreadsheet"],
    ["convert an invoice to CSV", "spreadsheet"],
    ["closed captions for a video", "caption"],
    ["read a PDF aloud", "audiobook"],
    ["save an audio snippet", "clip"],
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
    ["Read this ebook aloud", "audiobook"],
    ["Remove background chatter from my voice memo", "clean-audio"],
    ["Make subtitles for my meeting recording", "caption"],
    ["Make an SRT from a voice memo", "caption"],
    ["Subtitle my clip", "caption"],
    ["Extract the totals from these receipt photos", "spreadsheet"],
    ["Extract this spreadsheet from a photo", "spreadsheet"],
    ["Read the text in this image", "extract"],
    ["Trim the first ten seconds from my voice memo", "clip"],
    ["Can you find a quote in my voice memo?", "clip"],
    ["Turn this voice memo into a transcript", "transcribe"],
    ["Remove background noise from my video", "clean-audio"],
    ["Open ToolDrawer to subtitle an English video", "caption"],
    ["Can you read this draft aloud?", "voice"],
    ["Read my PDF aloud in chapters", "audiobook"],
    ["Make a transparent PNG from this photo", "cutout"],
    ["Hide contact details in my screenshot", "redact"],
    ["Turn scanned receipts into a CSV", "spreadsheet"],
    ["Extract this text from a screenshot", "extract"],
  ]) assert.equal(searchCatalog(query).liveMatches[0]?.id, id, query);
});

test("spoken words from a video route to speech recognition, scanned text to Extract", () => {
  for (const query of ["Extract spoken words from an MP4", "Extract spoken words from a video", "Transcribe a voice memo"])
    assert.equal(searchCatalog(query).liveMatches[0]?.id, "transcribe", query);
  assert.equal(searchCatalog("Extract text from a PDF").liveMatches[0]?.id, "extract");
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
  assert.equal(downloadHint(getToolById("cutout")), "First use downloads about 44 MB");
  assert.equal(downloadHint(TOOL_REGISTRY.find(t => t.id === "youtube")), "No download needed");
});
