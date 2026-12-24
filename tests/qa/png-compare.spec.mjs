import { build } from "esbuild";
import { test, expect } from "./fixture.mjs";

test("@upscale PNG export preserves enhanced comparison pixels", async ({ page }) => {
  const { outputFiles } = await build({
    stdin: { resolveDir: process.cwd(), contents: `
      export { png } from "./src/tools/local-vision.js";
      export { imageCompare } from "./src/ui/components/image-compare.js";
    ` },
    bundle: true, write: false, format: "iife", globalName: "kit",
  });
  await page.addScriptTag({ content: outputFiles[0].text });
  const pixels = await page.evaluate(async () => {
    const canvas = color => {
      const image = document.createElement("canvas");
      const ctx = image.getContext("2d");
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, image.width, image.height);
      return image;
    };
    const result = canvas("#40a020");
    const blob = await window.kit.png(result, true); // Formerly erased the enhanced half.
    const view = window.kit.imageCompare(canvas("blue"), result, false, () => {});
    document.body.append(view);
    const copy = canvas("red");
    copy.getContext("2d").drawImage(await createImageBitmap(blob), 0, 0);
    await window.kit.png(result);
    return [view.querySelectorAll("canvas")[1], copy].map(image =>
      [...image.getContext("2d").getImageData(220, 75, 1, 1).data]);
  });
  expect(pixels).toEqual([[64, 160, 32, 255], [64, 160, 32, 255]]);
});
