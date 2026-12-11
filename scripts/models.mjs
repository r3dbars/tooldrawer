// Prepare Cloudflare static assets. The lock pins both the repository revision
// and each 4 MiB part. Only verified public model data goes into public/models.
import { createHash } from "node:crypto";
import { readFile, mkdir, writeFile, readdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { createReadStream } from "node:fs";

const lock = JSON.parse(await readFile(new URL("../src/tools/model-files.json", import.meta.url)));
const dir = "public/models";
const stride = 4 * 1024 * 1024;
const digest = data => createHash("sha256").update(data).digest("base64");
const destination = hash => join(dir, Buffer.from(hash, "base64").toString("hex") + ".bin");
const required = new Set();

async function fetchFile(model, revision, name) {
  if (process.env.TOOLDRAWER_MODEL_SOURCE) {
    return createReadStream(join(process.env.TOOLDRAWER_MODEL_SOURCE, model, name));
  }
  const url = "https://huggingface.co/onnx-community/" + model + "/resolve/" + revision + "/" + name;
  const response = await fetch(url, { signal: AbortSignal.timeout(900000) });
  if (!response.ok) throw new Error(name + " download failed with HTTP " + response.status);
  return Readable.fromWeb(response.body);
}

await mkdir(dir, { recursive: true });
for (const [model, { revision, files }] of Object.entries(lock)) {
  for (const [name, { parts, bytes }] of Object.entries(files)) {
    let complete = true;
    for (const hash of parts) {
      const file = destination(hash);
      required.add(file);
      const data = await readFile(file).catch(() => null);
      if (!data || digest(data) !== hash) complete = false;
    }
    if (complete) continue;
    if (process.argv.includes("--verify")) throw new Error("Missing or corrupt model asset for " + name);
    console.log("Preparing", model, name);
    let written = 0, cursor = 0, index = 0;
    const part = Buffer.allocUnsafe(stride);
    for await (const chunk of await fetchFile(model, revision, name)) {
      for (let offset = 0; offset < chunk.length;) {
        const count = Math.min(stride - cursor, chunk.length - offset);
        part.set(chunk.subarray(offset, offset + count), cursor);
        cursor += count;
        offset += count;
        written += count;
        if (cursor === stride || written === bytes) {
          const data = part.subarray(0, cursor);
          const hash = digest(data);
          if (hash !== parts[index++]) throw new Error("Checksum mismatch for " + name);
          await writeFile(destination(hash), data);
          cursor = 0;
        }
      }
    }
    if (written !== bytes || index !== parts.length) throw new Error("Wrong file size for " + name);
  }
}
// Never publish arbitrary files from this generated directory.
for (const entry of await readdir(dir)) {
  const file = join(dir, entry);
  if (required.has(file)) continue;
  if (!/^[a-f0-9]{64}\.bin$/.test(entry) || process.argv.includes("--verify")) throw new Error("Unexpected asset " + file);
  await unlink(file);
}
console.log("Verified", required.size, "model assets");
