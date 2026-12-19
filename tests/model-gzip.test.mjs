import test from "node:test";
import assert from "node:assert/strict";
import { inventory, savings } from "../scripts/bench/gzip-assets.mjs";

test("gzip study includes the pinned browser model families once", () => {
  const files = inventory();
  assert.equal(new Set(files.map((f) => f.url)).size, files.length);
  const groups = Object.groupBy(files, (f) => f.group);
  assert.deepEqual(
    Object.keys(groups).sort(),
    [
      "Kokoro Q8",
      "Kokoro FP32",
      "Kokoro dictionary",
      "Kokoro voices and config",
      "Kitten 0.2",
      "Kitten 0.8",
      "RNNoise bundle",
      "moonshine-tiny-ONNX",
      "ormbg-ONNX",
      "whisper-tiny.en",
      "tesseract",
      "takes",
      "charts",
      "attention",
      "whiteboard",
      "grab",
      "cluster",
      "upscale",
      "realesr-general-x4v3",
      "trace",
      "migan",
      "compare",
      "fit-thread",
      "client-check",
      "handwriting",
      "translate-subtitles",
      "speaker-turns",
      "sticker",
      "blur-faces",
      "find-sound",
    ].sort(),
  );
  assert(groups["fit-thread"].some((f) => f.name.endsWith(".onnx_data")));
  for (const file of files) {
    const url = new URL(file.url);
    assert.equal(url.protocol, "https:");
    if (url.hostname === "models.tooldrawer.app" || file.sha) assert.match(file.sha, /^[a-f0-9]{64}$/);
    if (url.hostname === "huggingface.co") assert.match(url.pathname, /\/resolve\/[a-f0-9]{40}\//);
  }
});

test("incremental gzip savings exclude existing compression, unknown encodings and growth", () => {
  const asset = { bytes: 100, gzip: 72, name: "model.onnx", encoding: "identity" };
  assert.equal(savings(asset), 28);
  for (const encoding of ["br", "gzip", undefined]) assert.equal(savings({ ...asset, encoding }), 0);
  assert.equal(savings({ ...asset, name: "data.gz" }), 0);
  assert.equal(savings({ ...asset, gzip: 102 }), 0);
});
