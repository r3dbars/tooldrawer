// The model that finds who is speaking, ready for ONNX Runtime.
//
// Its publisher ships a PyTorch weight file. This downloads that file, checks
// it against origins.json and rebuilds two ONNX files on the device: `front`
// reads each face and the sound once, and `back` scores them. lr-asd-graph.json
// holds both graphs and says where each weight goes. scripts/pack-lr-asd.mjs
// writes that file.
import { cachedModel } from "../cached-model.js";
import { downloadVerifiedAsset, fault, sha256Hex } from "../origin-assets.js";
import origins from "./origins.json" with { type: "json" };
import graphs from "./lr-asd-graph.json" with { type: "json" };

const { repo, revision, files } = origins["lr-asd-talkset"];
const [[path, file]] = Object.entries(files);

export const LR_ASD_CACHE = "td-reframe-video-v1";
export const LR_ASD_URL = `https://huggingface.co/${repo}/resolve/${revision}/${path}`;
export const LR_ASD_BYTES = file.bytes;

const DOWNLOAD_SHARE = 0.9; // of the progress bar

// Messages contain "download" and never a URL or file name (docs/model-delivery.md).
export { fault };
export const sha256 = sha256Hex;

// Resolves to { front, back }, the bytes of the two ONNX files, which the caller
// may keep, change or transfer. The checked weights stay in Cache Storage, so
// later calls work offline. progress receives a fraction from 0 to 1 that never
// goes back. note is cachedModel's optional telemetry callback. Pass
// weightsBytes to use a copy of the weight file that is already at hand.
export async function loadLrAsd(signal, progress, note, weightsBytes) {
  signal?.throwIfAborted();
  if (!globalThis.crypto?.subtle) throw fault("Model download cannot be verified without Web Crypto", "not_supported");
  let shown = -1;
  const report = fraction => { if (fraction > shown) progress?.(shown = fraction); };
  report(0);
  let weights = weightsBytes;
  if (!weights) {
    const integrity = "sha256-" + btoa(String.fromCharCode(...file.sha256.match(/../g).map(x => parseInt(x, 16))));
    weights = await cachedModel(LR_ASD_URL, integrity, file.bytes, signal,
      () => download(LR_ASD_URL, file, signal, fraction => report(fraction * DOWNLOAD_SHARE)), LR_ASD_CACHE, note);
  } else if (weights.length !== file.bytes) {
    throw fault("Unexpected model download size", "size_mismatch");
  } else if (await sha256(weights) !== file.sha256) {
    throw fault("Corrupt model download: checksum mismatch", "hash_mismatch");
  }
  report(DOWNLOAD_SHARE);
  const front = await rebuildGraph(weights, graphs.front, signal, fraction => report(DOWNLOAD_SHARE + fraction * 0.07));
  const back = await rebuildGraph(weights, graphs.back, signal, fraction => report(DOWNLOAD_SHARE + 0.07 + fraction * 0.02));
  report(1);
  return { front, back };
}

// Every weight is a 32-bit float copied as it is. A run is [graph bytes before
// it, offset in the weight file, byte length]. Rejects unless the result
// matches the graph's own SHA-256.
export async function rebuildGraph(weights, { bytes, sha256: expected, runs, graph }, signal, report) {
  signal?.throwIfAborted();
  if (weights.length !== LR_ASD_BYTES) throw fault("Unexpected model download size", "size_mismatch");
  const packed = Uint8Array.from(atob(graph), c => c.charCodeAt(0));
  const text = new Uint8Array(await new Response(
    new Blob([packed]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
  signal?.throwIfAborted();
  if (runs.reduce((sum, run) => sum + run[2], text.length) !== bytes) {
    throw fault("Rebuilt model download has the wrong size", "size_mismatch");
  }
  const model = new Uint8Array(bytes);
  let read = 0, written = 0;
  for (const [before, from, size] of runs) {
    model.set(text.subarray(read, read += before), written);
    model.set(weights.subarray(from, from + size), written += before);
    written += size;
    report?.(written / bytes);
  }
  model.set(text.subarray(read), written);
  if (await sha256(model) !== expected) throw fault("Rebuilt model download failed its checksum", "hash_mismatch");
  signal?.throwIfAborted();
  report?.(1);
  return model;
}

// Fetches one pinned file for this tool. `pin` is its origins.json entry. A new
// try continues after the last block that passed its check, and each new block
// earns the full set of tries again. Shares origin-assets.js with Edit Video.
export function download(urlOrTargets, pin, signal, report, keep) {
  return downloadVerifiedAsset(urlOrTargets, pin, signal, report, { allowDownload: true, stalledMs: 12_000, checkOffline: false, retryBusy: false, keep });
}
