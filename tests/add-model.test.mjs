import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { installDelivery } from "../src/tools/delivery.js";
import { BLOCK, GZIP_MIN_SAVING, MANIFEST, checkManifest, fileEntry, gzipWorthIt, hashFile, main } from "../scripts/add-model.mjs";

const fixture = fileURLToPath(new URL("./fixtures/add-model/config.json", import.meta.url));
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const quiet = () => {
  const out = [];
  return { out, log: (...a) => out.push(a.join(" ")), error: (...a) => out.push(a.join(" ")) };
};

async function sandbox(t) {
  const dir = await mkdtemp(path.join(tmpdir(), "add-model-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const manifest = path.join(dir, "model-files.json");
  await copyFile(MANIFEST, manifest);
  return { dir, manifest, out: path.join(dir, "out") };
}

// Independent reference: whole-buffer hashing, as in docs/model-delivery.md.
function reference(data) {
  const parts = [];
  for (let i = 0; i < data.length; i += 4194304) parts.push(createHash("sha256").update(data.subarray(i, i + 4194304)).digest("base64"));
  return { bytes: data.length, parts, sha256: createHash("sha256").update(data).digest("hex") };
}

test("hashes a small fixture like the documented one-liner", async () => {
  assert.deepEqual(await hashFile(fixture), reference(await readFile(fixture)));
});

test("parts cover a multi-block file and pass delivery.js's own streaming check", async t => {
  const { dir } = await sandbox(t);
  const data = randomBytes(2 * BLOCK + 12345);
  const file = path.join(dir, "weights.bin");
  await writeFile(file, data);
  const entry = await hashFile(file);
  assert.deepEqual(entry, reference(data));
  assert.equal(entry.parts.length, 3);

  const serve = body => {
    const scope = { fetch: async () => new Response(body), caches: { open: async () => ({}) } };
    installDelivery({ test: { revision: COMMIT, files: { weights: entry } } }, scope);
    return scope.fetch("https://huggingface.co/onnx-community/test/resolve/main/weights");
  };
  assert.deepEqual(Buffer.from(await (await serve(data)).arrayBuffer()), data);
  const altered = Buffer.from(data);
  altered[BLOCK + 1] ^= 1;
  await assert.rejects(async () => (await serve(altered)).arrayBuffer(), /Corrupt model download/);
});

test("gzip only when it saves at least 32 KiB, and the copy decodes to the original", async t => {
  const { dir } = await sandbox(t);
  assert.equal(gzipWorthIt(100000, 100000 - GZIP_MIN_SAVING), true);
  assert.equal(gzipWorthIt(100000, 100000 - GZIP_MIN_SAVING + 1), false);

  const text = path.join(dir, "tokenizer.json");
  const data = Buffer.from(JSON.stringify({ vocab: Array.from({ length: 20000 }, (_, i) => "token" + i) }));
  await writeFile(text, data);
  const gz = path.join(dir, "gz", "tokenizer.json.gz");
  const packed = await fileEntry(text, { gzipDest: gz });
  assert.equal(packed.entry.gzip, gzipSync(data, { level: 9 }).length);
  assert.deepEqual(Object.keys(packed.entry), ["bytes", "parts", "sha256", "gzip"]);
  assert.deepEqual(gunzipSync(await readFile(gz)), data);

  const noise = path.join(dir, "noise.bin");
  await writeFile(noise, randomBytes(200000));
  const plain = await fileEntry(noise, { gzipDest: path.join(dir, "gz", "noise.bin.gz") });
  assert.equal(plain.entry.gzip, undefined);
  assert.equal(existsSync(path.join(dir, "gz", "noise.bin.gz")), false);
  assert.equal(existsSync(path.join(dir, "gz", "noise.bin.gz.partial")), false);
});

test("refuses branch names and short hashes as revisions", async t => {
  const { manifest, out } = await sandbox(t);
  for (const revision of ["main", "v1.0", COMMIT.slice(0, 7)]) {
    const io = quiet();
    const code = await main(["test/fixture", "--revision", revision, "--files", "config.json", "--from", path.dirname(fixture), "--manifest", manifest, "--out", out], io);
    assert.equal(code, 2);
    assert.match(io.out.join("\n"), /40-character commit/);
  }
});

test("dry run prints the entry and changes nothing", async t => {
  const { manifest, out } = await sandbox(t);
  const before = await readFile(manifest, "utf8");
  const io = quiet();
  const code = await main(["test/fixture-ONNX", "--revision", COMMIT, "--files", "config.json", "--from", path.dirname(fixture), "--manifest", manifest, "--out", out, "--dry-run"], io);
  assert.equal(code, 0);
  assert.match(io.out.join("\n"), new RegExp(reference(await readFile(fixture)).sha256));
  assert.equal(await readFile(manifest, "utf8"), before);
  assert.equal(existsSync(out), false);
});

test("writes a stable entry into a temp manifest and refuses to overwrite without --update", async t => {
  const { manifest, out } = await sandbox(t);
  const before = await readFile(manifest, "utf8");
  const args = ["onnx-community/fixture-ONNX", "--revision", COMMIT, "--files", "config.json", "--from", path.dirname(fixture), "--manifest", manifest, "--out", out];
  const io = quiet();
  assert.equal(await main(args, io), 0);
  const after = await readFile(manifest, "utf8");
  assert.ok(after.startsWith(before.slice(0, -3)), "existing entries keep their bytes");
  const written = JSON.parse(after)["fixture-ONNX"];
  assert.deepEqual(written, { revision: COMMIT, files: { "config.json": reference(await readFile(fixture)) } });
  assert.match(io.out.join("\n"), /NOT RUN/);
  assert.equal(await main(["--check", "--manifest", manifest], quiet()), 0);

  const again = quiet();
  assert.equal(await main(args, again), 2);
  assert.match(again.out.join("\n"), /--update/);
  assert.equal(await readFile(manifest, "utf8"), after);
  assert.equal(await main([...args, "--update"], quiet()), 0);
  assert.equal(await readFile(manifest, "utf8"), after);
});

test("--check passes on the real manifest and its CLI copy", async () => {
  const io = quiet();
  assert.equal(await main(["--check"], io), 0, io.out.join("\n"));
});

test("--check fails on a broken copy", async t => {
  const { manifest } = await sandbox(t);
  const data = JSON.parse(await readFile(manifest, "utf8"));
  const kokoro = data["Kokoro-82M-v1.0-ONNX"];
  kokoro.revision = "main";
  kokoro.files["onnx/model.onnx"].parts.pop();
  kokoro.files["onnx/model.onnx"].compact.gzip = 1;
  kokoro.files["config.json"].sha256 = "ABC";
  kokoro.files["tokenizer.json"].gzip = kokoro.files["tokenizer.json"].bytes;
  await writeFile(manifest, JSON.stringify(data, null, 2) + "\n");
  const io = quiet();
  assert.equal(await main(["--check", "--manifest", manifest], io), 1);
  const report = io.out.join("\n");
  for (const want of [/revision/, /expected 78/, /exactly bytes, parts, sha256, decoded/, /sha256 must be/, /gzip must be/]) assert.match(report, want);
  assert.deepEqual(checkManifest({ m: { revision: COMMIT, files: { f: { bytes: 1, parts: ["not base64"], sha256: "0".repeat(64) } } } }), ["m f: parts[0] is not a base64 SHA-256"]);
});

test("--npm pins a runtime module by exact version and prints a script type for its mirror copy", async t => {
  const { dir, manifest, out } = await sandbox(t);
  const from = path.join(dir, "pkg");
  await mkdir(path.join(from, "dist"), { recursive: true });
  const data = Buffer.from("export const answer = 42;\n" + "// padding\n".repeat(10000));
  await writeFile(path.join(from, "dist/runtime.js"), data);
  for (const pin of ["@example/runtime-wasm@latest", "@example/runtime-wasm@^1.0.0", "@example/runtime-wasm"]) {
    const io = quiet();
    assert.equal(await main(["--npm", pin, "--files", "dist/runtime.js", "--key", "runtime", "--from", from, "--manifest", manifest, "--out", out], io), 2);
    assert.match(io.out.join("\n"), /exact version/);
  }
  const io = quiet();
  const args = ["--npm", "@example/runtime-wasm@1.2.3", "--files", "dist/runtime.js", "--key", "runtime", "--from", from, "--manifest", manifest, "--out", out];
  assert.equal(await main(args, io), 0, io.out.join("\n"));
  const entry = JSON.parse(await readFile(manifest, "utf8")).runtime;
  const want = reference(data);
  assert.deepEqual(entry, { npm: "@example/runtime-wasm@1.2.3", files: { "dist/runtime.js": { ...want, gzip: entry.files["dist/runtime.js"].gzip } } });
  assert.ok(entry.files["dist/runtime.js"].gzip < data.length);
  const report = io.out.join("\n");
  assert.match(report, new RegExp(`v1/${want.sha256}\\.bin\\.gz[\\s\\S]*--content-type text/javascript --content-encoding gzip`));
  assert.match(report, /NOT RUN/);
  assert.equal(await main(["--check", "--manifest", manifest], quiet()), 0);
  // The written entry is one installDelivery serves from its jsDelivr URL.
  const scope = { fetch: async url => new Response(url === "https://models.tooldrawer.app/v1/" + want.sha256 + ".bin.gz" ? data : null, { status: 200 }) };
  installDelivery({ runtime: entry }, scope);
  const served = await scope.fetch("https://cdn.jsdelivr.net/npm/@example/runtime-wasm@1.2.3/dist/runtime.js");
  assert.deepEqual(Buffer.from(await served.arrayBuffer()), data);
});

test("--check needs exactly one pin and an exact npm version", () => {
  const file = { bytes: 1, parts: [createHash("sha256").update("a").digest("base64")], sha256: "0".repeat(64) };
  assert.deepEqual(checkManifest({ m: { npm: "pkg@1.0.0", files: { f: file } } }), []);
  assert.deepEqual(checkManifest({ m: { npm: "pkg@next", files: { f: file } } }), ["m: npm must be package@exact.version"]);
  assert.deepEqual(checkManifest({ m: { npm: "pkg@1.0.0", revision: COMMIT, files: { f: file } } }), ["m: needs exactly one pin: revision, base or npm"]);
  assert.deepEqual(checkManifest({ m: { files: { f: file } } }), ["m: needs exactly one pin: revision, base or npm"]);
});

test("a new alternate manifest needs no seed file and dry-run leaves it absent", async t => {
  const { dir, out } = await sandbox(t);
  const file = path.join(dir, "new", "origins.json");
  const args = ["example/model", "--revision", COMMIT, "--files", "config.json", "--from", path.dirname(fixture), "--manifest", file, "--out", out];
  assert.equal(await main([...args, "--dry-run"], quiet()), 0);
  assert.equal(existsSync(file), false);
  assert.equal(await main(args, quiet()), 0);
  assert.equal(await main(["--check", "--manifest", file], quiet()), 0);
});
