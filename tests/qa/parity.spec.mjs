import { test, expect, localMedia } from "./fixture.mjs";
import { capture } from "./capture-metrics.mjs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { KOKORO_VOICES } from "../../src/tools/kokoro-voices.js";
import { FIND_MOMENTS_ASSETS } from "../../src/tools/find-moments/assets.js";
import { IDENTIFY_SPEAKERS_ASSETS } from "../../src/tools/identify-speakers/assets.js";
import { REMOVE_MUSIC_ASSETS } from "../../src/tools/remove-music/assets.js";
import { ENDPOINTS } from "../../scripts/bench/mcp-perf-server.mjs";
import { VARIANTS } from "../../scripts/parity/cases.mjs";
import { upscaleBackend } from "../../scripts/parity/photos.mjs";
import { editedProblems, findMomentsProblems, identifySpeakersProblems, reframedProblems, removeMusicProblems } from "../../scripts/parity/media.mjs";
import { reportFromList } from "../../scripts/parity/moments-list.mjs";
import { encoderRecord, watchEncoder } from "../../scripts/parity/encoder.mjs";

// The browser half of `npm run parity` (scripts/parity/run.mjs). Each case runs on the standalone
// page, in the real MCP resource from /mcp inside a simulated host (panel) and, for the tools it
// serves, in the directory edition's own resource (directory), with the same
// input, and saves the tool's result the way a person would: a browser download on the website,
// the host's download bridge in the card. The runner compares the saved files with each other and
// with the CLI and local MCP results. Registers nothing unless PARITY_DIR is set; run it through
// `npm run parity`, which writes the run folder (plan.json and the inputs). A PARITY_DIR with no
// plan.json lists every case, for `npm run qa -- --list --json`.
const DIR = process.env.PARITY_DIR;
const PAGE = ["web", "panel", "directory"];
const EDITION = { panel: ENDPOINTS[0], directory: ENDPOINTS[1] };
const QA_MODELS_DIR = fileURLToPath(new URL("../../dist/qa-models", import.meta.url));
const MEDIA_MODEL_SHA = new Map(
  [...FIND_MOMENTS_ASSETS, ...IDENTIFY_SPEAKERS_ASSETS, ...REMOVE_MUSIC_ASSETS].map(a => [a.url, a.pin.sha256]),
);
const MEDIA_MODEL_URL = new RegExp("^(?:" + [...MEDIA_MODEL_SHA.keys()].map(u => RegExp.escape(u)).join("|") + ")$");

async function routeMediaModels(context, modelOrigin) {
  if (!modelOrigin) return;
  await context.route(MEDIA_MODEL_URL, route => {
    const file = "/" + MEDIA_MODEL_SHA.get(route.request().url()) + ".bin";
    if (route.request().method() !== "GET" || !existsSync(QA_MODELS_DIR + file)) return route.fallback();
    return route.fulfill({ status: 302, headers: { "access-control-allow-origin": "*", location: modelOrigin + file } });
  });
}
const plan = !DIR ? { cases: [] } : existsSync(join(DIR, "plan.json")) ? JSON.parse(readFileSync(join(DIR, "plan.json"), "utf8"))
  : { cases: Object.values(VARIANTS).flatMap(Object.values).map(c => ({ ...c, surfaces: c.surfaces.filter(s => PAGE.includes(s)) })), mcp: {} };

async function rpc(request, path, method, params = {}, headers) {
  const response = await request.post(path, { headers, data: { jsonrpc: "2.0", id: 1, method, params } });
  expect(response.ok()).toBe(true);
  const body = await response.json();
  expect(body.error, params.name || method).toBeUndefined();
  return body.result;
}

const btn = (root, name) => root.getByRole("button", { name, exact: true });
async function ready(root, timeout = 240_000) {
  await expect(root.locator("progress")).toBeHidden({ timeout });
  await expect(root.locator(".readout")).toHaveText("", { timeout: 10_000 });
}

// The standalone page.
async function website(page, tool) {
  await page.goto("/" + tool);
  const frame = page;
  const save = async (button) => {
    const pending = page.waitForEvent("download", { timeout: 180_000 });
    await button.click();
    const file = await pending;
    return { name: file.suggestedFilename(), bytes: await readFile(await file.path()) };
  };
  return { frame, save };
}

// A chat host rendering a hosted MCP edition's resource, as the e2e card tests build it.
async function card(page, request, name, args, path = "/mcp") {
  const headers = { "User-Agent": "ToolDrawer-local-QA" };
  const { resources } = await rpc(request, path, "resources/list", {}, headers);
  const { contents } = await rpc(request, path, "resources/read", { uri: resources[0].uri }, headers);
  await page.goto("/health");
  await page.route("**/*", route => localMedia(route, { examples: true }) ?? route.fallback());
  // The panel is on another origin and asks the website for the video/media runtimes. Answer from this build.
  await page.context().route(/^https:\/\/tooldrawer\.app\/(?:edit-video-runtime\/|(?:edit-video|media-tools)-local-)/, async route => {
    const { pathname, search } = new URL(route.request().url());
    await route.fulfill({ response: await request.get(pathname + search) });
  });
  await page.evaluate(() => { try { localStorage.setItem("tooldrawer:voice-model", "small"); } catch {} });
  await page.setContent(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
    <style>body{margin:0}iframe{display:block;width:100%;height:100vh;border:0}</style><iframe></iframe>`);
  await page.evaluate(html => {
    const frame = document.querySelector("iframe");
    Object.assign(window, { methods: [], saves: [] });
    window.addEventListener("message", event => {
      if (event.source !== frame.contentWindow || event.data?.jsonrpc !== "2.0") return;
      const { method, params, id } = event.data;
      window.methods.push(method);
      if (method === "ui/download-file") window.saves.push(params.contents[0].resource);
      if (id == null) return;
      const result = method === "ui/initialize" ? {
        protocolVersion: params.protocolVersion, hostInfo: { name: "Local QA", version: "1" },
        hostCapabilities: { updateModelContext: { structuredContent: {} }, downloadFile: {} }, hostContext: {},
      } : {};
      event.source.postMessage({ jsonrpc: "2.0", id, result }, "*");
    });
    frame.srcdoc = html;
  }, contents[0].text);
  await page.waitForFunction(() => window.methods.includes("ui/notifications/initialized"), null, { timeout: 15_000 });
  const result = await rpc(request, path, "tools/call", { name, arguments: args }, headers);
  await page.evaluate(params => document.querySelector("iframe").contentWindow.postMessage({
    jsonrpc: "2.0", method: "ui/notifications/tool-result", params }, "*"), result);
  const frame = page.frameLocator("iframe");
  const save = async (button) => {
    const before = await page.evaluate(() => window.saves.length);
    await button.click();
    await frame.getByRole("dialog", { name: "Save file" }).getByRole("button", { name: "Save", exact: true }).click({ timeout: 180_000 }); // a video is made first
    await expect.poll(() => page.evaluate(() => window.saves.length), { timeout: 180_000 }).toBe(before + 1);
    const file = await page.evaluate(n => window.saves[n], before);
    return { name: decodeURIComponent(file.uri.split("/").pop()), bytes: file.blob ? Buffer.from(file.blob, "base64") : Buffer.from(file.text) };
  };
  return { frame, save };
}

// What each case does on a page. `args` is what a chat sends with the call: text a person
// already has in chat. The website gets the same text typed or pasted.
const RUN = {
  voice: {
    args: c => ({ text: c.input.text, voice: c.input.voice }),
    async run({ frame, save, surface }, c) {
      if (surface === "web") {
        await expect(frame.locator("#v-playBtn")).toBeEnabled();
        await frame.locator("#v-editBtn").click();
        await frame.locator("#v-editor").fill(c.input.text);
        await frame.locator("#v-editBtn").click();
        const { name } = KOKORO_VOICES.find(v => v.id === c.input.voice);
        await frame.locator("details:has(#v-keys) summary").click();
        await frame.getByRole("radio", { name: new RegExp(`^${name}, `) }).click();
        await expect(frame.locator("#v-voiceMeta")).toHaveText(name);
      }
      await expect(frame.locator("#v-reader")).toHaveText(c.input.text);
      await frame.locator("#v-playBtn").click();
      await expect(frame.locator("#v-playBtn")).toHaveAttribute("aria-label", "Pause", { timeout: 180_000 });
      await expect(frame.locator("#v-cancel")).toBeHidden({ timeout: 180_000 });
      return save(frame.locator("#v-wavBtn"));
    },
  },
  transcribe: {
    async run({ frame, save, input }) {
      await frame.locator("#tx-file").setInputFiles(input);
      await expect(frame.locator("#tx-output")).not.toBeEmpty({ timeout: 240_000 });
      await expect(frame.locator("#tx-cancel")).toBeHidden({ timeout: 240_000 });
      return save(frame.locator("#tx-txtBtn"));
    },
  },
  "clean-audio": {
    async run({ root, save, input }) {
      await root.locator("input[type=file]").setInputFiles(input);
      await expect(btn(root, "Original")).toBeVisible({ timeout: 180_000 });
      await ready(root);
      return save(btn(root, "Save clean WAV"));
    },
  },
  cutout: {
    async run({ root, save, input }) {
      await root.locator("input[type=file]").setInputFiles(input);
      await ready(root);
      return save(btn(root, "Save transparent PNG"));
    },
  },
  upscale: {
    async run({ root, save, input, surface }) {
      await root.locator("input[type=file]").setInputFiles(input);
      await ready(root);
      if (surface === "web") {
        await expect(root.getByRole("slider", { name: "Detail" })).toHaveCount(0);
        await expect(root.getByRole("spinbutton", { name: /Export width/ })).toBeVisible();
      } else {
        await expect(root.getByText(/Lower Detail if letters change/)).toBeVisible();
        const detail = root.getByRole("slider", { name: "Detail" });
        await expect(detail).toHaveValue("100");
      }
      return save(btn(root, "Save PNG"));
    },
  },
  "reframe-video": {
    // The automatic framing, as the command and the MCP tool save it.
    async run({ root, save, input }) {
      await root.locator("input[type=file]").setInputFiles(input);
      await expect(root.locator(".rf")).toBeVisible({ timeout: 600_000 });
      await ready(root);
      return save(btn(root, "Save video"));
    },
    async check(file, c) {
      expect(await reframedProblems(c, file, join(DIR, "in"))).toEqual([]);
    },
  },
  "add-captions": {
    timeout: 900_000,
    async run({ root, save, input }) {
      await root.locator("input[type=file]").setInputFiles(input);
      await expect(btn(root, "One word")).toBeVisible({ timeout: 600_000 });
      await ready(root);
      return save(btn(root, "Save video"));
    },
  },
  "edit-video": {
    async run({ root, save, input }, { edit }) {
      await root.locator("input[type=file]").setInputFiles(input);
      await expect(root.getByRole("textbox", { name: "Transcript" })).toBeVisible({ timeout: 600_000 });
      await ready(root);
      if (edit.from) {
        // The second case: a sentence chosen by hand, then each cleanup on its own.
        const word = text => root.locator("[data-i]").filter({ hasText: text });
        await word(edit.from).click();
        await word(edit.to).click({ modifiers: ["Shift"] });
        await btn(root, "Delete").click();
        await btn(root, "Remove fillers").click();
        await btn(root, "Shorten pauses").click();
      } else {
        // The one press that does what the command and the MCP tool do, with the same cuts.
        await btn(root, "Clean up video").click();
        const { fillers, pauses } = edit.cuts, count = (n, noun) => `${n} ${noun}${n === 1 ? "" : "s"}`;
        await expect(root.locator(".ev-note")).toContainText(`Cleaned up ${count(fillers, "filler")} and ${count(pauses, "pause")}.`);
      }
      return save(btn(root, "Save video"));
    },
    async check(file, c) {
      expect(await editedProblems(c, file, join(DIR, "in"))).toEqual([]);
    },
  },
  "find-moments": {
    async run({ root, save, input }) {
      await root.locator("input[type=file]").first().setInputFiles(input);
      await expect(btn(root, "Save list")).toBeEnabled({ timeout: 300_000 });
      await ready(root);
      const { bytes } = await save(btn(root, "Save list"));
      const report = reportFromList(bytes, await root.locator(".fm-video").evaluate(v => v.duration));
      return { name: "moments.json", bytes: Buffer.from(JSON.stringify(report)) };
    },
    async check(file) {
      expect(await findMomentsProblems(file)).toEqual([]);
    },
  },
  "identify-speakers": {
    async run({ root, save, input }) {
      await root.locator("input[type=file]").first().setInputFiles(input);
      await expect(btn(root, "Save JSON")).toBeEnabled({ timeout: 300_000 });
      await ready(root);
      return save(btn(root, "Save JSON"));
    },
    async check(file) {
      expect(await identifySpeakersProblems(file)).toEqual([]);
    },
  },
  "remove-music": {
    async run({ root, save, input }) {
      await root.locator("input[type=file]").first().setInputFiles(input);
      await expect(btn(root, "Save voice WAV")).toBeEnabled({ timeout: 300_000 });
      await ready(root);
      return save(btn(root, "Save voice WAV"));
    },
    async check(file) {
      expect(await removeMusicProblems(file)).toEqual([]);
    },
  },
};

// Save the normal website result before forcing the CPU for a reproducible comparison.
// Background Remover still requires WebGPU on supported hardware.
async function saveDefaultPhoto(page, tool, c, dir, events) {
  await page.addInitScript(() => localStorage.setItem("td-metrics-v1", "on"));
  const s = await website(page, tool);
  const gpu = tool === "cutout" && await page.evaluate(async () => {
    const adapter = await navigator.gpu?.requestAdapter();
    return !!adapter && !(adapter.info?.isFallbackAdapter || adapter.isFallbackAdapter) && !/Linux|X11|CrOS/.test(navigator.userAgent);
  });
  const root = page.locator(`main[data-panel="${tool}"]`);
  const out = await RUN[tool].run({ ...s, root, surface: "web", input: join(DIR, "in", c.input.file) }, c);
  const finished = () => tool === "upscale" ? upscaleBackend(events) : events.find(e => e.event === "run_finished")?.backend;
  if (tool === "upscale") await expect.poll(finished).toBeDefined();
  else await expect.poll(finished).toBe(gpu ? "webgpu" : "wasm");
  const backend = finished();
  await writeFile(join(dir, "web-default.png"), out.bytes);
  await writeFile(join(dir, "web-default.meta.json"), JSON.stringify({ backend }));
  if (backend === "wasm") test.info().annotations.push({ type: "gap", description: "The website photo check ran on CPU only" });
  await page.addInitScript(() => Object.defineProperty(Navigator.prototype, "gpu", { configurable: true, get: () => undefined }));
}

function register(pc, runTest = test, saveDefault = false) {
  const { tool, id, variant, surfaces } = pc, c = VARIANTS[variant][tool];
  for (const surface of surfaces.filter(s => PAGE.includes(s))) {
    const tags = `@parity @${tool}${surface === "web" ? "" : " @embedded"}${surface === "directory" ? " @directory" : ""}`;
    runTest(`${tags} ${surface}${variant === "first" ? "" : " " + variant}: saves the ${saveDefault ? "default " : ""}result for the parity comparison`, async ({ page, request, modelOrigin }) => {
      test.setTimeout(c.timeout ?? 600_000);
      await routeMediaModels(page.context(), modelOrigin);
      const events = await capture(page);
      const dir = join(DIR, "out", id, saveDefault ? "default" : "");
      await mkdir(dir, { recursive: true });
      const photo = surface === "web" && c.photo;
      if (photo) await saveDefaultPhoto(page, tool, c, dir, events);
      const referenceStart = events.length;
      await page.addInitScript(() => { try { localStorage.setItem("tooldrawer:voice-model", "small"); } catch {} });
      if (c.encoder) await page.addInitScript(watchEncoder);
      const { run, args, check } = RUN[tool];
      const mcpName = plan.mcp[tool];
      const started = Date.now();
      const s = surface === "web" ? await website(page, tool) : await card(page, request, mcpName, { ...args?.(c) }, EDITION[surface]);
      const root = s.frame.locator(`main[data-panel="${tool}"]`);
      await expect(root).toBeVisible({ timeout: 30_000 });
      const ctx = { ...s, root, surface, input: c.input.file && join(DIR, "in", c.input.file) };
      const out = await run(ctx, c);
      expect(out.bytes.length, "saved a non-empty file").toBeGreaterThan(0);
      if (photo) await expect.poll(() => tool === "upscale" ? upscaleBackend(events, referenceStart)
        : events.slice(referenceStart).find(e => e.event === "run_finished")?.backend).toBe("wasm");
      const ext = extname(out.name).toLowerCase() || ".bin";
      await writeFile(join(dir, surface + ext), out.bytes);
      const encoder = c.encoder && await encoderRecord(page.frames());
      if (encoder) await writeFile(join(dir, surface + ".encoder.json"), JSON.stringify(encoder));
      await writeFile(join(dir, surface + ".meta.json"), JSON.stringify({ ext, ms: Date.now() - started, ...(photo && { backend: "wasm" }) }));
      // After saving, so a wrong file is still there to look at. The run then never counts as evidence.
      await check?.(join(dir, surface + ext), c);
    });
  }
}

const hasReference = ({ variant, tool }) => VARIANTS[variant][tool].softwareReference;
for (const pc of plan.cases) register(pc, test, hasReference(pc));

// Keep Chrome's normal exports above. On this clip the hardware encoder varies between
// identical inputs, and accelerated canvas can vary at a letter's edge. Run the exact
// comparison in a separate browser, without changing the app or any other parity case.
const software = test.extend({
  browser: [async ({ playwright, launchOptions, channel, headless }, use) => {
    const browser = await playwright.chromium.launch({
      ...launchOptions, channel, headless,
      args: [...(launchOptions.args ?? []), "--disable-accelerated-video-encode", "--disable-accelerated-2d-canvas"],
    });
    try { await use(browser); } finally { await browser.close(); }
  }, { scope: "worker" }],
});
for (const pc of plan.cases.filter(hasReference)) register(pc, software);
