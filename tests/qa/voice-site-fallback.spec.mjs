import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { qaRunUrl } from "../../scripts/loop/qa-run.mjs";
import { capture } from "./capture-metrics.mjs";

import { chromium, test, expect } from "@playwright/test";
import { withBuildFiles } from "../build-output.mjs";
import * as build from "../../src/worker/html.generated.js";

const { CHUNKS, SITE_TOOL_CHUNKS } = withBuildFiles(build);
const preview = Object.keys(CHUNKS).find(path => CHUNKS[path].includes("SpeechSynthesisUtterance") && path.startsWith("/chunk-"));

// Mount the shipped website module in a same-origin frame. Blocking Wasm
// and child frames forces the real engine failure without downloading a model.
async function restricted(page, reopened = false) {
  if (!reopened) await page.goto("/health");
  await page.evaluate(() => {
    const frame = document.createElement("iframe");
    frame.srcdoc = `<meta http-equiv="Content-Security-Policy" content="frame-src 'none'"><main></main>`;
    frame.id = "restricted";
    document.body.append(frame);
  });
  const frame = page.frameLocator("#restricted"), panel = frame.locator("main");
  await panel.evaluate(async (container, path) => {
    WebAssembly.Module = class { constructor() { throw new WebAssembly.CompileError(); } };
    window.attempts = window.listeners = window.engines = 0;
    // An offline srcdoc inherits the site's frame restriction too. Count
    // denials from the policy we installed and check actual frames separately.
    const policy = document.querySelector("meta[http-equiv=Content-Security-Policy]").content;
    document.addEventListener("securitypolicyviolation", e => {
      if (e.effectiveDirective === "frame-src" && e.originalPolicy === policy) window.attempts++;
    });
    new MutationObserver(changes => {
      for (const change of changes) for (const node of change.addedNodes) {
        if (node.nodeName === "IFRAME") window.engines++;
      }
    }).observe(document.body, { childList: true });
    window.spoken = [];
    const synth = {
      getVoices: () => [{ name: "Online", localService: false, lang: "en" }, { name: "Local", localService: true, lang: "en" }],
      speak: u => { window.spoken.push([u.voice.name, u.text]); u.onstart(); },
      cancel: () => window.spoken.push("stop"),
      addEventListener() { window.listeners++; },
      removeEventListener() { window.listeners--; },
    };
    Object.defineProperty(window, "speechSynthesis", { value: synth });
    window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
    const { siteVoiceTool } = await import(new URL(path, document.baseURI).href);
    window.tool = (await siteVoiceTool())({
      container, appEl: document.body, isStandalone: () => true,
      browserLink: () => Object.assign(document.createElement("a"), { href: "https://tooldrawer.app/voice" }),
    });
    window.tool.applyInput({ text: "A red kite." });
  }, SITE_TOOL_CHUNKS.voice[0]);
  await frame.locator("#v-playBtn").click();
  const alt = panel.locator("#v-alternate");
  await expect(alt).toBeVisible();
  await expect(alt.locator(".retry")).toBeEnabled();
  return { panel, alt };
}

for (const action of ["retry", "switch", "dispose", "reject"]) {
  test("@voice site device preview with a pending import and " + action, async ({ page }) => {
    expect(preview).toBeTruthy();
    expect(SITE_TOOL_CHUNKS.voice).not.toContain(preview);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const requested = Promise.withResolvers(), release = Promise.withResolvers();
    await page.route("**" + preview, async route => {
      requested.resolve();
      await release.promise;
      if (action === "reject") await route.abort();
      else await route.continue();
    });
    const { panel, alt } = await restricted(page);
    await requested.promise;
    const listen = alt.locator(".preview"), retry = alt.locator(".retry");
    await expect(listen).toBeHidden();
    if (action === "retry") {
      await retry.click();
      await expect.poll(() => panel.evaluate(() => window.attempts)).toBe(2);
      await expect(alt).toBeVisible();
    }
    if (action === "switch") await panel.evaluate(() => window.tool.onDeactivate());
    if (action === "dispose") await panel.evaluate(() => window.tool.dispose());
    const done = page.waitForEvent(action === "reject" ? "requestfailed" : "requestfinished", req => req.url().endsWith(preview));
    release.resolve();
    await done;
    await panel.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    if (action === "dispose" || action === "switch") {
      expect(await panel.evaluate(() => window.listeners)).toBe(0);
      // A chat host may retain the old DOM after hiding or disposing a tool.
      await retry.click();
      await panel.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      expect(await panel.evaluate(() => [window.attempts, window.listeners, window.spoken])).toEqual([1, 0, []]);
      await expect(listen).toBeHidden();
      if (action === "switch") await panel.evaluate(() => window.tool.onActivate());
    }
    if (action === "reject") {
      await expect(listen).toBeHidden();
      await expect(alt.locator("a")).toHaveAttribute("href", "https://tooldrawer.app/voice");
      await retry.click();
      await expect.poll(() => panel.evaluate(() => window.attempts)).toBe(2);
      await expect(alt).toBeVisible();
    } else if (action !== "dispose") {
      await expect(listen).toContainText("Listen with Local");
      expect(await panel.evaluate(() => window.listeners)).toBe(1);
      await listen.click();
      await retry.click();
      await expect.poll(() => panel.evaluate(() => window.attempts)).toBe(action === "retry" ? 3 : 2);
      expect(await panel.evaluate(() => window.spoken)).toEqual([["Local", "A red kite."], "stop"]);
      await panel.evaluate(() => window.tool.dispose());
      expect(await panel.evaluate(() => window.listeners)).toBe(0);
    }
    expect(errors).toEqual([]);
  });
}

test("@voice site device preview ignores stale taps and works on return", async ({ page }) => {
  const { panel, alt } = await restricted(page);
  const listen = alt.locator(".preview"), retry = alt.locator(".retry");
  await expect(listen).toBeVisible();
  await panel.evaluate(() => window.tool.onDeactivate());
  await listen.click();
  await retry.click();
  expect(await panel.evaluate(() => [window.attempts, window.spoken])).toEqual([1, []]);
  await panel.evaluate(() => window.tool.onActivate());
  await listen.click();
  await retry.click();
  await expect.poll(() => panel.evaluate(() => window.attempts)).toBe(2);
  await expect(retry).toBeFocused();
  await panel.evaluate(() => window.tool.dispose());
  await listen.click();
  await retry.click();
  expect(await panel.evaluate(() => [window.attempts, window.listeners, window.spoken]))
    .toEqual([2, 0, [["Local", "A red kite."], "stop"]]);
});

// Load the actual framed page and its styles. Locator clicks would follow
// Try again if the delayed preview moved it out from under the user's finger.
for (const width of [320, 390, 800]) for (const reject of [false, true]) {
  test(`@voice framed site keeps Retry in place at ${width} when preview ${reject ? "fails" : "loads"}`, async ({ page, baseURL }, info) => {
    await page.setViewportSize({ width: width + 40, height: 1050 });
    await page.addInitScript(() => {
      if (self === top) return;
      localStorage.setItem("td-sound", "off");
      Object.defineProperty(navigator, "connection", { value: { saveData: true } });
      WebAssembly.Module = class { constructor() { throw new WebAssembly.CompileError(); } };
      window.attempts = window.spoken = 0;
      document.addEventListener("securitypolicyviolation", e => { if (e.effectiveDirective === "frame-src") window.attempts++; });
      const synth = new EventTarget();
      synth.getVoices = () => [{ name: "Local", localService: true, lang: "en" }];
      synth.speak = u => { window.spoken++; u.onstart(); };
      synth.cancel = () => {};
      Object.defineProperty(window, "speechSynthesis", { value: synth });
      window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
    });
    await page.route("https://**", route => route.abort());
    await page.route("**/voice?*", async route => {
      const response = await route.fetch();
      await route.fulfill({ response, headers: { ...response.headers(), "content-security-policy": "frame-ancestors 'self'; frame-src 'none'" } });
    });
    const pending = page.waitForRequest("**" + preview);
    const release = Promise.withResolvers();
    await page.route("**" + preview, async route => {
      await release.promise;
      if (reject) await route.abort();
      else await route.continue();
    });
    await page.goto("/health");
    await page.evaluate(({ width, src }) => {
      const frame = document.createElement("iframe");
      frame.width = width;
      frame.height = 1000;
      frame.src = src;
      document.body.append(frame);
    }, { width, src: qaRunUrl(new URL("/voice#text=A%20red%20kite.", baseURL)) });
    const frame = page.frameLocator("iframe"), alt = frame.locator("#v-alternate");
    const retry = alt.locator(".retry"), listen = alt.locator(".preview");
    await expect(frame.locator("#v-reader")).toHaveText("A red kite.");
    await frame.locator("#v-playBtn").click();
    await pending;
    await expect(retry).toBeFocused();
    await retry.evaluate(el => document.fonts.ready.then(() => el.scrollIntoView({ block: "center" })));
    const before = await retry.boundingBox();
    await page.keyboard.press("Enter");
    await expect.poll(() => retry.evaluate(() => window.attempts)).toBe(2);
    await expect(retry).toBeFocused();
    // Compare the resting position after the key's press animation.
    await expect(retry).not.toHaveAttribute("data-down");
    await expect.poll(() => retry.boundingBox()).toEqual(before);
    const done = page.waitForEvent(reject ? "requestfailed" : "requestfinished", req => req.url().endsWith(preview));
    release.resolve();
    await done;
    if (reject) await expect(listen).toBeHidden();
    else await expect(listen).toBeVisible();
    await expect(retry).toBeFocused();
    const after = await retry.boundingBox();
    await page.touchscreen.tap(before.x + before.width / 2, before.y + before.height / 2);
    const spoken = await retry.evaluate(() => window.spoken);
    await info.attach("retry-target", { body: JSON.stringify({ width, reject, before, after, spoken }), contentType: "application/json" });
    expect(spoken).toBe(0);
    expect(after).toEqual(before);
    await expect.poll(() => retry.evaluate(() => window.attempts)).toBe(3);
    await expect(retry).toBeFocused();
    await expect.poll(() => retry.boundingBox()).toEqual(before);
  });
}

test("@voice site device preview reopens from the offline build", async ({ baseURL, channel, launchOptions }) => {
  test.setTimeout(90000);
  const profile = mkdtempSync(join(tmpdir(), "td-voice-site-"));
  const url = qaRunUrl(new URL("/voice", baseURL));
  let context;
  async function launch(offline) {
    context = await chromium.launchPersistentContext(profile, { ...launchOptions, channel, headless: true, serviceWorkers: "allow", offline });
    await context.addInitScript(() => {
      Object.defineProperty(navigator, "connection", {value:{saveData:true}});
      window.Worker = class { postMessage() {} terminate() {} };
    });
    return context.pages()[0];
  }
  try {
    let page = await launch(false);
    let fetched = 0;
    page.on("request", req => { if (req.url().endsWith(preview)) fetched++; });
    await page.goto(url);
    await expect(page.locator("#v-reader")).toContainText("tiny radio");
    await page.locator("#v-editBtn").click();
    await expect(page.locator("#v-editor")).toBeVisible();
    expect(fetched).toBe(0);
    // Install the real app shell without asking for a speech model.
    expect(await page.evaluate(async path => {
      await navigator.serviceWorker.register("/sw.js?manual");
      await navigator.serviceWorker.ready;
      for (const key of await caches.keys()) {
        if (!key.startsWith("td-offline-")) continue;
        const cache = await caches.open(key);
        if ((await cache.match("/td-offline-complete")) && (await cache.match("/voice")) && (await cache.match(path))) return true;
      }
      return false;
    }, preview)).toBe(true);
    await context.close();
    for (const name of ["Cache", "Code Cache"]) rmSync(join(profile, "Default", name), { recursive: true, force: true });
    page = await launch(true);
    const response = await page.goto(url);
    expect(response.fromServiceWorker()).toBe(true);
    await expect(page.locator("#v-reader")).toContainText("tiny radio");
    const source = page.waitForResponse(res => res.url().endsWith(preview));
    const { panel, alt } = await restricted(page, true);
    expect((await source).fromServiceWorker()).toBe(true);
    await alt.locator(".preview").click();
    expect(await panel.evaluate(() => window.spoken)).toEqual([["Local", "A red kite."]]);
    const attempts = () => panel.evaluate(() => [window.attempts, window.engines]);
    await expect.poll(attempts).toEqual([1, 1]);
    await alt.locator(".retry").click();
    await expect.poll(attempts).toEqual([2, 2]);
  } finally {
    await context?.close();
    rmSync(profile, { recursive: true, force: true });
  }
});

test("@voice site device preview never blocks Play or a same-script retry", async ({ page }) => {
  const events = await capture(page), requested = [];
  page.on("request", req => { if (req.url().endsWith(preview)) requested.push(req.url()); });
  await page.addInitScript(() => {
    localStorage.setItem("td-sound", "off");
    localStorage.setItem("td-metrics-v1", "on");
    localStorage.setItem("tooldrawer:voice-model", "small");
    Object.defineProperty(navigator, "connection", { value: { saveData: true } });
    window.Worker = class {
      constructor() { setTimeout(() => this.onmessage?.({ data: { started: true } })); }
      postMessage() { queueMicrotask(() => this.onmessage?.({ data: { error: "Failed to fetch", errorName: "TypeError" } })); }
      terminate() {}
    };
  });
  await page.goto("/voice#text=A%20red%20kite.");
  const play = page.locator("#v-playBtn");
  const starts = () => events.filter(e => e.event === "run_started" && e.tool === "voice");
  for (let count = 1; count <= 2; count++) {
    await play.click();
    await expect.poll(() => starts().length).toBe(count);
    await expect(page.locator("#v-err")).toContainText("download");
    await expect(page.locator("#v-reader")).toHaveText("A red kite.");
    await expect(play).toBeEnabled();
  }
  expect(starts()[0].run).toBeTruthy();
  expect(starts()[1].retry_of).toBe(starts()[0].run);
  expect(requested).toEqual([]);
});
