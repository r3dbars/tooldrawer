// Audio decoding, Web Audio PCM fallback playback, diarization worker runner,
// and chat-context helpers for Identify Speakers.
// Bundled alongside identify-speakers.js in /media-tools-local.
// No default exports.
import { assetBase } from "../asset-base.js";
import { nextTask } from "../controls.js";
import { resampleMono } from "../mono.js";
import { invertedStereo, mixRecording } from "../stereo-pair.js";
import { mayBeMp4, recordingProblem, rescueAudio } from "../wav-input.js";
import { videoWorker } from "../video-worker.js";
import { workerLoad } from "../worker-load.js";
import { SAMPLE_RATE, formatClock, formatSpeakersTxt, resamplePcmLinear } from "./core.js";
import { MAX_FILE_MB } from "../limits.js";

export const MAX_MEDIA_FILE_BYTES = MAX_FILE_MB * 1024 * 1024;
export const CHAT_CONTEXT_MAX_TURNS = 40;
const build = typeof __APP_BUILD__ === "undefined" ? "" : "?v=" + encodeURIComponent(__APP_BUILD__);

const TRANSCRIPT_EXTS = new Set(["json", "srt", "vtt"]);
export const TRANSCRIPT_TYPES = new Set([
  "application/json",
  "text/json",
  "text/vtt",
  "application/x-subrip",
  "text/srt",
]);

export function isTranscriptFile(file) {
  if (!file) return false;
  const ext = String(file.name || "").toLowerCase().split(".").pop();
  if (TRANSCRIPT_EXTS.has(ext)) return true;
  return TRANSCRIPT_TYPES.has(String(file.type || "").toLowerCase());
}

export function formatDurationShort(seconds) {
  const s = Math.max(0, Math.round(Number.isFinite(seconds) ? seconds : 0));
  if (!s && seconds > 0) return "Under 1s";
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return rem ? `${m}m ${rem}s` : `${m}m`;
}

export function splitDroppedFiles(files) {
  let mediaFile = null;
  let transcriptFile = null;
  for (const f of files || []) {
    if (!f) continue;
    if (isTranscriptFile(f)) {
      if (!transcriptFile) transcriptFile = f;
    } else if (!mediaFile) {
      mediaFile = f;
    }
  }
  return { mediaFile, transcriptFile };
}

/**
 * Build a concise chat-context payload capped at `maxTurns` so long meetings
 * do not bloat the host chat window while still giving full speaker stats.
 */
export function buildChatContextPayload(result, maxTurns = CHAT_CONTEXT_MAX_TURNS) {
  const speakers = result?.speakers || [];
  const allTurns = result?.turns || [];
  const cap = Math.max(1, Math.floor(maxTurns || CHAT_CONTEXT_MAX_TURNS));
  const includedTurns = allTurns.slice(0, cap);
  const truncated = allTurns.length > cap;

  const spkWord = speakers.length === 1 ? "speaker" : "speakers";
  const turnWord = allTurns.length === 1 ? "turn" : "turns";
  const lines = [
    `${speakers.length} ${spkWord} · ${allTurns.length} ${turnWord} · ${formatClock(result?.durationSec || 0)}`,
  ];
  for (const s of speakers) {
    const pct = Math.round((s.share || 0) * 100);
    const tWord = s.turnCount === 1 ? "turn" : "turns";
    lines.push(`- ${s.label}: ${formatDurationShort(s.speakingSec)} (${pct}%, ${s.turnCount} ${tWord})`);
  }
  const turnsText = formatSpeakersTxt({ ...result, turns: includedTurns }).trimEnd();
  if (turnsText) {
    lines.push("", turnsText);
  }
  if (truncated) {
    lines.push(`\n… and ${allTurns.length - cap} more turns (${allTurns.length} total).`);
  }

  return {
    summary: lines.join("\n"),
    structured: {
      durationSec: result?.durationSec ?? 0,
      speakerCount: speakers.length,
      totalTurns: allTurns.length,
      truncated,
      speakers,
      turns: includedTurns,
    },
  };
}

const WAV_READ_FRAMES = 65536;
const WAV_STEP_FRAMES = 1 << 20;
const MAX_WAV_HOURS = 12;
const MAX_WAV_OUT_SAMPLES = MAX_WAV_HOURS * 3600 * SAMPLE_RATE;
const MAX_RESAMPLE_FILTER_FLOATS = 4_000_000;

const gcd = (a, b) => (b ? gcd(b, a % b) : a);

function readWavSample(view, at, bits, isFloat) {
  if (isFloat) {
    const sample = bits === 64 ? view.getFloat64(at, true) : view.getFloat32(at, true);
    return Number.isFinite(sample) ? sample : 0;
  }
  if (bits === 16) return view.getInt16(at, true) / 32768;
  if (bits === 8) return (view.getUint8(at) - 128) / 128;
  if (bits === 24) {
    let val = view.getUint8(at) | (view.getUint8(at + 1) << 8) | (view.getUint8(at + 2) << 16);
    if (val & 0x800000) val |= ~0xffffff;
    return val / 8388608;
  }
  return view.getInt32(at, true) / 2147483648;
}

/**
 * Directly decode a complete uncompressed PCM or IEEE-float WAV buffer at any
 * sample rate into 16 kHz mono Float32Array using the same sample scaling
 * and streaming Blackman-windowed sinc resampler as
 * packages/tooldrawer/src/core/audio.mjs. Returns null for non-WAV, compressed,
 * or incomplete WAV inputs. Reject incomplete copies before browser fallback.
 */
export async function decodeWavTo16k(buffer, signal) {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < 44) return null;
  const view = new DataView(buffer);
  if (view.getUint32(0) !== 0x52494646 || view.getUint32(8) !== 0x57415645) return null; // RIFF, WAVE

  let fmt = null;
  let data = null;
  for (let offset = 12; offset + 8 <= view.byteLength;) {
    const id = view.getUint32(offset);
    const length = view.getUint32(offset + 4, true);
    const start = offset + 8;
    const available = view.byteLength - start;
    if (id === 0x666d7420) { // "fmt "
      if (length < 16 || available < 16) return null;
      let encoding = view.getUint16(start, true);
      const channels = view.getUint16(start + 2, true);
      const sampleRate = view.getUint32(start + 4, true);
      const blockAlign = view.getUint16(start + 12, true);
      const bits = view.getUint16(start + 14, true);
      if (encoding === 0xfffe) {
        if (length < 40 || available < 40) return null;
        encoding = view.getUint16(start + 24, true);
      }
      fmt = { encoding, channels, sampleRate, blockAlign, bits };
    } else if (id === 0x64617461) { // "data"
      if (!length || (length !== 0xffffffff && available < length)) return null;
      data = { start, bytes: Math.min(length, available) };
    }
    if (length === 0xffffffff) break;
    offset = start + length + (length & 1);
  }

  if (!fmt || !data || fmt.sampleRate < 1 || fmt.sampleRate > 768000 || fmt.channels < 1 || fmt.channels > 32) {
    return null;
  }
  const isPcm = fmt.encoding === 1 && (fmt.bits === 8 || fmt.bits === 16 || fmt.bits === 24 || fmt.bits === 32);
  const isFloat = fmt.encoding === 3 && (fmt.bits === 32 || fmt.bits === 64);
  if (!isPcm && !isFloat) return null;

  const sampleBytes = fmt.bits / 8;
  const frameBytes = Math.max(fmt.blockAlign, sampleBytes * fmt.channels, 1);
  const frames = Math.floor(data.bytes / frameBytes);
  if (!frames) return null;

  const { bits, sampleRate: fromRate } = fmt;
  const divisor = gcd(fromRate, SAMPLE_RATE);
  const up = SAMPLE_RATE / divisor;
  const down = fromRate / divisor;
  const totalOut = Math.max(1, Math.round((frames * up) / down));
  if (totalOut > MAX_WAV_OUT_SAMPLES) {
    throw Object.assign(
      new Error(`This recording is longer than ${MAX_WAV_HOURS} hours.`),
      { code: "too_large" },
    );
  }
  const pause = async () => {
    await nextTask();
    signal?.throwIfAborted();
  };
  let channels = fmt.channels;
  if (channels === 2 && await invertedStereo(frames, (i, c) =>
    readWavSample(view, data.start + i * frameBytes + c * sampleBytes, bits, isFloat), pause)) channels = 1;
  if (fromRate === SAMPLE_RATE) {
    const mono = new Float32Array(frames);
    for (let f = 0; f < frames; f++) {
      if (f && (f & (WAV_STEP_FRAMES - 1)) === 0) {
        await pause();
      }
      let sum = 0;
      const base = data.start + f * frameBytes;
      for (let c = 0; c < channels; c++) {
        sum += readWavSample(view, base + c * sampleBytes, bits, isFloat);
      }
      mono[f] = Math.max(-1, Math.min(1, sum / channels));
    }
    return mono;
  }

  // Match packages/tooldrawer/src/core/audio.mjs windowed-sinc polyphase resampler
  // block-by-block so peak scratch memory stays bounded regardless of duration.
  const cutoff = 0.95 * Math.min(1, SAMPLE_RATE / fromRate);
  const half = Math.ceil(32 / cutoff);
  const taps = 2 * half;
  const phases = Math.min(up, 1024);
  if (taps * (phases + 1) > MAX_RESAMPLE_FILTER_FLOATS) return null;

  const filters = new Array(phases + 1).fill(null);
  const filterFor = (phase) => {
    const filter = new Float32Array(taps);
    let sum = 0;
    for (let j = 0; j < taps; j++) {
      const t = j - half + 1 - phase / phases;
      const x = Math.PI * cutoff * t;
      const w = (Math.PI * t) / half;
      const window = Math.abs(t) < half ? 0.42 + 0.5 * Math.cos(w) + 0.08 * Math.cos(2 * w) : 0;
      filter[j] = (x ? Math.sin(x) / x : 1) * window;
      sum += filter[j];
    }
    return filter.map((v) => v / sum);
  };

  const out = new Float32Array(totalOut);
  let held = new Float32Array(half);
  let base = -half;
  let read = 0;
  let made = 0;

  const convert = (block, last) => {
    const input = new Float32Array(held.length + block.length + (last ? half + 1 : 0));
    input.set(held);
    input.set(block, held.length);
    read += block.length;
    const target = Math.max(1, Math.round((read * up) / down));
    for (;;) {
      const position = made * down;
      const whole = Math.floor(position / up);
      if (last ? made >= target : whole + half >= read) break;
      const phase = Math.round(((position % up) * phases) / up);
      const filter = (filters[phase] ??= filterFor(phase));
      const start = whole - half + 1 - base;
      let v = 0;
      for (let j = 0; j < taps; j++) v += input[start + j] * filter[j];
      out[made++] = v;
    }
    const keep = Math.floor((made * down) / up) - half + 1 - base;
    held = input.slice(keep);
    base += keep;
  };

  let lastYield = typeof performance !== "undefined" ? performance.now() : 0;
  for (let done = 0; done < frames;) {
    const count = Math.min(WAV_READ_FRAMES, frames - done);
    const block = new Float32Array(count);
    for (let f = 0; f < count; f++) {
      let sum = 0;
      const off = data.start + (done + f) * frameBytes;
      for (let c = 0; c < channels; c++) {
        sum += readWavSample(view, off + c * sampleBytes, bits, isFloat);
      }
      block[f] = Math.max(-1, Math.min(1, sum / channels));
    }
    convert(block, false);
    done += count;
    if (done < frames) {
      const now = typeof performance !== "undefined" ? performance.now() : 0;
      if (!lastYield || now - lastYield > 8) {
        await pause();
        lastYield = typeof performance !== "undefined" ? performance.now() : 0;
      }
    }
  }
  if (read) convert(new Float32Array(0), true);
  return out;
}

function createDecoderContext() {
  const OfflineCtx = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
  if (typeof OfflineCtx === "function") return new OfflineCtx(1, 1, SAMPLE_RATE);
  const AudioCtx = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (typeof AudioCtx !== "function") {
    throw Object.assign(new Error("This browser cannot decode audio locally."), { code: "not_supported" });
  }
  try {
    return new AudioCtx({ sampleRate: SAMPLE_RATE });
  } catch {
    return new AudioCtx();
  }
}

/**
 * Decode an audio or video File into 16 kHz mono Float32Array PCM in-browser.
 * Reads uncompressed PCM/float WAVs directly (including windowed-sinc resampling
 * matching Node CLI/MCP), and otherwise decodes at 16 kHz via OfflineAudioContext
 * (with mp4-audio ADTS fallback for MP4/MOV) so inputs are never upsampled to the
 * hardware sample rate and resampled back down.
 */
export async function decodeMediaTo16k(file, signal, status) {
  signal?.throwIfAborted();
  if (Number.isFinite(file?.size) && file.size > MAX_MEDIA_FILE_BYTES) {
    throw Object.assign(
      new Error(`Choose a recording under ${MAX_FILE_MB} MB to open on this device.`),
      { code: "too_large" },
    );
  }
  let buffer = await file.arrayBuffer();
  signal?.throwIfAborted();
  // Web Audio may happily decode the available prefix of a partial copy.
  const problem = await recordingProblem(buffer, undefined, { signal, status });
  signal?.throwIfAborted();
  if (problem) throw new DOMException(problem, "EncodingError");
  const directWav = await decodeWavTo16k(buffer, signal);
  if (directWav) {
    buffer = null;
    return directWav;
  }
  signal?.throwIfAborted();

  const decoder = createDecoderContext();
  const canRetry = mayBeMp4(buffer);
  let decoded;
  try {
    try {
      decoded = await decoder.decodeAudioData(buffer);
    } catch (firstErr) {
      signal?.throwIfAborted();
      const retry = canRetry ? await file.arrayBuffer().catch(() => null) : null;
      signal?.throwIfAborted();
      const adts = retry ? await rescueAudio(retry, { signal }) : null;
      if (!adts) {
        throw Object.assign(
          new Error("Could not decode audio from this file. Try WAV, MP3, M4A, MP4, MOV or WebM."),
          { name: "EncodingError", cause: firstErr },
        );
      }
      const retryDecoder = createDecoderContext();
      try {
        decoded = await retryDecoder.decodeAudioData(adts);
      } finally {
        await retryDecoder.close?.().catch(() => {});
      }
    }
  } finally {
    buffer = null;
    await decoder.close?.().catch(() => {});
  }

  signal?.throwIfAborted();
  if (!decoded?.length || !decoded.numberOfChannels) throw new DOMException("No readable audio.", "EncodingError");
  const mono = await mixRecording(decoded, async () => {
    await nextTask();
    signal?.throwIfAborted();
  });
  signal?.throwIfAborted();
  if (decoded.sampleRate === SAMPLE_RATE) return mono;
  if (typeof globalThis.OfflineAudioContext === "function") {
    try {
      const rendered = await resampleMono(mono, decoded.sampleRate, SAMPLE_RATE);
      return rendered.getChannelData(0);
    } catch {
      // Fall back to pure-JS linear resampler if OfflineAudioContext fails.
    }
  }
  return resamplePcmLinear(mono, decoded.sampleRate, SAMPLE_RATE);
}

/**
 * Web Audio fallback playback backed directly by decoded 16 kHz mono PCM,
 * wired onto an <audio> element so shared transport() and timeline controls
 * keep working inside CSP-restricted chat iframes that block blob: media URLs.
 */
export function installPcmFallbackPlayer(ctx, player, pcm16k, sampleRate = SAMPLE_RATE) {
  const AudioCtx = () => globalThis.AudioContext || globalThis.webkitAudioContext;
  if (typeof AudioCtx() !== "function" || !pcm16k?.length) return false;

  const duration = pcm16k.length / sampleRate;
  let audioCtx = null;
  let audioBuffer = null;
  let source = null;
  let playing = false;
  let wantPlay = false;
  let pendingSuspends = 0;
  let ended = false;
  let offset = 0;
  let startCtxTime = 0;
  let speed = 1;
  let gen = 0;
  let playSession = 0;
  let disposed = false;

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

  const suspendAudioCtx = () => {
    const targetCtx = audioCtx;
    if (!targetCtx || targetCtx.state === "closed" || typeof targetCtx.suspend !== "function") return;
    pendingSuspends++;
    let done;
    try {
      done = Promise.resolve(targetCtx.suspend());
    } catch {
      if (audioCtx === targetCtx) pendingSuspends = Math.max(0, pendingSuspends - 1);
      return;
    }
    const finish = () => {
      if (audioCtx === targetCtx) pendingSuspends = Math.max(0, pendingSuspends - 1);
    };
    done.then(finish, finish);
  };

  const stopNode = () => {
    if (!source) return;
    source.onended = null;
    try { source.stop(); } catch {}
    try { source.disconnect(); } catch {}
    source = null;
  };

  const ensureGraph = () => {
    if (audioCtx?.state === "closed") {
      audioCtx = null;
      audioBuffer = null;
      pendingSuspends = 0;
    }
    if (!audioCtx) {
      const Ctx = AudioCtx();
      audioCtx = new Ctx();
      pendingSuspends = 0;
    }
    if (!audioBuffer) {
      audioBuffer = audioCtx.createBuffer(1, pcm16k.length, sampleRate);
      audioBuffer.copyToChannel(pcm16k, 0);
    }
  };

  const startNode = (myGen) => {
    stopNode();
    const startAt = Math.min(Math.max(0, offset), duration);
    const syncTime = audioCtx.currentTime;
    startCtxTime = syncTime;
    const node = audioCtx.createBufferSource();
    node.buffer = audioBuffer;
    if (node.playbackRate) node.playbackRate.value = speed;
    node.connect(audioCtx.destination);
    node.onended = () => {
      if (myGen !== gen || !playing || disposed) return;
      stopNode();
      playing = false;
      wantPlay = false;
      playSession++;
      offset = duration;
      ended = true;
      fire("pause");
      if (myGen === gen && ended && !disposed) fire("ended");
      if (myGen === gen && !disposed) suspendAudioCtx();
    };
    source = node;
    try {
      node.start(syncTime, startAt);
    } catch (err) {
      if (source === node) source = null;
      node.onended = null;
      try { node.disconnect(); } catch {}
      throw err;
    }
  };

  const play = () => {
    if (disposed) return Promise.resolve();
    if (playing) return Promise.resolve();
    if (typeof AudioCtx() !== "function") {
      return Promise.reject(Object.assign(new Error("AudioContext unavailable"), { name: "NotSupportedError" }));
    }
    if (offset >= duration - 0.01) offset = 0;
    ended = false;
    try {
      ensureGraph();
    } catch (err) {
      return Promise.reject(err);
    }
    wantPlay = true;
    const myGen = ++gen;
    const mySession = ++playSession;
    const targetCtx = audioCtx;
    let resuming;
    try {
      resuming =
        (targetCtx.state !== "running" || pendingSuspends > 0) && typeof targetCtx.resume === "function"
          ? Promise.resolve(targetCtx.resume())
          : Promise.resolve();
    } catch (err) {
      if (myGen === gen) wantPlay = false;
      return Promise.reject(err);
    }
    return resuming.then(
      () => {
        if (myGen !== gen || disposed || audioCtx !== targetCtx || !audioCtx || audioCtx.state === "closed") {
          if (myGen === gen) wantPlay = false;
          if (!wantPlay && !playing && !disposed && audioCtx === targetCtx && audioCtx?.state === "running" && pendingSuspends === 0) {
            suspendAudioCtx();
          }
          return;
        }
        if (offset >= duration) {
          wantPlay = false;
          playSession++;
          ended = true;
          fire("ended");
          if (myGen === gen && !disposed) suspendAudioCtx();
          return;
        }
        playing = true;
        try {
          startNode(myGen);
        } catch (err) {
          stopNode();
          if (myGen === gen) {
            playing = false;
            wantPlay = false;
            playSession++;
            if (!disposed) suspendAudioCtx();
          }
          throw err;
        }
        fire("play");
        if (mySession === playSession && playing && !disposed) fire("playing");
      },
      (err) => {
        if (myGen === gen) wantPlay = false;
        if (myGen !== gen || disposed) return;
        throw err;
      },
    );
  };

  const pause = () => {
    // Always bump generation even when !playing so an in-flight audioCtx.resume()
    // promise from play() cannot start playback after Pause was clicked.
    wantPlay = false;
    const myGen = ++gen;
    playSession++;
    if (!playing) {
      if (!disposed) suspendAudioCtx();
      return;
    }
    offset = currentTime();
    stopNode();
    playing = false;
    fire("pause");
    if (myGen === gen && !disposed) suspendAudioCtx();
  };

  const seek = (t) => {
    offset = Math.max(0, Math.min(duration, Number.isFinite(t) ? t : 0));
    ended = false;
    fire("seeking");
    if (disposed) return;
    if (playing && audioCtx) {
      const myGen = ++gen;
      stopNode();
      if (offset >= duration) {
        playing = false;
        wantPlay = false;
        playSession++;
        ended = true;
        fire("seeked");
        if (myGen === gen && !disposed) fire("pause");
        if (myGen === gen && ended && !disposed) fire("ended");
        if (myGen === gen && !disposed) suspendAudioCtx();
        return;
      }
      try {
        startNode(myGen);
      } catch (err) {
        stopNode();
        if (myGen === gen) {
          playing = false;
          wantPlay = false;
          playSession++;
          if (!disposed) {
            fire("pause");
            if (myGen === gen && !disposed) suspendAudioCtx();
          }
        }
        if (!disposed) fire("seeked");
        throw err;
      }
    } else if (wantPlay && offset >= duration) {
      const myGen = ++gen;
      wantPlay = false;
      playSession++;
      ended = true;
      fire("seeked");
      if (myGen === gen && ended && !disposed) fire("ended");
      if (myGen === gen && !disposed) suspendAudioCtx();
      return;
    }
    if (!disposed) fire("seeked");
  };

  try {
    player.removeAttribute?.("src");
    player.load?.();
  } catch {}
  player.controls = false;
  if (player.dataset) {
    player.dataset.stream = "1";
    player.dataset.source = "identify-speakers";
  }

  Object.defineProperties(player, {
    paused: { configurable: true, get: () => !playing },
    ended: { configurable: true, get: () => ended },
    readyState: { configurable: true, get: () => 4 },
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
        if (source?.playbackRate) source.playbackRate.value = next;
        fire("ratechange");
      },
    },
    play: { configurable: true, writable: true, value: play },
    pause: { configurable: true, writable: true, value: pause },
  });

  ctx?.cleanup?.(() => {
    disposed = true;
    wantPlay = false;
    pendingSuspends = 0;
    gen++;
    playSession++;
    stopNode();
    playing = false;
    audioCtx?.close?.().catch?.(() => {});
    audioCtx = null;
    audioBuffer = null;
  });

  fire("loadedmetadata");
  return true;
}

export function runDiarizationInWorker(pcm16k, ctx) {
  const { signal } = ctx;
  const origin = assetBase || globalThis.location?.origin || "";
  const worker = videoWorker(origin + "/edit-video-runtime/speakers-worker.js" + build);
  const load = workerLoad("identify-speakers", signal);
  const requestId = 1;
  const small = typeof window !== "undefined" && window.innerWidth < 760;

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      worker.terminate();
      fn(value);
    };

    const onAbort = () => {
      try {
        worker.postMessage({ type: "cancel", targetId: requestId });
      } catch {}
      finish(reject, signal.reason ?? Object.assign(new Error("Cancelled"), { name: "AbortError" }));
    };

    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });

    worker.onmessage = ({ data }) => {
      if (!data || typeof data !== "object") return;
      if (data.type === "progress") {
        if (data.stage === "first_infer") return load.firstInfer();
        if (!signal.aborted) {
          if (data.stage === "download") load.fetching(data.transfer);
          if (data.stage === "session") load.fetched();
          if (data.stage === "analyze") load.ready();
          // The bar shows the whole job, so the download fills only its share of it.
          ctx.status(data.label || "Finding speakers…", data.fraction, data.transfer && { received: data.fraction, total: 1 });
        }
        return;
      }
      if (data.id !== requestId) return;
      if (data.failure) {
        const err = Object.assign(new Error(data.failure.message || "Could not identify speakers."), {
          code: data.failure.code,
          stage: data.failure.stage,
          status: data.failure.status,
          importFailed: data.failure.importFailed,
        });
        finish(reject, err);
        return;
      }
      finish(resolve, data.result);
    };

    worker.onerror = (event) => {
      event.preventDefault?.();
      const err = Object.assign(
        new Error(event?.message || "Finding speakers stopped early. Run it again with the same file."),
        { code: "worker_failed", stage: "worker" },
      );
      finish(reject, err);
    };

    // Transfer a copy so the main thread retains pcm16k for the waveform display.
    const transferPcm = new Float32Array(pcm16k);
    worker.postMessage(
      { id: requestId, type: "diarize", pcm: transferPcm, small },
      [transferPcm.buffer],
    );
  }).catch(error => {
    if (!signal.aborted) load.fail(error);
    throw error;
  }).finally(load.close);
}
