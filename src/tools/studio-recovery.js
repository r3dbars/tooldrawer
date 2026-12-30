// Loaded only after a failure, so its wording adds nothing to a page's first load.
import { AUDIO_ADVICE } from "./wav-input.js";
import { DECODE_INTERRUPTED, DOWNLOADS_DOWN, NO_AUDIO_TRACK } from "./check-text.js";
import { TRANSCRIPT_ENCODING_ADVICE } from "./formats.js";
import {
  MAX_BROWSER_AUDIO_MB, MAX_CLEAN_AUDIO_HOURS, MAX_FILE_MB, MAX_REMOVE_MUSIC_MINUTES,
  MAX_REMOVE_MUSIC_PHONE_MINUTES, MAX_VIDEO_MINUTES,
} from "./limits.js";

// The panel and the tool can be bundled separately. Only wordLoadFailure sets
// this, from fixed model codes. A worker reply cannot supply symbol properties.
export const modelNotice = Symbol.for("td.modelNotice");

// Preserve specific instructions when the code alone is ambiguous. Only exact
// matches are safe. A browser or worker can append a filename or input text.
const instructions = /* @__PURE__ */ new Set([
  ...AUDIO_ADVICE, NO_AUDIO_TRACK,
  ...["PNG", "JPEG", "WebP", "GIF"].map(kind => "This " + kind + " is incomplete. If it is still copying or downloading, wait for it to finish, then choose it again."),
  "The end of this video is missing. Copy or download it again, then use the new copy.",
  "This video is already vertical. Choose a wide one.",
  "There is no picture in this file. Choose a video.",
  "This file has no video track. Choose a video file such as MP4, MOV or WebM.",
  "Could not read this video's duration. Try an MP4 copy.",
  "This browser cannot read the sound in this video. Try an MP4 copy.",
  "This browser cannot read the picture in this video. Try an MP4 copy.",
  "The sound changes format partway through. Try an MP4 copy.",
  "Choose timed words for this video. Check that each word has text, start and end times in seconds.",
  "Choose one video, optionally with its timed words JSON file.",
  "Choose one video at a time.",
  "Could not read timed words. Choose a valid JSON file or a video with speech.",
  "Choose a timed words JSON file up to 4 MB. If the video has speech, you can choose it alone.",
  "Choose an audio or video recording (you can drop a JSON, SRT, or VTT transcript with it).",
  "Choose one recording on its own or with one transcript.",
  "This browser cannot save video. Use Chrome on a computer.",
  "Nothing is left to save. Put some words back.",
  "Part of this video is damaged, so it can't be saved. Try another copy.",
  "This browser has no room to save a video this long. Try a shorter one, or a normal window instead of a private one.",
  "Not enough temporary space. Try a shorter recording or a regular browser window.",
  "The sample rate changed. Try a WAV copy.",
  "No readable audio. Try a WAV copy.",
  "Could not allocate image memory. Try a smaller image.",
  "Could not create the cutout image. Try a smaller photo or retry.",
  "Could not save this photo. Try again.",
  "This browser cannot decode audio files.",
  "This browser cannot decode audio locally.",
  `This recording is over ${MAX_CLEAN_AUDIO_HOURS} hours. Choose a shorter one, or trim it first.`,
  ...[MAX_REMOVE_MUSIC_MINUTES, MAX_REMOVE_MUSIC_PHONE_MINUTES].map(n => `This recording is over ${n} minutes. Choose a shorter one, or trim it first.`),
]);

// Parser errors can include transcript text. Only show a known instruction.
export function transcriptAdvice(message) {
  return message === TRANSCRIPT_ENCODING_ADVICE ? TRANSCRIPT_ENCODING_ADVICE
    : "Could not read the transcript. Choose a JSON, SRT or VTT file with timestamps.";
}

export const heicAdvice = "This browser can’t open HEIC photos. Export a JPEG copy and choose it here.";
const photoAdvice = "Could not open this photo. Try a JPG, PNG, WebP or HEIC photo.";

// A long name keeps its start and its ending, which says what kind of file it is.
function shortName(name) {
  const letters = [...name];
  return letters.length > 28 ? letters.slice(0, 15).join("") + "…" + letters.slice(-10).join("") : name;
}

function fileAdvice(id, noun, { code, name, message, pixels }, file) {
  if (instructions.has(message)) return message;
  if (code === "too_large") {
    if (id === "upscale") {
      const size = pixels?.length === 2 && pixels.every(Number.isSafeInteger)
        ? ` (${pixels.map(n => n.toLocaleString("en-US")).join(" × ")} px)` : "";
      return `${file || "This photo"} is already large${size}. Crop it to the part you want, then choose it again.`;
    }
    if (noun === "video") return `This video is over ${MAX_VIDEO_MINUTES} minutes. Trim it, or choose a shorter one.`;
    if (noun === "recording") return `Choose a shorter recording under ${id === "identify-speakers" ? MAX_FILE_MB : MAX_BROWSER_AUDIO_MB} MB.`;
    return "This file is too large. Choose a smaller copy.";
  }
  if (name === "HeicUnsupportedError") return heicAdvice;
  if (code === "empty_input" && (message === "This video has no sound, so there are no words to edit." || message === "The sound in this video is empty.")) {
    if (id === "add-captions") return "This video has no sound. Choose one where someone is talking.";
    return (message.startsWith("This video") ? "This video has no audio track." : "The audio track is empty.") + " Choose a video with speech.";
  }
  if (code === "empty_input") return noun === "video" ? "No speech found. Try a video with a clear voice." : "This file is empty. Choose another copy.";
  if (id === "identify-speakers" && code === "bad_format") return transcriptAdvice(message) + " You can also open the recording alone.";
  const opened = "Could not open " + (file || "this " + noun) + ". ";
  if (noun === "photo") return opened + "Try a JPG, PNG, WebP or HEIC photo.";
  // The name is right, so the kind of file is not what to change. Nothing in it could be read.
  if (/\.(mp4|mov|m4v|webm)$/i.test(file) && message?.startsWith("This file could not be opened."))
    return file + " is damaged or not really a video. Try another copy.";
  if (noun === "video") return opened + (/\.(mp4|mov|m4v|webm)$/i.test(file) ? "This browser may not support its format. Try another MP4 copy." : "Choose an MP4, MOV or WebM file.");
  if (noun === "recording") return id === "identify-speakers"
    ? opened + "Try WAV, MP3, M4A, MP4, MOV or WebM."
    : "No readable audio in " + (file || "this recording") + ". Try WAV, MP3 or a video with AAC audio.";
  return "Could not read this file. Choose another format.";
}

// A tool can take a failed read for a wrong format or a failed check. Ask the
// chosen files themselves: one that has moved, changed or gone never opens again.
export async function unreadFile(files, wait = 2000) {
  let timer;
  const read = Promise.all(files.map(async file => { await file.slice(0, 1).arrayBuffer(); }))
    .then(() => null, error => /^Not(Found|Readable)Error$/.test(error?.name) ? error : null);
  const late = new Promise(resolve => { timer = setTimeout(resolve, wait, null); });
  try { return await Promise.race([read, late]); } finally { clearTimeout(timer); }
}

// What the retry key says when the next step is not the tool's own job.
const DOWNLOAD = "Download again", SAMPLE = "Open sample again";
const LOAD = "Load again";

// Keep the instruction and the button's action together. A step (such as
// saving) has its own control, so it must never offer to restart the file.
export function drawerRecovery(error, { id, noun, source, replacing, videoTool, fileName }) {
  const { code, name, message, stage, status } = error ?? {};
  const step = source === "step";
  const file = fileName && shortName(fileName);
  const again = source === "sample" ? "Run the sample again."
    : replacing ? "Run the new file again."
    : "Run it again with the same file.";
  const worker = code === "worker_failed" || code === "worker_crashed" || stage === "worker";
  if (worker || code === "stalled" || name === "TimeoutError" || name === "VoiceFrameTimeout") {
    const next = step ? "Your result is still here. Try that step again." : again;
    const hint = code === "worker_crashed" ? "Close other tabs to free up memory. " : "";
    // A chat app can block the storage these tools' workers need, and then Retry never works.
    const link = videoTool || id === "identify-speakers" || id === "remove-music";
    if (!step && code === "worker_failed" && error.importFailed) {
      const advice = globalThis.navigator?.onLine === false
        ? "You’re offline. Reconnect to load this tool. " + again
        : "Could not load this tool. " + again + " If it still won’t load, try later.";
      return { message: advice, stage: "worker", browser: link };
    }
    return { message: (worker ? "This tool stopped partway. " : "This tool stopped responding. ") + hint + next, stage: worker ? "worker" : "run", browser: worker && link };
  }
  if (code === "quota_exceeded" || name === "QuotaExceededError")
    return { message: "This browser is out of storage. Free some space on this device, then run it again." };
  // No file has been read yet, so a smaller one would not help.
  if (code === "out_of_memory" && stage === "model_session")
    return { message: "The model stopped. Close other tabs to free up memory. " + again };
  if (code === "out_of_memory" || code === "webgpu_oom")
    return { message: "There isn’t enough memory. Close other tabs or try a smaller file." };
  if (id === "reframe-video" && code === "decode_failed" && message === DECODE_INTERRUPTED)
    return { message, stage: step ? "export" : "input_decode" };
  if (step) return { message: instructions.has(message) ? message : "That step didn’t finish. Your result is still here, so press the same button again." };
  // Anything but a model that stopped means the download has to happen again.
  if (error?.[modelNotice]) return { message: error[modelNotice], retry: / stopped\./.test(error[modelNotice]) ? undefined : DOWNLOAD };
  if (/^(NotReadable|NotFound|NotAllowed|Security)Error$/.test(name))
    return { message: "Could not read " + (file || "this " + noun) + ". Choose it again.", action: "pick", browser: true, stage: "input_read" };
  if (status >= 500 && !error.sample) return { message: DOWNLOADS_DOWN, retry: DOWNLOAD };
  if (!error?.sample && stage === "model_fetch" && (status === 404 || status === 410))
    return { message: "A model file is unavailable. Try again later." };
  if (!error?.sample && (code === "offline" || (stage === "model_fetch" && !status && globalThis.navigator?.onLine === false)))
    return { message: "You’re offline. Reconnect, then try again." };
  const lost = /^(Failed to fetch|Load failed|NetworkError when attempting to fetch resource\.?|Runtime download failed)$/i.test(message);
  const failedImport = /dynamically imported module|Importing a module script failed/i.test(message) || (videoTool && lost);
  if (failedImport || lost) return {
    message: (error?.sample && !failedImport ? "The sample couldn’t download." : "This tool couldn’t load.") + " Check your connection, then try again.",
    retry: error?.sample && !failedImport ? SAMPLE : LOAD,
    stage: failedImport ? "network" : "run",
  };
  // Some examples are downloaded as files and decoded later, in the tool.
  // Retry should fetch a fresh example even when the download itself succeeded.
  const decodeFailed = code === "decode_failed" || name === "EncodingError";
  if (error?.sample || (source === "sample" && decodeFailed && !/^model_/.test(stage)))
    return { message: "The sample couldn’t open. Open it again, or choose your own file.", retry: SAMPLE, action: "refresh_sample" };
  if (code === "hash_mismatch" || code === "size_mismatch" || (stage === "model_fetch" && code === "truncated"))
    return { message: "The model download was incomplete. Download it again to carry on.", retry: DOWNLOAD };
  if (stage === "model_fetch" || code === "fetch_failed" || code === "offline")
    return { message: "The model couldn’t download. Check your connection, then try again.", retry: DOWNLOAD };
  // A model can also have an unsupported format. Changing the input cannot fix it.
  if (/^model_/.test(stage)) return { message: "The model stopped. " + again };
  if (code === "unsupported_format" || code === "too_large" || code === "empty_input" || (id === "identify-speakers" && code === "bad_format"))
    return { message: fileAdvice(id, noun, error, file), action: "replace", stage: code === "too_large" ? "run" : "input_decode" };
  if (decodeFailed || name === "HeicUnsupportedError" || message === photoAdvice)
    return { message: fileAdvice(id, noun, error, file), action: "pick", stage: "input_decode" };
  if (instructions.has(message)) return { message };
  return { message: "This tool hit a problem and stopped. " + again };
}
