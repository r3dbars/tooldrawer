// node tests/flux-attention-bench.mjs > attention.html
// Open that self-contained file in a WebGPU browser. No weights, server or UI build.
import { readFileSync } from "node:fs";
import { isMain, readArgs } from "../scripts/args.mjs";

const source = name => readFileSync(new URL("../public/flux/" + name, import.meta.url), "utf8");
const engine = source("engine.js") + "\n" + source("kernels.js");

// Use the actual nested functions without starting the worker or touching OPFS.
export function functions(...names) {
  return names.map(name => {
    const match = engine.match(new RegExp(`^  (?:async )?function ${name}\\([\\s\\S]*?^  }(?=\\n(?:\\n|  (?:async |function |const |return |let )))`, "m"));
    if (!match) throw Error(`Missing worker function ${name}`);
    return match[0];
  }).join("\n");
}

export function samples({ n, h, dim, valid, stress }) {
  let seed = 383;
  function tensor(heads) {
    return Float32Array.from({ length: n * heads * dim }, () => {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      return seed / 2 ** 31 - 1;
    });
  }
  const kv = valid ? 8 : h;
  const q = tensor(h), k = tensor(kv), v = tensor(kv);
  if (stress) {
    // Late maximum crossing a tile boundary, large negative scores on odd
    // queries, and a tempting but invalid suffix after the last text key.
    for (let r = 0; r < n * h; r++) q[r * dim] = r % 2 ? -64 : 64;
    for (let r = 0; r < n * kv; r++) {
      const t = Math.floor(r / kv);
      k[r * dim] = t >= (valid ?? n) ? 1000 : t >= 16 ? 40 : 20;
    }
  }
  return [q, k, v];
}

// Independent dense FP64 softmax, token-major tensors.
export function reference({ n, h, dim, valid }, [q, k, v]) {
  const kv = valid ? 8 : h;
  const result = new Float64Array(q.length);
  for (let r = 0; r < n * h; r++) {
    const head = Math.floor((r % h) * kv / h);
    const count = valid ? Math.min(valid, 1 + Math.floor(r / h)) : n;
    const weights = new Float64Array(count);
    for (let j = 0; j < count; j++) {
      const offset = (j * kv + head) * dim;
      for (let i = 0; i < dim; i++) weights[j] += q[r * dim + i] * k[offset + i];
      weights[j] /= Math.sqrt(dim);
    }
    const peak = Math.max(...weights);
    const exps = weights.map(x => Math.exp(x - peak));
    const sum = exps.reduce((a, b) => a + b);
    for (let j = 0; j < count; j++) {
      const offset = (j * kv + head) * dim;
      const w = exps[j] / sum;
      for (let i = 0; i < dim; i++) result[r * dim + i] += w * v[offset + i];
    }
  }
  return result;
}

export function errors(actual, expected) {
  if (actual.length !== expected.length) throw Error("Wrong output length");
  let maxAbs = 0, square = 0;
  for (let i = 0; i < actual.length; i++) {
    const diff = Math.abs(actual[i] - expected[i]);
    if (!Number.isFinite(diff)) throw Error(`Non-finite difference at ${i}`);
    maxAbs = Math.max(maxAbs, diff);
    square += diff * diff;
  }
  return { maxAbs, rms: Math.sqrt(square / actual.length) };
}

async function benchmark(setup, samples, reference, errors) {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: "high-performance" });
  if (!adapter || adapter.info?.isFallbackAdapter) throw Error("Hardware WebGPU required");
  const device = await adapter.requestDevice();
  const results = [];
  let failure;
  device.onuncapturederror = e => { failure = e.error; };
  device.lost.then(info => { failure = Error(info.message || "Device lost"); });
  try {
    for (const shape of [
      { n: 33, h: 3, dim: 128, stress: true },
      { n: 35, h: 32, dim: 128, valid: 19, stress: true },
      { n: 17, h: 32, dim: 128, valid: 1 },
      { n: 19, h: 1, dim: 512 },
      { n: 512, h: 32, dim: 128, valid: 47, timed: true },
      { n: 384, h: 24, dim: 128, timed: true },
      { n: 512, h: 1, dim: 512, timed: true },
    ]) {
      const inputs = samples(shape);
      const cpu = shape.timed ? null : reference(shape, inputs);
      const result = { shape, comparedTo: cpu ? "CPU FP64" : "original GPU" };
      let baseline;
      for (const variant of ["original", "tiled"]) {
        const self = { FLUX_ATTENTION: variant };
        const run = setup(device, self, shape, inputs);
        await device.queue.onSubmittedWorkDone();
        // One warm-up including pipeline creation, readback and validation.
        device.pushErrorScope("validation");
        const output = await run(true);
        const error = await device.popErrorScope();
        if (error || failure) throw error || failure;
        baseline ??= output;
        const comparison = errors(output, cpu ?? baseline);
        const ms = [];
        if (shape.timed) {
          for (let i = 0; i < 5; i++) ms.push(await run(false));
          if (failure) throw failure;
        }
        result[variant] = { ...comparison, ms, medianMs: ms.slice().sort((a, b) => a - b)[2] };
        run.close();
      }
      if (shape.timed) result.speedup = result.original.medianMs / result.tiled.medianMs;
      results.push(result);
      document.querySelector("pre").textContent = JSON.stringify(results, null, 2);
      if (Math.max(result.original.maxAbs, result.tiled.maxAbs) > 0.0001)
        throw Error("Attention differs from reference");
    }
    return results;
  } finally {
    device.destroy();
  }
}

export function html() {
  return `<!doctype html><meta charset="utf-8"><title>FLUX attention</title>
<pre>Running attention checks…</pre>
<script>
function setup(d, self, { n, h, dim, valid }, inputs) {
  const cache = new Map(), temps = new Set();
  let enc = d.createCommandEncoder();
${functions("buf", "put", "dispatch", "op", "att", "read")}
  const buffers = inputs.map(put);
  async function run(check) {
    const start = performance.now();
    const output = att(...buffers, n, h, dim, !!valid);
    let value;
    if (check) value = await read(output);
    else {
      d.queue.submit([enc.finish()]);
      await d.queue.onSubmittedWorkDone();
      value = performance.now() - start;
      enc = d.createCommandEncoder();
    }
    for (const b of temps) if (!buffers.includes(b)) {
      b.destroy();
      temps.delete(b);
    }
    return value;
  }
  run.close = () => buffers.forEach(b => b.destroy());
  return run;
}
window.attentionResults = (${benchmark})(setup, ${samples}, ${reference}, ${errors})
  .catch(error => { document.querySelector("pre").textContent += "\\nFAILED " + error; throw error; });
</script>`;
}

if (isMain(import.meta)) {
  readArgs(null, import.meta);
  console.log(html());
}
