// Cache unedited recognition only. Key the decoded samples and pinned model
// files, so changing style or re-encoding just the picture can reuse timing.
import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";
import { getCacheDir, CAPTION_FOLDER } from "./assets.mjs";
import { VIDEO_MODELS, CAPTION_FILES } from "./video-assets.mjs";
import { readWordTimes } from "../shared/caption-paint.js";
import { finishCaption } from "../shared/caption-text.js";
import { inputError } from "./errors.mjs";

export async function captionWords(pcm, duration, recognize, signal, cache = true) {
  const dir = join(getCacheDir(), CAPTION_FOLDER);
  const key = createHash("sha256").update("caption-v1").update(JSON.stringify([CAPTION_FILES, VIDEO_MODELS]))
    .update(pcm).digest("hex");
  const path = join(dir, key + ".json.gz");
  if (cache) {
    try {
      const raw = gunzipSync(await readFile(path, { signal }), { maxOutputLength: 4000000 });
      return { words: readWordTimes(JSON.parse(raw), duration), analysisCached: true };
    } catch { signal.throwIfAborted(); }
  }
  const result = await recognize();
  if (!result.words?.length) throw inputError("No speech found to caption.");
  const words = finishCaption(result.words, pcm);
  if (cache) {
    const tmp = join(dir, randomUUID() + ".tmp");
    try {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await writeFile(tmp, gzipSync(JSON.stringify(words)), { flag: "wx", mode: 0o600, signal });
      await rename(tmp, path);
    } catch {
      await rm(tmp, { force: true }).catch(() => {});
      signal.throwIfAborted(); // A read-only cache must not prevent the export.
    }
  }
  return { words, analysisCached: false };
}

const FINGERPRINT_BYTES = 65_536;

// Fast file-based key for Chrome runs that do not decode PCM in Node.
export async function captionFileKey(absInput) {
  const info = await stat(absInput);
  const size = info.size;
  const identity = [info.dev, info.ino, info.ctimeMs, info.mtimeMs].join(":");
  const headLen = Math.min(size, FINGERPRINT_BYTES);
  const tailLen = Math.min(size, FINGERPRINT_BYTES);
  const tailOffset = Math.max(0, size - tailLen);
  const headBuf = Buffer.alloc(headLen);
  const tailBuf = Buffer.alloc(tailLen);
  const fh = await open(absInput, "r");
  try {
    if (headLen > 0) await fh.read(headBuf, 0, headLen, 0);
    if (tailLen > 0) await fh.read(tailBuf, 0, tailLen, tailOffset);
  } finally {
    await fh.close();
  }
  return createHash("sha256")
    .update("caption-file-v1")
    .update(JSON.stringify([CAPTION_FILES, VIDEO_MODELS]))
    .update(`\0${size}\0${identity}\0`)
    .update(headBuf)
    .update(tailBuf)
    .digest("hex");
}

export async function readCachedCaptionWords(key, signal) {
  const path = join(getCacheDir(), CAPTION_FOLDER, key + ".json.gz");
  try {
    const raw = gunzipSync(await readFile(path, { signal }), { maxOutputLength: 4_000_000 });
    return readWordTimes(JSON.parse(raw), Infinity);
  } catch {
    signal?.throwIfAborted();
    return null;
  }
}

export async function writeCachedCaptionWords(key, words, signal) {
  const dir = join(getCacheDir(), CAPTION_FOLDER);
  const path = join(dir, key + ".json.gz");
  const tmp = join(dir, randomUUID() + ".tmp");
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await writeFile(tmp, gzipSync(JSON.stringify(words)), { flag: "wx", mode: 0o600, signal });
    await rename(tmp, path);
  } catch {
    await rm(tmp, { force: true }).catch(() => {});
    signal?.throwIfAborted(); // A read-only cache must not prevent the export.
  }
}
