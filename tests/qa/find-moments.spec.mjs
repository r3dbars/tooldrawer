import { test, expect, rpc } from "./fixture.mjs";

const STUB_WORKER = `
let frameCursor = 0;
self.onmessage = (event) => {
  const { id, type, count } = event.data || {};
  const dim = 512;
  if (type === "init") {
    frameCursor = 0;
    self.postMessage({ id, result: { ready: true, dim } });
    return;
  }
  if (type === "encodeFrames") {
    const n = count || 1;
    const embeddings = new Float32Array(n * dim);
    for (let i = 0; i < n; i++) {
      const idx = frameCursor++;
      embeddings[i * dim + (idx % 4)] = 1;
    }
    self.postMessage({ id, result: { embeddings, count: n, dim } }, [embeddings.buffer]);
    return;
  }
  if (type === "encodeText") {
    const embeddings = new Float32Array(dim);
    embeddings[1] = 1;
    self.postMessage({ id, result: { embeddings, count: 1, dim } }, [embeddings.buffer]);
    return;
  }
  if (type === "encodeImage") {
    const embedding = new Float32Array(dim);
    embedding[0] = 1;
    self.postMessage({ id, result: { embedding, dim } }, [embedding.buffer]);
  }
};
`;

async function routeMomentsWorker(page) {
  if (process.env.QA_MODEL_CACHE === "1") return;
  await page.context().route(/\/edit-video-runtime\/moments-worker\.js(?:\?|$)/, route =>
    route.fulfill({
      contentType: "text/javascript",
      body: STUB_WORKER,
      headers: {
        "access-control-allow-origin": "*",
        "cross-origin-resource-policy": "cross-origin",
        "cross-origin-embedder-policy": "require-corp",
      },
    }),
  );
}

test("Find Video Moments runs the sample, ranks scenes, searches by query, supports keyboard and fits mobile", { tag: ["@find-moments", "@required"] }, async ({ page }) => {
  await routeMomentsWorker(page);
  await page.goto("/find-moments");
  const panel = page.locator('main[data-panel="find-moments"]');
  await expect(panel.getByRole("button", { name: "Choose a video", exact: true })).toBeVisible();
  await expect(panel.getByRole("button", { name: "Try a sample", exact: true })).toBeVisible();

  await panel.getByRole("button", { name: "Try a sample", exact: true }).click();
  await expect(panel.locator("article.fm-card").first()).toBeVisible({ timeout: 30_000 });
  await expect(panel.locator(".fm-query")).toBeVisible();

  // No nested buttons inside interactive roles or buttons.
  expect(await panel.locator('button button, [role="button"] button').count()).toBe(0);

  // Query search using .fm-query input.
  await panel.locator(".fm-query").fill("red sneaker");
  await panel.getByRole("button", { name: "Find", exact: true }).click();
  await expect(panel.locator(".fm-summary")).toContainText("red sneaker");
  await expect(panel.locator("article.fm-card").first()).toBeVisible();
  await expect(panel.getByRole("button", { name: "Save JSON", exact: true })).toBeVisible();

  // Keyboard access: choose a moment. The save buttons above the list act on it and hold still.
  const firstMain = panel.locator("article.fm-card .fm-card-main").first();
  await firstMain.focus();
  await expect(firstMain).toBeFocused();
  const saveFrameBtn = panel.getByRole("button", { name: "Save frame", exact: true });
  const before = await saveFrameBtn.boundingBox();
  await page.keyboard.press("Enter");
  await expect(firstMain).toHaveAttribute("aria-pressed", "true");
  await expect(saveFrameBtn).toBeEnabled();
  expect((await saveFrameBtn.boundingBox()).y).toBe(before.y);

  // Clip window selector switches cleanly.
  await panel.getByRole("button", { name: "Clip window plus or minus 5 seconds" }).click();
  await expect(panel.getByRole("button", { name: "Clip window plus or minus 5 seconds" })).toHaveAttribute("aria-pressed", "true");

  await page.setViewportSize({ width: 320, height: 700 });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(2);
});

test("Find Video Moments opens inside the hosted MCP chat panel", { tag: ["@find-moments", "@required", "@directory-acceptance"] }, async ({ page, request }) => {
  const { resources } = await rpc(request, "resources/list", {}, { "User-Agent": "Claude-local-QA" });
  const { contents } = await rpc(request, "resources/read", { uri: resources[0].uri }, { "User-Agent": "Claude-local-QA" });
  const call = await rpc(request, "tools/call", { name: "find_moments", arguments: {} }, { "User-Agent": "Claude-local-QA" });
  expect(call.isError).not.toBe(true);
  await page.setContent(contents[0].text, { waitUntil: "domcontentloaded" });
  await expect(page.locator("#toolSwitch")).toBeVisible({ timeout: 15_000 });
});

test("Cancelling during video search setup discards the prepared frames", { tag: ["@find-moments", "@site"] }, async ({ page }) => {
  // Hold init after the weights arrive. A real video can seek and draw, but
  // neither the full audio read nor inference should start before ready.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "deviceMemory", { value: 8 });
    Object.defineProperty(navigator, "maxTouchPoints", { value: 0 });
    window.scanLog = [];
    const draw = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (...args) {
      if (this.canvas.width === 224) window.scanLog.push("frame");
      return draw.apply(this, args);
    };
    const read = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = function () {
      window.scanLog.push("audio");
      return read.call(this);
    };
    window.Worker = class extends Worker {
      postMessage(message, ...args) {
        if (message?.type === "init") {
          this.dispatchEvent(new MessageEvent("message", { data: { type: "progress", stage: "model_session" } }));
          return;
        }
        window.scanLog.push(message.type);
        super.postMessage(message, ...args);
      }
      terminate() {
        window.scanLog.push("stop");
        super.terminate();
      }
    };
  });
  await page.goto("/find-moments");
  const panel = page.locator('main[data-panel="find-moments"]');
  await panel.locator('input[type=file]').first().setInputFiles("public/examples/story.mp4");
  const frames = Array(5).fill("frame");
  await expect.poll(() => page.evaluate(() => window.scanLog)).toEqual(frames);
  await panel.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(panel.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.scanLog)).toEqual([...frames, "stop"]);
  await expect(panel.locator(".fm")).toHaveCount(0);
});
