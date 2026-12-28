// File, pipe and batch inputs use the same UTF-8 and size checks.
import { readFile, stat } from "node:fs/promises";
import { MAX_SPEECH_CHARS } from "./composition.mjs";
import { inputError } from "./errors.mjs";
import { ensureReadableFile, sha256 } from "./io.mjs";
import { step } from "./stage.mjs";

// Allow four bytes per character and a byte order mark. The synthesizer
// checks the exact character count after decoding.
export function checkScriptSize(bytes) {
  if (bytes > MAX_SPEECH_CHARS * 4 + 3) {
    throw inputError("The script is too long to read aloud.", `Split it into files of ${MAX_SPEECH_CHARS.toLocaleString("en-US")} characters or fewer.`);
  }
}

export function decodeScript(bytes) {
  // UTF-16 without a byte order mark can also be valid UTF-8 with NULs.
  if (!bytes.includes(0)) {
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch { /* Give the same correction for malformed and binary input. */ }
  }
  throw inputError("The input is not a UTF-8 text file.", "Save the script as plain UTF-8 text.");
}

export function readScript(inputPath, { signal, expectedHash, onReadError }) {
  return step("input_read", async () => {
    const path = await ensureReadableFile(inputPath).catch(onReadError);
    checkScriptSize((await stat(path).catch(onReadError)).size);
    const bytes = await readFile(path, { signal }).catch(onReadError);
    if (expectedHash && sha256(bytes) !== expectedHash) {
      throw inputError("The script changed after narration. Check the input and rerun in a new folder.");
    }
    return { path, text: decodeScript(bytes) };
  });
}
