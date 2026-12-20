// Tumble. Positions depend on elapsed time, including occlusion, so any frame can be revisited.
{
  const root = document.documentElement;
  const brand = document.querySelector("button.brand");
  const headWord = brand.querySelector(".td-wordmark");
  const template = document.getElementById("tumble");
  const stage = template.content.querySelector("svg");
  const tools = ["voice", "transcribe", "cutout", "clean-audio", "upscale", "youtube", "spreadsheet", "clip", "redact"];
  template.remove();
  const params = new URLSearchParams(location.search);
  const drift = params.get("opening") === "drift";
  const cascade = params.get("opening") === "cascade";
  const handle = headWord.querySelector(".td-handle");
  handle.setAttribute("fill", "#f3c443");
  handle.setAttribute("stroke", "#f3c443");
  const NS = 'http://www.w3.org/2000/svg';
  const K = 32 / 164;                  // drawer units per brand T unit (the folded T is 32 drawer units tall)
  const BAR = 39 * K, STEM = 46 * K, CORNER = 7 * K;
  const TAN8 = Math.tan(8 * Math.PI / 180);
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');

  /* ---------- timeline (ms) ---------- */
  const A = {
    fadeLen: 300,
    rattle0: 150, rattleLen: 210,      // something inside wants out
    jerk: 360,                         // lift before the first launch
    launch0: 565, launchStep: drift ? 76 : cascade ? 64 : 57,      // nine tiles pop over the lip, outermost first
    close0: drift ? 1900 : 1710, closeLen: 245,       // the empty tray slides home once the last tile has dropped past the lip
    fold0: drift ? 2145 : 1955, foldLen: 560,         // turns to face us and folds into the T
    crouch: 80, hopLen: 400, squashLen: 150,
    flipLead: 30, flipStep: 42, flipLen: 300,
    dockGap: 170, dockLen: 720,        // a beat to read the word, then it lifts
  };
  A.fold1 = A.fold0 + A.foldLen;
  A.hop0 = A.fold1 + A.crouch;
  A.land = A.hop0 + A.hopLen;                          // the T touches down at the head of the row
  A.flip0 = A.land + A.flipLead;
  A.flipEnd = A.flip0 + 8 * A.flipStep + A.flipLen;
  A.dock0 = A.flipEnd + A.dockGap;
  A.dock1 = A.dock0 + A.dockLen;                       // the word lands in the header

  /* ---------- math ---------- */
  const clamp01 = v => v < 0 ? 0 : v > 1 ? 1 : v;
  const mix = (a, b, u) => a + (b - a) * u;
  const smooth = u => u * u * (3 - 2 * u);
  const phase = (t, s, len) => smooth(clamp01((t - s) / len));
  const outCubic = u => 1 - Math.pow(1 - u, 3);
  function bezier(x1, y1, x2, y2) {
    const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
    const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
    const sx = u => ((ax * u + bx) * u + cx) * u, sy = u => ((ay * u + by) * u + cy) * u;
    return x => {
      if (x <= 0) return 0; if (x >= 1) return 1;
      let u = x;
      for (let i = 0; i < 6; i++) {
        const err = sx(u) - x;
        if (Math.abs(err) < 1e-7) return sy(u);
        const d = (3 * ax * u + 2 * bx) * u + cx;
        if (Math.abs(d) < 1e-6) break;
        u -= err / d;
      }
      let lo = 0, hi = 1; u = x;
      for (let i = 0; i < 36; i++) { if (sx(u) < x) lo = u; else hi = u; u = (lo + hi) / 2; }
      return sy(u);
    };
  }
  const dockEase = bezier(.38, 0, .16, 1);
  const zoomEase = bezier(.4, 0, .2, 1);

  const flipEase = bezier(.45, 0, .25, 1);
  const f = n => Math.round(n * 1e5) / 1e5;       // enough precision that scales never drift the landing

  function rrect(x, y, w, h, r) {
    r = Math.max(0, Math.min(r, w / 2, h / 2));
    const X = x + w, Y = y + h;
    return `M${f(x + r)} ${f(y)}H${f(X - r)}Q${f(X)} ${f(y)} ${f(X)} ${f(y + r)}V${f(Y - r)}Q${f(X)} ${f(Y)} ${f(X - r)} ${f(Y)}H${f(x + r)}Q${f(x)} ${f(Y)} ${f(x)} ${f(Y - r)}V${f(y + r)}Q${f(x)} ${f(y)} ${f(x + r)} ${f(y)}Z`;
  }
  function stemPath(w, top, bottom, r) {
    const x = -w / 2, X = w / 2;
    r = Math.max(0, Math.min(r, w / 2, (bottom - top) / 2));
    return `M${f(x)} ${f(top)}H${f(X)}V${f(bottom - r)}Q${f(X)} ${f(bottom)} ${f(X - r)} ${f(bottom)}H${f(x + r)}Q${f(x)} ${f(bottom)} ${f(x)} ${f(bottom - r)}Z`;
  }
  function pill(x, y, w, h) {
    const r = h / 2;
    return `M${f(x + r)} ${f(y)}H${f(x + w - r)}A${f(r)} ${f(r)} 0 0 1 ${f(x + w - r)} ${f(y + h)}H${f(x + r)}A${f(r)} ${f(r)} 0 0 1 ${f(x + r)} ${f(y)}Z`;
  }


  const $ = id => stage.querySelector("#td-" + id);
  const el = (tag, attrs, parent) => {
    const n = document.createElementNS(NS, tag);
    for (const k in attrs) n.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(n);
    return n;
  };
  const set = (n, k, v) => {
    const c = n.__a || (n.__a = Object.create(null));
    if (c[k] !== v) { c[k] = v; n.setAttribute(k, v); }
  };
  const rmAttr = (n, k) => {
    const c = n.__a;
    if (!c || c[k] !== undefined) { if (c) delete c[k]; n.removeAttribute(k); }
  };
  const show = (n, on) => { const v = on ? '' : 'none'; if (n.style.display !== v) n.style.display = v; };

  const P = {};
  ['all', 'dBack', 'dFront', 'case', 'shell', 'top', 'edge', 'opening', 'tray', 'front', 'stem', 'lip', 'rim', 'face', 'bevel', 'glint', 'hilite', 'hshadow', 'pull', 'pullHi', 'tilesBehind', 'tilesFront', 'word', 'behindPath'].forEach(id => P[id] = $(id));
  const shadeGrad = $('g-shade');

  const TILE_BOX = rrect(-16, -16, 32, 32, 7.4);
  const tiles = tools.map((id, i) => {
    const accent = cascade ? i % 2 === 0 : drift ? i === 4 : i % 3 === 1;
    const root = el("g", {});
    root.__tile = i;
    const slab = el("path", { d:TILE_BOX, fill:accent ? "#bd8114" : "#94949b" }, root);
    const side = el("path", { fill:accent ? "#ebac26" : "#a9a9b0" }, root);
    const face = el("g", {}, root);
    el("path", { d:TILE_BOX, fill:accent ? "#ffda65" : "url(#td-g-porcelain)", stroke:accent ? "#ffeb9e" : "#c9c9ce", "stroke-width":.4 }, face);
    el("path", { d:"M-10.5-15.35H10.5", stroke:"#fff", opacity:.7, "stroke-width":.55 }, face);
    el("use", { "data-tool":id, href:"#tool-" + id, x:-11, y:-11, width:22, height:22, color:"#222226" }, face);
    const dim = el("path", { d:TILE_BOX, fill:"#000", opacity:0 }, face);
    return { i, root, slab, side, face, dim, layer:null };
  });

  // Use the header's paths directly. At the end both copies share exactly the same bounds.
  const wT = headWord.querySelector(".initial").cloneNode(true);
  P.word.setAttribute("fill", "#fffaf0");
  P.word.append(wT);
  const wLetters = [...headWord.querySelectorAll(".spelling path")].map(path => {
    const copy = path.cloneNode(true);
    P.word.append(copy);
    return copy;
  });
  const LC = [202,346.5,449,563.5,691,809,988,1164,1279];
  /* ---------- layout and the precomputed physics plan (pure functions of the viewport) ---------- */
  const TILE_U = 98;                                   // tile size in wordmark units
  const SLOT0 = 166 + 26 + TILE_U / 2, SLOT8 = 1318 - TILE_U / 2;
  const SLOTS = Array.from({ length: 9 }, (_, i) => SLOT0 + (SLOT8 - SLOT0) * i / 8);
  const JITTER = [0, 7, -5, 9, -3, 5, 0, -6, 4];        // by launch rank, ms
  const APEX = [8.6, 9.2, 10.2, 10.6, 11.2, 10.6, 10.2, 9.4, 8.8];   // apex above launch, drawer units
  const RESID = [-7, 9, -10, 8, -6, 7, -9, 10, -8].map(d => d * Math.PI / 180);
  const L = { e: .24, mu1: .74, mu2: .8, skid: .23, lean: 4.2 * Math.PI / 180, rock: 1.4 * Math.PI / 180, rockLen: .13 };

  let G = null;
  const scaleAt = u => .52 + .48 * smooth(clamp01(u / .72));
  function geometry() {
    const w = innerWidth, h = innerHeight, phone = w < 640;
    const box = headWord.getBoundingClientRect();
    const unit = box.width / 1336;
    const a = { x: box.left + 84 * unit, y: box.top + 2 * unit, unit };
    const S = Math.min(h / 65, phone ? Math.min(5.9, (w * .8) / 52) : Math.min(10.4, h * .0118, (w * .42) / 52));
    const s = Math.min(S * .066, phone ? (w - 40) / 1316 : Math.min(.66, (w * .6) / 1316));
    const cx = w / 2;
    const oy = (phone ? .5 : .52) * h - .35 * S;        // drawer origin (middle of the closed front's top edge): the drawer sits at the centre, a little low
    const ox = cx + (phone ? 3 : 2.5) * S;
    const F = oy + 27 * S;                               // the invisible floor line (the word's baseline)
    // Stage wordmark origin. On wide screens the tile row sits near the middle and the T's place is on its left.
    const X0 = Math.max(16 - 2 * s, Math.min(w - 16 - 1318 * s, cx - (phone ? 660 : 740) * s));
    const Y0 = F - 164 * s;
    const tp = TILE_U * s, hw = tp / 2;
    const g = (drift ? 420 : 545) * S / 1e6;                             // px per ms^2
    const lipTop = xl => oy + S * (9 + xl * TAN8);       // lip top edge, fully open, at local x
    // Each tile leaves from its own spot along the lip. The tile with the longest trip leaves first, so
    // every skid runs over floor that is still empty and the row fills from the ends inward.
    // Launch spots are centred under the middle of the row as far as the open lip allows.
    const launchLocal = SLOTS.map((_, i) => -16 + 20 * i / 8);
    const launchX = launchLocal.map(xl => ox + S * xl);
    // Two streams peel away from the centre. Send far tiles first on each side.
    const order = cascade ? [0,1,8,7,2,6,3,5,4] : [0,8,1,7,2,6,3,5,4];
    const rank = SLOTS.map((_, i) => order.indexOf(i));
    const tilesPlan = SLOTS.map((slotU, i) => {
      const k = rank[i];
      const tl = A.launch0 + k * A.launchStep + JITTER[k];
      const xl = launchLocal[i];
      const x0 = launchX[i];
      const y0 = lipTop(xl) + hw * .52 + .25 * S;
      const xs = X0 + slotU * s;
      const dX = xs - x0, sgn = dX < 0 ? -1 : 1;
      const r = RESID[i];
      const yLand = F - hw * (Math.cos(r) + Math.sin(Math.abs(r)));
      // Leave room for a fully rotated corner, the slab and the highest edge of the lip.
      const H = Math.max(APEX[i] + (drift ? 2 : cascade ? 1 : 0), 2.45 * hw / S + 2) * S;
      const tUp = Math.sqrt(2 * H / g), tDn = Math.sqrt(2 * (H + yLand - y0) / g);
      const T = tUp + tDn, vy0 = -g * tUp;
      const vb = L.e * g * tDn, Tb = 2 * vb / g;
      const vx = dX * .16 / (T + L.mu1 * Tb + L.mu1 * L.mu2 * L.skid * 1000 / 2);
      const Ts = L.skid * 1000;
      const xImp = xs - vx * (L.mu1 * Tb + L.mu1 * L.mu2 * Ts / 2), xSk = xImp + L.mu1 * vx * Tb, vS = L.mu1 * L.mu2 * vx;
      const turns = !drift && (i === 0 || i === 8 || (cascade && (i === 1 || i === 7))) ? 1 : 0;
      const spin = sgn * 2 * Math.PI * turns + r;
      // The tile is drawn behind the lip until its bottom edge clears the lip top.
      let tClear = T;
      for (let tau = 0; tau < T; tau += 4) {
        const sc = scaleAt(tau / T);
        const yy = y0 + vy0 * tau + .5 * g * tau * tau, xx = flightX(x0, vx, dX, tau, T, i);
        const xLocal = (xx - ox) / S;
        if (yy + hw * sc * 1.45 < lipTop(Math.max(-25, Math.min(7, xLocal))) - .6 * S) { tClear = tau; break; }
      }
      return { i, tl, x0, y0, xs, sgn, r, T, vy0, vx, vb, Tb, Ts, xImp, xSk, vS, spin, tClear, xl: LC[i] };
    });
    // The T: forms where the closed front was, crouches, hops to the head of the row.
    const tStart = { x: ox, y: oy };
    const tEnd = { x: X0 + 84 * s, y: Y0 };
    const Ha = 5.2 * S, dy = tEnd.y - tStart.y;
    const gh = Math.pow((Math.sqrt(2 * Ha) + Math.sqrt(2 * (Ha + dy))) / A.hopLen, 2);
    return { w, h, phone, a, S, s, cx, ox, oy, F, X0, Y0, tp, hw, g, rank, tiles: tilesPlan, tStart, tEnd, Ha, gh };
  }

  /* ---------- tile pose (closed-form) ---------- */
  function rotAbout(cx, cy, px, py, th) {
    const c = Math.cos(th), s = Math.sin(th);
    return [px + (cx - px) * c - (cy - py) * s, py + (cx - px) * s + (cy - py) * c];
  }
  // Fan out as the tiles rise. The initial impulse eases to zero well before
  // impact, leaving exactly the horizontal speed needed for the bounce and skid.
  function flightX(x0, vx, dx, tau, T, i) {
    const u = clamp01(tau / (.48 * T));
    // The outer pair rise inside the rails before peeling out to the sides.
    const lateral = i === 0 || i === 8 ? u * u * (2 - u) : u;
    return x0 + vx * tau + .84 * dx * (1 - (1 - lateral) ** 2);
  }
  function tilePose(p, t) {
    const hw = G.hw, F = G.F;
    let tau = t - p.tl;
    if (tau < 0) return null;
    if (tau < p.T) {
      const sc = scaleAt(tau / p.T);
      return { x: flightX(p.x0, p.vx, p.xs - p.x0, tau, p.T, p.i), y: p.y0 + p.vy0 * tau + .5 * G.g * tau * tau, rot: p.spin * smooth(tau / p.T) + (drift ? .34 : .18) * p.sgn * Math.sin(Math.PI * tau / p.T), sc, behind: tau < p.tClear };
    }
    tau -= p.T;
    if (tau < p.Tb) {
      const u = tau / p.Tb;
      const th = p.r * (1 - u) ** 2;
      const lift = p.vb * tau - .5 * G.g * tau * tau;
      return { x: p.xImp + L.mu1 * p.vx * tau, y: F - hw * (Math.cos(th) + Math.sin(Math.abs(th))) - lift, rot: th, sc: 1 };
    }
    tau -= p.Tb;
    if (tau < p.Ts) {
      const x = p.xSk + p.vS * tau - .5 * (p.vS / p.Ts) * tau * tau;
      const th = p.sgn * L.lean * Math.sin(Math.PI * tau / p.Ts);
      const [cx, cy] = rotAbout(x, F - hw, x + p.sgn * hw, F, th);
      return { x: cx, y: cy, rot: th, sc: 1 };
    }
    tau -= p.Ts;
    const x = p.xs;
    if (tau < L.rockLen * 1000) {
      const th = -p.sgn * L.rock * Math.sin(Math.PI * tau / (L.rockLen * 1000));
      const [cx, cy] = rotAbout(x, F - hw, x - p.sgn * hw, F, th);
      return { x: cx, y: cy, rot: th, sc: 1 };
    }
    return { x, y: F - hw, rot: 0, sc: 1 };
  }

  // Paint order is a pure function of the launch order (later launches sit in front), never of history.
  function placeTile(tile, layer) {
    if (tile.layer === layer) return;
    if (!layer) { if (tile.root.parentNode) tile.root.parentNode.removeChild(tile.root); tile.layer = null; return; }
    let before = null;
    for (const n of layer.children) if (G.rank[n.__tile] > G.rank[tile.i]) { before = n; break; }
    layer.insertBefore(tile.root, before);
    tile.layer = layer;
  }

  /* ---------- drawer ---------- */
  let lastFoldKey = '';
  function drawDrawer(t) {
    const S0 = G.S;
    // Rattle, jerk open (closed-form underdamped spring), slide home.
    let pull = 0, shake = 0;
    const rt = (t - A.rattle0) / A.rattleLen;
    if (rt > 0 && rt < 1) { const b = Math.sin(Math.PI * rt * 2); pull += .13 * b * b; shake += 1.5 * Math.sin(Math.PI * rt * 4) * Math.sin(Math.PI * rt); }
    const jt = (t - A.jerk) / 1000;
    if (jt > 0) {
      const k = 17, w = 19;
      pull = Math.max(pull, 1 - Math.exp(-k * jt) * (Math.cos(w * jt) + (k / w) * Math.sin(w * jt)));
      shake += -1.1 * Math.exp(-16 * jt) * Math.sin(36 * jt);
    }
    const close = phase(t, A.close0, A.closeLen);
    pull *= 1 - close;
    const ct = (t - A.close0 - A.closeLen) / 1000;
    if (ct > 0) shake += .7 * Math.exp(-22 * ct) * Math.sin(48 * ct);

    const fold = (delay, len) => phase(t, A.fold0 + delay, len);
    const tilt = 1 - fold(0, 380);
    const tuck = fold(170, 220);
    const narrow = fold(110, 230);
    const grow = fold(180, 380);
    const zoom = zoomEase(clamp01((t - A.fold0 - 40) / 520));
    const travel = 9 * pull, d = 9.8 * tilt;
    const barH = mix(BAR, 9, tilt), sy = barH / 9;
    const stemBottom = mix(barH, 32, grow);

    const S = Math.exp(mix(Math.log(S0), Math.log(G.s / K), zoom));
    // Entrance: the drawer is there on the first frame and settles in with a small lift.
    const ap = outCubic(clamp01(t / A.fadeLen));
    const ox = G.ox, oy = G.oy;
    if (ap < 1) {
      const pcx = ox + 4.6 * S0, pcy = oy;
      set(P.all, 'transform', `translate(${f(pcx)} ${f(pcy + (1 - ap) * 12)}) scale(${f(mix(.94, 1, ap))}) translate(${f(-pcx)} ${f(-pcy)})`);
    } else rmAttr(P.all, 'transform');
    const tf = `translate(${f(ox)} ${f(oy)}) rotate(${f(shake * tilt)}) scale(${f(S)}) skewY(${f(8 * tilt)})`;
    set(P.dBack, 'transform', tf); set(P.dFront, 'transform', tf);

    const slide = `translate(${f(-travel)} ${f(travel)})`;
    set(P.front, 'transform', slide);
    set(P.tray, 'transform', slide);
    set(shadeGrad, 'gradientTransform', `translate(0 ${f(-travel)})`);
    show(P.tray, travel > .001);
    show(P.opening, travel > .001);

    const r = mix(CORNER, 1.45, tilt);
    const exposed = Math.min(1, travel);
    show(P.rim, travel > .001);
    if (travel > .001) set(P.rim, 'd', rrect(-16 + exposed, -exposed, 32, barH, r));

    const foldKey = `${tilt}|${tuck}|${narrow}|${grow}`;
    if (foldKey !== lastFoldKey) {
      lastFoldKey = foldKey;
      set(P.case, 'transform', `translate(0 ${f(1.2 * tuck)}) scale(${f(1 - .15 * tuck)} ${f(1 - .43 * tuck)})`);
      set(P.case, 'opacity', f(1 - phase(tuck, .45, .55)));
      show(P.case, tuck < 1);
      if (tuck < 1) {
        set(P.shell, 'd', `M-16.45 -.45l${f(d)} ${f(-d)}q.55-.55 1.45-.55h30q2 0 2 2v7q0 1-.6 1.45l${f(-d)} ${f(d)}L15 10H-15Z`);
        set(P.top, 'd', `M-16.45 -.45l${f(d)} ${f(-d)}q.55-.55 1.45-.55h30q1 0 1.45 .55l${f(-d)} ${f(d)}Z`);
        set(P.edge, 'd', `M16.45 -.45l${f(d)} ${f(-d)}`);
      }
      // The front takes the brand T's exact proportions as it turns face-on.
      set(P.face, 'd', rrect(-16, 0, 32, barH, r));
      show(P.bevel, tilt > .001);
      set(P.bevel, 'opacity', f(tilt));
      set(P.glint, 'd', rrect(-16, 0, 32, barH, r));
      set(P.hilite, 'd', `M-14.5 ${f(.35 * sy)}H14.5`);
      set(P.hshadow, 'd', rrect(-5.4, 3.5 * sy, 10.8, 2.9 * sy, 1.45 * sy));
      const hs = 2 * K;
      const hx = mix(-24 * K, -5.4, tilt), hy = mix(14 * K, 3.05, tilt), hwid = mix(48 * K, 10.8, tilt), hh = mix(12 * K, 2.9, tilt);
      set(P.pull, 'd', pill(hx + hs / 2, hy + hs / 2, hwid - hs, hh - hs));
      set(P.pull, 'stroke-width', f(hs));
      // A soft gloss along the pull's top edge while it is still a drawer handle.
      show(P.pullHi, tilt > .001);
      set(P.pullHi, 'd', `M${f(hx + hh * .62)} ${f(hy + hh * .2)}H${f(hx + hwid - hh * .62)}`);
      set(P.pullHi, 'opacity', f(.85 * tilt));
      set(P.stem, 'd', stemPath(mix(28, STEM, narrow), 5, stemBottom, CORNER));
      const ink = drift ? `rgb(255,${Math.round(250 - 39 * tilt)},${Math.round(240 - 155 * tilt)})` : `rgb(${Math.round(mix(255, 247, tilt))},${Math.round(mix(250, 247, tilt))},${Math.round(mix(240, 245, tilt))})`;
      set(P.face, 'fill', ink); set(P.stem, 'fill', ink);
    }

    // Tiles below the lip edge are hidden inside the drawer: clip them to the region above the lip's bottom edge.
    const k8 = Math.tan(8 * tilt * Math.PI / 180);
    // Everything above the lip's top edge (extended sideways), plus the lip itself, which covers what is below.
    const pt = (xl, yl) => [ox + S * xl, oy + S * (yl + xl * k8)];
    const [xL, yLb] = pt(-16 - travel, travel + barH), [xR, yRb] = pt(16 - travel, travel + barH);
    const [, yLt] = pt(-16 - travel, travel), [, yRt] = pt(16 - travel, travel);
    const far = 4000, slope = (yRt - yLt) / (xR - xL);
    set(P.behindPath, 'd', `M${f(xL)} ${f(yLb)}L${f(xR)} ${f(yRb)}L${f(xR)} ${f(yRt)}L${f(xR + far)} ${f(yRt + slope * far)}V-9999H${f(xL - far)}L${f(xL - far)} ${f(yLt - slope * far)}L${f(xL)} ${f(yLt)}Z`);
    return { S, ox, oy };
  }

  /* ---------- tiles: tumble, settle, flip into letters ---------- */
  function drawTiles(t) {
    const kpx = G.tp / 32, dep = G.tp * .05;
    for (const tile of tiles) {
      const p = G.tiles[tile.i];
      const tf0 = A.flip0 + tile.i * A.flipStep;
      const u = clamp01((t - tf0) / A.flipLen);
      const letter = wLetters[tile.i];
      if (t >= tf0 && u > 0) {
        // Flip: lift a little, turn about the vertical axis; past edge-on the letter shows instead of the tile back.
        const e = flipEase(u);
        const phi = Math.PI * e;
        const xs = mix(p.xs, G.X0 + LC[tile.i] * G.s, e);
        const hop = G.tp * .18 * Math.sin(Math.PI * u) ** 2;
        const c = Math.cos(phi), sn = Math.sin(phi);
        if (Math.abs(c) < .09) {
          placeTile(tile, null);
          show(letter, false);
        } else if (c > 0) {
          placeTile(tile, P.tilesFront);
          const y = G.F - G.hw - hop;
          set(tile.root, 'transform', `translate(${f(xs)} ${f(y)})`);
          set(tile.face, 'transform', `scale(${f(kpx * c)} ${f(kpx)})`);
          set(tile.slab, 'transform', `translate(0 ${f(dep)}) scale(${f(kpx * c)} ${f(kpx)})`);
          const th = 3.2 * kpx * sn;
          set(tile.side, 'd', rrect(-G.hw * c - th, -G.hw + 1, th, G.tp - 2 + dep, Math.min(th / 2, 2)));
          show(tile.side, true);
          set(tile.dim, 'opacity', f(.42 * (1 - c)));
          show(letter, false);
        } else {
          placeTile(tile, null);
          show(letter, true);
          const lx = (xs - (G.X0 + LC[tile.i] * G.s)) / G.s, ly = -hop / G.s;
          set(letter, 'transform', `translate(${f(LC[tile.i] + lx)} ${f(ly)}) scale(${f(-c)} 1) translate(${f(-LC[tile.i])} 0)`);
        }
        continue;
      }
      show(letter, t >= A.flipEnd);
      if (t >= A.flipEnd) { rmAttr(letter, 'transform'); placeTile(tile, null); continue; }
      const q = tilePose(p, t);
      if (!q) { placeTile(tile, null); continue; }
      placeTile(tile, q.behind ? P.tilesBehind : P.tilesFront);
      const k = kpx * q.sc;
      set(tile.root, 'transform', `translate(${f(q.x)} ${f(q.y)})`);
      set(tile.face, 'transform', `rotate(${f(q.rot * 180 / Math.PI)}) scale(${f(k)})`);
      set(tile.slab, 'transform', `translate(0 ${f(dep * q.sc)}) rotate(${f(q.rot * 180 / Math.PI)}) scale(${f(k)})`);
      show(tile.side, false);
      set(tile.dim, 'opacity', '0');
    }
    // Keep paint order stable: the later launch sits in front.
    return null;
  }

  /* ---------- the T: crouch, hop, land at the head of the row ---------- */
  function tPose(t) {
    const s = G.s;
    const st = G.tStart, en = G.tEnd;
    let x = st.x, y = st.y, sq = 0;
    if (t < A.hop0) {
      sq = -.075 * outCubic(clamp01((t - A.fold1) / A.crouch));
    } else if (t < A.land) {
      const tau = t - A.hop0;
      const tUp = Math.sqrt(2 * G.Ha / G.gh);
      const vy0 = -G.gh * tUp;
      x = mix(st.x, en.x, tau / A.hopLen);
      y = st.y + vy0 * tau + .5 * G.gh * tau * tau;
      const u = tau / A.hopLen;
      sq = u < .22 ? mix(-.075, .05, outCubic(u / .22)) : .05 * (1 - smooth(clamp01((u - .22) / .4)));
    } else {
      x = en.x; y = en.y;
      const u = clamp01((t - A.land) / A.squashLen);
      sq = -.085 * Math.sin(Math.PI * u) * (1 - u * .3);
    }
    return { x, y, sq };
  }

  /* ---------- the word: on the floor, then docking into the header ---------- */
  function wordFrame(t) {
    const s = G.s, a = G.a;
    let ox = G.X0, oy = G.Y0, sc = s;
    if (t > A.dock0) {
      const u = dockEase(clamp01((t - A.dock0) / A.dockLen));
      const p0x = G.X0 + 84 * s, p0y = G.Y0, p2x = a.x, p2y = a.y;
      const c1x = p0x, c1y = p2y + .2 * (p0y - p2y);
      const m = 1 - u;
      const ax = m * m * p0x + 2 * m * u * c1x + u * u * p2x;
      const ay = m * m * p0y + 2 * m * u * c1y + u * u * p2y;
      sc = Math.exp(mix(Math.log(s), Math.log(a.unit), u));
      ox = ax - 84 * sc; oy = ay;
      if (u >= 1) { ox = a.x - 84 * a.unit; oy = a.y; sc = a.unit; }
    }
    return { ox, oy, sc };
  }

  function drawWord(t) {
    const landedHeader = t >= A.dock1;
    headWord.style.visibility = landedHeader ? '' : 'hidden';
    show(P.word, !landedHeader && t >= A.fold1);
    if (landedHeader || t < A.fold1) return;
    const w = wordFrame(t);
    set(P.word, 'transform', `translate(${f(w.ox)} ${f(w.oy)}) scale(${f(w.sc)})`);
    const T = tPose(t);
    const dx = (T.x - G.tEnd.x) / G.s, dy = (T.y - G.tEnd.y) / G.s;
    const sy = 1 + T.sq, sx = 1 - .6 * T.sq;
    set(wT, 'transform', `translate(${f(84 + dx)} ${f(dy)}) translate(0 164) scale(${f(sx)} ${f(sy)}) translate(0 -164)`);
  }

  const review = params.get("review") === "tumble";
  let raf, start, elapsed = 0, speed = 1, scrub, clock;
  function paint(time) {
    if (!stage.isConnected) document.body.append(stage);
    G ||= geometry();
    const drawerOn = time < A.fold1;
    show(P.dBack, drawerOn);
    show(P.dFront, drawerOn);
    if (drawerOn) drawDrawer(time);
    else rmAttr(P.all, "transform");
    drawTiles(time);
    drawWord(time);
    if (scrub) {
      scrub.value = Math.round(time * .06);
      clock.value = scrub.value + " / " + scrub.max;
    }
  }
  function finish() {
    cancelAnimationFrame(raf);
    if (clock && elapsed >= A.dock1) { scrub.value = scrub.max; clock.value = scrub.max + " / " + scrub.max; }
    stage.remove();
    headWord.style.visibility = "";
    root.dataset.opening = "done";
    removeEventListener("resize", resize);
    for (const type of skips) removeEventListener(type, skip, true);
  }
  function resize() {
    G = null;
    lastFoldKey = '';
    paint(elapsed);
  }
  function tick(now) {
    start ??= now;
    elapsed = Math.min(A.dock1, elapsed + (now - start) * speed);
    start = now;
    if (elapsed >= A.dock1) return finish();
    paint(elapsed);
    raf = requestAnimationFrame(tick);
  }
  function play(time = 0, freeze = false) {
    finish();
    G = start = null;
    lastFoldKey = '';
    elapsed = time;
    root.dataset.opening = "play";
    paint(time);
    addEventListener("resize", resize);
    for (const type of skips) addEventListener(type, skip, {capture:true, passive:true});
    if (!freeze) raf = requestAnimationFrame(tick);
  }
  const skips = ["pointerdown", "keydown", "wheel", "touchmove"];
  let skippedAt = -Infinity;
  function skip(event) {
    if (event.target.closest?.(".motion-review") || ["Shift","Control","Alt","Meta"].includes(event.key)) return;
    skippedAt = performance.now();
    finish();
  }
  function motion() {
    brand.disabled = reduce.matches;
    brand.setAttribute("aria-label", reduce.matches ? "ToolDrawer" : "Replay the ToolDrawer opening");
    if (reduce.matches) finish();
  }
  motion();
  reduce.addEventListener("change", motion);
  addEventListener("hashchange", finish);
  addEventListener("pagehide", finish);
  brand.addEventListener("click", () => { if (performance.now() - skippedAt > 400) play(); });
  if (review && !reduce.matches) {
    const dock = document.createElement("div");
    dock.className = "motion-review";
    dock.innerHTML = '<select aria-label="Opening"><option value="tumble">Tumble</option><option value="drift">Drift</option><option value="cascade">Cascade</option></select><button type="button">Replay</button><button type="button">¼ speed</button><input type="range" min="0" step="1" value="0" aria-label="Opening frame"><output></output>';
    const [replay, slow] = dock.querySelectorAll("button");
    const select = dock.querySelector("select");
    select.value = drift ? "drift" : cascade ? "cascade" : "tumble";
    select.onchange = () => {
      params.set("opening", select.value);
      location.search = params;
    };
    scrub = dock.querySelector("input");
    clock = dock.querySelector("output");
    scrub.max = Math.floor(A.dock1 * .06);
    scrub.oninput = () => play(Number(scrub.value) / .06, true);
    replay.onclick = () => { speed = 1; play(); };
    slow.onclick = () => { speed = .25; play(); };
    document.body.append(dock);
  }
  // Ordinary visits go straight to the tools. Keep the animation on the logo
  // and on explicit motion previews without marking a normal visit as seen.
  if (!params.has("opening") && !review) {
    finish();
  } else {
    let seen = false;
    try {
      seen = sessionStorage.getItem("td:opening") === "1";
      sessionStorage.setItem("td:opening", "1");
    } catch {}
    const fresh = !seen && !location.hash && scrollY === 0 &&
      performance.getEntriesByType("navigation")[0]?.type !== "back_forward";
    if ((fresh || review) && !reduce.matches && !document.hidden) play();
    else finish();
  }
}
