// Reframe Video without the panel, for commands and agents. It runs in a browser
// page that shows nothing: a wide File goes in, a finished vertical MP4 comes
// out. The scenes, the framing and the save are the panel's own code.
//
// Bundled as one browser module, reframe-agent.js, beside reframe-worker.js and
// the ONNX Runtime files. Keep the panel (../reframe-video.js) and anything that
// reports from a page out of here.
import { analyzeVideo } from "./analyze.js";
import { exportReframed, openVideo } from "./media.js";
import { cameraAt, planMoves, planVideo, summarizePlan } from "./planner.js";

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

// To cancel, close the page. progress receives a rising fraction, and 1 only
// once the video is ready.
export async function run(file, { mode = "auto", size } = {}, progress = () => {}) {
  if (!MODES.includes(mode)) throw plain("Choose auto, split or fit.", "invalid_input");
  if (!SIZES.includes(size)) throw plain("Choose a width of 720 or 1080.", "invalid_input");
  let told = -1;
  const step = (from, to) => fraction => {
    const at = from + (to - from) * Math.min(1, Math.max(0, fraction));
    if (at > told) progress(told = at);
  };

  const opened = await openVideo(file, { size }).catch(orElse("Could not read this video. Try an MP4 copy.", "decode_failed"));
  opened.input.dispose();
  // Say so now, not after a download and minutes of looking.
  if (!opened.format.mp4) throw plain("This browser cannot save an MP4 video. Use Google Chrome on a Mac or Windows computer.", "not_supported");
  step(0, OPENED)(1);

  const fit = mode === "fit", looking = step(OPENED, ANALYZED);
  const analysis = fit ? unseen(opened) : await analyzeVideo(file, (stage, fraction) => {
    const at = typeof stage === "object" ? stage?.fraction : fraction;
    if (Number.isFinite(at)) looking(at);
  }, undefined, { workerUrl: new URL("./reframe-worker.js", import.meta.url).href })
    .catch(orElse("Could not finish finding the people in this video. Try again.", "worker_failed"));

  const plan = planVideo(analysis, { v: 1, mode, autoSplit: mode === "auto", overrides: [] });
  const exported = await exportReframed(file, t => cameraAt(plan, t), {
    size, movesFn: (from, to) => planMoves(plan, from, to), onProgress: step(fit ? OPENED : ANALYZED, SAVED),
  }).catch(orElse("Could not save the new video. Try again.", "encode_failed"));
  if (!exported.mp4) throw plain("This browser cannot save an MP4 video.", "not_supported");

  // Nobody looked for scenes in `fit`, so the whole video counts as one, shown whole.
  const summary = fit ? { shots: 1, speakerCuts: 0, layout: "fit", wholePictureScenes: 1 } : summarizePlan(plan);
  progress(1);
  return {
    blob: exported.blob, width: exported.width, height: exported.height,
    originalWidth: opened.width, originalHeight: opened.height, durationSec: exported.length,
    shots: summary.shots, speakerCuts: summary.speakerCuts, layout: summary.layout, wholePictureScenes: summary.wholePictureScenes,
    plan: compact(plan),
  };
}
