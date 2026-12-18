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
  const hashed = performance.now();
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  if ("sha256-" + btoa(String.fromCharCode(...hash)) !== spec.options.integrity)
    throw tagError(withCode(Error("Model download integrity mismatch"), "hash_mismatch"), "model_verify");
  load?.mark("verify_done", {}, performance.now() - hashed);
  return bytes;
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

