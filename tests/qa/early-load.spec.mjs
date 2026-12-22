// Pressing Choose loads the model while the file picker is open, so the first
// file does not wait for the whole download. Opening the page downloads none.
// Most tests here use a model host they control: it can pause a download part
// way, drop it or refuse it.
import { createServer } from "node:http";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { capture } from "./capture-metrics.mjs";
import { test, expect } from "./fixture.mjs";

const MODEL = {
  upscale: /super-resolution-10/,
  cutout: /ormbg/,
  "clean-audio": /rnnoise/,
  transcribe: /moonshine/,
};
const chooseButton = (page, id) => id === "transcribe" ? page.locator("#tx-pickBtn") : page.locator(`main[data-panel="${id}"] .pick`);
// Model files, which the mirror names by hash, and the runtime's WebAssembly.
function weights(context, id) {
  const asked = [];
  context.on("request", (r) => { if (MODEL[id].test(r.url()) || /models\.tooldrawer\.app|\.wasm$/.test(r.url())) asked.push(r.url()); });
  return asked;
}

for (const id of Object.keys(MODEL)) {
  test(`@${id} Choose starts the model download before a file is picked`, async ({ page, context }) => {
    const asked = weights(context, id);
    await page.goto("/" + id);
    const choose = chooseButton(page, id);
    await expect(choose).toBeVisible();
    await page.waitForTimeout(1500);
    expect(asked, "opening the page").toEqual([]);
    const picker = page.waitForEvent("filechooser");
    await choose.click();
    await picker;
    await expect.poll(() => asked.length, { timeout: 15_000 }).toBeGreaterThan(0);
  });

  for (const [who, device] of Object.entries({
    "a data-saving connection": { connection: { saveData: true, effectiveType: "4g" } },
    "a slow connection": { connection: { saveData: false, effectiveType: "3g" } },
    "an iPhone": { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 Version/26.0 Mobile/15E148 Safari/604.1", platform: "iPhone", connection: undefined },
    "an Android phone": { userAgent: "Mozilla/5.0 (Linux; Android 16; Pixel) AppleWebKit/537.36 Chrome/140.0.0.0 Mobile Safari/537.36", platform: "Linux armv81" },
  })) test(`@${id} ${who} waits for the file`, async ({ page, context }) => {
    const asked = weights(context, id);
    await page.addInitScript((device) => {
      for (const [key, value] of Object.entries(device)) Object.defineProperty(navigator, key, { configurable: true, value });
    }, device);
    await page.goto("/" + id);
    const picker = page.waitForEvent("filechooser");
    await chooseButton(page, id).click();
    await picker;
    await page.waitForTimeout(1500);
    expect(asked).toEqual([]);
  });
}

// ---- A model host this file controls. ----
const HOSTS = /^https:\/\/(?:models\.tooldrawer\.app|huggingface\.co)\//;
const { models = {} } = await readFile("src/tools/model-files.json", "utf8").then((s) => { const m = JSON.parse(s); return { models: m.models ?? m }; });
// The backup host's address for a file, and its hash on the mirror.
const hashes = new Map(Object.entries(models).flatMap(([name, { files, repo, revision }]) =>
  Object.entries(files ?? {}).map(([path, { sha256 }]) => [`https://huggingface.co/${repo || "onnx-community/" + name}/resolve/${revision}/${path}`, sha256])));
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
        while (body.length > 100_000 && at / body.length >= host.stop && !res.destroyed) await new Promise((r) => { resume.push(r); setTimeout(r, 200); });
        if (!res.write(body.subarray(at, at + step))) await Promise.race([once(res, "drain"), once(res, "close")]).catch(() => {});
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
  progress: (page) => page.locator(`main[data-panel="${id}"] .readout .note`),
  error: (page) => page.locator(`main[data-panel="${id}"] .readout .note`),
  retry: (page) => page.locator(`main[data-panel="${id}"]`).getByRole("button", { name: "Retry", exact: true }),
  sample: (page) => page.locator(`main[data-panel="${id}"] .example`),
  cancel: (page) => page.locator(`main[data-panel="${id}"]`).getByRole("button", { name: "Cancel", exact: true }),
  done: (page) => expect(page.locator(`main[data-panel="${id}"] .output > *`).first()).toBeVisible({ timeout: 90_000 }),
});
const TOOLS = {
  "cutout": { ...studio("cutout", "public/examples/daisy.png"), model: "segment", bucket: "transformers-cache", shows: /^Loading model · \d+ MB$/ },
  "cutout cpu": { ...studio("cutout", "public/examples/daisy.png"), cpu: true, model: "segment", bucket: "transformers-cache", shows: /^Loading model · \d+ MB$/ },
  "upscale": { ...studio("upscale", "public/examples/butterfly.png"), model: "upscale", bucket: "tooldrawer-compact-v1", shows: /^Loading the local model…$/ },
  "clean-audio": { ...studio("clean-audio", "public/examples/original.mp3"), model: "denoise", shows: /./ },
  "transcribe": {
    id: "transcribe", file: "public/examples/jfk.wav", model: "moonshine", bucket: "transformers-cache",
    shows: /^(?:Loading speech model · \d+ MB|Preparing transcription…)$/,
    root: (page) => page.locator('main[data-panel="transcribe"]'),
    progress: (page) => page.locator("#tx-progLabel"),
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
// The model loads the page reported: how many began, and how each ended.
const loads = (events, tool) => Object.values(Object.groupBy(events.filter((e) => e.event === "model_load" && e.model_id === tool.model), (e) => e.load))
  .map((group) => group.map((e) => e.action).filter((a) => /^(?:start|ready|failed|cancelled)$/.test(a)).join(" "));
const once_ = (host) => { const names = host.big().map((s) => s.url.replace(/\.gz$/, "")); expect(names.length, names.join("\n")).toBe(new Set(names).size); };
const saved = (page, tool) => page.evaluate(async (bucket) => {
  if (!(await caches.keys()).includes(bucket)) return 0;
  const cache = await caches.open(bucket);
  let bytes = 0;
  for (const key of await cache.keys()) bytes += (await (await cache.match(key)).arrayBuffer()).byteLength;
  return bytes;
}, tool.bucket);

for (const [name, tool] of Object.entries(TOOLS)) {
  lab(`@${tool.id} @lab ${name}: one download whenever the file arrives, with honest progress`, async ({ page, host }) => {
    host.stop = 0.05;
    const events = await open(page, tool);
    // Choose, cancel, Choose twice more.
    await choose(page, tool);
    await tool.root(page).locator('input[type="file"]').first().dispatchEvent("cancel");
    await choose(page, tool);
    const picker = await choose(page, tool);
    await expect.poll(() => host.big().length, { timeout: 30_000 }).toBeGreaterThan(0);
    host.until(0.5);
    await page.waitForTimeout(500);
    await picker.setFiles(tool.file);
    host.until(0.6);
    if (name !== "clean-audio") await expect(tool.progress(page)).toHaveText(tool.shows, { timeout: 15_000 });
    host.until(1);
    await tool.done(page);
    once_(host);
    await expect(tool.retry(page)).toBeHidden();
    await expect.poll(() => loads(events, tool)).toEqual(["start ready"]);
  });

  for (const share of [0.05, 0.99]) lab(`@${tool.id} @lab ${name}: a file picked at ${share * 100} percent`, async ({ page, host }) => {
    host.stop = share;
    const events = await open(page, tool);
    const picker = await choose(page, tool);
    await expect.poll(() => host.big().length, { timeout: 30_000 }).toBeGreaterThan(0);
    await page.waitForTimeout(1000);
    await picker.setFiles(tool.file);
    await page.waitForTimeout(1000);
    host.until(1);
    await tool.done(page);
    once_(host);
    await expect.poll(() => loads(events, tool)).toEqual(["start ready"]);
  });

  lab(`@${tool.id} @lab ${name}: Choose at once, then the sample at once`, async ({ page, host }) => {
    const events = await open(page, tool, { settle: 0 });
    await choose(page, tool);
    await tool.sample(page).click();
    await tool.done(page);
    once_(host);
    await expect.poll(() => loads(events, tool)).toEqual(["start ready"]);
  });

  lab(`@${tool.id} @lab ${name}: leaving the tool stops the download, and coming back starts none`, async ({ page, host }) => {
    host.stop = 0.3;
    await open(page, tool);
    await choose(page, tool);
    await expect.poll(() => host.big().length, { timeout: 30_000 }).toBeGreaterThan(0);
    await page.waitForTimeout(500);
    const go = async (id) => {
      await page.locator("#toolSwitch").click();
      await page.locator(`.dr-item[data-tool="${id}"]`).first().click();
      await expect(page.locator("main:visible")).toHaveAttribute("data-panel", id);
    };
    await go(tool.id === "upscale" ? "cutout" : "upscale");
    await expect.poll(() => host.big().filter((s) => s.state === "open").length).toBe(0);
    const before = host.sent.length;
    await go(tool.id);
    await page.waitForTimeout(1500);
    expect(host.sent.length).toBe(before);
  });

  lab(`@${tool.id} @lab ${name}: the network drops part way, one error shows, and Retry finishes`, async ({ page, host }) => {
    host.stop = 0.5;
    const events = await open(page, tool);
    const picker = await choose(page, tool);
    await expect.poll(() => host.big().length, { timeout: 30_000 }).toBeGreaterThan(0);
    await page.waitForTimeout(500);
    host.drop();
    await page.waitForTimeout(1500);
    // Nobody is waiting yet, so nothing is said.
    await expect(tool.retry(page)).toBeHidden();
    await picker.setFiles(tool.file);
    await expect(tool.retry(page)).toBeVisible({ timeout: 60_000 });
    await expect(tool.error(page)).toContainText(/connection|download/i);
    host.back();
    await tool.retry(page).click();
    await tool.done(page);
    await expect(tool.retry(page)).toBeHidden();
    await expect.poll(() => loads(events, tool).filter((l) => l === "start ready").length).toBe(1);
    console.log(name, "drop:", JSON.stringify(loads(events, tool)));
  });

  lab(`@${tool.id} @lab ${name}: Cancel while joined stops the download, and Choose starts it again`, async ({ page, host }) => {
    host.stop = 0.3;
    await open(page, tool);
    const picker = await choose(page, tool);
    await expect.poll(() => host.big().length, { timeout: 30_000 }).toBeGreaterThan(0);
    await picker.setFiles(tool.file);
    await page.waitForTimeout(1000);
    await tool.cancel(page).click();
    await expect.poll(() => host.big().filter((s) => s.state === "open").length).toBe(0);
    const before = host.big().length;
    host.until(1);
    const again = await choose(page, tool);
    await expect.poll(() => host.big().length, { timeout: 15_000 }).toBeGreaterThan(before);
    await again.setFiles(tool.file);
    await tool.done(page);
  });

  if (name !== "clean-audio") lab(`@${tool.id} @lab ${name}: clearing the saved models part way still leaves a saved copy`, async ({ page, host }) => {
    host.stop = 0.5;
    await open(page, tool);
    const picker = await choose(page, tool);
    await expect.poll(() => host.big().length, { timeout: 30_000 }).toBeGreaterThan(0);
    await page.waitForTimeout(500);
    await page.getByRole("button", { name: "How it works" }).click();
    await page.locator("#clearCacheBtn").click();
    await expect(page.locator("#clearCacheBtn")).toBeEnabled();
    await page.getByRole("dialog", { name: "How it works" }).getByRole("button", { name: "Close" }).click();
    host.until(1);
    await picker.setFiles(tool.file);
    await tool.done(page);
    await expect.poll(() => saved(page, tool)).toBeGreaterThan(200_000);
  });

  lab(`@${tool.id} @lab ${name}: the backup host takes over when the first refuses`, async ({ page, host }) => {
    lab.skip(name === "upscale", "This file has one host");
    host.refuse = (url) => /models\.tooldrawer\.app/.test(url) ? 503 : false;
    const events = await open(page, tool);
    const picker = await choose(page, tool);
    await expect.poll(() => events.some((e) => e.event === "model_load" && e.action === "ready"), { timeout: 60_000 }).toBe(true);
    await picker.setFiles(tool.file);
    await tool.done(page);
    const ready = events.find((e) => e.event === "model_load" && e.action === "ready");
    expect.soft(ready).toMatchObject({ mirror_fallback: true, fallback_reason: "mirror_http_5xx" });
    expect(loads(events, tool)).toEqual(["start ready"]);
  });

  if (name !== "clean-audio") lab(`@${tool.id} @lab ${name}: full storage still gives a result from one download`, async ({ page, host, context }) => {
    const events = await open(page, tool);
    const cdp = await context.newCDPSession(page);
    await cdp.send("Storage.overrideQuotaForOrigin", { origin: new URL(page.url()).origin, quotaSize: 100_000 });
    const picker = await choose(page, tool);
    await expect.poll(() => events.some((e) => e.event === "model_load" && e.action === "ready"), { timeout: 60_000 }).toBe(true);
    await picker.setFiles(tool.file);
    await tool.done(page);
    once_(host);
    expect(await saved(page, tool)).toBeLessThan(200_000);
    expect(loads(events, tool)).toEqual(["start ready"]);
  });

  if (name !== "clean-audio") lab(`@${tool.id} @lab ${name}: two tabs choosing together`, async ({ page, host, context }) => {
    host.stop = 0.5;
    const events = await open(page, tool), other = await context.newPage();
    await open(other, tool);
    const a = await choose(page, tool), b = await choose(other, tool);
    await page.waitForTimeout(1500);
    host.until(1);
    await a.setFiles(tool.file);
    await b.setFiles(tool.file);
    await tool.done(page);
    await tool.done(other);
    console.log(name, "two tabs:", host.big().length, "requests for", new Set(host.big().map((s) => s.url)).size, "files");
    await expect.poll(() => loads(events, tool)).toEqual(["start ready"]);
  });

  if (name.startsWith("cutout") || name === "upscale") for (const settle of [0, 2500]) lab(`@${tool.id} @lab ${name}: a damaged saved copy, Choose after ${settle} ms`, async ({ page, host }) => {
    const url = name === "upscale" ? "https://huggingface.co/onnxmodelzoo/super-resolution-10/resolve/395472c4b6b92f788357237983d83fd913cfe7e3/super-resolution-10.onnx"
      : "https://huggingface.co/onnx-community/ormbg-ONNX/resolve/main/onnx/model_quantized.onnx";
    await page.goto("/health");
    await page.evaluate(async ({ bucket, url }) => (await caches.open(bucket)).put(url, new Response(new Uint8Array(4096).fill(7))), { bucket: tool.bucket, url });
    const events = await open(page, tool, { settle });
    const picker = await choose(page, tool);
    await page.waitForTimeout(1500);
    await picker.setFiles(tool.file);
    await tool.done(page);
    await expect(tool.retry(page)).toBeHidden();
    once_(host);
    expect(await saved(page, tool)).toBeGreaterThan(200_000);
    console.log(name, "damaged", settle, JSON.stringify(loads(events, tool)));
  });
}

lab("@cutout @lab a GPU that fails once the weights arrived costs no second download", async ({ page, host, context }) => {
  host.stop = 0.5;
  await context.route(/onnxruntime-web@[^/]+\/dist\/ort\.webgpu\.min\.mjs/, (route) => route.fulfill({
    contentType: "text/javascript", headers: { "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin" },
    body: "export const env = { wasm: {} }; export const InferenceSession = { create: async () => { throw Error('Failed to create a WebGPU device'); } };" }));
  const tool = TOOLS.cutout, events = await open(page, tool);
  const picker = await choose(page, tool);
  await expect.poll(() => host.big().length, { timeout: 30_000 }).toBeGreaterThan(0);
  await picker.setFiles(tool.file);
  await page.waitForTimeout(800);
  host.until(1);
  await tool.done(page);
  once_(host);
  await expect(tool.retry(page)).toBeHidden();
  await expect.poll(() => loads(events, tool)).toEqual(["start failed", "start ready"]);
});
