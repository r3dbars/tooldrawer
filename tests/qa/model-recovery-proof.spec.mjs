// Keep one chosen recording through Cancel, a broken download and Retry. The
// second visit has only the local site assets and the app's own Cache Storage.
import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { qaRunHeaders, qaRunUrl } from "../../scripts/loop/qa-run.mjs";
import { wavStats } from "../../scripts/qa-iphone-six.mjs";
import { JUDGE } from "../../scripts/proof/proofs/iphone-six.mjs";
import { models } from "../../src/tools/model-manifest.js";
import { compactBucket, noisePath } from "../../src/tools/model-storage.js";
import { capture } from "./capture-metrics.mjs";
import { originalWav, previewDigest } from "./clean-preview.mjs";
import { download, expect, test } from "./fixture.mjs";

const { npm, files } = models.rnnoise;
const [[name, pin]] = Object.entries(files);
const mirror = "https://models.tooldrawer.app/v1/" + pin.sha256 + ".bin";
const hosts = [mirror + ".gz", mirror, "https://cdn.jsdelivr.net/npm/" + npm + "/" + name];
const block = 4 * 1024 * 1024;
const sha = bytes => createHash("sha256").update(bytes).digest("hex");

async function cached(page) {
  return page.evaluate(async bucket => {
    const cache = await caches.open(bucket);
    return Promise.all((await cache.keys()).map(async key => {
      const bytes = await (await cache.match(key)).arrayBuffer();
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
      return { url: key.url, size: bytes.byteLength, sha256: Array.from(digest, b => b.toString(16).padStart(2, "0")).join("") };
    }));
  }, compactBucket);
}

// The installed CLI dependency is the same self-contained Wasm module
// delivered to the site. Serve decoded bytes as in the QA model cache.
async function modelHost() {
  const bytes = await readFile("packages/tooldrawer/node_modules/@shiguredo/rnnoise-wasm/" + name);
  expect(sha(bytes)).toBe(pin.sha256);
  const damaged = Buffer.from(bytes);
  damaged[pin.bytes - 9] ^= 1; // Same length, valid first block, wrong final block.
  const state = { answers: ["hold"], cancelled: false, requests: [] };
  const server = createServer((req, res) => {
    res.writeHead(200, { "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin",
      "content-length": req.url === "/drop" ? block + 1024 : bytes.length, "cache-control": "no-store", connection: "close" });
    if (req.url === "/hold") {
      res.once("close", () => { state.cancelled = !res.writableFinished; });
      res.write(bytes.subarray(0, block / 2));
    } else if (req.url === "/drop") {
      // End the body early in block two. The next host gets a Range request.
      res.end(bytes.subarray(0, block + 1024));
    } else res.end(req.url === "/corrupt" ? damaged : bytes);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  state.close = () => { server.closeAllConnections(); server.close(); };
  state.route = route => {
    const request = route.request();
    const host = hosts.indexOf(request.url());
    const answer = state.answers[host] ?? "offline";
    state.requests.push({ host, answer, range: request.headers().range });
    if (answer === "offline") return route.abort("internetdisconnected");
    return route.fulfill({ status: 302, headers: { "access-control-allow-origin": "*",
      location: "http://127.0.0.1:" + server.address().port + "/" + answer } });
  };
  return state;
}

test.use({ serviceWorkers: "block" });
test("@site @clean-audio @retry @error Cancel, reject damaged model copies, retry and export again offline", async ({ page, context, baseURL }) => {
  expect(new URL(baseURL).hostname).toBe("127.0.0.1");
  const host = await modelHost();
  try {
    // Replay only previously seen site assets on reload. No model responses
    // enter this map. Never fall through to the network on a cache miss.
    const site = new Map();
    page.on("response", response => {
      const url = response.url();
      if (host.answers.length && url.startsWith(baseURL + "/") && response.request().method() === "GET" && response.ok())
        site.set(url, response.body().then(body => ({ body, headers: response.headers() })));
    });
    await context.route("**/*", async route => {
      const request = route.request(), url = request.url();
      if (hosts.includes(url)) return host.route(route);
      if (new URL(url).origin !== baseURL || request.method() !== "GET") return route.abort();
      if (!host.answers.length) return site.has(url) ? route.fulfill(await site.get(url)) : route.abort();
      return route.continue({ headers: { ...request.headers(), ...qaRunHeaders() } });
    });
    await page.addInitScript(() => localStorage.setItem("td-metrics-v1", "on"));
    const events = await capture(page);
    await page.goto(qaRunUrl(new URL("/clean-audio", baseURL)));
    const studio = page.locator('main[data-panel="clean-audio"] .studio');
    const button = name => studio.getByRole("button", { name, exact: true });
    const choose = () => studio.locator('input[type="file"]').setInputFiles("public/examples/street.m4a");
    const save = button("Save clean WAV"), retry = button(/ again$/);
    const expected = [{ url: baseURL + noisePath + pin.sha256, size: pin.bytes, sha256: pin.sha256 }];

    await expect(page.getByRole("button", { name: "Cancel model download" })).toBeVisible();
    await choose();
    await expect(studio.getByRole("progressbar", { name: "Downloading model" })).toHaveAttribute("aria-valuenow", /^[1-9]\d?$/);
    await button("Cancel").click();
    await expect(studio.getByRole("status")).toContainText("Stopped");
    await expect.poll(() => host.cancelled).toBe(true);
    expect(host.requests.map(r => r.answer)).toEqual(["hold"]);
    expect(await cached(page)).toEqual([]);
    await expect(save).toBeHidden();

    host.answers = ["drop", "corrupt", "corrupt"];
    await retry.click();
    await expect(retry).toBeVisible({ timeout: 30_000 });
    await expect(studio.getByRole("status")).toContainText(/model.*try again/i);
    await expect(studio.locator(".filename")).toHaveText("street.m4a");
    await expect(save).toBeHidden();
    expect(host.requests.slice(1)).toEqual([
      { host: 0, answer: "drop" },
      { host: 1, answer: "corrupt", range: "bytes=" + block + "-" },
      { host: 2, answer: "corrupt", range: "bytes=" + block + "-" },
    ]);
    expect(await cached(page)).toEqual([]);

    host.answers = ["corrupt", "good"];
    await retry.click();
    await expect(save).toBeEnabled({ timeout: 60_000 });
    await expect(retry).toBeHidden();
    const ready = () => events.find(e => e.event === "model_load" && e.model_id === "denoise" && e.action === "ready");
    await expect.poll(ready).toMatchObject({ mirror_fallback: true, fallback_reason: "hash_mismatch" });
    expect(host.requests.slice(4)).toEqual([
      { host: 0, answer: "corrupt" },
      { host: 1, answer: "good", range: "bytes=" + block + "-" },
    ]);
    expect(await cached(page)).toEqual(expected);
    const clean = await download(page, save, /street-clean\.wav$/);
    expect(await previewDigest(studio.locator("audio"), "clean")).toEqual([...createHash("sha256").update(clean.subarray(44)).digest()]);
    await button("Original").click();
    await expect(button("Original")).toHaveAttribute("aria-pressed", "true");
    const original = await originalWav(studio.locator("audio"));
    const checks = JUDGE["clean-audio"]({ clean: wavStats(clean), original: wavStats(original) });
    expect(checks).toHaveLength(5);
    expect(checks.filter(c => !c.pass)).toEqual([]);

    host.answers = [];
    await context.setOffline(true);
    await page.reload();
    expect(await page.evaluate(() => navigator.onLine)).toBe(false);
    await expect(save).toBeHidden();
    await choose();
    await expect(save).toBeEnabled({ timeout: 60_000 });
    const offline = await download(page, save, /street-clean\.wav$/);
    expect(sha(offline)).toBe(sha(clean));
    expect(await cached(page)).toEqual(expected);
    expect(host.requests).toHaveLength(6);
    await test.info().attach("recovery.json", { contentType: "application/json",
      body: JSON.stringify({ requests: host.requests, fallback: ready().fallback_reason, checks, clean: sha(clean), offline: sha(offline) }) });
  } finally {
    host.close();
  }
});
