import reference from "../references/depth-pop.json" with { type: "json" };

// A card casts a shadow on a tiled wall. The harder card has narrow slats
// through which the wall remains visible, and less color contrast with it.
export function depthScene({ seed, slatted }, width = 560, height = 420) {
  let state = seed;
  const random = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const cx = width * (0.42 + 0.16 * random()), cy = height * (0.46 + 0.08 * random());
  const tilt = (random() - 0.5) * 0.35;
  const pitch = 18 + Math.floor(random() * 9);
  const wall = [151, 175, 187], card = slatted ? [179, 157, 127] : [236, 122, 46];
  const inside = (x, y) => {
    const u = x - cx - tilt * (y - cy), v = y - cy + tilt * (x - cx);
    return Math.abs(u) < width * 0.24 && Math.abs(v) < height * 0.31 &&
      (!slatted || Math.abs(v) > height * 0.27 || Math.abs(u) % pitch < pitch * 0.46);
  };
  const pixels = new Uint8ClampedArray(width * height * 4);
  const mask = new Uint8Array(width * height);
  for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i++) {
    const near = inside(x, y);
    mask[i] = Number(near);
    const grout = y % 45 < 3 || (x + 45 * (Math.floor(y / 45) % 2)) % 90 < 3;
    const light = 16 * (1 - y / height) + (random() - 0.5) * 9;
    const shade = near ? 0 : (grout ? 32 : 0) + (inside(x - 13, y - 17) ? 47 : 0);
    for (let k = 0; k < 3; k++) pixels[4 * i + k] = (near ? card : wall)[k] + light - shade;
    pixels[4 * i + 3] = 255;
  }
  return { width, height, pixels, mask };
}

export function depthCases() {
  return reference.cases.map(spec => {
    const { width, height, pixels, mask } = depthScene(spec);
    const input = document.createElement("canvas");
    input.width = width;
    input.height = height;
    input.getContext("2d").putImageData(new ImageData(pixels, width, height), 0, 0);
    return { name: spec.name, seed: spec.seed, input, reference: mask };
  });
}

// Signed difference on the panel's 8-bit map. Reversed planes score below zero.
export function depthScore(mask, map) {
  if (!(map instanceof Uint8Array) || map.length !== mask.length) throw Error("Invalid depth map");
  let near = 0, far = 0, count = 0;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i]) { near += map[i]; count++; }
    else far += map[i];
  }
  if (!count || count === mask.length) throw Error("Missing depth plane");
  return { contrast: (near / count - far / (mask.length - count)) / 255 };
}
