import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { fetchOriginAsset, sha256Hex } from "../src/tools/origin-assets.js";

function makePin(bytes) {
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const BLOCK = 4 * 1024 * 1024;
  const parts = [];
  for (let i = 0; i < bytes.length; i += BLOCK) {
    parts.push(createHash("sha256").update(bytes.subarray(i, Math.min(i + BLOCK, bytes.length))).digest("base64"));
  }
  return { bytes: bytes.length, sha256, parts };
}

function streamOf(chunks) {
  let idx = 0;
  return new ReadableStream({
    pull(controller) {
      if (idx < chunks.length) controller.enqueue(chunks[idx++]);
      else controller.close();
    },
  });
}

test("fetchOriginAsset verifies full SHA-256 at EOF before returning", async (t) => {
  const data = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
  const pin = makePin(data);
  // Corrupt the full sha256 while keeping block part hash valid so only EOF check catches it.
  const badPin = { ...pin, sha256: "0".repeat(64) };
  const origins = { demo: { base: "https://example.test/", files: { "m.bin": badPin } } };

  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return new Response(streamOf([data]), { status: 200 });
  });
  await assert.rejects(
    fetchOriginAsset(origins, "demo", "m.bin", "test-cache"),
    (err) => err?.code === "hash_mismatch",
  );
  assert.equal(calls, 2, "retries once after hash_mismatch from byte 0");
});

test("fetchOriginAsset rejects HTTP 206 with mismatched Content-Range and resets offset", async (t) => {
  const BLOCK = 4 * 1024 * 1024;
  const data = new Uint8Array(BLOCK + 16);
  for (let i = 0; i < data.length; i++) data[i] = i & 0xff;
  const pin = makePin(data);
  const origins = { demo: { base: "https://example.test/", files: { "big.bin": pin } } };

  const ranges = [];
  let attempt = 0;
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    attempt++;
    ranges.push(init?.headers?.Range ?? null);
    if (attempt === 1) {
      // Deliver first 4 MiB block then truncate so state.checked advances to BLOCK.
      return new Response(streamOf([data.subarray(0, BLOCK)]), { status: 200 });
    }
    if (attempt === 2) {
      // Bad 206 with wrong Content-Range start.
      return new Response(streamOf([data.subarray(BLOCK)]), {
        status: 206,
        headers: { "content-range": `bytes 0-${data.length - 1}/${data.length}` },
      });
    }
    // Attempt 3 should have reset state.checked to 0 (no Range header) and succeed.
    return new Response(streamOf([data]), { status: 200 });
  });

  const result = await fetchOriginAsset(origins, "demo", "big.bin", "test-cache");
  assert.equal(await sha256Hex(result), pin.sha256);
  assert.deepEqual(ranges, [null, `bytes=${BLOCK}-`, null]);
});

test("fetchOriginAsset fails immediately with code offline when navigator.onLine is false at byte 0", async (t) => {
  const data = new Uint8Array([9, 8, 7, 6]);
  const pin = makePin(data);
  const origins = { demo: { base: "https://example.test/", files: { "m.bin": pin } } };

  const origDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { value: { onLine: false }, configurable: true });
  t.after(() => {
    if (origDesc) Object.defineProperty(globalThis, "navigator", origDesc);
    else delete globalThis.navigator;
  });

  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    throw new TypeError("Failed to fetch");
  });

  const started = performance.now();
  await assert.rejects(
    fetchOriginAsset(origins, "demo", "m.bin", "test-cache"),
    (err) => err?.code === "offline",
  );
  const elapsed = performance.now() - started;
  assert.equal(calls, 1, "does not retry while offline at byte 0");
  assert.ok(elapsed < 1000, `expected instant offline error, took ${elapsed}ms`);
});
