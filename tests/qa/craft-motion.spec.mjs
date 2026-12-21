import { test, expect } from "./fixture.mjs";

// With reduced motion on, the new craft interactions must stay still: no
// running animation or transition, and no box shift while a control is held.
// Motion is read from the Web Animations list and from layout boxes.

const motion = (page, selector) =>
  page.evaluate(
    (sel) =>
      document
        .getAnimations()
        .filter((a) => a.playState === "running" && a.effect?.target?.closest?.(sel))
        .map((a) => a.animationName || a.transitionProperty || "animation"),
    selector,
  );

const box = (locator) =>
  locator.evaluate((el) => {
    const { x, y, width, height } = el.getBoundingClientRect();
    return { x, y, width, height };
  });

// Box while the pointer is held down on the control, after any press easing.
async function held(page, locator) {
  const { x, y, width, height } = await box(locator);
  await page.mouse.move(x + width / 2, y + height / 2);
  await page.mouse.down();
  await page.waitForTimeout(150);
  const during = await box(locator);
  const moving = await locator.evaluate((el) => el.getAnimations().length);
  await page.mouse.up();
  return { before: { x, y, width, height }, during, moving };
}

async function studioButton(page) {
  await page.goto("/voice");
  await expect(page.locator("body")).toHaveClass(/\bstandalone\b/);
  const live = page.locator(".studio .studio-btn:visible:enabled:not(.primary)");
  if (await live.count()) return live.first();
  // No studio control shows before a file is chosen: add a plain one.
  await page.evaluate(() => {
    const section = Object.assign(document.createElement("section"), { className: "studio" });
    section.innerHTML = '<button type="button" class="studio-btn" data-qa-motion>Hold</button>';
    (document.querySelector("main") || document.body).append(section);
  });
  return page.locator("[data-qa-motion]");
}

test.describe("reduced motion", () => {
  test.use({ reducedMotion: "reduce" });

  test("@craft compact reduced motion on home search, selection and studio press", async ({ page }) => {
    await page.goto("/?demo=1");

    await page.getByRole("button", { name: "Search tools" }).click();
    const find = page.locator("dialog#find");
    await expect(find).toHaveJSProperty("open", true);
    expect(await motion(page, "#find"), "search opens without motion").toEqual([]);
    const opened = await box(find);
    await page.waitForTimeout(200);
    expect(await box(find), "search does not slide in").toEqual(opened);
    await page.keyboard.press("Escape");
    await expect(find).toHaveJSProperty("open", false);

    await page.goto("/?atelier=1&walk=0");
    const choice = page.locator("#chooser button").nth(1);
    await choice.click();
    await expect(choice).toHaveAttribute("aria-pressed", "true");
    expect(await motion(page, "#chooser"), "selection changes without motion").toEqual([]);
    const press = await held(page, page.locator("#chooser button").last());
    expect(press.during, "chooser stays put while held").toEqual(press.before);
    expect(press.moving).toBe(0);

    const studio = await held(page, await studioButton(page));
    expect(studio.during, "studio button stays put while held").toEqual(studio.before);
    expect(studio.moving).toBe(0);
  });
});

test.describe("full motion", () => {
  test.use({ reducedMotion: "no-preference" });

  // Control: the same probe sees the press when motion is allowed.
  test("@craft compact studio press moves with motion allowed", async ({ page }) => {
    const studio = await held(page, await studioButton(page));
    expect(studio.during, "studio press gives feedback").not.toEqual(studio.before);
  });
});
