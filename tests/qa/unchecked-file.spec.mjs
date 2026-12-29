// A half-copied photo or recording can decode without an error. The code that
// tells one from a whole file loads on demand. When it cannot load, the file
// must end in a clear message, never in a result.
import { readFileSync } from "node:fs";
import { test, expect, localMedia } from "./fixture.mjs";
import { holding, movie, panel, website } from "./helpers/checked-file.mjs";
import { UNCHECKED } from "../../src/tools/check-text.js";

const CHECKS = { photo: holding("incompleteImage"), sound: holding("incompleteAudio") };

const example = (name, mimeType) => ({ name, mimeType, buffer: readFileSync("public/examples/" + name) });
const half = file => ({ ...file, buffer: file.buffer.subarray(0, file.buffer.length >> 1) });
const png = example("daisy.png", "image/png");
const mp3 = example("podcast.mp3", "audio/mpeg");

const CASES = [
  ["cutout", "photo", half(png)], ["upscale", "photo", half(png)],
  ["clean-audio", "sound", half(movie)], ["transcribe", "sound", half(mp3)],
  ["identify-speakers", "sound", half(movie)], ["remove-music", "sound", half(mp3)],
];

for (const [surface, open] of [["site", website], ["embedded", panel]]) for (const [id, kind, file] of CASES)
  for (const how of ["blocked", "stalled"]) test(`@${id} @error a half-copied ${kind} is refused when its check is ${how} (${surface})`, { tag: "@" + surface }, async ({ page, request }) => {
    expect(CHECKS[kind].length).toBeGreaterThan(1);
    let asked = 0;
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      if (!CHECKS[kind].includes(url.pathname)) return localMedia(route, { examples: true }) ?? route.fallback();
      asked++;
      if (how === "blocked") return route.abort("blockedbyclient");
    });
    if (how === "stalled") test.setTimeout(120_000);
    const root = await open(page, request, id);
    const speech = id === "transcribe";
    await root.locator(speech ? "#tx-file" : 'input[type="file"]').first().setInputFiles(file);
    await expect(root.getByText(UNCHECKED).first()).toBeVisible({ timeout: 60_000 });
    expect(asked).toBeGreaterThan(0);
    await expect(root.getByRole("button", { name: /^(Save|Download)/ }).filter({ visible: true })).toHaveCount(0);
    if (speech) await expect(root.locator("#tx-result")).toBeHidden();
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });

// A photo that ends as it should needs no check, so a lost connection never refuses it.
test("@cutout @error a whole photo is not refused when its check is blocked", { tag: "@site" }, async ({ page }) => {
  test.skip(process.env.QA_MODEL_CACHE !== "1", "needs the saved models: QA_MODEL_CACHE=1");
  await page.route("**/*", route => CHECKS.photo.includes(new URL(route.request().url()).pathname) ? route.abort() : route.fallback());
  const root = await website(page, null, "cutout");
  await root.locator('input[type="file"]').setInputFiles(png);
  await expect(root.getByRole("button", { name: "Save transparent PNG" })).toBeVisible({ timeout: 120_000 });
});

// A whole file must not pay for a slow connection. These files need the check.
// The photo is whole, with a camera app's extra bytes after its end.
// The website's progress line drops the dots.
const CHECKING = /^Checking file/;
const m4a = example("street.m4a", "audio/mp4");
const photo = { ...png, name: "whole.png", buffer: Buffer.concat([png.buffer, Buffer.alloc(40, 7)]) };
for (const [surface, open] of [["site", website], ["embedded", panel]]) for (const [id, kind, file, save] of [
  ["transcribe", "sound", mp3, /^(Save|Download) TXT|^TXT/], ["clean-audio", "sound", m4a, /^Save/], ["cutout", "photo", photo, "Save transparent PNG"],
]) {
  const start = async (page, request, answer) => {
    test.skip(process.env.QA_MODEL_CACHE !== "1", "needs the saved models: QA_MODEL_CACHE=1");
    test.setTimeout(180_000);
    await page.route("**/*", route => {
      if (CHECKS[kind].includes(new URL(route.request().url()).pathname)) return answer(route);
      return localMedia(route, { examples: true }) ?? route.fallback();
    });
    const root = await open(page, request, id);
    const pick = () => root.locator(id === "transcribe" ? "#tx-file" : 'input[type="file"]').first().setInputFiles(file);
    const done = id === "transcribe" ? root.locator("#tx-txtBtn") : root.getByRole("button", { name: save }).first();
    return { root, pick, done, cancel: root.getByRole("button", { name: /^(Cancel|Stop)/ }).filter({ visible: true }).first(),
      retry: root.getByRole("button", { name: "Retry", exact: true }).filter({ visible: true }).first() };
  };
  const send = route => localMedia(route) ?? route.fallback();

  test(`@${id} @error a whole ${kind} waits for a slow check, can be cancelled, then opens (${surface})`, { tag: "@" + surface }, async ({ page, request }) => {
    const { root, pick, done, cancel } = await start(page, request, async route => {
      await new Promise(resolve => setTimeout(resolve, 10_000));
      await send(route);
    });
    await pick();
    await expect(root.getByText(CHECKING).first()).toBeVisible();
    await cancel.click();
    await expect(root.getByText(CHECKING).filter({ visible: true })).toHaveCount(0);
    await pick();
    await expect(root.getByText(CHECKING).first()).toBeVisible();
    await expect(done).toBeEnabled({ timeout: 120_000 });
    await expect(root.getByText(UNCHECKED)).toHaveCount(0);
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });

  test(`@${id} @error a whole ${kind} opens from Retry once its blocked check can load (${surface})`, { tag: "@" + surface }, async ({ page, request }) => {
    let blocked = true;
    const { root, pick, done, retry } = await start(page, request, route => blocked ? route.abort("blockedbyclient") : send(route));
    await pick();
    await expect(root.getByText(UNCHECKED).first()).toBeVisible({ timeout: 20_000 });
    await expect(done).toBeHidden();
    blocked = false;
    await retry.click();
    await expect(done).toBeEnabled({ timeout: 120_000 });
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });

  test(`@${id} @error the first ${kind} is still checked when the connection goes after the tool opened (${surface})`, { tag: "@" + surface }, async ({ page, request }) => {
    let gone = false, sent = 0;
    const { root, pick } = await start(page, request, route => { if (gone) return route.abort(); sent++; return send(route); });
    await expect.poll(() => sent).toBeGreaterThan(0);
    await page.waitForTimeout(1000);
    gone = true;
    await pick();
    await page.waitForTimeout(3000);
    await expect(root.getByText(UNCHECKED)).toHaveCount(0);
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });
}

// Retry belongs to the file that could not be checked, never to the next one's error.
for (const [surface, open] of [["site", website], ["embedded", panel]])
  test(`@transcribe @error Retry goes when the next file is refused (${surface})`, { tag: "@" + surface }, async ({ page, request }) => {
    await page.route("**/*", route => CHECKS.sound.includes(new URL(route.request().url()).pathname)
      ? route.abort("blockedbyclient") : localMedia(route, { examples: true }) ?? route.fallback());
    const root = await open(page, request, "transcribe"), file = root.locator("#tx-file"), error = root.locator("#tx-err");
    await file.evaluate(() => {
      const size = Object.getOwnPropertyDescriptor(Blob.prototype, "size");
      Object.defineProperty(File.prototype, "size", { get() { return this.name === "long.wav" ? 501 * 2 ** 20 : size.get.call(this); } });
    });
    const retry = root.getByRole("button", { name: "Retry", exact: true });
    for (const [name, mimeType, text, message] of [
      ["empty.wav", "audio/wav", "", "Empty file. Choose another copy."],
      ["draft.txt", "text/plain", "words", "Choose an audio or video file such as MP3, WAV, M4A, MP4, MOV or WebM."],
      ["long.wav", "audio/wav", "sound", "This file is over 500 MB. Choose a shorter recording or an audio-only copy."],
    ]) {
      await file.setInputFiles(mp3);
      await expect(error).toHaveText(UNCHECKED, { timeout: 60_000 });
      await expect(retry).toBeVisible();
      await file.setInputFiles({ name, mimeType, buffer: Buffer.from(text) });
      await expect(error).toHaveText(message);
      await expect(retry).toBeHidden();
    }
    await expect(root.locator("#tx-result")).toBeHidden();
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });

// The file sits in the browser's own storage and is removed after it is chosen, so the browser raises its real error.
const clip = example("story.mp4", "video/mp4");
for (const [surface, open] of [["site", website], ["embedded", panel]]) for (const [id, file] of [
  ["transcribe", mp3], ["remove-music", mp3], ["cutout", png], ["upscale", png],
  ["edit-video", clip], ["add-captions", clip], ["reframe-video", clip], ["find-moments", clip],
]) test(`@${id} @error a file deleted after it was chosen is asked for again (${surface})`, { tag: "@" + surface }, async ({ page, request }) => {
  await page.route("**/*", route => localMedia(route, { examples: true }) ?? route.fallback());
  const root = await open(page, request, id), speech = id === "transcribe";
  await root.locator(speech ? "#tx-file" : 'input[type="file"]').first().evaluate(async (input, { name, mimeType, data }) => {
    const folder = await navigator.storage.getDirectory(), saved = await folder.getFileHandle(name, { create: true });
    const writer = await saved.createWritable();
    await writer.write(Uint8Array.from(atob(data), c => c.charCodeAt(0)));
    await writer.close();
    const chosen = new DataTransfer();
    chosen.items.add(new File([await saved.getFile()], name, { type: mimeType }));
    await folder.removeEntry(name);
    input.files = chosen.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }, { ...file, buffer: undefined, data: file.buffer.toString("base64") });
  await expect(root.getByText(speech ? "Could not read the file. Try choosing it again." : `Could not read ${file.name}. Choose it again.`).first()).toBeVisible({ timeout: 30_000 });
  await expect(root.getByRole("button", { name: "Retry", exact: true }).filter({ visible: true })).toHaveCount(0);
  await page.unrouteAll({ behavior: "ignoreErrors" });
});
