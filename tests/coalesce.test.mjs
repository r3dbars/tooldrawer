import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { installDelivery } from "../src/tools/delivery.js";

const url = "https://huggingface.co/onnx-community/test/resolve/main/voice";
const hash = createHash("sha256").update("voice").digest();
const voice = { bytes: 5, parts: [hash.toString("base64")], sha256: hash.toString("hex") };
function worker(fetch) {
  const scope = { fetch };
  installDelivery({ test: { revision: "pinned", files: { voice } } }, scope);
  return scope;
}

test("overlapping GETs share verification and fallback, with independent bodies and no retained result", async () => {
  const calls = [];
  const scope = worker(path => {
    calls.push(path);
    return new Response(calls.length === 1 ? "wrong" : "voice");
  });
  const [a, b] = await Promise.all([scope.fetch(url), scope.fetch(url)]);
  assert.equal(calls.length, 2);
  assert.equal(calls[1], url.replace("/main/", "/pinned/"));
  assert.equal(await a.text(), "voice");
  assert.equal(await b.text(), "voice");
  assert.equal(await (await scope.fetch(url)).text(), "voice");
  assert.equal(calls.length, 3);
});

test("both callers reject on corruption and a later GET retries", async () => {
  let calls = 0;
  const scope = worker(() => new Response(++calls <= 2 ? "wrong" : "voice"));
  await Promise.all([scope.fetch(url), scope.fetch(url)].map(p => assert.rejects(p, /Corrupt/)));
  assert.equal(calls, 2);
  assert.equal(await (await scope.fetch(url)).text(), "voice");
  assert.equal(calls, 3);
});

test("another worker and cache-only warmup cannot join a pending GET", async () => {
  let calls = 0;
  const send = () => { calls++; return new Response("voice"); };
  const scope = worker(send);
  const a = scope.fetch(url);
  const b = worker(send).fetch(url);
  scope.onlyCachedModels = true;
  await assert.rejects(scope.fetch(url), /uncached/);
  await Promise.all([a, b]);
  assert.equal(calls, 2);
});

test("bytes rebuilt from the cache give each overlapping caller its own body", async () => {
  const scope = { fetch: () => assert.fail("no network for a rebuilt file") };
  installDelivery({ test: { revision: "pinned", files: { voice } } }, scope, undefined, async () => new TextEncoder().encode("voice"));
  const [a, b] = await Promise.all([scope.fetch(url), scope.fetch(url)]);
  assert.deepEqual([await a.text(), await b.text()], ["voice", "voice"]);
});
