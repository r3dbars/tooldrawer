import { test, expect, rpc, wav, download, localMedia } from "./fixture.mjs";
import { capture } from "./capture-metrics.mjs";
import { readFile } from "node:fs/promises";
import { models } from "../../src/tools/model-manifest.js";
import { compactBucket, noisePath } from "../../src/tools/model-storage.js";
import { validEvent } from "../../src/worker/event-schema.js";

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

test("@e2e @mcp detached resource: Add to AI opens the site's setup section", async ({ page, request, baseURL }) => {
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
  await expect(page).toHaveURL(baseURL + "/#add");
  const setup = page.locator("#add");
  await expect(setup).toBeInViewport();
  await setup.getByRole("button", { name: "Add to Claude" }).click();
  const link = setup.getByRole("link", { name: /Connect Claude/ });
  await expect(link).toBeInViewport();
  const form = new URL(await link.getAttribute("href"));
  expect(form.origin).toBe("https://claude.ai");
  expect(form.searchParams.get("connectorUrl")).toBe("https://tooldrawer.app/mcp");
  await expect.poll(() => controls(events, "app.add_open").length).toBe(1);
  expect(controls(events, "extras.add_open")).toEqual([]);
  clean(events);
});

test("@e2e website: a search with no match keeps every tool listed and ready to open", async ({ page }) => {
  const events = await website(page, "/voice");
  await page.locator("#toolSwitch").click();
  await expect(page.locator(".dr-item").first()).toBeVisible();
  const listed = await page.locator(".dr-item").count();
  await page.locator("#drawerSearch").fill("qzxvkj plover");
  await expect(page.locator("#drawerList h3")).toHaveText("No clear match for this request.");
  await expect(page.locator(".dr-item")).toHaveCount(listed);
  // A request that only shares a word with a tool moves it up, and is still reported as a miss.
  await page.locator("#drawerSearch").fill("make a photo collage");
  await expect(page.locator(".dr-item").first()).toHaveAttribute("data-tool", /^(cutout|upscale)$/);
  await expect(page.locator("#drawerList h3")).toHaveText("No clear match for this request.");
  await page.locator("#drawerSearch").blur();
  await expect.poll(() => events.filter(e => /^search_/.test(e.action)).map(e => [e.action, e.matches])).toEqual([["search_empty", 0]]);
  await page.locator('.dr-item[data-tool="cutout"]').click();
  await expect(page.locator('main[data-panel="cutout"]')).toBeVisible();
  await expect(page.locator("#toolSwitchName")).toHaveText("Background Remover");

  await expect.poll(() => controls(events, "app.drawer_tool").map(e => e.tool)).toEqual(["cutout"]);
  clean(events, "qzxvkj", "plover", "collage");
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
  await clear.click();
  await page.getByRole("group", { name: "discard Text to Speech audio" }).getByRole("button", { name: "Keep them" }).click();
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

test("@e2e @voice website: Load tools again brings the other tools back after the list failed to load", async ({ page }) => {
  const events = await website(page, "/voice");
  await expect(page.locator("#v-playBtn")).toBeVisible();
  await page.route("**/chunk-*.js", route => route.fulfill({ status: 404 }));
  let attempts = 0;
  await page.route("**/tools", route => {
    attempts++;
    return route.fulfill({ status: 503, body: "synthetic-cedar" });
  });
  await page.locator("#toolSwitch").press("Enter");
  const failed = page.locator("#drawerSheet .dr-failed"), rows = page.locator("#drawerList .dr-item[data-tool]");
  await expect(failed).toContainText("The other tools didn’t load.");
  await expect(rows).toHaveCount(1);
  const retry = failed.getByRole("button", { name: "Load tools again" });
  const retries = () => controls(events, "app.drawer_retry");
  // Focus can warm the catalog before Enter opens the drawer.
  const initial = attempts;
  expect(initial).toBeGreaterThan(0);
  expect(retries()).toEqual([]);
  // Keep the fallback down for one deliberate retry, then let the next recover.
  await retry.press("Enter");
  await expect.poll(() => attempts).toBe(initial + 1);
  await expect(retry).toBeVisible();
  await expect.poll(retries).toEqual([expect.objectContaining({ surface: "web", tool: "voice" })]);
  await expect(rows).toHaveCount(1);
  expect(attempts).toBe(initial + 1);
  await page.unroute("**/tools");
  await retry.press("Enter");
  await expect(page.locator('#drawerList .dr-item[data-tool="transcribe"]')).toBeVisible();
  await expect(failed).toHaveCount(0);
  await expect.poll(retries).toHaveLength(2);
  expect(retries()[1]).toMatchObject({ surface: "web", tool: "voice" });
  expect(retries()[1].seq).toBeGreaterThan(retries()[0].seq);
  // Search keeps focus while arrows move the list's single Tab stop.
  const search = page.locator("#drawerSearch");
  const selected = page.locator('#drawerList .dr-item.kb[data-tool]');
  await expect(selected).toHaveAttribute("data-tool", "voice");
  await search.press("ArrowDown");
  await expect(search).toBeFocused();
  await expect(selected).toHaveAttribute("data-tool", await rows.nth(1).getAttribute("data-tool"));
  await expect(page.locator('#drawerList .dr-item[data-tool][tabindex="0"]')).toHaveCount(1);
  await expect(selected).toHaveAttribute("tabindex", "0");
  await search.press("ArrowUp");
  await expect(selected).toHaveAttribute("data-tool", "voice");
  await search.press("Escape");
  await expect(page.locator("#toolSwitch")).toBeFocused();
  clean(events, "synthetic-cedar");
});

test("@e2e @clean-audio website: repair one damaged saved model, then remove it", async ({ page }) => {
  const [[name, pin]] = Object.entries(models.rnnoise.files);
  const whole = await readFile("packages/tooldrawer/node_modules/@shiguredo/rnnoise-wasm/" + name);
  // Answer every pinned address with the right bytes, uncompressed. Nothing is downloaded.
  let sent = 0;
  await page.route(url => url.hostname !== "127.0.0.1" && (url.pathname.includes(pin.sha256) || url.pathname.endsWith(name)), route => {
    if (route.request().url().endsWith(".gz")) return route.abort();
    sent++;
    return route.fulfill({ body: whole, headers: { "access-control-allow-origin": "*" } });
  });
  // Opening the tool also loads its model, and a repair rightly refuses while that runs.
  await page.addInitScript(() => Object.defineProperty(navigator, "connection", { value: { saveData: true } }));
  const events = await website(page, "/clean-audio");
  const key = noisePath + pin.sha256;
  // Same length as the real file, so only a hash check can tell.
  await page.evaluate(async ({ bucket, key, size }) => {
    await (await caches.open(bucket)).put(key, new Response(new Uint8Array(size), { headers: { "content-length": String(size) } }));
  }, { bucket: compactBucket, key, size: pin.bytes });
  const digest = () => page.evaluate(async ({ bucket, key }) => {
    const hit = await (await caches.open(bucket)).match(key);
    if (!hit) return null;
    const hash = await crypto.subtle.digest("SHA-256", await hit.arrayBuffer());
    return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
  }, { bucket: compactBucket, key });

  await page.getByRole("button", { name: "How it works" }).click();
  const saved = page.locator(".saved-models");
  await saved.locator("summary").click();
  const open = async verb => saved.getByRole("button", { name: verb + " RNNoise", exact: true }).click();
  const confirm = verb => saved.getByRole("button", { name: verb + " model RNNoise", exact: true });
  await open("Repair");
  await saved.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(confirm("Repair")).toHaveCount(0);
  expect(sent).toBe(0);

  await open("Repair");
  await confirm("Repair").click();
  await expect(saved).toContainText("Repaired 1 file for RNNoise.");
  expect(await digest()).toBe(pin.sha256);

  await open("Remove");
  await confirm("Remove").click();
  await expect(saved).toContainText("Removed RNNoise from this browser.");
  expect(await digest()).toBe(null);

  for (const [action, count] of [["model_repair_open", 2], ["model_repair_cancel", 1], ["model_repair", 1], ["model_remove_open", 1], ["clear_cache", 1]])
    await expect.poll(() => controls(events, "app." + action).length, action).toBe(count);
  clean(events);
});
