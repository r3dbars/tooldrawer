import { test, expect } from "../fixture.mjs";

async function sendDocument(studio, action, title) {
  const prevented = await studio.evaluate(async (target, { action, title }) => {
    const sheet = document.createElement("canvas");
    sheet.width = 800;
    sheet.height = 320;
    const ctx = sheet.getContext("2d");
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, sheet.width, sheet.height);
    ctx.fillStyle = "black";
    ctx.font = "48px Arial";
    ctx.fillText(title, 50, 80);
    ctx.fillText("Blue room", 275, 180);
    const png = await new Promise(resolve => sheet.toBlob(resolve));
    const data = new DataTransfer();
    data.items.add(new File([png], title + ".png", { type: "image/png" }));
    const options = { bubbles: true, cancelable: true };
    const event = action === "paste"
      ? new ClipboardEvent("paste", { ...options, clipboardData: data })
      : new DragEvent("drop", { ...options, dataTransfer: data });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  }, { action, title });
  expect(prevented).toBe(true);
}

for (const action of ["paste", "drop"]) {
  test(`@redact accidental ${action} preserves the masked document until Start over`, async ({ page }) => {
    await page.goto("/redact");
    const studio = page.locator("main:not([hidden]) .studio");
    const canvas = studio.locator("canvas.redaction");
    const count = studio.locator(".rail .note");
    const filename = studio.locator(".filename");
    const pixels = () => canvas.evaluate(c => c.toDataURL());

    await sendDocument(studio, "paste", "Booking");
    await expect(count).toHaveText("0 masks", { timeout: 120_000 });
    const save = studio.getByRole("button", { name: "Save flattened PNG" });
    await expect(save).toBeDisabled();
    const original = await pixels();
    await canvas.scrollIntoViewIfNeeded();
    const { x, y, width, height } = await canvas.boundingBox();
    await page.mouse.move(x + width * 0.25, y + height * 0.35);
    await page.mouse.down();
    await page.mouse.move(x + width * 0.75, y + height * 0.65, { steps: 4 });
    await page.mouse.up();
    await expect(count).toHaveText("1 mask");
    await expect(save).toBeEnabled();
    const masked = await pixels();
    expect(masked === original).toBe(false);

    await sendDocument(studio, action, "Replacement");
    await expect(studio.getByRole("status")).toContainText("Choose Start over");
    await expect(filename).toHaveText("Booking.png");
    await expect(count).toHaveText("1 mask");
    expect(await pixels() === masked).toBe(true);
    await studio.getByRole("button", { name: "Undo mask" }).click();
    await expect(count).toHaveText("0 masks");
    await expect(save).toBeDisabled();
    expect(await pixels() === original).toBe(true);

    await studio.getByRole("button", { name: "Start over" }).click();
    await expect(canvas).toHaveCount(0);
    await expect(studio.locator(".intake")).toBeVisible();
    await sendDocument(studio, action, "Replacement");
    await expect(filename).toHaveText("Replacement.png");
    await expect(count).toHaveText("0 masks", { timeout: 120_000 });
    expect(await pixels() === original).toBe(false);
  });
}
