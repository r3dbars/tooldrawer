import { devices } from "@playwright/test";
import { test, expect } from "./fixture.mjs";

// Start away from the default Voice panel so every result has to change the UI.
const calls = [
  ["transcribe_audio", "transcribe", "Transcribe", "Start recording"],
  ["read_aloud", "voice", "Voice", "Send to chat", { text: "A story from chat.", voice: "af_nova" }],
  ["redact", "redact", "Redact", "Review text", { text: "Write to alex@example.org." }],
  ["clean_audio", "clean-audio", "Clean Audio", "Choose a recording"],
  ["cutout", "cutout", "Cutout", "Choose a photo"],
  ["extract", "extract", "Extract", "Choose an image or PDF"],
  ["spreadsheet", "spreadsheet", "Spreadsheet", "Choose receipts or a table"],
  ["caption", "caption", "Caption", "Choose a video"],
  ["audiobook", "audiobook", "Audiobook", "Set up chapters", { text: "Chapter one. The train arrived." }],
  ["clip", "clip", "Clip", "Choose a recording"],
];

async function rpc(request, method, params = {}) {
  const response = await request.post("/mcp", { data: { jsonrpc: "2.0", id: 1, method, params } });
  expect(response.ok()).toBe(true);
  const body = await response.json();
  expect(body.error, params.name || method).toBeUndefined();
  return body.result;
}

async function connect(page, request, models = false) {
  const { resources } = await rpc(request, "resources/list");
  const { uri } = resources[0];
  const { contents } = await rpc(request, "resources/read", { uri });
  await page.goto("/health");
  // The embedded bundle is self-contained. Serve its artwork locally and block model downloads.
  await page.route("**/*", async route => {
    const { pathname } = new URL(route.request().url());
    if (/^\/(art|examples)\/[a-z0-9.-]+$/.test(pathname))
      return route.fulfill({ response: await request.get(pathname) });
    return models ? route.continue() : route.abort();
  });
  await page.setContent(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
    <style>body{margin:0}iframe{display:block;width:100%;height:100vh;border:0}</style><iframe></iframe>`);
  await page.evaluate(html => {
    const frame = document.querySelector("iframe");
    window.methods = [];
    window.saves = [];
    window.sent = [];
    window.addEventListener("message", event => {
      if (event.source !== frame.contentWindow || event.data?.jsonrpc !== "2.0") return;
      const { method, params, id } = event.data;
      window.methods.push(method);
      if (method === "ui/download-file") window.saves.push(params.contents[0].resource);
      if (method === "ui/update-model-context") window.sent.push(params.structuredContent);
      if (id == null) return;
      const result = method === "ui/initialize" ? {
        protocolVersion: params.protocolVersion, hostInfo: { name: "local-qa", version: "1" },
        hostCapabilities: { updateModelContext: { text: {} }, downloadFile: {} }, hostContext: {},
      } : {};
      event.source.postMessage({ jsonrpc: "2.0", id, result }, "*");
    });
    frame.srcdoc = html;
  }, contents[0].text);
  await page.waitForFunction(() => window.methods.includes("ui/notifications/initialized"), null, { timeout: 8000 });
  return uri;
}

for (const [profile, { defaultBrowserType, ...options }] of [
  ["@mobile 320", { viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true }],
  ["@mobile 390", { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }],
  ["@mobile @android 412", devices["Pixel 7"]],
  ["@desktop 1280", devices["Desktop Chrome"]],
]) {
  test.describe(profile, () => {
    test.use(options);
    test("@mcp @embedded direct tool results open accessible panels without sending context", async ({ page, request }) => {
      const uri = await connect(page, request);
      const app = page.frameLocator("iframe");
      const panel = app.getByRole("main");
      for (const [name, id, label, action, args = {}] of calls) {
        await test.step(name, async () => {
          const result = await rpc(request, "tools/call", { name, arguments: args });
          expect(result._meta.ui.resourceUri).toBe(uri);
          expect(result.structuredContent.tab).toBe(id);
          await page.evaluate(params => document.querySelector("iframe").contentWindow.postMessage({
            jsonrpc: "2.0", method: "ui/notifications/tool-result", params,
          }, "*"), result);

          await expect(app.getByRole("button", { name: "Switch tool. " + label + " is open." })).toBeVisible();
          await expect(panel).toHaveCount(1);
          await expect(panel).toHaveAttribute("data-panel", id);
          const control = panel.getByRole("button", { name: action });
          await expect(control).toBeVisible();
          await expect(control).toBeEnabled();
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

// Real inference inside the MCP resource, separately from the quick routing matrix.
for (const [name, id, , , args = {}] of calls.filter(([, id]) => id !== "voice")) {
  test("@mcp @host-output @" + id + " export and explicit handoff", async ({ page, request }) => {
    await connect(page, request, true);
    const result = await rpc(request, "tools/call", { name, arguments: args });
    await page.evaluate(params => document.querySelector("iframe").contentWindow.postMessage({
      jsonrpc: "2.0", method: "ui/notifications/tool-result", params,
    }, "*"), result);
    const app = page.frameLocator("iframe");
    const panel = app.getByRole("main");
    const click = name => panel.getByRole("button", { name, exact: true }).click();
    await expect(panel).toHaveAttribute("data-panel", id);
    if (id === "transcribe") {
      await panel.locator("#tx-sampleBtn").click();
      await expect(panel.locator("#tx-output")).toContainText(/fellow Americans/i, { timeout: 120_000 });
      await panel.locator("#tx-txtBtn").click();
    } else {
      const ready = async () => {
        await expect(panel.locator("progress")).toBeHidden({ timeout: 120_000 });
        await expect(panel.locator(".readout")).toHaveText("");
      };
      await click(id === "redact" ? "Review text" : id === "audiobook" ? "Set up chapters" : "Try a sample");
      await ready();
      if (id === "audiobook") {
        await click("Make audiobook");
        await ready();
      }
      if (id === "caption") await panel.locator(".cue").first().fill("An edited line.");
      if (id === "spreadsheet") await panel.locator("tr").last().locator("input").last().fill("43.21");
      const save = {
        "clean-audio": "Save clean WAV", clip: "Save clip WAV", caption: "Save SRT",
        cutout: "Save transparent PNG", spreadsheet: "Save CSV", extract: "Save TXT",
        redact: "Save TXT", audiobook: "Save WAV",
      };
      await click(save[id]);
    }
    expect(await page.evaluate(() => [window.saves.length, window.sent.length])).toEqual([0, 0]);
    await app.getByRole("button", { name: "Save via chat app" }).click();
    await expect.poll(() => page.evaluate(() => window.saves.length)).toBe(1);
    const file = await page.evaluate(() => window.saves[0]);
    expect(file.uri).toMatch(/^file:\/\/\/.+\.(wav|txt|png|srt|csv)$/i);
    if (file.blob) expect(file.blob.length).toBeGreaterThan(1024);
    else expect(file.text.trim().length).toBeGreaterThan(5);
    expect(await page.evaluate(() => window.sent.length)).toBe(0);
    if (["transcribe", "redact", "caption", "spreadsheet", "extract"].includes(id)) {
      await click("Send to chat");
      await expect.poll(() => page.evaluate(() => window.sent.length)).toBe(1);
      const text = await page.evaluate(() => JSON.stringify(window.sent[0]));
      if (id === "redact") {
        expect(text).not.toContain("alex@example.org");
        expect(file.text).not.toContain("alex@example.org");
      }
      if (id === "caption") expect(text).toContain("An edited line.");
      if (id === "spreadsheet") expect(text).toContain("43.21");
    }
  });
}
