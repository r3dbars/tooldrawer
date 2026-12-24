// Deterministic pure-Node builders for the Documents fixture domain.
// Covers text/TTS scripts, synchronized transcript sidecars, multi-page digital PDFs,
// scanned image-only PDFs, clean & skewed OCR scans, warped book pages, structured
// invoice tables, and boundary/corrupt failure cases.
import {
  Surface,
  buildImageOnlyPdf,
  buildTextPdf,
  drawBitmapText,
  mulberry32,
  sampleBilinear,
} from "../encoders.mjs";

function makeExactLengthScript(targetChars) {
  const unit = "Northwind coastal survey log: every morning the harbor crew checks twelve gauges and records clear notes. ";
  let out = "";
  while (out.length < targetChars) out += unit;
  return out.slice(0, targetChars - 1) + ".";
}

function buildTranscriptSidecars() {
  const srt = [
    "1",
    "00:00:00,080 --> 00:00:02,260",
    "We started this podcast in a closet.",
    "",
    "2",
    "00:00:02,740 --> 00:00:04,320",
    "Now we have a studio.",
    "",
  ].join("\n");

  const vtt = [
    "WEBVTT",
    "",
    "00:00:00.080 --> 00:00:02.260",
    "We started this podcast in a closet.",
    "",
    "00:00:02.740 --> 00:00:04.320",
    "Now we have a studio.",
    "",
  ].join("\n");

  const words = [
    ["We", 0.08, 0.24], ["started", 0.24, 0.62], ["this", 0.62, 0.84], ["podcast", 0.84, 1.38],
    ["in", 1.38, 1.54], ["a", 1.54, 1.66], ["closet.", 1.66, 2.26], ["Now", 2.74, 3.04],
    ["we", 3.04, 3.22], ["have", 3.22, 3.48], ["a", 3.48, 3.60], ["studio.", 3.60, 4.32],
  ].map(([text, start, end]) => ({ text, start, end }));

  return {
    primary: Buffer.from(srt, "utf8"),
    companions: {
      "vtt-sidecar": Buffer.from(vtt, "utf8"),
      "json-words-sidecar": Buffer.from(JSON.stringify({ words }, null, 2) + "\n", "utf8"),
    },
  };
}

function buildMultipagePdfFixture(entry) {
  const pages = [
    {
      lines: [
        { text: "NORTHWIND QUARTERLY MEMO", x: 54, y: 730, size: 18 },
        { text: "DATE: 2026-12-15   AUTHOR: MAYA CHEN", x: 54, y: 702, size: 11 },
        { text: "CONTACT OPS@EXAMPLE.COM FOR SCHEDULE UPDATES.", x: 54, y: 678, size: 11 },
        { text: "1. COMPLETED HARBOR SENSOR CALIBRATION.", x: 54, y: 644, size: 11 },
        { text: "2. VERIFIED ALL TWELVE LOCAL WORKSTATIONS.", x: 54, y: 624, size: 11 },
      ],
    },
    {
      lines: [
        { text: "BUDGET SUMMARY", x: 54, y: 730, size: 18 },
        { text: "ITEM                  QTY      AMOUNT", x: 54, y: 696, size: 11 },
        { text: "COPPER SENSORS        12       2400.00", x: 54, y: 672, size: 11 },
        { text: "WEATHER ENCLOSURES    12       1800.00", x: 54, y: 652, size: 11 },
        { text: "CABLE HARNESSES        8        650.00", x: 54, y: 632, size: 11 },
        { text: "TOTAL 4850.00", x: 54, y: 600, size: 12 },
      ],
    },
  ];
  const pdf = buildTextPdf(pages);
  const truth = {
    fixtureId: entry.id,
    pageCount: pages.length,
    pages: pages.map((p, idx) => ({ page: idx + 1, lines: p.lines.map((l) => l.text) })),
  };
  return {
    primary: pdf,
    companions: {
      "ground-truth-text": Buffer.from(JSON.stringify(truth, null, 2) + "\n", "utf8"),
    },
  };
}

function buildScannedPdfFixture(entry) {
  const s = new Surface(640, 420, [248, 246, 240, 255]);
  s.fillRect(28, 28, 584, 364, [254, 254, 252, 255]);
  const lines = entry.expected.ocrLines;
  lines.forEach((line, idx) => {
    drawBitmapText(s, line, 48, 60 + idx * 60, 3, [22, 24, 28, 255]);
  });
  const pdf = buildImageOnlyPdf(s);
  const truth = {
    fixtureId: entry.id,
    pageCount: 1,
    hasTextLayer: false,
    lines,
  };
  return {
    primary: pdf,
    companions: {
      "ground-truth-text": Buffer.from(JSON.stringify(truth, null, 2) + "\n", "utf8"),
    },
  };
}

function renderOcrPageSurface(lines) {
  const s = new Surface(800, 400, [252, 252, 250, 255]);
  s.fillRect(24, 24, 752, 352, [255, 255, 255, 255]);
  const boxes = [];
  lines.forEach((line, i) => {
    const box = drawBitmapText(s, line, 56, 54 + i * 62, 3, [18, 22, 28, 255]);
    boxes.push({ text: line, ...box });
  });
  return { surface: s, boxes };
}

function buildOcrCleanFixture(entry) {
  const { surface, boxes } = renderOcrPageSurface(entry.expected.ocrLines);
  const truth = { fixtureId: entry.id, skewDeg: 0, lines: boxes };
  return {
    primary: surface.toPng(),
    companions: {
      "ground-truth-ocr": Buffer.from(JSON.stringify(truth, null, 2) + "\n", "utf8"),
    },
  };
}

function buildOcrSkewedShadowFixture(entry) {
  const { surface } = renderOcrPageSurface(entry.expected.ocrLines);
  const W = 800, H = 420;
  const out = new Surface(W, H, [212, 208, 198, 255]);
  const rad = (entry.expected.skewDeg * Math.PI) / 180;
  const cos = Math.cos(rad), sin = Math.sin(rad);
  const cx = W / 2, cy = H / 2;
  const scx = surface.width / 2, scy = surface.height / 2;
  const rand = mulberry32(entry.seed);

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const dx = x - cx, dy = y - cy;
      const sx = dx * cos + dy * sin + scx;
      const sy = -dx * sin + dy * cos + scy;
      const [r, g, b] = sampleBilinear(surface, sx, sy, [212, 208, 198, 255]);
      // Uneven corner shadow gradient + subtle paper grain.
      const shadow = 1 - 0.34 * ((x / W) * 0.65 + (y / H) * 0.35);
      const grain = (rand() - 0.5) * 14;
      const tone = (v) => Math.max(0, Math.min(255, Math.round(v * shadow + grain)));
      out.setPixel(x, y, [tone(r), tone(g), tone(b), 255]);
    }
  }
  const truth = {
    fixtureId: entry.id,
    skewDeg: entry.expected.skewDeg,
    lines: entry.expected.ocrLines,
  };
  return {
    primary: out.toPng(),
    companions: {
      "ground-truth-ocr": Buffer.from(JSON.stringify(truth, null, 2) + "\n", "utf8"),
    },
  };
}

function buildCurvedPageWarpFixture(entry) {
  const W = 800, H = 520;
  const flat = new Surface(W, H, [249, 246, 238, 255]);
  flat.fillRect(34, 34, W - 68, H - 68, [253, 251, 245, 255]);
  const lines = entry.expected.ocrLines;
  lines.forEach((line, i) => {
    drawBitmapText(flat, line, 72, 92 + i * 74, 4, [24, 24, 26, 255]);
  });

  const amp = entry.expected.warpAmplitudePx;
  const warped = new Surface(W, H, [186, 180, 170, 255]);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const nx = x / (W - 1);
      // Book gutter curl near left edge + gentle vertical arch.
      const dy = Math.sin(nx * Math.PI) * amp - amp * 0.35;
      const dx = Math.pow(1 - nx, 2.2) * 28;
      const [r, g, b] = sampleBilinear(flat, x + dx, y - dy, [186, 180, 170, 255]);
      // Gutter spine shading along left side.
      const spine = 0.64 + 0.36 * Math.min(1, nx / 0.24);
      warped.setPixel(x, y, [Math.round(r * spine), Math.round(g * spine), Math.round(b * spine), 255]);
    }
  }

  const truth = {
    fixtureId: entry.id,
    width: W,
    height: H,
    warpAmplitudePx: amp,
    spineShadowX: 0,
    lines,
  };
  return {
    primary: warped.toPng(),
    companions: {
      "ground-truth-flat": flat.toPng(),
      "ground-truth-warp": Buffer.from(JSON.stringify(truth, null, 2) + "\n", "utf8"),
    },
  };
}

function buildTableInvoiceFixture(entry) {
  const W = 840, H = 460;
  const s = new Surface(W, H, [255, 255, 255, 255]);
  const ink = [20, 24, 30, 255];
  const lineCol = [74, 84, 96, 255];
  drawBitmapText(s, "NORTHWIND PAPER CO.  BILLING@EXAMPLE.COM", 36, 28, 3, ink);
  drawBitmapText(s, "INVOICE #NW-2048   DATE: 2026-12-18", 36, 62, 2, [70, 78, 88, 255]);

  const cols = [36, 390, 500, 640, 804];
  const rows = [
    ["ITEM", "QTY", "UNIT", "AMOUNT"],
    ["ARCHIVE PAPER", "4", "35.00", "140.00"],
    ["INDEX TABS", "6", "12.50", "75.00"],
    ["BINDER CLIPS", "10", "8.00", "80.00"],
    ["LINEN FOLDERS", "5", "34.00", "170.00"],
  ];

  // Header background.
  s.fillRect(cols[0], 106, cols[4] - cols[0], 48, [232, 238, 244, 255]);
  // Ruled horizontal and vertical borders.
  for (let r = 0; r <= rows.length; r++) {
    s.fillRect(cols[0], 106 + r * 52, cols[4] - cols[0], 2, lineCol);
  }
  for (const x of cols) s.fillRect(x, 106, 2, rows.length * 52 + 2, lineCol);

  rows.forEach((cells, r) => {
    cells.forEach((val, c) => {
      drawBitmapText(s, val, cols[c] + 14, 120 + r * 52, 3, ink);
    });
  });
  drawBitmapText(s, "TOTAL: $465.00", 548, 394, 3, ink);

  const csv = rows.map((r) => r.join(",")).join("\n") + "\n";
  const json = {
    fixtureId: entry.id,
    vendor: "Northwind Paper Co.",
    email: "billing@example.com",
    invoiceId: "NW-2048",
    columns: rows[0],
    rows: rows.slice(1).map(([item, qty, unit, amount]) => ({
      item,
      qty: Number(qty),
      unit: Number(unit),
      amount: Number(amount),
    })),
    total: 465.0,
  };
  return {
    primary: s.toPng(),
    companions: {
      "ground-truth-csv": Buffer.from(csv, "utf8"),
      "ground-truth-json": Buffer.from(JSON.stringify(json, null, 2) + "\n", "utf8"),
    },
  };
}

export function buildDocumentFixture(entry) {
  switch (entry.id) {
    case "doc-tts-script-standard":
      return {
        primary: Buffer.from("Our bakery opens at seven every morning. Fresh sourdough bread and warm cinnamon rolls are ready by eight.\n", "utf8"),
        companions: {},
      };
    case "doc-tts-hard-pronunciation-difficult":
      return {
        primary: Buffer.from(
          "The invoice total is $1,250.75, due in 14 days, and the late fee is 3.5 percent.\n" +
          "Dr. Lindqvist will meet you at 42 Birch St. near the old library at 4:30 p.m. on Friday.\n" +
          "Send the signed form to help@example.com — then leave the key beside the blue mailbox",
          "utf8"
        ),
        companions: {},
      };
    case "doc-tts-near-limit-difficult":
      return { primary: Buffer.from(makeExactLengthScript(29500), "utf8"), companions: {} };
    case "doc-transcript-sidecars-standard":
      return buildTranscriptSidecars();
    case "doc-pdf-multipage-standard":
      return buildMultipagePdfFixture(entry);
    case "doc-pdf-scanned-image-only-difficult":
      return buildScannedPdfFixture(entry);
    case "doc-ocr-clean-page-standard":
      return buildOcrCleanFixture(entry);
    case "doc-ocr-skewed-shadow-difficult":
      return buildOcrSkewedShadowFixture(entry);
    case "doc-page-curved-warp-difficult":
      return buildCurvedPageWarpFixture(entry);
    case "doc-table-invoice-difficult":
      return buildTableInvoiceFixture(entry);
    case "doc-tts-over-limit-failure":
      return { primary: Buffer.from(makeExactLengthScript(30500), "utf8"), companions: {} };
    case "doc-empty-whitespace-failure":
      return { primary: Buffer.from("   \n\t  \n  ", "utf8"), companions: {} };
    case "doc-pdf-corrupt-failure":
      return {
        primary: Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\n", "ascii"),
        companions: {},
      };
    case "doc-transcript-malformed-failure":
      return {
        primary: Buffer.from("{ \"words\": [ { \"text\": \"broken\", \"start\": \"NaN\" ", "utf8"),
        companions: {
          "malformed-srt": Buffer.from("1\nINVALID --> TIMESTAMP\nBroken cue line\n", "utf8"),
        },
      };
    default:
      throw new Error(`No document builder for ${entry.id}`);
  }
}
