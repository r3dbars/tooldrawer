// A shorter clip is a prefix of the same signal. Generate each sample once,
// but give each test a private copy so it can corrupt individual samples.
export function syntheticRecording(sampleAt) {
  const clips = new Map();
  return (length, pitch) => {
    let pcm = clips.get(pitch);
    if (!pcm || pcm.length < length) {
      const longer = new Float32Array(length);
      if (pcm) longer.set(pcm);
      for (let i = pcm?.length ?? 0; i < length; i++) longer[i] = sampleAt(i, pitch);
      clips.set(pitch, longer);
      pcm = longer;
    }
    return pcm.slice(0, length);
  };
}

// Build the reference buffers directly, without boxing millions of samples.
export function scaledSamples(pcm, scale) {
  const out = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) {
    out[i] = Math.fround(Math.fround(Math.fround(pcm[i] * 32768) * scale) / 32768);
  }
  return out;
}

export function pcm16(samples) {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767);
  return Buffer.from(out.buffer);
}
