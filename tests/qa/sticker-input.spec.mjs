import { test, expect } from "./fixture.mjs";

test("@compact Dumpling runs face detection on a file and rejects a photo without a face", async ({ page }) => {
  await page.goto("/dumpling");
  const studio = page.locator('main[data-panel="dumpling"] .studio');
  // The built-in wink uses preset coefficients. Supply an actual file to exercise
  // the model loader, decoder and detector without collecting a personal photo.
  await studio.locator('input[type="file"]').setInputFiles("public/art/drawer.webp");
  await expect(studio.getByRole("status")).toContainText("No face found", { timeout: 90000 });
  await expect(studio.getByRole("button", { name: "Save GIF" })).toHaveCount(0);
  await expect(studio.getByRole("button", { name: "Retry" })).toBeVisible();
});
