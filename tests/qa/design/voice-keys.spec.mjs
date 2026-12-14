import { test, expect } from "../fixture.mjs";

test.use({ viewport: { width: 1280, height: 900 }, hasTouch: false });

test("@voice @desktop @keyboard voice navigation moves focus and selection together without downloading", async ({ page, context }) => {
  // Keep data saver coverage independent of normal automatic preparation.
  await page.addInitScript(() => Object.defineProperty(navigator, "connection", { value: { saveData: true } }));
  const downloads = [];
  await context.route(url =>
    /(^|\.)(models\.tooldrawer\.app|huggingface\.co|hf\.co)$/i.test(url.hostname) ||
    /kokoro-js@|\.(onnx(?:_data)?|bin|safetensors|wasm)$/i.test(url.pathname),
  route => {
    downloads.push(route.request().url());
    return route.abort();
  });

  await page.goto("/voice");
  const summary = page.locator(".voices summary");
  await summary.press("Enter");
  const group = page.getByRole("radiogroup", { name: "Voice" });
  await expect(group).toBeVisible();

  async function expectVoice(name) {
    const selected = group.getByRole("radio", { checked: true });
    await expect(selected).toHaveCount(1);
    await expect(selected).toHaveAccessibleName(new RegExp(`^${name}\\b`));
    await expect(selected).toBeFocused();
    await expect(selected).toHaveAttribute("tabindex", "0");
    await expect(group.locator('[role="radio"]:not([tabindex="-1"])')).toHaveCount(1);
    await expect(selected.locator(".kreg")).toContainText("✓");
    await expect(summary).toContainText(name);
  }

  for (const [key, name] of [
    ["Tab", "Heart"],
    ["ArrowRight", "Bella"],
    ["ArrowDown", "Nova"],
    ["ArrowUp", "Bella"],
    ["End", "Bruno"],
    ["ArrowRight", "Heart"],
    ["ArrowLeft", "Bruno"],
    ["Home", "Heart"],
    ["ArrowDown", "Bella"],
  ]) {
    await page.keyboard.press(key);
    await expectVoice(name);
  }

  await page.keyboard.press("Shift+Tab");
  await expect(group.getByRole("button", {name:"Hear Heart"})).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(summary).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(group.getByRole("button", {name:"Hear Heart"})).toBeFocused();
  await page.keyboard.press("Tab");
  await expectVoice("Bella");
  await expect(page.locator("#v-playBtn")).toHaveAccessibleName("Play");
  expect(downloads).toEqual([]);
});
