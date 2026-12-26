// Usage: node scripts/model-coverage.mjs [--json] [--flux-runs DIR]
// Audit model pins and cold payload estimates offline, without a build or model cache.
// --json includes individual files, runtime paths, duplicate hashes and optional assets.
// --flux-runs also checks pinned q8-next and compact26 manifests under DIR (metadata only).
// Exits 1 for broken coverage. Unknown lengths stay unknown and do not fail the audit.
import { createHash } from "node:crypto";
import { globSync, lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliDecompressSync } from "node:zlib";
import { isMain, readArgs } from "./args.mjs";
import { checkManifest } from "./add-model.mjs";
import { inventory as gzipInventory } from "./bench/gzip-assets.mjs";
import { SHARED_FILES } from "./sync-cli-shared.mjs";
import { sourcePins } from "./model-labels.mjs";
import { encoderPack, expectedEncoder } from "./flux-compact-encoder.mjs";
import { expectedTensors } from "./flux-compact-loader.mjs";
import { fluxCompact } from "../src/tools/flux-compact.js";
import { isMirrored, originUrlOf, wireBytesOf } from "../src/tools/delivery-policy.js";
import { downloadMB } from "../src/tools/model-storage.js";
import { VIDEO_ASSETS } from "../src/tools/edit-video/assets.js";
import { CHECKS, NANO_FILES } from "../src/tools/edit-video/precise.js";
import { REFRAME_ASSETS } from "../src/tools/reframe-video/assets.js";
import { FIND_MOMENTS_ASSETS, FIND_MOMENTS_FILES } from "../src/tools/find-moments/assets.js";
import { IDENTIFY_SPEAKERS_ASSETS, IDENTIFY_SPEAKERS_GRAPH_FILE, IDENTIFY_SPEAKERS_WEIGHTS_FILE } from "../src/tools/identify-speakers/assets.js";
import { REMOVE_MUSIC_ASSETS } from "../src/tools/remove-music/assets.js";
import { webUpscaler } from "../src/tools/real-upscale.js";
import { KOKORO_VOICES } from "../src/tools/kokoro-voices.js";
import * as early from "../src/tools/kokoro-js/early-pins.js";
import { kittenRuntime } from "../src/tools/kitten.js";
import { phononRuntime } from "../src/tools/phonon.js";
import { PHONON_VOICES } from "../src/tools/phonon-voices.js";
import { PREPARE_TARGETS } from "../packages/tooldrawer/src/core/assets.mjs";
import { VIDEO_FILES, CAPTION_FILES } from "../packages/tooldrawer/src/core/video-assets.mjs";
import { DEFAULT_VOICE } from "../packages/tooldrawer/src/tools/voices.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const read = path => readFileSync(root + path);
const json = path => JSON.parse(read(path));
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const sum = values => values.reduce((a, b) => a + b, 0);
const unique = (rows, key) => [...new Map(rows.map(row => [row[key], row])).values()];
const fluxPath = "public/flux/manifest.json";
const shared = "src/tools/model-files.json";
const upscale = "src/tools/upscale-model.json";
const cliOnly = "packages/tooldrawer/src/core/origin-models.json";

// Discover by shape as well as by the CLI sync list. A newly pinned file must
// acquire a consumer independently of the manifest in order to pass.
function inventory(issues) {
  const copies = new Map(SHARED_FILES.filter(([path]) => path.endsWith(".json")));
  const paths = new Set([...copies.keys(), cliOnly, fluxPath]);
  const manifests = [], files = [];
  const sources = new Set();
  const roots = ["src", "public", "packages/tooldrawer/src"];
  for (const path of globSync(roots.map(dir => dir + "/**/*.json"), { cwd: root }).sort()) {
    if (paths.has(path) || [...copies.values()].includes(path)) continue;
    const data = json(path);
    const hasPins = entry => Object.values(entry?.files ?? {}).some(file => file?.sha256);
    if (hasPins(data) || Object.values(data ?? {}).some(hasPins)) paths.add(path);
  }
  for (const path of paths) {
    const raw = read(path);
    const data = JSON.parse(raw);
    const manifest = path === fluxPath ? { klein: data } : data;
    const copy = copies.get(path);
    if (copy && !read(copy).equals(raw)) issues.push("CLI copy differs: " + copy);
    if (!copy && path !== fluxPath && path !== cliOnly) issues.push("Unclassified manifest: " + path);
    for (const error of checkManifest(manifest)) issues.push(path + ": " + error);
    const before = files.length;
    for (const [key, entry] of Object.entries(manifest)) {
      sources.add(entry.npm ?? entry.repo ?? (entry.base ? key : "onnx-community/" + key));
      const mirrored = isMirrored(entry, path === shared || path === upscale);
      for (const [name, pin] of Object.entries(entry.files)) {
        const { bytes, sha256, gzip, compact } = pin;
        files.push({
          id: path + "#" + key + "/" + name, path, key, name, bytes, sha256, mirrored,
          origin: path === fluxPath ? "flux/" + data.revision + "/" + name : originUrlOf(key, entry, name),
          gzip, compact: compact && { bytes: compact.bytes, sha256: compact.sha256, decoded: compact.decoded },
          losslessBytes: wireBytesOf(pin, { mirrored }),
          preferredBytes: wireBytesOf(pin, { mirrored, preferCompact: true }),
        });
      }
    }
    const rows = files.slice(before);
    manifests.push({ path, copy, models: Object.keys(manifest).length, files: rows.length,
      rawBytes: sum(rows.map(f => f.bytes)), losslessBytes: sum(rows.map(f => f.losslessBytes)),
      potentialGzipBytesSaved: sum(rows.filter(f => f.gzip && !f.mirrored).map(f => f.bytes - f.gzip)) });
  }

  // Serialized voice workers carry some pins outside the JSON manifests.
  function inline(path, key, origin, { sha256, bytes = null, compact }) {
    const match = /^https:\/\/huggingface\.co\/([^/]+\/[^/]+)\/resolve\/[a-f0-9]{40}\/(.+)$/.exec(origin);
    if (!match) throw Error("Invalid inline pin in " + path);
    const [, repo, name] = match;
    sources.add(repo);
    files.push({ id: path + "#" + key + "/" + name, path, key, name, origin, sha256, bytes,
      mirrored: false, losslessBytes: bytes, preferredBytes: bytes, compact });
  }
  for (const newer of [false, true]) {
    for (const [url, sha256] of kittenRuntime().kittenAssets(newer))
      inline("src/tools/kitten.js", newer ? "kitten08" : "kitten", url, { sha256 });
  }
  const { weights, config, tokenizer, voicesRoot } = phononRuntime().phononAssets();
  for (const asset of [weights, config, tokenizer]) inline("src/tools/phonon.js", "phonon", asset.url, asset);
  for (const voice of PHONON_VOICES) inline("src/tools/phonon-voices.js", "phonon-voices", voicesRoot + voice.file, voice);
  for (const { group, name, url, sha } of gzipInventory()) {
    if (group === "Kokoro dictionary") {
      const path = "src/tools/kokoro-js/runtime.js";
      const bytes = Number(read(path).toString().match(/LEXICON_OPTIONS\.integrity, (\d+)/)[1]);
      files.push({ id: path + "#" + name, path, key: "dictionary", name, origin: url, sha256: sha, bytes,
        mirrored: false, losslessBytes: null, preferredBytes: null });
    } else if (!files.some(f => f.sha256 === sha)) issues.push("Uncovered gzip study pin: " + name);
  }
  for (const repo of Object.keys(sourcePins())) if (!sources.has(repo)) issues.push("Missing source pin: " + repo);
  return { manifests, files };
}

// Unique origins within a run, even for two members of one archive.
// Separate known subtotals so an unpinned length cannot masquerade as zero.
export function totals(rows, mode = "preferredBytes") {
  const files = unique(rows, "origin");
  const unknown = files.filter(f => f[mode] == null).map(f => f.id);
  const knownBytes = sum(files.map(f => f[mode] ?? 0));
  return { files: files.length, bytes: unknown.length ? null : knownBytes, knownBytes, unknown };
}

export function duplicates(files, issues) {
  const groups = Map.groupBy(files, f => f.sha256);
  const repeated = [];
  for (const [sha256, rows] of groups) {
    if (!/^[a-f0-9]{64}$/.test(sha256)) issues.push("Invalid SHA-256: " + rows[0].id);
    if (rows.length < 2) continue;
    if (unique(rows, "bytes").length !== 1) issues.push("Conflicting lengths: " + sha256);
    repeated.push({ sha256, bytes: rows[0].bytes, ids: rows.map(f => f.id) });
  }
  for (const [origin, rows] of Map.groupBy(files, f => f.origin)) {
    if (!origin || unique(rows, "sha256").length !== 1) issues.push("Conflicting or missing origin: " + rows[0].id);
  }
  return repeated;
}

export function scenarios(files, issues) {
  const paths = [], covered = new Set();
  function one(label, matches) {
    if (matches.length !== 1) throw Error("Expected one runtime pin for " + label);
    return matches[0];
  }
  const pin = (key, name, path = shared) => one(key + "/" + name,
    files.filter(f => f.key === key && f.name === name && f.path === path));
  const from = (key, names) => names.map(name => pin(key, name));
  function add(id, required, optional = [], mode = "preferredBytes") {
    // The CLI video preparation lists enumerate all pins, even orphan files.
    if (!id.startsWith("cli/prepare/")) {
      for (const file of [...required, ...optional]) covered.add(file.id);
    }
    paths.push({ id, mode, transfer: totals(required, mode), lossless: totals(required, "losslessBytes"),
      raw: totals(required, "bytes"), optional: totals(optional, mode),
      requiredIds: unique(required, "id").map(f => f.id), optionalIds: unique(optional, "id").map(f => f.id) });
  }

  const kokoro = "Kokoro-82M-v1.0-ONNX", q8 = "onnx/model_quantized.onnx", fp32 = "onnx/model.onnx";
  const voices = KOKORO_VOICES.map(v => pin(kokoro, "voices/" + v.id + ".bin"));
  const voice = pin(kokoro, "voices/" + DEFAULT_VOICE + ".bin");
  const others = voices.filter(f => f !== voice);
  const q = pin(kokoro, q8);
  if (q.compact?.sha256 !== early.sha256 || Math.ceil(q.compact.bytes / early.stride) !== early.parts.length)
    issues.push("Progressive Q8 checkpoints differ from the compact pin");
  for (const [variant, file] of [["cpu", q8], ["gpu", fp32]])
    add("web/kokoro/" + variant, [...from(kokoro, [file, "config.json", "tokenizer.json", "tokenizer_config.json"]), voice], others);
  const dict = one("dictionary", files.filter(f => f.key === "dictionary"));
  add("js/kokoro", [q, pin(kokoro, "tokenizer.json"), voice, dict], others, "losslessBytes");
  for (const id of ["kitten", "kitten08"]) add("web/" + id, files.filter(f => f.key === id));
  const phonon = files.filter(f => f.key === "phonon-voices");
  add("web/phonon", [...files.filter(f => f.key === "phonon"), phonon[0]], phonon.slice(1));
  const moonshine = "moonshine-tiny-ONNX";
  const speech = from(moonshine, ["onnx/encoder_model_quantized.onnx", "onnx/decoder_model_merged_quantized.onnx", "tokenizer.json"]);
  add("web/transcribe", [...speech, ...from(moonshine, ["config.json", "tokenizer_config.json", "generation_config.json", "preprocessor_config.json"])]);
  add("js/transcribe", speech);
  const ormbg = "ormbg-ONNX", second = pin("IS-Net", fp32);
  add("web/cutout/cpu", from(ormbg, [q8, "config.json", "preprocessor_config.json"]), [second, pin("IS-Net", "config.json")]);
  add("web/cutout/gpu", [pin(ormbg, q8)], [second]);
  add("web/clean-audio", [pin("rnnoise", "dist/rnnoise.js")]);
  add("web/upscale", [one("upscale", files.filter(f => f.origin === webUpscaler.url))]);
  add("cli/clean-audio/bundled", []);
  for (const [tool, [key, ...names]] of Object.entries(PREPARE_TARGETS)) {
    const rows = names.map(name => pin(key, name, tool === "upscale" ? upscale : shared));
    if (tool === "speak") rows.push(voice);
    add("cli/" + tool, rows, tool === "cutout" ? [second] : tool === "speak" ? others : []);
  }

  // Match the names the workers ask for to the independent download catalogs.
  // Keep the two wheel members visible, but charge their URL only once.
  function asset(tool, catalog, name) {
    const a = one(tool + "/" + name, catalog.filter(f => (f.file ?? f.path) === name));
    const file = one(name, files.filter(f => f.path.startsWith("src/tools/" + tool + "/") && f.origin === a.url));
    if (a.bytes !== file.bytes) issues.push("Size drift: " + file.id);
    (file.aliases ??= []).push(name);
    return file;
  }
  const edit = path => asset("edit-video", VIDEO_ASSETS, path);
  const nano = NANO_FILES.map(name => edit("nano/" + name));
  const optional = VIDEO_ASSETS.filter(a => a.optional).map(a => a.url);
  const probes = nano.filter(f => optional.includes(f.origin));
  const captions = nano.filter(f => !probes.includes(f));
  add("web/add-captions", captions, probes);
  add("web/edit-video", [...captions, ...CHECKS.map(name => edit(name + ".onnx"))], probes);
  for (const [tool, list] of [["edit-video", VIDEO_FILES], ["add-captions", CAPTION_FILES]]) {
    add("cli/prepare/" + tool, list.map(([key, name]) => one(key + "/" + name,
      files.filter(f => f.path.startsWith("src/tools/edit-video/") && f.key === key && f.name === name))));
  }
  const reframe = name => asset("reframe-video", REFRAME_ASSETS, name);
  const picture = ["leanscene-features", "leanscene-head", "yunet", "dfine-nano"].map(name => reframe(name + ".onnx"));
  const sound = [reframe("lr-asd.model"), reframe("silero.onnx")];
  add("web/reframe-video", picture, sound);
  add("cli/prepare/reframe-video", [...picture, ...sound]);
  add("cli/reframe-video/fit", []);
  for (const [tool, catalog, names] of [
    ["find-moments", FIND_MOMENTS_ASSETS, Object.values(FIND_MOMENTS_FILES)],
    ["identify-speakers", IDENTIFY_SPEAKERS_ASSETS, [IDENTIFY_SPEAKERS_GRAPH_FILE, IDENTIFY_SPEAKERS_WEIGHTS_FILE]],
    ["remove-music", REMOVE_MUSIC_ASSETS, ["scnet.onnx"]],
  ]) add("web+cli/" + tool, names.map(name => asset(tool, catalog, name)));

  // prepare all fetches Edit Video before Reframe. Reframe checks the main
  // cache too, so it can reuse the already verified Silero digest.
  const preparation = paths.filter(p => p.id.startsWith("cli/") || p.id.startsWith("web+cli/"));
  const ids = new Set(preparation.flatMap(p => p.requiredIds));
  add("cli/prepare/all", unique(files.filter(f => ids.has(f.id)), "sha256"));
  const shards = new Set(Object.values(json("public/flux/shapes.json")).map(spec => spec[2]));
  shards.add("tokenizer/tokenizer.json");
  add("preview/flux/raw", [...shards].map(name => pin("klein", name, fluxPath)), [], "bytes");
  for (const f of files) if (!covered.has(f.id)) issues.push("Unmapped pin: " + f.id);
  for (const tool of Object.keys(downloadMB)) {
    if (!paths.some(p => p.id.split("/")[1] === tool && p.id.startsWith("web"))) issues.push("Unmapped download: " + tool);
  }
  return paths;
}

// The raw preview downloads whole shards. Reuse the private loader's tensor
// schedule to distinguish text-to-image, reference-only and unused ranges.
// This describes source bytes, not live GPU allocations or measured traffic.
function fluxCoverage(issues) {
  const stock = json(fluxPath), shapes = json("public/flux/shapes.json");
  const encoder = expectedEncoder(shapes, stock);
  const editBytes = sum([...encoder.values()].map(t => t.bytes));
  if (editBytes !== encoderPack.bytes) issues.push("Reference encoder size drift");
  const tokenizer = stock.files["tokenizer/tokenizer.json"].bytes;
  const variants = Object.values(fluxCompact).map(({ id, bits, pin, bytes }) => {
    const scheduled = [...expectedTensors(shapes, stock, bits).values()];
    const sizes = Object.fromEntries([...Map.groupBy(scheduled, t => t.file)]
      .map(([file, tensors]) => [file, sum(tensors.map(t => t.bytes))]));
    if (sum(Object.values(sizes)) + tokenizer !== bytes) issues.push("Package size drift: " + id);
    return { id, manifestSha256: pin, files: { ...sizes, "tokenizer.json": tokenizer }, bytes, withReference: bytes + editBytes };
  });
  const text = expectedTensors(shapes, stock, 4);
  const shards = [];
  for (const [file, { bytes }] of Object.entries(stock.files)) {
    if (!file.endsWith(".safetensors")) continue;
    const row = { file, bytes, generation: 0, referenceOnly: 0, outsideSchedule: 0, metadata: bytes };
    let end = 0;
    for (const [name, [, , , start, length]] of Object.entries(shapes)
      .filter(([, spec]) => spec[2] === file).sort((a, b) => a[1][3] - b[1][3])) {
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(length) || start < end || length <= 0 || start + length > bytes)
        issues.push("Invalid tensor range: " + name);
      end = start + length;
      row.metadata -= length;
      row[text.has(name) ? "generation" : encoder.has(name) ? "referenceOnly" : "outsideSchedule"] += length;
    }
    shards.push(row);
  }
  const outside = Object.keys(shapes).filter(name => !text.has(name) && !encoder.has(name));
  return { shards, generationTensors: text.size, referenceTensors: encoder.size, outside,
    outsideBytes: sum(shards.map(s => s.outsideSchedule)), referenceOnlyBytes: editBytes,
    encoderManifestSha256: encoderPack.pin, variants };
}

// The compact manifests are kept outside Git. Read only the three small
// pinned indexes, never model files or paths supplied by an index.
function packageCoverage(directory, preview) {
  const files = [], tensors = [];
  const packages = [...preview.variants, { id: "encoder", manifestSha256: preview.encoderManifestSha256,
    files: { "encoder.bin": preview.referenceOnlyBytes } }];
  const folders = { q4: "q8-next/q4pack", q8: "q8-next/package", encoder: "compact26/encoder" };
  for (const { id, manifestSha256, files: expected } of packages) {
    const path = join(directory, folders[id], "artifacts", "manifest.json");
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.size > 16 * 1024 ** 2) throw Error("Invalid manifest for " + id);
    const raw = readFileSync(path);
    if (digest(raw) !== manifestSha256) throw Error("Wrong manifest for " + id);
    const index = JSON.parse(raw);
    if (Object.keys(index.files).length !== Object.keys(expected).length) throw Error("Unexpected files in " + id);
    for (const [name, bytes] of Object.entries(expected)) {
      if (index.files[name]?.bytes !== bytes) throw Error("Size drift in " + id + "/" + name);
      files.push({ id: id + "/" + name, bytes, sha256: index.files[name].sha256 });
    }
    for (const { name, bytes, sha256 } of Object.values(index.tensors)) tensors.push({ id: id + "/" + name, bytes, sha256 });
  }
  // Tensors are already inside the files. Never add the two overlap counts.
  const overlap = rows => {
    const distinct = unique(rows, "sha256");
    return { count: rows.length - distinct.length, bytes: sum(rows.map(r => r.bytes)) - sum(distinct.map(r => r.bytes)) };
  };
  return { files, fileOverlap: overlap(files), tensorOverlap: overlap(tensors) };
}

function auxiliary(issues) {
  const patch = read("public/voice/32c7d09e86ad.br");
  const decoded = brotliDecompressSync(patch);
  const sha256 = digest(decoded);
  if (!read("src/tools/kokoro-patch.js").includes(sha256)) issues.push("Kokoro rebuild patch digest drift");
  const graph = ({ bytes, sha256 }) => ({ bytes, sha256 });
  const { front, back } = json("src/tools/reframe-video/lr-asd-graph.json");
  return {
    cachedOriginalFP32ToQ8: { wireBytes: patch.length, decodedBytes: decoded.length, sha256 },
    rebuiltLocally: { clarity: graph(json("src/tools/edit-video/clarity-graph.json")), front: graph(front), back: graph(back) },
    upscaleRuntimeDecodedBytes: webUpscaler.runtimeBytes,
    workerSearchModelSourceBytes: read("src/tools/search-model.generated.js").length,
  };
}

export function modelCoverage({ fluxRuns } = {}) {
  const issues = [];
  const { manifests, files } = inventory(issues);
  const paths = scenarios(files, issues);
  const repeated = duplicates(files, issues);
  const catalog = unique(files.filter(f => f.path !== fluxPath), "sha256");
  const inactive = catalog.filter(f => f.gzip && !f.mirrored);
  const notes = [
    "Cold model payload estimates in bytes. No requests, headers, cache hits, retries or runtime-only libraries counted.",
    "Each path is independent. Web library paths budget all listed config files. Voice paths assume one selection. Other voices are alternatives.",
    "Optional includes Nano probes, the IS-Net hole check or Reframe audio models. CLI video preparation includes probes. Both wheel members share one transfer.",
    "Preferred uses enabled compact copies with changed decoded hashes. Lossless preserves the original. Phonon compact is disabled.",
    "The JS Kokoro path also needs a dictionary. Its wire size is unknown. Progressive audit uses the existing compact Q8 object.",
    "Preview raw counts the full revision. Packed lossless wire size depends on the relay. Private Q4/Q8 packages are alternatives with changed weights.",
    "Catalog totals count each original digest once across all non-FLUX variants, including optional assets. This is not a single install.",
  ];
  const preview = fluxCoverage(issues);
  if (fluxRuns) preview.packages = packageCoverage(fluxRuns, preview);
  return {
    notes, manifests, files, paths, repeated, issues,
    catalog: { raw: totals(catalog, "bytes"), lossless: totals(catalog, "losslessBytes"), preferred: totals(catalog),
      inactiveGzipFiles: inactive.length, potentialGzipBytesSaved: sum(inactive.map(f => f.bytes - f.gzip)) },
    auxiliary: auxiliary(issues), preview,
  };
}

export function summary(report) {
  const amount = t => t.bytes ?? (t.knownBytes + " + " + t.unknown.length + " unknown");
  return [
    ...report.notes, "",
    "Runtime\tPreferred\tLossless\tOriginal\tOptional pool",
    ...report.paths.map(p => [p.id, ...[p.transfer, p.lossless, p.raw, p.optional].map(amount)].join("\t")),
    "", "Manifest\tFiles\tOriginal\tLossless\tPotential gzip savings",
    ...report.manifests.map(m => [m.path, m.files, m.rawBytes, m.losslessBytes, m.potentialGzipBytesSaved].join("\t")),
    "", "Unique non-preview catalog (original): " + amount(report.catalog.raw),
    "Unique non-preview catalog (lossless): " + amount(report.catalog.lossless),
    "Unique non-preview catalog (preferred): " + amount(report.catalog.preferred),
    "Potential gzip savings on unmirrored pins: " + report.catalog.potentialGzipBytesSaved,
    ...report.repeated.map(r => "Repeated SHA-256 (" + r.bytes + " bytes): " + r.ids.join(", ")),
    "Preview tensor bytes outside generation and editing: " + report.preview.outsideBytes,
    ...report.preview.variants.map(p => "Private " + p.id + ": " + p.bytes + " or " + p.withReference + " with reference"),
    ...(report.preview.packages ? ["Private package overlap (files, tensors separately): " +
      report.preview.packages.fileOverlap.bytes + ", " + report.preview.packages.tensorOverlap.bytes] : []),
    report.files.length + " pin references, " + report.issues.length + " issues",
    ...report.issues,
  ].join("\n");
}

if (isMain(import.meta)) {
  const options = readArgs(null, import.meta, { json: { type: "boolean" }, "flux-runs": { type: "string" } });
  const report = modelCoverage({ fluxRuns: options["flux-runs"] });
  console.log(options.json ? JSON.stringify(report, null, 2) : summary(report));
  if (report.issues.length) process.exitCode = 1;
}
