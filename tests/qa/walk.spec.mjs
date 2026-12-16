import { test, expect, download } from "./fixture.mjs";

const ids = ["voice", "transcribe", "cutout", "clean-audio", "upscale"];

for (const width of [320, 390, 1280]) {
  test(`@site five demos and the personal note stack at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ colorScheme: width === 390 ? "dark" : "light", reducedMotion: "reduce" });
    await page.goto("/?atelier=1");
    await expect(page.locator("#demo article")).toHaveCount(ids.length);
    await expect(page.locator("#chooser")).toHaveCount(0);
    const add = page.locator(".intro").getByRole("link", { name: "Add to your AI" });
    const section = page.getByRole("region", { name: "What you can do" });
    await expect(add).toBeInViewport({ ratio: 1 });
    await expect(section.getByRole("heading", { level: 2 })).toBeInViewport();
    await expect(section).toHaveCSS("border-top-style", "solid");
    expect((await add.boundingBox()).y).toBeLessThan((await section.boundingBox()).y);
    const script = page.locator("#show-voice .lines");
    await expect(script).toContainText("A tiny radio sat on the windowsill.");
    await expect(script).toBeInViewport({ ratio: 1 });
    await expect(page.locator("#show-voice .listen")).toBeInViewport({ ratio: 1 });
    let bottom = 0;
    for (const id of ids) {
      const demo = page.locator("#show-" + id);
      await expect(demo.locator(".try-example")).toHaveAttribute("href", "/" + id + "#example");
      const box = await demo.boundingBox();
      expect(box.y).toBeGreaterThanOrEqual(bottom);
      bottom = box.y + box.height;
    }
    expect((await page.locator("#why").boundingBox()).y).toBeGreaterThanOrEqual(bottom);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.goto("/?atelier=1#why");
    await expect(page.locator("#why-title")).toBeInViewport();
    await expect(page.locator("#why")).toContainText("small, open-weight models");
    await expect(page.locator("#why .signoff")).toHaveText("Justin");
    await expect(page.locator('#drawer a[href="/tools"]')).toHaveCount(1);
  });
}

test("@site walkthrough comparisons have independent sliders and zoom", async ({ page }) => {
  await page.goto("/?atelier=1#show-upscale");
  const up = page.locator("#show-upscale");
  const flower = page.locator("#show-cutout");
  await expect(up.getByRole("heading", { name: "Enhance image" })).toBeInViewport();
  await up.locator("input").press("End");
  await expect(up.locator("input")).toHaveAttribute("aria-valuetext", "100% original");
  await up.locator(".zoom").click();
  await expect(up.locator(".compare")).toHaveClass(/enlarged/);
  await expect(flower.locator(".zoom")).toHaveAttribute("aria-pressed", "false");
  await expect(flower.locator("input")).toHaveValue("50");
});

test("@site walkthrough audio waits for play and pauses the previous clip", async ({ page }) => {
  const clips = [];
  page.on("request", (request) => {
    if (request.url().endsWith(".mp3")) clips.push(request.url());
  });
  await page.goto("/?atelier=1");
  const voice = page.locator("#show-voice");
  const podcast = page.locator("#show-transcribe");
  await expect(voice.locator(".listen")).toBeVisible();
  expect(clips).toEqual([]);
  await voice.locator(".listen").click();
  await expect.poll(async () => Number(await voice.locator("input").inputValue())).toBeGreaterThan(0);
  await podcast.locator(".art").click();
  await expect.poll(async () => Number(await podcast.locator("input").inputValue())).toBeGreaterThan(0);
  await expect(voice.locator(".listen")).toHaveAttribute("data-action", "Play");
  await expect(voice.locator("input")).not.toHaveValue("0");
  await expect(page.locator('.listen[data-action="Pause"]')).toHaveCount(1);
});

test("@site scrolling homepage keeps search, playback captions and setup available", async ({ page }) => {
  await page.goto("/?atelier=1");
  await page.locator(".intro").getByRole("link", { name: "Add to your AI" }).click();
  await expect(page.locator("#addModal")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL("/?atelier=1");
  await page.getByRole("button", { name: "Search tools" }).click();
  await expect(page.locator("#find input")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator("#find")).toBeHidden();
  await page.locator("#show-voice .listen").click();
  await expect(page.locator("#show-voice .lit")).toHaveText("A tiny radio sat on the windowsill.");
  await page.locator("#show-voice .listen").click();
  await page.locator('#drawer a[href="#add"]').click();
  await expect(page.locator("#addModal")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL("/?atelier=1");
  await page.locator("#show-voice .try-example").click();
  await expect(page).toHaveURL(/\/voice#example$/);
});

test("@site the opening links directly to ChatGPT, Claude and coding tool setup", async ({ page }) => {
  await page.goto("/?atelier=1");
  const intro = page.locator(".intro");
  await expect(intro.locator("p").first()).toHaveText(
    "A collection of free AI tools powered by open-weight models and your own compute.",
  );
  await expect(intro).toContainText("Try them here without signing up, or add them to ChatGPT, Claude, or your favorite AI coding tool.");
  await expect(intro).not.toContainText("Your files stay on your device.");
  await expect(intro).not.toContainText("MCP");
  for (const [label, name] of [["ChatGPT", "ChatGPT"], ["Claude", "Claude"], ["AI coding tool", "Code"]]) {
    const link = intro.getByRole("link", { name: label });
    await expect(link).toBeInViewport();
    await link.click();
    const modal = page.locator("#addModal");
    await expect(modal.getByRole("tab", { name, selected: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(modal).toBeHidden();
    await expect(page).toHaveURL("/?atelier=1");
  }
  await intro.getByRole("button", { name: "your own compute" }).click();
  await expect(page.locator("#device")).toBeVisible();
  await expect(page.locator("#device")).toContainText("runs it on your phone or computer");
  await page.keyboard.press("Escape");
  await page.locator("#faq summary").filter({ hasText: "Claude" }).click();
  for (const host of ["claude", "chatgpt", "code"]) {
    await page.locator(`#faq a[href="#add-${host}"]`).click();
    await expect(page.locator("#addModal")).toBeVisible();
    await expect(page.locator(`#addModal [data-host="${host}"]`)).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Escape");
    await expect(page.locator("#addModal")).toBeHidden();
    await expect(page).toHaveURL("/?atelier=1");
  }
});

test("@site each walkthrough example leads with the task", async ({ page }) => {
  await page.goto("/?atelier=1");
  await expect(page.locator("#demo article h3")).toHaveText([
    "Text to Speech",
    "Speech to Text",
    "Remove background",
    "Reduce background noise",
    "Enhance image",
  ]);
  await expect(page.locator("#demo .try-example")).toHaveText([
    "Use your text →", "Use your audio →", "Use your photo →", "Use your audio →", "Use your image →",
  ]);
});

test("@site the sample podcast leaves a quote you can copy", async ({ page }) => {
  await page.goto("/?atelier=1#show-transcribe");
  const podcast = page.locator("#show-transcribe");
  const copy = podcast.getByRole("button", { name: "Copy quote" });
  await expect(copy).toBeHidden();
  await podcast.locator(".listen").click();
  await copy.click();
  await expect.poll(() => page.evaluate(() => window.copied)).toBe("We started this podcast in a closet. Now we have a studio.");
  await podcast.locator(".listen").click();
  await expect(podcast.locator(".sample-result")).toBeHidden();
});

test("@site voice and cleaned sample downloads match the clips that finished", async ({ page }) => {
  await page.goto("/?atelier=1");
  for (const [id, path] of [["voice", "speech/v1/af_heart-radio"], ["clean-audio", "clean"]]) {
    const section = page.locator("#show-" + id);
    const save = section.locator("a[download]");
    await expect(save).toBeHidden();
    if (id === "clean-audio") {
      await section.locator(".listen").click();
      await expect.poll(async () => Number(await section.locator("input").inputValue())).toBeGreaterThan(0);
      await section.getByRole("button", { name: "Cleaned" }).click();
    } else await section.locator(".listen").click();
    await expect(save).toBeVisible();
    const bytes = await download(page, save, /\.mp3$/);
    const sample = await page.request.get("/examples/" + path + ".mp3");
    expect(bytes.equals(await sample.body())).toBe(true);
  }
});

test("@site the introduction stops as soon as a visitor takes the slider", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/?atelier=1#show-cutout");
  const slider = page.locator("#show-cutout input");
  await expect(slider).not.toHaveValue("50");
  await slider.press("Home");
  await expect(slider).toHaveValue("0");
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(slider).toHaveValue("0");
});
