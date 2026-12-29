// Lettering, logos and drawings on one flat color. The model is trained on
// photos and can leave a letter half faded or a smudge between two of them.
// Here the backdrop's color says exactly what is ink and what is page.
// Shared with the CLI (scripts/sync-cli-shared.mjs) and serialized into the
// cutout workers with toString(): self-contained, no imports.
//
// px is RGBA with the picture's color still in its clear pixels. Returns true
// when it decided the picture, and leaves every pixel alone otherwise: a photo,
// a soft shadow, or a pale thing on a pale page.
export function solidArtwork(px, width, height) {
  const n = width * height, r = px[0], g = px[1], b = px[2];
  if (width < 16 || height < 16) return false;
  const far = p => Math.max(Math.abs(px[p * 4] - r), Math.abs(px[p * 4 + 1] - g), Math.abs(px[p * 4 + 2] - b));
  // The whole outline is that one color, and the model called it backdrop.
  let rim = 0, wrong = 0;
  const check = p => { rim++; if (far(p) > 3 || px[p * 4 + 3] > 127) wrong++; };
  for (let x = 0; x < width; x++) { check(x); check(n - width + x); }
  for (let y = 1; y < height - 1; y++) { check(y * width); check(y * width + width - 1); }
  if (wrong > rim / 200) return false;

  const PAGE = 16, INK = 64;
  const away = new Uint8Array(n), page = new Uint8Array(n), queue = new Int32Array(n);
  let ink = 0;
  for (let p = 0; p < n; p++) if ((away[p] = far(p)) > INK) ink++;
  if (ink < 16) return false;
  // Everything the outline reaches without crossing ink is page.
  let end = 0;
  const reach = p => { if (!page[p] && away[p] <= INK) { page[p] = 1; queue[end++] = p; } };
  for (let x = 0; x < width; x++) { reach(x); reach(n - width + x); }
  for (let y = 0; y < n; y += width) { reach(y); reach(y + width - 1); }
  for (let k = 0; k < end; k++) {
    const p = queue[k], x = p % width;
    if (x) reach(p - 1);
    if (x < width - 1) reach(p + 1);
    if (p >= width) reach(p - width);
    if (p < n - width) reach(p + width);
  }
  const nearInk = p => {
    const x = p % width, y = (p - x) / width;
    for (let v = Math.max(0, y - 3); v <= Math.min(height - 1, y + 3); v++)
      for (let u = Math.max(0, x - 3); u <= Math.min(width - 1, x + 3); u++) if (away[v * width + u] > INK) return true;
    return false;
  };
  // A page has no soft shades, and the model saw no pale subject on it.
  let shade = 0, pale = 0;
  for (let k = 0; k < end; k++) {
    const p = queue[k], shaded = away[p] > PAGE, kept = px[p * 4 + 3] > 127;
    if ((shaded || kept) && !nearInk(p)) { if (shaded) shade++; if (kept) pale++; }
  }
  if (shade > ink / 50 || pale > ink / 20) return false;

  // Each drawn shape is solid if the model kept any fair part of it. Shapes it
  // left out stay out. 2 marks a solid one.
  const solid = new Uint8Array(n);
  let some = false;
  for (let s = 0; s < n; s++) {
    if (page[s] || solid[s]) continue;
    let tail = 0, sum = 0;
    const add = p => { if (!page[p] && !solid[p]) { solid[p] = 1; queue[tail++] = p; } };
    add(s);
    for (let k = 0; k < tail; k++) {
      const p = queue[k], x = p % width;
      sum += px[p * 4 + 3];
      if (x) add(p - 1);
      if (x < width - 1) add(p + 1);
      if (p >= width) add(p - width);
      if (p < n - width) add(p + width);
    }
    if (sum < 32 * tail) continue;
    some = true;
    for (let k = 0; k < tail; k++) solid[queue[k]] = 2;
  }
  if (!some) return false;
  // Page shut in by ink, such as the middle of an O: clear or solid, whichever
  // the model mostly said.
  const specks = [];
  for (let s = 0; s < n; s++) {
    if (solid[s] !== 2 || away[s] > PAGE || page[s]) continue;
    let tail = 0, sum = 0;
    const add = p => { if (solid[p] === 2 && !page[p] && away[p] <= PAGE) { page[p] = 2; queue[tail++] = p; } };
    add(s);
    for (let k = 0; k < tail; k++) {
      const p = queue[k], x = p % width;
      sum += px[p * 4 + 3];
      if (x) add(p - 1);
      if (x < width - 1) add(p + 1);
      if (p >= width) add(p - width);
      if (p < n - width) add(p + width);
    }
    if (sum < 128 * tail) for (let k = 0; k < tail; k++) solid[queue[k]] = 3;
    else if (tail < 5) specks.push(queue.slice(0, tail));
  }
  // A few such pixels right beside open page are noise from saving, not a drawn dot.
  for (const speck of specks) {
    const beside = speck.some(p => {
      const x = p % width, y = (p - x) / width;
      for (let v = Math.max(0, y - 2); v <= Math.min(height - 1, y + 2); v++)
        for (let u = Math.max(0, x - 2); u <= Math.min(width - 1, x + 2); u++) {
          const q = v * width + u;
          if (solid[q] === 3 || (page[q] === 1 && away[q] <= PAGE)) return true;
        }
      return false;
    });
    if (beside) for (const p of speck) solid[p] = 3;
  }
  // 3 is a hole. Its rim is page side too, like the rim outside.
  for (let p = 0; p < n; p++) {
    if (solid[p] !== 2 || away[p] <= PAGE || away[p] > INK) continue;
    const x = p % width, y = (p - x) / width;
    for (let v = Math.max(0, y - 2); v <= Math.min(height - 1, y + 2); v++)
      for (let u = Math.max(0, x - 2); u <= Math.min(width - 1, x + 2); u++) if (solid[v * width + u] === 3) page[p] = 1;
  }
  const open = p => solid[p] === 3 || (page[p] === 1 && away[p] <= PAGE);
  // The neighbor most like the page (way -1) or most like ink (way 1), if it is plainly more so.
  const step = (p, way) => {
    const x = p % width, y = (p - x) / width;
    let best = p;
    for (let v = Math.max(0, y - 1); v <= Math.min(height - 1, y + 1); v++)
      for (let u = Math.max(0, x - 1); u <= Math.min(width - 1, x + 1); u++)
        if ((away[v * width + u] - away[best]) * way > 0) best = v * width + u;
    // Close to the page's color, saving as a JPEG can blur that step.
    return Math.abs(away[best] - away[p]) > (way < 0 && away[p] <= INK ? 2 : 8) ? best : p;
  };
  const next = new Uint8Array(n);
  queue.fill(-1);
  for (let p = 0; p < n; p++) {
    if (open(p)) continue;
    // Along a smoothed outline the color runs from page to ink in a few steps.
    // Walk out to the page and in to the ink; how far along it is, is its alpha.
    let out = p, full = p;
    for (let k = 0; k < 3 && !open(out); k++) out = step(out, -1);
    if (open(out)) for (let k = 0; k < 3; k++) full = step(full, 1);
    const x = p % width, y = (p - x) / width;
    // A pale pixel on the page's side is never ink itself, so measure it
    // against the strongest ink beside it.
    if (page[p] === 1) {
      for (let v = Math.max(0, y - 2); v <= Math.min(height - 1, y + 2); v++)
        for (let u = Math.max(0, x - 2); u <= Math.min(width - 1, x + 2); u++)
          if (away[v * width + u] > away[full]) full = v * width + u;
      // Nothing but faint color around it: noise on the page, so clear.
      if (away[full] <= 2 * PAGE) continue;
    }
    if (solid[full] !== 2) { next[p] = px[p * 4 + 3]; continue; }
    next[p] = full === p ? 255 : Math.max(1, Math.round((255 * away[p]) / away[full]));
    queue[p] = full;
  }
  for (let p = 0; p < n; p++) {
    const i = p * 4, a = next[p];
    // A mixed pixel carries some page. Give it the ink's color.
    if (queue[p] >= 0 && a < 255) px.copyWithin(i, queue[p] * 4, queue[p] * 4 + 3);
    px[i + 3] = a;
  }
  return true;
}
