import { test, expect, download } from "../fixture.mjs";

const COLORS = { White: { css: "rgb(255, 255, 255)", fill: "#fff" }, Dark: { css: "rgb(34, 34, 34)", fill: "#222" } };

test("@cutout White and Dark export the cutout even with the original fully revealed", async ({ page }) => {
  await page.goto("/cutout");
  const studio = page.locator("main:visible .studio");
  const button = name => studio.getByRole("button", { name, exact: true });
  const primary = button("Save transparent PNG");
  const secondary = name => button(`Save with ${name.toLowerCase()} background`);
  const previews = studio.getByRole("group", { name: "Background", exact: true });
  const saves = studio.getByRole("group", { name: "Save", exact: true });
  const stage = studio.locator(".checker");

  await button("Try a sample").click();
  await expect(primary).toBeVisible({ timeout: 120_000 });
  await expect(previews).toBeVisible();
  await expect(previews).toContainText("Background");
  await expect(previews.getByRole("button")).toHaveText(["Transparent", "White", "Dark"]);
  const rows = await previews.getByRole("button").evaluateAll(buttons => buttons.map(b => b.offsetTop));
  expect(new Set(rows).size, "the three preview choices fit on one row").toBe(1);
  await expect(button("Transparent")).toHaveAttribute("aria-pressed", "true");
  await expect(saves.getByRole("button")).toHaveText(["Save transparent PNG"]);
  await expect(studio.getByRole("button", { name: /^Save with/ })).toHaveCount(0);

  const reveal = studio.getByLabel("Reveal original photo");
  await reveal.press("End");
  await expect(reveal).toHaveAttribute("aria-valuenow", "100");

  const flattened = {}, transparent = [await download(page, primary, /\.png$/i)];
  for (const [name, { css }] of Object.entries(COLORS)) {
    await button(name).click();
    await expect(button(name)).toHaveAttribute("aria-pressed", "true");
    await expect(stage).toHaveCSS("background-color", css);
    await expect(stage).toHaveCSS("background-image", "none");
    // One save button, and it names the background on screen.
    await expect(saves.getByRole("button")).toHaveText([`Save with ${name.toLowerCase()} background`]);
    await expect(secondary(name)).toBeEnabled();
    flattened[name] = await download(page, secondary(name), new RegExp(name + ".*\\.png$", "i"));
  }

  await button("Transparent").click();
  await expect(button("Transparent")).toHaveAttribute("aria-pressed", "true");
  await expect(stage).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(stage).toHaveCSS("background-image", /conic-gradient/);
  await expect(saves.getByRole("button")).toHaveText(["Save transparent PNG"]);
  // A color chosen earlier never leaks into the transparent PNG.
  transparent.push(await download(page, primary, /\.png$/i));
  expect(transparent[1].equals(transparent[0])).toBe(true);
  for (const name of Object.keys(COLORS)) await expect(secondary(name)).toBeHidden();

  const url = bytes => {
    expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    return "data:image/png;base64," + bytes.toString("base64");
  };
  for (const [name, { fill }] of Object.entries(COLORS)) {
    const stats = await page.evaluate(async ({ urls, fill }) => {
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
      ctx.fillStyle = fill;
      ctx.fillRect(0, 0, width, height);
      const expected = pixels();

      let clear = 0, subject = 0, mismatches = 0, opaque = 0;
      for (let i = 0; i < source.length; i += 4) {
        if (source[i + 3] === 0) clear++;
        if (source[i + 3] >= 250) opaque++;
        if (source[i + 3] > 128 && Math.min(source[i], source[i + 1], source[i + 2]) < 240) subject++;
        // Allow one level of rounding at partially transparent edges.
        const tolerance = source[i + 3] === 0 ? 0 : 1;
        if (actual[i + 3] !== 255 ||
            Math.abs(actual[i] - expected[i]) > tolerance ||
            Math.abs(actual[i + 1] - expected[i + 1]) > tolerance ||
            Math.abs(actual[i + 2] - expected[i + 2]) > tolerance) mismatches++;
      }
      return { clear, subject, opaque, mismatches };
    }, { urls: [url(flattened[name]), url(transparent[0])], fill });
    expect(stats.clear, name).toBeGreaterThan(1000);
    expect(stats.opaque, name).toBeGreaterThan(1000);
    expect(stats.subject, name).toBeGreaterThan(1000);
    expect(stats.mismatches, name).toBe(0);
  }
});
