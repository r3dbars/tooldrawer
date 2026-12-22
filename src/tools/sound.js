import { mixMono } from "./mono.js";
import { mp4AudioToAdts } from "./mp4-audio.js";
import { transport, waveform, playFailed } from "./transport.js";
import { encodeWav } from "./encode-wav.js";
import { el, line, button, outputName, save } from "./controls.js";
import { fallbackFields } from "./inference.js";
import { shortenPauses } from "./pauses.js";
import { voiceSteps } from "./voice-mix.js";
import { firstValue, outcome, reportError, modelTimer, setBackend } from "../ui/metrics.js";
import { modelLabels } from "../telemetry/vocab.js";
import { actionKey } from "../ui/components/controls.js";
import { deliveredImport, forgetImport } from "./verified-import.js";
import { loadDenoiser } from "./denoise-simd.js";

const REPORTED = Symbol.for("td.reported");
function reported(err) {
  try {
    if (err && typeof err === "object" && !err[REPORTED]) Object.defineProperty(err, REPORTED, { value: true });
  } catch {}
  return err;
}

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
function seekTo(media, time, afterLoad = false) {
  // Some mobile players discard seeks made before metadata loads.
  // When swapping src, readyState can still reflect the previous source until
  // the async load starts, so attach loadedmetadata before swapping src.
  if (afterLoad || media.readyState < 1) {
    media.onloadedmetadata = () => {
      media.onloadedmetadata = null;
      media.currentTime = time;
    };
    if (!afterLoad) media.currentTime = time;
  } else {
    media.onloadedmetadata = null;
    media.currentTime = time;
  }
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
export function wav(samples, rate) {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = quantize(samples[i]);
  return encodeWav([out], rate);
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

  const durationFor = (m) => stored ? (stored.clean.file.size - 44) / (rate * 2) : (m === "shortened" && shortSamples ? shortSamples.length : cleanSamples.length) / rate;
  const currentTime = () => {
    const dur = durationFor(mode);
    if (!playing || !audioCtx) return Math.min(dur, Math.max(0, offset));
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
        return g.gain;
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
    if (mode === "shortened" && shortSamples && (!shortBuf || shortBuf.length !== shortSamples.length)) {
      shortBuf = audioCtx.createBuffer(1, shortSamples.length, rate);
      shortBuf.copyToChannel(shortSamples, 0);
    }
  };
  const setGains = (channel) => {
    if (!gains || !audioCtx) return;
    const now = audioCtx.currentTime;
    gains.forEach((g, i) => {
      const target = Number(channel === i);
      if (!playing) g.setValueAtTime(target, now);
      else g.setTargetAtTime(target, now, 0.003);
    });
  };
  const startNode = (myGen) => {
    if (stored) {
      setGains(mode === "original" ? 1 : 0);
      startCtxTime = audioCtx.currentTime;
      source = stored.stream(audioCtx, splitter, offset, () => {
        if (myGen !== gen || !playing) return;
        offset = durationFor(mode);
        playing = false;
        ended = true;
        fire("pause");
        fire("ended");
        audioCtx.suspend().catch(() => {});
      }, error => {
        if (myGen !== gen) return;
        fbPause();
        playFailed(error);
      });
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
      if (audioCtx && audioCtx.state !== "closed") audioCtx.suspend?.().catch(() => {});
    };
    node.start(0, startAt);
  };
  const fbPlay = () => {
    if (playing) return Promise.resolve();
    if (!hasWebAudio()) return Promise.reject(Object.assign(new Error("AudioContext unavailable"), { name: "NotSupportedError" }));
    const dur = durationFor(mode);
    if (offset >= dur - 0.01) offset = 0;
    ended = false;
    try { ensureGraph(); } catch (err) { return Promise.reject(err); }
    const myGen = ++gen;
    const resuming = audioCtx.state !== "running" && typeof audioCtx.resume === "function"
      ? Promise.resolve(audioCtx.resume()) : Promise.resolve();
    return resuming.then(() => {
      if (myGen !== gen || !active) return;
      playing = true;
      startNode(myGen);
      fire("play");
      fire("playing");
    });
  };
  const fbPause = () => {
    if (!playing) return;
    offset = currentTime();
    gen++;
    stopNode();
    playing = false;
    fire("pause");
    if (audioCtx && audioCtx.state !== "closed") audioCtx.suspend?.().catch(() => {});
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
          speed = next;
          if (source?.playbackRate) source.playbackRate.value = next;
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
function comparison(ctx, player, clean, original, originalGain = 1) {
  let audio;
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
    const pair = new Int16Array(clean.length * 2);
    for (let i = 0; i < clean.length; i++) {
      pair[2 * i] = quantize(clean[i]);
      pair[2 * i + 1] = quantize(original[i]);
    }
    const src = ctx.url(encodeWav([pair], 48000, 2));
    audio.createMediaElementSource(player).connect(splitter);
    // Release the audio device while idle, including when leaving the tool.
    const idle = () => {
      if (player.paused && audio.state !== "closed") audio.suspend().catch(() => {});
    };
    const resume = () => audio.resume().catch(() => {});
    idle();
    player.addEventListener("pause", idle);
    player.addEventListener("play", resume);
    ctx.cleanup?.(() => {
      player.removeEventListener("pause", idle);
      player.removeEventListener("play", resume);
      audio.close();
    });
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
    // Some chat hosts allow native playback only.
    reportError("playback", error, { tool: CLEAN, fallback: true });
    audio?.close();
  }
}
export const MAX_AUDIO_FILE_BYTES = 200 * 1024 * 1024;
// A decoded recording longer than maxSeconds is refused before it is mixed, so a long file never
// holds a second full-length copy. The person sees `tooLong`; the drawer reports it as too_large.
export async function mono(file, rate, maxSeconds = Infinity, tooLong) {
  if (Number.isFinite(file?.size) && file.size > MAX_AUDIO_FILE_BYTES) {
    throw Object.assign(new Error("Choose a file under 200 MB to open on this device."), { code: "too_large" });
  }
  const decoder = new OfflineAudioContext(1, 1, rate);
  let buffer, data;
  try {
    data = await file.arrayBuffer();
    try {
      buffer = await decoder.decodeAudioData(data);
    } catch (decodeError) {
      // WebKit rejects some iPhone .mov/.mp4 containers in decodeAudioData but
      // decodes their AAC track as standalone ADTS. Re-read only on failure so
      // normal decoding never doubles the file buffer in memory.
      const retry = await file.arrayBuffer().catch(() => null);
      const adts = retry ? mp4AudioToAdts(retry) : null;
      if (!adts) throw decodeError;
      buffer = await new OfflineAudioContext(1, 1, rate).decodeAudioData(adts);
    }
  } catch (error) {
    // Report the browser's own error before replacing it with the readable one.
    reportError(data ? "input_decode" : "input_read", error);
    throw reported(new DOMException("No readable audio track. Try WAV, MP3 or a video with AAC audio.", "EncodingError"));
  }
  data = null;
  if (buffer.length > rate * maxSeconds) throw Object.assign(new Error(tooLong), { code: "too_large" });
  try {
    return mixMono(buffer);
  } catch (error) {
    reportError("input_decode", error);
    throw reported(error);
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
      if (!ctx.signal.aborted) ctx.status("Loading model…", undefined, { received, total, unpacking });
    }, typeof __SITE_BUILD__ !== "undefined", ctx.preloadOnly ? ctx.signal : undefined);
    timer.mark("fetch_done");
    stage = "model_session";
    const model = await loadDenoiser(Rnnoise);
    timer.mark("session_created");
    timer.done(net.mirror_fallback ? fallbackFields(net.fallback_reason ?? "other") : undefined);
    firstDenoise = timer.load || true;
    return model;
  } catch (error) {
    if (ctx.signal.aborted) timer.mark("cancelled", { tool: CLEAN });
    else timer.fail(error, stage, { tool: CLEAN });
    throw error;
  }
}
// Let the page draw and take input, then carry on at once. A chained setTimeout(0) waits at least
// 4 ms after a few rounds (far longer in a hidden tab), which made long files take half as long
// again. scheduler.yield() runs ahead of the page's frames in Chrome, so it would stall the page.
function nextTask() {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => { port1.close(); resolve(); };
    port2.postMessage(null);
  });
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
    if (!ctx.signal.aborted) reportError("model_infer", reported(error), { tool: CLEAN, model_id: "denoise", backend: "wasm" });
    throw error;
  } finally {
    state.destroy();
  }
  // Each pass over a long recording takes hundreds of milliseconds on a phone. Finish a second of
  // audio at a time, and stop here if the person cancelled or opened another file meanwhile.
  const step = 100, totals = {};
  const letPageRun = async () => {
    if (performance.now() - slice <= 8) return;
    await nextTask();
    ctx.signal.throwIfAborted();
    slice = performance.now();
  };
  for (const _ of voiceSteps(out, pcm, voice, size, {}, step)) await letPageRun();
  let silent = true;
  for (let k = 0; k < voice.length; k += step) {
    const from = k * size, to = from + step * size, cleaned = out.subarray(from, to);
    compareGain(cleaned, pcm.subarray(from, to), voice.subarray(k, k + step), size, totals);
    silent &&= !cleaned.some(v => Math.abs(v) > 1e-4);
    await letPageRun();
  }
  await nextTask();
  ctx.signal.throwIfAborted();
  const originalGain = totals.gain ?? 1;
  return showClean(ctx, source, out, pcm, originalGain, silent);
}

function showClean(ctx, source, out, pcm, originalGain, silent, stored) {
  ctx.measure?.("clean_audio_output", 1, silent ? 1 : 0);
  const report = outcome("audio_control", "clean-audio");
  function version(samples, name) {
    let file = stored?.[name]?.file, encodeMs;
    const filename = outputName(source, name + ".wav");
    return {
      name, filename, samples, plot: waveform(samples), label: "Save " + name + " WAV",
      get file() {
        if (file) return file;
        const start = performance.now();
        try {
          file = new File([wav(samples, 48000)], filename, { type: "audio/wav" });
        } catch (error) {
          reportError("output", error, { tool: CLEAN });
          throw reported(error);
        }
        encodeMs = since(start);
        return file;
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
  // The stereo comparison would add 1.38 GB at two hours. Switch between
  // the existing mono files at the same position for streamed recordings.
  let mix, mixed = false;
  let shortened, selected = clean;
  // While a new source loads, the element can report 0 s and paused.
  // Keep the listener's moment until the new source has its metadata.
  let pending = null;
  player.addEventListener("loadedmetadata", () => (pending = null));
  player.addEventListener("play", () => pending && (pending.playing = true));
  player.addEventListener("pause", () => pending && player.paused && (pending.playing = false));
  const download = actionKey(clean.label, { primary: true });
  download.title = clean.filename;
  download.addEventListener("click", () => {
    const file = selected.file;
    report("save_" + selected.name, selected.timing());
    save(file, selected.filename);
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
  const hint = silent ? "The cleaned track sounds silent. Check Original before saving." : "";
  const result = el("span", "note", hint);
  result.setAttribute("aria-live", "polite");
  function syncResult(next) {
    if (next === shortened && shortened?.summary) {
      result.textContent = hint ? `${shortened.summary}. ${hint}` : shortened.summary;
    } else {
      result.textContent = hint;
    }
  }
  function choose(next) {
    if (selected === next) return;
    report("compare_" + next.name);
    if (!fallback?.select(next.name, next.samples)) {
      const playing = selected.src;
      let staleSrc = null;
      if (!stored && next === original && !mixed) {
        mixed = true;
        mix = comparison(ctx, player, out, pcm, originalGain);
        if (mix) {
          if (clean.src && clean.src !== mix.src) staleSrc = clean.src;
          original.src = clean.src = mix.src;
          // Safari needs resume inside the tap, before the asynchronous play event.
          if (!player.paused) mix.resume();
        }
      }
      // Only the shortened edit has a different timeline. Native-only players
      // also need to change files, so preserve their last known position.
      if (next.src !== playing) {
        const from = pending ?? { time: player.currentTime, playing: !player.paused };
        const time = selected === shortened || next === shortened ? 0 : from.time;
        const nextSrc = next.src ??= ctx.url(next.file);
        pending = { time, playing: from.playing };
        // Attach loadedmetadata before swapping src so readyState from the old
        // source cannot skip the pending seek.
        if (time) seekTo(player, time, true);
        else player.onloadedmetadata = null;
        if (stored) player.volume = next === original ? Math.min(1, originalGain) : Math.min(1, 1 / originalGain);
        player.src = nextSrc;
        if (from.playing) play(player);
      }
      if (staleSrc?.startsWith("blob:")) URL.revokeObjectURL?.(staleSrc);
      mix?.select(next === original ? 1 : 0);
    }
    selected = next;
    display.replaceChildren(next.plot);
    download.firstChild.textContent = next.label;
    download.title = next.filename;
    before.ariaPressed = String(next === original);
    after.ariaPressed = String(next === clean);
    shorter.ariaPressed = String(next === shortened);
    syncResult(next);
  }
  const edit = button("Shorten pauses", () => {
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
      try {
        edited = shortenPauses(out, 48000);
      } catch (error) {
        reportError("output", error, { tool: CLEAN });
        throw reported(error);
      }
      const { audio, cuts, removedSeconds } = edited;
      report("shorten", { count: cuts, ms: since(start) });
      if (!cuts) {
        result.textContent = hint ? `${hint} No long pauses found.` : "No long pauses found.";
        edit.disabled = true;
        return;
      }
      shortened = version(audio, "shortened");
      shortened.summary = removedSeconds.toFixed(1) + " s saved";
    } else report("shorten");
    compare.append(shorter);
    choose(shortened);
    edit.textContent = "Undo";
    syncResult(shortened);
  });
  const plot = el("div", "plot");
  plot.append(display);
  const deck = transport(player, plot, {
    onControl(action) {
      // Safari needs resume inside the tap, before the asynchronous play event.
      if (action === "play") mix?.resume();
      report(action);
    },
  });
  if (stored) player.volume = Math.min(1, 1 / originalGain);
  player.src = clean.src = ctx.url(clean.file);
  deck.append(result);
  const more = el("details", "more");
  more.ontoggle = () => { if (more.open) report("more_opened"); };
  more.append(
    el("summary", "", "More options"),
    line(edit, button("Transcribe", () => {
      const file = selected.file;
      report("transcribe_" + selected.name, selected.timing());
      ctx.openLocal("transcribe", file);
    })),
  );
  // Time to first value: the cleaned preview is ready to play.
  firstValue(ctx.tool.id, "first_preview", { model_id: "denoise", backend: "wasm" });
  ctx.show(compare, deck, keys, ...(stored ? [] : [more]));
}
export const CLEAN_MAX_SECONDS = 600;
export const LONG_CLEAN_SECONDS = 7200;

async function longDecoder() {
  if (typeof __SITE_BUILD__ !== "undefined" && __SITE_BUILD__) return import("./long-clean.js");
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
  // RNNoise runs in Wasm on every path, cold or with the model already loaded,
  // so the run names its backend either way.
  setBackend("wasm", undefined, CLEAN);
  const [pcm, model] = await Promise.all([
    (async () => {
      if (typeof HTMLMediaElement !== "undefined" && await needsStreaming(file, ctx.signal)) return null;
      ctx.signal.throwIfAborted();
      try {
        return await mono(file, 48000, CLEAN_MAX_SECONDS, "Choose a recording up to 2 hours long to clean.");
      } catch (error) {
        // Variable-rate files can report a duration shorter than the decoded track.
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
  if (!pcm) {
    const { longClean } = await longDecoder();
    ctx.signal.throwIfAborted();
    const stored = await longClean(ctx, file, model, LONG_CLEAN_SECONDS, nextTask,
      () => first?.mark("first_infer", { tool: CLEAN }), compareGain);
    ctx.signal.throwIfAborted();
    return showClean(ctx, file.name, stored.clean.peaks, stored.original.peaks, stored.gain, stored.silent, stored);
  }
  return denoise(ctx, pcm, model, first, file.name);
}
