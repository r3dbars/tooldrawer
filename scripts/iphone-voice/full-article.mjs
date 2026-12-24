// Opt-in real-time soak of the built card. No connector, account or phone required.
//
//   node scripts/iphone-voice/full-article.mjs [--webkit]   Playwright WebKit in place of Chrome
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium, webkit } from "playwright";
import * as generated from "../../src/worker/html.generated.js";
import { withBuildFiles } from "../../tests/build-output.mjs";
import { inspectWav } from "../voice-wav.mjs";
import { readArgs } from "../args.mjs";

const { webkit: useWebKit } = readArgs(null, import.meta, { webkit: { type: "boolean" } });
const { UI_HTML, CHUNKS, UI_HASH } = withBuildFiles(generated);
const text = readFileSync(new URL("river.txt", import.meta.url), "utf8").trim();
assert.equal(text.split(/\s+/).length, 1253);
const browser = useWebKit ? await webkit.launch() : await chromium.launch({channel:"chrome"});
try {
  const page = await browser.newPage({viewport:{width:390,height:844}, userAgent:"iPhone simulated Grok Bot"});
  const errors = [];
  page.on("pageerror", e => errors.push(e.name));
  await page.route("https://example.test/", route => route.fulfill({contentType:"text/html",body:
    '<iframe sandbox="allow-scripts" style="width:370px;height:820px"></iframe>'}));
  await page.route("https://tooldrawer.app/kokoro-local-*.js", route => route.fulfill({
    contentType:"text/javascript", headers:{"access-control-allow-origin":"*"},
    body:CHUNKS[new URL(route.request().url()).pathname],
  }));
  await page.goto("https://example.test/");
  await page.evaluate(({html,text}) => {
    const frame = document.querySelector("iframe");
    const send = data => frame.contentWindow.postMessage({jsonrpc:"2.0",...data},"*");
    window.onmessage = ({source,data}) => {
      if (source !== frame.contentWindow || data?.jsonrpc !== "2.0") return;
      if (data.method === "ui/notifications/initialized") send({method:"ui/notifications/tool-result",
        params:{structuredContent:{tab:"voice",text,voice:"am_michael"}}});
      if (data.id != null) send({id:data.id,result:data.method === "ui/initialize"
        ? {protocolVersion:data.params.protocolVersion,hostInfo:{name:"Grok Bot",version:"1"},hostCapabilities:{},hostContext:{}} : {}});
    };
    frame.srcdoc = html.replace("<head>", () => `<head><meta http-equiv="Content-Security-Policy"
      content="script-src 'unsafe-inline' https://tooldrawer.app; worker-src 'none'; frame-src 'none'; media-src data:">`);
  }, {html:UI_HTML,text});
  const frame = page.frameLocator("iframe");
  await frame.locator("#v-reader").getByText(/The children plan to return next year/).first().waitFor();
  const body = frame.locator("body");
  await body.evaluate(() => {
    const play = HTMLMediaElement.prototype.play;
    window.begins = [];
    HTMLMediaElement.prototype.play = function() {
      const request = play.call(this);
      if (this.src.startsWith("data:audio/wav") && this.src.length > 1000) {
        window.take = this;
        request.then(() => window.begins.push({at:performance.now(),offset:this.currentTime,duration:this.duration}),
          () => { window.denied = true; });
      }
      return request;
    };
    window.started = performance.now();
  });
  console.log("Simulated Grok Bot", browser.browserType().name(), UI_HASH);
  await frame.locator("#v-playBtn").click();
  let last = 0, advanced = Date.now(), progress = -1;
  for (;;) {
    await page.waitForTimeout(1500);
    const state = await body.evaluate(() => ({
      failed: !!window.denied || !document.querySelector("#v-alternate").hidden || !!document.querySelector("#v-err").textContent,
      seconds: Number(document.querySelector("#v-wave").getAttribute("aria-valuenow")),
      ended: !document.querySelector("#v-waveBox").hidden && window.take?.ended,
    }));
    assert.deepEqual(errors, []);
    assert.ok(!state.failed, "Playback denied or player failed");
    if (state.seconds > last) advanced = Date.now();
    assert.ok(Date.now() - advanced < 90000, "Playback stalled");
    assert.ok(state.seconds >= last - 1, "Playback restarted");
    last = state.seconds;
    if (last >= progress + 30) { progress = last; console.log("Played",last); }
    if (state.ended) break;
  }
  const {src, begins, started} = await body.evaluate(() => ({src:window.take.src,begins:window.begins,started:window.started}));
  const report = inspectWav(Buffer.from(src.split(",")[1], "base64"));
  console.log({firstMs:Math.round(begins[0].at-started), plays:begins.length, duration:report.format?.duration_s,
    longestSilence:report.silence?.longest_gap_s,failed:report.failed});
  assert.deepEqual(report.failed, []);
  assert.ok(begins.length > 1 && report.format.duration_s > 400);
  assert.ok(Math.abs(report.format.duration_s - last) < 1);
} finally {
  await browser.close();
}
