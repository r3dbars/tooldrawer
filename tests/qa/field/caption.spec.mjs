import { test, expect, download } from "../fixture.mjs";

test("@caption sample stays editable and exports subtitles without MediaRecorder", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "MediaRecorder", { value: undefined });
  });
  await page.goto("/caption");
  const panel = page.locator('main[data-panel="caption"]');
  const button = name => panel.getByRole("button", { name, exact: true });
  await button("Try a sample").click();
  await expect(panel.getByText("Video rendering is unavailable here.", { exact: false }))
    .toBeVisible({ timeout: 120_000 });
  await expect(button("Create video")).toHaveCount(0);

  const captions = panel.getByRole("textbox", { name: /^Caption at / });
  const first = captions.first();
  await expect(first).toHaveValue(/kite/i);
  const edited = "A bright red kite.";
  await first.fill(edited);
  const cues = await panel.locator("video").evaluate(video =>
    Array.from(video.textTracks[0].cues, cue => [cue.startTime, cue.endTime, cue.text]));
  expect(cues[0][2]).toBe(edited);

  const srt = await download(page, button("Save SRT"), /^captions\.srt$/);
  const vtt = await download(page, button("Save VTT"), /^captions\.vtt$/);
  const time = seconds => new Date(Math.round(seconds * 1000)).toISOString().slice(11, 23);
  const body = cues.map(([start, end, text], i) =>
    `${i + 1}\n${time(start)} --> ${time(end)}\n${text.trim()}\n`).join("\n");
  expect(srt.toString()).toBe(body.replace(/(\d{2}:\d{2}:\d{2})\./g, "$1,"));
  expect(vtt.toString()).toBe("WEBVTT\n\n" + body);
  await expect(first).toHaveValue(edited);

  await captions.nth(1).fill("   ");

  const txt = await download(page, button("Save TXT"), /^captions\.txt$/);
  expect(txt.toString()).toBe([edited, ...cues.slice(2).map(([, , text]) => text.trim())].join("\n"));
  await captions.nth(1).clear();
  expect(await download(page, button("Save TXT"), /^captions\.txt$/)).toEqual(txt);
  for (const caption of await captions.all()) await caption.clear();
  for (const type of ["TXT", "SRT", "VTT"]) await expect(button("Save " + type)).toBeDisabled();
  await first.fill("Only this cue");
  for (const type of ["TXT", "SRT", "VTT"]) await expect(button("Save " + type)).toBeEnabled();
  const restored = await download(page, button("Save SRT"), /^captions\.srt$/);
  expect(restored.toString()).toMatch(/^1\n[^\n]+\nOnly this cue\n$/);
  expect(txt.toString()).not.toMatch(/-->|\d{2}:\d{2}:\d{2}/);
});
