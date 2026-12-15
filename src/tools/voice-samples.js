import { assetBase } from "./examples.js";
import { packVoice } from "./voice-pcm.js";

const BASE = assetBase + "/examples/speech/v1/";
let decoder, decoderCtor, timingFetch;
const timingCache = new Map();

// Only bundled scripts have a recording. Never send a draft or its hash.
// Keep sentence boundaries from the original Kokoro output for seek and replay.
export async function recordedSpeech(voice, script, count, controller) {
  const key = voice + "-" + script;
  const timingPath = voice.startsWith("quick_") ? "timing.json?quick=1" : "timing.json";
  const timeout = setTimeout(() => controller.abort(), 1800);
  // Share the existing Clear cache lifecycle. Only public examples go here.
  let cache;
  const pending = [];
  async function load(path) {
    // Older manifests lack the four quick readers. Keep the original
    // URL for cached studio recordings, including offline playback.
    const url = BASE + path;
    const hit = await cache?.match(url).catch(() => null);
    if (hit) return hit;
    const response = await fetch(url, { signal: controller.signal, priority: "high" });
    if (!response.ok) throw Error("Missing recording");
    if (cache) pending.push([url, response.clone()]);
    return response;
  }
  try {
    try { cache = await caches.open("tooldrawer-sample-v1"); } catch {}
    if (timingFetch !== fetch) {
      timingCache.clear();
      timingFetch = fetch;
    }
    let timings = timingCache.get(timingPath);
    let bytes;
    if (timings) {
      if (timings[key]?.length !== count) return;
      bytes = await load(key + ".mp3").then(r => r.arrayBuffer());
    } else {
      [timings, bytes] = await Promise.all([
        load(timingPath).then(r => r.json()),
        load(key + ".mp3").then(r => r.arrayBuffer()),
      ]);
    }
    const lengths = timings?.[key];
    if (lengths?.length !== count || controller.signal.aborted) return;
    if (decoderCtor !== OfflineAudioContext) decoder = new (decoderCtor = OfflineAudioContext)(1, 1, 24000);
    const decoded = await decoder.decodeAudioData(bytes);
    if (controller.signal.aborted) return;
    const pcm = decoded.getChannelData(0);
    // WebKit keeps the 24 kHz MP3 encoder padding: one 576-sample
    // frame at the front and one to two at the end. Chrome trims it.
    let expected = 0;
    for (const n of lengths) expected += n;
    const extra = pcm.length - expected;
    if (extra < -1200 || extra > 1728) return;
    let offset = extra >= 1152 && pcm.length % 576 === 0 ? 576 : 0;
    const clips = lengths.map(n => packVoice(pcm.subarray(offset, offset += n), 24000));
    if (controller.signal.aborted) return;
    timingCache.set(timingPath, timings);
    // Never cache a corrupt or incomplete response.
    for (const [url, response] of pending) cache.put(url, response).catch(() => {});
    return clips;
  } catch {
    // Missing asset, offline or unsupported decoder. Use normal synthesis.
  } finally {
    clearTimeout(timeout);
  }
}
