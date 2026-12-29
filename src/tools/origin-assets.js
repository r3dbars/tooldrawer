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
import { keepBlocks, tidyBlocks } from "./kept-parts.js";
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
import copies from "./our-copies.json" with { type: "json" };

const BLOCK = BLOCK_BYTES;
const STALLED_MS = 20_000;
const BUSY = [408, 425, 429];
const WAITS = [500, 2000, 5000, 10000];
const DAMAGED = ["hash_mismatch", "size_mismatch", "decompress_failed"];
const OFFLINE_MS = 60_000;

// SHA-256 of the pinned files that scripts/upload-copies.mjs has put on our own host
// and read back. A file listed here comes from our copy first and its publisher second.
// The website alone reads this list, so filling it changes nothing in the npm package.
export const OUR_COPIES = new Set(copies.files);

// Where one pinned file can come from, best first.
export const targetsFor = (key, entry, fileName, { mirrored = false } = {}) => buildTargetPlan({
  key, entry, fileName, file: entry.files[fileName],
  mirrored: mirrored || OUR_COPIES.has(entry.files[fileName].sha256),
});

// What this page or worker has learned about each host. A job asks for up to twenty
// files, and only the first should have to wait for a host that is down.
const AVOID_MS = 5 * 60_000;
const troubled = new Map(), arrived = new Map(), compared = new Map();
const hostOf = target => new URL(target.url).host;
const recent = (map, host, ms) => performance.now() - (map.get(host) ?? -Infinity) < ms;
const avoided = host => recent(troubled, host, AVOID_MS);
const avoid = host => troubled.set(host, performance.now());
const troubledLast = targets => [...targets.filter(t => !avoided(hostOf(t))), ...targets.filter(t => avoided(hostOf(t)))];
export function forgetHosts() { for (const map of [troubled, arrived, compared]) map.clear(); }

// A host can be too slow without ever stalling. When all files from it together
// arrive below `floor`, time a piece of this file from the other host. Leave only if that is
// clearly faster, so a person whose own connection is slow stays where they are.
const PACE = { every: 10_000, floor: 1_000_000, sample: 3000, faster: 3, again: 60_000 };

export const fault = (message, code, status) => Object.assign(Error(message), status ? { code, status } : { code });

export async function sha256Hex(bytes) {
  if (!globalThis.crypto?.subtle) throw fault("Model download cannot be verified without Web Crypto", "not_supported");
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(hash, b => b.toString(16).padStart(2, "0")).join("");
}

// Edit and Reframe pin the same speech detector. Check the other bucket
// inside cachedModel's lock, leaving its owner's copy untouched.
export async function borrowedAsset(bucket, url, pin) {
  try {
    const hit = await globalThis.caches?.match(url, { cacheName: bucket });
    if (hit?.status !== 200) return;
    const bytes = new Uint8Array(await hit.arrayBuffer());
    if (bytes.length === pin.bytes && await sha256Hex(bytes) === pin.sha256) return bytes;
  } catch { /* A blocked or damaged copy must not prevent a normal download. */ }
}

function integrityOf(hex) {
  return "sha256-" + btoa(String.fromCharCode(...hex.match(/../g).map(x => parseInt(x, 16))));
}

const pause = (ms, signal) => new Promise((resolve, reject) => {
  signal?.throwIfAborted();
  const stop = () => { clearTimeout(timer); reject(signal.reason); };
  const timer = setTimeout(() => { signal?.removeEventListener("abort", stop); resolve(); }, ms);
  signal?.addEventListener("abort", stop, { once: true });
});

const isOffline = () => globalThis.navigator?.onLine === false;

async function backOnline(signal) {
  for (let waited = 0; isOffline() && waited < OFFLINE_MS; waited += 1000) await pause(1000, signal);
  return !isOffline();
}

async function watchPace(host, other, pin, state, controller, pace) {
  const { signal } = controller, seen = () => arrived.get(host) ?? 0;
  const leave = () => { avoid(host); controller.abort(fault("Model download was too slow", "timeout")); };
  for (;;) {
    const before = seen(), began = performance.now();
    await pause(pace.every, signal);
    if (avoided(hostOf(other))) continue;
    // Another file already found this host too slow.
    if (avoided(host)) return leave();
    if ((seen() - before) * 1000 / Math.max(pace.every, performance.now() - began) >= pace.floor) continue;
    if (pin.bytes - state.checked < BLOCK / 4 || recent(compared, host, pace.again)) continue;
    compared.set(host, performance.now());
    const from = seen(), started = performance.now(), probe = new AbortController();
    const stop = () => probe.abort();
    const timer = setTimeout(stop, pace.sample);
    signal.addEventListener("abort", stop, { once: true });
    let got = 0;
    try {
      const response = await fetch(other.url, {
        cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer", signal: probe.signal,
        headers: { Range: `bytes=${state.checked}-${Math.min(state.checked + BLOCK, pin.bytes) - 1}` },
      });
      if (response.ok) for await (const chunk of chunks(response.body)) {
        got += chunk.length;
        if (got >= BLOCK) break;
      }
    } catch { /* The time is up, or the other host is no better. */ } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      stop();
    }
    signal.throwIfAborted();
    const ms = Math.max(1, performance.now() - started);
    if (got > 65_536 && got / ms > pace.faster * (seen() - from) / ms) return leave();
  }
}

// Safari cannot loop over a stream itself.
async function* chunks(body) {
  const reader = body.getReader();
  try {
    for (let part; !(part = await reader.read()).done;) yield part.value;
  } finally { reader.cancel().catch(() => {}); }
}

async function transferOnce(target, pin, state, signal, report, stalledMs, other, pace, kept) {
  const url = typeof target === "string" ? target : target.url;
  const requestedGzip = Boolean(typeof target === "object" && target.gzip);
  const controller = new AbortController();
  const cancel = () => controller.abort(signal.reason);
  const host = hostOf({ url });
  signal?.addEventListener("abort", cancel, { once: true });
  let reader;
  // A wrapped fetch or decompression stream may ignore its fetch signal.
  // Bound each outstanding read independently, including nested gzip reads.
  const network = async work => {
    const timer = setTimeout(() => controller.abort(fault("Model download timed out", "timeout")), stalledMs);
    const { signal: active } = controller;
    let stop;
    try {
      const result = await Promise.race([work, new Promise((_, reject) => {
        stop = () => reject(active.reason);
        if (active.aborted) stop();
        else active.addEventListener("abort", stop, { once: true });
      })]);
      active.throwIfAborted();
      return result;
    } finally {
      clearTimeout(timer);
      active.removeEventListener("abort", stop);
    }
  };
  if (other) watchPace(host, other, pin, state, controller, pace).catch(() => {});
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
    reader = response.body.getReader();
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
      arrived.set(host, (arrived.get(host) ?? 0) + value.length);
      report?.(used / bytes.length);
      signal?.throwIfAborted();
      while (state.checked < used) {
        const end = Math.min(state.checked + BLOCK, bytes.length);
        if (used < end) break;
        const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes.subarray(state.checked, end)));
        signal?.throwIfAborted();
        if (btoa(String.fromCharCode(...hash)) !== pin.parts[state.checked / BLOCK]) {
          throw fault("Corrupt model download: checksum mismatch", "hash_mismatch");
        }
        state.checked = end;
      }
      kept?.add(bytes, state.checked);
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
    reader?.cancel().catch(() => {});
    throw cause;
  } finally {
    signal?.removeEventListener("abort", cancel);
    controller.abort(); // Ends watchPace.
  }
}

// Reusable block-verifying, Range-resuming downloader.
// `targetsOrUrl` may be a single pinned URL string or an ordered target plan
// from buildTargetPlan (mirror_gzip -> mirror -> origin).
// Every address gets one try. Then the ones that may still work take turns, with a
// wait before each try. Verified blocks carry over from one host to the next.
// `keep` ({ bucket, url }, where the whole file will be saved) lets a later call go
// on from the blocks this one checked, from either host, see kept-parts.js.
export async function downloadVerifiedAsset(
  targetsOrUrl,
  pin,
  signal,
  report,
  { allowDownload, offline, stalledMs = STALLED_MS, checkOffline = true, retryBusy = true, pace = PACE, keep } = {},
) {
  signal?.throwIfAborted();
  if (offline) throw fault("Model download disabled offline", "offline");
  if (allowDownload !== true) throw fault("Skipped uncached model download", "cancelled");
  const targets = Array.isArray(targetsOrUrl)
    ? targetsOrUrl
    : [{ kind: "origin", url: targetsOrUrl, gzip: false }];
  const state = { bytes: new Uint8Array(pin.bytes), checked: 0 };
  let kept = keep && pin.parts?.length > 1 ? await keepBlocks(keep, pin, BLOCK) : undefined;
  let resumed = state.checked = await kept?.restore(state.bytes, signal) ?? 0;
  if (resumed === pin.bytes) {
    // Only the end was lost: every block is here, and the whole file was not saved.
    await kept.drop();
    if (await sha256Hex(state.bytes) === pin.sha256) return state.bytes;
    resumed = state.checked = 0;
  }
  if (resumed) report?.(resumed / pin.bytes);
  const damaged = new Map();
  let untried = troubledLast(targets), again = [];
  // Only a newly verified block renews the budget. A server ignoring Range
  // can repeatedly send (and lose) the same prefix.
  let furthest = resumed, failures = 0, misfit = false, received = false, waitedOffline = false, resumeReset = false, lastError;
  for (;;) {
    signal?.throwIfAborted();
    const target = untried.shift() ?? again.shift();
    if (!target) throw lastError ?? fault("Model download failed", "fetch_failed");
    // A compressed copy cannot continue from a verified prefix.
    if (target.gzip && state.checked > 0) continue;
    const host = hostOf(target);
    const other = [...untried, ...again].find(t => !t.gzip && hostOf(t) !== host);
    let arrivedHere = false;
    try {
      await transferOnce(target, pin, state, signal, f => { received = arrivedHere = true; report?.(f); },
        other ? Math.min(stalledMs, 12_000) : stalledMs, other, pace, kept);
      signal?.throwIfAborted();
      troubled.delete(host);
      await kept?.drop();
      return state.bytes;
    } catch (error) {
      signal?.throwIfAborted();
      lastError = error;
      const busy = BUSY.includes(error.status);
      const refused = error.status && error.status < 500 && !busy;
      const wrong = DAMAGED.includes(error.code);
      // The host itself is in trouble, not this one file. Try the other one first, now
      // and for the rest of this job's files.
      if (error.code === "timeout" || busy || error.status >= 500 || !arrivedHere && !refused && !wrong) {
        avoid(host);
        untried = troubledLast(untried);
      }
      if (state.checked > furthest) {
        furthest = state.checked;
        failures = 0;
        waitedOffline = false;
      }
      const reset = error.rangeMismatch && !resumeReset;
      if (reset) resumeReset = true;
      if (error.status === 416 || wrong) misfit = true;
      if (wrong && !reset) damaged.set(target, (damaged.get(target) ?? 0) + 1);
      if (!target.gzip && !refused && !(busy && !retryBusy) && !(damaged.get(target) > 1)) again.push(target);
      if (untried.length) continue;
      if (!again.length || ++failures > WAITS.length) {
        // Kept blocks must never make a file fail that would arrive from the
        // start. If no host could go on from them, begin again without them.
        if (!resumed || !misfit || furthest > resumed) throw error;
        await kept.drop();
        kept = undefined;
        furthest = failures = resumed = state.checked = 0;
        damaged.clear();
        untried = troubledLast(targets);
        again = [];
        continue;
      }
      if (checkOffline && isOffline()) {
        if (!received || waitedOffline || !await backOnline(signal))
          throw fault("No internet connection to download model", "offline");
        waitedOffline = true;
        continue;
      }
      await pause(WAITS[failures - 1], signal);
    }
  }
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

// Read and verify saved bytes by default. Only an authorized job may set
// allowDownload: true for this call. Offline also forbids repairs on a miss.
export async function fetchOriginAsset(origins, key, file, cacheName, { signal, progress, note, allowDownload, offline } = {}) {
  signal?.throwIfAborted();
  const entry = origins[key];
  const pin = entry?.files?.[file];
  if (!pin) throw fault("Unknown model download", "bad_format");
  if (!globalThis.crypto?.subtle) throw fault("Model download cannot be verified without Web Crypto", "not_supported");
  const url = originUrlOf(key, entry, file);
  const targets = targetsFor(key, entry, file);
  tidyBlocks(cacheName, listOriginAssets(origins).map(asset => asset.url));
  let shown = -1;
  const report = f => { if (f >= 1 || f - shown >= 0.005) progress?.(shown = f); };
  report(0);
  const bytes = await cachedModel(
    url,
    integrityOf(pin.sha256),
    pin.bytes,
    signal,
    () => downloadVerifiedAsset(targets, pin, signal, f => report(f * 0.99), { allowDownload, offline, keep: { bucket: cacheName, url } }),
    cacheName,
    note,
  );
  signal?.throwIfAborted();
  report(1);
  return bytes;
}
