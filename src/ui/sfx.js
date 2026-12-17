import { control } from "./metrics.js";
let ac = null;
const EFFECT_GAIN = 10 ** (-2 / 20);
const cache = new Map();

function memo(key, make) {
  let val = cache.get(key);
  if (!val) {
    val = make();
    if (cache.size < 48) cache.set(key, val);
  }
  return val;
}

function synth(ctx, sec, fill, floor) {
  const rate = ctx.sampleRate, len = (floor ? Math.floor : Math.ceil)(rate * sec);
  const buf = ctx.createBuffer(1, len, rate);
  fill(buf.getChannelData(0), rate, len);
  return buf;
}

export function getAudioContext() {
  if (document.documentElement.dataset.sound !== "on") return null;
  if (typeof __SITE_BUILD__ !== "undefined" && document.querySelector(".app.recording,.sharing-tab .tab-live:not([hidden])")) return null;
  try {
    if (!ac || ac.state === "closed") {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      ac = new Ctx();
      cache.clear();
    }
    if (ac.state === "suspended") ac.resume().catch(() => {});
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
    const src = a.createBufferSource();
    // Fresh noise on every play, so repeated ticks never sound identical.
    src.buffer = synth(a, 0.016, (d, _, len) => {
      for (let i = 0; i < len; i++) {
        const x = 1 - i / len, x2 = x * x;
        d[i] = (Math.random() * 2 - 1) * x2 * x2 * x;
      }
    }, 1);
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
    // The attack is random noise. Synthesize it per play rather than caching it.
    const parts = sounds[kind].map(([delay, hz, level]) => [
      delay,
      synth(audio, 0.065, (data, rate, len) => {
        const w = 2 * Math.PI * hz / rate, ad = Math.exp(-850 / rate), bd = Math.exp(-125 / rate);
        let att = 1, env = 1;
        for (let i = 0; i < len; i++) {
          const p = w * i;
          data[i] = level * ((Math.random() - 0.5) * att + (Math.sin(p) + 0.32 * Math.sin(2.68 * p)) * env);
          att *= ad;
          env *= bd;
        }
      }),
    ]);
    for (const [delay, buffer] of parts) {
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
  button.addEventListener("click", (event) => {
    enabled = !enabled;
    if (!enabled) powerChime(false);
    apply(enabled);
    // The only source for this press, so the new state rides along.
    if (event?.isTrusted) control("extras.sound", { on: enabled });
    try { localStorage.setItem(storageKey, enabled ? "on" : "off"); } catch {}
    if (enabled) powerChime(true);
  });
  // Website only: follow the saved choice from other tabs and back/forward restores, silently.
  if (typeof __SITE_BUILD__ !== "undefined") {
    const sync = () => {
      let next = defaultOn;
      try {
        const saved = localStorage.getItem(storageKey);
        if (saved !== null) next = saved === "on";
      } catch {}
      if (next !== enabled) apply(enabled = next);
    };
    addEventListener("storage", e => { if (e.key === storageKey || e.key === null) sync(); });
    addEventListener("pageshow", e => { if (e.persisted) sync(); });
  }
}

// Voice transport. Keep the switch and key effects independent of speech.
const activeEffects = new Map();
function playEffect(ctx, buffer) {
  const src = ctx.createBufferSource();
  const gain = ctx.createGain();
  src.buffer = buffer;
  gain.gain.value = effectVolume * EFFECT_GAIN;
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
  playEffect(ctx, memo(on ? "p1" : "p0", () => synth(ctx, on ? .46 : .38, (samples, rate, len) => {
    const notes = on ? [392, 587.33, 783.99] : [783.99, 587.33, 392];
    notes.forEach((hz, n) => {
      const start = Math.round(n * (on ? .074 : .061) * rate);
      for (let i = start; i < len; i++) {
        const t = (i - start) / rate;
        const p = 2 * Math.PI * hz * (t + (on ? -.001 : .001) * (1 - Math.exp(-60 * t)));
        const env = (1 - Math.exp(-520 * t)) * Math.exp(-(n === 2 ? 16 : 27) * t);
        samples[i] += (on ? .095 : .072) * env * (Math.sin(p) + .18 * Math.sin(p * 2.01) * Math.exp(-30 * t)) * Math.min(1, (len - i) / 500);
      }
    });
  })));
}

export function keySound(pitch = 1, release = false, quick = false) {
  const ctx = getAudioContext();
  if (!ctx) return;
  // The click is random noise, so each press gets its own buffer.
  playEffect(ctx, synth(ctx, release ? .10 : .20, (data, rate, len) => {
    const f = 158 * pitch * (release ? 1.76 : 1), w = 2 * Math.PI * f;
    const gain = release ? (quick ? .055 : .085) : .19;
    let noise = 0;
    for (let i = 0; i < len; i++) {
      const t = i / rate, p = w * (t + .0018 * (1 - Math.exp(-350 * t)));
      noise = .63 * noise + .37 * (Math.random() * 2 - 1);
      const bottom = Math.max(0, t - .058);
      const impact = release ? 0 : .075 * Math.sin(w * .83 * bottom) * Math.exp(-bottom * 62);
      const spring = release ? .32 * Math.sin(p * 3.1) * Math.exp(-t * 130) : 0;
      data[i] = impact + gain * (Math.sin(p) * Math.exp(-t * (release ? 90 : 47)) + .54 * Math.sin(p * 2.27) * Math.exp(-t * 96) + noise * 1.35 * Math.exp(-t * 340) + spring) * Math.min(1, t * 3500);
    }
  }));
}
