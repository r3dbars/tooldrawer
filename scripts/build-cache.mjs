// Verified content-hash cache, additive atomic publishing, and lock serialization for scripts/build-html.mjs.
// Stores a small manifest and lock in dist/ (git-ignored, never deployed) recording the full
// input/env fingerprint, runtime/platform, and exact byte size + SHA-256 of every emitted file.
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, brotliDecompressSync } from "node:zlib";
import { sourceDigest, uiSources } from "./ui-sources.mjs";

export const BUILD_MANIFEST_VERSION = 2;
export const MANIFEST_REL = "dist/.build-html-manifest.json";
export const LOCK_REL = "dist/.build-html.lock";
const REAP_LOCK_REL = "dist/.build-html.lock.reap";
const DEFAULT_LOCK_TIMEOUT_MS = 120_000;
const CORRUPT_LOCK_GRACE_MS = 2_000;
const SHA256_RE = /^[0-9a-f]{64}$/;
const UI_SOURCE_EXT_RE = /\.(?:m?js|html|css|json|svg)$/;
const BUN_DYNAMIC_ENV_RE = /^BUN_(?:CONFIG_|FEATURE_FLAG_|TRANSPILER_|RUNTIME_)/;
const BUILD_TEMP_RE = /^\.build-html-(?:file|static|old|lock)-(\d+)-/;

export const FINGERPRINT_ENV_VARS = Object.freeze([
  "NODE_ENV",
  "NODE_PATH",
  "NODE_OPTIONS",
  "ESBUILD_BINARY_PATH",
  "BUN_OPTIONS",
  "BUN_ENV",
  "BUN_DEBUG",
  "TOOLDRAWER_FLUX_DEV",
  "TOOLDRAWER_FLUX_BETA",
  "TOOLDRAWER_FLUX_COMPACT",
]);

// Raw sources stay in .assetsignore. Only these files may enter a beta build.
// Keep dev:flux on the loopback relay even if a shell inherited the beta flag.
const FLUX_FILES = [
  "flux/engine.js", "flux/delivery.js", "flux/device.js", "flux/edit.js", "flux/kernels.js",
  "flux/manifest.json", "flux/shapes.json",
  "art/flat/generate-image.svg", "art/tools/generate-image.svg",
];

export function fluxBetaEnabled(env) {
  return env.TOOLDRAWER_FLUX_BETA === "1" && env.TOOLDRAWER_FLUX_DEV !== "1";
}

// The smaller models exist only behind the loopback relay.
export function fluxCompactEnabled(env) {
  return env.TOOLDRAWER_FLUX_COMPACT === "1" && env.TOOLDRAWER_FLUX_DEV === "1";
}

export function fluxBetaAssets(root, env) {
  if (!fluxBetaEnabled(env)) return {};
  return Object.fromEntries(FLUX_FILES.map(name => {
    const data = fs.readFileSync(path.join(root, "public", name));
    return ["/" + name, { version: sha256Hex(data).slice(0, 12), data, type: path.extname(name).slice(1) }];
  }));
}

const EXTRA_INPUT_FILES = Object.freeze([
  "scripts/build-cache.mjs",
  "scripts/build-offline-worker.mjs",
  "scripts/args.mjs",
  "package.json",
  "server.json",
  "src/guides.js",
  "src/examples.js",
  "bunfig.toml",
  "tsconfig.json",
  "jsconfig.json",
  "node_modules/three/LICENSE",
]);

const RESOLVED_DEP_FILES = Object.freeze([
  "three/package.json",
  "three/LICENSE",
  "three/build/three.module.js",
  "three/build/three.core.js",
  "three/examples/jsm/environments/RoomEnvironment.js",
  "three/examples/jsm/geometries/RoundedBoxGeometry.js",
  "three/examples/jsm/loaders/SVGLoader.js",
  "three/examples/jsm/utils/BufferGeometryUtils.js",
  "mediabunny/package.json",
  "terser/package.json",
  "esbuild/package.json",
  "acorn/package.json",
]);

const RESOLVED_DEP_DIRS = Object.freeze([
  { pkg: "mediabunny/dist/modules/src", filter: rel => rel.endsWith(".js") },
]);

// Non-uiSources files inside src/home and src/tools plus the public/ files a build reads.
const EXTRA_INPUT_DIRS = Object.freeze([
  { relDir: "src/home", excludeUiExts: true },
  { relDir: "src/tools", excludeUiExts: true, excludeMd: true },
  { relDir: "public/art/apps", excludeUiExts: false },
  // The service worker carries each font's hash.
  { relDir: "public/fonts", excludeUiExts: false },
  // The styles the static pages link and the Worker pages carry inline.
  { relDir: "public/page", excludeUiExts: false },
]);

// Additional build:ui inputs checked by scripts/check-fast.mjs staleBuild() (mtime sync only, not in fingerprint).
const MTIME_ONLY_SYNC_PATHS = Object.freeze([
  "scripts/build-video-cli.mjs",
  "scripts/reframe-native-entry.mjs",
  "scripts/edit-video-runtime.mjs",
  "public/licenses",
]);

const sha256Hex = data => crypto.createHash("sha256").update(data).digest("hex");
const slash = rel => rel.replaceAll("\\", "/");
const currentRuntime = () => (typeof Bun !== "undefined" ? `bun:${Bun.version}:${Bun.revision ?? ""}` : `node:${process.version}`);
const currentPlatform = () => `${process.platform}:${process.arch}`;

export function isSafeRel(rel) {
  if (typeof rel !== "string" || !rel.length || rel.startsWith("/") || rel.endsWith("/") || rel.includes("\\")) return false;
  const parts = rel.split("/");
  return parts.every(seg => seg.length > 0 && seg !== "." && seg !== "..");
}

function isSafeRoute(route) {
  return typeof route === "string" && route.startsWith("/") && route.length > 1 && isSafeRel(route.slice(1));
}

export function isCacheDisabled(env = process.env) {
  return /^(?:0|false|off|no)$/i.test(String(env.TOOLDRAWER_BUILD_CACHE ?? "").trim());
}

export function isForceBuild({ force = false, env = process.env } = {}) {
  return Boolean(force) ||
    /^(?:1|true|yes)$/i.test(String(env.TOOLDRAWER_FORCE_BUILD ?? "").trim()) ||
    isCacheDisabled(env);
}

function hashFileEntry(hash, label, fullPath, statHash = null) {
  hash.update("file\x00").update(label).update("\x00");
  let st;
  try { st = fs.statSync(fullPath); } catch {
    hash.update("0\x00");
    if (statHash) statHash.update("f\x00").update(label).update("\x000\x00");
    return;
  }
  if (!st.isFile()) {
    hash.update("0\x00");
    if (statHash) statHash.update("f\x00").update(label).update("\x000\x00");
    return;
  }
  const bytes = fs.readFileSync(fullPath);
  hash.update("1\x00").update(String(bytes.length)).update("\x00").update(bytes).update("\x00");
  if (statHash) {
    statHash.update("f\x00").update(label).update("\x001\x00")
      .update(`${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}\x00`);
  }
}

function collectDirFiles(rootDir, { excludeUiExts = false, excludeMd = false, filter = null } = {}) {
  let st;
  try { st = fs.statSync(rootDir); } catch { return null; }
  if (!st.isDirectory()) return null;
  const rels = [];
  for (const name of fs.readdirSync(rootDir, { recursive: true })) {
    const norm = slash(name);
    if (path.posix.basename(norm) === ".DS_Store") continue;
    if (excludeUiExts && UI_SOURCE_EXT_RE.test(norm)) continue;
    if (excludeMd && norm.endsWith(".md")) continue;
    if (filter && !filter(norm)) continue;
    const full = path.join(rootDir, norm);
    let child;
    try { child = fs.statSync(full); } catch { continue; }
    if (child.isFile()) rels.push(norm);
  }
  rels.sort();
  return rels;
}

function hashDirFiles(hash, baseDir, labelPrefix, opts = {}, statHash = null) {
  hash.update("dir\x00").update(labelPrefix).update("\x00");
  const rels = collectDirFiles(baseDir, opts);
  if (!rels) {
    hash.update("0\x00");
    if (statHash) statHash.update("d\x00").update(labelPrefix).update("\x000\x00");
    return;
  }
  hash.update("1\x00").update(String(rels.length)).update("\x00");
  if (statHash) statHash.update("d\x00").update(labelPrefix).update("\x001\x00").update(String(rels.length)).update("\x00");
  for (const rel of rels) hashFileEntry(hash, `${labelPrefix}/${rel}`, path.join(baseDir, rel), statHash);
}

function nodeModuleSearchBases(root, env, cwd) {
  const bases = [];
  const seen = new Set();
  const push = dir => {
    const resolved = path.resolve(dir);
    if (!seen.has(resolved)) { seen.add(resolved); bases.push(resolved); }
  };
  let cur = path.resolve(root);
  while (true) {
    push(path.join(cur, "node_modules"));
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  if (env.NODE_PATH) {
    for (const entry of String(env.NODE_PATH).split(path.delimiter).filter(Boolean)) {
      push(path.resolve(cwd, entry));
    }
  }
  return bases;
}

function resolveDepPath(bases, pkgRel, wantDir = false) {
  for (const base of bases) {
    const candidate = path.join(base, pkgRel);
    try {
      const st = fs.statSync(candidate);
      if (wantDir ? st.isDirectory() : st.isFile()) return candidate;
    } catch {}
  }
  return null;
}

function computeFingerprintAndStats(appBuild, root, {
  env = process.env,
  cwd = process.cwd(),
  runtime = currentRuntime(),
  platform = currentPlatform(),
  sourceDigestHex = null,
  uiFileList = null,
} = {}) {
  const hash = crypto.createHash("sha256");
  const statHash = crypto.createHash("sha256");
  hash.update("v").update(String(BUILD_MANIFEST_VERSION)).update("\x00");
  hash.update(String(appBuild)).update("\x00");

  let fullSource = sourceDigestHex;
  let usedUiFiles = uiFileList;
  let hasFullUiSources = sourceDigestHex != null;
  if (fullSource == null) {
    try {
      usedUiFiles = uiSources(root);
      fullSource = sourceDigest(root, usedUiFiles);
      hasFullUiSources = true;
    } catch {
      const fallback = crypto.createHash("sha256").update("partial-ui\x00");
      try {
        for (const rel of uiSources(root)) hashFileEntry(fallback, rel, path.join(root, rel), statHash);
      } catch {
        for (const dir of ["src/home", "src/tools", "src/ui", "src/telemetry"]) {
          hashDirFiles(fallback, path.join(root, dir), dir, {}, statHash);
        }
      }
      fullSource = "partial:" + fallback.digest("hex");
      hasFullUiSources = false;
    }
  }
  if (usedUiFiles) {
    for (const rel of usedUiFiles) {
      let st;
      try { st = fs.statSync(path.join(root, rel)); } catch { statHash.update("u\x00").update(rel).update("\x000\x00"); continue; }
      statHash.update("u\x00").update(rel).update("\x00").update(`${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}\x00`);
    }
  }

  hash.update("src\x00").update(String(fullSource)).update("\x00");
  hash.update("rt\x00").update(String(runtime)).update("\x00");
  hash.update("plat\x00").update(String(platform)).update("\x00");

  const envNames = [...FINGERPRINT_ENV_VARS];
  const dynamicBunVars = Object.keys(env).filter(k => BUN_DYNAMIC_ENV_RE.test(k) && !envNames.includes(k)).sort();
  for (const name of [...envNames, ...dynamicBunVars]) {
    const has = Object.hasOwn(env, name) && env[name] !== undefined;
    hash.update("env\x00").update(name).update("\x00").update(has ? "1\x00" : "0\x00");
    if (has) hash.update(String(env[name])).update("\x00");
  }

  if (fluxBetaEnabled(env)) {
    for (const name of FLUX_FILES) hashFileEntry(hash, "public/" + name, path.join(root, "public", name), statHash);
  }
  for (const rel of EXTRA_INPUT_FILES) hashFileEntry(hash, rel, path.join(root, rel), statHash);
  hashFileEntry(hash, "cwd:node_modules/three/LICENSE", path.resolve(cwd, "node_modules/three/LICENSE"), statHash);

  const bases = nodeModuleSearchBases(root, env, cwd);
  for (const pkgRel of RESOLVED_DEP_FILES) {
    const resolved = resolveDepPath(bases, pkgRel, false);
    if (resolved) hashFileEntry(hash, "dep:" + pkgRel, resolved, statHash);
    else {
      hash.update("file\x00dep:").update(pkgRel).update("\x000\x00");
      statHash.update("f\x00dep:").update(pkgRel).update("\x000\x00");
    }
  }
  for (const { pkg, filter } of RESOLVED_DEP_DIRS) {
    const resolvedDir = resolveDepPath(bases, pkg, true);
    if (resolvedDir) hashDirFiles(hash, resolvedDir, "depdir:" + pkg, { filter }, statHash);
    else {
      hash.update("dir\x00depdir:").update(pkg).update("\x000\x00");
      statHash.update("d\x00depdir:").update(pkg).update("\x000\x00");
    }
  }

  for (const { relDir, excludeUiExts, excludeMd } of EXTRA_INPUT_DIRS) {
    hashDirFiles(
      hash,
      path.join(root, relDir),
      relDir,
      { excludeUiExts: excludeUiExts && hasFullUiSources, excludeMd },
      statHash
    );
  }
  return { key: hash.digest("hex"), statKey: statHash.digest("hex") };
}

export function buildFingerprint(appBuild, root, options = {}) {
  return computeFingerprintAndStats(appBuild, root, options).key;
}

export function computeBuildState(root, options = {}) {
  const files = uiSources(root);
  const sourceDigestHex = sourceDigest(root, files);
  const appBuild = sourceDigestHex.slice(0, 12);
  const runtime = options.runtime ?? currentRuntime();
  const platform = options.platform ?? currentPlatform();
  const { key, statKey } = computeFingerprintAndStats(appBuild, root, {
    ...options, runtime, platform, sourceDigestHex, uiFileList: files,
  });
  return { sourceDigestHex, appBuild, key, statKey, runtime, platform };
}

function isValidFileMeta(meta) {
  return Boolean(meta) && typeof meta === "object" && !Array.isArray(meta) &&
    Number.isInteger(meta.size) && meta.size >= 0 &&
    typeof meta.sha256 === "string" && SHA256_RE.test(meta.sha256);
}

export function readBuildManifest(root) {
  const manifestPath = path.join(root, MANIFEST_REL);
  let st;
  try { st = fs.lstatSync(manifestPath); } catch { return null; }
  if (!st.isFile()) return null;
  let manifest;
  try { manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")); } catch { return null; }
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) return null;
  if (manifest.v !== BUILD_MANIFEST_VERSION) return null;
  if (!manifest.files || typeof manifest.files !== "object" || Array.isArray(manifest.files)) return null;
  return manifest;
}

export function removeBuildManifest(root) {
  try { fs.rmSync(path.join(root, MANIFEST_REL), { recursive: true, force: true }); } catch {}
}

export function trustedBrotliMap(manifest, { runtime = currentRuntime(), platform = currentPlatform() } = {}) {
  if (!manifest?.files || typeof manifest.files !== "object") return null;
  if (manifest.runtime !== runtime || manifest.platform !== platform) return null;
  const map = new Map();
  for (const [rel, brMeta] of Object.entries(manifest.files)) {
    if (!rel.startsWith("public/") || !rel.endsWith(".br") || !isValidFileMeta(brMeta)) continue;
    const plainRel = rel.slice(0, -3);
    const plainMeta = manifest.files[plainRel];
    if (!isValidFileMeta(plainMeta)) continue;
    map.set(plainRel.slice("public".length), { plainSha256: plainMeta.sha256, brSha256: brMeta.sha256 });
  }
  return map;
}

export function readVerifiedBrotli(plainPath, brPath, data, trustedEntry) {
  if (!trustedEntry || !SHA256_RE.test(trustedEntry.plainSha256) || !SHA256_RE.test(trustedEntry.brSha256)) return null;
  try {
    const plainSt = fs.lstatSync(plainPath);
    const brSt = fs.lstatSync(brPath);
    if (!plainSt.isFile() || !brSt.isFile()) return null;
    const cur = Buffer.isBuffer(data) ? data : Buffer.from(data);
    if (sha256Hex(cur) !== trustedEntry.plainSha256) return null;
    const prev = fs.readFileSync(plainPath);
    if (!prev.equals(cur)) return null;
    const br = fs.readFileSync(brPath);
    if (sha256Hex(br) !== trustedEntry.brSha256) return null;
    const inflated = brotliDecompressSync(br);
    return inflated.equals(cur) ? br : null;
  } catch {
    return null;
  }
}

function verifyStaticTree(root, staticDir, expectedStaticFiles) {
  const staticRelRoot = `public/${staticDir}`;
  const staticFullRoot = path.join(root, staticRelRoot);
  let rootSt;
  try { rootSt = fs.lstatSync(staticFullRoot); } catch { return false; }
  if (!rootSt.isDirectory()) return false;

  const expectedDirs = new Set([staticRelRoot]);
  for (const rel of expectedStaticFiles) {
    let cur = path.posix.dirname(rel);
    while (cur && cur.startsWith(staticRelRoot)) {
      expectedDirs.add(cur);
      if (cur === staticRelRoot) break;
      cur = path.posix.dirname(cur);
    }
  }

  let foundCount = 0;
  function walk(relDir) {
    let entries;
    try { entries = fs.readdirSync(path.join(root, relDir)); } catch { return false; }
    for (const name of entries) {
      const rel = `${relDir}/${name}`;
      let st;
      try { st = fs.lstatSync(path.join(root, rel)); } catch { return false; }
      if (st.isSymbolicLink()) return false;
      if (st.isDirectory()) {
        if (!expectedDirs.has(rel)) return false;
        if (!walk(rel)) return false;
      } else if (st.isFile()) {
        if (!expectedStaticFiles.has(rel)) return false;
        foundCount++;
      } else {
        return false;
      }
    }
    return true;
  }
  return walk(staticRelRoot) && foundCount === expectedStaticFiles.size;
}

export function canSkipBuild({
  root, appBuild, key, generatedChunkRe, staticDir = "static",
  runtime = currentRuntime(), platform = currentPlatform(),
}) {
  const manifest = readBuildManifest(root);
  if (!manifest || manifest.key !== key || manifest.appBuild !== appBuild) return null;
  if (manifest.runtime !== runtime || manifest.platform !== platform) return null;
  if (typeof manifest.hash !== "string" || typeof manifest.htmlKb !== "string") return null;
  if (!Array.isArray(manifest.chunkNames)) return null;
  const fileEntries = Object.entries(manifest.files);
  if (!fileEntries.length || !Object.hasOwn(manifest.files, "src/worker/html.generated.js")) return null;

  const expectedChunks = new Set();
  for (const name of manifest.chunkNames) {
    if (typeof name !== "string" || !generatedChunkRe.test(name) || expectedChunks.has(name)) return null;
    if (!Object.hasOwn(manifest.files, `public/${name}`)) return null;
    expectedChunks.add(name);
  }

  const publicDir = path.join(root, "public");
  let pubSt;
  try { pubSt = fs.lstatSync(publicDir); } catch { return null; }
  if (!pubSt.isDirectory()) return null;

  const publicEntries = fs.readdirSync(publicDir);
  if (publicEntries.some(name => BUILD_TEMP_RE.test(name))) return null;
  const actualChunks = publicEntries.filter(name => generatedChunkRe.test(name));
  if (actualChunks.length !== expectedChunks.size || actualChunks.some(n => !expectedChunks.has(n))) return null;

  const staticPrefix = `public/${staticDir}/`;
  const expectedStaticFiles = new Set();
  for (const [rel, meta] of fileEntries) {
    if (!isSafeRel(rel) || !isValidFileMeta(meta)) return null;
    if (rel === "src/worker/html.generated.js") continue;
    if (rel.startsWith(staticPrefix)) { expectedStaticFiles.add(rel); continue; }
    if (rel.startsWith("public/") && expectedChunks.has(rel.slice("public/".length))) continue;
    return null;
  }
  if (!expectedStaticFiles.size || !verifyStaticTree(root, staticDir, expectedStaticFiles)) return null;

  for (const [rel, meta] of fileEntries) {
    const full = path.join(root, rel);
    let st;
    try { st = fs.lstatSync(full); } catch { return null; }
    if (!st.isFile() || st.size !== meta.size) return null;
    let bytes;
    try { bytes = fs.readFileSync(full); } catch { return null; }
    if (bytes.length !== meta.size || sha256Hex(bytes) !== meta.sha256) return null;
  }
  return manifest;
}

export function atomicWriteFile(destPath, content, { tmpDir = path.dirname(destPath) } = {}) {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  fs.mkdirSync(tmpDir, { recursive: true });
  try {
    if (fs.lstatSync(destPath).isDirectory()) fs.rmSync(destPath, { recursive: true, force: true });
  } catch {}
  const tmpPath = path.join(tmpDir, `.build-html-file-${process.pid}-${crypto.randomBytes(6).toString("hex")}.tmp`);
  let fallbackTmp = null;
  try {
    fs.writeFileSync(tmpPath, content);
    try {
      fs.renameSync(tmpPath, destPath);
    } catch (err) {
      if (err?.code !== "EXDEV") throw err;
      fallbackTmp = path.join(path.dirname(destPath), `.build-html-file-${process.pid}-${crypto.randomBytes(6).toString("hex")}.tmp`);
      fs.writeFileSync(fallbackTmp, content);
      fs.renameSync(fallbackTmp, destPath);
      fallbackTmp = null;
      fs.rmSync(tmpPath, { force: true });
    }
  } catch (err) {
    try { fs.rmSync(tmpPath, { force: true }); } catch {}
    if (fallbackTmp) try { fs.rmSync(fallbackTmp, { force: true }); } catch {}
    throw err;
  }
}

function ensureRealDir(dirPath) {
  try {
    const st = fs.lstatSync(dirPath);
    if (!st.isDirectory()) fs.rmSync(dirPath, { force: true });
  } catch {}
  fs.mkdirSync(dirPath, { recursive: true });
}

function pruneDirectoryTree(rootDir, keepFiles) {
  let rootSt;
  try { rootSt = fs.lstatSync(rootDir); } catch { return; }
  if (!rootSt.isDirectory()) {
    fs.rmSync(rootDir, { force: true });
    return;
  }
  if (!keepFiles.size) {
    fs.rmSync(rootDir, { recursive: true, force: true });
    return;
  }
  const keepDirs = new Set([""]);
  for (const rel of keepFiles) {
    let cur = path.posix.dirname(rel);
    while (cur && cur !== ".") {
      keepDirs.add(cur);
      cur = path.posix.dirname(cur);
    }
  }
  function walk(relDir) {
    const absDir = relDir ? path.join(rootDir, relDir) : rootDir;
    for (const name of fs.readdirSync(absDir)) {
      const rel = relDir ? `${relDir}/${name}` : name;
      const abs = path.join(rootDir, rel);
      let st;
      try { st = fs.lstatSync(abs); } catch { continue; }
      if (st.isSymbolicLink()) {
        fs.rmSync(abs, { force: true });
      } else if (st.isDirectory()) {
        walk(rel);
        if (!keepDirs.has(rel)) fs.rmSync(abs, { recursive: true, force: true });
      } else if (!keepFiles.has(rel)) {
        fs.rmSync(abs, { force: true });
      }
    }
  }
  walk("");
}

export function writeStaticOutput({
  chunks, design, versioned, extraStatic = {},
  publicDir, generatedChunkRe, staticDir = "static",
  trustedBrotli = null, stagingParent = null, deferPrune = false,
}) {
  const { assets = {}, ...rest } = design;
  const entries = Object.entries({ ...versioned, ...assets });
  for (const name of Object.keys(chunks)) {
    if (!name.startsWith("/") || !generatedChunkRe.test(name.slice(1))) throw Error(`Unexpected chunk name ${name}`);
  }
  for (const [route, { version }] of entries) {
    if (!/^[0-9a-f]{12}$/.test(version)) throw Error(`Unexpected version for ${route}`);
    if (!isSafeRoute(route)) throw Error(`Unexpected route ${route}`);
  }
  for (const rel of Object.keys(extraStatic)) {
    if (!isSafeRel(rel)) throw Error(`Unexpected static path ${rel}`);
  }

  ensureRealDir(publicDir);
  const stageBase = stagingParent || os.tmpdir();
  fs.mkdirSync(stageBase, { recursive: true });

  const reusedBr = new Map();
  if (trustedBrotli) {
    for (const [route, { version, data }] of entries) {
      const file = `/${staticDir}/${version}${route}`;
      const br = readVerifiedBrotli(path.join(publicDir, file), path.join(publicDir, file + ".br"), data, trustedBrotli.get(file));
      if (br) reusedBr.set(file, br);
    }
  }

  // Phase 1: publish all new static files and chunks additively via atomic file renames.
  // Existing live files stay readable with zero ENOENT window while new versions land.
  const staticRoot = path.join(publicDir, staticDir);
  // Never traverse a planted link in a version or asset directory.
  function staticTarget(rel) {
    let dir = staticRoot;
    for (const segment of rel.split("/").slice(0, -1)) {
      dir = path.join(dir, segment);
      ensureRealDir(dir);
    }
    return path.join(staticRoot, rel);
  }
  const keepStaticFiles = new Set();
  const staticAssets = {};
  if (entries.length || Object.keys(extraStatic).length) {
    ensureRealDir(staticRoot);
    for (const [route, { version, data, type }] of entries) {
      const rel = `${version}${route}`;
      const file = `/${staticDir}/${rel}`;
      const target = staticTarget(rel);
      const brBytes = reusedBr.get(file) ?? brotliCompressSync(data);
      atomicWriteFile(target, data, { tmpDir: stageBase });
      atomicWriteFile(target + ".br", brBytes, { tmpDir: stageBase });
      keepStaticFiles.add(rel);
      keepStaticFiles.add(rel + ".br");
      staticAssets[route] = { version, file, type };
    }
    for (const [rel, data] of Object.entries(extraStatic)) {
      atomicWriteFile(staticTarget(rel), data, { tmpDir: stageBase });
      keepStaticFiles.add(rel);
    }
  }

  const nextChunks = new Set(Object.keys(chunks).map(name => name.slice(1)));
  for (const [name, code] of Object.entries(chunks)) {
    atomicWriteFile(path.join(publicDir, name.slice(1)), code, { tmpDir: stageBase });
  }

  const prune = () => {
    for (const name of fs.readdirSync(publicDir)) {
      if (generatedChunkRe.test(name) && !nextChunks.has(name)) {
        fs.rmSync(path.join(publicDir, name), { recursive: true, force: true });
      }
    }
    pruneDirectoryTree(staticRoot, keepStaticFiles);
  };
  if (!deferPrune) prune();
  return deferPrune ? { design: rest, staticAssets, prune } : { design: rest, staticAssets };
}

export function writeBuildManifest({
  root, key, appBuild, hash, htmlKb, chunkNames, trackedRels,
  runtime = currentRuntime(), platform = currentPlatform(),
}) {
  const manifestPath = path.join(root, MANIFEST_REL);
  const files = {};
  for (const rel of trackedRels) {
    const full = path.join(root, rel);
    const bytes = fs.readFileSync(full);
    files[rel] = { size: bytes.length, sha256: sha256Hex(bytes) };
  }
  atomicWriteFile(
    manifestPath,
    JSON.stringify({ v: BUILD_MANIFEST_VERSION, key, appBuild, runtime, platform, hash, htmlKb, chunkNames, files }),
    { tmpDir: path.dirname(manifestPath) }
  );
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

export function cleanStaleTempFiles(root) {
  for (const relDir of ["dist", "public", "src/worker"]) {
    const absDir = path.join(root, relDir);
    let entries;
    try { entries = fs.readdirSync(absDir); } catch { continue; }
    for (const name of entries) {
      const m = BUILD_TEMP_RE.exec(name);
      if (!m) continue;
      const pid = Number(m[1]);
      if (pid !== process.pid && !isPidAlive(pid)) {
        try { fs.rmSync(path.join(absDir, name), { recursive: true, force: true }); } catch {}
      }
    }
  }
}

export function syncOutputMtimeOnSkip(root) {
  const htmlPath = path.join(root, "src/worker/html.generated.js");
  let builtMtime;
  try { builtMtime = fs.statSync(htmlPath).mtimeMs; } catch { return; }
  let newest = builtMtime;
  const checkPath = full => {
    let st;
    try { st = fs.statSync(full); } catch { return; }
    if (st.isFile()) {
      if (st.mtimeMs > newest) newest = st.mtimeMs;
      return;
    }
    if (st.isDirectory()) {
      let entries;
      try { entries = fs.readdirSync(full, { recursive: true }); } catch { return; }
      for (const name of entries) {
        const norm = slash(name);
        if (path.posix.basename(norm) === ".DS_Store") continue;
        try {
          const child = fs.statSync(path.join(full, norm));
          if (child.isFile() && child.mtimeMs > newest) newest = child.mtimeMs;
        } catch {}
      }
    }
  };
  try {
    for (const rel of uiSources(root)) checkPath(path.join(root, rel));
  } catch {}
  for (const rel of EXTRA_INPUT_FILES) checkPath(path.join(root, rel));
  for (const { relDir } of EXTRA_INPUT_DIRS) checkPath(path.join(root, relDir));
  for (const rel of MTIME_ONLY_SYNC_PATHS) checkPath(path.join(root, rel));
  if (newest > builtMtime) {
    const target = new Date(Math.max(Date.now(), Math.ceil(newest) + 10));
    try { fs.utimesSync(htmlPath, target, target); } catch {}
  }
}

export function retryFreshBuild(scriptUrl, { force = false, maxRetries = 2 } = {}) {
  const raw = process.env.TOOLDRAWER_BUILD_RETRY;
  const attempt = raw === undefined || raw === "" ? 0 : Number(raw);
  if (!Number.isInteger(attempt) || attempt < 0 || attempt >= maxRetries) {
    throw Error("build-html: source inputs changed during build; re-run after edits settle.");
  }
  const retry = spawnSync(
    process.execPath,
    [...process.execArgv, fileURLToPath(scriptUrl), ...(force ? ["--force"] : [])],
    { cwd: process.cwd(), stdio: "inherit", env: { ...process.env, TOOLDRAWER_BUILD_RETRY: String(attempt + 1) } }
  );
  if (retry.error) throw retry.error;
  if (retry.signal) {
    process.kill(process.pid, retry.signal);
    return;
  }
  if (retry.status !== 0) process.exit(retry.status ?? 1);
}

function readLockOwner(lockPath) {
  let mtimeMs = 0;
  try {
    const st = fs.lstatSync(lockPath);
    mtimeMs = st.mtimeMs;
    if (!st.isFile()) return { invalid: true, mtimeMs };
    const data = JSON.parse(fs.readFileSync(lockPath, "utf8"));
    if (!data || typeof data !== "object" || !Number.isInteger(data.pid) || typeof data.token !== "string") {
      return { invalid: true, mtimeMs };
    }
    return { ...data, mtimeMs };
  } catch (err) {
    if (err?.code === "ENOENT") return null;
    return { invalid: true, mtimeMs };
  }
}

function isLockStale(info, now, corruptGraceMs) {
  if (!info) return false;
  if (info.invalid) return now - info.mtimeMs >= corruptGraceMs;
  // Never reap a lock held by a live PID solely due to age.
  return !isPidAlive(info.pid);
}

function tryAcquireLock(lockPath, owner) {
  const dir = path.dirname(lockPath);
  fs.mkdirSync(dir, { recursive: true });
  const payload = JSON.stringify(owner);
  const tmp = path.join(dir, `.build-html-lock-${process.pid}-${crypto.randomBytes(6).toString("hex")}.tmp`);
  try {
    fs.writeFileSync(tmp, payload, { mode: 0o600 });
    try {
      fs.linkSync(tmp, lockPath);
      return true;
    } catch (err) {
      if (err?.code === "EEXIST") return false;
      if (err?.code === "EPERM" || err?.code === "EXDEV" || err?.code === "ENOTSUP" || err?.code === "ENOSYS") {
        let fd;
        try {
          fd = fs.openSync(lockPath, "wx", 0o600);
          fs.writeSync(fd, payload);
          return true;
        } catch (openErr) {
          if (openErr?.code === "EEXIST") return false;
          throw openErr;
        } finally {
          if (fd !== undefined) fs.closeSync(fd);
        }
      }
      throw err;
    }
  } finally {
    try { fs.rmSync(tmp, { force: true }); } catch {}
  }
}

function releaseLock(lockPath, token) {
  try {
    const cur = readLockOwner(lockPath);
    if (cur && !cur.invalid && cur.token === token) fs.unlinkSync(lockPath);
  } catch {}
}

function clearStaleReapLock(reapLockPath, existing, corruptGraceMs) {
  const dir = path.dirname(reapLockPath);
  const trash = path.join(dir, `.build-html-old-${process.pid}-${crypto.randomBytes(6).toString("hex")}`);
  try {
    // Re-check immediately before moving aside so we minimize racing a live reaper.
    const cur = readLockOwner(reapLockPath);
    if (!cur) return;
    const stillSame = existing.invalid ? cur.invalid : (!cur.invalid && cur.token === existing.token);
    if (!stillSame || !isLockStale(cur, Date.now(), corruptGraceMs)) return;
    fs.renameSync(reapLockPath, trash);
    const moved = readLockOwner(trash);
    if (moved && !moved.invalid && isPidAlive(moved.pid) && moved.token !== existing.token) {
      // A new live reaper replaced the lock right before rename; restore if empty.
      try { fs.renameSync(trash, reapLockPath); } catch {}
      return;
    }
    fs.rmSync(trash, { recursive: true, force: true });
  } catch {
    try { fs.rmSync(trash, { recursive: true, force: true }); } catch {}
  }
}

function tryReapStaleLock(lockPath, reapLockPath, info, corruptGraceMs) {
  const now = Date.now();
  const reapOwner = { pid: process.pid, startedAt: now, token: crypto.randomBytes(8).toString("hex") };
  if (!tryAcquireLock(reapLockPath, reapOwner)) {
    const existing = readLockOwner(reapLockPath);
    if (existing && isLockStale(existing, now, corruptGraceMs)) {
      clearStaleReapLock(reapLockPath, existing, corruptGraceMs);
    }
    return false;
  }
  try {
    const cur = readLockOwner(lockPath);
    if (!cur) return false;
    const same = info.invalid ? cur.invalid : (!cur.invalid && cur.token === info.token);
    if (same && isLockStale(cur, Date.now(), corruptGraceMs)) {
      try {
        fs.rmSync(lockPath, { recursive: true, force: true });
        return true;
      } catch {
        return false;
      }
    }
    return false;
  } finally {
    releaseLock(reapLockPath, reapOwner.token);
  }
}

export async function withBuildLock(root, fn, {
  timeoutMs = DEFAULT_LOCK_TIMEOUT_MS,
  corruptGraceMs = CORRUPT_LOCK_GRACE_MS,
  pollMs = 25,
} = {}) {
  const lockPath = path.join(root, LOCK_REL);
  const reapLockPath = path.join(root, REAP_LOCK_REL);
  const token = crypto.randomBytes(12).toString("hex");
  const start = Date.now();
  let waited = false;
  let stepMs = pollMs;

  while (true) {
    const owner = { pid: process.pid, startedAt: Date.now(), token };
    if (tryAcquireLock(lockPath, owner)) break;
    const info = readLockOwner(lockPath);
    if (Date.now() - start >= timeoutMs) {
      const holder = info?.pid ? `pid ${info.pid}` : "unknown holder";
      throw Error(`build-html: timed out after ${timeoutMs} ms waiting for ${LOCK_REL} (${holder}).`);
    }
    if (info && isLockStale(info, Date.now(), corruptGraceMs)) {
      if (tryReapStaleLock(lockPath, reapLockPath, info, corruptGraceMs)) {
        waited = true;
        if (tryAcquireLock(lockPath, { pid: process.pid, startedAt: Date.now(), token })) break;
      }
    }
    if (Date.now() - start >= timeoutMs) {
      const holder = info?.pid ? `pid ${info.pid}` : "unknown holder";
      throw Error(`build-html: timed out after ${timeoutMs} ms waiting for ${LOCK_REL} (${holder}).`);
    }
    waited = true;
    await delay(stepMs);
    stepMs = Math.min(100, stepMs + 15);
  }

  const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
  const onExit = () => releaseLock(lockPath, token);
  const onSignal = sig => {
    process.off(sig, onSignal);
    // Only release and re-raise when no other listener is keeping the process alive.
    if (process.listenerCount(sig) === 0) {
      releaseLock(lockPath, token);
      for (const s of signals) process.off(s, onSignal);
      process.kill(process.pid, sig);
    }
  };
  process.once("exit", onExit);
  for (const s of signals) process.on(s, onSignal);
  try {
    return await fn({ waited, token });
  } finally {
    process.off("exit", onExit);
    for (const s of signals) process.off(s, onSignal);
    releaseLock(lockPath, token);
  }
}
