// Browser-side fixtures for the tool quality tasks. Each is drawn or synthesized at run time
// from the seeded data in references.mjs: no evaluation audio or image is stored in Git.
import { noisy } from "./metrics.mjs";
import { CAPTION_SENTENCES, captionGaps, HARD_SPEECH, speechText, tableReference, receiptReferences,
  faceLayout, strokeLayout } from "./references.mjs";

function canvas(w, h) {
  const el = document.createElement("canvas");
  el.width = w;
  el.height = h;
  return el.getContext("2d", { willReadFrequently: true });
}
const alphaOf = (c) => c.getImageData(0, 0, c.canvas.width, c.canvas.height).data.filter((_, i) => i % 4 === 3);

async function resample(pcm, from, to) {
  const ctx = new OfflineAudioContext(1, Math.ceil(pcm.length * to / from), to);
  const src = ctx.createBufferSource();
  src.buffer = ctx.createBuffer(1, pcm.length, from);
  src.buffer.copyToChannel(pcm, 0);
  src.connect(ctx.destination);
  src.start();
  return (await ctx.startRendering()).getChannelData(0);
}

// The span of a clip's own sound: 5 ms frames within 40 dB of its loudest frame.
function trimSilence(pcm, rate) {
  const hop = Math.round(rate / 200), frames = Math.floor(pcm.length / hop), level = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    for (let i = f * hop; i < (f + 1) * hop; i++) sum += pcm[i] * pcm[i];
    level[f] = 10 * Math.log10(sum / hop + 1e-12);
  }
  const quiet = Math.max(...level) - 40;
  let first = 0, last = frames - 1;
  while (first < last && level[first] < quiet) first++;
  while (last > first && level[last] < quiet) last--;
  return pcm.slice(first * hop, (last + 1) * hop);
}

// Caption: every word is synthesized alone with Kokoro, trimmed to its sound and placed after a
// seeded gap, so each reference span is exact. Four voices, one per sentence. Under 24 s, so the
// app's word path uses one window.
async function captionCases() {
  const { load } = await import("./models.mjs");
  const speak = await load("kokoro");
  const voices = ["af_heart", "am_michael", "bf_emma", "af_sky"];
  const gaps = captionGaps(11), rate = 24000, pieces = [], reference = [];
  let t = 0;
  for (const [k, sentence] of CAPTION_SENTENCES.entries()) {
    for (const [i, word] of sentence.split(" ").entries()) {
      t += gaps[k][i];
      const pcm = trimSilence(await speak(word, voices[k % voices.length]), rate);
      pieces.push([Math.round(t * rate), pcm]);
      reference.push({ text: word, start: Math.round(t * rate) / rate, end: (Math.round(t * rate) + pcm.length) / rate });
      t = (Math.round(t * rate) + pcm.length) / rate;
    }
  }
  const mix = new Float32Array(Math.ceil((t + 0.6) * rate));
  for (const [at, pcm] of pieces) mix.set(pcm, at);
  const clean = await resample(mix, rate, 16000);
  return [
    { name: "clean", input: clean, reference },
    { name: "10dB", input: noisy(clean, 10), reference },
  ];
}

async function decode(path, rate = 16000) {
  const data = await (await fetch(path)).arrayBuffer();
  return (await new OfflineAudioContext(1, 1, rate).decodeAudioData(data)).getChannelData(0);
}
function join(parts, rate, gap = 0.4) {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length + Math.round(gap * rate), 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length + Math.round(gap * rate); }
  return out;
}
const energy = (pcm) => pcm.reduce((s, v) => s + v * v, 0);

// Speech recognition, harder tier: several shipped voice samples back to back, longer than one
// recognizer window, under white noise or a babble of other voices.
async function hardSpeechCases() {
  const cases = [];
  for (const c of HARD_SPEECH) {
    const clean = join(await Promise.all(c.clips.map((n) => decode("/examples/speech/v1/" + n + ".mp3"))), 16000);
    let input;
    if (c.noise === "babble") {
      const others = await Promise.all(c.babble.map((n) => decode("/examples/speech/v1/" + n + ".mp3")));
      const babble = new Float32Array(clean.length);
      others.forEach((o, k) => { for (let i = 0; i < babble.length; i++) babble[i] += o[(i + k * 7919) % o.length]; });
      const scale = Math.sqrt(energy(clean) / energy(babble)) * 10 ** (-c.db / 20);
      input = clean.map((v, i) => v + scale * babble[i]);
    } else input = noisy(clean, c.db);
    cases.push({ name: c.name, input, reference: c.clips.map(speechText).join(" ") });
  }
  return cases;
}

// Spreadsheet: a typed purchase table. The hard tier is smaller, longer, striped and grainy.
function tableCase(name, seed, rows, { font, gap, stripes, grain }) {
  const reference = tableReference(seed, rows);
  // Each column is as wide as its longest cell plus the gap, as in a typed sheet.
  const measure = canvas(1, 1);
  measure.font = "bold " + font + "px Arial, sans-serif";
  const widths = reference[0].map((_, k) => Math.max(...reference.map((r) => measure.measureText(r[k]).width)) + gap);
  const lineH = font * 1.9, w = Math.ceil(widths.reduce((a, b) => a + b, 40)), h = Math.ceil(lineH * (rows + 1) + 40);
  const c = canvas(w, h);
  c.fillStyle = "#ffffff";
  c.fillRect(0, 0, w, h);
  reference.forEach((row, i) => {
    if (stripes && i % 2) { c.fillStyle = "#eef1f4"; c.fillRect(0, 20 + i * lineH, w, lineH); }
    c.fillStyle = "#1d232a";
    c.font = (i ? "" : "bold ") + font + "px Arial, sans-serif";
    let x = 20;
    row.forEach((cell, k) => { c.fillText(cell, x, 20 + i * lineH + font * 1.3); x += widths[k]; });
  });
  if (grain) {
    const img = c.getImageData(0, 0, w, h);
    let s = seed;
    for (let i = 0; i < img.data.length; i += 4) {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      const d = ((s >>> 24) - 128) * grain / 128;
      for (let k = 0; k < 3; k++) img.data[i + k] = Math.max(0, Math.min(255, img.data[i + k] + d));
    }
    c.putImageData(img, 0, 0);
  }
  return { name, input: c.canvas, reference };
}

// Missing receipts: a narrow receipt per merchant. The reference row is what the tool extracts.
function receiptCase(name, seed, count, { font, grain }) {
  const receipts = receiptReferences(seed, count);
  const images = receipts.map((r) => {
    const lines = [r.merchant, "Date " + r.date, "", ...r.lines.map(([item, amount]) => item.padEnd(18) + amount),
      "", "Subtotal".padEnd(18) + r.subtotal, "Tax".padEnd(18) + r.tax, "Total".padEnd(18) + r.total, r.contact];
    const lineH = font * 1.6, c = canvas(Math.ceil(font * 16), Math.ceil(lineH * lines.length + 30));
    c.fillStyle = "#fbfaf6";
    c.fillRect(0, 0, c.canvas.width, c.canvas.height);
    c.fillStyle = "#222222";
    c.font = font + "px Courier New, monospace";
    lines.forEach((line, i) => c.fillText(line, 12, 15 + (i + 1) * lineH - font * 0.4));
    if (grain) {
      const img = c.getImageData(0, 0, c.canvas.width, c.canvas.height);
      let s = seed;
      for (let i = 0; i < img.data.length; i += 4) {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
        const d = ((s >>> 24) - 128) * grain / 128;
        for (let k = 0; k < 3; k++) img.data[i + k] = Math.max(0, Math.min(255, img.data[i + k] + d));
      }
      c.putImageData(img, 0, 0);
    }
    return c.canvas;
  });
  // The source column is the file name the person chose, so it is left out of the score.
  return { name, input: images, reference: receipts.map((r) => [r.merchant, r.date, r.total]) };
}

// Blur Faces: the cartoon face from the Blur Faces sample, drawn at seeded places. The reference
// for each face is its skin oval, the pixels a mask must hide.
const TONES = [["#efc5a3", "#dca683"], ["#d9a27c", "#c48a63"], ["#a8714f", "#8f5d3f"], ["#6e4a34", "#5b3b28"]];
const HAIR = ["#482919", "#1d1714", "#9a6a3a"];
function facesCase(name, seed, { width, height, count, min, max, tilt = 0, contrast = 1 }) {
  const c = canvas(width, height);
  const bg = c.createLinearGradient(0, 0, width, height);
  bg.addColorStop(0, "#a7bdc8");
  bg.addColorStop(1, contrast < 1 ? "#8f9aa0" : "#d7e2c8");
  c.fillStyle = bg;
  c.fillRect(0, 0, width, height);
  c.fillStyle = "rgba(255,255,255,.25)";
  for (let y = 0; y < height; y += 48) c.fillRect(0, y, width, 14);
  const faces = faceLayout(seed, { count, width, height, min, max, tilt });
  const objects = [];
  for (const f of faces) {
    const s = f.size / 300; // the sample face's skin oval is 272 px tall in a 400 px frame
    const oval = (x, y, rx, ry, color, g = c) => {
      g.fillStyle = color;
      g.beginPath();
      g.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
      g.fill();
    };
    const [skin, shade] = TONES[f.tone];
    c.save();
    c.translate(f.cx, f.cy);
    c.rotate(f.angle);
    c.scale(s, s);
    c.translate(-200, -202);
    c.globalAlpha = contrast;
    oval(200, 173, 123, 149, HAIR[f.hair]);
    oval(200, 202, 108, 136, skin);
    for (const x of [153, 247]) {
      oval(x, 157, 32, 7, "#62351b");
      oval(x, 181, 23, 10, "#ffffff");
      oval(x, 181, 10, 10, "#352618");
      oval(x, 181, 6, 6, "#151213");
      oval(x - 4, 178, 3, 3, "#ffffff");
    }
    oval(200, 222, 12, 17, shade);
    oval(200, 235, 20, 7, "#c28e71");
    oval(200, 274, 38, 12, "#b65b49");
    oval(200, 268, 35, 6, "#fff9ee");
    c.restore();
    const m = canvas(width, height);
    m.translate(f.cx, f.cy);
    m.rotate(f.angle);
    m.scale(s, s);
    m.translate(-200, -202);
    oval(200, 202, 108, 136, "#000", m);
    objects.push(Uint8Array.from(alphaOf(m), (a) => (a >= 128 ? 1 : 0)));
  }
  return { name, input: c.canvas, reference: { width, height, objects } };
}

// Cutout, harder tier: a subject with hair-like strokes or thin stems on a busy background.
// The reference is the drawing's own antialiased alpha.
function strokesCase(name, seed, { strokes, length, background }) {
  const size = 512, c = canvas(size, size);
  c.fillStyle = "#3b2416";
  c.beginPath();
  c.ellipse(256, 280, 120, 140, 0, 0, Math.PI * 2);
  c.fill();
  c.strokeStyle = "#3b2416";
  c.lineCap = "round";
  for (const s of strokeLayout(seed, { count: strokes, cx: 256, cy: 280, radius: 125, length })) {
    c.lineWidth = s.width;
    c.beginPath();
    c.moveTo(s.x0, s.y0);
    c.quadraticCurveTo(s.qx, s.qy, s.x1, s.y1);
    c.stroke();
  }
  const reference = alphaOf(c);
  const bg = canvas(size, size);
  bg.fillStyle = "#cfd8c4";
  bg.fillRect(0, 0, size, size);
  if (background === "busy") {
    for (let y = 0; y < size; y += 32)
      for (let x = 0; x < size; x += 32) {
        bg.fillStyle = (x + y) % 64 ? "#8fa37c" : "#b7c4a2";
        bg.fillRect(x, y, 32, 32);
      }
  }
  bg.drawImage(c.canvas, 0, 0);
  return { name, input: bg.canvas.toDataURL(), reference };
}

export async function toolFixtures(task) {
  if (task === "caption") return captionCases();
  if (task === "transcribe-hard") return hardSpeechCases();
  if (task === "spreadsheet") return [
    tableCase("clean", 3, 6, { font: 22, gap: 48, stripes: false, grain: 0 }),
    tableCase("dense", 5, 12, { font: 15, gap: 22, stripes: true, grain: 40 }),
  ];
  if (task === "missing-receipts") return [
    receiptCase("clean", 7, 4, { font: 20, grain: 0 }),
    receiptCase("small", 9, 4, { font: 13, grain: 45 }),
  ];
  if (task === "blur-faces") return [
    facesCase("one", 21, { width: 640, height: 480, count: 1, min: 260, max: 300 }),
    facesCase("group", 23, { width: 960, height: 640, count: 4, min: 110, max: 190 }),
    facesCase("small-tilted", 25, { width: 960, height: 640, count: 6, min: 50, max: 90, tilt: 0.35, contrast: 0.85 }),
  ];
  if (task === "cutout-hard") return [
    strokesCase("hair", 31, { strokes: 160, length: 70, background: "plain" }),
    strokesCase("hair-busy", 33, { strokes: 220, length: 90, background: "busy" }),
  ];
  if (task === "translate-subtitles") {
    const { tiers } = await (await fetch("/references/translate-es-en.json")).json();
    return Object.entries(tiers).map(([name, pairs]) => ({
      name, input: pairs.map(([es]) => es), reference: pairs.map(([, en]) => en),
    }));
  }
  return null;
}
