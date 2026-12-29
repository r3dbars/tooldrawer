import { capture } from "./capture-metrics.mjs";
import { test, expect, wav, download, fits, blockNextDownload } from "./fixture.mjs";

async function open(page, query = "") {
  await page.addInitScript(() => { if (location.protocol === "http:") localStorage.setItem("tooldrawer:voice-model", "small"); });
  await page.goto("/voice" + query);
  await expect(page.locator("#v-model")).toHaveValue("small");
}

const play = page => page.locator("#v-playBtn").click();
const media = page => page.evaluate(() => ({
  src: player.src, time: player.currentTime, duration: player.duration,
  paused: player.paused, ended: player.ended, speed: player.playbackRate,
}));
async function playing(page, after = 0.08) {
  await page.waitForFunction(t => {
    if (!document.querySelector("#v-err").hidden) throw Error(document.querySelector("#v-err").innerText);
    return !player.paused && player.src.startsWith("blob:") && player.currentTime > t;
  }, after, { timeout: 120_000 });
  await expect(page.locator("#v-playBtn")).toHaveAccessibleName("Pause");
  return media(page);
}

async function checkCacheConfirmation(page, src) {
  await page.getByRole("button", { name: "How it works" }).click();
  const clear = page.locator("#clearCacheBtn");
  const clearWith = async accept => {
    await clear.click();
    // The app checks saved models before the box opens. The click below waits for it.
    const box = page.getByRole("dialog", { name: "discard Text to Speech audio" });
    await box.getByRole("button", { name: accept ? "Clear" : "Keep them" }).click();
    await expect(box).toHaveCount(0);
  };
  await clearWith(false);
  await expect(clear).toBeEnabled();
  expect((await media(page)).src).toBe(src);
  await clearWith(true);
  await expect.poll(async () => (await media(page)).src).toBe("");
  await expect(clear).toBeEnabled();
  expect(await page.evaluate(() => caches.keys())).toEqual([]);
}

test("@voice pause, resume, export while playing, finish and replay", async ({ page }) => {
  const events = await capture(page);
  await page.addInitScript(() => localStorage.setItem("td-metrics-v1", "on"));
  await open(page);
  await play(page);
  const first = await playing(page);
  await play(page);
  const paused = await media(page);
  expect(paused.src).toBe(first.src);
  expect(paused.paused).toBe(true);
  expect(paused.time).toBeGreaterThanOrEqual(first.time);
  await expect(page.locator("#v-playBtn")).toHaveAccessibleName("Play");
  await play(page);
  await playing(page, paused.time + 0.1);
  const bytes = await download(page, page.locator("#v-wavBtn"), /\.wav$/);
  expect(wav(bytes)).toBeCloseTo(first.duration, 2);
  expect((await playing(page)).src).toBe(first.src);
  await page.locator("#v-speed").click({clickCount:2});
  expect(wav(await download(page, page.locator("#v-wavBtn"), /\.wav$/))).toBeCloseTo(first.duration / 1.5, 2);
  await page.waitForFunction(() => player.ended);
  await expect(page.locator("#v-playBtn")).toHaveAccessibleName("Play");
  await play(page);
  expect((await playing(page)).src).toBe(first.src);
  const actions = () => events.filter(e => e.event === "playback").map(e => e.action);
  await expect.poll(actions).toContain("replayed");
  expect(actions().filter(a => a === "started")).toHaveLength(1);
  expect(actions()).toEqual(expect.arrayContaining(["paused", "resumed", "speed", "ended"]));
  await checkCacheConfirmation(page, first.src);
});

test("@voice @mobile switch samples during loading, playback and replay, latest wins", async ({ page }, info) => {
  await page.route("**/examples/speech/**", route => route.abort());
  await open(page);
  await page.locator("#v-examples").click();
  const sample = id => page.locator('[data-sample="' + id + '"]').tap();
  const button = page.locator("#v-playBtn");
  const cancel = page.locator("#v-cancel");
  await info.attach("voice.png", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
  await sample("draft");
  await expect(button).toHaveAccessibleName("Play");
  await button.tap();
  await expect(cancel).toBeVisible();
  await expect(button).toBeDisabled();
  await sample("pitch");
  await expect(cancel).toBeHidden();
  await expect(page.locator("#v-reader")).toContainText("ToolDrawer gives");
  await button.tap();
  const pitch = await playing(page);
  // A second Add to chat link used to appear on completion and wrap the footer under Safari's toolbar.
  await expect(page.locator("#standaloneBar .sb-add")).toBeHidden();
  await expect(page.locator(".topbar [data-open-add]")).toBeVisible();
  await sample("story");
  expect(await media(page)).toMatchObject({ paused: true, src: "" });
  await button.tap();
  const story = await playing(page);
  expect(story.src).not.toBe(pitch.src);
  await expect(page.locator("#v-voiceMeta")).toContainText("George");
  await expect(page.locator("#v-reader")).toContainText("lighthouse");
  for (const id of ["draft", "pitch", "story", "draft", "pitch"]) {
    await sample(id);
    await button.tap();
  }
  expect((await playing(page)).src).toBe(pitch.src);
  await expect(page.locator("#v-voiceMeta")).toContainText("Adam");
  await expect(page.locator("#v-err")).toBeHidden();
  await fits(page);
});

test("@voice @keyboard edit, blanks, decimals, links, copy, error and retry", async ({ page }) => {
  await open(page);
  await page.locator("#v-reader .sent").first().click();
  const editor = page.locator("#v-editor");
  for (const value of ["", "   ", "!!!"]) {
    await editor.fill(value);
    await expect(page.locator("#v-playBtn")).toBeDisabled();
    await expect(page.locator("#v-wavBtn")).toBeDisabled();
  }
  const text = "Dr. Ada paid $3.50 at example.com. Next up!";
  await editor.fill(text);
  await editor.press("Escape");
  await expect(page.locator("#v-reader")).toHaveText(text);
  // Escape returns focus to Edit text, not to the top of the page.
  await expect(page.locator("#v-editBtn")).toBeFocused();
  await page.getByRole("button", { name: "Copy text" }).click();
  expect(await page.evaluate(() => window.copied)).toBe(text);
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => { throw Error("Blocked"); };
    document.execCommand = () => false;
  });
  await page.getByRole("button", { name: "Copy text" }).click();
  await expect(page.locator("#v-err")).toContainText("blocked");
  await page.evaluate(() => { navigator.clipboard.writeText = async text => { window.retry = text; }; });
  await page.getByRole("button", { name: "Copy text" }).click();
  expect(await page.evaluate(() => window.retry)).toBe(text);
  await expect(page.locator("#v-err")).toBeHidden();
  await page.locator("#v-editBtn").click();
  await editor.fill("A new script. This one is ready.");
  await editor.press("Control+Enter");
  await playing(page);
  await page.locator("#v-editBtn").click();
  expect((await media(page)).paused).toBe(true);
});

test("@voice @error successful WAV and preview retries dismiss their own errors", async ({ page }) => {
  await open(page);
  const error = page.locator("#v-err"), save = page.locator("#v-wavBtn");
  await blockNextDownload(page);
  await save.click();
  await expect(error).toContainText("save the WAV", { timeout: 120_000 });
  expect(wav(await download(page, save, /\.wav$/))).toBeGreaterThan(1);
  await expect.soft(error).toBeHidden();

  await page.route("**/examples/voices/names/**", route => route.abort(), { times: 1 });
  await page.locator(".voices summary").click();
  const hear = page.getByRole("button", { name: "Hear Heart", exact: true });
  await hear.click();
  await expect(error).toContainText("play this sample");
  await hear.click();
  await expect(hear).toHaveAttribute("aria-pressed", "true");
  await expect(error).toBeHidden();
});

test("@voice @keyboard rates, waveform, skips, sentence jumps and drawer", async ({ page }) => {
  await open(page);
  await page.keyboard.press("Space");
  const first = await playing(page);
  await page.keyboard.press("Space");
  await expect(page.locator("#v-playBtn")).toHaveAccessibleName("Play");
  for (const rate of ["1.25", "1.5", "0.8", "1"]) {
    await page.locator("#v-speed").click();
    expect((await media(page)).speed).toBe(+rate);
  }
  const wave = page.locator("#v-wave");
  const box = await wave.boundingBox();
  await wave.click({ position: { x: box.width * 0.5, y: 15 } });
  expect((await media(page)).time).toBeCloseTo(first.duration * 0.5, 1);
  await wave.press("Home");
  await wave.press("ArrowRight");
  expect((await media(page)).time).toBeCloseTo(1, 1);
  await wave.press("Shift+ArrowRight");
  expect((await media(page)).time).toBeCloseTo(6, 1);
  await wave.press("Shift+ArrowLeft");
  expect((await media(page)).time).toBeCloseTo(1, 1);
  await page.locator("#v-reader .sent").nth(1).press("Enter");
  await playing(page, 1.5);
  await page.locator("#toolSwitch").click();
  await page.locator('.dr-item[data-tool="transcribe"]').click();
  await expect(page.locator("#tx-sampleBtn")).toBeVisible();
  expect((await media(page)).paused).toBe(true);
  await page.locator("#toolSwitch").click();
  await page.locator('.dr-item[data-tool="voice"]').click();
  await expect(page.locator("#v-playBtn")).toBeVisible();
  await play(page);
  await playing(page);
});

test("@voice export before play, all twelve voices from Kokoro and Kitten, cached selection and clear", async ({ page }) => {
  await open(page, "?text=Hello%20from%20the%20sea.&voice=Bella");
  const allKeys = page.locator("#v-keys .key");
  await expect(page.locator("#v-voiceMeta")).toContainText("Bella");
  await page.locator(".voices summary").click();
  await expect(allKeys).toHaveCount(12);
  const keys = await allKeys.all();
  await keys[1].press("ArrowLeft");
  await fits(page);
  const urls = new Set();
  for (let i = 0; i < 12; i++) {
    if (i) await page.locator(".voices summary").click();
    await keys[i].click();
    await expect(keys[i]).toHaveAttribute("aria-checked", "true");
    const bytes = await download(page, page.locator("#v-wavBtn"), /\.wav$/);
    expect(wav(bytes)).toBeGreaterThan(0.3);
    const take = await media(page);
    expect(take.paused).toBe(true);
    urls.add(take.src);
  }
  expect(urls.size).toBe(12);
  await page.locator(".voices summary").click();
  await keys[10].click();
  expect((await media(page)).src).toBe([...urls][10]);
  await play(page);
  await playing(page);
  await checkCacheConfirmation(page, [...urls][10]);
});

test("@voice @error cancel, change voice during generation, retry and replay without network", { tag: "@required" }, async ({ page }) => {
  await open(page, "?text=Cancel%20this%20draft.");
  await play(page);
  await page.locator("#v-cancel").click();
  await expect(page.locator("#v-playBtn")).toBeEnabled();
  await page.locator(".voices summary").click();
  await play(page);
  await page.locator("#v-keys .key").nth(2).click();
  await expect(page.locator("#v-playBtn")).toBeEnabled();
  await play(page);
  await playing(page);
  await play(page);
  await page.context().setOffline(true);
  await play(page);
  await playing(page);
});

test("@voice @connect Voice plays the requested text when the main runtime host is unreachable", async ({ page, context }) => {
  const urls = [];
  context.on("request", request => urls.push(request.url()));
  await context.route("https://cdn.jsdelivr.net/**", route => route.abort("namenotresolved"));
  const script = "The red kite sailed over the dunes.";
  await open(page, "#text=" + encodeURIComponent(script));
  await expect(page.locator("#v-reader")).toHaveText(script);
  await play(page);
  const first = await playing(page);
  const bytes = await download(page, page.locator("#v-wavBtn"), /\.wav$/);
  expect(wav(bytes)).toBeCloseTo(first.duration, 2);
  expect(urls.some(url => url.startsWith("https://fastly.jsdelivr.net/npm/kokoro-js@"))).toBe(true);
  expect(urls.some(url => url.startsWith("https://fastly.jsdelivr.net/") && url.endsWith(".wasm"))).toBe(true);
});

test("@voice @error blocked model download shows a recoverable error", async ({ page, context }) => {
  const runtime = "**/kokoro-js@*/dist/kokoro.web.js";
  let blocked = 0;
  await context.route(runtime, route => { blocked++; return route.abort("failed"); });
  await open(page, "?text=Read%20my%20script.");
  await play(page);
  // A blocked runtime script is a code-load failure: the message says what to do, without the code.
  await expect(page.locator("#v-err")).toHaveText("The voice couldn’t download. Check your connection, then press Play again.", { timeout: 30000 });
  expect(blocked).toBeGreaterThan(0);
  await context.unroute(runtime);
  await expect(page.locator("#v-playBtn")).toBeEnabled();
  await play(page);
  await playing(page);
  await expect(page.locator("#v-err")).toBeHidden();
});

test("@voice @error autoplay denied once, recover without generating twice", async ({ page }) => {
  await page.addInitScript(() => {
    const play = HTMLMediaElement.prototype.play;
    let denied = false;
    HTMLMediaElement.prototype.play = function () {
      if (!denied && this.src.startsWith("blob:")) {
        denied = true;
        return Promise.reject(new DOMException("Blocked", "NotAllowedError"));
      }
      return play.call(this);
    };
  });
  await open(page);
  await play(page);
  await expect(page.locator("#v-deckLeft")).toHaveText(/Tap Play/, { timeout: 90000 });
  const first = await media(page);
  expect(first.paused).toBe(true);
  await play(page);
  expect((await playing(page)).src).toBe(first.src);
  await expect(page.locator("#v-deckLeft")).toBeHidden();
});

test("@voice @mobile long text, editing during synthesis, keyboard cancel and play", async ({ page }) => {
  await open(page);
  await page.locator("#v-editBtn").click();
  const editor = page.locator("#v-editor");
  await editor.fill("A long sentence full of words. ".repeat(100) + "x".repeat(400));
  await editor.press("Escape");
  await expect(page.locator("#v-reader .sent")).toHaveCount(102);
  await fits(page);
  await play(page);
  await expect(page.locator("#v-cancel")).toBeVisible();
  await page.locator("#v-editBtn").click();
  await expect(page.locator("#v-cancel")).toBeHidden();
  await editor.fill("A short replacement.");
  await editor.press("Meta+Enter");
  await playing(page);
  await expect(page.locator("#v-reader")).toHaveText("A short replacement.");
});

test("@voice @mobile words the voice cannot read are named, skipped and never block the rest", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  await page.locator("#v-reader .sent").first().click();
  const editor = page.locator("#v-editor"), note = page.locator("#v-skips"), error = page.locator("#v-err");
  const render = async text => {
    await editor.fill(text);
    return download(page, page.locator("#v-wavBtn"), /\.wav$/);
  };
  const plain = await render("The café opens at nine for €5.");
  await expect(note).toBeHidden();
  await page.locator("#v-editBtn").click();
  const mixed = await render("The café 咖啡店 opens at nine for €5.");
  await expect(note).toHaveText("This voice reads English text only. It skips 咖啡店.");
  expect(wav(mixed)).toBeCloseTo(wav(plain), 2);
  await fits(page);
  await page.screenshot({ path: test.info().outputPath("skipped-words.png"), fullPage: true });

  await page.locator("#v-editBtn").click();
  const english = await render("The café opens at nine for 5 euros.");
  expect(plain.equals(english)).toBe(true);
  expect(mixed.equals(english)).toBe(true);

  await page.locator("#v-editBtn").click();
  await editor.fill("Привет, как дела?");
  // Nothing here can be read, so there is nothing to play or save, and the note says why.
  await expect(page.locator("#v-playBtn")).toBeDisabled();
  await expect(page.locator("#v-wavBtn")).toBeDisabled();
  await expect(note).toHaveText("This voice reads English text only.");
  expect((await media(page)).paused).toBe(true);
  await editor.fill("All English again.");
  await expect(note).toBeHidden();
  await expect(error).toBeHidden();
  await play(page);
  await playing(page);
});

test("@voice @mobile a pressed sentence is the one you edit, and Play starts at the fix", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  // A script being made plays as it comes, on the audio clock and not in the player. Note the speech lined up there.
  await page.addInitScript(() => {
    window.lined = [];
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (at = 0, skip = 0, ...rest) {
      if (this.context.sampleRate === 24000 && this.buffer?.duration >= 1) lined.push(this.buffer.duration - skip);
      return start.call(this, at, skip, ...rest);
    };
  });
  await open(page);
  const editor = page.locator("#v-editor"), sentence = n => page.locator("#v-reader .sent").nth(n - 1);
  const line = n => `Line ${n} tells of a small boat and the gulls that followed it.`;
  const script = Array.from({ length: 30 }, (_, i) => line(i + 1)).join(" ").replace("Line 9 ", "\n\nLine 9 ");
  await page.locator("#v-editBtn").click();
  await editor.fill(script);
  await editor.press("Escape");
  await sentence(20).click();
  await expect(editor).toBeFocused();
  // Selected, and on screen: what is above it fills less than the box has scrolled past plus its height.
  const spot = await editor.evaluate(el => {
    const chosen = el.value.slice(el.selectionStart, el.selectionEnd), { value, scrollTop: top, clientHeight: box, selectionStart, selectionEnd } = el;
    const down = end => { el.value = value.slice(0, end); return el.scrollHeight; };
    const result = { chosen, start: down(selectionStart) - top, end: down(selectionEnd) - top, box };
    el.value = value;
    return result;
  });
  expect(spot.chosen).toBe(line(20));
  expect(spot.start).toBeGreaterThan(20);
  expect(spot.end).toBeLessThanOrEqual(spot.box);
  await fits(page);

  const short = Array.from({ length: 8 }, (_, i) => line(i + 1)).join(" ");
  await editor.fill(short);
  const before = wav(await download(page, page.locator("#v-wavBtn"), /\.wav$/));
  await page.locator("#v-editBtn").click();
  await editor.fill(short.replace("Line 6 tells", "Line 6 speaks"));
  // Every sentence that is lit from here on.
  await page.evaluate(() => {
    window.lit = [];
    lined.length = mediaLog.length = 0;
    const reader = document.querySelector("#v-reader");
    new MutationObserver(() => {
      const n = [...reader.querySelectorAll(".sent")].findIndex(s => s.classList.contains("active")) + 1;
      if (n && lit.at(-1) !== n) lit.push(n);
    }).observe(reader, { subtree: true, childList: true, attributes: true, attributeFilter: ["class"] });
  });
  await play(page);
  await expect(sentence(6)).toHaveClass(/active/, { timeout: 60_000 });
  await expect(page.locator("#v-playBtn")).toHaveAccessibleName("Pause");
  // It reads on from the fix to the end, and never lights a sentence before it.
  await expect(sentence(8)).toHaveClass(/active/, { timeout: 60_000 });
  expect(await page.evaluate(() => lit)).toEqual([6, 7, 8]);
  await expect.poll(() => page.evaluate(() => {
    const [m, s] = document.querySelector("#v-cur").innerText.split(":").map(Number);
    return m * 60 + s;
  })).toBeGreaterThan(before / 2);
  // The file still holds every sentence.
  await expect(page.locator("#v-wavBtn")).not.toHaveAttribute("data-saved", /.*/);
  expect(Math.abs(wav(await download(page, page.locator("#v-wavBtn"), /\.wav$/)) - before)).toBeLessThan(1.5);
  // What was sounded is the last three sentences of eight, on whichever of the two it played.
  const sounded = await page.evaluate(() => {
    const player = mediaLog.find(x => x.event === "playing");
    return lined.reduce((sum, x) => sum + x, 0) + (player ? player.duration - player.time : 0);
  });
  expect(sounded).toBeGreaterThan(before / 4);
  expect(sounded).toBeLessThan(before / 2);
});

// Optional focused repro, using a sanitized local example. Never put customer text in a URL.
if (process.env.QA_TEXT_FILE) {
  test("@voice @repro speak a custom script, export it and replay", async ({ page }, info) => {
    const { readFile } = await import("node:fs/promises");
    const text = await readFile(process.env.QA_TEXT_FILE, "utf8");
    const width = Number(process.env.QA_WIDTH || 390);
    const voice = process.env.QA_VOICE || "Heart";
    await page.setViewportSize({ width, height: 844 });
    await open(page);
    await page.locator("#v-editBtn").click();
    await page.locator("#v-editor").fill(text);
    await page.locator("#v-editBtn").click();
    await page.locator(".voices summary").click();
    await page.locator("#v-keys .key").getByText(voice, { exact: true }).click();
    for (let i = 0; i < ["1","1.25","1.5","0.8"].indexOf(process.env.QA_SPEED || "1"); i++) await page.locator("#v-speed").click();
    const seconds = wav(await download(page, page.locator("#v-wavBtn"), /\.wav$/));
    await play(page);
    expect((await playing(page)).duration).toBeCloseTo(seconds * Number(process.env.QA_SPEED || 1), 2);
    await info.attach("script-playback.png", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
    await play(page);
    await play(page);
    await playing(page);
  });
}

test.describe("Touch playback", () => {
  test.use({ isMobile: true, hasTouch: true, viewport: { width: 390, height: 700 } });

  test("@voice @mobile speed notice sits beside the times, moves nothing, and hides at 1x", async ({ page }) => {
    await open(page);
    const speed = page.locator("#v-speed"), note = page.locator("#v-rate"), save = page.locator("#v-wavBtn");
    await expect(note).toBeHidden();
    const still = await save.boundingBox();
    await speed.tap();
    await expect(note).toBeVisible();
    await expect(note).toHaveText("Saves at 1.25×");
    const [n, s] = [await note.boundingBox(), await save.boundingBox()];
    expect(n.y + n.height).toBeLessThanOrEqual(s.y);
    expect(s).toEqual(still);
    for (let i = 0; i < 3; i++) await speed.tap();
    await expect(speed).toHaveAttribute("value", "1");
    await expect(note).toBeHidden();
  });

  test("@voice @mobile vertical swipes scroll and horizontal gestures seek", async ({ page, browserName }) => {
    test.skip(browserName !== "chromium", "This test sends touch input via CDP");
    await open(page);
    await play(page);
    const { duration } = await playing(page);
    await play(page);
    const wave = page.locator("#v-wave");
    await wave.press("Home");
    const session = await page.context().newCDPSession(page);
    const swipe = async (from, to, dy) => {
      const box = await wave.boundingBox();
      const point = t => ({
        x: box.x + (from + (to - from) * t) * box.width,
        y: box.y + box.height / 2 + dy * t, id: 1,
      });
      const send = (type, t) => session.send("Input.dispatchTouchEvent", {
        type, touchPoints: t == null ? [] : [point(t)],
      });
      await send("touchStart", 0);
      for (const t of [.04, .16, .34, .61, .8, .93, .99, 1]) await send("touchMove", t);
      await send("touchEnd");
    };
    await swipe(.75, .78, -116);
    expect((await media(page)).time).toBeCloseTo(0, 1);
    const offset = () => page.evaluate(() => scrollY);
    await expect.poll(offset).toBeGreaterThan(40);
    const { width } = await wave.boundingBox();
    await wave.tap({ position: { x: width * .4, y: 18 } });
    expect((await media(page)).time).toBeCloseTo(duration * .4, 1);
    const scrolled = await offset();
    await swipe(.1, .67, -5);
    expect((await media(page)).time).toBeCloseTo(duration * .67, 1);
    expect(await offset()).toBe(scrolled);
  });
});
