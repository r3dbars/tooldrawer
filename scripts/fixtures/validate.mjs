// Usage: node scripts/fixtures/validate.mjs [--dir <dir>] [--domain <images|audio|video|documents>] [--tier <standard|difficult|failure>] [--tool <id>] [--id <fixture-id>] [--check-determinism] [--json]
//
// Validates the versioned fixture catalog, cleared source provenance, materialized
// manifest hashes, independent media/document probes, and optional two-build
// byte-for-byte determinism proof.
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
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
  validateCatalogSchema,
} from "./catalog.mjs";
import {
  computeRms,
  hasFfmpeg,
  inspectPdf,
  parsePng,
  parseWavPcm16,
  probeMedia,
  sha256Hex,
} from "./encoders.mjs";
import { generateFixtures } from "./generate.mjs";

function verifyImageArtifact(entry, filePath, bytes, dir) {
  const issues = [];
  const exp = entry.expected;
  if (!exp.valid) {
    if (exp.bytes === 0 && bytes.length !== 0) issues.push(`Expected 0 bytes, got ${bytes.length}`);
    if (exp.defect === "truncated_png") {
      let threw = false;
      try { parsePng(bytes); } catch { threw = true; }
      if (!threw) issues.push("Truncated PNG unexpectedly parsed as valid");
    }
    if (exp.defect === "wrong_format_bytes" && bytes[0] === 0xff && bytes[1] === 0xd8) {
      issues.push("Disguised JPEG unexpectedly starts with JPEG SOI bytes");
    }
    return issues;
  }

  let parsed;
  try {
    parsed = parsePng(bytes);
  } catch (err) {
    return [`PNG parse failed: ${err.message}`];
  }
  if (exp.width && parsed.width !== exp.width) issues.push(`width ${parsed.width} !== ${exp.width}`);
  if (exp.height && parsed.height !== exp.height) issues.push(`height ${parsed.height} !== ${exp.height}`);
  if (exp.pixels && parsed.width * parsed.height !== exp.pixels) {
    issues.push(`pixels ${parsed.width * parsed.height} !== ${exp.pixels}`);
  }
  if (exp.transparentCornerPixel && parsed.pixels && parsed.channels === 4) {
    const [x, y] = exp.transparentCornerPixel;
    const a = parsed.pixels[(y * parsed.width + x) * 4 + 3];
    if (a !== 0) issues.push(`Expected transparent corner (${x},${y}), got alpha ${a}`);
  }
  if (exp.opaqueCenterPixel && parsed.pixels && parsed.channels === 4) {
    const [x, y] = exp.opaqueCenterPixel;
    const a = parsed.pixels[(y * parsed.width + x) * 4 + 3];
    if (a < 240) issues.push(`Expected opaque center (${x},${y}), got alpha ${a}`);
  }

  for (const comp of entry.companions ?? []) {
    if (!comp.filename.endsWith(".png")) continue;
    const compPath = path.join(dir, comp.filename);
    if (!existsSync(compPath)) continue;
    const cParsed = parsePng(readFileSync(compPath));
    if (comp.role === "ground-truth-mask") {
      if (cParsed.width !== parsed.width || cParsed.height !== parsed.height) {
        issues.push(`Mask dimensions ${cParsed.width}x${cParsed.height} !== ${parsed.width}x${parsed.height}`);
      }
      if (exp.cutout?.opaquePoints && cParsed.pixels) {
        for (const [x, y] of exp.cutout.opaquePoints) {
          const val = cParsed.pixels[(y * cParsed.width + x) * cParsed.channels];
          if (val < 200) issues.push(`Mask opaque point (${x},${y}) has alpha ${val}`);
        }
      }
      if (exp.cutout?.transparentCorners && cParsed.pixels) {
        for (const [x, y] of exp.cutout.transparentCorners) {
          const val = cParsed.pixels[(y * cParsed.width + x) * cParsed.channels];
          if (val > 10) issues.push(`Mask corner (${x},${y}) expected transparent, got ${val}`);
        }
      }
    } else if (comp.role === "ground-truth-hires") {
      if (cParsed.width !== exp.upscale.scale3xWidth || cParsed.height !== exp.upscale.scale3xHeight) {
        issues.push(`Hi-res ref ${cParsed.width}x${cParsed.height} !== ${exp.upscale.scale3xWidth}x${exp.upscale.scale3xHeight}`);
      }
    } else if (comp.role === "ground-truth-depth" && cParsed.pixels) {
      for (const pt of exp.depthOrder ?? []) {
        const [x, y] = pt.point;
        const val = cParsed.pixels[(y * cParsed.width + x) * cParsed.channels];
        if (val !== pt.expectedDepth) issues.push(`Depth at ${pt.label} (${x},${y}) = ${val}, expected ${pt.expectedDepth}`);
      }
    }
  }
  return issues;
}

function verifyAudioArtifact(entry, filePath, bytes, dir) {
  const issues = [];
  const exp = entry.expected;
  if (!exp.valid) {
    if (exp.bytes === 0 && bytes.length !== 0) issues.push(`Expected 0 bytes, got ${bytes.length}`);
    if (exp.defect === "truncated_wav") {
      let threw = false;
      try { parseWavPcm16(bytes); } catch { threw = true; }
      if (!threw) issues.push("Truncated WAV unexpectedly parsed as valid");
    }
    return issues;
  }

  if (entry.mimeType === "audio/wav") {
    let wav;
    try {
      wav = parseWavPcm16(bytes);
    } catch (err) {
      return [`WAV parse failed: ${err.message}`];
    }
    if (exp.sampleRate && wav.sampleRate !== exp.sampleRate) issues.push(`sampleRate ${wav.sampleRate} !== ${exp.sampleRate}`);
    if (exp.channels && wav.channels !== exp.channels) issues.push(`channels ${wav.channels} !== ${exp.channels}`);
    if (exp.durationSec && Math.abs(wav.durationSec - exp.durationSec) > 0.05) {
      issues.push(`duration ${wav.durationSec.toFixed(3)}s !== ${exp.durationSec}s`);
    }
    if (exp.minDurationSec && wav.durationSec < exp.minDurationSec) issues.push(`duration ${wav.durationSec}s < ${exp.minDurationSec}s`);
    if (exp.maxDurationSec && wav.durationSec > exp.maxDurationSec) issues.push(`duration ${wav.durationSec}s > ${exp.maxDurationSec}s`);
    if (exp.minRms && wav.rms < exp.minRms) issues.push(`rms ${wav.rms.toFixed(4)} < ${exp.minRms}`);
    if (exp.maxRms === 0 && wav.rms !== 0) issues.push(`Expected digital silence (rms=0), got ${wav.rms}`);
    if (exp.quietWindowsSec && exp.speechWindowsSec) {
      const [qs, qe] = exp.quietWindowsSec[0];
      const [ss, se] = exp.speechWindowsSec[0];
      const qRms = computeRms(wav.mono, qs * wav.sampleRate, qe * wav.sampleRate);
      const sRms = computeRms(wav.mono, ss * wav.sampleRate, se * wav.sampleRate);
      if (!(qRms > 0.001 && sRms > qRms)) {
        issues.push(`Unexpected noisy audio levels: quiet=${qRms.toFixed(4)}, speech=${sRms.toFixed(4)}`);
      }
    }
    for (const comp of entry.companions ?? []) {
      const compPath = path.join(dir, comp.filename);
      if (!existsSync(compPath)) continue;
      if (comp.filename.endsWith(".wav")) {
        const cWav = parseWavPcm16(readFileSync(compPath));
        if (cWav.frames !== wav.frames || cWav.sampleRate !== wav.sampleRate) {
          issues.push(`Companion ${comp.role} shape (${cWav.frames}@${cWav.sampleRate}) !== primary (${wav.frames}@${wav.sampleRate})`);
        }
      } else if (comp.filename.endsWith(".json")) {
        const parsed = JSON.parse(readFileSync(compPath, "utf8"));
        if (parsed.speakerCount !== exp.speakerCount) issues.push(`Companion speakerCount mismatch`);
      }
    }
  } else if (hasFfmpeg()) {
    const info = probeMedia(filePath);
    if (!info.hasAudio) issues.push("Expected audio stream in container");
    if (exp.sampleRate && info.audio?.sampleRate !== exp.sampleRate) {
      issues.push(`sampleRate ${info.audio?.sampleRate} !== ${exp.sampleRate}`);
    }
    if (exp.minDurationSec && info.durationSec < exp.minDurationSec) issues.push(`duration ${info.durationSec}s < ${exp.minDurationSec}s`);
    if (exp.maxDurationSec && info.durationSec > exp.maxDurationSec) issues.push(`duration ${info.durationSec}s > ${exp.maxDurationSec}s`);
  }
  return issues;
}

function verifyVideoArtifact(entry, filePath, bytes, dir) {
  const issues = [];
  const exp = entry.expected;
  if (!exp.valid) {
    if (exp.bytes === 0 && bytes.length !== 0) issues.push(`Expected 0 bytes, got ${bytes.length}`);
    if (hasFfmpeg() && bytes.length > 0) {
      let failed = false;
      try { probeMedia(filePath); } catch { failed = true; }
      if (!failed) issues.push(`Corrupt video fixture (${exp.defect}) unexpectedly probed cleanly`);
    }
    return issues;
  }
  if (!hasFfmpeg()) return ["ffprobe unavailable to validate video artifact"];
  const info = probeMedia(filePath);
  if (info.hasVideo !== exp.hasVideo) issues.push(`hasVideo ${info.hasVideo} !== ${exp.hasVideo}`);
  if (info.hasAudio !== exp.hasAudio) issues.push(`hasAudio ${info.hasAudio} !== ${exp.hasAudio}`);
  if (exp.width && info.video?.width !== exp.width) issues.push(`width ${info.video?.width} !== ${exp.width}`);
  if (exp.height && info.video?.height !== exp.height) issues.push(`height ${info.video?.height} !== ${exp.height}`);
  if (exp.minDurationSec && info.durationSec < exp.minDurationSec) issues.push(`duration ${info.durationSec}s < ${exp.minDurationSec}s`);
  if (exp.maxDurationSec && info.durationSec > exp.maxDurationSec) issues.push(`duration ${info.durationSec}s > ${exp.maxDurationSec}s`);
  for (const comp of entry.companions ?? []) {
    const compPath = path.join(dir, comp.filename);
    if (!existsSync(compPath)) continue;
    if (comp.filename.endsWith(".json")) {
      JSON.parse(readFileSync(compPath, "utf8"));
    }
  }
  return issues;
}

function verifyDocumentArtifact(entry, filePath, bytes, dir) {
  const issues = [];
  const exp = entry.expected;
  if (entry.mimeType === "application/pdf") {
    const pdf = inspectPdf(bytes);
    if (!exp.valid) {
      if (pdf.valid) issues.push("Corrupt PDF unexpectedly inspected as valid");
      return issues;
    }
    if (!pdf.valid) issues.push("PDF failed header/xref/EOF structural inspection");
    if (exp.pageCount && pdf.pageCount !== exp.pageCount) issues.push(`pageCount ${pdf.pageCount} !== ${exp.pageCount}`);
    if (typeof exp.hasTextLayer === "boolean" && pdf.hasTextOperators !== exp.hasTextLayer) {
      issues.push(`hasTextOperators ${pdf.hasTextOperators} !== ${exp.hasTextLayer}`);
    }
    if (typeof exp.hasImageXObject === "boolean" && pdf.hasImageXObject !== exp.hasImageXObject) {
      issues.push(`hasImageXObject ${pdf.hasImageXObject} !== ${exp.hasImageXObject}`);
    }
    for (const phrase of exp.requiredPhrases ?? []) {
      if (!pdf.extractedText.includes(phrase)) issues.push(`PDF missing required phrase "${phrase}"`);
    }
  } else if (entry.mimeType === "image/png") {
    issues.push(...verifyImageArtifact(entry, filePath, bytes, dir));
    for (const comp of entry.companions ?? []) {
      const compPath = path.join(dir, comp.filename);
      if (!existsSync(compPath)) continue;
      const compBytes = readFileSync(compPath);
      if (comp.filename.endsWith(".json")) JSON.parse(compBytes.toString("utf8"));
      if (comp.filename.endsWith(".csv") && !compBytes.toString("utf8").includes(exp.columns?.[0] ?? "")) {
        issues.push("CSV companion missing header column");
      }
      if (comp.filename.endsWith(".png")) {
        const flat = parsePng(compBytes);
        if (flat.width !== exp.width || flat.height !== exp.height) issues.push("Flat companion dimensions mismatch");
      }
    }
  } else if (entry.mimeType === "text/plain") {
    const text = bytes.toString("utf8");
    if (exp.exactChars !== undefined && text.length !== exp.exactChars) {
      issues.push(`char count ${text.length} !== ${exp.exactChars}`);
    }
    if (exp.nonWhitespaceChars === 0 && text.trim().length !== 0) {
      issues.push("Expected whitespace-only text");
    }
    for (const word of exp.requiredWords ?? []) {
      if (!text.toLowerCase().includes(word.toLowerCase())) issues.push(`Text missing word "${word}"`);
    }
  } else if (entry.mimeType === "application/x-subrip") {
    const text = bytes.toString("utf8");
    const cues = text.match(/\d{2}:\d{2}:\d{2},\d{3}\s+-->\s+\d{2}:\d{2}:\d{2},\d{3}/g) ?? [];
    if (exp.cueCount && cues.length !== exp.cueCount) issues.push(`SRT cue count ${cues.length} !== ${exp.cueCount}`);
    for (const comp of entry.companions ?? []) {
      const compPath = path.join(dir, comp.filename);
      if (!existsSync(compPath)) continue;
      const cText = readFileSync(compPath, "utf8");
      if (comp.filename.endsWith(".vtt") && !cText.startsWith("WEBVTT")) issues.push("VTT missing WEBVTT header");
      if (comp.filename.endsWith(".json")) {
        const parsed = JSON.parse(cText);
        if ((parsed.words?.length ?? 0) !== exp.wordCount) issues.push("JSON sidecar word count mismatch");
      }
    }
  } else if (entry.mimeType === "application/json" && !exp.valid) {
    let parsedOk = true;
    try { JSON.parse(bytes.toString("utf8")); } catch { parsedOk = false; }
    if (parsedOk) issues.push("Malformed JSON fixture unexpectedly parsed");
  }
  return issues;
}

const DOMAIN_VERIFIERS = {
  images: verifyImageArtifact,
  audio: verifyAudioArtifact,
  video: verifyVideoArtifact,
  documents: verifyDocumentArtifact,
};

export function validateFixtures({
  dir = DEFAULT_OUT_DIR,
  domain,
  tier,
  tool,
  id,
  checkDeterminism = false,
} = {}) {
  const failures = [];
  const schemaProblems = validateCatalogSchema();
  for (const p of schemaProblems) failures.push({ scope: "schema", message: p });

  const manifestPath = path.join(dir, "manifest.json");
  if (!existsSync(manifestPath)) {
    failures.push({ scope: "manifest", message: `Missing manifest.json in ${dir}. Run generate.mjs first.` });
    return { ok: false, dir, checked: 0, failures };
  }

  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (manifest.schemaVersion !== SCHEMA_VERSION) {
    failures.push({ scope: "manifest", message: `schemaVersion ${manifest.schemaVersion} !== ${SCHEMA_VERSION}` });
  }
  if (manifest.suiteVersion !== SUITE_VERSION) {
    failures.push({ scope: "manifest", message: `suiteVersion ${manifest.suiteVersion} !== ${SUITE_VERSION}` });
  }

  const currentSources = clearedSourceHashes();
  for (const [key, info] of Object.entries(currentSources)) {
    const recorded = manifest.clearedSources?.[key];
    if (!recorded || recorded.sha256 !== info.sha256) {
      failures.push({ scope: "provenance", message: `Cleared source ${key} hash drift detected` });
    }
  }

  const entries = listFixtures({ domain, tier, tool, id });
  const manifestById = new Map((manifest.fixtures ?? []).map((f) => [f.id, f]));
  let checked = 0;

  for (const entry of entries) {
    checked++;
    const rec = manifestById.get(entry.id);
    if (!rec) {
      failures.push({ scope: entry.id, message: "Missing from manifest.json" });
      continue;
    }
    const expectedSpecHash = computeSpecHash(entry, currentSources);
    if (rec.specHash !== expectedSpecHash) {
      failures.push({ scope: entry.id, message: "specHash drift: regenerate fixtures to match current catalog" });
    }
    const filePath = path.join(dir, entry.filename);
    if (!existsSync(filePath)) {
      failures.push({ scope: entry.id, message: `Missing artifact ${entry.filename}` });
      continue;
    }
    const bytes = readFileSync(filePath);
    if (bytes.length !== rec.bytes) failures.push({ scope: entry.id, message: `Size ${bytes.length} !== manifest ${rec.bytes}` });
    if (sha256Hex(bytes) !== rec.sha256) failures.push({ scope: entry.id, message: "SHA-256 mismatch against manifest" });

    for (const comp of entry.companions ?? []) {
      const cRec = (rec.companions ?? []).find((c) => c.role === comp.role && c.filename === comp.filename);
      const cPath = path.join(dir, comp.filename);
      if (!cRec || !existsSync(cPath)) {
        failures.push({ scope: entry.id, message: `Missing companion ${comp.filename}` });
        continue;
      }
      const cBytes = readFileSync(cPath);
      if (cBytes.length !== cRec.bytes || sha256Hex(cBytes) !== cRec.sha256) {
        failures.push({ scope: entry.id, message: `Companion hash mismatch: ${comp.filename}` });
      }
    }

    const domainIssues = DOMAIN_VERIFIERS[entry.domain](entry, filePath, bytes, dir);
    for (const msg of domainIssues) failures.push({ scope: entry.id, message: msg });
  }

  let determinism = null;
  if (checkDeterminism) {
    const dirA = mkdtempSync(path.join(tmpdir(), "td-fix-det-a-"));
    const dirB = mkdtempSync(path.join(tmpdir(), "td-fix-det-b-"));
    try {
      const a = generateFixtures({ outDir: dirA, domain, tier, tool, id, force: true });
      const b = generateFixtures({ outDir: dirB, domain, tier, tool, id, force: true });
      const diffs = [];
      for (const fa of a.manifest.fixtures) {
        const fb = b.manifest.fixtures.find((x) => x.id === fa.id);
        if (!fb || fa.sha256 !== fb.sha256) diffs.push(`${fa.id} primary sha256 differed`);
        for (const ca of fa.companions ?? []) {
          const cb = (fb?.companions ?? []).find((x) => x.filename === ca.filename);
          if (!cb || ca.sha256 !== cb.sha256) diffs.push(`${fa.id} companion ${ca.filename} sha256 differed`);
        }
      }
      determinism = { checkedFixtures: a.manifest.fixtures.length, identical: diffs.length === 0, diffs };
      for (const d of diffs) failures.push({ scope: "determinism", message: d });
    } finally {
      rmSync(dirA, { recursive: true, force: true });
      rmSync(dirB, { recursive: true, force: true });
    }
  }

  return {
    ok: failures.length === 0,
    dir,
    suiteVersion: SUITE_VERSION,
    checked,
    determinism,
    failures,
  };
}

if (isMain(import.meta)) {
  const args = readArgs(null, import.meta, {
    dir: { type: "string" },
    domain: { type: "string" },
    tier: { type: "string" },
    tool: { type: "string" },
    id: { type: "string" },
    "check-determinism": { type: "boolean", default: false },
    json: { type: "boolean", default: false },
  });
  if (args.domain && !DOMAINS.includes(args.domain)) {
    refuse(`Unknown --domain "${args.domain}". Expected one of: ${DOMAINS.join(", ")}`, import.meta);
  }
  if (args.tier && !TIERS.includes(args.tier)) {
    refuse(`Unknown --tier "${args.tier}". Expected one of: ${TIERS.join(", ")}`, import.meta);
  }
  const report = validateFixtures({
    dir: args.dir ? path.resolve(args.dir) : DEFAULT_OUT_DIR,
    domain: args.domain,
    tier: args.tier,
    tool: args.tool,
    id: args.id,
    checkDeterminism: Boolean(args["check-determinism"]),
  });
  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    const detNote = report.determinism
      ? `, determinism=${report.determinism.identical ? "EXACT" : "DRIFT"} (${report.determinism.checkedFixtures} fixtures)`
      : "";
    console.log(
      `${report.ok ? "PASS" : "FAIL"}: validated ${report.checked} fixtures in ${report.dir}${detNote}`
    );
    for (const f of report.failures) console.error(`  [${f.scope}] ${f.message}`);
  }
  if (!report.ok) process.exit(1);
}
