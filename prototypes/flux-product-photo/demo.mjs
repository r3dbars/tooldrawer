import { isMain } from "../../scripts/args.mjs";
import { crc32, deflateSync } from "node:zlib";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { compose, size, overlay, supportsUpscale } from "./compose.mjs";

function frame(pixel) {
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) data.set(pixel(x, y), 4 * (y * size + x));
  return { width: size, height: size, data };
}

// A cylindrical red tin with a cream stripe and blue printed bars.
export function fixture() {
  const subject = frame((x, y) => {
    const d = Math.abs(x - 256);
    const edge = Math.hypot(d, Math.max(0, 130 - y, y - 380) * 5);
    const alpha = 255 * (89 - edge);
    // Curve the printed band around the can. Leave its four marks fully opaque.
    const curve = Math.sqrt(Math.max(0, 1 - (d / 89) ** 2));
    const row = y - 17 * curve;
    const lid = Math.hypot(d / 89, (y - 130) / 17);
    const gloss = Math.exp(-(((x - 210) / 14) ** 2));
    const light = .55 + .45 * curve - (x - 256) / 450;
    const metal = lid <= 1 || row < 126 || row > 370;
    const rgb = metal ? [212, 209, 203]
      : row < 174 || row > 297 ? [232, 69, 45]
      : d < 48 && row > 204 && row < 267 && (x - 208) % 24 < 14 ? [27, 61, 88] : [255, 244, 217];
    const shine = lid <= 1 ? (lid > .91 ? 48 : lid > .82 ? -45 : 0)
      : metal ? 52 * gloss + 40 * Math.cos(row * 1.4) : 18 * gloss;
    return [...rgb.map(c => c * light + shine), alpha];
  });
  const photo = overlay(subject, frame((x, y) => {
    const shade = (x + y - 512) / 18;
    return [188 - shade, 196 - shade, 207 - shade, 255];
  }));
  const scene = frame((x, y) => {
    const shadow = 85 * Math.exp(-(((x - 280) / 123) ** 2 + ((y - 397) / 16) ** 2));
    const contact = 65 * Math.exp(-(((x - 256) / 79) ** 2 + ((y - 394) / 6) ** 2));
    const shade = shadow + contact + x / 20;
    const glow = y / 6 - x / 15;
    return y < 343 ? [95 + glow, 163 + glow, 168 + glow, 255]
      : [242 - shade, 215 - shade, 177 - shade, 255];
  });
  return { photo, subject, scene };
}

function uint(n) {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(n);
  return bytes;
}

function chunk(name, bytes) {
  const body = Buffer.concat([Buffer.from(name), bytes]);
  return Buffer.concat([uint(bytes.length), body, uint(crc32(body))]);
}

export function encode({ width, height, data }) {
  const stride = width * 4;
  const rows = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++)
    rows.set(data.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  return new Blob([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", Buffer.concat([uint(width), uint(height), Buffer.from([8, 6, 0, 0, 0])])),
    chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0)),
  ], { type: "image/png" });
}

if (isMain(import.meta)) {
  const dir = process.argv[2];
  if (!dir) throw Error("Pass a new output directory.");
  const { photo, subject, scene } = fixture();
  let reference;
  const { png } = await compose({ photo, setting: "Teal wall and sand table" }, {
    encode, cutout: () => subject, generate(request) {
      reference = request.reference;
      return scene;
    },
  });
  await mkdir(dir);
  for (const [name, blob] of Object.entries({
    photo: encode(photo), subject: encode(subject), reference, scene: encode(scene), product: png,
  })) await writeFile(join(dir, name + ".png"), new Uint8Array(await blob.arrayBuffer()), { flag: "wx" });
  // Embed the files read back from disk so the review travels as one offline file.
  const review = join(dir, "index.html");
  let html = await readFile(new URL("./review.html", import.meta.url), "utf8");
  for (const name of ["photo.png", "product.png"]) {
    const data = await readFile(join(dir, name), "base64");
    html = html.replaceAll(`="${name}"`, `="data:image/png;base64,${data}"`);
  }
  await writeFile(review, html, { flag: "wx" });
  console.log(JSON.stringify({ fixture: true, review, output: join(dir, "product.png"),
    width: size, height: size, upscaleEligible: supportsUpscale({
      width: size, height: size, size: png.size, type: png.type,
    }) }));
}
