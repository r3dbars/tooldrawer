// Decode an iPhone HEIC still with the OS HEVC decoder. Loaded only after a
// HEIC file is chosen and the browser's own image decoder has already failed.

import { hevcCodec, parseHevcStill, sizeAfter } from "./heif.js";

export function heicUnsupported() {
  const e = new Error("This browser cannot read HEIC photos. Open this page in Safari on iPhone or Mac, or export the photo as JPEG.");
  e.name = "HeicUnsupportedError";
  return e;
}

function makeCanvas(w, h) {
  if (typeof OffscreenCanvas === "function") {
    try {
      const c = new OffscreenCanvas(w, h);
      if (c.getContext("2d")) return c;
    } catch {}
  }
  if (typeof document !== "undefined") {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    return c;
  }
  throw Object.assign(new Error("Could not allocate image memory. Try a smaller photo."), { code: "out_of_memory" });
}

function context2d(canvas) {
  const c = canvas.getContext("2d");
  if (!c) throw Object.assign(new Error("Could not allocate image memory. Try a smaller photo."), { code: "out_of_memory" });
  return c;
}

function rotateCCW(src, deg) {
  const turns = ((deg / 90) % 4 + 4) % 4;
  if (!turns) return src;
  const swap = turns % 2;
  const w = swap ? src.height : src.width, h = swap ? src.width : src.height;
  const canvas = makeCanvas(w, h), x = context2d(canvas);
  if (turns === 1) {
    x.translate(0, h);
    x.rotate(-Math.PI / 2);
  } else if (turns === 2) {
    x.translate(w, h);
    x.rotate(Math.PI);
  } else {
    x.translate(w, 0);
    x.rotate(Math.PI / 2);
  }
  x.drawImage(src, 0, 0);
  return canvas;
}

function mirror(src, axis) {
  const canvas = makeCanvas(src.width, src.height), x = context2d(canvas);
  if (axis === 0) {
    x.translate(src.width, 0);
    x.scale(-1, 1);
  } else {
    x.translate(0, src.height);
    x.scale(1, -1);
  }
  x.drawImage(src, 0, 0);
  return canvas;
}

function applyTransforms(src, transforms) {
  let canvas = src;
  for (const t of transforms) {
    if (t.type === "irot" && t.value) canvas = rotateCCW(canvas, t.value);
    else if (t.type === "imir") canvas = mirror(canvas, t.value);
  }
  return canvas;
}

async function decodeHevcFrame(hvcC, sample, width, height) {
  if (typeof VideoDecoder !== "function" || typeof EncodedVideoChunk !== "function") throw heicUnsupported();
  const codec = hevcCodec(hvcC);
  if (!codec) throw heicUnsupported();
  const config = { codec, codedWidth: width, codedHeight: height, description: hvcC };
  try {
    await VideoDecoder.isConfigSupported?.(config);
  } catch {}
  return await new Promise((resolve, reject) => {
    let frame = null, settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      frame?.close?.();
      reject(err?.name === "HeicUnsupportedError" ? err : heicUnsupported());
    };
    let decoder;
    try {
      decoder = new VideoDecoder({
        output: (next) => {
          frame?.close?.();
          frame = next;
        },
        error: fail,
      });
      decoder.configure(config);
      decoder.decode(new EncodedVideoChunk({ type: "key", timestamp: 0, data: sample }));
    } catch (err) {
      fail(err);
      return;
    }
    decoder.flush().then(() => {
      decoder.close();
      if (settled) return;
      settled = true;
      if (!frame) fail(heicUnsupported());
      else resolve(frame);
    }, fail);
  });
}

export async function decodeHeic(bytes, { maxSide } = {}) {
  if (typeof VideoDecoder !== "function" || typeof EncodedVideoChunk !== "function") throw heicUnsupported();
  const still = parseHevcStill(bytes);
  if (!still) {
    const e = new Error("Could not open this photo. Try a JPG, PNG, WebP or HEIC photo.");
    e.name = "EncodingError";
    throw e;
  }
  const shown = sizeAfter(still.width, still.height, still.transforms);
  const scale = maxSide > 0 ? Math.min(1, maxSide / Math.max(shown.width, shown.height)) : 1;
  const encW = Math.max(1, Math.round(still.width * scale));
  const encH = Math.max(1, Math.round(still.height * scale));
  const frames = [];
  try {
    for (const tile of still.tiles) {
      frames.push({
        tile,
        frame: await decodeHevcFrame(tile.hvcC, tile.sample, tile.width, tile.height),
      });
    }
    const canvas = makeCanvas(encW, encH);
    const g = context2d(canvas);
    for (const { tile, frame } of frames) {
      g.drawImage(frame, Math.round(tile.x * scale), Math.round(tile.y * scale),
        Math.max(1, Math.round(tile.width * scale)), Math.max(1, Math.round(tile.height * scale)));
    }
    const oriented = applyTransforms(canvas, still.transforms);
    if (typeof createImageBitmap === "function") {
      try { return await createImageBitmap(oriented); }
      catch {}
    }
    return oriented;
  } finally {
    for (const { frame } of frames) frame.close?.();
  }
}
