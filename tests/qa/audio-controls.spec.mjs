import { test, expect, download } from "./fixture.mjs";
import { capture } from "./capture-metrics.mjs";
import { forward } from "../../src/worker/observability.js";
import { validEvent } from "../../src/worker/event-schema.js";

const canary = "private-cedar-7319";

async function optIn(page, tool) {
  const events = await capture(page);
  await page.goto("/support#usage");
  await page.locator("#usage-choice").check();
  await page.goto("/" + tool);
  return events;
}

async function verify(events, tool, actions) {
  const controls = () => events.filter(e => e.tool === tool && e.event === "audio_control");
  await expect.poll(() => controls().map(e => e.action)).toEqual(actions);
  for (const e of events) expect(validEvent(e), JSON.stringify(e)).toBe(true);
  expect(JSON.stringify(events)).not.toMatch(/private-cedar-7319|my fellow americans/i);
  const batch = [];
  await forward({ POSTHOG_PROJECT_TOKEN: "synthetic", POSTHOG_REGION: "us" }, controls(), async (_, init) => {
    batch.push(...JSON.parse(init.body).batch);
    return new Response();
  });
  expect(batch.map(e => [e.event, e.properties.tool, e.properties.action]))
    .toEqual(actions.map(a => ["td_audio_control", tool, a]));
  if (tool === "voice") return;
  const start = events.find(e => e.event === "run_started" && e.tool === tool);
  expect(start?.run).toBeTruthy();
  for (const e of [...controls(), ...events.filter(e => e.event === "export")]) expect(e.run).toBe(start.run);
}

test("@audio-controls @voice script edits report once per edit after opt-in", async ({ page }) => {
  const events = await capture(page);
  await page.goto("/voice");
  await page.locator("#v-examples").click();
  await page.goto("/support#usage");
  await page.locator("#usage-choice").check();
  expect(events).toEqual([]);
  await page.goto("/voice");
  await page.locator("#v-examples").click();
  await page.locator('[data-sample="draft"]').click();
  await page.locator("#v-editBtn").click();
  await page.locator("#v-editor").fill(canary);
  await page.locator("#v-editor").press("x");
  await page.locator("#v-editBtn").click();
  await verify(events, "voice", ["samples_opened", "sample_chosen", "edit_opened", "text_edited"]);
  const control = events.find(e => e.event === "audio_control");
  for (const change of [{ tool: "transcribe" }, { action: canary }, { text: canary }, { basic: true }, { tool: "constructor" }])
    expect(validEvent({ ...control, ...change })).toBe(false);
});

test("@audio-controls @transcribe original playback and TXT share the transcript run", async ({ page }) => {
  const events = await optIn(page, "transcribe");
  await page.locator("#tx-sampleBtn").click();
  await expect(page.locator("#tx-output")).toContainText(/my fellow americans/i, {timeout: 90000});
  const play = page.locator("#tx-play");
  await play.click();
  await expect.poll(() => events.some(e => e.action === "play")).toBe(true);
  await play.click();
  await expect.poll(() => events.some(e => e.action === "pause")).toBe(true);
  await page.locator("#tx-listen input").press("ArrowRight");
  await page.locator("#tx-copyBtn").click();
  await download(page, page.locator("#tx-txtBtn"), /\.txt$/);
  await expect.poll(() => events.some(e => e.action === "browser_started")).toBe(true);
  expect(events.some(e => e.action === "copied")).toBe(true);
  await verify(events, "transcribe", ["play", "pause", "seek"]);
});

test("@audio-controls @clean-audio comparison and WAV share the file run", async ({ page }) => {
  const events = await optIn(page, "clean-audio");
  const studio = page.locator('main[data-panel="clean-audio"]');
  const button = name => studio.getByRole("button", { name, exact: true });
  await studio.locator('input[type=file]').setInputFiles({
    name: canary + ".wav", mimeType: "audio/wav", buffer: await (await page.request.get("/examples/jfk.wav")).body(),
  });
  await expect(button("Original")).toBeVisible({ timeout: 60000 });
  await expect(page.locator(".model-note .ready")).toHaveText("Ready on this device");
  const remove = page.getByRole("button", { name: "Delete RNNoise" });
  const other = "https://example.invalid/another-model";
  await page.evaluate(async url => {
    const cache = await caches.open("tooldrawer-compact-v1");
    await cache.put(url, new Response("keep"));
  }, other);
  const box = page.getByRole("dialog", { name: "Delete RNNoise?" });
  await remove.click();
  await expect(box.getByRole("button", { name: "Keep it" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(box).toHaveCount(0);
  await expect(remove).toBeFocused();
  await remove.click();
  await box.getByRole("button", { name: "Delete" }).click();
  await expect(remove).toBeHidden();
  await expect(page.locator(".model-note")).toContainText("MB download");
  const remaining = await page.evaluate(async () =>
    (await (await caches.open("tooldrawer-compact-v1")).keys()).map(r => r.url));
  expect(remaining).toContain(other);
  expect(remaining.some(url => url.includes("/models/rnnoise/"))).toBe(false);
  await button("Play").click();
  await button("Original").click();
  await button("Pause").click();
  await studio.locator(".scrub").press("ArrowRight");
  await button("Cleaned").click();
  await download(page, button("Save clean WAV"), /-clean\.wav$/);
  await expect.poll(() => events.some(e => e.action === "browser_started")).toBe(true);
  await verify(events, "clean-audio", ["play", "compare_original", "pause", "seek", "compare_clean", "save_clean"]);
});
