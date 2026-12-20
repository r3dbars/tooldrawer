import { test, expect, download, fits } from "./fixture.mjs";

// The web /youtube panel and the full /mcp edition still ship YouTube
// Transcript; the Claude directory edition does not (src/edition.js,
// tests/directory-edition.test.mjs). Every caption lookup here is
// route-mocked: /api/youtube/* replies come from page.route and thumbnails
// are aborted, so these flows never reach YouTube. The video id is synthetic.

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
  await expect(page.locator(".yt-heading")).toContainText("English · Auto captions");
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
  await page.goto("/transcribe");
  await expect(page.locator("#yt-form")).toHaveCount(0);
  await expect(page.locator("#tx-recBtn")).toBeVisible();
});

test("@youtube invalid links, missing captions, cancelled lookup and file fallback", async ({ page }) => {
  let hits = 0, pending;
  await page.route(endpoint, route => {
    if (++hits === 1) return route.fulfill({ status: 404, json: { error: "no_captions" } });
    pending = route;
  });
  await page.goto("/youtube");
  const input = page.locator("#yt-url");
  await input.fill("https://youtube.com.invalid/watch?v=" + id);
  await input.press("Enter");
  await expect(page.locator("#tx-err")).toContainText("HTTPS link");
  expect(hits).toBe(0);
  // A link typed without https:// still finds the video.
  await input.fill("youtu.be/" + id + "?si=private");
  await input.press("Enter");
  await expect(page.locator("#yt-issue")).toContainText("No public captions");
  await expect(input).toHaveValue("https://www.youtube.com/watch?v=" + id);
  await page.locator("#yt-submit").click();
  await expect.poll(() => hits).toBe(2);
  await page.locator("#tx-cancel").click();
  await expect(page.locator("#yt-submit")).toBeEnabled();
  await pending.fulfill({ json: { cues } });
  await page.goto("/transcribe");
  await expect(page.locator("#yt-form")).toHaveCount(0);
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
  // Chromium may fetch the page icon after the import controls appear. Basic
  // diagnostics post to this origin; the fixture checks those bodies carry no text.
  const favicon = new URL("/favicon.png?v=6", page.url()).href;
  const reports = new URL("/api/events", page.url()).href;
  expect(requests.filter(url => url.startsWith("http") && url !== favicon && url !== reports)).toEqual([]);
  await page.locator("#yt-url").fill("https://youtu.be/zzzzzzzzzzz");
  await expect(paste).toHaveValue("");
  await expect(page.locator("#tx-result")).toBeHidden();
  await expect(page.locator("#yt-issue")).toBeHidden();
  await fits(page);
});

test("@youtube pasted transcript names the limit it passed, apart from an empty paste", async ({ page }) => {
  await page.goto("/transcribe#youtube=" + id);
  await page.locator("#yt-import summary").click();
  const paste = page.locator("#yt-paste"), issue = page.locator("#yt-issue");
  await page.locator("#yt-use").click();
  await expect(issue).toHaveText("Paste the transcript text first.");
  await paste.fill("0:00\n0:05");
  await page.locator("#yt-use").click();
  await expect(issue).toHaveText("No transcript words found. Paste the words, with or without timestamps.");
  await paste.evaluate(el => { el.value = "Line.\n".repeat(15000); });
  await page.locator("#yt-use").click();
  await expect(issue).toHaveText("This transcript reaches the 15,000-line limit. Paste a shorter part.");
  await paste.evaluate(el => { el.value = "x".repeat(500001); });
  await page.locator("#yt-use").click();
  await expect(issue).toHaveText("This transcript is over 500,000 characters. Paste a shorter part.");
  await expect(page.locator("#tx-result")).toBeHidden();
});

test("@youtube @mobile pasted timestamps become searchable locally without a lookup",async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, "getDisplayMedia", { value: undefined });
  });
  const requests = [];
  page.on("request", request => {
    if (/youtube|ytimg|models\.tooldrawer/.test(new URL(request.url()).hostname) || new URL(request.url()).pathname.startsWith("/api/youtube/")) requests.push(request.url());
  });
  await page.goto("/transcribe#youtube=" + id);
  await page.locator("#yt-import summary").click();
  await page.locator("#yt-paste").evaluate(el => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "0:00\nTesting.\n1:12\nBlue sky.");
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  });
  await expect(page.locator(".yt-list")).toContainText("Blue sky.");
  await expect(page.locator(".yt-list a").last()).toHaveAttribute("href", "https://www.youtube.com/watch?v=" + id + "&t=72s");
  await expect(page.locator("#yt-share")).toHaveCount(0);
  expect(requests).toEqual([]);
});

test("@youtube tab chooser rejects missing audio and windows, and releases late grants", async ({ page }) => {
  await page.addInitScript(() => {
    navigator.mediaDevices.getDisplayMedia = async () => {
      const source = new AudioContext().createMediaStreamDestination();
      const screen = document.createElement("canvas").captureStream().getVideoTracks()[0];
      screen.getSettings = () => ({ displaySurface: window.choice === "window" ? "window" : "browser" });
      const stream = new MediaStream([screen, ...source.stream.getAudioTracks()]);
      window.tracks = () => [...stream.getAudioTracks(), screen].map(track => track.readyState);
      if (window.choice === "silent") {
        source.stream.getAudioTracks()[0].stop();
        return new MediaStream([screen]);
      }
      if (window.choice === "pending") await new Promise(resolve => { window.grant = resolve; });
      return stream;
    };
  });
  await page.goto("/transcribe#youtube=" + id);
  const choose = async mode => {
    await page.evaluate(mode => { window.choice = mode; }, mode);
    if (!await page.locator("#yt-share").isVisible()) await page.locator(".tab-guide summary").click();
    await page.locator("#yt-share").click();
  };
  const stopped = () => expect.poll(() => page.evaluate(() => window.tracks())).toEqual(["ended", "ended"]);
  await choose("window");
  await expect(page.locator(".tab-audio [role=alert]")).toContainText("browser tab");
  await stopped();
  await choose("silent");
  await expect(page.locator(".tab-audio [role=alert]")).toContainText("No tab audio");
  await stopped();
  await choose("pending");
  await page.locator("#yt-discard").click();
  await page.evaluate(() => window.grant());
  await stopped();
  for (const action of ["discard", "pagehide"]) {
    await choose("tab");
    await expect(page.locator("#yt-finish")).toBeVisible();
    expect(await page.evaluate(() => window.tracks())).toEqual(["live", "ended"]);
    if (action === "discard") await page.locator("#yt-discard").click();
    else await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide")));
    await stopped();
    await expect(page.locator("#yt-share")).toBeEnabled();
    await expect(page.locator("#tx-result")).toBeHidden();
  }
});

test("@youtube one paste requests only the public ID and exports the whole video without playback", async ({ page }) => {
  const lookups = [], media = [];
  page.on("request", r => {
    if (r.resourceType() === "media" || /googlevideo|models\.tooldrawer/.test(r.url())) media.push(r.url());
  });
  await page.route("https://i.ytimg.com/**", route => route.abort());
  const lines = Array.from({ length: 125 }, (_, i) => ({ ms: i * 12000, text: "Line " + i }));
  await page.route("**/api/youtube/**", route => {
    lookups.push(new URL(route.request().url()).pathname + new URL(route.request().url()).search);
    return route.fulfill({ json: { title: "Public talk", language: "en", cues: lines } });
  });
  await page.goto("/youtube");
  const paste = text => page.locator("#yt-url").evaluate((input, text) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", text);
    input.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  }, text);
  await paste("https://youtube.com.invalid/watch?v=" + id);
  await paste(" https://youtu.be/" + id + "?si=do-not-forward&t=55 ");
  await expect(page.locator(".yt-view")).toContainText("125 captions");
  await expect(page.locator("#yt-url")).toHaveValue("https://www.youtube.com/watch?v=" + id);
  const bytes = await download(page, page.locator("#tx-txtBtn"), /-transcript\.txt$/);
  expect(bytes.toString().trim().split("\n")).toHaveLength(125);
  expect(bytes.toString()).toContain("[24:48] Line 124");
  expect(lookups).toEqual(["/api/youtube/" + id]);
  expect(media).toEqual([]);
});

test("@youtube homepage search opens a separate tool and switching keeps the draft", { tag: "@lab" }, async ({ page }) => {
  await page.goto("/?demo=1");
  await page.getByRole("button", { name: "Search tools" }).click();
  const search = page.locator("dialog#find");
  await search.getByRole("searchbox", { name: "Search tools" }).fill("YouTube Transcript");
  const card = search.locator("#results a").first();
  await expect(card).toHaveAttribute("href", "/youtube");
  await card.click();
  await expect(page).toHaveURL(/\/youtube$/);
  await expect(page.locator("#tx-recBtn")).toHaveCount(0);
  await page.locator("#yt-url").fill("https://youtu.be/" + id);
  for (const tool of ["transcribe", "youtube"]) {
    await page.locator("#toolSwitch").click();
    await page.locator('.dr-item[data-tool="' + tool + '"]').click();
    await expect(page.locator("#tx-result")).toHaveCount(1);
    if (tool === "transcribe") await expect(page.locator("#tx-recBtn")).toBeVisible();
  }
  await expect(page.locator("#yt-url")).toHaveValue("https://youtu.be/" + id);
});
