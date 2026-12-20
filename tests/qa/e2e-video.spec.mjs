// End-to-end checks for the video and timed-text tools: YouTube Transcript,
// Caption, Clip, Clip Proof, Speaker Turns, Translate Subtitles and Attention
// Heatmap. Each tool runs as a chat card in a simulated MCP host and as its
// website page, with synthetic input. Every control in the telemetry catalog
// for the tool is pressed, the result is checked, and the reports the page
// sends are read locally: basic by default, detailed after opt-in, nothing
// after the off switch or a browser privacy signal. Nothing leaves the machine
// except public model downloads.
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { test, expect, rpc, localMedia, wav } from "./fixture.mjs";
import { intercepted } from "./capture-metrics.mjs";
import { validEvent } from "../../src/worker/observability.js";
import { BASIC_FIELD_SET, basicEvent } from "../../src/telemetry/basic.js";
import { CONTROL_SET } from "../../src/telemetry/controls/index.js";

const TAG = "@e2e @video @telemetry";
const VIDEO_ID = "Qx7pL2mN9vA", OTHER_ID = "Zr4kT8wQ1bC";
const LINK = "https://www.youtube.com/watch?v=" + VIDEO_ID;
const CUES = Array.from({ length: 64 }, (_, i) => ({
  ms: i * 7000 + 1250,
  text: i === 41 ? "The quartz lantern glowed over the harbor." : "Line " + i + " about the marmalade orchard.",
}));
// Typed and pasted text that must never appear in a report.
const PRIVATE = ["quartz", "lantern", "marmalade", "orchard", "zephyrine", "periwinkle", VIDEO_ID.toLowerCase(), OTHER_ID.toLowerCase(), "youtu.be", "youtube.com", "e2e-private"];

// ---------------------------------------------------------------------------
// Report capture. Every POST to /api/events or /api/panel-events is answered
// locally, recorded with its ticket, and checked against the collector schema.

// Every capture in a test is attached to its report, for review.
const captures = [];
test.afterEach(async ({}, info) => {
  for (const [i, c] of captures.entries())
    await info.attach("events-" + (i + 1) + ".json", { body: JSON.stringify(c.sent, null, 1), contentType: "application/json" });
  captures.length = 0;
});

function reports(page, { worker } = {}) {
  const sent = [], bodies = [], accepted = [];
  const handler = async route => {
    const req = route.request();
    if (req.method() !== "POST") return route.fulfill({ status: 204, headers: cors });
    intercepted.add(req);
    expect(req.headers().cookie).toBeUndefined();
    expect(req.headers().referer).toBeUndefined();
    const raw = req.postData() || "";
    bodies.push(raw);
    const body = JSON.parse(raw);
    const events = body.events ?? body;
    const ticket = body.ticket;
    for (const e of events) sent.push({ ...e, _ticket: !!ticket, _path: new URL(req.url()).pathname });
    // Replay ticketed card batches through the real collector in memory.
    if (worker && ticket) {
      const res = await worker.post("/api/panel-events", body, { "content-type": "text/plain", origin: "null" });
      accepted.push({ status: res.status, accepted: Number(res.headers.get("x-accepted-events")), sent: events.length });
    }
    return route.fulfill({ status: 202, headers: cors });
  };
  const ready = page.route(/\/api\/(panel-)?events$/, handler);
  const events = () => sent.map(({ _ticket, _path, ...e }) => e);
  const capture = { ready, sent, bodies, accepted, events };
  captures.push(capture);
  return capture;
}
const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST",
  "access-control-allow-headers": "content-type",
};

// Schema, basic contract and leak checks shared by every flow.
function checkEvents(events, { surface, basic, extraPrivate = [] }) {
  expect(events.length, "some events were sent").toBeGreaterThan(0);
  for (const e of events) {
    expect(validEvent(structuredClone(e)), JSON.stringify(e)).toBe(true);
    expect(e.surface).toBe(surface);
    if (basic) {
      expect(e.basic, JSON.stringify(e)).toBe(true);
      expect(basicEvent(e.event, e.action), e.event + "/" + e.action).toBe(true);
      for (const k of Object.keys(e)) expect(BASIC_FIELD_SET.has(k), e.event + "." + k).toBe(true);
    } else expect(e.basic, e.event + "/" + e.action + " seq " + e.seq + " view " + e.view_id).toBeUndefined();
    if (e.event === "control") expect(CONTROL_SET.has(e.action), e.action).toBe(true);
  }
  noLeaks(JSON.stringify(events), extraPrivate);
}
function noLeaks(text, extra = []) {
  const lower = text.toLowerCase();
  for (const word of [...PRIVATE, ...extra]) expect(lower.includes(String(word).toLowerCase()), "leaked " + word).toBe(false);
  expect(lower.match(/https?:|blob:|data:|\.mp4|\.mp3|\.wav|\.srt|\.vtt|\.png/)?.[0], "leaked a link or file name").toBeUndefined();
}
// Words of six or more letters from a result, minus the few that are also
// fixed report labels.
function contentWords(text) {
  const labels = new Set(["captions", "started", "finished", "export", "result", "sample", "browser", "chrome", "requested", "linked", "speaker", "subtitles", "attention", "studio", "player", "control", "workflow"]);
  return [...new Set((text.toLowerCase().match(/[a-z]{6,}/g) || []).filter(w => !labels.has(w)))];
}

// Wait until no report has arrived for a second, so a batch already in flight
// is counted with the phase that sent it.
async function settle(capture, page) {
  let last = -1;
  while (last !== capture.sent.length) {
    last = capture.sent.length;
    await page.waitForTimeout(1000);
  }
}
const named = (events, event, action) => events.filter(e => e.event === event && (action === undefined || e.action === action));
const controls = (events, tool) => new Set(events.filter(e => e.event === "control" && (!tool || e.tool === tool)).map(e => e.action));

// Each run_started has one run_finished with the same run ID.
function paired(events, tool) {
  const starts = named(events, "run_started").filter(e => e.tool === tool);
  const ends = named(events, "run_finished").filter(e => e.tool === tool);
  expect(starts.length, tool + " runs started").toBeGreaterThan(0);
  for (const s of starts) expect(ends.filter(e => e.run === s.run), "one finish for " + s.action).toHaveLength(1);
  for (const e of ends) expect(starts.some(s => s.run === e.run), "finish without start").toBe(true);
  return { starts, ends };
}
function firstValueOf(events, tool, stage, input) {
  const ttfv = named(events, "ttfv").filter(e => e.tool === tool);
  expect(ttfv.length, tool + " ttfv").toBeGreaterThan(0);
  const first = ttfv[0];
  expect(first).toMatchObject({ ttfv_stage: stage, action: stage, ...(input ? { input_kind: input } : {}) });
  expect(Number.isInteger(first.ttfv_ms) && first.ttfv_ms >= 0).toBe(true);
  return first;
}

// ---------------------------------------------------------------------------
// Simulated MCP host. The real Worker runs in process with reporting switched
// on and a synthetic session key, so its tool results carry a signed card
// ticket. Rows bound for PostHog stay in memory.

async function memoryWorker() {
  const { default: worker } = await import("../../src/worker/index.js");
  const env = {
    RELEASE_SHA: "e".repeat(40), APP_METRICS: "on", MCP_POSTHOG: "on", MCP_SESSION_KEY: "cd".repeat(32),
    POSTHOG_REGION: "us", POSTHOG_PROJECT_TOKEN: "synthetic", EVENT_LIMIT: { limit: async () => ({ success: true }) },
    PANEL_ORIGINS: "https://tooldrawer-app.web-sandbox.oaiusercontent.com",
  };
  const rows = [];
  async function post(path, body, headers = {}) {
    const jobs = [], previous = globalThis.fetch;
    try {
      globalThis.fetch = async (url, opts) => {
        if (url !== "https://us.i.posthog.com/batch/") throw Error("Unexpected sink " + url);
        for (const event of JSON.parse(opts.body).batch) rows.push(event);
        return new Response();
      };
      const res = await worker.fetch(new Request("https://tooldrawer.app" + path, {
        method: "POST", headers: { "content-type": "application/json", "user-agent": "Claude-User", ...headers },
        body: typeof body === "string" ? body : JSON.stringify(body),
      }), env, { waitUntil: task => jobs.push(task) });
      await Promise.all(jobs);
      return res;
    } finally { globalThis.fetch = previous; }
  }
  return {
    rows, post,
    async call(name, args = {}) {
      const res = await post("/mcp", { jsonrpc: "2.0", id: randomUUID(), method: "tools/call", params: { name, arguments: args } });
      const { result, error } = await res.json();
      expect(error, name).toBeUndefined();
      return result;
    },
  };
}

// Open the real MCP resource in a frame like a chat host (opaque and
// scripts-only on request, which blocks local model execution)
// and deliver one tool result. Returns the frame and the report capture.
async function card(page, request, { name, args = {}, host = "Claude", worker, routes, opaque = false }) {
  const { resources } = await rpc(request, "resources/list");
  const { contents } = await rpc(request, "resources/read", { uri: resources[0].uri });
  const result = await worker.call(name, args);
  expect(result._meta?.["tooldrawer/report"], "signed card ticket").toBeTruthy();
  await page.goto("/health");
  await page.route("**/*", route => localMedia(route, { examples: true }) ?? route.fallback());
  if (routes) await routes(page);
  const capture = reports(page, { worker });
  await capture.ready;
  await page.setContent(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
    <style>body{margin:0}iframe{display:block;width:100%;height:100vh;border:0}</style>
    <iframe ${opaque ? 'sandbox="allow-scripts allow-forms"' : ""}></iframe>`);
  await page.evaluate(({ html, host }) => {
    const frame = document.querySelector("iframe");
    Object.assign(window, { methods: [], saves: [], sent: [], opened: [] });
    window.addEventListener("message", event => {
      if (event.source !== frame.contentWindow || event.data?.jsonrpc !== "2.0") return;
      const { method, params, id } = event.data;
      window.methods.push(method);
      if (method === "ui/download-file") window.saves.push(params.contents[0].resource);
      // A run outcome (labels only) is kept apart from what the person shared.
      if (method === "ui/update-model-context") (params?._meta?.["tooldrawer/run-outcome"] ? (window.outcomes ||= []) : window.sent).push(params);
      if (method === "ui/open-link") window.opened.push(params.url);
      if (id == null) return;
      const result = method === "ui/initialize" ? {
        protocolVersion: params.protocolVersion, hostInfo: { name: host, version: "1" },
        hostCapabilities: { updateModelContext: { structuredContent: {} }, downloadFile: {}, openLinks: {} }, hostContext: {},
      } : {};
      event.source.postMessage({ jsonrpc: "2.0", id, result }, "*");
    });
    frame.srcdoc = html;
  }, { html: contents[0].text, host });
  await page.waitForFunction(() => window.methods.includes("ui/notifications/initialized"), null, { timeout: 10_000 });
  await deliver(page, result);
  const frame = page.frameLocator("iframe");
  const panel = frame.locator('main[data-panel]:not([hidden])');
  return { frame, panel, capture, result };
}
const deliver = (page, params) => page.evaluate(params => document.querySelector("iframe").contentWindow.postMessage({
  jsonrpc: "2.0", method: "ui/notifications/tool-result", params,
}, "*"), params);

// Detailed card reports: Device & privacy in the library, then back to the tool.
async function cardDetailed(frame, toolName) {
  await frame.getByRole("button", { name: "Open ToolDrawer home", exact: true }).click();
  await frame.getByText("Device & privacy").click();
  const box = frame.getByRole("checkbox", { name: /Share tool use/ });
  await box.check();
  await expect(box).toBeChecked();
  await frame.locator("#toolSwitch").click();
  await frame.locator("#drawerSearch").fill(toolName);
  await frame.locator('.dr-item[data-tool="' + toolName + '"]').click();
}

// Each card batch went through the ticketed endpoint and the collector took every event.
function collectorAccepted(capture) {
  expect(capture.accepted.length).toBeGreaterThan(0);
  for (const a of capture.accepted) expect(a).toEqual({ status: 202, accepted: a.sent, sent: a.sent });
}

async function hostFile(page, n = 1) {
  await expect.poll(() => page.evaluate(() => window.saves.length), { timeout: 60_000 }).toBeGreaterThanOrEqual(n);
  const file = await page.evaluate(i => window.saves[i], n - 1);
  return { name: file.uri.split("/").pop(), bytes: file.blob != null ? Buffer.from(file.blob, "base64") : Buffer.from(file.text ?? "") };
}

async function save(frame, page, name, n) {
  await frame.getByRole("button", { name, exact: true }).click();
  const dialog = frame.getByRole("button", { name: "Save via chat app" });
  if (await dialog.isVisible().catch(() => false)) await dialog.click();
  else await dialog.click({ timeout: 3_000 }).catch(() => {});
  return hostFile(page, n);
}

// ---------------------------------------------------------------------------
// YouTube Transcript

async function youtubeRoutes(page, mode = "ok") {
  await page.route(/\/api\/youtube\/[A-Za-z0-9_-]{11}$/, route => {
    if (mode === "blocked") return route.fulfill({ status: 503, json: { error: "lookup_blocked" }, headers: cors });
    return route.fulfill({ json: { title: "Synthetic orchard talk", language: "en", automatic: true, cues: CUES }, headers: cors });
  });
  await page.route("https://i.ytimg.com/**", route => route.abort());
}

// Every YouTube control a person can press once captions are on screen.
async function youtubeControls(scope, page) {
  const search = scope.getByPlaceholder("Search transcript");
  await expect(scope.locator(".yt-view")).toContainText("64 captions");
  // Show more: 50 rows first, then the rest.
  await expect(scope.locator(".yt-list > div")).toHaveCount(50);
  await scope.getByRole("button", { name: "Show more" }).click();
  await expect(scope.locator(".yt-list > div")).toHaveCount(64);
  // One search session: typed, then blurred.
  await search.click();
  await search.fill("quartz lantern");
  await expect(scope.locator(".yt-list > div")).toHaveCount(1);
  await search.blur();
  // Jump to the moment on YouTube.
  const jump = scope.locator(".yt-list a").first();
  await expect(jump).toHaveText("04:48");
  await jump.click();
}

test(`${TAG} @youtube chat card: prefilled link, captions, every control, host save and send, basic then detailed reports`, async ({ page, request }) => {
  const worker = await memoryWorker();
  const { frame, panel, capture } = await card(page, request, {
    name: "youtube_transcript", args: { youtube_url: "https://youtu.be/" + VIDEO_ID + "?si=private" }, worker,
    routes: p => youtubeRoutes(p),
  });
  await expect(panel).toHaveAttribute("data-panel", "youtube");
  await expect(frame.getByText("Card diagnostics · on", { exact: true })).toBeVisible();
  await expect(frame.locator("#yt-url")).toHaveValue(LINK);
  await frame.locator("#yt-submit").click();
  await youtubeControls(frame, page);
  // Copy, TXT via the host, Send to chat.
  await frame.locator("#tx-copyBtn").click();
  const file = await save(frame, page, "TXT", 1);
  expect(file.name).toMatch(/transcript\.txt$/);
  const text = file.bytes.toString();
  expect(text.trim().split("\n")).toHaveLength(64);
  expect(text).toContain("[04:48] The quartz lantern glowed over the harbor.");
  await frame.locator("#tx-sendBtn").click();
  await expect.poll(() => page.evaluate(() => window.sent.length)).toBe(1);

  await expect.poll(() => named(capture.events(), "export").length, { timeout: 15_000 }).toBeGreaterThan(0);
  await settle(capture, page);
  const basic = capture.events();
  checkEvents(basic, { surface: "panel", basic: true });
  expect(capture.sent.every(e => e._ticket)).toBe(true);
  expect(named(basic, "control")).toEqual([]);
  expect(named(basic, "tool_opened").map(e => e.tool)).toContain("youtube");
  const { starts, ends } = paired(basic, "youtube");
  expect(starts[0].action).toBe("captions");
  expect(ends[0].action).toBe("ready");
  firstValueOf(basic, "youtube", "captions_ready", "prefill");
  expect(named(basic, "panel").map(e => e.action)).toEqual(expect.arrayContaining(["mount", "handshake_ok", "ticket"]));
  expect(named(basic, "host", "connected")).toHaveLength(1);
  expect(named(basic, "export").map(e => e.action)).toEqual(expect.arrayContaining(["requested"]));

  // Detailed: the same card after opt-in sends the control IDs too.
  const basicViews = new Set(capture.events().map(e => e.view_id));
  await cardDetailed(frame, "youtube");
  // A different video typed by the person is a link, not the chat's prefill.
  await frame.locator("#yt-url").fill("https://youtu.be/" + OTHER_ID);
  await frame.locator("#yt-submit").click();
  await youtubeControls(frame, page);
  // Check a quote against the captions, then the tab-audio link and Send to chat.
  await frame.getByText("Check a quote", { exact: true }).click();
  const quote = frame.getByRole("textbox", { name: "Quote to check" });
  await quote.fill("quartz lantern glowed");
  await quote.blur();
  await expect(frame.locator(".quote-result")).toHaveText("Exact match");
  await frame.locator('[data-td-control="panel.tab_audio"]').click();
  await expect.poll(() => page.evaluate(() => window.opened.length)).toBeGreaterThan(0);
  await frame.locator("#tx-sendBtn").click();
  await expect.poll(() => page.evaluate(() => window.sent.length)).toBe(2);
  for (const id of ["transcribe.open_cluster", "transcribe.open_redact", "transcribe.open_voice"]) {
    await frame.locator('[data-td-control="' + id + '"]').click();
    await frame.locator("#toolSwitch").click();
    await frame.locator('.dr-item[data-tool="youtube"]').click();
    await expect(frame.locator(".yt-view")).toBeVisible();
  }
  await expectControls(capture, "youtube", ["video.caption_more", "video.caption_search", "video.caption_jump", "documents.quote_check_toggle",
    "documents.quote_check_edit", "panel.tab_audio", "transcribe.open_cluster", "transcribe.open_redact", "transcribe.open_voice"]);
  const detailed = capture.events().filter(e => !basicViews.has(e.view_id));
  checkEvents(detailed, { surface: "panel", basic: false });
  const search = named(detailed, "control", "video.caption_search")[0];
  expect(search).toMatchObject({ tool: "youtube", chars: 14, count: 1 });
  expect(named(detailed, "control", "video.caption_jump")[0]).toMatchObject({ tool: "youtube", index: 0, position_s: 288 });
  paired(detailed, "youtube");
  firstValueOf(detailed, "youtube", "captions_ready", "link");
  collectorAccepted(capture);
  await test.info().attach("youtube-card-events.json", { body: JSON.stringify(capture.events(), null, 1), contentType: "application/json" });
});

const pasteInto = (locator, text) => locator.evaluate((input, text) => {
  const clipboardData = new DataTransfer();
  clipboardData.setData("text/plain", text);
  input.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
}, text);

async function browserFile(page, click) {
  const pending = page.waitForEvent("download", { timeout: 120_000 });
  await click();
  const file = await pending;
  return { name: file.suggestedFilename(), bytes: await readFile(await file.path()) };
}

test(`${TAG} @youtube website: basic by default through a blocked lookup, pasted transcript and TXT, never the link or words`, async ({ page }) => {
  const capture = reports(page);
  await capture.ready;
  let blocked = true;
  await page.route(/\/api\/youtube\/[A-Za-z0-9_-]{11}$/, route => blocked
    ? route.fulfill({ status: 503, json: { error: "lookup_blocked" } })
    : route.fulfill({ json: { title: "Synthetic orchard talk", language: "en", cues: CUES } }));
  await page.route("https://i.ytimg.com/**", route => route.abort());
  await page.goto("/youtube");
  // A forced failure: YouTube blocks the lookup.
  await pasteInto(page.locator("#yt-url"), "https://youtu.be/" + VIDEO_ID + "?si=e2e-private");
  await expect(page.locator("#yt-issue")).toContainText("blocked");
  // The person pastes the transcript instead.
  await page.locator("#yt-paste").fill("0:01\nThe periwinkle quartz lantern.\n2:05\nA zephyrine orchard.");
  await page.locator("#yt-use").click();
  await expect(page.locator(".yt-view")).toContainText("Pasted on this device");
  const file = await browserFile(page, () => page.locator("#tx-txtBtn").click());
  expect(file.name).toMatch(/transcript\.txt$/);
  expect(file.bytes.toString()).toBe("[00:01] The periwinkle quartz lantern.\n[02:05] A zephyrine orchard.\n");
  // Then captions for another video load normally.
  blocked = false;
  await pasteInto(page.locator("#yt-url"), "https://www.youtube.com/watch?v=" + OTHER_ID);
  await expect(page.locator(".yt-view")).toContainText("64 captions");
  await expect.poll(() => named(capture.events(), "export").length).toBeGreaterThan(1);
  await settle(capture, page);

  const events = capture.events();
  checkEvents(events, { surface: "web", basic: true });
  expect(capture.sent.every(e => e._path === "/api/events" && !e._ticket)).toBe(true);
  expect(named(events, "page_viewed")).toHaveLength(1);
  expect(named(events, "tool_opened").map(e => e.tool)).toContain("youtube");
  const { starts, ends } = paired(events, "youtube");
  expect(starts.map(e => e.action)).toEqual(["captions", "paste", "captions"]);
  expect(ends.map(e => e.action)).toEqual(["blocked", "ready", "ready"]);
  // The blocked lookup is an error with a fixed code, no message.
  expect(named(events, "error", "network")).toEqual([expect.objectContaining({ tool: "youtube", err_name: "CaptionError", err_code: "host_refused" })]);
  expect(events.some(e => "err_msg" in e)).toBe(false);
  // Time to first value: the paste after the failed lookup.
  const ttfv = named(events, "ttfv").filter(e => e.tool === "youtube");
  expect(ttfv.map(e => e.input_kind)).toEqual(["paste", "link"]);
  expect(ttfv.every(e => e.ttfv_stage === "captions_ready" && Number.isInteger(e.ttfv_ms))).toBe(true);
  expect(named(events, "export").map(e => e.action)).toEqual(["requested", "browser_started"]);
  expect(named(events, "export")[0]).toMatchObject({ format: "text", bytes_mb: 1 });
  noLeaks(capture.bodies.join("\n"));
  await test.info().attach("youtube-web-basic.json", { body: JSON.stringify(events, null, 1), contentType: "application/json" });
});

test(`${TAG} @youtube website: detailed reports name every caption and tab-audio control`, async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("td-metrics-v1", "on");
    // A browser tab with audio: what the tab chooser hands back.
    navigator.mediaDevices.getDisplayMedia = async () => {
      const source = new AudioContext().createMediaStreamDestination();
      const screen = document.createElement("canvas").captureStream().getVideoTracks()[0];
      screen.getSettings = () => ({ displaySurface: "browser" });
      return new MediaStream([screen, ...source.stream.getAudioTracks()]);
    };
  });
  const capture = reports(page);
  await capture.ready;
  await youtubeRoutes(page);
  await page.goto("/youtube#youtube=" + VIDEO_ID);
  await page.locator("#yt-submit").click();
  await youtubeControls(page, page);
  // Tab audio: open the guide, the video link, choose a tab, then discard.
  await page.locator(".tab-guide summary").click();
  const popup = page.waitForEvent("popup");
  await page.locator('[data-td-control="extras.tab_open_video"]').click();
  await (await popup).close();
  await page.locator("#yt-share").click();
  await expect(page.locator("#yt-finish")).toBeVisible();
  await page.locator("#yt-discard").click();
  await expect(page.locator("#yt-share")).toBeEnabled();
  // Next steps hand the transcript to another tool on the same page.
  for (const [id, tool] of [["transcribe.open_redact", "redact"], ["transcribe.open_cluster", "cluster"], ["transcribe.open_voice", "voice"]]) {
    await page.locator('[data-td-control="' + id + '"]').click();
    await expect(page.locator('main[data-panel="' + tool + '"]')).toBeVisible();
    await page.goBack();
    await expect(page.locator(".yt-view")).toBeVisible();
  }
  const want = ["video.caption_more", "video.caption_search", "video.caption_jump", "extras.tab_guide", "extras.tab_open_video",
    "extras.tab_choose", "extras.tab_discard", "transcribe.open_redact", "transcribe.open_cluster", "transcribe.open_voice"];
  await expect.poll(() => want.filter(id => !controls(capture.events()).has(id)), { timeout: 15_000 }).toEqual([]);
  const events = capture.events();
  checkEvents(events, { surface: "web", basic: false });
  paired(events, "youtube");
  // A #youtube= link from another page counts as a prefill, like a chat request.
  firstValueOf(events, "youtube", "captions_ready", "prefill");
  expect(named(events, "control", "video.caption_more")[0]).toMatchObject({ tool: "youtube" });
  expect(named(events, "control", "extras.tab_guide")[0]).toMatchObject({ on: true });
  noLeaks(capture.bodies.join("\n"), contentWords(CUES.map(c => c.text).join(" ")));
  await test.info().attach("youtube-web-detailed.json", { body: JSON.stringify(events, null, 1), contentType: "application/json" });
});

// The off switch, Global Privacy Control and Do Not Track each stop every report.
for (const mode of ["off switch", "globalPrivacyControl", "doNotTrack"]) {
  test(`${TAG} @youtube website ${mode} sends nothing through a full lookup and export`, async ({ page }) => {
    if (mode !== "off switch")
      await page.addInitScript(key => Object.defineProperty(navigator, key, { value: key === "doNotTrack" ? "1" : true }), mode);
    const capture = reports(page);
    await capture.ready;
    await youtubeRoutes(page);
    if (mode === "off switch") {
      await page.goto("/privacy#usage");
      const basic = page.locator("#basic-choice");
      await expect(basic).toBeChecked();
      await basic.uncheck();
      await page.waitForTimeout(600);
      capture.sent.length = 0;
    }
    await page.goto("/youtube#youtube=" + VIDEO_ID);
    await page.locator("#yt-submit").click();
    await youtubeControls(page, page);
    await browserFile(page, () => page.locator("#tx-txtBtn").click());
    await page.goto("/privacy#usage");
    if (mode !== "off switch") await expect(page.locator("#basic-choice")).toBeDisabled();
    await expect(page.locator("#basic-choice")).not.toBeChecked();
    await settle(capture, page);
    expect(capture.sent).toEqual([]);
  });
}

// ---------------------------------------------------------------------------
// File drawers (Caption, Clip, Clip Proof, Speaker Turns, Translate Subtitles,
// Attention). One surface object hides whether the tool runs in a chat card or
// on its website page.

const SPOKEN = /kite|ocean|dunes|boats|sky|paper|lemon|bright|squeezed/i;

async function web(page, path, { detailed = false } = {}) {
  if (detailed) await page.addInitScript(() => localStorage.setItem("td-metrics-v1", "on"));
  const capture = reports(page);
  await capture.ready;
  await page.goto(path);
  const panel = page.locator("main[data-panel]:not([hidden])");
  let saved = 0;
  return {
    kind: "web", scope: page, panel, capture,
    async save(button) {
      const file = await browserFile(page, () => button.click());
      saved++;
      return file;
    },
    async choose(files) {
      const chooser = page.waitForEvent("filechooser");
      await panel.locator(".pick").click();
      await (await chooser).setFiles(files);
    },
  };
}

async function chat(page, request, worker, name, args) {
  const { frame, panel, capture } = await card(page, request, { name, args, worker });
  await expect(frame.getByText("Card diagnostics · on", { exact: true })).toBeVisible();
  let saved = 0;
  return {
    kind: "panel", scope: frame, panel, capture,
    async save(button) {
      await button.click();
      const approve = frame.getByRole("button", { name: "Save via chat app" });
      await approve.click({ timeout: 5_000 }).catch(() => {});
      return hostFile(page, ++saved);
    },
    async choose(files) {
      const chooser = page.waitForEvent("filechooser");
      await panel.locator(".pick").click();
      await (await chooser).setFiles(files);
    },
  };
}

const button = (s, name) => s.panel.getByRole("button", { name, exact: true });

// SRT and WebVTT: numbered cues with valid, ordered, non-empty timings.
function parseSubtitles(text, vtt) {
  const sep = vtt ? "\\." : ",";
  const time = new RegExp(`^(\\d\\d):(\\d\\d):(\\d\\d)${sep}(\\d{3}) --> (\\d\\d):(\\d\\d):(\\d\\d)${sep}(\\d{3})$`);
  if (vtt) {
    expect(text.startsWith("WEBVTT\n\n")).toBe(true);
    text = text.slice(8);
  }
  const blocks = text.trim().split(/\n\n+/);
  let last = -1;
  return blocks.map((block, i) => {
    const [n, timing, ...lines] = block.split("\n");
    expect(n).toBe(String(i + 1));
    const m = time.exec(timing);
    expect(m, timing).toBeTruthy();
    const s = (h, mi, se, ms) => +h * 3600 + +mi * 60 + +se + +ms / 1000;
    const start = s(m[1], m[2], m[3], m[4]), end = s(m[5], m[6], m[7], m[8]);
    expect(end).toBeGreaterThan(start);
    expect(start).toBeGreaterThanOrEqual(last);
    last = start;
    expect(lines.join(" ").trim().length).toBeGreaterThan(0);
    return { start, end, text: lines.join(" ") };
  });
}

// A short WebM made in the page: a moving canvas with a synthetic sample voice.
async function makeVideo(page, seconds = 5) {
  const base64 = await page.evaluate(async seconds => {
    const bytes = await (await fetch("/examples/george.mp3")).arrayBuffer();
    const audio = new AudioContext();
    const buffer = await audio.decodeAudioData(bytes);
    const canvas = Object.assign(document.createElement("canvas"), { width: 320, height: 180 });
    const g = canvas.getContext("2d");
    const out = audio.createMediaStreamDestination();
    const source = audio.createBufferSource();
    source.buffer = buffer;
    source.connect(out);
    const stream = canvas.captureStream(24);
    stream.addTrack(out.stream.getAudioTracks()[0]);
    const recorder = new MediaRecorder(stream, { mimeType: "video/webm;codecs=vp8,opus" });
    const parts = [];
    recorder.ondataavailable = e => e.data.size && parts.push(e.data);
    const done = new Promise(r => (recorder.onstop = r));
    let frame, t0 = performance.now();
    const draw = () => {
      const t = (performance.now() - t0) / 1000;
      g.fillStyle = "#1d3557"; g.fillRect(0, 0, 320, 180);
      g.fillStyle = "#f1c453"; g.fillRect(20 + (t * 40) % 260, 70, 40, 40);
      frame = requestAnimationFrame(draw);
    };
    draw();
    recorder.start(250);
    source.start();
    await new Promise(r => setTimeout(r, Math.min(seconds, buffer.duration) * 1000));
    recorder.stop();
    await done;
    cancelAnimationFrame(frame);
    await audio.close();
    const blob = new Blob(parts, { type: "video/webm" });
    const raw = new Uint8Array(await blob.arrayBuffer());
    let s = "";
    for (let i = 0; i < raw.length; i += 0x8000) s += String.fromCharCode(...raw.subarray(i, i + 0x8000));
    return btoa(s);
  }, seconds);
  return Buffer.from(base64, "base64");
}

// Shared drawer checks on the basic reports of one finished job.
function drawerBasics(events, tool, { input, stage = "first_result", model } = {}) {
  const { starts, ends } = paired(events, tool);
  const first = firstValueOf(events, tool, stage, input);
  expect(first.run).toBe(starts.find(s => s.run === first.run)?.run);
  if (model) {
    const loads = named(events, "model_load").filter(e => e.model_id === model).map(e => e.action);
    expect(loads, model + " load").toEqual(expect.arrayContaining(["start", "ready"]));
  }
  return { starts, ends, first };
}

// Basic playback reports from a tool's player: the same actions as Text to
// Speech, numbers and fixed labels only, tied to the tool's run.
function playbackBasics(events, tool, actions) {
  const plays = named(events, "playback").filter(e => e.tool === tool);
  expect(plays.map(e => e.action), tool + " playback").toEqual(expect.arrayContaining(actions));
  const runs = new Set(named(events, "run_started").filter(e => e.tool === tool).map(e => e.run));
  for (const e of plays) {
    expect(e).toMatchObject({ player: "media", position_s: expect.any(Number), rate_pct: 100 });
    expect(runs.has(e.run), e.action + " run").toBe(true);
    if (e.action === "seek") expect(e).toMatchObject({ jump_s: expect.any(Number), direction: expect.stringMatching(/^(forward|backward)$/) });
    if (["started", "resumed", "replayed"].includes(e.action)) expect(Number.isInteger(e.ms)).toBe(true);
  }
  return plays;
}

// Caption's native player: tap a time to listen, pause, seek and play to the end.
async function captionPlayback(s) {
  const video = s.panel.locator("video").first();
  // Wait for `playing` so watchPlayback marks playback live before we pause;
  // seeking to a cue sets currentTime > 0 before playback actually starts.
  const arm = () => video.evaluate(v => {
    v.__tdPlaying = new Promise(resolve => {
      const done = () => resolve(!v.paused && !v.ended);
      v.addEventListener("playing", done, { once: true });
      v.addEventListener("ended", done, { once: true });
    });
  });
  await arm();
  await s.panel.locator(".quotes button").nth(0).click();
  expect(await video.evaluate(v => v.__tdPlaying)).toBe(true);
  await video.evaluate(v => v.pause());
  await expect.poll(() => video.evaluate(v => v.paused && !v.ended)).toBe(true);
  await video.evaluate(v => { v.currentTime = Math.max(0, v.currentTime - 0.8); });
  await arm();
  await s.panel.locator(".quotes button").nth(1).click();
  await video.evaluate(v => v.__tdPlaying);
  // A recorded WebM can report no duration until it has played through. Then it plays to the end.
  await video.evaluate(v => { if (!v.ended && Number.isFinite(v.duration)) v.currentTime = Math.max(0, v.duration - 0.4); });
  await expect.poll(() => video.evaluate(v => v.ended), { timeout: 20_000 }).toBe(true);
}

// Caption: every control, then the exports are parsed.
async function captionFlow(s, { detailed }) {
  const cues = s.panel.locator("textarea.cue");
  await expect(cues.first()).toBeVisible({ timeout: 180_000 });
  const count = await cues.count();
  expect(count).toBeGreaterThan(1);
  const spoken = (await cues.evaluateAll(list => list.map(c => c.value))).join(" ");
  expect(spoken).toMatch(SPOKEN);
  let srt = parseSubtitles((await s.save(button(s, "Save SRT"))).bytes.toString(), false);
  expect(srt).toHaveLength(count);
  const vtt = parseSubtitles((await s.save(button(s, "Save VTT"))).bytes.toString(), true);
  expect(vtt.map(c => c.start)).toEqual(srt.map(c => c.start));
  const txt = (await s.save(button(s, "Save TXT"))).bytes.toString();
  expect(txt.split("\n")).toHaveLength(count);
  if (!detailed) {
    await captionPlayback(s);
    return { spoken };
  }
  // Tap a time to listen, then edit that cue and export again.
  await s.panel.locator(".quotes button").nth(1).click();
  await expect.poll(() => s.panel.locator("video").evaluate(v => !v.paused || v.currentTime > 0)).toBe(true);
  const cue = cues.nth(1);
  await cue.click();
  await cue.fill("Periwinkle zephyrine harbor");
  await cue.blur();
  srt = parseSubtitles((await s.save(button(s, "Save SRT"))).bytes.toString(), false);
  expect(srt[1].text).toBe("Periwinkle zephyrine harbor");
  if (s.kind === "panel") {
    await button(s, "Send to chat").click();
    await expect(button(s, "Sent")).toBeVisible();
  }
  // Burn the captions into a new video and save it.
  await button(s, "Create video").click();
  const saveVideo = s.panel.getByRole("button", { name: /^Save (MP4|WEBM)$/ });
  await expect(saveVideo).toBeVisible({ timeout: 120_000 });
  const video = await s.save(saveVideo);
  expect(video.bytes.length).toBeGreaterThan(10_000);
  expect(video.name).toMatch(/^captioned\.(mp4|webm)$/);
  return { spoken };
}

// Start over, cancel a run, and fail on a damaged file, then retry.
const DAMAGED = { name: "e2e-private-damaged.mp4", mimeType: "video/mp4", buffer: Buffer.from("not a video ".repeat(400)) };
// A tool that keeps its model loaded can finish the sample before Cancel is
// reachable. Pass `slow`, a long input, to cancel that run instead.
async function drawerShell(s, damaged = DAMAGED, slow) {
  await button(s, "Start over").click();
  await expect(s.panel.locator(".pick")).toBeVisible();
  await button(s, "Try a sample").click();
  if (slow) {
    await expect(button(s, "Start over")).toBeVisible({ timeout: 120_000 });
    await button(s, "Start over").click();
    await s.choose([slow]);
  }
  await button(s, "Cancel").click();
  await expect(s.panel.locator(".readout .note")).toContainText("Stopped");
  await s.choose([damaged]);
  await expect(button(s, "Retry")).toBeVisible({ timeout: 60_000 });
  await button(s, "Retry").click();
  await expect(button(s, "Retry")).toBeVisible({ timeout: 60_000 });
}
const SHELL = ["studio.sample", "studio.start_over", "studio.cancel", "studio.pick", "studio.retry"];

// Every catalog control a flow pressed was reported, with the tool.
async function expectControls(capture, tool, ids) {
  await expect.poll(() => ids.filter(id => !controls(capture.events(), tool).has(id)), { timeout: 15_000 }).toEqual([]);
}
// A failed run on a damaged file: an error with a fixed stage and code, and a failed finish.
function failedRun(events, tool) {
  const errors = named(events, "error").filter(e => e.tool === tool);
  expect(errors.length, tool + " error").toBeGreaterThan(0);
  expect(errors[0]).toMatchObject({ err_name: expect.any(String), err_code: expect.any(String) });
  expect(named(events, "run_finished", "failed").filter(e => e.tool === tool).length).toBeGreaterThan(0);
  expect(named(events, "run_finished", "cancelled").filter(e => e.tool === tool).length).toBeGreaterThan(0);
  return errors[0];
}

const CAPTION_CONTROLS = ["studio.save_srt", "studio.save_vtt", "video.caption_save_txt", "video.cue_seek", "studio.cue_edit", "video.render", "video.save_video"];

test(`${TAG} @caption chat card: sample captions, SRT, VTT, TXT and rendered video via the host, basic then detailed`, async ({ page, request }) => {
  test.setTimeout(420_000);
  const worker = await memoryWorker();
  const s = await chat(page, request, worker, "caption");
  await expect(s.panel).toHaveAttribute("data-panel", "caption");
  await button(s, "Try a sample").click();
  const { spoken } = await captionFlow(s, { detailed: false });
  await settle(s.capture, page);
  const basic = s.capture.events();
  checkEvents(basic, { surface: "panel", basic: true, extraPrivate: contentWords(spoken) });
  expect(named(basic, "control")).toEqual([]);
  const { starts, ends } = drawerBasics(basic, "caption", { input: "sample", stage: "captions_ready", model: "whisper" });
  expect(starts[0].action).toBe("sample");
  expect(ends[0].action).toBe("step_complete");
  expect(named(basic, "export", "host_confirmed").length).toBe(3);
  playbackBasics(basic, "caption", ["started", "paused", "resumed", "ended"]);

  const basicViews = new Set(s.capture.events().map(e => e.view_id));
  await cardDetailed(s.scope, "caption");
  await captionFlow(s, { detailed: true });
  await drawerShell(s);
  await expectControls(s.capture, "caption", [...CAPTION_CONTROLS, "host.send_context", ...SHELL]);
  const all = s.capture.events().filter(e => !basicViews.has(e.view_id));
  checkEvents(all, { surface: "panel", basic: false, extraPrivate: [...contentWords(spoken), "periwinkle"] });
  expect(named(all, "control", "studio.cue_edit")[0]).toMatchObject({ tool: "caption", index: 1, chars: 27 });
  failedRun(all, "caption");
  collectorAccepted(s.capture);
});

test(`${TAG} @caption website: a generated video becomes valid SRT and VTT, basic then detailed, never the words or file name`, async ({ page }) => {
  test.setTimeout(420_000);
  const s = await web(page, "/caption");
  const video = await makeVideo(page);
  await s.choose([{ name: "e2e-private-holiday.webm", mimeType: "video/webm", buffer: video }]);
  const { spoken } = await captionFlow(s, { detailed: false });
  await settle(s.capture, page);
  const basic = s.capture.events();
  checkEvents(basic, { surface: "web", basic: true, extraPrivate: contentWords(spoken) });
  drawerBasics(basic, "caption", { input: "file", stage: "captions_ready", model: "whisper" });
  expect(named(basic, "export", "browser_started").length).toBe(3);
  playbackBasics(basic, "caption", ["started", "paused", "resumed", "ended"]);
  noLeaks(s.capture.bodies.join("\n"), ["holiday", ...contentWords(spoken)]);

  await page.evaluate(() => localStorage.setItem("td-metrics-v1", "on"));
  await page.reload();
  s.capture.sent.length = 0;
  await button(s, "Try a sample").click();
  await captionFlow(s, { detailed: true });
  await drawerShell(s);
  await expectControls(s.capture, "caption", [...CAPTION_CONTROLS, ...SHELL]);
  const detailed = s.capture.events();
  checkEvents(detailed, { surface: "web", basic: false });
  drawerBasics(detailed, "caption", { input: "sample", stage: "captions_ready" });
  failedRun(detailed, "caption");
});

// The shared player under a recording: play, pause, a tap, a drag and arrow keys.
async function transportControls(s, deck = s.panel) {
  const play = deck.getByRole("button", { name: "Play", exact: true }).first();
  await play.click();
  await expect(deck.getByRole("button", { name: "Pause", exact: true }).first()).toBeVisible();
  await deck.getByRole("button", { name: "Pause", exact: true }).first().click();
  const seek = deck.getByRole("slider", { name: "Seek playback" }).first();
  const box = await seek.boundingBox();
  const page = s.kind === "web" ? s.scope : s.page;
  await seek.click({ position: { x: box.width * 0.6, y: box.height / 2 } });
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height / 2, { steps: 6 });
  await page.mouse.up();
  await seek.focus();
  await seek.press("ArrowRight");
  await seek.press("ArrowRight");
  await seek.blur();
  // The player reports a burst of seeks as one, 800 ms after the last move.
  await page.waitForTimeout(1500);
}
const PLAYER = ["player.play", "player.pause", "player.seek", "player.scrub_drag", "player.seek_key"];

// Clip: find a phrase, mark the range every way, listen and save the WAV.
async function clipFlow(s, { phrase, detailed }) {
  const search = s.panel.getByRole("searchbox", { name: "Search transcript" });
  await expect(search).toBeVisible({ timeout: 180_000 });
  await search.click();
  await search.fill(phrase);
  await search.blur();
  const hits = s.panel.locator(".quotes button");
  await expect(hits.first()).toBeVisible();
  await expect(hits.first()).toContainText(new RegExp(phrase, "i"));
  await hits.first().click();
  const start = s.panel.getByRole("textbox", { name: "Start in seconds" });
  const end = s.panel.getByRole("textbox", { name: "End in seconds" });
  const from = Number(await start.inputValue()), to = Number(await end.inputValue());
  expect(to).toBeGreaterThan(from);
  await transportControls(s);
  if (detailed) {
    // Set start from the playhead, then type the end and nudge the start.
    await s.panel.getByRole("button", { name: "Set start", exact: true }).click();
    await s.panel.getByRole("button", { name: "Set end", exact: true }).click();
    await end.fill(to.toFixed(2));
    await end.blur();
    await start.fill(from.toFixed(2));
    await start.blur();
    await start.focus();
    await start.press("ArrowUp");
    await start.press("ArrowDown");
    await start.blur();
    await s.panel.getByRole("button", { name: "Play clip", exact: true }).click();
  }
  const a = Number(await start.inputValue()), b = Number(await end.inputValue());
  const file = await s.save(s.panel.getByRole("button", { name: "Save clip WAV", exact: true }));
  expect(file.name).toBe("clip.wav");
  expect(Math.abs(wav(file.bytes) - (b - a))).toBeLessThan(0.05);
  return { from: a, to: b };
}
const CLIP_CONTROLS = ["studio.clip_search", "studio.clip_pick", "video.clip_set_start", "video.clip_set_end", "studio.clip_start",
  "studio.clip_end", "video.clip_play", "studio.save_wav", ...PLAYER];

test(`${TAG} @clip chat card: find a phrase in the sample, every range and player control, WAV via the host, basic then detailed`, async ({ page, request }) => {
  test.setTimeout(420_000);
  const worker = await memoryWorker();
  const s = await chat(page, request, worker, "clip");
  s.page = page;
  await expect(s.panel).toHaveAttribute("data-panel", "clip");
  await button(s, "Try a sample").click();
  await clipFlow(s, { phrase: "kite", detailed: false });
  await settle(s.capture, page);
  const basic = s.capture.events();
  checkEvents(basic, { surface: "panel", basic: true });
  expect(named(basic, "control")).toEqual([]);
  drawerBasics(basic, "clip", { input: "sample", model: "whisper" });
  expect(named(basic, "export", "host_confirmed")).toHaveLength(1);
  playbackBasics(basic, "clip", ["started", "paused", "seek"]);

  const basicViews = new Set(s.capture.events().map(e => e.view_id));
  await cardDetailed(s.scope, "clip");
  await clipFlow(s, { phrase: "ocean", detailed: true });
  await drawerShell(s);
  await expectControls(s.capture, "clip", [...CLIP_CONTROLS, ...SHELL]);
  const detailed = s.capture.events().filter(e => !basicViews.has(e.view_id));
  checkEvents(detailed, { surface: "panel", basic: false });
  expect(named(detailed, "control", "studio.clip_search")[0]).toMatchObject({ tool: "clip", chars: 5 });
  expect(named(detailed, "control", "studio.clip_start").some(e => e.count === 2)).toBe(true);
  failedRun(detailed, "clip");
  collectorAccepted(s.capture);
});

test(`${TAG} @clip website: a chosen recording, every control, browser WAV, basic then detailed, never the words or file name`, async ({ page }) => {
  test.setTimeout(420_000);
  const s = await web(page, "/clip");
  await s.choose([{ name: "e2e-private-voicememo.mp3", mimeType: "audio/mpeg", buffer: await readFile("public/examples/george.mp3") }]);
  await clipFlow(s, { phrase: "lemons", detailed: false });
  await settle(s.capture, page);
  const basic = s.capture.events();
  checkEvents(basic, { surface: "web", basic: true, extraPrivate: ["voicememo", "lemons", "squeezed"] });
  drawerBasics(basic, "clip", { input: "file", model: "whisper" });
  playbackBasics(basic, "clip", ["started", "paused", "seek"]);

  await page.evaluate(() => localStorage.setItem("td-metrics-v1", "on"));
  await page.reload();
  s.capture.sent.length = 0;
  await s.choose([{ name: "e2e-private-voicememo.mp3", mimeType: "audio/mpeg", buffer: await readFile("public/examples/george.mp3") }]);
  await clipFlow(s, { phrase: "life gives", detailed: true });
  await drawerShell(s);
  await expectControls(s.capture, "clip", [...CLIP_CONTROLS, ...SHELL]);
  const detailed = s.capture.events();
  checkEvents(detailed, { surface: "web", basic: false, extraPrivate: ["voicememo", "lemons", "squeezed"] });
  drawerBasics(detailed, "clip", { input: "file" });
  failedRun(detailed, "clip");
});

// The review box under a workflow result: edit it, save TXT, copy and send.
async function reportControls(s) {
  const area = s.panel.getByRole("textbox", { name: "Review result" });
  await area.click();
  await area.evaluate(el => el.setSelectionRange(el.value.length, el.value.length));
  await area.type(" periwinkle");
  await area.blur();
  const file = await s.save(button(s, "Save TXT"));
  expect(file.bytes.toString()).toMatch(/periwinkle$/);
  await button(s, "Copy").click();
  if (s.kind === "panel") {
    await button(s, "Send to chat").click();
    await expect(button(s, "Sent")).toBeVisible();
  }
}

// Clip Proof: search, pick a passage, adjust the range, listen to both strips, save.
async function clipProofFlow(s, { phrase, detailed }) {
  const search = s.panel.getByRole("textbox", { name: "Search the transcript" });
  await expect(search).toBeVisible({ timeout: 180_000 });
  await search.click();
  await search.fill(phrase);
  await search.blur();
  const hit = s.panel.locator(".wf-list button").first();
  await expect(hit).toContainText(new RegExp(phrase, "i"));
  await hit.click();
  const excerpt = s.panel.getByRole("group", { name: "Selected excerpt controls" });
  await expect(excerpt).toBeVisible();
  const start = s.panel.getByRole("textbox", { name: "Start seconds" });
  const end = s.panel.getByRole("textbox", { name: "End seconds" });
  await transportControls(s, s.panel.getByRole("group", { name: "Original recording controls" }));
  await transportControls(s, excerpt);
  if (detailed) {
    await start.fill((Number(await start.inputValue()) + 0.25).toFixed(3));
    await start.blur();
    await end.fill((Number(await end.inputValue()) - 0.25).toFixed(3));
    await end.blur();
  }
  const a = Number(await start.inputValue()), b = Number(await end.inputValue());
  const file = await s.save(s.panel.getByRole("button", { name: "Save WAV", exact: true }));
  expect(file.name).toBe("excerpt.wav");
  expect(Math.abs(wav(file.bytes) - (b - a))).toBeLessThan(0.05);
  const review = await s.panel.getByRole("textbox", { name: "Review result" }).inputValue();
  expect(review).toMatch(/^\d\d:\d\d:\d\d\.\d{3} – \d\d:\d\d:\d\d\.\d{3}\n/);
  expect(review).toMatch(new RegExp(phrase, "i"));
  if (detailed) await reportControls(s);
}
const PROOF_CONTROLS = ["studio.clip_search", "studio.clip_pick", "studio.clip_start", "studio.clip_end", "studio.save_wav", "workflow.result_edit", ...PLAYER];

test(`${TAG} @clip-proof chat card and website: passage search, excerpt WAV, review text, basic then detailed`, async ({ page, request }) => {
  test.setTimeout(480_000);
  const worker = await memoryWorker();
  const s = await chat(page, request, worker, "clip_proof");
  s.page = page;
  await expect(s.panel).toHaveAttribute("data-panel", "clip-proof");
  await button(s, "Try a sample").click();
  await clipProofFlow(s, { phrase: "kite", detailed: false });
  await settle(s.capture, page);
  const basic = s.capture.events();
  checkEvents(basic, { surface: "panel", basic: true });
  expect(named(basic, "control")).toEqual([]);
  drawerBasics(basic, "clip-proof", { input: "sample", model: "whisper" });
  // Both strips report: two starts, one for the recording and one for the excerpt.
  expect(playbackBasics(basic, "clip-proof", ["started", "paused", "seek"]).filter(e => e.action === "started")).toHaveLength(2);
  const basicViews = new Set(s.capture.events().map(e => e.view_id));
  await cardDetailed(s.scope, "clip-proof");
  await clipProofFlow(s, { phrase: "ocean", detailed: true });
  await drawerShell(s);
  await expectControls(s.capture, "clip-proof", [...PROOF_CONTROLS, "host.send_context", ...SHELL]);
  const detailed = s.capture.events().filter(e => !basicViews.has(e.view_id));
  checkEvents(detailed, { surface: "panel", basic: false });
  failedRun(detailed, "clip-proof");
  collectorAccepted(s.capture);

  // The website page with a chosen recording.
  const w = await web(page, "/clip-proof");
  await w.choose([{ name: "e2e-private-interview.mp3", mimeType: "audio/mpeg", buffer: await readFile("public/examples/george.mp3") }]);
  await clipProofFlow(w, { phrase: "lemons", detailed: false });
  await settle(w.capture, page);
  const webBasic = w.capture.events();
  checkEvents(webBasic, { surface: "web", basic: true, extraPrivate: ["interview", "lemons"] });
  drawerBasics(webBasic, "clip-proof", { input: "file", model: "whisper" });
  playbackBasics(webBasic, "clip-proof", ["started", "paused", "seek"]);
});

// Speaker Turns: names, A/B picks, turn edits, replay, filter and the review text.
async function speakerFlow(s, { detailed }) {
  async function replayTurn() {
    const deck = s.panel.getByRole("group", { name: "Original recording controls" });
    // A timestamp already starts the original player. Pause that turn before
    // testing Play again, otherwise the short sample can finish mid-click.
    await s.panel.locator(".wf-list button").first().click();
    await deck.getByRole("button", { name: "Pause", exact: true }).click();
    await transportControls(s, deck);
  }
  const names = [s.panel.getByRole("textbox", { name: "Speaker A" }), s.panel.getByRole("textbox", { name: "Speaker B" })];
  await expect(names[0]).toBeVisible({ timeout: 240_000 });
  const review = s.panel.getByRole("textbox", { name: "Review result" });
  const text = await review.inputValue();
  expect(text).toMatch(/^\d\d:\d\d:\d\d\.\d{3} Speaker [AB] · \S/m);
  if (!detailed) {
    await replayTurn();
    return text;
  }
  await names[0].fill("Rowan");
  await names[0].blur();
  await names[1].fill("Indigo");
  await names[1].blur();
  const picks = s.panel.getByRole("combobox", { name: /^Speaker at / });
  const first = picks.first();
  await first.selectOption((await first.inputValue()) === "0" ? "1" : "0");
  const words = s.panel.getByRole("textbox", { name: /^Words at / }).first();
  await words.click();
  await words.evaluate(el => el.setSelectionRange(el.value.length, el.value.length));
  await words.type(" zephyrine");
  await words.blur();
  await replayTurn();
  const filter = s.panel.getByRole("combobox", { name: "Keep turns" });
  await filter.selectOption("0");
  await filter.selectOption("all");
  await expect(review).toHaveValue(/(Rowan|Indigo) · .*zephyrine/);
  await reportControls(s);
  return text;
}
const SPEAKER_CONTROLS = ["studio.speaker_name", "studio.speaker_pick", "studio.turn_edit", "studio.turn_play", "studio.speaker_filter", "workflow.result_edit", ...PLAYER];

test(`${TAG} @speaker-turns chat card and website: two voices, every turn control, review text, basic then detailed`, async ({ page, request }) => {
  test.setTimeout(600_000);
  const worker = await memoryWorker();
  const s = await chat(page, request, worker, "speaker_turns");
  s.page = page;
  await expect(s.panel).toHaveAttribute("data-panel", "speaker-turns");
  await s.choose([{ name: "e2e-private-standup.mp3", mimeType: "audio/mpeg", buffer: await readFile("public/examples/podcast.mp3") }]);
  const text = await speakerFlow(s, { detailed: false });
  await settle(s.capture, page);
  const basic = s.capture.events();
  checkEvents(basic, { surface: "panel", basic: true, extraPrivate: ["standup", ...contentWords(text)] });
  expect(named(basic, "control")).toEqual([]);
  drawerBasics(basic, "speaker-turns", { input: "file", model: "diarize" });
  playbackBasics(basic, "speaker-turns", ["started", "paused", "seek"]);
  const basicViews = new Set(s.capture.events().map(e => e.view_id));
  await cardDetailed(s.scope, "speaker-turns");
  await speakerFlow(s, { detailed: true });
  await drawerShell(s);
  await expectControls(s.capture, "speaker-turns", [...SPEAKER_CONTROLS, "host.send_context", ...SHELL]);
  const detailed = s.capture.events().filter(e => !basicViews.has(e.view_id));
  checkEvents(detailed, { surface: "panel", basic: false, extraPrivate: ["rowan", "indigo", ...contentWords(text)] });
  failedRun(detailed, "speaker-turns");
  collectorAccepted(s.capture);

  const w = await web(page, "/speaker-turns");
  await button(w, "Try a sample").click();
  await speakerFlow(w, { detailed: false });
  await settle(w.capture, page);
  const webBasic = w.capture.events();
  checkEvents(webBasic, { surface: "web", basic: true });
  drawerBasics(webBasic, "speaker-turns", { input: "sample" });
  playbackBasics(webBasic, "speaker-turns", ["started", "paused", "seek"]);
});

// Translate Subtitles: a Spanish SRT made here, English cues edited, SRT and VTT parsed.
const SPANISH = ["Buenos días a todos.", "La reunión empieza ahora.", "Gracias por venir hoy."];
const spanishSrt = SPANISH.map((t, i) => `${i + 1}\n00:00:0${i * 3},000 --> 00:00:0${i * 3 + 2},500\n${t}`).join("\n\n") + "\n";
async function translateFlow(s, { detailed, count = SPANISH.length }) {
  const cue = n => s.panel.getByRole("textbox", { name: "English cue " + n });
  await expect(cue(1)).toBeVisible({ timeout: 240_000 });
  const english = [];
  for (let i = 1; i <= count; i++) english.push(await cue(i).inputValue());
  expect(english.every(t => /[a-z]{2}/i.test(t))).toBe(true);
  if (detailed) {
    await cue(2).click();
    await cue(2).fill("The periwinkle meeting starts now.");
    await cue(2).blur();
  }
  const srt = parseSubtitles((await s.save(button(s, "Save SRT"))).bytes.toString(), false);
  const vtt = parseSubtitles((await s.save(button(s, "Save VTT"))).bytes.toString(), true);
  expect(srt).toHaveLength(count);
  expect(vtt.map(c => [c.start, c.end])).toEqual(srt.map(c => [c.start, c.end]));
  if (count === SPANISH.length) expect(srt.map(c => c.start)).toEqual([0, 3, 6]);
  if (detailed) expect(srt[1].text).toBe("The periwinkle meeting starts now.");
  return english.join(" ");
}

test(`${TAG} @translate-subtitles chat card and website: Spanish SRT to English SRT and VTT, cue edits, basic then detailed`, async ({ page, request }) => {
  test.setTimeout(600_000);
  const worker = await memoryWorker();
  const s = await chat(page, request, worker, "translate_subtitles");
  await expect(s.panel).toHaveAttribute("data-panel", "translate-subtitles");
  await s.choose([{ name: "e2e-private-meeting.srt", mimeType: "application/x-subrip", buffer: Buffer.from(spanishSrt) }]);
  const english = await translateFlow(s, { detailed: false });
  await settle(s.capture, page);
  const basic = s.capture.events();
  checkEvents(basic, { surface: "panel", basic: true, extraPrivate: ["meeting", "reunión", "gracias", ...contentWords(english)] });
  expect(named(basic, "control")).toEqual([]);
  drawerBasics(basic, "translate-subtitles", { input: "file", model: "translate" });
  const basicViews = new Set(s.capture.events().map(e => e.view_id));
  await cardDetailed(s.scope, "translate-subtitles");
  await translateFlow(s, { detailed: true });
  const longSrt = Array.from({ length: 150 }, (_, i) => `${i + 1}\n00:${String(i >> 4).padStart(2, "0")}:${String((i % 16) * 3).padStart(2, "0")},000 --> 00:${String(i >> 4).padStart(2, "0")}:${String((i % 16) * 3 + 2).padStart(2, "0")},500\n${SPANISH[i % SPANISH.length]}`).join("\n\n") + "\n";
  await drawerShell(s, { name: "e2e-private-broken.srt", mimeType: "application/x-subrip", buffer: Buffer.from("1\nnot a timing\nHola\n") },
    { name: "e2e-private-long.srt", mimeType: "application/x-subrip", buffer: Buffer.from(longSrt) });
  await expectControls(s.capture, "translate-subtitles", ["studio.cue_edit", "studio.save_srt", "studio.save_vtt", ...SHELL]);
  const detailed = s.capture.events().filter(e => !basicViews.has(e.view_id));
  checkEvents(detailed, { surface: "panel", basic: false, extraPrivate: ["meeting", "reunión", ...contentWords(english)] });
  expect(named(detailed, "control", "studio.cue_edit")[0]).toMatchObject({ index: 1, count: 3, chars: 34 });
  const error = failedRun(detailed, "translate-subtitles");
  expect(error).toMatchObject({ action: "run", err_code: "bad_format" });
  collectorAccepted(s.capture);

  const w = await web(page, "/translate-subtitles");
  await button(w, "Try a sample").click();
  await translateFlow(w, { detailed: false, count: 2 });
  await settle(w.capture, page);
  const webBasic = w.capture.events();
  checkEvents(webBasic, { surface: "web", basic: true, extraPrivate: ["buenos", "gracias"] });
  drawerBasics(webBasic, "translate-subtitles", { input: "sample" });
});

// Attention Heatmap: a poster drawn here, the strength slider by drag and keys, PNG saved.
async function makePoster(page) {
  const base64 = await page.evaluate(async () => {
    const c = Object.assign(document.createElement("canvas"), { width: 640, height: 400 });
    const g = c.getContext("2d");
    g.fillStyle = "#f7f3ea"; g.fillRect(0, 0, 640, 400);
    g.fillStyle = "#1b1b1b"; g.font = "bold 54px sans-serif"; g.fillText("Spring sale", 40, 110);
    g.fillStyle = "#e4572e"; g.fillRect(40, 260, 220, 70);
    g.fillStyle = "#fff"; g.font = "bold 30px sans-serif"; g.fillText("Shop now", 78, 305);
    g.fillStyle = "#2e86ab"; g.beginPath(); g.arc(480, 200, 110, 0, 7); g.fill();
    const blob = await new Promise(r => c.toBlob(r, "image/png"));
    const raw = new Uint8Array(await blob.arrayBuffer());
    let s = "";
    for (const b of raw) s += String.fromCharCode(b);
    return btoa(s);
  });
  return Buffer.from(base64, "base64");
}
async function attentionFlow(s, { detailed }) {
  const slider = s.panel.getByRole("slider", { name: "Heatmap strength" });
  await expect(slider).toBeVisible({ timeout: 180_000 });
  await expect(s.panel.getByText(/^Predicted focus · /)).toBeVisible();
  if (detailed) {
    const box = await slider.boundingBox();
    const page = s.kind === "web" ? s.scope : s.page;
    await page.mouse.move(box.x + box.width * 0.65, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.3, box.y + box.height / 2, { steps: 5 });
    await page.mouse.up();
    await slider.focus();
    await slider.press("ArrowRight");
    await slider.press("ArrowRight");
    await slider.blur();
  }
  const file = await s.save(button(s, "Save PNG"));
  expect(file.name).toBe("attention.png");
  expect(file.bytes.subarray(1, 4).toString()).toBe("PNG");
  expect(file.bytes.length).toBeGreaterThan(2_000);
}

test(`${TAG} @attention chat card and website: heatmap on a generated poster, strength slider, PNG, basic then detailed`, async ({ page, request }) => {
  test.setTimeout(480_000);
  const worker = await memoryWorker();
  const s = await chat(page, request, worker, "attention");
  s.page = page;
  await expect(s.panel).toHaveAttribute("data-panel", "attention");
  await s.choose([{ name: "e2e-private-launch.png", mimeType: "image/png", buffer: await makePoster(page) }]);
  await attentionFlow(s, { detailed: false });
  await settle(s.capture, page);
  const basic = s.capture.events();
  checkEvents(basic, { surface: "panel", basic: true, extraPrivate: ["launch"] });
  expect(named(basic, "control")).toEqual([]);
  drawerBasics(basic, "attention", { input: "file", model: "vision" });
  const basicViews = new Set(s.capture.events().map(e => e.view_id));
  await cardDetailed(s.scope, "attention");
  await attentionFlow(s, { detailed: true });
  await drawerShell(s, { name: "e2e-private-broken.png", mimeType: "image/png", buffer: Buffer.from("not an image ".repeat(50)) });
  await expectControls(s.capture, "attention", ["vision.attention_strength", "vision.attention_save", ...SHELL]);
  const detailed = s.capture.events().filter(e => !basicViews.has(e.view_id));
  checkEvents(detailed, { surface: "panel", basic: false, extraPrivate: ["launch"] });
  const strength = named(detailed, "control", "vision.attention_strength");
  expect(strength).toEqual(expect.arrayContaining([expect.objectContaining({ drag: true }), expect.objectContaining({ drag: false, count: 2 })]));
  failedRun(detailed, "attention");
  collectorAccepted(s.capture);

  const w = await web(page, "/attention");
  await button(w, "Try a sample").click();
  await attentionFlow(w, { detailed: false });
  await settle(w.capture, page);
  const webBasic = w.capture.events();
  checkEvents(webBasic, { surface: "web", basic: true });
  drawerBasics(webBasic, "attention", { input: "sample", model: "vision" });
});

// In a card: the Card diagnostics switch, Global Privacy Control and Do Not Track.
for (const mode of ["card switch", "globalPrivacyControl", "doNotTrack"]) {
  test(`${TAG} @youtube chat card ${mode} stops every report through a lookup and save`, async ({ page, request }) => {
    if (mode !== "card switch")
      await page.addInitScript(key => Object.defineProperty(navigator, key, { value: key === "doNotTrack" ? "1" : true }), mode);
    const worker = await memoryWorker();
    const { frame, capture } = await card(page, request, {
      name: "youtube_transcript", args: { youtube_url: LINK }, worker, routes: p => youtubeRoutes(p),
    });
    if (mode === "card switch") {
      await expect(frame.getByText("Card diagnostics · on", { exact: true })).toBeVisible();
      await frame.getByText("Card diagnostics · on", { exact: true }).click();
      await frame.getByRole("button", { name: "Turn off diagnostics" }).click();
      await expect(frame.getByText("Diagnostics off", { exact: true })).toBeVisible();
      await settle(capture, page);
      capture.sent.length = 0;
    } else await expect(frame.getByText("Card diagnostics · off", { exact: true })).toBeVisible();
    await frame.locator("#yt-submit").click();
    await youtubeControls(frame, page);
    await save(frame, page, "TXT", 1);
    // A second tool result in the same card does not turn reports back on.
    await deliver(page, await worker.call("youtube_transcript", { youtube_url: LINK }));
    await frame.locator("#yt-submit").click();
    await expect(frame.locator(".yt-view")).toBeVisible();
    await settle(capture, page);
    expect(capture.sent).toEqual([]);
  });
}

// Tab audio: the shared tab plays a synthetic voice, Stop & transcribe runs the
// local model, and the first words count as the first value.
test(`${TAG} @youtube website: tab audio records a playing tab and transcribes it locally, basic then detailed`, async ({ page }) => {
  test.setTimeout(300_000);
  await page.addInitScript(() => {
    navigator.mediaDevices.getDisplayMedia = async () => {
      const audio = new AudioContext();
      const buffer = await audio.decodeAudioData(await (await fetch("/examples/george.mp3")).arrayBuffer());
      const out = audio.createMediaStreamDestination();
      const source = audio.createBufferSource();
      source.buffer = buffer;
      source.connect(out);
      source.start();
      window.tabEnded = new Promise(r => (source.onended = r));
      const screen = document.createElement("canvas").captureStream().getVideoTracks()[0];
      screen.getSettings = () => ({ displaySurface: "browser" });
      return new MediaStream([screen, ...out.stream.getAudioTracks()]);
    };
  });
  for (const detailed of [false, true]) {
    if (detailed) await page.evaluate(() => localStorage.setItem("td-metrics-v1", "on"));
    const capture = reports(page);
    await capture.ready;
    await page.goto("/health");
    await page.goto("/youtube#youtube=" + VIDEO_ID);
    await page.locator(".tab-guide summary").click();
    await page.locator("#yt-share").click();
    await expect(page.locator("#yt-finish")).toBeVisible();
    await page.evaluate(() => window.tabEnded);
    await page.locator("#yt-finish").click();
    await expect(page.locator("#tx-output")).toContainText(/lemons|bright|squeezed/i, { timeout: 180_000 });
    const words = contentWords(await page.locator("#tx-output").innerText());
    await settle(capture, page);
    const events = capture.events();
    checkEvents(events, { surface: "web", basic: !detailed, extraPrivate: words });
    const { starts, ends } = paired(events, "youtube");
    expect(starts.at(-1).action).toBe("tab");
    expect(ends.at(-1).action).toBe("ready");
    firstValueOf(events, "youtube", "first_words", "tab");
    if (detailed) await expectControls(capture, "youtube", ["extras.tab_guide", "extras.tab_choose", "extras.tab_finish"]);
    await page.unroute(/\/api\/(panel-)?events$/);
  }
});
