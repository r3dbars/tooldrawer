import { readFileSync } from "node:fs";
import { packedWGSL } from "../flux-quant/packed.mjs";
import * as helpers from "./trial.mjs";

function source(file) {
  return readFileSync(new URL("../../public/flux/" + file, import.meta.url), "utf8");
}

// Compose trusted local source only. Omit all preview storage, locking and transfer paths.
export function buildWorker() {
  const engine = source("engine.js");
  function section(start, end) {
    const a = engine.indexOf(start), b = end ? engine.indexOf(end, a) : engine.length;
    if (a < 0 || b <= a) throw Error("Unexpected engine layout");
    return engine.slice(a, b);
  }
  let code = section("const status =", "async function prepare") +
    section("let resident,", "// Another window") + section("async function openSession");
  function patch(before, after) {
    if (code.split(before).length !== 2) throw Error("Engine changed at " + before);
    code = code.replace(before, () => after);
  }
  patch(section("  const meta = await", "  const { model, added_tokens"), "  const meta = shapes;\n");
  patch(section("  if (!self.fluxKernels)", "  const { mm, att }"), "");
  patch("crypto.getRandomValues(new Uint32Array(1))[0]", "trial.seed");
  patch("let data = await files[name]", `
          const [shape] = meta[n];
          if (shape.length === 2 && !name.startsWith("vae/")) {
            if (shape[1] % 32 || size !== shape[0] * shape[1] * 2 || size % 128)
              throw Error("Bad shape");
            stats.matrices++;
            stats.sourceBytes += size;
            if (trial.mode === "q8") {
              const b = buf(size / 128 * 68);
              await uploadQ8(files[name], off, size, b, d.queue, packQ8);
              packed.add(b);
              stats.packedBytes += b.size;
              temps.delete(b);
              weights.set(n, b);
              continue;
            }
          }
          let data = await files[name]`);
  patch("    let code =", `
    if (packed.has(inputs[1]?.w)) body = packedBody(body, reader);
    let code =`);
  patch(section("    postMessage({\n      blob,", "  } finally"),
    "    return { blob, width, height, ...stats };\n");
  return `
"use strict";
const shapes = ${source("shapes.json")};
const manifest = ${source("manifest.json")};
const reader = ${JSON.stringify(packedWGSL(8))};
const packed = new WeakSet();
let trial, stats;
${Object.values(helpers).join("\n")}
${source("kernels.js")}
${code}

self.onmessage = async ({ data }) => {
  self.onmessage = null;
  try {
    const grid = imageGrid({ width: data.width ?? 512, height: data.height ?? 512 });
    const limit = Math.max(805306368, grid.width * grid.height * 1024);
    status("Verifying local snapshot");
    await verify(data.files, manifest.files, digest);
    await runPair(data, async (current) => {
      trial = current;
      stats = { matrices: 0, sourceBytes: 0, packedBytes: 0 };
      const adapter = await navigator.gpu.requestAdapter();
      if (!adapter) throw Error("Missing adapter");
      const result = await generate(current.prompt, data.files, adapter, grid, limit);
      if (!stats.matrices || (current.mode === "q8" && stats.packedBytes !== stats.sourceBytes / 128 * 68))
        throw Error("Incomplete trial");
      return result;
    }, result => postMessage(result));
    postMessage({ done: true, revision: manifest.revision });
  } catch {
    postMessage({ error: "Trial failed", mode: trial?.mode ?? "setup" });
  } finally {
    release();
    self.close();
  }
};`;
}
