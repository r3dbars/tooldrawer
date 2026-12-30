import { readFile } from "node:fs/promises";
import { test, expect, download, blockNextDownload } from "../fixture.mjs";
import { wavFile } from "../helpers/audio.mjs";
import { DOWNLOAD_SIZE } from "../../../src/tools/drawers.js";
import { sampleBucket } from "../../../src/tools/model-storage.js";

test("@transcribe dropping story.mp4 on Voice opens Transcribe and exports the transcript", async ({ page }) => {
  await page.goto("/voice");
  const reader = page.locator("#v-reader");
  await expect(reader).toBeVisible();

  const story = await readFile(new URL("../../../public/examples/story.mp4", import.meta.url), "base64");
  const dataTransfer = await page.evaluateHandle(encoded => {
    const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], "story.mp4", { type: "video/mp4" }));
    return transfer;
  }, story);
  await reader.dispatchEvent("dragenter", { dataTransfer });
  await expect(page.locator("#dropzone strong")).toHaveText("Drop to open in Speech to Text");
  await reader.dispatchEvent("dragover", { dataTransfer });
  await reader.dispatchEvent("drop", { dataTransfer });
  await dataTransfer.dispose();

  await expect(page).toHaveURL(/\/transcribe$/);
  const output = page.locator("#tx-output");
  await expect(output.or(page.locator("#tx-err")).filter({ visible: true })).toBeVisible({ timeout: 120_000 });
  await expect(page.locator("#tx-err")).toBeHidden();
  await expect(page.locator("#tx-meta")).toContainText("story.mp4");
  const original = await page.locator("#tx-original").evaluate(async el => {
    const bytes = await (await fetch(el.src)).arrayBuffer();
    return new Uint8Array(bytes).toBase64();
  });
  expect(original).toBe(story);
  const transcript = await output.innerText();
  expect(transcript).toMatch(/red kite flew across the sky\b.*hear the ocean\b/is);
  const txt = await download(page, page.locator("#tx-txtBtn"), /^story-transcript\.txt$/);
  expect(txt.toString("utf8")).toBe(transcript + "\n");
});

test("@transcribe replay and seek alongside Copy and Save TXT", async ({ page }) => {
  await page.goto("/transcribe");
  const record = page.locator("#tx-recBtn");
  await page.locator("#tx-sampleBtn").tap();
  await expect(page.locator("#tx-output")).toContainText(/my fellow Americans.*what you can do for your country/i, { timeout: 120_000 });
  // The keys make room for the result.
  await expect(record).toBeHidden();
  const result = page.locator("#tx-result");
  const audio = result.locator("#tx-original");
  const play = result.locator("#tx-play");
  const seek = result.getByRole("slider", { name: "Recording position" });
  await expect(audio).toHaveJSProperty("paused", true);
  await expect(play).toHaveAccessibleName("Play recording");
  await expect(result.locator(".tx-deck-acts button")).toHaveText(["Copy", "Save TXT"], { useInnerText: true });
  await expect(result.getByRole("textbox")).toHaveCount(0);
  await expect(result.locator("details, .tx-next")).toHaveCount(0);
  await play.tap();
  await expect(play).toHaveAccessibleName("Pause recording");
  const time = () => audio.evaluate(el => el.currentTime);
  await expect.poll(time).toBeGreaterThan(.1);
  await play.tap();
  await expect(audio).toHaveJSProperty("paused", true);
  await seek.tap();
  await expect.poll(time).toBeGreaterThan(4);
  await expect(seek).toHaveAttribute("aria-valuetext", /0:0[56] of 0:11/);
  await seek.press("ArrowLeft");
  expect(await time()).toBeLessThan(2);
  await audio.evaluate(el => { el.currentTime = el.duration - .25; });
  await play.press("Enter");
  await expect(audio).toHaveJSProperty("ended", true);
  await expect(play).toHaveAccessibleName("Play recording");
  await play.press("Enter");
  await expect.poll(time).toBeLessThan(2);
  await play.tap();
  const text = await page.locator("#tx-output").innerText();
  await page.locator("#tx-copyBtn").tap();
  await expect.poll(() => page.evaluate(() => window.copied)).toBe(text);
  const txt = await download(page, page.locator("#tx-txtBtn"), /-transcript\.txt$/);
  expect(txt.toString()).toBe(text + "\n");
  await expect(play).toHaveAccessibleName("Play recording");
  await audio.evaluate(el => {
    el.play = async () => {
      delete el.play;
      throw new DOMException("Blocked", "NotAllowedError");
    };
  });
  await play.tap();
  await expect(page.locator("#tx-err")).toContainText("Could not play");
  await play.tap();
  await expect(play).toHaveAccessibleName("Pause recording");
  await expect.poll(time).toBeGreaterThan(.1);
  await expect(page.locator("#tx-err")).toBeHidden();
  await play.tap();
});

test("@transcribe @mobile file and mic come before the sample and help", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("/transcribe");
  const panel = page.getByRole("main");
  await expect(panel.getByRole("button")).toHaveText(["Choose file", "Record", "Try a sample"], { useInnerText: true });
  await expect(panel.getByText(/English audio or video/)).toBeVisible();
  await expect(panel.getByText(/Audio stays on this device/)).toBeVisible();
  await expect(page.locator("summary:visible, .tx-size:visible, #cacheInfo:visible")).toHaveCount(0);
  const help = page.getByRole("button", { name: "How it works" });
  await help.click();
  const dialog = page.getByRole("dialog", { name: "How it works" });
  await expect(dialog.getByText(`About ${DOWNLOAD_SIZE.transcribe} on first use`)).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Clear cache" })).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(help).toBeFocused();
});

test("@transcribe a silent file says no speech and offers nothing to copy", async ({ page }) => {
  // Ten seconds of digital silence at 16 kHz.
  const buffer = wavFile(new Int16Array(16000 * 10), 16000);
  await page.goto("/transcribe");
  const chooser = page.waitForEvent("filechooser");
  await page.locator("#tx-pickBtn").click();
  await (await chooser).setFiles({ name: "quiet-room.wav", mimeType: "audio/wav", buffer });
  const output = page.locator("#tx-output");
  await expect(output).toHaveText("No speech detected. Try another file or recording.", { timeout: 120_000 });
  await expect(page.locator("#tx-status")).toHaveText(/No speech detected/);
  await expect(page.locator("#tx-copyBtn")).toBeHidden();
  await expect(page.locator("#tx-txtBtn")).toBeHidden();
  await expect(page.locator("#tx-meta")).toHaveText("quiet-room.wav");
  await expect(page.locator("#tx-play")).toBeEnabled();
});

// Three copies of the public JFK sample with a second of silence between them.
async function longSpeech() {
  const bytes = await readFile(new URL("../../../public/examples/jfk.wav", import.meta.url));
  const at = bytes.indexOf("data") + 8;
  const speech = bytes.subarray(at, at + bytes.readUInt32LE(at - 4));
  const gap = Buffer.alloc(32000);
  return wavFile([speech, gap, speech, gap, speech], 16000);
}

test("@transcribe a long file shows its first words before the opening 25 seconds finish", async ({ page }) => {
  await page.goto("/transcribe");
  // Record every draft the person could see, in order.
  await page.evaluate(() => {
    window.drafts = [];
    const draft = document.querySelector("#tx-draft");
    new MutationObserver(() => {
      if (!draft.hidden && draft.textContent && draft.textContent !== window.drafts.at(-1)) window.drafts.push(draft.textContent);
    }).observe(draft, { childList: true, characterData: true, subtree: true, attributes: true });
  });
  await page.locator("#tx-file").setInputFiles({ name: "speech.wav", mimeType: "audio/wav", buffer: await longSpeech() });
  const output = page.locator("#tx-output");
  await expect(output).toBeVisible({ timeout: 120_000 });
  const paragraphs = (await output.innerText()).split(/\n+/);
  // Two chunks, stamped where each starts. The preview adds no paragraph.
  expect(paragraphs).toHaveLength(2);
  expect(paragraphs[0]).toMatch(/^\[00:00\] .*ask not what your country can do for you.*ask not what your country/i);
  expect(paragraphs[1]).toMatch(/^\[00:2\d\] .*your country/i);
  // The first draft shows the opening seconds, then the whole first chunk replaces it.
  const drafts = await page.evaluate(() => window.drafts);
  const words = text => text.toLowerCase().match(/[a-z']+/g) || [];
  expect(drafts.length).toBeGreaterThan(1);
  expect(drafts[0]).toMatch(/^\[00:00\] \S/);
  expect(words(drafts[0]).length).toBeLessThan(words(paragraphs[0]).length / 2);
  expect(words(drafts[0]).slice(0, 3)).toEqual(words(paragraphs[0]).slice(0, 3));
  expect(drafts.at(-1)).toBe(paragraphs[0]);
});

test("@transcribe @keyboard a paragraph's time plays the recording from there and the TXT is unchanged", async ({ page }) => {
  await page.goto("/transcribe");
  await page.locator("#tx-file").setInputFiles({ name: "speech.wav", mimeType: "audio/wav", buffer: await longSpeech() });
  const output = page.locator("#tx-output");
  await expect(output).toBeVisible({ timeout: 120_000 });
  const times = output.getByRole("button", { name: /^Play from \d\d:\d\d$/ });
  await expect(times).toHaveCount(2);
  const second = times.nth(1);
  const start = Number((await second.innerText()).match(/:(\d\d)\]/)[1]);
  const audio = page.locator("#tx-original");
  // Where the tap put the playhead, before playback moves it on.
  await audio.evaluate(el => el.addEventListener("seeking", () => { window.seekedTo ??= el.currentTime; }));
  await second.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#tx-play")).toHaveAccessibleName("Pause recording");
  await expect.poll(() => page.evaluate(() => window.seekedTo)).toBe(start);
  await expect.poll(() => audio.evaluate(el => el.currentTime)).toBeGreaterThan(start);
  // The times are part of the text. Copy and TXT match what is shown.
  const shown = await output.innerText();
  expect(shown).toMatch(/^\[00:00\] [\s\S]+\n\n\[00:2\d\] /);
  expect((await download(page, page.locator("#tx-txtBtn"), /-transcript\.txt$/)).toString()).toBe(shown + "\n");
});

test("@transcribe @mobile Start over brings back Choose file and Record where they were", async ({ page }) => {
  await page.goto("/transcribe");
  await page.evaluate(() => document.fonts.ready);
  const pick = page.locator("#tx-pickBtn"), record = page.locator("#tx-recBtn"), result = page.locator("#tx-result");
  const places = async () => [await pick.boundingBox(), await record.boundingBox()];
  const before = await places();
  await page.locator("#tx-file").setInputFiles("public/examples/story.mp4");
  await expect(page.locator("#tx-output")).toContainText(/red kite/i, { timeout: 120_000 });
  await expect(pick).toBeHidden();
  const edit = page.locator("#tx-edit"), start = await edit.boundingBox();
  await edit.click();
  await expect(page.getByRole("button", { name: "Start over" })).toBeHidden();
  // The same press saves the edit it started. Allow for the longer word.
  const save = await edit.boundingBox();
  expect(Math.abs(save.y - start.y)).toBeLessThan(1);
  expect(save.x + save.width / 2).toBeGreaterThan(start.x);
  expect(save.x + save.width / 2).toBeLessThan(start.x + start.width);
  await edit.click();
  await page.getByRole("button", { name: "Start over" }).click();
  await expect(result).toBeHidden();
  await expect(pick).toBeFocused();
  expect(await places()).toEqual(before);
  expect(await page.locator("#tx-original").evaluate(el => el.hasAttribute("src"))).toBe(false);
});

test("@transcribe the paragraph being spoken lights up in view, and a reader elsewhere is left alone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 600 });
  await page.goto("/transcribe");
  await page.locator("#tx-file").setInputFiles({ name: "speech.wav", mimeType: "audio/wav", buffer: await longSpeech() });
  const output = page.locator("#tx-output"), lit = output.locator(".tx-lit"), audio = page.locator("#tx-original");
  await expect(output).toBeVisible({ timeout: 120_000 });
  // Long paragraphs, so the box has to scroll. Their times stay.
  const edit = page.locator("#tx-edit"), editor = page.locator("#tx-editor");
  const [, first, second] = (await output.innerText()).match(/^(\[00:00\])[\s\S]*(\[00:2\d\])/);
  await edit.click();
  await editor.fill(`${first} ${"The ferry leaves at noon. ".repeat(20).trim()}\n\n${second} ${"The harbor is quiet now. ".repeat(20).trim()}`);
  await edit.click();
  await expect(lit).toHaveCount(0);
  const at = Number(second.slice(4, 6));
  const go = time => audio.evaluate((el, time) => { el.currentTime = time; }, time);
  const top = () => output.evaluate(el => el.scrollTop);
  const scrollY = await page.evaluate(() => window.scrollY);
  // Saving keeps the place in the text, and the box holds still for a moment after any scroll.
  await page.waitForTimeout(2700);
  await go(2);
  await expect(lit).toContainText("The ferry leaves");
  expect(await top()).toBe(0);
  await go(at + 1);
  await expect(lit).toContainText("The harbor is quiet");
  await expect.poll(top).toBeGreaterThan(100);
  await expect(lit.getByRole("button")).toBeInViewport();
  // Read the end, well away from the part being spoken, then let it change.
  await go(2);
  await expect(lit).toContainText("The ferry leaves");
  await output.hover();
  await page.mouse.wheel(0, 5000);
  await page.waitForTimeout(2700);
  const reading = await top();
  await go(at + 1);
  await expect(lit).toContainText("The harbor is quiet");
  expect(await top()).toBe(reading);
  expect(await page.evaluate(() => window.scrollY)).toBe(scrollY);
  // The colour never changes the words, and editing is still one press away.
  await edit.click();
  await expect(editor).toBeFocused();
  await page.locator("#tx-edit-cancel").click();
  await expect(lit).toContainText("The harbor is quiet");
});

test("@transcribe an upload keeps its filename and a blocked TXT download can be retried", async ({ page }) => {
  await page.goto("/transcribe");
  const buffer = await readFile(new URL("../../../public/examples/speech/v1/af_heart-draft.mp3", import.meta.url));
  await page.locator("#tx-file").setInputFiles({ name: "podcast-sample.mp3", mimeType: "audio/mpeg", buffer });
  await expect(page.locator("#tx-output")).toContainText(/Friday/i, { timeout: 120_000 });
  expect.soft(await page.locator("#tx-meta").innerText()).toContain("podcast-sample.mp3");
  await page.locator("#tx-edit").click();
  const edit = page.locator("#tx-editor");
  const text = (await edit.inputValue()).replace(/Friday/i, "Thursday");
  await edit.fill(text);
  await edit.press("Control+Enter");
  await blockNextDownload(page);
  const txt = page.locator("#tx-txtBtn");
  await txt.click();
  await expect(page.locator("#tx-err")).toContainText("Saving is blocked");
  const bytes = await download(page, txt, /^podcast-sample-transcript\.txt$/);
  expect(bytes.toString()).toBe(text + "\n");
  await expect(page.locator("#tx-err")).toBeHidden();
});

test("@transcribe Edit text opens a long transcript at its first line, by pointer and by keyboard", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto("/transcribe");
  const buffer = await readFile(new URL("../../../public/examples/speech/v1/af_heart-draft.mp3", import.meta.url));
  await page.locator("#tx-file").setInputFiles({ name: "long-note.mp3", mimeType: "audio/mpeg", buffer });
  const edit = page.locator("#tx-edit"), editor = page.locator("#tx-editor");
  await expect(page.locator("#tx-output")).toContainText(/Friday/i, { timeout: 120_000 });
  // Save a transcript far longer than the box, whatever the model heard.
  await edit.click();
  await editor.fill("The ferry leaves at noon. ".repeat(40).trim());
  await edit.click();
  const place = () => editor.evaluate(el => ({ overflows: el.scrollHeight > el.clientHeight + 20, top: el.scrollTop, caret: el.selectionStart }));
  for (const open of [() => edit.click(), () => edit.press("Enter")]) {
    // Editing opens at the words on screen, so show the first line.
    await page.locator("#tx-output").evaluate(el => { el.scrollTop = 0; });
    await open();
    await expect(editor).toBeFocused();
    expect(await place()).toEqual({ overflows: true, top: 0, caret: 0 });
    await editor.hover();
    await page.mouse.wheel(0, 400);
    await expect.poll(async () => (await place()).top).toBeGreaterThan(0);
    await page.locator("#tx-edit-cancel").click();
  }
});

test("@transcribe @error Retry replaces a broken cached sample and the next visit reuses it", async ({ page }) => {
  let requests = 0;
  await page.route("**/examples/jfk.wav", route => ++requests === 1 ? route.continue() : route.abort());
  await page.goto("/transcribe");
  await page.evaluate(async bucket => {
    const cache = await caches.open(bucket);
    await cache.put("/examples/jfk.wav", new Response("damaged"));
    const remove = Cache.prototype.delete;
    Cache.prototype.delete = function (key, ...args) {
      if (String(key).endsWith("/examples/jfk.wav")) return Promise.resolve(false);
      return remove.call(this, key, ...args);
    };
    const original = window.fetch;
    window.fetch = (url, options) => {
      if (String(url).endsWith("/examples/jfk.wav") && options?.cache !== "reload")
        return Promise.resolve(new Response("damaged"));
      return original(url, options);
    };
  }, sampleBucket);
  const sample = page.locator("#tx-sampleBtn"), output = page.locator("#tx-output");
  await sample.click();
  await expect(page.locator("#tx-err")).toContainText("Could not read");
  expect(requests).toBe(0);
  await page.locator("#tx-recovery").getByRole("button", { name: / again$/ }).click();
  await expect(output).toContainText(/your country/i, { timeout: 90_000 });
  await expect(page.locator("#tx-recovery")).toBeHidden();
  expect(requests).toBe(1);
  await page.reload();
  await sample.click();
  await expect(output).toContainText(/your country/i, { timeout: 90_000 });
  await page.locator("#tx-play").click();
  await expect.poll(() => page.locator("#tx-original").evaluate(el => el.currentTime)).toBeGreaterThan(.1);
  expect(requests).toBe(1);
});

test("@transcribe @mic recording loads the speech model before Stop", async ({ page }) => {
  await page.addInitScript(() => {
    const Native = window.Worker;
    window.inference = [];
    window.Worker = class extends Native {
      constructor(url, options) {
        super(url, options);
        if (options?.name === "ToolDrawer inference") window.inference.push(document.querySelector(".recording") ? "recording" : "after");
      }
    };
  });
  await page.goto("/transcribe");
  await page.context().grantPermissions(["microphone"]);
  const record = page.locator("#tx-recBtn");
  await record.click();
  await expect(record).toHaveAccessibleName("Stop recording");
  await expect.poll(() => page.evaluate(() => window.inference)).toEqual(["recording"]);
  // The load keeps going while the person speaks.
  await page.waitForTimeout(3000);
  await record.click();
  await expect(page.locator("#tx-result")).toBeVisible({ timeout: 120_000 });
  await expect(page.locator("#tx-err")).toBeHidden();
  expect(await page.evaluate(() => window.inference)).toEqual(["recording"]);
});
