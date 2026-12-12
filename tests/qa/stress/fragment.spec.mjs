import { test, expect, rpc } from "../fixture.mjs";

const marker = "PrivateVoice7429";
const text = marker + " café + C# & 50% = ready?";
const path = "/voice?voice=af_bella";

test.beforeEach(async ({ context }) => {
  await context.route(url =>
    /(^|\.)(models\.tooldrawer\.app|huggingface\.co|hf\.co)$/i.test(url.hostname) ||
    /\.(onnx(?:_data)?|bin|safetensors|gguf|traineddata(?:\.gz)?)$/i.test(url.pathname),
  route => route.abort());
});

test("@voice read_aloud puts fallback text in the fragment", async ({ request }) => {
  const result = await rpc(request, "tools/call", {
    name: "read_aloud", arguments: { text, voice: "af_bella" },
  });
  const url = new URL(result.structuredContent.webUrl);
  expect(url.pathname + url.search).toBe(path);
  expect(new URLSearchParams(url.hash.slice(1)).get("text")).toBe(text);
});

test("@voice prefill clears the fragment and keeps text out of HTTP requests", async ({ page, context }) => {
  const leaks = [];
  context.on("request", request => {
    if (!/^https?:/.test(request.url())) return;
    if ([request.url(), ...Object.values(request.headers()), request.postData()].some(value => value?.includes(marker)))
      leaks.push(request.url());
  });

  const response = await page.goto(path + "#" + new URLSearchParams({ text }));
  expect(new URL(response.request().url()).search).toBe("?voice=af_bella");
  await expect.soft(page.locator("#v-reader")).toHaveText(text);
  await expect.soft(page.locator("#v-voiceMeta")).toContainText("Bella");
  await expect.soft(page).toHaveURL(path);
  await page.evaluate(() => { location.hash = new URLSearchParams({ text: "A different draft" }); });
  await expect(page.locator("#v-reader")).toHaveText("A different draft");
  await expect(page).toHaveURL(path);
  expect(leaks).toEqual([]);
});

test("@voice legacy query links still prefill text and voice", async ({ page }) => {
  await page.goto("/voice?text=Old%20link%20%26%20friends&voice=af_bella");
  await expect(page.locator("#v-reader")).toHaveText("Old link & friends");
  await expect(page.locator("#v-voiceMeta")).toContainText("Bella");
});
