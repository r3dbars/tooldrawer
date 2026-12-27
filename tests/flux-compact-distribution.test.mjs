import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { prepareDistribution, verifyDistribution } from "../scripts/flux-compact-distribution.mjs";
import { packEncoder } from "../scripts/flux-compact-encoder.mjs";
import { expectedTensors } from "../scripts/flux-compact-loader.mjs";

const block = 4194304;
const hash = (bytes, encoding = "hex") => createHash("sha256").update(bytes).digest(encoding);
const json = value => Buffer.from(JSON.stringify(value) + "\n");
const pin = data => ({
  bytes: data.length, sha256: hash(data),
  parts: Array.from({ length: Math.ceil(data.length / block) }, (_, i) =>
    hash(data.subarray(i * block, (i + 1) * block), "base64")),
});

async function fixture(t, large = false) {
  const dir = await mkdtemp(join(tmpdir(), "flux-distribution-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = "vae/diffusion_pytorch_model.safetensors";
  const size = large ? block + 6 : 6;
  const vae = Buffer.alloc(size + 2, 5), tokenizer = Buffer.from("{}");
  vae[size] = 7;
  const shapes = {
    "model.embed_tokens.weight": [[1, 64], "BF16", "text/model", 0, 128],
    "context_embedder.weight": [[1, 64], "BF16", "transformer/model", 0, 128],
    "decoder.bias": [[size / 2], "BF16", source, 0, size],
    "encoder.bias": [[1], "BF16", source, size, 2],
  };
  const original = { revision: "a".repeat(40), files: {
    "text/model": pin(Buffer.alloc(128)), "transformer/model": pin(Buffer.alloc(128, 1)),
    "tokenizer/tokenizer.json": pin(tokenizer), [source]: pin(vae),
  } };
  const config = { shapes: json(shapes), original, packs: {} }, dirs = {};
  async function save(id, raw, data, bits) {
    const folder = dirs[id] = join(dir, id);
    await mkdir(folder);
    await writeFile(join(folder, "manifest.json"), raw);
    let bytes = 0;
    for (const [name, buf] of Object.entries(data)) {
      await writeFile(join(folder, name), buf);
      bytes += buf.length;
    }
    config.packs[id] = { pin: hash(raw), bytes, bits };
  }
  for (const bits of [4, 8]) {
    const tensors = {}, data = { "tokenizer.json": tokenizer };
    for (const spec of expectedTensors(shapes, original, bits).values()) {
      const buf = spec.bits ? Buffer.alloc(spec.bytes, bits + spec.name.length) : vae.subarray(0, size);
      data[spec.file] = buf;
      const parts = [];
      // Deliberately straddle a transport block.
      for (let i = 0; i < buf.length; i += 1048574) {
        const part = buf.subarray(i, i + 1048574);
        parts.push({ bytes: part.length, sha256: hash(part) });
      }
      tensors[spec.name] = { ...spec, shape: shapes[spec.name][0], offset: 0, sha256: hash(buf), parts };
    }
    const files = Object.fromEntries(Object.entries(data).map(([name, buf]) => [name, pin(buf)]));
    await save("q" + bits, json({ format: "flux-q" + bits + "-package-v1", repo: "black-forest-labs/FLUX.2-klein-4B",
      revision: original.revision, originals: original.files, shapesSha256: hash(config.shapes), files, tensors }), data, bits);
  }
  const encoder = await packEncoder(config.shapes, original, (_, part) => vae.subarray(part.start, part.start + part.size));
  await save("encoder", encoder.raw, { "encoder.bin": encoder.data });
  return { dir, dirs, config, out: join(dir, "new") };
}

test("reproducible readback shares objects and preserves the exact files and short tail", async t => {
  const { dir, dirs, config, out } = await fixture(t, true);
  const plan = await prepareDistribution(dirs, null, config);
  assert.equal(plan.verified, false);
  const result = await prepareDistribution(dirs, out, config);
  assert.deepEqual(result, { ...plan, verified: true });
  assert.deepEqual(await prepareDistribution(dirs, join(dir, "second"), config), result);
  assert.deepEqual(await verifyDistribution(out, result.pin, null, config), result);
  const raw = await readFile(join(out, "distribution.json"));
  assert.equal(hash(raw), result.pin);
  const { packages } = JSON.parse(raw);
  assert.deepEqual(packages.q4.files["vae.bin"].parts.map(p => [p.offset, p.bytes]), [[0, block], [block, 6]]);
  assert.equal(result.parts, 11);
  assert.equal(result.uniqueParts, 8);
  assert.equal((await readdir(join(out, "v1"))).length, 8 + 3);
  for (const [id, pack] of Object.entries(packages)) {
    for (const [name, file] of Object.entries(pack.files)) {
      const chunks = await Promise.all(file.parts.map(p => readFile(join(out, "v1", p.sha256 + ".bin"))));
      assert.deepEqual(Buffer.concat(chunks), await readFile(join(dirs[id], name)));
    }
  }
});

test("the trusted digest and canonical block map reject gaps, overlaps, reordered and missing parts", async t => {
  const { dirs, config, out } = await fixture(t, true);
  const { pin } = await prepareDistribution(dirs, out, config);
  const path = join(out, "distribution.json"), raw = await readFile(path);
  for (const mutate of [
    parts => parts[1].offset++, parts => parts[1].offset--, parts => parts.reverse(),
    parts => parts.pop(), parts => parts.push(parts[0]), parts => parts[1].bytes++,
  ]) {
    const index = JSON.parse(raw);
    mutate(index.packages.q8.files["vae.bin"].parts);
    const altered = json(index);
    await writeFile(path, altered);
    await assert.rejects(verifyDistribution(out, pin, null, config), /digest mismatch/);
    await assert.rejects(verifyDistribution(out, hash(altered), null, config), /layout mismatch/);
  }
});

test("rollback requires a distinct retained copy, verified independently with no encoder", async t => {
  const { dir, dirs, config, out } = await fixture(t);
  const old = join(dir, "old");
  const base = await prepareDistribution({ q4: dirs.q4, q8: dirs.q8 }, old, config);
  assert.deepEqual(base.packages, ["q4", "q8"]);
  await assert.rejects(prepareDistribution(dirs, join(old, "v1", "new"), config), /separate from other copies/);
  // A replacement manifest has a new pin. The retained copy must still use
  // its own authenticated manifest, never the one from the current checkout.
  const path = join(dirs.q4, "manifest.json");
  const replacement = Buffer.from(JSON.stringify(JSON.parse(await readFile(path)), null, 2));
  await writeFile(path, replacement);
  config.packs.q4.pin = hash(replacement);
  const current = await prepareDistribution(dirs, out, config);
  const check = rollback => verifyDistribution(out, current.pin, rollback, config);
  const retained = { dir: old, pin: base.pin };
  assert.deepEqual((await check(retained)).rollback, base);
  await assert.rejects(check({ dir: old }), /distinct rollback/);
  await assert.rejects(check({ dir: out, pin: current.pin }), /distinct rollback/);
  await assert.rejects(check({ dir: old, pin: "0".repeat(64) }), /digest mismatch/);
  const index = JSON.parse(await readFile(join(old, "distribution.json")));
  const sha = index.packages.q4.files["text.bin"].parts[0].sha256;
  const part = join(old, "v1", sha + ".bin");
  await writeFile(part, Buffer.alloc(36));
  await assert.rejects(check(retained), /digest mismatch/);
  await rm(part);
  await symlink(join(out, "v1", sha + ".bin"), part);
  await assert.rejects(check(retained), /Invalid distribution file/);
  await rm(part);
  await assert.rejects(check(retained), /Rollback failed: ENOENT/);
  assert.deepEqual(await check(), current);
});

test("staging fails closed on corrupt sources, bad file or tensor hashes and wrong pins", async t => {
  const { dirs, config, out } = await fixture(t);
  const run = () => prepareDistribution(dirs, out, config);
  const path = join(dirs.q8, "manifest.json"), raw = await readFile(path);
  await writeFile(path, "{}");
  await assert.rejects(run(), /digest mismatch/);
  for (const [mutate, message] of [
    [m => m.files["text.bin"].parts.pop(), /part count/],
    [m => m.files["text.bin"].sha256 = "0".repeat(64), /Bad file hash/],
    [m => m.tensors["decoder.bias"].parts[0].sha256 = "0".repeat(64), /Bad tensor part/],
    [m => m.tensors["decoder.bias"].sha256 = "0".repeat(64), /Bad tensor$/],
    [m => m.shapesSha256 = "0".repeat(64), /Wrong q8 source/],
  ]) {
    const index = JSON.parse(raw);
    mutate(index);
    const altered = json(index);
    config.packs.q8.pin = hash(altered);
    await writeFile(path, altered);
    await assert.rejects(run(), message);
    await assert.rejects(readdir(out), { code: "ENOENT" });
  }
  config.packs.q8.pin = hash(raw);
  await writeFile(path, raw);
  await writeFile(join(dirs.encoder, "encoder.bin"), Buffer.alloc(2));
  await assert.rejects(run(), /Invalid cached model block/);
  await assert.rejects(readdir(out), { code: "ENOENT" });
});

test("existing directories and Git worktrees stay untouched", async t => {
  const { dir, dirs, config, out } = await fixture(t);
  await mkdir(out);
  await writeFile(join(out, "keep"), "keep");
  await assert.rejects(prepareDistribution(dirs, out, config), { code: "EEXIST" });
  assert.deepEqual(await readdir(out), ["keep"]);
  await writeFile(join(dir, ".git"), "gitdir: example");
  await assert.rejects(prepareDistribution(dirs, join(out, "nested"), config), /outside Git/);
  assert.deepEqual(await readdir(out), ["keep"]);
});
