import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { test, expect, download } from "./fixture.mjs";
import { intercepted } from "./capture-metrics.mjs";
import { canvasLook, checkReframed, chooseRight, reframeReady, savedVideo, who, REFRAME_READY, REFRAME_SAVE, SAMPLE_NOTE, VERTICAL_NAME, WIDE_CLIP } from "./helpers/reframe.mjs";
import { judgeWeb, pickTools, settledWeb, MODEL_ITEMS } from "../../scripts/qa/telemetry-coverage.mjs";

// Reframe Video on the website: the sample from its first screen to a reopened file, the real
// models on real files, small screens, the keyboard, and stopping or replacing a job. The same
// job in a chat card is in embedded.spec.mjs and directory-acceptance.spec.mjs.
// The sample opens without the models. Only the tests that say so run them.

const run = promisify(execFile);
// 16 seconds of two people taking turns, 1920 x 1080. Speaker changes at 5 s and 13 s. Kept
// out of Git, so only the machine that made it can run that test.
const PODCAST = process.env.QA_REFRAME_CLIP || "/tmp/reframe-work/test-clips/02-podcast-two-speakers.mp4";
const WORKER = /\/edit-video-runtime\/reframe-worker\.js(?:\?|$)/;
// From the sample's script and file name, and from where people are. No report may carry them.
const LEAKS = ["sample video", "sample-video", "vertical.", ".mp4", ".webm", "blob:", "friday", "tuesday", "left0", "right0", "right1", "on the right", "on the left"];

async function open(page) {
  await page.goto("/reframe-video");
  const panel = page.locator('main[data-panel="reframe-video"]');
  const button = name => panel.getByRole("button", { name, exact: true });
  await expect(button("Choose a video")).toBeVisible();
  return {
    panel, button, note: panel.locator(".rf-note"), clock: panel.locator(".timecode"), stage: panel.getByRole("img", { name: "Vertical preview" }),
    guide: panel.locator(".rf-wide canvas"), choose: files => panel.locator('input[type="file"]').setInputFiles(files),
  };
}
async function openSample(page) {
  const ui = await open(page);
  await ui.button("Try a sample").click();
  await reframeReady(ui.panel, 60_000);
  await expect.poll(async () => who(await canvasLook(ui.stage)), { message: "the preview has painted" }).toBe("left");
  return ui;
}
// A key marked aria-disabled still answers a press, to say why. Playwright waits for it otherwise.
const press = key => key.click({ force: true });
const pressed = (locator, yes) => expect(locator).toHaveAttribute("aria-pressed", String(yes));

const FOOTER_MODELS = [
  ["LeanScene", "https://huggingface.co/lucasjacks0n/LeanScene"],
  ["YuNet", "https://huggingface.co/pollen-robotics/face_detection_yunet_2026may"],
  ["D-FINE Nano", "https://huggingface.co/onnx-community/dfine-nano-coco-ONNX"],
  ["LR-ASD", "https://huggingface.co/saracen9/lr-asd-talkset"],
  ["Silero VAD", "https://huggingface.co/istupakov/silero-vad-onnx"],
];

async function expectFooterModels(page) {
  const links = page.locator(".model-note a");
  await expect(links).toHaveCount(FOOTER_MODELS.length);
  for (const [i, [name, href]] of FOOTER_MODELS.entries()) {
    const link = links.nth(i);
    await expect(link).toBeVisible();
    await expect(link).toHaveText(name);
    await expect(link).toHaveAttribute("href", href);
    await expect(link).toHaveAttribute("target", "_blank");
  }
}

test("@reframe-video website: the sample is checked, reframed by hand and saved as a real vertical video", { tag: "@required" }, async ({ page }) => {
  test.setTimeout(300_000);
  const events = [], bodies = [];
  await page.route(/\/api\/events$/, route => {
    const req = route.request();
    if (req.method() !== "POST") return route.fallback();
    intercepted.add(req);
    bodies.push(req.postData());
    events.push(...req.postDataJSON());
    return route.fulfill({ status: 202, headers: { "x-accepted-events": String(req.postDataJSON().length) } });
  });
  // Counts the frames the page encodes, so a second save can prove it encoded none.
  await page.addInitScript(() => {
    const encode = VideoEncoder.prototype.encode;
    window.encoded = 0;
    VideoEncoder.prototype.encode = function (...args) { window.encoded++; return encode.apply(this, args); };
  });
  const { panel, button, note, clock, stage, guide } = await openSample(page);
  const secName = panel.locator(".rf-sec-name"), editedBadge = panel.locator(".rf-edited-badge"), segs = panel.locator(".rf-seg");
  const applyAll = () => button("Apply this layout to all sections");
  await expectFooterModels(page);
  await expect(note).toHaveText(SAMPLE_NOTE);
  await expect(note).toHaveAttribute("role", "status");
  await expect(clock).toHaveText("0:00 / 0:10");
  await expect(panel.locator(".rf-size")).toHaveText("720 × 1280");
  await expect(secName).toHaveText("Section 1 of 4");
  await expect(editedBadge).toBeHidden();
  await expect(segs).toHaveCount(4);
  await expect(segs.nth(0)).toHaveAttribute("aria-selected", "true");
  const first = await canvasLook(stage);
  expect(first.width / first.height).toBeCloseTo(9 / 16, 2);
  expect(first.contrast, "blank preview").toBeGreaterThan(5);

  await test.step("clicking a section block on the segmented timeline selects and seeks to it", async () => {
    await segs.nth(1).click();
    await expect(segs.nth(1)).toHaveAttribute("aria-selected", "true");
    await expect(segs.nth(0)).toHaveAttribute("aria-selected", "false");
    await expect(secName).toHaveText("Section 2 of 4");
    await expect(note).toHaveText("Section 2 of 4: follows the person on the right.");
    await expect.poll(async () => who(await canvasLook(stage)), { message: "section 2 follows right" }).toBe("right");
    await segs.nth(0).click();
    await expect(segs.nth(0)).toHaveAttribute("aria-selected", "true");
    await expect(secName).toHaveText("Section 1 of 4");
    await expect(clock).toHaveText("0:00 / 0:10");
    await expect.poll(async () => who(await canvasLook(stage)), { message: "back on section 1" }).toBe("left");
  });

  await test.step("direct speaker chip click changes who the section follows and marks it edited", async () => {
    const leftChip = button("Person on left"), rightChip = button("Person on right");
    await pressed(leftChip, true);
    await pressed(rightChip, false);
    await rightChip.click();
    await expect(note).toHaveText("Section 1 now follows the person on the right.");
    await pressed(leftChip, false);
    await pressed(rightChip, true);
    await expect(editedBadge).toBeVisible();
    await expect(editedBadge).toHaveText("Edited");
    await expect(segs.nth(0)).toHaveAttribute("data-edited", "true");
    await expect.poll(async () => who(await canvasLook(stage)), { message: "the preview follows the chip" }).toBe("right");
    await rightChip.click();
    await expect(note).toHaveText("Section 1 already follows the person on the right.");
  });

  await test.step("Framing view lists the faces, and a tap changes who the section follows", async () => {
    await expect(guide).toBeHidden();
    await pressed(button("Preview"), true);
    await pressed(button("Framing"), false);
    await button("Framing").click();
    await pressed(button("Framing"), true);
    await pressed(button("Preview"), false);
    await expect(guide).toBeVisible();
    await expect.poll(async () => (await canvasLook(guide)).contrast, { message: "blank wide picture" }).toBeGreaterThan(5);
    const wide = await canvasLook(guide);
    expect(wide.width / wide.height).toBeCloseTo(16 / 9, 1);
    const faces = panel.getByRole("group", { name: "People in the wide picture" }).getByRole("button");
    await expect(faces).toHaveCount(2);
    const left = button("Follow the person on the left"), right = button("Follow the person on the right");
    await pressed(left, false);
    await pressed(right, true);
    await left.click();
    await expect(note).toHaveText("Section 1 now follows the person on the left.");
    await pressed(left, true);
    await pressed(right, false);
    await right.click();
    await expect(note).toHaveText("Section 1 now follows the person on the right.");
    await pressed(left, false);
    await pressed(right, true);
    await button("Preview").click();
    await expect(guide).toBeHidden();
    await expect.poll(async () => who(await canvasLook(stage)), { message: "the preview follows the tap" }).toBe("right");
  });

  await test.step("Undo, Redo and Reset", async () => {
    await button("Undo").click();
    await expect(note).toHaveText("Undone. Section 1 follows the person on the left.");
    await expect.poll(async () => who(await canvasLook(stage))).toBe("left");
    await button("Redo").click();
    await expect(note).toHaveText("Redone. Section 1 follows the person on the right.");
    await expect.poll(async () => who(await canvasLook(stage))).toBe("right");
    await expect(button("Redo")).toBeDisabled();
    await button("Reset").click();
    await expect(note).toHaveText(/^Back to the automatic framing\./);
    await expect.poll(async () => who(await canvasLook(stage))).toBe("left");
    await expect(button("Reset")).toBeDisabled();
    await expect(editedBadge).toBeHidden();
    await expect(segs.nth(0)).not.toHaveAttribute("data-edited", "true");
  });

  await test.step("section layouts, Apply to all, and single-step Undo", async () => {
    await pressed(button("Follow speaker"), true);
    await button("Split screen").click();
    await expect(note).toHaveText("Section 1 now shows two people, one above the other.");
    await expect(editedBadge).toBeVisible();
    await expect.poll(async () => who(await canvasLook(stage)), { message: "both people in Split screen" }).toBe("both");
    await button("Move the bottom picture").click();
    await button("Move the frame right").click();
    await expect(note).toHaveText(/^(Frame moved right|The frame can't move further right\.)/);

    // Apply to all changes every section in one step, and Undo restores the prior state in one step.
    await applyAll().click();
    await expect(note).toHaveText("1 section now uses Split screen. 1 section shows one person, so it stays on Follow speaker.");
    await expect(segs).toHaveCount(2);
    await expect(segs.nth(0)).toHaveAttribute("data-kind", "split");
    await button("Undo").click();
    await expect(segs).toHaveCount(4);
    await expect(segs.nth(0)).toHaveAttribute("data-kind", "split");
    await expect(editedBadge).toBeVisible();

    await button("Whole picture").click();
    await expect(note).toHaveText("Section 1 now shows the whole picture.");
    await expect(button("Move the frame left")).toBeHidden();
    await applyAll().click();
    await expect(note).toHaveText("All 2 sections now show the whole picture.");
    await expect(segs).toHaveCount(2);
    await expect(segs.nth(0)).toHaveAttribute("data-kind", "fit");
    await expect(segs.nth(1)).toHaveAttribute("data-kind", "fit");
    await button("Undo").click();
    await expect(segs).toHaveCount(4);
    await button("Reset").click();
    await expect(segs).toHaveCount(4);
    await expect(button("Reset")).toBeDisabled();
  });

  await test.step("moving the frame", async () => {
    await button("Center the frame").click();
    await expect(note).toHaveText("The frame is already centered.");
    await button("Move the frame right").click();
    await expect(note).toHaveText(/^Frame moved right/);
    await button("Move the frame left").click();
    await button("Move the frame left").click();
    await expect(note).toHaveText(/^Frame moved left/);
    await button("Center the frame").click();
    await expect(note).toHaveText("Frame centered.");
    // Centered is the automatic framing, so nothing is left to reset.
    await expect(button("Reset")).toBeDisabled();
  });

  await test.step("the cut keys land on each change and say so", async () => {
    for (const [line, person] of [["Cut 1 of 3, speaker change, 0:03.", "right"], ["Cut 2 of 3, speaker change, 0:05.", "left"], ["Cut 3 of 3, camera cut, 0:07.", "right"]]) {
      await button("Next cut").click();
      await expect(note).toHaveText(line);
      await expect.poll(async () => who(await canvasLook(stage)), { message: line }).toBe(person);
    }
    await button("Next cut").click();
    await expect(note).toHaveText("That was the last cut.");
    await button("Previous cut").click();
    await expect(note).toHaveText("Cut 2 of 3, speaker change, 0:05.");
    await button("Previous cut").click();
    await button("Previous cut").click();
    await expect(note).toHaveText("Start of the video.");
    await expect(clock).toHaveText("0:00 / 0:10");
  });

  await test.step("the preview plays", async () => {
    await button("Play").click();
    await expect.poll(() => panel.locator("video.rf-source").evaluate(v => v.currentTime)).toBeGreaterThan(0.5);
    await button("Pause").click();
    await expect(button("Play")).toBeVisible();
    await panel.getByRole("slider", { name: "Seek playback" }).press("Home");
    await expect(clock).toHaveText("0:00 / 0:10");
  });

  await chooseRight(panel);
  const bytes = await download(page, button("Save video"), VERTICAL_NAME);
  await expect(note).toHaveText(/^Sample-video-vertical\.(mp4|webm) is 0:10 long\.$/);
  // The first scene is the one changed by hand. The others keep the automatic choice.
  const saved = await savedVideo(page, bytes, [1, 3, 5, 6.9, 9]);
  checkReframed(saved, ["right", "right", "right", "left", "right"]);
  await test.info().attach("saved.json", { contentType: "application/json", body: JSON.stringify(saved) });

  await test.step("saving the same framing again hands over the finished file at once", async () => {
    const runs = events.filter(e => e.event === "run_started").length, encoded = await page.evaluate(() => window.encoded);
    expect(encoded, "the first save encoded the video").toBeGreaterThan(200);
    const started = Date.now(), again = await download(page, button("Save video"), VERTICAL_NAME);
    expect(Date.now() - started, "milliseconds for the second save").toBeLessThan(2000);
    expect(again.equals(bytes), "the same file").toBe(true);
    expect(await page.evaluate(() => window.encoded), "nothing was encoded again").toBe(encoded);
    await page.waitForTimeout(700); // Reports leave on a 450 ms timer.
    expect(events.filter(e => e.event === "run_started")).toHaveLength(runs);
  });

  // The page says how the job went and never what is in the video.
  await expect.poll(() => settledWeb(events, "reframe-video"), { timeout: 30_000 }).toBe(true);
  const { gaps, detail } = judgeWeb(pickTools("reframe-video")[0], events);
  expect(gaps.filter(gap => !MODEL_ITEMS.includes(gap)), JSON.stringify(detail)).toEqual([]);
  expect(events.filter(e => e.basic !== true)).toEqual([]);
  expect(events.filter(e => e.event === "run_finished" && e.tool === "reframe-video").map(e => e.action)).toEqual(["step_complete", "step_complete"]);
  expect(events.filter(e => e.event === "export").map(e => e.action)).toEqual(["requested", "browser_started", "requested", "browser_started"]);
  const sent = bodies.join("\n").toLowerCase();
  for (const word of LEAKS) expect(sent, "report contains " + word).not.toContain(word);
});

test("@reframe-video @desktop 1280 x 800 shows the wide framing guide side by side immediately", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const { panel, button, note, stage, guide } = await openSample(page);
  await expectFooterModels(page);
  // Desktop shows Preview and Framing side by side with no hidden view toggle.
  await expect(panel.locator(".rf-view-switch")).toBeHidden();
  await expect(stage).toBeVisible();
  await expect(guide).toBeVisible();
  await expect.poll(async () => (await canvasLook(guide)).contrast, { message: "blank wide picture" }).toBeGreaterThan(5);
  const [stageBox, wideBox] = await Promise.all([stage.boundingBox(), guide.boundingBox()]);
  expect(stageBox && wideBox).toBeTruthy();
  expect(wideBox.x, "wide guide sits beside the vertical preview").toBeGreaterThanOrEqual(stageBox.x + stageBox.width);
  const overflow = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);

  await expect(panel.locator(".rf-seg")).toHaveCount(4);
  await expect(panel.getByRole("group", { name: "People in the wide picture" }).getByRole("button")).toHaveCount(2);
  await button("Person on right").click();
  await expect(note).toHaveText("Section 1 now follows the person on the right.");
  await pressed(button("Person on right"), true);
  await pressed(button("Follow the person on the right"), true);
  await expect(panel.locator(".rf-edited-badge")).toBeVisible();
  await expect(panel.locator(".rf-seg").nth(0)).toHaveAttribute("data-edited", "true");
  await expect.poll(async () => who(await canvasLook(stage))).toBe("right");
});

test("@reframe-video real models: a clip without people keeps the whole picture and still saves", async ({ page }) => {
  test.setTimeout(REFRAME_READY + REFRAME_SAVE + 60_000);
  const { panel, button, note, choose } = await open(page);
  await choose(WIDE_CLIP);
  await reframeReady(panel);
  await expect(note).toHaveText(/^No faces found, so /);
  await button("Framing").click();
  await expect(panel.locator(".rf-face:visible")).toHaveCount(0);
  await expect(button("Split screen")).toHaveAttribute("aria-disabled", "true");
  await press(button("Split screen"));
  await expect(note).toHaveText("Split screen needs two people in the picture.");
  const bytes = await download(page, button("Save video"), /^story-vertical\.(mp4|webm)$/);
  checkReframed(await savedVideo(page, bytes, [0.5, 2.4, 4]), null, { length: 4.75 });
});

test("@reframe-video real models: two speakers become a 1080 x 1920 video that follows each turn", async ({ page }) => {
  test.skip(!existsSync(PODCAST), "needs the two-speaker clip at QA_REFRAME_CLIP");
  test.setTimeout(900_000);
  const { panel, button, note, choose, clock } = await open(page);
  const started = Date.now();
  await choose(PODCAST);
  await reframeReady(panel, 600_000);
  const analysed = Date.now() - started;
  await expect(clock).toHaveText("0:00 / 0:16");
  await expect(panel.locator(".rf-size")).toHaveText("1080 × 1920");
  const opening = await note.textContent();
  expect(opening).toMatch(/^\d+ sections\. Section 1 follows the person on the (left|right)\.$/);

  // Walk every cut, and read who each section follows from the pressed faces.
  const framed = async () => (await panel.locator('.rf-face:visible[aria-pressed="true"]').evaluateAll(nodes => nodes.map(node => node.getAttribute("aria-label").split(" ").at(-1)))).join(" and ");
  await button("Framing").click();
  await expect(panel.locator(".rf-face:visible")).toHaveCount(2);
  const cuts = [{ at: 0, line: opening, who: await framed() }], preview = panel.locator("video.rf-source");
  for (let i = 0; i < 20; i++) {
    await button("Next cut").click();
    const line = await note.textContent();
    if (line === "That was the last cut.") break;
    await expect.poll(() => preview.evaluate(v => v.seeking)).toBe(false);
    cuts.push({ at: await preview.evaluate(v => v.currentTime), line, who: await framed() });
  }
  const plan = JSON.stringify(cuts.map(({ at, who }) => [Number(at.toFixed(2)), who]));
  await test.info().attach("cuts.json", { contentType: "application/json", body: JSON.stringify({ analysed, cuts }) });
  console.log(`[reframe-video] analysed in ${analysed} ms: ${plan}`);
  expect(cuts.filter(({ line }) => line.includes("speaker change")).length, plan).toBeGreaterThanOrEqual(2);
  // Who talks alone in the clip: left until 5 s, right until 10.5 s, then left again from 13 s.
  for (const [at, speaker] of [[2.5, "left"], [7.5, "right"], [14.5, "left"]]) expect(cuts.findLast(cut => cut.at <= at).who, `at ${at} s in ${plan}`).toBe(speaker);
  for (const at of [5, 13]) expect(cuts.some(cut => Math.abs(cut.at - at) < 0.6), `a cut near ${at} s in ${plan}`).toBe(true);

  const saving = Date.now();
  const bytes = await download(page, button("Save video"), VERTICAL_NAME);
  const saved = Date.now() - saving, folder = await mkdtemp(join(tmpdir(), "td-reframe-"));
  try {
    const file = join(folder, "saved.mp4");
    await writeFile(file, bytes);
    const { stdout } = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration,format_name:stream=codec_type,codec_name,width,height,duration", "-of", "json", file]);
    const { streams, format } = JSON.parse(stdout), video = streams.find(s => s.codec_type === "video"), audio = streams.find(s => s.codec_type === "audio");
    console.log(`[reframe-video] saved in ${saved} ms, ${bytes.length} bytes: ${JSON.stringify({ streams, format })}`);
    await test.info().attach("ffprobe.json", { contentType: "application/json", body: stdout });
    expect(format.format_name).toContain("mp4");
    expect(video).toMatchObject({ codec_name: "h264", width: 1080, height: 1920 });
    expect(audio.codec_name).toBe("aac");
    for (const seconds of [format.duration, video.duration, audio.duration]) expect(Math.abs(Number(seconds) - 16)).toBeLessThan(0.2);
    // Decode every frame: a broken packet shows up as an error here.
    const { stderr } = await run("ffmpeg", ["-v", "error", "-i", file, "-f", "null", "-"]);
    expect(stderr, "ffmpeg found errors while decoding").toBe("");
  } finally { await rm(folder, { recursive: true, force: true }); }
  checkReframed(await savedVideo(page, bytes, [2, 9, 15]), null, { size: [1080, 1920], length: 16 });
});

for (const [width, height] of [[320, 568], [390, 844]]) {
  test(`@reframe-video @mobile every control fits and can be pressed at ${width} x ${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const { panel, button } = await openSample(page);
    const check = async state => {
      const problems = await panel.evaluate(root => {
        const found = [], page = document.documentElement;
        for (const node of [page, document.body, root, root.querySelector(".rf")])
          if (node.scrollWidth > node.clientWidth) found.push(`${node.tagName} scrolls sideways: ${node.scrollWidth} > ${node.clientWidth}`);
        for (const node of root.querySelectorAll(".studio button, .studio input, .studio select, .studio a")) {
          if (!node.checkVisibility() || node.type === "file") continue;
          const box = node.getBoundingClientRect(), name = node.getAttribute("aria-label") || node.textContent.trim();
          if (!box.width) continue;
          if (box.width < 44 || box.height < 44) found.push(`${name} is ${box.width.toFixed(1)} x ${box.height.toFixed(1)}`);
          if (box.left < 0 || box.right > page.clientWidth + 0.5) found.push(name + " is off screen");
          if (node.tagName === "BUTTON" && node.scrollWidth > node.clientWidth + 1) found.push(name + " is cut off");
        }
        return found;
      });
      expect(problems, state).toEqual([]);
      const save = button("Save video");
      await save.scrollIntoViewIfNeeded();
      await expect(save).toBeInViewport({ ratio: 0.99 });
      await save.click({ trial: true });
    };
    await check("Preview");
    await button("Framing").click();
    await check("Framing");
    await button("Split screen").click();
    await expect(button("Move the top picture")).toBeVisible();
    await expect(button("Move the bottom picture")).toBeVisible();
    await pressed(button("Move the top picture"), true);
    await check("Split screen (Framing, Top)");
    await button("Move the bottom picture").click();
    await pressed(button("Move the bottom picture"), true);
    await check("Split screen (Framing, Bottom)");
    await button("Preview").click();
    await check("Split screen (Preview, Bottom)");
  });
}

test("@reframe-video @keyboard Space plays, arrows jump between cuts and the undo keys work", async ({ page }) => {
  const { panel, button, note, clock } = await openSample(page);
  await panel.locator(".rf").focus();
  await page.keyboard.press("Space");
  await expect(button("Pause")).toBeVisible();
  await expect.poll(() => panel.locator("video.rf-source").evaluate(v => v.currentTime)).toBeGreaterThan(0.2);
  await page.keyboard.press("Space");
  await expect(button("Play")).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(note).toHaveText("Cut 1 of 3, speaker change, 0:03.");
  await page.keyboard.press("ArrowRight");
  await expect(clock).toHaveText("0:05 / 0:10");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await expect(note).toHaveText("Start of the video.");
  await expect(clock).toHaveText("0:00 / 0:10");

  // Roving tabindex on the segmented timeline lets arrow keys pick sections directly.
  const segs = panel.locator(".rf-seg");
  await segs.nth(0).focus();
  await page.keyboard.press("ArrowRight");
  await expect(segs.nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(segs.nth(1)).toBeFocused();
  await expect(panel.locator(".rf-sec-name")).toHaveText("Section 2 of 4");
  await page.keyboard.press("Home");
  await expect(segs.nth(0)).toHaveAttribute("aria-selected", "true");
  await expect(segs.nth(0)).toBeFocused();

  // A face is a real button, so Enter chooses it.
  await button("Framing").focus();
  await page.keyboard.press("Enter");
  await button("Follow the person on the right").focus();
  await page.keyboard.press("Enter");
  await expect(note).toHaveText("Section 1 now follows the person on the right.");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(note).toHaveText("Undone. Section 1 follows the person on the left.");
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(note).toHaveText("Redone. Section 1 follows the person on the right.");
  // Undo switches itself off with nothing left. The keyboard moves on to Play.
  await button("Undo").focus();
  await page.keyboard.press("Enter");
  await expect(button("Undo")).toBeDisabled();
  await expect(button("Play")).toBeFocused();
});

test("@reframe-video @error a cancelled analysis can be replaced by another video", async ({ page }) => {
  // The analysis worker never answers, so there is always time to cancel.
  await page.context().route(WORKER, route => route.fulfill({ contentType: "text/javascript", body: "self.onmessage = () => {};",
    headers: { "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin", "cross-origin-embedder-policy": "require-corp" } }));
  const { panel, button, choose, stage } = await open(page);
  await choose(WIDE_CLIP);
  await expect(panel.getByRole("progressbar")).toBeVisible();
  await button("Cancel").click();
  await expect(panel.locator(".readout")).toContainText("Stopped. You can try again.");
  await expect(button("Cancel")).toBeHidden();
  await expect(button("Retry")).toBeVisible();
  await expect(panel.locator(".rf")).toHaveCount(0);
  await button("Try a sample").click();
  await reframeReady(panel, 60_000);
  await expect.poll(async () => who(await canvasLook(stage))).toBe("left");
  await expect(panel.locator(".readout")).toHaveText("");
});

test("@reframe-video @error a cancelled save keeps the framing and can be saved again", async ({ page }) => {
  // Holds the encoder's last step, so there is always time to cancel.
  await page.addInitScript(() => {
    const flush = VideoEncoder.prototype.flush;
    VideoEncoder.prototype.flush = async function () {
      if (window.holdSave) await new Promise(() => {});
      return flush.call(this);
    };
  });
  const { panel, button } = await openSample(page);
  await chooseRight(panel);
  await page.evaluate(() => { window.holdSave = true; });
  await button("Save video").click();
  await expect(panel.locator(".readout")).toContainText("Saving your video");
  await button("Cancel").click();
  await expect(button("Cancel")).toBeHidden();
  await expect(button("Undo")).toBeEnabled();
  await page.evaluate(() => { window.holdSave = false; });
  const bytes = await download(page, button("Save video"), VERTICAL_NAME);
  checkReframed(await savedVideo(page, bytes, [1, 6.9]), ["right", "left"]);
});

test("@reframe-video Start over and a new video ask before losing an edit", async ({ page }) => {
  await page.context().route(WORKER, route => route.fulfill({ contentType: "text/javascript", body: "self.onmessage = () => {};",
    headers: { "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin", "cross-origin-embedder-policy": "require-corp" } }));
  const { panel, button, choose, stage } = await openSample(page);
  const dialog = page.getByRole("dialog", { name: "Unsaved edits" });
  // The untouched sample costs nothing to open again, so nothing is asked.
  await button("Start over").click();
  await expect(dialog).toHaveCount(0);
  await expect(panel.locator(".rf")).toHaveCount(0);

  await button("Try a sample").click();
  await reframeReady(panel, 60_000);
  await chooseRight(panel);
  await button("Start over").click();
  await expect(dialog).toContainText("Start over and lose your edits?");
  await dialog.getByRole("button", { name: "Keep editing" }).click();
  // Closing hides the dialog first and removes it a moment later. Only then can it ask again.
  await expect(page.locator("dialog.host-save")).toHaveCount(0);
  await expect(button("Undo")).toBeEnabled();
  await expect.poll(async () => who(await canvasLook(stage)), { message: "the edit survived" }).toBe("right");

  await choose(WIDE_CLIP);
  await expect(dialog).toContainText("Open another video and lose your edits?");
  await dialog.getByRole("button", { name: "Discard edits" }).click();
  await expect(panel.locator(".rf")).toHaveCount(0);
  await expect(panel.getByRole("progressbar")).toBeVisible();
  await button("Cancel").click();
  await expect(button("Choose a video")).toBeVisible();

  // A saved edit is safe, so Start over asks nothing.
  await button("Try a sample").click();
  await reframeReady(panel, 60_000);
  await chooseRight(panel);
  await download(page, button("Save video"), VERTICAL_NAME);
  await expect(panel.locator(".rf-note")).toContainText("long.");
  await button("Start over").click();
  await expect(dialog).toHaveCount(0);
  await expect(button("Try a sample")).toBeVisible();
});
