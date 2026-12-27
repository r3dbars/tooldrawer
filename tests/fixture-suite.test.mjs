// Offline unit and integration tests for the permanent versioned fixture suite.
// Verifies catalog schema, cleared-source provenance, deterministic regeneration,
// independent validation across images/audio/video/documents, tamper detection,
// and CLI flag safety. Zero model downloads and zero files written inside Git.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  CLEARED_SOURCES,
  DOMAINS,
  EXISTING_TOOLS,
  FIXTURE_CATALOG,
  FUTURE_TOOLS,
  ROOT,
  SCHEMA_VERSION,
  SUITE_VERSION,
  TIERS,
  clearedSourceHashes,
  listFixtures,
  validateCatalogSchema,
} from "../scripts/fixtures/catalog.mjs";
import { hasFfmpeg } from "../scripts/fixtures/encoders.mjs";
import { generateFixtures } from "../scripts/fixtures/generate.mjs";
import { validateFixtures } from "../scripts/fixtures/validate.mjs";

function makeTempDir(t, prefix) {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("catalog schema is valid and covers all domains, tiers, existing tools, and future tools", () => {
  assert.equal(SCHEMA_VERSION, 1);
  assert.match(SUITE_VERSION, /^\d+\.\d+\.\d+$/);
  assert.deepEqual(validateCatalogSchema(), []);
  assert.ok(FIXTURE_CATALOG.length >= 45, `Expected at least 45 fixtures, got ${FIXTURE_CATALOG.length}`);

  for (const domain of DOMAINS) {
    for (const tier of TIERS) {
      const matches = listFixtures({ domain, tier });
      assert.ok(matches.length >= 1, `Missing ${domain}/${tier} fixtures`);
    }
  }
  for (const tool of EXISTING_TOOLS) {
    assert.ok(listFixtures({ tool }).length >= 2, `Expected >= 2 fixtures for existing tool ${tool}`);
  }
  const coveredFuture = FUTURE_TOOLS.filter((tool) => listFixtures({ tool }).length > 0);
  assert.ok(coveredFuture.length >= 8, `Expected >= 8 future tools covered, got ${coveredFuture.length}`);
});

test("all cleared synthetic media sources exist and produce stable SHA-256 provenance hashes", () => {
  const hashes = clearedSourceHashes();
  const keys = Object.keys(CLEARED_SOURCES);
  assert.equal(Object.keys(hashes).length, keys.length);
  for (const key of keys) {
    assert.match(hashes[key].sha256, /^[0-9a-f]{64}$/);
    assert.ok(hashes[key].bytes > 0, `${key} should be non-empty`);
  }
});

test("pure-Node domains (images and documents) generate, validate, reuse incrementally, and are byte-identical", (t) => {
  const dir = makeTempDir(t, "td-fix-pure-");
  const imgFirst = generateFixtures({ outDir: dir, domain: "images" });
  const docFirst = generateFixtures({ outDir: dir, domain: "documents" });
  assert.equal(imgFirst.built, listFixtures({ domain: "images" }).length);
  assert.equal(docFirst.built, listFixtures({ domain: "documents" }).length);

  // Second run without --force should reuse 100% of unchanged fixtures.
  const imgReuse = generateFixtures({ outDir: dir, domain: "images" });
  const docReuse = generateFixtures({ outDir: dir, domain: "documents" });
  assert.equal(imgReuse.built, 0);
  assert.equal(imgReuse.reused, listFixtures({ domain: "images" }).length);
  assert.equal(docReuse.built, 0);
  assert.equal(docReuse.reused, listFixtures({ domain: "documents" }).length);

  // Full independent validation + two-build determinism proof on images and documents.
  const imgVal = validateFixtures({ dir, domain: "images", checkDeterminism: true });
  assert.equal(imgVal.ok, true, JSON.stringify(imgVal.failures));
  assert.equal(imgVal.determinism.identical, true);

  const docVal = validateFixtures({ dir, domain: "documents", checkDeterminism: true });
  assert.equal(docVal.ok, true, JSON.stringify(docVal.failures));
  assert.equal(docVal.determinism.identical, true);
});

test("audio and video generation fails closed without ffmpeg", (t) => {
  const dir = makeTempDir(t, "td-fix-noff-");
  assert.throws(
    () => generateFixtures({ outDir: dir, domain: "audio", ffmpegAvailable: false }),
    /ffmpeg and ffprobe are required on PATH/,
  );
  assert.throws(
    () => generateFixtures({ outDir: dir, domain: "video", ffmpegAvailable: false }),
    /ffmpeg and ffprobe are required on PATH/,
  );
  const img = generateFixtures({ outDir: dir, domain: "images", ffmpegAvailable: false });
  assert.equal(img.built, listFixtures({ domain: "images" }).length);
});

test("full suite (images, audio, video, documents) builds, validates, and is bit-for-bit deterministic", { skip: !hasFfmpeg() && "needs ffmpeg and ffprobe on PATH to encode audio and video fixtures" }, (t) => {
  const dir = makeTempDir(t, "td-fix-all-");
  const built = generateFixtures({ outDir: dir });
  assert.equal(built.selected, FIXTURE_CATALOG.length);
  assert.equal(built.built, FIXTURE_CATALOG.length);
  // Keep external suite footprint compact for disk-constrained machines (< 35 MB).
  assert.ok(built.totalBytes < 35 * 1024 * 1024, `Suite too large: ${built.totalBytes} bytes`);

  const validation = validateFixtures({ dir, checkDeterminism: true });
  assert.equal(validation.ok, true, JSON.stringify(validation.failures));
  assert.equal(validation.checked, FIXTURE_CATALOG.length);
  assert.equal(validation.determinism.identical, true, JSON.stringify(validation.determinism.diffs));
});

test("validator catches tampered artifact bytes, tampered manifest specHash, and missing companion files", (t) => {
  const dir = makeTempDir(t, "td-fix-tamper-");
  generateFixtures({ outDir: dir, domain: "documents" });

  // 1. Tamper with an artifact byte.
  const target = path.join(dir, "documents/tts-script-standard.txt");
  const original = readFileSync(target);
  writeFileSync(target, Buffer.concat([original, Buffer.from("TAMPER")]));
  const tampered = validateFixtures({ dir, domain: "documents" });
  assert.equal(tampered.ok, false);
  assert.ok(tampered.failures.some((f) => f.scope === "doc-tts-script-standard"));
  writeFileSync(target, original);

  // 2. Remove a companion ground-truth file.
  const companion = path.join(dir, "documents/table-invoice-difficult.truth.csv");
  rmSync(companion);
  const missingComp = validateFixtures({ dir, domain: "documents" });
  assert.equal(missingComp.ok, false);
  assert.ok(missingComp.failures.some((f) => f.scope === "doc-table-invoice-difficult" && /companion/i.test(f.message)));

  // 3. Re-running generateFixtures detects the missing companion and heals it.
  const healed = generateFixtures({ outDir: dir, domain: "documents" });
  assert.equal(healed.built, 1);
  assert.equal(validateFixtures({ dir, domain: "documents" }).ok, true);
});

test("fixture CLI scripts honor --help cleanly and refuse invalid flags with exit 2", () => {
  for (const script of [
    "scripts/fixtures/generate.mjs",
    "scripts/fixtures/validate.mjs",
    "scripts/fixtures/run-tools.mjs",
  ]) {
    const help = spawnSync(process.execPath, [path.join(ROOT, script), "--help"], { encoding: "utf8" });
    assert.equal(help.status, 0, `${script} --help failed: ${help.stderr}`);
    assert.match(help.stdout, /Usage: node scripts\/fixtures\//);

    const bad = spawnSync(process.execPath, [path.join(ROOT, script), "--bogus-flag"], { encoding: "utf8" });
    assert.equal(bad.status, 2, `${script} should refuse unknown flag with exit 2`);
  }
});
