import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { block, digest, unpack } from "../prototypes/flux-transport/codec.mjs";
import { packedPart } from "../scripts/flux-packed-source.mjs";

async function fixture(t, raw) {
  const directory = await mkdtemp(join(tmpdir(), "flux-packed-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const sha256 = createHash("sha256").update(raw).digest("hex");
  const parts = [];
  for (let at = 0; at < raw.length; at += block) parts.push(digest(raw.subarray(at, at + block)));
  const path = join(directory, sha256);
  await writeFile(path, raw);
  return { directory, path, pin: { bytes: raw.length, sha256, parts } };
}

test("packed source restores a full split block and an odd literal tail byte for byte", async t => {
  const raw = Buffer.concat([Buffer.alloc(block, 37), Buffer.of(0, 255, 17)]);
  const { directory, path, pin } = await fixture(t, raw);
  const first = await packedPart(pin, { index: 0, start: 0, size: block }, directory);
  const last = await packedPart(pin, { index: 1, start: block, size: 3 }, directory);
  assert.ok(first instanceof Uint8Array && first.length < block);
  assert.equal(first[0], 1);
  assert.equal(last[0], 0);
  assert.deepEqual(unpack(first, block, pin.parts[0]), raw.subarray(0, block));
  assert.deepEqual(unpack(last, 3, pin.parts[1]), raw.subarray(block));
  assert.deepEqual(await readFile(path), raw);
});

test("a corrupt block fails verification before the next queued read starts", async t => {
  const raw = Buffer.from("synthetic weights");
  const { directory, path, pin } = await fixture(t, raw);
  const part = { index: 0, start: 0, size: raw.length };
  const order = [];
  const bad = { ...pin, get parts() {
    order.push("verify");
    return [digest(Buffer.of(0))];
  } };
  const good = { ...pin, get sha256() {
    order.push("open");
    return pin.sha256;
  } };
  const failed = assert.rejects(packedPart(bad, part, directory), /Invalid cached model block/);
  const next = packedPart(good, part, directory);
  await failed;
  const frame = await next;
  assert.equal(order[0], "verify");
  assert.ok(order.includes("open"));
  assert.deepEqual(unpack(frame, raw.length, pin.parts[0]), raw);
  await writeFile(path, Buffer.alloc(raw.length));
  await assert.rejects(packedPart(pin, part, directory), /Invalid cached model block/);
  assert.deepEqual(await readFile(path), Buffer.alloc(raw.length));
});

test("reject misaligned, oversize and out-of-file requests before cache access", async t => {
  const { directory, pin } = await fixture(t, Buffer.of(1, 2, 3));
  const part = { index: 0, start: 0, size: 3 };
  for (const change of [{ index: -1, start: -block, size: block }, { index: 0.5 },
    { start: 1 }, { size: 2 }, { size: block + 1 }, { index: 1, start: block, size: 3 - block }])
    await assert.rejects(packedPart(pin, { ...part, ...change }, directory), /Invalid packed model range/);
});
