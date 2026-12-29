import { test, expect } from "@playwright/test";
import { localMedia } from "./fixture.mjs";
import { cardHost } from "./coverage-card.mjs";
import { cleanUp, reopenVideoSample, savedLength, EDIT_VIDEO_READY, EDIT_VIDEO_SAVE } from "./helpers/video.mjs";
import { reframeReady, REFRAME_READY, REFRAME_SAVE, WIDE_CLIP } from "./helpers/reframe.mjs";
import { readFile } from "node:fs/promises";
import { serveModels, routeModels } from "../../scripts/bench/mcp-perf-serve.mjs";
import { qaRunUrl } from "../../scripts/loop/qa-run.mjs";
import { judgeCard, judgeWeb, pickTools, replayPage, report, settledWeb, writeMatrix, writeScores } from "../../scripts/qa/telemetry-coverage.mjs";

// Telemetry coverage: open every live tool on the website in a real browser, run its own sample,
// capture what the page sends to /api/events at the default (basic) level, and judge it against
// the required set with the real collector's validator. Writes
// dist/telemetry-coverage/<port>/matrix.json and score records (check "telemetry-coverage").
//
// One test walks the tools serially in one browser context, so models downloaded for one tool
// stay in browser storage for the next (Whisper and Kokoro). Each
// tool gets a fresh page, so its model still loads cold in that page and reports a timeline.
// Reports are answered locally, then replayed through the Worker in memory.
//
//   npm run qa:coverage                       every live tool, then the CLI
//   npm run qa:coverage -- --tools voice,cutout a few tools
//   npm run qa -- --grep @coverage            this spec alone (TD_COVERAGE_TOOLS=a,b to filter)
//   npm run qa:coverage -- --alone            each tool in its own empty browser profile
//
// --alone (TD_COVERAGE_ALONE=1) gives each tool a new context with nothing cached, so a tool that
// reports a model load only because an earlier tool left the weights behind shows up as a gap.
const CARD = process.env.TD_COVERAGE_CARD === "1";
const surface = CARD ? "card" : "web";
const scope = { surface: CARD ? "panel" : "web", qaRun: process.env.QA_RUN };
const PORT = Number(process.env.QA_PORT || 8937);
const TOOLS = pickTools(process.env.TD_COVERAGE_TOOLS);
if (!TOOLS.length) throw Error("No tools selected for this surface");
const ALONE = process.env.TD_COVERAGE_ALONE === "1";
test.describe.configure({ mode: "serial" });

const panelOf = (page, id) => page.locator(`main[data-panel="${id}"]`);
const openTool = (page, id) => page.goto(qaRunUrl(new URL("/" + id, test.info().project.use.baseURL), scope.qaRun));
const button = (root, name) => root.getByRole("button", { name, exact: true }).first();
async function drawerReady(root, timeout = 240_000) {
  await expect(root.locator("progress")).toBeHidden({ timeout });
}

// Time each tool may take. Edit Video can download about 580 MB and reads the words on the CPU.
const TOOL_MS = { "add-captions": EDIT_VIDEO_READY + EDIT_VIDEO_SAVE + 120_000, "edit-video": EDIT_VIDEO_READY + EDIT_VIDEO_SAVE + 120_000, "reframe-video": REFRAME_READY + REFRAME_SAVE + 120_000 };
const budget = TOOLS.reduce((sum, t) => sum + (TOOL_MS[t.id] ?? 360_000), 60_000);

// How to run each tool's own sample. Drawers share one path; the rest have their own page.
const FLOWS = {
  async voice(page) {
    if (CARD) {
      await page.locator("#v-playBtn").click();
      return;
    }
    await page.addInitScript(() => { try { localStorage.setItem("tooldrawer:voice-model", "small"); } catch {} });
    await openTool(page, "voice");
    await expect(page.locator("#v-playBtn")).toBeEnabled();
    await page.locator("#v-examples").click();
    await page.locator('[data-sample="draft"]').click();
    await page.locator("#v-playBtn").click();
    await page.waitForFunction(() => {
      const err = document.querySelector("#v-err");
      if (err && !err.hidden) throw Error("voice error shown");
      return document.querySelector("#v-playBtn")?.getAttribute("aria-label") === "Pause";
    }, null, { timeout: 240_000 });
    // The Draft check example plays a recorded take, so the model the panel prepares on open is
    // still loading. Wait for it (data-backend is set once it is ready), or closing the page
    // cancels the load before its ready mark.
    await page.waitForFunction(() => document.querySelector("[data-backend]")?.dataset.backend, null, { timeout: 240_000 });
  },
  async transcribe(page) {
    if (!CARD) await openTool(page, "transcribe");
    await page.locator("#tx-sampleBtn").click();
    await expect(page.locator("#tx-output")).toContainText(/\w{4,}/, { timeout: 240_000 });
  },
  // Saving encodes the video in a second run, which must report its own start and ending.
  async "add-captions"(page) {
    // The sample has prepared words. Use a video alone to exercise real transcription.
    if (!CARD) await openTool(page, "add-captions");
    const root = panelOf(page, "add-captions");
    await root.locator("input[type=file]").setInputFiles("public/examples/story.mp4");
    await expect(button(root, "Save video")).toBeEnabled({ timeout: EDIT_VIDEO_READY });
    await button(root, "Save video").click();
    if (CARD) await page.getByRole("dialog", { name: "Save file" }).getByRole("button", { name: "Save", exact: true }).click({ timeout: EDIT_VIDEO_SAVE });
    await expect(page.locator("#saveNotice")).toHaveText("Saved", { timeout: EDIT_VIDEO_SAVE });
  },
  async "edit-video"(page) {
    const root = await drawer(page, "edit-video", EDIT_VIDEO_READY);
    await reopenVideoSample(root);
    await expect(root.locator(".ev-text")).toContainText(/friday/i, { timeout: EDIT_VIDEO_READY });
    await cleanUp(root);
    await button(root, "Save video").click();
    if (CARD) await page.getByRole("dialog", { name: "Save file" }).getByRole("button", { name: "Save", exact: true }).click({ timeout: EDIT_VIDEO_SAVE });
    await savedLength(root);
  },
  // Its sample opens without the models, so a wide clip from the site's own examples runs them.
  async "reframe-video"(page) {
    if (!CARD) await openTool(page, "reframe-video");
    const root = panelOf(page, "reframe-video");
    await root.locator("input[type=file]").setInputFiles(WIDE_CLIP);
    await reframeReady(root);
    await button(root, "Save video").click();
    if (CARD) await page.getByRole("dialog", { name: "Save file" }).getByRole("button", { name: "Save", exact: true }).click({ timeout: REFRAME_SAVE });
    await expect(root.locator(".rf-note")).toHaveText(/ is \d+:\d\d long\.$/, { timeout: REFRAME_SAVE });
  },
};

async function drawer(page, id, timeout) {
  if (!CARD) await openTool(page, id);
  const root = panelOf(page, id);
  await expect(root).toBeVisible();
  await button(root, "Try a sample").click();
  // Building the MP4 starts before the analysis progress bar appears.
  if (id === "edit-video") await expect(root.locator(".ev-text")).toBeVisible({ timeout });
  await drawerReady(root, timeout);
  return root;
}

// Wait until every run the tool started has ended, its first value arrived and every model load
// it began has ended (settledWeb), then a moment longer for late marks. Bounded: a tool that
// never finishes shows up as a gap.
async function settled(events, id, timeout) {
  await expect.poll(() => settledWeb(events, id, scope), { timeout }).toBe(true).catch(() => {});
}

test(`@coverage every live tool sends the full basic event set on ${surface}`, async ({ context, browser, request }) => {
  test.setTimeout(budget);
  let models;
  if (process.env.QA_MODEL_CACHE === "1") {
    models = await serveModels();
    await routeModels(context, models.origin);
  }
  // A new context has its own empty storage: no weights, no prepared engines.
  const { baseURL, viewport, hasTouch } = test.info().project.use;
  const contextFor = async () => {
    if (!ALONE) return context;
    const own = await browser.newContext({ baseURL, viewport, hasTouch });
    if (models) await routeModels(own, models.origin);
    return own;
  };
  const started = Date.now();
  const rows = {};
  try {
    for (const tool of TOOLS) {
      const t0 = Date.now();
      const ctx = await contextFor();
      const page = await ctx.newPage();
      const events = [], batches = [], seen = new Set();
      // Panel code that loads on demand must come from this build, not the live site.
      await page.route("https://tooldrawer.app/tool-local-*.js", route => localMedia(route) ?? route.fallback());
      await page.route(/\/api\/(?:panel-)?events$/, async route => {
        const req = route.request();
        let size = 0;
        if (req.method() === "POST") {
          try {
            const body = req.postDataJSON();
            const list = CARD ? body.events : body;
            if (!Array.isArray(list) || req.headers().referer || req.headers().cookie) throw Error("Unexpected batch");
            batches.push({ path: new URL(req.url()).pathname, type: req.headers()["content-type"], body: req.postData() });
            size = list.length;
            for (const e of list) if (e?.id && !seen.has(e.id)) { seen.add(e.id); events.push(e); }
          } catch { events.push({ event: "unparsed" }); }
        }
        await route.fulfill({ status: 202, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type", "access-control-allow-methods": "POST", "x-accepted-events": String(size) } });
      });
      let flow = "ok", target = page;
      try {
        if (CARD) target = await cardHost(page, request, tool.id);
        await (FLOWS[tool.id] ?? (p => drawer(p, tool.id)))(target);
      } catch {
        // The matrix records what arrived; the flow error is only a fixed label.
        flow = "flow_error";
        console.log(`[coverage] ${tool.id}: flow did not finish`);
      }
      if (flow === "ok") await settled(events, tool.id, 60_000);
      await page.waitForTimeout(1500);
      // Send what is still queued, as a closing page would.
      await target.evaluate(() => window.dispatchEvent(new Event("pagehide"))).catch(() => {});
      await page.waitForTimeout(800);
      await page.close();
      if (ctx !== context) await ctx.close();
      const row = (CARD ? judgeCard : judgeWeb)(tool, events, scope);
      if (tool.id === "edit-video") {
        const starts = events.filter(e => e.tool === tool.id && e.event === "run_started");
        if (starts.map(e => e.action).join(",") !== "sample,file,step") row.gaps.push("edit_runs");
        const ready = events.filter(e => e.tool === tool.id && e.event === "model_load" && e.action === "ready");
        for (const model of ["cohere", "filler"]) if (!ready.some(e => e.model_id === model)) row.gaps.push(model);
      }
      row.collector = await replayPage(batches, scope);
      if (!row.collector.ok) row.gaps.push("collector");
      const first = events.find(e => e.tool === tool.id && e.event === "ttfv");
      if (Number.isInteger(first?.ttfv_ms)) row.firstValueMs = first.ttfv_ms;
      if (flow !== "ok") row.gaps.push("flow");
      rows[tool.id] = { ...row, flow, events: events.length, ms: Date.now() - t0 };
      writeMatrix(PORT, surface, { [tool.id]: rows[tool.id] }, { qa_run: process.env.QA_RUN });
      console.log("[coverage] " + report(surface, { [tool.id]: rows[tool.id] }) + ` (${Math.round((Date.now() - t0) / 1000)} s)`);
      await test.info().attach(tool.id + "-coverage.json", { body: JSON.stringify(row), contentType: "application/json" });
    }
  } finally {
    models?.close();
  }
  const wall_ms = Date.now() - started;
  const { file, matrix } = writeMatrix(PORT, surface, rows, { qa_run: process.env.QA_RUN, wall_ms, tools: TOOLS.length, alone: ALONE });
  writeScores(surface, rows, { run_id: process.env.QA_RUN, wall_ms });
  console.log("[coverage] " + surface + " " + JSON.stringify(matrix.summary[surface]) + " in " + Math.round(wall_ms / 1000) + " s -> " + file);
  await test.info().attach("matrix.json", { body: await readFile(file), contentType: "application/json" });
  const gaps = Object.fromEntries(Object.entries(rows).filter(([, r]) => r.gaps.length).map(([id, r]) => [id, r.gaps]));
  expect(gaps, "tools with missing or invalid items").toEqual({});
});
