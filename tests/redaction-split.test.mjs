// OCR can split an email beside a dot, plus, underscore or hyphen
// ("jordan. lee@example.com"), and a line can wrap inside one. Redact masks
// the whole address on every surface: the website text review and scan masks
// (mask, maskedLines), Private Copy (maskPattern) and the CLI (privateSpans).
// Fictional names at example.com only.
import test from "node:test";
import assert from "node:assert/strict";
import { mask, maskedLines, maskPattern, privateSpans } from "../src/tools/formats.js";
import { substitute } from "../src/tools/workflow-text.js";

const lines = (text) => text.split("\n").map((t) => ({ text: t }));

test("an address split by a stray space beside a dot, plus, underscore or hyphen is masked whole", () => {
  for (const address of [
    "jordan. lee@example.com",
    "jordan .lee@example.com",
    "sam+ receipts@example.com",
    "avery- quinn@example.com",
    "casey_ north@example.com",
    "riley. m. ortiz@mail.example.com",
    "jordan. lee @ example.com",
  ])
    assert.equal(mask(`Email: ${address} today`), "Email: [redacted] today", address);
});

test("an address that wraps after a dot masks both lines, and only those", () => {
  const text = "Invoice 42\nPlease write to riley.\nm.ortiz@example.com today\nTotal $35";
  assert.equal(mask(text), "Invoice 42\nPlease write to [redacted] today\nTotal $35");
  const ocr = lines(text);
  assert.deepEqual(maskedLines(ocr), ocr.slice(1, 3));
  // The span starts at "riley.", the last word of the first line.
  const [[start, end]] = privateSpans(text);
  assert.equal(text.slice(start, end), "riley.\nm.ortiz@example.com");
});

test("plain sentences and separate words are not joined into an address", () => {
  for (const text of [
    "Done. Next step is lunch.",
    "Done. Next step.\nWrite to the office.",
    "v2.1 - see notes. Next",
    "a.b c.d e-f",
  ])
    assert.equal(mask(text), text);
  assert.equal(mask("Done. Next step. Write to jordan@example.com today."), "Done. Next step. Write to [redacted] today.");
  // No joiner beside the space: two words, the label stays.
  assert.equal(mask("Email jordan lee@example.com"), "Email jordan [redacted]");
  // A lone separator is not part of the address.
  assert.equal(mask("Support - help@example.com"), "Support - [redacted]");
  // Two spaces are a real gap, not an OCR split.
  assert.equal(mask("jordan.  lee@example.com"), "jordan.  [redacted]");
  // A capitalized word ending a sentence stays out of a lowercase address,
  // across a space or a line break.
  assert.equal(mask("Orchid in London. alex@example.org"), "Orchid in London. [redacted]");
  assert.equal(mask("Thanks. sam@example.com"), "Thanks. [redacted]");
  assert.equal(mask("Our office is in London.\nalex@example.org"), "Our office is in London.\n[redacted]");
  assert.deepEqual(maskedLines(lines("Our office is in London.\nalex@example.org")).map((l) => l.text), ["alex@example.org"]);
  // A lowercase or all-capitalized split is still one address.
  assert.equal(mask("Email: Jordan. Lee@example.com"), "Email: [redacted]");
  assert.equal(mask("write to us. help@example.com"), "write to [redacted]");
});

test("a phone number that wraps after its area code is masked across the break", () => {
  assert.equal(mask("Call 555-\n019-2834 today"), "Call [redacted] today");
  assert.equal(mask("Call 415. 555.0199 today"), "Call [redacted] today");
  assert.equal(mask("Card 4111 1111 1111 1111"), "Card [redacted]");
  assert.equal(mask("Room 555 and 019"), "Room 555 and 019");
});

test("Private Copy replaces a split address with one alias", () => {
  const { copy, changes } = substitute("Email: jordan. lee@example.com today", []);
  assert.equal(copy, "Email: [Private 1] today");
  assert.equal(changes[0].match, "jordan. lee@example.com");
  const london = substitute("Orchid in London. alex@example.org", []);
  assert.equal(london.copy, "Orchid in London. [Private 1]");
  assert.equal(london.changes[0].match, "alex@example.org");
  assert.ok(maskPattern("x@y.co").test("jordan. lee@example.com"));
});

test("an email label outweighs apparent sentence casing in a split address", () => {
  for (const address of ["Jordan. lee@example.com", "Riley.\nm.ortiz@example.com"]) {
    const text = "Email: " + address;
    assert.equal(mask(text), "Email: [redacted]");
    assert.equal(substitute(text, []).copy, "Email: [Private 1]");
    assert.deepEqual(maskedLines(lines(text)), lines(text));
  }
  assert.equal(mask("E-mail: Jordan. lee@example.com"), "E-mail: [redacted]");
  assert.equal(mask("Voicemail: Thanks. sam@example.com"), "Voicemail: Thanks. [redacted]");
});
