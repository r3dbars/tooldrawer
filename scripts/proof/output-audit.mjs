// Usage: node scripts/proof/output-audit.mjs --report <report.json> --commit <full SHA> --run-id <QA run id>
//   --failure <case directory>   check a failure archive instead (diagnostics only)
// Audit one saved parity run offline against this checkout. Keep out/ beside the report.
// Prints JSON. Exit 0 for complete evidence, 1 for gaps, 2 for invalid arguments or unreadable JSON.
// No inference, network, score writes or wall-clock expiry. See docs/output-audit.md.
import { execFile } from "node:child_process";
import { lstat, readFile, readdir, mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { isDeepStrictEqual, promisify } from "node:util";
import { validQaRun } from "../../src/telemetry/qa-run.js";
import { TOOLS_CATALOG } from "../../src/worker/catalog.js";
import { isMain, readArgs, refuse } from "../args.mjs";
import { pairsOf, VARIANTS } from "../parity/cases.mjs";
import { finishedBackend } from "../parity/backend.mjs";
import { compareCase, limitFor, TOLERANCES, transcriptWords } from "../parity/compare.mjs";
import { surfaceMatrix, surfacesOf } from "../parity/inventory.mjs";
import { findMomentsProblems, identifySpeakersProblems, readWav, removeMusicProblems, sha256 } from "../parity/media.mjs";
import { referenceFor } from "../parity/photos.mjs";

const object = x => x !== null && typeof x === "object" && !Array.isArray(x);
const positive = n => Number.isSafeInteger(n) && n > 0;
const sha = s => typeof s === "string" && /^[a-f0-9]{40}$/.test(s);
const empty = a => Array.isArray(a) && !a.length;
const keys = x => object(x) ? Object.keys(x) : [];
const extensions = { text: "txt", wav: "wav", png: "png", json: "json", video: "mp4" };

// Check exact membership, including multiplicity. Only echo labels from the checkout.
function index(items, key, expected, label, issues) {
  const found = new Map();
  if (!Array.isArray(items)) issues.push(label + " invalid list");
  else for (const item of items) {
    const name = key ? item?.[key] : item;
    if (!expected.includes(name)) issues.push(label + " unexpected");
    else if (found.has(name)) issues.push(label + " duplicate " + name);
    else found.set(name, item);
  }
  for (const name of expected) if (!found.has(name)) issues.push(label + " missing " + name);
  return found;
}

// A justified exclusion from one comparison still leaves a gap if no case exercises that surface.
export function outputRequirements(matrix = surfaceMatrix(), variants = VARIANTS) {
  const issues = [], cases = Object.values(variants).flatMap(group => Object.values(group));
  const tools = new Set(matrix.map(row => row.tool));
  for (const t of TOOLS_CATALOG) if (t.status === "live" && !tools.has(t.id)) issues.push(t.id + " missing from inventory");
  if (!tools.size || !cases.length) issues.push("empty inventory or case list");
  const ids = new Set();
  for (const c of cases) {
    if (!tools.has(c.tool) || ids.has(c.id) || c.surfaces.length < 2 || !Object.hasOwn(extensions, c.output))
      issues.push(c.id + " invalid case definition");
    ids.add(c.id);
  }
  let surfaces = 0;
  for (const row of matrix) {
    const have = surfacesOf(row), plans = cases.filter(c => c.tool === row.tool);
    surfaces += have.length;
    if (!plans.some(c => c.variant === "first")) issues.push(row.tool + " missing first case");
    for (const c of plans)
      index([...c.surfaces, ...keys(c.leftOut)], null, have, c.id + " definition", issues);
    for (const s of have) if (!plans.some(c => c.surfaces.includes(s))) issues.push(row.tool + " uncovered surface " + s);
  }
  return { tools: tools.size, surfaces, cases, issues };
}

function fieldsFor(c, pair) {
  const web = pair.split(":").includes("web");
  const fields = ["hash_equal"];
  if (c.output === "wav") fields.push("rate_equal", "duration_diff_ms", "pcm_mae");
  if (c.variant === "stereo") fields.push("stereo_ok");
  if (c.output === "text") fields.push("text_equal", "wer", "cer");
  if (c.output === "video") fields.push("tracks_equal", "duration_diff_ms", "frames_diff", "pixel_mae", "pcm_mae");
  if (c.heard) fields.push("heard_wer");
  if (c.encoder) fields.push("encoder_input_equal");
  if (c.softwareReference) fields.push("default_export_ok");
  if (c.output === "json") {
    fields.push("json_equal");
    if (["find-moments", "identify-speakers"].includes(c.tool)) fields.push("duration_diff_ms", "count_diff", "timing_diff_ms");
    if (c.tool === "find-moments") fields.push("score_diff");
  }
  if (c.output === "png") {
    if (c.tool !== "upscale" || !web) fields.push("size_equal");
    fields.push("pixel_mae");
    if (c.tool === "cutout") fields.push("alpha_iou", "alpha_mae");
    if (c.tool === "upscale") fields.push("reference_size_equal", "reference_pixels_equal");
    if (web && c.photo) fields.push("web_default_equal");
  }
  return fields;
}

function validMetric(c, pair, key, value) {
  if (!Number.isFinite(value) || value < 0) return false;
  if (key.endsWith("_equal") || key.endsWith("_ok")) return value === 1 || (key === "hash_equal" && value === 0);
  const limit = limitFor(c.id, pair, key);
  if (key === "alpha_iou") return value <= 1 && value >= limit;
  return limit === null ? key === "pcm_mae" && value <= 2 : value <= limit;
}

function checkPhotos(c, photos, issues) {
  const outputs = photos?.outputs;
  index(keys(outputs), null, c.surfaces, c.id + " photo", issues);
  const fingerprint = o => positive(o?.width) && positive(o.height) && typeof o.sha256 === "string" && /^[a-f0-9]{64}$/.test(o.sha256);
  for (const s of c.surfaces) {
    const o = outputs?.[s];
    const target = referenceFor(s, o?.backend);
    if (!fingerprint(o) || (c.tool === "upscale" && (o.sizeMatch !== true || o.pixelMatch !== true ||
      o.width !== target.width || o.height !== target.height || o.sha256 !== target.sha256))) issues.push(c.id + " invalid photo " + s);
  }
  if (!c.surfaces.includes("web")) return;
  const d = photos?.webDefault, web = outputs?.web, limits = TOLERANCES.cutout;
  const within = (x, max) => Number.isFinite(x) && x >= 0 && x <= max;
  let valid = fingerprint(d) && d.ok === true && d.size_equal === 1 && d.width === web?.width && d.height === web.height;
  if (valid && d.backend === "wasm") valid = d.pixel_mae === 0 && d.sha256 === web.sha256;
  else if (valid && d.backend === "webgpu") {
    valid = c.tool === "cutout"
      ? within(d.pixel_mae, limits.pixel_mae) && within(d.alpha_mae, limits.alpha_mae) && within(d.alpha_iou, 1) && d.alpha_iou >= limits.alpha_iou
      : within(d.max, 2) && within(d.mean, 0.01) && d.mean < 0.01 && d.alpha === 0;
  } else valid = false;
  if (!valid) issues.push(c.id + " invalid default photo");
}

function checkCase(c, row, issues) {
  if (row.tool !== c.tool || row.variant !== c.variant) issues.push(c.id + " wrong tool or variant");
  index(row.surfaces, null, c.surfaces, c.id + " surface", issues);
  index(row.ran, null, c.surfaces, c.id + " output", issues);
  if (c.photo) checkPhotos(c, row.photos, issues);
  if (c.softwareReference) {
    index(keys(row.defaults), null, c.surfaces, c.id + " default", issues);
    for (const s of c.surfaces) {
      const d = row.defaults?.[s];
      if (d?.ok !== true || !positive(d.frames) || !(d.worstPsnr === "identical" || Number.isFinite(d.worstPsnr) && d.worstPsnr >= 40))
        issues.push(c.id + " invalid default " + s);
    }
  }
  const pairs = index(row.pairs, "pair", pairsOf(c.surfaces), c.id + " pair", issues);
  for (const [pair, p] of pairs) {
    const label = c.id + " " + pair;
    const basis = c.tool === "upscale" && pair.includes("web") ? "shipped-models" : undefined;
    if (p.match !== 1 || !empty(p.failing) || p.missing !== undefined || p.basis !== basis) issues.push(label + " mismatch");
    const fields = fieldsFor(c, pair);
    index(keys(p.fields), null, fields, label + " field", issues);
    for (const key of fields) if (!validMetric(c, pair, key, p.fields?.[key])) issues.push(label + " invalid " + key);
  }
}

// The runner has no successful skip state, even after saving a file.
function failedState(value) {
  if (!value || typeof value !== "object") return false;
  return value.skipped !== undefined || value.skip !== undefined || value.error !== undefined || value.verdict !== undefined ||
    value.status !== undefined || value.failed !== undefined || value.ok === false || Object.values(value).some(failedState);
}

export function auditManifest(report, { commit, runId } = {}) {
  const { tools, surfaces, cases, issues } = outputRequirements();
  if (!sha(commit) || report?.commit !== commit) issues.push("stale or missing commit");
  if (!validQaRun(runId) || report?.run_id !== runId) issues.push("wrong or missing run id");
  if (report?.partial !== false) issues.push("partial or unconfirmed run");
  if (report?.dirty !== false) issues.push("dirty or unconfirmed checkout");
  if (!Number.isInteger(report?.port) || report.port < 1024 || report.port > 65535) issues.push("invalid port");
  if (typeof report?.at !== "string" || !Number.isFinite(Date.parse(report.at)) || new Date(report.at).toISOString() !== report.at)
    issues.push("invalid start time");
  if (failedState(report)) issues.push("skipped or failed evidence");
  const rows = index(report?.cases, "id", cases.map(c => c.id), "case", issues);
  for (const c of cases) if (rows.has(c.id)) checkCase(c, rows.get(c.id), issues);
  return { commit: sha(report?.commit) ? report.commit : null, runId: validQaRun(report?.run_id) ? report.run_id : null,
    tools, surfaces, cases: cases.length, expectedOutputs: cases.reduce((n, c) => n + c.surfaces.length, 0),
    expectedPairs: cases.reduce((n, c) => n + pairsOf(c.surfaces).length, 0), issues };
}

const readJson = async file => JSON.parse(await readFile(file, "utf8"));
const mediaChecks = new Map([
  ["find-moments", findMomentsProblems], ["identify-speakers", identifySpeakersProblems], ["remove-music", removeMusicProblems],
]);

async function usable(c, file, bytes) {
  const check = mediaChecks.get(c.tool);
  if (check && (await check(file)).length) return false;
  switch (c.output) {
    case "text": return !!transcriptWords(new TextDecoder("utf-8", { fatal: true }).decode(bytes)).trim();
    case "json": return !!check;
    case "wav": {
      const { rate, channels, samples } = readWav(bytes);
      return rate > 0 && channels > 0 && bytes.readUInt32LE(4) + 8 === bytes.length &&
        samples.length % channels === 0 && samples.some(x => x !== 0);
    }
    // compareCase decodes these after we check the container and directory.
    case "png": return bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a";
    case "video": return bytes.toString("ascii", 4, 8) === "ftyp";
    default: return false;
  }
}

function expectedFiles(c) {
  const saves = new Set(), sidecars = new Set();
  const ext = "." + extensions[c.output];
  for (const s of c.surfaces) {
    saves.add(s + ext);
    if (c.encoder) sidecars.add(s + ".encoder.json");
    if (c.tool === "upscale" && ["cli", "local-mcp"].includes(s)) sidecars.add(s + ".backend.json");
    if (["web", "panel", "directory"].includes(s)) sidecars.add(s + ".meta.json");
  }
  if (c.photo && c.surfaces.includes("web")) {
    saves.add("web-default.png");
    sidecars.add("web-default.meta.json");
  }
  return { saves, sidecars, ext };
}

// Never take a path from the report. Check every entry before the parity reader can
// silently overwrite one result with another, follow a symlink or ignore a stray file.
async function inspectDirectory(c, dir, run, normal = false) {
  const { start, end, issues, seen } = run;
  const label = c.id + (normal ? " default" : "");
  if (!(await lstat(dir)).isDirectory()) throw Error();
  const { saves, sidecars, ext } = expectedFiles(c);
  const names = await readdir(dir);
  const defaults = c.softwareReference && !normal;
  const expected = [...saves, ...sidecars, ...(defaults ? ["default"] : [])];
  for (const name of names.sort()) {
    if (expected.includes(name)) continue;
    const surface = name.split(".")[0];
    issues.push(label + (c.surfaces.includes(surface) ? " duplicate or wrong output " + surface : " unexpected file"));
  }
  for (const name of [...saves, ...sidecars]) {
    const file = join(dir, name);
    if (!names.includes(name)) { issues.push(label + " missing " + name); continue; }
    try {
      const stat = await lstat(file);
      if (!stat.isFile() || !stat.size || stat.nlink !== 1) throw Error();
      if (stat.mtimeMs < start || stat.mtimeMs > end) issues.push(label + " stale " + name);
      if (saves.has(name)) {
        const bytes = await readFile(file);
        if (!await usable(c, file, bytes)) throw Error();
        // Identical files on different surfaces are common. Different jobs on the
        // same surface (e.g. short and long transcripts) must have distinct results.
        const key = [c.tool, normal, name, sha256(bytes)].join(":");
        const previous = seen.get(key);
        if (previous && (!isDeepStrictEqual(previous.input, c.input) || !isDeepStrictEqual(previous.edit, c.edit)))
          issues.push(label + " repeats " + previous.id + " " + name);
        seen.set(key, c);
      } else {
        const meta = await readJson(file);
        // A list of model sessions. A route that failed before the last one is normal.
        if (name.endsWith(".backend.json")) {
          if (!finishedBackend(meta)) throw Error();
          continue;
        }
        if (!object(meta) || failedState(meta)) throw Error();
        if (name.endsWith(".meta.json") && name !== "web-default.meta.json" &&
            (meta.ext !== ext || !Number.isFinite(meta.ms) || meta.ms < 0)) throw Error();
      }
    } catch { issues.push(label + " invalid " + name); }
  }
  if (defaults) await inspectDirectory(c, join(dir, "default"), run, true);
}

async function verifyCase(c, row, dir, run) {
  const { issues } = run;
  const before = issues.length;
  try {
    await inspectDirectory(c, dir, run);
    if (issues.length !== before) return false;
    const actual = await compareCase(c, dir);
    if (!isDeepStrictEqual(actual.photos, row.photos) || !isDeepStrictEqual(actual.defaults, row.defaults))
      issues.push(c.id + " saved photo or default differs");
    for (const p of actual.pairs) {
      const reported = row.pairs?.find(x => x?.pair === p.pair);
      const fields = { ...reported?.fields };
      // Speech recognition is never rerun. The recorded WER still has to pass checkCase.
      if (c.heard) delete fields.heard_wer;
      if (p.match !== 1 || !isDeepStrictEqual(p.fields, fields)) issues.push(c.id + " " + p.pair + " artifact mismatch");
    }
  } catch { issues.push(c.id + " missing or unreadable artifacts"); }
  return issues.length === before;
}

async function checkPlan(file, report, { start, end, issues }) {
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.mtimeMs < start || info.mtimeMs > end) throw Error();
    const plan = await readJson(file);
    const rows = report.cases.map(({ tool, id, variant, surfaces }) => ({ tool, id, variant, surfaces }));
    const mcp = Object.fromEntries(surfaceMatrix().filter(r => r.surfaces.panel || r.surfaces.directory)
      .map(r => [r.tool, r.surfaces.panel ?? r.surfaces.directory]));
    if (!isDeepStrictEqual(plan.cases, rows) || !isDeepStrictEqual(plan.mcp, mcp) || failedState(plan))
      issues.push("plan differs from report or catalog");
  } catch { issues.push("missing, stale or unreadable plan"); }
}

// This is the only release verdict. Manifest inspection alone cannot verify a saved result.
export async function auditRun(file, expected) {
  file = resolve(file);
  const info = await lstat(file);
  if (!info.isFile()) throw Error();
  const report = await readJson(file);
  const result = auditManifest(report, expected), { issues } = result;
  const start = Date.parse(report?.at), end = info.mtimeMs;
  if (start > end) issues.push("report predates run");
  const run = { start, end, issues, seen: new Map() };
  await checkPlan(join(dirname(file), "plan.json"), report, run);
  const out = join(dirname(file), "out");
  let replayedCases = 0;
  try {
    if (!(await lstat(out)).isDirectory()) throw Error();
    const { cases } = outputRequirements();
    const dirs = index(await readdir(out), null, cases.map(c => c.id), "artifact directory", issues);
    for (const c of cases) {
      const row = Array.isArray(report?.cases) && report.cases.find(x => x?.id === c.id);
      if (row && dirs.has(c.id) && await verifyCase(c, row, join(out, c.id), run)) replayedCases++;
    }
  } catch { issues.push("missing or unreadable out directory"); }
  return { pass: !issues.length && replayedCases === result.cases, ...result, replayedCases };
}

// Reserve one directory atomically per failure. Never evict someone else's evidence.
const maxBytes = 96 * 1024 * 1024;
async function reserve(root) {
  await mkdir(root, { recursive: true, mode: 0o700 });
  if (!(await lstat(root)).isDirectory()) throw Error("invalid archive root");
  for (let slot = 1; slot <= 8; slot++) {
    const dir = join(root, String(slot));
    try { await mkdir(dir, { mode: 0o700 }); return dir; }
    catch (e) { if (e.code !== "EEXIST") throw e; }
  }
  throw Error("all eight archive slots full");
}

function evidenceFiles(c) {
  const files = [];
  if (c.input.file) files.push("in/" + c.input.file);
  if (c.input.file === "edit-video.mp4") files.push("in/edit-video.json");
  const { saves, sidecars } = expectedFiles(c);
  for (const prefix of c.softwareReference ? ["out/", "out/default/"] : ["out/"])
    for (const name of [...saves, ...sidecars]) files.push(prefix + name);
  return files;
}

// Paths come only from the checked-in case, including on replay.
async function regularBytes(base, name, remaining) {
  base = resolve(base);
  const file = join(base, name);
  if (!file.startsWith(base + sep)) throw Error();
  for (let d = dirname(file); d !== base; d = dirname(d))
    if (!(await lstat(d)).isDirectory()) throw Error();
  const stat = await lstat(file);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > remaining) throw Error();
  const bytes = await readFile(file);
  if (bytes.length !== stat.size) throw Error();
  return bytes;
}

export async function saveFailure(root, source, c, report, reason) {
  const dir = await reserve(root);
  const { at, commit, dirty, run_id, port } = report;
  const row = report.cases.find(r => r.id === c.id);
  const files = {}, omitted = [];
  let remaining = maxBytes - 1024 * 1024 - 64;
  for (const name of evidenceFiles(c)) {
    const path = name.replace(/^out\//, "out/" + c.id + "/");
    try {
      const bytes = await regularBytes(source, path, remaining);
      remaining -= bytes.length;
      const dest = join(dir, name);
      await mkdir(dirname(dest), { recursive: true, mode: 0o700 });
      await writeFile(dest, bytes, { flag: "wx", mode: 0o600 });
      files[name] = { bytes: bytes.length, sha256: sha256(bytes) };
    } catch { omitted.push(name); }
  }
  const repro = "npm run parity -- --port $QA_PORT --no-scores --keep --tools " + c.tool +
    " --variants " + c.variant + " --surfaces " + c.surfaces.join(",");
  const manifest = JSON.stringify({ at, commit, dirty, run_id, port, reason, node: process.version,
    id: c.id, surfaces: c.surfaces, input: c.input, row, files, omitted, repro }, null, 2);
  if (Buffer.byteLength(manifest) > 1024 * 1024) throw Error("manifest too large");
  await writeFile(join(dir, "failure.json"), manifest, { flag: "wx", mode: 0o600 });
  await writeFile(join(dir, "failure.sha256"), sha256(manifest), { flag: "wx", mode: 0o600 });
  return { dir, omitted };
}

export async function auditFailure(directory) {
  const dir = resolve(directory), issues = [];
  try {
    if (!(await lstat(dir)).isDirectory()) throw Error();
    const manifest = await regularBytes(dir, "failure.json", 1024 * 1024);
    if (sha256(manifest) !== (await regularBytes(dir, "failure.sha256", 64)).toString()) throw Error();
    const m = JSON.parse(manifest);
    const spec = Object.values(VARIANTS).flatMap(Object.values).find(x => x.id === m.id);
    if (!spec || !sha(m.commit) || !validQaRun(m.run_id) || !isDeepStrictEqual(spec.input, m.input) ||
        !Array.isArray(m.surfaces) || m.surfaces.length < 2 ||
        !isDeepStrictEqual(spec.surfaces.filter(s => m.surfaces.includes(s)), m.surfaces)) throw Error();
    const c = { ...spec, surfaces: m.surfaces };
    let remaining = maxBytes;
    for (const name of evidenceFiles(c)) {
      try {
        const bytes = await regularBytes(dir, name, remaining);
        remaining -= bytes.length;
        if (!bytes.length || bytes.length !== m.files[name]?.bytes || sha256(bytes) !== m.files[name].sha256) throw Error();
        if (name === "in/edit-video.json") JSON.parse(bytes);
      } catch { issues.push("missing or damaged " + name); }
    }
    if (!issues.length && c.input.file) {
      try {
        await promisify(execFile)("ffmpeg", ["-nostdin", "-v", "error", "-xerror", "-protocol_whitelist", "file",
          "-i", join(dir, "in", c.input.file), "-f", "null", "-"], { timeout: 60000 });
      } catch { issues.push("input decode failed or ffmpeg unavailable"); }
    }
    const out = join(dir, "out");
    if (!issues.length) await inspectDirectory(c, out, { issues, start: 0, end: Infinity, seen: new Map() });
    if (!issues.length) {
      const replay = await compareCase(c, out);
      if (replay.ran.length !== c.surfaces.length || replay.photos?.webDefault?.error ||
          Object.values(replay.defaults ?? {}).some(d => d.reason === "missing video")) issues.push("unreadable output");
      // The original failure is expected. Compare measurements without rerunning recognition.
      for (const pair of m.row.pairs) delete pair.fields.heard_wer;
      const fields = row => row.pairs.map(({ pair, fields }) => ({ pair, fields }));
      if (!isDeepStrictEqual(fields(replay), fields(m.row)) || !isDeepStrictEqual(replay.photos, m.row.photos) ||
          !isDeepStrictEqual(replay.defaults, m.row.defaults)) issues.push("measurements changed");
    }
  } catch { issues.push("unreadable failure evidence"); }
  return { pass: false, intact: !issues.length, issues };
}

if (isMain(import.meta)) {
  const string = { type: "string" };
  const { report, commit, "run-id": runId, failure } = readArgs(null, import.meta,
    { report: string, commit: string, "run-id": string, failure: string });
  if (failure && !report && !commit && !runId) {
    const result = await auditFailure(failure);
    console.log(JSON.stringify(result, null, 2));
    process.exit(result.intact ? 0 : 1);
  }
  if (failure) refuse("Use --failure alone.", import.meta);
  if (!report || !sha(commit) || !validQaRun(runId)) refuse("Expected --report, --commit and --run-id.", import.meta);
  try {
    const result = await auditRun(report, { commit, runId });
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.pass ? 0 : 1;
  } catch {
    console.error("Could not read the parity report.");
    process.exitCode = 2;
  }
}
