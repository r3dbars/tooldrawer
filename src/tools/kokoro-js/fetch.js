// Verified model downloads for the pinned JavaScript engines (Kokoro voice,
// Moonshine speech). No text, audio or voice data is sent to the host.
import { recordError, tagError, withCode } from "./telemetry.js";

// The content-addressed mirror copy of a manifest file, with its SRI digest.
export function mirrorSpec(file) {
  const hex = file.sha256;
  let bin = "";
  for (let i = 0; i < hex.length; i += 2) {
    bin += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16));
  }
  return {
    url: "https://models.tooldrawer.app/v1/" + hex + ".bin",
    options: {
      integrity: "sha256-" + btoa(bin),
      credentials: "omit",
    },
    bytes: file.bytes,
  };
}

// Native fetch integrity also works in opaque workers with no SubtleCrypto.
// No script, voiceover text or audio is sent to the model or dictionary host.
// Native fetch integrity can buffer the entire response before exposing a
// reader. Where Web Crypto is available, verify before parsing instead.
// `load` is an optional loadRecorder for telemetry. It never changes the transfer.
export async function downloadModel(spec, signal, progress, load) {
  const response = await fetch(spec.url, {
    credentials:"omit", referrerPolicy:"no-referrer", signal, cache:spec.options.cache,
  });
  if (!response.ok || !response.body)
    throw withCode(Error("Model download failed"), response.ok ? "not_supported" : undefined, response.status);
  const reader = response.body.getReader();
  const bytes = new Uint8Array(spec.bytes);
  let offset = 0, reported = 0;
  for (;;) {
    const {value, done} = await reader.read();
    if (done) break;
    if (offset + value.length > bytes.length) {
      await reader.cancel();
      throw withCode(Error("Model download too large"), "size_mismatch");
    }
    bytes.set(value, offset);
    offset += value.length;
    if (offset - reported >= 500000 || offset === bytes.length) {
      progress({mb:offset / 1e6});
      reported = offset;
    }
  }
  if (offset !== bytes.length) throw withCode(Error("Model download incomplete"), "truncated");
  load?.mark("fetch_done", {bytes_mb:offset / 1e6, status:response.status, transfer:"stream"});
  await verifyModel(bytes, spec, load);
  return bytes;
}

export async function verifyModel(bytes, spec, load) {
  const hashed = performance.now();
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  if ("sha256-" + btoa(String.fromCharCode(...hash)) !== spec.options.integrity)
    throw tagError(withCode(Error("Model download integrity mismatch"), "hash_mismatch"), "model_verify");
  load?.mark("verify_done", {}, performance.now() - hashed);
}

// HTTP decoding precedes native integrity verification. Pin both representations
// to the same original ONNX bytes, even in cards without Web Crypto.
export async function compressedModel(spec, signal, progress, load, model_id = "kokoro") {
  const read = async url => {
    // The opaque card may have only the browser HTTP cache. The gzip URL
    // includes its digest and native SRI still verifies the decoded model.
    const cache = url !== spec.url ? "force-cache" : "no-store";
    const request = {...spec, url, options:{...spec.options, cache}};
    if (progress && signal && globalThis.crypto?.subtle) return downloadModel(request, signal, progress, load);
    progress?.({phase:"buffered-download", compressed:url !== spec.url});
    return verifiedAsset(request, signal, load);
  };
  try {
    return await read(spec.url + ".gz");
  } catch (error) {
    signal?.throwIfAborted();
    // The uncompressed copy still loads. Keep why the compressed one did not.
    recordError("model_fetch", error, model_id, {fallback:true, transfer:"gzip"});
    return read(spec.url);
  }
}

// Native fetch integrity verifies inside fetch, so there is no separate
// verify stage here. An integrity failure looks like a network error.
export async function verifiedAsset(spec, signal, load) {
  const response = await fetch(spec.url, signal ? {...spec.options, signal, referrerPolicy:"no-referrer"} : spec.options);
  if (!response.ok) throw withCode(Error("Model download failed"), undefined, response.status);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length !== spec.bytes) throw withCode(Error("Model download incomplete"), "truncated");
  load?.mark("fetch_done", {bytes_mb:bytes.length / 1e6, status:response.status, transfer:"native"});
  return bytes;
}


// Small immutable responses may survive in the HTTP cache of a fresh
// scripts-only card. Native SRI checks each decoded part, including cache
// hits, even when the sandbox has no Web Crypto. Never parse a partial file.
export async function piecewiseModel(spec, parts, signal, progress, load) {
  const size = 4 * 1024 * 1024;
  const controller = new AbortController();
  const abort = () => controller.abort(signal.reason);
  signal?.throwIfAborted();
  signal?.addEventListener("abort", abort, {once:true});
  let next = 0, received = 0;
  try {
    if (parts.length !== Math.ceil(spec.bytes / size)) throw Error("Incomplete model manifest");
    const bytes = new Uint8Array(spec.bytes);
    async function lane() {
      while (next < parts.length) {
        controller.signal.throwIfAborted();
        const i = next++, pin = parts[i], offset = i * size;
        const hex = Array.from(atob(pin), c => c.charCodeAt(0).toString(16).padStart(2, "0")).join("");
        const part = await verifiedAsset({
          url:"https://models.tooldrawer.app/v1/" + hex + ".bin.gz",
          options:{integrity:"sha256-" + pin, credentials:"omit", cache:"force-cache"},
          bytes:Math.min(size, spec.bytes - offset),
        }, controller.signal);
        controller.signal.throwIfAborted();
        bytes.set(part, offset);
        received += part.length;
        progress?.({mb:received / 1e6});
      }
    }
    await Promise.all(Array.from({length:4}, lane));
    signal?.throwIfAborted();
    load?.mark("fetch_done", {bytes_mb:received / 1e6, transfer:"parts"});
    if (globalThis.crypto?.subtle) await verifyModel(bytes, spec, load);
    signal?.throwIfAborted();
    return bytes;
  } catch (error) {
    controller.abort();
    signal?.throwIfAborted();
    recordError("model_fetch", error, "kokoro", {fallback:true, transfer:"parts"});
    return compressedModel(spec, signal, progress, load);
  } finally {
    signal?.removeEventListener("abort", abort);
  }
}
