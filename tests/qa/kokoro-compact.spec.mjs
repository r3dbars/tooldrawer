// Compact Kokoro weights in a real browser: the CPU voice downloads the
// compact object, decodes it in the worker and speaks. A broken compact object
// falls back to the original file and still speaks. Needs QA_MODEL_CACHE=1 and
// the compact Q8 object in dist/qa-models (npm run models -- --cache).
import { existsSync } from "node:fs";
import { capture } from "./capture-metrics.mjs";
import { test, expect, wav, download } from "./fixture.mjs";
import models from "../../src/tools/model-files.json" with { type: "json" };

const q8 = models["Kokoro-82M-v1.0-ONNX"].files["onnx/model_quantized.onnx"];
const compactUrl = "https://models.tooldrawer.app/v1/" + q8.compact.sha256 + ".bin";
const local = existsSync("dist/qa-models/" + q8.compact.sha256 + ".bin");

for (const broken of [false, true]) {
  test(`@voice CPU voice ${broken ? "falls back from a corrupt" : "speaks from the"} compact Kokoro download`, async ({ page, modelOrigin }) => {
    test.skip(!modelOrigin || !local, "Requires QA_MODEL_CACHE=1 and the compact Q8 object in dist/qa-models");
    const events = await capture(page);
    const weights = [];
    page.on("request", request => {
      if (request.url().startsWith("https://models.tooldrawer.app/v1/" ) &&
          [q8.sha256, q8.compact.sha256].some(sha => request.url().includes(sha))) weights.push(request.url());
    });
    if (broken) {
      // A same-size object whose second part fails its hash.
      await page.route(compactUrl, async route => {
        const body = Buffer.alloc(q8.compact.bytes, 3);
        return route.fulfill({ body, headers: { "access-control-allow-origin": "*" } });
      });
    }
    await page.addInitScript(() => {
      localStorage.setItem("td-metrics-v1", "on");
      localStorage.setItem("tooldrawer:voice-model", "small");
    });
    const script = "The red kite sailed over the dunes.";
    await page.goto("/voice#text=" + encodeURIComponent(script));
    await expect(page.locator("#v-model")).toHaveValue("small");
    await expect(page.locator("#v-reader")).toHaveText(script);
    await page.locator("#v-playBtn").click();
    await page.waitForFunction(() => {
      if (!document.querySelector("#v-err").hidden) throw Error(document.querySelector("#v-err").innerText);
      return !player.paused && player.currentTime > 0.1;
    }, null, { timeout: 150_000 });
    const bytes = await download(page, page.locator("#v-wavBtn"), /\.wav$/);
    expect(wav(bytes)).toBeGreaterThan(1);
    expect(weights[0]).toBe(compactUrl);
    expect(weights.slice(1)).toEqual(broken ? ["https://models.tooldrawer.app/v1/" + q8.sha256 + ".bin.gz"] : []);
    const ready = () => events.filter(e => e.event === "run_finished" && e.action === "ready");
    await expect.poll(() => ready().length).toBeGreaterThan(0);
    expect(ready()[0]).toEqual(expect.objectContaining({ compact: broken ? "hash" : "used", backend: "wasm" }));
    if (!broken) expect(ready()[0].decode_ms).toBeGreaterThan(0);
  });
}
