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
  for (const abbr of ["Jan", "Feb", "Mar", "Apr", "Aug", "Sep", "Sept", "Oct", "Nov", "Dec", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]) {
    assert.equal(at(`Move the review to ${abbr}. 12.`), true, abbr);
  }
});

test("a dotted abbreviation can end a sentence before a common opener", () => {
  assert.equal(at("It was 6 A.M. Next we left.", 1), false);
  assert.equal(at("We returned to the U.S. Then it rained.", 1), false);
  assert.equal(at("Meet at 6 P.M. ET.", 1), true);
  assert.equal(at("The U.S. Army arrived.", 1), true);
  for (const example of ["e.g.", "E.G.", "I.E.", "i.e."]) {
    assert.equal(at(`Try an opener, ${example} When did it start?`, 1), true);
  }
  assert.equal(at("A statement, i.e. It worked.", 1), true);
});

test("a short form continues only when the phrase does", () => {
  assert.equal(at("It is approx. 5 km."), true);
  assert.equal(at("It is 10 in. wide."), true);
  assert.equal(at("It weighs 3 lbs. and more."), true);
  assert.equal(at("Due Jul. 4."), true);
  assert.equal(at("It is 10 in. The rest is not."), false);
  assert.equal(at("Five km approx. Then we left."), false);
  assert.equal(at("He checked in. then he left."), false);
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

test("a lone capital is an initial only when a name can follow it", () => {
  assert.equal(at("Plan B. Then we go."), false);
  assert.equal(at("Plan B. We go."), false);
  assert.equal(at("Take vitamin C. It helps."), false);
  assert.equal(at("Grade A. The rest failed."), false);
  assert.equal(at("Option A. A better one exists."), false);
  assert.equal(at("Row Z. Where next?"), false);
  assert.equal(at('Plan B. "Go," she said.'), false);
  assert.equal(at("Plan B. 3 people agreed."), false);
  assert.equal(at("Meet J. R. R. Tolkien.", 0), true);
  assert.equal(at("Meet J. R. R. Tolkien.", 1), true);
  assert.equal(at("Meet J. R. R. Tolkien.", 2), true);
  assert.equal(at("John F. Kennedy spoke."), true);
  assert.equal(at("Ask A. Whitney first."), true);
  assert.equal(at("Ask T. Herbert first."), true);
  assert.equal(at("Ask T. Ian first."), true);
  assert.equal(at("Plan B. and then plan C."), true);
});

test("helper stays compact when minified", async () => {
  const { readFile } = await import("node:fs/promises");
  const { minify } = await import("terser");
  const source = await readFile(new URL("../src/tools/voice-boundary.js", import.meta.url), "utf8");
  const { code } = await minify(source, { module: true });
  assert.ok(Buffer.byteLength(code) < 560, `${Buffer.byteLength(code)} bytes`);
});

import { splitSentences } from "../src/tools/voice.js";
import corpus from "./fixtures/voice-corpus.json" with {type:"json"};
test("the shipped splitter handles titles and retains every spoken word in the corpus", () => {
  assert.deepEqual(splitSentences("Dr. J. R. R. Tolkien paid 3.50. Then he left."), ["Dr. J. R. R. Tolkien paid 3.50.", "Then he left."]);
  assert.deepEqual(splitSentences("We visited the U.S.A. Next we flew home."), ["We visited the U.S.A.", "Next we flew home."]);
  assert.deepEqual(splitSentences("We need Plan B. Then we go."), ["We need Plan B.", "Then we go."]);
  assert.deepEqual(splitSentences("Take vitamin C. Where is it?"), ["Take vitamin C.", "Where is it?"]);
  assert.deepEqual(splitSentences("John F. Kennedy spoke. Then E. B. White wrote."), ["John F. Kennedy spoke.", "Then E. B. White wrote."]);
  assert.deepEqual(splitSentences("Ask Mr. A. Whitney. It works."), ["Ask Mr. A. Whitney.", "It works."]);
  assert.deepEqual(splitSentences("Move the review to Oct. 12."), ["Move the review to Oct. 12."]);
  assert.deepEqual(splitSentences("Ship on Mon. Oct. 12. Then celebrate."), ["Ship on Mon. Oct. 12.", "Then celebrate."]);
  for (const abbr of ["Jan", "Feb", "Mar", "Apr", "Aug", "Sep", "Sept", "Oct", "Nov", "Dec", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]) {
    assert.deepEqual(splitSentences(`Meet on ${abbr}. 14.`), [`Meet on ${abbr}. 14.`], abbr);
  }
  for (const {text} of corpus) {
    const parts = splitSentences(text);
    assert.equal(parts.join(" "), text.replace(/\s+/g," ").trim());
    assert.ok(parts.every(s => s.length <= 220));
  }
});

import { splitOpeningClause } from "../src/tools/voice-sentences.js";
import { Forecast } from "../src/tools/voice-stream.mjs";

test("the iPhone opening pause retains all words and leaves enough audio for the next phrase", () => {
  const first = "The river is open again after many years of waiting,";
  const second = "and the first fish returned on a sunny morning in June.";
  const text = first + " " + second + " The children plan to return next year.";
  const parts = splitOpeningClause(splitSentences(text));
  assert.deepEqual(parts,[first,second,"The children plan to return next year."]);
  const plan = new Forecast(parts.map(s=>s.length));
  plan.record(3.5,1.75,false);
  assert.equal(plan.canStart(3.5,1,0),true);
  assert.equal(plan.canStart(3.5,2,0),false);
  for (const sentence of [first, "Earlier, " + first.slice(0,-1) + " " + second,
    first.replace(",", " 1,000") + " " + second, "“" + first + " " + second + "”"]) {
    const original = splitSentences(sentence);
    assert.deepEqual(splitOpeningClause(original), original);
  }
  for (const {text} of corpus)
    assert.equal(splitOpeningClause(splitSentences(text)).join(" "), text.replace(/\s+/g," ").trim());
});
