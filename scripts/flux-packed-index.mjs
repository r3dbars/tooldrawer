// Compute a lossless FLUX transfer index offline from an explicit local snapshot.
// node scripts/flux-packed-index.mjs --snapshot <directory>
// Prints JSON only after every file verifies. Reads original files one block at a
// time, discards frames and never writes weights. Keep reports outside Git.
import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { block, digest, pack, unpack } from "../prototypes/flux-transport/codec.mjs";
import manifest from "../public/flux/manifest.json" with { type: "json" };
import { isMain, readArgs, refuse } from "./args.mjs";

// Each file is a separate concatenation of frames. Both offsets start at zero
// per file. Like the original manifest, part hashes use base64 and files use hex.
async function indexFile(snapshot, name, pin) {
  const { bytes, parts, sha256 } = pin;
  if (!Number.isSafeInteger(bytes) || bytes < 1 || !Array.isArray(parts) || parts.length !== Math.ceil(bytes / block))
    throw Error(`Invalid block layout for ${name}`);
  const split = name.endsWith(".safetensors");
  const decodedHash = createHash("sha256"), packedHash = createHash("sha256");
  const frames = [];
  let packedBytes = 0;
  const file = await open(join(snapshot, name), "r");
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size !== bytes) throw Error(`Unexpected size for ${name}`);
    const buffer = Buffer.allocUnsafe(Math.min(bytes, block));
    for (let i = 0; i < parts.length; i++) {
      const decodedOffset = i * block;
      const raw = buffer.subarray(0, Math.min(block, bytes - decodedOffset));
      for (let at = 0; at < raw.length;) {
        const { bytesRead } = await file.read(raw, at, raw.length - at);
        if (!bytesRead) throw Error(`Incomplete block ${i} of ${name}`);
        at += bytesRead;
      }
      const frame = split ? pack(raw) : raw;
      const decoded = split ? unpack(frame, raw.length, parts[i]) : raw;
      if (!raw.equals(decoded) || (!split && digest(decoded) !== parts[i]))
        throw Error(`Invalid decoded block ${i} of ${name}`);
      decodedHash.update(decoded);
      packedHash.update(frame);
      frames.push({
        offset: packedBytes, bytes: frame.length, sha256: digest(frame),
        decodedOffset, decodedBytes: raw.length, decodedSha256: parts[i],
      });
      packedBytes += frame.length;
    }
    if ((await file.read(buffer, 0, 1)).bytesRead) throw Error(`Extra bytes in ${name}`);
    if (decodedHash.digest("hex") !== sha256) throw Error(`Invalid decoded file hash for ${name}`);
  } finally {
    await file.close();
  }
  return {
    codec: split ? "split-gzip-v1" : "raw", bytes: packedBytes, sha256: packedHash.digest("hex"),
    decodedBytes: bytes, decodedSha256: sha256, frames,
  };
}

export async function packedIndex(snapshot, pins = manifest) {
  const files = {};
  for (const [name, pin] of Object.entries(pins.files)) files[name] = await indexFile(snapshot, name, pin);
  return { version: 1, revision: pins.revision, blockBytes: block, files };
}

if (isMain(import.meta)) {
  const { snapshot } = readArgs(null, import.meta, { snapshot: { type: "string" } });
  if (!snapshot) refuse("Give --snapshot an existing local snapshot directory.", import.meta);
  console.log(JSON.stringify(await packedIndex(snapshot)));
}
