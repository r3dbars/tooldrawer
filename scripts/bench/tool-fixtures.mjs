// Browser-side fixtures for the tool quality tasks. Each is drawn or synthesized at run time
// from the seeded data in references.mjs: no evaluation audio or image is stored in Git.
// toolFixtures(task, { guard: true }) builds a task's guard set instead, with the same code from
// the seeds and words in guards.mjs (see scripts/loop/targets.mjs, "guard").
import { srtOf } from "./references-legacy.mjs";
import { noisy } from "./metrics.mjs";
import { CAPTION_SENTENCES, captionGaps, HARD_SPEECH, speechText, tableReference, receiptReferences,
  faceLayout, strokeLayout, upscaleScene, toyLayout, toyLabels, DIALOGUES, dialogueTurns, contactList,
  SCREENSHOTS, SCREENSHOT_LOOKALIKES, SCREEN_FILLER } from "./references.mjs";
import { rng, labelEdges } from "./quality.mjs";

function canvas(w, h) {
  const el = document.createElement("canvas");
  el.width = w;
  el.height = h;
  return el.getContext("2d", { willReadFrequently: true });
}
const alphaOf = (c) => c.getImageData(0, 0, c.canvas.width, c.canvas.height).data.filter((_, i) => i % 4 === 3);

export async function resample(pcm, from, to) {
  const ctx = new OfflineAudioContext(1, Math.ceil(pcm.length * to / from), to);
  const src = ctx.createBufferSource();
  src.buffer = ctx.createBuffer(1, pcm.length, from);
  src.buffer.copyToChannel(pcm, 0);
  src.connect(ctx.destination);
  src.start();
  return (await ctx.startRendering()).getChannelData(0);
}

// The span of a clip's own sound: 5 ms frames within 40 dB of its loudest frame.
export function trimSilence(pcm, rate) {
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
async function captionCases({ sentences = CAPTION_SENTENCES, voices = ["af_heart", "am_michael", "bf_emma", "af_sky"], gapSeed = 11 } = {}) {
  const { load } = await import("./models.mjs");
  const speak = await load("kokoro");
  const gaps = captionGaps(gapSeed, sentences), rate = 24000, pieces = [], reference = [];
  let t = 0;
  for (const [k, sentence] of sentences.entries()) {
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

export async function decode(path, rate = 16000) {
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
async function hardSpeechCases(list = HARD_SPEECH, textOf = speechText) {
  const cases = [];
  for (const c of list) {
    const clean = join(await Promise.all(c.clips.map((n) => decode("/examples/speech/v1/" + n + ".mp3"))), 16000);
    let input;
    if (c.noise === "babble") {
      const others = await Promise.all(c.babble.map((n) => decode("/examples/speech/v1/" + n + ".mp3")));
      const babble = new Float32Array(clean.length);
      others.forEach((o, k) => { for (let i = 0; i < babble.length; i++) babble[i] += o[(i + k * 7919) % o.length]; });
      const scale = Math.sqrt(energy(clean) / energy(babble)) * 10 ** (-c.db / 20);
      input = clean.map((v, i) => v + scale * babble[i]);
    } else input = noisy(clean, c.db, c.noiseSeed);
    cases.push({ name: c.name, input, reference: c.clips.map(textOf).join(" ") });
  }
  return cases;
}

// Spreadsheet: a typed purchase table. The hard tier is smaller, longer, striped and grainy.
function tableCase(name, seed, rows, { font, gap, stripes, grain }, vocab) {
  const reference = tableReference(seed, rows, vocab);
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
function receiptCase(name, seed, count, { font, grain }, vocab) {
  const receipts = receiptReferences(seed, count, vocab);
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

// Cutout, holes: a flat cartoon dog with dark eyes and nose on a plain backdrop, like a
// sticker or clip art. The eyes and nose belong to the subject, so a cutout that opens them
// counts false holes (enclosedHoles in quality.mjs). The reference is the silhouette.
// pet-dark draws the same dog at 1024 px on a brown backdrop the colour of its eyes, as with
// a dark-eyed dog in front of a dark bookcase: OR-MBG alone cuts both eyes out, and the app's
// second opinion (IS-Net, src/tools/cutout-holes.js) must close them. Upscaled from 512 px the
// holes come and go, so it is drawn at the model's own size.
function petCase(name, { backdrop = "#e9edf0", eyes = "#16100c", scale = 1 } = {}) {
  const size = 512 * scale, c = canvas(size, size), m = canvas(size, size);
  const oval = (g, x, y, rx, ry, color, angle = 0) => {
    g.fillStyle = color;
    g.beginPath();
    g.ellipse(x * scale, y * scale, rx * scale, ry * scale, angle, 0, Math.PI * 2);
    g.fill();
  };
  c.fillStyle = backdrop;
  c.fillRect(0, 0, size, size);
  for (const g of [c, m]) {
    const fill = g === m ? "#000" : null;
    oval(g, 256, 330, 120, 130, fill || "#d9a35c");
    oval(g, 256, 200, 105, 95, fill || "#e0ad68");
    oval(g, 166, 215, 34, 70, fill || "#b07a3c", 0.26);
    oval(g, 346, 215, 34, 70, fill || "#b07a3c", -0.26);
  }
  oval(c, 218, 190, 14, 14, eyes);
  oval(c, 294, 190, 14, 14, eyes);
  oval(c, 256, 238, 22, 15, "#120d0a");
  return { name, input: c.canvas.toDataURL(), reference: alphaOf(m) };
}

// Image Upscaler: draw at three times the input size, then average each 3 by 3 block. The
// drawing is the reference; the panel enlarges the small copy.
function upscaleCase(name, seed, opts) {
  const W = 720, H = 540, w = W / 3, h = H / 3, scene = upscaleScene(seed, { width: W, height: H, ...opts });
  const c = canvas(W, H);
  c.fillStyle = "hsl(" + scene.background + " 30% 88%)";
  c.fillRect(0, 0, W, H);
  for (const s of scene.shapes) {
    c.save();
    c.translate(s.x, s.y);
    c.rotate(s.angle);
    c.fillStyle = "hsl(" + s.hue + " 55% " + s.light + "%)";
    if (s.kind === "circle") { c.beginPath(); c.arc(0, 0, s.size / 2, 0, Math.PI * 2); c.fill(); }
    else if (s.kind === "rect") c.fillRect(-s.size / 2, -s.size / 3, s.size, s.size * 0.66);
    else for (let k = 0; k < 6; k++) c.fillRect(-s.size / 2, -s.size / 2 + k * s.size / 6, s.size, s.size / 18);
    c.restore();
  }
  c.fillStyle = "#1d232a";
  for (const l of scene.lines) { c.font = l.size + "px Georgia, serif"; c.fillText(l.text, l.x, l.y); }
  const hi = c.getImageData(0, 0, W, H).data, small = canvas(w, h), img = small.createImageData(w, h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      for (let k = 0; k < 4; k++) {
        let sum = 0;
        for (let dy = 0; dy < 3; dy++) for (let dx = 0; dx < 3; dx++) sum += hi[4 * ((3 * y + dy) * W + 3 * x + dx) + k];
        img.data[4 * (y * w + x) + k] = Math.round(sum / 9);
      }
  small.putImageData(img, 0, 0);
  return { name, seed, input: small.canvas, reference: { width: W, height: H, rgba: hi } };
}

// Trace My Toy: a toy of flat ellipses on plain paper, or faded into a grainy gradient with a
// soft shadow and slightly out of focus. Only the borders between colours belong on the sheet.
function toyCase(name, seed, { soft }) {
  const size = 512, c = canvas(size, size), parts = toyLayout(seed, { width: size, height: size });
  if (soft) {
    const bg = c.createLinearGradient(0, 0, size * 0.3, size);
    bg.addColorStop(0, "#d9cbb3");
    bg.addColorStop(1, "#9c8a6e");
    c.fillStyle = bg;
    c.fillRect(0, 0, size, size);
    c.filter = "blur(14px)";
    c.fillStyle = "rgba(40,30,20,.45)";
    c.beginPath();
    c.ellipse(size / 2 + 26, size * 0.86, size * 0.26, size * 0.05, 0, 0, Math.PI * 2);
    c.fill();
    c.filter = "none";
    c.globalAlpha = 0.5;
  } else {
    c.fillStyle = "#f4efe6";
    c.fillRect(0, 0, size, size);
  }
  for (const p of parts) {
    c.fillStyle = p.color;
    c.beginPath();
    c.ellipse(p.x, p.y, p.rx, p.ry, p.angle, 0, Math.PI * 2);
    c.fill();
  }
  c.globalAlpha = 1;
  if (soft) {
    const focus = canvas(size, size);
    focus.filter = "blur(1.5px)";
    focus.drawImage(c.canvas, 0, 0);
    const img = focus.getImageData(0, 0, size, size), r = rng(seed);
    for (let i = 0; i < img.data.length; i += 4) {
      const d = (r() - 0.5) * 36;
      for (let k = 0; k < 3; k++) img.data[i + k] = Math.max(0, Math.min(255, img.data[i + k] + d));
    }
    c.putImageData(img, 0, 0);
  }
  return { name, seed, input: c.canvas, reference: { width: size, height: size, outline: labelEdges(toyLabels(parts, size, size), size, size) } };
}

// Phrases of a clean recording: runs of 10 ms frames within 35 dB of its loudest frame, split
// at pauses of 0.25 s or more. Phrases under 0.6 s are dropped. [start, end] sample offsets.
function phrases(pcm, rate) {
  const hop = rate / 100, frames = Math.floor(pcm.length / hop), level = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    for (let i = f * hop; i < (f + 1) * hop; i++) sum += pcm[i] * pcm[i];
    level[f] = 10 * Math.log10(sum / hop + 1e-12);
  }
  const loud = Math.max(...level) - 35, out = [];
  let start = -1, quiet = 0;
  for (let f = 0; f <= frames; f++) {
    if (f < frames && level[f] >= loud) {
      if (start < 0) start = f;
      quiet = 0;
    } else if (start >= 0 && (++quiet >= 25 || f === frames)) {
      const end = f - quiet + 1;
      if (end - start >= 60) out.push([start * hop, end * hop]);
      start = -1;
      quiet = 0;
    }
  }
  return out;
}

// Who Said What: phrases from two voices' shipped samples, alternating with seeded pauses, so
// each reference turn is exact.
async function dialogueCases(list = DIALOGUES) {
  const rate = 16000, cases = [];
  for (const { name, seed, voices, db, clips = ["draft", "story"], noiseSeed } of list) {
    const pool = {};
    for (const [who, voice] of Object.entries(voices)) {
      pool[who] = [];
      for (const clip of clips) {
        const pcm = await decode("/examples/speech/v1/" + voice + "-" + clip + ".mp3", rate);
        for (const [a, b] of phrases(pcm, rate)) pool[who].push(pcm.slice(a, b));
      }
    }
    const pieces = [], reference = [], used = { A: 0, B: 0 };
    let t = 0;
    for (const { who, gap } of dialogueTurns(seed)) {
      t += gap;
      const at = Math.round(t * rate), pcm = pool[who][used[who]++ % pool[who].length];
      pieces.push([at, pcm]);
      reference.push({ id: who, start: at / rate, end: (at + pcm.length) / rate });
      t = (at + pcm.length) / rate;
    }
    const clean = new Float32Array(Math.ceil((t + 0.5) * rate));
    for (const [at, pcm] of pieces) clean.set(pcm, at);
    cases.push({ name, seed, input: db == null ? clean : noisy(clean, db, noiseSeed), reference });
  }
  return cases;
}

// Clean Contacts: a CSV the way the person would choose it. The reference is the true person
// behind each row, which the panel never sees.
function contactsCase(name, seed, opts) {
  const { headers, rows, person } = contactList(seed, opts);
  return { name, seed, input: [headers, ...rows].map((r) => r.join(",")).join("\n"), reference: person };
}

// Find a Screenshot: phone screenshots with a title, the line to find and filler. The crowded
// tier puts a look-alike before each one. The reference is each query's screenshot position.
// A guard set passes its own screens; they reach the search as the case's args.
function screenshotsCase(name, seed, { dark, crowded }, set) {
  const { screens = SCREENSHOTS, lookalikes = SCREENSHOT_LOOKALIKES, filler: fillers = SCREEN_FILLER } = set ?? {};
  const r = rng(seed), font = dark ? 12 : 17, width = 360, height = 640;
  const shots = crowded ? screens.flatMap((s, i) => [lookalikes[i], s]) : screens;
  const images = shots.map((shot) => {
    const c = canvas(width, height);
    c.fillStyle = dark ? "#1e2126" : "#ffffff";
    c.fillRect(0, 0, width, height);
    c.fillStyle = dark ? "#2b3038" : "#f1f3f5";
    c.fillRect(0, 0, width, 56);
    const filler = () => fillers[Math.floor(r() * fillers.length)];
    const lines = [[shot.title, true], [filler()], [shot.key], [filler()], [filler()]];
    let y = 36;
    for (const [text, bold] of lines) {
      c.font = (bold ? "bold " + (font + 4) : font) + "px Arial, sans-serif";
      c.fillStyle = dark ? (bold ? "#d6dbe1" : "#9aa3ad") : bold ? "#111418" : "#2d3339";
      // Wrap at the screen width, as an app would.
      let row = "";
      for (const word of text.split(" ")) {
        if (row && c.measureText(row + " " + word).width > width - 32) { c.fillText(row, 16, y); y += font * 1.6; row = word; }
        else row = row ? row + " " + word : word;
      }
      c.fillText(row, 16, y);
      y += bold ? 52 : font * 2.4;
    }
    return c.canvas;
  });
  return { name, seed, input: images, reference: screens.map((s) => shots.indexOf(s)), ...(set && { args: [screens] }) };
}

// A task's guard set: the same case builders, fed from guards.mjs.
async function guardFixtures(task) {
  const g = await import("./guards.mjs");
  if (task === "caption") return captionCases(g.GUARD_CAPTION);
  if (task === "transcribe-hard") return hardSpeechCases(g.GUARD_HARD_SPEECH, g.guardSpeechText);
  if (task === "spreadsheet") return g.GUARD_TABLES.map((c) => tableCase(c.name, c.seed, c.rows, c.style, c.vocab));
  if (task === "missing-receipts") return g.GUARD_RECEIPTS.map((c) => receiptCase(c.name, c.seed, c.count, c.style, c.vocab));
  if (task === "blur-faces") return g.GUARD_FACES.map((c) => facesCase(c.name, c.seed, c.layout));
  if (task === "speaker-turns") return dialogueCases(g.GUARD_DIALOGUES);
  if (task === "clean-contacts") return g.GUARD_CONTACTS.map((c) => contactsCase(c.name, c.seed, c.opts));
  if (task === "find-screenshot") return g.GUARD_SCREENSHOT_CASES.map((c) => screenshotsCase(c.name, c.seed, c.style,
    { screens: g.GUARD_SCREENSHOTS, lookalikes: g.GUARD_SCREENSHOT_LOOKALIKES, filler: g.GUARD_SCREEN_FILLER }));
  if (task === "translate-subtitles") return g.GUARD_TRANSLATE.map(({ name, seed, count, templates }) => {
    const pairs = g.guardCues(seed, count, templates);
    return { name, seed, input: srtOf(pairs.map(([es]) => es)), reference: pairs.map(([, en]) => en) };
  });
  throw Error("No guard set for " + task);
}

export async function toolFixtures(task, { guard = false } = {}) {
  if (guard) return guardFixtures(task);
  // Base cases are built in fixtures.mjs without the retired task adapters.
  if (["voice", "transcribe", "cleanup", "clean-audio", "cutout"].includes(task)) return null;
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
    petCase("pet-flat"),
    petCase("pet-dark", { backdrop: "#2b1d12", eyes: "#2b1d12", scale: 2 }),
  ];
  if (task === "upscale") return [
    upscaleCase("text", 71, { shapes: 2, lines: 6 }),
    upscaleCase("shapes", 73, { shapes: 14, lines: 1 }),
  ];
  if (task === "trace") return [toyCase("plain", 51, { soft: false }), toyCase("soft", 53, { soft: true })];
  if (task === "split-song") return (await import("./tasks/split-song.mjs")).songCases(decode);
  if (task === "speaker-turns") return dialogueCases();
  if (task === "clean-contacts") return [
    contactsCase("easy", 41, { people: 16, duplicates: 6, variants: ["email", "spacing"] }),
    contactsCase("messy", 43, { people: 18, duplicates: 10, variants: ["email", "typo", "spacing", "order"], lookalikes: 3 }),
  ];
  if (task === "find-screenshot") return [
    screenshotsCase("light", 81, { dark: false, crowded: false }),
    screenshotsCase("crowded-dark", 83, { dark: true, crowded: true }),
  ];
  // The committed cues and seeded held-out cues, each as an SRT file (tasks/legacy.mjs).
  if (task === "translate-subtitles") return (await import("./tasks/legacy.mjs")).subtitleCases();
  // Node also builds the tuning cases above for the memorization check. Load
  // browser-only adapters only when a task needs them.
  const { TEXT_TASKS, textFixtures } = await import("./text-bench.mjs");
  if (TEXT_TASKS.includes(task)) return textFixtures(task);
  const docs = await import("./tasks/docs.mjs");
  if (docs.TASKS.has(task)) return docs.fixtures(task);
  const { audioFixtures } = await import("./tasks/audio.mjs");
  return (await audioFixtures(task)) ?? null;
}
