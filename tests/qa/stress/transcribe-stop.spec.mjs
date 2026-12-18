import { test, expect } from "../fixture.mjs";

test("@transcribe cancelled sample cannot replace a successful retry", async ({ page }) => {
  await page.addInitScript(() => {
    const fetch = window.fetch;
    window.fetch = (url, options) => {
      if (!String(url).endsWith("/jfk.wav")) return fetch(url, options);
      window.fetch = fetch;
      // Simulate a transport that still delivers a response after abort.
      window.firstSignal = options.signal;
      return new Promise(resolve => {
        window.releaseSample = () => {
          const stale = new Response("invalid audio");
          // Resolve the body in the same microtask checkpoint as the fetch.
          stale.arrayBuffer = async () => new ArrayBuffer(1);
          resolve(stale);
        };
      });
    };
  });
  await page.goto("/transcribe");
  const sample = page.locator("#tx-sampleBtn");
  const progress = page.locator("#tx-progDeck");
  const output = page.locator("#tx-output");
  const error = page.locator("#tx-err");

  await sample.click();
  await page.waitForFunction(() => !!window.releaseSample, null, { timeout: 10_000 });
  await expect(sample).toBeDisabled();
  await page.locator("#tx-cancel").click();
  expect(await page.evaluate(() => window.firstSignal.aborted)).toBe(true);
  await expect(progress).toBeHidden();
  await expect(output).toBeHidden();
  await expect(error).toBeHidden();
  await expect(sample).toBeEnabled();

  await sample.click();
  await expect(page.locator("#tx-output:visible, #tx-err:visible")).toBeVisible({ timeout: 120_000 });
  await expect(error).toBeHidden();
  await expect(output).toContainText(/your country/i);
  const transcript = await output.innerText();
  await expect(progress).toBeHidden();

  // Any attempt to decode the late body would reopen progress or show an error.
  await page.evaluate(() => window.releaseSample());
  await expect(page.locator("#tx-progLabel")).toContainText("Done");
  await expect(progress).toBeHidden();
  await expect(error).toBeHidden();
  await expect(output).toBeVisible();
  await expect(output).toHaveText(transcript);
  await expect(sample).toBeEnabled();
});
