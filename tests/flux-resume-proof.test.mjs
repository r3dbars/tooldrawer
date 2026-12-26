import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import { directWorker } from "../scripts/flux-delivery.mjs";

// Smallest useful two-range fixture with the worker's real 4 MiB block size.
const prefix = Buffer.alloc(4 * 1024 ** 2, 37);
const tail = Buffer.from("synthetic tail");
const total = prefix.length + tail.length;
const first = `bytes=0-${prefix.length - 1}`;
const last = `bytes=${prefix.length}-${total - 1}`;
const name = "fixture/tiny.bin";
const revision = JSON.parse(readFileSync(new URL("../public/flux/manifest.json", import.meta.url))).revision;
const sha256 = createHash("sha256").update(prefix).update(tail).digest("hex");
const parts = [prefix, tail].map(bytes => createHash("sha256").update(bytes).digest("base64"));
const manifest = { revision, files: { [name]: { bytes: total, sha256, parts } } };
const engine = readFileSync(new URL("../public/flux/engine.js", import.meta.url), "utf8");
const worker = new vm.Script(directWorker(engine, manifest));

// Tabs share only origin storage and Web Locks. File snapshots copy the bytes,
// so changing a later download cannot fix an earlier handoff retroactively.
function originStorage() {
  const disk = new Map();
  let time = 1;
  const missing = () => new DOMException("Missing", "NotFoundError");
  const directory = {
    removeEntry(key) {
      if (!disk.delete(key)) throw missing();
    },
    getFileHandle(key, { create } = {}) {
      if (!disk.has(key)) {
        if (!create) throw missing();
        disk.set(key, { bytes: Buffer.alloc(0), stamp: ++time });
      }
      const item = disk.get(key);
      return {
        getFile: () => new File([item.bytes], key, { lastModified: item.stamp }),
        createWritable() {
          let pending;
          return {
            write(value) { pending = Buffer.from(value); },
            close() { item.bytes = pending; item.stamp = ++time; },
          };
        },
        createSyncAccessHandle() {
          return {
            getSize: () => item.bytes.length,
            read: (view, { at }) => item.bytes.copy(view, 0, at, at + view.length),
            write(view, { at }) {
              if (at + view.length > item.bytes.length)
                item.bytes = Buffer.concat([item.bytes], at + view.length);
              item.stamp = ++time;
              item.bytes.set(view, at);
              return view.length;
            },
            flush() {},
            close() {},
          };
        },
      };
    },
  };
  const root = {
    getDirectoryHandle(key) {
      assert.equal(key, "klein-" + revision);
      return directory;
    },
    removeEntry(key, options) {
      assert.equal(key, "klein-" + revision);
      assert.equal(options.recursive, true);
      if (!disk.size) throw missing();
      disk.clear();
    },
  };
  return { disk, getDirectory: () => root, estimate: () => ({ quota: 2 ** 30, usage: 0 }) };
}

function profile() {
  const storage = originStorage();
  const ranges = [], handoffs = [], transfers = [];
  const faults = {};
  const held = new Set();
  const locks = {
    async request(key, options, callback) {
      assert.equal(options.ifAvailable, true);
      if (held.has(key)) return callback(null);
      held.add(key);
      try { return await callback({ name: key }); } finally { held.delete(key); }
    },
  };
  const origin = "https://example.com";
  async function fetch(url, options) {
    if (url === origin + "/flux/manifest.json") return Response.json(manifest);
    const range = options.headers.Range;
    ranges.push(range);
    assert.ok(url.endsWith("/resolve/" + revision + "/" + name));
    assert.ok(range === first || range === last);
    let bytes = range === first ? prefix : tail;
    if (range === last) {
      faults.started?.resolve();
      await faults.pause;
      if (faults.interrupt) throw new TypeError("Disconnected");
      if (faults.short) bytes = tail.subarray(0, 3);
      if (faults.bad) bytes = Buffer.alloc(tail.length);
    }
    return new Response(bytes, {
      status: 206,
      headers: { "Content-Range": range.replace("=", " ") + "/" + total },
    });
  }
  function tab() {
    const messages = [];
    const limits = { maxBufferSize: 2 ** 30, maxStorageBufferBindingSize: 2 ** 30 };
    const context = vm.createContext({
      self: { location: { origin } }, fetch, Response, AbortController, setTimeout, clearTimeout,
      crypto: webcrypto, btoa, performance, TextEncoder, Uint8Array,
      navigator: { storage, locks, gpu: { requestAdapter: () => ({ limits }) } },
      postMessage(message) {
        const copy = structuredClone(message);
        if (copy.transfer) transfers.push(copy.transfer);
        messages.push(copy);
      },
    });
    worker.runInContext(context);
    // Stop at inference. Independently hash the entire snapshot received there.
    context.generate = async (_, files) => {
      handoffs.push(createHash("sha256").update(await files[name].bytes()).digest("hex"));
      messages.push("generated");
    };
    return async (action = "generate", allowDownload) => {
      messages.length = 0;
      await context.self.onmessage({ data: { action, allowDownload, revision } });
      return messages.at(-1);
    };
  }
  return { tab, disk: storage.disk, ranges, handoffs, transfers, faults };
}

test("interruption, truncated 206 and wrong digest preserve only the verified prefix across restarts", async () => {
  const { tab, disk, ranges, handoffs, transfers, faults } = profile();
  const expected = [first];
  for (const fault of ["interrupt", "short", "bad"]) {
    faults[fault] = true;
    const result = await tab()("generate", true);
    delete faults[fault];
    assert.match(result.error, fault === "bad" ? /verification/ : /try again|retry|interrupted/i);
    expected.push(last);
    assert.deepEqual(ranges, expected);
    assert.deepEqual([...disk.keys()], [sha256]);
    assert.ok(disk.get(sha256).bytes.equals(prefix));
    assert.deepEqual(await tab()("inspect"), { stored: prefix.length, total, revision, ready: false });
    assert.equal((await tab()()).code, "needs_download");
    assert.deepEqual(ranges, expected);
    assert.deepEqual(handoffs, []);
  }
  // A process exit partway through a disk write leaves a torn final block.
  const item = disk.get(sha256);
  item.bytes = Buffer.concat([prefix, tail.subarray(0, 2)]);
  assert.equal(await tab()("generate", true), "generated");
  assert.deepEqual(transfers.at(-1), { received: tail.length, total: tail.length });
  assert.deepEqual(await tab()("inspect"), { stored: total, total, revision, ready: true });
  assert.equal(await tab()(), "generated");
  assert.deepEqual(ranges, [...expected, last]);
  assert.deepEqual(handoffs, [sha256, sha256]);
});

test("same-size damage requires new consent and only the damaged range is repaired", async () => {
  const { tab, disk, ranges, handoffs, faults } = profile();
  const run = tab();
  for (const permission of [undefined, false, "true", 1])
    assert.equal((await run("generate", permission)).code, "needs_download");
  assert.deepEqual(ranges, []);
  assert.equal(await run("generate", true), "generated");
  disk.get(sha256).bytes[total - 1] ^= 1;
  assert.equal((await run("generate", false)).code, "needs_download");
  assert.deepEqual(ranges, [first, last]);
  faults.bad = true;
  assert.match((await run("generate", true)).error, /verification/);
  assert.deepEqual(await tab()("inspect"), { stored: total, total, revision, ready: false });
  assert.deepEqual(handoffs, [sha256]);
  faults.bad = false;
  assert.equal(await tab()("generate", true), "generated");
  assert.deepEqual(ranges, [first, last, last, last]);
  assert.deepEqual(handoffs, [sha256, sha256]);
});

test("another tab cannot remove an active transfer and stale readiness cannot authorize a refill", async () => {
  const { tab, faults, disk, ranges, handoffs } = profile();
  const owner = tab(), other = tab();
  const gate = Promise.withResolvers();
  faults.started = Promise.withResolvers();
  faults.pause = gate.promise;
  const pending = owner("generate", true);
  try {
    assert.equal(await Promise.race([pending, faults.started.promise]), undefined);
    assert.match((await other("remove")).error, /Another tab/);
    assert.ok(disk.get(sha256).bytes.equals(prefix));
  } finally {
    gate.resolve();
  }
  assert.equal(await pending, "generated");
  assert.equal((await owner("inspect")).ready, true);
  assert.deepEqual(await other("remove"), { stored: 0, ready: false });
  assert.equal(disk.size, 0);
  assert.equal((await owner()).code, "needs_download");
  assert.deepEqual(await owner("inspect"), { stored: 0, total, revision, ready: false });
  assert.deepEqual(ranges, [first, last]);
  assert.deepEqual(handoffs, [sha256]);
  assert.equal(await owner("generate", true), "generated");
  assert.deepEqual(ranges, [first, last, first, last]);
  assert.deepEqual(handoffs, [sha256, sha256]);
});
