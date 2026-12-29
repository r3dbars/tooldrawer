import { qaRunHeaders } from "../../scripts/loop/qa-run.mjs";
import { test, expect, download, wav } from "./fixture.mjs";

// A link can open a standalone tool with #example. The page
// must offer the promised sample and wait for the visitor to start it.
const idle = (page, id) => {
  const main = page.locator(`main[data-panel="${id}"]`);
  const sample = (name, file) => async (requests) => {
    await expect(main).toBeVisible();
    await expect(main.getByRole("button", { name, exact: true })).toBeEnabled();
    expect(requests).not.toContain("/examples/" + file);
  };
  return {
    voice: async () => {
      await expect(page.locator("#v-reader")).toContainText("A tiny radio sat on the windowsill.");
      await expect(page.locator("#v-voiceMeta")).toContainText("Heart");
      await expect(page.locator("#v-playBtn")).toHaveAccessibleName("Play");
      const player = await page.evaluate(() => window.player && { src: player.src, paused: player.paused });
      if (player) expect(player.paused && !player.src.startsWith("blob:"), "no automatic speech").toBe(true);
    },
    transcribe: async (requests) => {
      await expect(page.locator("#tx-sampleBtn")).toHaveText("Try a podcast sample");
      await expect(page.locator("#tx-sampleBtn")).toBeEnabled();
      await expect(page.locator("#tx-output")).toBeEmpty();
      expect(requests).not.toContain("/examples/podcast.mp3");
    },
    cutout: sample("Cut out the daisy sample", "daisy.png"),
    "clean-audio": sample("Clean the noisy clip sample", "original.mp3"),
    upscale: sample("Upscale the butterfly sample", "butterfly.png"),
  }[id];
};

for (const id of ["voice", "transcribe", "cutout", "clean-audio", "upscale"]) {
  test(`@example /${id}#example opens with its sample ready`, async ({ page }) => {
    const requests = [];
    // The example under the tool may read a clip's length. That is a player, not the tool taking the sample.
    page.on("request", (r) => { if (r.resourceType() !== "media") requests.push(new URL(r.url()).pathname); });
    await page.goto(`/${id}#example`);
    await expect(page).toHaveURL(new RegExp(`/${id}#example$`));
    await page.waitForTimeout(800);
    await idle(page, id)(requests);
  });
}

test("@example @search-pages video and recording guides point at the sample in the tool above", async ({ page, baseURL }) => {
  await page.setExtraHTTPHeaders(qaRunHeaders());
  for (const [from, id] of [
    ["/remove-filler-words", "edit-video"],
    ["/horizontal-to-vertical-video", "reframe-video"],
    ["/word-by-word-captions", "add-captions"],
    ["/find-video-moments", "find-moments"],
    ["/who-is-speaking", "identify-speakers"],
    ["/remove-background-music", "remove-music"],
  ]) {
    await page.goto(from + "?td_probe=audit");
    await page.evaluate(() => { window.sameTool = true; });
    await page.locator('#search-page a[href="#tool-panels"]').press("Enter");
    await expect(page).toHaveURL(url => url.pathname === from && url.hash === "#tool-panels");
    expect(await page.evaluate(() => window.sameTool), "the opened tool stays").toBe(true);
    const panel = page.locator(`main[data-panel="${id}"]:visible`);
    const sample = panel.getByRole("button", { name: "Try a sample", exact: true });
    await expect(sample).toBeInViewport();
    await expect(sample).toBeEnabled();
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", baseURL + from);
  }
});

test("@example @clean-audio the homepage clip produces a playable cleaned WAV", { tag: "@required" }, async ({ page }) => {
  await page.goto("/clean-audio#example");
  const studio = page.locator('main[data-panel="clean-audio"] .studio');
  const get = name => studio.getByRole("button", { name, exact: true });
  const fetched = page.waitForResponse(r => new URL(r.url()).pathname === "/examples/original.mp3" && r.request().resourceType() !== "media");
  await get("Clean the noisy clip sample").click();
  expect((await fetched).status()).toBe(200);
  await expect(get("Save clean WAV")).toBeEnabled({ timeout: 60_000 });
  await get("Play").click();
  await expect.poll(() => studio.locator("audio").first().evaluate(el => el.currentTime)).toBeGreaterThan(0);
  const seconds = wav(await download(page, get("Save clean WAV"), /\.wav$/));
  expect(seconds).toBeCloseTo(4.735, 1);
});

for (const [path, id] of [["/fan-noise", "clean-audio"], ["/free-transcription", "transcribe"], ["/remove-background", "cutout"]]) {
  test(`@example @search-pages ${path} offers the promised sample without starting it`, async ({ page }) => {
    const requests = [];
    page.on("request", (r) => { if (r.resourceType() !== "media") requests.push(new URL(r.url()).pathname); });
    await page.goto(path);
    await expect(page).toHaveURL(new RegExp(`${path.replace("/", "\\/")}$`));
    await page.waitForTimeout(800);
    await idle(page, id)(requests);
  });
}

test("@example the sample follows history and switching between tools", async ({ page }) => {
  await page.goto("/transcribe#example");
  const sample = page.locator("#tx-sampleBtn");
  await expect(sample).toHaveText("Try a podcast sample");
  for (const name of ["Background Remover", "Speech to Text"]) {
    await page.locator("#toolSwitch").click();
    await page.locator("#drawerSearch").fill(name);
    await page.locator("#drawerSearch").press("Enter");
    await expect(page.locator("#toolSwitchName")).toHaveText(name);
    expect(new URL(page.url()).hash).toBe("");
  }
  await expect(sample).toHaveText("Try a sample");
  await page.goBack();
  await page.goBack();
  await expect(sample).toHaveText("Try a podcast sample");
});
