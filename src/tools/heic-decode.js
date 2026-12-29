// Decode an iPhone HEIC still with the OS HEVC decoder. Loaded only after a
// HEIC file is chosen and the browser's own image decoder has already failed.

import { hevcCodec, parseHevcStill, shouldDecodeHevc, sizeAfter } from "./heif.js";

const P3 = { primaries: "smpte432", transfer: "iec61966-2-1", matrix: "smpte170m", fullRange: true };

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

// Draw into the visible rectangle, so a cropped or rotated still needs one
// canvas. HEIF lists transforms in image order. Canvas composes them from
// the destination back to the source, with the last change applied first.
function layout(still, scale) {
  const length = n => Math.max(1, Math.round(n * scale));
  let w = length(still.width), h = length(still.height);
  const moves = [];
  for (const t of still.transforms) {
    if (t.type === "clap") {
      const width = length(t.width), height = length(t.height);
      const x = Math.min(w - width, Math.round(t.left * scale));
      const y = Math.min(h - height, Math.round(t.top * scale));
      moves.push([1, 0, 0, 1, -x, -y]);
      w = width;
      h = height;
    } else if (t.type === "irot") {
      if (t.value % 180) [w, h] = [h, w];
      if (t.value === 90) moves.push([0, -1, 1, 0, 0, h]);
      if (t.value === 180) moves.push([-1, 0, 0, -1, w, h]);
      if (t.value === 270) moves.push([0, 1, -1, 0, w, 0]);
    } else if (t.type === "imir") {
      // `imir` 1 swaps left and right, 0 swaps top and bottom.
      moves.push(t.value === 1 ? [-1, 0, 0, 1, w, 0] : [1, 0, 0, -1, 0, h]);
    }
  }
  const canvas = makeCanvas(w, h), g = context2d(canvas);
  for (const move of moves.reverse()) g.transform(...move);
  return { canvas, g };
}

// A photo's container can name colors its HEVC data leaves out. The data alone
// then decodes as limited-range BT.709, which shifts them. Name everything the
// container does, since a decoder takes what it is given over the HEVC data.
const PRIMARIES = { 1: "bt709", 6: "smpte170m", 9: "bt2020", 12: "smpte432" };
const TRANSFERS = { 1: "bt709", 6: "smpte170m", 13: "iec61966-2-1" };
async function colorsOf({ p3, nclx, tiles: [{ hvcC, width, height }] }) {
  let colors;
  if (p3) colors = P3;
  else if (nclx?.matrix === 6 && nclx.fullRange) {
    const primaries = PRIMARIES[nclx.primaries], transfer = TRANSFERS[nclx.transfer];
    colors = { ...(primaries && { primaries }), ...(transfer && { transfer }), matrix: "smpte170m", fullRange: true };
  }
  if (!colors) return;
  try {
    const { supported } = await VideoDecoder.isConfigSupported({
      codec: hevcCodec(hvcC), codedWidth: width, codedHeight: height, description: hvcC, colorSpace: colors });
    return supported === false ? undefined : colors;
  } catch {
    return typeof VideoDecoder.isConfigSupported === "function" ? undefined : colors;
  }
}

// Decode every tile in turn and hand each one to `draw`. Each is a complete
// picture of its own, so one decoder does them all: starting a decoder takes far
// longer than decoding a tile, and holding dozens of decoded tiles can stall it.
async function decodeTiles({ tiles }, colorSpace, draw) {
  await new Promise((resolve, reject) => {
    let drawn = 0, decoder, settled = false;
    const finish = (err) => {
      if (settled) return;
      settled = true;
      try { if (decoder?.state !== "closed") decoder?.close(); } catch {}
      if (err) reject(err);
      else resolve();
    };
    const unsupported = () => finish(heicUnsupported());
    try {
      decoder = new VideoDecoder({
        output: (frame) => {
          try {
            if (!settled) draw(frame, tiles[frame.timestamp]);
            drawn++;
          } catch (err) {
            finish(err);
          } finally {
            frame.close();
          }
        },
        error: unsupported,
      });
      let hvcC;
      tiles.forEach((tile, i) => {
        if (tile.hvcC.byteOffset !== hvcC?.byteOffset) {
          hvcC = tile.hvcC;
          decoder.configure({
            codec: hevcCodec(hvcC), codedWidth: tile.width, codedHeight: tile.height, description: hvcC,
            ...(colorSpace && { colorSpace }),
          });
        }
        decoder.decode(new EncodedVideoChunk({ type: "key", timestamp: i, data: tile.sample }));
      });
      decoder.flush().then(() => (drawn === tiles.length ? finish() : unsupported()), unsupported);
    } catch {
      unsupported();
    }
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
  const colorSpace = await colorsOf(still);
  let output;
  // Round the edges, not the sizes, so scaled tiles meet without a gap.
  const at = (n) => Math.round(n * scale);
  await decodeTiles(still, colorSpace, (frame, { x, y, width, height }) => {
    output ??= layout(still, scale);
    output.g.drawImage(frame, at(x), at(y), Math.max(1, at(x + width) - at(x)), Math.max(1, at(y + height) - at(y)));
  });
  if (typeof createImageBitmap === "function") {
    try { return await createImageBitmap(output.canvas); }
    catch {}
  }
  return output.canvas;
}

// For a picker that just failed to open `file`: the photo when it is a HEIC, or
// null when it is something else and the first failure stands.
export async function openHeic(file, options) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  return shouldDecodeHevc(bytes, file) ? decodeHeic(bytes, options) : null;
}
