import { test, expect } from "@playwright/test";
import { build } from "esbuild";

test("@upscale @retry saving the old image keeps the replacement available", async ({ page }) => {
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
        import { mountDrawer, needs } from "./src/tools/studio.js";
        import { DRAWERS } from "./src/tools/drawers.js";
        let attempts = 0;
        needs.upscale.open = async (ctx, [file]) => {
          if (file.name === "second.png" && ++attempts === 1)
            throw Object.assign(new Error("Failed to fetch"), { stage: "model_fetch" });
          const label = document.createElement("p");
          label.textContent = "Showing " + file.name;
          const save = document.createElement("button");
          save.textContent = "Save PNG";
          save.onclick = () => ctx.run(async job => {
            job.status("Saving PNG...");
            job.exportReady();
          });
          ctx.show(label, save);
        };
        const panel = mountDrawer(DRAWERS.find(t => t.id === "upscale"), {
          container: document.body, onStatus() {}, isStandalone: () => true,
        });
        window.choosePhoto = name => panel.acceptFiles([new File(["image"], name)], { via: "drop" });
      `,
    },
    bundle: true, write: false, format: "esm", define: { __SITE_BUILD__: "true" },
  });
  await page.route("**/*", route => route.abort());
  await page.addScriptTag({ type: "module", content: bundle.outputFiles[0].text });
  await page.waitForFunction(() => !!window.choosePhoto);
  await page.evaluate(() => window.choosePhoto("first.png"));
  await expect(page.getByText("Showing first.png")).toBeVisible();
  await page.evaluate(() => window.choosePhoto("second.png"));
  const retry = page.getByRole("button", { name: "Load again" });
  await expect(retry).toBeVisible();
  await page.getByRole("button", { name: "Save PNG" }).click();
  await expect(retry).toBeVisible();
  await expect(page.getByText("Showing first.png")).toBeVisible();
  await retry.click();
  await expect(page.getByText("Showing second.png")).toBeVisible();
  await expect(retry).toBeHidden();
});
