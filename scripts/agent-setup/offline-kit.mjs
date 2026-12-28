// Build a portable installer from a trusted checkout pack and the local npm cache.
//   node scripts/agent-setup/offline-kit.mjs --tarball FILE.tgz --out NEW_DIR [--target TARGET] [--cache NPM_CACHE]
//   node scripts/agent-setup/offline-kit.mjs --plan [--target TARGET]
// Targets: darwin-arm64, linux-x64-glibc, linux-arm64-glibc, win32-x64, win32-arm64.
// --plan lists the required packages without checking the cache or writing files.
// Copy NEW_DIR to the target and run node NEW_DIR/install-offline.mjs --out NEW_PROJECT.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { constants, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { readTarGz, sha256Hex, tarballProblems } from "../../tests/local-package/checks.mjs";
import { isMain, readArgs, refuse } from "../args.mjs";
import { defaultCache } from "./offline-env.mjs";
import { archiveName, checkKit, hostTarget, kitFiles } from "../install-offline.mjs";

const lock = new URL("../../packages/tooldrawer/package-lock.json", import.meta.url);
const prefix = "node_modules/tooldrawer";
// The pinned ONNX Runtime archive has no Darwin x64 or musl binding.
const targets = ["darwin-arm64", "linux-x64-glibc", "linux-arm64-glibc", "win32-x64", "win32-arm64"];

export function platformPackages(packages, target) {
  if (!targets.includes(target)) throw Error("Unsupported target. Choose " + targets.join(", ") + ".");
  const [os, arch, libc] = target.split("-");
  const result = {};
  // Nest dependencies in the same places as in the package's own lock. A few
  // runtime dependencies share helpers that are already inside the MCP bundle.
  for (const [name, row] of Object.entries(packages)) {
    if (row.dev) continue;
    if (row.optional && !(row.os?.includes(os) && row.cpu?.includes(arch) && (!row.libc || row.libc.includes(libc)))) continue;
    const copy = { ...row };
    delete copy.resolved;
    delete copy.funding;
    if (row.inBundle) delete copy.integrity;
    result[name ? prefix + "/" + name : prefix] = copy;
  }
  const suffix = os === "linux" ? "-gnu" : os === "win32" ? "-msvc" : "";
  const native = [`@img/sharp-${os}-${arch}`, `@napi-rs/canvas-${os}-${arch}${suffix}`];
  if (os !== "win32") native.push(`@img/sharp-libvips-${os}-${arch}`);
  for (const name of native) {
    if (!result[prefix + "/node_modules/" + name]?.integrity) throw Error("Missing native dependency in lock: " + name);
  }
  for (const row of Object.values(result)) {
    if (row.optionalDependencies) row.optionalDependencies = Object.fromEntries(
      Object.entries(row.optionalDependencies).filter(([name]) => result[prefix + "/node_modules/" + name]));
  }
  return result;
}

function checkPack(data, packages) {
  const entries = readTarGz(data);
  const problems = tarballProblems(entries, { packedBytes: data.length });
  if (problems.length) throw Error(problems.join("\n"));
  const files = new Map(entries.map(entry => [entry.path, entry.data]));
  const pkg = JSON.parse(files.get("package/package.json"));
  for (const key of ["name", "version", "dependencies", "bundleDependencies", "bin", "engines"]) {
    assert.deepEqual(pkg[key], packages[prefix][key], "Pack does not match the package lock: " + key);
  }
  for (const [key, row] of Object.entries(packages)) {
    if (!row.inBundle) continue;
    const file = files.get("package" + key.slice(prefix.length) + "/package.json");
    if (!file || JSON.parse(file).version !== row.version) throw Error("Mismatched bundled dependency: " + key);
  }
  packages[prefix].integrity = "sha512-" + createHash("sha512").update(data).digest("base64");
}

export function cacheFile(cache, integrity) {
  const hex = archiveName(integrity).slice(0, -4);
  return join(cache, "_cacache/content-v2/sha512", hex.slice(0, 2), hex.slice(2, 4), hex.slice(4));
}

export async function buildKit({ tarball, out, cache = defaultCache(), target = hostTarget(), plan }) {
  const packages = platformPackages(JSON.parse(readFileSync(lock)).packages, target);
  if (plan) return { target, version: packages[prefix].version, dependencies: Object.entries(packages)
    .filter(([key, row]) => key !== prefix && !row.inBundle)
    .map(([key, row]) => ({ name: key.slice(prefix.length + "/node_modules/".length), version: row.version, integrity: row.integrity })) };
  const data = readFileSync(tarball);
  checkPack(data, packages);
  const missing = Object.entries(packages).filter(([key, row]) =>
    key !== prefix && !row.inBundle && !existsSync(cacheFile(cache, row.integrity)));
  if (missing.length) throw Error("Use an npm cache prepared for " + target + ". Missing " +
    missing.map(([key, row]) => key.slice(prefix.length + "/node_modules/".length) + "@" + row.version).join(", "));
  mkdirSync(out, { mode: 0o700 });
  try {
    const archives = join(out, "archives");
    mkdirSync(archives);
    for (const [key, row] of Object.entries(packages)) {
      if (row.inBundle) continue;
      const file = join(archives, archiveName(row.integrity));
      if (key === prefix) writeFileSync(file, data);
      else copyFileSync(cacheFile(cache, row.integrity), file, constants.COPYFILE_FICLONE);
    }
    mkdirSync(join(out, "agent-setup"));
    const files = {};
    for (const file of kitFiles) {
      const source = file === "no-network.mjs" ? "../../tests/local-package/" + file : "../" + file;
      copyFileSync(new URL(source, import.meta.url), join(out, file));
      files[file] = sha256Hex(readFileSync(join(out, file)));
    }
    const manifest = JSON.stringify({ format: 1, target, files, packages }, null, 2) + "\n";
    writeFileSync(join(out, "manifest.json"), manifest);
    writeFileSync(join(out, "manifest.sha256"), sha256Hex(manifest) + "\n");
    const { summary } = await checkKit(resolve(out), target);
    return { ...summary, packSha256: sha256Hex(data), installer: resolve(out, "install-offline.mjs") };
  } catch (error) {
    rmSync(out, { recursive: true, force: true });
    throw error;
  }
}

if (isMain(import.meta)) {
  const opts = readArgs(null, import.meta, {
    tarball: { type: "string" }, out: { type: "string" }, cache: { type: "string" },
    target: { type: "string" }, plan: { type: "boolean" },
  });
  if (opts.plan ? opts.tarball || opts.out || opts.cache : !opts.tarball || !opts.out) {
    refuse("Choose --plan or provide --tarball and --out.", import.meta);
  }
  if (opts.out && existsSync(opts.out)) refuse("The destination already exists. Choose a new folder.", import.meta);
  try {
    console.log(JSON.stringify(await buildKit(opts)));
  } catch (error) {
    console.error("Cannot build offline kit.", error.message);
    process.exitCode = 1;
  }
}
