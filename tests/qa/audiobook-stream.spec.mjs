import { capture } from "./capture-metrics.mjs";
import { test, expect, download } from "./fixture.mjs";

// Audiobook chapters play while they render. A scripted inference worker
// returns a distinct tone per sentence after a set delay. The real chapter
// player, Web Audio clock, WAV encoder and downloads are used.
const BOOK = "Chapter one. The ferry left the north pier at seven. Gulls followed it past the breakwater. " +
  "A girl counted the buoys aloud. Her brother kept the tally on a napkin. The fog lifted by the second bell. " +
  "Chapter two. The island market opened late. Nobody minded the wait. " +
  "Chapter three. They sailed home under a copper sky. The napkin said forty one.";
const CHAPTERS = [
  ["Chapter one.", "The ferry left the north pier at seven.", "Gulls followed it past the breakwater.",
    "A girl counted the buoys aloud.", "Her brother kept the tally on a napkin.", "The fog lifted by the second bell."],
  ["Chapter two.", "The island market opened late.", "Nobody minded the wait."],
  ["Chapter three.", "They sailed home under a copper sky.", "The napkin said forty one."],
];
// One to two seconds of a sentence-specific tone, 24 kHz, 16-bit.
function tone(text) {
  const length = 24000 + (text.length % 5) * 6000, step = 7 + (text.length % 9);
  return Int16Array.from({ length }, (_, i) => Math.round(Math.sin(i / step) * 12000));
}
const PAUSE = Math.round(24000 * 0.18);
const seconds = text => (tone(text).length + PAUSE) / 24000;
// The chapter WAV the encoder must produce: each sentence, then a pause.
function chapterWav(sentences) {
  const pcm = sentences.flatMap(s => [Buffer.from(tone(s).buffer), Buffer.alloc(PAUSE * 2)]);
  const data = Buffer.concat(pcm), head = Buffer.alloc(44);
  head.write("RIFF", 0); head.writeUInt32LE(36 + data.length, 4); head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(24000, 24); head.writeUInt32LE(48000, 28); head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34); head.write("data", 36); head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

async function open(page, delays) {
  const events = await capture(page);
  await page.addInitScript(([delays, toneSource]) => {
    localStorage.setItem("td-sound", "off");
    localStorage.setItem("td-metrics-v1", "on");
    window.renders = [];
    window.voices = [];
    window.schedule = [];
    // Sources scheduled on the audio clock, and those not yet ended or stopped.
    window.live = new Set();
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (at, ...rest) {
      schedule.push([at, this.buffer.duration, this.context.currentTime]);
      live.add(this);
      this.addEventListener("ended", () => live.delete(this));
      return start.call(this, at, ...rest);
    };
    window.Worker = class extends Worker {
      constructor(url, options) {
        if (options?.name === "ToolDrawer inference") url = URL.createObjectURL(new Blob([`
          const tone = ${toneSource};
          const delays = ${JSON.stringify(delays)};
          let n = 0;
          postMessage({started:true});
          onmessage = ({data:{input}}) => {
            if (input.prepare) return postMessage({result:{}});
            const pcm = tone(input.text);
            setTimeout(() => postMessage({result:{audio:new Uint8Array(pcm.buffer),peaks:new Float32Array(100).fill(.3),sampling_rate:24000}}),
              delays[Math.min(n++, delays.length - 1)]);
          }`], { type: "text/javascript" }));
        super(url, options);
      }
      postMessage(message, transfer) {
        if (message?.input?.text) {
          renders.push(message.input.text);
          voices.push(message.input.voice);
        }
        return super.postMessage(message, transfer);
      }
    };
  }, [delays, tone.toString()]);
  await page.goto("/audiobook");
  const studio = page.locator('main[data-panel="audiobook"] .studio');
  await studio.getByLabel("Or paste an article to narrate…").fill(BOOK);
  await studio.getByRole("button", { name: "Set up chapters", exact: true }).click();
  await expect(studio.getByText(/^3 chapters ·/)).toBeVisible();
  const decks = studio.getByRole("group", { name: /^Chapter \d$/ });
  const saves = studio.getByRole("button", { name: "Save WAV", exact: true });
  return { studio, decks, saves, events, make: studio.getByRole("button", { name: "Make audiobook", exact: true }) };
}
const done = studio => expect(studio.locator("progress")).toBeHidden({ timeout: 30_000 });
// Before Make audiobook, the start of chapter 1 renders until the forecast
// says it can play at once. Wait for that look-ahead to settle.
async function lookedAhead(page) {
  let last;
  await expect.poll(async () => {
    const now = await page.evaluate(() => renders.length);
    const settled = now > 0 && now === last;
    last = now;
    return settled;
  }, { intervals: [700] }).toBe(true);
  const renders = await page.evaluate(() => renders.slice());
  expect(renders).toEqual(CHAPTERS[0].slice(0, renders.length));
  return renders;
}
// The Make audiobook run's start and its finish, once reported.
function narration(events) {
  const start = events.findLast(e => e.event === "run_started" && e.tool === "audiobook" && e.action === "step");
  return start && events.find(e => e.event === "run_finished" && e.run === start.run);
}

test("@audiobook a chapter plays while it renders, on one clock, and saves the same WAV", async ({ page }) => {
  const { studio, decks, saves, events, make } = await open(page, [250]);
  // Before Make audiobook the start of chapter 1 is rendered once.
  await lookedAhead(page);
  await make.click();
  await expect(decks).toHaveCount(3);
  const deck = decks.first();
  await deck.getByRole("button", { name: "Play" }).click();
  // Narration is audible while chapter 1 is still rendering.
  await expect.poll(() => page.evaluate(() => schedule.length), { timeout: 10_000 }).toBeGreaterThan(0);
  await expect(saves.first()).toBeDisabled();
  const heard = await page.evaluate(() => renders.length);
  expect(heard).toBeLessThan(CHAPTERS[0].length);
  await expect.poll(() => events.some(e => e.event === "ttfv" && e.tool === "audiobook"), { timeout: 10_000 }).toBe(true);
  expect(narration(events), "first audio comes before the narration run finishes").toBeUndefined();
  // Speed changes mid-stream reschedule the rest, so check the clock before it.
  await page.waitForTimeout(600);
  const schedule = await page.evaluate(() => schedule.slice());
  await deck.getByRole("button", { name: "1×" }).click();
  await done(studio);
  // Every sentence was rendered once, chapter 1 first.
  const renders = await page.evaluate(() => renders.slice());
  expect(renders).toEqual(CHAPTERS.flat());
  // Chapter 1's sentences sit back to back on the audio clock.
  expect(schedule.length).toBeGreaterThan(1);
  for (let i = 1; i < schedule.length; i++)
    expect(schedule[i][0]).toBeGreaterThanOrEqual(schedule[i - 1][0] + schedule[i - 1][1] - 0.01);
  // The streamed run reports its gaps: none at this pace.
  await expect.poll(() => narration(events)).toBeTruthy();
  const finished = narration(events);
  expect(finished).toMatchObject({ action: "step_complete", gaps: 0, gap_ms: 0, gap_max_ms: 0 });
  const value = events.find(e => e.event === "ttfv" && e.tool === "audiobook");
  expect(value).toMatchObject({ ttfv_stage: "first_audio", run: finished.run });
  // Playback reports name the stream and time Play to sound.
  const started = events.find(e => e.event === "playback" && e.tool === "audiobook" && e.action === "started");
  expect(started).toMatchObject({ player: "stream" });
  expect(started.ms).toBeGreaterThanOrEqual(0);
  // Pause hands the chapter its WAV at the same place and speed.
  const media = deck.locator("audio");
  await deck.getByRole("button", { name: "Pause" }).click();
  const at = await media.evaluate(a => a.currentTime);
  await expect.poll(() => media.evaluate(a => a.src.startsWith("blob:") && a.readyState > 0)).toBe(true);
  await expect.poll(() => media.evaluate(a => a.currentTime)).toBeCloseTo(at, 1);
  expect(await media.evaluate(a => a.playbackRate)).toBe(1.25);
  await deck.getByRole("button", { name: "Play" }).click();
  await expect.poll(() => media.evaluate((a, at) => !a.paused && a.currentTime > at + 0.1, at)).toBe(true);
  await deck.getByRole("button", { name: "Pause" }).click();
  // After the handoff the same chapter resumes from its WAV.
  await expect.poll(() => events.filter(e => e.event === "playback" && e.tool === "audiobook").map(e => e.action + ":" + e.player))
    .toEqual(expect.arrayContaining(["started:stream", "speed:stream", "paused:stream", "resumed:media", "paused:media"]));
  expect(events.filter(e => e.event === "playback" && e.tool === "audiobook" && e.action === "started")).toHaveLength(1);
  // The exports are exactly the rendered sentences with their pauses.
  for (const [i, sentences] of CHAPTERS.entries())
    expect((await download(page, saves.nth(i), new RegExp("chapter-" + (i + 1) + "\\.wav$"))).equals(chapterWav(sentences))).toBe(true);
  const full = await download(page, studio.getByRole("button", { name: "Save full audiobook" }), /audiobook\.wav$/);
  expect(full.equals(chapterWav(CHAPTERS.flat()))).toBe(true);
});

test("@audiobook Play on a later chapter renders it next and moves on to the following chapter", async ({ page }) => {
  const { studio, decks, saves, events, make } = await open(page, [200]);
  const ahead = await lookedAhead(page);
  await make.click();
  const deck = decks.nth(2);
  await deck.getByRole("button", { name: "Play" }).click();
  await expect(saves.nth(2)).toBeEnabled({ timeout: 15_000 });
  expect(await saves.nth(1).isDisabled()).toBe(true);
  // After the look-ahead (and at most one more chapter 1 sentence already
  // under way), the chapter being heard renders before chapter 2.
  const renders = await page.evaluate(() => renders.slice());
  const third = renders.indexOf(CHAPTERS[2][0]);
  expect(third).toBeLessThanOrEqual(ahead.length + 1);
  expect(renders.slice(third, third + CHAPTERS[2].length)).toEqual(CHAPTERS[2]);
  expect(renders.slice(0, third).every(s => CHAPTERS[0].includes(s))).toBe(true);
  await done(studio);
  expect(await page.evaluate(() => renders.slice().sort())).toEqual(CHAPTERS.flat().sort());
  // Seeking near the end of chapter 3 lets it end and chapter 1 does not start;
  // there is no chapter 4, so playback stops.
  const media = deck.locator("audio");
  const length = CHAPTERS[2].reduce((n, s) => n + seconds(s), 0);
  await expect.poll(() => media.evaluate(a => a.duration)).toBeCloseTo(length, 1);
  await media.evaluate(a => { a.currentTime = a.duration - 0.4; });
  await expect.poll(() => media.evaluate(a => a.paused && a.currentTime > 1)).toBe(true);
  expect(await decks.first().locator("audio").evaluate(a => a.paused)).toBe(true);
  await expect.poll(() => events.some(e => e.event === "ttfv" && e.tool === "audiobook")).toBe(true);
});

test("@audiobook a stream that outruns rendering waits, resumes in place and reports the gap", async ({ page }) => {
  // Fast enough to start after the opening sentences, then slower than speech
  // for the rest of chapter 1.
  const { studio, decks, events, make } = await open(page, [100, 100, 3000, 3000, 3000, 3000, 100]);
  await lookedAhead(page);
  await make.click();
  await decks.first().getByRole("button", { name: "Play" }).click();
  await expect.poll(() => page.evaluate(() => schedule.length), { timeout: 10_000 }).toBeGreaterThan(0);
  await expect(studio.locator("progress")).toBeHidden({ timeout: 60_000 });
  await expect.poll(() => narration(events), { timeout: 15_000 }).toBeTruthy();
  const finished = narration(events);
  expect(finished.action).toBe("step_complete");
  expect(finished.gaps).toBeGreaterThan(0);
  expect(finished.gap_ms).toBeGreaterThan(0);
  expect(finished.gap_max_ms).toBeLessThanOrEqual(finished.gap_ms);
  // The wait is also a stalled and recovered playback report.
  const playback = events.filter(e => e.event === "playback" && e.tool === "audiobook").map(e => e.action + ":" + e.player);
  expect(playback).toEqual(expect.arrayContaining(["started:stream", "stalled:stream", "recovered:stream"]));
  // No sentence was scheduled over another after the wait.
  const schedule = await page.evaluate(() => schedule.slice());
  for (let i = 1; i < schedule.length; i++)
    expect(schedule[i][0]).toBeGreaterThanOrEqual(schedule[i - 1][0] + schedule[i - 1][1] - 0.01);
});

test("@audiobook cancelling a streaming chapter stops every scheduled sentence", async ({ page }) => {
  const { studio, decks, events, make } = await open(page, [300]);
  await lookedAhead(page);
  await make.click();
  await decks.first().getByRole("button", { name: "Play" }).click();
  await expect.poll(() => page.evaluate(() => schedule.length), { timeout: 10_000 }).toBeGreaterThan(1);
  await studio.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(studio.locator(".chapters")).toBeEmpty();
  await expect.poll(() => narration(events)).toBeTruthy();
  expect(narration(events)).toMatchObject({ action: "cancelled", gaps: 0 });
  // Nothing scheduled keeps playing, and nothing new is scheduled.
  await expect.poll(() => page.evaluate(() => live.size)).toBe(0);
  const count = await page.evaluate(() => schedule.length);
  await page.waitForTimeout(800);
  expect(await page.evaluate(() => schedule.length)).toBe(count);
});

test("@audiobook a narrator change before Make audiobook renders the opening again in the new voice", async ({ page }) => {
  const { studio, events, make } = await open(page, [150]);
  const before = (await lookedAhead(page)).length;
  await studio.getByRole("combobox", { name: "Narrator" }).selectOption("af_bella");
  await expect.poll(() => page.evaluate(() => voices.at(-1))).toBe("af_bella");
  await make.click();
  await done(studio);
  const [renders, voices] = await page.evaluate(() => [renders.slice(), voices.slice()]);
  expect(voices.slice(0, before).every(v => v === "af_heart")).toBe(true);
  // Every sentence of the book in the new voice, once.
  expect(renders.filter((_, k) => voices[k] === "af_bella")).toEqual(CHAPTERS.flat());
  await expect.poll(() => narration(events)?.action).toBe("step_complete");
});
