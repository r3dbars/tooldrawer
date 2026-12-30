import { createHash } from "node:crypto";
import { capture } from "./capture-metrics.mjs";
import { validEvent } from "../../src/worker/event-schema.js";
import { test, expect, rpc, download, wav, localMedia } from "./fixture.mjs";

// Deterministic mock inference worker that counts synthesis calls without
// downloading model weights, leaving AudioContext, SpeechQueue, WAV encoding,
// playback recovery, and telemetry completely real.
function installMockVoiceWorker(delayMs) {
  window.__synthCalls = 0;
  const NativeWorker = window.Worker;
  window.Worker = class extends NativeWorker {
    constructor(url, options) {
      if (options?.name === "ToolDrawer inference") {
        url = URL.createObjectURL(new Blob([`
          postMessage({ started: true });
          onmessage = ({ data: { input } }) => {
            if (input?.prepare) return postMessage({ result: {} });
            const pcm = Int16Array.from({ length: 48000 }, (_, i) => Math.round(Math.sin(i / 14) * 12000));
            setTimeout(() => postMessage({
              result: {
                audio: new Uint8Array(pcm.buffer),
                peaks: new Float32Array(200).fill(0.35),
                sampling_rate: 24000,
              },
            }), ${delayMs});
          };
        `], { type: "text/javascript" }));
      }
      super(url, options);
    }
    postMessage(data, transfer) {
      if (data?.kind === "voice" && data?.input?.text) window.__synthCalls++;
      return super.postMessage(data, transfer);
    }
  };
}

test("@voice @mcp @connectors ChatGPT iOS WebView delayed gesture expiry preserves audio, avoids audio_context_failed, and replays on next tap", async ({ page, request }) => {
  const headers = { "User-Agent": "ChatGPT-local-QA" };
  const { resources } = await rpc(request, "resources/list", {}, headers);
  const { contents } = await rpc(request, "resources/read", { uri: resources[0].uri }, headers);

  await page.goto("/health");
  await page.route("**/*", route => localMedia(route, { examples: true }) ?? route.abort());
  const events = await capture(page);

  await page.setContent(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
    <style>body{margin:0}iframe{display:block;width:100%;height:100vh;border:0}</style><iframe></iframe>`);

  await page.evaluate(({ html }) => {
    const frame = document.querySelector("iframe");
    window.methods = [];
    window.saves = [];
    window.addEventListener("message", event => {
      if (event.source !== frame.contentWindow || event.data?.jsonrpc !== "2.0") return;
      const { method, params, id } = event.data;
      window.methods.push(method);
      if (method === "ui/download-file") window.saves.push(params.contents[0].resource);
      if (id == null) return;
      const result = method === "ui/initialize" ? {
        protocolVersion: params.protocolVersion,
        hostInfo: { name: "ChatGPT", version: "1" },
        hostCapabilities: { updateModelContext: { structuredContent: {} }, downloadFile: {} },
        hostContext: {},
      } : {};
      event.source.postMessage({ jsonrpc: "2.0", id, result }, "*");
    });
    frame.srcdoc = html;
  }, {
    html: contents[0].text.replace(/<head>/i,
      `<head><meta http-equiv="Content-Security-Policy" content="media-src 'self' https://tooldrawer.app">`),
  });

  await page.waitForFunction(() => window.methods.includes("ui/notifications/initialized"), null, { timeout: 8000 });
  const frame = page.frameLocator("iframe");

  // Enable detailed panel diagnostics in the library so events flow to capture().
  await frame.locator("#toolSwitch").click();
  await frame.getByRole("button", { name: "Open ToolDrawer home library" }).click();
  await frame.getByText("Device & privacy").click();
  await frame.getByRole("checkbox", { name: /Share tool use/ }).check();
  await frame.getByRole("button", { name: /Make a voiceover from a script/ }).click();

  // Edit to a custom single-sentence script so the real worker path runs, and
  // simulate iOS WebView where gesture expires before synthesis completes.
  await frame.locator("#v-reader").click();
  await frame.locator("#v-editor").fill("A short synthetic sentence for gesture recovery.");
  const play = frame.locator("#v-playBtn");

  await play.evaluate(() => {
    window.__synthCalls = 0;
    window.__allowResume = false;
    window.__resumeCalls = 0;
    window.__scheduled = null;

    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      constructor(url, options) {
        if (options?.name === "ToolDrawer inference") {
          url = URL.createObjectURL(new Blob([`
            postMessage({ started: true });
            onmessage = ({ data: { input } }) => {
              if (input?.prepare) return postMessage({ result: {} });
              const pcm = Int16Array.from({ length: 48000 }, (_, i) => Math.round(Math.sin(i / 14) * 12000));
              setTimeout(() => postMessage({
                result: {
                  audio: new Uint8Array(pcm.buffer),
                  peaks: new Float32Array(200).fill(0.35),
                  sampling_rate: 24000,
                },
              }), 220);
            };
          `], { type: "text/javascript" }));
        }
        super(url, options);
      }
      postMessage(data, transfer) {
        if (data?.kind === "voice" && data?.input?.text) window.__synthCalls++;
        return super.postMessage(data, transfer);
      }
    };

    // Wrap AudioContext: simulate iOS WKWebView where AudioContext stays suspended
    // when the gesture has expired, then resumes cleanly on the user's next tap.
    const NativeAudioContext = window.AudioContext;
    const startOrig = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      if (this.buffer?.duration >= 1) window.__scheduled = this.buffer;
      return startOrig.apply(this, args);
    };
    window.AudioContext = class extends NativeAudioContext {
      constructor(opts) {
        super(opts);
        this.__blocked = true;
      }
      get state() {
        return this.__blocked ? "suspended" : super.state;
      }
      resume() {
        window.__resumeCalls++;
        if (!window.__allowResume) {
          return Promise.reject(new DOMException(
            "The request is not allowed by the user agent or the platform in the current context.",
            "NotAllowedError",
          ));
        }
        this.__blocked = false;
        return super.resume();
      }
    };
  });

  // First tap: triggers synthesis and synchronous unlock attempt; post-synthesis
  // auto-play is blocked by expired gesture.
  await play.click();
  await expect(frame.locator("#v-deckLeft")).toBeVisible();
  await expect(frame.locator("#v-deckLeft")).toHaveText("Audio ready. Tap Play to listen.");
  await expect(frame.locator("#v-err")).toBeHidden();
  await expect(play).toBeEnabled();
  await expect(play).toHaveAccessibleName("Play");
  await expect(frame.locator("#v-wavBtn")).toBeEnabled();
  expect(await play.evaluate(() => window.__synthCalls)).toBe(1);
  expect(await play.evaluate(() => window.__resumeCalls)).toBeGreaterThanOrEqual(1);

  const playback = () => events.filter(e => e.event === "playback");
  const errors = () => events.filter(e => e.event === "error");
  await expect.poll(() => playback().map(e => e.action)).toEqual(["blocked"]);
  expect(playback()[0]).toMatchObject({ tool: "voice", player: "web_audio", client: "openai" });
  expect(errors().some(e => e.err_code === "audio_context_failed")).toBe(false);
  expect(errors().some(e => e.err_code === "autoplay_blocked" && e.err_name === "NotAllowedError")).toBe(true);

  // User taps Play on a fresh gesture: resume now succeeds and replays the
  // preserved take immediately without re-synthesizing.
  await play.evaluate(() => { window.__allowResume = true; });
  await play.click();
  await expect(play).toHaveAccessibleName("Pause");
  await expect(frame.locator("#v-deckLeft")).toBeHidden();
  await expect.poll(async () => Number(await frame.locator("#v-wave").getAttribute("aria-valuenow"))).toBeGreaterThan(0.1);
  expect(await play.evaluate(() => window.__synthCalls)).toBe(1);
  // The 2 s clip can finish before this poll reads under load, so allow a
  // trailing "ended" but require exactly one block followed by one start.
  await expect.poll(() => playback().map(e => e.action).slice(0, 2)).toEqual(["blocked", "started"]);
  expect(playback().filter(e => e.action === "blocked")).toHaveLength(1);
  expect(playback().filter(e => e.action === "started")).toHaveLength(1);
  expect(playback()[1].run).toBe(playback()[0].run);
  expect(events.filter(e => e.event === "run_started")).toHaveLength(1);

  // Save WAV exports the preserved audio intact and matches the scheduled PCM.
  await frame.locator("#v-wavBtn").click();
  await frame.getByRole("dialog", { name: "Save file" }).getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.saves.length)).toBe(1);
  const saved = await page.evaluate(() => window.saves[0]);
  const bytes = Buffer.from(saved.blob, "base64");
  expect(wav(bytes)).toBeCloseTo(2, 1);
  const pcmHash = await play.evaluate(async () => {
    const samples = Int16Array.from(window.__scheduled.getChannelData(0), x => x * 32768);
    const digest = await crypto.subtle.digest("SHA-256", samples);
    return Array.from(new Uint8Array(digest));
  });
  expect(pcmHash).toEqual([...createHash("sha256").update(bytes.subarray(44)).digest()]);
  expect(events.every(validEvent)).toBe(true);
});

test("@voice iOS Safari media autoplay denial preserves audio, avoids permission_denied, replays without re-synthesizing, and saves intact WAV", async ({ page }) => {
  const events = await capture(page);
  await page.addInitScript(() => {
    localStorage.setItem("td-sound", "off");
    localStorage.setItem("td-metrics-v1", "on");
    window.__allowMediaPlay = false;
    window.__silentUnlocks = 0;
    const origPlay = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      if (this.src && this.src.startsWith("data:audio/wav;base64,")) {
        window.__silentUnlocks++;
        return Promise.resolve();
      }
      if (!window.__allowMediaPlay) {
        return Promise.reject(new DOMException(
          "The request is not allowed by the user agent or the platform in the current context.",
          "NotAllowedError",
        ));
      }
      return origPlay.apply(this, arguments);
    };
  });
  await page.addInitScript(installMockVoiceWorker, 150);

  await page.goto("/voice");
  await page.locator("#v-editBtn").click();
  await page.locator("#v-editor").fill("Testing Safari delayed autoplay recovery.");
  await page.locator("#v-editBtn").click();

  const play = page.locator("#v-playBtn");
  await play.click();

  // Synchronous silent-WAV unlock ran on the tap, and post-synthesis denial
  // left the take preserved with a calm ready-to-play prompt.
  await expect(page.locator("#v-deckLeft")).toBeVisible();
  await expect(page.locator("#v-deckLeft")).toHaveText("Audio ready. Tap Play to listen.");
  await expect(page.locator("#v-err")).toBeHidden();
  await expect(play).toBeEnabled();
  await expect(play).toHaveAccessibleName("Play");
  await expect(page.locator("#v-wavBtn")).toBeEnabled();
  expect(await page.evaluate(() => window.__silentUnlocks)).toBe(1);
  expect(await page.evaluate(() => window.__synthCalls)).toBe(1);

  await expect.poll(() => events.some(e => e.event === "playback" && e.action === "blocked")).toBe(true);
  const errors = events.filter(e => e.event === "error");
  expect(errors.some(e => e.err_code === "autoplay_blocked" && e.err_name === "NotAllowedError")).toBe(true);
  expect(errors.some(e => e.err_code === "permission_denied")).toBe(false);
  expect(errors.some(e => e.err_code === "audio_context_failed")).toBe(false);

  // User taps Play on a fresh gesture: immediately plays preserved audio with zero re-synthesis.
  await page.evaluate(() => { window.__allowMediaPlay = true; });
  await play.click();
  await expect(play).toHaveAccessibleName("Pause");
  await expect(page.locator("#v-deckLeft")).toBeHidden();
  await page.waitForFunction(() => !window.player.paused && window.player.currentTime > 0.1);
  expect(await page.evaluate(() => window.__synthCalls)).toBe(1);

  // Exported WAV stays intact (2 seconds of 24 kHz generated speech, not the 1-sample silent unlock WAV).
  expect(wav(await download(page, page.locator("#v-wavBtn"), /\.wav$/))).toBeCloseTo(2, 1);
  expect(events.every(validEvent)).toBe(true);
});

test("@voice WebGPU no-adapter fallback records model_load fallback and zero td_error", async ({ page }) => {
  const events = await capture(page);
  await page.addInitScript(() => {
    localStorage.setItem("td-sound", "off");
    localStorage.setItem("td-metrics-v1", "on");
    Object.defineProperty(navigator, "deviceMemory", { value: 16, configurable: true });
    Object.defineProperty(navigator, "gpu", {
      value: { requestAdapter: async () => null },
      configurable: true,
    });
  });

  await page.goto("/voice");
  await expect(page.locator("#v-playBtn")).toBeEnabled();

  await expect.poll(() =>
    events.some(e => e.event === "model_load" && e.action === "fallback" && e.err_code === "webgpu_no_adapter")
  ).toBe(true);
  const fallback = events.find(e => e.event === "model_load" && e.action === "fallback" && e.err_code === "webgpu_no_adapter");
  expect(fallback).toMatchObject({
    tool: "voice",
    model_id: "kokoro",
    backend: "wasm",
    fallback: true,
    err_name: "NotSupportedError",
    err_code: "webgpu_no_adapter",
  });
  expect(events.filter(e => e.event === "error")).toEqual([]);
  expect(events.every(validEvent)).toBe(true);
});
