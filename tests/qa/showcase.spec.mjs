import { test, expect } from "./fixture.mjs";

async function returningVisitor(page) {
  await page.addInitScript(() => localStorage.setItem("td-intro-seen", "1"));
}

test("@showcase the title, app icons and connection diagrams share a square T", async ({ page }) => {
  await returningVisitor(page);
  await page.goto("/");
  const marks = page.locator(".home-mark svg, .word .initial, .foot .initial, .stage .drawer-t, .stage .app-t");
  await expect(page.locator(".bridge .drawer-t, .device .drawer-t")).toHaveCount(2);
  await expect(page.locator(".stage .drawer-t rect")).toHaveCount(0);
  await expect(page.locator(".stage .app-t")).toHaveCount(4);
  for (const mark of await marks.all()) {
    const { width, height, centered } = await mark.evaluate(el => {
      const t = el.querySelector("path").getBBox();
      const pull = el.querySelector(".td-handle").getBBox();
      return { width: t.width, height: t.height, centered: t.x + t.width/2 === pull.x + pull.width/2 };
    });
    expect(width).toBeGreaterThan(0);
    expect(width).toEqual(height);
    expect(centered).toBe(true);
  }
  const title = page.locator(".word .initial path").first();
  const capital = page.locator(".word .spelling path").nth(3);
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    const t = await title.boundingBox();
    const d = await capital.boundingBox();
    expect(t.y).toBeCloseTo(d.y, 1);
    expect(t.height).toBeCloseTo(d.height, 1);
  }
});

test("@showcase return screen opens setup for each app on desktop and mobile", async ({ page }) => {
  await returningVisitor(page);
  await page.goto("/");
  for (const width of [1280, 320]) {
    await page.setViewportSize({ width, height: width > 600 ? 800 : 568 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width + 1);
    await expect(page.locator(".hero .install")).toBeInViewport({ ratio: 1 });
    for (const [name, host] of [["ChatGPT", "chatgpt"], ["Claude", "claude"], ["Codex", "code"], ["Grok Bot (experimental)", "agents"]]) {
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
      await expect(shortcut).toBeFocused();
    }
  }
  await page.goto("/#add-code");
  await expect(page.locator("#panel-code")).toBeVisible();
  await page.getByRole("tab", {name: "Code"}).press("ArrowRight");
  await expect(page.locator("#panel-claude")).toBeVisible();
});

test("@showcase audio and photo samples lead directly to setup", async ({ page }) => {
  const requests = [];
  page.on("request", r => requests.push(r.url()));
  await page.goto("/");
  expect(requests.filter(url => /\.(mp4|mp3)$/.test(url))).toEqual([]);
  const slider = page.getByRole("slider", { name: "Show original photo" });
  await slider.press("End");
  await expect(slider).toHaveAttribute("aria-valuetext", "100% original");
  await expect.poll(() => page.locator(".wipe img").evaluateAll(images => images.map(i => i.naturalWidth))).toEqual([824, 824]);
  await slider.press("Home");
  await expect(slider).toHaveAttribute("aria-valuetext", "0% original");

  for (const name of ["Voiceover", "Original", "Cleaned"]) {
    await page.getByRole("button", { name: "Play " + name, exact: true }).click();
    await expect(page.getByRole("button", { name: "Pause " + name, exact: true })).toBeVisible();
    await expect(page.locator(".sample .playing .transport svg")).toBeHidden();
    await expect.poll(() => page.locator(".playing + audio").evaluate(a => a.currentTime)).toBeGreaterThan(0);
    expect(await page.locator("audio").evaluateAll(els => els.filter(a => !a.paused).length)).toBe(1);
  }
  await expect(page.locator("video")).toHaveCount(0);
  await page.locator(".nav .btn").click();
  await expect(page.locator("#addModal")).toBeVisible();
  await expect(page.locator(".playing")).toHaveCount(0);
  expect(requests.filter(url => url.includes("models.tooldrawer.app"))).toEqual([]);
});

test("@showcase personal agent instructions and handoff to ChatGPT setup", async ({ page }) => {
  await returningVisitor(page);
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("/");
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

test("@showcase first visit docks the drawer before typing and reveals navigation at the pitch", async ({ page }) => {
  const frames = [];
  page.on("request", req => { if (req.url().endsWith("/art/minimal/drawer.webp")) frames.push(req.url()); });
  await page.goto("/");
  const canvas = page.locator(".word canvas");
  const toolbar = page.locator(".tools-nav, .mast #sound, .mast .btn");
  await expect(canvas).toBeVisible();
  await expect(page.locator(".hero")).toHaveCSS("background-color", "rgb(84, 33, 226)");
  await expect(page.locator(".nav :visible, .hero button:visible, .hero a:visible, .opening:visible")).toHaveCount(0);
  await expect(page.locator(".opening")).not.toHaveClass(/intro|ready/);
  await expect(page.locator(".spelling path").last()).toHaveCSS("opacity", "1");
  await expect(canvas).toBeHidden();
  await expect(page.locator(".home-mark")).toBeInViewport();
  await expect(page.locator(".opening .type")).toHaveClass(/typing/);
  await expect(page.locator(".opening .answer")).toBeHidden();
  await expect(page.locator(".opening")).toHaveClass(/ready/);
  await expect(page.locator(".connect")).toHaveText("Scroll to connect ToolDrawer");
  await expect(page.locator(".bridge")).toBeInViewport({ratio:.98});
  for (const item of await toolbar.all()) await expect(item).toBeHidden();
  await page.locator(".bridge").click();
  await expect(page.locator(".connect")).toHaveText("ToolDrawer connected");
  await expect(page.locator("#voice")).toHaveClass(/shown/);
  await page.locator("#voice-choice").selectOption("george");
  await page.locator("#play").click();
  await expect.poll(() => page.locator("#voice audio").last().evaluate(a => a.currentTime)).toBeGreaterThan(0);
  await page.locator(".compare").click();
  await expect(page.locator(".compare")).toHaveText("Show cutout");
  await expect(page.locator("#download-lemon")).toHaveAttribute("href", /^blob:/);
  await expect(page.locator(".csv")).toHaveAttribute("href", /^data:text\/csv/);
  await expect(page.locator(".tools-nav")).toBeHidden();
  await page.locator(".pitch h2").scrollIntoViewIfNeeded();
  await expect(page.locator(".pitch h2")).toBeInViewport();
  for (const item of await toolbar.all()) await expect(item).toBeInViewport();
  await expect(page.locator("#intro")).toHaveCount(0);
  await expect(page.locator("#sound")).toHaveText("");
  await page.locator(".nav .btn").click();
  await expect(page.locator("#addModal")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.locator(".tools-nav").click();
  await expect(page.locator("#toolSearch")).toBeInViewport();
  await page.locator(".restart").click();
  await expect(page.locator(".opening")).toBeInViewport();
  await expect(canvas).toBeHidden();
  await expect(page.locator(".tools-nav")).toBeInViewport();

  await page.reload();
  await expect(page.locator(".hero .install")).toBeInViewport();
  await expect(page.locator(".tools-nav")).toBeInViewport();
  await expect(canvas).toBeHidden();
  await expect(page.locator(".word .initial")).toBeVisible();
  await expect(page.locator(".word .spelling path")).toHaveCount(9);
  await expect(page.locator(".home-mark .td-handle")).toBeVisible();
  expect(frames).toHaveLength(0);
});

test("@showcase @iphone Duo chat clears the purple intro from the viewport edges", async ({ page }) => {
  // The screenshot has a 1127 × 1711 content area, with ~2.95 pixels per CSS pixel.
  await page.setViewportSize({ width: 382, height: 580 });
  await page.goto("/");
  await expect(page.locator(".word.running")).toBeVisible();
  const cover = page.locator(".hero");
  // Safari can keep tinting its bars from a fixed cover even after it is clipped.
  await expect(cover).toHaveCSS("position", "absolute");
  expect(await cover.boundingBox()).toMatchObject({ x: 0, y: 0, width: 382, height: 580 });
  await expect(page.locator(".opening")).toHaveClass(/ready/);
  for (const selector of ["html", "body", ".mast", "#story"])
    await expect(page.locator(selector)).toHaveCSS("background-color", "rgb(241, 236, 255)");
  await expect(page.locator(".bridge")).toBeInViewport({ratio:.99});
  await expect(page.locator(".connect")).toHaveText("Scroll to connect ToolDrawer");
  await expect(page.locator(".tools-nav")).toBeHidden();
});

test("@showcase scrolling the short phone intro skips straight to chat and connects on scroll", async ({ page }) => {
  await page.setViewportSize({width:320,height:568});
  await page.goto("/");
  await expect(page.locator(".word canvas")).toBeVisible();
  await page.evaluate(() => scrollTo({top:16, behavior:"instant"}));
  await expect(page.locator(".opening")).toHaveClass(/ready/);
  await expect(page.locator(".connect")).toHaveText("Scroll to connect ToolDrawer");
  await page.evaluate(() => scrollTo({top:175, behavior:"instant"}));
  await expect(page.locator(".connect")).toHaveText("ToolDrawer connected");
  await expect(page.locator(".tools-nav")).toBeHidden();
  await page.locator("#toolSearch").focus();
  await expect(page.locator(".tools-nav")).toBeInViewport();
});

test("@showcase uses native speed controls and remembers sound in Voice", async ({ page }) => {
  await returningVisitor(page);
  await page.addInitScript(() => localStorage.setItem("td-finish", JSON.stringify(["tactile",true])));
  await page.goto("/");
  await expect(page.locator("[data-mode], .speed-dial")).toHaveCount(0);
  await expect(page.locator("#sound")).toHaveAttribute("aria-pressed","false");
  await page.locator("#sound").tap();
  await page.locator('[data-take="heart"]').tap();
  await page.locator("#listen").tap();
  const track = page.locator(".instrument audio").last();
  await expect.poll(() => track.evaluate(a => a.currentTime)).toBeGreaterThan(0);
  await expect(track).toHaveJSProperty("paused", false);
  await page.locator("#sample-speed").selectOption("1.25");
  await expect(track).toHaveJSProperty("playbackRate", 1.25);
  await page.locator("#listen").tap();
  await expect(page.locator("#sample-speed")).toHaveValue("1.25");
  await expect(page.locator(".get-track")).toHaveAttribute("download", "heart.mp3");
  await page.goto("/voice");
  await expect(page.locator("#sound")).toHaveAttribute("aria-pressed","true");
  await page.locator("#sound").tap();
  await expect(page.locator("[data-mode], .speed-dial")).toHaveCount(0);
  await page.locator("#v-speed").selectOption("1.25");
  await expect(page.locator("#v-speed")).toHaveValue("1.25");
  await expect(page.locator("#v-speed")).toBeVisible();
  await page.goto("/");
  await expect(page.locator("#sound")).toHaveAttribute("aria-pressed","false");
});

test("@showcase reduced motion skips the intro and four shortcuts open the right setup", async ({ page }) => {
  const requests = [];
  page.on("request", r => requests.push(r.url()));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("/");
  const shortcuts = page.locator(".hosts [data-app]");
  await expect(shortcuts).toHaveText(["ChatGPT", "Claude", "Codex", "Grok Bot"]);
  for (const [i, host] of ["chatgpt", "claude", "code", "agents"].entries()) {
    const shortcut = shortcuts.nth(i);
    const app = await shortcut.getAttribute("data-app");
    const { width, height } = await shortcut.boundingBox();
    expect(Math.min(width, height)).toBeGreaterThanOrEqual(44);
    await shortcut.press("Enter");
    await expect(page).toHaveURL("/#add-" + host);
    await expect(page.locator("#panel-" + host)).toBeVisible();
    if (host === "agents") {
      await expect(page.locator("#panel-agents details[open] summary")).toHaveText(app);
      await expect(page.locator("#panel-agents :focus")).toHaveText(app);
    }
    if (host === "code") {
      const copy = page.locator('[data-copy="codex"]');
      await expect(copy).toBeFocused();
      await copy.tap();
      expect(await page.evaluate(() => window.copied)).toBe("codex mcp add tooldrawer --url https://tooldrawer.app/mcp");
    }
    await page.keyboard.press("Escape");
    await expect(shortcut).toBeFocused();
  }
  expect(requests.filter(url => url.endsWith("/art/minimal/drawer.webp"))).toEqual([]);
});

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
  await expect(page.locator(".spelling path").last()).toHaveCSS("opacity", "1");
  const mark = await canvas.boundingBox();
  const first = await page.locator(".spelling path").first().boundingBox();
  // The first o tucks under the right end of the crossbar.
  const center = mark.x + mark.width / 2;
  expect(first.x).toBeGreaterThan(center);
  expect(first.x).toBeLessThan(center + mark.width * 71 / 840);
  await page.clock.fastForward(1330);
  const landing = await page.locator(".landing-mark").boundingBox();
  const dock = await page.locator(".home-mark svg").boundingBox();
  for (const key of ["x", "y", "width", "height"])
    expect(Math.abs(landing[key] - dock[key])).toBeLessThan(1);
  await page.clock.fastForward(100);
  await expect(page.locator(".landing-mark")).toHaveCount(0);
  await expect(canvas).toBeHidden();
});

test("@showcase a paused intro never blocks setup or starts behind the dialog", async ({ page }) => {
  await pauseIntro(page);
  await page.keyboard.press("Tab");
  await expect(page.locator(".home-mark")).toBeFocused();
  await page.clock.resume();
  await page.locator(".nav .btn").tap();
  await expect(page.locator("#addModal")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".word canvas")).toBeHidden();
  await expect(page.locator(".tools-nav")).toBeInViewport();
});

test("@showcase failed sample recovers on retry and plays", async ({ page }) => {
  await page.route("**/examples/spot.mp3", route => route.abort(), { times: 1 });
  await page.goto("/");
  const play = page.getByRole("button", { name: "Play Voiceover", exact: true });
  await play.click();
  await expect(page.locator("#playbackError")).toContainText("Try again");
  await play.click();
  await expect(page.locator("#playbackError")).toBeEmpty();
  await expect(page.getByRole("button", { name: "Pause Voiceover", exact: true })).toBeVisible();
  await expect.poll(() => play.or(page.getByRole("button", { name: "Pause Voiceover", exact: true })).evaluate(el => el.nextElementSibling.currentTime)).toBeGreaterThan(0);
});

test("@showcase keyboard visits the four shortcuts in order and focus returns after a tap", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await page.locator(".nav .btn").focus();
  for (const app of ["ChatGPT", "Claude", "Codex", "Grok Bot"]) {
    await page.keyboard.press("Tab");
    await expect(page.locator(`.hosts [data-app="${app}"]`)).toBeFocused();
  }
  await page.keyboard.press("Tab");
  await expect(page.locator(".more-agents")).toBeFocused();

  const chat = page.locator('.hosts [data-app="ChatGPT"]');
  // Simulate a browser that does not focus the button on pointer down.
  await chat.evaluate(el => el.addEventListener("mousedown", e => e.preventDefault(), { once: true }));
  await chat.tap();
  await expect(page.locator("#panel-chatgpt")).toBeVisible();
  for (const key of ["Tab", "Shift+Tab"]) {
    for (let count = 0; count < 10; count++) {
      await page.keyboard.press(key);
      await expect(page.locator("#addModal :focus")).toHaveCount(1);
    }
  }
  await page.keyboard.press("Escape");
  await expect(chat).toBeFocused();
});

test("@showcase sound effects stay opt-in and work without persistent storage", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => {
    Object.defineProperty(window, "localStorage", { get() { throw new DOMException("Blocked", "SecurityError"); } });
    window.cues = [];
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function(...args) {
      window.cues.push(this.buffer.getChannelData(0).some(v => Math.abs(v) > .005));
      return start.apply(this,args);
    };
  });
  await page.goto("/");
  await page.locator('[data-take="heart"]').tap();
  expect(await page.evaluate(() => window.cues)).toEqual([]);
  await page.locator("#sound").tap();
  await page.locator('[data-take="nova"]').tap();
  expect(await page.evaluate(() => window.cues)).toEqual([true,true,true,true]);
  await page.locator("#sound").tap();
  await page.locator('[data-take="heart"]').tap();
  expect(await page.evaluate(() => window.cues)).toHaveLength(4);
});

test("@showcase a failed intro leaves the chat and navigation usable", async ({ page }) => {
  await page.addInitScript(() => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (...args) {
      return this.closest(".word") ? null : getContext.apply(this, args);
    };
  });
  await page.goto("/");
  await expect(page.locator(".tools-nav")).toBeInViewport();
  await expect(page.locator(".opening")).toBeInViewport();
  await page.locator(".tools-nav").click();
  await expect(page.locator("#toolSearch")).toBeInViewport();
});

test("@showcase seek before play on the return page", async ({ page }) => {
  await returningVisitor(page);
  await page.goto("/");
  for (const [range,play,track] of [
    [".peaks input", "#listen", ".instrument audio"],
    ["#seek", "#play", "#voice audio"],
  ]) {
    await page.locator(range).evaluate(el => {
      el.value = "500";
      el.dispatchEvent(new Event("input", {bubbles:true}));
    });
    const audio = page.locator(track).first();
    expect(await audio.evaluate(el => el.currentTime)).toBeGreaterThan(1);
    await page.locator(play).click();
    await expect.poll(() => audio.evaluate(el => !el.paused && el.currentTime >= .45 * el.duration)).toBe(true);
    await page.locator(play).click();
  }
});
