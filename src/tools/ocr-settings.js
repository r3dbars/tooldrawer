// The Tesseract setup the OCR panels use (local-vision.js), shared with the quality benchmark
// (scripts/bench/models.mjs) so it reads text the way the panels do. Pure, no imports.
export const OCR = {
  // Under https://cdn.jsdelivr.net/npm/.
  runtime: "tesseract.js@6.0.1/dist/tesseract.esm.min.js",
  lang: "eng",
  // LSTM only, the engine the pinned "best_int" file holds.
  oem: 1,
  // Keep the spaces between words, so columns and amounts stay apart.
  params: { preserve_interword_spaces: "1" },
};
// The pinned language file's folder on the model mirror, by its SHA-256.
export const ocrMirror = (sha256) => "https://models.tooldrawer.app/v1/" + sha256;
// What recognize() returns: the text, and the word boxes when a tool needs them.
export const ocrOutput = (blocks) => ({ text: true, blocks });
