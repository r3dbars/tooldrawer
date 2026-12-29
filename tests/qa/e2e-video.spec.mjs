import { test, expect, download } from "./fixture.mjs";
import reference from "../../scripts/bench/references/add-captions.json" with { type: "json" };
import { intercepted } from "./capture-metrics.mjs";
import { checkEdited, cleanUp, savedLength, videoStats, EDIT_VIDEO_READY, EDIT_VIDEO_SAVE, SAVED_NAME } from "./helpers/video.mjs";
import { judgeWeb, pickTools, settledWeb } from "../../scripts/qa/telemetry-coverage.mjs";

// Both video tools on the website, from their samples to the saved files, with the basic
// diagnostics the run sends. The same job in a chat card is in directory-acceptance.spec.mjs.
// Typing, selecting and other edits are in edit-video.spec.mjs.

// From the sample's script and file name. None of them may appear in a report.
const LEAKS = ["friday", "tuesday", "two more days", "sample video", "sample-video", ".mp4", ".webm", "blob:"];

async function captureVideoReports(page) {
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

async function checkVideoReports({ events, bodies }, id, privateWords = [], prepared = false) {
  // The analysis and the save each report a start and an ending, and nothing says what was said.
  await expect.poll(() => settledWeb(events, id), { timeout: 30_000 }).toBe(true);
  await expect.poll(() => events.filter(e => e.event === "export").map(e => e.action)).toEqual(["requested", "browser_started"]);
  const tool = pickTools(id)[0];
  if (prepared) expect(events.filter(e => e.event === "model_load")).toEqual([]);
  const { gaps, detail } = judgeWeb(prepared ? { ...tool, noModel: true } : tool, events);
  expect(gaps, JSON.stringify(detail)).toEqual([]);
  // The judge accepts any fixed model label. "other" would hide which model failed or ran slowly.
  expect(events.filter(e => e.event === "model_load" && (e.model_id ?? "other") === "other").map(e => e.action), "unnamed model").toEqual([]);
  expect(events.filter(e => e.basic !== true)).toEqual([]);
  expect(events.filter(e => e.event === "run_finished" && e.tool === id).map(e => e.action)).toEqual(["step_complete", "step_complete"]);
  const sent = bodies.join("\n").toLowerCase();
  for (const word of [...LEAKS, ...privateWords]) expect(sent, "report contains " + word).not.toContain(word);
}

test("@e2e @edit-video website: the sample loses its ums and long pause and saves a real video", { tag: "@required" }, async ({ page }) => {
  test.setTimeout(EDIT_VIDEO_READY + EDIT_VIDEO_SAVE + 120_000);
  const reports = await captureVideoReports(page);
  const requests = [];
  await page.context().route(/edit-video-runtime\/worker\.js|huggingface\.co|pythonhosted\.org|models\.tooldrawer\.app/, route => {
    requests.push(new URL(route.request().url()).hostname);
    return route.abort();
  });
  await page.goto("/edit-video");
  const panel = page.locator('main[data-panel="edit-video"]');
  const button = name => panel.getByRole("button", { name, exact: true });
  await expect(button("Choose a video")).toBeVisible();
  await button("Try a sample").click();
  await expect(panel.locator(".ev-text")).toContainText(/friday/i, { timeout: EDIT_VIDEO_READY });
  await expect(panel.locator(".ev-text")).toContainText(/tuesday/i);
  await expect(button("Cancel")).toBeHidden();
  await expect(panel.locator(".ev-note")).toHaveText("Found 2 fillers and 1 long pause.");
  // The bars in the moving example should rise with the first "um" and
  // settle to small dots during the pause, even before any edits.
  const [speaking, quiet] = await panel.locator(".ev-stage video").first().evaluate(async source => {
    const video = document.createElement("video");
    const g = new OffscreenCanvas(160, 80).getContext("2d");
    const wait = (event, start) => new Promise((resolve, reject) => {
      video["on" + event] = resolve;
      video.onerror = () => reject(video.error);
      start();
    });
    const white = async time => {
      await wait("seeked", () => { video.currentTime = time; });
      g.drawImage(video, 598, 70, 160, 80, 0, 0, 160, 80);
      const p = g.getImageData(0, 0, 160, 80).data;
      let n = 0;
      for (let i = 0; i < p.length; i += 4) if (p[i] > 220 && p[i+1] > 220 && p[i+2] > 220) n++;
      return n;
    };
    try {
      await wait("loadedmetadata", () => { video.src = source.src; });
      return [await white(3.9), await white(7.1)];
    } finally {
      video.removeAttribute("src");
      video.load();
    }
  });
  expect(quiet).toBeGreaterThan(300);
  expect(speaking).toBeGreaterThan(quiet * 2);
  const original = await cleanUp(panel);
  await expect(panel.locator(".ev-text .cut")).toHaveCount(3);
  const bytes = await download(page, button("Save video"), SAVED_NAME);
  const shown = await savedLength(panel);
  checkEdited(await videoStats(page, bytes), { original, shown });

  await checkVideoReports(reports, "edit-video", [], true);
  expect(requests).toEqual([]);
  const runs = reports.events.filter(e => e.event === "run_started" && e.tool === "edit-video");
  expect(runs.map(e => e.action)).toEqual(["sample", "step"]);
  expect(reports.events.filter(e => e.event === "run_finished" && e.tool === "edit-video").map(e => e.run))
    .toEqual(runs.map(e => e.run));
});

test("@e2e @add-captions website corrects and burns sample captions without loading a model", { tag: "@required" }, async ({ page }) => {
  test.setTimeout(EDIT_VIDEO_SAVE + 60_000);
  const reports = await captureVideoReports(page);
  const speech = [];
  await page.context().route(/huggingface\.co|models\.tooldrawer\.app|edit-video-runtime\/worker\.js/, route => {
    speech.push(route.request().url());
    return route.abort();
  });
  await page.goto("/add-captions");
  await expect(page.locator(".model-note")).toContainText("MB download");
  await page.waitForLoadState("networkidle");
  expect(speech).toEqual([]);
  const panel = page.locator('main[data-panel="add-captions"]');
  const button = name => panel.getByRole("button", { name, exact: true });
  await button("Try a sample").click();
  await expect(button("One word")).toHaveAttribute("aria-pressed", "true");
  await button("Play").click();
  await expect.poll(() => panel.locator("video").evaluate(v => v.currentTime)).toBeGreaterThan(0.6);
  await button("Pause").click();
  for (const name of ["Karaoke", "Stack", "Editorial", "Classic", "One word", "Highlight"]) {
    await button(name).click();
    await expect(button(name)).toHaveAttribute("aria-pressed", "true");
  }
  await button("Mint").click();
  await button("Edit text").click();
  const fields = panel.locator(".cc-transcript textarea");
  await expect(fields.first()).toBeVisible();
  const transcript = await fields.evaluateAll(items => items.map(x => x.value).join(" "));
  expect(transcript).toBe("We started this podcast in a closet. Now we have a studio.");
  // Check every word against the benchmark clock, including both short articles.
  const seeks = await fields.evaluateAll(items => items.flatMap(field =>
    [...field.value.matchAll(/\S+/g)].map(({ index }) => {
      field.setSelectionRange(index, index);
      field.click();
      return field.closest(".cc").querySelector("video").currentTime;
    })));
  expect(seeks).toHaveLength(reference.words.length);
  reference.words.forEach(([word, start, end], i) => {
    expect(seeks[i], word).toBeGreaterThanOrEqual(start);
    expect(seeks[i], word).toBeLessThan(end);
  });
  const first = fields.first();
  const original = await first.inputValue(), corrected = original.replace(/podcast/i, "show");
  expect(corrected).toContain("show");
  await first.fill(corrected);
  await button("Undo").click();
  await expect(first).toHaveValue(original);
  await button("Redo").click();
  await expect(first).toHaveValue(corrected);
  await first.press("Home");
  await button("Play").click();
  await expect.poll(() => panel.locator("video").evaluate(v => v.ended)).toBe(true);
  const bytes = await download(page, button("Save video"), /-captioned\.(mp4|webm)$/);
  const stats = await videoStats(page, bytes);
  expect([stats.width, stats.height]).toEqual([540, 960]);
  expect(stats.duration).toBeCloseTo(4.58, 0);
  expect(stats.speech).toBeGreaterThan(2);
  // Compare the colored word with the silence between sentences. The
  // original picture has no mint block in this part of the image.
  const pixels = await page.evaluate(async data => {
    const video = document.createElement("video");
    video.src = URL.createObjectURL(new Blob([Uint8Array.from(atob(data), c => c.charCodeAt(0))]));
    const g = new OffscreenCanvas(540, 960).getContext("2d");
    const count = async time => {
      await new Promise(resolve => { video.onseeked = resolve; video.currentTime = time; });
      g.drawImage(video, 0, 0);
      const p = g.getImageData(0, 540, 540, 300).data;
      let n = 0;
      for (let i = 0; i < p.length; i += 4) if (p[i] < 170 && p[i+1] > 228 && p[i+2] < 215) n++;
      return n;
    };
    const counts = [await count(1.12), await count(2.75), await count(3.85), await count(0.36), await count(0.65)];
    URL.revokeObjectURL(video.src);
    return counts;
  }, bytes.toString("base64"));
  expect(pixels[0]).toBeGreaterThan(500);
  expect(pixels[1]).toBeLessThan(100);
  expect(pixels[2]).toBeGreaterThan(500);
  // The source picture stays still for a second. The highlight must move
  // from the short "WE" to the longer "STARTED" within that same picture.
  expect(pixels[3]).toBeGreaterThan(500);
  expect(pixels[4]).toBeGreaterThan(pixels[3] * 1.5);
  expect(speech).toEqual([]);
  await checkVideoReports(reports, "add-captions", ["podcast", "closet", "studio", "started this", "this show"], true);
});
