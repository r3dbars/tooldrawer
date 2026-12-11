import test from "node:test";
import assert from "node:assert/strict";
import {
  mask,
  maskedLines,
  csv,
  receipt,
  tableRows,
  phrases,
  subtitles,
  timestamp,
} from "../src/tools/formats.js";
import { searchCatalog } from "../src/worker/catalog.js";
import { DRAWERS } from "../src/tools/drawers.js";
import { resolveTool, toolByPath } from "../src/tools/registry.js";

test("all eight tools are discoverable with outcome keywords and open from the same URL", () => {
  for (const tool of DRAWERS) {
    assert.equal(searchCatalog(tool.name).liveMatches[0].id, tool.id);
    assert.equal(resolveTool(tool.id).id, toolByPath(tool.path).id);
    assert.equal(toolByPath(tool.path).mount instanceof Function, true);
  }
  for (const [query, id] of [
    ["receipts", "spreadsheet"],
    ["subtitles", "caption"],
    ["ocr", "extract"],
    ["remove background", "cutout"],
    ["quote", "clip"],
    ["denoise", "clean-audio"],
    ["privacy", "redact"],
    ["narrate my book", "audiobook"],
  ]) {
    assert.equal(searchCatalog(query).liveMatches[0]?.id, id, query);
  }
});
test("redaction covers both lines of a wrapped phone number and does not mask unrelated rows", () => {
  const lines = ["Invoice", "alex@example.com", "Call 312-555-", "0144", "Keep this"].map((text) => ({
    text,
  }));
  assert.deepEqual(maskedLines(lines), lines.slice(1, 4));
  assert.equal(mask("Name: Ada Example\nContact alex@example.com"), "[redacted]\nContact [redacted]");
  assert.equal(mask("Invoice 101 / $32.95"), "Invoice 101 / $32.95");
});
test("receipt rows leave ambiguous amounts empty", () => {
  assert.deepEqual(receipt({ name: "a", text: "Cafe\n12/11/26\nSubtotal 42.00\nTotal $45.50" }), [
    "a",
    "Cafe",
    "12/11/26",
    "45.50",
  ]);
  assert.equal(receipt({ name: "a", text: "Cafe\nSubtotal 42.00" }).at(-1), "");
});
test("table columns allow phrases, numeric values, and formula-safe CSV output", () => {
  const words = ["Ice", "cream", "42"].map((text, i) => ({
    text,
    bbox: { x0: [0, 26, 200][i], x1: [20, 80, 230][i], y0: 0, y1: 18 },
  }));
  assert.deepEqual(tableRows({ lines: [{ words }] }), [["Ice cream", "42"]]);
  assert.equal(csv([['A, "B"', "=1+1", "  @x", "+3"]]), `"A, ""B""","'=1+1","'  @x","'+3"`);
});
test("speech groups respect pauses and subtitle files carry milliseconds across hours", () => {
  const groups = phrases([
    { text: "one", start: 0, end: 0.45 },
    { text: "two", start: 0.47, end: 1 },
    { text: "three", start: 2, end: 3 },
  ]);
  assert.deepEqual(groups, [
    { text: "one two", start: 0, end: 1 },
    { text: "three", start: 2, end: 3 },
  ]);
  assert.equal(timestamp(3599.9998), "01:00:00.000");
  assert.match(subtitles(groups), /00:00:00,000 --> 00:00:01,000\none two/);
  assert.match(subtitles(groups, true), /^WEBVTT\n\n1\n00:00:00.000/);
});
