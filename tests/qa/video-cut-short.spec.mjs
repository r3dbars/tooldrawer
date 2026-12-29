import { readFile } from "node:fs/promises";
import { test, expect, download } from "./fixture.mjs";
import { videoStats } from "./helpers/video.mjs";

// The first part of a video whose copy stopped early, with its index at the front, so a browser
// plays what is there. No tool may take it for a whole video, and the whole one must still open.
// Stand-ins answer for the workers, so nothing is downloaded.
const whole = async () => ({ name: "Garden tour.mp4", mimeType: "video/mp4", buffer: await readFile("public/examples/story.mp4") });
const waiting = "self.onmessage = () => {};";
const MISSING = "The end of this video is missing. Copy or download it again, then use the new copy.";

for (const tool of ["edit-video", "add-captions", "reframe-video", "find-moments"]) {
  test(`@${tool} @error a video whose copy stopped early is refused, and the whole one opens next`, async ({ page }) => {
    await page.addInitScript(id => localStorage.setItem("td-manual-model-" + id, "1"), tool);
    const workers = [], reports = [];
    page.on("request", req => { if (/\/api\/events$/.test(req.url()) && req.method() === "POST") reports.push(...JSON.parse(req.postData())); });
    await page.context().route(/huggingface\.co|models\.tooldrawer\.app/, route => route.abort());
    await page.context().route(/\/edit-video-runtime\/(?:reframe-|moments-)?worker\.js/, route => {
      workers.push(route.request().url());
      return route.fulfill({ contentType: "text/javascript", body: waiting, headers: { "cross-origin-resource-policy": "cross-origin", "cross-origin-embedder-policy": "require-corp" } });
    });
    await page.goto("/" + tool);
    const panel = page.locator(`main[data-panel="${tool}"]`), button = name => panel.getByRole("button", { name, exact: true });
    await expect(button("Choose a video")).toBeVisible();
    const video = await whole(), choose = files => panel.locator('input[type="file"]').setInputFiles(files);
    for (const part of [0.4, 0.98]) {
      await choose({ ...video, buffer: video.buffer.subarray(0, Math.floor(video.buffer.length * part)) });
      await expect(panel.getByText(MISSING)).toBeVisible();
      await expect(button("Save video")).toHaveCount(0);
      // The same bytes would fail again. Choosing another file is the way on.
      await expect(button(/ again$/)).toBeHidden();
      await expect(button("Choose a video")).toBeVisible();
    }
    expect(workers, "no model starts for a partial video").toEqual([]);
    await expect.poll(() => reports.filter(e => e.tool === tool && e.event === "error").map(e => `${e.action} ${e.err_code}`), { timeout: 30_000 }).toContain("input_decode unsupported_format");
    expect(JSON.stringify(reports)).not.toMatch(/garden|missing\. Copy/i);

    if (tool === "add-captions") {
      await choose([video, { name: "words.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({ words: [{ text: "Hello", start: 0.3, end: 0.75 }] })) }]);
      const stats = await videoStats(page, await download(page, button("Save video"), /captioned\.(mp4|webm)$/));
      expect(stats.duration).toBeCloseTo(4.75, 1);
    } else {
      await choose(video);
      await expect.poll(() => workers.length, { timeout: 30_000 }).toBeGreaterThan(0);
      await expect(panel.getByText(MISSING)).toHaveCount(0);
    }
  });
}
