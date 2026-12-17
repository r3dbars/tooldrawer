import { test, expect, wav } from "./fixture.mjs";
import { inlineCard } from "../../scripts/iphone-voice/inline-card.mjs";

test("@voice @connectors Grok Bot simulation generates inline without workers, WASM or device speech", async ({page}) => {
  await page.goto("/health");
  const sentences = ["The river is open again.", "The first fish returned in June.", "The children plan to return next year."];
  const html = inlineCard(sentences.join(" "), null);
  await page.setContent('<iframe sandbox="allow-scripts" style="width:350px;height:640px"></iframe>');
  await page.evaluate(html => {
    const frame = document.querySelector("iframe");
    window.onmessage = e => {
      if (e.source === frame.contentWindow && e.data?.method === "ui/initialize")
        frame.contentWindow.postMessage({jsonrpc:"2.0", id:e.data.id, result:{}}, "*");
    };
    frame.srcdoc = html.replace("<head>", () => `<head><meta http-equiv="Content-Security-Policy"
      content="script-src 'unsafe-inline'; worker-src 'none'; frame-src 'none'; media-src data:">`);
  }, html);
  const frame = page.frameLocator("iframe");
  const player = frame.locator("audio");
  await player.evaluate(el => {
    window.clips = [];
    el.addEventListener("ended", () => window.clips.push([document.querySelector("p").textContent, el.src]), {capture:true});
  });
  await frame.getByRole("button", {name:"Read here"}).click();
  await expect(frame.locator("output")).toHaveText("Finished", {timeout:120000});
  const clips = await player.evaluate(() => window.clips.filter(([,src]) => src.length > 1000));
  expect(clips.map(([line]) => line)).toEqual(sentences);
  for (const [,src] of clips) expect(wav(Buffer.from(src.split(",")[1],"base64"))).toBeGreaterThan(1);
});
