// Stream a lossless trial before inference. No files are written or uploaded.
import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import { createGzip, createGunzip } from "node:zlib";
import { pipeline } from "node:stream/promises";
import { Writable } from "node:stream";
const [file, expected, ...extra] = process.argv.slice(2);
if (file === "--help") { console.log("node pack-check.mjs file expectedSHA256"); process.exit(); }
if (extra.length || !/^[a-f0-9]{64}$/.test(expected)) throw Error("Provide file and trusted SHA-256");
let bytes = 0, packed = 0, decoded = 0;
const original = createHash("sha256"), restored = createHash("sha256");
await pipeline(
  createReadStream(file).on("data", b => { bytes += b.length; original.update(b); }),
  createGzip({ level: 9 }).on("data", b => { packed += b.length; }),
  createGunzip(),
  new Writable({ write(b, _, done) { decoded += b.length; restored.update(b); done(); } })
);
if (!bytes || bytes !== decoded || original.digest("hex") !== expected || restored.digest("hex") !== expected)
  throw Error("Original or decoded bytes failed verification");
console.log(JSON.stringify({ codec: "gzip", bytes, packed, decoded, sha256: expected }));
