// Browser-side asynchronous, yielding, abortable WAV decode and stereo
// resampling helpers for Remove Background Music. Keeps the main thread
// responsive (~8 ms slices via nextTask) while producing bit-identical
// output to the shared core.js windowed-sinc resampler.
import { nextTask } from "../controls.js";
import {
  createSincResampler,
  MAX_RESAMPLE_FILTER_FLOATS,
  readPcmWavFrames,
  resampledLength,
  SCNET_SAMPLE_RATE,
  wavSampleReader,
} from "./core.js";

const DEFAULT_ASYNC_YIELD_MS = 8;
const TARGET_ASYNC_MACS_PER_BLOCK = 1_500_000;
const SAME_RATE_ASYNC_BLOCK_FRAMES = 65536;

function nowMs() {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

function defaultAsyncBlockFrames(fromRate, toRate, taps, channels) {
  const outPerIn = toRate / fromRate;
  const workPerIn = Math.max(1, outPerIn * Math.max(1, taps) * Math.max(1, channels));
  return Math.max(512, Math.min(16384, Math.floor(TARGET_ASYNC_MACS_PER_BLOCK / workPerIn)));
}

// Asynchronous, yielding, abortable stereo (or mono when srcR === srcL) sinc
// resampler for browser main-thread responsiveness. Shares one filter table
// across L and R and writes directly into preallocated Float32Arrays.
export async function resampleStereoFloat32Async(
  srcL,
  srcR,
  fromRate,
  toRate,
  {
    signal,
    yieldTask = nextTask,
    yieldIntervalMs = DEFAULT_ASYNC_YIELD_MS,
    blockFrames,
    maxFilterFloats = MAX_RESAMPLE_FILTER_FLOATS,
  } = {},
) {
  signal?.throwIfAborted();
  const mono = !srcR || srcR === srcL;
  const len = mono ? srcL.length : Math.min(srcL.length, srcR.length);
  if (len === 0) {
    return { mixL: new Float32Array(0), mixR: new Float32Array(0), sampleRate: toRate };
  }
  if (fromRate === toRate) {
    const mixL = new Float32Array(srcL.subarray(0, len));
    const mixR = mono ? new Float32Array(mixL) : new Float32Array(srcR.subarray(0, len));
    return { mixL, mixR, sampleRate: toRate };
  }

  const resL = createSincResampler(fromRate, toRate, { maxFilterFloats });
  const resR = mono
    ? null
    : createSincResampler(fromRate, toRate, { maxFilterFloats, filters: resL.filters });
  const outLen = resampledLength(len, fromRate, toRate);
  const mixL = new Float32Array(outLen);
  const mixR = mono ? null : new Float32Array(outLen);
  const step = blockFrames ?? defaultAsyncBlockFrames(fromRate, toRate, resL.taps, mono ? 1 : 2);

  let writtenL = 0;
  let writtenR = 0;
  let lastYield = nowMs();
  for (let off = 0; off < len; ) {
    signal?.throwIfAborted();
    const end = Math.min(len, off + step);
    writtenL += resL.pushInto(srcL.subarray(off, end), mixL, writtenL);
    if (resR && mixR) {
      writtenR += resR.pushInto(srcR.subarray(off, end), mixR, writtenR);
    }
    off = end;
    if (off < len && yieldTask) {
      const now = nowMs();
      if (yieldIntervalMs <= 0 || now - lastYield >= yieldIntervalMs) {
        await yieldTask();
        signal?.throwIfAborted();
        lastYield = nowMs();
      }
    }
  }

  signal?.throwIfAborted();
  writtenL += resL.flushInto(mixL, writtenL);
  if (resR && mixR) {
    writtenR += resR.flushInto(mixR, writtenR);
  }
  const finalL = writtenL === outLen ? mixL : mixL.subarray(0, writtenL);
  const finalR = mixR
    ? (writtenR === outLen ? mixR : mixR.subarray(0, writtenR))
    : new Float32Array(finalL);
  return { mixL: finalL, mixR: finalR, sampleRate: toRate };
}

// Asynchronous, yielding, abortable version of decodePcmWavToStereo44k for the
// browser main thread. Produces bit-identical samples while yielding periodically
// via `yieldTask` (defaulting to `nextTask`) and honoring `signal` cancellation.
export async function decodePcmWavToStereo44kAsync(
  input,
  wav,
  {
    targetRate = SCNET_SAMPLE_RATE,
    blockFrames,
    signal,
    yieldTask = nextTask,
    yieldIntervalMs = DEFAULT_ASYNC_YIELD_MS,
    maxFilterFloats = MAX_RESAMPLE_FILTER_FLOATS,
  } = {},
) {
  signal?.throwIfAborted();
  const view = ArrayBuffer.isView(input)
    ? new DataView(input.buffer, input.byteOffset, input.byteLength)
    : new DataView(input);
  const reader = wavSampleReader(wav.isFloat, wav.bits);
  if (!reader) throw new Error(`Unsupported WAV sample format (float=${wav.isFloat}, bits=${wav.bits}).`);

  const { channels, sampleRate, frames } = wav;
  if (frames <= 0) {
    return { mixL: new Float32Array(0), mixR: new Float32Array(0), sampleRate: targetRate };
  }

  if (sampleRate === targetRate) {
    const mixL = new Float32Array(frames);
    const mixR = new Float32Array(frames);
    const step = blockFrames ?? SAME_RATE_ASYNC_BLOCK_FRAMES;
    let lastYield = nowMs();
    for (let done = 0; done < frames; ) {
      signal?.throwIfAborted();
      const count = Math.min(step, frames - done);
      readPcmWavFrames(view, reader, wav, done, count, mixL, mixR, done);
      done += count;
      if (done < frames && yieldTask) {
        const now = nowMs();
        if (yieldIntervalMs <= 0 || now - lastYield >= yieldIntervalMs) {
          await yieldTask();
          signal?.throwIfAborted();
          lastYield = nowMs();
        }
      }
    }
    return { mixL, mixR, sampleRate: targetRate };
  }

  const resL = createSincResampler(sampleRate, targetRate, { maxFilterFloats });
  const resR = channels === 1
    ? null
    : createSincResampler(sampleRate, targetRate, { maxFilterFloats, filters: resL.filters });
  const outLen = resampledLength(frames, sampleRate, targetRate);
  const mixL = new Float32Array(outLen);
  const mixR = channels === 1 ? null : new Float32Array(outLen);
  const step = blockFrames ?? defaultAsyncBlockFrames(sampleRate, targetRate, resL.taps, channels);
  const blkL = new Float32Array(Math.min(step, frames));
  const blkR = channels === 1 ? null : new Float32Array(Math.min(step, frames));

  let writtenL = 0;
  let writtenR = 0;
  let lastYield = nowMs();
  for (let done = 0; done < frames; ) {
    signal?.throwIfAborted();
    const count = Math.min(step, frames - done);
    readPcmWavFrames(view, reader, wav, done, count, blkL, blkR, 0);
    writtenL += resL.pushInto(count === blkL.length ? blkL : blkL.subarray(0, count), mixL, writtenL);
    if (resR && blkR && mixR) {
      writtenR += resR.pushInto(count === blkR.length ? blkR : blkR.subarray(0, count), mixR, writtenR);
    }
    done += count;
    if (done < frames && yieldTask) {
      const now = nowMs();
      if (yieldIntervalMs <= 0 || now - lastYield >= yieldIntervalMs) {
        await yieldTask();
        signal?.throwIfAborted();
        lastYield = nowMs();
      }
    }
  }

  signal?.throwIfAborted();
  writtenL += resL.flushInto(mixL, writtenL);
  if (resR && mixR) {
    writtenR += resR.flushInto(mixR, writtenR);
  }

  const finalL = writtenL === outLen ? mixL : mixL.subarray(0, writtenL);
  const finalR = mixR
    ? (writtenR === outLen ? mixR : mixR.subarray(0, writtenR))
    : new Float32Array(finalL);
  return { mixL: finalL, mixR: finalR, sampleRate: targetRate };
}
