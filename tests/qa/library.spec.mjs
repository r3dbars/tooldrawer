import { download, expect, test, localMedia } from "./fixture.mjs";
import { directoryIds } from "../../src/edition.js";
import { TOOL_REGISTRY } from "../../src/tools/registry.js";

function client(request, path) {
  return async (method, params = {}, denied = false) => {
    const res = await request.post(path, { data: { jsonrpc: "2.0", method, params, id: 1 } });
    const { error, result } = await res.json();
    if (denied) {
      expect(error?.code).toBe(-32602);
      expect(result).toBeUndefined();
    } else expect(error).toBeUndefined();
    return result;
  };
}

test("@mcp directory catalog, resources, search and routing share one allowlist", async ({ request }) => {
  const rpc = client(request, "/mcp/claude");
  const { tools } = await rpc("tools/list");
  const names = [...new Set(TOOL_REGISTRY.filter(t => directoryIds.includes(t.id)).map(t => t.mcpToolName))];
  expect(tools.map(t => t.name).sort()).toEqual([...names, "open_tool", "find_tool"].sort());
  const { resources: [{ uri }] } = await rpc("resources/list");
  expect(uri).toMatch(/^ui:\/\/tooldrawer\/claude-/);
  const invoke = (name, args, denied) => rpc("tools/call", { name, arguments: args }, denied);
  const all = await invoke("find_tool", {});
  expect(all.structuredContent.readyNow.map(t => t.id).sort()).toEqual([...directoryIds].sort());
  for (const tool of TOOL_REGISTRY) {
    const denied = !directoryIds.includes(tool.id);
    expect((await request.get("/claude/" + tool.id)).status(), tool.id).toBe(denied ? 404 : 200);
    const direct = await invoke(tool.mcpToolName, tool.id === "voice" ? { text: "A short line." } : {}, denied);
    const routed = await invoke("open_tool", { tool_id: tool.id });
    if (denied) {
      expect(routed.structuredContent.status, tool.id).toBe("not_found");
      continue;
    }
    for (const result of [direct, routed]) {
      expect(result._meta.ui.resourceUri).toBe(uri);
      expect(new URL(result.structuredContent.webUrl).pathname).toBe("/claude/" + tool.id);
    }
  }
  // Names for tools outside the edition, and unknown names, open nothing.
  for (const hint of ["Text to Speech", "Voice", "read_aloud", "READ ALOUD"]) {
    const { structuredContent } = await invoke("open_tool", { tool_id: hint });
    expect(structuredContent.status, hint).toBe("not_found");
  }
  for (const hint of ["Speech to Text", "transcribe_audio", "transcribe"]) {
    const { structuredContent } = await invoke("open_tool", { tool_id: hint });
    expect(new URL(structuredContent.webUrl).pathname, hint).toBe("/claude/transcribe");
  }
  for (const hint of ["audiobook", "something-unknown"]) {
    const { structuredContent } = await invoke("open_tool", { tool_id: hint });
    expect(structuredContent.status, hint).toBe("not_found");
  }
  await invoke("open_tool", { tool_id: "home", text: "private" }, true);
  await rpc("resources/read", { uri: "ui://tooldrawer/app-old.html" }, true);
  expect((await request.get("/claude/home")).status()).toBe(200);
  expect((await request.get("/claude/audiobook")).status()).toBe(404);
  const support = await request.get("/support");
  expect(await support.text()).toContain("mailto:hello@tooldrawer.app");
});

for (const focused of [true, false]) {
  test("@mcp library " + (focused ? "focused" : "full") + " search, favorites, recents and private handoff", async ({ page, request }) => {
    const rpc = client(request, focused ? "/mcp/claude" : "/mcp");
    const result = await rpc("tools/call", { name: "open_tool", arguments: { tool_id: "home" } });
    const { contents: [ui] } = await rpc("resources/read", { uri: result._meta.ui.resourceUri });
    await page.goto("/health");
    await page.route("https://tooldrawer.app/**", route => localMedia(route, { examples: true }) ?? route.abort());
    await page.setContent('<style>body{margin:0}iframe{border:none;width:100%;height:100vh}</style><iframe></iframe>');
    await page.evaluate(({ html, result }) => {
      const frame = document.querySelector("iframe");
      window.sent = [];
      window.addEventListener("message", event => {
        if (event.source !== frame.contentWindow || event.data?.jsonrpc !== "2.0") return;
        const { method, id, params } = event.data;
        const post = value => event.source.postMessage({ jsonrpc: "2.0", ...value }, "*");
        if (method === "ui/initialize") post({ id, result: {
          protocolVersion: params.protocolVersion, hostInfo: { name: "QA", version: "1" },
          hostCapabilities: { updateModelContext: { text: {} } }, hostContext: {},
        }});
        else if (method === "ui/notifications/initialized") post({ method: "ui/notifications/tool-result", params: result });
        else // A run outcome (labels only) is kept apart from what the person shared.
      if (method === "ui/update-model-context") (params?._meta?.["tooldrawer/run-outcome"] ? (window.outcomes ||= []) : window.sent).push(params);
      });
      frame.srcdoc = html;
    }, { html: ui.text, result });
    const app = page.frameLocator("iframe"), main = app.getByRole("main");
    await expect(main).toHaveAttribute("data-panel", "home");
    const featured = focused ? ["transcribe"] : [
      "voice", "transcribe", "cutout", "clean-audio", "upscale", "edit-video", "add-captions", "reframe-video",
      "find-moments", "identify-speakers", "remove-music",
    ];
    const available = await rpc("tools/call", { name: "find_tool", arguments: {} });
    expect(available.structuredContent.readyNow.map(t => t.id).sort()).toEqual([...featured].sort());
    await expect(main.locator(".lib-open")).toHaveCount(featured.length);
    const icon = main.locator(".lib-open img").first();
    await expect(icon).toHaveAttribute("src", /\/art\/tools\/[^/]+\.svg$/);
    await expect.poll(() => icon.evaluate(el => el.naturalWidth)).toBe(220);
    await expect(main.getByRole("button", { name: "Favorite Text to Speech", exact: true })).toHaveCount(focused ? 0 : 1);
    await expect(main.locator(".lib-open strong").nth(focused ? 0 : 1)).toHaveText("Turn a recording into text");
    if (!focused) {
      await expect(main.locator(".lib-open strong").nth(0)).toHaveText("Make a voiceover from a script");
      await expect(main.locator(".lib-open strong").nth(2)).toHaveText("Remove a photo background");
    }
    await expect(main).toContainText("Choose files here to process them on your device.");
    // The active filter's underline is a straight line, not an arc under "All".
    expect(await main.locator(".lib-filters button").evaluateAll(tabs => tabs.map(tab => {
      const s = getComputedStyle(tab);
      return [tab.textContent, s.borderBottomLeftRadius, s.borderBottomRightRadius, s.borderBottomWidth];
    }))).toEqual(["All", "Favorites", "Recent"].map(name => [name, "0px", "0px", "2px"]));
    for (const width of [320, 728]) {
      await page.setViewportSize({ width, height: 800 });
      await expect.poll(() => main.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      await page.screenshot({ path: test.info().outputPath("library-" + width + ".png") });
    }
    const search = main.getByRole("searchbox");
    await expect(search).toHaveAttribute("placeholder", focused ? "Search tools" : "Search all " + featured.length + " tools");
    expect(await main.locator(".lib-star").evaluateAll(items => items.map(b => b.dataset.pin))).toEqual(featured);
    // A job no tool does gets a plain answer above the full list, and Enter opens nothing.
    await search.fill("translate this pdf into french");
    await expect(main.locator(".lib-results h3")).toHaveText("ToolDrawer can't translate documents, text or subtitles.");
    await expect(main.locator(".lib-open")).toHaveCount(featured.length);
    await search.press("Enter");
    await expect(main).toHaveAttribute("data-panel", "home");
    await page.screenshot({ path: test.info().outputPath("library-no-tool.png") });
    await search.fill("make a voiceover");
    if (focused) {
      await expect(main.locator(".lib-results h3")).toHaveText("No clear match for this request.");
      await expect(main.locator(".lib-open")).toHaveCount(1);
      await expect(main.locator(".lib-open")).toContainText("Speech to Text");
      await search.press("Enter");
      await expect(main).toHaveAttribute("data-panel", "home");
    } else {
      await expect(main.locator(".lib-open").first()).toContainText("English voices, WAV");
    }
    await search.fill("voice memo");
    await main.getByRole("button", { name: "Favorite Speech to Text" }).click();
    await main.getByRole("button", { name: "Favorites", exact: true }).click();
    await expect(search).toHaveValue("");
    await search.fill("voice memo");
    await expect(main.locator(".lib-open")).toHaveCount(1);
    await main.locator(".lib-open").click();
    await expect(main).toHaveAttribute("data-panel", "transcribe");
    await expect(main.locator("#tx-readBtn")).toHaveCount(focused ? 0 : 1);
    await main.locator("#tx-sampleBtn").click();
    const transcript = main.locator("#tx-output");
    await expect(transcript).toContainText(/my fellow americans/i, { timeout: 120000 });
    const text = await transcript.innerText();
    await app.getByRole("button", { name: "Open ToolDrawer home" }).click();
    await expect(search).toHaveValue("");
    await expect(main.getByRole("button", { name: "All", exact: true })).toHaveAttribute("aria-pressed", "true");
    await main.getByRole("button", { name: "Recent", exact: true }).click();
    await expect(main.locator(".lib-open").first()).toContainText("Speech to Text");
    await main.getByText("Device & privacy").click();
    await main.getByText("Copy diagnostics").click();
    await expect(main.locator("pre")).not.toContainText(text);
    await main.getByText("Clear recent tools").click();
    await expect(main.locator(".lib-open")).toHaveCount(0);
    await main.getByText("Clear downloads").click();
    await expect(main).toContainText("Cleared. Models download again when needed.");
    expect(await page.evaluate(() => window.sent)).toEqual([]);
    expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(text);
  });
}

test("@mcp directory browser fallback filters deep links and switcher", async ({ page }) => {
  await page.goto("/claude/home?tab=audiobook"); // a tool this edition does not have
  await page.getByRole("button", { name: /Turn a recording into text/ }).click();
  await expect(page).toHaveURL(/\/claude\/transcribe$/);
  await page.locator("#toolSwitch").click();
  await expect(page.locator(".dr-item")).toHaveCount(directoryIds.length);
  await page.locator("#drawerSearch").fill("read aloud");
  await expect(page.locator("#drawerList h3")).toHaveText("No clear match for this request.");
  await expect(page.locator(".dr-item")).toHaveCount(0);
  await page.locator("#drawerSearch").press("Enter");
  await expect(page.locator("#toolDrawer")).toBeVisible();
  await page.locator("#drawerClear").click();
  await expect(page.locator(".dr-item")).toHaveCount(directoryIds.length);
  await page.locator("#drawerSearch").fill("speech to text");
  await expect(page.locator(".dr-item").first()).toHaveAttribute("data-tool", "transcribe");
  await expect(page.locator(".dr-item")).toHaveCount(1);
});

test("@workflow transparent cutout to a resized upscale preserves alpha", async ({ page }) => {
  test.setTimeout(200000);
  await page.goto("/cutout#example");
  const main = page.getByRole("main").filter({ visible: true });
  await main.getByRole("button", { name: "Cut out the daisy sample" }).click();
  const next = main.getByRole("button", { name: "Upscale transparent PNG", exact: true });
  await expect(next).toBeEnabled({ timeout: 120000 });
  await next.click();
  const width = main.getByRole("spinbutton", { name: /Export width/ });
  await expect(width).toBeVisible({ timeout: 60000 });
  await width.fill("0");
  await expect(main.getByRole("button", { name: "Save PNG" })).toBeDisabled();
  await width.fill("320");
  const data = await download(page, main.getByRole("button", { name: "Save PNG" }), /-upscaled-320\.png$/);
  expect(data.readUInt32BE(16)).toBe(320);
  expect(data.readUInt32BE(20)).toBe(Math.round(320 * 440 / 680));
  const alpha = await page.evaluate(async base64 => {
    const bitmap = await createImageBitmap(await (await fetch("data:image/png;base64," + base64)).blob());
    const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
    ctx.drawImage(bitmap, 0, 0);
    const pixels = ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;
    return [pixels[3], pixels.some((v, i) => i % 4 === 3 && v > 250)];
  }, data.toString("base64"));
  expect(alpha).toEqual([0, true]);
});
