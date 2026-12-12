import { test, expect, download } from "../fixture.mjs";

test("@cutout White exports the cutout even with the original fully revealed", async ({ page }) => {
  await page.goto("/cutout");
  const studio = page.locator("main:visible .studio");
  const button = name => studio.getByRole("button", { name, exact: true });
  const secondary = button("Save with background");
  const primary = button("Save transparent PNG");

  await button("Try a sample").click();
  await expect(primary).toBeVisible({ timeout: 120_000 });
  await expect(secondary).toBeHidden();
  await button("White").click();
  await expect(button("White")).toHaveAttribute("aria-pressed", "true");
  const reveal = studio.getByLabel("Reveal original photo");
  await reveal.press("End");
  await expect(reveal).toHaveValue("100");
  await expect(secondary).toBeVisible();
  const white = await download(page, secondary, /\.png$/i);
  const transparent = await download(page, primary, /\.png$/i);

  await button("Transparent").click();
  await expect(button("Transparent")).toHaveAttribute("aria-pressed", "true");
  await expect(secondary).toBeHidden();
  await expect(primary).toBeVisible();

  const urls = [white, transparent].map(bytes => {
    expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    return "data:image/png;base64," + bytes.toString("base64");
  });
  const stats = await page.evaluate(async urls => {
    const [saved, cutout] = await Promise.all(urls.map(async url => {
      const image = new Image();
      image.src = url;
      await image.decode();
      return image;
    }));
    const { width, height } = cutout;
    if (saved.width !== width || saved.height !== height) throw Error("PNG dimensions differ");
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    const pixels = () => ctx.getImageData(0, 0, width, height).data;
    ctx.drawImage(saved, 0, 0);
    const actual = pixels();
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(cutout, 0, 0);
    const source = pixels();
    ctx.globalCompositeOperation = "destination-over";
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, width, height);
    const expected = pixels();

    let clear = 0, subject = 0, mismatches = 0;
    for (let i = 0; i < source.length; i += 4) {
      if (source[i + 3] === 0) clear++;
      if (source[i + 3] > 128 && Math.min(source[i], source[i + 1], source[i + 2]) < 240) subject++;
      // Allow one level of rounding at partially transparent edges.
      const tolerance = source[i + 3] === 0 ? 0 : 1;
      if (actual[i + 3] !== 255 ||
          Math.abs(actual[i] - expected[i]) > tolerance ||
          Math.abs(actual[i + 1] - expected[i + 1]) > tolerance ||
          Math.abs(actual[i + 2] - expected[i + 2]) > tolerance) mismatches++;
    }
    return { clear, subject, mismatches };
  }, urls);
  expect(stats.clear).toBeGreaterThan(1000);
  expect(stats.subject).toBeGreaterThan(1000);
  expect(stats.mismatches).toBe(0);
});
