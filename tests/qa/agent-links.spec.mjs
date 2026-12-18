import { test, expect } from "./fixture.mjs";

// An agent with no connector can only hand over a link. Open the ones the agent docs promise.
test("@site @voice the voice link in llms.txt opens Text to Speech with the script and narrator loaded", async ({ page, request }) => {
  const index = await (await request.get("/llms.txt")).text();
  const guide = await (await request.get("/voice.md")).text();
  const link = new URL(/^Example: (\S+)$/m.exec(index)[1]);
  expect(guide).toContain(link.href);
  await page.addInitScript(() => { if (location.protocol === "http:") localStorage.setItem("tooldrawer:voice-model", "small"); });
  await page.goto(link.pathname + link.search + link.hash);
  await expect(page.locator("#v-reader")).toHaveText("The red kite sailed over the dunes.");
  await expect(page.locator("#v-voiceMeta")).toContainText("George");
  // The script leaves the address bar once the page has read it.
  await expect(page).toHaveURL(/\/voice\?voice=bm_george$/);
});

test("@site @youtube the YouTube link in llms.txt opens the tool with the video loaded and waits for the person", async ({ page, request }) => {
  const id = "abcDE123_-4";
  let lookups = 0;
  await page.route("**/api/youtube/" + id, route => { lookups++; return route.fulfill({ json: { title: "Field notes", language: "en", automatic: true, cues: [] } }); });
  await page.route("https://i.ytimg.com/**", route => route.abort());
  expect(await (await request.get("/llms.txt")).text()).toContain("/youtube#youtube=<11-character video ID>");
  await page.goto("/youtube#youtube=" + id);
  await expect(page.locator("#yt-url")).toHaveValue("https://www.youtube.com/watch?v=" + id);
  expect(lookups).toBe(0);
});
