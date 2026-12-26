import test from "node:test";
import assert from "node:assert/strict";
import { formats } from "../../src/tools/image-composition.js";
import { extend } from "./outpaint.mjs";

function solid(width, height, value = 255) {
  return { width, height, data: new Uint8Array(width * height * 4).fill(value) };
}
const square = { width: 512, height: 512 };

test("all six panel formats center an odd crop with exact mask coverage", () => {
  assert.deepEqual(formats.map(([w, h]) => [w, h]), [
    [512, 512], [1024, 1024], [1024, 768], [768, 1024], [1024, 576], [576, 1024],
  ]);
  for (const [width, height] of formats) {
    const plan = extend(solid(511, 509), { width, height });
    assert.equal(plan.x, (width - 512) / 2);
    assert.equal(plan.y, (height - 510) / 2);
    assert.equal(plan.mask.length, width * height);
    assert.equal(plan.mask.reduce((a, b) => a + b, 0), 255 * (width * height - 511 * 509));
    assert.equal(plan.mask.indexOf(0), plan.y * width + plan.x);
    assert.equal(plan.mask.lastIndexOf(0), (plan.y + 508) * width + plan.x + 510);
  }
});

test("source survives transferred buffers, transparency, candidate edits and retries", () => {
  const source = solid(2, 2);
  source.data.set([11, 22, 33, 0, 90, 1, 3, 127, 4, 5, 6, 255, 7, 8, 9, 255]);
  const expected = source.data.slice();
  const { reference, mask, composite } = extend(source, { ...square, x: 0, y: 510 });
  const start = 510 * 512;
  assert.deepEqual([...mask.slice(start, start + 3)], [0, 0, 255]);
  assert.deepEqual([...reference.slice(start * 4, start * 4 + 8)], [...expected.slice(0, 8)]);
  structuredClone([reference, mask], { transfer: [reference.buffer, mask.buffer] });
  source.data.fill(0);
  const candidate = solid(512, 512);
  const result = composite(candidate);
  assert.deepEqual(Object.keys(result.seams).sort(), ["right", "top"]);
  assert.equal(result.seams.top.peak, 255);
  for (let i = 0; i < 2; i++) {
    const offset = (start + i * 512) * 4;
    assert.deepEqual([...result.data.slice(offset, offset + 8)], [...expected.slice(i * 8, i * 8 + 8)]);
    assert.equal(result.data[offset + 8], 255);
  }
  assert.ok(candidate.data.every(n => n === 255));
  result.data.fill(0);
  assert.equal(composite(candidate).data[start * 4], 11);
});

test("each seam localizes a single bad pixel and ignores flush edges", () => {
  const { composite } = extend(solid(100, 60), { ...square, x: 12, y: 19 });
  const candidate = solid(512, 512);
  for (const edge of Object.values(composite(candidate).seams)) assert.equal(edge.peak, 0);
  for (const [x, y] of [[11, 26], [112, 26], [19, 18], [19, 79]])
    candidate.data[4 * (y * 512 + x) + 2] = 0;
  const { seams } = composite(candidate);
  for (const [side, count] of Object.entries({ left: 60, right: 60, top: 100, bottom: 100 }))
    assert.deepEqual(seams[side], { count, mean: 255 / count, peak: 255, peakOffset: 7, nearbyPeak: 0, nearbyOffset: 0 });
  const single = extend(solid(511, 512), square);
  assert.deepEqual(Object.keys(single.composite(candidate).seams), ["right"]);
});

test("reject crop, invalid placement, malformed buffers, unsupported shape and missing fill", () => {
  const source = solid(400, 300);
  for (const extra of [{ x: -1 }, { x: 113 }, { y: 213 }, { y: 0.5 }])
    assert.throws(() => extend(source, { ...square, ...extra }), /fit/);
  assert.throws(() => extend(source, { width: 768, height: 768 }), /supported/);
  assert.throws(() => extend(solid(513, 1), square), /fit/);
  assert.throws(() => extend(solid(512, 512), square), /larger/);
  assert.throws(() => extend(solid(0, 1), square), /RGBA/);
  const { composite } = extend(source, square);
  assert.throws(() => composite(solid(256, 1024)), /match/);
  assert.throws(() => composite({ ...square, data: source.data }), /RGBA/);
  const candidate = solid(512, 512);
  candidate.data[3] = 0;
  assert.throws(() => composite(candidate), /unfilled/);
});

test("edge fill follows a gradient, including corners, without amplifying a local shadow", () => {
  const source = solid(384, 384);
  for (let y = 0; y < 384; y++) {
    for (let x = 0; x < 384; x++) {
      source.data.set([60 + (x >> 2), 180 - (y >> 2), 130, 255], (y * 384 + x) * 4);
    }
  }
  source.data[4 * (384 * 10 + 64)] -= 10;
  const plan = extend(source, square);
  const { data } = plan.fillEdges();
  const pixel = (x, y) => [...data.subarray(4 * (y * 512 + x), 4 * (y * 512 + x + 1))];
  assert.deepEqual(pixel(0, 0), [44, 196, 130, 255]);
  assert.deepEqual(pixel(511, 511), [171, 69, 130, 255]);
  assert.deepEqual(pixel(0, 74), pixel(0, 75));
  assert.deepEqual(pixel(128, 74), [66, 178, 130, 255]);
  assert.deepEqual(plan.fillEdges().data, data);
});

test("nearby contrast catches a diagonal that becomes flat despite a zero seam jump", () => {
  const source = solid(400, 512);
  for (let x = 0; x < 400; x++) {
    for (let y = 10 + x; y < 512; y++) source.data[(y * 400 + x) * 4] = 0;
  }
  const { seams } = extend(source, square).fillEdges();
  assert.equal(seams.left.peak, 0);
  assert.equal(seams.left.nearbyPeak, 255);
  assert.equal(seams.left.nearbyOffset, 10);
  assert.equal(seams.right.nearbyPeak, 255);
  assert.equal(seams.right.nearbyOffset, 401);
});

test("only exposed edges require opacity and a one-pixel input fills every corner", () => {
  const source = solid(511, 512);
  source.data[3] = 0;
  assert.equal(extend(source, square).fillEdges().data[3], 0);
  assert.throws(() => extend(source, { ...square, x: 1 }).fillEdges(), /opaque edge/);
  const single = extend(solid(1, 1), square).fillEdges();
  assert.ok(single.data.every(n => n === 255));
});
