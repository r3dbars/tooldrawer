import test from "node:test";
import assert from "node:assert/strict";
import { rank } from "../src/ui/atelier/rank.client.js";
import { siteTools } from "../src/worker/site-tools.js";

// Phrases from the site search review, plus two typos. Each maps to the tool
// ids allowed in first place.
const expected = {
  "read this aloud": ["voice"],
  "text to speech": ["voice"],
  "transcribe this youtube link": ["youtube"],
  "remove background": ["cutout"],
  "clean up audio": ["clean-audio"],
  "make my photo bigger": ["upscale"],
  spreadsheet: ["spreadsheet"],
  redact: ["redact"],
  voiceover: ["voice"],
  captions: ["caption", "transcribe", "youtube"],
  "remove noise": ["clean-audio"],
  upscale: ["upscale"],
  transcirbe: ["transcribe"],
  spreadsheeet: ["spreadsheet"],
};

for (const [query, top] of Object.entries(expected)) {
  test(`site search: "${query}"`, () => {
    const first = rank(siteTools, query)[0]?.id;
    assert.ok(top.includes(first), `got ${first ?? "no results"}, expected ${top.join(" or ")}`);
  });
}

test("site search: empty query keeps every tool", () => {
  assert.equal(rank(siteTools, "  ").length, siteTools.length);
});
