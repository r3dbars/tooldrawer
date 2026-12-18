// Links, steps and commands come from src/connectors.js. Setting a directory
// listing there switches these buttons and steps to the public listing.
import {
  HOSTED_MCP_URL as MCP_URL, SETUP, AGENT_COMMANDS, INSTALL_PATH, FILE_PRIVACY, listed,
} from "../../src/connectors.js";
const MCP_NAME = "tooldrawer";
const b64json = (obj) => btoa(JSON.stringify(obj));
export const LINKS = {
  mcp: MCP_URL,
  claude: SETUP.claude.href,
  chatgpt: SETUP.chatgpt.href,
  lmstudio: `lmstudio://add_mcp?name=${MCP_NAME}&config=${encodeURIComponent(b64json({ url: MCP_URL }))}`,
};

const GOLD = [239, 201, 94];
const GOLD_RGB = "rgb(239,201,94)";
const CLAUDE_FALLBACK = [217, 119, 87];
const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t); };
const MARKS = {
  openai: {
    id: "openai", tone: "mono", vb: [0, 0, 24, 24],
    paths: [{ d: "M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z", rule: "evenodd", fill: null }],
  },
  claude: {
    id: "claude", tone: "own", vb: [0, 0, 24, 24],
    paths: [{ d: "M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z", rule: "nonzero", fill: "#D97757" }],
  },
};
const markSvg = (id) => {
  const m = MARKS[id], p = m.paths[0];
  return `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="${p.d}" fill="${p.fill || "#ffffff"}" fill-rule="${p.rule}"/></svg>`;
};
const SCENES = {
  both: [{ mark: "openai", label: "ChatGPT" }, { mark: "claude", label: "Claude" }],
  chatgpt: [{ mark: "openai", label: "ChatGPT" }],
  claude: [{ mark: "claude", label: "Claude" }],
};
const sampleCache = new Map();
function sampleMark(mark, N) {
  const key = mark.id + ":" + N;
  if (sampleCache.has(key)) return sampleCache.get(key);
  const ss = 6, S = N * ss;
  const c = document.createElement("canvas");
  c.width = c.height = S;
  const g = c.getContext("2d", { willReadFrequently: true });
  const [vx, vy, vw, vh] = mark.vb;
  g.setTransform(S / vw, 0, 0, S / vh, (-vx * S) / vw, (-vy * S) / vh);
  for (const p of mark.paths) {
    g.fillStyle = p.fill || "#ffffff";
    g.fill(new Path2D(p.d), p.rule);
  }
  const data = g.getImageData(0, 0, S, S).data;
  const cells = [];
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      let a = 0, r = 0, gg = 0, b = 0;
      for (let y = 0; y < ss; y++) {
        let k = ((j * ss + y) * S + i * ss) * 4;
        for (let x = 0; x < ss; x++, k += 4) {
          const al = data[k + 3];
          a += al; r += data[k] * al; gg += data[k + 1] * al; b += data[k + 2] * al;
        }
      }
      cells.push({ i, j, cov: a / (ss * ss * 255), rgb: a ? [r / a, gg / a, b / a] : [255, 255, 255] });
    }
  }
  sampleCache.set(key, cells);
  return cells;
}

// ---------------------------------------------------------------- dot hero

// Match the header mark's square silhouette and centered drawer pull.
const TDOT = ["###########", "####ooo####", "###########", ...Array(8).fill("....###....")];
const T_WIDTH = TDOT[0].length;

class DotHero {
  constructor(canvas, host) {
    this.c = canvas;
    this.host = host;
    this.ctx = canvas.getContext("2d");
    // Without a 2D canvas the logos are decoration only: hide the empty box and keep the links.
    if (!this.ctx) canvas.hidden = true;
    this.ps = [];
    this.bg = []; this.bgOld = []; this.bgA = 0; this.bgOldA = 0;
    this.labels = []; this.labelsOld = []; this.labA = 0; this.labOldA = 0;
    this.glow = [255, 255, 255, 0]; this.glowT = [255, 255, 255, 0];
    this.link = null; this.T = null; this.cur = null;
    this.lens = { x: 0, y: 0, tx: 0, ty: 0, amt: 0, on: false };
    this.tab = null; this.marks = null;
    this.raf = 0; this.timer = 0; this.last = 0;
    this.inView = false; this.introduced = false;
    this.packet = { at: -1e9, dur: 1100, hot: false };
    this.nextPacket = 0; this.shimmerAt = -1e9; this.nextShimmer = 0; this.flashAt = -1e9;
    this.w = 0; this.h = 0; this.dpr = 1;
    this.frame = this.frame.bind(this);
    canvas.addEventListener("pointermove", (e) => this.onMove(e));
    canvas.addEventListener("pointerleave", () => { this.lens.on = false; this.kick(); });
    canvas.addEventListener("pointerdown", (e) => this.poke(e));
  }
  get rm() { return this.host._rm; }

  init(tab) {
    if (this.marks || !this.ctx) return;
    this.marks = MARKS;
    this.tab = this.tab || tab;
    this.resize(true);
    if (this.inView) this.intro();
  }

  resize(force) {
    const r = this.c.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (!r.width || !r.height) return;
    if (!force && r.width === this.w && r.height === this.h && dpr === this.dpr) return;
    this.w = r.width; this.h = r.height; this.dpr = dpr;
    this.c.width = Math.round(r.width * dpr);
    this.c.height = Math.round(r.height * dpr);
    if (!this.marks) return;
    const L = this.layout(this.tab);
    this.applyLayout(L, this.introduced ? "snap" : "hidden");
    this.kick();
  }

  // Geometry for one tab at the current canvas size.
  layout(tab) {
    const W = this.w, H = this.h;
    const p = Math.min(W / 74, (H - 42) / (W < 460 ? 25 : 27), 5.5);
    const narrow = W < 460;
    const scene = SCENES[tab];
    const pairScene = scene.length > 1;
    // Keep both logos legible in the shared row.
    const N = narrow ? 25 : 27;
    const single = N * p;
    const mp = pairScene ? p * 0.8 : p;
    const box = N * mp;
    const span = scene.length * box + (scene.length - 1) * 3 * mp;
    const tp = p * 1.12, tw = T_WIDTH * tp, gap = 2 * p;
    const m = Math.max(24, W * 0.07);
    const link = clamp(W - 2 * m - span - tw - 2 * gap, 4 * p, 120);
    const x0 = (W - (span + gap + link + gap + tw)) / 2;
    const labelH = 32;
    const top = Math.max(8, (H - box - labelH) / 2);
    const cy = top + box / 2;
    const labelY = cy + box / 2 + 21;
    const targets = [], bg = [], labels = [];
    const by = cy - box / 2;
    let bx = x0;
    for (const s of scene) {
      const mark = this.marks[s.mark];
      const cut = MARKS[s.mark].cut ?? 0.16;
      const cells = sampleMark(mark, N);
      for (const cell of cells) {
        const x = bx + (cell.i + 0.5) * mp, y = by + (cell.j + 0.5) * mp;
        if (cell.cov < cut) { bg.push({ x, y }); continue; }
        const k = smooth(cut, 0.92, cell.cov);
        let rgb;
        if (mark.tone === "own") rgb = cell.rgb;
        else {
          // White and grey: light from the top left, softer grey towards the bottom right and on edges.
          const shade = clamp(0.08 + 0.5 * ((cell.i + cell.j) / (2 * N)) + 0.25 * (1 - k));
          rgb = [255 - shade * (255 - 139), 255 - shade * (255 - 139), 255 - shade * (255 - 148)];
        }
        targets.push({ x, y, r: mp * (0.16 + 0.27 * k), a: 0.42 + 0.58 * k, rgb, cx: bx + box / 2, cy });
      }
      labels.push({ text: s.label, x: bx + box / 2, y: labelY });
      bx += box + 3 * mp;
    }
    const tx = x0 + span + gap + link + gap;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const t of targets) { minX = Math.min(minX, t.x); maxX = Math.max(maxX, t.x); minY = Math.min(minY, t.y); maxY = Math.max(maxY, t.y); }
    const own = !pairScene && this.marks[scene[0].mark].tone === "own";
    const glowRgb = own ? targets[0]?.rgb || CLAUDE_FALLBACK : [255, 255, 255];
    return {
      p, mp, targets, bg, labels, cy, box, labelY,
      bounds: { x: minX, y: minY, span: Math.max(1, maxX - minX + maxY - minY) },
      glow: [...glowRgb, own ? 0.14 : 0.05], glowAt: { x: x0 + span / 2, y: cy, r: Math.min(cy, x0 + span / 2, single) },
      link: { x0: x0 + span + 1.6 * p, x1: tx - 1.2 * p, y: cy, s: p * 1.3 },
      T: { x: tx, y: cy - (TDOT.length - 1) * tp / 2, p: tp },
    };
  }

  applyLayout(L, mode) {
    this.L = L;
    this.T = L.T;
    this.glowAt = L.glowAt;
    this.glowT = L.glow;
    this.cur = { tx: L.T.x, lx0: L.link.x0, lx1: L.link.x1, gx: L.glowAt.x, ly: L.labelY };
    // Used for first paint, resizes and reduced motion: no flight, dots go straight to their places.
    this.ps = L.targets.map((t) => this.particle(t.x, t.y, t));
    for (const q of this.ps) { q.r = q.t.r; q.a = mode === "hidden" ? 0 : q.t.a; }
    this.bg = L.bg; this.bgOld = []; this.bgA = mode === "hidden" ? 0 : 1;
    this.labels = L.labels; this.labelsOld = []; this.labA = mode === "hidden" ? 0 : 1;
    this.link = L.link;
    this.glow = [...L.glow];
    if (mode === "hidden") this.glow[3] = 0;
  }

  particle(x, y, t) {
    const rgb = [...t.rgb];
    return { x, y, vx: 0, vy: 0, t, r: 0, a: 0, rgb, rgbStr: `rgb(${rgb[0] | 0},${rgb[1] | 0},${rgb[2] | 0})`, wake: 0, dying: false };
  }

  // First appearance: dots pop out of each logo's centre and settle into the grid.
  intro() {
    if (this.introduced || !this.L) return;
    this.introduced = true;
    const now = performance.now();
    if (this.rm) { this.applyLayout(this.L, "snap"); this.draw(now); return; }
    const L = this.L;
    let maxD = 1;
    for (const t of L.targets) maxD = Math.max(maxD, Math.hypot(t.x - t.cx, t.y - t.cy));
    this.ps = L.targets.map((t) => {
      const d = Math.hypot(t.x - t.cx, t.y - t.cy);
      const ang = Math.atan2(t.y - t.cy, t.x - t.cx);
      const q = this.particle(t.cx + Math.cos(ang) * 2, t.cy + Math.sin(ang) * 2, t);
      q.vx = Math.cos(ang) * 60; q.vy = Math.sin(ang) * 60;
      q.r = t.r * 0.4; q.a = 0;
      q.wake = now + 60 + (d / maxD) * 520 + Math.random() * 90;
      return q;
    });
    this.bgA = 0; this.labA = 0;
    this.introAt = now;
    this.packet = { at: now + 1150, dur: 760, hot: true };
    this.nextPacket = now + 5200; this.nextShimmer = now + 3400;
    this.kick();
  }

  setTab(tab) {
    if (!this.marks) this.init(tab);
    if (tab === this.tab) return;
    this.tab = tab;
    if (!this.marks || !this.w) return;
    const L = this.layout(tab);
    if (!this.introduced || this.rm) { this.applyLayout(L, this.introduced ? "snap" : "hidden"); this.kick(); return; }
    this.morph(L);
  }

  // Tab change: every dot flies to a place in the next logo. Both sets are
  // ordered by angle so the shape turns into the next one instead of scrambling.
  morph(L) {
    const now = performance.now();
    const live = this.ps.filter((q) => !q.dying);
    const dying = this.ps.filter((q) => q.dying);
    const centre = (arr) => {
      let x = 0, y = 0;
      for (const o of arr) { x += o.x; y += o.y; }
      return arr.length ? { x: x / arr.length, y: y / arr.length } : { x: this.w / 2, y: this.h / 2 };
    };
    const c0 = centre(live), c1 = centre(L.targets);
    const byAngle = (c) => (a, b) => Math.atan2(a.y - c.y, a.x - c.x) - Math.atan2(b.y - c.y, b.x - c.x);
    live.sort(byAngle(c0));
    const ts = [...L.targets].sort(byAngle(c1));
    const n = ts.length, m = live.length;
    const used = new Uint8Array(m);
    const next = [];
    let maxD = 1;
    for (const t of ts) maxD = Math.max(maxD, Math.hypot(t.x - c1.x, t.y - c1.y));
    for (let k = 0; k < n; k++) {
      const s = m ? Math.min(m - 1, Math.floor(((k + 0.5) * m) / n)) : -1;
      let q;
      if (s >= 0 && !used[s]) { q = live[s]; used[s] = true; }
      else {
        const src = s >= 0 ? live[s] : null;
        q = this.particle(src ? src.x : c0.x, src ? src.y : c0.y, ts[k]);
        q.rgb = src ? [...src.rgb] : [...ts[k].rgb];
        q.r = src ? src.r * 0.6 : 0; q.a = 0;
      }
      q.t = ts[k];
      q.wake = now + Math.random() * 120 + (Math.hypot(ts[k].x - c1.x, ts[k].y - c1.y) / maxD) * 200;
      // A small sideways kick so paths curve instead of crossing in straight lines.
      const dx = ts[k].x - q.x, dy = ts[k].y - q.y, len = Math.hypot(dx, dy) || 1;
      const swirl = 90 + Math.random() * 80;
      q.vx += (-dy / len) * swirl; q.vy += (dx / len) * swirl;
      next.push(q);
    }
    for (let s = 0; s < m; s++) {
      if (used[s]) continue;
      const q = live[s];
      q.dying = true;
      const t = ts[Math.min(n - 1, Math.floor((s * n) / Math.max(1, m)))] || { x: c1.x, y: c1.y, r: 0, rgb: q.rgb };
      q.t = { ...t, a: 0, r: 0 };
      q.wake = now;
      next.push(q);
    }
    this.ps = next.concat(dying);
    this.bgOld = this.bg; this.bgOldA = this.bgA; this.bg = L.bg; this.bgA = 0;
    this.labelsOld = this.labels; this.labOldA = this.labA; this.labels = L.labels; this.labA = 0;
    this.L = L; this.T = L.T; this.link = L.link; this.glowT = L.glow; this.glowAt = L.glowAt;
    this.morphAt = now;
    this.kick();
  }

  celebrate() {
    const now = performance.now();
    this.packet = { at: now, dur: 520, hot: true };
    this.nextPacket = now + 5200;
    if (this.rm) { this.flashAt = now; this.draw(now); return; }
    this.kick();
  }

  onMove(e) {
    if (e.pointerType === "touch" || this.rm) return;
    const r = this.c.getBoundingClientRect();
    this.lens.tx = e.clientX - r.left; this.lens.ty = e.clientY - r.top;
    if (!this.lens.on) { this.lens.x = this.lens.tx; this.lens.y = this.lens.ty; }
    this.lens.on = true;
    this.kick();
  }

  // Tap or click the logo: nearby dots get knocked away and spring back.
  poke(e) {
    if (this.rm || !this.introduced) return;
    const r = this.c.getBoundingClientRect();
    const px = e.clientX - r.left, py = e.clientY - r.top;
    const R = (this.L?.p || 5) * 12;
    for (const q of this.ps) {
      const dx = q.x - px, dy = q.y - py, d = Math.hypot(dx, dy);
      if (d > R) continue;
      const f = (1 - d / R) ** 1.5 * 520;
      q.vx += (dx / (d || 1)) * f; q.vy += (dy / (d || 1)) * f;
    }
    this.kick();
  }

  setVisible(v) {
    this.inView = v;
    if (v) { if (!this.marks) this.init(this.tab || "both"); this.intro(); this.kick(); } else { this.stop(); this.last = 0; }
  }

  kick() {
    if (this.raf || !this.ctx || !this.inView || document.hidden) return;
    clearTimeout(this.timer); this.timer = 0;
    this.raf = requestAnimationFrame(this.frame);
  }

  stop() {
    cancelAnimationFrame(this.raf); this.raf = 0;
    clearTimeout(this.timer); this.timer = 0;
  }

  frame(now) {
    this.raf = 0;
    const dt = Math.min(1 / 30, Math.max(0, (now - (this.last || now)) / 1000));
    this.last = now;
    const busy = this.step(now, dt);
    this.draw(now);
    if (document.hidden) { this.last = 0; return; }
    if (busy) { this.raf = requestAnimationFrame(this.frame); return; }
    this.last = 0;
    // Idle: sleep until the next shimmer or packet, only while the hero is on screen.
    if (this.inView && !this.rm && this.introduced) {
      const wake = Math.min(this.nextShimmer, this.nextPacket) - performance.now();
      this.timer = setTimeout(() => { this.timer = 0; this.kick(); }, Math.max(16, wake));
    }
  }

  step(now, dt) {
    let busy = false;
    const k = 190, c = 2 * Math.sqrt(k) * 0.58;
    const f = 1 - Math.exp(-dt * 11);
    const sub = dt > 1 / 70 ? 2 : 1, h = dt / sub;
    let dropped = false;
    const ps = this.ps;
    for (let i = 0; i < ps.length; i++) {
      const q = ps[i];
      if (now >= q.wake) {
        for (let s = 0; s < sub; s++) {
          q.vx += (k * (q.t.x - q.x) - c * q.vx) * h;
          q.vy += (k * (q.t.y - q.y) - c * q.vy) * h;
          q.x += q.vx * h; q.y += q.vy * h;
        }
        q.r += (q.t.r - q.r) * f;
        q.a += (q.t.a - q.a) * f;
        const r0 = q.rgb[0] | 0, g0 = q.rgb[1] | 0, b0 = q.rgb[2] | 0;
        q.rgb[0] += (q.t.rgb[0] - q.rgb[0]) * f;
        q.rgb[1] += (q.t.rgb[1] - q.rgb[1]) * f;
        q.rgb[2] += (q.t.rgb[2] - q.rgb[2]) * f;
        const r1 = q.rgb[0] | 0, g1 = q.rgb[1] | 0, b1 = q.rgb[2] | 0;
        if (r0 !== r1 || g0 !== g1 || b0 !== b1) q.rgbStr = `rgb(${r1},${g1},${b1})`;
        const moving = Math.abs(q.vx) + Math.abs(q.vy) > 1.2 || Math.abs(q.t.x - q.x) + Math.abs(q.t.y - q.y) > 0.25 ||
          Math.abs(q.t.a - q.a) > 0.01 || Math.abs(q.t.r - q.r) > 0.02 || Math.abs(q.t.rgb[0] - q.rgb[0]) > 1;
        if (moving) busy = true;
        else if (!q.dying) { q.x = q.t.x; q.y = q.t.y; q.vx = q.vy = 0; q.a = q.t.a; q.r = q.t.r; }
      } else busy = true;
      if (q.dying && q.a < 0.02 && now >= q.wake + 80) dropped = true;
    }
    if (dropped) this.ps = ps.filter((q) => !(q.dying && q.a < 0.02 && now >= q.wake + 80));
    // Background grid, labels and glow cross-fade.
    const fade = 1 - Math.exp(-dt * 7);
    const introDone = !this.introAt || now - this.introAt > 380;
    if (introDone) {
      this.bgA += (1 - this.bgA) * fade; this.labA += (1 - this.labA) * fade;
    }
    this.bgOldA += (0 - this.bgOldA) * fade * 1.6; this.labOldA += (0 - this.labOldA) * fade * 1.6;
    if (this.bgA < 0.995 || this.labA < 0.995 || this.bgOldA > 0.005 || this.labOldA > 0.005) busy = true;
    else { this.bgA = this.labA = 1; this.bgOldA = this.labOldA = 0; this.bgOld = []; this.labelsOld = []; }
    for (let i = 0; i < 4; i++) {
      const d = this.glowT[i] - this.glow[i];
      if (Math.abs(d) > (i === 3 ? 0.001 : 0.5)) { this.glow[i] += d * fade; busy = true; } else this.glow[i] = this.glowT[i];
    }
    // The T, the link and the glow glide to the new composition.
    if (this.cur && this.L) {
      const g = 1 - Math.exp(-dt * 8), cur = this.cur, L = this.L;
      const stepCur = (k, target) => {
        const d = target - cur[k];
        if (Math.abs(d) > 0.15) { cur[k] += d * g; busy = true; } else cur[k] = target;
      };
      stepCur("tx", L.T.x); stepCur("lx0", L.link.x0); stepCur("lx1", L.link.x1); stepCur("gx", L.glowAt.x); stepCur("ly", L.labelY);
    }
    // Lens follows the pointer with a little lag.
    const L = this.lens;
    L.x += (L.tx - L.x) * (1 - Math.exp(-dt * 18));
    L.y += (L.ty - L.y) * (1 - Math.exp(-dt * 18));
    const want = L.on ? 1 : 0;
    L.amt += (want - L.amt) * (1 - Math.exp(-dt * 9));
    if (L.on || L.amt > 0.01) busy = true; else L.amt = 0;
    // Ambient: a shimmer across the logo, and a gold packet along the link.
    if (!this.rm && this.inView && this.introduced) {
      if (now >= this.nextShimmer) { this.shimmerAt = now; this.nextShimmer = now + 6200 + Math.random() * 1800; }
      if (now >= this.nextPacket && now - this.packet.at > this.packet.dur) {
        this.packet = { at: now, dur: 1250, hot: false };
        this.nextPacket = now + 5600 + Math.random() * 1400;
      }
    }
    if (now - this.shimmerAt < 1300) busy = true;
    if (now >= this.packet.at - 1000 && now - this.packet.at < this.packet.dur + 650) busy = true;
    return busy;
  }

  draw(now) {
    const { ctx, w, h, dpr } = this;
    if (!w || !ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (!this.L || (!this.introduced && !this.rm)) return;
    const L = this.lens, R = (this.L.p || 5) * 10, rm = this.rm;
    // Fisheye: inside radius R, distance u maps to u^e (e < 1), so the centre spreads
    // out and dots there grow; the rim compresses and its dots shrink a little.
    const lensOut = { x: 0, y: 0, s: 1, g: 0 };
    const lens = (x, y) => {
      lensOut.x = x; lensOut.y = y; lensOut.s = 1; lensOut.g = 0;
      if (!L.amt) return lensOut;
      const dx = x - L.x, dy = y - L.y, d = Math.hypot(dx, dy);
      if (d >= R || d < 0.001) return lensOut;
      const u = d / R, e = 1 - 0.34 * L.amt, u2 = Math.pow(u, e);
      lensOut.x = L.x + (dx / d) * u2 * R; lensOut.y = L.y + (dy / d) * u2 * R;
      lensOut.s = clamp(e * Math.pow(u, e - 1), 0.72, 1.75);
      lensOut.g = (1 - u) * L.amt;
      return lensOut;
    };
    // glow
    if (this.glow[3] > 0.002) {
      const g = this.glowAt, gx = this.cur?.gx ?? g.x;
      const [r, gg, b, a] = this.glow;
      const gKey = `${gx | 0}|${g.y | 0}|${g.r | 0}|${r | 0}|${gg | 0}|${b | 0}|${a.toFixed(3)}`;
      if (this._gKey !== gKey) {
        this._gKey = gKey;
        const grd = ctx.createRadialGradient(gx, g.y, 0, gx, g.y, g.r);
        grd.addColorStop(0, `rgba(${r | 0},${gg | 0},${b | 0},${a})`);
        grd.addColorStop(1, `rgba(${r | 0},${gg | 0},${b | 0},0)`);
        this._grd = grd;
      }
      ctx.fillStyle = this._grd;
      ctx.fillRect(0, 0, w, h);
    }
    // background matrix
    const pr = (this.L.mp || 5) * 0.16;
    const bgLayer = (arr, alpha) => {
      if (alpha < 0.01 || !arr.length) return;
      ctx.fillStyle = "#fff";
      ctx.globalAlpha = 0.075 * alpha;
      ctx.beginPath();
      const near = [];
      for (const o of arr) {
        const m = lens(o.x, o.y);
        if (m.g > 0.01) { near.push([m.x, m.y, m.s, m.g]); continue; }
        ctx.moveTo(o.x + pr, o.y); ctx.arc(o.x, o.y, pr, 0, 6.2832);
      }
      ctx.fill();
      // Under the lens the empty grid lights up gold.
      ctx.fillStyle = GOLD_RGB;
      for (const [x, y, sz, g] of near) {
        ctx.globalAlpha = (0.075 + 0.32 * g) * alpha;
        ctx.beginPath(); ctx.arc(x, y, pr * sz * (1 + 0.6 * g), 0, 6.2832); ctx.fill();
      }
      ctx.globalAlpha = 1;
    };
    bgLayer(this.bgOld, this.bgOldA);
    bgLayer(this.bg, this.bgA);

    // link and packet
    const pk = this.packet;
    const pu = (now - pk.at) / pk.dur;
    const lk = this.link;
    if (lk) {
      const x0 = this.cur?.lx0 ?? lk.x0, x1 = this.cur?.lx1 ?? lk.x1;
      const n = Math.max(2, Math.floor((x1 - x0) / lk.s));
      const reveal = this.introAt && !rm ? clamp((now - this.introAt - 520) / 480) : 1;
      for (let i = 0; i <= n; i++) {
        const u = i / n, x = x0 + (x1 - x0) * u;
        if (reveal <= 0 || u > reveal + 0.001) break;
        let a = 0.22, r = 1.1, gold = false;
        if (!rm && pu >= 0 && pu <= 1.2) {
          const d = u - pu;
          if (d <= 0 && d > -0.3) { const qq = 1 + d / 0.3; a = 0.22 + 0.78 * qq * qq; r = 1.1 + (pk.hot ? 1.5 : 1.1) * qq; gold = qq > 0.45; }
        }
        if (reveal > 0 && reveal < 1 && Math.abs(u - reveal) < 0.08) { a = 1; r = 2; gold = true; }
        const m = lens(x, lk.y);
        ctx.globalAlpha = Math.min(1, a + m.g * 0.45);
        ctx.fillStyle = gold ? GOLD_RGB : "#fff";
        ctx.beginPath(); ctx.arc(m.x, m.y, r * m.s, 0, 6.2832); ctx.fill();
      }
    }

    // the ToolDrawer T, handle flashes when the packet arrives
    const T = this.T;
    if (T) {
      const tIn = this.introAt && !rm ? clamp((now - this.introAt - 820) / 420) : 1;
      const arrive = rm ? clamp(1 - (now - this.flashAt) / 900) : (pu > 0.9 ? clamp(1 - (pu - 1) * pk.dur / 650) : 0) * (pk.hot ? 1 : 0.55);
      for (let cy = 0; cy < TDOT.length; cy++) {
        for (let cx = 0; cx < T_WIDTH; cx++) {
          const on = TDOT[cy][cx] !== ".";
          const slot = TDOT[cy][cx] === "o";
          const m = lens((this.cur?.tx ?? T.x) + (cx + 0.5) * T.p, T.y + cy * T.p);
          const x = m.x, y = m.y;
          const pop = smooth(0, 1, clamp(tIn * 1.6 - (cy / TDOT.length) * 0.6));
          if (!on) {
            ctx.globalAlpha = 0.075 * pop + 0.25 * m.g;
            ctx.fillStyle = m.g > 0.01 ? GOLD_RGB : "#fff";
            ctx.beginPath(); ctx.arc(x, y, T.p * 0.15 * m.s, 0, 6.2832); ctx.fill();
            continue;
          }
          const ripple = arrive > 0 ? arrive * Math.max(0, 1 - Math.abs(cy - (1 - arrive) * TDOT.length) / 3) : 0;
          let r = T.p * 0.4 * (0.4 + 0.6 * pop) * m.s * (1 + 0.25 * ripple);
          if (slot) r *= 1 + 0.4 * arrive;
          ctx.globalAlpha = pop * (slot ? 1 : 0.94);
          ctx.fillStyle = slot ? GOLD_RGB : "#fff";
          ctx.beginPath(); ctx.arc(x, y, r, 0, 6.2832); ctx.fill();
          if (slot && arrive > 0.02) {
            ctx.globalAlpha = 0.18 * arrive;
            ctx.beginPath(); ctx.arc(x, y, r * 2.1, 0, 6.2832); ctx.fill();
          }
        }
      }
    }

    // the logo dots
    const sh = now - this.shimmerAt;
    const shimmer = !rm && sh < 1300 ? sh / 1300 : -1;
    const B = this.L.bounds;
    for (const q of this.ps) {
      if (q.a < 0.01 || q.r < 0.05) continue;
      let r = q.r, a = q.a, x = q.x, y = q.y, fill = q.rgbStr;
      const m = lens(x, y);
      if (m.g > 0) { x = m.x; y = m.y; r *= m.s; a = a + (1 - a) * 0.5 * m.g; }
      if (shimmer >= 0) {
        const u = (q.x - B.x + (q.y - B.y)) / B.span;
        const s = shimmer * 1.5 - 0.25;
        const b = Math.max(0, 1 - Math.abs(u - s) / 0.07);
        if (b > 0) {
          const rgb = q.rgb;
          r *= 1 + 0.2 * b; a = a + (1 - a) * 0.6 * b;
          fill = `rgb(${(rgb[0] + (255 - rgb[0]) * 0.3 * b) | 0},${(rgb[1] + (255 - rgb[1]) * 0.3 * b) | 0},${(rgb[2] + (255 - rgb[2]) * 0.3 * b) | 0})`;
        }
      }
      ctx.globalAlpha = Math.min(1, a);
      ctx.fillStyle = fill;
      ctx.beginPath(); ctx.arc(x, y, r, 0, 6.2832); ctx.fill();
    }
    ctx.globalAlpha = 1;

    // labels
    ctx.font = '500 12.5px "Inter", ui-sans-serif, system-ui, sans-serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    ctx.fillStyle = "#9c9ca4";
    const fixedA = this.introAt && !rm ? clamp((now - this.introAt - 900) / 500) : 1;
    const drawLabels = (arr, alpha) => {
      for (const o of arr) {
        const a = o.fixed ? fixedA : alpha;
        if (a < 0.01) continue;
        ctx.globalAlpha = a;
        ctx.fillText(o.text, o.x, o.y);
      }
    };
    drawLabels(this.labelsOld, this.labOldA);
    drawLabels(this.labels, this.labA);
    if (T) drawLabels([{ text: "ToolDrawer", x: (this.cur?.tx ?? T.x) + T_WIDTH / 2 * T.p, y: this.cur?.ly ?? this.L.labelY, fixed: true }], 1);
    ctx.globalAlpha = 1;
  }
}

const ICON_COPY =
  '<svg class="i-idle" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2.2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
const ICON_DONE =
  '<svg class="i-done" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path pathLength="1" d="M4.5 12.8l4.6 4.5L19.5 6.8"/></svg>';
const ICON_OUT =
  '<svg class="out" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M8 16 16 8M9.5 8H16v6.5"/></svg>';
const ICON_TERM =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M4.5 7.5 9 12l-4.5 4.5M12 17h7.5"/></svg>';

function legacyCopy(text, returnFocus) {
  try {
    if (!document.queryCommandSupported?.("copy")) return false;
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none";
    document.body.appendChild(ta);
    ta.focus({ preventScroll: true });
    ta.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch { ok = false; }
    ta.remove();
    returnFocus?.focus?.({ preventScroll: true });
    return ok;
  } catch {
    return false;
  }
}

function selectText(el) {
  el.focus({ preventScroll: true });
  const sel = window.getSelection();
  if (!sel) return;
  // Safari ignores a range added inside a shadow root, but takes the same selection this way.
  const text = el.firstChild;
  if (text?.nodeType === 3 && sel.setBaseAndExtent) {
    try { sel.setBaseAndExtent(text, 0, text, text.length); if (sel.toString()) return; } catch {}
  }
  const range = document.createRange();
  range.selectNodeContents(el);
  sel.removeAllRanges();
  sel.addRange(range);
}

const styles = `
:host{display:block;color:var(--text);font:inherit}
*{box-sizing:border-box}
section{display:grid;grid-template-columns:minmax(0,1fr) var(--td-add-card,620px);gap:12px var(--td-add-gap,64px);align-items:center}
canvas{grid-column:1;grid-row:1/7;width:100%;height:200px;touch-action:pan-y}
h2{grid-column:2;margin-bottom:6px}
h2{margin:0;font-size:clamp(34px,3.4vw,48px);font-weight:600;letter-spacing:-.045em;line-height:1.08}
button,a,summary{color:inherit;font:inherit;letter-spacing:-.02em;cursor:pointer;text-decoration:none}
a,button,.row{display:flex;align-items:center;gap:12px;border-radius:14px;border:1px solid var(--line2);background:var(--panel);min-width:0}
a,button{min-height:44px;font-weight:540;font-size:15px;transition:background .18s,border-color .18s}
a{padding:16px;min-height:62px}
a:hover,button:hover{background:var(--raise);border-color:var(--line3)}
:focus-visible{outline:2px solid var(--gold);outline-offset:3px}
svg,img{width:22px;height:22px;flex:none}
.mono{filter:brightness(0) invert(1)}
.out{margin-left:auto;width:15px;height:15px;color:var(--dim)}
.apps{grid-column:2;grid-row:2;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
.row{padding:5px 5px 5px 15px;gap:6px}
code{font:13px/1.5 ui-monospace,monospace;user-select:all;overflow-wrap:anywhere;min-width:0;color:var(--mid)}
button{padding:0 13px;margin-left:auto;white-space:nowrap;gap:7px;font-size:14px;background:var(--raise);border-radius:10px;flex:none}
button svg,summary svg{width:17px;height:17px}
button[data-ok]{color:var(--gold)}
.url{grid-column:2;grid-row:3}
.next{grid-column:2;grid-row:4;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin:0}
.host{min-width:0;padding:12px 14px 4px;border-radius:14px;border:1px solid var(--line2)}
h3{margin:0;font-size:14px;font-weight:600;letter-spacing:-.01em}
ol{margin:6px 0 8px;padding-left:18px;color:var(--mid);font-size:13.5px;line-height:1.45}
li+li{margin-top:4px}
li::marker{color:var(--dim)}
.private{grid-column:2;grid-row:5;margin:0;font-size:14px;line-height:1.5;color:var(--mid)}
.private b{color:var(--text);font-weight:600}
.commands a.all{min-height:48px}
.url button{background:var(--text);color:var(--bg)}
.url button:hover{background:white}
details{grid-column:2;grid-row:6;margin-top:-6px;min-width:0}
summary{min-height:44px;display:flex;align-items:center;gap:10px;list-style:none;color:var(--mid);font-size:14px;width:fit-content}
summary::-webkit-details-marker{display:none}
summary::after{content:"";border:solid currentColor;border-width:0 1.5px 1.5px 0;width:6px;height:6px;transform:rotate(45deg);margin-bottom:3px}
details[open] summary::after{transform:rotate(225deg);margin-bottom:-3px}
summary:hover{color:var(--text)}
.local{font-size:14px;line-height:1.5;color:var(--mid);margin:0 0 12px}
.commands{display:grid;gap:8px}
.hosts{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
[data-how]{border:1px solid var(--line2);border-radius:14px;background:var(--panel);padding:14px 16px;font-size:14px;line-height:1.5;color:var(--mid)}
[data-how][data-current]{border-color:var(--line3);color:var(--text)}
h3{margin:0 0 6px;font-size:15px;font-weight:600;color:var(--text);letter-spacing:-.02em}
ol{margin:0 0 8px;padding-left:20px}
li+li{margin-top:4px}
[data-how] p{margin:6px 0 0;font-size:13px;color:var(--dim)}

.commands a{font-size:14px;padding:0 14px;min-height:48px}
[role=status]{position:absolute;font-size:13px;color:var(--gold);margin-top:5px}
@media(min-width:1021px){.url:has([role=status]:not(:empty)) + .next{margin-top:16px}}
.address{position:relative;min-width:0}
.feedback{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
@media(min-width:1021px) and (max-width:1100px){
 .url code{font-size:12px}
 .url button{padding:0 9px}
}
@media(max-width:1020px){
 section{max-width:640px;margin:auto;grid-template-columns:minmax(0,1fr);gap:14px}
 .apps,.url,.next,.private,details{grid-column:1;grid-row:auto;max-width:none;margin:0}
 h2{grid-column:1;text-align:center}
 canvas{grid-row:2;height:clamp(130px,39vw,195px)}
 [role=status]:not(:empty){position:static}
}
@media(max-width:565px){
 .apps{gap:8px}
 a{padding:0 14px;min-height:52px}
 /* On a phone the two buttons stay side by side, under the two marks, as tiles. */
 .hosts{grid-template-columns:minmax(0,1fr)}
 [data-how][data-current]{order:-1}
 .apps a{position:relative;flex-direction:column;justify-content:center;gap:9px;min-height:92px;padding:16px 8px 14px;text-align:center}
 .apps .out{position:absolute;top:10px;right:10px;margin:0}
 .row{padding-left:10px}
 .next{grid-template-columns:minmax(0,1fr)}
 .url code{font-size:12px}
 button{padding:0 10px;font-size:13px}
}
@media(max-width:375px){.url button svg{display:none}.url button{padding:0 7px}}
@media(prefers-reduced-motion:reduce){*{transition:none}}
`;

function link(id, name, icon) {
  const web = id === "chatgpt" || id === "claude";
  const attrs = web ? 'target="_blank" rel="noopener noreferrer"' : '';
  // Custom setup needs the URL in ChatGPT, so that button also copies it.
  const copies = id === "chatgpt" && !listed("chatgpt");
  const hint = copies ? 'title="Copy URL and open ChatGPT plugins"' : '';
  return `<a href="${LINKS[id]}" data-scene="${id}" data-host="${web ? id : "code"}" ${attrs} ${hint}>${icon}Add to ${name}${ICON_OUT}</a>`;
}

function steps(host, name) {
  const { steps: list, phone, limits } = SETUP[host];
  return `<div class="host" data-how="${host}"><h3>${name}</h3><ol>${list.map(step => `<li>${step}</li>`).join("")}</ol><p>${phone}</p><p>${limits}</p></div>`;
}

function row(id, value, label) {
  return `<div class="row"><code tabindex="0" id="${id}">${value}</code>
    <button type="button" data-for="${id}" aria-label="Copy ${label}">${ICON_COPY}<span>${label === "URL" ? "Copy URL" : "Copy"}</span></button></div>`;
}

class TdAddToAi extends HTMLElement {
  connectedCallback() {
    if (!this.shadowRoot) {
      const root = this.attachShadow({mode:"open"});
      root.innerHTML = `<style>${styles}</style>
        <section aria-labelledby="setup-title">
          <h2 id="setup-title">Add to your AI</h2>
          <canvas aria-hidden="true"></canvas>
          <div class="apps">
            ${link("chatgpt","ChatGPT",markSvg("openai"))}
            ${link("claude","Claude",markSvg("claude"))}
          </div>
          <div class="url address">${row("url",MCP_URL,"URL")}<div role="status"></div><span class="feedback" aria-live="polite"></span></div>
          <div class="next">${steps("chatgpt","ChatGPT")}${steps("claude","Claude")}</div>
          <p class="private"><b>Keep files private.</b> ${FILE_PRIVACY}</p>
          <details class="terminal"><summary>${ICON_TERM}Coding agents, personal agents and CLI</summary>
            <p class="local">Run all six tools on local files from your terminal or agent. For agents that accept a remote MCP server, use the URL above to open panels or get browser links.</p>
            <div class="commands">${AGENT_COMMANDS.map(c => row(c.id,c.cmd,c.name + " command")).join("")}
            <a class="all" href="${INSTALL_PATH}">Terminal, OpenClaw and more editors${ICON_OUT}</a>
            ${link("lmstudio","LM Studio","")}</div>
          </details>
        </section>`;
      this.motion = matchMedia("(prefers-reduced-motion: reduce)");
      this.hero = new DotHero(root.querySelector("canvas"), this);
      if (/^#add\b/.test(location.hash)) this.hero.init("both");
      const apps = root.querySelector(".apps");
      const highlight = e => {
        const scene = e.target.closest("a")?.dataset.scene;
        if (scene) this.hero.setTab(scene);
      };
      apps.addEventListener("pointerover", e => { if (e.pointerType === "mouse") highlight(e); });
      apps.addEventListener("focusin", highlight);
      apps.addEventListener("pointerleave", () => this.hero.setTab("both"));
      apps.addEventListener("focusout", e => { if (!apps.contains(e.relatedTarget)) this.hero.setTab("both"); });
      root.addEventListener("click", e => {
        const host = e.target.closest("[data-host]")?.dataset.host;
        const btn = e.target.closest("button[data-for]");
        if (host && host !== "code") this.showSteps(host);
        if (host) this.dispatchEvent(new CustomEvent("install-open", {detail:e.target.closest("[data-scene]")?.dataset.scene}));
        if (host) this.dispatchEvent(new CustomEvent("tabchange", {detail:{tab:host}}));
        if (btn || (host === "chatgpt" && !listed("chatgpt"))) this.copy(btn || root.querySelector(".url button"), !btn);
      });
    }
    this.warmIO = new IntersectionObserver(entries => {
      if (entries.some(e => e.isIntersecting)) {
        this.warmIO.disconnect();
        this.hero.init(this.hero.tab || "both");
      }
    }, { rootMargin: "900px 0px" });
    this.warmIO.observe(this.hero.c);
    this.io = new IntersectionObserver(entries => this.hero.setVisible(entries.at(-1).isIntersecting));
    this.io.observe(this.hero.c);
    this.ro = new ResizeObserver(() => this.hero.resize());
    this.ro.observe(this.hero.c);
    this.onVisibility = () => document.hidden ? this.hero.stop() : this.hero.kick();
    document.addEventListener("visibilitychange", this.onVisibility);
    this.motion.addEventListener("change", this.onVisibility);
    this.onHash = event => {
      const id = /^#add-(chatgpt|claude|code)$/.exec(location.hash)?.[1];
      if (!id) return;
      this.hero.setTab(id === "code" ? "both" : id);
      this.shadowRoot.querySelector(".terminal").open = id === "code";
      if (id !== "code") this.showSteps(id);
      // The page already records the initial hash, but same-page navigation needs a signal.
      if (event) this.dispatchEvent(new CustomEvent("tabchange", {detail:{tab:id}}));
    };
    this.onHash();
    window.addEventListener("hashchange",this.onHash);
  }

  get _rm() { return this.motion.matches; }

  // After someone picks a host, highlight that host's setup steps.
  showSteps(host) {
    const root = this.shadowRoot;
    for (const card of root.querySelectorAll("[data-how]")) card.toggleAttribute("data-current", card.dataset.how === host);
  }

  disconnectedCallback() {
    this.warmIO?.disconnect();
    this.io.disconnect();
    this.ro.disconnect();
    this.hero.setVisible(false);
    document.removeEventListener("visibilitychange", this.onVisibility);
    this.motion.removeEventListener("change", this.onVisibility);
    window.removeEventListener("hashchange", this.onHash);
  }

  async copy(btn, chatgpt) {
    const target = this.shadowRoot.getElementById(btn.dataset.for);
    const text = target.textContent;
    let ok = false;
    try { await navigator.clipboard.writeText(text); ok = true; } catch {}
    if (!ok) ok = legacyCopy(text,btn);
    this.dispatchEvent(new CustomEvent("setup-copy", {detail:{target:btn.dataset.for, ok}}));
    if (!ok) selectText(target);
    const status = this.shadowRoot.querySelector("[role=status]");
    status.textContent = ok ? (chatgpt ? "URL copied. In ChatGPT, choose + → Add custom MCP server and paste it." : "") : "Text selected. Copy it manually.";
    this.shadowRoot.querySelector(".feedback").textContent = ok && !chatgpt ? "Copied " + btn.getAttribute("aria-label").slice(5) : "";
    clearTimeout(this.timer);
    this.restore?.();
    const html = btn.innerHTML;
    this.restore = () => { btn.innerHTML = html; delete btn.dataset.ok; };
    btn.dataset.ok = "";
    btn.innerHTML = ok ? ICON_DONE + "Copied" : "Selected";

    this.timer = setTimeout(() => { this.restore(); status.textContent = ""; }, 3200);
  }
}
customElements.define("td-add-to-ai",TdAddToAi);
