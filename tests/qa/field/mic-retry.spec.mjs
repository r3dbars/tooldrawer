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
    await expect(page.locator("#tx-err")).toContainText("couldn’t download");
    await expect(page.locator("#tx-recovery")).toContainText("Recording kept in this tab");
    await page.locator("#tx-" + action).click();
    await expect(page.locator("#tx-recovery")).toBeHidden();
  }
  await expect(page.locator("#tx-output")).toContainText(/red kite flew across the sky/i, { timeout: 120000 });
  expect(await page.evaluate(() => window.grants)).toBe(2);
});

test("@transcribe @mic cancelling or leaving during transcription keeps the finished recording", async ({ page }) => {
  // Data Saver stops the load on open, which would also reach the held worker.
  await page.addInitScript(() => Object.defineProperty(navigator, "connection", { value: { saveData: true } }));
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

test("@mic standalone iPhone denied microphone keeps browser guidance and allows retrying live recording", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "userAgent", { value: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X)" });
  });
  await page.goto("/transcribe");
  await page.evaluate(() => {
    window.micCalls = 0;
    window.captureClicks = 0;
    document.querySelector("#tx-capture").addEventListener("click", e => {
      e.preventDefault();
      window.captureClicks++;
    });
    navigator.mediaDevices.getUserMedia = async () => {
      window.micCalls++;
      if (window.micCalls === 1) throw new DOMException("Denied", "NotAllowedError");
      window.source = new AudioContext().createMediaStreamDestination();
      const { stream } = window.source;
      stream.addTrack(stream.getAudioTracks()[0].clone());
      // Retain the granted tracks even if the panel removes them from the stream.
      window.grantedTracks = stream.getTracks();
      return stream;
    };
    window.MediaRecorder = class {
      start() { this.state = "recording"; }
      stop() { this.state = "inactive"; }
    };
  });
  const record = page.locator("#tx-recBtn");
  await record.click();
  await expect(page.locator("#tx-err")).toHaveText("Microphone access blocked. Allow it in your app or browser, or choose a file.");
  await expect(page.locator("#tx-pickBtn")).toBeEnabled();
  expect(await page.evaluate(() => window.captureClicks)).toBe(0);
  await record.click();
  await expect(record).toHaveAccessibleName("Stop recording");
  await expect(page.locator("#tx-err")).toBeHidden();
  const trackStates = () => page.evaluate(() => window.grantedTracks.map(track => track.readyState));
  expect(await trackStates()).toEqual(["live", "live"]);
  expect(await page.evaluate(() => ({ micCalls: window.micCalls, captureClicks: window.captureClicks }))).toEqual({ micCalls: 2, captureClicks: 0 });
  await page.locator("#tx-cancel").click();
  await expect(record).toHaveAccessibleName("Start recording");
  expect(await trackStates()).toEqual(["ended", "ended"]);
});

test("@transcribe @error Retry is offered for a file or the sample only when the file was not the problem", async ({ page, context }) => {
  let blocked = true;
  await context.route(/huggingface\.co|models\.tooldrawer\.app/, route => blocked ? route.abort() : route.fallback());
  await page.goto("/transcribe");
  const recovery = page.locator("#tx-recovery"), retry = recovery.getByRole("button", { name: / again$/ });
  await page.locator("#tx-sampleBtn").click();
  await expect(retry).toBeVisible({ timeout: 60_000 });
  await expect(recovery.getByRole("button", { name: "Discard" })).toBeHidden();
  await page.locator('main[data-panel="transcribe"] input[type="file"]').first().setInputFiles("public/examples/jfk.wav");
  await expect(recovery).toContainText("Your file is still here", { timeout: 60_000 });
  // A file that cannot be decoded would only fail again.
  await page.locator('main[data-panel="transcribe"] input[type="file"]').first().setInputFiles({ name: "broken.mp3", mimeType: "audio/mpeg", buffer: Buffer.from("not audio") });
  await expect(page.locator("#tx-err")).toContainText("Could not read that file as audio", { timeout: 60_000 });
  await expect(recovery).toBeHidden();
  await page.locator('main[data-panel="transcribe"] input[type="file"]').first().setInputFiles("public/examples/jfk.wav");
  await expect(retry).toBeVisible({ timeout: 60_000 });
  blocked = false;
  await retry.click();
  await expect(page.locator("#tx-output")).toContainText(/ask not/i, { timeout: 90_000 });
  await expect(recovery).toBeHidden();
});
