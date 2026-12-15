// Seconds. At every future boundary the next phrase must already be available.
// The latest of those deadlines determines how much to buffer before starting.
export function leadTime(available, rate, future, elapsed = 0) {
  let produced = 0, wait = 0, playable = available / rate;
  if (Array.isArray(future)) {
    for (let i = 0, n = future.length; i < n; i++) {
      const item = future[i];
      produced += item.render;
      wait = Math.max(wait, produced - elapsed - playable);
      playable += item.seconds / rate;
    }
    return wait;
  }
  for (const { render, seconds } of future) {
    produced += render;
    wait = Math.max(wait, produced - elapsed - playable);
    playable += seconds / rate;
  }
  return wait;
}

export class Forecast {
  constructor(units) {
    this.units = units;
    this.done = 0;
    this.measured = 0;
    this.seconds = 0;
    this.render = 0;
    this.last = 0;
    let total = 0;
    for (let i = 0, n = units.length; i < n; i++) total += units[i];
    this._total = total;
    this._doneWeight = 0;
    this._doneCount = 0;
  }
  record(seconds, render, cached) {
    const units = this.units[this.done++];
    this._doneWeight += units;
    this._doneCount = this.done;
    if (cached) return;
    this.measured += units;
    this.seconds += seconds;
    this.render += render;
    this.last = render / units;
  }
  get fraction() {
    if (this._doneCount === this.done) return this._doneWeight / this._total;
    const units = this.units;
    let done = 0, total = 0;
    for (let i = 0, n = units.length; i < n; i++) {
      const u = units[i];
      if (i < this.done) done += u;
      total += u;
    }
    return done / total;
  }
  canStart(available, rate, age) {
    const units = this.units, len = units.length, done = this.done;
    if (done === len) return true;
    if (!this.measured || available / rate < .5) return false;
    // Avoid overconfidence from a very short opener. Shorter speech and
    // slower synthesis are the two directions that risk an underrun.
    const cost = Math.max(this.render / this.measured, this.last * .9);
    if (age > cost * units[done] * 1.08) return false;
    const elapsed = age === undefined ? 0 : age;
    const pace = this.seconds / this.measured;
    let produced = 0, playable = Math.max(0, available - .35 * rate) / rate;
    for (let i = done; i < len; i++) {
      const n = units[i];
      produced += cost * n * 1.08;
      if (!(produced - elapsed - playable <= 0)) return false;
      playable += (pace * n * .96) / rate;
    }
    return true;
  }
}

// Reusable Float64 scratch buffers for stretch() decimated correlation
// (hop <= 480, search radius <= 180 => m <= 120, span <= 91 + 120 - 1 = 210).
const STRETCH_REF = new Float64Array(120);
const STRETCH_CAND = new Float64Array(216);
const STRETCH_PFX = new Float64Array(217);
const INV_I16 = 1 / 32768;
const INV_I16_SQ = 1 / 1073741824;

// Pitch-preserving overlap-add for the three non-native speeds. Match a
// waveform near each target before crossfading, leaving the saved WAV intact.
// Phrases under 80 ms use shorter frames so they keep the same tempo.
function stretch(input, rate) {
  if (rate === 1) return input;
  const inLen = input.length;
  const hop = Math.min(480, inLen >> 2 || 1);
  const outLen = Math.round(inLen / rate);
  const output = new Float32Array(outLen);
  output.set(input.subarray(0, Math.min(hop * 2, outLen)));
  const hop2 = hop * 2;
  for (let i = hop; i < outLen; i += hop) {
    // Frames that reach the end aim at the phrase's own ending, so a short
    // phrase drops audio from its middle rather than its last syllable.
    const left = outLen - i;
    const last = inLen - (hop2 < left ? hop2 : left);
    const target = left > hop2 ? Math.min(last, Math.round(i * rate)) : last;
    let best = target, score = -Infinity;
    const size = hop < left ? hop : left;
    const jMin = target > 180 ? target - 180 : 0;
    const jMax = target + 180 < last ? target + 180 : last;
    if (jMin <= jMax) {
      const m = ((size - 1) >> 2) + 1;
      const m4 = m & ~3;
      for (let t = 0, idx = i; t < m; t++, idx += 4) STRETCH_REF[t] = output[idx];
      for (let parity = 0; parity <= 2; parity += 2) {
        const base = jMin + parity;
        if (base > jMax) break;
        const count = ((jMax - base) >> 2) + 1;
        const span = count + m - 1;
        STRETCH_PFX[0] = 0;
        let acc = 0;
        for (let t = 0, idx = base; t < span; t++, idx += 4) {
          const v = input[idx];
          STRETCH_CAND[t] = v;
          // Exact integer-scaled prefix sum avoids cancellation error for PCM16 samples.
          const iv = v * 32768;
          acc += iv * iv;
          STRETCH_PFX[t + 1] = acc;
        }
        let q = 0;
        for (; q + 7 < count; q += 8) {
          let xy0 = 0, xy1 = 0, xy2 = 0, xy3 = 0, xy4 = 0, xy5 = 0, xy6 = 0, xy7 = 0;
          let v0 = STRETCH_CAND[q], v1 = STRETCH_CAND[q + 1], v2 = STRETCH_CAND[q + 2], v3 = STRETCH_CAND[q + 3];
          let v4 = STRETCH_CAND[q + 4], v5 = STRETCH_CAND[q + 5], v6 = STRETCH_CAND[q + 6];
          let t = 0;
          for (; t < m4; t += 4) {
            const p = q + t;
            const r0 = STRETCH_REF[t], r1 = STRETCH_REF[t + 1], r2 = STRETCH_REF[t + 2], r3 = STRETCH_REF[t + 3];
            const v7 = STRETCH_CAND[p + 7], v8 = STRETCH_CAND[p + 8], v9 = STRETCH_CAND[p + 9], v10 = STRETCH_CAND[p + 10];
            xy0 += r0 * v0; xy1 += r0 * v1; xy2 += r0 * v2; xy3 += r0 * v3; xy4 += r0 * v4; xy5 += r0 * v5; xy6 += r0 * v6; xy7 += r0 * v7;
            xy0 += r1 * v1; xy1 += r1 * v2; xy2 += r1 * v3; xy3 += r1 * v4; xy4 += r1 * v5; xy5 += r1 * v6; xy6 += r1 * v7; xy7 += r1 * v8;
            xy0 += r2 * v2; xy1 += r2 * v3; xy2 += r2 * v4; xy3 += r2 * v5; xy4 += r2 * v6; xy5 += r2 * v7; xy6 += r2 * v8; xy7 += r2 * v9;
            xy0 += r3 * v3; xy1 += r3 * v4; xy2 += r3 * v5; xy3 += r3 * v6; xy4 += r3 * v7; xy5 += r3 * v8; xy6 += r3 * v9; xy7 += r3 * v10;
            v0 = v4; v1 = v5; v2 = v6; v3 = v7; v4 = v8; v5 = v9; v6 = v10;
          }
          for (; t < m; t++) {
            const r = STRETCH_REF[t], v7 = STRETCH_CAND[q + t + 7];
            xy0 += r * v0; xy1 += r * v1; xy2 += r * v2; xy3 += r * v3;
            xy4 += r * v4; xy5 += r * v5; xy6 += r * v6; xy7 += r * v7;
            v0 = v1; v1 = v2; v2 = v3; v3 = v4; v4 = v5; v5 = v6; v6 = v7;
          }
          const j0 = base + (q << 2);
          let match;
          if (!(score > 0 && xy0 <= 0)) { match = xy0 / Math.sqrt(.00001 + (STRETCH_PFX[q + m] - STRETCH_PFX[q]) * INV_I16_SQ); if (match > score || (match === score && j0 < best)) { score = match; best = j0; } }
          if (!(score > 0 && xy1 <= 0)) { match = xy1 / Math.sqrt(.00001 + (STRETCH_PFX[q + 1 + m] - STRETCH_PFX[q + 1]) * INV_I16_SQ); if (match > score || (match === score && j0 + 4 < best)) { score = match; best = j0 + 4; } }
          if (!(score > 0 && xy2 <= 0)) { match = xy2 / Math.sqrt(.00001 + (STRETCH_PFX[q + 2 + m] - STRETCH_PFX[q + 2]) * INV_I16_SQ); if (match > score || (match === score && j0 + 8 < best)) { score = match; best = j0 + 8; } }
          if (!(score > 0 && xy3 <= 0)) { match = xy3 / Math.sqrt(.00001 + (STRETCH_PFX[q + 3 + m] - STRETCH_PFX[q + 3]) * INV_I16_SQ); if (match > score || (match === score && j0 + 12 < best)) { score = match; best = j0 + 12; } }
          if (!(score > 0 && xy4 <= 0)) { match = xy4 / Math.sqrt(.00001 + (STRETCH_PFX[q + 4 + m] - STRETCH_PFX[q + 4]) * INV_I16_SQ); if (match > score || (match === score && j0 + 16 < best)) { score = match; best = j0 + 16; } }
          if (!(score > 0 && xy5 <= 0)) { match = xy5 / Math.sqrt(.00001 + (STRETCH_PFX[q + 5 + m] - STRETCH_PFX[q + 5]) * INV_I16_SQ); if (match > score || (match === score && j0 + 20 < best)) { score = match; best = j0 + 20; } }
          if (!(score > 0 && xy6 <= 0)) { match = xy6 / Math.sqrt(.00001 + (STRETCH_PFX[q + 6 + m] - STRETCH_PFX[q + 6]) * INV_I16_SQ); if (match > score || (match === score && j0 + 24 < best)) { score = match; best = j0 + 24; } }
          if (!(score > 0 && xy7 <= 0)) { match = xy7 / Math.sqrt(.00001 + (STRETCH_PFX[q + 7 + m] - STRETCH_PFX[q + 7]) * INV_I16_SQ); if (match > score || (match === score && j0 + 28 < best)) { score = match; best = j0 + 28; } }
        }
        for (; q < count; q++) {
          let xy = 0;
          for (let t = 0; t < m; t++) xy += STRETCH_REF[t] * STRETCH_CAND[q + t];
          const j = base + (q << 2);
          const match = xy / Math.sqrt(.00001 + (STRETCH_PFX[q + m] - STRETCH_PFX[q]) * INV_I16_SQ);
          if (match > score || (match === score && j < best)) { score = match; best = j; }
        }
      }
    }
    for (let k = 0; k < size; k++) output[i + k] += (input[best + k] - output[i + k]) * k / hop;
    const tailStart = i + hop;
    if (tailStart < outLen) {
      const rem = outLen - tailStart;
      const copyLen = hop < rem ? hop : rem;
      output.set(input.subarray(best + hop, best + hop + copyLen), tailStart);
    }
  }
  return output;
}

// Queue PCM directly on one clock. No src changes, decoder startup, or
// reliance on a main-thread ended event between neighboring phrases.
export class SpeechQueue {
  constructor(onDrain) {
    this.onDrain = onDrain;
    this.sources = new Set();
    this.offset = 0;
    this.playing = false;
  }
  unlock() {
    try {
      this.ctx ??= new AudioContext({ sampleRate: 24000 });
      if (this.ctx.state !== "running") return Promise.race([
        this.ctx.resume().catch(() => {}), new Promise(resolve => setTimeout(resolve, 1000))
      ]);
    } catch {}
  }
  get time() {
    return this.playing ? Math.min(this.end, this.offset + Math.max(0, this.ctx.currentTime - this.origin) * this.rate) : this.offset;
  }
  pause() {
    this.offset = this.time;
    this.playing = false;
    for (const node of this.sources) { node.onended = null; node.stop(); node.disconnect(); }
    this.sources.clear();
  }
  start(parts, rate) {
    this.rate = rate;
    this.origin = this.ctx.currentTime + .045;
    this.cursor = this.origin;
    this.playing = true;
    for (let i = 0; i < parts.length; i++) this.append(parts[i]);
  }
  append(part) {
    if (!this.playing || part.end <= this.offset) return;
    const samples = part.bytes.byteLength >> 1;
    if (!samples) return;
    const ctx = this.ctx;
    const src = new Int16Array(part.bytes.buffer, part.bytes.byteOffset, samples);
    const pcm = new Float32Array(samples);
    const end2 = samples & ~1;
    let k = 0;
    for (; k < end2; k += 2) {
      pcm[k] = src[k] * INV_I16;
      pcm[k + 1] = src[k + 1] * INV_I16;
    }
    if (k < samples) pcm[k] = src[k] * INV_I16;
    const data = stretch(pcm, this.rate);
    if (!data.length) return; // AudioBuffer cannot be empty.
    const buf = ctx.createBuffer(1, data.length, 24000);
    buf.copyToChannel(data, 0);
    const node = ctx.createBufferSource();
    node.buffer = buf;
    node.connect(ctx.destination);
    const skip = Math.max(0, this.offset - part.start) / this.rate;
    this.sources.add(node);
    node.onended = () => {
      node.disconnect();
      if (!this.sources.delete(node) || this.sources.size) return;
      this.offset = this.end;
      this.playing = false;
      this.onDrain();
    };
    // A late chunk can arrive before the previous source's ended callback.
    // Shift the clock by the gap so the next phrase cannot overlap it.
    const late = Math.max(0, ctx.currentTime - this.cursor);
    this.origin += late;
    this.cursor += late;
    node.start(this.cursor, skip);
    this.cursor += buf.duration - skip;
    this.end = part.end;
  }
}
