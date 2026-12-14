import test from "node:test";
import assert from "node:assert/strict";
import { continuesSentence } from "../src/tools/voice-boundary.js";

const at = (text, nth = 0) => {
  let i = -1;
  for (let n = 0; n <= nth; n++) i = text.indexOf(".", i + 1);
  return continuesSentence(text, i);
};

test("titles, initials and abbreviations continue the sentence", () => {
  assert.equal(at("Dr. Rivera called."), true);
  assert.equal(at("Mrs. Okafor and Mr. Lund left."), true);
  assert.equal(at("Mrs. Okafor and Mr. Lund left.", 1), true);
  assert.equal(at("Ms. Tran agreed."), true);
  assert.equal(at("Ask Prof. Lee."), true);
  assert.equal(at("Red vs. blue."), true);
  assert.equal(at("Meet J. K. Avery today."), true);
  assert.equal(at("Meet J. K. Avery today.", 1), true);
  assert.equal(at("Fruit, e.g. apples, is sweet.", 1), true);
  assert.equal(at("(i.e. later) we go.", 1), true);
  assert.equal(at("The U.S. economy grew.", 1), true);
});

test("dots inside a token continue the sentence", () => {
  assert.equal(at("Pi is 3.14 today."), true);
  assert.equal(at("Visit example.com now."), true);
  assert.equal(at("The U.S. economy grew."), true);
});

test("ordinary sentence ends do not continue", () => {
  assert.equal(at("It rained. Then it cleared."), false);
  assert.equal(at("Nobody was faster than I. Then we left."), false);
  assert.equal(at("Wait... Then go.", 2), false);
  assert.equal(at('"Stop." Then silence.'), false);
  assert.equal(at("Call Dr."), false);
  assert.equal(at("Call Dr.  "), false);
  assert.equal(at("No period here", 0), false);
  assert.equal(continuesSentence("Dr, hi", 2), false);
});

test("helper stays compact when minified", async () => {
  const { readFile } = await import("node:fs/promises");
  const { minify } = await import("terser");
  const source = await readFile(new URL("../src/tools/voice-boundary.js", import.meta.url), "utf8");
  const { code } = await minify(source, { module: true });
  assert.ok(Buffer.byteLength(code) < 360, `${Buffer.byteLength(code)} bytes`);
});

import { splitSentences } from "../src/tools/voice.js";
import corpus from "./fixtures/voice-corpus.json" with {type:"json"};
test("the shipped splitter handles titles and retains every spoken word in the corpus", () => {
  assert.deepEqual(splitSentences("Dr. J. R. R. Tolkien paid 3.50. Then he left."), ["Dr. J. R. R. Tolkien paid 3.50.", "Then he left."]);
  for (const {text} of corpus) {
    const parts = splitSentences(text);
    assert.equal(parts.join(" "), text.replace(/\s+/g," ").trim());
    assert.ok(parts.every(s => s.length <= 220));
  }
});
