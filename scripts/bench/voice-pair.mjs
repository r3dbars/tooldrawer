// Compare the same synthetic lines on the cached Kokoro Q8 Heart graph and a local
// 24 kHz Heart candidate. No downloads. Keep the new output folder outside Git.
//   node scripts/bench/voice-pair.mjs --out /tmp/heart --baseline
//   node scripts/bench/voice-pair.mjs --out /tmp/pair --candidate mesm --graph FILE --sha256 DIGEST
// --candidate accepts mesm (Heart v2g) or paradee (v1.2 int8). Supply the published
// digest for that graph. Requires the CLI dependencies and its warm model cache.
// Listen to A and B before reading results.json. Timings cover CPU session creation
// and graph calls separately. The waveform checks cannot judge naturalness.
import { createHash, randomInt } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { isMain, readArgs, refuse } from "../args.mjs";
import { getCacheDir } from "../../packages/tooldrawer/src/core/cache-dir.mjs";
import { groups, phonemes } from "../../src/tools/kokoro-js/english.js";
import { packVoice } from "../../src/tools/voice-pcm.js";
import { encodeWav } from "../../src/tools/encode-wav.js";
import { audioStats } from "./metrics.mjs";

const rate = 24000;
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const lines = {
  ending: "The last train stops at noon.",
  contrast: "Did you say fifteen tickets, or fifty?",
  pause: "Wait, let the paint dry before you move the blue plates.",
};

export async function verifiedAsset(path, digest) {
  const data = await readFile(path);
  if (hash(data) !== digest) throw Error("Local speech asset failed SHA-256 verification");
  return data;
}

// All three graphs take the same padded English ids. Only Kokoro needs the
// length-indexed style table. Paradee selects Heart with voice index zero.
export async function renderHeart(ort, session, engine, ids, style) {
  if (ids.length < 3 || ids.length > 512 || ids[0] !== 0 || ids.at(-1) !== 0 ||
      !ids.slice(1, -1).every(id => Number.isInteger(id) && id > 0 && id < 178)) {
    throw Error("Expected one padded group of Kokoro phoneme ids");
  }
  const feeds = {
    input_ids: new ort.Tensor("int64", BigInt64Array.from(ids, BigInt), [1, ids.length]),
    speed: new ort.Tensor("float32", Float32Array.of(1), [1]),
  };
  if (engine === "kokoro") {
    if (!(style instanceof Float32Array) || style.length !== 510 * 256) throw Error("Invalid Heart style table");
    const offset = Math.min(ids.length - 2, 509) * 256;
    feeds.style = new ort.Tensor("float32", style.subarray(offset, offset + 256), [1, 256]);
  } else if (engine === "paradee") {
    feeds.voice = new ort.Tensor("int64", BigInt64Array.of(0n), [1]);
  } else if (engine !== "mesm") throw Error("Unknown speech engine");

  const start = performance.now();
  const { waveform } = await session.run(feeds, ["waveform"]);
  const graphMs = performance.now() - start;
  try {
    const pcm = waveform.data;
    if (!(pcm instanceof Float32Array) || waveform.dims.length !== 2 ||
        waveform.dims[0] !== 1 || waveform.dims[1] !== pcm.length) throw Error("Expected mono waveform");
    const stats = audioStats(pcm, rate);
    const { audio } = packVoice(pcm, rate);
    if (!audio.some(Boolean)) throw Error("Silent after WAV conversion");
    const wav = Buffer.from(await encodeWav([audio], rate).arrayBuffer());
    return { wav, metrics: { ...stats, graphMs, realTimeFactor: graphMs / (1000 * stats.seconds), wavSha256: hash(wav) } };
  } finally {
    waveform?.dispose();
  }
}

async function compare({ out, candidate, graph, sha256 }) {
  const require = createRequire(new URL("../../packages/tooldrawer/package.json", import.meta.url));
  const ort = require("onnxruntime-node");
  const { dictionary } = require("cmu-pronouncing-dictionary");
  const lock = require("../../src/tools/model-files.json")["Kokoro-82M-v1.0-ONNX"].files;
  const cached = key => {
    const digest = lock[key].sha256;
    return verifiedAsset(join(getCacheDir(), digest + ".bin"), digest);
  };
  const { vocab } = JSON.parse(await cached("tokenizer.json")).model;
  const table = await cached("voices/af_heart.bin");
  const style = new Float32Array(table.buffer, table.byteOffset, table.length / 4);
  const key = "onnx/model_quantized.onnx";
  const models = [{ engine: "kokoro", bytes: await cached(key), digest: lock[key].sha256 }];
  if (candidate) models.push({ engine: candidate, bytes: await verifiedAsset(graph, sha256), digest: sha256 });
  await mkdir(out, { mode: 0o700 });
  const results = { runtime: ort.env.versions.node, rate, models: [], cases: [] };
  try {
    for (const model of models) {
      const start = performance.now();
      model.session = await ort.InferenceSession.create(model.bytes, {
        executionProviders: ["cpu"], intraOpNumThreads: 1, interOpNumThreads: 1,
      });
      results.models.push({ engine: model.engine, graphBytes: model.bytes.length, sha256: model.digest,
        sessionMs: performance.now() - start });
    }
    for (const [name, text] of Object.entries(lines)) {
      const parts = groups(phonemes(text, dictionary), vocab);
      if (parts.length !== 1) throw Error("Fixture must fit one graph call");
      const ids = parts[0];
      const row = { name, inputSha256: hash(JSON.stringify(ids)), takes: [] };
      const a = models[randomInt(models.length)];
      const order = results.cases.length % 2 ? models.toReversed() : models;
      for (const model of order) {
        const { wav, metrics } = await renderHeart(ort, model.session, model.engine, ids, style);
        const letter = model === a ? "A" : "B";
        const file = name + "-" + letter + ".wav";
        await writeFile(join(out, file), wav, { flag: "wx" });
        row.takes.push({ file, engine: model.engine, ...metrics });
      }
      results.cases.push(row);
    }
    await writeFile(join(out, "results.json"), JSON.stringify(results, null, 2) + "\n", { flag: "wx" });
  } finally {
    for (const model of models) await model.session?.release();
  }
}

if (isMain(import.meta)) {
  const arg = { type: "string" };
  const options = readArgs(null, import.meta, {
    out: arg, baseline: { type: "boolean" }, candidate: arg, graph: arg, sha256: arg,
  });
  const { out, baseline, candidate, graph, sha256 } = options;
  if (!out || (baseline ? candidate || graph || sha256 :
    !["mesm", "paradee"].includes(candidate) || !graph || !/^[a-f0-9]{64}$/.test(sha256))) {
    refuse("Choose --baseline or supply a candidate, graph and SHA-256. Provide --out for either run.", import.meta);
  }
  await compare(options);
}
