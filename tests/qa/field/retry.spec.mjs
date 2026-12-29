import { test, expect, download, wav } from "../fixture.mjs";

async function cleanAudio(page) {
  await page.goto("/clean-audio");
  const studio = page.locator('main[data-panel="clean-audio"] .studio');
  const button = name => studio.getByRole("button", { name, exact: true });
  const status = studio.getByRole("status");
  const retry = button(/ again$/);
  const save = button("Save clean WAV");
  async function startOver() {
    await button("Start over").click();
    await expect(button("Try a sample")).toBeVisible();
    await expect(studio.locator(".filename")).toHaveText("");
    await expect(studio.locator(".output")).toBeEmpty();
    await expect(status).toBeHidden();
    await expect(retry).toBeHidden();
    await expect(button("Start over")).toBeHidden();
  }
  return { studio, button, status, retry, save, startOver };
}

test("@retry @clean-audio interrupted sample retries the asset and exports a clean WAV", async ({ page }) => {
  const { studio, button, status, retry, save, startOver } = await cleanAudio(page);
  let attempts = 0;
  await page.route("**/examples/street.m4a", route =>
    ++attempts === 1 ? route.abort("connectionreset") : route.continue()
  );

  await button("Try a sample").click();
  await expect(retry).toBeVisible();
  expect(attempts).toBe(1);
  await expect(status).toHaveText("The sample couldn’t download. Check your connection, then try again.");
  await expect(retry).toBeFocused();
  await expect(studio.locator("progress")).toBeHidden();
  await expect(save).toBeHidden();

  await retry.click();
  await expect(save).toBeVisible({ timeout: 120_000 });
  expect(attempts).toBe(2);
  await expect(studio.locator(".filename")).toHaveText("street.m4a");
  await expect(status).toBeHidden();
  await expect(retry).toBeHidden();
  expect(wav(await download(page, save, /-clean\.wav$/))).toBeGreaterThan(0);
  await startOver();
});

test("@retry @clean-audio unsupported input produces no output and can be discarded", async ({ page }) => {
  const { studio, button, status, save } = await cleanAudio(page);
  const retry = button("Choose another");
  const input = studio.locator('input[type="file"]');
  const name = "<b>notes.txt";
  await input.setInputFiles({ name, mimeType: "text/plain", buffer: Buffer.from("No audio here.") });
  await expect(status).toContainText("No readable audio in " + name + ". Try WAV, MP3 or a video with AAC audio.");
  await expect(studio.locator(".filename")).toHaveText(name);
  await expect(studio.locator(".filename *")).toHaveCount(0);
  await expect(studio.locator(".output")).toBeEmpty();
  await expect(save).toBeHidden();
  await expect(retry).toBeHidden();
  const picker = page.waitForEvent("filechooser");
  await studio.locator(".pick").click();
  await (await picker).setFiles("public/examples/story.mp4");
  await expect(save).toBeVisible({ timeout: 120_000 });
  await expect(studio.locator(".filename")).toHaveText("story.mp4");
  await expect(status).toBeHidden();
  await expect(retry).toBeHidden();
});
