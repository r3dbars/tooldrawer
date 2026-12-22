// The page's side of the analysis: decodes the video and the sound, and sends them
// to a worker that holds the models. Each video gets a worker of its own, ended
// when the job finishes, fails or is cancelled. That frees all model memory before
// the preview and the save need it.
import { assetBase } from "../asset-base.js";
import { CROP_SPEC, FPS } from "./asd.js";
import { openVideo, readAudioPcm, readFaceCrops, readPass1 } from "./media.js";

const build = typeof __APP_BUILD__ === "undefined" ? "" : "?v=" + encodeURIComponent(__APP_BUILD__);
const LOADING = "Getting ready…", DOWNLOADING = "Downloading model…", SCENES = "Finding scenes and faces…", SPEAKERS = "Finding who is speaking…";
// Where each step ends on the way from 0 to 1.
const LOADED = 0.1, SEEN = 0.68, HEARD = 0.72, VOICED = 0.78;
// Pictures on their way to the worker. The next can be decoded while one is
// looked at, and memory stays flat.
const WAITING = 2;

// A chat panel lives on another origin, which may not start our worker file
// directly but may import it. The same small starter works on the website.
// `base` is a folder ending in "/" and `workerUrl` a whole address. Commands and
// agents name one of them, on their own page's origin.
function startWorker({ base, workerUrl }) {
  const options = { type: "module", name: "ToolDrawer video analysis" };
  if (workerUrl || base) return new Worker(workerUrl ?? new URL("reframe-worker.js", new URL(base, location.href)).href, options);
  const entry = (assetBase || location.origin) + "/edit-video-runtime/reframe-worker.js" + build;
  const url = URL.createObjectURL(new Blob(["import " + JSON.stringify(entry) + ";"], { type: "text/javascript" }));
  try {
    return new Worker(url, options);
  } finally {
    URL.revokeObjectURL(url);
  }
}

const failed = (message, fields) => Object.assign(new Error(message), fields);

// Requests to the worker, answered in order. A worker that dies fails every
// request, now and later.
function connect(worker, { onMessage, onLoad }) {
  const waiting = new Map();
  let next = 1, heard = false, dead = null;
  const end = error => {
    dead ??= error;
    for (const { reject } of waiting.values()) reject(dead);
    waiting.clear();
  };
  worker.onmessage = ({ data }) => {
    heard = true;
    if (data.load) return onLoad(data.load);
    if (data.message) return onMessage(data.message);
    const call = waiting.get(data.id);
    waiting.delete(data.id);
    if (!data.failure) return call?.resolve(data.result);
    const { message, detail, ...fields } = data.failure;
    call?.reject(failed(message, { ...fields, cause: detail }));
  };
  worker.onerror = event => {
    event.preventDefault?.();
    end(heard
      ? failed("The analysis stopped early. Close other tabs or try a shorter video.", { stage: "worker", code: "worker_crashed" })
      : failed("Could not load the video tool. Check your connection and try again.", { stage: "worker", code: "worker_failed" }));
  };
  worker.onmessageerror = () => end(failed("Could not read the result. Try again.", { stage: "worker", code: "worker_failed" }));
  return {
    end,
    call: (type, data = {}, transfer = []) => new Promise((resolve, reject) => {
      if (dead) return reject(dead);
      const id = next++;
      waiting.set(id, { resolve, reject });
      worker.postMessage({ id, type, ...data }, transfer);
    }),
  };
}

// Sends without waiting for the answer until `limit` are on their way. A failure
// surfaces at the next send, or in done().
function sendQueue(call, limit) {
  const going = new Set();
  let broken = null;
  const settle = async most => {
    while (going.size > most && !broken) await Promise.race(going);
    if (broken) throw broken.error;
  };
  return {
    send(...request) {
      const sent = call(...request).catch(error => { broken ??= { error }; }).finally(() => going.delete(sent));
      going.add(sent);
      return settle(limit - 1);
    },
    done: () => settle(0),
  };
}

// Answers where a face is at a moment, from the worker's 25 boxes a second.
export function boxReader({ first, boxes }) {
  return t => {
    const i = 4 * (Math.round(t * FPS) - first);
    return i >= 0 && i < boxes.length && !Number.isNaN(boxes[i]) ? { x: boxes[i], y: boxes[i + 1], w: boxes[i + 2], h: boxes[i + 3] } : null;
  };
}

// onProgress(label, fraction, transfer): fraction rises from 0 to 1 over the whole
// job, and transfer is { received, total } in bytes, only while downloading.
// Resolves to the Analysis that planner.js reads. When only the speaker check fails
// it still resolves, with speakerChecked false. Rejects with signal.reason on
// cancel, else an error whose message can be shown as it is.
//
// The panel passes loads: watchLoads() from loads.js to report how the models
// loaded. This file must not import it: the agent bundle carries no report code.
export async function analyzeVideo(file, onProgress = () => {}, signal, { base, workerUrl, loads } = {}) {
  signal?.throwIfAborted();
  const opened = await openVideo(file).catch(error => { loads?.close(); throw error; });
  let worker, link, cancel, told = 0, step = [0, LOADED];
  const tell = (label, fraction, transfer) => {
    if (signal?.aborted) return;
    told = Math.max(told, step[0] + (step[1] - step[0]) * Math.min(1, fraction));
    onProgress(label, told, transfer);
  };
  try {
    signal?.throwIfAborted();
    worker = startWorker({ base, workerUrl });
    let label = LOADING;
    link = connect(worker, {
      onLoad: load => loads?.note(load),
      onMessage: ({ fraction, transfer }) => tell(transfer ? DOWNLOADING : label, fraction, transfer),
    });
    cancel = () => link.end(signal.reason);
    signal?.addEventListener("abort", cancel, { once: true });
    const { video, audio, sound, width, height, fps, length, format } = opened;

    tell(label, 0);
    await link.call("init", {
      video: { width, height, duration: length, fps, hasAudio: !!audio, hasSound: !!sound, out: { w: format.width, h: format.height } },
    });

    // Pass 1: every scene, face and body.
    step = [LOADED, SEEN];
    const pictures = sendQueue(link.call, WAITING);
    let looks = 0;
    await readPass1(video, {
      width, height, length, signal,
      onSceneBatch: (rgba, times, count) => pictures.send("sceneBatch", { rgba, times: times.slice(0, count) }, [rgba.buffer]),
      onDetectFrame: (rgba, w, h, t) => pictures.send("detectFrame", { rgba, width: w, height: h, t, runDfine: looks++ % 2 === 0 }, [rgba.buffer]),
      onProgress: fraction => tell(SCENES, fraction),
    });
    await pictures.done();
    loads?.seen();
    const { analysis, multiFaceRanges, trackBoxesByShot } = await link.call("finishPass1");
    if (!multiFaceRanges.length || !audio) return analysis;

    // Pass 2: who speaks, only where two faces share the picture.
    try {
      label = SPEAKERS;
      step = [SEEN, HEARD];
      const heard = await readAudioPcm(audio, length, signal, fraction => tell(SPEAKERS, fraction)), pcm = heard?.pcm ?? heard;
      if (!pcm) return { ...analysis, hasAudio: false, hasSound: false };
      step = [HEARD, VOICED];
      await link.call("initAsd", { pcm }, [pcm.buffer]);
      step = [VOICED, 1];
      const ranges = multiFaceRanges.map(range => ({
        ...range, tracks: range.tracks.map(({ trackId }) => ({ trackId, boxAt: boxReader(trackBoxesByShot[range.shotId][trackId]) })),
      }));
      const windows = sendQueue(link.call, 1);
      await readFaceCrops(video, ranges, {
        width, height, cropSpec: CROP_SPEC, signal,
        onWindow: ({ shotId, startFrame, frames, trackCrops }) => windows.send("asdWindow", { shotId, startFrame, frames, trackCrops },
          trackCrops.flatMap(({ crops, present }) => [crops.buffer, present.buffer])),
        onProgress: fraction => tell(SPEAKERS, fraction),
      });
      await windows.done();
      return await link.call("finalize");
    } catch (error) {
      signal?.throwIfAborted();
      // The faces and scenes are still good. The panel says the speaker is unknown.
      loads?.skipped(error);
      return analysis;
    }
  } catch (error) {
    signal?.throwIfAborted();
    if (error?.stage) loads?.fail(error);
    throw error;
  } finally {
    signal?.removeEventListener("abort", cancel);
    worker?.terminate();
    loads?.close();
    opened.input.dispose();
  }
}
