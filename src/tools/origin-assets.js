// Shared manifest-driven, mirror-optional downloader for browser tools
// (Edit Video, Add Captions, Reframe Video, Find Video Moments, Identify
// Speakers, Remove Background Music, and all future generated tools).
//
// Checks every 4 MiB block and full SHA-256, resumes across transient drops
// via validated Range requests, supports optional mirror gzip (.bin.gz -> .bin
// -> pinned origin) when a manifest entry sets `mirror: true`, handles stripped
// Content-Encoding via DecompressionStream, and caches in Cache Storage under
// the pinned origin URL so flipping `mirror: true` never invalidates caches.
import { cachedModel } from "./cached-model.js";
import {
  BLOCK_BYTES,
  buildTargetPlan,
  hasGzipEncoding,
  isDecompressError,
  isGzipMagic,
  isMirrored,
  originUrlOf,
  wireBytesOf,
} from "./delivery-policy.js";

const BLOCK = BLOCK_BYTES;
const STALLED_MS = 20_000;
const BUSY = [408, 425, 429];
const WAITS = [500, 2000, 5000, 10000];
const DAMAGED = ["hash_mismatch", "size_mismatch", "decompress_failed"];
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

async function transferOnce(target, pin, state, signal, report, stalledMs) {
  const url = typeof target === "string" ? target : target.url;
  const requestedGzip = Boolean(typeof target === "object" && target.gzip);
  const controller = new AbortController();
  const cancel = () => controller.abort(signal.reason);
  signal?.addEventListener("abort", cancel, { once: true });
  let timer;
  const network = async work => {
    timer = setTimeout(() => controller.abort(fault("Model download timed out", "timeout")), stalledMs);
    try { return await work; } finally { clearTimeout(timer); }
  };
  try {
    const canResume = !requestedGzip && state.checked > 0;
    const response = await network(fetch(url, {
      cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer", signal: controller.signal,
      ...(canResume && { headers: { Range: `bytes=${state.checked}-` } }),
    }));
    if (!response.ok || !response.body) {
      throw fault("Model download failed with HTTP " + response.status, "fetch_failed", response.status);
    }
    if (canResume && response.status === 206) {
      const range = response.headers?.get?.("content-range") || "";
      if (range && !range.startsWith(`bytes ${state.checked}-`)) {
        state.checked = 0;
        throw Object.assign(fault("Unexpected partial model download range", "size_mismatch"), { rangeMismatch: true });
      }
    } else {
      state.checked = 0;
    }

    const gzipHeader = hasGzipEncoding(response.headers);
    let reader = response.body.getReader();
    let pending = null;
    let unpacking = gzipHeader;
    if (requestedGzip && !gzipHeader) {
      let first = null;
      for (;;) {
        const { done, value } = await network(reader.read());
        if (done) break;
        if (!value?.length) continue;
        if (!first) first = value;
        else {
          const merged = new Uint8Array(first.length + value.length);
          merged.set(first, 0);
          merged.set(value, first.length);
          first = merged;
        }
        if (first.length >= 2 || first[0] !== 0x1f) break;
      }
      if (first) {
        if (isGzipMagic(first) && typeof DecompressionStream === "function") {
          unpacking = true;
          const rawReader = reader;
          let sent = false;
          const wire = new ReadableStream({
            async pull(ctrl) {
              if (!sent) { sent = true; ctrl.enqueue(first); return; }
              const res = await network(rawReader.read());
              if (res.done) ctrl.close();
              else if (res.value?.length) ctrl.enqueue(res.value);
            },
            cancel(r) { return rawReader.cancel(r); },
          }, { highWaterMark: 0 });
          reader = wire.pipeThrough(new DecompressionStream("gzip")).getReader();
        } else {
          pending = first;
        }
      }
    }

    const { bytes } = state;
    let used = state.checked;
    for (;;) {
      let done = false, value;
      if (pending) {
        value = pending;
        pending = null;
      } else {
        try {
          ({ done, value } = await network(reader.read()));
        } catch (err) {
          if ((unpacking || requestedGzip) && isDecompressError(err)) {
            throw fault("Corrupt compressed model download", "decompress_failed");
          }
          throw err;
        }
      }
      if (done) break;
      if (!value?.length) continue;
      if (used + value.length > bytes.length) throw fault("Unexpected model download size", "size_mismatch");
      bytes.set(value, used);
      used += value.length;
      report?.(used / bytes.length);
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
    if (pin.sha256 && await sha256Hex(bytes) !== pin.sha256) {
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

// Reusable block-verifying, Range-resuming downloader.
// `targetsOrUrl` may be a single pinned URL string or an ordered target plan
// from buildTargetPlan (mirror_gzip -> mirror -> origin).
export async function downloadVerifiedAsset(
  targetsOrUrl,
  pin,
  signal,
  report,
  { stalledMs = STALLED_MS, checkOffline = true, retryBusy = true } = {},
) {
  const targets = Array.isArray(targetsOrUrl)
    ? targetsOrUrl
    : [{ kind: "origin", url: targetsOrUrl, gzip: false }];
  const state = { bytes: new Uint8Array(pin.bytes), checked: 0 };
  let lastError;
  for (let i = 0; i < targets.length; i++) {
    const target = targets[i];
    const isLast = i === targets.length - 1;
    // Skip gzip targets if we already verified a prefix and can Range-resume raw.
    if (target.gzip && state.checked > 0) continue;
    let busy = 0, most = state.checked / Math.max(1, pin.bytes), before = 0, resumeReset = false;
    for (let failures = 0; ;) {
      const prevChecked = state.checked;
      try {
        await transferOnce(target, pin, state, signal, f => { most = Math.max(most, f); report?.(f); }, stalledMs);
        return state.bytes;
      } catch (error) {
        signal?.throwIfAborted();
        lastError = error;
        const damaged = DAMAGED.includes(error.code);
        const canResetOnce = Boolean(error.rangeMismatch && !resumeReset);
        if (canResetOnce) {
          resumeReset = true;
          state.checked = 0;
        }
        // If another host exists, move to the next target immediately instead of
        // burning retries on a failing mirror or gzip representation.
        if (!isLast) break;
        if (retryBusy && BUSY.includes(error.status) && busy < WAITS.length) {
          await pause(WAITS[busy++], signal);
          continue;
        }
        if (checkOffline && isOffline()) {
          if (most === 0) throw fault("No internet connection to download model", "offline");
          if (most > before && await backOnline(signal)) {
            before = most;
            continue;
          }
        }
        failures = state.checked > prevChecked || canResetOnce ? 1 : failures + 1;
        const tries = damaged ? 1 : WAITS.length;
        if (failures > tries || (error.status && error.status < 500)) throw error;
        await pause(WAITS[failures - 1], signal);
      }
    }
  }
  throw lastError ?? fault("Model download failed", "fetch_failed");
}

export function listOriginAssets(origins) {
  return Object.entries(origins).flatMap(([key, entry]) => {
    const mirrored = isMirrored(entry, false);
    return Object.entries(entry.files).map(([file, pin]) => ({
      key,
      file,
      path: `${key}/${file}`,
      url: originUrlOf(key, entry, file),
      bytes: pin.bytes,
      wireBytes: wireBytesOf(pin, { mirrored }),
      gzip: pin.gzip,
      mirrored,
      pin,
    }));
  });
}

export async function fetchOriginAsset(origins, key, file, cacheName, signal, progress, note) {
  signal?.throwIfAborted();
  const entry = origins[key];
  const pin = entry?.files?.[file];
  if (!pin) throw fault("Unknown model download", "bad_format");
  if (!globalThis.crypto?.subtle) throw fault("Model download cannot be verified without Web Crypto", "not_supported");
  const url = originUrlOf(key, entry, file);
  const targets = buildTargetPlan({ key, entry, fileName: file, file: pin, mirrored: false });
  let shown = -1;
  const report = f => { if (f >= 1 || f - shown >= 0.005) progress?.(shown = f); };
  report(0);
  const bytes = await cachedModel(
    url,
    integrityOf(pin.sha256),
    pin.bytes,
    signal,
    () => downloadVerifiedAsset(targets, pin, signal, f => report(f * 0.99)),
    cacheName,
    note,
  );
  signal?.throwIfAborted();
  report(1);
  return bytes;
}
