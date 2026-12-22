// The model files the Edit Video worker needs. Each one comes from its pinned
// public release, is checked against origins.json and is kept in Cache Storage.
// Pin files with: npm run add-model -- <repo> ... --manifest src/tools/edit-video/origins.json
import { cachedModel } from "../cached-model.js";
import { CLARITY_BYTES, CLARITY_URL, loadClarity } from "./clarity.js";
import origins from "./origins.json" with { type: "json" };

export const VIDEO_CACHE = "td-edit-video-v1";

const NANO = "cohere-transcribe-2.0-nano-ONNX";
// The two sound preprocessors are published only inside this Python package,
// which is a zip file. They share one download.
const WHEEL = "onnx_asr-0.13.0-py3-none-any.whl";
const INSIDE = "onnx_asr/preprocessors/data/";

// The name the worker asks for: [origins.json key, file, file inside the zip].
const SOURCES = {
  ...Object.fromEntries(Object.keys(origins[NANO].files).map(file => ["nano/" + file, [NANO, file]])),
  "silero.onnx": ["silero-vad-onnx", "silero_vad.onnx"],
  "marble.onnx": ["marblenet-vad-onnx", "model.onnx"],
  "fire.onnx": ["firered-vad-onnx", "model.onnx"],
  "speakers.onnx": ["pyannote-segmentation-3.0", "onnx/model.onnx"],
  "sounds.onnx": ["ced-tiny", "model.onnx"],
  "firered_conv.onnx": ["onnx-asr", WHEEL, INSIDE + "firered_conv.onnx"],
  "nemo80_vad_conv.onnx": ["onnx-asr", WHEEL, INSIDE + "nemo80_vad_conv.onnx"],
};

function locate([key, name, member]) {
  const { base, repo = "onnx-community/" + key, revision, files } = origins[key];
  return { url: (base ?? `https://huggingface.co/${repo}/resolve/${revision}/`) + name, file: files[name], member };
}

// Path, download address (also the Cache Storage key) and download size of
// every file. The two preprocessors list the same package, so count each
// address once when adding up sizes. Clarity's size is its download, which is
// smaller than the file loadClarity() returns.
export const VIDEO_ASSETS = [
  ...Object.entries(SOURCES).map(([path, source]) => {
    const { url, file } = locate(source);
    return { path, url, bytes: file.bytes };
  }),
  { path: "clarity.onnx", url: CLARITY_URL, bytes: CLARITY_BYTES },
];

const BLOCK = 4 * 1024 * 1024; // One hash in `parts` covers this much.
const STALLED_MS = 12000;

// Messages contain "download" and never a URL or file name (docs/model-delivery.md).
const fault = (message, code, status) => Object.assign(Error(message), status ? { code, status } : { code });

// Resolves to one file's checked bytes, which the caller may keep, change or
// transfer. progress receives a fraction from 0 to 1 that never goes back, and
// 1 only once the file is ready. note is cachedModel's optional telemetry callback.
export async function fetchVideoAsset(path, signal, progress, note) {
  if (path === "clarity.onnx") return loadClarity(signal, progress, note);
  signal?.throwIfAborted();
  if (!Object.hasOwn(SOURCES, path)) throw fault("Unknown model download", "bad_format");
  // Never fetch bytes that cannot be checked.
  if (!globalThis.crypto?.subtle) throw fault("Model download cannot be verified without Web Crypto", "not_supported");
  const { url, file, member } = locate(SOURCES[path]);
  let shown = -1;
  // Large files arrive in thousands of pieces. Half a percent is a visible step.
  const report = fraction => { if (fraction >= 1 || fraction - shown >= 0.005) progress?.(shown = fraction); };
  report(0);
  const integrity = "sha256-" + btoa(String.fromCharCode(...file.sha256.match(/../g).map(x => parseInt(x, 16))));
  // Checks a saved copy, and deletes and replaces a damaged one.
  const bytes = await cachedModel(url, integrity, file.bytes, signal,
    () => download(url, file, signal, fraction => report(fraction * 0.99)), VIDEO_CACHE, note);
  signal?.throwIfAborted();
  const result = member ? await unzip(bytes, member) : bytes;
  signal?.throwIfAborted();
  report(1);
  return result;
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

// The largest file is over 400 MB, so a new try continues after the last block
// that passed its check. Each new block earns the full set of tries again.
async function download(url, file, signal, report) {
  const state = { bytes: new Uint8Array(file.bytes), checked: 0 };
  for (let failures = 0; ;) {
    const before = state.checked;
    try {
      await transfer(url, file, state, signal, report);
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

async function transfer(url, file, state, signal, report) {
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
        if (btoa(String.fromCharCode(...hash)) !== file.parts[state.checked / BLOCK]) {
          throw fault("Corrupt model download: checksum mismatch", "hash_mismatch");
        }
        state.checked = end;
      }
    }
    if (used !== bytes.length) throw fault("Incomplete model download", "truncated");
  } catch (error) {
    // A failure after the last block still needs a whole new request.
    if (state.checked === file.bytes) state.checked = 0;
    // Browsers differ in what a read reports after an abort. The reason is ours.
    const cause = controller.signal.aborted ? controller.signal.reason : error;
    controller.abort(error); // Stops a body nobody will read.
    throw cause;
  } finally {
    signal?.removeEventListener("abort", cancel);
  }
}

// Reads one file from a zip whose hash already matched its pin.
export async function unzip(bytes, name) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const text = new TextDecoder();
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw fault("Unreadable model download", "bad_format");
  let at = view.getUint32(end + 16, true);
  for (let left = view.getUint16(end + 10, true); left > 0; left--) {
    const method = view.getUint16(at + 10, true), packed = view.getUint32(at + 20, true), size = view.getUint32(at + 24, true);
    const nameEnd = at + 46 + view.getUint16(at + 28, true), local = view.getUint32(at + 42, true);
    if (text.decode(bytes.subarray(at + 46, nameEnd)) !== name) {
      at = nameEnd + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
      continue;
    }
    // The local header repeats the name and may carry different extra fields.
    const from = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const body = bytes.slice(from, from + packed);
    const result = method === 0 ? body : method === 8 ? new Uint8Array(await new Response(
      new Blob([body]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer()) : null;
    if (result?.length !== size) throw fault("Unreadable model download", "bad_format");
    return result;
  }
  throw fault("Unreadable model download", "bad_format");
}
