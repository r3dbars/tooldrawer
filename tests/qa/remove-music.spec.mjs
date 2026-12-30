import { test, expect, rpc, download, wav } from "./fixture.mjs";
import { wavHeader } from "../../src/tools/encode-wav.js";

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
        "cache-control": "no-store",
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
  await expect(panel.getByRole("button", { name: "Choose a recording", exact: true })).toBeVisible();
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

  // An ellipsis inside a button can still pass the page overflow check.
  await page.setViewportSize({ width: 320, height: 700 });
  await panel.getByText("More options", { exact: true }).click();
  await page.evaluate(() => document.fonts.ready);
  for (const name of ["Transcribe", "Identify speakers"]) {
    const action = panel.getByRole("button", { name, exact: true });
    await expect(action).toBeVisible();
    const spare = await action.evaluate(button => {
      const label = document.createRange();
      label.selectNodeContents(button);
      const style = getComputedStyle(button);
      return button.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
        - label.getBoundingClientRect().width;
    });
    expect(spare, name).toBeGreaterThanOrEqual(-1);
  }
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(2);
});

test("@remove-music a center-only recording survives in the two saved stereo stems", async ({ page }) => {
  await routeMusicWorker(page);
  await page.goto("/remove-music");
  const panel = page.locator('main[data-panel="remove-music"]');
  const frames = 44100, samples = new Int16Array(frames * 3);
  for (let i = 0; i < frames; i++) samples[3 * i + 2] = Math.round(4000 * Math.sin(i / 23));
  const buffer = Buffer.concat([Buffer.from(wavHeader(samples.byteLength, frames, 3)), Buffer.from(samples.buffer)]);
  await panel.locator("input[type=file]").setInputFiles({ name: "center.wav", mimeType: "audio/wav", buffer });
  const save = name => panel.getByRole("button", { name, exact: true });
  await expect(save("Save voice WAV")).toBeEnabled({ timeout: 30000 });
  const voice = await download(page, save("Save voice WAV"), /center-voice\.wav$/);
  const music = await download(page, save("Save music WAV"), /center-music\.wav$/);
  for (const stem of [voice, music]) {
    expect(stem.readUInt16LE(22)).toBe(2);
    expect(stem.readUInt32LE(24)).toBe(44100);
    expect(stem.length).toBe(44 + frames * 4);
  }
  // Whichever stem receives the tone, their sum must retain the center in both channels.
  for (const channel of [0, 1]) {
    let error = 0;
    for (let i = 0; i < frames; i++) {
      const offset = 44 + i * 4 + channel * 2;
      const mixed = voice.readInt16LE(offset) + music.readInt16LE(offset);
      error += (mixed - samples[i * 3 + 2] * Math.SQRT1_2) ** 2;
    }
    expect(Math.sqrt(error / frames)).toBeLessThan(2);
  }
});

test("@remove-music finished tracks are not lost to a second file, Start over or a reload until both are saved", async ({ page }) => {
  await routeMusicWorker(page);
  await page.goto("/remove-music");
  const panel = page.locator('main[data-panel="remove-music"]');
  const button = name => panel.getByRole("button", { name, exact: true });
  const samples = Int16Array.from({ length: 44100 * 2 }, (_, i) => Math.round(4000 * Math.sin(i / 23)));
  const recording = name => ({ name, mimeType: "audio/wav",
    buffer: Buffer.concat([Buffer.from(wavHeader(samples.byteLength, 44100, 2)), Buffer.from(samples.buffer)]) });
  const choose = name => panel.locator("input[type=file]").setInputFiles(recording(name));
  const done = async name => {
    await expect(panel.locator(".filename")).toHaveText(name);
    await expect(button("Cancel")).toBeHidden({ timeout: 30_000 });
    await expect(button("Save music WAV")).toBeEnabled();
  };
  await choose("first.wav");
  await done("first.wav");
  const ask = page.locator("dialog[open]");
  await choose("second.wav");
  await expect(ask).toContainText("Replace these tracks? Save them first to keep them.");
  await page.keyboard.press("Escape");
  await expect(ask).toHaveCount(0);
  await button("Start over").click();
  await expect(ask).toContainText("Start over and lose these tracks?");
  await ask.getByRole("button", { name: "Keep these", exact: true }).click();
  await done("first.wav");

  // The press above lets the browser show its own question. Staying keeps the tracks.
  const asked = page.waitForEvent("dialog");
  const leaving = page.evaluate(() => { setTimeout(() => location.reload()); });
  const question = await asked;
  expect(question.type()).toBe("beforeunload");
  await question.dismiss();
  await leaving;
  await done("first.wav");

  await download(page, button("Save voice WAV"), /^first-voice\.wav$/);
  await download(page, button("Save music WAV"), /^first-music\.wav$/);
  let nagged = 0;
  page.on("dialog", dialog => { nagged++; dialog.accept(); });
  await choose("second.wav");
  await expect(ask).toHaveCount(0);
  await done("second.wav");
  await download(page, button("Save voice WAV"), /^second-voice\.wav$/);
  await download(page, button("Save music WAV"), /^second-music\.wav$/);
  await page.reload();
  await expect(button("Try a sample")).toBeVisible();
  expect(nagged).toBe(0);
});

test("Voice goes through cleanup to a checked transcript without cutting pauses", {
  tag: ["@remove-music", "@clean-audio", "@transcribe"],
}, async ({ page }) => {
  await routeMusicWorker(page);
  await page.goto("/remove-music");
  const music = page.locator('main[data-panel="remove-music"]');
  const clean = page.locator('main[data-panel="clean-audio"]');
  const button = (panel, name) => panel.getByRole("button", { name, exact: true });
  await music.locator('input[type="file"]').setInputFiles("public/examples/story.mp4");
  await expect(button(music, "Save voice WAV")).toBeVisible({ timeout: 120_000 });
  const voice = await download(page, button(music, "Save voice WAV"), /story-voice\.wav$/);
  await button(music, "Music only").click();
  await music.getByText("More options", { exact: true }).click();
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(322);
  await button(music, "Clean up voice").click();
  await expect(button(clean, "Cleaned")).toHaveAttribute("aria-pressed", "true", { timeout: 120_000 });
  const cleaned = await download(page, button(clean, "Save clean WAV"), /story-voice-clean\.wav$/);
  expect(wav(cleaned)).toBeCloseTo(wav(voice), 3);
  await button(clean, "Transcribe").click();
  const output = page.locator("#tx-output");
  await expect(output).toContainText(/red kite/i, { timeout: 120_000 });
  const txt = await download(page, page.locator("#tx-txtBtn"), /story-voice-clean-transcript\.txt$/);
  expect(txt.toString().trim()).toBe(await output.innerText());
});

test("Remove Background Music decodes non-44.1 kHz WAV responsively and cancels cleanly", { tag: ["@remove-music"] }, async ({ page }) => {
  if (process.env.QA_MODEL_CACHE === "1") test.skip(true, "uses a stand-in worker; skip when QA_MODEL_CACHE=1 runs the real model");
  let holdSeparation = true;
  await page.context().route(/\/edit-video-runtime\/music-worker\.js(?:\?|$)/, route =>
    route.fulfill({
      contentType: "text/javascript",
      body: `
        let activeTimer = null;
        self.onmessage = (event) => {
          const { id, type, mixL, mixR, sampleRate } = event.data || {};
          if (type === "cancel") {
            if (activeTimer) { clearTimeout(activeTimer); activeTimer = null; }
            return;
          }
          if (type === "separate") {
            const n = mixL ? mixL.length : 0;
            const finish = () => {
              const voiceL = new Float32Array(n);
              const voiceR = new Float32Array(n);
              const musicL = new Float32Array(n);
              const musicR = new Float32Array(n);
              for (let i = 0; i < n; i++) {
                voiceL[i] = mixL[i] * 0.7;
                voiceR[i] = mixR[i] * 0.7;
                musicL[i] = mixL[i] * 0.3;
                musicR[i] = mixR[i] * 0.3;
              }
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
                      durationSec: n / sampleRate,
                      musicRemovedDb: 10.5,
                      voiceRatio: 0.7,
                      voicePeak: 0.5,
                      voiceRms: 0.1,
                      lowVoiceWarning: false,
                    },
                  },
                },
                [voiceL.buffer, voiceR.buffer, musicL.buffer, musicR.buffer],
              );
            };
            if (${holdSeparation ? "true" : "false"}) {
              self.postMessage({ type: "progress", stage: "separate", fraction: 0.25 });
              activeTimer = setTimeout(finish, 4000);
            } else {
              finish();
            }
          }
        };
      `,
      headers: {
        "access-control-allow-origin": "*",
        "cache-control": "no-store",
        "cross-origin-resource-policy": "cross-origin",
        "cross-origin-embedder-policy": "require-corp",
      },
    }),
  );

  await page.goto("/remove-music");
  const panel = page.locator('main[data-panel="remove-music"]');
  const fileInput = panel.locator('input[type="file"]');

  // 1. Start decoding 16 kHz jfk.wav (resamples to 44.1 kHz) and cancel while busy.
  await fileInput.setInputFiles("public/examples/jfk.wav");
  const cancelBtn = panel.getByRole("button", { name: "Cancel", exact: true });
  await expect(cancelBtn).toBeVisible({ timeout: 10_000 });
  await cancelBtn.click();
  await expect(panel.getByRole("button", { name: "Choose a recording", exact: true })).toBeVisible({ timeout: 10_000 });
  await expect(panel.getByRole("button", { name: "Voice only", exact: true })).toHaveCount(0);

  // 2. Re-upload jfk.wav with immediate stub completion and verify exact 11.0s (485,100 frames) decode.
  holdSeparation = false;
  await fileInput.setInputFiles("public/examples/jfk.wav");
  await expect(panel.getByRole("button", { name: "Voice only", exact: true })).toBeVisible({ timeout: 15_000 });
  const duration = await page.evaluate(() => {
    const audio = document.querySelector('main[data-panel="remove-music"] audio');
    return audio ? audio.duration : 0;
  });
  expect(Math.abs(duration - 11)).toBeLessThan(0.01);
});

test("Remove Background Music opens inside the hosted MCP chat panel", { tag: ["@remove-music", "@required", "@directory-acceptance"] }, async ({ page, request }) => {
  const { resources } = await rpc(request, "resources/list", {}, { "User-Agent": "Claude-local-QA" });
  const { contents } = await rpc(request, "resources/read", { uri: resources[0].uri }, { "User-Agent": "Claude-local-QA" });
  const call = await rpc(request, "tools/call", { name: "remove_music", arguments: {} }, { "User-Agent": "Claude-local-QA" });
  expect(call.isError).not.toBe(true);
  await page.setContent(contents[0].text, { waitUntil: "domcontentloaded" });
  await expect(page.locator("#toolSwitch")).toBeVisible({ timeout: 15_000 });
});
