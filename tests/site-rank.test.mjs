import test from "node:test";
import assert from "node:assert/strict";
import { rank } from "../src/ui/atelier/rank.client.js";
import { siteTools } from "../src/worker/site-tools.js";

// Phrases from the site search review, plus two typos. Each maps to the tool
// ids allowed in first place.
const expected = {
  "read this aloud": ["voice"],
  "text to speech": ["voice"],
  "remove background": ["cutout"],
  "clean up audio": ["clean-audio"],
  "make my photo bigger": ["upscale"],
  voiceover: ["voice"],
  captions: ["transcribe"],
  "remove noise": ["clean-audio"],
  upscale: ["upscale"],
  transcirbe: ["transcribe"],
};

for (const [query, top] of Object.entries(expected)) {
  test(`site search: "${query}"`, () => {
    const first = rank(siteTools, query)[0]?.id;
    assert.ok(top.includes(first), `got ${first ?? "no results"}, expected ${top.join(" or ")}`);
  });
}

test("site search omits the retired YouTube tool", () => {
  for (const query of ["youtube transcript", "transcribe this youtube link"])
    assert.ok(!rank(siteTools, query, { suggest: true }).some(t => t.id === "youtube"));
});

test("site search: empty query keeps every tool", () => {
  assert.equal(rank(siteTools, "  ").length, siteTools.length);
});

// A request in a whole sentence rarely uses only words one tool knows.
const sentences = {
  "remove hiss from my voice memo": "clean-audio",
  "How do I get my iPhone to read directions I copied at half speed?": "voice",
  "how do i shorten long pauses in recorded lectures without making the professor talk faster": "clean-audio",
};

for (const [query, id] of Object.entries(sentences)) {
  test(`site search suggests ${id} for "${query}"`, () => {
    assert.deepEqual(rank(siteTools, query), [], "strict ranking stays empty");
    const found = rank(siteTools, query, { suggest: true });
    assert.equal(found.suggested, true);
    assert.ok(found.length <= 3);
    assert.equal(found[0]?.id, id);
  });
}

test("site search: suggestions never replace full matches or invent loose ones", () => {
  const exact = rank(siteTools, "remove noise", { suggest: true });
  assert.equal(exact[0].id, "clean-audio");
  assert.equal(exact.suggested, undefined);
  assert.deepEqual(rank(siteTools, "zqxj kettle", { suggest: true }), []);
  assert.deepEqual(rank(siteTools, "what tools do you have", { suggest: true }), []);
});
