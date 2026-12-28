import { clamp, damp, hump, mix as lerp } from "../../engine/ease.js";
import { decoded } from "../../parts/decoded.js";

function ease(x) {
  const t = clamp(x);
  return t * t * (3 - 2 * t);
}

// The 208-pixel sprite sits inside a larger frame so the waving hand has room.
// `inside` is for the second place he turns up, the drawer in the questions: a canvas of his own, see-through and without buttons, that only
// moves between show(true) and show(false).
export function mountMascot(root, sound, inside) {
  const stage = root.querySelector("#mascot"),
    canvas = inside ?? stage.querySelector("canvas"),
    portrait = stage.querySelector("img"),
    img = inside ? new Image() : portrait;
  // The one on the page waits until you are near it, and somebody can get to the drawer without passing it.
  if (inside) img.src = portrait.src;
  // Drawing goes to the page's canvas, except for his face. See draw().
  let ctx = canvas.getContext("2d", { alpha: !!inside });
  const page = ctx,
    reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const colors = ["#050506", "#1b22c4", "#3f55ff", "#a9b9ff", "#fff"],
    warm = ["#050506", "#7a2410", "#ff5428", "#ffb39c", "#fff"];

  const now = () => performance.now() / 1000,
    pi = Math.PI;
  const sprite = document.createElement("canvas");
  sprite.width = sprite.height = 208;
  const original = sprite.getContext("2d");
  const head = document.createElement("canvas");
  head.width = head.height = 208;
  const face = head.getContext("2d");
  if (!ctx || !original || !face) return;
  original.imageSmoothingEnabled = false;
  const bg = colors[0],
    round = Math.round;
  const dot = (x, y, c) => {
    ctx.fillStyle = c;
    ctx.fillRect(round(x), round(y), 1, 1);
  };
  function line(x, y, u, v, thick, color) {
    const n = Math.ceil(Math.hypot(u - x, v - y)) || 1;
    ctx.fillStyle = color;
    for (let j = 0; j <= n; j++)
      ctx.fillRect(
        round(lerp(x, u, j / n)),
        round(lerp(y, v, j / n)),
        thick,
        thick,
      );
  }
  function oval(x, y, w, h, color) {
    ctx.fillStyle = color;
    for (let j = -h; j <= h; j++) {
      const l = round(w * Math.sqrt(Math.max(0, 1 - (j * j) / (h * h))));
      ctx.fillRect(round(x) - l, round(y) + j, l * 2 + 1, 1);
    }
  }
  const b2 = (x, y) => {
    const v = Math.floor(x) / 2 + Math.floor(y) ** 2 * 0.75;
    return v - Math.floor(v);
  };
  const pattern = Array.from({ length: 64 }, (_, k) => {
    let x = k % 8,
      y = k >> 3;
    return b2(x, y) + b2(x / 2, y / 2) / 4 + b2(x / 4, y / 4) / 16;
  });
  function tone(x, y, z) {
    const r = Math.max(0, Math.min(4, z)),
      a = r | 0;
    return a + (r - a > pattern[(x & 7) + 8 * (y & 7)] ? 1 : 0);
  }
  const ink = (x, y, z) => colors[tone(x, y, z)];
  // Each part of the arm is a round, lit segment. The elbow, wrist and fingers
  // have their own joints. Quantize the illumination at the site's pixel pitch.
  function limb(x, y, u, v, r, level, shade = 1) {
    const dx = u - x,
      dy = v - y,
      ll = dx * dx + dy * dy || 1;
    for (
      let j = Math.floor(Math.min(y, v) - r);
      j <= Math.ceil(Math.max(y, v) + r);
      j++
    ) {
      for (
        let i = Math.floor(Math.min(x, u) - r);
        i <= Math.ceil(Math.max(x, u) + r);
        i++
      ) {
        const t = clamp(((i - x) * dx + (j - y) * dy) / ll),
          a = (i - x - dx * t) / r,
          b = (j - y - dy * t) / r,
          d = a * a + b * b;
        if (d > 1) continue;
        const nz = Math.sqrt(1 - d),
          value = level + shade * (0.75 * nz - 0.32 * a - 0.38 * b - 0.45);
        dot(i, j, ink(i, j, value));
      }
    }
  }
  // side is 1 for the arm on the right of the picture and -1 for the one on the left.
  function hand(x, y, angle, open, side, pointing) {
    const s = Math.sin(angle),
      c = Math.cos(angle);
    const point = (i, j) => [
      round(x + i * side * c - j * s),
      round(y + i * side * s + j * c),
    ];
    const at = (a, b, u, v, w, z) => limb(...point(a, b), ...point(u, v), w, z);
    at(0, 1, 0, -9, 9, 3.02);
    at(-5, -8, -10 - 5 * open, -10 - 7 * open, 4.6, 3.4);
    if (pointing) at(-4, -10, -4, -12 - 17 * pointing, 4.1, 3.7);
    for (let i = 0; i < 3; i++) {
      const j = i - 1;
      at(
        6 * j,
        -11,
        6 * j + open * 3 * j,
        -14 - open * (13 - Math.abs(j) * 3),
        4.2,
        3.45,
      );
    }
    at(0, -8, 0, -12, 10.1, 3.6);
  }
  const empty = (x, y, w, h) => {
    ctx.fillStyle = bg;
    if (inside) ctx.clearRect(x, y, w, h);
    else ctx.fillRect(x, y, w, h);
  };
  // Takes one drawn arm out of the picture, and fills in the part of the card that its hand was covering.
  function clearArm(side) {
    empty(side > 0 ? 161 : -4, 136, 48, 72);
    empty(side > 0 ? 155 : 39, 195, 12, 13);
    for (let j = 146; j < 206; j++)
      for (let k = 142; k < 165 - Math.max(0, j - 195) * 0.58; k++) {
        const i = side > 0 ? k : 206 - k,
          card = j < 191 && k < 150;
        dot(
          i,
          j,
          ink(
            i,
            j,
            card
              ? k === 149 || j === 146
                ? 1.9
                : 0.96
              : 1.16 + (205 - j) * 0.009,
          ),
        );
      }
    // The metal bracket is on the left end of the card.
    if (side < 0)
      for (let j = 146; j < 201; j++)
        for (let i = 56; i < 62; i++)
          dot(i, j, ink(i, j, 3.3 - (i - 56) * 0.16));
  }
  // to: the angle of the raised arm, outward from straight up. sway swings it, and tip bends the wrist.
  function arm(side, lift, to, sway, tip, reach = 0, pointing = 0) {
    // The elbow travels outward first, followed by the hand. The palm lags at the turn.
    const X = (x) => (side > 0 ? x : 206 - x),
      elbowX = lerp(176, 179, lift),
      elbowY = lerp(184, 147, lift);
    const theta = lerp(-1.32, to, lift) + sway * lift;
    const len = lerp(18, 45 + reach, lift);
    const x = elbowX + Math.sin(theta) * len,
      y = elbowY - Math.cos(theta) * len;
    limb(X(145), 138, X(elbowX), elbowY, 15, 1.35);
    limb(X(elbowX), elbowY, X(x), y, 13.6, 1.62);
    const ux = Math.sin(theta),
      uy = -Math.cos(theta);
    limb(X(x - ux * 5), y - uy * 5, X(x - ux), y - uy, 11.8, 1.2);
    hand(
      X(x + ux * 6),
      y + uy * 6,
      side * (theta + tip * lift),
      pointing ? 0 : ease(lift * 1.8),
      side,
      pointing * lift,
    );
  }
  const headPath = new Path2D(
    "M42 0H155V83L141 102L128 104L119 110L107 113L94 112L84 109L73 103L67 99L52 97Z",
  );
  let eyeX = 0,
    eyeY = 0,
    lookX = 0,
    lookY = 0,
    visible = false,
    loaded = false;
  let heart = -100,
    lastTap = -100;
  let start = -100,
    spin = -100,
    burst = -100,
    blinkAt = now() + 3.1,
    smile = -100,
    nextFrame = 0,
    prev = 0,
    raf = 0,
    angle = 0,
    bump = -100,
    cutAt = -100;
  // What the card on the screen asks of him, and how far he has got with it.
  const REST = {
    lean: 0,
    grin: 0,
    talk: 0,
    nod: 0,
    cut: false,
    aim: null,
    push: 0,
    cube: null,
  };
  let ask = REST,
    cheerAt = -100,
    aim = 0.3;
  const pose = { x: 0, y: 0, lean: 0, grin: 0, nod: 0, cut: 0, point: 0 };

  // His outline, so that a background can go behind him. The dark parts inside it belong to him.
  const RIM = 3,
    cutout = document.createElement("canvas"),
    rims = [document.createElement("canvas"), document.createElement("canvas")],
    behind = document.createElement("canvas");
  for (const c of [cutout, ...rims]) c.width = c.height = 208;
  behind.width = 240;
  behind.height = 222;
  const spread = (from, r) => {
    const to = new Uint8Array(from.length);
    for (let y = 0; y < 208; y++)
      for (let x = 0; x < 208; x++)
        if (from[y * 208 + x])
          for (let j = Math.max(0, y - r); j <= Math.min(207, y + r); j++)
            for (let i = Math.max(0, x - r); i <= Math.min(207, x + r); i++)
              if ((i - x) ** 2 + (j - y) ** 2 <= r * r + 1) to[j * 208 + i] = 1;
    return to;
  };
  function trace() {
    const image = original.getImageData(0, 0, 208, 208),
      d = image.data,
      wide = spread(
        Uint8Array.from({ length: 208 * 208 }, (_, i) => +(d[i * 4 + 2] > 60)),
        3,
      ),
      outside = new Uint8Array(wide.length),
      queue = [];
    const visit = (x, y) => {
      const i = y * 208 + x;
      if (x < 0 || y < 0 || x > 207 || y > 207 || wide[i] || outside[i]) return;
      outside[i] = 1;
      queue.push(i);
    };
    for (let i = 0; i < 208; i++)
      [
        [i, 0],
        [0, i],
        [207, i],
      ].forEach((p) => visit(...p));
    while (queue.length) {
      const i = queue.pop(),
        x = i % 208,
        y = (i / 208) | 0;
      visit(x + 1, y);
      visit(x - 1, y);
      visit(x, y + 1);
      visit(x, y - 1);
    }
    const mask = spread(outside, 3).map((v) => 1 - v);
    mask.forEach((v, i) => v || (d[i * 4 + 3] = 0));
    cutout.getContext("2d").putImageData(image, 0, 0);
    // One white edge for his head, which tilts, and one for the rest of him.
    rims.forEach((c, part) => {
      const g = c.getContext("2d"),
        edge = g.createImageData(208, 208);
      spread(
        mask.map((v, i) => (v && i < 208 * 104 === !part ? 1 : 0)),
        RIM,
      ).forEach((v, i) => v && edge.data.fill(255, i * 4, i * 4 + 4));
      g.putImageData(edge, 0, 0);
    });
  }
  // A photo of a sunset behind him. The line crosses it, and leaves the squares that mean "nothing here".
  const bytes = (c) =>
    c
      .map((h) =>
        (h.length < 5 ? h.replace(/[^#]/g, "$&$&") : h)
          .match(/\w\w/g)
          .map((v) => parseInt(v, 16)),
      )
      .map(([r, g, b]) => (255 << 24) | (b << 16) | (g << 8) | r);
  const cold32 = bytes(colors),
    warm32 = bytes(warm);
  function backdrop(k, wipe) {
    const g = behind.getContext("2d"),
      image = g.createImageData(240, 222),
      out = new Uint32Array(image.data.buffer),
      line = 14 + wipe * 216;
    for (let y = 8; y < 222; y++)
      for (let x = 14; x < 228; x++) {
        const sun = Math.hypot(x - 196, y - 62) < 19,
          hill = y > 150 + 14 * Math.sin(x / 31) + 6 * Math.sin(x / 13);
        out[y * 240 + x] =
          x < line - 2
            ? cold32[
                tone(
                  x,
                  y,
                  ((((x - 14) / 12) | 0) + (((y - 8) / 12) | 0)) & 1 ? k : 0,
                )
              ]
            : x < line && wipe < 1
              ? cold32[tone(x, y, 4 * k)]
              : warm32[
                  tone(x, y, k * (sun ? 3.6 : hill ? 0.85 : 1.1 + y / 130))
                ];
      }
    g.putImageData(image, 0, 0);
    ctx.drawImage(behind, 0, 0);
    return line;
  }
  // The little orange cube, once it is close enough to be his. x and y are in his own pixels.
  function block({ x, y, s, light = 1 }) {
    const half = s / 2,
      tall = s * 1.05;
    for (let i = -round(s); i <= round(s); i++) {
      const e = half * (1 - Math.abs(i) / s),
        side = i < 0 ? 2.2 : 1.25;
      for (let j = round(y - e); j < round(y + e + tall); j++)
        dot(
          x + i,
          j,
          warm[tone(round(x + i), j, (j < round(y + e) ? 3.35 : side) * light)],
        );
    }
  }
  function eyes(x, y, blink) {
    // Use the same checker pattern as the surrounding cheek, even halfway through a blink.
    for (let j = -7; j <= 7; j++)
      for (let i = -5; i <= 5; i++)
        if ((i + j * 0.16) ** 2 / 26 + (j * j) / 54 < 1)
          dot(x + i, y + j, ink(x + i, y + j, 3.46 - 0.017 * j));
    if (blink > 0.68) {
      for (let i = -4; i <= 4; i++)
        line(
          x + i,
          y + 1 - 0.2 * i + 0.13 * i * i,
          x + i + 1,
          y + 1 - 0.2 * (i + 1) + 0.13 * (i + 1) ** 2,
          1,
          bg,
        );
      return;
    }
    const h = Math.max(1, round(5.4 * (1 - blink)));
    for (let j = -h; j <= h; j++) {
      let r = round(2.6 * Math.sqrt(1 - (j * j) / (h + 0.5) ** 2));
      line(
        x + eyeX - j * 0.2 - r,
        y + j + eyeY,
        x + eyeX - j * 0.2 + r,
        y + j + eyeY,
        1,
        bg,
      );
    }
  }
  function grin(open) {
    if (open < 0.08) return;
    for (let x = 95; x <= 117; x++) {
      const k = (x - 95) / 22,
        top = round(92 + 2 * k - 12 * k * k),
        depth = round(Math.sin(k * pi) * 9 * open);
      for (let y = 0; y <= depth; y++)
        dot(x, top + y, y > depth - 3 && depth > 5 ? colors[2] : bg);
    }
  }
  function fan(x, y, phase) {
    ctx.save();
    ctx.translate(x, y);
    ctx.beginPath();
    ctx.arc(0, 0, 17.2, 0, 2 * pi);
    ctx.clip();
    ctx.rotate(phase);
    ctx.drawImage(sprite, -x, -y);
    ctx.restore();
  }
  function sparkle(x, y, r, col) {
    line(x - r, y, x + r, y, 1, col);
    line(x, y - r, x, y + r, 1, col);
    if (r > 2) oval(x, y, 1, 1, col);
  }
  function sparks(age, originX, originY, count, wide) {
    if (age < 0 || age > 1) return;
    for (let i = 0; i < count; i++) {
      const a = pi * (1.07 + (0.86 * i) / (count - 1)),
        d = wide * (0.55 + 0.55 * ease(age)) * (i % 2 ? 0.87 : 1);
      const x = originX + d * Math.cos(a),
        y = originY + d * Math.sin(a) + age * age * 10;
      sparkle(
        x,
        y,
        round((i % 2 ? 2 : 4) * Math.sin(age * pi)),
        i % 2 ? colors[3] : colors[4],
      );
    }
  }
  function love(age) {
    if (age <= 0 || age > 1.42) return;
    const pattern = [
      "0110110",
      "1111111",
      "1111111",
      "0111110",
      "0011100",
      "0001000",
    ];
    const unit = age < 0.12 || age > 1.2 ? 1 : 2;
    const x = round(45 - 6 * Math.sin(age * 3)),
      y = round(72 - 43 * age);
    pattern.forEach((row, j) =>
      [...row].forEach((v, i) => {
        if (v === "1") {
          ctx.fillStyle = i === 1 && j === 1 ? "#fff" : "#ff5428";
          ctx.fillRect(x + i * unit, y + j * unit, unit, unit);
        }
      }),
    );
  }
  function draw(t) {
    const dt = Math.min(0.07, t - prev);
    prev = t;
    const still = reduced.matches,
      a = t - start,
      f = t - spin;
    const wave = still
      ? +!!inside // without movement he holds his hand up
      : ease(a / 0.36) * (1 - ease((a - 1.69) / 0.43));
    const moving = wave > 0.01,
      phase = still ? 1 : (a - 0.36) * pi * 4.1;
    if (t > blinkAt + 0.17) blinkAt = t + 2.3 + Math.random() * 3.2;
    const blink = still
      ? 0
      : Math.max(0, 1 - Math.abs(t - blinkAt - 0.085) / 0.085);
    const go = (k, to, rate) => (pose[k] = damp(pose[k], to, rate, dt));
    go("x", lookX, 11);
    go("y", lookY, 11);
    go("lean", ask.lean, 5);
    go("grin", ask.grin, 9);
    go("nod", ask.nod, 14);
    go("point", ask.aim === null ? 0 : 1, 7);
    if (ask.aim !== null) aim = damp(aim, ask.aim, 9, dt);
    const c = t - cheerAt,
      cheer = still ? 0 : ease(c / 0.2) * (1 - ease((c - 1.5) / 0.4)),
      right = Math.max(wave, cheer),
      left = still ? 0 : Math.max(pose.point > 0.02 ? pose.point : 0, cheer);
    if (!ask.cut || right > 0.01 || left > 0.01)
      pose.cut = damp(pose.cut, 0, right > 0.01 || left > 0.01 ? 40 : 9, dt);
    else {
      if (pose.cut < 0.05) cutAt = t;
      pose.cut = damp(Math.max(pose.cut, 0.06), 1, 8, dt);
    }
    const cut = still || pose.cut < 0.05 ? 0 : pose.cut;
    const active = f >= 0 && f < 3.6;
    const speed = active ? Math.min(1, f * 3.8) * ease((3.6 - f) / 1.75) : 0;
    angle += dt * (0.32 + speed * 12);
    const bob = still
      ? 0
      : round(
          1.05 * Math.sin(t * 2.34) -
            wave * 2 -
            cheer * 7 * Math.abs(Math.sin(c * 9)) +
            5 * hump((t - bump) / 0.3),
        );
    const tilt = still
      ? 0
      : Math.sin(t * 1.9) * 0.012 +
        pose.x * 0.04 -
        wave * 0.092 +
        pose.lean * 0.075;
    eyeX = still ? 0 : round(pose.x * 2.3);
    eyeY = still ? 0 : round(pose.y * 2.2);
    ctx.imageSmoothingEnabled = false;
    empty(0, 0, 240, 222);
    const headX = still ? 0 : round(pose.x * 1.6),
      headY = still ? 0 : round(pose.y * 1.6 + pose.nod * 5);
    const turn = () => {
      ctx.translate(103 + headX, 109 + headY);
      ctx.rotate(tilt);
      ctx.translate(-103, -109);
    };
    const edge = cut && backdrop(cut, ease((t - cutAt - 0.45) / 0.85));
    ctx.save();
    ctx.translate(14, 12 + bob);
    if (cut) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(-14, -20, edge, 260);
      ctx.clip();
      ctx.globalAlpha = cut > 0.5 ? 1 : 0;
      ctx.drawImage(rims[1], 0, 0);
      turn();
      ctx.drawImage(rims[0], 0, 0);
      ctx.restore();
    }
    // A fixed hoodie and neck behind an independently pivoted head.
    ctx.drawImage(cutout, 0, 103, 208, 105, 0, 103, 208, 105);
    limb(103, 107, 103, 116, 13, 2.7, 0.68);
    if (right > 0.01) {
      clearArm(1);
      if (cheer > wave) arm(1, cheer, 0.22, 0.16 * Math.sin(c * 15), 0.2);
      else
        arm(
          1,
          wave,
          0.05,
          0.2 * Math.sin(phase),
          0.33 * Math.sin(phase - 0.45),
        );
    }
    if (left > 0.01) {
      clearArm(-1);
      if (cheer > 0.01)
        arm(
          -1,
          left,
          lerp(aim, 0.22, cheer),
          0.16 * cheer * Math.sin(c * 15),
          0.2,
        );
      else
        arm(-1, left, aim, 0.03 * Math.sin(t * 3), 0.35, -8 + ask.push * 5, 1);
    }
    // Draw the face upright, then tilt it whole. Safari greys single pixels drawn at an angle.
    ctx = face;
    ctx.clearRect(0, 0, 208, 208);
    ctx.drawImage(cutout, 0, 0);
    if (blink || eyeX || eyeY) {
      eyes(83, 71, blink);
      eyes(115, 65, blink);
    }
    grin(
      Math.max(
        wave,
        cheer,
        still ? 0 : pose.grin,
        still ? 0 : ask.talk,
        ease((t - smile) / 0.19) * (1 - ease((t - smile - 0.68) / 0.25)),
      ),
    );
    ctx = page;
    ctx.save();
    turn();
    ctx.clip(headPath);
    ctx.drawImage(head, 0, 0);
    ctx.restore();
    if (!still) {
      fan(85.5, 168.5, angle);
      fan(125.5, 168.5, angle);
    }
    if (moving) {
      const op = Math.sin(phase);
      if (wave > 0.87)
        for (let i = 0; i < 3; i++) {
          const x = 171 + i * 9 + round(op * 4),
            y = 53 + Math.abs(i - 1) * 4;
          line(x, y, x + 3 * i - 3, y - 6, 2, colors[3]);
        }
    }
    if (!still) {
      love(t - heart);
      sparks(t - burst, 104, 89, 7, 91);
      sparks(f, 105, 184, 9, 85);
    }
    // His voice, as the same little bars the page draws.
    if (!still && ask.talk > 0)
      for (let i = 0; i < 6; i++) {
        const h = round(
          (2 +
            11 *
              Math.abs(Math.sin(i * 1.7 + t * 6) * Math.sin(i * 0.6 + t * 2))) *
            (1 - i * 0.1),
        );
        ctx.fillStyle = warm[2];
        ctx.fillRect(40 - i * 8, 90 - h, 4, h * 2);
      }
    if (!still && ask.cube) block(ask.cube);
    ctx.restore();
    // He leans in whole pixels, a few rows at a time, because Safari greys anything drawn at an angle.
    const far = still ? 0 : pose.lean * 26;
    for (let y = 0, from = 0; y <= 222; y++) {
      const shift = round((far * (222 - from)) / 222);
      if (y < 222 && round((far * (222 - y)) / 222) === shift) continue;
      if (shift) {
        ctx.drawImage(
          canvas,
          0,
          from,
          240,
          y - from,
          shift,
          from,
          240,
          y - from,
        );
        ctx.fillStyle = bg;
        ctx.fillRect(
          shift > 0 ? 0 : 240 + shift,
          from,
          Math.abs(shift),
          y - from,
        );
      }
      from = y;
    }
  }
  function frame(ms) {
    if (!visible || !loaded) return;
    if (ms >= nextFrame) {
      draw(ms / 1000);
      nextFrame = ms + 1000 / 30 - 2;
    }
    if (!reduced.matches && !document.hidden)
      raf = requestAnimationFrame(frame);
  }
  function resume() {
    cancelAnimationFrame(raf);
    nextFrame = 0;
    frame(performance.now());
  }
  const status = root.querySelector(".response");
  function reply(text) {
    status.textContent = text;
  }
  function wave(manual = true) {
    const t = now();
    if (t - start >= 0 && t - start < 0.25 && manual) {
      reply("Hey, thanks for stopping by!");
      return;
    }
    start = t;
    burst = t + 0.22;
    smile = t;
    if (manual) {
      reply("Hey, thanks for stopping by!");
      sound.ui("tok", { v: 0.4 });
    }
    resume();
  }
  function boost() {
    spin = smile = now();
    reply("Fans at full speed!");
    sound.ui("note", { n: 9, v: 0.4 });
    resume();
  }
  if (!inside) {
    stage.querySelector(".fans-hit").onclick = boost;
    stage.querySelector(".hello-hit").onclick = () => {
      const t = now();
      if (t - lastTap < 0.65) {
        heart = t;
        smile = t;
        reply("Right back at you!");
        sound.ui("note", { n: 12, v: 0.45 });
        resume();
      } else wave();
      lastTap = t;
    };
  }
  document.addEventListener("visibilitychange", resume);
  reduced.addEventListener?.("change", resume);
  const show = (on) => {
    if (on === visible) return;
    visible = on;
    if (on) resume();
    else cancelAnimationFrame(raf);
  };
  function ready() {
    original.drawImage(img, 0, 0, 208, 208);
    trace();
    loaded = true;
    draw(now());
    if (inside) return resume();
    stage.classList.add("ready");
    new IntersectionObserver(([v]) => show(v.isIntersecting)).observe(stage);
  }
  // Safari can report the picture loaded before it can be drawn, which leaves him blank.
  decoded(img).then(ready, () => {
    if (img.complete && img.naturalWidth) ready();
    else img.addEventListener("load", ready, { once: true });
  });
  // What the cards ask of him. See cards.js.
  return {
    show,
    smile: () => (smile = now()),
    wave: () => wave(false),
    heart: () => (heart = smile = now()),
    cheer: () => (cheerAt = smile = now()),
    // Something landed in his hands: he dips, and the fans go.
    caught: () => (bump = spin = smile = now()),
    act: (o) => (ask = { ...REST, ...o }),
    look(x, y) {
      lookX = clamp(x, -1, 1);
      lookY = clamp(y, -1, 1);
    },
  };
}
