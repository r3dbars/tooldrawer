// Node 24. Read an English script, then listen back to the saved WAV with
// Speech to Text. Neither step downloads a model or sends the script anywhere.
import { mkdir, readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { isMain } from "../../scripts/args.mjs";
import { MAX_SPEECH_CHARS } from "../../packages/tooldrawer/src/catalog.mjs";
import { openAudio } from "../../packages/tooldrawer/src/core/audio.mjs";
import { hashFile, writeOutputFile } from "../../packages/tooldrawer/src/core/io.mjs";
import { shortSpeechWarning } from "../../packages/tooldrawer/src/core/speech-warning.mjs";
import { subtitleWords } from "../../packages/tooldrawer/src/core/subtitle-input.mjs";
import { resolveVoice } from "../../packages/tooldrawer/src/tools/voices.mjs";

const words = text => text.normalize("NFC").toLowerCase().replaceAll("’", "'")
  .match(/[\p{L}\p{N}]+(?:'[\p{L}\p{N}]+)*/gu) ?? [];

// Keep the recognition result even when a number, name or abbreviation needs
// a second listen. Never fill in missing words from the original script.
export function review(script, transcript, srt, seconds) {
  const timed = subtitleWords(srt);
  if (!timed.length || !Number.isFinite(seconds) || timed.at(-1).end > seconds + 0.001)
    throw Error("Missing subtitles or a cue ends after the recording.");
  if (timed.map(w => w.text).join(" ") !== transcript.trim().replace(/\s+/g, " "))
    throw Error("The subtitles and transcript disagree.");
  const expected = words(script), actual = words(transcript);
  if (!actual.length) throw Error("No speech detected.");
  let i = 0;
  while (i < expected.length && expected[i] === actual[i]) i++;
  return {
    scriptWords: expected.length, transcriptWords: actual.length,
    firstDifference: i === expected.length && i === actual.length ? null : i + 1,
  };
}

export async function narrate(source, folder, voice) {
  const input = await stat(source);
  if (!input.isFile()) throw Error("Choose a text file.");
  const tooLong = `Split the script into files of at most ${MAX_SPEECH_CHARS} characters.`;
  if (input.size > MAX_SPEECH_CHARS * 4 + 3) throw Error(tooLong);
  const script = new TextDecoder("utf-8", { fatal: true }).decode(await readFile(source));
  if (script.length > MAX_SPEECH_CHARS) throw Error(tooLong);
  if (!script.trim()) throw Error("Choose a nonempty English script.");
  const voiceId = resolveVoice(voice);
  await mkdir(folder, { mode: 0o700 });
  const wav = resolve(folder, "narration.wav");
  const srt = resolve(folder, "narration.srt");
  const txt = resolve(folder, "narration.txt");
  const { speak } = await import("../../packages/tooldrawer/src/tools/speak.mjs");
  const take = await speak({ text: script, voice: voiceId, outputPath: wav, offline: true });
  const audio = await openAudio(take.path, take.sampleRate);
  let frames = 0, audible = false;
  for await (const block of audio.blocks) {
    frames += block.length;
    audible ||= block.some(sample => Math.abs(sample) > 0.001);
  }
  const seconds = frames / take.sampleRate;
  if (!audible || Math.abs(seconds - take.durationSec) > 0.001)
    throw Error("The saved narration is silent or incomplete.");

  // A separate call makes even short scripts go through recognition.
  const { transcribe } = await import("../../packages/tooldrawer/src/tools/transcribe.mjs");
  const heard = await transcribe({ inputPath: take.path, outputPath: srt, offline: true });
  if (Math.abs(heard.durationSec - seconds) > 0.001)
    throw Error("Speech to Text did not read the whole recording.");
  if ((await hashFile(wav)).sha256 !== take.sha256 || (await hashFile(srt)).sha256 !== heard.sha256)
    throw Error("An output changed during the job.");
  const check = review(script, heard.text, await readFile(srt, "utf8"), seconds);
  await writeOutputFile(txt, heard.text + "\n");
  return {
    wav, txt, srt, voice: take.voice, seconds, cues: heard.segments.length, ...check,
    ...(take.warning && { warning: shortSpeechWarning(take.warning) }),
    needsReview: !!take.warning || check.firstDifference !== null,
  };
}

if (isMain(import.meta)) {
  const [source, folder, voice, ...extra] = process.argv.slice(2);
  if (!source || !folder || extra.length || source.startsWith("-")) {
    console.error("Usage: node examples/local-media/narrate.mjs SCRIPT.txt NEW_FOLDER [VOICE]");
    if (source !== "--help") process.exitCode = 2;
  } else {
    try {
      console.log(JSON.stringify(await narrate(source, folder, voice)));
    } catch (error) {
      console.error(error.code === "EEXIST" ? "Choose a new output folder." : error.message);
      process.exitCode = 1;
    }
  }
}
