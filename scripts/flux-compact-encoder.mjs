// Build the private Q4/Q8 reference encoder from the existing local Hub cache.
// node scripts/flux-compact-encoder.mjs [--verify]
// Set TOOLDRAWER_FLUX_ENCODER to override the lab artifacts directory.
// --verify checks the saved package without needing the original model.
// Neither mode downloads files or changes an existing package.
import { createHash } from "node:crypto";
import { existsSync, openAsBlob } from "node:fs";
import { lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import original from "../public/flux/manifest.json" with { type: "json" };
import { isMain, readArgs } from "./args.mjs";
import { hex } from "./flux-compact-loader.mjs";
import { cachedPart, modelPart, readPart } from "./flux-delivery.mjs";

export const encoderPack = Object.freeze({
  pin: "19f3421dd04dfe290c2c98666c267dce63a304dd5d6c4104289da7d078f03616",
  bytes: 68851712,
  artifacts: process.env.TOOLDRAWER_FLUX_ENCODER || join(homedir(), "tooldrawer-lab/flux/runs/compact26/encoder/artifacts"),
});

// These two functions travel together with the compact loader's hex() in the
// private worker. Only the reference path needs them. bn.* stays in vae.bin.
export function expectedEncoder(shapes, original) {
  const expected = new Map();
  for (const [name, [shape, type, sourceFile, sourceOffset, sourceBytes]] of Object.entries(shapes)) {
    if (!/^(encoder|quant_conv)\./.test(name)) continue;
    const pin = original.files[sourceFile];
    if (type !== "BF16" || sourceFile !== "vae/diffusion_pytorch_model.safetensors" || !pin ||
        !Number.isSafeInteger(sourceOffset) || sourceOffset < 0 || sourceOffset + sourceBytes > pin.bytes ||
        !shape.length || shape.some(n => !Number.isSafeInteger(n) || n < 1) ||
        shape.reduce((size, n) => size * n, 2) !== sourceBytes) throw Error("Invalid encoder source");
    expected.set(name, {
      name, file: "encoder.bin", format: "BF16", revision: original.revision,
      source: pin.sha256, sourceFile, sourceOffset, sourceBytes, bytes: sourceBytes,
    });
  }
  return expected;
}

// Validate the pinned layout before GPU allocation. The relay and browser check
// file blocks on transfer. uploadTensor checks each BF16 part at use time.
export async function verifyEncoder({ manifest, file }, pin, shapes, original) {
  if (!(manifest instanceof Blob) || manifest.size > 1024 ** 2) throw Error("Invalid encoder manifest");
  const raw = await manifest.arrayBuffer();
  if (await hex(raw) !== pin) throw Error("Encoder manifest mismatch");
  const index = JSON.parse(new TextDecoder().decode(raw));
  const expected = expectedEncoder(shapes, original);
  const info = index.files["encoder.bin"];
  const hash = value => /^[a-f0-9]{64}$/.test(value);
  if (index.format !== "flux-encoder-package-v1" || index.revision !== original.revision ||
      !expected.size || Object.keys(index.tensors).length !== expected.size ||
      Object.keys(index.files).length !== 1 || !info || !(file instanceof Blob) || file.size !== info.bytes ||
      !hash(info.sha256) || info.parts.length !== Math.ceil(info.bytes / 4194304) ||
      info.parts.some(part => !/^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/.test(part)))
    throw Error("Wrong encoder package");
  let cursor = 0;
  for (const spec of [...expected.values()].sort((a, b) => a.sourceOffset - b.sourceOffset)) {
    const t = index.tensors[spec.name];
    if (!t || t.offset !== cursor || t.bits !== undefined || !hash(t.sha256) ||
        JSON.stringify(t.shape) !== JSON.stringify(shapes[spec.name][0]) ||
        Object.entries(spec).some(([key, value]) => t[key] !== value)) throw Error("Wrong encoder tensor");
    for (const part of t.parts) {
      if (!Number.isInteger(part.bytes) || part.bytes <= 0 || part.bytes > 1048576 ||
          part.bytes % 2 || !hash(part.sha256)) throw Error("Invalid encoder part");
      cursor += part.bytes;
    }
    if (cursor !== t.offset + t.bytes) throw Error("Incomplete encoder tensor");
  }
  if (cursor !== file.size) throw Error("Incomplete encoder file");
  return { expected, tensors: index.tensors };
}

const digest = (data, encoding = "hex") => createHash("sha256").update(data).digest(encoding);
const shapesURL = new URL("../public/flux/shapes.json", import.meta.url);

// Relay startup checks the index and file size only. Missing files propagate
// ENOENT so the caller can still offer both text-only packages.
export async function openEncoder(directory = encoderPack.artifacts) {
  const manifest = join(directory, "manifest.json"), path = join(directory, "encoder.bin");
  const stat = await lstat(manifest);
  if (!stat.isFile() || stat.size > 1024 ** 2) throw Error("Invalid encoder manifest");
  const raw = await readFile(manifest);
  if (digest(raw) !== encoderPack.pin) throw Error("Encoder manifest mismatch");
  const pin = JSON.parse(raw).files["encoder.bin"];
  const file = await lstat(path);
  if (!file.isFile() || file.size !== pin.bytes || pin.bytes !== encoderPack.bytes) throw Error("Invalid encoder size");
  return { raw, path, pin };
}

// Keep only the encoder and one source block in memory. Source offsets are
// byte offsets in the original safetensors file, including its header.
export async function packEncoder(shapesRaw, stock, read = cachedPart) {
  const shapes = JSON.parse(shapesRaw);
  const specs = [...expectedEncoder(shapes, stock).values()].sort((a, b) => a.sourceOffset - b.sourceOffset);
  if (!specs.length) throw Error("Missing encoder tensors");
  const source = specs[0].sourceFile, pin = stock.files[source], hash = createHash("sha256");
  let size = 0;
  for (const spec of specs) {
    spec.shape = shapes[spec.name][0];
    spec.offset = size;
    size += spec.bytes;
  }
  const data = Buffer.alloc(size);
  for (let i = 0; i < pin.parts.length; i++) {
    const part = modelPart("/flux/files/" + source + "?part=" + i, stock.files);
    const block = await read(pin, part);
    hash.update(block);
    for (const t of specs) {
      const start = Math.max(part.start, t.sourceOffset);
      const end = Math.min(part.start + part.size, t.sourceOffset + t.bytes);
      if (start < end) block.copy(data, t.offset + start - t.sourceOffset, start - part.start, end - part.start);
    }
  }
  if (hash.digest("hex") !== pin.sha256) throw Error("Wrong original VAE");

  function chunks(bytes, step, encode) {
    return Array.from({ length: Math.ceil(bytes.length / step) }, (_, i) =>
      encode(bytes.subarray(i * step, (i + 1) * step)));
  }
  const tensors = {};
  for (const t of specs) {
    const bytes = data.subarray(t.offset, t.offset + t.bytes);
    tensors[t.name] = { ...t, sha256: digest(bytes),
      parts: chunks(bytes, 1048576, part => ({ bytes: part.length, sha256: digest(part) })) };
  }
  const files = { "encoder.bin": {
    bytes: size, sha256: digest(data), parts: chunks(data, 4194304, part => digest(part, "base64")),
  } };
  const index = { format: "flux-encoder-package-v1", revision: stock.revision, shapesSha256: digest(shapesRaw), files, tensors };
  return { raw: Buffer.from(JSON.stringify(index) + "\n"), data };
}

export async function checkEncoder(directory = encoderPack.artifacts) {
  const { raw, path, pin } = await openEncoder(directory);
  const shapes = await readFile(shapesURL);
  if (digest(shapes) !== JSON.parse(raw).shapesSha256) throw Error("Wrong encoder shapes");
  const file = await openAsBlob(path);
  await verifyEncoder({ manifest: new Blob([raw]), file }, encoderPack.pin, JSON.parse(shapes), original);
  const hash = createHash("sha256");
  for (let i = 0; i < pin.parts.length; i++) {
    const part = modelPart("/flux/files/encoder/encoder.bin?part=" + i, { "encoder/encoder.bin": pin });
    hash.update(await readPart(path, pin, part));
  }
  if (hash.digest("hex") !== pin.sha256) throw Error("Encoder file mismatch");
  return pin;
}

async function build(directory) {
  const { raw, data } = await packEncoder(await readFile(shapesURL), original);
  if (digest(raw) !== encoderPack.pin) throw Error("Built encoder does not match its pin");
  await mkdir(dirname(directory), { recursive: true });
  const temp = await mkdtemp(join(dirname(directory), ".encoder-"));
  try {
    await writeFile(join(temp, "encoder.bin"), data);
    await writeFile(join(temp, "manifest.json"), raw);
    const pin = await checkEncoder(temp);
    await rename(temp, directory);
    return pin;
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

if (isMain(import.meta)) {
  const { verify } = readArgs(null, import.meta, { verify: { type: "boolean" } });
  const file = verify || existsSync(encoderPack.artifacts) ? await checkEncoder() : await build(encoderPack.artifacts);
  console.log(JSON.stringify({ ...encoderPack, sha256: file.sha256 }));
}
