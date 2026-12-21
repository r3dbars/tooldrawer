import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { test, expect } from "./fixture.mjs";
import { HOSTED_MCP_URL, CLAUDE_CONNECTORS_URL, CHATGPT_PLUGINS_URL, AGENT_COMMANDS, FILE_PRIVACY, SETUP } from "../../src/connectors.js";

test.use({ reducedMotion: "reduce" });

// These checks exercise the actual panels and setup controls. Model downloads are refused,
// so a panel that starts on its sample stops at the download instead of running inference.
test.beforeEach(async ({ page }) => {
  await page.route(/https:\/\/(models\.tooldrawer\.app|huggingface\.co)\//, route => route.abort());
});

const TITLE = "Free AI tools for audio and images.";
const LEDE = "Your files stay on your device. No account needed.";
// The story's own record of what happened when (public/in-chat/page.js, window.tdStory).
const story = page => page.evaluate(() => window.tdStory.state());
const events = page => page.evaluate(() => window.tdStory.log.events);
const moment = (page, tool) => page.locator('#thread .moment[data-tool="' + tool + '"]');
const panelOf = (page, tool) => moment(page, tool).frameLocator("iframe").locator('main[data-panel="' + tool + '"]');
// A repeat visit in the same tab: the opening does not play, so the page is the hero at once.
const skipOpening = page => page.addInitScript(() => { try { sessionStorage.setItem("td:opening", "1"); } catch {} });
// Wheel down a step at a time until `done()` holds.
async function wheelUntil(page, done, step = 200) {
  await page.mouse.move(180, 600);
  await expect.poll(async () => {
    if (await done()) return true;
    await page.mouse.wheel(0, step);
    return false;
  }, { timeout: 30_000, intervals: [150] }).toBe(true);
}
// The most iframes the chat ever held at once.
const countFrames = page => page.addInitScript(() => {
  window.maxFrames = 0;
  addEventListener("DOMContentLoaded", () => {
    const thread = document.getElementById("thread");
    if (!thread) return;
    new MutationObserver(() => {
      window.maxFrames = Math.max(window.maxFrames, thread.querySelectorAll("iframe").length);
    }).observe(thread, { childList: true, subtree: true });
  });
});
// The story's playhead is the page scroll. Move the page to story position `to` (px from where
// the window pins) at `speed` px/s, one frame at a time as a trackpad does, then wait until
// the story has caught up and nothing is still moving.
async function scrub(page, to, speed = 1500) {
  await page.evaluate(({ to, speed }) => new Promise(done => {
    const target = Math.round(scrollY - window.tdStory.state().pos + to);
    let last = performance.now();
    const step = t => {
      const d = target - scrollY, px = Math.max(1, speed * Math.min(50, t - last) / 1000);
      last = t;
      if (Math.abs(d) <= px) { scrollTo({ top: target, behavior: "instant" }); done(); return; }
      scrollTo({ top: scrollY + Math.sign(d) * px, behavior: "instant" });
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }), { to, speed });
  await expect.poll(async () => (await story(page)).settled, { intervals: [30] }).toBe(true);
}
// Where moment k's chapter is at fraction f, and where one of its beats starts or ends.
const at = (s, k, f) => s.moments[k].c + s.moments[k].len * f;
const beat = (s, k, name, end = 0) => at(s, k, s.moments[k].beats[name][end]);
// Everything the visitor sees of the story (tdStory.frame). Compared field by field: opacities
// and other 0-1 values within 0.02, scale() within 0.005, positions and sizes within 1.5 px.
const frameNow = page => page.evaluate(() => window.tdStory.frame());
const FRACTION = new Set(["head", "line", "fin", "in", "iframe", "t", "frac"]);
function frameDiffs(a, b, path = "", out = []) {
  const keys = path.split("."), key = keys.at(-1), parent = keys.at(-2);
  if (typeof a === "number" && typeof b === "number") {
    const tolerance = FRACTION.has(key) || (key === "0" && parent === "you") || (key === "1" && /^(card|fly|ring)$/.test(parent)) ? 0.02 : 1.5;
    if (!(Math.abs(a - b) <= tolerance)) out.push(`${path}: ${a} then ${b}`);
    return out;
  }
  if (typeof a === "string" && typeof b === "string" && /translate|scale|rotate/.test(a)) {
    const parts = s => [...s.matchAll(/(translate|scale|rotate)\(([^)]*)\)/g)].flatMap(([, f, args]) => args.split(",").map(v => [f, parseFloat(v)]));
    const na = parts(a), nb = parts(b);
    if (na.length !== nb.length || na.some(([f, v], i) => nb[i][0] !== f || !(Math.abs(v - nb[i][1]) <= (f === "scale" ? 0.005 : 1.5)))) out.push(`${path}: ${a} then ${b}`);
    return out;
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) frameDiffs(a[k], b[k], path + "." + k, out);
    return out;
  }
  if (JSON.stringify(a) !== JSON.stringify(b)) out.push(`${path}: ${JSON.stringify(a)} then ${JSON.stringify(b)}`);
  return out;
}
function sameFrame(a, b, where, skip = () => false) {
  expect(frameDiffs(a, b).filter(d => !skip(d)), where).toEqual([]);
}
// The page with motion and no opening, at a size.
async function motionPage(page, width = 1440, height = 900) {
  await page.setViewportSize({ width, height });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await skipOpening(page);
  await page.goto("/?demo=1");
  await page.waitForFunction(() => window.tdStory);
  return story(page);
}

test("@site @desktop In Chat places the chat window and an editable speech example beside the introduction", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?demo=1");
  const title = page.getByRole("heading", { level: 1 });
  await expect(title).toHaveAccessibleName(TITLE);
  await expect(page.locator(".lede-copy")).toHaveText(LEDE);
  await expect(page.locator(".lede")).not.toContainText("No ToolDrawer account needed");
  await expect(page.locator('meta[name="description"]')).toHaveAttribute("content", TITLE + " " + LEDE);
  await expect(page.locator(".lede a[href='/tools']")).toHaveCount(0);
  await expect(page.locator('a[href="#add"]')).toHaveCount(1);
  // A tool to start right away, on the first screen.
  const start = page.getByRole("navigation", { name: "Start with one" });
  await expect(start.getByRole("link")).toHaveCount(6);
  await expect(start.getByRole("link", { name: "Background Remover" })).toBeInViewport();
  const chat = page.locator("#chat");
  await expect(chat).toBeInViewport();
  const heading = await title.boundingBox();
  expect((await chat.boundingBox()).x).toBeGreaterThanOrEqual(heading.x + heading.width);
  // The window is a chat: a composer at its bottom, and the rail of moments beside it. Until
  // the first scroll it is an empty new chat that invites one.
  await expect(page.locator("#composer")).toBeInViewport();
  await expect(page.locator("#rail .stop")).toHaveCount(6);
  await expect(page.locator("#pips")).toBeHidden();
  await expect(page.locator(".cue")).toBeVisible();
  await expect(page.locator("#thread .moment.on")).toHaveCount(0);
  // Scrolling brings the first moment, with reduced motion each part whole, as the real panel.
  const voice = moment(page, "voice");
  await wheelUntil(page, () => voice.locator(".frame.live").count());
  await expect(voice.locator(".bubble")).toHaveText("Can you read my script aloud?");
  await expect(voice.locator(".you .file")).toContainText("script.txt");
  const panel = voice.frameLocator("iframe");
  await expect(panel.locator("#v-playBtn")).toBeEnabled();
  await expect(panel.locator("#v-reader")).toHaveText(/^A tiny radio/);
  const script = "My synthetic script for the green train.";
  await panel.locator("#v-reader").click();
  await panel.locator("#v-editor").fill(script);
  await expect(panel.locator("#v-editor")).toHaveValue(script);
});

test("@site @desktop Save in a panel downloads the real file after the panel's own consent", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?demo=1#m-voice");
  await expect(moment(page, "voice").locator(".frame.live")).toBeVisible();
  const panel = moment(page, "voice").frameLocator("iframe");
  await panel.locator("#v-wavBtn").click();
  const download = page.waitForEvent("download");
  await panel.getByRole("button", { name: /save via chat app/i }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/\.wav$/);
  const bytes = await readFile(await file.path());
  expect(bytes.subarray(0, 4).toString()).toBe("RIFF");
  expect(bytes.subarray(8, 12).toString()).toBe("WAVE");
  expect(bytes.length).toBeGreaterThan(50_000);
  // The chat line says what was saved, and keeps saying it.
  await expect(moment(page, "voice").locator(".status")).toContainText("Saved " + file.suggestedFilename());
  await page.waitForTimeout(1500);
  await expect(moment(page, "voice").locator(".status")).toContainText("Saved " + file.suggestedFilename());
});

test("@site @desktop dropping a file on the composer opens its contents in the chat", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?demo=1#m-voice");
  await expect(moment(page, "voice").locator(".frame.live")).toBeVisible();
  const script = "The first train leaves at sunrise.";
  await page.locator("#composer").evaluate((el, text) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([text], "train.txt", { type: "text/plain" }));
    for (const type of ["dragover", "drop"]) {
      el.dispatchEvent(new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true }));
    }
  }, script);
  // The visitor's own file is their own action: it opens its tool after the story, in view.
  const mine = page.locator('#thread .moment.opened[data-tool="voice"]');
  await expect(mine.locator(".you .file")).toContainText("train.txt");
  await expect(mine.frameLocator("iframe").locator("#v-reader")).toHaveText(script);
  await expect(mine.locator(".frame")).toBeInViewport();
  // The story's own moment keeps its own file and text.
  await expect(moment(page, "voice").first().locator(".you .file")).toContainText("script.txt");
  await expect(page.locator("#dropNote")).toBeEmpty();
});

test("@site @mobile reduced motion keeps chat examples and setup usable on a narrow phone", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto("/?demo=1");
  const chat = page.locator("#chat");
  const title = page.getByRole("heading", { level: 1 });
  await expect(title).toHaveAccessibleName(TITLE);
  // The lede comes first; the chat window follows it.
  const lede = await page.locator(".lede-copy").boundingBox();
  expect((await chat.boundingBox()).y).toBeGreaterThanOrEqual(lede.y + lede.height);
  for (const tool of ["voice", "transcribe"]) {
    const el = moment(page, tool);
    // Scroll the page, never the window: each part of a moment appears whole, at its place in the chapter.
    await wheelUntil(page, () => el.locator(".frame.live").count());
    await expect(el).toHaveClass(/\bon\b/);
    const frame = el.locator("iframe");
    await expect(frame).toHaveCSS("opacity", "1");
    await expect(frame.contentFrame().locator('main[data-panel="' + tool + '"]')).toBeVisible();
    await expect(el.locator("canvas.poof")).toHaveCount(0);
    const box = await frame.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(361);
  }
  await expect(page.locator(".dragcard")).toBeHidden();
  await page.locator("header.top").getByRole("link", { name: "Add to your AI" }).click();
  await expect(page.locator("#add")).toBeInViewport();
  await expect(page.getByRole("link", { name: "Add to ChatGPT", exact: true })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(361);
});

test("@site @desktop with reduced motion each beat appears whole at its own place in the scroll", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await skipOpening(page);
  await page.goto("/?demo=1");
  const s = await story(page);
  const prompt = "What did they say?";
  // Inside the typing beat the question is either not there yet or all there; never part of it.
  for (const f of [0.05, 0.35, 0.65, 0.95]) {
    await scrub(page, beat(s, 1, "type") + (beat(s, 1, "type", 1) - beat(s, 1, "type")) * f, 4000);
    expect(await page.locator("#cTxt").textContent()).toBe(prompt);
    await expect(page.locator(".dragcard")).toBeHidden();
  }
  // The panel appears with no outline drawing, at the same place in the scroll as with motion.
  await scrub(page, beat(s, 1, "form") + 4, 4000);
  await expect(moment(page, "transcribe").locator(".frame")).toHaveClass(/\bformed\b/);
  await expect(moment(page, "transcribe").locator("canvas.poof")).toHaveCount(0);
  await scrub(page, beat(s, 1, "form") - 4, 4000);
  await expect(moment(page, "transcribe").locator(".frame")).not.toHaveClass(/\bformed\b/);
});

test("@site @motion nothing plays before the first scroll, and a notch starts the file on its way in", async ({ page }) => {
  await motionPage(page);
  await expect(page.locator("html")).not.toHaveAttribute("data-opening", "play");
  await expect(page.locator("#chat")).toBeInViewport();
  await expect(page.locator(".winbar .title")).toHaveText("New chat");
  await expect(page.locator("#composer")).toBeInViewport();
  await expect(page.locator(".cue")).toBeVisible();
  // The first panel loads quietly; nothing has been said in the chat yet.
  await expect.poll(async () => (await events(page)).some(e => e.type === "ready" && e.tool === "voice")).toBe(true);
  expect(await page.evaluate(() => window.tdStory.log.intent)).toBeNull();
  await expect(page.locator("#thread .moment.on")).toHaveCount(0);
  await expect(page.locator("#chat")).not.toHaveClass(/\bstarted\b/);
  await expect(page.locator("#composer")).not.toHaveClass(/has-file/);

  // One wheel notch carries the file part of the way in, and there it stops.
  await page.mouse.move(1000, 500);
  await page.mouse.wheel(0, 100);
  await expect.poll(() => page.evaluate(() => window.tdStory.log.intent?.why)).toBe("wheel");
  await expect.poll(async () => (await story(page)).settled).toBe(true);
  await expect(page.locator("#chat")).toHaveClass(/\bstarted\b/);
  await expect(page.locator(".dragcard")).toBeVisible();
  await expect(page.locator(".dragcard")).toContainText("script.txt");
  const card = await page.locator(".dragcard").boundingBox();
  await page.waitForTimeout(500);
  expect(await page.locator(".dragcard").boundingBox()).toEqual(card);
  let log = await events(page);
  expect(log.some(e => e.type === "drag-start" && e.k === 0)).toBe(true);
  expect(log.some(e => e.type === "drag-end")).toBe(false);

  // Scrolling on plays the rest of the moment, in order; the question is typed within the first screen.
  const s = await story(page);
  await scrub(page, at(s, 0, 0.98), 600);
  log = await events(page);
  const t = type => log.find(e => e.type === type && (e.k === 0 || e.k === undefined))?.t;
  const order = ["intent", "drag-start", "drag-end", "type-start", "type-end", "send", "poof", "reveal", "settle"];
  for (const [a, b] of order.slice(1).map((type, i) => [order[i], type])) expect(t(b), a + " before " + b).toBeGreaterThanOrEqual(t(a));
  expect(beat(s, 0, "type", 1)).toBeLessThan(s.vh);
  const voice = moment(page, "voice");
  await expect(voice.locator(".you .bubble")).toHaveText("Can you read my script aloud?");
  await expect(voice.locator(".frame.live")).toBeVisible();
  await expect(voice.frameLocator("iframe").locator("#v-playBtn")).toBeEnabled();
  await expect(page.locator("#thread .moment.on")).toHaveCount(1);
});

test("@site @motion with no scroll nothing starts by itself", async ({ page }) => {
  // A fake clock runs seven seconds of the page's timers and frames at once.
  await page.clock.install();
  await motionPage(page);
  await page.clock.runFor(7000);
  expect(await page.evaluate(() => window.tdStory.log.intent)).toBeNull();
  await expect(page.locator("#thread .moment.on")).toHaveCount(0);
  await expect(page.locator(".cue")).toBeVisible();
  await expect(page.locator(".dragcard")).toBeHidden();
  expect((await events(page)).some(e => e.type === "start")).toBe(false);
});

// (a) The frame is a function of the scroll position: going down to a place and coming back up
// to it shows the same frame. First through chapter 0 and chapter 1 up to its handoff, before
// any panel has done real work; then, once one pass has given every panel its file, at the
// handoff, the pan of a tall panel and the drawer, in every chapter. The rail's gold line is
// left out here (its pips glide for half a second after a dot is reached; its own test covers it).
async function downAndBack(page, s, points, { ahead = 0.6, limit = () => Infinity, skip = () => false } = {}) {
  for (const [k, name, f] of points) {
    const p = beat(s, k, name) + (beat(s, k, name, 1) - beat(s, k, name)) * f;
    const where = `chapter ${k}, ${name} at ${f}`;
    await scrub(page, p, 1200);
    const down = await frameNow(page);
    await scrub(page, Math.min(p + ahead * s.vh, limit(k)), 1200);
    await scrub(page, p, 1200);
    sameFrame(down, await frameNow(page), where, d => d.startsWith(".rail.fill") || skip(k, name, d));
    expect(down.view, where).toBeGreaterThan(-1000);
  }
}
// Until two looks at the frame 300 ms apart are the same.
async function steady(page) {
  let last;
  await expect.poll(async () => {
    const now = JSON.stringify(await frameNow(page)), same = now === last;
    last = now;
    return same;
  }, { message: "frame still moving", timeout: 20_000, intervals: [300] }).toBe(true);
}
// One slow pass to the end, waiting at each panel until it has its file and has settled.
async function passToEnd(page, s) {
  for (let k = 0; k < 6; k++) {
    await scrub(page, at(s, k, 0.97), 1500);
    if (s.moments[k].beats.give != null) await expect.poll(async () => (await story(page)).moments[k].gave, { timeout: 20_000 }).toBe(true);
    await steady(page);
  }
}
const askCycle = (k, name, d) => k === 5 && /^\.composer\.(text|ready)/.test(d);
test("@site @motion the same scroll shows the same frame, going down or coming back up", async ({ page }) => {
  test.setTimeout(300_000);
  const s = await motionPage(page);
  await downAndBack(page, s, [[0, "drag", 0.5], [0, "tray", 0.5], [0, "type", 0.4], [0, "send", 0.5], [0, "ai", 0.5], [0, "call", 0.5], [0, "form", 0.3], [0, "form", 0.9], [0, "rest", 0.5],
    [1, "drag", 0.6], [1, "type", 0.7], [1, "send", 0.2], [1, "send", 0.8], [1, "ai", 0.6], [1, "call", 0.5]], { limit: () => beat(s, 1, "form") - 2 });
  await passToEnd(page, s);
  await downAndBack(page, s, [[1, "form", 0.6], [1, "hand", 0.3], [1, "hand", 0.8], [1, "pan", 0.5], [2, "send", 0.5], [2, "form", 0.5], [2, "hand", 0.5], [2, "rest", 0.5],
    [3, "type", 0.5], [3, "form", 0.7], [3, "hand", 0.4], [3, "hand", 0.9], [3, "pan", 0.5], [4, "call", 0.5], [4, "hand", 0.6], [4, "pan", 0.3], [5, "send", 0.5], [5, "form", 0.5], [5, "rest", 0.3]], { skip: askCycle });
});

test("@site @mobile @motion on a phone the same scroll shows the same frame, going down or coming back up", async ({ page }) => {
  test.setTimeout(300_000);
  const s = await motionPage(page, 390, 844);
  // Moves stay inside the chapter, so a phone's smaller panel budget parks nothing in between.
  const inside = k => s.moments[k].c + s.moments[k].len - 2;
  await downAndBack(page, s, [[0, "drag", 0.5], [0, "type", 0.5], [0, "send", 0.5], [0, "call", 0.5], [0, "form", 0.5], [0, "rest", 0.3],
    [1, "drag", 0.5], [1, "type", 0.6], [1, "send", 0.5], [1, "ai", 0.5]], { ahead: 0.3, limit: k => Math.min(inside(k), beat(s, 1, "form") - 2) });
  await passToEnd(page, s);
  await downAndBack(page, s, [[2, "form", 0.6], [2, "hand", 0.5], [2, "pan", 0.5], [3, "send", 0.5], [3, "form", 0.5], [3, "hand", 0.5], [3, "pan", 0.4], [3, "pan", 0.9]],
    { ahead: 0.3, limit: inside });
});

// (b) Speed follows the visitor: a slow scroll and fast ones end in the same frame, and the
// question types out as fast as the page is scrolled.
test("@site @motion scrolling faster plays faster and ends in the same frame", async ({ page, context }) => {
  const s = await motionPage(page);
  const to = at(s, 1, (s.moments[1].beats.send[0] + s.moments[1].beats.send[1]) / 2);
  await scrub(page, to, 300);
  const slow = await frameNow(page), slowLog = await events(page);
  const typing = log => log.find(e => e.type === "type-end" && e.k === 1).t - log.find(e => e.type === "type-start" && e.k === 1).t;
  const runs = [];
  for (const speed of [1500, 3000]) {
    const fast = await context.newPage();
    await motionPage(fast);
    await scrub(fast, to, speed);
    sameFrame(slow, await frameNow(fast), "slow and " + speed + " px/s", d => d.startsWith(".rail.fill"));
    runs.push(await events(fast));
    await fast.close();
  }
  // Five times the speed; the smoothing's short fixed lag brings it a little under five.
  const ratio = typing(slowLog) / typing(runs[0]);
  expect(ratio).toBeGreaterThan(3.5);
  expect(ratio).toBeLessThan(6);
  // Twice as fast again types faster again: there is no cap on the speed below a fling.
  expect(typing(runs[1])).toBeLessThan(typing(runs[0]) * 0.8);
  for (const log of [slowLog, ...runs]) expect(log.some(e => e.type === "snap")).toBe(false);
});

// (c) Scrolling back reverses the film; the panel's real work is one-way.
test("@site @motion scrolling up un-types the question and hides the panel, and down again shows the same panel", async ({ page }) => {
  await page.addInitScript(() => addEventListener("change", e => {
    const file = e.target?.matches?.("input[type=file]") && e.target.files?.[0];
    if (file) (window.top.handed ||= []).push(file.name);
  }, true));
  const s = await motionPage(page);
  const transcribe = moment(page, "transcribe");
  await scrub(page, at(s, 0, 0.9), 1500);
  await expect(moment(page, "voice").locator(".frame.live")).toBeVisible();
  await scrub(page, at(s, 1, 0.9), 800);
  await expect.poll(async () => (await events(page)).filter(e => e.type === "give" && e.k === 1).length, { timeout: 20_000 }).toBe(1);
  await expect.poll(() => page.evaluate(() => (window.handed || []).filter(n => n === "podcast.mp3").length)).toBe(1);
  await expect(transcribe.locator("iframe")).toHaveCSS("opacity", "1");
  await transcribe.locator("iframe").evaluate(el => { el.dataset.tag = "first"; });

  // Back up into the typing: the question is part typed, the message is back in the composer,
  // and the panel is hidden but kept.
  await scrub(page, beat(s, 1, "type") + (beat(s, 1, "type", 1) - beat(s, 1, "type")) * 0.5, 800);
  const typed = await page.locator("#cTxt").textContent();
  expect(typed.length).toBeGreaterThan(0);
  expect(typed.length).toBeLessThan("What did they say?".length);
  expect("What did they say?".startsWith(typed)).toBe(true);
  await expect(transcribe.locator(".you")).toHaveCSS("opacity", "0");
  await expect(transcribe.locator("iframe")).toHaveCSS("opacity", "0");
  await expect(transcribe.locator(".frame")).toHaveJSProperty("inert", true);
  await expect(transcribe.locator('iframe[data-tag="first"]')).toHaveCount(1);
  await expect(page.locator("#trayChip")).toContainText("podcast.mp3");

  // Down again: the same panel, with no second run.
  await scrub(page, at(s, 1, 0.9), 800);
  await expect(transcribe.locator('iframe[data-tag="first"]')).toHaveCSS("opacity", "1");
  await expect(transcribe.locator(".frame")).toHaveJSProperty("inert", false);
  await page.waitForTimeout(500);
  expect((await events(page)).filter(e => e.type === "give" && e.k === 1)).toHaveLength(1);
  expect(await page.evaluate(() => window.handed.filter(n => n === "podcast.mp3").length)).toBe(1);
});

test("@site @motion a hard fling completes the moments it passes and plays the one it lands in", async ({ page }) => {
  const s = await motionPage(page);
  await scrub(page, at(s, 0, 0.4), 1500);
  // A trackpad fling from the first chapter into the fourth, timed in the page: 15,000 px a
  // second whatever the frame rate, so a busy machine cannot slow it into separate notches.
  const target = at(s, 3, 0.5);
  await page.evaluate(to => new Promise(done => {
    const end = Math.round(scrollY - window.tdStory.state().pos + to);
    let last = performance.now();
    const step = t => {
      const d = end - scrollY;
      if (d <= 0) return done();
      scrollBy({ top: Math.min(d, 600, Math.max(1, 15000 * (t - last) / 1000)), behavior: "instant" });
      last = t;
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }), target);
  await expect.poll(async () => (await story(page)).settled, { timeout: 10_000 }).toBe(true);
  const log = await events(page);
  const start = k => log.find(e => e.type === "start" && e.k === k);
  const at3 = type => log.find(e => e.type === type && e.k === 3);
  expect(start(1).instant).toBe(true);
  expect(start(2).instant).toBe(true);
  expect(start(3).instant).toBe(false);
  expect(log.some(e => (e.type === "drag-start" || e.type === "type-start") && (e.k === 1 || e.k === 2))).toBe(false);
  // Cutout plays from its start: the file is carried in and the question types, fast but
  // readable, not in a frame or two.
  expect(at3("drag-start")).toBeTruthy();
  expect(at3("type-end").t - at3("type-start").t).toBeGreaterThanOrEqual(220);
  for (const tool of ["transcribe", "clean-audio"]) await expect(moment(page, tool).locator(".ex")).toHaveClass(/\bs4\b/);
  expect((await story(page)).shown).toBe(3);
});

// The rail as drawn: the story's P and frac, each pip's centre and the gold line's end (both
// from the top of the list of stops), and which stops are past, on and current.
const railNow = page => page.evaluate(() => {
  const { rail, pos, moments } = window.tdStory.state();
  const list = document.querySelector("#rail .stops"), top = list.getBoundingClientRect().top;
  const stops = [...list.querySelectorAll(".stop")];
  const line = getComputedStyle(list, "::after");
  return {
    ...rail, pos, moments: moments.slice(0, 6),
    pips: stops.map(li => { const r = li.querySelector(".pip").getBoundingClientRect(); return r.top + r.height / 2 - top; }),
    end: parseFloat(line.top) + parseFloat(getComputedStyle(list).getPropertyValue("--fill") || "0"),
    past: stops.map(li => li.classList.contains("past")),
    on: stops.map(li => li.classList.contains("on")),
    current: stops.map(li => li.querySelector(".st").getAttribute("aria-current")),
  };
});
// Where the gold line should end: between pip P and the next one, at frac; on the last stop, at its pip.
const fillEnd = ({ P, frac, pips }) => P + 1 < pips.length ? pips[P] + (pips[P + 1] - pips[P]) * frac : pips[P];
const scrollToY = (page, y) => page.evaluate(top => scrollTo({ top, behavior: "instant" }), Math.round(y));
const frames = (page, n = 2) => page.evaluate(n => new Promise(done => {
  const step = () => (n-- > 0 ? requestAnimationFrame(step) : done());
  step();
}), n);

test("@site @motion the rail's dots and gold line follow the scroll, down and back up", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await skipOpening(page);
  await page.goto("/?demo=1");
  // Before the story starts nothing is lit.
  let rail = await railNow(page);
  expect(rail.P).toBe(-1);
  expect(rail.end - rail.pips[0]).toBeLessThanOrEqual(0.5);
  expect(rail.on.concat(rail.past)).not.toContain(true);
  await page.mouse.move(1000, 500);
  await page.mouse.wheel(0, 100);
  await expect.poll(async () => (await railNow(page)).P).toBe(0);
  const { moments } = await railNow(page);
  for (const [k, f] of [[0, 0.5], [1, 0.3], [2, 0.8], [3, 0.15], [4, 0.6], [5, 0.5], [3, 0.7], [1, 0.9], [0, 0.2]]) {
    const at = moments[k].c + moments[k].len * f;
    await scrollToY(page, at);
    // Once the current stop's details have opened, which moves the pips below it,
    // and the pips have stopped moving.
    let pips;
    await expect.poll(async () => {
      const before = pips;
      rail = await railNow(page);
      pips = JSON.stringify(rail.pips);
      return pips === before && rail.P === k && rail.current[k] === "step" && Math.abs(rail.end - fillEnd(rail)) <= 3;
    }, { message: `chapter ${k} at ${f}`, intervals: [150] }).toBe(true);
    const where = `chapter ${k} at ${f}`;
    expect(rail.P, where).toBe(k);
    expect(rail.frac, where).toBeCloseTo(f, 2);
    expect(Math.abs(rail.end - fillEnd(rail)), where).toBeLessThanOrEqual(3);
    expect(rail.past, where).toEqual(rail.pips.map((_, i) => i < k));
    expect(rail.on, where).toEqual(rail.pips.map((_, i) => i === k));
    expect(rail.current[k], where).toBe("step");
    // The line has no lag: a frame after a scroll within the chapter it is already there.
    const g = f > 0.5 ? f - 0.25 : f + 0.25;
    await scrollToY(page, moments[k].c + moments[k].len * g);
    await frames(page);
    rail = await railNow(page);
    expect(rail.frac, where + " then " + g).toBeCloseTo(g, 2);
    expect(Math.abs(rail.end - fillEnd(rail)), where + " then " + g).toBeLessThanOrEqual(3);
  }
});

test("@site @desktop the story fits in twelve screens and links land where the panel is ready", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?demo=1");
  const { story: length, vh, moments } = await story(page);
  expect(length).toBeLessThanOrEqual(12 * vh);
  // Each chapter follows the last, its beats in order from 0 to 1.
  let c = 0;
  for (const m of moments.slice(0, 6)) {
    expect(Math.abs(m.c - c), m.tool).toBeLessThanOrEqual(1);
    const spans = Object.values(m.beats).filter(Array.isArray).sort((a, b) => a[0] - b[0]);
    expect(spans[0][0], m.tool).toBe(0);
    expect(spans.at(-1)[1], m.tool).toBeCloseTo(1, 6);
    spans.slice(1).forEach((b, i) => expect(b[0], m.tool).toBeCloseTo(spans[i][1], 6));
    c += m.len;
  }
  expect(Math.abs(length - c)).toBeLessThanOrEqual(1);
  // A link to a moment lands where its panel is in and has its file, with its dot lit.
  await page.goto("/?demo=1#m-cutout");
  await expect.poll(async () => (await story(page)).rail.P).toBe(3);
  const s = await story(page);
  expect(Math.abs(s.pos - at(s, 3, s.moments[3].beats.land))).toBeLessThanOrEqual(1);
  await expect(page.locator('#rail .stop[data-k="3"] .st')).toHaveAttribute("aria-current", "step");
  await expect(page.locator("#rail .stop.past")).toHaveCount(3);
  await expect(moment(page, "cutout").locator(".frame.live")).toBeVisible();
  await expect.poll(async () => (await story(page)).moments.slice(1, 3).map(m => m.state)).toEqual(["done", "done"]);
  await expect.poll(async () => (await events(page)).some(e => e.type === "give" && e.k === 3), { timeout: 20_000 }).toBe(true);
});

test("@site @mobile @motion on a phone the chat starts where the window pins, and the question is typed within the first screen", async ({ page }) => {
  const s = await motionPage(page, 390, 844);
  // The window starts below the hero; nothing happens until it is pinned under the header.
  await expect(page.locator("#composer")).not.toBeInViewport({ ratio: 1 });
  await page.mouse.move(200, 400);
  await page.mouse.wheel(0, 120);
  await expect.poll(() => page.evaluate(() => window.tdStory.log.intent?.why)).toBe("wheel");
  await expect.poll(async () => (await story(page)).settled).toBe(true);
  expect((await events(page)).some(e => e.type === "drag-start")).toBe(false);
  await expect(page.locator("#chat")).not.toHaveClass(/\bstarted\b/);
  await scrub(page, 20, 600);
  await expect(page.locator("#composer")).toBeInViewport({ ratio: 1 });
  await expect(page.locator("#chat")).toHaveClass(/\bstarted\b/);
  expect((await events(page)).some(e => e.type === "drag-start" && e.k === 0)).toBe(true);
  // The whole question is in the composer before the page has scrolled one screen, not counting
  // the featured tools in the hero (a visitor who wants a tool now starts there instead).
  const typed = beat(s, 0, "type", 1);
  const featured = await page.locator(".lede .tool-shortcuts").evaluate(tools =>
    tools.getBoundingClientRect().height + parseFloat(getComputedStyle(tools).marginBottom));
  expect(featured).toBeLessThan(200);
  expect(typed + (await page.evaluate(() => scrollY - window.tdStory.state().pos)) - featured).toBeLessThan(844);
  await scrub(page, typed + 2, 600);
  await expect(page.locator("#cTxt")).toHaveText("Can you read my script aloud?");
  await expect(page.locator("#trayChip")).toContainText("script.txt");
});

// The phone's pips as drawn: which is on, which are past, the gold line's end (--at, in pips).
const pipsNow = page => page.evaluate(() => {
  const { rail } = window.tdStory.state();
  const ol = document.querySelector("#pips ol"), items = [...ol.querySelectorAll("li")];
  return {
    ...rail, at: parseFloat(ol.style.getPropertyValue("--at") || "0"),
    on: items.map(li => li.classList.contains("on")), past: items.map(li => li.classList.contains("past")),
    current: items.map(li => li.querySelector("a").getAttribute("aria-current")),
    name: document.querySelector("#pips .nm").textContent,
  };
});

test("@site @mobile @motion on a phone the pips follow the scroll above the chat, and a tap goes to that moment", async ({ page }) => {
  const s = await motionPage(page, 390, 844);
  await expect(page.locator("#rail")).toBeHidden();
  const pips = page.locator("#pips");
  await expect(pips).toBeVisible();
  await expect(pips.getByRole("link")).toHaveCount(6);
  for (const [k, f] of [[0, 0.5], [2, 0.3], [3, 0.9], [5, 0.5], [1, 0.2]]) {
    await scrub(page, at(s, k, f), 3000);
    const now = await pipsNow(page), where = `chapter ${k} at ${f}`;
    expect(now.P, where).toBe(k);
    // on the last stop the line ends at its pip
    expect(now.at, where).toBeCloseTo(Math.min(5, k + f), 2);
    expect(now.on, where).toEqual(now.on.map((_, i) => i === k));
    expect(now.past, where).toEqual(now.past.map((_, i) => i < k));
    expect(now.current[k], where).toBe("step");
    expect(now.name, where).toBe(["Text to Speech", "Speech to Text", "Clean Up Audio", "Background Remover", "Image Upscaler", "All tools"][k]);
    // The pips sit above the chat's view, never over the composer or a panel.
    const [row, view, composer] = await Promise.all(["#pips", "#view", "#composer"].map(sel => page.locator(sel).boundingBox()));
    expect(row.y + row.height, where).toBeLessThanOrEqual(view.y + 1);
    expect(row.y, where).toBeGreaterThanOrEqual(63);
    expect(composer.y, where).toBeGreaterThan(row.y + row.height);
  }
  // A tap on a pip lands where a rail click lands: the moment's panel, ready.
  const box = await pips.getByRole("link", { name: "Clean Up Audio" }).boundingBox();
  // As wide as the row allows beside the longest name (42px at 390), and a thumb tall with its pad.
  expect(box.width).toBeGreaterThanOrEqual(41);
  expect(box.height).toBeGreaterThanOrEqual(34);
  // A dot not reached yet stands out from the window at 3:1 or more.
  const contrast = await page.evaluate(() => {
    const rgb = c => c.match(/[\d.]+/g).slice(0, 3).map(Number);
    const lum = ([r, g, b]) => [r, g, b].map(v => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
      .reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
    const dot = lum(rgb(getComputedStyle(document.querySelector("#pips li:last-child a"), "::before").backgroundColor));
    const win = lum(rgb(getComputedStyle(document.documentElement).getPropertyValue("--col").trim().replace(/^#(..)(..)(..)$/, (_, r, g, b) => `rgb(${parseInt(r, 16)},${parseInt(g, 16)},${parseInt(b, 16)})`)));
    return (Math.max(dot, win) + 0.05) / (Math.min(dot, win) + 0.05);
  });
  expect(contrast).toBeGreaterThanOrEqual(3);
  await pips.getByRole("link", { name: "Clean Up Audio" }).tap();
  await expect.poll(async () => (await story(page)).settled).toBe(true);
  const after = await story(page);
  expect(Math.abs(after.pos - at(after, 2, after.moments[2].beats.land))).toBeLessThanOrEqual(2);
  await expect(moment(page, "clean-audio").locator(".frame.live")).toBeVisible();
});

test("@site @mobile @motion a phone's browser bar showing and hiding moves nothing in the story", async ({ page }) => {
  const s = await motionPage(page, 390, 844);
  const mid = beat(s, 2, "type") + (beat(s, 2, "type", 1) - beat(s, 2, "type")) * 0.5;
  await scrub(page, mid, 3000);
  const before = await story(page), text = await page.locator("#cTxt").textContent();
  const marks = (await events(page)).length;
  for (const height of [764, 790, 764, 844]) {
    await page.setViewportSize({ width: 390, height });
    await frames(page, 3);
    const now = await story(page);
    expect(now.moments.slice(0, 6).map(m => [m.c, m.len]), "chapters at " + height).toEqual(before.moments.slice(0, 6).map(m => [m.c, m.len]));
    expect(now.rail, "rail at " + height).toEqual(before.rail);
    expect(await page.locator("#cTxt").textContent(), "composer at " + height).toBe(text);
  }
  expect((await events(page)).slice(marks).filter(e => /^(type|drag|start|give|snap)/.test(e.type))).toEqual([]);
});

test("@site @mobile @motion a slow touch drag types one character at a time, and dragging back un-types", async ({ page }) => {
  const s = await motionPage(page, 390, 844);
  await scrub(page, beat(s, 0, "type") - 5, 2000);
  const cdp = await page.context().newCDPSession(page);
  // Record what the composer shows on every frame while a finger drags the page slowly.
  await page.evaluate(() => {
    window.seen = [];
    const typed = () => { const el = document.getElementById("cTxt"); return el.querySelector(".ph") ? 0 : el.textContent.length; };
    const rec = () => { window.seen.push(typed()); window.rec = requestAnimationFrame(rec); };
    window.rec = requestAnimationFrame(rec);
  });
  const typing = beat(s, 0, "type", 1) - beat(s, 0, "type");
  const drag = async dy => cdp.send("Input.synthesizeScrollGesture", { x: 200, y: 500, yDistance: dy, speed: 260, gestureSourceType: "touch", repeatCount: 0, preventFling: true });
  await drag(-Math.round(typing + 30));
  await expect.poll(async () => (await story(page)).settled).toBe(true);
  const down = await page.evaluate(() => window.seen.splice(0));
  expect(down.at(-1)).toBe("Can you read my script aloud?".length);
  const steps = down.slice(1).map((n, i) => n - down[i]);
  expect(Math.min(...steps)).toBeGreaterThanOrEqual(0);
  expect(Math.max(...steps)).toBeLessThanOrEqual(2);
  expect(steps.filter(d => d > 0).length).toBeGreaterThan(14);
  // Dragging back takes the characters away again, one at a time.
  await drag(Math.round(typing * 0.6));
  await expect.poll(async () => (await story(page)).settled).toBe(true);
  const up = await page.evaluate(() => { cancelAnimationFrame(window.rec); return window.seen; });
  const back = up.slice(1).map((n, i) => n - up[i]);
  expect(Math.max(...back)).toBeLessThanOrEqual(0);
  expect(Math.min(...back)).toBeGreaterThanOrEqual(-2);
  expect(up.at(-1)).toBeGreaterThan(0);
  expect(up.at(-1)).toBeLessThan(down.at(-1));
});

test("@site the drawer lists the real catalog and opens any tool as its real panel", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await countFrames(page);
  await page.goto("/?demo=1#drawer");
  const drawer = moment(page, "drawer").locator(".td-drawer");
  await expect(drawer).toBeVisible();
  await expect(moment(page, "drawer").locator(".bubble")).toHaveText("Which tools can I use?");
  // The same catalog the site search uses, in the same order.
  const catalog = await page.evaluate(async () => (await import(document.getElementById("find").dataset.src)).tools.map(t => t.id));
  expect(catalog).toEqual(["voice", "transcribe", "cutout", "clean-audio", "upscale", "youtube"]);
  await expect(drawer.locator(".tdd-item")).toHaveCount(catalog.length);
  expect(await drawer.locator(".tdd-item").evaluateAll(items => items.map(b => b.dataset.id))).toEqual(catalog);
  await expect(drawer.locator(".tdd-count")).toHaveText(catalog.length + " tools");

  // Search, then pick the top match.
  const field = drawer.getByRole("searchbox", { name: "Search tools" });
  // A longer request that no tool matches word for word still suggests the right one.
  await field.fill("remove hiss from my voice memo");
  await expect(drawer.locator(".tdd-item.is-top")).toHaveText("Clean Up Audio");
  await expect(drawer.locator(".tdd-count")).toHaveText(/suggestion/);
  await field.fill("youtube");
  await expect(drawer.locator(".tdd-item.is-top")).toHaveText("YouTube Transcript");
  await expect(drawer.locator(".tdd-count")).toHaveText(/match/);
  await drawer.locator(".tdd-item.is-top").click();
  const youtube = page.locator('#thread .moment.opened[data-tool="youtube"]');
  await expect(youtube.locator(".bubble")).toHaveText("Open YouTube Transcript");
  await expect(youtube.locator(".call .tn")).toHaveText("YouTube Transcript");
  await expect(panelOf(page, "youtube")).toBeVisible({ timeout: 20_000 });

  // Back up the thread with the rail, then a suggestion chip and its top match.
  await page.locator("#rail").getByRole("link", { name: "All tools", exact: true }).click();
  await expect(drawer).toBeInViewport();
  await drawer.getByRole("button", { name: "Photos", exact: true }).click();
  await expect(field).toHaveValue("photo");
  const top = drawer.locator(".tdd-item.is-top");
  const id = await top.getAttribute("data-id");
  expect(id).not.toBe("youtube");
  await top.click();
  await expect(panelOf(page, id)).toBeVisible({ timeout: 20_000 });

  // Free text in the composer opens the best match.
  await page.locator("#cIn").fill("remove noise from my audio");
  await page.locator("#cIn").press("Enter");
  const clean = page.locator('#thread .moment.opened[data-tool="clean-audio"]');
  await expect(clean.locator(".bubble")).toHaveText("remove noise from my audio");
  await expect(panelOf(page, "clean-audio")).toBeVisible({ timeout: 20_000 });
  await expect(clean.locator(".frame")).toBeInViewport();

  // Text that names no tool, or only says hello, opens nothing.
  for (const text of ["asdfgh qwerty", "hi there", "what can you do?"]) {
    await page.locator("#cNote").evaluate(el => { el.textContent = ""; });
    await page.locator("#cIn").fill(text);
    await page.locator("#cIn").press("Enter");
    await expect(page.locator("#cNote")).toContainText("No tool matched");
  }
  await expect(page.locator("#thread .moment.opened")).toHaveCount(3);
  // Never more than five live panels at once.
  expect(await page.evaluate(() => window.maxFrames)).toBeLessThanOrEqual(5);
  expect(await page.locator("#thread iframe").count()).toBeLessThanOrEqual(5);
});

test("@site @motion the composer cycles real asks and Send opens the one shown", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const source = await readFile("public/in-chat/drawer.js", "utf8");
  const block = /export const ASKS = \[([\s\S]*?)\n\];/.exec(source)[1];
  const asks = new Map([...block.matchAll(/\{ text: '([^']+)', tool: '([^']+)' \}/g)].map(([, text, tool]) => [text, tool]));
  expect(asks.size).toBe(6);
  await page.goto("/?demo=1#drawer");
  await expect(page.locator("#composer")).toHaveClass(/\bopen\b/, { timeout: 20_000 });
  await expect(moment(page, "drawer").locator(".td-drawer")).toBeVisible();
  // The drawer types a search by itself while it is in view.
  await expect.poll(() => moment(page, "drawer").locator(".tdd-field input").inputValue(), { timeout: 10_000 }).toMatch(/^(a|au|aud|audi|audio|p|ph|pho|phot|photo|y|yo|you|yout|youtu|youtub|youtube)$/);
  const send = page.locator("#cSend");
  await expect(send).toHaveAttribute("aria-label", /^Send: Use ToolDrawer to /, { timeout: 10_000 });
  const text = (await send.getAttribute("aria-label")).slice("Send: ".length);
  expect(asks.has(text)).toBe(true);
  await send.click();
  const opened = page.locator('#thread .moment.opened[data-tool="' + asks.get(text) + '"]');
  await expect(opened.locator(".bubble")).toHaveText(text);
  await expect(opened.locator(".call .mark")).toBeVisible();
  await expect(panelOf(page, asks.get(text))).toBeVisible({ timeout: 20_000 });
});

test("@site @mobile a tap in the end composer and typing gives just what was typed, and Send alone sends the ask shown", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await skipOpening(page);
  await page.goto("/?demo=1#drawer");
  const send = page.locator("#cSend"), field = page.locator("#cIn");
  await expect(send).toHaveAttribute("aria-label", /^Send: Use ToolDrawer to .{6,}/, { timeout: 20_000 });
  const tap = async () => {
    const box = await page.locator("#composer .c-row").boundingBox();
    await page.touchscreen.tap(box.x + box.width * 0.4, box.y + box.height / 2);
  };
  // A tap puts the caret where the finger is; the visitor's words never land inside the ask.
  await tap();
  await expect(field).toBeFocused();
  await page.keyboard.type("pdf");
  await expect(field).toHaveValue("pdf");
  await field.fill("");
  await page.evaluate(() => document.activeElement.blur());
  await expect(field).toHaveAttribute("placeholder", "Ask for a tool");
  await expect(send).toHaveAttribute("aria-label", /^Send: .{12,}/, { timeout: 20_000 });
  const asked = (await send.getAttribute("aria-label")).slice("Send: ".length);
  // The ask that was showing stays on offer as the placeholder, and Send alone sends it.
  await tap();
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("");
  await expect(field).toHaveAttribute("placeholder", asked);
  const box = await send.boundingBox();
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.locator("#thread .moment.opened .bubble").first()).toHaveText(asked);
});

test("@site @mobile the composer's sample asks hold still while the visitor types in the drawer's search", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await skipOpening(page);
  await page.goto("/?demo=1#drawer");
  await expect(page.locator("#cSend")).toHaveAttribute("aria-label", /^Send: /, { timeout: 20_000 });
  const search = moment(page, "drawer").locator(".tdd-field input");
  await search.evaluate(el => el.focus({ preventScroll: true }));
  await page.keyboard.type("pdf");
  const typed = () => page.evaluate(() => [...document.getElementById("cTxt").childNodes].filter(n => n.nodeType === 3).map(n => n.nodeValue).join(""));
  for (let i = 0; i < 8; i++) {
    expect(await typed()).toBe("");
    await page.waitForTimeout(250);
  }
  // Leaving the search lets the asks start again.
  await page.evaluate(() => document.activeElement.blur());
  await expect.poll(typed, { timeout: 15_000 }).not.toBe("");
});

for (const [w, h] of [[320, 460], [375, 548]]) {
  test(`@site @mobile on a ${w}x${h} phone the pips stay, the drawer's search rests in view and the footer links stay apart`, async ({ page }) => {
    await page.route(/https:\/\/(models\.tooldrawer\.app|huggingface\.co)\//, route => route.abort());
    await page.setViewportSize({ width: w, height: h });
    await skipOpening(page);
    await page.goto("/?demo=1");
    await page.waitForFunction(() => window.tdStory && window.tdStory.state().story > 0);
    // All six tools fit before setup, even on a short screen.
    await expect(page.locator(".tool-shortcuts a").last()).toBeInViewport({ ratio: 1 });
    // A short screen keeps the title bar, so the moments can still be reached with a tap.
    await expect(page.locator(".winbar")).toHaveCSS("display", "flex");
    for (const k of [0, 5]) {
      const pip = await page.locator(`#pips a[data-k="${k}"]`).boundingBox();
      expect(pip.width * pip.height, `pip ${k}`).toBeGreaterThan(400);
    }
    const s = await story(page);
    await scrub(page, s.story - 2, 4000);
    const drawer = moment(page, "drawer");
    await expect(drawer.locator(".tdd-item").first()).toBeAttached({ timeout: 20_000 });
    await expect.poll(async () => (await story(page)).settled).toBe(true);
    const at = await page.evaluate(() => {
      const v = document.getElementById("view").getBoundingClientRect();
      const f = document.querySelector('#thread .moment[data-tool="drawer"] .tdd-field').getBoundingClientRect();
      const hit = document.elementFromPoint(f.left + f.width / 2, f.top + f.height / 2);
      return { top: f.top - v.top, bottom: v.bottom - f.bottom, hit: !!hit?.closest(".tdd-field") };
    });
    // Below the view's faded top edge, above its foot, and the field itself takes a tap.
    expect(at.top).toBeGreaterThanOrEqual(18);
    expect(at.bottom).toBeGreaterThanOrEqual(0);
    expect(at.hit).toBe(true);
    // Every footer link and Back to top has its own place.
    await page.locator("footer.foot .foot-links").scrollIntoViewIfNeeded();
    const overlaps = await page.evaluate(() => {
      const links = [...document.querySelectorAll("footer.foot .foot-links a, footer.foot .totop")];
      const boxes = links.map(a => a.getBoundingClientRect()), out = [];
      boxes.forEach((r, i) => boxes.slice(i + 1).forEach((o, j) => {
        if (Math.min(r.right, o.right) - Math.max(r.left, o.left) > 0.5 && Math.min(r.bottom, o.bottom) - Math.max(r.top, o.top) > 0.5)
          out.push(links[i].textContent.trim() + " / " + links[i + 1 + j].textContent.trim());
      }));
      return out;
    });
    expect(overlaps).toEqual([]);
  });
}

test("@site @mobile when Background Remover's panel cannot load, its moment shows the result it makes", async ({ page }) => {
  await page.route("**/live-api/panel?tool=cutout", route => route.abort());
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/?demo=1#m-cutout");
  const cutout = moment(page, "cutout");
  await expect(cutout.locator(".frame")).toHaveClass(/\bfailed\b/, { timeout: 20_000 });
  const preview = cutout.locator(".fallback img");
  await expect(preview).toBeVisible();
  await expect.poll(() => preview.evaluate(img => img.complete && img.naturalWidth)).toBe(340);
  await expect(cutout.getByRole("link", { name: "Open Background Remover" })).toHaveAttribute("href", "/cutout");
});

test("@site @motion tabbing onto a rail stop shows that moment complete", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await skipOpening(page);
  await page.goto("/?demo=1");
  // The shortcuts precede search, then the rail.
  await page.locator(".lede .tool-shortcuts a").last().focus();
  await page.keyboard.press("Tab");
  await expect(page.locator(".lede .search-btn")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.locator('#rail .stop[data-k="0"] a.st')).toBeFocused();
  await expect(moment(page, "voice")).toHaveClass(/\bon\b/);
  // The current stop opens its own link ("Use your text"); the next Tab after it is the next stop.
  const stop = page.locator('#rail .stop[data-k="1"] a.st');
  await expect.poll(async () => {
    if (await stop.evaluate(el => el === document.activeElement)) return true;
    await page.keyboard.press("Tab");
    return false;
  }, { intervals: [100] }).toBe(true);
  await expect(stop).toHaveCSS("outline-style", "solid");
  const transcribe = moment(page, "transcribe");
  await expect.poll(async () => (await story(page)).moments[1].state).toBe("done");
  await expect(transcribe.locator(".ex")).toHaveClass(/\bs4\b/);
  await expect(transcribe.locator(".frame")).toBeInViewport();
  await expect(stop).toHaveAttribute("aria-current", "step");
  // Shown complete: no drag or typing played for it.
  expect((await events(page)).some(e => (e.type === "drag-start" || e.type === "type-start") && e.k === 1)).toBe(false);
});

async function settledDrawerList(page) {
  const drawer = moment(page, "drawer");
  const list = drawer.locator(".tdd-list");
  await expect(list.locator(".tdd-item")).not.toHaveCount(0);
  await expect(drawer.locator(".frame.live")).toBeVisible();
  // A height report can arrive between two browser calls. Read the position in
  // the same frame that reports settled, on both sides of a reload.
  let box;
  await expect.poll(async () => {
    box = await list.evaluate(el => window.tdStory.state().settled ? el.getBoundingClientRect().toJSON() : null);
    return box;
  }).not.toBeNull();
  return { list, box };
}

test("@site @desktop @motion the drawer stays in place when the preceding panel grows", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?demo=1#drawer");
  const { list } = await settledDrawerList(page);
  // Simulate a late height report from Image Upscaler. Check the first frame as well as
  // the following frames so a jump that glides back into place still fails.
  const { growth, shifts } = await list.evaluate(async el => {
    const panel = document.querySelector('#thread .moment[data-tool="upscale"] .frame');
    const frame = () => new Promise(requestAnimationFrame);
    await frame();
    const y = el.getBoundingClientRect().y;
    const height = panel.offsetHeight;
    panel.style.transition = "none";
    panel.style.height = height + 80 + "px";
    const shifts = [];
    for (let i = 0; i < 3; i++) {
      await frame();
      shifts.push(Math.abs(el.getBoundingClientRect().y - y));
    }
    return { growth: panel.offsetHeight - height, shifts };
  });
  expect(growth).toBe(80);
  expect(Math.max(...shifts)).toBeLessThan(2);
});

test("@site @desktop the drawer's list lets a passing wheel scroll the page, and scrolls itself once the visitor uses it", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?demo=1#drawer");
  const { list, box } = await settledDrawerList(page);
  // The pointer rests where the list is and the page loads again under it, as when the story
  // scrolls the list under a still pointer: the wheel over the list moves the page, not the list.
  const pointer = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.move(pointer.x, pointer.y);
  await page.reload();
  const { box: restored } = await settledDrawerList(page);
  // The page comes back where it was, give or take a few pixels of scroll restoration.
  expect(Math.abs(restored.y - box.y)).toBeLessThan(8);
  expect(await list.evaluate((el, p) => el.contains(document.elementFromPoint(p.x, p.y)), pointer)).toBe(true);
  const y0 = await page.evaluate(() => scrollY);
  await page.mouse.wheel(0, 100);
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(y0 + 50);
  expect(await list.evaluate(el => el.scrollTop)).toBe(0);
  await page.evaluate(y => scrollTo({ top: y, behavior: "instant" }), y0);
  // Once the visitor has clicked in the drawer, the list scrolls to its end, then the page.
  await moment(page, "drawer").locator(".tdd-field input").click();
  const now = await list.boundingBox();
  await page.mouse.move(now.x + now.width / 2, now.y + now.height / 2);
  const listAtEnd = () => list.evaluate(el => el.scrollTop + el.clientHeight >= el.scrollHeight - 2);
  await expect.poll(async () => { await page.mouse.wheel(0, 100); return listAtEnd(); }, { intervals: [150] }).toBe(true);
  const y = await page.evaluate(() => scrollY);
  await expect.poll(async () => { await page.mouse.wheel(0, 100); return page.evaluate(() => scrollY); }, { intervals: [150] })
    .toBeGreaterThan(y + 50);
});

test("@site @mobile @motion a thumb swiping over the drawer's list scrolls the page", async ({ page }) => {
  const s = await motionPage(page, 390, 844);
  await scrub(page, at(s, 5, 0.6), 3000);
  const list = moment(page, "drawer").locator(".tdd-list");
  await expect(list.locator(".tdd-item")).not.toHaveCount(0);
  const box = await list.boundingBox();
  const cdp = await page.context().newCDPSession(page);
  const y = await page.evaluate(() => scrollY);
  await cdp.send("Input.synthesizeScrollGesture", { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2), yDistance: -150, speed: 600, gestureSourceType: "touch", repeatCount: 0, preventFling: true });
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(y + 60);
  expect(await list.evaluate(el => el.scrollTop)).toBe(0);
});

test("@site @motion a field or button in the panel before, still in view, holds the story where it is", async ({ page }) => {
  const s = await motionPage(page);
  await scrub(page, at(s, 0, 0.95), 1500);
  const voice = moment(page, "voice");
  await expect(voice.locator(".frame.live")).toBeVisible();
  await scrub(page, beat(s, 1, "type") + (beat(s, 1, "type", 1) - beat(s, 1, "type")) * 0.5, 800);
  const text = await page.locator("#cTxt").textContent(), y = await page.evaluate(() => scrollY);
  expect(text.length).toBeGreaterThan(0);
  // Keyboard focus on the voice panel's Play button: the panel is in view, so nothing moves.
  await voice.frameLocator("iframe").locator("#v-playBtn").focus();
  await frames(page, 4);
  expect(await page.evaluate(() => scrollY)).toBe(y);
  expect(await page.locator("#cTxt").textContent()).toBe(text);
  // A click into its script editor: the story holds, without going back to the voice chapter.
  await voice.frameLocator("iframe").locator("#v-reader").click();
  await frames(page, 6);
  const now = await story(page);
  expect(Math.abs(now.ph - now.pos)).toBeLessThanOrEqual(1);
  expect(await page.locator("#cTxt").textContent()).toBe(text);
  expect(now.rail.P).toBe(1);
});

test("@site @motion Tab from the rail goes through every moment's panel in order, then on to the composer", async ({ page }) => {
  test.setTimeout(90_000);
  await motionPage(page);
  const focused = () => page.evaluate(() => {
    const a = document.activeElement;
    return { k: a.closest(".moment")?.dataset.k ?? null, tag: a.tagName, id: a.id, inThread: !!a.closest("#thread") };
  });
  // Through the rail: its last stop takes the page to the end of the story, every panel ready.
  const last = page.locator('#rail .stop[data-k="5"] .more a');
  await expect.poll(async () => {
    await page.keyboard.press("Tab");
    return last.evaluate(a => a === document.activeElement);
  }, { timeout: 20_000, intervals: [0] }).toBe(true);
  await expect(page.locator("#thread .frame.live")).toHaveCount(6, { timeout: 30_000 });
  await page.keyboard.press("Tab");
  let now = await focused();
  expect(now.k).toBe("0");
  // Each moment is finished and ready to use as Tab reaches it, so none is skipped.
  const seen = ["0"], frames = new Set();
  for (let i = 0; i < 200 && now.inThread; i++) {
    if (now.tag === "IFRAME") frames.add(now.k);
    await page.keyboard.press("Tab");
    now = await focused();
    if (now.k !== null && now.k !== seen.at(-1)) seen.push(now.k);
  }
  expect(seen).toEqual(["0", "1", "2", "3", "4", "5"]);
  expect([...frames].sort()).toEqual(["0", "1", "2", "3", "4"]);
  expect(now.id).toBe("cFile");
  // Shift+Tab still goes back into the drawer.
  await page.keyboard.press("Shift+Tab");
  expect((await focused()).k).toBe("5");
});

test("@site @mobile @motion on a phone a pip tap keeps at most three live panels, and a tool opened from the drawer comes back", async ({ page }) => {
  test.setTimeout(120_000);
  await countFrames(page);
  const s = await motionPage(page, 390, 844);
  const pips = page.locator("#pips");
  for (const name of ["Background Remover", "Speech to Text", "Image Upscaler", "Text to Speech"]) {
    await pips.getByRole("link", { name }).tap();
    await expect.poll(async () => (await story(page)).settled).toBe(true);
    await page.waitForTimeout(400);
    expect((await story(page)).frames, name).toBeLessThanOrEqual(3);
  }
  expect(await page.evaluate(() => window.maxFrames)).toBeLessThanOrEqual(3);
  // A tool opened from the drawer is parked when the visitor goes back up the story, and is
  // live again when they come back to it.
  await scrub(page, at(s, 5, 0.8), 4000);
  await expect(moment(page, "drawer").locator(".td-drawer")).toBeVisible();
  await page.evaluate(() => window.tdStory.openTool({ id: "youtube", name: "YouTube Transcript" }));
  const opened = page.locator('#thread .moment.opened[data-tool="youtube"]');
  await expect(opened.locator(".frame.live")).toBeVisible({ timeout: 20_000 });
  const room = (await story(page)).moments.find(m => m.tool === "youtube");
  await scrub(page, at(s, 2, 0.6), 3000);
  await expect.poll(async () => (await events(page)).some(e => e.type === "park" && e.tool === "youtube"), { timeout: 20_000 }).toBe(true);
  await scrub(page, room.c + room.len * 0.3, 3000);
  await expect(opened.locator(".frame.live")).toBeVisible({ timeout: 20_000 });
  await expect(opened.locator("iframe")).toHaveCount(1);
  expect((await story(page)).frames).toBeLessThanOrEqual(3);
});

test("@site the homepage panel endpoint opens any real tool and refuses everything else", async ({ request }) => {
  const panel = (query, init = {}) => request.fetch("/live-api/panel" + query, { method: "GET", ...init });
  for (const id of ["voice", "youtube", "redact"]) {
    const response = await panel("?tool=" + id);
    expect(response.status(), id).toBe(200);
    expect(response.headers()["access-control-allow-origin"]).toBeUndefined();
    expect((await response.json()).offer.structuredContent.tab).toBe(id);
  }
  for (const query of ["?tool=nope", "?tool=", "?tool=redact&text=private", "?tool=voice&tool=voice", "?tool_id=redact"]) {
    expect((await panel(query)).status(), query).toBe(400);
  }
  for (const method of ["POST", "PUT", "DELETE"]) expect((await panel("?tool=redact", { method, data: "private" })).status(), method).toBe(405);
  for (const headers of [{ origin: "https://example.com" }, { "sec-fetch-site": "cross-site" }, { "sec-fetch-site": "same-site" }]) {
    expect((await panel("?tool=youtube", { headers })).status(), JSON.stringify(headers)).toBe(403);
  }
});

test("@site @connect setup shows both dot logos and responds to pointer and keyboard", async ({ page }) => {
  await page.goto("/?demo=1#add");
  const guide = page.locator("td-add-to-ai");
  const scene = () => guide.evaluate(el => el.hero.labels.map(label => label.text));
  await expect.poll(scene).toEqual(["ChatGPT", "Claude"]);
  const names = ["ChatGPT", "Claude"];
  for (const name of names) {
    await guide.getByRole("link", { name: "Add to " + name }).hover();
    await expect.poll(scene).toEqual([name]);
  }
  await guide.getByRole("heading", { level: 2 }).hover();
  await expect.poll(scene).toEqual(["ChatGPT", "Claude"]);
  await guide.getByRole("link", { name: "Add to ChatGPT" }).focus();
  for (const name of names) {
    await expect.poll(scene).toEqual([name]);
    await page.keyboard.press("Tab");
  }
  await guide.getByRole("button", { name: "Copy URL" }).focus();
  await expect.poll(scene).toEqual(["ChatGPT", "Claude"]);
});

test("@site @connect setup offers exactly ChatGPT, Claude, Copy URL and Coding agents, in that order", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?demo=1#add");
  const guide = page.locator("td-add-to-ai");
  await expect(guide.getByRole("heading", { name: "Add to your AI" })).toBeInViewport();
  // Everything a visitor can reach before opening Coding agents, in page order.
  const controls = guide.locator("a, button, summary").filter({ visible: true });
  await expect(controls).toHaveText(["Add to ChatGPT", "Add to Claude", "Copy URL", "Coding agents, personal agents and CLI"]);
  await expect.poll(() => guide.evaluate(el => el.hero.labels.map(label => label.text))).toEqual(["ChatGPT", "Claude"]);
  // Each app's next steps and the privacy rule are on screen before anyone leaves for a settings page.
  await expect(guide.getByRole("heading", { level: 3 })).toHaveText(["ChatGPT", "Claude"]);
  await expect(guide.locator(".next li")).toHaveText([...SETUP.chatgpt.steps, ...SETUP.claude.steps]);
  await expect(guide.locator(".private")).toHaveText("Keep files private. " + FILE_PRIVACY);
  // Coding agents holds the local commands and the full install guide.
  await guide.locator(".terminal summary").click();
  await expect(guide.locator(".commands").locator("a, button")).toHaveText([...AGENT_COMMANDS.map(() => "Copy"), "Terminal, OpenClaw and more editors", "Add to LM Studio"]);
  await expect(guide.getByRole("link", { name: "Terminal, OpenClaw and more editors" })).toHaveAttribute("href", "/install");
  // The two buttons are one balanced pair, side by side and the same size, at desktop and phone widths.
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 });
    const [a, b] = await guide.locator(".apps a").evaluateAll(links => links.map(link => link.getBoundingClientRect().toJSON()));
    expect(Math.abs(a.y - b.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(a.width - b.width)).toBeLessThanOrEqual(1);
    expect(Math.abs(a.height - b.height)).toBeLessThanOrEqual(1);
    expect(b.x).toBeGreaterThan(a.x + a.width);
  }
  // Without JavaScript the page offers the same four, in the same order, and no other installer.
  const html = await (await page.request.get("/")).text();
  const fallback = html.split("<td-add-to-ai><noscript>")[1].split("</noscript>")[0];
  const at = ["Add to ChatGPT", "Add to Claude", "MCP URL", "Keep files private", "Coding agents"].map(text => fallback.indexOf(text));
  expect(at.every((x, i) => x >= 0 && (i === 0 || x > at[i - 1])), JSON.stringify(at)).toBe(true);
  expect([...fallback.matchAll(/href="([a-z]+):/g)].map(m => m[1])).toEqual(["https", "https", "lmstudio"]);
});

test("@site @motion desktop hover paints each chat app's logo on the setup canvas", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/?demo=1#add");
  const guide = page.locator("td-add-to-ai");
  const canvas = guide.locator("canvas");
  // Sample the logo area, excluding the ToolDrawer mark; the gold connector is neither colour.
  // Count solid pixels so the glow and antialiasing don't determine the result.
  const colors = () => canvas.evaluate(el => {
    const { data } = el.getContext("2d").getImageData(0, 0, Math.floor(el.width / 2), el.height);
    let orange = 0, white = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 180) continue;
      if (data[i] - data[i + 1] > 60 && data[i] - data[i + 2] > 90) orange++;
      if (data[i] > 150 && Math.abs(data[i + 2] - data[i]) < 15) white++;
    }
    return { orange, white };
  });
  await guide.getByRole("link", { name: "Add to Claude" }).hover();
  await expect.poll(async () => (await colors()).orange).toBeGreaterThan(500);
  await guide.getByRole("link", { name: "Add to ChatGPT" }).hover();
  await expect.poll(async () => (await colors()).orange).toBeLessThan(50);
  await expect.poll(async () => (await colors()).white).toBeGreaterThan(500);
});

for (const width of [390, 1440]) {
  test(`@site setup and FAQ lead directly to the footer at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/?demo=1#add");
    const faq = page.locator("#faq");
    await faq.locator("summary").last().click();
    await expect(faq.locator("details").last().locator("p")).toBeVisible();
    await page.locator("footer.foot").scrollIntoViewIfNeeded();
    await expect(faq.getByRole("heading", { name: "Why I built ToolDrawer" })).toBeVisible();
    await expect(faq.locator(".founder").first()).toContainText("speech model");
    await expect(page.locator("main blockquote, .founder:not(#faq .founder)")).toHaveCount(0);
    const gap = await page.evaluate(() => document.querySelector("footer.foot").getBoundingClientRect().top -
      document.querySelector("#faq .qa").getBoundingClientRect().bottom);
    expect(gap).toBeGreaterThanOrEqual(0);
    expect(gap).toBeLessThanOrEqual(width < 640 ? 120 : 160);
  });
}

test("@site @motion footer draws the wordmark and responds to a tap and keyboard", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/?demo=1#footer");
  const footer = page.locator("#peg");
  await expect(footer).toBeInViewport();
  const gold = () => footer.locator("canvas").evaluate(canvas => {
    const { data } = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
    let count = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] > 160 && data[i] - data[i + 2] > 80) count++;
    }
    return count;
  });
  await expect.poll(gold).toBeGreaterThan(5);
  await footer.tap();
  await expect.poll(gold, { intervals: [50] }).toBeGreaterThan(250);
  await expect.poll(gold).toBeLessThan(150);
  await footer.press("Enter");
  await expect.poll(gold, { intervals: [50] }).toBeGreaterThan(250);
  await page.getByRole("link", { name: "Back to top" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toBeInViewport();
});

test("@site @connect direct setup links and terminal commands use the hosted connector", async ({ page, context }) => {
  await context.route(CHATGPT_PLUGINS_URL, route => route.fulfill({ body: "Mock ChatGPT" }));
  await page.goto("/?demo=1#add-claude");
  const guide = page.locator("td-add-to-ai");
  const link = name => guide.getByRole("link", { name: "Add to " + name, exact: true });
  await expect(link("Claude")).toBeInViewport();
  await expect(link("Claude")).toHaveAttribute("href", CLAUDE_CONNECTORS_URL);
  await expect(link("ChatGPT")).toHaveAttribute("href", CHATGPT_PLUGINS_URL);
  // A setup link highlights that host's steps, including where phones fit in.
  const steps = id => guide.locator(`[data-how="${id}"]`);
  await expect(steps("claude")).toHaveAttribute("data-current", "");
  await expect(steps("claude")).toContainText("Keep No sign-in");
  await expect(steps("claude")).toContainText("iPhone and Android");
  await expect(steps("chatgpt")).toContainText("Add custom MCP server");
  await expect(steps("chatgpt")).toContainText("can’t add custom servers");
  const popup = page.waitForEvent("popup");
  await link("ChatGPT").click();
  await expect(steps("chatgpt")).toHaveAttribute("data-current", "");
  await expect(steps("claude")).not.toHaveAttribute("data-current", "");
  const host = await popup;
  await expect(host).toHaveURL(CHATGPT_PLUGINS_URL);
  await host.close();
  await expect.poll(() => page.evaluate(() => window.copied)).toBe(HOSTED_MCP_URL);
  await page.evaluate(() => window.copied = "");
  await guide.getByRole("button", { name: "Copy URL", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.copied)).toBe(HOSTED_MCP_URL);
  await expect(guide.locator(".terminal")).not.toHaveAttribute("open", "");
  await guide.locator(".terminal summary").press("Enter");
  for (const {name,cmd} of AGENT_COMMANDS) {
    await guide.getByRole("button", {name:"Copy " + name + " command"}).click();
    await expect.poll(() => page.evaluate(() => window.copied)).toBe(cmd);
  }
});

test("@site @connect the last panel leads directly into setup and denied clipboard selects the URL", async ({ page }) => {
  await page.goto("/?demo=1#add-code");
  const guide = page.locator("td-add-to-ai");
  await expect(guide.locator("#codex")).toBeVisible();
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => { throw new Error("Denied"); };
    document.queryCommandSupported = () => false;
  });
  await guide.getByRole("button", { name: "Copy URL" }).click();
  await expect(guide.getByRole("status")).toContainText("selected");
  await expect.poll(() => page.evaluate(() => window.getSelection().toString())).toBe(HOSTED_MCP_URL);
  await expect(page.locator(".compose-note, .end-pad, .chat-end")).toHaveCount(0);
  // The story's scroll room ends where the setup begins.
  const gap = await page.evaluate(() => document.querySelector("td-add-to-ai").getBoundingClientRect().top -
    document.querySelector("#stage").getBoundingClientRect().bottom);
  expect(gap).toBeGreaterThanOrEqual(0);
  expect(gap).toBeLessThan(230);
});

test("@site @mobile a first visit shows the sample before the six tools", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("h1")).toHaveText("Free AI tools that run on your device.");
  await expect(page.locator("#chat-story, iframe, svg.td-opening")).toHaveCount(0);
  const tools = page.locator(".tool-shortcuts a");
  await expect(tools).toHaveCount(6);
  await expect(page.getByRole("button", { name: "Play voiceover sample" })).toBeInViewport({ ratio: 1 });
  await tools.first().click();
  await expect(page).toHaveURL(/\/voice$/);
});

for (const variant of ["default", "drift", "cascade"]) {
  test(`@site @motion Tumble ${variant} lands on the header and supports replay and skip`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto("/?opening=" + variant, { waitUntil: "domcontentloaded" });
    const opening = page.locator("body > svg.td-opening");
    const brand = page.locator("button.brand");
    await expect(opening).toBeVisible();

    const wordmark = brand.locator(":scope > svg.td-wordmark");
    await expect(wordmark).toHaveCSS("visibility", "hidden");
    const icons = opening.locator("[data-tool]");
    await expect(icons).toHaveCount(9);
    expect(await icons.evaluateAll(nodes => nodes.map(node => node.dataset.tool).sort())).toEqual([
      "clean-audio", "clip", "cutout", "redact", "spreadsheet", "transcribe", "upscale", "voice", "youtube",
    ]);

    // The animation and live page refer to the same monochrome symbols.
    expect(await icons.evaluateAll(nodes => nodes.every(node => {
      const id = "tool-" + node.dataset.tool;
      const symbol = document.getElementById(id);
      return node.getAttribute("href") === "#" + id && symbol?.getAttribute("stroke") === "currentColor" &&
        symbol.children.length && !symbol.querySelector('[fill^="#"],[stroke^="#"]') && node.getBBox().width > 0;
    }))).toBe(true);
    await expect(opening.locator("#td-pull")).toHaveAttribute("fill", "#f3c443");
    await expect(opening.locator('path[fill="#ffda65"]').first()).toBeVisible();
    await expect(opening).toHaveCount(0, { timeout: 7000 });
    await expect(wordmark).toBeVisible();
    await expect(wordmark).toBeInViewport();
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-opening", "done");
    await expect(opening).toHaveCount(0);
    await brand.click();
    await expect(opening).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(opening).toHaveCount(0, { timeout: 1000 });
    await expect(wordmark).toBeVisible();
    await page.reload();
    await brand.click();
    await expect(opening).toBeVisible();
    await page.mouse.click(75, 280);
    await expect(opening).toHaveCount(0, { timeout: 1000 });
    await expect(wordmark).toBeVisible();
  });
}

test("@site @mobile the story hands each sample to the panel's own file input", async ({ page }) => {
  // Record what each panel's own file input receives, in every frame.
  await page.addInitScript(() => addEventListener("change", e => {
    const file = e.target?.matches?.("input[type=file]") && e.target.files?.[0];
    if (file) (window.top.handed ||= []).push(file);
  }, true));
  await page.goto("/?demo=1");
  await expect(page.locator("#thread .moment")).toHaveCount(6);
  await page.goto("/?demo=1#m-upscale");
  for (const tool of ["voice", "transcribe", "clean-audio", "cutout", "upscale"]) {
    await expect(moment(page, tool)).toHaveClass(/\bon\b/);
  }
  const upscale = moment(page, "upscale");
  await expect(upscale.locator("iframe")).toHaveCSS("opacity", "1");
  await expect(panelOf(page, "upscale")).toBeVisible();
  const expected = createHash("sha256").update(await readFile("public/examples/butterfly.png")).digest("hex");
  await expect.poll(() => page.evaluate(async () => {
    const file = window.handed?.find(f => f.name === "butterfly.png");
    if (!file) return null;
    const hash = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
    return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
  }), { timeout: 20_000 }).toBe(expected);
  // The file in the message then offers the sample again.
  await expect(upscale.getByRole("button", { name: /butterfly\.png · Try sample with Image Upscaler/ })).toBeVisible();
  expect(await page.evaluate(() => window.tdStory.state().frames)).toBeLessThanOrEqual(5);
});

test("@site @motion Tumble and tool search share monochrome artwork and reversible frames", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/?review=tumble");
  const scrub = page.getByRole("slider", { name: "Opening frame" });
  await scrub.fill("70");
  const icons = page.locator("svg.td-opening use[data-tool]");
  await expect(icons).toHaveCount(9);
  const pose = () => icons.evaluateAll(nodes => nodes.map(n => [n.dataset.tool, n.getBoundingClientRect().toJSON()]));
  const before = await pose();
  await scrub.fill("160");
  await scrub.fill("70");
  expect(await pose()).toEqual(before);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Search tools" }).click();
  const results = page.locator("#results a");
  await expect(results).toHaveCount(6);
  expect(await results.evaluateAll(links => links.every(link => {
    const id = "tool-" + link.pathname.slice(1);
    const symbol = document.getElementById(id);
    return link.querySelector("use")?.getAttribute("href") === "#" + id &&
      symbol?.getAttribute("stroke") === "currentColor" && !symbol.querySelector('[stroke^="#"],[fill^="#"]');
  }))).toBe(true);
});

test("@site @mobile one tap on Play starts speech directly from the chat editor", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/?demo=1#m-voice");
  const frame = moment(page, "voice").locator("iframe");
  await expect(moment(page, "voice").locator(".frame.live")).toBeVisible();
  const voice = frame.contentFrame();
  await voice.locator("#v-reader").tap();
  const editor = voice.locator("#v-editor");
  await editor.fill("The yellow school bus stopped at the park. The children opened their umbrellas.");
  await expect(editor).toBeFocused();
  // Check that the tap actually starts a model request without downloading the weights.
  let started = false;
  await page.route("https://models.tooldrawer.app/**", async route => {
    started = true;
    await route.abort();
  });
  await voice.locator("#v-playBtn").tap();
  await expect(editor).toBeHidden();
  await expect.poll(() => started, { timeout: 5000 }).toBe(true);
});


test("@site @motion idle panel lights stop repainting after the opening", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/?demo=1");
  await expect(page.locator("html")).toHaveAttribute("data-opening", "done");
  await page.goto("/?demo=1#m-clean-audio");
  const panel = panelOf(page, "clean-audio");
  await expect(panel).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => panel.evaluate(el => el.ownerDocument.getAnimations()
    .filter(a => a.animationName === "breathe" && a.effect.target.matches(".led") && a.playState === "running")
    .length)).toBe(0);
});
