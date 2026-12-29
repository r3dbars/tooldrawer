// The tap, key and result sounds, made from damped notes and noise clicks.
// [seconds, notes: [Hz, level, decay, start, pitch drop], clicks: [level, decay, start]]
// Everyday sounds are short and quiet. Only a finished result gets the long, bright one.
const TONES = {
  press: [.2, [[146.83, .115, 42, 0, .35], [293.66, .045, 80, 0, .2]], [[.11, 420, 0]]],
  release: [.1, [[293.66, .03, 75, 0, 0], [587.33, .028, 85, 0, 0]], [[.05, 600, 0]]],
  tap: [.07, [[587.33, .026, 85, 0, .1]], [[.028, 550, 0]]],
  select: [.08, [[880, .022, 75, 0, .05]], [[.026, 600, 0]]],
  open: [.14, [[440, .022, 65, 0, 0], [587.33, .024, 55, .042, 0]], [[.022, 500, 0]]],
  close: [.14, [[587.33, .022, 65, 0, 0], [440, .024, 55, .042, 0]], [[.022, 500, 0], [.014, 500, .042]]],
  success: [.62, [[146.83, .13, 26, 0, .5], [293.66, .04, 40, 0, .15], [1174.66, .06, 10, .012, 0], [1760, .022, 15, .012, 0], [880, .03, 13, .012, 0]], [[.16, 480, 0], [.05, 300, .006]]],
};

export function synth(ctx, seconds, fill) {
  const rate = ctx.sampleRate, len = Math.ceil(rate * seconds);
  const buffer = ctx.createBuffer(1, len, rate);
  fill(buffer.getChannelData(0), rate, len);
  return buffer;
}

// Fresh noise and a slightly different level each time, so repeated presses never sound identical.
export function tone(ctx, kind, tune = 1, level = 1) {
  const [seconds, notes, clicks] = TONES[kind];
  const vary = amount => 1 + (Math.random() * 2 - 1) * amount;
  // Two-note sounds and the result stay exactly in tune.
  if (seconds < .11 || kind === "press") tune *= vary(.012);
  level *= vary(.06);
  return synth(ctx, seconds, (out, rate, len) => {
    for (const [hz, gain, decay, start, drop] of notes) for (let i = Math.round(start * rate); i < len; i++) {
      const t = i / rate - start, p = 2 * Math.PI * hz * tune * (t + drop * (1 - Math.exp(-90 * t)) / 90);
      out[i] += gain * level * (1 - Math.exp(-900 * t)) * Math.exp(-decay * t) * (Math.sin(p) + .1 * Math.sin(2 * p) * Math.exp(-25 * t));
    }
    for (const [gain, decay, start] of clicks) {
      let noise = 0;
      for (let i = Math.round(start * rate); i < len; i++) {
        const t = i / rate - start;
        if (t > .05) break;
        noise += .45 * (Math.random() * 2 - 1 - noise);
        out[i] += gain * level * noise * Math.exp(-decay * t) * Math.min(1, t * 4000);
      }
    }
    for (let i = 0; i < 400 && i < len; i++) out[len - 1 - i] *= i / 400;
  });
}
