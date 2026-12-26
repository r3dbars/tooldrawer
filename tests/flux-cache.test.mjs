import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const engine = new vm.Script(
  readFileSync(new URL("../public/flux/engine.js", import.meta.url), "utf8"),
);
const block = 4194304;
const hash = (data, format = "base64") =>
  createHash("sha256").update(data).digest(format);
function pin(data) {
  const parts = [];
  for (let at = 0; at < data.length; at += block)
    parts.push(hash(data.subarray(at, at + block)));
  return { bytes: data.length, sha256: hash(data, "hex"), parts };
}

// Each message runs a fresh worker. Only the fake origin's OPFS and lock
// survive. No browser, GPU, real weights or network access.
function browser(source = { item: Buffer.from("synthetic weights") }) {
  const files = {};
  for (const [name, data] of Object.entries(source)) files[name] = pin(data);
  const manifest = { revision: "test", files };
  const disk = new Map();
  const fault = {};
  const trace = { downloads: [], scanned: [], sampled: [], generated: [] };
  let clock = 1000, locked = false, handles = 0;
  function entry(name) {
    return disk.get(files[name].sha256);
  }
  function marker(name) {
    return disk.get("verified-" + files[name].sha256);
  }
  const missing = () => new DOMException("Missing", "NotFoundError");
  const dir = {
    removeEntry(key) {
      if (fault.invalidate) throw Error("Cannot invalidate");
      if (!disk.delete(key)) throw missing();
    },
    getFileHandle(key, { create } = {}) {
      if (!disk.has(key)) {
        if (!create) throw missing();
        disk.set(key, { data: Buffer.alloc(0), time: ++clock });
      }
      const item = disk.get(key);
      return {
        getFile() {
          const data = item.data;
          return {
            size: data.length,
            lastModified: item.time,
            text: () => data.toString(),
            slice(start, end) {
              trace.sampled.push([key, start / block]);
              return new Blob([data.subarray(start, end)]);
            },
            checksum: () => hash(data, "hex"),
          };
        },
        createWritable() {
          let pending;
          return {
            async write(value) {
              if (fault.receipt) throw Error("Unavailable");
              pending = Buffer.from(value);
            },
            async close() { item.data = pending; },
            async abort() { trace.aborted = true; },
          };
        },
        createSyncAccessHandle() {
          handles++;
          return {
            getSize: () => item.data.length,
            truncate(size) {
              item.data = item.data.subarray(0, size);
              item.time = ++clock;
            },
            read(view, { at }) {
              trace.scanned.push([key, at / block]);
              if (fault.unreadable) return 0;
              return item.data.copy(view, 0, at, at + view.length);
            },
            write(bytes, { at }) {
              const count = bytes.length - (fault.short ? 1 : 0);
              if (at + count > item.data.length)
                item.data = Buffer.concat([item.data], at + count);
              item.data.set(bytes.subarray(0, count), at);
              item.time = ++clock;
              return count;
            },
            flush() {
              if (fault.flush) throw new DOMException("Full", "QuotaExceededError");
            },
            close() { handles--; },
          };
        },
      };
    },
  };
  const root = {
    getDirectoryHandle(key) {
      assert.equal(key, "klein-" + manifest.revision);
      return dir;
    },
    removeEntry(key, options) {
      assert.equal(key, "klein-" + manifest.revision);
      assert.equal(options.recursive, true);
      if (!disk.size) throw missing();
      disk.clear();
    },
  };
  async function run(action = "generate") {
    const messages = [];
    const context = vm.createContext({
      crypto: webcrypto, btoa, performance, TextEncoder, Uint8Array,
      self: { location: { origin: "https://example.com" } },
      postMessage: (data) => messages.push(structuredClone(data)),
      navigator: {
        locks: {
          async request(name, { ifAvailable }, callback) {
            assert.equal(name, "td-klein");
            assert.equal(ifAvailable, action !== "inspect");
            if (locked) return callback(null);
            locked = true;
            try { await callback({}); } finally { locked = false; }
          },
        },
        storage: {
          getDirectory: () => root,
          estimate: () => ({ quota: fault.full ? 0 : 2 ** 30, usage: 0 }),
        },
        gpu: {
          requestAdapter: () => ({
            limits: { maxBufferSize: 2 ** 30, maxStorageBufferBindingSize: 2 ** 30 },
          }),
        },
      },
      async fetch(url) {
        if (url === "https://example.com/flux/manifest.json")
          return { json: () => structuredClone(manifest) };
        const [, name, i] = /^https:\/\/example\.com\/flux\/files\/(\w+)\?part=(\d+)$/.exec(url);
        trace.downloads.push([name, +i]);
        if (fault.interrupt === +i) return { ok: false };
        const chunk = source[name].subarray(i * block, (+i + 1) * block);
        return { ok: true, arrayBuffer: () => fault.bad ? Buffer.alloc(chunk.length) : chunk };
      },
    });
    engine.runInContext(context);
    context.generate = async (_, snapshots) => {
      assert.equal(locked, true);
      for (const [name, expected] of Object.entries(files))
        assert.equal(snapshots[name].checksum(), expected.sha256);
      trace.generated.push(Object.keys(snapshots));
      fault.started?.resolve();
      await fault.hold;
      messages.push("generated");
    };
    await context.self.onmessage({ data: { action } });
    assert.equal(handles, 0);
    return messages.at(-1);
  }
  return { manifest, disk, fault, trace, entry, marker, run };
}

test("restart samples pinned blocks, rechecks a changed file and repairs only its bad part", async () => {
  const large = Buffer.alloc(block * 4 + 7, 42);
  const { run, entry, trace, manifest, disk } = browser({ large, small: Buffer.from("small") });
  const { sha256 } = manifest.files.large;
  // Migrate an existing complete cache without downloading or trusting its size.
  disk.set(sha256, { data: Buffer.from(large), time: 500 });
  assert.deepEqual(await run("inspect"), { stored: large.length, ready: false });
  assert.equal(await run(), "generated");
  assert.deepEqual(trace.downloads, [["small", 0]]);
  assert.equal(trace.scanned.length, 5);
  assert.deepEqual(await run("inspect"), { stored: large.length + 5, ready: true });
  assert.equal(await run(), "generated");
  assert.deepEqual(trace.sampled.slice(0, 3), [0, 2, 4].map(i => [sha256, i]));
  assert.equal(trace.scanned.length, 5);
  assert.equal(trace.downloads.length, 1);

  entry("large").data[block + 2] ^= 1; // Outside the sample, same length.
  entry("large").time++;
  assert.equal((await run("inspect")).ready, false);
  assert.equal(await run(), "generated");
  assert.equal(trace.scanned.length, 10);
  assert.deepEqual(trace.downloads, [["small", 0], ["large", 1]]);
  assert.equal(await run(), "generated");
  assert.equal(trace.scanned.length, 10);
});

test("same timestamp damage invalidates before failed repair, even after a restart", async () => {
  const { run, entry, marker, trace, fault } = browser();
  assert.equal(await run(), "generated");
  entry("item").data[0] ^= 1;
  fault.bad = true;
  assert.match((await run()).error, /verification/);
  assert.equal(marker("item"), undefined);
  assert.equal((await run("inspect")).ready, false);
  assert.equal(trace.generated.length, 1);
  fault.bad = false;
  assert.equal(await run(), "generated");
  assert.equal(trace.scanned.length, 2);
});

test("missing metadata, torn receipt and changed pins cannot authorize reuse", async () => {
  const { run, entry, marker, manifest, trace } = browser();
  assert.equal(await run(), "generated");
  marker("item").data.fill(0);
  assert.equal(await run(), "generated");
  assert.equal(trace.scanned.length, 1);
  entry("item").time = undefined;
  assert.equal(await run(), "generated");
  assert.equal(await run(), "generated");
  assert.equal(trace.scanned.length, 3);
  assert.equal(marker("item"), undefined);
  entry("item").time = 600;
  assert.equal(await run(), "generated");
  manifest.revision = "next"; // Simulate receipts copied to another revision.
  assert.equal((await run("inspect")).ready, false);
  assert.equal(await run(), "generated");
  manifest.files.item.parts[0] = hash("other");
  assert.equal((await run("inspect")).ready, false);
  assert.match((await run()).error, /verification/);
  assert.equal(trace.scanned.length, 6);
  manifest.files.item.parts = [];
  assert.match((await run()).error, /manifest/);
});

test("interrupted download keeps verified prefix, repairs truncation and drops excess bytes", async () => {
  const { run, entry, marker, fault, trace } = browser({ item: Buffer.alloc(block + 7, 3) });
  fault.interrupt = 1;
  assert.match((await run()).error, /interrupted/);
  assert.deepEqual(await run("inspect"), { stored: block, ready: false });
  assert.equal(marker("item"), undefined);
  delete fault.interrupt;
  assert.equal(await run(), "generated");
  assert.deepEqual(trace.downloads.map(([, i]) => i), [0, 1, 1]);
  entry("item").data = entry("item").data.subarray(0, block + 1);
  assert.equal(await run(), "generated");
  entry("item").data = Buffer.concat([entry("item").data, Buffer.from("extra")]);
  assert.equal((await run("inspect")).ready, false);
  assert.equal(await run(), "generated");
  assert.deepEqual(trace.downloads.map(([, i]) => i), [0, 1, 1, 1]);
});

test("quota, short writes and failed flush never publish a receipt or generate", async () => {
  const { run, fault, trace, marker } = browser();
  fault.full = true;
  assert.match((await run()).error, /disk space/);
  assert.equal(trace.downloads.length, 0);
  fault.full = false;
  fault.short = true;
  assert.match((await run()).error, /save/);
  fault.short = false;
  fault.flush = true;
  assert.match((await run()).error, /disk space/);
  assert.equal(marker("item"), undefined);
  assert.equal(trace.generated.length, 0);
  fault.flush = false;
  assert.equal(await run(), "generated");
  assert.equal(trace.scanned.length, 1);
});

test("receipt storage failure falls back to verification, invalidation failure blocks mutation", async () => {
  const { run, fault, entry, trace } = browser();
  fault.receipt = true;
  assert.equal(await run(), "generated");
  assert.equal(trace.aborted, true);
  assert.equal((await run("inspect")).ready, false);
  fault.receipt = false;
  assert.equal(await run(), "generated");
  assert.equal(trace.scanned.length, 1);
  fault.invalidate = true;
  entry("item").data[0] ^= 1;
  assert.match((await run()).error, /invalidate/);
  assert.equal(trace.downloads.length, 1);
  assert.equal(trace.generated.length, 2);
});

test("an OPFS read failure does not overwrite existing bytes or redownload the model", async () => {
  const { run, fault, entry, marker, trace } = browser();
  assert.equal(await run(), "generated");
  entry("item").time++;
  fault.unreadable = true;
  assert.match((await run()).error, /read/);
  assert.equal(marker("item"), undefined);
  assert.equal(trace.generated.length, 1);
  fault.unreadable = false;
  assert.equal(await run(), "generated");
  assert.equal(trace.downloads.length, 1);
});

test("generation holds the shared lock through use, removal clears weights and receipts", async () => {
  const { run, disk, fault, trace } = browser();
  const { promise, resolve } = Promise.withResolvers();
  fault.hold = promise;
  fault.started = Promise.withResolvers();
  const pending = run();
  try {
    assert.equal(await Promise.race([fault.started.promise, pending]), undefined);
    assert.match((await run()).error, /Another tab/);
    assert.match((await run("remove")).error, /Another tab/);
    assert.equal(disk.size, 2);
  } finally {
    resolve();
  }
  assert.equal(await pending, "generated");
  for (let i = 0; i < 2; i++)
    assert.deepEqual(await run("remove"), { stored: 0, ready: false });
  assert.equal(disk.size, 0);
  assert.deepEqual(await run("inspect"), { stored: 0, ready: false });
  assert.equal(await run(), "generated");
  assert.equal(trace.downloads.length, 2);
});
