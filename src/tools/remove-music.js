// Remove Background Music browser panel.
// Decodes audio or video audio track to 44.1 kHz stereo, separates vocals and
// background music on-device via SCNet in a dedicated Web Worker, and offers
// instant zero-glitch 3-way A/B/C playback (Voice only / Original / Music only)
// plus one-click stereo WAV export.
import { finiteSample } from "./mono.js";
import { assetBase } from "./asset-base.js";
import { button, el, line, nextTask, save } from "./controls.js";
import { outputName } from "./output-name.js";
import { askBeforeLeaving } from "./leaving.js";
import { NO_AUDIO_TRACK } from "./check-text.js";
import { nextSteps, resultFile } from "./next-steps.js";
import {
  encodeStereoWav,
  MAX_RESAMPLE_FILTER_FLOATS,
  parsePcmWavBuffer,
  resampledLength,
  SCNET_SAMPLE_RATE,
  sincFilterFloatCount,
  stereoCompareGain,
} from "./remove-music/core.js";
import {
  decodePcmWavToStereo44kAsync,
  resampleStereoFloat32Async,
} from "./remove-music/decode.js";
import { transport, waveform } from "./transport.js";
import { workerLoad } from "./worker-load.js";
import { videoWorker } from "./video-worker.js";
import { INCOMPLETE_WAV, AUDIO_ADVICE, mayBeMp4, recordingProblem, rescueAudio } from "./wav-input.js";
import { actionKey } from "../ui/components/controls.js";
import { firstValue, outcome, reportError } from "../ui/metrics.js";
import { shortRecordings } from "./device.js";
import { drawerDiagnostic } from "../telemetry/vocab.js";
import { MAX_BROWSER_AUDIO_MB, MAX_REMOVE_MUSIC_MINUTES, MAX_REMOVE_MUSIC_PHONE_MINUTES } from "./limits.js";

const TOOL_ID = "remove-music";
const MAX_AUDIO_FILE_BYTES = MAX_BROWSER_AUDIO_MB * 1024 * 1024;
const MAX_SECONDS_DESKTOP = MAX_REMOVE_MUSIC_MINUTES * 60;
const MAX_SECONDS_SMALL = MAX_REMOVE_MUSIC_PHONE_MINUTES * 60;
const REPORTED = Symbol.for("td.reported");
const build = typeof __APP_BUILD__ === "undefined" ? "" : "?v=" + encodeURIComponent(__APP_BUILD__);

function markReported(err) {
  try {
    if (err && typeof err === "object" && !err[REPORTED]) {
      Object.defineProperty(err, REPORTED, { value: true });
    }
  } catch {}
  return err;
}

function bindGroupArrows(group) {
  group.addEventListener("keydown", (e) => {
    if (e.target.tagName !== "BUTTON" || e.altKey || e.metaKey || e.ctrlKey) return;
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const sibling = e.key === "ArrowRight" ? e.target.nextElementSibling : e.target.previousElementSibling;
    if (!sibling) return;
    sibling.focus();
    sibling.click();
  });
}

function stereoWaveformData(left, right) {
  const n = Math.min(left.length, right.length);
  const mono = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const l = left[i];
    const r = right[i];
    mono[i] = Math.abs(l) >= Math.abs(r) ? l : r;
  }
  return mono;
}

export function downmixMultichannelToStereo(buffer) {
  const ch = buffer.numberOfChannels || 1;
  const ch0 = buffer.getChannelData(0);
  if (ch <= 1) return { srcL: ch0, srcR: ch0 };
  if (ch === 2) return { srcL: ch0, srcR: buffer.getChannelData(1) };

  const len = ch0.length;
  const ch1 = buffer.getChannelData(1);
  const srcL = new Float32Array(len);
  const srcR = new Float32Array(len);
  const SQRT1_2 = Math.SQRT1_2;

  if (ch === 3) {
    // L, R, C
    const c = buffer.getChannelData(2);
    for (let i = 0; i < len; i++) {
      const cv = SQRT1_2 * finiteSample(c[i]);
      srcL[i] = finiteSample(ch0[i]) + cv;
      srcR[i] = finiteSample(ch1[i]) + cv;
    }
  } else if (ch === 4) {
    // Quad: L, R, Ls, Rs
    const ls = buffer.getChannelData(2);
    const rs = buffer.getChannelData(3);
    for (let i = 0; i < len; i++) {
      srcL[i] = finiteSample(ch0[i]) + SQRT1_2 * finiteSample(ls[i]);
      srcR[i] = finiteSample(ch1[i]) + SQRT1_2 * finiteSample(rs[i]);
    }
  } else if (ch === 5) {
    // 5.0: L, R, C, Ls, Rs
    const c = buffer.getChannelData(2);
    const ls = buffer.getChannelData(3);
    const rs = buffer.getChannelData(4);
    for (let i = 0; i < len; i++) {
      const cv = SQRT1_2 * finiteSample(c[i]);
      srcL[i] = finiteSample(ch0[i]) + cv + SQRT1_2 * finiteSample(ls[i]);
      srcR[i] = finiteSample(ch1[i]) + cv + SQRT1_2 * finiteSample(rs[i]);
    }
  } else {
    // 5.1 and 7.1 have paired surrounds. In 6.1 the back center comes
    // before the side pair. Keep dialogue and surrounds, omit the LFE.
    const c = buffer.getChannelData(2);
    const back = ch === 7 ? buffer.getChannelData(4) : null;
    const ls = buffer.getChannelData(ch === 7 ? 5 : 4);
    const rs = buffer.getChannelData(ch === 7 ? 6 : 5);
    const bl = ch >= 8 ? buffer.getChannelData(6) : null;
    const br = ch >= 8 ? buffer.getChannelData(7) : null;
    for (let i = 0; i < len; i++) {
      const cv = SQRT1_2 * finiteSample(c[i]) + (back ? 0.5 * finiteSample(back[i]) : 0);
      srcL[i] = finiteSample(ch0[i]) + cv + SQRT1_2 * finiteSample(ls[i]) + (bl ? SQRT1_2 * finiteSample(bl[i]) : 0);
      srcR[i] = finiteSample(ch1[i]) + cv + SQRT1_2 * finiteSample(rs[i]) + (br ? SQRT1_2 * finiteSample(br[i]) : 0);
    }
  }

  let peak = 0;
  for (let i = 0; i < len; i++) {
    const al = Math.abs(srcL[i]);
    const ar = Math.abs(srcR[i]);
    if (al > peak) peak = al;
    if (ar > peak) peak = ar;
  }
  if (peak > 1) {
    const scale = 1 / peak;
    for (let i = 0; i < len; i++) {
      srcL[i] *= scale;
      srcR[i] *= scale;
    }
  }
  return { srcL, srcR };
}

export async function resampleBufferToStereo(buffer, targetRate, options) {
  const opts = options && typeof options === "object" && "aborted" in options
    ? { signal: options }
    : (options || {});
  const {
    signal,
    maxFilterFloats = MAX_RESAMPLE_FILTER_FLOATS,
    yieldTask = nextTask,
    yieldIntervalMs = 8,
    blockFrames,
  } = opts;
  signal?.throwIfAborted();

  const Offline = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
  // Web Audio has speaker downmix rules for quad and 5.1. With other
  // multichannel layouts it can silently discard everything past L and R.
  const channels = buffer.numberOfChannels;
  const explicitMix = channels > 2 && channels !== 4 && channels !== 6;
  const nativeMix = channels > 2 && !explicitMix && typeof Offline === "function";
  const canUseSinc = buffer.sampleRate === targetRate ||
    sincFilterFloatCount(buffer.sampleRate, targetRate) <= maxFilterFloats;

  // Web Audio spreads an invalid center sample to both speakers. Repair
  // only the damaged channel in the decoder's private buffer, before mixing.
  if (nativeMix) {
    let lastYield = performance.now();
    const step = 1 << 18;
    for (let c = 0; c < channels; c++) {
      const samples = buffer.getChannelData(c);
      for (let start = 0; start < samples.length; start += step) {
        const end = Math.min(samples.length, start + step);
        for (let i = start; i < end; i++) if (!Number.isFinite(samples[i])) samples[i] = 0;
        if (yieldTask && performance.now() - lastYield >= yieldIntervalMs) {
          await yieldTask();
          signal?.throwIfAborted();
          lastYield = performance.now();
        }
      }
    }
  }

  // When the sinc filter table would exceed the memory cap (extreme sample-rate
  // ratios), fall back to Web Audio OfflineAudioContext resampling off-thread.
  if (!canUseSinc) {
    if (typeof Offline !== "function") {
      throw Object.assign(
        new Error("This audio sample rate requires Web Audio resampling, which is unavailable in this browser."),
        { code: "not_supported" },
      );
    }
    const outLen = resampledLength(buffer.length, buffer.sampleRate, targetRate);
    const offline = new Offline(2, outLen, targetRate);
    const src = offline.createBufferSource();
    if (explicitMix) {
      const { srcL, srcR } = downmixMultichannelToStereo(buffer);
      const stereo = offline.createBuffer(2, buffer.length, buffer.sampleRate);
      stereo.copyToChannel(srcL, 0);
      stereo.copyToChannel(srcR, 1);
      src.buffer = stereo;
    } else {
      src.buffer = buffer;
    }
    src.connect(offline.destination);
    src.start(0);
    const rendered = await offline.startRendering();
    signal?.throwIfAborted();
    return rendered;
  }

  // Let the browser mix its supported layouts, then apply the shared sinc filter.
  let stereo = buffer;
  if (nativeMix) {
    try {
      const offline = new Offline(2, buffer.length, buffer.sampleRate);
      const src = offline.createBufferSource();
      src.buffer = buffer;
      src.connect(offline.destination);
      src.start(0);
      stereo = await offline.startRendering();
    } catch {
      stereo = buffer;
    }
    signal?.throwIfAborted();
  }
  const { srcL, srcR } = downmixMultichannelToStereo(stereo);
  if (stereo.sampleRate === targetRate) {
    return {
      sampleRate: targetRate,
      numberOfChannels: 2,
      length: srcL.length,
      getChannelData: (ch) => (ch === 0 ? srcL : srcR),
    };
  }
  const { mixL: outL, mixR: outR } = await resampleStereoFloat32Async(
    srcL,
    srcR,
    stereo.sampleRate,
    targetRate,
    { signal, yieldTask, yieldIntervalMs, blockFrames, maxFilterFloats },
  );
  return {
    sampleRate: targetRate,
    numberOfChannels: 2,
    length: outL.length,
    getChannelData: (ch) => (ch === 0 ? outL : outR),
  };
}

export async function decodeStereoAudio(file, maxSeconds, tooLong, signal, options = {}) {
  const {
    maxFilterFloats = MAX_RESAMPLE_FILTER_FLOATS,
    yieldTask = nextTask,
    yieldIntervalMs = 8,
    blockFrames,
    status,
  } = options;
  signal?.throwIfAborted();
  if (Number.isFinite(file?.size) && file.size > MAX_AUDIO_FILE_BYTES) {
    throw Object.assign(new Error(`Choose a file under ${MAX_BROWSER_AUDIO_MB} MB to open on this device.`), { code: "too_large" });
  }
  let buffer;
  let data;
  try {
    data = await file.arrayBuffer();
    signal?.throwIfAborted();
    const problem = await recordingProblem(data, undefined, { signal, status });
    if (problem) throw new DOMException(problem, "EncodingError");

    // Decode 1-2 channel uncompressed PCM/IEEE-float WAVs directly with the same
    // parser and Blackman-windowed-sinc resampler as the CLI/MCP so browser and
    // Node produce bit-identical 44.1 kHz stereo inputs with bounded memory,
    // yielding periodically so Cancel and UI stay responsive. Extreme sample-rate
    // ratios above maxFilterFloats fall through to Web Audio decoding.
    const wav = parsePcmWavBuffer(data);
    if (wav?.incomplete) throw new DOMException(INCOMPLETE_WAV, "EncodingError");
    if (wav && wav.frames > 0) {
      if (wav.frames / wav.sampleRate > maxSeconds) {
        throw Object.assign(new Error(tooLong), { code: "too_large" });
      }
      if (sincFilterFloatCount(wav.sampleRate, SCNET_SAMPLE_RATE) <= maxFilterFloats) {
        const decoded = await decodePcmWavToStereo44kAsync(data, wav, {
          targetRate: SCNET_SAMPLE_RATE,
          blockFrames,
          signal,
          yieldTask,
          yieldIntervalMs,
          maxFilterFloats,
        });
        data = null;
        signal?.throwIfAborted();
        return decoded;
      }
    }

    const Offline = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
    if (typeof Offline !== "function") {
      throw Object.assign(new Error("This browser cannot decode audio files."), { code: "not_supported" });
    }
    const decoder = new Offline(2, 1, SCNET_SAMPLE_RATE);
    const canRetry = mayBeMp4(data);
    try {
      buffer = await decoder.decodeAudioData(data);
    } catch (decodeError) {
      signal?.throwIfAborted();
      if (!canRetry) throw decodeError;
      // WebKit rejects some iPhone .mov/.mp4 containers in decodeAudioData but
      // decodes their AAC track as standalone ADTS.
      const retry = await file.arrayBuffer().catch(() => null);
      signal?.throwIfAborted();
      const adts = retry ? await rescueAudio(retry, { signal }) : null;
      if (!adts) throw decodeError;
      buffer = await new Offline(2, 1, SCNET_SAMPLE_RATE).decodeAudioData(adts);
    }
    if (!buffer.length || !buffer.numberOfChannels) throw new DOMException("No audio", "EncodingError");
  } catch (error) {
    if (signal?.aborted || error?.code === "too_large" || error?.code === "not_supported") throw error;
    reportError(data ? "input_decode" : "input_read", drawerDiagnostic(error), { tool: TOOL_ID });
    if (AUDIO_ADVICE.includes(error?.message) || error?.message === NO_AUDIO_TRACK) throw markReported(error);
    throw markReported(
      new DOMException("No readable audio track. Try WAV, MP3 or a video with AAC audio.", "EncodingError"),
    );
  }
  data = null;
  signal?.throwIfAborted();

  if (buffer.duration > maxSeconds) {
    throw Object.assign(new Error(tooLong), { code: "too_large" });
  }

  // Always render through 2-channel downmix + shared sinc resampler when
  // sampleRate differs OR when multichannel (>2 ch, e.g. 5.1 surround) so
  // Center dialogue & surrounds are properly downmixed instead of dropping channels 2+.
  let resampled = false;
  if (buffer.sampleRate !== SCNET_SAMPLE_RATE || buffer.numberOfChannels > 2) {
    buffer = await resampleBufferToStereo(buffer, SCNET_SAMPLE_RATE, {
      signal,
      maxFilterFloats,
      yieldTask,
      yieldIntervalMs,
      blockFrames,
    });
    signal?.throwIfAborted();
    resampled = true;
  }

  const ch0 = buffer.getChannelData(0);
  const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : ch0;
  const left = resampled ? ch0 : new Float32Array(ch0);
  const right = resampled && ch1 !== ch0 ? ch1 : new Float32Array(ch1);
  return { mixL: left, mixR: right, sampleRate: SCNET_SAMPLE_RATE };
}

// Zero-glitch sample-accurate 3-bus Web Audio engine (Voice only, Original,
// Music only) wired onto an <audio> element so the shared transport() scrubber,
// clock, and keyboard controls drive it seamlessly — including inside
// CSP-restricted chat iframes that block blob: media URLs.
export function createThreeBusPlayer(ctx, player, {
  voiceL,
  voiceR,
  origL,
  origR,
  musicL,
  musicR,
  sampleRate = SCNET_SAMPLE_RATE,
  originalGain = 1,
}) {
  const AudioCtx = () => globalThis.AudioContext || globalThis.webkitAudioContext;
  const duration = voiceL.length / sampleRate;
  let audioCtx = null;
  let buffers = null;
  let gains = null;
  let sources = [];
  let mode = "voice";
  let playing = false;
  let ended = false;
  let offset = 0;
  let startCtxTime = 0;
  let speed = 1;
  let gen = 0;
  let disposed = false;

  // Keep only ONE full-length copy of the 3 stereo stems in memory.
  // When standalone AudioBuffer construction is supported, pack into AudioBuffers
  // immediately and release the JS Float32Arrays; otherwise release them as soon
  // as ensureGraph() copies them into AudioBuffers.
  let raw = {
    voice: [voiceL, voiceR],
    original: [origL, origR],
    music: [musicL, musicR],
  };

  const makeAudioBufferDirect = (left, right) => {
    const buf = new globalThis.AudioBuffer({ numberOfChannels: 2, length: left.length, sampleRate });
    buf.copyToChannel(left, 0);
    buf.copyToChannel(right, 1);
    return buf;
  };

  if (typeof globalThis.AudioBuffer === "function" && voiceL.length > 0) {
    try {
      buffers = {
        voice: makeAudioBufferDirect(voiceL, voiceR),
        original: makeAudioBufferDirect(origL, origR),
        music: makeAudioBufferDirect(musicL, musicR),
      };
      raw = null;
    } catch {
      buffers = null;
    }
  }

  const fire = (type) => {
    try {
      if (typeof player.dispatchEvent === "function" && typeof Event === "function") {
        player.dispatchEvent(new Event(type));
      } else {
        player.dispatch?.(type);
      }
    } catch {}
  };

  const currentTime = () => {
    if (!playing || !audioCtx) return Math.min(duration, Math.max(0, offset));
    return Math.min(duration, offset + Math.max(0, (audioCtx.currentTime - startCtxTime) * speed));
  };

  const stopNodes = () => {
    for (const node of sources) {
      node.onended = null;
      try { node.stop(); } catch {}
      try { node.disconnect(); } catch {}
    }
    sources = [];
  };

  const makeStereoBuffer = (ac, left, right) => {
    const buf = ac.createBuffer(2, left.length, sampleRate);
    buf.copyToChannel(left, 0);
    buf.copyToChannel(right, 1);
    return buf;
  };

  const targetGainFor = (key) => (key === mode ? (key === "original" ? originalGain : 1) : 0);

  const ensureGraph = () => {
    if (audioCtx?.state === "closed") {
      audioCtx = null;
      gains = null;
    }
    if (!audioCtx) {
      const Ctx = AudioCtx();
      audioCtx = new Ctx();
      gains = {
        voice: audioCtx.createGain(),
        original: audioCtx.createGain(),
        music: audioCtx.createGain(),
      };
      for (const [key, node] of Object.entries(gains)) {
        node.gain.value = targetGainFor(key);
        node.connect(audioCtx.destination);
      }
    }
    if (!buffers && raw) {
      buffers = {
        voice: makeStereoBuffer(audioCtx, raw.voice[0], raw.voice[1]),
        original: makeStereoBuffer(audioCtx, raw.original[0], raw.original[1]),
        music: makeStereoBuffer(audioCtx, raw.music[0], raw.music[1]),
      };
      if (typeof buffers.voice?.getChannelData === "function") {
        raw = null;
      }
    }
  };

  const applyGains = (immediate = false) => {
    if (!gains || !audioCtx) return;
    const now = audioCtx.currentTime;
    for (const [key, node] of Object.entries(gains)) {
      const target = targetGainFor(key);
      if (immediate || !playing) {
        node.gain.setValueAtTime(target, now);
      } else {
        node.gain.setTargetAtTime(target, now, 0.003);
      }
    }
  };

  const startNodes = (myGen) => {
    stopNodes();
    applyGains(true);
    const startAt = Math.min(Math.max(0, offset), duration);
    const syncTime = audioCtx.currentTime;
    startCtxTime = syncTime;

    const keys = ["voice", "original", "music"];
    for (const key of keys) {
      const node = audioCtx.createBufferSource();
      node.buffer = buffers[key];
      if (node.playbackRate) node.playbackRate.value = speed;
      node.connect(gains[key]);
      if (key === "voice") {
        node.onended = () => {
          if (myGen !== gen || !playing || disposed) return;
          stopNodes();
          playing = false;
          offset = duration;
          ended = true;
          fire("pause");
          fire("ended");
          if (myGen === gen) audioCtx?.suspend?.().catch(() => {});
        };
      }
      node.start(syncTime, startAt);
      sources.push(node);
    }
  };

  const play = () => {
    if (disposed) return Promise.resolve();
    if (playing) return Promise.resolve();
    if (typeof AudioCtx() !== "function") {
      return Promise.reject(Object.assign(new Error("AudioContext unavailable"), { name: "NotSupportedError" }));
    }
    const replay = offset >= duration - 0.01;
    if (replay) offset = 0;
    ended = false;
    try {
      ensureGraph();
    } catch (err) {
      return Promise.reject(err);
    }
    const myGen = ++gen;
    // A pending suspend can still show "running" after a seek or pause.
    const resuming = typeof audioCtx.resume === "function"
      ? Promise.resolve(audioCtx.resume())
      : Promise.resolve();
    return resuming.then(() => {
      if (myGen !== gen || disposed) return;
      if (offset >= duration) {
        pause();
        ended = true;
        fire("ended");
        return;
      }
      playing = true;
      startNodes(myGen);
      fire("play");
      fire("playing");
    });
  };

  const pause = () => {
    // Always bump generation even when !playing so an in-flight audioCtx.resume()
    // promise from play() cannot start playback after Pause was clicked.
    gen++;
    if (!playing) {
      if (audioCtx && audioCtx.state !== "closed") audioCtx.suspend?.().catch(() => {});
      return;
    }
    offset = currentTime();
    stopNodes();
    playing = false;
    fire("pause");
    if (audioCtx && audioCtx.state !== "closed") audioCtx.suspend?.().catch(() => {});
  };

  const seek = (t) => {
    offset = Math.max(0, Math.min(duration, Number.isFinite(t) ? t : 0));
    ended = false;
    fire("seeking");
    if (playing && audioCtx) {
      const myGen = ++gen;
      stopNodes();
      if (offset >= duration) {
        playing = false;
        ended = true;
        fire("seeked");
        fire("pause");
        fire("ended");
        return;
      }
      startNodes(myGen);
    }
    fire("seeked");
  };

  player.dataset.stream = "1";
  player.dataset.source = TOOL_ID;
  Object.defineProperties(player, {
    paused: { configurable: true, get: () => !playing },
    ended: { configurable: true, get: () => ended },
    currentTime: { configurable: true, get: () => currentTime(), set: (t) => seek(t) },
    duration: { configurable: true, get: () => duration },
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
        for (const node of sources) {
          if (node.playbackRate) node.playbackRate.value = next;
        }
        fire("ratechange");
      },
    },
    play: { configurable: true, writable: true, value: play },
    pause: { configurable: true, writable: true, value: pause },
  });

  ctx.cleanup?.(() => {
    disposed = true;
    gen++;
    stopNodes();
    playing = false;
    audioCtx?.close?.().catch?.(() => {});
    audioCtx = null;
    buffers = null;
    gains = null;
    raw = null;
  });

  return {
    select(nextMode) {
      if (mode === nextMode) return;
      mode = nextMode;
      applyGains(false);
    },
    resume() {
      if (audioCtx && audioCtx.state === "suspended") {
        audioCtx.resume?.().catch(() => {});
      }
    },
    getStemChannels(id) {
      if (disposed) return null;
      if (buffers?.[id] && typeof buffers[id].getChannelData === "function") {
        return {
          left: buffers[id].getChannelData(0),
          right: buffers[id].getChannelData(1),
        };
      }
      if (raw?.[id]) {
        return { left: raw[id][0], right: raw[id][1] };
      }
      return null;
    },
    ready() {
      fire("loadedmetadata");
    },
  };
}

function runWorkerSeparation(ctx, load, { mixL, mixR, sampleRate, small }) {
  const { signal } = ctx;
  signal.throwIfAborted();
  const origin = assetBase || globalThis.location?.origin || "";
  const entry = origin + "/edit-video-runtime/music-worker.js" + build;
  const worker = videoWorker(entry);
  const jobId = 1;

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      worker.onmessage = null;
      worker.onerror = null;
      try { worker.terminate(); } catch {}
      fn(value);
    };
    const onAbort = () => {
      try { worker.postMessage({ type: "cancel", id: jobId }); } catch {}
      finish(reject, signal.reason || Object.assign(new Error("Cancelled"), { name: "AbortError", code: "cancelled" }));
    };
    signal.addEventListener("abort", onAbort, { once: true });

    worker.onerror = (event) => {
      event.preventDefault?.();
      const err = Object.assign(new Error(event.message || "Could not run music separation."), {
        stage: "worker",
        code: "worker_failed",
      });
      finish(reject, err);
    };

    worker.onmessage = ({ data }) => {
      if (!data || typeof data !== "object") return;
      if (data.type === "progress") {
        if (data.stage === "first_infer") return load.firstInfer();
        if (data.stage === "download") {
          load.fetching(data.downloading);
          ctx.status(
            data.downloading ? "Downloading model…" : "Preparing model…",
            undefined,
            data.downloading ? { received: data.received, total: data.total } : undefined,
          );
        } else if (data.stage === "session") {
          load.fetched();
          ctx.status("Preparing model…");
        } else if (data.stage === "separate") {
          load.ready();
          ctx.status("Separating voice from music…", data.fraction);
        }
        return;
      }
      if (data.id !== jobId) return;
      if (data.type === "done") {
        finish(resolve, data.result);
      } else if (data.type === "error") {
        const f = data.failure || {};
        const err = Object.assign(new Error(f.message || "Music separation failed."), {
          name: f.name || "Error",
          code: f.code,
          stage: f.stage,
          status: f.status,
          importFailed: f.importFailed,
        });
        finish(reject, err);
      }
    };

    const sendL = new Float32Array(mixL);
    const sendR = new Float32Array(mixR);
    worker.postMessage(
      {
        type: "separate",
        id: jobId,
        mixL: sendL,
        mixR: sendR,
        sampleRate,
        small,
      },
      [sendL.buffer, sendR.buffer],
    );
  });
}

export async function runRemoveMusic(ctx, files) {
  const file = files[0];
  const small = shortRecordings();
  const maxSeconds = small ? MAX_SECONDS_SMALL : MAX_SECONDS_DESKTOP;
  const maxMinutes = Math.round(maxSeconds / 60);

  ctx.status("Reading audio…");
  let decoded = await decodeStereoAudio(
    file,
    maxSeconds,
    `This recording is over ${maxMinutes} minutes. Choose a shorter one, or trim it first.`,
    ctx.signal,
    { status: ctx.status },
  );
  ctx.signal.throwIfAborted();
  const { sampleRate } = decoded;

  ctx.status("Preparing model…");
  const load = workerLoad(TOOL_ID, ctx.signal);
  let separated;
  try {
    separated = await runWorkerSeparation(ctx, load, {
      mixL: decoded.mixL,
      mixR: decoded.mixR,
      sampleRate,
      small,
    });
    // Never offer a shortened stem as a transcript source for the original.
    if ([separated.voiceL, separated.voiceR, separated.musicL, separated.musicR]
      .some(channel => channel?.length !== decoded.mixL.length)) {
      throw new Error("The separated tracks are incomplete. Try again.");
    }
  } catch (error) {
    if (!ctx.signal.aborted && !load.fail(error)) {
      reportError(error?.stage || "model_infer", error, { tool: TOOL_ID, model_id: "scnet", backend: "wasm" });
      markReported(error);
    }
    throw error;
  } finally {
    load.close();
  }
  ctx.signal.throwIfAborted();

  const { metrics } = separated;
  const originalGain = stereoCompareGain(separated.voiceL, separated.voiceR, decoded.mixL, decoded.mixR, sampleRate);
  ctx.measure?.("remove_music_results", 1, metrics.lowVoiceWarning ? 1 : 0);
  firstValue(ctx.tool?.id || TOOL_ID, "first_preview", { model_id: "scnet", backend: "wasm" });

  const report = outcome("audio_control", TOOL_ID);
  let gone = false;
  ctx.cleanup?.(() => { gone = true; });

  // Build compact 120-bar waveform plots before releasing Float32Array references
  // into the 3-bus AudioBuffer engine.
  const plots = {
    voice: waveform(stereoWaveformData(separated.voiceL, separated.voiceR), 120),
    original: waveform(stereoWaveformData(decoded.mixL, decoded.mixR), 120),
    music: waveform(stereoWaveformData(separated.musicL, separated.musicR), 120),
  };

  // Active waveform + shared scrub transport backed by 3-bus Web Audio.
  const player = el("audio");
  player.playsInline = true;
  const display = line(plots.voice);
  const plot = el("div", "plot");
  plot.append(display);

  const engine = createThreeBusPlayer(ctx, player, {
    voiceL: separated.voiceL,
    voiceR: separated.voiceR,
    origL: decoded.mixL,
    origR: decoded.mixR,
    musicL: separated.musicL,
    musicR: separated.musicR,
    sampleRate,
    originalGain,
  });
  // Release top-level Float32Array references so AudioBuffers are the sole copy.
  separated = null;
  decoded = null;

  const makeStem = (id, label, suffix) => {
    const filename = outputName(file?.name, suffix + ".wav");
    return {
      id,
      label,
      filename,
      plot: plots[id],
      blob() {
        const ch = engine.getStemChannels(id);
        if (!ch) throw new Error("Audio buffer is no longer available.");
        const wav = encodeStereoWav(ch.left, ch.right, sampleRate);
        return new Blob([wav], { type: "audio/wav" });
      },
    };
  };

  const stems = {
    voice: makeStem("voice", "Save voice WAV", "voice"),
    original: makeStem("original", "Save original WAV", "original"),
    music: makeStem("music", "Save music WAV", "music"),
  };

  let activeTab = "voice";

  // 3-way toggle, Original first as in Clean Up Audio. Voice only is the default.
  const tabButtons = {
    original: button("Original", () => selectTab("original")),
    voice: button("Voice only", () => selectTab("voice")),
    music: button("Music only", () => selectTab("music")),
  };
  tabButtons.voice.ariaPressed = "true";
  tabButtons.original.ariaPressed = "false";
  tabButtons.music.ariaPressed = "false";

  const tabs = el("div", "rm-tabs");
  tabs.setAttribute("role", "group");
  tabs.setAttribute("aria-label", "Compare tracks");
  tabs.append(tabButtons.original, tabButtons.voice, tabButtons.music);
  bindGroupArrows(tabs);

  // Calm low-voice notice (aria-live="polite"), populated AFTER mounting in DOM
  // so screen readers reliably announce it.
  const warningText = metrics.lowVoiceWarning
    ? "Little or no voice was found. Check Original or Music only before saving."
    : "";
  const notice = el("span", "note");
  notice.setAttribute("aria-live", "polite");

  const deck = transport(player, plot, {
    // The warning gets its own line, with room for all of it.
    note: warningText ? null : notice,
    onControl(action) {
      if (action === "play") engine.resume();
      report(action);
    },
  });
  if (warningText) deck.append(notice);
  deck.querySelector(".round")?.setAttribute("data-focus-result", "");

  // Visible 1-click Save voice WAV (primary) + Save music WAV (secondary).
  // A failure is said here, beside the keys. The tracks stay ready to save again.
  const saved = new Set();
  const exportStem = async (stem, eventName) => {
    if (gone) return;
    let blob;
    notice.textContent = warningText;
    try {
      blob = stem.blob();
    } catch (error) {
      reportError("output", error, { tool: TOOL_ID });
      notice.textContent = "Could not prepare this WAV. Try again.";
      return;
    }
    report(eventName);
    try {
      if (await save(blob, stem.filename)) saved.add(stem.id);
    } catch {
      // save() has already reported why.
      if (!gone) notice.textContent = "Could not save this WAV. Try again.";
    }
  };

  const voiceSaveKey = actionKey(stems.voice.label, { primary: true });
  voiceSaveKey.title = stems.voice.filename;
  voiceSaveKey.addEventListener("click", () => exportStem(stems.voice, "save_voice"));

  const musicSaveKey = actionKey(stems.music.label, { primary: false });
  musicSaveKey.title = stems.music.filename;
  musicSaveKey.addEventListener("click", () => exportStem(stems.music, "save_music"));

  const keys = el("div", "transport td-keys");
  keys.append(voiceSaveKey, musicSaveKey);

  // Comparison changes playback only. Speech tools always receive the same
  // full-length voice WAV as Save voice WAV, even while auditioning Music only.
  const next = metrics.voicePeak > 0 && nextSteps(ctx, [
    { id: "clean-audio", label: "Clean up voice" },
    { id: "transcribe", label: "Transcribe" },
    { id: "identify-speakers", label: "Identify speakers" },
  ], async () => {
    if (gone || ctx.signal.aborted) return null;
    const activation = ctx.activation;
    try {
      const file = resultFile(stems.voice.blob(), stems.voice.filename);
      // A browser can exhaust its Blob quota without throwing on creation.
      await file.slice(-2).arrayBuffer();
      if (gone || ctx.signal.aborted || activation !== ctx.activation) return null;
      notice.textContent = warningText;
      return file;
    } catch (error) {
      if (gone || ctx.signal.aborted || activation !== ctx.activation) return null;
      reportError("output", error, { tool: TOOL_ID });
      notice.textContent = "Could not prepare the voice WAV. Try again or save the voice track.";
      return null;
    }
  });

  // Nothing to open without another tool to continue in.
  const more = next && el("details", "more");
  if (more) {
    const moreBody = el("div", "rm-more-body");
    moreBody.append(next);
    more.ontoggle = () => { if (more.open) report("more_opened"); };
    more.append(el("summary", "", "More options"), moreBody);
  }

  function selectTab(next) {
    if (activeTab === next) return;
    activeTab = next;
    report("compare_" + next);
    tabButtons.voice.ariaPressed = String(next === "voice");
    tabButtons.original.ariaPressed = String(next === "original");
    tabButtons.music.ariaPressed = String(next === "music");

    display.replaceChildren(stems[next].plot);
    voiceSaveKey.dataset.key = next === "music" ? "secondary" : "primary";
    musicSaveKey.dataset.key = next === "music" ? "primary" : "secondary";

    engine.select(next);
  }

  // A sample can be made again with one press.
  const unsaved = () => !ctx.isSample && !(saved.has("voice") && saved.has("music"));
  ctx.guard?.(unsaved);
  askBeforeLeaving(ctx, unsaved);
  ctx.show(tabs, deck, keys, ...(more ? [more] : []));
  engine.ready();

  if (warningText) {
    const announce = () => {
      if (!gone) notice.textContent = warningText;
    };
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(announce);
    else queueMicrotask(announce);
  }
}
