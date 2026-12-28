// Focused unit and end-to-end tests for scripts/build-cache.mjs and scripts/build-html.mjs:
// env invalidation, dirty assets, edits, deletion, partial writes, TOCTOU/ABA, lock safety and parallel use.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { brotliCompressSync, brotliDecompressSync, constants as zlibConstants } from "node:zlib";
import {
  LOCK_REL,
  MANIFEST_REL,
  atomicWriteFile,
  buildFingerprint,
  canSkipBuild,
  cleanStaleTempFiles,
  isCacheDisabled,
  isForceBuild,
  isSafeRel,
  readBuildManifest,
  readVerifiedBrotli,
  removeBuildManifest,
  retryFreshBuild,
  syncOutputMtimeOnSkip,
  trustedBrotliMap,
  withBuildLock,
  writeBuildManifest,
} from "../scripts/build-cache.mjs";
import { GENERATED_CHUNK, STATIC_DIR, writeStaticFiles } from "../scripts/build-html.mjs";
import { sourceDigest, sourceHash, uiSources } from "../scripts/ui-sources.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sha256 = data => crypto.createHash("sha256").update(data).digest("hex");
const TEST_RUNTIME = "bun:1.4.4:test";
const TEST_PLATFORM = "darwin:arm64";

function resolveNodeModules() {
  const candidates = [
    path.join(REPO_ROOT, "node_modules"),
    ...(process.env.NODE_PATH ? process.env.NODE_PATH.split(path.delimiter).filter(Boolean) : []),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, "three/LICENSE"))) return dir;
  }
  return null;
}

const NODE_MODULES_DIR = resolveNodeModules();
const HAS_BUN = spawnSync("bun", ["--version"], { encoding: "utf8" }).status === 0;
const E2E_SKIP = !HAS_BUN ? "bun is not available" : !NODE_MODULES_DIR ? "node_modules with three is not available" : false;

function makeTempDir(t, prefix) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeMiniCacheRoot(t) {
  const dir = makeTempDir(t, "td-bcache-unit-");
  fs.mkdirSync(path.join(dir, "src/worker"), { recursive: true });
  fs.mkdirSync(path.join(dir, "src/home/chapters/open/assets"), { recursive: true });
  fs.mkdirSync(path.join(dir, "src/tools"), { recursive: true });
  fs.mkdirSync(path.join(dir, "public/art/apps"), { recursive: true });
  fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
  fs.mkdirSync(path.join(dir, "node_modules/three/build"), { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "td-test", version: "1.0.0" }));
  fs.writeFileSync(path.join(dir, "server.json"), JSON.stringify({ repository: { url: "https://example.com/repo" } }));
  fs.writeFileSync(path.join(dir, "src/guides.js"), "export const guides = {};\n");
  fs.writeFileSync(path.join(dir, "src/examples.js"), "export const examples = {};\n");
  fs.writeFileSync(path.join(dir, "scripts/args.mjs"), "export const isMain = () => false;\n");
  fs.writeFileSync(path.join(dir, "scripts/build-cache.mjs"), "// cache-v1\n");
  fs.writeFileSync(path.join(dir, "node_modules/three/LICENSE"), "MIT-TEST-LICENSE\n");
  fs.writeFileSync(path.join(dir, "node_modules/three/build/three.module.js"), "export const THREE = 1;\n");
  fs.writeFileSync(path.join(dir, "public/art/apps/openai.svg"), "<svg></svg>");
  fs.writeFileSync(path.join(dir, "src/home/chapters/open/assets/pic.webp"), Buffer.from([1, 2, 3, 4]));
  fs.writeFileSync(path.join(dir, "public/favicon.svg"), "<svg/>");

  const chunkRel = "public/chunk-abc12345.js";
  const htmlRel = "src/worker/html.generated.js";
  const jsVer = "111111111111";
  const jsData = "export const hello = 'world'; const repeated = 'tooldrawer-brotli-level-check';\n".repeat(40);
  const jsBr = brotliCompressSync(jsData);
  const homeRel = `public/${STATIC_DIR}/home/deadbeef.webp`;
  const guideRel = `public/${STATIC_DIR}/222222222222/guides/voice.json`;
  const jsRel = `public/${STATIC_DIR}/${jsVer}/tools.js`;
  const jsBrRel = `${jsRel}.br`;

  fs.writeFileSync(path.join(dir, htmlRel), "export const APP_BUILD = 'aaaaaaaaaaaa';\n");
  fs.writeFileSync(path.join(dir, chunkRel), "export const c = 1;\n");
  fs.mkdirSync(path.dirname(path.join(dir, jsRel)), { recursive: true });
  fs.writeFileSync(path.join(dir, jsRel), jsData);
  fs.writeFileSync(path.join(dir, jsBrRel), jsBr);
  fs.mkdirSync(path.dirname(path.join(dir, homeRel)), { recursive: true });
  fs.writeFileSync(path.join(dir, homeRel), Buffer.from([9, 8, 7, 6]));
  fs.mkdirSync(path.dirname(path.join(dir, guideRel)), { recursive: true });
  fs.writeFileSync(path.join(dir, guideRel), JSON.stringify({ title: "Voice" }));

  const appBuild = "aaaaaaaaaaaa";
  const key = buildFingerprint(appBuild, dir, { env: {}, cwd: dir, runtime: TEST_RUNTIME, platform: TEST_PLATFORM, sourceDigestHex: "0".repeat(64) });
  const trackedRels = [htmlRel, chunkRel, jsRel, jsBrRel, homeRel, guideRel];
  writeBuildManifest({
    root: dir, key, appBuild, runtime: TEST_RUNTIME, platform: TEST_PLATFORM,
    hash: "12345678", htmlKb: "10.0", chunkNames: ["chunk-abc12345.js"], trackedRels,
  });
  return { dir, appBuild, key, htmlRel, chunkRel, jsRel, jsBrRel, homeRel, guideRel, jsData };
}

function flipSameSizeByte(filePath) {
  const buf = Buffer.from(fs.readFileSync(filePath));
  assert.ok(buf.length > 0, `expected non-empty file at ${filePath}`);
  buf[buf.length - 1] = buf[buf.length - 1] ^ 0x01;
  fs.writeFileSync(filePath, buf);
}

function makeBuildSandbox(t) {
  const dir = makeTempDir(t, "td-build-e2e-");
  for (const name of ["src", "scripts", "package.json", "package-lock.json", "server.json"]) {
    fs.cpSync(path.join(REPO_ROOT, name), path.join(dir, name), { recursive: true });
  }
  fs.mkdirSync(path.join(dir, "public/art"), { recursive: true });
  fs.cpSync(path.join(REPO_ROOT, "public/art/apps"), path.join(dir, "public/art/apps"), { recursive: true });
  for (const name of ["public/fonts", "public/page"]) fs.cpSync(path.join(REPO_ROOT, name), path.join(dir, name), { recursive: true });
  fs.writeFileSync(path.join(dir, "public/favicon.svg"), "<svg/>");
  fs.symlinkSync(NODE_MODULES_DIR, path.join(dir, "node_modules"));
  return dir;
}

function cleanBuildEnv(extra = {}) {
  const env = { ...process.env };
  for (const k of [
    "TOOLDRAWER_FORCE_BUILD", "TOOLDRAWER_BUILD_CACHE", "TOOLDRAWER_BUILD_RETRY",
    "NODE_ENV", "NODE_OPTIONS", "ESBUILD_BINARY_PATH", "BUN_OPTIONS", "BUN_ENV", "BUN_DEBUG",
  ]) {
    delete env[k];
  }
  for (const k of Object.keys(env)) {
    if (/^BUN_(?:CONFIG_|FEATURE_FLAG_|TRANSPILER_|RUNTIME_)/.test(k)) delete env[k];
  }
  for (const [k, v] of Object.entries(extra)) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  return env;
}

function runBuildSync(dir, { args = [], env = {} } = {}) {
  const t0 = performance.now();
  const res = spawnSync("bun", ["scripts/build-html.mjs", ...args], {
    cwd: dir, encoding: "utf8", env: cleanBuildEnv(env),
  });
  return { status: res.status, ms: performance.now() - t0, stdout: res.stdout, stderr: res.stderr };
}

function runBuildAsync(dir, { args = [], env = {} } = {}) {
  return new Promise(resolve => {
    const t0 = performance.now();
    const child = spawn("bun", ["scripts/build-html.mjs", ...args], { cwd: dir, env: cleanBuildEnv(env) });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", d => { stdout += d; });
    child.stderr.on("data", d => { stderr += d; });
    child.on("close", status => resolve({ status, ms: performance.now() - t0, stdout, stderr }));
  });
}

async function waitForFile(filePath, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(filePath)) return true;
    await delay(10);
  }
  return false;
}

function snapshotBuildOutputs(dir) {
  const out = {};
  const add = rel => {
    const data = fs.readFileSync(path.join(dir, rel));
    out[rel] = { size: data.length, sha256: sha256(data) };
  };
  add("src/worker/html.generated.js");
  for (const name of fs.readdirSync(path.join(dir, "public")).sort()) {
    if (GENERATED_CHUNK.test(name)) add(`public/${name}`);
  }
  const walk = relDir => {
    const entries = fs.readdirSync(path.join(dir, relDir), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      const rel = `${relDir}/${ent.name}`;
      if (ent.isDirectory()) walk(rel);
      else add(rel);
    }
  };
  walk(`public/${STATIC_DIR}`);
  return out;
}

test("uiSources keeps build-cache out of APP_BUILD while sourceHash matches sourceDigest prefix", () => {
  const files = uiSources(REPO_ROOT);
  assert.equal(files.includes("scripts/build-cache.mjs"), false, "build-cache.mjs stays out of uiSources to avoid APP_BUILD churn");
  assert.ok(files.includes("src/guides.js") && files.includes("src/examples.js"));
  const digest = sourceDigest(REPO_ROOT, files);
  assert.match(digest, /^[0-9a-f]{64}$/);
  assert.equal(sourceHash(REPO_ROOT, files), digest.slice(0, 12));
});

test("env flags, path checks and buildFingerprint invalidate on env, BUN_*, hoisted deps and extra inputs", t => {
  assert.equal(isForceBuild({ force: false, env: {} }), false);
  assert.equal(isForceBuild({ force: true, env: {} }), true);
  for (const val of ["1", "true", "TRUE", "yes"]) assert.equal(isForceBuild({ env: { TOOLDRAWER_FORCE_BUILD: val } }), true, val);
  for (const val of ["0", "false", "", "no"]) assert.equal(isForceBuild({ env: { TOOLDRAWER_FORCE_BUILD: val } }), false, val);
  for (const val of ["0", "false", "OFF", "no"]) {
    assert.equal(isCacheDisabled({ TOOLDRAWER_BUILD_CACHE: val }), true, val);
    assert.equal(isForceBuild({ env: { TOOLDRAWER_BUILD_CACHE: val } }), true, val);
  }
  assert.equal(isCacheDisabled({ TOOLDRAWER_BUILD_CACHE: "" }), false);
  for (const bad of ["", ".", "./a", "a//b", "a/", "/a", "a\\b", "../x"]) assert.equal(isSafeRel(bad), false, bad);
  assert.equal(isSafeRel("public/static/abc/tools.js"), true);

  const { dir, appBuild } = makeMiniCacheRoot(t);
  const baseOpts = { env: {}, cwd: dir, runtime: TEST_RUNTIME, platform: TEST_PLATFORM, sourceDigestHex: "a".repeat(64) };
  const baseKey = buildFingerprint(appBuild, dir, baseOpts);

  // Unrelated volatile env vars do not bust the fingerprint.
  assert.equal(buildFingerprint(appBuild, dir, { ...baseOpts, env: { QA_PORT: "8999", TERM: "xterm" } }), baseKey);

  // Relevant env vars (including BUN_OPTIONS / BUN_CONFIG_*), runtime, platform, relative NODE_PATH and cwd license MUST invalidate.
  const depParent = makeTempDir(t, "td-dep-parent-");
  fs.mkdirSync(path.join(depParent, "deps-a/mediabunny"), { recursive: true });
  fs.mkdirSync(path.join(depParent, "deps-b/mediabunny"), { recursive: true });
  fs.writeFileSync(path.join(depParent, "deps-a/mediabunny/package.json"), JSON.stringify({ name: "mediabunny", version: "1.0.0" }));
  fs.writeFileSync(path.join(depParent, "deps-b/mediabunny/package.json"), JSON.stringify({ name: "mediabunny", version: "1.0.1" }));
  const altCwd = makeTempDir(t, "td-alt-cwd-");
  fs.mkdirSync(path.join(altCwd, "node_modules/three"), { recursive: true });
  fs.writeFileSync(path.join(altCwd, "node_modules/three/LICENSE"), "DIFFERENT-CWD-LICENSE\n");

  const envVariants = [
    ["FLUX development preview", { ...baseOpts, env: { TOOLDRAWER_FLUX_DEV: "1" } }],
    ["NODE_ENV empty", { ...baseOpts, env: { NODE_ENV: "" } }],
    ["NODE_ENV production", { ...baseOpts, env: { NODE_ENV: "production" } }],
    ["NODE_ENV development", { ...baseOpts, env: { NODE_ENV: "development" } }],
    ["relative NODE_PATH deps-a", { ...baseOpts, cwd: depParent, env: { NODE_PATH: "deps-a" } }],
    ["relative NODE_PATH deps-b", { ...baseOpts, cwd: depParent, env: { NODE_PATH: "deps-b" } }],
    ["NODE_OPTIONS", { ...baseOpts, env: { NODE_OPTIONS: "--max-old-space-size=2048" } }],
    ["BUN_OPTIONS", { ...baseOpts, env: { BUN_OPTIONS: "--preload=/tmp/hook.mjs" } }],
    ["BUN_CONFIG_*", { ...baseOpts, env: { BUN_CONFIG_VERBOSE_FETCH: "curl" } }],
    ["ESBUILD_BINARY_PATH", { ...baseOpts, env: { ESBUILD_BINARY_PATH: "/custom/esbuild" } }],
    ["runtime version", { ...baseOpts, runtime: "bun:1.4.5:r2" }],
    ["platform", { ...baseOpts, platform: "linux:x64" }],
    ["cwd three license", { ...baseOpts, cwd: altCwd }],
  ];
  const seen = new Set([baseKey]);
  for (const [label, opts] of envVariants) {
    const k = buildFingerprint(appBuild, dir, opts);
    assert.ok(!seen.has(k), `expected distinct fingerprint for ${label}`);
    seen.add(k);
  }

  // Hoisted parent ../node_modules dependency changes MUST invalidate (monorepo/worktree layout).
  const hoistOuter = makeTempDir(t, "td-hoist-");
  const hoistChild = path.join(hoistOuter, "sub");
  fs.mkdirSync(path.join(hoistOuter, "node_modules/mediabunny"), { recursive: true });
  fs.mkdirSync(hoistChild, { recursive: true });
  fs.writeFileSync(path.join(hoistOuter, "node_modules/mediabunny/package.json"), JSON.stringify({ name: "mediabunny", version: "1.0.0" }));
  const h1 = buildFingerprint(appBuild, hoistChild, { ...baseOpts, cwd: hoistChild });
  fs.writeFileSync(path.join(hoistOuter, "node_modules/mediabunny/package.json"), JSON.stringify({ name: "mediabunny", version: "2.0.0" }));
  const h2 = buildFingerprint(appBuild, hoistChild, { ...baseOpts, cwd: hoistChild });
  assert.notEqual(h2, h1, "hoisted parent node_modules change must invalidate fingerprint");

  // Editing or deleting each extra build input (including build-cache.mjs, bunfig.toml, three.module.js, src/tools non-JS) MUST invalidate.
  const mutateAndCheck = (label, fn) => {
    const before = buildFingerprint(appBuild, dir, baseOpts);
    fn();
    const after = buildFingerprint(appBuild, dir, baseOpts);
    assert.notEqual(after, before, `expected fingerprint change for ${label}`);
  };
  mutateAndCheck("scripts/build-cache.mjs", () => fs.appendFileSync(path.join(dir, "scripts/build-cache.mjs"), "// v2\n"));
  mutateAndCheck("package.json version", () => fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "td-test", version: "1.0.1" })));
  mutateAndCheck("server.json", () => fs.writeFileSync(path.join(dir, "server.json"), JSON.stringify({ repository: { url: "https://example.com/v2" } })));
  mutateAndCheck("src/guides.js", () => fs.appendFileSync(path.join(dir, "src/guides.js"), "// changed\n"));
  mutateAndCheck("src/examples.js", () => fs.appendFileSync(path.join(dir, "src/examples.js"), "// changed\n"));
  mutateAndCheck("scripts/args.mjs", () => fs.appendFileSync(path.join(dir, "scripts/args.mjs"), "// changed\n"));
  mutateAndCheck("bunfig.toml add", () => fs.writeFileSync(path.join(dir, "bunfig.toml"), "[run]\nsilent = true\n"));
  mutateAndCheck("three.module.js patch (H14r)", () => fs.appendFileSync(path.join(dir, "node_modules/three/build/three.module.js"), "\nexport const PATCH = 2;\n"));
  mutateAndCheck("public/art/apps/openai.svg", () => fs.writeFileSync(path.join(dir, "public/art/apps/openai.svg"), "<svg id='x'></svg>"));
  mutateAndCheck("public font add", () => { fs.mkdirSync(path.join(dir, "public/fonts")); fs.writeFileSync(path.join(dir, "public/fonts/inter.woff2"), Buffer.from([1])); });
  mutateAndCheck("public font edit", () => fs.writeFileSync(path.join(dir, "public/fonts/inter.woff2"), Buffer.from([2])));
  mutateAndCheck("home binary asset edit", () => fs.writeFileSync(path.join(dir, "src/home/chapters/open/assets/pic.webp"), Buffer.from([5, 6, 7, 8])));
  mutateAndCheck("home non-webp asset add", () => fs.writeFileSync(path.join(dir, "src/home/chapters/open/assets/banner.avif"), Buffer.from([1, 2])));
  mutateAndCheck("home asset delete", () => fs.rmSync(path.join(dir, "src/home/chapters/open/assets/banner.avif")));
  mutateAndCheck("src/tools binary asset add (H09)", () => fs.writeFileSync(path.join(dir, "src/tools/extra.wasm"), Buffer.from([0, 97, 115, 109])));
  mutateAndCheck("three LICENSE delete", () => fs.rmSync(path.join(dir, "node_modules/three/LICENSE")));

  // macOS Finder .DS_Store inside src/home does not spuriously invalidate.
  const beforeDs = buildFingerprint(appBuild, dir, baseOpts);
  fs.writeFileSync(path.join(dir, "src/home/.DS_Store"), "finder");
  assert.equal(buildFingerprint(appBuild, dir, baseOpts), beforeDs);
});

test("canSkipBuild rejects corruption, stale assets, temp leftovers, symlinks, runtime mismatch and partial manifests", t => {
  const check = (fn, override = {}) => {
    const state = makeMiniCacheRoot(t);
    const { dir, appBuild, key } = state;
    const baseArgs = { root: dir, appBuild, key, runtime: TEST_RUNTIME, platform: TEST_PLATFORM, generatedChunkRe: GENERATED_CHUNK, staticDir: STATIC_DIR };
    assert.ok(canSkipBuild(baseArgs), "baseline valid");
    fn(state);
    return canSkipBuild({ ...baseArgs, ...override });
  };

  // Unrelated tracked public file does not invalidate cache.
  assert.ok(check(({ dir }) => fs.writeFileSync(path.join(dir, "public/favicon.svg"), "<svg id='new'/>")));

  // Runtime or platform mismatch MUST invalidate.
  assert.equal(check(() => {}, { runtime: "bun:1.4.5:other" }), null, "runtime mismatch");
  assert.equal(check(() => {}, { platform: "linux:x64" }), null, "platform mismatch");

  // Same-size 1-byte flip in every tracked output class MUST invalidate.
  assert.equal(check(({ dir, htmlRel }) => flipSameSizeByte(path.join(dir, htmlRel))), null, "flipped html.generated.js");
  assert.equal(check(({ dir, chunkRel }) => flipSameSizeByte(path.join(dir, chunkRel))), null, "flipped chunk");
  assert.equal(check(({ dir, jsRel }) => flipSameSizeByte(path.join(dir, jsRel))), null, "flipped static js");
  assert.equal(check(({ dir, jsBrRel }) => flipSameSizeByte(path.join(dir, jsBrRel))), null, "flipped static .br");
  assert.equal(check(({ dir, homeRel }) => flipSameSizeByte(path.join(dir, homeRel))), null, "flipped home media");
  assert.equal(check(({ dir, guideRel }) => flipSameSizeByte(path.join(dir, guideRel))), null, "flipped guide json");

  // Extra stale chunks, files, temp leftovers, or directories MUST invalidate.
  assert.equal(check(({ dir }) => fs.writeFileSync(path.join(dir, "public/chunk-stale999.js"), "x")), null, "extra chunk");
  assert.equal(check(({ dir }) => fs.writeFileSync(path.join(dir, "public/panel-legacy01.js"), "x")), null, "extra legacy panel");
  assert.equal(check(({ dir }) => fs.writeFileSync(path.join(dir, "public/.build-html-file-123-abc.tmp"), "x")), null, "stranded temp in public");
  assert.equal(check(({ dir }) => fs.writeFileSync(path.join(dir, `public/${STATIC_DIR}/stray.txt`), "x")), null, "extra static file");
  assert.equal(check(({ dir }) => fs.mkdirSync(path.join(dir, `public/${STATIC_DIR}/000000000000`), { recursive: true })), null, "extra empty static dir");
  assert.equal(check(({ dir }) => fs.writeFileSync(path.join(dir, `public/${STATIC_DIR}/home/stale.png`), "x")), null, "extra home asset");

  // Symlinks replacing outputs MUST invalidate.
  assert.equal(check(({ dir, htmlRel }) => {
    const decoy = path.join(dir, "decoy.js");
    fs.copyFileSync(path.join(dir, htmlRel), decoy);
    fs.rmSync(path.join(dir, htmlRel));
    fs.symlinkSync(decoy, path.join(dir, htmlRel));
  }), null, "symlinked html.generated.js");
  assert.equal(check(({ dir, jsRel }) => {
    const decoy = path.join(dir, "decoy-tools.js");
    fs.copyFileSync(path.join(dir, jsRel), decoy);
    fs.rmSync(path.join(dir, jsRel));
    fs.symlinkSync(decoy, path.join(dir, jsRel));
  }), null, "symlinked static file");

  // Deletions, planted manifest directory, and truncated/malformed manifests MUST invalidate.
  assert.equal(check(({ dir, chunkRel }) => fs.rmSync(path.join(dir, chunkRel))), null, "deleted chunk");
  assert.equal(check(({ dir, jsBrRel }) => fs.rmSync(path.join(dir, jsBrRel))), null, "deleted .br");
  assert.equal(check(({ dir }) => fs.rmSync(path.join(dir, `public/${STATIC_DIR}`), { recursive: true, force: true })), null, "deleted static dir");
  assert.equal(check(({ dir }) => {
    fs.rmSync(path.join(dir, MANIFEST_REL), { force: true });
    fs.mkdirSync(path.join(dir, MANIFEST_REL), { recursive: true });
  }), null, "directory planted at manifest");
  assert.equal(check(({ dir }) => fs.writeFileSync(path.join(dir, MANIFEST_REL), '{"v":2,"key":"trun')), null, "truncated manifest");
  assert.equal(check(({ dir }) => {
    const m = JSON.parse(fs.readFileSync(path.join(dir, MANIFEST_REL), "utf8"));
    m.v = 999;
    fs.writeFileSync(path.join(dir, MANIFEST_REL), JSON.stringify(m));
  }), null, "wrong manifest version");
  assert.equal(check(({ dir }) => {
    const m = JSON.parse(fs.readFileSync(path.join(dir, MANIFEST_REL), "utf8"));
    m.files["../escape.js"] = { size: 1, sha256: "0".repeat(64) };
    fs.writeFileSync(path.join(dir, MANIFEST_REL), JSON.stringify(m));
  }), null, "unsafe relative path in manifest");
});

test("readVerifiedBrotli, trustedBrotliMap and writeStaticFiles reject tampered .br, validate routes and avoid ENOENT under concurrent reads", async t => {
  const state = makeMiniCacheRoot(t);
  const { dir, jsRel, jsBrRel, jsData } = state;
  const manifest = readBuildManifest(dir);
  assert.equal(trustedBrotliMap(manifest, { runtime: "bun:9.9.9:x", platform: TEST_PLATFORM }), null, "runtime mismatch disables .br reuse");
  assert.equal(trustedBrotliMap(manifest, { runtime: TEST_RUNTIME, platform: "linux:x64" }), null, "platform mismatch disables .br reuse");

  const trusted = trustedBrotliMap(manifest, { runtime: TEST_RUNTIME, platform: TEST_PLATFORM });
  const routeFile = jsRel.slice("public".length);
  const entry = trusted.get(routeFile);
  assert.ok(entry);

  const plainPath = path.join(dir, jsRel);
  const brPath = path.join(dir, jsBrRel);
  const goodBr = fs.readFileSync(brPath);
  assert.ok(readVerifiedBrotli(plainPath, brPath, jsData, entry)?.equals(goodBr), "valid trusted .br reused");
  assert.equal(readVerifiedBrotli(plainPath, brPath, jsData, null), null, "untrusted .br not reused");

  fs.writeFileSync(brPath, Buffer.from("not-valid-brotli"));
  assert.equal(readVerifiedBrotli(plainPath, brPath, jsData, entry), null, "corrupt .br rejected");

  fs.writeFileSync(brPath, Buffer.concat([goodBr, Buffer.from("TRAILING")]));
  assert.equal(readVerifiedBrotli(plainPath, brPath, jsData, entry), null, "trailing-junk .br rejected");

  const level0 = brotliCompressSync(jsData, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 0 } });
  assert.equal(brotliDecompressSync(level0).toString(), jsData);
  assert.notEqual(sha256(level0), sha256(goodBr), "fixture must produce distinct level-0 vs default brotli bytes");
  fs.writeFileSync(brPath, level0);
  assert.equal(readVerifiedBrotli(plainPath, brPath, jsData, entry), null, "level-0 tampered .br rejected");

  // writeStaticFiles recompresses tampered .br cleanly AND rejects bad chunk/version/route (including backslash) before deleting prior files.
  const pubDir = path.join(dir, "public");
  const ver = "111111111111";
  writeStaticFiles({
    chunks: { "/chunk-abc12345.js": "export const c = 1;\n" },
    design: {},
    versioned: { "/tools.js": { version: ver, data: jsData, type: "js" } },
  }, pubDir, { trustedBrotli: trusted, stagingParent: path.join(dir, "dist") });
  assert.equal(sha256(fs.readFileSync(brPath)), sha256(goodBr), "rebuilt .br matches fresh default-quality brotli");

  assert.throws(() => writeStaticFiles({ chunks: { "/../escape.js": "bad" }, design: {}, versioned: {} }, pubDir), /Unexpected chunk/);
  assert.throws(() => writeStaticFiles({ chunks: {}, design: {}, versioned: { "/..\\escape.js": { version: ver, data: "x", type: "js" } } }, pubDir), /Unexpected route/);
  assert.ok(fs.existsSync(path.join(pubDir, "chunk-abc12345.js")), "validation error leaves prior chunks intact");
  assert.ok(fs.existsSync(brPath), "validation error leaves prior static files intact");

  // Missing publicDir with empty chunks succeeds cleanly.
  const freshPub = path.join(makeTempDir(t, "td-fresh-pub-"), "public");
  writeStaticFiles({ chunks: {}, design: {}, versioned: {} }, freshPub);
  assert.equal(fs.existsSync(freshPub), true);

  const outside = makeTempDir(t, "td-outside-");
  fs.mkdirSync(path.join(freshPub, STATIC_DIR), { recursive: true });
  fs.symlinkSync(outside, path.join(freshPub, STATIC_DIR, ver));
  writeStaticFiles({ chunks: {}, design: {}, versioned: { "/tools.js": { version: ver, data: jsData, type: "js" } } }, freshPub);
  assert.deepEqual(fs.readdirSync(outside), []);
  assert.equal(fs.readFileSync(path.join(freshPub, STATIC_DIR, ver, "tools.js"), "utf8"), jsData);

  // H08r concurrent reader stress: 150 in-place static updates must produce ZERO ENOENT on live file.
  const stopFile = path.join(dir, ".stop-reader");
  const readerScript = `
    import fs from "node:fs";
    const [p, stop] = process.argv.slice(1);
    fs.writeSync(1, "READY\\n");
    let ok = 0, enoent = 0, other = 0;
    const deadline = Date.now() + 10_000;
    while (!fs.existsSync(stop) && Date.now() < deadline) {
      try { fs.readFileSync(p); ok++; }
      catch (e) { if (e.code === "ENOENT") enoent++; else other++; }
    }
    fs.writeSync(1, JSON.stringify({ ok, enoent, other }) + "\\n");
  `;
  const reader = spawn(process.execPath, ["--input-type=module", "-e", readerScript, plainPath, stopFile]);
  let rBuf = "";
  await new Promise(resolve => {
    reader.stdout.on("data", d => {
      rBuf += d;
      if (rBuf.includes("READY\n")) resolve();
    });
  });
  for (let i = 0; i < 150; i++) {
    writeStaticFiles({
      chunks: { "/chunk-abc12345.js": "export const c = 1;\n" },
      design: {},
      versioned: { "/tools.js": { version: ver, data: jsData, type: "js" } },
    }, pubDir, { trustedBrotli: trusted, stagingParent: path.join(dir, "dist") });
  }
  fs.writeFileSync(stopFile, "1");
  await new Promise(resolve => reader.on("close", resolve));
  const stats = JSON.parse(rBuf.trim().split("\n").at(-1));
  assert.ok(stats.ok > 0, "concurrent reader must complete reads");
  assert.equal(stats.enoent, 0, `expected 0 ENOENT during 150 publishes, got ${JSON.stringify(stats)}`);
  assert.equal(stats.other, 0);
});

test("atomicWriteFile, removeBuildManifest, syncOutputMtimeOnSkip and cleanStaleTempFiles handle planted dirs, symlinks and leftovers", t => {
  const dir = makeTempDir(t, "td-bcache-atomic-");
  const target = path.join(dir, "real-target.txt");
  const link = path.join(dir, "output.js");
  fs.writeFileSync(target, "DO-NOT-OVERWRITE");
  fs.symlinkSync(target, link);

  atomicWriteFile(link, "new-content", { tmpDir: path.join(dir, "dist") });
  assert.equal(fs.lstatSync(link).isFile(), true);
  assert.equal(fs.lstatSync(link).isSymbolicLink(), false);
  assert.equal(fs.readFileSync(link, "utf8"), "new-content");
  assert.equal(fs.readFileSync(target, "utf8"), "DO-NOT-OVERWRITE");

  // Planted directory at destination (including manifest) is cleanly replaced instead of EISDIR.
  const plantedDir = path.join(dir, MANIFEST_REL);
  fs.mkdirSync(plantedDir, { recursive: true });
  fs.writeFileSync(path.join(plantedDir, "nested.txt"), "x");
  removeBuildManifest(dir);
  assert.equal(fs.existsSync(plantedDir), false);
  fs.mkdirSync(plantedDir, { recursive: true });
  atomicWriteFile(plantedDir, '{"ok":true}', { tmpDir: path.join(dir, "dist") });
  assert.equal(fs.lstatSync(plantedDir).isFile(), true);

  // Symlink planted at public/static is unlinked (target dir preserved) by writeStaticFiles.
  const targetDir = path.join(dir, "outside-dir");
  fs.mkdirSync(targetDir, { recursive: true });
  fs.writeFileSync(path.join(targetDir, "keep.txt"), "keep");
  const pubDir = path.join(dir, "public");
  fs.mkdirSync(pubDir, { recursive: true });
  fs.symlinkSync(targetDir, path.join(pubDir, STATIC_DIR));
  writeStaticFiles({
    chunks: {}, design: {},
    versioned: { "/tools.js": { version: "aaaaaaaaaaaa", data: "fresh", type: "js" } },
  }, pubDir, { stagingParent: path.join(dir, "dist") });
  assert.equal(fs.lstatSync(path.join(pubDir, STATIC_DIR)).isDirectory(), true);
  assert.equal(fs.lstatSync(path.join(pubDir, STATIC_DIR)).isSymbolicLink(), false);
  assert.equal(fs.readFileSync(path.join(targetDir, "keep.txt"), "utf8"), "keep");

  // cleanStaleTempFiles removes dead-PID leftovers across dist/, public/ and src/worker/ while keeping live-PID temps.
  fs.mkdirSync(path.join(dir, "src/worker"), { recursive: true });
  const deadDist = path.join(dir, "dist/.build-html-file-999999999-dead.tmp");
  const deadPub = path.join(dir, "public/.build-html-file-999999999-dead.tmp");
  const deadWorker = path.join(dir, "src/worker/.build-html-file-999999999-dead.tmp");
  const liveTmp = path.join(dir, `dist/.build-html-file-${process.pid}-live.tmp`);
  for (const p of [deadDist, deadPub, deadWorker, liveTmp]) fs.writeFileSync(p, "x");
  cleanStaleTempFiles(dir);
  assert.equal(fs.existsSync(deadDist), false);
  assert.equal(fs.existsSync(deadPub), false);
  assert.equal(fs.existsSync(deadWorker), false);
  assert.equal(fs.existsSync(liveTmp), true);

  // syncOutputMtimeOnSkip also covers build-video-cli.mjs (prevents check:fast staleBuild() loop).
  const htmlPath = path.join(dir, "src/worker/html.generated.js");
  const vidCli = path.join(dir, "scripts/build-video-cli.mjs");
  fs.mkdirSync(path.dirname(vidCli), { recursive: true });
  fs.writeFileSync(htmlPath, "export const A = 1;\n");
  fs.writeFileSync(vidCli, "// cli\n");
  const future = new Date(Date.now() + 5_000);
  fs.utimesSync(vidCli, future, future);
  syncOutputMtimeOnSkip(dir);
  assert.ok(fs.statSync(htmlPath).mtimeMs >= fs.statSync(vidCli).mtimeMs, "html.generated.js mtime must advance past scripts/build-video-cli.mjs");
});

test("withBuildLock serializes, respects corrupt grace and timeout on unremovable/live locks, handles planted reap dirs and signal listeners", async t => {
  const dir = makeTempDir(t, "td-bcache-lock-");
  let active = 0;
  let maxActive = 0;
  const waitedFlags = [];

  await Promise.all(Array.from({ length: 4 }, () => withBuildLock(dir, async ({ waited }) => {
    active++;
    maxActive = Math.max(maxActive, active);
    waitedFlags.push(waited);
    await delay(30);
    active--;
  }, { pollMs: 10 })));
  assert.equal(maxActive, 1, "critical sections must never overlap");
  assert.ok(waitedFlags.includes(true));
  assert.equal(fs.existsSync(path.join(dir, LOCK_REL)), false);

  // Dead-PID lock + planted aged directory at .reap lock are both recovered cleanly under concurrent contenders.
  const lockPath = path.join(dir, LOCK_REL);
  const reapPath = path.join(dir, `${LOCK_REL}.reap`);
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  fs.writeFileSync(lockPath, JSON.stringify({ pid: 999_999_999, startedAt: Date.now(), token: "dead-token" }));
  fs.mkdirSync(reapPath, { recursive: true });
  const past = new Date(Date.now() - 5_000);
  fs.utimesSync(reapPath, past, past);
  let deadOverlap = 0;
  let deadMax = 0;
  await Promise.all(Array.from({ length: 5 }, () => withBuildLock(dir, async () => {
    deadOverlap++;
    deadMax = Math.max(deadMax, deadOverlap);
    await delay(15);
    deadOverlap--;
  }, { corruptGraceMs: 1_000, pollMs: 5 })));
  assert.equal(deadMax, 1);
  assert.equal(fs.existsSync(lockPath), false);
  assert.equal(fs.existsSync(reapPath), false);

  // Fresh corrupt lock MUST be preserved before corruptGraceMs elapses; backdated corrupt lock IS reaped.
  fs.writeFileSync(lockPath, "{truncated");
  await assert.rejects(
    withBuildLock(dir, async () => {}, { timeoutMs: 70, corruptGraceMs: 5_000, pollMs: 10 }),
    /timed out.*build-html\.lock/i
  );
  assert.equal(fs.existsSync(lockPath), true, "fresh corrupt lock must not be reaped before corruptGraceMs");
  fs.utimesSync(lockPath, past, past);
  let ranAfterCorrupt = false;
  await withBuildLock(dir, async () => { ranAfterCorrupt = true; }, { corruptGraceMs: 1_000, pollMs: 5 });
  assert.equal(ranAfterCorrupt, true);

  // Live lock held past timeout throws and is NEVER reaped even when startedAt is ancient (0).
  const liveOwner = { pid: process.pid, startedAt: 0, token: "live-owner-ancient" };
  fs.writeFileSync(lockPath, JSON.stringify(liveOwner));
  await assert.rejects(
    withBuildLock(dir, async () => {}, { timeoutMs: 80, pollMs: 10 }),
    /timed out.*build-html\.lock/i
  );
  assert.deepEqual(JSON.parse(fs.readFileSync(lockPath, "utf8")), liveOwner, "timed-out waiter must never reap a live-PID lock by age");
  fs.rmSync(lockPath, { force: true });

  // Unremovable stale lock must still honor timeoutMs (no unbounded 100% CPU spin loop).
  const roDir = makeTempDir(t, "td-bcache-ro-");
  const roLock = path.join(roDir, LOCK_REL);
  fs.mkdirSync(roLock, { recursive: true });
  fs.utimesSync(roLock, past, past);
  const remove = fs.rmSync;
  const blocked = t.mock.method(fs, "rmSync", (file, options) => {
    if (file === roLock) throw Object.assign(Error("locked"), { code: "EPERM" });
    return remove(file, options);
  });
  const t0 = performance.now();
  await assert.rejects(
    withBuildLock(roDir, async () => {}, { timeoutMs: 120, corruptGraceMs: 10, pollMs: 15 }),
    /timed out.*build-html\.lock/i
  );
  assert.ok(performance.now() - t0 < 2_000, "unremovable lock must time out promptly without spinning");
  blocked.mock.restore();

  // Signal listener coexistence: another SIGTERM listener prevents premature lock release and duplicate firing.
  let otherCount = 0;
  let lockIntactDuringFn = false;
  const otherHandler = () => { otherCount++; };
  process.on("SIGTERM", otherHandler);
  try {
    await withBuildLock(dir, async () => {
      process.kill(process.pid, "SIGTERM");
      await delay(30);
      lockIntactDuringFn = fs.existsSync(lockPath);
    });
  } finally {
    process.off("SIGTERM", otherHandler);
  }
  assert.equal(otherCount, 1, "existing signal listener must fire exactly once");
  assert.equal(lockIntactDuringFn, true, "lock must stay held while fn() continues under custom signal handler");
  assert.equal(fs.existsSync(lockPath), false, "lock must still be released in finally");

  // retryFreshBuild rejects negative or exhausted retry counts.
  const prevRetry = process.env.TOOLDRAWER_BUILD_RETRY;
  try {
    process.env.TOOLDRAWER_BUILD_RETRY = "-1";
    assert.throws(() => retryFreshBuild(import.meta.url), /inputs changed during build/);
    process.env.TOOLDRAWER_BUILD_RETRY = "2";
    assert.throws(() => retryFreshBuild(import.meta.url, { maxRetries: 2 }), /inputs changed during build/);
  } finally {
    if (prevRetry === undefined) delete process.env.TOOLDRAWER_BUILD_RETRY;
    else process.env.TOOLDRAWER_BUILD_RETRY = prevRetry;
  }
});

test("end-to-end build-html cache invalidation for env, dirty assets, edits, deletion and partial writes", { skip: E2E_SKIP }, t => {
  const dir = makeBuildSandbox(t);
  // 1. Cold build -> warm no-op -> mtime-only touch -> --force (all byte-for-byte identical).
  const cold = runBuildSync(dir);
  assert.equal(cold.status, 0, cold.stderr);
  assert.match(cold.stdout, /Built ToolDrawer UI bundle:/);
  const coldSnap = snapshotBuildOutputs(dir);

  const warm = runBuildSync(dir);
  assert.equal(warm.status, 0, warm.stderr);
  assert.match(warm.stdout, /ToolDrawer UI bundle up to date:/);
  assert.deepEqual(snapshotBuildOutputs(dir), coldSnap);

  // Touching voice.js or build-video-cli.mjs stays a cache hit and advances html.generated.js mtime.
  const voicePath = path.join(dir, "src/tools/voice.js");
  const vidCliPath = path.join(dir, "scripts/build-video-cli.mjs");
  const later = new Date(Date.now() + 5_000);
  fs.utimesSync(voicePath, later, later);
  fs.utimesSync(vidCliPath, later, later);
  const touched = runBuildSync(dir);
  assert.equal(touched.status, 0, touched.stderr);
  assert.match(touched.stdout, /ToolDrawer UI bundle up to date:/);
  const builtMtime = fs.statSync(path.join(dir, "src/worker/html.generated.js")).mtimeMs;
  assert.ok(builtMtime >= fs.statSync(voicePath).mtimeMs && builtMtime >= fs.statSync(vidCliPath).mtimeMs);

  const forced = runBuildSync(dir, { args: ["--force"] });
  assert.equal(forced.status, 0, forced.stderr);
  assert.match(forced.stdout, /Built ToolDrawer UI bundle:/);
  assert.deepEqual(snapshotBuildOutputs(dir), coldSnap);

  // 2. ENV invalidation: TOOLDRAWER_FORCE_BUILD=1, NODE_ENV, BUN_OPTIONS, TOOLDRAWER_BUILD_CACHE=0.
  const envForce = runBuildSync(dir, { env: { TOOLDRAWER_FORCE_BUILD: "1" } });
  assert.equal(envForce.status, 0, envForce.stderr);
  assert.match(envForce.stdout, /Built ToolDrawer UI bundle:/);

  const envProd1 = runBuildSync(dir, { env: { NODE_ENV: "production" } });
  assert.equal(envProd1.status, 0, envProd1.stderr);
  assert.match(envProd1.stdout, /Built ToolDrawer UI bundle:/);
  const envProd2 = runBuildSync(dir, { env: { NODE_ENV: "production" } });
  assert.equal(envProd2.status, 0, envProd2.stderr);
  assert.match(envProd2.stdout, /ToolDrawer UI bundle up to date:/);

  const bunPreload = path.join(dir, ".bun-env-probe.mjs");
  fs.writeFileSync(bunPreload, "globalThis.__TD_BUN_OPT_PROBE__ = true;\n");
  const envBun = runBuildSync(dir, { env: { NODE_ENV: "production", BUN_OPTIONS: `--preload=${bunPreload}` } });
  assert.equal(envBun.status, 0, envBun.stderr);
  assert.match(envBun.stdout, /Built ToolDrawer UI bundle:/);
  fs.rmSync(bunPreload, { force: true });

  const noCache = runBuildSync(dir, { env: { TOOLDRAWER_BUILD_CACHE: "0" } });
  assert.equal(noCache.status, 0, noCache.stderr);
  assert.match(noCache.stdout, /Built ToolDrawer UI bundle:/);
  assert.equal(fs.existsSync(path.join(dir, MANIFEST_REL)), false);
  const afterNoCache = runBuildSync(dir);
  assert.equal(afterNoCache.status, 0, afterNoCache.stderr);
  assert.match(afterNoCache.stdout, /Built ToolDrawer UI bundle:/);
  assert.deepEqual(snapshotBuildOutputs(dir), coldSnap);

  // 3. DIRTY ASSETS invalidation: same-size flip, tampered .br (trailing junk + level-0), extra stale files, planted manifest dir.
  flipSameSizeByte(path.join(dir, "src/worker/html.generated.js"));
  const toolsJsRel = Object.keys(coldSnap).find(k => /\/tools\.js$/.test(k));
  const toolsBrRel = `${toolsJsRel}.br`;
  const toolsJsBytes = fs.readFileSync(path.join(dir, toolsJsRel));
  const bloatedBr = brotliCompressSync(toolsJsBytes, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 0 } });
  fs.writeFileSync(path.join(dir, toolsBrRel), Buffer.concat([bloatedBr, Buffer.from("JUNK")]));
  const dirtyCore = runBuildSync(dir);
  assert.equal(dirtyCore.status, 0, dirtyCore.stderr);
  assert.match(dirtyCore.stdout, /Built ToolDrawer UI bundle:/);
  assert.deepEqual(snapshotBuildOutputs(dir), coldSnap);

  const staleChunk = path.join(dir, "public/chunk-stale0000000.js");
  const staleStaticFile = path.join(dir, `public/${STATIC_DIR}/stray.txt`);
  const staleStaticDir = path.join(dir, `public/${STATIC_DIR}/000000000000`);
  fs.writeFileSync(staleChunk, "stale");
  fs.writeFileSync(staleStaticFile, "stray");
  fs.mkdirSync(staleStaticDir, { recursive: true });
  fs.rmSync(path.join(dir, MANIFEST_REL), { force: true });
  fs.mkdirSync(path.join(dir, MANIFEST_REL), { recursive: true });
  const dirtyStale = runBuildSync(dir);
  assert.equal(dirtyStale.status, 0, dirtyStale.stderr);
  assert.match(dirtyStale.stdout, /Built ToolDrawer UI bundle:/);
  assert.equal(fs.existsSync(staleChunk), false);
  assert.equal(fs.existsSync(staleStaticFile), false);
  assert.equal(fs.existsSync(staleStaticDir), false);
  assert.equal(fs.lstatSync(path.join(dir, MANIFEST_REL)).isFile(), true);
  assert.deepEqual(snapshotBuildOutputs(dir), coldSnap);

  // 4. EDITS invalidation: src/examples.js, package.json version, server.json, public/art/apps/{openai,github-white}.svg, src/tools/voice.js.
  const examplesPath = path.join(dir, "src/examples.js");
  const origExamples = fs.readFileSync(examplesPath, "utf8");
  const pkgPath = path.join(dir, "package.json");
  const origPkg = fs.readFileSync(pkgPath, "utf8");
  const serverPath = path.join(dir, "server.json");
  const origServer = fs.readFileSync(serverPath, "utf8");
  const openaiSvgPath = path.join(dir, "public/art/apps/openai.svg");
  const origOpenaiSvg = fs.readFileSync(openaiSvgPath, "utf8");
  const githubSvgPath = path.join(dir, "public/art/apps/github-white.svg");
  const origGithubSvg = fs.readFileSync(githubSvgPath, "utf8");
  const origVoice = fs.readFileSync(voicePath, "utf8");

  fs.writeFileSync(examplesPath, origExamples.replace("Maple Street Art Fair", "Cedar Ridge Cache Proof"));
  fs.writeFileSync(pkgPath, origPkg.replace(/"version":\s*"[^"]+"/, '"version": "9.9.9-cachetest"'));
  fs.writeFileSync(serverPath, origServer.replace("https://github.com/r3dbars/tooldrawer", "https://example.com/cache-proof-repo"));
  fs.writeFileSync(openaiSvgPath, origOpenaiSvg.replace("<svg ", '<svg data-openai-proof="1" '));
  fs.writeFileSync(githubSvgPath, origGithubSvg.replace("<svg ", '<svg data-github-proof="1" '));
  fs.writeFileSync(voicePath, origVoice + "\n/* cache-proof-edit */\n");
  const editMulti = runBuildSync(dir);
  assert.equal(editMulti.status, 0, editMulti.stderr);
  assert.match(editMulti.stdout, /Built ToolDrawer UI bundle:/);
  const multiSnap = snapshotBuildOutputs(dir);
  const voiceGuideRel = Object.keys(multiSnap).find(k => k.endsWith("/guides/voice.json"));
  const genText = fs.readFileSync(path.join(dir, "src/worker/html.generated.js"), "utf8");
  const tourRel = Object.keys(multiSnap).find(k => /\/tour\.js$/.test(k));
  const tourText = fs.readFileSync(path.join(dir, tourRel), "utf8");
  assert.ok(fs.readFileSync(path.join(dir, voiceGuideRel), "utf8").includes("Cedar Ridge Cache Proof"), "src/examples.js edit reflected");
  assert.ok(genText.includes("https://example.com/cache-proof-repo"), "server.json edit reflected");
  assert.ok(genText.includes("data-github-proof"), "public/art/apps/github-white.svg edit reflected in html.generated.js");
  assert.ok(tourText.includes("data-openai-proof"), "public/art/apps/openai.svg edit reflected in tour.js");
  assert.ok(genText.includes("9.9.9-cachetest"), "package.json version edit reflected");

  // Revert all edits -> must rebuild and match cold build byte-for-byte.
  fs.writeFileSync(examplesPath, origExamples);
  fs.writeFileSync(pkgPath, origPkg);
  fs.writeFileSync(serverPath, origServer);
  fs.writeFileSync(openaiSvgPath, origOpenaiSvg);
  fs.writeFileSync(githubSvgPath, origGithubSvg);
  fs.writeFileSync(voicePath, origVoice);
  const reverted = runBuildSync(dir);
  assert.equal(reverted.status, 0, reverted.stderr);
  assert.match(reverted.stdout, /Built ToolDrawer UI bundle:/);
  assert.deepEqual(snapshotBuildOutputs(dir), coldSnap);

  // 5. DELETION invalidation: delete chunk + delete .br.
  const voiceEngineRel = Object.keys(coldSnap).find(k => k.startsWith("public/voice-engine-"));
  fs.rmSync(path.join(dir, voiceEngineRel));
  fs.rmSync(path.join(dir, toolsBrRel));
  const delRestore = runBuildSync(dir);
  assert.equal(delRestore.status, 0, delRestore.stderr);
  assert.match(delRestore.stdout, /Built ToolDrawer UI bundle:/);
  assert.deepEqual(snapshotBuildOutputs(dir), coldSnap);

  // 6. PARTIAL WRITES invalidation: truncated manifest + truncated html.generated.js + missing static + dead lock + dead temp dir.
  fs.writeFileSync(path.join(dir, MANIFEST_REL), '{"v":2,"key":"partial');
  fs.writeFileSync(path.join(dir, "src/worker/html.generated.js"), "export const BROKEN = ");
  fs.rmSync(path.join(dir, `public/${STATIC_DIR}`), { recursive: true, force: true });
  fs.writeFileSync(path.join(dir, LOCK_REL), JSON.stringify({ pid: 999_999_999, startedAt: Date.now(), token: "crashed" }));
  const staleTemp = path.join(dir, "dist/.build-html-static-999999999-crashed");
  fs.mkdirSync(staleTemp, { recursive: true });
  const recovered = runBuildSync(dir);
  assert.equal(recovered.status, 0, recovered.stderr);
  assert.match(recovered.stdout, /Built ToolDrawer UI bundle:/);
  assert.equal(fs.existsSync(staleTemp), false, "dead-PID staging leftover cleaned");
  assert.equal(fs.existsSync(path.join(dir, LOCK_REL)), false, "lock released");
  assert.deepEqual(snapshotBuildOutputs(dir), coldSnap);
});

test("end-to-end parallel builds serialize cleanly and startup/ABA mid-build edits never poison cache", { skip: E2E_SKIP }, async t => {
  const dir = makeBuildSandbox(t);
  const lockPath = path.join(dir, LOCK_REL);

  // 1. Cold parallel: 3 concurrent invocations -> all exit 0, exactly 1 builds and 2 skip cleanly.
  const coldParallel = await Promise.all([runBuildAsync(dir), runBuildAsync(dir), runBuildAsync(dir)]);
  for (const r of coldParallel) assert.equal(r.status, 0, r.stderr);
  assert.equal(coldParallel.filter(r => /Built ToolDrawer UI bundle:/.test(r.stdout)).length, 1);
  assert.equal(coldParallel.filter(r => /ToolDrawer UI bundle up to date:/.test(r.stdout)).length, 2);
  assert.equal(fs.existsSync(lockPath), false);
  const coldSnap = snapshotBuildOutputs(dir);

  // 2. Warm parallel: 3 concurrent invocations -> all 3 exit 0 and skip cleanly.
  const warmParallel = await Promise.all([runBuildAsync(dir), runBuildAsync(dir), runBuildAsync(dir)]);
  for (const r of warmParallel) {
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /ToolDrawer UI bundle up to date:/);
  }
  assert.deepEqual(snapshotBuildOutputs(dir), coldSnap);

  // 3. Synchronized parallel --force + waiter: waiter starts ONLY after force acquires lock and MUST finish after force.
  const forceProc = runBuildAsync(dir, { args: ["--force"] });
  assert.equal(await waitForFile(lockPath), true, "force build must acquire lock");
  const waiterRes = await runBuildAsync(dir);
  // The forced build lets go of the lock when its files are done, a moment before its process ends.
  assert.equal(fs.existsSync(lockPath), false, "waiter must not return before --force finishes");
  const forceRes = await forceProc;
  assert.equal(forceRes.status, 0, forceRes.stderr);
  assert.equal(waiterRes.status, 0, waiterRes.stderr);
  assert.match(waiterRes.stdout, /ToolDrawer UI bundle up to date:/);
  assert.deepEqual(snapshotBuildOutputs(dir), coldSnap);

  // 4. H06r startup ESM-import TOCTOU: edit src/guides.js right when computeBuildState hashes it -> emits S2 (never stale S1).
  const guidesPath = path.join(dir, "src/guides.js");
  const origGuides = fs.readFileSync(guidesPath, "utf8");
  const h06Preload = path.join(dir, ".h06r-preload.mjs");
  fs.writeFileSync(h06Preload, `
    import fs from "node:fs";
    const origStat = fs.statSync;
    const target = ${JSON.stringify(guidesPath)};
    let flipped = false;
    fs.statSync = function(p, ...rest) {
      if (!flipped && String(p).endsWith("/src/guides.js")) {
        flipped = true;
        fs.writeFileSync(target, fs.readFileSync(target, "utf8").replace(/"find-moments": [{][^"]*"(?!H06R)/, "$&H06R_POST_EDIT_S2 "));
      }
      return origStat.call(this, p, ...rest);
    };
  `);
  const h06Build = spawnSync("bun", ["--preload", h06Preload, "scripts/build-html.mjs"], {
    cwd: dir, encoding: "utf8", env: cleanBuildEnv(),
  });
  fs.rmSync(h06Preload, { force: true });
  assert.equal(h06Build.status, 0, h06Build.stderr);
  const h06Snap = snapshotBuildOutputs(dir);
  const fmGuideRel = Object.keys(h06Snap).find(k => k.endsWith("/guides/find-moments.json"));
  assert.ok(fs.readFileSync(path.join(dir, fmGuideRel), "utf8").includes("H06R_POST_EDIT_S2"), "H06r must emit S2, never stale S1");
  // Save again after a warm build has hashed inputs but before it finishes verifying outputs.
  const hitHook = path.join(dir, ".warm-save.mjs");
  fs.writeFileSync(hitHook, `
    import fs from "node:fs";
    const read = fs.readFileSync;
    const target = ${JSON.stringify(guidesPath)};
    fs.readFileSync = function(file, ...args) {
      if (String(file).endsWith("/src/worker/html.generated.js")) {
        fs.readFileSync = read;
        fs.writeFileSync(target, read(target, "utf8").replace("H06R_POST_EDIT_S2", "WARM_SAVE_S3"));
      }
      return read(file, ...args);
    };
  `);
  const hit = spawnSync("bun", ["--preload", hitHook, "scripts/build-html.mjs"], {
    cwd: dir, encoding: "utf8", env: cleanBuildEnv(),
  });
  assert.equal(hit.status, 0, hit.stderr);
  const updated = Object.keys(snapshotBuildOutputs(dir)).find(k => k.endsWith("/guides/find-moments.json"));
  assert.ok(fs.readFileSync(path.join(dir, updated), "utf8").includes("WARM_SAVE_S3"), "a save during verification must invalidate the hit");
  fs.writeFileSync(guidesPath, origGuides);

  // 5. Mid-build edit synchronized on lock acquisition -> auto-retries cleanly and emits post-edit output.
  const examplesPath = path.join(dir, "src/examples.js");
  const origExamples = fs.readFileSync(examplesPath, "utf8");
  const midBuildPromise = runBuildAsync(dir, { args: ["--force"] });
  assert.equal(await waitForFile(lockPath), true, "mid-build force must acquire lock");
  await delay(150);
  fs.writeFileSync(examplesPath, origExamples.replace("Maple Street Art Fair", "Mid-Build Race Proof"));
  const midResult = await midBuildPromise;
  assert.equal(midResult.status, 0, midResult.stderr);
  const postSnap = snapshotBuildOutputs(dir);
  const voiceGuideRel = Object.keys(postSnap).find(k => k.endsWith("/guides/voice.json"));
  assert.ok(fs.readFileSync(path.join(dir, voiceGuideRel), "utf8").includes("Mid-Build Race Proof"));
  const followUp = runBuildSync(dir);
  assert.equal(followUp.status, 0, followUp.stderr);
  assert.match(followUp.stdout, /ToolDrawer UI bundle up to date:/);
  fs.writeFileSync(examplesPath, origExamples);

  // 6. Mid-build ABA edit (S1 -> S2 -> S1) on src/ui/studio.css during build -> statKey catches ABA and retries clean S1.
  const studioCssPath = path.join(dir, "src/ui/studio.css");
  const origStudioCss = fs.readFileSync(studioCssPath, "utf8");
  const abaPreload = path.join(dir, ".aba-preload.mjs");
  fs.writeFileSync(abaPreload, `
    import fs from "node:fs";
    const origRead = fs.readFileSync;
    const target = ${JSON.stringify(studioCssPath)};
    let injected = false;
    fs.readFileSync = function(p, enc) {
      if (!injected && enc === "utf8" && String(p).endsWith("/src/ui/studio.css") && process.env.TOOLDRAWER_BUILD_RETRY !== "1") {
        injected = true;
        fs.writeFileSync(target + ".injected", "yes");
        const orig = origRead.call(this, target, "utf8");
        fs.writeFileSync(target, orig + "\\n.aba-poison{color:#123456}\\n");
        const poisoned = origRead.call(this, target, "utf8");
        fs.writeFileSync(target, orig);
        return poisoned;
      }
      return origRead.call(this, p, enc);
    };
  `);
  const abaBuild = spawnSync("bun", ["--preload", abaPreload, "scripts/build-html.mjs", "--force"], {
    cwd: dir, encoding: "utf8", env: cleanBuildEnv(),
  });
  fs.rmSync(abaPreload, { force: true });
  assert.equal(abaBuild.status, 0, abaBuild.stderr);
  assert.ok(fs.existsSync(studioCssPath + ".injected"), "the transient edit must actually run");
  assert.equal(fs.readFileSync(studioCssPath, "utf8"), origStudioCss);
  const abaSnap = snapshotBuildOutputs(dir);
  const cssRel = Object.keys(abaSnap).find(k => /\/tools\.css$/.test(k));
  assert.equal(fs.readFileSync(path.join(dir, cssRel), "utf8").includes("aba-poison"), false, "ABA edit must never poison cached CSS");
  assert.deepEqual(abaSnap, coldSnap);
});
