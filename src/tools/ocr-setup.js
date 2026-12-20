import { OCR, ocrMirror } from "./ocr-settings.js";
// The Tesseract set-up every OCR panel uses (local-vision.js startOCR and scanFiles, the
// extracted text in documents.js). The quality benchmark imports the same values, so a change
// here moves the measured score too (tests/tool-quality-legacy.test.mjs).
export const TESSERACT_URL = "https://cdn.jsdelivr.net/npm/" + OCR.runtime;
// Tesseract's integer "best_int" English file, pinned in the manifest and served by our mirror.
export const ocrLanguage = (file) => ocrMirror(file.sha256);
// Scope the library's IndexedDB entry to the pinned language.
export const ocrCachePath = (sha256) => "tooldrawer-ocr-" + sha256;
export const OCR_PARAMETERS = OCR.params;
// Word boxes for the tools that place or mask text, and for tables. Receipts read text only.
export const ocrBlocks = (tool, mode) =>
  tool === "redact" || tool === "searchable-pdf" || (tool === "spreadsheet" && mode !== "receipts");
// What Extract Text shows: each page's recognized text, trimmed, with a blank line between pages.
export const pageText = (data) => data.text.trim();
export const joinPages = (pages) => pages.map((p) => p.text).join("\n\n");
