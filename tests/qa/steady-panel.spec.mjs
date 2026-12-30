// What a file tool shows while it works, and right after a save.
import { test, expect } from "./fixture.mjs";
import { fileURLToPath } from "node:url";
const example = name => fileURLToPath(new URL("../../public/examples/" + name, import.meta.url));

test("a save says so on the pressed button and a second photo steps in front of the first", async ({ page }) => {
  await page.goto("/cutout");
  const studio = page.locator('main[data-panel="cutout"] .studio');
  await studio.locator('input[type="file"]').setInputFiles(example("macaw.webp"));
  const save = studio.getByRole("button", { name: "Save transparent PNG", exact: true });
  await expect(save).toBeVisible({ timeout: 120_000 });

  // The whole cutout shows first, and the handle stays inside the picture at both ends.
  const frame = studio.locator(".compare-frame"), handle = studio.locator(".compare-divider span"), slider = studio.getByRole("slider", { name: "Reveal original photo" });
  await expect(slider).toHaveAttribute("aria-valuetext", "0% original, 100% cutout");
  const inside = async () => {
    const [f, h] = [await frame.boundingBox(), await handle.boundingBox()];
    expect(h.x).toBeGreaterThanOrEqual(f.x);
    expect(h.x + h.width).toBeLessThanOrEqual(f.x + f.width);
  };
  await inside();
  await expect(studio.locator(".before")).toHaveCount(0);
  await slider.press("End");
  await expect(studio.locator(".before")).toBeVisible();
  await inside();

  // Cancel before the link and again after it. Each attempt can be retried at once.
  for (const capture of [true, false]) {
    await page.evaluate(early => {
      window.cancelledDownload = new Promise(resolve => {
        document.addEventListener("click", function cancel(event) {
          if (!event.target.download) return;
          document.removeEventListener("click", cancel, early);
          event.preventDefault();
          event.stopImmediatePropagation();
          resolve();
        }, early);
      });
    }, capture);
    await save.click();
    await page.evaluate(() => window.cancelledDownload);
    expect(await save.getAttribute("data-saved")).toBeNull();
    expect(await page.locator("#saveNotice").textContent()).toBe("");
  }

  const width = (await save.boundingBox()).width, download = page.waitForEvent("download");
  await save.click();
  await expect(save).toHaveAttribute("data-saved", "Saved");
  expect((await save.boundingBox()).width).toBe(width);
  await expect(page.locator("#saveNotice")).toHaveText("Saved");
  await expect(page.locator("#saveNotice")).toHaveCSS("clip-path", "inset(50%)");
  // A second quick press keeps the words readable.
  const ink = () => save.evaluate(node => getComputedStyle(node, "::after").color), before = await ink();
  await save.click();
  expect(await ink()).toBe(before);
  expect(before).not.toMatch(/, 0\)$/);
  await expect(save).not.toHaveAttribute("data-saved", /./, { timeout: 5000 });
  await download;

  await studio.locator('input[type="file"]').setInputFiles(example("daisy.png"));
  await expect(studio).toHaveClass(/replacing/);
  const cancel = studio.getByRole("button", { name: "Cancel", exact: true });
  await expect(cancel).toBeVisible();
  expect((await cancel.boundingBox()).y).toBeLessThan((await frame.boundingBox()).y);
  await cancel.click();
  // Cancelled: the first photo is back as it was, under its own name.
  await expect(studio.locator(".filename")).toHaveText("macaw.webp");
  await expect(studio.locator(".output")).toHaveCSS("opacity", "1");

  // A file that will not open says so over the photo, in view, until the next action.
  const box = studio.locator(".activity"), over = async () => {
    await expect(box).toBeInViewport({ ratio: 1 });
    expect((await box.boundingBox()).y).toBeLessThan((await frame.boundingBox()).y);
  };
  const broken = { name: "broken.png", mimeType: "image/png" };
  await studio.locator('input[type="file"]').setInputFiles({ ...broken, buffer: Buffer.from("not a picture") });
  await expect(box).toContainText("Your previous result is still here.");
  await over();
  await expect(studio.locator(".output")).toHaveCSS("opacity", "1");
  await studio.locator('input[type="file"]').setInputFiles({ ...broken, buffer: Buffer.alloc(0) });
  await expect(box).toContainText("This file is empty.");
  await over();
});

test("the time over the sound wave is whole at both ends", async ({ page }) => {
  await page.goto("/voice");
  const wave = page.locator("#v-wave"), tip = page.locator("#v-tip");
  await expect(page.getByRole("button", { name: "Play", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect(page.locator("#v-tot")).toHaveText(/^0:\d\d$/, { timeout: 60_000 });
  const box = await wave.boundingBox();
  for (const x of [box.x + 2, box.x + box.width - 2]) {
    await page.mouse.move(x, box.y + box.height / 2);
    await expect(tip).toHaveClass(/show/);
    const seen = await tip.evaluate(node => {
      const { left, top, right, bottom } = node.getBoundingClientRect();
      node.style.pointerEvents = "auto";
      const whole = [[left + 2, top + 2], [right - 2, top + 2], [left + 2, bottom - 2], [right - 2, bottom - 2]].every(p => document.elementFromPoint(...p) === node);
      node.style.pointerEvents = "";
      return whole;
    });
    expect(seen).toBe(true);
  }
});

/** What a key draws: the ink of its own words, its size, and the word laid over it after a save. */
const keyFace = key => key.evaluate(node => {
  const cap = node.querySelector(".cap"), word = getComputedStyle(node, "::after");
  return { ink: getComputedStyle(cap || node).color, size: [node.offsetWidth, node.offsetHeight], face: cap ? cap.offsetHeight : node.clientHeight,
    content: word.content, shown: word.visibility, word: word.color, height: parseFloat(word.height) };
});
/** The notice is hidden while the key says Saved, so the key has to show it. */
function showsSaved(now, before) {
  // The word comes from data-saved. A browser names that or spells out what it holds.
  expect(now.content).toMatch(/✓.*(Saved|data-saved)/);
  expect(now.shown).toBe("visible");
  expect(now.word, "the ink the key's own words had").toBe(before.ink);
  expect(now.size, "the key keeps its size").toEqual(before.size);
  expect(Math.abs(now.height - now.face), "centred on the face").toBeLessThan(1);
}

// A save can take a while. What people press meanwhile must not say Saved in its place.
// The Save key says it itself, on a phone and on a computer. The notice is then only for a screen reader.
for (const [width, height] of [[390, 844], [1280, 800]]) test(`@find-moments @keyboard a slow save at ${width} px says Saved in the right place after Space and Copy`, async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width, height });
  await page.goto("/find-moments");
  const panel = page.locator('main[data-panel="find-moments"]');
  await panel.getByRole("button", { name: "Try a sample", exact: true }).click();
  const frame = panel.locator(".fm-saves button", { hasText: /frame/i }), copy = panel.locator(".fm-exports .fm-copy", { hasText: "Copy timestamps" });
  await expect(frame).toBeEnabled({ timeout: 200_000 });
  await page.evaluate(() => {
    const encode = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (callback, ...args) {
      return encode.call(this, blob => { window.releaseFrame = () => callback(blob); }, ...args);
    };
    window.saves = window.toggles = 0;
    document.addEventListener("click", event => {
      if (event.target.download) window.saves++;
      if (/^(Play|Pause)$/.test(event.target.closest("button")?.ariaLabel)) window.toggles++;
    }, true);
    // The label is gone after two seconds, so note who ever had it.
    window.said = [];
    new MutationObserver(all => all.forEach(({ target }) => { if (target.dataset.saved) window.said.push(target.textContent); }))
      .observe(document.body, { subtree: true, attributeFilter: ["data-saved"] });
  });
  const before = await keyFace(frame);
  await frame.click();
  await page.waitForFunction(() => !!window.releaseFrame);
  await page.evaluate(() => document.activeElement.blur());
  await page.keyboard.press("Space");
  expect(await page.evaluate(() => window.toggles)).toBe(1);
  await copy.click();
  await page.evaluate(() => window.releaseFrame());
  const notice = page.locator("#saveNotice");
  await expect(notice).toHaveText("Saved");
  await expect(frame).toHaveAttribute("data-saved", "Saved");
  await expect(notice).toHaveClass(/on-button/);
  showsSaved(await keyFace(frame), before);
  // A second press right away is part of the same save.
  await frame.click();
  expect(await page.evaluate(() => [window.saves, window.toggles])).toEqual([1, 1]);
  await expect(notice).toHaveText("");
  const said = await page.evaluate(() => window.said);
  expect(said).toHaveLength(1);
  expect(said[0]).toMatch(/frame|saving/i);
  // Then the key has its own words back.
  await expect(frame).toHaveText("Save frame");
  await expect(frame).not.toHaveAttribute("data-saved");
  await page.mouse.move(0, 0);
  await expect.poll(async () => (await keyFace(frame)).ink).toBe(before.ink);
});

test("@transcribe a saved transcript says Saved on its key and to a screen reader", async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto("/transcribe");
  await page.getByRole("button", { name: "Try a sample", exact: true }).click();
  await expect(page.locator("#tx-output")).toContainText(/fellow Americans/i, { timeout: 200_000 });
  const save = page.locator("#tx-txtBtn");
  await Promise.all([page.waitForEvent("download"), save.click()]);
  // This tool has its own status line, so the shared notice stays empty.
  await expect(page.locator("#tx-status")).toHaveText("Saved");
  await expect(page.locator("#tx-status")).toHaveAttribute("role", "status");
  await expect(save.locator(".l-done")).toBeVisible();
});

for (const width of [1280, 320]) test(`@clean-audio a raised Save key shows the word Saved on its face at ${width} px`, async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width, height: 800 });
  await page.goto("/clean-audio");
  const panel = page.locator('main[data-panel="clean-audio"]');
  await panel.getByRole("button", { name: "Try a sample", exact: true }).click();
  const save = panel.getByRole("button", { name: "Save clean WAV", exact: true });
  await expect(save).toBeVisible({ timeout: 200_000 });
  const before = await keyFace(save);
  await Promise.all([page.waitForEvent("download"), save.click()]);
  await expect(save).toHaveAttribute("data-saved", "Saved");
  showsSaved(await keyFace(save), before);
});
