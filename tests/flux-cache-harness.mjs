// A stand-in browser for the image model's saved files, shared by flux-cache.test.mjs and
// local-model-cache.test.mjs. It holds OPFS and Web Locks in memory.
import { createLocalModelCache } from "../src/tools/local-model-cache.js";
import { fluxPreviewModel } from "../src/tools/flux-preview.js";
import { withPackedReader } from "../scripts/flux-packed-worker.mjs";
import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const engine = new vm.Script(
  withPackedReader(readFileSync(new URL("../public/flux/engine.js", import.meta.url), "utf8")),
);
const delivery = new vm.Script(
  readFileSync(new URL("../public/flux/delivery.js", import.meta.url), "utf8"),
);
export const pinnedManifest = JSON.parse(
  readFileSync(new URL("../public/flux/manifest.json", import.meta.url), "utf8"),
);
export const pinnedRevision = pinnedManifest.revision;
export const block = 4194304;
export const hash = (data, format = "base64") =>
  createHash("sha256").update(data).digest(format);
export function pin(data) {
  const parts = [];
  for (let at = 0; at < data.length; at += block)
    parts.push(hash(data.subarray(at, at + block)));
  return { bytes: data.length, sha256: hash(data, "hex"), parts };
}

// Each message runs a fresh worker. Only the fake origin's OPFS and lock
// survive. No browser, GPU, real weights or network access.
export function browser(source = { item: Buffer.from("synthetic weights") }) {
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
