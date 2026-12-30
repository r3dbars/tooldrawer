// The model that finds hesitations, ready for ONNX Runtime.
//
// Its publisher ships a Core ML package. This downloads only the package's
// weights, checks them against the pinned SHA-256 and rebuilds the ONNX file on
// the device: clarity-graph.json holds the graph and says where each weight
// goes. scripts/pack-clarity.mjs writes that file.
import { cachedModel } from "../cached-model.js";
import { download, fault } from "./download.js";
import { targetsFor } from "../origin-assets.js";
import origin from "./clarity-origin.json" with { type: "json" };
import graph from "./clarity-graph.json" with { type: "json" };

const [[key, entry]] = Object.entries(origin);
const { repo, revision, files } = entry;
const [[path, file]] = Object.entries(files);

export const CLARITY_CACHE = "td-edit-video-v1";
export const CLARITY_URL = `https://huggingface.co/${repo}/resolve/${revision}/${path}`;
export const CLARITY_BYTES = file.bytes;

const DOWNLOAD_SHARE = 0.9; // of the progress bar
const PAUSE_BYTES = 8 * 1024 * 1024;

async function sha256(bytes) {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(hash, b => b.toString(16).padStart(2, "0")).join("");
}

// Resolves to the ONNX file's bytes. The checked weights stay in Cache Storage,
// so later calls work offline. progress receives a fraction from 0 to 1 that
// never goes back. note is cachedModel's optional telemetry callback.
export async function loadClarity(signal, progress, note) {
  let shown = -1;
  const report = fraction => { if (fraction > shown) progress?.(shown = fraction); };
  signal?.throwIfAborted();
  // Never fetch bytes that cannot be checked.
  if (!globalThis.crypto?.subtle) throw fault("Model download cannot be verified without Web Crypto", "not_supported");
  report(0);
  const integrity = "sha256-" + btoa(String.fromCharCode(...file.sha256.match(/../g).map(x => parseInt(x, 16))));
  const weights = await cachedModel(CLARITY_URL, integrity, file.bytes, signal,
    () => download(targetsFor(key, entry, path), file, signal, fraction => report(fraction * DOWNLOAD_SHARE)), CLARITY_CACHE, note);
  report(DOWNLOAD_SHARE);
  const model = await rebuildClarity(weights, graph, signal,
    fraction => report(DOWNLOAD_SHARE + fraction * (0.99 - DOWNLOAD_SHARE)));
  if (await sha256(model) !== graph.sha256) throw fault("Rebuilt model download failed its checksum", "hash_mismatch");
  signal?.throwIfAborted();
  report(1);
  return model;
}

let floats; // The 32-bit pattern of every 16-bit float.
function table() {
  if (floats) return floats;
  const values = new Float32Array(65536);
  for (let h = 0; h < 65536; h++) {
    const sign = h & 0x8000 ? -1 : 1, exponent = (h >> 10) & 31, fraction = h & 1023;
    values[h] = exponent === 0 ? sign * fraction * 2 ** -24
      : exponent === 31 ? (fraction ? NaN : sign * Infinity) : sign * (1 + fraction / 1024) * 2 ** (exponent - 15);
  }
  return floats = new Uint32Array(values.buffer);
}

// Write rows × cols 16-bit floats from `from` as 32-bit floats at `to`, turned
// on their side when cols is above 1. Both files are little-endian.
export function widen(weights, from, rows, cols, model, to) {
  const wide = table();
  for (let col = 0; col < cols; col++) {
    for (let at = from + col * 2, end = at + rows * cols * 2; at < end; at += cols * 2, to += 4) {
      const bits = wide[weights[at] | weights[at + 1] << 8];
      model[to] = bits;
      model[to + 1] = bits >>> 8;
      model[to + 2] = bits >>> 16;
      model[to + 3] = bits >>> 24;
    }
  }
  return to;
}

// Each tensor is [graph bytes before it, offset in weights, rows, cols].
export async function rebuildClarity(weights, { bytes, tensors, graph }, signal, report) {
  const packed = Uint8Array.from(atob(graph), c => c.charCodeAt(0));
  const text = new Uint8Array(await new Response(
    new Blob([packed]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
  const model = new Uint8Array(bytes);
  let read = 0, written = 0, paused = 0;
  for (const [before, from, rows, cols = 1] of tensors) {
    model.set(text.subarray(read, read += before), written);
    written = widen(weights, from, rows, cols, model, written + before);
    if (written - paused < PAUSE_BYTES) continue;
    // Let the page draw and a cancel arrive.
    paused = written;
    report?.(written / bytes);
    await new Promise(resolve => setTimeout(resolve));
    signal?.throwIfAborted();
  }
  model.set(text.subarray(read), written);
  if (written + text.length - read !== bytes) throw fault("Rebuilt model download has the wrong size", "size_mismatch");
  return model;
}
