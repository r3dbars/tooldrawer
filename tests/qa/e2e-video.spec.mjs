import { test, expect, download } from "./fixture.mjs";
import { intercepted } from "./capture-metrics.mjs";
import { checkEdited, cleanUp, savedLength, videoStats, EDIT_VIDEO_READY, EDIT_VIDEO_SAVE, SAVED_NAME } from "./helpers/video.mjs";
import { judgeWeb, pickTools, settledWeb } from "../../scripts/qa/telemetry-coverage.mjs";

// Both video tools on the website, from their samples to the saved files, with the basic
// diagnostics the run sends. The same job in a chat card is in directory-acceptance.spec.mjs.
// Typing, selecting and other edits are in edit-video.spec.mjs.

// From the sample's script and file name. None of them may appear in a report.
const LEAKS = ["friday", "tuesday", "two more days", "sample video", "sample-video", ".mp4", ".webm", "blob:"];

async function captureVideoReports(page) {
  const events = [], bodies = [];
  await page.route(/\/api\/events$/, route => {
    const req = route.request();
    if (req.method() !== "POST") return route.fallback();
    intercepted.add(req);
    bodies.push(req.postData());
    events.push(...req.postDataJSON());
    return route.fulfill({ status: 202, headers: { "x-accepted-events": String(req.postDataJSON().length) } });
  });
  return { events, bodies };
}

async function checkVideoReports({ events, bodies }, id, privateWords = []) {
  // The analysis and the save each report a start and an ending, and nothing says what was said.
  await expect.poll(() => settledWeb(events, id), { timeout: 30_000 }).toBe(true);
  await expect.poll(() => events.filter(e => e.event === "export").map(e => e.action)).toEqual(["requested", "browser_started"]);
  const { gaps, detail } = judgeWeb(pickTools(id)[0], events);
  expect(gaps, JSON.stringify(detail)).toEqual([]);
  // The judge accepts any fixed model label. "other" would hide which model failed or ran slowly.
  expect(events.filter(e => e.event === "model_load" && (e.model_id ?? "other") === "other").map(e => e.action), "unnamed model").toEqual([]);
  expect(events.filter(e => e.basic !== true)).toEqual([]);
  expect(events.filter(e => e.event === "run_finished" && e.tool === id).map(e => e.action)).toEqual(["step_complete", "step_complete"]);
  const sent = bodies.join("\n").toLowerCase();
  for (const word of [...LEAKS, ...privateWords]) expect(sent, "report contains " + word).not.toContain(word);
}

test("@e2e @edit-video website: the sample loses its ums and long pause and saves a real video", { tag: "@required" }, async ({ page }) => {
  test.setTimeout(EDIT_VIDEO_READY + EDIT_VIDEO_SAVE + 120_000);
  const reports = await captureVideoReports(page);
  await page.goto("/edit-video");
  const panel = page.locator('main[data-panel="edit-video"]');
  const button = name => panel.getByRole("button", { name, exact: true });
  await expect(button("Choose a video")).toBeVisible();
  await button("Try a sample").click();
  await expect(panel.locator(".ev-text")).toContainText(/friday/i, { timeout: EDIT_VIDEO_READY });
  await expect(panel.locator(".ev-text")).toContainText(/tuesday/i);
  await expect(button("Cancel")).toBeHidden();
  const original = await cleanUp(panel);
  const bytes = await download(page, button("Save video"), SAVED_NAME);
  const shown = await savedLength(panel);
  checkEdited(await videoStats(page, bytes), { original, shown });

  await checkVideoReports(reports, "edit-video");
});

test("@e2e @add-captions website transcribes, corrects and burns captions into a video", { tag: "@required" }, async ({ page }) => {
  test.setTimeout(EDIT_VIDEO_READY + EDIT_VIDEO_SAVE + 120_000);
  const reports = await captureVideoReports(page);
  const speech = [];
  page.context().on("request", req => {
    if (/huggingface\.co\/.*cohere-transcribe/.test(req.url())) speech.push(req.url());
  });
  await page.goto("/add-captions");
  await expect.poll(() => speech.length).toBeGreaterThan(0);
  const panel = page.locator('main[data-panel="add-captions"]');
  const button = name => panel.getByRole("button", { name, exact: true });
  await button("Try a sample").click();
  await expect(button("One word")).toHaveAttribute("aria-pressed", "true", { timeout: EDIT_VIDEO_READY });
  await button("Play").click();
  await expect.poll(() => panel.locator("video").evaluate(v => v.currentTime)).toBeGreaterThan(0.6);
  await button("Pause").click();
  for (const name of ["Karaoke", "Stack", "Editorial", "Classic", "One word", "Highlight"]) {
    await button(name).click();
    await expect(button(name)).toHaveAttribute("aria-pressed", "true");
  }
  await button("Mint").click();
  await button("Edit text").click();
  const fields = panel.locator(".cc-transcript textarea");
  await expect(fields.first()).toBeVisible();
  const transcript = await fields.evaluateAll(items => items.map(x => x.value).join(" "));
  expect(transcript).toMatch(/started this podcast in a closet/i);
  expect(transcript).toMatch(/studio/i);
  const first = fields.first();
  const original = await first.inputValue(), corrected = original.replace(/podcast/i, "show");
  await first.fill(corrected);
  await button("Undo").click();
  await expect(first).toHaveValue(original);
  await button("Redo").click();
  await expect(first).toHaveValue(corrected);
  await first.focus();
  const bytes = await download(page, button("Save video"), /-captioned\.(mp4|webm)$/);
  const stats = await videoStats(page, bytes);
  expect([stats.width, stats.height]).toEqual([540, 960]);
  expect(stats.duration).toBeCloseTo(4.58, 0);
  expect(stats.speech).toBeGreaterThan(2);
  // Compare the colored word with the silence between sentences. The
  // original picture has no mint block in this part of the image.
  const pixels = await page.evaluate(async data => {
    const video = document.createElement("video");
    video.src = URL.createObjectURL(new Blob([Uint8Array.from(atob(data), c => c.charCodeAt(0))]));
    const g = new OffscreenCanvas(540, 960).getContext("2d");
    const count = async time => {
      await new Promise(resolve => { video.onseeked = resolve; video.currentTime = time; });
      g.drawImage(video, 0, 0);
      const p = g.getImageData(0, 540, 540, 300).data;
      let n = 0;
      for (let i = 0; i < p.length; i += 4) if (p[i] < 170 && p[i+1] > 228 && p[i+2] < 215) n++;
      return n;
    };
    const counts = [await count(1.12), await count(2.75), await count(3.85)];
    URL.revokeObjectURL(video.src);
    return counts;
  }, bytes.toString("base64"));
  expect(pixels[0]).toBeGreaterThan(500);
  expect(pixels[1]).toBeLessThan(100);
  expect(pixels[2]).toBeGreaterThan(500);
  expect(new Set(speech).size).toBe(speech.length);
  await checkVideoReports(reports, "add-captions", ["podcast", "closet", "studio", "started this", "this show"]);
});
