// Word times from the speech model, checked against the audio itself. The
// speech is synthetic: a take made here by Text to Speech and the George
// sample, which the same voice model made. A sentence's last word sits right
// before a pause, so the end of each voiced run is ground truth that needs no
// labels. A clip around that word must reach the end of the run, and a bleep
// or cut of the word must cover it. The clips are also played one after
// another through Speech to Text, a different speech model, which must hear
// every word.
import { readFile } from "node:fs/promises";
import { test, expect, download } from "./fixture.mjs";
import { analyzePcm16, parseWav } from "../../scripts/voice-wav.mjs";

const SCRIPT = "Pack the green tent tonight. We leave at dawn for the mountain lake. Bring warm socks and a bright lantern.";
// [word, last word of its sentence]
const TAKE_WORDS = [["tonight", true], ["lake", true], ["lantern", true], ["green", false], ["dawn", false], ["socks", false]];
const GEORGE_WORDS = [["bright", true], ["fizzy", true], ["life", false], ["freshly", false]];

// 10 ms levels in dB of the recording as the tools hear it: decoded and
// resampled to 16 kHz mono by the browser.
async function levels(page, bytes) {
  return page.evaluate(async b64 => {
    const data = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
    const audio = await new OfflineAudioContext(1, 1, 16000).decodeAudioData(data.buffer);
    const x = audio.getChannelData(0), out = [];
    for (let i = 0; i + 160 <= x.length; i += 160) {
      let sum = 0;
      for (let j = i; j < i + 160; j++) sum += x[j] * x[j];
      out.push(10 * Math.log10(sum / 160 + 1e-12));
    }
    return out;
  }, bytes.toString("base64"));
}
const loud = db => Math.max(...db) - 40;
// Voiced runs, joined across gaps shorter than 150 ms (stops inside a phrase).
function runs(db) {
  const floor = loud(db), out = [];
  db.forEach((v, i) => {
    if (v <= floor) return;
    const last = out.at(-1);
    if (last && i - last.end < 15) last.end = i + 1;
    else out.push({ start: i, end: i + 1 });
  });
  return out.map(r => ({ start: r.start / 100, end: r.end / 100 }));
}
const voicedIn = (db, a, b) => {
  const floor = loud(db);
  let n = 0;
  for (let i = Math.floor(a * 100); i < Math.ceil(b * 100); i++) if (db[i] > floor) n++;
  return n / 100;
};
function pcm(bytes) {
  const info = parseWav(bytes);
  expect(info.problems).toEqual([]);
  expect(info.fmt).toMatchObject({ channels: 1, bits: 16, sample_rate: 16000 });
  const data = new Int16Array(info.frames);
  for (let i = 0; i < info.frames; i++) data[i] = bytes.readInt16LE(info.data.start + 2 * i);
  return { info, data };
}

async function makeTake(page) {
  await page.goto("/voice?text=" + encodeURIComponent(SCRIPT) + "&voice=Adam");
  await expect(page.locator("#v-voiceMeta")).toContainText("Adam");
  return download(page, page.locator("#v-wavBtn"), /\.wav$/);
}

async function open(page, path, name, bytes) {
  await page.goto(path);
  const panel = page.locator("main[data-panel]:not([hidden])");
  const chooser = page.waitForEvent("filechooser");
  await panel.locator(".pick").click();
  await (await chooser).setFiles({ name, mimeType: name.endsWith(".wav") ? "audio/wav" : "audio/mpeg", buffer: bytes });
  return panel;
}

// What Speech to Text hears in the saved clips, played one after another with
// half a second of silence between them. Its model is not the one that timed
// the words, and a run of clips gives it more to go on than one short word.
async function hear(page, clips) {
  const gap = new Int16Array(8000), parts = [gap];
  for (const clip of clips) parts.push(clip, gap);
  const data = Buffer.concat(parts.map(p => Buffer.from(p.buffer, p.byteOffset, p.byteLength)));
  const head = Buffer.alloc(44);
  head.write("RIFF", 0);
  head.writeUInt32LE(36 + data.length, 4);
  head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(16000, 24);
  head.writeUInt32LE(32000, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36);
  head.writeUInt32LE(data.length, 40);
  await page.goto("/transcribe");
  const chooser = page.waitForEvent("filechooser");
  await page.locator("#tx-pickBtn").click();
  await (await chooser).setFiles({ name: "clips.wav", mimeType: "audio/wav", buffer: Buffer.concat([head, data]) });
  const output = page.locator("#tx-output");
  await expect(page.locator("#tx-output:visible, #tx-err:visible")).toBeVisible({ timeout: 120_000 });
  let text = "", stable = 0;
  while (stable < 3) {
    await page.waitForTimeout(500);
    const next = (await output.textContent()) || "";
    stable = next && next === text ? stable + 1 : 0;
    text = next;
  }
  return text.toLowerCase();
}

// Clip: search each word, pick it and save the WAV. The clip must be audible,
// reach the end of a sentence for a sentence's last word, and say the word.
async function clipWords(page, listen, path, name, source, words) {
  const db = await levels(page, source);
  const phrases = runs(db);
  const panel = await open(page, path, name, source);
  const search = panel.getByRole("searchbox", { name: "Search transcript" });
  await expect(search).toBeVisible({ timeout: 180_000 });
  const results = [];
  for (const [word, last] of words) {
    await search.fill(word);
    const hit = panel.locator(".quotes button").first();
    await expect(hit).toContainText(new RegExp(word, "i"));
    await hit.click();
    const a = Number(await panel.getByRole("textbox", { name: "Start in seconds" }).inputValue());
    const b = Number(await panel.getByRole("textbox", { name: "End in seconds" }).inputValue());
    const bytes = await download(page, panel.getByRole("button", { name: "Save clip WAV", exact: true }), /\.wav$/);
    const { info, data } = pcm(bytes);
    expect(Math.abs(info.duration_s - (b - a)), word).toBeLessThan(0.02);
    const audio = analyzePcm16(new Uint8Array(data.buffer), 16000);
    // The sentence a last word ends: the last voiced run that starts inside the clip.
    const run = last ? phrases.filter(r => r.start < b).at(-1) : undefined;
    results.push({ word, last, a, b, sentence_end: run?.end, data, audio, voiced_s: voicedIn(db, a, b) });
  }
  const heard = await hear(listen, results.map(r => r.data));
  await test.info().attach(name + "-clips.json", {
    body: JSON.stringify({ runs: phrases, heard, clips: results.map(({ data, ...r }) => r) }, null, 1),
    contentType: "application/json",
  });
  for (const { word, a, b, sentence_end, audio, voiced_s } of results) {
    const where = `${word} ${a}-${b}`;
    expect(audio.levels.peak_dbfs, where).toBeGreaterThan(-30);
    expect(audio.levels.silent_fraction, where).toBeLessThan(0.75);
    expect(voiced_s, where).toBeGreaterThan(0.2);
    if (sentence_end !== undefined) {
      expect(b, where + " reaches the end of its sentence").toBeGreaterThanOrEqual(sentence_end - 0.03);
      expect(a, where + " holds the sentence's last word").toBeLessThanOrEqual(sentence_end - 0.25);
    }
    expect(heard, word).toMatch(new RegExp("\\b" + word + "\\b"));
  }
}

test("@clip @transcribe a clip around a sentence's last word holds that word, in a fresh take and the George sample", async ({ page, context }) => {
  test.setTimeout(600_000);
  const listen = await context.newPage();
  const take = await makeTake(page);
  await clipWords(page, listen, "/clip", "take.wav", take, TAKE_WORDS);
  await clipWords(page, listen, "/clip", "george.mp3", await readFile("public/examples/george.mp3"), GEORGE_WORDS);
});

// A pure 1 kHz tone is the bleep. 10 ms frames whose samples repeat every 16
// with the opposite sign every 8.
function toneFrames(data) {
  const out = [];
  for (let i = 0; i + 160 <= data.length; i += 160) {
    let e = 0, p8 = 0, p16 = 0;
    for (let j = i; j < i + 144; j++) {
      e += data[j] * data[j];
      p8 += data[j] * data[j + 8];
      p16 += data[j] * data[j + 16];
    }
    out.push(e > 1e6 && p8 / e < -0.95 && p16 / e > 0.95);
  }
  return out;
}

test("@bleep @edit-audio marking a sentence's last word bleeps or cuts its sound, not the pause after it", async ({ page }) => {
  test.setTimeout(600_000);
  const take = await makeTake(page);
  const db = await levels(page, take);
  const phrases = runs(db);
  expect(phrases.length, "three sentences").toBeGreaterThanOrEqual(3);

  for (const [word, index] of [["tonight", 0], ["lake", 1]]) {
    const panel = await open(page, "/bleep", "take.wav", take);
    await panel.locator(".wf-find summary").click({ timeout: 180_000 });
    await panel.getByLabel("Mark a word or phrase").fill(word);
    await panel.getByRole("button", { name: "Mark all", exact: true }).click();
    await expect(panel.locator('.wf-words button[aria-pressed="true"]')).toHaveCount(1);
    await panel.getByRole("button", { name: "Preview edit", exact: true }).click();
    const bytes = await download(page, panel.getByRole("button", { name: "Save WAV", exact: true }), /\.wav$/);
    const tone = toneFrames(pcm(bytes).data);
    const from = tone.indexOf(true) / 100, to = (tone.lastIndexOf(true) + 1) / 100;
    const run = phrases.filter(r => r.start < to).at(-1);
    const where = `${word} bleep ${from}-${to}, sentence ends ${run?.end}`;
    expect(from, where).toBeGreaterThan(0);
    expect(run, where).toBe(phrases[index]);
    expect(from, where).toBeLessThanOrEqual(run.end - 0.2);
    expect(to, where).toBeGreaterThanOrEqual(run.end - 0.05);
  }

  const panel = await open(page, "/edit-audio", "take.wav", take);
  await panel.locator(".wf-find summary").click({ timeout: 180_000 });
  await panel.getByLabel("Mark a word or phrase").fill("lantern");
  await panel.getByRole("button", { name: "Mark all", exact: true }).click();
  await panel.getByRole("button", { name: "Preview edit", exact: true }).click();
  const bytes = await download(page, panel.getByRole("button", { name: "Save WAV", exact: true }), /\.wav$/);
  const cut = await levels(page, bytes);
  const before = voicedIn(db, 0, db.length / 100), after = voicedIn(cut, 0, cut.length / 100);
  // "lantern" is about half a second of speech. Cutting only the pause after it removes almost none.
  expect(before - after, `voiced ${before} s before, ${after} s after`).toBeGreaterThan(0.3);
  expect(before - after).toBeLessThan(0.9);
});
