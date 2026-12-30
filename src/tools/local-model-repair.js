// Website library only. Join the observed cache keys to the same pins used
// by the loaders. A cache key ending in /resolve/main/... is never a source.
import { models } from "./model-manifest.js";
import { noisePath } from "./model-storage.js";
import { downloadVerifiedAsset, listOriginAssets, sha256Hex, targetsFor } from "./origin-assets.js";
import upscale from "./upscale-model.json" with { type: "json" };
import { clarityOrigin, videoOrigins } from "./edit-video/assets.js";
import { reframeOrigins } from "./reframe-video/assets.js";
import { momentsOrigins } from "./find-moments/assets.js";
import { speakersOrigins } from "./identify-speakers/assets.js";
import { musicOrigins } from "./remove-music/assets.js";

export function repairSources(origin = globalThis.location?.origin) {
  const sources = new Map();
  for (const manifest of [models, upscale, videoOrigins, clarityOrigin, reframeOrigins, momentsOrigins, speakersOrigins, musicOrigins]) {
    for (const { key, file, url, pin } of listOriginAssets(manifest)) {
      const entry = manifest[key];
      const cacheKey = manifest !== models ? url : key === "rnnoise" ? origin + noisePath + pin.sha256 :
        url.replace("/resolve/" + entry.revision + "/", "/resolve/main/");
      const targets = targetsFor(key, entry, file, { mirrored: manifest === models || manifest === upscale });
      sources.set(cacheKey, { pin, targets });
    }
  }
  return sources;
}

// Hash only on explicit request. A compact model may have either approved
// representation. Never discard the previous copy to make room for a repair.
async function intact(response, pin) {
  if (response?.status !== 200) return false;
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength !== pin.bytes) return false;
  const digest = await sha256Hex(bytes);
  return digest === (response.headers.has("x-tooldrawer-decoded") ? pin.compact?.decoded : pin.sha256);
}

export async function repairFiles({ cache, storage, bucket, files, check, signal, progress, markChanged }) {
  let repaired = 0;
  for (const [url, { pin, targets }] of files) {
    await check(url);
    const previous = await cache.match(url);
    if (await intact(previous, pin)) {
      signal?.throwIfAborted();
      continue;
    }
    await check(url);
    if (!globalThis.crypto?.subtle || globalThis.navigator?.onLine === false) throw Error();
    const data = await downloadVerifiedAsset(targets, pin, signal,
      fraction => progress?.(Math.round(fraction * pin.bytes), pin.bytes), { allowDownload: true });
    // A loader may have restored a same-length copy during the download.
    // Metadata alone cannot detect that case. Leave its verified bytes alone.
    if (previous && await intact(await cache.match(url), pin)) {
      markChanged?.();
      continue;
    }
    // An active job, cancellation or concurrent refill invalidates consent.
    await check(url);
    await cache.put(url, new Response(data, { headers: { "Content-Length": String(pin.bytes) } }));
    markChanged?.();
    if (!await intact(await storage.match(url, { cacheName: bucket }), pin)) throw Error();
    repaired++;
  }
  // A final Cache.put can finish after cancellation. Keep its verified bytes.
  signal?.throwIfAborted();
  return { repaired, checked: files.size };
}
