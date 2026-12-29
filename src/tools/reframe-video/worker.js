// The Reframe Video analysis worker, bundled to /edit-video-runtime/reframe-worker.js
// beside the ONNX Runtime files it loads. The page decodes the video and sends
// pictures and sound. This finds the shots, the people and who speaks. It does one
// video: the page ends it afterwards.
//
// Requests are { id, type, ... } and are answered in order with { id, result } or
// { id, failure }. In between come { message } for progress, { load } for reports and
// { beat: true }, which only says that a long step is still going.
//
// One worker can do it all. With two, the second gets role "helper" and both get one
// end of a MessageChannel:
//
//   page -- pictures --> main     LeanScene, YuNet, deciding when to search, tracking
//                          |      the port: at most AHEAD pictures on their way
//                          v
//   page -- sound -----> helper   D-FINE, Silero, then LR-ASD
//
// Only the helper uses the graphics card then. Without a helper, the main worker does.
// Both load the same build of the runtime, so it downloads once.
// The page keeps the only copy of the tracks, and writes the scores into it.
import { describeFailure } from "../edit-video/failure.js";
import { threadCount } from "../edit-video/precise.js";
import { libraryName } from "../video-libraries.js";
import { createCard, findCard } from "./accelerate.js";
import { createSpeakerModel, FPS, runSileroVad, soundFeatures, speechSpans } from "./asd.js";
import { fetchReframeAsset } from "./assets.js";
import { createFaceDetector, createPersonObjectDetector, iou, nms } from "./detectors.js";
import { createBarFinder } from "./bars.js";
import { createScreenFinder } from "./screen.js";
import { createShotDetector, likeness } from "./shots.js";
import { trackShots } from "./tracker.js";

const SESSION = { executionProviders: ["wasm"], logSeverityLevel: 3 };
// Download sizes, only so the loading bar moves at an even pace. The pinned sizes
// and hashes live with the downloads in assets.js.
const PICTURE_FILES = { "leanscene-features.onnx": 279293, "leanscene-head.onnx": 1308625, "yunet.onnx": 229738, "dfine-nano.onnx": 15434994 };
const SOUND_FILES = { "lr-asd": 3426337, "silero.onnx": 2204103 };
const modelOf = path => path.startsWith("leanscene") ? "leanscene" : path.startsWith("dfine") ? "dfine" : path.replace(".onnx", "");
// A cut changes this much of the average picture, and also its pattern. A face that
// was there counts as turned away for this many seconds before the search for its
// body slows down.
const JUMP = 8, ALIKE = 0.9, TURNED = 4, MATCH = 0.2, DOUBLE = 0.7;
// On the processor: searches a shot starts with, then the seconds between them.
const OPENING = 2, CALM = 3;
// Somebody without a face in view: how sure, how large a head is in a body, and how
// large that head must be beside the tallest face.
const SURE = 0.5, HEAD = 0.16, NOTABLE = 0.5;
// Searches the helper may have waiting. Each holds one small picture.
const AHEAD = 3;
// Pictures whose faces are known while it is still open whether to search them. That
// is about 11 MB.
const BEHIND = 12;

// Say which step failed, and with which model, so the page can word and report it.
const at = (stage, work, model) => work.catch(error => {
  const tagged = error && typeof error === "object" ? error : new Error(String(error));
  try {
    tagged.stage ??= stage;
    if (model) tagged.model ??= model;
  } catch {}
  throw tagged;
});

// Two threads at most on a phone or tablet (`small`). Only the page knows: seen from a
// worker, an iPad is a Mac with room for four.
export const threadsFor = (small, isolated, n) => Math.min(small ? 2 : Infinity, threadCount(isolated, n));

// Each extra thread starts from the runtime's script again. From a blob it needs no
// second request and takes on the page's isolation.
//
// `card` picks the build that can use a graphics card, 17.9 MB. It also runs the
// processor models, with the same numbers and speed. So on a computer with a card both
// workers load that one, and the browser has one download, not two. Everyone else gets
// the plain build, 14.8 MB. ort.webgpu.min.mjs normally asks for a larger file that is
// over Cloudflare's limit for one asset. The addresses here give it the JSPI build
// instead, which canPause() has checked for.
async function startRuntime(base, card, small) {
  const ort = await import(base + libraryName(card ? "ort.webgpu.min.mjs" : "ort.wasm.min.mjs")), numThreads = threadsFor(small);
  const file = base + "ort-wasm-simd-threaded" + (card ? ".jspi" : "");
  let mjs = libraryName(file + ".mjs");
  if (numThreads > 1) {
    const response = await fetch(mjs);
    if (!response.ok) throw Object.assign(new Error("Runtime download failed"), { status: response.status });
    mjs = URL.createObjectURL(new Blob([await response.text()], { type: "text/javascript" }));
  }
  Object.assign(ort.env.wasm, { numThreads, wasmPaths: { mjs, wasm: libraryName(file + ".wasm") } });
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

// The picture as 16 by 9 gray cells. Moving the camera keeps their pattern. A cut
// does not.
export function patternOf(rgba, width, height) {
  const cells = new Float32Array(144), tall = height / 9, wide = width / 16;
  for (let cell = 0; cell < 144; cell++) {
    const left = cell % 16 * wide, top = (cell >> 4) * tall;
    let sum = 0;
    for (let y = top; y < top + tall; y += 2) for (let x = left, p = (y * width + left) * 4, q = p + width * 4; x < left + wide; x += 2, p += 8, q += 8) {
      sum += (77 * (rgba[p] + rgba[p + 4] + rgba[q] + rgba[q + 4]) + 150 * (rgba[p + 1] + rgba[p + 5] + rgba[q + 1] + rgba[q + 5]) + 29 * (rgba[p + 2] + rgba[p + 6] + rgba[q + 2] + rgba[q + 6])) >> 10;
    }
    cells[cell] = sum / (wide * tall / 4);
  }
  return cells;
}

// Somebody whose face is not in view, and who is not tiny beside those who are.
export function someoneFaceless(bodies, faces) {
  const tallest = Math.max(0, ...faces.map(f => f.box.h));
  return bodies.some(({ box: b, score }) => score >= SURE && b.h * HEAD >= NOTABLE * tallest && !faces.some(({ box: f }) => {
    const x = f.x + f.w / 2, y = f.y + f.h / 2;
    return x > b.x && x < b.x + b.w && y > b.y - 0.1 * b.h && y < b.y + 0.6 * b.h;
  }));
}

// Decides when to run the slow search for bodies and things. A face in plain view
// needs no body, because the framing follows the face. So a processor searches when
// a shot opens, while a known face is hidden, when somebody without a visible face
// may be the subject, and now and then in case someone walked in. A graphics card
// (`sparse` false) keeps up with every second picture, so it leaves nothing out.
export function createLookPlan({ sparse = true } = {}) {
  const watch = createFaceWatch();
  let index = -1, last = -Infinity, searched = 0;
  return {
    // jump: how much gray changed since the last picture. alike: likeness() of the
    // two patterns. True means search now. Null means only if the last search found
    // someoneFaceless(), so that its answer is waited for only when it matters.
    next(t, faces, jump, alike) {
      index++;
      const beat = index % 2 === 0;
      if (!sparse) {
        const cut = !index || jump > JUMP;
        return watch(t, faces, cut) || beat || cut;
      }
      const cut = !index || jump > JUMP && alike < ALIKE, missing = watch(t, faces, cut);
      if (cut) searched = 0;
      // Every second picture, or each one while the picture moves: a body that is the
      // subject must not be lost between two looks.
      const often = beat || jump > JUMP;
      if (cut || missing || searched < OPENING && beat || !faces.length && often || t - last >= CALM - 1e-6) return true;
      return often && searched ? null : false;
    },
    went(t) { last = t; searched++; },
  };
}

// The helper's port, seen from the main worker.
function reach(port) {
  const waiting = [], going = new Set();
  let tell;
  const backend = new Promise(resolve => { tell = resolve; });
  port.onmessage = ({ data }) => {
    if (data.backend) return tell(data.backend);
    const { resolve, reject } = waiting.shift();
    if (data.failure) reject(Object.assign(new Error(data.failure.message), data.failure));
    else resolve(data.result);
  };
  return {
    backend, // "webgpu" or "wasm", once the helper is ready.
    // Resolves when the picture is on its way, to { answer }, a promise of its own.
    async search(picture) {
      while (going.size >= AHEAD) await Promise.race(going);
      const answer = new Promise((resolve, reject) => { waiting.push({ resolve, reject }); });
      const mark = answer.catch(() => {}).then(() => going.delete(mark));
      going.add(mark);
      port.postMessage({ type: "search", ...picture }, [picture.rgba.buffer]);
      return { answer };
    },
    close: () => port.close(),
  };
}

// The job itself. runtime(card, small) resolves to ONNX Runtime Web, `fetchAsset` to a
// pinned file's bytes, and `post` receives { message }, { load } and { beat }. hasCard()
// says whether there is a real graphics card to try, and is only asked if the page
// allows one.
export function createAnalysis({ runtime, fetchAsset, post, hasCard = findCard }) {
  const { signal } = new AbortController(); // Cancelling ends the worker instead.
  const screens = createScreenFinder(), bars = createBarFinder(), samples = [], answers = [], undecided = new Set(), missed = new Set();
  let ort, card, info, shots, faces, things, load, sound, speaker, features, helper, plan, pattern, latest, unready;
  let loading = true, tight = false, decided = Promise.resolve(), turn = Promise.resolve();
  const note = message => post({ load: message });
  const runsOn = model => card?.on && ["dfine", "lr-asd"].includes(model) ? "webgpu" : "wasm";
  // One use of the runtime at a time: two at once can stop it. The helper hears from
  // the page and from its partner.
  const inOrder = work => (turn = turn.catch(() => {}).then(work));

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
      if (!downloading) {
        // Say so now. The first bytes can take a while.
        downloading = true;
        shown = -1;
        report();
      }
      if (!missed.has(model)) note({ model, stage });
      missed.add(model);
    };
    return path => at("model_fetch", fetchAsset(path, signal, share => { received.set(path, share); report(); }, told => noted(modelOf(path), told)).then(bytes => {
      received.set(path, 1);
      report();
      return bytes;
    }), modelOf(path));
  }
  // The speaker check's files. Without them the job still finds everyone, so nothing
  // waits for them until the sound is read, which also reports what went wrong.
  const soundFiles = () => {
    sound ??= Promise.all(Object.keys(SOUND_FILES).map(load));
    sound.catch(() => {});
    return sound;
  };
  // Starts one model and reports how that went, and where it runs.
  async function start(model, create) {
    const began = performance.now(), made = await at("model_session", create(), model), backend = runsOn(model);
    if (!missed.has(model)) note({ model, stage: "cache_hit", backend });
    note({ model, stage: "session_created", ms: performance.now() - began, backend });
    note({ model, stage: "ready", cache: !missed.has(model), backend });
    return made;
  }
  // A model left the graphics card. The job goes on, so this is only for reports.
  const leftCard = (model, error) => note({
    model: model === "front" ? "lr-asd" : model, warning: "gpu", name: error?.name, code: /^webgpu_/.test(error?.code) ? error.code : "webgpu_unavailable", backend: "wasm",
  });

  const colours = ({ rgba, width, height }, { x, y, w, h }) => {
    const sx = width / info.width, sy = height / info.height;
    return lookOf(rgba, width, height, { x: x * sx, y: y * sy, w: w * sx, h: h * sy });
  };
  // Bodies and things in one picture.
  async function search(picture) {
    const all = await at("model_infer", things.detect(picture.rgba, picture.width, picture.height, info), "dfine");
    return {
      bodies: nms(all.filter(d => d.isPerson), DOUBLE).map(({ box, score }) => ({ box, score, look: colours(picture, box) })),
      objects: all.filter(d => !d.isPerson).map(({ box, score, classId }) => ({ box, score, classId })),
    };
  }
  // Searches a picture if the plan says so. Always asked in the order of the video, so
  // the answer does not depend on who is faster. The plan is fixed at the start: a
  // card that fails later gives the same analysis, only slower.
  async function choose(picture, sample, found, jump, alike) {
    plan ??= createLookPlan({ sparse: (helper ? await helper.backend : runsOn("dfine")) !== "webgpu" });
    let go = plan.next(sample.t, found, jump, alike);
    if (go === null) go = someoneFaceless((await latest.answer).bodies, latest.faces);
    if (!go) return;
    plan.went(sample.t);
    sample.looked = true;
    const { answer } = helper ? await helper.search(picture) : { answer: search(picture) };
    latest = { faces: found, answer: answer.then(result => Object.assign(sample, result)) };
    if (!helper) return void await latest.answer;
    // A failure surfaces in finishPass1, or sooner if the answer is needed before.
    latest.answer.catch(() => {});
    answers.push(latest.answer);
  }

  // Where anyone speaks, and the speaker model's files.
  async function hear(pcm, others) {
    const [graphs, silero] = await soundFiles();
    const heard = fraction => post({ message: { type: "progress", fraction } });
    const audio = await at("model_infer", runSileroVad(ort, silero, pcm, SESSION, heard, others, create => start("silero", create)), "silero");
    sound = null;
    return { audio, graphs };
  }
  const speakerModel = graphs => createSpeakerModel(ort, graphs, SESSION, card?.on ? { reader: card.runtimeFor("front") } : { small: tight });

  const steps = {
    // video: { width, height, duration, fps, hasAudio, hasSound, out }
    // gpu: whether the page allows the graphics card. Only `true` does, and then a
    // real one still has to be found here and pass its check.
    // small: the page's word for a phone or tablet: fewer threads, shorter pieces.
    // port, role: see the top. Resolves to { backend } of the heavy models here.
    async init({ video, port, role, gpu = false, small = false }) {
      info = video;
      tight = small;
      const helping = role === "helper", searches = helping || !port, files = {};
      const wanted = Object.fromEntries(Object.entries(PICTURE_FILES).filter(([path]) => modelOf(path) === "dfine" ? searches : !helping));
      const hears = video.hasAudio && searches, first = searches ? "dfine" : "leanscene";
      load = loader({ ...wanted, ...(hears && SOUND_FILES) });
      // Only the worker that runs a model reports on it.
      if (searches) note({ model: "dfine", stage: "fetch_start" });
      if (hears) soundFiles();
      // `forCard`: the runtime here is the build for the graphics card. A main worker
      // with a helper takes it only to share the download, and leaves the card alone.
      let forCard = false;
      const plain = error => { forCard = false; if (searches && (!card || card.on)) leftCard("dfine", error); };
      const library = async () => {
        forCard = gpu === true && !small && await hasCard();
        if (forCard) try { return await runtime(true, small); } catch (error) { plain(error); }
        return runtime(false, small);
      };
      [ort] = await Promise.all([at("model_fetch", library(), first), ...Object.keys(wanted).map(async path => { files[path] = await load(path); })]);
      loading = false;
      if (searches) note({ model: "dfine", stage: "fetch_done" });
      const open = async () => {
        card = forCard && searches ? createCard(ort, leftCard) : null;
        if (!helping) {
          shots = await start("leanscene", () => createShotDetector(ort, files["leanscene-features.onnx"], files["leanscene-head.onnx"], SESSION));
          faces = await start("yunet", () => createFaceDetector(ort, files["yunet.onnx"], SESSION));
        }
        if (searches) things = await start("dfine", () => createPersonObjectDetector(card?.runtimeFor("dfine") ?? ort, files["dfine-nano.onnx"], SESSION));
      };
      try {
        await open();
      } catch (error) {
        if (!forCard) throw error;
        // This build could not start, or the card hung it. Take the plain one, which
        // shares nothing with it, and never touch the old one again, not even to clean up.
        plain(error);
        ort = await at("model_fetch", runtime(false, small), first);
        await open();
      }
      if (helping) {
        port.onmessage = async ({ data }) => {
          try {
            port.postMessage({ result: await inOrder(() => search(data)) });
          } catch (error) {
            port.postMessage({ failure: describe(error) });
          }
        };
        port.postMessage({ backend: runsOn("dfine") });
      } else if (port) helper = reach(port);
      return { backend: runsOn("dfine") };
    },

    // rgba: 100x100 pictures side by side, one for each time.
    async sceneBatch({ rgba, times }) {
      await at("model_infer", shots.push(rgba, times), "leanscene");
    },

    // rgba: the whole picture, stretched to width x height. createLookPlan() says when
    // people and things are looked for too. Resolves to { faces }, how many there are.
    async detectFrame({ rgba, width, height, t }) {
      const picture = { rgba, width, height }, jump = screens.push(rgba, width, height, t), now = patternOf(rgba, width, height);
      bars.push(rgba, width, height);
      const alike = pattern ? likeness(pattern, now) : 0;
      pattern = now;
      const found = await at("model_infer", faces.detect(rgba, width, height, info), "yunet");
      const sample = { t, looked: false, faces: found.map(({ box, score, eyes }) => ({ box, score, eyes, look: colours(picture, box) })), bodies: [], objects: [] };
      samples.push(sample);
      const done = decided = decided.then(() => choose(picture, sample, found, jump, alike)), mark = done.catch(() => {}).then(() => undecided.delete(mark));
      undecided.add(mark);
      // With a helper, go on to the faces in the next pictures meanwhile.
      if (helper) while (undecided.size >= BEHIND) await Promise.race(undecided);
      else await done;
      return { faces: found.length };
    },

    // Resolves to the analysis without speaker scores, the shots where two or more
    // faces share the picture, and the boxes to crop those faces from.
    async finishPass1() {
      await decided;
      await Promise.all(answers.splice(0));
      helper?.close();
      const cuts = await at("model_infer", shots.finish(info.duration), "leanscene");
      // The speaker models need this memory.
      await Promise.all([shots, faces, things].map(model => model?.release()));
      shots = faces = things = latest = null;
      const { tracks, ranges, boxes } = trackShots(samples, cuts, info);
      samples.length = 0;
      for (const shot of cuts) {
        const content = screens.content(shot, tracks, info);
        if (content) shot.content = content;
      }
      const { width, height, duration, fps, hasAudio, hasSound, out } = info, active = bars.active(info);
      return {
        analysis: {
          width, height, duration, fps, hasAudio, hasSound, speakerChecked: hasAudio && !ranges.length, out,
          ...active && { active }, shots: cuts, tracks, audio: { hop: 1 / FPS, vad: [] },
        },
        multiFaceRanges: ranges, trackBoxesByShot: boxes,
      };
    },

    // pcm: the whole soundtrack, mono 16 kHz, 16-bit. `audio` and `graphs` come from a
    // helper that has listened already. Resolves to { audio, spoken }: the voices, and
    // the parts of `ranges` where anyone speaks. Only those need scoring.
    async initAsd({ pcm, audio, graphs, ranges = [] }) {
      const made = audio && graphs ? { audio, graphs } : await hear(pcm);
      // Waits for the first face. There is none if nobody speaks, or if a helper with
      // the graphics card gets them all.
      unready = async () => {
        unready = null;
        speaker = await start("lr-asd", () => speakerModel(made.graphs));
        features = soundFeatures(pcm, info.duration);
      };
      return { audio: made.audio, spoken: ranges.flatMap(range => speechSpans(made.audio.vad, range.start, range.end).map(span => ({ ...range, ...span }))) };
    },

    // For the helper: hears the voices during the first pass, between two searches.
    async listen({ pcm }) {
      const { audio, graphs } = await hear(pcm, inOrder);
      sound = Promise.resolve([graphs]);
      features = soundFeatures(pcm, info.duration);
      return { audio, graphs };
    },
    // For the helper: gets ready to score, once listen and the first pass are over.
    async speakers() {
      await things?.release();
      things = null;
      const [graphs] = await soundFiles();
      sound = null;
      // Two workers on the processor each hold this model. The main one reports it.
      speaker = card?.on ? await start("lr-asd", () => speakerModel(graphs)) : await at("model_session", speakerModel(graphs), "lr-asd");
    },
    // Up to 20 s of one shot. See readFaceCrops() in media.js. Resolves to
    // [{ trackId, scores }], a score for each picture, NaN where there was no face.
    async score({ startFrame, trackCrops }) {
      await unready?.();
      const all = [];
      for (const crops of trackCrops) {
        all.push({ trackId: crops.trackId, scores: await at("model_infer", speaker.scoreWindow(features, crops, startFrame), "lr-asd") });
        post({ beat: true }); // Many faces on a slow computer take minutes.
      }
      return all;
    },
  };
  // init uses nothing that others could, and listen takes turns by itself.
  return ({ type, ...data }) => type === "init" || type === "listen" ? steps[type](data) : inOrder(() => steps[type](data));
}

// Fixed fields for our reports and words a person can act on.
export function describe(error) {
  const failure = describeFailure(error);
  if (!error?.plain) failure.message = failure.message.replace("the speech model", "the video models").replace("checking the sound", "checking the video");
  return failure;
}

if (typeof WorkerGlobalScope !== "undefined" && globalThis instanceof WorkerGlobalScope) {
  const base = new URL("./", import.meta.url).href;
  const run = createAnalysis({ runtime: (card, small) => startRuntime(base, card, small), fetchAsset: fetchReframeAsset, post: message => self.postMessage(message) });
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
