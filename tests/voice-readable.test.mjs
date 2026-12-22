import test from "node:test";
import assert from "node:assert/strict";
import { canRead, readable, splitSentences, unreadableNote, voiceParts } from "../src/tools/voice-sentences.js";

test("English as people type it is never flagged", () => {
  for (const text of [
    "Plain words, 3 numbers and $1,250.75.", "Café naïve résumé Ångström Łódź Straße", "“Smart” ‘quotes’ — don’t…",
    "€5 £3 ¥900 ₹20", "🎉 👨‍👩‍👧 ℹ️ ☎ ™ ½ ²", "ＡＢＣ ﬁne", "Hawaiʻi",
  ]) {
    assert.deepEqual(readable(text), { text, skipped: [] }, text);
    assert.equal(unreadableNote(text), "", text);
  }
});

test("a Greek symbol is read by its name", () => {
  assert.deepEqual(readable("A 5 µm gap, π and Ω."), { text: "A 5 micro m gap, pi and omega.", skipped: [] });
});

test("words in other scripts are left out whole, and named", () => {
  for (const [text, said, skipped] of [
    ["Hello 你好世界 friend.", "Hello friend.", ["你好世界"]],
    ["I love 寿司.", "I love.", ["寿司"]],
    ["Tokyo (東京) is big.", "Tokyo is big.", ["東京"]],
    ["Say 안녕하세요, then がんばって!", "Say, then!", ["안녕하세요", "がんばって"]],
    ["用iPhone拍照", "iPhone", ["用", "拍照"]],
    ["The word हिन्दी here", "The word here", ["हिन्दी"]],
    ["Room ٣٤ is open", "Room is open", ["٣٤"]],
    ["Да is yes", "is yes", ["Да"]],
  ]) assert.deepEqual(readable(text), { text: said, skipped }, text);
});

test("the note names up to three words, and says so when there is nothing to read", () => {
  assert.equal(unreadableNote("Привет, как дела?"), "This voice reads English text only.");
  assert.equal(unreadableNote("Hi один два два три четыре пять."), "This voice reads English text only. It skips один, два, три and 2 more.");
  const long = "字".repeat(300);
  assert.equal(unreadableNote("Hi " + long), `This voice reads English text only. It skips ${"字".repeat(20)}….`);
  assert.equal(canRead("!!!"), false);
  assert.equal(unreadableNote("!!!"), "", "nothing was typed in another script");
  assert.equal(canRead("123"), true);
});

test("a panel keeps unreadable sentences beside readable ones and changes nothing else", () => {
  assert.deepEqual(voiceParts("你好。 Hello there. Привет! Как дела? Bye now."), ["你好。 Hello there. Привет! Как дела?", "Bye now."]);
  assert.deepEqual(voiceParts("Привет! Как дела?"), ["Привет! Как дела?"]);
  const english = "Dr. Lee keeps a log. “Quite right,” she said! It cost €5.";
  assert.deepEqual(voiceParts(english), splitSentences(english));
});
