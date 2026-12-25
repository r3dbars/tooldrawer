import { clamp, mix as lerp } from '../../engine/ease.js';

function ease(x) {
  const t = clamp(x);
  return t * t * (3 - 2 * t);
}

// The 208-pixel sprite sits inside a larger frame so the waving hand has room.
export function mountMascot(root, sound) {
  const stage = root.querySelector('#mascot'),
    canvas = stage.querySelector('canvas'),
    img = stage.querySelector('img');
  // Drawing goes to the page's canvas, except for his face. See draw().
  let ctx = canvas.getContext('2d', { alpha: false });
  const page = ctx,
    reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const colors = ['#050506', '#1b22c4', '#3f55ff', '#a9b9ff', '#fff'];

  const now = () => performance.now() / 1000,
    pi = Math.PI;
  const sprite = document.createElement('canvas');
  sprite.width = sprite.height = 208;
  const original = sprite.getContext('2d');
  const head = document.createElement('canvas');
  head.width = head.height = 208;
  const face = head.getContext('2d');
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
      ctx.fillRect(round(lerp(x, u, j / n)), round(lerp(y, v, j / n)), thick, thick);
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
  function ink(x, y, z) {
    const r = Math.max(0, Math.min(4, z)),
      a = r | 0;
    return colors[a + (r - a > pattern[(x & 7) + 8 * (y & 7)] ? 1 : 0)];
  }
  // Each part of the arm is a round, lit segment. The elbow, wrist and fingers
  // have their own joints. Quantize the illumination at the site's pixel pitch.
  function limb(x, y, u, v, r, level, shade = 1) {
    const dx = u - x,
      dy = v - y,
      ll = dx * dx + dy * dy || 1;
    for (let j = Math.floor(Math.min(y, v) - r); j <= Math.ceil(Math.max(y, v) + r); j++) {
      for (let i = Math.floor(Math.min(x, u) - r); i <= Math.ceil(Math.max(x, u) + r); i++) {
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
  function hand(x, y, angle, open) {
    const s = Math.sin(angle),
      c = Math.cos(angle);
    const point = (i, j) => [round(x + i * c - j * s), round(y + i * s + j * c)];
    const at = (a, b, u, v, w, z) => limb(...point(a, b), ...point(u, v), w, z);
    at(0, 1, 0, -9, 9, 3.02);
    at(-5, -8, -10 - 5 * open, -10 - 7 * open, 4.6, 3.4);
    for (let i = 0; i < 3; i++) {
      const j = i - 1;
      at(6 * j, -11, 6 * j + open * 3 * j, -14 - open * (13 - Math.abs(j) * 3), 4.2, 3.45);
    }
    at(0, -8, 0, -12, 10.1, 3.6);
  }
  function arm(lift, phase) {
    // The elbow travels outward first, followed by the hand. The palm lags at the turn.
    const elbowX = lerp(176, 179, lift),
      elbowY = lerp(184, 147, lift);
    const theta = lerp(-1.32, 0.05, lift) + 0.2 * lift * Math.sin(phase);
    const len = lerp(18, 45, lift);
    const x = elbowX + Math.sin(theta) * len,
      y = elbowY - Math.cos(theta) * len;
    limb(145, 138, elbowX, elbowY, 15, 1.35);
    limb(elbowX, elbowY, x, y, 13.6, 1.62);
    const ux = Math.sin(theta),
      uy = -Math.cos(theta);
    limb(x - ux * 5, y - uy * 5, x - ux, y - uy, 11.8, 1.2);
    hand(x + ux * 6, y + uy * 6, theta + 0.33 * lift * Math.sin(phase - 0.45), ease(lift * 1.8));
  }
  const headPath = new Path2D(
    'M42 0H155V83L141 102L128 104L119 110L107 113L94 112L84 109L73 103L67 99L52 97Z',
  );
  let eyeX = 0,
    eyeY = 0,
    lookX = 0,
    lookY = 0,
    entered = false,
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
    angle = 0;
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
      line(x + eyeX - j * 0.2 - r, y + j + eyeY, x + eyeX - j * 0.2 + r, y + j + eyeY, 1, bg);
    }
  }
  function grin(open) {
    if (open < 0.08) return;
    for (let x = 95; x <= 117; x++) {
      const k = (x - 95) / 22,
        top = round(92 + 2 * k - 12 * k * k),
        depth = round(Math.sin(k * pi) * 9 * open);
      for (let y = 0; y <= depth; y++) dot(x, top + y, y > depth - 3 && depth > 5 ? colors[2] : bg);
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
      sparkle(x, y, round((i % 2 ? 2 : 4) * Math.sin(age * pi)), i % 2 ? colors[3] : colors[4]);
    }
  }
  function love(age) {
    if (age <= 0 || age > 1.42) return;
    const pattern = ['0110110', '1111111', '1111111', '0111110', '0011100', '0001000'];
    const unit = age < 0.12 || age > 1.2 ? 1 : 2;
    const x = round(45 - 6 * Math.sin(age * 3)),
      y = round(72 - 43 * age);
    pattern.forEach((row, j) =>
      [...row].forEach((v, i) => {
        if (v === '1') {
          ctx.fillStyle = i === 1 && j === 1 ? '#fff' : '#ff5428';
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
    const wave = still ? 0 : ease(a / 0.36) * (1 - ease((a - 1.69) / 0.43));
    const moving = wave > 0.01,
      phase = (a - 0.36) * pi * 4.1;
    if (t > blinkAt + 0.17) blinkAt = t + 2.3 + Math.random() * 3.2;
    const blink = still ? 0 : Math.max(0, 1 - Math.abs(t - blinkAt - 0.085) / 0.085);
    const active = f >= 0 && f < 3.6;
    const speed = active ? Math.min(1, f * 3.8) * ease((3.6 - f) / 1.75) : 0;
    angle += dt * (0.32 + speed * 12);
    const bob = still ? 0 : round(1.05 * Math.sin(t * 2.34) - wave * 2);
    const tilt = still ? 0 : Math.sin(t * 1.9) * 0.012 + lookX * 0.032 - wave * 0.092;
    eyeX = still ? 0 : round(lookX * 1.65);
    eyeY = still ? 0 : round(lookY * 1.45);
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, 240, 222);
    ctx.save();
    ctx.translate(14, 12 + bob);
    // A fixed hoodie and neck behind an independently pivoted head.
    ctx.drawImage(sprite, 0, 103, 208, 105, 0, 103, 208, 105);
    limb(103, 107, 103, 116, 13, 2.7, 0.68);
    if (moving) {
      ctx.fillStyle = bg;
      ctx.fillRect(161, 136, 48, 72);
      ctx.fillRect(155, 195, 12, 13);
      for (let j = 146; j < 206; j++)
        for (let i = 142; i < 165 - Math.max(0, j - 195) * 0.58; i++) {
          const card = j < 191 && i < 150;
          dot(i, j, ink(i, j, card ? (i === 149 || j === 146 ? 1.9 : 0.96) : 1.16 + (205 - j) * 0.009));
        }
      arm(wave, phase);
    }
    // Draw the face upright, then tilt it whole. Safari greys single pixels drawn at an angle.
    ctx = face;
    ctx.clearRect(0, 0, 208, 208);
    ctx.drawImage(sprite, 0, 0);
    if (blink || eyeX || eyeY) {
      eyes(83, 71, blink);
      eyes(115, 65, blink);
    }
    grin(Math.max(wave, ease((t - smile) / 0.19) * (1 - ease((t - smile - 0.68) / 0.25))));
    ctx = page;
    ctx.save();
    ctx.translate(103, 109);
    ctx.rotate(tilt);
    ctx.translate(-103, -109);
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
    ctx.restore();
  }
  function frame(ms) {
    if (!visible || !loaded) return;
    if (ms >= nextFrame) {
      draw(ms / 1000);
      nextFrame = ms + 1000 / 30 - 2;
    }
    if (!reduced.matches && !document.hidden) raf = requestAnimationFrame(frame);
  }
  function resume() {
    cancelAnimationFrame(raf);
    nextFrame = 0;
    frame(performance.now());
  }
  const status = root.querySelector('.response');
  function reply(text) {
    status.textContent = text;
  }
  function wave(manual = true) {
    const t = now();
    if (t - start >= 0 && t - start < 0.25 && manual) {
      reply('Hey, thanks for stopping by!');
      return;
    }
    start = t;
    burst = t + 0.22;
    smile = t;
    if (manual) {
      reply('Hey, thanks for stopping by!');
      sound.ui('tok', { v: 0.4 });
    }
    resume();
  }
  function boost() {
    spin = smile = now();
    reply('Fans at full speed!');
    sound.ui('note', { n: 9, v: 0.4 });
    resume();
  }
  const hello = stage.querySelector('.hello-hit'),
    gpu = stage.querySelector('.fans-hit');
  hello.onclick = () => {
    const t = now();
    if (t - lastTap < 0.65) {
      heart = t;
      smile = t;
      reply('Right back at you!');
      sound.ui('note', { n: 12, v: 0.45 });
      resume();
    } else wave();
    lastTap = t;
  };
  gpu.onclick = boost;
  document.addEventListener('visibilitychange', resume);
  reduced.addEventListener?.('change', resume);
  function ready() {
    original.drawImage(img, 0, 0, 208, 208);
    loaded = true;
    draw(now());
    stage.classList.add('ready');
    new IntersectionObserver(
      ([v]) => {
        visible = v.isIntersecting;
        if (v.intersectionRatio > 0.6 && !entered) {
          entered = true;
          start = now() + 0.48;
          burst = start + 0.21;
        }
        if (!visible) {
          entered = false;
          cancelAnimationFrame(raf);
        } else resume();
      },
      { threshold: [0, 0.61] },
    ).observe(stage);
  }
  // Safari can report the picture loaded before it can be drawn, which leaves him blank.
  img.decode().then(ready, () => {
    if (img.complete && img.naturalWidth) ready();
    else img.addEventListener('load', ready, { once: true });
  });
  // What the cards ask of him. See cards.js.
  return {
    smile: () => (smile = now()),
    fans: () => (spin = smile = now()),
    wave: () => wave(false),
    heart: () => (heart = smile = now()),
    look(x, y) {
      lookX = clamp(x, -1, 1);
      lookY = clamp(y, -1, 1);
    },
  };
}
