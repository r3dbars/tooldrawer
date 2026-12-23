import test from "node:test";
import assert from "node:assert/strict";
import {
  subtitles,
  timestamp,
} from "../src/tools/formats.js";
import { searchCatalog } from "../src/worker/catalog.js";
import { DRAWERS } from "../src/tools/drawers.js";
import { resolveTool, toolByPath } from "../src/tools/registry.js";

test("all file tools are discoverable with outcome keywords and open from the same URL", () => {
  for (const tool of DRAWERS) {
    assert.equal(searchCatalog(tool.name).liveMatches[0].id, tool.id);
    assert.equal(resolveTool(tool.id).id, toolByPath(tool.path).id);
    assert.equal(toolByPath(tool.path).mount instanceof Function, true);
  }
  for (const [query, id] of [
    ["remove background", "cutout"],
    ["denoise", "clean-audio"],
    ["upscale image", "upscale"],
  ]) {
    assert.equal(searchCatalog(query).liveMatches[0]?.id, id, query);
  }
});
test("speech groups respect pauses and subtitle files carry milliseconds across hours", () => {
  const groups = [
    { text: "one two", start: 0, end: 1 },
    { text: "three", start: 2, end: 3 },
  ];
  assert.equal(timestamp(3599.9998), "01:00:00.000");
  assert.match(subtitles(groups), /00:00:00,000 --> 00:00:01,000\none two/);
  assert.match(subtitles(groups, true), /^WEBVTT\n\n1\n00:00:00.000/);
});
