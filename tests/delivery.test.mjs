import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { installDelivery } from "../src/tools/delivery.js";

const url = "https://huggingface.co/onnx-community/test/resolve/main/weights";
const sha = data => createHash("sha256").update(data).digest();
function fixture(data, fetch, stats, gzip) {
  const parts = [];
  for (let i = 0; i < data.length; i += 4194304) {
    parts.push(sha(data.subarray(i, i + 4194304)).toString("base64"));
  }
  const weights = { bytes: data.length, gzip, parts, sha256: sha(data).toString("hex") };
  const scope = { fetch, caches: { open: async () => ({}) } };
  scope.start = installDelivery({ test: { revision: "pinned", files: { weights } } }, scope, stats);
  return scope;
}

test("one R2 GET streams multiple verified blocks with arbitrary network boundaries", async () => {
  const data = Buffer.alloc(4194304 + 37, 42);
  let requests = 0;
  const scope = fixture(data, (path, opts) => {
    assert.equal(path, "https://models.tooldrawer.app/v1/" + sha(data).toString("hex") + ".bin");
    assert.equal(opts.credentials, "omit");
    assert.equal(opts.cache, "no-store", "a retry must bypass an unfinished HTTP cache entry");
    requests++;
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(data.subarray(0, 119));
        controller.enqueue(data.subarray(119));
        controller.close();
      },
    }));
  });
  const res = await scope.fetch(url);
  assert.equal(res.headers.get("content-length"), String(data.length));
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), data);
  assert.equal(requests, 1);
});

test("probe and warm-up never download model bytes", async () => {
  const scope = fixture(Buffer.of(1), () => assert.fail("unexpected network request"));
  const response = await scope.fetch(url, { headers: { Range: "bytes=0-0" } });
  assert.equal(response.headers.get("content-length"), "1");
  scope.onlyCachedModels = true;
  await assert.rejects(scope.fetch(url), /uncached/);
});

for (const status of [404, 503, 200]) {
  test("R2 status " + status + " with invalid data uses the verified, pinned source", async () => {
    const calls = [];
    const scope = fixture(Buffer.from("voice"), path => {
      calls.push(path);
      return calls.length === 1 ? new Response("error", { status }) : new Response("voice");
    });
    assert.equal(await (await scope.fetch(url)).text(), "voice");
    assert.deepEqual(calls.slice(1), [url.replace("/main/", "/pinned/")]);
  });
}

test("a corrupt backup cannot poison the voice cache", async () => {
  const scope = fixture(Buffer.from("voice"), () => new Response("error"));
  await assert.rejects(scope.fetch(url), /Corrupt model download/);
});

test("reject incomplete, altered or oversized streams without starting a second large download", async () => {
  const original = Buffer.alloc(4194305, 2);
  for (const body of [original.subarray(0, -1), Buffer.alloc(4194305, 1), Buffer.alloc(4194306)]) {
    let calls = 0;
    const scope = fixture(original, () => { calls++; return new Response(body); });
    await assert.rejects((await scope.fetch(url)).arrayBuffer(), /model download/);
    assert.equal(calls, 1);
  }
});

for (const failure of ["Incomplete", "Corrupt"]) {
  test(failure + " final block fails after verified progress and allows a clean retry", async () => {
    const blockSize = 4 * 1024 * 1024;
    const data = Buffer.alloc(blockSize + 37, 42);
    data.fill(7, blockSize);
    const tail = Buffer.from(data.subarray(blockSize));
    if (failure === "Corrupt") tail[tail.length - 1] ^= 1;

    const calls = [];
    const scope = fixture(data, path => {
      calls.push(path);
      if (calls.length > 1) return new Response(data);
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(data.subarray(0, blockSize + 5));
          controller.enqueue(tail.subarray(5, failure === "Incomplete" ? -1 : tail.length));
          controller.close();
        },
      }));
    });

    const reader = (await scope.fetch(url)).body.getReader();
    const first = await reader.read();
    assert.deepEqual(Buffer.from(first.value), data.subarray(0, blockSize));
    await assert.rejects(reader.read(), new RegExp(failure + " model download"));
    const object = "https://models.tooldrawer.app/v1/" + sha(data).toString("hex") + ".bin";
    assert.deepEqual(calls, [object]);

    const retry = await scope.fetch(url);
    assert.deepEqual(Buffer.from(await retry.arrayBuffer()), data);
    assert.deepEqual(calls, [object, object]);
  });
}

test("unrelated, authenticated and signalled requests are never sent to R2", async () => {
  const scope = fixture(Buffer.of(1), path => path);
  assert.equal(await scope.fetch(url, { headers: { authorization: "test" } }), url);
  assert.equal(await scope.fetch(url, { signal: new AbortController().signal }), url);
  assert.equal(await scope.fetch(url + "?different"), url + "?different");
});

test("explicit startup overlaps loading and gives the verified stream to exactly one fetch", async () => {
  const bytes = Buffer.alloc(4194305, 17);
  let starts = 0;
  const scope = fixture(bytes, () => {
    starts++;
    return new Response(bytes);
  });
  scope.caches = { open: async () => ({ keys: async () => [] }) };
  const release = scope.start(url);
  await new Promise(setImmediate);
  assert.equal(starts, 1);
  const response = await scope.fetch(url);
  release();
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
  assert.equal(starts, 1);
  await (await scope.fetch(url)).body.cancel();
  assert.equal(starts, 2);
});

test("no speculative transfer on a cache hit, denied storage, warmup, or a lost race", async () => {
  const bytes = Buffer.alloc(4194305, 21);
  let starts = 0;
  const scope = fixture(bytes, () => { starts++; return new Response(bytes); });
  for (const keys of [() => [url], () => { throw Error("denied"); }]) {
    scope.caches = { open: async () => ({ keys }) };
    const release = scope.start(url);
    await new Promise(setImmediate);
    release();
  }
  scope.caches = { open: async () => ({ keys: async () => [] }) };
  scope.onlyCachedModels = true;
  assert.equal(scope.start(url), undefined);
  scope.onlyCachedModels = false;
  scope.start(url)();
  await new Promise(setImmediate);
  assert.equal(starts, 0);
  const release = scope.start(url);
  const response = await scope.fetch(url);
  await response.body.cancel();
  release();
  await new Promise(setImmediate);
  assert.equal(starts, 1);
});

test("failed import cancels the unclaimed download", async () => {
  let cancelled = false;
  const scope = fixture(Buffer.alloc(4194305), () => new Response(new ReadableStream({
    cancel() { cancelled = true; },
  })));
  scope.caches = { open: async () => ({ keys: async () => [] }) };
  const release = scope.start(url);
  await new Promise(setImmediate);
  release();
  await new Promise(setImmediate);
  assert.equal(cancelled, true);
});

test("optional stats record network wait, verification, size and mirror fallback", async () => {
  const data = Buffer.alloc(4194304 + 1024, 9);
  const stats = {};
  let calls = 0;
  const scope = fixture(data, () => ++calls === 1 ? new Response("error", { status: 503 }) : new Response(data), stats);
  assert.deepEqual(Buffer.from(await (await scope.fetch(url)).arrayBuffer()), data);
  assert.equal(calls, 2);
  assert.equal(stats.mirror_fallback, true);
  assert.equal(stats.fallback_reason, "mirror_http_5xx");
  assert.equal(stats.transfer_kb, 4097);
  assert.ok(stats.download_ms >= 0 && stats.verify_ms > 0);
  assert.equal(Object.keys(stats).sort().join(), "download_ms,fallback_reason,mirror_fallback,transfer_kb,verify_ms");

  const clean = {};
  const direct = fixture(Buffer.from("voice"), () => new Response("voice"), clean);
  assert.equal(await (await direct.fetch(url)).text(), "voice");
  assert.equal(clean.mirror_fallback, undefined);
  assert.equal(clean.fallback_reason, undefined);
  assert.equal(clean.transfer_kb, 5 / 1024);
});

test("gzip delivery preserves decoded length, validates blocks and counts wire bytes", async () => {
  const data = Buffer.alloc(4194304 + 37, 42);
  const stats = {}, calls = [];
  const scope = fixture(data, path => {
    calls.push(path);
    // Fetch has decoded the body by the time the delivery layer reads it.
    return new Response(data);
  }, stats, 4096);
  const response = await scope.fetch(url);
  assert.equal(Number(response.headers.get("content-length")), data.length);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), data);
  assert.deepEqual(calls, ["https://models.tooldrawer.app/v1/" + sha(data).toString("hex") + ".bin.gz"]);
  assert.equal(stats.transfer_kb, 4);
});

test("missing or corrupt gzip falls back to the original R2 object, then pinned upstream", async () => {
  const data = Buffer.from("voice"), object = "https://models.tooldrawer.app/v1/" + sha(data).toString("hex") + ".bin";
  for (const original of [true, false]) {
    const calls = [];
    const scope = fixture(data, path => {
      calls.push(path);
      if (path.endsWith(".gz")) return original ? new Response("wrong") : new Response(null, { status: 404 });
      if (path === object && !original) throw Error("Offline");
      return new Response(data);
    }, {}, 3);
    assert.equal(await (await scope.fetch(url)).text(), "voice");
    assert.deepEqual(calls, [object + ".gz", object, ...(original ? [] : [url.replace("/main/", "/pinned/")])]);
  }
});

test("denied storage permits immutable HTTP reuse only on the first mirror attempt", async () => {
  const bytes = Buffer.from("voice");
  const modes = [];
  const scope = fixture(bytes, (url, opts) => {
    modes.push(opts.cache);
    return url.endsWith(".gz") ? new Response("", {status:503}) : new Response(bytes);
  }, {}, 3);
  Object.defineProperty(scope, "caches", { get() { throw new Error("blocked"); } });
  for (let i = 0; i < 2; i++) assert.equal(await (await scope.fetch(url)).text(), "voice");
  assert.deepEqual(modes, ["force-cache", "no-store", "no-store", "no-store"]);
});

test("a loader that requests the pinned revision URL gets the verified mirror copy", async () => {
  const data = Buffer.alloc(4194304 + 37, 9), object = "https://models.tooldrawer.app/v1/" + sha(data).toString("hex") + ".bin";
  const calls = [];
  const scope = fixture(data, path => {
    calls.push(path);
    return path.endsWith(".gz") ? new Response(data) : new Response(null, { status: 503 });
  }, {}, 4096);
  const pinned = url.replace("/main/", "/pinned/");
  assert.deepEqual(Buffer.from(await (await scope.fetch(pinned)).arrayBuffer()), data);
  assert.deepEqual(calls, [object + ".gz"]);
});

test("Handwriting weights are pinned with gzip copies on the mirror", async () => {
  const { default: lock } = await import("../src/tools/model-files.json", { with: { type: "json" } });
  const trocr = lock["trocr-small-handwritten"];
  assert.equal(trocr.repo + "@" + trocr.revision, "Xenova/trocr-small-handwritten@02bea33ca09a70e2e2d91140a7e6e1a729606a5b");
  assert.deepEqual(Object.keys(trocr.files), ["onnx/encoder_model_quantized.onnx", "onnx/decoder_model_merged_quantized.onnx"]);
  for (const file of Object.values(trocr.files)) {
    assert.equal(file.parts.length, Math.ceil(file.bytes / 4194304));
    assert.ok(file.gzip < file.bytes * 0.8);
    assert.equal(file.compact, undefined);
  }
});

test("each host switch records a fixed reason from the injected failure", async () => {
  const data = Buffer.from("small verified weights");
  const cases = [
    ["mirror_http_4xx", () => new Response("missing", { status: 404 })],
    ["mirror_http_5xx", () => new Response("down", { status: 502 })],
    ["mirror_network", () => { throw new TypeError("Failed to fetch https://example.com/secret-name"); }],
    ["mirror_timeout", () => { throw new DOMException("The operation timed out.", "TimeoutError"); }],
    ["mirror_timeout", () => { throw new DOMException("The operation was aborted.", "AbortError"); }],
    ["hash_mismatch", () => new Response(Buffer.alloc(data.length, 1))],
    ["truncated", () => new Response(data.subarray(0, 5))],
    ["size_mismatch", () => new Response(Buffer.concat([data, Buffer.from("extra")]))],
    ["other", () => { throw new RangeError("unexpected"); }],
  ];
  for (const [reason, fail] of cases) {
    const stats = {};
    let calls = 0;
    const scope = fixture(data, () => ++calls === 1 ? fail() : new Response(data), stats);
    assert.deepEqual(Buffer.from(await (await scope.fetch(url)).arrayBuffer()), data, reason);
    assert.equal(calls, 2, reason);
    assert.equal(stats.mirror_fallback, true, reason);
    assert.equal(stats.fallback_reason, reason);
  }
});

test("the first host failure names the switch, later ones do not overwrite it", async () => {
  const data = Buffer.from("gzip mirror weights");
  const stats = {};
  const calls = [];
  const scope = fixture(data, path => {
    calls.push(path);
    if (calls.length === 1) return new Response("gone", { status: 410 });
    if (calls.length === 2) return new Response("down", { status: 503 });
    return new Response(data);
  }, stats, data.length);
  assert.deepEqual(Buffer.from(await (await scope.fetch(url)).arrayBuffer()), data);
  assert.equal(calls.length, 3);
  assert.ok(calls[0].endsWith(".gz") && calls[2].startsWith("https://huggingface.co/"));
  assert.equal(stats.fallback_reason, "mirror_http_4xx");
});

test("delivery's inline host reasons match the shared classifier", async () => {
  const { mirrorReason, FALLBACK_REASONS } = await import("../src/telemetry/fallback.js");
  const { classifyError } = await import("../src/telemetry/vocab.js");
  const data = Buffer.from("parity");
  const failures = [
    () => new Response("x", { status: 403 }), () => new Response("x", { status: 500 }),
    () => { throw new TypeError("Load failed"); }, () => { throw new DOMException("t", "TimeoutError"); },
    () => new Response(Buffer.alloc(data.length)), () => new Response(data.subarray(0, 2)),
  ];
  for (const fail of failures) {
    const stats = {};
    let calls = 0, caught;
    const scope = fixture(data, () => {
      if (++calls > 1) return new Response(data);
      try { return fail(); } catch (e) { caught = e; throw e; }
    }, stats);
    await (await scope.fetch(url)).arrayBuffer();
    assert.ok(FALLBACK_REASONS.includes(stats.fallback_reason));
    if (caught) assert.equal(stats.fallback_reason, mirrorReason(classifyError(caught)), caught.name);
  }
});
