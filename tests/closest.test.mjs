import { test } from "node:test";
import assert from "node:assert/strict";
import { closest } from "../src/ui/closest.js";

test("closest matches from an element, a text node's parent, and ignores the document and window", () => {
  const key = { closest: sel => sel === "[data-key]" ? key : null };
  const text = { nodeType: 3, parentElement: key };
  const doc = { nodeType: 9, parentElement: null };
  assert.equal(closest(key, "[data-key]"), key);
  assert.equal(closest(text, "[data-key]"), key);
  assert.equal(closest(text, "button"), null);
  assert.equal(closest(doc, "[data-key]"), null);
  assert.equal(closest({}, "[data-key]"), null);
  assert.equal(closest(null, "[data-key]"), null);
});
