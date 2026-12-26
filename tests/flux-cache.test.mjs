import { createLocalModelCache } from "../src/tools/local-model-cache.js";
import { fluxPreviewModel } from "../src/tools/flux-preview.js";
import { withPackedReader } from "../scripts/flux-packed-worker.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const engine = new vm.Script(
  withPackedReader(readFileSync(new URL("../public/flux/engine.js", import.meta.url), "utf8")),
);
const pinnedManifest = JSON.parse(
  readFileSync(new URL("../public/flux/manifest.json", import.meta.url), "utf8"),
);
const pinnedRevision = pinnedManifest.revision;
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
  const manifest = { revision: pinnedRevision, files };
  const disk = new Map();
  const fault = {};
  const trace = { requests: [], imports: [], direct: [], ready: [], downloads: [], scanned: [], sampled: [], generated: [], transfers: [] };
  let clock = 1000, locked = false, handles = 0;
  function entry(name) {
    return disk.get(files[name].sha256);
  }
  function marker(name) {
    return disk.get("verified-" + files[name].sha256);
  }
  const missing = () => new DOMException("Missing", "NotFoundError");
  const dir = {
    *values() {
      for (const [name, item] of disk)
        yield { kind: "file", name, getFile: () => ({ size: item.data.length }) };
    },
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
              if (fault.writeFull) throw new DOMException("Full", "QuotaExceededError");
              const count = bytes.length - (fault.short ? 1 : 0);
              if (at + count > item.data.length)
                item.data = Buffer.concat([item.data], at + count);
              item.data.set(bytes.subarray(0, count), at);
              if (fault.corruptWrite) item.data[at] ^= 1;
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
  const locks = {
    async request(name, { ifAvailable }, callback) {
      assert.equal(name, "td-klein");
      assert.equal(ifAvailable, true);
      if (locked) return callback(null);
      locked = true;
      try { return await callback({}); } finally { locked = false; }
    },
  };
  const storage = {
    getDirectory: () => root,
    estimate: () => fault.estimate ?? ({ quota: fault.full ? 0 : 2 ** 30, usage: 0 }),
  };
  const cache = () => createLocalModelCache(fluxPreviewModel(manifest), { locks, opfs: storage });
  async function run(action = "generate", options = {}) {
    const messages = [];
    const context = vm.createContext({
      crypto: webcrypto, btoa, performance, TextEncoder, Uint8Array, AbortController, setTimeout, clearTimeout,
      self: { location: { origin: "https://example.com" }, FLUX_PACKED: fault.packed },
      postMessage(data) {
        if (data.status) (trace.statuses ??= []).push(data.status);
        if (data.ready && data.status) trace.ready.push(structuredClone(data));
        if (data.transfer) trace.transfers.push(structuredClone(data.transfer));
        messages.push(structuredClone(data));
      },
      navigator: {
        locks, storage,
        gpu: {
          requestAdapter: () => ({
            limits: { maxBufferSize: 2 ** 30, maxStorageBufferBindingSize: 2 ** 30 },
          }),
        },
      },
      async fetch(url, options) {
        trace.requests.push([url, { ...options }]);
        if (url === "https://example.com/flux/manifest.json") {
          if (fault.offline) throw Error("Offline");
          return { ok: true, json: () => structuredClone(manifest) };
        }
        if (url.startsWith("https://example.com/flux/packed/")) {
          (trace.packed ??= []).push(url);
          return fault.frame(url, options);
        }
        if (fault.network) return fault.network(url, options);
        const [, name, i] = /^https:\/\/example\.com\/flux\/files\/(\w+)\?part=(\d+)$/.exec(url);
        trace.downloads.push([name, +i]);
        if (fault.interrupt === +i) return { ok: false };
        const chunk = source[name].subarray(i * block, (+i + 1) * block);
        return new Response(fault.bad ? Buffer.alloc(chunk.length) : chunk);
      },
    });
    context.probeFluxDevice = () => ({ ok: true });
    context.self.importScripts = url => {
      if (url === "https://example.com/flux/device.js") return;
      trace.imports.push(url);
      if (url === "https://example.com/flux/unpack.js") {
        if (!fault.unpack) throw Error("Decoder missing");
        context.self.unpackFlux = fault.unpack;
        return;
      }
      assert.equal(url, "https://example.com/flux/delivery.js");
      if (fault.network) {
        Object.assign(context, { Response, URL, AbortController, setTimeout, clearTimeout });
        return delivery.runInContext(context);
      }
      context.self.fetchFluxPart = async (...args) => {
        const [name, index] = args;
        assert.deepEqual(args, [name, index, manifest]);
        trace.direct.push([name, index]);
        if (fault.interrupt === index) throw Error("private upstream details");
        const bytes = source[name].subarray(index * block, (index + 1) * block);
        return fault.bad ? Buffer.alloc(bytes.length) : bytes;
      };
    };
    engine.runInContext(context);
    context.generate = async (_, snapshots) => {
      assert.equal(locked, true);
      for (const [name, expected] of Object.entries(files))
        assert.equal(snapshots[name].checksum(), expected.sha256);
      trace.generated.push(Object.keys(snapshots));
      if (fault.generateError) throw fault.generateError;
      fault.started?.resolve();
      await fault.hold;
      messages.push("generated");
    };
    const data = { action, ...options };
    if (fault.direct) return context.prepare(data);
    await context.self.onmessage({ data });
    assert.equal(handles, 0);
    return messages.at(-1);
  }
  const download = () => run("generate", { allowDownload: true });
  return { manifest, disk, fault, trace, entry, marker, run, download, cache };
}

test("restart samples pinned blocks, rechecks a changed file and repairs only its bad part", async () => {
  const large = Buffer.alloc(block * 4 + 7, 42);
  const { run, download, entry, trace, manifest, disk } = browser({ large, small: Buffer.from("small") });
  const { sha256 } = manifest.files.large;
  // Migrate an existing complete cache without downloading or trusting its size.
  disk.set(sha256, { data: Buffer.from(large), time: 500 });
  assert.deepEqual(await run("inspect"), { stored: large.length, total: large.length + 5, revision: pinnedRevision, ready: false });
  assert.equal(await download(), "generated");
  assert.deepEqual(trace.downloads, [["small", 0]]);
  assert.equal(trace.scanned.length, 5);
  assert.deepEqual(await run("inspect"), { stored: large.length + 5, total: large.length + 5, revision: pinnedRevision, ready: true });
  assert.deepEqual(trace.sampled, [
    [manifest.files.small.sha256, 0], // Read back the write before issuing a receipt.
    ...[0, 2, 4, 1, 3].map(i => [sha256, i]),
    [manifest.files.small.sha256, 0],
  ]);
  trace.sampled.length = 0;
  assert.equal(await run(), "generated");
  assert.deepEqual(trace.sampled.slice(0, 3), [0, 2, 4].map(i => [sha256, i]));
  assert.equal(trace.scanned.length, 5);
  assert.equal(trace.downloads.length, 1);

  entry("large").data[block + 2] ^= 1; // Outside the sample, same length.
  entry("large").time++;
  assert.equal((await run("inspect")).ready, false);
  assert.equal(await download(), "generated");
  assert.equal(trace.scanned.length, 10);
  assert.deepEqual(trace.downloads, [["small", 0], ["large", 1]]);
  assert.equal(await run(), "generated");
  assert.equal(trace.scanned.length, 10);
});

test("same timestamp damage invalidates before failed repair, even after a restart", async () => {
  const { run, download, entry, marker, trace, fault } = browser();
  assert.equal(await download(), "generated");
  entry("item").data[0] ^= 1;
  fault.bad = true;
  assert.match((await download()).error, /verification/);
  assert.equal(marker("item"), undefined);
  assert.equal((await run("inspect")).ready, false);
  assert.equal(trace.generated.length, 1);
  fault.bad = false;
  assert.equal(await download(), "generated");
  assert.equal(trace.scanned.length, 2);
});

test("missing metadata, torn receipt and changed pins cannot authorize reuse", async () => {
  const { run, download, entry, marker, manifest, trace } = browser();
  assert.equal(await download(), "generated");
  marker("item").data.fill(0);
  assert.equal(await run(), "generated");
  assert.equal(trace.scanned.length, 1);
  entry("item").time = undefined;
  assert.equal(await download(), "generated");
  assert.equal(await download(), "generated");
  assert.equal(trace.scanned.length, 3);
  assert.equal(marker("item"), undefined);
  entry("item").time = 600;
  assert.equal(await download(), "generated");
  manifest.revision = "next"; // Simulate receipts copied to another revision.
  assert.equal((await run("inspect")).ready, false);
  assert.equal(await download(), "generated");
  manifest.files.item.parts[0] = hash("other");
  assert.equal((await run("inspect")).ready, false);
  assert.match((await download()).error, /verification/);
  assert.equal(trace.scanned.length, 6);
  manifest.files.item.parts = [];
  assert.match((await run()).error, /manifest/);
});

test("interrupted download keeps verified prefix, repairs truncation and drops excess bytes", async () => {
  const { run, download, entry, marker, fault, trace } = browser({ item: Buffer.alloc(block + 7, 3) });
  fault.interrupt = 1;
  assert.match((await download()).error, /interrupted/);
  assert.deepEqual(await run("inspect"), { stored: block, total: block + 7, revision: pinnedRevision, ready: false });
  assert.equal(marker("item"), undefined);
  delete fault.interrupt;
  assert.equal(await download(), "generated");
  assert.deepEqual(trace.downloads.map(([, i]) => i), [0, 1, 1]);
  assert.deepEqual(trace.transfers.at(-1), { received: 7, total: 7 });
  entry("item").data = entry("item").data.subarray(0, block + 1);
  trace.transfers.length = 0;
  assert.equal(await download(), "generated");
  assert.deepEqual(trace.transfers, [{ received: 7, total: 7 }]);
  entry("item").data = Buffer.concat([entry("item").data, Buffer.from("extra")]);
  assert.equal((await run("inspect")).ready, false);
  assert.equal(await run(), "generated");
  assert.deepEqual(trace.downloads.map(([, i]) => i), [0, 1, 1, 1]);
});

test("quota, short writes and failed flush never publish a receipt or generate", async () => {
  const { run, download, fault, trace, marker } = browser();
  fault.full = true;
  assert.match((await download()).error, /disk space/);
  assert.equal(trace.downloads.length, 0);
  fault.full = false;
  fault.short = true;
  assert.match((await download()).error, /save/);
  fault.short = false;
  fault.flush = true;
  assert.match((await download()).error, /disk space/);
  assert.equal(marker("item"), undefined);
  assert.equal(trace.generated.length, 0);
  fault.flush = false;
  assert.equal(await run(), "generated");
  assert.equal(trace.scanned.length, 1);
});

test("receipt storage failure falls back to verification, invalidation failure blocks mutation", async () => {
  const { run, download, fault, entry, trace } = browser();
  fault.receipt = true;
  assert.equal(await download(), "generated");
  assert.equal(trace.aborted, true);
  assert.equal((await run("inspect")).ready, false);
  fault.receipt = false;
  assert.equal(await run(), "generated");
  assert.equal(trace.scanned.length, 1);
  fault.invalidate = true;
  entry("item").data[0] ^= 1;
  assert.equal((await run()).error, "The image engine stopped. Try again.");
  assert.equal(trace.downloads.length, 1);
  assert.equal(trace.generated.length, 2);
});

test("an OPFS read failure does not overwrite existing bytes or redownload the model", async () => {
  const { run, download, fault, entry, marker, trace } = browser();
  assert.equal(await download(), "generated");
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
  const { run, download, disk, fault, trace } = browser();
  const { promise, resolve } = Promise.withResolvers();
  fault.hold = promise;
  fault.started = Promise.withResolvers();
  const pending = download();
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
    assert.deepEqual(await run("remove", { revision: pinnedRevision }), { stored: 0, ready: false });
  assert.equal(disk.size, 0);
  assert.deepEqual(await run("inspect"), { stored: 0, total: 17, revision: pinnedRevision, ready: false });
  assert.equal(await download(), "generated");
  assert.equal(trace.downloads.length, 2);
});

test("a cached free job, engine failure and retry only fetch the manifest", async () => {
  for (const delivery of ["local", "direct"]) {
    const { run, download, fault, trace } = browser();
    assert.equal(await download(), "generated");
    trace.requests.length = 0;
    const job = { delivery, prompt: "A ceramic blue kite", allowDownload: false, revision: pinnedRevision };
    assert.equal(await run("generate", job), "generated");
    fault.generateError = Error(job.prompt);
    assert.deepEqual(await run("generate", job), { error: "The image engine stopped. Try again." });
    fault.generateError = null;
    assert.equal(await run("generate", job), "generated");
    assert.deepEqual(trace.requests, Array(3).fill([
      "https://example.com/flux/manifest.json", { redirect: "error", mode: "same-origin" },
    ]));
    assert.deepEqual(trace.imports, []);
    assert.equal(trace.downloads.length, 1);
  }
});

test("stale generation and same-size repair each need fresh explicit transfer permission", async () => {
  const { run, download, entry, trace, fault } = browser();
  assert.equal(await download(), "generated");
  const stale = await run("inspect");
  assert.equal(stale.ready, true);
  assert.deepEqual(await run("remove", { revision: stale.revision }), { stored: 0, ready: false });
  // Assert prepare's error code independently of the worker's UI error mapping.
  fault.direct = true;
  for (const allowDownload of [undefined, false, 1, "true"])
    await assert.rejects(run("generate", { allowDownload }), { code: "needs_download" });
  fault.direct = false;
  assert.equal(trace.downloads.length, 1);
  assert.equal(trace.generated.length, 1);
  assert.equal(await download(), "generated");
  entry("item").data[1] ^= 1;
  fault.direct = true;
  await assert.rejects(run(), { code: "needs_download" });
  fault.direct = false;
  const inspected = await run("inspect");
  assert.equal(inspected.stored, inspected.total);
  assert.equal(inspected.ready, false);
  assert.equal(trace.downloads.length, 2);
  assert.equal(trace.generated.length, 2);
  assert.equal(await download(), "generated");
  assert.equal(trace.downloads.length, 3);
});

test("offline removal uses the inspected revision or the exact private preview pin", async () => {
  const { run, download, disk, fault } = browser();
  assert.equal(await download(), "generated");
  const { revision } = await run("inspect");
  fault.offline = true;
  assert.deepEqual(await run("inspect"), {
    offline: true, stored: 17, total: 0, ready: false, revision: pinnedRevision,
  });
  assert.match((await run("remove", { revision: "../other" })).error, /revision/);
  assert.match((await run("remove", { revision: "a".repeat(40) })).error, /revision/);
  assert.equal(disk.size, 2);
  assert.deepEqual(await run("remove", { revision }), { stored: 0, ready: false });
  assert.equal(disk.size, 0);
  assert.deepEqual(await run("inspect"), {
    offline: true, stored: 0, total: 0, ready: false, revision: pinnedRevision,
  });
  fault.offline = false;
  assert.equal(await download(), "generated");
  fault.offline = true;
  assert.deepEqual(await run("remove"), { stored: 0, ready: false });
  assert.equal(disk.size, 0);
});

test("invalid block counts and digests fail before any model file access", async () => {
  const { download, manifest, trace, disk } = browser({ item: Buffer.alloc(block + 1) });
  const [first, tail] = manifest.files.item.parts;
  for (const parts of [
    [first], [first, tail, tail], [first, null], [first, tail.slice(1)],
    [first, "!".repeat(44)], [first, tail.slice(0, 42) + "B="],
  ]) {
    manifest.files.item.parts = parts;
    assert.match((await download()).error, /manifest/);
  }
  assert.equal(disk.size, 0);
  assert.equal(trace.generated.length, 0);
  assert.equal(trace.downloads.length, 0);
});

test("masked storage allows an approved large download to start and reports uncertainty", async () => {
  const free = 10 * 1024 ** 3, usage = 12345;
  for (const delta of [-1, 0, 1]) {
    const { manifest, fault, trace, download } = browser();
    // Only the inventory is large. Interrupt before receiving the first byte.
    const item = manifest.files.item;
    item.bytes = free + block;
    item.parts = Array(item.bytes / block).fill(item.parts[0]);
    fault.estimate = { quota: usage + free + delta, usage };
    fault.interrupt = 0;
    const result = await download();
    if (delta) {
      assert.match(result.error, /disk space/);
      assert.deepEqual(trace.downloads, []);
    } else {
      assert.match(result.error, /interrupted/);
      assert.deepEqual(trace.downloads, [["item", 0]]);
      assert.ok(trace.statuses.some(message => /space.*unknown/i.test(message)));
    }
  }
  const { fault, download, trace } = browser();
  fault.estimate = { quota: free, usage: 0 };
  fault.flush = true;
  assert.match((await download()).error, /disk space/);
  assert.deepEqual(trace.generated, []);
});
const directJob = { delivery: "direct", allowDownload: true, prompt: "A paper boat" };

// Exercise the actual range downloader and OPFS engine together. The shortest
// allowed file spans three blocks. Only its path and size come from the pin.
const delivery = new vm.Script(
  readFileSync(new URL("../public/flux/delivery.js", import.meta.url), "utf8"),
);
test("direct HTTPS resumes verified ranges, reuses local bytes and removes them offline", async () => {
  const name = "tokenizer/tokenizer.json";
  const total = pinnedManifest.files[name].bytes;
  const data = Buffer.alloc(total, 1);
  data.fill(2, block).fill(3, 2 * block);
  const { run, trace, disk, fault, entry, marker } = browser({ [name]: data });
  const local = { ...directJob, allowDownload: false, revision: pinnedRevision };
  const requests = [];
  const range = (start, limit = total) => "bytes=" + start + "-" + (limit - 1);
  const replies = [];
  fault.network = async (url, options) => {
    const { Range } = options.headers;
    requests.push({ url, Range, credentials: options.credentials, mode: options.mode });
    const reply = replies.shift();
    if (!reply || reply === "denied") throw new TypeError("Failed to fetch");
    if (reply === "missing") return { type: "cors", url, status: 404, headers: new Headers() };
    const [, start, end] = /^bytes=(\d+)-(\d+)$/.exec(Range).map(Number);
    const bytes = data.subarray(start, end + 1);
    const payload = reply === "corrupt" ? Buffer.from(bytes) : bytes;
    if (reply === "corrupt") payload[payload.length - 1] ^= 1;
    const body = new Response(reply === "short" ? bytes.subarray(0, 17) : payload).body;
    return {
      type: "cors", status: 206, url: "https://cdn-lfs.hf.co/synthetic",
      headers: new Headers({ "Content-Range": "bytes " + start + "-" + end + "/" + total }),
      body,
    };
  };
  const ranges = () => requests.map(request => request.Range);
  assert.equal((await run("inspect", local)).stored, 0);
  assert.equal((await run("generate", local)).code, "needs_download");
  fault.full = true;
  assert.match((await run("generate", directJob)).error, /disk space/);
  fault.full = false;
  assert.deepEqual(requests, []);

  // A short window falls back to one block before the network goes away.
  replies.push("short", "ok", "denied");
  assert.match((await run("generate", directJob)).error, /interrupted/);
  assert.deepEqual(ranges(), [range(0), range(0, block), range(block)]);
  assert.equal(entry(name).data.length, block);
  assert.equal(marker(name), undefined);
  assert.equal((await run("generate", local)).code, "needs_download");
  assert.equal(requests.length, 3);

  replies.push("missing");
  assert.match((await run("generate", directJob)).error, /interrupted/);
  assert.equal(entry(name).data.length, block);
  assert.equal(marker(name), undefined);
  assert.deepEqual(ranges().slice(3), [range(block)]);

  replies.push("corrupt");
  assert.match((await run("generate", directJob)).error, /verification/);
  assert.equal(entry(name).data.length, 2 * block);
  assert.equal(marker(name), undefined);
  replies.push("ok");
  fault.writeFull = true;
  assert.match((await run("generate", directJob)).error, /disk space/);
  assert.equal(marker(name), undefined);
  assert.deepEqual(trace.ready, []);
  assert.deepEqual(trace.generated, []);
  fault.writeFull = false;
  replies.push("ok");
  assert.equal(await run("generate", directJob), "generated");
  assert.deepEqual(ranges().slice(4), [range(block), range(2 * block), range(2 * block)]);
  for (const request of requests) {
    assert.equal(request.url, "https://huggingface.co/black-forest-labs/FLUX.2-klein-4B/resolve/" + pinnedRevision + "/" + name);
    assert.equal(request.credentials, "omit");
    assert.equal(request.mode, "cors");
  }
  assert.deepEqual(entry(name).data, data);
  assert.ok(marker(name));

  // The app manifest is still local, but no model requests can succeed.
  assert.equal((await run("inspect", local)).ready, true);
  assert.equal(await run("generate", local), "generated");
  fault.offline = true;
  const inventory = await run("inspect", local);
  assert.equal(inventory.offline, true);
  assert.equal(inventory.stored, total);
  assert.equal(inventory.ready, false);
  assert.deepEqual(await run("remove", { revision: inventory.revision }), { stored: 0, ready: false });
  assert.equal(disk.size, 0);
  fault.offline = false;
  assert.equal((await run("generate", local)).code, "needs_download");
  assert.equal(requests.length, 7);
  // Include failed and resumed transfers. The prompt must never ride along
  // with the file request, even when the engine catches the fetch error.
  for (const [url, options] of trace.requests) {
    assert.equal(options.method ?? "GET", "GET");
    assert.equal(options.body, undefined);
    if (url === "https://example.com/flux/manifest.json") assert.equal(options.headers, undefined);
    else assert.deepEqual(Object.keys(options.headers), ["Range"]);
  }
});

test("direct delivery requires the fixed revision and fresh boolean consent before import", async () => {
  const { run, manifest, trace, disk } = browser();
  manifest.revision = "a".repeat(40);
  assert.match((await run("generate", directJob)).error, /revision/);
  manifest.revision = pinnedRevision;
  assert.match((await run("generate", { ...directJob, revision: "other" })).error, /revision/);
  assert.equal(disk.size, 0);
  assert.equal((await run("inspect", directJob)).ready, false);
  for (const allowDownload of [undefined, false, 1, "true"])
    assert.equal((await run("generate", { ...directJob, allowDownload })).code, "needs_download");
  assert.deepEqual(trace.downloads, []);
  assert.equal(await run("generate", { allowDownload: true }), "generated");
  assert.equal(await run("generate", directJob), "generated");
  assert.deepEqual(trace.downloads, [["item", 0]]);
  assert.deepEqual(trace.imports, []);
  assert.deepEqual(trace.direct, []);
});

test("direct retry verifies the prefix and downloads only the failed tail", async () => {
  const { run, manifest, trace, fault, entry } = browser({ item: Buffer.alloc(block + 7, 5) });
  manifest.revision = pinnedRevision;
  fault.interrupt = 1;
  assert.deepEqual(await run("generate", directJob), { error: "Download interrupted. Retry to resume." });
  assert.equal(entry("item").data.length, block);
  assert.equal(trace.imports.length, 1);
  delete fault.interrupt;
  fault.bad = true;
  assert.match((await run("generate", directJob)).error, /verification/);
  assert.equal(entry("item").data.length, block);
  assert.deepEqual(trace.ready, []);
  fault.bad = false;
  assert.equal(await run("generate", directJob), "generated");
  assert.deepEqual(trace.direct.map(([, index]) => index), [0, 1, 1, 1]);
  assert.deepEqual(trace.downloads, []);
  assert.deepEqual(trace.transfers.at(-1), { received: 7, total: 7 });
  assert.equal(trace.ready.length, 1);
  assert.match(trace.ready[0].status, /Download complete/);
  assert.equal(trace.ready[0].stored, block + 7);
  assert.equal(trace.ready[0].total, block + 7);
  assert.equal(trace.ready[0].revision, pinnedRevision);
});

test("same-stamp damage outside the old sample blocks readiness and silent direct repair", async () => {
  const { run, manifest, trace, entry } = browser({ item: Buffer.alloc(block * 3 + 1, 8) });
  manifest.revision = pinnedRevision;
  assert.equal(await run("generate", directJob), "generated");
  entry("item").data[block] ^= 1;
  assert.equal((await run("inspect", directJob)).ready, false);
  assert.equal((await run("generate", { delivery: "direct" })).code, "needs_download");
  assert.equal(trace.ready.length, 1);
  assert.equal(trace.imports.length, 1);
  assert.equal(await run("generate", directJob), "generated");
  assert.deepEqual(trace.direct.map(([, index]) => index), [0, 1, 2, 3, 1]);
  assert.equal((await run("inspect")).ready, true);
});

test("a full-length corrupt write cannot publish readiness or a receipt", async () => {
  const { download, fault, marker, trace } = browser();
  fault.corruptWrite = true;
  assert.match((await download()).error, /save/);
  assert.equal(marker("item"), undefined);
  assert.deepEqual(trace.ready, []);
  assert.deepEqual(trace.generated, []);
});

test("a revision change after inspection blocks even a proxy transfer", async () => {
  const { run, manifest, trace } = browser();
  const { revision } = await run("inspect");
  manifest.revision = "a".repeat(40);
  assert.match((await run("generate", { revision, allowDownload: true })).error, /revision/);
  assert.deepEqual(trace.downloads, []);
  assert.deepEqual(trace.imports, []);
});

test("only an exact 10 GiB quota pad permits an oversized attempt, real write errors still stop it", async () => {
  const { download, manifest, trace, fault } = browser({ item: Buffer.alloc(block, 7) });
  const pad = 10 * 1024 ** 3;
  const pin = manifest.files.item;
  pin.bytes = pad + block * 2;
  pin.parts = Array(pin.bytes / block).fill(pin.parts[0]);
  const usage = 98765;
  for (const available of [0, pad - 1, pad + 1]) {
    fault.estimate = { usage, quota: usage + available };
    assert.match((await download()).error, /disk space/);
  }
  assert.deepEqual(trace.downloads, []);
  fault.estimate = { usage, quota: usage + pad };
  fault.writeFull = true;
  assert.match((await download()).error, /Free disk space and retry to resume/);
  assert.deepEqual(trace.downloads, [["item", 0]]);
  assert.deepEqual(trace.ready, []);
});

test("packed relay requires consent, resumes original blocks and counts only this attempt", async () => {
  const data = Buffer.alloc(block + 7, 42);
  const { fault, run, download, trace, entry, manifest } = browser({ item: data });
  fault.packed = true;
  const base = "https://example.com/flux/packed/item?part=";
  const decoded = [];
  fault.frame = url => new Response(Uint8Array.of(Number(url.at(-1)), 42));
  fault.unpack = async (frame, size, expected) => {
    decoded.push([Array.from(frame), size, expected]);
    return Buffer.alloc(size, frame[1]);
  };
  await run("inspect", { allowDownload: true });
  assert.equal((await run("generate", { allowDownload: 1 })).code, "needs_download");
  fault.estimate = { quota: block, usage: 0 };
  assert.match((await download()).error, /space/);
  assert.deepEqual(trace.imports, []);
  assert.equal(trace.packed, undefined);
  delete fault.estimate;
  const frame = fault.frame;
  fault.frame = url => url.endsWith("1") ? Promise.reject(Error()) : frame(url);
  fault.interrupt = 1;
  assert.match((await download()).error, /interrupted/);
  assert.equal(entry("item").data.length, block);
  fault.frame = frame;
  assert.equal(await download(), "generated");
  assert.deepEqual(trace.packed, [base + 0, base + 1, base + 1]);
  assert.deepEqual(trace.downloads, [["item", 1]]);
  assert.deepEqual(decoded, [
    [[0, 42], block, manifest.files.item.parts[0]],
    [[1, 42], 7, manifest.files.item.parts[1]],
  ]);
  assert.deepEqual(trace.transfers.at(-1), { received: 7, total: 7, packed: true, wireBytes: 2 });
  assert.deepEqual(entry("item").data, data);
  assert.equal(await run(), "generated");
  entry("item").data[0] ^= 1;
  assert.equal((await run()).code, "needs_download");
  assert.equal(trace.packed.length, 3);
  assert.equal(trace.imports.length, 2);
});

test("packed fallback verifies the original and includes discarded frames in wire bytes", async () => {
  const { fault, trace, download, entry } = browser({ a: Buffer.alloc(50, 4), b: Buffer.alloc(60, 5) });
  fault.packed = true;
  fault.frame = () => new Response(Uint8Array.of(4));
  fault.unpack = async (frame, size) => Buffer.alloc(size, frame[0]);
  assert.equal(await download(), "generated");
  assert.deepEqual(trace.downloads, [["b", 0]]);
  assert.deepEqual(trace.transfers.at(-1), { received: 110, total: 110, packed: true, wireBytes: 62 });
  entry("b").data[0] ^= 1;
  fault.bad = true;
  assert.match((await download()).error, /verification/);
  assert.equal(trace.generated.length, 1);
});

test("packed relay bounds response bodies and recovers from missing or broken decoders", async () => {
  for (const scenario of ["missing", "404", "short", "oversize", "declared", "decode"]) {
    const { fault, trace, download } = browser();
    fault.packed = true;
    let decoded = false, signal;
    if (scenario !== "missing") fault.unpack = () => { decoded = true; throw Error(); };
    fault.frame = (_, options) => {
      signal = options.signal;
      if (scenario === "404") return new Response("missing", { status: 404 });
      if (scenario === "oversize") return new Response(Buffer.alloc(70000));
      const length = scenario === "declared" ? 1e9 : scenario === "short" ? 2 : 1;
      return new Response("x", { headers: { "content-length": String(length) } });
    };
    assert.equal(await download(), "generated", scenario);
    assert.equal(decoded, scenario === "decode");
    if (["oversize", "declared"].includes(scenario)) assert.equal(signal.aborted, true);
    assert.deepEqual(trace.downloads, [["item", 0]]);
  }
});

test("direct delivery and non-boolean preview flags keep the original transfer contract", async () => {
  for (const direct of [true, false]) {
    const { fault, trace, run, download } = browser();
    fault.packed = direct || "true";
    assert.equal(await (direct ? run("generate", directJob) : download()), "generated");
    assert.equal(trace.packed, undefined);
    assert.deepEqual(trace.imports, direct ? ["https://example.com/flux/delivery.js"] : []);
    assert.deepEqual(trace.transfers, [{ received: 17, total: 17 }]);
  }
});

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
