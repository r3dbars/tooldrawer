// Only shorten quiet intervals bounded by sound. Keep the original samples
// around each word and crossfade the room tone in the middle of the pause.
export function shortenPauses(pcm, rate, { keepMs = 450, minMs = 900 } = {}) {
  const meter = pauseMeter(rate);
  meter.push(pcm);
  const { pieces, length, cuts } = meter.plan({ keepMs, minMs });
  if (!cuts) return { audio: pcm, cuts: 0, removedSeconds: 0 };
  const audio = new Float32Array(length);
  let write = 0;
  for (const piece of pieces) {
    audio.set(joinPiece(piece, pcm.subarray(piece.from, piece.to), piece.into && pcm.subarray(piece.into, piece.into + piece.to - piece.from)), write);
    write += piece.to - piece.from;
  }
  return { audio, cuts, removedSeconds: (pcm.length - length) / rate };
}

// Measure a recording in one pass, whole or in parts, so a long one never has
// to sit in memory. Every part except the last holds whole 10 ms frames.
// plan() then lists the pieces of the shortened recording in order.
export function pauseMeter(rate) {
  const frame = Math.max(1, Math.round(rate / 100));
  // A peak guard protects brief consonants that average out over 10 ms.
  const DIGITAL_SILENCE = 1e-6;
  // Exact zeros at the start and end of each frame recover digital silence at
  // sub-frame boundaries.
  const levels = [], lead = [], trail = [];
  let total = 0, loudest = 0, quietestMean = Infinity, sum = 0, active = 0;
  return {
    push(pcm) {
      for (let start = 0; start < pcm.length; start += frame) {
        const end = Math.min(start + frame, pcm.length);
        let power = 0, peak = 0;
        for (let j = start; j < end; j++) {
          const sample = pcm[j];
          power += sample * sample;
          peak = Math.max(peak, Math.abs(sample));
        }
        const rms = Math.sqrt(power / (end - start));
        let first = start, last = end;
        while (first < end && pcm[first] === 0) first++;
        while (last > first && pcm[last - 1] === 0) last--;
        lead.push(first - start);
        trail.push(end - last);
        // Compare against the gate at the precision the levels always had.
        levels.push(Math.fround(Math.max(rms, peak / 4)));
        if (end - start === frame) {
          // Average 100 ms of non-zero audio so one unusually quiet frame in steady
          // noise doesn't lower the threshold, and a digital mute (<= 1e-6 RMS)
          // cannot collapse the room-tone floor to -100 dBFS.
          if (rms > DIGITAL_SILENCE) {
            sum += rms;
            active++;
          }
          if (levels.length % 10 === 0) {
            if (active === 10) quietestMean = Math.min(quietestMean, sum / 10);
            sum = 0;
            active = 0;
          }
        }
        loudest = Math.max(loudest, rms);
      }
      total += pcm.length;
    },
    plan({ keepMs = 450, minMs = 900 } = {}) {
      const unchanged = { pieces: [{ from: 0, to: total }], length: total, cuts: 0 };
      if (!Number.isFinite(rate) || rate <= 0 || !Number.isFinite(keepMs) || !Number.isFinite(minMs)) return unchanged;
      const minimum = Math.ceil((rate * minMs) / 1000),
        keep = Math.max(0, Math.round((rate * keepMs) / 1000));
      if (total <= Math.max(minimum, keep) || !loudest) return unchanged;
      // Require a low noise floor and clear separation from speech, even on
      // very quiet recordings. The absolute ceiling is about -54 dBFS.
      // Protect rises of about 3 dB above sustained room tone.
      const floor = Number.isFinite(quietestMean) ? Math.max(0.00001, quietestMean * 1.4) : 0.00001;
      const gate = Math.min(0.002, loudest * 0.04, floor);
      const edits = [];
      let removed = 0, start = 0;
      for (let i = 0; i < levels.length; i++) {
        if (levels[i] <= gate) continue;
        const end = i * frame + lead[i], gap = end - start;
        if (start > 0 && gap >= minimum && gap > keep) {
          edits.push({ start, skip: gap - keep });
          removed += gap - keep;
        }
        start = (i + 1) * frame - trail[i];
      }
      if (!removed) return unchanged;

      const pieces = [];
      const blend = Math.round(rate * 0.005);
      let read = 0;
      for (let k = 0; k < edits.length; k++) {
        const { start, skip } = edits[k];
        // With little or no pause requested, borrow up to 2.5 ms from
        // either side for the blend. Never overlap a cut or fade the edges.
        const next = edits[k + 1]?.start ?? total;
        const extra = Math.max(
          0, Math.min(Math.floor((blend - keep) / 2), start - read - 1, next - start - skip - keep - 1),
        );
        const fade = Math.min(keep, blend);
        const at = start + Math.floor((keep - fade) / 2);
        pieces.push({ from: read, to: at - extra });
        if (extra) pieces.push({ from: at - extra, to: at, fade: "out" });
        if (fade) pieces.push({ from: at, to: at + fade, into: at + skip });
        read = at + skip + fade;
        if (extra) pieces.push({ from: read, to: read += extra, fade: "in" });
      }
      pieces.push({ from: read, to: total });
      return { pieces: pieces.filter(p => p.to > p.from), length: total - removed, cuts: edits.length };
    },
  };
}

// One piece of the shortened recording: its own samples, a fade at a tight cut,
// or a crossfade from `samples` to the `other` side of the cut.
export function joinPiece({ fade, into }, samples, other) {
  if (!fade && !into) return samples;
  const n = samples.length;
  return samples.map((v, i) => {
    if (fade) return v * ((fade === "out" ? n - 1 - i : i) / n);
    const mix = (i + 1) / (n + 1);
    return v * (1 - mix) + other[i] * mix;
  });
}
