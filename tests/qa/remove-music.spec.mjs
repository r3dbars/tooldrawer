import { test, expect, rpc } from "./fixture.mjs";

const STUB_WORKER = `
self.onmessage = (event) => {
  const { id, type, mixL, mixR } = event.data || {};
  if (type === "cancel") return;
  if (type === "separate") {
    const n = mixL ? mixL.length : 44100;
    const voiceL = new Float32Array(n);
    const voiceR = new Float32Array(n);
    const musicL = new Float32Array(n);
    const musicR = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      voiceL[i] = (mixL ? mixL[i] : 0) * 0.7;
      voiceR[i] = (mixR ? mixR[i] : 0) * 0.7;
      musicL[i] = (mixL ? mixL[i] : 0) * 0.3;
      musicR[i] = (mixR ? mixR[i] : 0) * 0.3;
    }
    self.postMessage({ type: "progress", stage: "separate", fraction: 0.5 });
    self.postMessage(
      {
        id,
        type: "done",
        result: {
          voiceL,
          voiceR,
          musicL,
          musicR,
          metrics: {
            durationSec: n / 44100,
            musicRemovedDb: 12.4,
            voiceRatio: 0.65,
            voicePeak: 0.5,
            voiceRms: 0.12,
            lowVoiceWarning: false,
          },
        },
      },
      [voiceL.buffer, voiceR.buffer, musicL.buffer, musicR.buffer],
    );
  }
};
`;

async function routeMusicWorker(page) {
  if (process.env.QA_MODEL_CACHE === "1") return;
  await page.context().route(/\/edit-video-runtime\/music-worker\.js(?:\?|$)/, route =>
    route.fulfill({
      contentType: "text/javascript",
      body: STUB_WORKER,
      headers: {
        "access-control-allow-origin": "*",
        "cross-origin-resource-policy": "cross-origin",
        "cross-origin-embedder-policy": "require-corp",
      },
    }),
  );
}

test("Remove Background Music runs the sample, switches A/B/C tracks and fits mobile", { tag: ["@remove-music", "@required"] }, async ({ page }) => {
  await routeMusicWorker(page);
  await page.goto("/remove-music");
  const panel = page.locator('main[data-panel="remove-music"]');
  await expect(panel.getByRole("button", { name: "Choose file", exact: true })).toBeVisible();
  await expect(panel.getByRole("button", { name: "Try a sample", exact: true })).toBeVisible();

  await panel.getByRole("button", { name: "Try a sample", exact: true }).click();

  const voiceTab = panel.getByRole("button", { name: "Voice only", exact: true });
  const originalTab = panel.getByRole("button", { name: "Original", exact: true });
  const musicTab = panel.getByRole("button", { name: "Music only", exact: true });
  await expect(voiceTab).toBeVisible({ timeout: 30_000 });
  await expect(voiceTab).toHaveAttribute("aria-pressed", "true");
  await expect(originalTab).toHaveAttribute("aria-pressed", "false");
  await expect(musicTab).toHaveAttribute("aria-pressed", "false");

  // Both Save voice WAV and Save music WAV must be visible 1-click actions immediately.
  const saveVoiceBtn = panel.getByRole("button", { name: "Save voice WAV", exact: true });
  const saveMusicBtn = panel.getByRole("button", { name: "Save music WAV", exact: true });
  await expect(saveVoiceBtn).toBeVisible();
  await expect(saveMusicBtn).toBeVisible();
  await expect(panel.locator("button.round[data-focus-result]")).toBeVisible();

  // Switch across all 3 A/B/C tabs cleanly.
  await originalTab.click();
  await expect(originalTab).toHaveAttribute("aria-pressed", "true");
  await expect(voiceTab).toHaveAttribute("aria-pressed", "false");

  await musicTab.click();
  await expect(musicTab).toHaveAttribute("aria-pressed", "true");
  await expect(originalTab).toHaveAttribute("aria-pressed", "false");
  await expect(saveVoiceBtn).toBeVisible();
  await expect(saveMusicBtn).toBeVisible();

  await voiceTab.click();
  await expect(voiceTab).toHaveAttribute("aria-pressed", "true");
  await expect(musicTab).toHaveAttribute("aria-pressed", "false");

  // Verify 320px mobile viewport fits with zero horizontal overflow.
  await page.setViewportSize({ width: 320, height: 700 });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(2);
});

test("Remove Background Music opens inside the hosted MCP chat panel", { tag: ["@remove-music", "@required", "@directory-acceptance"] }, async ({ page, request }) => {
  const { resources } = await rpc(request, "resources/list", {}, { "User-Agent": "Claude-local-QA" });
  const { contents } = await rpc(request, "resources/read", { uri: resources[0].uri }, { "User-Agent": "Claude-local-QA" });
  const call = await rpc(request, "tools/call", { name: "remove_music", arguments: {} }, { "User-Agent": "Claude-local-QA" });
  expect(call.isError).not.toBe(true);
  await page.setContent(contents[0].text, { waitUntil: "domcontentloaded" });
  await expect(page.locator("#toolSwitch")).toBeVisible({ timeout: 15_000 });
});
