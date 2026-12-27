// Loaded only after a failure, so its wording adds nothing to a page's first load.
import { INCOMPLETE_WAV } from "./wav-input.js";
import { NO_AUDIO_TRACK } from "./mp4-audio.js";
import {
  MAX_BROWSER_AUDIO_MB, MAX_CLEAN_AUDIO_HOURS, MAX_FILE_MB, MAX_REMOVE_MUSIC_MINUTES,
  MAX_REMOVE_MUSIC_PHONE_MINUTES, MAX_UPSCALE_MB, MAX_UPSCALE_PIXELS, MAX_UPSCALE_SIDE, MAX_VIDEO_MINUTES,
} from "./limits.js";

// The panel and the tool can be bundled separately. Only wordLoadFailure sets
// this, from fixed model codes. A worker reply cannot supply symbol properties.
export const modelNotice = Symbol.for("td.modelNotice");

// Preserve specific instructions when the code alone is ambiguous. Only exact
// matches are safe. A browser or worker can append a filename or input text.
const instructions = /* @__PURE__ */ new Set([
  INCOMPLETE_WAV, NO_AUDIO_TRACK,
  ...["PNG", "WebP", "GIF"].map(kind => "This " + kind + " is incomplete. If it is still copying or downloading, wait for it to finish, then choose it again."),
  "The end of this video is missing. Copy or download it again, then use the new copy.",
  "This video is already vertical. Choose a wide one.",
  "There is no picture in this file. Choose a video.",
  "This browser cannot read the sound in this video. Try an MP4 copy.",
  "This browser cannot read the picture in this video. Try an MP4 copy.",
  "The sound changes format partway through. Try an MP4 copy.",
  "Choose timed words for this video, or choose the video alone to transcribe it.",
  "Choose one video, optionally with its timed words JSON file.",
  "Could not read timed words. Choose the video alone to transcribe it.",
  "The timing file is too large. Choose the video alone to transcribe it.",
  "Choose an audio or video recording (you can drop a JSON, SRT, or VTT transcript with it).",
  "This browser cannot save video. Use Chrome on a computer.",
  "Nothing is left to save. Put some words back.",
  "This browser has no room to save a video this long. Try a shorter one, or a normal window instead of a private one.",
  "Not enough temporary space. Try a shorter recording or a regular browser window.",
  "The sample rate changed. Try a WAV copy.",
  "No readable audio. Try a WAV copy.",
  "Could not allocate image memory. Try a smaller image.",
  "Could not create the cutout image. Try a smaller photo or retry.",
  "This browser cannot decode audio files.",
  "This browser cannot decode audio locally.",
  `Choose a recording up to ${MAX_CLEAN_AUDIO_HOURS} hours long to clean.`,
  ...[MAX_REMOVE_MUSIC_MINUTES, MAX_REMOVE_MUSIC_PHONE_MINUTES].map(n => `Choose a recording under ${n} minutes to separate on this device.`),
]);

export const transcriptAdvice = "Could not read the transcript. Choose a JSON, SRT or VTT file with timestamps.";

const photoAdvice = "Could not open this photo. Try a JPG, PNG, WebP or HEIC photo.";

function fileAdvice(id, noun, { code, name, message }) {
  if (instructions.has(message)) return message;
  if (code === "too_large") {
    if (id === "upscale") {
      const side = MAX_UPSCALE_SIDE.toLocaleString("en-US"), pixels = MAX_UPSCALE_PIXELS.toLocaleString("en-US");
      return `Try a smaller crop up to ${side} px per side and ${pixels} pixels total, under ${MAX_UPSCALE_MB} MB.`;
    }
    if (noun === "video") return `Choose a video up to ${MAX_VIDEO_MINUTES} minutes long.`;
    if (noun === "recording") return `Choose a shorter recording under ${id === "identify-speakers" ? MAX_FILE_MB : MAX_BROWSER_AUDIO_MB} MB.`;
    return "This file is too large. Choose a smaller copy.";
  }
  if (name === "HeicUnsupportedError") return "This browser can’t open HEIC photos. Export a JPEG copy and choose it here.";
  if (code === "empty_input") return noun === "video" ? "No speech found. Try a video with a clear voice." : "This file is empty. Choose another copy.";
  if (id === "identify-speakers" && code === "bad_format") return transcriptAdvice + " You can also open the recording alone.";
  if (noun === "photo") return photoAdvice;
  if (noun === "video") return "Could not open this video. Choose an MP4, MOV or WebM file.";
  if (noun === "recording") return id === "identify-speakers"
    ? "Could not decode audio from this file. Try WAV, MP3, M4A, MP4, MOV or WebM."
    : "No readable audio track. Try WAV, MP3 or a video with AAC audio.";
  return "Could not read this file. Choose another format.";
}

// Keep the instruction and the button's action together. A step (such as
// saving) has its own control, so it must never offer to restart the file.
export function drawerRecovery(error, { id, noun, source, replacing, videoTool }) {
  const { code, name, message, stage } = error ?? {};
  const step = source === "step";
  const again = source === "sample" ? "Choose Retry to run the sample again."
    : replacing ? "Choose Retry to process the new file."
    : "Choose Retry to use the same file.";
  const worker = code === "worker_failed" || code === "worker_crashed" || stage === "worker";
  if (worker || code === "stalled" || name === "TimeoutError" || name === "VoiceFrameTimeout") {
    const next = step ? "Your result is still here. Try that step again." : again;
    const hint = code === "worker_crashed" ? "Close other tabs to free up memory. " : "";
    return { message: "Processing stopped. " + hint + next, stage: worker ? "worker" : "run", browser: worker && videoTool };
  }
  if (code === "quota_exceeded" || name === "QuotaExceededError")
    return { message: "There isn’t enough storage. Free some space and try again." };
  if (code === "out_of_memory" || code === "webgpu_oom")
    return { message: "There isn’t enough memory. Close other tabs or try a smaller file." };
  if (step) return { message: instructions.has(message) ? message : "Could not finish this step. Your result is still here. Try again." };
  if (error?.[modelNotice]) return { message: error[modelNotice] };
  if (/^(NotReadable|NotFound|NotAllowed|Security)Error$/.test(name))
    return { message: "Reselect your file with Retry.", action: "pick", browser: true, stage: "input_read" };
  const lost = /^(Failed to fetch|Load failed|NetworkError when attempting to fetch resource\.?|Runtime download failed)$/i.test(message);
  const failedImport = /dynamically imported module|Importing a module script failed/i.test(message) || (videoTool && lost);
  if (failedImport || lost) return {
    message: (error?.sample && !failedImport ? "Could not open the example." : "Could not load this tool.") + " Check your connection, then choose Retry.",
    stage: failedImport ? "network" : "run",
  };
  if (error?.sample) return { message: "Sample unavailable. Choose Retry or pick a file." };
  if (code === "hash_mismatch" || code === "size_mismatch" || (stage === "model_fetch" && code === "truncated"))
    return { message: "The model download was incomplete. Choose Retry to download it again." };
  if (stage === "model_fetch" || code === "fetch_failed" || code === "offline")
    return { message: "Could not download the model. Check your connection, then choose Retry." };
  // A model can also have an unsupported format. Changing the input cannot fix it.
  if (/^model_/.test(stage)) return { message: "The model stopped. " + again };
  if (code === "unsupported_format" || code === "too_large" || code === "empty_input" || (id === "identify-speakers" && code === "bad_format"))
    return { message: fileAdvice(id, noun, error), action: "replace", stage: code === "too_large" ? "run" : "input_decode" };
  if (code === "decode_failed" || name === "EncodingError" || name === "HeicUnsupportedError" || message === photoAdvice)
    return { message: fileAdvice(id, noun, error) + " Use Retry to choose another file.", action: "pick", stage: "input_decode" };
  if (instructions.has(message)) return { message };
  return { message: "Could not finish processing. " + again };
}
