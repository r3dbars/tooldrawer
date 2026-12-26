// Private Spanish subtitle → English narration experiment. No model discovery or downloads.
import { subtitleWords } from "../../packages/tooldrawer/src/core/subtitle-input.mjs";
import { subtitleBlocks, subtitles } from "../../src/tools/formats.js";
import { canRead, readable } from "../../src/tools/voice-sentences.js";
import { encodeWav, wavHeader } from "../../src/tools/encode-wav.js";

const rate = 24000;
const framesPerMs = rate / 1000;
const frame = seconds => Math.round(seconds * 1000) * framesPerMs;

function parse(source) {
  const cues = [];
  for (const lines of subtitleBlocks(source)) {
    const number = cues.length + 1;
    const body = lines.slice(lines[0].includes("-->") ? 1 : 2).join(" ");
    // Check before the shared subtitle reader removes language and speaker markup.
    if (body.includes("-->") || /<lang\b|\blang\s*=/i.test(body)) {
      throw new Error(`Check cue ${number}. Split mixed languages or missing cue breaks first.`);
    }
    const words = subtitleWords(lines.join("\n"));
    if (!words.length) throw new Error(`Empty cue ${number}.`);
    const start = words[0].start, end = words.at(-1).end;
    if (start < (cues.at(-1)?.end ?? 0)) throw new Error(`Overlapping or unordered cue ${number}.`);
    const text = words.map(w => w.text).join(" ").normalize("NFC");
    if (number > 150 || end > 600 || text.length > 500) {
      throw new Error("Use up to 150 cues, 10 minutes and 500 characters per cue.");
    }
    if (!canRead(text) || readable(text).skipped.length) throw new Error(`Check source script in cue ${number}.`);
    cues.push({ start, end, text });
  }
  if (!cues.length) throw new Error("Provide timed Spanish subtitles.");
  return cues;
}

// Accept only the canonical 24 kHz mono PCM16 WAV written by local speak.
function speechFrames(wav, number) {
  const bytes = wav.length - 44;
  if (bytes <= 0 || bytes % 2 || !Buffer.from(wavHeader(bytes, rate)).equals(wav.subarray(0, 44))) {
    throw new Error(`Invalid speech WAV for cue ${number}.`);
  }
  const pcm = wav.subarray(44);
  if (!pcm.some(byte => byte !== 0)) throw new Error(`Silent speech for cue ${number}.`);
  return pcm;
}

// Each adapter gets one cue at a time. Validate the entire translation before
// spending time on speech. Language declarations are required, never guessed.
export async function timedNarration(source, { from, to, translate, speak }) {
  if (from !== "es" || to !== "en") throw new Error("Only Spanish to English is supported.");
  const cues = parse(source);
  const english = [];
  for (const [i, cue] of cues.entries()) {
    const result = await translate(cue.text, { from, to, number: i + 1 });
    const text = typeof result?.text === "string" ? result.text.trim().normalize("NFC") : "";
    if (result?.language !== to || !text || text.length > 500 || /[<>\p{Cc}\p{Zl}\p{Zp}]/u.test(text) ||
        !canRead(text) || readable(text).skipped.length || text === cue.text) {
      throw new Error(`Review the English translation for cue ${i + 1}.`);
    }
    english.push({ ...cue, text });
  }

  const timeline = Buffer.alloc(frame(english.at(-1).end) * 2);
  const timings = [];
  for (const [i, cue] of english.entries()) {
    const number = i + 1;
    const pcm = speechFrames(await speak(cue.text, { language: to, number }), number);
    const start = frame(cue.start);
    const available = frame(cue.end) - start;
    const spoken = pcm.length / 2;
    const overflow = Math.max(0, spoken - available);
    timings.push({ number, start, available, spoken, overflow, overMs: Math.ceil(overflow / framesPerMs) });
    if (!overflow) pcm.copy(timeline, start * 2);
  }
  // Never truncate speech, borrow the next gap or export a partial dub.
  const fits = timings.every(t => !t.overflow);
  return {
    status: fits ? "ready" : "overflow",
    timings,
    srt: subtitles(english),
    wav: fits ? await encodeWav([timeline], rate).bytes() : null,
  };
}
