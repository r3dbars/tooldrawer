// Image Upscaler's faster routes on an Apple silicon Mac: the GPU, then Apple's
// Core ML on the CPU. Same pinned file as the plain CPU path and the same picture,
// to within one level of 255. The plain path keeps every core of a small Mac busy
// for seconds. Core ML does the same sums with less CPU time there.
// Any doubt about a route's answer sends the whole photo to the next one, and the
// plain path comes last (see upscale.mjs).
import { cpus } from "node:os";
import ort from "./ort.mjs";

// A route can stop answering without an error. This cannot interrupt a call stuck inside
// onnxruntime-node: it blocks the thread this timer runs on.
const PATIENCE_MS = 20000;
const SIDE = 128;

// What the CPU answers at 64 places of the drawn pattern below, from 0 to 255.
// Work these out again with `checkLevels` if the model changes.
export const CHECK = [
  52, 209, 120, 172, 43, 215, 105, 160, 44, 52, 231, 46, 4, 177, 8, 0,
  254, 221, 31, 47, 111, 62, 217, 190, 112, 79, 4, 201, 74, 52, 17, 27,
  255, 171, 142, 171, 25, 182, 134, 190, 70, 188, 78, 206, 235, 68, 249, 25,
  22, 124, 0, 38, 43, 164, 230, 80, 103, 66, 173, 141, 124, 89, 255, 149,
];

// The routes worth trying here, fastest first. A virtual Mac has no GPU of its own.
export function fastRoutes({ platform = process.platform, arch = process.arch,
  backends = ort.listSupportedBackends(), model = cpus()[0]?.model ?? "" } = {}) {
  if (platform !== "darwin" || arch !== "arm64") return [];
  const has = name => backends.some(backend => backend.name === name);
  return [has("webgpu") && !/virtual/i.test(model) && "webgpu", has("coreml") && "coreml"].filter(Boolean);
}

const PROVIDERS = {
  webgpu: "webgpu",
  // 1 is COREML_FLAG_USE_CPU_ONLY: no GPU and no Neural Engine, which round differently.
  coreml: { name: "coreml", coreMlFlags: 1 },
};

const inTime = (promise, ms) => {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(Error("The faster route did not answer")), ms); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
};

// Enlarge a drawn pattern and read 64 places of the answer.
export async function checkLevels(session) {
  const area = SIDE * SIDE, big = 4 * SIDE, pixels = new Float32Array(3 * area);
  for (let y = 0, i = 0; y < SIDE; y++) for (let x = 0; x < SIDE; x++, i++)
    for (let c = 0; c < 3; c++) pixels[c * area + i] = (((x * x + y * y * (c + 2)) >> 5) & 255) / 255;
  const answer = await session.run({ [session.inputNames[0]]: new ort.Tensor("float32", pixels, [1, 3, SIDE, SIDE]) });
  const data = answer[session.outputNames[0]].data;
  return Array.from({ length: 64 }, (_, i) => {
    const k = i + 1;
    return Math.max(0, Math.min(255, Math.round(data[(k % 3) * big * big + (k * 811 % big) * big + k * 397 % big] * 255)));
  });
}

// The enlarged picture, shrunk again, is close to the original. A black or
// scrambled tile is not. Compares about 1,000 pixels, as an average of 0 to 1.
export function drift(input, output, wide, high) {
  const area = wide * high, step = Math.max(1, Math.floor(area / 1000)) | 1;
  let sum = 0, count = 0, light = 0, lit = false;
  for (let i = 0; i < area; i += step, count++) {
    const x = i % wide, y = (i - x) / wide, c = count % 3;
    let mean = 0;
    for (let j = 0; j < 4; j++) for (let k = 0; k < 4; k++) mean += output[16 * area * c + (4 * y + j) * 4 * wide + 4 * x + k];
    sum += Math.abs(mean / 16 - input[area * c + i]);
    light += input[area * c + i];
    lit ||= mean !== 0;
  }
  // Nothing but zeros, even for a dark photo, is a route that gave up.
  return light > 0 && !lit ? Infinity : sum / count;
}

// A session realUpscale() can use, or an error that means "try the next route".
export async function openFast(route, model, { create = (...args) => ort.InferenceSession.create(...args), check = CHECK, patience = PATIENCE_MS } = {}) {
  const session = await inTime(create(model, { executionProviders: [PROVIDERS[route]], logSeverityLevel: 4 }), patience);
  try {
    const levels = await inTime(checkLevels(session), patience);
    const wrong = levels.reduce((sum, level, i) => sum + Math.abs(level - check[i]), 0) / levels.length;
    if (!(wrong < 1)) throw Error("The faster route gave a wrong result");
  } catch (error) {
    session.release().catch(() => {});
    throw error;
  }
  const { inputNames, outputNames } = session;
  return {
    inputNames, outputNames,
    // A stuck route may never let go. Do not make the next one wait for it.
    release: () => inTime(session.release(), Math.min(patience, 2000)).catch(() => {}),
    async run(feeds) {
      const answer = await inTime(session.run(feeds), patience);
      const { data: input, dims: [, , high, wide] } = feeds[inputNames[0]];
      if (!(drift(input, answer[outputNames[0]].data, wide, high) < 0.1)) throw Error("The faster route gave a wrong result");
      return answer;
    },
  };
}
