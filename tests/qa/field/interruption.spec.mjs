import { test, expect } from "../fixture.mjs";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    // Use a real MediaRecorder with a synthetic audio track. Never request a device.
    window.mic = { starts: 0, stops: 0 };
    navigator.mediaDevices.getUserMedia = () => new Promise(resolve => {
      mic.source = new AudioContext().createMediaStreamDestination();
      mic.track = mic.source.stream.getAudioTracks()[0];
      const stream = mic.source.stream;
      mic.grant = () => resolve(stream);
    });
    window.MediaRecorder = class extends MediaRecorder {
      start(...args) {
        mic.starts++;
        this.addEventListener("stop", () => mic.stops++, { once: true });
        super.start(...args);
      }
    };
  });
  await page.goto("/transcribe");
  await page.locator("#tx-recBtn").click();
  await expect(page.locator("#tx-progLabel")).toContainText("Waiting for microphone");
  await expect.poll(() => page.evaluate(() => mic.track?.readyState)).toBe("live");
});

async function switchTool(page, tool) {
  await page.locator("#toolSwitch").click();
  await page.locator(`.dr-item[data-tool="${tool}"]`).click();
  await expect(page).toHaveURL(new RegExp("/" + tool + "$"));
}

async function expectIdle(page) {
  const record = page.locator("#tx-recBtn");
  await expect(record).toHaveAccessibleName("Start recording");
  await expect(record).toBeEnabled();
  await expect(page.locator("#tx-progDeck")).toBeHidden();
  await expect(page.locator("#tx-result")).toBeHidden();
  await expect(page.locator("#tx-err")).toBeHidden();
}

test("@transcribe @mic another tool waits until the recording is finished", async ({ page }) => {
  await page.evaluate(() => mic.grant());
  await expect(page.locator("#tx-recBtn")).toHaveAccessibleName("Stop recording");

  const notice = page.locator("#hostStatus");
  await page.locator("#toolSwitch").click();
  await page.locator('.dr-item[data-tool="voice"]').click();
  await expect(notice).toHaveText("Finish recording before switching tools.");
  await expect(notice).toBeVisible();
  await expect(page.locator("#toolDrawer")).toBeHidden();
  await expect(page).toHaveURL(/\/transcribe$/);
  await expect(page.locator("#tx-recBtn")).toHaveAccessibleName("Stop recording");
  expect(await page.evaluate(() => [mic.track.readyState, mic.stops])).toEqual(["live", 0]);

  await page.locator("#tx-cancel").click();
  await expect(notice).toBeEmpty();
  await expect.poll(() => page.evaluate(() => [mic.track.readyState, mic.stops])).toEqual(["ended", 1]);
  await switchTool(page, "voice");
});

for (const dismissal of ["Cancel", "switching tools"]) {
  test(`@transcribe @mic late getUserMedia after ${dismissal} releases the track without recording`, async ({ page }) => {
    if (dismissal === "Cancel") {
      await page.locator("#tx-cancel").click();
      await expectIdle(page);
    } else {
      await switchTool(page, "voice");
    }
    expect(await page.evaluate(() => mic.track.readyState)).toBe("live");
    await page.evaluate(() => mic.grant());
    await expect.poll(() => page.evaluate(() => mic.track.readyState)).toBe("ended");
    expect(await page.evaluate(() => mic.starts)).toBe(0);
    if (dismissal !== "Cancel") await switchTool(page, "transcribe");
    await expectIdle(page);
  });
}

test("@mic cancelling A before B releases only the late A track", async ({ page }) => {
  await page.evaluate(() => { window.first = { grant: mic.grant, track: mic.track }; });
  await page.locator("#tx-cancel").click();
  await page.locator("#tx-recBtn").click();
  await page.waitForFunction(() => mic.track !== first.track);
  await page.evaluate(() => mic.grant());
  await expect(page.locator("#tx-recBtn")).toHaveAccessibleName("Stop recording");
  await page.evaluate(() => first.grant());
  await expect.poll(() => page.evaluate(() => [first.track.readyState, mic.track.readyState, mic.starts]))
    .toEqual(["ended", "live", 1]);
  await page.locator("#tx-cancel").click();
  await expect.poll(() => page.evaluate(() => mic.track.readyState)).toBe("ended");
});
