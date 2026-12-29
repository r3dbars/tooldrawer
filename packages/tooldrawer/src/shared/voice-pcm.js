// Serialized into the standard inference worker and imported by the JS worker.
// `gain` is the voice's fixed level (kokoro-voices.js, quick-voices.js). With one,
// the few peaks above 0.7 bend toward -1 dB, so a louder voice never clips.
export function packVoice(pcm, sampling_rate, gain) {
  let peak = 0;
  for (let i = 0; i < pcm.length; i++) peak = Math.max(peak, Math.abs(pcm[i]));
  if (!Number.isFinite(peak) || peak < 0.00001) throw new Error("Invalid voice output");
  // Pack the WAV payload and waveform in the worker while this sentence
  // is resident. Avoid retaining or transferring model-owned buffers.
  const audio = new Uint8Array(pcm.length * 2);
  const samples = new DataView(audio.buffer);
  const peaks = new Float32Array(Math.ceil(pcm.length / 96));
  for (let i = 0; i < pcm.length; i++) {
    let value = pcm[i] * (gain || 1);
    const over = Math.abs(value) - 0.7;
    if (gain && over > 0) value = Math.sign(value) * (0.7 + 0.19 * Math.tanh(over / 0.19));
    value = Math.max(-1, Math.min(1, value));
    samples.setInt16(i * 2, value * 0x7fff, true);
    peaks[Math.floor(i / 96)] += value * value;
  }
  for (let i = 0; i < peaks.length; i++) {
    peaks[i] = Math.sqrt(peaks[i] / Math.min(96, pcm.length - i * 96));
  }
  return { audio, peaks, sampling_rate };
}
