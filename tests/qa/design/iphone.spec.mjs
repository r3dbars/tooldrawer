import { test, expect } from "../fixture.mjs";
import { TOOL_REGISTRY } from "../../../src/tools/registry.js";

test.use({ isMobile: true, hasTouch: true, reducedMotion: "reduce" });

// Logical sizes, plus reduced heights for browser chrome. Keep the same page
// across resizes so these checks catch lost state as well as layout failures.
const cover = { width: 466, height: 678 };
const inner = { width: 951, height: 669 };
const sizes = [
  [320, 480], [320, 568], [375, 667], [375, 812], [390, 844], [393, 852],
  [402, 874], [414, 736], [414, 896], [420, 912], [428, 926], [430, 932],
  [440, 956], [466, 678], [669, 951],
].flatMap(([width, height]) => [{ width, height }, { width: height, height: width }]);
sizes.push({ width: 466, height: 565 }, { width: 951, height: 555 }, { width: 844, height: 310 });

for (const { id, path } of TOOL_REGISTRY) {
  test(`@mobile @iphone @${id} primary actions fit through rotation and folding`, async ({ page }) => {
    await page.goto(path);
    const main = page.getByRole("main");
    await expect(main).toHaveAttribute("data-panel", id);
    const selector = id === "voice" ? ".transport button, #v-speed, #v-examples, .voices summary" :
      id === "transcribe" ? "#tx-pickBtn, #tx-recBtn, #tx-sampleBtn" : ".intake .pick, .intake .example";
    for (const size of sizes) {
      await page.setViewportSize(size);
      const failures = await main.evaluate((node, selector) => {
        const issues = [];
        if (document.documentElement.scrollWidth > innerWidth + 1 || node.scrollWidth > node.clientWidth + 1)
          issues.push("overflow");
        const bounds = node.getBoundingClientRect();
        const actions = node.querySelectorAll(selector);
        if (!actions.length) issues.push("no actions");
        for (const action of actions) {
          const r = action.getBoundingClientRect();
          if (r.width < 43.5 || r.height < 43.5 || r.left < bounds.left - 1 || r.right > bounds.right + 1)
            issues.push(action.id || action.className);
          if (action.id === "v-playBtn" && r.bottom > innerHeight + 1) issues.push("Play off screen");
        }
        return issues;
      }, selector);
      expect.soft(failures, id + " " + size.width + "x" + size.height).toEqual([]);
    }
  });
}

test("@mobile @iphone @voice landscape playback stays clear of the script and voice picker", async ({ page }) => {
  await page.goto("/voice");
  const main = page.getByRole("main");
  await expect(main.locator("#v-playBtn")).toBeVisible();
  for (const open of [false, true]) {
    if (open) {
      await page.setViewportSize({ width: 390, height: 844 });
      await main.locator(".voices summary").tap();
    }
    for (const [width, height] of [[480, 320], [320, 240], [844, 390], [951, 555], [960, 600]]) {
      await page.setViewportSize({ width, height });
      await expect(main.locator(".voices")).toHaveJSProperty("open", open);
      const bar = await main.locator(".transport").boundingBox();
      expect(bar.y + bar.height).toBeLessThanOrEqual(height + 1);
      const overlaps = await main.evaluate(panel => {
        const bar = panel.querySelector(".transport").getBoundingClientRect();
        return [...panel.querySelectorAll("#v-editBtn, #v-examples, .voices summary, .voice-row button, .deck")]
          .filter(el => {
            const r = el.getBoundingClientRect();
            return r.width && r.height && Math.min(bar.bottom, r.bottom) - Math.max(bar.top, r.top) > 1;
          }).map(el => el.id || el.className);
      });
      expect(overlaps).toEqual([]);
      for (const selector of ["#v-editBtn", "#v-examples", ".voices", ".deck"]) {
        const box = await main.locator(selector).boundingBox();
        expect(bar.y + bar.height, selector).toBeLessThanOrEqual(box.y + 1);
      }
    }
  }
});

test("@mobile @iphone Duo preserves edits, selection and active playback through folding", async ({ page }) => {
  await page.setViewportSize(cover);
  await page.goto("/voice");
  await page.locator("#v-examples").click();
  await page.locator('[data-sample="pitch"]').tap();
  await page.locator("#v-editBtn").tap();
  const editor = page.locator("#v-editor");
  const text = "A tiny radio sat on the windowsill. Every morning, it played the sound of the sea.";
  await editor.fill(text);
  await editor.evaluate(el => el.setSelectionRange(2, 12));
  await page.setViewportSize(inner);
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue(text);
  expect(await editor.evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd))).toBe("tiny radio");
  await page.locator("#v-editBtn").tap();
  await expect(page.locator("#v-reader")).toHaveText(text);
  // New speech streams through Web Audio while it renders, so follow the
  // shared playhead on the waveform rather than the media element.
  const playKey = page.locator("#v-playBtn");
  const position = () => page.locator("#v-wave").evaluate(c => Number(c.getAttribute("aria-valuenow")));
  await playKey.tap();
  await expect(playKey).toHaveAccessibleName("Pause", { timeout: 120000 });
  await expect.poll(position, { timeout: 120000 }).toBeGreaterThan(0.1);
  for (const size of [cover, inner, cover]) {
    const time = await position();
    await page.setViewportSize(size);
    // Still the same take, still moving forward: a restart would drop back to 0.
    await expect.poll(position, { timeout: 3000, intervals: [50] }).toBeGreaterThan(time + 0.1);
    await expect(playKey).toHaveAccessibleName("Pause");
    await expect(page.locator("#v-voiceMeta")).toContainText("Adam");
    const stage = await page.locator(".stage").boundingBox();
    const deck = await page.locator(".deck").boundingBox();
    // The shared player now stays in a centered column on both displays.
    expect(deck.y).toBeGreaterThanOrEqual(stage.y + stage.height - 1);
    expect(deck.x).toBeGreaterThanOrEqual(stage.x - 1);
    expect(deck.x + deck.width).toBeLessThanOrEqual(stage.x + stage.width + 1);
    expect(Math.abs(deck.x * 2 + deck.width - size.width)).toBeLessThan(2);
    const play = await page.locator("#v-playBtn").boundingBox();
    expect(play.y).toBeGreaterThanOrEqual(0);
    expect(play.y + play.height).toBeLessThanOrEqual(size.height + 1);
    await expect(page.locator("#v-reader")).toHaveText(text);
    await expect.poll(() => page.locator("#v-wave").evaluate(c =>
      Math.abs(c.width - c.getBoundingClientRect().width * Math.min(devicePixelRatio, 3)))).toBeLessThan(2);
  }
});

test("@mobile @iphone drawer stays inside the visual viewport above the keyboard", async ({ page }) => {
  await page.setViewportSize(cover);
  await page.goto("/voice");
  await page.locator("#toolSwitch").tap();
  await page.locator("#drawerSearch").fill("transcribe");
  // Mobile Safari can pan the visual viewport without resizing the layout viewport.
  await page.evaluate(async () => {
    Object.defineProperties(visualViewport, {
      height: { configurable: true, value: 300 },
      offsetTop: { configurable: true, value: 10 },
    });
    visualViewport.dispatchEvent(new Event("resize"));
    Object.defineProperty(visualViewport, "offsetTop", { configurable: true, value: 45 });
    visualViewport.dispatchEvent(new Event("scroll"));
    // The picker batches the resize and pan into one update before paint.
    await new Promise(requestAnimationFrame);
  });
  for (const selector of ["#drawerSearch", ".dr-x", '.dr-item[data-tool="transcribe"]']) {
    const box = await page.locator(selector).boundingBox();
    expect(box.y).toBeGreaterThanOrEqual(45);
    expect(box.y + box.height).toBeLessThanOrEqual(345);
  }
  await page.locator('.dr-item[data-tool="transcribe"]').tap();
  await expect(page.getByRole("main")).toHaveAttribute("data-panel", "transcribe");
});
