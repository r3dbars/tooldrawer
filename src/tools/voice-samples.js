import { assetBase } from "./asset-base.js";
import { sampleBucket } from "./model-storage.js";
import { packVoice } from "./voice-pcm.js";
import { reportError } from "../ui/metrics.js";

function report(stage, error, err_site) {
  try { reportError(stage, error, { tool: "voice", err_site }); } catch {}
}
const fixed = (message, code, name) => Object.assign(new Error(message), { code }, name ? { name } : {});
let cacheFailed = false;

// Chrome can clamp MP3 peaks before we get the floats. Estimate only short
// flat tops (at most half a millisecond) from the adjacent samples. A
// parabola joins the two endpoints with the measured change in slope.
function restorePeak(pcm, start) {
  let end = start + 1;
  while (pcm[end] === pcm[start]) end++;
  if (start < 2 || end + 1 >= pcm.length || end - start < 3 || end - start > 12) return;
  const left = start - 1, width = end - left;
  const rise = pcm[left] - pcm[left - 1], fall = pcm[end + 1] - pcm[end];
  const slope = (pcm[end] - pcm[left]) / width;
  const bend = (rise - fall) / (2 * (width + 1));
  for (let i = 1; i < width; i++) pcm[left + i] = pcm[left] + slope * i + bend * i * (width - i);
}

// The Quick MP3s can overshoot full scale when decoded, or end away from
// zero. packVoice bends the overshoot in with the rest of the voice's peaks.
function finishQuickExample(pcm) {
  for (let i = 0; i < pcm.length; i++) {
    if (Math.abs(pcm[i]) === 1 && pcm[i - 1] !== pcm[i]) restorePeak(pcm, i);
  }
  if (Math.abs(pcm[pcm.length - 1]) > .01) {
    const fade = Math.min(360, pcm.length); // 15 ms at 24 kHz
    for (let i = 0; i < fade; i++) pcm[pcm.length - 1 - i] *= i / fade;
  }
}

// Only bundled scripts have a recording. Never send a draft or its hash.
// Keep sentence boundaries from the original Kokoro output for seek and replay.
// The files hold each voice at its own level. `gain` evens them out, as it does live speech.
export async function recordedSpeech(voice, script, count, controller, gain) {
  // Rosie and Bruno were recorded again to keep their last words. Browsers hold these
  // files for a year, so new audio needs a new folder. Panels already open still use v1.
  const v2 = voice === "quick_rosie" || voice === "quick_bruno";
  const base = assetBase + "/examples/speech/" + (v2 ? "v2/" : "v1/");
  const key = voice + "-" + script;
  const recording = key + ".mp3";
  let timedOut = false, stage = "network";
  const timeout = setTimeout(() => { timedOut = true; controller.abort(); }, 1800);
  // Share the existing Clear cache lifecycle. Only public examples go here.
  let cache;
  const pending = [];
  async function load(path) {
    // Older manifests lack the four quick readers. Keep the original
    // URL for cached studio recordings, including offline playback.
    const hit = await cache?.match(base + path).catch(() => null);
    return { path, cached: !!hit, response: hit || await fetchSample(path) };
  }
  async function fetchSample(path, cacheMode = "default") {
    const response = await fetch(base + path, { signal: controller.signal, priority: "high", cache: cacheMode });
    if (!response.ok) throw Object.assign(Error("Missing recording"), { status: response.status });
    if (cache) pending.push([base + path, response.clone()]);
    return response;
  }
  // A partial MP3 can decode successfully. Treat its duration and the
  // separate timing file as part of the read, with one retry per saved file.
  async function checked(file, read) {
    try {
      return await read(file.response);
    } catch (error) {
      if (!file.cached || controller.signal.aborted ||
          !(error instanceof SyntaxError || error?.name === "EncodingError" || error?.code === "size_mismatch")) throw error;
      report(stage, error);
      stage = "network";
      file.cached = false;
      return read(await fetchSample(file.path, "reload"));
    }
  }
  try {
    try { cache = await caches.open(sampleBucket); } catch (error) {
      // Sandboxed frames often have no Cache Storage. Report it once.
      if (!cacheFailed) report("storage", error, "voice_sample_cache");
      cacheFailed = true;
    }
    const [timing, audio] = await Promise.all([
      load(!v2 && voice.startsWith("quick_") ? "timing.json?quick=1" : "timing.json"),
      load(recording),
    ]);
    async function readTiming(response) {
      const frames = (await response.json())?.[key];
      if (!Array.isArray(frames) || frames.length !== count || frames.some(n => !Number.isSafeInteger(n) || n <= 0))
        throw fixed("Invalid recorded sentence lengths", "size_mismatch");
      return { lengths: frames, total: frames.reduce((a, b) => a + b, 0) };
    }
    let { lengths, total } = await checked(timing, readTiming);
    if (controller.signal.aborted) return;
    const context = new OfflineAudioContext(1, 1, 24000);
    const pcm = await checked(audio, async response => {
      const bytes = await response.arrayBuffer();
      if (controller.signal.aborted) return;
      stage = "playback";
      const samples = (await context.decodeAudioData(bytes)).getChannelData(0);
      // WebKit keeps the 24 kHz MP3 encoder padding: one 576-sample
      // frame at the front and one to two at the end. Chrome trims it.
      const matches = () => samples.length >= total - 1200 && samples.length <= total + 1728;
      // A fresh MP3 can expose stale counts that passed the JSON checks.
      if (!matches() && !audio.cached && timing.cached && !controller.signal.aborted) {
        stage = "network";
        ({ lengths, total } = await readTiming(await fetchSample(timing.path, "reload")));
      }
      if (!matches()) throw fixed("Recorded sample length did not match its timing", "size_mismatch");
      return samples;
    });
    if (controller.signal.aborted) return;
    const extra = pcm.length - total;
    let offset = extra >= 1152 && pcm.length % 576 === 0 ? 576 : 0;
    if (voice.startsWith("quick_")) finishQuickExample(pcm.subarray(offset, offset + total));
    const clips = lengths.map(n => {
      const start = offset;
      offset += n;
      return packVoice(pcm.subarray(start, offset), 24000, gain);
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
