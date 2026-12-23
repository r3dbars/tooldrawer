import { assetBase } from "./asset-base.js";
import { sampleBucket } from "./model-storage.js";
import { packVoice } from "./voice-pcm.js";
import { reportError } from "../ui/metrics.js";

function report(stage, error, err_site) {
  try { reportError(stage, error, { tool: "voice", err_site }); } catch {}
}
const fixed = (message, code, name) => Object.assign(new Error(message), { code }, name ? { name } : {});
let cacheFailed = false;

// Only bundled scripts have a recording. Never send a draft or its hash.
// Keep sentence boundaries from the original Kokoro output for seek and replay.
export async function recordedSpeech(voice, script, count, controller) {
  // Rosie and Bruno were recorded again to keep their last words. Browsers hold these
  // files for a year, so new audio needs a new folder. Panels already open still use v1.
  const v2 = voice === "quick_rosie" || voice === "quick_bruno";
  const base = assetBase + "/examples/speech/" + (v2 ? "v2/" : "v1/");
  const key = voice + "-" + script;
  let timedOut = false, stage = "network";
  const timeout = setTimeout(() => { timedOut = true; controller.abort(); }, 1800);
  // Share the existing Clear cache lifecycle. Only public examples go here.
  let cache;
  const pending = [];
  async function load(path) {
    // Older manifests lack the four quick readers. Keep the original
    // URL for cached studio recordings, including offline playback.
    const hit = await cache?.match(base + path).catch(() => null);
    if (hit) return hit;
    const response = await fetch(base + path, { signal: controller.signal, priority: "high" });
    if (!response.ok) throw Object.assign(Error("Missing recording"), { status: response.status });
    if (cache) pending.push([base + path, response.clone()]);
    return response;
  }
  try {
    try { cache = await caches.open(sampleBucket); } catch (error) {
      // Sandboxed frames often have no Cache Storage. Report it once.
      if (!cacheFailed) report("storage", error, "voice_sample_cache");
      cacheFailed = true;
    }
    const [timings, bytes] = await Promise.all([
      load(!v2 && voice.startsWith("quick_") ? "timing.json?quick=1" : "timing.json").then(r => r.json()),
      load(key + ".mp3").then(r => r.arrayBuffer()),
    ]);
    const lengths = timings[key];
    if (lengths?.length !== count || controller.signal.aborted) return;
    stage = "playback";
    const decoded = await new OfflineAudioContext(1, 1, 24000).decodeAudioData(bytes);
    if (controller.signal.aborted) return;
    const pcm = decoded.getChannelData(0);
    // WebKit keeps the 24 kHz MP3 encoder padding: one 576-sample
    // frame at the front and one to two at the end. Chrome trims it.
    const extra = pcm.length - lengths.reduce((a, b) => a + b, 0);
    if (extra < -1200 || extra > 1728) {
      report("playback", fixed("Recorded sample length did not match its timing", "size_mismatch"));
      return;
    }
    let offset = extra >= 1152 && pcm.length % 576 === 0 ? 576 : 0;
    const clips = lengths.map(n => {
      const start = offset;
      offset += n;
      return packVoice(pcm.subarray(start, offset), 24000);
    });
    if (controller.signal.aborted) return;
    // Never cache a corrupt or incomplete response.
    for (const [url, response] of pending) cache.put(url, response).catch(error => report("storage", error, "voice_sample_cache"));
    pending.length = 0;
    return clips;
  } catch (error) {
    // Missing asset, offline or unsupported decoder. Use normal synthesis.
    // A caller's abort (a new voice or text) is not a failure.
    if (timedOut) report(stage, fixed("Recorded sample timed out", "timeout", "TimeoutError"));
    else if (!controller.signal.aborted) report(stage, error);
  } finally {
    clearTimeout(timeout);
    // Release copies kept for the cache when this recording is not stored.
    for (const [, response] of pending) response.body?.cancel().catch(() => {});
  }
}
