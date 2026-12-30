import { mixRecording, twoSides } from "./stereo-pair.js";
import { NO_AUDIO_TRACK } from "./check-text.js";
import { transport, waveform, playFailed } from "./transport.js";
import { encodeWav } from "./encode-wav.js";
import { AUDIO_ADVICE, mayBeMp4, recordingHeaderProblem, rescueAudio, wavProblem } from "./wav-input.js";
import { resultFile } from "./next-steps.js";
import { el, line, button, nextTask, save } from "./controls.js";
import { outputName } from "./output-name.js";
import { askBeforeLeaving } from "./leaving.js";
import { fallbackFields, wordLoadFailure } from "./inference.js";
import { joinPiece, pauseMeter } from "./pauses.js";
import { voiceMix } from "./voice-mix.js";
import { firstValue, outcome, reportError, modelTimer, setBackend } from "../ui/metrics.js";
import { drawerDiagnostic, modelLabels } from "../telemetry/vocab.js";
import { markReported } from "../telemetry/reported.js";
import { actionKey } from "../ui/components/controls.js";
import { formatTime } from "../ui/components/clock.js";
import { deliveredImport, forgetImport } from "./verified-import.js";
import { loadDenoiser } from "./denoise-simd.js";
import { MAX_BROWSER_AUDIO_MB, MAX_CLEAN_AUDIO_HOURS, MAX_FILE_MB } from "./limits.js";

function arrows(group, back = "ArrowUp", forward = "ArrowDown") {
  group.onkeydown = (e) => {
    if (e.target.tagName !== "BUTTON" || e.altKey || e.metaKey || e.ctrlKey) return;
    if (e.key !== back && e.key !== forward) return;
    e.preventDefault();
    const row = e.target.parentNode === group ? e.target : e.target.parentNode;
    const sibling = e.key === forward ? row.nextElementSibling : row.previousElementSibling;
    if (!sibling) return;
    const target = row === e.target ? sibling : sibling.firstChild;
    target.focus();
    target.click();
  };
}
function play(media) {
  media.play().catch((e) => {
    if (e.name === "AbortError") return;
    media.controls = true;
    // Same classification as the shared player: a blocked play is autoplay_blocked.
    playFailed(e);
  });
}
const CLEAN = "clean-audio";
const since = (start) => Math.round(performance.now() - start);
function quantize(sample) {
  return Math.round(Math.max(-1, Math.min(1, sample)) * 32767);
}
// Minutes of audio take longer than a frame to work through, so let the page run every few
// milliseconds. Pass a signal to stop there once the person cancels or opens another file.
async function inSlices(length, step, work, signal) {
  let slice = performance.now();
  for (let from = 0; from < length; from += step) {
    work(from, Math.min(length, from + step));
    if (performance.now() - slice > 6) {
      await nextTask();
      signal?.throwIfAborted();
      slice = performance.now();
    }
  }
}
// 16-bit samples, interleaved when there are two channels.
async function pcm16(...channels) {
  const count = channels.length, length = channels[0].length, out = new Int16Array(length * count);
  await inSlices(length, 1 << 16, (from, to) => channels.forEach((samples, c) => {
    for (let i = from; i < to; i++) out[i * count + c] = quantize(samples[i]);
  }));
  return out;
}
// The same edit as shortenPauses in pauses.js.
async function shorten(pcm, rate, signal) {
  const meter = pauseMeter(rate);
  await inSlices(pcm.length, rate, (from, to) => meter.push(pcm.subarray(from, to)), signal);
  signal.throwIfAborted();
  const { pieces, length, cuts } = meter.plan();
  if (!cuts) return { cuts };
  const audio = new Float32Array(length);
  let write = 0;
  await inSlices(pieces.length, 1, (n) => {
    const { from, to, into } = pieces[n];
    audio.set(joinPiece(pieces[n], pcm.subarray(from, to), into && pcm.subarray(into, into + to - from)), write);
    write += to - from;
  }, signal);
  return { audio, cuts, removedSeconds: (pcm.length - length) / rate };
}

// Match Original preview loudness to Cleaned across voiced speech frames so A/B
// comparison does not jump louder on noisy Original. Clamped to [0.25, 2.5]
// with a soft peak ceiling so previews never clip; exported WAVs stay untouched.
export function compareGain(clean, original, voice, frameSize, totals = {}) {
  if (!clean?.length || !original?.length || !voice?.length || !frameSize) return 1;
  const n = Math.min(clean.length, original.length);
  let { cleanPower = 0, origPower = 0, count = 0, origPeak = 0 } = totals;
  for (let k = 0; k < voice.length; k++) {
    if (voice[k] <= 0.5) continue;
    const start = k * frameSize;
    const end = Math.min(start + frameSize, n);
    if (end <= start) break;
    let frameClean = 0, frameOrig = 0;
    for (let i = start; i < end; i++) {
      const c = clean[i], o = original[i];
      if (!Number.isFinite(c) || !Number.isFinite(o)) continue;
      frameClean += c * c;
      frameOrig += o * o;
    }
    const len = end - start;
    // Skip frames RNNoise silenced so pauses do not skew speech loudness.
    if (Math.sqrt(frameClean / len) < 0.002) continue;
    cleanPower += frameClean;
    origPower += frameOrig;
    count += len;
  }
  for (let i = 0; i < n; i++) {
    const a = Math.abs(original[i]);
    if (Number.isFinite(a) && a > origPeak) origPeak = a;
  }
  Object.assign(totals, { cleanPower, origPower, count, origPeak });
  if (!count || origPower <= 0 || cleanPower <= 0) return 1;
  const ratio = Math.sqrt(cleanPower / origPower);
  const clamped = Math.max(0.25, Math.min(2.5, ratio));
  const peakCeiling = origPeak > 0 ? (clamped > 1 || origPeak > 1 ? 0.99 / origPeak : 1) : 2.5;
  totals.gain = Math.min(clamped, peakCeiling);
  return totals.gain;
}

// Hosts whose CSP blocks blob: media (ChatGPT, Grok) cannot play <audio src="blob:...">
// and emit MEDIA_ERR_SRC_NOT_SUPPORTED (4) on load or NotSupportedError on play().
// Fall back to direct Web Audio PCM playback using the 48 kHz samples already in memory,
// keeping Original/Cleaned mid-word switching and Shortened playback intact.
function pcmFallback(ctx, player, cleanSamples, originalSamples, rate = 48000, originalGain = 1, stored) {
  const AudioCtx = () => globalThis.AudioContext || globalThis.webkitAudioContext;
  const hasWebAudio = () => typeof AudioCtx() === "function";
  let active = false, mediaReady = false, clearing = false;
  let audioCtx = null, source = null, pairBuf = null, shortBuf = null, shortSamples = null;
  let splitter = null, gains = null;
  let mode = "clean";
  let playing = false, ended = false, offset = 0, startCtxTime = 0, speed = 1, gen = 0;

  const durationFor = (m) => stored ? stored[m].seconds : (m === "shortened" && shortSamples ? shortSamples.length : cleanSamples.length) / rate;
  const currentTime = () => {
    const dur = durationFor(mode);
    if (!playing || !audioCtx) return Math.min(dur, Math.max(0, offset));
    if (stored && source) return Math.min(dur, source.currentTime);
    return Math.min(dur, offset + Math.max(0, (audioCtx.currentTime - startCtxTime) * speed));
  };
  const fire = (type) => {
    try {
      if (typeof player.dispatchEvent === "function" && typeof Event === "function") player.dispatchEvent(new Event(type));
      else player.dispatch?.(type);
    } catch {}
  };
  const stopNode = () => {
    if (!source) return;
    const node = source;
    source = null;
    node.onended = null;
    try { node.stop(); } catch {}
    try { node.disconnect(); } catch {}
  };
  const ensureGraph = () => {
    if (audioCtx?.state === "closed") {
      audioCtx = null;
      pairBuf = shortBuf = splitter = gains = null;
    }
    if (!audioCtx) {
      const Ctx = AudioCtx();
      audioCtx = new Ctx();
      splitter = audioCtx.createChannelSplitter(2);
      gains = [1, 0].map((v, ch) => {
        const g = audioCtx.createGain();
        g.gain.value = v;
        splitter.connect(g, ch);
        g.connect(audioCtx.destination);
        return g;
      });
    }
    if (!stored && !pairBuf) {
      pairBuf = audioCtx.createBuffer(2, cleanSamples.length, rate);
      pairBuf.copyToChannel(cleanSamples, 0);
      if (originalGain === 1) {
        pairBuf.copyToChannel(originalSamples, 1);
      } else {
        const matched = new Float32Array(originalSamples.length);
        for (let i = 0; i < originalSamples.length; i++) {
          matched[i] = Math.max(-1, Math.min(1, originalSamples[i] * originalGain));
        }
        pairBuf.copyToChannel(matched, 1);
      }
    }
    if (!stored && mode === "shortened" && shortSamples && (!shortBuf || shortBuf.length !== shortSamples.length)) {
      shortBuf = audioCtx.createBuffer(1, shortSamples.length, rate);
      shortBuf.copyToChannel(shortSamples, 0);
    }
  };
  const setGains = (channel) => {
    if (!gains || !audioCtx) return;
    const now = audioCtx.currentTime;
    gains.forEach(({ gain: g }, i) => {
      const target = Number(channel === i);
      if (!playing) g.setValueAtTime(target, now);
      else g.setTargetAtTime(target, now, 0.003);
    });
  };
  const startNode = (myGen) => {
    if (stored) {
      setGains(mode === "original" ? 1 : 0);
      source = stored.stream(audioCtx, gains, mode, offset, () => {
        if (myGen !== gen || !playing) return;
        offset = durationFor(mode);
        playing = false;
        ended = true;
        fire("pause");
        fire("ended");
        if (myGen === gen) audioCtx.suspend().catch(() => {});
      }, error => {
        if (myGen !== gen) return;
        fbPause();
        playFailed(error);
      }, speed);
      return;
    }
    const buf = mode === "shortened" ? shortBuf : pairBuf;
    const node = audioCtx.createBufferSource();
    node.buffer = buf;
    if (node.playbackRate) node.playbackRate.value = speed;
    if (mode === "shortened") node.connect(audioCtx.destination);
    else {
      setGains(mode === "original" ? 1 : 0);
      node.connect(splitter);
    }
    source = node;
    startCtxTime = audioCtx.currentTime;
    const startAt = Math.min(Math.max(0, offset), buf.duration);
    node.onended = () => {
      try { node.disconnect(); } catch {}
      if (source !== node || !playing || myGen !== gen) return;
      source = null;
      playing = false;
      offset = buf.duration;
      ended = true;
      fire("pause");
      fire("ended");
      if (myGen === gen && audioCtx && audioCtx.state !== "closed") audioCtx.suspend?.().catch(() => {});
    };
    node.start(0, startAt);
  };
  const fbPlay = () => {
    if (playing) return Promise.resolve();
    if (!hasWebAudio()) return Promise.reject(Object.assign(new Error("AudioContext unavailable"), { name: "NotSupportedError" }));
    const dur = durationFor(mode);
    const replay = offset >= dur - 0.01;
    if (replay) offset = 0;
    ended = false;
    try { ensureGraph(); } catch (err) { return Promise.reject(err); }
    const myGen = ++gen;
    // A pending suspend can still show "running" after a seek or pause.
    const resuming = typeof audioCtx.resume === "function"
      ? Promise.resolve(audioCtx.resume()) : Promise.resolve();
    return resuming.then(() => {
      if (myGen !== gen || !active) return;
      if (offset >= durationFor(mode)) {
        fbPause();
        ended = true;
        fire("ended");
        return;
      }
      playing = true;
      startNode(myGen);
      fire("play");
      fire("playing");
    });
  };
  const fbPause = () => {
    gen++;
    if (audioCtx && audioCtx.state !== "closed") audioCtx.suspend?.().catch(() => {});
    if (!playing) return;
    offset = currentTime();
    stopNode();
    playing = false;
    fire("pause");
  };
  const fbSeek = (t) => {
    const dur = durationFor(mode);
    offset = Math.max(0, Math.min(dur, Number.isFinite(t) ? t : 0));
    ended = false;
    fire("seeking");
    if (playing && audioCtx) {
      const myGen = ++gen;
      stopNode();
      if (offset >= dur) {
        playing = false;
        ended = true;
        fire("seeked");
        fire("pause");
        fire("ended");
        return;
      }
      startNode(myGen);
    }
    fire("seeked");
  };
  const activate = () => {
    if (active) return;
    active = true;
    clearing = true;
    try {
      const prevSrc = player.getAttribute?.("src");
      player.pause();
      if (prevSrc) {
        if (prevSrc.startsWith("blob:")) URL.revokeObjectURL(prevSrc);
        player.removeAttribute("src");
        player.load?.();
      }
    } finally {
      clearing = false;
    }
    player.dataset.stream = "1";
    player.dataset.source = "clean-audio";
    Object.defineProperties(player, {
      paused: { configurable: true, get: () => !playing },
      ended: { configurable: true, get: () => ended },
      currentTime: { configurable: true, get: () => currentTime(), set: (t) => fbSeek(t) },
      duration: { configurable: true, get: () => durationFor(mode) },
      playbackRate: {
        configurable: true,
        get: () => speed,
        set: (v) => {
          const next = Number.isFinite(v) && v > 0 ? v : 1;
          if (playing && audioCtx) {
            offset = currentTime();
            startCtxTime = audioCtx.currentTime;
          }
          // Stored windows already have start times at the old speed.
          const reschedule = stored && playing && next !== speed && offset < durationFor(mode);
          speed = next;
          if (reschedule) {
            stopNode();
            startNode(++gen);
          } else if (source?.playbackRate) source.playbackRate.value = next;
          fire("ratechange");
        },
      },
      play: { configurable: true, writable: true, value: fbPlay },
      pause: { configurable: true, writable: true, value: fbPause },
    });
    fire("loadedmetadata");
  };

  const nativePlay = player.play.bind(player);
  player.play = () => nativePlay().catch((err) => {
    if (!active && !mediaReady && err?.name === "NotSupportedError" && hasWebAudio()) {
      activate();
      return fbPlay();
    }
    throw err;
  });

  player.addEventListener("loadedmetadata", () => { if (!active) mediaReady = true; });
  player.addEventListener("error", (event) => {
    if (clearing || active) {
      event?.stopImmediatePropagation?.();
      return;
    }
    if (!mediaReady && player.error && player.error.code !== 3 && hasWebAudio()) {
      event?.stopImmediatePropagation?.();
      activate();
    }
  });
  ctx.cleanup?.(() => {
    gen++;
    stopNode();
    playing = false;
    audioCtx?.close?.().catch?.(() => {});
    audioCtx = null;
  });

  return {
    get active() { return active; },
    select(nextMode, nextSamples) {
      if (nextMode === "shortened" && nextSamples) {
        shortSamples = nextSamples;
        shortBuf = null;
      }
      if (!active) {
        mode = nextMode;
        return false;
      }
      const prevMode = mode;
      const wasPlaying = playing;
      const switchingTimeline = prevMode === "shortened" || nextMode === "shortened";
      mode = nextMode;
      if (switchingTimeline) {
        gen++;
        stopNode();
        playing = false;
        offset = 0;
        ended = false;
        fire("loadedmetadata");
        if (wasPlaying) fbPlay().catch((e) => playFailed(e));
      } else {
        setGains(nextMode === "original" ? 1 : 0);
      }
      return true;
    },
  };
}

// Both versions travel through the same decoder and clock. Split the preview
// into two mono signals so a comparison changes only the mix, even mid-word.
// The audio device starts at once, inside the tap. `src` resolves when the pair
// is built, or to nothing on a chat host that allows native playback only.
function comparison(ctx, player, clean, original, originalGain = 1) {
  let audio, gone = false;
  const failed = (error) => {
    reportError("playback", error, { tool: CLEAN, fallback: true });
    audio?.close();
  };
  try {
    audio = new AudioContext();
    const splitter = audio.createChannelSplitter(2);
    const active = [1, originalGain];
    const levels = [1, 0].map((value, channel) => {
      const node = audio.createGain();
      node.gain.value = value;
      splitter.connect(node, channel);
      node.connect(audio.destination);
      return node.gain;
    });
    // Release the audio device while idle, including when leaving the tool.
    const idle = () => {
      if (player.paused && audio.state !== "closed") audio.suspend().catch(() => {});
    };
    const resume = () => audio.resume().catch(() => {});
    // Safari needs resume inside the tap, before the asynchronous play event.
    if (player.paused) idle();
    else resume();
    player.addEventListener("pause", idle);
    player.addEventListener("play", resume);
    ctx.cleanup?.(() => {
      gone = true;
      player.removeEventListener("pause", idle);
      player.removeEventListener("play", resume);
      audio.close();
    });
    const src = pcm16(clean, original).then((pair) => {
      if (gone) return;
      const url = ctx.url(encodeWav([pair], 48000, 2));
      audio.createMediaElementSource(player).connect(splitter);
      return url;
    }).catch(failed);
    return {
      src, resume,
      select(channel) {
        // Complementary gains avoid a volume bump on correlated speech.
        const now = audio.currentTime;
        levels.forEach((gain, i) => {
          const target = channel === i ? active[i] : 0;
          if (player.paused) gain.setValueAtTime(target, now);
          else gain.setTargetAtTime(target, now, 0.003);
        });
      },
    };
  } catch (error) {
    failed(error);
    return { src: null, resume() {}, select() {} };
  }
}
export const MAX_AUDIO_FILE_BYTES = MAX_BROWSER_AUDIO_MB * 1024 * 1024;
// A decoded recording longer than maxSeconds is refused before it is mixed, so a long file never
// holds a second full-length copy. The person sees `tooLong`; the drawer reports it as too_large.
// With `stereo`, a recording with two different sides comes back as its decoded buffer.
export async function mono(file, rate, maxSeconds = Infinity, tooLong, signal, stereo) {
  signal?.throwIfAborted();
  if (Number.isFinite(file?.size) && file.size > MAX_AUDIO_FILE_BYTES) {
    throw Object.assign(new Error(`Choose a file under ${MAX_BROWSER_AUDIO_MB} MB to open on this device.`), { code: "too_large" });
  }
  const decoder = new OfflineAudioContext(1, 1, rate);
  let buffer, data;
  try {
    data = await file.arrayBuffer();
    signal?.throwIfAborted();
    const problem = wavProblem(data);
    if (problem) throw new DOMException(problem, "EncodingError");
    const canRetry = mayBeMp4(data);
    try {
      buffer = await decoder.decodeAudioData(data);
    } catch (decodeError) {
      signal?.throwIfAborted();
      if (!canRetry) throw decodeError;
      // WebKit rejects some iPhone .mov/.mp4 containers in decodeAudioData but
      // decodes their AAC track as standalone ADTS. Re-read only on failure so
      // normal decoding never doubles the file buffer in memory.
      const retry = await file.arrayBuffer().catch(() => null);
      signal?.throwIfAborted();
      const adts = retry ? await rescueAudio(retry, { signal }) : null;
      if (!adts) throw decodeError;
      buffer = await new OfflineAudioContext(1, 1, rate).decodeAudioData(adts);
    }
  } catch (error) {
    signal?.throwIfAborted();
    // Browser messages can include the name of the recording.
    reportError(data ? "input_decode" : "input_read", drawerDiagnostic(error));
    if (AUDIO_ADVICE.includes(error?.message) || error?.message === NO_AUDIO_TRACK) throw markReported(error);
    throw markReported(new DOMException("No readable audio track. Try WAV, MP3 or a video with AAC audio.", "EncodingError"));
  }
  data = null;
  signal?.throwIfAborted();
  if (buffer.length > rate * maxSeconds) throw Object.assign(new Error(tooLong), { code: "too_large" });
  try {
    const pause = async () => {
      await nextTask();
      signal?.throwIfAborted();
    };
    return stereo && await twoSides(buffer, pause) ? buffer : await mixRecording(buffer, pause);
  } catch (error) {
    signal?.throwIfAborted();
    reportError("input_decode", drawerDiagnostic(error));
    if (!buffer.length || !buffer.numberOfChannels) throw markReported(new DOMException("No audio", "EncodingError"));
    throw markReported(error);
  }
}
// firstDenoise: the fresh load's ID until its first frame is timed.
let noiseModel, firstDenoise = false;
// The RNNoise weights are compiled into the pinned package's Wasm.
const DENOISE_LABELS = modelLabels("@shiguredo/rnnoise-wasm@2025.1.5", "bundled", "@shiguredo/rnnoise-wasm@2025.1.5");
// The module fetch is the download; Rnnoise.load() compiles and starts the bundled Wasm.
// The module is pinned in model-files.json ("rnnoise") and comes from the model
// mirror, with its pinned jsDelivr URL as the fallback.
export async function releaseNoise() {
  const { models } = await import("./model-manifest.js");
  await noiseModel?.catch(() => {});
  noiseModel = null;
  firstDenoise = false;
  forgetImport(models.rnnoise);
}

export function prepareNoise(ctx) {
  return noiseModel ??= loadNoiseModel(ctx).catch(error => { noiseModel = null; throw error; });
}

async function loadNoiseModel(ctx) {
  const timer = modelTimer("denoise", { backend: "wasm", ...DENOISE_LABELS });
  const net = {};
  let stage = "model_fetch";
  try {
    timer.mark("start", { tool: CLEAN });
    timer.mark("fetch_start");
    const { models } = await import("./model-manifest.js");
    const { Rnnoise } = await deliveredImport(models.rnnoise, net, (_, received, total, unpacking) => {
      if (!ctx.signal.aborted) ctx.status("Downloading model…", undefined, { received, total, unpacking });
    }, typeof __SITE_BUILD__ !== "undefined", ctx.preloadOnly ? ctx.signal : undefined, ctx.savedOnly);
    timer.mark("fetch_done");
    stage = "model_session";
    const model = await loadDenoiser(Rnnoise);
    timer.mark("session_created");
    timer.done(net.mirror_fallback ? fallbackFields(net.fallback_reason ?? "other") : undefined);
    firstDenoise = timer.load || true;
    return model;
  } catch (error) {
    if (ctx.signal.aborted || error?.code === "cancelled") timer.mark("cancelled", { tool: CLEAN });
    // One before there was a job is a recovery: the job loads the model again.
    else {
      timer.fail(error, stage, { tool: CLEAN, ...(ctx.preloadOnly && { fallback: true }) });
      if (!ctx.preloadOnly) markReported(error);
      await wordLoadFailure(error);
    }
    throw error;
  }
}
async function denoise(ctx, pcm, model, first, source) {
  const state = model.createDenoiseState(),
    size = model.frameSize;
  const frame = new Float32Array(size),
    out = new Float32Array(pcm.length),
    voice = new Float32Array(Math.ceil(pcm.length / size));
  // Work in slices of a few milliseconds and let the page run between them: the panel shares its
  // thread with the page around it (a scroll, a story), which must not stall while it works.
  let slice = performance.now();
  try {
    // Pinned Shiguredo 2025.1.5 delays speech by 960 samples at 48 kHz.
    // Process two padded frames so the final syllable survives at EOF.
    const delay = 2 * size;
    // Short clips can finish before the usual three-second progress tick.
    const stride = typeof __SITE_BUILD__ !== "undefined"
      ? size * Math.max(1, Math.min(300, Math.ceil(pcm.length / size / 100))) : size * 300;
    for (let i = 0; i < pcm.length + delay; i += size) {
      // Reads past the end of a typed array are slow, so pad the last frame instead.
      const read = Math.min(size, pcm.length - i);
      for (let j = 0; j < read; j++) {
        // One infinite sample in a damaged file would silence the model for the rest of it.
        const sample = pcm[i + j] || 0;
        frame[j] = Number.isFinite(sample) ? sample * 32768 : 0;
      }
      if (read < size) frame.fill(0, Math.max(0, read));
      const heard = state.processFrame(frame);
      if (first) {
        first.mark("first_infer", { tool: CLEAN });
        first = null;
      }
      if (i >= delay) {
        for (let j = 0; j < size && i + j - delay < out.length; j++) out[i + j - delay] = frame[j] / 32768;
        if ((i - delay) / size < voice.length) voice[(i - delay) / size] = heard || 0;
      }
      const progress = i % stride === 0;
      if (progress) ctx.status(typeof __SITE_BUILD__ !== "undefined" ? "Reducing noise" : "Quieting background noise…", Math.min(1, i / pcm.length));
      if (progress || performance.now() - slice > 8) {
        await nextTask();
        ctx.signal.throwIfAborted();
        slice = performance.now();
      }
    }
  } catch (error) {
    if (!ctx.signal.aborted) reportError("model_infer", markReported(error), { tool: CLEAN, model_id: "denoise", backend: "wasm" });
    throw error;
  } finally {
    state.destroy();
  }
  // Finish a second of audio at a time. Each pass over ten minutes takes hundreds of milliseconds
  // on a phone.
  const passes = (work) => inSlices(voice.length, 100, work, ctx.signal);
  const mix = voiceMix(out, pcm, voice, size), totals = {};
  await passes(mix.measure);
  await passes(mix.add);
  let silent = true;
  await passes((from, to) => {
    const cleaned = out.subarray(from * size, to * size);
    compareGain(cleaned, pcm.subarray(from * size, to * size), voice.subarray(from, to), size, totals);
    silent &&= !cleaned.some(v => Math.abs(v) > 1e-4);
  });
  await nextTask();
  ctx.signal.throwIfAborted();
  const originalGain = totals.gain ?? 1;
  return showClean(ctx, source, out, pcm, originalGain, silent);
}

async function showClean(ctx, source, out, pcm, originalGain, silent, stored) {
  ctx.measure?.("clean_audio_output", 1, silent ? 1 : 0);
  const report = outcome("audio_control", "clean-audio");
  function version(samples, name) {
    let file = stored?.[name]?.file, encodeMs;
    const filename = outputName(source, name + ".wav");
    return {
      name, filename, samples, plot: waveform(samples), label: "Save " + name + " WAV",
      // The WAV, encoded on first use and kept.
      file() {
        return file ??= (async () => {
          const start = performance.now();
          try {
            const wav = encodeWav([await pcm16(samples)], 48000);
            encodeMs = since(start);
            return new File([wav], filename, { type: "audio/wav" });
          } catch (error) {
            file = undefined;
            reportError("output", error, { tool: CLEAN });
            throw markReported(error);
          }
        })();
      },
      // The WAV encode time, once, on the first save or transcribe after it.
      timing() {
        const ms = encodeMs;
        encodeMs = undefined;
        return ms === undefined ? undefined : { encode_ms: ms };
      },
    };
  }
  const clean = version(out, "clean"), original = version(pcm, "original");
  const player = el("audio"), display = line(clean.plot);
  player.playsInline = true;
  // Attach the Web Audio fallback before transport() so a CSP-blocked blob:
  // load switches cleanly without emitting a spurious unsupported_format error.
  const fallback = pcmFallback(ctx, player, out, pcm, 48000, originalGain, stored);
  // One interleaved comparison would add 1.38 GB at two hours. Switch between
  // the stored files at the same position for long and stereo recordings.
  let mix;
  // `selected` is the pressed button, `loaded` the version in the player. `kept` is what
  // Save and Transcribe use: Original only changes what you hear.
  let shortened, selected = clean, kept = clean, loaded = clean, gone = false;
  ctx.cleanup?.(() => { gone = true; });
  // While a new source loads, the element can report 0 s and paused.
  // Keep the listener's moment until the new source has its metadata.
  let pending = null;
  // Register before transport so a mobile player that ignored the early
  // seek gets its position back before the clock reads the new duration.
  player.onloadedmetadata = () => {
    const time = pending?.time;
    pending = null;
    if (time && Math.abs(player.currentTime - time) > 1 / 48000) player.currentTime = time;
  };
  player.addEventListener("play", () => pending && (pending.playing = true));
  player.addEventListener("pause", () => pending && player.paused && (pending.playing = false));
  const download = actionKey(clean.label, { primary: true });
  download.title = clean.filename;
  // file() and save() report their own errors. The person hears about it beside the
  // player, and every version stays ready to try again.
  function failedNote(message) {
    if (!gone) result.textContent = message;
  }
  // Safe once the newest version is saved: the shortened one while it is offered, else the cleaned
  // one. A sample can be made again with one press, and a silent result holds nothing.
  const saved = new Set();
  const unsaved = () => !ctx.isSample && !silent && !saved.has(shorter.parentNode ? shortened : clean);
  // Switching back to the same recording must not revive an old save or handoff.
  let selection = 0;
  function currentSelection() {
    const version = selection, activation = ctx.activation;
    return () => !gone && !ctx.signal.aborted && version === selection && activation === ctx.activation;
  }
  download.addEventListener("click", async () => {
    const chosen = kept, current = currentSelection();
    let file;
    syncResult(selected);
    try { file = await chosen.file(); } catch {
      if (current()) failedNote("Could not prepare this WAV. Try again.");
      return;
    }
    if (!current()) return;
    report("save_" + chosen.name, chosen.timing());
    try { if (await save(file, chosen.filename)) saved.add(chosen); } catch {
      if (current()) failedNote("Could not save this WAV. Try again.");
    }
  });
  const keys = el("div", "transport td-keys");
  keys.append(download);
  const before = button("Original", () => choose(original)),
    after = button("Cleaned", () => choose(clean)),
    shorter = button("Shortened", () => choose(shortened));
  before.ariaPressed = "false";
  after.ariaPressed = "true";
  const compare = line(before, after);
  compare.setAttribute("role", "group");
  compare.setAttribute("aria-label", "Compare recordings");
  arrows(compare, "ArrowLeft", "ArrowRight");
  // Speech to Text gets one channel when both would be too large.
  const tooLarge = stored && stored.clean.frames * 2 + 44 > MAX_FILE_MB * 2 ** 20;
  const hint = silent ? "The cleaned track sounds silent. Check Original before saving."
    : tooLarge ? `This WAV is over ${MAX_FILE_MB} MB. Save it and split it into shorter parts to transcribe.` : "";
  const result = el("span", "note", hint);
  result.setAttribute("aria-live", "polite");
  function syncResult(next) {
    transcribe.disabled = !!transfer || silent;
    if (next === shortened && shortened?.summary) {
      result.textContent = hint ? `${shortened.summary} ${hint}` : shortened.summary;
    } else {
      result.textContent = hint;
    }
  }
  function choose(next) {
    if (selected === next) return;
    stopEdit();
    report("compare_" + next.name);
    show(next);
    if (!fallback?.select(next.name, next.samples)) return follow(next).catch(() => {
      // The player still holds the last version, so the buttons and Save must name that one.
      if (gone || selected !== next) return;
      show(loaded);
      result.textContent = "Could not open that version. Try again.";
    });
  }
  function show(next) {
    selected = next;
    if (next !== original && next !== kept) {
      selection++;
      transfer = null;
      kept = next;
      download.firstChild.textContent = next.label;
      download.title = next.filename;
    }
    display.replaceChildren(next.plot);
    before.ariaPressed = String(next === original);
    after.ariaPressed = String(next === clean);
    shorter.ariaPressed = String(next === shortened);
    syncResult(next);
  }
  // Move the player to the chosen version. The comparison and a new WAV take
  // a moment to build, and the person may have chosen again by then.
  async function follow(next) {
    if (next === original && !stored) {
      mix ??= comparison(ctx, player, out, pcm, originalGain);
      const pair = await mix.src;
      if (pair) original.src = clean.src = pair;
    }
    const file = !next.src && await next.file();
    if (gone || selected !== next || fallback?.active) return;
    next.src ??= ctx.url(file);
    // Only the shortened edit has a different timeline. Native-only players
    // also need to change files, so preserve their last known position.
    const held = player.src;
    if (next.src !== held) {
      const from = pending ?? { time: player.currentTime, playing: !player.paused };
      const time = loaded === shortened || next === shortened ? 0 : from.time;
      pending = { time, playing: from.playing };
      if (stored) player.volume = next === original ? Math.min(1, originalGain) : Math.min(1, 1 / originalGain);
      player.src = next.src;
      // Start at the held moment even when playback begins before metadata.
      if (time) {
        try { player.currentTime = time; } catch { /* restored at loadedmetadata */ }
      }
      if (from.playing) play(player);
      // The comparison replaces the cleaned preview it was built from.
      if (![clean, original, shortened].some((v) => v?.src === held)) URL.revokeObjectURL(held);
    }
    loaded = next;
    mix?.select(next === original ? 1 : 0);
  }
  let editing;
  function stopEdit() {
    editing?.abort();
    editing = null;
  }
  ctx.cleanup?.(stopEdit);
  const edit = button("Shorten pauses", async () => {
    if (editing) return;
    if (shorter.parentNode) {
      report("undo_shorten");
      choose(clean);
      shorter.remove();
      edit.textContent = "Shorten pauses";
      syncResult(clean);
      return;
    }
    if (!shortened) {
      const start = performance.now();
      let edited;
      const attempt = editing = new AbortController();
      try {
        edited = await (stored ? stored.shorten(attempt.signal) : shorten(out, 48000, attempt.signal));
      } catch (error) {
        if (attempt.signal.aborted) return;
        reportError("output", error, { tool: CLEAN });
        return failedNote("Could not shorten the pauses. Try again.");
      } finally {
        if (editing === attempt) editing = null;
      }
      if (gone || attempt.signal.aborted) return;
      const { audio, cuts, removedSeconds } = edited;
      report("shorten", { count: cuts, ms: since(start) });
      if (!cuts) {
        result.textContent = hint ? `${hint} No long pauses found.` : "No long pauses found.";
        edit.disabled = true;
        return;
      }
      shortened = version(audio, "shortened");
      shortened.summary = (removedSeconds < 60 ? removedSeconds.toFixed(1) + " seconds" : formatTime(removedSeconds)) + " shorter.";
    } else report("shorten");
    compare.append(shorter);
    choose(shortened);
    edit.textContent = "Restore pauses";
    syncResult(shortened);
  });
  const plot = el("div", "plot");
  plot.append(display);
  const deck = transport(player, plot, {
    // A warning there from the start gets its own line, with room for all of it.
    note: hint ? null : result,
    holdClock: () => !!pending,
    onControl(action) {
      // Safari needs resume inside the tap, before the asynchronous play event.
      if (action === "play") mix?.resume();
      report(action);
    },
  });
  if (stored) player.volume = Math.min(1, 1 / originalGain);
  player.src = clean.src = ctx.url(await clean.file());
  if (hint) deck.append(result);
  // Streamed results already have a complete WAV. Never re-encode the
  // waveform peaks.
  let transfer;
  function resetTransfer() {
    transfer = null;
    transcribe.disabled = silent;
  }
  const transcribe = button("Transcribe", async () => {
    if (gone || ctx.signal.aborted || transcribe.disabled) return;
    const chosen = kept, current = currentSelection();
    const attempt = transfer = {};
    transcribe.disabled = true;
    try {
      const file = resultFile(await (stored ? stored.speech(chosen.name) : chosen.file()), chosen.filename);
      if (!current()) return;
      if (!file) throw new Error("Missing recording");
      report("transcribe_" + chosen.name, chosen.timing());
      ctx.openLocal("transcribe", file, current);
    } catch {
      if (current()) result.textContent = "Could not open the recording. Try again or save the WAV.";
    } finally {
      if (transfer === attempt) resetTransfer();
    }
  });
  transcribe.disabled = silent;
  ctx.onInterrupt?.(() => {
    stopEdit();
    if (pending) pending.playing = false;
    resetTransfer();
  });
  const actions = [edit];
  if (typeof ctx.openLocal === "function" && !tooLarge) actions.push(transcribe);
  // Time to first value: the cleaned preview is ready to play.
  firstValue(ctx.tool.id, "first_preview", { model_id: "denoise", backend: "wasm" });
  ctx.guard?.(unsaved);
  askBeforeLeaving(ctx, unsaved);
  ctx.show(compare, deck, keys, line(...actions));
}
export const CLEAN_MAX_SECONDS = 600;
export const LONG_CLEAN_SECONDS = MAX_CLEAN_AUDIO_HOURS * 3600;

async function longDecoder() {
  if (typeof __SITE_BUILD__ !== "undefined") return import("./long-clean.js");
  const { verifiedImport } = await import("./verified-import.js");
  return verifiedImport("https://tooldrawer.app__CLEAN_JS_PATH__", "__CLEAN_JS_HASH__");
}

// Probe without decoding the whole recording. A chat sandbox can block
// media metadata even for a short file, and a hidden tab does not load media
// at all. Inspect the container in both cases.
async function needsStreaming(file, signal) {
  if (file.size > MAX_AUDIO_FILE_BYTES) return true;
  const media = document.createElement("audio");
  const url = URL.createObjectURL(file);
  try {
    const duration = document.hidden ? null : await new Promise(resolve => {
      const done = () => {
        clearTimeout(timeout);
        signal.removeEventListener("abort", done);
        resolve(media.error || media.readyState < 1 ? null : media.duration);
      };
      const timeout = setTimeout(done, 5000);
      signal.addEventListener("abort", done, { once: true });
      media.preload = "metadata";
      media.onloadedmetadata = media.onerror = done;
      media.src = url;
    });
    signal.throwIfAborted();
    if (duration !== null) return !Number.isFinite(duration) || duration > CLEAN_MAX_SECONDS;
    if (file.size <= 256 * 1024) return false;
    const { fitsInMemory } = await longDecoder();
    return !await fitsInMemory(file, CLEAN_MAX_SECONDS);
  } finally {
    media.onloadedmetadata = media.onerror = null;
    media.removeAttribute("src");
    media.load();
    URL.revokeObjectURL(url);
  }
}

export async function soundTool(ctx, file) {
  const problem = await recordingHeaderProblem(file, ctx);
  ctx.signal.throwIfAborted();
  if (problem) throw new DOMException(problem, "EncodingError");
  // RNNoise runs in Wasm on every path, cold or with the model already loaded,
  // so the run names its backend either way.
  setBackend("wasm", undefined, CLEAN);
  const [pcm, model] = await Promise.all([
    (async () => {
      // Both bundled examples are short. Skip their separate duration probe.
      if (!ctx.isSample && typeof HTMLMediaElement !== "undefined" && await needsStreaming(file, ctx.signal)) return null;
      ctx.signal.throwIfAborted();
      try {
        const samples = await mono(file, 48000, CLEAN_MAX_SECONDS, `This recording is over ${MAX_CLEAN_AUDIO_HOURS} hours. Choose a shorter one, or trim it first.`, ctx.signal, !ctx.isSample);
        // A truncated MP3 can still decode. Even the shorter example has
        // over 4.5 seconds of audio. A person's own file may be short or quiet.
        if (ctx.isSample && (samples.length < 4.5 * 48000 || !samples.some(v => Number.isFinite(v) && Math.abs(v) > 1e-4))) {
          throw new DOMException("Sample unavailable", "EncodingError");
        }
        return samples;
      } catch (error) {
        // Variable-rate files can report a duration shorter than the decoded track.
        if (ctx.isSample && error.code === "too_large") throw new DOMException("Sample unavailable", "EncodingError");
        if (typeof HTMLMediaElement !== "undefined" && error.code === "too_large") return null;
        throw error;
      }
    })(),
    prepareNoise(ctx),
  ]);
  ctx.signal.throwIfAborted();
  // Time the first frame after a fresh load on its own, apart from decoding the file.
  const first = firstDenoise ? modelTimer("denoise", { backend: "wasm", ...DENOISE_LABELS,
    load: typeof firstDenoise === "string" ? firstDenoise : undefined }) : null;
  firstDenoise = false;
  // Long recordings, and stereo of any length. Each side is cleaned on its own.
  if (!pcm || pcm.numberOfChannels) {
    const { longClean } = await longDecoder();
    ctx.signal.throwIfAborted();
    const stored = await longClean(ctx, file, model, LONG_CLEAN_SECONDS, nextTask,
      () => first?.mark("first_infer", { tool: CLEAN }), compareGain, pcm);
    ctx.signal.throwIfAborted();
    return showClean(ctx, file.name, stored.clean.peaks, stored.original.peaks, stored.gain, stored.silent, stored);
  }
  // The site keeps only the files a page has loaded. Have this one ready for a stereo file offline.
  if (typeof __SITE_BUILD__ !== "undefined") longDecoder().catch(() => {});
  return denoise(ctx, pcm, model, first, file.name);
}
