// Model and code downloads that fail, and saved models that are damaged. Each tool
// recovers by itself when it can, says what to do when it cannot, and saves a real file.
import { test, expect, rpc, localMedia, download } from "./fixture.mjs";
import { capture } from "./capture-metrics.mjs";
import { validEvent } from "../../src/worker/event-schema.js";
import { models } from "../../src/tools/model-manifest.js";
import { wavFile } from "./helpers/audio.mjs";
import { webUpscaler } from "../../src/tools/real-upscale.js";
import { cachedModel } from "../../src/tools/cached-model.js";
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
    await expect(panel.getByRole("status")).toHaveText("The model couldn’t download. Check your connection, then try again.");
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
const encoder = "onnx/encoder_model_quantized.onnx";
const ENCODER = LIBRARY + "moonshine-tiny-ONNX/resolve/main/" + encoder;
const pin = models["moonshine-tiny-ONNX"].files[encoder];

async function savedSpeech(page) {
  const output = page.locator("#tx-output");
  await expect(output.or(page.locator("#tx-err")).filter({ visible: true })).toBeVisible({ timeout: 60_000 });
  await expect(page.locator("#tx-err")).toBeHidden();
  await expect(output).toContainText(/ask not what your country can do for you/i);
  const txt = await download(page, page.locator("#tx-txtBtn"), /-transcript\.txt$/);
  expect(txt.toString()).toBe(await output.innerText() + "\n");
}

function speechRequests(page) {
  const requests = [];
  page.context().on("request", request => {
    const address = request.url();
    if (MODELS.test(address) || address.includes("/onnxruntime-web@")) requests.push(address);
  });
  return requests;
}

// Start with every file saved. Data Saver makes the job itself meet the damage
// instead of a quiet warm-up finding and deleting it before the file is chosen.
async function damagedSpeech(page, url) {
  await page.goto("/transcribe");
  await page.locator("#tx-file").setInputFiles("public/examples/jfk.wav");
  await expect(page.locator("#tx-output")).toContainText(/my fellow americans/i, { timeout: 90_000 });
  const bucket = "transformers-cache";
  const bytes = await savedBytes(page, bucket, url);
  expect(bytes).toBeGreaterThan(1e6);
  await damage(page, bucket, url);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "connection", { value: { saveData: true } });
    localStorage.setItem("td-metrics-v1", "on");
  });
  const requests = speechRequests(page), events = await capture(page);
  await page.reload();
  return { requests, bytes, events };
}

for (const [name, url] of [["model", ENCODER], ["runtime", RUNTIME]]) {
  test(`@transcribe @error a damaged saved ${name} in a partial cache recovers during preload`, async ({ page }) => {
    await page.goto("/health");
    await damage(page, "transformers-cache", url);
    const requests = speechRequests(page);
    await page.goto("/transcribe");
    await page.locator("#tx-file").setInputFiles("public/examples/jfk.wav");
    await savedSpeech(page);
    expect(await savedBytes(page, "transformers-cache", url)).toBeGreaterThan(1e6);
    expect(requests).toContain(RUNTIME);
    expect(requests).toEqual([...new Set(requests)]);
  });

  test(`@transcribe @error a damaged saved ${name} is replaced once in the same job`, async ({ page }) => {
    const { requests, bytes, events } = await damagedSpeech(page, url);
    await page.locator("#tx-file").setInputFiles("public/examples/jfk.wav");
    await savedSpeech(page);
    expect(await savedBytes(page, "transformers-cache", url)).toBe(bytes);
    expect(requests).toEqual([url === RUNTIME ? RUNTIME : expect.stringContaining(pin.sha256)]);
    await expect.poll(() => events.some(e => e.event === "run_finished")).toBe(true);
    const repair = events.filter(e => e.action === "model_verify" && e.err_code === "hash_mismatch");
    expect(repair).toHaveLength(1);
    expect(repair[0]).toMatchObject({ model_id: "moonshine", fallback: true });
    expect(validEvent(structuredClone(repair[0]))).toBe(true);
    expect(events.filter(e => e.event === "model_load" && /^(start|fallback|ready|failed)$/.test(e.action))
      .map(e => e.action)).toEqual(["start", "fallback", "ready"]);

    requests.length = 0;
    await page.reload();
    await page.locator("#tx-file").setInputFiles("public/examples/jfk.wav");
    await savedSpeech(page);
    expect(requests).toEqual([]);
  });
}

// A damaged encoder is saved and the decoder is still on its way: the repair waits for the decoder.
async function repairDuringDownload(page, answerDecoder) {
  const decoder = models["moonshine-tiny-ONNX"].files["onnx/decoder_model_merged_quantized.onnx"];
  await page.goto("/health");
  await damage(page, "transformers-cache", ENCODER);
  const asked = [];
  await page.context().route(url => url.href.includes(decoder.sha256) || url.href.includes("decoder_model_merged_quantized"), route => {
    asked.push(Date.now());
    return answerDecoder(route, Date.now() - asked[0]);
  });
  await page.goto("/transcribe");
  await page.locator("#tx-file").setInputFiles("public/examples/jfk.wav");
  await expect.poll(() => asked.length, { timeout: 30_000 }).toBeGreaterThan(0);
  await expect.poll(() => savedBytes(page, "transformers-cache", ENCODER), { timeout: 30_000 }).toBeUndefined();
  return asked;
}

test("@transcribe @error a damaged saved model is repaired when the other download has stopped", async ({ page }) => {
  // No host answers for 14 seconds. After that only a new request can bring the decoder.
  const asked = await repairDuringDownload(page, (route, waited) => waited < 14_000 ? undefined : route.continue());
  await savedSpeech(page);
  expect(asked.at(-1) - asked[0]).toBeLessThan(25_000);
  expect(await savedBytes(page, "transformers-cache", ENCODER)).toBeGreaterThan(1e6);
});

test("@transcribe @error Cancel works while a repair waits for another download", async ({ page }) => {
  let stopped = true;
  await repairDuringDownload(page, route => stopped ? undefined : route.continue());
  await page.locator("#tx-cancel").click();
  await expect(page.locator("#tx-cancel")).toBeHidden({ timeout: 2000 });
  await expect(page.locator("#tx-err")).toBeHidden();
  await expect(page.locator("#tx-result")).toBeHidden();
  stopped = false;
  await page.locator("#tx-file").setInputFiles("public/examples/story.mp4");
  await expect(page.locator("#tx-output")).toContainText(/red kite flew across the sky/i, { timeout: 60_000 });
});

test("@transcribe @error a damaged saved model offline needs a connection and Retry keeps the recording", async ({ page, context }) => {
  const { requests } = await damagedSpeech(page, ENCODER);
  // Disconnect once the worker has its code, before it opens the saved model.
  await context.route("**/npm/@huggingface/transformers@4.3.2", async route => {
    const response = await route.fetch();
    await context.setOffline(true);
    await route.fulfill({ response });
  }, { times: 1 });
  await page.locator("#tx-file").setInputFiles("public/examples/jfk.wav");
  await expect(page.locator("#tx-err")).toHaveText("The saved model was damaged. Reconnect, then try again.", { timeout: 30_000 });
  expect(await page.evaluate(() => navigator.onLine)).toBe(false);
  expect(requests).toEqual([]);
  expect(await savedBytes(page, "transformers-cache", ENCODER)).toBeUndefined();
  await context.setOffline(false);
  await page.locator("#tx-retry").click();
  await savedSpeech(page);
  expect(requests).toEqual([expect.stringContaining(pin.sha256)]);
});

test("@transcribe @error cancelling replacement of a damaged saved model leaves the next file usable", async ({ page, context }) => {
  const { requests } = await damagedSpeech(page, ENCODER);
  let held;
  await context.route("**/" + pin.sha256 + ".bin*", route => { held = route; }, { times: 1 });
  await page.locator("#tx-file").setInputFiles("public/examples/jfk.wav");
  await expect.poll(() => !!held, { timeout: 30_000 }).toBe(true);
  await page.locator("#tx-cancel").click();
  await held.abort();
  await expect(page.locator("#tx-err")).toBeHidden();
  await expect(page.locator("#tx-result")).toBeHidden();
  await page.locator("#tx-file").setInputFiles("public/examples/story.mp4");
  await expect(page.locator("#tx-output")).toContainText(/red kite flew across the sky/i, { timeout: 60_000 });
  const txt = await download(page, page.locator("#tx-txtBtn"), /^story-transcript\.txt$/);
  expect(txt.toString()).toBe(await page.locator("#tx-output").innerText() + "\n");
  expect(requests).toEqual([expect.stringContaining(pin.sha256), expect.stringContaining(pin.sha256)]);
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

// The browser's own Cache Storage, opened late. The page runs the function from its
// source, the way the tools' workers get it, against a file from a stand-in address.
for (const outcome of ["opens", "is missing", "is denied"]) {
  test("@transcribe @telemetry @error a load cancelled before its storage " + outcome + " reports and downloads nothing, and Retry works", async ({ page }) => {
    const url = "https://models.tooldrawer.app/v1/cancel-example.bin", body = Buffer.from("a small stand-in model");
    let served = 0;
    await page.context().route(url, route => {
      served++;
      return route.fulfill({ body, headers: { "access-control-allow-origin": "*" } });
    });
    await page.goto("/health");
    const seen = await page.evaluate(async ({ source, url, outcome }) => {
      const load = (0, eval)("(" + source + ")"), bucket = "cancel-example";
      const text = "a small stand-in model", size = text.length;
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
      const integrity = "sha256-" + btoa(String.fromCharCode(...digest));
      const open = caches.open.bind(caches), { match } = Cache.prototype;
      let reads = 0, loads = 0, release;
      Cache.prototype.match = function (...args) { reads++; return match.apply(this, args); };
      const gate = new Promise(resolve => { release = resolve; });
      const hold = async name => {
        await gate;
        if (outcome === "is denied") throw new DOMException("Denied", "SecurityError");
        return outcome === "opens" ? open(name) : undefined;
      };
      const run = async (signal, notes) => {
        try {
          const bytes = await load(url, integrity, size, signal, async () => {
            loads++;
            return new Uint8Array(await (await fetch(url, { signal })).arrayBuffer());
          }, bucket, note => notes.push(note.stage));
          return new TextDecoder().decode(bytes);
        } catch (error) { return error.name; }
      };
      Object.defineProperty(caches, "open", { configurable: true, value: hold });
      const stop = new AbortController(), notes = [];
      const pending = run(stop.signal, notes);
      stop.abort();
      release();
      const cancelled = { result: await pending, notes, reads, loads };
      // The person tries again, then once more with the file saved.
      delete caches.open;
      const retryNotes = [], savedNotes = [];
      const retry = await run(new AbortController().signal, retryNotes);
      const saved = await run(new AbortController().signal, savedNotes);
      return { cancelled, retry, retryNotes, saved, savedNotes, loads };
    }, { source: cachedModel.toString(), url, outcome });
    const text = body.toString();
    expect(seen).toEqual({
      cancelled: { result: "AbortError", notes: [], reads: 0, loads: 0 },
      retry: text, retryNotes: ["cache_miss"], saved: text, savedNotes: ["cache_hit"], loads: 1,
    });
    expect(served).toBe(1);
  });
}
