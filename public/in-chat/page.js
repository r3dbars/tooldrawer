// ToolDrawer In Chat, the story version.
// A chat window stays pinned while the page scrolls through one chapter per moment. Each
// moment drops a file into the composer, types the question, sends it, and the real
// ToolDrawer panel opens in the reply: mounted with bridge.js, driven the way a person
// would with driver.js. The panels run in same-origin frames. Nothing here intercepts
// wheel or touch: the page scroll moves the thread inside the window.
import { mountToolDrawer, prefetchPanel } from './bridge.js';
import { sampleFile, giveFile, toolForFile, watch, catchDrops } from './driver.js';

/* ------------------------------------------------------------------ */
/* Every timing of the story, in one place. Times in ms; scroll room   */
/* in viewport heights.                                                */
/* ------------------------------------------------------------------ */
export const PACE = {
  // when the first moment starts: the first sign of a scroll, or idleStartMs after the opening
  // while the composer can be seen. The drag and typing wait for the composer to be in view:
  // on a wide screen for up to seeMs, on a phone (where it starts below the hero) until it is.
  idleStartMs: 6000, intentPx: 4, seeMs: 2600,
  // 1-2. the file is carried in from outside the window and settles in the composer's tray
  dragMs: 1350, dropLightAt: 0.42, trayOpenAt: 0.5, settleMs: 300,
  // 3-4. a short pause, then the question types at a human pace (jitter is a fraction of typeMs)
  afterDropMs: 500, noFileMs: 420, typeMs: 56, typeJitter: 0.18, spaceExtra: 0.45,
  // 5. a beat, then send
  beforeSendMs: 480, sendPressMs: 120, sendMs: 460,
  // 6. Your AI types, then calls ToolDrawer
  aiDelayMs: 320, dotsMs: 950, callMs: 480, roomMs: 380,
  // 7-8. the poof draws the panel's outline, then the real panel fades in
  outlineMs: 720, fadeMs: 340,
  // the honest handoff: your file goes into the panel's own Choose button
  handoffDelayMs: 350, handoffMs: 760,
  // a tool opened from the drawer types its request faster: the visitor asked for it
  openTypeMs: 30,
  // the composer at the end cycles through real asks
  askStartMs: 1400, askTypeMs: 38, askHoldMs: 2600, askEraseMs: 14, askGapMs: 600,
  // the thread eases toward where the story wants it with this time constant; while the
  // visitor is using a panel it stays put (unless they scroll) for holdStillMs, but a panel
  // whose foot was in view keeps it in view as it grows
  followMs: 120, holdStillMs: 1200,
  // The hold. After a panel appears, the next moment waits for all of these:
  //  - the visitor has scrolled room.hold past where it appeared (plus room for a result or a tall panel);
  //  - it has been in view minHoldMs, resultHoldMs since its result, tailHoldMs since a tall
  //    panel's foot came into view, and it is not playing or (for up to busyMaxMs) working;
  //  - then the visitor scrolls room.after more. Scroll made before the time is up does not
  //    count, so a fling cannot use the hold up, and nothing moves on without a scroll.
  minHoldMs: 7500, resultHoldMs: 5000, tailHoldMs: 3000, busyMaxMs: 15000,
  // With reduced motion each moment appears complete as its chapter is reached; the hold's
  // time part is this, after the panel appears and after its result.
  rmHoldMs: 2500,
  // passing two or more chapters within this window completes the moments in between
  jumpWindowMs: 1000,
  // scroll room in viewport heights. A chapter: lead, then the sequence, then the hold.
  // A panel taller than the window adds panDelay + its overflow × panRatio + panTail.
  // A panel whose result arrives during the hold keeps it for afterResult more. A tool opened
  // from the drawer holds openHold, with no time part: the visitor asked for it.
  room: { lead: 0.22, seq: 1.4, hold: 2, after: 0.4, busy: 0.6, afterResult: 1, panDelay: 0.3, panRatio: 1.25, panTail: 0.6, tail: 0.4, open: 0.35, openHold: 1.25, rmSeq: 0, rmHold: 1 },
  // extra room per chapter for panels known to grow when their result arrives
  pan: { voice: 0, transcribe: 0.2, 'clean-audio': 0.3, cutout: 0.8, upscale: 0.8, drawer: 0.4 },
};

const root = document.documentElement;
const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const eOut = (t) => 1 - Math.pow(1 - t, 3);
const eInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const TAU = Math.PI * 2;
const INK = '#eeeef0', GOLD = '#efc95e';
const motionQuery = matchMedia('(prefers-reduced-motion: reduce)');
let RM = motionQuery.matches;
motionQuery.addEventListener('change', (e) => { RM = e.matches; layoutChapters(); kickView(); });
const now = () => performance.now();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fmtDur = (s) => { s = Math.round(s); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };

/* What happened when, for checking the pacing (window.tdStory.log). */
const log = { t0: now(), intent: null, events: [] };
function mark(type, data = {}) {
  if (log.events.length > 600) log.events.splice(0, 200);
  log.events.push({ t: Math.round(now()), type, ...data });
}

/* ------------------------------------------------------------------ */
/* the page's parts                                                    */
/* ------------------------------------------------------------------ */
const storyEl = $('#chat-story');
const stageEl = $('#stage'), chatEl = $('#chat'), viewEl = $('#view'), threadEl = $('#thread'), trackEl = $('#track');
const railEl = $('#rail'), stops = $$('.stop', railEl || document.createElement('div'));
const compEl = $('#composer'), trayChip = $('#trayChip'), cTxt = $('#cTxt'), cIn = $('#cIn'), cSend = $('#cSend'), cFile = $('#cFile'), cNote = $('#cNote');
// Each chapter's start in the scroll track carries its moment's address (#m-voice … #drawer),
// so a link or the browser's own scroll to it lands where that moment starts.
const anchors = $$('.chap[data-k]', trackEl);

const NAMES = { voice: 'Text to Speech', transcribe: 'Transcribe', 'clean-audio': 'Clean Audio', cutout: 'Cutout', upscale: 'Photo Upscaler', drawer: 'All tools' };
const ACCEPTS = { voice: 'text', transcribe: 'audio', 'clean-audio': 'audio', cutout: 'image', upscale: 'image' };

/* ------------------------------------------------------------------ */
/* exchanges: the six story moments, then tools opened from the drawer */
/* ------------------------------------------------------------------ */
const exchanges = [];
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
    state: 'idle', anchor: null, startPos: 0, revealPos: 0, revealedAt: 0, touchedAt: 0, c: 0, len: 0,
    iframe: null, app: null, mounting: null, failed: false, revealed: false, formed: false,
    gave: false, lastFile: null, visitor: false, lastState: 'idle', g: null,
    ...extra,
  };
  e.name = extra.name || NAMES[e.tool] || e.tool;
  e.kind = ACCEPTS[e.tool] || null;
  e.prompt = extra.prompt || e.bubble.textContent.trim();
  e.isDrawer = e.tool === 'drawer';
  newReady(e);
  e.frame.inert = true;
  el.inert = true;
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
/* a run: waits and animations a jump can fast-forward (take A's Run)  */
/* ------------------------------------------------------------------ */
class Run {
  constructor() { this.ff = false; this.t = new Set(); this.a = new Set(); this.res = new Set(); }
  wait(ms) {
    if (this.ff || RM || ms <= 0) return Promise.resolve();
    return new Promise((r) => {
      const id = setTimeout(() => { this.t.delete(id); this.res.delete(r); r(); }, ms);
      this.t.add(id);
      this.res.add(r);
    });
  }
  anim(el, kf, opt) {
    if (this.ff || RM) return Promise.resolve();
    const a = el.animate(kf, opt);
    this.a.add(a);
    return a.finished.catch(() => {}).then(() => { this.a.delete(a); });
  }
  fastForward() {
    if (this.ff) return;
    this.ff = true;
    this.t.forEach(clearTimeout); this.t.clear();
    this.a.forEach((a) => { try { a.finish(); } catch { /* already done */ } });
    this.res.forEach((r) => r()); this.res.clear();
  }
}

/* ------------------------------------------------------------------ */
/* geometry: where the window pins, and where each chapter sits        */
/* ------------------------------------------------------------------ */
// pos is the page scroll measured from where the window pins: 0 at the start of the story.
const G = { vh: innerHeight, pinTop: 0, pinStart: 0, trackAt: 0, V: 600, story: 0, openEnd: 0, dirty: true };
const PAD_B = 14, PAD_T = 12;
const pos = () => scrollY - G.pinStart;
const leadPx = (e) => (e.k && !e.opened ? PACE.room.lead * G.vh : 0);

function measure() {
  const oldVh = G.vh;
  G.vh = innerHeight;
  const cs = getComputedStyle(chatEl);
  G.pinTop = parseFloat(cs.top) || 0;
  const natural = stageEl.getBoundingClientRect().top + scrollY + (parseFloat(getComputedStyle(stageEl).paddingTop) || 0);
  G.pinStart = natural - G.pinTop;
  G.trackAt = natural + chatEl.offsetHeight;
  G.V = viewEl.clientHeight || G.V;
  // Keep each started moment at the same place in its chapter when the window changes size.
  if (oldVh && oldVh !== G.vh) {
    const s = G.vh / oldVh;
    for (const e of exchanges) { e.startPos *= s; e.revealPos *= s; e.c *= s; }
    G.openEnd *= s;
  }
  G.dirty = true;
  layoutChapters();
}

function topIn(el) {
  let y = 0;
  for (let n = el; n && n !== threadEl; n = n.offsetParent) y += n.offsetTop;
  return y;
}
function geo(e) {
  if (e.g && !G.dirty) return e.g;
  const top = topIn(e.el);
  const exTop = topIn(e.ex);
  const frameTop = topIn(e.frame);
  e.g = {
    top,
    youTop: topIn(e.you), youBottom: topIn(e.you) + e.you.offsetHeight,
    headBottom: topIn(e.aiHead) + e.aiHead.offsetHeight,
    callTop: topIn(e.aiLine), lineBottom: topIn(e.aiLine) + e.aiLine.offsetHeight,
    frameTop, frameBottom: frameTop + e.frame.offsetHeight,
    bottom: exTop + e.ex.offsetHeight,
  };
  return e.g;
}
function refreshGeometry() {
  if (!G.dirty) return;
  G.V = viewEl.clientHeight || G.V;
  for (const e of exchanges) e.g = null;
  G.dirty = false;
  for (const e of exchanges) if (e.el.classList.contains('on')) geo(e);
}
// The span a settled exchange pans through when it is taller than the window.
function panSpan(e) {
  const g = geo(e);
  const last = g.bottom + PAD_B - G.V;
  const first = Math.min(last, g.callTop - PAD_T);
  return { first, last, span: Math.max(0, last - first) };
}
const BUSY = /loading-model|working|handoff/;
const tall = (e) => e.state === 'done' && e.el.classList.contains('on') && panSpan(e).span > 2;
// When the time part of `e`'s hold is over (page clock, ms): Infinity while its panel plays,
// or while a tall panel's foot has not been in view yet.
function holdUntil(e) {
  let at = e.revealedAt + (RM ? PACE.rmHoldMs : PACE.minHoldMs);
  if (e.resultAt) at = Math.max(at, e.resultAt + (RM ? PACE.rmHoldMs : PACE.resultHoldMs));
  if (BUSY.test(e.lastState)) at = Math.max(at, e.busySince + PACE.busyMaxMs);
  if (tall(e) && !RM) at = Math.max(at, e.footSeenAt ? e.footSeenAt + PACE.tailHoldMs : Infinity);
  if (isPlaying(e)) at = Infinity;
  return at;
}
// Where the visitor was when the time part ended; null until then. The hold's last stretch of
// scroll counts from here. It closes again while the visitor plays or reruns the panel.
function holdOpen(e) {
  if (now() < holdUntil(e)) { e.openPos = null; return null; }
  if (e.openPos == null) {
    e.openPos = Math.max(pos(), e.revealPos);
    mark('hold-open', { k: e.k, tool: e.tool, pos: Math.round(e.openPos) });
  }
  return e.openPos;
}
// Where the next moment may start after `e`: a stretch of scroll after its panel appeared, and
// after its result arrived, plus the room to pan a tall panel top to bottom. For the story's
// moments, also room.after past where the visitor was once the hold's time was up.
function holdEnd(e) {
  const r = PACE.room, vh = G.vh;
  let end = e.revealPos + (RM ? r.rmHold : e.opened ? r.openHold : r.hold) * vh;
  if (e.resultPos != null) end = Math.max(end, e.resultPos + r.afterResult * vh);
  if (tall(e)) end = Math.max(end, panStart(e) + panSpan(e).span * r.panRatio + r.panTail * vh);
  if (BUSY.test(e.lastState)) end += r.busy * vh;
  if (e.story) {
    const open = holdOpen(e);
    if (open != null) end = Math.max(end, open + r.after * vh);
  }
  return end;
}
const panStart = (e) => Math.max(e.revealPos, e.resultPos ?? -Infinity) + PACE.room.panDelay * G.vh;
function roomFor(e) {
  const r = PACE.room;
  return G.vh * ((e.k ? r.lead : 0) + (RM ? r.rmSeq : r.seq) + (RM ? r.rmHold : r.hold) + (PACE.pan[e.tool] || 0) + (e.k === LAST ? r.tail : 0));
}
// Chapters that have not started yet follow the holds before them, so a moment always starts
// near the beginning of its chapter, whatever pace the visitor scrolls at.
function layoutChapters() {
  for (const e of demo) {
    e.len = roomFor(e);
    if (e.state !== 'idle') continue;
    const prev = demo[e.k - 1];
    let c = prev ? prev.c + prev.len : 0;
    if (prev && prev.state === 'done') c = Math.max(c, holdEnd(prev) - leadPx(e));
    else if (prev && prev.state === 'seq') c = Math.max(c, prev.startPos + prev.len - leadPx(prev));
    e.c = c;
  }
  const lastOpen = exchanges[exchanges.length - 1];
  if (lastOpen.opened && lastOpen.state === 'done') G.openEnd = Math.max(G.openEnd, holdEnd(lastOpen) + PACE.room.tail * G.vh);
  const story = Math.round(Math.max(drawerEx.c + drawerEx.len, G.openEnd));
  if (story !== G.story) {
    G.story = story;
    trackEl.style.height = story + 'px';
  }
  for (const a of anchors) {
    const e = demo[+a.dataset.k];
    if (!e) continue;
    const at = e.state === 'idle' ? e.c + leadPx(e) + 2 : e.state === 'done' ? e.revealPos : e.startPos;
    a.style.top = Math.round(G.pinStart + at - G.trackAt) + 'px';
  }
}

/* ------------------------------------------------------------------ */
/* the view: page scroll moves the thread inside the window            */
/* ------------------------------------------------------------------ */
const VIEW = { off: 0, raf: 0, last: 0, snap: false, cur: null };
function shownAt(p) {
  let cur = null;
  for (const e of exchanges) if (e.state !== 'idle' && e.startPos <= p + 1) cur = e;
  if (!cur) cur = exchanges.find((e) => e.state !== 'idle') || null;
  return cur;
}
function followTarget(e) {
  const g = geo(e);
  const at = { you: g.youBottom, head: g.headBottom, line: g.lineBottom, frame: g.bottom }[e.anchor];
  if (at == null) {
    const prev = exchanges[exchanges.indexOf(e) - 1];
    return prev && prev.state === 'done' ? panSpan(prev).last : VIEW.off;
  }
  const cap = (e.anchor === 'line' || e.anchor === 'frame' ? g.callTop : g.youTop) - PAD_T;
  return Math.min(at + PAD_B - G.V, cap);
}
function holdTarget(e, p) {
  const { first, last, span } = panSpan(e);
  if (span < 2) return last;
  const r = PACE.room, start = panStart(e);
  const next = exchanges[exchanges.indexOf(e) + 1];
  const avail = next && next.state !== 'idle' ? next.startPos - start - 0.15 * G.vh : Infinity;
  const range = Math.max(40, Math.min(span * r.panRatio, avail));
  return first + span * clamp((p - start) / range);
}
let scrolledAt = 0;
function viewTarget() {
  const p = pos();
  const cur = shownAt(p);
  VIEW.cur = cur;
  if (!cur) return 0;
  // A panel that changes size under the visitor's hand (an editor closing, a result opening)
  // must not slide away mid-click: the thread holds still until the hand is off it. But a
  // panel whose foot was in view when the hand arrived keeps its foot in view: one that grows
  // (the script editor opening) moves up by what it grew, so Play never slips under the composer.
  if (cur.state === 'done' && now() - cur.touchedAt < PACE.holdStillMs && now() - scrolledAt > 200) {
    clearTimeout(VIEW.still);
    VIEW.still = setTimeout(kickView, PACE.holdStillMs);
    const { last } = panSpan(cur);
    if (VIEW.stillFor !== cur || VIEW.stillAt !== cur.touchedAt) {
      if (VIEW.stillFor !== cur) VIEW.footIn = last - VIEW.off <= 2;
      VIEW.stillFor = cur;
      VIEW.stillAt = cur.touchedAt;
    }
    return VIEW.footIn ? Math.max(VIEW.off, last) : VIEW.off;
  }
  VIEW.stillFor = null;
  return cur.state === 'seq' ? followTarget(cur) : holdTarget(cur, p);
}
function kickView() { if (!VIEW.raf) VIEW.raf = requestAnimationFrame(stepView); }
function stepView(t = now()) {
  if (VIEW.raf) { cancelAnimationFrame(VIEW.raf); VIEW.raf = 0; }
  refreshGeometry();
  const target = viewTarget();
  const dt = VIEW.last ? Math.min(64, t - VIEW.last) : 16;
  VIEW.last = t;
  if (VIEW.snap || RM) { VIEW.off = target; VIEW.snap = false; }
  else VIEW.off += (target - VIEW.off) * (1 - Math.exp(-dt / PACE.followMs));
  if (Math.abs(target - VIEW.off) < 0.4) VIEW.off = target;
  threadEl.style.transform = 'translate3d(0,' + (-VIEW.off).toFixed(2) + 'px,0)';
  if (VIEW.cur?.story && VIEW.cur.state === 'done') noteFoot(VIEW.cur);
  updateRail();
  tendPanels();
  if (VIEW.off !== target) VIEW.raf = requestAnimationFrame(stepView);
  else VIEW.last = 0;
}
// When a tall panel's foot (its result and Save) first came into the window. It counts again
// after the panel grows.
function noteFoot(e) {
  const { last, span } = panSpan(e);
  if (span <= 2) return;
  const bottom = geo(e).bottom;
  if (e.footBottom == null || Math.abs(bottom - e.footBottom) > 8) { e.footBottom = bottom; e.footSeenAt = 0; }
  if (!e.footSeenAt && VIEW.off >= last - 4) {
    e.footSeenAt = now();
    mark('foot', { k: e.k, tool: e.tool });
    scheduleEvaluate();
  }
}
// Whether an exchange's panel can be seen in the window right now.
function onScreen(e, margin = 0) {
  if (!e.el.classList.contains('on')) return false;
  const g = geo(e);
  return g.frameBottom > VIEW.off - margin && g.frameTop < VIEW.off + G.V + margin;
}
function distance(e) {
  const g = geo(e);
  return g.bottom < VIEW.off ? VIEW.off - g.bottom : g.top > VIEW.off + G.V ? g.top - VIEW.off - G.V : 0;
}

new ResizeObserver(() => { G.dirty = true; kickView(); scheduleEvaluate(); }).observe(threadEl);
new ResizeObserver(() => { G.dirty = true; measure(); kickView(); }).observe(viewEl);
addEventListener('resize', () => { measure(); kickView(); }, { passive: true });

/* ------------------------------------------------------------------ */
/* the rail: where you are in the chat                                 */
/* ------------------------------------------------------------------ */
let railOn = -2;
function updateRail() {
  const cur = VIEW.cur;
  const on = !cur ? -1 : cur.opened ? LAST : cur.k;
  stops.forEach((li, i) => li.classList.toggle('seen', demo[i].state === 'done'));
  if (on === railOn) return;
  railOn = on;
  stops.forEach((li, i) => {
    li.classList.toggle('on', i === on);
    $('.st', li).setAttribute('aria-current', i === on ? 'step' : 'false');
  });
}

/* ------------------------------------------------------------------ */
/* mounting the real panels, at most MAX_FRAMES at a time              */
/* ------------------------------------------------------------------ */
const MAX_FRAMES = 5;
let heroGate;
const heroGateP = new Promise((r) => (heroGate = r));
setTimeout(() => heroGate(), 8000);

function liveFrames() { return exchanges.filter((e) => e.iframe); }
function isPlaying(e) {
  try {
    const doc = e.app?.doc();
    if (!doc) return false;
    if ([...doc.querySelectorAll('audio,video')].some((m) => !m.paused && !m.ended)) return true;
    return !!doc.querySelector('#v-playBtn[aria-label="Pause"]');
  } catch { return false; }
}
// Make room for `keep`: park the frames farthest from the view first. A panel that is
// playing, or the one the visitor is looking at, stays.
function budget(keep) {
  const live = liveFrames().filter((e) => e !== keep);
  let over = live.length + 1 - MAX_FRAMES;
  if (over <= 0) return;
  const far = live.filter((e) => e !== VIEW.cur && e.state !== 'seq' && !isPlaying(e)).sort((a, b) => distance(b) - distance(a));
  for (const e of far) { if (over-- <= 0) break; park(e); }
}
function park(e) {
  if (!e.iframe) return;
  mark('park', { tool: e.tool, k: exchanges.indexOf(e) });
  e.unwatch?.();
  e.unwatch = null;
  e.app?.destroy();
  e.iframe.remove();
  e.iframe = e.app = e.mounting = null;
  newReady(e);
  e.revealed = false;
  e.parked = true;
  e.frame.classList.remove('live', 'sized');
  e.frame.classList.add('parked');
  e.frame.inert = true;
  say(e, 'idle', '');
}
let tendT = 0, tendLate = 0;
// Remount parked panels that come back near the view; quiet the drawer's own typing when away.
// Calls closer together than 200 ms leave one trailing call, so the last view is always tended.
function tendPanels() {
  const t = now();
  if (!chatOnScreen) return;
  if (t - tendT < 200) {
    if (!tendLate) tendLate = setTimeout(() => { tendLate = 0; tendPanels(); }, 200 - (t - tendT) + 10);
    return;
  }
  clearTimeout(tendLate);
  tendLate = 0;
  tendT = t;
  for (const e of exchanges) {
    if (e.state !== 'done' || e.failed || !e.el.classList.contains('on')) continue;
    const near = distance(e) < G.V * 1.2;
    if (e.isDrawer) { if (near && !e.mounting) mountDrawer(); continue; }
    if (near && !e.iframe) mount(e);
    if (e.needsHandoff && e.app && onScreen(e)) startHandoff(e);
  }
  if (drawerUi) {
    const vis = onScreen(drawerEx) && chatOnScreen;
    if (vis !== drawerRunning) { drawerRunning = vis; try { vis ? drawerUi.start() : drawerUi.stop(); } catch (err) { console.warn(err); } }
  }
}
let chatOnScreen = true;
new IntersectionObserver(([en]) => { chatOnScreen = en.isIntersecting; tendT = 0; tendPanels(); if (!chatOnScreen) composer.stopIdle(); else if (compEl.classList.contains('open') && !compEl.classList.contains('own')) composer.idle(); }).observe(chatEl);

function mount(e) {
  if (e.isDrawer) return mountDrawer();
  if (e.mounting) return e.mounting;
  budget(e);
  const iframe = document.createElement('iframe');
  iframe.title = 'ToolDrawer ' + e.name;
  iframe.setAttribute('allow', 'autoplay; microphone; clipboard-write');
  e.frame.classList.remove('parked', 'failed');
  e.frame.prepend(iframe);
  e.iframe = iframe;
  if (e.story && e.kind && e.kind !== 'text' && !e.sampleP) {
    e.sampleP = sampleFile(e.tool).then((f) => { drawWave($('canvas.wv', e.chip), f); return f; }).catch(() => null);
  }
  e.mounting = (async () => {
    if (e.k !== 0 || !e.story) await Promise.race([heroGateP, demo[0].readyP]);
    if (e.iframe !== iframe) return null;
    try {
      const app = await mountToolDrawer(iframe, e.tool, {
        onReady() { if (e.iframe === iframe) { e.ready = true; e.markReady(); } },
        onSize(h) { if (e.iframe === iframe) { e.frame.style.setProperty('--fh', h + 'px'); G.dirty = true; kickView(); } },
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
      console.warn('ToolDrawer panel did not load:', e.tool, err && err.message);
      failed(e);
      return null;
    }
    mark('ready', { tool: e.tool, k: exchanges.indexOf(e) });
    // Drops that land inside the panel itself go through the same router as the page.
    catchDrops(e.app, (file, tool, where) => dropOnPanel(e, file, where));
    watchPanel(e, iframe);
    iframe.addEventListener('load', () => watchPanel(e, iframe));
    if (e.formed) reveal(e);
    return e.app;
  })();
  return e.mounting;
}
function failed(e) {
  e.failed = true;
  e.app?.destroy();
  e.app = null;
  e.iframe?.remove();
  e.iframe = null;
  e.frame.inert = false;
  e.frame.classList.add('failed', 'formed');
  e.el.dispatchEvent(new CustomEvent('demo-state', { bubbles: true, detail: 'failed' }));
  say(e, 'error', e.name + ' could not load here');
  e.markReady();
}

/* ------------------------------------------------------------------ */
/* narration next to the tool-call chip                                */
/* ------------------------------------------------------------------ */
const SPOKEN = { 'loading-model': 'downloading the model', working: 'working', done: 'done', playing: 'playing', handoff: 'you choose the file in the panel' };
function say(e, state, label, progress) {
  if (e.status.dataset.state !== state) e.stSr.textContent = state === 'idle' ? '' : e.name + ': ' + (state === 'error' ? label : SPOKEN[state] || label);
  if (BUSY.test(state) || state === 'playing') e.saved = null;
  if (BUSY.test(state) && !BUSY.test(e.lastState)) e.busySince = now();
  // A result that arrives while the story is on this exchange gets its own bit of scroll.
  if (!BUSY.test(state) && BUSY.test(e.lastState) && e.state === 'done' && e.resultPos == null) {
    e.resultPos = Math.max(e.revealPos, pos());
    e.resultAt = now();
    mark('result', { k: exchanges.indexOf(e), tool: e.tool, state, pos: Math.round(e.resultPos) });
    scheduleEvaluate();
  }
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
      if (s.state === 'done') mark('done', { tool: e.tool, k: exchanges.indexOf(e) });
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
    layoutChapters();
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
const cloneInner = (from, to) => { to.replaceChildren(...[...from.childNodes].map((n) => n.cloneNode(true))); };

/* ------------------------------------------------------------------ */
/* the composer: the file drops in, the question types, then sends     */
/* ------------------------------------------------------------------ */
const card = document.createElement('span');
card.className = 'file dragcard';
card.setAttribute('aria-hidden', 'true');
card.hidden = true;
document.body.append(card);
const CURSOR = '<svg class="cur" viewBox="0 0 17 22" aria-hidden="true"><path d="M1.5 1.5v16.2l4.1-3.9 2.7 6.3 3-1.3-2.7-6.2 5.7-.3z" fill="#fff" stroke="#0a0a0b" stroke-width="1.4" stroke-linejoin="round"/></svg>';
const wide = () => root.clientWidth > 1020;

const composer = {
  owner: null, timer: 0, idling: false, shown: '', asks: null,
  setText(s, caret) {
    cTxt.textContent = '';
    if (!s && !caret) {
      const ph = document.createElement('span');
      ph.className = 'ph';
      ph.textContent = compEl.classList.contains('open') ? 'Ask for a tool' : 'Message your AI';
      cTxt.append(ph);
      compEl.classList.remove('ready');
      return;
    }
    cTxt.append(document.createTextNode(s));
    if (caret) { const c = document.createElement('span'); c.className = 'caret'; cTxt.append(c); }
    compEl.classList.toggle('ready', !!s);
  },
  reset(text = '') {
    compEl.classList.add('no-t');
    compEl.classList.remove('has-file', 'drop', 'ready');
    trayChip.classList.remove('on');
    this.setText(text);
    void compEl.offsetWidth;
    compEl.classList.remove('no-t');
    card.hidden = true;
  },
  claim(run, keepText) {
    if (run.ff && this.owner && !this.owner.ff && this.owner !== run) return;
    this.stopIdle();
    this.owner = run;
    this.reset(keepText || '');
    if (keepText) this.setText(keepText, false);
  },
  putInTray(chip) {
    cloneInner(chip, trayChip);
    compEl.classList.add('has-file');
    trayChip.classList.add('on');
  },
  async dragIn(chip, run) {
    if (run.ff || RM || !chip) return;
    cloneInner(chip, trayChip);
    cloneInner(chip, card);
    $('canvas', card)?.remove();
    card.insertAdjacentHTML('beforeend', CURSOR);
    // Where the chip will sit once the tray has opened, relative to the composer.
    compEl.classList.add('no-t', 'has-file');
    trayChip.classList.add('on');
    const T0 = trayChip.getBoundingClientRect(), C0 = compEl.getBoundingClientRect();
    compEl.classList.remove('has-file');
    trayChip.classList.remove('on');
    void compEl.offsetWidth;
    compEl.classList.remove('no-t');
    const offX = T0.left - C0.left, offB = T0.top - C0.bottom;
    const ch = chatEl.getBoundingClientRect();
    card.hidden = false;
    const sx = wide() ? ch.left - T0.width - 40 : root.clientWidth + 12;
    const sy = wide() ? -300 : -240;
    const t0 = now();
    let lit = false, open = false;
    mark('drag-start', { k: run.k });
    await new Promise((resolve) => {
      const tick = () => {
        if (run.ff) { resolve(); return; }
        const u = clamp((now() - t0) / PACE.dragMs);
        const C = compEl.getBoundingClientRect();
        // The tray opens upward from the composer's fixed bottom edge; aim at where the chip lands.
        const ex = C.left + offX, ey = C.bottom + offB;
        const e = eInOut(u);
        const x = lerp(sx, ex, e), y = lerp(C.bottom + sy, ey, e) - Math.sin(Math.PI * u) * 46;
        const rot = lerp(-9, 0, e), sc = lerp(1.04, 1, e), op = clamp(u / 0.18);
        card.style.transform = 'translate(' + x.toFixed(1) + 'px,' + y.toFixed(1) + 'px) rotate(' + rot.toFixed(2) + 'deg) scale(' + sc.toFixed(3) + ')';
        card.style.opacity = op.toFixed(3);
        if (!lit && u >= PACE.dropLightAt) { lit = true; compEl.classList.add('drop'); }
        if (!open && u >= PACE.trayOpenAt) { open = true; compEl.classList.add('has-file'); }
        if (u >= 1) { resolve(); return; }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    mark('drag-end', { k: run.k });
    card.hidden = true;
    if (run.ff) return;
    compEl.classList.add('has-file');
    trayChip.classList.add('on');
    run.anim(trayChip, [{ transform: 'translateY(-5px) scale(1.03)' }, { transform: 'translateY(1px) scale(.995)', offset: 0.6 }, { transform: 'none' }], { duration: PACE.settleMs, easing: 'cubic-bezier(.2,.7,.2,1)' });
    await run.wait(PACE.settleMs);
    if (!run.ff) compEl.classList.remove('drop');
  },
  async type(text, run, ms) {
    if (run.ff || RM) return;
    mark('type-start', { k: run.k, chars: text.length });
    for (let i = 1; i <= text.length; i++) {
      this.setText(text.slice(0, i), true);
      const j = 1 + PACE.typeJitter * (Math.random() * 2 - 1);
      await run.wait(ms * j + (text[i - 1] === ' ' ? ms * PACE.spaceExtra : 0));
      if (run.ff) return;
    }
    mark('type-end', { k: run.k, chars: text.length });
  },
  async send(e, run) {
    // A run that completed at once never touches a composer another moment is using.
    const mine = this.owner === run;
    if (mine) this.setText(e.prompt, false);
    if (mine && !run.ff && !RM) {
      run.anim(cSend, [{ transform: 'scale(1)' }, { transform: 'scale(.86)' }, { transform: 'scale(1)' }], { duration: 200, easing: 'ease-out' });
      await run.wait(PACE.sendPressMs);
    }
    const from = cTxt.getBoundingClientRect();
    if (mine) this.reset();
    stage(e, 's1', 'you');
    VIEW.snap = true;
    G.dirty = true;
    stepView();
    mark('send', { k: e.k });
    if (run.ff || RM) return;
    const to = e.you.getBoundingClientRect();
    if (to.bottom < 0 || to.top > innerHeight) return;
    await run.anim(e.you, [
      { transform: 'translate(' + (from.right - to.right) + 'px,' + (from.bottom - to.bottom + 8) + 'px) scale(.95)', opacity: 0 },
      { transform: 'translate(' + (from.right - to.right) * 0.86 + 'px,' + (from.bottom - to.bottom) * 0.86 + 'px) scale(.97)', opacity: 1, offset: 0.16 },
      { transform: 'none', opacity: 1 },
    ], { duration: PACE.sendMs, easing: 'cubic-bezier(.2,.72,.16,1)' });
  },
  // The end of the story: the composer offers real asks, one at a time.
  idle() {
    if (RM || this.idling || !compEl.classList.contains('open') || compEl.classList.contains('own') || !chatOnScreen) return;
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
  },
};
// The story's hands work in the composer, so they wait until it can be seen. On a phone the
// composer starts below the hero, and a first small scroll can leave it there: the drag waits
// for the visitor to scroll it into view. On a wide screen it is always in view but for an
// odd moment, so the wait there is short.
const composerSeen = () => { const r = compEl.getBoundingClientRect(); return r.bottom <= innerHeight + 2 && r.top >= 0; };
function composerInView(run) {
  if (run.ff || RM || composerSeen()) return Promise.resolve();
  return new Promise((resolve) => {
    const t0 = now();
    const tick = () => (run.ff || composerSeen() || (wide() && now() - t0 > PACE.seeMs) ? resolve() : requestAnimationFrame(tick));
    requestAnimationFrame(tick);
  });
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

function form(e) {
  if (e.formed) return;
  e.formed = true;
  e.frame.classList.add('formed');
  e.readyP.then(() => reveal(e));
}
function reveal(e) {
  if (e.revealed || e.failed) return;
  if (!e.isDrawer && !e.app) return;
  e.revealed = true;
  e.frame.inert = false;
  e.frame.classList.add('formed', 'live');
  setTimeout(() => e.frame.classList.add('sized'), 400);
  mark('reveal', { tool: e.tool, k: exchanges.indexOf(e) });
  if (e.isDrawer) return;
  narrate(e);
  if (e.parked) {
    // Back from being parked: the panel takes the same file again, quietly.
    e.parked = false;
    if (e.lastFile) giveFile(e.app, e.lastFile).catch(() => false);
    return;
  }
  // The story's own file goes in once the panel can be seen; tendPanels picks it up otherwise.
  if (e.story && e.kind && e.kind !== 'text' && !e.gave && !e.visitor) {
    e.needsHandoff = true;
    if (chatOnScreen && onScreen(e)) startHandoff(e);
  }
}
function startHandoff(e) {
  if (!e.needsHandoff) return;
  e.needsHandoff = false;
  e.handoffP = handOff(e);
}

function poof(e, run) {
  return new Promise((resolve) => {
    const finishQuick = () => {
      form(e);
      resolve();
    };
    if (RM || run.ff) { finishQuick(); return; }
    const ex = e.ex, frame = e.frame, markEl = $('.mark', e.call);
    const er = ex.getBoundingClientRect(), fr = frame.getBoundingClientRect(), orr = markEl.getBoundingClientRect();
    if (!fr.width) { finishQuick(); return; }
    mark('poof', { k: exchanges.indexOf(e) });
    // The canvas spills above and below the exchange but never sideways: on phones a wider box would widen the page.
    const M = 56, W = er.width, H = er.height + M * 2;
    const cv = document.createElement('canvas');
    cv.className = 'poof';
    cv.setAttribute('aria-hidden', 'true');
    cv.style.cssText = `left:0;top:${-M}px;width:${W}px;height:${H}px`;
    const dpr = Math.min(2, devicePixelRatio || 1);
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    ex.append(cv);
    const c = cv.getContext('2d');
    if (!c) { cv.remove(); finishQuick(); return; }
    const ox = orr.left + orr.width / 2 - er.left, oy = orr.top + orr.height / 2 - er.top + M;
    const fx = fr.left - er.left, fy = fr.top - er.top + M, fw = fr.width, fh = fr.height;
    const small = fw < 480;
    // 1. the outline, drawn outward from the point nearest the call
    const per = perimeter(fx + 0.5, fy + 0.5, fw - 1, fh - 1, 15, small ? 6.6 : 7.4);
    let s0 = 0, bd = 1e12;
    for (const q of per.pts) { const d = (q.x - ox) ** 2 + (q.y - oy) ** 2; if (d < bd) { bd = d; s0 = q.s; } }
    const parts = per.pts.map((q) => {
      let d = Math.abs(q.s - s0); d = Math.min(d, per.total - d) / (per.total / 2);
      const ang = Math.random() * TAU, rad = 3 + Math.random() * (small ? 14 : 18);
      const bxOff = Math.cos(ang) * rad, byOff = Math.sin(ang) * rad * 0.7;
      const bx = ox + bxOff, by = oy + byOff;
      const dx = q.x - bx, dy = q.y - by, L = Math.hypot(dx, dy) || 1, bend = (Math.random() - 0.5) * 0.4 * Math.min(L, 300);
      return { bxOff, byOff, tx: q.x, ty: q.y, cx: (bx + q.x) / 2 - (dy / L) * bend, cy: (by + q.y) / 2 + (dx / L) * bend,
        delay: 60 + d * 250, dur: 330 + Math.random() * 80, gold: Math.random() < 0.16, u: q.s / per.total };
    });
    // 2. a faint field of dots inside, lit by a front that spreads from the call
    const field = [], pitch = small ? 18 : 21;
    let far = 1;
    for (let y = fy + 16; y < fy + fh - 10; y += pitch) for (let x = fx + 16; x < fx + fw - 10; x += pitch) {
      const d = Math.hypot(x - ox, y - oy); far = Math.max(far, d);
      field.push({ x, y, d, gold: Math.random() < 0.05 });
    }
    const B = 16;
    const fInk = Array.from({ length: B }, () => []);
    const fGold = Array.from({ length: B }, () => []);
    const oInk = Array.from({ length: B }, () => []);
    const oGold = Array.from({ length: B }, () => []);
    e.call.classList.add('firing');
    const t0 = now();
    let shownAt = 0;
    const OUTLINE = PACE.outlineMs, FADE = PACE.fadeMs;
    const done = () => {
      cv.remove();
      e.call.classList.remove('firing');
      resolve();
    };
    const draw = () => {
      if (run.ff) { done(); form(e); return; }
      const T = now() - t0;
      if (!shownAt && T >= OUTLINE && (e.ready || e.failed)) {
        shownAt = T;
        e.formed = true;
        if (e.failed) frame.classList.add('formed'); else reveal(e);
      }
      const fade = shownAt ? 1 - clamp((T - shownAt) / FADE) : 1;
      c.setTransform(dpr, 0, 0, dpr, 0, 0);
      c.clearRect(0, 0, W, H);
      for (let b = 0; b < B; b++) { fInk[b].length = fGold[b].length = oInk[b].length = oGold[b].length = 0; }
      // field
      const front = clamp((T - 150) / 520) * far * 1.08;
      for (let i = 0; i < field.length; i++) {
        const p = field[i];
        const k = clamp((front - p.d) / 70);
        if (k <= 0) continue;
        const dd = (front - p.d) - 30;
        const flash = Math.exp(-(dd * dd) / 900);
        const a = (0.1 + 0.32 * flash) * k * fade;
        if (a < 0.01) continue;
        const bi = Math.min(B - 1, (a * B) | 0);
        (p.gold || flash > 0.7 ? fGold : fInk)[bi].push(p.x - 0.8, p.y - 0.8);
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
      const puff = eOut(clamp(T / 150));
      const holding = !shownAt && T > OUTLINE + 40;
      const holdU = holding ? ((T - OUTLINE) / 1400) % 1 : 0;
      const t60 = 0.8 * clamp(T / 60);
      for (let i = 0; i < parts.length; i++) {
        const p = parts[i];
        const bx = ox + p.bxOff * puff, by = oy + p.byOff * puff;
        const q = clamp((T - p.delay) / p.dur);
        let x, y, r, a, gold;
        if (q <= 0) { x = bx; y = by; r = 1.2; a = t60; gold = p.gold; }
        else {
          const ee = eInOut(q), ie = 1 - ee;
          x = ie * ie * bx + 2 * ie * ee * p.cx + ee * ee * p.tx;
          y = ie * ie * by + 2 * ie * ee * p.cy + ee * ee * p.ty;
          r = lerp(1.3, 1.05, ee); a = lerp(0.95, 0.72, ee); gold = q < 0.85 ? p.gold : false;
        }
        if (holding) { // still opening the panel: a quiet light travels the outline
          const du = Math.min(Math.abs(p.u - holdU), 1 - Math.abs(p.u - holdU));
          const g = Math.exp(-(du * du) / 0.0016);
          a = Math.min(1, a + 0.3 * g); gold = g > 0.5;
        }
        a *= fade;
        if (a < 0.01) continue;
        const bi = Math.min(B - 1, (a * B) | 0);
        (gold ? oGold : oInk)[bi].push(x, y, r);
      }
      for (let pass = 0; pass < 2; pass++) {
        const buckets = pass ? oGold : oInk;
        c.fillStyle = pass ? GOLD : INK;
        for (let b = 0; b < B; b++) {
          const arr = buckets[b];
          if (!arr.length) continue;
          c.globalAlpha = (b + 0.5) / B;
          c.beginPath();
          for (let j = 0; j < arr.length; j += 3) {
            const x = arr[j], y = arr[j + 1], r = arr[j + 2];
            c.moveTo(x + r, y);
            c.arc(x, y, r, 0, TAU);
          }
          c.fill();
        }
      }
      c.globalAlpha = 1;
      if (shownAt && T - shownAt > FADE) { done(); return; }
      requestAnimationFrame(draw);
    };
    requestAnimationFrame(draw);
  });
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
function flyChip(e, chip = e.chip) {
  if (RM || !chip || !e.iframe) return Promise.resolve();
  const er = e.ex.getBoundingClientRect(), sr = chip.getBoundingClientRect(), fr = e.frame.getBoundingClientRect();
  if (!sr.width || !fr.width) return Promise.resolve();
  let tx = fr.left + fr.width / 2, ty = fr.top + Math.min(140, fr.height / 3);
  const btn = chooseButton(e);
  if (btn) {
    const b = btn.getBoundingClientRect(), ir = e.iframe.getBoundingClientRect();
    if (b.width) { tx = ir.left + b.left + b.width / 2; ty = ir.top + b.top + b.height / 2; }
  }
  const el = chip.cloneNode(true);
  el.className = 'file handoff';
  el.removeAttribute('id');
  el.setAttribute('aria-hidden', 'true');
  el.style.cssText = `left:${sr.left - er.left}px;top:${sr.top - er.top}px;width:${sr.width}px`;
  e.ex.append(el);
  const dx = tx - (sr.left + sr.width / 2), dy = ty - (sr.top + sr.height / 2);
  mark('handoff-fly', { tool: e.tool });
  const a = el.animate([
    { transform: 'translate(0,0) scale(1)', opacity: 1 },
    { transform: `translate(${dx * 0.5}px,${dy * 0.42 - 28}px) scale(.94)`, opacity: 1, offset: 0.5 },
    { transform: `translate(${dx}px,${dy}px) scale(.5)`, opacity: 0 },
  ], { duration: PACE.handoffMs, easing: 'cubic-bezier(.45,0,.25,1)' });
  return a.finished.catch(() => {}).then(() => {
    el.remove();
    // A small ring where the file lands, on the panel's own Choose button.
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
async function handOff(e) {
  if (e.gave || e.visitor) return;
  e.gave = true;
  const file = await (e.sampleP || sampleFile(e.tool).catch(() => null));
  if (!file || !e.app) { e.gave = false; return; }
  if (gated()) { offerRun(e, file); return; }
  const visible = onScreen(e) && chatOnScreen && !e.run?.ff;
  say(e, 'handoff', 'You choose it in the panel');
  if (visible && !RM) {
    await sleep(PACE.handoffDelayMs);
    await flyChip(e);
  }
  mark('give', { tool: e.tool });
  const ok = await giveFile(e.app, file).catch(() => false);
  if (ok) e.lastFile = file;
  else say(e, 'error', e.name + ' could not open ' + file.name);
  offerSample(e);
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
    const ok = await giveFile(e.app, file).catch(() => false);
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
      const ok = await giveFile(e.app, file).catch(() => false);
      if (ok) e.lastFile = file; else say(e, 'error', e.name + ' could not open ' + file.name);
    } catch {
      say(e, 'error', 'Sample unavailable. Try again or choose your own file.');
    } finally {
      button.disabled = false;
    }
  });
  e.chip.replaceWith(button);
  e.chip = button;
}

/* ------------------------------------------------------------------ */
/* one exchange: drop, type, send, reply, poof, panel                  */
/* ------------------------------------------------------------------ */
function showOn(e) {
  if (e.el.classList.contains('on')) return;
  e.el.inert = false;
  e.el.classList.add('on');
  G.dirty = true;
}
function stage(e, cls, anchor) {
  if (cls) e.ex.classList.add(cls);
  if (anchor) e.anchor = anchor;
  G.dirty = true;
  kickView();
}
function play(e, opts = {}) {
  if (e.state !== 'idle') return e.playing;
  e.state = 'seq';
  e.startPos = opts.startPos ?? Math.max(0, pos());
  const run = new Run();
  run.k = exchanges.indexOf(e);
  e.run = run;
  if (opts.instant || RM) { run.fastForward(); e.instant = true; }
  // The "scroll to start" cue stays until the chat really starts: on a phone the first moment
  // waits for its composer to come into view.
  if (run.ff || opts.typed || opts.file) chatEl.classList.add('started');
  showOn(e);
  // A moment that plays loads its panel now, and the next one's; one that completes at once
  // loads when it comes near the view.
  if (!run.ff || e.opened || opts.file) mount(e);
  if (!run.ff && e.story && demo[e.k + 1]) mount(demo[e.k + 1]);
  mark('start', { k: run.k, tool: e.tool, instant: run.ff, pos: Math.round(e.startPos) });
  layoutChapters();
  kickView();
  e.playing = (async () => {
    if (opts.file) { e.visitor = true; swapChip(e, opts.file); }
    if (opts.typed) composer.claim(run, e.prompt);
    else {
      composer.claim(run);
      await composerInView(run);
      chatEl.classList.add('started');
      if (e.chip && opts.file && !run.ff) composer.putInTray(e.chip);
      else if (e.chip) await composer.dragIn(e.chip, run);
      await run.wait(e.chip ? PACE.afterDropMs : PACE.noFileMs);
      await composer.type(e.prompt, run, opts.typeMs || PACE.typeMs);
      await run.wait(PACE.beforeSendMs);
    }
    await composer.send(e, run);
    await run.wait(PACE.aiDelayMs);
    stage(e, 's2', 'head');
    await run.wait(PACE.dotsMs);
    stage(e, 's3', 'line');
    if (e.story) e.el.dispatchEvent(new CustomEvent('demo-state', { bubbles: true, detail: 'shown' }));
    await run.wait(PACE.callMs);
    stage(e, 's4', 'frame');
    await run.wait(PACE.roomMs);
    if (e.isDrawer) await Promise.race([mountDrawer(), sleep(run.ff ? 0 : 4000)]);
    await poof(e, run);
    if (opts.file) {
      // The visitor's own file goes in as soon as the panel is ready, even when the moment
      // completed at once.
      await Promise.race([e.readyP, sleep(12000)]);
      if (e.app && !e.failed) await giveTo(e, opts.file, { quiet: true });
    }
    else if (e.handoffP && !run.ff) await e.handoffP;
    settle(e);
  })();
  return e.playing;
}
function settle(e) {
  if (e.state === 'done') return;
  e.state = 'done';
  e.ex.classList.add('s1', 's2', 's3', 's4');
  e.anchor = 'frame';
  form(e);
  e.revealPos = e.instant ? e.startPos : Math.max(e.startPos, pos());
  e.revealedAt = now();
  if (composer.owner === e.run) { composer.owner = null; composer.reset(); }
  mark('settle', { k: exchanges.indexOf(e), tool: e.tool, pos: Math.round(e.revealPos) });
  if (e.k === 0 && e.story) heroGate();
  if (e.isDrawer) openComposer();
  G.dirty = true;
  layoutChapters();
  kickView();
  scheduleEvaluate();
}

/* ------------------------------------------------------------------ */
/* the story: page scroll moves it forward one moment at a time        */
/* ------------------------------------------------------------------ */
let started = false, evalQueued = false, jumping = null, holdT = 0;
const hist = [];
function scheduleEvaluate() {
  if (evalQueued) return;
  evalQueued = true;
  requestAnimationFrame(() => { evalQueued = false; evaluate(); });
}
function chapterAt(p) { let k = 0; for (const e of demo) if (p >= e.c) k = e.k; return k; }
function latestStarted() { let k = -1; for (const e of demo) if (e.state !== 'idle') k = e.k; return k; }
function evaluate() {
  if (!started || jumping) return;
  layoutChapters();
  const p = pos(), t = now();
  const idx = chapterAt(p);
  hist.push([t, idx]);
  while (hist.length > 1 && t - hist[0][0] > PACE.jumpWindowMs) hist.shift();
  const latest = latestStarted();
  // Leaving the story below (a link to Add to your AI, say) leaves a complete thread behind.
  if (p > G.story + 40 && drawerEx.state !== 'done') { completeTo(LAST + 1, p); return; }
  const from = Math.min(...hist.map((h) => h[1]));
  if (idx >= latest + 2 && idx - from >= 2) { jumpTo(idx, p); return; }
  const next = demo[latest + 1];
  if (!next) return;
  const prev = demo[latest];
  clearTimeout(holdT);
  // Scrolling into the next chapter while this one still plays its sequence queues the next:
  // settle() looks again when it finishes.
  if (prev && prev.state !== 'done') return;
  // The hold's time is not up: nothing starts, however far the visitor has scrolled. Look
  // again when it should be (and now and then while the panel plays or waits for its foot).
  if (prev && holdOpen(prev) == null) {
    holdT = setTimeout(scheduleEvaluate, clamp(holdUntil(prev) - t + 20, 50, 1000));
    return;
  }
  if (p >= next.c + leadPx(next)) play(next, { startPos: p });
}
// The moments before `idx` complete at once, spread over their own chapters; `idx` plays.
function completeTo(idx, p, animateTarget = true) {
  let base = -Infinity;
  for (const e of demo) if (e.state !== 'idle' && e.k < idx) base = Math.max(base, e.startPos);
  for (let k = 0; k < Math.min(idx, demo.length); k++) {
    const e = demo[k];
    if (e.state === 'seq') { e.run.fastForward(); e.instant = true; continue; }
    if (e.state === 'done') continue;
    const sp = Math.min(Math.max(e.c + leadPx(e), base + 0.3 * G.vh), p - (idx - k) * 2);
    base = sp;
    play(e, { instant: true, startPos: sp });
  }
  if (animateTarget && demo[idx] && demo[idx].state === 'idle') play(demo[idx], { startPos: p });
}
function jumpTo(idx, p) {
  mark('jump', { to: idx });
  completeTo(idx, p);
  hist.length = 0;
}
function scrollToPos(p, smooth = true) {
  const top = Math.max(0, Math.round(G.pinStart + p));
  const end = () => {
    if (!jumping || jumping.top !== top) return;
    jumping = null;
    removeEventListener('scrollend', end);
    hist.length = 0;
    hist.push([now(), chapterAt(pos())]);
    scheduleEvaluate();
  };
  if (jumping) removeEventListener('scrollend', jumping.end);
  jumping = { top, end };
  addEventListener('scrollend', end);
  setTimeout(end, smooth && !RM ? 1600 : 200);
  scrollTo({ top, behavior: smooth && !RM ? 'smooth' : 'auto' });
}
// A rail stop, the All tools button or a link: go to that moment's chapter. Earlier moments
// complete at once; the moment itself plays unless `instant` (keyboard focus).
function goTo(k, { instant = false, smooth = true, file = null } = {}) {
  // Going to the first moment plays it from here, with the visitor's file if there is one.
  startStory('jump', k === 0);
  const e = demo[k];
  if (!e) return;
  if (e.state === 'idle') {
    const target = Math.max(e.c + leadPx(e) + 2, 0);
    completeTo(k, target, false);
    play(e, { startPos: target, instant, file });
    scrollToPos(target, smooth);
  } else {
    completeTo(k, e.startPos, false);
    scrollToPos(e.state === 'done' ? e.revealPos : e.startPos, smooth);
  }
}

/* ------------------------------------------------------------------ */
/* the first moment starts on the first sign of a scroll               */
/* ------------------------------------------------------------------ */
let idleT = 0;
const startY = scrollY;
function startStory(why, noPlay = false) {
  if (started) return;
  started = true;
  clearTimeout(idleT);
  log.intent = { t: Math.round(now()), why };
  mark('intent', { why });
  measure();
  hist.length = 0;
  hist.push([now(), 0]);
  if (demo[0].state === 'idle' && !noPlay) play(demo[0], { startPos: 0, instant: RM });
  scheduleEvaluate();
}
function intent(why) { if (!started) startStory(why); }
// With no scroll, the story starts by itself idleStartMs after the opening, counted only while
// the composer can be seen. On a phone it starts below the hero, so there the first scroll
// starts the story; a visitor who went straight to a section further down starts it when they
// scroll back.
let idleArmed = false, composerVisible = false;
function armIdle() {
  idleArmed = true;
  clearTimeout(idleT);
  if (!started && composerVisible) idleT = setTimeout(() => { if (composerVisible && chatOnScreen) intent('idle'); }, PACE.idleStartMs);
}
new IntersectionObserver(([en]) => {
  const vis = en.intersectionRatio > 0.95;
  if (vis === composerVisible) return;
  composerVisible = vis;
  if (idleArmed) armIdle();
}, { threshold: [0, 0.5, 0.96, 1] }).observe(compEl);
const inField = (t) => t?.closest?.('input,textarea,select,[contenteditable="true"],[role=textbox]');
addEventListener('wheel', (ev) => { if (ev.deltaY > 0) intent('wheel'); }, { passive: true });
addEventListener('touchmove', () => intent('touch'), { passive: true });
addEventListener('keydown', (ev) => {
  if (ev.defaultPrevented || inField(ev.target)) return;
  if ((ev.key === ' ' && !ev.shiftKey) || ev.key === 'PageDown' || ev.key === 'ArrowDown' || ev.key === 'End') intent('key');
});
addEventListener('scroll', () => {
  scrolledAt = now();
  if (!started && Math.abs(scrollY - startY) > PACE.intentPx) intent('scroll');
  kickView();
  scheduleEvaluate();
}, { passive: true });

/* ------------------------------------------------------------------ */
/* the drawer: drawer.js renders the finder inside the last reply      */
/* ------------------------------------------------------------------ */
// Loaded when the story nears the drawer, from the versioned bundle the page names
// (data-src and data-css on .drawer-mount), or from next to this module when it runs
// unbundled. If it fails, the moment shows its link to /tools.
const DRAWER_SRC = new URL(drawerEx.mountEl?.dataset.src || './drawer.js', import.meta.url).href;
const DRAWER_CSS = new URL(drawerEx.mountEl?.dataset.css || './drawer.css', import.meta.url).href;
let drawerP = null, drawerMod = null, drawerUi = null, drawerRunning = false, catalogP = null;
function loadDrawer() {
  if (!drawerP) {
    if (!document.querySelector('link[data-drawer-css]')) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = DRAWER_CSS;
      link.dataset.drawerCss = '';
      document.head.append(link);
    }
    drawerP = import(/* @vite-ignore */ DRAWER_SRC).then((m) => (drawerMod = m)).catch((err) => {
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
      // The poof draws the outline around the finished list, so wait (briefly) for the
      // catalog and the finder's styles.
      await Promise.race([drawerUi.ready, sleep(3000)]);
      e.ready = true;
      e.markReady();
      mark('ready', { tool: 'drawer' });
      G.dirty = true;
      kickView();
      return drawerUi;
    } catch (err) {
      console.warn('The tool drawer did not start:', err && err.message);
      drawerFailed();
      return null;
    }
  })();
  return e.mounting;
}
function drawerFailed() {
  const e = drawerEx;
  e.failed = true;
  e.frame.classList.add('failed', 'formed');
  e.frame.inert = false;
  e.markReady();
}

/* ------------------------------------------------------------------ */
/* the composer at the end: real asks open real tools                  */
/* ------------------------------------------------------------------ */
function openComposer() {
  if (compEl.classList.contains('open')) return;
  compEl.classList.add('open');
  cIn.disabled = false;
  cSend.disabled = false;
  cIn.setAttribute('placeholder', 'Ask for a tool');
  composer.reset();
  if (!composer.asks) loadDrawer().then((m) => { if (Array.isArray(m?.ASKS)) composer.asks = m.ASKS.filter((a) => a && a.text && a.tool); composer.idle(); });
  else composer.idle();
}
cIn.addEventListener('focus', () => {
  composer.stopIdle();
  compEl.classList.add('own');
  if (!cIn.value && composer.shown) { cIn.value = composer.shown; cIn.select(); }
});
cIn.addEventListener('blur', () => {
  if (cIn.value.trim()) return;
  compEl.classList.remove('own');
  composer.setText('');
  composer.idle();
});
compEl.addEventListener('submit', (ev) => {
  ev.preventDefault();
  if (!compEl.classList.contains('open')) return;
  const text = (compEl.classList.contains('own') ? cIn.value : composer.shown || '').trim();
  if (text) ask(text);
});
async function ask(text) {
  composer.stopIdle();
  const mod = await loadDrawer();
  let hit = null;
  const preset = composer.asks?.find((a) => a.text === text);
  if (preset) hit = { id: preset.tool, name: await nameFor(preset.tool) };
  else if (mod?.bestMatch) hit = await Promise.resolve(mod.bestMatch(text)).catch(() => null);
  if (!hit?.id) {
    composerNote('No tool matched that. <a href="/tools">See all tools</a>');
    return;
  }
  cIn.value = '';
  compEl.classList.remove('own');
  cIn.blur();
  await story.openTool({ id: hit.id, name: hit.name, say: text, typed: true });
}

/* ------------------------------------------------------------------ */
/* opening any tool from the drawer: a new exchange in the chat        */
/* ------------------------------------------------------------------ */
function makeExchange({ id, name, say }) {
  const el = document.createElement('article');
  el.className = 'moment opened';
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
async function completeStory() {
  startStory('open');
  if (drawerEx.state === 'done') return;
  completeTo(LAST, Math.max(pos(), drawerEx.c + leadPx(drawerEx)), false);
  if (drawerEx.state === 'idle') play(drawerEx, { instant: true, startPos: Math.max(pos(), drawerEx.c + leadPx(drawerEx)) });
  else drawerEx.run?.fastForward();
  await drawerEx.playing;
}
let openChain = Promise.resolve();
function openTool(opts = {}) {
  const job = openChain.then(() => doOpen(opts));
  openChain = job.catch(() => {});
  return job;
}
async function doOpen({ id, name, say, typed } = {}) {
  id = String(id || '').trim();
  if (!/^[a-z0-9-]{1,40}$/.test(id)) return null;
  // Only real tools: the catalog the site search uses (when it can be read) decides.
  const list = await catalog();
  if (Array.isArray(list) && list.length && !list.some((t) => t.id === id)) return null;
  name = name || (await nameFor(id)) || id;
  say = say || 'Open ' + name;
  await completeStory();
  const before = exchanges[exchanges.length - 1];
  const e = makeExchange({ id, name, say });
  const p = Math.max(0, pos());
  const sp = Math.max(p, before.startPos + PACE.room.open * G.vh);
  G.openEnd = Math.max(G.openEnd, sp + (PACE.room.openHold + PACE.room.tail + PACE.room.open) * G.vh);
  layoutChapters();
  // Asking from further up the thread: the page brings the new exchange into view, as a chat does.
  if (sp > p + 2) scrollToPos(sp, true);
  mark('open-tool', { id });
  await play(e, { startPos: sp, typed, typeMs: PACE.openTypeMs });
  return { id, name, el: e.el };
}

/* ------------------------------------------------------------------ */
/* a visitor's own file: from the composer, the page, or a panel       */
/* ------------------------------------------------------------------ */
async function useFile(file) {
  const tool = toolFor(file);
  if (!tool) { dropNote('Choose a text, audio, video or image file.'); return; }
  const e = byTool[tool];
  if (e.failed) { dropNote(file.name + ' was not opened. ' + e.name + ' could not load here.'); return; }
  if (e.state === 'idle') { goTo(e.k, { file }); return; }
  if (VIEW.cur !== e) scrollToPos(e.state === 'done' ? e.revealPos : e.startPos, true);
  await e.playing;
  await giveTo(e, file);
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
  const ok = await giveFile(e.app, file).catch(() => false);
  if (ok) e.lastFile = file;
  else say(e, 'error', e.name + ' could not open that file');
  return ok;
}
function dropOnPanel(e, file, where) {
  const k = kindOf(file);
  if (where || (k && k === e.kind)) { if (e.state === 'done') giveTo(e, file); else useFile(file); }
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
  // The visitor is using this panel: the story waits for a scroll before it moves on.
  for (const type of ['pointerdown', 'pointerup', 'keydown', 'input', 'focusout']) doc.addEventListener(type, () => { e.touchedAt = now(); }, true);
  // Focus that arrives from the keyboard brings this exchange into the window.
  doc.addEventListener('focusin', () => { if (now() - e.touchedAt > 300) bringToView(e); }, true);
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
/* the rail, links into the story, and keyboard focus                  */
/* ------------------------------------------------------------------ */
railEl?.addEventListener('click', (ev) => {
  const a = ev.target.closest('a.st');
  if (!a) return;
  ev.preventDefault();
  goTo(+a.closest('.stop').dataset.k);
});
// Tabbing onto a stop shows that moment complete, ready to use.
railEl?.addEventListener('focusin', (ev) => {
  const a = ev.target.closest('a.st');
  if (!a || !a.matches(':focus-visible')) return;
  const k = +a.closest('.stop').dataset.k;
  if (demo[k].state !== 'done' || VIEW.cur !== demo[k]) goTo(k, { instant: true, smooth: false });
  // The rail sits below the hero until the page has scrolled to it: the first stop's chapter
  // starts at the top, so bring the focused stop itself into view.
  const r = a.getBoundingClientRect();
  if (r.bottom > innerHeight - 8) scrollBy({ top: r.bottom - innerHeight + 24, behavior: 'instant' });
});
document.addEventListener('click', (ev) => {
  const a = ev.target.closest?.('a[data-chapter]');
  if (!a) return;
  ev.preventDefault();
  goTo(+a.dataset.chapter);
});
// Tabbing into an exchange brings it into the window.
// The page moves there at once and the thread follows in the same task, so the focused
// control is already in view when the browser checks.
threadEl.addEventListener('focusin', (ev) => bringToView(exchanges.find((x) => x.el.contains(ev.target))));
function bringToView(e) {
  if (!e || e.state === 'idle' || (VIEW.cur === e && onScreen(e))) return;
  scrollToPos(e.state === 'done' ? e.revealPos : e.startPos, false);
  VIEW.snap = true;
  G.dirty = true;
  stepView();
}
const MOMENT_HASH = /^#(m-[a-z-]+|drawer)$/;
function fromHash() {
  const h = location.hash;
  if (!MOMENT_HASH.test(h)) return false;
  const a = anchors.find((x) => '#' + x.id === h);
  const k = a ? +a.dataset.k : -1;
  if (!demo[k]) return false;
  goTo(k, { smooth: false, instant: RM });
  return true;
}
addEventListener('hashchange', fromHash);

/* ------------------------------------------------------------------ */
/* start                                                               */
/* ------------------------------------------------------------------ */
measure();
stepView();
const hero = demo[0];
function afterOpening() {
  mount(hero);
  if (RM) intent('reduced-motion');
  else armIdle();
}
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
  // Opened partway down (a reload or a link): the earlier moments are already there.
  if (Math.abs(scrollY - startY) > PACE.intentPx || pos() > G.vh * 0.5) intent('scroll');
}

// For checking the story from the console or a test: window.tdStory.
const story = {
  PACE, log, exchanges, openTool,
  goTo: (k, o) => goTo(k, o),
  start: () => intent('api'),
  state: () => ({
    pos: Math.round(pos()), story: G.story, vh: G.vh, V: G.V, view: Math.round(VIEW.off), shown: VIEW.cur ? exchanges.indexOf(VIEW.cur) : -1,
    frames: liveFrames().length,
    moments: exchanges.map((e) => ({ k: exchanges.indexOf(e), tool: e.tool, state: e.state, c: Math.round(e.c), startPos: Math.round(e.startPos), revealPos: Math.round(e.revealPos), openPos: e.openPos == null ? null : Math.round(e.openPos), mounted: !!e.iframe, revealed: e.revealed, panel: e.lastState })),
  }),
};
window.tdStory = story;
/* ------------------------------------------------------------------ */
/* page chrome                                                         */
/* ------------------------------------------------------------------ */
const top = $('.top');
new IntersectionObserver(([e]) => top.classList.toggle('scrolled', !e.isIntersecting)).observe($('#topSentinel'));
const menuBtn = $('.menu-btn'), nav = $('#nav');
menuBtn.addEventListener('click', () => { const open = !nav.classList.contains('open'); nav.classList.toggle('open', open); menuBtn.setAttribute('aria-expanded', open ? 'true' : 'false'); });
function closeMenu() {
  nav.classList.remove('open');
  menuBtn.setAttribute('aria-expanded', 'false');
}
nav.addEventListener('click', (e) => { if (e.target.closest('a,button')) closeMenu(); });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && nav.classList.contains('open')) {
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
    addModuleP = src ? import(src).catch(() => { addModuleP = null; }) : Promise.resolve();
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
  el.addEventListener('click', e => ripple(e.detail ? point(e) : undefined));
  el.addEventListener('keydown', e => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    if (!e.repeat) ripple();
  });
  hint.addEventListener('click', () => ripple({ x: width * 0.94, y: height * 0.65 }));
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
