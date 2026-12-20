import { test, expect, rpc, fits, download, wav } from "./fixture.mjs";
import { toolById } from "../../src/tools/registry.js";
import { websiteApps } from "../../src/website.js";

const apps = Object.keys(websiteApps).map(toolById);

test("@site @mobile five full-screen demos and a shortcut to every app", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/?classic=1");
  await page.locator(".welcome[data-drawer]").waitFor();
  await page.evaluate(() => document.fonts.ready);
  const cards = page.locator(".feature");
  await expect(cards).toHaveCount(5);
  for (const card of await cards.all()) {
    const { height } = await card.boundingBox();
    expect(height).toBeGreaterThan(844 * .85);
    expect(height).toBeLessThan(844 * 1.15);
  }
  const tools = page.locator('[aria-controls="tool-menu"]');
  const menu = page.locator("#tool-menu");
  await tools.tap();
  await expect(menu).toBeInViewport({ ratio: 1 });
  await expect(menu.locator("[data-direct]")).toHaveText(Object.values(websiteApps));
  await page.keyboard.press("Escape");
  await expect(tools).toBeFocused();
  await expect(menu).toBeHidden();
  await cards.last().scrollIntoViewIfNeeded();
  await tools.tap();
  await menu.locator('[data-direct="voice"]').tap();
  await expect(page).toHaveURL(/\/voice$/);
  await fits(page);
});

test("@site @mobile landing, search, help, connect and docs", async ({ page }) => {
  await page.goto("/?classic=1");
  await fits(page);
  await expect(page.locator("#story")).toBeHidden();
  await expect(page.locator(".welcome h1")).toHaveText("Give your AI a tool drawer.");
  await page.locator("#toolSearch").fill("make a voiceover");
  await expect(page.locator("a[data-tool-card]:visible")).toHaveAttribute("href", "/voice");
  await page.locator("#clearSearch").click();
  const links = page.locator("a[data-tool-card]");
  expect(await links.evaluateAll(nodes => nodes.map(n => n.pathname)))
    .toEqual(apps.map(t => t.path));
  expect(await links.evaluateAll(nodes => nodes.map(n => n.querySelector("img")?.getAttribute("src")).sort()))
    .toEqual(apps.map(t => "/art/flat/" + t.id + ".svg").sort());
  await page.locator("#toolSearch").fill("no-such-tool");
  await page.locator("#resetSearch").click();
  await expect(page.locator("a[data-tool-card]:visible")).toHaveCount(apps.length);
  await expect(links.locator("h2")).toHaveText(Object.values(websiteApps));
  for (const [id, name] of Object.entries(websiteApps)) {
    await page.locator("#toolSearch").fill(name);
    await expect(page.locator("a[data-tool-card]:visible")).toHaveAttribute("data-tool", id);
  }
  await page.locator("#toolSearch").fill("receipts");
  await expect(page.locator("#drawerEmpty")).toBeVisible();
  await page.locator("#toolSearch").fill("enhancer");
  expect(await page.locator("a[data-tool-card]:visible").evaluateAll(nodes => nodes.map(n => n.pathname)))
    .toEqual(["/clean-audio"]);
  await page.locator('.foot a[href="#how"]').click();
  await expect(page.locator("#how")).toBeInViewport();
  await page.locator("#how [data-open-add]").click();
  const modal = page.locator("#addModal");
  for (const host of ["chatgpt", "claude"]) {
    await modal.locator('[data-setup="' + host + '"]').click();
    await expect(modal).toContainText(host === "claude" ? /Confirm in Claude/i : /Paste it in ChatGPT/i, { useInnerText: true });
    await modal.locator(".choose-again").click();
  }
  await page.keyboard.press("Escape");
  await page.goto("/?atelier=1#add-claude");
  await page.reload();
  await expect(modal.getByRole("tab", { name: "Claude", selected: true })).toBeVisible();
  await expect(modal.locator(".cli")).toBeHidden();
  await modal.getByRole("tab", { name: "Code" }).press("Enter");
  await expect(modal.locator(".cli")).toBeVisible();
  await expect(modal.locator("[data-copy]:visible")).toHaveCount(4);
  for (const copy of await modal.locator("[data-copy]:visible").all()) {
    await copy.click();
    expect(await page.evaluate(() => window.copied)).toContain("/mcp");
  }
  await page.keyboard.press("Escape");
  await expect(modal).toBeHidden();
  for (const path of ["/docs", "/privacy", "/terms"]) {
    expect((await page.goto(path)).ok()).toBe(true);
    await expect(page.locator("h1").first()).toBeVisible();
    await fits(page);
  }
});

test("@site @desktop keyboard search, switch through all six website apps and escape", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/voice");
  await page.keyboard.press("Control+k");
  const search = page.locator("#drawerSearch");
  await search.fill("no-such-tool");
  await expect(page.locator("button.dr-item:visible")).toHaveCount(0);
  await search.fill("upscale");
  await search.press("Enter");
  await expect(page).toHaveURL(/\/upscale$/);
  for (const tool of apps) {
    await page.locator("#toolSwitch").click();
    await expect(page.locator(".dr-item b")).toHaveText(Object.values(websiteApps));
    await expect(page.locator(".dr-cat")).toHaveCount(4);
    await search.fill(websiteApps[tool.id]);
    await expect(page.locator(".dr-item")).toHaveCount(1);
    await page.locator('.dr-item[data-tool="' + tool.id + '"]').click();
    await expect(page).toHaveURL(new RegExp(tool.path + "$"));
    await expect(page.locator("main:visible")).toHaveCount(1);
    await expect(page.locator("#toolSwitchName")).toHaveText(websiteApps[tool.id]);
    await expect(page.locator("#intro h1")).toHaveAccessibleName(websiteApps[tool.id]);
    const guide = page.locator("#tool-guide");
    await expect(guide).toHaveAttribute("data-tool", tool.id);
    if (tool.id === "transcribe") {
      await expect(page.locator("#toolSwitchIcon svg")).toBeVisible();
    } else {
      const icon = page.locator("#toolSwitchIcon img");
      await expect(icon).toHaveAttribute("src", "/art/flat/" + tool.id + ".svg");
      await expect.poll(() => icon.evaluate(el => el.naturalWidth)).toBe(180);
    }
    const help = page.getByRole("button", { name: "How it works" });
    if (tool.id === "transcribe" || tool.id === "clean-audio") {
      // The audio file tools keep their guide in the footer's help dialog.
      await expect(guide).toBeHidden();
      await help.click();
      await expect(page.locator("#tx-help")).toBeVisible();
      await expect(guide).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(guide).toBeHidden();
      await expect(help).toBeFocused();
    } else {
      await expect(guide).toBeVisible();
      await expect(help).toHaveCount(0);
    }
  }
  await page.locator("#toolSwitch").click();
  await page.keyboard.press("Escape");
  await expect(search).toBeHidden();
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
  await expect(record).toHaveAccessibleName("Start recording");
  await expect(page.locator("#tx-result")).toBeVisible({ timeout: 90_000 });
  const take = page.locator("#tx-original");
  await expect(take).toHaveJSProperty("paused", true);
  await page.getByRole("button", { name: "Play recording" }).tap();
  await expect.poll(() => take.evaluate(el => el.currentTime)).toBeGreaterThan(.1);
  await record.click();
  await expect(record).toHaveAccessibleName("Stop recording");
  await expect(take).toHaveJSProperty("paused", true);
  await page.locator("#tx-cancel").click();
  await expect(page.locator("#tx-play")).toBeVisible();
});

test("@mcp @voice real embedded resource, host input, context and tool result", async ({ page, request }) => {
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
    await route.continue().catch(() => {});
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
  await app.getByRole("button", { name: "Close", exact: true }).last().click();
  expect(await page.evaluate(() => window.messages.some(m => m.method === "ui/download-file"))).toBe(false);
  await app.locator("#v-wavBtn").click();
  await app.getByRole("button", { name: "Save via chat app" }).click();
  await page.waitForFunction(() => window.messages.some(m => m.method === "ui/download-file"), null, { timeout: 10000 });
  const file = await page.evaluate(() => window.messages.find(m => m.method === "ui/download-file").params.contents[0].resource);
  expect(file.uri).toContain("bm_george.wav");
  expect(await app.locator("#v-playBtn").evaluate(async () => {
    const bytes = await (await fetch(player.currentSrc)).arrayBuffer();
    const hash = await crypto.subtle.digest("SHA-256", bytes);
    return [...new Uint8Array(hash)];
  })).toEqual([...new Uint8Array(await crypto.subtle.digest("SHA-256", Buffer.from(file.blob, "base64")))]);
  expect(wav(Buffer.from(file.blob, "base64"))).toBeGreaterThan(1);
  const result = await rpc(request, "tools/call", { name: "open_tool", arguments: { tool_id: "redact", text: "Test note" } });
  await notify("ui/notifications/tool-result", result);
  await expect(app.locator(".studio textarea:visible")).toHaveValue("Test note");
});

test("@site @connect hosted setup links, URL copy and dismissal on home and in a tool", async ({ page, context }) => {
  const url = "https://tooldrawer.app/mcp";
  // Never visit a real account or change connector settings.
  await context.route("https://chatgpt.com/**", r => r.fulfill({ body: "Mock settings" }));
  for (const path of ["/?atelier=1", "/voice"]) {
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

test("@mcp ToolDrawer home opens the searchable library when the host only returns text", async ({ page, request }) => {
  const result = await rpc(request, "tools/call", {
    name: "open_tool", arguments: { tool_id: "home" },
  }, { "user-agent": "codex-cli/0.178.0" });
  const { webUrl } = JSON.parse(result.content[0].text);
  await page.goto(webUrl);
  await page.getByRole("searchbox").fill("remove background");
  await page.locator('#tools a[href="/cutout"]').click();
  await expect(page).toHaveURL(/\/cutout$/);
});
