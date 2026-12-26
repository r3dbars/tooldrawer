// Find parts of a cutout where a new backdrop would show through the product.
// Soft edges are normal. Faint pixels well inside the outline are not.
const EDGE = 9;      // pixels of feather allowed along the outside
const FAINT = 230;   // alpha at or below this lets at least a tenth of the backdrop through
const LIMIT = 0.01;  // share of the subject

export function seeThrough(rgba, width, height) {
  const count = width * height;
  if (rgba.length !== count * 4) throw Error("Expected RGBA pixels.");
  // Distance from the clear area that reaches the border, in 8-way steps.
  const steps = new Uint8Array(count).fill(255);
  let queue = [];
  const reach = p => {
    if (steps[p] === 255 && rgba[p * 4 + 3] === 0) {
      steps[p] = 0;
      queue.push(p);
    }
  };
  for (let x = 0; x < width; x++) { reach(x); reach(count - width + x); }
  for (let y = 0; y < height; y++) { reach(y * width); reach(y * width + width - 1); }
  for (let i = 0; i < queue.length; i++) {
    const p = queue[i], x = p % width;
    if (x) reach(p - 1);
    if (x < width - 1) reach(p + 1);
    if (p >= width) reach(p - width);
    if (p < count - width) reach(p + width);
  }
  const outside = queue.length;
  for (let step = 1; step <= EDGE; step++) {
    const next = [];
    for (const p of queue) {
      const x = p % width, y = (p - x) / width;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (x + dx < 0 || x + dx >= width || y + dy < 0 || y + dy >= height) continue;
        const q = p + dy * width + dx;
        if (steps[q] === 255) {
          steps[q] = step;
          next.push(q);
        }
      }
    }
    queue = next;
  }
  let faint = 0;
  for (let p = 0; p < count; p++) {
    const alpha = rgba[p * 4 + 3];
    // Fully clear gaps can be real, such as the hole in a mug handle.
    if (steps[p] === 255 && alpha > 0 && alpha <= FAINT) faint++;
  }
  const ratio = outside === count ? 0 : Number((faint / (count - outside)).toFixed(4));
  return { faint, ratio, check: ratio > LIMIT };
}
