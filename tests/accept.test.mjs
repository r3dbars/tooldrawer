import test from "node:test";
import assert from "node:assert/strict";
import { prefersMarkdown } from "../src/worker/accept.js";

test("requires an explicit Markdown range", () => {
  for (const accept of [null, "", "text/html", "*/*", "text/*, text/html;q=0", "text/markdownx"]) {
    assert.equal(prefersMarkdown(accept), false, String(accept));
  }
  assert.equal(prefersMarkdown("text/markdown"), true);
});

test("compares weights regardless of order, case, whitespace or other parameters", () => {
  assert.equal(prefersMarkdown("text/html;q=0.3, TEXT/Markdown; charset=utf-8; Q = .8"), true);
  assert.equal(prefersMarkdown("text/markdown;q=0.2, text/html"), false);
  assert.equal(prefersMarkdown("text/markdown, text/html"), false);
  assert.equal(prefersMarkdown("text/html;q=0.5, text/markdown;q=.5"), false);
});

test("uses the most specific HTML match, including explicit zeroes", () => {
  assert.equal(prefersMarkdown("text/markdown;q=0.8, */*"), false);
  assert.equal(prefersMarkdown("text/markdown, text/*"), false);
  assert.equal(prefersMarkdown("*/*, text/*;q=0.2, text/markdown;q=0.5"), true);
  assert.equal(prefersMarkdown("text/html;q=0, text/*, text/markdown;q=0.1"), true);
  assert.equal(prefersMarkdown("text/markdown;q=0, text/html;q=0, */*"), false);
});

test("ignores invalid Markdown weights and takes the highest duplicate weight", () => {
  assert.equal(prefersMarkdown("text/markdown;q=invalid"), false);
  assert.equal(prefersMarkdown("text/markdown;q=1.1"), false);
  assert.equal(prefersMarkdown("text/markdown, text/markdown;q=0.2, text/html;q=0.5"), true);
});
