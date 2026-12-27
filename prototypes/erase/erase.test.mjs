import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodePng, parsePng } from "../../scripts/fixtures/encoders.mjs";
import { erase } from "./erase.mjs";
import { run } from "./run.mjs";

function image(width, height, pixel) {
  const data = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i++) data.set(pixel(i % width, Math.floor(i / width)), i * 4);
  return { width, height, data };
}

test("fill crosses a shelf without smearing it and ignores the covered object", () => {
  const clean = image(11, 7, (x, y) => [x * 8, y < 4 ? 230 : 100, 17, 255]);
  const photo = { ...clean, data: Buffer.from(clean.data) };
  const mask = new Uint8Array(77);
  for (let y = 1; y <= 5; y++) {
    for (let x = 3; x <= 7; x++) {
      const i = 11 * y + x;
      photo.data.set([255, 0, 0, 255], i * 4);
      mask[i] = 255;
    }
  }
  const result = erase(photo, mask);
  assert.equal(result.changed, 25);
  assert.equal(result.method, "cpu-interpolation");
  assert.deepEqual(result.data, new Uint8Array(clean.data));
  assert.equal(photo.data[4 * 14], 255);
});

test("single taps at all four corners, a full row and a full column never wrap", () => {
  for (const [width, height, picks] of [[5, 3, [0, 4, 10, 14]], [1, 4, [0, 3]], [4, 1, [0, 3]],
    [4, 3, [4, 5, 6, 7]], [4, 3, [2, 6, 10]]]) {
    const mask = new Uint8Array(width * height);
    for (const i of picks) mask[i] = 255;
    const photo = image(width, height, (x, y) => mask[y * width + x] ? [255, 0, 0, 255] : [7, 8, 9, 255]);
    const result = erase(photo, mask);
    assert.equal(result.changed, picks.length);
    assert.deepEqual(result.data, new Uint8Array(image(width, height, () => [7, 8, 9, 255]).data));
  }
  const photo = image(3, 2, (x, y) => [y ? 110 : 90, 0, 0, 255]);
  photo.data[12] = 0;
  assert.equal(erase(photo, Uint8Array.of(0, 0, 0, 255, 0, 0)).data[12], 110);
});

test("a transparent neighbor contributes no hidden color and fill preserves partial alpha", () => {
  const photo = image(3, 1, x => [[255, 0, 0, 0], [0, 0, 0, 65], [8, 10, 12, 255]][x]);
  assert.deepEqual([...erase(photo, Uint8Array.of(0, 128, 0)).data],
    [255, 0, 0, 0, 4, 5, 6, 65, 8, 10, 12, 255]);
});

test("soft coverage and replacement opacity multiply once, alpha remains locked", () => {
  const photo = image(6, 1, x => [0, 255, 0, x === 4 ? 0 : 77]);
  const fill = image(6, 1, x => [255, 0, 255, [255, 255, 128, 0, 255, 255][x]]);
  const result = erase(photo, Uint8Array.of(0, 128, 128, 255, 255, 255), fill);
  assert.deepEqual([...result.data], [
    0, 255, 0, 77, 128, 127, 128, 77, 64, 191, 64, 77,
    0, 255, 0, 77, 0, 255, 0, 0, 255, 0, 255, 77,
  ]);
  assert.equal(result.selected, 5);
  assert.equal(result.changed, 3);
  assert.equal(result.inference, false);
});

test("a hostile full-frame replacement cannot cross disjoint marks or their holes", () => {
  const photo = image(17, 13, (x, y) => [x, y, 64, (x * y * 11) % 256]);
  const original = Buffer.from(photo.data);
  const mask = Uint8Array.from({ length: 17 * 13 }, (_, i) => i % 3 ? 0 : 255);
  const fill = image(17, 13, () => [255, 128, 0, 255]);
  const { data } = erase(photo, mask, fill);
  for (let i = 0; i < mask.length; i++) {
    const p = 4 * i;
    for (let c = p; c < p + 4; c++) {
      const edited = mask[i] && original[p + 3] && c !== p + 3;
      assert.equal(data[c], edited ? fill.data[c] : original[c]);
    }
  }
  assert.deepEqual(photo.data, original);
});

test("reject an empty, hidden, unfillable or malformed selection and a shifted replacement", () => {
  const photo = image(2, 1, x => [1, 2, 3, x * 255]);
  assert.throws(() => erase(photo, Uint8Array.of(0, 0)), /visible area/);
  assert.throws(() => erase(photo, Uint8Array.of(255, 0)), /visible area/);
  assert.throws(() => erase(photo, Uint8Array.of(0, 255)), /background/);
  assert.throws(() => erase(photo, Uint8Array.of(255)), /coverage/);
  assert.throws(() => erase(photo, [0, 255]), /coverage/);
  assert.throws(() => erase({ ...photo, data: new Uint8Array(7) }, Uint8Array.of(0, 255)), /RGBA/);
  assert.throws(() => erase(photo, Uint8Array.of(0, 255), { ...photo, width: 1, height: 2 }), /RGBA/);
});

test("reopen exported RGBA, reuse it in a second edit and refuse overwrites or wrong masks", async t => {
  const dir = await mkdtemp(join(tmpdir(), "erase-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const [input, mask, out, next] = ["photo", "mask", "out", "next"].map(name => join(dir, name + ".png"));
  const photo = image(4, 1, x => [[77, 99, 88, 0], [140, 20, 60, 255], [0, 0, 0, 91], [100, 20, 60, 255]][x]);
  await writeFile(input, encodePng(4, 1, photo.data));
  await writeFile(mask, encodePng(4, 1, Uint8Array.of(0, 0, 255, 0), 0));
  assert.deepEqual(await run(input, mask, out), {
    output: out, width: 4, height: 1, selected: 1, changed: 1, method: "cpu-interpolation", inference: false,
  });
  const expected = new Uint8Array(photo.data);
  expected.set([120, 20, 60], 8);
  assert.deepEqual(parsePng(await readFile(out)).pixels, expected);
  await assert.rejects(run(input, mask, out), { code: "EEXIST" });
  const soft = image(4, 1, x => [255, 255, 255, x === 2 ? 128 : 0]);
  await writeFile(mask, encodePng(4, 1, soft.data));
  const fill = image(4, 1, () => [220, 20, 60, 255]);
  await writeFile(input, encodePng(4, 1, fill.data));
  assert.equal((await run(out, mask, next, input)).method, "composite");
  expected[8] = 170;
  assert.deepEqual(parsePng(await readFile(next)).pixels, expected);
  await writeFile(mask, encodePng(1, 4, soft.data));
  await assert.rejects(run(out, mask, next), /dimensions/);
  await assert.rejects(run(out, input, next), /grayscale/);
});

test("an edge mark prefers the closer of two one-sided samples", () => {
  const photo = image(4, 2, (x, y) => [y ? 10 : x * 60, 0, 0, 255]);
  const { data } = erase(photo, Uint8Array.of(255, 255, 255, 0, 0, 0, 0, 0));
  assert.equal(data[0], 10);
});
