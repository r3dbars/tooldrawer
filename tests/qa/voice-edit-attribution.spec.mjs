import { capture } from "./capture-metrics.mjs";
import { test, expect } from "./fixture.mjs";
import { validEvent } from "../../src/worker/observability.js";

// Synthetic draft. It must reach the clipboard and never a metric.
const draft = "Ferns 7319 grew behind the quiet mill.";
const sampleWords = ["tiny radio", "windowsill", "sound of the sea"];

test("@voice @telemetry editing a local sample draft without regenerating detaches copy from the old run and feedback", async ({ page }) => {
  const events = await capture(page);
  await page.goto("/privacy#usage");
  await page.locator("#usage-choice").check();

  await page.addInitScript(() => { if (location.protocol === "http:") localStorage.setItem("tooldrawer:voice-model", "small"); });
  await page.goto("/voice");
  await expect(page.locator("#v-model")).toHaveValue("small");

  const play = page.locator("#v-playBtn");
  const editBtn = page.locator("#v-editBtn");
  const copy = page.getByRole("button", { name: "Copy text" });
  const feedback = page.getByRole("group", { name: "Was this result helpful?" });
  const starts = () => events.filter(e => e.event === "run_started");
  const copies = () => events.filter(e => e.event === "action_taken" && e.action === "copied");

  // Real local sample run. Feedback and copy attach to this run.
  await play.click();
  await expect(feedback).toBeVisible({ timeout: 120_000 });
  await expect.poll(() => events.some(e => e.event === "run_finished" && e.tool === "voice" && e.action === "ready")).toBe(true);
  expect(starts()).toHaveLength(1);
  const started = starts()[0];
  expect(started).toMatchObject({ tool: "voice", action: "sample" });
  expect(started.run).toBeTruthy();

  await copy.click();
  const sampleText = await page.evaluate(() => window.copied);
  expect(sampleText).toContain(sampleWords[0]);
  await expect.poll(() => copies().length).toBe(1);
  expect(copies()[0]).toMatchObject({ tool: "voice", target: "script", run: started.run, workflow: started.workflow });

  // Edit the draft and leave edit mode without pressing Play.
  await editBtn.click();
  await page.locator("#v-editor").fill(draft);
  await expect(feedback).toHaveCount(0);
  await editBtn.click();
  await expect(page.locator("#v-reader")).toHaveText(draft);
  await expect(play).toHaveAccessibleName("Play");
  expect(await page.evaluate(() => ({ paused: player.paused, src: player.src }))).toEqual({ paused: true, src: "" });

  await copy.click();
  expect(await page.evaluate(() => window.copied)).toBe(draft);
  await expect.poll(() => copies().length).toBe(2);
  const edited = copies()[1];
  expect(edited).toMatchObject({ tool: "voice", target: "script" });
  expect(edited.run).toBeUndefined();
  expect(edited.workflow).toBeUndefined();

  // No regeneration, no stale feedback group or vote, no restored artifact.
  await expect(feedback).toHaveCount(0);
  expect(starts()).toHaveLength(1);
  expect(events.filter(e => e.event === "feedback")).toEqual([]);
  expect(events.filter(e => e.event === "artifact")).toEqual([]);

  const serialized = JSON.stringify(events);
  for (const secret of [draft, "7319", "Ferns", "quiet mill", sampleText, ...sampleWords])
    expect(serialized).not.toContain(secret);
  for (const e of events) {
    expect(e.surface).toBe("web");
    expect(validEvent(e), JSON.stringify(e)).toBe(true);
  }
});
