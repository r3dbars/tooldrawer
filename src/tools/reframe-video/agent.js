// Reframe Video without the panel, for commands and agents. It runs in a browser
// page that shows nothing: a wide File goes in, a finished vertical MP4 (or scene
// inspection plan) comes out. The scenes, the framing and the save are the panel's
// own code.
//
// Bundled as one browser module, reframe-agent.js, beside reframe-worker.js and
// the ONNX Runtime files. Keep the panel (../reframe-video.js) and anything that
// reports from a page out of here.
import { Input, BlobSource, MP4, QTFF, MATROSKA, WEBM } from "mediabunny";
import { analyzeVideo } from "./analyze.js";
import { overridesNeedAnalysis, planForAgent, validateOverrides } from "./agent-plan.js";
import { exportReframed, openVideo } from "./media.js";
import { cameraAt, planMoves } from "./planner.js";
import { settle } from "./settle.js";

export { settle };

// Node can read the movie clock from this same bundle without Chrome,
// ffprobe, or a decoder. Older native plans could omit the entire lead,
// even when it was shorter than one frame.
export async function missesOpeningAudio(file, duration) {
  const input = new Input({ source: new BlobSource(file), formats: [MP4, QTFF, MATROSKA, WEBM] });
  try {
    if (!await input.canRead()) return false;
    const [video, audio] = await Promise.all([input.getPrimaryVideoTrack(), input.getPrimaryAudioTrack()]);
    if (!video || !audio) return false;
    const [first, sound] = await Promise.all([video.getFirstTimestamp(), audio.getFirstTimestamp()]);
    const start = Math.max(0, sound);
    if (first <= start) return false;
    // Native plans use the track header. Browser plans use packet times,
    // which can differ on variable-rate footage. Accept either full span.
    const end = await video.getDurationFromMetadata();
    const plannedEnd = start + duration + 0.000002; // ffprobe rounds both times to microseconds.
    if (end != null && plannedEnd >= end) return false;
    return plannedEnd < await video.computeDuration();
  } finally {
    input.dispose();
  }
}

const MODES = ["auto", "split", "fit"], SIZES = [undefined, 720, 1080];
// Where each step ends on the way from 0 to 1.
const OPENED = 0.01, ANALYZED = 0.7, SAVED = 0.99;

// Every error that leaves here has a message fit to show, and a `code` from
// src/telemetry/vocab.js. The browser's own wording stays in `cause`.
const plain = (message, code, cause) => Object.assign(new Error(message, { cause }), { code, plain: true });
// A code that is already known says more than the general one. Browser errors
// carry numbers there, which mean nothing here.
const orElse = (message, code) => error => {
  throw error?.plain ? error : plain(message, typeof error?.code === "string" ? error.code : code, error);
};

// What `fit` needs to know about a video: nothing but its shape and length.
const unseen = ({ width, height, length }) => ({
  width, height, length, shots: [{ id: "0", start: 0, end: length }], tracks: [],
});

const compact = ({ out, segments }) => ({
  out, segments: segments.map(({ start, end, layout, targets, why }) => ({ start, end, layout, targets, why })),
});

function analysisMatchesVideo(raw, opened) {
  if (!raw || typeof raw !== "object") return false;
  if (raw.width !== opened.width || raw.height !== opened.height) return false;
  if (!Array.isArray(raw.shots) || !Array.isArray(raw.tracks)) return false;
  const dur = raw.duration ?? raw.length ?? opened.length;
  return Number.isFinite(dur) && Math.abs(dur - opened.length) <= 0.5;
}

// To cancel, close the page. progress receives a rising fraction, and 1 only
// once the result is ready. gpu: the runtime for the graphics card is next door.
// analyzeVideo() uses it only with a real card, and goes on without one if it fails.
export async function run(file, {
  mode = "auto",
  size,
  autoSplit = true,
  analyzeOnly = false,
  overrides = [],
  analysis: precomputed,
  analysisUrl,
  analysisStrict = true,
  gpu = false,
} = {}, progress = () => {}) {
  if (!MODES.includes(mode)) throw plain("Choose auto, split or fit.", "invalid_input");
  if (!SIZES.includes(size)) throw plain("Choose a width of 720 or 1080.", "invalid_input");
  if (typeof autoSplit !== "boolean") throw plain("autoSplit must be true or false.", "invalid_input");
  if (typeof analyzeOnly !== "boolean") throw plain("analyzeOnly must be true or false.", "invalid_input");
  if (typeof gpu !== "boolean") throw plain("gpu must be true or false.", "invalid_input");
  const cleanOverrides = validateOverrides(overrides);

  let told = -1;
  const step = (from, to) => fraction => {
    const at = from + (to - from) * Math.min(1, Math.max(0, fraction));
    if (at > told) progress(told = at);
  };

  const opened = await openVideo(file, { size }).catch(orElse("Could not read this video. Try an MP4 copy.", "decode_failed"));
  opened.input.dispose();
  // Say so now, not after a download and minutes of looking.
  if (!analyzeOnly && !opened.format.mp4) {
    throw plain("This browser cannot save an MP4 video. Use Google Chrome on a Mac or Windows computer.", "not_supported");
  }
  step(0, OPENED)(1);

  const needsAnalysis = mode !== "fit" || overridesNeedAnalysis(cleanOverrides);
  const looking = step(OPENED, analyzeOnly ? SAVED : ANALYZED);
  let rawAnalysis = null;
  let freshAnalysis = false;
  let reusedAnalysis = false;

  if (!needsAnalysis) {
    rawAnalysis = unseen(opened);
  } else {
    if (precomputed != null) {
      rawAnalysis = precomputed;
      reusedAnalysis = true;
    } else if (typeof analysisUrl === "string" && analysisUrl) {
      const response = await fetch(analysisUrl, { cache: "no-store" })
        .catch(orElse("Could not read the cached analysis.", "worker_failed"));
      if (!response.ok) throw plain("Could not read the cached analysis.", "worker_failed");
      rawAnalysis = await response.json().catch(orElse("The analysis file is not valid JSON.", "invalid_input"));
      reusedAnalysis = true;
    }

    if (reusedAnalysis && !analysisMatchesVideo(rawAnalysis, opened)) {
      if (analysisStrict) {
        throw plain("This analysis file does not match the input video.", "invalid_input");
      }
      rawAnalysis = null;
      reusedAnalysis = false;
    }

    if (!rawAnalysis) {
      const workerUrl = new URL("./reframe-worker.js", import.meta.url).href;
      rawAnalysis = await analyzeVideo(file, (stage, fraction) => {
        const at = typeof stage === "object" ? stage?.fraction : fraction;
        if (Number.isFinite(at)) looking(at);
      }, undefined, { workerUrl, gpu })
        .catch(error => {
          // The models come from this computer, so silence is a hang and not a bad connection.
          const hung = error?.code === "stalled" && error.stage !== "model_fetch";
          throw hung ? plain("The analysis stopped moving. Close other apps and try again.", "worker_crashed", error) : error;
        })
        .catch(orElse("Could not finish finding the people in this video. Try again.", "worker_failed"));
      settle(rawAnalysis);
      freshAnalysis = true;
    }
  }

  // Only said when it went wrong. `speakerCheckedTo` is how far the check got, in seconds.
  const { speakerChecked, speakerCheckedTo, hasAudio } = rawAnalysis;
  const doubt = speakerChecked === false && hasAudio !== false
    ? { speakerChecked, ...(speakerCheckedTo > 0 && { speakerCheckedTo }) } : {};

  const targetW = size ?? opened.format?.width ?? (Math.min(opened.width, opened.height) >= 1000 ? 1080 : 720);
  const { plan, scenes, summary } = planForAgent(rawAnalysis, {
    mode,
    size: targetW,
    autoSplit,
    overrides: cleanOverrides,
  });

  if (analyzeOnly) {
    progress(1);
    return {
      analyzedOnly: true,
      originalWidth: opened.width,
      originalHeight: opened.height,
      durationSec: opened.length,
      shots: summary.shots,
      speakerCuts: summary.speakerCuts,
      layout: summary.layout,
      wholePictureScenes: summary.wholePictureScenes,
      ...doubt,
      scenes,
      plan: compact(plan),
      analysis: freshAnalysis ? rawAnalysis : null,
    };
  }

  const exported = await exportReframed(file, t => cameraAt(plan, t), {
    size,
    movesFn: (from, to) => planMoves(plan, from, to),
    onProgress: step(freshAnalysis ? ANALYZED : OPENED, SAVED),
  }).catch(orElse("Could not save the new video. Try again.", "encode_failed"));
  if (!exported.mp4) throw plain("This browser cannot save an MP4 video.", "not_supported");
  // Seconds where the original is too damaged to read, so its last good picture stays on
  // screen. The panel says so, and an agent has to hear it too.
  const { frozenSeconds } = exported;

  progress(1);
  return {
    blob: exported.blob,
    width: exported.width,
    height: exported.height,
    originalWidth: opened.width,
    originalHeight: opened.height,
    durationSec: exported.length,
    ...(frozenSeconds > 0 && { frozenSeconds }),
    shots: summary.shots,
    speakerCuts: summary.speakerCuts,
    layout: summary.layout,
    wholePictureScenes: summary.wholePictureScenes,
    ...doubt,
    scenes,
    plan: compact(plan),
    analysis: freshAnalysis ? rawAnalysis : null,
  };
}
