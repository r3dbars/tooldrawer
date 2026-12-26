import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { decodePart, loadPacked, packedWGSL } from "./packed.mjs";

const manifest = JSON.parse(readFileSync(new URL("../../public/flux/manifest.json", import.meta.url)));
const sha = (data) => createHash("sha256").update(data).digest("hex");
globalThis.GPUBufferUsage = { STORAGE: 128, COPY_DST: 8 };

function mockGPU() {
  const writes = [];
  let destroyed = false;
  return {
    limits: { maxStorageBufferBindingSize: 4 << 20, maxBufferSize: 4 << 20 },
    createBuffer({ size, usage }) {
      assert.equal(usage, 136);
      return { size, destroy() { destroyed = true; } };
    },
    queue: {
      writeBuffer(buffer, offset, bytes) {
        assert.equal(offset, writes.reduce((sum, part) => sum + part.length, 0));
        assert.ok(!destroyed && offset + bytes.length <= buffer.size);
        writes.push(Buffer.from(bytes));
      },
    },
    writes,
    get destroyed() { return destroyed; },
  };
}

for (const bits of [4, 8]) {
  test(`Q${bits} actual BF16 rows across parts, Python to JS and simulated upload`, async () => {
    const name = "model.layers.0.self_attn.q_proj.weight";
    const result = spawnSync(process.env.PYTHON || "python3", [
      "-B", fileURLToPath(new URL("./packed.py", import.meta.url)), name, String(bits),
      "--start", "13", "--rows", "512", "--pipe",
    ], { maxBuffer: 4 << 20 });
    assert.equal(result.status, 0, result.stderr.toString());
    const info = JSON.parse(result.stderr);
    const data = result.stdout;
    const expected = {
      name, bits, width: 2560, rows: 512, start: 13, revision: manifest.revision,
      source: manifest.files["text_encoder/model-00001-of-00002.safetensors"].sha256,
    };
    assert.ok(info.parts.length > 1);
    assert.equal(sha(data), info.sha256);
    const read = (offset, length) => data.subarray(offset, offset + length);
    const device = mockGPU();
    const buffer = await loadPacked(device, info, expected, read);
    assert.equal(buffer.size, data.length);
    assert.deepEqual(Buffer.concat(device.writes), data);
    const decoded = createHash("sha256");
    for (const part of device.writes) decoded.update(decodePart(part, bits));
    assert.equal(decoded.digest("hex"), info.decoded);
    assert.equal(device.destroyed, false);
    buffer.destroy();
    assert.equal(device.destroyed, true);

    await assert.rejects(loadPacked(mockGPU(), info, { ...expected, start: 0 }, read), /Invalid/);
    await assert.rejects(loadPacked(mockGPU(), info, expected, () => data.subarray(0, 1)), /Bad/);
    await assert.rejects(loadPacked(mockGPU(), { ...info, parts: info.parts.slice(0, -1) },
      expected, read), /Incomplete/);
    data[data.length - 1] ^= 1;
    const damaged = mockGPU();
    await assert.rejects(loadPacked(damaged, info, expected, read), /Bad/);
    assert.equal(damaged.destroyed, true);
    assert.equal(damaged.writes.length, info.parts.length - 1);
  });
}

test("shader specialization and partial record rejection", () => {
  assert.match(packedWGSL(4), /\* 9u/);
  assert.match(packedWGSL(8), /\* 17u/);
  assert.throws(() => packedWGSL(3), /Q4 or Q8/);
  assert.throws(() => decodePart(new Uint8Array(37), 4), /Partial/);
});
