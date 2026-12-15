// Soft wood/felt ticks: band-passed noise grain plus a short damped knock.
// [noise Hz, seconds, level, knock Hz, knock pitch ratio, delay]
const K = {
  tap: [[1800, 0.04, 0.05, 520, 0.8]],
  select: [[2300, 0.045, 0.05, 660, 0.82]],
  open: [[1300, 0.07, 0.045, 340, 1.18]],
  close: [[1000, 0.06, 0.045, 360, 0.72]],
  success: [
    [1500, 0.05, 0.04, 440, 0.85],
    [1900, 0.06, 0.04, 660, 0.85, 0.055],
  ],
};

function knock(ctx, [f, d, g, p, r, w = 0]) {
  const t = ctx.currentTime + w,
    sr = ctx.sampleRate,
    n = Math.ceil(sr * d);
  const b = ctx.createBuffer(1, n, sr),
    c = b.getChannelData(0);
  for (let i = 0; i < n; i++) c[i] = (Math.random() * 2 - 1) * (1 - i / n) ** 4;
  const s = ctx.createBufferSource(),
    bp = ctx.createBiquadFilter();
  const o = ctx.createOscillator(),
    og = ctx.createGain(),
    out = ctx.createGain();
  s.buffer = b;
  bp.type = "bandpass";
  bp.frequency.value = f;
  bp.Q.value = 1.1;
  o.frequency.setValueAtTime(p, t);
  o.frequency.exponentialRampToValueAtTime(p * r, t + d);
  og.gain.setValueAtTime(1e-4, t);
  og.gain.exponentialRampToValueAtTime(0.5, t + 0.004);
  og.gain.exponentialRampToValueAtTime(1e-4, t + d);
  out.gain.value = g;
  s.connect(bp).connect(out);
  o.connect(og).connect(out);
  out.connect(ctx.destination);
  o.onended = () => [s, bp, o, og, out].forEach((x) => x.disconnect());
  s.start(t);
  o.start(t);
  o.stop(t + d + 0.01);
}

export function playTone(ctx, kind) {
  const k = Object.hasOwn(K, kind) && K[kind];
  if (!k || !ctx || ctx.state !== "running") return;
  try {
    k.forEach((v) => knock(ctx, v));
  } catch {}
}
