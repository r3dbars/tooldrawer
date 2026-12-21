import { test, expect } from "@playwright/test";
import { cardHost } from "./coverage-card.mjs";
import { readFile } from "node:fs/promises";
import { serveModels, routeModels } from "../../scripts/bench/mcp-perf-serve.mjs";
import { cardTools, judgeCard, judgeWeb, pickTools, report, settledWeb, writeMatrix, writeScores } from "../../scripts/qa/telemetry-coverage.mjs";

// Telemetry coverage: open every live tool on the website in a real browser, run its own sample,
// capture what the page sends to /api/events at the default (basic) level, and judge it against
// the required set with the real collector's validator. Writes
// dist/telemetry-coverage/<port>/matrix.json and score records (check "telemetry-coverage").
//
// One test walks the tools serially in one browser context, so models downloaded for one tool
// stay in browser storage for the next (Whisper, Kokoro and Tesseract serve several tools). Each
// tool gets a fresh page, so its model still loads cold in that page and reports a timeline.
// Reports are answered locally. Nothing reaches a collector or vendor.
//
//   npm run qa:coverage                       every live tool, then the CLI
//   npm run qa:coverage -- --tools voice,clip a few tools
//   npm run qa -- --grep @coverage            this spec alone (TD_COVERAGE_TOOLS=a,b to filter)
//   npm run qa:coverage -- --alone            each tool in its own empty browser profile
//
// --alone (TD_COVERAGE_ALONE=1) gives each tool a new context with nothing cached, so a tool that
// reports a model load only because an earlier tool left the weights behind shows up as a gap.
const CARD = process.env.TD_COVERAGE_CARD === "1";
const surface = CARD ? "card" : "web";
const PORT = Number(process.env.QA_PORT || 8937);
const TOOLS = pickTools(process.env.TD_COVERAGE_TOOLS, CARD ? cardTools() : undefined);
if (!TOOLS.length) throw Error("No tools selected for this surface");
const ALONE = process.env.TD_COVERAGE_ALONE === "1";
const SYNTHETIC_VIDEO = "aaaaaaaaaaa";
// Synthetic captions for the YouTube lookup: fixed words, no real video.
const CUES = [
  { start: 1, dur: 2, text: "A synthetic orchard talk begins." },
  { start: 4, dur: 2, text: "The periwinkle lantern glows." },
];

test.describe.configure({ mode: "serial" });

const panelOf = (page, id) => page.locator(`main[data-panel="${id}"]`);
const button = (root, name) => root.getByRole("button", { name, exact: true }).first();
async function drawerReady(root) {
  await expect(root.locator("progress")).toBeHidden({ timeout: 240_000 });
}

// How to run each tool's own sample. Drawers share one path; the rest have their own page.
const FLOWS = {
  async voice(page) {
    if (CARD) {
      await page.locator("#v-playBtn").click();
      return;
    }
    await page.addInitScript(() => { try { localStorage.setItem("tooldrawer:voice-model", "small"); } catch {} });
    await page.goto("/voice");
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
    if (!CARD) await page.goto("/transcribe");
    await page.locator("#tx-sampleBtn").click();
    await expect(page.locator("#tx-output")).toContainText(/\w{4,}/, { timeout: 240_000 });
  },
  async youtube(page) {
    await (CARD ? page.page() : page).route(/\/api\/youtube\/[A-Za-z0-9_-]{11}$/, route =>
      route.fulfill({ headers: { "access-control-allow-origin": "*" }, json: { title: "Synthetic orchard talk", language: "en", cues: CUES } }));
    await (CARD ? page.page() : page).route("https://i.ytimg.com/**", route => route.abort());
    if (!CARD) await page.goto("/youtube");
    await page.locator("#yt-url").fill("https://youtu.be/" + SYNTHETIC_VIDEO);
    await page.locator("#yt-url").press("Enter");
    await expect(page.locator(".yt-view")).toContainText("2 captions", { timeout: 30_000 });
  },
  // Narration tools: their first value is narration heard, so play the first chapter.
  async audiobook(page, id = "audiobook") {
    const root = await drawer(page, id);
    if (await button(root, "Set up chapters").isVisible().catch(() => false)) {
      await button(root, "Set up chapters").click();
      await drawerReady(root);
    }
    await button(root, "Make audiobook").click();
    const deck = root.getByRole("group", { name: /^Chapter \d$/ }).first();
    await deck.getByRole("button", { name: "Play" }).click();
    await expect.poll(() => root.evaluate(r => {
      const audio = r.querySelector(".chapters audio");
      return !!audio && !audio.paused && audio.currentTime > 0;
    }), { timeout: 240_000 }).toBe(true);
    await drawerReady(root);
  },
  "listening-queue": page => FLOWS.audiobook(page, "listening-queue"),
  // Review tools open the sample for editing; their model runs on the review button.
  compare: page => review(page, "compare", "Compare versions"),
  "client-check": page => review(page, "client-check", "Check names"),
  "fit-thread": page => review(page, "fit-thread", "Find excerpts"),
  // Tools whose sample shows a result before any model runs: take the next step a person would.
  async erase(page) {
    const root = await drawer(page, "erase");
    const box = await root.locator("canvas.brush").boundingBox();
    const mouse = (CARD ? page.page() : page).mouse;
    await mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await mouse.down();
    await mouse.move(box.x + box.width / 2 + 12, box.y + box.height / 2, { steps: 4 });
    await mouse.up();
    await button(root, "Erase").click();
    await drawerReady(root);
  },
  cluster: page => step(page, "cluster", "Group notes"),
  handwriting: page => step(page, "handwriting", "Read line"),
  async "find-source"(page) {
    const root = await drawer(page, "find-source");
    await root.locator(".wf-input").fill("delivery");
    // Exact search needs no model; related wording runs the embedding model.
    await button(root, "Related wording").click();
    await drawerReady(root);
  },
  async grab(page) {
    const root = await drawer(page, "grab");
    await root.locator(".visual-touch").click({ timeout: 60_000 });
    await drawerReady(root);
  },
  // The sample sticker is a fixed expression; a synthetic cartoon face runs Face Landmarker.
  async dumpling(page) {
    const root = await drawer(page, "dumpling");
    await button(root, "Start over").click();
    await root.locator('input[type="file"]').setInputFiles(await cartoonFace(page));
    await drawerReady(root);
  },
  // These samples are text files, read as they are: no model runs, and the only load on a fresh
  // page would be the open-time prepare, which uses weights an earlier page cached. Choose what a
  // person would bring instead (a screenshot, a receipt photo), or take the model step.
  "support-ticket": page => choose(page, "support-ticket", async () => [
    await textImage(page, "Save.png", ["Error 409.", "Could not save."]),
  ]),
  "missing-receipts": page => choose(page, "missing-receipts", async () => [
    { name: "Statement.csv", mimeType: "text/csv",
      buffer: Buffer.from("Date,Merchant,Amount\n12/11/2026,River Market,32.95\n") },
    await textImage(page, "Receipt.png", ["River Market", "12/11/2026", "Total $32.95"]),
  ]),
  "compare-estimates": page => step(page, "compare-estimates", "Related wording"),
};

async function step(page, id, name) {
  const root = await drawer(page, id);
  await button(root, name).click();
  await drawerReady(root);
}

// Open a drawer and choose files, as a person would, without the sample first.
async function choose(page, id, files) {
  if (!CARD) await page.goto("/" + id);
  const root = panelOf(page, id);
  await expect(root).toBeVisible();
  await root.locator('input[type="file"]').setInputFiles(await files());
  await drawerReady(root);
}

// A synthetic screenshot or receipt photo: fixed words in black on white, no real document.
async function textImage(page, name, lines) {
  const base64 = await page.evaluate(async lines => {
    const c = new OffscreenCanvas(720, 64 + lines.length * 64), g = c.getContext("2d");
    g.fillStyle = "#ffffff";
    g.fillRect(0, 0, c.width, c.height);
    g.fillStyle = "#111111";
    g.font = "40px sans-serif";
    lines.forEach((l, i) => g.fillText(l, 32, 72 + i * 64));
    const blob = await c.convertToBlob({ type: "image/png" });
    return btoa(Array.from(new Uint8Array(await blob.arrayBuffer()), b => String.fromCharCode(b)).join(""));
  }, lines);
  return { name, mimeType: "image/png", buffer: Buffer.from(base64, "base64") };
}

// A drawn cartoon face, no person: an oval head, two eyes, a nose and a mouth.
async function cartoonFace(page) {
  const base64 = await page.evaluate(async () => {
    const c = new OffscreenCanvas(400, 400), g = c.getContext("2d");
    const o = (x, y, rx, ry, color) => { g.fillStyle = color; g.beginPath(); g.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2); g.fill(); };
    g.fillStyle = "#a7bdc8";
    g.fillRect(0, 0, 400, 400);
    o(200, 173, 123, 149, "#482919");
    o(200, 202, 108, 136, "#efc5a3");
    for (const x of [153, 247]) { o(x, 181, 23, 10, "#ffffff"); o(x, 181, 10, 10, "#352618"); }
    o(200, 222, 12, 17, "#dca683");
    o(200, 274, 38, 12, "#b65b49");
    const blob = await c.convertToBlob({ type: "image/png" });
    return btoa(Array.from(new Uint8Array(await blob.arrayBuffer()), b => String.fromCharCode(b)).join(""));
  });
  return { name: "face.png", mimeType: "image/png", buffer: Buffer.from(base64, "base64") };
}

async function review(page, id, name) {
  const root = await drawer(page, id);
  await button(root, name).click();
  await drawerReady(root);
}

async function drawer(page, id) {
  if (!CARD) await page.goto("/" + id);
  const root = panelOf(page, id);
  await expect(root).toBeVisible();
  await button(root, "Try a sample").click();
  await drawerReady(root);
  return root;
}

// Wait until every run the tool started has ended, its first value arrived and every model load
// it began has ended (settledWeb), then a moment longer for late marks. Bounded: a tool that
// never finishes shows up as a gap.
async function settled(events, id, timeout) {
  await expect.poll(() => settledWeb(events, id), { timeout }).toBe(true).catch(() => {});
}

test(`@coverage every live tool sends the full basic event set on ${surface}`, async ({ context, browser, request }) => {
  test.setTimeout(TOOLS.length * 360_000 + 60_000);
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
      const events = [], seen = new Set();
      await page.route(/\/api\/(?:panel-)?events$/, async route => {
        const req = route.request();
        if (req.method() === "POST") {
          try {
            const body = req.postDataJSON();
            for (const e of (CARD ? body.events : body)) if (e?.id && !seen.has(e.id)) { seen.add(e.id); events.push(e); }
          } catch { events.push({ event: "unparsed" }); }
        }
        await route.fulfill({ status: 202, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type", "access-control-allow-methods": "POST", "x-accepted-events": "8" } });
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
      const row = (CARD ? judgeCard : judgeWeb)(tool, events);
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
