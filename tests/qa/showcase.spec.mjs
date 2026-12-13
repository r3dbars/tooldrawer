import { test, expect } from "./fixture.mjs";

async function returningVisitor(page) {
  await page.addInitScript(() => localStorage.setItem("td-intro-seen", "1"));
}

test("@showcase returning visitors can search, add and revisit the tour on desktop and mobile", async ({ page }) => {
  await returningVisitor(page);
  const tour = page.getByRole("link", { name: "Take a tour" });
  const search = page.getByRole("searchbox", { name: "Search tools" });
  const add = page.getByRole("link", { name: "Add ToolDrawer", exact: true });
  for (const [width, height] of [[1280, 800], [320, 568]]) {
    await page.setViewportSize({ width, height });
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("ToolDrawer");
    await expect(page.locator(".hero:visible, #story:visible, .invite:visible")).toHaveCount(0);
    await expect(page.locator("[data-open-add]:visible")).toHaveCount(1);
    for (const control of [tour, add, page.locator(".examples"), search, page.locator("#liveGroup a").first()])
      await expect(control).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await add.press("Enter");
    await expect(page.locator("#addModal")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(add).toBeFocused();
    for (const name of ["Pause automatic rotation", "Voice", /Turn a script into a voiceover/, "Play Voiceover"]) {
      await page.keyboard.press("Tab");
      await expect(page.locator(":focus")).toHaveAccessibleName(name);
    }
    await page.keyboard.press("Tab");
    await expect(search).toBeFocused();
    await search.fill("make a voiceover");
    await expect(page.locator("a[data-tool-card]:visible")).toHaveAttribute("href", "/voice");
    await tour.press("Enter");
    await expect(page.locator("#story")).toBeFocused();
    await expect(page.locator(".opening")).toBeInViewport();
    await page.locator(".tools-nav").click();
    await expect(tour).toBeVisible();
    await expect(page.locator(".examples")).toBeInViewport({ ratio: 1 });
    await expect(search).toBeInViewport({ ratio: 1 });
    await expect(search).toHaveValue("make a voiceover");
    await search.press("Enter");
    await expect(page).toHaveURL("/voice");
  }
});

test("@showcase tour and footer support history and direct links after the intro", async ({ page }) => {
  await returningVisitor(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/#drawer");
  const search = page.locator("#toolSearch");
  await expect(search).toBeInViewport();
  await page.locator('.foot a[href="#explainer"]').click();
  await expect(page.locator("#explainer")).toBeInViewport();
  await page.goBack();
  await expect(search).toBeInViewport();
  await page.goForward();
  await expect(page.locator("#explainer")).toBeInViewport();
  await page.reload();
  await expect(page.locator("#explainer")).toBeInViewport();
  await page.goto("/#story");
  await expect(page.locator(".opening")).toBeInViewport();
  await page.goto("/#add-chatgpt");
  await page.reload();
  await expect(page.locator("#panel-chatgpt")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(search).toBeInViewport();
});

test("@showcase tour opens setup for each app on desktop and mobile", async ({ page }) => {
  await returningVisitor(page);
  await page.goto("/");
  await page.locator(".tour").click();
  await page.evaluate(() => scrollTo({ top: 0, behavior: "instant" }));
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

test("@showcase carousel timer advances, pauses and resumes without stealing focus", async ({ page }) => {
  await returningVisitor(page);
  await page.goto("/");
  const carousel = page.locator(".examples");
  const timer = carousel.locator(".demo-timer");
  const selected = carousel.getByRole("tab", { selected: true });
  const clock = () => selected.evaluate(tab => {
    const animation = tab.getAnimations({ subtree: true }).find(a => a.animationName === "demoTimer");
    return animation?.playState;
  });
  await expect(selected).toHaveAccessibleName("Voice");
  await expect.poll(clock).toBe("running");
  await timer.tap();
  await expect(timer).toHaveAccessibleName("Start automatic rotation");
  await expect.poll(clock).toBe("paused");
  await timer.tap();
  await expect.poll(clock).toBe("running");
  await expect(selected).toHaveAccessibleName("Cutout", { timeout: 14000 });
  await expect(selected).not.toBeFocused();
  await selected.press("ArrowRight");
  await expect(selected).toHaveAccessibleName("Clean Audio");
  await expect.poll(clock).toBe("paused");
  await page.locator("#toolSearch").focus();
  await expect.poll(clock).toBe("running");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect.poll(clock).toBe("paused");
  await expect(timer).toHaveAccessibleName("Start automatic rotation");
});

test("@showcase the carousel pauses on navigation and leaves photo slider keys alone", async ({ page }) => {
  await returningVisitor(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/#drawer");
  const carousel = page.getByRole("region", { name: "Try the tools" });
  await expect(carousel.getByRole("button", { name: "Start automatic rotation" })).toBeVisible();
  const tab = name => carousel.getByRole("tab", { name, exact: true });
  await expect(tab("Voice")).toHaveAttribute("aria-selected", "true");
  const open = carousel.getByRole("link");
  const audio = carousel.locator("audio").first();
  await expect(open).toHaveAttribute("href", "/voice");
  await carousel.getByRole("button", { name: "Play Voiceover" }).tap();
  await expect.poll(() => audio.evaluate(el => el.currentTime)).toBeGreaterThan(0);
  await tab("Voice").press("ArrowRight");
  await expect(tab("Cutout")).toBeFocused();
  await expect(tab("Cutout")).toHaveAttribute("aria-selected", "true");
  await expect(audio).toHaveJSProperty("paused", true);
  await expect(open).toHaveAttribute("href", "/cutout");
  const slider = carousel.getByRole("slider");
  await slider.press("ArrowRight");
  await expect(slider).toHaveValue("51");
  await tab("Cutout").press("End");
  await expect(open).toHaveAttribute("href", "/clean-audio");
  await tab("Clean Audio").press("ArrowRight");
  await expect(open).toHaveAttribute("href", "/voice");
  await tab("Clean Audio").tap();
  await open.tap();
  await expect(page).toHaveURL("/clean-audio");
});

test("@showcase @mobile swipe between examples without stealing the photo drag", async ({ page }) => {
  await returningVisitor(page);
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("/");
  const client = await page.context().newCDPSession(page);
  async function drag(locator, from, to) {
    const { x, y, width, height } = await locator.boundingBox();
    const point = fraction => ({ x: x + width * fraction, y: y + height / 2 });
    await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point(from)] });
    await client.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [point(to)] });
    await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  }
  const title = page.locator(".examples h2:visible");
  const search = page.locator("#toolSearch");
  const top = (await search.boundingBox()).y;
  await drag(title, .9, .1);
  const slider = page.getByRole("slider", { name: "Show original photo" });
  await expect(slider).toBeInViewport({ ratio: 1 });
  await drag(slider, .5, .92);
  await expect.poll(() => slider.evaluate(input => input.valueAsNumber)).toBeGreaterThan(80);
  await expect(title).toContainText("background");
  await drag(title, .9, .1);
  await expect(title).toContainText("street noise");
  await expect(page.locator("#liveGroup a").first()).toBeInViewport({ ratio: 1 });
  expect((await search.boundingBox()).y).toBe(top);
  await drag(title, .1, .9);
  await expect(slider).toBeVisible();
});

test("@showcase real audio, background slider and captioned film lead into setup", async ({ page }) => {
  const requests = [];
  page.on("request", r => requests.push(r.url()));
  await page.goto("/");
  expect(requests.filter(url => /\.(mp4|mp3)$/.test(url))).toEqual([]);
  const tab = name => page.getByRole("tab", { name, exact: true });
  await tab("Cutout").click();
  const slider = page.getByRole("slider", { name: "Show original photo" });
  await slider.press("End");
  await expect(slider).toHaveAttribute("aria-valuetext", "100% original");
  await expect.poll(() => page.locator(".wipe img").evaluateAll(images => images.map(i => i.naturalWidth))).toEqual([824, 824]);
  await slider.press("Home");
  await expect(slider).toHaveAttribute("aria-valuetext", "0% original");

  await tab("Clean Audio").click();
  for (const name of ["Original", "Cleaned", "Voiceover"]) {
    if (name === "Voiceover") await tab("Voice").click();
    await page.getByRole("button", { name: "Play " + name, exact: true }).click();
    await expect(page.getByRole("button", { name: "Pause " + name, exact: true })).toBeVisible();
    await expect(page.locator(".sample .playing .transport svg")).toBeHidden();
    await expect.poll(() => page.locator(".playing + audio").evaluate(a => a.currentTime)).toBeGreaterThan(0);
    expect(await page.locator("audio").evaluateAll(els => els.filter(a => !a.paused).length)).toBe(1);
  }
  await page.getByRole("button", { name: /Watch trailer/ }).click();
  await expect(page.locator(".playing")).toHaveCount(0);
  const video = page.locator("#film video");
  await expect.poll(() => video.evaluate(v => v.currentTime)).toBeGreaterThan(0);
  expect(await video.evaluate(v => v.duration)).toBeCloseTo(24, 1);
  expect(await video.evaluate(v => [v.videoWidth, v.videoHeight])).toEqual([1600, 680]);
  await video.evaluate(v => { v.textTracks[0].mode = "showing"; });
  await expect.poll(() => video.evaluate(v => v.textTracks[0].cues?.length)).toBeGreaterThan(5);
  const lines = await video.evaluate(v => Array.from(v.textTracks[0].cues, cue => cue.text));
  expect(lines).toContain("Turn my script into a voiceover.");
  expect(lines).toContain("they answered.");
  await page.locator("#film .install").click();
  await expect(page.locator("#addModal")).toBeVisible();
  await expect(page.locator("#film")).toBeHidden();
  await expect.poll(() => video.evaluate(v => v.paused && v.currentTime === 0)).toBe(true);
  expect(requests.filter(url => url.includes("models.tooldrawer.app"))).toEqual([]);
});

test("@showcase personal agent instructions and handoff to ChatGPT setup", async ({ page }) => {
  await returningVisitor(page);
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("/");
  await page.locator(".tour").click();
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
  await expect(page.locator(".spelling span").last()).toHaveCSS("opacity", "1");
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
  await expect(page.locator(".examples")).toBeInViewport({ ratio: 1 });
  await expect(page.locator("#toolSearch")).toBeInViewport();
  await page.locator(".restart").click();
  await expect(page.locator(".opening")).toBeInViewport();
  await expect(canvas).toBeHidden();
  await expect(page.locator(".tools-nav")).toBeInViewport();
  const count = frames.length;
  await page.reload();
  await expect(page.locator(".hero")).toBeHidden();
  await expect(page.locator(".tour")).toBeInViewport();
  await expect(page.locator("#toolSearch")).toBeInViewport();
  await expect(canvas).toBeHidden();
  expect(frames).toHaveLength(count);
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
  await page.locator(".tour").click();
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
  await page.locator(".tour").click();
  await expect(page.locator("#sound")).toHaveAttribute("aria-pressed","false");
});

test("@showcase reduced motion skips the intro download and four shortcuts open the right setup", async ({ page }) => {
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

test("@showcase a slow intro never blocks setup or starts behind the dialog", async ({ page }) => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route("**/art/minimal/drawer.webp", async route => { await gate; await route.continue(); });
  const request = page.waitForRequest("**/art/minimal/drawer.webp");
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await request;
  try {
    await page.keyboard.press("Tab");
    await expect(page.locator(".home-mark")).toBeFocused();
    await page.locator(".nav .btn").tap();
    await expect(page.locator("#addModal")).toBeVisible();
  } finally {
    release();
  }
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
  await page.route("**/art/minimal/drawer.webp", route => route.abort());
  await page.goto("/");
  await expect(page.locator(".tools-nav")).toBeInViewport();
  await expect(page.locator(".opening")).toBeInViewport();
  await page.locator(".tools-nav").click();
  await expect(page.locator("#toolSearch")).toBeInViewport();
});

test("@showcase seek before play in the tour", async ({ page }) => {
  await returningVisitor(page);
  await page.goto("/");
  await page.locator(".tour").click();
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
