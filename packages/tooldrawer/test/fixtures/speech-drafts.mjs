// The same two synthetic voices and sentence timings used by the website.
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { SPEECH_TEXTS } from "../../../../scripts/bench/references.mjs";
import { wavBytes } from "../../../../scripts/parity/media.mjs";
import { composeTwoSpeakerConversation } from "../../../../src/tools/identify-speakers/sample.js";

const speechDir = fileURLToPath(new URL("../../../../public/examples/speech/v1/", import.meta.url));

export function draft(voice, rate = 16000) {
  const raw = execFileSync("ffmpeg", ["-v", "error", "-i", join(speechDir, voice + "-draft.mp3"),
    "-ac", "1", "-ar", String(rate), "-f", "f32le", "-"], { maxBuffer: 4 << 20 });
  return new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
}

export function twoSpeakerSample() {
  return wavBytes(composeTwoSpeakerConversation(draft("af_heart"), draft("am_michael"), 16000), 16000);
}

// Six alternating 15-second slots with four independently timed sentences in each.
export async function writeConversation(dir) {
  const voices = ["af_heart", "am_michael"];
  const clips = voices.map(voice => draft(voice));
  const timing = JSON.parse(await readFile(join(speechDir, "timing.json"), "utf8"));
  const sentences = SPEECH_TEXTS.draft.split(/(?<=[.?]) /);
  const samples = new Float32Array(90 * 16000);
  const segments = [];
  for (let i = 0; i < 6; i++) {
    let start = i * 15;
    samples.set(clips[i % 2], start * 16000);
    const lengths = timing[voices[i % 2] + "-draft"];
    for (const [j, text] of sentences.entries()) {
      const end = start + lengths[j] / 24000;
      segments.push({ start, end, text });
      start = end;
    }
  }
  const inputPath = join(dir, "conversation.wav"), transcriptPath = join(dir, "transcript.json");
  await writeFile(inputPath, wavBytes(samples, 16000));
  await writeFile(transcriptPath, JSON.stringify({ segments }));
  return { inputPath, transcriptPath };
}
