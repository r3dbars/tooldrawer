import waves from "./waves.json";
// Small generative illustrations. Coordinates are in CSS pixels.
const tau = 2 * Math.PI;
const noise = (x, y) => {
  let n = Math.imul(x, 374761393) + Math.imul(y, 668265263);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
};
const bump = (x) => Math.exp(-x * x);
function palette(ctx) {
  const s = getComputedStyle(ctx.canvas);
  return { ink: s.color, gold: s.getPropertyValue("--accent-dot"), paper: s.getPropertyValue("--paper-dot") };
}
function dot(c, x, y, r, alpha = 1) {
  c.globalAlpha = alpha;
  c.beginPath();
  c.arc(x, y, r, 0, tau);
  c.fill();
}
function resizeArt(el) {
  const w = el.clientWidth,
    h = el.clientHeight;
  const ratio = Math.min(devicePixelRatio || 1, 2);
  el.width = Math.round(w * ratio);
  el.height = Math.round(h * ratio);
  const c = el.getContext("2d");
  c.setTransform(ratio, 0, 0, ratio, 0, 0);
  return { c, w, h, ...palette(c) };
}
// One sheet of dots viewed edge-on, with the sound envelope displacing the ridges.
function sea({ c, w, h, ink, gold }, t, level) {
  const nx = Math.round(w / 4.4);
  for (let j = 0; j <= 32; j++) {
    const z = j / 32;
    c.fillStyle = j === 14 || j === 15 ? gold : ink;
    const y0 = 0.35 + z * 0.34;
    for (let i = 0; i <= nx; i++) {
      const x = i / nx,
        centre = x - 0.5;
      const y =
        y0 +
        (0.22 + 0.09 * level) * Math.sin(tau * (x * 1.54 - z * 0.55) + t * 1.3) * bump(centre * 3.4) +
        0.094 * Math.cos(x * 15 + z * 5 - t * 0.85) +
        0.046 * Math.sin(centre * 17 - z * 3 + t);
      const strength = 0.28 + 0.72 * Math.sin(z * 4.4 - x * 7 + t * 0.6) ** 2;
      dot(
        c,
        x * w,
        h * y,
        0.57 + strength * 1.03,
        (j === 14 || j === 15 ? 0.98 : 0.35 + strength * 0.59) * Math.min(1, x * 18, (1 - x) * 18),
      );
    }
  }
}
// Cache the three tiny text stencils, so playback never reads pixels per frame.
const cues = [["We started", "this podcast"], ["in a closet."], ["Now we have", "a studio."]];
const stencils = [];
function cuePixels(cue) {
  if (stencils[cue]) return stencils[cue];
  const words = cues[cue];
  const mask = document.createElement("canvas");
  mask.width = 65;
  mask.height = 24;
  const shape = mask.getContext("2d", { willReadFrequently: true });
  shape.font = "bold 10px Arial";
  words.forEach((word, i) => shape.fillText(word, 2, (words.length === 1 ? 15 : 9) + 12 * i, 62));
  const pixels = shape.getImageData(0, 0, 65, 24).data;

  return (stencils[cue] = pixels);
}
const cueAt = (t) => (t >= 3 ? 2 : t >= 1.72 ? 1 : 0);

function letters({ c, w, h, ink, gold }, t, level, cue) {
  const step = Math.min(5, w / 114),
    width = step * 65,
    x0 = (w - width) * 0.86;

  c.fillStyle = ink;
  for (let i = 0; i < 32; i++) {
    const x = i / 32,
      xx = x0 - (35 - i) * step;
    const a =
      1 + Math.round((8 + level * 4) * Math.sin(x * Math.PI) * (0.2 + 0.8 * Math.sin(x * 11 + t * 3) ** 2));
    for (let j = -a; j <= a; j++) dot(c, xx, h * 0.5 + j * step, step * 0.34, 0.32 + 0.68 * x);
  }
  c.fillStyle = gold;
  c.fillRect(x0 - step * 1.6, h / 2 - 12 * step, step * 0.78, 24 * step);
  const pixels = cuePixels(cue);
  c.fillStyle = ink;
  for (let j = 0; j < 24; j++)
    for (let i = 0; i < 65; i++) {
      const a = pixels[(j * 65 + i) * 4 + 3] / 255;
      if (a > 0.1)
        dot(c, x0 + i * step, h * 0.5 + (j - 11.5) * step, step * (0.15 + 0.28 * a), Math.min(1, a * 2));
    }
  c.fillStyle = gold;
  c.fillRect(x0 + step * [63, 55, 44][cue], h * 0.5 + step * (cue === 1 ? -4 : 0.5), step * 1.2, step * 8);
}
function signal({ c, w, h, ink, gold }, t, level, clean) {
  const nx = Math.ceil(w / 4);
  const spread = clean ? 0.025 : 0.34;
  for (let i = 0; i < nx; i++) {
    const x = i / nx,
      envelope = Math.sin(x * Math.PI) ** 0.7;
    const y = 0.5 + (0.24 + 0.08 * level) * envelope * Math.sin(x * 17 + t * 2) * Math.cos(x * 4.8 - t);
    c.fillStyle = ink;
    for (let j = 0; j < 32; j++) {
      const r = noise(i, j) * 2 - 1;
      const dy = r * spread * (0.6 + noise(i + 18, j) * 0.6) + 0.03 * Math.sin(t * 5 + i + j) * spread;
      dot(c, x * w, (y + dy) * h, 0.5 + noise(j + 89, i), (0.15 + 0.66 * (1 - Math.abs(r))) * envelope);
    }
    c.fillStyle = gold;
    dot(c, x * w, y * h, 1.85);
  }
}
function audioArt(el, d) {
  const dark = matchMedia("(prefers-color-scheme: dark)");
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let art,
    last,
    time = 0,
    playing = false,
    levels = waves["/examples/" + d.clip + ".mp3"],
    clean = false;
  let raf,
    visible = true;
  const started = performance.now();
  function render(now) {
    if (!art || !visible || !art.w || !art.h) return;
    const idle = !playing && time === 0 && !reduced.matches && now - started < 3200;
    const t = reduced.matches ? 0 : playing || time ? time : Math.min(1, (now - started) / 3200) * 0.72;
    if (idle && now - last < 33) {
      raf = requestAnimationFrame(render);
      return;
    }
    const p = Math.min(63, (63 * time) / d.seconds),
      i = Math.floor(p);
    const level = reduced.matches
      ? 0.34
      : (levels[i] + ((levels[i + 1] ?? levels[i]) - levels[i]) * (p - i)) / 7;
    const { c, w, h } = art;
    c.clearRect(0, 0, w, h);
    c.globalAlpha = 1;
    if (d.id === "voice") sea(art, t, level);
    else if (d.id === "transcribe") letters(art, t, level, cueAt(time));
    else signal(art, t, level, clean);
    c.globalAlpha = 1;
    last = now;
    if (idle) raf = requestAnimationFrame(render);
  }
  function refresh() {
    cancelAnimationFrame(raf);
    art = resizeArt(el);
    render(performance.now());
  }
  const resize = new ResizeObserver(refresh);
  const viewport = new IntersectionObserver(([e]) => {
    visible = e.isIntersecting;
    refresh();
  });
  resize.observe(el);
  viewport.observe(el);
  dark.addEventListener("change", refresh);
  reduced.addEventListener("change", refresh);
  return {
    update(at, on, data, enhanced) {
      const now = performance.now();
      const changed =
        playing !== on ||
        clean !== enhanced ||
        !on ||
        (!time && at) ||
        (d.id === "transcribe" && cueAt(at) !== cueAt(time));
      time = at;
      playing = on;
      levels = data;
      clean = enhanced;
      if (!changed && (now - last < 33 || reduced.matches)) return;
      cancelAnimationFrame(raf);
      render(now);
    },
    destroy() {
      cancelAnimationFrame(raf);
      resize.disconnect();
      viewport.disconnect();
      dark.removeEventListener("change", refresh);
      reduced.removeEventListener("change", refresh);
    },
  };
}

// A screen-printed landscape and a single daisy. The same foreground is
// painted over the landscape or a transparency grid, at identical coordinates.
function flower({ c, w, h, ink, paper, gold }, original) {
  c.fillStyle = ink;
  if (original) {
    const spacing = 3;
    for (let i = 0; i < w / spacing; i++) {
      const x = i * spacing;
      const ridge =
        h * (0.38 + 0.09 * Math.sin(x / 49) + 0.064 * Math.cos(x / 23) + 0.018 * Math.sin(x * 0.3));
      const near = h * (0.68 + 0.14 * Math.cos(x / 55));
      for (let y = 0; y < h; y += spacing) {
        const dark = y > near;
        const shade = dark ? 0.7 + 0.25 * noise(i, y) : y > ridge ? 0.25 + 0.27 * noise(i, y) : 0.06;
        dot(c, x, y, dark ? 1.34 : y > ridge ? 1.14 : 0.78, shade * 0.52);
      }
    }
    c.fillStyle = gold;
    dot(c, w * 0.185, h * 0.24, h * 0.099, 0.16);
  } else {
    for (let i = 0; i < w; i += 9)
      for (let j = 0; j < h; j += 9) {
        if ((i + j) % 2 === 0) {
          c.globalAlpha = 0.065;
          c.fillRect(i, j, 9, 9);
        }
      }
  }
  c.save();
  c.translate(w * 0.5, h * 0.445);
  c.scale(h / 200, h / 200);
  c.globalAlpha = 1;
  c.strokeStyle = ink;
  c.lineWidth = 4;
  c.beginPath();
  c.moveTo(0, 0);
  c.bezierCurveTo(-8, 40, 4, 77, 12, 127);
  c.stroke();
  for (const dir of [-1, 1]) {
    c.save();
    c.translate(3, dir === 1 ? 92 : 106);
    c.scale(dir, 1);
    c.beginPath();
    c.moveTo(0, 0);
    c.quadraticCurveTo(30, -53, 86, -51);
    c.quadraticCurveTo(62, -1, 0, 0);
    c.fillStyle = ink;
    c.fill();
    c.strokeStyle = paper;
    c.lineWidth = 1.5;
    c.stroke();
    c.beginPath();
    c.moveTo(1, 0);
    c.quadraticCurveTo(39, -29, 85, -51);
    c.stroke();
    c.restore();
  }
  for (let i = 0; i < 14; i++) {
    c.save();
    c.rotate((i * tau) / 14 + 0.12);
    const len = 64 + 13 * noise(i, 4);
    c.beginPath();
    c.moveTo(0, 0);
    c.bezierCurveTo(-16, -20, -21, -len, 0, -len);
    c.bezierCurveTo(21, -len, 16, -20, 0, 0);
    c.fillStyle = ink;
    c.fill();
    c.strokeStyle = paper;
    c.lineWidth = 1.4;
    c.stroke();
    c.fillStyle = paper;
    for (let j = 0; j < 15; j++)
      for (let k = -3; k <= 3; k++) {
        if (Math.abs(k) < 3.4 * Math.sin(0.32 + j * 0.18))
          dot(c, k * 3, -len + 4 + j * 3, 0.52 + noise(j, i + k) * 0.65, 1 - j / 15);
      }
    c.restore();
  }
  c.fillStyle = gold;
  dot(c, 0, 0, 24);
  c.fillStyle = ink;
  for (let j = 0; j < 136; j++)
    dot(c, Math.cos(j * 2.4) * Math.sqrt(j * 3.6), Math.sin(j * 2.4) * Math.sqrt(j * 3.6), 1, 0.84);
  c.restore();
}

function butterfly({ c, w, h, ink, gold }, original) {
  // Same mathematical specimen sampled at 3x the density on each axis.
  const spacing = original ? 6 : 2;
  const scale = Math.min(w / 330, h / 195);
  const count = Math.floor((146 * scale) / spacing);
  for (let i = -count; i <= count; i++)
    for (let j = -count; j <= count; j++) {
      const x = Math.abs((i * spacing) / scale),
        y = (j * spacing) / scale;
      const angle = Math.atan2(y, x),
        r = Math.hypot(x, y);
      const len = 145 * bump((angle + 0.48) / 0.63) + 100 * bump((angle - 0.79) / 0.56);
      const edge = len * (0.95 + 0.04 * Math.cos(angle * 25) + 0.02 * Math.cos(angle * 39));
      const ring = Math.hypot((x - 91) * 0.93, y + 45);
      const dot2 = Math.hypot(x - 62, y - 51);
      const eyes = ring < 15 || dot2 < 10;
      const vein = Math.abs(Math.sin(angle * 14 + 0.00016 * r * r));
      const body = x < 7 * bump((y - 10) / 46) && Math.abs(y) < 59;
      if (!body && r > edge) continue;
      const border = r / edge > 0.82;
      const dark = body || border || vein < 0.2 || r < 30;
      c.fillStyle = eyes && (ring > 7 || dot2 < 10) ? gold : ink;
      const d = eyes ? 0.99 : dark ? 0.94 : 0.2 + 0.55 * (1 - r / edge) + 0.17 * noise(i, j);
      if (original) {
        c.globalAlpha = d;
        c.fillRect(w / 2 + i * spacing - spacing / 2, h / 2 + j * spacing - spacing / 2, spacing, spacing);
      } else dot(c, w / 2 + i * spacing, h / 2 + j * spacing, spacing * (0.28 + 0.21 * d), d);
    }
  c.fillStyle = ink;
  for (let i = -1; i < 2; i += 2)
    for (let k = 0; k < 18; k++)
      dot(c, w / 2 + i * (2 + k * k * 0.063) * scale, h / 2 - (30 + k * 2.5) * scale, k === 17 ? 2 : 1);
  c.globalAlpha = 1;
}

function compareArt(box, d) {
  const layers = [...box.querySelectorAll("canvas")];
  const mode = matchMedia("(prefers-color-scheme: dark)");
  function paint() {
    layers.forEach((el, i) => (d.id === "cutout" ? flower : butterfly)(resizeArt(el), i === 1));
  }
  const resize = new ResizeObserver(paint);
  resize.observe(box);
  mode.addEventListener("change", paint);
  return () => {
    resize.disconnect();
    mode.removeEventListener("change", paint);
  };
}

export { audioArt, compareArt };
