// Run inside a loop slot. Serve only local modules from memory in an offline,
// temporary profile. No server, user profile, models or GPU required.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
const { chromium, expect } = createRequire(import.meta.url)("@playwright/test");

const origin = "https://history.example";
const path = "/prototypes/flux-next-06/demo.html";
const browser = await chromium.launch({
  channel: "chrome", args: ["--disable-gpu", "--disable-webgpu", "--disable-background-networking"],
});
try {
  const context = await browser.newContext({
    offline: true, serviceWorkers: "block", viewport: { width: 320, height: 720 },
  });
  let unexpected = 0;
  await context.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin || request.method() !== "GET" ||
        !(url.pathname === path || /^\/(src|prototypes\/flux-next-06)\/[\w./-]+\.m?js$/.test(url.pathname))) {
      unexpected++;
      return route.abort();
    }
    const body = await readFile(new URL("../.." + url.pathname, import.meta.url));
    return route.fulfill({ body, contentType: url.pathname === path ? "text/html" : "text/javascript" });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  page.on("pageerror", () => unexpected++);
  page.on("console", msg => { if (msg.type() === "error") unexpected++; });
  await page.addInitScript(() => {
    window.blocked = 0;
    document.addEventListener("securitypolicyviolation", () => window.blocked++);
  });
  const button = name => page.getByRole("button", { name, exact: true });
  const toggle = page.getByRole("checkbox");
  const status = page.getByRole("status");
  const make = button("Make a sample");
  const preview = page.locator("#preview");
  const rows = () => page.evaluate(async () => {
    const { historyStore } = await import("./storage.mjs");
    return (await historyStore()).map(row => Object.keys(row).sort());
  });
  await page.goto(origin + path + "?td_probe=audit");
  await expect(toggle).not.toBeChecked();
  await make.click();
  await expect(preview).toBeVisible();
  assert.deepEqual(await page.evaluate(() => indexedDB.databases()), []);
  await toggle.check();
  await expect(status).toHaveText("No saved images yet.");
  await make.click();
  await expect(status).toContainText("1 saved image");
  await make.click();
  await expect(status).toContainText("2 saved images");
  assert.deepEqual(await rows(), [["id", "png"], ["id", "png"]]);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  assert.equal(await page.evaluate(() => window.blocked), 0);

  await page.reload();
  await expect(toggle).not.toBeChecked();
  await expect(button("Reopen image 1")).toHaveCount(0);
  await button("Show saved images").click();
  await button("Reopen image 2").click();
  await expect(preview).toBeVisible();
  const started = page.waitForEvent("download");
  await page.getByRole("link", { name: "Save PNG" }).click();
  const download = await started;
  assert.equal(download.suggestedFilename(), "tooldrawer-image.png");
  const png = await readFile(await download.path());
  const matches = await page.evaluate(async bytes => {
    const { historyStore } = await import("./storage.mjs");
    const stored = new Uint8Array(await (await historyStore())[1].png.arrayBuffer());
    const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: "image/png" }));
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext("2d");
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();
    return {
      same: bytes.length === stored.length && bytes.every((b, i) => b === stored[i]),
      size: [canvas.width, canvas.height],
      sky: [...ctx.getImageData(0, 0, 1, 1).data],
      sun: [...ctx.getImageData(128, 105, 1, 1).data],
    };
  }, [...png]);
  assert.deepEqual(matches, { same: true, size: [480, 240], sky: [120, 56, 81, 255], sun: [255, 208, 130, 255] });
  await button("Delete image 1").click();
  await expect(status).toContainText("1 saved image");
  await button("Clear history").click();
  await button("Cancel").click();
  assert.equal((await rows()).length, 1);
  await button("Clear history").click();
  await button("Delete all images").click();
  await expect(status).toHaveText("No saved images yet.");
  assert.deepEqual(await rows(), []);
  await expect(preview).toBeVisible();
  await expect(toggle).not.toBeChecked();
  assert.equal(await page.evaluate(() => window.blocked), 0);
  assert.equal(unexpected, 0);
  console.log({ chrome: browser.version(), downloadedBytes: png.length, ...matches, unexpected });
} finally {
  await browser.close();
}
