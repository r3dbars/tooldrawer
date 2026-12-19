import { el, button, line, save, scrollSafe } from "./controls.js";
import { reportOnce, fault, markReported } from "./local-vision.js";
import { mp4AudioToAdts } from "./mp4-audio.js";
import { encodeWav } from "./encode-wav.js";
import { waveform } from "./transport.js";
import { formatTime } from "../ui/components/clock.js";
import { claim, keep, prepare } from "./warm.js";
import { modelTimer, setBackend } from "../ui/metrics.js";
import { modelLabels } from "../telemetry/vocab.js";

const REPO = "kreiners/htdemucs-fp16-web-onnx";
const MODEL_URL =
  "https://huggingface.co/kreiners/htdemucs-fp16-web-onnx/resolve/6e6f405b2f5801ded610f4d8d7818f7efb9a17f8/htdemucs_fp16.onnx";
const MODEL_SHA256 = "a7c23067a532b30946d9f2a94b8a2c7e1c0f10d82dc1d9b05d3b5d3876c24077";
const MODEL_BYTES = 91721923;
const ORT = "onnxruntime-web@1.23.2";
const BACKEND = "wasm";
const SAMPLE_RATE = 44100;
const MAX_SECONDS = 240;
const WAIT_MS = 120000;
const DOWNLOAD_WAIT_MS = 600000;

export const STEM_ORDER = [
  { id: "vocals", label: "Vocals" },
  { id: "drums", label: "Drums" },
  { id: "bass", label: "Bass" },
  { id: "other", label: "Other" },
];

const stemName = (name) => String(name || "song").replace(/\.[^.]+$/, "") || "song";

// Encode stereo Float32 channels into a standard 16-bit PCM WAV Blob.
export function encodeStereoWav(left, right, sampleRate = SAMPLE_RATE) {
  const n = Math.min(left.length, right.length);
  const pcm = new Int16Array(n * 2);
  for (let i = 0; i < n; i++) {
    const l = Math.max(-1, Math.min(1, left[i]));
    const r = Math.max(-1, Math.min(1, right[i]));
    pcm[i * 2] = l < 0 ? Math.round(l * 32768) : Math.round(l * 32767);
    pcm[i * 2 + 1] = r < 0 ? Math.round(r * 32768) : Math.round(r * 32767);
  }
  return encodeWav([pcm], sampleRate, 2);
}

// Mix selected stems with gentle peak protection so combined tracks never clip.
export function mixStems(stems, activeIds) {
  const list = activeIds.map((id) => stems[id]).filter(Boolean);
  if (!list.length) return null;
  const n = list[0].left.length;
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  let peak = 0;
  for (const s of list) {
    for (let i = 0; i < n; i++) {
      left[i] += s.left[i];
      right[i] += s.right[i];
    }
  }
  for (let i = 0; i < n; i++) {
    const a = Math.abs(left[i]);
    const b = Math.abs(right[i]);
    if (a > peak) peak = a;
    if (b > peak) peak = b;
  }
  if (peak > 0.99) {
    const scale = 0.99 / peak;
    for (let i = 0; i < n; i++) {
      left[i] *= scale;
      right[i] *= scale;
    }
  }
  return { left, right };
}

// Self-contained worker serialized via toString(): no imports or outer references.
function demucsWorker() {
  let session, loading, step, ran = false;
  const cdn = "https://cdn.jsdelivr.net/npm/";
  const FFT = 4096;
  const HOP = 1024;
  const SEG = 343980;
  const BINS = 2048;
  const FRAMES = 336;
  const OVERLAP = 0.25;
  const mark = (stage, extra) => self.postMessage({ load: stage, ...extra });

  // Precompute radix-2 FFT tables and Hann window once inside the worker.
  const bits = 12;
  const bitRev = new Uint16Array(FFT);
  for (let i = 0; i < FFT; i++) {
    let r = 0, v = i;
    for (let b = 0; b < bits; b++) {
      r = (r << 1) | (v & 1);
      v >>= 1;
    }
    bitRev[i] = r;
  }
  const twCos = new Float32Array(FFT / 2);
  const twSin = new Float32Array(FFT / 2);
  for (let k = 0; k < FFT / 2; k++) {
    const a = (-2 * Math.PI * k) / FFT;
    twCos[k] = Math.cos(a);
    twSin[k] = Math.sin(a);
  }
  const hann = new Float32Array(FFT);
  for (let i = 0; i < FFT; i++) hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / FFT));

  function fftCore(ro, io, ri, ii, inv) {
    for (let i = 0; i < FFT; i++) {
      const j = bitRev[i];
      ro[i] = ri[j];
      io[i] = ii ? ii[j] : 0;
    }
    for (let size = 2; size <= FFT; size <<= 1) {
      const half = size >> 1;
      const stride = FFT / size;
      for (let i = 0; i < FFT; i += size) {
        for (let j = 0; j < half; j++) {
          const k = j * stride;
          const wr = twCos[k];
          const wi = inv ? -twSin[k] : twSin[k];
          const a = i + j;
          const b = a + half;
          const tr = ro[b] * wr - io[b] * wi;
          const ti = ro[b] * wi + io[b] * wr;
          ro[b] = ro[a] - tr;
          io[b] = io[a] - ti;
          ro[a] += tr;
          io[a] += ti;
        }
      }
    }
    if (inv) {
      const s = 1 / FFT;
      for (let i = 0; i < FFT; i++) {
        ro[i] *= s;
        io[i] *= s;
      }
    }
  }

  function reflectPad(sig, pl, pr) {
    const n = sig.length;
    const out = new Float32Array(pl + n + pr);
    for (let i = 0; i < pl; i++) out[i] = sig[Math.min(pl - i, n - 1)];
    out.set(sig, pl);
    for (let i = 0; i < pr; i++) out[pl + n + i] = sig[Math.max(0, n - 2 - i)];
    return out;
  }

  function stft(sig) {
    const nf = Math.floor((sig.length - FFT) / HOP) + 1;
    const nb = FFT / 2 + 1;
    const sc = 1 / Math.sqrt(FFT);
    const real = new Float32Array(nf * nb);
    const imag = new Float32Array(nf * nb);
    const fr = new Float32Array(FFT);
    const fi = new Float32Array(FFT);
    const wf = new Float32Array(FFT);
    for (let f = 0; f < nf; f++) {
      const s = f * HOP;
      for (let i = 0; i < FFT; i++) wf[i] = sig[s + i] * hann[i];
      fftCore(fr, fi, wf, null, false);
      const off = f * nb;
      for (let k = 0; k < nb; k++) {
        real[off + k] = fr[k] * sc;
        imag[off + k] = fi[k] * sc;
      }
    }
    return { real, imag, nf, nb };
  }

  function istft(real, imag, nf, nb, len) {
    const out = new Float32Array(len);
    const ws = new Float32Array(len);
    const sc = Math.sqrt(FFT);
    const fr = new Float32Array(FFT);
    const fi = new Float32Array(FFT);
    const or = new Float32Array(FFT);
    const oi = new Float32Array(FFT);
    for (let f = 0; f < nf; f++) {
      fr.fill(0);
      fi.fill(0);
      const off = f * nb;
      for (let k = 0; k < nb; k++) {
        fr[k] = real[off + k];
        fi[k] = imag[off + k];
      }
      for (let k = 1; k < nb - 1; k++) {
        fr[FFT - k] = fr[k];
        fi[FFT - k] = -fi[k];
      }
      fftCore(or, oi, fr, fi, true);
      const s = f * HOP;
      for (let i = 0; i < FFT && s + i < len; i++) {
        const w = hann[i];
        out[s + i] += or[i] * w * sc;
        ws[s + i] += w * w;
      }
    }
    for (let i = 0; i < len; i++) if (ws[i] > 1e-8) out[i] /= ws[i];
    return out;
  }

  function f16(h) {
    const s = (h & 0x8000) >> 15;
    const e = (h & 0x7c00) >> 10;
    const f = h & 0x03ff;
    if (e === 0) return (s ? -1 : 1) * 2 ** -14 * (f / 1024);
    if (e === 31) return f ? 0 : s ? -1e4 : 1e4;
    return (s ? -1 : 1) * 2 ** (e - 15) * (1 + f / 1024);
  }

  function toF32(tensor) {
    const d = tensor.data;
    if (d instanceof Float32Array) return d;
    const out = new Float32Array(d.length);
    const isBits = d instanceof Uint16Array;
    for (let i = 0; i < d.length; i++) out[i] = isBits ? f16(d[i]) : d[i];
    return out;
  }

  async function verified(url, sha256, expectedBytes, cachedOnly) {
    let cache;
    step = "model_cache";
    try {
      cache = await caches.open("tooldrawer-compact-v1");
    } catch {}
    const found = await cache?.match(url).catch(() => null);
    if (!found && cachedOnly) throw Error("Not cached");
    mark("start");
    mark(found ? "cache_hit" : "cache_miss");
    step = "model_fetch";
    if (!found) mark("fetch_start");
    const response = found || (await fetch(url, { credentials: "omit" }));
    if (!response.ok) throw Object.assign(Error("Model unavailable. Check your connection and retry."), { status: response.status });
    const bytes = new Uint8Array(await response.arrayBuffer());
    mark("fetch_done", { bytes_mb: Math.ceil(bytes.byteLength / 1e6) });
    step = "model_verify";
    if (expectedBytes && bytes.byteLength !== expectedBytes) {
      await cache?.delete(url).catch(() => {});
      throw Object.assign(Error("Incomplete model download. Try again."), { code: "size_mismatch" });
    }
    if (self.crypto?.subtle) {
      const digest = await crypto.subtle.digest("SHA-256", bytes);
      const hex = Array.from(new Uint8Array(digest), (v) => v.toString(16).padStart(2, "0")).join("");
      if (hex !== sha256) {
        await cache?.delete(url).catch(() => {});
        throw Object.assign(Error("Incomplete model download. Try again."), { code: "hash_mismatch" });
      }
    }
    mark("verify_done");
    if (cache && !found) await cache.put(url, new Response(bytes)).catch(() => {});
    step = "model_session";
    return bytes;
  }

  async function ensure(cfg, cachedOnly) {
    if (session) return session;
    const bytes = await verified(cfg.url, cfg.sha256, cfg.bytes, cachedOnly);
    const base = cdn + "onnxruntime-web@1.23.2/dist/";
    const ort = await import(base + "ort.wasm.min.mjs");
    ort.env.wasm.wasmPaths = base;
    ort.env.wasm.numThreads = 1;
    const s = await ort.InferenceSession.create(bytes, { executionProviders: ["wasm"] });
    mark("session_created");
    session = { ort, s };
    return session;
  }

  self.onmessage = async ({ data }) => {
    try {
      if (!session) {
        loading ||= ensure(data.cfg, !!data.prepare).catch((e) => {
          loading = null;
          throw e;
        });
        await loading;
        mark("ready");
      }
      if (data.prepare) return self.postMessage({ ready: true });
      step = "model_infer";
      const { ort, s } = session;
      const { left, right } = data;
      const total = left.length;
      const stride = Math.floor(SEG * (1 - OVERLAP));
      const numSegments = total <= SEG ? 1 : Math.ceil((total - SEG) / stride) + 1;
      const outputs = [0, 1, 2, 3].map(() => ({
        left: new Float32Array(total),
        right: new Float32Array(total),
      }));
      const weights = new Float32Array(total);
      const le = Math.ceil(SEG / HOP);
      const pad = Math.floor(HOP / 2) * 3;
      const padRight = pad + le * HOP - SEG;
      const centerPad = FFT / 2;
      const paddedFrames = FRAMES + 4;
      const paddedBins = BINS + 1;
      const istftLen = (paddedFrames - 1) * HOP + FFT;
      const istftOff = centerPad + pad;
      const pf = new Float32Array(paddedFrames * paddedBins);
      const pi = new Float32Array(paddedFrames * paddedBins);

      for (let segIdx = 0; segIdx < numSegments; segIdx++) {
        const start = segIdx * stride;
        const end = Math.min(start + SEG, total);
        const segLen = end - start;
        const segL = new Float32Array(SEG);
        const segR = new Float32Array(SEG);
        segL.set(left.subarray(start, end));
        segR.set(right.subarray(start, end));

        const sl = stft(reflectPad(reflectPad(segL, pad, padRight), centerPad, centerPad));
        const sr = stft(reflectPad(reflectPad(segR, pad, padRight), centerPad, centerPad));
        const mag = new Float32Array(4 * BINS * FRAMES);
        const plane = BINS * FRAMES;
        for (let f = 0; f < FRAMES; f++) {
          const sf = f + 2;
          for (let b = 0; b < BINS; b++) {
            const si = sf * sl.nb + b;
            const di = b * FRAMES + f;
            mag[di] = sl.real[si];
            mag[plane + di] = sl.imag[si];
            mag[2 * plane + di] = sr.real[si];
            mag[3 * plane + di] = sr.imag[si];
          }
        }
        const wav = new Float32Array(2 * SEG);
        wav.set(segL, 0);
        wav.set(segR, SEG);

        const feeds = {};
        feeds[s.inputNames[0]] = new ort.Tensor("float32", wav, [1, 2, SEG]);
        if (s.inputNames.length > 1) feeds[s.inputNames[1]] = new ort.Tensor("float32", mag, [1, 4, BINS, FRAMES]);
        const res = await s.run(feeds);

        let freqData = null;
        let timeData = null;
        for (const name of s.outputNames) {
          const t = res[name];
          if (t.dims.length === 5 && t.dims[2] === 4) freqData = toF32(t);
          else if (t.dims.length === 4 && t.dims[2] === 2) timeData = toF32(t);
        }
        if (!timeData) throw Error("Unexpected model output.");

        // Triangular fade at overlapping boundaries; flat 1.0 when only one segment exists.
        const win = new Float32Array(segLen);
        if (numSegments === 1) {
          win.fill(1);
        } else {
          const fade = Math.max(1, Math.floor(stride * 0.5));
          for (let i = 0; i < segLen; i++) {
            const fIn = segIdx === 0 ? 1 : Math.min(i / fade, 1);
            const fOut = segIdx === numSegments - 1 ? 1 : Math.min((segLen - i) / fade, 1);
            win[i] = Math.min(fIn, fOut);
          }
        }

        // Order from HTDemucs: 0 drums, 1 bass, 2 other, 3 vocals.
        for (let t = 0; t < 4; t++) {
          let fl = null, fr = null;
          if (freqData) {
            const base = t * 4 * plane;
            pf.fill(0);
            pi.fill(0);
            for (let f = 0; f < FRAMES; f++) {
              const dstRow = (f + 2) * paddedBins;
              for (let b = 0; b < BINS; b++) {
                const di = b * FRAMES + f;
                pf[dstRow + b] = freqData[base + di];
                pi[dstRow + b] = freqData[base + plane + di];
              }
            }
            fl = istft(pf, pi, paddedFrames, paddedBins, istftLen).subarray(istftOff, istftOff + segLen);

            pf.fill(0);
            pi.fill(0);
            for (let f = 0; f < FRAMES; f++) {
              const dstRow = (f + 2) * paddedBins;
              for (let b = 0; b < BINS; b++) {
                const di = b * FRAMES + f;
                pf[dstRow + b] = freqData[base + 2 * plane + di];
                pi[dstRow + b] = freqData[base + 3 * plane + di];
              }
            }
            fr = istft(pf, pi, paddedFrames, paddedBins, istftLen).subarray(istftOff, istftOff + segLen);
          }
          const tBaseL = t * 2 * SEG;
          const tBaseR = tBaseL + SEG;
          const outL = outputs[t].left;
          const outR = outputs[t].right;
          for (let i = 0; i < segLen; i++) {
            const w = win[i];
            outL[start + i] += (timeData[tBaseL + i] + (fl ? fl[i] : 0)) * w;
            outR[start + i] += (timeData[tBaseR + i] + (fr ? fr[i] : 0)) * w;
          }
        }
        for (let i = 0; i < segLen; i++) weights[start + i] += win[i];
        self.postMessage({ progress: { current: segIdx + 1, total: numSegments } });
      }

      for (let t = 0; t < 4; t++) {
        const outL = outputs[t].left;
        const outR = outputs[t].right;
        for (let i = 0; i < total; i++) {
          const w = weights[i];
          if (w > 1e-8) {
            outL[i] /= w;
            outR[i] /= w;
          }
        }
      }

      if (!ran) {
        ran = true;
        mark("first_output");
      }
      const stems = {
        drums: outputs[0],
        bass: outputs[1],
        other: outputs[2],
        vocals: outputs[3],
      };
      const transfers = [
        stems.drums.left.buffer,
        stems.drums.right.buffer,
        stems.bass.left.buffer,
        stems.bass.right.buffer,
        stems.other.left.buffer,
        stems.other.right.buffer,
        stems.vocals.left.buffer,
        stems.vocals.right.buffer,
      ];
      self.postMessage({ stems }, transfers);
    } catch (error) {
      if (!(data.prepare && error?.message === "Not cached")) {
        self.postMessage({
          fail: {
            stage: step || "model_infer",
            name: error?.name || "Error",
            message: error?.message || String(error),
            status: error?.status,
            code: error?.code,
          },
        });
      }
      self.postMessage({ error: error?.message || String(error) });
    }
  };
}

const loads = new WeakMap();

function watchLoad(worker) {
  let timer, attempt = 0, last, ready = false;
  const labels = modelLabels(REPO, "fp16", ORT);
  const state = {
    cancel() {
      if (!ready) timer?.mark("cancelled", { tool: "split-song" });
    },
    lost(err) {
      try {
        const stage = ready
          ? "model_infer"
          : !last || ["start", "cache_miss", "fetch_start"].includes(last)
            ? "model_fetch"
            : last === "fetch_done"
              ? "model_verify"
              : "model_session";
        if (timer && !ready) timer.fail(err, stage, { tool: "split-song" });
        else reportOnce(ready ? "model_infer" : "worker", err, { tool: "split-song", model_id: "demucs", backend: BACKEND });
        ready = true;
        state.reported = true;
      } catch {}
    },
  };
  try {
    worker.addEventListener("message", ({ data }) => {
      try {
        if (data?.load) {
          if (data.load === "start") {
            timer = modelTimer("demucs", { backend: BACKEND, attempt: Math.min(10, ++attempt), ...labels });
            ready = false;
          }
          if (data.load === "session_created") setBackend(BACKEND, undefined, "split-song");
          if (data.load === "ready") ready = true;
          last = data.load;
          timer?.mark(data.load, { tool: "split-song", bytes_mb: data.bytes_mb });
        } else if (data?.fail) {
          const { stage, ...err } = data.fail;
          if (timer && !ready && stage !== "model_infer") timer.fail(err, stage, { tool: "split-song" });
          else reportOnce(stage === "model_infer" ? "model_infer" : stage, err, { tool: "split-song", model_id: "demucs", backend: BACKEND, attempt });
          if (!ready) timer = undefined;
          state.reported = true;
        }
      } catch {}
    });
    loads.set(worker, state);
  } catch {}
  return state;
}

function spawn() {
  const url = URL.createObjectURL(new Blob(["(" + demucsWorker.toString() + ")()"], { type: "text/javascript" }));
  try {
    const worker = new Worker(url, { type: "module" });
    watchLoad(worker);
    return worker;
  } catch (error) {
    reportOnce("worker", error, { tool: "split-song", model_id: "demucs", backend: BACKEND });
    throw error;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function prepareSplitSong() {
  prepare("split-song", spawn, {
    prepare: true,
    cfg: { url: MODEL_URL, sha256: MODEL_SHA256, bytes: MODEL_BYTES },
  });
}

async function decodeStereo44k(file, signal) {
  const raw = await file.arrayBuffer();
  signal.throwIfAborted();
  const copy = raw.slice(0);
  let decoded;
  try {
    decoded = await new OfflineAudioContext(2, 1, SAMPLE_RATE).decodeAudioData(raw);
  } catch (err) {
    const adts = mp4AudioToAdts(copy);
    if (!adts) throw Object.assign(Error("Could not read this audio file. Try MP3, WAV or M4A."), { code: "decode_failed" });
    decoded = await new OfflineAudioContext(2, 1, SAMPLE_RATE).decodeAudioData(adts.buffer);
  }
  signal.throwIfAborted();
  if (!decoded.length || decoded.duration <= 0) {
    throw Object.assign(Error("This file has no audio to split."), { code: "empty_input" });
  }
  if (decoded.duration > MAX_SECONDS) {
    throw Object.assign(Error("Songs over 4 minutes take too much memory on this device. Trim a shorter clip first."), {
      code: "input_too_large",
    });
  }
  let buf = decoded;
  if (decoded.sampleRate !== SAMPLE_RATE || decoded.numberOfChannels < 2) {
    const outLen = Math.max(1, Math.round(decoded.duration * SAMPLE_RATE));
    const offline = new OfflineAudioContext(2, outLen, SAMPLE_RATE);
    const src = offline.createBufferSource();
    src.buffer = decoded;
    src.connect(offline.destination);
    src.start(0);
    buf = await offline.startRendering();
  }
  const left = new Float32Array(buf.getChannelData(0));
  const right = new Float32Array(buf.numberOfChannels > 1 ? buf.getChannelData(1) : buf.getChannelData(0));
  return { left, right, duration: left.length / SAMPLE_RATE };
}

async function separateInWorker(ctx, left, right) {
  const { signal } = ctx;
  signal.throwIfAborted();
  let w = claim("split-song");
  let kept = false;
  try {
    ctx.status("Preparing HTDemucs v4 on this device…");
    try {
      w ||= spawn();
    } catch {
      throw Error("Local processing is blocked here. Open this tool in your browser.");
    }
    const watched = loads.get(w);
    if (watched) watched.reported = false;

    const result = await new Promise((resolve, reject) => {
      let timeout;
      const fail = (cause) => {
        loads.get(w)?.lost(cause?.type === "error" ? cause : fault("timeout", "TimeoutError"));
        reject(markReported(Error("Local model unavailable. Check your connection or try a different browser.")));
      };
      const known = (error) => (loads.get(w)?.reported ? markReported(error) : error);
      const abort = () => reject(signal.reason);
      const arm = (ms) => {
        clearTimeout(timeout);
        timeout = setTimeout(() => fail(), ms);
      };
      const onMessage = ({ data }) => {
        if (data?.load) {
          arm(data.load === "fetch_start" ? DOWNLOAD_WAIT_MS : WAIT_MS);
          if (data.load === "fetch_start") ctx.status("Downloading HTDemucs v4 (92 MB)…");
          if (data.load === "verify_done") ctx.status("Starting stem model…");
          if (data.load === "ready") ctx.status("Splitting vocals, drums, bass and other…", 0.05);
          return;
        }
        if (data?.progress) {
          arm(WAIT_MS);
          const { current, total } = data.progress;
          ctx.status(
            total > 1 ? `Splitting section ${current} of ${total}…` : "Finishing separated tracks…",
            current / total,
          );
          return;
        }
        if (data?.fail) return;
        done();
        if (data?.error) reject(known(Error(data.error)));
        else resolve(data.stems);
      };
      const done = () => {
        clearTimeout(timeout);
        signal.removeEventListener("abort", abort);
        w.removeEventListener("message", onMessage);
        w.removeEventListener("error", fail);
        w.removeEventListener("messageerror", fail);
      };
      signal.addEventListener("abort", abort, { once: true });
      w.addEventListener("message", onMessage);
      w.addEventListener("error", fail);
      w.addEventListener("messageerror", fail);
      arm(WAIT_MS);
      const sendL = left.slice();
      const sendR = right.slice();
      w.postMessage(
        {
          left: sendL,
          right: sendR,
          cfg: { url: MODEL_URL, sha256: MODEL_SHA256, bytes: MODEL_BYTES },
        },
        [sendL.buffer, sendR.buffer],
      );
    });
    signal.throwIfAborted();
    keep("split-song", w);
    kept = true;
    return result;
  } finally {
    if (w && !kept) {
      loads.get(w)?.cancel();
      w.terminate();
    }
  }
}

function monoPreview(left, right) {
  const n = left.length;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = 0.5 * (left[i] + right[i]);
  return out;
}

export async function run(ctx, files) {
  const file = files[0];
  if (!file) throw Error("Choose a song or recording to split.");
  ctx.status("Decoding audio…");
  const { left, right, duration } = await decodeStereo44k(file, ctx.signal);
  ctx.signal.throwIfAborted();

  const stems = await separateInWorker(ctx, left, right);
  ctx.signal.throwIfAborted();

  // Quality check: verify non-silent, NaN-free stems.
  let nonEmpty = 0;
  let badValues = 0;
  for (const { id } of STEM_ORDER) {
    const s = stems[id];
    let energy = 0;
    for (let i = 0; i < s.left.length; i += 64) {
      const v = s.left[i];
      if (!Number.isFinite(v)) badValues++;
      else energy += v * v;
    }
    if (energy > 1e-6) nonEmpty++;
  }
  ctx.measure?.("split_song_results", nonEmpty, badValues);

  // Synchronized 4-stem Web Audio mixer so toggling stems is instant & gapless.
  const active = { vocals: true, drums: true, bass: true, other: true };
  let audioCtx = null;
  let audioBuffers = null;
  let playingNodes = null;
  let isPlaying = false;
  let offsetSec = 0;
  let startedAt = 0;
  let rafId = 0;
  let disposed = false;

  function ensureAudio() {
    if (!audioCtx) {
      const Ctor = globalThis.AudioContext || globalThis.webkitAudioContext;
      audioCtx = new Ctor({ sampleRate: SAMPLE_RATE });
    }
    if (!audioBuffers) {
      audioBuffers = {};
      for (const { id } of STEM_ORDER) {
        const s = stems[id];
        const b = audioCtx.createBuffer(2, s.left.length, SAMPLE_RATE);
        b.getChannelData(0).set(s.left);
        b.getChannelData(1).set(s.right);
        audioBuffers[id] = b;
      }
    }
  }

  function currentTime() {
    if (!isPlaying || !audioCtx) return offsetSec;
    return Math.min(duration, offsetSec + Math.max(0, audioCtx.currentTime - startedAt));
  }

  function stopSources() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    if (playingNodes) {
      for (const { src, gain } of Object.values(playingNodes)) {
        try {
          src.onended = null;
          src.stop();
        } catch {}
        try {
          src.disconnect();
          gain.disconnect();
        } catch {}
      }
      playingNodes = null;
    }
    isPlaying = false;
    playBtn.textContent = "Play mix";
    playBtn.setAttribute("aria-pressed", "false");
  }

  function updateClock() {
    const t = currentTime();
    clockLabel.textContent = `${formatTime(t)} / ${formatTime(duration)}`;
    scrub.value = String(Math.round((t / Math.max(duration, 0.01)) * 1000));
    if (isPlaying && !disposed) {
      if (t >= duration - 0.02) {
        offsetSec = 0;
        stopSources();
        clockLabel.textContent = `${formatTime(0)} / ${formatTime(duration)}`;
        scrub.value = "0";
      } else {
        rafId = requestAnimationFrame(updateClock);
      }
    }
  }

  async function startPlayback(atSec) {
    ensureAudio();
    if (audioCtx.state === "suspended") await audioCtx.resume();
    stopSources();
    offsetSec = Math.max(0, Math.min(duration - 0.02, atSec));
    const nodes = {};
    for (const { id } of STEM_ORDER) {
      const src = audioCtx.createBufferSource();
      src.buffer = audioBuffers[id];
      const gain = audioCtx.createGain();
      gain.gain.value = active[id] ? 1 : 0;
      src.connect(gain);
      gain.connect(audioCtx.destination);
      nodes[id] = { src, gain };
    }
    const when = audioCtx.currentTime + 0.01;
    startedAt = when;
    for (const { src } of Object.values(nodes)) src.start(when, offsetSec);
    playingNodes = nodes;
    isPlaying = true;
    playBtn.textContent = "Pause";
    playBtn.setAttribute("aria-pressed", "true");
    rafId = requestAnimationFrame(updateClock);
  }

  function applyGains() {
    if (playingNodes && audioCtx) {
      const now = audioCtx.currentTime;
      for (const { id } of STEM_ORDER) {
        playingNodes[id].gain.gain.setTargetAtTime(active[id] ? 1 : 0, now, 0.015);
      }
    }
    const onCount = STEM_ORDER.filter((s) => active[s.id]).length;
    saveMixBtn.disabled = onCount === 0;
    for (const { id } of STEM_ORDER) {
      const row = rowControls[id];
      row.toggle.textContent = active[id] ? "On" : "Muted";
      row.toggle.setAttribute("aria-pressed", String(active[id]));
      row.toggle.className = active[id] ? "studio-btn primary" : "studio-btn";
      row.box.style.opacity = active[id] ? "1" : "0.55";
    }
  }

  const playBtn = button(
    "Play mix",
    () => {
      if (isPlaying) {
        offsetSec = currentTime();
        stopSources();
      } else {
        startPlayback(offsetSec >= duration - 0.05 ? 0 : offsetSec);
      }
    },
    true,
  );
  playBtn.setAttribute("aria-pressed", "false");

  const scrub = el("input");
  scrub.type = "range";
  scrub.min = "0";
  scrub.max = "1000";
  scrub.value = "0";
  scrub.setAttribute("aria-label", "Seek mix position");
  scrub.style.flex = "1";
  scrollSafe(scrub);
  scrub.oninput = () => {
    const next = (Number(scrub.value) / 1000) * duration;
    offsetSec = next;
    clockLabel.textContent = `${formatTime(next)} / ${formatTime(duration)}`;
    if (isPlaying) startPlayback(next);
  };

  const clockLabel = el("span", "note", `${formatTime(0)} / ${formatTime(duration)}`);
  clockLabel.style.fontVariantNumeric = "tabular-nums";

  const presetAll = button("All", () => {
    for (const { id } of STEM_ORDER) active[id] = true;
    applyGains();
  });
  const presetKaraoke = button("Karaoke", () => {
    active.vocals = false;
    active.drums = true;
    active.bass = true;
    active.other = true;
    applyGains();
  });
  const presetVocals = button("Vocals only", () => {
    for (const { id } of STEM_ORDER) active[id] = id === "vocals";
    applyGains();
  });

  const baseName = stemName(file.name);
  const saveMixBtn = button(
    "Save WAV",
    () =>
      ctx.run(async (job) => {
        const ids = STEM_ORDER.filter((s) => active[s.id]).map((s) => s.id);
        const mixed = mixStems(stems, ids);
        if (!mixed) throw Error("Turn on at least one track before saving.");
        const tag =
          ids.length === 4
            ? "mix"
            : ids.length === 3 && !active.vocals
              ? "karaoke"
              : ids.length === 1
                ? ids[0]
                : ids.join("-");
        const wav = encodeStereoWav(mixed.left, mixed.right, SAMPLE_RATE);
        job.signal.throwIfAborted();
        await save(wav, `${baseName}-${tag}.wav`);
      }),
    true,
  );

  const mixerList = el("div");
  mixerList.style.display = "grid";
  mixerList.style.gap = "8px";
  const rowControls = {};

  for (const { id, label } of STEM_ORDER) {
    const box = el("div", "rail");
    box.style.alignItems = "center";
    box.style.gap = "8px";
    box.style.padding = "8px 10px";
    box.style.borderRadius = "10px";
    box.style.border = "1px solid var(--border, rgba(128,128,128,0.25))";

    const title = el("strong", "", label);
    title.style.minWidth = "58px";

    const plot = el("div", "plot");
    plot.style.flex = "1";
    plot.style.minWidth = "72px";
    plot.style.height = "28px";
    plot.append(waveform(monoPreview(stems[id].left, stems[id].right), 44));

    const toggle = button("On", () => {
      active[id] = !active[id];
      applyGains();
    }, true);
    toggle.setAttribute("aria-label", `Toggle ${label}`);
    toggle.setAttribute("aria-pressed", "true");

    const solo = button("Solo", () => {
      const alreadySolo = STEM_ORDER.every((s) => active[s.id] === (s.id === id));
      for (const s of STEM_ORDER) active[s.id] = alreadySolo ? true : s.id === id;
      applyGains();
    });
    solo.setAttribute("aria-label", `Solo ${label}`);

    const dl = button("WAV", () =>
      ctx.run(async (job) => {
        const wav = encodeStereoWav(stems[id].left, stems[id].right, SAMPLE_RATE);
        job.signal.throwIfAborted();
        await save(wav, `${baseName}-${id}.wav`);
      }),
    );
    dl.setAttribute("aria-label", `Save ${label} WAV`);

    box.append(title, plot, toggle, solo, dl);
    mixerList.append(box);
    rowControls[id] = { box, toggle, solo, dl };
  }

  ctx.cleanup(() => {
    disposed = true;
    stopSources();
    audioCtx?.close().catch(() => {});
    audioCtx = null;
    audioBuffers = null;
  });

  applyGains();
  ctx.show(
    line(playBtn, scrub, clockLabel),
    line(presetAll, presetKaraoke, presetVocals, saveMixBtn),
    mixerList,
    el("span", "note", "Toggle any track while playing, then save the mix or a single stem as WAV."),
  );
  ctx.status("Song split into 4 tracks. Tap Karaoke or Solo to listen, then Save WAV.");
}
