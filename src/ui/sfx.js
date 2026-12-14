let ac = null;

export function getAudioContext() {
  if (document.documentElement.dataset.sound !== "on") return null;
  try {
    if (!ac || ac.state === "closed") {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      ac = new Ctx();
    }
    if (ac.state === "suspended") {
      ac.resume().catch(() => {});
    }
    return ac;
  } catch {
    return null;
  }
}

export function tick(soft = false) {
  const a = getAudioContext();
  if (!a) return;
  try {
    const t = a.currentTime + 0.002;
    const len = Math.floor(a.sampleRate * 0.016);
    const buf = a.createBuffer(1, len, a.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 5);
    }
    const src = a.createBufferSource();
    src.buffer = buf;
    const bp = a.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.value = soft ? 2600 : 3400;
    bp.Q.value = 0.8;
    const g = a.createGain();
    g.gain.value = soft ? 0.05 : 0.085;
    src.connect(bp);
    bp.connect(g);
    g.connect(a.destination);
    src.start(t);

    const o = a.createOscillator();
    o.type = "sine";
    o.frequency.setValueAtTime(190, t);
    o.frequency.exponentialRampToValueAtTime(70, t + 0.045);
    const og = a.createGain();
    og.gain.setValueAtTime(soft ? 0.025 : 0.05, t);
    og.gain.exponentialRampToValueAtTime(0.0001, t + 0.055);
    o.connect(og);
    og.connect(a.destination);
    o.start(t);
    o.stop(t + 0.07);
  } catch {
    // ignore autoplay restriction
  }
}

const sounds = {
  tick: [[0, 970, 0.045]],
  click: [[0, 510, 0.08], [0.013, 330, 0.04]],
  open: [[0, 380, 0.065], [0.043, 660, 0.055]],
  close: [[0, 540, 0.05], [0.034, 270, 0.085]],
};

// A short contact transient followed by two damped resonances.
export function cue(kind) {
  if (!Object.hasOwn(sounds, kind)) return;
  // Never queue animation sounds while the browser is waiting for user input.
  if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return;
  const audio = getAudioContext();
  if (!audio) return;
  try {
    const now = audio.currentTime;
    for (const [delay, hz, level] of sounds[kind]) {
      const rate = audio.sampleRate;
      const buffer = audio.createBuffer(1, Math.ceil(rate * 0.065), rate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < data.length; i++) {
        const t = i / rate;
        const phase = 2 * Math.PI * hz * t;
        const attack = (Math.random() - 0.5) * Math.exp(-850 * t);
        const body = Math.sin(phase) + 0.32 * Math.sin(2.68 * phase);
        data[i] = level * (attack + body * Math.exp(-125 * t));
      }
      const source = audio.createBufferSource();
      source.buffer = buffer;
      source.connect(audio.destination);
      source.start(now + delay);
    }
  } catch {
    // Audio may be unavailable in an embedded browser.
  }
}

// Each surface sets its initial preference. Some chat hosts disable storage.
let effectVolume = 1;
export function setupSound({ defaultOn = false, storageKey = "td-sound", volume = 1 } = {}) {
  effectVolume = volume;
  const button = document.getElementById("sound");
  if (!button) return;
  function apply(on) {
    document.documentElement.dataset.sound = on ? "on" : "off";
    button.setAttribute("aria-pressed", String(on));
    button.title = on ? "Turn off sound effects" : "Turn on sound effects";
  }
  let enabled = defaultOn;
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved !== null) enabled = saved === "on";
  } catch {}
  apply(enabled);
  button.addEventListener("click", () => {
    enabled = !enabled;
    if (!enabled) powerChime(false);
    apply(enabled);
    try { localStorage.setItem(storageKey, enabled ? "on" : "off"); } catch {}
    if (enabled) powerChime(true);
  });
}

// Voice transport. Keep the switch and key effects independent of speech.
const activeEffects = new Map();
function playEffect(ctx, buffer) {
  const src = ctx.createBufferSource();
  const gain = ctx.createGain();
  src.buffer = buffer;
  gain.gain.value = effectVolume * 10 ** (-2 / 20);
  src.connect(gain).connect(ctx.destination);
  src.onended = () => activeEffects.delete(src);
  src.start();
  activeEffects.set(src, gain);
}

// Play the descending confirmation before the sound preference switches off.
function powerChime(on) {
  const ctx = getAudioContext();
  if (!ctx) return;
  for (const [src, gain] of activeEffects) {
    gain.gain.setTargetAtTime(0, ctx.currentTime, .003);
    src.stop(ctx.currentTime + .015);
  }
  const rate = ctx.sampleRate;
  const buf = ctx.createBuffer(1, Math.ceil(rate * (on ? .46 : .38)), rate);
  const samples = buf.getChannelData(0);
  const notes = on ? [392, 587.33, 783.99] : [783.99, 587.33, 392];
  notes.forEach((hz, n) => {
    const start = Math.round(n * (on ? .074 : .061) * rate);
    for (let i = start; i < samples.length; i++) {
      const t = (i - start) / rate;
      const phase = 2 * Math.PI * hz * (t + (on ? -.001 : .001) * (1 - Math.exp(-60 * t)));
      const envelope = (1 - Math.exp(-520 * t)) * Math.exp(-(n === 2 ? 16 : 27) * t);
      const bell = Math.sin(phase) + .18 * Math.sin(phase * 2.01) * Math.exp(-30 * t);
      samples[i] += (on ? .095 : .072) * envelope * bell * Math.min(1, (samples.length - i) / 500);
    }
  });
  playEffect(ctx, buf);
}

export function keySound(pitch = 1, release = false, quick = false) {
  const ctx = getAudioContext();
  if (!ctx) return;
  const rate = ctx.sampleRate;
  const buf = ctx.createBuffer(1, Math.ceil(rate * (release ? .10 : .20)), rate);
  const data = buf.getChannelData(0);
  const f = 158 * pitch * (release ? 1.76 : 1);
  const gain = release ? (quick ? .055 : .085) : .19;
  let noise = 0;
  for (let i = 0; i < data.length; i++) {
    const t = i / rate;
    const phase = 2 * Math.PI * f * (t + .0018 * (1 - Math.exp(-350 * t)));
    noise = .63 * noise + .37 * (Math.random() * 2 - 1);
    const body = Math.sin(phase) * Math.exp(-t * (release ? 90 : 47));
    const cap = .54 * Math.sin(phase * 2.27) * Math.exp(-t * 96);
    const click = noise * 1.35 * Math.exp(-t * 340);
    const bottom = Math.max(0, t - .058);
    const impact = release ? 0 : .075 * Math.sin(2 * Math.PI * f * .83 * bottom) * Math.exp(-bottom * 62);
    const spring = release ? .32 * Math.sin(phase * 3.1) * Math.exp(-t * 130) : 0;
    data[i] = impact + gain * (body + cap + click + spring) * Math.min(1, t * 3500);
  }
  playEffect(ctx, buf);
}
