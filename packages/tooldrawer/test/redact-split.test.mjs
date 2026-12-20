// An email that OCR splits ("jordan. lee@example.com"), or that wraps onto the
// next line, is masked whole. The unit cases use word boxes measured from
// Tesseract on rendered cards; the pixel cases render synthetic cards, redact
// them and check the exported pixels: no fragment of an address survives OCR,
// every pixel of its ink is under the mask, and plain text stays readable.
// Fictional names at example.com only.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import sharp from "sharp";
import { computeRedactionBoxes, extractText, redact } from "../src/tools/ocr-redact.mjs";

// One OCR line from [text, x0, x1] words, all on one row.
function ocrLine(words, { y0 = 32, y1 = 65 } = {}) {
  return {
    text: words.map(([text]) => text).join(" "),
    bbox: { x0: words[0][1], y0, x1: words.at(-1)[2], y1 },
    words: words.map(([text, x0, x1]) => ({ text, bbox: { x0, y0, x1, y1 }, confidence: 90 })),
  };
}
const boxesFor = (lines) => computeRedactionBoxes(lines, [], { width: 2000, height: 2000, pad: 0 });
const covers = (boxes, x0, x1, y = 40) => boxes.some((b) => b.x <= x0 && b.x + b.width >= x1 && b.y <= y && b.y + b.height >= y);
const touches = (boxes, x0, x1, y = 40) => boxes.some((b) => b.x < x1 && b.x + b.width > x0 && b.y <= y && b.y + b.height >= y);

describe("redact: split emails, word boxes", () => {
  it("joins a local part that OCR split after a dot (Menlo 34 px)", () => {
    const boxes = boxesFor([ocrLine([["Email:", 27, 139], ["jordan.", 170, 302], ["lee@example.com", 315, 616]])]);
    assert.ok(covers(boxes, 170, 616), JSON.stringify(boxes));
    assert.ok(!touches(boxes, 27, 139), "the label stays visible");
  });

  it("covers a capitalized prefix after an email label even across a wide OCR gap", () => {
    const boxes = boxesFor([ocrLine([["Email:", 27, 139], ["Jordan.", 170, 302], ["lee@example.com", 335, 636]])]);
    assert.ok(covers(boxes, 170, 636), JSON.stringify(boxes));
    assert.ok(!touches(boxes, 27, 139));
  });

  it("glues a piece whose dot OCR dropped, by its gap (Times 20 px)", () => {
    // Gaps: label 0.50 of the line height, the dropped dot 0.17.
    const line = ocrLine([["Email:", 20, 75], ["jordan", 84, 140], ["lee@example.com", 143, 290]], { y0: 30, y1: 48 });
    const boxes = boxesFor([line]);
    assert.ok(covers(boxes, 84, 290, 40), JSON.stringify(boxes));
    assert.ok(!touches(boxes, 20, 75, 40), "a word a full space away stays visible");
  });

  it("glues the first word of a line when the address stands alone on it", () => {
    const line = ocrLine([["jordan", 20, 76], ["lee@example.com", 79, 226]], { y0: 30, y1: 48 });
    assert.ok(covers(boxesFor([line]), 20, 226, 40));
  });

  it("does not glue a word one ordinary space away (0.27 of the line height)", () => {
    const line = ocrLine([["Email", 20, 90], ["jordan", 99, 160], ["lee@example.com", 169, 330]], { y0: 30, y1: 63 });
    const boxes = boxesFor([line]);
    assert.ok(covers(boxes, 169, 330, 40));
    assert.ok(!touches(boxes, 99, 160, 40), JSON.stringify(boxes));
  });

  it("glues a domain end that OCR read as a separate overlapping word", () => {
    const boxes = boxesFor([ocrLine([["riley.m.ortiz@mail.example.", 20, 640], ["com", 582, 660]])]);
    assert.ok(covers(boxes, 20, 660), JSON.stringify(boxes));
  });

  it("covers both lines of an address that wraps after a dot, and not the words before it", () => {
    const first = ocrLine([["Please", 20, 120], ["write", 140, 220], ["to", 240, 270], ["riley.", 290, 370]], { y0: 30, y1: 60 });
    const second = ocrLine([["m.ortiz@example.com", 20, 330], ["today", 350, 440]], { y0: 80, y1: 110 });
    const boxes = boxesFor([first, second]);
    assert.ok(covers(boxes, 290, 370, 45), "riley. on the first line: " + JSON.stringify(boxes));
    assert.ok(covers(boxes, 20, 330, 95), "the rest on the second line");
    assert.ok(!touches(boxes, 20, 270, 45), "Please write to stays visible");
    assert.ok(!touches(boxes, 350, 440, 95), "today stays visible");
  });

  it("masks only the address in a sentence with periods, and nothing in plain sentences", () => {
    const plain = ocrLine([["Done.", 20, 100], ["Next", 115, 180], ["step", 195, 260], ["is", 275, 300], ["lunch.", 315, 400]]);
    assert.deepEqual(boxesFor([plain]), []);
    const sentence = ocrLine([["Done.", 20, 100], ["Write", 115, 190], ["to", 205, 235], ["avery-quinn@example.com", 250, 600], ["today.", 615, 700]]);
    const boxes = boxesFor([sentence]);
    assert.equal(boxes.length, 1);
    assert.ok(covers(boxes, 250, 600) && !touches(boxes, 20, 235) && !touches(boxes, 615, 700), JSON.stringify(boxes));
  });
});

// ---------------------------------------------------------------- pixels

const FONTS = {
  mono: "Menlo, DejaVu Sans Mono, monospace",
  sans: "Helvetica, DejaVu Sans, Arial, sans-serif",
  serif: "Times New Roman, DejaVu Serif, serif",
};
// [before, address, after]. Plus, hyphen and several dots; one plain line.
const LINES = [
  ["Email: ", "jordan.lee@example.com", ""],
  ["Contact ", "sam+receipts@example.com", " today"],
  ["Reply to ", "avery-quinn@example.com", ""],
  ["", "riley.m.ortiz@mail.example.com", ""],
  ["Done. Next step is lunch.", "", ""],
];
const FRAGMENTS = ["jordan", "lee@", "receipts", "avery", "quinn", "riley", "ortiz", "example", "mail."];
const MASK = "#ff00ff";

// Render the card three ways: as a person sees it, only the addresses inked,
// and only the other words inked. Glyph positions are identical in all three.
function cardSvg(font, size, ink) {
  const h = Math.round(size * 1.6);
  const width = Math.round(size * 0.62 * 40);
  const tspans = ([a, b, c]) =>
    [[a, ink.other], [b, ink.address], [c, ink.other]]
      .filter(([t]) => t)
      .map(([t, fill]) => `<tspan fill="${fill}">${t.replace(/&/g, "&amp;")}</tspan>`)
      .join("");
  const text = LINES.map((line, i) =>
    `<text x="20" y="${(i + 1) * h}" font-family="${font}" font-size="${size}" xml:space="preserve">${tspans(line)}</text>`,
  ).join("");
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${h * LINES.length + Math.round(size * 0.8)}"><rect width="100%" height="100%" fill="#fff"/>${text}</svg>`);
}

async function inkMask(svg) {
  const { data, info } = await sharp(svg).flatten({ background: "#ffffff" }).greyscale().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

describe("redact: split emails, exported pixels", () => {
  let tmp;
  before(async () => {
    tmp = await mkdtemp(path.join(os.tmpdir(), "td-redact-split-"));
  });
  after(async () => {
    await rm(tmp, { recursive: true, force: true });
  });

  for (const [fontKey, font] of Object.entries(FONTS)) {
    for (const size of [20, 28, 34, 44]) {
      it(`${fontKey} ${size} px: no part of any address survives, plain text stays`, async (t) => {
        const input = path.join(tmp, `${fontKey}-${size}.png`);
        const output = path.join(tmp, `${fontKey}-${size}-redacted.png`);
        await sharp(cardSvg(font, size, { other: "#111", address: "#111" })).png().toFile(input);
        const address = await inkMask(cardSvg(font, size, { other: "#fff", address: "#111" }));
        const other = await inkMask(cardSvg(font, size, { other: "#111", address: "#fff" }));

        const result = await redact({ inputPath: input, outputPath: output, color: MASK, pad: 4 });
        const { data: rgb, info } = await sharp(output).removeAlpha().raw().toBuffer({ resolveWithObject: true });
        assert.equal(info.width, address.width);

        // Every inked pixel of every address is under the mask color.
        let inked = 0;
        let exposed = 0;
        let otherInk = 0;
        let otherMasked = 0;
        const plainRowStart = Math.round(size * 1.6) * (LINES.length - 1) + Math.round(size * 0.4);
        let plainMasked = 0;
        for (let i = 0; i < address.data.length; i++) {
          const masked = rgb[i * 3] > 200 && rgb[i * 3 + 1] < 60 && rgb[i * 3 + 2] > 200;
          if (address.data[i] < 160) {
            inked++;
            if (!masked) exposed++;
          }
          if (other.data[i] < 160) {
            otherInk++;
            if (masked) {
              otherMasked++;
              if (Math.floor(i / info.width) >= plainRowStart) plainMasked++;
            }
          }
        }
        assert.ok(inked > 500, "the addresses rendered");
        assert.equal(exposed, 0, `${exposed} of ${inked} address ink pixels left unmasked; boxes ${JSON.stringify(result.boxes)}`);
        assert.equal(plainMasked, 0, "the plain sentence has no mask");
        assert.ok(otherMasked / otherInk < 0.03, `other words masked: ${otherMasked} of ${otherInk} ink pixels`);
        t.diagnostic(`address ink ${inked} px, exposed ${exposed}; other ink masked ${otherMasked} of ${otherInk}`);

        // OCR of the export finds no fragment, and still reads the plain words.
        const after = (await extractText({ inputPath: output })).text.toLowerCase();
        for (const fragment of FRAGMENTS) assert.ok(!after.includes(fragment), `"${fragment}" survives in: ${after}`);
        assert.match(after, /next step/, after);
      });
    }
  }
});
