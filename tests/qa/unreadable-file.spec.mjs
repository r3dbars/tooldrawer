import { test, expect } from "./fixture.mjs";

test("@transcribe a file it cannot read leaves the keyboard on Choose file", async ({ page }) => {
  await page.goto("/transcribe");
  const choose = page.locator("#tx-pickBtn");
  const picker = page.waitForEvent("filechooser");
  await choose.press("Enter");
  await (await picker).setFiles({ name: "broken.mp3", mimeType: "audio/mpeg", buffer: Buffer.from("this is not a recording") });
  await expect(page.locator("#tx-err")).toContainText("Could not read that file as audio");
  await expect(choose).toBeFocused();
});
