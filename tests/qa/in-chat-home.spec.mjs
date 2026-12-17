import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { test, expect } from "./fixture.mjs";
import { HOSTED_MCP_URL, CLAUDE_CONNECTORS_URL, CHATGPT_PLUGINS_URL, CLI_COMMANDS } from "../../src/connectors.js";

test.use({ reducedMotion: "reduce" });

// These checks exercise the actual panels and setup controls. Model downloads are refused,
// so a panel that starts on its sample stops at the download instead of running inference.
test.beforeEach(async ({ page }) => {
  await page.route(/https:\/\/(models\.tooldrawer\.app|huggingface\.co)\//, route => route.abort());
});

const LEDE = "A collection of free AI tools powered by open-weight models and your own compute. " +
  "Use them here without signing up, or add them to ChatGPT or Claude.";
// The story's own record of what happened when (public/in-chat/page.js, window.tdStory).
const story = page => page.evaluate(() => window.tdStory.state());
const events = page => page.evaluate(() => window.tdStory.log.events);
const moment = (page, tool) => page.locator('#thread .moment[data-tool="' + tool + '"]');
const panelOf = (page, tool) => moment(page, tool).frameLocator("iframe").locator('main[data-panel="' + tool + '"]');
// A repeat visit in the same tab: the opening does not play, so the page is the hero at once.
const skipOpening = page => page.addInitScript(() => { try { sessionStorage.setItem("td:opening", "1"); } catch {} });
// Wheel down in steps, as a person would, until the story position reaches `pos`.
async function wheelTo(page, pos, step = 300) {
  await page.mouse.move(1000, 500);
  await expect.poll(async () => {
    const now = (await story(page)).pos;
    if (now < pos) await page.mouse.wheel(0, Math.min(step, Math.max(40, pos - now)));
    return now;
  }, { timeout: 30_000, intervals: [120] }).toBeGreaterThanOrEqual(pos);
}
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

test("@site @desktop In Chat places the chat window and an editable speech example beside the introduction", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  const title = page.getByRole("heading", { level: 1 });
  await expect(title).toHaveAccessibleName("Free AI tools, right in your chat.");
  await expect(page.locator(".lede-copy")).toHaveText(LEDE);
  await expect(page.locator(".lede")).not.toContainText("No ToolDrawer account needed");
  await expect(page.locator('meta[name="description"]')).toHaveAttribute("content", LEDE);
  await expect(page.locator(".lede .cta").getByRole("link", { name: "Add to your AI" })).toHaveAttribute("href", "#add");
  await expect(page.locator(".lede .cta").getByRole("link", { name: "All tools" })).toHaveAttribute("href", "#drawer");
  const chat = page.locator("#chat");
  await expect(chat).toBeInViewport();
  const heading = await title.boundingBox();
  expect((await chat.boundingBox()).x).toBeGreaterThanOrEqual(heading.x + heading.width);
  // The window is a chat: a composer at its bottom, and the rail of moments beside it.
  await expect(page.locator("#composer")).toBeInViewport();
  await expect(page.locator("#rail .stop")).toHaveCount(6);
  // With reduced motion the first moment is there at once, as the real panel.
  const voice = moment(page, "voice");
  await expect(voice).toHaveClass(/\bon\b/);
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
  await page.goto("/");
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
  await page.goto("/");
  await expect(moment(page, "voice").locator(".frame.live")).toBeVisible();
  const script = "The first train leaves at sunrise.";
  await page.locator("#composer").evaluate((el, text) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([text], "train.txt", { type: "text/plain" }));
    for (const type of ["dragover", "drop"]) {
      el.dispatchEvent(new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true }));
    }
  }, script);
  const voice = moment(page, "voice");
  await expect(voice.locator(".you .file")).toContainText("train.txt");
  await expect(voice.frameLocator("iframe").locator("#v-reader")).toHaveText(script);
  await expect(page.locator("#dropNote")).toBeEmpty();
});

test("@site @mobile reduced motion keeps chat examples and setup usable on a narrow phone", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto("/");
  const chat = page.locator("#chat");
  const title = page.getByRole("heading", { level: 1 });
  await expect(title).toHaveAccessibleName("Free AI tools, right in your chat.");
  // The lede comes first; the chat window follows it.
  const lede = await page.locator(".lede-copy").boundingBox();
  expect((await chat.boundingBox()).y).toBeGreaterThanOrEqual(lede.y + lede.height);
  for (const tool of ["voice", "transcribe"]) {
    const el = moment(page, tool);
    // Scroll the page, never the window: each moment appears complete in its chapter.
    await wheelUntil(page, () => el.evaluate(node => node.classList.contains("on")));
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

test("@site @motion nothing plays before the first scroll, then the file drops in and the question types out", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await skipOpening(page);
  await page.goto("/");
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

  await page.mouse.move(1000, 500);
  await page.mouse.wheel(0, 100);
  await expect.poll(() => page.evaluate(() => window.tdStory.log.intent?.why)).toBe("wheel");
  await expect(page.locator("#chat")).toHaveClass(/\bstarted\b/);
  // The file is carried into the composer's tray, then the question types out and is sent.
  await expect(page.locator("#trayChip")).toContainText("script.txt");
  const voice = moment(page, "voice");
  await expect(voice.locator(".you .bubble")).toHaveText("Can you read my script aloud?");
  await expect(voice.locator(".you .file")).toContainText("script.txt");
  await expect(voice.locator(".frame.live")).toBeVisible({ timeout: 20_000 });
  await expect(voice.locator(".call")).toContainText("Text to Speech");
  await expect(voice.frameLocator("iframe").locator("#v-playBtn")).toBeEnabled();
  await expect.poll(async () => (await events(page)).some(e => e.type === "settle" && e.k === 0)).toBe(true);

  const log = await events(page);
  const at = type => log.find(e => e.type === type && (e.k === 0 || e.k === undefined))?.t;
  const order = ["intent", "drag-start", "drag-end", "type-start", "type-end", "send", "poof", "reveal", "settle"];
  for (const [a, b] of order.slice(1).map((type, i) => [order[i], type])) expect(at(b), a + " before " + b).toBeGreaterThanOrEqual(at(a));
  // Slower than a glance: the drag takes over a second, and typing goes at a human pace.
  const drag = at("drag-end") - at("drag-start");
  expect(drag).toBeGreaterThanOrEqual(1200);
  expect(drag).toBeLessThan(3000);
  const typed = log.find(e => e.type === "type-end" && e.k === 0);
  const perChar = (typed.t - at("type-start")) / typed.chars;
  expect(perChar).toBeGreaterThanOrEqual(50);
  expect(perChar).toBeLessThan(120);
  // Only the first moment has played.
  await expect(page.locator("#thread .moment.on")).toHaveCount(1);
});

test("@site @motion with no scroll the first moment starts by itself after about six seconds", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await skipOpening(page);
  await page.goto("/");
  await expect.poll(() => page.evaluate(() => window.tdStory?.log.intent?.why), { timeout: 15_000 }).toBe("idle");
  const { intent, t0 } = await page.evaluate(() => window.tdStory.log);
  expect(intent.t - t0).toBeGreaterThanOrEqual(5900);
  await expect(moment(page, "voice")).toHaveClass(/\bon\b/);
});

test("@site @mobile @motion on a phone the first file waits for the composer to be in view", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await skipOpening(page);
  await page.goto("/");
  // The composer starts below the hero, so nothing starts by itself.
  await expect(page.locator("#composer")).not.toBeInViewport({ ratio: 1 });
  await page.waitForTimeout(7000);
  expect(await page.evaluate(() => window.tdStory.log.intent)).toBeNull();
  // A small first scroll starts the story, but the file waits for the composer, under the cue.
  await page.mouse.move(200, 400);
  await page.mouse.wheel(0, 120);
  await expect.poll(() => page.evaluate(() => window.tdStory.log.intent?.why)).toBe("wheel");
  await page.waitForTimeout(3000);
  expect((await events(page)).some(e => e.type === "drag-start")).toBe(false);
  await expect(page.locator("#chat")).not.toHaveClass(/\bstarted\b/);
  // Scrolling it into view drops the file in, in view.
  await wheelUntil(page, async () => (await events(page)).some(e => e.type === "drag-start"), 120);
  await expect(page.locator("#composer")).toBeInViewport({ ratio: 1 });
  await expect(page.locator("#chat")).toHaveClass(/\bstarted\b/);
  await expect(page.locator("#trayChip")).toContainText("script.txt");
});

// The first moment, played from one wheel notch; resolves with the time its panel appeared.
async function firstPanel(page) {
  await page.mouse.move(1000, 500);
  await page.mouse.wheel(0, 100);
  await expect.poll(async () => (await events(page)).some(e => e.type === "reveal" && e.k === 0), { timeout: 30_000 }).toBe(true);
  return (await events(page)).find(e => e.type === "reveal" && e.k === 0).t;
}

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
    end: parseFloat(line.top) + parseFloat(line.height),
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
  await page.goto("/");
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
    // Once the current stop's details have opened, which moves the pips below it.
    await page.waitForTimeout(700);
    rail = await railNow(page);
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

test("@site @motion resting on the next dot starts its moment at once, with no time gate", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await skipOpening(page);
  await page.goto("/");
  const shown = await firstPanel(page);
  await expect.poll(() => page.evaluate(() => performance.now())).toBeGreaterThan(shown + 1000);
  const { pos, moments } = await story(page);
  expect(moments[1].state).toBe("idle");
  // One wheel movement to just past the second dot, then the visitor rests there.
  const sent = await page.evaluate(() => performance.now());
  await page.mouse.wheel(0, moments[1].c + 30 - pos);
  await expect.poll(async () => (await events(page)).some(e => e.type === "start" && e.k === 1), { timeout: 5000 }).toBe(true);
  const start = (await events(page)).find(e => e.type === "start" && e.k === 1);
  expect(start.instant).toBe(false);
  expect(start.t - sent).toBeLessThan(500);
  await expect(moment(page, "transcribe").locator(".bubble")).toHaveText("What did they say?");
  await expect(page.locator('#rail .stop[data-k="1"] .st')).toHaveAttribute("aria-current", "step");
});

test("@site @motion a fling plays only the moment it lands in and completes the ones it passed", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await skipOpening(page);
  await page.goto("/");
  await firstPanel(page);
  const { pos, moments } = await story(page);
  // A trackpad fling from the first chapter to the fourth: big wheel deltas with no pause.
  const target = moments[3].c + 0.25 * moments[3].len;
  for (let at = pos; at < target; at += 600) await page.mouse.wheel(0, Math.min(600, target - at));
  await expect.poll(async () => (await story(page)).moments[3].state, { timeout: 5000 }).not.toBe("idle");
  // Cutout plays its drag and typing; Transcribe and Clean Audio were there at once.
  await expect.poll(async () => (await events(page)).some(e => e.type === "drag-start" && e.k === 3), { timeout: 10_000 }).toBe(true);
  const log = await events(page);
  const start = k => log.find(e => e.type === "start" && e.k === k);
  expect(start(1).instant).toBe(true);
  expect(start(2).instant).toBe(true);
  expect(start(3).instant).toBe(false);
  expect(log.some(e => (e.type === "drag-start" || e.type === "type-start") && (e.k === 1 || e.k === 2))).toBe(false);
  await expect(moment(page, "cutout").locator(".bubble")).toHaveText("Can you remove the background?");
  for (const tool of ["transcribe", "clean-audio"]) await expect(moment(page, tool).locator(".ex")).toHaveClass(/\bs4\b/);
  expect((await story(page)).shown).toBe(3);
});

test("@site @desktop the story fits in eight and a half screens and links land on their dots", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  const { story: length, vh, moments } = await story(page);
  const { room, pan } = await page.evaluate(() => window.tdStory.PACE);
  expect(length).toBeLessThanOrEqual(8.5 * vh);
  // Each moment's chapter follows the last, with a fixed length from the window's height.
  let c = 0;
  for (const m of moments.slice(0, 6)) {
    expect(Math.abs(m.c - c), m.tool).toBeLessThanOrEqual(1);
    const len = vh * (room.chapter + (pan[m.tool] || 0) + (m.tool === "drawer" ? room.tail : 0));
    expect(Math.abs(m.len - len), m.tool).toBeLessThanOrEqual(1);
    c += len;
  }
  expect(Math.abs(length - c)).toBeLessThanOrEqual(1);
  // A link to a moment lands just inside its chapter, with its dot lit.
  await page.goto("/#m-cutout");
  await expect.poll(async () => (await story(page)).rail.P).toBe(3);
  expect(Math.abs((await story(page)).pos - (moments[3].c + 2))).toBeLessThanOrEqual(1);
  await expect(page.locator('#rail .stop[data-k="3"] .st')).toHaveAttribute("aria-current", "step");
  await expect(page.locator("#rail .stop.past")).toHaveCount(3);
});

test("@site the drawer lists the real catalog and opens any tool as its real panel", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await countFrames(page);
  await page.goto("/#drawer");
  const drawer = moment(page, "drawer").locator(".td-drawer");
  await expect(drawer).toBeVisible();
  await expect(moment(page, "drawer").locator(".bubble")).toHaveText("What else is in the drawer?");
  // The same catalog the site search uses, in the same order.
  const catalog = await page.evaluate(async () => (await import(document.getElementById("find").dataset.src)).tools.map(t => t.id));
  expect(catalog.length).toBeGreaterThan(40);
  await expect(drawer.locator(".tdd-item")).toHaveCount(catalog.length);
  expect(await drawer.locator(".tdd-item").evaluateAll(items => items.map(b => b.dataset.id))).toEqual(catalog);
  await expect(drawer.locator(".tdd-count")).toHaveText(catalog.length + " tools");

  // Search, then pick the top match.
  const field = drawer.getByRole("searchbox", { name: "Search tools" });
  await field.fill("redact");
  await expect(drawer.locator(".tdd-item.is-top")).toHaveText("Redact");
  await expect(drawer.locator(".tdd-count")).toHaveText(/match/);
  await drawer.locator(".tdd-item.is-top").click();
  const redact = page.locator('#thread .moment.opened[data-tool="redact"]');
  await expect(redact.locator(".bubble")).toHaveText("Open Redact");
  await expect(redact.locator(".call .tn")).toHaveText("Redact");
  await expect(panelOf(page, "redact")).toBeVisible({ timeout: 20_000 });

  // Back up the thread with the rail, then a suggestion chip and its top match.
  await page.locator("#rail").getByRole("link", { name: "All tools", exact: true }).click();
  await expect(drawer).toBeInViewport();
  await drawer.getByRole("button", { name: "PDF", exact: true }).click();
  await expect(field).toHaveValue("pdf");
  const top = drawer.locator(".tdd-item.is-top");
  const id = await top.getAttribute("data-id");
  expect(id).not.toBe("redact");
  await top.click();
  await expect(panelOf(page, id)).toBeVisible({ timeout: 20_000 });

  // Free text in the composer opens the best match.
  await page.locator("#cIn").fill("bleep the swearing in my podcast");
  await page.locator("#cIn").press("Enter");
  const bleep = page.locator('#thread .moment.opened[data-tool="bleep"]');
  await expect(bleep.locator(".bubble")).toHaveText("bleep the swearing in my podcast");
  await expect(panelOf(page, "bleep")).toBeVisible({ timeout: 20_000 });
  await expect(bleep.locator(".frame")).toBeInViewport();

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
  expect(asks.size).toBeGreaterThanOrEqual(8);
  await page.goto("/#drawer");
  await expect(page.locator("#composer")).toHaveClass(/\bopen\b/, { timeout: 20_000 });
  await expect(moment(page, "drawer").locator(".td-drawer")).toBeVisible();
  // The drawer types a search by itself while it is in view.
  await expect.poll(() => moment(page, "drawer").locator(".tdd-field input").inputValue(), { timeout: 10_000 }).toMatch(/^(a|au|aud|audi|audio|p|ph|pho|phot|photo|pd|pdf)$/);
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

test("@site @motion tabbing onto a rail stop shows that moment complete", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await skipOpening(page);
  await page.goto("/");
  await page.locator(".lede .search-btn").focus();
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

test("@site @desktop the wheel over the drawer's list scrolls the list, then the page", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/#drawer");
  const list = moment(page, "drawer").locator(".tdd-list");
  await expect(list.locator(".tdd-item")).not.toHaveCount(0);
  const box = await list.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const listAtEnd = () => list.evaluate(el => el.scrollTop + el.clientHeight >= el.scrollHeight - 2);
  await expect.poll(async () => { await page.mouse.wheel(0, 100); return listAtEnd(); }, { intervals: [150] }).toBe(true);
  const y = await page.evaluate(() => scrollY);
  await expect.poll(async () => { await page.mouse.wheel(0, 100); return page.evaluate(() => scrollY); }, { intervals: [150] })
    .toBeGreaterThan(y + 50);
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
  await page.goto("/#add");
  const guide = page.locator("td-add-to-ai");
  const scene = () => guide.evaluate(el => el.hero.labels.map(label => label.text));
  await expect.poll(scene).toEqual(["ChatGPT", "Claude"]);
  const names = ["ChatGPT", "Claude"];
  for (const name of names) {
    await guide.getByRole("link", { name: "Add to " + name }).hover();
    await expect.poll(scene).toEqual([name]);
  }
  await guide.getByRole("heading").hover();
  await expect.poll(scene).toEqual(["ChatGPT", "Claude"]);
  await guide.getByRole("link", { name: "Add to ChatGPT" }).focus();
  for (const name of names) {
    await expect.poll(scene).toEqual([name]);
    await page.keyboard.press("Tab");
  }
  await guide.getByRole("button", { name: "Copy URL" }).focus();
  await expect.poll(scene).toEqual(["ChatGPT", "Claude"]);
});

test("@site @connect setup offers exactly ChatGPT, Claude, Copy URL and Terminal commands, in that order", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/#add");
  const guide = page.locator("td-add-to-ai");
  await expect(guide.getByRole("heading", { name: "Add to your AI" })).toBeInViewport();
  // Everything a visitor can reach before opening Terminal commands, in page order.
  const controls = guide.locator("a, button, summary").filter({ visible: true });
  await expect(controls).toHaveText(["Add to ChatGPT", "Add to Claude", "Copy URL", "Terminal commands"]);
  await expect.poll(() => guide.evaluate(el => el.hero.labels.map(label => label.text))).toEqual(["ChatGPT", "Claude"]);
  // Terminal commands still holds the command-line clients.
  await guide.locator("summary").click();
  await expect(guide.locator(".commands").locator("a, button")).toHaveText([...CLI_COMMANDS.map(() => "Copy"), "Add to LM Studio"]);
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
  const at = ["Add to ChatGPT", "Add to Claude", "MCP URL", "Terminal commands"].map(text => fallback.indexOf(text));
  expect(at.every((x, i) => x >= 0 && (i === 0 || x > at[i - 1])), JSON.stringify(at)).toBe(true);
  expect([...fallback.matchAll(/href="([a-z]+):/g)].map(m => m[1])).toEqual(["https", "https", "lmstudio"]);
});

test("@site @motion desktop hover paints each chat app's logo on the setup canvas", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/#add");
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
    await page.goto("/#add");
    const faq = page.locator("#faq");
    await faq.locator("summary").last().click();
    await expect(faq.locator("details").last().locator("p")).toBeVisible();
    await page.locator("footer.foot").scrollIntoViewIfNeeded();
    await expect(page.locator("main blockquote, .founder")).toHaveCount(0);
    const gap = await page.evaluate(() => document.querySelector("footer.foot").getBoundingClientRect().top -
      document.querySelector("#faq .qa").getBoundingClientRect().bottom);
    expect(gap).toBeGreaterThanOrEqual(0);
    expect(gap).toBeLessThanOrEqual(width < 640 ? 120 : 160);
  });
}

test("@site @motion footer draws the wordmark and responds to a tap and keyboard", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/#footer");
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
  await page.goto("/#add-claude");
  const guide = page.locator("td-add-to-ai");
  const link = name => guide.getByRole("link", { name: "Add to " + name, exact: true });
  await expect(link("Claude")).toBeInViewport();
  await expect(link("Claude")).toHaveAttribute("href", CLAUDE_CONNECTORS_URL);
  await expect(link("ChatGPT")).toHaveAttribute("href", CHATGPT_PLUGINS_URL);
  const popup = page.waitForEvent("popup");
  await link("ChatGPT").click();
  const host = await popup;
  await expect(host).toHaveURL(CHATGPT_PLUGINS_URL);
  await host.close();
  await expect.poll(() => page.evaluate(() => window.copied)).toBe(HOSTED_MCP_URL);
  await page.evaluate(() => window.copied = "");
  await guide.getByRole("button", { name: "Copy URL", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.copied)).toBe(HOSTED_MCP_URL);
  await expect(guide.locator("details")).not.toHaveAttribute("open", "");
  await guide.locator("summary").press("Enter");
  for (const {name,cmd} of CLI_COMMANDS) {
    await guide.getByRole("button", {name:"Copy " + name + " command"}).click();
    await expect.poll(() => page.evaluate(() => window.copied)).toBe(cmd);
  }
});

test("@site @connect the last panel leads directly into setup and denied clipboard selects the URL", async ({ page }) => {
  await page.goto("/#add-code");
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

for (const variant of ["default", "drift", "cascade"]) {
  test(`@site @motion Tumble ${variant} lands on the header and supports replay and skip`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto(variant === "default" ? "/" : "/?opening=" + variant, { waitUntil: "domcontentloaded" });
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
  await page.goto("/");
  await expect(page.locator("#thread .moment")).toHaveCount(6);
  await page.goto("/#m-upscale");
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
  await expect(upscale.getByRole("button", { name: /butterfly\.png · Try sample with Photo Upscaler/ })).toBeVisible();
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
  await expect(results).toHaveCount(44);
  expect(await results.evaluateAll(links => links.every(link => {
    const id = "tool-" + link.pathname.slice(1);
    const symbol = document.getElementById(id);
    return link.querySelector("use")?.getAttribute("href") === "#" + id &&
      symbol?.getAttribute("stroke") === "currentColor" && !symbol.querySelector('[stroke^="#"],[fill^="#"]');
  }))).toBe(true);
});

test("@site @mobile one tap on Play starts speech directly from the chat editor", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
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
  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("data-opening", "done");
  await page.goto("/#m-clean-audio");
  const panel = panelOf(page, "clean-audio");
  await expect(panel).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => panel.evaluate(el => el.ownerDocument.getAnimations()
    .filter(a => a.animationName === "breathe" && a.effect.target.matches(".led") && a.playState === "running")
    .length)).toBe(0);
});
