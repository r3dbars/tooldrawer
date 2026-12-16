import { test, expect } from "./fixture.mjs";

// The site-wide sound switch is one saved choice. Two independent tool pages
// in one browser follow it live and after reload. Only synthesized effects play.

const countStarts = () => {
  window.__starts = 0;
  const start = AudioScheduledSourceNode.prototype.start;
  AudioScheduledSourceNode.prototype.start = function (...args) {
    window.__starts++;
    return start.apply(this, args);
  };
};
const sound = (page) => page.locator("#sound");
const isOn = async (page, on) => {
  await expect(sound(page)).toHaveAttribute("aria-pressed", String(on));
  await expect(page.locator("html")).toHaveAttribute("data-sound", on ? "on" : "off");
};
const startsAfterDrawer = async (page) => {
  await page.evaluate(() => {
    window.__starts = 0;
  });
  await page.locator("#toolSwitch").click();
  await expect(page.locator("#drawerSearch")).toBeVisible();
  const n = await page.evaluate(() => window.__starts);
  await page.keyboard.press("Escape");
  return n;
};

test("@craft sound switch syncs across tool pages, persists, and silences when off", async ({
  page,
  context,
}) => {
  await context.addInitScript(countStarts);
  const other = await context.newPage();
  await page.goto("/voice");
  await other.goto("/transcribe");
  await isOn(page, true);
  await isOn(other, true);

  await sound(page).click();
  await isOn(page, false);
  await isOn(other, false);
  await other.reload();
  await isOn(other, false);
  expect(await other.evaluate(() => localStorage.getItem("td-sound"))).toBe("off");
  expect(await startsAfterDrawer(other)).toBe(0);

  await sound(other).click();
  await isOn(other, true);
  await isOn(page, true);
  expect(await startsAfterDrawer(page)).toBeGreaterThan(0);
});

test("@craft effects stay quiet while recording and return after cancel", async ({ page }) => {
  await page.addInitScript(countStarts);
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () =>
      new AudioContext().createMediaStreamDestination().stream;
  });
  await page.goto("/transcribe");
  await page.locator("#tx-recBtn").click();
  await expect(page.locator(".app")).toHaveClass(/recording/);
  await page.evaluate(() => {
    window.__starts = 0;
  });
  await page.locator("#td-actions").click();
  await page.locator("#td-commands summary").click();
  await page.keyboard.press("Escape");
  expect(await page.evaluate(() => window.__starts)).toBe(0);
  await page.locator("#tx-cancel").click();
  await expect(page.locator(".app")).not.toHaveClass(/recording/);
  await page.locator("#td-actions").click();
  await expect.poll(() => page.evaluate(() => window.__starts)).toBeGreaterThan(0);
});

test("@craft home demo playback takes priority over feedback", async ({ page }) => {
  await page.addInitScript(countStarts);
  await page.goto("/?atelier=1");
  await page.locator("#show-voice .listen").click();
  await expect.poll(() => page.evaluate(() => window.player?.currentTime || 0)).toBeGreaterThan(0);
  await page.evaluate(() => {
    window.__starts = 0;
  });
  await page.locator("[data-search]").click();
  await expect(page.locator("#find")).toBeVisible();
  expect(await page.evaluate(() => window.__starts)).toBe(0);
  await page.keyboard.press("Escape");
  await page.locator("#show-voice .listen").click();
  await page.locator("[data-search]").click();
  await expect.poll(() => page.evaluate(() => window.__starts)).toBeGreaterThan(0);
});
