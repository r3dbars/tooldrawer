import { randomUUID } from "node:crypto";
import { test, expect, rpc, localMedia } from "./fixture.mjs";
import { intercepted } from "./capture-metrics.mjs";
import { stripUnsafeFields, validEvent } from "../../src/worker/observability.js";
import { CALL_LINKS } from "../../src/telemetry/vocab.js";

// Real Chrome, real page and card builds: every run's visit has a device
// capability snapshot queued before its first run_started, and a card run
// opened by a chat result says whether it joins that call (call_id and
// call_link). The card boots on Text to Speech and the result names Redact, whose code loads on first use, so this also proves the card
// opens a tool that was not loaded yet. Synthetic inputs only. the real
// Worker runs in memory for the tool call. Nothing leaves this machine.

const VIDEO = "aaaaaaaaaaa";
const CUES = [
  { start: 1, dur: 2, text: "A synthetic orchard talk begins." },
  { start: 4, dur: 2, text: "The periwinkle lantern glows." },
];
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const name = e => e.event + "/" + e.action;

// Every report the page or card posts, in order, answered here.
async function captureReports(page) {
  const events = [];
  const cors = { "access-control-allow-origin": "*", "access-control-allow-methods": "POST", "access-control-allow-headers": "content-type" };
  await page.context().route(/\/api\/(panel-)?events$/, route => {
    const req = route.request();
    // Answered here, so the fixture does not count it as an unexpected write.
    intercepted.add(req);
    if (req.method() === "POST") {
      const body = JSON.parse(req.postData() || "null");
      events.push(...(Array.isArray(body) ? body : body?.events ?? []));
    }
    return route.fulfill({ status: 202, headers: { ...cors, "x-accepted-events": "8" } });
  });
  await page.context().route(/\/api\/youtube\/[A-Za-z0-9_-]{11}$/, route =>
    route.fulfill({ json: { title: "Synthetic orchard talk", language: "en", cues: CUES },
      headers: { "access-control-allow-origin": "*" } }));
  await page.context().route("https://i.ytimg.com/**", route => route.abort());
  return events;
}

// The first run_started of `tool`, and whether its visit's snapshot came first.
function snapshotLeads(events, tool) {
  const start = events.findIndex(e => e.event === "run_started" && e.tool === tool);
  expect(start, "a run started: " + events.map(name).join(", ")).toBeGreaterThanOrEqual(0);
  const snap = events.findIndex(e => e.event === "capability" && e.action === "snapshot" && e.visit === events[start].visit);
  expect(snap, "the visit has a snapshot: " + events.map(name).join(", ")).toBeGreaterThanOrEqual(0);
  expect(snap, "the snapshot was queued before the first run start").toBeLessThan(start);
  for (const e of [events[snap], events[start]])
    expect(validEvent(stripUnsafeFields(structuredClone(e))), name(e) + " passes the collector").toBe(true);
  return { start: events[start], snapshot: events[snap], order: events.map(name) };
}

test("@telemetry @web the first run of a website visit is preceded by its capability snapshot", async ({ page }, info) => {
  const events = await captureReports(page);
  await page.goto("/youtube");
  await page.locator("#yt-url").fill("https://youtu.be/" + VIDEO);
  await page.locator("#yt-url").press("Enter");
  await expect(page.locator(".yt-view")).toContainText("2 captions", { timeout: 30_000 });
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  await expect.poll(() => events.some(e => e.event === "run_finished" && e.tool === "youtube")).toBe(true);
  const { start, snapshot, order } = snapshotLeads(events, "youtube");
  expect(start.surface).toBe("web");
  expect(start.basic).toBe(true);
  expect("call_link" in start, "call_link is for cards only").toBe(false);
  expect(typeof snapshot.wasm_simd).toBe("boolean");
  await info.attach("web-order.json", { body: JSON.stringify(order, null, 1), contentType: "application/json" });
});

test("@telemetry @mcp a card result for a tool that has not loaded opens it, and its first run joins the call after the snapshot", async ({ page, request }, info) => {
  const { default: worker } = await import("../../src/worker/index.js");
  const env = { APP_METRICS: "on", MCP_POSTHOG: "on", MCP_SESSION_KEY: "ab".repeat(32), POSTHOG_REGION: "us",
    POSTHOG_PROJECT_TOKEN: "synthetic", RELEASE_SHA: "c".repeat(40) };
  const previous = globalThis.fetch;
  globalThis.fetch = async () => new Response();
  let result;
  try {
    const res = await worker.fetch(new Request("https://tooldrawer.app/mcp", { method: "POST",
      headers: { "content-type": "application/json", "user-agent": "Claude-User", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: randomUUID(), method: "tools/call",
        params: { name: "redact", arguments: { text: "Write to periwinkle@example.org." } } }) }),
    env, { waitUntil() {} });
    ({ result } = await res.json());
  } finally { globalThis.fetch = previous; }
  const call = result._meta["tooldrawer/call"];
  expect(call).toMatch(UUID);
  expect(result._meta["tooldrawer/report"], "a signed reporting ticket").toBeTruthy();

  const events = await captureReports(page);
  const { resources } = await rpc(request, "resources/list", {});
  const { contents } = await rpc(request, "resources/read", { uri: resources[0].uri });
  await page.goto("/health");
  await page.route("**/*", route => localMedia(route, { examples: true }) ?? route.fallback());
  await page.setContent(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
    <style>body{margin:0}iframe{display:block;width:100%;height:100vh;border:0}</style><iframe></iframe>`);
  await page.evaluate(html => {
    const frame = document.querySelector("iframe");
    window.methods = [];
    window.addEventListener("message", event => {
      if (event.source !== frame.contentWindow || event.data?.jsonrpc !== "2.0") return;
      const { method, params, id } = event.data;
      window.methods.push(method);
      if (id == null) return;
      const reply = method === "ui/initialize" ? {
        protocolVersion: params.protocolVersion, hostInfo: { name: "Claude", version: "1" },
        hostCapabilities: { updateModelContext: { structuredContent: {} }, downloadFile: {} }, hostContext: {},
      } : {};
      event.source.postMessage({ jsonrpc: "2.0", id, result: reply }, "*");
    });
    window.deliver = (method, params) => frame.contentWindow.postMessage({ jsonrpc: "2.0", method: "ui/notifications/" + method, params }, "*");
    frame.srcdoc = html;
  }, contents[0].text);
  await page.waitForFunction(() => window.methods.includes("ui/notifications/initialized"), null, { timeout: 15_000 });
  const card = page.frameLocator("iframe");
  // The card boots on Text to Speech.
  await expect(card.locator('main[data-panel="voice"]')).toBeVisible();
  await page.evaluate(r => window.deliver("tool-result", r), result);
  // The requested tool opens once its code has loaded, with the link applied.
  await expect(card.locator('main[data-panel="redact"]')).toBeVisible({ timeout: 20_000 });
  await expect(card.getByText("Card diagnostics · on", { exact: true })).toBeVisible();
  await expect(card.getByRole("textbox", { name: "Or paste text to redact…" })).toHaveValue(/periwinkle/);
  await card.getByRole("button", { name: "Review text", exact: true }).click();
  await expect(card.getByRole("textbox", { name: "Review redacted text" })).toHaveValue(/\[redacted\]/);
  await page.frames()[1].evaluate(() => window.dispatchEvent(new Event("pagehide")));
  await expect.poll(() => events.some(e => e.event === "run_finished" && e.tool === "redact")).toBe(true);

  const { start, order } = snapshotLeads(events, "redact");
  expect(start.surface).toBe("panel");
  expect(start.basic).toBe(true);
  expect(start.call_id, "the first run carries the server's call ID").toBe(call);
  expect(start.call_link).toBe("linked");
  for (const e of events.filter(e => "call_link" in e)) {
    expect(e.event).toBe("run_started");
    expect(CALL_LINKS).toContain(e.call_link);
  }
  expect(JSON.stringify(events)).not.toMatch(/orchard|periwinkle|youtu\.be/);
  await info.attach("card-order.json", { body: JSON.stringify(order, null, 1), contentType: "application/json" });
});
