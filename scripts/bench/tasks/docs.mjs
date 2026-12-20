// Document, OCR and data tool tasks for the benchmark page: Searchable PDF, Support Ticket,
// Compare Estimates, Handwriting, Fill Forms, Charts and Redact. Fixtures are drawn at run time
// from references-docs.mjs; each adapter runs the panel's own modules (served from src/tools by
// run.mjs) and the app's model settings; scores come from quality-docs.mjs. YouTube runs in
// Node (tasks/youtube.mjs).
import { ocr } from "../models.mjs";
import { errors } from "../metrics.mjs";
import { rng } from "../quality.mjs";
import { scanPages, ticketScreens, estimateBids, ESTIMATE_ITEMS, handwritingLines, formAnswers, FORM_SETS, FORM_LOCKED,
  chartLayout, PAGE, redactDocument, prose } from "../references-docs.mjs";
import { textKey, covered, boxMatch, wordBoxHits, ticketScores, estimateScores, formScores, redactScores } from "../quality-docs.mjs";
import { searchablePdf } from "/searchable-pdf.js";
import { ticketReport } from "/ticket-report.js";
import { estimateItems, itemList, compareLines } from "/estimate-compare.js";
import { fieldKey, signedForm, fillableFields, fillForm } from "/form-fill.js";
import { figureCrops } from "/figure-crops.js";
import { autoMasks, paintMasked } from "/redact-masks.js";
import { mask } from "/formats.js";

export const TASKS = new Set(["searchable-pdf", "support-ticket", "compare-estimates", "handwriting", "fill-forms", "charts", "redact"]);
export const ADAPTERS = new Set(["tesseract-pdf", "tesseract-ticket", "tesseract-bids", "trocr", "pdf-lib", "doclayout", "tesseract-redact"]);

const cdn = "https://cdn.jsdelivr.net/npm/";
// The panels' pinned libraries (workflow-kit.js pdfLib, local-vision.js readPDF).
const pdfLib = () => import(cdn + "pdf-lib@1.17.1/dist/pdf-lib.esm.min.js");
async function pdfjs() {
  const base = cdn + "pdfjs-dist@5.4.624/build/";
  const lib = await import(base + "pdf.min.mjs");
  lib.GlobalWorkerOptions.workerSrc = base + "pdf.worker.min.mjs";
  return lib;
}

function canvas(w, h, fill = "#ffffff") {
  const el = document.createElement("canvas");
  el.width = w;
  el.height = h;
  const g = el.getContext("2d", { willReadFrequently: true });
  g.fillStyle = fill;
  g.fillRect(0, 0, w, h);
  return g;
}
function grain(g, seed, amount) {
  const { width, height } = g.canvas, img = g.getImageData(0, 0, width, height);
  let s = seed;
  for (let i = 0; i < img.data.length; i += 4) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    const d = ((s >>> 24) - 128) * amount / 128;
    for (let k = 0; k < 3; k++) img.data[i + k] = Math.max(0, Math.min(255, img.data[i + k] + d));
  }
  g.putImageData(img, 0, 0);
}
function soften(g, px) {
  const copy = canvas(g.canvas.width, g.canvas.height);
  copy.drawImage(g.canvas, 0, 0);
  g.filter = "blur(" + px + "px)";
  g.drawImage(copy.canvas, 0, 0);
  g.filter = "none";
}
const toPng = (c) => new Promise((resolve) => c.toBlob(resolve, "image/png"));

// Draws words wrapped to a width and returns each word's ink box on the page, through the
// context's current transform (so rotated pages keep exact boxes).
function drawWords(g, text, { x, y, width, size, lineH = size * 1.5, font = "Georgia, serif" }) {
  g.font = size + "px " + font;
  const out = [], space = g.measureText(" ").width, m = g.getTransform();
  let cx = x, cy = y;
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const w = g.measureText(word);
    if (cx > x && cx + w.width > x + width) { cx = x; cy += lineH; }
    g.fillText(word, cx, cy);
    const corners = [[cx - w.actualBoundingBoxLeft, cy - w.actualBoundingBoxAscent], [cx + w.actualBoundingBoxRight, cy - w.actualBoundingBoxAscent],
      [cx - w.actualBoundingBoxLeft, cy + w.actualBoundingBoxDescent], [cx + w.actualBoundingBoxRight, cy + w.actualBoundingBoxDescent]]
      .map(([px, py]) => m.transformPoint(new DOMPoint(px, py)));
    const xs = corners.map((p) => p.x), ys = corners.map((p) => p.y);
    out.push({ text: word, box: [Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)] });
    cx += w.width + space;
  }
  return { words: out, bottom: cy + lineH };
}

// ---- Searchable PDF: scanned pages of paragraphs; the hard tier is small, skewed and grainy.
function scanCase(name, seed, { pages, paragraphs, size, skew, grainAmount }) {
  const input = [], reference = [];
  for (const [p, paras] of scanPages(seed, { pages, paragraphs }).entries()) {
    const g = canvas(1100, 1400);
    g.fillStyle = "#1d1d1f";
    g.translate(550, 700);
    g.rotate(skew * Math.PI / 180);
    g.translate(-550, -700);
    const words = [];
    let y = 110;
    for (const para of paras) {
      const laid = drawWords(g, para, { x: 90, y, width: 920, size });
      words.push(...laid.words);
      y = laid.bottom + size;
    }
    g.resetTransform();
    if (grainAmount) { soften(g, 0.6); grain(g, seed + p, grainAmount); }
    input.push(g.canvas);
    reference.push({ text: paras.join(" "), words: words.map((w) => [w.text, w.box]) });
  }
  return { name, seed, input, reference };
}
// Each page as scanFiles reads it for this tool (PNG, then Tesseract with word boxes), the
// panel's own PDF assembly, then the PDF read back with the app's pdf.js: text and word boxes.
async function searchableAdapter() {
  const read = await ocr(false, true), lib = await pdfLib(), reader = await pdfjs();
  return async (pages) => {
    const ready = [];
    for (const c of pages) {
      const png = await toPng(c), { lines } = await read(png);
      ready.push({ width: c.width, height: c.height, png: await png.arrayBuffer(), words: lines.flatMap((l) => l.words), rotation: 0 });
    }
    const bytes = await searchablePdf(lib, ready);
    const doc = await reader.getDocument({ data: bytes, isEvalSupported: false }).promise;
    const out = [];
    const measure = canvas(1, 1);
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i), { height } = page.getViewport({ scale: 1 });
      const { items } = await page.getTextContent();
      const words = [];
      for (const item of items) {
        if (!item.str.trim()) continue;
        // A run may hold several words: split it by Helvetica (Arial) advance widths.
        const [size, , , , e, f] = item.transform, parts = item.str.split(" ");
        measure.font = "100px Arial";
        const widths = parts.map((t) => measure.measureText(t).width), gap = measure.measureText(" ").width;
        const total = widths.reduce((a, b) => a + b, 0) + gap * (parts.length - 1), scale = total ? item.width / total : 0;
        let x = e;
        parts.forEach((t, k) => {
          if (t) words.push({ text: t, box: [x, height - f - Math.abs(size), widths[k] * scale, Math.abs(size)] });
          x += (widths[k] + gap) * scale;
        });
      }
      out.push({ pages: doc.numPages, text: words.map((w) => w.text).join(" "), words });
    }
    await doc.destroy();
    return out;
  };
}
function searchableScore(reference, out) {
  const edits = reference.reduce((t, p, i) => t + errors(p.text, out[i]?.text ?? "", "char").edits, 0);
  const count = reference.reduce((t, p) => t + p.text.replace(/\s+/g, " ").trim().length, 0);
  const hits = reference.map((p, i) => wordBoxHits(p.words, out[i]?.words ?? []));
  const words = hits.reduce((t, h) => t + h.words, 0), hit = hits.reduce((t, h) => t + h.hits, 0);
  return { text: out.map((p) => p.text.slice(0, 400)), edits, count, cer: edits / count, pagesOk: out[0]?.pages === reference.length ? 1 : 0, pages: reference.length,
    words, wordHits: hit, wordHitRate: hit / words, meanIoU: hits.reduce((t, h) => t + h.meanIoU * h.hits, 0) / Math.max(1, hit) };
}

// ---- Support Ticket: billing app screenshots; the hard tier is small, alternates light and dark
// screens and has lines the error rule wrongly picks up.
function ticketCase(name, seed, { screens, errors: errs, distractors, dark: theme, size }) {
  const list = ticketScreens(seed, { screens, errors: errs, distractors });
  const input = list.map((s, i) => {
    // "alternate": every other screen in a dark theme, as when someone switches mid-session.
    const dark = theme === "alternate" ? i % 2 === 0 : theme;
    const fg = dark ? "#c9ced6" : "#1f2329", muted = dark ? "#8a929c" : "#5b6470";
    const g = canvas(720, 520, dark ? "#1b1e23" : "#ffffff");
    g.fillStyle = dark ? "#262a31" : "#f1f3f5";
    g.fillRect(0, 0, 720, 64);
    g.fillStyle = fg;
    g.font = "bold " + (size + 2) + "px Arial, sans-serif";
    g.fillText("Example Billing", 24, 40);
    g.font = size + "px Arial, sans-serif";
    g.fillStyle = muted;
    g.fillText("Signed in as " + s.private[0], 720 - 24 - g.measureText("Signed in as " + s.private[0]).width, 40);
    g.fillStyle = fg;
    g.font = "bold " + (size + 6) + "px Arial, sans-serif";
    g.fillText(s.title, 24, 120);
    let y = 120 + size * 2.6;
    g.font = size + "px Arial, sans-serif";
    if (s.error) {
      g.fillStyle = dark ? "#5a1f22" : "#fde3e3";
      g.fillRect(24, y - size * 1.3, 672, size * 2.1);
      g.fillStyle = dark ? "#f2b8b5" : "#9b1c1c";
      g.fillText(s.error, 40, y);
      y += size * 2.8;
    }
    g.fillStyle = muted;
    for (const line of [s.filler[0], s.distractor, s.private[1] && "Support line " + s.private[1], s.filler[1]].filter(Boolean)) {
      g.fillText(line, 24, y);
      y += size * 2;
    }
    const w = g.measureText(s.button).width + 48;
    g.fillStyle = dark ? "#2f5fb3" : "#1a56db";
    g.beginPath();
    g.roundRect(24, y, w, size * 2.4, 8);
    g.fill();
    g.fillStyle = "#ffffff";
    g.font = "bold " + size + "px Arial, sans-serif";
    g.fillText(s.button, 48, y + size * 1.6);
    return g.canvas;
  });
  return { name, seed, input, reference: list };
}
// Each screenshot read as scanFiles reads it (text only), masked as the panel's section editor
// starts, then the panel's report. The person keeps every section in order.
async function ticketAdapter() {
  const read = await ocr(false);
  return async (shots) => {
    const sections = [];
    for (const c of shots) sections.push(mask((await read(await toPng(c))).trim()));
    return [ticketReport(sections).text];
  };
}

// ---- Compare Estimates: two to four bids; some items priced, included, excluded or missing.
function bidsCase(name, seed, { bids, items, reworded, size, grainAmount }) {
  const list = estimateBids(seed, { bids, items, reworded });
  const input = list.map((bid, b) => {
    const lines = [bid.company, bid.number, "Call " + bid.contact, "", ...bid.lines.filter((l) => l.text).map((l) => l.text), "",
      "Prices valid for thirty days"];
    const g = canvas(Math.round(size * 34), Math.round(size * 1.8 * lines.length + 80), "#fcfbf7");
    g.fillStyle = "#222222";
    lines.forEach((line, i) => {
      g.font = (i ? "" : "bold ") + size + "px Arial, sans-serif";
      g.fillText(line, 30, 50 + i * size * 1.8);
    });
    if (grainAmount) grain(g, seed + b, grainAmount);
    return g.canvas;
  });
  return { name, seed, input, reference: list };
}
// Each bid read as scanFiles reads it (text only), then the panel's comparison over the list it
// suggests from that text, accepted as is. OCR misreads change the list and so the comparison.
async function bidsAdapter() {
  const read = await ocr(false);
  return async (shots) => {
    const pages = [];
    for (const [i, c] of shots.entries()) pages.push({ name: "bid-" + i, text: (await read(await toPng(c))).trim() });
    const items = estimateItems(pages), names = itemList(items.join("\n"));
    return [{ items, text: compareLines(pages, names), names }];
  };
}
function bidsScore(bids, [out]) {
  return estimateScores(bids, out, ESTIMATE_ITEMS);
}

// ---- Handwriting: lines in a handwriting font, each glyph jittered and the baseline wobbling,
// in dark ink on white. The hard tier is smaller and slanted on lined cream paper, and the same
// neat lines in blue ink on cream paper.
// The handwriting fonts come with macOS. Chrome falls back silently when one is missing, which
// would change the fixture and the scores, so a missing font stops the task with a reason.
function fontPresent(family) {
  const g = canvas(10, 10), sample = "Bake for forty minutes 0123";
  return ["monospace", "serif"].some((generic) => {
    g.font = "40px " + generic;
    const plain = g.measureText(sample).width;
    g.font = '40px "' + family + '", ' + generic;
    return g.measureText(sample).width !== plain;
  });
}
function handCase(name, seed, { lines: count, size, slant, ruled, font, ink, paper }) {
  if (!fontPresent(font)) throw Error("Handwriting fixture font \"" + font + "\" is not installed; this task runs on macOS");
  const r = rng(seed), lines = handwritingLines(seed, count), gap = size * 2.4;
  const g = canvas(1000, Math.round(80 + gap * count), paper);
  if (ruled) {
    g.strokeStyle = "#9db7d9";
    g.lineWidth = 2;
    for (let y = 60 + size * 0.35; y < g.canvas.height; y += gap) { g.beginPath(); g.moveTo(0, y); g.lineTo(1000, y); g.stroke(); }
  }
  const bands = [];
  lines.forEach((text, i) => {
    const base = 60 + i * gap;
    let x = 50 + r() * 20;
    g.fillStyle = ink;
    for (const ch of text) {
      g.font = size * (0.92 + r() * 0.16) + 'px "' + font + '"';
      const advance = g.measureText(ch).width;
      g.save();
      g.translate(x, base + Math.sin(x / 90 + i) * size * 0.06 + (r() - 0.5) * size * 0.05);
      g.transform(1, 0, -slant, 1, 0, 0);
      g.rotate((r() - 0.5) * 0.12);
      g.fillText(ch, 0, 0);
      g.restore();
      x += advance * (0.96 + r() * 0.08);
    }
    // The person drags the top and bottom handles to just around one line.
    bands.push([Math.round(base - size * 1.05), Math.round(base + size * 0.45)]);
  });
  // The panel's crop between the two handles: the full width, drawn from the top handle down.
  const input = bands.map(([top, bottom]) => {
    const crop = canvas(g.canvas.width, bottom - top);
    crop.drawImage(g.canvas, 0, -top);
    return crop.canvas;
  });
  return { name, seed, input, reference: { lines, bands, font } };
}
// Each crop as PNG, as the panel sends it, through the app's own
// handwriting worker (installDelivery and workflowModels, built as infer() builds it).
async function handAdapter() {
  const worker = new Worker(URL.createObjectURL(new Blob([window.appWorkers.handwriting], { type: "text/javascript" })), { type: "module" });
  const run = (input) => new Promise((resolve, reject) => {
    worker.onmessage = ({ data }) => {
      if (data?.error) reject(Error(data.error));
      else if (data && "result" in data) resolve(data.result);
    };
    worker.onerror = (e) => reject(Error(e.message || "Worker failed"));
    worker.postMessage({ type: "handwriting", input });
  });
  return async (crops) => {
    const out = [];
    for (const crop of crops) {
      const url = URL.createObjectURL(await toPng(crop));
      try { out.push(String(await run(url)).trim()); } finally { URL.revokeObjectURL(url); }
    }
    return out;
  };
}

// ---- Fill Forms: three fillable PDFs that ask for some of the same answers.
async function formsCase(name, seed, set, opts) {
  const lib = await pdfLib(), answers = formAnswers(seed, opts), r = rng(seed);
  const pdfs = [], locked = [];
  for (const [f, fields] of FORM_SETS[set].entries()) {
    // No creation or modification date: the same seed must give the same bytes in every run.
    const pdf = await lib.PDFDocument.create({ updateMetadata: false }), page = pdf.addPage([612, 792]), form = pdf.getForm();
    let y = 720;
    const place = (label) => { page.drawText(label, { x: 50, y: y + 26, size: 11 }); const at = y; y -= 58; return at; };
    for (const [, fieldName] of fields) form.createTextField(fieldName).addToPage(page, { x: 50, y: place(fieldName), width: 300, height: 22 });
    for (const [lockName, kind] of FORM_LOCKED) {
      const field = form.createTextField(lockName);
      field.addToPage(page, { x: 380, y: 720 - 58 * FORM_LOCKED.findIndex(([n]) => n === lockName), width: 180, height: 22 });
      const value = kind === "readonly" ? "F-" + (1000 + Math.floor(r() * 9000)) : kind === "prefilled" ? "Received" : "";
      if (value) field.setText(value);
      if (kind === "readonly") field.enableReadOnly();
      if (kind === "password") field.enablePassword();
      locked.push([f, lockName, value]);
    }
    const box = form.createCheckBox("I agree");
    box.addToPage(page, { x: 380, y: 400, width: 14, height: 14 });
    box.check();
    pdfs.push(new Uint8Array(await pdf.save()).toBase64());
  }
  // The person reads each card's label and types what it asks for; a label they cannot place
  // (such as "Office use only") is left empty and unchecked. They also have an answer for each
  // locked field, so if the panel ever offered a read-only, password or signature field as a
  // card, the answer would be typed into it and the untouched score would fall.
  const person = Object.fromEntries(Object.values(FORM_SETS[set]).flat().map(([key, n]) => [n, answers[key]]));
  Object.assign(person, { "Form number": "F-0001", PIN: "0000", Signature: answers.name });
  return { name, seed, input: [JSON.stringify(person), ...pdfs], reference: { answers, forms: FORM_SETS[set], locked } };
}
// The panel's grouping (fillableFields, fieldKey), one typed answer per card applied to every
// destination in it, the panel's fillForm, then every value read back from the saved files.
async function formsAdapter() {
  const lib = await pdfLib();
  return async ([personJson, ...files]) => {
    const person = JSON.parse(personJson), cards = new Map(), bytes = files.map((b) => Uint8Array.fromBase64(b));
    for (const [f, data] of bytes.entries()) {
      const form = (await lib.PDFDocument.load(data)).getForm();
      if (signedForm(lib, form)) throw Error("Signed form");
      for (const field of fillableFields(lib, form)) {
        const name = field.getName(), key = fieldKey(name);
        if (!cards.has(key)) cards.set(key, { name, dests: [] });
        cards.get(key).dests.push([f, name]);
      }
    }
    const typed = bytes.map(() => ({})), saved = [];
    for (const { name, dests } of cards.values()) {
      const answer = person[name];
      if (answer != null) for (const [f, n] of dests) typed[f][n] = answer;
    }
    for (const [f, data] of bytes.entries()) {
      const out = await lib.PDFDocument.load(await fillForm(lib, data, Object.entries(typed[f])));
      saved.push(Object.fromEntries(out.getForm().getFields().map((x) =>
        [x.getName(), x instanceof lib.PDFCheckBox ? String(x.isChecked()) : x.getText() ?? ""])));
    }
    return [{ cards: [...cards.values()].map((c) => c.dests), typed, saved }];
  };
}
function formsScore({ answers, forms, locked }, [out]) {
  const before = locked.map(([f, n, v]) => [v, out.saved[f]?.[n] ?? ""]);
  const box = out.saved.map((s) => ["true", s["I agree"]]);
  return formScores({ answers, forms, cards: out.cards, typed: out.typed, saved: out.saved, locked: [...before, ...box] });
}

// ---- Charts: report pages with bar, line and pie charts and tables among paragraphs. The hard
// tier is a dense three-column page with small figures and a bordered note box in each column.
function drawFigure(g, { kind, box: [x, y, w, h], seed }) {
  const r = rng(seed);
  g.save();
  g.strokeStyle = "#333";
  g.fillStyle = "#333";
  g.lineWidth = Math.max(1, w / 300);
  const fs = Math.max(9, Math.round(w / 32));
  g.font = fs + "px Arial, sans-serif";
  if (kind === "table") {
    const rows = 5 + Math.floor(r() * 3), cols = 4, rh = h / rows, cw = w / cols;
    for (let i = 0; i <= rows; i++) { g.beginPath(); g.moveTo(x, y + i * rh); g.lineTo(x + w, y + i * rh); g.stroke(); }
    for (let j = 0; j <= cols; j++) { g.beginPath(); g.moveTo(x + j * cw, y); g.lineTo(x + j * cw, y + h); g.stroke(); }
    for (let i = 0; i < rows; i++)
      for (let j = 0; j < cols; j++) {
        g.font = (i ? "" : "bold ") + fs + "px Arial, sans-serif";
        g.fillText(i ? (j ? String(Math.floor(r() * 900) + 100) : ["North", "South", "East", "West", "Central", "Coast", "Valley"][i - 1]) :
          ["Region", "Q1", "Q2", "Q3"][j], x + j * cw + fs * 0.5, y + i * rh + rh * 0.65);
      }
  } else if (kind === "pie") {
    const cx = x + h / 2, cy = y + h / 2, rad = h / 2 - 2, colors = ["#4e79a7", "#f28e2b", "#e15759", "#76b7b2", "#59a14f"];
    const weights = colors.map(() => 0.5 + r()), all = weights.reduce((t, v) => t + v, 0);
    let a = -Math.PI / 2;
    colors.forEach((c, i) => {
      const da = (2 * Math.PI * weights[i]) / all;
      g.fillStyle = c;
      g.beginPath(); g.moveTo(cx, cy); g.arc(cx, cy, rad, a, a + da); g.closePath(); g.fill();
      g.fillRect(x + h + 20, y + 20 + i * fs * 1.8, fs, fs);
      g.fillStyle = "#333";
      g.fillText(["Rent", "Staff", "Supplies", "Travel", "Other"][i], x + h + 26 + fs, y + 20 + i * fs * 1.8 + fs * 0.9);
      a += da;
    });
  } else {
    const left = x + fs * 3, bottom = y + h - fs * 2;
    g.beginPath(); g.moveTo(left, y); g.lineTo(left, bottom); g.lineTo(x + w, bottom); g.stroke();
    const n = 6, step = (x + w - left) / n, values = Array.from({ length: n }, () => 0.2 + r() * 0.75);
    for (let k = 0; k <= 4; k++) g.fillText(String(k * 25), x, bottom - (k / 4) * (bottom - y) + fs * 0.3);
    values.forEach((v, i) => g.fillText(["Jan", "Feb", "Mar", "Apr", "May", "Jun"][i], left + i * step + step * 0.25, y + h - fs * 0.4));
    if (kind === "bar") {
      g.fillStyle = "#4e79a7";
      values.forEach((v, i) => g.fillRect(left + i * step + step * 0.2, bottom - v * (bottom - y), step * 0.6, v * (bottom - y)));
    } else {
      g.strokeStyle = "#e15759";
      g.lineWidth = Math.max(2, w / 160);
      g.beginPath();
      values.forEach((v, i) => g[i ? "lineTo" : "moveTo"](left + (i + 0.5) * step, bottom - v * (bottom - y)));
      g.stroke();
    }
  }
  g.restore();
}
function chartsCase(name, seed, { pages, columns, figures, scale, size, callouts = false }) {
  const input = [], reference = [];
  for (let p = 0; p < pages; p++) {
    const layout = chartLayout(seed + p, { columns, figures, scale }), g = canvas(PAGE.width, PAGE.height);
    g.fillStyle = "#111";
    g.font = "bold 34px Georgia, serif";
    g.fillText("Quarterly operations report", layout.margin, 110);
    // Paragraphs fill each column around the figures.
    for (let c = 0; c < columns; c++) {
      const x = layout.margin + c * (layout.colW + layout.gap), own = layout.items.filter((it) => it.box[0] >= x - 1 && it.box[0] < x + layout.colW);
      let y = 170, k = 0;
      g.font = size + "px Georgia, serif";
      while (y < PAGE.height - 80) {
        const fig = own.find((it) => y + size >= it.box[1] - 30 && y - size <= it.box[1] + it.box[3] + 40);
        if (fig) { y = fig.box[1] + fig.box[3] + 30; g.font = "italic " + (size - 2) + "px Georgia, serif";
          g.fillText("Figure " + (layout.items.indexOf(fig) + 1) + ". Results by month.", x, y); g.font = size + "px Georgia, serif"; y += size * 2.4; continue; }
        g.fillStyle = "#222";
        const text = prose(seed * 31 + p * 7 + k++, 30);
        let line = "";
        for (const word of text.split(" ")) {
          if (g.measureText(line + " " + word).width > layout.colW && line) {
            g.fillText(line, x, y); y += size * 1.45; line = word;
            if (own.some((it) => y + size >= it.box[1] - 30 && y - size <= it.box[1] + it.box[3] + 40) || y > PAGE.height - 80) { line = ""; break; }
          } else line = line ? line + " " + word : word;
        }
        if (line) { g.fillText(line, x, y); y += size * 1.45; }
        y += size * 0.6;
      }
    }
    for (const it of layout.items) drawFigure(g, it);
    // Distractors: a bordered note box per column, which is text, not a figure.
    if (callouts) for (let c = 0; c < columns; c++) {
      const x = layout.margin + c * (layout.colW + layout.gap), y = PAGE.height - 260, w = layout.colW, h = 130;
      g.fillStyle = "#ffffff";
      g.fillRect(x, y, w, h);
      g.strokeStyle = "#555";
      g.lineWidth = 2;
      g.strokeRect(x, y, w, h);
      g.fillStyle = "#222";
      g.font = "bold " + size + "px Georgia, serif";
      g.fillText("Note", x + 14, y + size * 1.8);
      g.font = size + "px Georgia, serif";
      const words = prose(seed * 7 + c, 16).split(" ");
      for (let k = 0, line = "", yy = y + size * 3.4; k <= words.length; k++) {
        if (k === words.length || g.measureText(line + " " + words[k]).width > w - 28) { g.fillText(line, x + 14, yy); yy += size * 1.4; line = words[k] ?? ""; if (yy > y + h - 8) break; }
        else line = line ? line + " " + words[k] : words[k];
      }
    }
    input.push(g.canvas);
    reference.push(layout.items.map((it) => ({ kind: it.kind, box: it.box })));
  }
  return { name, seed, input, reference };
}
// Each page through the app's layout worker (visualWorker, PP-DocLayout-S) and the panel's crops.
async function chartsAdapter() {
  const worker = new Worker(URL.createObjectURL(new Blob([window.appWorkers.charts.code], { type: "text/javascript" })), { type: "module" });
  const run = (image) => new Promise((resolve, reject) => {
    worker.onmessage = ({ data }) => {
      if (data.load || data.fail) return;
      if (data.error) reject(Error(data.error));
      else resolve(data.result);
    };
    worker.onerror = (e) => reject(Error(e.message || "Worker failed"));
    worker.postMessage({ image, id: "charts", source: window.appWorkers.charts.source }, [image]);
  });
  return async (pages) => {
    const out = [];
    for (const c of pages) out.push(figureCrops(await run(await createImageBitmap(c)), c.width, c.height));
    return out;
  };
}
function chartsScore(reference, out) {
  const per = reference.map((ref, i) => boxMatch(ref.map((r) => r.box), (out[i] ?? []).map((c) => c.box)));
  const sum = (k) => per.reduce((t, s) => t + s[k], 0);
  const matched = sum("matched"), found = sum("found"), figures = sum("reference");
  const precision = found ? matched / found : 1, recall = figures ? matched / figures : 1;
  // The table/figure split: a table should come back as Table, a chart as Figure or Chart.
  // A crop is usable when it holds the whole figure: 95% of the figure's box inside one crop.
  const whole = reference.reduce((t, ref, i) => t + ref.filter((r) => (out[i] ?? []).some((c) => covered(r.box, [c.box]) >= 0.95)).length, 0);
  return { figures, found, matched, precision, recall, f1: precision + recall ? (2 * precision * recall) / (precision + recall) : 0,
    meanIoU: matched ? per.reduce((t, s) => t + s.meanIoU * s.matched, 0) / matched : 0, wholeRate: figures ? whole / figures : 1 };
}

// ---- Redact: a clinic letter with planted private details. The hard tier is small and grainy,
// with names and numbers inside sentences and numbers split across lines.
function redactCase(name, seed, { labeled, bare, split, size, grainAmount }) {
  const doc = redactDocument(seed, { labeled, bare, split }), g = canvas(1000, Math.round(160 + doc.lines.length * size * 4));
  g.fillStyle = "#1a1a1a";
  const words = [];
  let y = 90;
  doc.lines.forEach((line, i) => {
    const laid = drawWords(g, line, { x: 70, y, width: 860, size, font: "Arial, sans-serif" });
    // A word belongs to a span when the span's text holds it at that place in the line.
    const spans = doc.spans.map((s, k) => [s, k]).filter(([s]) => s.line === i);
    let at = 0;
    for (const w of laid.words) {
      const start = line.indexOf(w.text, at);
      at = start + w.text.length;
      const hit = spans.find(([s]) => { const p = line.indexOf(s.text); return p >= 0 && start >= p && start < p + s.text.length; });
      words.push({ ...w, span: hit ? hit[1] : null });
    }
    y = laid.bottom + size * 0.5;
  });
  if (grainAmount) grain(g, seed, grainAmount);
  return { name, seed, input: g.canvas, reference: { words, spans: doc.spans } };
}
// The page read as scanFiles reads it for Redact (word boxes), the panel's suggested masks, its
// flattened export, and that export read again to look for anything left legible.
async function redactAdapter() {
  const read = await ocr(false, true);
  return async (page) => {
    const { lines } = await read(await toPng(page));
    const boxes = autoMasks(lines), out = canvas(page.width, page.height);
    paintMasked(out, page, boxes);
    const img = out.getImageData(0, 0, page.width, page.height).data;
    let dirty = 0;
    for (const [x, y, w, h] of boxes)
      for (let j = Math.max(0, Math.ceil(y)); j < Math.min(page.height, Math.floor(y + h)); j++)
        for (let i = Math.max(0, Math.ceil(x)); i < Math.min(page.width, Math.floor(x + w)); i++) {
          const k = 4 * (j * page.width + i);
          if (img[k] !== 17 || img[k + 1] !== 17 || img[k + 2] !== 17) dirty++;
        }
    const reread = (await read(await toPng(out.canvas))).text;
    return [{ boxes, dirty, reread }];
  };
}
function redactScore({ words, spans }, [out]) {
  const s = redactScores(words, out.boxes), text = textKey(out.reread);
  // A span is legible in the export when its letters and digits survive OCR of the export.
  const legible = spans.filter((sp) => textKey(sp.text).length >= 4 && text.includes(textKey(sp.text))).length;
  return { ...s, legible, exportClean: out.dirty === 0 && legible === 0 ? 1 : 0 };
}

export async function fixtures(task) {
  if (task === "searchable-pdf") return [
    scanCase("clean", 101, { pages: 2, paragraphs: 3, size: 22, skew: 0, grainAmount: 0 }),
    scanCase("small-skewed", 103, { pages: 2, paragraphs: 7, size: 13, skew: 1.4, grainAmount: 38 }),
  ];
  if (task === "support-ticket") return [
    ticketCase("light", 111, { screens: 4, errors: 1, distractors: false, dark: false, size: 18 }),
    ticketCase("mixed-small", 113, { screens: 5, errors: 2, distractors: true, dark: "alternate", size: 13 }),
  ];
  if (task === "compare-estimates") return [
    bidsCase("clean", 121, { bids: 3, items: 6, reworded: 0, size: 20, grainAmount: 0 }),
    bidsCase("reworded-small", 123, { bids: 4, items: 8, reworded: 0.6, size: 13, grainAmount: 40 }),
  ];
  if (task === "handwriting") return [
    handCase("neat", 131, { lines: 8, size: 52, slant: 0, ruled: false, font: "Bradley Hand", ink: "#26282e", paper: "#ffffff" }),
    handCase("ruled-slanted", 133, { lines: 8, size: 36, slant: 0.25, ruled: true, font: "Noteworthy", ink: "#26282e", paper: "#fefdf9" }),
    // The neat lines again in blue ballpoint on cream paper.
    handCase("blue-ink", 131, { lines: 8, size: 52, slant: 0, ruled: false, font: "Bradley Hand", ink: "#1c2a55", paper: "#fefdf9" }),
  ];
  if (task === "fill-forms") return [
    await formsCase("same-names", 141, "easy", {}),
    await formsCase("renamed", 143, "hard", { accents: true }),
  ];
  if (task === "charts") return [
    chartsCase("one-column", 151, { pages: 2, columns: 1, figures: 2, scale: 0.8, size: 20 }),
    chartsCase("three-column-small", 153, { pages: 2, columns: 3, figures: 12, scale: 0.6, size: 12, callouts: true }),
  ];
  if (task === "redact") return [
    redactCase("labeled", 161, { labeled: true, bare: false, split: false, size: 20, grainAmount: 0 }),
    redactCase("small-mixed", 163, { labeled: true, bare: true, split: true, size: 13, grainAmount: 35 }),
  ];
  return null;
}

export async function load(id) {
  if (id === "tesseract-pdf") return searchableAdapter();
  if (id === "tesseract-ticket") return ticketAdapter();
  if (id === "tesseract-bids") return bidsAdapter();
  if (id === "trocr") return handAdapter();
  if (id === "pdf-lib") return formsAdapter();
  if (id === "doclayout") return chartsAdapter();
  if (id === "tesseract-redact") return redactAdapter();
  throw Error("Unknown adapter " + id);
}

export function score(task, reference, out) {
  if (task === "searchable-pdf") return searchableScore(reference, out);
  if (task === "support-ticket") return { report: out[0], ...ticketScores(reference, out[0]) };
  if (task === "compare-estimates") return bidsScore(reference, out);
  if (task === "handwriting") {
    const truth = reference.lines.join("\n"), heard = out.join("\n"), c = errors(truth, heard, "char"), w = errors(truth, heard, "word");
    return { lines: reference.lines.length, font: reference.font, cer: c.rate, wer: w.rate, edits: c.edits, count: c.count, read: out };
  }
  if (task === "fill-forms") return formsScore(reference, out);
  if (task === "charts") return chartsScore(reference, out);
  if (task === "redact") return redactScore(reference, out);
  return null;
}
