// Where the website's Image Upscaler gets its model: our gzip copy, our original
// copy, then the pinned Hugging Face file. A local server stands in for the
// hosts, so it can fail, send a wrong byte or stop halfway.
import { createServer } from "node:http";
import { once } from "node:events";
import { capture } from "./capture-metrics.mjs";
import { test, expect } from "./fixture.mjs";
import { webUpscaler } from "../../src/tools/real-upscale.js";
import { verifiedWeight } from "../../scripts/bench/mcp-perf-serve.mjs";
import { QA_MODELS } from "../../scripts/qa/video-models.mjs";

const { url: SOURCE, object: OURS, bytes: SIZE } = webUpscaler, GZIP = OURS + ".gz";
const HOSTS = { gzip: GZIP, ours: OURS, source: SOURCE };
let server, origin, good;
test.beforeAll(async () => {
  // This request runs in Node, outside the browser's cached-model routes.
  good = process.env.QA_MODEL_CACHE === "1"
    ? await verifiedWeight(QA_MODELS, { bytes: SIZE, sha256: OURS.match(/\/([0-9a-f]{64})\.bin$/)[1] })
    : Buffer.from(await (await fetch(OURS)).arrayBuffer());
  expect(good.length).toBe(SIZE);
  const wrong = Buffer.from(good);
  // In the second of the file's two checked blocks.
  wrong[SIZE - 9] ^= 1;
  server = createServer((req, res) => {
    const headers = { "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin" }, answer = req.url.slice(1);
    if (answer === "down") return res.writeHead(503, headers).end();
    res.writeHead(200, { ...headers, "content-length": SIZE });
    if (answer === "half") res.write(good.subarray(0, SIZE / 2));
    else res.end(answer === "wrong" ? wrong : good);
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  origin = "http://127.0.0.1:" + server.address().port + "/";
});
test.afterAll(() => { server?.closeAllConnections(); server?.close(); });

// `answers` maps a host to good, down, wrong, half or lost. Change it to change later answers.
async function open(page, context, path, answers) {
  const asked = [];
  await page.addInitScript(() => localStorage.setItem("td-metrics-v1", "on"));
  if (path === "CPU") await page.addInitScript(() => Object.defineProperty(Navigator.prototype, "gpu", { configurable: true, get: () => undefined }));
  const events = await capture(page);
  await context.route(url => Object.values(HOSTS).includes(url.href), route => {
    const host = Object.keys(HOSTS).find(name => HOSTS[name] === route.request().url());
    asked.push(host);
    if (answers[host] === "lost") return route.abort("namenotresolved");
    return route.fulfill({ status: 302, headers: { "access-control-allow-origin": "*", location: origin + answers[host] } });
  });
  await page.goto("/upscale");
  const studio = page.locator('main[data-panel="upscale"] .studio');
  return { asked, events, studio, save: studio.getByRole("button", { name: "Save PNG", exact: true }),
    ready: () => events.find(e => e.event === "model_load" && e.model_id === "upscale" && e.action === "ready"),
    saved: () => page.evaluate(async () => (await (await caches.open("tooldrawer-compact-v1")).keys()).map(r => r.url)) };
}
const note = page => page.locator(".model-note .ready");

for (const path of ["GPU", "CPU"]) {
  test(`@site @upscale ${path}: our gzip copy is the only download, saved under its old key`, async ({ page, context }) => {
    const tool = await open(page, context, path, { gzip: "good" });
    await expect(note(page)).toHaveText("Ready on this device", { timeout: 60_000 });
    expect([tool.asked, await tool.saved()]).toEqual([["gzip"], [SOURCE]]);
    await expect.poll(tool.ready).toBeTruthy();
    expect(tool.ready()).not.toHaveProperty("fallback_reason");
    await page.reload();
    await tool.studio.getByRole("button", { name: "Try a sample" }).click();
    await expect(tool.save).toBeEnabled({ timeout: 90_000 });
    expect(tool.asked).toEqual(["gzip"]);
  });

  for (const [name, answers, asked, reason] of [
    ["our server is down", { gzip: "down", ours: "down", source: "good" }, ["gzip", "ours", "source"], "mirror_http_5xx"],
    ["our copy has a wrong byte", { gzip: "wrong", ours: "good" }, ["gzip", "ours"], "hash_mismatch"],
    ["our copy stops halfway", { gzip: "half", ours: "good" }, ["gzip", "ours"], "mirror_timeout"],
  ]) test(`@site @upscale @error ${path}: ${name}, and the next copy takes over`, async ({ page, context }) => {
    const tool = await open(page, context, path, answers);
    await tool.studio.getByRole("button", { name: "Try a sample" }).click();
    await expect(tool.save).toBeEnabled({ timeout: 90_000 });
    expect([tool.asked, await tool.saved()]).toEqual([asked, [SOURCE]]);
    await expect.poll(tool.ready).toEqual(expect.objectContaining({ mirror_fallback: true, fallback_reason: reason, backend: path === "GPU" ? expect.any(String) : "wasm" }));
  });

  test(`@site @upscale @error ${path}: with every copy down it says so, and Retry finishes`, async ({ page, context }) => {
    const answers = { gzip: "down", ours: "down", source: "lost" }, tool = await open(page, context, path, answers);
    await tool.studio.getByRole("button", { name: "Try a sample" }).click();
    const retry = tool.studio.getByRole("button", { name: "Retry", exact: true });
    await expect(retry).toBeVisible({ timeout: 60_000 });
    await expect(tool.studio.getByRole("status")).toContainText("Check your connection, then try again.");
    expect(await tool.saved()).toEqual([]);
    answers.gzip = "good";
    await retry.click();
    await expect(tool.save).toBeEnabled({ timeout: 90_000 });
  });

  test(`@site @upscale ${path}: Cancel halfway through the download stops it, and Retry finishes`, async ({ page, context }) => {
    const answers = { gzip: "half" }, tool = await open(page, context, path, answers);
    // The photo joins the download that starts when the tool opens.
    await expect.poll(() => tool.asked).toEqual(["gzip"]);
    await tool.studio.getByRole("button", { name: "Try a sample" }).click();
    await expect(tool.studio.getByRole("progressbar")).toHaveAttribute("aria-valuenow", /^[1-9]\d?$/);
    await tool.studio.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(tool.studio.locator(".readout")).toContainText("Stopped");
    // Longer than the 12 seconds after which a running download would move on.
    await page.waitForTimeout(13_000);
    expect([tool.asked, await tool.saved()]).toEqual([["gzip"], []]);
    answers.gzip = "good";
    await tool.studio.getByRole("button", { name: "Retry", exact: true }).click();
    await expect(tool.save).toBeEnabled({ timeout: 90_000 });
    expect(tool.asked).toEqual(["gzip", "gzip"]);
  });
}
