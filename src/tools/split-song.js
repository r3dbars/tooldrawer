import { el, button, line, save, scrollSafe } from "./controls.js";
import { reportOnce, fault, markReported } from "./local-vision.js";
import { mp4AudioToAdts } from "./mp4-audio.js";
import { encodeWav } from "./encode-wav.js";
import { waveform } from "./transport.js";
import { formatTime } from "../ui/components/clock.js";
import { claim, keep, prepare } from "./warm.js";
import { modelTimer, setBackend } from "../ui/metrics.js";
import { modelLabels } from "../telemetry/vocab.js";

// Desktop runs 4-stem HTDemucs v4; phones/low-RAM devices run 2-stem Open-Unmix
// UMX-HQ (35.6 MB, ~586 MB peak RSS vs 3.83 GB) so iOS Safari never OOM-reloads.
const DEMUCS_REPO = "kreiners/htdemucs-fp16-web-onnx";
export const DEMUCS_CFG = {
  mode: "4stem",
  url: "https://huggingface.co/kreiners/htdemucs-fp16-web-onnx/resolve/6e6f405b2f5801ded610f4d8d7818f7efb9a17f8/htdemucs_fp16.onnx",
  sha256: "a7c23067a532b30946d9f2a94b8a2c7e1c0f10d82dc1d9b05d3b5d3876c24077",
  bytes: 91721923,
  mb: 92,
  name: "HTDemucs v4",
};
const UMX_REPO = "MixDirective/open-unmix-umxhq-vocals-onnx";
const UMX_CFG = {
  mode: "2stem",
  url: "https://huggingface.co/MixDirective/open-unmix-umxhq-vocals-onnx/resolve/e06097d3193a4c3168b5ddd2a479a680b1176c16/model.onnx",
  sha256: "f27742bb52b24cb039614dc76d0764e279df3eb2a9d6daa82c6daee3369ec747",
  bytes: 35623512,
  mb: 36,
  name: "Open-Unmix",
};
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
const MOBILE_STEM_ORDER = [
  { id: "vocals", label: "Vocals" },
  { id: "instrumental", label: "Instrumental" },
];

function useMobileModel() {
  const ua = globalThis.navigator?.userAgent || "";
  if (/iPhone|iPad|iPod|Android|Mobile/i.test(ua)) return true;
  if (globalThis.navigator?.maxTouchPoints > 1 && /Macintosh/i.test(ua)) return true;
  const mem = globalThis.navigator?.deviceMemory;
  if (typeof mem === "number" && mem <= 4) return true;
  return false;
}

const activeConfig = () => (useMobileModel() ? UMX_CFG : DEMUCS_CFG);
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
export function stemWorker() {
  let session, sessionMode, loading, step, ran = false;
  const cdn = "https://cdn.jsdelivr.net/npm/";
  const FFT = 4096;
  const HOP = 1024;
  const SEG = 343980;
  const BINS = 2048;
  const FRAMES = 336;
  const OVERLAP = 0.25;
  const mark = (stage, extra) => self.postMessage({ load: stage, ...extra });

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

  function stft(sig, scale = 1 / Math.sqrt(FFT)) {
    const nf = Math.floor((sig.length - FFT) / HOP) + 1;
    const nb = FFT / 2 + 1;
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
        real[off + k] = fr[k] * scale;
        imag[off + k] = fi[k] * scale;
      }
    }
    return { real, imag, nf, nb };
  }

  function istft(real, imag, nf, nb, len, scale = Math.sqrt(FFT)) {
    const out = new Float32Array(len);
    const ws = new Float32Array(len);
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
        out[s + i] += or[i] * w * scale;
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
    if (session && sessionMode === cfg.mode) return session;
    const bytes = await verified(cfg.url, cfg.sha256, cfg.bytes, cachedOnly);
    const base = cdn + "onnxruntime-web@1.23.2/dist/";
    const ort = await import(base + "ort.wasm.min.mjs");
    ort.env.wasm.wasmPaths = base;
    ort.env.wasm.numThreads = 1;
    const s = await ort.InferenceSession.create(bytes, { executionProviders: ["wasm"] });
    mark("session_created");
    session = { ort, s };
    sessionMode = cfg.mode;
    return session;
  }

  // Mobile-friendly 2-stem separation via Open-Unmix UMX-HQ (Vocals + Instrumental).
  async function runOpenUnmix(ort, s, left, right) {
    const total = left.length;
    const centerPad = FFT / 2;
    const sl = stft(reflectPad(left, centerPad, centerPad), 1);
    const sr = stft(reflectPad(right, centerPad, centerPad), 1);
    const nf = sl.nf;
    const nb = sl.nb; // 2049
    const chunkFrames = 320;
    const hopFrames = 260;
    const numChunks = nf <= chunkFrames ? 1 : Math.ceil((nf - chunkFrames) / hopFrames) + 1;

    const vMagL = new Float32Array(nf * nb);
    const vMagR = new Float32Array(nf * nb);
    const fWeight = new Float32Array(nf);

    for (let ci = 0; ci < numChunks; ci++) {
      const fStart = ci * hopFrames;
      const fEnd = Math.min(fStart + chunkFrames, nf);
      const cf = fEnd - fStart;
      const mag = new Float32Array(2 * nb * cf);
      for (let f = 0; f < cf; f++) {
        const srcRow = (fStart + f) * nb;
        for (let b = 0; b < nb; b++) {
          const idx = srcRow + b;
          mag[b * cf + f] = Math.hypot(sl.real[idx], sl.imag[idx]);
          mag[nb * cf + b * cf + f] = Math.hypot(sr.real[idx], sr.imag[idx]);
        }
      }
      const res = await s.run({ magnitude: new ort.Tensor("float32", mag, [1, 2, nb, cf]) });
      const out = res[s.outputNames[0]].data;
      const fade = Math.max(1, Math.floor((chunkFrames - hopFrames) * 0.5));
      for (let f = 0; f < cf; f++) {
        const w =
          numChunks === 1
            ? 1
            : Math.min(
                ci === 0 ? 1 : Math.min((f + 1) / fade, 1),
                ci === numChunks - 1 ? 1 : Math.min((cf - f) / fade, 1),
              );
        const dstRow = (fStart + f) * nb;
        fWeight[fStart + f] += w;
        for (let b = 0; b < nb; b++) {
          vMagL[dstRow + b] += out[b * cf + f] * w;
          vMagR[dstRow + b] += out[nb * cf + b * cf + f] * w;
        }
      }
      res[s.outputNames[0]]?.dispose?.();
      self.postMessage({ progress: { current: ci + 1, total: numChunks } });
    }

    // Apply soft power mask to reconstruct Vocals and Instrumental cleanly.
    const vrL = new Float32Array(nf * nb), viL = new Float32Array(nf * nb);
    const vrR = new Float32Array(nf * nb), viR = new Float32Array(nf * nb);
    const irL = new Float32Array(nf * nb), iiL = new Float32Array(nf * nb);
    const irR = new Float32Array(nf * nb), iiR = new Float32Array(nf * nb);
    for (let f = 0; f < nf; f++) {
      const invW = fWeight[f] > 1e-8 ? 1 / fWeight[f] : 1;
      const row = f * nb;
      for (let b = 0; b < nb; b++) {
        const i = row + b;
        const mL = Math.hypot(sl.real[i], sl.imag[i]);
        const estL = vMagL[i] * invW;
        const rL = Math.max(0, mL - estL);
        const maskL = mL > 1e-8 ? (estL * estL) / (estL * estL + rL * rL + 1e-10) : 0;
        vrL[i] = sl.real[i] * maskL;
        viL[i] = sl.imag[i] * maskL;
        irL[i] = sl.real[i] * (1 - maskL);
        iiL[i] = sl.imag[i] * (1 - maskL);

        const mR = Math.hypot(sr.real[i], sr.imag[i]);
        const estR = vMagR[i] * invW;
        const rR = Math.max(0, mR - estR);
        const maskR = mR > 1e-8 ? (estR * estR) / (estR * estR + rR * rR + 1e-10) : 0;
        vrR[i] = sr.real[i] * maskR;
        viR[i] = sr.imag[i] * maskR;
        irR[i] = sr.real[i] * (1 - maskR);
        iiR[i] = sr.imag[i] * (1 - maskR);
      }
    }

    const paddedLen = (nf - 1) * HOP + FFT;
    const vL = istft(vrL, viL, nf, nb, paddedLen, 1).slice(centerPad, centerPad + total);
    const vR = istft(vrR, viR, nf, nb, paddedLen, 1).slice(centerPad, centerPad + total);
    const iL = istft(irL, iiL, nf, nb, paddedLen, 1).slice(centerPad, centerPad + total);
    const iR = istft(irR, iiR, nf, nb, paddedLen, 1).slice(centerPad, centerPad + total);
    return {
      stems: { vocals: { left: vL, right: vR }, instrumental: { left: iL, right: iR } },
      transfers: [vL.buffer, vR.buffer, iL.buffer, iR.buffer],
    };
  }

  // Desktop 4-stem separation via HTDemucs v4 (Drums, Bass, Other, Vocals).
  async function runDemucs(ort, s, left, right) {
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
        t?.dispose?.();
      }
      if (!timeData) throw Error("Unexpected model output.");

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
    const stems = {
      drums: outputs[0],
      bass: outputs[1],
      other: outputs[2],
      vocals: outputs[3],
    };
    return {
      stems,
      transfers: [
        stems.drums.left.buffer, stems.drums.right.buffer,
        stems.bass.left.buffer, stems.bass.right.buffer,
        stems.other.left.buffer, stems.other.right.buffer,
        stems.vocals.left.buffer, stems.vocals.right.buffer,
      ],
    };
  }

  self.onmessage = async ({ data }) => {
    try {
      if (!session || sessionMode !== data.cfg.mode) {
        loading ||= ensure(data.cfg, !!data.prepare).catch((e) => {
          loading = null;
          throw e;
        });
        await loading;
        loading = null;
        mark("ready");
      }
      if (data.prepare) return self.postMessage({ ready: true });
      step = "model_infer";
      const { ort, s } = session;
      const out =
        data.cfg.mode === "2stem"
          ? await runOpenUnmix(ort, s, data.left, data.right)
          : await runDemucs(ort, s, data.left, data.right);
      if (!ran) {
        ran = true;
        mark("first_output");
      }
      self.postMessage({ stems: out.stems, mode: data.cfg.mode }, out.transfers);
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

function watchLoad(worker, mobile) {
  let timer, attempt = 0, last, ready = false;
  const labels = mobile ? modelLabels(UMX_REPO, "fp32", ORT) : modelLabels(DEMUCS_REPO, "fp16", ORT);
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

function spawn(mobile) {
  const url = URL.createObjectURL(new Blob(["(" + stemWorker.toString() + ")()"], { type: "text/javascript" }));
  try {
    const worker = new Worker(url, { type: "module" });
    watchLoad(worker, mobile);
    return worker;
  } catch (error) {
    reportOnce("worker", error, { tool: "split-song", model_id: "demucs", backend: BACKEND });
    throw error;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function prepareSplitSong() {
  const cfg = activeConfig();
  prepare("split-song", () => spawn(cfg.mode === "2stem"), { prepare: true, cfg });
}

async function decodeStereo44k(file, signal) {
  const raw = await file.arrayBuffer();
  signal.throwIfAborted();
  const copy = raw.slice(0);
  let decoded;
  try {
    decoded = await new OfflineAudioContext(2, 1, SAMPLE_RATE).decodeAudioData(raw);
  } catch {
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

async function separateInWorker(ctx, left, right, cfg) {
  const { signal } = ctx;
  signal.throwIfAborted();
  let w = claim("split-song");
  let kept = false;
  try {
    ctx.status(`Preparing ${cfg.name} on this device…`);
    try {
      w ||= spawn(cfg.mode === "2stem");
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
          if (data.load === "fetch_start") ctx.status(`Downloading ${cfg.name} (${cfg.mb} MB)…`);
          if (data.load === "verify_done") ctx.status("Starting stem model…");
          if (data.load === "ready") {
            ctx.status(
              cfg.mode === "2stem" ? "Separating vocals and instrumental…" : "Splitting vocals, drums, bass and other…",
              0.05,
            );
          }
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
      w.postMessage({ left: sendL, right: sendR, cfg }, [sendL.buffer, sendR.buffer]);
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
  const cfg = activeConfig();
  const order = cfg.mode === "2stem" ? MOBILE_STEM_ORDER : STEM_ORDER;
  ctx.status("Decoding audio…");
  const { left, right, duration } = await decodeStereo44k(file, ctx.signal);
  ctx.signal.throwIfAborted();

  const stems = await separateInWorker(ctx, left, right, cfg);
  ctx.signal.throwIfAborted();

  let nonEmpty = 0;
  let badValues = 0;
  for (const { id } of order) {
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

  // Use a native <audio> element with cached mix Blob URLs so playback works
  // reliably on iPhone Safari (even with the physical Silent switch on).
  const active = Object.fromEntries(order.map((s) => [s.id, true]));
  const mixCache = new Map();
  const media = el("audio");
  media.playsInline = true;
  media.preload = "auto";
  let rafId = 0;
  let disposed = false;

  const activeIds = () => order.filter((s) => active[s.id]).map((s) => s.id);
  const mixUrl = (ids) => {
    const key = ids.join("+");
    if (!key) return "";
    let url = mixCache.get(key);
    if (!url) {
      const mixed = mixStems(stems, ids);
      if (!mixed) return "";
      url = ctx.url(encodeStereoWav(mixed.left, mixed.right, SAMPLE_RATE));
      mixCache.set(key, url);
    }
    return url;
  };

  function updateClock() {
    const t = Number.isFinite(media.currentTime) ? Math.min(duration, media.currentTime) : 0;
    clockLabel.textContent = `${formatTime(t)} / ${formatTime(duration)}`;
    scrub.value = String(Math.round((t / Math.max(duration, 0.01)) * 1000));
    if (!media.paused && !media.ended && !disposed) {
      rafId = requestAnimationFrame(updateClock);
    } else {
      rafId = 0;
    }
  }

  function syncPlayLabel() {
    const playing = !media.paused && !media.ended;
    playBtn.textContent = playing ? "Pause" : "Play mix";
    playBtn.setAttribute("aria-pressed", String(playing));
    if (playing && !rafId) rafId = requestAnimationFrame(updateClock);
  }

  media.addEventListener("play", syncPlayLabel);
  media.addEventListener("pause", () => {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    syncPlayLabel();
  });
  media.addEventListener("ended", () => {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    media.currentTime = 0;
    clockLabel.textContent = `${formatTime(0)} / ${formatTime(duration)}`;
    scrub.value = "0";
    syncPlayLabel();
  });

  function applyGains(preservePosition = true) {
    const ids = activeIds();
    const url = mixUrl(ids);
    saveMixBtn.disabled = ids.length === 0;
    playBtn.disabled = ids.length === 0;
    for (const { id } of order) {
      const row = rowControls[id];
      row.toggle.textContent = active[id] ? "On" : "Muted";
      row.toggle.setAttribute("aria-pressed", String(active[id]));
      row.toggle.className = active[id] ? "studio-btn primary" : "studio-btn";
      row.box.style.opacity = active[id] ? "1" : "0.55";
    }
    if (!url) {
      media.pause();
      return;
    }
    if (media.src === url) return;
    const wasPlaying = !media.paused && !media.ended;
    const at = preservePosition && Number.isFinite(media.currentTime) ? media.currentTime : 0;
    media.src = url;
    if (at > 0.02) {
      const seek = () => {
        try {
          media.currentTime = Math.min(duration - 0.05, at);
        } catch {}
      };
      if (media.readyState >= 1) seek();
      else media.addEventListener("loadedmetadata", seek, { once: true });
    }
    if (wasPlaying) media.play().catch(() => {});
  }

  const playBtn = button(
    "Play mix",
    () => {
      if (!media.paused && !media.ended) {
        media.pause();
      } else {
        if (!media.src) applyGains(false);
        if (media.ended || media.currentTime >= duration - 0.05) media.currentTime = 0;
        media.play().catch(() => {});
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
    clockLabel.textContent = `${formatTime(next)} / ${formatTime(duration)}`;
    try {
      media.currentTime = Math.min(duration - 0.02, next);
    } catch {}
  };

  const clockLabel = el("span", "note", `${formatTime(0)} / ${formatTime(duration)}`);
  clockLabel.style.fontVariantNumeric = "tabular-nums";

  const presetAll = button("All", () => {
    for (const { id } of order) active[id] = true;
    applyGains();
  });
  const presetKaraoke = button("Karaoke", () => {
    for (const { id } of order) active[id] = id !== "vocals";
    applyGains();
  });
  const presetVocals = button("Vocals only", () => {
    for (const { id } of order) active[id] = id === "vocals";
    applyGains();
  });

  const baseName = stemName(file.name);
  const saveMixBtn = button(
    "Save WAV",
    () =>
      ctx.run(async (job) => {
        const ids = order.filter((s) => active[s.id]).map((s) => s.id);
        const mixed = mixStems(stems, ids);
        if (!mixed) throw Error("Turn on at least one track before saving.");
        const tag =
          ids.length === order.length
            ? "mix"
            : !active.vocals && ids.length === order.length - 1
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

  for (const { id, label } of order) {
    const box = el("div", "rail");
    box.style.alignItems = "center";
    box.style.gap = "8px";
    box.style.padding = "8px 10px";
    box.style.borderRadius = "10px";
    box.style.border = "1px solid var(--border, rgba(128,128,128,0.25))";

    const title = el("strong", "", label);
    title.style.minWidth = cfg.mode === "2stem" ? "92px" : "58px";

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
      const alreadySolo = order.every((s) => active[s.id] === (s.id === id));
      for (const s of order) active[s.id] = alreadySolo ? true : s.id === id;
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
    if (rafId) cancelAnimationFrame(rafId);
    media.pause();
    media.removeAttribute("src");
    media.load();
    mixCache.clear();
  });

  media.hidden = true;
  applyGains(false);
  ctx.show(
    media,
    line(playBtn, scrub, clockLabel),
    line(presetAll, presetKaraoke, presetVocals, saveMixBtn),
    mixerList,
    el(
      "span",
      "note",
      cfg.mode === "2stem"
        ? "Mobile mode splits Vocals and Instrumental locally. Open on desktop for 4-track Drums and Bass."
        : "Toggle any track while playing, then save the mix or a single stem as WAV.",
    ),
  );
}
