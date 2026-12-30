import { test, expect, rpc, fits, download, wav, localMedia } from "./fixture.mjs";
import { toolById } from "../../src/tools/registry.js";
import { AGENT_COMMANDS } from "../../src/connectors.js";
import { websiteApps } from "../../src/website.js";

const apps = Object.keys(websiteApps).map(toolById);

test("@site the website checks video support before opening a picker or downloading a sample", async ({ page }) => {
  await page.addInitScript(() => { delete globalThis.VideoEncoder; });
  let pickers = 0;
  page.on("filechooser", () => pickers++);
  for (const id of ["edit-video", "add-captions", "reframe-video"]) {
    await page.goto("/" + id);
    const panel = page.locator(`main[data-panel="${id}"]`);
    const verb = id === "reframe-video" ? "reframe" : "edit";
    for (const control of [panel.locator(".pick"), panel.getByRole("button", { name: "Try a sample" })]) {
      await control.click();
      await expect(panel.locator(".note")).toHaveText(`This browser can't ${verb} video. Use Chrome on a computer.`);
    }
  }
  expect(pickers).toBe(0);
});

test("@site @mobile setup dialog copies the connector and the text pages fit", async ({ page }) => {
  const modal = page.locator("#addModal");
  await page.goto("/voice#add-claude");
  await page.reload();
  await expect(modal.getByRole("tab", { name: "Claude", selected: true })).toBeVisible();
  await expect(modal.locator("#cliList")).toBeHidden();
  await modal.locator("summary", { hasText: "Coding agents" }).press("Enter");
  const copies = modal.locator("#cliList [data-copy]");
  await expect(copies).toHaveCount(AGENT_COMMANDS.length);
  for (const [i, { cmd }] of AGENT_COMMANDS.entries()) {
    await copies.nth(i).click();
    await expect.poll(() => page.evaluate(() => window.copied)).toBe(cmd);
  }
  await page.keyboard.press("Escape");
  await expect(modal).toBeHidden();
  for (const path of ["/docs", "/privacy", "/terms"]) {
    expect((await page.goto(path)).ok()).toBe(true);
    await expect(page.locator("h1").first()).toBeVisible();
    await fits(page);
  }
});

test("@site @desktop keyboard search, switch through all seven website apps and escape", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/voice");
  await page.keyboard.press("Control+k");
  const search = page.locator("#drawerSearch");
  await search.fill("no-such-tool");
  await expect(page.locator("#drawerList h3")).toHaveText("No clear match for this request.");
  await expect(page.locator("button.dr-item:visible")).toHaveCount(apps.length);
  await search.fill("upscale");
  await search.press("Enter");
  await expect(page).toHaveURL(/\/upscale$/);
  for (const tool of apps) {
    await page.locator("#toolSwitch").click();
    await expect(page.locator(".dr-item b")).toHaveText(Object.values(websiteApps));
    await expect(page.locator(".dr-cat")).toHaveCount(4);
    await search.fill(websiteApps[tool.id]);
    await expect(page.locator(".dr-item").first()).toHaveAttribute("data-tool", tool.id);
    await page.locator('.dr-item[data-tool="' + tool.id + '"]').click();
    await expect(page).toHaveURL(new RegExp(tool.path + "$"));
    await expect(page.locator("main:visible")).toHaveCount(1);
    await expect(page.locator("#toolSwitchName")).toHaveText(websiteApps[tool.id]);
    await expect(page.locator("#intro h1")).toHaveAccessibleName(websiteApps[tool.id]);
    const guide = page.locator("#tool-guide");
    await expect(guide).toHaveAttribute("data-tool", tool.id);
    const icon = page.locator("#toolSwitchIcon img");
    await expect(icon).toHaveAttribute("src", "/art/tools/" + tool.id + ".svg");
    await icon.evaluate(el => el.decode());
    const help = page.getByRole("button", { name: "How it works" });
    await expect(guide).toBeHidden();
    await help.click();
    await expect(page.locator("#tx-help")).toBeVisible();
    await expect(guide).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(guide).toBeHidden();
    await expect(help).toBeFocused();
  }
  await page.locator("#toolSwitch").click();
  await page.keyboard.press("Escape");
  await expect(search).toBeHidden();
});

test("@transcribe protect corrections when changing recordings and restore replay after a failed replacement", async ({ page }) => {
  await page.goto("/transcribe");
  await page.locator("#tx-sampleBtn").click();
  const output = page.locator("#tx-output"), file = page.locator("#tx-file"), editor = page.locator("#tx-editor");
  await expect(output).toContainText(/my fellow Americans/i, { timeout: 120_000 });
  const original = await page.locator("#tx-original").getAttribute("src");
  const dialog = page.getByRole("dialog", { name: "Unsaved edits" });
  const corrected = "The garden opens at seven.";
  await page.locator("#tx-edit").click();
  await editor.fill(corrected);
  await file.setInputFiles({ name: "empty.wav", mimeType: "audio/wav", buffer: Buffer.alloc(0) });
  await expect(page.locator("#tx-err")).toContainText("This file is empty. Choose another copy. Your previous transcript is still here.");
  await expect(dialog).toBeHidden();
  await expect(editor).toHaveValue(corrected);
  await expect(page.locator("#tx-original")).toHaveAttribute("src", original);
  await file.setInputFiles("public/examples/story.mp4");
  await expect(dialog.getByRole("button", { name: "Keep editing" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(editor).toHaveValue(corrected);
  // Let a cancelled read finish late. It must not reset the draft or player.
  await page.evaluate(() => {
    const read = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = function () {
      if (this.name !== "slow.wav") return read.call(this);
      return new Promise(resolve => { window.finishRead = () => resolve(read.call(this)); });
    };
  });
  await file.setInputFiles({ name: "slow.wav", mimeType: "audio/wav", buffer: Buffer.from("slow") });
  await dialog.getByRole("button", { name: "Replace transcript" }).click();
  await page.waitForFunction(() => window.finishRead);
  await page.locator("#tx-cancel").click();
  await page.evaluate(() => window.finishRead());
  await expect(editor).toHaveValue(corrected);
  await page.locator("#tx-edit").click();
  await file.setInputFiles({ name: "broken.mp3", mimeType: "audio/mpeg", buffer: Buffer.from("broken") });
  await dialog.getByRole("button", { name: "Replace transcript" }).click();
  await expect(page.locator("#tx-err")).toContainText("Your previous transcript is still here.");
  await expect(output).toHaveText(corrected);
  await expect(page.locator("#tx-original")).toHaveAttribute("src", original);
  await page.locator("#tx-play").click();
  await expect.poll(() => page.locator("#tx-original").evaluate(a => a.currentTime)).toBeGreaterThan(0);
  await page.locator("#tx-play").click();
  // Start over would lose the correction too.
  await page.getByRole("button", { name: "Start over" }).click();
  await expect(dialog).toContainText("Start over and lose this transcript?");
  await dialog.getByRole("button", { name: "Keep editing" }).click();
  await page.locator("#tx-copyBtn").click();
  await expect.poll(() => page.evaluate(() => window.copied)).toBe(corrected);
  expect((await download(page, page.locator("#tx-txtBtn"), /\.txt$/)).toString().trim()).toBe(corrected);
  await file.setInputFiles("public/examples/story.mp4");
  await expect(output).toContainText(/red kite flew across the sky/i, { timeout: 120_000 });
  await expect(page.locator("#tx-original")).not.toHaveAttribute("src", original);
  await expect(page.locator("#tx-err")).toBeHidden();
});

test("@transcribe bad file, cancel, retry, copy and TXT", async ({ page }) => {
  await page.goto("/transcribe");
  const file = page.locator("#tx-file");
  for (const [name, mimeType] of [["broken.txt", "text/plain"], ["broken.wav", "audio/wav"]]) {
    await file.setInputFiles({ name, mimeType, buffer: Buffer.from("broken") });
    await expect(page.locator("#tx-err")).toBeVisible();
  }
  await page.locator("#tx-sampleBtn").click();
  await page.locator("#tx-cancel").click();
  await expect(page.locator("#tx-result")).toBeHidden();
  await page.locator("#tx-sampleBtn").click();
  const output = page.locator("#tx-output");
  await expect(output).toContainText(/my fellow Americans/i, { timeout: 120_000 });
  await expect(page.locator(".result-example")).toBeHidden();
  await fits(page);
  const text = await output.innerText();
  await page.locator("#tx-copyBtn").click();
  expect(await page.evaluate(() => window.copied)).toBe(text);
  const txt = await download(page, page.locator("#tx-txtBtn"), /\.txt$/);
  expect(txt.toString().trim()).toBe(text);
});

test("@transcribe a blocked model download on the website gives advice that fits the browser", async ({ page }) => {
  const origin = new URL(test.info().project.use.baseURL).origin;
  let blocked = true;
  for (const reason of ["blockedbyclient", "connectionreset"]) {
    await page.unrouteAll();
    await page.route("**/*", route => blocked && new URL(route.request().url()).origin !== origin ? route.abort(reason) : route.fallback());
    await page.goto("/transcribe");
    await page.locator("#tx-file").setInputFiles("public/examples/story.mp4");
    const error = page.locator("#tx-err");
    await expect(error).toBeVisible({ timeout: 90_000 });
    await expect(error).not.toContainText(/in your browser/i);
    await expect(error).toContainText(/try again/i);
    await expect(page.locator("#tx-pickBtn")).toBeEnabled();
  }
  blocked = false;
  await page.locator("#tx-file").setInputFiles("public/examples/story.mp4");
  await expect(page.locator("#tx-output")).toContainText(/red kite flew across the sky/i, { timeout: 120_000 });
  await expect(page.locator("#tx-err")).toBeHidden();
});

test("@transcribe @mic denied permission then simulated recording and stop", async ({ page, context }) => {
  await page.goto("/transcribe");
  await context.grantPermissions([]);
  const record = page.locator("#tx-recBtn");
  await record.click();
  await expect(page.locator("#tx-err")).toBeVisible();
  await context.grantPermissions(["microphone"]);
  await page.evaluate(() => document.fonts.ready);
  const start = await record.boundingBox();
  await record.click();
  await expect(record).toHaveAccessibleName("Stop recording");
  expect(await record.boundingBox()).toEqual(start);
  await expect(page.locator("#tx-recTime")).not.toHaveText("0:00");
  await record.click();
  await expect(page.locator("#tx-result")).toBeVisible({ timeout: 90_000 });
  await expect(record).toBeHidden();
  const take = page.locator("#tx-original");
  await expect(take).toHaveJSProperty("paused", true);
  await page.getByRole("button", { name: "Play recording" }).tap();
  await expect.poll(() => take.evaluate(el => el.currentTime)).toBeGreaterThan(.1);
  // The test microphone only beeps, so there are no words to lose and Start over does not ask.
  await page.locator("#tx-again").click();
  await expect(take).toHaveJSProperty("paused", true);
  await record.click();
  await expect(record).toHaveAccessibleName("Stop recording");
  await page.locator("#tx-cancel").click();
  await expect(record).toHaveAccessibleName("Start recording");
});

test("@mcp @voice real embedded resource, host input, context and tool result", async ({ page, request }) => {
  await page.route("https://tooldrawer.app/**", route => localMedia(route, { examples: true }) ?? route.abort());
  const { resources } = await rpc(request, "resources/list");
  const { contents } = await rpc(request, "resources/read", { uri: resources[0].uri });
  await page.goto("/health");
  await page.setViewportSize({ width: 466, height: 678 });
  await page.setContent("<style>body{margin:0}</style><iframe style='width:100%;height:100vh;border:none'></iframe>");
  await page.evaluate(html => {
    const frame = document.querySelector("iframe");
    window.messages = [];
    window.addEventListener("message", e => {
      if (e.source !== frame.contentWindow || e.data?.jsonrpc !== "2.0") return;
      const { method, params, id } = e.data;
      window.messages.push({ method, params });
      if (id == null) return;
      const result = method === "ui/initialize" ? {
        protocolVersion: params.protocolVersion, hostInfo: { name: "local-qa", version: "1" },
        hostCapabilities: { updateModelContext: { text: {}, structuredContent: {} }, downloadFile: {} }, hostContext: {},
      } : {};
      e.source.postMessage({ jsonrpc: "2.0", id, result }, "*");
    });
    frame.srcdoc = html;
  }, contents[0].text);
  const notify = (method, params) => page.evaluate(([method, params]) =>
    document.querySelector("iframe").contentWindow.postMessage({ jsonrpc: "2.0", method, params }, "*"),
    [method, params]);
  await page.waitForFunction(() => window.messages.some(m => m.method === "ui/notifications/initialized"), null, { timeout: 8000 });
  const app = page.frameLocator("iframe");
  // Keep both clips pending until replacement so a fast recording cannot
  // finish before we exercise cancellation in the embedded player.
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route(/\/(af_heart-draft|am_adam-pitch)\.mp3$/, async route => {
    await held;
    await route.fallback().catch(() => {});
  });
  const text = "The host chose a new story.";
  await notify("ui/notifications/tool-input", { arguments: { text, voice: "af_nova" } });
  await expect(app.locator("#v-reader")).toHaveText(text);
  await expect(app.locator("#v-voiceMeta")).toContainText("Nova");
  await app.locator("#v-reader").click();
  await app.getByRole("button", { name: "Send text to chat" }).click();
  await expect.poll(() => page.evaluate(() =>
    window.messages.find(m => m.method === "ui/update-model-context" && !m.params?._meta?.["tooldrawer/run-outcome"])?.params.structuredContent))
    .toMatchObject({ text, voice: "af_nova" });
  await app.locator("#v-examples").click();
  await app.locator('[data-sample="draft"]').click();
  await app.locator("#v-playBtn").click();
  await expect(app.locator("#v-cancel")).toBeVisible();
  await app.locator('[data-sample="pitch"]').click();
  await app.locator("#v-playBtn").click();
  await expect(app.locator("#v-cancel")).toBeVisible();
  await app.locator('[data-sample="story"]').click();
  release();
  await app.locator("#v-playBtn").evaluate(() => {
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      if (!this.src.startsWith("blob:")) return play.call(this);
      HTMLMediaElement.prototype.play = play;
      return Promise.reject(new DOMException("Blocked", "NotAllowedError"));
    };
  });
  await app.locator("#v-playBtn").click();
  await notify("ui/notifications/tool-result", await rpc(request, "tools/call", {
    name: "read_aloud", arguments: { text, voice: "af_nova" },
  }));
  await expect(app.locator("#v-reader")).toContainText("lighthouse");
  await expect(app.locator("#v-deckLeft")).toHaveText(/Tap Play/, { timeout: 120_000 });
  const play = app.locator("#v-playBtn");
  const src = await play.evaluate(() => player.src);
  await play.click();
  await expect(play).toHaveAccessibleName("Pause");
  for (const [width, height] of [[951, 669], [466, 678]]) {
    const time = await play.evaluate(() => player.currentTime);
    await page.setViewportSize({ width, height });
    await expect.poll(() => play.evaluate(() => player.currentTime)).toBeGreaterThan(time);
    expect(await play.evaluate(() => player.src)).toBe(src);
    await expect(app.locator("#v-voiceMeta")).toContainText("George");
  }
  await expect.poll(() => app.locator("#v-playBtn").evaluate(() =>
    !player.paused && player.currentSrc.startsWith("blob:") && player.currentTime > 0.1)).toBe(true);
  await app.locator("#v-playBtn").click();
  await app.locator("#v-wavBtn").click();
  await app.getByRole("dialog", { name: "Save file" }).getByRole("button", { name: "Cancel" }).click();
  expect(await page.evaluate(() => window.messages.some(m => m.method === "ui/download-file"))).toBe(false);
  await app.locator("#v-wavBtn").click();
  await app.getByRole("dialog", { name: "Save file" }).getByRole("button", { name: "Save", exact: true }).click();
  await page.waitForFunction(() => window.messages.some(m => m.method === "ui/download-file"), null, { timeout: 10000 });
  const file = await page.evaluate(() => window.messages.find(m => m.method === "ui/download-file").params.contents[0].resource);
  expect(file.uri).toMatch(/-george\.wav$/);
  expect(await app.locator("#v-playBtn").evaluate(async () => {
    const bytes = await (await fetch(player.currentSrc)).arrayBuffer();
    const hash = await crypto.subtle.digest("SHA-256", bytes);
    return [...new Uint8Array(hash)];
  })).toEqual([...new Uint8Array(await crypto.subtle.digest("SHA-256", Buffer.from(file.blob, "base64")))]);
  expect(wav(Buffer.from(file.blob, "base64"))).toBeGreaterThan(1);
  const result = await rpc(request, "tools/call", { name: "open_tool", arguments: { tool_id: "cutout" } });
  await notify("ui/notifications/tool-result", result);
  await expect(app.getByRole("main")).toHaveAttribute("data-panel", "cutout");
});

test("@site @connect hosted setup links, URL copy and dismissal in a tool", async ({ page, context }) => {
  const url = "https://tooldrawer.app/mcp";
  // Never visit a real account or change connector settings.
  await context.route("https://chatgpt.com/**", r => r.fulfill({ body: "Mock settings" }));
  for (const path of ["/voice", "/upscale"]) {
    await page.goto(path + "#add-claude");
    const modal = page.locator("#addModal");
    await expect(modal).toBeVisible();
    const link = modal.getByRole("link", { name: /Connect Claude/ });
    const destination = new URL(await link.getAttribute("href"));
    expect(destination.origin + destination.pathname).toBe("https://claude.ai/customize/connectors");
    expect(destination.searchParams.get("modal")).toBe("add-custom-connector");
    expect(destination.searchParams.get("connectorName")).toBe("ToolDrawer");
    expect(destination.searchParams.get("connectorUrl")).toBe(url);
    await modal.getByRole("tab", { name: "ChatGPT" }).click();
    await modal.locator('[data-copy="mcp"]').click();
    await expect.poll(() => page.evaluate(() => window.copied)).toBe(url);
    const [popup] = await Promise.all([
      page.waitForEvent("popup", { timeout: 8000 }),
      modal.getByRole("link", { name: /Open ChatGPT/i }).click(),
    ]);
    await expect(popup).toHaveURL("https://chatgpt.com/plugins");
    await popup.close();
    expect(await page.evaluate(() => window.copied)).toBe(url);
    await page.keyboard.press("Escape");
    await expect(modal).toBeHidden();
  }
});

test("@mobile @connect a missing setup module keeps the draft and offers a new tab", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("/voice");
  await page.locator("#v-editBtn").click();
  const editor = page.locator("#v-editor");
  await editor.fill("Save this idea for later.");
  await page.route("**/chunk-*.js", route => route.abort());
  await page.locator(".topbar [data-open-add]").click();
  const link = page.getByRole("link", { name: "Open setup in a new tab" });
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute("href", "/#add");
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(editor).toHaveValue("Save this idea for later.");
  await expect(page).toHaveURL("/voice");
});

test("@transcribe @mic cancel discards a simulated recording and allows another", async ({ page, context }) => {
  await context.grantPermissions(["microphone"]);
  await page.goto("/transcribe");
  for (let i = 0; i < 2; i++) {
    await page.locator("#tx-recBtn").click();
    await expect(page.locator("#tx-recBtn")).toHaveAccessibleName("Stop recording");
    await expect(page.locator("#tx-browse")).toBeHidden();
    await expect(page.locator("#tx-recTime")).toBeVisible();
    await page.locator("#tx-cancel").click();
    await expect(page.locator("#tx-recBtn")).toHaveAccessibleName("Start recording");
    await expect(page.locator("#tx-result")).toBeHidden();
  }
});

test("@mcp ToolDrawer home links to a page with every tool when the host only returns text", async ({ page, request }) => {
  const result = await rpc(request, "tools/call", {
    name: "open_tool", arguments: { tool_id: "home" },
  }, { "user-agent": "codex-cli/0.178.0" });
  const { webUrl } = JSON.parse(result.content[0].text);
  await page.goto(webUrl);
  await page.locator('#tools a[href="/cutout"]').click();
  await expect(page).toHaveURL(/\/cutout$/);
});
