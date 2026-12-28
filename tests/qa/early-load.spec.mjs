// One load per model, whichever started first. Opening a website tool loads its
// model: quietly when a copy is saved here, or as a download with one progress
// line and one Cancel. Choose starts it if opening did not, and the job joins it.
// Most tests here use a model host they control: it can pause a download part
// way, drop it or refuse it.
import { createServer } from "node:http";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { webUpscaler } from "../../src/tools/real-upscale.js";
import { capture } from "./capture-metrics.mjs";
import { test, expect } from "./fixture.mjs";

const chooseButton = (page, id) => id === "transcribe" ? page.locator("#tx-pickBtn") : page.locator(`main[data-panel="${id}"] .pick`);

const WEIGHTS = url => url.startsWith(webUpscaler.object) || url === webUpscaler.url;
for (const [who, device] of Object.entries({
  "a data-saving connection": { connection: { saveData: true, effectiveType: "4g" } },
  "a slow connection": { connection: { saveData: false, effectiveType: "3g" } },
})) test(`@site @upscale ${who} waits for the file`, async ({ page, context }) => {
  const asked = [];
  context.on("request", r => { if (WEIGHTS(r.url())) asked.push(r.url()); });
  await page.addInitScript((device) => {
    for (const [key, value] of Object.entries(device)) Object.defineProperty(navigator, key, { configurable: true, value });
  }, device);
  await page.goto("/upscale");
  const picker = page.waitForEvent("filechooser");
  await chooseButton(page, "upscale").click();
  await picker;
  await page.waitForTimeout(1500);
  expect(asked).toEqual([]);
});

// ---- A model host this file controls. ----
// The Audio Enhancer's backup is its npm package.
const HOSTS = /^https:\/\/(?:models\.tooldrawer\.app|huggingface\.co|cdn\.jsdelivr\.net\/npm\/@shiguredo)\//;
const { models = {} } = await readFile("src/tools/model-files.json", "utf8").then((s) => { const m = JSON.parse(s); return { models: m.models ?? m }; });
// The backup host's address for a file, and its hash on the mirror.
const hashes = new Map(Object.entries(models).flatMap(([name, { files, repo, revision, npm }]) =>
  Object.entries(files ?? {}).map(([path, { sha256 }]) => [npm ? `https://cdn.jsdelivr.net/npm/${npm}/${path}`
    : `https://huggingface.co/${repo || "onnx-community/" + name}/resolve/${revision}/${path}`, sha256])));
const copies = new Map();
function bytesOf(url) {
  const sha = hashes.get(url) ?? /\/v1\/([0-9a-f]{64})\.bin/.exec(url)?.[1];
  const from = sha ? `https://models.tooldrawer.app/v1/${sha}.bin` : url;
  if (!copies.has(from)) copies.set(from, readFile(`dist/qa-models/${sha}.bin`).catch(async () => {
    const response = await fetch(from);
    if (!response.ok) throw Error("HTTP " + response.status + " for a model file");
    return Buffer.from(await response.arrayBuffer());
  }));
  return copies.get(from);
}
async function modelHost(context) {
  const host = { stop: 1, refuse: () => false, sent: [] };
  let resume = [];
  const server = createServer(async (req, res) => {
    const url = decodeURIComponent(req.url.slice(1)), log = { url, state: "open" };
    host.sent.push(log);
    res.on("close", () => { log.state = res.writableFinished ? "done" : "stopped"; });
    try {
      const body = await bytesOf(url), step = Math.max(4096, Math.ceil(body.length / 100));
      res.writeHead(200, { "content-length": body.length, "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin" });
      for (let at = 0; at < body.length && !res.destroyed; at += step) {
        if (host.interruptMirror && body.length > 4 * 1024 * 1024 && at >= body.length / 2 &&
            url.startsWith("https://models.tooldrawer.app/")) {
          log.interrupted = true;
          return res.destroy();
        }
        while (body.length > 100_000 && at / body.length >= host.stop && !res.destroyed) await new Promise((r) => { resume.push(r); setTimeout(r, 200); });
        if (res.destroyed) return;
        if (!res.write(body.subarray(at, at + step))) {
          // Remove the losing listener at every chunk, including on cancellation.
          const controller = new AbortController();
          const wait = event => once(res, event, { signal: controller.signal });
          try { await Promise.race([wait("drain"), wait("close")]); }
          finally { controller.abort(); }
        }
      }
      res.end();
    } catch (error) { log.error = error.message; res.destroy(); }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  await context.route(HOSTS, (route) => {
    const url = route.request().url(), refused = host.refuse(url);
    if (refused) return refused === true ? route.abort("internetdisconnected") : route.fulfill({ status: refused, headers: { "access-control-allow-origin": "*" } });
    return route.fulfill({ status: 302, headers: { "access-control-allow-origin": "*", location: origin + "/" + encodeURIComponent(url) } });
  });
  // Let the download go on to this share of the file.
  host.until = (share) => { host.stop = share; for (const r of resume.splice(0)) r(); };
  // The network goes away: open downloads end and new ones fail.
  host.drop = () => { host.refuse = () => true; server.closeAllConnections(); };
  host.back = () => { host.refuse = () => false; host.until(1); };
  host.big = () => host.sent.filter((s) => !/config|tokenizer|preprocessor/.test(s.url));
  host.close = () => { server.closeAllConnections(); server.close(); };
  return host;
}

// Each tool, with its file, and where its progress, result and error show.
const studio = (id, file) => ({
  id, file,
  root: (page) => page.locator(`main[data-panel="${id}"]`),
  error: (page) => page.locator(`main[data-panel="${id}"] .readout .note`),
  retry: (page) => page.locator(`main[data-panel="${id}"]`).getByRole("button", { name: "Retry", exact: true }),
  sample: (page) => page.locator(`main[data-panel="${id}"] .example`),
  cancel: (page) => page.locator(`main[data-panel="${id}"]`).getByRole("button", { name: "Cancel", exact: true }),
  done: (page) => expect(page.locator(`main[data-panel="${id}"] .output > *`).first()).toBeVisible({ timeout: 90_000 }),
});
const TOOLS = {
  "cutout": { ...studio("cutout", "public/examples/daisy.png"), model: "segment", bucket: "transformers-cache" },
  "cutout cpu": { ...studio("cutout", "public/examples/daisy.png"), cpu: true, model: "segment", bucket: "transformers-cache" },
  "upscale": { ...studio("upscale", "public/examples/butterfly.png"), model: "upscale", bucket: "tooldrawer-compact-v1" },
  "upscale cpu": { ...studio("upscale", "public/examples/butterfly.png"), cpu: true, model: "upscale", bucket: "tooldrawer-compact-v1" },
  "clean-audio": { ...studio("clean-audio", "public/examples/original.mp3"), model: "denoise" },
  "transcribe": {
    id: "transcribe", file: "public/examples/jfk.wav", model: "moonshine", bucket: "transformers-cache",
    root: (page) => page.locator('main[data-panel="transcribe"]'),
    error: (page) => page.locator("#tx-err"),
    retry: (page) => page.locator("#tx-retry"),
    sample: (page) => page.locator("#tx-sampleBtn"),
    cancel: (page) => page.locator("#tx-cancel"),
    done: (page) => expect(page.locator("#tx-output")).toContainText(/\w+ \w+ \w+/, { timeout: 90_000 }),
  },
};

const lab = test.extend({
  host: async ({ context }, use) => {
    const host = await modelHost(context);
    await use(host);
    host.close();
  },
});
// Open a tool with detailed reports on, all answered here.
async function open(page, tool, { settle = 800 } = {}) {
  await page.addInitScript((cpu) => {
    localStorage.setItem("td-metrics-v1", "on");
    if (cpu) Object.defineProperty(Navigator.prototype, "gpu", { configurable: true, get: () => undefined });
  }, !!tool.cpu);
  const events = await capture(page);
  await page.goto("/" + tool.id);
  await expect(chooseButton(page, tool.id)).toBeVisible();
  await page.waitForTimeout(settle);
  return events;
}
async function choose(page, tool) {
  const picker = page.waitForEvent("filechooser");
  await chooseButton(page, tool.id).click();
  return picker;
}
// The line above the tool: its download, its Cancel, and what it says after.
const line = (page) => page.locator(".open-download");
const stop = (page) => page.getByRole("button", { name: "Cancel model download" });
const ready = (page) => expect(page.locator(".model-note .ready")).toHaveText("Ready on this device", { timeout: 90_000 });
const downloading = (host) => expect.poll(() => host.big().length, { timeout: 30_000 }).toBeGreaterThan(0);
const stopped = (host) => expect.poll(() => host.big().filter((s) => s.state === "open").length).toBe(0);
// The model loads the page reported: how many began, and how each ended.
// Background Remover loads a second model only for a photo with holes in its subject.
// It has its own load, once, and is not a repeat of the first.
const second = (e) => /^is-net/.test(e.model_rev);
const loads = (events, tool) => {
  const all = events.filter((e) => e.event === "model_load" && e.model_id === tool.model);
  expect(all.filter((e) => second(e) && e.action === "start").length, "loads of the second model").toBeLessThanOrEqual(1);
  return Object.values(Object.groupBy(all.filter((e) => !second(e)), (e) => e.load))
    .map((group) => group.map((e) => e.action).filter((a) => /^(?:start|ready|failed|cancelled)$/.test(a)).join(" "));
};
const SECOND_FILES = Object.values(models["IS-Net"].files).flatMap((file) => [file.sha256, file.compact?.sha256]).filter(Boolean);
const first = (host) => host.sent.filter((s) => !SECOND_FILES.some((sha) => s.url.includes(sha) || hashes.get(s.url) === sha));
const each = (host) => { const names = host.big().map((s) => s.url.replace(/\.gz$/, "")); expect(names.length, names.join("\n")).toBe(new Set(names).size); };
const saved = (page, tool) => page.evaluate(async (bucket) => {
  if (!(await caches.keys()).includes(bucket)) return 0;
  const cache = await caches.open(bucket);
  let bytes = 0;
  for (const key of await cache.keys()) bytes += (await (await cache.match(key)).arrayBuffer()).byteLength;
  return bytes;
}, tool.bucket);

for (const [name, tool] of Object.entries(TOOLS)) {
  if (tool.id === "transcribe" || tool.id === "cutout") {
    lab(`@${tool.id} @lab ${name} can finish after repeated mid-file drops on the mirror`, async ({ page, host }) => {
      host.interruptMirror = true;
      const events = await open(page, tool, { settle: 0 });
      await tool.root(page).locator('input[type="file"]').first().setInputFiles(tool.file);
      const retry = tool.retry(page);
      const result = tool.id === "transcribe" ? page.locator("#tx-txtBtn") :
        tool.root(page).getByRole("button", { name: "Save transparent PNG" });
      // A preload or the engine's own retry can account for one of the two failures.
      for (let attempt = 0; attempt < 2; attempt++) {
        await expect(retry.or(result).filter({ visible: true }).first()).toBeVisible({ timeout: 60_000 });
        if (await result.isVisible()) break;
        const before = host.sent.length;
        await retry.click();
        // The preload can already have started the backup. Retry may join it
        // and finish the job without asking for a fourth copy of the model.
        await expect.poll(async () => host.sent.length > before || await result.isVisible(),
          { timeout: 30_000 }).toBe(true);
      }
      await tool.done(page);
      await expect(result).toBeEnabled();
      expect(host.sent.filter(s => s.interrupted).length).toBeGreaterThanOrEqual(2);
      expect(host.sent.some(s => hashes.has(s.url) && s.state === "done")).toBe(true);
      await expect.poll(() => events.find(e => e.event === "model_load" && e.action === "ready"))
        .toMatchObject({ mirror_fallback: true, fallback_reason: expect.stringMatching(/^(mirror_network|truncated)$/) });
    });
  }

  lab(`@${tool.id} @lab ${name}: opening, Choose and the file share one download and one progress line`, async ({ page, context, host }) => {
    const engines = [];
    context.on("request", (r) => { if (/\.wasm$/.test(r.url())) engines.push(r.url()); });
    host.stop = 0.5;
    const events = await open(page, tool);
    await downloading(host);
    await expect(line(page).getByRole("progressbar", { name: "Downloading model" })).toBeVisible();
    // Choose, cancel, Choose twice more.
    await choose(page, tool);
    await tool.root(page).locator('input[type="file"]').first().dispatchEvent("cancel");
    await choose(page, tool);
    const picker = await choose(page, tool);
    await picker.setFiles(tool.file);
    await expect(page.getByRole("progressbar", { name: "Downloading model" })).toHaveCount(1);
    await expect(line(page)).toBeHidden();
    host.until(1);
    await tool.done(page);
    await expect(line(page)).toBeHidden();
    await expect(tool.retry(page)).toBeHidden();
    each(host);
    // The photo tools' GPU workers ask for their runtime early, then again from
    // the browser's cache, which this file's model host turns off.
    if (!["cutout", "upscale"].includes(name)) expect(engines.length, engines.join("\n")).toBe(new Set(engines).size);
    await expect.poll(() => loads(events, tool)).toEqual(["start ready"]);
    await expect.poll(() => events.find((e) => e.event === "run_finished")?.warm ?? false).toBe(false);
  });

  for (const share of [0.05, 0.99]) lab(`@${tool.id} @lab ${name}: a file picked at ${share * 100} percent`, async ({ page, host }) => {
    host.stop = share;
    const events = await open(page, tool);
    await downloading(host);
    await tool.root(page).locator('input[type="file"]').first().setInputFiles(tool.file);
    await page.waitForTimeout(1000);
    host.until(1);
    await tool.done(page);
    each(host);
    await expect.poll(() => loads(events, tool)).toEqual(["start ready"]);
  });

  lab(`@${tool.id} @lab ${name}: Choose at once, then the sample at once`, async ({ page, host }) => {
    const events = await open(page, tool, { settle: 0 });
    await choose(page, tool);
    await tool.sample(page).click();
    await tool.done(page);
    each(host);
    await expect.poll(() => loads(events, tool)).toEqual(["start ready"]);
  });

  lab(`@${tool.id} @lab ${name}: on the next visit a saved model loads quietly, with no download`, async ({ page, host }) => {
    const events = await open(page, tool);
    await ready(page);
    await expect.poll(() => loads(events, tool)).toEqual(["start ready"]);
    const before = first(host).length;
    events.length = 0;
    await page.addInitScript(() => addEventListener("DOMContentLoaded", () => {
      new MutationObserver(() => { if (document.querySelector(".open-download:not([hidden])")) window.sawLine = true; })
        .observe(document, { subtree: true, childList: true, attributes: true });
    }));
    await page.reload();
    await ready(page);
    await expect.poll(() => loads(events, tool), { timeout: 30_000 }).toEqual(["start ready"]);
    expect(await page.evaluate(() => window.sawLine)).toBeUndefined();
    // Choose finds it in memory, and so does the file.
    const picker = await choose(page, tool);
    await page.waitForTimeout(500);
    await picker.setFiles(tool.file);
    await tool.done(page);
    expect(first(host).length).toBe(before);
    await expect.poll(() => events.some((e) => e.event === "run_finished")).toBe(true);
    expect(events.find((e) => e.event === "run_finished").warm ?? true).toBe(true);
    expect(loads(events, tool)).toEqual(["start ready"]);
  });

  lab(`@${tool.id} @lab ${name}: leaving the tool stops the download, and coming back starts it again`, async ({ page, host }) => {
    host.stop = 0.3;
    await open(page, tool);
    await downloading(host);
    const go = async (id) => {
      await page.locator("#toolSwitch").click();
      await page.locator(`.dr-item[data-tool="${id}"]`).first().click();
      await expect(page.locator("main:visible")).toHaveAttribute("data-panel", id);
    };
    const mine = new Set(host.big().map((s) => s.url));
    const open_ = () => host.big().filter((s) => mine.has(s.url) && s.state === "open").length;
    await go(tool.id === "upscale" ? "cutout" : "upscale");
    await expect.poll(open_).toBe(0);
    await go(tool.id);
    await expect.poll(open_).toBeGreaterThan(0);
    host.until(1);
    await ready(page);
  });

  lab(`@${tool.id} @lab ${name}: the network drops part way, then Choose or Retry finishes`, async ({ page, host }) => {
    host.stop = 0.5;
    const events = await open(page, tool);
    await downloading(host);
    host.drop();
    // Nobody is waiting yet, so nothing is said.
    await expect(line(page)).toBeHidden({ timeout: 60_000 });
    await expect(tool.retry(page)).toBeHidden();
    const picker = await choose(page, tool);
    await picker.setFiles(tool.file);
    // Wait for the failure itself. The progress line says "download" too.
    if (tool.id !== "transcribe") await expect(tool.retry(page)).toBeVisible({ timeout: 60_000 });
    await expect(tool.error(page)).toContainText(/connection|download/i, { timeout: 60_000 });
    host.back();
    await tool.retry(page).click();
    await tool.done(page);
    await expect(tool.retry(page)).toBeHidden();
    await expect.poll(() => loads(events, tool).filter((l) => l === "start ready").length).toBe(1);
    console.log(name, "drop:", JSON.stringify(loads(events, tool)), JSON.stringify(events.filter((e) => e.event === "error").map((e) => [e.action, e.err_code, e.fallback])));
  });

  lab(`@${tool.id} @lab ${name}: after a failed load, Choose starts it again with the same line`, async ({ page, host }) => {
    host.refuse = () => true;
    await open(page, tool, { settle: 0 });
    await expect(page.locator(".model-note")).toContainText("MB download", { timeout: 60_000 });
    host.back();
    host.stop = 0.5;
    await choose(page, tool);
    await downloading(host);
    await expect(line(page)).toBeVisible();
    await expect(stop(page)).toBeVisible();
    host.until(1);
    await ready(page);
    await expect(line(page)).toBeHidden();
  });

  lab(`@${tool.id} @lab ${name}: Cancel in the line stops the download until there is a file`, async ({ page, host }) => {
    host.stop = 0.5;
    const events = await open(page, tool);
    await downloading(host);
    await stop(page).click();
    await stopped(host);
    await expect(line(page)).toBeHidden();
    await expect.poll(() => loads(events, tool)).toEqual(["start cancelled"]);
    const before = host.sent.length;
    const picker = await choose(page, tool);
    await page.waitForTimeout(1500);
    expect(host.sent.length).toBe(before);
    host.until(1);
    await picker.setFiles(tool.file);
    await tool.done(page);
    await ready(page);
    expect(await page.evaluate(() => Object.values(localStorage).length)).toBeGreaterThan(0);
  });

  lab(`@${tool.id} @lab ${name}: Cancel in a job that joined stops the download, and Choose starts it again`, async ({ page, host }) => {
    host.stop = 0.3;
    await open(page, tool);
    await downloading(host);
    const picker = await choose(page, tool);
    await picker.setFiles(tool.file);
    await page.waitForTimeout(1000);
    await tool.cancel(page).click();
    await stopped(host);
    const before = host.big().length;
    host.until(1);
    const again = await choose(page, tool);
    await expect.poll(() => host.big().length, { timeout: 15_000 }).toBeGreaterThan(before);
    await again.setFiles(tool.file);
    await tool.done(page);
  });

  lab(`@${tool.id} @lab ${name}: clearing the saved models part way stops the download and saves nothing`, async ({ page, host }) => {
    host.stop = 0.5;
    await open(page, tool);
    await downloading(host);
    await page.getByRole("button", { name: "How it works" }).click();
    await page.locator("#clearCacheBtn").click();
    await expect(page.locator("#clearCacheBtn")).toBeEnabled();
    await page.getByRole("dialog", { name: "How it works" }).getByRole("button", { name: "Close" }).click();
    await stopped(host);
    host.until(1);
    await page.waitForTimeout(1500);
    if (tool.bucket) expect(await saved(page, tool)).toBe(0);
    await tool.root(page).locator('input[type="file"]').first().setInputFiles(tool.file);
    await tool.done(page);
    await ready(page);
  });

  lab(`@${tool.id} @lab ${name}: a deleted model stays away until there is a file`, async ({ page, host }) => {
    await open(page, tool);
    await ready(page);
    await expect(line(page)).toBeHidden({ timeout: 60_000 });
    // Deleting while the next visit reads the saved copy, too.
    await page.reload();
    await page.locator(".remove-model").click({ timeout: 60_000 });
    await page.locator("dialog.ask").getByRole("button", { name: "Delete" }).click();
    await expect(page.locator(".model-note")).toContainText("MB download");
    const before = host.sent.length;
    const picker = await choose(page, tool);
    await page.waitForTimeout(1500);
    expect(host.sent.length).toBe(before);
    await picker.setFiles(tool.file);
    await tool.done(page);
    expect(host.sent.length).toBeGreaterThan(before);
    await ready(page);
  });

  lab(`@${tool.id} @lab ${name}: the backup host takes over when the first refuses`, async ({ page, host }) => {
    host.refuse = (url) => /models\.tooldrawer\.app/.test(url) ? 503 : false;
    const events = await open(page, tool);
    await ready(page);
    await expect.poll(() => loads(events, tool)).toEqual(["start ready"]);
    expect(events.find((e) => e.event === "model_load" && e.action === "ready"))
      .toMatchObject({ mirror_fallback: true, fallback_reason: "mirror_http_5xx" });
    await tool.sample(page).click();
    await tool.done(page);
    expect(loads(events, tool)).toEqual(["start ready"]);
  });

  if (tool.bucket) lab(`@${tool.id} @lab ${name}: full storage still gives a result from one download`, async ({ page, host, context }) => {
    await page.goto("/health");
    const cdp = await context.newCDPSession(page);
    await cdp.send("Storage.overrideQuotaForOrigin", { origin: new URL(page.url()).origin, quotaSize: 100_000 });
    const events = await open(page, tool);
    await expect.poll(() => loads(events, tool), { timeout: 60_000 }).toEqual(["start ready"]);
    const picker = await choose(page, tool);
    await page.waitForTimeout(500);
    await picker.setFiles(tool.file);
    await tool.done(page);
    each(host);
    expect(await saved(page, tool)).toBeLessThan(200_000);
    expect(loads(events, tool)).toEqual(["start ready"]);
  });

  if (tool.bucket) lab(`@${tool.id} @lab ${name}: two tabs opening together`, async ({ page, host, context }) => {
    host.stop = 0.5;
    const events = await open(page, tool), other = await context.newPage();
    await open(other, tool);
    await page.waitForTimeout(1500);
    host.until(1);
    await tool.root(page).locator('input[type="file"]').first().setInputFiles(tool.file);
    await tool.root(other).locator('input[type="file"]').first().setInputFiles(tool.file);
    await tool.done(page);
    await tool.done(other);
    console.log(name, "two tabs:", host.big().length, "requests for", new Set(host.big().map((s) => s.url)).size, "files");
    await expect.poll(() => loads(events, tool)).toEqual(["start ready"]);
  });

  if (/^(?:cutout|upscale)/.test(name)) lab(`@${tool.id} @lab ${name}: a damaged saved copy is replaced on Choose, not by opening`, async ({ page, host }) => {
    const url = tool.id === "upscale" ? webUpscaler.url
      : "https://huggingface.co/onnx-community/ormbg-ONNX/resolve/main/onnx/model_quantized.onnx";
    await page.goto("/health");
    await page.evaluate(async ({ bucket, url }) => (await caches.open(bucket)).put(url, new Response(new Uint8Array(4096).fill(7))), { bucket: tool.bucket, url });
    const events = await open(page, tool, { settle: 2500 });
    expect(host.big().map((s) => s.url)).toEqual([]);
    const picker = await choose(page, tool);
    await downloading(host);
    await picker.setFiles(tool.file);
    await tool.done(page);
    await expect(tool.retry(page)).toBeHidden();
    each(host);
    expect(await saved(page, tool)).toBeGreaterThan(200_000);
    console.log(name, "damaged:", JSON.stringify(loads(events, tool)));
  });
}

// The runtime loads and the weights arrive, but the GPU's numbers are wrong.
lab("@cutout @lab a GPU that fails its check while loading costs no second download", async ({ page, host, context }) => {
  await context.route(/onnxruntime-web@[^/]+\/dist\/ort\.(?:webgpu|jspi)\.min\.mjs/, (route) => route.fulfill({
    contentType: "text/javascript", headers: { "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin" },
    body: "const device = { lost: new Promise(() => {}), pushErrorScope() {}, popErrorScope: async () => null };" +
      "export const env = { wasm: {}, webgpu: { device } }; export class Tensor { constructor() {} dispose() {} }" +
      "export const InferenceSession = { create: async () => ({ run: async () => ({ alphas: { getData: async () => new Float32Array(1024 * 1024).fill(1), dispose() {} } }) }) };" }));
  const tool = TOOLS.cutout, events = await open(page, tool);
  lab.skip(!events.some((e) => e.backend === "webgpu"), "No hardware GPU here");
  await expect.poll(() => loads(events, tool), { timeout: 60_000 }).toEqual(["start failed", "start ready"]);
  await ready(page);
  await expect(line(page)).toBeHidden();
  const picker = await choose(page, tool);
  await picker.setFiles(tool.file);
  await tool.done(page);
  each(host);
  await expect(tool.retry(page)).toBeHidden();
  expect(loads(events, tool)).toEqual(["start failed", "start ready"]);
  const errors = events.filter((e) => e.event === "error");
  expect(errors.map((e) => [e.action, e.err_code, e.fallback])).toEqual([["model_session", "webgpu_validation", true]]);
});
