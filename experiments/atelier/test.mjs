import { readFile } from "node:fs/promises";
import { chromium } from "playwright";
import { expect } from "@playwright/test";
import { inspectWav } from "../../scripts/voice-wav.mjs";
import { parity } from "./parity.mjs";
import { widths } from "./widths.mjs";
import { checkSearch } from "./search-check.mjs";
import { checkDirectory } from "./directory-check.mjs";

// ATELIER_URL points the checks at another local Worker, such as
// http://127.0.0.1:8787. Only an IPv4 loopback origin with an explicit port
// is accepted, so a typo can never send synthetic traffic to a public site.
function loopbackBase(value = "http://127.0.0.1:9366") {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`ATELIER_URL is not a URL: ${value}`);
  }
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port ||
      url.username || url.password || url.pathname !== "/" || url.search || url.hash)
    throw new Error(`ATELIER_URL must look like http://127.0.0.1:<port>, got ${value}`);
  return url.origin;
}
const base = loopbackBase(process.env.ATELIER_URL || undefined);
const browser = await chromium.launch({ channel: "chrome" });
async function check(name, fn, options = {}) {
  const page = await browser.newPage({ serviceWorkers: "block", ...options });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(6000);
  await page.route("**/*", (r) => (new URL(r.request().url()).origin === base ? r.continue() : r.abort()));
  try {
    await fn(page, base);
    expect(errors).toEqual([]);
    console.log("PASS", name);
  } catch (err) {
    process.exitCode = 1;
    console.error("FAIL", name, err);
  } finally {
    await page.close();
  }
}
async function logo(page) {
  const now = Date.UTC(2026, 0, 1);
  await page.clock.install({ time: now });
  await page.clock.pauseAt(now + 1000);
  await page.goto(base);
  await page.evaluate(() => document.fonts.ready);
  const replay = page.getByRole("button", { name: "Replay the ToolDrawer logo" });
  const drawer = replay.locator("[data-drawer]");
  const cards = drawer.locator("[data-card][visibility=visible]");
  const intro = page.locator(".intro");
  const letters = replay.locator(".atelier-name > span");
  const depths = () => drawer.locator("[data-depth]").evaluateAll(sides =>
    sides.map(side => side.getAttribute("d")));
  await page.clock.runFor(680);
  const rising = await depths();
  await page.clock.runFor(370);
  await expect(cards).toHaveCount(3);
  const raised = await depths();
  for (const [i, shape] of raised.entries()) {
    expect(shape).toBeTruthy();
    expect(shape).not.toBe(rising[i]);
  }
  const before = await intro.boundingBox();
  const face = await drawer.locator("[data-face]").boundingBox();
  expect(face.width).toBeCloseTo(83, 0);
  expect(before.y - face.y - face.height).toBeGreaterThan(8);
  const trace = await page.evaluateHandle(() => {
    const points = [];
    const handle = document.querySelector("[data-lip] rect:last-child");
    const sample = () => {
      const { x, y, width, height } = handle.getBoundingClientRect();
      points.push([x + width / 2, y + height / 2, width]);
      if (points.length < 180) requestAnimationFrame(sample);
    };
    sample();
    return points;
  });
  // The front and slide move as a unit in a stationary housing. The
  // cabinet is still three-dimensional for a beat after the drawer shuts.
  const cabinet = drawer.locator("[data-top]");
  const front = drawer.locator("[data-face]");
  const rail = drawer.locator("[data-side]");
  const housing = await cabinet.boundingBox();
  const openRail = await rail.boundingBox();
  await page.clock.runFor(290);
  const falling = await depths();
  for (const [i, shape] of falling.entries()) expect(shape).not.toBe(raised[i]);
  // The first animation frame starts the timer. Sample two frames past
  // the last tile's descent so a paused clock can't stop one frame early.
  await page.clock.runFor(290);
  await expect(cards).toHaveCount(0);
  await page.clock.runFor(260);
  const halfway = await front.boundingBox();
  const movingRail = await rail.boundingBox();
  expect(await cabinet.boundingBox()).toEqual(housing);
  expect(halfway.width).toBeCloseTo(face.width);
  expect(halfway.height).toBeCloseTo(face.height);
  expect(halfway.x - face.x).toBeCloseTo(movingRail.x - openRail.x);
  expect(halfway.y - face.y).toBeCloseTo(movingRail.y - openRail.y);
  await page.clock.runFor(320);
  const shut = await front.boundingBox();
  const opening = await drawer.locator("[data-opening]").boundingBox();
  for (const dimension of ["x", "y", "width", "height"])
    expect(shut[dimension]).toBeCloseTo(opening[dimension], 2);
  await expect(drawer.locator("[data-rim]")).toBeHidden();
  await expect(drawer.locator("[data-tray]")).toBeHidden();
  expect(shut.x - face.x).toBeGreaterThan(20);
  expect(face.y - shut.y).toBeGreaterThan(17);
  expect(halfway.x).toBeGreaterThan(face.x + 8);
  expect(halfway.x).toBeLessThan(shut.x - 8);
  expect(shut.width).toBeCloseTo(face.width);
  await page.clock.runFor(100);
  expect(await front.boundingBox()).toEqual(shut);
  expect(await cabinet.boundingBox()).toEqual(housing);
  await page.clock.runFor(830);
  await expect(letters).toHaveCSS("opacity", "0");
  const bar = await drawer.locator("[data-lip]").boundingBox();
  const shaft = await drawer.locator("[data-stem]").boundingBox();
  expect(shaft.width / bar.width).toBeCloseTo(.25, 2);
  expect(shaft.y + shaft.height - bar.y).toBeGreaterThan(.85 * bar.width);
  await page.clock.runFor(750);
  const points = await trace.jsonValue();
  expect(points.length).toBeGreaterThan(160);
  for (let i = 1; i < points.length; i++) {
    const [x, y, width] = points[i], [prevX, prevY, prevWidth] = points[i - 1];
    expect(Math.hypot(x - prevX, y - prevY)).toBeLessThan(2.5);
    expect(width).toBeGreaterThan(6);
    expect(width).toBeLessThanOrEqual(prevWidth + .01);
  }
  await expect(letters).toHaveCSS("opacity", "1");
  await expect(cards).toHaveCount(0);
  await expect(drawer.locator("[data-stem]")).toHaveAttribute("height", "27");
  expect(await intro.boundingBox()).toEqual(before);
  await replay.tap();
  await page.clock.runFor(1050);
  await expect(cards).toHaveCount(3);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.runFor(100);
  await expect(cards).toHaveCount(0);
  await page.reload();
  await expect(page.locator("button.brand")).toBeDisabled();
  await expect(page.locator("[data-drawer]")).toHaveAttribute("transform", /^translate\(16 0\) scale\(1\)/);
}

async function demos(p) {
  await p.goto(base);
  const button = p.locator(".listen"),
    seek = p.locator(".track input");
  const demo = p.locator("#demo h3 a");
  const choose = (i) => p.locator('[data-index="' + i + '"]').click();
  await expect(p.locator("#collection .item")).toHaveCount(5);
  for (const [i, id] of ["voice", "transcribe", "cutout", "clean-audio", "upscale"].entries()) {
    await choose(i);
    await expect(demo).toHaveAttribute("href", "/" + id);
    await expect(p.locator("#position")).toHaveText(i + 1 + " / 5");
    await expect(p.locator("#chooser [aria-pressed=true]")).toHaveCount(1);
    await expect(p.locator("#stage img")).toHaveCount(0);
    const art = p.locator(".art canvas, .compare canvas");
    const pixels = () => art.evaluateAll((nodes) => nodes.map((node) => node.toDataURL()));
    await expect
      .poll(() =>
        art.first().evaluate((canvas) =>
          canvas
            .getContext("2d")
            .getImageData(0, 0, canvas.width, canvas.height)
            .data.some((v) => v),
        ),
      )
      .toBe(true);
    const initial = await pixels();
    if ([2, 4].includes(i)) {
      const slider = p.locator(".compare input");
      await slider.press("End");
      await expect(slider).toHaveAttribute("aria-valuetext", "100% original");
      await slider.press("ArrowLeft");
      await expect(slider).toHaveAttribute("aria-valuetext", "99% original");
      await p.locator("#zoom").click();
      await expect(p.locator(".compare.enlarged")).toBeVisible();
      expect(initial).toHaveLength(2);
      expect(initial[0] === initial[1]).toBe(false);
      await expect(art.first()).toHaveCSS("transform", /matrix\(1.85/);
      await slider.press("Home");
      await expect(slider).toHaveAttribute("aria-valuetext", "0% original");
    } else {
      await button.click();
      await expect.poll(async () => +(await seek.inputValue())).toBeGreaterThan(15);
      await expect(button).toHaveAttribute("data-action", "Pause");
      expect(initial).toHaveLength(1);
      if (i === 3) {
        const at = +(await seek.inputValue());
        await p.getByRole("button", { name: "Cleaned" }).click();
        await expect.poll(async () => +(await seek.inputValue())).toBeGreaterThan(at + 20);
        await expect(button).toHaveAttribute("data-action", "Pause");
        expect((await pixels())[0] === initial[0]).toBe(false);
      } else {
        await expect(p.locator(".lines .lit")).toHaveCount(1);
        await button.click();
        await expect(button).toHaveAttribute("data-action", "Play");
        await seek.click({ position: { x: (await seek.boundingBox()).width * 0.78, y: 15 } });
        await expect(p.locator(".lines span:last-child")).toHaveClass("lit");
        const reduced = await p.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches);
        expect((await pixels())[0] === initial[0]).toBe(i === 0 && reduced);
        await button.click();
      }
    }
  }
  await p.locator('[data-step="1"]').click();
  await expect(demo).toHaveAttribute("href", "/voice");
  await expect(seek).toHaveValue("0");
  await p.locator(".intro a[href='#show-transcribe']").click();
  await expect(demo).toHaveAttribute("href", "/transcribe");
  await p.locator("[popovertarget]").click();
  await expect(p.locator("#device")).toBeVisible();
  await p.keyboard.press("Escape");
  await p.locator("#faq summary").first().click();
  await expect(p.locator("#faq details[open] p")).toBeVisible();
}
async function recovery(p) {
  let abort = true;
  await p.route("**/af_heart-radio.mp3", (r) => (abort ? r.abort() : r.continue()));
  await p.goto(base);
  await p.locator(".listen").click();
  await expect(p.locator("#notice")).toContainText("Try again");
  abort = false;
  await p.locator(".listen").click();
  await expect.poll(async () => +(await p.locator(".track input").inputValue())).toBeGreaterThan(20);
  await p.locator("#chooser button").first().press("ArrowRight");
  await expect(p.locator("#position")).toHaveText("2 / 5");
  await expect(p.locator(".listen")).toHaveAttribute("data-action", "Play");
  await expect(p.locator(".track input")).toHaveValue("0");
  await p.locator("#chooser button").nth(1).press("End");
  await expect(p.locator("#position")).toHaveText("5 / 5");
}
async function setup(p) {
  await p.addInitScript(() =>
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async (t) => (window.copied = t) } }),
  );
  await p.goto(base + "/?test=1#add-chatgpt");
  await expect(p.locator("#addModal")).toBeVisible();
  await expect(p.locator('[data-host="chatgpt"]')).toHaveAttribute("aria-selected", "true");
  await p.locator('[data-copy="mcp"]').click();
  await expect.poll(() => p.evaluate(() => window.copied)).toBe("https://tooldrawer.app/mcp");
  for (const host of ["claude", "agents", "chatgpt", "code"]) {
    await p.locator('[data-host="' + host + '"]').click();
    await expect(p.locator("#panel-" + host)).toBeVisible();
    expect(await p.locator("#addModal").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
  await p.locator('[data-copy="codex"]').click();
  await expect.poll(() => p.evaluate(() => window.copied)).toContain("codex mcp add");
  await p.locator("#addModal [data-close]").click();
  await expect(p).toHaveURL(base + "/?test=1");
  await p.keyboard.press("/");
  await p.locator("#find input").fill("transcribe this youtube link");
  await expect(p.locator("#results a").first()).toHaveAttribute("href", "/youtube");
}
async function voice(p) {
  await p.addInitScript(() => {
    window.Audio = class extends Audio {
      constructor(...args) {
        super(...args);
        window.player = this;
      }
    };
  });
  await p.goto(base);
  await p.locator("#demo h3 a").click();
  await p.locator("#v-playBtn").click();
  await expect(p.locator("#v-playBtn")).toHaveAccessibleName("Pause");
  await p.waitForFunction(() => window.player?.currentTime > 0.08);
  const wait = p.waitForEvent("download");
  await p.locator("#v-wavBtn").click();
  const result = inspectWav(await readFile(await (await wait).path()));
  expect(result.failed).toEqual([]);
  expect(result.ok).toBe(true);
}
async function compare(p, base) {
  const site = p.frameLocator("#web"),
    chat = p.frameLocator("#panel");
  await p.goto(base + "/compare-apps");
  const mobile = p.viewportSize().width < 900;
  const text = "A tiny radio sat on the windowsill. Every morning at seven, it played the sound of the sea.";
  await expect(chat.locator("#v-reader")).toHaveText(text);
  await expect(site.locator("#v-reader")).toHaveText(text);
  await expect(chat.locator("#v-sendBtn")).toBeVisible();
  await chat.locator("#v-playBtn").click();
  await expect(chat.locator("#v-playBtn")).toHaveAccessibleName("Pause");
  await chat.locator("#v-playBtn").click();
  await chat.locator("#v-sendBtn").click();
  await expect(p.locator(".receipt")).toContainText("Shared with this simulated chat");
  await chat.locator("#v-wavBtn").click();
  const wait = p.waitForEvent("download");
  await chat.getByRole("button", { name: "Save via chat app" }).click();
  const result = inspectWav(await readFile(await (await wait).path()));
  expect(result.ok).toBe(true);
  if (mobile) await p.locator("button[data-view=web]").click();
  await site.locator("#v-playBtn").click();
  await expect(site.locator("#v-playBtn")).toHaveAccessibleName("Pause");
  await site.locator("#v-playBtn").click();
  if (mobile) await p.locator("button[data-view=chat]").click();
  for (const id of ["transcribe", "cutout", "clean-audio", "upscale"]) {
    await p.locator("select").selectOption(id);
    await p.waitForURL((url) => url.searchParams.get("tool") === id);
    const selector = '[data-panel="' + id + '"]:not([hidden])';
    await expect(chat.locator(selector)).toBeVisible();
    if (mobile) await p.locator("button[data-view=web]").click();
    await expect(site.locator(selector)).toBeVisible();
    if (mobile) await p.locator("button[data-view=chat]").click();
    for (const frame of [site, chat]) {
      expect(await frame.locator("html").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    }
  }
}

try {
  const mobile = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
  await Promise.all([
    check("drawer logo, tap replay and reduced motion", logo, mobile),
    check("44 tool routes and guides", () => parity(base)),
    check("18 light, dark and width checks", () => widths(browser, base)),
    check("directory filters and reset", checkDirectory),
    check("keyboard search", checkSearch),
    check("web and MCP app desktop", compare),
    check("web and MCP app on phone", compare, mobile),
    check("audio failure, retry and keyboard switching", recovery),
    check("desktop samples", demos),
    check("mobile samples", demos, { ...mobile, colorScheme: "dark", reducedMotion: "reduce" }),
    check("connector and search", setup, { ...mobile, viewport: { width: 320, height: 700 } }),
    check("standalone bundled sample and WAV export", voice),
  ]);
} finally {
  await browser.close();
}
