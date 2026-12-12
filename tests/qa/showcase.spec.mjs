import { test, expect } from "./fixture.mjs";

test("@showcase first screen opens setup for each app on desktop and mobile", async ({ page }) => {
  await page.goto("/");
  for (const width of [1280, 320]) {
    await page.setViewportSize({ width, height: width > 600 ? 800 : 568 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width + 1);
    await expect(page.locator(".hero .install")).toBeInViewport({ ratio: 1 });
    for (const [name, host] of [["ChatGPT", "chatgpt"], ["Claude", "claude"], ["Codex", "code"], ["Grok Bot (experimental)", "agents"]]) {
      const shortcut = page.getByRole("link", { name: "Add to " + name, exact: true });
      await shortcut.click();
      await expect(page).toHaveURL("/#add-" + host);
      await expect(page.locator("#panel-" + host)).toBeVisible();
      if (host === "agents") {
        await expect(page.locator("#panel-agents details[open] summary")).toHaveText("Grok Bot");
      }
      if (name === "Codex") {
        await expect(page.locator('[data-deeplink="cursor"]')).toHaveAttribute("href", /^cursor:/);
        await expect(page.locator('[data-copy="codex"]')).toBeFocused();
        await page.locator('[data-copy="codex"]').click();
        expect(await page.evaluate(() => window.copied)).toBe("codex mcp add tooldrawer --url https://tooldrawer.app/mcp");
      }
      await page.keyboard.press("Escape");
      await expect(page.locator("#addModal")).toBeHidden();
      await expect(shortcut).toBeFocused();
    }
  }
  await page.goto("/#add-code");
  await expect(page.locator("#panel-code")).toBeVisible();
  await page.getByRole("tab", {name: "Code"}).press("ArrowRight");
  await expect(page.locator("#panel-claude")).toBeVisible();
});

test("@showcase real audio, background slider and captioned film lead into setup", async ({ page }) => {
  const requests = [];
  page.on("request", r => requests.push(r.url()));
  await page.goto("/");
  expect(requests.filter(url => !url.endsWith("/art/crew.mp4") && /\.(mp4|mp3)$/.test(url))).toEqual([]);
  const slider = page.getByRole("slider");
  await slider.press("End");
  await expect(slider).toHaveAttribute("aria-valuetext", "100% original");
  await expect.poll(() => page.locator(".wipe img").evaluateAll(images => images.map(i => i.naturalWidth))).toEqual([824, 824]);
  await slider.press("Home");
  await expect(slider).toHaveAttribute("aria-valuetext", "0% original");

  for (const name of ["Voiceover", "Original", "Cleaned"]) {
    await page.getByRole("button", { name: "Play " + name }).click();
    await expect(page.getByRole("button", { name: "Pause " + name })).toBeVisible();
    await expect.poll(() => page.locator(".playing + audio").evaluate(a => a.currentTime)).toBeGreaterThan(0);
    expect(await page.locator("audio").evaluateAll(els => els.filter(a => !a.paused).length)).toBe(1);
  }
  await page.getByRole("button", { name: /Watch trailer/ }).click();
  await expect(page.locator(".playing")).toHaveCount(0);
  const video = page.locator("#film video");
  await expect.poll(() => video.evaluate(v => v.currentTime)).toBeGreaterThan(0);
  expect(await video.evaluate(v => v.duration)).toBeCloseTo(24, 1);
  expect(await video.evaluate(v => [v.videoWidth, v.videoHeight])).toEqual([1600, 680]);
  await video.evaluate(v => { v.textTracks[0].mode = "showing"; });
  await expect.poll(() => video.evaluate(v => v.textTracks[0].cues?.length)).toBeGreaterThan(5);
  const lines = await video.evaluate(v => Array.from(v.textTracks[0].cues, cue => cue.text));
  expect(lines).toContain("Turn my script into a voiceover.");
  expect(lines).toContain("they answered.");
  await page.locator("#film .install").click();
  await expect(page.locator("#addModal")).toBeVisible();
  await expect(page.locator("#film")).toBeHidden();
  await expect.poll(() => video.evaluate(v => v.paused && v.currentTime === 0)).toBe(true);
  expect(requests.filter(url => url.includes("models.tooldrawer.app"))).toEqual([]);
});

test("@showcase personal agent instructions and handoff to ChatGPT setup", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("/");
  await page.getByRole("link", { name: "More agents" }).click();
  await expect(page).toHaveURL("/#add-agents");
  await page.reload();
  const panel = page.getByRole("tabpanel", { name: "Personal agents" });
  await expect(panel).toContainText("Remote HTTPS", { useInnerText: true });
  await panel.getByText("Meta Muse", { exact: true }).click();
  await expect(panel.getByText(/If Muse asks/)).toBeVisible();
  await panel.getByText("ChatGPT Dots", { exact: true }).click();
  await panel.getByRole("button", { name: "Show ChatGPT setup" }).click();
  await expect(page).toHaveURL("/#add-chatgpt");
  await expect(page.getByRole("tab", { name: "ChatGPT" })).toBeFocused();
  await expect(page.locator("#panel-chatgpt")).toBeVisible();
  expect(await page.locator(".sheet").evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
});

test("@showcase intro finishes once, scroll interrupts replay and the slider directs the scene", async ({ page }) => {
  const requests = [];
  page.on("request", r => requests.push(r.url()));
  await page.goto("/");
  const intro = page.locator(".photo video");
  await expect.poll(() => intro.evaluate(v => v.muted && v.currentTime > 0)).toBe(true);
  await expect(page.locator(".hero .install")).toBeInViewport({ ratio: 1 });
  await expect(page.locator(".robot").first()).toBeVisible();
  expect(await intro.evaluate(v => [v.ended, v.loop, v.duration])).toEqual([true, false, 5]);
  await page.locator("#intro").tap();
  await expect.poll(() => intro.evaluate(v => !v.paused && v.currentTime < 5)).toBe(true);
  const scene = page.locator(".scene img").nth(1);
  // Centering the demo can leave the bottom of the crew visible on tall screens.
  await scene.evaluate(el => el.parentElement.scrollIntoView({ block: "start", behavior: "instant" }));
  await expect(page.locator(".crew")).not.toBeInViewport();
  await expect.poll(() => intro.evaluate(v => v.paused && !v.ended)).toBe(true);
  const slider = page.getByRole("slider");
  await slider.press("End");
  const pose = () => scene.evaluate(el => el.style.transform);
  await expect.poll(pose).toContain("-50%, -25%");
  await slider.press("Home");
  await expect.poll(pose).toContain("-75%");
  await page.evaluate(() => scrollTo({ top: 0, behavior: "instant" }));
  await expect(page.locator("#intro")).toHaveAccessibleName("Replay intro");
  expect(requests.filter(url => /\.mp3$|\/examples\/.*\.mp4$|models\.tooldrawer\.app/.test(url))).toEqual([]);
});

test("@showcase reduced motion skips the intro download and four robots open the right setup", async ({ page }) => {
  const requests = [];
  page.on("request", r => requests.push(r.url()));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("/");
  await page.locator("#names").tap();
  await expect(page.locator(".robot span:visible")).toHaveCount(4);
  const bots = page.locator(".robot");
  await expect(bots).toHaveText(["ChatGPT", "Claude", "Codex", "Grok Bot"]);
  for (const [i, host] of ["chatgpt", "claude", "code", "agents"].entries()) {
    const bot = bots.nth(i);
    const app = await bot.getAttribute("data-app");
    const { width, height } = await bot.boundingBox();
    expect(Math.min(width, height)).toBeGreaterThanOrEqual(44);
    await bot.press("Enter");
    await expect(page).toHaveURL("/#add-" + host);
    await expect(page.locator("#panel-" + host)).toBeVisible();
    if (host === "agents") {
      await expect(page.locator("#panel-agents details[open] summary")).toHaveText(app);
      await expect(page.locator("#panel-agents :focus")).toHaveText(app);
    }
    if (host === "code") {
      const copy = page.locator('[data-copy="codex"]');
      await expect(copy).toBeFocused();
      await copy.tap();
      expect(await page.evaluate(() => window.copied)).toBe("codex mcp add tooldrawer --url https://tooldrawer.app/mcp");
    }
    await page.keyboard.press("Escape");
    await expect(bot).toBeFocused();
  }
  await page.getByRole("slider").press("End");
  await expect(page.locator(".scene img").nth(1)).toHaveJSProperty("complete", true);
  expect(await page.locator(".scene img").nth(1).evaluate(el => el.style.transform)).not.toContain("-25%");
  expect(requests.filter(url => url.endsWith("/art/crew.mp4"))).toEqual([]);
});

test("@showcase autoplay denial leaves setup and manual playback available", async ({ page }) => {
  await page.addInitScript(() => {
    const play = HTMLMediaElement.prototype.play;
    let blocked = false;
    HTMLMediaElement.prototype.play = function () {
      if (!blocked && this.matches(".photo video")) {
        blocked = true;
        return Promise.reject(new DOMException("Blocked", "NotAllowedError"));
      }
      return play.call(this);
    };
  });
  await page.goto("/");
  await expect(page.locator(".robot").first()).toBeVisible();
  await expect(page.locator("#playbackError")).toBeEmpty();
  await page.locator("#intro").tap();
  await expect.poll(() => page.locator(".photo video").evaluate(v => v.currentTime)).toBeGreaterThan(0);
  await page.getByRole("button", { name: "Skip intro" }).tap();
  await page.locator('.robot[data-app="Grok Bot"]').tap();
  await expect(page.locator("#panel-agents details[open] summary")).toHaveText("Grok Bot");
});

test("@showcase a slow intro never blocks setup or starts behind the dialog", async ({ page }) => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route("**/art/crew.mp4", async route => { await gate; await route.continue(); });
  const request = page.waitForRequest("**/art/crew.mp4");
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await request;
  try {
    await expect(page.locator(".robot").first()).toBeVisible();
    await page.locator(".hero .install").tap();
    await expect(page.locator("#addModal")).toBeVisible();
  } finally {
    release();
  }
  await page.keyboard.press("Escape");
  await expect(page.locator("#intro")).toHaveAccessibleName("Replay intro");
  expect(await page.locator(".photo video").evaluate(v => v.paused)).toBe(true);
});

test("@showcase failed sample recovers on retry and animates its own scene", async ({ page }) => {
  await page.route("**/examples/spot.mp3", route => route.abort(), { times: 1 });
  await page.goto("/");
  const play = page.getByRole("button", { name: "Play Voiceover" });
  await play.click();
  await expect(page.locator("#playbackError")).toContainText("Try again");
  await play.click();
  await expect(page.locator("#playbackError")).toBeEmpty();
  await expect(page.getByRole("button", { name: "Pause Voiceover" })).toBeVisible();
  const image = page.locator(".scene img").first();
  const pose = () => image.evaluate(el => el.style.transform);
  await expect.poll(pose).not.toEqual(await pose());
});

test("@showcase keyboard visits the four faces in order and focus returns after a tap", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await page.locator(".more-agents").focus();
  for (const app of ["ChatGPT", "Claude", "Codex", "Grok Bot"]) {
    await page.keyboard.press("Tab");
    await expect(page.locator(`.robot[data-app="${app}"]`)).toBeFocused();
  }
  await page.keyboard.press("Tab");
  await expect(page.locator("#names")).toBeFocused();

  const chat = page.locator('.robot[data-app="ChatGPT"]');
  // Simulate a browser that does not focus the button on pointer down.
  await chat.evaluate(el => el.addEventListener("mousedown", e => e.preventDefault(), { once: true }));
  await chat.tap();
  await expect(page.locator("#panel-chatgpt")).toBeVisible();
  for (const key of ["Tab", "Shift+Tab"]) {
    for (let count = 0; count < 10; count++) {
      await page.keyboard.press(key);
      await expect(page.locator("#addModal :focus")).toHaveCount(1);
    }
  }
  await page.keyboard.press("Escape");
  await expect(chat).toBeFocused();
});
