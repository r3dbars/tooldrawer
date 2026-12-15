import { test, expect } from "../fixture.mjs";

test("@privacy Redact and Voice keep typed content out of requests, URLs and web storage", async ({ page, context }) => {
  // Alphanumeric markers survive URL and form encoding.
  const redact = "violetquartz7391";
  const voice = "coppermeadow8264";
  const leaks = new Set();
  function inspect(channel, value) {
    const text = value.toLowerCase();
    if (text.includes(redact) || text.includes(voice)) leaks.add(channel);
  }

  await page.addInitScript(() => localStorage.setItem("tooldrawer:voice-model", "small"));
  await page.goto("/redact");
  context.on("request", request => {
    inspect("request URL", request.url());
    inspect("request headers", JSON.stringify(request.headers()));
    inspect("request body", request.postDataBuffer()?.toString() ?? "");
  });
  page.on("framenavigated", frame => inspect("navigation URL", frame.url()));

  async function checkPrivacy() {
    inspect("page URL", page.url());
    const storage = await page.evaluate(() => [
      JSON.stringify(localStorage), JSON.stringify(sessionStorage),
    ]);
    inspect("localStorage", storage[0]);
    inspect("sessionStorage", storage[1]);
    expect([...leaks], "Channels containing synthetic input").toEqual([]);
  }

  async function switchTo(tool) {
    await page.locator("#toolSwitch").click();
    await page.locator(`.dr-item[data-tool="${tool}"]`).click();
    await expect(page).toHaveURL("/" + tool);
    await checkPrivacy();
  }

  const studio = page.locator("main:visible .studio");
  await studio.getByLabel("Or paste text to redact…").pressSequentially(redact + "@example.invalid");
  await studio.getByRole("button", { name: "Review text" }).click();
  await expect(studio.getByLabel("Review redacted text")).toHaveValue("[redacted]");
  await checkPrivacy();

  await switchTo("voice");
  await page.locator("#v-editBtn").click();
  const editor = page.locator("#v-editor");
  await editor.clear();
  const phrase = "Read " + voice + " aloud.";
  await editor.pressSequentially(phrase);
  await checkPrivacy();
  await editor.press("Control+Enter");
  await expect(page.locator("#v-reader")).toHaveText(phrase);
  await page.waitForFunction(() => window.player?.currentSrc.startsWith("blob:") &&
    window.player.currentTime > 0, null, { timeout: 120_000 });
  await checkPrivacy();

  await page.goBack();
  await expect(page).toHaveURL("/redact");
  await checkPrivacy();
  await page.reload();
  await expect(studio.getByLabel("Or paste text to redact…")).toHaveValue("");
  await checkPrivacy();
});

test("@privacy abandoned audio is removed on revisit and by Clear cache", async ({ page }) => {
  await page.goto("/voice");
  const stash = age => page.evaluate(age => new Promise((resolve, reject) => {
    const req = indexedDB.open("tooldrawer-handoff", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("files");
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction("files", "readwrite");
      tx.objectStore("files").put({ savedAt: Date.now() - age, token: "other", file: new Blob(["synthetic"]) }, "audio");
      tx.oncomplete = () => { db.close(); resolve(); };
    };
  }), age);
  const count = () => page.evaluate(() => new Promise(resolve => {
    const req = indexedDB.open("tooldrawer-handoff", 1);
    req.onsuccess = () => {
      const db = req.result;
      const read = db.transaction("files").objectStore("files").count();
      read.onsuccess = () => { db.close(); resolve(read.result); };
    };
  }));
  await stash(125000);
  await page.goto("/");
  await expect.poll(count).toBe(0);
  await stash(0);
  await page.goto("/voice");
  await page.locator("#standaloneBar summary").click();
  await expect(page.locator("#clearCacheBtn")).toBeVisible();
  expect(await count()).toBe(1);
  await page.locator("#clearCacheBtn").click();
  await expect.poll(count).toBe(0);
});
