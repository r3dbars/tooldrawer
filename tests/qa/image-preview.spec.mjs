import { readFile } from "node:fs/promises";
import { qaRunHeaders } from "../../scripts/loop/qa-run.mjs";
import { test, expect } from "./fixture.mjs";
import { imageTool, matchPreview } from "./helpers/image-preview.mjs";

test.skip(process.env.QA_MODEL_CACHE !== "1", "Set QA_MODEL_CACHE=1 with cached image models");
test.use({
  extraHTTPHeaders: qaRunHeaders(),
  launchOptions: {
    executablePath: process.env.QA_CHROME_PATH || undefined,
    args: ["--mute-audio", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1" +
      (process.env.RUNTIME_CACHE ? "" : ", EXCLUDE cdn.jsdelivr.net")],
  },
});

// Both sides exceed the 388 px CPU tile limit on the website and in chat.
// Only the alpha of the central patch changes. Name and dimensions stay fixed.
async function variants(page, upscale) {
  const source = await readFile("public/examples/daisy.png");
  const pair = await page.evaluate(async ({ data, upscale }) => {
    const image = new Image();
    image.src = "data:image/png;base64," + data;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = 391;
    canvas.height = 393;
    const g = canvas.getContext("2d");
    g.drawImage(image, 0, 0, 391, 393);
    if (upscale) g.clearRect(0, 0, 20, 20);
    const first = canvas.toDataURL();
    g.globalCompositeOperation = "destination-out";
    g.fillStyle = "rgba(0,0,0,0.625)";
    g.fillRect(183, 184, 25, 25);
    return [first, canvas.toDataURL()];
  }, { data: source.toString("base64"), upscale });
  return pair.map(url => ({ name: "flower.png", mimeType: "image/png", buffer: Buffer.from(url.split(",")[1], "base64") }));
}

for (const panel of [false, true]) {
  for (const tool of ["cutout", "upscale"]) {
    test(`@${tool} ${panel ? "@mcp simulated panel" : "@site website"} saved PNG matches the preview through same-name replacements`, async ({ page, request }) => {
      const upscale = tool === "upscale";
      const scale = upscale ? 4 : 1;
      const { root, button, save } = await imageTool(page, request, tool, panel);
      const preview = upscale ? root.locator(panel ? ".enlargement canvas" : ".compare-side canvas").last()
        : root.getByRole("img", { name: "Transparent cutout" });
      const [a, b] = await variants(page, upscale);
      for (const [index, file] of [a, b, a].entries()) {
        if (index) {
          await button("Start over").click();
          await expect(preview).toBeHidden();
        }
        await root.locator('input[type="file"]').setInputFiles(file);
        await expect(preview.or(button(/ again$/))).toBeVisible({ timeout: 120_000 });
        await expect(preview, await root.locator(".readout").innerText()).toBeVisible();
        if (!upscale && index === 1) {
          await root.getByRole("slider", { name: "Reveal original photo" }).press("End");
          await expect(root.locator(".checker .before")).toBeVisible();
          for (const [name, color] of [["White", "rgb(255, 255, 255)"], ["Dark", "rgb(34, 34, 34)"]]) {
            await button(name).click();
            await expect(root.locator(".checker")).toHaveCSS("background-color", color);
            await expect(button("Save transparent PNG")).toBeHidden();
            const suffix = name.toLowerCase();
            await matchPreview(preview, () => save(`Save with ${suffix} background`, `flower-cutout-${suffix}.png`), { background: color });
          }
          await button("Transparent").click();
          await expect(button("Transparent")).toHaveAttribute("aria-pressed", "true");
          await expect(root.locator(".checker")).toHaveCSS("background-image", /conic-gradient/);
        }
        const full = await matchPreview(preview, () => upscale
          ? save("Save PNG", "flower-upscaled.png")
          : save("Save transparent PNG", "flower-cutout.png"));
        expect(full.size).toEqual([391 * scale, 393 * scale]);
        expect(full.corner).toBe(0);
        if (index === 1) {
          expect(full.center).toBeGreaterThan(75);
          expect(full.center).toBeLessThanOrEqual(96);
        } else expect(full.center).toBe(255);
        if (upscale && index === 1) {
          await root.getByRole("spinbutton").fill("317");
          const resized = await matchPreview(preview, () => save("Save PNG", "flower-upscaled-317.png"), { width: 317 });
          expect(resized.size).toEqual([317, 319]);
        }
      }
    });
  }
}
