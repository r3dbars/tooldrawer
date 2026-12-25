// Model and code downloads that fail, and saved models that are damaged. Each tool
// recovers by itself when it can, says what to do when it cannot, and saves a real file.
import { test, expect, rpc, localMedia } from "./fixture.mjs";
import { wavFile } from "./helpers/audio.mjs";
import { webUpscaler } from "../../src/tools/real-upscale.js";
import { readFile } from "node:fs/promises";

const CDN = /^https:\/\/cdn\.jsdelivr\.net\//;
const MODELS = /^https:\/\/(?:models\.tooldrawer\.app|(?:[\w.-]+\.)?(?:huggingface\.co|hf\.co))\//;
const LIBRARY = "https://huggingface.co/onnx-community/";
const block = (context, hosts) => context.route(hosts, route => route.abort("namenotresolved"));

// A saved model file whose bytes are wrong.
const damage = (page, bucket, url) => page.evaluate(async ({ bucket, url }) => {
  await (await caches.open(bucket)).put(url, new Response(new Uint8Array(4096).fill(7)));
}, { bucket, url });
const savedBytes = (page, bucket, url) => page.evaluate(async ({ bucket, url }) =>
  (await (await (await caches.open(bucket)).match(url))?.arrayBuffer())?.byteLength, { bucket, url });

const studio = (page, id) => page.locator(`main[data-panel="${id}"] .studio`);
async function sample(page, id) {
  await page.goto("/" + id);
  await studio(page, id).locator(".intake .example").click();
}
// Save the result and read the file back.
async function savedPng(page, id) {
  const button = studio(page, id).getByRole("button", { name: id === "cutout" ? "Save transparent PNG" : "Save PNG", exact: true });
  await expect(button).toBeEnabled({ timeout: 90_000 });
  const [download] = await Promise.all([page.waitForEvent("download"), button.click()]);
  const base64 = (await readFile(await download.path())).toString("base64");
  return page.evaluate(async base64 => {
    const picture = await createImageBitmap(await (await fetch("data:image/png;base64," + base64)).blob());
    const g = new OffscreenCanvas(picture.width, picture.height).getContext("2d");
    g.drawImage(picture, 0, 0);
    const { data } = g.getImageData(0, 0, picture.width, picture.height);
    let clear = 0, solid = 0;
    for (let i = 3; i < data.length; i += 4) data[i] === 0 ? clear++ : data[i] === 255 && solid++;
    return { width: picture.width, height: picture.height, clear: clear / (data.length / 4), solid: solid / (data.length / 4) };
  }, base64);
}
function realResult(id, png) {
  if (id === "upscale") return expect(png).toMatchObject({ width: 896, solid: 1 });
  expect(png.clear).toBeGreaterThan(0.1);
  expect(png.solid).toBeGreaterThan(0.1);
}

for (const id of ["cutout", "upscale"]) {
  test(`@${id} @error finishes when the first code host is blocked`, async ({ page, context }) => {
    await block(context, CDN);
    const backup = [];
    page.on("requestfinished", request => { if (request.url().startsWith("https://fastly.jsdelivr.net/")) backup.push(request.url()); });
    await sample(page, id);
    realResult(id, await savedPng(page, id));
    expect(backup.some(url => /\.wasm$/.test(url)), "the WASM came from the backup host too").toBe(true);
  });

  test(`@${id} @error a blocked model download says what to do, and Retry finishes the same job`, async ({ page, context }) => {
    const blocked = route => route.abort("namenotresolved");
    await context.route(MODELS, blocked);
    await sample(page, id);
    const panel = studio(page, id), retry = panel.getByRole("button", { name: "Retry", exact: true });
    await expect(retry).toBeVisible({ timeout: 60_000 });
    await expect(panel.getByRole("status")).toHaveText("Could not download the local model. Check your connection and try again. (Code: fetch_failed)");
    await context.unroute(MODELS, blocked);
    await retry.click();
    realResult(id, await savedPng(page, id));
  });
}

test("@upscale @error a damaged saved model is replaced without the person noticing", async ({ page }) => {
  const bucket = "tooldrawer-compact-v1";
  await page.goto("/health");
  await damage(page, bucket, webUpscaler.url);
  await sample(page, "upscale");
  realResult("upscale", await savedPng(page, "upscale"));
  expect(await savedBytes(page, bucket, webUpscaler.url)).toBe(webUpscaler.bytes);
  // The next visit uses the good copy.
  const downloads = [];
  page.on("request", request => { if (MODELS.test(request.url())) downloads.push(request.url()); });
  await sample(page, "upscale");
  realResult("upscale", await savedPng(page, "upscale"));
  expect(downloads).toEqual([]);
});

test("@cutout @error a damaged saved model is replaced without the person noticing", async ({ page }) => {
  const bucket = "transformers-cache", url = LIBRARY + "ormbg-ONNX/resolve/main/onnx/model_quantized.onnx";
  // At once: before the tool prepares its saved model. Later: after it found the damage and dropped it.
  for (const later of [false, true]) {
    await page.goto("/health");
    await damage(page, bucket, url);
    await page.goto("/cutout");
    if (later) await expect.poll(() => savedBytes(page, bucket, url), { timeout: 30_000 }).toBe(undefined);
    await studio(page, "cutout").locator(".intake .example").click();
    const png = await savedPng(page, "cutout");
    await expect(studio(page, "cutout").getByRole("button", { name: "Retry", exact: true })).toBeHidden();
    realResult("cutout", png);
    expect(await savedBytes(page, bucket, url)).toBeGreaterThan(40e6);
  }
});

const RUNTIME = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.0-dev.20260914-8d85527a0/dist/ort-wasm-simd-threaded.wasm";
// The library also saves the runtime it runs on, and never checks that copy either.
for (const [name, url] of [
  ["model", LIBRARY + "moonshine-tiny-ONNX/resolve/main/onnx/encoder_model_quantized.onnx"],
  ["runtime", RUNTIME],
]) test(`@transcribe @error a damaged saved ${name} is dropped, so trying again works`, async ({ page }) => {
  const bucket = "transformers-cache";
  await page.goto("/health");
  await damage(page, bucket, url);
  await page.goto("/transcribe");
  const speech = { name: "sample.wav", mimeType: "audio/wav", buffer: await readFile("public/examples/jfk.wav") };
  await page.locator("#tx-file").setInputFiles(speech);
  await expect(page.locator("#tx-err")).toHaveText("The model download was damaged. Try again. (Code: hash_mismatch)", { timeout: 60_000 });
  // Only the damaged file went. The real runtime matches its pin and stays.
  expect(await savedBytes(page, bucket, url)).toBeUndefined();
  if (url !== RUNTIME) expect(await savedBytes(page, bucket, RUNTIME)).toBeGreaterThan(1e6);
  await page.locator("#tx-file").setInputFiles(speech);
  await expect(page.locator("#tx-output")).toContainText(/ask not what your country can do for you/i, { timeout: 90_000 });
});

test("@transcribe @error a tap-length recording is no speech, not a crash, and needs no model", async ({ page }) => {
  await page.goto("/transcribe");
  for (const seconds of [0.01, 0.05]) {
    const pcm = Int16Array.from({ length: 16000 * seconds }, (_, i) => 9000 * Math.sin(i / 5));
    await page.locator("#tx-file").setInputFiles({ name: "tap.wav", mimeType: "audio/wav", buffer: wavFile(pcm, 16000) });
    await expect(page.locator("#tx-output")).toHaveText("No speech detected. Try another file or recording.");
    await expect(page.locator("#tx-err")).toBeHidden();
  }
  expect(await savedBytes(page, "transformers-cache", LIBRARY + "moonshine-tiny-ONNX/resolve/main/onnx/decoder_model_merged_quantized.onnx")).toBe(undefined);
  // The next recording still loads the model and reads the words.
  await page.locator("#tx-file").setInputFiles({ name: "sample.wav", mimeType: "audio/wav", buffer: await readFile("public/examples/jfk.wav") });
  await expect(page.locator("#tx-output")).toContainText(/ask not what your country can do for you/i, { timeout: 90_000 });
});

test("@embedded @cutout @upscale @error a card whose code hosts are blocked says so without an address", async ({ page, context, request }) => {
  await block(context, /^https:\/\/(?:cdn|fastly)\.jsdelivr\.net\//);
  const { resources } = await rpc(request, "resources/list");
  const { contents } = await rpc(request, "resources/read", { uri: resources[0].uri });
  for (const name of ["cutout", "upscale"]) {
    const result = await rpc(request, "tools/call", { name, arguments: {} });
    await page.goto("/health");
    await page.route("**/*", route => localMedia(route, { examples: true }) ?? route.fallback());
    await page.setContent('<iframe style="width:100%;height:95vh;border:0"></iframe>');
    await page.evaluate(({ html, result }) => {
      const frame = document.querySelector("iframe");
      const send = message => frame.contentWindow.postMessage({ jsonrpc: "2.0", ...message }, "*");
      window.addEventListener("message", event => {
        if (event.source !== frame.contentWindow || event.data?.jsonrpc !== "2.0") return;
        const { method, params, id } = event.data;
        if (method === "ui/notifications/initialized") send({ method: "ui/notifications/tool-result", params: result });
        else if (method && id != null) send({ id, result: method === "ui/initialize" ? {
          protocolVersion: params.protocolVersion, hostInfo: { name: "Local QA", version: "1" }, hostCapabilities: {}, hostContext: {},
        } : {} });
      });
      frame.srcdoc = html;
    }, { html: contents[0].text, result });
    const panel = page.frameLocator("iframe").locator(".studio:visible");
    await panel.locator(".intake .example").click();
    await expect(panel.getByRole("status").first()).toHaveText(
      "Could not load the model code. Retry or open the tool in your browser. (Code: module_load_failed)", { timeout: 60_000 });
    await expect(panel.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
  }
});
