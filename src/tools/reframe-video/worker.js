// The Reframe Video analysis worker, bundled to /edit-video-runtime/reframe-worker.js
// beside the ONNX Runtime files it loads. The page decodes the video and sends
// pictures and sound. This finds the shots, the people and who speaks. It does one
// video: the page ends it afterwards.
//
// Requests are { id, type, ... } and are answered in order with { id, result } or
// { id, failure }. In between come { message } for progress and { load } for reports.
import { describeFailure } from "../edit-video/failure.js";
import { threadCount } from "../edit-video/precise.js";
import { createSpeakerModel, FPS, runSileroVad, soundFeatures } from "./asd.js";
import { fetchReframeAsset } from "./assets.js";
import { createFaceDetector, createPersonObjectDetector, iou, nms } from "./detectors.js";
import { createScreenFinder } from "./screen.js";
import { createShotDetector } from "./shots.js";
import { trackShots } from "./tracker.js";

const SESSION = { executionProviders: ["wasm"], logSeverityLevel: 3 };
// Download sizes, only so the loading bar moves at an even pace. The pinned sizes
// and hashes live with the downloads in assets.js.
const PICTURE_FILES = { "leanscene-features.onnx": 279293, "leanscene-head.onnx": 1308625, "yunet.onnx": 229738, "dfine-nano.onnx": 15434994 };
const SOUND_FILES = { "lr-asd": 3426337, "silero.onnx": 2204103 };
// Every video needs all three picture models. D-FINE is most of the download, so its
// load has every step. The others report when they start and when they are ready.
const MAIN = "dfine";
const modelOf = path => path.startsWith("leanscene") ? "leanscene" : path.startsWith("dfine") ? "dfine" : path.replace(".onnx", "");
// A cut changes this much of the average picture. A face that was there counts as
// turned away for this many seconds before the search for its body slows down.
const JUMP = 8, TURNED = 4, MATCH = 0.2, DOUBLE = 0.7;

// Say which step failed, and with which model, so the page can word and report it.
const at = (stage, work, model) => work.catch(error => {
  const tagged = error && typeof error === "object" ? error : new Error(String(error));
  try {
    tagged.stage ??= stage;
    if (model) tagged.model ??= model;
  } catch {}
  throw tagged;
});

// Each extra thread starts from the runtime's script again. From a blob it needs no
// second request and takes on the page's isolation.
async function startRuntime(base) {
  const ort = await import(base + "ort.wasm.min.mjs"), numThreads = threadCount();
  let mjs = base + "ort-wasm-simd-threaded.mjs";
  if (numThreads > 1) {
    const response = await fetch(mjs);
    if (!response.ok) throw Object.assign(new Error("Runtime download failed"), { status: response.status });
    mjs = URL.createObjectURL(new Blob([await response.text()], { type: "text/javascript" }));
  }
  Object.assign(ort.env.wasm, { numThreads, wasmPaths: { mjs, wasm: base + "ort-wasm-simd-threaded.wasm" } });
  return ort;
}

// Colours of a box in 16 steps a channel, to tell two people apart.
export function lookOf(rgba, width, height, box) {
  const out = new Float32Array(48), x1 = Math.min(width, box.x + box.w), y1 = Math.min(height, box.y + box.h);
  let n = 0;
  for (let y = Math.max(0, Math.floor(box.y)); y < y1; y += 2) for (let x = Math.max(0, Math.floor(box.x)); x < x1; x += 2, n++) {
    const p = (y * width + x) * 4;
    for (let c = 0; c < 3; c++) out[c * 16 + (rgba[p + c] >> 4)]++;
  }
  return out.map(v => v / (3 * (n || 1)));
}

// True while a face seen at least twice has gone missing.
export function createFaceWatch() {
  let known = [];
  return (t, faces, cut) => {
    if (cut) known = [];
    const free = new Set(faces);
    for (const k of known) {
      let best = null, most = MATCH;
      // A walking face can clear its old box between two looks. Near and alike in size is the same face.
      for (const f of free) {
        const far = Math.hypot(f.box.x + f.box.w / 2 - k.box.x - k.box.w / 2, f.box.y + f.box.h / 2 - k.box.y - k.box.h / 2) / Math.max(k.box.h, f.box.h, 1);
        const same = Math.max(iou(k.box, f.box), k.box.h > 0 && f.box.h > 0 && far < 1.3 && Math.abs(Math.log(f.box.h / k.box.h)) < 0.4 ? 0.21 + 0.01 * (1.3 - far) : 0);
        if (same > most) { most = same; best = f; }
      }
      if (!best) continue;
      free.delete(best);
      Object.assign(k, { box: best.box, t, hits: k.hits + 1 });
    }
    for (const f of free) known.push({ box: f.box, t, hits: 1 });
    known = known.filter(k => k.t === t || k.hits > 1 && t - k.t <= TURNED);
    return known.some(k => k.t !== t);
  };
}

// The job itself. `runtime` resolves to ONNX Runtime Web, `fetchAsset` to a pinned
// file's bytes, and `post` receives { message } and { load }.
export function createAnalysis({ runtime, fetchAsset, post }) {
  const { signal } = new AbortController(); // Cancelling ends the worker instead.
  const watch = createFaceWatch(), screens = createScreenFinder(), samples = [], missed = new Set(), scored = new Map();
  let ort, info, shots, faces, things, sound, analysis, speaker, features, loading = true;
  const note = load => post({ load });

  function loader(sizes) {
    const total = Object.values(sizes).reduce((a, b) => a + b), received = new Map();
    let shown = -1, downloading = false;
    const report = () => {
      let sum = 0;
      for (const [path, share] of received) sum += share * sizes[path];
      if (!loading || sum <= shown || sum < total && sum - shown < total / 200) return;
      shown = sum;
      post({ message: { type: "progress", fraction: sum / total, ...(downloading && { transfer: { received: Math.round(sum), total } }) } });
    };
    // Pass on the fixed fields only: the browser's own message stays here.
    const noted = (model, { kind, stage, err } = {}) => {
      if (kind === "error") return note({ model, warning: stage, name: err?.name, code: err?.code });
      if (stage !== "cache_miss") return;
      downloading = true;
      if (!missed.has(model) && model === MAIN) note({ model, stage });
      missed.add(model);
    };
    return path => at("model_fetch", fetchAsset(path, signal, share => { received.set(path, share); report(); }, told => noted(modelOf(path), told)).then(bytes => {
      received.set(path, 1);
      report();
      return bytes;
    }), modelOf(path));
  }
  // Starts one model and reports how that went.
  async function start(model, create) {
    const began = performance.now();
    note({ model, stage: "start" });
    const made = await at("model_session", create(), model);
    if (model === MAIN) note({ model, stage: "session_created", ms: performance.now() - began });
    note({ model, stage: "ready", cache: !missed.has(model) });
    return made;
  }

  const steps = {
    // video: { width, height, duration, fps, hasAudio, hasSound, out }
    async init({ video }) {
      info = video;
      const load = loader({ ...PICTURE_FILES, ...(video.hasAudio && SOUND_FILES) }), files = {};
      note({ model: MAIN, stage: "fetch_start" });
      // Without these the job still finds everyone, so nothing waits for them until
      // initAsd, which also reports what went wrong.
      sound = video.hasAudio && Promise.all(Object.keys(SOUND_FILES).map(load));
      if (sound) sound.catch(() => {});
      await Promise.all([
        at("model_fetch", runtime(), MAIN).then(lib => { ort = lib; }),
        ...Object.keys(PICTURE_FILES).map(async path => { files[path] = await load(path); }),
      ]);
      loading = false;
      if (!missed.has(MAIN)) note({ model: MAIN, stage: "cache_hit" });
      note({ model: MAIN, stage: "fetch_done" });
      shots = await start("leanscene", () => createShotDetector(ort, files["leanscene-features.onnx"], files["leanscene-head.onnx"], SESSION));
      faces = await start("yunet", () => createFaceDetector(ort, files["yunet.onnx"], SESSION));
      things = await start("dfine", () => createPersonObjectDetector(ort, files["dfine-nano.onnx"], SESSION));
    },

    // rgba: 100x100 pictures side by side, one for each time.
    async sceneBatch({ rgba, times }) {
      await at("model_infer", shots.push(rgba, times), "leanscene");
    },

    // rgba: the whole picture, stretched to width x height. People and things are
    // looked for when the page asks, after a cut, and while a known face is hidden,
    // so that its body keeps its place.
    async detectFrame({ rgba, width, height, t, runDfine }) {
      const cut = screens.push(rgba, width, height, t) > JUMP || !samples.length;
      const found = await at("model_infer", faces.detect(rgba, width, height, info), "yunet");
      const looked = watch(t, found, cut) || runDfine || cut;
      const all = looked ? await at("model_infer", things.detect(rgba, width, height, info), "dfine") : [];
      const look = ({ x, y, w, h }) => {
        const sx = width / info.width, sy = height / info.height;
        return lookOf(rgba, width, height, { x: x * sx, y: y * sy, w: w * sx, h: h * sy });
      };
      samples.push({
        t, looked, faces: found.map(({ box, score, eyes }) => ({ box, score, eyes, look: look(box) })),
        bodies: nms(all.filter(d => d.isPerson), DOUBLE).map(({ box, score }) => ({ box, score, look: look(box) })),
        objects: all.filter(d => !d.isPerson).map(({ box, score, classId }) => ({ box, score, classId })),
      });
    },

    // Resolves to the analysis without speaker scores, the shots where two or more
    // faces share the picture, and the boxes to crop those faces from.
    async finishPass1() {
      const cuts = await at("model_infer", shots.finish(info.duration), "leanscene");
      // The speaker models need this memory.
      await Promise.all([shots, faces, things].map(model => model.release()));
      shots = faces = things = null;
      const { tracks, ranges, boxes } = trackShots(samples, cuts, info);
      samples.length = 0;
      for (const shot of cuts) {
        const content = screens.content(shot, tracks, info);
        if (content) shot.content = content;
      }
      const { width, height, duration, fps, hasAudio, hasSound, out } = info;
      analysis = {
        width, height, duration, fps, hasAudio, hasSound, speakerChecked: hasAudio && !ranges.length, out,
        shots: cuts, tracks, audio: { hop: 1 / FPS, vad: [], rms: [] },
      };
      return { analysis, multiFaceRanges: ranges, trackBoxesByShot: boxes };
    },

    // pcm: the whole soundtrack, mono 16 kHz, 16-bit.
    async initAsd({ pcm }) {
      const [graphs, silero] = await sound;
      sound = null;
      const heard = fraction => post({ message: { type: "progress", fraction } });
      const listener = await start("silero", () => ort.InferenceSession.create(silero, SESSION));
      analysis.audio = await at("model_infer", runSileroVad(ort, listener, pcm, heard), "silero");
      speaker = await start("lr-asd", () => createSpeakerModel(ort, graphs, SESSION));
      features = soundFeatures(pcm, info.duration);
      for (const { id, frames } of analysis.tracks) scored.set(id, new Map(frames.map(f => [Math.round(f.t * FPS), f])));
    },

    // Up to 20 s of one shot. See readFaceCrops() in media.js.
    async asdWindow({ startFrame, trackCrops }) {
      for (const crops of trackCrops) {
        const scores = await at("model_infer", speaker.scoreWindow(features, crops, startFrame), "lr-asd"), frames = scored.get(crops.trackId);
        scores.forEach((score, i) => {
          const frame = frames?.get(startFrame + i);
          if (frame?.faceBox && !Number.isNaN(score)) frame.asdScore = score;
        });
      }
    },

    async finalize() {
      if (speaker) {
        await speaker.release();
        speaker = features = null;
        scored.clear();
        analysis.speakerChecked = true;
      }
      return analysis;
    },
  };
  return ({ type, ...data }) => steps[type](data);
}

// Fixed fields for our reports and words a person can act on.
export const describe = error => describeFailure(error, "the video models", "checking the video");

if (typeof WorkerGlobalScope !== "undefined" && globalThis instanceof WorkerGlobalScope) {
  const base = new URL("./", import.meta.url).href;
  const run = createAnalysis({ runtime: () => startRuntime(base), fetchAsset: fetchReframeAsset, post: message => self.postMessage(message) });
  let last = Promise.resolve();
  self.onmessage = ({ data: { id, ...request } }) => {
    last = last.then(async () => {
      try {
        self.postMessage({ id, result: await run(request) });
      } catch (error) {
        self.postMessage({ id, failure: describe(error) });
      }
    });
  };
}
