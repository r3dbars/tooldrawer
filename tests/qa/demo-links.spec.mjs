import { test, expect, download, wav } from "./fixture.mjs";

// Each homepage demo links to its standalone tool with #example. The page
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
      await expect(page.locator("#tx-sampleBtn")).toHaveText("Try the 5-second podcast sample");
      await expect(page.locator("#tx-sampleBtn")).toBeEnabled();
      await expect(page.locator("#tx-output")).toBeEmpty();
      expect(requests).not.toContain("/examples/podcast.mp3");
    },
    cutout: sample("Cut out the daisy sample", "daisy.png"),
    "clean-audio": sample("Clean the noisy clip sample", "original.mp3"),
    upscale: sample("Upscale the butterfly sample", "butterfly.png"),
  }[id];
};

test("@example the homepage shows five demo links", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("#chooser button")).toHaveCount(5);
});

for (const [index, id] of ["voice", "transcribe", "cutout", "clean-audio", "upscale"].entries()) {
  test(`@example demo ${id} opens /${id}#example with its sample ready`, async ({ page }) => {
    await page.goto("/");
    await page.locator(`#chooser [data-index="${index}"]`).click();
    const link = page.locator("#demo .try-example");
    await expect(link).toHaveAttribute("href", `/${id}#example`);
    const requests = [];
    page.on("request", (r) => requests.push(new URL(r.url()).pathname));
    await link.click();
    await expect(page).toHaveURL(new RegExp(`/${id}#example$`));
    await page.waitForTimeout(800);
    await idle(page, id)(requests);
  });
}

test("@example @clean-audio the homepage clip produces a playable cleaned WAV", async ({ page }) => {
  await page.goto("/clean-audio#example");
  const studio = page.locator('main[data-panel="clean-audio"] .studio');
  const get = name => studio.getByRole("button", { name, exact: true });
  const fetched = page.waitForResponse(r => new URL(r.url()).pathname === "/examples/original.mp3");
  await get("Clean the noisy clip sample").click();
  expect((await fetched).status()).toBe(200);
  await expect(get("Save clean WAV")).toBeEnabled({ timeout: 60_000 });
  await get("Play").click();
  await expect.poll(() => studio.locator("audio").first().evaluate(el => el.currentTime)).toBeGreaterThan(0);
  const seconds = wav(await download(page, get("Save clean WAV"), /\.wav$/));
  expect(seconds).toBeCloseTo(4.735, 1);
});

test("@example the sample follows history and switching between tools", async ({ page }) => {
  await page.goto("/transcribe#example");
  const sample = page.locator("#tx-sampleBtn");
  await expect(sample).toHaveText("Try the 5-second podcast sample");
  for (const name of ["Background Remover", "Speech to Text"]) {
    await page.locator("#toolSwitch").click();
    await page.locator("#drawerSearch").fill(name);
    await page.locator("#drawerSearch").press("Enter");
    await expect(page.locator("#toolSwitchName")).toHaveText(name);
    expect(new URL(page.url()).hash).toBe("");
  }
  await expect(sample).toHaveText("Try an 11-second sample");
  await page.goBack();
  await page.goBack();
  await expect(sample).toHaveText("Try the 5-second podcast sample");
});
