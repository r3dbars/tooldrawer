import { readSound, saveSound } from "../sound-preference.js";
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

let connecting = null;
let useDefaultOutput = false;

async function connectOutput(ctx) {
  try {
    await ctx.setSinkId("");
    // Chrome briefly suspends the context even after setSinkId resolves.
    await ctx.resume();
  } catch {
    useDefaultOutput = true;
    if (ac === ctx) ac = null;
    await ctx.close().catch(() => {});
  }
}

export function getAudioContext(drawer = false) {
  if (document.documentElement.dataset.sound !== "on") return null;
  if (typeof __SITE_BUILD__ !== "undefined" && document.querySelector(".app.recording")) return null;
  try {
    if (!ac || ac.state === "closed") {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      // Opening the physical output can block the click for hundreds of ms.
      // Create and resume in the gesture, then attach the default output asynchronously.
      const silent = drawer && !useDefaultOutput && Ctx.prototype.setSinkId &&
        navigator.userActivation?.isActive;
      connecting = null;
      if (silent) {
        try {
          ac = new Ctx({ sinkId: { type: "none" } });
        } catch {
          useDefaultOutput = true;
        }
      }
      if (!silent || useDefaultOutput) ac = new Ctx();
      if (ac.sinkId?.type === "none") {
        const ctx = ac;
        connecting = connectOutput(ctx).finally(() => {
          if (ac === ctx) connecting = null;
        });
      }
      cache.clear();
    }
    // Never queue another effect (especially mute confirmation) on a silent sink.
    if (connecting && !drawer) return null;
    if (ac.state === "suspended") ac.resume().catch(() => {});
    return ac;
  } catch {
    return null;
  }
}

export function tick(soft = false, stillOpen) {
  const a = getAudioContext(!!stillOpen);
  if (!a) return;
  if (stillOpen && connecting) {
    const start = performance.now();
    connecting.then(() => {
      if (ac === a && a.state === "running" && !document.hidden &&
          performance.now() - start < 200 && stillOpen()) tick(soft);
    });
    return;
  }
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
  let enabled = readSound(storageKey) ?? defaultOn;
  apply(enabled);
  button.addEventListener("click", (event) => {
    enabled = !enabled;
    if (!enabled) powerChime(false);
    apply(enabled);
    // The only source for this press, so the new state rides along.
    if (event?.isTrusted) control("extras.sound", { on: enabled });
    saveSound(enabled, storageKey);
    if (enabled) powerChime(true);
  });
  // Website only: follow the saved choice from other tabs and back/forward restores, silently.
  if (typeof __SITE_BUILD__ !== "undefined") {
    const sync = () => {
      const next = readSound(storageKey) ?? defaultOn;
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
