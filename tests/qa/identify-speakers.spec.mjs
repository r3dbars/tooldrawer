import { test, expect, rpc } from "./fixture.mjs";

const STUB_WORKER = `
self.onmessage = (event) => {
  const data = event.data || {};
  const { id, type, pcm } = data;
  if (type === "cancel") return;
  if (type === "preload") {
    self.postMessage({ id, result: { ready: true, cached: true } });
    return;
  }
  if (type === "release") {
    self.postMessage({ id, result: { released: true } });
    return;
  }
  if (type === "diarize") {
    const durationSec = pcm && pcm.length ? Math.round((pcm.length / 16000) * 1000) / 1000 : 12.5;
    self.postMessage({
      id,
      type: "progress",
      stage: "analyze",
      fraction: 0.55,
      label: "Finding speakers…",
    });
    const result = {
      durationSec,
      speakerCount: 2,
      transcriptAligned: false,
      speakers: [
        { id: "speaker_1", label: "Speaker 1", color: "#0072B2", speakingSec: 5.5, share: 0.5, turnCount: 2, sampleStartSec: 0.2, sampleEndSec: 3.0 },
        { id: "speaker_2", label: "Speaker 2", color: "#E69F00", speakingSec: 5.5, share: 0.5, turnCount: 2, sampleStartSec: 3.4, sampleEndSec: 6.2 },
      ],
      turns: [
        { id: "turn_1", speakerId: "speaker_1", speaker: "Speaker 1", start: 0.2, end: 3.1, durationSec: 2.9, overlap: false },
        { id: "turn_2", speakerId: "speaker_2", speaker: "Speaker 2", start: 3.4, end: 6.3, durationSec: 2.9, overlap: false },
        { id: "turn_3", speakerId: "speaker_1", speaker: "Speaker 1", start: 6.6, end: 9.2, durationSec: 2.6, overlap: false },
        { id: "turn_4", speakerId: "speaker_2", speaker: "Speaker 2", start: 9.4, end: 11.9, durationSec: 2.5, overlap: false },
      ],
    };
    self.postMessage({ id, result });
  }
};
`;

async function routeSpeakersWorker(page) {
  if (process.env.QA_MODEL_CACHE === "1") return;
  await page.context().route(/\/edit-video-runtime\/speakers-worker\.js(?:\?|$)/, route =>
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

test("Identify Speakers runs the sample, shows lane labels, renames a speaker and fits mobile", { tag: ["@identify-speakers", "@required"] }, async ({ page }) => {
  await routeSpeakersWorker(page);
  await page.goto("/identify-speakers");
  const panel = page.locator('main[data-panel="identify-speakers"]');
  await expect(panel.getByRole("button", { name: "Choose a recording", exact: true })).toBeVisible();
  await expect(panel.getByRole("button", { name: "Try a sample", exact: true })).toBeVisible();

  await panel.getByRole("button", { name: "Try a sample", exact: true }).click();
  await expect(panel.locator(".is-chip").first()).toBeVisible({ timeout: 30_000 });
  await expect(panel.locator(".is-lane-label").first()).toBeVisible();
  await expect(panel.locator(".is-lane-label").first()).toContainText("Speaker 1");

  const nameInput = panel.locator(".is-chip input").first();
  await nameInput.fill("Host");
  await nameInput.press("Enter");
  await expect(panel.locator(".is-lane-label").first()).toContainText("Host");
  await expect(panel.locator(".is-turns .is-turn-badge").first()).toContainText("Host");
  await expect(panel.getByRole("button", { name: "Save JSON", exact: true })).toBeVisible();

  await page.setViewportSize({ width: 320, height: 700 });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(2);
});

test("Identify Speakers opens inside the hosted MCP chat panel", { tag: ["@identify-speakers", "@required", "@directory-acceptance"] }, async ({ page, request }) => {
  const { resources } = await rpc(request, "resources/list", {}, { "User-Agent": "Claude-local-QA" });
  const { contents } = await rpc(request, "resources/read", { uri: resources[0].uri }, { "User-Agent": "Claude-local-QA" });
  const call = await rpc(request, "tools/call", { name: "identify_speakers", arguments: {} }, { "User-Agent": "Claude-local-QA" });
  expect(call.isError).not.toBe(true);
  await page.setContent(contents[0].text, { waitUntil: "domcontentloaded" });
  await expect(page.locator("#toolSwitch")).toBeVisible({ timeout: 15_000 });
});
