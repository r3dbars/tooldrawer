// Shared pinned-origin downloader for browser tools whose weights live on a
// public host rather than the ToolDrawer R2 mirror. Checks every 4 MiB block
// and full SHA-256, resumes across transient drops, and caches in Cache Storage.
import { cachedModel } from "./cached-model.js";

const BLOCK = 4 * 1024 * 1024;
const STALLED_MS = 20_000;
const BUSY = [408, 425, 429];
const WAITS = [500, 2000, 5000, 10000];
const DAMAGED = ["hash_mismatch", "size_mismatch"];
const OFFLINE_MS = 60_000;

export const fault = (message, code, status) => Object.assign(Error(message), status ? { code, status } : { code });

export async function sha256Hex(bytes) {
  if (!globalThis.crypto?.subtle) throw fault("Model download cannot be verified without Web Crypto", "not_supported");
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(hash, b => b.toString(16).padStart(2, "0")).join("");
}

function integrityOf(hex) {
  return "sha256-" + btoa(String.fromCharCode(...hex.match(/../g).map(x => parseInt(x, 16))));
}

const pause = (ms, signal) => new Promise((resolve, reject) => {
  const stop = () => { clearTimeout(timer); reject(signal.reason); };
  const timer = setTimeout(() => { signal?.removeEventListener("abort", stop); resolve(); }, ms);
  signal?.addEventListener("abort", stop, { once: true });
});

const isOffline = () => globalThis.navigator?.onLine === false;

async function backOnline(signal) {
  for (let waited = 0; isOffline() && waited < OFFLINE_MS; waited += 1000) await pause(1000, signal);
  return !isOffline();
}

async function transfer(url, pin, state, signal, report) {
  const controller = new AbortController();
  const cancel = () => controller.abort(signal.reason);
  signal?.addEventListener("abort", cancel, { once: true });
  let timer;
  const network = async work => {
    timer = setTimeout(() => controller.abort(fault("Model download timed out", "timeout")), STALLED_MS);
    try { return await work; } finally { clearTimeout(timer); }
  };
  try {
    const response = await network(fetch(url, {
      cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer", signal: controller.signal,
      ...(state.checked && { headers: { Range: `bytes=${state.checked}-` } }),
    }));
    if (!response.ok || !response.body) {
      throw fault("Model download failed with HTTP " + response.status, "fetch_failed", response.status);
    }
    if (response.status === 206) {
      const range = response.headers?.get?.("content-range") || "";
      if (!range.startsWith(`bytes ${state.checked}-`)) {
        state.checked = 0;
        throw fault("Unexpected partial model download range", "size_mismatch");
      }
    } else {
      state.checked = 0;
    }
    const { bytes } = state;
    const reader = response.body.getReader();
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
    if (await sha256Hex(bytes) !== pin.sha256) {
      state.checked = 0;
      throw fault("Corrupt model download: checksum mismatch", "hash_mismatch");
    }
  } catch (error) {
    if (state.checked === pin.bytes) state.checked = 0;
    const cause = controller.signal.aborted ? controller.signal.reason : error;
    controller.abort(error);
    throw cause;
  } finally {
    signal?.removeEventListener("abort", cancel);
  }
}

async function downloadPinned(url, pin, signal, report) {
  const state = { bytes: new Uint8Array(pin.bytes), checked: 0 };
  let busy = 0, most = 0, before = 0;
  for (let failures = 0; ;) {
    const prevChecked = state.checked;
    try {
      await transfer(url, pin, state, signal, f => { most = Math.max(most, f); report(f); });
      return state.bytes;
    } catch (error) {
      signal?.throwIfAborted();
      const damaged = DAMAGED.includes(error.code);
      const wasResuming = prevChecked > 0 && damaged;
      if (damaged) state.checked = 0;
      if (BUSY.includes(error.status) && busy < WAITS.length) {
        await pause(WAITS[busy++], signal);
        continue;
      }
      if (isOffline()) {
        if (most === 0) throw fault("No internet connection to download model", "offline");
        if (most > before && await backOnline(signal)) {
          before = most;
          continue;
        }
      }
      failures = state.checked > prevChecked || wasResuming ? 1 : failures + 1;
      const tries = damaged ? 1 : WAITS.length;
      if (failures > tries || (error.status && error.status < 500)) throw error;
      await pause(WAITS[failures - 1], signal);
    }
  }
}

export function listOriginAssets(origins) {
  return Object.entries(origins).flatMap(([key, { base, repo = "onnx-community/" + key, revision, files }]) =>
    Object.entries(files).map(([file, pin]) => ({
      key,
      file,
      path: `${key}/${file}`,
      url: (base ?? `https://huggingface.co/${repo}/resolve/${revision}/`) + file,
      bytes: pin.bytes,
      gzip: pin.gzip,
      pin,
    })));
}

export async function fetchOriginAsset(origins, key, file, cacheName, signal, progress, note) {
  signal?.throwIfAborted();
  const entry = origins[key];
  const pin = entry?.files?.[file];
  if (!pin) throw fault("Unknown model download", "bad_format");
  if (!globalThis.crypto?.subtle) throw fault("Model download cannot be verified without Web Crypto", "not_supported");
  const repo = entry.repo || "onnx-community/" + key;
  const url = (entry.base ?? `https://huggingface.co/${repo}/resolve/${entry.revision}/`) + file;
  let shown = -1;
  const report = f => { if (f >= 1 || f - shown >= 0.005) progress?.(shown = f); };
  report(0);
  const bytes = await cachedModel(
    url,
    integrityOf(pin.sha256),
    pin.bytes,
    signal,
    () => downloadPinned(url, pin, signal, f => report(f * 0.99)),
    cacheName,
    note,
  );
  signal?.throwIfAborted();
  report(1);
  return bytes;
}
