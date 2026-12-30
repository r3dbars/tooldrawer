// Edit Video without the panel, for commands and agents. It runs in a browser
// page that shows nothing: a File goes in, a finished MP4 comes out. The words,
// the cuts and the save are the panel's own code.
//
// Bundled as one browser module beside worker.js and the libraries it loads.
// Keep the panel's files (edit-video.js, analyze.js, loads.js) out of here:
// they bring the page and its reports with them.
import { finishCaption } from "./caption-text.js";
import { captionPosition, cueAt, paint, phrases, readWordTimes } from "./caption-paint.js";
import { precisePieces } from "./cuts.js";
import { applyEdits, createEdits } from "./edits.js";
import { detectSplitScenes, exportVideo, openVideo, protectScenes, speech } from "./media.js";
import { clampScenes } from "./split-scenes.js";
import { MAX_VIDEO_MINUTES } from "../limits.js";

const RATE = 16000, LIMIT = MAX_VIDEO_MINUTES * 60;
// Where each step ends on the way from 0 to 1.
const HEARD = 0.03, ANALYZED = 0.68, LOOKED = 0.7, SAVED = 0.99;

// Every error that leaves here has a message fit to show, and a `code` from
// src/telemetry/vocab.js. The browser's own wording stays in `cause`.
const plain = (message, code, cause) => Object.assign(new Error(message, { cause }), { code, plain: true });
const tooLong = () => plain(`This video is over ${MAX_VIDEO_MINUTES} minutes. Trim it, or choose a shorter one.`, "too_large");
const orElse = (message, code) => error => { throw error?.plain ? error : plain(message, code, error); };

async function readVideoInfo(file) {
  const { input, length, format } = await openVideo(file, { allowSilent: true });
  try {
    if (length > LIMIT) throw tooLong();
    // Say so now, not after minutes of listening.
    if (!format.mp4) throw plain("This browser cannot save an MP4 video. Use Google Chrome on a Mac or Windows computer.", "not_supported");
    return { length };
  } finally {
    input.dispose();
  }
}

// The sound as 16 kHz mono, which is what the speech models read.
async function readSound(file, report) {
  const { input, audio, length, format } = await openVideo(file);
  try {
    if (length > LIMIT) throw tooLong();
    // Say so now, not after minutes of listening.
    if (!format.mp4) throw plain("This browser cannot save an MP4 video. Use Google Chrome on a Mac or Windows computer.", "not_supported");
    let pcm = new Float32Array(Math.ceil((length + 1) * RATE)), total = 0;
    for await (const block of speech(audio)) {
      const end = total + block.length;
      if (end > (LIMIT + 1) * RATE) throw tooLong();
      if (end > pcm.length) {
        const more = new Float32Array(Math.ceil(end * 1.2));
        more.set(pcm.subarray(0, total));
        pcm = more;
      }
      pcm.set(block, total);
      total = end;
      report(Math.min(1, total / (length * RATE)));
    }
    return { pcm: pcm.subarray(0, total), length };
  } finally {
    input.dispose();
  }
}

// The worker's wording assumes a page somebody can reload.
const WORDS = { session_failed: "Could not start the speech model. Try again." };

// One worker per video, ended before the save needs its memory.
async function analyze(pcm, report, wordsOnly = false) {
  const worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
  try {
    return await new Promise((resolve, reject) => {
      let started = false;
      worker.onmessage = ({ data }) => {
        started = true;
        if (data.failure) reject(plain(WORDS[data.failure.code] ?? data.failure.message, data.failure.code, data.failure.detail));
        else if (data.result) resolve(data.result);
        else if (data.message) report(data.message.fraction);
      };
      worker.onerror = event => {
        event.preventDefault?.();
        reject(started
          ? plain("The analysis stopped early. Try a shorter video.", "worker_crashed", event.message)
          : plain("Could not load the video editor. Try again.", "worker_failed", event.message));
      };
      worker.onmessageerror = () => reject(plain("Could not read the result. Try again.", "worker_failed"));
      worker.postMessage({ pcm, wordsOnly });
    });
  } finally {
    worker.terminate();
  }
}

// Resolves with the MP4 even when there was nothing to cut. To cancel, close the page.
// progress receives a rising fraction, and 1 only once the video is ready.
// `held` counts cuts left alone: unsafe for the speech, or a pause that shows something.
// analyzeOnly saves no video and resolves with { analysis }. Pass that back as `analysis`
// to skip the listening, with `cuts` as [first, last] positions in analysis.pieces.
export async function run(file, { removeFillers = true, shortenPauses = true, captions, analyzeOnly = false, analysis, cuts = [] } = {}, progress = () => {}) {
  let told = -1;
  const step = (from, to) => fraction => {
    const at = from + (to - from) * fraction;
    if (at > told) progress(told = at);
  };
  if (captions) {
    const { style, color, timings, cachedTimings } = captions;
    let words, length, analysisCached = false;
    if (timings) {
      ({ length } = await readVideoInfo(file)
        .catch(orElse("Could not read this video. Try an MP4 copy.", "decode_failed")));
      try {
        words = readWordTimes(timings, length, captions.fromVtt);
      } catch {
        throw plain("Choose ordered timed words that fit this video.", "invalid_input");
      }
    } else {
      if (cachedTimings) {
        ({ length } = await readVideoInfo(file)
          .catch(orElse("Could not read this video. Try an MP4 copy.", "decode_failed")));
        try {
          words = readWordTimes(cachedTimings, length);
          analysisCached = true;
        } catch {
          words = null;
        }
      }
      if (!words) {
        let pcm;
        ({ pcm, length } = await readSound(file, step(0, HEARD))
          .catch(orElse("Could not read this video. Try an MP4 copy.", "decode_failed")));
        words = finishCaption((await analyze(pcm, step(HEARD, ANALYZED), true)).words, pcm);
      }
    }
    if (!words.length) throw plain("No speech found. Try a video with a clear voice.", "empty_input");
    // Match the font the panel loads before painting captions.
    const face = new FontFace("InterLocal", await (await fetch("./inter.woff2")).arrayBuffer(), { weight: "100 900" });
    document.fonts.add(await face.load());
    let scenes = captions.scenes;
    if (scenes?.at(-1)?.end > length + 0.1) throw plain("The layout extends past this video.", "invalid_input");
    if (!scenes && (captions.position ?? "auto") === "auto") {
      scenes = await detectSplitScenes(file);
    }
    scenes = clampScenes(scenes, length);
    const cues = phrases(words, { ...captions, length });
    step(ANALYZED, LOOKED)(1);
    let index = 0;
    const overlay = (context, time) => {
      while (index < scenes.length && scenes[index].end <= time) index++;
      const scene = scenes[index];
      const split = scene?.start <= time && scene.layout === "split";
      paint(context, cueAt(cues, time, style), time, style, color, true, captionPosition(captions.position, split, context.canvas.width > context.canvas.height), captions);
    };
    const { blob, mp4, length: durationSec, width, height } = await exportVideo(file, [[0, length]], {
      overlay,
      onProgress: step(LOOKED, SAVED),
    }).catch(orElse("Could not save the captioned video. Try again.", "encode_failed"));
    if (!mp4) throw plain("This browser cannot save an MP4 video.", "not_supported");
    progress(1);
    return {
      blob,
      durationSec,
      width,
      height,
      wordCount: words.length,
      analysisCached,
      ...((captions.includeWords || captions.returnWords) && { words }),
    };
  }
  if (analysis) await readVideoInfo(file).catch(orElse("Could not read this video. Try an MP4 copy.", "decode_failed"));
  else {
    const { pcm, length } = await readSound(file, step(0, HEARD))
      .catch(orElse("Could not read this video. Try an MP4 copy.", "decode_failed"));
    const found = await analyze(pcm, step(HEARD, ANALYZED))
      .catch(orElse("Could not finish checking the sound. Try again.", "worker_failed"));
    if (!found.pieces.some(piece => !piece.pause)) throw plain("No speech found. Try a video with a clear voice.", "empty_input");
    // Marks pauses where the picture changes, so they stay in.
    if (shortenPauses || analyzeOnly) await protectScenes(file, found.pieces);
    analysis = { length, held: found.held ?? 0, pieces: precisePieces(found.pieces, length, pcm) };
  }
  if (analyzeOnly) {
    progress(1);
    return { analysis };
  }
  step(ANALYZED, LOOKED)(1);

  const { length, held } = analysis, edits = createEdits(analysis.pieces, length);
  const { chosenWords, ...counts } = applyEdits(edits, { removeFillers, shortenPauses, cuts });
  if (edits.empty) throw plain("There are only filler words in this video, so nothing would be left.", "empty_input");

  const { blob, mp4, length: durationSec } = await exportVideo(file, edits.kept, { onProgress: step(LOOKED, SAVED) })
    .catch(orElse("Could not save the new video. Try again.", "encode_failed"));
  if (!mp4) throw plain("This browser cannot save an MP4 video.", "not_supported");
  progress(1);
  return {
    blob, originalDurationSec: length, durationSec, removedSec: Math.max(0, length - durationSec),
    ...counts, ...(cuts.length && { chosenWords }),
    held: held + edits.pieces.filter(piece => piece.manual && !piece.cut).length,
  };
}
