// Usage: node scripts/fixtures/generate.mjs [--out <dir>] [--domain <images|audio|video|documents>] [--tier <standard|difficult|failure>] [--tool <id>] [--id <fixture-id>] [--force] [--json]
//
// Deterministically materializes the permanent versioned ToolDrawer fixture suite
// outside Git (default: dist/fixture-suite/v1.0.0) and writes manifest.json.
// Reuses cleared synthetic media from public/examples/ with zero new audio generation.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isMain, readArgs, refuse } from "../args.mjs";
import {
  DEFAULT_OUT_DIR,
  DOMAINS,
  SCHEMA_VERSION,
  SUITE_VERSION,
  TIERS,
  clearedSourceHashes,
  computeSpecHash,
  listFixtures,
} from "./catalog.mjs";
import { hasFfmpeg, sha256Hex } from "./encoders.mjs";
import { buildAudioFixture } from "./builders/audio.mjs";
import { buildDocumentFixture } from "./builders/documents.mjs";
import { buildImageFixture } from "./builders/images.mjs";
import { buildVideoFixture } from "./builders/video.mjs";

const BUILDERS = {
  images: buildImageFixture,
  audio: buildAudioFixture,
  video: buildVideoFixture,
  documents: buildDocumentFixture,
};

function writeAtomic(filePath, bytes) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}`;
  writeFileSync(tmp, bytes);
  renameSync(tmp, filePath);
}

function loadExistingManifest(outDir) {
  const manifestPath = path.join(outDir, "manifest.json");
  if (!existsSync(manifestPath)) return null;
  try {
    return JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch {
    return null;
  }
}

function isReusable(outDir, entry, specHash, prevRecord) {
  if (!prevRecord || prevRecord.specHash !== specHash) return false;
  const primaryPath = path.join(outDir, entry.filename);
  if (!existsSync(primaryPath)) return false;
  const primaryBytes = readFileSync(primaryPath);
  if (primaryBytes.length !== prevRecord.bytes || sha256Hex(primaryBytes) !== prevRecord.sha256) return false;
  for (const comp of entry.companions ?? []) {
    const prevComp = (prevRecord.companions ?? []).find((c) => c.role === comp.role && c.filename === comp.filename);
    if (!prevComp) return false;
    const compPath = path.join(outDir, comp.filename);
    if (!existsSync(compPath)) return false;
    const compBytes = readFileSync(compPath);
    if (compBytes.length !== prevComp.bytes || sha256Hex(compBytes) !== prevComp.sha256) return false;
  }
  return true;
}

export function generateFixtures({
  outDir = DEFAULT_OUT_DIR,
  domain,
  tier,
  tool,
  id,
  force = false,
  ffmpegAvailable = hasFfmpeg(),
} = {}) {
  const entries = listFixtures({ domain, tier, tool, id });
  if (!entries.length) throw new Error("No fixtures matched the requested filters.");

  const needsFfmpeg = entries.some((e) => e.domain === "audio" || e.domain === "video");
  if (needsFfmpeg && !ffmpegAvailable) {
    throw new Error("ffmpeg and ffprobe are required on PATH to generate audio and video fixtures.");
  }

  mkdirSync(outDir, { recursive: true });
  const sourceHashes = clearedSourceHashes();
  const prevManifest = force ? null : loadExistingManifest(outDir);
  const prevById = new Map((prevManifest?.fixtures ?? []).map((f) => [f.id, f]));

  const records = [];
  let builtCount = 0;
  let reusedCount = 0;

  for (const entry of entries) {
    const specHash = computeSpecHash(entry, sourceHashes);
    const prevRecord = prevById.get(entry.id);
    if (!force && isReusable(outDir, entry, specHash, prevRecord)) {
      records.push(prevRecord);
      reusedCount++;
      continue;
    }

    const builder = BUILDERS[entry.domain];
    const result = builder(entry);
    const primaryPath = path.join(outDir, entry.filename);
    writeAtomic(primaryPath, result.primary);

    const companionRecords = [];
    for (const comp of entry.companions ?? []) {
      const compBuf = result.companions?.[comp.role];
      if (!Buffer.isBuffer(compBuf)) {
        throw new Error(`Fixture ${entry.id} did not produce companion buffer for role "${comp.role}"`);
      }
      const compPath = path.join(outDir, comp.filename);
      writeAtomic(compPath, compBuf);
      companionRecords.push({
        role: comp.role,
        filename: comp.filename,
        mimeType: comp.mimeType,
        bytes: compBuf.length,
        sha256: sha256Hex(compBuf),
      });
    }

    records.push({
      id: entry.id,
      version: entry.version,
      domain: entry.domain,
      tier: entry.tier,
      tools: entry.tools,
      filename: entry.filename,
      mimeType: entry.mimeType,
      seed: entry.seed,
      sources: entry.sources,
      specHash,
      bytes: result.primary.length,
      sha256: sha256Hex(result.primary),
      companions: companionRecords,
      description: entry.description,
      expected: entry.expected,
    });
    builtCount++;
  }

  // Merge with untouched records if a partial filter was requested.
  const merged = new Map(prevById);
  for (const rec of records) merged.set(rec.id, rec);
  const orderedFixtures = listFixtures().map((e) => merged.get(e.id)).filter(Boolean);

  const manifest = {
    schemaVersion: SCHEMA_VERSION,
    suiteVersion: SUITE_VERSION,
    clearedSources: sourceHashes,
    totalFixtures: orderedFixtures.length,
    totalBytes: orderedFixtures.reduce(
      (sum, f) => sum + f.bytes + (f.companions ?? []).reduce((cSum, c) => cSum + c.bytes, 0),
      0
    ),
    fixtures: orderedFixtures,
  };
  writeAtomic(path.join(outDir, "manifest.json"), Buffer.from(JSON.stringify(manifest, null, 2) + "\n", "utf8"));

  return {
    outDir,
    suiteVersion: SUITE_VERSION,
    schemaVersion: SCHEMA_VERSION,
    selected: entries.length,
    built: builtCount,
    reused: reusedCount,
    totalBytes: manifest.totalBytes,
    manifest,
  };
}

if (isMain(import.meta)) {
  const args = readArgs(null, import.meta, {
    out: { type: "string" },
    domain: { type: "string" },
    tier: { type: "string" },
    tool: { type: "string" },
    id: { type: "string" },
    force: { type: "boolean", default: false },
    json: { type: "boolean", default: false },
  });
  if (args.domain && !DOMAINS.includes(args.domain)) {
    refuse(`Unknown --domain "${args.domain}". Expected one of: ${DOMAINS.join(", ")}`, import.meta);
  }
  if (args.tier && !TIERS.includes(args.tier)) {
    refuse(`Unknown --tier "${args.tier}". Expected one of: ${TIERS.join(", ")}`, import.meta);
  }
  const summary = generateFixtures({
    outDir: args.out ? path.resolve(args.out) : DEFAULT_OUT_DIR,
    domain: args.domain,
    tier: args.tier,
    tool: args.tool,
    id: args.id,
    force: Boolean(args.force),
  });
  if (args.json) {
    console.log(JSON.stringify({
      ok: true,
      outDir: summary.outDir,
      suiteVersion: summary.suiteVersion,
      schemaVersion: summary.schemaVersion,
      selected: summary.selected,
      built: summary.built,
      reused: summary.reused,
      totalBytes: summary.totalBytes,
    }, null, 2));
  } else {
    const mb = (summary.totalBytes / (1024 * 1024)).toFixed(2);
    console.log(
      `Fixture suite v${summary.suiteVersion}: ${summary.selected} selected (${summary.built} built, ${summary.reused} reused), ${mb} MB in ${summary.outDir}`
    );
  }
}
