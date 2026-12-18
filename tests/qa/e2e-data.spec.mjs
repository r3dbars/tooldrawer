// End-to-end checks for the data and text tools: Spreadsheet, Pull the Charts,
// Note Sorter, What Changed?, Compare Estimates, Clean Contacts, Wrong Client
// Check, Fit This Thread, Support Ticket, Feedback, Dumpling Double and
// Whiteboard Rescue. Each tool runs on its website page and as a chat panel in
// a simulated MCP host, with synthetic input and fictional names. The tests
// press every catalog control, check the exported file and read the telemetry
// each surface actually sends.
//
// Every report batch is forwarded through the real collector: in process with
// in-memory sinks by default, or to https://tooldrawer.app tagged as an audit
// probe when E2E_PROD=1 (see tests/qa/e2e-prod.config.mjs).
import { readFile, appendFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { test, expect, rpc, download, localMedia } from "./fixture.mjs";
import { intercepted, withoutAuditMark } from "./capture-metrics.mjs";
import { validEvent } from "../../src/worker/observability.js";
import { BASIC_FIELD_SET, basicEvent } from "../../src/telemetry/basic.js";
import { CONTROL_SET } from "../../src/telemetry/controls/index.js";

const PROD = process.env.E2E_PROD === "1";
const SITE = "https://tooldrawer.app";
const PROBE = { "X-ToolDrawer-Probe": "audit", "X-ToolDrawer-QA-Run": process.env.QA_RUN };
// A verified ChatGPT panel origin (docs/telemetry.md), for detailed card reports
// sent before a ticket arrives.
const PANEL_ORIGIN = "https://tooldrawer-app.web-sandbox.oaiusercontent.com";

// ---------------------------------------------------------------------------
// Collector sinks

// The real Worker in process. Its PostHog and Sentry requests land in memory.
// Requests run one at a time because each swaps the global fetch.
async function memoryWorker() {
  const { default: worker } = await import("../../src/worker/index.js");
  const env = {
    RELEASE_SHA: "a".repeat(40), APP_METRICS: "on", MCP_POSTHOG: "on", MCP_SESSION_KEY: "cd".repeat(32),
    POSTHOG_REGION: "us", POSTHOG_PROJECT_TOKEN: "synthetic", EVENT_LIMIT: { limit: async () => ({ success: true }) },
    SENTRY_DSN: "https://" + "a".repeat(32) + "@o1.ingest.sentry.io/1", PANEL_ORIGINS: PANEL_ORIGIN,
  };
  const rows = [], sentry = [];
  let chain = Promise.resolve();
  function post(path, body, headers = {}) {
    const job = chain.then(async () => {
      const jobs = [], previous = globalThis.fetch;
      try {
        globalThis.fetch = async (url, opts) => {
          if (url === "https://o1.ingest.sentry.io/api/1/envelope/") {
            sentry.push(opts.body);
            return new Response();
          }
          if (url !== "https://us.i.posthog.com/batch/") throw Error("Unexpected sink");
          rows.push(...JSON.parse(opts.body).batch);
          return new Response();
        };
        const res = await worker.fetch(new Request(SITE + path, {
          method: "POST", headers: { "content-type": "application/json", "user-agent": "QA", ...headers },
          body: typeof body === "string" ? body : JSON.stringify(body),
        }), env, { waitUntil: task => jobs.push(task) });
        await Promise.all(jobs);
        return res;
      } finally { globalThis.fetch = previous; }
    });
    chain = job.catch(() => {});
    return job;
  }
  return { rows, sentry, post };
}

// Production: the same payload, tagged as an audit probe. The collector allows
// 60 requests a minute per address, fewer than one test sends, so wait out a
// 429 here rather than lose the batch. `limited` counts those waits.
function productionSink() {
  const sink = {
    rows: null, sentry: null, limited: 0,
    async post(path, body, headers = {}) {
      for (let attempt = 0; ; attempt++) {
        const res = await fetch(SITE + path, {
          method: "POST", headers: { "content-type": "application/json", "user-agent": "tooldrawer-qa", ...PROBE, ...headers },
          body: typeof body === "string" ? body : JSON.stringify(body),
        });
        if (res.status !== 429 || attempt >= 20) return res;
        sink.limited++;
        await new Promise(resolve => setTimeout(resolve, 5000));
      }
    },
  };
  return sink;
}

async function sink() {
  return PROD ? productionSink() : memoryWorker();
}

// A tool call from a chat host: the reply the panel receives, with its signed ticket.
async function toolCall(collector, name, args = {}) {
  const body = { jsonrpc: "2.0", id: randomUUID(), method: "tools/call", params: { name, arguments: args } };
  const res = await collector.post("/mcp", body, { "user-agent": "Claude-User", accept: "application/json, text/event-stream" });
  expect(res.ok).toBe(true);
  const reply = await res.json();
  expect(reply.error, name).toBeUndefined();
  return reply.result;
}

// Capture every report the page sends and forward it through the collector the
// page addressed. Returns the events and the per-batch collector verdicts.
async function reports(page, collector) {
  const events = [], batches = [], seen = new Set();
  let pending = 0, received = 0;
  // The public site's CDN adds its own page-performance beacon. Keep QA visits out of it.
  if (PROD) await page.context().route(/\/cdn-cgi\/rum/, route => {
    intercepted.add(route.request());
    return route.fulfill({ status: 204 });
  });
  const cors = { "access-control-allow-origin": "*", "access-control-allow-methods": "POST", "access-control-allow-headers": "content-type" };
  await page.route(/\/api\/(panel-)?events$/, async route => {
    const req = route.request();
    if (req.method() !== "POST") return route.fulfill({ status: 204, headers: cors });
    intercepted.add(req);
    pending++;
    received++;
    expect(req.headers().cookie).toBeUndefined();
    expect(req.headers().referer).toBeUndefined();
    const card = new URL(req.url()).pathname === "/api/panel-events";
    const raw = req.postData();
    const payload = JSON.parse(raw);
    const list = card ? payload.events : payload;
    // A page retries a refused batch once with the same event IDs.
    // The reply below carries no probe header, so the page should not mark
    // events. If it ever does, check the mark and read events without it.
    for (const e of list) {
      if (!events.some(known => known.id === e.id)) events.push({ ...withoutAuditMark(e, PROD), _ticket: !!payload.ticket });
      seen.add(e.id);
    }
    const res = await collector.post(card ? "/api/panel-events" : "/api/events", raw,
      card ? { "content-type": "text/plain", origin: "null" } : { origin: list[0]?.surface === "panel" ? PANEL_ORIGIN : SITE });
    batches.push({ card, ids: list.map(e => e.id), sent: list.length, status: res.status,
      accepted: Number(res.headers.get("x-accepted-events") ?? -1) });
    // With E2E_IDS_FILE, keep each delivered event's random ID and labels so a
    // later PostHog query can confirm arrival one event at a time.
    if (process.env.E2E_IDS_FILE && res.status === 202)
      await appendFile(process.env.E2E_IDS_FILE, list.map(e => JSON.stringify({
        id: e.id, event: e.event, action: e.action, tool: e.tool, surface: e.surface, basic: !!e.basic,
        test: test.info().title.split(" ").slice(0, 4).join(" "),
      }) + "\n").join(""));
    pending--;
    await route.fulfill({ status: res.status, headers: cors });
  });
  // Every event ID ever sent, and a wait for batches still being forwarded.
  const idle = () => expect.poll(() => pending, { timeout: 120_000 }).toBe(0);
  // No new batch for `ms`, longer than the page's 450 ms batching delay, and
  // none still being forwarded. A negative check waits here too.
  const quiet = async (ms = 1000) => {
    let count = -1, since = 0;
    await expect.poll(() => {
      if (received !== count) [count, since] = [received, Date.now()];
      return Date.now() - since >= ms && pending === 0;
    }, { message: "reports still arriving", timeout: 120_000, intervals: [100] }).toBe(true);
  };
  return { events, batches, seen, idle, quiet };
}

// ---------------------------------------------------------------------------
// Simulated chat host (Claude-like, with file saving and model context).

async function connect(page, request) {
  const headers = { "User-Agent": "Claude-local-QA", ...(PROD ? PROBE : {}) };
  const { resources } = await rpc(request, "resources/list", {}, headers);
  const { contents } = await rpc(request, "resources/read", { uri: resources[0].uri }, headers);
  await page.goto("/health");
  if (!PROD) await page.route("**/*", route => localMedia(route, { examples: true }) ?? route.fallback());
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
        protocolVersion: params.protocolVersion, hostInfo: { name: "Claude", version: "1" },
        hostCapabilities: { updateModelContext: { structuredContent: {} }, downloadFile: {}, openLinks: {} }, hostContext: {},
      } : {};
      event.source.postMessage({ jsonrpc: "2.0", id, result }, "*");
    });
    frame.srcdoc = html;
  }, contents[0].text);
  await page.waitForFunction(() => window.methods.includes("ui/notifications/initialized"), null, { timeout: 15000 });
  return page.frameLocator("iframe");
}

const deliver = (page, result) => page.evaluate(params => document.querySelector("iframe").contentWindow.postMessage({
  jsonrpc: "2.0", method: "ui/notifications/tool-result", params,
}, "*"), result);

async function optInDetailed(app) {
  await app.locator("#toolSwitch").click();
  await app.getByRole("button", { name: "Open ToolDrawer home library" }).click();
  await app.getByText("Device & privacy").click();
  await app.getByRole("checkbox", { name: /Share tool use/ }).check();
}

// ---------------------------------------------------------------------------
// Synthetic input. Every name, place and address is invented.

const csvContacts = [
  "Name,Email,City",
  "Marta Quill,marta.quill@example.net,Fenwick",
  "Marta Quil,marta.quill@example.net,",
  "Oren Vale,oren.vale@example.org,Halden",
  "Oren Vales,ovales@example.org,Halden",
  "Priya Stonebrook,priya.sb@example.com,Brookmere",
].join("\n");
const csvFeedback = [
  "Respondent,Comment,Rating",
  "Halvard Penn,The parcel arrived nine days late.,2",
  "Ysolde Marr,,4",
  "Corin Ashby,Shipping took far too long this time.,2",
  "Lio Tamsin,Delivery was slow again.,3",
  "Brannoch Fey,The monthly price went up too much.,1",
  "Odile Crane,Subscription cost is far too high now.,2",
  "Teodor Vask,Too expensive for what you get.,2",
].join("\n");
const notes = [
  "Book a ferry to Kestrel Island",
  "Pay the Lantern Mill invoice",
  "Reserve a cabin on Kestrel Island",
  "Send the Lantern Mill receipt",
  "Pack walking boots for Kestrel Island",
].join("\n");
const original = "Included\nInstallation\nDelivery\nPrice $900\nExcluded\nPainting by Ashgrove Crew";
const revision = "Included\nPainting by Ashgrove Crew\nDelivery\nPrice $1,250\nExcluded\nInstallation";
const proposal = "Prepared for: Larkspur Bakery\nOur team will work with Tidewater Freight on the new menu boards.\nInvoice to: Larkspur Bakery";
const thread = [
  "Ines Barlow: The kiln delivery is set for June 3.",
  "Tobias Wren: Can we paint the shed green?",
  "Ines Barlow: Update, the kiln delivery moved to June 9.",
  "Tobias Wren: I will be home after noon that day.",
].join("\n");
const txt = (name, text) => ({ name, mimeType: "text/plain", buffer: Buffer.from(text) });

// A one-page PDF with a single line of text and no figures.
function textPdf(line) {
  const objects = [
    "<</Type/Catalog/Pages 2 0 R>>",
    "<</Type/Pages/Kids[3 0 R]/Count 1>>",
    "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>",
    null,
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
  ];
  const stream = "BT /F1 18 Tf 72 700 Td (" + line + ") Tj ET";
  objects[3] = "<</Length " + stream.length + ">>\nstream\n" + stream + "\nendstream";
  let out = "%PDF-1.4\n";
  const offsets = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += (i + 1) + " 0 obj\n" + body + "\nendobj\n";
  });
  const xref = out.length;
  out += "xref\n0 " + (objects.length + 1) + "\n0000000000 65535 f \n" +
    offsets.map(n => String(n).padStart(10, "0") + " 00000 n \n").join("") +
    "trailer\n<</Size " + (objects.length + 1) + "/Root 1 0 R>>\nstartxref\n" + xref + "\n%%EOF\n";
  return Buffer.from(out, "latin1");
}

// Receipt images drawn like the built-in samples, with invented merchants.
async function receiptImages(page) {
  const data = await page.evaluate(async () => {
    const draw = async (lines) => {
      const c = document.createElement("canvas");
      c.width = 1000;
      c.height = 620;
      const g = c.getContext("2d");
      g.fillStyle = "#fcf9ef";
      g.fillRect(0, 0, 1000, 620);
      g.fillStyle = "#191817";
      g.font = "bold 50px Arial";
      g.fillText(lines[0], 56, 94);
      g.font = "36px monospace";
      lines.slice(1).forEach((t, i) => g.fillText(t, 56, 220 + i * 76));
      const blob = await new Promise(r => c.toBlob(r, "image/png"));
      return new Uint8Array(await blob.arrayBuffer()).toBase64();
    };
    return Promise.all([
      draw(["Juniper Grocer", "03/14/2026", "Invoice 731", "Total $27.40", "Thank you"]),
      draw(["Harbor Lamps", "03/15/2026", "Invoice 732", "Total $64.10", "Thank you"]),
    ]);
  });
  return [
    { name: "Juniper-receipt.png", mimeType: "image/png", buffer: Buffer.from(data[0], "base64") },
    { name: "Harbor-receipt.png", mimeType: "image/png", buffer: Buffer.from(data[1], "base64") },
  ];
}

// Rows of a saved CSV as arrays of cells (quoted or not).
function parseCsv(bytes) {
  const rows = [];
  let row = [], cell = "", quoted = false;
  const s = bytes.toString().replace(/^\ufeff/, "").replace(/\r?\n$/, "") + "\n";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"') {
      if (quoted && s[i + 1] === '"') { cell += '"'; i++; } else quoted = !quoted;
    } else if (!quoted && (c === "," || c === "\n")) {
      row.push(cell.replace(/\r$/, ""));
      cell = "";
      if (c === "\n") { rows.push(row); row = []; }
    } else cell += c;
  }
  return rows;
}

// Entries in a ZIP's central directory.
function zipNames(bytes) {
  const names = [];
  for (let i = 0; i + 46 <= bytes.length; i++) {
    if (bytes.readUInt32LE(i) !== 0x02014b50) continue;
    const n = bytes.readUInt16LE(i + 28), extra = bytes.readUInt16LE(i + 30), comment = bytes.readUInt16LE(i + 32);
    names.push(bytes.toString("utf8", i + 46, i + 46 + n));
    i += 45 + n + extra + comment;
  }
  return names;
}

// ---------------------------------------------------------------------------
// Tool harness shared by both surfaces.

function harness(page, app, id, surface) {
  const panel = app.locator(`main[data-panel="${id}"]`);
  const button = name => panel.getByRole("button", { name, exact: true }).first();
  const t = {
    page, app, panel, surface, id, button,
    click: name => button(name).click(),
    async ready(timeout = 240_000) {
      await expect(panel.locator("progress")).toBeHidden({ timeout });
      await expect(panel.locator(".readout .note")).toHaveText("");
    },
    async failed(message, timeout = 240_000) {
      await expect(panel.locator(".readout .note")).toHaveText(message, { timeout });
      await expect(panel.locator("progress")).toBeHidden();
    },
    async pick(files) {
      const chooser = page.waitForEvent("filechooser");
      await panel.locator(".pick").click();
      await (await chooser).setFiles(files);
    },
    async choose(name, files) {
      const chooser = page.waitForEvent("filechooser");
      await button(name).click();
      await (await chooser).setFiles(files);
    },
    async paste(text) {
      const box = panel.locator("textarea").first();
      await box.click();
      await box.fill(text);
      await box.press("Tab");
      await t.click("Continue");
    },
    async edit(field, value) {
      await field.click();
      await field.fill(value);
      await field.press("Tab");
    },
    async save(name, suffix) {
      if (surface === "web") return download(page, button(name), suffix);
      const before = await page.evaluate(() => window.saves.length);
      await button(name).click();
      await app.getByRole("button", { name: "Save via chat app" }).click();
      await expect.poll(() => page.evaluate(() => window.saves.length)).toBe(before + 1);
      const file = await page.evaluate(() => window.saves.at(-1));
      expect(file.uri.toLowerCase()).toMatch(suffix);
      return file.text != null ? Buffer.from(file.text) : Buffer.from(file.blob, "base64");
    },
    // Panel only: send the result to the chat as model context.
    async send() {
      if (surface !== "panel") return null;
      const before = await page.evaluate(() => window.sent.length);
      await t.click("Send to chat");
      await expect.poll(() => page.evaluate(() => window.sent.length)).toBe(before + 1);
      return page.evaluate(() => window.sent.at(-1).structuredContent);
    },
    async copy() {
      await t.click("Copy");
      await expect(button("Copied")).toBeVisible();
    },
  };
  return t;
}

// ---------------------------------------------------------------------------
// One entry per tool. `main` runs the job a person came for and saves the
// result; `full` also presses every control in the catalog. `controls` lists
// the IDs `full` must produce on each surface. `fail` forces a failure.

const TOOLS = {
  "clean-contacts": {
    mcp: "clean_contacts",
    canaries: ["Marta", "Quill", "Fenwick", "Oren", "Priya", "Stonebrook", "Brookmere", "example.net", "Members-list"],
    inputKind: "file",
    async main(t) {
      await t.pick({ name: "Members-list.csv", mimeType: "text/csv", buffer: Buffer.from(csvContacts) });
      await t.ready();
      await expect(t.panel).toContainText("5 contacts · Check the suggested pair");
      const rows = parseCsv(await t.save("Save CSV", /\.csv$/));
      expect(rows).toHaveLength(6);
      expect(rows[1]).toEqual(["Marta Quill", "marta.quill@example.net", "Fenwick"]);
    },
    async full(t) {
      await t.pick({ name: "Members-list.csv", mimeType: "text/csv", buffer: Buffer.from(csvContacts) });
      await t.ready();
      await expect(t.panel).toContainText("5 contacts · Check the suggested pair");
      await t.click("Fenwick");
      await t.edit(t.panel.getByRole("textbox", { name: "Name" }), "Marta Quill-Ames");
      await t.click("Merge pair");
      await expect(t.panel).toContainText("4 contacts · Check the suggested pair");
      await t.click("Keep separate");
      await expect(t.panel).toContainText("4 contacts · Review complete");
      expect(parseCsv(await t.save("Save CSV", /\.csv$/))).toEqual([
        ["Name", "Email", "City"],
        ["Marta Quill-Ames", "marta.quill@example.net", "Fenwick"],
        ["Oren Vale", "oren.vale@example.org", "Halden"],
        ["Oren Vales", "ovales@example.org", "Halden"],
        ["Priya Stonebrook", "priya.sb@example.com", "Brookmere"],
      ]);
      const log = parseCsv(await t.save("Save changes", /\.csv$/));
      expect(log.map(r => r[0])).toEqual(["Decision", "Original", "Original", "Merged", "Kept separate", "Kept separate"]);
      expect(log[3]).toEqual(["Merged", "Marta Quill-Ames", "marta.quill@example.net", "Fenwick"]);
      await t.click("Start over");
      await t.click("Try a sample");
      await t.ready();
      await expect(t.button("Merge pair")).toBeVisible();
    },
    controls: ["studio.pick", "table_tools.contacts_pick_value", "table_tools.contacts_edit_field", "table_tools.contacts_merge",
      "table_tools.contacts_keep_separate", "table_tools.contacts_save_csv", "table_tools.contacts_save_decisions",
      "studio.start_over", "studio.sample"],
    async fail(t) {
      await t.pick({ name: "Phones-Quill.csv", mimeType: "text/csv", buffer: Buffer.from("Phone,Region\n555-0101,North\n555-0102,South") });
      await t.failed("Include a Name, Company or Email heading.");
      return { stage: "input_decode", code: "bad_format" };
    },
  },

  spreadsheet: {
    mcp: "spreadsheet",
    canaries: ["Juniper", "Grocer", "Harbor Lamps", "Juniper-receipt", "98.76"],
    inputKind: "file",
    async main(t) {
      await t.pick(await receiptImages(t.page));
      await t.ready();
      await expect(t.panel.getByText(/Source includes filenames/)).toBeVisible();
      const csv = (await t.save("Save CSV", /\.csv$/)).toString();
      expect(csv.startsWith("\ufeff")).toBe(true);
      expect(csv).toMatch(/27\.40/);
      expect(csv).toMatch(/64\.10/);
    },
    async full(t) {
      const layout = t.panel.getByRole("combobox", { name: "Layout" });
      await layout.selectOption("table");
      await layout.selectOption("receipts");
      const images = await receiptImages(t.page);
      await t.pick(images);
      await t.click("Cancel");
      await expect(t.panel.locator(".readout .note")).toHaveText(/^Stopped/);
      await t.click("Start over");
      await t.pick(images);
      await t.ready();
      const rows = t.panel.locator("table tr");
      const before = await rows.count();
      expect(before).toBeGreaterThanOrEqual(2);
      const lastCell = rows.last().locator("input").last();
      await t.edit(lastCell, "98.76");
      await t.click("+ Row");
      await expect(rows).toHaveCount(before + 1);
      await t.click("+ Column");
      const width = await rows.first().locator("input").count();
      await t.panel.getByRole("button", { name: "Remove row " + (before + 1) }).click();
      await expect(rows).toHaveCount(before);
      await t.click("Undo delete");
      await expect(rows).toHaveCount(before + 1);
      await t.panel.getByRole("button", { name: "Remove row " + (before + 1) }).click();
      await t.panel.getByRole("button", { name: "Remove column " + width }).click();
      await expect(rows.first().locator("input")).toHaveCount(width - 1);
      await t.panel.getByText("Check scanned text").click();
      await expect(t.panel.locator("details pre")).toContainText("Juniper");
      const saved = await t.save("Save CSV", /\.csv$/);
      expect(saved.toString().startsWith("\ufeff")).toBe(true);
      const csv = parseCsv(saved);
      expect(csv).toHaveLength(before);
      expect(csv.every(r => r.length === width - 1)).toBe(true);
      expect(csv.at(-1).at(-1)).toBe("98.76");
      if (t.surface === "panel") expect(parseCsv(Buffer.from((await t.send()).csv))).toEqual(csv);
    },
    controls: ["studio.layout", "studio.pick", "studio.cancel", "documents.sheet_cell_edit", "documents.sheet_add_row", "documents.sheet_add_column",
      "documents.sheet_remove_row", "documents.sheet_undo_delete", "documents.sheet_remove_column", "documents.sheet_source_toggle",
      "documents.sheet_save_csv"],
    panelControls: ["documents.sheet_send"],
    async fail(t) {
      const blank = await t.page.evaluate(async () => {
        const c = document.createElement("canvas");
        c.width = 400;
        c.height = 300;
        const g = c.getContext("2d");
        g.fillStyle = "#ffffff";
        g.fillRect(0, 0, 400, 300);
        return new Uint8Array(await (await new Promise(r => c.toBlob(r))).arrayBuffer()).toBase64();
      });
      await t.pick({ name: "Blank-Juniper.png", mimeType: "image/png", buffer: Buffer.from(blank, "base64") });
      await t.failed("No text found. Try a sharper image of printed English.");
      return { stage: "run", code: "empty_input" };
    },
  },

  charts: {
    mcp: "charts",
    canaries: ["Quarterly-Wexley", "Wexley"],
    inputKind: "file",
    async main(t) {
      await t.pick({ name: "Quarterly-Wexley.pdf", mimeType: "application/pdf", buffer: await readFile("public/examples/report.pdf") });
      await t.ready();
      await expect(t.panel.getByText(/\d+ found · Check each crop/)).toBeVisible();
      const png = await t.save("Save PNG", /\.png$/);
      expect(png.toString("ascii", 1, 4)).toBe("PNG");
    },
    async full(t) {
      await t.pick({ name: "Quarterly-Wexley.pdf", mimeType: "application/pdf", buffer: await readFile("public/examples/report.pdf") });
      await t.ready();
      const found = Number((await t.panel.getByText(/\d+ found · Check each crop/).textContent()).match(/\d+/)[0]);
      expect(found).toBeGreaterThan(0);
      const png = await t.save("Save PNG", /\.png$/);
      expect(png.toString("ascii", 1, 4)).toBe("PNG");
      expect(png.readUInt32BE(16)).toBeGreaterThan(16);
      const zip = await t.save("Save all as ZIP", /\.zip$/);
      expect(zip.toString("ascii", 0, 2)).toBe("PK");
      const names = zipNames(zip);
      expect(names).toHaveLength(found);
      for (const n of names) expect(n).toMatch(/^page-\d+-(figure|table|chart)-\d+\.png$/);
      await t.ready();
      await t.click("Start over");
      await t.click("Try a sample");
      await t.ready();
    },
    controls: ["studio.pick", "vision.charts_save_png", "vision.charts_save_zip", "studio.start_over", "studio.sample"],
    async fail(t) {
      await t.pick({ name: "Wexley-notes.pdf", mimeType: "application/pdf", buffer: textPdf("Plain notes from Wexley, no figures here.") });
      await t.failed("No figures found. Try a PDF with larger charts or tables.");
      return { stage: "run", code: "empty_input" };
    },
  },

  whiteboard: {
    mcp: "whiteboard",
    canaries: ["Studio-board-Wexley"],
    inputKind: "file",
    async main(t) {
      await t.pick({ name: "Studio-board-Wexley.webp", mimeType: "image/webp", buffer: await readFile("public/examples/board.webp") });
      await t.ready();
      await t.click("Straighten");
      await t.ready();
      const png = await t.save("Save PNG", /\.png$/);
      expect(png.toString("ascii", 1, 4)).toBe("PNG");
    },
    async full(t) {
      await t.pick({ name: "Studio-board-Wexley.webp", mimeType: "image/webp", buffer: await readFile("public/examples/board.webp") });
      await t.ready();
      const corner = t.panel.getByRole("button", { name: "Top left corner" });
      const box = await corner.boundingBox();
      await t.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await t.page.mouse.down();
      await t.page.mouse.move(box.x + box.width / 2 + 12, box.y + box.height / 2 + 9, { steps: 4 });
      await t.page.mouse.up();
      const nudge = t.panel.getByRole("button", { name: "Top right corner" });
      await nudge.focus();
      await nudge.press("ArrowLeft");
      await nudge.press("ArrowDown");
      await nudge.blur();
      await t.click("Straighten");
      await t.ready();
      await t.panel.getByRole("combobox", { name: "Whiteboard finish" }).selectOption("raw");
      await t.click("Edit corners");
      await expect(t.panel.getByRole("button", { name: "Top left corner" })).toBeVisible();
      await t.click("Straighten");
      await t.ready();
      const png = await t.save("Save PNG", /\.png$/);
      expect(png.toString("ascii", 1, 4)).toBe("PNG");
      expect(png.readUInt32BE(16)).toBeGreaterThan(100);
      expect(png.readUInt32BE(20)).toBeGreaterThan(100);
    },
    controls: ["studio.pick", "board.corner_drag", "board.corner_nudge", "board.straighten", "board.finish", "board.edit_corners", "board.save_png"],
    async fail(t) {
      await t.pick({ name: "Broken-board.png", mimeType: "image/png", buffer: Buffer.from("not really a picture of a board") });
      await expect(t.panel.locator(".readout .note")).not.toHaveText("", { timeout: 120_000 });
      await expect(t.panel.locator("progress")).toBeHidden();
      return { stage: "input_decode", code: "decode_failed" };
    },
  },

  cluster: {
    mcp: "cluster",
    canaries: ["Kestrel", "Lantern Mill", "walking boots", "Hollin"],
    inputKind: "paste",
    async main(t) {
      await t.paste(notes);
      await t.ready();
      await t.click("Group notes");
      await t.ready();
      const text = (await t.save("Save TXT", /\.txt$/)).toString();
      for (const line of notes.split("\n")) expect(text).toContain(line);
      expect(text).toMatch(/^# /m);
    },
    async full(t) {
      await t.paste(notes);
      await t.ready();
      const source = t.panel.getByRole("textbox", { name: "Source notes" });
      await t.edit(source, notes + "\nCall Hollin about the boat tickets");
      await t.click("Group notes");
      await t.ready();
      await t.panel.getByRole("combobox", { name: "Number of groups" }).selectOption("2");
      const output = t.panel.getByRole("textbox", { name: "Grouped notes" });
      const grouped = await output.inputValue();
      expect(grouped.match(/^# /gm)).toHaveLength(2);
      await t.edit(output, grouped.replace(/^# [^\n]+/, "# Travel"));
      const text = (await t.save("Save TXT", /\.txt$/)).toString();
      expect(text.startsWith("# Travel\n")).toBe(true);
      expect(text.match(/^# /gm)).toHaveLength(2);
      expect(text).toContain("Call Hollin about the boat tickets");
      await t.copy();
      if (t.surface === "panel") expect((await t.send()).text).toBe(text);
      await t.panel.getByText("Source notes", { exact: true }).click();
      await t.click("Redact");
      await expect(t.app.locator('main[data-panel="redact"]')).toBeVisible();
    },
    controls: ["studio.paste_edit", "studio.paste_continue", "board.notes_source_edit", "board.notes_group", "board.notes_count",
      "board.notes_output_edit", "board.notes_source_toggle", "board.notes_redact"],
    panelControls: ["host.send_context"],
    async fail(t) {
      await t.paste("Only one note about Kestrel Island");
      await t.ready();
      await t.click("Group notes");
      await t.failed("Use 2 to 120 notes, one per line.");
      return { stage: "run", code: "empty_input" };
    },
  },

  compare: {
    mcp: "compare",
    canaries: ["Ashgrove", "$1,250", "Quote-Ashgrove"],
    inputKind: "file",
    async main(t) {
      await t.pick(txt("Quote-Ashgrove.txt", original));
      await t.ready();
      await t.edit(t.panel.getByRole("textbox", { name: "Revised version" }), revision);
      await t.click("Compare versions");
      await t.ready();
      const text = (await t.save("Save TXT", /\.txt$/)).toString();
      expect(text).toMatch(/changes to review/);
      expect(text).toContain("Price $1,250");
    },
    async full(t) {
      await t.pick(txt("Quote-Ashgrove.txt", original));
      await t.ready();
      await t.edit(t.panel.getByRole("textbox", { name: "Original" }), original + "\nWarranty two years");
      await t.choose("Choose a revision", txt("Quote-Ashgrove-v2.txt", revision));
      await expect(t.panel.getByRole("textbox", { name: "Revised version" })).toHaveValue(revision);
      await t.ready();
      await t.edit(t.panel.getByRole("textbox", { name: "Revised version" }), revision + "\nWarranty three years");
      await t.click("Compare versions");
      await t.ready();
      const text = (await t.save("Save TXT", /\.txt$/)).toString();
      expect(text).toMatch(/\d+ changes to review/);
      expect(text).toContain("Price $1,250");
      expect(text).toContain("Warranty three years");
      await t.copy();
      if (t.surface === "panel") expect((await t.send()).text).toBe(text);
    },
    controls: ["studio.pick", "documents.review_source_edit", "documents.review_pick_revision", "documents.review_second_edit", "documents.review_run"],
    panelControls: ["host.send_context"],
    async fail(t) {
      await t.pick(txt("Quote-Ashgrove.txt", original));
      await t.ready();
      await t.edit(t.panel.getByRole("textbox", { name: "Revised version" }), Array.from({ length: 320 }, (_, i) => "Line " + i).join("\n"));
      await t.click("Compare versions");
      await t.failed("Use 1 to 300 nonempty lines at a time.");
      return { stage: "run", code: "too_large" };
    },
  },

  "client-check": {
    mcp: "client_check",
    canaries: ["Larkspur", "Tidewater", "menu boards"],
    inputKind: "paste",
    async main(t) {
      await t.paste(proposal);
      await t.ready();
      await t.edit(t.panel.getByRole("textbox", { name: "Intended client" }), "Larkspur Bakery");
      await t.click("Check names");
      await t.ready();
      const text = (await t.save("Save TXT", /\.txt$/)).toString();
      expect(text).toContain("Intended client · Larkspur Bakery");
      expect(text).toContain("L1 · Recipient");
      expect(text).toContain("L3 · Recipient");
    },
    async full(t) {
      await t.paste(proposal);
      await t.ready();
      await t.edit(t.panel.getByRole("textbox", { name: "Source text" }), proposal + "\nThanks again from Tidewater Freight.");
      await t.edit(t.panel.getByRole("textbox", { name: "Intended client" }), "Larkspur Bakery");
      await t.click("Check names");
      await t.ready();
      const text = (await t.save("Save TXT", /\.txt$/)).toString();
      expect(text).toContain("L1 · Recipient");
      expect(text).toMatch(/Tidewater/);
      await t.copy();
      if (t.surface === "panel") expect((await t.send()).text).toBe(text);
    },
    controls: ["studio.paste_edit", "studio.paste_continue", "documents.review_source_edit", "documents.review_second_edit", "documents.review_run"],
    panelControls: ["host.send_context"],
    async fail(t) {
      await t.paste(proposal);
      await t.ready();
      await t.edit(t.panel.getByRole("textbox", { name: "Intended client" }), "Larkspur ".repeat(60));
      await t.click("Check names");
      await t.failed("Keep your question or client name under 500 characters.");
      return { stage: "run", code: "too_large" };
    },
  },

  "fit-thread": {
    mcp: "fit_thread",
    canaries: ["Ines", "Barlow", "Tobias", "Wren", "kiln"],
    inputKind: "paste",
    async main(t) {
      await t.paste(thread);
      await t.ready();
      await t.edit(t.panel.getByRole("textbox", { name: "What do you need from this thread?" }), "When does the kiln arrive?");
      await t.click("Find excerpts");
      await t.ready();
      const text = (await t.save("Save TXT", /\.txt$/)).toString();
      expect(text).toMatch(/kiln delivery/);
    },
    async full(t) {
      await t.paste(thread);
      await t.ready();
      await t.edit(t.panel.getByRole("textbox", { name: "Source text" }), thread + "\nInes Barlow: Please bring the gate key.");
      await t.edit(t.panel.getByRole("textbox", { name: "What do you need from this thread?" }), "When does the kiln arrive?");
      // A person's choice is a trusted change. selectOption() dispatches an untrusted one.
      const budget = t.panel.getByRole("combobox", { name: "Character budget" });
      await budget.focus();
      await t.page.keyboard.type("1");
      await expect(budget).toHaveValue("1500");
      await t.click("Find excerpts");
      await t.ready();
      const boxes = t.panel.locator(".review-option input");
      await expect(boxes).toHaveCount(5);
      await boxes.nth(1).setChecked(!(await boxes.nth(1).isChecked()));
      const chosen = [];
      for (let i = 0; i < 5; i++)
        if (await boxes.nth(i).isChecked())
          chosen.push((await t.panel.locator(".review-option span").nth(i).textContent()).replace(/^L\d+ · /, ""));
      expect(chosen.length).toBeGreaterThan(0);
      const text = (await t.save("Save TXT", /\.txt$/)).toString();
      expect(text).toBe(chosen.join("\n"));
      await t.copy();
      if (t.surface === "panel") expect((await t.send()).text).toBe(text);
    },
    controls: ["studio.paste_edit", "studio.paste_continue", "documents.review_source_edit", "documents.review_second_edit",
      "documents.review_budget", "documents.review_run", "documents.review_line_toggle"],
    panelControls: ["host.send_context"],
    async fail(t) {
      await t.paste(thread);
      await t.ready();
      await t.edit(t.panel.getByRole("textbox", { name: "What do you need from this thread?" }), "kiln ".repeat(120));
      await t.click("Find excerpts");
      await t.failed("Keep your question or client name under 500 characters.");
      return { stage: "run", code: "too_large" };
    },
  },

  "compare-estimates": {
    mcp: "compare_estimates",
    canaries: ["Ashgrove", "Birchline", "Ashgrove-estimate"],
    inputKind: "file",
    files: [
      txt("Ashgrove-estimate.txt", "Installation included $250\nDelivery $40\nCleanup excluded\nPermit by owner"),
      txt("Birchline-estimate.txt", "Delivery included\nInstallation $300\nCleanup included"),
    ],
    async main(t) {
      await t.pick(TOOLS["compare-estimates"].files);
      await t.ready();
      const text = (await t.save("Save TXT", /\.txt$/)).toString();
      expect(text).toContain("Ashgrove-estimate.txt — Excluded or extra · Cleanup excluded");
      expect(text).toContain("Birchline-estimate.txt — Listed · Installation $300");
    },
    async full(t) {
      await t.pick(TOOLS["compare-estimates"].files);
      await t.ready();
      const items = t.panel.getByRole("textbox", { name: "Items to compare, one per line" });
      await t.edit(items, "installation\ncleanup\npermit");
      await t.click("Compare items");
      const report = t.panel.getByRole("textbox", { name: "Review result" });
      await expect(report).toHaveValue(/^installation\n/);
      await t.click("Related wording");
      await t.ready();
      await expect(report).toHaveValue(/permit\nAshgrove-estimate\.txt — Excluded or extra · Permit by owner/);
      await t.edit(report, (await report.inputValue()) + "\n\nChecked on site.");
      const text = (await t.save("Save TXT", /\.txt$/)).toString();
      expect(text).toContain("Birchline-estimate.txt — Listed · Cleanup included");
      expect(text.endsWith("Checked on site.")).toBe(true);
      await t.copy();
      if (t.surface === "panel") expect((await t.send()).text).toBe(text);
    },
    controls: ["studio.pick", "text_tools.estimate_items_edit", "text_tools.estimate_compare", "text_tools.estimate_related", "workflow.result_edit"],
    panelControls: ["host.send_context"],
    async fail(t) {
      await t.pick([TOOLS["compare-estimates"].files[0]]);
      await t.failed("Choose two to four estimates together.");
      return { stage: "input_read", code: "empty_input" };
    },
  },

  "support-ticket": {
    mcp: "support_ticket",
    canaries: ["nadia.ferro", "Orchard", "Step-one", "Nadia"],
    inputKind: "file",
    files: [
      txt("Step-one.txt", "Sign in as nadia.ferro@example.com and open Orchard billing."),
      txt("Step-two.txt", "Error 409. Could not save the Orchard invoice."),
    ],
    async main(t) {
      await t.pick(TOOLS["support-ticket"].files);
      await t.ready();
      await t.click("Build report");
      await t.panel.getByRole("checkbox", { name: "I checked this copy for private details" }).check();
      const text = (await t.save("Save TXT", /\.txt$/)).toString();
      expect(text).toMatch(/^Steps to reproduce\n1\. /);
      expect(text).toContain("Observed\n2. Error 409.");
      expect(text).not.toContain("nadia.ferro@example.com");
    },
    async full(t) {
      await t.pick(TOOLS["support-ticket"].files);
      await t.ready();
      const sections = t.panel.locator(".wf-list .wf-card textarea");
      await t.edit(sections.nth(1), "Error 409. Could not save the Orchard invoice after one minute.");
      const include = t.panel.getByRole("checkbox", { name: "Include" });
      await include.first().uncheck();
      await include.first().check();
      await t.panel.getByRole("button", { name: "Move up" }).nth(1).click();
      await t.click("Build report");
      const report = t.panel.getByRole("textbox", { name: "Review result" });
      await expect(report).toHaveValue(/^Steps to reproduce\n1\. Error 409/);
      await t.edit(report, (await report.inputValue()) + "The invoice saves.");
      const gate = t.panel.getByRole("checkbox", { name: "I checked this copy for private details" });
      await expect(t.button("Save TXT")).toBeDisabled();
      await gate.check();
      const text = (await t.save("Save TXT", /\.txt$/)).toString();
      expect(text).toMatch(/^Steps to reproduce\n1\. Error 409\. Could not save the Orchard invoice after one minute\.\n\n2\. Sign in as /);
      expect(text).not.toContain("nadia.ferro@example.com");
      expect(text.endsWith("Expected\nThe invoice saves.")).toBe(true);
      await t.copy();
      if (t.surface === "panel") expect((await t.send()).text).toBe(text);
    },
    controls: ["studio.pick", "text_tools.section_edit", "text_tools.section_include", "workflow.move_up", "text_tools.ticket_build",
      "workflow.result_edit", "workflow.review_gate"],
    panelControls: ["host.send_context"],
    async fail(t) {
      await t.pick([txt("Blank-one.txt", "   \n  "), txt("Blank-two.txt", " \n ")]);
      await t.failed("No readable words. Try a clearer page.");
      return { stage: "run", code: "empty_input" };
    },
  },

  feedback: {
    mcp: "feedback",
    canaries: ["Halvard", "Penn", "Ysolde", "Corin", "Brannoch", "Odile", "Teodor", "nine days", "Survey-Penn"],
    inputKind: "file",
    async main(t) {
      await t.pick({ name: "Survey-Penn.csv", mimeType: "text/csv", buffer: Buffer.from(csvFeedback) });
      await t.ready();
      await t.click("Group responses");
      await t.ready();
      const text = (await t.save("Save TXT", /\.txt$/)).toString();
      expect(text).toContain("Row 2 · The parcel arrived nine days late.");
      expect(text).not.toMatch(/Halvard|Penn|Ysolde|Rating/);
    },
    async full(t) {
      await t.pick({ name: "Survey-Penn.csv", mimeType: "text/csv", buffer: Buffer.from(csvFeedback) });
      await t.ready();
      const column = t.panel.getByRole("combobox", { name: "Response column" });
      await expect(column).toHaveValue("1");
      await column.selectOption("2");
      await column.selectOption("1");
      await t.click("Group responses");
      await t.ready();
      const theme = t.panel.getByRole("textbox", { name: "Theme 1" });
      await t.edit(theme, "Late parcels");
      const quotes = t.panel.locator(".wf-quotes").filter({ hasText: "nine days late" });
      if (!(await quotes.evaluate(d => d.open))) await quotes.locator("summary").click();
      await quotes.getByRole("checkbox", { name: /Row 2 · The parcel arrived nine days late\./ }).uncheck();
      const text = (await t.save("Save TXT", /\.txt$/)).toString();
      expect(text).not.toContain("nine days late");
      expect(text).toContain("Row 4 · Shipping took far too long this time.");
      expect(text).toContain("Late parcels · ");
      expect(text).not.toMatch(/Halvard|Corin|Rating|Row 3 ·/);
      await t.copy();
      if (t.surface === "panel") expect((await t.send()).text).toBe(text);
    },
    controls: ["studio.pick", "text_tools.feedback_column", "text_tools.feedback_group", "text_tools.feedback_theme_edit", "text_tools.feedback_quote"],
    panelControls: ["host.send_context"],
    async fail(t) {
      await t.pick({ name: "Survey-Penn.csv", mimeType: "text/csv", buffer: Buffer.from("Respondent,Comment\nHalvard Penn,Late\nOdile Crane") });
      await t.failed("Use a comma-separated CSV with headings and equal columns.");
      return { stage: /^(run|input_decode)$/, code: "bad_format" };
    },
  },

  dumpling: {
    mcp: "dumpling",
    canaries: ["Selfie-Wexley"],
    inputKind: "sample",
    async main(t) {
      await t.click("Try a sample");
      await t.ready();
      const gif = await t.save("Save GIF", /\.gif$/);
      expect(gif.toString("ascii", 0, 6)).toBe("GIF89a");
      expect(gif.readUInt16LE(6)).toBe(256);
    },
    async full(t) {
      await t.click("Try a sample");
      await t.ready();
      const gif = await t.save("Save GIF", /\.gif$/);
      expect(gif.toString("ascii", 0, 6)).toBe("GIF89a");
      expect(gif.length).toBeGreaterThan(5000);
      await t.click("Start over");
      await t.pick({ name: "Selfie-Wexley.webp", mimeType: "image/webp", buffer: await readFile("public/art/drawer.webp") });
      await expect(t.panel.locator(".readout .note")).toContainText("No face found", { timeout: 120_000 });
      await t.click("Retry");
      await expect(t.panel.locator(".readout .note")).toContainText("No face found", { timeout: 120_000 });
    },
    controls: ["studio.sample", "photos.sticker_save_gif", "studio.start_over", "studio.pick", "studio.retry"],
    async fail(t) {
      await t.pick({ name: "Selfie-Wexley.webp", mimeType: "image/webp", buffer: await readFile("public/art/drawer.webp") });
      await expect(t.panel.locator(".readout .note")).toContainText("No face found", { timeout: 120_000 });
      return { stage: "run", code: "empty_input" };
    },
  },
};

// ---------------------------------------------------------------------------
// Telemetry checks

const LEAK_EXTRA = ["@example", ".csv", ".txt", ".pdf", ".png", ".webp"];
function noLeaks(spec, events, rows) {
  const sent = JSON.stringify(events).toLowerCase();
  const vendor = rows ? JSON.stringify(rows).toLowerCase() : "";
  for (const word of [...spec.canaries, ...LEAK_EXTRA]) {
    expect(sent, "reports must not carry " + word).not.toContain(word.toLowerCase());
    if (rows) expect(vendor, "vendor rows must not carry " + word).not.toContain(word.toLowerCase());
  }
}

function checkCommon(events, { id, surface, basic }) {
  expect(events.length).toBeGreaterThan(0);
  for (const e of events) {
    const { _ticket, ...event } = e;
    expect(validEvent(structuredClone(event)), JSON.stringify(event)).toBe(true);
    expect(event.surface).toBe(surface);
    // Detailed card reports from before the tool result use the plain endpoint.
    if (surface === "panel" && (basic || event.tool === id)) expect(_ticket, "card reports travel with the signed ticket").toBe(true);
    if (basic) {
      expect(event.basic, JSON.stringify(event)).toBe(true);
      expect(basicEvent(event.event, event.action), event.event + "/" + event.action).toBe(true);
      for (const key of Object.keys(event)) expect(BASIC_FIELD_SET.has(key), event.event + " field " + key).toBe(true);
    } else expect(event.basic).toBeUndefined();
    if (event.event === "control") expect(CONTROL_SET.has(event.action)).toBe(true);
  }
  const mine = events.filter(e => e.tool === id);
  expect(mine.some(e => e.event === "tool_opened"), "tool_opened").toBe(true);
  // Every start has exactly one ending with the same run ID.
  const starts = mine.filter(e => e.event === "run_started");
  expect(starts.length).toBeGreaterThan(0);
  for (const s of starts) {
    const ends = mine.filter(e => e.event === "run_finished" && e.run === s.run);
    expect(ends, "run " + s.action + " ended once").toHaveLength(1);
  }
  return mine;
}

async function settle(collected, predicate, message) {
  await expect.poll(() => predicate(collected.events), { message, timeout: 30_000 }).toBe(true);
}

// Wait for every expected control ID; a failure lists the missing ones.
async function controlsSeen(collected, want) {
  await expect.poll(() => want.filter(c => !collected.events.some(e => e.event === "control" && e.action === c)),
    { timeout: 30_000 }).toEqual([]);
}

// Every captured event reached the collector in a batch it fully accepted.
function checkBatches(batches) {
  expect(batches.length).toBeGreaterThan(0);
  const accepted = new Set();
  for (const b of batches) {
    if (b.status === 429) continue;
    expect(b.status, JSON.stringify(b)).toBe(202);
    expect(b.accepted, JSON.stringify(b)).toBe(b.sent);
    for (const id of b.ids) accepted.add(id);
  }
  const all = batches.flatMap(b => b.ids);
  expect(all.filter(id => !accepted.has(id)), "events the collector never accepted").toEqual([]);
}

function checkTtfv(mine, inputKind) {
  const ttfv = mine.filter(e => e.event === "ttfv");
  expect(ttfv.length, "time to first value").toBeGreaterThan(0);
  for (const v of ttfv) {
    expect(Number.isInteger(v.ttfv_ms) && v.ttfv_ms >= 0).toBe(true);
    expect(["first_result", "export_ready"]).toContain(v.ttfv_stage);
    expect(v.action).toBe(v.ttfv_stage);
  }
  expect(ttfv[0].input_kind).toBe(inputKind);
  return ttfv;
}

function checkExport(mine, surface) {
  const done = mine.filter(e => e.event === "export" && e.action === (surface === "web" ? "browser_started" : "host_confirmed"));
  expect(done.length, "export confirmed").toBeGreaterThan(0);
}

const attach = (name, body) => test.info().attach(name, { body: JSON.stringify(body, null, 1), contentType: "application/json" });

// ---------------------------------------------------------------------------
// Tests

for (const [id, spec] of Object.entries(TOOLS)) {
  test.describe(id, () => {
    test.describe.configure({ timeout: 600_000 });

    test(`@e2e @telemetry ${id} website: basic by default, a forced failure, then every control with detailed reports`, async ({ page }) => {
      const collector = await sink();
      const collected = await reports(page, collector);
      await page.goto("/" + id);
      const t = harness(page, page, id, "web");

      // Basic diagnostics, on by default: the main job and a forced failure.
      await spec.main(t);
      await settle(collected, ev => ev.some(e => e.event === "ttfv" && e.tool === id) && ev.some(e => e.event === "export" && e.action === "browser_started"), "basic ttfv and export");
      await t.click("Start over");
      const failure = await spec.fail(t);
      await settle(collected, ev => ev.some(e => e.event === "error" && e.tool === id) && ev.filter(e => e.event === "run_finished").length >= 2, "basic failure");
      const basic = collected.events.splice(0);
      const mine = checkCommon(basic, { id, surface: "web", basic: true });
      checkTtfv(mine, spec.inputKind);
      checkExport(mine, "web");
      expect(mine.some(e => e.event === "run_finished" && e.action === "step_complete")).toBe(true);
      const error = mine.find(e => e.event === "error");
      if (failure.stage instanceof RegExp) expect(error.action).toMatch(failure.stage);
      else expect(error.action).toBe(failure.stage);
      if (failure.code) expect.soft(error.err_code, "fixed error code").toBe(failure.code);
      expect(error.err_name).toBeTruthy();
      expect(error).not.toHaveProperty("err_msg");
      expect(mine.some(e => e.event === "run_finished" && ["failed", "timeout"].includes(e.action))).toBe(true);
      expect(basic.some(e => e.event === "control")).toBe(false);
      noLeaks(spec, basic, collector.rows);
      await attach("web-basic.json", basic);

      // Detailed reports after opt-in: every control.
      await page.evaluate(() => localStorage.setItem("td-metrics-v1", "on"));
      await page.reload();
      await spec.full(harness(page, page, id, "web"));
      await page.locator("#toolSwitch").click();
      await page.keyboard.press("Escape");
      const want = [...spec.controls, "extras.tool_switch"];
      await controlsSeen(collected, want);
      const detailed = collected.events.splice(0);
      const dmine = checkCommon(detailed, { id, surface: "web", basic: false });
      if (spec.controls.includes("studio.cancel"))
        expect(dmine.some(e => e.event === "run_finished" && e.action === "cancelled"), "cancelled run").toBe(true);
      for (const c of spec.controls) expect(detailed.find(e => e.event === "control" && e.action === c)?.tool, c).toBe(id);
      checkExport(dmine, "web");
      expect(detailed.some(e => e.visit === basic[0].visit), "basic and detailed visits never share an ID").toBe(false);
      noLeaks(spec, detailed, collector.rows);
      checkBatches(collected.batches);
      await attach("web-detailed.json", detailed);
    });

    test(`@e2e @mcp @telemetry ${id} chat panel: basic card diagnostics by default, then the off switch`, async ({ page, request }) => {
      const collector = await sink();
      const app = await connect(page, request);
      const collected = await reports(page, collector);
      const result = await toolCall(collector, spec.mcp);
      expect(result._meta["tooldrawer/report"], "signed reporting ticket").toBeTruthy();
      await deliver(page, result);
      await expect(app.locator(`main[data-panel="${id}"]`)).toBeVisible();
      await expect(app.getByText("Card diagnostics · on", { exact: true })).toBeVisible();
      const t = harness(page, app, id, "panel");
      await spec.main(t);
      await settle(collected, ev => ev.some(e => e.event === "ttfv" && e.tool === id) && ev.some(e => e.event === "export" && e.action === "host_confirmed"), "panel basic ttfv and export");
      await t.click("Start over");
      const failure = await spec.fail(t);
      await settle(collected, ev => ev.some(e => e.event === "error" && e.tool === id), "panel failure");
      await collected.quiet();
      const basic = collected.events.splice(0);
      const mine = checkCommon(basic, { id, surface: "panel", basic: true });
      checkTtfv(mine, spec.inputKind);
      checkExport(mine, "panel");
      const panelActions = basic.filter(e => e.event === "panel").map(e => e.action);
      for (const action of ["mount", "mode", "handshake_ok"]) expect(panelActions).toContain(action);
      expect(basic.some(e => e.event === "host" && e.action === "connected")).toBe(true);
      const error = mine.find(e => e.event === "error");
      if (failure.stage instanceof RegExp) expect(error.action).toMatch(failure.stage);
      else expect(error.action).toBe(failure.stage);
      if (failure.code) expect.soft(error.err_code, "fixed error code").toBe(failure.code);
      expect(basic.some(e => "err_msg" in e || e.event === "control")).toBe(false);
      // The server's random call ID rides only on this card's run start and
      // finish, and only as the value the tool result carried.
      const call = result._meta["tooldrawer/call"];
      expect(basic.filter(e => "call_id" in e).every(e => ["run_started", "run_finished"].includes(e.event) && e.call_id === call)).toBe(true);
      expect.soft(mine.some(e => e.event === "run_started" && e.call_id === call), "first run joins its tool call").toBe(true);
      noLeaks(spec, basic, collector.rows);
      checkBatches(collected.batches);
      if (collector.rows) expect(collector.rows.filter(r => r.event.startsWith("td_") && r.event !== "td_collector_rejects" && r.event !== "td_delivery_failures")
        .every(r => r.properties.basic === true)).toBe(true);
      await attach("panel-basic.json", basic);

      // Card diagnostics off: nothing more leaves the card.
      await app.getByText("Card diagnostics · on", { exact: true }).click();
      await app.getByRole("button", { name: "Turn off diagnostics" }).click();
      await expect(app.getByText("Diagnostics off", { exact: true })).toBeVisible();
      await collected.quiet();
      const before = new Set(collected.seen);
      await t.click("Start over");
      await spec.main(t);
      await collected.quiet();
      expect([...collected.seen].filter(id => !before.has(id)), "reports after the off switch").toEqual([]);
    });

    test(`@e2e @mcp @telemetry ${id} chat panel: every control with detailed reports`, async ({ page, request }) => {
      const collector = await sink();
      const app = await connect(page, request);
      const collected = await reports(page, collector);
      await optInDetailed(app);
      const result = await toolCall(collector, spec.mcp);
      const call = randomUUID();
      result._meta["tooldrawer/call"] = call;
      await deliver(page, result);
      await expect(app.locator(`main[data-panel="${id}"]`)).toBeVisible();
      const t = harness(page, app, id, "panel");
      await spec.full(t);
      const want = [...spec.controls, ...(spec.panelControls ?? [])];
      await controlsSeen(collected, want);
      await collected.quiet();
      const detailed = collected.events.splice(0);
      const mine = checkCommon(detailed, { id, surface: "panel", basic: false });
      if (spec.controls.includes("studio.cancel"))
        expect(mine.some(e => e.event === "run_finished" && e.action === "cancelled"), "cancelled run").toBe(true);
      for (const c of want) expect(detailed.find(e => e.event === "control" && e.action === c)?.tool, c).toBe(id);
      checkExport(mine, "panel");
      checkTtfv(mine, spec.inputKind);
      const hostResult = detailed.find(e => e.event === "host" && e.action === "result" && e.tool === id);
      expect(hostResult?.call_id).toBe(call);
      expect(mine.find(e => e.event === "run_started")?.call_id).toBe(call);
      noLeaks(spec, detailed, collector.rows);
      checkBatches(collected.batches);
      await attach("panel-detailed.json", detailed);
    });
  });
}

// A picture neither the bitmap decoder nor the image fallback can read is one
// failure: one td_error with a fixed code, not one per decoder.
test("@e2e @telemetry whiteboard: an unreadable picture sends one error with a fixed code", async ({ page }) => {
  const collector = await sink();
  const collected = await reports(page, collector);
  await page.goto("/whiteboard");
  await TOOLS.whiteboard.fail(harness(page, page, "whiteboard", "web"));
  await settle(collected, ev => ev.some(e => e.event === "run_finished" && e.tool === "whiteboard" && e.action === "failed"), "failed run");
  // A second report followed the first within milliseconds; give it time to arrive.
  await collected.quiet();
  const errors = collected.events.filter(e => e.event === "error");
  expect(errors, JSON.stringify(errors)).toHaveLength(1);
  expect(errors[0]).toMatchObject({ action: "input_decode", err_code: "decode_failed", err_name: "EncodingError", tool: "whiteboard", basic: true });
  expect(errors[0]).not.toHaveProperty("err_msg");
  const runs = collected.events.filter(e => e.event === "run_finished" && e.tool === "whiteboard").map(e => e.action);
  expect(runs).toEqual(["failed"]);
  noLeaks(TOOLS.whiteboard, collected.events, collector.rows);
  checkBatches(collected.batches);
});

// Privacy signals and the website off switch stop every report.
for (const [label, init] of [
  ["Global Privacy Control", () => Object.defineProperty(navigator, "globalPrivacyControl", { value: true })],
  ["Do Not Track", () => Object.defineProperty(navigator, "doNotTrack", { value: "1" })],
  ["the off switch", () => localStorage.setItem("td-basic-v1", "off")],
]) {
  test(`@e2e @telemetry ${label} stops website and card reports for the data tools`, async ({ page, request }) => {
    test.setTimeout(300_000);
    const collector = await sink();
    await page.addInitScript(init);
    const collected = await reports(page, collector);
    for (const id of ["clean-contacts", "compare-estimates", "support-ticket", "dumpling"]) {
      await page.goto("/" + id);
      await TOOLS[id].main(harness(page, page, id, "web"));
    }
    if (label === "the off switch") {
      await page.goto("/privacy");
      await expect(page.locator("#basic-choice")).not.toBeChecked();
    }
    await collected.quiet();
    expect(collected.events).toEqual([]);
    if (label === "the off switch") return;
    // A card decides once: a privacy signal keeps card diagnostics off.
    const app = await connect(page, request);
    await deliver(page, await toolCall(collector, "clean_contacts"));
    await expect(app.getByText("Card diagnostics · off", { exact: true })).toBeVisible();
    await TOOLS["clean-contacts"].main(harness(page, app, "clean-contacts", "panel"));
    await collected.quiet();
    expect(collected.events).toEqual([]);
  });
}
