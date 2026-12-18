import { test, expect, download, wav } from "../fixture.mjs";
import { capture } from "../capture-metrics.mjs";
import { inspectWav } from "../../../scripts/voice-wav.mjs";

test("@voice @transcribe CPU Voice WAV roundtrips through the audio picker", { tag: "@lab" }, async ({ page }) => {
  await roundtrip(page, "WASM");
});

if (process.env.QA_WEBGPU === "1") {
  // Run both routes in the same browser configuration for hardware comparisons.
  test.use({
    headless: false,
    launchOptions: {
      ignoreDefaultArgs: ["--enable-unsafe-swiftshader"],
      args: ["--mute-audio", "--enable-gpu", ...(process.platform === "linux"
        ? ["--enable-features=Vulkan", "--use-angle=vulkan", "--ozone-platform=x11"]
        : [])],
    },
  });

  test("@voice @transcribe @webgpu GPU Voice WAV roundtrips through the audio picker", { tag: "@lab" }, async ({ page }) => {
    await roundtrip(page, "WebGPU");
  });
}

async function roundtrip(page, backend) {
  const events = await capture(page);
  const model = backend === "WebGPU" ? "fast" : "small";
  await page.addInitScript(value => {
    localStorage.setItem("td-metrics-v1", "on");
    localStorage.setItem("tooldrawer:voice-model", value);
  }, model);
  const sentence = "The yellow school bus stopped at the park.";
  await page.goto("/voice?text=" + encodeURIComponent(sentence));
  if (backend === "WebGPU") {
    const info = await page.evaluate(async () => {
      const adapter = await navigator.gpu?.requestAdapter();
      if (!adapter) return null;
      const { vendor, architecture, isFallbackAdapter } = adapter.info;
      return { vendor, architecture, isFallbackAdapter };
    });
    await test.info().attach("adapter.json", { body: JSON.stringify(info), contentType: "application/json" });
    expect(info, "A hardware WebGPU adapter is required").toMatchObject({ isFallbackAdapter: false });
  }
  await expect(page.locator("#v-model")).toHaveValue(model);
  await expect(page.locator("#v-reader")).toHaveText(sentence);
  const buffer = await download(page, page.locator("#v-wavBtn"), /\.wav$/);
  // The engine can fall back to WASM after the adapter check.
  await expect(page.locator('[data-panel="voice"]')).toHaveAttribute("data-backend", backend);
  expect(wav(buffer)).toBeGreaterThan(1);

  // Fleet QA reads this attachment to confirm which engine produced valid audio.
  const audio = inspectWav(buffer);
  await expect.poll(() => events.find(e => e.event === "run_finished")?.backend).toBeTruthy();
  const { backend: ran, ms } = events.find(e => e.event === "run_finished");
  await test.info().attach("inference.json", {
    body: JSON.stringify({ backend: ran, ms, audio }), contentType: "application/json",
  });
  expect(audio.failed).toEqual([]);
  expect(ran).toBe(backend.toLowerCase());

  await page.locator("#toolSwitch").click();
  await page.locator('.dr-item[data-tool="transcribe"]').click();
  const chooser = page.waitForEvent("filechooser");
  await page.locator("#tx-pickBtn").click();
  await (await chooser).setFiles({ name: "roundtrip.wav", mimeType: "audio/wav", buffer });

  await expect(page.locator("#tx-output:visible, #tx-err:visible")).toBeVisible({ timeout: 120_000 });
  await expect(page.locator("#tx-err")).toBeHidden();
  await expect(page.locator("#tx-output")).toContainText(/\byellow\b.*\bschool\b.*\bbus\b.*\bpark\b/is);
}
