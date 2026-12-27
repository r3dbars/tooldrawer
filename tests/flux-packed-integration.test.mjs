import { withPackedReader } from "../scripts/flux-packed-worker.mjs";
import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import { once } from "node:events";
import { test } from "node:test";
import vm from "node:vm";
import { parentPort, Worker, workerData } from "node:worker_threads";
import { block, digest, pack } from "../prototypes/flux-transport/codec.mjs";

const origin = "https://example.com";
const read = file => readFileSync(new URL("../public/flux/" + file, import.meta.url), "utf8");
const engine = new vm.Script(withPackedReader(read("engine.js")));
const { revision } = JSON.parse(read("manifest.json"));
const name = "vae/diffusion_pytorch_model.safetensors";
const parts = [
  Buffer.alloc(block, Buffer.from([0x80, 0x3f, 0x17, 0xbf])),
  Buffer.alloc(4096, Buffer.from([0x55, 0x40])),
];
const frames = parts.map(pack);
const original = Buffer.concat(parts);
const sha256 = createHash("sha256").update(original).digest("hex");
const pin = { bytes: original.length, sha256, parts: parts.map(part => digest(part)) };
const manifest = { revision, files: { [name]: pin } };

// Keep the model and its verification receipt across fresh dedicated workers.
// Record every write, including any bad data subsequently overwritten by a retry.
function storage(disk, writes) {
  const dir = {
    removeEntry(key) {
      if (!disk.delete(key)) throw new DOMException("Missing", "NotFoundError");
    },
    getFileHandle(key, { create } = {}) {
      if (!disk.has(key)) {
        if (!create) throw new DOMException("Missing", "NotFoundError");
        disk.set(key, Buffer.alloc(0));
      }
      return {
        getFile: () => Object.assign(new Blob([disk.get(key)]), { lastModified: 1 }),
        createWritable: () => ({
          write: value => disk.set(key, Buffer.from(value)),
          close() {},
        }),
        createSyncAccessHandle: () => ({
          getSize: () => disk.get(key).length,
          read: (view, { at }) => disk.get(key).copy(view, 0, at, at + view.length),
          write(bytes, { at }) {
            writes.push([at, digest(bytes)]);
            const saved = disk.get(key);
            const next = Buffer.alloc(Math.max(saved.length, at + bytes.length));
            saved.copy(next);
            next.set(bytes, at);
            disk.set(key, next);
            return bytes.length;
          },
          flush() {},
          close() {},
        }),
      };
    },
  };
  return {
    getDirectory: () => ({ getDirectoryHandle: () => dir }),
    estimate: () => ({ quota: 2 ** 30, usage: 0 }),
  };
}

async function run(disk, { packed = true, allowDownload = true, fault } = {}) {
  const requests = [], writes = [], messages = [];
  let generated = false;
  const context = vm.createContext({
    location: { origin }, FLUX_PACKED: packed,
    crypto: webcrypto, btoa, performance, TextEncoder, Uint8Array, ArrayBuffer,
    Response, Blob, URL, DecompressionStream, ReadableStream, WritableStream, AbortController,
    setTimeout, clearTimeout,
    navigator: {
      storage: storage(disk, writes),
      locks: { request: (_, options, callback) => callback({}) },
      gpu: { requestAdapter: () => ({
        limits: { maxStorageBufferBindingSize: 2 ** 30, maxBufferSize: 2 ** 30 },
      }) },
    },
    probeFluxDevice: () => ({ ok: true }),
    postMessage: data => messages.push(structuredClone(data)),
    importScripts(url) {
      if (url === origin + "/flux/device.js") return;
      const [, file] = /^https:\/\/example\.com\/flux\/([\w-]+\.js)$/.exec(url);
      vm.runInContext(read(file), context);
    },
    async fetch(url, options = {}) {
      if (url === origin + "/flux/manifest.json") return Response.json(manifest);
      const path = String(url).replace(origin + "/flux/", "");
      requests.push([options.method ?? "GET", path]);
      const index = parts.findIndex((_, i) => path === "packed/" + name + "?part=" + i);
      if (index >= 0) {
        if (index === 1 && fault === "stop") {
          parentPort.postMessage({ disk, requests, writes });
          return new Promise(() => {});
        }
        if (index === 1 && fault === "missing") return new Response(null, { status: 404 });
        const frame = Buffer.from(frames[index]);
        // Flip a fraction bit. The gzip member still decodes successfully.
        if (index === 1 && (fault === "corrupt" || fault === "both")) frame[1] ^= 1;
        return new Response(frame, { headers: { "Content-Length": String(frame.length) } });
      }
      const raw = parts.findIndex((_, i) => path === "files/" + name + "?part=" + i);
      if (raw < 0) throw Error("Unexpected model request");
      const bytes = Buffer.from(parts[raw]);
      if (raw === 1 && fault === "both") bytes[0] ^= 1;
      return new Response(bytes);
    },
  });
  context.self = context;
  engine.runInContext(context);
  context.generate = async (_, files) => {
    const bytes = Buffer.from(await files[name].arrayBuffer());
    generated = bytes.equals(original);
  };
  await context.onmessage({ data: { action: "generate", allowDownload } });
  const transfer = messages.findLast(message => message.transfer)?.transfer;
  return { requests, writes, generated, transfer, last: messages.at(-1) };
}

const packedPart = i => ["GET", "packed/" + name + "?part=" + i];
const rawPart = i => ["GET", "files/" + name + "?part=" + i];
const write = i => [i * block, pin.parts[i]];
function complete(result, disk) {
  assert.equal(result.last.ready, true, result.last.error);
  assert.equal(result.generated, true);
  assert.ok(disk.get(sha256).equals(original));
  assert.ok(disk.has("verified-" + sha256));
}

if (workerData === "interrupt-flux") {
  // Keep the pending fetch alive until the parent terminates this worker.
  parentPort.ref();
  const result = await run(new Map(), { fault: "stop" });
  parentPort.postMessage(result);
} else {
  test("original delivery still works with packing off and restores without consent", async () => {
    const disk = new Map();
    const cold = await run(disk, { packed: false });
    assert.deepEqual(cold.requests, [rawPart(0), rawPart(1)]);
    complete(cold, disk);
    const warm = await run(disk, { allowDownload: false });
    assert.deepEqual(warm.requests, []);
    assert.deepEqual(warm.writes, []);
    complete(warm, disk);
  });

  test("packed delivery requires consent, restores original bytes and repairs only damage", async () => {
    const disk = new Map();
    const denied = await run(disk, { allowDownload: false });
    assert.equal(denied.last.code, "needs_download");
    assert.deepEqual(denied.requests, []);
    assert.ok(frames.every((frame, i) => frame.length < parts[i].length));
    const cold = await run(disk);
    assert.deepEqual(cold.requests, [packedPart(0), packedPart(1)]);
    assert.deepEqual(cold.writes, [write(0), write(1)]);
    assert.deepEqual(cold.transfer, {
      received: original.length, total: original.length, packed: true,
      wireBytes: frames[0].length + frames[1].length,
    });
    complete(cold, disk);
    const restored = await run(disk, { packed: false, allowDownload: false });
    assert.deepEqual(restored.requests, []);
    assert.deepEqual(restored.writes, []);
    complete(restored, disk);
    disk.get(sha256)[block] ^= 1;
    const repair = await run(disk);
    assert.deepEqual(repair.requests, [packedPart(1)]);
    assert.deepEqual(repair.writes, [write(1)]);
    complete(repair, disk);
  });

  for (const fault of ["missing", "corrupt", "both"]) {
    test("packed tail falls back to the same pinned original part: " + fault, async () => {
      const disk = new Map();
      const result = await run(disk, { fault });
      assert.deepEqual(result.requests, [packedPart(0), packedPart(1), rawPart(1)]);
      if (fault === "both") {
        assert.ok(result.last.error);
        assert.equal(result.generated, false);
        assert.deepEqual(result.writes, [write(0)]);
        assert.ok(disk.get(sha256).equals(parts[0]));
        assert.equal(disk.has("verified-" + sha256), false);
      } else {
        assert.deepEqual(result.writes, [write(0), write(1)]);
        const discarded = fault === "missing" ? 0 : frames[1].length;
        assert.equal(result.transfer.wireBytes, frames[0].length + discarded + parts[1].length);
        complete(result, disk);
      }
    });
  }

  test("cancel during packed fetch, restore the verified prefix and resume only the tail", async () => {
    const worker = new Worker(new URL(import.meta.url), { workerData: "interrupt-flux" });
    let interrupted;
    try {
      [interrupted] = await once(worker, "message", { signal: AbortSignal.timeout(5000) });
    } finally {
      await worker.terminate();
    }
    assert.deepEqual(interrupted.requests, [packedPart(0), packedPart(1)]);
    assert.deepEqual(interrupted.writes, [write(0)]);
    const disk = new Map([...interrupted.disk].map(([key, bytes]) => [key, Buffer.from(bytes)]));
    assert.ok(disk.get(sha256).equals(parts[0]));
    assert.equal(disk.has("verified-" + sha256), false);
    const rawResume = new Map(disk);
    const legacy = await run(rawResume, { packed: false });
    assert.deepEqual(legacy.requests, [rawPart(1)]);
    assert.deepEqual(legacy.writes, [write(1)]);
    complete(legacy, rawResume);
    const resumed = await run(disk);
    assert.deepEqual(resumed.requests, [packedPart(1)]);
    assert.deepEqual(resumed.writes, [write(1)]);
    assert.deepEqual(resumed.transfer, {
      received: parts[1].length, total: parts[1].length, packed: true, wireBytes: frames[1].length,
    });
    complete(resumed, disk);
  });
}
