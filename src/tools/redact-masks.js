// Redact's automatic masks and its flattened export, shared by the panel and the benchmark.
import { maskedLines } from "./formats.js";

// A word or line box with 5 px of margin, as [x, y, width, height].
export const padded = (b) => [b.x0 - 5, b.y0 - 5, b.x1 - b.x0 + 10, b.y1 - b.y0 + 10];

// The suggested masks for one scanned page: every OCR line a private-text match touches.
export const autoMasks = (lines) => maskedLines(lines).map((l) => padded(l.bbox));

// The exported pixels: the page on white, then a solid block over each mask.
export function paintMasked(g, canvas, boxes) {
  g.fillStyle = "#fff";
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.drawImage(canvas, 0, 0);
  g.fillStyle = "#111";
  for (const box of boxes) g.fillRect(...box);
}
