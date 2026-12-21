import { test, expect, rpc, wav, download, localMedia } from "./fixture.mjs";
import { capture } from "./capture-metrics.mjs";
import { validEvent } from "../../src/worker/observability.js";

const SCRIPT = "The lighthouse keeper counted nine gulls before breakfast.";
const controls = (events, action) => events.filter(e => e.event === "control" && e.action === action);

// Shared report check: every event is valid and none carries the person's words.
function clean(events, ...secrets) {
  expect(events.every(e => validEvent(structuredClone(e)))).toBe(true);
  for (const s of secrets) expect(JSON.stringify(events)).not.toContain(s);
}

// Website page with detailed reports on, as e2e-shell-controls does.
async function website(page, path, { smallVoice = false } = {}) {
  await page.setViewportSize({ width: 1280, height: 860 });
  if (smallVoice) await page.addInitScript(() => { if (location.protocol === "http:") localStorage.setItem("tooldrawer:voice-model", "small"); });
  const events = await capture(page);
  await page.goto("/support#usage");
  await page.locator("#usage-choice").check();
  await page.goto(path);
  return events;
}

// The MCP resource opened as a top-level document on the local origin. Not in a
// frame, so it reports like the website (/api/events) once consent is stored.
async function detached(page, request) {
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto("/health");
  await page.evaluate(() => localStorage.setItem("td-metrics-v1", "on"));
  const { resources } = await rpc(request, "resources/list", {});
  const { contents } = await rpc(request, "resources/read", { uri: resources[0].uri });
  const local = new URL(page.url()).origin;
  // Self-contained bundle: serve its art locally, allow same-origin, block the rest (models).
  await page.route("**/*", route => localMedia(route, { examples: true }) ??
    (new URL(route.request().url()).origin === local ? route.fallback() : route.abort()));
  const events = await capture(page); // registered later, so it wins for /api/events
  await page.setContent(contents[0].text);
  await expect(page.locator("#toolSwitch")).toBeVisible();
  expect(await page.evaluate(() => document.body.classList.contains("standalone"))).toBe(true);
  return events;
}

async function writeScript(page) {
  await page.locator("#v-editBtn").click();
  await page.locator("#v-editor").fill(SCRIPT);
  await page.locator("#v-editBtn").click();
  await expect(page.locator("#v-reader")).toContainText(SCRIPT);
}

async function chooseInDrawer(page, id) {
  await page.locator("#toolSwitch").click();
  await page.locator('.dr-item[data-tool="' + id + '"]').click();
  await expect(page.locator('main[data-panel="' + id + '"]')).toBeVisible();
}

test("@e2e @mcp detached resource: Script and Document switch tools and keep the script", async ({ page, request }) => {
  const events = await detached(page, request);
  if (await page.locator("#toolSwitchName").textContent() !== "Text to Speech") await chooseInDrawer(page, "voice");
  await writeScript(page);
  const modes = page.locator("#voiceModes");
  const script = modes.locator('[data-voice-mode="voice"]'), doc = modes.locator('[data-voice-mode="audiobook"]');
  await expect(modes).toBeVisible();
  await expect(script).toHaveAttribute("aria-pressed", "true");

  await doc.click();
  await expect(page.locator('main[data-panel="audiobook"]')).toBeVisible();
  await expect(page.locator('main[data-panel="voice"]')).toBeHidden();
  await expect(page.locator("#toolSwitchName")).toHaveText("Audiobook");
  await expect(doc).toHaveAttribute("aria-pressed", "true");
  await doc.click(); // already chosen: no switch, no second report

  await script.click();
  await expect(page.locator('main[data-panel="voice"]')).toBeVisible();
  await expect(page.locator("#toolSwitchName")).toHaveText("Text to Speech");
  await expect(page.locator("#v-reader")).toContainText(SCRIPT); // the draft survived the round trip
  await expect(script).toHaveAttribute("aria-pressed", "true");

  await expect.poll(() => controls(events, "app.voice_mode").map(e => e.tool)).toEqual(["audiobook", "voice"]);
  clean(events, "lighthouse");
});

test("@e2e @mcp detached resource: Add to your AI opens the site's setup dialog", async ({ page, request, baseURL }) => {
  const events = await detached(page, request);
  // The browser carries the original #add fragment across the redirect.
  // Keep all subsequent assets and the setup flow on the local Worker.
  await page.route("https://tooldrawer.app/", async route => {
    expect(route.request().isNavigationRequest()).toBe(true);
    await expect.poll(() => controls(events, "app.add_open").length).toBe(1);
    await route.fulfill({ status: 302, headers: { location: baseURL + "/" } });
  });
  const add = page.locator("[data-open-add]:visible").first();
  await expect(add).not.toHaveAttribute("aria-haspopup", /.+/); // the in-page dialog is not offered here
  await add.click();
  await page.waitForURL(baseURL + "/#add");
  await expect(page.locator("#add")).toBeVisible();
  await expect(page.locator('[data-host="claude"]').first()).toBeVisible();
  await expect.poll(() => controls(events, "app.add_open").length).toBe(1);
  expect(controls(events, "extras.add_open")).toEqual([]);
  clean(events);
});

test("@e2e website: Show all tools clears a dead-end search and opens a tool from the restored list", async ({ page }) => {
  const events = await website(page, "/voice");
  await page.locator("#toolSwitch").click();
  const featured = await page.locator(".dr-item").count();
  await page.locator("#drawerSearch").fill("qzxvkj plover");
  const reset = page.locator("[data-drawer-reset]");
  await expect(reset).toBeVisible();
  await expect(page.locator(".dr-item")).toHaveCount(0);

  await reset.click();
  await expect(page.locator("#drawerSearch")).toHaveValue("");
  await expect(page.locator("#drawerSearch")).toBeFocused();
  await expect.poll(() => page.locator(".dr-item").count()).toBe(featured);
  const cutout = page.locator('.dr-item[data-tool="cutout"]');
  await expect(cutout).toBeVisible();
  await cutout.click();
  await expect(page.locator('main[data-panel="cutout"]')).toBeVisible();
  await expect(page.locator("#toolSwitchName")).toHaveText("Background Remover");

  await expect.poll(() => controls(events, "app.drawer_show_all").length).toBe(1);
  await expect.poll(() => controls(events, "app.drawer_tool").map(e => e.tool)).toEqual(["cutout"]);
  clean(events, "qzxvkj", "plover");
});

test("@e2e website: a related-tool link in the guide switches in place and Back keeps the draft", async ({ page }) => {
  const events = await website(page, "/voice");
  await writeScript(page);
  await page.evaluate(() => { window.sameDocument = true; });
  await page.locator("#tool-guide > details > summary").click();
  const link = page.locator('#tool-guide nav[aria-label="Related tools"] a[href="/transcribe"]');
  await expect(link).toBeVisible();
  await link.click();
  await expect(page).toHaveURL(/\/transcribe$/);
  await expect(page.locator('main[data-panel="transcribe"]')).toBeVisible();
  await expect(page.locator("#toolSwitchName")).toHaveText("Speech to Text");
  await expect(page.locator("#tool-guide")).toHaveAttribute("data-tool", "transcribe");
  await expect(page.locator("#toolSwitch")).toBeFocused();
  expect(await page.evaluate(() => window.sameDocument)).toBe(true); // no reload, nothing lost

  await page.goBack();
  await expect(page).toHaveURL(/\/voice$/);
  await expect(page.locator("#v-reader")).toContainText(SCRIPT);

  await expect.poll(() => controls(events, "app.guide_link").map(e => e.tool)).toEqual(["transcribe"]);
  clean(events, "lighthouse");
});

test("@e2e @voice website: dismissing Clear cache keeps the take, its WAV and the models", async ({ page }) => {
  test.setTimeout(180_000);
  const events = await website(page, "/voice?text=" + encodeURIComponent(SCRIPT), { smallVoice: true });
  await expect(page.locator("#v-model")).toHaveValue("small");
  await page.locator("#v-playBtn").click();
  await page.waitForFunction(() => {
    if (!document.querySelector("#v-err").hidden) throw Error(document.querySelector("#v-err").innerText);
    return player.src.startsWith("blob:") && player.currentTime > 0.08;
  }, null, { timeout: 120_000 });
  const take = await page.evaluate(() => player.src);
  const cachesBefore = await page.evaluate(() => caches.keys());
  expect(cachesBefore.length).toBeGreaterThan(0);

  await page.getByRole("button", { name: "How it works" }).click();
  const clear = page.locator("#clearCacheBtn");
  let message;
  page.once("dialog", dialog => { message = dialog.message(); dialog.dismiss(); });
  await clear.click();
  expect(message).toContain("discard Text to Speech audio");
  await expect(clear).toBeEnabled();
  await expect(clear).toHaveText("Clear cache");
  await page.getByRole("dialog", { name: "How it works" }).getByRole("button", { name: "Close" }).click();
  expect(await page.evaluate(() => player.src)).toBe(take);
  expect(await page.evaluate(() => caches.keys())).toEqual(cachesBefore);
  const bytes = await download(page, page.locator("#v-wavBtn"), /\.wav$/);
  expect(wav(bytes)).toBeGreaterThan(0.3); // the result is still there to keep

  await expect.poll(() => controls(events, "app.clear_cache_cancel").length).toBe(1);
  expect(controls(events, "app.clear_cache")).toEqual([]);
  clean(events, "lighthouse");
});

test("@e2e @voice website: select the smaller model, change the script and export a new take", async ({ page }) => {
  // Simulate availability only. All generation below uses the real CPU path.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "gpu", { value: { requestAdapter: async () => ({ isFallbackAdapter: false }) } });
    Object.defineProperty(navigator, "maxTouchPoints", { value: 0 });
    Object.defineProperty(navigator, "deviceMemory", { value: 8 });
  });
  const events = await website(page, "/voice?text=The%20kite%20flew%20away.");
  await page.locator("details.voices > summary").click();
  await page.locator("#v-options").click();
  await page.locator("#v-model").selectOption("small");
  await expect.poll(() => controls(events, "voice.model").at(-1)?.model).toBe("small");
  const take = async () => {
    await page.locator("#v-playBtn").click();
    await expect(page.locator("#v-wavBtn")).toBeEnabled({ timeout: 120000 });
    const bytes = await download(page, page.locator("#v-wavBtn"), /\.wav$/);
    return wav(bytes);
  };
  const first = await take();
  await writeScript(page);
  expect(await take()).toBeGreaterThan(first);
  await expect.poll(() => controls(events, "voice.regenerate").length).toBe(1);
  expect(controls(events, "voice.options")).toHaveLength(1);
  clean(events, "lighthouse");
});
