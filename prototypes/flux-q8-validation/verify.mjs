// Standalone synthetic conformance check for flux-g32-v1. No model or cache access.
import { decodePart, packedWGSL } from "../flux-quant/packed.mjs";

// Derive the value from the binary16 definition, independently of getFloat16,
// unpack2x16float and the word shifts used by the decoders.
function scale(bits) {
  const exponent = Math.floor(bits / 1024);
  const fraction = bits % 1024;
  return exponent ? (1024 + fraction) * 2 ** (exponent - 25) : fraction * 2 ** -24;
}

const batch = 512;
const count = batch * 256;

function* vectors() {
  for (let start = 0; start < 0x7c00; start += batch) {
    // Deliberately unaligned view with unrelated bytes at both ends.
    const bytes = new Uint8Array(new ArrayBuffer(batch * 4 * 68 + 8), 3, batch * 4 * 68);
    const expected = new Float32Array(count);
    let record = 0;
    for (let pair = 0; pair < batch / 2; pair++) {
      for (let block = 0; block < 8; block++) {
        for (let half = 0; half < 2; half++) {
          // Each scale occurs in both header positions, paired with a distant scale.
          const bits = start + pair + (half ^ (block % 2)) * batch / 2;
          bytes[record * 68 + half * 2] = bits % 256;
          bytes[record * 68 + half * 2 + 1] = Math.floor(bits / 256);
          const step = scale(bits);
          for (let lane = 0; lane < 32; lane++) {
            const code = (73 * (block * 32 + lane) + bits) % 256;
            const index = half * 32 + lane;
            bytes[record * 68 + 4 + index] = code;
            expected[record * 64 + index] = (code - 128) * step;
          }
        }
        record++;
      }
    }
    yield { start, bytes, expected };
  }
}

function check({ start, bytes, expected }, actual) {
  if (!(actual instanceof Float32Array) || actual.length !== count) throw Error("Invalid output size");
  for (let i = 0; i < count; i++) {
    // Treat signed zeros as equal. NaNs, infinities and any rounding fail.
    if (actual[i] === expected[i]) continue;
    const base = Math.floor(i / 64) * 68;
    const offset = base + (i % 64 < 32 ? 0 : 2);
    const bits = bytes[offset] + 256 * bytes[offset + 1];
    throw Error(`Q8 batch ${start}, index ${i}, scale 0x${bits.toString(16)}, code ${bytes[base + 4 + i % 64]}: expected ${expected[i]}, got ${actual[i]}`);
  }
}

function report(backend, checked) {
  if (checked !== 0x7c00 * 256) throw Error("Incomplete sweep");
  return { backend, checked, maxAbsoluteError: 0 };
}

export function verifyCPU(decode = decodePart) {
  let checked = 0;
  for (const vector of vectors()) {
    check(vector, decode(vector.bytes, 8));
    checked += count;
  }
  return report("CPU", checked);
}

// Caller supplies a dedicated device and optionally the integration's reader
// source defining fn readPacked(i:u32)->f32 for storage array b.
export async function verifyGPU(device, reader = packedWGSL(8)) {
  const code = `
@group(0) @binding(0) var<storage, read> b: array<u32>;
@group(0) @binding(1) var<storage, read_write> result: array<f32>;
${reader}
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  result[id.x] = readPacked(id.x);
}`;
  const buffers = [];
  function allocate(size, usage) {
    const buffer = device.createBuffer({ size, usage });
    buffers.push(buffer);
    return buffer;
  }
  device.pushErrorScope("validation");
  try {
    const pipeline = await device.createComputePipelineAsync({
      layout: "auto", compute: { module: device.createShaderModule({ code }), entryPoint: "main" },
    });
    const { STORAGE, COPY_SRC, COPY_DST, MAP_READ } = globalThis.GPUBufferUsage;
    const input = allocate(count / 64 * 68, STORAGE | COPY_DST);
    const output = allocate(count * 4, STORAGE | COPY_SRC | COPY_DST);
    const sentinel = new Float32Array(count).fill(NaN);
    const staging = allocate(count * 4, COPY_DST | MAP_READ);
    const group = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [input, output].map((buffer, binding) => ({ binding, resource: { buffer } })),
    });
    let checked = 0;
    for (const vector of vectors()) {
      device.queue.writeBuffer(input, 0, vector.bytes);
      device.queue.writeBuffer(output, 0, sentinel);
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      pass.dispatchWorkgroups(count / 64);
      pass.end();
      encoder.copyBufferToBuffer(output, 0, staging, 0, count * 4);
      device.queue.submit([encoder.finish()]);
      await staging.mapAsync(globalThis.GPUMapMode.READ);
      try {
        check(vector, new Float32Array(staging.getMappedRange()));
      } finally {
        staging.unmap();
      }
      checked += count;
    }
    return report("WebGPU", checked);
  } finally {
    for (const buffer of buffers) buffer.destroy();
    const error = await device.popErrorScope();
    if (error) throw Error(error.message);
  }
}
