import { test, expect, localMedia } from "./fixture.mjs";
import { capture } from "./capture-metrics.mjs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { listedCall } from "../../src/tools/call-modes.js";
import { ENDPOINTS } from "../../scripts/bench/mcp-perf-server.mjs";
import { PARITY_CASES } from "../../scripts/parity/cases.mjs";
import { SEEDED_CASES } from "../../scripts/parity/seeded.mjs";

// The browser half of `npm run parity` (scripts/parity/run.mjs). Each case runs on the standalone
// page, in the real MCP resource from /mcp inside a simulated host (panel) and, for the tools it
// serves, in the directory edition's own resource (directory), with the same
// input, and saves the tool's result the way a person would: a browser download on the website,
// the host's download bridge in the card. A seeded case chooses its files with the panel's file
// button instead of running the built-in sample. The runner compares the saved files with each other and
// with the CLI and local MCP results. Registers nothing unless PARITY_DIR is set; run it through
// `npm run parity`, which writes the run folder (plan.json and the inputs). A PARITY_DIR with no
// plan.json lists every case, for `npm run qa -- --list --json`.
const DIR = process.env.PARITY_DIR;
const PAGE = ["web", "panel", "directory"];
const EDITION = { panel: ENDPOINTS[0], directory: ENDPOINTS[1] };
const plan = !DIR ? { cases: [] } : existsSync(join(DIR, "plan.json")) ? JSON.parse(readFileSync(join(DIR, "plan.json"), "utf8"))
  : { cases: Object.values(PARITY_CASES).flatMap(c => [{ tool: c.tool, id: c.tool, variant: c.kind },
      ...SEEDED_CASES[c.tool] ? [{ tool: c.tool, id: c.tool + "+seeded", variant: "seeded", steps: SEEDED_CASES[c.tool].steps ?? [] }] : []]
      .map(x => ({ ...x, surfaces: c.surfaces.filter(s => PAGE.includes(s)) }))), mcp: {} };
const seededFiles = DIR && existsSync(join(DIR, "in", "seeded.json")) ? JSON.parse(readFileSync(join(DIR, "in", "seeded.json"), "utf8")) : {};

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
    await frame.getByRole("button", { name: "Save via chat app" }).click();
    await expect.poll(() => page.evaluate(() => window.saves.length), { timeout: 180_000 }).toBe(before + 1);
    const file = await page.evaluate(n => window.saves[n], before);
    return { name: decodeURIComponent(file.uri.split("/").pop()), bytes: file.blob ? Buffer.from(file.blob, "base64") : Buffer.from(file.text) };
  };
  return { frame, save };
}

// What each deep case does on a page. `args` is what a chat sends with the call: text a person
// already has in chat. The website gets the same text typed or pasted.
const DEEP = {
  voice: {
    args: c => ({ text: c.input.text, voice: "af_heart" }),
    async run({ frame, save, surface }, c) {
      if (surface === "web") {
        await expect(frame.locator("#v-playBtn")).toBeEnabled();
        await frame.locator("#v-editBtn").click();
        await frame.locator("#v-editor").fill(c.input.text);
        await frame.locator("#v-editBtn").click();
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
  youtube: {
    // The panel takes pasted captions for a video link. The chat passes the link with the call;
    // on the website it is typed. The link is fictional and never looked up.
    args: c => ({ youtube_url: c.input.url }),
    async run({ frame, save, surface, c, page }) {
      await page.route(/\/api\/youtube\//, route => route.abort());
      if (surface === "web") await frame.locator("#yt-url").fill(c.input.url);
      await expect(frame.locator("#yt-url")).toHaveValue(new RegExp(c.input.url.split("/").pop()));
      await frame.locator("#yt-import summary").click();
      await frame.locator("#yt-paste").fill(c.input.text);
      await frame.locator("#yt-use").click();
      await expect(frame.locator(".yt-list")).not.toBeEmpty();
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
    async run({ root, save, input }) {
      await root.locator("input[type=file]").setInputFiles(input);
      await ready(root);
      return save(btn(root, "Save PNG"));
    },
  },
  extract: {
    async run({ root, save, input }) {
      await root.locator("input[type=file]").setInputFiles(input);
      await expect(root.getByRole("textbox", { name: "Extracted text" })).not.toHaveValue("", { timeout: 240_000 });
      await ready(root);
      return save(btn(root, "Save TXT"));
    },
  },
  redact: {
    args: c => ({ text: c.input.text }),
    async run({ root, save, surface, c }) {
      // The chat passes the text with the call; on the website it is pasted.
      if (surface === "web") await root.getByRole("textbox", { name: "Or paste text to redact…" }).fill(c.input.text);
      await btn(root, "Review text").click();
      await expect(root.getByRole("textbox", { name: "Review redacted text" })).toHaveValue(/\[redacted\]/);
      return save(btn(root, "Save TXT"));
    },
  },
};

// Steps after the sample runs or the seeded files are chosen. `files` are the seeded files, for
// the steps that choose a second file.
async function steps(root, c, files = []) {
  for (const step of c.steps ?? []) {
    const [kind, arg] = step.split(/:(.*)/s);
    if (kind === "click") await btn(root, arg).click();
    // The default tilt animates, so two saves can capture different frames.
    else if (kind === "depth-map") await root.getByLabel("View mode").selectOption("depth");
    else if (kind === "word") await root.locator(".wf-words button").first().click();
    else if (kind === "list") await root.locator(".wf-list button").first().click();
    else if (kind === "search") { await root.locator(".wf-input").fill(arg); await btn(root, "Search").click(); }
    else if (kind === "fill") await root.locator(".wf-input").fill(arg);
    // A labelled field, typed the way a person would.
    else if (kind === "label") { const [label, value] = arg.split(/=(.*)/s); await root.getByRole("textbox", { name: label, exact: true }).fill(value); }
    // Compare's second version, chosen with "Choose a revision" (a second file input).
    else if (kind === "revision") {
      await expect(btn(root, "Choose a revision")).toBeVisible({ timeout: 60_000 });
      await root.locator("input[type=file]").last().setInputFiles(files[1]);
      await expect(root.getByRole("textbox", { name: "Revised version" })).not.toHaveValue("", { timeout: 60_000 });
    }
    else if (kind === "check-name") await root.getByRole("checkbox", { name: arg, exact: true }).check();
    else if (kind === "check-first") await root.getByRole("checkbox").first().check();
    else if (kind === "check-last") await root.getByRole("checkbox").last().check();
    // A brush mark is sized and placed in screen pixels, and the two surfaces lay the photo out
    // at different widths and offsets. Pin the canvas to the same box on both and tap the same
    // whole pixel, so the mark covers the same photo pixels.
    else if (kind === "brush") {
      const brush = root.locator(".brush");
      const before = await brush.evaluate(el => {
        const css = el.style.cssText;
        Object.assign(el.style, { position: "fixed", left: "0", top: "0", width: "300px", height: "auto", zIndex: "9999" });
        return css;
      });
      await brush.click({ position: { x: 150, y: 100 } });
      // The mark is kept in photo pixels; put the canvas back so it covers no buttons.
      await brush.evaluate((el, css) => { el.style.cssText = css; }, before);
    }
    // The keyboard picks the photo's exact center on both surfaces; a tap rounds to the layout.
    else if (kind === "touch") { await root.locator(".visual-touch").focus(); await root.locator(".visual-touch").press("Enter"); }
    else throw Error("Unknown step " + step);
    await ready(root);
  }
}

// The generic sample recipe for the tools on the website and the chat panel only.
async function sampleRun({ root, save }, c) {
  await btn(root, c.start ?? "Try a sample").click();
  await ready(root);
  await steps(root, c);
  return save(btn(root, c.save).first());
}

// The seeded recipe: choose the files with the panel's own file button, then the same steps.
async function seededRun({ root, frame, save }, c) {
  const files = (seededFiles[c.tool] ?? []).map(f => f.path);
  expect(files.length, "seeded files for " + c.tool).toBeGreaterThan(0);
  const chosen = c.steps?.includes("revision") ? files.slice(0, 1) : files;
  const input = (await root.locator("input[type=file]").count()) ? root.locator("input[type=file]").first() : frame.locator("input[type=file]").first();
  await input.setInputFiles(chosen);
  // The run starts on choosing; wait for its first control before the settle check.
  // Saving may only become possible after a selection, a search or a second upload.
  const [kind, arg] = (c.steps?.[0] ?? "").split(/:(.*)/s);
  const first = {
    list: root.locator(".wf-list button"),
    word: root.locator(".wf-words button"),
    revision: btn(root, "Choose a revision"),
    search: root.locator(".wf-input"),
    fill: root.locator(".wf-input"),
    brush: root.locator(".brush"),
    touch: root.locator(".visual-touch"),
    "check-first": root.getByRole("checkbox"),
    "check-last": root.getByRole("checkbox"),
    "depth-map": root.getByLabel("View mode"),
  }[kind] ?? (kind === "label" ? root.getByRole("textbox", { name: arg.split("=")[0], exact: true })
    : btn(root, kind === "click" ? arg : c.save));
  await expect(first.first()).toBeVisible({ timeout: 120_000 });
  await ready(root);
  await steps(root, c, files);
  return save(btn(root, c.save).first());
}

for (const pc of plan.cases) {
  const { tool, surfaces } = pc;
  const id = pc.id ?? tool, seeded = pc.variant === "seeded";
  const c = seeded ? { ...PARITY_CASES[tool], ...pc } : PARITY_CASES[tool];
  for (const surface of surfaces.filter(s => PAGE.includes(s))) {
    const tags = `@parity @${tool}${surface === "web" ? "" : " @embedded"}${surface === "directory" ? " @directory" : ""}`;
    test(`${tags} ${surface}${seeded ? " seeded" : ""}: saves the result for the parity comparison`, async ({ page, request }) => {
      test.setTimeout(seeded ? 600_000 : 420_000);
      await capture(page);
      await page.addInitScript(() => { try { localStorage.setItem("tooldrawer:voice-model", "small"); } catch {} });
      const deep = seeded ? null : DEEP[tool];
      const mcpName = plan.mcp[tool];
      const started = Date.now();
      const s = surface === "web" ? await website(page, tool) : await card(page, request, mcpName, { ...listedCall({ id: tool, mcpToolName: mcpName }).args, ...deep?.args?.(c) }, EDITION[surface]);
      const panelId = tool;
      const root = s.frame.locator(`main[data-panel="${panelId}"]`);
      await expect(root).toBeVisible({ timeout: 30_000 });
      const ctx = { ...s, page, root, surface, c, input: c.input?.file && join(DIR, "in", c.input.file) };
      const out = deep ? await deep.run(ctx, c) : seeded ? await seededRun(ctx, c) : await sampleRun(ctx, c);
      expect(out.bytes.length, "saved a non-empty file").toBeGreaterThan(0);
      const dir = join(DIR, "out", id);
      await mkdir(dir, { recursive: true });
      const ext = extname(out.name).toLowerCase() || ".bin";
      await writeFile(join(dir, surface + ext), out.bytes);
      await writeFile(join(dir, surface + ".meta.json"), JSON.stringify({ ext, ms: Date.now() - started }));
    });
  }
}
