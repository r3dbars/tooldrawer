import { test, expect, download } from "../fixture.mjs";

test("@cutout recovers from a corrupt paste and keeps preview changes out of the PNG", async ({ page }) => {
  await page.goto("/cutout");
  const studio = page.locator("main:not([hidden]) .studio");
  const button = name => studio.getByRole("button", { name, exact: true });
  const save = () => download(page, button("Save transparent PNG"), /-cutout\.png$/);
  await expect(studio.locator(".pick")).toBeVisible();

  // Dispatch clipboard files without reading or replacing the system clipboard.
  async function paste(name) {
    return page.evaluate(async name => {
      let blob = new Blob(["broken PNG"]);
      if (name === "cabinet.png") {
        const image = new Image();
        image.src = "/art/drawer.webp";
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = 640;
        canvas.height = 427;
        const ctx = canvas.getContext("2d");
        // Start opaque so an unchanged copy cannot pass the transparency check.
        ctx.fillStyle = "#c8dce7";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
        blob = await new Promise(resolve => canvas.toBlob(resolve));
      }
      const clipboardData = new DataTransfer();
      clipboardData.items.add(new File([blob], name, { type: "image/png" }));
      const event = new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true });
      document.body.dispatchEvent(event);
      return event.defaultPrevented;
    }, name);
  }

  expect(await paste("broken.png")).toBe(true);
  await expect(studio.getByRole("status")).toContainText("Could not open ");
  await expect(button("Choose another")).toBeHidden();
  await expect(button("Choose a photo")).toBeEnabled();
  await expect(button("Save transparent PNG")).toBeHidden();

  expect(await paste("cabinet.png")).toBe(true);
  await expect(studio.locator("progress")).toBeHidden({ timeout: 120_000 });
  await expect(studio.locator(".readout")).toHaveText("");
  await expect(studio.locator(".filename")).toHaveText("cabinet.png");
  await expect(button("Choose another")).toBeHidden();
  const slider = studio.getByRole("slider", { name: "Reveal original photo" });
  const stage = studio.locator(".checker");
  await expect(slider).toHaveAttribute("aria-valuenow", "0");
  await expect(button("Transparent")).toHaveAttribute("aria-pressed", "true");

  const baseline = await save();
  expect(baseline.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  const inspect = bytes => page.evaluate(async base64 => {
    const image = new Image();
    image.src = "data:image/png;base64," + base64;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(image, 0, 0);
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let clear = 0, nearOpaque = 0, opaque = 0;
    for (let i = 3; i < pixels.length; i += 4) {
      if (pixels[i] === 0) clear++;
      if (pixels[i] >= 240) nearOpaque++;
      if (pixels[i] === 255) opaque++;
    }
    return { clear, nearOpaque, opaque, corner: Array.from(pixels.slice(0, 4)) };
  }, bytes.toString("base64"));
  const alpha = await inspect(baseline);
  expect(alpha.clear).toBeGreaterThan(1000);
  expect(alpha.nearOpaque).toBeGreaterThan(1000);
  expect(alpha.corner[3]).toBe(0);

  await slider.press("End");
  await expect(slider).toHaveAttribute("aria-valuenow", "100");
  // The original covers the picture from the left edge to the handle.
  await expect(stage.locator(".compare-side:has(.before)")).toHaveCSS("clip-path", "inset(0px 0% 0px 0px)");
  expect((await save()).equals(baseline), "full original reveal").toBe(true);
  await slider.press("Home");
  await expect(slider).toHaveAttribute("aria-valuenow", "0");
  await expect(stage.locator(".compare-side:has(.before)")).toHaveCSS("clip-path", "inset(0px 100% 0px 0px)");
  for (const [mode, shade] of [["White", 255], ["Dark", 34]]) {
    await button(mode).click();
    await expect(button(mode)).toHaveAttribute("aria-pressed", "true");
    await expect(stage).toHaveCSS("background-color", `rgb(${shade}, ${shade}, ${shade})`);
    await expect(button("Save transparent PNG")).toBeHidden();
    const colored = button(`Save with ${mode.toLowerCase()} background`);
    const output = await inspect(await download(page, colored, new RegExp(mode + ".*\\.png$", "i")));
    expect(output.opaque).toBe(640 * 427);
    expect(output.corner).toEqual([shade, shade, shade, 255]);
    await button("Transparent").click();
    await expect(button("Transparent")).toHaveAttribute("aria-pressed", "true");
    expect((await save()).equals(baseline), mode + " then transparent").toBe(true);
  }
  await expect(stage).toHaveCSS("background-image", /repeating-conic-gradient/);
});
