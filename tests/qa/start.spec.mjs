import { test, expect } from "@playwright/test";
import { websiteApps } from "../../src/website.js";

// Reduced motion opens the plain page. This address asks for the full one.
const FULL = "/#first";
const ready = async (page, url = "/#second") => {
  await page.goto(url);
  await expect(page.locator("section.ch")).toHaveCount(13);
};

const expectFocusInView = async control => {
  await expect(control).toBeFocused();
  await expect.poll(() => control.evaluate(el => {
    const box = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  }), { message: String(control) + " must clear the fixed header" }).toBe(true);
};

for (const height of [568, 225]) {
  test(`@site narrow homepage keeps controls and labels in view at 320×${height}`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await ready(page, FULL);
    await expect(page.locator("#pull")).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await expect(page.locator("#end-tools a")).toHaveCount(8);
    // A stable scrollbar gutter can reserve part of the 320px viewport.
    // Controls must fit in the space actually available to the page.
    const layout = await page.evaluate(() => {
      const root = document.documentElement;
      return { viewport: innerWidth, width: root.getBoundingClientRect().width,
        page: root.scrollWidth, body: document.body.clientWidth, content: document.body.scrollWidth };
    });
    expect(layout.viewport).toBe(320);
    expect(layout.width).toBeLessThanOrEqual(layout.viewport);
    expect(layout.page).toBe(layout.width);
    expect(layout.body).toBe(layout.width);
    expect(layout.content).toBe(layout.width);
    const clipped = await page.locator(
      "#mascot, .transcribe .or, .ch button, .ch a[href], #end-tools a > span"
    ).evaluateAll(nodes => nodes.filter(el => {
      const rect = el.getBoundingClientRect();
      return rect.width && (rect.left < -0.5 || rect.right > document.documentElement.getBoundingClientRect().right + 0.5);
    }).map(el => el.id || el.className || el.innerText));
    expect(clipped).toEqual([]);
    for (const selector of [".voice .listen", ".transcribe .hear", ".clean .pick:last-child", ".end .catalog"]) {
      const control = page.locator(selector).first();
      await control.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
      await control.focus();
      await expectFocusInView(control);
    }
  });
}

for (const failed of ["no scripts", "tour offline"]) {
  test(`@site homepage keeps featured tools, directory and setup links with ${failed}`, async ({ browser, baseURL }) => {
    const context = await browser.newContext({ javaScriptEnabled: failed !== "no scripts", baseURL });
    try {
      const page = await context.newPage();
      await page.route("**/tour.js?*", route => route.abort());
      await page.goto("/");
      await expect(page.locator("#gate")).toBeHidden();
      await expect(page.locator("#pull")).toBeHidden();
      await expect(page.locator("#tools li a")).toHaveCount(8);
      await expect(page.locator("#tools .catalog")).toHaveAttribute("href", "/tools");
      await expect(page.locator('#setup-links a[href^="/install#"]')).toHaveCount(3);
      await page.locator('#tools a[href="/transcribe"]').click();
      await expect(page).toHaveURL(/\/transcribe$/);
    } finally { await context.close(); }
  });
}

for (const [width, height] of [[320, 640], [390, 844], [1280, 800]]) {
  test(`@site directory, founder and setup at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await ready(page);
    await page.evaluate(() => document.fonts.ready);
    const hero = page.locator(".hero .name"), title = page.locator(".hero h1");
    const [name, heading] = await Promise.all([hero.boundingBox(), title.boundingBox()]);
    if (width < 700) expect(heading.y).toBeGreaterThan(name.y + name.height);
    await expect(title).toContainText(width < 700 ? "phone" : "tablet", { useInnerText: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await page.locator("#pull").click();
    await expect(page.locator("#pull")).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Escape");
    await expect(page.locator("#pull")).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("#justin h2")).toHaveText("Hi, I’m Justin.");
    await expect(page.locator("#justin .card")).toHaveCount(5);
    await expect(page.locator("#justin .card.last")).toContainText(/easy for\severyone/);
    await expect(page.locator("#justin .links a")).toHaveCount(3);
    await expect(page.locator("#mascot img")).toHaveAttribute("alt", /Justin/);
    await page.locator("#justin").evaluate(el => el.scrollIntoView({ behavior: "instant" }));
    await page.locator("#mascot img").evaluate(img => img.decode());
    await expect(page.locator("#justin .card.first")).toHaveCSS("opacity", "1");
    for (const id of ["chatgpt", "claude", "code"]) {
      await page.goto("/#add-" + id);
      const button = page.locator("#add-" + id + " > .front");
      await expect(button).toHaveAttribute("aria-expanded", "true");
      // On a short phone the steps fill the screen above the open drawer handle.
      await expect(page.locator("#add-" + id + " .steps li").first()).toBeInViewport();
      expect((await button.boundingBox()).height).toBeGreaterThanOrEqual(44);
    }
  });
}

const card = (page, i, part = .5) => page.locator("#justin").evaluate((el, k) => scrollTo({ top: el.getBoundingClientRect().top + scrollY + k / 5 * (el.offsetHeight - innerHeight), behavior: "instant" }), i + part);

for (const [width, height] of [[320, 640], [390, 844], [1280, 640], [1440, 900]]) {
  test(`@site founder cards fill the screen one at a time at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await ready(page, "/#justin");
    await page.evaluate(() => document.fonts.ready);
    const cards = page.locator("#justin .card"), go = page.locator("#justin .try");
    for (const i of [0, 1, 2, 3, 4, 1]) {
      await card(page, i);
      for (let j = 0; j < 5; j++) await expect(cards.nth(j)).toHaveCSS("opacity", i === j ? "1" : "0");
      // The picture keeps some room above the words, and he never stands on them.
      const box = await cards.nth(i).boundingBox();
      expect(box.y).toBeGreaterThan(i ? 160 : 200);
      expect(box.y + box.height).toBeLessThanOrEqual(height);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
    }
    await card(page, 4);
    await expect(go).not.toHaveClass(/off/);
    const [at, words] = await Promise.all([go.boundingBox(), cards.nth(4).boundingBox()]);
    expect(at.height).toBeGreaterThanOrEqual(24);
    expect(at.y + at.height).toBeLessThanOrEqual(words.y);
    await go.click();
    await expect(page.locator("#tools")).toBeInViewport();
  });
}

test("@site founder makes an entrance once, and never makes a fast reader wait", async ({ page }) => {
  await ready(page, "/#justin");
  const asked = page.locator("#justin .asked"), first = page.locator("#justin .card.first"), down = () => page.locator("#mascot").evaluate(el => parseFloat(getComputedStyle(el).getPropertyValue("--down")));
  await expect(asked).toHaveCSS("opacity", "0", { timeout: 9000 });
  await expect(first).toHaveCSS("opacity", "1");
  expect(Math.abs(await down())).toBeLessThan(1);
  // Straight to a later card on a fresh page: no entrance there, and he is simply standing beside it.
  await page.reload();
  await card(page, 2);
  await expect(page.locator("#justin .card").nth(2)).toHaveCSS("opacity", "1", { timeout: 2000 });
  expect(Math.abs(await down())).toBeLessThan(1);
  await card(page, 0);
  await expect(first).toHaveCSS("opacity", "1", { timeout: 2000 });
  await expect(asked).toHaveCSS("opacity", "0");
});

test("@site founder plays along with each picture", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await ready(page, "/#justin");
  // How much of his own picture is orange (the cube he caught, or the photo behind him), and how much of its left edge is lit (his raised arm).
  const look = () => page.locator("#mascot canvas").evaluate(el => {
    const d = el.getContext("2d").getImageData(0, 0, 240, 222).data; let hot = 0, arm = 0;
    for (let i = 0; i < d.length; i += 4) { if (d[i] > 200 && d[i + 2] < 90) hot++; if ((i / 4) % 240 < 38 && i / 960 < 130 && d[i + 2] > 60) arm++; }
    return { hot, arm };
  });
  await card(page, 1);
  await expect.poll(async () => (await look()).hot, { timeout: 9000 }).toBeGreaterThan(80); // the cube lands in his hands
  await card(page, 2);
  await expect.poll(async () => (await look()).hot, { timeout: 4000 }).toBe(0); // and stays behind when the card changes
  await card(page, 3);
  await expect(page.locator("#justin .card").nth(3)).toHaveCSS("opacity", "1");
  await expect.poll(async () => (await look()).hot, { timeout: 12000, intervals: [100] }).toBeGreaterThan(4000); // left alone, he works through all three
  const box = await page.locator("#justin .frame").boundingBox();
  await page.mouse.move(box.width * .16, box.height * .33); await page.waitForTimeout(900); // the voice page takes him out of the photo
  await expect.poll(async () => { await page.mouse.move(box.width * .565 + Math.random() * 4, box.height * .33); return (await look()).hot; }, { timeout: 6000, intervals: [100] }).toBeGreaterThan(4000); // pointing at the photo puts him in one
  await card(page, 4);
  await expect.poll(async () => { const { hot, arm } = await look(); return hot === 0 && arm > 150; }, { timeout: 6000 }).toBe(true); // he points at the button
});

test("@site founder pictures can be picked up and pointed at", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await ready(page, "/#justin");
  const frame = page.locator("#justin .frame"), cursor = () => frame.evaluate(el => el.style.cursor);
  await card(page, 3, .8);
  await expect(page.locator("#justin .card").nth(3)).toHaveCSS("opacity", "1");
  await expect.poll(async () => { await page.mouse.move(720 + Math.random(), 260); return cursor(); }).toBe("grab");
  await page.mouse.down();
  await page.mouse.move(900, 300, { steps: 6 });
  await expect.poll(cursor).toBe("grabbing");
  await page.mouse.up();
  await expect.poll(cursor).not.toBe("grabbing");
  await card(page, 1);
  await expect.poll(async () => { await page.mouse.move(600 + Math.random(), 300); return cursor(); }).toBe("pointer");
});

test("@site founder cards can be reached with the keyboard and read without motion", async ({ page }) => {
  await ready(page, "/#justin");
  await page.locator("#justin .links a").first().focus();
  await expect(page.locator("#justin .card.last")).toHaveCSS("opacity", "1");
  await expect(page.locator("#justin .links a").first()).toBeInViewport();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.reload();
  for (const each of await page.locator("#justin .card").all()) {
    await each.scrollIntoViewIfNeeded();
    await expect(each).toHaveCSS("opacity", "1");
    await expect(each.locator("canvas")).toBeVisible();
  }
  await page.locator("#justin .try").click();
  await expect(page.locator("#tools")).toBeInViewport();
});

test("@site founder mascot responds to a wave, a double click and keyboard fan control", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await ready(page, "/#justin");
  await expect(page.locator("#mascot.ready")).toBeInViewport();
  const wave = page.getByRole("button", { name: "Wave to Justin" });
  const response = page.locator("#justin .response");
  await wave.click();
  await expect(response).toHaveText("Hey, thanks for stopping by!");
  await wave.dblclick();
  await expect(response).toHaveText("Right back at you!");
  await page.getByRole("button", { name: "Spin the graphics card fans" }).press("Enter");
  await expect(response).toHaveText("Fans at full speed!");
});

test("@site one drawer in the questions rattles, and Justin pops out of it and waves", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  // Straight to the questions, past his own section, so his picture has to load for the drawer alone.
  await ready(page, "/#questions");
  await page.locator("#questions").evaluate(el => scrollTo({ top: el.getBoundingClientRect().top + scrollY + (el.offsetHeight - innerHeight) * .85, behavior: "instant" }));
  const front = page.locator("#q-justin .front"), him = page.locator("#q-justin canvas"), says = page.locator("#q-justin .says");
  await expect(him).toBeHidden();
  const seen = new Set();
  await expect.poll(async () => seen.add(await front.evaluate(el => el.style.transform)).size, { timeout: 9000, intervals: [40] }).toBeGreaterThan(3); // it rattles
  await front.click();
  // Pixels at the right end of his picture, where only a raised hand gets.
  const hand = () => him.evaluate(el => { const d = el.getContext("2d").getImageData(192, 40, 48, 60).data; let n = 0; for (let i = 3; i < d.length; i += 4) n += d[i] > 0; return n; });
  await expect.poll(hand, { timeout: 5000, intervals: [60] }).toBeGreaterThan(150);
  await expect(says).toHaveAttribute("data-size", "3");
  await expect(says).toHaveText("You found me.");
  await expect.poll(hand, { timeout: 6000 }).toBeLessThan(20);
  await front.click();
  await expect(him).toBeHidden();
});

test("@site first visit can be skipped and the opening can be replayed", async ({ page }) => {
  await ready(page, "/");
  await page.locator("#skip").click();
  await expect(page.locator("#gate")).toBeHidden();
  await page.locator("#open .pitch .btn.hi").click();
  await expect(page.locator("#tools h2")).toBeInViewport();
  await page.locator("#again").click();
  await expect(page.locator("#enter")).toBeVisible();
});

test("@site @keyboard skipping the first visit hands focus to the drawer button", async ({ page }) => {
  await ready(page, "/");
  await expect(page.locator("#enter")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.locator("#quiet")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator("#gate")).toBeHidden();
  await expectFocusInView(page.locator("#pull"));
  await expect(page.locator("#hd")).toHaveCSS("opacity", "1");
  await page.keyboard.press("Enter");
  await expect(page.locator("#pull")).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Escape");
  await expectFocusInView(page.locator("#pull"));
});

// A window this short is a computer zoomed to 400%, so it has a mouse and no touch.
test.describe("a zoomed computer window", () => {
  test.use({ hasTouch: false });
  for (const [width, height] of [[320, 180], [360, 200]]) {
    test(`@site @keyboard the next poster leaves Open Text to Speech clear at ${width}×${height}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await ready(page);
      const link = page.locator("#voice .go");
      await page.locator("#tools .catalog").focus();
      await page.keyboard.press("Tab");
      await expectFocusInView(link);
      await page.keyboard.press("Tab");
      await expectFocusInView(page.locator("#voice .who").first());
      await page.keyboard.press("Shift+Tab");
      await expectFocusInView(link);
    });
  }

  for (const [width, height] of [[320, 225], [320, 180], [360, 200]]) {
    test(`@site @keyboard plain poster links clear adjacent sections at ${width}×${height}`, async ({ page }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.setViewportSize({ width, height });
      await ready(page);
      await page.locator("#tools .catalog").focus();
      const links = ["voice", "transcribe", "clean", "cutout", "upscale"];
      for (const id of links) {
        await page.keyboard.press("Tab");
        await expectFocusInView(page.locator("#" + id + " .go"));
      }
      for (const id of links.slice(0, -1).reverse()) {
        await page.keyboard.press("Shift+Tab");
        await expectFocusInView(page.locator("#" + id + " .go"));
      }
    });
  }

  test("@site @keyboard Tab scrolls through a tall poster in a short window", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 225 });
    await ready(page);
    await expect(page.locator("#pull")).toBeVisible();
    await page.locator(".transcribe li button").last().focus();
    await page.keyboard.press("Tab");
    await expectFocusInView(page.locator(".transcribe .go"));
    await page.keyboard.press("Tab");
    await expectFocusInView(page.locator(".transcribe .hear"));
    await page.locator(".device .small a").focus();
    await expectFocusInView(page.locator(".device .small a"));
  });
});

for (const [width, height] of [[320, 225], [640, 450]]) {
  test(`@site @keyboard setup links hand focus to the real drawer at ${width}×${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await ready(page);
    await expect(page.locator("#pull")).toBeVisible();
    await page.locator("#ask .fronts a").first().focus();
    for (const id of ["chatgpt", "claude", "code"]) {
      await expectFocusInView(page.locator("#add-" + id + " button.front"));
      if (id !== "code") await page.keyboard.press("Tab");
    }
    await page.keyboard.press("Enter");
    await expect(page.locator("#add-code .front")).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator("#add-code li").first()).toBeInViewport();
  });
}

for (const [width, height] of [[320, 225], [390, 844], [1280, 900]]) {
  test(`@site @keyboard Tab reaches the demo request and its suggested tool at ${width}×${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await ready(page);
    await expect(page.locator("#pull")).toBeVisible();
    await page.locator(".device .small a").focus();
    await page.keyboard.press("Tab");
    const field = page.getByRole("textbox", { name: "Ask for something" });
    await expect(field).toBeFocused();
    await expect(field).toHaveClass(/\bon\b/);
    await expect(field).toBeInViewport();
    await page.keyboard.type("Remove the background from my picture.");
    await page.keyboard.press("Enter");
    const result = page.locator('#ask .mine a[data-tool="cutout"]');
    await expect(result).toBeVisible();
    await page.keyboard.press("Tab");
    await expectFocusInView(result);
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL("/cutout");
    await expect(page.locator('main[data-panel="cutout"]')).toBeVisible();
  });
}

test.describe("keyboard access to homepage examples at high zoom", () => {
  test.use({ hasTouch: false });
  for (const reducedMotion of ["reduce", "no-preference"]) {
    test(`@site @keyboard zooming in keeps the focused play button in view with motion set to ${reducedMotion}`, async ({ page }) => {
      await page.emulateMedia({ reducedMotion });
      await page.setViewportSize({ width: 1280, height: 900 });
      await ready(page, reducedMotion === "reduce" ? FULL : undefined);
      const play = page.locator("#video .listen");
      await play.focus();
      await expectFocusInView(play);
      await page.setViewportSize({ width: 320, height: 225 });
      await expect(page.locator("#video .pin")).toHaveCSS("position", "relative");
      await expectFocusInView(play);
      await page.keyboard.press("Enter");
      await expect(play).toHaveText("Stop");
      await page.keyboard.press("Enter");
      await expect(play).toHaveText("Hear it without the ums");
    });

    test(`@site @keyboard the lens and video controls stay in view with motion set to ${reducedMotion}`, async ({ page }) => {
      await page.emulateMedia({ reducedMotion });
      await page.setViewportSize({ width: 320, height: 225 });
      await ready(page, reducedMotion === "reduce" ? FULL : undefined);
      await expect(page.locator("#pull")).toBeVisible();
      await page.locator("#upscale .go").focus();
      await page.keyboard.press("Tab");
      const lens = page.locator("#upscale .slide");
      await expect(lens).toBeFocused();
      await expect(page.locator("#upscale .halo")).toBeInViewport({ ratio: 0.5 });
      const previous = await lens.inputValue();
      await page.keyboard.press("ArrowRight");
      await expect(lens).not.toHaveValue(previous);
      const video = page.locator("#video");
      for (const item of [
        video.locator(".listen"),
        video.getByRole("link", { name: "Open Remove Fillers & Pauses" }),
        video.getByRole("link", { name: "Open Reframe Video" }),
      ]) {
        await page.keyboard.press("Tab");
        await expectFocusInView(item);
      }
      await page.keyboard.press("Tab");
      await expect(page.locator("#video .grab input")).toBeFocused();
      await expect(page.locator("#video .grab")).toBeInViewport({ ratio: 0.75 });
    });
  }

  test("@site @keyboard moving between video examples reveals the newly focused link", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await ready(page);
    const links = page.locator("#video .go");
    await links.first().focus();
    await expectFocusInView(links.first());
    await page.keyboard.press("Tab");
    await expectFocusInView(links.nth(1));
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL("/reframe-video");
  });
});

test("@site @keyboard the final directory link is revealed when Tab reaches it", async ({ page }) => {
  await ready(page);
  await expect(page.locator("#pull")).toBeVisible();
  await page.locator('#questions button.front:not([tabindex="-1"])').last().focus();
  // Jumping here from the top can beat the wall of drawers. Someone pressing Tab arrives after it.
  await expect(page.locator("#questions")).toHaveClass(/\bwall\b/);
  await page.keyboard.press("Tab");
  const link = page.locator("#end .catalog");
  await expect(link).toBeFocused();
  await expect(link).toHaveAttribute("href", "/tools");
  await expect.poll(() => link.evaluate(el => {
    const { x, y, width, height } = el.getBoundingClientRect();
    return !el.closest(".off") && el.contains(document.elementFromPoint(x + width / 2, y + height / 2));
  })).toBe(true);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL("/tools");
});

test("@site @keyboard the drawer supports arrows, End and Escape", async ({ page }) => {
  await ready(page);
  await page.locator("#pull").press("Enter");
  const tools = page.locator("#drawer li a");
  await tools.first().focus();
  await page.keyboard.press("ArrowRight");
  await expect(tools.nth(1)).toBeFocused();
  await page.keyboard.press("End");
  await expect(tools.last()).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.locator("#drawer .catalog")).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(tools.last()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator("#pull")).toBeFocused();
});

test("@site image, audio and video demos lead to their tools", async ({ page }) => {
  await ready(page);
  await expect(page.locator("#upscale .foot")).toContainText("four times");
  await expect(page.locator("#voice .who")).toHaveCount(8);
  await expect(page.locator("#clean .pick")).toHaveText(["Before", "After"]);
  for (const [id, anchor] of [["edit-video","fillers"], ["reframe-video","reframe"], ["add-captions","captions"]]) {
    await expect(page.locator('#drawer a[href="#' + anchor + '"]')).toHaveCount(1);
    await expect(page.locator('#video a[href="/' + id + '"]')).toHaveCount(1);
    await expect(page.locator('#video .foot', { has: page.locator('a[href="/' + id + '"]') }).locator(".where")).toHaveText("Needs a computer.");
  }
});

test("@site animated slots stay ordered and the complete catalog stays reachable", async ({ page }) => {
  await page.setViewportSize({width:1280,height:900});
  await ready(page);
  const paths = sel => page.locator(sel).evaluateAll(nodes => nodes.map(n => n.pathname).sort());
  const expected = Object.keys(websiteApps).map(id => "/" + id).sort();
  const slots = ["/voice", "/transcribe", "/clean-audio", "/cutout", "/upscale", "/edit-video", "/add-captions", "/reframe-video"];
  for (const selector of ["#drawer li a", "#tools li a", "#end-tools a"]) {
    expect(await page.locator(selector).evaluateAll(nodes => nodes.map(n => n.pathname))).toEqual(slots);
  }
  await expect(page.locator("#tools a.catalog")).toHaveText(/^All \d+ tools$/);
  await expect(page.locator("#tools a.catalog")).toHaveAttribute("href", "/tools");
  await expect(page.locator("#drawer .catalog")).toHaveText(/^All \d+ tools$/);
  await expect(page.locator("#end .do .catalog")).toHaveAttribute("href", "/tools");
  await page.locator("#pull").click();
  await page.locator("#drawer .catalog").click();
  await expect(page).toHaveURL(/\/tools$/);
  expect(await paths("#tools a.tool")).toEqual(expected);
});

test("@site old bookmarks open the drawer, founder, setup or tool", async ({ page }) => {
  await ready(page, "/#drawer");
  await expect(page.locator("#pull")).toHaveAttribute("aria-expanded", "true");
  await page.goto("/#add-to-ai");
  await expect(page.locator("#ask")).toBeInViewport();
  await page.goto("/#why");
  await expect(page.locator("#justin")).toBeInViewport();
  await page.goto("/#m-cutout");
  await expect(page.locator('main[data-panel="cutout"]')).toBeVisible();
});

test("@site @voice model details follow the selected voice", async ({ page }) => {
  await page.goto("/voice");
  const note = page.locator(".model-note");
  await expect(note).toContainText("Kokoro 82M");
  await expect(note.locator("a")).toHaveAttribute("href", "https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX");
  await page.locator(".voices summary").click();
  await page.getByRole("radio", { name: /Luna/ }).click();
  await expect(note).toContainText("KittenTTS Nano 0.8");
  await expect(note).toContainText("28 MB");
  await expect(note.locator("a")).toHaveAttribute("href", "https://huggingface.co/KittenML/kitten-tts-nano-0.8-int8");
});

test("@site footer links land on the requested support section", async ({ page }) => {
  for (const section of ["privacy", "terms"]) {
    await ready(page);
    await page.locator(`footer a[href="/support#${section}"]`).click();
    await expect(page.locator("#" + section)).toBeInViewport();
  }
});

for (const id of ["transcribe", "clean-audio", "upscale", "cutout", "edit-video", "add-captions", "reframe-video"]) {
  test(`@site @${id} keeps Try a sample without a separate example`, async ({ page }) => {
    await page.goto("/" + id);
    await expect(page.getByRole("button", { name: "Try a sample" })).toBeVisible();
    await expect(page.locator(".result-example")).toHaveCount(0);
  });
}

for (const width of [320, 390, 1280]) {
  test(`@site shared navigation and tool headings at ${width}px`, async ({page}) => {
    await page.setViewportSize({width,height:844});
    for (const id of ["tools", ...Object.keys(websiteApps)]) {
      await page.goto("/" + id);
      const header = page.locator("#topbar, body > header").first();
      const feedback = page.getByRole("link", { name: "Feedback", exact: true });
      await expect(feedback).toHaveCount(1);
      await expect(page.locator("#topbar, body > header").getByText("Feedback")).toBeVisible();
      await expect(feedback).toHaveAttribute("href","mailto:hello@tooldrawer.app?subject=ToolDrawer%20feedback");
      await expect(header.locator(".github")).toHaveAttribute("href","https://github.com/r3dbars/tooldrawer");
      await expect(header.getByText("Add to AI",{exact:true})).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      let right = 0;
      for (const control of await header.locator('a[aria-label="ToolDrawer home"],.github,.feedback-link,.add-ai,.add-btn').all()) {
        const box = await control.boundingBox();
        expect(box.height).toBeGreaterThanOrEqual(44);
        expect(box.x).toBeGreaterThanOrEqual(right);
        right = box.x + box.width;
      }
      expect(right).toBeLessThanOrEqual(width);
      if (!websiteApps[id]) continue;
      await expect(page.locator("#toolSwitchName")).toHaveText(websiteApps[id]);
      await expect(page.locator("#toolSwitchIcon img")).toHaveAttribute("src", "/art/tools/" + id + ".svg");
      await expect(page.locator("#standaloneBar #td-actions")).toBeVisible();
      const note = page.locator(".model-note");
      await expect(note).toContainText(/MB download|Ready on this device/);
      await expect(note).not.toContainText("↗");
      await expect(note.locator("a")).toHaveCount(id === "reframe-video" ? 5 : 1);
      for (const link of await note.locator("a").all()) {
        await expect(link).toHaveAttribute("href", id === "clean-audio" ? /^https:\/\/github\.com\/shiguredo/ : /^https:\/\/huggingface\.co\//);
      }
      const sound = page.locator("#app .tool-info #sound");
      await expect(sound).toBeVisible();
      const panel = await page.locator("#tool-panels").boundingBox();
      const button = await sound.boundingBox();
      expect(button.y).toBeGreaterThanOrEqual(panel.y + panel.height);
      expect(button.height).toBeGreaterThanOrEqual(44);
      expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
    }
  });
}

for (const width of [320, 390, 1280]) {
  test(`@site keyboard entry to the full catalog at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 640 });
    await ready(page);
    await page.locator("#pull").press("Enter");
    await page.keyboard.press("End");
    await page.keyboard.press("Tab");
    const link = page.locator("#drawer .catalog");
    await expect(link).toBeFocused();
    await expect(link).toBeInViewport();
    await expect(link).toHaveText(/^All \d+ tools$/);
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/tools$/);
    await expect(page.locator("#tools a.tool")).toHaveCount(Object.keys(websiteApps).length);
  });
}
test("@site saved mute survives the opening and navigation in both encodings", async ({ page }) => {
  await ready(page);
  await page.evaluate(() => localStorage.setItem("td-sound", "0"));
  await ready(page, "/?visit=muted#first");
  await expect(page.locator("#snd")).toHaveAttribute("aria-pressed", "false");
  await expect.poll(() => page.evaluate(() => localStorage.getItem("td-sound"))).toBe("0");
  await page.goto("/voice");
  await expect(page.locator("#sound")).toHaveAttribute("aria-pressed", "false");
  await page.locator("#sound").click();
  await page.goBack();
  await expect(page.locator("#snd")).toHaveAttribute("aria-pressed", "true");
  await ready(page, "/?visit=return#second");
  await page.locator("#snd").click();
  expect(await page.evaluate(() => localStorage.getItem("td-sound"))).toBe("off");
  await page.goto("/voice");
  await expect(page.locator("#sound")).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator("#allToolsLink")).toHaveAttribute("href", "/tools");
});

test("@site a low-memory phone keeps the drawer and setup without downloading WebGL", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.addInitScript(() => Object.defineProperty(navigator, "deviceMemory", { value: 2 }));
  const scripts = [];
  page.on("request", req => scripts.push(new URL(req.url()).pathname));
  await ready(page, "/");
  await expect(page.locator("html")).toHaveClass(/flat/);
  await expect(page.locator("#gate")).toBeHidden();
  await expect(page.locator("#open h1")).toBeInViewport();
  await page.locator("#pull").click();
  await expect(page.locator("#drawer .catalog")).toBeInViewport();
  await page.keyboard.press("Escape");
  await page.goto("/#add-claude");
  await expect(page.locator("#add-claude .steps li").first()).toBeInViewport();
  expect(scripts).toContain("/plain.js");
  expect(scripts).not.toContain("/tour.js");
  expect(scripts).not.toContain("/tools.js");
  await page.locator("#again").click();
  await expect(page.locator("#enter")).toBeVisible();
  expect(scripts).toContain("/tour.js");
});

test("@site the returning homepage sleeps at rest and wakes on scroll", async ({ page }) => {
  await ready(page);
  await page.evaluate(() => document.fonts.ready);
  const state = () => page.evaluate(() => ({
    frame: window.__S.R.info.render.frame,
    time: window.__S.t,
    built: window.__S.chapters.filter(c => c.update).map(c => c.el.id),
  }));
  await expect.poll(async () => (await state()).time).toBeGreaterThan(0);
  const before = await state();
  await page.waitForTimeout(1200); // includes the old post-load prefetch and shader warmup
  expect(await state()).toEqual(before);
  expect(before.built).toEqual(["open"]);
  await page.evaluate(() => window.scrollBy({ top: 180, behavior: "instant" }));
  await expect.poll(async () => (await state()).frame).toBeGreaterThan(before.frame);
});

test("@site a late tour preserves early keyboard navigation", async ({ page }) => {
  let resume;
  const waiting = new Promise(resolve => { resume = resolve; });
  await page.route("**/tour.js?*", async route => { await waiting; await route.continue(); });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  const link = page.locator('#setup-links a[href="/install#claude"]');
  await link.focus();
  await page.keyboard.press("Shift+Tab");
  resume();
  await expect(page.locator("html")).toHaveClass(/js/);
  await expect(page.locator("#gate")).toBeHidden();
  await expect(page.locator('#setup-links a[href="/install#chatgpt"]')).toBeFocused();
});

test("@site lightweight drawer tracks a hand without an animation loop", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await ready(page);
  await page.locator("#pull").click();
  const grab = await page.locator("#grab").boundingBox();
  const x = grab.x + grab.width / 2, y = grab.y + grab.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, 3, { steps: 5 });
  await page.mouse.up();
  await expect(page.locator("#pull")).toHaveAttribute("aria-expanded", "false");
});

test("@site a four-core phone loads just the small module until a demo is requested", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, hasTouch: true, viewport: { width: 390, height: 844 } });
  try {
    const page = await context.newPage();
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "hardwareConcurrency", { value: 4 });
      Object.defineProperty(navigator, "deviceMemory", { value: 4 });
    });
    const files = [];
    page.on("request", request => files.push(new URL(request.url()).pathname));
    await ready(page, "/");
    await expect(page.locator("#gate")).toBeHidden();
    await expect(page.locator("#pull")).toBeVisible();
    expect(files.filter(path => path.endsWith(".js")).sort()).toEqual(["/plain.js", "/start.js"]);
    await page.locator("#again").click();
    await expect(page.locator("#enter")).toBeVisible();
    expect(new URL(page.url()).hash).toBe("");
    await page.reload();
    await expect(page.locator("html")).toHaveClass(/flat/);
  } finally { await context.close(); }
});
