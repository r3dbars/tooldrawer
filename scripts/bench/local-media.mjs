// Verifies pinned external local media fixtures (video or audio) referenced by
// scripts/bench/references/<task>.json using byte length and SHA-256 digests.
// Supports path.delimiter-separated directories so tasks can keep separate media roots
// or share one folder. Fails closed per case when unset, missing, unsafe or tampered.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { delimiter, extname, join, resolve } from "node:path";

const SAFE_MEDIA_NAME = /^[a-zA-Z0-9._-]+\.(?:mp4|webm|mov|wav|flac|mp3|m4a)$/;
const SHA256_RE = /^[a-f0-9]{64}$/;

const CONTENT_TYPES = Object.freeze({
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".wav": "audio/wav",
  ".flac": "audio/flac",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
});

export function mediaContentType(fileName) {
  return CONTENT_TYPES[extname(fileName).toLowerCase()] || "application/octet-stream";
}

function searchDirs(raw) {
  return String(raw || "")
    .split(delimiter)
    .map((dir) => dir.trim())
    .filter(Boolean)
    .map((dir) => resolve(dir));
}

export function resolveLocalBenchMedia(task, { env = process.env, refDir = "scripts/bench/references" } = {}) {
  const statusByCase = {};
  const verifiedFiles = new Map();
  const refPath = join(refDir, `${task}.json`);
  if (!existsSync(refPath)) return { statusByCase, verifiedFiles };

  const spec = JSON.parse(readFileSync(refPath, "utf8"));
  for (const c of Array.isArray(spec.cases) ? spec.cases : []) {
    if (c?.fixtureSource !== "external_local") continue;
    const envName = c.fixtureEnv || "TOOLDRAWER_BENCH_MEDIA_DIR";
    const dirs = searchDirs(env[envName]);
    if (!dirs.length) {
      statusByCase[c.name] = { ready: false, error: c.blocker || `Set ${envName} to verify ${task}:${c.name}` };
      continue;
    }

    const assets = Object.entries(c.files || c.clips || {});
    if (!assets.length) {
      statusByCase[c.name] = { ready: false, error: `No pinned fixtures declared for ${c.name}` };
      continue;
    }

    const caseFiles = new Map();
    let error = null;
    for (const [fileName, meta] of assets) {
      if (!SAFE_MEDIA_NAME.test(fileName) || fileName.includes("..")) {
        error = `Unsafe fixture filename ${fileName} in ${task}:${c.name}`;
        break;
      }
      if (c.files && (!Number.isSafeInteger(meta?.bytes) || meta.bytes <= 0)) {
        error = `Missing byte length for ${fileName} in ${task}:${c.name}`;
        break;
      }
      if (!SHA256_RE.test(meta?.sha256 || "")) {
        error = `Invalid or missing SHA-256 pin for ${fileName} in ${task}:${c.name}`;
        break;
      }
      const roots = meta.repoSpeech === true ? ["public/examples/speech/v1"] : dirs;
      const found = roots.map((dir) => join(dir, fileName)).find((candidate) => existsSync(candidate));
      if (!found) {
        error = `Missing cleared fixture ${fileName} in ${envName}`;
        break;
      }
      let bytes;
      try {
        bytes = readFileSync(found);
      } catch (err) {
        error = `Cannot read cleared fixture ${fileName} in ${envName} (${err.code})`;
        break;
      }
      if (Number.isInteger(meta.bytes) && bytes.length !== meta.bytes) {
        error = `Byte length mismatch for ${fileName}: expected ${meta.bytes}, got ${bytes.length}`;
        break;
      }
      const actualSha = createHash("sha256").update(bytes).digest("hex");
      if (actualSha !== meta.sha256) {
        error = `SHA-256 mismatch for ${fileName}: expected ${meta.sha256}, got ${actualSha}`;
        break;
      }
      caseFiles.set(fileName, {
        path: found,
        // A later task or repeat must use exactly the bytes verified at preflight.
        body: bytes,
        contentType: mediaContentType(fileName),
        bytes: bytes.length,
        sha256: actualSha,
      });
    }

    if (error) {
      statusByCase[c.name] = { ready: false, error };
    } else {
      statusByCase[c.name] = { ready: true };
      for (const [k, v] of caseFiles) verifiedFiles.set(k, v);
    }
  }
  return { statusByCase, verifiedFiles };
}
