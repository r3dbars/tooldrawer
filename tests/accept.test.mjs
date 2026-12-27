import test from "node:test";
import assert from "node:assert/strict";
import {
  acceptsBrotli,
  contentLengthExceeds,
  isJsonContentType,
  prefersMarkdown,
  readCapped,
} from "../src/worker/accept.js";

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

test("JSON content types allow charset parameters and reject other media types", () => {
  assert.equal(isJsonContentType("application/json"), true);
  assert.equal(isJsonContentType("Application/JSON; charset=utf-8"), true);
  assert.equal(isJsonContentType("application/json;charset=UTF-8"), true);
  for (const header of [null, "", "text/plain", "application/x-www-form-urlencoded", "multipart/form-data", "text/json", "application/jsonp"]) {
    assert.equal(isJsonContentType(header), false, String(header));
  }
});

test("declared content lengths fail closed on malformed values", () => {
  const max = 2 * 1024 * 1024;
  assert.equal(contentLengthExceeds(null, max), false);
  assert.equal(contentLengthExceeds("0", max), false);
  assert.equal(contentLengthExceeds(String(max), max), false);
  assert.equal(contentLengthExceeds(String(max + 1), max), true);
  for (const header of ["", " 1", "-1", "+1", "1e6", "0x10", "3.0", "00", "1_024", "Infinity", "2097152 "]) {
    assert.equal(contentLengthExceeds(header, max), true, header);
  }
  assert.equal(contentLengthExceeds("9007199254740993", max), true);
});

test("Brotli is accepted only as a positive coding, including q=0", () => {
  assert.equal(acceptsBrotli("gzip, br"), true);
  assert.equal(acceptsBrotli("BR;q=1"), true);
  assert.equal(acceptsBrotli("br;q=0"), false);
  assert.equal(acceptsBrotli("br;q=0.0"), false);
  assert.equal(acceptsBrotli("gzip"), false);
  assert.equal(acceptsBrotli(""), false);
  assert.equal(acceptsBrotli(null), false);
});

test("readCapped stops once the body runs past the limit", async () => {
  const chunk = new Uint8Array(8).fill(65);
  let pulled = 0;
  const body = new ReadableStream({
    pull(controller) {
      pulled++;
      if (pulled > 8) controller.close();
      else controller.enqueue(chunk);
    },
  });
  const over = await readCapped(new Request("https://tooldrawer.app/mcp", { method: "POST", body, duplex: "half" }), 20);
  assert.equal(over, null);
  assert.ok(pulled < 8);

  const small = new Request("https://tooldrawer.app/mcp", { method: "POST", body: "abc" });
  const got = await readCapped(small, 20);
  assert.deepEqual([...got], [...new TextEncoder().encode("abc")]);
});
