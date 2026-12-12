import test from "node:test";
import assert from "node:assert/strict";
import { checkQuote } from "../src/tools/quote.js";

test("a later exact match wins over an earlier normalized match", () => {
  const source = "Go   now. Go now.";
  assert.deepEqual(checkQuote(source, "Go now."), { start: 10, end: 17, exact: true });
});

test("exact offsets count UTF-16 units before and inside the quote", () => {
  assert.deepEqual(checkQuote("👋 Go 🚀!", "Go 🚀"), { start: 3, end: 8, exact: true });
});

for (const [name, original, quote] of [
  ["collapse source whitespace", "one\r\n  two", "one two"],
  ["collapse quote whitespace", "one two", "one\t  two"],
  ["match straight quotes against smart quotes", "“It’s ready.”", `"It's ready."`],
  ["match smart quotes against straight quotes", "'ready'", "‘ready’"],
  ["combine whitespace and quote changes around emoji", "“Go\n  🚀 now”", '"Go 🚀 now"'],
]) {
  test(`${name} and return the original source span`, () => {
    const prefix = "📌  Note:\t ";
    assert.deepEqual(checkQuote(prefix + original + " End.", quote), {
      start: prefix.length,
      end: prefix.length + original.length,
      exact: false,
    });
  });
}

for (const [name, quote] of [
  ["removed negation", "We can ship, today."],
  ["changed case", "We can NOT ship, today."],
  ["removed punctuation", "We can not ship today."],
  ["changed punctuation", "We can not ship; today."],
  ["empty quote", ""],
  ["whitespace-only quote", "   "],
]) {
  test(`rejects ${name}`, () => {
    assert.equal(checkQuote("We can not ship, today.", quote), null);
  });
}
