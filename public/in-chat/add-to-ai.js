// <td-add-to-ai>: the "Add to your AI" section, heading block and tabbed card,
// with its own styles in shadow DOM. The page only has to do:
//
//   <script type="module" src="/in-chat/add-to-ai.js"></script>
//   <td-add-to-ai id="add"></td-add-to-ai>          optional tab="chatgpt|claude|code"
//
// Each tab's hero is the real logo drawn in dots. The marks are traced at runtime
// from the official SVGs in ./logos/ (path data → offscreen canvas → dot grid).
//
// Setup data mirrors the repo (read only):
//   src/connectors.js   HOSTED_MCP_URL, CLAUDE_CONNECTORS_URL, CHATGPT_PLUGINS_URL,
//                       CLI_COMMANDS, SETUP.chatgpt / SETUP.claude, firstRun()
//   src/ui/add-modal.js Cursor and VS Code deep links (same base64 / JSON encoding)
//   src/worker/landing.js LM Studio deep link
//
// Events: "tabchange" { tab }, "copy" { what, text, ok }.

const MCP_URL = "https://tooldrawer.app/mcp";
const MCP_NAME = "tooldrawer";
const CLAUDE_CONNECTORS_URL =
  "https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=ToolDrawer&connectorUrl=" +
  encodeURIComponent(MCP_URL);
const CHATGPT_PLUGINS_URL = "https://chatgpt.com/plugins";
export const CLI_COMMANDS = [
  { id: "claude-code", name: "Claude Code", cmd: "claude mcp add --transport http --scope user tooldrawer " + MCP_URL },
  { id: "codex", name: "Codex CLI", cmd: "codex mcp add tooldrawer --url " + MCP_URL },
  { id: "gemini", name: "Gemini CLI", cmd: "gemini mcp add --transport http tooldrawer " + MCP_URL },
];
const b64json = (obj) => btoa(JSON.stringify(obj));
export const LINKS = {
  mcp: MCP_URL,
  claude: CLAUDE_CONNECTORS_URL,
  chatgpt: CHATGPT_PLUGINS_URL,
  lmstudio: `lmstudio://add_mcp?name=${MCP_NAME}&config=${encodeURIComponent(b64json({ url: MCP_URL }))}`,
  cursor: `cursor://anysphere.cursor-deeplink/mcp/install?name=${MCP_NAME}&config=${b64json({ type: "http", url: MCP_URL })}`,
  vscode: `vscode:mcp/install?${encodeURIComponent(JSON.stringify({ name: MCP_NAME, type: "http", url: MCP_URL }))}`,
};

const TABS = ["chatgpt", "claude", "code"];
const TAB_NAMES = { chatgpt: "ChatGPT", claude: "Claude", code: "AI coding tool" };
const GOLD = [239, 201, 94];
const CLAUDE_FALLBACK = [217, 119, 87];

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t); };
const isMac = /mac|iphone|ipad/i.test(navigator.userAgentData?.platform || navigator.platform || navigator.userAgent);
const KEY_HINT = isMac ? "Press ⌘C to copy" : "Press Ctrl+C to copy";

// ---------------------------------------------------------------- logos

const LOGO_BASE = new URL("./logos/", import.meta.url);
const MARKS = {
  openai: { file: "openai.svg", tone: "mono" },
  claude: { file: "claude-color.svg", tone: "own" },
  cursor: { file: "cursor.svg", tone: "mono" },
  // The colour Codex file sits on a white tile. Drop the tile and keep the mark,
  // which is how the monochrome Codex icon looks.
  codex: { file: "codex-color.svg", tone: "mono", cut: 0.34, skip: (el) => /^#fff(fff)?$/i.test(el.getAttribute("fill") || "") },
};
const SCENES = {
  chatgpt: [{ mark: "openai", label: "ChatGPT" }],
  claude: [{ mark: "claude", label: "Claude" }],
  code: [{ mark: "cursor", label: "Cursor" }, { mark: "codex", label: "Codex" }],
};
const markCache = new Map();
function loadMark(id) {
  if (!markCache.has(id)) {
    markCache.set(id, (async () => {
      const m = MARKS[id];
      const res = await fetch(new URL(m.file, LOGO_BASE));
      if (!res.ok) throw Error("Could not load " + m.file + " (" + res.status + ")");
      const svg = new DOMParser().parseFromString(await res.text(), "image/svg+xml").documentElement;
      const rootRule = svg.getAttribute("fill-rule") || "nonzero";
      const paths = [...svg.querySelectorAll("path")]
        .filter((el) => !m.skip?.(el))
        .map((el) => {
          const fill = el.getAttribute("fill") || "";
          return { d: el.getAttribute("d"), rule: el.getAttribute("fill-rule") || rootRule, fill: /^#[0-9a-f]{3,8}$/i.test(fill) ? fill : null };
        });
      const vb = (svg.getAttribute("viewBox") || "0 0 24 24").trim().split(/[\s,]+/).map(Number);
      return { id, paths, vb, tone: m.tone };
    })());
  }
  return markCache.get(id);
}
// Inline SVG for buttons and tabs, from the same parsed path data.
function markSvg(mark, own) {
  const vb = mark.vb.join(" ");
  const paths = mark.paths.map((p) => `<path d="${esc(p.d)}" fill="${own && p.fill ? p.fill : "currentColor"}" fill-rule="${p.rule}"/>`).join("");
  return `<svg viewBox="${vb}" aria-hidden="true" focusable="false">${paths}</svg>`;
}

// Draw the mark at 6x the grid size, then average each cell's coverage and colour.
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

// The ToolDrawer T from the round 1 page; the two dots in row 1 are the gold drawer handle.
const TDOT = ["#######", "#######", "#######", "..###..", "..###..", "..###..", "..###..", "..###..", "..###.."];

class DotHero {
  constructor(canvas, host) {
    this.c = canvas;
    this.host = host;
    this.ctx = canvas.getContext("2d");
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

  async init(tab) {
    const ids = Object.keys(MARKS);
    const loaded = await Promise.all(ids.map(loadMark));
    this.marks = Object.fromEntries(loaded.map((m) => [m.id, m]));
    this.tab = this.host._tab || tab;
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
    const p = W >= 560 ? 5.5 : W >= 460 ? 5 : W >= 380 ? 4.5 : 4.2;
    const narrow = W < 460;
    const scene = SCENES[tab];
    const pairScene = scene.length > 1;
    // One logo uses the full pitch. Two logos share the row, so they use a finer
    // pitch at the same grid size to keep details like the Codex prompt legible.
    const N = narrow ? 25 : 27;
    const single = N * p;
    const mp = pairScene ? p * 0.8 : p;
    const box = N * mp;
    const span = scene.length * box + (scene.length - 1) * 3 * mp;
    const tp = p * 1.3, tw = 7 * tp, gap = 2 * p;
    const m = Math.max(14, W * 0.07);
    const link = clamp(W - 2 * m - span - tw - 2 * gap, 4 * p, 120);
    const x0 = (W - (span + gap + link + gap + tw)) / 2;
    const labelH = 32;
    const top = Math.max(8, (H - single - labelH) / 2);
    const cy = top + single / 2;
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
      glow: [...glowRgb, own ? 0.14 : 0.05], glowAt: { x: x0 + span / 2, y: cy, r: Math.max(single, span) * 0.85 },
      link: { x0: x0 + span + 1.6 * p, x1: tx - 1.2 * p, y: cy, s: p * 1.3 },
      T: { x: tx, y: cy - 4 * tp, p: tp },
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
    return { x, y, vx: 0, vy: 0, t, r: 0, a: 0, rgb: [...t.rgb], wake: 0, dying: false };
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
    if (v) { this.intro(); this.kick(); } else { this.stop(); this.last = 0; }
  }

  kick() {
    if (this.raf || !this.inView || document.hidden) return;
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
    const keep = [];
    for (const q of this.ps) {
      if (now >= q.wake) {
        for (let s = 0; s < sub; s++) {
          q.vx += (k * (q.t.x - q.x) - c * q.vx) * h;
          q.vy += (k * (q.t.y - q.y) - c * q.vy) * h;
          q.x += q.vx * h; q.y += q.vy * h;
        }
        q.r += (q.t.r - q.r) * f;
        q.a += (q.t.a - q.a) * f;
        q.rgb[0] += (q.t.rgb[0] - q.rgb[0]) * f;
        q.rgb[1] += (q.t.rgb[1] - q.rgb[1]) * f;
        q.rgb[2] += (q.t.rgb[2] - q.rgb[2]) * f;
        const moving = Math.abs(q.vx) + Math.abs(q.vy) > 1.2 || Math.abs(q.t.x - q.x) + Math.abs(q.t.y - q.y) > 0.25 ||
          Math.abs(q.t.a - q.a) > 0.01 || Math.abs(q.t.r - q.r) > 0.02 || Math.abs(q.t.rgb[0] - q.rgb[0]) > 1;
        if (moving) busy = true;
        else if (!q.dying) { q.x = q.t.x; q.y = q.t.y; q.vx = q.vy = 0; q.a = q.t.a; q.r = q.t.r; }
      } else busy = true;
      if (q.dying && q.a < 0.02 && now >= q.wake + 80) continue;
      keep.push(q);
    }
    this.ps = keep;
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
      const goal = { tx: this.L.T.x, lx0: this.L.link.x0, lx1: this.L.link.x1, gx: this.L.glowAt.x, ly: this.L.labelY };
      const g = 1 - Math.exp(-dt * 8);
      for (const key in goal) {
        const d = goal[key] - this.cur[key];
        if (Math.abs(d) > 0.15) { this.cur[key] += d * g; busy = true; } else this.cur[key] = goal[key];
      }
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
    if (!w) return;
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
      const grd = ctx.createRadialGradient(gx, g.y, 0, gx, g.y, g.r);
      const [r, gg, b, a] = this.glow;
      grd.addColorStop(0, `rgba(${r | 0},${gg | 0},${b | 0},${a})`);
      grd.addColorStop(1, `rgba(${r | 0},${gg | 0},${b | 0},0)`);
      ctx.fillStyle = grd;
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
      ctx.fillStyle = `rgb(${GOLD.join(",")})`;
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
        ctx.fillStyle = gold ? `rgb(${GOLD.join(",")})` : "#fff";
        ctx.beginPath(); ctx.arc(m.x, m.y, r * m.s, 0, 6.2832); ctx.fill();
      }
    }

    // the ToolDrawer T, handle flashes when the packet arrives
    const T = this.T;
    if (T) {
      const tIn = this.introAt && !rm ? clamp((now - this.introAt - 820) / 420) : 1;
      const arrive = rm ? clamp(1 - (now - this.flashAt) / 900) : (pu > 0.9 ? clamp(1 - (pu - 1) * pk.dur / 650) : 0) * (pk.hot ? 1 : 0.55);
      for (let cy = 0; cy < TDOT.length; cy++) {
        for (let cx = 0; cx < 7; cx++) {
          const on = TDOT[cy][cx] === "#";
          const slot = cy === 1 && (cx === 1 || cx === 2);
          const m = lens((this.cur?.tx ?? T.x) + (cx + 0.5) * T.p, T.y + cy * T.p);
          const x = m.x, y = m.y;
          const pop = smooth(0, 1, clamp(tIn * 1.6 - (cy / TDOT.length) * 0.6));
          if (!on) {
            ctx.globalAlpha = 0.075 * pop + 0.25 * m.g;
            ctx.fillStyle = m.g > 0.01 ? `rgb(${GOLD.join(",")})` : "#fff";
            ctx.beginPath(); ctx.arc(x, y, T.p * 0.15 * m.s, 0, 6.2832); ctx.fill();
            continue;
          }
          const ripple = arrive > 0 ? arrive * Math.max(0, 1 - Math.abs(cy - (1 - arrive) * 9) / 3) : 0;
          let r = T.p * 0.4 * (0.4 + 0.6 * pop) * m.s * (1 + 0.25 * ripple);
          if (slot) r *= 1 + 0.4 * arrive;
          ctx.globalAlpha = pop * (slot ? 1 : 0.94);
          ctx.fillStyle = slot ? `rgb(${GOLD.join(",")})` : "#fff";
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
      let r = q.r, a = q.a, x = q.x, y = q.y, rgb = q.rgb;
      const m = lens(x, y);
      if (m.g > 0) { x = m.x; y = m.y; r *= m.s; a = a + (1 - a) * 0.5 * m.g; }
      if (shimmer >= 0) {
        const u = (q.x - B.x + (q.y - B.y)) / B.span;
        const s = shimmer * 1.5 - 0.25;
        const b = Math.max(0, 1 - Math.abs(u - s) / 0.07);
        if (b > 0) { r *= 1 + 0.2 * b; a = a + (1 - a) * 0.6 * b; rgb = [rgb[0] + (255 - rgb[0]) * 0.3 * b, rgb[1] + (255 - rgb[1]) * 0.3 * b, rgb[2] + (255 - rgb[2]) * 0.3 * b]; }
      }
      ctx.globalAlpha = Math.min(1, a);
      ctx.fillStyle = `rgb(${rgb[0] | 0},${rgb[1] | 0},${rgb[2] | 0})`;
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
    if (T) drawLabels([{ text: "ToolDrawer", x: (this.cur?.tx ?? T.x) + 3.5 * T.p, y: this.cur?.ly ?? this.L.labelY, fixed: true }], 1);
    ctx.globalAlpha = 1;
  }
}

// ---------------------------------------------------------------- markup

const ICON_COPY =
  '<svg class="i-idle" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2.2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
const ICON_DONE =
  '<svg class="i-done" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path pathLength="1" d="M4.5 12.8l4.6 4.5L19.5 6.8"/></svg>';
const ICON_OUT =
  '<svg class="out" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M8 16 16 8M9.5 8H16v6.5"/></svg>';
const ICON_TERM =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M4.5 7.5 9 12l-4.5 4.5M12 17h7.5"/></svg>';

function copyButton({ id, text, label, name, big = false }) {
  return `<button type="button" class="copy${big ? " big" : ""}" data-text="${esc(text)}" data-for="${id}" data-what="${esc(name)}" aria-label="${esc("Copy " + name)}">
    <span class="ico" aria-hidden="true">${ICON_COPY}${ICON_DONE}</span>
    <span class="lbl" aria-hidden="true"><span class="l-idle">${esc(label)}</span><span class="l-done">Copied</span><span class="l-sel">Selected</span></span>
    <span class="tip" aria-hidden="true">${esc(KEY_HINT)}</span>
  </button>`;
}

function template() {
  const cmds = CLI_COMMANDS.map((c, i) => `
        <li style="--i:${i + 2}">
          <span class="cmd-name">${esc(c.name)}</span>
          <code id="cmd-${c.id}" class="sel" tabindex="0">${c.cmd.split(" ").map((t) => `<span class="tk">${esc(t)}</span>`).join(" ")}</code>
          ${copyButton({ id: "cmd-" + c.id, text: c.cmd, label: "Copy", name: c.name + " command" })}
        </li>`).join("");
  return `
<section class="sec" aria-labelledby="addTitle">
  <div class="intro">
    <h2 id="addTitle">Add to your AI<span class="soft">Then just ask.</span></h2>
    <p class="sec-copy">ToolDrawer is an MCP app. Your AI opens the tool right in the chat, and you use the controls yourself.</p>
    <p class="sec-copy">Try asking <span class="say">“Use ToolDrawer to read this draft aloud.”</span></p>
    <p class="fine"><i aria-hidden="true"></i>ToolDrawer is free. Your chat plan may limit access.</p>
  </div>

  <div class="card">
    <div class="tabs" role="tablist" aria-label="Choose your AI">
      <span class="thumb" aria-hidden="true"></span>
      ${TABS.map((t) => `<button type="button" class="tab" role="tab" id="tab-${t}" data-tab="${t}" aria-controls="panel-${t}" aria-selected="false" tabindex="-1"><span class="tico" data-mark="${t}" aria-hidden="true">${t === "code" ? ICON_TERM : ""}</span><span>${TAB_NAMES[t]}</span></button>`).join("")}
    </div>

    <div class="hero" aria-hidden="true"><canvas></canvas></div>

    <div class="stage">
      <div class="panel" role="tabpanel" id="panel-chatgpt" aria-labelledby="tab-chatgpt" hidden>
        <div class="urlbox" style="--i:0">
          <code id="url-chatgpt" class="sel" tabindex="0">${MCP_URL}</code>
          ${copyButton({ id: "url-chatgpt", text: MCP_URL, label: "Copy URL", name: "URL", big: true })}
        </div>
        <ol class="steps">
          <li style="--i:1"><span><a class="inl" href="${esc(CHATGPT_PLUGINS_URL)}" target="_blank" rel="noopener noreferrer">Open ChatGPT${ICON_OUT}</a> on the web. Choose <b>+</b> → <b>Add custom MCP server</b>.</span></li>
          <li style="--i:2"><span>Name it <b>ToolDrawer</b>, paste the URL, and choose <b>No authentication</b>.</span></li>
          <li style="--i:3"><span>Read the warning. Choose <b>Create as a plugin</b>, then <b>Install</b>.</span></li>
        </ol>
        <p class="note" style="--i:4">In a new chat, type <b>@</b> and select ToolDrawer. For a private draft, paste the text directly into the tool.</p>
      </div>

      <div class="panel" role="tabpanel" id="panel-claude" aria-labelledby="tab-claude" hidden>
        <a class="btn primary block xl" style="--i:0" href="${esc(CLAUDE_CONNECTORS_URL)}" target="_blank" rel="noopener noreferrer" data-celebrate>
          <span class="bmark claude" data-mark="claude" aria-hidden="true"></span><span>Add to Claude</span>${ICON_OUT}
        </a>
        <p class="then" style="--i:1">Then choose <b>Continue</b> → <b>No sign-in</b> → <b>Add</b>.</p>
        <div class="alt" style="--i:2">
          <p>Form didn’t open? Go to <b>Customize</b> → <b>Connectors</b> → <b>Add custom connector</b>. Enter ToolDrawer and this URL.</p>
          <div class="mini">
            <code id="url-claude" class="sel" tabindex="0">${MCP_URL}</code>
            ${copyButton({ id: "url-claude", text: MCP_URL, label: "Copy URL", name: "URL" })}
          </div>
        </div>
        <p class="note" style="--i:3">Turn on ToolDrawer in chat. Your workspace may require an owner to add the connector.</p>
      </div>

      <div class="panel" role="tabpanel" id="panel-code" aria-labelledby="tab-code" hidden>
        <div class="oneclick" style="--i:0">
          <a class="btn primary" href="${esc(LINKS.cursor)}" rel="noopener" data-celebrate data-app="cursor"><span>Add to Cursor</span>${ICON_OUT}</a>
          <a class="btn primary" href="${esc(LINKS.vscode)}" rel="noopener" data-celebrate data-app="vscode"><span>Add to VS Code</span>${ICON_OUT}</a>
        </div>
        <p class="or" style="--i:1"><span>or paste one line in your terminal</span></p>
        <ul class="cmds">${cmds}
        </ul>
        <div class="alt" style="--i:5">
          <p><a class="inl" href="${esc(LINKS.lmstudio)}" data-celebrate data-app="lmstudio">Add to LM Studio${ICON_OUT}</a> or set up an HTTP server named <b>tooldrawer</b> with this URL. No sign-in needed.</p>
          <div class="mini">
            <code id="url-code" class="sel" tabindex="0">${MCP_URL}</code>
            ${copyButton({ id: "url-code", text: MCP_URL, label: "Copy URL", name: "URL" })}
          </div>
        </div>
      </div>
    </div>
  </div>
  <p class="sr" role="status" aria-live="polite"></p>
  <div class="fx" aria-hidden="true"></div>
</section>`;
}

const CSS = `
:host{
  display:block;position:relative;container:addai/inline-size;
  --bg:#08090a;--panel:#121316;--panel2:#18191d;--raise:#1d1e23;--hover:#26272d;--well:#0d0e10;
  --line:rgba(255,255,255,.07);--line2:rgba(255,255,255,.11);--line3:rgba(255,255,255,.18);
  --text:#eeeef0;--mid:#c0c0c5;--dim:#9c9ca4;--faint:#8b8b94;
  --gold:#efc95e;--gold-a:rgba(239,201,94,.14);--gold-b:rgba(239,201,94,.5);
  --claude:#d97757;
  --ease:cubic-bezier(.16,1,.3,1);--spring:cubic-bezier(.34,1.56,.64,1);
  --mono:ui-monospace,"SF Mono",SFMono-Regular,Menlo,Consolas,monospace;
  color:var(--text);font-family:"Inter",ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;
  font-size:16px;line-height:1.55;letter-spacing:-.018em;-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale;
}
:host([hidden]){display:none}
*,*::before,*::after{box-sizing:border-box}
p{margin:0}
svg{display:block}
a{color:inherit;text-decoration:none}
button{font:inherit;color:inherit;letter-spacing:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;-webkit-tap-highlight-color:transparent}
::selection{background:rgba(239,201,94,.34);color:#fff}
:focus-visible{outline:2px solid var(--gold);outline-offset:3px;border-radius:10px}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap}

/* layout: stacked until the host is wide enough to split */
.sec{position:relative;display:grid;grid-template-columns:minmax(0,1fr);row-gap:34px}
.intro,.card{width:100%;max-width:640px;margin:0 auto}
/* A host page can line the card up with its own columns: --td-add-card and --td-add-gap. */
@container addai (min-width:957px){
  .sec{grid-template-columns:minmax(0,1fr) minmax(0,var(--td-add-card,620px));column-gap:var(--td-add-gap,clamp(40px,5cqi,64px));align-items:start}
  .intro,.card{max-width:none;margin:0}
}

/* heading block */
h2{font-size:clamp(34px,4cqi,48px);line-height:1.05;letter-spacing:-.042em;font-weight:600;margin:0 0 18px}
h2 .soft{display:block;color:#85858d}
.sec-copy{font-size:17px;color:var(--mid);max-width:420px}
.sec-copy + .sec-copy{margin-top:14px}
.say{color:var(--text)}
.fine{display:flex;align-items:center;gap:9px;margin-top:20px;color:var(--dim);font-size:14px}
.fine i{width:6px;height:6px;border-radius:50%;background:var(--gold);flex:none}

/* card */
.card{container:card/inline-size;position:relative;background:var(--panel);border:1px solid var(--line2);border-radius:18px;box-shadow:inset 0 1px 0 rgba(255,255,255,.04),0 30px 70px -40px rgba(0,0,0,.8)}
.tabs{position:relative;display:flex;gap:4px;padding:8px;border-bottom:1px solid var(--line)}
.thumb{position:absolute;left:0;top:8px;height:44px;width:0;border-radius:11px;background:var(--raise);box-shadow:inset 0 1px 0 rgba(255,255,255,.05);transition:transform .5s var(--ease),width .5s var(--ease);pointer-events:none}
.thumb::after{content:"";position:absolute;left:50%;bottom:5px;width:14px;height:2px;margin-left:-7px;border-radius:2px;background:var(--gold)}
.thumb.still{transition:none}
.tab{position:relative;display:inline-flex;align-items:center;gap:8px;min-height:44px;padding:0 15px;border-radius:11px;font-size:14.5px;font-weight:540;color:var(--dim);white-space:nowrap;transition:color .2s}
.tab:hover{color:var(--text)}
.tab[aria-selected="true"]{color:var(--text)}
.tab:focus-visible{outline-offset:-2px}
.tico{display:inline-grid;place-items:center;width:16px;height:16px;flex:none;opacity:.85}
.tico svg{width:16px;height:16px}
.tab[data-tab="claude"] .tico{color:var(--claude);opacity:1}
.tab[aria-selected="true"] .tico{opacity:1}

.hero{position:relative;height:214px;border-bottom:1px solid var(--line);overflow:hidden;border-radius:0}
.hero canvas{position:absolute;inset:0;width:100%;height:100%;touch-action:pan-y;-webkit-tap-highlight-color:transparent}

.stage{position:relative}
.panel{padding:20px 20px 20px}
.panel[hidden]{display:none}
.panel.enter > :not(.steps):not(.cmds), .panel.enter .steps > li, .panel.enter .cmds > li{animation:rise .55s var(--ease) both;animation-delay:calc(var(--i, 0) * 45ms)}
@keyframes rise{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}

/* buttons */
.btn{position:relative;display:inline-flex;align-items:center;justify-content:center;gap:10px;min-height:52px;padding:0 22px;border-radius:14px;font-size:16px;font-weight:600;letter-spacing:-.02em;white-space:nowrap;user-select:none;-webkit-user-select:none;transition:background-color .2s,box-shadow .3s,transform .18s var(--ease)}
.btn.primary{background:var(--text);color:#0a0a0b}
.btn.primary:hover{background:#fff;box-shadow:0 10px 30px -12px rgba(255,255,255,.35)}
.btn:active{transform:scale(.97)}
.btn.block{display:flex;width:100%}
.btn.xl{min-height:56px;font-size:17px}
.btn .out{width:17px;height:17px;flex:none;transition:transform .3s var(--ease)}
.btn:hover .out{transform:translate(2px,-2px)}
.btn.primary[href^="https://claude.ai"]:hover{box-shadow:0 10px 34px -12px rgba(217,119,87,.6)}
.bmark{display:inline-grid;place-items:center;width:20px;height:20px;flex:none}
.bmark svg{width:20px;height:20px}
.btn.xl .bmark{transition:transform .6s var(--ease)}
.btn.xl:hover .bmark{transform:rotate(60deg)}

/* copy button: icon morphs into a check, label slides, gold flash */
.copy{position:relative;display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:44px;min-width:44px;padding:0 14px;border-radius:10px;background:var(--raise);color:var(--text);font-size:14px;font-weight:560;white-space:nowrap;flex:none;user-select:none;-webkit-user-select:none;transition:background-color .25s,color .25s,box-shadow .25s,transform .18s var(--ease)}
.copy:hover{background:var(--hover)}
.copy:active{transform:scale(.95)}
.copy.big{min-height:50px;padding:0 20px;border-radius:12px;background:var(--text);color:#0a0a0b;font-size:15.5px;font-weight:600}
.copy.big:hover{background:#fff}
.copy.copied{background:var(--gold-a);color:var(--gold);box-shadow:inset 0 0 0 1px var(--gold-b)}
.copy.big.copied{background:var(--gold);color:#0a0a0b;box-shadow:0 8px 28px -10px rgba(239,201,94,.6)}
.copy.selected{box-shadow:inset 0 0 0 1px var(--line3)}
.copy.pop{animation:pop .5s var(--ease)}
@keyframes pop{0%{transform:scale(.94)}45%{transform:scale(1.045)}100%{transform:scale(1)}}
.ico{position:relative;width:18px;height:18px;flex:none}
.ico svg{position:absolute;inset:0;width:18px;height:18px;transition:opacity .2s,transform .45s var(--spring)}
.ico .i-done{opacity:0;transform:scale(.4) rotate(-25deg)}
.ico .i-done path{stroke-dasharray:1;stroke-dashoffset:1;transition:stroke-dashoffset .34s .07s var(--ease)}
.copied .ico .i-idle{opacity:0;transform:scale(.45) rotate(14deg)}
.copied .ico .i-done{opacity:1;transform:none}
.copied .ico .i-done path{stroke-dashoffset:0}
.lbl{display:grid;text-align:left}
.lbl > span{grid-area:1/1;transition:opacity .12s,transform .4s var(--ease)}
.lbl .l-done,.lbl .l-sel{opacity:0;transform:translateY(7px)}
.copied .lbl .l-idle,.selected .lbl .l-idle{opacity:0;transform:translateY(-7px)}
.copied .lbl .l-done,.selected .lbl .l-sel{opacity:1;transform:none;transition:opacity .2s .09s,transform .45s .06s var(--spring)}
.tip{position:absolute;right:0;bottom:calc(100% + 8px);padding:6px 10px;border-radius:8px;background:#2a2b31;color:var(--text);font-size:13px;font-weight:540;white-space:nowrap;box-shadow:0 8px 24px -8px rgba(0,0,0,.6);opacity:0;transform:translateY(4px);transition:opacity .2s,transform .3s var(--ease);pointer-events:none}
.selected .tip{opacity:1;transform:none}

/* selectable code */
code{font-family:var(--mono);letter-spacing:0}
.sel{position:relative;user-select:all;-webkit-user-select:all;cursor:text;border-radius:6px}
.sel.flash{background-image:linear-gradient(100deg,transparent 0 35%,rgba(239,201,94,.32) 50%,transparent 65% 100%);background-size:300% 100%;background-repeat:no-repeat;animation:sweep .7s var(--ease) both}
@keyframes sweep{from{background-position:100% 0}to{background-position:0 0}}

/* ChatGPT */
.urlbox{display:flex;align-items:center;gap:10px;padding:6px 6px 6px 18px;border-radius:16px;background:var(--well);border:1px solid var(--line)}
.urlbox code{flex:1;min-width:0;font-size:15.5px;font-weight:500;line-height:1.3;color:var(--text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:4px 0}
.steps{list-style:none;margin:14px 0 0;padding:0;counter-reset:s}
.steps li{display:grid;grid-template-columns:26px minmax(0,1fr);gap:12px;padding:11px 0;border-top:1px solid var(--line);font-size:15px;line-height:1.5;color:var(--mid)}
.steps li:first-child{border-top:0}
.steps li::before{counter-increment:s;content:counter(s);width:26px;height:26px;border-radius:50%;border:1px solid var(--line2);display:grid;place-items:center;font-size:13px;font-weight:600;color:var(--text);font-variant-numeric:tabular-nums;margin-top:-1px}
.steps b,.then b,.note b,.alt b{color:var(--text);font-weight:580}
.inl{display:inline-flex;align-items:center;gap:3px;color:var(--text);font-weight:580;text-decoration:underline;text-decoration-color:var(--line3);text-underline-offset:3px;padding:12px 0;margin:-12px 0;transition:text-decoration-color .2s}
.inl:hover{text-decoration-color:var(--gold)}
.inl .out{width:14px;height:14px}
.note{margin-top:6px;padding-top:14px;border-top:1px solid var(--line);font-size:14px;line-height:1.5;color:var(--dim)}

/* Claude */
.then{margin-top:14px;text-align:center;font-size:15px;color:var(--mid)}
.alt{margin-top:20px;padding-top:16px;border-top:1px solid var(--line)}
.alt p{font-size:14px;line-height:1.5;color:var(--dim);margin-bottom:10px}
.mini{display:flex;align-items:center;gap:8px;padding:4px 4px 4px 14px;border-radius:13px;background:var(--well);border:1px solid var(--line)}
.mini code{flex:1;min-width:0;font-size:14px;font-weight:500;line-height:1.3;color:var(--mid);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:3px 0}
#panel-claude .note{margin-top:16px}

/* AI coding tool */
.oneclick{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.oneclick .btn{width:100%}
.or{display:flex;align-items:center;gap:12px;margin:18px 0 10px;font-size:13.5px;color:var(--dim)}
.or::before,.or::after{content:"";flex:1;height:1px;background:var(--line)}
.cmds{list-style:none;margin:0;padding:0;border-radius:14px;background:var(--well);border:1px solid var(--line)}
.cmds li{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;column-gap:12px;row-gap:3px;padding:10px 8px 10px 14px;border-top:1px solid var(--line)}
.cmds li:first-child{border-top:0}
.cmd-name{grid-column:1;font-size:13px;font-weight:580;color:var(--dim);letter-spacing:-.01em}
.cmds code{grid-column:1;font-size:13px;font-weight:500;line-height:1.55;color:var(--text)}
.cmds .tk{white-space:nowrap}
.cmds code::before{content:"$ ";color:var(--faint);user-select:none;-webkit-user-select:none}
.cmds .copy{grid-column:2;grid-row:1 / span 2}
#panel-code .alt{margin-top:18px}

/* burst */
.fx{position:absolute;inset:0;pointer-events:none;overflow:visible;z-index:5}
.fx i{position:absolute;left:0;top:0;border-radius:50%;will-change:transform,opacity}
.fx .wave{background:none;box-shadow:0 0 0 1.5px rgba(239,201,94,.85),0 0 18px rgba(239,201,94,.25)}

/* narrow cards */
@container card (max-width:520px){
  .hero{height:178px}
  .panel{padding:16px 16px 18px}
  .tab{padding:0 12px}
}
@container card (max-width:440px){
  .tico{display:none}
  .tabs{gap:2px;padding:8px 6px}
  .tab{padding:0 11px;font-size:14px}
  .thumb{top:8px}
  .urlbox{flex-direction:column;align-items:stretch;gap:6px;padding:12px 6px 6px}
  .urlbox code{text-align:center;padding:2px 8px 4px}
  .urlbox .copy{width:100%}
  .oneclick{grid-template-columns:1fr}
  .steps li{font-size:14.5px}
  .mini code{font-size:13px}
  .mini .copy{padding:0;width:44px}
  .mini .copy .lbl{display:none}
  .mini .copy .tip{right:-4px}
  .cmds li{padding:6px 6px 12px 14px;row-gap:2px}
  .cmd-name{grid-row:1;align-self:center}
  .cmds .copy{grid-column:2;grid-row:1}
  .cmds code{grid-column:1 / -1;grid-row:2;padding-right:8px}
}
@media (prefers-reduced-motion:reduce){
  *,*::before,*::after{animation-duration:.001ms!important;animation-delay:0s!important;transition-duration:.001ms!important;transition-delay:0s!important}
}
`;

// ---------------------------------------------------------------- element

class TdAddToAi extends HTMLElement {
  static get observedAttributes() { return ["tab"]; }

  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._tab = null;
    this._built = false;
    this._mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    this._rm = this._mq.matches;
  }

  get tab() { return this._tab; }
  set tab(v) { this.select(v); }

  connectedCallback() {
    if (!this._built) this.build();
    this._io = new IntersectionObserver((entries) => {
      for (const e of entries) this.hero.setVisible(e.isIntersecting);
    }, { rootMargin: "80px 0px 80px 0px", threshold: 0.01 });
    this._io.observe(this.$(".hero"));
    this._ro = new ResizeObserver(() => { this.hero.resize(); this.moveThumb(true); });
    this._ro.observe(this.$(".hero"));
    this._ro.observe(this.$(".tabs"));
    this._onHash = () => { const t = /^#add-(chatgpt|claude|code)$/.exec(location.hash)?.[1]; if (t) this.select(t); };
    window.addEventListener("hashchange", this._onHash);
    this._onVis = () => { if (document.hidden) this.hero.stop(); else this.hero.kick(); };
    document.addEventListener("visibilitychange", this._onVis);
    this._onMq = (e) => { this._rm = e.matches; this.hero.kick(); };
    this._mq.addEventListener?.("change", this._onMq);
  }

  disconnectedCallback() {
    this._io?.disconnect(); this._ro?.disconnect();
    window.removeEventListener("hashchange", this._onHash);
    document.removeEventListener("visibilitychange", this._onVis);
    this._mq.removeEventListener?.("change", this._onMq);
    this.hero?.stop();
  }

  attributeChangedCallback(name, _old, val) {
    if (name === "tab" && this._built && val) this.select(val);
  }

  $(s) { return this.shadowRoot.querySelector(s); }
  $$(s) { return [...this.shadowRoot.querySelectorAll(s)]; }

  build() {
    this._built = true;
    ensureInter();
    const root = this.shadowRoot;
    root.innerHTML = `<style>${CSS}</style>${template()}`;
    this.tabs = this.$$('[role="tab"]');
    this.stage = this.$(".stage");
    this.fx = this.$(".fx");
    this.status = this.$('[role="status"]');
    this.hero = new DotHero(this.$(".hero canvas"), this);

    const fromHash = /^#add-(chatgpt|claude|code)$/.exec(location.hash)?.[1];
    const first = TABS.includes(this.getAttribute("tab")) ? this.getAttribute("tab") : fromHash || "chatgpt";
    this.select(first, { instant: true });

    this.$(".tabs").addEventListener("click", (e) => {
      const b = e.target.closest('[role="tab"]');
      if (b) this.select(b.dataset.tab);
    });
    this.$(".tabs").addEventListener("keydown", (e) => {
      const i = TABS.indexOf(this._tab);
      let n = -1;
      if (e.key === "ArrowRight" || e.key === "ArrowDown") n = (i + 1) % TABS.length;
      else if (e.key === "ArrowLeft" || e.key === "ArrowUp") n = (i - 1 + TABS.length) % TABS.length;
      else if (e.key === "Home") n = 0;
      else if (e.key === "End") n = TABS.length - 1;
      if (n < 0) return;
      e.preventDefault();
      this.select(TABS[n], { focus: true });
    });
    root.addEventListener("click", (e) => {
      const btn = e.target.closest("button.copy");
      if (btn) { this.copy(btn); return; }
      const go = e.target.closest("a[data-celebrate]");
      if (go) { this.burst(go, { big: true }); this.hero.celebrate(); }
    });

    this.hero.init(this._tab).then(() => {
      // Inline marks for the tabs and the Claude button, from the same SVG files.
      for (const el of this.$$('[data-mark="chatgpt"]')) el.innerHTML = markSvg(this.hero.marks.openai, false);
      for (const el of this.$$('[data-mark="claude"]')) el.innerHTML = markSvg(this.hero.marks.claude, true);
      this.moveThumb(true);
    }).catch((err) => console.warn("td-add-to-ai:", err.message));
    requestAnimationFrame(() => this.moveThumb(true));
    document.fonts?.ready?.then(() => { this.moveThumb(true); this.hero.kick(); });
  }

  select(tab, { focus = false, instant = false } = {}) {
    if (!TABS.includes(tab)) return;
    const btn = this.$("#tab-" + tab);
    if (tab === this._tab) { if (focus) btn.focus(); return; }
    const first = this._tab == null;
    const animate = !first && !instant && !this._rm;
    const h0 = animate ? this.stage.offsetHeight : 0;
    this._tab = tab;
    for (const b of this.tabs) {
      const on = b.dataset.tab === tab;
      b.setAttribute("aria-selected", on ? "true" : "false");
      b.tabIndex = on ? 0 : -1;
      this.$("#" + b.getAttribute("aria-controls")).hidden = !on;
    }
    if (this.getAttribute("tab") !== tab) this.setAttribute("tab", tab);
    this.moveThumb(!animate);
    this.hero?.setTab(tab);
    if (animate) {
      const panel = this.$("#panel-" + tab);
      panel.classList.remove("enter");
      void panel.offsetWidth;
      panel.classList.add("enter");
      clearTimeout(this._enterT);
      this._enterT = setTimeout(() => panel.classList.remove("enter"), 900);
      const h1 = this.stage.offsetHeight;
      if (h0 && h0 !== h1) {
        this._stageAnim?.cancel();
        this.stage.style.overflow = "hidden";
        this._stageAnim = this.stage.animate([{ height: h0 + "px" }, { height: h1 + "px" }], { duration: 420, easing: "cubic-bezier(.16,1,.3,1)" });
        this._stageAnim.onfinish = this._stageAnim.oncancel = () => { this.stage.style.overflow = ""; };
      }
    }
    if (focus) btn.focus();
    if (!first) this.dispatchEvent(new CustomEvent("tabchange", { detail: { tab }, bubbles: true, composed: true }));
  }

  moveThumb(still) {
    const thumb = this.$(".thumb");
    const b = this.$("#tab-" + this._tab);
    if (!thumb || !b || !b.offsetWidth) return;
    thumb.classList.toggle("still", !!still);
    thumb.style.width = b.offsetWidth + "px";
    thumb.style.transform = `translate(${b.offsetLeft}px, ${b.offsetTop - 8}px)`;
    if (still) { void thumb.offsetWidth; thumb.classList.remove("still"); }
  }

  async copy(btn) {
    const text = btn.dataset.text;
    const target = this.shadowRoot.getElementById(btn.dataset.for);
    let ok = false;
    // 1. Async clipboard. 2. Legacy copy from an off-screen textarea. 3. Select the text for the person.
    try {
      if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); ok = true; }
    } catch { ok = false; }
    if (!ok) ok = legacyCopy(text, btn);
    clearTimeout(btn._t);
    btn.classList.remove("copied", "selected", "pop");
    void btn.offsetWidth;
    if (ok) {
      btn.classList.add("copied", "pop");
      target?.classList.remove("flash"); void target?.offsetWidth; target?.classList.add("flash");
      this.say("Copied " + btn.dataset.what + ".");
      this.burst(btn, { big: btn.classList.contains("big") });
      this.hero.celebrate();
      btn._t = setTimeout(() => { btn.classList.remove("copied", "pop"); target?.classList.remove("flash"); }, 1900);
    } else {
      btn.classList.add("selected");
      if (target) selectText(target);
      this.say("Selected. " + KEY_HINT + ".");
      btn._t = setTimeout(() => btn.classList.remove("selected"), 3200);
    }
    this.dispatchEvent(new CustomEvent("copy", { detail: { what: btn.dataset.what, text, ok }, bubbles: true, composed: true }));
  }

  say(msg) {
    this.status.textContent = "";
    requestAnimationFrame(() => { this.status.textContent = msg; });
  }

  // The button sheds gold dots from its outline while the outline itself ripples out.
  burst(el, { big = false } = {}) {
    if (this._rm || !el) return;
    const box = this.fx.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const w = r.width, h = r.height, x0 = r.left - box.left, y0 = r.top - box.top;
    const radius = getComputedStyle(el).borderRadius;
    const wave = document.createElement("i");
    wave.className = "wave";
    wave.style.cssText = `left:${x0}px;top:${y0}px;width:${w}px;height:${h}px;border-radius:${radius}`;
    this.fx.appendChild(wave);
    wave.animate([
      { transform: "scale(1)", opacity: 0.9 },
      { transform: `scale(${1 + 22 / w},${1 + 22 / h})`, opacity: 0 },
    ], { duration: 560, easing: "cubic-bezier(.16,1,.3,1)" }).onfinish = () => wave.remove();
    const P = 2 * (w + h);
    const n = Math.round(clamp(P / (big ? 19 : 14), 16, 36));
    // Keep every spark inside the viewport so a burst never adds sideways scroll.
    const vw = document.documentElement.clientWidth;
    const minX = 4 - box.left, maxX = vw - box.left - 10;
    for (let i = 0; i < n; i++) {
      // Walk the outline evenly: top, right, bottom, left, each with its outward normal.
      let t = ((i + Math.random() * 0.7) / n) * P, px, py, nx, ny;
      if (t < w) { px = t; py = 0; nx = 0; ny = -1; }
      else if ((t -= w) < h) { px = w; py = t; nx = 1; ny = 0; }
      else if ((t -= h) < w) { px = w - t; py = h; nx = 0; ny = 1; }
      else { t -= w; px = 0; py = h - t; nx = -1; ny = 0; }
      // Spray a little sideways, more so near the corners.
      const side = (Math.random() - 0.5) * 1.1 + (nx ? (py - h / 2) / h : (px - w / 2) / w) * 0.9;
      let dx = nx + (ny ? side : 0), dy = ny + (nx ? side : 0);
      const len = Math.hypot(dx, dy); dx /= len; dy /= len;
      let travel = (big ? 22 : 16) + Math.random() * (big ? 30 : 22);
      const sx = x0 + px;
      if (dx > 0 && sx + dx * travel > maxX) travel = Math.max(2, (maxX - sx) / dx);
      if (dx < 0 && sx + dx * travel < minX) travel = Math.max(2, (minX - sx) / dx);
      const size = 3 + Math.random() * (big ? 3.8 : 3);
      const white = i % 6 === 2;
      const s = document.createElement("i");
      s.style.cssText = `left:${x0 + px - size / 2}px;top:${y0 + py - size / 2}px;width:${size}px;height:${size}px;background:${white ? "#fff6dc" : "#efc95e"}`;
      this.fx.appendChild(s);
      const fall = 6 + Math.random() * 10;
      // Shoot out fast, then hang and drift down while fading.
      s.animate([
        { transform: "translate(0,0) scale(.4)", opacity: 1, easing: "cubic-bezier(.12,.85,.3,1)" },
        { transform: `translate(${dx * travel * 0.78}px,${dy * travel * 0.78}px) scale(1.1)`, opacity: 1, offset: 0.32, easing: "cubic-bezier(.4,0,.7,1)" },
        { transform: `translate(${dx * travel * 0.92}px,${dy * travel * 0.92 + fall * 0.5}px) scale(.8)`, opacity: 0.85, offset: 0.66 },
        { transform: `translate(${dx * travel}px,${dy * travel + fall}px) scale(.25)`, opacity: 0 },
      ], { duration: 820 + Math.random() * 320, delay: Math.random() * 40 }).onfinish = () => s.remove();
    }
  }
}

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
  const range = document.createRange();
  range.selectNodeContents(el);
  sel.removeAllRanges();
  sel.addRange(range);
}

// Shadow DOM ignores @font-face, so register Inter on the document if the page hasn't.
function ensureInter() {
  try {
    for (const f of document.fonts) if (f.family.replace(/["']/g, "") === "Inter") return;
    const face = new FontFace("Inter", `url("${new URL("/fonts/inter.woff2", import.meta.url)}") format("woff2")`, { weight: "100 900", style: "normal", display: "swap" });
    document.fonts.add(face);
    face.load().catch(() => {});
  } catch { /* fonts API missing: system font fallback */ }
}

if (!customElements.get("td-add-to-ai")) customElements.define("td-add-to-ai", TdAddToAi);
export { TdAddToAi };
