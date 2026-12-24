// Permanent versioned fixture suite catalog for ToolDrawer.
// Covers all 11 existing tools plus future tools across images, audio, video, and
// documents — with standard, difficult, and failure tiers and independent expected
// outcomes derived from fixture ground truth (never from snapshotted model outputs).
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AUDIO_FIXTURES, DOCUMENT_FIXTURES } from "./entries-audio-docs.mjs";
import { IMAGE_FIXTURES, VIDEO_FIXTURES } from "./entries-visual.mjs";
import { CLEARED_SOURCES } from "./sources.mjs";

export { CLEARED_SOURCES };

export const ROOT = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
export const SCHEMA_VERSION = 1;
export const SUITE_VERSION = "1.0.0";
export const DEFAULT_OUT_DIR = path.join(ROOT, "dist", "fixture-suite", `v${SUITE_VERSION}`);

export const DOMAINS = Object.freeze(["images", "audio", "video", "documents"]);
export const TIERS = Object.freeze(["standard", "difficult", "failure"]);

// All 11 live ToolDrawer tools (CLI/page IDs) that the suite covers.
export const EXISTING_TOOLS = Object.freeze([
  "speak",
  "transcribe",
  "clean-audio",
  "cutout",
  "upscale",
  "edit-video",
  "add-captions",
  "reframe-video",
  "find-moments",
  "identify-speakers",
  "remove-music",
]);

// High-value future tools across images, audio, video, and documents.
export const FUTURE_TOOLS = Object.freeze([
  "ocr",
  "pdf-extract",
  "flatten-page",
  "table-extract",
  "doc-layout",
  "deskew-document",
  "summarize-document",
  "depth-map",
  "photo-restore",
  "scene-detect",
  "clip-extract",
]);

export const FIXTURE_CATALOG = Object.freeze([
  ...IMAGE_FIXTURES,
  ...AUDIO_FIXTURES,
  ...VIDEO_FIXTURES,
  ...DOCUMENT_FIXTURES,
]);

export function listFixtures({ domain, tier, tool, id } = {}) {
  return FIXTURE_CATALOG.filter((entry) => {
    if (domain && entry.domain !== domain) return false;
    if (tier && entry.tier !== tier) return false;
    if (tool && !entry.tools.includes(tool)) return false;
    if (id && entry.id !== id) return false;
    return true;
  });
}

export function resolveClearedSource(key) {
  const info = CLEARED_SOURCES[key];
  if (!info) throw new Error(`Unknown cleared source: ${key}`);
  const absPath = path.join(ROOT, info.repoPath);
  if (!existsSync(absPath)) throw new Error(`Missing cleared source file: ${info.repoPath}`);
  return { ...info, key, absPath };
}

export function clearedSourceHashes() {
  const hashes = {};
  for (const key of Object.keys(CLEARED_SOURCES).sort()) {
    const { absPath, repoPath } = resolveClearedSource(key);
    const bytes = readFileSync(absPath);
    hashes[key] = {
      repoPath,
      bytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    };
  }
  return hashes;
}

export function computeSpecHash(entry, sourceHashes) {
  const payload = {
    schemaVersion: SCHEMA_VERSION,
    suiteVersion: SUITE_VERSION,
    id: entry.id,
    version: entry.version,
    domain: entry.domain,
    tier: entry.tier,
    filename: entry.filename,
    mimeType: entry.mimeType,
    seed: entry.seed,
    sources: entry.sources.map((k) => ({ key: k, sha256: sourceHashes[k]?.sha256 ?? null })),
    companions: entry.companions,
    expected: entry.expected,
  };
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

const ALLOWED_EMAIL_DOMAIN = /(^|\.)(example\.(com|org|net|test)|tooldrawer\.app)$/i;

export function validateCatalogSchema() {
  const problems = [];
  const ids = new Set();
  const filenames = new Set();

  for (const entry of FIXTURE_CATALOG) {
    if (!entry.id || ids.has(entry.id)) problems.push(`Duplicate or missing id: ${entry.id}`);
    ids.add(entry.id);
    if (!DOMAINS.includes(entry.domain)) problems.push(`${entry.id}: invalid domain ${entry.domain}`);
    if (!TIERS.includes(entry.tier)) problems.push(`${entry.id}: invalid tier ${entry.tier}`);
    if (!Number.isInteger(entry.version) || entry.version < 1) problems.push(`${entry.id}: invalid version`);
    if (!Array.isArray(entry.tools) || entry.tools.length === 0) problems.push(`${entry.id}: missing tools`);
    if (!entry.filename || filenames.has(entry.filename)) problems.push(`Duplicate or missing filename: ${entry.filename}`);
    filenames.add(entry.filename);
    for (const c of entry.companions ?? []) {
      if (!c.filename || filenames.has(c.filename)) problems.push(`Duplicate or missing companion filename: ${c.filename}`);
      filenames.add(c.filename);
    }
    for (const src of entry.sources ?? []) {
      if (!CLEARED_SOURCES[src]) problems.push(`${entry.id}: unknown cleared source ${src}`);
    }
    if (!entry.expected || typeof entry.expected !== "object") {
      problems.push(`${entry.id}: missing independent expected outcomes`);
    }
    const serialized = JSON.stringify(entry);
    for (const [, dom] of serialized.matchAll(/[\w.%+-]+@((?:[a-z0-9-]+\.)+[a-z]{2,})/gi)) {
      if (!ALLOWED_EMAIL_DOMAIN.test(dom)) problems.push(`${entry.id}: non-example email domain ${dom}`);
    }
  }

  for (const domain of DOMAINS) {
    for (const tier of TIERS) {
      if (!FIXTURE_CATALOG.some((e) => e.domain === domain && e.tier === tier)) {
        problems.push(`Domain "${domain}" is missing tier "${tier}"`);
      }
    }
  }

  for (const tool of EXISTING_TOOLS) {
    const matching = FIXTURE_CATALOG.filter((e) => e.tools.includes(tool));
    if (!matching.some((e) => e.tier === "standard" || e.tier === "difficult")) {
      problems.push(`Existing tool "${tool}" lacks a standard or difficult fixture`);
    }
    if (!matching.some((e) => e.tier === "failure")) {
      problems.push(`Existing tool "${tool}" lacks a failure fixture`);
    }
  }

  return problems;
}
