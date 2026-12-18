import { test, expect } from "../fixture.mjs";

test("@voice switching to document and back keeps both drafts", async ({ page }) => {
  // The website shows five apps, so it has no Script and Document toggle.
  // Switch with the tool switcher, as a visitor would.
  const switchTo = async (query, path) => {
    await page.locator("#toolSwitch").click();
    const search = page.getByRole("dialog", { name: "Tool drawer" }).getByRole("searchbox");
    await search.fill(query);
    await expect(page.locator("#toolDrawer button.dr-item.kb")).toHaveAttribute("data-tool", path);
    await search.press("Enter");
    await expect(page).toHaveURL(new RegExp("/" + path + "$"));
  };
  await page.goto("/voice");
  await expect(page.locator("#voiceModes")).toBeHidden();
  await page.locator("#v-editBtn").click();
  await page.locator("#v-editor").fill("Here is my script.");
  await switchTo("audiobook", "audiobook");
  const article = page.getByLabel("Or paste an article to narrate…");
  await article.fill("Chapter one. A different draft.");
  await page.getByRole("button", { name: "Set up chapters" }).click();
  await expect(page.getByLabel("Narrator", { exact: true }).locator("option")).toHaveCount(8);
  await switchTo("text to speech", "voice");
  await expect(page.locator("#v-reader")).toHaveText("Here is my script.");
  await page.goBack();
  await expect(page.getByLabel("Book text")).toHaveValue("Chapter one. A different draft.");
});

test("@voice all twelve previews play without starting a model download", async ({ page }) => {
  // Keep data saver coverage independent of normal automatic preparation.
  await page.addInitScript(() => Object.defineProperty(navigator, "connection", { value: { saveData: true } }));
  const downloads = [];
  page.on("request", req => {
    if (/models\.tooldrawer\.app|\.onnx|\.bin$/.test(req.url())) downloads.push(req.url());
  });
  await page.goto("/voice");
  await page.locator(".voices summary").click();
  const voices = page.locator("#v-keys .key");
  await expect(voices).toHaveCount(12);
  for (const voice of await voices.all()) {
    const name = await voice.locator(".kname").innerText();
    const sample = page.getByRole("button", {name:"Hear " + name});
    await expect(sample).toHaveAccessibleName("Hear " + name);
    await sample.click();
    await expect.poll(() => page.evaluate(() => window.player.currentTime)).toBeGreaterThan(0.05);
    await expect.poll(() => page.evaluate(() => window.player.currentSrc)).toContain("/voices/names/" + name.toLowerCase() + "-name.mp3");
    await sample.click();
    expect(await page.evaluate(() => window.player.paused)).toBe(true);
  }
  expect(downloads).toEqual([]);
});

test("@voice opening starts one script-free load, editing preserves it and Play joins it", async ({ page }) => {
  await page.addInitScript(() => {
    window.loads = [];
    window.Worker = class extends Worker {
      constructor(url, options) {
        super(options?.name === "ToolDrawer inference" ? URL.createObjectURL(new Blob([
          "postMessage({started:true}); onmessage=()=>postMessage({progress:{phase:'download',mb:25}})"
        ], { type: "text/javascript" })) : url, options);
      }
      postMessage(data, ...rest) {
        if (data.kind === "voice") loads.push(data.input);
        super.postMessage(data, ...rest);
      }
    };
  });
  await page.goto("/voice");
  await expect.poll(() => page.evaluate(() => loads.length)).toBe(1);
  await expect(page.locator("#v-deckLeft")).toBeHidden();
  const edit = page.locator("#v-editBtn");
  await edit.click();
  await page.locator("#v-editor").fill("The draft stays here.");
  await edit.click();
  await page.locator("#v-playBtn").click();
  await expect(page.locator("#v-playBtn")).toBeDisabled();
  expect(await page.evaluate(() => loads)).toEqual([{ prepare: true }]);
  await page.locator("#v-cancel").click();
  await expect(page.locator("#v-cancel")).toBeHidden();
  await expect(page.locator("#v-reader")).toHaveText("The draft stays here.");
  await page.locator("#v-playBtn").click();
  await expect.poll(() => page.evaluate(() => loads.length)).toBe(2);
  await page.locator("#v-cancel").click();
});

test("@voice all 48 built-in takes play while inference is stalled and survive reload", async ({ page }) => {
  await page.addInitScript(() => {
    window.jobs = [];
    window.Worker = class extends Worker {
      constructor(url, options) {
        super(options?.name === "ToolDrawer inference" ? URL.createObjectURL(new Blob([
          "postMessage({started:true});onmessage=()=>postMessage({progress:{phase:'download',mb:10}})"
        ], { type: "text/javascript" })) : url, options);
      }
      postMessage(data, ...args) {
        if (data.kind === "voice") jobs.push(data.input);
        super.postMessage(data, ...args);
      }
    };
  });
  const timing = await (await page.request.get("/examples/speech/v1/timing.json")).json();
  await page.goto("/voice");
  await page.locator(".voices summary").click();
  await page.locator("#v-examples").click();
  const timings = [];
  for (const id of ["radio", "draft", "pitch", "story"]) {
    if (id !== "radio") await page.locator('[data-sample="' + id + '"]').click();
    for (const voice of await page.locator("#v-keys .key").all()) {
      await voice.click();
      await page.locator(".voices summary").click();
      const name = (await voice.locator(".kname").innerText()).toLowerCase();
      const key = Object.keys(timing).find(k => k.endsWith("_" + name + "-" + id));
      const result = await page.evaluate(() => new Promise(resolve => {
        const start = performance.now();
        function playing() {
          if (!player.currentSrc.startsWith("blob:")) return;
          player.removeEventListener("playing", playing);
          resolve([performance.now() - start, player.duration]);
        }
        player.addEventListener("playing", playing);
        document.querySelector("#v-playBtn").click();
      }));
      expect(result[1]).toBeCloseTo(timing[key].reduce((a, b) => a + b) / 24000, 2);
      timings.push(result[0]);
    }
  }
  expect(timings).toHaveLength(48);
  console.log("Tap to playing (ms)", timings.sort((a, b) => a - b));
  expect(await page.evaluate(() => jobs.length > 0 && jobs.every(input => input.prepare && !input.text))).toBe(true);
  await page.route("**/examples/speech/**", route => route.abort());
  await page.reload();
  await page.locator("#v-playBtn").click();
  await page.waitForFunction(() => player.currentTime > 0.05, null, { timeout: 5000 });
});

test("@voice loading a draft never offers or plays another device voice", async ({ page }) => {
  await page.addInitScript(() => {
    window.spoken = [];
    Object.defineProperty(window, "speechSynthesis", { value: {
      getVoices: () => [{ name: "Cloud", lang: "en", localService: false, default: true },
        { name: "Local", lang: "en-US", localService: true }],
      speak: u => { spoken.push([u.voice.name, u.text]); u.onstart(); },
      cancel: () => spoken.push("stop"), addEventListener() {}, removeEventListener() {},
    } });
    window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
    window.Worker = class extends Worker {
      constructor() { super(URL.createObjectURL(new Blob(["postMessage({started:true})"], { type: "text/javascript" }))); }
    };
  });
  await page.goto("/voice#text=Local%20draft");
  await expect(page.locator("#v-reader")).toHaveText("Local draft");
  await expect(page.getByText(/Preview with Local|Listen now with/)).toHaveCount(0);
  await page.locator("#v-editBtn").click();
  expect(await page.evaluate(() => spoken)).toEqual([]);
});

test("@voice switching samples cancels a pending recording and plays only the latest", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "connection", { value: { saveData: true } }));
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route("**/af_heart-radio.mp3", async route => {
    await held;
    await route.continue().catch(() => {});
  });
  await page.goto("/voice");
  const play = page.locator("#v-playBtn");
  const request = page.waitForRequest("**/af_heart-radio.mp3");
  await play.click();
  await request;
  try {
    await page.locator("#v-examples").click();
    await page.locator('[data-sample="story"]').click();
    await play.click();
    await expect(play).toHaveAccessibleName("Pause");
    expect(await page.evaluate(() => player.duration)).toBeGreaterThan(10);
  } finally { release(); }
  await expect(page.locator("#v-voiceMeta")).toContainText("George");
  await expect(page.locator("#v-reader")).toContainText("lighthouse");
});

test("@voice first visit keeps the draft and Play visible with optional controls folded", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "connection", { value: { saveData: true } }));
  await page.goto("/voice");
  await expect(page.locator("#v-reader")).toContainText("tiny radio");
  await expect(page.locator("#v-playBtn")).toBeInViewport({ ratio: 1 });
  await expect(page.locator("#v-voiceMeta")).toHaveText("Heart");
  for (const selector of ["#v-chips", "#v-keys", "#v-model", "#v-deckLeft", "#tool-guide ol", "#cacheInfo"])
    await expect(page.locator(selector)).toBeHidden();
  const examples = page.getByRole("button", { name: "Examples", exact: true });
  await examples.tap();
  await expect(examples).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("#v-chips .chip:visible")).toHaveCount(3);
  await examples.tap();
  await expect(page.locator("#v-chips")).toBeHidden();
  await page.getByRole("button", { name: "Edit text", exact: true }).tap();
  await page.locator("#v-editor").fill("Here is my text.");
  await expect(page.locator("#v-deckLeft")).toContainText("downloads the voice");
  await page.getByRole("button", { name: "Done", exact: true }).tap();
  await expect(page.locator("#v-reader")).toHaveText("Here is my text.");
});

test("@voice preloads the selected example and plays it offline with a labelled key", async ({ page }) => {
  await page.addInitScript(() => {
    window.Worker = class extends Worker {
      constructor() { super(URL.createObjectURL(new Blob(["postMessage({started:true})"], {type:"text/javascript"}))); }
    };
  });
  const first = page.waitForResponse("**/af_heart-radio.mp3");
  await page.goto("/voice");
  expect((await first).ok()).toBe(true);
  await page.locator(".voices summary").click();
  const ready = page.waitForResponse("**/quick_luna-radio.mp3");
  await page.getByRole("radio", {name:/^Luna/}).click();
  expect((await ready).ok()).toBe(true);
  await expect.poll(() => page.evaluate(async () => !!await caches.match("/examples/speech/v1/quick_luna-radio.mp3"))).toBe(true);
  await page.route("**/examples/speech/**", route => route.abort());
  await page.evaluate(() => caches.delete("tooldrawer-sample-v1"));
  const play = page.locator("#v-playBtn");
  for (const label of ["Play", "Pause"]) {
    await expect(play).toHaveAccessibleName(label);
    expect(await play.locator(".cap").evaluate(el => getComputedStyle(el, "::after").content)).toBe(JSON.stringify(label));
    await play.click();
  }
  await expect(play).toHaveAccessibleName("Play");
});
