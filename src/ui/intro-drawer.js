import { drawerPose, handlePath, cream, orange, wordRadius, wordWidth } from "../brand.js";

// Model coordinates are relative to the middle of the drawer front's top edge.
// The 142-unit drawer opens in perspective and turns into the square initial.
const mix = (a, b, t) => a + (b - a) * t;
const clamp = t => (t < 0 ? 0 : t > 1 ? 1 : t);
const smooth = t => t * t * t * (10 + t * (-15 + t * 6));

const VOICE_BARS = [8, 17, 26, 14, 21, 12, 6];
const SHEET_RAD = [4.6, 4.6, 0, 0];
const PHOTO_POLYS = [
  [3, 28, 12, 19, 24, 30, 38, 25, 38, 38, 2, 38],
  [5, 36, 24, 14, 37, 27, 37, 38],
  [24, 14, 36, 26, 37, 38, 30, 34],
];
const PHOTO_COLS = ["#d9f5ff", "#fffaf0", "#c2dbff"];
const TILE_ORDER = [-1, 1, 0];

let cachedHandlePath, lastFlatCompact, lastFlatPose, lastFlatPath;
const _tp = { u: 0, v: 0, side: 0, lift: 0, tilt: 0 };

// The intro and the scroll animation use the same camera and tile paths.
export function camera(angle) {
  const a = angle * .241, p = angle * .406;
  const ca = Math.cos(a), sa = Math.sin(a), cp = Math.cos(p), sp = Math.sin(p);
  const project = (x, y, z) => [x * ca + z * sa, x * sa * sp + y * cp - z * ca * sp];
  return { ca, sa, cp, sp, project };
}

function tileLift(i, time) {
  const delay = (i + 1) * 53;
  const rise = clamp((time - 455 - delay) / 425);
  const fall = clamp((time - 1440 - (106 - delay)) / 330);
  return (smooth(rise) + .046 * Math.sin(Math.PI * clamp((rise - .54) / .46))) * (1 - smooth(fall));
}

export function tilePoseInto(out, i, time, pullZ, ca, sa, cp, sasp, casp) {
  const lift = tileLift(i, time);
  const x = i * (36 + 6 * lift), y = 47 - (i ? 40 : 46) * lift, z = pullZ + 11 + (i ? 6 : 0);
  out.u = x * ca + z * sa;
  out.v = x * sasp + y * cp - z * casp;
  out.side = (i ? 35 : 40) * (.77 + .23 * lift);
  out.lift = lift;
  out.tilt = .068 + i * .165 * lift;
  return out;
}

export function tilePose(i, time, pullZ, project) {
  const lift = tileLift(i, time);
  const [u, v] = project(i * (36 + 6 * lift), 47 - (i ? 40 : 46) * lift, pullZ + 11 + (i ? 6 : 0));
  return { u, v, side: (i ? 35 : 40) * (.77 + .23 * lift), lift, tilt: .068 + i * .165 * lift };
}

export function createDrawer(ctx, width, { fit = false } = {}) {
  // In the title, size the T relative to all the letters. The interactive
  // drawer already has its own CSS box. Rasterize that box at most twice up.
  const side = fit ? width : (width * 840) / wordWidth;
  const ratio = fit ? 2 : Math.min(3, Math.max(2, devicePixelRatio));
  const pixels = Math.ceil(side * ratio);
  ctx.canvas.width = ctx.canvas.height = pixels;
  if (!fit) ctx.canvas.style.width = side + "px";
  ctx.setTransform(pixels / 840, 0, 0, pixels / 840, pixels / 2, pixels / 2);

  const grad = (x, y, u, v, ...c) => {
    const g = ctx.createLinearGradient(x, y, u, v);
    for (let i = 0; i < c.length; i++) g.addColorStop(i / (c.length - 1), c[i]);
    return g;
  };
  const tg = (...c) => grad(-16, -39, 13, -1, ...c);
  const box = (x, y, w, h, r, fill) => {
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    ctx.fill();
  };
  const rect = (x, y, w, h, r, fill) => box(x - 20, y - 40, w, h, r, fill);

  // Constant gradients shared across every frame of this canvas context.
  const gVO = tg("#b6a1ff", "#7752f8", "#5833e2"), gVI = tg("#926dff", "#6433f4", "#4820cd");
  const gTO = tg("#ffffff", "#fffdf7", "#ede2d7"), gTI = tg("#fffefa", "#fff9ee", "#f8ecdf");
  const gSB = tg("#29af85", "#008566", "#046043"), gSH = tg("#29af85", "#008566");
  const gPS = tg("#85d2ff", "#299bf2", "#3c68ed");
  const gBV = grad(0, 0, 0, 32, "#982711", "#df3919", "#ff5b26", "#ff7037");
  const gBH = grad(0, 0, 136, 0, "#65110c55", "#a52d1000", "#ff5b2900", "#ab351323", "#63160268");
  const gLV = grad(0, 0, 0, 32, "#ffa78177", "#ff530b00", "#a1211455");
  const gRV = grad(0, 0, 0, 32.5, "#fff3dd80", "#ffdfcf22", "#c9a79c33", "#67413a44");

  const solidCache = [null, null, null, null];
  const wallCache = { len: NaN };
  const flatCache = { flat: NaN };

  function tile(i, t, pulse = 0) {
    // Local origin is the bottom centre, which stays behind the drawer lip.
    ctx.translate(0, 2);
    const sheet = i === 1, voice = i === 0;
    for (let j = 5; j > 0; --j) rect(1 + j * 0.38, j * 0.75, 40, 40, 8.5, "#1f08340a");
    rect(1.35, 1.9, 40, 40, 8.6, voice ? "#341a83" : "#bc9b87");
    rect(0.65, 0.7, 40, 40, 8.4, voice ? "#4728b1" : "#e2cebc");
    rect(0, 0, 40, 40, 8.4, voice ? gVO : gTO);
    rect(0.85, 0.95, 38.3, 38, 7.65, voice ? gVI : gTI);
    if (voice) {
      const sp = pulse ? Math.sin(pulse * Math.PI) : 0;
      const baseT = (t - 800) * 0.009;
      for (let j = 0; j < 7; j++) {
        // Keep the waveform subtle while the three tiles rise and settle.
        const hh = VOICE_BARS[j] * (0.9 + 0.0483 * Math.sin(baseT + j * 1.63) + .13 * (sp ? sp * Math.sin(12 * pulse - j * 1.2) : 0));
        rect(5.9 + 4.25 * j, 20 - hh / 2, 2.95, hh, 1.475, "#fffaf1");
      }
    } else if (sheet) {
      rect(5.3, 5.2, 29.4, 29.6, 4.6, gSB);
      rect(5.3, 5.2, 29.4, 7.6, SHEET_RAD, gSH);
      rect(8.6, 7.4, 12, 1.4, .7, "#b3ffe4");
      for (let row = 0; row < 3; row++) {
        const glow = pulse ? Math.sin(Math.PI * clamp((pulse - row * .19) / .6)) : 0;
        const y = 15 + row * 6.56;
        for (let col = 0; col < 3; col++) {
          const x = 7.65 + col * 8.75;
          rect(x, y, 7.2, 4.7, 1.25, row === 1 && col === 2 ? "#b3ffe4" : "#f2fff2");
          if (glow > 0) {
            ctx.save();
            ctx.globalAlpha *= glow;
            rect(x, y, 7.2, 4.7, 1.25, "#4be3a4");
            ctx.restore();
          }
        }
      }
    } else {
      rect(4.7, 4.9, 30.6, 30.2, 4, gPS);
      ctx.save();
      ctx.clip();
      const sun = pulse ? Math.sin(Math.PI * pulse) : 0;
      rect(9 + 2 * sun, 9 - 2.5 * sun, 7.9 + sun, 7.9 + sun, 5, "#ffdf77");
      for (let p = 0; p < 3; p++) {
        const pts = PHOTO_POLYS[p];
        ctx.fillStyle = PHOTO_COLS[p];
        ctx.beginPath();
        for (let k = 0; k < pts.length; k += 2) ctx.lineTo(pts[k] - 20, pts[k + 1] - 40);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    }
  }

  return function draw({ size, angle, open, stem, flat, time, waveTime, compact, effects, target, capture }) {
    const depth = 76;
    ctx.save();
    ctx.clearRect(-420, -420, 840, 840);
    ctx.scale(size, size);
    if (flat === 1 && angle === 0) {
      const ck = compact || 0;
      if (ck !== lastFlatCompact) {
        lastFlatCompact = ck;
        lastFlatPose = drawerPose(ck);
        lastFlatPath = new Path2D(lastFlatPose.path);
      }
      const pull = cachedHandlePath || (cachedHandlePath = new Path2D(handlePath));
      ctx.translate(0, lastFlatPose.top);
      ctx.fillStyle = cream;
      ctx.fill(lastFlatPath);
      ctx.fillStyle = orange;
      ctx.fill(pull);
      ctx.strokeStyle = orange;
      ctx.lineWidth = lastFlatPose.stroke;
      ctx.stroke(pull);
      ctx.restore();
      return;
    }
    const span = mix(142, 164, flat);
    ctx.translate(0, -span / 2 * stem);
    // Orthographic camera. The drawer travels along its own depth axis.
    const a = angle * .241, p = angle * .406;
    const ca = Math.cos(a), sa = Math.sin(a), cp = Math.cos(p), sp = Math.sin(p);
    const sasp = sa * sp, casp = ca * sp;
    const mat = (r, g, b) => flat
      ? `rgb(${mix(r, 255, flat)} ${mix(g, 250, flat)} ${mix(b, 240, flat)})`
      : `rgb(${r} ${g} ${b})`;

    const recessed = 1 - flat, thick = 39, inset = recessed * 0.95;
    const frontW = span - 2 * inset, frontH = thick - 2 * inset;
    const handleW = mix(40, 48, flat), handleH = mix(8.7, 12, flat);
    if (flatCache.flat !== flat) {
      flatCache.flat = flat;
      flatCache.cab = mat(246, 237, 229);
      flatCache.ff = grad(0, 0, frontW, frontH, mat(255, 249, 240), mat(242, 235, 225), mat(225, 219, 215));
      flatCache.fs = flat < 1 ? grad(0, 0, 1, frontH, "#ffffff", "#f9f3e9", "#c3bcb6") : null;
      flatCache.hf = flat < 1 ? grad(0, 0, 0, handleH, "#ff946a", "#ff582f", "#fb4716", "#d43714") : null;
    }

    const plane = (x, y, z, axis, fn) => {
      const u = x * ca + z * sa, v = x * sasp + y * cp - z * casp;
      ctx.save();
      if (axis === 0) ctx.transform(ca, sasp, 0, cp, u, v);
      else if (axis === 1) ctx.transform(sa, -casp, 0, cp, u, v);
      else ctx.transform(ca, sasp, sa, -casp, u, v);
      fn();
      ctx.restore();
    };
    const solid = (slot, w, h, z, d, y, r, top, side, front, cabinet = false) => {
      if (angle > 0.0001 && r > 0.00001) {
        plane(-w / 2, y, z, 0, () => {
          const dx = d * sa / ca, dy = (-d * casp - dx * sasp) / cp;
          let c = solidCache[slot];
          if (!c || c.a !== angle || c.f !== flat || c.h !== h) {
            const inv = 1 / Math.hypot(dx, dy), nx = -dy * inv, ny = dx * inv;
            const hi = ctx.createLinearGradient(w - r - r * nx, r - r * ny, w - r + r * nx, r + r * ny);
            hi.addColorStop(0, top); hi.addColorStop(0.48, top); hi.addColorStop(0.64, side); hi.addColorStop(1, side);
            c = solidCache[slot] = {
              a: angle, f: flat, h, k: Math.atan2(ny, nx), hi,
              h2: cabinet ? grad(0, dy, w + dx, 0, "#f4e5dca8", "#ffffffcc", "#fff8feaa", "#e7dbef11") : null,
              h3: cabinet ? grad(w, 0, w + dx, h, "#ffffff33", "#c6bed168", "#918996ad") : null,
            };
          }
          const k = c.k;
          ctx.beginPath();
          ctx.arc(r, r, r, Math.PI, k + Math.PI);
          ctx.arc(r + dx, r + dy, r, k + Math.PI, 1.5 * Math.PI);
          ctx.arc(w - r + dx, r + dy, r, -Math.PI / 2, 0);
          ctx.arc(w - r + dx, h - r + dy, r, 0, k);
          ctx.arc(w - r, h - r, r, k, Math.PI / 2);
          ctx.arc(r, h - r, r, Math.PI / 2, Math.PI);
          ctx.closePath();
          ctx.fillStyle = c.hi;
          ctx.fill();
          if (cabinet && flat < 0.999) {
            ctx.save();
            ctx.clip();
            ctx.globalAlpha = recessed * 0.65;
            box(-1, dy - 1, w + dx + 3, h - dy + 3, 0, c.h2);
            ctx.beginPath();
            ctx.moveTo(w - r * 0.26, -0.15);
            ctx.lineTo(w + dx - r * 0.26, dy - 0.15);
            ctx.lineTo(w + dx + 2, h);
            ctx.lineTo(w - r * 0.26, h);
            ctx.closePath();
            ctx.fillStyle = c.h3;
            ctx.fill();
            ctx.restore();
          }
        });
      }
      plane(-w / 2, y, z, 0, () => front(w, h, r));
    };

    const travel = open * 68, pullZ = -travel, leg = (span - thick) * stem;
    if (leg > 0) {
      solid(0, 46, leg + 6, depth * 0.29, depth * 0.52, thick - 6, mix(2, wordRadius, flat), "#fcf7ef", "#bcb5bd", (w, h, r) => {
        box(0, 0, w, h, r, grad(0, 0, w, h, mat(243, 236, 227), mat(230, 222, 214), mat(214, 206, 204)));
        box(0, 0, w, h, r, grad(0, 0, 0, 39, `rgba(66,38,38,${0.35 * recessed})`, `rgba(83,49,45,${0.075 * recessed})`, "rgba(96,55,40,0)"));
      });
    }
    const radius = mix(3.3, wordRadius, flat);
    solid(1, span, thick, 5, depth - 5, 0, radius, "#fcf4f1", "#e1dce8", (w, h, r) => {
      box(0, 0, w, h, r, flatCache.cab);
      if (open > 0.001) box(2, 2, w - 4, h - 4, 1.7, "#a63820");
    }, true);
    if (travel > 0.01) {
      const z0 = pullZ + 4.55, len = 5.15 - z0;
      if (wallCache.len !== len) {
        wallCache.len = len;
        wallCache.f = grad(0, 0, 0, len, "#fc5323", "#ff7742", "#f24919");
        wallCache.l = grad(0, 0, len, 0, "#f54715", "#ff6434", "#ae2e13");
        wallCache.r = grad(0, 0, len, 0, "#bba99f", "#e3d7ca", "#e6d9d0", "#dbc9bf", "#b8a89f");
        wallCache.rl = grad(0, 0, 0, len, "#f1cfb6", "#fff9eb", "#fffdf3", "#faede0", "#e2c0aa");
      }
      // The interior is bounded by the rear panel, then the liner and two rails.
      plane(-68, 2.1, 5, 0, () => { box(0, 0, 136, 34, 1, gBV); box(0, 0, 136, 34, 1, gBH); });
      capture?.("cabinet");
      plane(-68, 34, z0, 2, () => box(0, 0, 136, len, 0.4, wallCache.f));
      capture?.("floor");
      plane(-63.8, 3.2, z0, 1, () => { box(0, 0, len, 32, 0, wallCache.l); box(0, 0, len, 32, 0, gLV); });
      capture?.("left");
      // A continuous solid right cheek with a warm bounce from the orange lining.
      plane(68.4, 3.15, z0, 1, () => {
        box(-0.15, -0.2, len + 0.3, 32.7, 0.4, wallCache.r);
        box(0, 0, len, 32.5, 0, gRV);
        box(0, 0.15, len, 1, 0.4, "#fff9e8b0");
        box(0, 31.6, len, 0.9, 0.3, "#9366564d");
      });
      capture?.("right");
      for (const x of [-68.4, 63.8]) {
        plane(x, 3, z0, 2, () => {
          box(-0.08, 0, 4.8, len + 0.3, 0.3, wallCache.rl);
          box(x < 0 ? 3.95 : 0, 0, 0.8, len, 0, "#ff9867");
          box(x < 0 ? 0 : 3.9, 0, 0.7, len, 0, "#fffefa");
        });
      }
      capture?.("rails");
      if (open > 0.24) {
        // Upright, staggered inserts. The drawer face masks the lower edges.
        let clipped = false;
        for (let ti = 0; ti < 3; ti++) {
          const i = TILE_ORDER[ti];
          if (capture) {
            ctx.save(); tile(i, waveTime); ctx.restore(); capture(i); continue;
          }
          const tp = tilePoseInto(_tp, i, time, pullZ, ca, sa, cp, sasp, casp);
          if (tp.lift < 0.001) continue;
          if (!clipped) {
            clipped = true;
            ctx.save();
            const m = -70 * ca + (pullZ + 4) * sa, n = -70 * sasp + cp - (pullZ + 4) * casp;
            ctx.beginPath();
            ctx.moveTo(m - 35, -160);
            ctx.lineTo(m - 35, n + 2 - 35 * sasp);
            ctx.lineTo(m + 175 * ca, n + 2 + 175 * sasp);
            ctx.lineTo(m + 175 * ca, -160);
            ctx.closePath();
            ctx.clip();
          }
          ctx.save();
          const effect = effects?.[i + 1], bounce = (effect?.lift || 0) * tp.lift;
          // A hover or tap can lift the tile while a scroll moves the drawer.
          // Anchor the hit area to the resting tile in that scroll position.
          if (target && tp.lift > .6) {
            ctx.save();
            ctx.translate(tp.u, tp.v);
            ctx.rotate(tp.tilt);
            ctx.scale(tp.side / 40, tp.side / 40);
            target(i + 1, 0, -19, 40, 38);
            ctx.restore();
          }
          ctx.translate(tp.u, tp.v - bounce);
          ctx.rotate(tp.tilt + (i || -0.4) * bounce * .009);
          ctx.scale(tp.side / 40, tp.side / 40);
          tile(i, waveTime, effect?.pulse);
          ctx.restore();
        }
        if (clipped) ctx.restore();
      }
    }
    solid(2, frontW, frontH, pullZ, 5.1, inset, radius, "#fffefa", "#ccc4c1", (w, h, r) => {
      box(0, 0, w, h, r, flatCache.ff);
      if (flat < 1) {
        ctx.save();
        ctx.globalAlpha = recessed;
        ctx.lineWidth = 0.95;
        ctx.strokeStyle = flatCache.fs;
        ctx.beginPath();
        ctx.roundRect(0.55, 0.55, w - 1.1, h - 1.1, r);
        ctx.stroke();
        for (let j = 7; j > 0; j--) box(w / 2 - 20 - j * 0.4, 17 - j * 0.32, 40 + j * 1.05, 9 + j * 0.72, 6, "rgba(72,35,22,.038)");
        ctx.restore();
      }
    });
    solid(3, handleW, handleH, pullZ - 5, 5, 15 - flat, handleH / 2, "#ff7b51", "#c43c1a", (w, h, r) => {
      target?.(3, w / 2, h / 2, w + 4, 17);
      box(0, 0, w, h, r, orange);
      if (flat < 1) {
        ctx.save();
        ctx.globalAlpha = recessed;
        box(0, 0, w, h, r, flatCache.hf);
        box(2.9, 0.45, w - 5.8, 0.7, 0.35, "#ffd9bd8a");
        ctx.restore();
      }
    });
    capture?.("front");
    ctx.restore();
  };
}
