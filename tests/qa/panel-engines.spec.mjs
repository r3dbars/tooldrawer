// What the tools run on inside a chat app: a sandboxed frame with a strict
// policy, no cross-origin isolation, and sometimes no blob workers, no
// WebAssembly or no storage. Every host must get the same result, and work meant
// for the website alone (GPU cutout, downloads before a file,
// speech before Play) must never start. The host is simulated; models and
// results are real.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { webUpscaler } from "../../src/tools/real-upscale.js";
import { test, expect, rpc, wav, localMedia } from "./fixture.mjs";
import { RNNOISE_URLS } from "./rnnoise-stand-in.mjs";
import { routeVideoRuntime } from "./helpers/video.mjs";
import { standInSpeech } from "./helpers/video-stand-in.mjs";

const sha = bytes => createHash("sha256").update(bytes).digest("hex").slice(0, 16);
const RNNOISE = "dist/qa-models/" + RNNOISE_URLS[1].split("/").pop();
const WEIGHTS = /models\.tooldrawer\.app|huggingface\.co|\.hf\.co|rnnoise/;

// Content policies a host may apply. `declared` allows only the domains the
// resource asks for, as docs/mcp-tools.md describes.
const POLICIES = {
  declared: (csp, extra) => `default-src 'none'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob: ${csp.resourceDomains.join(" ")}; ` +
    `style-src 'unsafe-inline'; img-src data: blob: ${csp.resourceDomains.join(" ")}; font-src data:; media-src data: blob: ${csp.resourceDomains.join(" ")}; ` +
    `connect-src data: blob: ${csp.connectDomains.join(" ")} ${extra}; worker-src blob:; object-src 'none'; base-uri 'self'`,
  "no blob code": () => "script-src 'unsafe-inline' 'wasm-unsafe-eval' https:; worker-src 'none'",
  "no WebAssembly": () => "script-src 'unsafe-inline' blob: https:; worker-src blob:",
  none: () => "",
};

// Open one tool's panel. `opaque` is a scripts-only sandbox: its own origin, no storage.
async function openPanel(page, request, name, { policy = "none", opaque = false, args = {}, modelOrigin } = {}) {
  const headers = { "User-Agent": "Claude-local-QA" };
  const { resources: [{ uri }] } = await rpc(request, "resources/list", {}, headers);
  const { contents: [resource] } = await rpc(request, "resources/read", { uri }, headers);
  const csp = POLICIES[policy](resource._meta.ui.csp, modelOrigin || "");
  await page.goto("/health");
  await page.route("https://tooldrawer.app/**", route => localMedia(route, { examples: true }) ?? route.abort());
  for (const url of RNNOISE_URLS) await page.route(url, route => existsSync(RNNOISE)
    ? route.fulfill({ path: RNNOISE, contentType: url.endsWith(".js") ? "text/javascript" : "application/octet-stream", headers: { "access-control-allow-origin": "*" } })
    : route.fallback());
  await page.setContent(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
    <style>body{margin:0}iframe{display:block;width:100%;height:100vh;border:0}</style><iframe ${opaque ? 'sandbox="allow-scripts"' : ""}></iframe>`);
  await page.evaluate(html => {
    const frame = document.querySelector("iframe");
    Object.assign(window, { ready: false, sent: [], saves: [] });
    window.addEventListener("message", ({ source, data }) => {
      if (source !== frame.contentWindow || data?.jsonrpc !== "2.0") return;
      const { method, params, id } = data;
      if (method === "ui/notifications/initialized") window.ready = true;
      if (method === "ui/download-file") window.saves.push(params.contents[0].resource);
      if (method === "ui/update-model-context" && !params?._meta?.["tooldrawer/run-outcome"]) window.sent.push(params);
      if (id == null || !method) return;
      source.postMessage({ jsonrpc: "2.0", id, result: method === "ui/initialize" ? {
        protocolVersion: params.protocolVersion, hostInfo: { name: "Claude", version: "1" },
        hostCapabilities: { updateModelContext: { structuredContent: {} }, downloadFile: {}, openLinks: {} }, hostContext: {},
      } : {} }, "*");
    });
    frame.srcdoc = html;
  }, csp ? resource.text.replace("<head>", `<head><meta http-equiv="Content-Security-Policy" content="${csp}">`) : resource.text);
  await page.waitForFunction(() => window.ready);
  const result = await rpc(request, "tools/call", { name, arguments: args }, headers);
  await page.evaluate(params => document.querySelector("iframe").contentWindow.postMessage(
    { jsonrpc: "2.0", method: "ui/notifications/tool-result", params }, "*"), result);
  const app = page.frameLocator("iframe"), panel = app.getByRole("main");
  await expect(panel).toHaveAttribute("data-panel", result.structuredContent.tab);
  return {
    app, panel, frame: page.frames().find(f => f.parentFrame() === page.mainFrame()),
    async sample() {
      await panel.getByRole("button", { name: "Try a sample", exact: true }).click();
      await expect(panel.locator("progress")).toBeHidden({ timeout: 150_000 });
      await expect(panel.locator(".readout .note").first()).toHaveText("");
    },
    async save(label) {
      await panel.getByRole("button", { name: label, exact: true }).click();
      expect(await page.evaluate(() => [window.saves.length, window.sent.length]), "nothing leaves before consent").toEqual([0, 0]);
      await app.getByRole("dialog", { name: "Save file" }).getByRole("button", { name: "Save", exact: true }).click();
      await expect.poll(() => page.evaluate(() => window.saves.length)).toBe(1);
      return Buffer.from(await page.evaluate(() => window.saves[0].blob), "base64");
    },
  };
}

test("@mcp @embedded neither chat resource carries code only the website runs", async ({ request }) => {
  for (const path of ["/mcp", "/mcp/claude"]) {
    const call = async (method, params) => (await (await request.post(path, { data: { jsonrpc: "2.0", id: 1, method, params } })).json()).result;
    const { resources: [{ uri }] } = await call("resources/list", {});
    const { contents: [{ text }] } = await call("resources/read", { uri });
    // GPU cutout, processing meter and model note.
    for (const only of ["ConvInteger", "ort.webgpu.min.mjs", "td-meter", "remove-model"])
      expect(text.includes(only), path + " " + only).toBe(false);
    expect(text.includes("realesr-general-x4v3.onnx"), path + " keeps the 4x upscaler").toBe(path === "/mcp");
  }
});

// Record the size of each module the panel starts. `break_` stands in for a
// browser that cannot use the SIMD layer, or that refuses to start it.
const watchModules = (page, break_) => page.addInitScript(break_ => {
  if (self === top) return;
  const { instantiate, validate } = WebAssembly;
  self.started = [];
  WebAssembly.instantiate = (source, ...rest) => {
    self.started.push(source.byteLength);
    if (break_ === "refused" && self.started.length === 1) return Promise.reject(new WebAssembly.CompileError("refused"));
    return instantiate.call(WebAssembly, source, ...rest);
  };
  // The package's own error handler throws when its module is refused, on any
  // version. Keep what it threw, so nothing else can hide behind it.
  self.thrown = [];
  if (break_ === "refused") for (const type of ["error", "unhandledrejection"]) addEventListener(type, e => {
    self.thrown.push(String((e.reason ?? e.error)?.message));
    e.preventDefault();
  });
  if (break_ === "no SIMD") WebAssembly.validate = source => source.byteLength < 1000 && validate.call(WebAssembly, source);
}, break_);

test.describe("the denoiser gives the same recording in every host", () => {
  const seen = {};
  const cases = [
    ["without SIMD", { break_: "no SIMD" }],
    ["with no policy", {}],
    ["with only the declared domains", { policy: "declared" }],
    ["where blob code is blocked", { policy: "no blob code" }],
    ["in a scripts-only sandbox without storage", { opaque: true }],
    ["when the SIMD layer will not start", { break_: "refused" }],
  ];
  for (const [label, { break_, ...host }] of cases) test("@mcp @embedded @clean-audio " + label, async ({ page, request, modelOrigin }) => {
    await watchModules(page, break_);
    const t = await openPanel(page, request, "clean_audio", { ...host, modelOrigin });
    await t.sample();
    const bytes = await t.save("Save clean WAV");
    expect(wav(bytes)).toBeGreaterThan(1);
    const { started, thrown } = await t.frame.evaluate(() => ({ started: self.started, thrown: self.thrown }));
    seen[label] = { file: sha(bytes), started, thrown };
    await test.info().attach("result.json", { body: JSON.stringify(seen[label]), contentType: "application/json" });
    const plain = seen["without SIMD"];
    test.skip(!plain, "needs the first case for comparison");
    expect(seen[label].file, "same bytes as the package's own module").toBe(plain.file);
    if (break_ === "no SIMD") return expect(started).toHaveLength(1);
    // The SIMD module is another size. A refused one gives way to the original.
    expect(started[0]).not.toBe(plain.started[0]);
    expect(started.slice(1)).toEqual(break_ ? plain.started : []);
    expect(thrown.filter(message => !/startsWith is not a function/.test(message))).toEqual([]);
  });
});

test("@mcp @embedded @clean-audio a chat that blocks WebAssembly offers the website before a file is chosen", async ({ page, request }) => {
  const asked = [];
  page.on("request", r => { if (WEIGHTS.test(r.url())) asked.push(r.url()); });
  const { panel, frame } = await openPanel(page, request, "clean_audio", { policy: "no WebAssembly" });
  await frame.evaluate(() => {
    self.picks = 0;
    document.addEventListener("click", e => { if (e.target.type === "file") { e.preventDefault(); self.picks++; } }, true);
  });
  for (const selector of [".pick", ".example"]) {
    await panel.locator(selector).click();
    await expect(panel.locator(".readout a")).toHaveAttribute("href", "https://tooldrawer.app/clean-audio");
  }
  expect(await frame.evaluate(() => self.picks)).toBe(0);
  expect(asked).toEqual([]);
});

// Count the threads an enlarging worker starts, from inside that worker.
const countThreads = page => page.addInitScript(() => {
  const prelude = "{const W=self.Worker;self.threads=0;self.Worker=class extends W{constructor(...a){super(...a);self.threads++}}}\n";
  self.Blob = class extends Blob {
    constructor(parts, options) {
      // The worker can start with a reporting prelude in a separate blob part.
      const upscale = Array.isArray(parts) && parts.some(part => typeof part === "string" && part.includes("Unsupported model request"));
      super(upscale ? [prelude, ...parts] : parts, options);
    }
  };
});
async function threads(page) {
  for (const worker of page.workers()) {
    const found = await worker.evaluate(() => typeof self.threads === "number" && { threads: self.threads, isolated: self.crossOriginIsolated }).catch(() => null);
    if (found) return found;
  }
}

test("@mcp @embedded @upscale panels enlarge four times on one thread, to the same pixels", async ({ page, request, modelOrigin }) => {
  await countThreads(page);
  const models = new Set(), seen = {};
  // Count both the pinned mirror (including a local cache redirect) and the upstream file.
  const pinned = new URL(webUpscaler.object).pathname.split("/").at(-1);
  page.context().on("request", r => {
    const file = new URL(r.url()).pathname.split("/").at(-1).replace(/\.gz$/, "");
    if (/\.(onnx|bin)$/.test(file)) models.add(file === pinned ? new URL(webUpscaler.url).pathname.split("/").at(-1) : file);
  });
  for (const policy of ["declared", "none"]) {
    const t = await openPanel(page, request, "upscale", { policy, modelOrigin });
    await t.sample();
    const bytes = await t.save("Save PNG");
    // The sample is 256 px wide.
    expect(bytes.readUInt32BE(16), policy).toBe(1024);
    seen[policy] = { ...await threads(page), file: sha(bytes) };
  }
  await test.info().attach("result.json", { body: JSON.stringify(seen), contentType: "application/json" });
  for (const policy of ["declared", "none"]) expect(seen[policy], policy).toEqual({ threads: 0, isolated: false, file: seen.declared.file });
  expect([...models]).toEqual(["realesr-general-x4v3.onnx"]);
});

test("@mcp @embedded @cutout panels never ask for a GPU, and cut out the photo on the CPU", async ({ page, request, modelOrigin }) => {
  await page.addInitScript(() => {
    self.gpuAsked = 0;
    Object.defineProperty(navigator, "gpu", { configurable: true, value: { requestAdapter: async () => {
      self.gpuAsked++;
      return { info: { vendor: "apple" }, features: new Set(["shader-f16"]), limits: {} };
    } } });
  });
  const runtimes = new Set(), files = {};
  page.context().on("request", r => { const m = r.url().match(/ort[\w.-]*\.(?:mjs|wasm)$/); if (m) runtimes.add(m[0]); });
  for (const policy of ["declared", "none"]) {
    const t = await openPanel(page, request, "cutout", { policy, modelOrigin });
    await t.sample();
    expect(await t.frame.evaluate(() => self.gpuAsked), policy).toBe(0);
    files[policy] = sha(await t.save("Save transparent PNG"));
  }
  await test.info().attach("result.json", { body: JSON.stringify({ files, runtimes: [...runtimes] }), contentType: "application/json" });
  expect(files.none).toBe(files.declared);
  expect([...runtimes].filter(name => /webgpu/.test(name))).toEqual([]);
});

// Chrome starts no module worker from an opaque origin, so a scripts-only
// sandbox blocks the photo tools the same way a policy against blob code does.
for (const id of ["cutout", "upscale"]) for (const [label, host] of [
  ["that blocks blob workers", { policy: "no blob code" }], ["in a scripts-only sandbox", { opaque: true }],
])
  test(`@mcp @embedded @${id} a chat ${label} offers the website`, async ({ page, request, modelOrigin }) => {
    const { panel } = await openPanel(page, request, id, { ...host, modelOrigin });
    await panel.getByRole("button", { name: "Try a sample", exact: true }).click();
    await expect(panel.locator(".readout")).toContainText("Local processing blocked.", { timeout: 60_000 });
    await expect(panel.locator(".readout a")).toHaveAttribute("href", "https://tooldrawer.app/" + id);
    expect(await page.evaluate(() => [window.saves.length, window.sent.length])).toEqual([0, 0]);
  });

test("@mcp @embedded opening a panel and pressing Choose download no model", async ({ page, request }) => {
  const asked = [];
  page.context().on("request", r => { if (WEIGHTS.test(r.url())) asked.push(r.url()); });
  for (const [name, choose] of [["clean_audio", ".pick"], ["cutout", ".pick"], ["upscale", ".pick"], ["transcribe_audio", "#tx-pickBtn"]]) {
    const { panel } = await openPanel(page, request, name);
    const picker = page.waitForEvent("filechooser");
    await panel.locator(choose).click();
    await picker;
    await page.waitForTimeout(1500);
    expect(asked, name).toEqual([]);
  }
});

test("@mcp @embedded @voice a panel renders nothing for a script the person types, even with a GPU", async ({ page, request }) => {
  await page.addInitScript(() => {
    if (self === top) return;
    Object.defineProperty(navigator, "gpu", { configurable: true, value: {
      requestAdapter: async () => ({ info: { vendor: "apple" }, features: new Set(), limits: {} }),
    } });
    self.prepared = 0;
    self.rendered = [];
    // A stand-in engine that is ready at once on a fast GPU.
    const source = `postMessage({started:true});
      onmessage = ({data:{input}}) => {
        if (input === null || input.prepare) { postMessage({progress:{phase:"ready",gpu:true}}); return postMessage({result:{}}); }
        postMessage({result:{audio:new Uint8Array(48000),peaks:new Float32Array(100).fill(.3),sampling_rate:24000}});
      };`;
    self.Worker = class extends Worker {
      constructor(url, options) {
        const mock = options?.name === "ToolDrawer inference";
        super(mock ? URL.createObjectURL(new Blob([source], { type: "text/javascript" })) : url, options);
        if (!mock) return;
        const send = this.postMessage;
        this.postMessage = (message, transfer) => {
          if (message?.input?.text) self.rendered.push(message.input.text);
          else self.prepared++;
          return send.call(this, message, transfer);
        };
      }
    };
  });
  const { panel, frame } = await openPanel(page, request, "read_aloud", { args: { text: "The ferry left before sunrise." } });
  // Speech for the chat's own script is rendered early, as before.
  await expect.poll(() => frame.evaluate(() => self.rendered)).toEqual(["The ferry left before sunrise."]);
  await panel.locator("#v-reader").click();
  await panel.locator("#v-editor").fill("Gulls followed it past the old stone pier. The ropes were coiled.");
  await page.waitForTimeout(1500);
  expect(await frame.evaluate(() => self.rendered)).toEqual(["The ferry left before sunrise."]);
});

// worker-src blob: refuses a static import from our origin before any request.
// The stand-in answers only after it gets the job, so a lost message fails too.
test("@mcp @embedded @edit-video the video worker starts where only blob workers are allowed", async ({ page, request }) => {
  const { panel } = await openPanel(page, request, "edit_video", { policy: "declared" });
  await routeVideoRuntime(page, request);
  await standInSpeech(page);
  await page.route(/\/edit-video-runtime\/worker\.js/, route => route.abort(), { times: 1 });
  await panel.locator("input[type=file]").setInputFiles("public/examples/story.mp4");
  const status = panel.locator(".readout");
  await expect(status.getByRole("link")).toHaveAttribute("href", "https://tooldrawer.app/edit-video");
  await expect(status).toContainText("in your browser");
  await expect(status).not.toContainText("Check your connection");
  await panel.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(panel.locator(".ev-text")).toContainText("Quick update", { timeout: 60_000 });
  await expect(status.getByRole("link")).toHaveCount(0);
});
