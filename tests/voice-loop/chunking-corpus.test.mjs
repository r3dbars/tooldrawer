import test from "node:test";
import assert from "node:assert/strict";
import { splitSentences } from "../../src/tools/voice.js";
import corpus from "../fixtures/voice-corpus.json" with { type: "json" };

const normalize = text => text.replace(/\s+/g, " ").trim();
const words = text => text.match(/[\p{L}\p{N}]+(?:['’][\p{L}]+)*/gu) ?? [];
const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const occurrences = (text, word) =>
  text.match(new RegExp(`(?<![\\p{L}\\p{N}])${escape(word)}(?![\\p{L}\\p{N}])`, "gu"))?.length ?? 0;

// The listenFor anchors each chunk must carry, in corpus order.
const EXPECTED = {
  "heteronyms": [["read", "lead"], ["lead", "live", "record", "close"]],
  "numbers-currency": [["invoice", "total", "due", "days", "late", "percent"]],
  "title-street-abbrev": [["Lindqvist", "meet", "Birch", "library", "Tuesday"]],
  "email-domain": [["Send", "signed", "form", "check", "before", "Friday"]],
  "legal-clause-220plus": [
    ["tenant", "sanitary", "landlord", "mold", "sublet"],
    ["consent", "unreasonably", "withheld"],
  ],
  "stale-cache-a": [["appointment", "Monday", "north", "clinic"]],
  "stale-cache-b": [["appointment", "Friday", "south", "clinic"]],
  "unpunctuated-tail": [["bakery"], ["blocks"], ["entrance", "blue", "mailbox"]],
  "quotes-parentheses": [["Bring", "green", "folder"], ["red", "empty"], ["left"]],
  "irregular-spellings": [["colonel", "quinoa", "gnocchi", "quiche", "Wednesday"]],
  "times-ordinals": [["meeting", "moved", "March", "please", "arrive"]],
  "short-utterances-unicode": [["Yes"], ["No"], ["Wait"], ["Really"], ["Okay", "fine", "go"]],
};

test("every corpus case has a chunking expectation", () => {
  assert.deepEqual(corpus.map(c => c.id).sort(), Object.keys(EXPECTED).sort());
});

for (const { id, text, listenFor } of corpus) {
  test(`${id}: chunks rejoin every word and keep each listenFor anchor whole`, () => {
    const parts = splitSentences(text);
    const clean = normalize(text);

    // Rejoining with single spaces restores the text, so no characters were lost
    // and every cut fell on an existing space rather than inside a word.
    assert.equal(parts.join(" "), clean);
    assert.deepEqual(parts.flatMap(words), words(clean));
    for (const part of parts) {
      assert.equal(part, part.trim(), `untrimmed chunk ${JSON.stringify(part)}`);
      assert.ok(part.length > 0 && part.length <= 220, `chunk length ${part.length}`);
      assert.match(part, /[\p{L}\p{N}]/u, `punctuation-only chunk ${JSON.stringify(part)}`);
    }

    // Each anchor is heard as often as it is written, never split across a cut.
    for (const word of listenFor) {
      const heard = parts.reduce((n, part) => n + occurrences(part, word), 0);
      assert.equal(heard, occurrences(clean, word), `${word} count across chunks`);
      assert.ok(heard > 0, `${word} missing`);
    }

    assert.deepEqual(
      parts.map(part => listenFor.filter(word => occurrences(part, word) > 0)),
      EXPECTED[id],
    );
  });
}

test("the over-length legal clause splits at a word boundary and ends on withheld", () => {
  const { text } = corpus.find(c => c.id === "legal-clause-220plus");
  assert.ok(normalize(text).length > 220);
  const parts = splitSentences(text);
  assert.equal(parts.length, 2);
  assert.ok(parts[0].length <= 220);
  assert.match(parts[0], /[\p{L}']$/u);
  assert.match(parts[1], /^\p{L}/u);
  assert.match(parts.at(-1), /withheld\.$/);
});

test("the paired stale-cache texts chunk independently with no crossed anchors", () => {
  const a = splitSentences(corpus.find(c => c.id === "stale-cache-a").text);
  const b = splitSentences(corpus.find(c => c.id === "stale-cache-b").text);
  assert.notDeepEqual(a, b);
  assert.ok(a.every(p => !/\b(?:Friday|south)\b/.test(p)));
  assert.ok(b.every(p => !/\b(?:Monday|north)\b/.test(p)));
});

test("extra whitespace and newlines do not change the chunks", () => {
  for (const { id, text } of corpus) {
    const noisy = `  \n${text.replace(/ /g, " \t\n ")}\n  `;
    assert.deepEqual(splitSentences(noisy), splitSentences(text), id);
  }
});
