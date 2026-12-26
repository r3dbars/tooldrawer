import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { encodePng, parsePng } from "../../scripts/fixtures/encoders.mjs";
import { compactWorker } from "../../scripts/flux-compact-worker.mjs";
import { fluxCompact } from "../../src/tools/flux-compact.js";
import { instrument } from "./worker.mjs";

const source = readFileSync(new URL("../../public/flux/engine.js", import.meta.url), "utf8");
const raw = Buffer.from("{}");
for (const pack of Object.values(fluxCompact)) {
  test(pack.id + " local engine accepts the hook without changing kernel or read counts", () => {
    const script = compactWorker(pack, raw, createHash("sha256").update(raw).digest("hex"));
    const candidate = instrument(script);
    new Function(candidate);
    assert.match(candidate, /await generate\(prompt, model, a, grid, limit, picture,/);
    for (const call of ["await read(", "await decode(", "dispatchWorkgroups("])
      assert.equal(candidate.split(call).length, script.split(call).length);
  });
}

// Retain the real cold call, initial noise, schedule, main(), draw() and terminal
// handling. Replace storage and GPU functions with tiny CPU arithmetic. The
// decoder depends on the final state so changing that state changes the PNG.
async function render(script, preview) {
  const prepare = script.indexOf("  const root = await navigator.storage");
  const call = script.indexOf("  await generate(prompt, files");
  const end = script.indexOf("  if (resident) resident.inventory", call);
  const generate = script.indexOf("async function generate(input");
  const gpu = script.indexOf("  const T = 512,", generate);
  const draw = script.indexOf("  async function draw(z)", gpu);
  assert.ok(0 < prepare && prepare < call && call < end && end < generate && generate < gpu && gpu < draw);
  const code = script.slice(0, prepare) + "const files = {}, a = {}, limit = 0, picture = null;\n" +
    script.slice(call, end) + "}\n" + script.slice(generate, gpu) + script.slice(draw);
  let time = 0;
  const frames = [], work = { reads: 0, steps: 0, decodes: 0 };
  const noop = () => {};
  const context = {
    Float32Array, Uint8ClampedArray,
    crypto: { getRandomValues: a => a.fill(42) },
    performance: { now: () => time },
    clear: noop, release: noop, textEncoder: noop, flush: noop, load: noop,
    temps: [], retain: false, reused: false, positions: null, referenceTokens: null, session: {},
    put: values => values,
    read(values) { work.reads++; return values.slice(); },
    flux(z) {
      work.steps++;
      return z.map((v, i) => v * .5 + Math.sin(i * .05) * .1);
    },
    op(n, [z, v], body) {
      const delta = Number(body.match(/\*\(([^)]+)\)$/)[1]);
      return z.map((value, i) => value + delta * v[i]);
    },
    decode(z) {
      work.decodes++;
      const pixels = new Float32Array(512 * 512 * 3);
      for (let i = 0; i < pixels.length; i++) {
        const x = Math.floor(i / 24) % 64, y = Math.floor(i / (512 * 24));
        const token = (y >> 1) * 32 + (x >> 1);
        pixels[i] = z[token * 128 + (i % 3) * 4 + (y % 2) * 2 + x % 2] * .5;
      }
      return pixels;
    },
    postMessage(data, transfer) {
      if (data.status) time += 300;
      else if (data.blob) context.png = data.blob;
      else frames.push(structuredClone(data, { transfer }));
    },
    OffscreenCanvas: class {
      getContext() {
        return {
          createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
          putImageData: image => { this.pixels = image.data; },
        };
      }
      convertToBlob() { return encodePng(512, 512, this.pixels); }
    },
  };
  context.self = context;
  vm.runInNewContext(code, context);
  await context.prepare({ action: "generate", prompt: "Blue kite", delivery: "local",
    retain: false, allowDownload: false, preview });
  return { frames, work, png: context.png };
}

test("fixed-noise CPU loop produces distinct real step estimates and identical final PNG pixels", async t => {
  const candidate = instrument(source);
  const baseline = await render(source);
  const fit = await render(candidate, { calibrate: true, job: 1 });
  assert.equal(fit.frames[0].type, "flux-calibration");
  const options = { enabled: true, projection: fit.frames[0].projection, job: 2 };
  const result = await render(candidate, options);
  assert.deepEqual(result.frames.map(f => f.step), [2, 3]);
  assert.notDeepEqual(result.frames[0].rgba, result.frames[1].rgba);
  assert.deepEqual(result.work, { reads: 5, steps: 4, decodes: 1 });
  assert.deepEqual(result.work, baseline.work);
  const original = parsePng(baseline.png);
  assert.equal(original.width, 512);
  assert.equal(original.height, 512);
  assert.ok(original.pixels.some(byte => byte !== 255 && byte !== 0));
  for (const run of [fit, result]) {
    assert.deepEqual(parsePng(run.png).pixels, original.pixels);
    assert.deepEqual(run.png, baseline.png);
  }
  t.diagnostic(JSON.stringify({ ...result.work, pngBytes: result.png.length,
    pngSha256: createHash("sha256").update(result.png).digest("hex") }));
});

test("only an eligible local, single-use generation receives preview options", async () => {
  const script = instrument(source);
  const call = script.slice(script.indexOf("  await generate(prompt, files"), script.indexOf("  if (resident) resident.inventory"));
  let received;
  const invoke = new Function("generate", "request", `
    const { prompt, allowDownload, reference } = request;
    const files = {}, a = {}, grid = {}, limit = 0, picture = null;
    return (async () => { ${call} })();
  `);
  const request = { delivery: "local", retain: false, allowDownload: false, preview: { job: 3 } };
  for (const skip of [{}, { delivery: "direct" }, { allowDownload: true }, { reference: {} }, { retain: true }]) {
    await invoke((...args) => { received = args[6]; }, { ...request, ...skip });
    assert.equal(received, Object.keys(skip).length ? undefined : request.preview);
  }
});
