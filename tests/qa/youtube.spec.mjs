import { test, expect, download, fits } from "./fixture.mjs";

const id = "abcDE123_-4";
const endpoint = "**/api/youtube/" + id;
const cues = [{ ms: 1250, text: "Hello <b>world</b>." }, { ms: 65500, text: "A bright lemon." }];

test("@youtube @transcribe search, jump, export full captions and return to local audio", async ({ page }) => {
  let lookups = 0;
  await page.route(endpoint, route => {
    lookups++;
    return route.fulfill({ json: { title: "Field notes", language: "en", automatic: true, cues } });
  });
  await page.route("https://i.ytimg.com/**", route => route.abort());
  await page.goto("/transcribe#youtube=" + id);
  await expect(page.locator("#yt-url")).toHaveValue("https://www.youtube.com/watch?v=" + id);
  expect(lookups).toBe(0);
  await page.locator("#yt-submit").click();
  await expect(page.locator(".yt-heading")).toContainText("Auto captions");
  expect(lookups).toBe(1);
  await expect(page.locator(".yt-list b")).toHaveCount(0);
  await page.getByPlaceholder("Search transcript").fill("LEMON");
  const jump = page.locator(".yt-list a");
  await expect(jump).toHaveText("01:05");
  await expect(jump).toHaveAttribute("href", "https://www.youtube.com/watch?v=" + id + "&t=65s");
  await fits(page);
  await page.setViewportSize({ width: 320, height: 568 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.locator("#tx-copyBtn").click();
  const text = "[00:01] Hello <b>world</b>.\n[01:05] A bright lemon.";
  await expect.poll(() => page.evaluate(() => window.copied)).toBe(text);
  expect((await download(page, page.locator("#tx-txtBtn"), /-transcript\.txt$/)).toString()).toBe(text + "\n");
  await page.getByPlaceholder("Search transcript").fill("nonsense");
  await expect(page.locator(".yt-list")).toBeEmpty();
  await page.locator("#yt-url").fill("https://youtu.be/zzzzzzzzzzz");
  await expect(page.locator("#tx-result")).toBeHidden();
  await page.locator("#tx-audio").click();
  await expect(page.locator("#tx-recBtn")).toBeVisible();
});

test("@youtube invalid links, missing captions, cancelled lookup and file fallback", async ({ page }) => {
  let hits = 0, pending;
  await page.route(endpoint, route => {
    if (++hits === 1) return route.fulfill({ status: 404, json: { error: "no_captions" } });
    pending = route;
  });
  await page.goto("/transcribe");
  await page.locator("#tx-youtube").click();
  const input = page.locator("#yt-url");
  await input.fill("https://youtube.com.invalid/watch?v=" + id);
  await input.press("Enter");
  await expect(page.locator("#tx-err")).toContainText("HTTPS link");
  expect(hits).toBe(0);
  await input.fill("https://youtu.be/" + id + "?si=private");
  await input.press("Enter");
  await expect(page.locator("#yt-issue")).toContainText("No public captions");
  await page.locator("#yt-submit").click();
  await expect.poll(() => hits).toBe(2);
  await page.locator("#tx-cancel").click();
  await expect(page.locator("#yt-submit")).toBeEnabled();
  await pending.fulfill({ json: { cues } });
  await page.locator("#tx-audio").click();
  await expect(page.locator("#tx-browse")).toBeVisible();
  await expect(page.locator("#tx-result")).toBeHidden();
});

test("@youtube blocked lookup offers local timestamped import, full export and safe link changes", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.route(endpoint, route => route.fulfill({ status: 503, json: { error: "lookup_blocked" } }));
  await page.goto("/transcribe#youtube=" + id);
  await page.locator("#yt-submit").click();
  await expect(page.locator("#yt-issue")).toContainText("blocked");
  await expect(page.locator("#yt-open a")).toHaveAttribute("href", "https://www.youtube.com/watch?v=" + id);
  const paste = page.locator("#yt-paste");
  await expect(paste).toBeVisible();
  const requests = [];
  page.on("request", req => requests.push(req.url()));
  await paste.fill("0:02\nA <script>tree</script>.\n1:15\nA lemon.");
  await page.locator("#yt-use").click();
  await expect(page.locator(".yt-list script")).toHaveCount(0);
  await page.getByPlaceholder("Search transcript").fill("lemon");
  await expect(page.locator(".yt-list a")).toHaveAttribute("href", "https://www.youtube.com/watch?v=" + id + "&t=75s");
  const text = "[00:02] A <script>tree</script>.\n[01:15] A lemon.";
  const bytes = await download(page, page.locator("#tx-txtBtn"), /-transcript\.txt$/);
  expect(bytes.toString()).toBe(text + "\n");
  expect(requests.filter(url => url.startsWith("http"))).toEqual([]);
  await page.locator("#yt-url").fill("https://youtu.be/zzzzzzzzzzz");
  await expect(paste).toHaveValue("");
  await expect(page.locator("#tx-result")).toBeHidden();
  await expect(page.locator("#yt-issue")).toBeHidden();
  await fits(page);
});
