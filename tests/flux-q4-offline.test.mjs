import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkQ4 } from "../scripts/flux-compact-distribution.mjs";
import { packEncoder } from "../scripts/flux-compact-encoder.mjs";
import { expectedTensors } from "../scripts/flux-compact-loader.mjs";

const hash = (data, encoding = "hex") => createHash("sha256").update(data).digest(encoding);
const pin = data => ({ bytes: data.length, sha256: hash(data), parts: [hash(data, "base64")] });

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "offline-q4-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const q4 = join(dir, "q4"), encoder = join(dir, "encoder");
  await mkdir(q4);
  await mkdir(encoder);
  const source = "vae/diffusion_pytorch_model.safetensors", vae = Buffer.from([1, 2, 3, 4]);
  const shapes = {
    "model.embed_tokens.weight": [[1, 64], "BF16", "text/model", 0, 128],
    "context_embedder.weight": [[1, 64], "BF16", "transformer/model", 0, 128],
    "decoder.bias": [[1], "BF16", source, 0, 2],
    "encoder.bias": [[1], "BF16", source, 2, 2],
  };
  const raw = Buffer.from(JSON.stringify(shapes)), tokenizer = Buffer.from("{}");
  const original = { revision: "a".repeat(40), files: {
    "text/model": pin(Buffer.alloc(128)), "transformer/model": pin(Buffer.alloc(128)),
    "tokenizer/tokenizer.json": pin(tokenizer), [source]: pin(vae),
  } };
  const tensors = {}, files = { "tokenizer.json": pin(tokenizer) };
  await writeFile(join(q4, "tokenizer.json"), tokenizer);
  let bytes = tokenizer.length;
  for (const spec of expectedTensors(shapes, original, 4).values()) {
    const data = spec.bits ? Buffer.alloc(spec.bytes, 4) : vae.subarray(0, 2);
    files[spec.file] = pin(data);
    tensors[spec.name] = { ...spec, offset: 0, shape: shapes[spec.name][0], sha256: hash(data),
      parts: [{ bytes: data.length, sha256: hash(data) }] };
    await writeFile(join(q4, spec.file), data);
    bytes += data.length;
  }
  const manifest = JSON.stringify({ format: "flux-q4-package-v1", repo: "black-forest-labs/FLUX.2-klein-4B",
    revision: original.revision, originals: original.files, shapesSha256: hash(raw), files, tensors });
  await writeFile(join(q4, "manifest.json"), manifest);
  const edit = await packEncoder(raw, original, () => vae);
  await writeFile(join(encoder, "manifest.json"), edit.raw);
  await writeFile(join(encoder, "encoder.bin"), edit.data);
  const config = { original, shapes: raw, packs: {
    q4: { pin: hash(manifest), bits: 4, bytes }, encoder: { pin: hash(edit.raw), bytes: edit.data.length },
  } };
  return { q4, encoder, check: () => checkQ4({ q4, encoder }, config), revision: original.revision };
}

test("payload success stays separate from missing, incomplete or stale notices", async t => {
  const { q4, check, revision } = await fixture(t);
  const result = await check();
  assert.equal(result.verified, false);
  assert.equal(result.q4.verified && result.encoder.verified, true);
  assert.deepEqual(result.notices, { "LICENSE.txt": "missing", "NOTICE.txt": "missing" });
  const license = await readFile(new URL("../public/licenses/kokoro.txt", import.meta.url), "utf8");
  const attribution = "Black Forest Labs FLUX.2 [klein] 4B, Q4 quantized weights and editing encoder ";
  await writeFile(join(q4, "LICENSE.txt"), license.slice(0, -100));
  await writeFile(join(q4, "NOTICE.txt"), attribution + "b".repeat(40));
  assert.deepEqual((await check()).notices, { "LICENSE.txt": "invalid", "NOTICE.txt": "invalid" });
  await writeFile(join(q4, "LICENSE.txt"), license.replaceAll("\n", "\r\n"));
  await writeFile(join(q4, "NOTICE.txt"), attribution + revision);
  assert.equal((await check()).verified, true);
});

test("independent Q4 and editing checks detect same-size damage and missing or linked files", async t => {
  const { q4, encoder, check } = await fixture(t);
  const edit = join(encoder, "encoder.bin");
  await writeFile(edit, Buffer.alloc(2));
  await writeFile(join(q4, "text.bin"), Buffer.alloc(36));
  const damaged = await check();
  assert.equal(damaged.q4.verified, false);
  assert.equal(damaged.encoder.verified, false);
  assert.equal(damaged.q4.problems[0].name, "text.bin");
  assert.equal(damaged.encoder.problems[0].name, "encoder.bin");
  await rm(edit);
  await symlink(join(q4, "vae.bin"), edit);
  await rm(join(q4, "tokenizer.json"));
  await rm(join(q4, "text.bin"));
  const missing = await check();
  assert.deepEqual(missing.q4.problems.map(p => p.name), ["text.bin", "tokenizer.json"]);
  assert.equal(missing.encoder.problems[0].reason, "invalid file");
});

test("CLI requires editing, refuses staging flags and reports failures without paths", async t => {
  const { q4, encoder } = await fixture(t);
  const run = (...args) => spawnSync(process.execPath, ["scripts/flux-compact-distribution.mjs",
    "--check-q4", "--q4-package", q4, ...args], { encoding: "utf8" });
  assert.equal(run().status, 2);
  assert.equal(run("--encoder", encoder, "--out", q4).status, 2);
  const result = run("--encoder", encoder);
  assert.equal(result.status, 1);
  assert.equal(result.stderr, "");
  assert.ok(!result.stdout.includes(q4));
  const report = JSON.parse(result.stdout);
  assert.equal(report.q4.verified || report.encoder.verified, false);
});

test("truncation, wrong tokenizer and a changed encoder manifest identify the failing input", async t => {
  const { q4, encoder, check } = await fixture(t);
  await writeFile(join(q4, "tokenizer.json"), "[]");
  await writeFile(join(encoder, "encoder.bin"), Buffer.alloc(1));
  const truncated = await check();
  assert.equal(truncated.q4.problems[0].name, "tokenizer.json");
  assert.equal(truncated.encoder.problems[0].name, "encoder.bin");
  await writeFile(join(q4, "tokenizer.json"), "{}");
  await writeFile(join(encoder, "manifest.json"), "{}");
  const changed = await check();
  assert.equal(changed.q4.verified, true);
  assert.equal(changed.encoder.problems[0].name, "manifest.json");
});
