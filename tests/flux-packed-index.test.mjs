import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { block, pack, unpack } from "../prototypes/flux-transport/codec.mjs";
import { packedIndex } from "../scripts/flux-packed-index.mjs";

const hash = (data, encoding = "hex") => createHash("sha256").update(data).digest(encoding);
function pin(data) {
  const parts = [];
  for (let i = 0; i < data.length; i += block) parts.push(hash(data.subarray(i, i + block), "base64"));
  return { bytes: data.length, sha256: hash(data), parts };
}

async function fixture(t, files) {
  const root = await mkdtemp(join(tmpdir(), "flux-index-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const pins = { revision: "synthetic", files: {} };
  for (const [name, data] of Object.entries(files)) {
    await writeFile(join(root, name), data);
    pins.files[name] = pin(data);
  }
  return { root, pins };
}

test("packed ranges recover exact blocks independently, including literal tail and raw tokenizer", async t => {
  const weights = Buffer.alloc(block + 3, 63);
  weights.set([0, 255, 7], block);
  const files = { "model.safetensors": weights, "tokenizer.json": Buffer.from('{"tokens":[]}') };
  const { root, pins } = await fixture(t, files);
  const index = await packedIndex(root, pins);
  assert.equal(index.revision, pins.revision);
  assert.equal(index.blockBytes, block);
  assert.deepEqual(Object.keys(index.files), Object.keys(files));
  assert.deepEqual(await readdir(root).then(names => names.sort()), Object.keys(files));
  for (const [name, data] of Object.entries(files)) {
    assert.ok(data.equals(await readFile(join(root, name))));
    const file = index.files[name], split = data === weights;
    const payload = split ? Buffer.concat([pack(data.subarray(0, block)), pack(data.subarray(block))]) : data;
    assert.equal(file.codec, split ? "split-gzip-v1" : "raw");
    assert.equal(file.bytes, payload.length);
    assert.equal(file.sha256, hash(payload));
    assert.equal(file.decodedBytes, data.length);
    assert.equal(file.decodedSha256, hash(data));
    assert.equal(file.frames.length, split ? 2 : 1);
    let end = 0;
    for (const [i, frame] of file.frames.entries()) {
      assert.equal(frame.offset, end);
      end += frame.bytes;
      const range = payload.subarray(frame.offset, end);
      assert.equal(hash(range, "base64"), frame.sha256);
      assert.equal(frame.decodedOffset, i * block);
      assert.equal(frame.decodedSha256, pins.files[name].parts[i]);
      if (split) assert.equal(range[0], i === 0 ? 1 : 0);
      const decoded = split ? unpack(range, frame.decodedBytes, frame.decodedSha256) : range;
      assert.equal(decoded.length, frame.decodedBytes);
      assert.ok(decoded.equals(data.subarray(i * block, (i + 1) * block)));
    }
    assert.equal(end, payload.length);
  }
});

test("rejects damaged late blocks, raw pins, file hashes, inconsistent counts and sizes", async t => {
  const { root, pins } = await fixture(t, {
    "model.safetensors": Buffer.alloc(block + 1), "tokenizer.json": Buffer.from("[]"),
  });
  async function reject(name, change, reason) {
    const changed = structuredClone(pins);
    change(changed.files[name]);
    await assert.rejects(packedIndex(root, changed), reason);
  }
  const model = "model.safetensors";
  await reject(model, file => file.bytes++, /size/);
  await reject(model, file => file.parts.pop(), /layout/);
  await reject(model, file => { file.sha256 = "bad"; }, /file hash/);
  await reject("tokenizer.json", file => { file.parts[0] = "bad"; }, /Invalid decoded block/);
  const damaged = Buffer.alloc(block + 1);
  damaged[block] = 1;
  await writeFile(join(root, model), damaged);
  await assert.rejects(packedIndex(root, pins), /Decoded block failed/);
  await writeFile(join(root, model), damaged.subarray(0, block));
  await assert.rejects(packedIndex(root, pins), /size/);
});

test("CLI requires explicit input and emits no partial index on failure", async t => {
  const { root } = await fixture(t, {});
  const run = (...args) => spawnSync(process.execPath, ["scripts/flux-packed-index.mjs", ...args], { encoding: "utf8" });
  const help = run("--help");
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--snapshot/);
  for (const [status, ...args] of [[2], [2, "--snap", root], [1, "--snapshot", root]]) {
    const result = run(...args);
    assert.equal(result.status, status);
    assert.equal(result.stdout, "");
  }
});
