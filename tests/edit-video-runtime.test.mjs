// The files Edit Video's worker loads by name (scripts/edit-video-runtime.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "acorn";
import { BUNDLE_SHA256, bundleWorker, FILES, libraryVersion, MAX_ASSET_BYTES, ORT_FILES, OUT, TRANSFORMERS_COMMIT, writeRuntime } from "../scripts/edit-video-runtime.mjs";
import { uiSources } from "../scripts/ui-sources.mjs";
import { videoRuntimeType } from "../src/worker/video-runtime.js";

const read = file => readFileSync(new URL("../" + file, import.meta.url), "utf8");
const built = existsSync(path.join(OUT, "worker.js"));

test("the runtime is pinned, built with the UI and kept out of Git", () => {
  assert.match(TRANSFORMERS_COMMIT, /^[0-9a-f]{40}$/);
  assert.match(BUNDLE_SHA256, /^[0-9a-f]{64}$/);
  assert.match(JSON.parse(read("package.json")).scripts["build:ui"], /node scripts\/edit-video-runtime\.mjs/);
  assert.ok(read(".gitignore").split("\n").includes("public/edit-video-runtime/"));
  // worker.js?v=<build> is cached for good, so its bundler is part of the build id.
  assert.ok(uiSources(fileURLToPath(new URL("../", import.meta.url))).includes("scripts/edit-video-runtime.mjs"));
});

test("the Worker route serves every runtime file", () => {
  for (const name of FILES) assert.ok(videoRuntimeType("/edit-video-runtime/" + name), name);
});

test("writeRuntime refuses a linked output folder before cleaning it", t => {
  const root = mkdtempSync(path.join(tmpdir(), "td-runtime-link-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const shared = mkdtempSync(path.join(root, "shared-"));
  const out = path.join(root, "video-runtime");
  writeFileSync(path.join(shared, "sentinel.bin"), "keep");
  symlinkSync(shared, out, "junction");
  // The CLI build supplies a directory URL with a trailing separator.
  assert.throws(() => writeRuntime({ "worker.js": Buffer.from("one") }, out + path.sep), /symlink/);
  assert.deepEqual(readdirSync(shared), ["sentinel.bin"]);
  assert.equal(readFileSync(path.join(shared, "sentinel.bin"), "utf8"), "keep");
});

test("writeRuntime removes old files, skips unchanged ones and refuses an asset Cloudflare would", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "td-video-runtime-"));
  try {
    writeFileSync(path.join(dir, "old.wasm"), "old");
    writeRuntime({ "worker.js": Buffer.from("one"), "b.mjs": Buffer.from("two") }, dir);
    assert.deepEqual(readdirSync(dir).sort(), ["b.mjs", "worker.js"]);
    const before = statSync(path.join(dir, "worker.js"), { bigint: true }).mtimeNs;
    writeRuntime({ "worker.js": Buffer.from("one"), "b.mjs": Buffer.from("new") }, dir);
    assert.equal(statSync(path.join(dir, "worker.js"), { bigint: true }).mtimeNs, before);
    assert.equal(readFileSync(path.join(dir, "b.mjs"), "utf8"), "new");
    assert.throws(() => writeRuntime({ "worker.js": Buffer.alloc(MAX_ASSET_BYTES + 1) }, dir), /Cloudflare takes at most/);
    assert.equal(readFileSync(path.join(dir, "worker.js"), "utf8"), "one");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the worker bundle is one file that finds its libraries from its own address", async () => {
  const code = (await bundleWorker()).toString();
  assert.match(code, /import\.meta\.url/);
  for (const name of ["transformers.min.js", "ort.wasm.min.mjs"]) assert.ok(code.includes(name), name);
  assert.deepEqual(parse(code, { ecmaVersion: "latest", sourceType: "module" }).body.filter(node => node.source), []);
  assert.ok(!code.includes(process.cwd()), "no local paths");
});

test("every video worker names its libraries by version only when its own address has one", async () => {
  const version = libraryVersion();
  assert.match(version, /^[0-9a-f]{12}$/);
  for (const tool of ["edit-video", "reframe-video", "find-moments", "identify-speakers", "remove-music"]) {
    const code = (await bundleWorker(fileURLToPath(new URL(`../src/tools/${tool}/worker.js`, import.meta.url)))).toString();
    assert.ok(code.includes(version), tool);
    // No name may be joined to its folder without going through libraryName().
    const calls = [...code.matchAll(/import\(\w+\+[^;]{0,60}/g)];
    assert.ok(calls.length, tool);
    for (const [call] of calls) assert.match(call, /^import\(\w+\+\w+\(/, tool);
    // The .mjs and .wasm names are often put together before they are used.
    assert.doesNotMatch(code, /(?<![\w(])\w+\+"[^"]*\.(?:mjs|wasm)"/, tool);
  }
  const { libraryName } = await import("../src/tools/video-libraries.js");
  assert.equal(libraryName("a.mjs", "https://example.com/worker.js?v=1"), "a.mjs");
  globalThis.__VIDEO_LIBRARIES__ = "abc";
  try {
    assert.equal(libraryName("a.mjs", "https://example.com/worker.js?v=1"), "a.mjs?v=abc");
    assert.equal(libraryName("a.mjs", "https://example.com/worker.js"), "a.mjs");
  } finally { delete globalThis.__VIDEO_LIBRARIES__; }
});

test("the built folder holds the pinned library and one shared processor runtime", { skip: !built && "run npm run build:ui first" }, () => {
  assert.deepEqual(readdirSync(OUT).sort(), [...FILES].sort());
  for (const name of FILES) assert.ok(statSync(path.join(OUT, name)).size <= MAX_ASSET_BYTES, name);
  const library = readFileSync(path.join(OUT, "transformers.min.js"));
  assert.equal(createHash("sha256").update(library).digest("hex"), BUNDLE_SHA256);
  const code = library.toString();
  assert.ok(code.includes("cohere_asr_v2") && code.includes("transcript_mode"), "verbatim Cohere Transcribe 2 support");
  // parse() throws on a syntax error. A static import here stops Firefox in a chat that allows only
  // blob: workers, so the library asks for the one shared runtime with import().
  const statics = parse(code, { ecmaVersion: "latest", sourceType: "module" }).body.filter(node => node.source);
  assert.deepEqual(statics.map(node => node.source.value), []);
  // It passes on its own version, so the worker and the library open one copy of the runtime.
  assert.deepEqual(code.match(/\bimport\([^)]*\)[^)]*\)[^)]*\)/g), ['import(new URL("./ort.wasm.min.mjs"+new URL(import.meta.url).search,import.meta.url).href)']);
  for (const name of ORT_FILES) {
    assert.deepEqual(readFileSync(path.join(OUT, name)), readFileSync(new URL("../node_modules/onnxruntime-web/dist/" + name, import.meta.url)), name);
  }
});
