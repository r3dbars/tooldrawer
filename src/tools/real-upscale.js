import models from "./upscale-model.json" with { type: "json" };

// Real-ESRGAN general v3, 4× RGB. The website, chat panels and CLI share this
// pin and the tiling below (scripts/sync-cli-shared.mjs copies both files).
export const UPSCALE_SCALE = 4;
const pin = models["realesr-general-x4v3-onnx"];
const file = "realesr-general-x4v3.onnx";
const { bytes, sha256 } = pin.files[file];
export const webUpscaler = {
  repo: pin.repo,
  url: `https://huggingface.co/${pin.repo}/resolve/${pin.revision}/${file}`,
  // The copy on our server. Its gzip twin has .gz added.
  object: `https://models.tooldrawer.app/v1/${sha256}.bin`,
  bytes,
  integrity: "sha256-" + btoa(String.fromCharCode(...sha256.match(/../g).map(hex => parseInt(hex, 16)))),
  runtimeBytes: 11905541,
};

// Cut one side of a photo into tiles of equal length. The network sees 34 px
// around each pixel, so neighbors share that much on both sides and each keeps
// only its own middle. Outer tiles end at the photo's edge, as one pass over the
// whole photo would. Equal lengths mean the runtime
// prepares for one tile size.
export function tilePlan(size, largest, halo = 34) {
  if (size <= largest) return { length: size, tiles: [{ start: 0, from: 0, to: size }] };
  const count = Math.ceil((size - 2 * halo) / (largest - 2 * halo));
  const length = Math.ceil((size + 2 * halo * (count - 1)) / count), tiles = [];
  for (let i = 0, from = 0; i < count; i++) {
    const start = Math.min(i * (length - 2 * halo), size - length), to = i === count - 1 ? size : start + length - halo;
    tiles.push({ start, from, to });
    from = to;
  }
  return { length, tiles };
}

// Runs in the CPU worker (compact-worker.js), which passes tilePlan in as `plan`.
// Larger tiles compute less of the shared 34 px twice, but report progress less often.
export async function realUpscale({ width, height, rgb }, ort, session, progress, plan) {
  const across = plan(width, 388), down = plan(height, 388), w = across.length, h = down.length, n = w * h;
  const out = new Uint8ClampedArray(width * height * 48), total = across.tiles.length * down.tiles.length;
  let done = 0;
  for (const y of down.tiles) {
    for (const x of across.tiles) {
      progress(++done, total);
      const input = new Float32Array(n * 3);
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
        const src = ((y.start + j) * width + x.start + i) * 4;
        for (let c = 0; c < 3; c++) input[c * n + j * w + i] = rgb[src + c] / 255;
      }
      const tensor = new ort.Tensor("float32", input, [1, 3, h, w]);
      let outputs;
      try {
        outputs = await session.run({ [session.inputNames[0]]: tensor });
        const data = outputs[session.outputNames[0]].data;
        if (data.length !== 48 * n) throw Error("Unexpected image dimensions.");
        for (let j = 4 * y.from; j < 4 * y.to; j++) {
          let dst = (j * 4 * width + 4 * x.from) * 3, src = (j - 4 * y.start) * 4 * w + 4 * (x.from - x.start);
          for (const end = src + 4 * (x.to - x.from); src < end; src++)
            for (let c = 0; c < 3; c++) out[dst++] = data[src + c * 16 * n] * 255;
        }
      } finally {
        tensor.dispose?.();
        outputs?.[session.outputNames[0]]?.dispose?.();
      }
    }
  }
  return out;
}
