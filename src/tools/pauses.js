// Only shorten quiet intervals bounded by sound. Keep the original samples
// around each word and crossfade the room tone in the middle of the pause.
export function shortenPauses(pcm, rate, { keepMs = 450, minMs = 900 } = {}) {
  const unchanged = { audio: pcm, cuts: 0, removedSeconds: 0 };
  if (!Number.isFinite(rate) || rate <= 0 || !Number.isFinite(keepMs) || !Number.isFinite(minMs)) return unchanged;
  const frame = Math.max(1, Math.round(rate / 100)),
    minimum = Math.ceil((rate * minMs) / 1000),
    keep = Math.max(0, Math.round((rate * keepMs) / 1000));
  if (pcm.length <= Math.max(minimum, keep)) return unchanged;

  // A peak guard protects brief consonants that average out over 10 ms.
  const DIGITAL_SILENCE = 1e-6;
  const levels = new Float32Array(Math.ceil(pcm.length / frame));
  let loudest = 0, quietestMean = Infinity, sum = 0, active = 0;
  for (let i = 0; i < levels.length; i++) {
    const start = i * frame, end = Math.min(start + frame, pcm.length);
    let power = 0, peak = 0;
    for (let j = start; j < end; j++) {
      const sample = pcm[j];
      power += sample * sample;
      peak = Math.max(peak, Math.abs(sample));
    }
    const rms = Math.sqrt(power / (end - start));
    levels[i] = Math.max(rms, peak / 4);
    if (end - start === frame) {
      // Average 100 ms of non-zero audio so one unusually quiet frame in steady
      // noise doesn't lower the threshold, and a digital mute (<= 1e-6 RMS)
      // cannot collapse the room-tone floor to -100 dBFS.
      if (rms > DIGITAL_SILENCE) {
        sum += rms;
        active++;
      }
      if ((i + 1) % 10 === 0) {
        if (active === 10) quietestMean = Math.min(quietestMean, sum / 10);
        sum = 0;
        active = 0;
      }
    }
    loudest = Math.max(loudest, rms);
  }
  if (!loudest) return unchanged;
  // Require a low noise floor and clear separation from speech, even on
  // very quiet recordings. The absolute ceiling is about -54 dBFS.
  // Protect rises of about 3 dB above sustained room tone.
  const floor = Number.isFinite(quietestMean) ? Math.max(0.00001, quietestMean * 1.4) : 0.00001;
  const gate = Math.min(0.002, loudest * 0.04, floor);
  const edits = [];
  let removed = 0, start = 0;
  for (let i = 0; i < levels.length; i++) {
    if (levels[i] <= gate) continue;
    let end = i * frame;
    if (start > 0 && end > start) {
      // Recover exact digital silence at sub-frame boundaries.
      while (start > 0 && pcm[start - 1] === 0) start--;
      while (end < pcm.length && pcm[end] === 0) end++;
      const gap = end - start;
      if (gap >= minimum && gap > keep) {
        edits.push({ start, skip: gap - keep });
        removed += gap - keep;
      }
    }
    start = (i + 1) * frame;
  }
  if (!removed) return unchanged;

  const audio = new Float32Array(pcm.length - removed);
  const blend = Math.round(rate * 0.005);
  let read = 0, write = 0;
  for (let k = 0; k < edits.length; k++) {
    const { start, skip } = edits[k];
    // With little or no pause requested, borrow up to 2.5 ms from
    // either side for the blend. Never overlap a cut or fade the edges.
    const next = edits[k + 1]?.start ?? pcm.length;
    const extra = Math.max(
      0, Math.min(Math.floor((blend - keep) / 2), start - read - 1, next - start - skip - keep - 1),
    );
    const fade = Math.min(keep, blend);
    const at = start + Math.floor((keep - fade) / 2);
    audio.set(pcm.subarray(read, at - extra), write);
    write += at - extra - read;
    for (let i = extra; i > 0; i--) audio[write++] = pcm[at - i] * ((i - 1) / extra);
    for (let i = 0; i < fade; i++) {
      const mix = (i + 1) / (fade + 1);
      audio[write++] = pcm[at + i] * (1 - mix) + pcm[at + skip + i] * mix;
    }
    read = at + skip + fade;
    for (let i = 0; i < extra; i++) audio[write++] = pcm[read++] * (i / extra);
  }
  audio.set(pcm.subarray(read), write);
  return { audio, cuts: edits.length, removedSeconds: removed / rate };
}
