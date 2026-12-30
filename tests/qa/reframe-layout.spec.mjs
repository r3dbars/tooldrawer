import { test, expect } from "./fixture.mjs";
import { chooseRight, open, openSample, reframeReady, replaceWorker, steadyWorker, WIDE_CLIP } from "./helpers/reframe.mjs";

// Where things are in Reframe Video, and what it says before and around a result: Play and Save on
// screen when a video opens, the framing keys near the picture, a phone on its side, a damaged file
// and an unsaved video. No test here runs the models.

// Where the page rests, once a smooth scroll has ended.
const resting = async page => {
  let last = -1;
  await expect.poll(async () => { const was = last; last = await page.evaluate(() => scrollY); return last === was; }, { intervals: [200] }).toBe(true);
  return last;
};
for (const [width, height] of [[1280, 800], [1280, 640]]) {
  test(`@reframe-video @desktop Play and Save are on screen when the video opens at ${width} x ${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const { panel, button } = await open(page);
    await button("Try a sample").click();
    await reframeReady(panel, 60_000);
    for (const key of ["Play", "Save video"]) await expect(button(key)).toBeInViewport({ ratio: 1 });
    const at = await resting(page);
    expect(await panel.locator(".rf-stage").evaluate(node => -node.getBoundingClientRect().top / node.offsetHeight), "the part of the preview above the window").toBeLessThan(0.25);
    // Only when it opens. An edit leaves the page where it is.
    await page.evaluate(() => scrollTo({ top: 60, behavior: "instant" }));
    await chooseRight(panel);
    expect(await resting(page), "it opened at " + at).toBe(60);
  });
}

test("@reframe-video @desktop a page the person has scrolled is left alone", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 420 });
  await replaceWorker(page, steadyWorker({ load: 1500, look: 1, score: 1 }));
  const { panel, button } = await open(page);
  // With a mouse. For a keyboard, the page moves to show the key that has the focus.
  const chooser = page.waitForEvent("filechooser");
  await button("Choose a video").click();
  await (await chooser).setFiles(WIDE_CLIP);
  await expect(panel.getByRole("progressbar")).toBeVisible();
  await page.evaluate(() => scrollTo({ top: 40, behavior: "instant" }));
  const at = await page.evaluate(() => scrollY);
  expect(at, "the first screen can scroll").toBeGreaterThan(1);
  await reframeReady(panel, 60_000);
  expect(await resting(page)).toBe(at);
});

test("@reframe-video @mobile a phone on its side opens on the whole preview", async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 });
  const { panel } = await openSample(page);
  await expect(panel.locator(".rf-stage")).toBeInViewport({ ratio: 1 });
});

test("@reframe-video @desktop the first screen is as wide as the other tools', and a result makes room", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const wide = async () => (await page.locator("#topbar").boundingBox()).width;
  await page.goto("/edit-video");
  const others = await wide(), { panel, button } = await open(page);
  expect(await wide()).toBe(others);
  await button("Try a sample").click();
  await reframeReady(panel, 60_000);
  expect(await wide()).toBeGreaterThan(others);
});

const lineTop = panel => panel.locator(".rf-line").evaluate(node => Math.round(node.getBoundingClientRect().top + scrollY));
test("@reframe-video @mobile on a phone on its side the preview fits, and Whole picture leaves the timeline still", async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 });
  const { panel, button, note } = await openSample(page), was = await lineTop(panel);
  expect((await panel.locator(".rf-stage").boundingBox()).height).toBeLessThan(390);
  await button("Whole picture").click();
  await expect(note).toHaveText("Section 1 now shows the whole picture.");
  expect(await lineTop(panel)).toBe(was);
});

test("@reframe-video @mobile turning a phone in Framing keeps the keys in the order they are seen", async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 });
  const { panel, button } = await openSample(page), was = await lineTop(panel);
  // Where each key is in the page's own order, which Tab and a screen reader follow.
  const order = () => panel.locator(".rf").evaluate(root => ["Next cut", "Undo", "Whole picture", "Play", "Save video"]
    .map(name => [...root.querySelectorAll("button")].findIndex(node => (node.getAttribute("aria-label") || node.textContent) === name)));
  await page.setViewportSize({ width: 390, height: 844 });
  await button("Framing").click();
  await expect.poll(async () => { const now = await order(); return now.every((n, i) => !i || n > now[i - 1]); }).toBe(true);
  await page.setViewportSize({ width: 844, height: 390 });
  await expect.poll(async () => { const [, undo, , play] = await order(); return play < undo; }).toBe(true);
  expect(await lineTop(panel), "turned back, everything is where it was").toBe(was);
});

for (const [width, height] of [[320, 568], [390, 844]]) {
  test(`@reframe-video @mobile Framing keeps its keys near the picture, and Save still, at ${width} x ${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const { button, guide, note } = await openSample(page);
    await button("Framing").click();
    const top = async node => Math.round((await node.boundingBox()).y + await page.evaluate(() => scrollY)), box = key => top(button(key));
    const save = await box("Save video"), picture = await top(guide);
    expect(await box("Split screen")).toBeLessThan(save);
    expect(await box("Split screen") + 44 - picture, "the picture and the keys fit on one screen").toBeLessThan(height);
    for (const [key, text] of [["Split screen", "shows two people, one above the other"], ["Whole picture", "shows the whole picture"], ["Follow speaker", "follows the person on the left"]]) {
      await button(key).click();
      await expect(note).toHaveText(`Section 1 now ${text}.`);
      expect(await box("Save video"), "Save after " + key).toBe(save);
    }
    await button("Preview").click();
    expect(await box("Save video"), "Preview keeps Save above the section").toBeLessThan(await box("Split screen"));
  });
}

test("@reframe-video @error a damaged MP4 is called damaged", async ({ page }) => {
  const { panel, choose } = await open(page);
  await choose({ name: "broken.mp4", mimeType: "video/mp4", buffer: Buffer.from("Buy lemons.") });
  await expect(panel.locator(".readout")).toHaveText("broken.mp4 is damaged or not really a video. Try another copy.");
});

test("@reframe-video Start over on an untouched video says it is not saved yet", async ({ page }) => {
  await replaceWorker(page, steadyWorker({ load: 1, look: 1, score: 1 }));
  const { panel, button, choose } = await open(page);
  await choose(WIDE_CLIP);
  await reframeReady(panel, 60_000);
  const dialog = page.locator("dialog[open]"), gone = () => expect(page.locator("dialog.host-save")).toHaveCount(0);
  await button("Start over").click();
  await expect(dialog).toContainText("This video is not saved yet. Start over anyway?");
  await dialog.getByRole("button", { name: "Keep it" }).click();
  await gone();
  await expect(panel.locator(".rf")).toBeVisible();
  await choose(WIDE_CLIP);
  await expect(dialog).toContainText("This video is not saved yet. Open another video anyway?");
  await dialog.getByRole("button", { name: "Keep it" }).click();
  await gone();
  await button("Whole picture").click();
  await button("Start over").click();
  await expect(dialog).toContainText("Start over and lose your edits?");
  await dialog.getByRole("button", { name: "Discard edits" }).click();
  await expect(panel.locator(".rf")).toHaveCount(0);
});
