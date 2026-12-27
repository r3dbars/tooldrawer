// Node-only stand-in for inference. A solid orange RGB PNG at the requested size.
import { crc32, deflateSync } from "node:zlib";

function uint32(value) {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value);
  return bytes;
}

function chunk(name, data) {
  const body = Buffer.concat([Buffer.from(name), data]);
  return Buffer.concat([uint32(data.length), body, uint32(crc32(body))]);
}

export function fixturePNG(width, height) {
  const row = Buffer.alloc(1 + width * 3);
  row.fill(Buffer.from([240, 120, 48]), 1);
  return new Blob([
    Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10),
    chunk("IHDR", Buffer.concat([uint32(width), uint32(height), Buffer.from([8, 2, 0, 0, 0])])),
    chunk("IDAT", deflateSync(Buffer.concat(Array(height).fill(row)))),
    chunk("IEND", Buffer.alloc(0)),
  ], { type: "image/png" });
}
