import { test, expect } from "./fixture.mjs";

// Computed colors only: each state is held still, so nothing races a timer.
const rgb = locator => locator.evaluate(el => {
  const style = getComputedStyle(el);
  return { ink: style.color, fill: style.backgroundColor, image: style.backgroundImage, shadow: style.boxShadow };
});
const channels = color => color.match(/[\d.]+/g).slice(0, 3).map(Number);
const neutral = color => { const c = channels(color); return Math.max(...c) - Math.min(...c) <= 4; };
const gold = color => { const [r, g, b] = channels(color); return r > g && g > b && r - b >= 120 && g - b >= 80; };
const light = color => channels(color).reduce((a, b) => a + b) / 3 > 128;

test("@transcribe @design Speech to Text progress stays neutral with a gold fill in light and dark", async ({ page }) => {
  let held;
  await page.route("**/examples/jfk.wav", route => { held = route; });
  await page.goto("/transcribe");
  await page.evaluate(() => document.fonts.ready);
  const keys = page.locator("#tx-drop .transport");
  const row = await keys.boundingBox();
  await page.locator("#tx-sampleBtn").click();
  const deck = page.locator("#tx-progDeck");
  await expect(deck).toBeVisible();
  await expect(keys).toBeHidden();
  const progress = await deck.boundingBox();
  expect(progress.y).toBeGreaterThanOrEqual(row.y);
  expect(progress.y + progress.height).toBeLessThanOrEqual(row.y + row.height);

  const expected = {
    light: { bg: "rgb(245, 245, 245)", ink: "rgb(23, 23, 23)", track: "rgb(212, 212, 212)", fill: "rgb(167, 122, 8)" },
    dark: { bg: "rgb(23, 23, 23)", ink: "rgb(250, 250, 250)", track: "rgb(64, 64, 64)", fill: "rgb(245, 204, 88)" },
  };
  for (const [scheme, want] of Object.entries(expected)) {
    await page.emulateMedia({ colorScheme: scheme });
    await expect(deck).toHaveCSS("background-color", want.bg);
    expect(await rgb(deck), scheme).toMatchObject({ ink: want.ink, image: "none" });
    await expect(page.locator("#tx-cancel")).toHaveCSS("color", want.ink);
    await expect(deck.locator(".deck-prog")).toHaveCSS("background-color", want.track);
    expect(await rgb(page.locator("#tx-progFill")), scheme).toMatchObject({ fill: want.fill, shadow: "none" });
  }

  await page.locator("#tx-cancel").click();
  await expect(deck).toBeHidden();
  await held?.abort().catch(() => {});
});

test("@clean-audio @design Audio Enhancer sample player keeps a neutral Play key and a gold needle in light and dark", async ({ page }) => {
  // Pass-through noise model: the colors under test do not depend on the real one.
  await page.route(/^https:\/\/cdn\.jsdelivr\.net\/npm\/@shiguredo\/rnnoise-wasm@[^/]+\/dist\/rnnoise\.js$/, route => route.fulfill({
    contentType: "text/javascript",
    headers: { "access-control-allow-origin": "*" },
    body: "export const Rnnoise = { load: async () => ({ frameSize: 480, createDenoiseState: () => ({ processFrame() {}, destroy() {} }) }) };",
  }));
  await page.setViewportSize({ width: 900, height: 720 });
  await page.goto("/clean-audio");
  // Desktop artwork used to escape its tile, leaving a second, empty square.
  const icon = page.locator("#toolSwitchIcon");
  const tile = await icon.boundingBox(), glyph = await icon.locator("img,svg").boundingBox();
  expect(Math.abs(tile.x + tile.width / 2 - glyph.x - glyph.width / 2)).toBeLessThan(1);
  expect(Math.abs(tile.y + tile.height / 2 - glyph.y - glyph.height / 2)).toBeLessThan(1);
  const studio = page.locator('main[data-panel="clean-audio"] .studio');
  await studio.getByRole("button", { name: "Try a sample", exact: true }).click();
  const play = studio.locator(".playback .round");
  await expect(play).toHaveAttribute("aria-label", "Play", { timeout: 60_000 });
  const needle = studio.locator(".plot .needle");
  await expect(needle).toBeAttached();

  for (const scheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme: scheme });
    await expect.poll(async () => light((await rgb(play)).fill), scheme).toBe(scheme === "dark");
    const key = await rgb(play);
    expect(neutral(key.fill) && neutral(key.ink), `${scheme} Play ${key.ink} on ${key.fill}`).toBe(true);
    expect(light(key.ink), `${scheme} Play ink`).toBe(scheme === "light");
    const mark = (await rgb(needle)).fill;
    expect(gold(mark), `${scheme} needle ${mark}`).toBe(true);
  }
});
