import { soundPreference } from "../sound-preference.js";
import { control } from "./metrics.js";
import { synth, tone } from "./tones.js";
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
  if (document.hidden || document.querySelector?.(".app.recording")) return null;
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

export function playTone(kind, tune, level) {
  const ctx = getAudioContext();
  try {
    if (ctx) playEffect(ctx, tone(ctx, kind, tune, level), 1);
  } catch { /* A sound that cannot play never stops the action. */ }
}

// A quiet tap. The drawer passes a check, since its sound may have to wait for the output.
export function tick(stillOpen) {
  const a = getAudioContext(!!stillOpen);
  if (!a) return;
  if (stillOpen && connecting) {
    const start = performance.now();
    connecting.then(() => {
      if (ac === a && a.state === "running" && !document.hidden &&
          performance.now() - start < 200 && stillOpen()) tick();
    });
    return;
  }
  playTone("tap");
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
  const preference = soundPreference(storageKey);
  apply(preference.value ?? defaultOn);
  button.addEventListener("click", (event) => {
    const enabled = !(preference.value ?? defaultOn);
    // The confirmation needs an enabled output in either direction.
    if (enabled) apply(true);
    try { powerChime(enabled); } catch { /* The switch works without audio. */ }
    if (!enabled) apply(false);
    preference.set(enabled);
    // The only source for this press, so the new state rides along.
    if (event?.isTrusted) control("extras.sound", { on: enabled });
  });
  // Website only: follow the saved choice from other tabs and back/forward restores, silently.
  if (typeof __SITE_BUILD__ !== "undefined") {
    preference.follow(choice => {
      const enabled = choice ?? defaultOn;
      apply(enabled);
      if (!enabled) fadeEffects();
    });
  }
}

// Voice transport. Keep the switch and key effects independent of speech.
const activeEffects = new Map();
function playEffect(ctx, buffer, volume) {
  const src = ctx.createBufferSource();
  const gain = ctx.createGain();
  src.buffer = buffer;
  gain.gain.value = volume;
  src.connect(gain).connect(ctx.destination);
  src.onended = () => activeEffects.delete(src);
  src.start();
  activeEffects.set(src, gain);
}

// Also called before the microphone opens: a result sound may still be ringing.
export function fadeEffects() {
  for (const [src, gain] of activeEffects) {
    gain.gain.setTargetAtTime(0, ac.currentTime, .003);
    src.stop(ac.currentTime + .015);
  }
}

function powerChime(on) {
  const ctx = getAudioContext();
  if (!ctx) return;
  fadeEffects();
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
  })), effectVolume * EFFECT_GAIN);
}

// Play and file keys (pitch .85) sound at the written pitch, the others above it.
export function keySound(pitch = 1, release = false, quick = false) {
  playTone(release ? "release" : "press", pitch / .85, quick ? .65 : 1);
}
