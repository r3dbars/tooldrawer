import { drawerPose, handlePath, cream, orange, wordRadius, wordWidth } from "../brand.js";

// Model coordinates are relative to the middle of the drawer front's top edge.
// The 142-unit drawer opens in perspective and turns into the square initial.
const mix = (a, b, t) => a + (b - a) * t;
const clamp = (t) => Math.min(1, Math.max(0, t));
const smooth = (t) => t * t * t * (10 + t * (-15 + t * 6));

// The intro and the scroll animation use the same camera and tile paths.
export function camera(angle) {
  const a = angle * .241, p = angle * .406;
  const ca = Math.cos(a), sa = Math.sin(a), cp = Math.cos(p), sp = Math.sin(p);
  const project = (x, y, z) => [x * ca + z * sa, x * sa * sp + y * cp - z * ca * sp];
  return { ca, sa, cp, sp, project };
}

export function tilePose(i, time, pullZ, project, stagger = 53) {
  const delay = (i + 1) * stagger;
  const rise = clamp((time - 455 - delay) / 425);
  const fall = clamp((time - 1440 - (1 - i) * stagger) / 330);
  const lift = (smooth(rise) + .046 * Math.sin(Math.PI * clamp((rise - .54) / .46))) * (1 - smooth(fall));
  const [u, v] = project(i * (36 + 6 * lift), 47 - (i ? 40 : 46) * lift, pullZ + 11 + (i ? 6 : 0));
  const side = (i ? 35 : 40) * (.77 + .23 * lift);
  return { u, v, side, lift, tilt: .068 + i * .165 * lift };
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

  function gradient(x, y, u, v, ...colors) {
    const g = ctx.createLinearGradient(x, y, u, v);
    colors.forEach((c, i) => g.addColorStop(i / (colors.length - 1), c));
    return g;
  }
  function box(x, y, w, h, r, fill) {
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    ctx.fill();
  }
  function tile(i, t, pulse = 0) {
    // Local origin is the bottom centre, which stays behind the drawer lip.
    ctx.translate(0, 2);
    const rect = (x, y, w, h, r, c) => box(x - 20, y - 40, w, h, r, c);
    const poly = (pts, c) => {
      ctx.fillStyle = c;
      ctx.beginPath();
      pts.forEach(([x, y]) => ctx.lineTo(x - 20, y - 40));
      ctx.closePath();
      ctx.fill();
    };
    const grad = (...c) => gradient(-16, -39, 13, -1, ...c);
    const sheet = i === 1,
      voice = i === 0;
    for (let j = 5; j > 0; --j) rect(1 + j * 0.38, j * 0.75, 40, 40, 8.5, "#1f08340a");
    rect(1.35, 1.9, 40, 40, 8.6, voice ? "#341a83" : "#bc9b87");
    rect(0.65, 0.7, 40, 40, 8.4, voice ? "#4728b1" : "#e2cebc");
    rect(0, 0, 40, 40, 8.4, voice ? grad("#b6a1ff", "#7752f8", "#5833e2") : grad("#ffffff", "#fffdf7", "#ede2d7"));
    rect(
      0.85,
      0.95,
      38.3,
      38,
      7.65,
      voice ? grad("#926dff", "#6433f4", "#4820cd") : grad("#fffefa", "#fff9ee", "#f8ecdf"),
    );
    if (voice) {
      [8, 17, 26, 14, 21, 12, 6].forEach((h, j) => {
        // Keep the waveform subtle while the three tiles rise and settle.
        const ripple = Math.sin(pulse * Math.PI) * Math.sin(12 * pulse - j * 1.2);
        const hh = h * (0.9 + 0.0483 * Math.sin((t - 800) * 0.009 + j * 1.63) + .13 * ripple);
        rect(5.9 + 4.25 * j, 20 - hh / 2, 2.95, hh, 1.475, "#fffaf1");
      });
    } else if (sheet) {
      rect(5.3, 5.2, 29.4, 29.6, 4.6, grad("#29af85", "#008566", "#046043"));
      rect(5.3, 5.2, 29.4, 7.6, [4.6, 4.6, 0, 0], grad("#29af85", "#008566"));
      rect(8.6, 7.4, 12, 1.4, .7, "#b3ffe4");
      for (let row = 0; row < 3; row++) {
        const glow = Math.sin(Math.PI * clamp((pulse - row * .19) / .6));
        for (let col = 0; col < 3; col++) {
          const selected = row === 1 && col === 2;
          const x = 7.65 + col * 8.75, y = 15 + row * 6.56;
          rect(x, y, 7.2, 4.7, 1.25, selected ? "#b3ffe4" : "#f2fff2");
          if (glow > 0) {
            ctx.save();
            ctx.globalAlpha *= glow;
            rect(x, y, 7.2, 4.7, 1.25, "#4be3a4");
            ctx.restore();
          }
        }
      }
    } else {
      rect(4.7, 4.9, 30.6, 30.2, 4, grad("#85d2ff", "#299bf2", "#3c68ed"));
      ctx.save();
      ctx.clip();
      const sun = Math.sin(Math.PI * pulse);
      rect(9 + 2 * sun, 9 - 2.5 * sun, 7.9 + sun, 7.9 + sun, 5, "#ffdf77");
      poly(
        [
          [3, 28],
          [12, 19],
          [24, 30],
          [38, 25],
          [38, 38],
          [2, 38],
        ],
        "#d9f5ff",
      );
      poly(
        [
          [5, 36],
          [24, 14],
          [37, 27],
          [37, 38],
        ],
        "#fffaf0",
      );
      poly(
        [
          [24, 14],
          [36, 26],
          [37, 38],
          [30, 34],
        ],
        "#c2dbff",
      );
      ctx.restore();
    }
  }
  return function draw({ size, angle, open, stem, flat, time, waveTime, stagger, compact, effects, target, capture }) {
    const depth = 76;
    ctx.save();
    ctx.clearRect(-420, -420, 840, 840);
    ctx.scale(size, size);
    if (flat === 1 && angle === 0) {
      const pose = drawerPose(compact);
      ctx.translate(0, pose.top);
      ctx.fillStyle = cream;
      ctx.fill(new Path2D(pose.path));
      ctx.fillStyle = orange;
      const pull = new Path2D(handlePath);
      ctx.fill(pull);
      ctx.strokeStyle = orange;
      ctx.lineWidth = pose.stroke;
      ctx.stroke(pull);
      ctx.restore();
      return;
    }
    const span = mix(142, 164, flat);
    ctx.translate(0, -span / 2 * stem);
    // Orthographic camera. The drawer travels along its own depth axis.
    const { ca, sa, cp, sp, project } = camera(angle);
    const material = (r, g, b) =>
      "rgb(" + [mix(r, 255, flat), mix(g, 250, flat), mix(b, 240, flat)].join(" ") + ")";
    function plane(x, y, z, axis, fn) {
      const [u, v] = project(x, y, z);
      ctx.save();
      if (axis === "front") ctx.transform(ca, sa * sp, 0, cp, u, v);
      if (axis === "side") ctx.transform(sa, -ca * sp, 0, cp, u, v);
      if (axis === "top") ctx.transform(ca, sa * sp, sa, -ca * sp, u, v);
      fn();
      ctx.restore();
    }
    function solid(w, h, z, d, y, r, top, side, front, cabinet = false) {
      const [u, v] = project(0, 0, d);
      if (angle > 0.0001 && r > 0.00001) {
        // One continuous silhouette swept from the front face to the back.
        plane(-w / 2, y, z, "front", () => {
          const dx = u / ca,
            dy = (v - dx * sa * sp) / cp;
          const nx = -dy / Math.hypot(dx, dy),
            ny = dx / Math.hypot(dx, dy);
          const k = Math.atan2(ny, nx);
          const hi = ctx.createLinearGradient(w - r - r * nx, r - r * ny, w - r + r * nx, r + r * ny);
          hi.addColorStop(0, top);
          hi.addColorStop(0.48, top);
          hi.addColorStop(0.64, side);
          hi.addColorStop(1, side);
          ctx.beginPath();
          ctx.arc(r, r, r, Math.PI, k + Math.PI);
          ctx.arc(r + dx, r + dy, r, k + Math.PI, 1.5 * Math.PI);
          ctx.arc(w - r + dx, r + dy, r, -Math.PI / 2, 0);
          ctx.arc(w - r + dx, h - r + dy, r, 0, k);
          ctx.arc(w - r, h - r, r, k, Math.PI / 2);
          ctx.arc(r, h - r, r, Math.PI / 2, Math.PI);
          ctx.closePath();
          ctx.fillStyle = hi;
          ctx.fill();
          if (cabinet && flat < 0.999) {
            ctx.save();
            ctx.clip();
            ctx.globalAlpha = (1 - flat) * 0.65;
            box(
              -1,
              dy - 1,
              w + dx + 3,
              h - dy + 3,
              0,
              gradient(0, dy, w + dx, 0, "#f4e5dca8", "#ffffffcc", "#fff8feaa", "#e7dbef11"),
            );
            ctx.beginPath();
            ctx.moveTo(w - r * 0.26, -0.15);
            ctx.lineTo(w + dx - r * 0.26, dy - 0.15);
            ctx.lineTo(w + dx + 2, h);
            ctx.lineTo(w - r * 0.26, h);
            ctx.closePath();
            ctx.fillStyle = gradient(w, 0, w + dx, h, "#ffffff33", "#c6bed168", "#918996ad");
            ctx.fill();
            ctx.restore();
          }
        });
      }
      plane(-w / 2, y, z, "front", () => front(w, h, r));
    }
    const recessed = 1 - flat,
      thick = 39,
      travel = open * 68,
      pullZ = -travel,
      leg = (span - thick) * stem;
    if (leg > 0) {
      solid(46, leg + 6, depth * 0.29, depth * 0.52, thick - 6, mix(2, wordRadius, flat), "#fcf7ef", "#bcb5bd", (w, h, r) => {
        box(
          0,
          0,
          w,
          h,
          r,
          gradient(0, 0, w, h, material(243, 236, 227), material(230, 222, 214), material(214, 206, 204)),
        );
        box(
          0,
          0,
          w,
          h,
          r,
          gradient(
            0,
            0,
            0,
            39,
            "rgba(66,38,38," + 0.35 * recessed + ")",
            "rgba(83,49,45," + 0.075 * recessed + ")",
            "rgba(96,55,40,0)",
          ),
        );
      });
    }
    const radius = mix(3.3, wordRadius, flat);
    solid(
      span,
      thick,
      5,
      depth - 5,
      0,
      radius,
      "#fcf4f1",
      "#e1dce8",
      (w, h, r) => {
        box(0, 0, w, h, r, material(246, 237, 229));
        if (open > 0.001) box(2, 2, w - 4, h - 4, 1.7, "#a63820");
      },
      true,
    );
    if (travel > 0.01) {
      const z0 = pullZ + 4.55,
        z1 = 5.15,
        len = z1 - z0;
      // The interior is bounded by the rear panel, then the liner and two rails.
      plane(-68, 2.1, 5, "front", () => {
        box(0, 0, 136, 34, 1, gradient(0, 0, 0, 32, "#982711", "#df3919", "#ff5b26", "#ff7037"));
        box(
          0,
          0,
          136,
          34,
          1,
          gradient(0, 0, 136, 0, "#65110c55", "#a52d1000", "#ff5b2900", "#ab351323", "#63160268"),
        );
      });
      capture?.("cabinet");
      plane(-68, 34, z0, "top", () =>
        box(0, 0, 136, len, 0.4, gradient(0, 0, 0, len, "#fc5323", "#ff7742", "#f24919")),
      );
      capture?.("floor");
      plane(-63.8, 3.2, z0, "side", () => {
        box(0, 0, len, 32, 0, gradient(0, 0, len, 0, "#f54715", "#ff6434", "#ae2e13"));
        box(0, 0, len, 32, 0, gradient(0, 0, 0, 32, "#ffa78177", "#ff530b00", "#a1211455"));
      });
      capture?.("left");
      // A continuous solid right cheek with a warm bounce from the orange lining.
      plane(68.4, 3.15, z0, "side", () => {
        box(
          -0.15,
          -0.2,
          len + 0.3,
          32.7,
          0.4,
          gradient(0, 0, len, 0, "#bba99f", "#e3d7ca", "#e6d9d0", "#dbc9bf", "#b8a89f"),
        );
        box(0, 0, len, 32.5, 0, gradient(0, 0, 0, 32.5, "#fff3dd80", "#ffdfcf22", "#c9a79c33", "#67413a44"));
        box(0, 0.15, len, 1, 0.4, "#fff9e8b0");
        box(0, 31.6, len, 0.9, 0.3, "#9366564d");
      });
      capture?.("right");
      for (const x of [-68.4, 63.8]) {
        plane(x, 3, z0, "top", () => {
          box(
            -0.08,
            0,
            4.8,
            len + 0.3,
            0.3,
            gradient(0, 0, 0, len, "#f1cfb6", "#fff9eb", "#fffdf3", "#faede0", "#e2c0aa"),
          );
          box(x < 0 ? 3.95 : 0, 0, 0.8, len, 0, "#ff9867");
          box(x < 0 ? 0 : 3.9, 0, 0.7, len, 0, "#fffefa");
        });
      }
      capture?.("rails");
      if (open > 0.24) {
        // Upright, staggered inserts. The drawer face masks the lower edges.
        for (const i of [-1, 1, 0]) {
          if (capture) {
            // Store a face at its own origin, before rotation and clipping.
            ctx.save();
            tile(i, waveTime);
            ctx.restore();
            capture(i);
            continue;
          }
          const { u, v, side, lift, tilt } = tilePose(i, time, pullZ, project, stagger);
          if (lift < 0.001) continue;
          ctx.save();
          const [m, n] = project(-70, 1, pullZ + 4);
          ctx.beginPath();
          ctx.moveTo(m - 35, -160);
          ctx.lineTo(m - 35, n + 2 - 35 * sa * sp);
          ctx.lineTo(m + 175 * ca, n + 2 + 175 * sa * sp);
          ctx.lineTo(m + 175 * ca, -160);
          ctx.closePath();
          ctx.clip();
          const effect = effects?.[i + 1];
          const bounce = (effect?.lift || 0) * lift;
          // A hover or tap can lift the tile while a scroll moves the drawer.
          // Anchor the hit area to the resting tile in that scroll position.
          if (target && lift > .6) {
            ctx.save();
            ctx.translate(u, v);
            ctx.rotate(tilt);
            ctx.scale(side / 40, side / 40);
            target(i + 1, 0, -19, 40, 38);
            ctx.restore();
          }
          ctx.translate(u, v - bounce);
          ctx.rotate(tilt + (i || -0.4) * bounce * .009);
          ctx.scale(side / 40, side / 40);
          tile(i, waveTime, effect?.pulse);
          ctx.restore();
        }
      }
    }
    const inset = recessed * 0.95;
    solid(span - 2 * inset, thick - 2 * inset, pullZ, 5.1, inset, radius, "#fffefa", "#ccc4c1", (w, h, r) => {
      box(
        0,
        0,
        w,
        h,
        r,
        gradient(0, 0, w, h, material(255, 249, 240), material(242, 235, 225), material(225, 219, 215)),
      );
      if (flat < 1) {
        ctx.save();
        ctx.globalAlpha = recessed;
        ctx.lineWidth = 0.95;
        ctx.strokeStyle = gradient(0, 0, 1, h, "#ffffff", "#f9f3e9", "#c3bcb6");
        ctx.beginPath();
        ctx.roundRect(0.55, 0.55, w - 1.1, h - 1.1, r);
        ctx.stroke();
        for (let j = 7; j > 0; j--)
          box(w / 2 - 20 - j * 0.4, 17 - j * 0.32, 40 + j * 1.05, 9 + j * 0.72, 6, "rgba(72,35,22,.038)");
        ctx.restore();
      }
    });
    const handleW = mix(40, 48, flat),
      handleH = mix(8.7, 12, flat);
    solid(handleW, handleH, pullZ - 5, 5, 15 - flat, handleH / 2, "#ff7b51", "#c43c1a", (w, h, r) => {
      target?.(3, w / 2, h / 2, w + 4, 17);
      box(0, 0, w, h, r, orange);
      if (flat < 1) {
        ctx.save();
        ctx.globalAlpha = recessed;
        box(0, 0, w, h, r, gradient(0, 0, 0, h, "#ff946a", "#ff582f", "#fb4716", "#d43714"));
        box(2.9, 0.45, w - 5.8, 0.7, 0.35, "#ffd9bd8a");
        ctx.restore();
      }
    });
    capture?.("front");
    ctx.restore();
  };
}
