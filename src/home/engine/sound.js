// Every sound the page itself makes is built here, in the browser: wood, soft mallets, air. No files.
// Voice clips and recordings are real files, and play through clip() and pair().
// Rules: quiet, short, wooden. Nothing plays before the visitor has clicked something.
import { readSound, saveSound } from '../../sound-preference.js';
import { clamp, mix } from './ease.js';

// One scale for the whole site, so any two things that ring at once sound right together. D major pentatonic.
export const NOTES = [146.83, 185, 220, 246.94, 293.66, 329.63, 369.99, 440, 493.88, 587.33, 659.26, 739.99, 880, 987.77, 1174.66, 1318.5];
const VOLUME = .8;

export const createSound = () => {
  let ctx, ui, bus, noise, room, on = false; const listeners = new Set();
  const prepare = c => {
    if (noise?.sampleRate === c.sampleRate) return; let s = 7; const rnd = () => (s = (s * 16807) % 2147483647) / 1073741823.5 - 1;
    noise = c.createBuffer(1, c.sampleRate * 2, c.sampleRate); const d = noise.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = rnd();
    const n = Math.floor(c.sampleRate * 2.4); room = c.createBuffer(2, n, c.sampleRate); for (let k = 0; k < 2; k++) { const r = room.getChannelData(k); let lp = 0; for (let i = 0; i < n; i++) { const u = i / n; lp += (rnd() - lp) * (.42 - .36 * u); r[i] = lp * (1 - u) ** 3.4; } }
  };
  const makeBus = (c, level = VOLUME) => {
    prepare(c); const inp = c.createGain(), wet = c.createGain(), verb = c.createConvolver(), lim = c.createDynamicsCompressor(), out = c.createGain();
    verb.buffer = room; wet.gain.value = .62; lim.threshold.value = -10; lim.ratio.value = 6; lim.attack.value = .004; lim.release.value = .2; out.gain.value = level;
    inp.connect(lim); wet.connect(verb); verb.connect(lim); lim.connect(out); out.connect(c.destination); return { c, inp, wet, out };
  };

  /* ---------- the instruments ---------- */
  const kit = b => {
    const { c } = b;
    const send = (node, pan = 0, wet = .3) => { const p = c.createStereoPanner(), s = c.createGain(); p.pan.value = clamp(pan, -1, 1); s.gain.value = wet; node.connect(p); p.connect(b.inp); p.connect(s); s.connect(b.wet); return p; };
    const env = (w, v, a, d) => { const g = c.createGain(); g.gain.setValueAtTime(.0001, w); g.gain.exponentialRampToValueAtTime(Math.max(.0002, v), w + a); g.gain.exponentialRampToValueAtTime(.0001, w + a + d); return g; };
    const tone = (w, f0, f1, d, v, { a = .004, type = 'sine', drop = d * .6, pan, wet } = {}) => { const s = c.createOscillator(), g = env(w, v, a, d); s.type = type; s.frequency.setValueAtTime(f0, w); s.frequency.exponentialRampToValueAtTime(f1, w + drop); s.connect(g); send(g, pan, wet); s.start(w); s.stop(w + a + d + .05); };
    const air = (w, d, f0, f1, v, { a = d * .4, q = .9, type = 'bandpass', pan = 0, to, wet } = {}) => { const s = c.createBufferSource(), f = c.createBiquadFilter(), g = env(w, v, a, d - a); s.buffer = noise; s.loop = true; f.type = type; f.Q.value = q; f.frequency.setValueAtTime(f0, w); f.frequency.exponentialRampToValueAtTime(f1, w + d); s.connect(f); f.connect(g); const p = send(g, pan, wet); if (to != null) { p.pan.setValueAtTime(pan, w); p.pan.linearRampToValueAtTime(to, w + d); } s.start(w, (w * 7.3) % 1.5); s.stop(w + d + .05); };
    // A knuckle on a drawer front.
    const tok = (w, v = 1, pan = 0, k = 1) => { tone(w, 196 * k, 112 * k, .12, .36 * v, { pan, drop: .04, wet: .22 }); tone(w, 470 * k, 380 * k, .045, .13 * v, { pan, type: 'triangle', wet: .2 }); air(w, .045, 1300 * k, 520 * k, .22 * v, { a: .002, pan, q: .7, wet: .2 }); };
    // A soft mallet on wood. This is the voice of the whole site.
    const mallet = (w, f, v = .16, pan = 0, d = 1.3, wet = .55) => { tone(w, f, f, d, v, { a: .005, pan, wet }); tone(w, f * 2, f * 2, d * .45, v * .2, { a: .004, pan, wet }); tone(w, f * 3.93, f * 3.9, d * .12, v * .24, { a: .002, pan, wet: wet * .7 }); };
    // A drawer on its runners. dir 1 opens, -1 shuts.
    const slide = (w, d, v = 1, pan = 0, dir = 1) => { air(w, d, dir > 0 ? 240 : 520, dir > 0 ? 520 : 230, .16 * v, { a: d * .35, q: 1.1, pan, wet: .25 }); air(w, d, 90, 120, .2 * v, { a: d * .3, type: 'lowpass', pan, wet: .1 }); };
    const pad = (w, d, notes, v, c0, c1, a = d * .4) => { const g = c.createGain(), f = c.createBiquadFilter(); g.gain.setValueAtTime(.0001, w); g.gain.linearRampToValueAtTime(v, w + a); g.gain.setValueAtTime(v, w + Math.max(a, d * .55)); g.gain.linearRampToValueAtTime(.0001, w + d); f.type = 'lowpass'; f.Q.value = .4; f.frequency.setValueAtTime(c0, w); f.frequency.exponentialRampToValueAtTime(c1, w + d * .8); notes.forEach((q, i) => [-4, 5].forEach(t => { const s = c.createOscillator(); s.type = 'triangle'; s.frequency.value = q; s.detune.value = t + i; s.connect(f); s.start(w); s.stop(w + d + .05); })); f.connect(g); send(g, 0, .5); };
    return { tone, air, tok, mallet, slide, pad };
  };

  /* ---------- one-shots for the interface ---------- */
  // play them with sound.ui('tok') or sound.ui('note', { n: 3, pan: -.4 })
  const SHOTS = {
    tok: (k, w, { v = .8, pan, k: pitch }) => k.tok(w, v, pan, pitch),
    note: (k, w, { n = 7, v = .13, pan }) => k.mallet(w, NOTES[clamp(Math.round(n), 0, NOTES.length - 1)], v, pan, 1.1),
    open: (k, w, { v = .8, pan }) => { k.slide(w, .42, v, pan, 1); k.tok(w + .02, .35 * v, pan, 1.1); },
    shut: (k, w, { v = .8, pan }) => { k.slide(w, .24, v * .8, pan, -1); k.tok(w + .2, .9 * v, pan, .82); },
    // A drawer that closes itself softly: quick, then slow over the last bit.
    soft: (k, w, { v = .8, pan }) => { k.slide(w, .16, v * .7, pan, -1); k.air(w + .15, .2, 260, 120, .08 * v, { a: .02, type: 'lowpass', pan, wet: .15 }); k.tok(w + .32, .4 * v, pan, .8); },
    // The one drawer that bangs. The thud comes after 55 ms, for a front that is shut in 110.
    slam: (k, w, { v = .9, pan }) => { k.air(w, .06, 900, 320, .2 * v, { a: .012, pan, q: .8, wet: .12 }); k.tok(w + .055, 1.05 * v, pan, .74); k.tok(w + .1, .3 * v, pan, .95); },
    // The other end of a pencil: three strokes, right to left.
    rub: (k, w, { v = .5, pan = .2 }) => [0, 1, 2].forEach(i => k.air(w + i * .1, .08, 620 + i * 50, 430, .11 * v, { a: .03, pan: pan - i * .15, q: .9, wet: .05 })),
    // Small things sliding about in a drawer.
    rattle: (k, w, { v = .5, pan }) => [0, .07, .12, .21, .26].forEach((d, i) => k.tok(w + d, (.5 - i * .07) * v, pan, 1.3 + (i % 3) * .16)),
    tick: (k, w, { v = .5, pan }) => k.air(w, .022, 2400, 1700, .16 * v, { a: .002, pan, q: 1.4, wet: .08 }),
    snip: (k, w, { v = .6, pan }) => { k.air(w, .05, 3400, 5200, .15 * v, { a: .012, pan, q: 2.4, wet: .12 }); k.air(w + .055, .035, 5200, 3000, .19 * v, { a: .002, pan, q: 2, wet: .15 }); },
    write: (k, w, { v = .5, pan }) => k.air(w, .11, 2100 + Math.random() * 700, 1500, .09 * v, { a: .03, pan, q: 1.2, wet: .06 }),
    sweep: (k, w, { v = .6, pan = -.3, to = .3 }) => k.air(w, .34, 900, 2200, .13 * v, { a: .14, pan, to, q: .7, wet: .2 }),
    paper: (k, w, { v = .6, pan }) => { k.air(w, .16, 1200, 700, .13 * v, { a: .02, pan, q: .6, wet: .2 }); k.air(w + .05, .1, 2600, 1500, .06 * v, { a: .01, pan, q: .8, wet: .15 }); },
  };

  /* ---------- longer pieces, written against the same times that drive the picture ---------- */
  const scores = {};
  // add('intro', T => [[seconds, (k, when) => ...], ...])
  const add = (name, events) => { scores[name] = events; };

  const awake = async () => { try { ctx ??= new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' }); } catch { return false; } if (ctx.state !== 'running') await Promise.race([ctx.resume(), new Promise(r => setTimeout(r, 400))]); return ctx.state === 'running'; };
  const stop = (fade = .15) => { if (!bus) return; const b = bus; bus = null; b.out.gain.cancelScheduledValues(ctx.currentTime); b.out.gain.setTargetAtTime(0, ctx.currentTime, fade / 3); setTimeout(() => b.out.disconnect(), fade * 1000 + 250); };

  let choice = readSound();
  on = choice ?? false;
  const apply = value => {
    on = value;
    for (const output of [bus, ui]) {
      if (output) output.out.gain.setTargetAtTime(on ? VOLUME : 0, ctx.currentTime, .03);
    }
    listeners.forEach(f => f(on));
  };
  const api = {
    get on() { return on; }, get ctx() { return ctx; }, add, stop,
    get hasChoice() { return choice !== undefined; },
    set(v) {
      choice = !!v;
      saveSound(choice);
      apply(choice);
      if (on && navigator.userActivation?.hasBeenActive !== false) awake();
    },
    onchange(f) { listeners.add(f); f(on); },
    // Plays a score from any point and returns a clock, so the picture can follow the sound. null if the browser said no.
    async score(name, from = 0) { if (!(await awake())) return null; stop(.05); bus = makeBus(ctx, on ? VOLUME : 0); const f = typeof from === 'function' ? from() : from, t0 = ctx.currentTime + .04 - f, k = kit(bus); scores[name].forEach(([t, fn]) => { if (t >= f - .001) fn(k, t0 + t); }); return () => ctx.currentTime - t0; },
    ui(name, opt = {}) { if (!on || !ctx || ctx.state !== 'running' || document.hidden) return; ui ??= makeBus(ctx, VOLUME); SHOTS[name]?.(kit(ui), ctx.currentTime + .005 + (opt.delay ?? 0), opt); },
    async render(name, secs) { const c = new OfflineAudioContext(2, 44100 * secs, 44100), k = kit(makeBus(c)); scores[name].forEach(([t, fn]) => fn(k, Math.max(0, t) + .001)); return c.startRendering(); },
    async renderShot(name, secs = 2, opt = {}) { const c = new OfflineAudioContext(2, 44100 * secs, 44100); SHOTS[name](kit(makeBus(c)), .02, opt); return c.startRendering(); },
  };

  /* ---------- real recordings ---------- */
  const cache = new Map(); let playing = null, level = 0;
  const load = async src => {
    if (!cache.has(src)) cache.set(src, (async () => {
      const res = await fetch(src);
      if (!res.ok) throw Error('Recording unavailable');
      const u = await res.arrayBuffer();
      const b = await ctx.decodeAudioData(u), d = b.getChannelData(0), n = Math.floor(b.sampleRate / 60), e = []; for (let i = 0; i < d.length; i += n) { let q = 0, m = 0; for (let j = i; j < i + n && j < d.length; j += 4) { q += d[j] * d[j]; m++; } e.push(Math.sqrt(q / Math.max(1, m))); }
      const top = Math.max(...e, .001); return { b, env: e.map(v => clamp(v / top * 1.2)) };
    })().catch(() => {
      // A temporary network failure must not poison the next press.
      cache.delete(src);
      return null;
    }));
    return cache.get(src);
  };
  const quiet = () => { const p = playing; playing = null; level = 0; p?.halt(); };
  // Is a recording playing, and how loud is it right now, 0 to 1. The speaker in the header uses both.
  api.quiet = quiet; Object.defineProperties(api, { talking: { get: () => !!playing }, level: { get: () => level } });
  // A recording that is cut off fades out over 12 ms. Without that it clicks.
  const fade = (gains, nodes) => { const w = ctx.currentTime; for (const { gain: g } of gains) { const v = g.value; g.cancelScheduledValues(w); g.setValueAtTime(v, w); g.linearRampToValueAtTime(0, w + .012); } for (const n of nodes) try { n.stop(w + .03); } catch {} };
  // Plays one recording. Only one thing on the page talks at a time. tick(seconds, loudness 0 to 1, length) runs every frame.
  // Resolves to a handle { stop, time(), duration }, or null when sound is blocked.
  api.clip = async (src, { tick, end, from = 0, volume = 1 } = {}) => {
    quiet(); let raf, over = false; const me = { halt() { if (over) return; over = true; cancelAnimationFrame(raf); if (me.node) fade([me.gain], [me.node]); end?.(); } }; playing = me;
    if (!(await awake())) { if (playing === me) quiet(); return null; } const sample = await load(src);
    if (playing !== me) return null;
    if (!sample) { quiet(); return null; }
    const { b, env } = sample;
    const s = ctx.createBufferSource(), g = ctx.createGain(); s.buffer = b; g.gain.value = volume; s.connect(g).connect(ctx.destination); me.node = s; me.gain = g; const t0 = ctx.currentTime + .03 - from; s.start(ctx.currentTime + .03, from); s.onended = () => { if (playing === me) quiet(); else me.halt(); };
    const go = () => { if (over) return; const t = Math.max(0, ctx.currentTime - t0); level = env[Math.floor(t * 60)] || 0; tick?.(t, level, b.duration); raf = requestAnimationFrame(go); }; go();
    return { stop: () => { if (playing === me) quiet(); }, time: () => ctx.currentTime - t0, duration: b.duration };
  };
  // Two versions of the same recording, locked together. mix(0) is only the first, mix(1) only the second.
  // The voice is the same in both, so they fade in a straight line and it stays equally loud all the way.
  api.pair = async (a, z, { tick, end, mix: start = 0, loop = false } = {}) => {
    quiet(); let raf, over = false; const nodes = [], me = { halt() { if (over) return; over = true; cancelAnimationFrame(raf); if (nodes.length) fade(gains, nodes); end?.(); } }; let gains = [], k = clamp(start); playing = me;
    if (!(await awake())) { if (playing === me) quiet(); return null; } const two = await Promise.all([load(a), load(z)]); if (playing !== me) return null;
    if (two.includes(null)) { quiet(); return null; }
    const when = ctx.currentTime + .05, D = Math.min(two[0].b.duration, two[1].b.duration);
    gains = two.map(({ b }, i) => { const s = ctx.createBufferSource(), g = ctx.createGain(); s.buffer = b; s.loop = loop; g.gain.value = i ? k : 1 - k; s.connect(g).connect(ctx.destination); s.start(when); nodes.push(s); return g; });
    nodes[0].onended = () => { if (playing === me) quiet(); else me.halt(); };
    const go = () => { if (over) return; const t = Math.max(0, ctx.currentTime - when) % D, i = Math.floor(t * 60), l = two.map(q => q.env[i] || 0); level = mix(l[0], l[1], k); tick?.(t, l, D); raf = requestAnimationFrame(go); }; go();
    return { stop: () => { if (playing === me) quiet(); }, mix(v) { const w = ctx.currentTime; k = clamp(v); gains[0].gain.setTargetAtTime(1 - k, w, .03); gains[1].gain.setTargetAtTime(k, w, .03); }, duration: D };
  };
  // In another tab the film and its music wait together. A recording somebody asked for plays on.
  document.addEventListener('visibilitychange', () => { if (!ctx) return; if (!document.hidden) ctx.resume(); else if (!playing) ctx.suspend(); });
  const sync = () => {
    choice = readSound();
    if ((choice ?? false) !== on) apply(choice ?? false);
  };
  addEventListener('storage', e => { if (e.key === 'td-sound' || e.key === null) sync(); });
  addEventListener('pageshow', e => { if (e.persisted) sync(); });
  // A returning visitor who had sound on gets it back with their first click or key.
  const wake = () => { if (on) awake(); }; addEventListener('pointerdown', wake, { once: true }); addEventListener('keydown', wake, { once: true });
  return api;
};
