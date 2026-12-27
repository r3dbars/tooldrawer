// Serialized into the private preview's image worker. One loader for the pinned
// four-bit and eight-bit packages. From private commits 03679a8bd and 6823067f,
// whose copies differed only in the record size (9 or 17 words per 64 weights).
import { loadPacked } from "../prototypes/flux-quant/packed.mjs";

export async function hex(bytes) {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(hash, n => n.toString(16).padStart(2, "0")).join("");
}

// Derive membership and format from the local engine's known text-to-image schedule.
export function expectedTensors(shapes, original, bits) {
  const expected = new Map();
  for (const [name, [shape, type, sourceFile, sourceOffset, sourceBytes]] of Object.entries(shapes)) {
    if (type !== "BF16") continue;
    const file = sourceFile.startsWith("transformer/") ? "transformer.bin"
      : /^(decoder|bn|post_quant_conv)\./.test(name) ? "vae.bin"
      : /^model\.(embed_tokens|layers\.([0-9]|1\d|2[0-6]))\./.test(name) ? "text.bin" : null;
    if (!file) continue;
    const packed = shape.length === 2 && file !== "vae.bin";
    expected.set(name, {
      name, file, sourceFile, sourceOffset, sourceBytes, revision: original.revision,
      source: original.files[sourceFile].sha256, format: packed ? "flux-g32-v1" : "BF16",
      bytes: packed ? sourceBytes / 128 * (4 + 8 * bits) : sourceBytes,
      ...(packed && { start: 0, rows: shape[0], width: shape[1], bits }),
    });
  }
  return expected;
}

export async function verifyPackage({ manifest, files }, pin, shapes, original, bits) {
  if (!(manifest instanceof Blob) || manifest.size > 16 * 1024 ** 2) throw Error("Invalid manifest");
  const raw = await manifest.arrayBuffer();
  if (await hex(raw) !== pin) throw Error("Manifest mismatch");
  const index = JSON.parse(new TextDecoder().decode(raw));
  const blobs = files instanceof Map ? Object.fromEntries(files) : files;
  const keys = "text.bin,tokenizer.json,transformer.bin,vae.bin";
  const expected = expectedTensors(shapes, original, bits);
  if (index.format !== "flux-q" + bits + "-package-v1" || index.revision !== original.revision ||
      Object.keys(index.tensors).length !== expected.size ||
      Object.keys(index.files).sort().join() !== keys || Object.keys(blobs).sort().join() !== keys)
    throw Error("Wrong package");
  for (const [file, info] of Object.entries(index.files)) {
    if (!(blobs[file] instanceof Blob) || blobs[file].size !== info.bytes) throw Error("Wrong file");
    if (file === "tokenizer.json") continue;
    let cursor = 0;
    for (const t of Object.values(index.tensors).filter(t => t.file === file).sort((a,b) => a.offset-b.offset)) {
      const spec = expected.get(t.name);
      if (!spec || (!spec.bits && t.bits !== undefined) || index.tensors[t.name] !== t || cursor !== t.offset ||
          JSON.stringify(t.shape) !== JSON.stringify(shapes[t.name][0]) ||
          Object.entries(spec).some(([key, value]) => t[key] !== value)) throw Error("Wrong tensor");
      let total = 0;
      for (const part of t.parts) {
        if (!Number.isInteger(part.bytes) || part.bytes <= 0 || part.bytes > 1048576 ||
            part.bytes % (spec.bits ? 4 + 8 * spec.bits : 2) || !/^[a-f0-9]{64}$/.test(part.sha256))
          throw Error("Invalid part");
        total += part.bytes;
      }
      if (total !== t.bytes) throw Error("Incomplete tensor");
      cursor += total;
    }
    if (cursor !== info.bytes) throw Error("Incomplete file");
  }
  const tokenizer = blobs["tokenizer.json"];
  if (await hex(await tokenizer.arrayBuffer()) !== original.files["tokenizer/tokenizer.json"].sha256)
    throw Error("Wrong tokenizer");
  return { blobs, expected, tensors: index.tensors, "tokenizer/tokenizer.json": tokenizer };
}

export async function uploadTensor(device, files, name) {
  const t = files.tensors[name], spec = files.expected.get(name);
  const read = async (offset, bytes) => {
    const start = t.offset + offset;
    return new Uint8Array(await files.blobs[t.file].slice(start, start + bytes).arrayBuffer());
  };
  if (spec.bits) return loadPacked(device, t, spec, read);
  const buffer = device.createBuffer({
    size: Math.ceil(t.bytes / 4) * 4,
    usage: globalThis.GPUBufferUsage.STORAGE | globalThis.GPUBufferUsage.COPY_DST,
  });
  try {
    let offset = 0, carry;
    for (const part of t.parts) {
      const bytes = await read(offset, part.bytes);
      if (bytes.length !== part.bytes || await hex(bytes) !== part.sha256) throw Error("Bad raw part");
      // Source block boundaries can split a GPU word between two BF16 values.
      const start = offset - (carry ? 2 : 0);
      let chunk = bytes;
      if (carry) {
        chunk = new Uint8Array(bytes.length + 2);
        chunk.set(carry);
        chunk.set(bytes, 2);
      }
      const aligned = chunk.length - chunk.length % 4;
      if (aligned) device.queue.writeBuffer(buffer, start, chunk.subarray(0, aligned));
      carry = aligned < chunk.length ? chunk.slice(aligned) : null;
      offset += bytes.length;
    }
    if (carry) device.queue.writeBuffer(buffer, offset - 2, new Uint8Array([...carry, 0, 0]));
    return buffer;
  } catch (error) {
    buffer.destroy();
    throw error;
  }
}

// The optional picture encoder sits in a folder of its own inside the model's.
// The file is named by its hash, so an older version counts as missing.
export async function readEncoder(dir, pin, digest) {
  const edit = { total: pin.bytes, stored: 0, ready: false };
  try {
    const folder = await dir.getDirectoryHandle("encoder");
    const handle = await folder.getFileHandle(pin.sha256), file = await handle.getFile();
    edit.stored = Math.min(file.size, pin.bytes);
    if (file.size !== pin.bytes) return { edit };
    for (let i = 0; i < pin.parts.length; i++) {
      const bytes = await file.slice(i * 4194304, (i + 1) * 4194304).arrayBuffer();
      if (await digest(bytes) !== pin.parts[i]) return { edit };
    }
    edit.ready = true;
    return { edit, handle, file };
  } catch {
    // An unreadable copy only matters to an edit, which asks to replace it.
    return { edit };
  }
}

// A stalled local block holds both the model lock and a writable OPFS handle.
// Keep the deadline active through body consumption, including the last block.
export async function compactBlock(url) {
  try {
    const response = await fetch(url, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(60000) });
    if (!response.ok) throw Error();
    return new Uint8Array(await response.arrayBuffer());
  } catch {
    throw Error("Download interrupted. Retry to resume.");
  }
}

// Fetch only blocks that are missing or damaged. The caller has consent.
export async function saveEncoder(dir, pin, digest, url, report) {
  const folder = await dir.getDirectoryHandle("encoder", { create: true });
  for await (const name of folder.keys())
    if (name !== pin.sha256) await folder.removeEntry(name, { recursive: true });
  const handle = await folder.getFileHandle(pin.sha256, { create: true });
  const stream = await handle.createSyncAccessHandle(), missing = [];
  try {
    if (stream.getSize() > pin.bytes) stream.truncate(pin.bytes);
    let total = 0, received = 0;
    for (let i = 0; i < pin.parts.length; i++) {
      const at = i * 4194304, view = new Uint8Array(Math.min(4194304, pin.bytes - at));
      if (stream.getSize() >= at + view.length && stream.read(view, { at }) === view.length &&
          await digest(view) === pin.parts[i]) continue;
      missing.push([i, at, view.length]);
      total += view.length;
    }
    for (const [i, at, size] of missing) {
      const bytes = await compactBlock(url + "?part=" + i);
      if (bytes.length !== size || await digest(bytes) !== pin.parts[i])
        throw Error("The model download failed verification. Retry to resume.");
      if (stream.write(bytes, { at }) !== size) throw Error("Could not save the model. Check free disk space.");
      stream.flush();
      received += size;
      report({ received, total, edit: true });
    }
  } finally {
    stream.close();
  }
  const saved = await readEncoder(dir, pin, digest);
  if (!saved.file) throw Error("Could not save the model. Check free disk space.");
  return saved;
}
