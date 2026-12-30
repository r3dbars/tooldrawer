#!/usr/bin/env node
// Keep the pure-JS files shared between the browser/Worker bundle and
// packages/tooldrawer in exact byte-for-byte sync.
//
// Usage:
//   node scripts/sync-cli-shared.mjs          Copy all shared files into packages/tooldrawer
//   node scripts/sync-cli-shared.mjs --check  Exit nonzero if any file is missing or drifted

import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "./args.mjs";

const __filename = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(__filename), "..");

export const SHARED_FILES = Object.freeze([
  ["src/tools/edit-video/caption-paint.js", "packages/tooldrawer/src/shared/caption-paint.js"],
  ["src/tools/edit-video/caption-text.js", "packages/tooldrawer/src/shared/caption-text.js"],
  ["src/tools/edit-video/cut-ranges.js", "packages/tooldrawer/src/shared/cut-ranges.js"],
  ["src/tools/edit-video/cut-short.js", "packages/tooldrawer/src/shared/edit-video/cut-short.js"],
  ["src/tools/edit-video/cuts.js", "packages/tooldrawer/src/shared/cuts.js"],
  ["src/tools/edit-video/edits.js", "packages/tooldrawer/src/shared/edits.js"],
  ["src/tools/edit-video/split-scenes.js", "packages/tooldrawer/src/shared/split-scenes.js"],
  ["src/tools/audio-copy.js", "packages/tooldrawer/src/shared/audio-copy.js"],
  ["src/tools/cutout-edges.js", "packages/tooldrawer/src/shared/cutout-edges.js"],
  ["src/tools/cutout-flat.js", "packages/tooldrawer/src/shared/cutout-flat.js"],
  ["src/tools/cutout-interior.js", "packages/tooldrawer/src/shared/cutout-interior.js"],
  ["src/tools/image-copy.js", "packages/tooldrawer/src/shared/image-copy.js"],
  ["src/tools/heif.js", "packages/tooldrawer/src/shared/heif.js"],
  ["src/tools/delivery-policy.js", "packages/tooldrawer/src/shared/delivery-policy.js"],
  ["src/tools/model-files.json", "packages/tooldrawer/src/shared/model-files.json"],
  ["src/tools/edit-video/origins.json", "packages/tooldrawer/src/shared/edit-video-origins.json"],
  ["src/tools/edit-video/clarity-origin.json", "packages/tooldrawer/src/shared/edit-video-clarity-origin.json"],
  ["src/tools/reframe-video/origins.json", "packages/tooldrawer/src/shared/reframe-origins.json"],
  ["src/tools/find-moments/origins.json", "packages/tooldrawer/src/shared/find-moments-origins.json"],
  ["src/tools/find-moments/core.js", "packages/tooldrawer/src/shared/find-moments/core.js"],
  ["src/tools/identify-speakers/origins.json", "packages/tooldrawer/src/shared/identify-speakers-origins.json"],
  ["src/tools/identify-speakers/core.js", "packages/tooldrawer/src/shared/identify-speakers/core.js"],
  ["src/tools/identify-speakers/align.js", "packages/tooldrawer/src/shared/identify-speakers/align.js"],
  ["src/tools/identify-speakers/format.js", "packages/tooldrawer/src/shared/identify-speakers/format.js"],
  ["src/tools/identify-speakers/export.js", "packages/tooldrawer/src/shared/identify-speakers/export.js"],
  ["src/tools/remove-music/origins.json", "packages/tooldrawer/src/shared/remove-music-origins.json"],
  ["src/tools/remove-music/core.js", "packages/tooldrawer/src/shared/remove-music/core.js"],
  ["src/tools/reframe-video/planner.js", "packages/tooldrawer/src/shared/reframe-video/planner.js"],
  ["src/tools/reframe-video/closing-reply.js", "packages/tooldrawer/src/shared/reframe-video/closing-reply.js"],
  ["src/tools/reframe-video/flashes.js", "packages/tooldrawer/src/shared/reframe-video/flashes.js"],
  ["src/tools/reframe-video/edits.js", "packages/tooldrawer/src/shared/reframe-video/edits.js"],
  ["src/tools/reframe-video/agent-plan.js", "packages/tooldrawer/src/shared/reframe-video/agent-plan.js"],
  ["src/tools/kokoro-js/english.js", "packages/tooldrawer/src/shared/english.js"],
  ["src/tools/kokoro-compact.js", "packages/tooldrawer/src/shared/kokoro-compact.js"],
  ["src/tools/real-upscale.js", "packages/tooldrawer/src/shared/real-upscale.js"],
  ["src/tools/upscale-pin.js", "packages/tooldrawer/src/shared/upscale-pin.js"],
  ["src/tools/upscale-model.json", "packages/tooldrawer/src/shared/upscale-model.json"],
  ["src/tools/cutout-holes.js", "packages/tooldrawer/src/shared/cutout-holes.js"],
  ["src/tools/encode-wav.js", "packages/tooldrawer/src/shared/encode-wav.js"],
  ["src/tools/voice-pcm.js", "packages/tooldrawer/src/shared/voice-pcm.js"],
  ["src/tools/voice-sentences.js", "packages/tooldrawer/src/shared/voice-sentences.js"],
  ["src/tools/voice-boundary.js", "packages/tooldrawer/src/shared/voice-boundary.js"],
  ["src/tools/kokoro-voices.js", "packages/tooldrawer/src/shared/kokoro-voices.js"],
  ["src/tools/speech-cuts.js", "packages/tooldrawer/src/shared/speech-cuts.js"],
  ["src/tools/subtitle-cues.js", "packages/tooldrawer/src/shared/subtitle-cues.js"],
  ["src/tools/pauses.js", "packages/tooldrawer/src/shared/pauses.js"],
  ["src/tools/voice-mix.js", "packages/tooldrawer/src/shared/voice-mix.js"],
  ["src/tools/denoise-simd.js", "packages/tooldrawer/src/shared/denoise-simd.js"],
  ["src/tools/formats.js", "packages/tooldrawer/src/shared/formats.js"],
  ["src/tools/video-intent.js", "packages/tooldrawer/src/shared/video-intent.js"],
  ["src/tools/search-terms.js", "packages/tooldrawer/src/shared/search-terms.js"],
  ["src/tools/one-edit.js", "packages/tooldrawer/src/shared/one-edit.js"],
  ["src/tools/search-boundary-more.js", "packages/tooldrawer/src/shared/search-boundary-more.js"],
  ["src/tools/limits.js", "packages/tooldrawer/src/shared/limits.js"],
  ["src/tools/tool-names.js", "packages/tooldrawer/src/shared/tool-names.js"],
  ["src/connectors.js", "packages/tooldrawer/src/shared/connectors.js"],
  ["src/client-setup.js", "packages/tooldrawer/src/shared/client-setup.js"],
  ["src/telemetry/fallback.js", "packages/tooldrawer/src/shared/fallback.js"],
  ["LICENSE", "packages/tooldrawer/LICENSE"],
]);

async function readFileOrNull(root, relative) {
  let filePath = root;
  try {
    for (const part of relative.split("/")) {
      filePath = path.join(filePath, part);
      if ((await lstat(filePath)).isSymbolicLink()) throw new Error("Symlink in shared file path: " + relative);
    }
    return await readFile(filePath);
  } catch (error) {
    if (error && error.code === "ENOENT") return null;
    throw error;
  }
}

const TRANSFORMS = {};

async function atomicWrite(filePath, bytes) {
  const dir = path.dirname(filePath);
  await mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`);
  let renamed = false;
  try {
    await writeFile(tmp, bytes, { flag: "wx" });
    await rename(tmp, filePath);
    renamed = true;
  } finally {
    if (!renamed) await rm(tmp, { force: true }).catch(() => {});
  }
}

export async function syncSharedFiles({ check = false, root = REPO_ROOT, only = null } = {}) {
  const onlySet = only ? new Set(only) : null;
  const pairs = onlySet ? SHARED_FILES.filter(([srcRel, dstRel]) => onlySet.has(srcRel) || onlySet.has(dstRel)) : SHARED_FILES;
  const missingSource = [];
  const drifted = [];
  const updated = [];
  let inSync = 0;

  for (const [srcRel, dstRel] of pairs) {
    const dstPath = path.resolve(root, dstRel);
    const rawSrcBytes = await readFileOrNull(root, srcRel);
    if (rawSrcBytes === null) {
      missingSource.push(srcRel);
      continue;
    }
    const transform = TRANSFORMS[srcRel];
    const srcBytes = transform ? transform(rawSrcBytes) : rawSrcBytes;

    const dstBytes = await readFileOrNull(root, dstRel);
    const matches = dstBytes !== null && srcBytes.equals(dstBytes);
    if (matches) {
      inSync++;
      continue;
    }

    if (check) {
      drifted.push({
        src: srcRel,
        dst: dstRel,
        reason: dstBytes === null ? "missing" : "modified",
      });
    } else {
      await atomicWrite(dstPath, srcBytes);
      updated.push({ src: srcRel, dst: dstRel });
    }
  }

  return {
    total: pairs.length,
    inSync,
    updated,
    drifted,
    missingSource,
  };
}

async function main() {
  const args = process.argv.slice(2);
  let check = false;

  for (const arg of args) {
    if (arg === "--check") {
      check = true;
    } else if (arg === "-h" || arg === "--help") {
      console.log(
        "Usage: node scripts/sync-cli-shared.mjs [--check]\n" +
          "Syncs shared pure-JS modules and LICENSE into packages/tooldrawer.",
      );
      return;
    } else {
      console.error(`Unknown argument: ${arg}`);
      process.exitCode = 2;
      return;
    }
  }

  const result = await syncSharedFiles({ check });

  if (result.missingSource.length > 0) {
    for (const src of result.missingSource) {
      console.error(`Missing source file: ${src}`);
    }
    process.exitCode = 1;
    return;
  }

  if (check) {
    if (result.drifted.length > 0) {
      console.error(
        `Shared CLI files out of sync (${result.drifted.length}/${result.total}):`,
      );
      for (const item of result.drifted) {
        console.error(`  - ${item.dst} (${item.reason}; source: ${item.src})`);
      }
      console.error("Run `node scripts/sync-cli-shared.mjs` to update them.");
      process.exitCode = 1;
      return;
    }
    console.log(`All ${result.total} shared CLI files are in sync.`);
    return;
  }

  if (result.updated.length === 0) {
    console.log(`All ${result.total} shared CLI files are already in sync.`);
  } else {
    for (const item of result.updated) {
      console.log(`Synced ${item.src} -> ${item.dst}`);
    }
    console.log(
      `Updated ${result.updated.length} file(s); ${result.inSync} already in sync.`,
    );
  }
}

if (isMain(import.meta)) await main();
