import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { copyFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { installDelivery } from "../src/tools/delivery.js";
import { MIRROR_PREFIX } from "../src/tools/delivery-policy.js";
import { BLOCK, GZIP_MIN_SAVING, MANIFEST, MIRROR, checkManifest, fileEntry, gzipWorthIt, hashFile, main } from "../scripts/add-model.mjs";
import { pinFiles } from "../scripts/pin-files.mjs";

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

test("--check covers every tool's own pins, whatever the file is called", async t => {
  const io = quiet(), files = pinFiles();
  assert.equal(await main(["--check"], io), 0);
  // Each tool that has a worker file, and Image Upscaler, keeps its pins beside its code.
  for (const file of ["model-files", "upscale-model", "edit-video/origins", "edit-video/clarity-origin", "find-moments/origins", "identify-speakers/origins", "reframe-video/origins", "remove-music/origins"]) {
    assert.ok(files.includes(`src/tools/${file}.json`), file);
    assert.ok(io.out.some(line => line.startsWith(`Manifest OK: src/tools/${file}.json`)), file);
  }
  const root = await mkdtemp(path.join(tmpdir(), "pin-files-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, "src/tools/demo"), { recursive: true });
  await writeFile(path.join(root, "src/tools/demo/pins.json"), JSON.stringify({ demo: { revision: "main", files: {} } }));
  await writeFile(path.join(root, "src/tools/demo/graph.json"), JSON.stringify({ front: { bytes: 1 }, note: null }));
  await writeFile(path.join(root, "src/tools/demo/torn.json"), "{");
  assert.deepEqual(pinFiles(root), ["src/tools/demo/pins.json", "src/tools/demo/torn.json"], "a graph is not a pin file, and neither a moving revision nor broken JSON hides one");
  assert.equal(await main(["--check", "--manifest", path.join(root, "src/tools/demo/torn.json")], io), 1);
  assert.match(io.out.at(-1), /torn\.json: /);
});

test("manifest part counts follow each blob's own 4 MiB boundaries", () => {
  const part = Buffer.alloc(32).toString("base64");
  const blob = (bytes, count) => ({ bytes, parts: Array(count).fill(part), sha256: "0".repeat(64) });
  const check = file => checkManifest({ m: { revision: COMMIT, files: { f: file } } });
  for (const [bytes, count] of [[1, 1], [BLOCK - 1, 1], [BLOCK, 1], [BLOCK + 1, 2], [2 * BLOCK, 2]]) {
    const file = { ...blob(2 * BLOCK + 1, 3), gzip: BLOCK - 1 };
    const compact = { ...blob(bytes, count), decoded: "1".repeat(64) };
    assert.deepEqual(check({ ...file, compact }), []);
    for (const wrong of [count - 1, count + 1]) {
      const error = `parts has ${wrong} hashes, expected ${count} for ${bytes} bytes`;
      assert.deepEqual(check(blob(bytes, wrong)), ["m f: " + error]);
      assert.deepEqual(check({ ...file, compact: { ...compact, parts: Array(wrong).fill(part) } }), ["m f (compact): " + error]);
    }
  }
});

test("manifest rejects invalid sizes before computing part counts or comparing gzip", () => {
  const file = { gzip: 1, parts: [Buffer.alloc(32).toString("base64")], sha256: "0".repeat(64) };
  for (const gzip of [0, 1.5, "1", 2, 3]) {
    const f = { ...file, bytes: 2, gzip };
    assert.deepEqual(checkManifest({ m: { revision: COMMIT, files: { f } } }), ["m f: gzip must be a positive byte count smaller than bytes"]);
  }
  for (const bytes of [0, -1, 1.5, "2", null, Number.MAX_SAFE_INTEGER + 1, { toString: null }]) {
    const f = { ...file, bytes };
    assert.deepEqual(checkManifest({ m: { revision: COMMIT, files: { f } } }), ["m f: bytes must be a positive integer"]);
  }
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

test("interrupted downloads clean .partial files and resume verified downloads without re-fetching", async t => {
  const { dir, out } = await sandbox(t);
  const manifest = path.join(dir, "model-files.json");
  await writeFile(manifest, "{}\n");
  const fetchLog = path.join(dir, "fetch.log");
  const mockScript = path.join(dir, "mock-fetch.mjs");
  await writeFile(mockScript, `
import { appendFileSync } from "node:fs";
globalThis.fetch = async (url) => {
  appendFileSync(${JSON.stringify(fetchLog)}, String(url) + "\\n");
  if (String(url).endsWith("/a.bin")) {
    const body = new ReadableStream({
      start(c) { c.enqueue(new TextEncoder().encode("A".repeat(80000))); c.close(); }
    });
    return new Response(body, { status: 200 });
  }
  if (String(url).endsWith("/b.bin")) {
    const fail = process.env.TD_FAIL_SECOND === "1";
    const body = new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode("B".repeat(16384)));
        if (fail) c.error(new Error("Simulated mid-stream TCP reset"));
        else { c.enqueue(new TextEncoder().encode("B".repeat(64000))); c.close(); }
      }
    });
    return new Response(body, { status: 200 });
  }
  return new Response(null, { status: 404 });
};
`);
  const scriptPath = fileURLToPath(new URL("../scripts/add-model.mjs", import.meta.url));
  const baseArgs = [
    "--import", mockScript, scriptPath,
    "example/demo-onnx", "--revision", COMMIT, "--files", "a.bin,b.bin",
    "--manifest", manifest, "--out", out,
  ];
  const r1 = spawnSync(process.execPath, baseArgs, {
    encoding: "utf8", env: { ...process.env, TD_FAIL_SECOND: "1" },
  });
  assert.equal(r1.status, 1);
  assert.equal(existsSync(path.join(out, "files/b.bin.partial")), false, "b.bin.partial must be cleaned up on stream error");
  assert.equal(existsSync(path.join(out, "files/a.bin")), true);

  const r2 = spawnSync(process.execPath, baseArgs, {
    encoding: "utf8", env: { ...process.env, TD_FAIL_SECOND: "0" },
  });
  assert.equal(r2.status, 0, r2.stdout + r2.stderr);
  const urls = (await readFile(fetchLog, "utf8")).trim().split("\n");
  assert.equal(urls.filter(u => u.endsWith("/a.bin")).length, 1, "Verified a.bin must not be redownloaded on rerun");
  assert.equal(urls.filter(u => u.endsWith("/b.bin")).length, 2);
});

test("preflight validates inputs, manifests, duplicate --files, repo changes and stale .gz before writing", async t => {
  const { dir } = await sandbox(t);
  const manifest = path.join(dir, "model-files.json");
  await writeFile(manifest, "{}\n");
  const commit2 = "2".repeat(40);
  const srcV1 = path.join(dir, "v1");
  const srcV2 = path.join(dir, "v2");
  await mkdir(srcV1, { recursive: true });
  await mkdir(srcV2, { recursive: true });
  await writeFile(path.join(srcV1, "weights.bin"), "Z".repeat(90000));
  await writeFile(path.join(srcV1, "config.json"), '{"v":1}\n');
  await writeFile(path.join(srcV2, "weights.bin"), randomBytes(90000));
  await writeFile(path.join(srcV2, "config.json"), '{"v":2}\n');
  const stageDir = path.join(dir, "stage");

  assert.equal(await main(["example/model", "--revision", COMMIT, "--files", "weights.bin,config.json",
    "--from", srcV1, "--manifest", manifest, "--out", stageDir], quiet()), 0);
  assert.equal(existsSync(path.join(stageDir, "gzip/weights.bin.gz")), true);

  // Omitted file on revision change must fail BEFORE hashing/gzipping weights.bin.
  const ioMiss = quiet();
  assert.equal(await main(["example/model", "--revision", commit2, "--files", "weights.bin",
    "--from", srcV2, "--manifest", manifest, "--out", stageDir, "--update"], ioMiss), 2);
  assert.doesNotMatch(ioMiss.out.join("\n"), /weights\.bin: 90000 bytes/);
  assert.match(ioMiss.out.join("\n"), /not listed: config\.json/);

  // Updating compressible -> incompressible must remove stale stage/gzip/weights.bin.gz.
  assert.equal(await main(["example/model", "--revision", commit2, "--files", "weights.bin,config.json",
    "--from", srcV2, "--manifest", manifest, "--out", stageDir, "--update"], quiet()), 0);
  assert.equal(existsSync(path.join(stageDir, "gzip/weights.bin.gz")), false, "Stale .gz must be removed");

  // Duplicate filename in --files must fail before hashing or printing duplicate upload commands.
  const ioDup = quiet();
  assert.equal(await main(["example/dup-model", "--revision", COMMIT, "--files", "config.json,config.json",
    "--from", srcV1, "--manifest", manifest, "--out", path.join(dir, "stage-dup")], ioDup), 2);
  assert.match(ioDup.out.join("\n"), /Duplicate file/);

  // Missing 2nd file must fail before writing 1st file's gzip artifact to disk.
  const stagePartial = path.join(dir, "stage-partial");
  assert.equal(await main(["example/partial-model", "--revision", COMMIT, "--files", "weights.bin,does-not-exist.json",
    "--from", srcV1, "--manifest", manifest, "--out", stagePartial], quiet()), 2);
  assert.equal(existsSync(path.join(stagePartial, "gzip/weights.bin.gz")), false);

  // Preexisting broken manifest must fail before hashing/gzipping.
  const brokenManifest = path.join(dir, "broken-manifest.json");
  await writeFile(brokenManifest, JSON.stringify({ broken: { revision: "not-a-sha", files: {} } }, null, 2) + "\n");
  const stageBroken = path.join(dir, "stage-broken");
  const ioBroken = quiet();
  assert.equal(await main(["example/new-model", "--revision", COMMIT, "--files", "weights.bin",
    "--from", srcV1, "--manifest", brokenManifest, "--out", stageBroken], ioBroken), 1);
  assert.equal(existsSync(path.join(stageBroken, "gzip/weights.bin.gz")), false);
  assert.match(ioBroken.out.join("\n"), /fails the manifest check/);

  // --update with same revision under a different repo must refuse omitted files instead of mixing repos.
  const ioRepo = quiet();
  assert.equal(await main(["other-org/model", "--revision", commit2, "--files", "config.json",
    "--from", srcV2, "--manifest", manifest, "--out", stageDir, "--update"], ioRepo), 2);
  assert.match(ioRepo.out.join("\n"), /changes the repo.*weights\.bin/);
  const unchanged = JSON.parse(await readFile(manifest, "utf8")).model;
  assert.equal(unchanged.repo, "example/model");
});

test("default-manifest add-model syncs only model-files.json and preflights model-labels atomically", async t => {
  const repoRoot = fileURLToPath(new URL("..", import.meta.url));
  const copyRoot = await mkdtemp(path.join(tmpdir(), "add-model-repo-"));
  const work = await mkdtemp(path.join(tmpdir(), "add-model-src-"));
  t.after(() => Promise.all([
    rm(copyRoot, { recursive: true, force: true }),
    rm(work, { recursive: true, force: true }),
  ]));
  for (const rel of [
    "package.json", "LICENSE",
    "scripts/args.mjs", "scripts/add-model.mjs", "scripts/pin-files.mjs", "scripts/sync-cli-shared.mjs", "scripts/model-labels.mjs",
    "src/tools/model-files.json", "src/tools/kokoro-voices.js", "src/tools/phonon-voice-ids.js",
    "src/connectors.js", "src/telemetry/vocab.js", "src/telemetry/model-labels.js",
    "src/telemetry/fallback.js", "src/telemetry/scrub.js",
    "packages/tooldrawer/src/shared/model-files.json", "packages/tooldrawer/src/shared/connectors.js",
  ]) {
    await mkdir(path.dirname(path.join(copyRoot, rel)), { recursive: true });
    await cp(path.join(repoRoot, rel), path.join(copyRoot, rel));
  }
  await writeFile(path.join(work, "config.json"), '{"hello":"world"}\n');

  // Unrelated user edit in packages/tooldrawer/src/shared/connectors.js MUST survive default-manifest add-model.
  const pkgConnectors = path.join(copyRoot, "packages/tooldrawer/src/shared/connectors.js");
  const marker = "// PREEXISTING USER EDIT IN CLI SHARED CONNECTORS\n";
  await writeFile(pkgConnectors, marker + await readFile(pkgConnectors, "utf8"));

  const addModel = path.join(copyRoot, "scripts/add-model.mjs");
  const r1 = spawnSync(process.execPath, [
    addModel, "example/tiny-pin", "--revision", COMMIT, "--files", "config.json",
    "--from", work, "--out", path.join(work, "stage1"),
  ], { cwd: copyRoot, encoding: "utf8" });
  assert.equal(r1.status, 0, r1.stdout + r1.stderr);
  assert.match(await readFile(pkgConnectors, "utf8"), /PREEXISTING USER EDIT/, "Unrelated shared/connectors.js edit must be preserved");
  assert.equal(
    await readFile(path.join(copyRoot, "src/tools/model-files.json"), "utf8"),
    await readFile(path.join(copyRoot, "packages/tooldrawer/src/shared/model-files.json"), "utf8"),
  );

  // Duplicate telemetry label collision (`tiny-pin` vs `tiny_pin`) must fail BEFORE mutating model-files.json or model-labels.js.
  const manifestBefore = await readFile(path.join(copyRoot, "src/tools/model-files.json"), "utf8");
  const labelsBefore = await readFile(path.join(copyRoot, "src/telemetry/model-labels.js"), "utf8");
  const r2 = spawnSync(process.execPath, [
    addModel, "example/tiny_pin", "--revision", COMMIT, "--files", "config.json",
    "--from", work, "--out", path.join(work, "stage2"),
  ], { cwd: copyRoot, encoding: "utf8" });
  assert.equal(r2.status, 1);
  assert.match(r2.stderr, /duplicate label tiny-pin-0123456/);
  assert.equal(await readFile(path.join(copyRoot, "src/tools/model-files.json"), "utf8"), manifestBefore, "model-files.json must remain clean");
  assert.equal(await readFile(path.join(copyRoot, "src/telemetry/model-labels.js"), "utf8"), labelsBefore, "model-labels.js must remain clean");
});

test("--check allows optional boolean mirror flag and rejects non-boolean values", () => {
  const file = { bytes: 1, parts: ["x".repeat(43) + "="], sha256: "a".repeat(64) };
  assert.deepEqual(checkManifest({ m: { revision: COMMIT, mirror: false, files: { f: file } } }), []);
  assert.deepEqual(checkManifest({ m: { revision: COMMIT, mirror: true, files: { f: file } } }), []);
  assert.deepEqual(checkManifest({ m: { revision: COMMIT, mirror: "yes", files: { f: file } } }), ["m: mirror must be true or false"]);
});

test("--converted pins a file we made by its hash, with the mirror as its only address", async t => {
  assert.equal(MIRROR, MIRROR_PREFIX, "the converted pin and the delivery code must name the same mirror");
  const { dir, out } = await sandbox(t), io = quiet();
  const from = path.join(dir, "made"), manifest = path.join(dir, "origins.json");
  await mkdir(from);
  const data = randomBytes(5000);
  await writeFile(path.join(from, "model.onnx"), data);
  const args = ["--converted", "--from", from, "--files", "model.onnx", "--key", "find-pitch-int8", "--manifest", manifest, "--out", out];
  assert.equal(await main(args, io), 0, io.out.join("\n"));
  const pin = JSON.parse(await readFile(manifest, "utf8"))["find-pitch-int8"], entry = reference(data);
  assert.deepEqual(pin, { base: MIRROR, mirror: true, files: { [entry.sha256 + ".bin"]: entry } });

  assert.notEqual(await main([...args, "--revision", COMMIT], quiet()), 0, "a converted file has no upstream revision");
  assert.notEqual(await main(args.filter(a => a !== "--manifest" && a !== manifest), quiet()), 0, "a tool keeps its own pins");
});
