// Blue tile. Cabinet, tray and tools use the same local coordinates as the
// 218-unit app icon. Only the player knows where the header sits in the DOM.
const scene = (() => {
  let ctx, DPR, cam, pxu, geometry, lastHome;
  /* ---------- math ---------- */
  const clamp = v => v < 0 ? 0 : v > 1 ? 1 : v;
  const mix = (a, b, t) => a + (b - a) * t;
  const phase = (t, s, d) => clamp((t - s) / d);
  const smooth = u => u * u * (3 - 2 * u);
  const smoother = u => u * u * u * (u * (u * 6 - 15) + 10);
  const outCubic = u => 1 - (1 - u) * (1 - u) * (1 - u);
  const inCubic = u => u * u * u;
  const backOut = (u, s) => { const v = u - 1; return 1 + (s + 1) * v * v * v + s * v * v; };
  function cubicBezier(x1, y1, x2, y2) {
    const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
    const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
    const X = s => ((ax * s + bx) * s + cx) * s, Y = s => ((ay * s + by) * s + cy) * s;
    return u => {
      if (u <= 0) return 0; if (u >= 1) return 1;
      let lo = 0, hi = 1, s = u;
      for (let i = 0; i < 40; i++) { const x = X(s); if (Math.abs(x - u) < 1e-7) break; if (x < u) lo = s; else hi = s; s = (lo + hi) / 2; }
      return Y(s);
    };
  }
  const flightEase = cubicBezier(.55, 0, .25, 1);
  function hex(c) { const n = parseInt(c.slice(1), 16); return [n >> 16 & 255, n >> 8 & 255, n & 255]; }
  function mixHex(a, b, t) { const A = hex(a), Bc = hex(b); return 'rgb(' + A.map((v, i) => Math.round(mix(v, Bc[i], t))).join(',') + ')'; }

  /* ---------- timeline (ms) ---------- */
  const TL = {
    press: 240, pressLen: 130, release: 370,
    tilt: 390, tiltLen: 620, untilt: 2290, untiltLen: 420,
    morph: 470, morphLen: 400, unmorph: 2230, unmorphLen: 340,
    open: 780, openLen: 560, close: 2000, closeLen: 340,
    rise: [960, 1040, 1120], riseLen: 500, drop: [1850, 1890, 1930], dropLen: 230,
    thunk: 2340,
    // The drain starts on the frame the icon is flat again (untilt + untiltLen),
    // while the flight is still in its slow lift-off, so the blue visibly
    // shrinks away behind a full-size T before the T speeds to the corner.
    flight: 2620, flightLen: 1060, drain: 2710, drainLen: 420,
    letterLead: 70, letterStag: 34, letterLen: 360,
    arriveLead: 220, arriveStag: 50, arriveLen: 420,
  };
  const LAND = TL.flight + TL.flightLen;
  TL.letters = LAND - TL.letterLead;
  TL.arrive = LAND + TL.arriveLead;
  const LETTERS_END = TL.letters + TL.letterStag * 8 + TL.letterLen;
  const ARRIVE_END = TL.arrive + TL.arriveStag * 5 + TL.arriveLen;
  const D = Math.ceil(Math.max(LETTERS_END, ARRIVE_END) / 10) * 10;

  /* ---------- drawer model (tile units: the app tile is 218 across) ---------- */
  const TH = 109, TRAD = 51;          // tile half-size and corner radius
  const CAB_D = 150;                  // cabinet depth
  const SL = { x: 92, y0: -46, y1: 68, r: 14 };  // drawer front (the slab the T becomes)
  const SLAB_TH = 9, TRAY_D = 136, TRAVEL = 112;
  const WALL_TOP = -38, FLOOR = 62, WALL = 6;
  const BX = SL.x - 3, BOX_Y1 = SL.y1 - 4;  // the drawer box sits just inside its front panel
  const TOOL = 50, TOOL_R = 12, TOOL_D = 7;
  const TOOL_K = 1.12;                // tool tiles drawn a little larger than their 50-unit art
  const TOOLS = [
    { x: -50, z: 36, top: -97, tilt: -.12, kind: 'picture' },
    { x: 0, z: 50, top: -114, tilt: .0, kind: 'sound' },
    { x: 50, z: 36, top: -97, tilt: .13, kind: 'sheet' },
  ];
  const YAW = .31, PITCH = .55;
  const BLUE = '#5421e2', CREAM = '#fffaf0', ORANGE = '#ff5428', GROUND = '#08090a';

  function camera(angle) {
    const a = angle * YAW, p = angle * PITCH;
    const ca = Math.cos(a), sa = Math.sin(a), cp = Math.cos(p), sp = Math.sin(p);
    return { ca, sa, cp, sp, P: (x, y, z) => [x * ca + z * sa, x * sa * sp + y * cp - z * ca * sp] };
  }

  function geom({ w: W, h: H, home }) {
    const a = { x: home.x + home.w / 2, y: home.y, unit: home.h / 164 };
    const s0 = Math.min(212, W * .46) / 218;
    const cm = camera(1), pts = [];
    for (const x of [-TH, TH]) for (const y of [-TH, TH]) for (const z of [0, CAB_D]) pts.push(cm.P(x, y, z));
    for (const x of [-SL.x, SL.x]) for (const y of [SL.y0, SL.y1]) pts.push(cm.P(x, y, -TRAVEL - SLAB_TH));
    for (const T of TOOLS) for (const x of [T.x - 28, T.x + 28]) pts.push(cm.P(x, T.top - 6, -TRAVEL + T.z));
    let u0 = 1e9, u1 = -1e9, v0 = 1e9, v1 = -1e9;
    for (const [u, v] of pts) { u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
    const bw = u1 - u0, bh = v1 - v0;
    const S1 = Math.min(1.9, W * .86 / bw, H * .62 / bh);
    const C0 = { x: W / 2, y: Math.round(H * .47) };
    const P0 = { x: C0.x, y: C0.y - 68 * s0 };
    const dx = P0.x - a.x, dy = P0.y - a.y;
    return {
      a, s0, S1, C0, P0, bc: [(u0 + u1) / 2, (v0 + v1) / 2],
      P1: { x: P0.x - .06 * dx, y: P0.y - .52 * dy },
      P2: { x: a.x + .34 * dx, y: a.y + .015 * dy },
    };
  }
  function bez(g, u) {
    const v = 1 - u, A = g.P0, P1 = g.P1, P2 = g.P2, E = g.a;
    return {
      x: v * v * v * A.x + 3 * v * v * u * P1.x + 3 * v * u * u * P2.x + u * u * u * E.x,
      y: v * v * v * A.y + 3 * v * v * u * P1.y + 3 * v * u * u * P2.y + u * u * u * E.y,
    };
  }

  /* ---------- drawing helpers ---------- */
  function rr(x, y, w, h, r) { ctx.beginPath(); ctx.roundRect(x, y, w, h, Math.max(0, Math.min(r, w / 2, h / 2))); }
  function lin(x0, y0, x1, y1, stops) { const g = ctx.createLinearGradient(x0, y0, x1, y1); stops.forEach(([o, c]) => g.addColorStop(o, c)); return g; }
  function front(z, fn) { const [u, v] = cam.P(0, 0, z); ctx.save(); ctx.transform(cam.ca, cam.sa * cam.sp, 0, cam.cp, u, v); fn(); ctx.restore(); }
  function topPlane(y, fn) { const [u, v] = cam.P(0, y, 0); ctx.save(); ctx.transform(cam.ca, cam.sa * cam.sp, cam.sa, -cam.ca * cam.sp, u, v); fn(); ctx.restore(); }
  function sidePlane(x, fn) { const [u, v] = cam.P(x, 0, 0); ctx.save(); ctx.transform(cam.sa, -cam.ca * cam.sp, 0, cam.cp, u, v); fn(); ctx.restore(); }
  // A depth offset (positive = further back) expressed in front-plane coordinates.
  function depthLocal(dz) {
    const du = dz * cam.sa, dv = -dz * cam.ca * cam.sp;
    const lx = du / cam.ca, ly = (dv - lx * cam.sa * cam.sp) / cam.cp;
    return [lx, ly];
  }
  // Silhouette of a rounded rectangle swept back by (dx, dy); dx >= 0, dy <= 0.
  function hullRR(x, y, w, h, r, dx, dy) {
    const L = Math.hypot(dx, dy) || 1e-6, nx = -dy / L, ny = dx / L, k = Math.atan2(ny, nx);
    ctx.beginPath();
    ctx.arc(x + r, y + r, r, Math.PI, k + Math.PI);
    ctx.arc(x + r + dx, y + r + dy, r, k + Math.PI, 1.5 * Math.PI);
    ctx.arc(x + w - r + dx, y + r + dy, r, -Math.PI / 2, 0);
    ctx.arc(x + w - r + dx, y + h - r + dy, r, 0, k);
    ctx.arc(x + w - r, y + h - r, r, k, Math.PI / 2);
    ctx.arc(x + r, y + h - r, r, Math.PI / 2, Math.PI);
    ctx.closePath();
    return [nx, ny];
  }
  // Fill a path many times along a depth offset: a cheap, exact extrusion.
  function stack(path, lx, ly, fill) {
    const n = Math.max(1, Math.min(30, Math.ceil(Math.hypot(lx, ly) * pxu)));
    ctx.fillStyle = fill;
    for (let k = n; k >= 1; k--) { ctx.save(); ctx.translate(lx * k / n, ly * k / n); ctx.fill(path); ctx.restore(); }
  }

  // The T on the tile (m = 0, compact c) morphing into the drawer front (m = 1).
  // Coordinates are centred on the tile; m = 0 reproduces TD_BRAND's T exactly.
  function tShape(m, c) {
    const half = 82 - 11 * c, rT = 7 + 3 * c, y0T = -half + 3 * c;
    // The stem swells sideways to fill the T's shoulders while the bar thickens,
    // so the two notches under the bar close diagonally into a solid front.
    const ms = 1 - (1 - m) * (1 - m);
    const hw = mix(half, SL.x, m), r = mix(rT, SL.r, m), y0 = mix(y0T, SL.y0, m);
    const y1 = mix(y0T + 2 * half, SL.y1, m), yb = y0 + mix(39, 66, m);
    const sw = mix(23, hw, ms), len = y1 - yb;
    const rb = Math.min(r, hw - sw), rs = Math.min(r, len, sw);
    const p = new Path2D();
    p.moveTo(-(hw - r), y0); p.lineTo(hw - r, y0); p.quadraticCurveTo(hw, y0, hw, y0 + r);
    if (rb > .01) { p.lineTo(hw, yb - rb); p.quadraticCurveTo(hw, yb, hw - rb, yb); }
    p.lineTo(sw, yb); p.lineTo(sw, y1 - rs); p.quadraticCurveTo(sw, y1, sw - rs, y1);
    p.lineTo(-(sw - rs), y1); p.quadraticCurveTo(-sw, y1, -sw, y1 - rs); p.lineTo(-sw, yb);
    if (rb > .01) { p.lineTo(-(hw - rb), yb); p.quadraticCurveTo(-hw, yb, -hw, yb - rb); }
    p.lineTo(-hw, y0 + r); p.quadraticCurveTo(-hw, y0, -(hw - r), y0); p.closePath();
    const s = 2 + 2 * c; // brand handle: 36 x 10 pill, filled and stroked s wide
    const hx = mix(18 + s / 2, 27, m), hy = mix(5 + s / 2, 6.6, m), cy = mix(y0T + 20, (SL.y0 + SL.y1) / 2, m);
    return { path: p, y0, yb, y1, hw, r, handle: { x: -hx, y: cy - hy, w: 2 * hx, h: 2 * hy } };
  }

  /* ---------- the flat icon (press, flight) ---------- */
  // The handle exactly as TD_BRAND draws it (filled and stroked), so the canvas
  // T rasterises like the header's SVG T on the hand-off frame.
  const HANDLE = typeof Path2D === "function" && new Path2D('M-18 15H18a5 5 0 0 1 0 10H-18a5 5 0 0 1 0-10Z');
  function brandHandle(c) {
    ctx.save();
    ctx.translate(0, -(82 - 11 * c) + 3 * c);
    ctx.fillStyle = ctx.strokeStyle = ORANGE; ctx.lineWidth = 2 + 2 * c;
    ctx.fill(HANDLE); ctx.stroke(HANDLE);
    ctx.restore();
  }
  function drawFlat(cx, cy, s, o) {
    ctx.setTransform(DPR * s, 0, 0, DPR * s, DPR * cx, DPR * cy);
    if (o.tileAlpha > .002 && o.half > .5) {
      ctx.globalAlpha = o.tileAlpha;
      rr(-o.half, -o.half, 2 * o.half, 2 * o.half, o.half * TRAD / TH);
      ctx.fillStyle = o.tileColor; ctx.fill();
      ctx.globalAlpha = 1;
    }
    const sh = tShape(0, o.c);
    ctx.fillStyle = CREAM; ctx.fill(sh.path);
    brandHandle(o.c);
    if (o.press > .001) { rr(-TH, -TH, 2 * TH, 2 * TH, TRAD); ctx.fillStyle = `rgba(0,0,0,${.16 * o.press})`; ctx.fill(); }
  }

  /* ---------- tool tiles ---------- */
  function toolIcon(kind) {
    if (kind === 'picture') {
      rr(-16.5, -39.5, 33, 33, 6.5);
      ctx.save(); ctx.clip();
      ctx.fillStyle = lin(0, -39.5, 0, -6.5, [[0, '#4fb2ff'], [1, '#c4e8ff']]); ctx.fill();
      ctx.beginPath(); ctx.arc(-7.5, -30.5, 4.3, 0, Math.PI * 2); ctx.fillStyle = '#ffd04a'; ctx.fill();
      ctx.beginPath(); ctx.moveTo(-3, -6.5); ctx.lineTo(8.5, -21.5); ctx.lineTo(18, -10); ctx.lineTo(18, -6.5); ctx.closePath();
      ctx.fillStyle = '#9dcff3'; ctx.fill();
      ctx.beginPath(); ctx.moveTo(-18, -6.5); ctx.lineTo(-5.5, -23); ctx.lineTo(9, -6.5); ctx.closePath();
      ctx.fillStyle = lin(-5, -23, 0, -6.5, [[0, '#ffffff'], [1, '#e3f2fc']]); ctx.fill();
      ctx.restore();
    } else if (kind === 'sound') {
      const hs = [7, 14, 24, 16, 28, 19, 11, 6];
      ctx.fillStyle = '#ffffff';
      hs.forEach((h, i) => { rr(-13.65 + i * 3.9 - 1.25, -25 - h / 2, 2.5, h, 1.25); ctx.fill(); });
    } else {
      rr(-16.5, -39.5, 33, 33, 6);
      ctx.fillStyle = lin(0, -39.5, 0, -6.5, [[0, '#23a56c'], [1, '#13844f']]); ctx.fill();
      rr(-12.5, -35.5, 25, 5.4, 2); ctx.fillStyle = '#8bf0bf'; ctx.fill();
      ctx.fillStyle = '#c9f7df';
      for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) { rr(-12.5 + c * 8.8, -27.6 + r * 6.6, 7.4, 5, 1.4); ctx.fill(); }
    }
  }
  function drawTool(i, lift, wob, zTray) {
    const T = TOOLS[i], z = zTray + T.z;
    if (z > -3 || lift < .002) return;
    const violet = T.kind === 'sound';
    front(z, () => {
      ctx.save();
      ctx.beginPath(); ctx.rect(-300, -500, 600, 500 + FLOOR); ctx.clip(); // nothing below the floor
      ctx.translate(T.x, mix(FLOOR + TOOL * TOOL_K + 6, T.top + TOOL, lift));
      const rot = T.tilt * Math.min(1, lift) + wob;
      ctx.rotate(rot);
      ctx.scale(TOOL_K, TOOL_K);
      const [l0, l1] = depthLocal(TOOL_D / TOOL_K), cr = Math.cos(-rot), sr = Math.sin(-rot);
      const lx = l0 * cr - l1 * sr, ly = l0 * sr + l1 * cr;
      const tile = new Path2D(); tile.roundRect(-TOOL / 2, -TOOL, TOOL, TOOL, TOOL_R);
      // Soft contact shadow, neutral so it reads on both the orange lining and the blue face.
      ctx.save();
      ctx.shadowColor = 'rgba(18,4,40,.5)'; ctx.shadowBlur = 8 * pxu; ctx.shadowOffsetX = -2 * pxu; ctx.shadowOffsetY = 5 * pxu;
      ctx.fillStyle = violet ? '#2c0c86' : '#c8b29d'; ctx.fill(tile);
      ctx.restore();
      // Tile thickness: lit on top, shaded on the right side.
      stack(tile, lx, ly, violet
        ? lin(-TOOL / 2, -TOOL, TOOL / 2, 0, [[0, '#8f70ff'], [.45, '#6a40ea'], [1, '#3a14a6']])
        : lin(-TOOL / 2, -TOOL, TOOL / 2, 0, [[0, '#f8efe3'], [.5, '#e4d4c3'], [1, '#c4ad97']]));
      ctx.fillStyle = violet
        ? lin(-22, -50, 18, 0, [[0, '#9a7cff'], [.5, '#7650f7'], [1, '#5a2ee6']])
        : lin(-20, -44, 20, -2, [[0, '#ffffff'], [.6, '#fcf7ef'], [1, '#ece2d5']]);
      ctx.fill(tile);
      toolIcon(T.kind);
      ctx.save(); ctx.clip(tile);
      rr(-TOOL / 2 + .5, -TOOL + .5, TOOL - 1, TOOL - 1, TOOL_R - .5);
      ctx.lineWidth = 1.2; ctx.strokeStyle = violet
        ? lin(0, -TOOL, 0, 0, [[0, 'rgba(225,212,255,.85)'], [1, 'rgba(190,170,255,.25)']])
        : 'rgba(255,255,255,.95)';
      ctx.stroke();
      ctx.restore();
      ctx.restore();
    });
  }

  /* ---------- the 3D cabinet + drawer ---------- */
  function draw3D(cx, cy, S, st) {
    cam = camera(st.angle);
    pxu = S * DPR;
    ctx.setTransform(pxu, 0, 0, pxu, DPR * cx, DPR * cy);
    const A = clamp(st.angle), m = st.m, tr = st.travel, open = clamp(tr / TRAVEL);

    // Cabinet body: the tile, now seen to have depth.
    if (st.angle > 1e-4) front(0, () => {
      const [dx, dy] = depthLocal(CAB_D);
      const [nx, ny] = hullRR(-TH, -TH, 2 * TH, 2 * TH, TRAD, dx, dy);
      const ex = TH - TRAD, ey = -TH + TRAD;
      ctx.fillStyle = lin(ex - TRAD * nx, ey - TRAD * ny, ex + TRAD * nx, ey + TRAD * ny,
        [[0, '#7449f3'], [.44, '#6a3ced'], [.62, '#3d14ad'], [1, '#33109a']]);
      ctx.fill();
      ctx.fillStyle = lin(0, -TH, dx, -TH + dy, [[0, 'rgba(255,255,255,.06)'], [1, 'rgba(8,0,30,.28)']]);
      ctx.fill();
    });
    front(0, () => {
      rr(-TH, -TH, 2 * TH, 2 * TH, TRAD);
      ctx.fillStyle = BLUE; ctx.fill();
      if (A > 0) {
        ctx.globalAlpha = A;
        ctx.fillStyle = lin(-TH, -TH, TH * .4, TH, [[0, 'rgba(255,255,255,.10)'], [.5, 'rgba(255,255,255,0)'], [1, 'rgba(10,0,40,.16)']]);
        ctx.fill();
        ctx.save(); ctx.clip();
        rr(-TH + .6, -TH + .6, 2 * TH - 1.2, 2 * TH - 1.2, TRAD - .6);
        ctx.lineWidth = 1.6; ctx.strokeStyle = lin(0, -TH, 0, 0, [[0, 'rgba(255,255,255,.28)'], [1, 'rgba(255,255,255,0)']]); ctx.stroke();
        ctx.restore();
        ctx.globalAlpha = 1;
      }
      // The drawer's shadow on the cabinet face below it.
      if (open > 0) {
        ctx.save(); rr(-TH, -TH, 2 * TH, 2 * TH, TRAD); ctx.clip();
        ctx.fillStyle = lin(0, SL.y1, 0, SL.y1 + 34, [[0, `rgba(6,0,28,${.5 * open})`], [1, 'rgba(6,0,28,0)']]);
        ctx.fillRect(-SL.x - 14, SL.y1 - 2, 2 * SL.x + 10, 36);
        ctx.restore();
      }
    });

    const th = SLAB_TH * m;
    const zf = -tr, zb = -tr + TRAY_D;
    if (tr > .05) {
      // Inside the cabinet, seen through the opening.
      if (zb > 0) {
        ctx.save();
        front(0, () => { rr(-SL.x, SL.y0, 2 * SL.x, SL.y1 - SL.y0, SL.r); ctx.fillStyle = '#0d0424'; ctx.fill(); });
        { // clip to the opening without leaving the clip inside a restored state
          const [u, v] = cam.P(0, 0, 0);
          ctx.transform(cam.ca, cam.sa * cam.sp, 0, cam.cp, u, v);
          rr(-SL.x, SL.y0, 2 * SL.x, SL.y1 - SL.y0, SL.r); ctx.clip();
          ctx.setTransform(pxu, 0, 0, pxu, DPR * cx, DPR * cy);
        }
        const z0 = Math.max(0, zf);
        front(zb, () => { ctx.fillStyle = lin(0, WALL_TOP, 0, FLOOR, [[0, '#e0501f'], [.45, '#f6622b'], [1, '#ff7038']]); ctx.fillRect(-BX + WALL, WALL_TOP, 2 * (BX - WALL), FLOOR - WALL_TOP); });
        topPlane(FLOOR, () => { ctx.fillStyle = '#f2652c'; ctx.fillRect(-BX + WALL, z0, 2 * (BX - WALL), zb - z0); });
        sidePlane(-BX + WALL, () => { ctx.fillStyle = '#e8541f'; ctx.fillRect(z0, WALL_TOP, zb - z0, FLOOR - WALL_TOP); });
        // The outside of the right wall, in the cabinet's shade: it hides the lining
        // that would otherwise show as an orange sliver beside the drawer.
        sidePlane(BX, () => { ctx.fillStyle = lin(z0, 0, zb, 0, [[0, '#6c5a5c'], [1, '#241440']]); ctx.fillRect(z0, WALL_TOP, zb - z0, BOX_Y1 - WALL_TOP); });
        topPlane(WALL_TOP, () => { ctx.fillStyle = '#d9c3ad'; ctx.fillRect(-BX, z0, WALL, zb - z0); ctx.fillRect(BX - WALL, z0, WALL, zb - z0); });
        front(0, () => {
          ctx.fillStyle = lin(0, SL.y0, 0, SL.y1, [[0, 'rgba(14,0,34,.62)'], [.09, 'rgba(40,6,16,.26)'], [.3, 'rgba(80,16,0,.07)'], [1, 'rgba(80,16,0,0)']]);
          ctx.fillRect(-SL.x - 2, SL.y0 - 2, 2 * SL.x + 4, SL.y1 - SL.y0 + 4);
        });
        ctx.restore();
      }
      // The part of the tray in front of the cabinet.
      const z1 = Math.min(0, zb), len = z1 - zf;
      if (len > 0) {
        topPlane(FLOOR, () => {
          ctx.fillStyle = lin(0, zf, 0, z1, [[0, '#ff8550'], [.55, '#ff6630'], [1, '#e9521f']]);
          ctx.fillRect(-BX + WALL, zf, 2 * (BX - WALL), len);
          ctx.fillStyle = lin(-BX + WALL, 0, -SL.x + 50, 0, [[0, 'rgba(110,24,0,.2)'], [1, 'rgba(110,24,0,0)']]);
          ctx.fillRect(-BX + WALL, zf, 2 * (BX - WALL), len);
          ctx.fillStyle = lin(0, z1 - 26, 0, z1, [[0, 'rgba(60,10,0,0)'], [1, 'rgba(60,10,0,.26)']]);
          ctx.fillRect(-BX + WALL, zf, 2 * (BX - WALL), len);
        });
        sidePlane(-BX + WALL, () => {
          ctx.fillStyle = lin(0, WALL_TOP, 0, FLOOR, [[0, '#ff6d3a'], [1, '#e2481b']]);
          ctx.fillRect(zf, WALL_TOP, len, FLOOR - WALL_TOP);
          ctx.fillStyle = lin(zf, 0, z1, 0, [[0, 'rgba(90,18,0,0)'], [.7, 'rgba(90,18,0,.1)'], [1, 'rgba(70,12,0,.26)']]);
          ctx.fillRect(zf, WALL_TOP, len, FLOOR - WALL_TOP);
          ctx.fillStyle = 'rgba(255,214,180,.5)'; ctx.fillRect(zf, WALL_TOP, len, 1.1);
        });
        // The far (left) rail sits behind the tool tiles; the near one is drawn after them.
        topPlane(WALL_TOP, () => {
          ctx.fillStyle = '#fff7ea'; ctx.fillRect(-BX, zf, WALL, len);
          ctx.fillStyle = 'rgba(255,120,70,.55)'; ctx.fillRect(-BX + WALL - .8, zf, .8, len);
        });
        for (let i = 0; i < 3; i++) drawTool(i, st.lift[i], st.wob[i], zf);
        sidePlane(BX, () => {
          ctx.beginPath(); ctx.rect(zf, WALL_TOP, len, BOX_Y1 - WALL_TOP);
          ctx.fillStyle = lin(0, WALL_TOP, 0, BOX_Y1, [[0, '#f6ecdf'], [.5, '#e9dccd'], [1, '#d2bfac']]);
          ctx.fill();
          ctx.fillStyle = lin(zf, 0, z1, 0, [[0, 'rgba(80,40,10,0)'], [.75, 'rgba(80,40,10,.05)'], [1, 'rgba(40,10,40,.32)']]);
          ctx.fill();
        });
        topPlane(WALL_TOP, () => {
          ctx.fillStyle = '#fff7ea'; ctx.fillRect(BX - WALL, zf, WALL, len);
          ctx.fillStyle = 'rgba(255,120,70,.55)'; ctx.fillRect(BX - WALL, zf, .8, len);
        });
      }
    }

    // The drawer front: the T, grown into a slab.
    const sh = tShape(m, 1);
    front(-tr - th, () => {
      if (th > .01) {
        const [lx, ly] = depthLocal(th);
        const L = Math.hypot(lx, ly) || 1, nx = -ly / L, ny = lx / L;
        const ex = sh.hw - sh.r, ey = sh.y0 + sh.r;
        stack(sh.path, lx, ly, lin(ex - sh.r * nx, ey - sh.r * ny, ex + sh.r * nx, ey + sh.r * ny,
          [[0, '#fffdf8'], [.45, '#fbf3e7'], [.62, '#d9c6b2'], [1, '#cdb8a2']]));
      }
      ctx.fillStyle = CREAM; ctx.fill(sh.path);
      if (m > 0) {
        ctx.save();
        ctx.globalAlpha = m;
        ctx.fillStyle = lin(-sh.hw, sh.y0, sh.hw * .5, sh.y1 + 20, [[0, '#fffbf4'], [.55, '#f6ede1'], [1, '#e6d8c7']]);
        ctx.fill(sh.path);
        ctx.clip(sh.path);
        ctx.lineWidth = 2.2;
        ctx.strokeStyle = lin(0, sh.y0, 0, sh.y1, [[0, 'rgba(255,255,255,.95)'], [.4, 'rgba(255,255,255,.35)'], [1, 'rgba(150,120,90,.25)']]);
        ctx.stroke(sh.path);
        ctx.restore();
      }
      // Handle: proud of the front by a few units once it is a drawer.
      const hd = sh.handle, hdz = 5 * m;
      const pill = new Path2D(); pill.roundRect(hd.x, hd.y, hd.w, hd.h, hd.h / 2);
      if (hdz > .01) {
        const [lx, ly] = depthLocal(-hdz);
        ctx.save();
        ctx.globalAlpha = m;
        ctx.shadowColor = 'rgba(120,50,10,.35)'; ctx.shadowBlur = 3 * pxu; ctx.shadowOffsetX = -1 * pxu; ctx.shadowOffsetY = 2.2 * pxu;
        ctx.fillStyle = '#c23c18'; ctx.fill(pill);
        ctx.restore();
        // stack from the surface out to the handle face
        const n = Math.max(1, Math.min(20, Math.ceil(Math.hypot(lx, ly) * pxu)));
        ctx.fillStyle = mixHex(ORANGE, '#b9361a', m);
        for (let k = 0; k < n; k++) { ctx.save(); ctx.translate(lx * k / n, ly * k / n); ctx.fill(pill); ctx.restore(); }
        ctx.save(); ctx.translate(lx, ly);
        ctx.fillStyle = ORANGE; ctx.fill(pill);
        ctx.globalAlpha = m;
        ctx.fillStyle = lin(0, hd.y, 0, hd.y + hd.h, [[0, '#ff8a5e'], [.45, '#ff5a2c'], [1, '#df3f17']]);
        ctx.fill(pill);
        rr(hd.x + hd.h * .45, hd.y + 1.3, hd.w - hd.h * .9, 1.7, .85); ctx.fillStyle = 'rgba(255,226,204,.7)'; ctx.fill();
        ctx.restore();
      } else {
        brandHandle(1);
      }
    });
    // The press shade carries over from the flat icon so the hand-off is seamless.
    if (st.press > .001) front(0, () => { rr(-TH, -TH, 2 * TH, 2 * TH, TRAD); ctx.fillStyle = `rgba(0,0,0,${.16 * st.press})`; ctx.fill(); });
  }

  /* ---------- state at time t ---------- */
  function stateAt(t, g) {
    const press = smooth(phase(t, TL.press, TL.pressLen)) * (1 - outCubic(phase(t, TL.release, 260)));
    const zoom = smoother(phase(t, TL.release, 700)) - smoother(phase(t, TL.untilt - 60, 540));
    const comp = smoother(phase(t, TL.tilt + 300, 760)) - smoother(phase(t, TL.untilt - 80, 560));
    const angle = backOut(phase(t, TL.tilt, TL.tiltLen), .9) * (1 - smoother(phase(t, TL.untilt, TL.untiltLen)));
    const m = smoother(phase(t, TL.morph, TL.morphLen)) * (1 - smoother(phase(t, TL.unmorph, TL.unmorphLen)));
    // The drawer runs out with a small overshoot and settles; it closes with an ease-in.
    const travel = TRAVEL * (backOut(phase(t, TL.open, TL.openLen), 1.05) - inCubic(phase(t, TL.close, TL.closeLen)) * .35 - smoother(phase(t, TL.close, TL.closeLen)) * .65);
    const lift = [], wob = [];
    for (let i = 0; i < 3; i++) {
      const r = phase(t, TL.rise[i], TL.riseLen), d = phase(t, TL.drop[i], TL.dropLen);
      lift.push(backOut(r, 1.25) * (1 - inCubic(d)));
      const tau = (t - TL.rise[i] - TL.riseLen * .55) / 1000;
      wob.push(tau > 0 ? .05 * (i - 1 || .6) * Math.sin(tau * 20) * Math.exp(-tau * 7) * (1 - d) : 0);
    }
    // A soft thunk as the drawer shuts.
    const k = phase(t, TL.thunk - 30, 260), thunk = Math.sin(Math.PI * k) * (1 - k);
    const Sd = mix(g.s0 * (1 - .075 * press), g.S1, zoom) * (1 - .03 * thunk);
    const Cd = { x: g.C0.x - g.bc[0] * Sd * comp, y: g.C0.y - g.bc[1] * Sd * comp };
    const fe = flightEase(phase(t, TL.flight, TL.flightLen));
    const c = 1 - smoother(clamp((fe - .1) / .72));
    // The blue drains on its own clock while the icon is still large: the tile
    // shrinks away behind the T and its colour sinks into the page ground.
    const du = phase(t, TL.drain, TL.drainLen), drain = smoother(du);
    // Size lags position so the icon stays large while it drains, then both
    // settle together into the header (zero velocity at the end).
    const s = Sd * Math.pow(g.a.unit / g.s0, fe * fe);
    const b = bez(g, fe);
    const ax = Cd.x + (b.x - g.P0.x), ay = Cd.y - 68 * Sd + (b.y - g.P0.y);
    return {
      press, angle, m, travel, lift, wob, c, drain, s, fe, ax, ay,
      cx: ax, cy: ay + (82 - 14 * c) * s,
      tileHalf: mix(TH, 24, drain),
      tileColor: mixHex(BLUE, GROUND, Math.pow(du, 1.15)),
      tileAlpha: 1 - smoother(clamp((du - .72) / .28)),
    };
  }

  return {
    duration: D,
    release() {
      ctx = geometry = lastHome = null;
    },
    frame(context, t, view) {
      // A new header measurement invalidates the cached perspective fit.
      if (view.home !== lastHome) {
        geometry = geom(view);
        lastHome = view.home;
      }
      ctx = context;
      DPR = view.ratio;
      const result = {
        t: t >= LAND ? "home" : null,
        letters: outCubic(phase(t, TL.letters, LETTERS_END - TL.letters)),
        page: phase(t, TL.arrive, TL.arriveLen),
      };
      if (t >= LAND) return result;
      const st = stateAt(t, geometry);
      if (st.fe >= .86) {
        // Hand the last stretch of flight to the header's actual SVG.
        const h = st.s * 164;
        result.t = { x: st.ax - h / 2, y: st.ay, h };
      } else if (st.angle < 1e-4 && st.m < 1e-4 && st.travel < 1e-3) {
        drawFlat(st.cx, st.cy, st.s, { half: st.tileHalf, tileColor: st.tileColor, tileAlpha: st.tileAlpha, c: st.c, press: st.press });
      } else {
        draw3D(st.cx, st.cy, st.s, st);
      }
      return result;
    },
  };
})();
