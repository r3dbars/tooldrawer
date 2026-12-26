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
  await page.keyboard.press("Control+Shift+K");
  // A phone has no shortcut list to open, so press the button every screen has.
  await page.locator("#td-commands").getByRole("button", { name: "Close" }).click();
  await expect(page.locator("#td-commands")).toBeHidden();
  expect(await page.evaluate(() => window.__starts)).toBe(0);
  await page.locator("#tx-cancel").click();
  await expect(page.locator(".app")).not.toHaveClass(/recording/);
  // Record is silent, so this is the page's first sound. The output opens
  // beside the click and the tick follows once it is ready.
  await page.locator("#toolSwitch").click();
  await expect.poll(() => page.evaluate(() => window.__starts)).toBeGreaterThan(0);
});
