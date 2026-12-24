// 7x7 dot glyphs. Each pattern is 7 rows; bit 6 is the left column.
const P = {
  voice: [16, 20, 85, 85, 85, 20, 16],
  transcribe: [127, 0, 127, 0, 124, 0, 112],
  cutout: [85, 0, 73, 28, 73, 0, 85],
  "clean-audio": [0, 80, 32, 79, 32, 80, 0],
  upscale: [15, 3, 5, 9, 112, 112, 112],
  "add-captions": [127, 65, 65, 65, 109, 65, 127],
  "edit-video": [127, 85, 127, 0, 119, 0, 119],
  "reframe-video": [28, 119, 85, 85, 85, 119, 28],
  "find-moments": [60, 66, 66, 60, 4, 2, 1],
  "identify-speakers": [96, 96, 127, 0, 12, 12, 127],
  "remove-music": [31, 17, 17, 49, 115, 98, 6],
  drawer: [127, 65, 73, 127, 65, 73, 127],
};

export function glyph(name) {
  const rows = Object.hasOwn(P, name) ? P[name] : P.drawer;
  let d = "";
  rows.forEach((r, y) => {
    for (let x = 0; x < 7; x++) if (r & (64 >> x)) d += `<circle cx="${x + 0.5}" cy="${y + 0.5}" r=".36"/>`;
  });
  return `<svg viewBox="0 0 7 7" width="24" height="24" fill="currentColor" aria-hidden="true" focusable="false">${d}</svg>`;
}
