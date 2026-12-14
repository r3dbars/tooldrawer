import { assetBase } from "./examples.js";
import { packVoice } from "./voice-pcm.js";

// Only bundled scripts have a recording. Never send a draft or its hash.
// Keep sentence boundaries from the original Kokoro output for seek and replay.
export async function recordedSpeech(voice, script, count, controller) {
  const base = assetBase + "/examples/speech/v1/";
  const key = voice + "-" + script;
  const timeout = setTimeout(() => controller.abort(), 1800);
  // Share the existing Clear cache lifecycle. Only public examples go here.
  let cache;
  const pending = [];
  async function load(path) {
    // Older manifests lack the four quick readers. Keep the original
    // URL for cached studio recordings, including offline playback.
    const hit = await cache?.match(base + path).catch(() => null);
    if (hit) return hit;
    const response = await fetch(base + path, { signal: controller.signal, priority: "high" });
    if (!response.ok) throw Error("Missing recording");
    if (cache) pending.push([base + path, response.clone()]);
    return response;
  }
  try {
    try { cache = await caches.open("tooldrawer-sample-v1"); } catch {}
    const [timings, bytes] = await Promise.all([
      load(voice.startsWith("quick_") ? "timing.json?quick=1" : "timing.json").then(r => r.json()),
      load(key + ".mp3").then(r => r.arrayBuffer()),
    ]);
    const lengths = timings[key];
    if (lengths?.length !== count) return;
    const decoded = await new OfflineAudioContext(1, 1, 24000).decodeAudioData(bytes);
    const pcm = decoded.getChannelData(0);
    if (Math.abs(lengths.reduce((a, b) => a + b, 0) - pcm.length) > 1200) return;
    let offset = 0;
    const clips = lengths.map(n => {
      const start = offset;
      offset += n;
      return packVoice(pcm.subarray(start, offset), 24000);
    });
    if (controller.signal.aborted) return;
    // Never cache a corrupt or incomplete response.
    for (const [url, response] of pending) cache.put(url, response).catch(() => {});
    return clips;
  } catch {
    // Missing asset, offline or unsupported decoder. Use normal synthesis.
  } finally {
    clearTimeout(timeout);
  }
}
