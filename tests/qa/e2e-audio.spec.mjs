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
import { validEvent } from "../../src/worker/event-schema.js";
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
});

// Playwright runs this hook even if the collector check above failed.
test.afterEach(async ({}, info) => {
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

const controls = (events, tool) => events.filter(e => e.event === "control" && (!tool || e.tool === tool)).map(e => e.action);
function pressed(events, ids, tool) {
  for (const id of ids) expect(CONTROL_SET.has(id), id + " is in the catalog").toBe(true);
  return expect.poll(() => ids.filter(id => !controls(events, tool).includes(id)), { timeout: 15_000, message: "controls not reported" }).toEqual([]);
}

async function optIn(page) {
  await page.evaluate(() => localStorage.setItem("td-metrics-v1", "on"));
}

// ---------- synthetic input ----------

// A speech sample with generated broadband noise mixed in, as a 16-bit WAV.
// Returns the file and its length in seconds. `lead` adds seconds of noise alone in front.
async function noisy(lead = 0) {
  const src = await readFile("public/examples/jfk.wav");
  let at = 12;
  while (src.toString("ascii", at, at + 4) !== "data") at += 8 + src.readUInt32LE(at + 4);
  const start = at + 8, gap = lead * src.readUInt32LE(28), size = src.readUInt32LE(at + 4) + gap;
  const out = Buffer.concat([src.subarray(0, start), Buffer.alloc(gap), src.subarray(start)]);
  out.writeUInt32LE(size, at + 4);
  let seed = 7;
  for (let i = start; i + 1 < start + size; i += 2) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    const n = ((seed / 0x7fffffff) - 0.5) * 2400;
    out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(out.readInt16LE(i) + n))), i);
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

// The recognizer answers nothing when a clip opens with a few seconds of room noise.
test("@transcribe speech after a few seconds of room noise is heard", async ({ page }) => {
  const { buffer } = await noisy(3);
  const words = await heard(page, buffer);
  expect(words).toContain("ask not what your country can do for you");
});

// Taking the music out of a recording can leave faint tones before the voice, and a click at
// each edge that hides where the voice starts. jfk.wav is 16 kHz mono.
test("@transcribe speech behind faint leftover music is heard", async ({ page }) => {
  const src = await readFile("public/examples/jfk.wav"), lead = 3 * 16000;
  const start = src.indexOf("data") + 8, size = src.readUInt32LE(start - 4), count = lead + size / 2;
  const out = Buffer.concat([src.subarray(0, start), Buffer.alloc(count * 2)]);
  out.writeUInt32LE(count * 2, start - 4);
  for (let i = 0; i < count; i++) {
    const w = 2 * Math.PI * i / 16000, click = i < 960 || i >= count - 160 ? 0.02 : 0;
    const music = 0.0002 * (0.6 + 0.4 * Math.sin(2 * w)) * (Math.sin(220 * w) + Math.sin(277 * w) + Math.sin(330 * w) + Math.sin(440 * w));
    out.writeInt16LE(Math.round(32767 * (click || music)) + (click || i < lead ? 0 : src.readInt16LE(start + 2 * (i - lead))), start + 2 * i);
  }
  expect(await heard(page, out)).toContain("ask not what your country can do for you");
});

// Taking the music out of a recording can leave a faint sound before the voice, and a click at
// each edge that hides where the voice starts. The recognizer must answer nothing to the whole
// clip, or this test proves nothing. For most mixes that turns on a single rounding step. This one
// stayed empty with other noise, other rounding and a start a few samples later. Measure again
// before changing a number. jfk.wav is 16 kHz mono.
test("@transcribe quieter speech behind noisy music residue is heard", async ({ page }) => {
  const src = await readFile("public/examples/jfk.wav"), lead = 2 * 16000;
  const start = src.indexOf("data") + 8, count = lead + src.readUInt32LE(start - 4) / 2;
  const out = Buffer.concat([src.subarray(0, start), Buffer.alloc(count * 2)]);
  out.writeUInt32LE(out.length - 8, 4);
  out.writeUInt32LE(count * 2, start - 4);
  let seed = 7;
  for (let i = 0; i < count; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    const w = 2 * Math.PI * i / 16000, click = i < 960 || i >= count - 160;
    const tones = (0.6 + 0.4 * Math.sin(2 * w)) * (Math.sin(220 * w) + Math.sin(277 * w) + Math.sin(330 * w) + Math.sin(440 * w));
    const music = 0.00042 * tones + 0.000714 * (seed / 0x3fffffff - 1);
    const voice = click || i < lead ? 0 : src.readInt16LE(start + 2 * (i - lead)) / 2;
    out.writeInt16LE(Math.round(32767 * (click ? 0.02 : music) + voice), start + 2 * i);
  }
  expect(await heard(page, out)).toContain("ask not what your country can do for you");
});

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
  await expect(frame.getByText("Card diagnostics: on", { exact: true })).toBeVisible({ timeout: 15_000 });
  return { frame, reports, worker, result };
}
// Turn the card's basic diagnostics off with its own switch.
async function cardOff(frame) {
  await frame.getByText("Card diagnostics: on", { exact: true }).click();
  await frame.getByRole("button", { name: "Turn off diagnostics" }).click();
  await expect(frame.getByText("Card diagnostics: off", { exact: true })).toBeVisible();
}
async function hostSave(page, frame) {
  await frame.getByRole("dialog", { name: "Save file" }).getByRole("button", { name: "Save", exact: true }).click();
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

test("@e2e @voice website: typed script plays, exports the spoken words, basic by default and every control when opted in", { tag: "@required" }, async ({ page }) => {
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
  await expect.poll(() => page.locator("details.voices").evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0); // it closes over 180ms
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

test("@e2e @voice card: prefilled script plays and saves through the host, basic by default; Card diagnostics stops reports", { tag: "@embedded" }, async ({ page, request }) => {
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

test("@e2e @voice card: after opting in, Send to chat, Copy and Save report their controls", { tag: "@embedded" }, async ({ page, request }) => {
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
  const cleaned = await download(page, button("Save clean WAV"), /-clean\.wav$/);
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
  await button("Choose a recording").click();                  // pick_file
  await (await chooser).setFiles(input);
  await expect(button("Original")).toBeVisible({ timeout: 120_000 });
  await button("Play").click();                                // play
  await button("Original").click();                            // compare_original
  await button("Pause").click();                               // pause
  await studio.locator(".scrub").press("ArrowRight");          // seek
  await button("Cleaned").click();                             // compare_clean
  await button("Shorten pauses").click();                      // shorten
  await studio.getByRole("button", { name: "Restore pauses", exact: true }).click();  // undo_shorten
  await download(page, button("Save clean WAV"), /\.wav$/);     // save_clean
  const scrub = studio.locator(".scrub");
  await scrub.press("End");
  await scrub.press("ArrowLeft");                              // a few seconds before the end
  await button("Play").click();                                // end, once the last moment plays
  await expect.poll(() => reports.events.some(e => e.event === "audio_control" && e.action === "end"), { timeout: 20_000 }).toBe(true);
  await button("Start over").click();                          // start_over
  // A second file, handed to Speech to Text as the cleaned version.
  await studio.locator("input[type=file]").setInputFiles(input);
  await expect(button("Original")).toBeVisible({ timeout: 120_000 });
  await button("Transcribe").click();                          // transcribe_clean
  await expect(page.locator("#tx-output")).toContainText(/country/i, { timeout: 180_000 });
  const actions = () => reports.events.slice(before).filter(e => e.event === "audio_control").map(e => e.action);
  const expected = ["pick_file", "play", "compare_original", "pause", "seek", "compare_clean", "shorten",
    "compare_shortened", "undo_shorten", "save_clean", "end", "start_over", "transcribe_clean"];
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

// ---------- the same job in a chat card ----------

test("@e2e @clean-audio card: the job runs and saves through the host with basic diagnostics, then the off switch stops them", { tag: "@embedded" }, async ({ page, request }) => {
  test.setTimeout(400_000);
  const { frame, reports, worker } = await card(page, request, "clean_audio");
  const id = "clean-audio";
  const panel = frame.getByRole("main");
  await expect(panel).toHaveAttribute("data-panel", id);
  const click = label => panel.getByRole("button", { name: label, exact: true }).first().click();
  const ready = async () => {
    await expect(panel.locator("progress")).toBeHidden({ timeout: 240_000 });
    await expect(panel.locator(".readout")).toHaveText("");
  };
  await click("Try a sample");
  await ready();
  await click("Save clean WAV");
  const file = await hostSave(page, frame);
  expect(wav(Buffer.from(file.blob, "base64"))).toBeGreaterThan(0.5);
  await expect.poll(() => reports.events.some(e => e.event === "export" && e.action === "host_confirmed")).toBe(true);
  await settle(reports, id);
  runsPaired(reports.events, id);
  firstValue(reports.events, id, "first_preview", "sample");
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

for (const signal of ["globalPrivacyControl", "doNotTrack", "privacy page"]) test(`@e2e @voice ${signal} keeps the website silent through a full run`, async ({ page }) => {
  test.setTimeout(300_000);
  if (signal === "privacy page") {
    await page.goto("/support#usage");
    const box = page.locator("#basic-choice");
    await expect(box).toBeChecked();
    await box.uncheck();
    expect(await page.evaluate(() => localStorage.getItem("td-basic-v1"))).toBe("off");
  } else await page.addInitScript(key => Object.defineProperty(navigator, key, { value: key === "doNotTrack" ? "1" : true }), signal);
  const reports = await sink(page);
  await voicePage(page);
  await page.locator("#v-playBtn").click();
  await playing(page);
  await page.waitForTimeout(1500);
  expect(reports.bodies).toEqual([]);
});

for (const signal of ["card switch", "globalPrivacyControl", "doNotTrack"]) test(`@e2e @transcribe card stays silent with ${signal} through a sample and a save, even with a ticket`, { tag: "@embedded" }, async ({ page, request }) => {
  test.setTimeout(300_000);
  // Init scripts run in every frame, including the card.
  if (signal !== "card switch")
    await page.addInitScript(key => Object.defineProperty(navigator, key, { value: key === "doNotTrack" ? "1" : true }), signal);
  const worker = PROD ? null : await memoryWorker();
  const result = PROD ? await rpc(request, "tools/call", { name: "transcribe_audio", arguments: {} }, AUDIT) : await worker.call("transcribe_audio", {});
  expect(result._meta?.["tooldrawer/report"]).toBeTruthy();
  const frame = await host(page, request);
  const reports = await sink(page, worker);
  await deliver(page, result);
  if (signal === "card switch") {
    await cardOff(frame);
    await page.waitForTimeout(1500);
  } else await expect(frame.getByText("Card diagnostics: off", { exact: true })).toBeVisible({ timeout: 15_000 });
  const before = signal === "card switch" ? reports.bodies.length : 0;
  await frame.locator("#tx-sampleBtn").click();
  await expect(frame.locator("#tx-output")).toContainText(/your country/i, { timeout: 240_000 });
  await frame.locator("#tx-txtBtn").click();
  expect((await hostSave(page, frame)).text).toMatch(/your country/i);
  await page.waitForTimeout(1500);
  expect(reports.bodies).toHaveLength(before);
});
