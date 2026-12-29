// Prepare the private FLUX packages offline. Never downloads, uploads or changes pins.
// node scripts/flux-compact-distribution.mjs --q4-package DIR --q8-package DIR [--encoder DIR] (--plan | --out NEW_DIR)
// node scripts/flux-compact-distribution.mjs --verify DIR --pin SHA256 [--rollback DIR --rollback-pin SHA256]
// node scripts/flux-compact-distribution.mjs --check-q4 --q4-package DIR --encoder DIR
// --check-q4 reads generation and editing files in place. Include LICENSE.txt
// (complete Apache 2.0) and NOTICE.txt in the Q4 folder. Name Black Forest Labs,
// FLUX.2 [klein] 4B, the revision, Q4 quantization and the editing encoder.
// Exit 1 for failed checks. Notice checks do not grant release clearance.
// --plan checks source manifests, layout, sizes and tokenizer only. --out also
// verifies and stages every block outside Git. Keep the returned index digest
// separately. --rollback checks a retained distribution without switching it.
import { createHash } from "node:crypto";
import { openAsBlob } from "node:fs";
import { lstat, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import original from "../public/flux/manifest.json" with { type: "json" };
import { fluxCompact } from "../src/tools/flux-compact.js";
import { isMain, readArgs, refuse } from "./args.mjs";
import { encoderPack, verifyEncoder } from "./flux-compact-encoder.mjs";
import { verifyPackage } from "./flux-compact-loader.mjs";
import { modelPart, readPart } from "./flux-delivery.mjs";

const block = 4194304, indexName = "distribution.json";
const digest = data => createHash("sha256").update(data).digest("hex");
const valid = value => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const objectName = sha => sha + ".bin";
const ids = encoder => encoder ? ["q4", "q8", "encoder"] : ["q4", "q8"];
const baseFiles = ["text.bin", "tokenizer.json", "transformer.bin", "vae.bin"];

async function defaults() {
  const shapes = await readFile(new URL("../public/flux/shapes.json", import.meta.url));
  return { original, shapes, packs: { ...fluxCompact, encoder: encoderPack } };
}

async function checked(path, sha, limit) {
  const info = await lstat(path);
  if (!info.isFile() || info.size > limit) throw Error("Invalid distribution file");
  const data = await readFile(path);
  if (digest(data) !== sha) throw Error("Distribution digest mismatch");
  return data;
}

// Derive all offsets from the relay's own range calculation. Never trust an
// offset, key or file name from the distribution being checked.
function layout(id, manifest, pack, stock, shapesSha256) {
  const names = id === "encoder" ? ["encoder.bin"] : baseFiles;
  if (manifest.revision !== stock.revision || manifest.shapesSha256 !== shapesSha256 ||
      manifest.format !== "flux-" + id + "-package-v1" ||
      !isDeepStrictEqual(Object.keys(manifest.files).sort(), names) ||
      (id !== "encoder" && (manifest.repo !== "black-forest-labs/FLUX.2-klein-4B" ||
        !isDeepStrictEqual(manifest.originals, stock.files) ||
        !isDeepStrictEqual(manifest.files["tokenizer.json"], stock.files["tokenizer/tokenizer.json"]))))
    throw Error("Wrong " + id + " source or package");
  const files = {};
  let total = 0;
  for (const name of names) {
    const pin = manifest.files[name], { bytes, sha256 } = pin;
    if (!valid(sha256) || !Number.isSafeInteger(bytes) || bytes <= 0 ||
        !Array.isArray(pin.parts) || pin.parts.length !== Math.ceil(bytes / block))
      throw Error("Invalid file or part count");
    const key = id + "/" + name;
    const parts = pin.parts.map((hash, i) => {
      const part = modelPart("/flux/files/" + key + "?part=" + i, { [key]: pin });
      const raw = Buffer.from(hash, "base64");
      if (!part || raw.length !== 32 || raw.toString("base64") !== hash) throw Error("Invalid part");
      return { offset: part.start, bytes: part.size, sha256: raw.toString("hex") };
    });
    files[name] = { bytes, sha256, parts };
    total += bytes;
  }
  if (total !== pack.bytes) throw Error("Wrong " + id + " size");
  return { pin: pack.pin, bytes: total, files };
}

async function sourceLayout(dirs, config, selected = ids(dirs.encoder)) {
  const { packs, shapes, original: stock } = config;
  const shapesSha256 = digest(shapes), packages = {}, manifests = {};
  for (const id of selected) {
    const pack = packs[id];
    const raw = await checked(join(dirs[id], "manifest.json"), pack.pin, 16 * 1024 ** 2);
    const index = JSON.parse(raw);
    packages[id] = layout(id, index, pack, stock, shapesSha256);
    manifests[id] = raw;
    const files = {}, manifest = new Blob([raw]);
    for (const [name, pin] of Object.entries(index.files)) {
      const path = join(dirs[id], name), info = await lstat(path);
      if (!info.isFile() || info.size !== pin.bytes) throw Object.assign(Error("Invalid source file"), { file: name });
      files[name] = await openAsBlob(path);
    }
    if (id === "encoder")
      await verifyEncoder({ manifest, file: files["encoder.bin"] }, pack.pin, JSON.parse(shapes), stock);
    else await verifyPackage({ manifest, files }, pack.pin, JSON.parse(shapes), stock, pack.bits);
  }
  return { manifests, index: { version: 1, revision: stock.revision, shapesSha256, packages } };
}

const serialize = index => Buffer.from(JSON.stringify(index) + "\n");

function summary(index, verified) {
  const objects = new Map();
  let parts = 0;
  for (const pack of Object.values(index.packages)) {
    for (const file of Object.values(pack.files)) {
      for (const part of file.parts) {
        objects.set(part.sha256, part.bytes);
        parts++;
      }
    }
  }
  return { verified, pin: digest(serialize(index)), packages: Object.keys(index.packages), parts,
    uniqueParts: objects.size, uniquePartBytes: [...objects.values()].reduce((a, b) => a + b, 0) };
}

// Match tensor boundaries as well as transport boundaries, even when they
// split each other. Only one transport block needs to be resident at a time.
async function verifyFile(name, file, tensors, load) {
  const full = createHash("sha256");
  let at = 0, data = Buffer.alloc(0), cursor = 0;
  async function consume(length, tensor) {
    const hash = createHash("sha256");
    while (length) {
      if (cursor === data.length) {
        const part = file.parts[at++];
        if (!part) throw Error("Incomplete file");
        data = await load(part, at - 1);
        if (data.length !== part.bytes) throw Error("Short part");
        full.update(data);
        cursor = 0;
      }
      const slice = data.subarray(cursor, cursor + length);
      hash.update(slice);
      tensor?.update(slice);
      cursor += slice.length;
      length -= slice.length;
    }
    return hash.digest("hex");
  }
  let offset = 0;
  if (name === "tokenizer.json") {
    await consume(file.bytes);
    offset = file.bytes;
  }
  for (const t of Object.values(tensors).filter(t => t.file === name).sort((a, b) => a.offset - b.offset)) {
    if (offset !== t.offset) throw Error("Noncontiguous tensor");
    const hash = createHash("sha256");
    for (const part of t.parts) {
      if (!Number.isSafeInteger(part.bytes) || part.bytes <= 0 || part.bytes > 1048576 ||
          await consume(part.bytes, hash) !== part.sha256) throw Error("Bad tensor part");
      offset += part.bytes;
    }
    if (offset !== t.offset + t.bytes || hash.digest("hex") !== t.sha256) throw Error("Bad tensor");
  }
  if (offset !== file.bytes || full.digest("hex") !== file.sha256) throw Error("Bad file hash or length");
}

// Keep the report independent of local paths and untrusted file contents.
async function checkSource(id, dir, config) {
  const problems = [];
  for (const name of ["manifest.json", ...(id === "encoder" ? ["encoder.bin"] : baseFiles)]) {
    try {
      if (!(await lstat(join(dir, name))).isFile()) problems.push({ name, reason: "invalid file" });
    } catch (error) {
      problems.push({ name, reason: error.code === "ENOENT" ? "missing" : "unreadable" });
    }
  }
  if (problems.length) return { verified: false, problems };
  let source;
  try {
    source = await sourceLayout({ [id]: dir }, config, [id]);
  } catch (error) {
    if (error.file) problems.push({ name: error.file, reason: "invalid size or file type" });
    else if (error.message === "Wrong tokenizer") problems.push({ name: "tokenizer.json", reason: "digest mismatch" });
    else problems.push({ name: "manifest.json", reason: "invalid manifest or package layout" });
    return { verified: false, problems };
  }
  const manifest = JSON.parse(source.manifests[id]), pack = source.index.packages[id];
  for (const [name, file] of Object.entries(pack.files)) {
    try {
      await verifyFile(name, file, manifest.tensors, (part, index) =>
        readPart(join(dir, name), manifest.files[name], { index, start: part.offset, size: part.bytes }));
    } catch {
      problems.push({ name, reason: "unreadable or corrupt payload" });
    }
  }
  return { verified: !problems.length, pin: pack.pin, bytes: pack.bytes, problems };
}

async function notice(dir, name, matches) {
  const path = join(dir, name);
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.size > 1024 ** 2) return "invalid";
    const text = new TextDecoder("utf-8", { fatal: true }).decode(await readFile(path));
    return matches(text) ? "matched" : "invalid";
  } catch (error) {
    return error.code === "ENOENT" ? "missing" : "unreadable";
  }
}

export async function checkQ4(dirs, config) {
  config ??= await defaults();
  const q4 = await checkSource("q4", dirs.q4, config);
  const encoder = await checkSource("encoder", dirs.encoder, config);
  // The repository already carries the complete Apache text, including the appendix.
  const normalize = text => text.trim().replace(/\s+/g, " ");
  const apache = await readFile(new URL("../public/licenses/kokoro.txt", import.meta.url), "utf8");
  const notices = {
    "LICENSE.txt": await notice(dirs.q4, "LICENSE.txt", text => normalize(text) === normalize(apache)),
    "NOTICE.txt": await notice(dirs.q4, "NOTICE.txt", text => {
      const line = normalize(text).toLowerCase();
      return ["black forest labs", "flux.2 [klein] 4b", config.original.revision, "encoder"]
        .every(term => line.includes(term)) && /\bq4\b/.test(line) && /\bquanti[sz](ed|ation)\b/.test(line);
    }),
  };
  const verified = q4.verified && encoder.verified && Object.values(notices).every(status => status === "matched");
  return { verified, q4, encoder, notices };
}

async function verifyCopy(dir, pin, config, { previous = false, filename = indexName } = {}) {
  if (!valid(pin)) throw Error("Expected an independent index digest");
  const raw = await checked(join(dir, filename), pin, 16 * 1024 ** 2);
  const { packages } = JSON.parse(raw), objects = join(dir, "v1");
  if (!(await lstat(objects)).isDirectory()) throw Error("Invalid object directory");
  const index = { version: 1, revision: config.original.revision, shapesSha256: digest(config.shapes), packages: {} };
  const manifests = {}, expected = new Set();
  for (const id of ids(packages.encoder)) {
    // A retained index is authenticated by its separately saved digest. Its
    // package pins can predate the candidate, but must target the same source.
    const pack = previous ? packages[id] : config.packs[id];
    if (!valid(pack.pin)) throw Error("Invalid package pin");
    const name = objectName(pack.pin);
    expected.add(name);
    const manifest = JSON.parse(await checked(join(objects, name), pack.pin, 16 * 1024 ** 2));
    manifests[id] = manifest;
    index.packages[id] = layout(id, manifest, pack, config.original, index.shapesSha256);
  }
  if (!serialize(index).equals(raw)) throw Error("Distribution layout mismatch");
  for (const [id, pack] of Object.entries(index.packages)) {
    for (const [name, file] of Object.entries(pack.files)) {
      for (const part of file.parts) expected.add(objectName(part.sha256));
      await verifyFile(name, file, manifests[id].tensors, part =>
        checked(join(objects, objectName(part.sha256)), part.sha256, part.bytes));
    }
  }
  if (!isDeepStrictEqual(new Set(await readdir(objects)), expected) ||
      !isDeepStrictEqual((await readdir(dir)).sort(), [filename, "v1"])) throw Error("Unexpected distribution contents");
  return summary(index, true);
}

export async function verifyDistribution(dir, pin, rollback, config) {
  config ??= await defaults();
  if (rollback && (!rollback.dir || !valid(rollback.pin) || rollback.pin === pin))
    throw Error("Supply a distinct rollback distribution and digest");
  const result = await verifyCopy(dir, pin, config);
  if (rollback) {
    try {
      result.rollback = await verifyCopy(rollback.dir, rollback.pin, config, { previous: true });
    } catch (error) {
      throw Error("Rollback failed: " + (error.path ? error.code : error.message), { cause: error });
    }
  }
  return result;
}

async function newDirectory(out) {
  const parent = await realpath(dirname(resolve(out)));
  for (let path = parent; ; path = dirname(path)) {
    for (const marker of [".git", indexName, ".pending"]) {
      const entry = await lstat(join(path, marker)).catch(error => {
        if (error.code !== "ENOENT") throw error;
      });
      if (entry) throw Error("Keep distributions outside Git and separate from other copies");
    }
    if (path === dirname(path)) break;
  }
  const directory = join(parent, basename(resolve(out)));
  await mkdir(directory, { mode: 0o700 });
  return directory;
}

export async function prepareDistribution(dirs, out, config) {
  config ??= await defaults();
  const { index, manifests } = await sourceLayout(dirs, config);
  if (!out) return summary(index, false);
  const directory = await newDirectory(out);
  try {
    const objects = join(directory, "v1"), seen = new Set();
    await mkdir(objects);
    async function save(sha, bytes) {
      if (seen.has(sha)) return;
      await writeFile(join(objects, objectName(sha)), bytes, { flag: "wx" });
      seen.add(sha);
    }
    for (const [id, pack] of Object.entries(index.packages)) {
      await save(pack.pin, manifests[id]);
      for (const [name, pin] of Object.entries(JSON.parse(manifests[id]).files)) {
        for (const [i, part] of pack.files[name].parts.entries()) {
          const data = await readPart(join(dirs[id], name), pin, { index: i, start: part.offset, size: part.bytes });
          await save(part.sha256, data);
        }
      }
    }
    // A crash during readback must not leave a completed index behind.
    const raw = serialize(index), filename = ".pending";
    await writeFile(join(directory, filename), raw, { flag: "wx" });
    const result = await verifyCopy(directory, digest(raw), config, { filename });
    await rename(join(directory, filename), join(directory, indexName));
    return result;
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

if (isMain(import.meta)) {
  const string = { type: "string" };
  const flags = readArgs(null, import.meta, {
    "q4-package": string, "q8-package": string, encoder: string, plan: { type: "boolean" }, out: string,
    "check-q4": { type: "boolean" }, verify: string, pin: string, rollback: string, "rollback-pin": string,
  });
  const dirs = { q4: flags["q4-package"], q8: flags["q8-package"], encoder: flags.encoder };
  const rollback = flags.rollback || flags["rollback-pin"] ? { dir: flags.rollback, pin: flags["rollback-pin"] } : null;
  try {
    if (flags["check-q4"]) {
      if (!dirs.q4 || !dirs.encoder || dirs.q8 || flags.verify || flags.pin || flags.plan || flags.out || rollback)
        refuse("Use --check-q4 with only --q4-package and --encoder.", import.meta);
      const report = await checkQ4(dirs);
      console.log(JSON.stringify(report));
      if (!report.verified) process.exitCode = 1;
    } else if (flags.verify) {
      if (!flags.pin || flags.out || flags.plan || dirs.q4 || dirs.q8 || dirs.encoder)
        refuse("Use --verify with --pin and optionally both rollback flags.", import.meta);
      console.log(JSON.stringify(await verifyDistribution(flags.verify, flags.pin, rollback)));
    } else {
      if (!dirs.q4 || !dirs.q8 || !!flags.plan === !!flags.out || flags.pin || rollback)
        refuse("Give both package folders and either --plan or --out.", import.meta);
      console.log(JSON.stringify(await prepareDistribution(dirs, flags.out)));
    }
  } catch (error) {
    console.error(error.path ? "Distribution file error: " + error.code : error.message);
    process.exitCode = 1;
  }
}
