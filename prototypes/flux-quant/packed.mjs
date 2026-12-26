// Experimental only. The caller supplies a trusted index and the pinned BF16 identity.
function layout(bits) {
  if (bits !== 4 && bits !== 8) throw Error("Expected Q4 or Q8");
  return { words: 1 + 2 * bits, lanes: 32 / bits, zero: 1 << (bits - 1) };
}

// Prepend to the body of engine.js dispatch with binding b:array<u32>.
// Read in the mm tile load or embedding lookup, without a decoded GPU buffer.
export function packedWGSL(bits) {
  const { words, lanes, zero } = layout(bits);
  return `
fn readPacked(i:u32)->f32 {
  let base = (i / 64u) * ${words}u;
  let scale = unpack2x16float(b[base])[(i / 32u) & 1u];
  let word = b[base + 1u + (i % 64u) / ${lanes}u];
  let code = (word >> ((i % ${lanes}u) * ${bits}u)) & ${2 * zero - 1}u;
  return (f32(code) - ${zero}.0) * scale;
}`;
}

// CPU reference for one aligned part, including nonzero source view offsets.
export function decodePart(bytes, bits) {
  const { words, lanes, zero } = layout(bits);
  if (!bytes.byteLength || bytes.byteLength % (4 * words)) throw Error("Partial record");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Float32Array((view.byteLength / (4 * words)) * 64);
  for (let i = 0; i < out.length; i++) {
    const base = (i >>> 6) * words * 4;
    const scale = view.getFloat16(base + ((i >>> 4) & 2), true);
    const word = view.getUint32(base + 4 + Math.floor((i % 64) / lanes) * 4, true);
    const code = (word >>> ((i % lanes) * bits)) & (zero * 2 - 1);
    out[i] = (code - zero) * scale;
  }
  return out;
}

async function sha256(bytes) {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(hash, (n) => n.toString(16).padStart(2, "0")).join("");
}

// read(offset, length) -> Promise<Uint8Array> relative to this tensor.
// Only return the GPUBuffer after every part matches. Caller owns destroy().
export async function loadPacked(device, info, expected, read) {
  const { words } = layout(info.bits);
  const count = info.rows * info.width;
  if (
    info.format !== "flux-g32-v1" ||
    ["name", "revision", "source", "start", "rows", "width", "bits"].some(
      (key) => expected[key] == null || info[key] !== expected[key],
    ) ||
    !Number.isSafeInteger(count) || count <= 0 || count % 64 || info.width % 32 ||
    info.bytes !== (count / 64) * words * 4 ||
    info.bytes > Math.min(device.limits.maxStorageBufferBindingSize, device.limits.maxBufferSize)
  ) throw Error("Invalid packed tensor");
  const buffer = device.createBuffer({
    size: info.bytes,
    usage: globalThis.GPUBufferUsage.STORAGE | globalThis.GPUBufferUsage.COPY_DST,
  });
  try {
    let offset = 0;
    for (const { bytes, sha256: pin } of info.parts) {
      if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes % (words * 4) ||
          bytes > 1 << 20 || offset + bytes > info.bytes) throw Error("Invalid part length");
      const part = await read(offset, bytes);
      if (!(part instanceof Uint8Array) || part.byteLength !== bytes || await sha256(part) !== pin)
        throw Error("Bad packed part");
      device.queue.writeBuffer(buffer, offset, part);
      offset += bytes;
    }
    if (offset !== info.bytes) throw Error("Incomplete packed tensor");
    return buffer;
  } catch (error) {
    buffer.destroy();
    throw error;
  }
}
