import { test, expect, rpc, download } from "./fixture.mjs";
import models from "../../src/tools/model-files.json" with { type: "json" };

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

  const turns = await panel.locator(".is-turns").innerText();
  await panel.locator(".is-root").evaluate(root => {
    const dataTransfer = new DataTransfer();
    for (const name of ["first.srt", "second.srt"]) {
      dataTransfer.items.add(new File(["1\n00:00:00,200 --> 00:00:01,200\nLine.\n"], name));
    }
    root.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }));
  });
  await expect(panel.locator(".is-inline-note")).toHaveText("Choose one transcript at a time.");
  await expect(nameInput).toHaveValue("Host");
  expect(await panel.locator(".is-turns").innerText()).toBe(turns);
  await panel.getByRole("button", { name: "Undo last rename" }).click();
  await expect(nameInput).toHaveValue("Speaker 1");
  await expect(panel.locator(".is-lane-label").first()).toContainText("Speaker 1");

  // A long name gives way to the time beside it, and the timeline and the wave start together.
  await nameInput.fill("Wilhelmina Featherstonehaugh-Montgomery");
  await nameInput.press("Enter");
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 700 });
    const box = selector => panel.locator(selector).first().boundingBox();
    const [turn, badge, time, track, plot] = await Promise.all([".is-turn", ".is-turn-badge", ".is-turn-dur", ".is-lane-track", ".is-player-card .plot"].map(box));
    expect(time.y).toBeLessThan(badge.y + badge.height);
    expect(time.x + time.width).toBeLessThanOrEqual(turn.x + turn.width);
    expect(Math.abs(track.x - plot.x)).toBeLessThanOrEqual(1);
  }
});

// The whole job: a made-up recording of two voices becomes named turns, and the saved files hold them.
test("Identify Speakers turns a recording into named turns and saves them in every format", { tag: ["@identify-speakers", "@required"] }, async ({ page }) => {
  await routeSpeakersWorker(page);
  await page.goto("/identify-speakers");
  const panel = page.locator('main[data-panel="identify-speakers"]');
  await panel.getByRole("button", { name: "Try a sample", exact: true }).click();
  await expect(panel.locator(".is-chip")).toHaveCount(2, { timeout: 120_000 });
  await expect(panel.getByText("Could not finish processing")).toHaveCount(0);
  const names = panel.locator(".is-chip-name");
  for (const [i, name] of ["Host", "Guest"].entries()) {
    await names.nth(i).fill(name);
    await names.nth(i).press("Enter");
  }
  const badges = panel.locator(".is-turns .is-turn-badge");
  const shown = await badges.evaluateAll(all => all.map(b => b.selectedOptions ? b.selectedOptions[0].textContent : b.textContent));
  expect(new Set(shown)).toEqual(new Set(["Host", "Guest"]));

  const save = async (label, end) => new TextDecoder("utf-8", { fatal: true })
    .decode(await download(page, panel.getByRole("button", { name: label, exact: true }), end));
  const json = JSON.parse(await save("Save JSON", /\.json$/));
  expect(json.turns.map(turn => turn.speaker)).toEqual(shown);
  let last = 0;
  for (const turn of json.turns) {
    expect(turn.start).toBeGreaterThanOrEqual(last);
    expect(turn.end).toBeGreaterThan(turn.start);
    last = turn.start;
  }
  for (const [label, end, times] of [["Save SRT", /\.srt$/, /\d\d:\d\d:\d\d,\d{3} --> /g], ["Save VTT", /\.vtt$/, /\d\d:\d\d\.\d{3} --> /g], ["Save TXT", /\.txt$/]]) {
    const text = await save(label, end);
    if (times) expect(text.match(times)).toHaveLength(shown.length);
    expect(text.match(/Host|Guest/g)).toEqual(shown);
    expect(text).not.toMatch(/Speaker \d|undefined|NaN/);
  }
});

test("Identify Speakers stops before reading an ambiguous selection", { tag: "@identify-speakers" }, async ({ page }) => {
  await page.goto("/identify-speakers");
  const panel = page.locator('main[data-panel="identify-speakers"]');
  const recording = { name: "interview.wav", mimeType: "audio/wav", buffer: Buffer.from("unreadable") };
  const text = { name: "words.json", mimeType: "application/json", buffer: Buffer.from("{invalid") };
  for (const files of [[recording, recording], [text, recording, text]]) {
    await panel.locator(".studio input[type=file]").first().setInputFiles(files);
    await expect(panel.getByText(/Choose one recording.*one transcript/)).toBeVisible();
    await expect(panel.getByRole("button", { name: "Retry" })).toBeHidden();
    await expect(panel.locator(".is-root")).toBeHidden();
  }
});

test("Identify Speakers opens inside the hosted MCP chat panel", { tag: ["@identify-speakers", "@required", "@directory-acceptance"] }, async ({ page, request }) => {
  const { resources } = await rpc(request, "resources/list", {}, { "User-Agent": "Claude-local-QA" });
  const { contents } = await rpc(request, "resources/read", { uri: resources[0].uri }, { "User-Agent": "Claude-local-QA" });
  const call = await rpc(request, "tools/call", { name: "identify_speakers", arguments: {} }, { "User-Agent": "Claude-local-QA" });
  expect(call.isError).not.toBe(true);
  await page.setContent(contents[0].text, { waitUntil: "domcontentloaded" });
  await expect(page.locator("#toolSwitch")).toBeVisible({ timeout: 15_000 });
});

test("a player reads the saved WebVTT and a damaged replacement leaves the transcript intact", { tag: ["@identify-speakers"] }, async ({ page }) => {
  await routeSpeakersWorker(page);
  await page.goto("/identify-speakers");
  const panel = page.locator('main[data-panel="identify-speakers"]');
  await panel.getByRole("button", { name: "Try a sample" }).click();
  const input = panel.locator(".is-toolbar-actions input");
  await expect(input).toBeAttached({ timeout: 30_000 });
  const text = "Café & tea 2 < 5 > 1.";
  const line = "1\r\n00:00:00,500 --> 00:00:01,500\r\n" + text;
  const put = buffer => input.setInputFiles({ name: "review.srt", mimeType: "application/x-subrip", buffer });
  await put(Buffer.from("\uFEFF" + line, "utf16le").swap16());
  await expect(panel.locator(".is-turn-text").first()).toHaveText(text);
  await put(Buffer.from(line, "latin1"));
  await expect(panel.locator(".is-inline-note")).toContainText("UTF-8");
  await expect(panel.locator(".is-turn-text").first()).toHaveText(text);
  const vtt = await download(page, panel.getByRole("button", { name: "Save VTT" }), /\.vtt$/);
  const cues = await page.evaluate(async bytes => {
    const player = document.createElement("video");
    const track = document.createElement("track");
    track.src = URL.createObjectURL(new Blob([Uint8Array.from(bytes)], { type: "text/vtt" }));
    document.body.append(player);
    try {
      await new Promise((resolve, reject) => {
        track.onload = resolve;
        track.onerror = () => reject(Error("Player rejected the saved WebVTT"));
        player.append(track);
        track.track.mode = "hidden";
      });
      return Array.from(track.track.cues, cue => ({
        text: cue.getCueAsHTML().textContent, start: cue.startTime, end: cue.endTime,
      }));
    } finally {
      player.remove();
      URL.revokeObjectURL(track.src);
    }
  }, [...vtt]);
  expect(cues).toContainEqual({ text, start: 0.5, end: 1.5 });
  // A stale view must not make the round trip appear to succeed.
  await put(Buffer.from(line.replace(text, "Replacement line.")));
  await expect(panel.locator(".is-turn-text").first()).toHaveText("Replacement line.");
  await input.setInputFiles({ name: "saved.vtt", mimeType: "text/vtt", buffer: vtt });
  await expect(panel.locator(".is-inline-note")).toBeHidden();
  await expect(panel.locator(".is-turn-text").first()).toHaveText(text);
  const srt = await download(page, panel.getByRole("button", { name: "Save SRT" }), /\.srt$/);
  expect(new TextDecoder("utf-8", { fatal: true }).decode(srt)).toContain(text);
});

// The other tests run as a phone, where Enter closes the field so the typing bar goes away.
test.describe("on a computer", () => {
test.use({ isMobile: false, hasTouch: false, viewport: { width: 1280, height: 800 } });
test("Identify Speakers by keyboard: one stray key edits nothing, and the keyboard keeps its place", { tag: ["@identify-speakers"] }, async ({ page }) => {
  await routeSpeakersWorker(page);
  await page.goto("/identify-speakers");
  const panel = page.locator('main[data-panel="identify-speakers"]');
  await panel.getByRole("button", { name: "Try a sample", exact: true }).press("Enter");
  await expect(panel.locator(".is-chip")).toHaveCount(2, { timeout: 30_000 });
  await expect(panel.locator(".playback .round")).toBeFocused();
  await expect(panel.locator(".playback .round")).toBeInViewport();

  const name = panel.locator(".is-chip-name").nth(1);
  await name.fill("Theo");
  await name.press("Enter");
  await expect(name).toBeFocused();
  await expect(panel.getByRole("status").filter({ hasText: "Renamed Speaker 2 to Theo." })).toHaveCount(1);

  const badge = panel.locator(".is-turn-badge").nth(1), undo = panel.locator(".is-undo-btn");
  await badge.press("s");
  await expect(badge).not.toHaveValue("speaker_2");
  await expect(panel.locator(".is-chip")).toHaveCount(2);
  await expect(undo).toHaveAccessibleName("Undo last rename");
  await badge.press("Escape");
  await expect(badge).toHaveValue("speaker_2");

  const merge = panel.getByRole("combobox", { name: "Merge Theo into another speaker" });
  await merge.press("s");
  await expect(panel.locator(".is-chip")).toHaveCount(2);
  await merge.press("Enter");
  await expect(panel.locator(".is-chip")).toHaveCount(1);
  await expect(panel.getByRole("status").filter({ hasText: "Merged Theo into Speaker 1. You can undo this." })).toHaveCount(1);
  await undo.click();
  await expect(panel.locator(".is-chip")).toHaveCount(2);

  // A choice from the open menu is still one step.
  await merge.selectOption("speaker_1");
  await expect(panel.locator(".is-chip")).toHaveCount(1);
});
});

test("Identify Speakers adds a missed speaker, joins two with one name and stops the playing turn", { tag: ["@identify-speakers"] }, async ({ page }) => {
  await routeSpeakersWorker(page);
  await page.goto("/identify-speakers");
  const panel = page.locator('main[data-panel="identify-speakers"]');
  await panel.getByRole("button", { name: "Try a sample", exact: true }).click();
  const chips = panel.locator(".is-chip"), rows = panel.locator(".is-turn"), undo = panel.locator(".is-undo-btn");
  await expect(chips).toHaveCount(2, { timeout: 30_000 });

  // By keyboard: type the choice, then Enter. selectOption() would not move the focus at all.
  const badge = rows.nth(0).locator(".is-turn-badge");
  await badge.focus();
  await badge.pressSequentially("som");
  await expect(chips).toHaveCount(2);
  await badge.press("Enter");
  await expect(chips).toHaveCount(3);
  await expect(chips.locator(".is-chip-name").nth(2)).toHaveValue("Speaker 3");
  await expect(badge).toBeFocused();

  const name = chips.locator(".is-chip-name").nth(2);
  await name.fill("speaker 1");
  await name.press("Enter");
  const same = panel.locator(".is-same");
  await expect(same).toContainText("Two speakers are called Speaker 1.");
  await same.getByRole("button", { name: "Merge them" }).click();
  await expect(chips).toHaveCount(2);
  await expect(same).toBeHidden();
  await undo.click();
  await expect(chips).toHaveCount(3);
  await undo.click();
  await undo.click();
  await expect(chips).toHaveCount(2);

  const height = (await rows.nth(1).boundingBox()).height;
  await rows.nth(1).locator(".is-turn-play").click();
  await expect(rows.nth(1).locator(".is-turn-stop")).toBeVisible();
  expect((await rows.nth(1).boundingBox()).height).toBe(height);
  await rows.nth(1).getByRole("button", { name: /^Stop Speaker 2/ }).click();
  await expect(panel.locator(".is-turn-stop")).toHaveCount(0);
  expect(await panel.locator("audio").evaluate(media => media.paused)).toBe(true);
});

test("Add the words loads nothing before the press, and a failed download keeps the speakers", { tag: ["@identify-speakers"] }, async ({ page }) => {
  await routeSpeakersWorker(page);
  const asked = [];
  // The words model, from our mirror or from its publisher. The speaker model still loads.
  const pins = Object.values(models["moonshine-tiny-ONNX"].files).map(file => file.sha256);
  await page.context().route(url => /moonshine-tiny/.test(url.href) || pins.some(sha => url.pathname.includes(sha)),
    route => (asked.push(route.request().url()), route.abort()));
  await page.goto("/identify-speakers");
  const panel = page.locator('main[data-panel="identify-speakers"]');
  await panel.getByRole("button", { name: "Try a sample", exact: true }).click();
  const chips = panel.locator(".is-chip"), add = panel.getByRole("button", { name: "Add the words", exact: true });
  await expect(chips).toHaveCount(2, { timeout: 30_000 });
  expect(asked).toEqual([]);
  const turns = await panel.locator(".is-turn").count();
  await chips.locator(".is-chip-name").first().fill("Host");
  await add.press("Enter");
  await expect(panel.locator(".is-inline-note")).toContainText("Your speakers are still here.", { timeout: 30_000 });
  expect(asked.length).toBeGreaterThan(0);
  await expect(add).toBeEnabled();
  await expect(chips.locator(".is-chip-name").first()).toHaveValue("Host");
  await expect(panel.locator(".is-turn")).toHaveCount(turns);
  await expect(panel.locator(".is-turn-text")).toHaveCount(0);
});
