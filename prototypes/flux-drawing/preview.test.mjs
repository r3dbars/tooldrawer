import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { calibrate } from "./calibrate.mjs";
import { createPreview, previewReceiver } from "./preview.mjs";
import { instrument } from "./worker.mjs";

const projection = new Float32Array(99);
projection[0] = projection[4] = projection[8] = 1;
const options = { enabled: true, job: 7, gridWidth: 2, gridHeight: 1, projection };
const a = new Float32Array(256);
const b = a.slice();
b.set([-.5, -.25, 0, .25]);
b[128] = .5;
function run(overrides = {}, after = () => {}) {
  const frames = [];
  let time = 0;
  const p = createPreview({ ...options, now: () => time,
    post: (data, transfer) => frames.push(structuredClone(data, { transfer })), ...overrides });
  p.sample(1, a, 1, .75);
  after(p);
  p.sample(2, b, .75, .375);
  time += 300;
  p.sample(3, b.slice(), .375, .25);
  p.sample(4, b, .25, 0);
  return frames;
}

test("Euler estimate, packed subpixel order, isolated transferable pixels and no final", () => {
  const frames = run();
  assert.deepEqual(frames.map(f => f.step), [2, 3]);
  const [f] = frames;
  assert.deepEqual(Object.keys(f).sort(), ["height","job","rgba","step","type","width"]);
  assert.deepEqual([f.width, f.height], [4, 2]);
  assert.deepEqual([...f.rgba.filter((_, i) => i % 4 === 0)], [0,64,255,128,128,191,128,128]);
  assert.equal(frames[1].rgba[0], 64);
  assert.equal(b.byteLength, 1024);
  assert.equal(b[0], -.5);
});

test("off by default, missing calibration, invalid samples and oversized grids fail closed", () => {
  for (const opts of [{enabled: undefined}, {enabled: 1}, {projection: new Float32Array(99)}, {projection: null}, {gridWidth: 65},
    {gridHeight: 2}, {projection: new Float32Array(99).fill(NaN)}])
    assert.deepEqual(run(opts), []);
  assert.deepEqual(run({}, p => p.sample(3, a, .5, .25)), []);
  assert.deepEqual(run({}, p => p.sample(2, a, .75, .5)), []);
  assert.deepEqual(run({}, p => p.sample(2, b, .6, .5)), []);
  assert.deepEqual(run({}, p => p.sample(2, b, .75, .75)), []);
  assert.deepEqual(run({}, p => p.sample(2, a.slice().fill(NaN), .75, .25)), []);
});

test("throttling, time budget, cancellation and post failure", () => {
  assert.equal(run({now: () => 0}).length, 1);
  let time = 0;
  assert.deepEqual(run({now: () => time += 13}), []);
  const controller = new AbortController();
  assert.deepEqual(run({signal: controller.signal}, () => controller.abort()), []);
  assert.deepEqual(run({}, p => p.close()), []);
  let calls = 0;
  run({post() { calls++; throw Error(); }});
  assert.equal(calls, 1);
});

test("receiver swallows stale, malformed and late frames and passes final PNG through", () => {
  const [first, second] = run();
  const controller = new AbortController();
  const painted = [];
  const receive = previewReceiver(7, f => painted.push(f.step), controller.signal);
  for (const data of [{...first, job: 6}, {...first, width: 5}, first, first])
    assert.equal(receive(data), true);
  controller.abort();
  assert.equal(receive(second), true);
  assert.equal(receive({blob: new Blob([], {type: "image/png"})}), false);
  assert.deepEqual(painted, [2]);
});

test("calibration learns a known channel and bias from paired numeric fixtures", () => {
  const rgb = new Float32Array(32 * 16 * 3);
  for (let i = 0; i < rgb.length; i += 3) {
    const x = (i / 3 % 32) >> 3, y = Math.floor(i / 96) >> 3;
    rgb[i] = b[(x >> 1) * 128 + y * 2 + x % 2] * .5 + .25;
  }
  const fit = calibrate(b, rgb, 2, 1);
  assert.ok(Math.abs(fit[0] - .5) < .01);
  assert.ok(Math.abs(fit[96] - .25) < .001);
  assert.throws(() => calibrate(a, rgb.fill(NaN), 2, 1));
});

test("classic worker compiles and retains the original draw and blob", () => {
  const source = readFileSync(new URL("../../public/flux/engine.js", import.meta.url), "utf8");
  const script = instrument(source);
  new Function(script);
  assert.match(script, /!reference && !picture \? request.preview/);
  assert.equal(script.split("await read(").length, source.split("await read(").length);
  assert.ok(script.includes(source.slice(source.indexOf("    return draw(z);"))));
  assert.throws(() => instrument(script));
});

test("1024 square overhead on numeric buffers, including transfer", t => {
  const input = new Float32Array(64 * 64 * 128).fill(.125);
  const next = input.slice();
  const times = [];
  let bytes = 0;
  for (let i = 0; i < 25; i++) {
    const p = createPreview({...options, gridWidth: 64, gridHeight: 64,
      post(data, transfer) { bytes += structuredClone(data, {transfer}).rgba.byteLength; }});
    p.sample(1, input, 1, .95);
    const start = performance.now();
    p.sample(2, next, .95, .88);
    times.push(performance.now() - start);
    p.close();
  }
  times.sort((a,b) => a-b);
  assert.ok(bytes <= 25 * 65536);
  t.diagnostic(JSON.stringify({frames: bytes / 65536, attempts: 25, medianMs: times[12], p95Ms: times[23]}));
});

test("maximum two 64 KiB frames, no latent transfer", () => {
  const input = new Float32Array(64 * 64 * 128);
  let time = 0;
  const sizes = [];
  const p = createPreview({...options, gridWidth: 64, gridHeight: 64, now: () => time,
    post(data, transfer) {
      assert.deepEqual(transfer, [data.rgba.buffer]);
      sizes.push(structuredClone(data, {transfer}).rgba.byteLength);
    }});
  for (let i = 1; i <= 4; i++) {
    p.sample(i, input.slice(), 1 - (i - 1) / 4, 1 - i / 4);
    time += 250;
  }
  assert.deepEqual(sizes, [65536, 65536]);
  assert.equal(input.byteLength, 2097152);
});
