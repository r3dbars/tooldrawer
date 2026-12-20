import { download, expect, test, localMedia } from "./fixture.mjs";
import { directoryIds, hostedMcpOmits } from "../../src/edition.js";
import { TOOL_REGISTRY } from "../../src/tools/registry.js";
import { listedCall } from "../../src/tools/call-modes.js";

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
  // compare-estimates and feedback open through compare and cluster with a mode.
  const names = [...new Set(TOOL_REGISTRY.filter(t => directoryIds.includes(t.id)).map(t => listedCall(t).name))];
  expect(tools.map(t => t.name).sort()).toEqual([...names, "open_tool", "find_tool"].sort());
  const { resources: [{ uri }] } = await rpc("resources/list");
  expect(uri).toMatch(/^ui:\/\/tooldrawer\/claude-/);
  const invoke = (name, args, denied) => rpc("tools/call", { name, arguments: args }, denied);
  const all = await invoke("find_tool", {});
  expect(all.structuredContent.readyNow.map(t => t.id).sort()).toEqual([...directoryIds].sort());
  for (const tool of TOOL_REGISTRY) {
    const denied = !directoryIds.includes(tool.id);
    const direct = await invoke(tool.mcpToolName, {}, denied);
    const routed = await invoke("open_tool", { tool_id: tool.id }, denied);
    if (denied) continue;
    for (const result of [direct, routed]) {
      expect(result._meta.ui.resourceUri).toBe(uri);
      expect(new URL(result.structuredContent.webUrl).pathname).toBe("/claude/" + tool.id);
    }
  }
  for (const hint of ["Text to Speech", "Voice", "read_aloud", "READ ALOUD", "audiobook", "something-unknown"]) {
    await invoke("open_tool", { tool_id: hint }, true);
  }
  await invoke("open_tool", { tool_id: "home", text: "private" }, true);
  await rpc("resources/read", { uri: "ui://tooldrawer/app-old.html" }, true);
  expect((await request.get("/claude/voice")).status()).toBe(404);
  const support = await request.get("/support");
  expect(await support.text()).toContain("mailto:hello@tooldrawer.app");
});

for (const focused of [true, false]) {
  test("@mcp library " + (focused ? "focused" : "full") + " search, favorites, recents and private handoff", async ({ page, request }) => {
    const rpc = client(request, focused ? "/mcp/claude" : "/mcp");
    const result = await rpc("tools/call", { name: "open_tool", arguments: { tool_id: "home" } });
    const { contents: [ui] } = await rpc("resources/read", { uri: result._meta.ui.resourceUri });
    await page.goto("/health");
    await page.route("https://tooldrawer.app/art/**", route => localMedia(route) ?? route.abort());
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
    const featured = ["voice", "transcribe", "cutout", "clean-audio", "upscale", "youtube"].filter(id => !hostedMcpOmits.includes(id));
    await expect(main.locator(".lib-open")).toHaveCount(focused ? directoryIds.length : featured.length);
    const icon = main.locator(".lib-open img").first();
    await expect(icon).toHaveAttribute("src", /\/art\/flat\/[^/]+\.svg$/);
    await expect.poll(() => icon.evaluate(el => el.naturalWidth)).toBe(180);
    await expect(main.getByRole("button", { name: "Favorite Text to Speech", exact: true })).toHaveCount(focused ? 0 : 1);
    await expect(main.locator(".lib-open strong").nth(0)).toHaveText(focused ? "Turn a recording into text" : "Make a voiceover from a script");
    await expect(main.locator(".lib-open strong").nth(1)).toHaveText(focused ? "Turn receipts into a spreadsheet" : "Turn a recording into text");
    await expect(main.locator(".lib-open strong").nth(2)).toHaveText(focused ? "Hide private details before sharing" : "Remove a photo background");
    await expect(main).toContainText("No extra subscription");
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
    if (!focused) {
      expect(await main.locator(".lib-star").evaluateAll(items => items.map(b => b.dataset.pin)))
        .toEqual(featured);
      await search.fill("spreadsheet");
      await expect(main.locator('[data-pin="spreadsheet"]')).toBeVisible();
    }
    await search.fill(focused ? "receipts to CSV" : "make a voiceover");
    await expect(main.locator(".lib-open")).toHaveCount(1);
    await expect(main.locator(".lib-open")).toContainText(focused ? "Editable CSV" : "8 voices · WAV");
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
    await main.getByRole("button", { name: "Redact", exact: true }).click();
    await expect(main.getByRole("textbox")).toHaveValue(text);
    await app.getByRole("button", { name: "Open ToolDrawer home" }).click();
    await expect(search).toHaveValue("");
    await expect(main.getByRole("button", { name: "All", exact: true })).toHaveAttribute("aria-pressed", "true");
    await main.getByRole("button", { name: "Recent", exact: true }).click();
    await expect(main.locator(".lib-open").first()).toContainText("Redact");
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
  await page.goto("/claude/home?tab=voice");
  await page.getByRole("button", { name: /Turn a recording into text/ }).click();
  await expect(page).toHaveURL(/\/claude\/transcribe$/);
  await page.locator("#toolSwitch").click();
  await expect(page.locator(".dr-item")).toHaveCount(directoryIds.length);
  await page.locator("#drawerSearch").fill("read aloud");
  await expect(page.locator('[data-tool="voice"]')).toHaveCount(0);
});

test("@workflow transparent cutout to an upscale preserves alpha", async ({ page }) => {
  test.setTimeout(200000);
  await page.goto("/cutout#example");
  const main = page.getByRole("main").filter({ visible: true });
  // A small product shot: the handoff is offered for cutouts up to 1,024 px.
  const data = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 240;
    c.height = 160;
    const g = c.getContext("2d");
    g.fillStyle = "#c8dce7";
    g.fillRect(0, 0, 240, 160);
    g.fillStyle = "#e8541e";
    g.fillRect(70, 40, 100, 90);
    g.fillStyle = "#2b2b2b";
    g.fillRect(100, 70, 40, 10);
    return c.toDataURL().split(",")[1];
  });
  await main.locator('input[type="file"]').setInputFiles({ name: "box.png", mimeType: "image/png", buffer: Buffer.from(data, "base64") });
  const next = main.getByRole("button", { name: /upscale transparent PNG/i });
  await expect(next).toBeEnabled({ timeout: 120000 });
  const resized = (await next.textContent()).match(/Resize to (\d+) × (\d+)/);
  const [cw, ch] = resized ? [Number(resized[1]), Number(resized[2])] : [240, 160];
  await next.click();
  const saveButton = main.getByRole("button", { name: "Save PNG" });
  await expect(saveButton).toBeVisible({ timeout: 60000 });
  const data3x = await download(page, saveButton, /enlarged-3x\.png$/);
  // Three times the handed-over cutout.
  expect([data3x.readUInt32BE(16), data3x.readUInt32BE(20)]).toEqual([cw * 3, ch * 3]);
  const alpha = await page.evaluate(async base64 => {
    const bitmap = await createImageBitmap(await (await fetch("data:image/png;base64," + base64)).blob());
    const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
    ctx.drawImage(bitmap, 0, 0);
    const pixels = ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;
    return [pixels[3], pixels.some((v, i) => i % 4 === 3 && v > 250)];
  }, data3x.toString("base64"));
  expect(alpha).toEqual([0, true]);
});

test("@workflow grouped notes pass the edited draft to Redact", async ({ page }) => {
  await page.goto("/claude/cluster");
  const main = page.locator("main[data-panel]:visible");
  await main.getByRole("textbox").fill("Visit Rome\nEmail Sam\nBook Rome hotel");
  await main.getByRole("button", { name: "Continue", exact: true }).click();
  await main.getByText("Group notes", { exact: true }).click();
  const grouped = main.getByRole("textbox", { name: "Grouped notes" });
  await expect(grouped).toHaveValue(/Visit Rome/, { timeout: 90000 });
  const edited = (await grouped.inputValue()) + "\nContact test@example.org";
  await grouped.fill(edited);
  await main.getByRole("button", { name: "Redact", exact: true }).click();
  await expect(main.getByRole("textbox")).toHaveValue(edited);
  await page.getByRole("button", { name: "Open ToolDrawer home" }).click();
  await expect(main).toHaveAttribute("data-panel", "home");
  await expect(page).toHaveURL(/\/claude\/home$/);
});


test("@mcp first sample works without WebAssembly or external downloads", async ({ page }) => {
  await page.addInitScript(() => { WebAssembly.Module = class { constructor() { throw Error("blocked"); } }; });
  await page.route("https://**", route => route.abort());
  await page.goto("/claude/home");
  const main = page.locator("main[data-panel]:visible");
  await expect(main.locator(".lib-open").first()).toContainText("Clean Contacts");
  await main.locator(".lib-open").first().click();
  await main.getByText("Try a sample", { exact: true }).click();
  await main.getByText("Merge pair", { exact: true }).click();
  const csv = await download(page, main.getByRole("button", { name: "Save CSV" }), /csv$/);
  expect(csv.toString().split("\n")).toHaveLength(3);
  expect(csv.toString()).toContain("Dover");
});
