// Serialized into the standard inference worker and imported by the JS worker.
export function packVoice(pcm, sampling_rate) {
  const len = pcm.length;
  if (!len) throw new Error("Invalid voice output");
  // Pack the WAV payload and waveform in the worker while this sentence
  // is resident. Avoid retaining or transferring model-owned buffers.
  const audio = new Uint8Array(len * 2);
  const peaks = new Float32Array(Math.ceil(len / 96));
  const isLittleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
  let loud = false;
  if (isLittleEndian) {
    const int16 = new Int16Array(audio.buffer);
    const fullEnd = len - (len % 96);
    let b = 0;
    for (let start = 0; start < fullEnd; b++, start += 96) {
      let s0 = 0, s1 = 0, s2 = 0, s3 = 0;
      const end = start + 96;
      for (let i = start; i < end; i += 4) {
        let a = pcm[i], x = pcm[i + 1], c = pcm[i + 2], d = pcm[i + 3];
        let aa = a * a, xx = x * x, cc = c * c, dd = d * d;
        if (!(aa <= 1 && xx <= 1 && cc <= 1 && dd <= 1)) {
          if (!(aa <= 1)) { if (!Number.isFinite(+a)) throw new Error("Invalid voice output"); a = a > 1 ? 1 : -1; aa = 1; loud = true; }
          if (!(xx <= 1)) { if (!Number.isFinite(+x)) throw new Error("Invalid voice output"); x = x > 1 ? 1 : -1; xx = 1; loud = true; }
          if (!(cc <= 1)) { if (!Number.isFinite(+c)) throw new Error("Invalid voice output"); c = c > 1 ? 1 : -1; cc = 1; loud = true; }
          if (!(dd <= 1)) { if (!Number.isFinite(+d)) throw new Error("Invalid voice output"); d = d > 1 ? 1 : -1; dd = 1; loud = true; }
        }
        int16[i] = a * 0x7fff;
        int16[i + 1] = x * 0x7fff;
        int16[i + 2] = c * 0x7fff;
        int16[i + 3] = d * 0x7fff;
        s0 += aa;
        s1 += xx;
        s2 += cc;
        s3 += dd;
      }
      const meanSq = ((s0 + s1) + (s2 + s3)) / 96;
      if (meanSq >= 1.01e-10) loud = true;
      peaks[b] = Math.sqrt(meanSq);
    }
    if (fullEnd < len) {
      let sumSq = 0;
      for (let i = fullEnd; i < len; i++) {
        let s = pcm[i];
        let ss = s * s;
        if (!(ss <= 1)) {
          if (!Number.isFinite(+s)) throw new Error("Invalid voice output");
          s = s > 1 ? 1 : -1;
          ss = 1;
          loud = true;
        }
        int16[i] = s * 0x7fff;
        sumSq += ss;
      }
      const meanSq = sumSq / (len - fullEnd);
      if (meanSq >= 1.01e-10) loud = true;
      peaks[b] = Math.sqrt(meanSq);
    }
  } else {
    for (let b = 0, start = 0; start < len; b++, start += 96) {
      const end = start + 96 < len ? start + 96 : len;
      let sumSq = 0;
      for (let i = start; i < end; i++) {
        let s = pcm[i];
        if (!(s >= -1 && s <= 1)) {
          if (!Number.isFinite(+s)) throw new Error("Invalid voice output");
          s = s > 1 ? 1 : -1;
          loud = true;
        }
        const q = (s * 0x7fff) | 0;
        const p = i * 2;
        audio[p] = q;
        audio[p + 1] = q >> 8;
        sumSq += s * s;
      }
      const meanSq = sumSq / (end - start);
      if (meanSq >= 1.01e-10) loud = true;
      peaks[b] = Math.sqrt(meanSq);
    }
  }
  if (!loud) {
    let peak = 0;
    for (let i = 0; i < len; i++) {
      const a = Math.abs(pcm[i]);
      if (a > peak) peak = a;
    }
    if (!Number.isFinite(peak) || peak < 0.00001) throw new Error("Invalid voice output");
  }
  return { audio, peaks, sampling_rate };
}
