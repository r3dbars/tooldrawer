import { test, expect } from "../fixture.mjs";

test("@privacy @voice Voice keeps typed content out of requests, URLs and web storage", async ({ page, context }) => {
  // An alphanumeric marker survives URL and form encoding.
  const voice = "coppermeadow8264";
  const leaks = new Set();
  function inspect(channel, value) {
    const text = value.toLowerCase();
    if (text.includes(voice)) leaks.add(channel);
  }

  await page.addInitScript(() => localStorage.setItem("tooldrawer:voice-model", "small"));
  await page.goto("/cutout");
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
  await expect(page).toHaveURL("/cutout");
  await checkPrivacy();
  await page.reload();
  await checkPrivacy();
});

test("@privacy a recording parked by an earlier homepage is removed on the next visit", async ({ page }) => {
  await page.goto("/voice");
  const names = () => page.evaluate(async () => (await indexedDB.databases()).map(db => db.name));
  await page.evaluate(() => new Promise((resolve, reject) => {
    const req = indexedDB.open("tooldrawer-handoff", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("files");
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction("files", "readwrite");
      tx.objectStore("files").put({ savedAt: Date.now(), token: "other", file: new Blob(["synthetic"]) }, "audio");
      tx.oncomplete = () => { db.close(); resolve(); };
    };
  }));
  expect(await names()).toContain("tooldrawer-handoff");
  await page.goto("/transcribe");
  await expect.poll(names).not.toContain("tooldrawer-handoff");
});
