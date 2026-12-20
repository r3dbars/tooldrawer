// End to end: every audio tool on the website and in a simulated chat card,
// with the telemetry each press and run actually sends.
//
// Local (default): the QA Worker serves the site and the MCP resource. Card
// reports carry a ticket signed by the real Worker running in this process,
// and its collector checks every batch, so nothing reaches a vendor.
// Production (E2E_PROD=1 with tests/qa/e2e-prod.config.mjs): the same flows run
// against https://tooldrawer.app with X-ToolDrawer-Probe: audit, and reports
// pass through to the real collector. Event IDs go to E2E_AUDIT_LOG so a
// HogQL query can confirm delivery by uuid.
import { appendFile, readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { test, expect, wav, download, rpc, localMedia } from "./fixture.mjs";
import { intercepted, ticketOf, withoutAuditMark } from "./capture-metrics.mjs";
import { validEvent } from "../../src/worker/observability.js";
import { BASIC_FIELD_SET, basicEvent } from "../../src/telemetry/basic.js";
import { CONTROL_SET } from "../../src/telemetry/controls/index.js";
import { COMPACT_OUTCOMES } from "../../src/telemetry/vocab.js";
import { FALLBACK_REASONS } from "../../src/telemetry/fallback.js";

const PROD = process.env.E2E_PROD === "1";
// The QA run id (set by tests/qa/playwright.config.mjs) rides on every audit request.
const AUDIT = PROD ? { "x-tooldrawer-probe": "audit", "x-tooldrawer-qa-run": process.env.QA_RUN } : undefined;
// Claude serves a card from its own frame origin, listed in PANEL_ORIGINS. The
// simulated frame lives on the test page's origin, so card reports are
// replayed with Claude's origin, as the real frame would send them.
const CLAUDE_ORIGIN = "https://3da28b88c7427c8a7884cee6973cfb50.claudemcpcontent.com";
// Production also serves Cloudflare's page-load beacon (/cdn-cgi/rum), which
// is not ToolDrawer telemetry. Count it separately so it never hides a report.
const rum = [];
test.beforeEach(async ({ page }) => {
  if (!PROD) return;
  // Mark every request to the site and the MCP endpoint as an audit probe.
  await page.route(url => url.hostname === "tooldrawer.app",
    route => route.fallback({ headers: { ...route.request().headers(), ...AUDIT } }));
  await page.route(url => url.hostname === "tooldrawer.app" && url.pathname.startsWith("/cdn-cgi/rum"), route => {
    intercepted.add(route.request());
    rum.push(route.request().url());
    return route.fallback({ headers: { ...route.request().headers(), ...AUDIT } });
  });
});
// Synthetic markers. None of them may appear in any report.
const NAME = "quillfeather-orchard-5821";
const SCRIPT = "Marigold Pennington ordered forty lanterns for the harbor festival. The ferry left at noon.";
// Chapter one is long enough that narration can start before it is rendered.
const BOOK = "Chapter one. Marigold Pennington walked to the lighthouse at dawn. The keeper waved from the gallery rail. " +
  "She climbed the spiral stairs and counted every step. At the top the lamp was still warm. " +
  "Chapter two. The lanterns glowed over the quiet harbor.";
const LEAKS = [NAME, "Marigold", "Pennington", "lantern", "harbor", "lighthouse", ".wav", ".mp3", ".mp4", "blob:", "http"];

// ---------- report capture ----------

// Record every report the page sends, basic and detailed, web and card, with
// its raw body, and pass each batch through a real collector: locally the
// Worker running in this process (vendor rows stay in memory), in production
// tooldrawer.app. A card batch carries Claude's frame origin; a website batch
// its own. Every batch must be accepted whole.
async function sink(page, worker) {
  const events = [], bodies = [], statuses = [], seen = new Set();
  let marked = 0, pending = 0;
  const acceptedIds = new Set();
  worker ??= PROD ? null : await memoryWorker();
  await page.route(/\/api\/(panel-)?events$/, async route => {
    const req = route.request();
    if (req.method() !== "POST") return route.fallback();
    intercepted.add(req);
    const raw = req.postData() || "";
    bodies.push(raw);
    const body = JSON.parse(raw);
    const list = Array.isArray(body) ? body : body.events;
    // A refused batch (429) is retried once with the same events. In
    // production the relayed reply marks later events as audit; the checks
    // read them without the mark, as the collector does.
    for (const item of list) {
      const e = withoutAuditMark(item, PROD);
      if (e !== item) marked++;
      if (seen.has(e.id)) continue;
      seen.add(e.id);
      if (body.ticket) ticketOf.set(e, body.ticket);
      events.push(e);
      sent.push(e);
    }
    const card = list.every(e => e.surface === "panel");
    const path = new URL(req.url()).pathname;
    const headers = { ...req.headers(), ...AUDIT, origin: card ? CLAUDE_ORIGIN : "https://tooldrawer.app" };
    let status, accepted;
    if (PROD) {
      pending++;
      try {
        const response = await route.fetch({ headers });
        status = response.status();
        accepted = response.headers()["x-accepted-events"];
        statuses.push({ status, accepted, size: list.length });
        if (status === 202 && Number(accepted) === list.length)
          for (const e of list) acceptedIds.add(e.id);
        return await route.fulfill({ response });
      } finally { pending--; }
    }
    const res = await worker.post(path, body, headers);
    status = res.status;
    accepted = res.headers.get("x-accepted-events");
    statuses.push({ status, accepted, size: list.length });
    return route.fulfill({ status, headers: { "access-control-allow-origin": "*", "x-accepted-events": accepted ?? "" }, body: "" });
  });
  const reports = { events, bodies, statuses, worker, marked: () => marked,
    outstanding: () => pending + seen.size - acceptedIds.size };
  sinks.push(reports);
  return reports;
}
const sinks = [];
// Every batch accepted whole by the collector. In production a 429 from the
// shared per-address limit is retried by the page and counted, not failed.
function delivered(reports) {
  const refused = reports.statuses.filter(s => s.status !== 202 && !(PROD && s.status === 429));
  expect(refused, "collector refused a batch").toEqual([]);
  for (const s of reports.statuses.filter(s => s.status === 202)) expect(Number(s.accepted), "accepted events").toBe(s.size);
  if (PROD) test.info().annotations.push({ type: "collector", description: JSON.stringify(reports.statuses.map(s => s.status)) +
    ", " + reports.marked() + " events marked audit" });
}

// Production: after each test, list every report it sent (pass or fail), so a
// HogQL query can look each one up by uuid.
const sent = [];
test.afterEach(async ({}, info) => {
  const checked = sinks.splice(0);
  // Capturing the last control happens before route.fetch finishes. Keep the
  // page open for the actual response, including a possible rate-limit retry.
  if (PROD && info.status === "passed") await expect.poll(
    () => checked.reduce((total, s) => total + s.outstanding(), 0),
    { timeout: 30_000, message: "Every captured audio event accepted by the live collector" },
  ).toBe(0);
  if (info.status === "passed") for (const reports of checked) delivered(reports);
  if (rum.length) info.annotations.push({ type: "cloudflare-rum", description: rum.splice(0).length + " page-load beacons" });
  const events = sent.splice(0);
  if (!PROD || !process.env.E2E_AUDIT_LOG || !events.length) return;
  const rows = events.map(e => JSON.stringify({ test: info.title.slice(0, 60), status: info.status, id: e.id,
    event: "td_" + e.event, action: e.action, tool: e.tool, basic: !!e.basic, surface: e.surface,
    ttfv_ms: e.ttfv_ms, run: e.run }));
  await appendFile(process.env.E2E_AUDIT_LOG, rows.join("\n") + "\n");
});

// Nothing the person typed, chose or saved leaves the page. A fixed fallback
// label such as "mirror_http_4xx" is not a leaked address.
function noLeaks(bodies, extra = []) {
  let sent = bodies.join("\n").toLowerCase();
  for (const label of FALLBACK_REASONS) for (const q of ['"', '\\"']) sent = sent.replaceAll(q + label + q, q + q);
  for (const word of [...LEAKS, ...extra]) expect(sent, "report contains " + word).not.toContain(word.toLowerCase());
}

// Basic contract: basic events, basic fields, fixed labels, and the collector schema.
function basicOnly(events, surface) {
  expect(events.length).toBeGreaterThan(0);
  for (const e of events) {
    expect(e.basic, JSON.stringify(e)).toBe(true);
    expect(e.surface).toBe(surface);
    expect(basicEvent(e.event, e.action), e.event + "/" + e.action).toBe(true);
    for (const key of Object.keys(e)) expect(BASIC_FIELD_SET.has(key), key).toBe(true);
    expect(validEvent(structuredClone(e)), JSON.stringify(e)).toBe(true);
  }
}

// Wait until every observed start has its ending, so a snapshot is complete.
async function settle(reports, tool) {
  await expect.poll(() => {
    const starts = reports.events.filter(e => e.event === "run_started" && e.tool === tool);
    return starts.length > 0 && starts.every(s => reports.events.some(e => e.event === "run_finished" && e.run === s.run));
  }, { timeout: 30_000 }).toBe(true);
}

// One start and one ending per run, and a first value for the input.
function runsPaired(events, tool, finished = ["ready", "step_complete"]) {
  const starts = events.filter(e => e.event === "run_started" && e.tool === tool);
  expect(starts.length, tool + " run_started").toBeGreaterThan(0);
  for (const start of starts) {
    const ends = events.filter(e => e.event === "run_finished" && e.run === start.run);
    expect(ends, tool + " run " + start.action).toHaveLength(1);
    expect(finished).toContain(ends[0].action);
  }
  return starts;
}
function firstValue(events, tool, stage, kind) {
  const ttfv = events.filter(e => e.event === "ttfv" && e.tool === tool);
  expect(ttfv.length, tool + " ttfv").toBeGreaterThan(0);
  expect(ttfv[0]).toMatchObject({ action: stage, ttfv_stage: stage, ...(kind ? { input_kind: kind } : {}) });
  expect(ttfv[0].ttfv_ms).toBeGreaterThan(0);
  return ttfv[0];
}

// Audiobook and Listening Queue: the first value is narration heard. The
// chapter list and a save before listening are only setup. Press Play on the
// first chapter right after Make audiobook, as a listener would, and note
// whether narration was audible before that chapter finished rendering.
async function playFirstChapter(panel, reports, tool) {
  expect(reports.events.filter(e => e.event === "ttfv" && e.tool === tool), "no value before narration plays").toEqual([]);
  const deck = panel.getByRole("group", { name: /^Chapter \d$/ }).first();
  await deck.getByRole("button", { name: "Play" }).click();
  let early;
  await expect.poll(async () => {
    const state = await panel.evaluate(root => {
      const audio = root.querySelector(".chapters audio");
      const save = [...root.querySelectorAll(".chapters button")].find(b => b.textContent === "Save WAV");
      return { playing: !!audio && !audio.paused && audio.currentTime > 0, rendered: !!save && !save.disabled };
    });
    if (state.playing) early ??= !state.rendered;
    return state.playing;
  }, { timeout: 240_000 }).toBe(true);
  await deck.getByRole("button", { name: "Pause" }).click();
  return early;
}
// After the narration run: one first value, from the narration run, after
// the setup step. When narration streamed, it arrived before the run ended.
async function narrationHeard(reports, tool, kind, early) {
  await expect.poll(() => reports.events.some(e => e.event === "ttfv" && e.tool === tool), { timeout: 30_000 }).toBe(true);
  const value = firstValue(reports.events, tool, "first_audio", kind);
  expect(reports.events.filter(e => e.event === "ttfv" && e.tool === tool)).toHaveLength(1);
  const starts = reports.events.filter(e => e.event === "run_started" && e.tool === tool);
  const narration = starts.filter(e => e.action === "step").at(-1);
  const made = reports.events.find(e => e.event === "run_finished" && e.run === narration.run);
  expect(value.run, "the value belongs to the narration run").toBe(narration.run);
  expect(Number.isInteger(value.setup_ms) && value.setup_ms > 0, "setup_ms " + value.setup_ms).toBe(true);
  expect(value.setup_ms).toBeLessThan(value.ttfv_ms);
  if (early) {
    expect(reports.events.indexOf(value), "first audio before the narration run finished").toBeLessThan(reports.events.indexOf(made));
    expect(made, "a streamed run reports its gaps").toMatchObject({ gaps: expect.any(Number), gap_ms: expect.any(Number), gap_max_ms: expect.any(Number) });
  }
  expect(starts[0].action, "the first run is labeled like the input").toBe(kind);
  test.info().annotations.push({ type: tool + " first_audio",
    description: `input ${kind}, setup_ms ${value.setup_ms}, narration run ${made.ms} ms, ttfv_ms ${value.ttfv_ms}, warm ${value.warm}, ` +
      `streamed before chapter 1 was rendered ${!!early}, gaps ${made.gaps ?? "-"}, gap_ms ${made.gap_ms ?? "-"}` });
  return value;
}

const controls = (events, tool) => events.filter(e => e.event === "control" && (!tool || e.tool === tool)).map(e => e.action);
function pressed(events, ids, tool) {
  for (const id of ids) expect(CONTROL_SET.has(id), id + " is in the catalog").toBe(true);
  return expect.poll(() => ids.filter(id => !controls(events, tool).includes(id)), { timeout: 15_000, message: "controls not reported" }).toEqual([]);
}

async function optIn(page) {
  await page.evaluate(() => localStorage.setItem("td-metrics-v1", "on"));
}

// ---------- synthetic input ----------

// A public sample recording under a synthetic name, so a leaked name is caught.
async function recording(file, ext) {
  return { name: NAME + "." + ext, mimeType: ext === "wav" ? "audio/wav" : ext === "mp4" ? "video/mp4" : "audio/mpeg",
    buffer: await readFile("public/examples/" + file) };
}
// A speech sample with generated broadband noise mixed in, as a 16-bit WAV.
// Returns the file and its length in seconds.
async function noisy() {
  const src = await readFile("public/examples/jfk.wav");
  let at = 12;
  while (src.toString("ascii", at, at + 4) !== "data") at += 8 + src.readUInt32LE(at + 4);
  const start = at + 8, size = src.readUInt32LE(at + 4);
  const out = Buffer.from(src);
  let seed = 7;
  for (let i = start; i + 1 < start + size; i += 2) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    const n = ((seed / 0x7fffffff) - 0.5) * 2400;
    out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(src.readInt16LE(i) + n))), i);
  }
  return { name: NAME + ".wav", mimeType: "audio/wav", buffer: out, seconds: size / src.readUInt32LE(28) };
}

// Transcribe a WAV on the website to check the words, not just the signal.
async function heard(page, bytes) {
  await page.goto("/transcribe");
  await page.locator("#tx-file").setInputFiles({ name: "check.wav", mimeType: "audio/wav", buffer: bytes });
  const output = page.locator("#tx-output");
  await expect(output).toContainText(/\w{4,}/, { timeout: 180_000 });
  return (await output.innerText()).toLowerCase();
}

// ---------- simulated chat host ----------

// The real Worker in this process: signs tickets and checks card reports
// exactly as production does, but keeps vendor rows in memory.
async function memoryWorker() {
  const { default: worker } = await import("../../src/worker/index.js");
  const env = { RELEASE_SHA: "a".repeat(40), APP_METRICS: "on", MCP_POSTHOG: "on",
    MCP_SESSION_KEY: "ab".repeat(32), POSTHOG_REGION: "us", POSTHOG_PROJECT_TOKEN: "synthetic",
    EVENT_LIMIT: { limit: async () => ({ success: true }) },
    PANEL_ORIGINS: CLAUDE_ORIGIN };
  const rows = [];
  async function post(path, body, headers = {}) {
    const jobs = [], previous = globalThis.fetch;
    try {
      globalThis.fetch = async (url, opts) => {
        if (url !== "https://us.i.posthog.com/batch/") throw Error("Unexpected sink");
        for (const event of JSON.parse(opts.body).batch) rows.push(event);
        return new Response();
      };
      const res = await worker.fetch(new Request("https://tooldrawer.app" + path, {
        method: "POST", headers: { "content-type": "application/json", "user-agent": "Claude", ...headers },
        body: JSON.stringify(body) }), env, { waitUntil: task => jobs.push(task) });
      await Promise.all(jobs);
      return res;
    } finally { globalThis.fetch = previous; }
  }
  return {
    rows,
    post,
    async call(name, args) {
      const res = await post("/mcp", { jsonrpc: "2.0", id: randomUUID(), method: "tools/call", params: { name, arguments: args } });
      return (await res.json()).result;
    },
  };
}

// A Claude-like host: renders the real MCP resource in a frame and answers
// the MCP Apps handshake, downloads and context updates.
async function host(page, request) {
  const { resources } = await rpc(request, "resources/list", {}, AUDIT);
  const { contents } = await rpc(request, "resources/read", { uri: resources[0].uri }, AUDIT);
  await page.goto("/health");
  if (!PROD) await page.route("**/*", route => localMedia(route, { examples: true }) ?? route.fallback());
  await page.setContent(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
    <style>body{margin:0}iframe{display:block;width:100%;height:100vh;border:0}</style><iframe></iframe>`);
  await page.evaluate(html => {
    const frame = document.querySelector("iframe");
    window.methods = []; window.saves = []; window.sent = [];
    window.addEventListener("message", event => {
      if (event.source !== frame.contentWindow || event.data?.jsonrpc !== "2.0") return;
      const { method, params, id } = event.data;
      window.methods.push(method);
      if (method === "ui/download-file") window.saves.push(params.contents[0].resource);
      // A run outcome (labels only) is kept apart from what the person shared.
      if (method === "ui/update-model-context") (params?._meta?.["tooldrawer/run-outcome"] ? (window.outcomes ||= []) : window.sent).push(params);
      if (id == null) return;
      const result = method === "ui/initialize" ? {
        protocolVersion: params.protocolVersion, hostInfo: { name: "Claude", version: "1" },
        hostCapabilities: { updateModelContext: { structuredContent: {} }, downloadFile: {} }, hostContext: {},
      } : {};
      event.source.postMessage({ jsonrpc: "2.0", id, result }, "*");
    });
    frame.srcdoc = html;
  }, contents[0].text);
  await page.waitForFunction(() => window.methods.includes("ui/notifications/initialized"), null, { timeout: 15_000 });
  return page.frameLocator("iframe");
}
const deliver = (page, result) => page.evaluate(params => document.querySelector("iframe").contentWindow.postMessage({
  jsonrpc: "2.0", method: "ui/notifications/tool-result", params }, "*"), result);

async function card(page, request, name, args = {}) {
  const worker = PROD ? null : await memoryWorker();
  const result = PROD ? await rpc(request, "tools/call", { name, arguments: args }, AUDIT) : await worker.call(name, args);
  expect(result._meta?.["tooldrawer/report"], "the Worker signs a reporting ticket").toBeTruthy();
  const frame = await host(page, request);
  const reports = await sink(page, worker);
  await deliver(page, result);
  await expect(frame.getByText("Card diagnostics · on", { exact: true })).toBeVisible({ timeout: 15_000 });
  return { frame, reports, worker, result };
}
// Turn the card's basic diagnostics off with its own switch.
async function cardOff(frame) {
  await frame.getByText("Card diagnostics · on", { exact: true }).click();
  await frame.getByRole("button", { name: "Turn off diagnostics" }).click();
  await expect(frame.getByText("Card diagnostics · off", { exact: true })).toBeVisible();
}
async function hostSave(page, frame) {
  await frame.getByRole("button", { name: "Save via chat app" }).click();
  await expect.poll(() => page.evaluate(() => window.saves.length)).toBeGreaterThan(0);
  return page.evaluate(() => window.saves.at(-1));
}
// Card reports: all basic, all ticketed, and every one accepted by the collector.
async function cardChecks(reports, worker, tool) {
  const { events, bodies } = reports;
  basicOnly(events, "panel");
  expect(events.every(e => ticketOf.has(e))).toBe(true);
  expect(events.filter(e => e.event === "panel").map(e => e.action)).toEqual(expect.arrayContaining(["mount", "mode", "handshake_ok"]));
  expect(events.some(e => e.event === "tool_opened" && e.tool === tool)).toBe(true);
  noLeaks(bodies);
  if (worker) {
    // A batch is recorded when the page sends it and stored once the collector
    // finishes with it, so let one still in flight land.
    const stored = () => worker.rows.filter(r => r.event.startsWith("td_"));
    await expect.poll(() => stored().length - events.length).toBe(0);
    const rows = stored();
    for (const r of rows) expect(r.properties.basic).toBe(true);
    expect(new Set(rows.map(r => r.uuid))).toEqual(new Set(events.map(e => e.id)));
    noLeaks([JSON.stringify(rows)]);
  }
  await test.info().attach(tool + "-card-events.json", { body: JSON.stringify(events, null, 1), contentType: "application/json" });
}

// ---------- Text to Speech ----------

async function voicePage(page) {
  await page.addInitScript(() => { try { localStorage.setItem("tooldrawer:voice-model", "small"); } catch {} });
  await page.goto("/voice");
  await expect(page.locator("#v-playBtn")).toBeEnabled();
}
async function playing(page) {
  // Streamed speech plays through Web Audio and a finished take through the
  // audio element; either way the play key turns into Pause.
  await page.waitForFunction(() => {
    const err = document.querySelector("#v-err");
    if (err && !err.hidden) throw Error(err.innerText);
    return document.querySelector("#v-playBtn")?.getAttribute("aria-label") === "Pause";
  }, null, { timeout: 180_000 });
}

// Basic reports say which Kokoro file served the model: on the load's ready
// event and on the run, whether the model loaded during the run or before it.
function servedBy(events, finished) {
  const ready = events.find(e => e.event === "model_load" && e.action === "ready" && e.model_id === "kokoro");
  expect(ready, "a Kokoro model_load ready").toBeTruthy();
  expect(COMPACT_OUTCOMES).toContain(ready.compact);
  expect(finished.compact).toBe(ready.compact);
  test.info().annotations.push({ type: "compact", description: ready.compact });
}

test("@e2e @voice website: typed script plays, exports the spoken words, basic by default and every control when opted in", async ({ page }) => {
  test.setTimeout(600_000);
  const reports = await sink(page);
  await voicePage(page);
  // Basic, by default: type a script, play it, save it.
  await page.locator("#v-editBtn").click();
  await page.locator("#v-editor").fill(SCRIPT);
  await page.locator("#v-editBtn").click();
  await page.locator("#v-playBtn").click();
  await playing(page);
  await expect.poll(() => reports.events.some(e => e.event === "ttfv" && e.tool === "voice"), { timeout: 30_000 }).toBe(true);
  const bytes = await download(page, page.locator("#v-wavBtn"), /\.wav$/);
  const seconds = wav(bytes);
  expect(seconds).toBeGreaterThan(3);
  await expect.poll(() => reports.events.some(e => e.event === "run_finished" && e.tool === "voice"), { timeout: 60_000 }).toBe(true);
  await expect.poll(() => reports.events.some(e => e.event === "export" && e.tool === "voice")).toBe(true);
  await settle(reports, "voice");
  const basic = reports.events.slice();
  basicOnly(basic, "web");
  expect(basic.some(e => e.event === "tool_opened" && e.tool === "voice")).toBe(true);
  runsPaired(basic, "voice");
  const ttfv = firstValue(basic, "voice", "first_audio", "text");
  expect(basic.some(e => e.event === "playback" && e.action === "started")).toBe(true);
  const finished = basic.find(e => e.event === "run_finished" && e.tool === "voice");
  expect(finished.audio_s).toBe(Math.round(seconds));
  expect(ttfv.run).toBe(finished.run);
  servedBy(basic, finished);
  noLeaks(reports.bodies);
  // The saved file says the script, checked by local transcription.
  const words = await heard(page, bytes);
  expect(words).toMatch(/lantern/);
  expect(words).toMatch(/ferry|noon/);

  // Detailed, after opt-in: every Text to Speech control a website visitor can reach.
  await optIn(page);
  const before = reports.events.length;
  await voicePage(page);
  const wave = page.locator("#v-wave");
  const editor = page.locator("#v-editor");
  await page.locator("#v-editBtn").click();                       // voice.edit
  await editor.fill([SCRIPT, "The gulls circled twice before landing on the pier.", "A bell rang from the old chapel by the water.",
    "Children ran along the sea wall with paper kites.", "By evening the market stalls were folded and quiet."].join(" "));
  await editor.blur();                                            // voice.text_edit
  await page.locator("#v-editBtn").click();                       // voice.edit_done
  await page.locator("#v-examples").click();                      // voice.samples
  await page.locator('[data-sample="draft"]').click();            // voice.sample
  await page.getByRole("button", { name: "Undo sample", exact: true }).click(); // voice.sample_undo
  await expect(page.locator("#v-reader")).toContainText("Pennington");
  await page.locator("details.voices summary").click();           // voice.voices
  await page.getByRole("button", { name: "Hear Nova" }).click();  // voice.audition
  await page.getByRole("radio", { name: /^Nova,/, includeHidden: true }).click(); // voice.voice
  const options = page.locator("#v-options");
  if (await options.isVisible()) {
    await options.click();                                        // voice.options
    if (await page.locator("#v-model").isVisible()) await page.locator("#v-model").selectOption("small"); // voice.model
  }
  await page.locator("#v-playBtn").click();                       // voice.generate
  await expect(page.locator("#v-cancel")).toBeVisible();
  await page.locator("#v-cancel").click();                        // voice.cancel
  await expect(page.locator("#v-cancel")).toBeHidden();
  await page.locator("#v-playBtn").click();                       // voice.generate again
  await playing(page);
  await page.locator("#v-playBtn").click();                       // voice.pause
  await page.locator("#v-playBtn").click();                       // voice.play
  // Seeking needs the finished take.
  await expect(page.locator("#v-cancel")).toBeHidden({ timeout: 180_000 });
  await page.locator("#v-speed").click();                         // voice.speed
  await wave.tap({ position: { x: 40, y: 15 } });                 // voice.seek
  const box = await wave.boundingBox();
  await page.mouse.move(box.x + box.width * 0.2, box.y + 15);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.5, box.y + 15, { steps: 6 });
  await page.mouse.up();                                          // voice.scrub_drag
  await wave.press("ArrowRight");                                 // voice.seek_key
  await page.locator("#v-reader .sent").nth(1).press("Enter");    // voice.sentence_jump
  await page.locator("#v-copyBtn").click();                       // voice.copy
  await download(page, page.locator("#v-wavBtn"), /\.wav$/);      // voice.save
  await wave.press("End");
  await page.locator("#v-playBtn").click();                       // voice.replay
  const web = ["voice.samples", "voice.sample", "voice.sample_undo", "voice.voices", "voice.audition", "voice.voice",
    "voice.edit", "voice.text_edit", "voice.edit_done", "voice.generate", "voice.cancel", "voice.pause", "voice.play",
    "voice.speed", "voice.seek", "voice.scrub_drag", "voice.seek_key", "voice.sentence_jump", "voice.copy", "voice.save", "voice.replay"];
  await pressed(reports.events, web, "voice");
  await settle(reports, "voice");
  const detailed = reports.events.slice(before);
  expect(detailed.every(e => !e.basic)).toBe(true);
  for (const e of detailed) expect(validEvent(structuredClone(e)), JSON.stringify(e)).toBe(true);
  // Detailed reports keep their own run pairing and first value.
  runsPaired(detailed, "voice", ["ready", "cancelled"]);
  firstValue(detailed, "voice", "first_audio");
  noLeaks(reports.bodies);
  await test.info().attach("voice-controls.json", { body: JSON.stringify(controls(detailed, "voice")), contentType: "application/json" });
});

test("@e2e @voice card: prefilled script plays and saves through the host, basic by default; Card diagnostics stops reports", async ({ page, request }) => {
  test.setTimeout(300_000);
  const { frame, reports, worker } = await card(page, request, "read_aloud", { text: SCRIPT, voice: "af_nova" });
  await expect(frame.locator("#v-reader")).toHaveText(SCRIPT);
  await frame.locator("#v-playBtn").click();
  await expect.poll(() => reports.events.some(e => e.event === "playback" && e.action === "started"), { timeout: 180_000 }).toBe(true);
  await expect.poll(() => reports.events.some(e => e.event === "ttfv"), { timeout: 30_000 }).toBe(true);
  await frame.locator("#v-wavBtn").click();
  const file = await hostSave(page, frame);
  expect(wav(Buffer.from(file.blob, "base64"))).toBeGreaterThan(3);
  await expect.poll(() => reports.events.some(e => e.event === "run_finished" && e.tool === "voice"), { timeout: 60_000 }).toBe(true);
  await expect.poll(() => reports.events.some(e => e.event === "export" && e.action === "host_confirmed")).toBe(true);
  runsPaired(reports.events, "voice");
  firstValue(reports.events, "voice", "first_audio", "prefill");
  // The frame relays its ready note, so the card says which file served Kokoro.
  servedBy(reports.events, reports.events.find(e => e.event === "run_finished" && e.tool === "voice"));
  await cardChecks(reports, worker, "voice");
  // Off switch: a second play sends nothing more.
  await cardOff(frame);
  const count = reports.bodies.length;
  await frame.locator("#v-playBtn").click();
  await frame.locator("#v-playBtn").click();
  await page.waitForTimeout(1500);
  expect(reports.bodies).toHaveLength(count);
});

test("@e2e @voice card: after opting in, Send to chat, Copy and Save report their controls", async ({ page, request }) => {
  test.setTimeout(300_000);
  const worker = PROD ? null : await memoryWorker();
  const frame = await host(page, request);
  const reports = await sink(page, worker);
  await frame.locator("#toolSwitch").click();
  await frame.getByRole("button", { name: "Open ToolDrawer home library" }).click();
  await frame.getByText("Device & privacy").click();
  await frame.getByRole("checkbox", { name: /Share tool use/ }).check();
  const args = { text: SCRIPT, voice: "af_nova" };
  const result = PROD ? await rpc(request, "tools/call", { name: "read_aloud", arguments: args }, AUDIT) : await worker.call("read_aloud", args);
  await deliver(page, result);
  await expect(frame.locator("#v-reader")).toHaveText(SCRIPT);
  await frame.locator("#v-playBtn").click();                       // voice.generate
  await expect.poll(() => reports.events.some(e => e.event === "playback" && e.action === "started"), { timeout: 180_000 }).toBe(true);
  await expect(frame.locator("#v-cancel")).toBeHidden({ timeout: 180_000 });
  await frame.locator("#v-wavBtn").click();                        // voice.save
  const file = await hostSave(page, frame);
  expect(wav(Buffer.from(file.blob, "base64"))).toBeGreaterThan(3);
  await frame.locator("#v-reader").click();
  await frame.locator("#v-sendBtn").click();                       // voice.send
  await expect.poll(() => page.evaluate(() => window.sent.length)).toBe(1);
  expect(JSON.stringify(await page.evaluate(() => window.sent[0]))).toContain("Pennington");
  await frame.locator("#v-copyBtn").click();                       // voice.copy
  await pressed(reports.events, ["voice.generate", "voice.send", "voice.copy", "voice.save"], "voice");
  await settle(reports, "voice");
  const events = reports.events;
  expect(events.every(e => !e.basic && e.surface === "panel")).toBe(true);
  for (const e of events) expect(validEvent(structuredClone(e)), JSON.stringify(e)).toBe(true);
  expect(events.find(e => e.action === "voice.send")).toMatchObject({ voice_id: "af_nova", chars: SCRIPT.length });
  firstValue(events, "voice", "first_audio", "prefill");
  noLeaks(reports.bodies);
});

// ---------- Audiobook ----------

test("@e2e @audiobook website: pasted chapters narrate, play and export, with run, ttfv and player controls", async ({ page }) => {
  test.setTimeout(400_000);
  const reports = await sink(page);
  await page.goto("/audiobook");
  const panel = page.locator('main[data-panel="audiobook"]');
  const click = name => panel.getByRole("button", { name, exact: true }).first().click();
  const ready = () => expect(panel.locator("progress")).toBeHidden({ timeout: 240_000 });
  // Basic: paste, set up chapters, narrate, save.
  await panel.locator("textarea").first().fill(BOOK);
  await click("Set up chapters");
  await ready();
  await click("Make audiobook");
  const decks = panel.getByRole("group", { name: /^Chapter \d$/ });
  await expect(decks).toHaveCount(2);
  const early = await playFirstChapter(panel, reports, "audiobook");
  expect(early, "narration starts before chapter 1 is rendered").toBe(true);
  await ready();
  const full = await download(page, panel.getByRole("button", { name: "Save full audiobook" }), /audiobook\.wav$/);
  const seconds = wav(full);
  expect(seconds).toBeGreaterThan(4);
  await expect.poll(() => reports.events.some(e => e.event === "export" && e.tool === "audiobook")).toBe(true);
  await settle(reports, "audiobook");
  await narrationHeard(reports, "audiobook", "paste", early);
  const basic = reports.events.slice();
  basicOnly(basic, "web");
  runsPaired(basic, "audiobook");
  noLeaks(reports.bodies);
  const words = await heard(page, full);
  expect(words).toMatch(/lighthouse/);
  expect(words).toMatch(/harbor|harbour/);

  // Detailed: paste edit, chapter setup, narrator and the shared chapter player.
  await optIn(page);
  const before = reports.events.length;
  await page.goto("/audiobook");
  const paste = panel.locator("textarea").first();
  await paste.focus();
  await paste.fill(BOOK);
  await paste.blur();                                         // studio.paste_edit
  await click("Set up chapters");                             // studio.paste_continue
  await ready();
  await panel.getByRole("combobox", { name: "Narrator" }).selectOption("af_nova"); // studio.narrator
  const book = panel.getByRole("textbox", { name: "Book text" });
  await book.focus();
  await book.fill(BOOK + " The end.");
  await book.blur();                                          // studio.book_edit
  await click("Make audiobook");
  await ready();
  const deck = decks.first();
  await deck.getByRole("button", { name: "Play" }).click();   // player.play
  await deck.getByRole("button", { name: "Pause" }).click();  // player.pause
  await deck.getByRole("button", { name: "1×" }).click();     // player.speed
  await deck.locator(".scrub").press("ArrowRight");           // player.seek_key
  const scrub = await deck.locator(".scrub").boundingBox();
  await page.mouse.move(scrub.x + 4, scrub.y + scrub.height / 2);
  await page.mouse.down();
  await page.mouse.move(scrub.x + scrub.width * 0.6, scrub.y + scrub.height / 2, { steps: 5 });
  await page.mouse.up();                                      // player.scrub_drag
  await deck.locator(".scrub").click({ position: { x: scrub.width * 0.3, y: scrub.height / 2 } }); // player.seek
  await download(page, panel.getByRole("button", { name: "Save WAV" }).first(), /chapter-1\.wav$/);
  await pressed(reports.events, ["studio.paste_edit", "studio.paste_continue",
    "player.play", "player.pause", "player.speed", "player.seek_key", "player.scrub_drag", "player.seek"]);
  const detailed = reports.events.slice(before);
  for (const e of detailed) expect(validEvent(structuredClone(e)), JSON.stringify(e)).toBe(true);
  expect(detailed.filter(e => e.event === "control" && e.action.startsWith("player.")).every(e => e.tool === "audiobook")).toBe(true);
  noLeaks(reports.bodies);
  // Narrator and text edits (added after release c36c669).
  await pressed(reports.events, ["studio.narrator", "studio.book_edit"], "audiobook");
  expect(detailed.find(e => e.action === "studio.narrator")).toMatchObject({ voice_id: "af_nova" });
  expect(detailed.find(e => e.action === "studio.book_edit")).toMatchObject({ chars: BOOK.length + 9, chars_added: 9, chars_removed: 0 });
});

// ---------- Clean Audio ----------

test("@e2e @clean-audio website: a noisy synthetic recording cleans, compares and exports at full length", async ({ page }) => {
  test.setTimeout(300_000);
  const reports = await sink(page);
  const { seconds: inputSeconds, ...input } = await noisy();
  await page.goto("/clean-audio");
  const studio = page.locator('main[data-panel="clean-audio"]');
  const button = name => studio.getByRole("button", { name, exact: true });
  await studio.locator("input[type=file]").setInputFiles(input);
  await expect(button("Original")).toBeVisible({ timeout: 120_000 });
  const cleaned = await download(page, button("Save clean WAV"), /^clean\.wav$/);
  expect(Math.abs(wav(cleaned) - inputSeconds)).toBeLessThan(0.1);
  await expect.poll(() => reports.events.some(e => e.event === "export" && e.tool === "clean-audio")).toBe(true);
  await settle(reports, "clean-audio");
  const basic = reports.events.slice();
  basicOnly(basic, "web");
  runsPaired(basic, "clean-audio");
  firstValue(basic, "clean-audio", "first_preview", "file");
  expect(basic.some(e => e.event === "model_load" && e.model_id === "denoise" && e.action === "ready")).toBe(true);
  noLeaks(reports.bodies);

  // Detailed: every Clean Audio press sends audio_control for the same run.
  await optIn(page);
  const before = reports.events.length;
  await page.goto("/clean-audio");
  const chooser = page.waitForEvent("filechooser");
  await studio.locator(".pick").click();                       // pick_file
  await (await chooser).setFiles(input);
  await expect(button("Original")).toBeVisible({ timeout: 120_000 });
  await button("Play").click();                                // play
  await button("Original").click();                            // compare_original
  await button("Pause").click();                               // pause
  await studio.locator(".scrub").press("ArrowRight");          // seek
  await button("Cleaned").click();                             // compare_clean
  await studio.locator("summary", { hasText: "More options" }).click(); // more_opened
  await button("Shorten pauses").click();                      // shorten
  await studio.getByRole("button", { name: /^Undo/ }).click();  // undo_shorten
  await download(page, button("Save clean WAV"), /\.wav$/);     // save_clean
  await button("Original").click();
  const original = await download(page, button("Save original WAV"), /\.wav$/); // save_original
  expect(Math.abs(wav(original) - inputSeconds)).toBeLessThan(0.1);
  await button("Cleaned").click();
  const scrub = studio.locator(".scrub");
  await scrub.press("End");
  for (let i = 0; i < 40; i++) await scrub.press("ArrowLeft");   // about half a second before the end
  await button("Play").click();                                // end, once the last moment plays
  await expect.poll(() => reports.events.some(e => e.event === "audio_control" && e.action === "end"), { timeout: 20_000 }).toBe(true);
  await button("Start over").click();                          // start_over
  // A second file, handed to Speech to Text as the cleaned version.
  await studio.locator("input[type=file]").setInputFiles(input);
  await expect(button("Original")).toBeVisible({ timeout: 120_000 });
  await studio.locator("summary", { hasText: "More options" }).click();
  await button("Transcribe").click();                          // transcribe_clean
  await expect(page.locator("#tx-output")).toContainText(/country/i, { timeout: 180_000 });
  const actions = () => reports.events.slice(before).filter(e => e.event === "audio_control").map(e => e.action);
  const expected = ["pick_file", "play", "compare_original", "pause", "seek", "compare_clean", "more_opened", "shorten",
    "compare_shortened", "undo_shorten", "save_clean", "save_original", "end", "start_over", "transcribe_clean"];
  await expect.poll(() => expected.filter(a => !actions().includes(a)), { message: "Clean Audio actions not reported" }).toEqual([]);
  const detailed = reports.events.slice(before);
  for (const e of detailed) expect(validEvent(structuredClone(e)), JSON.stringify(e)).toBe(true);
  // Each press belongs to the run of the file on screen.
  const starts = detailed.filter(e => e.event === "run_started" && e.tool === "clean-audio").map(e => e.run);
  for (const e of detailed.filter(e => e.event === "audio_control" && !["pick_file", "start_over"].includes(e.action)))
    expect(starts, e.action).toContain(e.run);
  noLeaks(reports.bodies);
  await test.info().attach("clean-actions.json", { body: JSON.stringify(actions()), contentType: "application/json" });
});

// ---------- audio workflows: Bleep, Edit Audio, Find Sound ----------

const words = panel => panel.locator(".wf-words button");
async function scrubAll(page, panel, label) {
  const strip = panel.getByRole("group", { name: label + " controls" });
  await strip.getByRole("button", { name: "Play" }).click();    // player.play
  await strip.getByRole("button", { name: "Pause" }).click();   // player.pause
  await strip.locator(".scrub").press("ArrowRight");            // player.seek_key
  const box = await strip.locator(".scrub").boundingBox();
  await page.mouse.move(box.x + 4, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height / 2, { steps: 5 });
  await page.mouse.up();                                       // player.scrub_drag
  await strip.locator(".scrub").click({ position: { x: box.width * 0.2, y: box.height / 2 } }); // player.seek
}
const PLAYER = ["player.play", "player.pause", "player.seek_key", "player.scrub_drag", "player.seek"];

async function workflowBasic(page, reports, id) {
  await page.goto("/" + id);
  const panel = page.locator(`main[data-panel="${id}"]`);
  await panel.getByRole("button", { name: "Try a sample", exact: true }).click();
  await expect(panel.locator("progress")).toBeHidden({ timeout: 240_000 });
  await expect(panel.locator(".readout")).toHaveText("");
  return panel;
}

for (const id of ["bleep", "edit-audio"]) test(`@e2e @${id} website: words are marked, previewed and saved; every studio control reports`, async ({ page }) => {
  test.setTimeout(400_000);
  const reports = await sink(page);
  const bleep = id === "bleep";
  let panel = await workflowBasic(page, reports, id);
  // Basic: mark one word, preview, save. The saved file keeps the length for a bleep and is shorter for a cut.
  await expect(words(panel).first()).toBeVisible();
  const total = await words(panel).count();
  await words(panel).nth(1).click();
  await panel.getByRole("button", { name: "Preview edit", exact: true }).click();
  const edited = await download(page, panel.getByRole("button", { name: "Save WAV", exact: true }), new RegExp(id + "\\.wav$"));
  const editedSeconds = wav(edited);
  const original = await panel.locator('audio[aria-label="Original recording"]').evaluate(a => a.duration);
  if (bleep) expect(Math.abs(editedSeconds - original)).toBeLessThan(0.05);
  else expect(editedSeconds).toBeLessThan(original - 0.05);
  await expect.poll(() => reports.events.some(e => e.event === "export" && e.tool === id)).toBe(true);
  await settle(reports, id);
  const basic = reports.events.slice();
  basicOnly(basic, "web");
  runsPaired(basic, id);
  firstValue(basic, id, "first_result", "sample");
  noLeaks(reports.bodies);

  // Detailed: a synthetic-named upload and every control the editor has.
  await optIn(page);
  const before = reports.events.length;
  await page.goto("/" + id);
  panel = page.locator(`main[data-panel="${id}"]`);
  // A file that is not audio: a decode error with a fixed code, then Retry
  // opens the picker again for the right file.
  let chooser = page.waitForEvent("filechooser");
  await panel.locator(".pick").click();                            // studio.pick
  await (await chooser).setFiles({ name: NAME + ".wav", mimeType: "audio/wav", buffer: Buffer.from("Marigold Pennington " + NAME) });
  const retry = panel.getByRole("button", { name: "Retry", exact: true });
  await expect(retry).toBeVisible({ timeout: 60_000 });
  chooser = page.waitForEvent("filechooser");
  await retry.click();                                             // studio.retry
  await (await chooser).setFiles(await recording("jfk.wav", "wav"));
  await expect(panel.locator(".wf-words button").first()).toBeVisible({ timeout: 240_000 });
  const failure = reports.events.slice(before).find(e => e.event === "error" && e.tool === id);
  expect(failure, "decode failure reported").toBeTruthy();
  expect(failure).toMatchObject({ err_code: expect.stringMatching(/^[a-z0-9_]+$/), err_name: expect.any(String) });
  expect(reports.events.slice(before).some(e => e.event === "run_finished" && e.tool === id && e.action === "failed")).toBe(true);
  const click = name => panel.getByRole("button", { name, exact: true }).click();
  await scrubAll(page, panel, "Original recording");
  if (bleep) await click("Mark numbers");                          // studio.mark_numbers
  else {
    await click("Suggest fillers");                                // studio.suggest_fillers
    if (await panel.getByRole("button", { name: "Mark repeats" }).isVisible()) await click("Mark repeats");
  }
  await words(panel).first().click();                              // studio.word_toggle
  await click("Reset");                                            // studio.reset_marks
  await panel.locator("summary", { hasText: "Find a word or phrase" }).click(); // studio.find_open
  await panel.getByRole("textbox", { name: "Mark a word or phrase" }).fill("country");
  await click("Mark all");                                         // studio.mark_phrase
  if (bleep) await panel.getByRole("combobox", { name: "Replacement" }).selectOption("mute"); // studio.replacement
  await click("Preview edit");                                     // studio.preview_edit
  await download(page, panel.getByRole("button", { name: "Save WAV", exact: true }), /\.wav$/); // studio.save_wav
  await click("Start over");                                       // studio.start_over
  const ids = ["studio.pick", "studio.retry", "studio.word_toggle", "studio.reset_marks", "studio.find_open", "studio.mark_phrase",
    "studio.preview_edit", "studio.save_wav", "studio.start_over", ...PLAYER,
    ...(bleep ? ["studio.mark_numbers", "studio.replacement"] : ["studio.suggest_fillers"])];
  await pressed(reports.events, ids, id);
  const detailed = reports.events.slice(before);
  for (const e of detailed) expect(validEvent(structuredClone(e)), JSON.stringify(e)).toBe(true);
  expect(detailed.find(e => e.action === "studio.mark_phrase")).toMatchObject({ on: true, count: 2 }); // "country" twice
  noLeaks(reports.bodies, ["country"]);
  expect(total).toBeGreaterThan(3);
});

test("@e2e @find-sound website: sound labels search, pick a second and save the excerpt", async ({ page }) => {
  test.setTimeout(300_000);
  const reports = await sink(page);
  // First try: the sound model download is blocked, as a content blocker would.
  const blocked = url => /storage\.googleapis\.com|tasks-audio/.test(url.href);
  await page.route(blocked, route => route.abort("blockedbyclient"));
  await page.goto("/find-sound");
  let panel = page.locator('main[data-panel="find-sound"]');
  await panel.getByRole("button", { name: "Try a sample", exact: true }).click();
  const retry = panel.getByRole("button", { name: "Retry", exact: true });
  await expect(retry).toBeVisible({ timeout: 120_000 });
  await expect.poll(() => reports.events.some(e => e.event === "error" && e.tool === "find-sound"), { timeout: 30_000 }).toBe(true);
  const failure = reports.events.filter(e => e.event === "error" && e.tool === "find-sound");
  expect(failure[0]).toMatchObject({ err_code: expect.stringMatching(/^[a-z0-9_]+$/), err_name: expect.any(String), basic: true });
  expect(failure[0].action).toMatch(/^model_|^input_|^run$/);
  expect(reports.events.some(e => e.event === "model_load" && e.action === "failed" && e.tool === "find-sound")).toBe(true);
  expect(reports.events.some(e => "err_msg" in e), "basic reports never carry messages").toBe(false);
  // Then the block lifts and Retry finishes the same sample.
  await page.unroute(blocked);
  await retry.click();
  await expect(panel.locator("progress")).toBeHidden({ timeout: 240_000 });
  const list = panel.locator(".wf-list button");
  await expect(list.first()).toBeVisible({ timeout: 120_000 });
  await list.first().click();
  const clip = await download(page, panel.getByRole("button", { name: "Save WAV", exact: true }), /excerpt\.wav$/);
  expect(wav(clip)).toBeGreaterThan(0.5);
  await expect.poll(() => reports.events.some(e => e.event === "export" && e.tool === "find-sound")).toBe(true);
  await settle(reports, "find-sound");
  const basic = reports.events.slice();
  basicOnly(basic, "web");
  runsPaired(basic, "find-sound", ["ready", "step_complete", "failed"]);
  firstValue(basic, "find-sound", "first_result", "sample");
  expect(basic.filter(e => e.event === "model_load" && e.tool === "find-sound").map(e => e.action))
    .toEqual(expect.arrayContaining(["start", "fetch_done", "ready", "first_infer"]));
  noLeaks(reports.bodies, ["speech"]);

  await optIn(page);
  const before = reports.events.length;
  await page.goto("/find-sound");
  panel = page.locator('main[data-panel="find-sound"]');
  const chooser = page.waitForEvent("filechooser");
  await panel.locator(".pick").click();                              // studio.pick
  const { seconds, ...file } = await noisy();
  await (await chooser).setFiles(file);
  await expect(list.first()).toBeVisible({ timeout: 240_000 });
  await scrubAll(page, panel, "Original recording");
  const search = panel.getByRole("textbox", { name: "Search sound labels" });
  await search.fill("speech");
  await search.blur();                                               // studio.clip_search
  await list.first().click();                                        // studio.clip_pick
  const start = panel.getByRole("textbox", { name: "Start seconds" });
  const end = panel.getByRole("textbox", { name: "End seconds" });
  await start.fill("0.5"); await start.blur();                       // studio.clip_start
  await end.fill("2.5"); await end.blur();                           // studio.clip_end
  const excerpt = await download(page, panel.getByRole("button", { name: "Save WAV", exact: true }), /\.wav$/); // studio.save_wav
  expect(wav(excerpt)).toBeCloseTo(2, 1);
  await pressed(reports.events, ["studio.pick", "studio.clip_search", "studio.clip_pick", "studio.clip_start",
    "studio.clip_end", "studio.save_wav", ...PLAYER], "find-sound");
  const detailed = reports.events.slice(before);
  for (const e of detailed) expect(validEvent(structuredClone(e)), JSON.stringify(e)).toBe(true);
  noLeaks(reports.bodies, ["speech"]);
});

// ---------- Listening Queue ----------

test("@e2e @listening-queue website: pasted and sample articles become a narrated queue", async ({ page }) => {
  test.setTimeout(400_000);
  const reports = await sink(page);
  let panel = await workflowBasic(page, reports, "listening-queue");
  const click = name => panel.getByRole("button", { name, exact: true }).first().click();
  const ready = () => expect(panel.locator("progress")).toBeHidden({ timeout: 240_000 });
  await click("Set up chapters");
  await ready();
  await click("Make audiobook");
  // The sample's chapters are one short sentence each, so narration may
  // wait for the whole chapter.
  const early = await playFirstChapter(panel, reports, "listening-queue");
  await ready();
  const full = await download(page, panel.getByRole("button", { name: "Save full audiobook" }), /audiobook\.wav$/);
  expect(wav(full)).toBeGreaterThan(4);
  await expect.poll(() => reports.events.some(e => e.event === "export" && e.tool === "listening-queue")).toBe(true);
  await settle(reports, "listening-queue");
  await narrationHeard(reports, "listening-queue", "sample", early);
  const basic = reports.events.slice();
  basicOnly(basic, "web");
  runsPaired(basic, "listening-queue");
  noLeaks(reports.bodies);

  await optIn(page);
  const before = reports.events.length;
  await page.goto("/listening-queue");
  panel = page.locator('main[data-panel="listening-queue"]');
  const paste = panel.locator("textarea").first();
  await paste.focus();
  await paste.fill(BOOK);
  await paste.blur();                                                // studio.paste_edit
  await click("Continue");                                           // studio.paste_continue
  await ready();
  await click("Start over");                                         // studio.start_over
  await click("Try a sample");                                       // studio.sample
  await ready();
  await panel.getByRole("button", { name: "Move up" }).last().click(); // workflow.move_up
  await panel.getByRole("checkbox").first().uncheck();               // text_tools.section_include
  await panel.getByRole("checkbox").first().check();
  const section = panel.locator("textarea.paper:visible").first();
  await section.focus();
  await section.fill((await section.inputValue()) + " Marigold Pennington added a note.");
  await section.blur();                                              // text_tools.section_edit
  await click("Set up chapters");                                    // text_tools.queue_chapters
  await ready();
  await panel.getByRole("combobox", { name: "Narrator" }).selectOption("bm_george"); // studio.narrator
  // Cancel narration midway, then narrate again.
  await click("Make audiobook");
  await panel.getByRole("button", { name: "Cancel", exact: true }).click(); // studio.cancel
  await ready();
  await click("Make audiobook");
  await ready();
  const deck = panel.getByRole("group", { name: /^Chapter \d$/ }).first();
  await deck.getByRole("button", { name: "Play" }).click();
  await deck.getByRole("button", { name: "1×" }).click();            // player.speed
  await download(page, panel.getByRole("button", { name: "Save WAV" }).first(), /\.wav$/);
  await pressed(reports.events, ["studio.paste_edit", "studio.paste_continue", "studio.start_over", "studio.sample",
    "workflow.move_up", "text_tools.section_include", "text_tools.section_edit", "text_tools.queue_chapters",
    "studio.cancel", "player.play", "player.speed"]);
  await settle(reports, "listening-queue");
  const detailed = reports.events.slice(before);
  expect(detailed.some(e => e.event === "run_finished" && e.tool === "listening-queue" && e.action === "cancelled")).toBe(true);
  await pressed(reports.events, ["studio.narrator"], "listening-queue"); // added after release c36c669
  for (const e of detailed) expect(validEvent(structuredClone(e)), JSON.stringify(e)).toBe(true);
  noLeaks(reports.bodies);
});

// ---------- Takes ----------

test("@e2e @takes website: a video sample gives a range that previews and saves", async ({ page }) => {
  test.setTimeout(300_000);
  const reports = await sink(page);
  let panel = await workflowBasic(page, reports, "takes");
  const txt = await download(page, panel.getByRole("button", { name: "Save timing TXT" }), /take\.txt$/);
  expect(txt.toString()).toMatch(/^Start: [\d.]+ s\nEnd: [\d.]+ s\n$/);
  await expect.poll(() => reports.events.some(e => e.event === "export" && e.tool === "takes")).toBe(true);
  await settle(reports, "takes");
  const basic = reports.events.slice();
  basicOnly(basic, "web");
  runsPaired(basic, "takes");
  firstValue(basic, "takes", "first_result", "sample");
  noLeaks(reports.bodies);

  await optIn(page);
  const before = reports.events.length;
  await page.goto("/takes");
  panel = page.locator('main[data-panel="takes"]');
  const chooser = page.waitForEvent("filechooser");
  await panel.locator(".pick").click();                              // studio.pick
  await (await chooser).setFiles(await recording("story.mp4", "mp4"));
  await expect(panel.getByRole("button", { name: "Preview" })).toBeVisible({ timeout: 240_000 });
  const [start, end] = await panel.locator(".visual-trim input").all();
  await start.fill("0.5"); await start.blur();                       // vision.takes_range
  await end.fill("2"); await end.blur();
  await panel.getByRole("button", { name: "Preview" }).click();      // vision.takes_preview
  const timing = await download(page, panel.getByRole("button", { name: "Save timing TXT" }), /\.txt$/); // vision.takes_save_txt
  expect(timing.toString()).toBe("Start: 0.5 s\nEnd: 2 s\n");
  const video = await download(page, panel.getByRole("button", { name: "Save video" }), /take\.(mp4|webm)$/); // vision.takes_save_video
  expect(video.length).toBeGreaterThan(1000);
  const pick = panel.getByRole("combobox", { name: "Take" });
  if (await pick.isVisible()) await pick.selectOption({ index: 0 }); // vision.takes_pick (only when takes were found)
  await pressed(reports.events, ["studio.pick", "vision.takes_range", "vision.takes_preview", "vision.takes_save_txt",
    "vision.takes_save_video"], "takes");
  const detailed = reports.events.slice(before);
  for (const e of detailed) expect(validEvent(structuredClone(e)), JSON.stringify(e)).toBe(true);
  noLeaks(reports.bodies);
});

// ---------- the same jobs in a chat card ----------

const cards = [
  ["audiobook", "audiobook", { text: BOOK }, "first_audio", "prefill"],
  ["clean_audio", "clean-audio", {}, "first_preview", "sample"],
  ["bleep", "bleep", {}, "first_result", "sample"],
  ["edit_audio", "edit-audio", {}, "first_result", "sample"],
  ["find_sound", "find-sound", {}, "first_result", "sample"],
  ["listening_queue", "listening-queue", {}, "first_audio", "sample"],
  ["takes", "takes", {}, "first_result", "sample"],
];
for (const [name, id, args, stage, kind] of cards) test(`@e2e @${id} card: the job runs and saves through the host with basic diagnostics, then the off switch stops them`, async ({ page, request }) => {
  test.setTimeout(400_000);
  const { frame, reports, worker } = await card(page, request, name, args);
  const panel = frame.getByRole("main");
  await expect(panel).toHaveAttribute("data-panel", id);
  const click = label => panel.getByRole("button", { name: label, exact: true }).first().click();
  const ready = async () => {
    await expect(panel.locator("progress")).toBeHidden({ timeout: 240_000 });
    await expect(panel.locator(".readout")).toHaveText("");
  };
  await click(id === "audiobook" ? "Set up chapters" : "Try a sample");
  await ready();
  let early;
  if (id === "audiobook" || id === "listening-queue") {
    if (id === "listening-queue") { await click("Set up chapters"); await ready(); }
    await click("Make audiobook");
    early = await playFirstChapter(panel, reports, id);
    if (id === "audiobook") expect(early, "narration starts before chapter 1 is rendered").toBe(true);
    await ready();
  }
  if (id === "bleep" || id === "edit-audio") {
    await panel.locator(".wf-words button").nth(1).click();
    await click("Preview edit");
  }
  if (id === "find-sound") await panel.locator(".wf-list button").first().click();
  const save = { "clean-audio": "Save clean WAV", takes: "Save timing TXT" }[id] || "Save WAV";
  await click(save);
  const file = await hostSave(page, frame);
  if (id === "takes") expect(file.text).toMatch(/^Start: [\d.]+ s\nEnd: [\d.]+ s\n$/);
  else expect(wav(Buffer.from(file.blob, "base64"))).toBeGreaterThan(0.5);
  await expect.poll(() => reports.events.some(e => e.event === "export" && e.action === "host_confirmed")).toBe(true);
  await settle(reports, id);
  runsPaired(reports.events, id);
  // A chat-prefilled book starts its run and its first value as prefill.
  if (stage === "first_audio") await narrationHeard(reports, id, kind, early);
  else firstValue(reports.events, id, stage, kind);
  await cardChecks(reports, worker, id);
  // Card diagnostics off: the next run sends nothing.
  await cardOff(frame);
  const count = reports.bodies.length;
  await click("Start over");
  await click("Try a sample");
  await ready();
  await page.waitForTimeout(1500);
  expect(reports.bodies).toHaveLength(count);
});

// ---------- privacy switches ----------

for (const signal of ["globalPrivacyControl", "doNotTrack", "privacy page"]) test(`@e2e @bleep @voice ${signal} keeps the website silent through a full run`, async ({ page }) => {
  test.setTimeout(300_000);
  if (signal === "privacy page") {
    await page.goto("/privacy#usage");
    const box = page.locator("#basic-choice");
    await expect(box).toBeChecked();
    await box.uncheck();
    expect(await page.evaluate(() => localStorage.getItem("td-basic-v1"))).toBe("off");
  } else await page.addInitScript(key => Object.defineProperty(navigator, key, { value: key === "doNotTrack" ? "1" : true }), signal);
  const reports = await sink(page);
  const panel = await workflowBasic(page, reports, "bleep");
  await panel.locator(".wf-words button").nth(1).click();
  await panel.getByRole("button", { name: "Preview edit", exact: true }).click();
  await download(page, panel.getByRole("button", { name: "Save WAV", exact: true }), /\.wav$/);
  await voicePage(page);
  await page.locator("#v-playBtn").click();
  await playing(page);
  await page.waitForTimeout(1500);
  expect(reports.bodies).toEqual([]);
});

for (const signal of ["globalPrivacyControl", "doNotTrack"]) test(`@e2e @bleep card respects ${signal} even with a ticket`, async ({ page, request }) => {
  test.setTimeout(300_000);
  const worker = PROD ? null : await memoryWorker();
  const result = PROD ? await rpc(request, "tools/call", { name: "bleep", arguments: {} }, AUDIT) : await worker.call("bleep", {});
  expect(result._meta?.["tooldrawer/report"]).toBeTruthy();
  // Init scripts run in every frame, including the card.
  await page.addInitScript(key => Object.defineProperty(navigator, key, { value: key === "doNotTrack" ? "1" : true }), signal);
  const frame = await host(page, request);
  const reports = await sink(page, worker);
  await deliver(page, result);
  await expect(frame.getByText("Card diagnostics · off", { exact: true })).toBeVisible({ timeout: 15_000 });
  const panel = frame.getByRole("main");
  await panel.getByRole("button", { name: "Try a sample", exact: true }).click();
  await expect(panel.locator(".wf-words button").first()).toBeVisible({ timeout: 240_000 });
  await page.waitForTimeout(1500);
  expect(reports.bodies).toEqual([]);
});
