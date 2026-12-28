import { test } from "node:test";
import assert from "node:assert/strict";
import { createLocalModelCache } from "../src/tools/local-model-cache.js";
import { block, browser, hash, pin, pinnedRevision } from "./flux-cache-harness.mjs";

// The reusable cache and the existing worker share only OPFS and Web Locks.
test("local cache recovers a partial receipt across tabs and the worker accepts the completed file", async () => {
  const bytes = Buffer.alloc(block + 7, 3);
  const { cache, disk, run, trace, entry, marker } = browser({ item: bytes });
  const first = cache(), next = cache();
  const reads = [];
  const readPart = ({ name, index, at, bytes: size }) => {
    reads.push([name, index, at, size]);
    if (reads.length === 2) throw Error("interrupted");
    return bytes.subarray(at, at + size);
  };
  const approvedRevision = pinnedRevision;
  assert.equal((await first.inspect()).ready, false);
  assert.equal(disk.size, 0);
  await assert.rejects(first.recover({ readPart, approvedRevision }), /interrupted/);
  assert.deepEqual((await next.inspect()).entries.item, {
    size: block, verified: block, missing: [1], ready: false, receipt: "partial",
  });
  assert.equal((await run("inspect")).ready, false);
  marker("item").data.fill(0);
  assert.equal((await next.inspect()).entries.item.receipt, "stale");
  assert.equal((await next.recover({ readPart })).entries.item.receipt, "partial");
  assert.equal((await next.recover({ readPart, approvedRevision: "other" })).ready, false);
  assert.equal(reads.length, 2);
  const saved = await next.recover({ readPart, approvedRevision });
  assert.equal(saved.ready, true);
  assert.equal(saved.entries.item.receipt, "complete");
  assert.deepEqual(reads, [["item", 0, 0, block], ["item", 1, block, 7], ["item", 1, block, 7]]);
  assert.deepEqual(entry("item").data, bytes);
  assert.equal((await run("inspect")).ready, true);
  assert.equal(await run(), "generated");
  assert.deepEqual(trace.downloads, []);
});

test("local cache rechecks same-stamp damage and invalidates before replacing only the bad block", async () => {
  const bytes = Buffer.alloc(block + 4, 5);
  const { cache, entry, marker, download, fault, run } = browser({ item: bytes });
  assert.equal(await download(), "generated");
  const tab = cache();
  assert.equal((await tab.inspect()).entries.item.receipt, "complete");
  entry("item").data[block] ^= 1;
  const damaged = await tab.inspect();
  assert.equal(damaged.stored, damaged.total);
  assert.equal(damaged.verified, block);
  assert.deepEqual(damaged.entries.item.missing, [1]);
  assert.equal(damaged.entries.item.receipt, "stale");
  let calls = 0;
  const repair = () => tab.recover({
    approvedRevision: pinnedRevision,
    readPart({ index }) {
      calls++;
      assert.equal(index, 1);
      assert.equal(marker("item"), undefined);
      return bytes.subarray(block);
    },
  });
  fault.invalidate = true;
  await assert.rejects(repair(), /Cannot invalidate/);
  assert.equal(calls, 0);
  fault.invalidate = false;
  assert.equal((await repair()).ready, true);
  assert.equal(calls, 1);
  assert.deepEqual(entry("item").data, bytes);
  assert.equal((await run("inspect")).ready, true);
});

test("local cache serializes use and selective eviction with the worker and forgets removed handles", async () => {
  const { cache, download, entry, marker, fault, run, disk, manifest } = browser({
    base: Buffer.from("base"), edit: Buffer.from("edit"),
  });
  const a = cache(), b = cache();
  fault.started = Promise.withResolvers();
  const hold = Promise.withResolvers();
  fault.hold = hold.promise;
  const pending = download();
  try {
    await Promise.race([fault.started.promise, pending]);
    await assert.rejects(a.evict(["edit"]), { code: "busy" });
    await assert.rejects(a.recover(), { code: "busy" });
  } finally { hold.resolve(); }
  assert.equal(await pending, "generated");
  const saved = await a.recover({ async use(files) {
    assert.equal(files.base.checksum(), manifest.files.base.sha256);
    assert.equal(files.edit.checksum(), manifest.files.edit.sha256);
    await assert.rejects(b.invalidate(["base"]), { code: "busy" });
    assert.match((await run("remove")).error, /Another tab/);
    return "used";
  } });
  assert.equal(saved.result, "used");
  disk.set("unrelated", { data: Buffer.from("keep") });
  assert.throws(() => b.evict(["edit", "../base"]), { code: "invalid" });
  assert.equal(disk.size, 5);
  assert.deepEqual(await b.invalidate(["edit"]), { removed: 0, invalidated: 1, shared: 0 });
  assert.equal(marker("edit"), undefined);
  assert.equal(entry("edit").data.toString(), "edit");
  assert.equal((await run("inspect")).ready, false);
  assert.equal((await a.recover()).entries.edit.receipt, "complete");
  assert.deepEqual(await b.evict(["edit"]), { removed: 1, invalidated: 1, shared: 0 });
  assert.equal(entry("edit"), undefined);
  assert.equal(marker("edit"), undefined);
  assert.equal(disk.get("unrelated").data.toString(), "keep");
  const after = await a.recover({ use: () => assert.fail("stale use") });
  assert.equal(after.ready, false);
  assert.equal(after.entries.base.receipt, "complete");
  assert.equal(after.entries.edit.size, 0);
  assert.equal((await b.evict(["edit"])).removed, 0);
  await run("remove");
  assert.equal((await a.inspect()).stored, 0);
  assert.equal(disk.size, 0);
});

test("local cache protects shared content and rejects changed part pins even with a full receipt", async () => {
  const bytes = Buffer.from("shared");
  const { cache, manifest, disk } = browser({ one: bytes, two: bytes });
  const tab = cache();
  const saved = await tab.recover({ approvedRevision: pinnedRevision, readPart: () => bytes });
  assert.equal(saved.total, bytes.length);
  assert.equal(saved.ready, true);
  assert.deepEqual(await tab.evict(["one"]), { removed: 0, invalidated: 0, shared: 1 });
  manifest.files.two.parts[0] = hash("stale!");
  assert.throws(cache, { code: "invalid" });
  delete manifest.files.one;
  const changed = await cache().inspect();
  assert.equal(changed.ready, false);
  assert.equal(changed.entries.two.receipt, "stale");
  assert.equal((await tab.inspect()).ready, true);
  assert.deepEqual(await tab.evict(["one", "two"]), { removed: 1, invalidated: 1, shared: 0 });
  assert.equal(disk.size, 0);
});

test("local cache never hands off bad downloads, interrupted writes or a corrupt readback", async () => {
  const bytes = Buffer.from("test");
  for (const mode of ["wrong", "short", "corruptWrite", "flush", "cancel"]) {
    const { cache, fault, marker, run } = browser({ item: bytes });
    const stop = new AbortController();
    fault[mode] = true;
    await assert.rejects(cache().recover({
      approvedRevision: pinnedRevision, signal: stop.signal,
      readPart(part, signal) {
        assert.equal(signal, stop.signal);
        assert.equal(part.bytes, bytes.length);
        if (mode === "cancel") stop.abort();
        return mode === "wrong" ? Buffer.from("oops") : bytes;
      },
      use: () => assert.fail("unverified"),
    }), mode === "cancel" ? { name: "AbortError" } : mode === "flush" ? { name: "QuotaExceededError" }
      : { code: mode === "wrong" ? "integrity" : "write" });
    assert.equal(marker("item"), undefined);
    assert.equal((await run("inspect")).ready, false);
    fault[mode] = false;
    assert.equal((await cache().recover({ approvedRevision: pinnedRevision, readPart: () => bytes })).ready, true);
    assert.equal(await run(), "generated");
  }
});

test("local cache cancellation releases the writer and another tab rechecks an unreceipted prefix", async () => {
  const bytes = Buffer.alloc(block + 3, 7);
  const { cache, entry, marker, run } = browser({ item: bytes });
  const a = cache(), b = cache();
  const stop = new AbortController(), approvedRevision = pinnedRevision;
  await assert.rejects(a.recover({
    approvedRevision, signal: stop.signal,
    async readPart({ index, at, bytes: length }) {
      if (index === 1) {
        await assert.rejects(b.evict(["item"]), { code: "busy" });
        await assert.rejects(b.inspect(), { code: "busy" });
        stop.abort();
      }
      return bytes.subarray(at, at + length);
    },
  }), { name: "AbortError" });
  assert.equal(entry("item").data.length, block);
  assert.equal(marker("item"), undefined);
  const partial = await b.recover();
  assert.equal(partial.entries.item.receipt, "partial");
  assert.deepEqual(partial.entries.item.missing, [1]);
  const result = await b.recover({
    approvedRevision,
    readPart({ index }) {
      assert.equal(index, 1);
      return bytes.subarray(block);
    },
    use: files => files.item.checksum(),
  });
  assert.equal(result.result, hash(bytes, "hex"));
  assert.equal(await run(), "generated");
});

test("aborting a stalled last block releases ownership before the reader responds", async () => {
  const base = Buffer.from("complete"), item = Buffer.alloc(block + 17, 5);
  const { cache, entry, marker } = browser({ base, item });
  const tail = Promise.withResolvers(), started = Promise.withResolvers();
  const stop = new AbortController();
  const pending = cache().recover({
    approvedRevision: pinnedRevision, signal: stop.signal,
    readPart({ name, index }) {
      if (name === "base") return base;
      if (!index) return item.subarray(0, block);
      started.resolve();
      return tail.promise;
    },
    use: () => assert.fail("cancelled"),
  });
  await started.promise;
  const completed = entry("base"), receipt = marker("base");
  const cancelled = assert.rejects(pending, { name: "AbortError" });
  stop.abort();
  try {
    await new Promise(resolve => setImmediate(resolve));
    const saved = await cache().recover({
      approvedRevision: pinnedRevision,
      readPart({ name, index }) {
        assert.deepEqual([name, index], ["item", 1]);
        return item.subarray(block);
      },
    });
    assert.equal(saved.ready, true);
  } finally {
    tail.resolve(item.subarray(block));
    await cancelled;
  }
  assert.equal(entry("base"), completed);
  assert.equal(marker("base"), receipt);
  assert.deepEqual(entry("item").data, item);
  assert.equal((await cache().inspect()).entries.item.receipt, "complete");
});

test("local cache falls back to verified bytes when saving a receipt fails and trims excess offline", async () => {
  const bytes = Buffer.from("payload");
  const { cache, entry, fault, trace, run } = browser({ item: bytes });
  fault.receipt = true;
  const result = await cache().recover({
    approvedRevision: pinnedRevision, readPart: () => bytes, use: files => files.item.checksum(),
  });
  assert.equal(result.result, hash(bytes, "hex"));
  assert.equal(trace.aborted, true);
  assert.equal((await run("inspect")).ready, false);
  fault.receipt = false;
  entry("item").data = Buffer.concat([bytes, Buffer.from("extra")]);
  assert.equal((await cache().inspect()).ready, false);
  const fixed = await cache().recover();
  assert.equal(fixed.entries.item.receipt, "complete");
  assert.deepEqual(entry("item").data, bytes);
  assert.equal((await run("inspect")).ready, true);
});

test("local cache defaults to a revision directory and never creates one to inspect or evict", async () => {
  const revision = "f".repeat(40);
  const entry = { revision, files: { "folder/model": pin(Buffer.from("fixture")) } };
  let attempts = 0;
  const opfs = { getDirectory: () => ({
    getDirectoryHandle(key, options) {
      assert.equal(key, "td-model-" + revision);
      assert.equal(options, undefined);
      attempts++;
      throw new DOMException("Missing", "NotFoundError");
    },
  }) };
  const locks = { request(name, options, callback) {
    assert.equal(name, "td-model:td-model-" + revision);
    assert.equal(options.ifAvailable, true);
    return callback({});
  } };
  const cache = createLocalModelCache(entry, { locks, opfs });
  assert.equal((await cache.inspect()).ready, false);
  assert.equal((await cache.recover()).stored, 0);
  assert.equal((await cache.evict(["folder/model"])).removed, 0);
  assert.throws(() => createLocalModelCache({ ...entry, cacheKey: "../foreign" }), { code: "invalid" });
  await assert.rejects(createLocalModelCache(entry, { locks: null, opfs }).inspect(), { code: "unavailable" });
  await assert.rejects(createLocalModelCache(entry, { locks, opfs: null }).inspect(), { code: "unavailable" });
  assert.equal(attempts, 3);
});
