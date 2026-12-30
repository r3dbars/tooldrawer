import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import models from "../../src/tools/model-files.json" with { type: "json" };
import { TOOLS_CATALOG } from "../../src/worker/catalog.js";
import { issueTicket } from "../../src/worker/panel-ticket.js";
import { capture, intercepted, ticketOf } from "./capture-metrics.mjs";
import { validEvent } from "../../src/worker/event-schema.js";
import { devices } from "@playwright/test";
import { canvasLook, checkReframed, chooseRight, reframeReady, savedVideo, who, REFRAME_SAVE, SAMPLE_NOTE, VERTICAL_NAME } from "./helpers/reframe.mjs";
import { reopenVideoSample, routeVideoRuntime } from "./helpers/video.mjs";
import { standInSpeech } from "./helpers/video-stand-in.mjs";
import { test, expect, expectFocusRing, tabTo, rpc, wav, download, localMedia } from "./fixture.mjs";
import { momentsFromList } from "../../scripts/parity/moments-list.mjs";

// Start away from the default Voice panel so every result has to change the UI.
const calls = [
  ["add_captions", "add-captions", "Add Captions", "Choose a video"],
  ["edit_video", "edit-video", "Remove Fillers & Pauses", "Choose a video"],
  ["reframe_video", "reframe-video", "Reframe Video", "Choose a video"],
  ["find_moments", "find-moments", "Find Video Moments", "Choose a video"],
  ["identify_speakers", "identify-speakers", "Identify Speakers", "Choose a recording"],
  ["remove_music", "remove-music", "Remove Background Music", "Choose a recording"],
  ["transcribe_audio", "transcribe", "Speech to Text", "Start recording"],
  ["read_aloud", "voice", "Text to Speech", "Play", { text: "A story from chat.", voice: "af_nova" }],
  ["clean_audio", "clean-audio", "Clean Up Audio", "Choose a recording"],
  ["cutout", "cutout", "Background Remover", "Choose a photo"],
  ["upscale", "upscale", "Image Upscaler", "Choose a small photo"],
];
for (const { id, status } of TOOLS_CATALOG) if (status === "live" && !calls.some(row => row[1] === id)) throw Error(`Add ${id} to calls in tests/qa/embedded.spec.mjs.`);

async function openVoiceLibrary(frame) {
  await frame.locator("#toolSwitch").click();
  await frame.getByRole("button", { name: "Open ToolDrawer home library" }).click();
}

async function connect(page, request, models = false, host = "Claude", earlyOutput, policy = "", opaque = false, resourceTicket, onReports, allow) {
  const headers = { "User-Agent": host + "-local-QA" };
  const { resources } = await rpc(request, "resources/list", {}, headers);
  const { uri } = resources[0];
  const { contents } = await rpc(request, "resources/read", { uri }, headers);
  if (resourceTicket) contents[0].text = contents[0].text.replace("<head>",
    '<head><meta name="td-panel-ticket" content="' + resourceTicket + '">');
  if (host === "ChatGPT") expect(contents[0]._meta.ui.domain).toBe("https://tooldrawer.app");
  else if (host === "Claude") expect(contents[0]._meta.ui.domain).toMatch(/\.claudemcpcontent\.com$/);
  else expect(contents[0]._meta.ui.domain).toBeUndefined();
  await page.goto("/health");
  // The embedded bundle is self-contained. Serve its artwork locally and block model downloads.
  await page.route("**/*", route => localMedia(route, { examples: true }) ?? (models ? route.fallback() : route.abort()));
  if (onReports) await page.route("**/api/panel-events", onReports);
  await page.setContent(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
    <style>body{margin:0}iframe{display:block;width:100%;height:100vh;border:0}</style><iframe ${allow ? `allow="${allow}"` : ""} ${["Grok Bot", "Links only"].includes(host) ? 'sandbox="allow-scripts"' : opaque ? 'sandbox="allow-scripts allow-forms"' : ""}></iframe>`);
  await page.evaluate(({ html, host, earlyOutput }) => {
    const frame = document.querySelector("iframe");
    window.methods = [];
    window.opened = [];
    window.saves = [];
    window.downloads = [];
    window.sent = [];
    window.heights = [];
    window.addEventListener("message", event => {
      if (event.source !== frame.contentWindow || event.data?.jsonrpc !== "2.0") return;
      const { method, params, id } = event.data;
      window.methods.push(method);
      if (method === "ui/notifications/size-changed") {
        window.heights.push(params.height);
        if (window.fitToContent) frame.style.height = Math.ceil(params.height) + "px";
      }
      if (method === "ui/open-link") window.opened.push(params.url);
      if (method === "ui/download-file") {
        window.downloads.push(params.contents);
        window.saves.push(params.contents[0].resource);
        if (window.stallDownload) return;
      }
      // A run outcome (labels only) is kept apart from what the person shared.
      if (method === "ui/update-model-context") (params?._meta?.["tooldrawer/run-outcome"] ? (window.outcomes ||= []) : window.sent).push(params);
      if (id == null) return;
      if (method === "ui/update-model-context" && window.delaySend && !params?._meta?.["tooldrawer/run-outcome"]) {
        window.confirmSend = (result = {}) => event.source.postMessage({ jsonrpc: "2.0", id, result }, "*");
        return;
      }
      if (method === "ui/initialize" && earlyOutput) {
        event.source.dispatchEvent(new event.source.CustomEvent("openai:set_globals", {
          detail: { globals: { toolOutput: earlyOutput } },
        }));
      }
      const result = method === "ui/initialize" ? {
        protocolVersion: params.protocolVersion, hostInfo: { name: host, version: "1" },
        hostCapabilities: window.hostAbilities || (host === "File links" ? { openLinks: {}, downloadFile: {} } :
          ["Grok Bot", "Links only"].includes(host) ? { openLinks: {} } :
          { updateModelContext: { structuredContent: {} }, downloadFile: {} }), hostContext: {},
      } : (method === "ui/open-link" && window.refuseLinks) ||
          (method === "ui/download-file" && window.refuseDownload) ? { isError: true } : {};
      event.source.postMessage({ jsonrpc: "2.0", id, result }, "*");
    });
    frame.srcdoc = html;
  }, { html: policy ? contents[0].text.replace(/<head>/i,
    `<head><meta http-equiv="Content-Security-Policy" content="${policy}">`) : contents[0].text, host, earlyOutput });
  await page.waitForFunction(() => window.methods.includes("ui/notifications/initialized"), null, { timeout: 8000 });
  return uri;
}

test("@mobile @mcp auto-sized chat panels settle in one resize per edit", async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await connect(page, request, false, "Claude", undefined, "", true);
  const app = page.frameLocator("iframe");
  const heights = () => page.evaluate(() => window.heights);
  const settle = async () => {
    await expect.poll(async () => (await heights()).length).toBeGreaterThan(0);
    // Allow the host to apply the new height and the embedded ResizeObserver
    // to run again. A viewport-sized reader would now request multiple resizes.
    await page.evaluate(async () => {
      for (let i = 0; i < 8; i++) await new Promise(requestAnimationFrame);
    });
    const sizes = await heights();
    expect(sizes).toHaveLength(1);
    expect(sizes[0]).toBeGreaterThan(300);
    expect(sizes[0]).toBeLessThan(840);
    await page.evaluate(() => {
      window.fitToContent = true;
      document.querySelector("iframe").style.height = Math.ceil(window.heights.pop()) + "px";
    });
    return sizes[0];
  };
  const initial = await settle();
  await app.locator("#v-reader").click();
  const editor = app.locator("#v-editor");
  const editing = await settle();
  expect(editing).toBeGreaterThan(initial);
  await editor.fill("We can hear each word as the story plays. ".repeat(30));
  expect(await settle()).toBeGreaterThan(editing);
  await editor.fill("One sentence.");
  expect(await settle()).toBe(editing);
  await editor.press("Escape");
  expect(await settle()).toBeLessThanOrEqual(initial);
});

for (const [profile, { defaultBrowserType, ...options }] of [
  ["@mobile 320", { viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true }],
  ["@mobile 375", { viewport: { width: 375, height: 667 }, isMobile: true, hasTouch: true }],
  ["@mobile 390", { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }],
  ["@mobile @iphone Duo cover", { viewport: { width: 466, height: 678 }, isMobile: true, hasTouch: true }],
  ["@mobile @iphone Duo open", { viewport: { width: 951, height: 669 }, isMobile: true, hasTouch: true }],
  ["@mobile @android 412", devices["Pixel 7"]],
  ["@desktop 1280", devices["Desktop Chrome"]],
]) {
  test.describe(profile, () => {
    test.use(options);
    const routed = profile.includes("Duo cover");
    const host = routed || profile.includes("1280") || profile.includes("390") ? "ChatGPT" : "Claude";
    test(`@mcp @embedded ${host} ${routed ? "routed" : "direct"} results open accessible panels without sending context`, { tag: "@lab" }, async ({ page, request }) => {
      const uri = await connect(page, request, false, host);
      const app = page.frameLocator("iframe");
      const panel = app.getByRole("main");
      for (const [name, id, label, action, args = {}] of calls) {
        await test.step(name + " " + id, async () => {
          const invocation = routed ? { name: "open_tool", arguments: { tool_id: id, ...args } } : { name, arguments: args };
          if (routed) {
            await page.evaluate(params => document.querySelector("iframe").contentWindow.postMessage({
              jsonrpc: "2.0", method: "ui/notifications/tool-input", params,
            }, "*"), invocation);
            await expect(panel).toHaveAttribute("data-panel", id);
          }
          const result = await rpc(request, "tools/call", invocation);
          expect(result._meta.ui.resourceUri).toBe(uri);
          expect(result.structuredContent.tab).toBe(id);
          await page.evaluate(params => document.querySelector("iframe").contentWindow.postMessage({
            jsonrpc: "2.0", method: "ui/notifications/tool-result", params,
          }, "*"), result);

          await expect(app.getByRole("button", { name: "Switch tool. " + label + " is open." })).toBeVisible();
          await expect(app.locator("#intro h1")).toHaveAccessibleName(label);
          const icon = app.locator("#toolSwitchIcon img");
          await expect(icon).toHaveAttribute("src", "https://tooldrawer.app/art/tools/" + id + ".svg");
          await expect.poll(() => icon.evaluate(el => el.naturalWidth)).toBeGreaterThan(0);
          await expect(icon).toBeVisible();
          await expect(panel).toHaveCount(1);
          await expect(panel).toHaveAttribute("data-panel", id);
          const control = id === "voice" ? panel.locator("#v-playBtn") : panel.getByRole("button", { name: action });
          await expect(control).toBeVisible();
          await expect(control).toBeEnabled();
          await control.click({ trial: true });
          if (id === "voice") {
            await expect(panel.locator("#v-reader")).toHaveText(args.text);
            await panel.locator(".voices summary").click();
            await expect(panel.getByRole("radio", { name: /^Nova,/ })).toBeChecked();
          } else if (args.text) {
            await expect(panel.getByRole("textbox")).toHaveValue(args.text);
          }

          // The app clips overflow, so inspect the case and active panel too.
          await expect.poll(() => panel.evaluate(main => {
            const elements = [document.documentElement, main.closest("#app"), main];
            return { width: innerWidth, overflow: elements.filter(el => el.scrollWidth > el.clientWidth + 1)
              .map(el => [el.id || el.tagName, el.scrollWidth, el.clientWidth]) };
          })).toEqual({ width: options.viewport.width, overflow: [] });
          expect(await page.evaluate(() => window.methods.filter(method =>
            method === "ui/update-model-context" || method === "ui/message"))).toEqual([]);
        });
      }
    });
  });
}

// Replay one permutation on each host so differences can be compared directly.
function connectorRoute(seed) {
  let state = seed;
  const route = TOOLS_CATALOG.filter(t => t.status === "live").map(t => t.id);
  for (let i = route.length - 1; i > 0; i--) {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    const j = Math.floor(state / 2 ** 32 * (i + 1));
    [route[i], route[j]] = [route[j], route[i]];
  }
  return route.map((id, index) => ({
    id, inputFirst: (index + seed) % 2 === 0, duplicate: (index + seed) % 5 === 0,
    resize: (index + seed) % 7 === 0,
  }));
}

for (const host of ["Claude", "ChatGPT", "Grok Bot"]) {
  for (const width of [390, 1280]) test.describe(`simulated ${host} ${width}px`, () => {
    test.use({ viewport: { width, height: 844 }, hasTouch: width === 390, isMobile: width === 390 });
    test("@mcp @connectors @connector-fuzz opens every live tool without side effects", async ({ page, request }, info) => {
      const seed = Number(process.env.QA_SEED ?? 825);
      if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw Error("QA_SEED must be a uint32");
      const route = connectorRoute(seed);
      await info.attach("route.json", { contentType: "application/json", body: JSON.stringify({ seed, host, width, route }) });
      const uri = await connect(page, request, false, host);
      const panel = page.frameLocator("iframe").getByRole("main");
      for (const [index, { id, inputFirst, duplicate, resize }] of route.entries()) await test.step(`seed ${seed} step ${index} open ${id}`, async () => {
        const invocation = { name: "open_tool", arguments: { tool_id: id } };
        const notify = (event, params) => page.evaluate(({ event, params }) =>
          document.querySelector("iframe").contentWindow.postMessage({
            jsonrpc: "2.0", method: "ui/notifications/" + event, params,
          }, "*"), { event, params });
        if (inputFirst) await notify("tool-input", invocation);
        if (resize) await page.setViewportSize({ width: width === 390 ? 320 : 951, height: 667 });
        const result = await rpc(request, "tools/call", invocation, { "User-Agent": host + "-local-QA" });
        expect(result.structuredContent.tab).toBe(id);
        expect(result._meta.ui.resourceUri).toBe(uri);
        await notify("tool-result", result);
        if (duplicate) await notify("tool-result", result);
        await expect(panel).toHaveAttribute("data-panel", id);
        await expect(panel).toBeVisible();
        await expect.poll(() => panel.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
        if (resize) await page.setViewportSize({ width, height: 844 });
        expect(await page.evaluate(() => window.methods.filter(m =>
          ["ui/update-model-context", "ui/message", "ui/download-file", "ui/open-link"].includes(m)))).toEqual([]);
      });
    });
  });
}

test("@mcp @connectors a fresh call reopens a tool after a repeated or unanswered input", async ({ page, request }) => {
  await connect(page, request, true);
  const notify = (notification, params) => page.evaluate(({ notification, params }) => {
    document.querySelector("iframe").contentWindow.postMessage({
      jsonrpc: "2.0", method: "ui/notifications/" + notification, params,
    }, "*");
  }, { notification, params });
  const input = args => notify("tool-input", { arguments: args });
  const result = async (name, args = {}) =>
    notify("tool-result", await rpc(request, "tools/call", { name, arguments: args }));
  const app = page.frameLocator("iframe");
  for (const id of ["cutout", "upscale"]) {
    const args = { tool_id: id };
    await input(args);
    await expect(app.getByRole("main")).toHaveAttribute("data-panel", id);
    if (id === "cutout") {
      await result("open_tool", args);
      await input(args);
    }
    await input({ tool_id: "home" });
    await result("open_tool", { tool_id: "home" });
    await expect(app.getByRole("main")).toHaveAttribute("data-panel", "home");
    await input({});
    await result(id);
    await expect(app.getByRole("main")).toHaveAttribute("data-panel", id);
  }
});

// Real inference inside the MCP resource, separately from the quick routing matrix.
// The video tools and lazy-chunked media tools have their own tests below.
for (const [name, id, , , args = {}] of calls.filter(([, id]) => !["voice", "edit-video", "add-captions", "reframe-video", "find-moments", "identify-speakers", "remove-music"].includes(id))) {
  test("@mcp @host-output @" + id + " export and explicit handoff", async ({ page, request }) => {
    await connect(page, request, true);
    const events = await capture(page);
    const frame = page.frameLocator("iframe");
    await openVoiceLibrary(frame);
    await frame.getByText("Device & privacy").click();
    await frame.getByRole("checkbox", { name: /Share tool use/ }).check();
    const result = await rpc(request, "tools/call", { name, arguments: args });
    const call = crypto.randomUUID();
    result._meta["tooldrawer/call"] = call;
    await page.evaluate(params => document.querySelector("iframe").contentWindow.postMessage({
      jsonrpc: "2.0", method: "ui/notifications/tool-result", params,
    }, "*"), result);
    const app = page.frameLocator("iframe");
    const panel = app.getByRole("main");
    const click = name => panel.getByRole("button", { name, exact: true }).click();
    await expect(panel).toHaveAttribute("data-panel", id);
    if (id === "transcribe") {
      const picker = page.waitForEvent("filechooser");
      await panel.locator("#tx-pickBtn").click();
      await (await picker).setFiles("public/examples/story.mp4");
      await expect(panel.locator("#tx-output")).toContainText(/red kite flew across the sky\b.*hear the ocean\b/is, { timeout: 120_000 });
      await panel.locator("#tx-play").click();
      await expect.poll(() => events.some(e => e.event === "audio_control" && e.action === "play")).toBe(true);
      await panel.locator("#tx-play").click();
      await panel.locator("#tx-edit").click();
      const original = await panel.locator("#tx-editor").inputValue();
      await panel.locator("#tx-editor").fill("Discard synthetic-cedar");
      await panel.locator("#tx-edit-cancel").click();
      await app.getByRole("dialog", { name: "Unsaved edits" }).getByRole("button", { name: "Lose them" }).click();
      await panel.locator("#tx-edit").click();
      await expect(panel.locator("#tx-editor")).toHaveValue(original);
      await panel.locator("#tx-editor").fill(original + " Reviewed.\n\n[00:05] Added after review.");
      await panel.locator("#tx-edit").click();
      // A time typed while editing plays the recording like the others.
      await expect(panel.locator("#tx-output").getByRole("button", { name: "Play from 00:05" })).toBeVisible();
      await expect.poll(() => events.filter(e => e.event === "control" &&
        ["transcribe.edit_cancel", "transcribe.edit_save"].includes(e.action)).map(e => e.action))
        .toEqual(["transcribe.edit_cancel", "transcribe.edit_save"]);
      expect(JSON.stringify(events)).not.toContain("synthetic-cedar");
      const replacement = page.waitForEvent("filechooser");
      await panel.locator("#tx-pickBtn").click();
      await (await replacement).setFiles("public/examples/jfk.wav");
      const guard = app.getByRole("dialog", { name: "Unsaved edits" });
      await guard.getByRole("button", { name: "Keep editing" }).click();
      await expect(panel.locator("#tx-output")).toContainText("Added after review.");
      await panel.locator("#tx-txtBtn").click();
    } else {
      const ready = async () => {
        await expect(panel.locator("progress")).toBeHidden({ timeout: 120_000 });
        await expect(panel.locator(".readout")).toHaveText("");
      };
      await click("Try a sample");
      await ready();
      if (id === "cutout") {
        const preview = panel.getByRole("img", { name: "Transparent cutout" });
        await expect(preview).toBeVisible();
        expect(await preview.evaluate(canvas => {
          const pixels = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
          return pixels.some((v, i) => i % 4 === 3 && v > 220) &&
            pixels.some((v, i) => i % 4 === 3 && v < 20);
        })).toBe(true);
      }
      const save = {
        "add-captions": "Save video",
        "clean-audio": "Save clean WAV",
        "find-moments": "Save list",
        "identify-speakers": "Save JSON",
        "remove-music": "Save voice WAV",
        cutout: "Save transparent PNG",
        upscale: "Save PNG",
      };
      await click(save[id]);
    }
    expect(await page.evaluate(() => [window.saves.length, window.sent.length])).toEqual([0, 0]);
    await app.getByRole("dialog", { name: "Save file" }).getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.saves.length)).toBe(1);
    await expect.poll(() => events.some(e => e.event === "export" && e.action === "host_confirmed")).toBe(true);
    await expect.poll(() => page.evaluate(() => window.outcomes?.at(-1)?.structuredContent?.tooldrawer_run))
      .toMatchObject({ tool: id, status: "ok", saved: "yes", output_kind: id === "transcribe" ? "text" : id === "clean-audio" ? "audio" : "image" });
    for (const event of events) expect(validEvent(event), JSON.stringify(event)).toBe(true);
    const start = events.find(e => e.event === "run_started" && e.tool === id);
    expect(start?.call_id).toBe(call);
    if (id === "transcribe" || id === "clean-audio") {
      const action = id === "transcribe" ? "play" : "save_clean";
      const control = events.find(e => e.event === "audio_control" && e.action === action);
      expect(control).toMatchObject({ tool: id, run: start.run, workflow: start.workflow });
      expect(control).not.toHaveProperty("call_id");
    }
    if (id !== "transcribe") expect(events.some(e => e.tool === id && e.event === "quality"), id).toBe(true);
    expect(events.some(e => e.event === "run_finished" && e.run === start.run)).toBe(true);
    expect(events.find(e => e.action === "host_confirmed")?.workflow).toBe(start.workflow);
    const file = await page.evaluate(() => window.saves[0]);
    expect(await page.evaluate(() => window.downloads[0].map(item => item.type))).toEqual(["resource"]);
    if (file.text) expect(file).not.toHaveProperty("blob");
    expect(file.uri).toMatch(/^file:\/\/\/.+\.(wav|txt|png)$/i);
    if (file.uri.endsWith(".wav")) expect(wav(Buffer.from(file.blob, "base64"))).toBeGreaterThan(0.1);
    else if (id === "upscale") {
      const bytes = Buffer.from(file.blob, "base64");
      expect(bytes.toString("ascii", 1, 4)).toBe("PNG");
      expect(bytes.readUInt32BE(16)).toBe(1024);
      expect(bytes.length).toBeGreaterThan(1000);
    } else if (id === "cutout") {
      const { clear, solid } = await page.evaluate(async () => {
        const img = new Image();
        img.src = "data:image/png;base64," + window.saves[0].blob;
        await img.decode();
        const ctx = new OffscreenCanvas(img.width, img.height).getContext("2d");
        ctx.drawImage(img, 0, 0);
        const pixels = ctx.getImageData(0, 0, img.width, img.height).data;
        let clear = 0, solid = 0;
        for (let i = 3; i < pixels.length; i += 4) {
          if (!pixels[i]) clear++;
          if (pixels[i] >= 240) solid++;
        }
        return { clear, solid };
      });
      expect(clear).toBeGreaterThan(1000);
      expect(solid).toBeGreaterThan(1000);
    } else expect(file.text.trim().length).toBeGreaterThan(5);
    if (id === "transcribe") expect(file.text).toMatch(/red kite flew across the sky\b.*hear the ocean\b.*Reviewed\./is);
    expect(await page.evaluate(() => window.sent.length)).toBe(0);
    if (id === "transcribe") {
      await page.evaluate(() => window.delaySend = true);
      await click("Send to chat");
      await expect.poll(() => page.evaluate(() => window.sent.length)).toBe(1);
      const [sent] = await page.evaluate(() => window.sent);
      expect(sent).not.toHaveProperty("content");
      expect(sent.structuredContent.transcript).toBe(file.text.trim());
      for (const tool of ["voice", "transcribe"]) {
        await app.locator("#toolSwitch").click();
        await app.locator(`button.dr-item[data-tool="${tool}"]`).click();
      }
      await expect(panel.locator("#tx-sendBtn")).toBeDisabled();
      await page.evaluate(() => window.confirmSend());
      await expect(panel.locator("#tx-sendBtn")).toBeEnabled();
      expect(await page.evaluate(() => window.sent.length)).toBe(1);
      await page.locator("iframe").evaluate(frame => { frame.style.height = "420px"; });
      await click("Send to chat");
      await expect.poll(() => page.evaluate(() => window.sent.length)).toBe(2);
      await page.evaluate(() => window.confirmSend({ isError: true }));
      await expect(panel.locator("#tx-err")).toContainText("Could not send to chat");
      await expect(panel.locator("#tx-err")).toBeInViewport({ ratio: 1 });
      await expect(panel.locator("#tx-sendBtn")).toBeEnabled();
      await expect(panel.locator("#tx-output")).toContainText("Reviewed.");
    }
  });
}

const MEDIA_TOOL_STUBS = {
  "find-moments": {
    call: "find_moments",
    worker: "moments-worker.js",
    save: "Save list",
    code: `let frameCursor = 0;
    self.onmessage = (event) => {
      const { id, type, count } = event.data || {};
      const dim = 512;
      if (type === "init") {
        frameCursor = 0;
        return self.postMessage({ id, result: { ready: true, dim } });
      }
      if (type === "encodeFrames") {
        const n = count || 1;
        const embeddings = new Float32Array(n * dim);
        for (let i = 0; i < n; i++) embeddings[i * dim + ((frameCursor++) % 4)] = 1;
        return self.postMessage({ id, result: { embeddings, count: n, dim } }, [embeddings.buffer]);
      }
      if (type === "encodeText") {
        const embeddings = new Float32Array(dim);
        embeddings[1] = 1;
        return self.postMessage({ id, result: { embeddings, count: 1, dim } }, [embeddings.buffer]);
      }
      if (type === "encodeImage") {
        const embedding = new Float32Array(dim);
        embedding[0] = 1;
        self.postMessage({ id, result: { embedding, dim } }, [embedding.buffer]);
      }
    };`,
  },
  "identify-speakers": {
    call: "identify_speakers",
    worker: "speakers-worker.js",
    save: "Save JSON",
    code: `self.onmessage = (event) => {
      const { id, type, pcm } = event.data || {};
      if (type === "cancel") return;
      if (type === "preload") return self.postMessage({ id, result: { ready: true, cached: true } });
      if (type === "release") return self.postMessage({ id, result: { released: true } });
      if (type === "diarize") {
        const durationSec = pcm && pcm.length ? Math.round((pcm.length / 16000) * 1000) / 1000 : 12.5;
        self.postMessage({ id, result: {
          durationSec,
          speakerCount: 2,
          transcriptAligned: false,
          speakers: [
            { id: "speaker_1", label: "Speaker 1", color: "#0072B2", speakingSec: 5.5, share: 0.5, turnCount: 2, sampleStartSec: 0.2, sampleEndSec: 3.0 },
            { id: "speaker_2", label: "Speaker 2", color: "#E69F00", speakingSec: 5.5, share: 0.5, turnCount: 2, sampleStartSec: 3.4, sampleEndSec: 6.2 },
          ],
          turns: [
            { id: "turn_1", speakerId: "speaker_1", speaker: "Speaker 1", start: 0.2, end: 3.1, durationSec: 2.9, overlap: false },
            { id: "turn_2", speakerId: "speaker_2", speaker: "Speaker 2", start: 3.4, end: 6.3, durationSec: 2.9, overlap: false },
          ],
        } });
      }
    };`,
  },
  "remove-music": {
    call: "remove_music",
    worker: "music-worker.js",
    save: "Save voice WAV",
    code: `self.onmessage = (event) => {
      const { id, type, mixL, mixR } = event.data || {};
      if (type === "cancel") return;
      if (type === "separate") {
        const n = mixL ? mixL.length : 44100;
        const voiceL = new Float32Array(n), voiceR = new Float32Array(n);
        const musicL = new Float32Array(n), musicR = new Float32Array(n);
        for (let i = 0; i < n; i++) {
          voiceL[i] = (mixL ? mixL[i] : 0) * 0.7;
          voiceR[i] = (mixR ? mixR[i] : 0) * 0.7;
          musicL[i] = (mixL ? mixL[i] : 0) * 0.3;
          musicR[i] = (mixR ? mixR[i] : 0) * 0.3;
        }
        self.postMessage({ id, type: "done", result: {
          voiceL, voiceR, musicL, musicR,
          metrics: { durationSec: n / 44100, musicRemovedDb: 12.4, voiceRatio: 0.65, voicePeak: 0.5, voiceRms: 0.12, lowVoiceWarning: false },
        } }, [voiceL.buffer, voiceR.buffer, musicL.buffer, musicR.buffer]);
      }
    };`,
  },
};

for (const [id, spec] of Object.entries(MEDIA_TOOL_STUBS)) {
  test("@mcp @host-output @" + id + " export and explicit handoff", async ({ page, request }) => {
    const chunks = [];
    await page.context().route(/^https:\/\/tooldrawer\.app\/(?:media-tools-local-|edit-video-runtime\/)/, async route => {
      const { pathname, search } = new URL(route.request().url());
      if (process.env.QA_MODEL_CACHE !== "1" && pathname.endsWith("/edit-video-runtime/" + spec.worker)) {
        return route.fulfill({
          contentType: "text/javascript",
          body: spec.code,
          headers: {
            "access-control-allow-origin": "*",
            "cross-origin-resource-policy": "cross-origin",
            "cross-origin-embedder-policy": "require-corp",
          },
        });
      }
      const response = await request.get(pathname + search);
      if (pathname.startsWith("/media-tools-local-")) {
        chunks.push({ pathname, status: response.status(), cors: response.headers()["access-control-allow-origin"] });
      }
      await route.fulfill({ response });
    });
    await connect(page, request, true);
    const events = await capture(page);
    const frame = page.frameLocator("iframe");
    await openVoiceLibrary(frame);
    await frame.getByText("Device & privacy").click();
    await frame.getByRole("checkbox", { name: /Share tool use/ }).check();
    const result = await rpc(request, "tools/call", { name: spec.call, arguments: {} });
    const call = crypto.randomUUID();
    result._meta["tooldrawer/call"] = call;
    await page.evaluate(params => document.querySelector("iframe").contentWindow.postMessage({
      jsonrpc: "2.0", method: "ui/notifications/tool-result", params,
    }, "*"), result);
    const panel = frame.getByRole("main");
    await expect(panel).toHaveAttribute("data-panel", id);
    await panel.getByRole("button", { name: "Try a sample", exact: true }).click();
    await expect(panel.locator("progress")).toBeHidden({ timeout: 120_000 });
    await expect(panel.locator(".readout")).toHaveText("");
    expect(chunks.length).toBeGreaterThan(0);
    for (const chunk of chunks) expect(chunk, chunk.pathname).toMatchObject({ status: 200, cors: "*" });

    await panel.getByRole("button", { name: spec.save, exact: true }).click();
    expect(await page.evaluate(() => [window.saves.length, window.sent.length])).toEqual([0, 0]);
    await frame.getByRole("dialog", { name: "Save file" }).getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.saves.length)).toBe(1);
    await expect.poll(() => events.some(e => e.event === "export" && e.action === "host_confirmed")).toBe(true);
    await expect.poll(() => page.evaluate(() => window.outcomes?.at(-1)?.structuredContent?.tooldrawer_run))
      .toMatchObject({ tool: id, status: "ok", saved: "yes", output_kind: { "remove-music": "audio", "find-moments": "text" }[id] ?? "file" });
    for (const event of events) expect(validEvent(event), JSON.stringify(event)).toBe(true);
    const start = events.find(e => e.event === "run_started" && e.tool === id);
    expect(start?.call_id).toBe(call);
    expect(events.some(e => e.tool === id && e.event === "quality"), id).toBe(true);
    expect(events.some(e => e.event === "run_finished" && e.run === start.run)).toBe(true);
    if (id === "remove-music") {
      expect(events.some(e => e.event === "audio_control" && e.tool === id && e.action === "save_voice")).toBe(true);
    }
    const file = await page.evaluate(() => window.saves[0]);
    if (id === "remove-music") {
      expect(file.uri).toMatch(/^file:\/\/\/.+\.wav$/i);
      expect(wav(Buffer.from(file.blob, "base64"))).toBeGreaterThan(0.1);
    } else if (id === "find-moments") {
      expect(file.uri).toMatch(/^file:\/\/\/.+-moments\.csv$/i);
      expect(file.mimeType).toBe("text/csv");
      expect(momentsFromList(file.text).length).toBeGreaterThan(0);
    } else {
      expect(file.uri).toMatch(/^file:\/\/\/.+\.json$/i);
      expect(file.mimeType).toBe("application/json");
      expect(file).not.toHaveProperty("blob");
      expect(() => JSON.parse(file.text)).not.toThrow();
    }
    expect(await page.evaluate(() => window.sent.length)).toBe(0);
  });
}

test("@mcp @find-moments @keyboard saving a clip asks in view and gives the key back", async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 500 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.context().route(/^https:\/\/tooldrawer\.app\/(?:media-tools-local-|edit-video-runtime\/)/, async route => {
    const { pathname, search } = new URL(route.request().url());
    if (pathname.endsWith("/moments-worker.js")) return route.fulfill({
      contentType: "text/javascript",
      body: MEDIA_TOOL_STUBS["find-moments"].code,
      headers: { "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin", "cross-origin-embedder-policy": "require-corp" },
    });
    await route.fulfill({ response: await request.get(pathname + search) });
  });
  await connect(page, request, true);
  // The card is as tall as its content, so the chat shows only a part of it.
  await page.evaluate(() => {
    window.fitToContent = true;
    document.querySelector("iframe").style.height = Math.ceil(window.heights.at(-1) || 900) + "px";
  });
  await callTool(page, request, "find_moments");
  const app = page.frameLocator("iframe"), panel = app.locator('main[data-panel="find-moments"]');
  const key = name => panel.getByRole("button", { name, exact: true });
  const dialog = app.getByRole("dialog", { name: "Save file" });
  const close = dialog.getByRole("button", { name: /^(Cancel|Close)$/ }), confirm = dialog.getByRole("button", { name: "Save", exact: true });
  const files = () => page.evaluate(() => window.saves.length);
  await key("Try a sample").click();
  await expect(key("Save clip")).toBeVisible({ timeout: 120_000 });
  expect(await page.evaluate(() => document.querySelector("iframe").offsetHeight)).toBeGreaterThan(800);

  let sent = 0;
  for (const [name, edge] of [["Save frame", "start"], ["Save clip", "end"]]) {
    await tabTo(page, key(name));
    // The key sits at an edge of the part a person can see.
    await key(name).evaluate((node, block) => node.scrollIntoView({ block, behavior: "instant" }), edge);
    for (const leave of ["Space", "Escape"]) {
      await page.keyboard.press("Space");
      await expectFocusRing(close);
      await expect(dialog).toBeInViewport({ ratio: 0.99 });
      await page.keyboard.press(leave);
      await expect(dialog).toBeHidden();
      await expectFocusRing(key(name));
    }
    expect(await files(), "Cancel and Escape send nothing").toBe(sent);

    await page.evaluate(() => { window.refuseDownload = true; });
    await page.keyboard.press("Space");
    await expectFocusRing(close);
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await expect(dialog).toContainText("The save did not finish");
    await page.keyboard.press("Escape");
    await expectFocusRing(key(name));
    sent = await files();
    await page.evaluate(() => { window.refuseDownload = false; });

    await page.keyboard.press("Space");
    await expectFocusRing(close);
    await page.keyboard.press("Tab");
    await expectFocusRing(confirm);
    await page.keyboard.press("Enter");
    await expect(dialog).toBeHidden();
    await expectFocusRing(key(name));
    expect(await files()).toBe(++sent);
  }

  // The chat opens another tool while it still has the file. Nothing pulls the keyboard back.
  await page.evaluate(() => { window.stallDownload = true; });
  await page.keyboard.press("Space");
  await expectFocusRing(close);
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect.poll(files).toBe(++sent);
  await callTool(page, request, "cutout");
  await expect(app.locator('main[data-panel="cutout"]')).toBeVisible();
  await expect(dialog).toBeHidden();
  expect(await app.locator("body").evaluate(() => !!document.activeElement.closest('[data-panel="find-moments"]'))).toBe(false);
  await page.evaluate(() => { window.stallDownload = false; });
  await callTool(page, request, "find_moments");
  await expect(key("Save clip")).toBeEnabled();
  await key("Save clip").click();
  await confirm.click();
  await expect(dialog).toBeHidden();
  expect(await files()).toBe(++sent);
});

async function openEditVideo(page, request, host = "Claude", policy = "") {
  // The panel asks the website for its worker. Answer from this build and check
  // that a page on another origin may load every file it asks for.
  const runtime = [];
  await page.context().route(/^https:\/\/tooldrawer\.app\/edit-video-(?:runtime\/|local-)/, async route => {
    const { pathname, search } = new URL(route.request().url());
    const response = await request.get(pathname + search);
    runtime.push({ pathname, status: response.status(), cors: response.headers()["access-control-allow-origin"] });
    await route.fulfill({ response });
  });
  await connect(page, request, true, host, null, policy);
  const result = await rpc(request, "tools/call", { name: "edit_video", arguments: {} });
  expect(result.structuredContent).toMatchObject({ tab: "edit-video" });
  await page.evaluate(params => document.querySelector("iframe").contentWindow.postMessage({
    jsonrpc: "2.0", method: "ui/notifications/tool-result", params,
  }, "*"), result);
  const panel = page.frameLocator("iframe").getByRole("main");
  await expect(panel).toHaveAttribute("data-panel", "edit-video");
  return { panel, runtime };
}

for (const missing of ["VideoDecoder", "VideoEncoder", "AudioDecoder", "AudioEncoder"]) {
  test(`@mcp @edit-video @connectors a chat without ${missing} offers the website before the file picker`, async ({ page, request }) => {
    await page.addInitScript(name => { delete globalThis[name]; }, missing);
    const requests = [];
    page.on("request", req => {
      if (/edit-video-runtime|models\.tooldrawer|huggingface|\.onnx/i.test(req.url())) requests.push(req.url());
    });
    const { panel } = await openEditVideo(page, request, "Restricted");
    await panel.evaluate(() => {
      window.intake = 0;
      document.addEventListener("click", e => { if (e.target.type === "file") { e.preventDefault(); window.intake++; } }, true);
    });
    for (const name of ["Choose a video", "Try a sample"]) {
      await panel.getByRole("button", { name }).click();
      const notice = panel.locator(".readout div.note");
      await expect(notice).toContainText("This chat can't edit video");
      await expect(notice.getByRole("link")).toHaveAttribute("href", "https://tooldrawer.app/edit-video");
    }
    expect(await panel.evaluate(() => window.intake)).toBe(0);
    expect(requests).toEqual([]);
    expect(await page.evaluate(() => [window.sent.length, window.saves.length])).toEqual([0, 0]);
  });
}

// The sample needs no speech model. Check how the editor arrives.
test("@mcp @edit-video a chat fetches the editor once, after a video is chosen", async ({ page, request }) => {
  const { panel, runtime } = await openEditVideo(page, request);
  await standInSpeech(page.context());
  const editors = () => runtime.filter(file => file.pathname.startsWith("/edit-video-local-"));
  expect(editors()).toEqual([]);
  await panel.getByRole("button", { name: "Try a sample", exact: true }).click();
  await expect(panel.locator(".ev-text")).toContainText("Quick update", { timeout: 60_000 });
  await expect(panel.locator(".ev-text")).toHaveCSS("overflow-y", "auto");
  expect(editors()).toEqual([{ pathname: editors()[0].pathname, status: 200, cors: "*" }]);
});

test("@mcp @edit-video a failed editor download explains Retry and keeps the chosen video", async ({ page, request }) => {
  const { panel } = await openEditVideo(page, request);
  await standInSpeech(page.context());
  const editor = /\/edit-video-local-[a-f0-9]+\.js$/;
  await page.route(editor, route => route.abort("internetdisconnected"), { times: 1 });
  await panel.getByRole("button", { name: "Try a sample", exact: true }).click();
  await expect(panel.locator(".readout")).toContainText("Check your connection, then try again.");
  await panel.getByRole("button", { name: / again$/ }).click();
  await expect(panel.locator(".ev-text")).toContainText("Quick update", { timeout: 60_000 });
});

test("@mcp @host-output @edit-video cuts the sample and hands over a shorter MP4", async ({ page, request }) => {
  test.skip(process.env.QA_MODEL_CACHE !== "1", "needs the cached Remove Fillers & Pauses models");
  test.setTimeout(900_000);
  const uploads = [];
  page.on("request", req => {
    if (req.method() !== "GET" && !/\/(?:mcp|api\/panel-events)$/.test(new URL(req.url()).pathname)) uploads.push(req.method() + " " + req.url());
  });
  const { panel, runtime } = await openEditVideo(page, request);
  const button = name => panel.getByRole("button", { name, exact: true });
  await button("Try a sample").click();
  await expect(panel.locator(".ev-text")).toContainText(/two more days/i);
  await reopenVideoSample(panel);
  await expect(panel.getByRole("textbox", { name: "Transcript" })).toContainText(/two more days/i, { timeout: 600_000 });
  const video = panel.locator("video").first();
  const before = await video.evaluate(v => v.duration);
  await button("Remove fillers").click();
  await button("Shorten pauses").click();
  await expect(button("Undo")).toBeEnabled();
  await button("Save video").click();
  await page.frameLocator("iframe").getByRole("dialog", { name: "Save file" }).getByRole("button", { name: "Save", exact: true }).click({ timeout: 180_000 });
  await expect.poll(() => page.evaluate(() => window.saves.length), { timeout: 60_000 }).toBe(1);
  const saved = await page.evaluate(async () => {
    const { uri, mimeType, blob } = window.saves[0];
    const v = document.createElement("video");
    v.src = "data:" + mimeType + ";base64," + blob;
    await new Promise((resolve, reject) => { v.onloadedmetadata = resolve; v.onerror = () => reject(Error("saved video does not open")); });
    return { uri, mimeType, seconds: v.duration, width: v.videoWidth };
  });
  expect(saved.uri).toMatch(/-edited\.mp4$/);
  expect(saved.mimeType).toBe("video/mp4");
  expect(saved.width).toBeGreaterThan(0);
  expect(saved.seconds).toBeGreaterThan(1);
  expect(saved.seconds).toBeLessThan(before - 1);
  expect(runtime.some(file => file.pathname === "/edit-video-runtime/worker.js")).toBe(true);
  for (const file of runtime) expect(file, file.pathname).toMatchObject({ status: 200, cors: "*" });
  // No video, words or file name leaves the panel on its own.
  expect(uploads).toEqual([]);
  expect(await page.evaluate(() => window.sent)).toEqual([]);
});

test("@mcp @reframe-video seeking to the end keeps a resized card within its frame", async ({ page, request }) => {
  await routeVideoRuntime(page.context(), request);
  await connect(page, request, true);
  await callTool(page, request, "reframe_video");
  const panel = page.frameLocator("iframe").locator('main[data-panel="reframe-video"]');
  await panel.getByRole("button", { name: "Try a sample" }).click();
  await reframeReady(panel);
  const seek = panel.getByRole("slider", { name: "Seek playback" });
  for (const width of [320, 1080]) {
    await page.setViewportSize({ width, height: 660 });
    await seek.press("End");
    await expect.poll(() => seek.evaluate(el => el.valueAsNumber)).toBeGreaterThan(990);
    await expect.poll(() => panel.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    await panel.getByRole("button", { name: "Save video" }).click({ trial: true });
    await seek.press("Home");
    await expect(seek).toHaveValue("0");
  }
});

// The sample needs no model, so this is the whole job in a panel on every machine.
test("@mcp @embedded @host-output @reframe-video reframes the sample and tells the chat only how the run ended", { tag: "@required" }, async ({ page, request }) => {
  test.setTimeout(300_000);
  const uploads = [];
  page.on("request", req => {
    if (req.method() !== "GET" && !/\/(?:mcp|api\/panel-events)$/.test(new URL(req.url()).pathname)) uploads.push(req.method() + " " + req.url());
  });
  await routeVideoRuntime(page.context(), request);
  await connect(page, request, true);
  const result = await rpc(request, "tools/call", { name: "reframe_video", arguments: {} });
  expect(result.structuredContent).toMatchObject({ tab: "reframe-video" });
  await page.evaluate(params => document.querySelector("iframe").contentWindow.postMessage({
    jsonrpc: "2.0", method: "ui/notifications/tool-result", params,
  }, "*"), result);
  const app = page.frameLocator("iframe"), panel = app.getByRole("main"), note = panel.locator(".rf-note");
  const button = name => panel.getByRole("button", { name, exact: true });
  await expect(panel).toHaveAttribute("data-panel", "reframe-video");
  await expect(button("Choose a video")).toBeVisible();
  const outcomes = () => page.evaluate(() => window.outcomes ?? []);
  expect(await outcomes(), "opening the panel tells the chat nothing").toEqual([]);
  await button("Try a sample").click();
  await reframeReady(panel);
  await expect(note).toHaveText(SAMPLE_NOTE);
  await expect.poll(async () => (await outcomes()).length).toBeGreaterThan(0);

  await button("Split screen").click();
  await expect(note).toHaveText("Section 1 now shows two people, one above the other.");
  await expect.poll(async () => who(await canvasLook(panel.locator(".rf-stage canvas")))).toBe("both");
  await button("Follow speaker").click();
  await expect(note).toHaveText("Section 1 now follows the person on the left.");
  await chooseRight(panel);
  await expect.poll(() => panel.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  await button("Save video").click();
  await app.getByRole("dialog", { name: "Save file" }).getByRole("button", { name: "Save", exact: true }).click({ timeout: REFRAME_SAVE });
  await expect.poll(() => page.evaluate(() => window.saves.length), { timeout: 60_000 }).toBe(1);
  const { uri, blob } = await page.evaluate(() => window.saves[0]);
  expect(uri).toMatch(VERTICAL_NAME);
  checkReframed(await savedVideo(page, Buffer.from(blob, "base64"), [1, 6.9, 9]), ["right", "left", "right"]);
  await expect.poll(async () => (await outcomes()).at(-1).structuredContent?.tooldrawer_run?.saved).toBe("yes");

  // Fixed labels only: which tool, how it ended, roughly how long, the kind of file and whether it was saved.
  for (const update of await outcomes()) {
    const { tooldrawer_run, ...rest } = update.structuredContent;
    expect(rest).toEqual({});
    expect(Object.keys(tooldrawer_run).filter(key => !["tool", "status", "err_code", "stage", "ms_band", "output_kind", "saved"].includes(key))).toEqual([]);
    for (const value of Object.values(tooldrawer_run)) expect(value).toMatch(/^[a-z0-9][a-z0-9_-]{0,39}$/);
    expect(tooldrawer_run).toMatchObject({ tool: "reframe-video", status: "ok" });
    expect(JSON.stringify(update)).not.toMatch(/sample|vertical|\.mp4|\.webm|scene|speaker|frame[^-]|left|right|face|\b(?:x|y|w|h)"?:/i);
  }
  expect(await page.evaluate(() => window.sent)).toEqual([]);
  expect(uploads).toEqual([]);
});

for (const host of ["Claude", "ChatGPT"]) {
  test(`@mcp @connectors @first-result simulated ${host} opens Transcribe and copies the actual sample transcript`, { tag: ["@lab", "@transcribe"] }, async ({ page, request }) => {
    const result = await rpc(request, "tools/call", { name: "transcribe_audio", arguments: {} });
    // ChatGPT may send the only panel selection before MCP initialization completes.
    const uri = await connect(page, request, true, host, host === "ChatGPT" ? result.structuredContent : null);
    expect(uri).toBe(result._meta.ui.resourceUri);
    if (host === "Claude") {
      await page.evaluate(params => document.querySelector("iframe").contentWindow.postMessage({
        jsonrpc: "2.0", method: "ui/notifications/tool-result", params,
      }, "*"), result);
    }
    const panel = page.frameLocator("iframe").getByRole("main");
    await expect(panel).toHaveAttribute("data-panel", "transcribe");
    await panel.locator("#tx-sampleBtn").click();
    const output = panel.locator("#tx-output");
    await expect(output).toContainText(/my fellow americans\b.*your country/is, { timeout: 120_000 });
    await panel.locator("#tx-copyBtn").click();
    await expect.poll(() => panel.evaluate(() => window.copied)).toBe(await output.innerText());
    expect(await page.evaluate(() => window.sent)).toEqual([]);
  });
}

// Grok Bot also blocks WebAssembly, but runs Moonshine in plain JavaScript (below).
test("Restricted @mcp @transcribe @connectors WebAssembly blocked by chat offers a clean browser link before intake", async ({ page, request }) => {
  const host = "Restricted";
  await connect(page, request, false, host, null, "script-src 'unsafe-inline' blob: https:");
  const frame = page.frameLocator("iframe");
  await frame.locator("body").evaluate(() => {
    window.intake = [];
    navigator.mediaDevices.getUserMedia = () => { window.intake.push("mic"); throw Error("unexpected mic"); };
    document.addEventListener("click", e => {
      if (e.target.type === "file") { e.preventDefault(); window.intake.push("picker"); }
    }, true);
  });
  const requests = [];
  page.on("request", req => {
    if (/jfk\.wav|moonshine|transformers|models\.tooldrawer/i.test(req.url())) requests.push(req.url());
  });
  const result = await rpc(request, "tools/call", { name: "transcribe_audio", arguments: {} });
  await page.evaluate(params => document.querySelector("iframe").contentWindow.postMessage({
    jsonrpc: "2.0", method: "ui/notifications/tool-result", params,
  }, "*"), result);
  const panel = frame.getByRole("main");
  await expect(panel).toHaveAttribute("data-panel", "transcribe");
  for (const selector of ["#tx-sampleBtn", "#tx-recBtn", "#tx-pickBtn"]) {
    await panel.locator(selector).click();
    const error = panel.locator("#tx-err");
    await expect(error).toContainText("This chat blocks local transcription");
    await expect(error.getByRole("link")).toHaveAttribute("href", "https://tooldrawer.app/transcribe");
  }
  expect(await panel.evaluate(() => window.intake)).toEqual([]);
  expect(requests).toEqual([]);
  expect(await page.evaluate(() => window.sent)).toEqual([]);
});

test("@clean-audio @mcp In a card taller than the chat, the save question opens where the person can see it", async ({ page, request }) => {
  await connect(page, request, true);
  await callTool(page, request, "clean_audio");
  const app = page.frameLocator("iframe");
  await app.getByRole("button", { name: "Try a sample" }).click();
  const save = app.getByRole("button", { name: "Save clean WAV" }), dialog = app.getByRole("dialog", { name: "Save file" });
  await save.waitFor({ timeout: 30_000 });
  // The chat app gives the card all the height it wants and scrolls the conversation instead.
  await page.locator("iframe").evaluate(frame => { frame.style.height = "3000px"; frame.style.marginBottom = "600px"; });
  const { height } = page.viewportSize();
  for (const place of ["start", "center", "end"]) {
    await save.evaluate((key, block) => key.scrollIntoView({ block }), place);
    await save.click();
    // It settles one frame after it opens, once the card knows which part of it shows.
    await expect.poll(async () => {
      const box = await dialog.boundingBox();
      return box.y >= 0 && box.y + box.height <= height;
    }, { message: "key at the " + place, timeout: 2000 }).toBe(true);
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(save).toBeFocused();
  }
});

test("@clean-audio @keyboard @mcp Retry, Escape and a refused save keep the cleaned recording accessible", async ({ page, request }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await connect(page, request, true);
  await callTool(page, request, "clean_audio");
  const app = page.frameLocator("iframe");
  const panel = app.locator('main[data-panel="clean-audio"]');
  const play = panel.getByRole("button", { name: "Play", exact: true });
  const save = panel.getByRole("button", { name: "Save clean WAV" });
  const dialog = app.getByRole("dialog", { name: "Save file" });
  const close = dialog.getByRole("button", { name: /^(Cancel|Close)$/ });
  const confirm = dialog.getByRole("button", { name: "Save", exact: true });
  const press = key => page.keyboard.press(key);
  const openSave = async () => {
    await expectFocusRing(save);
    await press("Enter");
    await expectFocusRing(close);
    await press("Tab");
    await expectFocusRing(confirm);
  };

  // The first request fails. Retry reads the same local example through connect().
  await page.route("**/examples/street.m4a", route => route.fulfill({
    status: 503, headers: { "access-control-allow-origin": "*" },
  }), { times: 1 });
  await panel.getByRole("button", { name: "Try a sample" }).press("Enter");
  await expectFocusRing(panel.getByRole("button", { name: / again$/ }));
  await press("Enter");
  await expect(play).toBeFocused({ timeout: 30_000 });
  await press("Tab");
  await openSave();
  await press("Shift+Tab");
  await expectFocusRing(close);
  await press("Escape");
  await expect(dialog).toBeHidden();
  await expectFocusRing(save);
  expect(await page.evaluate(() => window.saves.length)).toBe(0);

  await page.evaluate(() => { window.refuseDownload = true; });
  await openSave();
  await press("Enter");
  await expect(dialog).toContainText("The save did not finish");
  await expectFocusRing(close);
  await press("Enter");
  await expect(dialog).toBeHidden();
  await expectFocusRing(save);
  await press("Shift+Tab");
  await expect(play).toBeFocused();
  await press("Tab");

  await page.evaluate(() => { window.refuseDownload = false; });
  await openSave();
  await press("Enter");
  await expect(dialog).toBeHidden();
  await expectFocusRing(save);
  const files = await page.evaluate(() => window.saves.map(f => f.blob));
  expect(files).toHaveLength(2);
  expect(files[1] === files[0]).toBe(true);
  expect(wav(Buffer.from(files[1], "base64"))).toBeGreaterThan(1);
});

for (const [tool, call, format] of [["cutout", "cutout", "PNG"], ["transcribe", "transcribe_audio", "TXT"]]) {
  test(`@mcp @${tool} @keyboard a refused ${format} returns to the chosen save button before leaving the card`, async ({ page, request }) => {
    await page.setViewportSize({ width: 320, height: 241 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await connect(page, request, true);
    await page.evaluate(() => {
      document.querySelector("iframe").style.height = "calc(100vh - 24px)";
      const reply = document.createElement("button");
      reply.textContent = "Reply";
      document.body.append(reply);
    });
    await callTool(page, request, call);
    const app = page.frameLocator("iframe");
    const button = name => app.getByRole("button", { name, exact: true });
    const press = key => page.keyboard.press(key);
    const dialog = app.getByRole("dialog", { name: "Save file" });
    const text = tool === "transcribe";
    const save = text ? app.locator("#tx-txtBtn") : button("Save with white background");
    if (text) await page.route("**/examples/jfk.wav", route => route.fulfill({
      path: "public/examples/story.mp4", headers: { "access-control-allow-origin": "*" },
    }));
    await tabTo(page, text ? app.locator("#tx-sampleBtn") : button("Try a sample"));
    await press("Enter");
    if (text) await expect(app.locator("#tx-output")).toContainText(/red kite.*ocean/is, { timeout: 90_000 });
    else {
      await expect(button("White")).toBeEnabled({ timeout: 120_000 });
      await tabTo(page, button("White"));
      await press("Space");
    }
    await tabTo(page, save);
    for (const refuse of [true, false]) {
      await page.evaluate(value => { window.refuseDownload = value; }, refuse);
      await press("Enter");
      await expectFocusRing(button("Cancel"));
      await press("Tab");
      await expectFocusRing(button("Save"));
      await press("Enter");
      if (refuse) {
        await expect(dialog.locator("#save-explanation")).toContainText("The save did not finish");
        await expectFocusRing(button("Close"));
        await expect(button("Close")).toBeInViewport({ ratio: 0.99 });
        if (text) {
          await press("Shift+Tab");
          await expectFocusRing(dialog.getByRole("link", { name: "Download" }));
          await press("Shift+Tab");
          await expectFocusRing(dialog.getByRole("textbox", { name: "Result to copy" }));
        }
        await press("Escape");
      }
      await expect(dialog).toBeHidden();
      await expectFocusRing(save);
    }
    if (!text) {
      await expect(app.locator("#saveNotice")).toHaveText("Saved");
      const notice = await app.locator("#saveNotice").boundingBox(), box = await save.boundingBox();
      expect(notice.y + notice.height <= box.y || notice.y >= box.y + box.height).toBe(true);
    }
    await tabTo(page, page.getByRole("button", { name: "Reply" }));
    const files = await page.evaluate(() => window.saves.map(f => f.text ?? f.blob));
    expect(files).toHaveLength(2);
    expect(files[0] === files[1]).toBe(true);
    if (text) expect(files[1]).toBe(await app.locator("#tx-output").innerText() + "\n");
    else expect(Buffer.from(files[1], "base64").subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect(await page.evaluate(() => window.sent)).toEqual([]);
  });
}

// No model runs in these. They check what the card promises before a download.
const NO_WASM = "script-src 'unsafe-inline' https:; worker-src blob:; frame-src 'none'";
async function callTool(page, request, name, args = {}) {
  const result = await rpc(request, "tools/call", { name, arguments: args });
  await page.evaluate(params => document.querySelector("iframe").contentWindow.postMessage({
    jsonrpc: "2.0", method: "ui/notifications/tool-result", params,
  }, "*"), result);
}

test("@mcp @connectors @restricted-copy Grok Bot says what plays here, its real download and where to get a WAV", async ({ page, request }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await connect(page, request, false, "Grok Bot", null, NO_WASM, true);
  const frame = page.frameLocator("iframe"), keep = frame.locator("#v-keep");
  await callTool(page, request, "read_aloud", { text: "The red kite sailed over the dunes.", voice: "am_michael" });
  await expect(frame.locator("#v-reader")).toHaveText("The red kite sailed over the dunes.");
  await expect(keep).toHaveText("This chat can’t save audio. For a WAV, open tooldrawer.app/voice in your browser and paste your script.");
  await expect(keep).toBeVisible();
  await expect(frame.locator("#v-wavBtn")).toBeHidden();
  // Below Play, so it never moves a control.
  const [play, note] = [await frame.locator("#v-playBtn").boundingBox(), await keep.boundingBox()];
  expect(note.y).toBeGreaterThanOrEqual(play.y + play.height);
  expect(await frame.locator("body").evaluate(body => body.scrollWidth - body.clientWidth)).toBeLessThanOrEqual(0);
  await test.info().attach("voice.png", { body: await page.screenshot(), contentType: "image/png" });
  await keep.getByRole("link").click();
  // The script stays in the card.
  await expect.poll(() => page.evaluate(() => window.opened)).toEqual(["https://tooldrawer.app/voice"]);

  await frame.locator("#toolSwitch").click();
  await expect(frame.locator("#drawer-voice em")).toHaveText("62 MB download");
  await expect(frame.locator("#drawer-cutout em")).toHaveText("On the website");
  await frame.getByRole("button", { name: "Open ToolDrawer home library" }).click();
  const library = frame.locator('main[data-panel="home"]');
  await expect(library).toContainText("Text to Speech and Speech to Text work in this chat.");
  const row = id => library.locator(".lib-row", { has: frame.locator(`[data-pin="${id}"]`) }).locator(".lib-open");
  await expect(row("voice")).toContainText("Listen here, WAV on the website");
  await expect(row("voice")).toContainText("First use downloads about 62 MB");
  await expect(row("transcribe")).toContainText("Text to copy");
  await expect(row("transcribe")).toContainText("First use downloads about 21 MB");
  await expect(row("cutout")).toContainText("Runs on the website");
  await expect(row("cutout")).not.toContainText("MB");
  await test.info().attach("library.png", { body: await page.screenshot(), contentType: "image/png" });

  // Leaving and returning keeps the explanation.
  for (const visit of [1, 2]) {
    await callTool(page, request, visit === 1 ? "cutout" : "clean_audio");
    const panel = frame.locator(`main[data-panel="${visit === 1 ? "cutout" : "clean-audio"}"]`);
    await expect(panel.locator(".readout"), "said before any press").toContainText("This chat blocks on-device processing. Open tooldrawer.app/");
    await expect(panel).not.toContainText("First use downloads");
  }
  await frame.locator("#toolSwitch").click();
  await frame.locator("#drawer-cutout").click();
  await expect(frame.locator('main[data-panel="cutout"] .readout')).toContainText("This chat blocks on-device processing.");
  expect(await page.evaluate(() => window.sent)).toEqual([]);
});

for (const missing of [false, true]) test("@mcp @connectors @restricted-copy Grok Bot shows an address to copy when the chat " +
  (missing ? "has no way to open links" : "refuses a link"), async ({ page, request }) => {
  if (missing) await page.addInitScript(() => { window.hostAbilities = {}; });
  await page.setViewportSize({ width: 320, height: 844 });
  await connect(page, request, false, "Grok Bot", null, NO_WASM, true);
  if (!missing) await page.evaluate(() => { window.refuseLinks = true; });
  const tabs = [];
  page.context().on("page", tab => tabs.push(tab.url()));
  const frame = page.frameLocator("iframe");
  const help = address => "Nothing opened? Copy this address into your browser. " + address;

  await callTool(page, request, "cutout");
  const notice = frame.locator('main[data-panel="cutout"] .readout .note').first();
  const link = notice.getByRole("link", { name: "tooldrawer.app/cutout" });
  const sentence = "This chat blocks on-device processing. Open tooldrawer.app/cutout in your browser. " + help("https://tooldrawer.app/cutout");
  await link.click();
  await expect(notice).toHaveText(sentence);
  // A second press repeats the attempt, not the words.
  await link.click();
  await page.waitForTimeout(1200);
  await expect(notice).toHaveText(sentence);
  await expect(link).toBeVisible();
  const address = notice.getByText("https://tooldrawer.app/cutout", { exact: true });
  await address.click();
  expect(await address.evaluate(() => String(getSelection()))).toBe("https://tooldrawer.app/cutout");
  expect(await frame.locator("body").evaluate(body => body.scrollWidth - body.clientWidth)).toBeLessThanOrEqual(0);
  await test.info().attach("address.png", { body: await page.screenshot(), contentType: "image/png" });

  await callTool(page, request, "read_aloud", { text: "A private draft for the kite club.", voice: "af_heart" });
  const keep = frame.locator("#v-keep");
  await keep.getByRole("link").click();
  await expect(keep).toContainText(help("https://tooldrawer.app/voice"));
  await expect(keep).not.toContainText("kite");
  await frame.locator("#toolSwitch").click();
  const browse = frame.locator("#drawerBrowse");
  await browse.click();
  await expect(browse).toHaveText("https://tooldrawer.app/");
  await expect(browse).toHaveCSS("user-select", "all");
  expect(tabs).toEqual([]);
  expect(await page.evaluate(() => window.opened)).toEqual(missing ? [] :
    ["https://tooldrawer.app/cutout", "https://tooldrawer.app/cutout", "https://tooldrawer.app/voice", "https://tooldrawer.app/"]);
  expect(await page.evaluate(() => window.sent)).toEqual([]);
});

test("@mcp @connectors @restricted-copy a chat that runs the models keeps its download sizes and file promises", async ({ page, request }) => {
  await connect(page, request, false, "Claude");
  const frame = page.frameLocator("iframe");
  await callTool(page, request, "read_aloud", { text: "The red kite sailed over the dunes.", voice: "af_nova" });
  await expect(frame.locator("#v-wavBtn")).toBeVisible();
  await expect(frame.locator("#v-keep")).toHaveCount(0);
  await openVoiceLibrary(frame);
  const library = frame.locator('main[data-panel="home"]');
  await expect(library).toContainText("Text to Speech English voices, WAV");
  await expect(library).toContainText("First use downloads about 32–35 MB");
  await expect(library).not.toContainText("not in this chat");
  await callTool(page, request, "cutout");
  const panel = frame.locator('main[data-panel="cutout"]');
  await expect(panel).toContainText("First use downloads about 30 MB");
  await expect(panel.locator(".readout .note").first()).toHaveText("");
});

// Grok Bot cards cannot compile WebAssembly. Transcribe runs the same pinned
// Moonshine model in plain JavaScript: a blob worker on desktop, the card
// itself on iPhone. Real weights from the mirror; transcripts are checked.
const JFK = "And so, my fellow Americans, ask not what your country can do for you, ask what you can do for your country.";
async function openGrokTranscribe(page, request, iphone, allow) {
  const domains = "https://tooldrawer.app https://models.tooldrawer.app";
  const scripts = [], calls = [];
  // This host's policy disallows the local model-cache redirect.
  await page.context().route("https://models.tooldrawer.app/v1/*.bin*", route => route.continue());
  await page.context().route("https://tooldrawer.app/moonshine-local-*.js", async route => {
    scripts.push(route.request().resourceType());
    const response = await request.get(new URL(route.request().url()).pathname);
    expect(response.headers()["access-control-allow-origin"]).toBe("*");
    await route.fulfill({ response });
  });
  page.context().on("request", req => calls.push(req.url()));
  await connect(page, request, true, "Grok Bot", null, iphone
    ? `script-src 'unsafe-inline' ${domains}; connect-src ${domains}; worker-src 'none'; media-src data: blob:; frame-src 'none'`
    : `default-src 'none'; script-src 'self' 'unsafe-inline' ${domains}; style-src 'self' 'unsafe-inline' ${domains}; connect-src 'self' ${domains}; img-src 'self' data: ${domains}; font-src 'self' ${domains}; media-src 'self' data: blob: ${domains}; worker-src 'self' blob:; frame-src 'none'; object-src 'none'; base-uri 'self'`, true,
    undefined, undefined, allow);
  const result = await rpc(request, "tools/call", { name: "transcribe_audio", arguments: {} });
  await page.evaluate(params => document.querySelector("iframe").contentWindow.postMessage({
    jsonrpc: "2.0", method: "ui/notifications/tool-result", params,
  }, "*"), result);
  const panel = page.frameLocator("iframe").locator('main[data-panel="transcribe"]');
  await expect(panel).toBeVisible();
  expect(await panel.evaluate(() => { try { new WebAssembly.Module(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0)); return true; } catch { return false; } })).toBe(false);
  return { panel, scripts, calls };
}

test("@mcp @transcribe @connectors Grok Bot transcribes the sample and a chosen file in plain JavaScript", async ({ page, request }) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 1280, height: 844 });
  const { panel, scripts, calls } = await openGrokTranscribe(page, request, false);
  await panel.evaluate(main => {
    const label = main.querySelector("#tx-progLabel");
    window.labels = [];
    new MutationObserver(() => window.labels.push(label.textContent)).observe(label, { childList: true, characterData: true, subtree: true });
  });
  await panel.locator("#tx-sampleBtn").click();
  await expect(panel.locator("#tx-output")).toHaveText(JFK, { timeout: 240_000 });
  const progress = await panel.evaluate(() => window.labels);
  await expect(panel.locator("#tx-err")).toBeHidden();
  await expect(panel.locator("#tx-status")).toHaveText("Transcript ready");
  // A blob worker from this opaque card has no Web Crypto: native SRI, no byte counts.
  expect(progress, progress.join(" | ")).toContain("Downloading model…");
  // A blob worker on desktop: the pinned script is fetched, not inserted.
  expect(scripts).toEqual(["fetch"]);
  expect(calls.filter(url => /\.wasm|transformers|huggingface\.co|cdn\.jsdelivr/.test(url))).toEqual([]);
  expect(calls.filter(url => url.startsWith("https://models.tooldrawer.app/")).length).toBe(3);

  // Choose audio: a short street recording from the site's examples.
  await panel.locator("#tx-file").setInputFiles("public/examples/street.m4a");
  await expect(panel.locator("#tx-output")).toHaveText(/a red kite flew across the sky\. I could hear the ocean\./i, { timeout: 60_000 });
  await expect(panel.locator("#tx-err")).toBeHidden();
  expect(scripts).toEqual(["fetch"]);
  expect(await page.evaluate(() => window.sent)).toEqual([]);
});

// Whether the real card allows the microphone is not known here. Where it
// does, a take is transcribed in plain JavaScript; where the card's policy
// denies it, Record says so with a fixed code and Choose audio still works.
// Chrome's fake microphone cannot reach this opaque card, so the "microphone"
// plays the sample into the recorder. connect() serves the sample from
// public/examples, and Stop waits until the sample has played to its end.
test("@mcp @transcribe @connectors @mic Grok Bot records and transcribes in plain JavaScript", async ({ page, request }) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 1280, height: 844 });
  const { panel, scripts } = await openGrokTranscribe(page, request, false, "microphone *");
  await panel.evaluate(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      const context = new AudioContext();
      await context.resume();
      const response = await fetch("https://tooldrawer.app/examples/jfk.wav");
      const source = context.createBufferSource();
      source.buffer = await context.decodeAudioData(await response.arrayBuffer());
      const out = context.createMediaStreamDestination();
      source.connect(out);
      window.micEnded = false;
      source.onended = () => { window.micEnded = true; };
      source.start();
      return out.stream;
    };
  });
  const record = panel.locator("#tx-recBtn");
  await record.click();
  await expect(record).toHaveAccessibleName("Stop recording", { timeout: 15_000 });
  await expect.poll(() => panel.evaluate(() => window.micEnded), { timeout: 30_000 }).toBe(true);
  await record.click();
  await expect(panel.locator("#tx-output")).toHaveText(/my fellow Americans,? ask not what your country can do for you/i, { timeout: 120_000 });
  await expect(panel.locator("#tx-err")).toBeHidden();
  await expect(panel.locator("#tx-status")).toHaveText("Transcript ready");
  expect(scripts).toEqual(["fetch"]);
});

test("@mcp @transcribe @connectors @mic Grok Bot without microphone permission explains Record and keeps Choose audio", async ({ page, request, context }) => {
  await context.grantPermissions(["microphone"]);
  const { panel, scripts } = await openGrokTranscribe(page, request, false);
  await panel.locator("#tx-recBtn").click();
  await expect(panel.locator("#tx-err")).toHaveText("Microphone recording is unavailable in this host. Choose a file instead.");
  await expect(panel.locator("#tx-recBtn")).toHaveAccessibleName("Start recording");
  await expect(panel.locator("#tx-pickBtn")).toBeEnabled();
  await expect(panel.locator("#tx-sampleBtn")).toBeEnabled();
  expect(scripts).toEqual([]);
});

// On a physical iPhone, Grok Bot's card refuses getUserMedia without a prompt
// (NotAllowedError). Record then opens the phone's own capture screen, which
// needs no microphone permission in the card, and transcribes what it returns.
test("@mcp @transcribe @connectors @mic Grok Bot iPhone records through the phone's capture screen when the card blocks the microphone", async ({ page, request }) => {
  test.setTimeout(300_000);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "userAgent", { value: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X)" });
    Object.defineProperty(crypto, "subtle", { value: undefined });
  });
  const { panel } = await openGrokTranscribe(page, request, true, "microphone *");
  await panel.evaluate(() => {
    navigator.mediaDevices.getUserMedia = async () => { throw new DOMException("denied", "NotAllowedError"); };
  });
  expect(await panel.locator("#tx-capture").getAttribute("accept")).toBe("video/*");
  expect(await panel.locator("#tx-capture").getAttribute("capture")).toBe("user");
  const chooser = page.waitForEvent("filechooser");
  await panel.locator("#tx-recBtn").click();
  await expect(panel.locator("#tx-err")).toHaveText(/blocks the microphone, so Record uses your camera to capture sound/);
  await (await chooser).setFiles(fileURLToPath(new URL("../../public/examples/jfk.wav", import.meta.url)));
  await expect(panel.locator("#tx-output")).toHaveText(/my fellow Americans,? ask not what your country can do for you/i, { timeout: 240_000 });
  await expect(panel.getByText(/recording\.wav/)).toBeVisible();
  // Record asks once about the words nobody copied. Later taps go straight to the capture screen.
  const again = page.waitForEvent("filechooser");
  await panel.locator("#tx-recBtn").click();
  await page.frameLocator("iframe").getByRole("dialog", { name: "Record again" }).getByRole("button", { name: "Record again" }).click();
  await again;
});

test("@mcp @transcribe @connectors @mic Grok Bot Android uses audio capture and detaches stale capture on panel switch", async ({ page, request }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "userAgent", { value: "Mozilla/5.0 (Linux; Android 15; Pixel 9)" });
    Object.defineProperty(navigator, "platform", { value: "Linux armv8l" });
  });
  const { panel } = await openGrokTranscribe(page, request, false, "microphone *");
  const frame = page.frameLocator("iframe");
  await panel.evaluate(() => {
    navigator.mediaDevices.getUserMedia = async () => { throw new DOMException("denied", "NotAllowedError"); };
    window.oldCapture = document.querySelector("#tx-capture");
  });
  expect(await panel.locator("#tx-capture").getAttribute("accept")).toBe("audio/*");
  expect(await panel.locator("#tx-capture").getAttribute("capture")).toBe("user");
  const chooser = page.waitForEvent("filechooser");
  await panel.locator("#tx-recBtn").click();
  await chooser;
  await expect(panel.locator("#tx-err")).toHaveText("This chat blocks the microphone, so Record uses your phone's recorder.");
  // Switching tools detaches the previous capture input and replaces it with a fresh one.
  await frame.locator("#toolSwitch").click();
  await frame.locator('[data-tool="voice"]').click();
  await expect(frame.locator('main[data-panel="voice"]')).toBeVisible();
  await frame.locator("#toolSwitch").click();
  await frame.locator('[data-tool="transcribe"]').click();
  await expect(panel).toBeVisible();
  expect(await panel.evaluate(() => ({
    detached: !window.oldCapture.isConnected,
    cleared: window.oldCapture.onchange === null,
    replaced: document.querySelector("#tx-capture") !== window.oldCapture,
    accept: document.querySelector("#tx-capture")?.getAttribute("accept"),
  }))).toEqual({ detached: true, cleared: true, replaced: true, accept: "audio/*" });
  const again = page.waitForEvent("filechooser");
  await panel.locator("#tx-recBtn").click();
  await again;
});

test("@mcp @transcribe @connectors Grok Bot iPhone transcribes the sample inside the card without a worker", async ({ page, request }) => {
  test.setTimeout(300_000);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "userAgent", { value: "iPhone" });
    Object.defineProperty(crypto, "subtle", { value: undefined });
  });
  const { panel, scripts, calls } = await openGrokTranscribe(page, request, true);
  await panel.locator("#tx-sampleBtn").click();
  // The card stays responsive while the graph runs between yields.
  let longest = 0;
  const watch = panel.evaluate(() => new Promise(resolve => {
    let last = performance.now(), worst = 0;
    const tick = () => {
      const now = performance.now();
      worst = Math.max(worst, now - last);
      last = now;
      if (document.querySelector("#tx-output")?.textContent) resolve(worst);
      else setTimeout(tick, 10);
    };
    tick();
  }));
  await expect(panel.locator("#tx-output")).toHaveText(JFK, { timeout: 240_000 });
  longest = await watch;
  await expect(panel.locator("#tx-err")).toBeHidden();
  expect(scripts).toEqual(["script"]);
  expect(calls.filter(url => /\.wasm|transformers|huggingface\.co|cdn\.jsdelivr/.test(url))).toEqual([]);
  await test.info().attach("longest-main-thread-gap.txt", { body: Math.round(longest) + " ms" });
});

// The card runs the model itself here, so Cancel cannot end a worker: the load has to stop.
// This card shares the page's origin, so it has the browser's real storage, opened late.
test("@mcp @transcribe @connectors @telemetry Grok Bot iPhone cancelled while storage opens downloads nothing, and the next try works", async ({ page, request }) => {
  test.setTimeout(300_000);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "userAgent", { value: "iPhone" });
    if (self === top) {
      const srcdoc = Object.getOwnPropertyDescriptor(self.HTMLIFrameElement.prototype, "srcdoc");
      Object.defineProperty(self.HTMLIFrameElement.prototype, "srcdoc", { ...srcdoc, set(html) {
        this.setAttribute("sandbox", "allow-scripts allow-same-origin");
        srcdoc.set.call(this, html);
      } });
      return;
    }
    // Another frame here is sandboxed without storage. Only the card has any.
    try { void caches; } catch { return; }
    const open = caches.open.bind(caches), { match } = Cache.prototype;
    window.storage = { opening: 0, opened: 0, reads: 0 };
    const samples = new WeakSet();
    const gate = new Promise(resolve => { window.openStorage = resolve; });
    Object.defineProperty(caches, "open", { configurable: true, value: async name => {
      // The sample recording has a store of its own. This counts the model's.
      if (name === "tooldrawer-sample-v1") {
        const cache = await open(name);
        samples.add(cache);
        return cache;
      }
      window.storage.opening++;
      await gate;
      const cache = await open(name);
      window.storage.opened++;
      return cache;
    } });
    Cache.prototype.match = function (...args) { if (!samples.has(this)) window.storage.reads++; return match.apply(this, args); };
  });
  const { panel, calls } = await openGrokTranscribe(page, request, true);
  const events = await capture(page);
  const models = () => calls.filter(url => url.startsWith("https://models.tooldrawer.app/"));
  const storage = () => panel.evaluate(() => ({ ...window.storage }));
  await panel.locator("#tx-sampleBtn").click();
  await expect.poll(async () => (await storage()).opening, { timeout: 30_000 }).toBe(3);
  await panel.locator("#tx-cancel").click();
  await panel.evaluate(() => window.openStorage());
  await expect.poll(async () => (await storage()).opened).toBe(3);
  await page.waitForTimeout(1000);
  expect(await storage(), "nothing is read after Cancel").toEqual({ opening: 3, opened: 3, reads: 0 });
  expect(models(), "nothing is downloaded after Cancel").toEqual([]);
  await expect(panel.locator("#tx-err")).toBeHidden();
  expect(events.filter(e => e.err_code || e.action === "cache_miss" || e.action === "model_cache")).toEqual([]);

  await panel.locator("#tx-sampleBtn").click();
  await expect(panel.locator("#tx-output")).toHaveText(JFK, { timeout: 240_000 });
  await expect(panel.locator("#tx-err")).toBeHidden();
  expect(models()).toHaveLength(3);
  expect(new Set(models()).size, "each file once").toBe(3);
  expect(events.filter(e => e.err_code || e.action === "model_cache")).toEqual([]);
});

// Hold the built-in sample so a chat transcription stays in progress.
async function openHeldTranscribe(page, request, host) {
  await connect(page, request, true, host);
  let release;
  const held = new Promise(resolve => release = resolve);
  await page.route("https://tooldrawer.app/examples/jfk.wav", async route => {
    await held;
    await localMedia(route, { examples: true })?.catch(() => {});
  });
  const result = await rpc(request, "tools/call", { name: "transcribe_audio", arguments: {} });
  await page.evaluate(params => document.querySelector("iframe").contentWindow.postMessage({
    jsonrpc: "2.0", method: "ui/notifications/tool-result", params,
  }, "*"), result);
  const panel = page.frameLocator("iframe").locator('main[data-panel="transcribe"]');
  await expect(panel).toBeVisible();
  return { panel, release };
}

test("@mcp @transcribe a file dropped during a chat transcription leaves no stale notice on the result", async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { panel, release } = await openHeldTranscribe(page, request, "ChatGPT");
  await panel.locator("#tx-sampleBtn").click();
  await expect(panel.locator("#tx-progLabel")).toHaveText("Fetching sample…");
  await panel.locator("#tx-drop").evaluate(drop => {
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array(64)], "second-memo.wav", { type: "audio/wav" }));
    drop.dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }));
  });
  const error = panel.locator("#tx-err");
  await expect(error).toHaveText("Finish the current recording or transcription first.");
  release();
  await expect(panel.locator("#tx-output")).toContainText(/my fellow americans\b.*your country/is, { timeout: 120_000 });
  await expect(error).toBeHidden();
  await expect(panel.locator("#tx-status")).toHaveText("Transcript ready");
});

test("@mcp @transcribe a short card shows the replacement error beside Choose audio and keeps the old transcript", async ({ page, request }) => {
  await page.setViewportSize({ width: 320, height: 420 });
  await connect(page, request, true, "ChatGPT");
  await callTool(page, request, "transcribe_audio");
  const panel = page.frameLocator("iframe").locator('main[data-panel="transcribe"]');
  const pick = panel.locator("#tx-pickBtn"), output = panel.locator("#tx-output"), error = panel.locator("#tx-err");
  await panel.locator("#tx-sampleBtn").click();
  await expect(output).toContainText(/your country/i, { timeout: 120_000 });
  const first = await output.innerText();
  const choose = async file => {
    const picker = page.waitForEvent("filechooser");
    await pick.click();
    await (await picker).setFiles(file);
  };
  await choose({ name: "broken.wav", mimeType: "audio/wav", buffer: Buffer.from("broken") });
  await expect(error).toContainText("Your previous transcript is still here.");
  await expect(output).toHaveText(first);
  await expect(error).toBeInViewport({ ratio: 1 });
  await expect(pick).toBeInViewport({ ratio: 1 });
  await choose("public/examples/story.mp4");
  await expect(output).toContainText(/red kite.*ocean/is, { timeout: 120_000 });
  await expect(error).toBeHidden();
  expect(await page.evaluate(() => [window.sent, window.saves])).toEqual([[], []]);
});

test("@mcp @transcribe @keyboard Cancel in the chat panel keeps keyboard focus for the next take", async ({ page, request, context }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await context.grantPermissions(["microphone"]);
  const { panel } = await openHeldTranscribe(page, request, "Claude");
  const record = panel.locator("#tx-recBtn"), cancel = panel.locator("#tx-cancel");
  await panel.locator("#tx-sampleBtn").focus();
  await page.keyboard.press("Enter");
  await expect(panel.locator("#tx-progLabel")).toHaveText("Fetching sample…");
  await cancel.focus();
  await page.keyboard.press("Enter");
  await expect(panel.locator("#tx-status")).toHaveText("Cancelled");
  await expect(record).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(record).toHaveAccessibleName("Stop recording");
  await cancel.focus();
  await page.keyboard.press("Enter");
  await expect(record).toHaveAccessibleName("Start recording");
  await expect(record).toBeFocused();
});

test("@mcp @transcribe @keyboard Grok Bot arrow keys move the chat panel recording by five seconds", async ({ page, request }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  const { panel, release } = await openHeldTranscribe(page, request, "Grok Bot");
  release();
  await panel.locator("#tx-sampleBtn").click();
  await expect(panel.locator("#tx-output")).toContainText(/my fellow americans/i, { timeout: 120_000 });
  const seek = panel.getByRole("slider", { name: "Recording position" });
  const audio = panel.locator("#tx-original");
  await seek.focus();
  await page.keyboard.press("ArrowRight");
  await expect(seek).toHaveAttribute("aria-valuetext", "0:05 of 0:11");
  await expect.poll(() => audio.evaluate(a => a.currentTime)).toBeCloseTo(5, 1);
  await expect(panel.locator("#tx-listen > span")).toHaveText("0:06");
  await page.keyboard.press("ArrowLeft");
  await expect(seek).toHaveAttribute("aria-valuetext", "0:00 of 0:11");
  await expect.poll(() => audio.evaluate(a => a.currentTime)).toBe(0);
});

// A card keeps Record beside a finished transcript, so its replay can start again while the browser asks for the microphone.
test("@mcp @transcribe @mic a replay started during the chat's microphone prompt stops before recording, and Cancel keeps the transcript", async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { panel, release } = await openHeldTranscribe(page, request, "Claude");
  release();
  await panel.locator("#tx-sampleBtn").click();
  const output = panel.locator("#tx-output"), record = panel.locator("#tx-recBtn"), play = panel.locator("#tx-play");
  await expect(output).toContainText(/my fellow americans\b.*your country/is, { timeout: 120_000 });
  const words = await output.innerText();
  await panel.evaluate(() => {
    navigator.mediaDevices.getUserMedia = () => new Promise(resolve => {
      window.grant = () => {
        window.source = new AudioContext().createMediaStreamDestination();
        resolve(window.source.stream);
      };
    });
  });
  const track = () => panel.evaluate(() => window.source.stream.getTracks()[0].readyState);
  // The slider follows both ways a card can play: its audio element and Web Audio.
  const position = () => panel.locator("#tx-listen input").evaluate(el => el.valueAsNumber);
  await record.click();
  await expect(panel.locator("#tx-progLabel")).toContainText("Waiting for microphone");
  await play.click();
  await expect(play).toHaveAttribute("aria-label", "Pause recording");
  await expect.poll(position).toBeGreaterThan(.1);
  await panel.evaluate(() => window.grant());
  await expect(record).toHaveAccessibleName("Stop recording");
  await expect(play).toHaveAttribute("aria-label", "Play recording");
  const stopped = await position();
  await page.waitForTimeout(500);
  expect(await position()).toBe(stopped);
  expect(await track()).toBe("live");
  await panel.locator("#tx-cancel").click();
  await expect(record).toHaveAccessibleName("Start recording");
  expect(await track()).toBe("ended");
  await expect(output).toBeVisible();
  expect(await output.innerText()).toBe(words);
  await play.click();
  await expect.poll(position).toBeGreaterThan(stopped);
  await panel.evaluate(() => window.source.context.close());
});

// Each press of Record gets a prompt the test answers later, in any order. A take holds the synthetic
// speech named for its prompt, so words from the wrong one show up in the transcript.
async function holdMicrophone(panel, takes) {
  await panel.evaluate(async (_panel, takes) => {
    const speech = await Promise.all(takes.map(async path => (await fetch("https://tooldrawer.app/examples/" + path)).blob()));
    window.prompts = [];
    window.recorders = [];
    navigator.mediaDevices.getUserMedia = () => new Promise((resolve, reject) => {
      const n = window.prompts.length;
      window.prompts.push({
        track: null,
        grant() {
          const { stream } = new AudioContext().createMediaStreamDestination();
          stream.take = n;
          this.track = stream.getTracks()[0];
          resolve(stream);
        },
        deny() { reject(new DOMException("Permission denied", "NotAllowedError")); },
      });
    });
    window.MediaRecorder = class {
      constructor(stream) { this.take = stream.take; this.state = "inactive"; }
      start() { this.state = "recording"; window.recorders.push(this.take); }
      stop() {
        this.state = "inactive";
        queueMicrotask(() => { this.ondataavailable({ data: speech[this.take] }); this.onstop(); });
      }
    };
  }, takes);
  return {
    answer: (n, how) => panel.evaluate((_panel, [n, how]) => window.prompts[n][how](), [n, how]),
    prompts: () => panel.evaluate(() => window.prompts.length),
    recorders: () => panel.evaluate(() => window.recorders),
    tracks: () => panel.evaluate(() => window.prompts.map(p => p.track?.readyState ?? null)),
  };
}
async function savedText(page, panel, n) {
  await panel.locator("#tx-txtBtn").click();
  await page.frameLocator("iframe").getByRole("dialog", { name: "Save file" }).getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.saves.length)).toBe(n);
  const { text, blob } = await page.evaluate(() => window.saves.at(-1));
  return text ?? Buffer.from(blob, "base64").toString();
}

test("@mcp @transcribe @mic a late yes to a cancelled chat microphone prompt never records, and only the new take is saved", async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { panel, release } = await openHeldTranscribe(page, request, "Claude");
  release();
  const mic = await holdMicrophone(panel, ["jfk.wav", "speech/v1/af_heart-draft.mp3"]);
  const record = panel.locator("#tx-recBtn"), cancel = panel.locator("#tx-cancel"), waiting = panel.locator("#tx-progLabel");
  await record.click();
  await expect(waiting).toContainText("Waiting for microphone");
  // One prompt at a time: Record rests until the chat answers, even for a press that reaches it.
  await expect(record).toBeDisabled();
  await record.dispatchEvent("click");
  expect(await mic.prompts()).toBe(1);
  await cancel.click();
  await expect(record).toBeEnabled();
  await record.click();
  await expect(waiting).toContainText("Waiting for microphone");
  expect(await mic.prompts()).toBe(2);
  // The first prompt is answered now. Its microphone goes off, and the panel still waits for the second.
  await mic.answer(0, "grant");
  await expect.poll(mic.tracks).toEqual(["ended", null]);
  expect(await mic.recorders()).toEqual([]);
  await expect(record).toHaveAccessibleName("Start recording");
  await expect(waiting).toContainText("Waiting for microphone");
  await mic.answer(1, "grant");
  await expect(record).toHaveAccessibleName("Stop recording");
  expect(await mic.tracks()).toEqual(["ended", "live"]);
  await record.click();
  const output = panel.locator("#tx-output");
  await expect(output).toContainText(/Friday/i, { timeout: 120_000 });
  expect(await mic.recorders()).toEqual([1]);
  expect(await mic.tracks()).toEqual(["ended", "ended"]);
  const words = (await output.innerText()).replace(/\s+/g, " ").trim(), text = await savedText(page, panel, 1);
  expect(text).toMatch(/Friday/i);
  expect(text).not.toMatch(/country/i);
  expect(words).toContain(text.replace(/\s+/g, " ").trim().slice(0, 40));
  await expect(panel.locator("#tx-err")).toBeHidden();
  await expect(panel.locator("#tx-recovery")).toBeHidden();
});

test("@mcp @transcribe @mic a late no in chat leaves the new prompt alone, and a real no keeps the last transcript", async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { panel, release } = await openHeldTranscribe(page, request, "Claude");
  release();
  const mic = await holdMicrophone(panel, ["speech/v1/af_heart-draft.mp3", "jfk.wav", "jfk.wav", "jfk.wav"]);
  const app = page.frameLocator("iframe"), error = panel.locator("#tx-err"), output = panel.locator("#tx-output");
  const record = panel.locator("#tx-recBtn"), cancel = panel.locator("#tx-cancel"), waiting = panel.locator("#tx-progLabel");
  await record.click();
  await mic.answer(0, "grant");
  await expect(record).toHaveAccessibleName("Stop recording");
  await record.click();
  await expect(output).toContainText(/Friday/i, { timeout: 120_000 });
  const words = await output.innerText(), text = await savedText(page, panel, 1);
  expect(text).toMatch(/Friday/i);
  // The words are saved, so recording again needs no question.
  await record.click();
  await expect(waiting).toContainText("Waiting for microphone");
  await cancel.click();
  await record.click();
  await expect(waiting).toContainText("Waiting for microphone");
  expect(await mic.prompts()).toBe(3);
  await mic.answer(1, "deny");
  await page.waitForTimeout(300);
  await expect(error).toBeHidden();
  await expect(waiting).toContainText("Waiting for microphone");
  await expect(record).toBeDisabled();
  await mic.answer(2, "deny");
  await expect(error).toHaveText("Microphone access blocked. Allow it in your app or browser, or choose a file.");
  await expect(record).toHaveAccessibleName("Start recording");
  await expect(record).toBeEnabled();
  await expect(panel.locator("#tx-pickBtn")).toBeEnabled();
  expect(await mic.recorders()).toEqual([0]);
  // Nothing was recorded, so the transcript, its recording and the saved file are the first take's.
  expect(await output.innerText()).toBe(words);
  await expect(panel.locator("#tx-recovery")).toBeHidden();
  expect(await savedText(page, panel, 2)).toBe(text);
  // Allowing it afterwards works at the next press, and the message goes.
  await record.click();
  await expect(error).toBeHidden();
  await mic.answer(3, "grant");
  await expect(record).toHaveAccessibleName("Stop recording");
  expect(await mic.recorders()).toEqual([0, 3]);
  await record.click();
  await expect(output).toContainText(/country/i, { timeout: 120_000 });
  await expect(output).not.toContainText(/Friday/i);
  expect(await savedText(page, panel, 3)).toMatch(/country/i);
  await expect(app.getByRole("dialog")).toHaveCount(0);
});

test("@mcp @transcribe @mic stopping a chat transcription keeps the recording for Transcribe again", async ({ page, request, context }) => {
  await context.grantPermissions(["microphone"]);
  const { panel, release: releaseSample } = await openHeldTranscribe(page, request, "ChatGPT");
  releaseSample();
  let release;
  const held = new Promise(resolve => release = resolve);
  await page.route(/^https:\/\/(models\.tooldrawer\.app|huggingface\.co)\//, async route => {
    await held;
    await route.fallback().catch(() => {});
  });
  // The microphone take is the built-in speech sample, served from public/examples.
  await panel.evaluate(async () => {
    const take = await (await fetch("https://tooldrawer.app/examples/jfk.wav")).blob();
    window.MediaRecorder = class {
      start() { this.state = "recording"; }
      stop() {
        this.state = "inactive";
        queueMicrotask(() => { this.ondataavailable({ data: take }); this.onstop(); });
      }
    };
  });
  const app = page.frameLocator("iframe");
  const record = panel.locator("#tx-recBtn"), recovery = panel.locator("#tx-recovery");
  const loading = () => expect(panel.locator("#tx-progLabel")).toHaveText(/Downloading model|Preparing model/, { timeout: 30_000 });
  await record.click();
  await expect(record).toHaveAccessibleName("Stop recording");
  await record.click();
  await loading();
  // A tool switch in the panel stops the work but not the take.
  await app.locator("#toolSwitch").click();
  await app.locator('button.dr-item[data-tool="voice"]').click();
  await app.locator("#toolSwitch").click();
  await app.locator('button.dr-item[data-tool="transcribe"]').click();
  await expect(recovery).toBeVisible();
  await expect(recovery).toContainText("Recording kept in this tab");
  await panel.getByRole("button", { name: "Transcribe again" }).click();
  await loading();
  await panel.locator("#tx-cancel").click();
  await expect(recovery).toBeVisible();
  release();
  await panel.getByRole("button", { name: "Transcribe again" }).click();
  await expect(panel.locator("#tx-output")).toContainText(/my fellow americans\b.*your country/is, { timeout: 120_000 });
  await expect(recovery).toBeHidden();
  expect(await page.evaluate(() => window.sent)).toEqual([]);
});

test("@mcp @visual @connectors WebAssembly blocked by chat offers each browser tool before opening files", async ({ page, request }) => {
  await connect(page, request, false, "Restricted", null, "script-src 'unsafe-inline' blob: https:");
  const frame = page.frameLocator("iframe");
  await frame.locator("body").evaluate(() => {
    window.picks = 0;
    document.addEventListener("click", e => {
      if (e.target.type === "file") { e.preventDefault(); window.picks++; }
    }, true);
  });
  for (const name of ["cutout", "upscale"]) {
    const result = await rpc(request, "tools/call", { name, arguments: {} });
    await page.evaluate(params => document.querySelector("iframe").contentWindow.postMessage({
      jsonrpc: "2.0", method: "ui/notifications/tool-result", params,
    }, "*"), result);
    const panel = frame.getByRole("main");
    await expect(panel).toHaveAttribute("data-panel", name);
    for (const selector of [".pick", ".example"]) {
      await panel.locator(selector).click();
      await expect(panel.locator(".readout a")).toHaveAttribute("href", "https://tooldrawer.app/" + name);
    }
  }
  expect(await frame.locator("body").evaluate(() => window.picks)).toBe(0);
  expect(await page.evaluate(() => window.sent)).toEqual([]);
});

// A dark device reaches the panel by itself, whether or not the host sends a theme.
test("@mcp @visual every chat panel keeps the neutral dark colors on a dark device", async ({ page, request }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await connect(page, request);
  const frame = page.frameLocator("iframe");
  for (const [name, id, , , args = {}] of calls) {
    const result = await rpc(request, "tools/call", { name, arguments: args });
    await page.evaluate(params => document.querySelector("iframe").contentWindow.postMessage({
      jsonrpc: "2.0", method: "ui/notifications/tool-result", params,
    }, "*"), result);
    await expect(frame.getByRole("main")).toHaveAttribute("data-panel", id);
    await expect(frame.locator("#app"), name).toHaveCSS("background-color", "rgb(5, 5, 6)");
  }
});

async function restrictedVoice(page, request, frames, opaque = false, host = "Restricted") {
  // The engine's real CSP forbids the QA cache's loopback redirect.
  // Keep that policy intact and exercise the real verified model host.
  if (process.env.QA_MODEL_CACHE === "1") {
    await page.route("https://models.tooldrawer.app/v1/**", route => route.continue());
  }
  const text = "The red kite sailed over the dunes.";
  await connect(page, request, frames, host, null,
    opaque ? "default-src 'none'; script-src 'unsafe-inline' https://tooldrawer.app; style-src 'unsafe-inline' https://tooldrawer.app; img-src data: blob: https://tooldrawer.app; font-src data:; media-src data: blob: https://tooldrawer.app; connect-src https://tooldrawer.app; frame-src blob: https://tooldrawer.app; object-src 'none'; base-uri 'none'; form-action 'none'" :
      "script-src 'unsafe-inline' blob: https:; frame-src " + (frames ? "https://tooldrawer.app" : "'none'") +
      (host === "ChatGPT" ? "; media-src 'self' https://tooldrawer.app" : ""), opaque);
  await page.route("https://tooldrawer.app/voice-engine*", async route => {
    const url = new URL(route.request().url());
    expect(url.search).toBe("");
    const response = await request.get(url.pathname);
    expect(response.status()).toBe(200);
    await route.fulfill({ response });
  });
  const result = await rpc(request, "tools/call", { name: "read_aloud", arguments: { text, voice: "af_nova" } });
  await page.evaluate(params => document.querySelector("iframe").contentWindow.postMessage({
    jsonrpc: "2.0", method: "ui/notifications/tool-result", params,
  }, "*"), result);
  const frame = page.frameLocator("iframe");
  await expect(frame.locator("#v-reader")).toHaveText(text);
  await expect(frame.locator("#v-voiceMeta")).toContainText("Nova");
  await expect(frame.locator("iframe")).toHaveCount(0);
  await expect(frame.locator("#v-waveBox")).toBeHidden();
  return frame;
}

test("@voice @mcp @connectors ChatGPT reports blocked playback and recovers on the same recording", async ({ page, request }) => {
  await connect(page, request, false, "ChatGPT", null, "media-src 'self' https://tooldrawer.app");
  const frame = page.frameLocator("iframe");
  const events = await capture(page);
  await openVoiceLibrary(frame);
  await frame.getByText("Device & privacy").click();
  await frame.getByRole("checkbox", { name: /Share tool use/ }).check();
  await frame.getByRole("button", { name: /Make a voiceover from a script/ }).click();
  await frame.locator("#v-reader").click();
  await frame.locator("#v-examples").click();
  await frame.locator('[data-sample="story"]').click();
  const play = frame.locator("#v-playBtn");
  await play.evaluate(() => {
    window.savedContext = window.AudioContext;
    window.AudioContext = undefined;
  });
  await play.click();
  const playback = () => events.filter(e => e.event === "playback");
  await expect.poll(() => playback().map(e => e.action)).toEqual(["blocked"]);
  expect(playback()[0]).toMatchObject({ tool: "voice", player: "web_audio", client: "openai" });
  await expect(frame.locator("#v-wave")).toHaveAttribute("aria-valuenow", "0");
  await play.evaluate(() => { window.AudioContext = window.savedContext; });
  await play.click();
  await expect.poll(() => playback().map(e => e.action)).toEqual(["blocked", "started"]);
  expect(playback()[1].run).toBe(playback()[0].run);
  expect(events.filter(e => e.event === "run_started")).toHaveLength(1);
  expect(events.every(validEvent)).toBe(true);
});

test("@voice @mcp @connectors ChatGPT plays Nova without blob or data media URLs", async ({ page, request }) => {
  const frame = await restrictedVoice(page, request, true, false, "ChatGPT");
  const events = await capture(page);
  await openVoiceLibrary(frame);
  await frame.getByText("Device & privacy").click();
  expect(events).toEqual([]);
  await frame.getByRole("checkbox", { name: /Share tool use/ }).check();
  await frame.getByRole("button", { name: /Make a voiceover from a script/ }).click();
  const play = frame.locator("#v-playBtn");
  const position = async () => Number(await frame.locator("#v-wave").getAttribute("aria-valuenow"));
  await play.evaluate(() => {
    window.mediaViolations = [];
    // Capture the actual buffer scheduled on the browser's audio graph, excluding UI sounds.
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      if (this.buffer.duration > 1) window.speech = this.buffer, window.parts?.push(this.buffer);
      return start.apply(this, args);
    };
    document.addEventListener("securitypolicyviolation", e => {
      if (e.effectiveDirective === "media-src") window.mediaViolations.push(e.blockedURI.split(":")[0]);
    });
  });
  await play.click();
  await expect(frame.locator("#v-waveBox")).toBeVisible({ timeout: 120_000 });
  expect(await play.evaluate(() => window.mediaViolations)).toEqual([]);
  // The take lasts under three seconds. Pause from inside the card once the
  // playhead moves, so a slow test runner cannot let the take end first.
  await play.evaluate(button => new Promise((resolve, reject) => {
    const wave = document.querySelector("#v-wave");
    const give = setTimeout(() => reject(Error("Playback never moved")), 10_000);
    const tick = () => {
      if (Number(wave.getAttribute("aria-valuenow")) <= .1) return requestAnimationFrame(tick);
      clearTimeout(give);
      button.click();
      resolve();
    };
    tick();
  }));
  await expect(play).toHaveAccessibleName("Play");
  const paused = await position();
  expect(paused).toBeLessThan(Number(await frame.locator("#v-wave").getAttribute("aria-valuemax")) - .2);
  await play.click();
  await expect.poll(position).toBeGreaterThan(paused + .1);
  await expect(play).toHaveAccessibleName("Play");
  await play.click();
  await expect(play).toHaveAccessibleName("Pause");
  await expect.poll(position).toBeLessThan(paused + .5);
  await expect.poll(() => events.some(e => e.action === "replayed")).toBe(true);
  await frame.locator("#v-speed").click();
  await expect.poll(() => events.some(e => e.action === "speed" && e.rate_pct === 125)).toBe(true);
  // Verify time stretching separately, then compare unmodified PCM against WAV at 1x.
  expect(await play.evaluate(() => window.speech.duration)).toBeCloseTo(
    Number(await frame.locator("#v-wave").getAttribute("aria-valuemax")) / 1.25, 0);
  for (let i = 0; i < 3; i++) await frame.locator("#v-speed").click();
  await expect(frame.locator("#v-speed")).toHaveAccessibleName("Playback speed: 1×");
  await frame.locator("#v-reader").click();
  await frame.locator("#v-editor").fill("The red kite sailed over the dunes. It landed beside a blue bicycle.");
  await play.evaluate(() => { window.parts = []; });
  await play.click();
  await expect(play).toHaveAccessibleName("Pause", { timeout: 30_000 });
  await expect.poll(position).toBeGreaterThan(.1);
  const wave = frame.locator("#v-wave");
  await wave.click({ position: { x: (await wave.boundingBox()).width * .6, y: 15 } });
  await expect.poll(position).toBeGreaterThan(1);
  await expect.poll(() => events.some(e => e.action === "seek")).toBe(true);
  await frame.locator("#v-wavBtn").click();
  await frame.getByRole("dialog", { name: "Save file" }).getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.saves.length)).toBe(1);
  const file = await page.evaluate(() => window.saves[0]);
  expect(file.uri).toMatch(/-nova\.wav$/);
  const bytes = Buffer.from(file.blob, "base64");
  expect(wav(bytes)).toBeGreaterThan(3);
  const scheduled = await play.evaluate(async () => {
    // Speech is scheduled by sentence, and a seek schedules some of it again.
    // Each different piece once, joined in order, must be the whole WAV.
    const digest = async data => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", data)));
    const pieces = new Map();
    for (const part of window.parts) {
      const samples = Int16Array.from(part.getChannelData(0), x => x * 32768), key = String(await digest(samples));
      if (!pieces.has(key)) pieces.set(key, samples);
    }
    return { hash: await digest(await new Blob([...pieces.values()]).arrayBuffer()), rate: window.speech.sampleRate };
  });
  expect(scheduled.rate).toBe(bytes.readUInt32LE(24));
  expect(scheduled.hash).toEqual([...createHash("sha256").update(bytes.subarray(44)).digest()]);
  await test.info().attach("ChatGPT-Nova.wav", { body: bytes, contentType: "audio/wav" });
  expect(await play.evaluate(() => window.mediaViolations)).toEqual([]);
  await expect.poll(() => events.some(e => e.action === "host_confirmed")).toBe(true);
  const ready = events.filter(e => e.event === "run_finished" && e.action === "ready");
  expect(ready).toHaveLength(2);
  expect(ready[1]).toMatchObject({ edited: true, reused: 1 });
  const controls = events.filter(e => e.event === "playback");
  expect(controls.filter(e => e.action === "started")).toHaveLength(2);
  for (const action of ["paused", "resumed", "ended", "replayed", "speed"]) {
    expect(controls).toContainEqual(expect.objectContaining({action, run:ready[0].run}));
  }
  expect(controls).toContainEqual(expect.objectContaining({action:"seek", run:ready[1].run}));
  for (const { run } of ready) {
    expect(events).toContainEqual(expect.objectContaining({
      run, tool: "voice", client: "openai", event: "playback", action: "started", player: "web_audio",
    }));
  }
  expect(events.some(e => e.action === "blocked")).toBe(false);
  expect(events.every(validEvent)).toBe(true);
  // A denied clipboard action on a new draft must not refer to the previous result.
  await frame.locator("#v-reader").click();
  const editor = frame.locator("#v-editor");
  await editor.fill("A different bicycle.");
  await editor.evaluate(() => {
    navigator.clipboard.writeText = async () => { throw Error("denied"); };
    document.execCommand = () => false;
  });
  await frame.locator("#v-copyBtn").click();
  await expect(frame.locator("#v-err")).toContainText("selected text");
  expect(await editor.evaluate(el => el.value.slice(el.selectionStart,el.selectionEnd))).toBe("A different bicycle.");
  await expect.poll(() => events.some(e => e.action === "copy_failed")).toBe(true);
  expect(events.find(e => e.action === "copy_failed").run).toBeUndefined();
  expect(events.every(validEvent)).toBe(true);
  expect(JSON.stringify(events)).not.toMatch(/bicycle|kite|dunes/i);
});

for (const [opaque, host] of [[true, "Restricted"], [false, "Restricted"], [false, "Claude"]]) test(
  (host === "Claude" ? "@connectors simulated Claude " : "") + "@voice @mcp restricted Voice uses the declared ToolDrawer frame for real speech and WAV " +
  (opaque ? "in the T3 opaque sandbox" : "with an origin"), async ({ page, request }) => {
  const frame = await restrictedVoice(page, request, true, opaque, host);
  if (opaque) expect(await frame.locator("body").evaluate(() => self.origin)).toBe("null");
  const play = frame.locator("#v-playBtn");
  await play.click();
  await expect.poll(() => play.evaluate(() => {
    if (!document.querySelector("#v-alternate").hidden) throw Error("Voice frame failed");
    // Sandboxed frames may not receive Playwright's Audio wrapper. The
    // slider follows HTMLAudioElement.currentTime only on a completed take.
    return document.querySelector("#v-stageLabel").textContent === "Follow along" &&
      Number(document.querySelector("#v-wave").getAttribute("aria-valuenow")) > 0.05;
  }), { timeout: 120_000 }).toBe(true);
  await expect(frame.locator("iframe")).toHaveCount(1);
  await expect(frame.locator("#v-waveBox")).toBeVisible();
  await frame.locator("#v-wavBtn").click();
  expect(await page.evaluate(() => window.saves)).toHaveLength(0);
  await frame.getByRole("dialog", { name: "Save file" }).getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.saves.length)).toBe(1);
  const file = await page.evaluate(() => window.saves[0]);
  expect(file.uri).toMatch(/-nova\.wav$/);
  const bytes = Buffer.from(file.blob, "base64");
  expect(wav(bytes)).toBeGreaterThan(1);
  await test.info().attach("Nova-red-kite.wav", { body: bytes, contentType: "audio/wav" });
  expect(await page.evaluate(() => window.sent)).toEqual([]);
});

for (const article of [false, true]) test("@voice @mcp @connectors Grok Bot plays real Michael " +
  (article ? "through a short article in one tap" : "in a scripts-only card without a child frame"), async ({ page, request }) => {
  test.setTimeout(300_000);
  const text = article ? [
    "The river is open again. For years, the old mill blocked the way upstream.",
    "Last spring, workers removed the last concrete wall. The first fish returned in June.",
    "This week, a school group counted more than a hundred fish in one morning. The children plan to return next year.",
  ].join("\n\n") : "The red kite sailed over the dunes.";
  const calls = [];
  const domains = "https://tooldrawer.app https://models.tooldrawer.app https://cdn.jsdelivr.net https://fastly.jsdelivr.net";
  // This host disallows the local model-cache redirect. Keep its policy intact
  // and fetch these weights from the permitted origin even in cached QA runs.
  await page.context().route("https://models.tooldrawer.app/v1/*.bin*", route => route.continue());
  await page.context().route("https://tooldrawer.app/kokoro-local-*.js", async route => {
    const url = new URL(route.request().url());
    expect(url.search).toBe("");
    const response = await request.get(url.pathname);
    expect(response.headers()["access-control-allow-origin"]).toBe("*");
    await route.fulfill({ response });
  });
  page.context().on("request", req => calls.push(req.url()));
  await connect(page, request, true, "Grok Bot", null,
    `default-src 'none'; script-src 'self' 'unsafe-inline' ${domains}; style-src 'self' 'unsafe-inline' ${domains}; connect-src 'self' ${domains}; img-src 'self' data: ${domains}; font-src 'self' ${domains}; media-src 'self' data: ${domains}; worker-src 'self' blob:; frame-src 'none'; object-src 'none'; base-uri 'self'`, true);
  const result = await rpc(request, "tools/call", { name: "read_aloud", arguments: { text, voice: "am_michael" } });
  await page.evaluate(params => document.querySelector("iframe").contentWindow.postMessage({
    jsonrpc: "2.0", method: "ui/notifications/tool-result", params,
  }, "*"), result);
  const frame = page.frameLocator("iframe");
  await expect(frame.locator("#v-reader")).toHaveText(text);
  await expect(frame.locator("#v-voiceMeta")).toContainText("Michael");
  await expect(frame.locator("#v-wavBtn")).toBeHidden();
  await frame.locator("body").evaluate(() => {
    const read = FileReader.prototype.readAsDataURL;
    FileReader.prototype.readAsDataURL = function(blob) {
      if (blob.type === "audio/wav") this.addEventListener("load", () => { window.articleAudio = this.result; });
      return read.call(this, blob);
    };
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function() {
      if (this.src.startsWith("data:audio/wav") && this.src.length > 1000) window.take = this;
      return play.call(this);
    };
  });
  await frame.locator("#v-playBtn").click();
  await expect.poll(() => frame.locator("body").evaluate(() => {
    const error = document.querySelector("#v-err").textContent;
    if (error || !document.querySelector("#v-alternate").hidden) throw Error(error || "Unexpected alternate player");
    return Number(document.querySelector("#v-wave").getAttribute("aria-valuenow"));
  }), { timeout: 220_000 }).toBeGreaterThan(0.05);
  await expect(frame.locator("#v-waveBox")).toBeVisible({timeout: 120_000});
  const uri = await frame.locator("body").evaluate(() => window.articleAudio || window.take?.src);
  const bytes = Buffer.from(uri.split(",")[1], "base64");
  const duration = wav(bytes);
  expect(duration).toBeGreaterThan(article ? 12 : 1);
  await test.info().attach(article ? "Michael-article.wav" : "Michael-red-kite.wav", { body: bytes, contentType: "audio/wav" });
  if (article) await expect.poll(async () => Number(await frame.locator("#v-wave").getAttribute("aria-valuenow")),
    { timeout: 60_000 }).toBeGreaterThan(duration - 0.5);
  await expect(frame.locator("#v-stageLabel")).toHaveText("Follow along");
  await expect(frame.locator("iframe")).toHaveCount(0);
  expect(calls.some(url => url.includes("voice-engine") || url.includes(".wasm"))).toBe(false);
  expect(await page.evaluate(() => [window.opened, window.sent])).toEqual([[], []]);
});

// This card's voice spells out names missing from its dictionary. The
// person hears letters, so the panel names the word to rewrite.
for (const phone of [false, true]) test("@voice @mcp @connectors Grok Bot names the words it read letter by letter" +
  (phone ? " on an iPhone" : ""), async ({ page, request }) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: phone ? 320 : 390, height: 844 });
  if (phone) await page.addInitScript(() => {
    Object.defineProperty(navigator, "userAgent", { value: "iPhone" });
    Object.defineProperty(navigator, "gpu", { value: undefined });
  });
  await page.context().route("https://models.tooldrawer.app/v1/*.bin*", route => route.continue());
  await page.context().route("https://tooldrawer.app/kokoro-local-*.js", async route =>
    route.fulfill({ response: await request.get(new URL(route.request().url()).pathname) }));
  const posts = [];
  page.context().on("request", req => { if (req.method() === "POST") posts.push(req.postData() || ""); });
  const domains = "https://tooldrawer.app https://models.tooldrawer.app https://cdn.jsdelivr.net https://fastly.jsdelivr.net";
  await connect(page, request, true, "Grok Bot", null,
    `default-src 'none'; script-src 'unsafe-inline' ${domains}; style-src 'unsafe-inline' ${domains}; connect-src 'self' ${domains}; img-src data: ${domains}; media-src data:; worker-src ${phone ? "'none'" : "blob:"}; frame-src 'none'`, true);
  const text = "Tell Zyntrix about Kubernetes. The red kite sailed over the dunes.";
  const result = await rpc(request, "tools/call", { name: "read_aloud", arguments: { text, voice: "am_michael" } });
  await page.evaluate(params => document.querySelector("iframe").contentWindow.postMessage({
    jsonrpc: "2.0", method: "ui/notifications/tool-result", params,
  }, "*"), result);
  const frame = page.frameLocator("iframe"), note = frame.locator("#v-skips"), play = frame.locator("#v-playBtn");
  await expect(frame.locator("#v-reader")).toHaveText(text);
  await expect(note).toBeHidden();
  await play.click();
  await expect(note).toHaveText("This voice spelled out Zyntrix and Kubernetes. Try writing them the way they sound.", { timeout: 220_000 });
  await expect(frame.locator("#v-waveBox")).toBeVisible({ timeout: 120_000 });
  expect(await frame.locator("body").evaluate(body => body.scrollWidth - body.clientWidth)).toBeLessThanOrEqual(0);
  // The note can grow as later sentences arrive. It must not shift the player.
  expect(await note.evaluate(node => {
    const button = node.ownerDocument.getElementById("v-playBtn");
    const y = button.getBoundingClientRect().top;
    node.hidden = true;
    const delta = button.getBoundingClientRect().top - y;
    node.hidden = false;
    return delta;
  })).toBe(0);
  await test.info().attach("note.png", { body: await page.screenshot(), contentType: "image/png" });
  // Fix one word. The next take names only what is left, and the last sentence is reused.
  await frame.locator("#v-reader").click();
  await frame.locator("#v-editor").fill("Tell Zin Tricks about Kubernetes. The red kite sailed over the dunes.");
  await expect(note).toBeHidden();
  await play.click();
  await expect(note).toHaveText("This voice spelled out Zin and Kubernetes. Try writing them the way they sound.", { timeout: 120_000 });
  expect(posts.join("\n")).not.toMatch(/letter by letter|spelled/i);
  expect(await page.evaluate(() => [window.opened, window.sent])).toEqual([[], []]);
});

// An opaque card that allows WebAssembly runs Voice in the page: Chrome never
// starts a module worker from an opaque origin. A WebGPU device that will not
// start must leave the CPU retry, and a later Play, a working library.
for (const ahead of [false, true]) test("@voice @mcp @connectors opaque card speaks on the CPU after its WebGPU device fails" +
  (ahead ? ", rendering ahead of Play" : ""), async ({ page, request }) => {
  test.setTimeout(300_000);
  await page.context().addInitScript(() => {
    // An adapter that passes the capability check and refuses every device.
    const adapter = { info: { vendor: "apple" }, features: new Set(), limits: {}, isFallbackAdapter: false,
      requestDevice: () => Promise.reject(new DOMException("Failed to create a device", "OperationError")) };
    Object.defineProperty(Navigator.prototype, "gpu", { configurable: true,
      get: () => ({ requestAdapter: async () => adapter, getPreferredCanvasFormat: () => "bgra8unorm" }) });
  });
  const runtimes = [];
  page.context().on("request", req => { if (req.url().includes("/kokoro-js@")) runtimes.push(req.url()); });
  await connect(page, request, true, "Codex", null, "", true);
  const frame = page.frameLocator("iframe");
  expect(await frame.locator("body").evaluate(() => self.origin)).toBe("null");
  const text = "The red kite sailed over the dunes.";
  const result = await rpc(request, "tools/call", { name: "read_aloud", arguments: { text, voice: "af_nova" } });
  await page.evaluate(params => document.querySelector("iframe").contentWindow.postMessage({
    jsonrpc: "2.0", method: "ui/notifications/tool-result", params }, "*"), result);
  await expect(frame.locator("#v-reader")).toHaveText(text);
  // Press Play only once the look-ahead has failed on the GPU and started its CPU retry.
  if (ahead) await expect.poll(() => runtimes.length, { timeout: 120_000 }).toBe(2);
  await frame.locator("#v-playBtn").click();
  await expect.poll(() => frame.locator("body").evaluate(() => {
    const error = document.querySelector("#v-err");
    if (!error.hidden && error.textContent.trim()) throw Error(error.textContent);
    return Number(document.querySelector("#v-wave").getAttribute("aria-valuenow"));
  }), { timeout: 240_000 }).toBeGreaterThan(0.05);
  // The retry imported a separate copy of the library, and only once.
  expect(runtimes.map(url => new URL(url).search)).toEqual(["", "?session=1"]);
  await frame.locator("#v-wavBtn").click();
  await frame.getByRole("dialog", { name: "Save file" }).getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.saves.length)).toBe(1);
  const bytes = Buffer.from(await page.evaluate(() => window.saves[0].blob), "base64");
  expect(wav(bytes)).toBeGreaterThan(1);
  await test.info().attach("Nova-cpu-retry.wav", { body: bytes, contentType: "audio/wav" });
});

test("@voice @mcp Links-only host plays inline when the engine takes six seconds to open", async ({ page, request }) => {
  const frame = await restrictedVoice(page, request, true, true, "Links only");
  await page.route("https://tooldrawer.app/voice-engine.html*", async route => {
    await new Promise(resolve => setTimeout(resolve, 6000));
    await route.fallback();
  });
  await frame.locator("#v-playBtn").click();
  await expect.poll(async () => {
    if (await frame.locator("#v-alternate").isVisible()) throw Error("Player timed out");
    return Number(await frame.locator("#v-wave").getAttribute("aria-valuenow"));
  }, { timeout: 120_000 }).toBeGreaterThan(0.05);
  await expect(frame.locator("#v-stageLabel")).toHaveText("Follow along");
  expect(await page.evaluate(() => window.opened)).toEqual([]);
});

test("@e2e @voice @mcp simulated Links-only host recovers when the speech frame never answers", async ({ page, request }) => {
  const text = "The red kite sailed over the dunes.";
  const voice = "am_michael";
  await connect(page, request, true, "Links only", null,
    "script-src 'unsafe-inline' https:; frame-src https://tooldrawer.app", true);
  await page.route("https://tooldrawer.app/voice-engine.html*", route => route.abort());
  const events = await capture(page);
  const panel = page.frameLocator("iframe");
  await openVoiceLibrary(panel);
  await panel.getByText("Device & privacy").click();
  await panel.getByRole("checkbox", { name: /Share tool use/ }).check();
  const result = await rpc(request, "tools/call", { name: "read_aloud", arguments: { text, voice } });
  await page.evaluate(params => document.querySelector("iframe").contentWindow.postMessage({
    jsonrpc: "2.0", method: "ui/notifications/tool-result", params,
  }, "*"), result);
  const frame = page.frameLocator("iframe");
  await expect(frame.locator("#v-reader")).toHaveText(text);
  await expect(frame.locator("#v-voiceMeta")).toContainText("Michael");
  await frame.locator("#v-playBtn").click();
  const alt = frame.locator("#v-alternate");
  await expect(alt.locator(".reason")).toContainText("Audio took too long to start.", { timeout: 16000 });
  await expect(frame.locator("iframe")).toHaveCount(0);
  await expect(frame.locator("#v-wavBtn")).toBeHidden();
  expect(await page.evaluate(() => window.opened)).toEqual([]);
  await alt.getByRole("button", { name: "Open with draft in browser" }).click();
  const expected = new URL(result.structuredContent.webUrl);
  const target = "https://tooldrawer.app" + expected.pathname + expected.search + expected.hash;
  await expect.poll(() => page.evaluate(() => window.opened)).toEqual([target]);
  await frame.locator("#v-reader").click();
  await frame.locator("#v-editor").fill("Private edit");
  await frame.locator("#v-editor").press("Escape");
  await expect(alt.getByRole("button", { name: "Open with draft in browser" })).toBeHidden();
  await alt.locator("a").click();
  await expect.poll(() => page.evaluate(() => window.opened)).toEqual([
    target, "https://tooldrawer.app/voice?voice=am_michael",
  ]);
  expect(await page.evaluate(() => window.sent)).toEqual([]);

  await alt.locator(".retry").click();
  await expect.poll(() => events.filter(e => e.event === "control" && e.surface === "panel").map(e => e.action))
    .toEqual(expect.arrayContaining(["voice.device_open_draft", "voice.retry"]));
  expect(JSON.stringify(events)).not.toContain("Private edit");

  // Exercise the actual standalone player with the URL the host received.
  const [first] = await page.evaluate(() => window.opened);
  const link = new URL(first);
  const site = await page.context().newPage();
  await site.addInitScript(() => localStorage.setItem("tooldrawer:voice-model", "small"));
  await site.goto(link.pathname + link.search + link.hash);
  await expect(site.locator("#v-reader")).toHaveText(text);
  await expect(site.locator("#v-voiceMeta")).toContainText("Michael");
  await expect(site).toHaveURL("/voice?voice=am_michael");
  await site.locator("#v-playBtn").click();
  await expect.poll(() => site.locator("#v-wave").getAttribute("aria-valuenow").then(Number),
    { timeout: 120_000 }).toBeGreaterThan(0.05);
  expect(wav(await download(site, site.locator("#v-wavBtn"), /-michael\.wav$/))).toBeGreaterThan(1);
  await site.close();
});

// A locator click would follow Retry if Listen replaced it under a finger.
// Count real blocked player starts and intercept every device utterance.
async function voiceRetryPanel(page, request, { phone = false, immediate = false } = {}) {
  await page.addInitScript(({ phone, immediate }) => {
    if (phone) {
      Object.defineProperty(navigator, "userAgent", { value: "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)" });
      Object.defineProperty(navigator, "gpu", { value: undefined });
    }
    const synth = new EventTarget();
    window.spoken = window.stops = window.attempts = 0;
    if (!phone) document.addEventListener("securitypolicyviolation", e => { if (e.effectiveDirective === "frame-src") window.attempts++; });
    synth.getVoices = () => [];
    synth.speak = u => { window.spoken++; window.utterance = u; u.onstart(); };
    synth.cancel = () => window.stops++;
    Object.defineProperty(window, "speechSynthesis", { value: synth });
    window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
    window.addVoice = (name = "Local") => {
      const voices = synth.getVoices().map(voice => ({ ...voice, default: false }));
      synth.getVoices = () => [...voices, { name, default: true, localService: true, lang: "en-US" }];
      synth.dispatchEvent(new Event("voiceschanged"));
    };
    if (immediate) window.addVoice();
  }, { phone, immediate });
  const frame = await restrictedVoice(page, request, false, false, phone ? "Grok Bot" : "Restricted");
  await frame.locator("#v-playBtn").click();
  const alt = frame.locator("#v-alternate"), retry = alt.locator(".retry"), listen = alt.locator(".preview");
  await expect(retry).toHaveText(phone ? "Try selected voice" : "Read aloud again");
  if (phone) {
    await retry.focus();
    // Grok retries the selected voice inline, without requesting an engine frame.
    await alt.evaluate(el => {
      new MutationObserver(changes => {
        for (const change of changes) if (change.oldValue === null) window.attempts++;
      }).observe(el, { attributes: true, attributeFilter: ["hidden"], attributeOldValue: true });
    });
  }
  await expect(retry).toBeFocused();
  if (immediate) await expect(listen).toContainText("Listen with Local");
  else await expect(listen).toBeHidden();
  return { alt, retry, listen };
}

for (const mode of ["tap", "held", "Grok iPhone"]) for (const width of [320, 390, mode === "Grok iPhone" ? 430 : 800]) {
  test(`@voice @mcp restricted Voice keeps Retry during delayed voices at ${width} (${mode})`, async ({ page, request }, info) => {
    const phone = mode === "Grok iPhone";
    await page.setViewportSize({ width, height: 980 });
    const { alt, retry, listen } = await voiceRetryPanel(page, request, { phone });
    await retry.evaluate(el => document.fonts.ready.then(() => el.scrollIntoView({ block: "center" })));
    const before = await retry.boundingBox(), x = before.x + before.width / 2, y = before.y + before.height / 2;
    const touch = mode === "held" && await page.context().newCDPSession(page);
    if (touch) await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    await alt.evaluate(() => window.addVoice());
    await expect(listen).toBeVisible();
    await expect(retry).toBeFocused();
    const after = await retry.boundingBox();
    if (touch) await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    else await page.touchscreen.tap(x, y);
    const spoken = await alt.evaluate(() => window.spoken);
    await info.attach("retry-target", { body: JSON.stringify({ width, mode, before, after, spoken }), contentType: "application/json" });
    expect(spoken).toBe(0);
    if (!touch) expect(after).toEqual(before);
    await expect.poll(() => alt.evaluate(() => window.attempts)).toBe(phone ? 1 : 2);
    await expect(retry).toBeFocused();
    await expect.poll(() => retry.boundingBox()).toEqual(before);
    await page.keyboard.press("Enter");
    await expect.poll(() => alt.evaluate(() => window.attempts)).toBe(phone ? 2 : 3);
    await expect(retry).toBeFocused();
    await expect.poll(() => retry.boundingBox()).toEqual(before);
    await expect(listen).toBeVisible();
    expect(await alt.evaluate(() => window.spoken)).toBe(0);
  });
}

// Chrome can send pointerup to Retry but synthesize the click on a control
// that has moved into its place. Exercise the whole gesture with a real touch.
for (const change of ["playback ends", "default voice changes", "playback fails"]) for (const width of [320, 390, 800]) {
  test(`@voice @mcp restricted Voice keeps Retry when ${change} at ${width}`, async ({ page, request }, info) => {
    await page.setViewportSize({ width, height: 980 });
    const { alt, retry, listen } = await voiceRetryPanel(page, request, { immediate: true });
    const playing = change !== "default voice changes";
    if (playing) {
      await listen.click();
      await expect(listen).toHaveText("Stop preview");
    }
    const state = () => alt.evaluate(() => ({ spoken: window.spoken, attempts: window.attempts }));
    const spoken = playing ? 1 : 0;
    await expect.poll(state).toEqual({ spoken, attempts: 1 });
    await retry.evaluate(async el => {
      await document.fonts.ready;
      el.scrollIntoView({ block: "center" });
      window.retryEvents = [];
      for (const type of ["pointerdown", "pointerup", "click"]) {
        document.addEventListener(type, e => {
          if (e.isTrusted && e.target.closest("button") === el) window.retryEvents.push(type);
        }, true);
      }
    });
    const before = await retry.boundingBox();
    const touch = await page.context().newCDPSession(page);
    await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [
      { x: before.x + before.width / 2, y: before.y + before.height / 2 },
    ] });
    if (change === "playback fails") {
      await alt.evaluate(() => window.utterance.onerror({ error: "audio-busy" }));
      await expect(listen).toHaveText("Continue listening");
      await expect(alt.locator(".instructions")).toContainText("Playback stopped");
    } else if (playing) {
      await alt.evaluate(() => window.utterance.onend());
      await expect(listen).toContainText("Listen with Local");
    } else {
      await alt.evaluate(() => window.addVoice("English (United States)"));
      await expect(listen).toContainText("Listen with English (United States)");
    }
    const after = await retry.boundingBox();
    await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    const events = await alt.evaluate(() => window.retryEvents);
    const result = await state();
    await info.attach("retry-gesture", { body: JSON.stringify({ width, change, before, after, events, result }), contentType: "application/json" });
    expect(result.spoken).toBe(spoken);
    expect(events).toEqual(["pointerdown", "pointerup", "click"]);
    // Only the button's normal 3 px press animation can move its top edge.
    expect(Math.abs(after.y - before.y)).toBeLessThanOrEqual(3.01);
    expect(after.x).toBeCloseTo(before.x);
    await expect.poll(state).toEqual({ spoken, attempts: 2 });
    await expect(retry).toBeFocused();
    await expect.poll(() => retry.boundingBox()).toEqual(before);
  });
}

test("@voice @mcp restricted Voice ignores retained controls after teardown", async ({ page, request }) => {
  const { alt, retry, listen } = await voiceRetryPanel(page, request);
  const state = () => alt.evaluate(() => [window.attempts, window.spoken, window.stops]);
  await alt.evaluate(() => window.addVoice());
  await listen.click();
  await expect.poll(state).toEqual([1, 1, 0]);
  const ack = await page.evaluate(() => new Promise(resolve => {
    const target = document.querySelector("iframe").contentWindow;
    window.addEventListener("message", e => {
      if (e.source === target && e.data?.id === "end" && !e.data.method) resolve(e.data);
    });
    target.postMessage({ jsonrpc: "2.0", id: "end", method: "ui/resource-teardown", params: {} }, "*");
  }));
  expect(ack.result).toEqual({});
  await alt.evaluate(() => window.addVoice());
  await listen.click();
  await retry.click();
  expect(await state()).toEqual([1, 1, 1]);
});

test("@voice @mcp restricted Voice refuses cloud speech and offers an explicit device preview", async ({ page, request }) => {
  const frame = await restrictedVoice(page, request, false);
  await frame.locator("body").evaluate(() => {
    const synth = new EventTarget();
    window.spoken = [];
    synth.getVoices = () => [{ localService: false, name: "Online", lang: "en-US" }];
    synth.speak = say => window.spoken.push([say.voice.name, say.text]);
    synth.cancel = () => window.spoken.push("cancel");
    Object.defineProperty(window, "speechSynthesis", { value: synth });
    Object.defineProperty(window, "SpeechSynthesisUtterance", { value: class { constructor(text) { this.text = text; } } });
  });
  await frame.locator("#v-playBtn").click();
  const alternate = frame.locator("#v-alternate");
  await expect(alternate).toBeVisible();
  await expect(alternate.getByRole("status")).toContainText("won’t let Text to Speech open");
  await expect(alternate.locator("a")).toHaveAttribute("href", "https://tooldrawer.app/voice");
  await expect(alternate.locator(".preview")).toBeHidden();
  await expect(frame.locator("#v-wavBtn")).toBeHidden();
  await alternate.evaluate(() => {
    speechSynthesis.getVoices = () => [{ localService: true, name: "Local", lang: "en-US" }];
    speechSynthesis.dispatchEvent(new Event("voiceschanged"));
  });
  expect(await alternate.evaluate(() => window.spoken)).toEqual([]);
  await alternate.getByText("Listen with Local", { exact: false }).click();
  await frame.locator("#v-reader").click();
  expect(await alternate.evaluate(() => window.spoken)).toEqual([["Local", "The red kite sailed over the dunes."], "cancel"]);
  await frame.locator("#v-editor").fill("Private edit");
  await frame.locator("#v-editor").press("Escape");
  await alternate.locator(".retry").click();
  await expect(alternate).toBeVisible();
  await expect(frame.locator("#v-reader")).toHaveText("Private edit");
  await expect(frame.locator("iframe")).toHaveCount(0);
  expect(await page.evaluate(() => window.sent)).toEqual([]);
});

test("@voice @mcp restricted Voice starts a real system voice when available", async ({ page, request }) => {
  const frame = await restrictedVoice(page, request, false);
  await frame.locator("#v-playBtn").click();
  const alternate = frame.locator("#v-alternate");
  await expect(alternate).toBeVisible();
  const available = await alternate.evaluate(async () => {
    if (!window.speechSynthesis) return false;
    const list = () => speechSynthesis.getVoices().some(v => /^en([-_]|$)/i.test(v.lang) && v.localService);
    if (!list()) await new Promise(resolve => setTimeout(resolve, 500));
    if (!list()) return false;
    const speak = speechSynthesis.speak.bind(speechSynthesis);
    speechSynthesis.speak = say => {
      say.addEventListener("start", () => window.started = say.voice.localService && say.text);
      say.addEventListener("error", e => window.failed = e.error);
      speak(say);
    };
    return true;
  });
  test.skip(!available, "No device English voice on this system");
  await alternate.locator(".preview").click();
  await expect.poll(() => alternate.evaluate(() => window.started || window.failed))
    .toBe("The red kite sailed over the dunes.");
  await expect(alternate.locator(".preview")).toHaveText(/Listen with/);
});

test("@voice @mcp restricted Voice sends no input to an unverified opaque frame", async ({ page, request }) => {
  const frame = await restrictedVoice(page, request, true, true);
  await page.route("https://tooldrawer.app/voice-engine.html*", route => route.fulfill({
    contentType: "text/html",
    body: `<script>
      onmessage = event => {
        const [port] = event.ports;
        port.onmessage = () => top.postMessage("unexpected-voice-input", "*");
        port.postMessage({ started: true, proof: "wrong" });
      };
    </script>`,
  }));
  await page.evaluate(() => {
    window.unexpectedInput = false;
    addEventListener("message", e => { if (e.data === "unexpected-voice-input") window.unexpectedInput = true; });
  });
  await frame.locator("#v-playBtn").click();
  await expect(frame.locator("#v-alternate .reason")).toContainText("couldn’t verify");
  await expect(frame.locator("iframe")).toHaveCount(0);
  expect(await page.evaluate(() => window.unexpectedInput)).toBe(false);
});

test("@voice @mcp edited narration replaces the original speech in the host WAV", async ({ page, request }) => {
  const frame = await restrictedVoice(page, request, true, true);
  await frame.locator("#v-playBtn").click();
  await expect(frame.locator("#v-waveBox")).toBeVisible({ timeout: 120_000 });

  const revision = "The yellow school bus stopped at the park.";
  await frame.locator("#v-reader").click();
  const editor = frame.locator("#v-editor");
  await editor.fill(revision);
  await editor.press("Escape");
  await expect(frame.locator("#v-reader")).toHaveText(revision);
  await frame.locator("#v-wavBtn").click();
  await frame.getByRole("dialog", { name: "Save file" }).getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.saves.length)).toBe(1);
  const buffer = Buffer.from(await page.evaluate(() => window.saves[0].blob), "base64");
  expect(wav(buffer)).toBeGreaterThan(1);
  await test.info().attach("revised.wav", { body: buffer, contentType: "audio/wav" });
  expect(await page.evaluate(() => window.sent)).toEqual([]);

  // Listen to the actual host export with the standalone local speech model.
  await page.goto("/transcribe");
  const chooser = page.waitForEvent("filechooser");
  await page.locator("#tx-pickBtn").click();
  await (await chooser).setFiles({ name: "revised.wav", mimeType: "audio/wav", buffer });
  const output = page.locator("#tx-output");
  await expect(output).toContainText(/\byellow school bus\b.*\bpark\b/is, { timeout: 120_000 });
  await expect(output).not.toContainText(/\b(kite|dunes)\b/i);
});

test("@voice @mcp a built-in story plays and exports without loading the speech frame", async ({ page, request }) => {
  const frame = await restrictedVoice(page, request, false, true);
  await frame.locator("#v-reader").click();
  await frame.locator("#v-examples").click();
  await frame.locator('[data-sample="story"]').click();
  await frame.locator("#v-playBtn").click();
  await expect(frame.locator("#v-playBtn")).toHaveAccessibleName("Pause");
  await expect(frame.locator("iframe")).toHaveCount(0);
  await frame.locator("#v-wavBtn").click();
  await frame.getByRole("dialog", { name: "Save file" }).getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.saves.length)).toBe(1);
  const file = await page.evaluate(() => window.saves[0]);
  expect(file.uri).toMatch(/-george\.wav$/);
  expect(wav(Buffer.from(file.blob, "base64"))).toBeGreaterThan(10);
});

// The bundled radio script plays from recorded clips, so these runs need no model download.
const radio = "A tiny radio sat on the windowsill. Every morning at seven, it played the sound of the sea.";
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

async function auditedPanel(page, request, name, args = {}) {
  await connect(page, request);
  const events = await capture(page);
  const result = await rpc(request, "tools/call", { name, arguments: args });
  result._meta["tooldrawer/report"] = await issueTicket("ab".repeat(32), Date.now(), "claude", { audit: true, run: process.env.QA_RUN });
  await page.evaluate(params => document.querySelector("iframe").contentWindow.postMessage({
    jsonrpc: "2.0", method: "ui/notifications/tool-result", params,
  }, "*"), result);
  return { frame: page.frameLocator("iframe"), events };
}

test("@upscale @mcp a rejected photo gives chat the same fixed error code as the panel", async ({ page, request }) => {
  const { frame, events } = await auditedPanel(page, request, "upscale");
  const panel = frame.locator('main[data-panel="upscale"]');
  const picker = page.waitForEvent("filechooser");
  await panel.getByRole("button", { name: "Choose a small photo" }).click();
  await (await picker).setFiles({ name: "winter-fern.png", mimeType: "image/png", buffer: Buffer.from("broken image") });
  await expect(panel.locator(".readout")).toContainText("Could not open winter-fern.png");
  await expect.poll(() => events.find(e => e.event === "run_finished" && e.tool === "upscale")?.err_code).toBe("decode_failed");
  await expect.poll(() => page.evaluate(() => window.outcomes?.length)).toBe(1);
  const context = await page.evaluate(() => window.outcomes[0]);
  expect(context.structuredContent.tooldrawer_run).toMatchObject({ tool: "upscale", status: "failed", err_code: "decode_failed", saved: "no" });
  expect(JSON.stringify([context, events])).not.toContain("winter-fern");
  expect(await page.evaluate(() => [window.sent, window.saves])).toEqual([[], []]);
});

test("@voice @mcp a recorded chat example plays and saves without starting a speech model", async ({ page, request }) => {
  const weights = [];
  page.on("request", req => {
    if (req.url().startsWith("https://models.tooldrawer.app/")) weights.push(req.url());
  });
  const { frame, events } = await auditedPanel(page, request, "read_aloud", { text: radio, voice: "af_nova" });
  await expect(frame.locator("#v-reader")).toHaveText(radio);
  await frame.locator("#v-playBtn").click();
  await expect(frame.locator("#v-playBtn")).toHaveAccessibleName("Pause");
  await frame.locator("#v-wavBtn").click();
  await frame.getByRole("dialog", { name: "Save file" }).getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.saves.length)).toBe(1);
  const audio = Buffer.from(await page.evaluate(() => window.saves[0].blob), "base64");
  expect(wav(audio)).toBeGreaterThan(6);
  await expect.poll(() => events.some(e => e.event === "export" && e.action === "host_confirmed")).toBe(true);
  expect(events.filter(e => e.event === "model_load" && e.tool === "voice")).toEqual([]);
  expect(weights).toEqual([]);
});

for (const refused of [false, true]) test(`@voice @mcp a save waits for a pending Send the host ${refused ? "refuses" : "accepts"} before updating context`, async ({ page, request }) => {
  const { frame, events } = await auditedPanel(page, request, "read_aloud", { text: radio, voice: "af_nova" });
  await expect(frame.locator("#v-reader")).toHaveText(radio);
  await frame.locator("#v-playBtn").click();
  await expect.poll(() => page.evaluate(() => window.outcomes?.length)).toBe(1);

  // Every context update replaces the previous one. The save itself should
  // work immediately, even if the host is still deciding about the script.
  await page.evaluate(() => window.delaySend = true);
  await frame.locator("#v-reader").click();
  await frame.locator("#v-sendBtn").click();
  await expect.poll(() => page.evaluate(() => window.sent.length)).toBe(1);
  await frame.locator("#v-editor").press("Escape");
  await frame.locator("#v-wavBtn").click();
  await frame.getByRole("dialog", { name: "Save file" }).getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.saves.length)).toBe(1);
  await expect(frame.locator("dialog.host-save")).toHaveCount(0);
  await page.waitForTimeout(650); // past the 250 ms outcome delay
  expect(await page.evaluate(() => window.outcomes.length)).toBe(1);
  await frame.locator("#toolSwitch").click();
  await frame.locator('button.dr-item[data-tool="transcribe"]').click();
  await expect(frame.locator("#tx-sampleBtn")).toBeVisible();
  await page.evaluate(refuse => window.confirmSend(refuse ? { isError: true } : {}), refused);
  await expect.poll(() => page.evaluate(() => window.outcomes.length)).toBe(2);
  const last = await page.evaluate(() => window.outcomes.at(-1).structuredContent);
  expect(last.tooldrawer_run.saved).toBe("yes");
  if (refused) {
    expect(Object.keys(last)).toEqual(["tooldrawer_run"]);
    await expect.poll(() => events.find(e => e.event === "error" && e.action === "host")?.tool).toBe("voice");
  } else expect(last.text).toBe(radio);
});

test("@voice @transcribe @mcp a late Send reply cannot replace a newer share from another tool", async ({ page, request }) => {
  await connect(page, request, true);
  await callTool(page, request, "read_aloud", { text: radio, voice: "af_nova" });
  const frame = page.frameLocator("iframe");
  await expect(frame.locator("#v-reader")).toHaveText(radio);
  const switchTo = async tool => {
    await frame.locator("#toolSwitch").click();
    await frame.locator(`button.dr-item[data-tool="${tool}"]`).click();
  };
  // Finish transcription before starting the first Send's 15-second timeout.
  await switchTo("transcribe");
  await frame.locator("#tx-sampleBtn").click();
  await expect(frame.locator("#tx-output")).toContainText(/country/i, { timeout: 120_000 });
  await switchTo("voice");
  await page.evaluate(() => window.delaySend = true);
  await frame.locator("#v-reader").click();
  await frame.locator("#v-sendBtn").click();
  await expect.poll(() => page.evaluate(() => window.sent.length)).toBe(1);
  await page.evaluate(() => window.delaySend = false);

  await switchTo("transcribe");
  await frame.locator("#tx-sendBtn").click();
  await expect.poll(() => page.evaluate(() => window.sent.length)).toBe(2);
  await expect(frame.locator("#tx-sendBtn")).toBeEnabled();
  await page.evaluate(() => window.confirmSend());
  await frame.locator("#tx-txtBtn").click();
  await frame.getByRole("dialog", { name: "Save file" }).getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.outcomes?.at(-1)?.structuredContent.tooldrawer_run.saved)).toBe("yes");
  const last = await page.evaluate(() => window.outcomes.at(-1).structuredContent);
  expect(last.transcript).toBe(await page.evaluate(() => window.saves[0].text.trim()));
  expect(last).not.toHaveProperty("text");
});

// Simulated hosts only. Run the real Worker in process and keep its MCP replies
// and vendor-bound rows in memory, so nothing reaches PostHog or a collector.
async function memoryWorker(endpoint = "/mcp") {
  const {default:worker} = await import("../../src/worker/index.js");
  const { randomUUID } = await import("node:crypto");
  const env = {RELEASE_SHA:"a".repeat(40), APP_METRICS:"on", MCP_POSTHOG:"on",
    MCP_SESSION_KEY:"ab".repeat(32), POSTHOG_REGION:"us", POSTHOG_PROJECT_TOKEN:"synthetic", EVENT_LIMIT:{limit:async()=>({success:true})},
    PANEL_ORIGINS:"https://tooldrawer-app.web-sandbox.oaiusercontent.com"};
  const rows = [], errors = [];
  env.SENTRY_DSN = "https://" + "a".repeat(32) + "@o1.ingest.sentry.io/1";
  async function post(path,body,headers={}) {
    const jobs = [], previous = globalThis.fetch;
    try {
      globalThis.fetch = async (url,opts) => {
        if (url === "https://o1.ingest.sentry.io/api/1/envelope/") {
          errors.push(JSON.parse(opts.body.split("\n")[2]));
          return new Response();
        }
        if (url !== "https://us.i.posthog.com/batch/") throw Error("Unexpected sink");
        for (const event of JSON.parse(opts.body).batch) rows.push({...event,
          distinct_id:event.properties.distinct_id, timestamp:new Date().toISOString()});
        return new Response();
      };
      const res = await worker.fetch(new Request("https://tooldrawer.app"+path,{
        method:"POST",headers:{"content-type":"application/json",origin:env.PANEL_ORIGINS,"user-agent":"OpenAI",...headers},
        body:JSON.stringify(body)}),env,{waitUntil:task=>jobs.push(task)});
      await Promise.all(jobs);
      return res;
    } finally { globalThis.fetch = previous; }
  }
  return {
    rows, errors, post,
    // Ask for Read Aloud the way ChatGPT does and return the reply the panel receives.
    async offer(text, headers) {
      const response = await post(endpoint,{jsonrpc:"2.0",id:randomUUID(),method:"tools/call",
        params:{name:"read_aloud",arguments:{voice:"af_nova",text}}},headers);
      return (await response.json()).result;
    },
    // Forward the captured panel reports through the collector in browser-sized batches,
    // each through the endpoint the card used: with its signed ticket when it had one
    // (basic card diagnostics are refused without it), else the plain report endpoint.
    async ingest(events) {
      for (let i=0;i<events.length;) {
        const ticket = ticketOf.get(events[i]);
        const batch = [];
        while (i<events.length && batch.length<4 && ticketOf.get(events[i])===ticket) batch.push(events[i++]);
        const accepted = ticket
          ? await post("/api/panel-events",{ticket,events:batch},{"content-type":"text/plain"})
          : await post("/api/events",batch);
        expect(accepted.status).toBe(202);
        expect(Number(accepted.headers.get("x-accepted-events"))).toBe(batch.length);
      }
    },
  };
}

test("@voice @mcp @telemetry ChatGPT consent, Worker offer, playback, save and context join in the agent report", async ({page,request}) => {
  // This is a simulated host. Route the real server and panel payloads into memory only.
  const {report} = await import("../../scripts/agent-report.mjs");
  const {rows, offer, ingest} = await memoryWorker();
  await connect(page,request,false,"ChatGPT",null,"media-src 'self' https://tooldrawer.app");
  const frame = page.frameLocator("iframe");
  const events = await capture(page);
  await openVoiceLibrary(frame);
  await frame.getByText("Device & privacy").click();
  const consent = frame.getByRole("checkbox",{name:/Share tool use/});
  await expect(consent).not.toBeChecked();
  await consent.check();
  const result = await offer(radio);
  expect(result._meta["tooldrawer/call"]).toBeTruthy();
  await page.evaluate(params=>document.querySelector("iframe").contentWindow.postMessage({
    jsonrpc:"2.0",method:"ui/notifications/tool-result",params
  },"*"),result);
  await expect(frame.locator("#v-voiceMeta")).toContainText("Nova");
  await frame.locator("#v-playBtn").click();
  await expect.poll(()=>events.some(e=>e.action==="started")).toBe(true);
  await frame.locator("#v-wavBtn").click();
  await frame.getByRole("dialog", { name: "Save file" }).getByRole("button", { name: "Save", exact: true }).click();
  await frame.locator("#v-reader").click();
  await frame.locator("#v-sendBtn").click();
  await expect.poll(()=>events.some(e=>e.action==="context_sent")).toBe(true);
  expect(wav(Buffer.from(await page.evaluate(()=>window.saves[0].blob),"base64"))).toBeGreaterThan(1);
  await ingest(events);
  expect(rows).toHaveLength(events.length+1);
  expect(JSON.stringify(rows)).not.toMatch(/windowsill|tiny radio/i);
  const summary = report(rows);
  expect(summary.handoffs).toMatchObject({offered:1,result:1,run_started:1,ended:1,exported:1,context:1});
  expect(summary.chatgpt_voice).toMatchObject({ready:1,started:1,blocked_without_start:0});
});

async function playAfterConsent(page, request) {
  // Real order: ChatGPT delivers the result first. The person opts in later, from home.
  const worker = await memoryWorker();
  await connect(page,request,false,"ChatGPT",null,"media-src 'self' https://tooldrawer.app");
  const frame = page.frameLocator("iframe");
  const events = await capture(page);
  const result = await worker.offer(radio);
  const call = result._meta["tooldrawer/call"];
  expect(call).toMatch(UUID);
  await page.evaluate(params=>document.querySelector("iframe").contentWindow.postMessage({
    jsonrpc:"2.0",method:"ui/notifications/tool-result",params
  },"*"),result);
  await expect(frame.locator("#v-voiceMeta")).toContainText("Nova");
  await expect(frame.locator("#v-reader")).toHaveText(radio);

  await openVoiceLibrary(frame);
  await frame.getByText("Device & privacy").click();
  const consent = frame.getByRole("checkbox",{name:/Share tool use/});
  await expect(consent).not.toBeChecked();
  expect(events.every(e=>e.basic && !e.call_id)).toBe(true);
  await consent.check();
  await frame.getByRole("button",{name:/Make a voiceover from a script/}).click();
  await expect(frame.locator("#v-voiceMeta")).toContainText("Nova");
  await expect(frame.locator("#v-reader")).toHaveText(radio);

  await frame.locator("#v-playBtn").click();
  await expect.poll(()=>events.some(e=>e.event==="playback"&&e.action==="started")).toBe(true);
  return {...worker, frame, events, call};
}

test("@voice @mcp @telemetry ChatGPT reports a save timeout before dismissal and confirms a fresh retry", async ({page,request}) => {
  const {frame, events, ingest, rows, errors} = await playAfterConsent(page, request);
  const dialog = frame.getByRole("dialog");
  const confirm = dialog.getByRole("button", { name: "Save", exact: true });
  const saves = () => events.filter(e=>e.event==="export");
  const submitted = ["requested","dialog_opened","approved","host_requested"];
  await page.clock.install();
  await page.evaluate(()=>{ window.stallDownload = true; });
  await frame.locator("#v-wavBtn").click();
  const first = await download(page, dialog.getByRole("link", { name: "Download directly" }), /\.wav$/);
  expect(wav(first)).toBeGreaterThan(1);
  expect(await page.evaluate(() => window.saves.length)).toBe(0);
  await expect(dialog).toContainText("The chat app gets the file to save it.");
  await confirm.click();
  await page.waitForFunction(()=>window.saves.length===1);
  await page.clock.fastForward(61000);
  await expect(dialog).toContainText("Check Downloads");
  await expect.poll(()=>saves().map(e=>e.action)).toEqual([...submitted,"timeout"]);
  await expect(dialog).toBeVisible();
  // The file is already here. Try saving it before asking the person to
  // recreate it in a browser. Enter must still dismiss the dialog.
  await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused();
  await expect(dialog.locator("#save-explanation")).toContainText("Try Download.");
  await expect(dialog.getByRole("link")).toHaveText(["Download", "Open tool"]);
  const direct = dialog.getByRole("link", { name: "Download" });
  const file = await download(page, direct, /\.wav$/);
  expect(file.equals(first)).toBe(true);
  expect(file.equals(Buffer.from(await page.evaluate(() => window.saves[0].blob), "base64"))).toBe(true);
  expect(await page.evaluate(() => window.saves.length)).toBe(1);
  const timeout = saves().at(-1);
  expect(timeout.run).toBe(events.find(e=>e.event==="run_started").run);
  await ingest(saves());
  expect(errors).toMatchObject([{event_id:timeout.id.replaceAll("-",""),message:"panel / voice / export / timeout / none / none"}]);
  expect(rows.find(r=>r.event==="td_export"&&r.properties.action==="timeout")?.uuid).toBe(timeout.id);

  await dialog.getByRole("button",{name:"Close"}).click();
  await page.evaluate(()=>{ window.stallDownload = false; });
  await frame.locator("#v-wavBtn").click();
  await expect(confirm).toBeVisible();
  expect(await page.evaluate(()=>window.saves.length)).toBe(1);
  await confirm.click();
  await expect(dialog).toBeHidden();
  await expect.poll(()=>saves().map(e=>e.action)).toEqual([...submitted,"timeout",...submitted,"host_confirmed"]);
  await ingest(saves().slice(submitted.length+1));
  expect(errors).toHaveLength(1);
  expect(rows.filter(r=>r.event==="td_export").map(r=>r.properties.action))
    .toEqual([...submitted,"timeout",...submitted,"host_confirmed"]);
  expect(JSON.stringify([rows,errors])).not.toMatch(/windowsill|tiny radio|\.wav/i);
});

test("@voice @mcp @telemetry ChatGPT late consent links the Worker offer to one Voice run through playback, WAV and send", async ({page,request}) => {
  const {rows, ingest, frame, events, call} = await playAfterConsent(page, request);
  await frame.locator("#v-wavBtn").click();
  await frame.getByRole("dialog", { name: "Save file" }).getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(()=>page.evaluate(()=>window.saves.length)).toBe(1);
  const file = await page.evaluate(()=>window.saves[0]);
  expect(file.uri).toMatch(/-nova\.wav$/);
  expect(wav(Buffer.from(file.blob,"base64"))).toBeGreaterThan(1);
  await frame.locator("#v-reader").click();
  await frame.locator("#v-sendBtn").click();
  await expect.poll(()=>events.some(e=>e.action==="context_sent")).toBe(true);
  await expect.poll(()=>events.some(e=>e.event==="export"&&e.action==="host_confirmed")).toBe(true);
  await expect.poll(()=>events.some(e=>e.event==="run_finished")).toBe(true);
  expect(events.every(validEvent)).toBe(true);

  // The panel links its first run to the held call, never as a late host result.
  const linked = events.filter(e=>e.event==="host"&&e.action==="linked");
  expect(linked).toEqual([expect.objectContaining({tool:"voice",client:"openai",call_id:call,run:expect.stringMatching(UUID)})]);
  const {run} = linked[0];
  expect(events[events.indexOf(linked[0])+1], "linked leaves just ahead of its run")
    .toMatchObject({event:"run_started",tool:"voice",run,call_id:call});

  await ingest(events);
  expect(rows).toHaveLength(events.length+1);
  const props = (event,action) => rows.filter(r=>r.event===event&&(!action||r.properties.action===action)).map(r=>r.properties);
  expect(props("$mcp_tool_call")).toEqual([expect.objectContaining({
    $mcp_tool_name:"read_aloud",outcome:"panel_offered",tool:"voice",call_id:call})]);
  expect(props("td_host","result"), "a result delivered before opt-in is never reported").toEqual([]);
  expect(props("td_host","linked")).toEqual([expect.objectContaining({tool:"voice",call_id:call,run})]);
  expect(props("td_run_started")).toEqual([expect.objectContaining({tool:"voice",run,call_id:call})]);
  expect(props("td_run_finished")).toEqual([expect.objectContaining({action:"ready",run,call_id:call})]);
  expect(rows.filter(r=>r.properties.call_id===call).map(r=>r.event))
    .toEqual(["$mcp_tool_call","td_host","td_run_started","td_run_finished"]);
  expect(props("td_playback","started")).toEqual([expect.objectContaining({run,player:"web_audio"})]);
  expect(props("td_export","host_confirmed")).toEqual([expect.objectContaining({tool:"voice",run})]);
  expect(props("td_host","context_sent")).toEqual([expect.objectContaining({tool:"voice",run})]);
  const {report} = await import("../../scripts/agent-report.mjs");
  expect(report(rows).handoffs).toMatchObject({offered:1,result:1,linked:1,run_started:1,ended:1,exported:1,context:1});
  const detailed = new Set(rows.filter(r=>r.event.startsWith("td_") && !r.properties.basic).map(r=>r.distinct_id));
  expect(detailed.size).toBe(1);
  for (const r of rows.filter(r=>r.properties.basic)) expect(detailed.has(r.distinct_id)).toBe(false);
  expect(JSON.stringify(rows)).not.toMatch(/windowsill|tiny radio/i);
});

for (const after of [true, false]) test("@voice @mcp @telemetry ChatGPT late consent leaves " +
  (after ? "a prefill edited before Play unlinked" : "a result refused for an earlier edit unlinked"), async ({page,request}) => {
  // Either the person edits the accepted script, which spends its call, or edits
  // first, so the panel keeps their text and never holds the call. Both edits use
  // a bundled script, so playback needs no model download.
  const draft = "Quick update before Friday. The launch is still on track, but I need two more days for testing. " +
    "Can we move the review to Tuesday? Hearing a draft out loud makes the clumsy parts easy to spot.";
  const {rows, offer, ingest} = await memoryWorker();
  await connect(page,request,false,"ChatGPT",null,"media-src 'self' https://tooldrawer.app");
  const frame = page.frameLocator("iframe");
  const events = await capture(page);
  const meta = frame.locator("#v-voiceMeta"), reader = frame.locator("#v-reader");
  const edit = async () => {
    await frame.locator("#v-reader").click();
    await frame.locator("#v-editor").fill(draft);
    await frame.locator("#v-editor").press("Escape");
    await expect(reader).toHaveText(draft);
  };
  if (!after) await edit();
  const voice = await meta.textContent();
  expect(voice).not.toContain("Nova");

  const result = await offer(radio);
  const call = result._meta["tooldrawer/call"];
  expect(call).toMatch(UUID);
  await expect(frame.locator("html")).not.toHaveAttribute("data-theme","dark");
  await page.evaluate(result => {
    const notify = (name,params) => document.querySelector("iframe").contentWindow.postMessage({
      jsonrpc:"2.0",method:"ui/notifications/"+name,params}, "*");
    notify("tool-result",result);
    // Wait for the next notification before asserting what the result changed.
    notify("host-context-changed",{theme:"dark"});
  },result);
  await expect(frame.locator("html")).toHaveAttribute("data-theme","dark");
  if (after) {
    await expect(meta).toContainText("Nova");
    await expect(reader).toHaveText(radio);
    await edit();
    await expect(meta).toContainText("Nova");
  } else {
    await expect(reader).toHaveText(draft);
    await expect(meta).toHaveText(voice);
  }

  await openVoiceLibrary(frame);
  await frame.getByText("Device & privacy").click();
  expect(events.every(e=>e.basic && !e.call_id)).toBe(true);
  await frame.getByRole("checkbox",{name:/Share tool use/}).check();
  await frame.getByRole("button",{name:/Make a voiceover from a script/}).click();
  await expect(reader).toHaveText(draft);
  await frame.locator("#v-playBtn").click();
  await expect.poll(()=>events.some(e=>e.event==="playback"&&e.action==="started")).toBe(true);
  await expect.poll(()=>events.some(e=>e.event==="run_finished")).toBe(true);
  expect(events.every(validEvent)).toBe(true);

  const starts = events.filter(e=>e.event==="run_started");
  expect(starts).toHaveLength(1);
  expect(starts[0].call_id).toBeUndefined();
  expect(events.filter(e=>e.event==="host"&&["linked","result"].includes(e.action))).toEqual([]);
  expect(events.filter(e=>e.call_id)).toEqual([]);
  await ingest(events);
  expect(rows.filter(r=>r.properties.call_id===call).map(r=>r.event)).toEqual(["$mcp_tool_call"]);
  expect(JSON.stringify(rows)).not.toMatch(/windowsill|tiny radio|Friday|Tuesday/i);
});

for (const [host, theme, width] of [["Claude", "dark", 358], ["ChatGPT", "light", 320]]) {
  test(`@voice @mcp @compact-player ${host} edits directly and keeps a visible playhead at ${width}px`, async ({ page, request }) => {
    await page.setViewportSize({ width, height: 700 });
    await connect(page, request, false, host);
    const frame = page.frameLocator("iframe");
    const reader = frame.locator("#v-reader"), editor = frame.locator("#v-editor");
    const play = frame.locator("#v-playBtn"), wave = frame.locator("#v-waveBox");
    const text = "A draft from the conversation.";
    const offer = await rpc(request, "tools/call", {name:"read_aloud", arguments:{text}});
    await page.evaluate(({theme,offer}) => {
      const notify = (name, params) => document.querySelector("iframe").contentWindow.postMessage({
        jsonrpc:"2.0",method:"ui/notifications/"+name,params
      },"*");
      notify("host-context-changed",{theme});
      notify("tool-result",offer);
    },{theme,offer});
    await expect(reader).toHaveText(text);
    await expect(frame.locator(".hd .brand")).toBeVisible();
    await expect(frame.locator("#toolSwitchName")).toHaveText("Text to Speech");
    await expect(frame.locator("#v-more")).toHaveCount(0);
    await expect(frame.locator("#v-actions")).toBeHidden();
    await expect(frame.locator("#voiceModes")).toBeHidden();
    await expect(frame.locator("#sound")).toBeVisible();
    await expect(frame.locator("#app")).toHaveCSS("background-color", theme === "dark" ? "rgb(5, 5, 6)" : "rgb(255, 255, 255)");
    await reader.tap();
    await expect(editor).toBeFocused();
    // A tap never selects the draft, so the next key adds to it instead of wiping it.
    const caret = () => editor.evaluate(el=>[el.selectionStart,el.selectionEnd,el.value.length]);
    expect(await caret()).toEqual([text.length,text.length,text.length]);
    await page.keyboard.insertText(" It ends here.");
    await expect(editor).toHaveValue(text + " It ends here.");
    const script = "A tiny radio sat on the windowsill. Every morning at seven, it played the sound of the sea.";
    await editor.fill(script);
    await play.tap();
    await expect(play).toHaveAccessibleName("Pause");
    const head = frame.locator("#v-head");
    const accent = theme === "dark" ? "rgb(169, 185, 255)" : "rgb(27, 34, 196)";
    await expect(head).toHaveCSS("background-color", accent);
    await expect(reader.locator(".sent.active .w.on").first()).toHaveCSS("text-decoration-color", accent);
    await expect(frame.locator("#v-cur")).toHaveCSS("color", accent);
    await expect(frame.locator(".voices summary .v-avatar")).toHaveCSS("color", accent);
    const first = await head.boundingBox();
    await expect.poll(async () => (await head.boundingBox()).x).toBeGreaterThan(first.x + 4);
    const bounds = await frame.locator("#app").boundingBox();
    // The shared card header takes two lines at 320px.
    expect(bounds.height).toBeLessThan(440);
    expect(bounds.width).toBeLessThanOrEqual(width);
    await reader.tap();
    await expect(play).toHaveAccessibleName("Play");
    // This script is the built-in sample. It is the one text a tap selects, so typing replaces it.
    expect(await caret()).toEqual([0,script.length,script.length]);
    await editor.press("Escape");
    const rect = await wave.boundingBox();
    for(const x of [2, rect.width - 2]){
      await page.mouse.move(rect.x+x,rect.y+20);
      const tip = frame.locator("#v-tip.show");
      await expect(tip).toBeVisible();
      await expect(tip).toHaveCSS("background-color", accent);
      const box = await tip.boundingBox();
      expect(box.y).toBeGreaterThanOrEqual(rect.y);
      expect(box.x).toBeGreaterThanOrEqual(rect.x - 1);
      expect(box.x+box.width).toBeLessThanOrEqual(rect.x+rect.width+1);
    }
    await reader.tap();
    await expect(frame.getByRole("button",{name:"Send text to chat"})).toBeVisible();
    await editor.press("Escape");
    await expect(frame.locator("#v-actions")).toBeHidden();
    expect(await page.evaluate(()=>window.sent)).toEqual([]);
    await openVoiceLibrary(frame);
    await expect(frame.locator('main[data-panel="home"]')).toBeVisible();
  });
}

test("@voice @mcp @compact-player speed stays under the same finger through every rate", async ({page, request}) => {
  await page.setViewportSize({width: 390, height: 740});
  await connect(page, request);
  const frame = page.frameLocator("iframe");
  const speed = frame.locator("#v-speed");
  const play = frame.locator("#v-playBtn");
  await expect(speed).toBeVisible();
  for (const playing of [false, true]) {
    if (playing) {
      await play.tap();
      await expect(play).toHaveAccessibleName("Pause");
    }
    const box = await speed.boundingBox();
    for (const value of ["1.25×", "1.5×", "0.8×", "1×"]) {
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
      await expect(speed).toHaveText(value);
      await expect(speed).toHaveAccessibleName("Playback speed: " + value);
      await expect(frame.locator("#v-rate")).toBeHidden();
      expect(await speed.getAttribute("title")).toBeNull();
      expect(await speed.boundingBox()).toEqual(box);
    }
  }
});

for (const failure of ["download", "startup"]) test("@connectors @voice Grok Bot keeps a full article playable after failed " + failure, async ({page, request}) => {
  const text = Array.from({length: 36}, (_, i) =>
    `On day ${i + 1}, we walked down to the river and watched the morning mist lift from the water.`).join(" ");
  await page.setViewportSize({width: 390, height: 844});
  await connect(page, request, false, "Grok Bot", null, "script-src 'unsafe-inline' https:; frame-src 'none'", true);
  await page.route("https://tooldrawer.app/kokoro-local-*.js", async route => {
    if (failure === "download") return route.abort();
    await route.fulfill({response: await request.get(new URL(route.request().url()).pathname)});
  });
  const result = await rpc(request, "tools/call", {name: "read_aloud", arguments: {text}});
  await page.evaluate(params => document.querySelector("iframe").contentWindow.postMessage({
    jsonrpc: "2.0", method: "ui/notifications/tool-result", params,
  }, "*"), result);
  const frame = page.frameLocator("iframe");
  await expect(frame.locator("#v-reader")).toHaveText(text);
  await frame.locator("body").evaluate(() => {
    window.spoken = [];
    window.Worker = class { constructor() { throw Error("Worker unavailable"); } };
    const synth = new EventTarget();
    synth.getVoices = () => [{localService: true, lang: "en-US", name: "Local"}];
    synth.speak = u => { window.spoken.push(u.text); window.last = u; u.onstart(); };
    synth.cancel = () => {};
    Object.defineProperty(window, "speechSynthesis", {value: synth});
    Object.defineProperty(window, "SpeechSynthesisUtterance", {value: class {constructor(t) {this.text = t;}}});
  });
  await frame.locator("#v-playBtn").click();
  const alt = frame.locator("#v-alternate");
  await expect(alt).toBeVisible();
  await expect(alt.locator("a")).toHaveAttribute("href", "https://tooldrawer.app/voice");
  await alt.getByRole("button", {name: "Copy text"}).click();
  expect(await alt.evaluate(() => window.copied)).toBe(text);
  const listen = alt.locator(".preview");
  await listen.click();
  const parts = await alt.evaluate(() => {
    for (let i = 0; i < 100; i++) {
      const prev = window.last;
      prev.onend();
      if (prev === window.last) break;
    }
    return window.spoken;
  });
  expect(parts.join(" ")).toBe(text);
  expect(Math.max(...parts.map(s => s.length))).toBeLessThanOrEqual(220);
  await listen.click();
  await listen.click();
  await alt.evaluate(() => window.last.onend());
  expect(await alt.evaluate(() => window.spoken.length)).toBe(parts.length + 1);
  expect(await page.evaluate(() => [window.opened, window.sent])).toEqual([[], []]);
});

test("@e2e @connectors @voice simulated Grok Bot iPhone preserves the article when the inline runtime cannot load", async ({page,request}) => {
  const downloads = [];
  page.on("request", r => { if (/kokoro-local|models\.tooldrawer|\.wasm/.test(r.url())) downloads.push(r.url()); });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "userAgent", {value: "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)"});
    Object.defineProperty(navigator, "gpu", {value: undefined});
    const synth = new EventTarget();
    synth.getVoices = () => [{name:"Samantha",lang:"en-US",localService:true}];
    window.spoken = [];
    synth.speak = u => { window.spoken.push(u.text); u.onstart(); u.onend(); };
    Object.defineProperty(window, "speechSynthesis", {value:synth});
    Object.defineProperty(window, "SpeechSynthesisUtterance", {value:class {constructor(t){this.text=t}}});
  });
  const text = (await (await import("node:fs/promises")).readFile(new URL("../../scripts/iphone-voice/river.txt",import.meta.url),"utf8")).trim();
  await connect(page,request,false,"Grok Bot",null,"script-src 'unsafe-inline' https:; frame-src 'none'",true);
  const events = await capture(page);
  const panel = page.frameLocator("iframe");
  await openVoiceLibrary(panel);
  await panel.getByText("Device & privacy").click();
  await panel.getByRole("checkbox", { name: /Share tool use/ }).check();
  const result = await rpc(request,"tools/call",{name:"read_aloud",arguments:{text}});
  await page.evaluate(params=>document.querySelector("iframe").contentWindow.postMessage({
    jsonrpc:"2.0",method:"ui/notifications/tool-result",params,
  },"*"),result);
  const f=page.frameLocator("iframe");
  await expect(f.locator("#v-reader")).toHaveText(text);
  // A failed preload can be cached as a failure or retried once by the actual script.
  await expect.poll(() => downloads.length).toBe(1);
  expect(downloads[0]).toMatch(/^https:\/\/tooldrawer\.app\/kokoro-local-[0-9a-f]{12}\.js$/);
  await f.locator("#v-playBtn").click();
  const listen=f.getByRole("button",{name:/Listen with Samantha/});
  await expect(listen).toBeInViewport();
  expect(await listen.evaluate(el=>el.getBoundingClientRect().top<document.querySelector("#v-reader").getBoundingClientRect().top)).toBe(true);
  expect(await listen.evaluate(()=>window.spoken)).toEqual([]);
  await listen.click();
  expect(await listen.evaluate(()=>window.spoken.join(" "))).toBe(text.replace(/\s+/g," "));
  expect(await page.evaluate(()=>[window.opened,window.sent])).toEqual([[],[]]);
  expect(downloads.length).toBeLessThanOrEqual(2);
  expect(new Set(downloads).size).toBe(1);
  const alt = f.locator("#v-alternate");
  const parts = await alt.evaluate(() => window.spoken);
  expect(parts.length).toBeGreaterThan(1);
  expect(Math.max(...parts.map(s => s.length))).toBeLessThanOrEqual(220);
  await alt.evaluate(() => {
    window.spoken = [];
    speechSynthesis.speak = u => {
      window.spoken.push(u.text);
      u.onstart();
      if (window.spoken.length === 2) { u.onerror(); u.onend(); }
      else u.onend();
    };
  });
  await listen.click();
  await alt.getByRole("button", { name: "Continue listening" }).click();
  expect(await alt.evaluate(() => window.spoken)).toEqual([parts[0], parts[1], ...parts.slice(1)]);
  await alt.getByRole("button", { name: "Open article in browser" }).click();
  await expect.poll(() => page.evaluate(() => window.opened.length)).toBe(1);
  const link = new URL(await page.evaluate(() => window.opened[0]));
  expect(link.searchParams.has("text")).toBe(false);
  expect(new URLSearchParams(link.hash.slice(1)).get("text")).toBe(text);
  await f.locator("#v-reader").click();
  await f.locator("#v-editor").fill("Private edit");
  await f.locator("#v-editor").press("Escape");
  await expect(alt.getByText("Open article in browser")).toHaveCount(0);
  await alt.getByText("Copy text").click();
  expect(await alt.evaluate(() => window.copied)).toBe("Private edit");
  await expect.poll(() => events.filter(e => e.event === "control" && e.surface === "panel").map(e => e.action))
    .toEqual(expect.arrayContaining(["voice.device_listen", "voice.device_open_article", "voice.device_copy_text"]));
  expect(events.every(e => validEvent(structuredClone(e)))).toBe(true);
  expect(JSON.stringify(events)).not.toContain("Private edit");
  const site = await page.context().newPage();
  await site.goto(link.pathname + link.search + link.hash);
  await expect(site.locator("#v-reader")).toHaveText(text);
  expect(new URL(site.url()).hash).toBe("");
  await site.goto("/health");
  await site.goto(link.pathname + link.hash.slice(0,-100));
  await expect(site.locator("#hostStatus")).toContainText("shortened");
  await expect(site.locator("#v-reader")).not.toContainText(text.slice(0,50));
  await site.close();
});

test("@connectors @voice Grok Bot iPhone reads custom text with the selected voice inside the main player", async ({page,request}) => {
  test.setTimeout(300000);
  const text = "The river is open again after many years of waiting, and the first fish returned on a sunny morning in June. The children plan to return next year. A yellow boat crossed the lake.";
  await page.addInitScript(() => {
    Object.defineProperty(navigator,"userAgent",{value:"iPhone"});
    Object.defineProperty(navigator,"gpu",{value:undefined});
    Object.defineProperty(crypto,"subtle",{value:undefined});
    Object.defineProperty(window,"speechSynthesis",{value:undefined});
  });
  const worker=await memoryWorker();
  const scripts=[], weights=[];
  page.on("request", r => { if (r.url().startsWith("https://models.tooldrawer.app/")) weights.push(r.url()); });
  await connect(page,request,true,"Grok Bot",null,"script-src 'unsafe-inline' https://tooldrawer.app; worker-src 'none'; media-src data:; frame-src 'none'",true,undefined,async route => {
    const req = route.request();
    intercepted.add(req);
    const res = await worker.post("/api/panel-events",req.postDataJSON(),req.headers());
    expect(res.status).toBe(202);
    await route.fulfill({status:202,headers:Object.fromEntries(res.headers),body:""});
  });
  await page.route("https://tooldrawer.app/kokoro-local-*.js", async route => {
    scripts.push(route.request().resourceType());
    await route.fulfill({response:await request.get(new URL(route.request().url()).pathname)});
  });
  const result=(await (await worker.post("/mcp",{jsonrpc:"2.0",id:1,method:"tools/call",
    params:{name:"read_aloud",arguments:{text,voice:"am_michael"}}})).json()).result;
  await page.evaluate(params=>document.querySelector("iframe").contentWindow.postMessage({
    jsonrpc:"2.0",method:"ui/notifications/tool-result",params,
  },"*"),result);
  const frame=page.frameLocator("iframe"), play=frame.locator("#v-playBtn");
  await expect(frame.locator("#v-reader")).toHaveText(text);
  await expect(frame.locator("#v-voiceMeta")).toContainText("Michael");
  await expect.poll(()=>scripts).toEqual(["script"]);
  expect(weights).toEqual([]);
  await frame.locator("body").evaluate(()=>{
    const original=HTMLMediaElement.prototype.play;
    window.takes=[];
    HTMLMediaElement.prototype.play=function(){
      if(this.src.startsWith("data:audio/wav") && this.src.length>1000) {
        window.sound=this;
        window.takes.push(this.src);
      }
      return original.call(this);
    };
  });
  // The chat provides the article. The person selects it all and types over it before Play.
  const typed = "The yellow school bus stopped at the park.";
  await frame.locator("#v-reader").tap();
  const editor = frame.locator("#v-editor");
  await expect(editor).toBeFocused();
  await editor.press("ControlOrMeta+a");
  await editor.pressSequentially(typed);
  await expect(editor).toHaveValue(typed);
  await expect.poll(()=>scripts.length).toBe(1);
  expect(weights).toEqual([]);
  await play.tap();
  await expect(frame.locator("#v-reader")).toHaveText(typed);
  await expect(frame.locator("#v-waveBox")).toBeVisible({timeout:120000});
  const spoken = await frame.locator("body").evaluate(() => window.sound.src);
  const bytes = Buffer.from(spoken.split(",")[1], "base64");
  expect(wav(bytes)).toBeGreaterThan(1);
  await expect.poll(()=>frame.locator("body").evaluate(()=>window.sound.ended)).toBe(true);
  await frame.locator("#v-reader").tap();
  await editor.fill(text);
  await frame.locator("body").evaluate(()=>{ window.takes=[]; window.sound=null; });
  await play.click();
  await expect(frame.locator("#v-reader .sent").first()).toHaveText("The river is open again after many years of waiting,");
  const state=()=>frame.locator("body").evaluate(()=>{
    if(!document.querySelector("#v-alternate").hidden)throw Error(document.querySelector("#v-alternate").innerText);
    return window.sound?.currentTime || 0;
  });
  await expect.poll(state,{timeout:120000}).toBeGreaterThan(.1);
  expect(scripts).toEqual(["script"]);
  await play.click();
  await expect(play).toHaveAccessibleName("Play");
  const at=await state();
  await frame.locator("#v-speed").click();
  await frame.locator("#v-speed").click();
  await page.waitForTimeout(400);
  expect(await state()).toBeCloseTo(at,1);
  await play.click();
  await expect(frame.locator("#v-waveBox")).toBeVisible({timeout:90000});
  await expect.poll(state).toBeGreaterThan(at);
  const clips=await frame.locator("body").evaluate(()=>[window.takes[0],window.sound.src]);
  // Buffering can put multiple sentences into the first clip. Check the
  // actual PCM prefix and the complete passage instead of a fixed time gap.
  const [opening,complete]=clips.map(src=>Buffer.from(src.split(",")[1],"base64"));
  expect(wav(complete)).toBeGreaterThan(10);
  expect(wav(opening)).toBeGreaterThan(1);
  expect(complete.subarray(44,opening.length).equals(opening.subarray(44))).toBe(true);
  expect(await frame.locator("body").evaluate(()=>window.sound.playbackRate)).toBe(1.5);
  const reports = name => worker.rows.filter(row=>row.event===name).map(row=>row.properties);
  await expect.poll(()=>reports("td_voice_load")).toContainEqual(expect.objectContaining({action:"ready",mb:92}));
  const files = models["Kokoro-82M-v1.0-ONNX"].files;
  for (const name of ["onnx/model_quantized.onnx", "voices/am_michael.bin"]) {
    const requests = weights.filter(url => url.includes(files[name].sha256));
    expect(requests).toEqual(["https://models.tooldrawer.app/v1/" + files[name].sha256 + ".bin.gz"]);
  }
  expect(reports("td_voice_load").map(e=>e.action)).toContain("compressed");
  expect(reports("td_voice_load").map(e=>e.action)).not.toContain("buffered");
  expect(reports("td_run_finished")).toContainEqual(expect.objectContaining({
    action:"ready",backend:"javascript",download_ms:expect.any(Number),init_ms:expect.any(Number)}));
  await expect.poll(()=>frame.locator("body").evaluate(()=>window.sound.ended),{timeout:40000}).toBe(true);
  const starts=()=>reports("td_playback").filter(e=>e.action==="started").map(e=>e.run);
  await expect.poll(()=>reports("td_playback").filter(e=>e.action==="ended")).toHaveLength(2);
  expect(starts()).toEqual(reports("td_run_started").map(e=>e.run));
  for (const run of reports("td_run_finished")) if (run.stalls===0) expect(run.stall_ms).toBe(0);
  expect(await page.evaluate(()=>[window.sent,window.opened])).toEqual([[],[]]);
  // Check what the generated WAV says, not just its duration or the text box.
  await page.goto("/transcribe");
  const chooser = page.waitForEvent("filechooser");
  await page.locator("#tx-pickBtn").click();
  await (await chooser).setFiles({ name:"typed.wav", mimeType:"audio/wav", buffer:bytes });
  await expect(page.locator("#tx-output")).toContainText(/yellow.*school.*bus.*park/is,{timeout:120000});
  await page.reload();
  const articlePicker = page.waitForEvent("filechooser");
  await page.locator("#tx-pickBtn").click();
  await (await articlePicker).setFiles({name:"article.wav",mimeType:"audio/wav",buffer:complete});
  await expect(page.locator("#tx-output")).toContainText(/river.*fish.*children.*boat.*lake/is,{timeout:120000});
});

for (const size of [220,221]) test("@connectors @voice T3 opaque frame receives the right preparation hint for " + size + " characters", async ({page,request}) => {
  const frame = await restrictedVoice(page,request,true,true);
  await page.route("https://tooldrawer.app/voice-engine.html*", route => route.fulfill({
    contentType:"text/html",
    body:`<script>
      onmessage = ({ports:[port]}) => {
        port.onmessage = ({data}) => top.postMessage({firstRequest:data.input},"*");
        port.postMessage({started:true,proof:location.hash.slice(1)});
      };
    </script>`,
  }));
  await page.evaluate(()=>addEventListener("message", e=>{ if(e.data?.firstRequest) window.firstRequest ??= e.data.firstRequest; }));
  await frame.locator("#v-reader").click();
  await frame.locator("#v-editor").fill("The river " + "a".repeat(size-10));
  await frame.locator("#v-playBtn").click();
  await expect.poll(()=>page.evaluate(()=>window.firstRequest)).toEqual(size<=220 ? {prepare:true,short:true} : {prepare:true});
  await frame.locator("#v-cancel").click();
});

for (const [host,client,stripped,audit = false] of [["Grok Bot","grok",false,true],["Grok Bot","grok",false],["Grok Bot","grok",true],["Claude","claude",false],["ChatGPT","openai",false],["T3 Code","t3",false]]) test("@telemetry "+host+" signed reports from an opaque iPhone card " +
  (stripped ? "without result metadata" : "with result metadata") + (audit ? " via QA connector" : ""), async ({page,request}) => {
  const endpoint = audit ? "/mcp?td_probe=audit&td_parts=1" : "/mcp";
  const worker = await memoryWorker(endpoint);
  await page.addInitScript(() => Object.defineProperty(navigator, "userAgent", {value:"iPhone"}));
  if (stripped) await page.addInitScript(() => Object.defineProperty(crypto,"randomUUID",{value:undefined}));
  // The product that makes the call and the app rendering it may differ.
  const init = await worker.post(endpoint,{jsonrpc:"2.0",id:1,method:"initialize",
    params:{protocolVersion:"2025-06-18",capabilities:{},clientInfo:{name:"Cursor",version:"1"}}});
  const result = await worker.offer(radio, {"Mcp-Session-Id":init.headers.get("Mcp-Session-Id")});
  const ticket = result._meta["tooldrawer/report"];
  const call = result._meta["tooldrawer/call"];
  if (stripped) delete result._meta;

  const frame = page.frameLocator("iframe");
  expect(ticket).toBeTruthy();
  expect(JSON.stringify(result.structuredContent)).not.toContain(ticket);
  const statuses = [];
  await connect(page,request,false,host,null,"",true,stripped ? ticket : undefined, async route => {
    const req = route.request();
    intercepted.add(req);
    const headers = req.headers();
    expect(headers.origin).toBe("null");
    expect(headers.cookie).toBeUndefined();
    expect(headers.referer).toBeUndefined();
    expect(headers["content-type"]).toBe("text/plain");
    const payload = JSON.parse(req.postData());
    expect(payload.ticket).toBe(ticket);
    const res = await worker.post("/api/panel-events",payload,headers);
    statuses.push(res.status);
    await route.fulfill({status:res.status, headers:Object.fromEntries(res.headers),body:""});
  });
  await page.evaluate(params=>document.querySelector("iframe").contentWindow.postMessage({
    jsonrpc:"2.0",method:"ui/notifications/tool-result",params
  },"*"),result);
  const summary = frame.getByText("Card diagnostics: on",{exact:true});
  await expect(summary).toBeInViewport();
  expect((await summary.boundingBox()).y).toBeLessThan((await frame.locator("#v-reader").boundingBox()).y);
  await summary.click();
  await expect(frame.getByText("Diagnostics on",{exact:true})).toBeVisible();
  await frame.locator("#v-playBtn").click();
  await expect.poll(()=>worker.rows.some(r=>r.event==="td_playback" && r.properties.action==="started")).toBe(true);
  const play = frame.locator("#v-playBtn");
  await expect(play).toHaveAccessibleName("Pause");
  await play.click();
  await play.click();
  await expect.poll(()=>worker.rows.filter(r=>r.event==="td_playback").map(r=>r.properties.action))
    .toEqual(expect.arrayContaining(["paused","resumed"]));
  await play.click();
  await frame.locator("#v-speed").click();
  const wave = frame.locator("#v-wave");
  await wave.press("ArrowRight");
  await wave.press("ArrowLeft");
  const actions = () => worker.rows.filter(r=>r.event==="td_playback").map(r=>r.properties);
  await expect.poll(actions).toEqual(expect.arrayContaining([
    expect.objectContaining({action:"speed",rate_pct:125}),
    expect.objectContaining({action:"seek",direction:"forward",jump_s:1}),
    expect.objectContaining({action:"seek",direction:"backward",jump_s:1}),
  ]));
  expect(actions().every(p=>Number.isInteger(p.position_s) && Number.isInteger(p.elapsed_ms))).toBe(true);
  expect(actions().filter(p=>p.action==="seek")).toHaveLength(2);
  await frame.getByRole("button",{name:"Turn off diagnostics"}).tap();
  await expect(frame.getByText("Diagnostics off",{exact:true})).toBeVisible();
  const before = statuses.length;
  result._meta = (await worker.offer(radio))._meta;
  await page.evaluate(params=>document.querySelector("iframe").contentWindow.postMessage({
    jsonrpc:"2.0",method:"ui/notifications/tool-result",params
  },"*"),result);
  await frame.locator("#v-playBtn").click();
  await page.waitForTimeout(600);
  await expect(frame.getByText("Card diagnostics: off",{exact:true})).toBeVisible();
  expect(statuses).toHaveLength(before);
  const rows = worker.rows.filter(r=>r.event.startsWith("td_"));
  expect(rows.filter(r=>r.event==="td_host" && r.properties.action==="connected")).toHaveLength(1);
  expect(rows.some(r=>r.event==="td_interaction")).toBe(false);
  expect(rows.length).toBeGreaterThan(2);
  expect(rows.every(r=>r.properties.client===client && r.properties.mcp_family==="cursor" && r.properties.basic === true && (!r.properties.call_id || (!stripped && r.properties.call_id === call && ["td_run_started","td_run_finished"].includes(r.event))) && !r.properties.voice_id && ["chrome","safari","firefox","edge","other"].includes(r.properties.browser) && r.properties.surface==="panel" && r.properties.platform==="ios" && r.properties.device_class==="iphone" && typeof r.properties.gpu==="boolean")).toBe(true);
  for (const {properties} of worker.rows) {
    expect(properties.release).toBe(audit ? "local" : "a".repeat(40));
    expect(properties.audit_release).toBe(audit ? "a".repeat(40) : undefined);
  }
  expect(JSON.stringify(rows)).not.toContain(ticket);
  expect(JSON.stringify(rows)).not.toContain("windowsill");
  expect(statuses.every(n=>n===202)).toBe(true);
});

for (const signal of ["globalPrivacyControl","doNotTrack"]) test("@telemetry signed card respects " + signal, async ({page,request}) => {
  await page.addInitScript(key=>Object.defineProperty(navigator,key,{value:key==="doNotTrack" ? "1" : true}),signal);
  const worker = await memoryWorker();
  const result = await worker.offer(radio);
  await connect(page,request,false,"Grok Bot");
  const events = await capture(page);
  await page.evaluate(params=>document.querySelector("iframe").contentWindow.postMessage({
    jsonrpc:"2.0",method:"ui/notifications/tool-result",params
  },"*"),result);
  const frame = page.frameLocator("iframe");
  await expect(frame.getByText("Card diagnostics: off",{exact:true})).toBeVisible();
  await frame.locator("#v-playBtn").click();
  await expect(frame.locator("#v-playBtn")).toHaveAccessibleName("Pause");
  await page.waitForTimeout(600);
  expect(events).toEqual([]);
});

// A persistent, temporary profile can store the real 326 MB base. Chrome's
// private test contexts may have a much smaller per-origin storage quota.
test("@mcp @voice cached Kokoro converts once and the next card reuses verified Q8", async ({request, modelOrigin, baseURL}) => {
  test.skip(!modelOrigin, "Requires QA_MODEL_CACHE=1 and both pinned Kokoro fixtures");
  const { chromium } = await import("@playwright/test");
  const { routeModels } = await import("../../scripts/bench/mcp-perf-serve.mjs");
  const context = await chromium.launchPersistentContext("", {
    baseURL, channel: "chrome", args: ["--mute-audio"], viewport: {width:390, height:844}, hasTouch:true,
  });
  try {
    await context.addInitScript(() => Object.defineProperty(navigator,"gpu",{value:undefined}));
    await routeModels(context, modelOrigin);
    const files = models["Kokoro-82M-v1.0-ONNX"].files;
    const key = "https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/onnx/";
    const fp = files["onnx/model.onnx"], q8 = files["onnx/model_quantized.onnx"];
    const seed = await context.newPage();
    await seed.goto(baseURL + "/health");
    await seed.evaluate(async ([key, url]) => {
      const cache = await caches.open("transformers-cache");
      const response = await fetch(url);
      if (!response.ok) throw Error("Missing FP32 fixture");
      await cache.put(key + "model.onnx", response);
    }, [key, modelOrigin + "/" + fp.sha256 + ".bin"]);
    const weights = [];
    let corrupt = false, firstWav;
    await context.route("https://tooldrawer.app/voice/*.bin", route => {
      weights.push("patch");
      if (corrupt) return route.fulfill({headers:{"access-control-allow-origin":"*"},body:"broken"});
      return route.fulfill({status:302,headers:{"access-control-allow-origin":"*",location:baseURL+new URL(route.request().url()).pathname}});
    });
    // Exact Q8 parity: keep the lossy compact download out of this test.
    const compactUrls = [fp, q8].map(f => "https://models.tooldrawer.app/v1/" + f.compact.sha256 + ".bin");
    await context.route(url => compactUrls.includes(url.href),
      route => route.fulfill({status:404, headers:{"access-control-allow-origin":"*"}}));
    context.on("request", req => {
      if (req.url().startsWith("https:") && ([fp,q8].some(f=>req.url().includes(f.sha256)) ||
          req.url().startsWith(key))) weights.push(req.url());
    });
    const text = "The yellow school bus stopped at the park.";
    const result = await rpc(request, "tools/call", {name:"read_aloud",arguments:{text,voice:"am_michael"}});
    // The host names exercise the UI adapters. Storage is deliberately in
    // one partition here, not shared between real chat applications.
    for (const host of ["Claude", "T3 Code", "ChatGPT"]) {
      corrupt = host === "ChatGPT";
      if (corrupt) {
        await seed.evaluate(async key=>(await caches.open("transformers-cache")).delete(key+"model_quantized.onnx"),key);
        weights.length = 0;
      }
      const page = await context.newPage();
      await connect(page,request,true,host);
      await page.evaluate(params => document.querySelector("iframe").contentWindow.postMessage({
        jsonrpc:"2.0",method:"ui/notifications/tool-result",params,
      },"*"), result);
      const frame = page.frameLocator("iframe");
      await expect(frame.locator("#v-reader")).toHaveText(text);
      await frame.locator("#v-playBtn").click();
      await expect(frame.locator("#v-waveBox")).toBeVisible({timeout:90000});
      await expect.poll(async()=>Number(await frame.locator("#v-wave").getAttribute("aria-valuenow"))).toBeGreaterThan(.05);
      expect(weights).toEqual(corrupt
        ? ["patch","https://models.tooldrawer.app/v1/"+q8.sha256+".bin.gz"] : ["patch"]);
      await frame.locator("#v-wavBtn").click();
      await frame.getByRole("dialog", { name: "Save file" }).getByRole("button", { name: "Save", exact: true }).click();
      await expect.poll(()=>page.evaluate(()=>window.saves.length)).toBe(1);
      const audio = Buffer.from(await page.evaluate(()=>window.saves[0].blob),"base64");
      expect(wav(audio)).toBeGreaterThan(1);
      firstWav ??= audio;
      expect(audio.equals(firstWav)).toBe(true);
      await test.info().attach(host+".wav",{body:audio,contentType:"audio/wav"});
      await page.close();
      const digest = await seed.evaluate(async key=>{
        const hit = await (await caches.open("transformers-cache")).match(key+"model_quantized.onnx");
        if (!hit) return null;
        return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",await hit.arrayBuffer())),
          b=>b.toString(16).padStart(2,"0")).join("");
      },key);
      expect(digest).toBe(q8.sha256);
    }
  } finally { await context.close(); }
});

test("@voice @mcp @telemetry a ChatGPT card sends basic diagnostics by default: panel handshake, mode and playback, never the script", async ({page,request}) => {
  // Simulated host only. The real Worker runs in memory and keeps its rows here.
  const {rows, offer, ingest} = await memoryWorker();
  await connect(page,request,false,"ChatGPT",null,"media-src 'self' https://tooldrawer.app");
  const frame = page.frameLocator("iframe");
  const events = await capture(page);
  const result = await offer(radio);
  expect(result._meta["tooldrawer/report"], "the Worker signs a reporting ticket").toBeTruthy();
  await page.evaluate(params=>document.querySelector("iframe").contentWindow.postMessage({
    jsonrpc:"2.0",method:"ui/notifications/tool-result",params
  },"*"),result);
  await expect(frame.locator("#v-reader")).toHaveText(radio);
  await frame.locator("#v-playBtn").click();
  await expect.poll(()=>events.some(e=>e.event==="playback"&&e.action==="started")).toBe(true);

  // Nobody opted in: every event is basic, travelled with the ticket and passes the schema.
  expect(events.every(e=>e.basic===true && e.surface==="panel" && ticketOf.has(e))).toBe(true);
  expect(events.every(validEvent)).toBe(true);
  const panel = events.filter(e=>e.event==="panel").map(e=>e.action);
  for (const action of ["mount","handshake_ok","mode"]) expect(panel).toContain(action);
  expect(events.find(e=>e.event==="panel"&&e.action==="handshake_ok")).toMatchObject({host_app:expect.any(String),handshake_ms:expect.any(Number)});
  expect(events.find(e=>e.event==="panel"&&e.action==="mode")).toMatchObject({mode:expect.any(String)});
  expect(events.some(e=>"err_msg" in e || "voice_id" in e)).toBe(false);
  // Only the Worker's random call ID, and only on the run's start and finish.
  const call = result._meta["tooldrawer/call"];
  expect(events.filter(e=>"call_id" in e).every(e=>["run_started","run_finished"].includes(e.event) && e.call_id===call)).toBe(true);
  expect(events.some(e=>e.event==="run_started" && e.call_id===call), "the run joins its tool call").toBe(true);
  expect(JSON.stringify(events)).not.toMatch(/windowsill|tiny radio|Nova|af_nova/i);

  // The collector accepts every one of them through the ticketed endpoint.
  await ingest(events);
  expect(rows.filter(r=>r.event.startsWith("td_"))).toHaveLength(events.length);
  expect(JSON.stringify(rows)).not.toMatch(/windowsill|tiny radio/i);
  await test.info().attach("basic-card-events.json",{body:JSON.stringify(events,null,1),contentType:"application/json"});
});

test("@mcp home result opens the library in a simulated Codex host", async ({ page, request }) => {
  const uri = await connect(page, request, false, "Codex", undefined, "", true);
  const result = await rpc(request, "tools/call", {
    name: "open_tool", arguments: { tool_id: "home" },
  }, { "User-Agent": "Codex-local-QA" });
  expect(result._meta.ui.resourceUri).toBe(uri);
  await page.evaluate(params => document.querySelector("iframe").contentWindow.postMessage({
    jsonrpc: "2.0", method: "ui/notifications/tool-result", params,
  }, "*"), result);
  const app = page.frameLocator("iframe");
  await expect(app.locator('main[data-panel="home"]')).toBeVisible();
  // The status is built from text nodes: a bold label, then plain text.
  await expect(app.locator("#statusText")).toHaveText("On device, free");
  await expect(app.locator("#statusText b")).toHaveText("On device");
  await app.getByText("Make a voiceover from a script", { exact: true }).click();
  await expect(app.locator("#v-playBtn")).toBeVisible();
  await expect(app.locator("#statusText b")).toHaveCount(0);
});

for (const large of [false, true]) {
  const action = large ? "delivery.large_file_browser" : "delivery.open_in_browser";
  test("@e2e simulated card: browser handoff for " + action, { tag: "@embedded" }, async ({page, request}) => {
    await connect(page, request, false, large ? "File links" : "Links only", null,
      "script-src 'unsafe-inline' https:; media-src blob: https://tooldrawer.app");
    const events = await capture(page);
    const frame = page.frameLocator("iframe");
    await openVoiceLibrary(frame);
    await frame.getByText("Device & privacy").click();
    await frame.getByRole("checkbox", { name: /Share tool use/ }).check();
    const deliver = async (name, args) => {
      const result = await rpc(request, "tools/call", { name, arguments: args });
      await page.evaluate(params => document.querySelector("iframe").contentWindow.postMessage({
        jsonrpc: "2.0", method: "ui/notifications/tool-result", params,
      }, "*"), result);
    };
    await deliver("read_aloud", { text: radio, voice: "af_nova" });
    await expect(frame.locator("#v-reader")).toHaveText(radio);
    await frame.locator("#v-playBtn").click();
    const save = frame.locator("#v-wavBtn");
    await expect(save).toBeEnabled();
    // Exercise the memory warning without allocating or transferring a 32 MiB recording.
    if (large) await save.evaluate(() => {
      const { get } = Object.getOwnPropertyDescriptor(Blob.prototype, "size");
      Object.defineProperty(Blob.prototype, "size", {
        get() { return this.type.startsWith("audio/") ? 32 * 1024 * 1024 : get.call(this); },
      });
    });
    await save.click();
    const dialog = frame.locator("dialog.host-save");
    await expect(dialog).toContainText(large ? "This 34 MB file needs extra memory." : "This chat app can’t save files");
    await dialog.getByRole("link").last().click();
    await expect.poll(() => page.evaluate(() => window.opened)).toEqual(["https://tooldrawer.app/voice"]);
    await dialog.getByRole("button", { name: large ? "Cancel" : "Close" }).click();
    await expect.poll(() => events.filter(e => e.action === action).length).toBe(1);
    expect(events.some(e => e.action === "host.open_link")).toBe(false);
    if (!large) {
      await deliver("transcribe_audio", {});
      await frame.locator("#tx-pickBtn").click();
      await frame.locator("#tx-err a").click();
      await expect.poll(() => page.evaluate(() => window.opened)).toEqual([
        "https://tooldrawer.app/voice", "https://tooldrawer.app/transcribe",
      ]);
      await expect.poll(() => events.filter(e => e.action === "host.open_link").length).toBe(1);
    }
    expect(await page.evaluate(() => [window.sent, window.saves])).toEqual([[], []]);
    expect(events.every(e => validEvent(structuredClone(e)))).toBe(true);
    expect(JSON.stringify(events)).not.toMatch(/windowsill|https?:\/\//i);
  });
}

for (const corrupt of [false, true]) test("@connectors @voice Grok iPhone progressive Q8 " +
  (corrupt ? "falls back to the original on corrupt weights" : "speaks with only the compact model"), async ({page,request}) => {
  test.skip(process.env.QA_MODEL_CACHE !== "1", "Requires verified Kokoro weights");
  const endpoint = "/mcp?td_probe=audit&td_early=1";
  const worker = await memoryWorker(endpoint);
  const text = "The red kite flew home.";
  const file = models["Kokoro-82M-v1.0-ONNX"].files["onnx/model_quantized.onnx"];
  const asked = [], reports = [];
  await page.addInitScript(() => Object.defineProperty(navigator, "userAgent", {value:"iPhone"}));
  page.on("request", req => {
    if (req.redirectedFrom()) return;
    if (req.url().includes(file.compact.sha256)) asked.push("compact");
    if (req.url().includes(file.sha256)) asked.push("original");
  });
  await connect(page, request, true, "Grok Bot", null,
    "script-src 'unsafe-inline' https://tooldrawer.app; worker-src 'none'; media-src data:; frame-src 'none'", true, undefined, async route => {
      const req = route.request();
      intercepted.add(req);
      const res = await worker.post("/api/panel-events", req.postDataJSON(), req.headers());
      reports.push(...req.postDataJSON().events);
      await route.fulfill({status:res.status, headers:Object.fromEntries(res.headers), body:""});
    });
  await page.route("https://tooldrawer.app/kokoro-local-*.js", async route =>
    route.fulfill({response:await request.get(new URL(route.request().url()).pathname)}));
  if (corrupt) await page.route("https://models.tooldrawer.app/v1/" + file.compact.sha256 + ".bin", route =>
    route.fulfill({headers:{"access-control-allow-origin":"*"}, body:Buffer.alloc(4194304)}));
  const result = (await (await worker.post(endpoint,{jsonrpc:"2.0",id:1,method:"tools/call",
    params:{name:"read_aloud",arguments:{text,voice:"am_michael"}}})).json()).result;
  expect(result._meta["tooldrawer/report"]).toContain(".audit.early.");
  await page.evaluate(params => document.querySelector("iframe").contentWindow.postMessage({
    jsonrpc:"2.0",method:"ui/notifications/tool-result",params,
  },"*"),result);
  const frame = page.frameLocator("iframe");
  await expect(frame.locator("#v-reader")).toHaveText(text);
  expect(asked).toEqual([]);
  await frame.locator("body").evaluate(() => {
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function() {
      if (this.src.startsWith("data:audio/wav") && this.src.length > 1000) window.tone = this;
      return play.call(this);
    };
  });
  await frame.locator("#v-playBtn").tap();
  await expect.poll(() => asked.length, {timeout:15000}).toBe(corrupt ? 2 : 1);
  await expect.poll(() => frame.locator("body").evaluate(() => window.tone?.currentTime || 0),
    {timeout:120000}).toBeGreaterThan(0);
  const src = await frame.locator("body").evaluate(() => window.tone.src);
  expect(wav(Buffer.from(src.split(",")[1],"base64"))).toBeGreaterThan(1);
  expect(asked).toEqual(corrupt ? ["compact","original"] : ["compact"]);
  if (!corrupt) await expect.poll(() => reports.some(e => e.compact === "used")).toBe(true);
});

test("@mcp @transcribe @telemetry ChatGPT card routed to transcribe emits no voice/kokoro adapter capability", async ({ page, request }) => {
  await page.context().addInitScript(() => {
    window.__adapterRequests = 0;
    const adapter = { info: { vendor: "Apple" }, features: new Set(["shader-f16"]), limits: { maxBufferSize: 2 ** 31 }, isFallbackAdapter: false };
    Object.defineProperty(Navigator.prototype, "gpu", {
      configurable: true,
      get: () => ({
        requestAdapter: async () => { window.__adapterRequests++; return adapter; },
      }),
    });
  });
  const { post, offer } = await memoryWorker();
  await connect(page, request, false, "ChatGPT");
  const events = await capture(page);
  const frame = page.frameLocator("iframe");

  const txResp = await post("/mcp", { jsonrpc: "2.0", id: "tx-1", method: "tools/call", params: { name: "transcribe_audio", arguments: {} } });
  const txResult = (await txResp.json()).result;
  expect(txResult._meta["tooldrawer/report"]).toBeTruthy();
  await page.evaluate(params => document.querySelector("iframe").contentWindow.postMessage({
    jsonrpc: "2.0", method: "ui/notifications/tool-result", params,
  }, "*"), txResult);

  await expect(frame.locator('main[data-panel="transcribe"]')).toBeVisible();
  await expect.poll(() => events.some(e => e.event === "capability" && e.action === "snapshot"), { timeout: 15_000 }).toBe(true);
  expect(await frame.locator("body").evaluate(() => window.__adapterRequests)).toBe(0);
  expect(events.filter(e => e.event === "capability" && e.action === "adapter")).toEqual([]);
  expect(events.every(e => validEvent(structuredClone(e)))).toBe(true);

  // Switching to read_aloud on the same card probes WebGPU once and tags it voice/kokoro.
  const voiceResult = await offer(radio);
  await page.evaluate(params => document.querySelector("iframe").contentWindow.postMessage({
    jsonrpc: "2.0", method: "ui/notifications/tool-result", params,
  }, "*"), voiceResult);
  await expect(frame.locator("#v-reader")).toHaveText(radio);
  await expect.poll(() => events.some(e => e.event === "capability" && e.action === "adapter"), { timeout: 15_000 }).toBe(true);
  expect(await frame.locator("body").evaluate(() => window.__adapterRequests)).toBe(1);
  const adapters = events.filter(e => e.event === "capability" && e.action === "adapter");
  expect(adapters).toHaveLength(1);
  expect(adapters[0]).toMatchObject({ tool: "voice", model_id: "kokoro", gpu_adapter: true, gpu_vendor: "apple" });
});

test("@mcp @transcribe ChatGPT CSP blocking blob media replays via Web Audio without MediaError", async ({ page, request }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  const { post } = await memoryWorker();
  await connect(page, request, true, "ChatGPT", null, "media-src 'self' https://tooldrawer.app");
  const events = await capture(page);
  const frame = page.frameLocator("iframe");

  const txResp = await post("/mcp", { jsonrpc: "2.0", id: "tx-2", method: "tools/call", params: { name: "transcribe_audio", arguments: {} } });
  const txResult = (await txResp.json()).result;
  expect(txResult._meta["tooldrawer/report"]).toBeTruthy();
  await page.evaluate(params => document.querySelector("iframe").contentWindow.postMessage({
    jsonrpc: "2.0", method: "ui/notifications/tool-result", params,
  }, "*"), txResult);

  const panel = frame.locator('main[data-panel="transcribe"]');
  await expect(panel).toBeVisible();
  await panel.locator("#tx-sampleBtn").click();
  await expect(panel.locator("#tx-output")).toContainText(/my fellow americans/i, { timeout: 120_000 });
  await expect.poll(() => events.some(e => e.event === "run_finished" && e.tool === "transcribe" && e.action === "ready"), { timeout: 10_000 }).toBe(true);

  // CSP blocked blob: on <audio>, so review player switched to Web Audio without MediaError or hiding.
  const listen = panel.locator("#tx-listen");
  await expect(listen).toBeVisible();
  await expect(panel.locator("#tx-err")).toBeHidden();
  await expect.poll(() => panel.locator("#tx-original").evaluate(el => el.hasAttribute("src"))).toBe(false);
  expect(events.filter(e => e.event === "error" && e.action === "playback")).toEqual([]);

  // Play, verify active state and advancing position, seek via ArrowRight, and pause.
  const play = panel.locator("#tx-play");
  const seek = panel.getByRole("slider", { name: "Recording position" });
  await play.click();
  await expect(play).toHaveClass(/\bplaying\b/);
  await expect(play).toHaveAccessibleName("Pause recording");
  await expect.poll(() => seek.evaluate(el => el.valueAsNumber), { timeout: 10_000 }).toBeGreaterThan(0.1);

  await seek.focus();
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => seek.evaluate(el => el.valueAsNumber)).toBeGreaterThan(4.5);
  await expect(panel.locator("#tx-listen > span")).toHaveText(/^0:0[0-6]$/);

  await play.click();
  await expect(play).not.toHaveClass(/\bplaying\b/);
  await expect(play).toHaveAccessibleName("Play recording");
  expect(events.filter(e => e.event === "error" && e.action === "playback")).toEqual([]);
});
