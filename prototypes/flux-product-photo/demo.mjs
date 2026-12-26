import { isMain } from "../../scripts/args.mjs";
import { crc32, deflateSync } from "node:zlib";
import { mkdir, writeFile } from "node:fs/promises";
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
    const light = 1 - ((x - 236) / 180) ** 2;
    const rgb = y < 139 || y > 376 ? [212, 209, 203]
      : y < 190 || y > 313 ? [232, 69, 45]
      : d < 48 && y > 220 && y < 283 && x % 24 < 14 ? [27, 61, 88] : [255, 244, 217];
    return [...rgb.map(c => c * light), alpha];
  });
  const photo = overlay(subject, frame(() => [188, 196, 207, 255]));
  const scene = frame((x, y) => {
    const shadow = 85 * Math.exp(-(((x - 280) / 123) ** 2 + ((y - 397) / 16) ** 2));
    return y < 343 ? [95 + y / 5, 163 + y / 6, 168 + y / 6, 255]
      : [242 - shadow, 215 - shadow, 177 - shadow, 255];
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
  console.log(JSON.stringify({ fixture: true, output: join(dir, "product.png"),
    width: size, height: size, upscaleEligible: supportsUpscale({
      width: size, height: size, size: png.size, type: png.type,
    }) }));
}
