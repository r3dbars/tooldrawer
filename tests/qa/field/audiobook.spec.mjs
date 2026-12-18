import { test, expect, download, wav } from "../fixture.mjs";

test("@audiobook cancel a partial book, narrate again and discard chapters on voice or script edits", async ({ page }) => {
  await page.goto("/audiobook");
  const studio = page.locator('main[data-panel="audiobook"] .studio');
  const button = name => studio.getByRole("button", { name, exact: true });
  const script = studio.getByLabel("Book text");
  const voice = studio.getByLabel("Narrator");
  const chapters = studio.locator(".chapters");
  const players = chapters.locator("audio");
  const make = button("Make audiobook");

  // Leave enough work in the second chapter to cancel after the first player exists.
  const paste = "Chapter one.\n\nChapter two. The wind picked up. The boats turned back. " +
    "Rain crossed the bay. We hurried home. By morning the storm had passed.";
  await studio.getByLabel("Or paste an article to narrate…").fill(paste);
  await button("Set up chapters").click();
  await expect(script).toHaveValue(paste);
  await make.click();
  await players.first().waitFor({ state: "attached", timeout: 120_000 });
  const partial = await players.first().elementHandle();
  await button("Cancel").click();
  expect(await partial.evaluate(audio => audio.paused && !audio.hasAttribute("src"))).toBe(true);
  await expect(studio.getByRole("status")).toContainText("Stopped");
  await expect(chapters).toBeEmpty();
  await expect(script).toHaveValue(paste);

  async function narrateAndEdit(edit) {
    await make.click();
    await expect(studio.locator("progress")).toBeHidden({ timeout: 120_000 });
    await expect(studio.locator(".readout")).toHaveText("");
    await expect(players).toHaveCount(2);
    await expect(button("Save WAV")).toHaveCount(2);
    const book = await download(page, button("Save full audiobook"), /^audiobook\.wav$/);
    expect(wav(book)).toBeGreaterThan(0);
    const playing = await players.first().elementHandle();
    await button("Play").first().click();
    await expect.poll(() => playing.evaluate(audio => !audio.paused && audio.currentTime > 0)).toBe(true);
    await edit();
    await expect(chapters).toBeEmpty();
    expect(await playing.evaluate(audio => audio.paused && !audio.hasAttribute("src"))).toBe(true);
    return book;
  }

  const story = "Chapter one opens with a train crossing the mountains.\n\nChapter two begins at dawn.";
  await script.fill(story);
  await expect(voice).toHaveValue("af_heart");
  const heart = await narrateAndEdit(() => voice.selectOption({ label: "Bella" }));
  await expect(voice).toHaveValue("af_bella");
  await expect(script).toHaveValue(story);
  const bella = await narrateAndEdit(() => script.fill("The last train left."));
  expect(bella.subarray(44).equals(heart.subarray(44))).toBe(false);
  await expect(studio.locator(".output .note").first()).toHaveText(/^1 chapter ·/);
  await expect(make).toBeEnabled();
});
