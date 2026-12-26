import { isMain } from "../../scripts/args.mjs";
import { html, samples, reference, errors } from "../../tests/flux-attention-bench.mjs";
import { withCachedQueries } from "./candidate.mjs";

async function compare(setup, samples, reference, errors) {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: "high-performance" });
  if (!adapter || adapter.info?.isFallbackAdapter) throw Error("Hardware WebGPU required");
  const device = await adapter.requestDevice();
  const results = [];
  const session = {};
  device.onuncapturederror = event => { session.error = event.error; };
  device.lost.then(info => { session.error = Error(info.message || "Device lost"); });
  try {
    for (const shape of [
      { n: 17, h: 1, dim: 128 },
      { n: 33, h: 3, dim: 128, stress: true },
      { n: 64, h: 2, dim: 128 },
      { n: 35, h: 32, dim: 128, valid: 19, stress: true },
      { n: 19, h: 1, dim: 512 },
      { n: 384, h: 24, dim: 128, timed: true },
      { n: 1536, h: 24, dim: 128, timed: true },
    ]) {
      const inputs = samples(shape);
      const cpu = shape.timed ? null : reference(shape, inputs);
      const runs = [];
      const result = { shape, tiled: [], cached: [] };
      try {
        let baseline;
        for (const cached of [false, true]) {
          device.pushErrorScope("validation");
          const run = setup(device, { FLUX_CACHE_Q: cached }, shape, inputs, session);
          runs.push(run);
          const output = await run(true);
          const error = await device.popErrorScope();
          if (error || session.error) throw error || session.error;
          baseline ??= output;
          const delta = errors(output, baseline);
          if (cached) result.vsTiled = delta;
          const oracle = cpu && errors(output, cpu);
          if (oracle) result[cached ? "cachedVsCPU" : "tiledVsCPU"] = oracle;
          if (delta.maxAbs > 1e-4 || oracle?.maxAbs > 1e-4)
            throw Error("Attention mismatch " + JSON.stringify(result));
        }
        if (shape.timed) {
          for (let i = 0; i < 8; i++) {
            for (const j of i % 2 ? [1, 0] : [0, 1])
              result[j ? "cached" : "tiled"].push(await runs[j](false));
            if (session.error) throw session.error;
          }
          const median = ms => {
            const sorted = ms.slice().sort((a, b) => a - b);
            return (sorted[3] + sorted[4]) / 2;
          };
          result.tiledMs = median(result.tiled);
          result.cachedMs = median(result.cached);
          result.speedup = result.tiledMs / result.cachedMs;
        }
        results.push(result);
        document.querySelector("pre").textContent = JSON.stringify(results, null, 2);
      } finally {
        for (const run of runs) run.close();
      }
    }
    return results;
  } finally {
    device.destroy();
  }
}

export function page() {
  // read() now checks session.error in the worker. Supply the same error
  // channel here without starting a worker or opening any storage.
  const prefix = html().split("window.attentionResults =")[0];
  const close = "run.close = () => buffers.forEach(b => b.destroy());";
  if (!prefix.includes("}, inputs) {") || !prefix.includes(close) || prefix.includes("</script>"))
    throw Error("Unexpected benchmark setup");
  // A failed read skips the normal per-dispatch temporary cleanup.
  const setup = prefix.replace("}, inputs) {", "}, inputs, session) {")
    .replace(close, "run.close = () => { temps.forEach(b => b.destroy()); temps.clear(); };");
  return withCachedQueries(setup) + `
window.attentionResults = (${compare})(setup, ${samples}, ${reference}, ${errors})
  .catch(error => { document.querySelector("pre").textContent += "\\nFAILED " + error; throw error; });
</script>`;
}

if (isMain(import.meta)) console.log(page());
