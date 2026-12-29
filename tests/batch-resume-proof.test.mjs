import assert from "node:assert/strict";
import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkTile, checkUpscale, fingerprint, marker, reconcile, tile } from "../scripts/proof/batch-resume.mjs";

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "batch-proof-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return join(dir, "result.png");
}

test("the cutout check rejects an opaque original and a different source's color", async t => {
  const path = await fixture(t);
  await writeFile(path, await tile(12));
  await assert.rejects(checkTile(path, 12), assert.AssertionError);
  const pixels = Buffer.alloc(16 * 16 * 4);
  for (let y = 2; y < 14; y++) for (let x = 2; x < 14; x++) {
    pixels.set([12, 80, 140, 255], (16 * y + x) * 4);
  }
  const sharp = createRequire(new URL("../packages/tooldrawer/package.json", import.meta.url))("sharp");
  await sharp(pixels, { raw: { width: 16, height: 16, channels: 4 } }).png().toFile(path);
  await checkTile(path, 12);
  await assert.rejects(checkTile(path, 13), assert.AssertionError);
});

test("upscale verification rejects a plain resize and a swapped marker", async t => {
  const path = await fixture(t);
  const sharp = createRequire(new URL("../packages/tooldrawer/package.json", import.meta.url))("sharp");
  const { enlargeBase } = await import("../packages/tooldrawer/src/tools/upscale.mjs");
  const rgb = await sharp(await marker(9)).ensureAlpha().raw().toBuffer();
  const base = await enlargeBase({ rgb, width: 32, height: 24 });
  const save = () => sharp(base, { raw: { width: 128, height: 96, channels: 4 } }).png().toFile(path);
  await save();
  await assert.rejects(checkUpscale(path, 9), /bicubic/);
  // Simulate a detail change without loading a model in the unit test.
  for (let i = 0; i < base.length; i += 4) base[i] ^= 2;
  await save();
  await checkUpscale(path, 9);
  await assert.rejects(checkUpscale(path, 3), assert.AssertionError);
});

test("matching hashes cannot hide a replacement of a skipped file", async t => {
  const path = await fixture(t);
  await writeFile(path, "unchanged");
  const before = await fingerprint(path);
  const items = [{ inputPath: "a", status: "succeeded", skipped: true, reason: "already_done",
    outputs: [{ tool: "cutout", ...before }] }];
  reconcile(items, { a: before }, { a: before });
  await rename(path, path + ".old");
  await writeFile(path, "unchanged");
  const after = await fingerprint(path);
  assert.equal(after.sha256, before.sha256);
  assert.throws(() => reconcile(items, { a: after }, { a: before }), assert.AssertionError);
});

test("receipts must account for the exact failure, skips and exported bytes", () => {
  const file = { path: "out.png", bytes: 42, sha256: "a".repeat(64) };
  const failure = { input: "b", reason: "corrupt_input" };
  const ok = { inputPath: "a", status: "succeeded", skipped: false, reason: "ok", outputs: [{ tool: "cutout", ...file }] };
  const failed = { inputPath: "b", status: "failed", skipped: false, reason: failure.reason, outputs: [] };
  const verify = items => reconcile(items, { a: file }, {}, failure);
  verify([ok, failed]);
  for (const items of [
    [ok], [ok, ok], [ok, { ...failed, reason: "output_conflict" }],
    [{ ...ok, skipped: true }, failed],
    [{ ...ok, outputs: [{ ...ok.outputs[0], sha256: "b".repeat(64) }] }, failed],
  ]) assert.throws(() => verify(items), assert.AssertionError);
});
