import { test, expect } from "./fixture.mjs";

// The site-wide sound switch is one saved choice. Two independent tool pages
// in one browser follow it live and after reload. Only synthesized effects play.

const countStarts = () => {
  window.__starts = 0;
  // Buffer sources have a start of their own, so watch both.
  for (const { prototype } of [AudioScheduledSourceNode, AudioBufferSourceNode]) {
    const start = prototype.start;
    prototype.start = function (...args) {
      window.__starts++;
      return start.apply(this, args);
    };
  }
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

// The real page, decoder and result path with a stand-in for the speech model.
// The result sound is the only effect longer than half a second.
test("@craft @transcribe the result sound plays once for a transcript and never for an error, a cancel or silence", async ({ page }) => {
  await page.addInitScript(() => {
    window.results = 0;
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      if (Math.round(this.buffer.duration * 100) === 62) window.results++;
      return start.apply(this, args);
    };
    window.heard = "Maple Harbor opens at nine.";
    window.Worker = class {
      constructor() {
        setTimeout(() => this.onmessage?.({ data: { started: true } }));
      }
      postMessage(message) {
        const input = message.input;
        if (!input) return;
        const data = window.broken && !input.prepare ? { error: "The model stopped" } : { result: input.prepare ? {} : { text: window.heard } };
        const reply = () => this.onmessage?.({ data });
        if (window.hold && !input.prepare) window.release = reply;
        else setTimeout(reply);
      }
      terminate() {}
    };
  });
  await page.goto("/transcribe");
  const results = () => page.evaluate(() => window.results);
  const set = (values) => page.evaluate((v) => Object.assign(window, v), values);
  const sample = page.locator("#tx-sampleBtn"), output = page.locator("#tx-output"), file = page.locator("#tx-file");
  const clip = "public/examples/jfk.wav";
  // Longer than the wait for a sound that should not come.
  const quiet = async (count, why) => {
    await page.waitForTimeout(300);
    expect(await results(), why).toBe(count);
  };

  await set({ broken: true });
  await sample.click();
  await expect(page.locator("#tx-recovery")).toBeVisible();
  await quiet(0, "error");

  await set({ broken: false, hold: true });
  await file.setInputFiles(clip);
  await page.waitForFunction(() => window.release);
  await page.locator("#tx-cancel").click();
  // The model's answer arrives after the cancel.
  await page.evaluate(() => window.release());
  await quiet(0, "cancel");

  await set({ hold: false, heard: "" });
  await file.setInputFiles(clip);
  await expect(output).toContainText("No speech detected");
  await quiet(0, "no speech");

  await set({ heard: "Maple Harbor opens at nine." });
  await file.setInputFiles(clip);
  await expect(output).toContainText("Maple Harbor");
  await expect.poll(results).toBe(1);
  await quiet(1, "one result, one sound");

  await page.locator("#sound").click();
  await set({ heard: "Maple Harbor closes at five." });
  await file.setInputFiles(clip);
  await expect(output).toContainText("closes at five");
  await quiet(1, "sound off");
});
