import { capture } from "./capture-metrics.mjs";
import { test, expect, download, wav } from "./fixture.mjs";
import { validEvent } from "../../src/worker/event-schema.js";

// Deterministic full underrun. A mocked inference worker holds chosen sentences
// until the test releases them; everything else is real: SpeechQueue, the
// AudioContext clock, transport state, WAV encoder and download. Requests that
// leave loopback are refused and fail the test.
const draft = "Amber gulls circled the pier. Rain tapped the tin roof. A ferry horn sounded twice. " +
  "Lanterns flickered along the quay. The harbor finally fell quiet.";
// Distinct lengths, so each scheduled buffer identifies its sentence.
const seconds = [1, 1.5, 1.25, 1.75, 2];
// Sentence indexes the worker holds until released. The rest reply after 20 ms.
// The first is held until the queue's clock runs, so streaming starts at once.
const held = [0, 1, 2, 4];
const played = n => seconds.slice(0, n).reduce((a, b) => a + b, 0);

async function openHeldArticle(page) {
  await page.addInitScript(({ seconds, held }) => {
    // Hold preparation until Play so transfer milestones belong to this run.
    Object.defineProperty(navigator,"connection",{value:{saveData:true}});
    localStorage.setItem("td-sound", "off");
    localStorage.setItem("td-metrics-v1", "on");
    localStorage.setItem("tooldrawer:voice-model", "small");
    window.voiceLog = [];
    window.arrivals = [];
    window.requests = 0;
    window.stops = 0;
    window.AudioContext = class extends AudioContext {
      constructor(...args) {
        super(...args);
        if (this.sampleRate === 24000) window.voiceCtx = this;
      }
    };
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (at = 0, ...rest) {
      if (this.buffer?.duration >= 1) {
        const entry = { at, seconds: this.buffer.duration, now: this.context.currentTime, ended: null };
        voiceLog.push(entry);
        this.addEventListener("ended", () => { entry.ended = this.context.currentTime; });
      }
      return start.call(this, at, ...rest);
    };
    const stop = AudioBufferSourceNode.prototype.stop;
    AudioBufferSourceNode.prototype.stop = function (...args) {
      if (this.buffer?.duration >= 1) stops++;
      return stop.apply(this, args);
    };
    const source = `
      const seconds=${JSON.stringify(seconds)}, held=${JSON.stringify(held)}, waiting=[];
      let next=0;
      const reply=k=>{
        const pcm=Int16Array.from({length:Math.round(seconds[k]*24000)},(_,i)=>Math.round(Math.sin(i/(9+k))*12000));
        postMessage({result:{audio:new Uint8Array(pcm.buffer),peaks:new Float32Array(seconds[k]*200).fill(.3),sampling_rate:24000}});
      };
      postMessage({started:true});
      onmessage=({data})=>{
        if(data.release)return reply(waiting.shift());
        if(data.input?.prepare){
          for (const mb of [1,24,26,49,70,92]) postMessage({progress:{phase:"download",mb,gpu:false}});
          postMessage({progress:{phase:"ready",gpu:false}});
          return postMessage({result:{}});
        }
        const k=next++;
        if(held.includes(k))waiting.push(k);
        else setTimeout(()=>reply(k),20);
      };`;
    window.Worker = class extends Worker {
      constructor(url, options) {
        const mock = options?.name === "ToolDrawer inference";
        if (mock) url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
        super(url, options);
        if (!mock) return;
        window.inference = this;
        const send = this.postMessage;
        this.postMessage = (message, transfer) => {
          if (message?.input && !message.input.prepare) requests++;
          return send.call(this, message, transfer);
        };
        this.addEventListener("message", ({ data }) => {
          if (data.result?.audio) arrivals.push(window.voiceCtx?.currentTime ?? null);
        });
      }
    };
  }, { seconds, held });

  await page.goto("/voice");
  await page.locator("#v-editBtn").click();
  await page.locator("#v-editor").fill(draft);
  await page.locator("#v-editBtn").click();
}

test("@voice full underrun while synthesizing resumes from the queue before generation ends", async ({ page }) => {
  const events = await capture(page);
  const external = [];
  await page.context().route(url => !["127.0.0.1", "localhost"].includes(url.hostname), route => {
    external.push(new URL(route.request().url()).origin);
    return route.abort();
  });
  await openHeldArticle(page);
  const play = page.locator("#v-playBtn"), save = page.locator("#v-wavBtn"), wave = page.locator("#v-wave");
  const pending = () => page.evaluate(() => requests - arrivals.length);
  const finished = () => events.some(e => e.event === "run_finished");

  // Every scheduled phrase has ended and the next is still being synthesized.
  async function underrun(count) {
    await page.waitForFunction(n => voiceLog.length === n && voiceLog.every(x => x.ended !== null), count, { timeout: 20_000 });
    // Hold the silence on the audio clock so the stall is real, not a race.
    await page.waitForFunction(() => voiceCtx.currentTime > Math.max(...voiceLog.map(x => x.ended)) + .3);
    expect(await page.evaluate(() => voiceLog.length)).toBe(count);
    expect(await pending()).toBe(1);
    await expect(play).toHaveAccessibleName("Buffering");
    await expect(save).toBeDisabled();
    expect(Number(await wave.getAttribute("aria-valuenow"))).toBeLessThanOrEqual(played(count));
    expect(finished()).toBe(false);
  }

  // Recovery: the arriving phrase goes on the live clock while synthesis continues.
  async function recover(k) {
    await page.evaluate(() => inference.postMessage({ release: true }));
    await page.waitForFunction(n => voiceLog.length > n, k, { timeout: 5_000 });
    const [entry, arrived] = await page.evaluate(n => [voiceLog[n], arrivals[n]], k);
    expect(entry.seconds).toBeCloseTo(seconds[k], 4);
    expect(entry.at).toBeGreaterThanOrEqual(entry.now);
    expect(entry.at - arrived).toBeLessThan(.5);
    await expect(play).toHaveAccessibleName("Pause");
    await expect(play).toBeEnabled();
    await expect.poll(async () => Number(await wave.getAttribute("aria-valuenow"))).toBeGreaterThan(played(k) + .1);
  }

  await play.click();
  await page.waitForFunction(() => requests === 1 && window.voiceCtx?.state === "running");
  expect(await page.evaluate(() => voiceLog.length)).toBe(0);
  await page.evaluate(() => inference.postMessage({ release: true }));
  // Streaming starts after the first sentence while the second is synthesizing.
  await page.waitForFunction(() => voiceLog.length === 1 && requests === 2);
  await underrun(1);
  await recover(1);
  expect(await pending()).toBe(1);
  expect(finished()).toBe(false);

  await underrun(2);
  await recover(2);
  // Sentence 4 follows without a gap; the last sentence is still held.
  await page.waitForFunction(() => voiceLog.length === 4);
  expect(await pending()).toBe(1);
  await expect(save).toBeDisabled();
  expect(finished()).toBe(false);

  await page.evaluate(() => inference.postMessage({ release: true }));
  await expect(save).toBeEnabled();
  await page.waitForFunction(n => voiceLog.length === n && voiceLog.every(x => x.ended !== null), seconds.length, { timeout: 20_000 });
  await expect(play).toHaveAccessibleName("Play");

  // Each sentence played once, in order, never in the past and never overlapping.
  const log = await page.evaluate(() => voiceLog);
  expect(log).toHaveLength(seconds.length);
  for (const [i, x] of log.entries()) {
    expect(x.seconds).toBeCloseTo(seconds[i], 4);
    expect(x.at).toBeGreaterThanOrEqual(x.now);
    if (i) expect(x.at).toBeGreaterThanOrEqual(log[i - 1].at + log[i - 1].seconds - 1e-3);
  }
  // Both underruns are real gaps; phrases already buffered stay gapless.
  expect(log[1].at - log[0].at - log[0].seconds).toBeGreaterThan(.3);
  expect(log[2].at - log[1].at - log[1].seconds).toBeGreaterThan(.3);
  expect(log[3].at).toBeCloseTo(log[2].at + log[2].seconds, 3);
  expect(log[4].at).toBeCloseTo(log[3].at + log[3].seconds, 3);
  expect(await page.evaluate(() => stops)).toBe(0);
  // The queue recovered on its own; the finished take never played in parallel.
  expect(await page.evaluate(() => mediaLog.filter(e => e.event === "playing" && e.source === "blob"))).toEqual([]);

  expect(wav(await download(page, save, /\.wav$/))).toBeCloseTo(played(seconds.length), 3);
  await expect.poll(finished).toBe(true);
  const run = events.find(e => e.event === "run_started").run;
  expect(events.find(e => e.event === "run_finished")).toMatchObject({ action: "ready", chunks: seconds.length });
  const ready = events.find(e => e.event === "run_finished");
  const loads = events.filter(e => e.event === "voice_load" && e.run === run);
  expect(loads.filter(e => e.action === "progress").map(e => e.load_pct)).toEqual([25,50,75]);
  expect(loads.at(-1)).toMatchObject({action:"ready",load_pct:100,mb:92});
  expect(events.filter(e => e.event === "playback" && ["stalled","recovered"].includes(e.action)).map(e => e.action))
    .toEqual(["stalled","recovered","stalled","recovered"]);
  const recoveries = events.filter(e=>e.action==="recovered");
  expect(recoveries.reduce((sum,e)=>sum+e.stall_ms,0)).toBe(ready.stall_ms);
  expect(ready.generation_pct).toBeGreaterThan(0);
  expect(ready.stalls).toBe(2);
  expect(ready.stall_ms).toBeGreaterThanOrEqual(550);
  expect(ready.app_build).toMatch(/^[a-f0-9]{12}$/);
  const starts = events.filter(e => e.event === "playback" && e.action === "started");
  expect(starts).toHaveLength(1);
  expect(starts[0]).toMatchObject({ player: "stream", run });
  for (const e of events) expect(validEvent(e), JSON.stringify(e)).toBe(true);
  expect(JSON.stringify(events)).not.toMatch(/gulls|ferry|harbor/);
  expect(external).toEqual([]);
});

for (const paused of [false, true]) test("@voice @mobile iPhone finishes streaming into native audio " +
    (paused ? "without overriding pause" : "without restarting"), async ({page}) => {
  await capture(page);
  await page.addInitScript(() => Object.defineProperty(navigator, "userAgent", { value: "iPhone" }));
  await openHeldArticle(page);
  const play = page.locator("#v-playBtn");
  await play.click();
  await page.waitForFunction(() => window.voiceCtx?.state === "running");
  for (const index of [0, 1, 2]) {
    await page.waitForFunction(n => requests === n + 1, index);
    await page.evaluate(() => inference.postMessage({ release: true }));
  }
  await page.waitForFunction(() => voiceLog.length === 4 && requests === 5 && voiceCtx.currentTime > .45);
  if (paused) await play.click();
  const before = await page.evaluate(() => voiceCtx.currentTime - voiceLog[0].at);
  await page.evaluate(() => inference.postMessage({ release: true }));
  await page.waitForFunction(() => player.src.startsWith("blob:") && player.readyState >= 3);
  if (paused) {
    await expect(play).toHaveAccessibleName("Play");
    expect(await page.evaluate(() => player.paused)).toBe(true);
    await play.click();
  }
  await page.waitForFunction(() => !player.paused && player.currentTime > 0);
  const offset = await page.evaluate(() => player.currentTime);
  expect(offset).toBeGreaterThan(before - .15);
  expect(offset).toBeLessThan(before + 1);
  await expect(play).toHaveAccessibleName("Pause");
  await page.waitForFunction(t => player.currentTime > t + .3, offset);
});

// What the person sees of their place: the clock, the slider and the lit words.
const place = page => page.evaluate(() => {
  const wave = document.querySelector("#v-wave");
  return {
    clock: document.querySelector("#v-cur").textContent,
    now: Number(wave.getAttribute("aria-valuenow")),
    spoken: wave.getAttribute("aria-valuetext").split(" of ")[0],
    active: [...document.querySelectorAll("#v-reader .sent.active")].map(node => Number(node.dataset.i)),
    lit: [...document.querySelectorAll("#v-reader .w.on")].map(node => node.textContent).join(" "),
    past: document.querySelectorAll("#v-reader .sent.past").length,
  };
});
const START = { clock: "0:00", now: 0, spoken: "0:00", active: [], lit: "", past: 0 };
const release = page => page.evaluate(() => inference.postMessage({ release: true }));
const reached = (page, at) => page.waitForFunction(t =>
  Number(document.querySelector("#v-wave").getAttribute("aria-valuenow")) >= t, at);

// Play until only the last sentence is still being made.
async function playToLast(page, before = 0) {
  await page.locator("#v-playBtn").click();
  for (const index of [0, 1, 2]) {
    await page.waitForFunction(n => requests === n, before + index + 1);
    if (!index) await page.waitForFunction(() => window.voiceCtx?.state === "running");
    await release(page);
  }
  await page.waitForFunction(n => requests === n, before + seconds.length);
}

// Pause inside the third sentence while the last one is still being made.
async function pauseBeforeLast(page) {
  await openHeldArticle(page);
  await playToLast(page);
  // Click inside the page, so a busy machine cannot let the pause slip into a later sentence.
  await page.waitForFunction(() => {
    if (Number(document.querySelector("#v-wave").getAttribute("aria-valuenow")) < 3) return false;
    document.querySelector("#v-playBtn").click();
    return true;
  });
  await expect(page.locator("#v-playBtn")).toHaveAccessibleName("Play");
  await expect(page.locator("#v-wavBtn")).toBeDisabled();
  const held = await place(page);
  expect(held).toMatchObject({ clock: "0:03", spoken: "0:03", active: [2], past: 2 });
  expect(held.lit).toMatch(/^A ferry/);
  return held;
}

// Every slider value, including any replaced before the next paint.
const watchSlider = page => page.evaluate(() => {
  const wave = document.querySelector("#v-wave");
  window.sliderValues = [];
  new MutationObserver(rows => {
    for (const row of rows) sliderValues.push(Number(row.oldValue));
  }).observe(wave, { attributeFilter: ["aria-valuenow"], attributeOldValue: true });
});

test("@voice pausing before generation ends keeps the clock and word, then resumes and saves", async ({ page }) => {
  await capture(page);
  const held = await pauseBeforeLast(page);
  const play = page.locator("#v-playBtn"), save = page.locator("#v-wavBtn");
  await watchSlider(page);
  await release(page);
  await expect(save).toBeEnabled();
  expect(await place(page)).toEqual(held);
  await page.waitForTimeout(500);
  expect(await place(page)).toEqual(held);
  await expect(play).toHaveAccessibleName("Play");
  const at = await page.evaluate(() => ({ time: player.currentTime, paused: player.paused, moves: sliderValues }));
  expect(at).toMatchObject({ paused: true, moves: [] });
  expect(Math.abs(at.time - held.now)).toBeLessThan(.15);

  // Saving takes the whole script and leaves the place alone.
  expect(wav(await download(page, save, /\.wav$/))).toBeCloseTo(played(seconds.length), 3);
  expect(await place(page)).toEqual(held);

  await play.click();
  await page.waitForFunction(() => mediaLog.some(e => e.event === "playing" && e.source === "blob"));
  const resumed = await page.evaluate(() => mediaLog.find(e => e.event === "playing" && e.source === "blob").time);
  expect(resumed).toBeGreaterThan(at.time - .05);
  expect(resumed).toBeLessThan(at.time + .5);
  await page.waitForFunction(() => player.ended, null, { timeout: 15_000 });
  await expect(play).toHaveAccessibleName("Play");
  expect(await place(page)).toMatchObject({ now: played(seconds.length), active: [4], past: 4 });
  expect(await page.evaluate(() => Math.min(...sliderValues))).toBeGreaterThanOrEqual(held.now);
});

test("@voice generation ending mid-playback never moves the slider back", async ({ page }) => {
  await capture(page);
  await openHeldArticle(page);
  await playToLast(page);
  await reached(page, 1);
  await watchSlider(page);
  await release(page);
  await expect(page.locator("#v-wavBtn")).toBeEnabled();
  await expect(page.locator("#v-playBtn")).toHaveAccessibleName("Pause");
  await page.waitForFunction(() => sliderValues.length > 5);
  const values = await page.evaluate(() => sliderValues);
  expect(values).toEqual([...values].sort((a, b) => a - b));
});

test("@voice @keyboard seeking after a pause during generation starts from the held place", async ({ page }) => {
  await capture(page);
  const held = await pauseBeforeLast(page);
  // Five seconds on is not made yet, and neither is the last sentence.
  const wave = page.locator("#v-wave"), play = page.locator("#v-playBtn");
  await page.keyboard.press("ArrowRight");
  await page.locator("#v-reader .sent").nth(4).click({ force: true });
  expect(await place(page)).toEqual(held);
  // Back goes to the start and stays paused. A sentence that is ready plays.
  await page.keyboard.press("ArrowLeft");
  expect(await place(page)).toMatchObject({ clock: "0:00", now: 0 });
  await expect(play).toHaveAccessibleName("Play");
  await page.locator("#v-reader .sent").nth(2).click();
  await expect(play).toHaveAccessibleName("Pause");
  await page.waitForFunction(at => {
    if (Number(document.querySelector("#v-wave").getAttribute("aria-valuenow")) < at) return false;
    document.querySelector("#v-playBtn").click();
    return true;
  }, held.now);
  Object.assign(held, await place(page));
  expect(held).toMatchObject({ clock: "0:03", active: [2], past: 2 });
  await release(page);
  await expect(page.locator("#v-wavBtn")).toBeEnabled();
  await wave.focus();
  await wave.press("ArrowLeft");
  const back = await place(page);
  expect(back).toMatchObject({ clock: "0:02", active: [1], past: 1 });
  expect(Math.abs(back.now - (held.now - 1))).toBeLessThan(.15);
  await wave.press("End");
  expect(await place(page)).toMatchObject({ clock: "0:07", now: 7.5, active: [4], past: 4 });
  await wave.press("Home");
  expect(await place(page)).toMatchObject({ clock: "0:00", now: 0, active: [0], past: 0 });
  await expect(play).toHaveAccessibleName("Play");
  await page.locator("#v-reader .sent").nth(3).click();
  await expect(play).toHaveAccessibleName("Pause");
  await page.waitForFunction(t => !player.paused && player.currentTime > t, played(3) + .05);
  expect(await place(page)).toMatchObject({ active: [3], past: 3 });
});

test("@voice cancelling a paused generation clears the place and a restart begins at zero", async ({ page }) => {
  await capture(page);
  await pauseBeforeLast(page);
  await page.locator("#v-cancel").click();
  await expect.poll(() => place(page)).toEqual(START);
  await page.waitForTimeout(300);
  expect(await place(page)).toEqual(START);

  await watchSlider(page);
  // The four sentences that were ready are kept, so only the last one is made
  // again. The stand-in voice starts over too and gives it its first clip.
  const before = await page.evaluate(() => requests);
  await page.locator("#v-playBtn").click();
  await page.waitForFunction(n => requests === n, before + 1);
  await release(page);
  await expect(page.locator("#v-wavBtn")).toBeEnabled();
  await expect(page.locator("#v-playBtn")).toHaveAccessibleName("Pause");
  await reached(page, .3);
  const values = await page.evaluate(() => sliderValues);
  expect(values[0]).toBe(0);
  expect(values).toEqual([...values].sort((a, b) => a - b));
  expect(wav(await download(page, page.locator("#v-wavBtn"), /\.wav$/))).toBeCloseTo(played(4) + seconds[0], 3);
});

test("@voice editing a paused generation starts the new script at zero", async ({ page }) => {
  await capture(page);
  await pauseBeforeLast(page);
  await page.locator("#v-editBtn").click();
  await page.locator("#v-editor").fill("Copper kettles hummed softly. Morning came at last.");
  await page.locator("#v-editBtn").click();
  await expect.poll(() => place(page)).toEqual(START);
  const before = await page.evaluate(() => requests);
  // Save makes the audio without playing it, so the old place must not carry over.
  const file = download(page, page.locator("#v-wavBtn"), /\.wav$/);
  for (const index of [0, 1]) {
    await page.waitForFunction(n => requests === n, before + index + 1);
    await release(page);
  }
  expect(wav(await file)).toBeCloseTo(played(2), 3);
  expect(await place(page)).toMatchObject({ clock: "0:00", now: 0, active: [0], past: 0 });
  expect(await page.evaluate(() => player.currentTime)).toBe(0);
});
