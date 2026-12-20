import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { verifiedImport } from "../src/tools/verified-import.js";

const source = "export const answer = 42;";
const sha = createHash("sha256").update(source).digest("hex");
const url = (tag) => "data:text/javascript," + encodeURIComponent(source + "//" + tag);
const shaOf = (tag) => createHash("sha256").update(source + "//" + tag).digest("hex");

function countFetches(t) {
  const real = globalThis.fetch, seen = [];
  globalThis.fetch = (input, init) => (seen.push({ input, init }), real(input, init));
  t.after(() => { globalThis.fetch = real; });
  return seen;
}

test("imports a module whose bytes match the pin, once per URL", async (t) => {
  const seen = countFetches(t);
  const first = await verifiedImport(url("a"), shaOf("a"));
  assert.equal(first.answer, 42);
  assert.equal(await verifiedImport(url("a"), shaOf("a")), first);
  assert.equal(seen.length, 1);
  assert.match(seen[0].init.integrity, /^sha256-/);
  assert.equal(seen[0].init.credentials, "omit");
});

test("refuses changed bytes without running them, then retries on the next call", async (t) => {
  const seen = countFetches(t);
  await assert.rejects(verifiedImport(url("b"), sha), (e) => /integrity/.test(e.cause?.message));
  assert.equal((await verifiedImport(url("b"), shaOf("b"))).answer, 42);
  assert.equal(seen.length, 2);
});

test("checks the digest itself when fetch ignores integrity", async (t) => {
  const real = globalThis.fetch;
  globalThis.fetch = async () => new Response("globalThis.ran = true;");
  t.after(() => { globalThis.fetch = real; });
  await assert.rejects(verifiedImport("https://cdn.example.com/changed.js", sha), (e) => e.code === "hash_mismatch");
  assert.equal(globalThis.ran, undefined);
});

test("refuses a failed download", async (t) => {
  const real = globalThis.fetch;
  globalThis.fetch = async () => new Response("", { status: 404 });
  t.after(() => { globalThis.fetch = real; });
  await assert.rejects(verifiedImport("https://cdn.example.com/missing.js", sha), (e) => e.status === 404);
});

test("tool runtimes from jsDelivr load through a pinned SHA-256", () => {
  for (const [file, pkg, url] of [
    ["sound.js", "@shiguredo/rnnoise-wasm@2025.1.5/dist/rnnoise.js"],
    // Find a Sound keeps the pinned URL in sound-labels.js, which the quality benchmark shares.
    ["workflow-audio.js", "@mediapipe/tasks-audio@0.10.21/", "sound-labels.js"],
    ["documents.js", "pdf-lib@1.17.1/dist/pdf-lib.esm.min.js"],
    ["sticker.js", "gifenc@1.0.3/dist/gifenc.esm.js"],
  ]) {
    const read = (name) => readFileSync(new URL("../src/tools/" + name, import.meta.url), "utf8");
    const code = read(file), urls = url ? read(url) : code;
    assert.ok(urls.includes("cdn.jsdelivr.net/npm/" + pkg), file);
    // The digest sits in the call, or beside the URL in the shared file the call reads it from.
    if (url) {
      assert.match(code, /verifiedImport\([^)]*YAMNET\.bundleSha256\)/, file);
      assert.match(urls, /bundleSha256: "[0-9a-f]{64}"/, url);
    } else assert.match(code, /verifiedImport\([^)]*"[0-9a-f]{64}"\)/, file);
  }
});
