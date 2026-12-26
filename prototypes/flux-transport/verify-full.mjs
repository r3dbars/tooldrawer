// Verify the complete pinned snapshot without writing model data or using the network.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import manifest from "../../public/flux/manifest.json" with { type: "json" };
import { block, digest, pack, unpack } from "./codec.mjs";

const root = join(homedir(), ".cache/huggingface/hub/models--black-forest-labs--FLUX.2-klein-4B/snapshots", manifest.revision);
const files = [];
for (const [name, { bytes, parts, sha256 }] of Object.entries(manifest.files)) {
  const fd = openSync(join(root, name), "r");
  try {
    assert.equal(fstatSync(fd).size, bytes);
    assert.equal(parts.length, Math.ceil(bytes / block));
    const hash = createHash("sha256");
    const split = name.endsWith(".safetensors");
    let encoded = 0;
    for (let i = 0; i < parts.length; i++) {
      const size = Math.min(block, bytes - i * block);
      const raw = Buffer.allocUnsafe(size);
      assert.equal(readSync(fd, raw, 0, size, i * block), size);
      const frame = split ? pack(raw) : raw;
      const decoded = split ? unpack(frame, size, parts[i]) : frame;
      if (!split) assert.equal(digest(decoded), parts[i]);
      assert(raw.equals(decoded));
      hash.update(decoded);
      encoded += frame.length;
    }
    assert.equal(hash.digest("hex"), sha256);
    files.push({ name, bytes, encoded, blocks: parts.length, sha256 });
  } finally {
    closeSync(fd);
  }
}
const sum = key => files.reduce((n, file) => n + file[key], 0);
console.log(JSON.stringify({ revision: manifest.revision, node: process.version, files,
  bytes: sum("bytes"), encoded: sum("encoded"), blocks: sum("blocks") }, null, 2));
