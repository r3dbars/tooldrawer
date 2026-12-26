// Browser-side fixtures for the harder tiers and Image Upscaler. Each is drawn or synthesized at
// run time from the seeded data in references.mjs: no evaluation audio or image is stored in Git.
// toolFixtures(task, { guard: true }) builds a task's guard set instead, with the same code from
// the seeds and words in guards.mjs (see scripts/loop/targets.mjs, "guard").
import { noisy } from "./metrics.mjs";
import { HARD_SPEECH, speechText, strokeLayout, upscaleScene } from "./references.mjs";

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

// Image Upscaler: draw at four times the input size, then average each 4 by 4 block. The
// drawing is the reference; the panel enlarges the small copy.
function upscaleCase(name, seed, opts) {
  const W = 960, H = 720, w = W / 4, h = H / 4, scene = upscaleScene(seed, { width: W, height: H, ...opts });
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
        for (let dy = 0; dy < 4; dy++) for (let dx = 0; dx < 4; dx++) sum += hi[4 * ((4 * y + dy) * W + 4 * x + dx) + k];
        img.data[4 * (y * w + x) + k] = Math.round(sum / 16);
      }
  small.putImageData(img, 0, 0);
  return { name, seed, input: small.canvas, reference: { width: W, height: H, rgba: hi } };
}

// A task's guard set: the same case builders, fed from guards.mjs.
async function guardFixtures(task) {
  const g = await import("./guards.mjs");
  if (task === "transcribe-hard") return hardSpeechCases(g.GUARD_HARD_SPEECH, g.guardSpeechText);
  throw Error("No guard set for " + task);
}

// Returns nothing for a task whose cases fixtures.mjs builds itself.
export async function toolFixtures(task, { guard = false } = {}) {
  if (guard) return guardFixtures(task);
  if (task === "transcribe-hard") return hardSpeechCases();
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
}
