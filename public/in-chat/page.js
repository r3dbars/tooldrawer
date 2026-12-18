// ToolDrawer In Chat, the story version.
// A chat window stays pinned while the page scrolls through one chapter per moment. Each moment
// is a short film whose playhead is the scroll: a file is carried into the composer, the question
// types out, it is sent, Your AI calls ToolDrawer and the real panel opens in the reply (mounted
// with bridge.js, driven the way a person would with driver.js, in same-origin frames). Every
// frame of it is a function of where the page is, so scrolling faster plays it faster, stopping
// stops it and scrolling back plays it backward. Only real work is one-way: loading a panel,
// giving it the sample file and its results happen once, going forward. Nothing here intercepts
// wheel or touch.
import { mountToolDrawer, prefetchPanel } from './bridge.js';
import { sampleFile, giveFile, toolForFile, watch, catchDrops } from './driver.js';
// Bundled with src/ui/atelier/chat-search.js (scripts/site-assets.mjs), which starts metrics.
// Only fixed labels, positions and lengths are sent; never what the visitor types.
import { control, reportError } from '../../src/ui/metrics.js';
import { editShape } from '../../src/telemetry/vocab.js';

/* ------------------------------------------------------------------ */
/* Every number of the story, in one place. Scroll in viewport heights */
/* (the stable height on phones), times in ms.                          */
/* ------------------------------------------------------------------ */
export const PACE = {
  // The playhead follows the page scroll through an exponential smoothing with these time
  // constants (ms), by input: a mouse wheel notch or a key becomes a quick burst instead of a
  // jump, a trackpad or a finger is followed closely, a touch fling's momentum a little more
  // softly. With reduced motion it follows the scroll exactly.
  follow: { notch: 55, wheel: 32, key: 55, touch: 28, momentum: 40 },
  // A move of more than snapVh into another chapter at once (a link, End, a scrollbar drag), or a
  // fling faster than flingVh a second, snaps the playhead to that chapter's near edge: the
  // chapters in between complete (or empty, going up) at once. A fling holds the playhead there
  // until it has slowed under restVh a second. Then the playhead fast-forwards the rest of the
  // way: it gathers speed over ff.rampMs, runs at no more than ff.vh viewport heights a second
  // (so a question still types over a quarter of a second or more) and eases into the scroll
  // with a critically damped spring of rate ff.w (1/s), following the scroll if it still moves.
  // Under restVh the scroll has come to rest: panels near it load, and a sample it passed while
  // a panel loaded is given.
  snapVh: 0.5, flingVh: 6.5, restVh: 2, settleMs: 180,
  ff: { vh: 1.4, rampMs: 160, w: 20 },
  // the first scroll past intentPx starts the chat
  intentPx: 4,
  // The beat map. A chapter is its beats in order, each a stretch of scroll in viewport heights:
  // the file is carried in (drag) and settles in the tray, a short wait, the question types one
  // character per typeChar, a pause, send, Your AI with its typing dots (ai), the ToolDrawer call
  // line (call), the outline draws and the panel fades in (form), the file goes into the panel's
  // own Choose button (hand), then the panel stays on screen and usable for the rest: a tall one
  // pans from its top to its foot (pan[tool]) and keeps its foot in view (rest). The moments
  // without a file (the drawer) start at the wait. tail is the room after the last moment.
  // Each beat's place as fractions of its chapter is in tdStory.state().moments[k].beats.
  beat: { drag: 0.22, tray: 0.05, wait: 0.03, typeChar: 0.0135, pause: 0.04, send: 0.09, ai: 0.12, call: 0.06, form: 0.19, hand: 0.13, gap: 0.03, rest: 0.42, tail: 0.35 },
  pan: { voice: 0, transcribe: 0.1, 'clean-audio': 0.14, cutout: 0.34, upscale: 0.34, drawer: 0 },
  // On a phone (640 px or narrower) the window pins only after the hero has scrolled away, so the
  // file comes in and the question types a little quicker (the first question is typed within
  // the first screen), and the panels, taller than the window there, get more room to pan.
  phone: { drag: 0.16, typeChar: 0.0105, pan: { voice: 0.05, transcribe: 0.18, 'clean-audio': 0.24, cutout: 0.5, upscale: 0.52, drawer: 0.05 } },
  // within beats: the drop light and the tray opening (fractions of drag), the Send press
  // (fraction of send), where the file lands in Choose and is given (fraction of hand), the
  // typing rhythm (jitter and extra for a space, fractions of a character)
  dropLightAt: 0.42, trayOpenAt: 0.5, pressEnd: 0.3, handLand: 0.72, typeJitter: 0.18, spaceExtra: 0.45,
  // the outline's own timing, played as a function of the form beat: the outline draws over
  // outlineMs, then the panel fades in over fadeMs. A panel that is not ready by the end of the
  // outline keeps a quiet light travelling it, and fades in on the clock when it is.
  outlineMs: 720, fadeMs: 340,
  // Tools opened from the drawer and a visitor's own files are the visitor's actions: they play
  // on the clock (ms) after the story. Each gets room.open after the one before and keeps
  // room.openHold for itself; a tall one pans between panFrom and panTo of its room.
  open: { tray: 300, wait: 260, typeMs: 30, fileTypeMs: 46, pause: 380, send: 460, ai: 1100, call: 480, gap: 200, form: 1060 },
  room: { open: 0.35, openHold: 1.25 },
  panFrom: 0.1, panTo: 0.75,
  // the composer at the end cycles through real asks
  askStartMs: 1400, askTypeMs: 38, askHoldMs: 2600, askEraseMs: 14, askGapMs: 600,
  // a change of layout the playhead did not cause (a panel growing with its result) glides out
  // with this time constant; while the visitor's hand is on a panel the window holds still for
  // holdStillMs, but a panel whose foot was in view keeps its foot in view as it grows
  followMs: 120, holdStillMs: 1200,
};

const root = document.documentElement;
const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const eOut = (t) => 1 - Math.pow(1 - t, 3);
const eInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const eSoft = (t) => t * t * (3 - 2 * t);
const TAU = Math.PI * 2;
const INK = '#eeeef0', GOLD = '#efc95e';
const motionQuery = matchMedia('(prefers-reduced-motion: reduce)');
let RM = motionQuery.matches;
motionQuery.addEventListener('change', (e) => { RM = e.matches; PH.snap = true; kick(); });
const now = () => performance.now();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fmtDur = (s) => { s = Math.round(s); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
const r1 = (v) => Math.round(v * 10) / 10;
const r3 = (v) => Math.round(v * 1000) / 1000;
// A small seeded hash and generator: the outline's dots and the typing rhythm are the same
// every time a frame is drawn, going down or up.
function hash32(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; }
function mulberry32(a) { return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

/* What happened when, for checking the pacing (window.tdStory.log). */
const log = { t0: now(), intent: null, events: [] };
function mark(type, data = {}) {
  if (log.events.length > 1500) log.events.splice(0, 500);
  log.events.push({ t: Math.round(now()), type, ...data });
}

/* Writes that skip a value already written, so a frame at rest writes nothing. */
const memo = new WeakMap();
function W(el, key, v, apply) {
  let m = memo.get(el);
  if (!m) memo.set(el, (m = Object.create(null)));
  if (m[key] === v) return;
  m[key] = v;
  apply(v);
}
const setStyle = (el, prop, v) => W(el, prop, v, (x) => { el.style[prop] = x; });
const setVar = (el, name, v) => W(el, name, v, (x) => el.style.setProperty(name, x));
const setClass = (el, cls, on) => W(el, '.' + cls, !!on, (x) => el.classList.toggle(cls, x));
const forget = (el) => memo.delete(el);

/* ------------------------------------------------------------------ */
/* the page's parts                                                    */
/* ------------------------------------------------------------------ */
const stageEl = $('#stage'), chatEl = $('#chat'), viewEl = $('#view'), threadEl = $('#thread'), trackEl = $('#track');
const railEl = $('#rail'), stops = $$('.stop', railEl || document.createElement('div'));
const pipsEl = $('#pips'), pips = pipsEl ? $$('li', pipsEl) : [], pipList = pipsEl ? $('ol', pipsEl) : null, pipName = pipsEl ? $('.nm', pipsEl) : null;
const compEl = $('#composer'), trayEl = $('.tray', compEl), trayChip = $('#trayChip'), cTxt = $('#cTxt'), cIn = $('#cIn'), cSend = $('#cSend'), cFile = $('#cFile'), cNote = $('#cNote');
const lvhEl = $('#lvh');
// Each chapter's address (#m-voice … #drawer) sits where a link to it lands.
const anchors = $$('.chap[data-k]', trackEl);

const NAMES = { voice: 'Text to Speech', transcribe: 'Speech to Text', 'clean-audio': 'Audio Enhancer', cutout: 'Background Remover', upscale: 'Image Upscaler', drawer: 'All tools' };
const ACCEPTS = { voice: 'text', transcribe: 'audio', 'clean-audio': 'audio', cutout: 'image', upscale: 'image' };

/* ------------------------------------------------------------------ */
/* exchanges: the six story moments, then tools opened from the drawer */
/* ------------------------------------------------------------------ */
const exchanges = [];
const opened = [];
function newReady(e) {
  e.ready = false;
  e.readyP = new Promise((r) => (e.markReady = r));
}
function setupExchange(el, k, extra = {}) {
  const ex = $('.ex', el);
  const status = $('.status', ex);
  // The visible label ticks with download progress; screen readers only hear when the state changes.
  status.innerHTML = '<i aria-hidden="true"></i><span class="st-l" aria-hidden="true"></span><span class="st-p" aria-hidden="true"></span><span class="sr" role="status"></span>';
  const e = {
    k, el, ex, tool: el.dataset.tool,
    you: $('.you', ex), chip: $('.you .file', ex), bubble: $('.bubble', ex),
    aiHead: $('.ai-head', ex), aiLine: $('.ai-line', ex), call: $('.call', ex),
    status, stL: $('.st-l', status), stP: $('.st-p', status), stSr: $('.sr', status),
    frame: $('.frame', ex), mountEl: $('.drawer-mount', ex),
    // t: where the playhead is in this exchange (0 to 1); tp: the frame before, when it played on
    t: 0, tp: null, c: 0, len: 1, beats: null, touchedAt: 0,
    iframe: null, app: null, mounting: null, failed: false, revealed: false, started: false,
    gave: false, lastFile: null, visitor: false, lastState: 'idle', g: null, panelIn: 0,
    ...extra,
  };
  e.name = extra.name || NAMES[e.tool] || e.tool;
  e.kind = ACCEPTS[e.tool] || null;
  e.prompt = extra.prompt || e.bubble.textContent.trim();
  e.chars = [...e.prompt];
  e.isDrawer = e.tool === 'drawer';
  newReady(e);
  e.frame.inert = true;
  el.inert = true;
  ex.classList.add('scrub');
  if (!e.isDrawer) {
    const c = document.createElement('div');
    c.className = 'catch';
    const span = document.createElement('span');
    span.textContent = 'Drop to open it in ' + e.name;
    c.append(span);
    c.addEventListener('dragenter', () => c.classList.add('over'));
    c.addEventListener('dragleave', () => c.classList.remove('over'));
    e.frame.append(c);
  }
  return e;
}
const demo = $$('.moment', threadEl).map((el, k) => setupExchange(el, k, { story: true }));
exchanges.push(...demo);
const LAST = demo.length - 1;
const drawerEx = demo[LAST];
const byTool = Object.fromEntries(demo.filter((e) => !e.isDrawer).map((e) => [e.tool, e]));

/* ------------------------------------------------------------------ */
/* the beat map: each chapter's beats, as fractions of the chapter      */
/* ------------------------------------------------------------------ */
const SEQ = {
  file: ['drag', 'tray', 'wait', 'type', 'pause', 'send', 'ai', 'call', 'form', 'hand', 'gap', 'pan', 'rest'],
  text: ['drag', 'tray', 'wait', 'type', 'pause', 'send', 'ai', 'call', 'form', 'gap', 'pan', 'rest'],
  ask: ['wait', 'type', 'pause', 'send', 'ai', 'call', 'form', 'gap', 'pan', 'rest'],
};
const phone = () => root.clientWidth <= 640;
// The typing rhythm: when each character appears, as a fraction of the type beat. It is fixed
// per question, so the same scroll always shows the same characters.
function typeSchedule(chars) {
  const w = chars.map((ch, i) => 1 + PACE.typeJitter * ((hash32(i + ':' + chars.join('')) % 1000) / 500 - 1) + (ch === ' ' ? PACE.spaceExtra : 0));
  const sum = w.reduce((a, b) => a + b, 0) || 1;
  let acc = 0;
  return w.map((x) => { const at = acc / sum; acc += x; return at; });
}
function storyBeats(e) {
  const seq = e.isDrawer ? SEQ.ask : e.kind === 'text' ? SEQ.text : SEQ.file;
  const B = phone() ? { ...PACE.beat, ...PACE.phone } : PACE.beat;
  const pan = (phone() ? PACE.phone.pan : PACE.pan)[e.tool] || 0;
  const dur = { drag: B.drag, tray: B.tray, wait: B.wait, type: B.typeChar * e.chars.length, pause: B.pause, send: B.send, ai: B.ai, call: B.call, form: B.form, hand: B.hand, gap: B.gap, pan, rest: B.rest + (e.k === LAST ? B.tail : 0) };
  return beatMap(seq, dur);
}
// Durations in any unit, in order, to a beat map of fractions: { name: [from, to], … }.
function beatMap(seq, dur) {
  const total = seq.reduce((s, n) => s + (dur[n] || 0), 0) || 1;
  const beats = {};
  let acc = 0;
  for (const n of seq) { const d = dur[n] || 0; if (n !== 'pan' || d > 0) beats[n] = [acc / total, (acc + d) / total]; acc += d; }
  const end = (n) => (beats[n] ? beats[n][1] : null);
  // done: the panel is there and has its file; land: where links land, just after
  beats.done = end('hand') ?? end('form');
  beats.land = end('gap') ?? beats.done;
  beats.give = beats.hand ? lerp(beats.hand[0], beats.hand[1], PACE.handLand) : null;
  // at the end of the drawer the composer opens for the visitor's own asks
  beats.open = beats.done;
  return { beats, total };
}
// Where a beat stands at local time t: 0 before it, 1 after it. A beat the moment doesn't have is done.
function u(e, name, t = e.t) {
  const b = e.beats[name];
  if (!b) return 1;
  return b[1] > b[0] ? clamp((t - b[0]) / (b[1] - b[0])) : t >= b[1] ? 1 : 0;
}
// With reduced motion the playhead jumps between beats: inside a beat it is at that beat's end
// (the drag and the tray are one beat), so each thing appears whole at the same scroll.
const STILL = new Set(['pan', 'rest', 'gap', 'wait', 'pause']);
function quantize(e, t) {
  const b = e.beats;
  if (b.drag && t > b.drag[0] && t < b.tray[1]) return b.tray[1];
  for (const n in b) { const r = b[n]; if (Array.isArray(r) && !STILL.has(n) && t > r[0] && t < r[1]) return r[1]; }
  return t;
}
const charsAt = (e, x) => { if (x <= 0) return 0; if (x >= 1) return e.chars.length; let n = 0; while (n < e.typeAt.length && e.typeAt[n] < x) n++; return n; };

/* ------------------------------------------------------------------ */
/* geometry: where the window pins, and where each chapter sits        */
/* ------------------------------------------------------------------ */
// pos is the page scroll measured from where the window pins: 0 at the start of the story.
const G = { vh: innerHeight, w: 0, pinTop: 0, pinStart: 0, trackAt: 0, V0: 600, track: 0, storyEnd: 0, openEnd: 0, dirty: true, epoch: 0, comp: null };
const PAD_B = 14, PAD_T = 12;
const pos = () => Math.max(scrollY, 0) - G.pinStart;
const landAt = (e) => e.c + e.len * (e.beats?.land ?? 0);

// On a phone the browser's bar shows and hides as the page scrolls, which changes innerHeight by
// 50-120 px. Chapters use the largest height seen at this width, so the bar never moves them.
const coarse = matchMedia('(pointer: coarse)');
const VHS = { w: 0, h: 0 };
function stableVh() {
  const w = root.clientWidth, ih = innerHeight;
  if (!coarse.matches) { VHS.w = w; return (VHS.h = ih); }
  const big = Math.max(ih, lvhEl?.offsetHeight || 0);
  if (w !== VHS.w) { VHS.w = w; VHS.h = big; } else VHS.h = Math.max(VHS.h, big);
  return VHS.h;
}

function measure() {
  const oldVh = G.vh;
  G.vh = stableVh();
  G.w = root.clientWidth;
  G.pinTop = parseFloat(getComputedStyle(chatEl).top) || 0;
  const natural = stageEl.getBoundingClientRect().top + scrollY + (parseFloat(getComputedStyle(stageEl).paddingTop) || 0);
  G.pinStart = natural - G.pinTop;
  G.trackAt = natural + chatEl.offsetHeight;
  measureComposer();
  // Tools opened from the drawer keep their place in their room when the window changes size.
  if (oldVh && oldVh !== G.vh) {
    const s = G.vh / oldVh;
    for (const e of opened) { e.c *= s; e.from *= s; }
    G.openEnd *= s;
  }
  G.dirty = true;
  layoutChapters();
}
// Where the composer's parts are, relative to the chat window: the card lands where the tray's
// chip sits once the tray is open, and the message leaves from the composer's text.
function measureComposer() {
  const ch = chatEl.getBoundingClientRect(), vr = viewEl.getBoundingClientRect();
  const had = trayChip.innerHTML;
  if (!trayChip.textContent.trim()) cloneInner(demo[1]?.chip || demo[0].chip, trayChip);
  compEl.classList.add('no-t', 'has-file');
  compEl.classList.remove('scrub');
  trayChip.classList.add('on');
  const T0 = trayChip.getBoundingClientRect(), C0 = compEl.getBoundingClientRect(), tr = trayEl.getBoundingClientRect(), tx = cTxt.getBoundingClientRect();
  compEl.classList.remove('has-file');
  trayChip.classList.remove('on');
  const closed = viewEl.clientHeight;
  compEl.classList.add('scrub');
  void compEl.offsetWidth;
  compEl.classList.remove('no-t');
  if (!had) trayChip.replaceChildren();
  G.comp = {
    chatL: ch.left, viewY: vr.top - ch.top, viewL: vr.left - ch.left,
    offX: T0.left - C0.left, offB: T0.top - C0.bottom, chipW: T0.width,
    compL: C0.left - ch.left, compB: C0.bottom - ch.top, trayH: Math.round(tr.height),
    txtR: tx.right - ch.left, txtB: tx.bottom - ch.top,
  };
  G.V0 = closed;
  forget(compEl); forget(trayChip);
}

function offsetIn(el, anc) {
  let x = 0, y = 0;
  for (let n = el; n && n !== anc; n = n.offsetParent) { x += n.offsetLeft; y += n.offsetTop; }
  return { x, y };
}
function geo(e) {
  if (e.g) return e.g;
  const t = offsetIn(e.el, threadEl).y, ex = offsetIn(e.ex, threadEl), exTop = ex.y;
  const you = offsetIn(e.you, threadEl), head = offsetIn(e.aiHead, threadEl), line = offsetIn(e.aiLine, threadEl);
  const fr = offsetIn(e.frame, e.ex), call = offsetIn(e.call, e.ex);
  const chip = e.chip && e.chip.isConnected ? offsetIn(e.chip, e.ex) : null;
  const cs = getComputedStyle(e.call);
  const fh = e.frame.offsetHeight;
  e.g = {
    top: t,
    youTop: you.y, youBottom: you.y + e.you.offsetHeight, youRight: you.x + e.you.offsetWidth,
    headBottom: head.y + e.aiHead.offsetHeight,
    callTop: line.y, lineBottom: line.y + e.aiLine.offsetHeight,
    frameTop: exTop + fr.y, frameBottom: exTop + fr.y + fh,
    bottom: exTop + e.ex.offsetHeight,
    // the exchange's foot as it was before its panel had a file (see anchorsOf)
    preBottom: exTop + e.ex.offsetHeight - fh + (e.story && e.fh0 ? e.fh0 : fh),
    // inside the exchange: for the outline and the handoff
    exW: e.ex.offsetWidth, exH: e.ex.offsetHeight,
    fx: fr.x, fy: fr.y, fw: e.frame.offsetWidth, fh: e.frame.offsetHeight,
    mx: call.x + (parseFloat(cs.paddingLeft) || 9) + 6.5, my: call.y + e.call.offsetHeight / 2,
    chip: chip && { x: chip.x, y: chip.y, w: e.chip.offsetWidth, h: e.chip.offsetHeight },
  };
  return e.g;
}
function refreshGeometry() {
  if (!G.dirty) return;
  G.dirty = false;
  for (const e of exchanges) e.g = null;
  for (const e of exchanges) geo(e);
  G.epoch++;
}
// A chapter for each story moment: [c, c + len), from the window's height only.
function layoutChapters() {
  let c = 0;
  for (const e of demo) {
    const { beats, total } = storyBeats(e);
    e.beats = beats;
    e.typeAt = typeSchedule(e.chars);
    e.c = c;
    e.len = Math.round(G.vh * total);
    c += e.len;
  }
  G.storyEnd = c;
  for (const e of opened) e.len = G.vh * PACE.room.openHold;
  const track = Math.round(Math.max(c, G.openEnd));
  if (track !== G.track) {
    G.track = track;
    trackEl.style.height = track + 'px';
  }
  for (const a of anchors) {
    const e = demo[+a.dataset.k];
    if (e) a.style.top = Math.round(G.pinStart + landAt(e) - G.trackAt) + 'px';
  }
}
function chapterAt(p) { let k = 0; for (const e of demo) if (p >= e.c) k = e.k; return k; }
// Zones: -1 before the story (a phone's hero), 0 … LAST the chapters, LAST + 1 after the story.
const zoneAt = (p) => (p < 0 ? -1 : p >= G.storyEnd ? LAST + 1 : chapterAt(p));
const zoneStart = (k) => (k < 0 ? -Infinity : k > LAST ? G.storyEnd : demo[k].c);
const zoneEnd = (k) => (k < 0 ? -0.5 : k > LAST ? Infinity : demo[k].c + demo[k].len - 0.5);
// The chat window's top on screen: pinned through the story, before it and after it moving with the page.
const chatTop = (raw) => G.pinTop - Math.min(0, raw) - Math.max(0, raw - G.track);

/* ------------------------------------------------------------------ */
/* the playhead                                                        */
/* ------------------------------------------------------------------ */
// cur follows the scroll; v is the scroll's speed (px/s); jump is a fast-forward after a snap,
// jv the playhead's own speed during it (px/s).
const PH = { cur: 0, v: 0, jv: 0, lastRaw: 0, lastT: 0, jump: null, snapped: false, snap: false, fling: false, hold: null, input: 'wheel' };
let scrolledAt = 0;
function trackSpeed(raw, dt, restarted) {
  if (restarted) { PH.lastRaw = raw; PH.v = 0; return; }
  const inst = (raw - PH.lastRaw) / (dt / 1000);
  PH.v = lerp(PH.v, inst, 1 - Math.exp(-dt / 80));
  PH.lastRaw = raw;
}
function stepPlayhead(raw, dt, t) {
  PH.snapped = PH.snap;
  PH.snap = false;
  // While the visitor is using a panel, a scroll they didn't make (the browser revealing a
  // focused field, a phone's keyboard opening) keeps that panel on screen.
  if (PH.hold) raw = clamp(raw, PH.hold.lo, PH.hold.hi);
  if (RM) { if (zoneAt(raw) !== zoneAt(PH.cur)) PH.snapped = true; PH.cur = raw; PH.jump = null; return; }
  const kc = zoneAt(PH.cur), kr = zoneAt(raw), speed = Math.abs(PH.v);
  // a fling until it has slowed right down
  PH.fling = speed > PACE.flingVh * G.vh || (PH.fling && speed > PACE.restVh * G.vh);
  const hard = PH.fling;
  if (kr !== kc && (hard || Math.abs(raw - PH.cur) > PACE.snapVh * G.vh)) {
    const to = raw > PH.cur ? zoneStart(kr) : zoneEnd(kr);
    PH.cur = Number.isFinite(to) ? to : raw;
    PH.snapped = true;
    mark('snap', { to: kr });
    PH.jump = { dir: Math.sign(raw - PH.cur) || 1 };
    PH.jv = 0;
    // this frame shows the chapter's edge; the fast-forward starts with the next
    return;
  }
  if (PH.jump) {
    // A hard fling holds the playhead at the edge of the chapter it reached until it slows down.
    if (hard) { PH.jv = 0; return; }
    // The fast-forward runs toward wherever the scroll is now; scrolling back the other way ends it.
    if (Math.sign(raw - PH.cur) === -PH.jump.dir && Math.abs(raw - PH.cur) > 2) { PH.jump = null; PH.jv = 0; }
    else { fastForward(raw, dt); return; }
  }
  const tau = PACE.follow[PH.input] || PACE.follow.wheel;
  PH.cur += (raw - PH.cur) * (1 - Math.exp(-dt / tau));
  if (Math.abs(raw - PH.cur) < 0.35) PH.cur = raw;
}
// The fast-forward after a snap: a critically damped spring toward the scroll whose speed
// builds over ff.rampMs and never passes ff.vh viewport heights a second. Slowing down is not
// limited, so it settles into the scroll without passing it.
function fastForward(raw, dt) {
  const F = PACE.ff, vmax = F.vh * G.vh, amax = vmax / (F.rampMs / 1000), w = F.w, dir = PH.jump.dir;
  let x = PH.cur - raw, v = PH.jv;
  for (let left = dt / 1000; left > 1e-6;) {
    const h = Math.min(0.008, left);
    left -= h;
    let a = -w * w * x - 2 * w * v;
    if (v === 0 || Math.sign(a) === Math.sign(v)) a = clamp(a, -amax, amax);
    v = clamp(v + a * h, -vmax, vmax);
    x += v * h;
    if (x * dir > 0) { x = 0; v = 0; }
  }
  PH.cur = raw + x;
  PH.jv = v;
  if (Math.abs(x) < 0.5 && Math.abs(v) < 40) { PH.cur = raw; PH.jump = null; PH.jv = 0; }
}
// The input that moves the page sets how closely the playhead follows it. Passive: these never
// stop or change the scroll.
const inField = (t) => t?.closest?.('input,textarea,select,[contenteditable="true"],[role=textbox]');
const letGo = () => { if (PH.hold) { PH.hold = null; kick(); } };
// A mouse wheel moves in notches (whole lines or 100-odd px); a trackpad in small steps.
addEventListener('wheel', (ev) => { letGo(); PH.input = ev.deltaMode || (Math.abs(ev.deltaY) >= 40 && Number.isInteger(ev.deltaY)) ? 'notch' : 'wheel'; lastInput = 'wheel'; }, { passive: true });
addEventListener('touchstart', () => { letGo(); PH.input = 'touch'; lastInput = 'touch'; }, { passive: true });
addEventListener('touchend', () => { PH.input = 'momentum'; }, { passive: true });
addEventListener('touchcancel', () => { PH.input = 'momentum'; }, { passive: true });
addEventListener('keydown', (ev) => {
  if (ev.defaultPrevented || inField(ev.target)) return;
  if (/^( |PageDown|PageUp|ArrowDown|ArrowUp|End|Home)$/.test(ev.key)) { letGo(); PH.input = 'key'; lastInput = 'key'; }
});
// what moved the page last, and where it was when the page loaded
let lastInput = 'scroll';
const startY = scrollY;
// The first scroll starts the chat (log.intent, for tests and the pacing check).
function noteIntent(why) {
  if (log.intent) return;
  log.intent = { t: Math.round(now()), why };
  mark('intent', { why });
}

/* ------------------------------------------------------------------ */
/* the frame: read the scroll, then write everything from the playhead */
/* ------------------------------------------------------------------ */
let raf = 0;
const kick = () => { if (!raf) raf = requestAnimationFrame(frame); };
addEventListener('scroll', () => { scrolledAt = now(); kick(); }, { passive: true });
function frame(t) {
  raf = 0;
  const restarted = !PH.lastT;
  const dt = restarted ? 16 : Math.min(64, t - PH.lastT);
  PH.lastT = t;
  // Read: the scroll and, when layout changed, the thread's geometry. Nothing is written yet.
  const raw = pos();
  trackSpeed(raw, dt, restarted);
  refreshGeometry();
  if (Math.abs(scrollY - startY) > PACE.intentPx) noteIntent(lastInput);
  stepPlayhead(raw, dt, t);
  const ph = PH.cur;
  // Write.
  for (const e of demo) {
    // nothing plays before the scroll that starts the chat (the cue shows until then)
    let x = ph <= PACE.intentPx ? 0 : clamp((ph - e.c) / e.len);
    if (RM) x = quantize(e, x);
    e.tp = PH.snapped ? null : e.t;
    e.t = x;
  }
  const clocks = tickOpened(t);
  drawComposer(ph, raw, t);
  const off = drawView(ph, raw, dt, t);
  POOF.live = false;
  for (const e of exchanges) {
    // One exchange that fails to draw must not stop the others; the error still surfaces.
    try { drawExchange(e, raw, off, t); } catch (err) { if (!e.drawError) { e.drawError = true; setTimeout(() => { throw err; }); } }
  }
  drawChrome(ph, raw);
  lifecycle(t);
  const busy = PH.cur !== raw || PH.jump || clocks || VIEW.bias || POOF.live || Math.abs(PH.v) > 1 || t < LATE.until;
  if (busy) kick(); else PH.lastT = 0;
}

/* ------------------------------------------------------------------ */
/* one exchange, every visible part from its t                         */
/* ------------------------------------------------------------------ */
const SHOW = PACE.outlineMs / (PACE.outlineMs + PACE.fadeMs);
// until when a late panel's fade in, or its glide back to the scroll, needs frames
const LATE = { until: 0 };
function drawExchange(e, raw, off, t) {
  const x = e.t;
  if (!e.beats) return;
  const send = u(e, 'send'), sent = clamp((send - PACE.pressEnd) / (1 - PACE.pressEnd));
  setClass(e.el, 'on', x > 0 || !!e.opened);
  // stage classes, for tests and styles: sent, Your AI, the call line, the outline
  setClass(e.ex, 's1', sent > 0); setClass(e.ex, 's2', u(e, 'ai') > 0); setClass(e.ex, 's3', u(e, 'call') > 0); setClass(e.ex, 's4', u(e, 'form') > 0);
  W(e.el, 'inert', !(sent > 0), (v) => { e.el.inert = v; });
  // the message, flying from the composer into its place
  drawMessage(e, sent, raw, off);
  // Your AI and its typing dots, then the ToolDrawer call line
  const a = r3(eOut(u(e, 'ai'))), c = r3(eOut(u(e, 'call')));
  setStyle(e.aiHead, 'opacity', String(a));
  setStyle(e.aiHead, 'transform', a >= 1 ? 'none' : 'translateY(' + r1((1 - a) * 6) + 'px)');
  setClass(e.ex, 'dots', u(e, 'ai') > 0 && u(e, 'call') < 0.25);
  setStyle(e.aiLine, 'opacity', String(c));
  setStyle(e.aiLine, 'transform', c >= 1 ? 'none' : 'translateY(' + r1((1 - c) * 6) + 'px)');
  // the outline draws, then the panel fades in
  const f = u(e, 'form');
  setClass(e.call, 'firing', f > 0 && f < 0.9);
  const ready = e.ready || e.failed;
  const fin = RM ? (f > 0 ? 1 : 0) : r3(clamp((f - SHOW) / (1 - SHOW)));
  let pin = ready ? fin : 0;
  if (fin > 0 && !ready) e.waited = true;
  // A panel that was not ready when its outline finished fades in on the clock when it is (from
  // lateAt, wherever it is); once it has, it follows the scroll again, gliding to it if the
  // scroll is part way through the fade (lateOff).
  if (ready && e.waited && !e.lateAt) { e.lateAt = t; LATE.until = Math.max(LATE.until, t + PACE.fadeMs + 80); }
  if (fin <= 0 || (e.waited && e.lateAt && t - e.lateAt > PACE.fadeMs + 60)) {
    if (e.waited && fin < 1) { e.lateOff = t; LATE.until = Math.max(LATE.until, t + PACE.fadeMs + 60); }
    e.waited = false; e.lateAt = 0;
  }
  const late = ready && e.waited;
  if (late) pin = 1;
  setClass(e.frame, 'late', late || (e.lateOff > 0 && t - e.lateOff < PACE.fadeMs + 60));
  setVar(e.frame, '--fin', String(fin));
  setVar(e.frame, '--in', String(pin));
  setClass(e.frame, 'formed', fin > 0);
  const live = pin >= 0.5 && !e.failed && (e.isDrawer ? !!drawerUi : !!e.app);
  if (live !== e.revealed) {
    e.revealed = live;
    e.frame.classList.toggle('live', live);
    if (live) mark('reveal', { tool: e.tool, k: e.k });
    else pauseIn(e);
  }
  W(e.frame, 'inert', !(live || (e.failed && fin > 0)), (v) => { e.frame.inert = v; });
  e.panelIn = pin;
  drawPoof(e, RM ? (f > 0 ? 1 : 0) : f, ready, t);
  if (e.beats.hand) drawHandoff(e, RM ? 0 : u(e, 'hand'), pin);
  beatMarks(e, raw);
}
// Marks for the pacing check and the metrics, on frames that played forward across a beat.
// raw is the scroll read at the start of the frame: reading it again here would force a layout.
function beatMarks(e, raw) {
  const x = e.t, p = e.tp, b = e.beats;
  if (x > 0 && !e.started) {
    e.started = true;
    mark('start', { k: e.k, tool: e.tool, instant: p == null || (p === 0 && x >= b.done), pos: Math.round(raw) });
  }
  if (p == null || x <= p) return;
  const cross = (at) => at != null && p < at && x >= at;
  const after = (at) => at != null && p <= at && x > at;
  if (b.drag && after(b.drag[0])) mark('drag-start', { k: e.k });
  if (b.drag && cross(b.drag[1])) mark('drag-end', { k: e.k });
  if (after(b.type[0])) mark('type-start', { k: e.k, chars: e.chars.length });
  if (cross(b.type[1])) mark('type-end', { k: e.k, chars: e.chars.length });
  if (cross(lerp(b.send[0], b.send[1], PACE.pressEnd))) mark('send', { k: e.k });
  if (cross(b.call[0] + 1e-6) && !e.shownOnce && e.story) {
    e.shownOnce = true;
    e.el.dispatchEvent(new CustomEvent('demo-state', { bubbles: true, detail: 'shown' }));
  }
  if (after(b.form[0])) mark('poof', { k: e.k });
  if (cross(b.done)) mark('settle', { k: e.k, tool: e.tool, pos: Math.round(raw) });
}
// The message: hidden until it is sent; then it rises from the composer's text into its place
// in the thread, which rises to make room for it.
function drawMessage(e, s, raw, off) {
  if (s <= 0 || !G.comp) { setStyle(e.you, 'opacity', '0'); setStyle(e.you, 'transform', 'none'); return; }
  if (s >= 1 || RM) { setStyle(e.you, 'opacity', '1'); setStyle(e.you, 'transform', 'none'); return; }
  const g = geo(e), C = G.comp, top = chatTop(raw);
  const k = eOut(s);
  const toR = C.viewL + g.youRight, toB = top + C.viewY + g.youBottom - off;
  const dx = (C.txtR - toR) * (1 - k), dy = (top + C.txtB - toB + 8) * (1 - k);
  setStyle(e.you, 'opacity', String(r3(clamp(s / 0.14))));
  setStyle(e.you, 'transform', 'translate(' + r1(dx) + 'px,' + r1(dy) + 'px) scale(' + r3(0.95 + 0.05 * k) + ')');
}

/* ------------------------------------------------------------------ */
/* the view: the thread's offset in the window, from the playhead       */
/* ------------------------------------------------------------------ */
// Where the thread sits for each beat: the message's foot at the window's foot, then Your AI's,
// then the call line's; then the panel framed from the call line, and finally the exchange's
// foot (a tall one pans between the two). Before a moment is sent, the window still shows the
// previous one at its foot. Every step is an eased blend between these, so the offset is a
// continuous function of the playhead: nothing jumps when a beat appears or disappears.
// A panel grows once it has a file and again with its result. The beats up to the handoff are
// framed from its height before it had a file (preBottom), so they look the same on every pass,
// going down or coming back; only the pan and the rest follow its height now.
function anchorsOf(e, V) {
  const g = geo(e), last = g.bottom + PAD_B - V;
  return {
    you: Math.min(g.youBottom + PAD_B - V, g.youTop - PAD_T),
    head: Math.min(g.headBottom + PAD_B - V, g.youTop - PAD_T),
    line: Math.min(g.lineBottom + PAD_B - V, g.callTop - PAD_T),
    first: Math.min(g.preBottom + PAD_B - V, g.callTop - PAD_T),
    last,
  };
}
// The two long moves (making room for the message as it is sent, and bringing the panel up as
// its outline draws, which starts with the call line) use a gentle curve, so the thread never
// runs far ahead of the hand that scrolls it.
const ease = (e, n) => eInOut(u(e, n));
function offOf(e, prevLast, V, ph) {
  const A = anchorsOf(e, V), b = e.beats;
  let off = prevLast ?? A.you;
  off = lerp(off, A.you, eSoft(clamp((u(e, 'send') - PACE.pressEnd) / (1 - PACE.pressEnd))));
  off = lerp(off, A.head, ease(e, 'ai'));
  off = lerp(off, A.line, ease(e, 'call'));
  off = lerp(off, A.first, eSoft(clamp((e.t - b.call[0]) / Math.max(1e-6, b.form[1] - b.call[0]))));
  if (e.opened) {
    // a tall panel opened from the drawer pans through its own room
    const pf = clamp((fracIn(e, ph) - PACE.panFrom) / (PACE.panTo - PACE.panFrom));
    off += (lerp(A.first, A.last, pf) - A.first) * u(e, 'form');
  } else {
    const pf = e.beats.pan ? u(e, 'pan') : u(e, 'form');
    off = lerp(off, A.last, pf);
  }
  return off;
}
// Once the drawer has formed, anchor to it so panels loading above it can't
// move it away from the pointer. Its own pan still follows the playhead.
const drawerFormed = e => e === drawerEx && e.t >= e.beats.done;
// Which exchange the window shows at ph, its offset, and the exchange that offset is measured
// from (the one before it, while there is one: its foot is where the new one starts).
function offAt(ph, V) {
  let e = null;
  if (ph >= 0 || PH.cur >= 0) e = demo[clamp(zoneAt(ph), 0, LAST)];
  else e = demo[0];
  for (const o of opened) if (ph >= o.from && o.shown) e = o;
  if (e.opened) {
    const prev = exchanges[exchanges.indexOf(e) - 1];
    const before = anchorsOf(prev, V).last;
    const k = e.c > e.from + 1 ? clamp((ph - e.from) / (e.c - e.from)) : 1;
    return { e, from: prev, off: lerp(before, offOf(e, before, V, ph), k) };
  }
  const prev = e.k > 0 ? demo[e.k - 1] : null;
  const from = drawerFormed(e) ? e : prev || e;
  return { e, from, off: offOf(e, prev ? anchorsOf(prev, V).last : null, V, ph) };
}
// How far the scroll is through an opened exchange's room, 0 to 1. It shares its room with the
// next one opened.
function fracIn(e, p) {
  const next = opened[opened.indexOf(e) + 1];
  const len = next ? Math.min(e.len, next.c - e.c) : e.len;
  return clamp((p - e.c) / Math.max(1, len));
}
// A change of layout the playhead didn't cause (a result making a panel taller) moves what the
// window shows; the offset keeps last frame's picture and glides to the new place over
// followMs. The picture is kept relative to the exchange the offset is measured from, so layout
// that changes above it (out of view) moves with it at once, like scroll anchoring. While the
// visitor's hand is on a panel the window holds still, but keeps a foot that was in view in view.
const VIEW = { off: 0, rel: 0, e: null, from: null, ph: 0, V: 0, bias: 0, epoch: -1, footIn: false, stillFor: null, stillAt: 0 };
function drawView(ph, raw, dt, t) {
  const V = G.V0 - COMP.tray;
  const { e, from, off: target } = offAt(ph, V);
  const top = geo(from).top;
  if (G.epoch !== VIEW.epoch) {
    if (VIEW.from === from && VIEW.epoch >= 0) {
      const was = offAt(VIEW.ph, VIEW.V);
      if (was.from === from) VIEW.bias += VIEW.rel - (was.off - top);
    }
    VIEW.epoch = G.epoch;
  }
  const holding = !RM && e.panelIn >= 1 && t - e.touchedAt < PACE.holdStillMs && t - scrolledAt > 200;
  if (holding) {
    if (VIEW.stillFor !== e || VIEW.stillAt !== e.touchedAt) {
      if (VIEW.stillFor !== e) VIEW.footIn = anchorsOf(e, V).last - VIEW.off <= 2;
      VIEW.stillFor = e;
      VIEW.stillAt = e.touchedAt;
      clearTimeout(VIEW.still);
      VIEW.still = setTimeout(kick, PACE.holdStillMs + 20);
    }
    if (VIEW.footIn) VIEW.bias = Math.max(VIEW.bias, anchorsOf(e, V).last - target);
  } else {
    VIEW.stillFor = null;
    if (RM) VIEW.bias = 0;
    else VIEW.bias *= Math.exp(-dt / PACE.followMs);
  }
  if (Math.abs(VIEW.bias) < 0.4) VIEW.bias = 0;
  const off = target + VIEW.bias;
  VIEW.off = off; VIEW.e = e; VIEW.from = from; VIEW.ph = ph; VIEW.V = V; VIEW.rel = target - top;
  setStyle(threadEl, 'transform', 'translate3d(0,' + (-off).toFixed(1) + 'px,0)');
  return off;
}
// Whether an exchange's panel can be seen in the window right now.
function onScreen(e, margin = 0) {
  const g = geo(e), V = G.V0 - COMP.tray;
  return g.frameBottom > VIEW.off - margin && g.frameTop < VIEW.off + V + margin;
}

new ResizeObserver(() => {
  G.dirty = true;
  // Correct the transform before paint. Waiting for the next animation frame would
  // show the full height change for one frame, even with reduced motion.
  if (drawerFormed(VIEW.e)) {
    refreshGeometry();
    drawView(VIEW.ph, pos(), 0, now());
  }
  kick();
}).observe(threadEl);
// The window's height without the composer's tray (the tray is the story's own, written each frame).
new ResizeObserver(() => { const h = viewEl.clientHeight; if (h) { G.V0 = h + COMP.tray; G.epoch++; fitDrawer(); kick(); } }).observe(viewEl);
// The drawer at the end rests whole inside the window, its search field below the title bar: on
// a short screen its list shows fewer rows (it scrolls inside itself once used) and its frame
// reserves no more than the window holds.
const FIT = { list: -1, frame: -1, sugg: 0 };
function fitDrawer() {
  const mountEl = drawerEx?.mountEl;
  if (!mountEl) return;
  const room = Math.max(240, Math.round(G.V0 - PAD_T - PAD_B));
  if (room !== FIT.frame) { FIT.frame = room; drawerEx.frame.style.setProperty('--fit', room + 'px'); }
  const box = $('.td-drawer', mountEl), list = box && $('.tdd-list', box);
  if (!list) return;
  // Too short for the suggestion chips and a few rows of tools: the chips go (the search stays).
  const sugg = $('.tdd-sugg', box), tight = mountEl.classList.contains('tight');
  if (sugg && !tight) FIT.sugg = sugg.offsetHeight;
  let rest = box.offsetHeight - list.offsetHeight + (tight ? FIT.sugg || 0 : 0);
  const cut = room - rest < 96 && FIT.sugg > 0;
  if (cut !== tight) mountEl.classList.toggle('tight', cut);
  if (cut) rest -= FIT.sugg;
  const px = Math.round(clamp(room - rest, 96, 400));
  if (px !== FIT.list) { FIT.list = px; mountEl.style.setProperty('--tdd-list-max', px + 'px'); }
}

/* ------------------------------------------------------------------ */
/* the rail and the phone's pips: the story's progress, from the scroll */
/* ------------------------------------------------------------------ */
// P is the chapter the scroll is in (-1 before the chat starts) and frac how far through it.
// Stops before P are past, P is on, and a gold dotted line runs from the first pip to a point
// between P's pip and the next, at frac. It moves with every scroll frame, with no easing, so
// it feels attached to the scroll. After the story, tools opened from the drawer keep the rail
// on All tools with every dot gold.
const stopsEl = railEl ? $('.stops', railEl) : null;
const RAIL = { P: -2, frac: 0, pipY: [], top: 0, fill: -1 };
function railAt(p) {
  if (p <= PACE.intentPx) return { P: -1, frac: 0 };
  if (p >= G.storyEnd) return { P: LAST, frac: 1 };
  const P = chapterAt(p);
  return { P, frac: clamp((p - demo[P].c) / demo[P].len) };
}
function drawChrome(ph, raw) {
  setClass(chatEl, 'started', ph > PACE.intentPx);
  // pinned under the header, and not about to leave (page.css carries a phone window to the screen's foot)
  setClass(chatEl, 'pinned', raw >= 0 && raw < G.track - 120);
  const { P, frac } = railAt(raw);
  RAIL.frac = frac;
  if (P !== RAIL.P) {
    RAIL.P = P;
    stops.forEach((li, i) => {
      li.classList.toggle('past', i < P);
      li.classList.toggle('on', i === P);
      $('.st', li).setAttribute('aria-current', i === P ? 'step' : 'false');
    });
    pips.forEach((li, i) => {
      li.classList.toggle('past', i < P);
      li.classList.toggle('on', i === P);
      $('a', li).setAttribute('aria-current', i === P ? 'step' : 'false');
    });
    if (pipName) { pipName.textContent = P < 0 ? 'In this chat' : NAMES[demo[P].tool]; pipName.classList.toggle('on', P >= 0); }
  }
  paintFill();
  if (pipList) setVar(pipList, '--at', String(P < 0 ? 0 : r3(Math.min(LAST, P + frac))));
}
// Only writes: the pip centres come from measureRail.
function paintFill() {
  const { P, frac, pipY } = RAIL;
  if (!stopsEl || !pipY.length) return;
  const end = P < 0 ? RAIL.top : P + 1 < pipY.length ? lerp(pipY[P], pipY[P + 1], frac) : pipY[P];
  const fill = Math.round(Math.max(0, end - RAIL.top) * 10) / 10;
  if (fill === RAIL.fill) return;
  RAIL.fill = fill;
  stopsEl.style.setProperty('--fill', fill + 'px');
}
// The current stop's details open and close over half a second, which moves the pips below
// it, so the pips are measured again whenever a stop changes size: after layout, never in the
// scroll frame. A hidden rail (narrow screens) measures nothing.
function measureRail() {
  const box = stopsEl.getBoundingClientRect();
  if (!box.height) { RAIL.pipY = []; return; }
  RAIL.pipY = stops.map((li) => { const r = $('.pip', li).getBoundingClientRect(); return r.top + r.height / 2 - box.top; });
  RAIL.top = parseFloat(getComputedStyle(stopsEl, '::after').top) || 0;
  setVar(stopsEl, '--tail', (box.height - RAIL.pipY[RAIL.pipY.length - 1]).toFixed(1) + 'px');
  paintFill();
}
if (stopsEl) {
  const ro = new ResizeObserver(measureRail);
  ro.observe(stopsEl);
  stops.forEach((li) => ro.observe(li));
}

/* ------------------------------------------------------------------ */
/* mounting the real panels: at most five live (three on a phone)       */
/* ------------------------------------------------------------------ */
// A phone (Safari above all) closes a tab that holds too much, so it keeps fewer panels live.
const narrow = matchMedia('(max-width: 640px)');
const maxFrames = () => (narrow.matches ? 3 : 5);
let heroGate;
const heroGateP = new Promise((r) => (heroGate = r));
setTimeout(() => heroGate(), 8000);

function liveFrames() { return exchanges.filter((e) => e.iframe); }
// A panel downloading its model or working on its sample: parking it would throw that away.
const isBusy = (e) => /^(loading-model|working)$/.test(e.lastState || '');
function isPlaying(e) {
  try {
    const doc = e.app?.doc();
    if (!doc) return false;
    if ([...doc.querySelectorAll('audio,video')].some((m) => !m.paused && !m.ended)) return true;
    return !!doc.querySelector('#v-playBtn[aria-label="Pause"]');
  } catch { return false; }
}
// How far an exchange is from where the story is now, in chapters (opened ones by scroll).
function farness(e) {
  const p = PH.cur;
  if (e.story) return Math.abs(e.k - clamp(zoneAt(p), 0, LAST));
  return Math.abs(e.c - p) / G.vh + 0.5;
}
// Make room for `keep` (or, with none, get back under the budget): park the frames farthest from
// the playhead first. The moment at the playhead and the ones next to it, a panel that is
// playing and one the visitor touched just now stay. Says whether there is room now.
function budget(keep) {
  const live = liveFrames().filter((e) => e !== keep);
  let over = live.length + (keep && !keep.iframe ? 1 : 0) - maxFrames();
  if (over <= 0) return true;
  const t = now();
  const far = live.filter((e) => farness(e) > 1 && !isPlaying(e) && !isBusy(e) && t - e.touchedAt > PACE.holdStillMs).sort((a, b) => farness(b) - farness(a));
  for (const e of far) { if (over <= 0) break; park(e); over--; }
  return over <= 0;
}
function park(e) {
  if (!e.iframe) return;
  mark('park', { tool: e.tool, k: e.k });
  e.unwatch?.();
  e.unwatch = null;
  e.app?.destroy();
  e.iframe.remove();
  e.iframe = e.app = e.mounting = null;
  newReady(e);
  e.parked = true;
  e.frame.classList.remove('sized');
  say(e, 'idle', '');
  kick();
}
let chatOnScreen = true;
new IntersectionObserver(([en]) => {
  chatOnScreen = en.isIntersecting;
  if (!chatOnScreen) composer.stopIdle();
  else if (compEl.classList.contains('open') && !compEl.classList.contains('own')) composer.idle();
  kick();
}).observe(chatEl);

// A spare mount (a neighbour loaded ahead of the playhead) waits when the budget has no room.
function mount(e, { spare = false } = {}) {
  if (e.isDrawer) return mountDrawer();
  if (e.mounting) return e.mounting;
  if (!budget(e) && spare) return null;
  const iframe = document.createElement('iframe');
  iframe.title = 'ToolDrawer ' + e.name;
  iframe.setAttribute('allow', 'autoplay; microphone; clipboard-write');
  e.frame.classList.remove('failed');
  e.frame.prepend(iframe);
  e.iframe = iframe;
  if (e.story && e.kind && e.kind !== 'text' && !e.sampleP) {
    e.sampleP = sampleFile(e.tool).then((f) => { drawWave($('canvas.wv', e.chip), f); return f; }).catch((err) => { reportError('network', err, { tool: e.tool }); return null; });
  }
  e.mounting = (async () => {
    if (e.k !== 0 || !e.story) await Promise.race([heroGateP, demo[0].readyP]);
    if (e.iframe !== iframe) return null;
    try {
      const app = await mountToolDrawer(iframe, e.tool, {
        onReady() { if (e.iframe === iframe) { e.ready = true; e.markReady(); kick(); } },
        onSize(h) {
          if (e.iframe !== iframe) return;
          e.frame.style.setProperty('--fh', h + 'px');
          // its height before any file, which frames its beats up to the handoff
          if (!e.filed) e.fh0 = h;
          G.dirty = true;
          kick();
          // the panel laid itself out again: Choose may have moved
          if (e.ready && !e.gave) requestAnimationFrame(() => findChoose(e));
        },
        // A save shows until the panel works again, not just until its next update.
        onDownload(name) { e.saved = 'Saved ' + name; say(e, 'done', e.saved); },
      });
      if (e.iframe !== iframe) { app.destroy(); return null; }
      e.app = app;
      // A script blocked after a successful HTML request never sends ui/initialized.
      await Promise.race([app.ready, sleep(12000)]);
      if (e.iframe !== iframe) return null;
      if (!e.ready) throw Error('Panel did not initialize');
    } catch (err) {
      if (e.iframe !== iframe) return null;
      reportError('panel', err, { tool: e.tool });
      console.warn('ToolDrawer panel did not load:', e.tool, err && err.message);
      failed(e);
      return null;
    }
    mark('ready', { tool: e.tool, k: e.k });
    // Drops that land inside the panel itself go through the same router as the page.
    catchDrops(e.app, (file, tool, where) => dropOnPanel(e, file, where));
    watchPanel(e, iframe);
    iframe.addEventListener('load', () => watchPanel(e, iframe));
    wire(e);
    kick();
    return e.app;
  })();
  return e.mounting;
}
// Once a panel is ready: its status line follows it, the Choose button the file flies into is
// found, and a panel back from being parked takes the same file again, quietly.
function wire(e) {
  setTimeout(() => e.frame.classList.add('sized'), 400);
  narrate(e);
  if (e.kind && e.kind !== 'text' && !e.gave) { findChoose(e); setTimeout(() => findChoose(e), 400); }
  if (e.parked) {
    e.parked = false;
    if (e.lastFile) { mark('give', { tool: e.tool, k: e.k, again: true }); give(e, e.lastFile).catch(gaveUp(e)); }
  }
}
function failed(e) {
  e.failed = true;
  e.app?.destroy();
  e.app = null;
  e.iframe?.remove();
  e.iframe = null;
  e.frame.classList.add('failed');
  e.el.dispatchEvent(new CustomEvent('demo-state', { bubbles: true, detail: 'failed' }));
  say(e, 'error', e.name + ' could not load here');
  e.markReady();
  kick();
}
function pauseIn(e) {
  try {
    const doc = e.iframe?.contentDocument;
    doc?.querySelectorAll('audio, video').forEach((m) => { if (!m.paused) m.pause(); });
    doc?.querySelector('#v-playBtn[aria-label="Pause"]')?.click();
  } catch { /* gone */ }
}

/* ------------------------------------------------------------------ */
/* what the story does once, going forward: load, give, start, open    */
/* ------------------------------------------------------------------ */
// A panel loads once the playhead has come to rest near its chapter (a fling loads nothing on
// the way); the sample goes in the first time the playhead plays through the handoff, or, if
// the panel was not ready then, once it is and the panel is in view. Going back never undoes it.
const LIFE = { k: -2, at: 0, timer: 0, jumpTarget: null };
function lifecycle(t) {
  const z = zoneAt(PH.cur);
  if (z !== LIFE.k) {
    LIFE.k = z;
    LIFE.at = t;
    clearTimeout(LIFE.timer);
    LIFE.timer = setTimeout(kick, PACE.settleMs + 16);
  }
  const rested = t - LIFE.at >= PACE.settleMs && Math.abs(PH.v) < PACE.restVh * G.vh;
  // A jump can leave more panels live than the budget holds for a moment: park the far ones.
  if (liveFrames().length > maxFrames()) budget(null);
  if (rested && log.intent && chatOnScreen) {
    const k = clamp(z, 0, LAST);
    for (const j of [k, k + 1, k - 1]) {
      const e = demo[j];
      if (e && !e.failed && (j !== k - 1 || e.t > 0) && (e.isDrawer ? !e.mounting : !e.iframe)) mount(e, { spare: j !== k });
    }
    if (z >= LAST - 1 && !drawerEx.mounting) mountDrawer();
    // A tool opened from the drawer that was parked comes back when the visitor returns to it.
    for (const o of opened) if (!o.iframe && !o.mounting && !o.failed && (VIEW.e === o || Math.abs(o.c - PH.cur) < 1.2 * G.vh)) mount(o);
  }
  for (const e of demo) {
    if (!e.beats.give || e.gave || e.visitor || !e.app || !e.ready || e.failed || e.t < e.beats.give) continue;
    const crossed = e.tp != null && e.tp < e.beats.give;
    if (crossed || LIFE.jumpTarget === e || (rested && onScreen(e))) giveOnce(e);
  }
  if (LIFE.jumpTarget && zoneAt(PH.cur) !== LIFE.jumpTarget.k) LIFE.jumpTarget = null;
  // Later panels wait for the first one, unless the story is already past it.
  if (demo[0].t >= demo[0].beats.done) heroGate();
  if (drawerUi) {
    const vis = drawerEx.panelIn >= 1 && onScreen(drawerEx) && chatOnScreen;
    // The drawer's own work (its list moving as it types or clears) runs after this frame, never in it.
    if (vis !== drawerRunning) {
      drawerRunning = vis;
      setTimeout(() => { if (drawerRunning !== vis) return; try { vis ? drawerUi.start() : drawerUi.stop(); } catch (err) { console.warn(err); } });
    }
  }
}
// Every file that goes into a panel goes through here: from then on the panel is taller than the
// one the story framed (see anchorsOf), and its handoff flies to its edge (drawHandoff).
// The panel would not take the file: report why, then the caller says so in the chat.
const gaveUp = (e) => (err) => { reportError('panel', err, { tool: e.tool }); return false; };
function give(e, file) {
  if (e.fh0 == null) e.fh0 = parseFloat(e.frame.style.getPropertyValue('--fh')) || e.frame.offsetHeight;
  e.filed = true;
  return giveFile(e.app, file);
}
async function giveOnce(e) {
  e.gave = true;
  // In a task of its own, so the panel's work on the file never lengthens a scroll frame.
  await sleep(0);
  const file = await (e.sampleP || sampleFile(e.tool).catch((err) => { reportError('network', err, { tool: e.tool }); return null; }));
  if (!file || !e.app) { e.gave = false; return; }
  if (gated()) { offerRun(e, file); return; }
  say(e, 'handoff', 'You choose it in the panel');
  mark('give', { tool: e.tool, k: e.k });
  const ok = await give(e, file).catch(gaveUp(e));
  if (ok) e.lastFile = file;
  else say(e, 'error', e.name + ' could not open ' + file.name);
  offerSample(e);
}

/* ------------------------------------------------------------------ */
/* narration next to the tool-call chip                                */
/* ------------------------------------------------------------------ */
const BUSY = /loading-model|working|handoff/;
const SPOKEN = { 'loading-model': 'downloading the model', working: 'working', done: 'done', playing: 'playing', handoff: 'you choose the file in the panel' };
function say(e, state, label, progress) {
  if (e.status.dataset.state !== state) e.stSr.textContent = state === 'idle' ? '' : e.name + ': ' + (state === 'error' ? label : SPOKEN[state] || label);
  if (BUSY.test(state) || state === 'playing') e.saved = null;
  e.lastState = state;
  if (!label && state === 'idle') { e.status.classList.remove('on'); e.status.dataset.state = 'idle'; return; }
  e.status.dataset.state = state;
  e.status.classList.add('on');
  if (e.stL.textContent !== label) { e.stL.textContent = label; e.status.title = label; }
  const pct = progress != null && !/%/.test(label) ? '· ' + Math.round(progress * 100) + '%' : '';
  if (e.stP.textContent !== pct) e.stP.textContent = pct;
}
function narrate(e) {
  if (e.unwatch || !e.app) return;
  e.unwatch = watch(e.app, (s) => {
    if (e.lastSignal !== s.state) {
      e.lastSignal = s.state;
      if (e.story) e.el.dispatchEvent(new CustomEvent('demo-state', { bubbles: true, detail: s.state }));
      if (s.state === 'done') mark('done', { tool: e.tool, k: e.k });
    }
    // The handoff line stays until the panel has really started on the file.
    if (e.lastState === 'handoff' && s.state === 'idle') return;
    const p = s.progress != null && s.progress > 1 ? s.progress / 100 : s.progress;
    let label = s.label || '';
    if (s.state === 'idle') label = '';
    else if (s.state === 'done') label = e.saved || (e.tool === 'voice' && (s.shows || e.tool) === 'voice' ? 'Ready to play' : 'Done');
    else if (s.state === 'playing') label = 'Playing';
    else if (s.state === 'working' && !label) label = 'Working…';
    else if (s.state === 'loading-model' && !label) label = 'Downloading the model…';
    say(e, s.state, label, s.state === 'loading-model' || s.state === 'working' ? p : null);
  });
}

/* ------------------------------------------------------------------ */
/* file chips                                                          */
/* ------------------------------------------------------------------ */
const cNoteEl = $('#dropNote');
let noteTimer;
function dropNote(text) {
  clearTimeout(noteTimer);
  cNoteEl.textContent = text;
  noteTimer = setTimeout(() => { cNoteEl.textContent = ''; }, 4200);
}

/* A dot waveform from the real file, for audio chips. */
function waveCanvas() {
  const cv = document.createElement('canvas');
  cv.className = 'wv';
  cv.setAttribute('aria-hidden', 'true');
  return cv;
}
const waveCache = new WeakMap();
async function audioInfo(file) {
  // Avoid a second large decode just to decorate a file chip.
  if (file.size > 2 * 1024 * 1024) return null;
  if (waveCache.has(file)) return waveCache.get(file);
  const p = (async () => {
    const ac = new OfflineAudioContext(1, 1, 22050);
    const buf = await ac.decodeAudioData(await file.arrayBuffer());
    const ch = buf.getChannelData(0), N = 13, step = Math.floor(ch.length / N) || 1, env = [];
    for (let k = 0; k < N; k++) { let s = 0; for (let i = k * step; i < (k + 1) * step && i < ch.length; i += 4) s += ch[i] * ch[i]; env.push(Math.sqrt(s / (step / 4))); }
    const mx = Math.max(...env) || 1;
    return { env: env.map((v) => v / mx), seconds: buf.duration };
  })().catch(() => null);
  waveCache.set(file, p);
  return p;
}
async function drawWave(cv, file) {
  if (!cv || !file) return;
  const info = await audioInfo(file);
  if (!info) return;
  const dpr = Math.min(2, devicePixelRatio || 1), w = 64, h = 24;
  cv.width = w * dpr; cv.height = h * dpr;
  const c = cv.getContext('2d');
  if (!c) return;
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  const rows = 5, pitch = 4.7, cols = info.env.length, px = (w - 4) / (cols - 1);
  let peak = 0; info.env.forEach((v, i) => { if (v > info.env[peak]) peak = i; });
  for (let i = 0; i < cols; i++) {
    const n = Math.max(1, Math.round(info.env[i] * rows));
    for (let j = 0; j < rows; j++) {
      const lit = Math.abs(j - 2) * 2 < n + 0.5;
      c.fillStyle = lit ? (i === peak ? GOLD : '#c0c0c5') : 'rgba(255,255,255,.12)';
      c.beginPath(); c.arc(2 + i * px, h / 2 + (j - 2) * pitch, lit ? 1.3 : 0.8, 0, TAU); c.fill();
    }
  }
  // the copies in the composer show the same wave
  const chip = cv.closest('.file');
  if (chip && COMP.e?.chip === chip) for (const copy of [trayChip, card]) copyCanvases(chip, copy);
}

// driver.js decides audio and photo routing; plain text and Markdown go to Text to Speech.
const isText = (file) => /^text\/(plain|markdown)$/i.test(file.type || '') || (!file.type && /\.(txt|md)$/i.test(file.name || ''));
function toolFor(file) { return isText(file) ? 'voice' : toolForFile(file); }
function kindOf(file) { const tool = toolFor(file); return tool ? ACCEPTS[tool] : null; }
/* A chip for any file, in the same markup as the thread's. */
function chipFor(file) {
  const kind = kindOf(file);
  const el = document.createElement('span');
  el.className = 'file';
  el.dataset.file = file.name || 'Your file';
  const ico = document.createElement('span');
  ico.className = 'ico';
  const nm = document.createElement('span');
  nm.className = 'nm';
  const b = document.createElement('b'); b.textContent = file.name || 'Your file';
  const small = document.createElement('small');
  small.textContent = kind === 'audio' ? 'Audio' : kind === 'image' ? 'Image' : kind === 'text' ? 'Text' : 'File';
  nm.append(b, small);
  if (kind === 'image') {
    const img = new Image(); img.alt = '';
    const url = URL.createObjectURL(file);
    img.onload = () => { small.textContent = 'Image · ' + img.naturalWidth + ' × ' + img.naturalHeight; URL.revokeObjectURL(url); };
    img.onerror = () => URL.revokeObjectURL(url);
    img.src = url;
    ico.append(img);
  } else {
    ico.innerHTML = '<svg aria-hidden="true"><use href="#' + (kind === 'audio' ? 'i-wave' : 'i-doc') + '"/></svg>';
  }
  el.append(ico, nm);
  if (kind === 'audio') {
    const cv = waveCanvas();
    el.append(cv);
    drawWave(cv, file);
    audioInfo(file).then((i) => { if (i) small.textContent = 'Audio · ' + fmtDur(i.seconds); });
  }
  return el;
}
// The thread names the file that is in the panel, so a visitor's file replaces the chip.
function swapChip(e, file) {
  const mine = chipFor(file);
  if (e.chip) e.chip.replaceWith(mine); else e.you.insertBefore(mine, e.bubble);
  e.chip = mine;
  G.dirty = true;
}
const cloneInner = (from, to) => { to.replaceChildren(...[...from.childNodes].map((n) => n.cloneNode(true))); copyCanvases(from, to); };
function copyCanvases(from, to) {
  const a = $$('canvas', from), b = $$('canvas', to);
  b.forEach((cv, i) => {
    const src = a[i];
    if (!src || !src.width) return;
    cv.width = src.width; cv.height = src.height;
    try { cv.getContext('2d')?.drawImage(src, 0, 0); } catch { /* not drawn yet */ }
  });
}

/* ------------------------------------------------------------------ */
/* the composer: the file drops in, the question types, then sends     */
/* ------------------------------------------------------------------ */
// The card the story carries in from outside the window.
const card = document.createElement('span');
card.className = 'file dragcard';
card.setAttribute('aria-hidden', 'true');
card.hidden = true;
document.body.append(card);
const CURSOR = '<svg class="cur" viewBox="0 0 17 22" aria-hidden="true"><path d="M1.5 1.5v16.2l4.1-3.9 2.7 6.3 3-1.3-2.7-6.2 5.7-.3z" fill="#fff" stroke="#0a0a0b" stroke-width="1.4" stroke-linejoin="round"/></svg>';
const wide = () => root.clientWidth > 1020;

const composer = {
  timer: 0, idling: false, shown: '', asks: null, key: null, quiet: false,
  setText(s, caret) {
    const open = compEl.classList.contains('open');
    this.key = s + '\u0001' + (caret ? 1 : 0) + (open ? 1 : 0);
    cTxt.textContent = '';
    if (!s && !caret) {
      const ph = document.createElement('span');
      ph.className = 'ph';
      ph.textContent = open ? 'Ask for a tool' : 'Message your AI';
      cTxt.append(ph);
      compEl.classList.remove('ready');
      return;
    }
    cTxt.append(document.createTextNode(s));
    if (caret) { const c = document.createElement('span'); c.className = 'caret'; cTxt.append(c); }
    compEl.classList.toggle('ready', !!s);
  },
  show(s, caret) {
    const open = compEl.classList.contains('open');
    if (this.key !== s + '\u0001' + (caret ? 1 : 0) + (open ? 1 : 0)) this.setText(s, caret);
  },
  // The end of the story: the composer offers real asks, one at a time.
  idle() {
    if (RM || this.idling || this.quiet || !compEl.classList.contains('open') || compEl.classList.contains('own') || !chatOnScreen || COMP.mode !== 'open') return;
    const asks = this.asks;
    if (!asks || !asks.length) return;
    this.idling = true;
    let ai = Math.max(0, asks.findIndex((a) => a.text === this.shown));
    const typeP = (i) => {
      if (!this.idling) return;
      const t = asks[ai].text;
      this.shown = t;
      cSend.setAttribute('aria-label', 'Send: ' + t);
      this.setText(t.slice(0, i), true);
      this.timer = setTimeout(() => (i < t.length ? typeP(i + 1) : eraseP(t.length)), i < t.length ? PACE.askTypeMs : PACE.askHoldMs);
    };
    const eraseP = (i) => {
      if (!this.idling) return;
      const t = asks[ai].text;
      if (i > 0) { this.setText(t.slice(0, i - 1), true); this.timer = setTimeout(() => eraseP(i - 1), PACE.askEraseMs); }
      else { ai = (ai + 1) % asks.length; this.setText('', true); this.timer = setTimeout(() => typeP(1), PACE.askGapMs); }
    };
    this.timer = setTimeout(() => typeP(1), PACE.askStartMs);
  },
  stopIdle() {
    clearTimeout(this.timer);
    this.idling = false;
    cSend.setAttribute('aria-label', 'Send');
  },
};
// The composer has one owner at a time. own: the visitor is typing in it. run: a tool the
// visitor opened is sending its request. open: past the drawer's panel, it offers real asks on
// its own clock. story: it shows exactly the frame the playhead is at.
const COMP = { mode: 'story', e: null, tray: 0 };
function setComposerOpen(on) {
  if (on === compEl.classList.contains('open')) return;
  compEl.classList.toggle('open', on);
  cIn.disabled = !on;
  cSend.disabled = !on;
  cIn.setAttribute('placeholder', on ? 'Ask for a tool' : '');
  if (on) {
    composer.shown = '';
    composer.setText('');
    if (!composer.asks) loadDrawer().then((m) => { if (Array.isArray(m?.ASKS)) composer.asks = m.ASKS.filter((a) => a && a.text && a.tool); composer.idle(); });
  } else composer.stopIdle();
}
function drawComposer(ph, raw, t) {
  if (compEl.classList.contains('own')) { COMP.mode = 'own'; setTray(0, null); hideCard(); return; }
  const run = opened.find((o) => o.t < 1 && u(o, 'send') < 1);
  if (run) {
    COMP.mode = 'run';
    composer.stopIdle();
    composerFrame(run, raw);
    return;
  }
  const open = ph >= drawerEx.c + drawerEx.len * drawerEx.beats.open || opened.length > 0 && ph >= opened[0].from;
  if (open) {
    if (COMP.mode !== 'open') { COMP.mode = 'open'; setComposerOpen(true); setTray(0, null); hideCard(); setClass(compEl, 'drop', false); composer.setText(''); composer.idle(); }
    else if (PH.v < -60) {
      // Scrolling back up stops the asks at once; they start again once the scroll rests.
      if (composer.idling || composer.shown) { composer.stopIdle(); composer.shown = ''; composer.setText(''); }
      clearTimeout(COMP.resume);
      COMP.resume = setTimeout(kick, 320);
    } else if (!composer.idling) {
      if (t - scrolledAt > 300) composer.idle();
      else { clearTimeout(COMP.resume); COMP.resume = setTimeout(kick, 320); }
    }
    return;
  }
  setComposerOpen(false);
  COMP.mode = 'story';
  const k = zoneAt(ph);
  composerFrame(demo[clamp(k, 0, LAST)], raw);
}
function setTray(px, e) {
  COMP.tray = px;
  setClass(compEl, 'scrub', true);
  setVar(compEl, '--tray', px + 'px');
  setClass(compEl, 'has-file', px > 0);
  if (e && COMP.e !== e) {
    COMP.e = e;
    if (e.chip) {
      cloneInner(e.chip, trayChip);
      cloneInner(e.chip, card);
      card.insertAdjacentHTML('beforeend', CURSOR);
      forget(card); forget(trayChip);
    }
  }
}
function hideCard() { W(card, 'hidden', true, (v) => { card.hidden = v; }); }
// The composer's frame for exchange e at its t: the card flying in, the chip in the tray, the
// typed prefix, the Send press. From the press on it is empty again: the message is in the thread.
function composerFrame(e, raw) {
  // A story moment carries its file in from outside the window; a visitor's own file is put
  // straight in the tray.
  const C = G.comp, chip = !!e.chip && !!(e.beats.drag || e.beats.tray), carried = chip && !!e.beats.drag;
  const drag = u(e, 'drag'), tray = u(e, 'tray'), send = u(e, 'send'), sent = send >= PACE.pressEnd;
  const close = clamp((send - PACE.pressEnd) / (1 - PACE.pressEnd));
  const open = !chip ? 0 : (carried ? eOut(clamp((drag - PACE.trayOpenAt) / (1 - PACE.trayOpenAt))) : eOut(tray)) * (1 - eOut(close));
  setTray(Math.round(C.trayH * open * 10) / 10, e);
  setClass(compEl, 'drop', chip && drag >= PACE.dropLightAt && tray < 1);
  // the chip in the tray: shown once the card has landed, with a small settle
  const inTray = chip && (carried ? drag >= 1 : tray > 0) && !sent;
  setStyle(trayChip, 'opacity', inTray ? '1' : '0');
  setClass(trayChip, 'on', inTray);
  let tf = 'none';
  if (inTray && tray < 1 && !RM) {
    const y = tray < 0.6 ? lerp(-5, 1, eOut(tray / 0.6)) : lerp(1, 0, eOut((tray - 0.6) / 0.4));
    const s = tray < 0.6 ? lerp(1.03, 0.995, eOut(tray / 0.6)) : lerp(0.995, 1, eOut((tray - 0.6) / 0.4));
    tf = 'translateY(' + r1(y) + 'px) scale(' + r3(s) + ')';
  }
  setStyle(trayChip, 'transform', tf);
  // the question, one character at a time
  if (sent) composer.show('', false);
  else {
    const n = e.typed ? e.chars.length : charsAt(e, u(e, 'type'));
    composer.show(e.chars.slice(0, n).join(''), n > 0 && !e.typed);
  }
  const press = !sent && send > 0 ? Math.sin(Math.PI * clamp(send / PACE.pressEnd)) : 0;
  setStyle(cSend, 'transform', press > 0.001 ? 'scale(' + r3(1 - 0.14 * press) + ')' : 'none');
  // the card, carried from outside the window to the tray
  if (!carried || drag <= 0 || drag >= 1 || RM) { hideCard(); return; }
  W(card, 'hidden', false, (v) => { card.hidden = v; });
  const top = chatTop(raw), left = C.chatL;
  const compB = top + C.compB, compL = left + C.compL;
  const ex = compL + C.offX, ey = compB + C.offB;
  const sx = wide() ? left - C.chipW - 40 : root.clientWidth + 12;
  const sy = compB + (wide() ? -300 : -240);
  const k = eInOut(drag);
  const x = lerp(sx, ex, k), y = lerp(sy, ey, k) - Math.sin(Math.PI * drag) * 46;
  setStyle(card, 'transform', 'translate(' + r1(x) + 'px,' + r1(y) + 'px) rotate(' + r3(lerp(-9, 0, k)) + 'deg) scale(' + r3(lerp(1.04, 1, k)) + ')');
  setStyle(card, 'opacity', String(r3(clamp(drag / 0.18))));
}
let noteT = 0;
function composerNote(html) {
  clearTimeout(noteT);
  cNote.innerHTML = html;
  noteT = setTimeout(() => { cNote.textContent = ''; }, 5200);
}

/* ------------------------------------------------------------------ */
/* the poof: dots burst from the tool call and draw the panel outline  */
/* ------------------------------------------------------------------ */
function perimeter(x, y, w, h, r, step) {
  const sw = w - 2 * r, sh = h - 2 * r, arc = (Math.PI * r) / 2, total = 2 * (sw + sh) + 4 * arc;
  const n = Math.max(40, Math.round(total / step)), pts = [];
  const at = (s) => {
    if (s < sw) return [x + r + s, y]; s -= sw;
    if (s < arc) { const a = -Math.PI / 2 + s / r; return [x + w - r + Math.cos(a) * r, y + r + Math.sin(a) * r]; } s -= arc;
    if (s < sh) return [x + w, y + r + s]; s -= sh;
    if (s < arc) { const a = s / r; return [x + w - r + Math.cos(a) * r, y + h - r + Math.sin(a) * r]; } s -= arc;
    if (s < sw) return [x + w - r - s, y + h]; s -= sw;
    if (s < arc) { const a = Math.PI / 2 + s / r; return [x + r + Math.cos(a) * r, y + h - r + Math.sin(a) * r]; } s -= arc;
    if (s < sh) return [x, y + h - r - s]; s -= sh;
    const a = Math.PI + s / r; return [x + r + Math.cos(a) * r, y + r + Math.sin(a) * r];
  };
  for (let i = 0; i < n; i++) { const s = (i / n) * total, q = at(s); pts.push({ x: q[0], y: q[1], s }); }
  return { pts, total };
}
// The outline is drawn as a function of the form beat (f, 0 to 1): the same f always draws the
// same frame. Its dots come from a generator seeded by the tool and the frame's size.
const POOF = { live: false, B: 16 };
function buildPoof(e) {
  const g = geo(e);
  const M = 56, W = g.exW, H = g.exH + M * 2;
  if (!W || !g.fw) return null;
  const rnd = mulberry32(hash32(e.tool + ':' + Math.round(g.fw) + 'x' + Math.round(g.fh)));
  const ox = g.mx, oy = g.my + M;
  const fx = g.fx, fy = g.fy + M, fw = g.fw, fh = g.fh;
  const small = fw < 480;
  // 1. the outline, drawn outward from the point nearest the call
  const per = perimeter(fx + 0.5, fy + 0.5, fw - 1, fh - 1, 15, small ? 6.6 : 7.4);
  let s0 = 0, bd = 1e12;
  for (const q of per.pts) { const d = (q.x - ox) ** 2 + (q.y - oy) ** 2; if (d < bd) { bd = d; s0 = q.s; } }
  const parts = per.pts.map((q) => {
    let d = Math.abs(q.s - s0); d = Math.min(d, per.total - d) / (per.total / 2);
    const ang = rnd() * TAU, rad = 3 + rnd() * (small ? 14 : 18);
    const bxOff = Math.cos(ang) * rad, byOff = Math.sin(ang) * rad * 0.7;
    const bx = ox + bxOff, by = oy + byOff;
    const dx = q.x - bx, dy = q.y - by, L = Math.hypot(dx, dy) || 1, bend = (rnd() - 0.5) * 0.4 * Math.min(L, 300);
    return { bxOff, byOff, tx: q.x, ty: q.y, cx: (bx + q.x) / 2 - (dy / L) * bend, cy: (by + q.y) / 2 + (dx / L) * bend,
      delay: 60 + d * 250, dur: 330 + rnd() * 80, gold: rnd() < 0.16, u: q.s / per.total };
  });
  // 2. a faint field of dots inside, lit by a front that spreads from the call
  const field = [], pitch = small ? 18 : 21;
  let far = 1;
  for (let y = fy + 16; y < fy + fh - 10; y += pitch) for (let x = fx + 16; x < fx + fw - 10; x += pitch) {
    const d = Math.hypot(x - ox, y - oy); far = Math.max(far, d);
    field.push({ x, y, d, gold: rnd() < 0.05 });
  }
  return { M, W, H, ox, oy, parts, field, far, dpr: Math.min(2, devicePixelRatio || 1) };
}
function poofCanvas(e) {
  if (!e.cv) {
    e.cv = document.createElement('canvas');
    e.cv.className = 'poof';
    e.cv.setAttribute('aria-hidden', 'true');
  }
  const p = e.pf;
  if (e.cv.dataset.size !== p.W + 'x' + p.H) {
    e.cv.dataset.size = p.W + 'x' + p.H;
    e.cv.style.cssText = `left:0;top:${-p.M}px;width:${p.W}px;height:${p.H}px`;
    e.cv.width = Math.round(p.W * p.dpr); e.cv.height = Math.round(p.H * p.dpr);
  }
  if (!e.cv.isConnected) e.ex.append(e.cv);
  return e.cv;
}
// f: where the form beat is. A panel not ready by the end of the outline keeps the whole outline
// with a quiet light travelling it (on the clock, the one thing here that is); one that turns up
// late fades the outline out on the clock as it fades in.
function drawPoof(e, f, ready, t) {
  const OUT = PACE.outlineMs, FADE = PACE.fadeMs;
  let T = f * (OUT + FADE), shown = OUT, holding = false, fade;
  if (!ready && f > 0 && T >= OUT) { T = OUT; shown = 0; holding = true; e.lateAt = 0; }
  if (ready && e.waited) fade = 1 - clamp((t - (e.lateAt || t)) / FADE);
  else fade = shown && T >= shown ? 1 - clamp((T - shown) / FADE) : 1;
  const visible = !RM && f > 0 && fade > 0 && (f < 1 || holding || fade < 1) && onScreen(e, 60);
  if (!visible) { if (e.cv?.isConnected) e.cv.remove(); return; }
  POOF.live = POOF.live || holding || fade < 1 && e.waited;
  const g = geo(e), key = [g.exW, g.exH, g.fx, g.fy, g.fw, g.fh, r1(g.mx), r1(g.my)].join();
  if (!e.pf || e.pf.key !== key) {
    e.pf = buildPoof(e);
    if (!e.pf) return;
    e.pf.key = key;
  }
  const p = e.pf, c = poofCanvas(e).getContext('2d');
  if (!c) return;
  const B = POOF.B;
  const fInk = Array.from({ length: B }, () => []), fGold = Array.from({ length: B }, () => []);
  const oInk = Array.from({ length: B }, () => []), oGold = Array.from({ length: B }, () => []);
  c.setTransform(p.dpr, 0, 0, p.dpr, 0, 0);
  c.clearRect(0, 0, p.W, p.H);
  // field
  const front = clamp((T - 150) / 520) * p.far * 1.08;
  for (const q of p.field) {
    const k = clamp((front - q.d) / 70);
    if (k <= 0) continue;
    const dd = front - q.d - 30, flash = Math.exp(-(dd * dd) / 900);
    const a = (0.1 + 0.32 * flash) * k * fade;
    if (a < 0.01) continue;
    (q.gold || flash > 0.7 ? fGold : fInk)[Math.min(B - 1, (a * B) | 0)].push(q.x - 0.8, q.y - 0.8);
  }
  for (let pass = 0; pass < 2; pass++) {
    const buckets = pass ? fGold : fInk;
    c.fillStyle = pass ? GOLD : INK;
    for (let b = 0; b < B; b++) {
      const arr = buckets[b];
      if (!arr.length) continue;
      c.globalAlpha = (b + 0.5) / B;
      for (let j = 0; j < arr.length; j += 2) c.fillRect(arr[j], arr[j + 1], 1.6, 1.6);
    }
  }
  // outline
  const puff = eOut(clamp(T / 150)), t60 = 0.8 * clamp(T / 60);
  const holdU = holding ? ((t / 1400) % 1) : 0;
  for (const q of p.parts) {
    const bx = p.ox + q.bxOff * puff, by = p.oy + q.byOff * puff;
    const k = clamp((T - q.delay) / q.dur);
    let x, y, r, a, gold;
    if (k <= 0) { x = bx; y = by; r = 1.2; a = t60; gold = q.gold; }
    else {
      const ee = eInOut(k), ie = 1 - ee;
      x = ie * ie * bx + 2 * ie * ee * q.cx + ee * ee * q.tx;
      y = ie * ie * by + 2 * ie * ee * q.cy + ee * ee * q.ty;
      r = lerp(1.3, 1.05, ee); a = lerp(0.95, 0.72, ee); gold = k < 0.85 ? q.gold : false;
    }
    if (holding) { // still opening the panel: a quiet light travels the outline
      const du = Math.min(Math.abs(q.u - holdU), 1 - Math.abs(q.u - holdU));
      const gl = Math.exp(-(du * du) / 0.0016);
      a = Math.min(1, a + 0.3 * gl); gold = gl > 0.5;
    }
    a *= fade;
    if (a < 0.01) continue;
    (gold ? oGold : oInk)[Math.min(B - 1, (a * B) | 0)].push(x, y, r);
  }
  for (let pass = 0; pass < 2; pass++) {
    const buckets = pass ? oGold : oInk;
    c.fillStyle = pass ? GOLD : INK;
    for (let b = 0; b < B; b++) {
      const arr = buckets[b];
      if (!arr.length) continue;
      c.globalAlpha = (b + 0.5) / B;
      c.beginPath();
      for (let j = 0; j < arr.length; j += 3) { const x = arr[j], y = arr[j + 1], r = arr[j + 2]; c.moveTo(x + r, y); c.arc(x, y, r, 0, TAU); }
      c.fill();
    }
  }
  c.globalAlpha = 1;
}

/* ------------------------------------------------------------------ */
/* the honest handoff: in a real chat an attachment goes to the chat   */
/* provider, never to the panel. You choose the file in the panel, so   */
/* here the chip travels into the panel's own Choose button.            */
/* ------------------------------------------------------------------ */
const gated = () => { const c = navigator.connection; return !!(c && (c.saveData || /(^|-)2g$/.test(c.effectiveType || ''))); };
function chooseButton(e) {
  try {
    const doc = e.app?.doc();
    const scope = doc?.querySelector(`main[data-panel="${e.tool}"]:not([hidden])`) || doc?.body;
    return [...(scope?.querySelectorAll('button') || [])].find((b) => /^choose\b/i.test((b.getAttribute('aria-label') || b.textContent || '').trim()) && b.getClientRects().length) || null;
  } catch { return null; }
}
// Where the Choose button is, inside the exchange. Read once the panel is ready and never again
// once the panel has its file: Choose is gone then, and the way back must be the way there.
function findChoose(e) {
  if (e.gave || !e.iframe) return;
  const btn = chooseButton(e);
  if (!btn) return;
  const b = btn.getBoundingClientRect();
  if (!b.width) return;
  const fr = offsetIn(e.frame, e.ex);
  e.flyTo = { x: fr.x + e.iframe.offsetLeft + b.left + b.width / 2, y: fr.y + e.iframe.offsetTop + b.top + b.height / 2 };
}
// h: where the hand beat is. The chip leaves the message, arcs into Choose and shrinks into it,
// and a ring opens where it lands; scrolling back flies it back to the message. Once the panel
// has its file Choose is gone, so from then on, both ways, the chip goes into the panel's top
// edge with no ring. A pass through the beat keeps the target it started with.
function drawHandoff(e, h, pin) {
  const g = geo(e);
  if (h <= 0 || h >= 1 || !e.handTo) e.handTo = e.filed ? 'edge' : 'choose';
  const edge = e.handTo === 'edge';
  const fly = h > 0 && h < PACE.handLand && pin >= 1 && g.chip;
  const ring = !edge && h >= PACE.handLand * 0.92 && h < 1 && pin >= 1 && g.chip;
  if (!fly && !ring) {
    if (e.fly) setStyle(e.fly, 'visibility', 'hidden');
    if (e.ring) setStyle(e.ring, 'visibility', 'hidden');
    return;
  }
  const to = edge ? { x: e.flyTo ? e.flyTo.x : g.fx + g.fw / 2, y: g.fy + 22 } : e.flyTo || { x: g.fx + g.fw / 2, y: g.fy + Math.min(140, g.fh / 3) };
  const c = g.chip, dx = to.x - (c.x + c.w / 2), dy = to.y - (c.y + c.h / 2);
  if (fly) {
    if (!e.fly) {
      e.fly = document.createElement('span');
      e.fly.className = 'file handoff';
      e.fly.setAttribute('aria-hidden', 'true');
      cloneInner(e.chip, e.fly);
      e.ex.append(e.fly);
    }
    setStyle(e.fly, 'left', c.x + 'px'); setStyle(e.fly, 'top', c.y + 'px'); setStyle(e.fly, 'width', c.w + 'px');
    const k = eInOut(h / PACE.handLand);
    let x, y, s, o;
    if (k < 0.5) { const q = k / 0.5; x = dx * 0.5 * q; y = (dy * 0.42 - 28) * q; s = lerp(1, 0.94, q); o = 1; }
    else { const q = (k - 0.5) / 0.5; x = lerp(dx * 0.5, dx, q); y = lerp(dy * 0.42 - 28, dy, q); s = lerp(0.94, 0.5, q); o = 1 - q; }
    setStyle(e.fly, 'visibility', 'visible');
    setStyle(e.fly, 'opacity', String(r3(o)));
    setStyle(e.fly, 'transform', 'translate(' + r1(x) + 'px,' + r1(y) + 'px) scale(' + r3(s) + ')');
  } else if (e.fly) setStyle(e.fly, 'visibility', 'hidden');
  if (ring) {
    if (!e.ring) {
      e.ring = document.createElement('span');
      e.ring.className = 'land';
      e.ring.setAttribute('aria-hidden', 'true');
      e.ex.append(e.ring);
    }
    const q = eOut(clamp((h - PACE.handLand * 0.92) / (1 - PACE.handLand * 0.92)));
    setStyle(e.ring, 'left', r1(to.x) + 'px'); setStyle(e.ring, 'top', r1(to.y) + 'px');
    setStyle(e.ring, 'visibility', 'visible');
    setStyle(e.ring, 'opacity', String(r3(1 - q)));
    setStyle(e.ring, 'transform', 'scale(' + r3(lerp(0.6, 3.2, q)) + ')');
  } else if (e.ring) setStyle(e.ring, 'visibility', 'hidden');
}
// The visitor's own file, or the sample again from the message: a short flight on the clock.
function flyChip(e, chip = e.chip) {
  if (RM || !chip || !e.iframe || !chip.isConnected) return Promise.resolve();
  const er = e.ex.getBoundingClientRect(), sr = chip.getBoundingClientRect(), fr = e.frame.getBoundingClientRect();
  if (!sr.width || !fr.width) return Promise.resolve();
  let tx = fr.left + fr.width / 2, ty = fr.top + Math.min(140, fr.height / 3);
  const btn = chooseButton(e);
  if (btn) {
    const b = btn.getBoundingClientRect(), ir = e.iframe.getBoundingClientRect();
    if (b.width) { tx = ir.left + b.left + b.width / 2; ty = ir.top + b.top + b.height / 2; }
  }
  const el = document.createElement('span');
  el.className = 'file handoff';
  el.setAttribute('aria-hidden', 'true');
  cloneInner(chip, el);
  el.style.cssText = `left:${sr.left - er.left}px;top:${sr.top - er.top}px;width:${sr.width}px`;
  e.ex.append(el);
  const dx = tx - (sr.left + sr.width / 2), dy = ty - (sr.top + sr.height / 2);
  mark('handoff-fly', { tool: e.tool });
  const a = el.animate([
    { transform: 'translate(0,0) scale(1)', opacity: 1 },
    { transform: `translate(${dx * 0.5}px,${dy * 0.42 - 28}px) scale(.94)`, opacity: 1, offset: 0.5 },
    { transform: `translate(${dx}px,${dy}px) scale(.5)`, opacity: 0 },
  ], { duration: 760, easing: 'cubic-bezier(.45,0,.25,1)' });
  return a.finished.catch(() => {}).then(() => {
    el.remove();
    const ring = document.createElement('span');
    ring.className = 'land';
    ring.setAttribute('aria-hidden', 'true');
    ring.style.left = tx - er.left + 'px';
    ring.style.top = ty - er.top + 'px';
    e.ex.append(ring);
    ring.animate([{ transform: 'scale(.6)', opacity: 1 }, { transform: 'scale(3.2)', opacity: 0 }], { duration: 520, easing: 'cubic-bezier(.16,1,.3,1)' })
      .finished.catch(() => {}).then(() => ring.remove());
  });
}
/* Data saver or a 2G connection: nothing downloads until the visitor asks. */
function offerRun(e, file) {
  e.stL.replaceChildren();
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'run';
  b.textContent = 'Run it on ' + file.name;
  b.title = 'Runs in your browser. The first run downloads the model.';
  b.addEventListener('click', async () => {
    say(e, 'handoff', 'You choose it in the panel');
    const ok = await give(e, file).catch(gaveUp(e));
    if (ok) e.lastFile = file; else say(e, 'error', e.name + ' could not open ' + file.name);
  }, { once: true });
  e.status.removeAttribute('aria-hidden');
  e.stL.removeAttribute('aria-hidden');
  e.stL.append(b);
  e.status.dataset.state = 'gated';
  e.status.classList.add('on');
  offerSample(e);
}
// After the story's own run, the file in the message runs the sample again.
function offerSample(e) {
  if (!e.chip || e.chip.tagName === 'BUTTON' || e.visitor || !e.kind || e.kind === 'text') return;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'file';
  button.dataset.file = e.chip.dataset.file;
  button.append(...e.chip.childNodes);
  button.title = 'Try sample: ' + button.dataset.file;
  button.setAttribute('aria-label', button.dataset.file + ' · Try sample with ' + e.name);
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      const file = await sampleFile(e.tool);
      if (e.chip !== button) return;
      if (!e.app) await mount(e);
      await e.readyP;
      e.visitor = false;
      say(e, 'handoff', 'You choose it in the panel');
      await flyChip(e, button);
      const ok = await give(e, file).catch(gaveUp(e));
      if (ok) e.lastFile = file; else say(e, 'error', e.name + ' could not open ' + file.name);
    } catch (err) {
      reportError('network', err, { tool: e.tool });
      say(e, 'error', 'Sample unavailable. Try again or choose your own file.');
    } finally {
      button.disabled = false;
    }
  });
  e.chip.replaceWith(button);
  e.chip = button;
  G.dirty = true;
  kick();
}

/* ------------------------------------------------------------------ */
/* the drawer: drawer.js renders the finder inside the last reply      */
/* ------------------------------------------------------------------ */
// Loaded when the story nears the drawer, from the versioned bundle the page names
// (data-src and data-css on .drawer-mount), or from next to this module when it runs
// unbundled. If it fails, the moment shows its link to /tools.
const DRAWER_SRC = new URL(drawerEx.mountEl?.dataset.src || './drawer.js', import.meta.url).href;
const DRAWER_CSS = new URL(drawerEx.mountEl?.dataset.css || './drawer.css', import.meta.url).href;
let drawerP = null, drawerUi = null, drawerRunning = false, catalogP = null;
function loadDrawer() {
  if (!drawerP) {
    if (!document.querySelector('link[data-drawer-css]')) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = DRAWER_CSS;
      link.dataset.drawerCss = '';
      document.head.append(link);
    }
    drawerP = import(/* @vite-ignore */ DRAWER_SRC).catch((err) => {
      reportError('network', err);
      console.warn('The tool drawer did not load:', err && err.message);
      return null;
    });
  }
  return drawerP;
}
function catalog() {
  if (!catalogP) catalogP = loadDrawer().then((m) => (m?.loadCatalog ? m.loadCatalog() : [])).catch(() => []);
  return catalogP;
}
async function nameFor(id) {
  const list = await catalog();
  return list.find?.((t) => t.id === id)?.name || NAMES[id] || null;
}
function mountDrawer() {
  const e = drawerEx;
  if (e.mounting) return e.mounting;
  e.mounting = (async () => {
    const mod = await loadDrawer();
    if (!mod?.createDrawer) { drawerFailed(); return null; }
    try {
      drawerUi = mod.createDrawer(e.mountEl, { onOpen: (t) => story.openTool(t || {}), reducedMotion: RM });
      e.frame.classList.add('has-drawer');
      if (Array.isArray(mod.ASKS)) composer.asks = mod.ASKS.filter((a) => a && a.text && a.tool);
      // The outline goes around the finished list, so wait (briefly) for the catalog and the
      // finder's styles.
      await Promise.race([drawerUi.ready, sleep(3000)]);
      // Its styles and catalog arrive on their own clock: fit it again whenever it changes size.
      const box = $('.td-drawer', e.mountEl);
      if (box) new ResizeObserver(fitDrawer).observe(box);
      fitDrawer();
      e.ready = true;
      e.markReady();
      mark('ready', { tool: 'drawer' });
      G.dirty = true;
      kick();
      return drawerUi;
    } catch (err) {
      reportError('ui', err);
      console.warn('The tool drawer did not start:', err && err.message);
      drawerFailed();
      return null;
    }
  })();
  return e.mounting;
}
// While the visitor types in the drawer's search, the composer below holds still: two fields
// typing at once reads as the page typing over them. Its asks start again once they leave.
if (drawerEx?.mountEl) {
  drawerEx.mountEl.addEventListener('focusin', (ev) => {
    if (!ev.target.matches?.('input, textarea')) return;
    composer.quiet = true;
    if (composer.idling || composer.shown) { composer.stopIdle(); composer.shown = ''; composer.setText(''); }
  });
  drawerEx.mountEl.addEventListener('focusout', (ev) => {
    if (!ev.target.matches?.('input, textarea')) return;
    composer.quiet = false;
    kick();
  });
}
function drawerFailed() {
  const e = drawerEx;
  e.failed = true;
  e.frame.classList.add('failed');
  e.markReady();
  kick();
}

/* ------------------------------------------------------------------ */
/* the composer at the end: real asks open real tools                  */
/* ------------------------------------------------------------------ */
// One editing session (focus until blur or send) is one atelier.composer_edit, with lengths only.
let compEdit = null;
function endCompEdit() {
  if (!compEdit) return;
  const { before } = compEdit;
  compEdit = null;
  if (cIn.value !== before) control("atelier.composer_edit", editShape(before, cIn.value));
}
cIn.addEventListener('focus', () => {
  composer.stopIdle();
  compEl.classList.add('own');
  // A phone's keyboard scrolls the page to the field; the composer stays open under the hand.
  if (COMP.mode === 'open') PH.hold = { lo: drawerEx.c + drawerEx.len * drawerEx.beats.open, hi: Infinity };
  // The ask that was showing stays as the placeholder, never as the field's text: a tap places
  // the caret after focus, which drops any selection, so typing would land inside the ask.
  // Send with nothing typed still sends it.
  if (!cIn.value && composer.shown) {
    cIn.setAttribute('placeholder', composer.shown);
    cSend.setAttribute('aria-label', 'Send: ' + composer.shown);
  }
  compEdit = { before: cIn.value };
  kick();
});
cIn.addEventListener('blur', () => {
  endCompEdit();
  if (PH.hold && !PH.hold.e) letGo();
  if (cIn.value.trim()) return;
  cIn.setAttribute('placeholder', 'Ask for a tool');
  compEl.classList.remove('own');
  composer.setText('');
  COMP.mode = 'story';
  composer.key = null;
  kick();
});
compEl.addEventListener('submit', (ev) => {
  ev.preventDefault();
  if (!compEl.classList.contains('open')) return;
  endCompEdit();
  const text = ((compEl.classList.contains('own') && cIn.value.trim()) || composer.shown || '').trim();
  if (text) ask(text);
});
async function ask(text) {
  composer.stopIdle();
  const mod = await loadDrawer();
  let hit = null;
  const preset = composer.asks?.find((a) => a.text === text);
  if (preset) hit = { id: preset.tool, name: await nameFor(preset.tool) };
  else if (mod?.bestMatch) hit = await Promise.resolve(mod.bestMatch(text)).catch((err) => { reportError('ui', err); return null; });
  // on: a tool matched (tool: which). Only the length of the ask, never its words.
  control("atelier.composer_send", { on: !!hit?.id, chars: text.length, ...(hit?.id ? { tool: hit.id } : {}) });
  if (!hit?.id) {
    composerNote('No tool matched that. <a href="/tools">See all tools</a>');
    return;
  }
  cIn.value = '';
  cIn.setAttribute('placeholder', 'Ask for a tool');
  compEl.classList.remove('own');
  cIn.blur();
  await story.openTool({ id: hit.id, name: hit.name, say: text, typed: true });
}

/* ------------------------------------------------------------------ */
/* opening any tool from the drawer: a new exchange after the story    */
/* ------------------------------------------------------------------ */
function makeExchange({ id, name, say }) {
  const el = document.createElement('article');
  el.className = 'moment opened on';
  el.dataset.tool = id;
  el.setAttribute('aria-label', name + ', in chat');
  el.innerHTML = '<div class="ex"><div class="you"><span class="who">You</span><p class="bubble"></p></div><div class="ai">' +
    '<div class="ai-head"><span class="avatar" aria-hidden="true"><svg><use href="#i-ai"/></svg></span><span class="who">Your AI</span><span class="typing" aria-hidden="true"><i></i><i></i><i></i></span></div>' +
    '<div class="ai-line"><span class="call"><svg class="mark" aria-hidden="true"><use href="#tmark"/></svg><span class="td">ToolDrawer</span><span class="sep" aria-hidden="true">·</span><span class="tn"></span></span><span class="status"></span></div>' +
    '<div class="frame" style="--fh:360px"><div class="fallback"><span></span><a class="btn btn-ghost"></a></div></div></div></div>';
  $('.bubble', el).textContent = say;
  $('.tn', el).textContent = name;
  $('.fallback span', el).textContent = name + ' opens here.';
  const a = $('.fallback a', el);
  a.textContent = 'Open ' + name;
  a.href = '/tools';
  catalog().then((list) => { const t = list.find?.((x) => x.id === id); if (t?.path) a.href = t.path; });
  threadEl.append(el);
  const e = setupExchange(el, exchanges.length, { name, prompt: say, opened: true });
  exchanges.push(e);
  return e;
}
// An opened exchange plays its beats on the clock: ms in, a beat map of fractions out.
function clockBeats(e, { typed, file }) {
  const O = PACE.open;
  const seq = file ? ['tray', 'wait', 'type', 'pause', 'send', 'ai', 'call', 'gap', 'form'] : ['wait', 'type', 'pause', 'send', 'ai', 'call', 'gap', 'form'];
  const dur = { ...O, type: typed ? 0 : e.chars.length * (file ? O.fileTypeMs : O.typeMs), wait: typed ? 0 : O.wait, pause: typed ? 120 : O.pause };
  const { beats } = beatMap(seq, dur);
  return { beats, ms: seq.reduce((s, n) => s + (dur[n] || 0), 0) };
}
function tickOpened(t) {
  let running = false;
  for (const e of opened) {
    e.tp = e.t;
    // Scrolling back above it completes it at once.
    if (e.t < 1 && PH.cur < e.from - 0.25 * G.vh) e.t0 = -Infinity;
    e.t = clamp((t - e.t0) / e.ms);
    if (e.t < 1) running = true;
  }
  return running;
}
let openChain = Promise.resolve();
function openTool(opts = {}) {
  const job = openChain.then(() => openExchange(opts));
  openChain = job.catch(() => {});
  return job;
}
async function openExchange({ id, name, say, typed, file } = {}) {
  id = String(id || '').trim();
  if (!/^[a-z0-9-]{1,40}$/.test(id)) return null;
  // Only real tools: the catalog the site search uses (when it can be read) decides.
  const list = await catalog();
  if (Array.isArray(list) && list.length && !list.some((t) => t.id === id)) return null;
  name = name || (await nameFor(id)) || id;
  say = say || 'Open ' + name;
  noteIntent('open');
  const before = opened[opened.length - 1];
  const e = makeExchange({ id, name, say });
  if (file) { e.visitor = true; e.kind = ACCEPTS[id] || kindOf(file); swapChip(e, file); }
  const p = pos();
  // Its room starts after the story, room.open after the one before, or where the visitor is;
  // the track grows to hold it: openHold of room, then the tail.
  e.c = Math.max(G.storyEnd, p, before ? before.c + PACE.room.open * G.vh : 0);
  e.from = Math.max(Math.min(p, e.c), 0);
  e.len = PACE.room.openHold * G.vh;
  G.openEnd = Math.max(G.openEnd, e.c + (PACE.room.openHold + PACE.beat.tail) * G.vh);
  layoutChapters();
  const { beats, ms } = clockBeats(e, { typed, file });
  e.beats = beats; e.ms = ms; e.typed = !!typed; e.typeAt = typeSchedule(e.chars);
  e.t = 0; e.t0 = now(); e.shown = true;
  opened.push(e);
  G.dirty = true;
  mount(e);
  mark('open-tool', { id });
  // Asking from further up the thread: the page brings the new exchange into view, as a chat does.
  if (e.c > p + 2) {
    const far = e.c - p > 1.5 * G.vh;
    if (far) e.from = e.c;
    scrollTo({ top: Math.round(G.pinStart + e.c), behavior: far || RM ? 'auto' : 'smooth' });
  }
  kick();
  if (file) {
    await Promise.race([e.readyP, sleep(12000)]);
    while (e.t < 1) await sleep(60);
    if (e.app && !e.failed) await giveTo(e, file, { quiet: true });
  }
  return { id, name, el: e.el };
}

/* ------------------------------------------------------------------ */
/* a visitor's own file: from the composer, the page, or a panel       */
/* ------------------------------------------------------------------ */
// A file the visitor drops or chooses is their own action: it opens its tool after the story,
// on the clock, like a tool opened from the drawer.
function useFile(file) {
  const tool = toolFor(file);
  if (!tool) { dropNote('Choose a text, audio, video or image file.'); return; }
  const e = byTool[tool];
  if (e.failed) { dropNote(file.name + ' was not opened. ' + e.name + ' could not load here.'); return; }
  return openTool({ id: tool, name: e.name, say: e.prompt, file });
}
async function giveTo(e, file, { quiet = false } = {}) {
  if (e.failed) return false;
  if (!e.app) { await mount(e); await e.readyP; }
  if (!e.app) return false;
  e.visitor = true;
  if (!quiet) swapChip(e, file);
  if (e.kind !== 'text') {
    say(e, 'handoff', 'You choose it in the panel');
    await flyChip(e);
  }
  e.frame.classList.add('took');
  setTimeout(() => e.frame.classList.remove('took'), 900);
  const ok = await give(e, file).catch(gaveUp(e));
  if (ok) e.lastFile = file;
  else say(e, 'error', e.name + ' could not open that file');
  return ok;
}
// A file dropped on a panel that takes it goes into that panel; the story's own file stays in
// its message, so the story's frames stay the same.
function dropOnPanel(e, file, where) {
  const k = kindOf(file);
  if ((where || (k && k === e.kind)) && e.revealed) giveTo(e, file, { quiet: !!e.story });
  else useFile(file);
}
/* Dragging a file anywhere: every open panel and the composer can take it. */
let dragT = 0;
function dragging(on) {
  clearTimeout(dragT);
  if (on) { root.classList.add('dragging'); dragT = setTimeout(() => dragging(false), 420); }
  else { root.classList.remove('dragging'); $$('.catch.over').forEach((c) => c.classList.remove('over')); }
}
const hasFiles = (ev) => [...(ev.dataTransfer?.types || [])].includes('Files');
addEventListener('dragover', (ev) => { if (!hasFiles(ev)) return; ev.preventDefault(); ev.dataTransfer.dropEffect = 'copy'; dragging(true); });
addEventListener('drop', (ev) => {
  if (!hasFiles(ev)) return;
  ev.preventDefault();
  dragging(false);
  const file = ev.dataTransfer.files[0];
  if (!file) return;
  const target = ev.target.closest?.('.frame');
  const e = target && exchanges.find((x) => x.frame === target);
  if (e && e.revealed) dropOnPanel(e, file); else useFile(file);
});
addEventListener('dragend', () => dragging(false));
cFile.addEventListener('change', () => {
  const file = cFile.files[0];
  cFile.value = '';
  if (file) control("atelier.composer_file");
  if (file) useFile(file);
});

/* ------------------------------------------------------------------ */
/* the panels: one player at a time, quiet lamps, no scroll traps      */
/* ------------------------------------------------------------------ */
const watchedDocs = new WeakSet();
// Only the newest player keeps the audio channel. Leave other panels mounted
// so visitors can resume at their previous position.
function pauseOtherPanels(active) {
  for (const { iframe } of exchanges) {
    if (!iframe || iframe === active) continue;
    const doc = iframe.contentDocument;
    doc?.querySelectorAll('audio, video').forEach((media) => { if (!media.paused) media.pause(); });
    // Voice also uses detached audio and Web Audio. Its own control handles both.
    doc?.querySelector('#v-playBtn[aria-label="Pause"]')?.click();
  }
}
/* A result box in some panels has overscroll-behavior: contain. While that box has nothing
   to scroll, contain still stops wheel and touch scrolling from reaching the page, so the
   page would stop dead under the pointer. The host lets such boxes pass the scroll on until
   they really scroll. Nothing about the panel's look changes. */
function unTrap(doc) {
  const win = doc.defaultView;
  if (!win || !doc.body) return;
  const boxes = new Set();
  const check = (el) => {
    if (!el.isConnected) { boxes.delete(el); return; }
    const over = el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1;
    const want = over ? '' : 'auto';
    if (el.style.overscrollBehavior !== want) el.style.overscrollBehavior = want;
  };
  const ro = new win.ResizeObserver((entries) => {
    for (const en of entries) { const box = boxes.has(en.target) ? en.target : en.target.parentElement; if (boxes.has(box)) check(box); }
  });
  const consider = (el) => {
    if (boxes.has(el)) { check(el); return; }
    const cs = win.getComputedStyle(el);
    if (cs.overscrollBehaviorY === 'auto' && cs.overscrollBehaviorX === 'auto') return;
    if (!/auto|scroll/.test(cs.overflowY + ' ' + cs.overflowX)) return;
    boxes.add(el);
    ro.observe(el);
    for (const c of el.children) ro.observe(c);
    check(el);
  };
  const scan = (n) => { if (n.nodeType !== 1) return; consider(n); for (const el of n.querySelectorAll('*')) consider(el); };
  let pending = new Set(), t = 0;
  const mo = new win.MutationObserver((recs) => {
    for (const r of recs) {
      if (r.type === 'attributes') { pending.add(r.target); for (const b of boxes) if (b.contains(r.target)) pending.add(b); }
      else for (const n of r.addedNodes) if (n.nodeType === 1) pending.add(n);
    }
    if (!t) t = win.setTimeout(() => { t = 0; const list = pending; pending = new Set(); for (const n of list) if (n.isConnected) scan(n); }, 100);
  });
  mo.observe(doc.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'width', 'height'] });
  scan(doc.body);
}
function watchPanel(e, iframe) {
  const win = iframe.contentWindow;
  const doc = iframe.contentDocument;
  if (!win || !doc || watchedDocs.has(doc)) return;
  watchedDocs.add(doc);
  doc.addEventListener('play', (ev) => { if (ev.target.paused === false) pauseOtherPanels(iframe); }, true);
  new MutationObserver((records) => {
    if (records.some(({ target }) => target.matches('#v-playBtn[aria-label="Pause"]'))) pauseOtherPanels(iframe);
  }).observe(doc, { subtree: true, attributes: true, attributeFilter: ['aria-label'] });
  // The visitor is using this panel: the window holds still under their hand (holdStillMs).
  // A touch the browser takes for a scroll (pointercancel) was not a hand on the panel.
  // Only the visitor's own events count: the story's handoff fires input and change in the panel too.
  let before = 0;
  doc.addEventListener('pointerdown', (ev) => { if (!ev.isTrusted) return; before = e.touchedAt; e.touchedAt = now(); }, true);
  doc.addEventListener('pointercancel', () => { e.touchedAt = before; }, true);
  for (const type of ['pointerup', 'keydown', 'input', 'focusout']) doc.addEventListener(type, (ev) => { if (!ev.isTrusted) return; e.touchedAt = now(); kick(); }, true);
  doc.addEventListener('keydown', noteTab, true);
  // Focus that arrives from the keyboard brings this exchange into the window. While focus is in
  // a shown story panel, the playhead keeps it shown (see PH.hold) until a real scroll, without
  // moving from where it is now: a field in the panel before, still in view, holds the story too.
  doc.addEventListener('focusin', (ev) => {
    focusedIn = iframe;   // the page itself does not see focus go into a frame
    if (now() - e.touchedAt > 300) bringToView(e);
    if (e.story && e.panelIn >= 1 && inField(ev.target)) {
      const p = pos();
      PH.hold = { e, lo: Math.min(p, PH.cur, e.c + e.len * e.beats.done), hi: Math.max(p, PH.cur, e.c + e.len - 1) };
    }
  }, true);
  win.addEventListener('blur', () => { if (PH.hold?.e === e) letGo(); });
  // A scroll the visitor starts over the panel is theirs: the story follows it again.
  for (const type of ['touchstart', 'wheel']) doc.addEventListener(type, letGo, { passive: true, capture: true });
  // Stop perpetual idle repaints across the stacked panels. Keep busy pulses.
  const quietLamp = (lamp) => {
    for (const animation of lamp.getAnimations()) if (animation.animationName === 'breathe') animation.pause();
  };
  doc.querySelectorAll('.led').forEach(quietLamp);
  doc.addEventListener('animationstart', (ev) => {
    if (ev.animationName === 'breathe' && ev.target.matches('.led')) quietLamp(ev.target);
  });
  // Only to light up the drop targets; catchDrops (or the overlay) does the routing.
  win.addEventListener('dragover', (ev) => { if (hasFiles(ev)) dragging(true); }, true);
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', () => unTrap(doc), { once: true });
  else unTrap(doc);
}

/* ------------------------------------------------------------------ */
/* links into the story, the rail, the pips and keyboard focus         */
/* ------------------------------------------------------------------ */
// A link, a rail stop or a pip: the page goes at once to where that moment's panel is in and
// ready (its land beat). The moments before it complete at once; going down, the moment itself
// plays as a short fast-forward from its start; going up, or for keyboard focus, it is there.
function jumpTo(k, { instant = false } = {}) {
  const e = demo[k];
  if (!e) return;
  noteIntent('jump');
  mark('jump', { to: k });
  const to = landAt(e), from = PH.cur;
  scrollTo({ top: Math.round(G.pinStart + to), behavior: 'auto' });
  LIFE.jumpTarget = e;
  LIFE.k = zoneAt(to); LIFE.at = -1e9;
  PH.snap = true;
  PH.jv = 0;
  if (RM || instant || to < from) { PH.cur = to; PH.jump = null; }
  else { PH.cur = Math.max(from, e.c); PH.jump = { dir: 1 }; }
  // The target first, then the one after it, then the one before; on a phone only as many as
  // its budget holds (the panels left behind are parked to make room).
  mount(e);
  for (const j of [k + 1, k - 1]) if (demo[j]) mount(demo[j], { spare: true });
  kick();
}
function linkTo(ev) {
  const a = ev.target.closest?.('a.st, a[data-k]');
  if (!a || ev.defaultPrevented || ev.button > 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
  const k = +a.closest('[data-k]')?.dataset.k;
  if (!demo[k]) return;
  ev.preventDefault();
  control(ev.currentTarget === railEl ? "atelier.rail_stop" : "atelier.pip", { index: k });
  jumpTo(k);
}
railEl?.addEventListener('click', linkTo);
pipsEl?.addEventListener('click', linkTo);
// Tabbing onto a stop or a pip shows that moment complete, ready to use.
function focusStop(ev) {
  const a = ev.target.closest('a.st, a[data-k]');
  if (!a || !a.matches(':focus-visible')) return;
  const k = +(a.dataset.k ?? a.closest('[data-k]').dataset.k);
  if (zoneAt(pos()) !== k || demo[k].t < demo[k].beats.done) jumpTo(k, { instant: true });
  // The rail sits below the hero until the page has scrolled to it: the first stop's chapter
  // starts at the top, so bring the focused stop itself into view.
  const r = a.getBoundingClientRect();
  if (r.bottom > innerHeight - 8) scrollBy({ top: r.bottom - innerHeight + 24, behavior: 'auto' });
}
railEl?.addEventListener('focusin', focusStop);
pipsEl?.addEventListener('focusin', focusStop);
// Tabbing into an exchange brings it into the window, in the same task, so the focused control
// is already in view when the browser checks.
threadEl.addEventListener('focusin', (ev) => bringToView(exchanges.find((x) => x.el.contains(ev.target))));
function bringToView(e) {
  // A panel that can be seen already, wherever the story is, never moves the page.
  if (!e || onScreen(e)) return;
  if (e.story) { if (e.t > 0) jumpTo(e.k, { instant: true }); }
  else { scrollTo({ top: Math.round(G.pinStart + e.c + 2), behavior: 'auto' }); PH.cur = pos(); PH.snap = true; }
  frame(now());
}
// Tab reads on through the story. The moments past the playhead are inert, so Tab from the last
// control of a moment would leave the thread for the composer; instead it finishes that moment, or
// goes on to the next one, ready to use. Only the visitor's own Tab counts: focus put back by a
// script (the driver does) or a click below the chat is not them moving on.
const TAB = { at: -1e9, back: false };
function noteTab(ev) { if (ev.isTrusted && ev.key === 'Tab') { TAB.at = now(); TAB.back = ev.shiftKey; } }
document.addEventListener('keydown', noteTab, true);
let focusedIn = null;   // the element in the thread that had focus last
document.addEventListener('focusin', (ev) => {
  const from = focusedIn;
  focusedIn = threadEl.contains(ev.target) ? ev.target : null;
  if (focusedIn || !from || TAB.back || now() - TAB.at > 250) return;
  if (threadEl.compareDocumentPosition(ev.target) & Node.DOCUMENT_POSITION_FOLLOWING) tabOn(from);
}, true);
// A click on the page moves where Tab starts from, even on text that takes no focus: forget the
// thread's last focus so the next Tab goes on from there. A click in a panel sets it again.
document.addEventListener('pointerdown', () => { focusedIn = null; }, true);
const TABBABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), summary, iframe, [tabindex]:not([tabindex="-1"])';
function tabOn(from) {
  const m = demo.find((x) => x.el.contains(from));
  if (!m) return;
  for (const e of [m, demo[m.k + 1]]) {
    if (!e) return;
    if (e !== m || e.t < e.beats.done) { jumpTo(e.k, { instant: true }); frame(now()); }
    const next = [...e.el.querySelectorAll(TABBABLE)].find((n) => (e !== m || from.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING)
      && n.tabIndex >= 0 && !n.closest('[inert]') && n.getClientRects().length);
    if (next) { next.focus(); return; }
    // Its panel is not ready yet: the moment itself takes focus, and the next Tab goes on from it.
    if (e !== m) { e.el.tabIndex = -1; e.el.focus(); return; }
  }
}
const MOMENT_HASH = /^#(m-[a-z-]+|drawer)$/;
function fromHash() {
  const h = location.hash;
  if (!MOMENT_HASH.test(h)) return false;
  const a = anchors.find((x) => '#' + x.id === h);
  const k = a ? +a.dataset.k : -1;
  if (!demo[k]) return false;
  jumpTo(k, { instant: RM });
  return true;
}
addEventListener('hashchange', fromHash);

/* ------------------------------------------------------------------ */
/* a window that changes size keeps the same place in the same moment   */
/* ------------------------------------------------------------------ */
function onResize() {
  const vh = stableVh();
  if (root.clientWidth === G.w && vh === G.vh) return;   // a phone's bar or keyboard: nothing moves
  const z = zoneAt(PH.cur), e = demo[z], frac = e ? clamp((PH.cur - e.c) / e.len) : 0;
  const inStory = e && log.intent;
  measure();
  if (inStory) {
    const p = e.c + frac * e.len;
    scrollTo({ top: Math.round(G.pinStart + p), behavior: 'auto' });
    PH.cur = p; PH.jump = null; PH.snap = true;
  }
  kick();
}
addEventListener('resize', onResize, { passive: true });
document.fonts?.ready.then(() => { measure(); kick(); });

/* ------------------------------------------------------------------ */
/* start                                                               */
/* ------------------------------------------------------------------ */
measure();
refreshGeometry();
for (const e of demo) e.t = clamp((pos() - e.c) / e.len);
PH.cur = pos();
PH.snap = true;
frame(now());
const hero = demo[0];
function afterOpening() { mount(hero); }
if (!fromHash()) {
  if (root.dataset.opening === 'play') {
    // Fetch the hero panel during the opening so the opening stays smooth, then mount it.
    prefetchPanel(hero.tool).catch(() => {});
    const opening = new MutationObserver(() => {
      if (root.dataset.opening === 'play') return;
      opening.disconnect();
      afterOpening();
    });
    opening.observe(root, { attributes: true, attributeFilter: ['data-opening'] });
  } else afterOpening();
}

// For checking the story from the console or a test: window.tdStory.
const settled = () => PH.cur === pos() && !PH.jump && VIEW.bias === 0 && !G.dirty && !opened.some((o) => o.t < 1);
const story = {
  PACE, log, exchanges, openTool,
  goTo: (k, o) => jumpTo(k, o),
  state: () => {
    const p = pos();
    return {
      pos: Math.round(p), ph: Math.round(PH.cur * 10) / 10, settled: settled(), story: G.storyEnd, track: G.track, vh: G.vh,
      V: G.V0 - COMP.tray, view: Math.round(VIEW.off), shown: VIEW.e ? exchanges.indexOf(VIEW.e) : -1,
      frames: liveFrames().length, composer: { mode: COMP.mode, text: cTxt.textContent },
      // The rail as the scroll stands now: the chapter it is in and how far through it.
      rail: railAt(p),
      moments: exchanges.map((e) => ({
        k: exchanges.indexOf(e), tool: e.tool, t: Math.round(e.t * 1000) / 1000,
        state: e.t <= 0 ? 'idle' : e.t < (e.beats?.done ?? 1) ? 'seq' : 'done',
        c: Math.round(e.c), len: Math.round(e.len), beats: e.beats, mounted: !!e.iframe, revealed: e.revealed, gave: e.gave, panel: e.lastState,
      })),
    };
  },
  // Everything the visitor sees of the story, for checking that a position always shows the same
  // frame: for every moment, reached or not, what can be seen of it, and the rail as drawn.
  frame: () => {
    const box = (el) => { const r = el.getBoundingClientRect(); return [r1(r.left), r1(r.top), r1(r.width), r1(r.height)]; };
    const op = (el) => r3(+getComputedStyle(el).opacity);
    const shown = (el) => !!el && el.style.visibility === 'visible';
    return {
      started: chatEl.classList.contains('started'),
      composer: { text: cTxt.textContent, file: compEl.classList.contains('has-file'), ready: compEl.classList.contains('ready'), drop: compEl.classList.contains('drop'),
        tray: COMP.tray, chip: trayChip.classList.contains('on') ? box(trayChip) : null, card: card.hidden ? null : [box(card), op(card)], send: cSend.style.transform || 'none' },
      view: r1(VIEW.off),
      rail: { P: RAIL.P, fill: RAIL.fill, at: pipList ? pipList.style.getPropertyValue('--at') : null, past: stops.filter((li) => li.classList.contains('past')).length, on: stops.findIndex((li) => li.classList.contains('on')) },
      moments: demo.map((e) => {
        const you = op(e.you);
        return {
          t: r3(e.t), on: e.el.classList.contains('on'), you: you > 0 ? [you, box(e.you)] : 0,
          head: op(e.aiHead), line: op(e.aiLine), dots: e.ex.classList.contains('dots'), firing: e.call.classList.contains('firing'),
          fin: +(e.frame.style.getPropertyValue('--fin') || 0), in: +(e.frame.style.getPropertyValue('--in') || 0), iframe: e.iframe ? op(e.iframe) : 0,
          frame: e.panelIn > 0 || e.frame.classList.contains('formed') ? box(e.frame) : 0, poof: !!e.cv?.isConnected,
          fly: shown(e.fly) ? [e.fly.style.transform, +e.fly.style.opacity] : null, ring: shown(e.ring) ? [e.ring.style.transform, +e.ring.style.opacity] : null,
        };
      }),
    };
  },
};
window.tdStory = story;
/* ------------------------------------------------------------------ */
/* page chrome                                                         */
/* ------------------------------------------------------------------ */
const top = $('.top');
new IntersectionObserver(([e]) => top.classList.toggle('scrolled', !e.isIntersecting)).observe($('#topSentinel'));
const menuBtn = $('.menu-btn'), nav = $('#nav');
menuBtn.addEventListener('click', () => { const open = !nav.classList.contains('open'); control("atelier.menu", { on: open }); nav.classList.toggle('open', open); menuBtn.setAttribute('aria-expanded', open ? 'true' : 'false'); });
function closeMenu() {
  nav.classList.remove('open');
  menuBtn.setAttribute('aria-expanded', 'false');
}
nav.addEventListener('click', (e) => { if (e.target.closest('a,button')) closeMenu(); });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && nav.classList.contains('open')) {
    control("atelier.menu", { on: false });
    closeMenu();
    menuBtn.focus();
  }
});
// Lazy-load <td-add-to-ai> when approaching #add, clicking an Add link, targeting #add*, or idle.
const addSection = $('#add');
let addModuleP;
function loadAddToAi() {
  if (!addModuleP) {
    const src = addSection?.dataset.addSrc;
    addModuleP = src ? import(src).catch((err) => { reportError('network', err); addModuleP = null; }) : Promise.resolve();
  }
  return addModuleP;
}
if (addSection?.dataset.addSrc) {
  if (/^#add\b/.test(location.hash)) loadAddToAi();
  const addIO = new IntersectionObserver((entries) => {
    if (entries.some((e) => e.isIntersecting)) { addIO.disconnect(); loadAddToAi(); }
  }, { rootMargin: '900px 0px' });
  addIO.observe(addSection);
  document.addEventListener('click', (e) => {
    if (e.target.closest?.('a[href^="#add"]')) loadAddToAi();
  }, { passive: true });
  // Once the first panel has loaded (the story itself waits for a scroll), warm it while idle.
  Promise.race([heroGateP, demo[0].readyP]).then(() => {
    const warm = () => loadAddToAi();
    if ('requestIdleCallback' in window) requestIdleCallback(warm, { timeout: 3500 });
    else setTimeout(warm, 1800);
  });
}

// #add-chatgpt, #add-claude and #add-code target actions inside <td-add-to-ai>; the page brings the section into view.
function addFromHash() {
  if (/^#add\b/.test(location.hash)) loadAddToAi();
  if (!/^#add-(chatgpt|claude|code)$/.test(location.hash)) return;
  customElements.whenDefined('td-add-to-ai').then(() => requestAnimationFrame(() => $('#add').scrollIntoView({ block: 'start' })));
}
addEventListener('hashchange', addFromHash);
addFromHash();

/* ------------------------------------------------------------------ */
/* The footer uses the header's paths, sampled once per layout.          */
/* ------------------------------------------------------------------ */
(() => {
  const el = $('#peg'), canvas = $('#pegCanvas'), ctx = canvas.getContext('2d');
  const hint = $('.peg-hint'), mark = $('.brand .td-wordmark');
  if (!ctx || !mark) { el.hidden = hint.hidden = true; return; }
  let mask, ink, paths;
  let width = 0, height = 0, pitch = 1, dots = [], visible = false, near = false, dirty = true, frame = 0, timer = 0;
  let arrival = null, gleam = 0, hover = null, waves = [];
  const B = 20;
  const buckets = Array.from({ length: 3 }, () => Array.from({ length: B }, () => []));
  const PALETTE = [INK, '#c4b5fc', GOLD];
  function ensurePaths() {
    if (paths) return;
    mask = document.createElement('canvas');
    ink = mask.getContext('2d', { willReadFrequently: true });
    paths = $$('path', mark).map(path => ({
      shape: new Path2D(path.getAttribute('d')),
      handle: path.classList.contains('td-handle'),
      initial: !!path.closest('.initial'),
    }));
  }
  function layout() {
    if (!near) { dirty = true; return; }
    dirty = false;
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    if (!width || !height) return;
    ensurePaths();
    const dpr = Math.min(2, devicePixelRatio || 1);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const stacked = height > width * 0.4;
    const cols = stacked ? 96 : 168;
    pitch = width / cols;
    const rows = Math.floor(height / pitch);
    mask.width = cols * 4;
    mask.height = rows * 4;
    // On phones the two words share a left edge and the same letter size.
    const split = $('.spelling path:nth-child(4)', mark).getBBox().x;
    const scale = (cols - 2) * 4 / (stacked ? 1336 - split : 1336);
    const line = 170 * scale, gap = 12;
    const top = (mask.height - (stacked ? line * 2 + gap : line)) / 2;
    paths.forEach(({ shape, handle, initial }, index) => {
      const lower = stacked && index >= 5;
      ink.setTransform(scale, 0, 0, scale, 4 + (initial ? 84 : lower ? -split : 0) * scale,
        top + (lower ? line + gap : 0));
      ink.fillStyle = handle ? '#f00' : '#fff';
      ink.fill(shape);
    });
    const pixels = ink.getImageData(0, 0, mask.width, mask.height).data;
    dots = [];
    for (let row = 0; row < rows; row++) for (let col = 0; col < cols; col++) {
      let alpha = 0, gold = 0;
      for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
        const i = ((row * 4 + y) * mask.width + col * 4 + x) * 4;
        alpha += pixels[i + 3];
        gold += pixels[i] - pixels[i + 1];
      }
      if (alpha < 600) continue;
      const u = (col + 0.5) / cols;
      const py = (row + 0.5) * pitch;
      const size = Math.sqrt(alpha / 4080);
      const ph = ((col * 71 + row * 53) % 97) / 97;
      dots.push({
        x: u * width, y: py, u, yNorm: py / height, gold: gold > 850,
        tOff: u * 0.55 + ph * 0.17,
        sinP: Math.sin(ph * TAU) * 6 * pitch,
        scY: height * (0.5 + 0.34 * Math.sin(u * 9 + ph * 2)) - py,
        baseA: 0.98 - 0.46 * (py / height),
        rBase: pitch * size * 0.397,
        rLight: pitch * size * 0.076,
      });
    }
    wake();
  }

  function wake() {
    clearTimeout(timer);
    if (visible && !document.hidden && !frame) frame = requestAnimationFrame(draw);
  }
  function draw(now) {
    frame = 0;
    if (!visible || document.hidden || !width) return;
    if (arrival === null) { arrival = now; gleam = now + 5600; }
    const age = RM ? 2 : (now - arrival) / 1000;
    const sweep = (now - gleam) / 1800;
    const shining = !RM && sweep >= 0 && sweep < 1;
    waves = waves.filter(w => now - w.at < (RM ? 440 : 1550));
    ctx.clearRect(0, 0, width, height);

    // A fine, folded sound wave behind the lettering. Its resting frame is static.
    const motion = RM ? 0 : Math.min(age, 1.6) + (shining ? Math.sin(sweep * Math.PI) * 0.4 : 0);
    const active = waves.at(-1);
    const pulse = !RM && active ? Math.sin((now - active.at) / 1550 * Math.PI) : 0;
    const colCount = width / pitch;
    for (let j = 0; j < 14; j++) {
      const v = j / 13;
      const amp = 0.24 + pulse * 0.05;
      const p1 = v * 1.9 + motion;
      const p2 = -v * 2 + motion + pulse * 2;
      const r = pitch * (0.095 + 0.052 * Math.abs(2 * v - 1));
      ctx.fillStyle = j < 7 ? '#b4a3ff' : GOLD;
      ctx.globalAlpha = (0.13 + 0.26 * Math.abs(2 * v - 1)) * (1 + pulse);
      ctx.beginPath();
      for (let i = 0; i < colCount; i++) {
        const x = (i + 0.5) * pitch, u = x / width;
        const y = height * (0.5 + amp * Math.sin(7.8 * u + p1) + 0.12 * Math.cos(11 * u + p2));
        ctx.moveTo(x + r, y);
        ctx.arc(x, y, r, 0, TAU);
      }
      ctx.fill();
    }
    for (let c = 0; c < 3; c++) for (let b = 0; b < B; b++) buckets[c][b].length = 0;
    const sweepPos = sweep * 1.5 - 0.2;
    const hoverDen = pitch * pitch * 110;
    const waveDiv = pitch * 9;
    const hasHover = !!(hover && !RM);
    const wLen = waves.length;
    for (let di = 0; di < dots.length; di++) {
      const p = dots[di];
      const t = clamp((age - p.tOff) / 0.8);
      const inv = 1 - t;
      const scatter = inv * inv * inv;
      let x = p.x + p.sinP * scatter;
      let y = p.y + scatter * p.scY;
      let light = shining ? clamp(1 - Math.abs(p.u + p.yNorm * 0.1 - sweepPos) * 7) : 0;
      let heat = 0;
      if (hasHover) {
        const dx = x - hover.x, dy = y - hover.y;
        const d2 = dx * dx + dy * dy;
        if (d2 < hoverDen) {
          const s1 = 1 - d2 / hoverDen;
          const strength = s1 * s1;
          x += dx * 0.32 * strength;
          y += dy * 0.32 * strength;
          light += strength;
          heat = strength;
        }
      }
      for (let wi = 0; wi < wLen; wi++) {
        const wave = waves[wi];
        const dt = (now - wave.at) / 1550;
        if (RM) { light = 1; continue; }
        const dx = x - wave.x, dy = y - wave.y, dist = Math.hypot(dx, dy) || 1;
        const offset = (dist - dt * width * 1.25) / waveDiv;
        if (offset <= -2 || offset >= 2) continue;
        const force = Math.exp(-offset * offset) * (1 - dt);
        const push = pitch * 4.5 * force * Math.sin(offset * 2.7);
        x += (dx / dist) * push;
        y += (dy / dist) * push;
        const fh = force * 1.55;
        if (fh > heat) heat = fh;
        light += force * 2;
      }
      const a = clamp((p.baseA + 0.38 * light) * (1 - scatter));
      if (a < 0.01) continue;
      const radius = p.rBase + p.rLight * clamp(light);
      const ci = p.gold || heat > 0.45 ? 2 : heat > 0.18 ? 1 : 0;
      const bi = Math.min(B - 1, (a * B) | 0);
      buckets[ci][bi].push(x, y, radius);
    }
    for (let c = 0; c < 3; c++) {
      ctx.fillStyle = PALETTE[c];
      for (let b = 0; b < B; b++) {
        const arr = buckets[c][b];
        if (!arr.length) continue;
        ctx.globalAlpha = (b + 0.5) / B;
        ctx.beginPath();
        for (let j = 0; j < arr.length; j += 3) {
          const x = arr[j], y = arr[j + 1], r = arr[j + 2];
          ctx.moveTo(x + r, y);
          ctx.arc(x, y, r, 0, TAU);
        }
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
    if (sweep >= 1) gleam = now + 7600;
    if (RM && waves.length) timer = setTimeout(wake, 450);
    else if (age < 1.6 || waves.length || shining) wake();
    else if (!RM) timer = setTimeout(wake, Math.max(16, gleam - now));
  }

  function point(e) {
    const box = canvas.getBoundingClientRect();
    return { x: e.clientX - box.left, y: e.clientY - box.top };
  }
  function ripple(origin) {
    if (!width) { near = true; layout(); }
    waves = [...waves.slice(-2), { ...(origin || { x: width / 2, y: height / 2 }), at: performance.now() }];
    wake();
  }
  el.addEventListener('pointermove', e => {
    if (e.pointerType !== 'touch' && !RM) { hover = point(e); wake(); }
  });
  el.addEventListener('pointerleave', () => { hover = null; wake(); });
  // index: 0 the dots themselves, 1 the "Send a wave" button.
  el.addEventListener('click', e => { if (e.isTrusted) control("atelier.footer_wave", { index: 0 }); ripple(e.detail ? point(e) : undefined); });
  el.addEventListener('keydown', e => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    if (!e.repeat) { control("atelier.footer_wave", { index: 0 }); ripple(); }
  });
  hint.addEventListener('click', () => { control("atelier.footer_wave", { index: 1 }); ripple({ x: width * 0.94, y: height * 0.65 }); });
  new ResizeObserver(layout).observe(canvas);
  const nearIO = new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting) return;
    near = true;
    nearIO.disconnect();
    if (dirty || !dots.length) layout();
  }, { rootMargin: '400px 0px' });
  nearIO.observe(canvas);
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    if (visible) {
      if (!near) { near = true; nearIO.disconnect(); }
      if (dirty || !dots.length) layout();
      wake();
    } else clearTimeout(timer);
  }).observe(canvas);
  motionQuery.addEventListener('change', wake);
  document.addEventListener('visibilitychange', wake);
})();
