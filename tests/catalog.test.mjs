import test from "node:test";
import assert from "node:assert/strict";
import { getToolById, searchCatalog, TOOLS_CATALOG } from "../src/worker/catalog.js";
import { resolveTool } from "../src/tools/registry.js";

const calls = {
  read_aloud: "voice",
  transcribe_audio: "transcribe",
  redact: "redact",
  clean_audio: "clean-audio",
  cutout: "cutout",
  extract: "extract",
  spreadsheet: "spreadsheet",
  caption: "caption",
  audiobook: "audiobook",
  clip: "clip",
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
