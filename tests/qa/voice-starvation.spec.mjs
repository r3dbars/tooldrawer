import { capture } from "./capture-metrics.mjs";
import { test, expect, download, wav } from "./fixture.mjs";
import { validEvent } from "../../src/worker/observability.js";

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
