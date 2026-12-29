// A half-copied photo or recording can decode without an error. The code that
// tells one from a whole file loads on demand. When it cannot load, the file
// must end in a clear message, never in a result.
import { readFileSync, readdirSync } from "node:fs";
import { test, expect, rpc, localMedia } from "./fixture.mjs";
import { routeVideoRuntime } from "./helpers/video.mjs";
import { UNCHECKED } from "../../src/tools/check-text.js";

// The files of this build that hold a check, for the website and for the panels.
const holding = name => readdirSync("public").filter(file => /^(chunk|tool-local)-.*\.js$/.test(file)
  && new RegExp(`export\\{[^}]*\\b${name}\\b`).test(readFileSync("public/" + file, "utf8"))).map(file => "/" + file);
const CHECKS = { photo: holding("incompleteImage"), sound: holding("incompleteAudio") };

const example = (name, mimeType) => ({ name, mimeType, buffer: readFileSync("public/examples/" + name) });
const half = file => ({ ...file, buffer: file.buffer.subarray(0, file.buffer.length >> 1) });
const png = example("daisy.png", "image/png");
const movie = { name: "clip.mov", mimeType: "video/quicktime", buffer: readFileSync("tests/fixtures/camera-clip.mov") };
const mp3 = example("podcast.mp3", "audio/mpeg");

async function website(page, _request, id) {
  await page.goto("/" + id);
  return page.locator(`main[data-panel="${id}"]`);
}

async function panel(page, request, id) {
  const headers = { "User-Agent": "Claude-local-QA" };
  const { resources } = await rpc(request, "resources/list", {}, headers);
  const { contents } = await rpc(request, "resources/read", { uri: resources[0].uri }, headers);
  const { tools } = await rpc(request, "tools/list", {}, headers);
  const name = { transcribe: "transcribe_audio" }[id] ?? id.replaceAll("-", "_");
  expect(tools.map(tool => tool.name)).toContain(name);
  const result = await rpc(request, "tools/call", { name, arguments: {} }, headers);
  await routeVideoRuntime(page, request);
  await page.goto("/health");
  await page.setContent('<!doctype html><iframe style="width:100%;height:95vh;border:0"></iframe>');
  await page.evaluate(({ html, result }) => {
    const frame = document.querySelector("iframe");
    addEventListener("message", event => {
      const { method, params, id, jsonrpc } = event.data ?? {};
      if (event.source !== frame.contentWindow || jsonrpc !== "2.0") return;
      const post = data => frame.contentWindow.postMessage({ jsonrpc, ...data }, "*");
      if (method === "ui/notifications/initialized") post({ method: "ui/notifications/tool-result", params: result });
      if (id != null) post({ id, result: method === "ui/initialize"
        ? { protocolVersion: params.protocolVersion, hostInfo: { name: "Claude", version: "1" }, hostCapabilities: { downloadFile: {} }, hostContext: {} } : {} });
    });
    frame.srcdoc = html;
  }, { html: contents[0].text, result });
  return page.frameLocator("iframe").locator(`main[data-panel="${id}"]`);
}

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
