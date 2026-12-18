import { test, expect } from "../fixture.mjs";

test("@transcribe @mic losing the microphone mid-recording allows a fresh take", async ({ page }) => {
  await page.addInitScript(() => {
    window.micSources = [];
    navigator.mediaDevices.getUserMedia = async () => {
      // Lose the device before it delivers audio. Keep the real MediaRecorder.
      const context = new AudioContext();
      await context.suspend();
      const source = context.createMediaStreamDestination();
      window.micSources.push(source);
      return source.stream;
    };
  });
  await page.goto("/transcribe");
  const record = page.locator("#tx-recBtn");
  const tracks = () => page.evaluate(() =>
    window.micSources.map(source => source.stream.getAudioTracks()[0].readyState));

  await record.click();
  await expect(record).toHaveAccessibleName("Stop recording");
  expect(await tracks()).toEqual(["live"]);
  await page.evaluate(() => {
    const [track] = window.micSources[0].stream.getAudioTracks();
    track.stop();
    // stop() changes readyState but only an external interruption fires ended.
    track.dispatchEvent(new Event("ended"));
  });

  await expect(record).toHaveAccessibleName("Start recording");
  await expect(record).toBeEnabled();
  await record.click();
  await expect(record).toHaveAccessibleName("Stop recording");
  expect(await tracks()).toEqual(["ended", "live"]);
  await page.locator("#tx-cancel").click();
  await expect(record).toHaveAccessibleName("Start recording");
  expect(await tracks()).toEqual(["ended", "ended"]);
});
