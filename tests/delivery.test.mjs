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

test("reject incomplete, altered or oversized streams across every host without returning corrupt bytes", async () => {
  const original = Buffer.alloc(4194305, 2);
  for (const body of [original.subarray(0, -1), Buffer.alloc(4194305, 1), Buffer.alloc(4194306)]) {
    let calls = 0;
    const scope = fixture(original, () => { calls++; return new Response(body); });
    await assert.rejects((await scope.fetch(url)).arrayBuffer(), /model download/);
    assert.equal(calls, 2, "tries mirror then pinned source before failing");
  }
});

for (const failure of ["Incomplete", "Corrupt"]) {
  test(failure + " final block recovers mid-stream when backup is healthy, and fails cleanly when every host is bad", async () => {
    const blockSize = 4 * 1024 * 1024;
    const data = Buffer.alloc(blockSize + 37, 42);
    data.fill(7, blockSize);
    const tail = Buffer.from(data.subarray(blockSize));
    if (failure === "Corrupt") tail[tail.length - 1] ^= 1;
    const object = "https://models.tooldrawer.app/v1/" + sha(data).toString("hex") + ".bin";
    const pinned = url.replace("/main/", "/pinned/");
    const badStream = () => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(data.subarray(0, blockSize + 5));
        controller.enqueue(tail.subarray(5, failure === "Incomplete" ? -1 : tail.length));
        controller.close();
      },
    }));

    // 1. Healthy pinned origin recovers automatically on Load #1 via mid-stream fallback:
    const recoveredCalls = [];
    const recoveredScope = fixture(data, path => {
      recoveredCalls.push(path);
      return path === object ? badStream() : new Response(data);
    });
    assert.deepEqual(Buffer.from(await (await recoveredScope.fetch(url)).arrayBuffer()), data);
    assert.deepEqual(recoveredCalls, [object, pinned]);

    // 2. When every host has the bad final block, fails after verified block 0 and allows a clean retry:
    const calls = [];
    let broken = true;
    const scope = fixture(data, path => {
      calls.push(path);
      return broken ? badStream() : new Response(data);
    });
    const completions = [];
    scope.start.onBytes = (_, received, total) => {
      if (received === total) completions.push(received);
    };
    const reader = (await scope.fetch(url)).body.getReader();
    const first = await reader.read();
    assert.deepEqual(Buffer.from(first.value), data.subarray(0, blockSize));
    await assert.rejects(reader.read(), new RegExp(failure + " model download"));
    assert.deepEqual(calls, [object, pinned]);
    assert.deepEqual(completions, []);

    broken = false;
    const retry = await scope.fetch(url);
    assert.deepEqual(Buffer.from(await retry.arrayBuffer()), data);
    assert.deepEqual(calls, [object, pinned, object]);
    assert.deepEqual(completions, [data.length]);
  });
}

test("no request for a manifest URL reaches the network unverified", async () => {
  const data = Buffer.from("voice"), object = "https://models.tooldrawer.app/v1/" + sha(data).toString("hex") + ".bin";
  const calls = [];
  const scope = fixture(data, (path, opts) => {
    if (path === object) assert.equal(opts.credentials, "omit");
    calls.push(path);
    return path === object ? new Response(data) : "unverified";
  });
  const pinned = url.replace("/main/", "/pinned/");
  for (const target of [url, pinned]) {
    const requests = [
      [target, { headers: { authorization: "Bearer example" } }],
      [target, { headers: { accept: "*/*", "x-example": "1" } }],
      [target, { signal: new AbortController().signal }],
      [target, { method: "get" }],
      [new Request(target), undefined],
      [new Request(target, { headers: { authorization: "Bearer example" } }), undefined],
      [new URL(target), undefined],
    ];
    for (const [input, options] of requests) {
      assert.equal(await (await scope.fetch(input, options)).text(), "voice");
    }
    for (const [input, options] of [[target, { method: "HEAD" }], [new Request(target, { method: "HEAD" }), undefined]]) {
      const probe = await scope.fetch(input, options);
      assert.equal(probe.headers.get("content-length"), "5");
      assert.equal(probe.body, null);
    }
    for (const options of [{ method: "POST", body: "x" }, { method: "PUT", body: "x" }, { headers: { range: "bytes=1-2" } }]) {
      await assert.rejects(scope.fetch(target, options), { code: "not_supported", message: /download/ });
    }
  }
  assert.equal(calls.length, 14);
  assert.ok(calls.every(path => path === object), "every request went to the verified mirror path");
  assert.equal(await scope.fetch(url + "?different"), "unverified");
});

test("a cancelled request stops its download without falling back to another host", async () => {
  const data = Buffer.alloc(4194305, 5);
  const calls = [];
  let signalled;
  const scope = fixture(data, (path, opts) => {
    calls.push(path);
    signalled = opts.signal;
    return new Promise((_, reject) => opts.signal.addEventListener("abort", () => reject(opts.signal.reason)));
  });
  const controller = new AbortController();
  const pending = scope.fetch(url, { signal: controller.signal });
  await new Promise(setImmediate);
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(signalled.aborted, true);
  assert.equal(calls.length, 1, "no fallback after the caller cancelled");
  await assert.rejects(scope.fetch(url, { signal: AbortSignal.abort() }), { name: "AbortError" });
  assert.equal(calls.length, 1);
});

test("cancelling a handed-over body aborts its transfer", async () => {
  const data = Buffer.alloc(4194305, 6);
  let transfer;
  const scope = fixture(data, (_, opts) => {
    transfer = opts.signal;
    return new Response(new ReadableStream({
      pull(stream) { stream.enqueue(data.subarray(0, 4194304)); },
    }));
  });
  const controller = new AbortController();
  const response = await scope.fetch(url, { signal: controller.signal });
  assert.equal(transfer.aborted, false);
  controller.abort();
  assert.equal(transfer.aborted, true);
  await response.body.cancel().catch(() => {});
});

test("one caller's cancel leaves a shared small download for the others", async () => {
  const data = Buffer.from("voice");
  let release, calls = 0;
  const scope = fixture(data, () => { calls++; return new Promise(resolve => { release = () => resolve(new Response(data)); }); });
  const controller = new AbortController();
  const cancelled = scope.fetch(url, { signal: controller.signal });
  const kept = scope.fetch(url);
  await new Promise(setImmediate);
  controller.abort();
  await assert.rejects(cancelled, { name: "AbortError" });
  release();
  assert.equal(await (await kept).text(), "voice");
  assert.equal(calls, 1);
});

test("without Web Crypto, manifest downloads fail closed with a fixed reason", async t => {
  const calls = [];
  const scope = fixture(Buffer.from("voice"), path => { calls.push(path); return new Response("voice"); });
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  Object.defineProperty(globalThis, "crypto", { value: {}, configurable: true });
  t.after(() => Object.defineProperty(globalThis, "crypto", descriptor));
  const error = await scope.fetch(url).then(() => assert.fail("expected a failure"), e => e);
  assert.equal(error.code, "not_supported");
  assert.match(error.message, /download/);
  assert.ok(!error.message.includes("://"));
  assert.deepEqual(calls, []);
});

test("when every host fails, the most severe reason is reported", async () => {
  const data = Buffer.from("voice"), object = "https://models.tooldrawer.app/v1/" + sha(data).toString("hex") + ".bin";
  const scope = fixture(data, path => {
    if (path === object) return new Response("wrong");
    throw new TypeError("Failed to fetch");
  });
  await assert.rejects(scope.fetch(url), { code: "hash_mismatch" });
});

test("a header timeout reports timeout, not a bare AbortError", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls = [];
  const scope = fixture(Buffer.from("voice"), (path, opts) => {
    calls.push(path);
    return new Promise((_, reject) => opts.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
  });
  const pending = scope.fetch(url).then(() => assert.fail("expected a failure"), e => e);
  for (let i = 0; i < 6; i++) {
    await new Promise(setImmediate);
    t.mock.timers.tick(12000);
  }
  const error = await pending;
  assert.equal(error.code, "timeout");
  assert.match(error.message, /download timed out/);
  assert.equal(calls.length, 3, "mirror, source and one retry of the source");
});

for (const [name, failure] of [["HTTP 503", () => new Response("busy", { status: 503 })], ["a network error", () => { throw new TypeError("Failed to fetch"); }]]) {
  test("the last host is retried once after " + name, async () => {
    const data = Buffer.from("voice"), pinned = url.replace("/main/", "/pinned/");
    const calls = [];
    const scope = fixture(data, path => {
      calls.push(path);
      return path === pinned && calls.filter(p => p === pinned).length === 2 ? new Response(data) : failure();
    });
    assert.equal(await (await scope.fetch(url)).text(), "voice");
    assert.deepEqual(calls.slice(1), [pinned, pinned]);
  });
}

test("the last host is not retried after a 404 or bad bytes, and only once after a 5xx", async () => {
  for (const reply of [() => new Response("missing", { status: 404 }), () => new Response("wrong"), () => new Response("busy", { status: 502 })]) {
    let calls = 0;
    const scope = fixture(Buffer.from("voice"), () => { calls++; return reply(); });
    await assert.rejects(scope.fetch(url));
    assert.equal(calls, reply().status === 502 ? 3 : 2);
  }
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

test("gzip delivery preserves decoded length, validates blocks and counts wire bytes only when gzip-encoded", async () => {
  const data = Buffer.alloc(4194304 + 37, 42);
  const stats = {}, calls = [];
  const scope = fixture(data, path => {
    calls.push(path);
    // Fetch has decoded the body by the time the delivery layer reads it.
    return new Response(data, { headers: { "content-encoding": "gzip" } });
  }, stats, 4096);
  const response = await scope.fetch(url);
  assert.equal(Number(response.headers.get("content-length")), data.length);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), data);
  assert.deepEqual(calls, ["https://models.tooldrawer.app/v1/" + sha(data).toString("hex") + ".bin.gz"]);
  assert.equal(stats.transfer_kb, 4);

  // Without Content-Encoding: gzip (raw bytes on .bin.gz), never overclaim gzip savings:
  const rawStats = {};
  const rawScope = fixture(data, () => new Response(data), rawStats, 4096);
  assert.deepEqual(Buffer.from(await (await rawScope.fetch(url)).arrayBuffer()), data);
  assert.equal(rawStats.transfer_kb, data.length / 1024);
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

test("UI counts real reads before block verification, including expanded gzip bytes", async () => {
  const data = Buffer.alloc(4200000, 7);
  for (const gzip of [undefined, 1200000]) {
    const scope = fixture(data, () => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(data.subarray(0, 17123));
        controller.enqueue(data.subarray(17123));
        controller.close();
      },
    }), gzip ? { headers: { "content-encoding": "gzip" } } : undefined), {}, gzip);
    const reads = [];
    scope.start.onBytes = (...args) => reads.push(args);
    await (await scope.fetch(url)).arrayBuffer();
    assert.deepEqual(reads[0], ["weights", 17123, data.length, !!gzip]);
    assert.deepEqual(reads.at(-1), ["weights", data.length, data.length, !!gzip]);
  }
});

test("an already cancelled retry with a falsy reason starts no shared download", async () => {
  const data = Buffer.from("voice");
  let calls = 0;
  const scope = fixture(data, () => {
    calls++;
    return new Response(calls <= 2 ? "error" : data);
  });
  await assert.rejects(scope.fetch(url), { code: "hash_mismatch" });
  assert.equal(calls, 2);
  const signal = AbortSignal.abort(false);
  await assert.rejects(scope.fetch(url, { signal }), reason => reason === false);
  await new Promise(setImmediate);
  assert.equal(calls, 2);
  assert.equal(await (await scope.fetch(url)).text(), "voice");
  assert.equal(calls, 3);
});
