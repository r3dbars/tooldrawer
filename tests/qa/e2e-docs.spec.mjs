// End-to-end checks for the document tools: Redact, Extract, Searchable PDF,
// Fill Forms, Handwriting, Find Source, Private Copy and Missing Receipts.
//
// Each tool runs twice, as a website page and as an MCP App card in a
// simulated ChatGPT host. Every run uses synthetic files made here with
// fictional names. A run first checks the default basic diagnostics (no
// opt-in), then opts in to detailed reports, presses every catalog control
// the tool owns, runs the job to completion and checks the exported file.
//
// Locally (default) the card gets a signed reporting ticket from the real
// Worker running in memory, and every captured batch goes through the real
// collector code in memory. Nothing reaches PostHog or Sentry.
//
// With E2E_PROD=1 (tests/qa/e2e-prod.config.mjs) or E2E_TARGET=prod the same
// flows run against https://tooldrawer.app with X-ToolDrawer-Probe: audit on
// every report and MCP call, so the events land in PostHog as release=local
// with audit_release set to the deployed commit.
// E2E_LOG=<file> writes the sent event IDs for a later PostHog lookup.
import { readFile, appendFile } from "node:fs/promises";
import { test, expect, rpc, localMedia, holdable } from "./fixture.mjs";
import { intercepted, withoutAuditMark } from "./capture-metrics.mjs";
import { validEvent } from "../../src/worker/observability.js";
import { BASIC_FIELD_SET, basicEvent } from "../../src/telemetry/basic.js";

const PROD = process.env.E2E_PROD === "1" || process.env.E2E_TARGET === "prod";
const SITE = "https://tooldrawer.app";
const AUDIT = { "X-ToolDrawer-Probe": "audit", "X-ToolDrawer-QA-Run": process.env.QA_RUN };

// Fictional content only. None of these may appear in any report.
const PRIVATE = ["Quenby", "Marisol", "Wrenfield", "Tobias", "Ashdale", "Corwin", "Varnum", "Elspeth", "Pemberly",
  "Lantern", "Thornquill", "Odessa", "Bramblewick", "Halloran", "ferry", "Wendeline", "Orsk", "Corbel", "Larkspur",
  "Fenwick", "Quillon", "zq-", "example.net", "example.org", "example.com",
  "Bread and butter", "tide gauge", "blob:", "data:"];

test.skip(PROD && !!process.env.CI, "Production probes run by hand only");

// ---------------------------------------------------------------- reports

// Every report body the page sends, with the collector's answer. Locally the
// real collector runs in memory; in production the batch is delivered for real.
async function reportSink() {
  const sent = [], bodies = [];
  let worker;
  if (!PROD) worker = await memoryWorker();
  async function deliver(route, card) {
    const req = route.request();
    if (req.method() !== "POST") return route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*",
      "access-control-allow-methods": "POST", "access-control-allow-headers": "content-type" } });
    intercepted.add(req);
    const body = req.postData() || "";
    bodies.push(body);
    const payload = JSON.parse(body);
    const events = card ? payload.events : payload;
    const headers = card ? { "content-type": "text/plain", origin: "null" }
      : { "content-type": "application/json", origin: SITE };
    let status, accepted;
    if (PROD) {
      // A real delivery to the production collector, tagged as an audit probe.
      // Every probe shares one address, so wait out the rate limit like a client would.
      for (let attempt = 0; attempt < 6; attempt++) {
        const res = await fetch(SITE + (card ? "/api/panel-events" : "/api/events"), {
          method: "POST", body, headers: { ...headers, ...AUDIT, "user-agent": req.headers()["user-agent"] || "e2e" } });
        status = res.status;
        accepted = Number(res.headers.get("x-accepted-events"));
        if (status !== 429) break;
        await new Promise(r => setTimeout(r, 5000 * (attempt + 1)));
      }
    } else {
      const res = await worker.post(card ? "/api/panel-events" : "/api/events", payload, headers);
      status = res.status;
      accepted = Number(res.headers.get("x-accepted-events"));
    }
    // The reply below carries no probe header, so the page should not mark
    // events. If it ever does, check the mark and read events without it.
    for (const e of events) sent.push(withoutAuditMark(e, PROD));
    sent.statuses.push({ status, accepted, count: events.length, card });
    return route.fulfill({ status, headers: { "access-control-allow-origin": "*" } });
  }
  sent.statuses = [];
  return { events: sent, bodies, worker, deliver };
}

// Simulated hosts only. Run the real Worker in process and keep its replies
// and vendor-bound rows in memory, so nothing reaches PostHog or a collector.
async function memoryWorker() {
  const { default: worker } = await import("../../src/worker/index.js");
  const env = { RELEASE_SHA: "a".repeat(40), APP_METRICS: "on", MCP_POSTHOG: "on",
    MCP_SESSION_KEY: "ab".repeat(32), POSTHOG_REGION: "us", POSTHOG_PROJECT_TOKEN: "synthetic",
    EVENT_LIMIT: { limit: async () => ({ success: true }) },
    PANEL_ORIGINS: "https://tooldrawer-app.web-sandbox.oaiusercontent.com" };
  env.SENTRY_DSN = "https://" + "a".repeat(32) + "@o1.ingest.sentry.io/1";
  const rows = [], errors = [];
  async function post(path, body, headers = {}) {
    const jobs = [], previous = globalThis.fetch;
    try {
      globalThis.fetch = async (url, opts) => {
        if (url === "https://o1.ingest.sentry.io/api/1/envelope/") {
          errors.push(JSON.parse(opts.body.split("\n")[2]));
          return new Response();
        }
        if (url !== "https://us.i.posthog.com/batch/") throw Error("Unexpected sink");
        for (const event of JSON.parse(opts.body).batch) rows.push(event);
        return new Response();
      };
      const res = await worker.fetch(new Request(SITE + path, { method: "POST",
        headers: { "content-type": "application/json", origin: env.PANEL_ORIGINS, "user-agent": "OpenAI", ...headers },
        body: JSON.stringify(body) }), env, { waitUntil: task => jobs.push(task) });
      await Promise.all(jobs);
      return res;
    } finally { globalThis.fetch = previous; }
  }
  return { rows, errors, post };
}

// A tools/call result the way the host receives it, with its reporting ticket.
async function callTool(request, sink, name, args = {}) {
  const message = { jsonrpc: "2.0", id: crypto.randomUUID(), method: "tools/call", params: { name, arguments: args } };
  if (PROD) {
    const res = await request.post(SITE + "/mcp", { headers: { ...AUDIT, "User-Agent": "openai-e2e-audit" }, data: message });
    expect(res.ok()).toBe(true);
    const body = await res.json();
    expect(body.error, name).toBeUndefined();
    return body.result;
  }
  const res = await sink.worker.post("/mcp", message);
  return (await res.json()).result;
}

async function mcp(request, method, params = {}) {
  if (!PROD) return rpc(request, method, params, { "User-Agent": "ChatGPT-local-QA" });
  const res = await request.post(SITE + "/mcp", { headers: { ...AUDIT, "User-Agent": "openai-e2e-audit" },
    data: { jsonrpc: "2.0", id: 1, method, params } });
  expect(res.ok()).toBe(true);
  return (await res.json()).result;
}

// ---------------------------------------------------------------- surfaces

const base = () => PROD ? SITE : test.info().project.use.baseURL;

// Production pages also carry the CDN's own page beacon. It is not ToolDrawer
// telemetry; keep it out of these probes.
async function noBeacon(page) {
  if (PROD) await page.route(/\/cdn-cgi\/rum/, route => (intercepted.add(route.request()), route.abort()));
}

async function openWeb(page, sink, id) {
  await noBeacon(page);
  await holdable(page);
  await page.route(/\/api\/events$/, route => sink.deliver(route, false));
  await page.goto(base() + "/" + id);
  const root = page.locator(`main[data-panel="${id}"]`);
  await expect(root.locator("button.pick")).toBeVisible();
  return ui(page, page, root, "web", id);
}

// The web page reloads with detailed reports on, as after opting in at /privacy.
async function detailedWeb(u) {
  await u.page.evaluate(() => localStorage.setItem("td-metrics-v1", "on"));
  await u.page.reload();
  await expect(u.root.locator("button.pick")).toBeVisible();
}

// A simulated ChatGPT host: the real MCP resource in a frame, the bridge
// answered here, downloads and shared context kept in window.saves/sent.
async function openCard(page, request, sink, id, name) {
  await holdable(page);
  const { resources } = await mcp(request, "resources/list");
  const { contents } = await mcp(request, "resources/read", { uri: resources[0].uri });
  await page.goto(base() + "/health");
  await page.route("**/*", route => {
    if (!PROD) {
      const media = localMedia(route, { examples: true });
      if (media) return media;
    }
    const req = route.request();
    // Reports are handled below; nothing else from the card may write to the site.
    if (new URL(req.url()).hostname === "tooldrawer.app" && !["GET", "HEAD"].includes(req.method())) return route.abort();
    return route.fallback();
  });
  await page.route(/^https:\/\/tooldrawer\.app\/api\/panel-events$/, route => sink.deliver(route, true));
  await page.route(/^https:\/\/tooldrawer\.app\/api\/events$/, route => sink.deliver(route, false));
  await page.setContent(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
    <style>body{margin:0}iframe{display:block;width:100%;height:100vh;border:0}</style><iframe></iframe>`);
  await page.evaluate(html => {
    const frame = document.querySelector("iframe");
    Object.assign(window, { methods: [], saves: [], sent: [] });
    window.addEventListener("message", event => {
      if (event.source !== frame.contentWindow || event.data?.jsonrpc !== "2.0") return;
      const { method, params, id } = event.data;
      window.methods.push(method);
      if (method === "ui/download-file") window.saves.push(params.contents[0].resource);
      // A run outcome (labels only) is kept apart from what the person shared.
      if (method === "ui/update-model-context") (params?._meta?.["tooldrawer/run-outcome"] ? (window.outcomes ||= []) : window.sent).push(params);
      if (id == null) return;
      const result = method === "ui/initialize" ? {
        protocolVersion: params.protocolVersion, hostInfo: { name: "ChatGPT", version: "1" },
        hostCapabilities: { updateModelContext: { structuredContent: {} }, downloadFile: {} }, hostContext: {},
      } : {};
      event.source.postMessage({ jsonrpc: "2.0", id, result }, "*");
    });
    frame.srcdoc = html;
  }, contents[0].text);
  await page.waitForFunction(() => window.methods.includes("ui/notifications/initialized"), null, { timeout: 15000 });
  const app = page.frameLocator("iframe");
  const u = ui(page, app, app.locator(`main[data-panel="${id}"]`), "panel", id);
  u.deliver = async () => {
    const result = await callTool(request, sink, name);
    expect(result._meta["tooldrawer/report"], "a signed reporting ticket").toBeTruthy();
    await page.evaluate(params => document.querySelector("iframe").contentWindow.postMessage({
      jsonrpc: "2.0", method: "ui/notifications/tool-result", params }, "*"), result);
    await expect(u.root).toBeVisible();
  };
  u.open = async () => {
    await app.locator("#toolSwitch").click();
    await app.locator("#drawerSearch").fill(id);
    await app.locator(`button.dr-item[data-tool="${id}"]`).click();
    await expect(u.root).toBeVisible();
  };
  await u.deliver();
  return u;
}

// Opt in to detailed card reports from the library, then return to the tool.
async function detailedCard(u) {
  // Every tool but Voice has the home button in its header.
  await u.app.getByRole("button", { name: "Open ToolDrawer home", exact: true }).click();
  await u.app.getByText("Device & privacy").click();
  const box = u.app.getByRole("checkbox", { name: /Share tool use/ });
  await expect(box).not.toBeChecked();
  await box.check();
  // A repeated, unchanged tool result leaves the person where they are, so
  // return through the tool switcher.
  await u.open();
}

function ui(page, app, root, surface, id) {
  return {
    page, app, root, surface, id,
    btn: (name) => root.getByRole("button", { name, exact: true }),
    async ready(timeout = 240_000) {
      await expect(root.locator("progress")).toBeHidden({ timeout });
    },
    async idle() {
      await this.ready();
      await expect(root.locator(".readout .note")).toHaveText("");
    },
    // Save through the browser download or the host's download bridge.
    async save(button) {
      if (surface === "web") {
        const pending = page.waitForEvent("download", { timeout: 120_000 });
        await button.click();
        const file = await pending;
        const out = { name: file.suggestedFilename(), bytes: await readFile(await file.path()) };
        // A saved file is not followed by an error message.
        await this.ready();
        await expect.soft(root.locator(".readout .note"), "message after a save").toHaveText("");
        return out;
      }
      const n = await page.evaluate(() => window.saves.length);
      await button.click();
      await app.getByRole("button", { name: "Save via chat app" }).click();
      await expect.poll(() => page.evaluate(() => window.saves.length), { timeout: 60_000 }).toBe(n + 1);
      const file = await page.evaluate(i => window.saves[i], n);
      await this.ready();
      await expect.soft(root.locator(".readout .note"), "message after a save").toHaveText("");
      return { name: decodeURIComponent(file.uri.split("/").pop()),
        bytes: file.blob ? Buffer.from(file.blob, "base64") : Buffer.from(file.text) };
    },
    async pick(files) {
      const chooser = page.waitForEvent("filechooser");
      await root.locator("button.pick").click();
      await (await chooser).setFiles(files);
    },
    async files(files) {
      await root.locator('input[type="file"]').setInputFiles(files);
    },
    // Commit a field edit the way a person does: type, then move focus away.
    async edit(locator, value) {
      await locator.click();
      await locator.fill(value);
      await locator.press("Tab");
    },
  };
}

// ---------------------------------------------------------------- inputs

// Synthetic files, rendered in a scratch page of the same browser.
async function scratch(page) {
  const helper = await page.context().newPage();
  // The scratch page never reports anything.
  await helper.route(/\/api\/(panel-)?events$/, r => r.fulfill({ status: 204 }));
  await noBeacon(helper);
  await helper.goto(base() + "/health");
  return helper;
}

async function printPdf(helper, pages) {
  await helper.setContent(`<style>@page { size: 612pt 300pt; margin: 0 }
    body { margin: 0; font: 30px/1.6 Arial } section { height: 300pt; padding: 40px 48px; box-sizing: border-box; break-after: page }</style>` +
    pages.map(lines => "<section>" + lines.map(l => "<div>" + l + "</div>").join("") + "</section>").join(""));
  return helper.pdf({ preferCSSPageSize: true });
}

async function textImage(helper, lines) {
  await helper.setContent(`<body style="margin:0"><div id="s" style="width:900px;padding:40px;background:#fff;color:#111;font:44px/1.5 Arial">` +
    lines.map(l => "<div>" + l + "</div>").join("") + "</div></body>");
  return helper.locator("#s").screenshot();
}

const PDFLIB = "https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/dist/pdf-lib.esm.min.js";
const PDFJS = "https://cdn.jsdelivr.net/npm/pdfjs-dist@5.4.624/build/";

async function fillableForm(helper, fields, title) {
  const b64 = await helper.evaluate(async ({ url, fields, title }) => {
    const { PDFDocument } = await import(url);
    const pdf = await PDFDocument.create(), page = pdf.addPage([612, 400]);
    page.drawText(title, { x: 50, y: 350 });
    fields.forEach((name, i) => {
      page.drawText(name, { x: 50, y: 300 - i * 70 });
      pdf.getForm().createTextField(name).addToPage(page, { x: 200, y: 290 - i * 70, width: 240, height: 28 });
    });
    const bytes = await pdf.save();
    return btoa(String.fromCharCode(...bytes));
  }, { url: PDFLIB, fields, title });
  return Buffer.from(b64, "base64");
}

async function formValues(helper, bytes) {
  return helper.evaluate(async ({ url, b64 }) => {
    const { PDFDocument } = await import(url);
    const pdf = await PDFDocument.load(Uint8Array.from(atob(b64), c => c.charCodeAt(0)));
    return Object.fromEntries(pdf.getForm().getFields().map(f => [f.getName(), f.getText?.() ?? null]));
  }, { url: PDFLIB, b64: bytes.toString("base64") });
}

// The text layer and rotation of each page, read with pdf.js.
async function pdfPages(helper, bytes) {
  return helper.evaluate(async ({ base, b64 }) => {
    const pdfjs = await import(base + "pdf.min.mjs");
    pdfjs.GlobalWorkerOptions.workerSrc = base + "pdf.worker.min.mjs";
    const doc = await pdfjs.getDocument({ data: Uint8Array.from(atob(b64), c => c.charCodeAt(0)) }).promise;
    const out = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const { items } = await page.getTextContent();
      const ops = await page.getOperatorList();
      out.push({ rotate: page.rotate, text: items.map(x => x.str).join(" "), images: ops.fnArray.filter(f => f === pdfjs.OPS.paintImageXObject).length });
    }
    return out;
  }, { base: PDFJS, b64: bytes.toString("base64") });
}

// Read a flattened file back with the site's own Extract tool (OCR), as a
// person would check that a redaction holds.
async function ocrBack(helper, file) {
  await helper.goto(base() + "/extract");
  const root = helper.locator('main[data-panel="extract"]');
  await root.locator('input[type="file"]').setInputFiles(file);
  const area = root.getByRole("textbox", { name: "Extracted text" });
  await expect(area).toBeVisible({ timeout: 240_000 });
  return area.inputValue();
}

// Stored (level 0) ZIP entries, as fflate writes them.
function unzip(buf) {
  const out = {};
  for (let i = 0; buf.readUInt32LE(i) === 0x04034b50;) {
    expect(buf.readUInt16LE(i + 8), "stored entry").toBe(0);
    const size = buf.readUInt32LE(i + 18), n = buf.readUInt16LE(i + 26), x = buf.readUInt16LE(i + 28);
    const name = buf.toString("utf8", i + 30, i + 30 + n), start = i + 30 + n + x;
    out[name] = buf.subarray(start, start + size);
    i = start + size;
  }
  return out;
}

const file = (name, mimeType, buffer) => ({ name, mimeType, buffer: Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer) });

// ---------------------------------------------------------------- telemetry checks

const CONTROLS = {
  redact: ["studio.pick", "studio.start_over", "studio.paste_edit", "studio.paste_continue",
    "documents.redact_word_pick", "documents.redact_word_mask", "documents.redact_tap", "documents.redact_drag",
    "documents.redact_undo", "documents.redact_box_add", "documents.redact_box_cancel", "documents.redact_box_place",
    "documents.redact_page_next", "documents.redact_page_prev", "documents.redact_reviewed", "documents.redact_export",
    "documents.redact_phrase_edit", "documents.redact_text_edit", "documents.redact_text_reset", "documents.redact_source_edit"],
  extract: ["studio.pick", "documents.extract_text_edit", "documents.quote_check_toggle", "documents.quote_check_edit",
    "documents.extract_to_redact", "documents.extract_to_voice", "host.handoff_tool", "host.handoff_voice",
    "studio.replace_keep", "studio.replace_accept"],
  "searchable-pdf": ["studio.pick", "studio.cancel", "image_tools.page_rotate", "workflow.move_up", "image_tools.pdf_save"],
  "fill-forms": ["studio.pick", "image_tools.forms_destination", "image_tools.forms_save"],
  handwriting: ["studio.sample", "image_tools.crop_top", "image_tools.crop_bottom", "image_tools.read_line", "workflow.result_edit"],
  "find-source": ["studio.pick", "text_tools.search_query_edit", "text_tools.search_words", "text_tools.search_select",
    "text_tools.search_view_page", "text_tools.search_related", "workflow.result_edit"],
  "private-copy": ["studio.paste_edit", "studio.paste_continue", "text_tools.private_names_edit", "text_tools.private_review",
    "workflow.review_gate", "workflow.result_edit", "text_tools.private_reply_edit", "text_tools.private_restore"],
  "missing-receipts": ["studio.pick", "studio.retry", "table_tools.receipts_status",
    "table_tools.receipts_save_exceptions", "table_tools.receipts_save_all"],
};
// Sending text to the chat exists only in a card.
const CARD_CONTROLS = { redact: ["host.send_context"], "private-copy": ["host.send_context"], extract: ["host.send_context"] };

const LABEL = /^[a-z0-9][a-z0-9_-]{0,39}$/;
function checkBasic(events, id, { kind } = {}) {
  const mine = events.filter(e => e.tool === id || e.event === "panel" || e.event === "page_viewed" || e.event === "host");
  expect(mine.length).toBeGreaterThan(0);
  for (const e of events) {
    expect(e.basic, JSON.stringify(e)).toBe(true);
    expect(basicEvent(e.event, e.action), e.event + "/" + e.action).toBe(true);
    for (const [k, v] of Object.entries(e)) {
      expect(BASIC_FIELD_SET.has(k), k).toBe(true);
      if (typeof v === "string" && !["err_name", "id", "visit", "view_id", "run"].includes(k)) expect(v, k).toMatch(LABEL);
    }
    expect(validEvent(structuredClone(e)), JSON.stringify(e)).toBe(true);
  }
  expect(events.some(e => e.event === "control" || e.event === "interaction")).toBe(false);
  pairing(events, id);
  const ttfv = events.filter(e => e.event === "ttfv" && e.tool === id);
  expect(ttfv.length, "time to first value").toBeGreaterThanOrEqual(1);
  expect(ttfv[0]).toMatchObject({ ttfv_ms: expect.any(Number), ttfv_stage: expect.stringMatching(/^(first_result|export_ready)$/),
    input_kind: kind ?? expect.any(String) });
  expect(ttfv[0].action).toBe(ttfv[0].ttfv_stage);
  expect(ttfv[0].ttfv_ms).toBeGreaterThanOrEqual(0);
  expect(events.some(e => e.event === "tool_opened" && e.tool === id)).toBe(true);
}

// Every run that started has exactly one ending with the same run ID.
function pairing(events, id) {
  const starts = events.filter(e => e.event === "run_started" && e.tool === id);
  expect(starts.length, "runs started").toBeGreaterThan(0);
  for (const s of starts) {
    const ends = events.filter(e => e.event === "run_finished" && e.run === s.run);
    expect(ends, "one ending for run " + s.run).toHaveLength(1);
    expect(ends[0].tool).toBe(id);
  }
}

function checkDetailed(events, u) {
  for (const e of events) expect(validEvent(structuredClone(e)), JSON.stringify(e)).toBe(true);
  const detailed = events.filter(e => !e.basic);
  expect(detailed.length).toBeGreaterThan(0);
  const seen = new Set(detailed.filter(e => e.event === "control").map(e => e.action));
  const want = [...CONTROLS[u.id], ...(u.surface === "panel" ? CARD_CONTROLS[u.id] ?? [] : [])];
  const missing = want.filter(c => !seen.has(c));
  expect(missing, "controls pressed but not reported").toEqual([]);
  // Handoffs and the replace dialog belong to the receiving tool.
  for (const e of detailed.filter(e => e.event === "control" && want.includes(e.action) &&
      !e.action.startsWith("host.") && !e.action.startsWith("studio.replace_")))
    expect(e.tool, e.action).toBe(u.id);
  pairing(detailed, u.id);
}

function noLeaks(sink) {
  const bodies = sink.bodies.join("\n");
  const all = bodies + JSON.stringify(sink.worker?.rows ?? []) + JSON.stringify(sink.worker?.errors ?? []);
  for (const word of PRIVATE) expect(all.toLowerCase(), "report contains " + word).not.toContain(word.toLowerCase());
  expect(bodies).not.toMatch(/https?:\/\//);
  // File names: any extension of a file a test chose (control IDs like image_tools.pdf_save are fine).
  expect(all).not.toMatch(/\.(pdf|csv|txt|png|zip)\b/i);
  for (const s of sink.events.statuses) {
    expect(s.status, JSON.stringify(s)).toBe(202);
    expect(s.accepted, JSON.stringify(s)).toBe(s.count);
  }
}

async function settle(sink, until) {
  await expect.poll(() => until(sink.events), { timeout: 30_000 }).toBe(true);
}

// One JSON line per finished test: the IDs of every event it sent. A failed
// test restarts the worker, so append rather than collect.
async function keep(sink, title) {
  if (!process.env.E2E_LOG) return;
  const events = sink.events.map(e => ({ id: e.id, event: e.event, action: e.action, tool: e.tool, basic: !!e.basic, surface: e.surface }));
  await appendFile(process.env.E2E_LOG, JSON.stringify({ title, events }) + "\n");
}

// ---------------------------------------------------------------- tool flows

const tools = {
  // ---- Redact: text first (basic), then a two-page scan (detailed).
  redact: {
    mcp: "redact", kind: "paste",
    async basic(u) {
      const paste = u.root.getByRole("textbox", { name: "Or paste text to redact…" });
      await paste.fill("Send the lease to Corwin Ashdale at corwin.ashdale@example.org or 415-555-0186.");
      await u.btn("Review text").click();
      await expect(u.root.getByRole("textbox", { name: "Review redacted text" })).toHaveValue(/\[redacted\]/);
    },
    async detailed(u, helper) {
      // Text review: every edit field and the reset.
      await fresh(u);
      const paste = u.root.getByRole("textbox", { name: "Or paste text to redact…" });
      await u.edit(paste, "Send the lease to Corwin Ashdale at corwin.ashdale@example.org or 415-555-0186.");
      await u.btn("Review text").click();
      const result = u.root.getByRole("textbox", { name: "Review redacted text" });
      await expect(result).toHaveValue(/\[redacted\]/);
      await u.edit(u.root.getByRole("textbox", { name: "Name or phrase to hide" }), "Ashdale, Corwin");
      await expect(result).not.toHaveValue(/Ashdale|Corwin|example\.org|555-0186/);
      await u.edit(result, (await result.inputValue()) + " Reviewed.");
      await u.btn("Reset manual edits").click();
      await expect(result).not.toHaveValue(/Reviewed\./);
      const source = u.root.getByRole("textbox", { name: "Original text" });
      await u.edit(source, (await source.inputValue()) + " Keep the receipt.");
      await expect(result).toHaveValue(/Keep the receipt\./);
      await u.btn("Copy").click();
      await expect(u.btn("Copied")).toBeVisible();
      const txt = await u.save(u.btn("Save TXT"));
      expect(txt.name).toBe("redacted.txt");
      expect(txt.bytes.toString()).not.toMatch(/Ashdale|Corwin|example\.org|0186/);
      expect.soft(txt.bytes.toString(), "masks keep word spacing")
        .toMatch(/^Send the lease to \[redacted\] \[redacted\] at \[redacted\] or \[redacted\]\. Keep the receipt\.$/);
      if (u.surface === "panel") {
        await u.btn("Send to chat").click();
        await expect.poll(() => u.page.evaluate(() => window.sent.length)).toBe(1);
        const shared = await u.page.evaluate(() => window.sent[0].structuredContent.text);
        expect(shared).not.toMatch(/Ashdale|Corwin|example\.org/);
      }
      await u.btn("Start over").click();

      // A two-page scan: words, tap, drag, keyboard box, undo, pages, review, export.
      const pdf = await printPdf(helper, [
        ["Invoice for Marisol Quenby", "Email marisol.quenby@example.net", "Balance due on Friday"],
        ["Field notes from Tobias Wrenfield", "Gate code changes weekly"],
      ]);
      await u.pick([file("zq-invoice.pdf", "application/pdf", pdf)]);
      await u.idle();
      const pick = u.root.getByLabel("Detected word");
      const mask = u.root.getByRole("checkbox", { name: "Mask this word" });
      const canvas = u.root.locator("canvas.redaction");
      const choose = async (word) => {
        const index = await pick.evaluate((s, w) => [...s.options].findIndex(o => o.text.includes(w)), word);
        expect(index, word).toBeGreaterThanOrEqual(0);
        await pick.focus();
        // Type the word's number, as a person jumps through a long list. Let
        // the browser's type-ahead buffer clear first.
        await u.page.waitForTimeout(1200);
        await pick.pressSequentially(String(index + 1));
        await expect.poll(() => pick.evaluate(s => s.selectedIndex)).toBe(index);
      };
      // Tap the word "Marisol" where the picker outlines it.
      await choose("Marisol");
      const mark = await u.root.locator(".mask-mark").boundingBox();
      await u.page.mouse.click(mark.x + mark.width / 2, mark.y + mark.height / 2);
      await choose("Quenby");
      await mask.check();
      await u.btn("Undo mask").click();
      await expect(mask).not.toBeChecked();
      await mask.check();
      // Drag a mask over the last line.
      const box = await canvas.boundingBox();
      await u.page.mouse.move(box.x + box.width * 0.05, box.y + box.height * 0.62);
      await u.page.mouse.down();
      await u.page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.7, { steps: 6 });
      await u.page.mouse.up();
      // Keyboard box: cancel one, place one.
      await u.btn("Add box").click();
      await expect(canvas).toBeFocused();
      await canvas.press("Escape");
      await u.btn("Add box").click();
      await canvas.press("ArrowDown");
      await canvas.press("Enter");
      await u.btn("Next").click();
      await choose("Wrenfield");
      await mask.check();
      await u.btn("Previous").click();
      await u.btn("Next").click();
      const reviewed = u.root.getByRole("checkbox", { name: /I reviewed every page/ });
      await reviewed.check();
      const out = await u.save(u.btn("Save flattened PDF"));
      expect(out.name).toBe("redacted.pdf");
      expect(out.bytes.toString("latin1", 0, 5)).toBe("%PDF-");
      // Flattened: no text layer or fonts survive, only one image per page.
      const pages = await pdfPages(helper, out.bytes);
      expect(pages).toHaveLength(2);
      for (const p of pages) expect(p).toMatchObject({ text: "", images: 1 });
      expect(out.bytes.toString("latin1")).not.toMatch(/\/Font|Quenby|Wrenfield/);
      // Read the pixels back with OCR: masked words are gone, the rest remain.
      const text = await ocrBack(helper, file("check.pdf", "application/pdf", out.bytes));
      expect(text).toMatch(/Invoice/);
      expect(text).toMatch(/notes/i);
      expect(text).not.toMatch(/Quenby|Marisol|Wrenfield|example\.net/i);
    },
  },

  // ---- Extract: a PDF with a text layer.
  extract: {
    mcp: "extract", kind: "file",
    async basic(u, helper) {
      u.pdf = await printPdf(helper, [["Harbor survey by Elspeth Varnum", "The tide gauge read four meters at dawn."]]);
      await u.files([file("zq-survey.pdf", "application/pdf", u.pdf)]);
      await expect(u.root.getByRole("textbox", { name: "Extracted text" })).toHaveValue(/Elspeth Varnum/, { timeout: 120_000 });
    },
    async detailed(u, helper) {
      await fresh(u);
      await u.pick([file("zq-survey.pdf", "application/pdf", u.pdf)]);
      const area = u.root.getByRole("textbox", { name: "Extracted text" });
      await expect(area).toHaveValue(/Harbor survey by Elspeth Varnum/, { timeout: 120_000 });
      await u.edit(area, (await area.inputValue()) + "\nChecked against the logbook.");
      await u.root.getByText("Check a quote").click();
      const quote = u.root.getByRole("textbox", { name: "Quote to check" });
      await u.edit(quote, "tide gauge read four meters");
      await expect(u.root.locator(".quote-result")).toHaveText("Exact match");
      const txt = await u.save(u.btn("Save TXT"));
      expect(txt.name).toBe("extracted.txt");
      expect(txt.bytes.toString()).toMatch(/Harbor survey by Elspeth Varnum[\s\S]*tide gauge read four meters at dawn\.[\s\S]*Checked against the logbook\.$/);
      if (u.surface === "panel") {
        await u.btn("Send to chat").click();
        await expect.poll(() => u.page.evaluate(() => window.sent.length)).toBe(1);
      }
      // Hand the text to Redact: fresh, then over an open review (keep, then replace).
      const redact = u.app.locator('main[data-panel="redact"]');
      await u.btn("Redact").click();
      await expect(redact).toBeVisible();
      const paste = redact.getByRole("textbox", { name: "Or paste text to redact…" });
      await expect(paste).toHaveValue(/Elspeth Varnum/);
      await redact.getByRole("button", { name: "Review text", exact: true }).click();
      await expect(redact.getByRole("textbox", { name: "Review redacted text" })).toBeVisible();
      await back(u);
      await u.btn("Redact").click();
      await u.app.getByRole("dialog").getByRole("button", { name: "Keep current" }).click();
      await expect(redact.getByRole("textbox", { name: "Review redacted text" })).toBeVisible();
      await back(u);
      await u.btn("Redact").click();
      await u.app.getByRole("dialog").getByRole("button", { name: "Replace document" }).click();
      await expect(paste).toHaveValue(/Checked against the logbook\./);
      await back(u);
      await u.btn("Text to Speech").click();
      await expect(u.app.locator("#v-playBtn")).toBeVisible();
    },
  },

  // ---- Searchable PDF: two scans, cancel, rotate, reorder, save.
  "searchable-pdf": {
    mcp: "searchable_pdf", kind: "file",
    async basic(u, helper) {
      u.scans = [
        file("zq-scan-1.png", "image/png", await textImage(helper, ["Lantern inventory for Pemberly Dock"])),
        file("zq-scan-2.png", "image/png", await textImage(helper, ["Rope count twelve coils"])),
      ];
      await u.files(u.scans);
      await u.idle();
      await expect(u.btn("Save PDF")).toBeVisible();
    },
    async detailed(u, helper) {
      await fresh(u);
      // A long batch, stopped while it reads. Hold the first decode so the
      // batch is still busy when Cancel lands.
      await u.root.evaluate(() => (window.__decodeDelay = 2500));
      await u.pick(Array.from({ length: 12 }, (_, i) => ({ ...u.scans[i % 2], name: "zq-batch-" + i + ".png" })));
      await u.btn("Cancel").click({ timeout: 5000 });
      await expect(u.root.locator(".readout .note")).toHaveText(/Stopped/);
      await u.pick(u.scans);
      await u.idle();
      const cards = u.root.locator(".wf-card");
      await expect(cards).toHaveCount(2);
      await cards.nth(1).getByRole("button", { name: "Move up" }).click();
      await expect(cards.first()).toContainText("zq-scan-2.png");
      await cards.nth(1).getByRole("button", { name: "Rotate" }).click();
      await expect(cards.nth(1)).toContainText("90°");
      const out = await u.save(u.btn("Save PDF"));
      expect(out.name).toBe("searchable.pdf");
      const pages = await pdfPages(helper, out.bytes);
      expect(pages.map(p => p.rotate)).toEqual([0, 90]);
      expect(pages[0].text).toMatch(/Rope/);
      expect(pages[0].text).toMatch(/coils/);
      expect(pages[1].text).toMatch(/Lantern/);
      expect(pages[1].text).toMatch(/inventory/);
      for (const p of pages) expect(p.images).toBe(1);
    },
    after(events) {
      expect(events.filter(e => e.event === "run_finished" && e.tool === "searchable-pdf").map(e => e.action))
        .toEqual(["cancelled", "step_complete", "step_complete"]);
    },
  },

  // ---- Fill Forms: two fillable PDFs, one answer to several destinations.
  "fill-forms": {
    mcp: "fill_forms", kind: "file",
    async basic(u, helper) {
      u.forms = [
        file("zq-intake-a.pdf", "application/pdf", await fillableForm(helper, ["Full name", "City"], "Intake A")),
        file("zq-intake-b.pdf", "application/pdf", await fillableForm(helper, ["Full name", "City"], "Intake B")),
      ];
      await u.files(u.forms);
      await u.idle();
      await expect(u.btn("Save filled forms")).toBeDisabled();
    },
    async detailed(u, helper) {
      await fresh(u);
      await u.pick(u.forms);
      await u.idle();
      const card = name => u.root.locator(".wf-card").filter({ hasText: name });
      await card("Full name").locator(".wf-input").fill("Odessa Thornquill");
      await card("City").locator(".wf-input").fill("Bramblewick");
      for (const name of ["Full name", "City"]) for (const box of await card(name).getByRole("checkbox").all()) await box.check();
      // Leave one destination unchecked: it must keep its original value.
      await card("City").getByRole("checkbox").last().uncheck();
      const out = await u.save(u.btn("Save filled forms"));
      expect(out.name).toBe("filled.zip");
      const entries = unzip(out.bytes);
      expect(Object.keys(entries)).toEqual(["filled-1.pdf", "filled-2.pdf"]);
      expect(await formValues(helper, entries["filled-1.pdf"])).toEqual({ "Full name": "Odessa Thornquill", City: "Bramblewick" });
      expect(await formValues(helper, entries["filled-2.pdf"])).toEqual({ "Full name": "Odessa Thornquill", City: null });
    },
  },

  // ---- Handwriting: crop to one line and read it.
  handwriting: {
    mcp: "handwriting", kind: "sample",
    async basic(u) {
      await u.btn("Try a sample").click();
      await u.idle();
      await expect(u.btn("Read line")).toBeEnabled();
    },
    async detailed(u) {
      await fresh(u);
      await u.btn("Try a sample").click();
      await u.idle();
      const top = u.root.getByRole("slider", { name: "Top" }), bottom = u.root.getByRole("slider", { name: "Bottom" });
      await top.focus();
      await top.press("ArrowRight");
      await bottom.focus();
      await bottom.press("ArrowLeft");
      await u.btn("Read line").click();
      await u.idle();
      const area = u.root.getByRole("textbox", { name: "Review result" });
      await expect(area).toHaveValue("Bread and butter");
      await u.edit(area, "Bread and butter (note)");
      const txt = await u.save(u.btn("Save TXT"));
      expect(txt.bytes.toString()).toBe("Bread and butter (note)");
    },
  },

  // ---- Find Source: a text note and a PDF page, words and related wording.
  "find-source": {
    mcp: "find_source", kind: "file",
    async basic(u, helper) {
      u.docs = [
        file("zq-harbor-notes.txt", "text/plain", "The ferry schedule changed in March. Tickets now cost nine dollars for Halloran Quay."),
        file("zq-ledger.pdf", "application/pdf", await printPdf(helper, [["Dock fees for the ferry rose to twelve dollars."]])),
      ];
      await u.files(u.docs);
      await u.idle();
      await expect(u.root.getByRole("textbox", { name: "Search for words or ask a question" })).toBeVisible();
    },
    async detailed(u) {
      await fresh(u);
      await u.pick(u.docs);
      await u.idle();
      const query = u.root.getByRole("textbox", { name: "Search for words or ask a question" });
      await u.edit(query, "ferry dollars");
      await u.btn("Search").click();
      await u.idle();
      const hits = u.root.locator(".wf-list .wf-card");
      await expect(hits).toHaveCount(2);
      await u.root.getByRole("button", { name: "View source page" }).click();
      await u.idle();
      await expect(u.root.locator(".wf-card img.wf-preview")).toHaveCount(1);
      await hits.filter({ hasText: "Halloran" }).getByRole("checkbox").check();
      const area = u.root.getByRole("textbox", { name: "Review result" });
      await expect(area).toHaveValue(/zq-harbor-notes\.txt\nThe ferry schedule changed in March/);
      await u.edit(area, (await area.inputValue()) + "\nSource checked.");
      const txt = await u.save(u.btn("Save TXT"));
      expect(txt.bytes.toString()).toMatch(/Tickets now cost nine dollars for Halloran Quay\.\nSource checked\.$/);
      await u.btn("Related wording").click();
      await u.idle();
      await expect(u.root.locator(".wf-list > .note").first()).toBeVisible();
    },
  },

  // ---- Private Copy: pasted text, names, review gate, restore.
  "private-copy": {
    mcp: "private_copy", kind: "paste",
    text: "Ask Wendeline Orsk to email wendeline.orsk@example.com about the Corbel lease. Wendeline signs on Friday.",
    async basic(u) {
      await u.root.getByRole("textbox", { name: "Or paste the source text…" }).fill(this.text);
      await u.btn("Continue").click();
      await u.idle();
      await expect(u.btn("Review replacements")).toBeVisible();
    },
    async detailed(u) {
      await fresh(u);
      await u.edit(u.root.getByRole("textbox", { name: "Or paste the source text…" }), this.text);
      await u.btn("Continue").click();
      await u.idle();
      const names = u.root.getByRole("textbox", { name: "Names to hide, one per line" });
      const detected = (await names.inputValue()).split("\n").filter(Boolean);
      await u.edit(names, [...new Set([...detected, "Wendeline Orsk", "Wendeline", "Corbel"])].join("\n"));
      await u.btn("Review replacements").click();
      const area = u.root.locator(".wf-report .paper");
      await expect(area).not.toHaveValue(/Wendeline|Orsk|Corbel|example\.com/);
      const gate = u.root.getByRole("checkbox", { name: "I checked this copy for private details" });
      await expect(u.btn("Save TXT")).toBeDisabled();
      await u.edit(area, (await area.inputValue()) + " Thanks.");
      await gate.check();
      const txt = (await u.save(u.btn("Save TXT"))).bytes.toString();
      expect(txt).toMatch(/\[Private \d+\]/);
      expect(txt).not.toMatch(/Wendeline|Orsk|Corbel|example\.com/);
      expect(txt).toMatch(/Thanks\.$/);
      if (u.surface === "panel") {
        await u.btn("Send to chat").click();
        await expect.poll(() => u.page.evaluate(() => window.sent.length)).toBe(1);
        expect(await u.page.evaluate(() => window.sent[0].structuredContent.text)).toBe(txt);
      }
      const reply = u.root.getByRole("textbox", { name: "Paste the rewritten reply here" });
      await u.edit(reply, "Reply: " + txt);
      await u.btn("Restore names locally").click();
      await expect(reply).toHaveValue(/Wendeline/);
      await expect(reply).toHaveValue(/wendeline\.orsk@example\.com/);
      await expect(reply).not.toHaveValue(/\[Private \d+\]/);
    },
  },

  // ---- Missing Receipts: a forced failure, retry, then a statement and receipts.
  "missing-receipts": {
    mcp: "missing_receipts", kind: "file",
    statement: "Date,Merchant,Amount\n12/11/2026,Larkspur Market,32.95\n12/12/2026,Fenwick Books,14.00\n12/13/2026,Quillon Hardware,8.50\n",
    inputs() {
      return [
        file("zq-statement.csv", "text/csv", this.statement),
        file("zq-larkspur.txt", "text/plain", "Larkspur Market\n12/11/2026\nTotal $32.95"),
        file("zq-fenwick.txt", "text/plain", "Fenwick Books\n12/12/2026\nTotal $14.00"),
      ];
    },
    async basic(u) {
      await u.files(this.inputs());
      await u.idle();
      await expect(u.root.getByRole("combobox", { name: "Match status" })).toHaveCount(3);
    },
    async detailed(u) {
      await fresh(u);
      // Only the statement: the tool asks for receipts too.
      await u.pick([file("zq-statement.csv", "text/csv", this.statement)]);
      await u.ready();
      await expect(u.root.locator(".readout .note")).toHaveText("Choose one CSV and the receipt files together.");
      await u.btn("Retry").click();
      await u.ready();
      await expect(u.root.locator(".readout .note")).toHaveText("Choose one CSV and the receipt files together.");
      await u.pick(this.inputs());
      await u.idle();
      const status = u.root.getByRole("combobox", { name: "Match status" });
      await expect(status).toHaveCount(3);
      expect(await status.evaluateAll(s => s.map(x => x.value))).toEqual(["Matched", "Matched", "Missing"]);
      await status.nth(1).selectOption("Review");
      const exceptions = await u.save(u.btn("Save exceptions"));
      expect(exceptions.name).toBe("exceptions.csv");
      const rows = exceptions.bytes.toString().replace(/^﻿/, "").trim().split(/\r?\n/);
      expect(rows).toEqual([
        '"Status","Date","Merchant","Amount","Possible receipts"',
        '"Review","12/12/2026","Fenwick Books","14.00","zq-fenwick.txt"',
        '"Missing","12/13/2026","Quillon Hardware","8.50",""',
      ]);
      const all = await u.save(u.btn("Save all"));
      expect(all.bytes.toString().trim().split(/\r?\n/)).toHaveLength(4);
      expect(all.bytes.toString()).toContain('"Matched","12/11/2026","Larkspur Market","32.95","zq-larkspur.txt"');
    },
    after(events) {
      // Two failed attempts, the retry linked to the first, then the real job.
      const runs = events.filter(e => e.event === "run_started" && e.tool === "missing-receipts");
      const ends = runs.map(r => events.find(e => e.event === "run_finished" && e.run === r.run).action);
      expect(ends).toEqual(["failed", "failed", "step_complete"]);
      expect(runs[1].retry_of).toBe(runs[0].run);
      const errors = events.filter(e => e.event === "error" && e.tool === "missing-receipts");
      expect(errors).toHaveLength(1); // the identical retry failure within 2 s is folded
      expect(errors[0]).toMatchObject({ action: "input_read", err_code: "empty_input" });
    },
  },
};

// A card keeps the basic-phase result; a reloaded page starts fresh.
async function fresh(u) {
  if (await u.btn("Start over").isVisible()) await u.btn("Start over").click();
  await expect(u.root.locator("button.pick")).toBeVisible();
}

// Return to the previous tool after a handoff.
async function back(u) {
  if (u.surface === "web") await u.page.goBack();
  else await u.open();
  await expect(u.root).toBeVisible();
}

for (const [id, flow] of Object.entries(tools)) for (const surface of ["web", "panel"]) {
  test(`@e2e @telemetry @${id} ${surface}: basic by default, every control reported, real export`, async ({ page, request }) => {
    test.setTimeout(PROD ? 900_000 : 600_000);
    const sink = await reportSink();
    const helper = await scratch(page);
    const u = surface === "web" ? await openWeb(page, sink, id) : await openCard(page, request, sink, id, flow.mcp);
    if (surface === "panel") await expect(u.app.getByText("Card diagnostics · on", { exact: true })).toBeVisible();

    // 1. Nobody opted in: the first job reports basic diagnostics only.
    await flow.basic(u, helper);
    await settle(sink, events => events.some(e => e.event === "ttfv" && e.tool === id) &&
      events.filter(e => e.event === "run_started" && e.tool === id).length > 0 &&
      events.filter(e => e.event === "run_started").every(s => events.some(e => e.event === "run_finished" && e.run === s.run)));
    const basic = sink.events.slice();
    checkBasic(basic, id, { kind: flow.kind });
    if (surface === "panel") {
      const steps = basic.filter(e => e.event === "panel").map(e => e.action);
      for (const step of ["mount", "mode", "handshake_ok"]) expect(steps).toContain(step);
      expect(basic.some(e => e.event === "host" && e.action === "connected")).toBe(true);
    }

    // 2. Detailed reports: every control the tool owns, the job, the file.
    if (surface === "web") await detailedWeb(u);
    else await detailedCard(u);
    const from = sink.events.length;
    await flow.detailed(u, helper);
    // The one-tap vote under the latest result, where the tool is still in view.
    const helpful = u.root.locator(".td-feedback").getByRole("button", { name: "Helpful", exact: true });
    const voted = await helpful.isVisible();
    if (voted) await helpful.click();
    await settle(sink, events => {
      const later = events.slice(from), seen = new Set(later.filter(e => e.event === "control").map(e => e.action));
      return CONTROLS[id].every(c => seen.has(c)) && later.filter(e => e.event === "run_started")
        .every(s => later.some(e => e.event === "run_finished" && e.run === s.run));
    });
    checkDetailed(sink.events.slice(from), u);
    flow.after?.(sink.events.slice(from));
    if (voted) await settle(sink, events => events.slice(from).some(e => e.event === "feedback" && e.action === "helpful" && e.tool === id && e.run));
    if (id === "redact") expect(sink.events.slice(from).some(e => e.event === "action_taken" && e.action === "copied")).toBe(true);
    noLeaks(sink);
    await keep(sink, test.info().title);
    await helper.close();
  });
}

// ---------------------------------------------------------------- split addresses

// OCR reads "marisol.quenby@" as "marisol. quenby@", and a line can wrap after
// "tobias.". The text review and the exported scan hide every part of the
// address; plain sentences with periods stay as they are.
for (const surface of ["web", "panel"]) {
  test(`@e2e @redact ${surface}: an address split by OCR or a line wrap is masked whole`, async ({ page, request }) => {
    test.setTimeout(PROD ? 900_000 : 600_000);
    const sink = await reportSink();
    const helper = await scratch(page);
    const u = surface === "web" ? await openWeb(page, sink, "redact") : await openCard(page, request, sink, "redact", "redact");

    const paste = u.root.getByRole("textbox", { name: "Or paste text to redact…" });
    await u.edit(paste, "Email: marisol. quenby@example.net\nPlease write to tobias.\nwrenfield@example.org today. Done. Next step.");
    await u.btn("Review text").click();
    await expect(u.root.getByRole("textbox", { name: "Review redacted text" }))
      .toHaveValue("Email: [redacted]\nPlease write to [redacted] today. Done. Next step.");
    await fresh(u);

    // A scan whose address wraps after the dot. Note where its two parts are drawn.
    const png = await textImage(helper, ["Invoice for the studio", "Please write to <span>tobias.</span>",
      "<span>wrenfield@example.org</span> today", "Done. Next step is lunch."]);
    const parts = await helper.evaluate(() => {
      const s = document.querySelector("#s").getBoundingClientRect();
      return [...document.querySelectorAll("#s span")].map((b) => {
        const r = b.getBoundingClientRect();
        return [r.left - s.left, r.top - s.top, r.width, r.height].map(Math.round);
      });
    });
    expect(parts).toHaveLength(2);
    await u.pick([file("zq-card.png", "image/png", png)]);
    await u.idle();
    const out = await u.save(u.btn("Save flattened PNG"));
    expect(out.name).toBe("redacted.png");

    // Inside the inked area of both parts, every pixel is under a mask: no
    // white background shows between the letters.
    const light = await helper.evaluate(async ({ input, output, parts }) => {
      const pixels = async (b64) => {
        const img = await createImageBitmap(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: "image/png" }));
        const c = new OffscreenCanvas(img.width, img.height).getContext("2d");
        c.drawImage(img, 0, 0);
        return { w: img.width, d: c.getImageData(0, 0, img.width, img.height).data };
      };
      const before = await pixels(input), after = await pixels(output);
      const dark = (p, x, y) => { const i = (y * p.w + x) * 4; return p.d[i] + p.d[i + 1] + p.d[i + 2] < 3 * 128; };
      return parts.map(([x, y, w, h]) => {
        // The ink's own bounds inside the span's box.
        let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
        for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++)
          if (dark(before, i, j)) { x0 = Math.min(x0, i); y0 = Math.min(y0, j); x1 = Math.max(x1, i); y1 = Math.max(y1, j); }
        let n = 0;
        for (let j = y0; j <= y1; j++) for (let i = x0; i <= x1; i++) if (!dark(after, i, j)) n++;
        return x1 < 0 ? -1 : n;
      });
    }, { input: png.toString("base64"), output: out.bytes.toString("base64"), parts });
    expect(out.bytes.readUInt32BE(16), "the export keeps the scan's size").toBe(png.readUInt32BE(16));
    expect(light, "light pixels inside the ink of tobias. and wrenfield@example.org").toEqual([0, 0]);

    // Read the export back with the site's own OCR: nothing of the address, the rest intact.
    const text = await ocrBack(helper, file("check.png", "image/png", out.bytes));
    expect(text).toMatch(/Invoice/);
    expect(text).toMatch(/Next step/);
    expect(text).not.toMatch(/tobias|wrenfield|example\.org/i);
    noLeaks(sink);
    await helper.close();
  });
}

// ---------------------------------------------------------------- failures

const FAILURES = {
  // Only the statement: a fixed reason at the read stage.
  "missing-receipts": { mcp: "missing_receipts", files: [file("zq-statement.csv", "text/csv", "Date,Merchant,Amount\n12/11/2026,Larkspur Market,32.95\n")],
    error: { action: "input_read", err_code: "empty_input" } },
  // A PDF with no fields: the file name must never reach a report.
  "fill-forms": { mcp: "fill_forms", files: async helper => [file("zq-Odessa Thornquill lease.pdf", "application/pdf", await printPdf(helper, [["Lease for Odessa Thornquill"]]))],
    error: { action: "input_read", err_code: "not_supported" } },
  // Not a PDF at all.
  redact: { mcp: "redact", files: [file("zq-broken.pdf", "application/pdf", "%PDF-1.7 Marisol Quenby truncated")],
    error: { action: "input_decode", err_code: "bad_format" } },
};

for (const [id, f] of Object.entries(FAILURES)) for (const surface of ["web", "panel"]) for (const level of ["basic", "detailed"]) {
  test(`@e2e @telemetry @error @${id} ${surface} ${level}: a forced failure reports its stage and code, never the input`, async ({ page, request }) => {
    test.setTimeout(240_000);
    const sink = await reportSink();
    const helper = await scratch(page);
    const u = surface === "web" ? await openWeb(page, sink, id) : await openCard(page, request, sink, id, f.mcp);
    if (level === "detailed") {
      if (surface === "web") await detailedWeb(u);
      else await detailedCard(u);
    }
    const from = sink.events.length;
    await u.files(typeof f.files === "function" ? await f.files(helper) : f.files);
    await u.ready();
    await expect(u.root.locator(".readout .note")).not.toHaveText("");
    await settle(sink, events => events.slice(from).some(e => e.event === "run_finished" && e.tool === id) &&
      events.slice(from).some(e => e.event === "error" && e.tool === id));
    const events = sink.events.slice(from);
    const errors = events.filter(e => e.event === "error" && e.tool === id);
    expect.soft(errors, "one error per failure").toHaveLength(1);
    expect(errors[0]).toMatchObject({ ...f.error, err_name: expect.any(String), err_code: expect.any(String) });
    expect(events.find(e => e.event === "run_finished" && e.tool === id)).toMatchObject({ action: "failed" });
    if (level === "basic") {
      expect(events.every(e => e.basic === true)).toBe(true);
      expect(errors[0]).not.toHaveProperty("err_msg");
    }
    pairing(events, id);
    noLeaks(sink);
    await keep(sink, test.info().title);
    await helper.close();
  });
}

// ---------------------------------------------------------------- off switches

test("@e2e @telemetry @extract web off switch stops basic diagnostics and keeps no visit", async ({ page }) => {
  const sink = await reportSink();
  await noBeacon(page);
  await page.route(/\/api\/events$/, route => sink.deliver(route, false));
  await page.goto(base() + "/privacy#usage");
  const basicChoice = page.locator("#basic-choice");
  await expect(basicChoice).toBeChecked();
  await basicChoice.uncheck();
  expect(await page.evaluate(() => [localStorage.getItem("td-basic-v1"), sessionStorage.getItem("td-metrics-v1")])).toEqual(["off", null]);
  const before = sink.events.length;
  const u = await openWeb(page, sink, "extract");
  await u.btn("Try a sample").click();
  await expect(u.root.getByRole("textbox", { name: "Extracted text" })).toBeVisible({ timeout: 240_000 });
  await page.waitForTimeout(1500);
  expect(sink.events.length).toBe(before);
});

for (const signal of ["globalPrivacyControl", "doNotTrack"]) for (const surface of ["web", "panel"]) {
  test(`@e2e @telemetry @extract ${surface} ${signal} stops basic diagnostics`, async ({ page, request }) => {
    await page.addInitScript(key => Object.defineProperty(navigator, key, { value: key === "doNotTrack" ? "1" : true }), signal);
    const sink = await reportSink();
    const u = surface === "web" ? await openWeb(page, sink, "extract") : await openCard(page, request, sink, "extract", "extract");
    if (surface === "panel") await expect(u.app.getByText("Card diagnostics · off", { exact: true })).toBeVisible();
    await u.btn("Try a sample").click();
    await expect(u.root.getByRole("textbox", { name: "Extracted text" })).toBeVisible({ timeout: 240_000 });
    await page.waitForTimeout(1500);
    expect(sink.events.length).toBe(0);
  });
}

test("@e2e @telemetry @extract card off switch stops reports for that card", async ({ page, request }) => {
  const sink = await reportSink();
  const u = await openCard(page, request, sink, "extract", "extract");
  await settle(sink, events => events.some(e => e.event === "tool_opened"));
  await u.app.getByText("Card diagnostics · on", { exact: true }).click();
  await u.app.getByRole("button", { name: "Turn off diagnostics" }).click();
  await expect(u.app.getByText("Diagnostics off", { exact: true })).toBeVisible();
  await page.waitForTimeout(600);
  const before = sink.events.length;
  await u.btn("Try a sample").click();
  await expect(u.root.getByRole("textbox", { name: "Extracted text" })).toBeVisible({ timeout: 240_000 });
  // A later result for the same card keeps the choice.
  await u.deliver();
  await page.waitForTimeout(1500);
  expect(sink.events.length).toBe(before);
  await expect(u.app.getByText("Card diagnostics · off", { exact: true })).toBeVisible();
});
