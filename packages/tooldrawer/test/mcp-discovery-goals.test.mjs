import assert from "node:assert/strict";
import { test } from "node:test";
import { LOCAL_TOOLS } from "../src/catalog.mjs";
import { searchLocalTools } from "../src/mcp-discovery.mjs";

test("the requested job outranks a tool that describes the source", () => {
  for (const [query, expected] of [
    ["Enlarge my cutout", "upscale"],
    ["Export a transcript of this speaker", "transcribe"],
    ["Get highlights from my vertical video", "find-moments"],
    ["Make a vertical copy of this captioned video", "reframe-video"],
    ["Remove the song from my narration", "remove-music"],
  ]) {
    const { matches } = searchLocalTools(query, [...LOCAL_TOOLS].reverse(), { limit: 1 });
    assert.deepEqual(matches.map(tool => tool.cliName), [expected], query);
  }
});

test("use source and result together for everyday job descriptions", () => {
  for (const [query, expected] of [
    ["Create audio from an essay", "speak"],
    ["Extract the text from my interview", "transcribe"],
    ["Turn a voice note into a text file", "transcribe"],
    ["Cut the dog out of this picture", "cutout"],
    ["Triple the width of my PNG", "upscale"],
    ["Remove the long gaps from my audio clip", "clean-audio"],
    ["Remove the long gaps from my video clip", "edit-video"],
    ["Put subtitles on the clip", "add-captions"],
    ["Save subtitles as a separate VTT file", "transcribe"],
    ["Find all shots of a boat in the clip", "find-moments"],
    ["Who talks when in this podcast?", "identify-speakers"],
  ]) {
    assert.equal(searchLocalTools(query).matches[0]?.cliName, expected, query);
  }
});

test("source context cannot authorize hidden tools or unsupported edits", () => {
  const scoped = LOCAL_TOOLS.map(tool => tool.cliName === "upscale" ? { ...tool, hidden: true } : tool);
  assert.deepEqual(searchLocalTools("Double the width of my photo", scoped).matches, []);
  for (const query of [
    "Cut the watermark out of my picture",
    "Remove the ums from my audio clip",
    "Put subtitles on a sound clip",
    "Give each speaker a separate track",
    "Translate the text from this recording",
    "Double the size of this PDF",
  ]) {
    assert.deepEqual(searchLocalTools(query).matches, [], query);
  }
});

test("spoken words on the picture, exported text and already captioned sources differ", () => {
  for (const [query, expected] of [
    ["Show what we say on screen in the video", "add-captions"],
    ["Subtitle my training video", "add-captions"],
    ["Bake the subtitles into this movie", "add-captions"],
    ["Show subtitles over a vertical clip", "add-captions"],
    ["Embed my VTT into the video", "add-captions"],
    ["Export a separate caption file from my clip", "transcribe"],
    ["Give me timed text from the recording", "transcribe"],
    ["Crop this captioned video to vertical", "reframe-video"],
    ["Cut the ums from a video with captions", "edit-video"],
    ["Tighten up my stumbles in this video", "edit-video"],
    ["Make a tall version of my video", "reframe-video"],
    ["Increase the dimensions of the screenshot", "upscale"],
  ]) {
    const { matches } = searchLocalTools(query, LOCAL_TOOLS, { limit: 1 });
    assert.deepEqual(matches.map(tool => tool.cliName), [expected], query);
  }
});

test("shared intent cannot grant a missing tool or promote its sibling", () => {
  const only = name => LOCAL_TOOLS.filter(tool => tool.cliName === name);
  for (const [query, tools] of [
    ["Subtitle my training video", only("transcribe")],
    ["Show the dialogue on screen in this video", only("edit-video")],
    ["Save a separate caption file from the clip", only("add-captions")],
    ["Make a tall version of the video", only("clean-audio")],
    ["Increase the dimensions of the screenshot", only("cutout")],
    ["Give me timed text from this recording", []],
    ["Add a selectable subtitle track to my movie", LOCAL_TOOLS],
    ["How many minutes is the recording?", LOCAL_TOOLS],
    ["Add a keyboard to the video", LOCAL_TOOLS],
  ]) {
    assert.deepEqual(searchLocalTools(query, tools).matches, [], query);
  }
});

test("copied catalogs preserve first choices and decline jobs hidden from the catalog", () => {
  const copied = structuredClone(LOCAL_TOOLS);
  for (const [query, id] of [
    ["Subtitle my training video", "add-captions"],
    ["Save a separate caption file from the clip", "transcribe"],
    ["Make a tall version of the video", "reframe-video"],
    ["Increase the dimensions of the screenshot", "upscale"],
  ]) {
    const job = copied.find(tool => tool.id === id);
    assert.equal(searchLocalTools(query, copied, { limit: 1 }).matches[0], job, query);
    assert.equal(searchLocalTools(query, [job]).matches[0], job, query);
    assert.deepEqual(searchLocalTools(query, copied.filter(tool => tool !== job)).matches, [], query);
    const hidden = copied.map(tool => ({ ...tool, hidden: tool.id === id }));
    assert.deepEqual(searchLocalTools(query, hidden).matches, [], query);
  }
});

test("a custom job reusing a command keeps its own meaning", () => {
  const custom = {
    ...LOCAL_TOOLS.find(tool => tool.id === "reframe-video"),
    title: "Rotate Video",
    summary: "Rotate a video clockwise.",
  };
  assert.equal(searchLocalTools("Rotate this video clockwise", [custom]).matches[0], custom);
  assert.deepEqual(searchLocalTools("Make a tall version of the video", [custom]).matches, []);
});

test("restricting a single job preserves the winner or declines it without promoting its source", () => {
  const only = name => LOCAL_TOOLS.filter(tool => tool.cliName === name);
  assert.deepEqual(searchLocalTools("Cut the dog out of this picture", only("cutout")).matches, only("cutout"));
  const withoutMusic = LOCAL_TOOLS.filter(tool => tool.cliName !== "remove-music");
  assert.deepEqual(searchLocalTools("Remove the song from my narration", withoutMusic).matches, []);
  // A compound request can still include a separate, enabled job.
  for (const join of ["and", "AND", "Then", "ALSO"]) {
    const partial = searchLocalTools(`Reframe wide video to vertical ${join} burn captions`, only("add-captions"));
    assert.deepEqual(partial.matches, only("add-captions"), join);
  }
  assert.deepEqual(searchLocalTools("list all tools", only("speak")).matches, only("speak"));
});
