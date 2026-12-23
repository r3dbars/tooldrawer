// The model that finds who is speaking, ready for ONNX Runtime.
//
// Its publisher ships a PyTorch weight file. This downloads that file, checks
// it against origins.json and rebuilds two ONNX files on the device: `front`
// reads each face and the sound once, and `back` scores them. lr-asd-graph.json
// holds both graphs and says where each weight goes. scripts/pack-lr-asd.mjs
// writes that file.
import { cachedModel } from "../cached-model.js";
import origins from "./origins.json" with { type: "json" };
import graphs from "./lr-asd-graph.json" with { type: "json" };

const { repo, revision, files } = origins["lr-asd-talkset"];
const [[path, file]] = Object.entries(files);

export const LR_ASD_CACHE = "td-reframe-video-v1";
export const LR_ASD_URL = `https://huggingface.co/${repo}/resolve/${revision}/${path}`;
export const LR_ASD_BYTES = file.bytes;

const DOWNLOAD_SHARE = 0.9; // of the progress bar
const BLOCK = 4 * 1024 * 1024; // One hash in `parts` covers this much.
const STALLED_MS = 12000;

// Messages contain "download" and never a URL or file name (docs/model-delivery.md).
export const fault = (message, code, status) => Object.assign(Error(message), status ? { code, status } : { code });

export async function sha256(bytes) {
  // Never use bytes that cannot be checked.
  if (!globalThis.crypto?.subtle) throw fault("Model download cannot be verified without Web Crypto", "not_supported");
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(hash, b => b.toString(16).padStart(2, "0")).join("");
}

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

// Waits before each new try while the connection is down, 17.5 s in all.
const WAITS = [500, 2000, 5000, 10000];
// Bytes that arrived but are wrong seldom improve, so they get one more try.
const DAMAGED = ["hash_mismatch", "size_mismatch"];

const pause = (ms, signal) => new Promise((resolve, reject) => {
  const stop = () => { clearTimeout(timer); reject(signal.reason); };
  const timer = setTimeout(() => { signal?.removeEventListener("abort", stop); resolve(); }, ms);
  signal?.addEventListener("abort", stop, { once: true });
});

// Fetches one pinned file for this tool. `pin` is its origins.json entry. A new
// try continues after the last block that passed its check, and each new block
// earns the full set of tries again. Edit Video's assets.js works the same way.
export async function download(url, pin, signal, report) {
  const state = { bytes: new Uint8Array(pin.bytes), checked: 0 };
  for (let failures = 0; ;) {
    const before = state.checked;
    try {
      await transfer(url, pin, state, signal, report);
      return state.bytes;
    } catch (error) {
      signal?.throwIfAborted();
      failures = state.checked > before ? 1 : failures + 1;
      const tries = DAMAGED.includes(error.code) ? 1 : WAITS.length;
      if (failures > tries || error.status < 500) throw error;
      await pause(WAITS[failures - 1], signal);
    }
  }
}

async function transfer(url, pin, state, signal, report) {
  const controller = new AbortController();
  const cancel = () => controller.abort(signal.reason);
  signal?.addEventListener("abort", cancel, { once: true });
  // Times network waits only. Hashing may take as long as it needs.
  let timer;
  const network = async work => {
    timer = setTimeout(() => controller.abort(fault("Model download timed out", "timeout")), STALLED_MS);
    try { return await work; } finally { clearTimeout(timer); }
  };
  try {
    const response = await network(fetch(url, {
      // Cache Storage keeps the checked copy. A second one would waste the disk.
      cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer", signal: controller.signal,
      ...(state.checked && { headers: { Range: `bytes=${state.checked}-` } }),
    }));
    if (!response.ok || !response.body) {
      throw fault("Model download failed with HTTP " + response.status, "fetch_failed", response.status);
    }
    // A host that ignores Range sends the whole file again.
    if (response.status !== 206) state.checked = 0;
    const { bytes } = state, reader = response.body.getReader();
    let used = state.checked;
    for (;;) {
      const { done, value } = await network(reader.read());
      if (done) break;
      if (used + value.length > bytes.length) throw fault("Unexpected model download size", "size_mismatch");
      bytes.set(value, used);
      used += value.length;
      report(used / bytes.length);
      while (state.checked < used) {
        const end = Math.min(state.checked + BLOCK, bytes.length);
        if (used < end) break;
        const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes.subarray(state.checked, end)));
        if (btoa(String.fromCharCode(...hash)) !== pin.parts[state.checked / BLOCK]) {
          throw fault("Corrupt model download: checksum mismatch", "hash_mismatch");
        }
        state.checked = end;
      }
    }
    if (used !== bytes.length) throw fault("Incomplete model download", "truncated");
  } catch (error) {
    // A failure after the last block still needs a whole new request.
    if (state.checked === pin.bytes) state.checked = 0;
    // Browsers differ in what a read reports after an abort. The reason is ours.
    const cause = controller.signal.aborted ? controller.signal.reason : error;
    controller.abort(error); // Stops a body nobody will read.
    throw cause;
  } finally {
    signal?.removeEventListener("abort", cancel);
  }
}
