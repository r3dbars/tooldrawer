// Which words to cut from a video, chosen by number. The first look at a video
// is saved, so the numbers an agent read are the numbers its cuts use, and a
// second edit does not listen to the whole recording again.
import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";
import { MAX_CUTS } from "../catalog.mjs";
import { CAPTION_FOLDER, getCacheDir } from "./assets.mjs";
import { ToolError, inputError } from "./errors.mjs";
import { VIDEO_FILES, VIDEO_MODELS } from "./video-assets.mjs";

const EDGE_BYTES = 65_536, MAX_JSON = 16_000_000;

/** `cuts` as whole, ordered numbers. What they point at is checked later, against one video. */
export function readCuts(cuts) {
  if (!Array.isArray(cuts) || cuts.length > MAX_CUTS) throw inputError(`cuts must be a list of up to ${MAX_CUTS} ranges.`, 'For example [{ "from": 12, "to": 16 }].');
  return cuts.map((cut) => {
    const from = cut?.from, to = cut?.to ?? from;
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 1 || to < from) {
      throw inputError("Each cut needs a from number, and a to number that is not before it.", 'For example { "from": 12, "to": 16 }. The numbers start at 1.');
    }
    return { from, to };
  });
}

const spoken = (pieces) => pieces.filter((piece) => !piece.pause).map((piece) => piece.text).join(" ");

/** The same cuts with the words each one removes, so the caller can see what went. */
export function describeCuts(cuts, pieces) {
  return cuts.map(({ from, to }) => {
    if (to > pieces.length) throw inputError(`There is no number ${to} in this video. The last one is ${pieces.length}.`, "Look at the transcript again with analyzeOnly: true (CLI: --analyze-only).");
    const text = spoken(pieces.slice(from - 1, to)) || "(pause)";
    return { from, to, text: text.length > 160 ? `${text.slice(0, 100)} … ${text.slice(-50)}` : text };
  });
}

const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

/** One line per sentence, with its time and a number on every word and long pause. */
export function numberedTranscript(pieces) {
  const lines = [];
  let line = null;
  pieces.forEach((piece, i) => {
    line ??= [`[${clock(piece.spokenAt ?? piece.start)}]`];
    line.push(`${i + 1}:` + (piece.pause ? `(${(piece.end - piece.start).toFixed(1)}s pause${piece.manual ? ", picture changes" : ""})`
      : piece.text + (piece.filler ? "(filler)" : "")));
    const ends = !piece.pause && /[.?!]["'”’)]*$/.test(piece.text) && !pieces[i + 1]?.pause;
    if (piece.pause || ends) {
      lines.push(line.join(" "));
      line = null;
    }
  });
  if (line) lines.push(line.join(" "));
  return lines.join("\n");
}

/** What analyzeOnly returns: the numbered words and how many there are. */
export function listWords(inputPath, { length, pieces }, analysisCached) {
  return {
    tool: "edit-video", inputPath, analyzedOnly: true, analysisCached, originalDurationSec: Number(length.toFixed(3)),
    wordCount: pieces.filter((piece) => !piece.pause).length, transcript: numberedTranscript(pieces),
  };
}

// Playing a file can change its access and status times, so neither is part of
// this. A new version of the video has another size, date or edge.
async function editKey(path) {
  const { size, mtimeMs } = await stat(path);
  const length = Math.min(size, EDGE_BYTES), head = Buffer.alloc(length), tail = Buffer.alloc(length);
  const file = await open(path, "r");
  try {
    await file.read(head, 0, length, 0);
    await file.read(tail, 0, length, size - length);
  } finally {
    await file.close();
  }
  return createHash("sha256").update("edit-words-v1").update(JSON.stringify([VIDEO_FILES, VIDEO_MODELS]))
    .update(`\0${size}\0${mtimeMs}\0`).update(head).update(tail).digest("hex");
}
// Beside the saved caption words, so `cache list` shows it and `cache clear` removes it.
const savedAt = async (path) => join(getCacheDir(), CAPTION_FOLDER, await editKey(path) + ".json.gz");

const usable = (data) => Number.isFinite(data?.length) && data.length > 0 && Number.isSafeInteger(data.held) && data.held >= 0 &&
  Array.isArray(data.pieces) && data.pieces.length > 0 && data.pieces.every((piece, i) =>
    typeof piece?.text === "string" && [piece.start, piece.end, piece.cutStart, piece.cutEnd].every(Number.isFinite) &&
    piece.end > piece.start && piece.start >= (data.pieces[i - 1]?.end ?? 0) - 1e-6);

/** The saved analysis of exactly this file, or null. */
export async function readAnalysis(path, signal) {
  try {
    const data = JSON.parse(gunzipSync(await readFile(await savedAt(path), { signal }), { maxOutputLength: MAX_JSON }));
    return usable(data) ? data : null;
  } catch {
    signal?.throwIfAborted();
    return null;
  }
}

/** Numbers nobody can use later are worse than an error, so a failed save is one. */
export async function saveAnalysis(path, data, signal) {
  if (!usable(data)) throw new ToolError("Could not read the words in this video.", { hint: "Try an MP4 copy." });
  const target = await savedAt(path), temporary = `${target}.${randomUUID()}.tmp`;
  try {
    await mkdir(join(getCacheDir(), CAPTION_FOLDER), { recursive: true, mode: 0o700 });
    await writeFile(temporary, gzipSync(JSON.stringify(data)), { flag: "wx", mode: 0o600, signal });
    await rename(temporary, target);
  } catch (cause) {
    await rm(temporary, { force: true }).catch(() => {});
    signal?.throwIfAborted();
    throw new ToolError("Could not save the numbered words, so later cuts could not use them.", {
      hint: "Free some space or set TOOLDRAWER_CACHE_DIR to a folder that can be written.", cause,
    });
  }
}
