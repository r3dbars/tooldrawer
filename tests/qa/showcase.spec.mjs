import { test, expect, fits } from "./fixture.mjs";

test("@showcase first screen opens setup for each app on desktop and mobile", async ({ page }) => {
  await page.goto("/");
  for (const width of [1280, 320]) {
    await page.setViewportSize({ width, height: width > 600 ? 800 : 568 });
    await fits(page);
    await expect(page.locator(".hero .install")).toBeInViewport({ ratio: 1 });
    for (const [name, host] of [["ChatGPT", "chatgpt"], ["Claude", "claude"], ["Cursor", "code"], ["Codex", "code"]]) {
      const shortcut = page.getByRole("link", { name: "Add to " + name, exact: true });
      await shortcut.click();
      await expect(page).toHaveURL("/#add-" + host);
      await expect(page.locator("#panel-" + host)).toBeVisible();
      if (name === "Cursor") {
        const action = page.locator('[data-deeplink="cursor"]');
        await expect(action).toHaveAttribute("href", /^cursor:/);
        await expect(action).toBeFocused();
      }
      if (name === "Codex") {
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
  expect(requests.filter(url => /\.(mp4|mp3)$/.test(url))).toEqual([]);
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
