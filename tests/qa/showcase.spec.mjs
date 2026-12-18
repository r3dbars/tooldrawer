import { test, expect, download } from "./fixture.mjs";

// "/" serves the new home. The original home and tour stay at ?classic=1 and
// ?tour=1. The tour drops tour=1 from the URL, so tests that reload use both.
const classic = "/?classic=1";
const classicTour = "/?classic=1&tour=1";

async function returningVisitor(page) {
  await page.addInitScript(() => localStorage.setItem("td-intro-seen", "1"));
}

async function pauseHome(page, path = classic) {
  await page.clock.install({ time: new Date("2026-01-01T12:00:00Z") });
  await page.clock.pauseAt(new Date("2026-01-01T12:01:00Z"));
  await page.goto(path);
}

async function pauseIntro(page) {
  await pauseHome(page, classicTour);
  await expect(page.locator(".word.running")).toBeVisible();
}

async function scrollPausedPage(page, top) {
  // Wait for Chrome to deliver the native scroll before ticking the paused RAF.
  await page.evaluate(top => new Promise(resolve => {
    if (scrollY === top) return resolve();
    window.addEventListener("scroll", () => resolve(), { once: true });
    scrollTo({ top, behavior: "instant" });
  }), top);
  await page.clock.runFor(64);
}

function paintedTiles(canvas) {
  // Sample the painted pixels, so an empty drawer or missing icons fail the test.
  return canvas.evaluate(el => {
    const { width, height } = el;
    const { data } = el.getContext("2d").getImageData(0, 0, width, height);
    const counts = [0, 0, 0];
    for (let p = 0; p < data.length; p += 4) {
      if (data[p+3] < 240) continue;
      const x = (p / 4 % width) / width;
      const [r, g, b] = [data[p], data[p+1], data[p+2]];
      if (x < .35 && b > 200 && g > 100 && r < 140) counts[0]++;
      if (x > .35 && x < .6 && b > 180 && g < 120 && r < 160) counts[1]++;
      // The orange mic capsule rises above the lip before its stand.
      if (x > .6 && r > 250 && g > 85 && g < 93 && b < 35) counts[2]++;
    }
    return counts;
  });
}

test("@showcase returning home opens in place, reveals each app and holds until scroll", async ({ page }) => {
  await returningVisitor(page);
  await pauseHome(page);
  const art = page.locator(".drawer-art");
  const canvas = art.locator(":scope > canvas");
  await expect(canvas).toHaveAttribute("data-painted", "");
  await expect(page.getByRole("searchbox")).toBeEditable();
  const handle = art.getByRole("button", { name: "Nudge drawer" });
  const closed = await handle.boundingBox();
  const visibleTiles = async () => (await paintedTiles(canvas)).map(count => count > 100);
  expect(await visibleTiles()).toEqual([false, false, false]);
  await page.clock.fastForward(710);
  expect((await handle.boundingBox()).y).toBeGreaterThan(closed.y + 15);
  expect(await visibleTiles()).toEqual([true, false, false]);
  await page.clock.fastForward(150);
  expect(await visibleTiles()).toEqual([true, true, false]);
  await page.clock.fastForward(170);
  expect(await visibleTiles()).toEqual([true, true, true]);
  await page.clock.fastForward(300);
  const controls = art.getByRole("button");
  await expect(controls).toHaveCount(4);
  const open = await handle.boundingBox();
  await page.clock.fastForward(5000);
  expect(await handle.boundingBox()).toEqual(open);
  await scrollPausedPage(page, 220);
  await expect(controls).toHaveCount(1);
  await scrollPausedPage(page, 0);
  await expect(controls).toHaveCount(4);
  expect(await handle.boundingBox()).toEqual(open);
});

test("@showcase @mobile a swipe during the opening hands off to scroll without replaying", async ({ page }) => {
  await returningVisitor(page);
  await pauseHome(page);
  const art = page.locator(".drawer-art");
  const controls = art.getByRole("button");
  await expect(controls).toHaveCount(1);
  await page.clock.fastForward(770);
  await expect(controls).toHaveCount(2);
  await scrollPausedPage(page, 220);
  await expect(controls).toHaveCount(1);
  await scrollPausedPage(page, 0);
  await expect(controls).toHaveCount(4);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.reload();
  await expect(controls).toHaveCount(4);
  await scrollPausedPage(page, 220);
  await expect(controls).toHaveCount(4);
});

test("@showcase the three tool icons peek out, then the drawer becomes the first letter", async ({ page }) => {
  await pauseIntro(page);
  const canvas = page.locator(".word canvas");
  await page.clock.fastForward(930);
  const countTiles = () => paintedTiles(canvas);
  for (const count of await countTiles()) expect(count).toBeGreaterThan(100);
  await page.clock.fastForward(640);
  for (const count of await countTiles()) expect(count).toBeGreaterThan(100);
  await page.clock.fastForward(1780);
  await expect(page.locator(".tagline")).toHaveCSS("opacity", "1");
  await page.clock.fastForward(1450);
  await expect(page.locator(".tagline")).toHaveCSS("opacity", "1");
  await expect(page.locator(".word .spelling path").last()).toHaveCSS("opacity", "1");
  const mark = await canvas.boundingBox();
  const first = await page.locator(".word .spelling path").first().boundingBox();
  // The first o tucks under the right end of the crossbar.
  const center = mark.x + mark.width / 2;
  expect(first.x).toBeGreaterThan(center);
  expect(first.x).toBeLessThan(center + mark.width * 71 / 840);
  await page.clock.fastForward(400);
  const exit = await canvas.boundingBox();
  expect(exit.x).toBeCloseTo(mark.x, 1);
  expect(exit.y).toBeCloseTo(mark.y, 1);
  await page.clock.fastForward(440);
  await expect(page.locator(".opening")).toBeVisible();
  await expect(page.locator(".home-mark")).toBeHidden();
  await expect(canvas).toBeHidden();
});

test("@showcase only sound and Skip tour appear in the header until the homepage", async ({ page }) => {
  await pauseIntro(page);
  const nav = page.locator(".mast .nav");
  const sound = nav.getByRole("button", { name: "Sound effects" });
  const skip = nav.getByRole("link", { name: "Skip tour" });
  const checkHeader = async () => {
    await expect(nav.locator(":scope > :visible")).toHaveCount(2);
    await expect(sound).toBeInViewport();
    await expect(skip).toBeInViewport();
    expect((await sound.boundingBox()).x).toBeGreaterThan(page.viewportSize().width / 2);
  };
  await checkHeader();
  await sound.click();
  await expect(sound).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".word.running")).toBeVisible();
  await page.clock.fastForward(5700);
  await expect(page.locator(".opening")).toBeVisible();
  await checkHeader();
  await sound.click();
  await expect(sound).toHaveAttribute("aria-pressed", "false");
  await skip.click();
  await expect(nav.locator(".home-mark .td-wordmark")).toBeVisible();
  await expect(page.locator(".welcome h1")).toHaveText("Give your AI a tool drawer.");
  await expect(sound).toBeHidden();
  await expect(skip).toBeHidden();
});

test("@showcase the title and square drawer icons share rounded outer corners", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(classic + "#story");
  const marks = page.locator(".stage .drawer-t, .stage .app-t");
  await expect(page.locator(".kit .drawer-t")).toHaveCount(1);
  await expect(page.locator(".stage .drawer-t rect")).toHaveCount(0);
  await expect(page.locator(".stage .app-t")).toHaveCount(5);
  for (const mark of await marks.all()) {
    // Hidden SVG roots have no layout. Inspect each symbol in a temporary visible SVG.
    const { width, height, centered, rounded } = await mark.evaluate(el => {
      const svg = el.cloneNode(true);
      document.body.append(svg);
      const path = svg.querySelector("path");
      const t = path.getBBox();
      const rounded = !path.isPointInFill(new DOMPoint(t.x + 1, t.y + 1)) &&
        path.isPointInFill(new DOMPoint(t.x + 5, t.y + 5));
      const pull = svg.querySelector(".td-handle").getBBox();
      svg.remove();
      return { width: t.width, height: t.height, rounded, centered: t.x + t.width/2 === pull.x + pull.width/2 };
    });
    expect(width).toBeGreaterThan(0);
    expect(width).toEqual(height);
    expect(centered).toBe(true);
    expect(rounded).toBe(true);
  }
  await page.locator(".skip").click();
  // The T, l and D have the same corner profile, even at small display sizes.
  const corners = await page.locator(".home-mark .td-wordmark").evaluate(svg => {
    const letters = svg.querySelectorAll(".spelling path");
    return [svg.querySelector(".initial path"), letters[2], letters[3]].map(path => {
      const { x, y } = path.getBBox();
      return [0.5, 1, 3, 6].map(d => path.isPointInFill(new DOMPoint(x + d, y + d)));
    });
  });
  for (const corner of corners) expect(corner).toEqual([false, false, true, true]);
  const mark = page.locator(".home-mark .td-wordmark");
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    // Measure both letters in one frame, even when resize moves the wordmark.
    const [t, d] = await mark.evaluate(svg => [
      svg.querySelector(".initial path"), svg.querySelectorAll(".spelling path")[3],
    ].map(path => path.getBoundingClientRect().toJSON()));
    expect(t.y).toBeCloseTo(d.y, 1);
    expect(t.height).toBeCloseTo(d.height, 1);
  }
});

test("@showcase the tour is optional and a refresh opens the six tools", async ({ page }) => {
  await pauseIntro(page);
  await expect(page.locator(".skip")).toBeInViewport();
  await page.clock.fastForward(5650);
  await expect(page.locator(".opening")).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("td-intro-seen"))).toBeNull();
  await page.reload();
  await expect(page.locator("#liveGroup a")).toHaveCount(6);
  await expect(page.locator("#story")).toBeHidden();
  await page.locator(".tour").click();
  await expect(page.locator("#story")).toBeFocused();
  await page.locator(".skip").press("Enter");
  await expect(page.locator(".welcome h1")).toBeFocused();
  await page.reload();
  await expect(page.locator("#toolSearch")).toBeInViewport();
  await expect(page.locator(".hero, #story").filter({ visible: true })).toHaveCount(0);
});

test("@showcase the sample cuts the repeated phrase from the recording and saves the preview", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/?tour=1");
  await page.locator(".bridge").click();
  const panel = page.locator("#audio-sample");
  const track = panel.locator("audio");
  const cut = panel.locator(".cut-phrase");
  const save = panel.locator(".sample-save");
  await expect(cut).toBeInViewport();
  const instruction = panel.locator(".sample-instruction");
  await expect(instruction).toHaveText("Tap the second line to cut it.");
  await expect(save).not.toHaveAttribute("href");
  await panel.getByRole("button", {name:"Play original"}).click();
  await expect.poll(() => track.evaluate(a => a.currentTime)).toBeGreaterThan(0);
  const samples = () => track.evaluate(async a => [...new Int16Array(await (await fetch(a.src)).arrayBuffer(), 44)]);
  const original = await samples();
  await cut.press("Enter");
  await expect(cut).toHaveAttribute("aria-pressed", "true");
  await expect(instruction).toHaveText("Play the shorter recording.");
  await panel.getByRole("button", {name:"Play edit"}).click();
  await expect.poll(() => track.evaluate(a => a.currentTime)).toBeGreaterThan(0);
  const wav = await download(page, save, /edited-clip\.wav$/);
  expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
  const rate = wav.readUInt32LE(24);
  const edited = Buffer.from(new Int16Array(await samples()).buffer);
  expect(edited.equals(wav.subarray(44))).toBe(true);
  const before = Buffer.from(new Int16Array(original).buffer);
  const join = Math.round(1.63 * rate) * 2;
  const removed = before.length - edited.length;
  expect(removed / (rate * 2)).toBeCloseTo(1.41);
  expect(edited.equals(Buffer.concat([before.subarray(0, join), before.subarray(join + removed)]))).toBe(true);
  expect(edited.some(byte => byte !== 0)).toBe(true);
  await panel.getByRole("button", { name: "Undo cut" }).click();
  await expect(cut).toBeFocused();
  await expect(instruction).toHaveText("Tap the second line to cut it.");
  await expect(save).not.toHaveAttribute("href");
  await expect(track).toHaveJSProperty("paused", true);
  await page.locator("#edit-demo .tour-actions a").click();
  await expect(page).toHaveURL("/edit-audio");
});

test("@showcase @mobile hide the sample address, verify the saved pixels and undo", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/?tour=1");
  await page.locator(".bridge").click();
  await page.locator('.previews [aria-controls="hide-address"]').click();
  const mask = page.getByRole("button", { name: /Hide sample address/ });
  const save = page.locator(".redact-save");
  await expect(mask).toBeInViewport();
  await expect(save).not.toHaveAttribute("href");
  await mask.press("Enter");
  await expect(mask).toHaveAttribute("aria-pressed", "true");
  await expect(save).toHaveAttribute("aria-disabled", "false");
  const png = await download(page, save, /order-8042-redacted\.png$/);
  const pixels = await page.evaluate(async data => {
    const image = new Image();
    image.src = "data:image/png;base64," + data;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(image, 0, 0);
    const mask = ctx.getImageData(430, 234, 390, 52).data;
    const order = ctx.getImageData(216, 104, 240, 42).data;
    return {
      covered: mask.every((channel, i) => channel === [33, 25, 54, 255][i % 4]),
      orderVisible: order.some(channel => channel < 120),
    };
  }, png.toString("base64"));
  expect(pixels).toEqual({ covered: true, orderVisible: true });
  await mask.click();
  await expect(save).not.toHaveAttribute("href");
  await mask.click();
  await page.locator(".restart").click();
  await expect(page.locator(".extra-examples")).toBeHidden();
  await page.locator('.previews [aria-controls="hide-address"]').click();
  await expect(mask).toHaveAttribute("aria-pressed", "false");
  await expect(save).not.toHaveAttribute("href");
  await page.locator("#edit-demo [data-how]").click();
  await page.getByText("How does it find the words?").click();
  await expect(page.locator("#how details[open]")).toContainText("Whisper Tiny");
  await page.getByText("Where does the AI run?").click();
  await expect(page.locator("#how")).toContainText("open weights");
  await page.getByText("Does this use my AI credits?").click();
  await expect(page.locator("#how details[open]").filter({ hasText: "AI credits" })).toContainText("plan’s limits");
  await page.keyboard.press("Escape");
  await page.getByRole("link", { name: "Hide text in my screenshot" }).click();
  await expect(page).toHaveURL("/redact");
  await page.goto(classic);
  await expect(page.locator("#story")).toBeHidden();
});

test("@showcase @mobile three real sample exports and a return to the same home", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(classicTour);
  await expect(page.locator(".hero")).toBeHidden();
  await expect(page.locator(".opening")).toBeVisible();
  await page.locator('.previews [aria-controls="narrate"]').click();
  await page.locator("#seek").press("ArrowRight");
  await page.locator("#voice-choice").selectOption("george");
  const mp3 = await download(page, page.locator("#download-audio"), /george\.mp3$/);
  const original = await page.request.get("/examples/george.mp3");
  expect(mp3.equals(await original.body())).toBe(true);
  await page.locator("#play").click();
  await expect.poll(() => page.locator("#voice audio").last().evaluate(a => a.currentTime)).toBeGreaterThan(0);
  await page.locator('.previews [aria-controls="lemon"]').click();
  await expect.poll(() => page.locator("#voice audio").last().evaluate(a => a.paused)).toBe(true);
  const slider = page.locator(".wipe input");
  await slider.press("ArrowRight");
  await expect(slider).toHaveAttribute("aria-valuetext", "51% original");
  await expect(page.locator("#download-lemon")).toHaveAttribute("href", /^blob:/);
  const png = await download(page, page.locator("#download-lemon"), /lemon\.png$/);
  expect(png.toString("hex", 0, 8)).toBe("89504e470d0a1a0a");
  expect(png[25]).toBe(6); // RGBA
  await page.locator('.previews [aria-controls="receipts"]').click();
  await expect(page.locator("#sum")).toHaveText("$24.75");
  const amount = page.getByLabel("Sun Grove amount in dollars");
  await amount.fill("bad");
  await expect(page.locator(".csv")).not.toHaveAttribute("href");
  await amount.fill("15.00");
  await expect(page.locator("#sum")).toHaveText("$27.25");
  const csv = await download(page, page.locator(".csv"), /lemonade\.csv$/);
  expect(csv.toString()).toMatch(/Sun Grove.*15\.00/);
  await page.locator(".pitch").scrollIntoViewIfNeeded();
  await page.locator(".explore").click();
  await expect(page.locator("#toolSearch")).toBeInViewport();
  const home = await page.locator("#drawer").innerText();
  await page.reload();
  expect(await page.locator("#drawer").innerText()).toEqual(home);
  await page.locator(".tour").click();
  await expect(page.locator(".opening")).toBeVisible();
  await page.locator('.previews [aria-controls="receipts"]').click();
  await expect(page.locator("#sum")).toHaveText("$24.75");
  await page.locator(".skip").click();
  await expect(page.locator("#toolSearch")).toBeVisible();
});

test("@showcase the atelier home shows samples, search and setup, and its Tour link replays the original tour", async ({ page }) => {
  const assets = [];
  page.on("request", req => { if (req.url().includes("/examples/") && req.resourceType() !== "image") assets.push(req.url()); });
  for (const [width, height] of [[1280, 800], [320, 568]]) {
    await page.setViewportSize({ width, height });
    await page.goto("/?atelier=1");
    await expect(page.getByRole("heading", { level: 1 })).toHaveAccessibleName("ToolDrawer");
    await expect(page.locator(".intro")).toContainText("free AI tools powered by open-weight models");
    // The new layout replaces the original tour, drawer canvas and inline search.
    await expect(page.locator("#story, .drawer-art, #toolSearch")).toHaveCount(0);
    const tour = page.getByRole("link", { name: "Play the tour" });
    const find = page.getByRole("button", { name: "Search tools" });
    const add = page.locator(".intro").getByRole("link", { name: "Add to your AI" });
    await expect(tour).toHaveAttribute("href", "/?tour=1");
    await expect(tour).toBeVisible();
    await expect(find).toBeInViewport({ ratio: 1 });
    await expect(add).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);

    await expect(page.locator("#samples")).toHaveText("What you can do");
    await expect(page.locator("#demo article")).toHaveCount(5);
    await expect(page.locator("#demo .try-example").first()).toHaveAttribute("href", "/voice#example");

    await add.press("Enter");
    await expect(page.locator("#addModal")).toBeVisible();
    await expect(page).toHaveURL("/?atelier=1#add-claude");
    await expect(page.locator('#addModal [data-host="claude"]')).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Escape");
    await expect(page.locator("#addModal")).toBeHidden();
    await expect(page).toHaveURL("/?atelier=1");
    await expect(add).toBeFocused();

    await find.click();
    const dialog = page.locator("#find");
    const input = dialog.getByRole("searchbox", { name: "Search tools" });
    await expect(input).toBeFocused();
    const total = Number((await dialog.locator(".browse").innerText()).match(/all (\d+) tools/i)[1]);
    await expect(dialog.locator("#results a")).toHaveCount(total);
    await input.fill("background remover");
    await expect(dialog.locator("#results a")).toHaveCount(1);
    await expect(dialog.locator("#results a").first()).toHaveAttribute("href", "/cutout");
    await input.fill("zzzz");
    await expect(dialog.locator("#results")).toHaveText("No matching tools. Try “audio” or “image”.");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  }
  expect(assets).toEqual([]);

  // Old tour links still open the original tour, and the atelier Tour link replays it.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/#receipts");
  await expect(page.locator("#sum")).toHaveText("$24.75");
  await expect(page.locator("#stage")).toHaveCount(0);
  // A fresh link to the atelier home, independent of the tour document.
  await page.goto("about:blank");
  await page.goto("/?atelier=1#connect");
  await expect(page.locator("#addModal")).toBeVisible();
  await expect(page.locator("#story")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByRole("link", { name: "Play the tour" }).click();
  await expect(page.locator(".opening")).toBeVisible();
  await expect(page.locator(".hero")).toBeHidden();
  await expect(page.locator("#stage")).toHaveCount(0);
  await page.locator(".skip").click();
  // Leaving the tour opens the homepage at the chat's drawer moment.
  await expect(page.locator('#thread .moment[data-tool="drawer"] .td-drawer')).toBeInViewport();
  await expect(page.getByRole("button", { name: "Search tools" })).toBeVisible();
});

test("@showcase the original home lets returning visitors search and connect with no demo playback or media", async ({ page }) => {
  await returningVisitor(page);
  const assets = [];
  page.on("request", req => { if (req.url().includes("/examples/") && req.resourceType() !== "image") assets.push(req.url()); });
  for (const [width, height] of [[1280, 800], [320, 568]]) {
    await page.setViewportSize({ width, height });
    await page.goto(classic);
    const add = page.getByRole("link", { name: "Add to your AI" });
    const search = page.getByRole("searchbox", { name: "Search tools" });
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Give your AI a tool drawer.");
    for (const control of [page.locator(".tour"), add, search])
      await expect(control).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await add.press("Enter");
    await expect(page.locator("#addModal")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(add).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(search).toBeFocused();
    await search.fill("remove background");
    const first = page.locator("#liveGroup a:visible").first();
    await expect(first).toHaveAttribute("href", "/cutout");
    await page.locator("#clearSearch").click();
    await expect(first).toHaveAttribute("href", "/voice");
  }
  expect(assets).toEqual([]);
});

test.describe("@showcase @mobile phone opening", () => {
  test.use({ isMobile: true, hasTouch: true, viewport: { width: 393, height: 852 } });

  test("an initial resize preserves the logo and the chat starts on its own", async ({ page }) => {
    await pauseIntro(page);
    await page.evaluate(() => window.dispatchEvent(new Event("resize")));
    await expect(page.locator(".word.running")).toBeVisible();
    await page.clock.fastForward(5600);
    await expect(page.locator(".opening .type")).toHaveClass(/typing/);
    await page.clock.runFor(3400);
    await expect(page.locator(".opening .answer")).toBeInViewport();
    await expect(page.locator(".bridge")).toBeInViewport();
  });
});

test("@showcase the question types, the reply arrives and scrolling connects the demo", async ({ page }) => {
  await page.goto(classicTour);
  await expect(page.locator(".word.running")).toBeVisible();
  await page.mouse.wheel(0, 30);
  await expect(page.locator(".opening .type")).toHaveClass(/typing/);
  await expect(page.locator(".opening .answer")).toBeHidden();
  await expect(page.locator(".opening .thinking")).toBeVisible();
  await expect(page.locator(".opening .answer")).toBeInViewport();
  await expect(page.locator(".opening .reader")).toContainText("I said the first line twice");
  await expect(page.locator(".opening .file")).toHaveCount(0);
  await expect(page.locator(".connect")).toHaveText("Scroll to try it");
  await expect(page.locator(".bridge")).toBeInViewport({ ratio: .98 });
  await page.mouse.wheel(0, 170);
  await expect(page.locator(".bridge")).toHaveClass(/lit/);
  await expect(page.locator(".connect")).toHaveText("ToolDrawer opens in chat.");
  await page.mouse.wheel(0, 620);
  await expect(page.locator("#story .question")).toHaveCount(1);
  await expect(page.locator("#audio-sample")).toHaveClass(/shown/);
  expect(await page.evaluate(() => localStorage.getItem("td-intro-seen"))).toBeNull();
  await expect(page.locator(".extra-examples")).toBeHidden();
  for (const section of [".examples", ".pitch"]) {
    await page.locator(section).evaluate(el => el.scrollIntoView({ behavior: "instant" }));
    await expect(page.locator(section)).toHaveClass(/shown/);
  }
  await expect(page.locator("#connect .primary")).toBeInViewport();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("td-intro-seen"))).toBe("1");
  await page.locator("#drawer").evaluate(el => el.scrollIntoView({ behavior: "instant" }));
  await expect(page.locator(".tour")).toBeInViewport();
  await expect(page.locator("#toolSearch")).toBeInViewport();
  await page.reload();
  await expect(page.locator("#story")).toBeHidden();
  await expect(page.locator("#toolSearch")).toBeInViewport();
});

test("@showcase @mobile the chat and setup fit through the whole scroll", async ({ page }) => {
  for (const [width, height] of [[320, 568], [390, 844], [1280, 800]]) {
    await page.setViewportSize({ width, height });
    await page.goto(classic + "#story");
    for (const selector of [".opening", "#audio-sample", "#edit-demo", ".examples", ".pitch"]) {
      await page.locator(selector).evaluate(el => el.scrollIntoView({ behavior: "instant" }));
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    }
    for (const id of ["hide-address", "narrate", "lemon", "receipts"]) {
      const button = page.locator('.previews [aria-controls="' + id + '"]');
      await button.click();
      await expect(button).toHaveAttribute("aria-expanded", "true");
      await expect(page.locator("#" + id)).toBeVisible();
      await expect(page.locator(".extra-examples section:visible")).toHaveCount(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      await page.locator(".all-examples").click();
      await expect(button).toBeFocused();
      await expect(page.locator(".extra-examples")).toBeHidden();
    }
    await page.locator(".pitch").scrollIntoViewIfNeeded();
    await expect(page.locator(".pitch")).toHaveClass(/shown/);
    await expect(page.locator(".explore")).toBeInViewport({ ratio: 1 });
    await page.locator("#connect .primary").click();
    await expect(page.locator("#addModal")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("#connect .primary")).toBeFocused();
    await expect(page.locator("#toolSearch")).toBeVisible();
  }
});

test("@showcase direct links, browser history, and footer-only Pro link", async ({ page }) => {
  await page.goto(classic + "#drawer");
  await expect(page.locator("main")).not.toContainText(/\bPro\b/);
  await expect(page.locator("header a[href='/pro'],main a[href='/pro']")).toHaveCount(0);
  await page.locator(".tour").click();
  await expect(page.locator(".opening")).toBeVisible();
  await page.goBack();
  await expect(page.locator("#toolSearch")).toBeVisible();
  await page.goForward();
  await expect(page.locator(".opening")).toBeVisible();
  await page.goto(classic + "#receipts");
  await expect(page.locator("#sum")).toHaveText("$24.75");
  await page.locator(".skip").click();
  await page.locator("footer a[href='/pro']").click();
  await expect(page.locator("h1")).toHaveText("ToolDrawer Pro is coming soon.");
  await expect(page.locator("main")).toContainText("AI models too large to run on your device");
  // The Pro page links to the new home's tool directory link, not to the tour.
  await page.getByText("Explore the free tools").click();
  await expect(page).toHaveURL("/#drawer");
  // The homepage's drawer moment, with its link to every tool.
  const drawer = page.locator('#thread .moment[data-tool="drawer"]');
  await expect(drawer.locator(".td-drawer")).toBeInViewport();
  await expect(drawer.getByRole("link", { name: "All tools", exact: true })).toHaveAttribute("href", "/tools");
  await expect(page.locator("#story, #toolSearch")).toHaveCount(0);
  await page.goto("/cutout");
  await expect(page.locator("main:visible")).toHaveAttribute("data-panel", "cutout");
});

test("@showcase on a failed canvas the tour still works", async ({ page }) => {
  await page.addInitScript(() => { HTMLCanvasElement.prototype.getContext = () => null; });
  await page.goto("/?tour=1");
  await expect(page.locator(".opening")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator('#thread .moment[data-tool="drawer"] .td-drawer')).toBeInViewport();
  await expect(page.getByRole("button", { name: "Search tools" })).toBeVisible();
  // Setup drops the decorative logo canvas and keeps every link working.
  await page.goto("/#add");
  const setup = page.locator("td-add-to-ai");
  await expect(setup.getByRole("heading", { name: "Add to your AI" })).toBeInViewport();
  await expect(setup.locator("canvas")).toBeHidden();
  for (const name of ["ChatGPT", "Claude"]) await setup.getByRole("link", { name: "Add to " + name }).hover();
  await setup.getByRole("link", { name: "Add to ChatGPT" }).focus();
  await page.keyboard.press("Tab");
  await expect(setup.getByRole("link", { name: "Add to Claude" })).toBeFocused();
  await setup.getByRole("button", { name: "Copy URL" }).click();
  expect(await page.evaluate(() => window.copied)).toBe("https://tooldrawer.app/mcp");
});

test("@showcase sound settings are opt-in and resilient to storage failures", async ({ page }) => {
  await page.addInitScript(() => {
    Storage.prototype.getItem = Storage.prototype.setItem = () => { throw Error("blocked"); };
  });
  await page.goto(classic);
  await expect(page.locator("#toolSearch")).toBeVisible();
  await page.locator(".tour").click();
  await expect(page.locator("#sound")).toHaveAttribute("aria-pressed", "false");
  await page.locator("#sound").click();
  await expect(page.locator("#sound")).toHaveAttribute("aria-pressed", "true");
  await page.locator(".skip").click();
  await expect(page.locator("#toolSearch")).toBeVisible();
});

test("@showcase a failed voice sample can be retried", async ({ page }) => {
  await page.route("**/examples/heart.mp3", route => route.abort(), { times: 1 });
  await page.goto(classic + "#voice");
  await page.locator("#play").click();
  await expect(page.locator("#error")).not.toBeEmpty();
  await page.locator("#play").click();
  await expect(page.locator("#play")).toHaveAccessibleName("Pause voiceover");
  await page.locator(".skip").click();
  await expect(page.locator("#voice audio").first()).toHaveJSProperty("paused", true);
});

test("@showcase setup offers a first prompt and keeps the visitor’s place", async ({ page }) => {
  for (const width of [1280, 320]) {
    await page.setViewportSize({ width, height: width > 600 ? 800 : 568 });
    await page.goto(classic + "#connect");
    const setup = page.locator("#connect .primary");
    await setup.click();
    const before = await page.evaluate(() => scrollY);
    const sheet = page.locator(".sheet");
    await expect(sheet.getByRole("heading", {name:"Where do you chat?"})).toBeVisible();
    for (const app of ["ChatGPT", "Claude", "Codex", "Other apps"]) {
      await sheet.getByRole("button", { name: app, exact: true }).click();
      expect(await sheet.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      if (app === "Codex") {
        await sheet.locator('[data-copy="codex"]').click();
        expect(await page.evaluate(() => window.copied)).toBe("codex mcp add tooldrawer --url https://tooldrawer.app/mcp");
      } else if (app === "Other apps") {
        await expect(page.locator("#panel-agents details[open] summary")).toHaveText("Grok Bot");
      } else await expect(sheet.locator("#panel-" + app.toLowerCase())).toBeVisible();
      await sheet.getByRole("button", { name: "Copy prompt", exact: true }).click();
      expect(await page.evaluate(() => window.copied)).toContain("Open ToolDrawer Edit by Words");
      await sheet.locator(".choose-again").click();
    }
    await page.keyboard.press("Escape");
    await expect(page.locator("#addModal")).toBeHidden();
    await expect(setup).toBeFocused();
    expect(await page.evaluate(() => scrollY)).toBe(before);
    await expect(page).toHaveURL(classic + "#connect");
  }
});

test("@showcase example links, setup and a forced replay on a return visit", async ({ page }) => {
  await returningVisitor(page);
  await page.emulateMedia({ reducedMotion:"reduce" });
  await page.goto(classicTour);
  await expect(page.locator(".opening")).toBeVisible();
  await page.locator(".examples").scrollIntoViewIfNeeded();
  await expect(page.locator(".previews")).toBeInViewport();
  await page.locator(".pitch [data-how]").click();
  await page.getByText("What are MCP and MCP apps?").click();
  await expect(page.locator("#how details").filter({ hasText: "What are MCP and MCP apps?" })).toHaveAttribute("open", "");
  await page.keyboard.press("Escape");
  await page.locator(".previews button").last().click();
  await expect(page.locator("#sum")).toBeInViewport();
  await page.locator(".skip").click();
  await page.reload();
  await expect(page.locator("#toolSearch")).toBeInViewport();
  await page.locator(".action-track .btn").click();
  await page.getByRole("button", {name:"Other apps"}).click();
  await page.getByText("ChatGPT Dots", {exact:true}).click();
  await page.getByRole("button", {name:"Show ChatGPT setup"}).click();
  await expect(page.locator("#panel-chatgpt")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.goto(classic + "#add-code");
  await expect(page.locator("#panel-code")).toBeVisible();
  // The one desktop app left beside the terminal commands, as on the homepage.
  await expect(page.locator("#panel-code .app")).toHaveText([/LM Studio/]);
  await page.getByRole("tab", {name: "Code"}).press("ArrowRight");
  await expect(page.locator("#panel-claude")).toBeVisible();
});

test("@showcase personal agent instructions and handoff to ChatGPT setup", async ({ page }) => {
  await returningVisitor(page);
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto(classic);
  await page.goto(classic + "#add-agents");
  await expect(page).toHaveURL(classic + "#add-agents");
  await page.reload();
  const panel = page.getByRole("tabpanel", { name: "Personal agents" });
  await expect(panel).toContainText("Remote HTTPS", { useInnerText: true });
  await panel.getByText("Meta Muse", { exact: true }).click();
  await expect(panel.getByText(/If Muse asks/)).toBeVisible();
  await panel.getByText("ChatGPT Dots", { exact: true }).click();
  await panel.getByRole("button", { name: "Show ChatGPT setup" }).click();
  await expect(page).toHaveURL(classic + "#add-chatgpt");
  await expect(page.getByRole("tab", { name: "ChatGPT" })).toBeFocused();
  await expect(page.locator("#panel-chatgpt")).toBeVisible();
  expect(await page.locator(".sheet").evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
});

test("@showcase the wordmark shrinks and setup takes Tour’s place until scrolling back", async ({ page }) => {
  await returningVisitor(page);
  for (const [width, height] of [[320, 568], [728, 800], [1280, 800]]) {
    await page.setViewportSize({ width, height });
    await page.goto(classic);
    const mark = page.locator(".home-mark .td-wordmark");
    const tour = page.locator(".tour");
    const add = page.locator(".action-track .btn");
    await expect(tour).toBeVisible();
    await expect(add).toHaveText("Add to your AI");
    await expect(add).toHaveCSS("background-color", "rgb(39, 39, 41)");
    await expect(add).toHaveCSS("color", "rgb(255, 255, 255)");
    await expect(add.locator("svg")).toHaveCount(0);
    const initial = await mark.boundingBox();
    // The drawer passes behind the solid toolbar without a purple wash.
    await page.locator(".welcome").evaluate(el => scrollTo({ top: el.offsetHeight * .68, behavior: "instant" }));
    await expect.poll(async () => (await mark.boundingBox()).width).toBeLessThan(initial.width);
    await expect(page.locator(".open-drawer")).toHaveCSS("opacity", "1");
    expect(await page.locator(".mast").evaluate(el => getComputedStyle(el, "::before").backgroundImage)).toBe("none");
    await page.locator("#drawer").evaluate(el => el.scrollIntoView({ behavior: "instant" }));
    await expect.poll(async () => (await mark.boundingBox()).width).toBeLessThan(initial.width * .7);
    await expect(tour).toBeVisible();
    await page.locator("#liveGroup").evaluate(el => el.scrollIntoView({ behavior: "instant" }));
    await expect(tour).toBeHidden();
    const button = await add.boundingBox();
    const bar = await page.locator(".mast").boundingBox();
    const faq = await page.locator('.nav a[href="#faq"]').boundingBox();
    expect(button.y + button.height / 2).toBeCloseTo(bar.y + bar.height / 2, 0);
    expect(faq.x + faq.width).toBeLessThan(button.x);
    await add.click();
    await expect(page.locator("#addModal")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(add).toBeFocused();
    await page.locator('.nav a[href="#faq"]').click();
    await expect(page.locator("#faqTitle")).toBeInViewport();
    await page.locator("#faq summary").first().click();
    await expect(page.locator("#faq details").first()).toHaveAttribute("open", "");
    await page.evaluate(() => scrollTo({ top: document.body.scrollHeight, behavior: "instant" }));
    await expect(add).toBeInViewport({ ratio: 1 });
    await expect(tour).toBeHidden();
    await page.evaluate(() => scrollTo({ top: 0, behavior: "instant" }));
    await expect(tour).toBeVisible();
    await expect.poll(async () => (await mark.boundingBox()).width).toBeCloseTo(initial.width, 0);
  }
});

test("@showcase the fallback drawer responds to each tap, closes on scroll and reopens on return", async ({ page }) => {
  await returningVisitor(page);
  await page.addInitScript(() => Object.defineProperty(window, "ScrollTimeline", { value: undefined }));
  await page.clock.install();
  await page.goto(classic);
  const art = page.locator(".drawer-art");
  const controls = art.getByRole("button");
  await expect(controls).toHaveCount(4);
  await page.clock.fastForward(1250);
  // Sample the painted canvas, independent of hover/focus styles on the hit areas.
  const pixels = () => art.locator("canvas").evaluate(canvas => {
    const sample = document.createElement("canvas");
    sample.width = sample.height = 150;
    const ctx = sample.getContext("2d");
    ctx.drawImage(canvas, 0, 0, 150, 150);
    return sample.toDataURL();
  });
  const open = await pixels();
  for (const control of await controls.all()) {
    await control.tap();
    await page.clock.runFor(175);
    expect(await pixels()).not.toEqual(open);
    await page.clock.runFor(650);
    expect(await pixels()).toEqual(open);
  }
  const scroll = async fraction => {
    await page.locator(".welcome").evaluate((el, fraction) => {
      scrollTo({ top: el.offsetHeight * fraction, behavior: "instant" });
    }, fraction);
    await page.clock.runFor(50);
  };
  await scroll(.23);
  await expect(controls).toHaveCount(1);
  const tucked = await pixels();
  expect(tucked).not.toEqual(open);
  await scroll(.45);
  await expect(controls).toHaveAccessibleName("Nudge drawer");
  // Both positions show only the handle. Wait for the second scroll event to repaint.
  await expect.poll(pixels).not.toEqual(tucked);
  await scroll(0);
  await expect(controls).toHaveCount(4);
  expect(await pixels()).toEqual(open);
  // Changing the motion preference mid-tap should restore the resting pose.
  await controls.first().tap();
  await page.clock.runFor(150);
  expect(await pixels()).not.toEqual(open);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.runFor(60);
  await expect.poll(pixels).toEqual(open);
  await controls.first().press("Enter");
  await scroll(.35);
  expect(await pixels()).toEqual(open);
});
