// The finished video on its way from the browser's download to the person's
// folder. Nothing is saved under the output name until every byte is checked.
import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { ToolError } from "./errors.mjs";
import { writeOutputFile } from "./io.mjs";

const CHUNK = 2 ** 20;

export const badVideo = (cause) => new ToolError("The new video did not come out right.", {
  hint: "Nothing was saved. Run the command again, or try an MP4 copy of the video.", cause,
});

const SECONDS = ["originalDurationSec", "durationSec", "removedSec"], COUNTS = ["fillerCuts", "pauseCuts", "held"];

/** What the page says about its edit, rounded to milliseconds. Anything that cannot be true is an error. */
export function checkFacts(facts) {
  const known = SECONDS.every((key) => Number.isFinite(facts?.[key]) && facts[key] >= 0) &&
    COUNTS.every((key) => Number.isSafeInteger(facts[key]) && facts[key] >= 0);
  const { chosenWords } = facts ?? {};
  if (chosenWords !== undefined && !(Number.isSafeInteger(chosenWords) && chosenWords >= 0)) throw badVideo();
  if (!known || !facts.durationSec || !facts.originalDurationSec) throw badVideo();
  return Object.fromEntries([
    ...SECONDS.map((key) => [key, Number(facts[key].toFixed(3))]),
    ...COUNTS.map((key) => [key, facts[key]]),
    ...(chosenWords === undefined ? [] : [["chosenWords", chosenWords]]),
  ]);
}

/**
 * Copies the MP4 at `from` to `outputPath` a piece at a time. It must hold
 * exactly `expectedBytes` and start like an MP4. A stop, a short file or a full
 * disk leaves no new file and keeps the one that was there.
 */
export async function saveMp4(from, outputPath, { expectedBytes, overwrite = false, inputPaths = [], signal, stage } = {}) {
  signal?.throwIfAborted();
  const hash = createHash("sha256");
  const file = await open(from, "r");
  let bytes = 0;
  async function* pieces() {
    for await (const piece of file.createReadStream({ highWaterMark: CHUNK, autoClose: false })) {
      signal?.throwIfAborted();
      if (!bytes && piece.toString("latin1", 4, 8) !== "ftyp") throw badVideo();
      bytes += piece.length;
      hash.update(piece);
      yield piece;
    }
    signal?.throwIfAborted();
    if (!bytes || bytes !== expectedBytes) throw badVideo();
  }
  try {
    const path = await writeOutputFile(outputPath, pieces(), { overwrite, inputPaths, signal, stage });
    return { path, bytes, sha256: hash.digest("hex") };
  } finally {
    await file.close();
  }
}
