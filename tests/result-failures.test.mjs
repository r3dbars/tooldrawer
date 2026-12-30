// A failed search, comparison or save says so beside the result and keeps the
// result. These panels used to swallow the error, so a press did nothing.
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { openHarness, settle } from "./fixtures/telemetry/identify-speakers-harness.mjs";

const fakes = (globalThis.resultFailureFakes = {});
const moduleUrl = source => ({ shortCircuit: true, format: "module", url: "data:text/javascript," + encodeURIComponent(source) });

registerHooks({
  resolve(spec, context, next) {
    const from = context.parentURL || "";
    if (from.endsWith("/find-moments.js")) {
      if (spec === "./find-moments/media.js") return moduleUrl(`
        const f = globalThis.resultFailureFakes;
        export const resolveOrigin = () => "";
        export const createWorkerClient = () => ({ call: (type, data) => f.call(type, data), terminate() {} });
        export const loadVideoMetadata = async () => ({ duration: 20, width: 640, height: 360, start: 0 });
        export const isAbortError = (error, signal) => !!signal?.aborted || error?.name === "AbortError";
        export const captureFramePng = (...args) => f.frame(...args);
        export const rasterReferenceImage = file => f.photo(file);
        export const trimMomentClip = (...args) => f.clip(...args);
        export const findCut = async (...args) => f.findCut?.(...args) ?? null;
        export const fileSpan = async () => null, pictureSince = async () => null, pictureAt = async () => null, watchJumps = player => ({ get time() { return player.currentTime; }, async done() {} });
        export const showAt = async (player, time) => { player.currentTime = time; await f.seek; return f.shows?.(time) ?? grey(10); };
        const grey = level => Uint8ClampedArray.from([level, level, level, 255]);
      `);
      if (spec === "./find-moments/scan.js") return moduleUrl(`
        export const scanFrames = async () => globalThis.resultFailureFakes.times.map((t, i) => ({
          t, embedding: Float32Array.from([i % 2, 1 - i % 2]), audioRms: 0.5, thumb: "",
        }));
      `);
    }
    if (from.endsWith("/remove-music.js") && spec === "./video-worker.js") return moduleUrl(`
      export const videoWorker = () => ({
        terminate() {},
        postMessage({ type, id, mixL, mixR }) {
          if (type !== "separate") return;
          queueMicrotask(() => this.onmessage({ data: { type: "done", id, result: {
            voiceL: mixL, voiceR: mixR, musicL: mixL.slice(), musicR: mixR.slice(), metrics: {},
          } } }));
        },
      });
    `);
    if (from.endsWith("/sound.js") && spec === "./verified-import.js") return moduleUrl(`
      export const forgetImport = () => {};
      export const deliveredImport = async () => ({ Rnnoise: { load: async () => ({
        frameSize: 480,
        createDenoiseState: () => ({ processFrame() { return 1; }, destroy() {} }),
      }) } });
    `);
    if (from.endsWith("/sound.js") && spec === "./encode-wav.js") {
      const real = next(spec, context);
      return moduleUrl(`
        import { encodeWav as real } from ${JSON.stringify(real.url)};
        export * from ${JSON.stringify(real.url)};
        export function encodeWav(...args) {
          if (globalThis.resultFailureFakes.encodeFails) throw new RangeError("Array buffer allocation failed");
          return real(...args);
        }
      `);
    }
    return next(spec, context);
  },
});

const blocked = () => { throw new DOMException("The download was blocked", "SecurityError"); };

async function open(t, id, run, file, extra) {
  const cleanups = [];
  const interrupts = [];
  t.after(() => cleanups.forEach(fn => fn())); // before the harness takes its page away
  const h = await openHarness(t), page = new EventTarget();
  for (const name of ["addEventListener", "removeEventListener"]) {
    const old = globalThis[name];
    globalThis[name] = page[name].bind(page);
    t.after(() => { globalThis[name] = old; });
  }
  let unsaved;
  await run({
    guard: check => { unsaved = check; },
    tool: { id },
    signal: new AbortController().signal,
    status() {},
    cleanup: fn => cleanups.push(fn),
    onInterrupt: fn => interrupts.push(fn),
    url: () => "blob:sample",
    show: (...nodes) => h.container.replaceChildren(...nodes),
    isStandalone: () => true,
    ...extra,
  }, file);
  await settle();
  const text = () => h.container.textContent;
  // What the browser does before a reload, Back or a closed tab.
  const warns = () => { const event = new Event("beforeunload", { cancelable: true }); page.dispatchEvent(event); return event.defaultPrevented; };
  const close = () => cleanups.splice(0).forEach(fn => fn());
  return { ...h, text, warns, close, unsaved: () => { assert.equal(warns(), unsaved()); return unsaved(); }, leave: () => interrupts.forEach(fn => fn()) };
}

async function openMoments(t, times = [1, 6, 12, 17], extra) {
  Object.assign(fakes, { times, findCut: null, call: async () => ({}), frame: async () => { throw new Error("no picture"); }, photo: async () => { throw new Error("no photo"); } });
  const { runFindMoments } = await import("../src/tools/find-moments.js");
  const h = await open(t, "find-moments", runFindMoments, [new File([], "example.mp4", { type: "video/mp4" })], extra);
  const search = async words => {
    h.container.querySelector(".fm-query").value = words;
    h.container.querySelector(".fm-search").onsubmit({ preventDefault() {} });
    await settle();
  };
  const drop = async (...files) => {
    h.container.querySelector(".fm").dispatchEvent(Object.assign(new Event("drop"), { dataTransfer: { files } }));
    await settle();
  };
  const cards = () => h.container.querySelectorAll(".fm-card").length;
  return { ...h, search, drop, cards };
}

test("Find Video Moments says when a description search fails, and the next one clears it", async t => {
  const h = await openMoments(t), before = h.cards();
  assert.ok(before);
  fakes.call = async () => { throw new Error("worker stopped"); };
  await h.search("a red shoe");
  assert.match(h.text(), /Could not search for that\. Press Find to try again\./);
  assert.equal(h.cards(), before, "the last results stay");
  assert.equal(h.findBtn("Find").disabled, false);
  fakes.call = async () => ({ embeddings: Float32Array.from([1, 0]) });
  await h.search("a red shoe");
  assert.doesNotMatch(h.text(), /Could not search/);
  assert.match(h.text(), /\d moments? found/);
});

test("a weak match is shown as possible, never as found", async t => {
  const h = await openMoments(t);
  fakes.call = async () => ({ embeddings: Float32Array.from([0.2, -0.98]) });
  await h.search("a red shoe");
  assert.match(h.text(), /No clear match\. It looks at pictures, not speech\./);
  assert.doesNotMatch(h.text(), /moments? found/);
  assert.ok(h.cards(), "the closest pictures stay on show");
  assert.equal(h.container.querySelectorAll(".fm-badge").length, h.cards(), "and every one says it is only possible");
});

test("the player rests on the picked moment after the scan, a search and Best moments", async t => {
  const h = await openMoments(t, [1, 6, 12, 17]);
  const player = h.container.querySelector(".fm-video");
  const picked = () => {
    const [from, to] = h.container.querySelector(".fm-time").textContent.split(" – ")
      .map(time => time.split(":").reduce((sum, part) => sum * 60 + Number(part), 0));
    return player.currentTime > from && player.currentTime < to;
  };
  assert.ok(picked(), `after the scan: ${player.currentTime}`);
  const first = player.currentTime;
  fakes.call = async () => ({ embeddings: Float32Array.from([1, 0]) });
  await h.search("a red shoe");
  assert.ok(picked(), `after a search: ${player.currentTime}`);
  player.currentTime = 0;
  h.findBtn("Best moments").onclick();
  assert.equal(player.currentTime, first);
});

test("playing a moment stops where its clip stops, and the next press of Play carries on", async t => {
  const h = await openMoments(t);
  const player = h.container.querySelector(".fm-video"), play = h.container.querySelector(".fm-play");
  const reach = async time => { player.currentTime = time; player.dispatchEvent(new Event("timeupdate")); await settle(); };
  fakes.call = async () => ({ embeddings: Float32Array.from([0, 1]) });
  await h.search("a red shoe");
  const [from, to] = h.container.querySelector(".fm-time").textContent.split(" – ").map(time => Number(time.split(":")[1]));
  // Play after a search, then a press on the card.
  for (const start of [() => play.onclick(), () => h.container.querySelector(".fm-card-main").onclick()]) {
    await start();
    assert.equal(player.currentTime, from);
    await reach(to - 0.1);
    assert.equal(player.paused, false);
    await reach(to);
    assert.equal(player.paused, true, "at the end of the clip");
    assert.ok(player.currentTime < to && player.currentTime > to - 0.04, `rests on the clip's last picture: ${player.currentTime}`);
    await play.onclick();
    await reach(to + 1);
    assert.equal(player.paused, false, "the next press carries on");
  }
  // Moving the line means the person is looking elsewhere.
  await h.container.querySelector(".fm-card-main").onclick();
  h.container.querySelector(".fm-scrub").oninput();
  await reach(to + 1);
  assert.equal(player.paused, false, "no stop after the line is moved");
});

test("after a clip that runs to the end of the video, one press of Play starts the video over", async t => {
  const h = await openMoments(t), player = h.container.querySelector(".fm-video");
  // The sound often runs a little longer than the picture, so the clip stops just before the video has ended.
  player.duration = 20.03;
  h.findBtn("±5s").onclick();
  const last = h.container.querySelectorAll(".fm-card-main").find(card => card.querySelector(".fm-time").textContent.endsWith("0:20"));
  await last.onclick();
  player.currentTime = 20;
  player.dispatchEvent(new Event("timeupdate"));
  await settle();
  assert.equal(player.paused, true, "at the end of the clip");
  assert.equal(player.currentTime, 20, "still on its own last picture");
  await h.container.querySelector(".fm-play").onclick();
  assert.equal(player.paused, false);
  assert.equal(player.currentTime, 0);
});

// An exact clip shows its ends as a guess until each cut is found.
const grey = level => Uint8ClampedArray.from([level, level, level, 255]);
async function openGuess(t) {
  const h = await openMoments(t), cuts = Promise.withResolvers();
  t.after(() => { delete fakes.findCut; delete fakes.shows; delete fakes.seek; });
  const player = h.container.querySelector(".fm-video");
  const time = () => h.container.querySelector(".fm-time").textContent.split(" – ").map(part => Number(part.split(":")[1]));
  fakes.findCut = async (_file, from, to, sceneLast) => (await cuts.promise)[sceneLast ? 0 : 1];
  fakes.call = async () => ({ embeddings: Float32Array.from([1, 0]) });
  await h.search("a red shoe");
  const [from, to] = time();
  assert.ok(from > 0 && to < 20, "a clip with a cut on both sides");
  return {
    ...h, player, time, from, to,
    reach: async at => { player.currentTime = at; player.dispatchEvent(new Event("timeupdate")); await settle(); },
    // The last picture before each cut stays on for a second.
    found: async (start, end) => {
      cuts.resolve([start, end].map(t => ({ before: { t: t - 1, pixels: grey(10) }, after: { t, pixels: grey(200) } })));
      await settle();
    },
  };
}

for (const [name, press, move] of [["Play", ".fm-play", 0.5], ["a card", ".fm-card-main", 0.5], ["a card", ".fm-card-main", -0.5]]) {
  test(`${name} starts an exact clip at once and moves ${move} seconds to its real start when that is found`, async t => {
    const h = await openGuess(t);
    await h.container.querySelector(press).onclick();
    assert.equal(h.player.paused, false, "no wait, so a phone still counts the press");
    assert.equal(h.player.currentTime, h.from);
    await h.reach(h.from + 0.1);
    await h.found(h.from + move, h.to);
    assert.equal(h.player.currentTime, h.from + move);
    assert.equal(h.player.paused, false);
  });
}

test("finding the start late does not pull back a person who has moved on", async t => {
  const h = await openGuess(t);
  await h.container.querySelector(".fm-card-main").onclick();
  h.container.querySelector(".fm-scrub").oninput();
  h.player.currentTime = h.from + 0.1;
  await h.found(h.from + 0.5, h.to);
  assert.equal(h.player.currentTime, h.from + 0.1);
});

test("an exact clip that reaches a guessed end holds, then plays on to the real one", async t => {
  const h = await openGuess(t);
  await h.container.querySelector(".fm-card-main").onclick();
  await h.reach(h.to);
  assert.equal(h.player.paused, true, "held while the cut is looked for");
  await h.found(h.from, h.to + 0.5);
  assert.equal(h.time()[1], h.to + 0.5);
  assert.equal(h.player.paused, false, "the scene goes on");
  await h.reach(h.to + 0.4);
  assert.equal(h.player.paused, false);
  await h.reach(h.to + 0.5);
  assert.equal(h.player.paused, true, "at the real cut");
  assert.ok(h.player.currentTime < h.to + 0.5 && h.player.currentTime > h.to + 0.46, "on the last picture of the scene");
  await h.container.querySelector(".fm-play").onclick();
  await h.reach(h.to + 1);
  assert.equal(h.player.paused, false, "the next press carries on");
});

test("a clip goes further back while the player still shows the next scene, and Save frame waits for that", async t => {
  const h = await openGuess(t), asked = [], seek = Promise.withResolvers();
  await h.found(h.from, h.to);
  await h.container.querySelector(".fm-card-main").onclick();
  // This browser skips the picture that stays on for long, for any time inside it.
  fakes.shows = time => { asked.push(+(time - h.to).toFixed(3)); return grey(time > h.to - 1.05 ? 200 : 10); };
  fakes.seek = seek.promise;
  const frames = [];
  fakes.frame = async player => { frames.push(player.currentTime); return { blob: new Blob(["png"]), time: player.currentTime }; };
  await h.reach(h.to);
  const saved = h.findBtn("Save frame").onclick();
  await settle();
  assert.deepEqual(frames, [], "not while the next scene is on screen");
  seek.resolve();
  await saved;
  assert.deepEqual(asked, [-0.03, -1.001, -1.1]);
  assert.deepEqual(frames.map(time => +(time - h.to).toFixed(3)), [-1.1]);
  // A person who moves on is left alone.
  fakes.seek = Promise.withResolvers().promise;
  await h.container.querySelector(".fm-card-main").onclick();
  await h.reach(h.to);
  h.player.currentTime = 1;
  await settle();
  assert.equal(h.player.currentTime, 1);
});

test("Save list waits for the real cuts, and saves the list it was pressed for once", async t => {
  const h = await openGuess(t), list = h.findBtn("Save list"), files = [];
  t.mock.method(URL, "createObjectURL", blob => { files.push(blob); return "blob:list"; });
  const pressed = [list.onclick(), list.onclick()];
  await settle();
  assert.equal(h.downloads.length, 0, "a guess is never saved");
  h.findBtn("Best moments").onclick();
  await h.found(h.from + 0.5, h.to - 0.5);
  await Promise.all(pressed);
  assert.equal(h.downloads.length, 1);
  const row = (await files[0].text()).split("\n")[1].split(",").map(Number);
  assert.deepEqual(row.slice(0, 3), [1, h.from + 0.5, h.to - 0.5]);
});

test("Find Video Moments says when a reference photo cannot be opened", async t => {
  const h = await openMoments(t), before = h.cards();
  await h.drop(new File(["x"], "example.heic", { type: "image/heic" }));
  assert.match(h.text(), /Could not match this photo\. Try a JPG, PNG, WebP or HEIC\./);
  fakes.photo = async () => { throw Object.assign(new Error("no HEVC"), { name: "HeicUnsupportedError" }); };
  // Some computers give an iPhone photo no type, so its name has to do.
  await h.drop(new File(["x"], "IMG_0001.HEIC"));
  assert.match(h.text(), /can’t open HEIC photos\. Export a JPEG copy/);
  assert.equal(h.cards(), before);
  h.findBtn("Best moments").onclick();
  assert.doesNotMatch(h.text(), /Could not match/);
});

test("a group of dropped files never silently picks a reference photo", async t => {
  const h = await openMoments(t), before = h.cards();
  let reads = 0;
  fakes.photo = () => { reads++; throw new Error("unexpected read"); };
  const photo = new File(["a"], "one.png", { type: "image/png" });
  for (const other of [new File(["b"], "two.jpg"), new File(["c"], "clip.mp4")]) {
    await h.drop(other, photo);
    assert.equal(reads, 0);
    assert.match(h.text(), /Choose one file at a time\./);
    assert.equal(h.cards(), before);
  }
  h.findBtn("Best moments").onclick();
  assert.doesNotMatch(h.text(), /Choose one file at a time/);
});

test("a search that failed after a newer choice leaves no message", async t => {
  const h = await openMoments(t), slow = Promise.withResolvers();
  fakes.call = () => slow.promise;
  await h.search("a red shoe");
  h.findBtn("Best moments").onclick();
  slow.reject(new Error("worker stopped"));
  await settle();
  assert.doesNotMatch(h.text(), /Could not search/);
});

test("of several searches typed during a slow one, the last wins and only it reaches the model", async t => {
  const h = await openMoments(t), slow = Promise.withResolvers(), asked = [];
  fakes.call = async (_type, { queries: [words] }) => {
    asked.push(words);
    if (words === "guitar") await slow.promise;
    return { embeddings: Float32Array.from(words === "piano" ? [0, 1] : [1, 0]) };
  };
  await h.search("guitar");
  assert.equal(h.findBtn("Find").disabled, false, "a disabled Find would stop Enter");
  assert.equal(h.findBtn("Find").ariaBusy, "true");
  await h.search("drum");
  await h.search("piano");
  assert.match(h.text(), /best moments found/, "nothing changes until the last answer is in");
  slow.resolve();
  await settle();
  assert.deepEqual(asked, ["guitar", "piano"]);
  assert.equal(h.container.querySelector(".fm-video").currentTime, 1, "the picture for piano");
  assert.equal(h.findBtn("Find").ariaBusy, "false");
  // A search that fails does not block the next one.
  fakes.call = async () => { throw new Error("worker stopped"); };
  await h.search("violin");
  fakes.call = async () => ({ embeddings: Float32Array.from([1, 0]) });
  await h.search("guitar");
  assert.equal(h.container.querySelector(".fm-video").currentTime, 6);
});

test("Save frame says when the video has no picture to save", async t => {
  const h = await openMoments(t);
  await h.findBtn("Save frame").onclick();
  assert.match(h.text(), /Could not save this frame\. Try playing the video first\./);
  assert.equal(h.downloads.length, 0);
});

test("Save frame saves the picture on screen and names its time", async t => {
  const h = await openMoments(t), times = [];
  const player = h.container.querySelector(".fm-video");
  fakes.frame = async video => { times.push(video.currentTime); return { blob: new Blob(["frame"]), time: video.currentTime }; };
  const rested = player.currentTime;
  await h.findBtn("Save frame").onclick();
  player.currentTime = 15;
  await h.findBtn("Save frame").onclick();
  assert.deepEqual(times, [rested, 15]);
  assert.equal(h.downloads.at(-1).download, "example-frame-0m15s.png");
});

test("changing the clip window follows the selected hit through a merge and back", async t => {
  const h = await openMoments(t, [1, 3, 7, 12, 19]);
  fakes.call = async () => ({ embeddings: Float32Array.from([0, 1]) });
  await h.search("a red shoe");
  const cards = () => h.container.querySelectorAll(".fm-card-main");
  const selected = () => cards().findIndex(card => card.getAttribute("aria-pressed") === "true");
  assert.equal(cards().length, 3);
  await cards()[1].onclick();
  assert.equal(selected(), 1);
  h.findBtn("±5s").click();
  assert.equal(cards().length, 2);
  assert.equal(selected(), 0, "the first two hits now share a clip");
  const saved = [];
  fakes.clip = async (_file, start, end) => { saved.push([start, end]); return null; };
  await h.findBtn("Save clip").onclick();
  assert.deepEqual(saved, [[0, 12]]);
  h.findBtn("±2s").click();
  assert.equal(selected(), 1, "the same hit is selected after shortening the clips");
});

test("changing the clip window cannot start a second frame or clip export", async t => {
  const h = await openMoments(t), pending = Promise.withResolvers();
  fakes.clip = fakes.frame = () => pending.promise;
  const frame = h.findBtn("Save frame"), clip = h.findBtn("Save clip");
  const saving = [frame.onclick(), clip.onclick()];
  assert.ok(frame.disabled && clip.disabled);
  h.findBtn("±5s").click();
  assert.ok(frame.disabled && clip.disabled, "the in-flight saves still own their buttons");
  pending.resolve(null);
  await Promise.all(saving);
  assert.ok(!frame.disabled && !clip.disabled);
});

for (const type of ["clip", "frame"]) {
  test(`an abandoned moment ${type} cannot download or unlock a newer save`, async t => {
    const h = await openMoments(t);
    const first = Promise.withResolvers(), second = Promise.withResolvers();
    const signals = [];
    fakes[type] = (...args) => {
      signals.push(args.findLast(arg => arg instanceof AbortSignal));
      return signals.length === 1 ? first.promise : second.promise;
    };
    const button = h.findBtn("Save " + type);
    const original = button.onclick();
    await settle();
    h.leave();
    assert.equal(signals[0].aborted, true);
    assert.equal(button.disabled, false);
    const retry = button.onclick();
    await settle();
    const result = type === "frame" ? { blob: new Blob(["frame"]), time: 1 } : { blob: new Blob(["clip"]), ext: "mp4" };
    first.resolve(result);
    await original;
    assert.equal(button.disabled, true);
    assert.equal(h.downloads.length, 0);
    second.resolve(result);
    await retry;
    assert.equal(button.disabled, false);
    assert.equal(h.downloads.length, 1);
  });
}

test("coming back while a clip still opens gives a key that opens it once", async t => {
  const opened = [], cut = Promise.withResolvers();
  const h = await openMoments(t, undefined, { openLocal: (id, file) => opened.push([id, file.name]) });
  fakes.call = async () => ({ embeddings: Float32Array.from([0, 1]) });
  fakes.findCut = () => cut.promise;
  fakes.clip = async (_file, _start, _end, signal) => { signal.throwIfAborted(); return { blob: new Blob(["clip"]), ext: "mp4" }; };
  await h.search("a red shoe");
  const key = h.findBtn("Reframe"), first = key.onclick();
  await settle();
  assert.equal(key.textContent, "Opening…");
  h.leave();
  assert.equal(key.textContent, "Reframe");
  assert.equal(key.disabled, false);
  const second = key.onclick();
  await settle();
  assert.equal(key.textContent, "Opening…", "the first press cannot rename the key of the second");
  cut.resolve(null);
  await Promise.all([first, second]);
  assert.equal(key.textContent, "Reframe");
  assert.deepEqual(opened.map(([id]) => id), ["reframe-video"]);
});

test("a late moment search cannot replace the results after leaving", async t => {
  const h = await openMoments(t), slow = Promise.withResolvers();
  fakes.call = () => slow.promise;
  await h.search("a red shoe");
  h.leave();
  assert.equal(h.findBtn("Find").disabled, false);
  slow.resolve({ embeddings: Float32Array.from([1, 0]) });
  await settle();
  assert.doesNotMatch(h.text(), /1 moment found|[2-9] moments found/);
  assert.match(h.text(), /best moments found/);
});

test("one best moment is counted in the singular", async t => {
  const h = await openMoments(t, [1]);
  assert.equal(h.cards(), 1);
  assert.match(h.text(), /1 best moment found/);
});

test("moment cards keep the half-second boundaries of the saved clip", async t => {
  const h = await openMoments(t, [4.5]);
  assert.equal(h.container.querySelector(".fm-time").textContent, "0:02.5 – 0:06.5");
});

function decodeAs(t, samples, rate) {
  const old = globalThis.OfflineAudioContext;
  globalThis.OfflineAudioContext = class {
    async decodeAudioData() {
      return { numberOfChannels: 1, length: samples.length, sampleRate: rate, duration: samples.length / rate, getChannelData: () => samples };
    }
  };
  t.after(() => { globalThis.OfflineAudioContext = old; });
}
const tone = rate => new Float32Array(rate).map((_, i) => 0.3 * Math.sin(i / 20));

test("Remove Background Music says when a save is blocked, and a later save clears it", async t => {
  decodeAs(t, tone(44100), 44100);
  const { runRemoveMusic } = await import("../src/tools/remove-music.js");
  const h = await open(t, "remove-music", runRemoveMusic, [new File([new Uint8Array(64)], "example.mp3", { type: "audio/mpeg" })]);
  h.setObjectUrlHook(blocked);
  for (const label of ["Save voice WAV", "Save music WAV"]) {
    h.findBtn(label).click();
    await settle();
    assert.match(h.text(), /Could not save this WAV\. Try again\./);
  }
  h.setObjectUrlHook(null);
  h.findBtn("Save voice WAV").click();
  await settle();
  assert.doesNotMatch(h.text(), /Could not save/);
  assert.deepEqual(h.downloads.map(d => d.download), ["example-voice.wav"]);
});

test("Remove Background Music counts as unsaved until both tracks are out", async t => {
  decodeAs(t, tone(44100), 44100);
  const { runRemoveMusic } = await import("../src/tools/remove-music.js");
  const h = await open(t, "remove-music", runRemoveMusic, [new File([new Uint8Array(64)], "example.mp3", { type: "audio/mpeg" })]);
  const save = async label => { h.findBtn(label).click(); await settle(); };
  assert.equal(h.unsaved(), true);
  await save("Save voice WAV");
  assert.equal(h.unsaved(), true, "the music is still only here");
  h.setObjectUrlHook(blocked);
  await save("Save music WAV");
  assert.equal(h.unsaved(), true, "a blocked save kept nothing");
  h.setObjectUrlHook(null);
  await save("Save music WAV");
  assert.equal(h.unsaved(), false);
});

test("a separated sample is one press away, so nothing counts as unsaved", async t => {
  decodeAs(t, tone(44100), 44100);
  const { runRemoveMusic } = await import("../src/tools/remove-music.js");
  const h = await open(t, "remove-music", runRemoveMusic, [new File([new Uint8Array(64)], "example.mp3")], { isSample: true });
  assert.equal(h.unsaved(), false);
});

async function openClean(t) {
  fakes.encodeFails = false;
  decodeAs(t, tone(48000), 48000);
  const { soundTool } = await import("../src/tools/sound.js");
  return open(t, "clean-audio", soundTool, new File([new Uint8Array(64)], "example.mp3", { type: "audio/mpeg" }));
}

test("Clean Up Audio says when a save is blocked, and a later save clears it", async t => {
  const h = await openClean(t);
  h.setObjectUrlHook(blocked);
  h.findBtn("Save clean WAV").click();
  await settle();
  assert.match(h.text(), /Could not save this WAV\. Try again\./);
  h.setObjectUrlHook(null);
  h.findBtn("Save clean WAV").click();
  await settle();
  assert.doesNotMatch(h.text(), /Could not save/);
  assert.deepEqual(h.downloads.map(d => d.download), ["example-clean.wav"]);
});

test("Clean Up Audio counts as unsaved until the cleaned WAV is out", async t => {
  const h = await openClean(t);
  const save = async label => { h.findBtn(label).click(); await settle(); };
  assert.equal(h.unsaved(), true);
  h.findBtn("Original").onclick();
  await settle();
  assert.equal(h.unsaved(), true, "listening is not saving");
  h.setObjectUrlHook(blocked);
  await save("Save clean WAV");
  assert.equal(h.unsaved(), true, "a blocked save kept nothing");
  h.setObjectUrlHook(null);
  await save("Save clean WAV");
  assert.equal(h.unsaved(), false);
});

test("leaving the page warns only on the website, and not once the result is gone", async t => {
  const h = await openClean(t);
  assert.equal(h.warns(), true);
  h.close();
  assert.equal(h.warns(), false);
});

test("a chat card never holds up its page", async t => {
  decodeAs(t, tone(48000), 48000);
  const { soundTool } = await import("../src/tools/sound.js");
  const h = await open(t, "clean-audio", soundTool, new File([new Uint8Array(64)], "example.mp3"), { isStandalone: () => false });
  assert.equal(h.warns(), false);
});

test("Clean Up Audio returns to the version it can play when Original cannot be prepared", async t => {
  const h = await openClean(t);
  fakes.encodeFails = true;
  h.findBtn("Original").onclick();
  await settle();
  assert.match(h.text(), /Could not open that version\. Try again\./);
  assert.equal(h.findBtn("Cleaned").ariaPressed, "true", "the pressed button names what is playing");
  assert.equal(h.findBtn("Original").ariaPressed, "false");
  assert.ok(h.findBtn("Save clean WAV"));
  fakes.encodeFails = false;
  h.findBtn("Original").onclick();
  await settle();
  assert.equal(h.findBtn("Original").ariaPressed, "true");
  assert.doesNotMatch(h.text(), /Could not open/);
});
