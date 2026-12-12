import { test, expect } from "../fixture.mjs";

test("@transcribe @mic pagehide releases the microphone and pageshow allows a fresh recording", async ({ page }) => {
  await page.addInitScript(() => {
    window.micSources = [];
    navigator.mediaDevices.getUserMedia = async () => {
      const source = new AudioContext().createMediaStreamDestination();
      window.micSources.push(source);
      return source.stream;
    };
  });
  await page.goto("/transcribe");
  const record = page.locator("#tx-recBtn");
  const tracks = () => page.evaluate(() =>
    window.micSources.map(source => source.stream.getAudioTracks()[0].readyState));
  const transition = type => page.evaluate(type => {
    window.dispatchEvent(new PageTransitionEvent(type, { persisted: true }));
  }, type);

  await record.click();
  await expect(record).toHaveAccessibleName("Stop recording");
  expect(await tracks()).toEqual(["live"]);

  // A cached page can freeze immediately after pagehide. Check before restoring it.
  await transition("pagehide");
  expect.soft(await tracks(), "pagehide must release the active track").toEqual(["ended"]);
  await transition("pageshow");
  await expect(record).toHaveAccessibleName("Start recording");
  await expect(record).toBeEnabled();
  await expect(page.locator("#tx-err")).toBeHidden();

  await record.click();
  await expect(record).toHaveAccessibleName("Stop recording");
  expect(await tracks()).toEqual(["ended", "live"]);
  await page.locator("#tx-cancel").click();
  await expect(record).toHaveAccessibleName("Start recording");
  expect(await tracks()).toEqual(["ended", "ended"]);
});
