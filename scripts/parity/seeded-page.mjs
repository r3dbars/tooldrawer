// Runs in Chrome, on the parity input page (scripts/parity/inputs.mjs). Builds the seeded files a
// person would choose for the website-and-panel tools, from the model benchmark's own seeded
// builders (scripts/bench/fixtures.mjs, tool-fixtures.mjs) where one exists, and from a small
// seeded drawing here where none does yet. Every name, address and number is fictional.
// Returns [{ name, type, b64 }] per tool; nothing is stored in Git.
import { fixtures } from "./fixtures.mjs";
import { receiptReferences } from "./references.mjs";
import { rng } from "./quality.mjs";

// pdf-lib at the version the app itself loads (src/tools/workflow-kit.js).
const PDF_LIB = "https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/dist/pdf-lib.esm.min.js";

const b64 = async blob => {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
const toCanvas = async input => {
  if (input instanceof HTMLCanvasElement) return input;
  const img = new Image();
  img.src = input;
  await img.decode();
  const c = document.createElement("canvas");
  c.width = img.naturalWidth; c.height = img.naturalHeight;
  c.getContext("2d").drawImage(img, 0, 0);
  return c;
};
const pngFile = async (name, input) => {
  const c = await toCanvas(input);
  return { name, type: "image/png", b64: await b64(await new Promise(r => c.toBlob(r, "image/png"))) };
};
// 16-bit mono WAV, the way a recorder app saves it.
function wav(pcm, rate) {
  const out = new DataView(new ArrayBuffer(44 + pcm.length * 2));
  const str = (at, s) => [...s].forEach((ch, i) => out.setUint8(at + i, ch.charCodeAt(0)));
  str(0, "RIFF"); out.setUint32(4, 36 + pcm.length * 2, true); str(8, "WAVEfmt ");
  out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, 1, true);
  out.setUint32(24, rate, true); out.setUint32(28, rate * 2, true); out.setUint16(32, 2, true); out.setUint16(34, 16, true);
  str(36, "data"); out.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) out.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, pcm[i])) * 32767), true);
  return new Blob([out.buffer], { type: "audio/wav" });
}
const wavFile = async (name, pcm, rate) => ({ name, type: "audio/wav", b64: await b64(wav(pcm, rate)) });
const pick = async (task, name) => {
  const c = (await fixtures(task)).find(x => x.name === name);
  if (!c) throw Error(`No bench fixture ${task}/${name}`);
  return c;
};

// A conversation between two shipped voices, from the Who Said What bench (16 kHz, 12 turns).
let talk;
const dialogue = () => (talk ??= pick("speaker-turns", "two-voices"));

// A whiteboard photo: a pale board, skewed by the camera, with marker notes, on a darker wall.
function whiteboard(seed = 91) {
  const r = rng(seed), c = document.createElement("canvas");
  c.width = 960; c.height = 720;
  const g = c.getContext("2d");
  g.fillStyle = "#6f6a62"; g.fillRect(0, 0, 960, 720);
  const j = () => Math.round(r() * 30);
  const corners = [[110 + j(), 90 + j()], [860 - j(), 120 + j()], [830 - j(), 640 - j()], [140 + j(), 610 - j()]];
  g.fillStyle = "#f4f4ef";
  g.beginPath(); corners.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.closePath(); g.fill();
  g.strokeStyle = "#9a9a96"; g.lineWidth = 8; g.stroke();
  g.save();
  g.transform(1, (corners[1][1] - corners[0][1]) / (corners[1][0] - corners[0][0]), 0, 1, 0, 0);
  g.fillStyle = "#1f4fa3"; g.font = "bold 44px Arial";
  g.fillText("Launch plan", corners[0][0] + 60, corners[0][1] + 60);
  g.fillStyle = "#222"; g.font = "32px Arial";
  ["1. Draft the brochure", "2. Book the hall for May 9", "3. Order 40 chairs", "4. Send invites"]
    .forEach((line, i) => g.fillText(line, corners[0][0] + 70, corners[0][1] + 140 + i * 70));
  g.restore();
  g.strokeStyle = "#c0392b"; g.lineWidth = 5;
  g.beginPath(); g.arc(640, 420, 60 + j(), 0, Math.PI * 2); g.stroke();
  return c;
}

// One handwritten-looking line on lined paper, drawn with a seeded wobble per letter.
function handwriting(seed = 93) {
  const r = rng(seed), c = document.createElement("canvas");
  c.width = 900; c.height = 160;
  const g = c.getContext("2d");
  g.fillStyle = "#fdfcf6"; g.fillRect(0, 0, 900, 160);
  g.strokeStyle = "#b9d3ee"; g.lineWidth = 2;
  for (const y of [50, 110]) { g.beginPath(); g.moveTo(0, y); g.lineTo(900, y); g.stroke(); }
  g.fillStyle = "#1c2a5a"; g.font = "italic 54px 'Brush Script MT', 'Segoe Script', cursive";
  let x = 30;
  for (const ch of "Meet Tamsin at the pier at noon") {
    g.save(); g.translate(x, 100 + (r() - 0.5) * 4); g.rotate((r() - 0.5) * 0.06); g.fillText(ch, 0, 0); g.restore();
    x += g.measureText(ch).width + (r() - 0.5) * 2;
  }
  return c;
}

// A one-page report with a bar chart and a small table, drawn as vector shapes.
async function chartPdf(seed = 95) {
  const { PDFDocument, StandardFonts, rgb } = await import(PDF_LIB);
  const r = rng(seed), pdf = await PDFDocument.create(), page = pdf.addPage([612, 792]);
  const font = await pdf.embedFont(StandardFonts.Helvetica), bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  page.drawText("Harbor Lane Cafe: quarterly visits", { x: 56, y: 730, size: 20, font: bold });
  page.drawText("Visits per month, rounded to the nearest ten.", { x: 56, y: 700, size: 12, font });
  const x0 = 90, y0 = 380, h = 260;
  page.drawLine({ start: { x: x0, y: y0 }, end: { x: x0 + 440, y: y0 }, thickness: 1.5 });
  page.drawLine({ start: { x: x0, y: y0 }, end: { x: x0, y: y0 + h }, thickness: 1.5 });
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun"];
  months.forEach((m, i) => {
    const v = 0.3 + 0.65 * r();
    page.drawRectangle({ x: x0 + 20 + i * 70, y: y0, width: 46, height: v * h, color: rgb(0.16, 0.42, 0.7) });
    page.drawText(m, { x: x0 + 30 + i * 70, y: y0 - 18, size: 11, font });
    page.drawText(String(Math.round(v * 120) * 10), { x: x0 + 28 + i * 70, y: y0 + v * h + 6, size: 10, font });
  });
  page.drawText("The busiest month was the one with the outdoor market.", { x: 56, y: 320, size: 12, font });
  page.drawText("Staff on duty", { x: 56, y: 260, size: 14, font: bold });
  ["Morning  3", "Midday   5", "Evening  4"].forEach((t, i) => page.drawText(t, { x: 56, y: 236 - i * 20, size: 12, font }));
  return { name: "Cafe report.pdf", type: "application/pdf", b64: await b64(new Blob([await pdf.save({ useObjectStreams: false })])) };
}

// Two fillable forms that share a field, the way a person fills a set of forms at once.
async function formPdfs() {
  const { PDFDocument, StandardFonts } = await import(PDF_LIB);
  const out = [];
  for (const [name, fields] of [["Volunteer.pdf", ["Full name", "Email", "Shift"]], ["Parking.pdf", ["Full name", "Plate number"]]]) {
    const pdf = await PDFDocument.create(), page = pdf.addPage([612, 792]);
    const font = await pdf.embedFont(StandardFonts.Helvetica), form = pdf.getForm();
    page.drawText(name.replace(".pdf", " form"), { x: 50, y: 740, size: 18, font });
    fields.forEach((f, i) => {
      page.drawText(f, { x: 50, y: 690 - i * 70, size: 12, font });
      form.createTextField(f).addToPage(page, { x: 50, y: 650 - i * 70, width: 260, height: 28 });
    });
    out.push({ name, type: "application/pdf", b64: await b64(new Blob([await pdf.save({ useObjectStreams: false })])) });
  }
  return out;
}

// A short video of a slide with speech under it, recorded the way a screen recorder saves it.
// Built once per run; the same bytes go to every surface.
async function takesVideo() {
  const { input } = await dialogue();
  const seconds = 6, rate = 16000, pcm = input.slice(0, seconds * rate);
  const c = document.createElement("canvas");
  c.width = 640; c.height = 360;
  const g = c.getContext("2d");
  const audio = new AudioContext({ sampleRate: 48000 });
  const buffer = audio.createBuffer(1, pcm.length, rate);
  buffer.copyToChannel(pcm, 0);
  const src = audio.createBufferSource(), dest = audio.createMediaStreamDestination();
  src.buffer = buffer; src.connect(dest);
  const stream = new MediaStream([...c.captureStream(15).getVideoTracks(), ...dest.stream.getAudioTracks()]);
  const rec = new MediaRecorder(stream, { mimeType: "video/webm;codecs=vp8,opus" }), chunks = [];
  rec.ondataavailable = e => e.data.size && chunks.push(e.data);
  const done = new Promise(r => (rec.onstop = r));
  const start = performance.now();
  const draw = () => {
    const t = (performance.now() - start) / 1000;
    g.fillStyle = "#f6f1e7"; g.fillRect(0, 0, 640, 360);
    g.fillStyle = "#1d3557"; g.font = "bold 34px Arial"; g.fillText("Take " + (1 + Math.floor(t / 2)), 40, 80);
    g.fillStyle = "#333"; g.font = "24px Arial"; g.fillText("Rehearsal for the spring fair", 40, 140);
    if (t < seconds + 0.3) requestAnimationFrame(draw);
  };
  draw();
  rec.start(250); src.start();
  await new Promise(r => setTimeout(r, (seconds + 0.4) * 1000));
  rec.stop(); await done; await audio.close();
  return { name: "Rehearsal.webm", durationMs: (seconds + 0.4) * 1000, type: "video/webm", b64: await b64(new Blob(chunks, { type: "video/webm" })) };
}

// Receipts as photos plus the card statement that should match them. The last two charges have no
// receipt, so the exceptions list is not empty.
async function receipts() {
  const c = await pick("missing-receipts", "clean");
  const refs = receiptReferences(7, c.input.length);
  const rows = refs.map(x => [x.date, x.merchant, x.total]).concat([["03/14/2026", "Copperfield Garage", "54.10"], ["05/02/2026", "Tidewater Florist", "27.35"]]);
  const csv = "Date,Merchant,Amount\n" + rows.map(r => r.join(",")).join("\n");
  return [{ name: "Statement.csv", type: "text/csv", b64: btoa(csv) },
    ...await Promise.all(c.input.map((canvas, i) => pngFile(`Receipt ${i + 1}.png`, canvas)))];
}

// Eight half-second beats with a bass line, a higher melody and a short noise hit.
function song(seed = 73) {
  const r = rng(seed), rate = 44100, pcm = new Float32Array(rate * 4);
  const notes = [220, 261.63, 329.63, 392];
  for (let beat = 0; beat < 8; beat++) {
    const pitch = notes[Math.floor(r() * notes.length)];
    for (let i = 0; i < rate / 2; i++) {
      const t = i / rate, phase = 2 * Math.PI * t;
      const tone = 0.3 * Math.sin(phase * (beat % 2 ? 82 : 110)) + 0.4 * Math.sin(phase * pitch);
      pcm[beat * rate / 2 + i] = tone * Math.sin(phase) + 0.2 * (2 * r() - 1) * Math.exp(-50 * t);
    }
  }
  return wavFile("Melody.wav", pcm, rate);
}

export const BUILDERS = {
  attention: async () => [await pngFile("Toy.png", (await pick("trace", "plain")).input)],
  "blur-faces": async () => [await pngFile("Team.png", (await pick("blur-faces", "group")).input)],
  charts: async () => [await chartPdf()],
  "depth-pop": async () => [await pngFile("Mug.png", (await pick("cutout", "striped")).input)],
  dumpling: async () => [await pngFile("Portrait.png", (await pick("blur-faces", "one")).input)],
  erase: async () => [await pngFile("Toy.png", (await pick("trace", "soft")).input)],
  grab: async () => [await pngFile("Toy.png", (await pick("trace", "plain")).input)],
  handwriting: async () => [await pngFile("Note.png", handwriting())],
  "product-photos": async () => [await pngFile("Pet.png", (await pick("cutout-hard", "pet-flat")).input),
    await pngFile("Mug.png", (await pick("cutout", "striped")).input)],
  "searchable-pdf": async () => [await pngFile("Invoice.png", (await pick("ocr", "invoice-1")).input),
    await pngFile("Table.png", (await pick("spreadsheet", "clean")).input)],
  spreadsheet: async () => [await pngFile("Purchases.png", (await pick("spreadsheet", "clean")).input)],
  trace: async () => [await pngFile("Toy.png", (await pick("trace", "soft")).input)],
  whiteboard: async () => [await pngFile("Board.png", whiteboard())],
  "find-screenshot": async () => Promise.all((await pick("find-screenshot", "light")).input.map((c, i) => pngFile(`Screenshot ${i + 1}.png`, c))),
  "fill-forms": formPdfs,
  "missing-receipts": receipts,
  bleep: async () => [await wavFile("Call.wav", (await dialogue()).input, 16000)],
  "edit-audio": async () => [await wavFile("Call.wav", (await dialogue()).input, 16000)],
  clip: async () => [await wavFile("Call.wav", (await dialogue()).input, 16000)],
  "clip-proof": async () => [await wavFile("Call.wav", (await dialogue()).input, 16000)],
  "find-sound": async () => [await wavFile("Call.wav", (await dialogue()).input, 16000)],
  "split-song": async () => [await song()],
  "speaker-turns": async () => [await wavFile("Call.wav", (await dialogue()).input, 16000)],
  caption: async () => [await wavFile("Call.wav", (await dialogue()).input, 16000)],
  takes: async () => [await takesVideo()],
};

export async function seededFiles(tool) {
  if (!BUILDERS[tool]) throw Error("No seeded browser input for " + tool);
  return BUILDERS[tool]();
}
