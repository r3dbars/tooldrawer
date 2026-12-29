import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import origin from "../src/tools/edit-video/clarity-origin.json" with { type: "json" };
import graph from "../src/tools/edit-video/clarity-graph.json" with { type: "json" };
import {
  CLARITY_BYTES, CLARITY_CACHE, CLARITY_URL, loadClarity, rebuildClarity, widen,
} from "../src/tools/edit-video/clarity.js";
import { format, packClarity } from "../scripts/pack-clarity.mjs";
import { checkManifest } from "../scripts/add-model.mjs";
import { clock } from "./helpers.mjs";
import { OUR_COPIES } from "../src/tools/origin-assets.js";

// These tests cover the publisher's copy. tests/our-copies.test.mjs covers ours.
OUR_COPIES.clear();

const [[name, model]] = Object.entries(origin);
const [[path, file]] = Object.entries(model.files);
const BLOCK = 4 * 1024 * 1024;
const sha256 = (bytes, form = "hex") => createHash("sha256").update(bytes).digest(form);

function replace(t, target, key, value) {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { configurable: true, ...value });
  t.after(() => descriptor ? Object.defineProperty(target, key, descriptor) : delete target[key]);
}

function storage(t) {
  const saved = new Map(), opened = [];
  replace(t, globalThis, "caches", { value: { open: async bucket => {
    opened.push(bucket);
    return {
      match: async url => saved.get(url)?.clone(),
      delete: async url => saved.delete(url),
      put: async (url, response) => { saved.set(url, response); },
    };
  } } });
  return { saved, opened };
}

// A body of the given size in 1 MiB chunks, without the published weights.
const body = (bytes = file.bytes, value = 0) => new ReadableStream({
  pull(stream) {
    const n = Math.min(bytes, 1 << 20);
    if (n) stream.enqueue(new Uint8Array(n).fill(value));
    if (!(bytes -= n)) stream.close();
  },
});

// Point the pins at stand-in weights, all zeros, for one test.
async function standIn(t) {
  const real = { ...file }, rebuilt = graph.sha256, weights = new Uint8Array(file.bytes);
  t.after(() => { Object.assign(file, real); graph.sha256 = rebuilt; });
  file.sha256 = sha256(weights);
  file.parts = file.parts.map((_, i) => sha256(weights.subarray(i * BLOCK, (i + 1) * BLOCK), "base64"));
  graph.sha256 = sha256(await rebuildClarity(weights, graph));
}

test("the pin names one exact upstream file and the graph accounts for every byte", () => {
  assert.deepEqual(checkManifest(origin), []);
  assert.equal(CLARITY_URL, `https://huggingface.co/${model.repo}/resolve/${model.revision}/${path}`);
  assert.equal(CLARITY_BYTES, file.bytes);
  const text = gunzipSync(Buffer.from(graph.graph, "base64"));
  let floats = 0, before = 0;
  for (const [gap, from, rows, cols = 1] of graph.tensors) {
    before += gap;
    floats += rows * cols;
    assert.ok(from >= 128 && from + rows * cols * 2 <= file.bytes);
  }
  assert.ok(before <= text.length);
  assert.equal(text.length + floats * 4, graph.bytes);
  // Structure only. The weights stay with their publisher.
  assert.ok(text.length < 64 * 1024, `${text.length} bytes of graph`);
});

test("every finite 16-bit float widens to the same number, signed zeros and subnormals included", () => {
  const half = new Uint8Array(65536 * 2), out = new Uint8Array(65536 * 4), view = new DataView(out.buffer);
  for (let h = 0; h < 65536; h++) new DataView(half.buffer).setUint16(h * 2, h, true);
  assert.equal(widen(half, 0, 65536, 1, out, 0), out.length);
  const at = h => view.getFloat32(h * 4, true);
  assert.deepEqual([0x3c00, 0xc000, 0x7bff, 0x0400, 0x0001, 0x83ff].map(at),
    [1, -2, 65504, 2 ** -14, 2 ** -24, -1023 * 2 ** -24]);
  assert.ok(Object.is(at(0), 0) && Object.is(at(0x8000), -0));
  assert.deepEqual([at(0x7c00), at(0xfc00)], [Infinity, -Infinity]);
  for (let h = 1; h < 0x7c00; h++) assert.ok(at(h) > at(h - 1) && at(h + 0x8000) === -at(h));
});

// A tiny ONNX-shaped file: one weight kept as is, one turned, one constant.
function fixture({ constant = 2 } = {}) {
  const field = (id, bytes) => {
    const size = [];
    for (let n = bytes.length; ; n >>>= 7) {
      size.push(n > 127 ? n & 127 | 128 : n);
      if (n <= 127) break;
    }
    return Buffer.concat([Buffer.from([id << 3 | 2, ...size]), bytes]);
  };
  const tensor = (dims, values) => field(5, Buffer.concat([
    Buffer.from([...dims.flatMap(d => [8, d]), 16, 1]), field(8, Buffer.from("w")),
    field(9, Buffer.from(new Float32Array(values).buffer)),
  ]));
  const blob = (at, halves) => {
    const header = Buffer.alloc(64);
    header.writeUInt32LE(0xdeadbeef, 0);
    header.writeUInt32LE(1, 4);
    header.writeBigUInt64LE(BigInt(halves.length * 2), 8);
    header.writeBigUInt64LE(BigInt(at + 64), 16);
    const data = Buffer.alloc(64);
    halves.forEach((h, i) => data.writeUInt16LE(h, i * 2));
    return Buffer.concat([header, data]);
  };
  const start = Buffer.alloc(64);
  start.writeUInt32LE(2, 0);
  // 1 2 3 and, in two rows, 1 2 3 / 4 5 6.
  const weights = Buffer.concat([start, blob(64, [0x3c00, 0x4000, 0x4200]),
    blob(192, [0x3c00, 0x4000, 0x4200, 0x4400, 0x4500, 0x4600])]);
  const onnx = Buffer.concat([Buffer.from([8, 9]), field(7, Buffer.concat([
    tensor([3], [1, 2, 3]), tensor([constant], Array(constant).fill(0.1)), tensor([3, 2], [1, 4, 2, 5, 3, 6]),
  ])), field(8, Buffer.from("end"))]);
  return { onnx, weights };
}

test("packing finds straight and turned weights, and rebuilding restores the exact file", async () => {
  const { onnx, weights } = fixture();
  const packed = packClarity(onnx, weights);
  assert.deepEqual(packed.tensors.map(t => t.slice(1)), [[128, 3], [256, 2, 3]]);
  assert.equal(packed.sha256, sha256(onnx));
  assert.deepEqual(JSON.parse(format(packed)), packed);
  assert.ok(onnx.equals(await rebuildClarity(weights, packed)));
  // A weight that is not in the publisher's file must never land in Git.
  const extra = fixture({ constant: 17 });
  assert.throws(() => packClarity(extra.onnx, extra.weights), /missing from weight\.bin/);
});

test("one download, a saved copy of the original, and progress that only rises", async t => {
  const { saved, opened } = storage(t);
  await standIn(t);
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    requests.push(url);
    assert.equal(options.credentials, "omit");
    return new Response(body());
  });
  const seen = [];
  const first = await loadClarity(undefined, f => seen.push(f));
  assert.ok(first instanceof Uint8Array);
  assert.equal(first.length, graph.bytes);
  assert.deepEqual([seen[0], seen.at(-1)], [0, 1]);
  assert.ok(seen.length > 5 && seen.every((f, i) => !i || f > seen[i - 1]));
  assert.deepEqual([...saved.keys()], [CLARITY_URL]);
  assert.ok(opened.every(bucket => bucket === CLARITY_CACHE) && CLARITY_CACHE === "td-edit-video-v1");
  assert.equal((await saved.get(CLARITY_URL).clone().arrayBuffer()).byteLength, file.bytes);
  await loadClarity();
  assert.deepEqual(requests, [CLARITY_URL]);
});

test("damaged, short and refused downloads fail with a reason and save nothing", async t => {
  const { saved } = storage(t);
  await standIn(t);
  let answer;
  const fetched = t.mock.method(globalThis, "fetch", async () => answer());
  for (const [reply, code, tries] of [
    [() => new Response(body(file.bytes, 1)), "hash_mismatch", 2], // Right size, wrong bytes.
    [() => new Response(body(1000)), "truncated", 5],
    [() => new Response(body(file.bytes + 1)), "size_mismatch", 2],
    [() => new Response("", { status: 503 }), "fetch_failed", 5],
    [() => new Response("", { status: 404 }), "fetch_failed", 1],
  ]) {
    answer = reply;
    const before = fetched.mock.callCount(), { error } = await clock(t, () => loadClarity());
    assert.equal(error?.code, code);
    assert.ok(/download/.test(error.message) && !/http[s]?:|weight/.test(error.message), error.message);
    assert.equal(fetched.mock.callCount() - before, tries, code);
  }
  assert.equal(saved.size, 0);
  replace(t, globalThis, "crypto", { value: {} });
  const before = fetched.mock.callCount();
  await assert.rejects(loadClarity(), { code: "not_supported" });
  assert.equal(fetched.mock.callCount(), before);
});

test("cancelling stops before, during and after the download", async t => {
  const { saved } = storage(t);
  const reason = new DOMException("Stopped", "AbortError");
  const fetched = t.mock.method(globalThis, "fetch", async (_, { signal }) => new Response(new ReadableStream({
    start(stream) {
      stream.enqueue(new Uint8Array(1 << 20));
      signal.addEventListener("abort", () => stream.error(signal.reason));
    },
  })));
  await assert.rejects(loadClarity(AbortSignal.abort(reason)), reason);
  assert.equal(fetched.mock.callCount(), 0);

  const during = new AbortController();
  await assert.rejects(loadClarity(during.signal, f => { if (f > 0) during.abort(reason); }), reason);
  assert.equal(fetched.mock.callCount(), 1);
  assert.equal(saved.size, 0);

  await standIn(t);
  fetched.mock.mockImplementation(async () => new Response(body()));
  const after = new AbortController();
  await assert.rejects(loadClarity(after.signal, f => { if (f > 0.9) after.abort(reason); }), reason);
});

test("a silent connection times out", async t => {
  storage(t);
  const fetched = t.mock.method(globalThis, "fetch", (_, { signal }) => new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason));
  }));
  const { error, waited } = await clock(t, () => loadClarity());
  assert.equal(error.code, "timeout");
  assert.equal(fetched.mock.callCount(), 5);
  assert.ok(waited >= 77500 && waited < 80000, "waited " + waited);
});

test("a dropped download survives a short outage and keeps its checked part", async t => {
  const { saved } = storage(t);
  await standIn(t);
  let now = 0;
  const asked = [];
  t.mock.method(globalThis, "fetch", async (_, { headers }) => {
    asked.push(headers?.Range);
    // The first answer ends early, in the second block. The host is back after 3 seconds.
    if (asked.length === 1) return new Response(body(BLOCK + 500));
    if (now < 3000) throw new TypeError("Failed to fetch");
    return new Response(body(file.bytes - BLOCK), { status: 206 });
  });
  // Graph decompression runs on the real thread pool. Let its response
  // finish before advancing the simulated network clock again.
  const buffers = t.mock.method(Response.prototype, "arrayBuffer");
  let read = 0;
  const { value, error } = await clock(t, () => loadClarity(), async time => {
    now = time;
    while (read < buffers.mock.callCount()) await buffers.mock.calls[read++].result;
  });
  assert.ifError(error);
  assert.equal(sha256(value), graph.sha256);
  assert.deepEqual(asked, [undefined, ...Array(3).fill(`bytes=${BLOCK}-`)]);
  assert.deepEqual([...saved.keys()], [CLARITY_URL]);
});

// The published weights are never in Git. Fetch them once with:
//   npm run add-model -- <repo> --revision <commit> --files <path> --dry-run
const real = process.env.CLARITY_WEIGHTS
  || fileURLToPath(new URL(`../dist/model-onboard/${name}/files/${path}`, import.meta.url));
test("the published weights rebuild the exact ONNX file", { skip: !existsSync(real) && "needs published Clarity weights; set CLARITY_WEIGHTS or run npm run models -- --cache" }, async t => {
  storage(t);
  const weights = await readFile(real);
  t.mock.method(globalThis, "fetch", async () => new Response(weights));
  assert.equal(sha256(await loadClarity()), graph.sha256);
});
