import { test, expect, download } from "./fixture.mjs";

async function returningVisitor(page) {
  await page.addInitScript(() => localStorage.setItem("td-intro-seen", "1"));
}

async function pauseIntro(page) {
  await page.clock.install({ time: new Date("2026-01-01T12:00:00Z") });
  await page.clock.pauseAt(new Date("2026-01-01T12:01:00Z"));
  await page.goto("/");
  await expect(page.locator(".word.running")).toBeVisible();
}

test("@showcase the three tool icons peek out, then the drawer becomes the first letter", async ({ page }) => {
  await pauseIntro(page);
  const canvas = page.locator(".word canvas");
  await page.clock.fastForward(1190);
  // Sample the painted pixels, so an empty drawer or missing icons fail the test.
  const tiles = await canvas.evaluate(el => {
    const { width, height } = el;
    const { data } = el.getContext("2d").getImageData(0, 0, width, height);
    const counts = [0, 0, 0];
    for (let p = 0; p < data.length; p += 4) {
      if (data[p+3] < 240) continue;
      const x = (p / 4 % width) / width;
      const [r, g, b] = [data[p], data[p+1], data[p+2]];
      if (x < .35 && b > 200 && g > 100 && r < 140) counts[0]++;
      if (x > .35 && x < .6 && b > 180 && g < 120 && r < 160) counts[1]++;
      if (x > .6 && g > 85 && r < 50 && b < g) counts[2]++;
    }
    return counts;
  });
  for (const count of tiles) expect(count).toBeGreaterThan(100);
  await page.clock.fastForward(3070);
  await expect(page.locator(".word .spelling path").last()).toHaveCSS("opacity", "1");
  const mark = await canvas.boundingBox();
  const first = await page.locator(".word .spelling path").first().boundingBox();
  // The first o tucks under the right end of the crossbar.
  const center = mark.x + mark.width / 2;
  expect(first.x).toBeGreaterThan(center);
  expect(first.x).toBeLessThan(center + mark.width * 71 / 840);
  await page.clock.fastForward(1330);
  const landing = await page.locator(".landing-mark").boundingBox();
  const dock = await page.locator(".home-mark > svg").boundingBox();
  for (const key of ["x", "y", "width", "height"])
    expect(Math.abs(landing[key] - dock[key])).toBeLessThan(1);
  await page.clock.fastForward(100);
  await expect(page.locator(".landing-mark")).toHaveCount(0);
  await expect(canvas).toBeHidden();
});

test("@showcase the title, app icons and connection diagrams share a square T", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/#story");
  const marks = page.locator(".home-mark > svg, .stage .drawer-t, .stage .app-t");
  await expect(page.locator(".kit .drawer-t")).toHaveCount(1);
  await expect(page.locator(".stage .drawer-t rect")).toHaveCount(0);
  await expect(page.locator(".stage .app-t")).toHaveCount(4);
  for (const mark of await marks.all()) {
    // Hidden SVG roots have no layout. Inspect each symbol in a temporary visible SVG.
    const { width, height, centered } = await mark.evaluate(el => {
      const svg = el.cloneNode(true);
      document.body.append(svg);
      const t = svg.querySelector("path").getBBox();
      const pull = svg.querySelector(".td-handle").getBBox();
      svg.remove();
      return { width: t.width, height: t.height, centered: t.x + t.width/2 === pull.x + pull.width/2 };
    });
    expect(width).toBeGreaterThan(0);
    expect(width).toEqual(height);
    expect(centered).toBe(true);
  }
  await page.locator(".skip").click();
  const title = page.locator(".home-mark .initial path").first();
  const capital = page.locator(".home-mark .spelling path").nth(3);
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    const t = await title.boundingBox();
    const d = await capital.boundingBox();
    expect(t.y).toBeCloseTo(d.y, 1);
    expect(t.height).toBeCloseTo(d.height, 1);
  }
});

test("@showcase the logo alone does not count as a completed visit", async ({ page }) => {
  await pauseIntro(page);
  await expect(page.locator(".skip")).toBeInViewport();
  await page.clock.fastForward(5900);
  await expect(page.locator(".opening")).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("td-intro-seen"))).toBeNull();
  await page.reload();
  await expect(page.locator(".word.running")).toBeVisible();
  await page.locator(".skip").press("Enter");
  await expect(page.locator(".browse h1")).toBeFocused();
  await page.reload();
  await expect(page.locator("#toolSearch")).toBeInViewport();
  await expect(page.locator(".hero, #story").filter({ visible: true })).toHaveCount(0);
});

test("@showcase @mobile three real sample exports and a return to the same home", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await expect(page.locator(".hero")).toBeHidden();
  await expect(page.locator(".opening")).toBeVisible();
  await page.locator("#voice").scrollIntoViewIfNeeded();
  await page.locator("#seek").press("ArrowRight");
  await page.locator("#voice-choice").selectOption("george");
  const mp3 = await download(page, page.locator("#download-audio"), /george\.mp3$/);
  const original = await page.request.get("/examples/george.mp3");
  expect(mp3.equals(await original.body())).toBe(true);
  await page.locator("#play").click();
  await expect.poll(() => page.locator("#voice audio").last().evaluate(a => a.currentTime)).toBeGreaterThan(0);
  await page.locator(".wipe").scrollIntoViewIfNeeded();
  await expect.poll(() => page.locator("#voice audio").last().evaluate(a => a.paused)).toBe(true);
  const slider = page.locator(".wipe input");
  await slider.press("ArrowRight");
  await expect(slider).toHaveAttribute("aria-valuetext", "51% original");
  await expect(page.locator("#download-lemon")).toHaveAttribute("href", /^blob:/);
  const png = await download(page, page.locator("#download-lemon"), /lemon\.png$/);
  expect(png.toString("hex", 0, 8)).toBe("89504e470d0a1a0a");
  expect(png[25]).toBe(6); // RGBA
  await page.locator("#sum").scrollIntoViewIfNeeded();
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
  await page.locator("#sum").scrollIntoViewIfNeeded();
  await expect(page.locator("#sum")).toHaveText("$24.75");
  await page.locator(".skip").click();
  await expect(page.locator("#toolSearch")).toBeVisible();
});

test("@showcase returning visitors can search and connect with no demo playback or media", async ({ page }) => {
  await returningVisitor(page);
  const assets = [];
  page.on("request", req => { if (req.url().includes("/examples/")) assets.push(req.url()); });
  for (const [width, height] of [[1280, 800], [320, 568]]) {
    await page.setViewportSize({ width, height });
    await page.goto("/");
    const add = page.getByRole("link", { name: "Add to your AI" });
    const search = page.getByRole("searchbox", { name: "Search tools" });
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("What do you want to do?");
    for (const control of [page.locator(".tour"), add, search, page.locator("#liveGroup a").first()])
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
    await page.clock.fastForward(5700);
    await expect(page.locator(".opening .type")).toHaveClass(/typing/);
    await page.clock.runFor(3400);
    await expect(page.locator(".opening .answer")).toBeInViewport();
    await expect(page.locator(".bridge")).toBeInViewport();
  });
});

test("@showcase the question types, the reply arrives and scrolling connects the demo", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".word.running")).toBeVisible();
  await page.mouse.wheel(0, 30);
  await expect(page.locator(".opening .type")).toHaveClass(/typing/);
  await expect(page.locator(".opening .answer")).toBeHidden();
  await expect(page.locator(".opening .thinking")).toBeVisible();
  await expect(page.locator(".opening .answer")).toBeInViewport();
  await expect(page.locator(".connect")).toHaveText("Scroll to connect ToolDrawer");
  await expect(page.locator(".bridge")).toBeInViewport({ ratio: .98 });
  await page.mouse.wheel(0, 170);
  await expect(page.locator(".bridge")).toHaveClass(/lit/);
  await expect(page.locator(".connect")).toHaveText("ToolDrawer connected");
  await page.mouse.wheel(0, 620);
  await expect(page.locator("#again .question")).toHaveClass(/sent/);
  await expect(page.locator("#voice")).toHaveClass(/shown/);
  expect(await page.evaluate(() => localStorage.getItem("td-intro-seen"))).toBeNull();
  for (const section of ["#lemon", "#receipts", ".pitch"]) {
    await page.locator(section).evaluate(el => el.scrollIntoView({ behavior: "instant" }));
    await expect(page.locator(section === ".pitch" ? section : section + " .ask")).toHaveClass(/shown/);
  }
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
    await page.goto("/#story");
    for (const selector of [".opening", "#voice", ".wipe", "#receipts", "#connect"]) {
      await page.locator(selector).evaluate(el => el.scrollIntoView({ behavior: "instant" }));
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    }
    await expect(page.locator(".pitch")).toHaveClass(/shown/);
    await expect(page.locator(".explore")).toBeInViewport({ ratio: 1 });
    await page.locator(".pitch .primary").click();
    await expect(page.locator("#addModal")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator(".mast .btn")).toBeFocused();
    await expect(page.locator("#toolSearch")).toBeVisible();
  }
});

test("@showcase direct links, browser history, and Pro in the footer only", async ({ page }) => {
  await page.goto("/#drawer");
  await expect(page.locator("header a[href='/pro'],main a[href='/pro']")).toHaveCount(0);
  await page.locator(".tour").click();
  await expect(page.locator(".opening")).toBeVisible();
  await page.goBack();
  await expect(page.locator("#toolSearch")).toBeVisible();
  await page.goForward();
  await expect(page.locator(".opening")).toBeVisible();
  await page.goto("/#receipts");
  await expect(page.locator("#sum")).toHaveText("$24.75");
  await page.locator(".skip").click();
  await page.locator("footer a[href='/pro']").click();
  await expect(page.locator("h1")).toContainText("coming soon");
  await page.getByText("Explore the free tools").click();
  await expect(page.locator("#toolSearch")).toBeVisible();
  await page.goto("/cutout");
  await expect(page.locator("main:visible")).toHaveAttribute("data-panel", "cutout");
});

test("@showcase on a failed canvas the tour still works", async ({ page }) => {
  await page.addInitScript(() => { HTMLCanvasElement.prototype.getContext = () => null; });
  await page.goto("/");
  await expect(page.locator(".opening")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("#toolSearch")).toBeVisible();
});

test("@showcase sound settings are opt-in and resilient to storage failures", async ({ page }) => {
  await page.addInitScript(() => {
    Storage.prototype.getItem = Storage.prototype.setItem = () => { throw Error("blocked"); };
  });
  await page.goto("/");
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
  await page.goto("/#voice");
  await page.locator("#play").click();
  await expect(page.locator("#error")).not.toBeEmpty();
  await page.locator("#play").click();
  await expect(page.locator("#play")).toHaveAccessibleName("Pause voiceover");
  await page.locator(".skip").click();
  await expect(page.locator("#voice audio").first()).toHaveJSProperty("paused", true);
});

test("@showcase tour opens setup for each app on desktop and mobile", async ({ page }) => {
  await returningVisitor(page);
  await page.goto("/");
  await page.locator(".tour").click();
  await page.evaluate(() => scrollTo({ top: 0, behavior: "instant" }));
  for (const width of [1280, 320]) {
    await page.setViewportSize({ width, height: width > 600 ? 800 : 568 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width + 1);
    for (const [name, host] of [["ChatGPT", "chatgpt"], ["Claude", "claude"], ["Codex", "code"], ["Grok Bot (experimental)", "agents"]]) {
      await page.goto("/#connect");
      const shortcut = page.getByRole("link", { name: "Add to " + name, exact: true });
      await shortcut.click();
      await expect(page).toHaveURL("/#add-" + host);
      await expect(page.locator("#panel-" + host)).toBeVisible();
      if (host === "agents") {
        await expect(page.locator("#panel-agents details[open] summary")).toHaveText("Grok Bot");
      }
      if (name === "Codex") {
        await expect(page.locator('[data-deeplink="cursor"]')).toHaveAttribute("href", /^cursor:/);
        await expect(page.locator('[data-copy="codex"]')).toBeFocused();
        await page.locator('[data-copy="codex"]').click();
        expect(await page.evaluate(() => window.copied)).toBe("codex mcp add tooldrawer --url https://tooldrawer.app/mcp");
      }
      await page.keyboard.press("Escape");
      await expect(page.locator("#addModal")).toBeHidden();
      await expect(page.locator(".mast .btn")).toBeFocused();
    }
  }
  await page.goto("/#add-code");
  await expect(page.locator("#panel-code")).toBeVisible();
  await page.getByRole("tab", {name: "Code"}).press("ArrowRight");
  await expect(page.locator("#panel-claude")).toBeVisible();
});

test("@showcase personal agent instructions and handoff to ChatGPT setup", async ({ page }) => {
  await returningVisitor(page);
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("/");
  await page.goto("/#connect");
  await page.getByRole("link", { name: "More agents" }).click();
  await expect(page).toHaveURL("/#add-agents");
  await page.reload();
  const panel = page.getByRole("tabpanel", { name: "Personal agents" });
  await expect(panel).toContainText("Remote HTTPS", { useInnerText: true });
  await panel.getByText("Meta Muse", { exact: true }).click();
  await expect(panel.getByText(/If Muse asks/)).toBeVisible();
  await panel.getByText("ChatGPT Dots", { exact: true }).click();
  await panel.getByRole("button", { name: "Show ChatGPT setup" }).click();
  await expect(page).toHaveURL("/#add-chatgpt");
  await expect(page.getByRole("tab", { name: "ChatGPT" })).toBeFocused();
  await expect(page.locator("#panel-chatgpt")).toBeVisible();
  expect(await page.locator(".sheet").evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
});
