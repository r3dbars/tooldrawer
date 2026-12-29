import { open, writeFile } from "node:fs/promises";
import { wavFile } from "./helpers/audio.mjs";
import { checkEdited, cleanUp, reopenVideoSample, routeVideoRuntime, savedLength, videoStats, EDIT_VIDEO_READY, EDIT_VIDEO_SAVE, SAVED_NAME } from "./helpers/video.mjs";
import { checkReframed, chooseRight, reframeReady, savedVideo, VERTICAL_NAME, REFRAME_SAVE, WIDE_CLIP } from "./helpers/reframe.mjs";
import { standInRnnoise } from "./rnnoise-stand-in.mjs";
import { directoryIds } from "../../src/edition.js";
import { TOOL_REGISTRY } from "../../src/tools/registry.js";
import plugin from "../../plugin/plugin.json" with { type: "json" };
import { test, expect, wav, localMedia } from "./fixture.mjs";
import { intercepted } from "./capture-metrics.mjs";
import { momentsFromList } from "../../scripts/parity/moments-list.mjs";

// Directory acceptance in a simulated chat host at phone width. Each case loads
// the resource its submission serves (the focused /mcp/claude build for Claude,
// the full /mcp build for the ChatGPT review cases), applies a CSP built only from
// the domains that resource declares, opens the panel from the real tools/call
// result, runs the built-in sample and checks the saved file's contents.
// Signed-in hosts and physical phones need docs/directory-acceptance.md.

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

// QA_DIRECTORY_ORIGIN=https://tooldrawer.app reads the deployed resources and tool
// results instead of the local Worker. Every MCP call and panel request to that origin
// carries X-ToolDrawer-Probe: smoke, and any non-GET request to it is blocked, so
// a production run cannot change anything. The page shell still comes from QA_PORT.
const REMOTE = process.env.QA_DIRECTORY_ORIGIN ? new URL(process.env.QA_DIRECTORY_ORIGIN).origin : "";
const PROBE = { "X-ToolDrawer-Probe": "smoke" };

const HOSTS = {
  claude: { path: "/mcp/claude", ua: "Claude-directory-QA", name: "Claude", platform: "mobile" },
  chatgpt: { path: "/mcp", ua: "ChatGPT-User/1.0 OpenAI directory-QA", name: "ChatGPT", platform: "mobile" },
};

async function rpc(request, host, method, params = {}) {
  const response = await request.post(REMOTE + host.path, {
    headers: { "user-agent": host.ua, ...PROBE }, data: { jsonrpc: "2.0", id: 1, method, params },
  });
  expect(response.ok()).toBe(true);
  const body = await response.json();
  expect(body.error, params.name || method).toBeUndefined();
  return body.result;
}

// A host enforces the declared domains. 'wasm-unsafe-eval' is assumed because
// local models compile WebAssembly; the real sandbox policy needs a signed-in check.
// With QA_MODEL_CACHE=1 the pinned weights redirect to this run's own loopback server, so that one
// address is allowed too. Any other undeclared origin is still refused and fails the test.
let cachedModels = null;
test.beforeEach(({ modelOrigin }) => { cachedModels = modelOrigin; });

// Exercise a host that allows only blob workers, even for declared resource domains.
function policyFor(csp) {
  const resource = csp.resourceDomains.join(" ");
  const connect = [...csp.connectDomains, ...(cachedModels ? [cachedModels] : [])].join(" ");
  return `default-src 'none'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob: ${resource}; ` +
    `style-src 'self' 'unsafe-inline' ${resource}; img-src 'self' data: blob: ${resource}; font-src 'self' data: ${resource}; ` +
    `media-src 'self' data: blob: ${resource}; connect-src 'self' data: blob: ${connect}; worker-src blob:; ` +
    `frame-src ${(csp.frameDomains || []).join(" ") || "'none'"}; object-src 'none'; base-uri 'self'`;
}

async function mount(page, request, host) {
  const { resources: [{ uri }] } = await rpc(request, host, "resources/list");
  const { contents: [resource] } = await rpc(request, host, "resources/read", { uri });
  if (host.name === HOSTS.claude.name) expect(resource._meta.ui.domain).toMatch(/^[0-9a-f]{32}\.claudemcpcontent\.com$/);
  else expect(resource._meta.ui.domain).toBe("https://tooldrawer.app");
  const violations = [];
  page.on("console", msg => { if (/Content Security Policy/i.test(msg.text())) violations.push(msg.text()); });
  await page.goto("/health");
  const blocked = [];
  if (REMOTE) await page.route(url => url.origin === REMOTE || url.origin === "https://tooldrawer.app", route => {
    const req = route.request();
    if (req.method() === "POST" && new URL(req.url()).pathname === "/api/panel-events") {
      // Cards with a ticket send basic reports by default. Answer locally so the
      // probe adds no production analytics.
      intercepted.add(req);
      test.info().annotations.push({ type: "held-report", description: "basic card report answered locally" });
      return route.fulfill({ status: 204 });
    }
    if (req.method() !== "GET") {
      blocked.push(req.method() + " " + new URL(req.url()).pathname);
      return route.abort();
    }
    return route.continue({ headers: { ...route.request().headers(), ...PROBE } });
  });
  else {
    await page.route("https://tooldrawer.app/**", route => localMedia(route, { examples: true }) ?? route.fallback());
    await routeVideoRuntime(page, request);
  }
  await page.setContent(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
    <style>body{margin:0}iframe{display:block;width:100%;height:100vh;border:0}</style><iframe></iframe>`);
  await page.evaluate(({ html, policy, host }) => {
    const frame = document.querySelector("iframe");
    Object.assign(window, { methods: [], sent: [], saves: [], heights: [] });
    window.addEventListener("message", event => {
      if (event.source !== frame.contentWindow || event.data?.jsonrpc !== "2.0") return;
      const { method, params, id } = event.data;
      window.methods.push(method);
      if (method === "ui/notifications/size-changed") window.heights.push(params.height);
      if (method === "ui/download-file") window.saves.push(params.contents[0].resource);
      // A run outcome (labels only) is kept apart from what the person shared.
      if (method === "ui/update-model-context") (params?._meta?.["tooldrawer/run-outcome"] ? (window.outcomes ||= []) : window.sent).push(params);
      if (id == null || !method) return;
      const result = method === "ui/initialize" ? {
        protocolVersion: params.protocolVersion, hostInfo: { name: host.name, version: "1" },
        hostCapabilities: { updateModelContext: { structuredContent: {} }, downloadFile: {}, openLinks: {} },
        hostContext: { theme: "light", displayMode: "inline", platform: host.platform },
      } : {};
      event.source.postMessage({ jsonrpc: "2.0", id, result }, "*");
    });
    frame.srcdoc = html.replace("<head>", `<head><meta http-equiv="Content-Security-Policy" content="${policy}">`);
  }, { html: resource.text, policy: policyFor(resource._meta.ui.csp), host: { name: host.name, platform: host.platform } });
  await page.waitForFunction(() => window.methods.includes("ui/notifications/initialized"), null, { timeout: 15000 });
  const app = page.frameLocator("iframe");
  return { uri, app, panel: app.getByRole("main"), violations, blocked };
}

const post = (page, method, params) => page.evaluate(([method, params]) =>
  document.querySelector("iframe").contentWindow.postMessage({ jsonrpc: "2.0", method, params }, "*"), [method, params]);

async function launch(page, request, host, name, args = {}) {
  const ctx = await mount(page, request, host);
  const result = await rpc(request, host, "tools/call", { name, arguments: args });
  expect(result._meta.ui.resourceUri).toBe(ctx.uri);
  const id = name === "open_tool" ? args.tool_id : TOOL_REGISTRY.find(t => t.mcpToolName === name).id;
  expect(result.structuredContent.tab).toBe(id);
  await post(page, "ui/notifications/tool-input", { arguments: args });
  await post(page, "ui/notifications/tool-result", result);
  await expect(ctx.panel).toHaveAttribute("data-panel", id);
  const click = label => ctx.panel.getByRole("button", { name: label, exact: true }).first().click();
  const ready = async (timeout = 180_000) => {
    await expect(ctx.panel.locator("progress")).toBeHidden({ timeout });
    await expect(ctx.panel.locator(".readout .note").first()).toHaveText("");
  };
  // Save through the host after the person confirms. Nothing reaches chat on its own.
  // `timeout` is for a tool that still has to make its file.
  const save = async (label, timeout = 10_000) => {
    const before = await page.evaluate(() => window.saves.length);
    await click(label);
    expect(await page.evaluate(() => window.sent.length), "save must not share with chat").toBe(0);
    await ctx.app.getByRole("dialog", { name: "Save file" }).getByRole("button", { name: "Save", exact: true }).click({ timeout });
    await expect.poll(() => page.evaluate(() => window.saves.length)).toBe(before + 1);
    const file = await page.evaluate(() => window.saves.at(-1));
    await test.info().attach(file.uri.split("/").pop(), file.text != null ? { body: file.text } :
      { body: Buffer.from(file.blob, "base64") });
    return { ...file, bytes: file.blob && Buffer.from(file.blob, "base64") };
  };
  const send = async () => {
    await click("Send to chat");
    await expect.poll(() => page.evaluate(() => window.sent.length)).toBeGreaterThan(0);
    return page.evaluate(() => window.sent.at(-1));
  };
  return { ...ctx, id, click, ready, save, send };
}

async function fitsPhone(page, panel) {
  await expect.poll(() => panel.evaluate(main => [document.documentElement, main]
    .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.tagName))).toEqual([]);
}

async function finish(page, t) {
  await fitsPhone(page, t.panel);
  expect(t.violations, "panel requested an undeclared origin").toEqual([]);
  expect(t.blocked, "panel tried to write to production").toEqual([]);
}

// Pixel checks run in the outer page; decoding needs no network.
async function pngStats(page, base64) {
  return page.evaluate(async data => {
    const img = new Image();
    img.src = "data:image/png;base64," + data;
    await img.decode();
    const ctx = new OffscreenCanvas(img.width, img.height).getContext("2d");
    ctx.drawImage(img, 0, 0);
    const px = ctx.getImageData(0, 0, img.width, img.height).data;
    const alpha = (x, y) => px[(y * img.width + x) * 4 + 3];
    let clear = 0, solid = 0;
    for (let i = 3; i < px.length; i += 4) { if (!px[i]) clear++; if (px[i] >= 240) solid++; }
    return { width: img.width, height: img.height, clear, solid,
      corners: [alpha(0, 0), alpha(img.width - 1, 0), alpha(0, img.height - 1), alpha(img.width - 1, img.height - 1)] };
  }, base64);
}

const focusedCall = id => ({
  name: TOOL_REGISTRY.find(tool => tool.id === id).mcpToolName,
  args: id === "voice" ? { text: "The red kite sailed over the dunes." } : {},
});

test.describe("@directory-acceptance Claude focused edition at 390px", () => {
  test("every edition tool is reachable from the library and each call opens its panel", async ({ page, request }) => {
    const t = await launch(page, request, HOSTS.claude, "open_tool", { tool_id: "home" });
    await expect(t.panel.locator(".lib-open")).toHaveCount(directoryIds.length);
    const found = await rpc(request, HOSTS.claude, "tools/call", { name: "find_tool", arguments: {} });
    expect(found._meta?.ui).toBeUndefined();
    expect(found.structuredContent.readyNow.map(x => x.id).sort()).toEqual([...directoryIds].sort());
    const listed = await rpc(request, HOSTS.claude, "tools/list", {});
    const names = listed.tools.map(tool => tool.name);
    for (const id of directoryIds) {
      const { name, args } = focusedCall(id);
      expect(names).toContain(name);
      await post(page, "ui/notifications/tool-result", await rpc(request, HOSTS.claude, "tools/call", { name, arguments: args }));
      await expect(t.panel, id).toHaveAttribute("data-panel", id);
      await fitsPhone(page, t.panel);
    }
    expect(await page.evaluate(() => window.methods.filter(m => ["ui/update-model-context", "ui/message", "ui/download-file"].includes(m)))).toEqual([]);
    expect(t.violations).toEqual([]);
  });

  for (const [name, reason] of [["redact", "a retired call"], ["clean_audio", "a full-edition audio call"]]) {
    test(`${reason} cannot open an unrelated panel`, async ({ request }) => {
      const response = await request.post(REMOTE + HOSTS.claude.path, {
        headers: { "user-agent": HOSTS.claude.ua, ...PROBE },
        data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: {} } },
      });
      const body = await response.json();
      expect(body.error?.message).toMatch(/unknown tool/i);
      expect(body.result).toBeUndefined();
    });
  }

  for (const id of directoryIds) {
    const { name, args } = focusedCall(id);
    test(`@${id} ${name} sample result and saved file`, { tag: "@required" }, async ({ page, request }) => {
      const t = await launch(page, request, HOSTS.claude, name, args);
      await REVIEW[name](page, t, args.text);
      await finish(page, t);
    });
  }
});

// The five positive review cases submitted to OpenAI in plugin/plugin.json.
async function sampleExport(t, label) {
  test.setTimeout(360_000);
  await t.click("Try a sample");
  await expect(t.panel.getByRole("button", { name: label, exact: true })).toBeEnabled({ timeout: 300_000 });
  return t.save(label);
}

const REVIEW = {
  async find_moments(page, t) {
    const file = await sampleExport(t, "Save list");
    const moments = momentsFromList(file.text ?? file.bytes);
    const length = await t.panel.locator(".fm-video").evaluate(v => v.duration);
    expect(moments.length).toBeGreaterThan(0);
    for (const m of moments) {
      expect(m.start).toBeGreaterThanOrEqual(0);
      expect(m.end).toBeGreaterThan(m.start);
      expect(m.end).toBeLessThanOrEqual(length + 0.01);
    }
  },
  async identify_speakers(page, t) {
    const file = await sampleExport(t, "Save JSON");
    const data = JSON.parse(file.text ?? file.bytes.toString());
    expect(data.speakerCount).toBe(data.speakers.length);
    expect(data.turns.length).toBeGreaterThan(0);
    for (const turn of data.turns) {
      expect(data.speakers.map(s => s.id)).toContain(turn.speakerId);
      expect(turn.end).toBeGreaterThan(turn.start);
    }
  },
  async remove_music(page, t) {
    const voice = await sampleExport(t, "Save voice WAV");
    const music = await t.save("Save music WAV");
    expect(wav(voice.bytes)).toBeGreaterThan(1);
    expect(wav(music.bytes)).toBeCloseTo(wav(voice.bytes), 2);
    expect(voice.bytes.equals(music.bytes)).toBe(false);
  },
  async read_aloud(page, t, script) {
    await expect(t.panel.locator("#v-reader")).toHaveText(script);
    await t.panel.locator("#v-playBtn").click();
    // First use downloads the local voice model, so allow for a cold cache.
    await expect(t.panel.getByRole("button", { name: "Save WAV" })).toBeEnabled({ timeout: 300_000 });
    const file = await t.save("Save WAV");
    expect(file.uri).toMatch(/\.wav$/);
    expect(wav(file.bytes)).toBeGreaterThan(1);
  },
  async cutout(page, t) {
    await t.click("Try a sample");
    await t.ready();
    const file = await t.save("Save transparent PNG");
    const stats = await pngStats(page, file.blob);
    expect(stats.corners).toEqual([0, 0, 0, 0]);
    expect(stats.clear).toBeGreaterThan(1000);
    expect(stats.solid).toBeGreaterThan(1000);
  },
  async transcribe_audio(page, t) {
    await t.panel.locator("#tx-sampleBtn").click();
    await expect(t.panel.locator("#tx-output")).toContainText(/my fellow americans\b.*your country/is, { timeout: 240_000 });
    await t.panel.locator("#tx-edit").click();
    const editor = t.panel.locator("#tx-editor");
    await editor.fill((await editor.inputValue()) + " Reviewed by Robin Vale.");
    await t.panel.locator("#tx-edit").click();
    const file = await t.save("TXT");
    expect(file.text).toMatch(/my fellow americans[\s\S]*Reviewed by Robin Vale\./i);
    const sent = await t.send();
    expect(sent.structuredContent.transcript).toBe(file.text.trim());
  },
  async clean_audio(page, t) {
    await t.click("Try a sample");
    await t.ready();
    const file = await t.save("Save clean WAV");
    expect(wav(file.bytes)).toBeGreaterThan(1);
  },
  async upscale(page, t) {
    await t.click("Try a sample");
    await t.ready();
    const file = await t.save("Save PNG");
    const stats = await pngStats(page, file.blob);
    expect(stats.width).toBe(256 * 4);
    expect(stats.height).toBeGreaterThan(0);
    expect(stats.solid).toBe(stats.width * stats.height);
  },
  async add_captions(page, t) {
    test.setTimeout(EDIT_VIDEO_READY + EDIT_VIDEO_SAVE + 120_000);
    await t.click("Try a sample");
    await t.ready(EDIT_VIDEO_READY);
    await t.click("Karaoke");
    const file = await t.save("Save video", EDIT_VIDEO_SAVE);
    expect(file.uri).toMatch(/-captioned\.(mp4|webm)$/);
    const stats = await videoStats(page, file.bytes);
    expect([stats.width, stats.height]).toEqual([540, 960]);
    expect(stats.duration).toBeCloseTo(4.58, 0);
    expect(stats.speech).toBeGreaterThan(2);
  },
  async edit_video(page, t) {
    test.setTimeout(EDIT_VIDEO_READY + EDIT_VIDEO_SAVE + 120_000);
    await t.click("Try a sample");
    await t.ready(EDIT_VIDEO_READY);
    const original = await cleanUp(t.panel);
    const file = await t.save("Save video", EDIT_VIDEO_SAVE);
    expect(file.uri).toMatch(SAVED_NAME);
    const shown = await savedLength(t.panel);
    checkEdited(await videoStats(page, file.bytes), { original, shown });
  },
  async reframe_video(page, t) {
    await t.click("Try a sample");
    await t.ready();
    await chooseRight(t.panel);
    const file = await t.save("Save video", REFRAME_SAVE);
    expect(file.uri).toMatch(VERTICAL_NAME);
    checkReframed(await savedVideo(page, file.bytes, [1, 6.9, 9]), ["right", "left", "right"]);
  },
};

test.describe("@directory-acceptance ChatGPT review cases at 390px", () => {
  for (const c of plugin.extensions["com.openai"].review.test_cases.positive) {
    test(`@${c.tools_triggered} ${c.description}`, { tag: "@required" }, async ({ page, request }) => {
      const script = c.prompt.match(/“([^”]+)”/)?.[1];
      const args = c.tools_triggered === "read_aloud" ? { text: script } : {};
      const t = await launch(page, request, HOSTS.chatgpt, c.tools_triggered, args);
      await REVIEW[c.tools_triggered](page, t, script);
      await finish(page, t);
    });
  }
});

// The Claude edition is Speech to Text only, so these video workers run on the
// ChatGPT /mcp review path. All three samples skip the analysis worker.
for (const name of ["edit_video", "add_captions", "reframe_video"]) {
  test(`@directory-acceptance @${name.replaceAll("_", "-")} ChatGPT video panel with blob workers only`, { tag: "@required" }, async ({ page, request }) => {
    const t = await launch(page, request, HOSTS.chatgpt, name);
    if (name === "reframe_video") {
      await t.panel.locator('input[type="file"]').setInputFiles(WIDE_CLIP);
      await reframeReady(t.panel);
      const file = await t.save("Save video", REFRAME_SAVE);
      expect(file.uri).toMatch(VERTICAL_NAME);
      checkReframed(await savedVideo(page, file.bytes, [0.5, 2.4, 4]), null, { length: 4.75 });
    } else {
      await REVIEW[name](page, t);
      const workers = [];
      page.context().on("request", req => {
        if (/\/edit-video-runtime\/worker\.js/.test(req.url())) workers.push(req.url());
      });
      await reopenVideoSample(t.panel);
      await t.ready(EDIT_VIDEO_READY);
      if (name === "edit_video") {
        await expect(t.panel.locator(".ev-text")).toContainText(/two more days/i);
      } else {
        await t.click("Edit text");
        await expect(t.panel.locator(".cc-transcript textarea").first()).toHaveValue(/podcast/i);
      }
      expect(workers).toHaveLength(1);
    }
    await finish(page, t);
  });
}

// Clean Up Audio is part of the full connector on both hosts. The focused
// Claude directory above deliberately rejects that call.
for (const host of [{ ...HOSTS.claude, path: "/mcp" }, HOSTS.chatgpt]) {
  test(`@clean-audio long panel ${host.name} compares and saves locally`, async ({ page, request }, testInfo) => {
    test.skip(!!REMOTE, "The local decoder asset must match the locally built panel");
    // Normal runs use a fast two-frame delay and a WAV just over the chat
    // transfer limit. QA_LONG_WAV exercises real RNNoise on two hours of speech.
    const full = process.env.QA_LONG_WAV;
    const seconds = full ? 7200 : 2200;
    test.setTimeout(full ? 600000 : 120000);
    const path = full || testInfo.outputPath("fictional-talk.wav");
    if (!full) {
      const samples = new Int16Array(seconds * 8000);
      for (let i = 0; i < samples.length; i += 7) samples[i] = 3000;
      await writeFile(path, wavFile(samples, 8000));
      await standInRnnoise(page, `export const Rnnoise = { load: async () => ({
        frameSize: 480, createDenoiseState() {
          let held = new Float32Array(480), delayed = held;
          return { processFrame(frame) {
            const next = frame.slice();
            frame.set(delayed);
            delayed = held;
            held = next;
          }, destroy() {} };
        }
      }) };`);
    }
    const { app, panel, click } = await launch(page, request, host, "clean_audio");
    await page.route("https://tooldrawer.app/clean-local-*.js", async route => {
      const path = new URL(route.request().url()).pathname;
      const response = await request.get(path);
      expect(response.headers()["access-control-allow-origin"]).toBe("*");
      await route.fulfill({ response });
    });
    if (host === HOSTS.chatgpt) await panel.evaluate(node => {
      const meta = node.ownerDocument.createElement("meta");
      meta.httpEquiv = "Content-Security-Policy";
      meta.content = "media-src 'none'";
      node.ownerDocument.head.append(meta);
    });
    await panel.locator('input[type=file]').setInputFiles(path);
    await expect(panel.getByRole("button", { name: "Cleaned", exact: true })).toBeVisible({ timeout: full ? 550000 : 60000 });
    const audio = panel.locator(".playback audio");
    await expect.poll(() => audio.evaluate(a => a.duration)).toBe(seconds);
    if (host === HOSTS.chatgpt) await expect(audio).toHaveAttribute("data-stream", "1");
    await audio.evaluate(a => { a.currentTime = a.duration - 9; });
    await click("Play");
    await click("Original");
    await expect.poll(() => audio.evaluate(a => a.currentTime)).toBeGreaterThan(seconds - 8);
    await click("Cleaned");
    await expect.poll(() => audio.evaluate(a => a.currentTime)).toBeGreaterThan(seconds - 7);
    await click("Save clean WAV");
    await expect(app.getByRole("dialog", { name: "Save file" }).getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
    const pending = page.waitForEvent("download");
    await app.getByRole("link", { name: "Download", exact: true }).click();
    const file = await open(await (await pending).path());
    try {
      const bytes = seconds * 48000 * 2;
      expect((await file.stat()).size).toBe(44 + bytes);
      const head = Buffer.alloc(44);
      await file.read(head, 0, head.length, 0);
      expect(head.toString("ascii", 0, 4)).toBe("RIFF");
      expect(head.readUInt32LE(40)).toBe(bytes);
      const end = Buffer.alloc(96000);
      await file.read(end, 0, end.length, bytes + 44 - end.length);
      expect(end.some(Boolean)).toBe(true);
    } finally {
      await file.close();
    }
    expect(await page.evaluate(() => window.saves.length)).toBe(0);
  });
}
