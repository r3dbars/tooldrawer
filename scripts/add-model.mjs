#!/usr/bin/env node
// Pin model files in src/tools/model-files.json, or check every pin file under src/tools offline.
// Never uploads anything. See docs/model-delivery.md for the rules this follows.
//
//   node scripts/add-model.mjs <owner/repo> --revision <40-hex commit> --files <path,path,...>
//        [--from <local dir>] [--key <manifest key>] [--update] [--dry-run]
//   node scripts/add-model.mjs --npm <package@exact version> --files <path,...> --key <manifest key>
//        [--from <local dir>] [--update] [--dry-run]
//        (a runtime module the app loads from jsDelivr, mirrored the same way)
//   node scripts/add-model.mjs --converted --from <dir> --files <path,...> --key <manifest key>
//        --manifest src/tools/<id>/origins.json [--update] [--dry-run]
//        (a file we converted or shrank, which exists nowhere else. It is named by its hash and
//        must be uploaded to the mirror, with the owner's OK, before a release)
//   node scripts/add-model.mjs --check
//
// --manifest <file> and --out <dir> point at other files (tests use them). A
// manifest other than the real one skips the CLI sync.

import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { createGunzip, createGzip } from "node:zlib";
import { guardArgs, isMain, usageText } from "./args.mjs";
import { MODEL_IDS } from "../src/telemetry/vocab.js";
import { pinFiles } from "./pin-files.mjs";
import { syncSharedFiles } from "./sync-cli-shared.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const MANIFEST = path.join(ROOT, "src/tools/model-files.json");
export const CLI_COPY = path.join(ROOT, "packages/tooldrawer/src/shared/model-files.json");
export const BLOCK = 4 * 1024 * 1024; // delivery.js `stride`
export const GZIP_MIN_SAVING = 32 * 1024; // README: gzip copies only where they save at least 32 KiB
const GZIP_OPTIONS = { level: 9 }; // as in scripts/pack-voice.mjs
const WRANGLER_LIMIT = 300 * 1024 * 1024; // larger objects need a multipart upload
const HEX64 = /^[a-f0-9]{64}$/;
const COMMIT = /^[a-f0-9]{40}$/;
// An exact npm version (published versions never change), never a tag or range.
const NPM_PIN = /^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*@\d+\.\d+\.\d+(-[\w.]+)?$/;
const JSDELIVR = "https://cdn.jsdelivr.net/npm/";
const BASE64_SHA256 = /^[A-Za-z0-9+/]{43}=$/;
// The same as MIRROR_PREFIX in src/tools/delivery-policy.js. tests/add-model.test.mjs compares them.
export const MIRROR = "https://models.tooldrawer.app/v1/";
const IMMUTABLE = "public, max-age=31536000, immutable";

class UsageError extends Error {}

async function atomicWrite(filePath, data) {
  const dir = path.dirname(filePath);
  await mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`);
  let renamed = false;
  try {
    await writeFile(tmp, data, { flag: "wx" });
    await rename(tmp, filePath);
    renamed = true;
  } finally {
    if (!renamed) await rm(tmp, { force: true }).catch(() => {});
  }
}

// bytes, sha256 (hex) and parts (base64 SHA-256 of each 4 MiB block), as delivery.js checks them.
export async function hashStream(stream) {
  const whole = createHash("sha256");
  const parts = [];
  let block = createHash("sha256"), filled = 0, bytes = 0;
  for await (const chunk of stream) {
    whole.update(chunk);
    bytes += chunk.length;
    for (let pos = 0; pos < chunk.length;) {
      const n = Math.min(BLOCK - filled, chunk.length - pos);
      block.update(chunk.subarray(pos, pos + n));
      filled += n;
      pos += n;
      if (filled === BLOCK) {
        parts.push(block.digest("base64"));
        block = createHash("sha256");
        filled = 0;
      }
    }
  }
  if (filled) parts.push(block.digest("base64"));
  return { bytes, parts, sha256: whole.digest("hex") };
}

export const hashFile = file => hashStream(createReadStream(file));

export const gzipWorthIt = (bytes, gzipBytes) => bytes - gzipBytes >= GZIP_MIN_SAVING;

// Gzip a file (to `dest`, or only counted when dest is null) and return the wire size.
export async function gzipSize(file, dest) {
  let size = 0;
  const counter = new Writable({ write(chunk, _, done) { size += chunk.length; done(); } });
  if (!dest) {
    await pipeline(createReadStream(file), createGzip(GZIP_OPTIONS), counter);
    return size;
  }
  await mkdir(path.dirname(dest), { recursive: true });
  await pipeline(createReadStream(file), createGzip(GZIP_OPTIONS), createWriteStream(dest));
  await pipeline(createReadStream(dest), counter);
  return size;
}

// One manifest file entry, with the existing key order: bytes, parts, sha256, gzip.
export async function fileEntry(file, { gzipDest = null } = {}) {
  const entry = await hashFile(file);
  if (/\.(gz|br|zst|zip|xz|bz2)$/i.test(file)) {
    if (gzipDest) await rm(gzipDest, { force: true });
    return { entry, gzipFile: null, saved: 0 };
  }
  const tmp = gzipDest && gzipDest + ".partial";
  let gz;
  try {
    gz = await gzipSize(file, tmp);
    if (!gzipWorthIt(entry.bytes, gz)) {
      if (tmp) await rm(tmp, { force: true });
      if (gzipDest) await rm(gzipDest, { force: true });
      return { entry, gzipFile: null, saved: entry.bytes - gz };
    }
    if (tmp) {
      // The .gz object must decode to the original bytes.
      const decoded = await hashStream(createReadStream(tmp).pipe(createGunzip()));
      if (decoded.sha256 !== entry.sha256) throw new Error("Gzip copy did not decode to the original: " + file);
      await rename(tmp, gzipDest);
    }
  } catch (err) {
    if (tmp) await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
  return { entry: { ...entry, gzip: gz }, gzipFile: gzipDest, saved: entry.bytes - gz };
}

export function formatManifest(manifest) {
  return JSON.stringify(manifest, null, 2) + "\n";
}

function sameSourcePin(old, key, { revision, repo, npm }) {
  if (!old) return false;
  if (npm) return old.npm === npm;
  if (old.npm || old.base) return false;
  const oldRepo = old.repo ?? "onnx-community/" + key;
  return old.revision === revision && oldRepo === repo;
}

function assertUpdateCompleteness(old, key, { revision, repo, npm }, fileNames) {
  if (!old || sameSourcePin(old, key, { revision, repo, npm })) return;
  const listed = new Set(fileNames);
  const left = Object.keys(old.files ?? {}).filter(name => !listed.has(name));
  if (left.length) {
    const what = npm || old.npm ? "package pin" : old.revision !== revision ? "revision" : "repo";
    throw new UsageError(`--update changes the ${what} of "${key}" but these pinned files were not listed: ${left.join(", ")}. List every file so none is left pointing at the old ${what}.`);
  }
}

// Add or update one model. Existing keys and files keep their positions.
export function mergeEntry(manifest, key, { revision, repo, npm, files }, { update = false } = {}) {
  const old = manifest[key];
  if (old && !update) throw new UsageError(`"${key}" is already in the manifest. Pass --update to replace its files.`);
  const merged = {};
  if (old && sameSourcePin(old, key, { revision, repo, npm })) Object.assign(merged, old.files);
  else assertUpdateCompleteness(old, key, { revision, repo, npm }, Object.keys(files));
  for (const [name, entry] of Object.entries(files)) {
    const before = old?.files[name];
    if (before?.compact) {
      if (before.sha256 !== entry.sha256) {
        throw new UsageError(`"${name}" has a compact entry built from the old bytes. Remove or rebuild it by hand first.`);
      }
      entry.compact = before.compact;
    }
    merged[name] = entry;
  }
  const value = npm ? { npm, files: merged } : { revision, ...(repo === "onnx-community/" + key ? {} : { repo }), files: merged };
  return old ? Object.fromEntries(Object.entries(manifest).map(([k, v]) => [k, k === key ? value : v])) : { ...manifest, [key]: value };
}

// Offline validation of every entry. Returns a list of problems; empty means it passed.
export function checkManifest(manifest, { text, cliCopy } = {}) {
  const problems = [];
  const fail = (where, message) => problems.push(where + ": " + message);
  if (text !== undefined && text !== formatManifest(manifest)) fail("manifest", "not in the standard 2-space JSON format with a final newline");
  if (cliCopy !== undefined && cliCopy !== text) {
    fail("manifest", "CLI copy differs (run node scripts/sync-cli-shared.mjs)");
  }
  const validSize = bytes => Number.isSafeInteger(bytes) && bytes > 0;
  const checkBlob = (where, f) => {
    if (!validSize(f.bytes)) fail(where, "bytes must be a positive integer");
    if (!HEX64.test(f.sha256 ?? "")) fail(where, "sha256 must be 64 lowercase hex characters");
    if (!Array.isArray(f.parts)) return fail(where, "parts must be a list");
    if (validSize(f.bytes)) {
      const want = Math.ceil(f.bytes / BLOCK);
      if (f.parts.length !== want) fail(where, `parts has ${f.parts.length} hashes, expected ${want} for ${f.bytes} bytes`);
    }
    f.parts.forEach((p, i) => {
      if (!BASE64_SHA256.test(p ?? "") || Buffer.from(p, "base64").length !== 32) fail(where, `parts[${i}] is not a base64 SHA-256`);
    });
  };
  for (const [key, model] of Object.entries(manifest)) {
    if (!model || typeof model.files !== "object") { fail(key, "missing files"); continue; }
    const known = ["revision", "repo", "base", "npm", "mirror", "files"];
    for (const k of Object.keys(model)) if (!known.includes(k)) fail(key, `unknown field "${k}"`);
    if ("mirror" in model && typeof model.mirror !== "boolean") fail(key, "mirror must be true or false");
    if ("revision" in model && !COMMIT.test(model.revision)) fail(key, "revision must be a 40-character commit hash");
    if ("npm" in model && !NPM_PIN.test(model.npm)) fail(key, "npm must be package@exact.version");
    if (["revision", "base", "npm"].filter(k => k in model).length !== 1) fail(key, "needs exactly one pin: revision, base or npm");
    if ("repo" in model && !/^[\w.-]+\/[\w.-]+$/.test(model.repo)) fail(key, "repo must look like owner/name");
    if (Object.keys(model.files).length === 0) fail(key, "has no files");
    for (const [name, file] of Object.entries(model.files)) {
      const where = key + " " + name;
      for (const k of Object.keys(file)) if (!["bytes", "parts", "sha256", "gzip", "compact"].includes(k)) fail(where, `unknown field "${k}"`);
      checkBlob(where, file);
      if ("gzip" in file && (!validSize(file.gzip) || (validSize(file.bytes) && file.gzip >= file.bytes))) {
        fail(where, "gzip must be a positive byte count smaller than bytes");
      }
      if ("compact" in file) {
        const c = file.compact, w = where + " (compact)";
        const keys = Object.keys(c ?? {}).sort().join(",");
        if (keys !== "bytes,decoded,parts,sha256") fail(w, `must have exactly bytes, parts, sha256, decoded (has ${keys})`);
        checkBlob(w, c);
        if (!HEX64.test(c.decoded ?? "")) fail(w, "decoded must be 64 lowercase hex characters");
        if (c.decoded === file.sha256) fail(w, "decoded must not equal the original sha256");
      }
    }
  }
  return problems;
}

function parseArgs(argv) {
  const opts = { files: [] };
  const flags = { "--revision": "revision", "--npm": "npm", "--files": "files", "--from": "from", "--key": "key", "--manifest": "manifest", "--out": "out" };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--update") opts.update = true;
    else if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--check") opts.check = true;
    else if (arg === "--converted") opts.converted = true;
    else if (flags[arg]) {
      const value = argv[++i];
      if (value === undefined || value.startsWith("--")) throw new UsageError(`${arg} needs a value`);
      opts[flags[arg]] = arg === "--files" ? value.split(",").map(s => s.trim()).filter(Boolean) : value;
    } else if (arg.startsWith("-")) throw new UsageError(`Unknown option ${arg}`);
    else if (!opts.repo) opts.repo = arg;
    else throw new UsageError(`Unexpected argument ${arg}`);
  }
  return opts;
}

async function fetchFile(url, dest) {
  const response = await fetch(url, { redirect: "follow" });
  if (!response.ok || !response.body) throw new Error(`Download failed (${response.status}): ${url}`);
  await mkdir(path.dirname(dest), { recursive: true });
  const tmp = dest + ".partial";
  let renamed = false;
  try {
    await pipeline(Readable.fromWeb(response.body), createWriteStream(tmp));
    await rename(tmp, dest);
    renamed = true;
  } finally {
    if (!renamed) await rm(tmp, { force: true }).catch(() => {});
  }
}

async function readDownloadState(statePath, pinId) {
  try {
    const parsed = JSON.parse(await readFile(statePath, "utf8"));
    if (parsed && parsed.pin === pinId && parsed.files && typeof parsed.files === "object") return parsed;
  } catch {}
  return { pin: pinId, files: {} };
}

async function verifiedCachedDownload(local, saved) {
  if (!saved || !Number.isSafeInteger(saved.bytes) || !HEX64.test(saved.sha256 ?? "")) return false;
  try {
    const info = await stat(local);
    if (!info.isFile() || info.size !== saved.bytes) return false;
    const actual = await hashFile(local);
    return actual.bytes === saved.bytes && actual.sha256 === saved.sha256;
  } catch {
    return false;
  }
}

async function readText(file) {
  return existsSync(file) ? readFile(file, "utf8") : undefined;
}

// Without --manifest this covers the shared manifest and every tool's own pins.
async function runCheck(opts, log) {
  if (opts.manifest) return checkFile(path.resolve(opts.manifest), log);
  let failed = 0;
  for (const name of pinFiles()) failed |= await checkFile(path.join(ROOT, name), log);
  return failed;
}

async function checkFile(file, log) {
  const name = path.relative(ROOT, file);
  const text = await readFile(file, "utf8");
  let manifest;
  try { manifest = JSON.parse(text); } catch (error) {
    log.error(`Manifest check failed in ${name}: ${error.message}`);
    return 1;
  }
  const real = file === MANIFEST;
  const cliCopy = real ? (await readText(CLI_COPY)) ?? "" : undefined;
  const problems = checkManifest(manifest, { text, cliCopy });
  const count = Object.values(manifest).reduce((n, m) => n + Object.keys(m.files ?? {}).length, 0);
  if (problems.length) {
    log.error(`Manifest check failed in ${name} (${problems.length} problem${problems.length > 1 ? "s" : ""}):`);
    for (const p of problems) log.error("  - " + p);
    return 1;
  }
  log.log(`Manifest OK: ${name}, ${Object.keys(manifest).length} models, ${count} files${real ? ", CLI copy matches" : ""}.`);
  return 0;
}

async function runAdd(opts, log) {
  if (opts.npm) {
    if (opts.repo || opts.revision) throw new UsageError("--npm replaces the repo and --revision.");
    if (!NPM_PIN.test(opts.npm)) throw new UsageError(`--npm must name an exact version, like pkg@1.2.3, not "${opts.npm}". Tags and ranges move.`);
    if (!opts.key) throw new UsageError("--npm needs --key <manifest key>.");
  } else if (opts.converted) {
    if (opts.repo || opts.revision) throw new UsageError("--converted takes no repo or --revision: this file is not in one. Keep the source in the trial's receipt.");
    if (!opts.from || !opts.key || !opts.manifest) throw new UsageError("--converted needs --from, --key and --manifest.");
  } else {
    if (!opts.repo || !/^[\w.-]+\/[\w.-]+$/.test(opts.repo)) throw new UsageError("Give the Hugging Face repo as owner/name.");
    if (!opts.revision) throw new UsageError("--revision is required.");
    if (!COMMIT.test(opts.revision)) {
      throw new UsageError(`--revision must be a 40-character commit hash, not "${opts.revision}". Branch and tag names move; find the commit on the repo's "Files" page.`);
    }
  }
  if (!opts.files.length) throw new UsageError("--files is required.");
  const seenFiles = new Set();
  for (const name of opts.files) {
    if (name.startsWith("/") || name.split("/").includes("..")) throw new UsageError(`Bad file path "${name}": use the path inside the repo.`);
    if (seenFiles.has(name)) throw new UsageError(`Duplicate file in --files: "${name}".`);
    seenFiles.add(name);
  }
  const key = opts.key ?? opts.repo.split("/")[1];
  const manifestFile = path.resolve(opts.manifest ?? MANIFEST);
  const text = await readFile(manifestFile, "utf8").catch(error => {
    if (error.code === "ENOENT" && manifestFile !== MANIFEST && !opts.update) return null;
    throw error;
  });
  let manifest;
  try {
    manifest = JSON.parse(text ?? "{}");
  } catch (error) {
    throw new Error(`Existing manifest is not valid JSON (${manifestFile}): ${error.message}`);
  }
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new Error(`Existing manifest must be a JSON object (${manifestFile}).`);
  }
  if (Object.keys(manifest).length) {
    const existingProblems = checkManifest(manifest);
    if (existingProblems.length) {
      throw new Error("The existing manifest fails the manifest check:\n  - " + existingProblems.join("\n  - "));
    }
  }
  if (manifest[key] && !opts.update) throw new UsageError(`"${key}" is already in the manifest. Pass --update to replace its files.`);
  if (opts.converted && manifest[key] && manifest[key].base !== MIRROR) throw new UsageError(`"${key}" is pinned to its source. Give the converted copy a key of its own.`);
  if (!opts.converted) assertUpdateCompleteness(manifest[key], key, { revision: opts.revision, repo: opts.repo, npm: opts.npm }, opts.files);
  if (opts.from) {
    for (const name of opts.files) {
      const local = path.resolve(opts.from, name);
      if (!existsSync(local)) throw new UsageError(`Missing local file ${local}`);
    }
  }
  const labels = manifestFile === MANIFEST ? await import("./model-labels.mjs") : null;
  if (labels) {
    const dummyFiles = Object.fromEntries(opts.files.map(name => [name, {
      bytes: 1, parts: ["AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="],
      sha256: manifest[key]?.files?.[name]?.sha256 ?? "0".repeat(64),
    }]));
    const previewPin = opts.npm ? { npm: opts.npm, files: dummyFiles } : { revision: opts.revision, repo: opts.repo, files: dummyFiles };
    const preview = mergeEntry(manifest, key, previewPin, { update: opts.update });
    labels.render(preview);
  }
  const out = path.resolve(opts.out ?? path.join(ROOT, "dist/model-onboard", key));
  const pinId = opts.npm ? `npm:${opts.npm}` : `hf:${opts.repo}@${opts.revision}`;
  const statePath = path.join(out, ".add-model-state.json");
  const downloadState = !opts.from ? await readDownloadState(statePath, pinId) : null;

  const files = {};
  const uploads = [];
  for (const name of opts.files) {
    let local;
    if (opts.from) {
      local = path.resolve(opts.from, name);
    } else {
      local = path.join(out, "files", name);
      if (await verifiedCachedDownload(local, downloadState.files[name])) {
        log.log(`Reusing verified download ${local}`);
      } else {
        const url = opts.npm ? JSDELIVR + opts.npm + "/" + name : `https://huggingface.co/${opts.repo}/resolve/${opts.revision}/${name}`;
        log.log(`Downloading ${url}`);
        await fetchFile(url, local);
      }
    }
    const { entry, gzipFile, saved } = await fileEntry(local, { gzipDest: opts.dryRun ? null : path.join(out, "gzip", name + ".gz") });
    if (downloadState && !opts.dryRun) {
      downloadState.files[name] = { bytes: entry.bytes, sha256: entry.sha256 };
      await atomicWrite(statePath, JSON.stringify(downloadState, null, 2) + "\n");
    }
    const note = entry.gzip ? `gzip ${entry.gzip} (saves ${saved} when mirrored; raw ${entry.bytes} direct)` : `no gzip (saves ${Math.max(saved, 0)} < ${GZIP_MIN_SAVING})`;
    log.log(`  ${name}: ${entry.bytes} bytes, ${entry.parts.length} part${entry.parts.length > 1 ? "s" : ""}, ${note}`);
    files[opts.converted ? entry.sha256 + ".bin" : name] = entry;
    const type = contentType(name);
    uploads.push({ key: `v1/${entry.sha256}.bin`, file: local, bytes: entry.bytes, type });
    if (entry.gzip) uploads.push({ key: `v1/${entry.sha256}.bin.gz`, file: gzipFile ?? "(not written in --dry-run)", bytes: entry.gzip, gzip: true, type });
  }

  const pin = opts.npm ? { npm: opts.npm, files } : { revision: opts.revision, repo: opts.repo, files };
  // mirror: true makes the release check look for the object. A plain base would pass unseen.
  const next = opts.converted ? { ...manifest, [key]: { base: MIRROR, mirror: true, files } } : mergeEntry(manifest, key, pin, { update: opts.update });
  const problems = checkManifest(next);
  if (problems.length) throw new Error("The new entry fails the manifest check:\n  - " + problems.join("\n  - "));
  const nextLabels = labels ? labels.render(next) : null;
  log.log("\n" + JSON.stringify({ [key]: next[key] }, null, 2));

  if (opts.dryRun) {
    log.log("\nDry run: the manifest was not changed.");
    return 0;
  }
  const previousCliCopy = manifestFile === MANIFEST ? await readText(CLI_COPY) : undefined;
  if (text === null) await mkdir(path.dirname(manifestFile), { recursive: true });
  await atomicWrite(manifestFile, formatManifest(next));
  try {
    if (manifestFile === MANIFEST) {
      const result = await syncSharedFiles({ root: ROOT, only: ["src/tools/model-files.json"] });
      log.log(result.updated.length ? "Synced the CLI copy (packages/tooldrawer/src/shared/model-files.json)." : "CLI copy already in sync.");
      // The collector accepts only generated model_rev labels.
      if (await readFile(labels.OUT, "utf8").catch(() => "") !== nextLabels) {
        await atomicWrite(labels.OUT, nextLabels);
        log.log("Updated the model telemetry labels (src/telemetry/model-labels.js).");
      }
    } else {
      log.log("Custom --manifest: skipped the CLI sync.");
    }
  } catch (error) {
    if (text === null) await rm(manifestFile, { force: true }).catch(() => {});
    else await atomicWrite(manifestFile, text).catch(() => {});
    if (manifestFile === MANIFEST && previousCliCopy !== undefined) {
      await atomicWrite(CLI_COPY, previousCliCopy).catch(() => {});
    }
    throw error;
  }
  log.log(`\nWrote "${key}" to ${path.relative(process.cwd(), manifestFile) || manifestFile}.`);
  printNextSteps(key, uploads, log);
  return 0;
}

// A JavaScript module keeps a script type on the mirror, so a page whose
// policy refuses blob: modules can import the verified mirror URL directly.
export const contentType = name => /\.m?js$/.test(name) ? "text/javascript" : "application/octet-stream";

function printNextSteps(key, uploads, log) {
  const lines = ["", "Next steps", "", "1. Upload these content-addressed objects to the tooldrawer-models bucket. NEEDS JUSTIN'S OK - NOT RUN.", "   Upload before the manifest change reaches any user. Never overwrite an existing key.", ""];
  for (const u of uploads) {
    const cache = u.gzip ? IMMUTABLE + ", no-transform" : IMMUTABLE;
    const type = u.type ?? "application/octet-stream";
    lines.push(`   ${u.key}`, `     file: ${u.file}`, `     bytes: ${u.bytes}`, `     Content-Type: ${type}${u.gzip ? ", Content-Encoding: gzip" : ""}`, `     Cache-Control: ${cache}`);
    if (u.bytes > WRANGLER_LIMIT) lines.push("     Over the Wrangler CLI limit: use a multipart upload with the same headers.");
    else lines.push(`     npx wrangler r2 object put tooldrawer-models/${u.key} --remote --file "${u.file}" --content-type ${type}${u.gzip ? " --content-encoding gzip" : ""} --cache-control "${cache}"`);
    lines.push("");
  }
  const family = key.toLowerCase();
  if (!MODEL_IDS.some(id => id !== "other" && family.includes(id.replace("_", "-")))) {
    lines.push(`2. "${key}" matches no family in MODEL_IDS (src/telemetry/vocab.js). Add one if none fits:`, `   ${MODEL_IDS.join(", ")}`, "");
  } else lines.push("2. MODEL_IDS in src/telemetry/vocab.js already has a matching family.", "");
  lines.push("3. Add the license under public/licenses/ and a source link in the README's \"Serving model files\" section.", "");
  lines.push("4. After the upload: npm run models -- --verify", "   Then: npm run models (full hash check) and npm run check.");
  log.log(lines.join("\n"));
}

export async function main(argv = process.argv.slice(2), log = console) {
  try {
    const opts = parseArgs(argv);
    return opts.check ? await runCheck(opts, log) : await runAdd(opts, log);
  } catch (error) {
    log.error(error instanceof UsageError ? `${usageText(import.meta)}\n\n${error.message}` : "Error: " + (error?.message ?? error));
    return error instanceof UsageError ? 2 : 1;
  }
}

if (isMain(import.meta)) {
  guardArgs("add-model", import.meta);
  process.exitCode = await main();
}
