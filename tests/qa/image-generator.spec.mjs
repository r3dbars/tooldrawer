// The private Image Generator's real panel and site styles in desktop Chrome.
// The engine is a scripted stand-in, so this needs no GPU, model files or preview
// server. Normal builds leave the generator out, so the panel is bundled here.
import { build } from "esbuild";
import { readFile } from "node:fs/promises";
import { test, expect } from "./fixture.mjs";
import { fluxCompact } from "../../src/tools/flux-compact.js";

test.use({ viewport: { width: 1280, height: 900 }, hasTouch: false });

const EDIT = 68851712;
const revision = "synthetic";
let panel;
test.beforeAll(async () => {
  const { outputFiles } = await build({
    stdin: {
      contents: `import { createImageTool } from "./src/tools/generate-image.js";
        createImageTool({ container: document.querySelector("main[data-panel]"), onBusyChange() {}, openLocal() {} });`,
      resolveDir: process.cwd(),
    },
    bundle: true, write: false, format: "esm", target: "es2022",
    define: { __FLUX_COMPACT__: "true", __FLUX_BETA__: "false" },
  });
  panel = outputFiles[0].text;
});

// The stand-in announces each request and repeats whatever the test sends.
const engine = id => `const wire = new BroadcastChannel("image-qa");
onmessage = ({ data: { action, allowDownload, allowEditDownload = false, width, height, reference } }) =>
  wire.postMessage({ job: { id: "${id}", action, allowDownload, allowEditDownload, width, height, reference: !!reference } });
wire.onmessage = async ({ data }) => {
  if (!data.reply) return;
  const { draw, ...message } = data.reply;
  if (draw) {
    const canvas = new OffscreenCanvas(...draw), paint = canvas.getContext("2d");
    paint.fillStyle = "#124678";
    paint.fillRect(0, 0, ...draw);
    message.blob = await canvas.convertToBlob({ type: "image/png" });
  }
  postMessage(message);
};`;

async function open(page, stored) {
  await page.route("**/*", route => {
    const { pathname } = new URL(route.request().url());
    const model = /^\/flux\/(q4|q8)\/engine\.js$/.exec(pathname);
    if (model) return route.fulfill({ contentType: "text/javascript", body: engine(model[1]) });
    if (pathname === "/image-panel.js") return route.fulfill({ contentType: "text/javascript", body: panel });
    // Keep the page's own tool from starting in the same place.
    return route.request().resourceType() === "script" ? route.abort() : route.fallback();
  });
  await page.goto("/upscale");
  await page.evaluate(() => {
    window.jobs = [];
    window.wire = new BroadcastChannel("image-qa");
    wire.onmessage = ({ data }) => { if (data.job) jobs.push(data.job); };
  });
  await page.addScriptTag({ url: "/image-panel.js", type: "module" });
  await expect.poll(() => page.evaluate(() => jobs.length)).toBe(1);
  await reply(page, { ...inventory(stored) });
}
const total = fluxCompact.q4.bytes;
const inventory = (stored, edit = 0) => ({
  revision, total, stored, ready: stored === total, edit: { total: EDIT, stored: edit, ready: edit === EDIT },
});
const reply = (page, message) => page.evaluate(reply => wire.postMessage({ reply }), message);
const started = async (page, count) => {
  await expect.poll(() => page.evaluate(() => jobs.length)).toBe(count);
  return page.evaluate(() => jobs.at(-1));
};
const button = (page, name) => page.getByRole("button", { name, exact: true });
const status = page => page.locator(".studio").getByRole("status");
const drawn = (width, height, edit) => ({ ...inventory(total, edit), draw: [width, height], width, height, resident: true });

test("@site @desktop Image Generator drops the accepted download offer and keeps Cancel still", async ({ page }) => {
  await open(page, 0);
  const field = page.getByRole("textbox", { name: "Describe your image" });
  await field.fill("Three blue pears on a white plate");
  await button(page, "Download 4.04 GB & generate").click();
  expect(await started(page, 2)).toMatchObject({ action: "generate", allowDownload: true, allowEditDownload: false });

  const cancel = button(page, "Cancel"), place = await cancel.boundingBox();
  const stages = [
    [{ transfer: { received: total / 2, total } }, "Downloading model. Cancel to resume later."],
    [{ status: "Reading your description…", ready: true, revision }, "Reading your description…"],
    [{ status: "Drawing · Step 2 of 4" }, "Drawing · Step 2 of 4"],
    [{ status: "Finishing image…" }, "Finishing image…"],
  ];
  for (const [message, words] of stages) {
    await reply(page, message);
    await expect(status(page)).toHaveText(words);
    await expect(button(page, "Generate image")).toBeDisabled();
    await expect(page.getByRole("button", { name: /^Download/ })).toHaveCount(0);
    expect(await cancel.boundingBox()).toEqual(place);
  }
  await reply(page, drawn(512, 512));
  await expect(status(page)).toHaveText("512 × 512 PNG · Created on this device with the 4.04 GB model");
  await expect(button(page, "Generate image")).toBeEnabled();
});

test("@site @desktop Image Generator restores the right offer after a cancelled download", async ({ page }) => {
  await open(page, 0);
  await page.getByRole("textbox", { name: "Describe your image" }).fill("A red kite");
  await button(page, "Download 4.04 GB & generate").click();
  await started(page, 2);
  await reply(page, { transfer: { received: total / 2, total } });
  await expect(status(page)).toHaveText("Downloading model. Cancel to resume later.");
  await button(page, "Cancel").click();
  expect(await started(page, 3)).toMatchObject({ action: "inspect", allowDownload: false });
  await reply(page, inventory(total / 2));
  await expect(button(page, "Resume download & generate")).toBeEnabled();
});

test("@site @desktop Image Generator asks once for editing files, then returns to a plain action", async ({ page }) => {
  await open(page, total);
  await page.getByRole("textbox", { name: "Describe your image" }).fill("Make it green");
  const png = Buffer.from(await page.evaluate(async () => {
    const canvas = new OffscreenCanvas(64, 48);
    canvas.getContext("2d").fillRect(0, 0, 64, 48);
    return [...new Uint8Array(await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer())];
  }));
  await page.locator(".studio input[type=file]").setInputFiles({ name: "synthetic.png", mimeType: "image/png", buffer: png });
  await button(page, "Download 69 MB & generate").click();
  expect(await started(page, 2)).toMatchObject({ allowDownload: false, allowEditDownload: true, reference: true });
  await reply(page, { transfer: { received: EDIT / 2, total: EDIT, edit: true } });
  await expect(status(page)).toHaveText("Downloading editing files. Cancel to resume later.");
  await expect(button(page, "Generate image")).toBeDisabled();
  await reply(page, drawn(512, 512, EDIT));
  await button(page, "Generate image").click();
  expect(await started(page, 3)).toMatchObject({ allowDownload: false, allowEditDownload: false, reference: true });
});

test("@site @desktop @keyboard Image Generator opens the full picture from beside Save PNG", async ({ page }) => {
  await open(page, total);
  const link = page.getByRole("link", { name: "View full size", exact: true });
  await expect(link).toHaveCount(0);
  await page.getByRole("combobox", { name: "Image dimensions" }).selectOption("1024x576");
  await page.getByRole("textbox", { name: "Describe your image" }).fill("A wide beach at dawn");
  await button(page, "Generate image").click();
  expect(await started(page, 2)).toMatchObject({ width: 1024, height: 576 });
  await reply(page, drawn(1024, 576));
  await expect(link).toBeVisible();

  const save = button(page, "Save PNG");
  const [a, b] = [await save.boundingBox(), await link.boundingBox()];
  expect(b.y).toBe(a.y);
  expect(b.height).toBe(a.height);
  expect(b.x - a.x - a.width).toBeLessThanOrEqual(12);
  // The words sit in the middle of the face, like the buttons around them.
  const offset = await link.evaluate(node => {
    const words = document.createRange();
    words.selectNodeContents(node);
    const inner = words.getBoundingClientRect(), face = node.getBoundingClientRect();
    return Math.abs(inner.top + inner.bottom - face.top - face.bottom) / 2;
  });
  expect(offset).toBeLessThanOrEqual(1);

  const [file] = await Promise.all([page.waitForEvent("download"), save.click()]);
  expect(file.suggestedFilename()).toBe("tooldrawer-image.png");
  const bytes = await readFile(await file.path());
  expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([1024, 576]);

  await save.focus();
  await page.keyboard.press("Tab");
  await expect(link).toBeFocused();
  const [tab] = await Promise.all([page.context().waitForEvent("page"), page.keyboard.press("Enter")]);
  await tab.waitForLoadState();
  expect(await tab.locator("img").evaluate(image => [image.naturalWidth, image.naturalHeight])).toEqual([1024, 576]);
  await tab.close();
});

// The ordinary site, without the generator. Small synthetic files stand in for the model.
test("@site @desktop Clear cache deletes a saved image model after a beta ends, never one in use", async ({ page, context }) => {
  const mine = ["klein-" + "a".repeat(40), "klein-q4-" + "b".repeat(16)], others = ["klein-notes", "someone-else"];
  await page.goto("/upscale");
  await page.evaluate(async names => {
    const root = await navigator.storage.getDirectory();
    for (const name of names) {
      const folder = await root.getDirectoryHandle(name, { create: true });
      const file = await (await folder.getFileHandle("part", { create: true })).createWritable();
      await file.write(new Uint8Array(64));
      await file.close();
    }
  }, [...mine, ...others]);
  const folders = () => page.evaluate(async () => {
    const names = [];
    for await (const name of (await navigator.storage.getDirectory()).keys()) names.push(name);
    return names.sort();
  });
  const all = [...mine, ...others].sort();
  expect(await folders()).toEqual(all);
  await page.getByRole("button", { name: "How it works" }).click();
  const clear = page.locator("#clearCacheBtn"), line = page.locator("#cacheInfo");
  const press = async answer => {
    await clear.click();
    const box = page.getByRole("dialog", { name: "including the image model" });
    await box.getByRole("button", { name: answer, exact: true }).click();
    await expect(box).toHaveCount(0);
    await expect(clear).toBeEnabled({ timeout: 15_000 });
    await expect(clear).toHaveText("Clear cache");
  };

  await press("Keep them");
  expect(await folders()).toEqual(all);

  // Another tab is drawing or downloading.
  const tab = await context.newPage();
  await tab.goto("/upscale");
  await tab.evaluate(() => new Promise(taken => navigator.locks.request("td-klein", () => new Promise(free => { window.free = free; taken(); }))));
  await press("Clear");
  await expect(line).toContainText("The image model is in use");
  expect(await folders()).toEqual(all);
  await tab.close();

  await press("Clear");
  await expect(line).toContainText("Local cache");
  expect(await folders()).toEqual(others);
});
