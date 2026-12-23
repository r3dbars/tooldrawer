// Phonon 31M in a real browser: verifies all 42 voices in the picker, audition
// preview, pinned Q8 loading in the inference worker, real speech synthesis,
// WAV export, seamless second-voice switching without contacting the compact mirror.
// These voices are paused: the picker shows them only with ?phonon=1.
import { createServer } from "node:http";
import { createReadStream, existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test, expect, wav, download } from "./fixture.mjs";
import { capture } from "./capture-metrics.mjs";
import { phononRuntime } from "../../src/tools/phonon.js";
import { PHONON_VOICES } from "../../src/tools/phonon-voices.js";

const { weights, tokenizer, config, voicesRoot } = phononRuntime(false).phononAssets();
const stagedOrig = "dist/model-onboard/phonon-31m-en/" + weights.sha256 + ".bin";
const stagedTok = "dist/model-onboard/phonon-31m-en/" + tokenizer.sha256 + ".bin";
const stagedCfg = "dist/model-onboard/phonon-31m-en/" + config.sha256 + ".bin";
const voiceCacheDir = "dist/phonon-voices-cache";
const hasLocal = existsSync(stagedOrig) && existsSync(stagedTok) && existsSync(stagedCfg);

async function startLocalAssetServer(files) {
  const server = createServer((req, res) => {
    const key = req.url?.slice(1);
    const filePath = files.get(key);
    if (!filePath || !existsSync(filePath)) {
      res.writeHead(404, { "access-control-allow-origin": "*" });
      return res.end();
    }
    res.writeHead(200, {
      "content-length": statSync(filePath).size,
      "access-control-allow-origin": "*",
      "cache-control": "no-store",
    });
    createReadStream(filePath).pipe(res);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return { origin: `http://127.0.0.1:${port}`, close: () => new Promise(r => server.close(r)) };
}

test("@voice Phonon 31M lists all 42 voices, loads pinned Q8, speaks and switches voices seamlessly", async ({ page }) => {
  test.skip(!hasLocal, "Requires staged Phonon 31M assets in dist/model-onboard/phonon-31m-en/");
  const fileMap = new Map([
    ["orig", stagedOrig],
    ["tok", stagedTok],
    ["cfg", stagedCfg],
  ]);
  for (const v of PHONON_VOICES) {
    const base = path.basename(v.file);
    const lp = path.join(voiceCacheDir, base);
    if (existsSync(lp)) fileMap.set("voice/" + base, lp);
  }
  const server = await startLocalAssetServer(fileMap);
  try {
    test.setTimeout(300_000);
    const events = await capture(page);
    const fetched = [];
    const redirect = to => ({ status: 302, headers: { location: server.origin + to, "access-control-allow-origin": "*" } });
    await page.route(/^https:\/\/(?:models\.tooldrawer\.app|huggingface\.co\/gradium\/)/, async route => {
      const url = route.request().url();
      if (url === weights.compact.url) {
        fetched.push("compact");
        return route.abort();
      }
      if (url === weights.url) {
        fetched.push("orig");
        return route.fulfill(redirect("/orig"));
      }
      if (url === tokenizer.url) return route.fulfill(redirect("/tok"));
      if (url === config.url) return route.fulfill(redirect("/cfg"));
      if (url.startsWith(voicesRoot)) {
        const base = path.basename(url);
        if (fileMap.has("voice/" + base)) {
          fetched.push("voice:" + base);
          return route.fulfill(redirect("/voice/" + base));
        }
      }
      return route.continue();
    });

    await page.addInitScript(() => {
      localStorage.setItem("td-metrics-v1", "on");
    });

    const script = "Quick update before Friday, March 14th. The final invoice came in at $1,240.50.";
    // These voices are opt-in. The ordinary picker still offers eight main and four Quick voices.
    await page.goto("/voice");
    await expect(page.locator("#v-keys .voice-row")).toHaveCount(12);
    await page.goto("/voice?phonon=1#text=" + encodeURIComponent(script));
    await expect(page.locator("#v-reader")).toHaveText(script);

    // Open the voice picker and confirm all 42 Phonon voices + section headings are present.
    await page.locator(".voices summary").click();
    await expect(page.locator("#v-keys .quick-label")).toContainText([
      "Natural voices · US",
      "Natural voices · UK",
      "Character voices",
      "Quick voices",
    ]);
    for (const name of ["Harper", "Tilly", "Captain Silas Blackwater", "Fairy Godmother"]) {
      await expect(page.locator("#v-keys .kname", { hasText: name })).toBeVisible();
    }
    expect(await page.locator("#v-keys .voice-row").count()).toBe(8 + PHONON_VOICES.length + 4);

    // Audition Harper before selecting.
    const harperRow = page.locator("#v-keys .voice-row", { hasText: "Harper" });
    await harperRow.locator(".hear").click();
    await expect(harperRow.locator(".hear")).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#v-err")).toBeHidden();

    // Pick Harper, synthesize with pinned Q8, play and save WAV.
    await harperRow.locator(".key").click();
    await expect(page.locator("#v-voiceMeta")).toHaveText("Harper");
    await page.locator("#v-playBtn").click();
    await page.waitForFunction(() => {
      if (!document.querySelector("#v-err").hidden) throw Error(document.querySelector("#v-err").innerText);
      const btn = document.querySelector("#v-playBtn");
      const wavBtn = document.querySelector("#v-wavBtn");
      return btn.classList.contains("is-playing") && !wavBtn.disabled;
    }, null, { timeout: 120_000 });

    const harperWav = await download(page, page.locator("#v-wavBtn"), /tooldrawer-phonon_harper\.wav$/);
    expect(wav(harperWav)).toBeGreaterThan(3);
    mkdirSync("dist/phonon-compare", { recursive: true });
    writeFileSync("dist/phonon-compare/qa-browser-harper.wav", harperWav);
    expect(fetched).toContain("orig");
    expect(fetched).not.toContain("compact");

    const ready = () => events.filter(e => e.event === "run_finished" && e.action === "ready");
    await expect.poll(() => ready().length).toBeGreaterThan(0);
    expect(ready()[0]).toEqual(expect.objectContaining({ model: "phonon", backend: "wasm" }));

    // Switch seamlessly to Tilly (UK) without redownloading weights.
    const weightsCountBefore = fetched.filter(x => x === "orig").length;
    await page.locator(".voices summary").click();
    await page.locator("#v-keys .voice-row", { hasText: "Tilly" }).locator(".key").click();
    await expect(page.locator("#v-voiceMeta")).toHaveText("Tilly");
    await page.locator("#v-playBtn").click();
    await page.waitForFunction(() => {
      if (!document.querySelector("#v-err").hidden) throw Error(document.querySelector("#v-err").innerText);
      const btn = document.querySelector("#v-playBtn");
      const wavBtn = document.querySelector("#v-wavBtn");
      return btn.classList.contains("is-playing") && !wavBtn.disabled;
    }, null, { timeout: 60_000 });
    const tillyWav = await download(page, page.locator("#v-wavBtn"), /tooldrawer-phonon_tilly\.wav$/);
    expect(wav(tillyWav)).toBeGreaterThan(3);
    if (process.env.QA_PHONON_ALL === "1") {
      const { createHash } = await import("node:crypto");
      const digest = bytes => createHash("sha256").update(bytes.subarray(44)).digest("hex");
      const clips = new Set([digest(harperWav), digest(tillyWav)]);
      for (const voice of PHONON_VOICES) {
        if (["Harper", "Tilly"].includes(voice.name)) continue;
        await page.locator(".voices summary").click();
        await page.locator("#v-keys .key").getByText(voice.name, { exact: true }).click();
        await expect(page.locator("#v-voiceMeta")).toHaveText(voice.name);
        const bytes = await download(page, page.locator("#v-wavBtn"), new RegExp("tooldrawer-" + voice.id + "[.]wav$"));
        expect(wav(bytes), voice.name).toBeGreaterThan(3);
        clips.add(digest(bytes));
      }
      expect(clips.size).toBe(PHONON_VOICES.length);
      expect(fetched.filter(x => x.startsWith("voice:"))).toHaveLength(PHONON_VOICES.length);
      expect(fetched).not.toContain("compact");
    }
    expect(fetched.filter(x => x === "orig").length).toBe(weightsCountBefore);
  } finally {
    await server.close();
  }
});
