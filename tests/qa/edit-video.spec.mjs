import { readFile } from "node:fs/promises";
import { test, expect, download } from "./fixture.mjs";
import { SAVED_NAME } from "./helpers/video.mjs";

// Editing, previewing and saving in Edit Video, with a stand-in for the speech models so a run
// downloads nothing. The video is made in the page: every word is its own tone and the picture
// changes brightness at known times, so the saved file shows exactly which moments survived.
// The real models run in edit-video-sample.spec.mjs and `npm run bench:models -- --run edit-video`.
const WORDS = [
  ["Welcome", 0, 1, 400], ["um,", 1, 1.6, 600], ["back", 1.6, 3, 800],
  ["everybody", 5, 6.5, 1000], ["today.", 6.5, 8, 1200], ["Goodbye.", 9.5, 11, 1400],
];
// The picture holds still through the first pause and changes inside the second.
const GRAYS = [[0, 60], [2, 120], [6, 180], [8.75, 230]];
const LENGTH = 11;
const PIECES = [
  ...WORDS.map(([text, start, end]) => ({ text, start, end, ...(text === "um," && { filler: true }) })),
  { text: "", pause: true, start: 3.15, end: 4.85 }, { text: "", pause: true, start: 8.15, end: 9.35 },
].sort((a, b) => a.start - b.start);

// Stands in for /edit-video-runtime/worker.js. It refuses sound that is not the video's, so the
// panel's own reading of the file is still under test.
const answer = `
self.onmessage = ({ data: { pcm } }) => {
  const loud = (from, to) => Math.sqrt(pcm.subarray(from * 16000, to * 16000).reduce((sum, v) => sum + v * v, 0) / ((to - from) * 16000));
  self.postMessage({ message: { type: "words", words: [], fraction: 0.5 } });
  if (Math.abs(pcm.length / 16000 - ${LENGTH}) > 0.2 || loud(0.2, 0.8) < 0.05 || loud(5.2, 7.8) < 0.05 || loud(3.3, 4.7) > 0.01)
    self.postMessage({ failure: { message: "Wrong sound: " + [pcm.length, loud(0.2, 0.8), loud(3.3, 4.7)], name: "Error", stage: "test", code: "test" } });
  else self.postMessage({ result: { pieces: ${JSON.stringify(PIECES)}, held: 1 } });
};`;
const silentWorker = `self.onmessage = () => self.postMessage({ message: { type: "words", words: [], fraction: 0.5 } });`;
const failing = `self.onmessage = () => self.postMessage({ failure: { message: "The words could not be read. Try again.", name: "Error", stage: "model_infer", code: "inference_failed" } });`;

const RUNTIME = /\/edit-video-runtime\/worker\.js(?:\?|$)/;
const script = (body) => (route) => route.fulfill({ contentType: "text/javascript", body, headers: { "cross-origin-resource-policy": "cross-origin", "cross-origin-embedder-policy": "require-corp" } });

let clip;
async function makeClip(page) {
  if (clip) return clip;
  await page.route("**/qa-video-maker.mjs", async (route) => route.fulfill({ contentType: "text/javascript", body: await readFile("node_modules/mediabunny/dist/bundles/mediabunny.min.mjs") }));
  const data = await page.evaluate(async ({ words, grays, length }) => {
    const m = await import("/qa-video-maker.mjs"), rate = 48000, fps = 24;
    const sound = new AudioBuffer({ length: length * rate, numberOfChannels: 1, sampleRate: rate }), pcm = sound.getChannelData(0);
    for (const [, from, to, tone] of words) for (let i = from * rate; i < to * rate; i++) pcm[Math.round(i)] = 0.3 * Math.sin(2 * Math.PI * tone * i / rate);
    const mp4 = await m.canEncodeVideo("avc", { width: 320, height: 180 }) && await m.canEncodeAudio("aac", { numberOfChannels: 1, sampleRate: rate });
    const output = new m.Output({ format: mp4 ? new m.Mp4OutputFormat() : new m.WebMOutputFormat(), target: new m.BufferTarget() });
    const canvas = new OffscreenCanvas(320, 180), g = canvas.getContext("2d");
    const picture = new m.CanvasSource(canvas, { codec: mp4 ? "avc" : "vp8", bitrate: 5e5 }), audio = new m.AudioBufferSource({ codec: mp4 ? "aac" : "opus", bitrate: 96e3 });
    output.addVideoTrack(picture, { frameRate: fps });
    output.addAudioTrack(audio);
    await output.start();
    const drawn = (async () => {
      for (let i = 0; i < length * fps; i++) {
        const gray = grays.findLast(([at]) => i / fps >= at)[1];
        g.fillStyle = `rgb(${gray},${gray},${gray})`;
        g.fillRect(0, 0, 320, 180);
        await picture.add(i / fps, 1 / fps);
      }
      picture.close();
    })();
    await Promise.all([drawn, audio.add(sound).then(() => audio.close())]);
    await output.finalize();
    let text = "";
    const bytes = new Uint8Array(output.target.buffer);
    for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
    return { mp4, data: btoa(text) };
  }, { words: WORDS, grays: GRAYS, length: LENGTH });
  return clip = { name: "Garden tour." + (data.mp4 ? "mp4" : "webm"), mimeType: data.mp4 ? "video/mp4" : "video/webm", buffer: Buffer.from(data.data, "base64") };
}

// Opens the saved bytes with the browser's own decoders, not the editor's: the length, seconds of
// each tone in the order heard, and the brightness of the picture at each time asked for.
const inspect = (page, bytes, times) => page.evaluate(async ({ data, tones, times }) => {
  const raw = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  const type = String.fromCharCode(...raw.subarray(4, 8)) === "ftyp" ? "video/mp4" : "video/webm";
  const video = Object.assign(document.createElement("video"), { muted: true, preload: "auto" });
  const when = (name, act) => new Promise((resolve, reject) => {
    video.addEventListener(name, resolve, { once: true });
    video.addEventListener("error", () => reject(Error("The saved video does not open")), { once: true });
    act();
  });
  await when("loadeddata", () => { video.src = URL.createObjectURL(new Blob([raw], { type })); });
  const g = new OffscreenCanvas(8, 8).getContext("2d", { willReadFrequently: true }), grays = [];
  for (const time of times) {
    await when("seeked", () => { video.currentTime = time; });
    g.drawImage(video, 0, 0, 8, 8);
    grays.push(g.getImageData(4, 4, 1, 1).data[0]);
  }
  const { duration } = video;
  URL.revokeObjectURL(video.src);
  const pcm = (await new OfflineAudioContext(1, 1, 48000).decodeAudioData(raw.buffer)).getChannelData(0), step = 960, heard = [];
  for (let at = 0; at + step <= pcm.length; at += step) {
    const power = tones.map((tone) => {
      let re = 0, im = 0;
      for (let i = 0; i < step; i++) {
        const turn = 2 * Math.PI * tone * i / 48000;
        re += pcm[at + i] * Math.cos(turn);
        im += pcm[at + i] * Math.sin(turn);
      }
      return Math.hypot(re, im) * 2 / step;
    });
    const top = Math.max(...power), tone = top < 0.05 ? 0 : tones[power.indexOf(top)];
    if (heard.at(-1)?.[0] === tone) heard.at(-1)[1] += step / 48000;
    else heard.push([tone, step / 48000]);
  }
  // AAC rounds the end up with a little silence.
  if (heard.at(-1)[0] === 0 && heard.at(-1)[1] < 0.15) heard.pop();
  // A lone 20 ms block at a join can read as either side.
  return { duration, grays, heard: heard.filter(([, seconds]) => seconds > 0.05) };
}, { data: bytes.toString("base64"), tones: WORDS.map((w) => w[3]), times });

function expectSound(heard, wanted) {
  expect(heard.map(([tone]) => tone)).toEqual(wanted.map(([tone]) => tone));
  heard.forEach(([tone, seconds], i) => expect(Math.abs(seconds - wanted[i][1]), `${tone} Hz lasts ${seconds.toFixed(2)} s, not ${wanted[i][1]}`).toBeLessThan(0.09));
}

async function open(page, worker = answer) {
  await page.context().route(RUNTIME, script(worker));
  await page.goto("/edit-video");
  const panel = page.locator('main[data-panel="edit-video"]');
  const video = await makeClip(page);
  await expect(panel.getByRole("button", { name: "Choose a video", exact: true })).toBeVisible();
  const button = (name) => panel.getByRole("button", { name, exact: true });
  const choose = () => panel.locator('input[type="file"]').setInputFiles(video);
  await choose();
  return { panel, button, choose, note: panel.locator(".ev-note"), cut: panel.locator(".ev-text .cut"), word: (text) => panel.locator(".ev-text span[data-i]", { hasText: text }) };
}

test("@edit-video cuts the filler and the still pause, and the saved file holds only what was kept", async ({ page }) => {
  const { panel, button, note, cut } = await open(page);
  await expect(note).toHaveText("Found 1 filler and 1 long pause.");
  await expect(panel.locator(".ev-text")).toContainText("Welcome um, back 1.7s everybody today. 1.2s · review Goodbye.");
  await expect(panel.locator(".ev-hint")).toContainText("Left 1 possible cut alone to protect speech.");
  await button("Remove fillers").click();
  await expect(cut).toHaveText(["um,"]);
  await button("Shorten pauses").click();
  await expect(cut).toHaveText(["um,", "1.7s"]);
  await expect(button("Remove fillers")).toBeDisabled();
  await expect(button("Shorten pauses")).toBeDisabled();

  // The note carries the previous length at every width.
  for (const width of [320, 390, 481, 1280]) {
    await page.setViewportSize({ width, height: 760 });
    await expect(note).toHaveText("Shortened 1 pause. Now 0:08.7 (was 0:10.4).");
    expect(await note.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }

  // Kept: 0 to 1, 1.6 to 3.15 and 4.85 to 11. The picture changes at 2, 6 and 8.75 in the original.
  const bytes = await download(page, button("Save video"), SAVED_NAME);
  await expect(note).toHaveText("Saved. Your video is 0:08.7 long.");
  const saved = await inspect(page, bytes, [0.5, 1.3, 1.5, 3.6, 3.8, 6.35, 6.55, 8.5]);
  expect(Math.abs(saved.duration - 8.7)).toBeLessThan(0.1);
  expectSound(saved.heard, [[400, 1], [800, 1.4], [0, 0.3], [1000, 1.5], [1200, 1.5], [0, 1.5], [1400, 1.5]]);
  [60, 60, 120, 120, 180, 180, 230, 230].forEach((gray, i) => expect(Math.abs(saved.grays[i] - gray), `picture ${i} is ${saved.grays[i]}, not ${gray}`).toBeLessThan(12));

  // Saving the same cut again hands over the same file without making it again.
  const again = await download(page, button("Save video"), SAVED_NAME);
  expect(again.equals(bytes)).toBe(true);
});

test("@edit-video @keyboard Clean up video does both cleanups in one step at 320 px, and the saved file matches", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  const { panel, button, note, cut, word } = await open(page);
  await expect(note).toHaveText("Found 1 filler and 1 long pause.");
  const names = ["Clean up video", "Remove fillers", "Shorten pauses"];
  const [clean, fillers, pauses] = await Promise.all(names.map(async (name) => {
    await expect(button(name)).toBeEnabled();
    const box = await button(name).boundingBox();
    expect(box.height, name).toBeGreaterThanOrEqual(44);
    expect(await button(name).evaluate((node) => node.scrollWidth <= node.clientWidth), `${name} fits its button`).toBe(true);
    return box;
  }));
  // The one action leads on its own row. Its two halves share the next one.
  expect(clean.width).toBeGreaterThan(fillers.width + pauses.width);
  expect(fillers.y).toBeGreaterThanOrEqual(clean.y + clean.height);
  expect(Math.abs(fillers.y - pauses.y)).toBeLessThan(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);

  // An edit made first survives the single Undo.
  await word("everybody").dblclick();
  await button("Delete").click();
  await button("Clean up video").click();
  await expect(cut).toHaveText(["um,", "1.7s", "everybody"]);
  await expect(note).toHaveText(/^Cleaned up 1 filler and 1 pause\. Now 0:07\.\d \(was 0:09\.\d\)\.$/);
  for (const name of names) await expect(button(name)).toBeDisabled();
  await button("Undo").click();
  await expect(cut).toHaveText(["everybody"]);
  for (const name of names) await expect(button(name)).toBeEnabled();
  await button("Undo").click();
  await expect(cut).toHaveCount(0);

  // From the keyboard, focus moves on to Play and the shortcuts still work.
  await button("Clean up video").focus();
  await page.keyboard.press("Enter");
  await expect(cut).toHaveText(["um,", "1.7s"]);
  await expect(button("Play")).toBeFocused();
  // Double-clicking everybody sought to that word. Redo should keep that position.
  const clock = panel.locator(".timecode");
  await expect(clock).toHaveText("0:02 / 0:08");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(cut).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(cut).toHaveText(["um,", "1.7s"]);
  await expect(clock).toHaveText("0:02 / 0:08");

  // The same moments as Remove fillers and Shorten pauses: 0 to 1, 1.6 to 3.15 and 4.85 to 11.
  const bytes = await download(page, button("Save video"), SAVED_NAME);
  await expect(note).toHaveText("Saved. Your video is 0:08.7 long.");
  const saved = await inspect(page, bytes, []);
  expect(Math.abs(saved.duration - 8.7)).toBeLessThan(0.1);
  expectSound(saved.heard, [[400, 1], [800, 1.4], [0, 0.3], [1000, 1.5], [1200, 1.5], [0, 1.5], [1400, 1.5]]);
});

test("@edit-video @keyboard deletes, restores, undoes and redoes words chosen by hand", async ({ page }) => {
  const { panel, button, note, cut, word } = await open(page);
  await expect(button("Undo")).toBeDisabled();
  await expect(button("Delete")).toBeDisabled();
  await word("everybody").dblclick();
  await button("Delete").click();
  await expect(cut).toHaveText(["everybody"]);
  await expect(note).toHaveText(/^Cut 1 word\. Now 0:09\.\d \(was 0:11\.0\)\.$/);
  await button("Undo").click();
  await expect(cut).toHaveCount(0);
  await expect(note).toHaveText(/^Undone\. Now 0:11\.0 \(was 0:09\.\d\)\.$/);
  await button("Redo").click();
  await expect(cut).toHaveText(["everybody"]);
  await word("Goodbye.").dblclick();
  await page.keyboard.press("Backspace");
  await expect(cut).toHaveText(["everybody", "Goodbye."]);
  await expect(button("Redo")).toBeDisabled();
  // One click puts back only the word clicked.
  await page.waitForTimeout(600); // Longer than a double click, so this is a click of its own.
  await word("everybody").click();
  await expect(cut).toHaveText(["Goodbye."]);
  await expect(note).toHaveText(/^Put back 1 word\. Now 0:09\.\d \(was 0:0\d\.\d\)\.$/);

  const bytes = await download(page, button("Save video"), SAVED_NAME);
  const { heard } = await inspect(page, bytes, []);
  expect(heard.map(([tone]) => tone).filter(Boolean)).toEqual([400, 600, 800, 1000, 1200]);

  // Typing changes nothing, and cutting every word leaves nothing to save.
  const text = panel.locator(".ev-text"), before = await text.textContent();
  await text.press("ControlOrMeta+a");
  await page.keyboard.type("x");
  expect(await text.textContent()).toBe(before);
  await text.press("ControlOrMeta+a");
  await page.keyboard.press("Backspace");
  await expect(note).toHaveText("Nothing left to save. Put some words back.");
  await expect(button("Save video")).toBeDisabled();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(cut).toHaveText(["Goodbye."]);
  await expect(button("Save video")).toBeEnabled();
});

test("@edit-video a delayed pointer release cannot move the start of the next drag", async ({ page }) => {
  const { panel, cut } = await open(page);
  const selections = await panel.locator(".ev-text").evaluate(async node => {
    const words = node.querySelectorAll("[data-i]");
    const pointer = type => node.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: "mouse" }));
    const settled = () => new Promise(resolve => setTimeout(resolve, 0));
    node.focus();
    // Both events arrive before the previous release has had its turn.
    pointer("pointerup");
    pointer("pointerdown");
    const selection = getSelection();
    selection.setBaseAndExtent(words[0].firstChild, 2, words[1].firstChild, 1);
    await settled();
    const dragging = selection.toString();
    selection.extend(words[2].firstChild, 2);
    pointer("pointerup");
    await settled();
    return [dragging, selection.toString()];
  });
  expect(selections).toEqual(["lcome u", "Welcome um, back"]);
  await page.keyboard.press("Backspace");
  await expect(cut).toHaveText(["Welcome", "um,", "back"]);
});

test("@edit-video @keyboard holding Backspace makes one cut, and a new press or a moved caret makes another", async ({ page }) => {
  const { button, cut, word } = await open(page);
  const hold = () => page.keyboard.down("Backspace"); // Again before up() is a repeat.
  await button("Remove fillers").click();
  // Held across a filler that was already cut. One click puts the whole phrase back.
  await word("back").click();
  await hold();
  await hold();
  await page.keyboard.up("Backspace");
  await expect(cut).toHaveText(["Welcome", "um,", "back"]);
  await word("um,").click();
  await expect(cut).toHaveCount(0);

  // Two presses are two cuts.
  await word("today.").click();
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  await expect(cut).toHaveText(["everybody", "today."]);
  await page.waitForTimeout(600); // Longer than a double click, so this is a click of its own.
  await word("today.").click();
  await expect(cut).toHaveText(["everybody"]);

  // Moving the caret with the key still down starts again, and leaves the filler's cut alone.
  await button("Remove fillers").click();
  await word("back").click();
  await hold();
  await word("Welcome").click();
  await hold();
  await page.keyboard.up("Backspace");
  await expect(cut).toHaveText(["Welcome", "um,", "back", "everybody"]);
  await word("um,").click();
  await expect(cut).toHaveText(["Welcome", "back", "everybody"]);
});

test("@edit-video the preview plays past the cuts", async ({ page }) => {
  const { panel, button } = await open(page);
  await button("Remove fillers").click();
  await button("Shorten pauses").click();
  await expect(panel.locator(".timecode")).toHaveText("0:00 / 0:08");
  await page.evaluate(() => {
    window.shown = [];
    const look = () => {
      const video = document.querySelector(".ev-stage video.on");
      if (video && !video.paused && !video.seeking && !video.muted) window.shown.push(video.currentTime);
      requestAnimationFrame(look);
    };
    look();
  });
  await button("Play").click();
  await expect(button("Pause")).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.shown.some((t) => t > 5.5)), { timeout: 20_000 }).toBe(true);
  await button("Pause").click();
  await expect(button("Play")).toBeVisible();
  const shown = await page.evaluate(() => window.shown);
  // A tenth of a second on each side, because the page looks once per frame.
  expect(shown.filter((t) => t > 1.1 && t < 1.5 || t > 3.25 && t < 4.75), "heard inside a cut").toEqual([]);
  for (const [from, to] of [[0, 1], [1.6, 3], [5, 5.5]]) expect(shown.some((t) => t > from && t < to), `played ${from} to ${to}`).toBe(true);
});

// A chat scrolls or covers the panel while it plays. Chrome then sends its frame no screen
// refreshes, without calling the page hidden, and the sound carries on. A hidden page can
// have its timers slowed too.
for (const slow of [false, true]) test(`@edit-video the preview skips the cuts without screen refreshes${slow ? " and with slow timers" : ""}`, async ({ page }) => {
  const { panel, button } = await open(page);
  await button("Remove fillers").click();
  await button("Shorten pauses").click();
  await expect(panel.locator(".timecode")).toHaveText("0:00 / 0:08");
  await page.evaluate((slow) => {
    window.shown = [];
    window.requestAnimationFrame = () => 0;
    // What a hidden page can get: every timer waits for the next whole second.
    const later = window.setTimeout;
    if (slow) window.setTimeout = (fn, ms = 0, ...rest) => later(fn, 1000 * Math.ceil((performance.now() + ms) / 1000) - performance.now(), ...rest);
    setInterval(() => {
      const video = document.querySelector(".ev-stage video.on");
      if (video && !video.paused && !video.seeking && !video.muted) window.shown.push(video.currentTime);
    }, 10);
  }, slow);
  await button("Play").click();
  await expect(button("Pause")).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.shown.some((t) => t > 5.5)), { timeout: 20_000 }).toBe(true);
  const shown = await page.evaluate(() => window.shown);
  expect(shown.filter((t) => t > 1.1 && t < 1.5 || t > 3.25 && t < 4.75), "heard inside a cut").toEqual([]);
  for (const [from, to] of [[0, 1], [1.6, 3], [5, 5.5]]) expect(shown.some((t) => t > from && t < to), `played ${from} to ${to}`).toBe(true);
});

test("@edit-video @error a cancelled or failed analysis can be tried again", async ({ page }) => {
  const { panel, button, choose, note } = await open(page, silentWorker);
  await expect(panel.getByText("Reading the words")).toBeVisible();
  await button("Cancel").click();
  await expect(button("Cancel")).toBeHidden();
  await expect(panel.locator(".ev")).toHaveCount(0);

  await page.context().unroute(RUNTIME);
  await page.context().route(RUNTIME, script(failing));
  await choose();
  await expect(panel.getByText("The model stopped. Choose Retry to use the same file.")).toBeVisible();
  await expect(panel.locator(".ev")).toHaveCount(0);

  await page.context().unroute(RUNTIME);
  await page.context().route(RUNTIME, script(answer));
  await button("Retry").click();
  await expect(note).toHaveText("Found 1 filler and 1 long pause.");
});

test("@edit-video @error a cancelled save keeps the cuts and can be saved again", async ({ page }) => {
  // Holds the encoder's last step, so there is always time to cancel.
  await page.addInitScript(() => {
    const flush = VideoEncoder.prototype.flush;
    VideoEncoder.prototype.flush = async function () {
      if (window.holdSave) await new Promise(() => {});
      return flush.call(this);
    };
  });
  const { panel, button, cut } = await open(page);
  await button("Remove fillers").click();
  await page.evaluate(() => { window.holdSave = true; });
  await button("Save video").click();
  await expect(panel.getByText("Making your video")).toBeVisible();
  await button("Cancel").click();
  await expect(button("Cancel")).toBeHidden();
  await expect(cut).toHaveText(["um,"]);
  await page.evaluate(() => { window.holdSave = false; });
  const bytes = await download(page, button("Save video"), SAVED_NAME);
  expect(Math.abs((await inspect(page, bytes, [])).duration - 10.4)).toBeLessThan(0.1);
});

test("@edit-video @site @mobile a finished edit opens Add captions without a download", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  const { panel, button, note } = await open(page);
  await expect(note).toHaveText("Found 1 filler and 1 long pause.");
  const next = panel.locator(".tx-next");
  await expect(next.getByRole("button", { name: "Add captions", exact: true })).toBeVisible();
  await expect(next.getByRole("button", { name: "Reframe", exact: true })).toBeVisible();
  for (const name of ["Add captions", "Reframe"]) {
    const box = await next.getByRole("button", { name, exact: true }).boundingBox();
    expect(box.height, name).toBeGreaterThanOrEqual(44);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);

  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(next.getByRole("button", { name: "Add captions", exact: true })).toBeVisible();

  await panel.locator(".ev-text").press("ControlOrMeta+a");
  await page.keyboard.press("Backspace");
  await expect(note).toHaveText("Nothing left to save. Put some words back.");
  await expect(button("Save video")).toBeDisabled();
  await expect(next.getByRole("button", { name: "Add captions", exact: true })).toBeDisabled();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(button("Save video")).toBeEnabled();
  await expect(next.getByRole("button", { name: "Add captions", exact: true })).toBeEnabled();

  await next.getByRole("button", { name: "Add captions", exact: true }).click();
  await expect(page).toHaveURL(/\/add-captions$/);
  const captions = page.locator('main[data-panel="add-captions"]');
  await expect(captions.locator(".filename")).toHaveText(clip.name);
  const cancel = captions.getByRole("button", { name: "Cancel", exact: true });
  if (await cancel.isVisible()) await cancel.click();
});

test("@edit-video @add-captions keeps just the spoken words on the edited clock without transcribing twice", async ({ page }) => {
  const workers = [];
  page.context().on("request", req => { if (RUNTIME.test(req.url())) workers.push(req.url()); });
  const { panel, button, note } = await open(page);
  await expect(note).toHaveText("Found 1 filler and 1 long pause.");
  // The input container already includes AAC padding. Measure the actual
  // change in duration against the same clock a person sees on the player.
  const original = panel.locator(".ev-stage video").first();
  await expect.poll(() => original.evaluate(v => v.duration)).toBeGreaterThan(0);
  const before = await original.evaluate(v => v.duration);
  await button("Clean up video").click();
  await expect(panel.locator(".ev-text .cut")).toHaveText(["um,", "1.7s"]);
  await button("Add captions").click();
  const captions = page.locator('main[data-panel="add-captions"]');
  await captions.getByRole("button", { name: "Edit text" }).click();
  const fields = captions.locator(".cc-transcript textarea");
  expect(await fields.evaluateAll(items => items.map(field => field.value).join(" ")))
    .toBe("Welcome back everybody today. Goodbye.");
  await fields.last().press("End");
  // Goodbye starts at 9.5 s, after a 0.6 s filler and 1.7 s of silence were cut.
  const video = captions.locator("video");
  await expect.poll(() => video.evaluate(v => v.currentTime)).toBeCloseTo(7.24, 2);
  expect(before - await video.evaluate(v => v.duration)).toBeCloseTo(2.3, 1);
  expect(workers).toHaveLength(1);
});

test("@edit-video @add-captions an open caption edit still saves after the source is cleared", async ({ page }) => {
  await page.clock.install();
  const { button, note } = await open(page);
  await expect(note).toHaveText("Found 1 filler and 1 long pause.");
  await button("Clean up video").click();
  await button("Add captions").click();
  const captions = page.locator('main[data-panel="add-captions"]');
  await captions.getByRole("button", { name: "Edit text" }).click();
  const field = captions.locator(".cc-transcript textarea").first();
  await field.fill("Welcome back everyone today.");

  await page.goBack();
  await button("Start over").click();
  await page.getByRole("button", { name: "Discard edits" }).click();
  await expect(button("Try a sample")).toBeVisible();
  // Outlive the grace period for copying a download. The caption editor
  // reads the original file again when it burns in these corrections.
  await page.clock.fastForward(120000);
  await page.goForward();
  await expect(field).toHaveValue("Welcome back everyone today.");
  const bytes = await download(page, captions.getByRole("button", { name: "Save video", exact: true }), /-edited-captioned\.(mp4|webm)$/);
  const saved = await inspect(page, bytes, []);
  expect(Math.abs(saved.duration - 8.7)).toBeLessThan(0.1);
  expectSound(saved.heard, [[400, 1], [800, 1.4], [0, 0.3], [1000, 1.5], [1200, 1.5], [0, 1.5], [1400, 1.5]]);
});

test("@edit-video @mobile short-screen progress leaves the picker clear and Cancel steady", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  // Hold each real meter state until the page has measured it, even on a slow machine.
  await page.context().route(RUNTIME, script(`
    self.onmessage = () => {
      const steps = new BroadcastChannel("speech-progress");
      steps.onmessage = ({ data }) => self.postMessage({ message: { type: "progress", ...data } });
      self.postMessage({ message: { type: "progress", label: "Loading the speech model in your browser", fraction: 0.01 } });
    };`));
  await page.goto("/edit-video");
  const panel = page.locator('[data-panel="edit-video"]');
  const sample = panel.getByRole("button", { name: "Try a sample" });
  const cancel = panel.getByRole("button", { name: "Cancel", exact: true });
  await expect(sample).toBeInViewport({ ratio: 1 });
  const release = Promise.withResolvers();
  await page.route("**/examples/speech/v1/af_heart-draft.mp3", async route => {
    await release.promise;
    await route.fallback();
  }, { times: 1 });
  try {
    await sample.tap();
    await expect(cancel).toBeInViewport({ ratio: 1 });
    await cancel.tap();
    await expect(sample).toBeVisible();
  } finally {
    release.resolve();
  }
  // The sample has prepared words. Choose a video to start the speech worker.
  const picker = page.waitForEvent("filechooser");
  await panel.getByRole("button", { name: "Choose a video", exact: true }).tap();
  await (await picker).setFiles("public/examples/story.mp4");
  const meter = panel.locator(".td-meter");
  await expect(meter).toContainText("Loading the speech model", { timeout: 60_000 });
  const boxes = [];
  async function measure() {
    await expect(cancel).toBeInViewport({ ratio: 1 });
    boxes.push(await cancel.boundingBox());
    const card = await panel.locator(".activity").boundingBox();
    const pick = await panel.locator(".pick").boundingBox();
    expect(pick.y + pick.height).toBeLessThanOrEqual(card.y);
    expect.soft(await panel.locator(".example").isVisible(), "sample under progress").toBe(false);
  }
  await measure();
  for (const step of [
    { transfer: { received: 120_000_000, total: 580_000_000 } },
    { label: "Reading the words", fraction: 0.5 },
    { label: "Checking for laughter and overlapping voices", fraction: 0.9 },
  ]) {
    await page.evaluate(message => {
      const channel = new BroadcastChannel("speech-progress");
      channel.postMessage(message);
      channel.close();
    }, step);
    await expect(meter).toContainText(step.label ?? "Downloading model");
    await measure();
  }
  for (const edge of ["x", "y", "width", "height"]) {
    const values = boxes.map(box => box[edge]);
    expect.soft(Math.max(...values) - Math.min(...values), edge).toBeLessThanOrEqual(0.5);
  }
  await cancel.tap();
  await expect(cancel).toBeHidden();
  await expect(sample).toBeVisible();
  await sample.tap({ trial: true });
});
