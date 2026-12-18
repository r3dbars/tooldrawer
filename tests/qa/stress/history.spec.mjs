import { test, expect } from "../fixture.mjs";

const draft = "Keep this voice draft while I check the transcript and remove private details.";

async function switchTool(page, tool) {
  await page.locator("#toolSwitch").click();
  await page.locator(`.dr-item[data-tool="${tool}"]`).click();
  await expect(page).toHaveURL("/" + tool);
  await expect(page.locator("main:visible")).toHaveAttribute("data-panel", tool);
}

async function editVoice(page) {
  await page.locator("#v-editBtn").click();
  await page.locator("#v-editor").fill(draft);
  await page.locator("#v-editor").press("Escape");
  await expect(page.locator("#v-reader")).toHaveText(draft);
}

test("@site Back and Forward revisit each tool with drafts intact", async ({ page }) => {
  await page.goto("/#drawer");
  await page.locator('a[data-tool-card][href="/voice"]').click();
  await editVoice(page);
  await switchTool(page, "transcribe");
  await switchTool(page, "cutout");

  // Check Forward even if Back skipped Transcribe and left the tool view.
  await page.goBack();
  expect.soft(new URL(page.url()).pathname).toBe("/transcribe");
  await page.goForward();
  await expect(page).toHaveURL("/cutout");
  await expect(page.locator("main:visible")).toHaveAttribute("data-panel", "cutout");
  expect(test.info().errors).toHaveLength(0);

  for (const [direction, tool] of [
    ["goBack", "transcribe"], ["goBack", "voice"],
    ["goForward", "transcribe"], ["goForward", "cutout"],
  ]) {
    await test.step(`${direction} to ${tool}`, async () => {
      await page[direction]();
      await expect(page).toHaveURL("/" + tool);
      await expect(page.locator("main:visible")).toHaveAttribute("data-panel", tool);
      if (tool === "voice") await expect(page.locator("#v-reader")).toHaveText(draft);
    });
  }
});

test("@voice leaving Voice pauses playback and returning keeps the draft silent", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("tooldrawer:voice-model", "small"));
  await page.goto("/voice");
  await editVoice(page);
  const play = page.locator("#v-playBtn");
  await play.click();
  await page.waitForFunction(() => {
    const error = document.querySelector("#v-err");
    if (!error.hidden) throw Error(error.innerText);
    return !player.paused && player.currentTime > 0.1;
  }, null, { timeout: 120_000 });
  const audio = await page.evaluateHandle(() => window.player);
  for (const tool of ["transcribe", "cutout", "voice"]) {
    await switchTool(page, tool);
    expect(await audio.evaluate(el => el.paused && !el.ended)).toBe(true);
  }
  await expect(page.locator("#v-reader")).toHaveText(draft);
  await expect(play).toHaveAccessibleName("Play");
});

test("@site Storage starts collapsed each time Text to Speech is reopened", async ({ page }) => {
  await page.goto("/voice");
  const storage = page.locator("#standaloneBar details");
  const clear = page.getByRole("button", { name: "Clear cache" });
  await page.locator("#standaloneBar summary").click();
  await expect(clear).toBeVisible();
  await switchTool(page, "transcribe");
  await expect(storage).toHaveCount(0);
  await expect(clear).toBeHidden();
  const help = page.getByRole("button", { name: "How it works" });
  await help.click();
  await expect(page.getByRole("dialog", { name: "How it works" })).toContainText("about 50 MB");
  await expect(clear).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(help).toBeFocused();
  await switchTool(page, "voice");
  await expect(help).toBeHidden();
  await expect(clear).toBeHidden();
  await switchTool(page, "cutout");
  await expect(storage).toHaveCount(0);
  await switchTool(page, "voice");
  await expect(storage).not.toHaveAttribute("open");
  await expect(clear).toBeHidden();
});
