// Draw the sample at device resolution. The idle movement gives way to the clip's own envelope on play.
export function makeArt(comparison, mixPlayer, motion, views, descriptions, chooser, state) {
  const { sin, cos, exp, PI, abs, pow, max, min, round } = Math;
  const TAU = 2 * PI;
  const bell = (x) => exp(-x * x);
  const fract = (x) => x - Math.floor(x);
  const rand = (i) => fract(sin(i * 231.76 + 195.27) * 43758.5453);
  const stations = Array.from({ length: 202 }, (_, i) => {
    const x = i / 201;
    return [x, pow(max(0, sin(PI * x)), 1.25)];
  });
  function size(canvas, ratio = Math.min(2.5, Math.max(1.75, window.devicePixelRatio || 1))) {
    const w = canvas.clientWidth,
      h = canvas.clientHeight;
    const width = round(w * ratio),
      height = round(h * ratio);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const c = canvas.getContext("2d");
    if (c) c.setTransform(ratio, 0, 0, ratio, 0, 0);
    return { c, w, h };
  }
  function spectrum({ c, w, h }, t, energy) {
    const phase = 0.52 * sin(t * 0.83) + t * 0.38;
    const turn = 1.5 + 0.64 * sin(0.43 * t);
    const height = 0.9 + energy * 0.2;
    const stripe = c.createLinearGradient(0, 0, w, 0);
    [
      [0, "#b47b2a00"],
      [0.1, "#bc883b66"],
      [0.25, "#e4aa4c"],
      [0.43, "#ffcf73"],
      [0.56, "#fff2ce"],
      [0.7, "#fed77e"],
      [0.88, "#d89939a6"],
      [1, "#b47b2a00"],
    ].forEach(([x, color]) => stripe.addColorStop(x, color));
    c.strokeStyle = stripe;
    c.lineWidth = Math.max(0.55, w / 890);
    c.lineJoin = "round";
    const count = 56;
    const a = phase + 1.25,
      b = t * 0.56;
    c.globalCompositeOperation = "lighter";
    for (let i = 0; i < count; i++) {
      const q = i / (count - 1),
        z = q * 2 - 1;
      c.beginPath();
      c.globalAlpha = 0.28 + 0.42 * pow(q, 4) + 0.21 * pow(1 - q, 6);
      for (const [x, amp] of stations) {
        const u = x - 0.5;
        const curve =
          0.28 * sin(u * TAU * 1.58 + a - z * turn) +
          0.086 * cos(u * TAU * 2.63 - b + z * 2.9) +
          0.035 * sin(u * TAU * 3.7 + z * 2 + b);
        const y = 0.49 + height * amp * (curve + 0.074 * z);
        c.lineTo(w * x, h * y);
      }
      c.stroke();
    }
    c.globalCompositeOperation = "source-over";
    c.globalAlpha = 1;
  }
  function voiceBars({ c, w, h }, t, energy) {
    const n = 57;
    c.lineCap = "round";
    c.lineWidth = (w / n) * 0.48;
    for (let i = 0; i < n; i++) {
      const x = (i + 0.5) / n,
        r = sin(x * PI);
      const mag =
        0.1 + 0.52 * pow(0.5 + 0.5 * sin(6 * PI * x + t * 2), 2) + 0.32 * (0.5 + 0.5 * sin(x * 10 * PI - t));
      const l = 2 + r * h * (0.29 + 0.14 * energy) * mag * (0.26 + rand(i) * 0.8);
      c.strokeStyle = "#ffd06b";
      c.globalAlpha = 0.15 + 0.84 * r;
      c.beginPath();
      c.moveTo(w * x, h * 0.5 - l);
      c.lineTo(w * x, h * 0.5 + l);
      c.stroke();
    }
    c.globalAlpha = 1;
  }
  // Peak and RMS pairs come from the same time bins in the two recordings.
  // Only the hand-off between them is animated. Silence stays still.
  const palettes = [
    [
      [85, 90, 102],
      [186, 194, 209],
      [244, 247, 255],
    ],
    [
      [150, 76, 16],
      [255, 180, 50],
      [255, 242, 194],
    ],
  ];
  const blend = (from, to, t) => from + (to - from) * t;
  const ink = (i, t) =>
    "rgb(" + palettes[0][i].map((x, k) => round(blend(x, palettes[1][i][k], t))).join(",") + ")";
  let toColor = 1,
    transition = 0,
    columns = [],
    plotWidth = 0;
  function changeMix() {
    toColor = Number(state.cleanSource === "cleaned");
    for (const col of columns) col.from = col.value;
    transition = motion.matches ? 0 : performance.now();
    animate();
  }
  function measure(ch, x, end) {
    let peak = 0,
      power = 0;
    const bins = comparison.levels[ch],
      lo = round((x * bins.length) / 2),
      hi = round((end * bins.length) / 2);
    for (let k = lo; k < hi; k++) {
      peak = max(peak, bins[2 * k]);
      power += bins[2 * k + 1] ** 2;
    }
    return [peak, Math.sqrt(power / (hi - lo))];
  }
  function clean({ c, w, h }, now) {
    if (plotWidth !== w) {
      const count = min(480, round(w / (w < 430 ? 2.7 : 3.25)));
      columns = Array.from({ length: count }, (_, i) => ({
        original: measure(0, i / count, (i + 1) / count),
        cleaned: measure(1, i / count, (i + 1) / count),
        from: toColor,
        value: toColor,
      }));
      plotWidth = w;
    }
    const track = state.track;
    const sec = track === mixPlayer ? track.currentTime : 0;
    const cursor = sec / comparison.duration,
      active = sec > 0 || !mixPlayer.paused;
    const q = transition && !motion.matches ? min(1, max(0, (now - transition) / 460)) : 1;
    if (q === 1) transition = 0;
    const sw = w / columns.length,
      mid = h * 0.5,
      H = h * 0.409;
    function stroke(x, len, width, col, alpha) {
      c.globalAlpha = alpha;
      c.strokeStyle = col;
      c.lineWidth = width;
      c.beginPath();
      c.moveTo(x, mid - len);
      c.lineTo(x, mid + len);
      c.stroke();
    }
    // Preserve each column's in-flight state if the switch is pressed again.
    const colors = [];
    function metal(value) {
      const key = round(value * 14);
      if (!colors[key]) {
        const edge = ink(0, key / 14),
          gold = ink(1, key / 14),
          core = ink(2, key / 14);
        const hue = c.createLinearGradient(0, mid - H, 0, mid + H);
        const tints = [core, gold, edge, core, edge, gold, core];
        const stops = [0, 0.21, 0.44, 0.5, 0.56, 0.79, 1];
        stops.forEach((k, i) => hue.addColorStop(k, tints[i]));
        colors[key] = { hue, gold, core };
      }
      return colors[key];
    }
    c.lineCap = "round";
    for (let i = 0; i < columns.length; i++) {
      const x = (i + 0.5) * sw,
        u = x / w;
      const col = columns[i],
        { original, cleaned } = col;
      const delay = 0.57 * (toColor ? u : 1 - u);
      const r = min(1, max(0, (q - delay) / 0.43));
      const t = (col.value = blend(col.from, toColor, r * r * (3 - 2 * r)));
      const peak = blend(original[0], cleaned[0], t);
      const rms = blend(original[1], cleaned[1], t);
      const top = H * pow((0.6 * peak) / 585 + (0.4 * rms) / 238, 0.76);
      const body = min(top * 0.94, H * 0.74 * pow(rms / 245, 0.8));
      const { hue, core, gold } = metal(t);
      const shine = sin(PI * r) ** 4 * abs(col.from - toColor);
      const hot = max(shine, active ? bell((u - cursor) * 30) : 0);
      const energy = active && u > cursor ? 0.54 + 0.46 * hot : 1;
      const opacity = energy * min(1, 0.18 + min(u, 1 - u) * 16);
      const thick = sw * 0.56;
      if (top > 3) {
        stroke(x, top * 0.62, sw * 5, gold, opacity * (0.019 + 0.038 * hot));
        stroke(x, top * 0.82, sw * 2.1, gold, opacity * (0.05 + 0.087 * hot));
      }
      stroke(x, max(0.04, top), thick, hue, opacity * (top < 1 ? 0.55 : 0.99));
      if (body > 0.7) stroke(x, body, thick, core, opacity * 0.8);
      if (top > 4) stroke(x, top, thick * 0.35, core, opacity * (0.33 + 0.65 * hot));
      if (shine > 0.01) stroke(x, max(0.09, top), thick, "#fffbef", opacity * shine * 0.8);
    }
    c.globalAlpha = 1;
  }

  // Matching vector specimens, rendered with two backgrounds or two pixel densities.
  function petals(c) {
    c.lineWidth = 0.65;
    for (let i = 0; i < 30; i++) {
      const k = i / 30;
      c.save();
      c.rotate(2.39996 * i);
      const length = 103 - 63 * k;
      const spread = 32 - 15 * k;
      c.beginPath();
      c.moveTo(0, 0);
      c.bezierCurveTo(-spread * 0.68, -length * 0.28, -spread, -length, 3, -length);
      c.bezierCurveTo(spread, -length, spread * 0.66, -length * 0.45, 0, 0);
      const gradient = c.createLinearGradient(0, 0, 0, -length);
      gradient.addColorStop(0, "#15100a");
      gradient.addColorStop(0.58, "#7e4415");
      gradient.addColorStop(0.85, "#e79629");
      gradient.addColorStop(1, "#ffe7a6");
      c.fillStyle = gradient;
      c.strokeStyle = "#ffdc8e";
      c.fill();
      c.stroke();
      c.clip();
      c.lineWidth = 0.35;
      c.strokeStyle = "#ffde91";
      for (let n = -6; n < 7; n++) {
        const end = (n * spread) / 7;
        c.beginPath();
        c.moveTo(0, -3);
        c.quadraticCurveTo(end * 0.54, -length * 0.67, end, -length - 1);
        c.stroke();
      }
      c.restore();
    }
    c.fillStyle = "#46220e";
    c.beginPath();
    c.arc(0, 0, 23, 0, TAU);
    c.fill();
    for (let k = 0; k < 230; k++) {
      const a = k * 2.39996,
        r = 1.46 * Math.sqrt(k);
      c.fillStyle = k > 160 ? "#ffd171" : "#e99636";
      c.beginPath();
      c.arc(r * cos(a), r * sin(a), 0.84, 0, TAU);
      c.fill();
    }
  }
  function rings(c) {
    for (let i = 0; i < 140; i++) {
      const a = (i / 140) * TAU;
      const radius = 58 + 9 * cos(3 * a - 0.7);
      const sx = 44 + 10 * sin(3 * a + 0.5),
        sy = 24 - 12 * cos(3 * a);
      c.beginPath();
      c.ellipse(radius * cos(a), radius * sin(a), sx, sy, a + 0.65, 0.0, TAU);
      c.strokeStyle =
        "rgba(255," +
        round(197 + 32 * cos(a * 2)) +
        "," +
        round(117 + 68 * cos(a * 2)) +
        "," +
        (0.6 + 0.33 * cos(a * 3)) +
        ")";
      c.lineWidth = 0.95;
      c.stroke();
    }
  }
  function drawPair(view, cutout) {
    const canvases = view.querySelectorAll("canvas");
    const ratio = max(1, Math.min(2, window.devicePixelRatio || 1));
    for (const [i, el] of canvases.entries()) {
      const density = cutout ? ratio : (i === 1 ? 108 : 432) / el.clientHeight;
      const { c, w, h } = size(el, density);
      if (!c || !w || !h) continue;
      c.clearRect(0, 0, w, h);
      if (cutout && i === 1) {
        const g = c.createLinearGradient(0, 0, w, h);
        g.addColorStop(0, "#f7ebd4");
        g.addColorStop(1, "#ba9160");
        c.fillStyle = g;
        c.fillRect(0, 0, w, h);
      }
      c.save();
      c.translate(w / 2, h / 2);
      const scale = min(w, h) / (cutout ? 226 : 258);
      c.scale(scale, scale);
      if (cutout) petals(c);
      else rings(c);
      c.restore();
    }
  }
  let item = -1,
    frame = 0,
    stamp = 0,
    elapsed = 0,
    level = 0,
    phaseStart = null;
  let canvas, metrics;
  function paint(now, force = false) {
    if (!canvas || !metrics || !metrics.c || !metrics.w || !metrics.h) return;
    const track = state.track;
    const playing = track && !track.paused;
    const rolling = !state.stopped && !motion.matches;
    if (item === 3) {
      const { c, w, h } = metrics;
      c.clearRect(0, 0, w, h);
      clean(metrics, now);
      return;
    }
    if (!force && now - stamp < (playing ? 30 : 45)) return;
    if (rolling && stamp) elapsed += Math.min(0.09, (now - stamp) / 1000);
    stamp = now;
    let value = 0;
    if (track?.dataset?.levels && track.duration) {
      const peaks = track.dataset.levels;
      const p = min(peaks.length - 1, Math.floor((track.currentTime / track.duration) * peaks.length));
      value = Number(peaks[p]) / 9;
    }
    if (playing || track?.currentTime > 0) phaseStart ??= elapsed * 0.54;
    level += ((playing || track?.currentTime > 0 ? value : 0) - level) * 0.32;
    const { c, w, h } = metrics;
    c.clearRect(0, 0, w, h);
    const t = motion.matches
      ? 0
      : phaseStart === null
        ? elapsed * 0.54
        : phaseStart + (track?.currentTime || 0) * 1.23;
    if (item === 0) spectrum(metrics, t, level);
    if (item === 1) voiceBars(metrics, t, level);
  }
  function animate() {
    cancelAnimationFrame(frame);
    if (!canvas || !state.visible || document.hidden || chooser.drawerOpen) return;
    const moving = () =>
      !motion.matches &&
      (item === 3 ? !!transition || !mixPlayer.paused : !state.stopped || (state.track && !state.track.paused));
    const loop = (now) => {
      paint(now);
      if (moving()) frame = requestAnimationFrame(loop);
    };
    paint(performance.now(), true);
    if (moving()) frame = requestAnimationFrame(loop);
  }
  function resize() {
    if (item < 0) return;
    if (canvas) metrics = size(canvas);
    else drawPair(views[item], item === 2);
    animate();
  }
  function select(n) {
    item = n;
    transition = 0;
    toColor = Number(state.cleanSource === "cleaned");
    elapsed = 0;
    stamp = 0;
    level = 0;
    phaseStart = null;
    canvas = descriptions[n].image ? null : views[n].querySelector("canvas");
    resize();
  }
  return { animate, select, resize, changeMix };
}
