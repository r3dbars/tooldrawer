// The page's side of the analysis: decodes the video and the sound, and sends them
// to workers that hold the models. Each video gets workers of its own, ended when
// the job finishes, fails or is cancelled. That frees all model memory before the
// preview and the save need it.
//
// A computer with room to spare gets two workers:
//
//   page ── pictures ──> MAIN    scenes, faces, who is where
//                         │ a MessagePort between them
//                         ▼
//   page ── sound ─────> HELPER  bodies and things, voices, then who speaks
//
// If either one fails, one new worker on the processor starts the job again, or does
// what is left of the speaker check. If the graphics fail while the video is being
// read, some pictures may have come out black without an error. So the job always
// starts again from the beginning then, on the processor, and only once.
import { assetBase } from "../asset-base.js";
import { canPause } from "./accelerate.js";
import { CROP_SPEC, FPS, speechSpans } from "./asd.js";
import { openVideo, readAudioPcm, readFaceCrops, readPass1 } from "./media.js";
import { handheld } from "./support.js";

const build = typeof __APP_BUILD__ === "undefined" ? "" : "?v=" + encodeURIComponent(__APP_BUILD__);
const LOADING = "Getting ready…", DOWNLOADING = "Downloading model…", SCENES = "Finding scenes and people…", SPEAKERS = "Checking who is speaking…";
// Loading ends here on the bar. After that, work is counted against one look
// through the whole video, which is 1. Hearing the sound costs HEAR more, and
// checking who speaks costs this much more for each pair of faces on screen all
// through. Measured on a five-minute interview. Measure again when a model moves.
const LOADED = 0.03, HEAR = 0.02, SPEAK = { alone: 1.1, helped: 0.8, gpu: 0.6 };
// The worker asks about at most this many faces in a shot.
const FACES = 4;
// The share of the speaker check that is cutting out faces. The rest is scoring them.
const CUTTING = 0.25;
// Pictures or windows on their way to the workers. The next can be decoded while
// one is looked at, and memory stays flat.
const WAITING = 2;
// Nothing back from the models or the decoder for this long means one of them hangs.
const QUIET_MS = 180_000;

const pairs = faces => faces > 1 ? Math.min(faces, FACES) / 2 : 0;
const failed = (message, fields) => Object.assign(new Error(message), fields);
// What a worker did wrong carries a stage. Reading the video fails without one. A
// lost connection stays lost in another worker.
const byWorker = error => !!error?.stage && error.stage !== "model_fetch";
// The canvases or the graphics card went away during the job. What was read around that
// moment cannot be trusted.
const GRAPHICS = ["canvas_lost", "webgpu_device_lost"];
const graphicsLost = error => GRAPHICS.includes(error?.code);

// Whether the two heavy models may use the graphics card: only in Chrome, or a
// browser built on it, on a Mac or Windows computer, in a tab of its own. Phones and
// tablets never do, and nor does a Windows one held in the hands: its main pointer is a
// finger. Asked on the page, because a worker cannot see maxTouchPoints and takes an
// iPad for a Mac. `gpu: true` is for our own command, which vouches for the page it runs
// in; it lifts the last rule and no other. The worker still turns away software graphics
// and checks the card's answers.
export function allowWebGpu({ gpu, nav = globalThis.navigator, scope = globalThis, pause = canPause } = {}) {
  if (gpu === false || !nav?.gpu) return false;
  const agent = String(nav.userAgent ?? ""), net = nav.connection;
  if (!/Chrom(?:e|ium)\/\d/.test(agent) || /Firefox|Android|iPhone|iPad|iPod|Mobile|Linux|X11|CrOS/.test(agent)) return false;
  if (handheld(nav)) return false;
  if (scope.matchMedia?.("(pointer: coarse)").matches) return false;
  if (net?.saveData || /^(?:slow-2g|2g|3g)$/.test(net?.effectiveType ?? "") || nav.deviceMemory < 8) return false;
  if (gpu !== true && (scope.self !== scope.top || /Electron\//.test(agent))) return false;
  try { return pause(); } catch { return false; }
}

// A second worker nearly doubles the pace where there are at least 4 processor
// threads for it. An isolated page gives each worker 4 of its own, so there it takes
// 8. Phones, tablets and small computers keep to one: memory is short there.
export function helpersFor(isolated = globalThis.crossOriginIsolated, nav = globalThis.navigator) {
  return !handheld(nav) && !(nav.deviceMemory < 8) && (nav.hardwareConcurrency || 1) >= (isolated ? 8 : 4) ? 1 : 0;
}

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

// Requests to one worker, answered in order. onAlive hears every message and onDead
// the end of the worker. After end(), every request fails, now and later, and the
// worker is gone with all it held.
function connect(worker, { onLoad, onAlive, onDead }) {
  const waiting = new Map();
  let next = 1, heard = false, dead = null;
  const link = {
    onProgress: null,
    get busy() { return waiting.size > 0; },
    end(error) {
      dead ??= error;
      for (const { reject } of waiting.values()) reject(dead);
      waiting.clear();
      link.onProgress = worker.onmessage = worker.onerror = worker.onmessageerror = null;
      worker.terminate();
    },
    call: (type, data = {}, transfer = []) => new Promise((resolve, reject) => {
      if (dead) return reject(dead);
      const id = next++;
      waiting.set(id, { resolve, reject });
      worker.postMessage({ id, type, ...data }, transfer);
    }),
  };
  worker.onmessage = ({ data }) => {
    heard = true;
    onAlive();
    if (data.load) return onLoad(data.load);
    if (data.message) return link.onProgress?.(data.message);
    const call = waiting.get(data.id);
    if (!call) return; // Only a sign of life.
    waiting.delete(data.id);
    if (!data.failure) return call.resolve(data.result);
    const { message, detail, ...fields } = data.failure;
    call.reject(failed(message, { ...fields, cause: detail }));
  };
  worker.onerror = event => {
    event.preventDefault?.();
    onDead(heard
      ? failed("The analysis stopped early. Close other tabs or try a shorter video.", { stage: "worker", code: "worker_crashed" })
      : failed("Could not load the video tool. Check your connection and try again.", { stage: "worker", code: "worker_failed" }));
  };
  worker.onmessageerror = () => onDead(failed("Could not read the result. Try again.", { stage: "worker", code: "worker_failed" }));
  return link;
}

// Ends a job that has gone quiet. Only time the page was awake counts: a sleeping
// computer or a frozen tab leaves one long gap between two ticks, and a hidden tab
// gets one tick a minute.
export function watchQuiet(limit, onQuiet, { tick = 5000, now = () => performance.now(), every = setInterval, stop = clearInterval } = {}) {
  let quiet = 0, last = now();
  const timer = every(() => {
    const at = now();
    quiet += Math.min(at - last, 2 * tick);
    last = at;
    if (quiet >= limit) { stop(timer); onQuiet(); }
  }, tick);
  return { alive: () => { quiet = 0; }, end: () => stop(timer) };
}

// The workers of one try. They end together: when one dies, one hangs or the person
// cancels, `signal` aborts and every wait ends with that one reason.
function createCrew({ start, signal: cancelled, loads }) {
  const over = new AbortController(), { signal } = over, links = [];
  const ended = new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  ended.catch(() => {});
  const end = reason => {
    if (signal.aborted) return;
    quiet.end();
    cancelled?.removeEventListener("abort", cancel);
    over.abort(reason);
    for (const link of links.splice(0)) link.end(reason);
  };
  const cancel = () => end(cancelled.reason);
  // With no request open, it is the file that hangs. Another worker would not help.
  const quiet = watchQuiet(QUIET_MS, () => end(failed("The analysis stopped moving. Close other tabs and try again.",
    { code: "stalled", ...(links.some(link => link.busy) ? { stage: "worker" } : { plain: true }) })));
  cancelled?.addEventListener("abort", cancel, { once: true });
  return {
    signal, end, alive: quiet.alive,
    // A decoder that hangs answers nobody, so nothing that reads the file is awaited alone.
    until: work => Promise.race([work, ended]),
    add(onLoad = load => loads?.note(load)) {
      let worker;
      try {
        worker = start();
      } catch (cause) {
        throw failed("Could not load the video tool. Check your connection and try again.", { stage: "worker", code: "worker_failed", cause });
      }
      const link = connect(worker, { onLoad, onAlive: quiet.alive, onDead: end });
      links.push(link);
      return link;
    },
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

// Writes scores for the pictures from `first` on into one track. Its frames sit on
// the 25 a second grid in time order, with gaps.
export function putScores(frames, first, scores) {
  let lo = 0, hi = frames?.length ?? 0;
  while (lo < hi) { const m = lo + hi >> 1; if (Math.round(frames[m].t * FPS) < first) lo = m + 1; else hi = m; }
  for (; lo < frames?.length; lo++) {
    const score = scores[Math.round(frames[lo].t * FPS) - first];
    if (score === undefined) return;
    if (frames[lo].faceBox && !Number.isNaN(score)) frames[lo].asdScore = score;
  }
}

// How far a job is, and "about 2 min left". The panel uses it for saving as well.
// Work is counted in any unit. How much there is may change along the way, so the
// bar covers a share of what is left at every step: it never stops or goes back.
// Seconds: WAIT before the first estimate, LOOK_BACK is how far the pace is measured
// over, a job with less than WORTH left gets no words, and words stay for STEADY.
// They go up only when the job looks SLOWER times as long for SURE.
const WAIT = 5, LOOK_BACK = 20, WORTH = 15, STEADY = 10, SLOWER = 1.5, SURE = 5;

export function createWork({ from = 0, clock = () => performance.now() / 1000 } = {}) {
  let bar = from, done = 0, seen = [], shown = null, slowSince = null, said = 0;
  const say = () => shown === null ? "" : shown ? `about ${shown} min left` : "under 1 min left";
  return {
    /** `at` of `total` is done. Returns { fraction, left }, where left may be "". */
    update(at, total = 1) {
      const now = clock();
      if (at > done) {
        bar = at >= total ? 1 : 1 - (1 - bar) * (total - at) / (total - done);
        done = at;
      }
      if (!seen.length || now - seen.at(-1).now >= 0.5) seen.push({ now, done });
      while (seen.length > 2 && now - seen[1].now >= LOOK_BACK) seen.shift();
      const [first] = seen, pace = (done - first.done) / (now - first.now), left = (total - done) / pace;
      if (!(now - first.now >= WAIT) || !(pace > 0)) return { fraction: bar, left: say() };
      const n = left < 50 ? 0 : Math.max(1, Math.round(left / 60)), set = () => { shown = n; said = now; slowSince = null; };
      if (shown === null) { if (left >= WORTH) set(); }
      else if (n < shown) { if (now - said >= STEADY) set(); }
      else if (n > shown && left > SLOWER * Math.max(50, 60 * shown)) {
        slowSince ??= now;
        if (now - slowSince >= SURE && now - said >= STEADY) set();
      } else slowSince = null;
      return { fraction: bar, left: say() };
    },
  };
}

// One bar for the whole job, a second try included.
function createProgress(onProgress, signal) {
  let work = null, told = 0, from = 0, to = 1, more = () => 0, last = LOADING;
  return {
    // Loading models. The bar waits here if it is already further.
    load() { work = null; from = 0; to = 1; },
    // One look through the video, and then as much again as `extra` answers.
    begin(extra) { work = createWork({ from: told }); more = extra; from = 0; to = 1; },
    // The stretch of work the next fractions are about.
    step(start, end, extra = more) { from = start; to = end; more = extra; },
    tell(label, fraction, transfer) {
      if (signal?.aborted) return;
      last = label;
      const at = from + (to - from) * Math.min(1, fraction);
      if (!work) return onProgress(label, told = Math.max(told, LOADED * at), transfer, "");
      const { fraction: bar, left } = work.update(at, 1 + more());
      onProgress(label, told = bar, transfer, left);
    },
    finish() { onProgress(last, 1, undefined, ""); },
  };
}

// The speaker check: what is asked, and what is known so far. Scores go straight into
// `analysis`, so whatever stops the check keeps the windows before it.
function createCheck({ analysis, multiFaceRanges, trackBoxesByShot }) {
  const framesOf = new Map(analysis.tracks.map(track => [track.id, track.frames])), done = new Map();
  let ranges = multiFaceRanges, total = 0, scored = 0;
  // The frames readFaceCrops() in media.js cuts for a range. Its next window starts where the last one ended.
  const first = ({ start }) => Math.max(0, Math.ceil(start * FPS - 0.01)), stop = ({ end }) => Math.ceil(end * FPS - 0.01);
  const size = list => list.reduce((sum, range) => sum + Math.max(0, stop(range) - first(range)) * range.tracks.length, 0);
  const left = () => ranges.flatMap(range => {
    let frame = first(range);
    while (done.has(range.shotId + ":" + frame)) frame += done.get(range.shotId + ":" + frame);
    return frame === first(range) ? [range] : frame < stop(range) ? [{ ...range, start: frame / FPS }] : [];
  });
  return {
    // Someone speaks only in these parts. The rest is never decoded.
    only(spoken) { ranges = spoken; total = size(spoken); },
    // Seconds of video, counted once for each pair of faces.
    get cost() { return ranges.reduce((sum, { start, end, tracks }) => sum + (end - start) * pairs(tracks.length), 0); },
    // Asks `links` about everything still unknown. Each face goes to the one with less to do.
    async run({ crew, video, width, height, start: zero, links, tell }) {
      total ||= size(ranges);
      const todo = left(), before = total - size(todo), backlog = links.map(() => 0);
      let cut = before;
      const report = () => tell((CUTTING * cut + (1 - CUTTING) * scored) / total);
      scored = before;
      const windows = sendQueue(async ({ shotId, startFrame, frames, trackCrops }) => {
        await Promise.all(trackCrops.map(async crops => {
          const i = backlog.indexOf(Math.min(...backlog));
          backlog[i] += frames;
          const found = await links[i].call("score", { shotId, startFrame, frames, trackCrops: [crops] }, [crops.crops.buffer, crops.present.buffer]);
          backlog[i] -= frames;
          for (const { trackId, scores } of found) putScores(framesOf.get(trackId), startFrame, scores);
          scored += frames;
          report();
        }));
        done.set(shotId + ":" + startFrame, frames);
      }, WAITING);
      await crew.until(readFaceCrops(video, todo.map(range => ({
        ...range, tracks: range.tracks.map(({ trackId }) => ({ trackId, boxAt: boxReader(trackBoxesByShot[range.shotId][trackId]) })),
      })), {
        width, height, start: zero, cropSpec: CROP_SPEC, signal: crew.signal, onWindow: windows.send,
        onProgress(fraction) { cut = before + (total - before) * fraction; report(); },
      }));
      await windows.done();
    },
    // The analysis of a check that broke off. speakerCheckedTo says up to when it is known who speaks.
    broken() {
      const from = list => Math.min(...list.map(range => range.start)), to = from(left());
      return to > from(ranges) && to < Infinity ? Object.assign(analysis, { speakerCheckedTo: to }) : analysis;
    },
  };
}

// One try at the whole job. `last` is the second one.
async function analyzeOnce(job, { gpu, helpers, last = false }) {
  const { video, audio, sound, width, height, start = 0, fps, length, format } = job.opened, { progress, loads, small } = job;
  const about = { width, height, duration: length, fps, hasAudio: !!audio, hasSound: !!sound, out: { w: format.width, h: format.height } };
  const speak = gpu ? SPEAK.gpu : helpers ? SPEAK.helped : SPEAK.alone;
  const crew = createCrew(job);
  let spare = null, reading = false;
  // A worker that loses its graphics card goes on by itself. But what takes the card away
  // may have blanked our canvases too, so once the reading has begun, this try is over.
  const onLoad = load => {
    loads?.note(load);
    if (reading && load.warning === "gpu" && load.code === "webgpu_device_lost")
      crew.end(failed("The graphics on this device stopped partway. Close other tabs and try again.", { stage: "worker", code: load.code, model: load.model }));
  };
  try {
    progress.load();
    progress.tell(LOADING, 0);
    const main = crew.add(onLoad), helper = helpers ? crew.add(onLoad) : null, { port1, port2 } = helper ? new MessageChannel() : {};
    // The helper downloads the large models, so its progress is the one to show.
    const loader = helper ?? main;
    loader.onProgress = ({ fraction, transfer }) => progress.tell(transfer ? DOWNLOADING : LOADING, fraction, transfer);
    await Promise.all([
      main.call("init", { video: about, gpu, small, ...(helper && { port: port1 }) }, helper ? [port1] : []),
      helper?.call("init", { video: about, gpu, small, port: port2, role: "helper" }, [port2]),
    ]);
    loader.onProgress = null;
    reading = true;

    // Reads the sound. A helper listens to it at once, during the first pass.
    let listening = null, talk = 1; // The share of the video with someone speaking.
    const listen = tell => listening ??= (async () => {
      const heard = await readAudioPcm(audio, length, crew.signal, tell, start), pcm = heard?.pcm;
      if (!pcm || !helper) return pcm && { pcm };
      const copy = pcm.slice(); // Both workers need it, and each gets one to keep.
      const { audio: voices, graphs } = await helper.call("listen", { pcm: copy }, [copy.buffer]);
      talk = speechSpans(voices.vad, 0, length).reduce((sum, { start, end }) => sum + end - start, 0) / length;
      return { pcm, audio: voices, graphs };
    })();

    // Pass 1: every scene, face and body.
    let seen = 0, shared = 0;
    progress.begin(() => audio && shared ? HEAR + speak * talk * shared / seen : 0);
    const scenes = sendQueue(main.call, WAITING), looks = sendQueue(async (...look) => {
      const { faces } = await main.call(...look);
      seen++;
      shared += pairs(faces);
      // Two faces share a picture, so the sound will be needed.
      if (helper && audio && faces > 1) listen().catch(() => {});
    }, WAITING);
    await crew.until(readPass1(video, {
      width, height, length, start, signal: crew.signal,
      onSceneBatch: (rgba, times, count) => scenes.send("sceneBatch", { rgba, times: times.slice(0, count) }, [rgba.buffer]),
      onDetectFrame: (rgba, w, h, t) => looks.send("detectFrame", { rgba, width: w, height: h, t }, [rgba.buffer]),
      onProgress(fraction) { crew.alive(); progress.tell(SCENES, fraction); },
    }));
    await scenes.done();
    await looks.done();
    loads?.seen();
    const found = await main.call("finishPass1"), { analysis, multiFaceRanges } = found;
    if (!multiFaceRanges.length || !audio) return analysis;

    // Pass 2: who speaks, only where two faces share the picture and someone talks.
    const check = createCheck(found), more = () => HEAR + speak * check.cost / length;
    const tell = fraction => progress.tell(SPEAKERS, fraction);
    const score = (crew, links) => {
      progress.step(1 + HEAR, 1 + more());
      return check.run({ crew, video, width, height, start, links, tell(fraction) { crew.alive(); tell(fraction); } });
    };
    try {
      progress.step(1, 1 + HEAR / 2, more);
      const heard = await crew.until(listen(fraction => { crew.alive(); tell(fraction); }));
      if (!heard) return { ...analysis, hasAudio: false, hasSound: false };
      progress.step(1 + HEAR / 2, 1 + HEAR);
      main.onProgress = ({ fraction }) => tell(fraction);
      const [{ spoken, audio: voices }] = await Promise.all([
        main.call("initAsd", { ...heard, ranges: multiFaceRanges }, [heard.pcm.buffer]), helper?.call("speakers"),
      ]);
      analysis.audio = voices;
      check.only(spoken);
      // With the graphics card, one worker scores every face: only it holds the card.
      await score(crew, !helper ? [main] : gpu ? [helper] : [main, helper]);
    } catch (error) {
      job.signal?.throwIfAborted();
      // Lost graphics: not even the first pass can be trusted. Start again if there is
      // another try, else give what there is, marked so that nobody keeps it.
      if (graphicsLost(error)) {
        if (!last) throw error;
        loads?.skipped(error);
        return Object.assign(check.broken(), { doubtful: true });
      }
      // The scenes, the people and the scores so far are still good.
      loads?.skipped(error);
      if (!(gpu || helper) || !byWorker(error)) return check.broken();
      // One fresh worker on the processor, for what is left.
      try {
        crew.end(error);
        spare = createCrew(job);
        const stand = spare.add(() => {}), { port1: unused, port2: port } = new MessageChannel(), { signal } = spare;
        unused.close();
        await stand.call("init", { video: about, gpu: false, small, port, role: "helper" }, [port]);
        const { pcm } = await spare.until(readAudioPcm(audio, length, signal, undefined, start));
        ({ audio: analysis.audio } = await stand.call("listen", { pcm }, [pcm.buffer]));
        // The main worker finds the same parts, but it may have failed before that.
        check.only(multiFaceRanges.flatMap(range => speechSpans(analysis.audio.vad, range.start, range.end).map(span => ({ ...range, ...span }))));
        await stand.call("speakers");
        await score(spare, [stand]);
      } catch (again) {
        job.signal?.throwIfAborted();
        if (graphicsLost(again) && !last) throw again;
        loads?.skipped(again);
        return Object.assign(check.broken(), graphicsLost(again) && { doubtful: true });
      }
    }
    return Object.assign(analysis, { speakerChecked: true });
  } finally {
    const reason = failed("The analysis is over.", { code: "cancelled" });
    crew.end(reason);
    spare?.end(reason);
  }
}

// onProgress(label, fraction, transfer, left): fraction rises from 0 to 1 over the
// whole job, transfer is { received, total } in bytes, only while downloading, and
// left is "about 2 min left", or "" until that is known.
// Resolves to the Analysis that planner.js reads. When only the speaker check fails
// it still resolves, with speakerChecked false, every score made before that, and
// speakerCheckedTo in seconds if there are any. `doubtful` is added when the graphics
// failed twice: use that analysis if you must, but never keep it. Rejects with
// signal.reason on cancel, else an error whose message can be shown as it is.
//
// `gpu` false keeps every model on the processor. Left out, allowWebGpu() decides.
//
// The panel passes loads: watchLoads() from loads.js to report how the models
// loaded. This file must not import it: the agent bundle carries no report code.
export async function analyzeVideo(file, onProgress = () => {}, signal, { base, workerUrl, loads, gpu, helpers = helpersFor() } = {}) {
  signal?.throwIfAborted();
  const opened = await openVideo(file).catch(error => { loads?.close(); throw error; });
  const plan = { gpu: allowWebGpu({ gpu }), helpers };
  const job = { opened, signal, loads, small: handheld(), progress: createProgress(onProgress, signal), start: () => startWorker({ base, workerUrl }) };
  try {
    signal?.throwIfAborted();
    let analysis;
    try {
      analysis = await analyzeOnce(job, plan);
    } catch (error) {
      signal?.throwIfAborted();
      // The graphics card has a runtime of its own to download, which may be what failed.
      if (!graphicsLost(error) && !(byWorker(error) ? plan.gpu || plan.helpers : plan.gpu && error?.stage)) throw error;
      loads?.retry(error);
      analysis = await analyzeOnce(job, { gpu: false, helpers: 0, last: true });
    }
    signal?.throwIfAborted();
    job.progress.finish();
    return analysis;
  } catch (error) {
    signal?.throwIfAborted();
    if (error?.stage) loads?.fail(error);
    throw error;
  } finally {
    loads?.close();
    opened.input.dispose();
  }
}
