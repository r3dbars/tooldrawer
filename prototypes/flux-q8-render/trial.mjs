// Self-contained helpers, also serialized into a classic worker.
export function packQ8(bytes) {
  if (!bytes.byteLength || bytes.byteLength % 128) throw Error("Incomplete BF16 record");
  const source = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Uint8Array(bytes.byteLength / 128 * 68);
  const dest = new DataView(out.buffer);
  const row = new Float32Array(32), bits = new Uint32Array(row.buffer);
  for (let start = 0; start < bytes.byteLength; start += 64) {
    const base = Math.floor(start / 128) * 68, half = (start / 64) % 2;
    let peak = 0;
    for (let i = 0; i < 32; i++) {
      bits[i] = source.getUint16(start + 2 * i, true) << 16;
      peak = Math.max(peak, Math.abs(row[i]));
    }
    dest.setFloat16(base + half * 2, Math.fround(peak / 127), true);
    const scale = dest.getFloat16(base + half * 2, true);
    if (!Number.isFinite(scale) || (peak && !scale)) throw Error("Invalid group scale");
    for (let i = 0; i < 32; i++) {
      const x = Math.fround(row[i] / (scale || 1));
      const lo = Math.floor(x);
      const q = x - lo === 0.5 ? lo + (lo & 1) : Math.round(x);
      out[base + 4 + half * 32 + i] = 128 + Math.max(-127, Math.min(127, q));
    }
  }
  return out;
}

export async function uploadQ8(file, offset, size, buffer, queue, pack) {
  if (!size || size % 128 || buffer.size !== size / 128 * 68) throw Error("Invalid matrix");
  for (let pos = 0; pos < size; pos += 1048576) {
    const length = Math.min(size - pos, 1048576);
    const bytes = await file.slice(offset + pos, offset + pos + length).arrayBuffer();
    if (bytes.byteLength !== length) throw Error("Short matrix");
    queue.writeBuffer(buffer, pos / 128 * 68, pack(new Uint8Array(bytes)));
  }
}

export async function verify(files, pins, digest) {
  for (const [name, pin] of Object.entries(pins)) {
    const file = files[name], block = 4194304;
    if (!(file instanceof Blob) || file.size !== pin.bytes ||
        pin.parts.length !== Math.ceil(file.size / block)) throw Error("Wrong snapshot");
    for (let i = 0; i < pin.parts.length; i++) {
      const bytes = await file.slice(i * block, (i + 1) * block).arrayBuffer();
      if (await digest(bytes) !== pin.parts[i]) throw Error("Bad snapshot block");
    }
  }
}

export function packedBody(body, reader) {
  const tile = /let bi=\(col\*R\+t\)\/2u\+pair;[^]*?tb\[dest\+17u\]=bitcast<vec4f>\(bits&vec4u\(0xffff0000u\)\);/;
  const rewritten = body.replace(tile, `
    let bi=col*R+t+pair*2u;
    let dest=pair*34u+id/8u;
    tb[dest]=readFour(bi);
    tb[dest+17u]=readFour(bi+1u);`)
    .replace("bf(b[ix/2u],ix)", "readPacked(ix)")
    .replace("bf(b[(j)/2u],j)", "readPacked(j)");
  if (rewritten === body || /\bb\[/.test(rewritten)) throw Error("Unknown packed read");
  const four = `fn readFour(i:u32)->vec4f {
    return vec4f(readPacked(i),readPacked(i+R),readPacked(i+2u*R),readPacked(i+3u*R));
  }`;
  return reader + (rewritten.includes("readFour(") ? four : "") + rewritten;
}

export async function runPair(job, render, report) {
  const { prompt, seed, width = 512, height = 512 } = job;
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff ||
      typeof prompt !== "string" || !prompt.trim()) throw Error("Invalid trial");
  for (const mode of ["bf16", "repeat", "q8"]) {
    const start = performance.now();
    const result = await render({ prompt, seed, width, height, mode });
    if (!result.blob?.size || result.blob.type !== "image/png" ||
        result.width !== width || result.height !== height) throw Error("Invalid result");
    report({ ...result, mode, seed, ms: performance.now() - start });
  }
}
