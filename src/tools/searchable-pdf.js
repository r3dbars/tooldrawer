// Searchable PDF's page assembly, shared by the panel and the benchmark: each scanned page
// as an image with Tesseract's words drawn over it as invisible Helvetica text.
// `lib` is pdf-lib's module. Each page is { width, height, png (bytes), words, rotation }.
export async function searchablePdf(lib, pages, signal) {
  const { PDFDocument, degrees } = lib;
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont("Helvetica");
  const supported = new Set(font.getCharacterSet());
  for (const { width, height, png, words, rotation } of pages) {
    signal?.throwIfAborted();
    const page = pdf.addPage([width, height]);
    page.setRotation(degrees(rotation));
    page.drawImage(await pdf.embedPng(png), { x: 0, y: 0, width, height });
    for (const { text, bbox: b } of words) {
      const clean = Array.from(text)
        .filter((c) => supported.has(c.codePointAt(0)))
        .join("")
        .trim();
      if (!clean) continue;
      const size = Math.min(b.y1 - b.y0, (b.x1 - b.x0) / font.widthOfTextAtSize(clean, 1));
      if (size > 0) page.drawText(clean, { x: b.x0, y: height - b.y1, font, size, opacity: 0 });
    }
  }
  return pdf.save();
}
