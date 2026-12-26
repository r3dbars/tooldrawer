import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import vm from "node:vm";
import original from "../public/flux/manifest.json" with { type: "json" };
import shapes from "../public/flux/shapes.json" with { type: "json" };
import {
  checkEncoder, encoderPack, expectedEncoder, openEncoder, packEncoder, verifyEncoder,
} from "../scripts/flux-compact-encoder.mjs";
import { expectedTensors, hex } from "../scripts/flux-compact-loader.mjs";
import { cachedPart } from "../scripts/flux-delivery.mjs";

const block = 4 * 1024 ** 2, source = "vae/diffusion_pytorch_model.safetensors";
const digest = (data, encoding = "hex") => createHash("sha256").update(data).digest(encoding);

test("the reference encoder adds exactly the missing BF16 tensors to either text package", () => {
  const expected = expectedEncoder(shapes, original);
  assert.equal([...expected.keys()].filter(name => name.startsWith("encoder.")).length, 106);
  assert.deepEqual([...expected.keys()].filter(name => !name.startsWith("encoder.")), ["quant_conv.bias", "quant_conv.weight"]);
  assert.equal([...expected.values()].reduce((sum, t) => sum + t.bytes, 0), 68851712);
  assert.equal(encoderPack.bytes, 68851712);
  for (const bits of [4, 8]) {
    const base = expectedTensors(shapes, original, bits);
    for (const name of expected.keys()) assert.ok(!base.has(name), name);
    assert.ok(base.has("bn.running_mean"));
  }
});

// An unaligned BF16 slice spanning a transfer boundary and two upload chunks.
// The gap, decoder and normalization weights must never enter the output.
function fixture() {
  const size = 1048578, start = block - 2, end = start + size;
  const data = Buffer.alloc(end + 16, 0x33);
  data.fill(0xf1, start, end);
  data.writeUInt32LE(0x12345678, start);
  data.writeUInt32LE(0xfedcba98, end + 4);
  const pin = { bytes: data.length, sha256: digest(data),
    parts: [digest(data.subarray(0, block), "base64"), digest(data.subarray(block), "base64")] };
  const stock = { revision: original.revision, files: { [source]: pin } };
  const entries = {
    "quant_conv.bias": [[2], "BF16", source, end + 4, 4],
    "decoder.conv_in.bias": [[1], "BF16", source, end, 2],
    "bn.running_mean": [[1], "BF16", source, end + 2, 2],
    "encoder.conv_in.weight": [[size / 2], "BF16", source, start, size],
  };
  const read = async (_, part) => data.subarray(part.start, part.start + part.size);
  return { entries, stock, read, data, pin, bytes: Buffer.concat([data.subarray(start, end), data.subarray(end + 4, end + 8)]) };
}

test("deterministic extraction preserves original bytes across block boundaries and rejects damaged inputs", async t => {
  const dir = await mkdtemp(join(tmpdir(), "flux-encoder-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { entries, stock, data, pin, bytes } = fixture();
  const input = Buffer.from(JSON.stringify(entries));
  const path = join(dir, pin.sha256);
  await writeFile(path, data);
  const build = () => packEncoder(input, stock, (file, part) => cachedPart(file, part, dir));
  const packed = await build();
  assert.deepEqual(packed.data, bytes);
  assert.deepEqual(await build(), packed);
  const { tensors, files } = JSON.parse(packed.raw);
  assert.deepEqual(files["encoder.bin"], { bytes: bytes.length, sha256: digest(bytes), parts: [digest(bytes, "base64")] });
  assert.deepEqual(tensors["encoder.conv_in.weight"].parts, [
    { bytes: 1048576, sha256: digest(bytes.subarray(0, 1048576)) },
    { bytes: 2, sha256: digest(bytes.subarray(1048576, 1048578)) },
  ]);
  data[0] ^= 1;
  await writeFile(path, data);
  await assert.rejects(build(), /Invalid cached model block/);
  pin.parts[0] = digest(data.subarray(0, block), "base64");
  await assert.rejects(build(), /Wrong original VAE/);
  await assert.rejects(openEncoder(dir), { code: "ENOENT" });
  await symlink(path, join(dir, "manifest.json"));
  await assert.rejects(openEncoder(dir), /Invalid encoder manifest/);
});

test("serialized worker checks the manifest pin, file size, stock identity, coverage and chunk layout", async () => {
  const { entries, stock, read, bytes } = fixture();
  const { raw } = await packEncoder(Buffer.from(JSON.stringify(entries)), stock, read);
  const verify = vm.runInNewContext([hex, expectedEncoder, verifyEncoder, "verifyEncoder"].join("\n"), {
    Blob, TextDecoder, crypto: webcrypto,
  });
  const check = (data, pin = digest(data), file = new Blob([bytes])) =>
    verify({ manifest: new Blob([data]), file }, pin, entries, stock);
  const { expected, tensors } = await check(raw);
  assert.equal(expected.size, 2);
  assert.equal(tensors["quant_conv.bias"].offset, bytes.length - 4);
  await assert.rejects(check(raw, "0".repeat(64)), /manifest mismatch/);
  await assert.rejects(check(raw, digest(raw), new Blob([bytes.subarray(2)])), /Wrong encoder package/);
  for (const alter of [
    m => { m.revision = "wrong"; },
    m => { m.files["vae.bin"] = {}; },
    m => { m.files["encoder.bin"].parts = []; },
    m => { delete m.tensors["quant_conv.bias"]; },
    (_, t) => { t.sourceOffset += 2; },
    (_, t) => { t.source = "0".repeat(64); },
    (_, t) => { t.shape = [1, 2]; },
    (_, t) => { t.offset -= 2; },
    (_, t) => { t.bits = 4; },
    (_, t) => { t.parts[0].bytes = 3; },
    (_, t) => { t.parts[0].bytes = 2; },
    (_, t) => { t.parts[0].sha256 = "bad"; },
  ]) {
    const m = JSON.parse(raw);
    alter(m, m.tensors["quant_conv.bias"]);
    await assert.rejects(check(Buffer.from(JSON.stringify(m))), /encoder/);
  }
});

test("the private sidecar matches its pin and a fresh extraction from the local VAE", {
  skip: process.env.TOOLDRAWER_FLUX_ENCODER ? false : "Set TOOLDRAWER_FLUX_ENCODER to the private artifacts directory",
}, async t => {
  const file = await checkEncoder();
  assert.equal(file.parts.length, 17);
  const saved = await openEncoder();
  const input = await readFile(new URL("../public/flux/shapes.json", import.meta.url));
  let packed;
  try {
    packed = await packEncoder(input, original);
  } catch (error) {
    if (error.code === "ENOENT") return t.skip("The pinned original VAE is absent from the local Hub cache");
    throw error;
  }
  assert.ok(packed.raw.equals(saved.raw));
  assert.ok(packed.data.equals(await readFile(saved.path)));
});
