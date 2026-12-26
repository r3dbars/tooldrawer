import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { encodePng, parsePng } from "../../scripts/fixtures/encoders.mjs";
import { damage, scan } from "./fixtures.mjs";
import { restore } from "./restore.mjs";
import { restoreFile } from "./run.mjs";
import { median, score } from "./score.mjs";

function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), "photo-trial-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

for (const name of ["text", "daisy"]) {
  test(`${name}: saved copy improves on damaged scan and whole-image median`, t => {
    const ref = scan(name), { width, height } = ref;
    const sample = damage(ref);
    const dir = folder(t), input = join(dir, "input.png"), output = join(dir, "output.png");
    const bytes = encodePng(width, height, sample.damaged);
    writeFileSync(input, bytes);
    const receipt = restoreFile(input, output);
    const copy = parsePng(readFileSync(output));
    assert.deepEqual([copy.width, copy.height, copy.channels], [width, height, 4]);
    assert.deepEqual(readFileSync(input), bytes);
    assert.deepEqual(copy.pixels, restore({ width, height, rgba: sample.damaged }).rgba);
    assert.throws(() => restoreFile(input, output), { code: "EEXIST" });
    assert.throws(() => restoreFile(input, input), { code: "EEXIST" });

    const before = score(ref, sample, sample.damaged);
    const baseline = score(ref, sample, median({ width, height, rgba: sample.damaged }));
    const after = score(ref, sample, copy.pixels);
    t.diagnostic(JSON.stringify({ before, baseline, after }));
    assert.ok(after.lumaDb > before.lumaDb + 7);
    assert.ok(after.lumaDb > baseline.lumaDb + 1);
    assert.ok(after.damageMae < before.damageMae * 0.2);
    assert.ok(after.dust.improved > after.dust.pixels / 2);
    assert.ok(after.scratches.improved > after.scratches.pixels / 2);
    assert.ok(after.collateral / after.intact < 0.0001);
    assert.equal(after.worsened, 0);
    assert.equal(receipt.changed, after.dust.improved + after.scratches.improved + after.collateral);
    assert.ok(restore(ref).changed <= (name === "text" ? 0 : 4));
  });
}

test("preserves a thin ink line, saturated color and the outer edge while repairing a speck", () => {
  const rgba = new Uint8ClampedArray(9 * 9 * 4).fill(255);
  const dot = (x, y, rgb) => rgba.set(rgb, 4 * (y * 9 + x));
  for (let y = 1; y < 8; y++) dot(2, y, [0, 0, 0]);
  dot(5, 1, [210, 20, 10]);
  dot(8, 7, [10, 10, 10]);
  const ref = new Uint8Array(rgba);
  dot(5, 5, [4, 4, 4]);
  const result = restore({ width: 9, height: 9, rgba });
  assert.deepEqual(result.rgba, ref);
  assert.equal(result.changed, 1);
  assert.equal(rgba[4 * 50], 4);
});

test("score distinguishes lost detail, a worse repair, and an unchanged mark", () => {
  const rgba = new Uint8Array(12).fill(50), damaged = rgba.slice(), output = rgba.slice();
  damaged[0] = 10;
  damaged[4] = 10;
  output[0] = 0;
  output[4] = 10;
  output[8] = 0;
  const result = score({ width: 3, height: 1, rgba }, { damaged, mask: [1, 2, 0] }, output);
  assert.equal(result.damageMae, 15);
  assert.equal(result.worsened, 1);
  assert.equal(result.dust.improved + result.scratches.improved, 0);
  assert.equal(result.collateral, 1);
});

test("rejects oversized, truncated, transparent and malformed inputs before saving", t => {
  const dir = folder(t), input = join(dir, "bad.png"), output = join(dir, "output.png");
  const png = encodePng(4, 4, new Uint8Array(64));
  const oversized = Buffer.from(png);
  oversized.writeUInt32BE(4097, 16);
  for (const [data, error] of [[oversized, /4 MP/], [png.subarray(0, 45), /PNG/], [png, /opaque/]]) {
    writeFileSync(input, data);
    assert.throws(() => restoreFile(input, output), error);
    assert.throws(() => readFileSync(output), { code: "ENOENT" });
  }
  assert.throws(() => restore({ width: 5, height: 4, rgba: new Uint8Array(64) }), /RGBA/);
});
