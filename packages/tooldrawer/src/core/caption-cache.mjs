// Cache unedited recognition only. Key the decoded samples and pinned model
// files, so changing style or re-encoding just the picture can reuse timing.
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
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
