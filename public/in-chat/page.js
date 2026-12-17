// ToolDrawer In Chat, live version.
// The chat moments mount the real ToolDrawer panels (bridge.js) and drive them the way
// a person would (driver.js). The panels run in same-origin frames.
import { mountToolDrawer, prefetchPanel } from './bridge.js';
import { sampleFile, giveFile, toolForFile, watch, catchDrops } from './driver.js';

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
motionQuery.addEventListener('change', (e) => { RM = e.matches; });
const params = new URLSearchParams(location.search);
/* ------------------------------------------------------------------ */
/* scrolling: each moment holds in the middle of the screen while it    */
/* plays (CSS sticky), then lets go. Nothing here ever moves the page   */
/* on its own. ?scroll=free turns the hold off, for comparison.         */
/* ------------------------------------------------------------------ */
const SCROLL = params.get('scroll') === 'free' ? 'free' : 'stage';
if (SCROLL === 'free') root.classList.add('free');

/* ------------------------------------------------------------------ */
/* moments                                                             */
/* ------------------------------------------------------------------ */
const NAMES = { voice: 'Text to Speech', transcribe: 'Transcribe', 'clean-audio': 'Clean Audio', cutout: 'Cutout', upscale: 'Photo Upscaler' };
const ACCEPTS = { voice: 'text', transcribe: 'audio', 'clean-audio': 'audio', cutout: 'image', upscale: 'image' };
const moments = $$('.moment').map((el, i) => {
  const ex = $('.ex', el);
  const chip = $('.you .file', ex);
  const status = $('.status', ex);
  // The visible label ticks with download progress; screen readers only hear when the state changes.
  status.innerHTML = '<i aria-hidden="true"></i><span class="st-l" aria-hidden="true"></span><span class="st-p" aria-hidden="true"></span><span class="sr" role="status"></span>';
  const m = {
    i, el, ex, tool: el.dataset.tool, hero: i === 0,
    you: $('.you', ex), ai: $('.ai', ex),
    rail: el.previousElementSibling?.matches('.rail') ? el.previousElementSibling : null,
    chip, call: $('.call', ex), status, stL: $('.st-l', status), stP: $('.st-p', status), stSr: $('.sr', status),
    frame: $('.frame', ex), iframe: null, app: null, ready: false,
    played: false, revealed: false, failed: false, _h: 0, _a: 0,
  };
  m.name = NAMES[m.tool];
  m.kind = ACCEPTS[m.tool];
  m.readyP = new Promise((r) => (m.markReady = r));
  m.frame.inert = true;

  return m;
});
const byTool = Object.fromEntries(moments.map((m) => [m.tool, m]));

/* Each moment's height drives its sticky centre; a ResizeObserver keeps it current, never a scroll handler. */
const targetMoment = new WeakMap();
const exRO = new ResizeObserver((entries) => {
  const dirty = new Set();
  for (const e of entries) {
    const m = targetMoment.get(e.target);
    if (m) dirty.add(m);
  }
  const reads = [];
  for (const m of dirty) reads.push([m, Math.ceil(m.ex.offsetHeight), m.ai.offsetTop]);
  for (const [m, h, a] of reads) {
    if (h !== m._h) {
      m._h = h;
      if (m.rail) m.rail.style.setProperty('--half', Math.ceil(h / 2) + 'px');
      m.ex.style.setProperty('--h', h + 'px');
    }
    if (a !== m._a) {
      m._a = a;
      m.ex.style.setProperty('--a', a + 'px');
    }
  }
});
moments.forEach((m) => {
  targetMoment.set(m.ex, m);
  targetMoment.set(m.you, m);
  exRO.observe(m.ex);
  exRO.observe(m.you);
});

/* ------------------------------------------------------------------ */
/* small helpers: waits that a newer moment can fast-forward           */
/* ------------------------------------------------------------------ */
function newRun(ff) { return { ff: !!ff, wakers: new Set() }; }
function fastForward(run) { if (!run || run.ff) return; run.ff = true; for (const w of run.wakers) w(); run.wakers.clear(); }
function wait(run, ms) {
  if (run.ff || RM || ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => { clearTimeout(t); run.wakers.delete(done); resolve(); };
    const t = setTimeout(done, ms);
    run.wakers.add(done);
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fmtDur = (s) => { s = Math.round(s); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };

/* ------------------------------------------------------------------ */
/* mounting the real panels                                            */
/* ------------------------------------------------------------------ */
let heroGate;
const heroGateP = new Promise((r) => (heroGate = r));
setTimeout(() => heroGate(), 2600);

function mount(m) {
  if (m.mounting) return m.mounting;
  m.mounting = (async () => {
    if (!m.hero) await heroGateP;
    const iframe = document.createElement('iframe');
    iframe.title = 'ToolDrawer ' + m.name;
    iframe.setAttribute('allow', 'autoplay; microphone; clipboard-write');
    m.frame.prepend(iframe);
    m.iframe = iframe;
    try {
      m.app = await mountToolDrawer(iframe, m.tool, {
        onReady() {
          m.ready = true;
          m.markReady();
        },
        onSize(h) {
          m.frame.style.setProperty('--fh', h + 'px');
        },
        onDownload(name) { say(m, 'done', 'Saved ' + name); },
      });
      // A script blocked after a successful HTML request never sends ui/initialized.
      await Promise.race([m.app.ready, sleep(12000)]);
      if (!m.ready) throw Error('Panel did not initialize');
    } catch (e) {
      console.warn('ToolDrawer panel did not load:', m.tool, e && e.message);
      m.failed = true;
      m.el.dispatchEvent(new CustomEvent('demo-state', {bubbles:true, detail:'failed'}));
      m.app?.destroy();
      m.app = null;
      iframe.remove();
      m.frame.inert = false;
      m.frame.classList.add('failed');
      m.markReady();
      return null;
    }
    // Drops that land inside the panel itself go through the same router as the page.
    catchDrops(m.app, (file) => dropOnPanel(m, file));
    watchPanel(iframe);
    iframe.addEventListener('load', () => watchPanel(iframe));
    return m.app;
  })();
  return m.mounting;
}

/* ------------------------------------------------------------------ */
/* narration next to the tool-call chip                                */
/* ------------------------------------------------------------------ */
const SPOKEN = { 'loading-model': 'downloading the model', working: 'working', done: 'done', playing: 'playing' };
function say(m, state, label, progress) {
  if (m.status.dataset.state !== state) m.stSr.textContent = state === 'idle' ? '' : m.name + ': ' + (state === 'error' ? label : SPOKEN[state] || label);
  if (!label && state === 'idle') { m.status.classList.remove('on'); m.status.dataset.state = 'idle'; return; }
  m.status.dataset.state = state;
  m.status.classList.add('on');
  if (m.stL.textContent !== label) { m.stL.textContent = label; m.status.title = label; }
  const pct = progress != null && !/%/.test(label) ? '· ' + Math.round(progress * 100) + '%' : '';
  if (m.stP.textContent !== pct) m.stP.textContent = pct;
}
async function narrate(m) {
  if (m.unwatch || !m.app) return;
  m.unwatch = watch(m.app, (s) => {
    if (m.lastSignal !== s.state) {
      m.lastSignal = s.state;
      if (m.played) m.el.dispatchEvent(new CustomEvent('demo-state', {bubbles:true, detail:s.state}));
    }
    const p = s.progress != null && s.progress > 1 ? s.progress / 100 : s.progress;
    let label = s.label || '';
    if (s.state === 'idle') label = '';
    else if (s.state === 'done') label = m.tool === 'voice' ? 'Ready to play' : 'Done';
    else if (s.state === 'playing') label = 'Playing';
    else if (s.state === 'working' && !label) label = 'Working…';
    else if (s.state === 'loading-model' && !label) label = 'Downloading the model…';
    say(m, s.state, label, s.state === 'loading-model' || s.state === 'working' ? p : null);
  });
}

/* ------------------------------------------------------------------ */
/* file drop feedback                                                  */
/* ------------------------------------------------------------------ */
const cNote = $('#dropNote');
let noteTimer;
function dropNote(text) {
  clearTimeout(noteTimer);
  cNote.textContent = text;
  noteTimer = setTimeout(() => { cNote.textContent = ''; }, 4200);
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

/* A chip for any file, in the same markup as the thread's. */
// driver.js decides audio and photo routing; plain text and Markdown go to Text to Speech.
const isText = (file) => /^text\/(plain|markdown)$/i.test(file.type || '') || (!file.type && /\.(txt|md)$/i.test(file.name || ''));
function toolFor(file) {
  return isText(file) ? 'voice' : toolForFile(file);
}
function kindOf(file) {
  const tool = toolFor(file);
  return tool ? ACCEPTS[tool] : null;
}
function chipFor(file) {
  const kind = kindOf(file);
  const el = document.createElement('span');
  el.className = 'file';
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
    img.onload = () => {
      small.textContent = 'Image · ' + img.naturalWidth + ' × ' + img.naturalHeight;
      URL.revokeObjectURL(url);
    };
    img.onerror = () => URL.revokeObjectURL(url);
    img.src = url;
    ico.append(img);
  } else {
    ico.innerHTML = '<svg aria-hidden="true"><use href="#' + (kind === 'audio' ? 'i-wave' : kind === 'text' ? 'i-doc' : 'i-doc') + '"/></svg>';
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

function reveal(m) {
  if (m.revealed) return;
  m.revealed = true;
  m.frame.inert = false;
  m.frame.classList.add('formed', 'live');
  setTimeout(() => m.frame.classList.add('sized'), 400);
  if (m.hero) heroGate();
  narrate(m);
  if (m.kind !== 'text' && !m.visitor) offerSample(m);
}

function poof(m, run) {
  return new Promise((resolve) => {
    const finishQuick = async () => {
      m.frame.classList.add('formed');
      await m.readyP;
      if (!m.failed) reveal(m);
      resolve();
    };
    if (RM || run.ff) { finishQuick(); return; }
    const ex = m.ex, frame = m.frame, mark = $('.mark', m.call);
    const er = ex.getBoundingClientRect(), fr = frame.getBoundingClientRect(), orr = mark.getBoundingClientRect();
    if (!fr.width) { finishQuick(); return; }
    // The canvas spills above and below the moment but never sideways: on phones a wider box would widen the page.
    const MX = 0, M = 56, W = er.width + MX * 2, H = er.height + M * 2;
    const cv = document.createElement('canvas');
    cv.className = 'poof';
    cv.setAttribute('aria-hidden', 'true');
    cv.style.cssText = `left:${-MX}px;top:${-M}px;width:${W}px;height:${H}px`;
    const dpr = Math.min(2, devicePixelRatio || 1);
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    ex.append(cv);
    const c = cv.getContext('2d');
    if (!c) { cv.remove(); finishQuick(); return; }
    const ox = orr.left + orr.width / 2 - er.left + MX, oy = orr.top + orr.height / 2 - er.top + M;
    const fx = fr.left - er.left + MX, fy = fr.top - er.top + M, fw = fr.width, fh = fr.height;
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
    m.call.classList.add('firing');
    const t0 = performance.now();
    let shownAt = 0;
    const OUTLINE = m.hero ? 620 : 720;
    const draw = (now) => {
      const T = now - t0;
      if (!shownAt && T >= OUTLINE && (m.ready || m.failed)) {
        shownAt = T;
        if (m.failed) frame.classList.add('formed'); else reveal(m);
      }
      const fade = shownAt ? 1 - clamp((T - shownAt) / 320) : 1;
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
          const e = eInOut(q), ie = 1 - e;
          x = ie * ie * bx + 2 * ie * e * p.cx + e * e * p.tx;
          y = ie * ie * by + 2 * ie * e * p.cy + e * e * p.ty;
          r = lerp(1.3, 1.05, e); a = lerp(0.95, 0.72, e); gold = q < 0.85 ? p.gold : false;
        }
        if (holding) { // still downloading the panel: a quiet light travels the outline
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
      if (shownAt && T - shownAt > 340) {
        cv.remove();
        m.call.classList.remove('firing');
        resolve();
        return;
      }
      requestAnimationFrame(draw);
    };
    requestAnimationFrame(draw);
  });
}

/* ------------------------------------------------------------------ */
/* Show the full question once, in the chat, then reveal the tool. */
let activeRun;
async function play(m, opts = {}) {
  if (m.played) return m.playing;
  m.played = true;
  m.playing = (async () => {
    const run = newRun(opts.instant);
    m.run = run;
    mount(m);
    // The hero has to be usable within about two seconds, so it moves briskly.
    const H = m.hero;
    if (opts.file) {
      // The visitor's own file takes the sample's place in the thread too.
      m.visitor = true;
      const mine = chipFor(opts.file);
      mine.dataset.file = opts.file.name;
      m.chip.replaceWith(mine);
      m.chip = mine;
    }
    fastForward(activeRun);
    activeRun = run;
    m.ex.classList.add('s1');
    await wait(run, H ? 140 : 180);
    m.ex.classList.add('s2');
    await wait(run, H ? 220 : 280);
    m.ex.classList.add('s3');
    m.el.dispatchEvent(new CustomEvent('demo-state', {bubbles:true, detail:'shown'}));
    await wait(run, H ? 40 : 60);
    await poof(m, run);
    if (opts.file && !m.failed) await giveTo(m, opts.file);
  })();
  return m.playing;
}

/* ------------------------------------------------------------------ */
/* a visitor's own file: from the page or a panel       */
/* ------------------------------------------------------------------ */
// Mounting a panel is lightweight. Submitting a sample starts inference, so
// scrolling past an example must never submit the file on the visitor's behalf.
function offerSample(m) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'file';
  button.dataset.file = m.chip.dataset.file;
  button.append(...m.chip.childNodes);
  // Keep the file details in the conversation. The app has its own sample action.
  button.title = 'Try sample: ' + button.dataset.file;
  button.setAttribute('aria-label', button.dataset.file + ' · Try sample with ' + m.name);
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      const file = await sampleFile(m.tool);
      if (m.chip !== button || m.visitor) return;
      if (m.kind === 'audio' && !$('canvas.wv', button)) {
        const cv = waveCanvas();
        button.append(cv);
        drawWave(cv, file);
      }
      await giveTo(m, file);
    } catch {
      say(m, 'error', 'Sample unavailable. Try again or choose your own file.');
    } finally {
      button.disabled = false;
    }
  });
  m.chip.replaceWith(button);
  m.chip = button;
}

function holdTarget(m) {
  // Where the page sits when this moment is centred: just inside its hold.
  const hold = m.ex.parentElement;
  const top = hold.getBoundingClientRect().top + scrollY;
  const stick = parseFloat(getComputedStyle(m.ex).top) || 0;
  return Math.max(0, top - stick + 12);
}
// A jump the visitor asked for glides past other moments; they should not start playing on the way.
let jumping = null;
function bringIntoView(m) {
  const r = m.frame.getBoundingClientRect();
  if (r.top >= $('.top').getBoundingClientRect().bottom && r.bottom <= innerHeight - 20) return;
  const target = holdTarget(m);
  if (jumping) removeEventListener('scrollend', jumping);
  const end = () => {
    if (jumping !== end) return;
    jumping = null;
    removeEventListener('scrollend', end);
    // Moments the page now rests on get a fresh look from the observer.
    for (const x of moments) {
      if (!x.played) { playIO.unobserve(x.ex); playIO.observe(x.ex); }
      if (!x.mounting) { mountIO.unobserve(x.el); mountIO.observe(x.el); }
    }
  };
  jumping = end;
  addEventListener('scrollend', end);
  setTimeout(end, 2500);
  scrollTo({ top: target, behavior: RM ? 'auto' : 'smooth' });
}
async function useFile(file, preferTool) {
  const tool = preferTool || toolFor(file);
  if (!tool) { dropNote('Choose a text, audio, video or image file.'); return; }
  const m = byTool[tool];
  if (!m.played) { bringIntoView(m); return play(m, { file }); }
  m.fileRun = file;
  bringIntoView(m);
  fastForward(m.run);
  await m.playing;
  if (m.fileRun === file) await giveTo(m, file, true);
}
async function giveTo(m, file, visitor = false) {
  if (m.failed || !m.app) return;
  if (visitor) {
    m.fileRun = null;
    m.visitor = true;
    const chip = chipFor(file);
    m.chip.replaceWith(chip);
    m.chip = chip;
  }
  m.frame.classList.add('took');
  setTimeout(() => m.frame.classList.remove('took'), 900);
  const ok = await giveFile(m.app, file).catch(() => false);
  if (!ok) say(m, 'error', m.name + ' could not open that file');
}
function dropOnPanel(m, file) {
  const k = kindOf(file);
  if (k && k === m.kind) { if (m.played) giveTo(m, file, true); else play(m, { file, instant: true }); }
  else useFile(file);
}

/* Dragging a file anywhere: every open panel can take it. */
let dragT = 0;
function dragging(on) {
  clearTimeout(dragT);
  if (on) { root.classList.add('dragging'); dragT = setTimeout(() => dragging(false), 420); }
  else { root.classList.remove('dragging'); $$('.catch.over').forEach((c) => c.classList.remove('over')); }
}
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
addEventListener('dragover', (e) => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; dragging(true); });
addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragging(false);
  const file = e.dataTransfer.files[0];
  if (!file) return;
  const target = e.target.closest?.('.frame');
  const m = target && moments.find((x) => x.frame === target);
  if (m && m.revealed) dropOnPanel(m, file); else useFile(file);
});
addEventListener('dragend', () => dragging(false));
const watchedDocs = new WeakSet();
// Only the newest player keeps the audio channel. Leave other panels mounted
// so visitors can resume at their previous position.
function pauseOtherPanels(active) {
  for (const { iframe } of moments) {
    if (!iframe || iframe === active) continue;
    const doc = iframe.contentDocument;
    doc?.querySelectorAll('audio, video').forEach(media => {
      if (!media.paused) media.pause();
    });
    // Voice also uses detached audio and Web Audio. Its own control handles both.
    doc?.querySelector('#v-playBtn[aria-label="Pause"]')?.click();
  }
}

function watchPanel(iframe) {
  const win = iframe.contentWindow;
  const doc = iframe.contentDocument;
  if (!win || !doc || watchedDocs.has(doc)) return;
  watchedDocs.add(doc);
  doc.addEventListener('play', e => {
    if (e.target.paused === false) pauseOtherPanels(iframe);
  }, true);
  new MutationObserver(records => {
    if (records.some(({ target }) => target.matches('#v-playBtn[aria-label="Pause"]'))) pauseOtherPanels(iframe);
  }).observe(doc, { subtree: true, attributes: true, attributeFilter: ['aria-label'] });

  // Stop perpetual idle repaints across the stacked panels. Keep busy pulses.
  const quietLamp = lamp => {
    for (const animation of lamp.getAnimations()) {
      if (animation.animationName === 'breathe') animation.pause();
    }
  };
  doc.querySelectorAll('.led').forEach(quietLamp);
  doc.addEventListener('animationstart', event => {
    if (event.animationName === 'breathe' && event.target.matches('.led')) quietLamp(event.target);
  });
  // Only to light up the drop targets; catchDrops (or the overlay) does the routing.
  win.addEventListener('dragover', (e) => { if (hasFiles(e)) dragging(true); }, true);
}
moments.forEach((m) => {
  const c = document.createElement('div');
  c.className = 'catch';
  c.innerHTML = '<span>Drop to open it in ' + m.name + '</span>';
  c.addEventListener('dragenter', () => c.classList.add('over'));
  c.addEventListener('dragleave', () => c.classList.remove('over'));
  m.frame.append(c);
});

/* ------------------------------------------------------------------ */
/* when each moment mounts and plays                                   */
/* ------------------------------------------------------------------ */
const hero = moments[0];
// Prefetch the hero payload during Tumble so the opening stays 60fps without
// iframe JS contention, then mount immediately once the opening finishes.
if (root.dataset.opening === 'play') {
  prefetchPanel(hero.tool).catch(() => {});
  const opening = new MutationObserver(() => {
    if (root.dataset.opening === 'play') return;
    opening.disconnect();
    play(hero);
  });
  opening.observe(root, { attributes: true, attributeFilter: ['data-opening'] });
} else {
  mount(hero);
  play(hero);
}
const mountIO = new IntersectionObserver((entries) => {
  if (jumping) return;
  for (const e of entries) if (e.isIntersecting) { const m = moments.find((x) => x.el === e.target); mount(m); mountIO.unobserve(e.target); }
}, { rootMargin: '0px 0px 45% 0px' });
const playIO = new IntersectionObserver((entries) => {
  if (jumping) return;
  for (const e of entries) if (e.isIntersecting) { const m = moments.find((x) => x.ex === e.target); play(m); playIO.unobserve(e.target); }
}, { rootMargin: '-10% 0px -32% 0px' });
moments.slice(1).forEach((m) => { mountIO.observe(m.el); playIO.observe(m.ex); });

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
  heroGateP.then(() => {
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
