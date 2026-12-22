import { test, expect, download } from "./fixture.mjs";
import { intercepted } from "./capture-metrics.mjs";
import { checkEdited, cleanUp, savedLength, videoStats, EDIT_VIDEO_READY, EDIT_VIDEO_SAVE, SAVED_NAME } from "./helpers/video.mjs";
import { judgeWeb, pickTools, settledWeb } from "../../scripts/qa/telemetry-coverage.mjs";

// End to end: Edit Video on the website, from its sample to the saved file, with the basic
// diagnostics the run sends. The same job in a chat card is in directory-acceptance.spec.mjs.
// Typing, selecting and other edits are in edit-video.spec.mjs.

// From the sample's script and file name. None of them may appear in a report.
const LEAKS = ["friday", "tuesday", "two more days", "sample video", "sample-video", ".mp4", ".webm", "blob:"];

test("@e2e @edit-video website: the sample loses its ums and long pause and saves a real video", { tag: "@required" }, async ({ page }) => {
  test.setTimeout(EDIT_VIDEO_READY + EDIT_VIDEO_SAVE + 120_000);
  const events = [], bodies = [];
  await page.route(/\/api\/events$/, route => {
    const req = route.request();
    if (req.method() !== "POST") return route.fallback();
    intercepted.add(req);
    bodies.push(req.postData());
    events.push(...req.postDataJSON());
    return route.fulfill({ status: 202, headers: { "x-accepted-events": String(req.postDataJSON().length) } });
  });
  await page.goto("/edit-video");
  const panel = page.locator('main[data-panel="edit-video"]');
  const button = name => panel.getByRole("button", { name, exact: true });
  await expect(button("Choose a video")).toBeVisible();
  await button("Try a sample").click();
  await expect(panel.locator(".ev-text")).toContainText(/friday/i, { timeout: EDIT_VIDEO_READY });
  await expect(panel.locator(".ev-text")).toContainText(/tuesday/i);
  await expect(panel.locator("progress")).toBeHidden();
  const original = await cleanUp(panel);
  const bytes = await download(page, button("Save video"), SAVED_NAME);
  const shown = await savedLength(panel);
  checkEdited(await videoStats(page, bytes), { original, shown });

  // The analysis and the save each report a start and an ending, and nothing says what was said.
  await expect.poll(() => settledWeb(events, "edit-video"), { timeout: 30_000 }).toBe(true);
  await expect.poll(() => events.filter(e => e.event === "export").map(e => e.action)).toEqual(["requested", "browser_started"]);
  const { gaps, detail } = judgeWeb(pickTools("edit-video")[0], events);
  expect(gaps, JSON.stringify(detail)).toEqual([]);
  // The judge accepts any fixed model label. "other" would hide which model failed or ran slowly.
  expect(events.filter(e => e.event === "model_load" && (e.model_id ?? "other") === "other").map(e => e.action), "unnamed model").toEqual([]);
  expect(events.filter(e => e.basic !== true)).toEqual([]);
  expect(events.filter(e => e.event === "run_finished" && e.tool === "edit-video").map(e => e.action)).toEqual(["step_complete", "step_complete"]);
  const sent = bodies.join("\n").toLowerCase();
  for (const word of LEAKS) expect(sent, "report contains " + word).not.toContain(word);
});
