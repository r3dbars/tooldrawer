// A tool that finished one file keeps working when the connection goes. These tools end
// their worker after each file, so the next one opens the worker and its libraries again.
// Playwright turns the browser's HTTP cache off while a route is set, and that cache is what
// this checks. So this uses a context of its own, with no routes.
import { createReadStream, readFileSync } from "node:fs";
import { once } from "node:events";
import { createServer } from "node:http";
import { expect, test } from "@playwright/test";
import { qaRunUrl } from "../../scripts/loop/qa-run.mjs";
import { savedModels } from "./helpers/media-inference.mjs";

// A trace would keep a copy of every model.
test.use({ trace: "off" });

for (const [id, bucket, first, second, save] of [
  ["find-moments", "td-find-moments-v1", "story.mp4", "story.mp4", "Save JSON"],
  ["identify-speakers", "td-identify-speakers-v1", "jfk.wav", "podcast.mp3", "Save JSON"],
  ["remove-music", "td-remove-music-v1", "jfk.wav", "podcast.mp3", "Save voice WAV"],
  ["reframe-video", "td-reframe-video-v1", "story.mp4", "story.mp4", "Save video"],
  // Not Add Captions or Remove Fillers & Pauses. Their 423 MB model file does not fit in
  // the Cache Storage of a test's private context, so check them in a real profile.
]) test(`@${id} @site a second file finishes and saves with the connection gone`, async ({ browser, baseURL }) => {
  expect(new URL(baseURL).hostname).toBe("127.0.0.1");
  // Reframe Video's models are kept by a run with QA_MODEL_CACHE=1.
  const own = id !== "reframe-video";
  test.skip(!own && process.env.QA_MODEL_CACHE !== "1", "needs QA_MODEL_CACHE=1 and the models it keeps");
  const files = await (own ? savedModels(id) : savedModels(id, "dist/qa-models")), byPath = new Map([...files.values()].map(f => ["/" + f.pin.sha256, f]));
  const server = createServer((req, res) => {
    const file = byPath.get(req.url);
    if (!file) return res.writeHead(404).end();
    res.writeHead(200, { "content-length": file.pin.bytes, "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin" });
    createReadStream(file.path).pipe(res);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const context = await browser.newContext({ baseURL, serviceWorkers: "block" });
  try {
    const page = await context.newPage();
    const from = "http://127.0.0.1:" + server.address().port;
    // The models are already on this device.
    await page.goto(qaRunUrl(new URL("/health", baseURL)));
    await page.evaluate(async ({ bucket, saved }) => {
      const cache = await caches.open(bucket);
      for (const [url, local] of saved) await cache.put(url, await fetch(local));
    }, { bucket, saved: [...files].map(([url, f]) => [url, from + "/" + f.pin.sha256]) });

    await page.goto(qaRunUrl(new URL("/" + id, baseURL)));
    const panel = page.locator(`main[data-panel="${id}"]`), button = panel.getByRole("button", { name: save, exact: true });
    const run = async (name, as) => {
      await panel.locator("input[type=file]").first().setInputFiles({ name: as + name.slice(name.lastIndexOf(".")),
        mimeType: { mp4: "video/mp4", wav: "audio/wav", mp3: "audio/mpeg" }[name.split(".").pop()], buffer: readFileSync("public/examples/" + name) });
      await expect(panel.locator(".filename")).toContainText(as, { timeout: 60_000 });
      await expect(panel.getByRole("button", { name: "Cancel", exact: true })).toBeHidden({ timeout: 120_000 });
      await expect(panel.getByRole("button", { name: "Retry", exact: true })).toBeHidden();
      // The save has its own short limit, so it starts only once the job is done.
      await expect(button).toBeEnabled({ timeout: 120_000 });
      await expect(panel.getByRole("button", { name: "Cancel", exact: true })).toBeHidden();
      const pending = page.waitForEvent("download");
      await button.click();
      const file = await pending;
      expect(file.suggestedFilename()).toContain(as);
      return readFileSync(await file.path());
    };
    expect((await run(first, "one")).length).toBeGreaterThan(100);
    await context.setOffline(true);
    expect(await page.evaluate(() => navigator.onLine)).toBe(false);
    const saved = await run(second, "two");
    if (save === "Save JSON") {
      const data = JSON.parse(saved);
      expect((data.moments ?? data.turns).length).toBeGreaterThan(0);
    } else if (save === "Save video") {
      expect(saved.toString("latin1", 4, 8)).toBe("ftyp");
      expect(saved.length).toBeGreaterThan(20_000);
    } else {
      expect(saved.toString("latin1", 0, 4)).toBe("RIFF");
      let peak = 0;
      for (let i = 44; i + 1 < saved.length; i += 2) peak = Math.max(peak, Math.abs(saved.readInt16LE(i)));
      expect(peak).toBeGreaterThan(1000);
    }
  } finally {
    await context.close();
    server.closeAllConnections();
    server.close();
  }
});
