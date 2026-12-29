// A tool that finished one file keeps working when the connection goes. These tools end
// their worker after each file, so the next one opens the worker and its libraries again.
// Playwright turns the browser's HTTP cache off while a route is set, and that cache is what
// the disconnected runs check. Give each one its own context with no routes.
import { createReadStream, readFileSync } from "node:fs";
import { once } from "node:events";
import { createServer } from "node:http";
import { qaRunUrl } from "../../scripts/loop/qa-run.mjs";
import { VIDEO_ASSETS } from "../../src/tools/edit-video/assets.js";
import { validEvent } from "../../src/worker/event-schema.js";
import { intercepted } from "./capture-metrics.mjs";
import { expect, test } from "./fixture.mjs";
import { savedModels } from "./helpers/media-inference.mjs";
import { momentsFromList } from "../../scripts/parity/moments-list.mjs";

// A trace would keep a copy of every model.
test.use({ trace: "off" });

for (const [id, bucket, first, second, save] of [
  ["find-moments", "td-find-moments-v1", "story.mp4", "story.mp4", "Save list"],
  ["identify-speakers", "td-identify-speakers-v1", "jfk.wav", "podcast.mp3", "Save JSON"],
  ["remove-music", "td-remove-music-v1", "jfk.wav", "podcast.mp3", "Save voice WAV"],
  ["reframe-video", "td-reframe-video-v1", "story.mp4", "story.mp4", "Save video"],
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
      // Only the voice was saved, so the music is asked about.
      if (id === "remove-music" && as === "two") await page.getByRole("dialog").getByRole("button", { name: "Replace tracks", exact: true }).click();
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
    if (save === "Save list") {
      expect(momentsFromList(saved).length).toBeGreaterThan(0);
    } else if (save === "Save JSON") {
      expect(JSON.parse(saved).turns.length).toBeGreaterThan(0);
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

// The shared speech encoder can exceed a private context's single-entry limit.
// Let the real worker save it. Each navigation discards the previous worker
// and any bytes it managed to keep in memory.
test("@add-captions @edit-video @site switching tools reuses the saved speech model", async ({ page, baseURL, modelOrigin }) => {
  test.skip(!modelOrigin, "Set QA_MODEL_CACHE=1 to replay the pinned speech and editing models");
  const encoder = VIDEO_ASSETS.find(f => f.path === "nano/onnx/encoder_model_q4.onnx_data");
  const speech = new Set(VIDEO_ASSETS.filter(f => f.path.startsWith("nano/")).map(f => f.url));
  const requests = [], events = [];
  await page.route(new URL("/api/events", baseURL).href, route => {
    const req = route.request();
    if (req.method() !== "POST") return route.fallback();
    const batch = req.postDataJSON();
    intercepted.add(req);
    events.push(...batch);
    return route.fulfill({ status: 202, headers: { "x-accepted-events": String(batch.length) } });
  });
  page.context().on("request", request => {
    if (request.method() === "GET" && speech.has(request.url())) requests.push(request.url());
  });
  const run = async id => {
    await page.goto(qaRunUrl(new URL("/" + id, baseURL)));
    const panel = page.locator(`main[data-panel="${id}"]`);
    // The samples are already timed, so only a real file reads the speech model.
    await panel.locator('input[type="file"]').setInputFiles("public/examples/story.mp4");
    if (id === "edit-video") await expect(panel.locator(".ev-text")).toContainText(/kite/i, { timeout: 60_000 });
    else await expect(panel.getByRole("button", { name: "Save video" })).toBeEnabled({ timeout: 60_000 });
    await expect(page.locator(".model-note")).toContainText("Ready on this device");
  };
  await run("add-captions");
  expect(requests.filter(url => url === encoder.url)).toHaveLength(1);
  requests.length = 0;
  await run("edit-video");
  await run("add-captions");
  expect(requests).toEqual([]);
  expect(events.length).toBeGreaterThan(0);
  expect(events.every(({ probe, qa_run, ...event }) => probe === "audit" && qa_run === process.env.QA_RUN &&
    event.basic && event.surface === "web" && validEvent(event))).toBe(true);
});
