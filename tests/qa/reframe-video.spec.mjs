import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { test, expect, download } from "./fixture.mjs";
import { intercepted } from "./capture-metrics.mjs";
import {
  canvasLook, checkReframed, chooseLong, chooseRight, reframeReady, rememberSample, savedVideo, steadyWorker, stripState, who,
  LONG_SECTIONS, REFRAME_READY, REFRAME_SAVE, SAMPLE_NOTE, VERTICAL_NAME, WIDE_CLIP,
} from "./helpers/reframe.mjs";
import { judgeWeb, pickTools, settledWeb, MODEL_ITEMS } from "../../scripts/qa/telemetry-coverage.mjs";

// Reframe Video on the website: the sample from its first screen to a reopened file, the real
// models on real files, small screens, a long video's sections, the progress row, the keyboard,
// and stopping or replacing a job. The same job in a chat card is in embedded.spec.mjs and directory-acceptance.spec.mjs.
// The sample opens without the models. Only the tests that say so run them.

const run = promisify(execFile);
// 16 seconds of two people taking turns, 1920 x 1080. Speaker changes near 5 s and 13 s, with
// both talking in between. Kept out of Git, so only the machine that made it can run that test.
const PODCAST = process.env.QA_REFRAME_CLIP || "/tmp/reframe-work/test-clips/02-podcast-two-speakers.mp4";
const WORKER = /\/edit-video-runtime\/reframe-worker\.js(?:\?|$)/;
// Another worker in place of the one that holds the models.
const replaceWorker = (page, body) => page.context().route(WORKER, route => route.fulfill({ contentType: "text/javascript", body,
  headers: { "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin", "cross-origin-embedder-policy": "require-corp" } }));
const SILENT = "self.onmessage = () => {};";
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
// Keeps every report the page sends, and answers as the collector does.
async function catchReports(page) {
  const events = [], bodies = [];
  await page.route(/\/api\/events$/, route => {
    const req = route.request();
    if (req.method() !== "POST") return route.fallback();
    intercepted.add(req);
    bodies.push(req.postData());
    events.push(...req.postDataJSON());
    return route.fulfill({ status: 202, headers: { "x-accepted-events": String(req.postDataJSON().length) } });
  });
  return { events, bodies };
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

test("@reframe-video @site @mobile Add captions is a next step on the sample", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  const { panel } = await openSample(page);
  const next = panel.locator(".tx-next").getByRole("button", { name: "Add captions", exact: true });
  await expect(next).toBeVisible();
  const box = await next.boundingBox();
  expect(box.height, "Add captions").toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(next).toBeVisible();
});

test("@reframe-video website: the sample is checked, reframed by hand and saved as a real vertical video", { tag: "@required" }, async ({ page }) => {
  test.setTimeout(300_000);
  const { events, bodies } = await catchReports(page);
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
  await expect(panel.locator(".tx-next").getByRole("button", { name: "Add captions", exact: true })).toBeVisible();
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

// Walks every cut of the two-speaker clip, and reads who each section follows from the pressed faces.
async function checkTurns({ panel, button, note, opening, analysed }) {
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
  // Left alone, right alone, both at once, then left again. One frame of the clip is 0.04 s.
  expect(cuts.map(cut => cut.who), plan).toEqual(["left", "right", "left and right", "left"]);
  for (const [i, at] of [0, 5, 10.48, 13].entries()) expect(Math.abs(cuts[i].at - at), `a cut at ${at} s in ${plan}`).toBeLessThan(0.045);
}
// Reports of models that finished loading, as "dfine on webgpu".
const MODELS = ["dfine", "leanscene", "lr-asd", "silero_vad", "yunet"];
const loaded = events => events.filter(e => e.event === "model_load" && e.action === "ready").map(e => `${e.model_id} on ${e.backend}`).sort();
const gaveUp = events => events.filter(e => e.event === "error" || e.event === "model_load" && ["fallback", "failed"].includes(e.action));
// Whether this Chrome has a real graphics card that the tool may use. Asked apart from the tool's own check.
const hasCard = page => page.evaluate(async () => {
  const info = /Macintosh|Windows/.test(navigator.userAgent) && (await navigator.gpu?.requestAdapter())?.info;
  return !!info && !info.isFallbackAdapter && !/swiftshader|microsoft|software/i.test([info.vendor, info.architecture, info.device, info.description].join(" "));
});

test.describe("on a computer", () => {
// The other tests have a touch screen, where every model stays on the processor.
test.use({ hasTouch: false });

test("@reframe-video real models: two speakers become a 1080 x 1920 video that follows each turn", async ({ page }) => {
  test.skip(!existsSync(PODCAST), "needs the two-speaker clip at QA_REFRAME_CLIP");
  test.setTimeout(900_000);
  const { events } = await catchReports(page);
  const { panel, button, note, choose, clock } = await open(page);
  const started = Date.now();
  await choose(PODCAST);
  await reframeReady(panel, 600_000);
  const analysed = Date.now() - started;
  await expect(clock).toHaveText("0:00 / 0:16");
  await expect(panel.locator(".rf-size")).toHaveText("1080 × 1920");
  const opening = await note.textContent();
  expect(opening).toMatch(/^\d+ sections\. Section 1 follows the person on the (left|right)\.$/);

  await checkTurns({ panel, button, note, opening, analysed });
  // The two heavy models run on the graphics card where there is one. Nothing left it on the way.
  const heavy = await hasCard(page) ? "webgpu" : "wasm";
  await expect.poll(() => loaded(events)).toEqual(MODELS.map(model => `${model} on ${["dfine", "lr-asd"].includes(model) ? heavy : "wasm"}`));
  console.log(`[reframe-video] models: ${loaded(events).join(", ")}`);
  expect(gaveUp(events)).toEqual([]);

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
    // A bit rate would take at least 2.07 Mbps at this size. One quality for every picture takes
    // far less for two people at a desk, and never spends less on one picture than on another.
    if (await page.evaluate(() => /Macintosh|Windows/.test(navigator.userAgent))) {
      expect(bytes.length, "bytes, against 7.9 MB for the original").toBeLessThan(3_200_000);
      const { stderr: headers } = await run("ffmpeg", ["-v", "info", "-i", file, "-map", "0:v", "-c", "copy", "-bsf:v", "trace_headers", "-f", "null", "-"], { maxBuffer: 256e6 });
      const values = name => [...headers.matchAll(new RegExp(`${name}\\s+\\S+ = (-?\\d+)`, "g"))].map(match => Number(match[1]));
      const [base] = values("pic_init_qp_minus26"), steps = values("slice_qp_delta").map(delta => 26 + base + delta);
      expect(steps.length, "one step for each picture").toBeGreaterThanOrEqual(400);
      expect([...new Set(steps)], "the quality step of every picture").toEqual([24]);
    }
    // Decode every frame: a broken packet shows up as an error here.
    const { stderr } = await run("ffmpeg", ["-v", "error", "-i", file, "-f", "null", "-"]);
    expect(stderr, "ffmpeg found errors while decoding").toBe("");
  } finally { await rm(folder, { recursive: true, force: true }); }
  checkReframed(await savedVideo(page, bytes, [2, 9, 15]), null, { size: [1080, 1920], length: 16 });
});

test("@reframe-video real models: without a graphics card the two speakers get the same cuts", async ({ page }) => {
  test.skip(!existsSync(PODCAST), "needs the two-speaker clip at QA_REFRAME_CLIP");
  test.setTimeout(900_000);
  await page.addInitScript(() => Object.defineProperty(Navigator.prototype, "gpu", { configurable: true, get: () => undefined }));
  const { events } = await catchReports(page), { panel, button, note, choose } = await open(page), started = Date.now();
  await choose(PODCAST);
  await reframeReady(panel, 600_000);
  await checkTurns({ panel, button, note, opening: await note.textContent(), analysed: Date.now() - started });
  await expect.poll(() => loaded(events)).toEqual(MODELS.map(model => model + " on wasm"));
  expect(gaveUp(events)).toEqual([]);
});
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

for (const [width, height] of [[1280, 800], [390, 844], [320, 568]]) {
  test(`@reframe-video ${width < 760 ? "@mobile" : "@desktop"} ${LONG_SECTIONS} sections scroll inside their strip at ${width} x ${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await rememberSample(page);
    const { panel, button, note, clock } = await openSample(page), strip = panel.locator(".rf-strip"), segs = panel.locator(".rf-seg"), name = panel.locator(".rf-sec-name");
    const state = () => stripState(panel), inReach = () => strip.evaluate(node => node.scrollIntoView({ block: "center", behavior: "instant" }));
    // Waits for a glide to end, then checks that the chosen section is whole and nothing else moved.
    const settled = async (index, message) => {
      await expect.poll(async () => { const { left, active, before, after } = await state(); await page.waitForTimeout(80); return { active, inside: before >= -1 && after >= -1, still: (await state()).left === left }; }, { message })
        .toEqual({ active: index, inside: true, still: true });
      const now = await state();
      expect(now.wide, message + ": the page scrolls sideways").toEqual([]);
      expect(now.pageX, message).toBe(0);
      return now;
    };

    // Four sections fit, so the short sample shows no sign of any of this.
    const short = await state();
    expect(short).toMatchObject({ long: false, sections: 4, left: 0, wide: [] });
    expect(short.most, "the sample's strip scrolls").toBeLessThanOrEqual(0);
    await expect(strip).not.toHaveAttribute("tabindex");

    await chooseLong(page, panel);
    await expect(segs).toHaveCount(LONG_SECTIONS, { timeout: 60_000 });
    await expect(clock).toHaveText("0:00 / 2:53");
    await expect(name).toHaveText(`Section 1 of ${LONG_SECTIONS}`);
    await expectFooterModels(page);
    const opened = await settled(0, "opened");
    expect(opened.long).toBe(true);
    expect(opened.left).toBe(0);
    expect(opened.most, "the strip has more to show").toBeGreaterThan(opened.width);
    expect(opened.narrowest, "the narrowest section").toBeGreaterThanOrEqual(44);
    expect(opened.shortest, "the lowest section").toBeGreaterThanOrEqual(44);
    expect(opened.inView, "sections in view").toBeGreaterThanOrEqual(Math.floor(opened.width / 70));

    await test.step("a tap on a half-hidden section chooses it and brings it into view", async () => {
      await inReach();
      const cut = await segs.evaluateAll(nodes => {
        const { right } = nodes[0].closest(".rf-strip").getBoundingClientRect(), i = nodes.findLastIndex(node => node.getBoundingClientRect().left < right - 6), box = nodes[i].getBoundingClientRect();
        return { i, x: (box.left + right) / 2, y: box.top + box.height / 2 };
      });
      await page.touchscreen.tap(cut.x, cut.y);
      await expect(name).toHaveText(`Section ${cut.i + 1} of ${LONG_SECTIONS}`);
      await expect(note).toHaveText(new RegExp(`^Section ${cut.i + 1} of ${LONG_SECTIONS}: follows `));
      await settled(cut.i, "tapped");
    });

    await test.step("the cut keys keep the chosen section in view, with a look at what comes next", async () => {
      const from = (await state()).active;
      for (let i = 1; i <= 8; i++) {
        await button("Next cut").click();
        const now = await settled(from + i, `Next cut ${i}`);
        if (now.left < now.most) expect(now.after, "room after the section").toBeGreaterThanOrEqual(Math.min(43, (now.width - 70) / 2));
      }
      await button("Previous cut").click();
      await settled(from + 7, "Previous cut");
    });

    await test.step("dragging the bar moves the strip along evenly, with the needle in the middle", async () => {
      await inReach();
      const bar = await panel.getByRole("slider", { name: "Seek playback" }).boundingBox(), y = bar.y + bar.height / 2, x = share => bar.x + 8 + share * (bar.width - 16);
      await page.mouse.move(x(0.1), y);
      await page.mouse.down();
      const seen = [];
      for (let i = 10; i <= 90; i += 2) {
        await page.mouse.move(x(i / 100), y);
        await page.evaluate(() => new Promise(requestAnimationFrame));
        const now = await state();
        seen.push(now.left);
        expect(now.wide, `the page scrolls sideways at ${i}%`).toEqual([]);
        if (now.left > 0 && now.left < now.most) expect(Math.abs(now.needle - now.width / 2), `the needle at ${i}%`).toBeLessThan(3);
      }
      await page.mouse.up();
      const steps = seen.slice(1).map((left, i) => left - seen[i]), even = opened.most * 0.8 / 40;
      expect(Math.min(...steps), "the strip never goes back").toBeGreaterThanOrEqual(0);
      expect(Math.max(...steps), `an even step is ${even.toFixed(0)} px`).toBeLessThan(2.5 * even);
    });

    await test.step("Home and End reach both ends", async () => {
      await segs.nth((await state()).active).focus();
      await page.keyboard.press("End");
      const end = await settled(LONG_SECTIONS - 1, "End");
      expect(end.most - end.left, "the strip is at its end").toBeLessThanOrEqual(1);
      await expect(segs.last()).toBeFocused();
      await page.keyboard.press("Home");
      expect((await settled(0, "Home")).left).toBe(0);
      await page.keyboard.press("ArrowRight");
      await settled(1, "ArrowRight");
    });

    await test.step("a swipe scrolls the strip and changes nothing else", async () => {
      await inReach();
      const before = await state(), time = await clock.textContent(), touch = await page.context().newCDPSession(page);
      await touch.send("Input.synthesizeScrollGesture", { x: before.width / 2, y: before.top + 26, xDistance: -before.width / 2, yDistance: 0, gestureSourceType: "touch", speed: 1200 });
      await expect.poll(async () => (await state()).left, { message: "the strip followed the finger" }).toBeGreaterThan(before.left + before.width / 4);
      const after = await state();
      expect(after.active, "a swipe picks nothing").toBe(before.active);
      expect(after.pageX).toBe(0);
      await expect(clock).toHaveText(time);
      // The next cut key brings the chosen section back.
      await button("Next cut").click();
      await settled(before.active + 1, "a cut key after a swipe");
    });

    await test.step("playback turns the page before the needle leaves the strip", async () => {
      // The last section that ends in view, so the needle soon reaches the edge.
      await page.evaluate(() => document.querySelector(".rf-strip").scrollTo({ left: 0, behavior: "instant" }));
      const last = await segs.evaluateAll(nodes => { const { right } = nodes[0].closest(".rf-strip").getBoundingClientRect(); return nodes.findLastIndex(node => node.getBoundingClientRect().right <= right); });
      await segs.nth(last).click();
      const { left } = await settled(last, "chosen");
      await strip.evaluate(node => {
        const needle = node.querySelector(".rf-needle"), seen = window.needles = [];
        const look = () => { const box = node.getBoundingClientRect(), at = needle.getBoundingClientRect(); seen.push([at.left - box.left, box.right - at.right]); window.needleTimer = requestAnimationFrame(look); };
        look();
      });
      await button("Play").click();
      await expect.poll(async () => (await state()).left, { message: "the strip moved on", timeout: 15_000 }).toBeGreaterThan(left + 40);
      await page.waitForTimeout(700);
      await button("Pause").click();
      const least = await page.evaluate(() => { cancelAnimationFrame(window.needleTimer); return Math.min(...window.needles.flat()); });
      expect(least, "the needle's distance from the edge").toBeGreaterThanOrEqual(-1);
      expect((await state()).active).toBeGreaterThanOrEqual(last);
    });

    await test.step("an edit changes one section and leaves the strip alone", async () => {
      await segs.nth(0).evaluate(node => node.scrollIntoView({ inline: "start", block: "nearest" }));
      await segs.nth(0).click();
      const before = await settled(0, "back at the start"), widths = () => segs.evaluateAll(nodes => nodes.slice(0, 20).map(node => node.style.width));
      const were = await widths();
      // Following the other person would join the next section, which already does.
      await button("Whole picture").click();
      await expect(note).toHaveText("Section 1 now shows the whole picture.");
      await expect(segs.nth(0)).toHaveAttribute("data-edited", "true");
      const after = await settled(0, "edited");
      expect(after).toMatchObject({ sections: LONG_SECTIONS, left: before.left });
      expect(await widths()).toEqual(were);
    });
    await test.info().attach(`long-${width}.png`, { contentType: "image/png", body: await page.screenshot({ fullPage: true, animations: "disabled" }) });
  });
}

for (const [width, height] of [[320, 568], [360, 740], [390, 844], [430, 932]]) {
  test(`@reframe-video @mobile no key moves under a thumb at ${width} x ${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await rememberSample(page);
    const { panel, button, note } = await openSample(page), badge = panel.locator(".rf-sec-name");
    // Where every key is in the page, whatever has been scrolled.
    const spots = () => panel.evaluate(root => Object.fromEntries(["Previous cut", "Next cut", "Play", "Undo", "Redo", "Reset", "Follow speaker", "Whole picture"].map(name => {
      const { left, top } = root.querySelector(`.rf [aria-label="${name}"]`).getBoundingClientRect();
      return [name, [Math.round(left + scrollX), Math.round(top + scrollY)].join()];
    })));
    // The sample opens with its own note, and the next one is shorter.
    const opened = await spots();
    await expect(note).toHaveText(SAMPLE_NOTE);
    await button("Next cut").click();
    await expect(note).toHaveText(/^Cut 1 of 3/);
    expect(await spots(), "after the first action").toEqual(opened);

    await chooseLong(page, panel);
    await expect(badge).toContainText(`1 of ${LONG_SECTIONS}`);
    await button("Next cut").click();
    const still = await spots();
    for (let section = 3; section <= 12; section++) {
      await button("Next cut").click();
      await expect(badge).toContainText(`${section} of ${LONG_SECTIONS}`);
      expect(await spots(), "in section " + section).toEqual(still);
    }
    await expect(panel.locator(".rf-edited-badge")).toBeHidden();
    await button("Whole picture").click();
    await expect(panel.locator(".rf-edited-badge")).toBeVisible();
    expect(await spots(), "after an edit").toEqual(still);
    // Nothing overlaps "Edited", and the links at the bottom break only between names.
    expect(await panel.evaluate(root => {
      const box = selector => root.querySelector(selector).getBoundingClientRect(), a = box(".rf-edited-badge"), b = box(".rf-history");
      return a.right <= b.left || a.bottom <= b.top;
    }), "Edited is clear of the keys").toBe(true);
    expect(await page.locator(".model-note a").evaluateAll(links => links.filter(link => link.getClientRects().length !== 1).map(link => link.textContent)), "names broken in two").toEqual([]);
  });
}

test("@reframe-video @mobile the progress card covers nothing on a short phone, and Cancel looks the same throughout", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await replaceWorker(page, steadyWorker({ load: 2500, look: 60, score: 60 }));
  const { panel, button, choose } = await open(page), sample = button("Try a sample"), card = panel.locator(".activity");
  const { y: before } = await sample.boundingBox();
  await choose(WIDE_CLIP);
  const looks = [];
  for (const meter of [".model-progress", ".work-progress"]) {
    await expect(card.locator(meter)).toBeVisible({ timeout: 60_000 });
    await expect(button("Cancel")).toBeInViewport({ ratio: 0.99 });
    await expect(sample, "under the card").toBeHidden();
    looks.push(await button("Cancel").evaluate(node => {
      const { font, padding, margin, border, borderRadius, color, backgroundColor } = getComputedStyle(node), { width, height } = node.getBoundingClientRect();
      return { font, padding, margin, border, borderRadius, color, backgroundColor, width, height };
    }));
  }
  expect(looks[1]).toEqual(looks[0]);
  await button("Cancel").click();
  await expect(sample).toBeVisible();
  expect(await sample.evaluate(node => node.getBoundingClientRect().top + scrollY) - before, "the button is back in its place").toBeLessThanOrEqual(1);
});

for (const [width, height] of [[1280, 800], [390, 844], [320, 568]]) {
  test(`@reframe-video ${width < 760 ? "@mobile" : "@desktop"} the progress row moves evenly, says how long is left and keeps Cancel still at ${width} x ${height}`, async ({ page }) => {
    // Every 10 ms counts as 150, so ten seconds of work look like the minutes a long video takes.
    const FAST = 15;
    await page.setViewportSize({ width, height });
    await replaceWorker(page, steadyWorker({ load: 1200, look: 8, score: 350 }));
    await rememberSample(page);
    const { panel, button } = await openSample(page);
    await page.evaluate(({ fast }) => {
      const now = performance.now.bind(performance), start = now(), panel = document.querySelector('main[data-panel="reframe-video"]');
      performance.now = () => start + (now() - start) * fast;
      const cancel = [...panel.querySelectorAll("button")].find(node => node.textContent.trim() === "Cancel"), seen = window.progressSeen = [];
      const look = () => {
        const meter = panel.querySelector(".td-meter");
        if (meter && cancel.checkVisibility()) {
          const { top, left, right, bottom } = cancel.getBoundingClientRect(), [label, amount, track] = meter.children;
          seen.push({
            at: performance.now() / 1000, top, left, right, bottom, work: meter.classList.contains("work-progress"), label: label.textContent, amount: amount.textContent,
            bar: Number(/scaleX\((.+)\)/.exec(track.firstElementChild.style.transform)?.[1] ?? NaN), cut: Math.max(meter.scrollWidth - meter.clientWidth, meter.scrollHeight - meter.clientHeight),
            wide: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          });
        }
        window.progressTimer = requestAnimationFrame(look);
      };
      look();
    }, { fast: FAST });
    await chooseLong(page, panel, { known: false });
    await expect(panel.getByRole("progressbar")).toBeVisible();
    await expect(panel.locator(".td-meter")).toContainText(/min left/, { timeout: 60_000 });
    await expectFooterModels(page);
    await expect(button("Cancel")).toBeInViewport({ ratio: 0.99 });
    await test.info().attach(`progress-${width}.png`, { contentType: "image/png", body: await page.screenshot({ animations: "disabled" }) });
    await reframeReady(panel, 120_000);
    const seen = await page.evaluate(() => { cancelAnimationFrame(window.progressTimer); return window.progressSeen; });

    // One line for each change of words, for the report.
    const lines = seen.filter((row, i) => row.label !== seen[i - 1]?.label), end = seen.at(-1).at;
    const story = lines.map(({ at, label, bar }) => `${label} (${Number.isNaN(bar) ? "open" : Math.round(100 * bar) + "%"}, ${Math.round(end - at)} s before the end)`);
    await test.info().attach("progress.json", { contentType: "application/json", body: JSON.stringify({ story, seen }) });
    console.log(`[reframe-video] ${width} px: ${story.join(" > ")}`);
    const labels = lines.map(row => row.label);
    expect(labels).toContain("Downloading model");
    expect(labels.some(label => /^Finding scenes and people, about \d+ min left$/.test(label)), story.join("\n")).toBe(true);
    expect(labels.some(label => /^Checking who is speaking, (?:about \d+|under 1) min left$/.test(label)), story.join("\n")).toBe(true);
    // Words that change too often are noise, above all in a screen reader.
    expect(lines.length, story.join("\n")).toBeLessThanOrEqual(16);

    // Cancel stays where it first appeared: through the download, both passes and every length of
    // words.
    for (const side of ["top", "bottom", "left", "right"]) {
      const places = seen.map(row => row[side]);
      expect(Math.max(...places) - Math.min(...places), `Cancel's ${side} edge moved: ${JSON.stringify([...new Set(places)])}`).toBeLessThanOrEqual(0.5);
    }
    expect(Math.max(...seen.map(row => row.cut)), "words cut off").toBeLessThanOrEqual(0);
    expect(Math.max(...seen.map(row => row.wide)), "the page scrolls sideways").toBeLessThanOrEqual(0);

    // The bar of the work itself never goes back and never leaps.
    const bars = seen.filter(row => row.work && !Number.isNaN(row.bar)).map(row => row.bar), steps = bars.slice(1).map((bar, i) => bar - bars[i]);
    expect(Math.min(...steps), "the bar went back").toBeGreaterThanOrEqual(0);
    expect(Math.max(...steps.slice(0, -1)), "the bar leapt").toBeLessThan(0.08);
    expect(bars.at(-1), "the bar was full when the result came").toBeGreaterThan(0.95);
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
  await replaceWorker(page, SILENT);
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
  // Wait for a real encoder flush. Cancelling earlier can hide a retry
  // that won't start until the cancelled encoder finishes.
  await page.addInitScript(() => {
    const flush = VideoEncoder.prototype.flush;
    window.heldSaves = [];
    VideoEncoder.prototype.flush = async function () {
      if (window.holdSave) await new Promise(done => window.heldSaves.push(done));
      return flush.call(this);
    };
  });
  const { panel, button } = await openSample(page);
  await chooseRight(panel);
  await page.evaluate(() => { window.holdSave = true; });
  await button("Save video").click();
  await expect(panel.locator(".readout")).toContainText("Saving your video");
  await page.waitForFunction(() => window.heldSaves.length === 1, null, { timeout: 60_000 });
  await button("Cancel").click();
  await expect(button("Cancel")).toBeHidden();
  await expect(button("Undo")).toBeEnabled();
  await expect(panel.locator(".rf-note")).toHaveText("Stopped. Your framing is still here.");
  await expect(panel.locator(".activity"), "said once, not twice").toBeHidden();
  await button("Save video").click();
  await expect(panel.locator(".readout")).toContainText("Saving your video");
  await page.waitForFunction(() => window.heldSaves.length === 2, null, { timeout: 60_000 });
  await expect(button("Cancel")).toBeVisible();
  // Save pressed in the same moment as Cancel, before the first save has wound down.
  const pending = page.waitForEvent("download", { timeout: 60_000 });
  await panel.evaluate(node => {
    const press = name => [...node.querySelectorAll("button")].find(one => one.textContent.trim() === name).click();
    press("Cancel");
    window.holdSave = false;
    press("Save video");
    for (const release of window.heldSaves.splice(0)) release();
  });
  const file = await pending;
  expect(file.suggestedFilename().toLowerCase()).toMatch(VERTICAL_NAME);
  checkReframed(await savedVideo(page, readFileSync(await file.path()), [1, 6.9]), ["right", "left"]);
});

test("@reframe-video Start over and a new video ask before losing an edit", async ({ page }) => {
  await replaceWorker(page, SILENT);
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
  const name = panel.locator(".filename"), output = panel.locator(".output"), sampleName = await name.textContent();
  await dialog.getByRole("button", { name: "Discard edits" }).click();
  // The edited video waits, out of reach, until the new one is ready.
  await expect(panel.getByRole("progressbar")).toBeVisible();
  await expect(name).not.toHaveText(sampleName);
  await expect(output).toHaveJSProperty("inert", true);
  await expect(button("Start over")).toBeDisabled();
  // So Cancel gives it back whole: its name, the edit and Undo. It can still be lost, so the tool asks again.
  await button("Cancel").click();
  await expect(panel.getByRole("progressbar")).toBeHidden();
  await expect(output).toHaveJSProperty("inert", false);
  await expect(name).toHaveText(sampleName);
  await expect(button("Undo")).toBeEnabled();
  await expect.poll(async () => who(await canvasLook(stage)), { message: "the edit survived Cancel" }).toBe("right");
  await button("Start over").click();
  await expect(dialog).toContainText("Start over and lose your edits?");
  await dialog.getByRole("button", { name: "Keep editing" }).click();
  await expect(page.locator("dialog.host-save")).toHaveCount(0);

  // It still saves, with the edit in the file. A saved edit is safe, so Start over asks nothing.
  const bytes = await download(page, button("Save video"), VERTICAL_NAME);
  checkReframed(await savedVideo(page, bytes, [1]), ["right"]);
  await expect(panel.locator(".rf-note")).toContainText("long.");
  await button("Start over").click();
  await expect(dialog).toHaveCount(0);
  await expect(button("Try a sample")).toBeVisible();
});
