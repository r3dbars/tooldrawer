import {workflows} from "../../../src/tools/workflow-list.js";
import { devices } from "@playwright/test";
import { test, expect } from "../fixture.mjs";

test.use(devices["Pixel 7"]);

const panels = [
  ...workflows.map(t=>[t.id,t.accept,t.multiple]),
  ["transcribe", "audio/*,video/*,.m4a,.mp3,.wav,.ogg,.flac,.webm,.mp4,.mov"],
  ["redact", "image/*,application/pdf,text/plain"],
  ["clean-audio", "audio/*,video/*"],
  ["cutout", "image/*"],
  ["extract", "image/*,application/pdf"],
  ["spreadsheet", "image/*,application/pdf", true],
  ["caption", "audio/*,video/*"],
  ["audiobook", "application/pdf,text/plain,.md"],
  ["clip", "audio/*,video/*"],
];

for (const [id, accept, multiple = false] of panels) {
  test(`@mobile @picker Pixel 7 opens the ${id} file chooser`, async ({ page }) => {
    const modelRequests = [];
    await page.route(/huggingface\.co\/|\.(onnx|safetensors|traineddata)\b/i, route => {
      modelRequests.push(route.request().url());
      return route.abort();
    });

    await page.goto("/" + id);
    const panel = page.locator(`main[data-panel="${id}"]`);
    const button = panel.locator(id === "transcribe" ? "#tx-pickBtn" : "button.pick");
    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser", { timeout: 10_000 }),
      button.tap(),
    ]);

    // Several panels share filters. Check which input actually opened.
    const input = chooser.element();
    expect(await input.evaluate(el => el.closest("main").dataset.panel)).toBe(id);
    expect((await input.getAttribute("accept")).split(",").sort()).toEqual(accept.split(",").sort());
    expect(chooser.isMultiple()).toBe(multiple);
    expect(modelRequests).toEqual([]);
  });
}
