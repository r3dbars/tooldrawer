import { psnr } from "../../scripts/bench/quality.mjs";

// Simple competing repair. Apply the 3×3 median everywhere except the border.
export function median({ width, height, rgba }) {
  const result = new Uint8Array(rgba);
  const window = new Uint8Array(9);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      for (let channel = 0; channel < 3; channel++) {
        const i = 4 * (y * width + x) + channel;
        let n = 0;
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) window[n++] = rgba[i + 4 * (dy * width + dx)];
        result[i] = window.sort()[4];
      }
    }
  }
  return result;
}

// Count a repair only if it actually reduced RGB error. Report collateral
// edits separately so a global blur can't win by lowering average error.
export function score({ width, height, rgba }, { damaged, mask }, output) {
  if (mask.length !== width * height || damaged.length !== rgba.length ||
      output.length !== rgba.length || rgba.length !== 4 * mask.length) throw Error("Mismatched scan sizes.");
  const dust = { pixels: 0, improved: 0 }, scratches = { pixels: 0, improved: 0 };
  let error = 0, collateral = 0, worsened = 0;
  for (let p = 0; p < mask.length; p++) {
    let before = 0, after = 0;
    for (let c = 0; c < 3; c++) {
      const i = 4 * p + c;
      before += Math.abs(damaged[i] - rgba[i]);
      after += Math.abs(output[i] - rgba[i]);
    }
    if (!mask[p] || !before) {
      if (after) collateral++;
      continue;
    }
    const group = mask[p] === 1 ? dust : scratches;
    group.pixels++;
    if (after < before) group.improved++;
    if (after > before) worsened++;
    error += after;
  }
  const affected = dust.pixels + scratches.pixels;
  return {
    lumaDb: psnr(rgba, output, width, height),
    damageMae: affected ? error / (3 * affected) : 0,
    dust, scratches, worsened, collateral, intact: mask.length - affected,
  };
}
