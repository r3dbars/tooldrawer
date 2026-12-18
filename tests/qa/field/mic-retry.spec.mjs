import { test, expect } from "../fixture.mjs";

test("@mic failed model download keeps a recording for local retry or discard", async ({ page }) => {
  await page.goto("/transcribe");
  await page.evaluate(async () => {
    const sample = await (await fetch("/examples/story.mp4")).blob();
    window.grants = 0;
    navigator.mediaDevices.getUserMedia = async () => {
      window.grants++;
      window.source = new AudioContext().createMediaStreamDestination();
      return source.stream;
    };
    window.MediaRecorder = class {
      start() { this.state = "recording"; }
      stop() {
        this.state = "inactive";
        queueMicrotask(() => {
          this.ondataavailable({ data: sample });
          this.onstop();
        });
      }
    };
    const Worker = window.Worker;
    window.Worker = class {
      constructor(url, opts) {
        if (opts?.name !== "ToolDrawer inference") return new Worker(url, opts);
        if (window.grants === 2) window.Worker = Worker;
        queueMicrotask(() => this.onmessage({ data: { started: true } }));
      }
      postMessage() { this.onmessage({ data: { error: "Failed to fetch" } }); }
      terminate() {}
    };
  });
  const record = page.locator("#tx-recBtn");
  for (const action of ["discard", "retry"]) {
    await record.click();
    await expect(record).toHaveAccessibleName("Stop recording");
    await record.click();
    await expect(page.locator("#tx-err")).toContainText("Could not download");
    await expect(page.locator("#tx-recovery")).toContainText("Recording kept in this tab");
    await page.locator("#tx-" + action).click();
    await expect(page.locator("#tx-recovery")).toBeHidden();
  }
  await expect(page.locator("#tx-output")).toContainText(/red kite flew across the sky/i, { timeout: 120000 });
  expect(await page.evaluate(() => window.grants)).toBe(2);
});

test("@transcribe @mic cancelling or leaving during transcription keeps the finished recording", async ({ page }) => {
  await page.goto("/transcribe");
  await page.evaluate(async () => {
    const sample = await (await fetch("/examples/story.mp4")).blob();
    window.grants = 0;
    navigator.mediaDevices.getUserMedia = async () => {
      window.grants++;
      window.source = new AudioContext().createMediaStreamDestination();
      return source.stream;
    };
    window.MediaRecorder = class {
      start() { this.state = "recording"; }
      stop() {
        this.state = "inactive";
        queueMicrotask(() => {
          this.ondataavailable({ data: sample });
          this.onstop();
        });
      }
    };
    // Hold transcription until the test lets it finish.
    window.hold = true;
    const Worker = window.Worker;
    window.Worker = class {
      constructor(url, opts) {
        if (opts?.name !== "ToolDrawer inference" || !window.hold) return new Worker(url, opts);
        queueMicrotask(() => this.onmessage({ data: { started: true } }));
      }
      postMessage() { window.held = true; }
      terminate() {}
    };
  });
  const record = page.locator("#tx-recBtn");
  const recovery = page.locator("#tx-recovery");
  await record.click();
  await expect(record).toHaveAccessibleName("Stop recording");
  await record.click();
  await page.waitForFunction(() => window.held);
  await page.locator("#tx-cancel").click();
  await expect(page.locator("#tx-progDeck")).toBeHidden();
  await expect(page.locator("#tx-err")).toBeHidden();
  await expect(recovery).toBeVisible();
  await expect(recovery).toContainText("Recording kept in this tab");

  await page.evaluate(() => { window.held = false; });
  await page.getByRole("button", { name: "Transcribe again" }).click();
  await page.waitForFunction(() => window.held);
  await page.locator("#toolSwitch").click();
  await page.locator('.dr-item[data-tool="voice"]').click();
  await expect(page).toHaveURL(/\/voice$/);
  await page.locator("#toolSwitch").click();
  await page.locator('.dr-item[data-tool="transcribe"]').click();
  await expect(recovery).toBeVisible();
  await expect(recovery).toContainText("Recording kept in this tab");

  await page.evaluate(() => { window.hold = false; });
  await page.getByRole("button", { name: "Transcribe again" }).click();
  await expect(page.locator("#tx-output")).toContainText(/red kite flew across the sky/i, { timeout: 120_000 });
  await expect(recovery).toBeHidden();
  expect(await page.evaluate(() => window.grants)).toBe(1);
});
