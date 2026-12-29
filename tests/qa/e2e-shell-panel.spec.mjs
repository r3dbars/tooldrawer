import { capture, ticketOf } from "./capture-metrics.mjs";
import { validEvent } from "../../src/worker/event-schema.js";
import { CONTROL_SET } from "../../src/telemetry/controls/index.js";
import { BASIC_FIELD_SET, basicEvent } from "../../src/telemetry/basic.js";
import { test, expect, rpc, localMedia } from "./fixture.mjs";

// End to end for the chat card shell: every home, library, drawer and privacy
// control in each simulated host, from the signed ticket to the stored row.
// The real Worker runs in memory with synthetic credentials. Nothing leaves
// this machine. A real signed-in host still needs its own check.

const SEARCH = "quarterly voice memo";
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

const HOSTS = [
  // name, client label, sandbox, host capabilities, MCP clientInfo name
  { name: "Claude", client: "claude", sandbox: "", links: false, info: "claude-ai" },
  { name: "ChatGPT", client: "openai", sandbox: "", links: false, info: "openai-mcp" },
  { name: "Grok Bot", client: "grok", sandbox: "allow-scripts", links: true, info: "grok" },
  { name: "Links only", client: "other", sandbox: "allow-scripts", links: true, info: "some-client" },
  { name: "T3 Code", client: "t3", sandbox: "allow-scripts allow-forms", links: false, info: "t3-code" },
  { name: "Codex", client: "codex", sandbox: "allow-scripts allow-forms", links: false, info: "codex-mcp-client" },
];

async function memoryWorker() {
  const { default: worker } = await import("../../src/worker/index.js");
  const { randomUUID } = await import("node:crypto");
  const env = { RELEASE_SHA: "b".repeat(40), APP_METRICS: "on", MCP_POSTHOG: "on",
    MCP_SESSION_KEY: "cd".repeat(32), POSTHOG_REGION: "us", POSTHOG_PROJECT_TOKEN: "synthetic",
    EVENT_LIMIT: { limit: async () => ({ success: true }) },
    PANEL_ORIGINS: "https://tooldrawer-app.web-sandbox.oaiusercontent.com",
    SENTRY_DSN: "https://" + "c".repeat(32) + "@o1.ingest.sentry.io/1" };
  const rows = [];
  async function post(path, body, headers = {}) {
    const jobs = [], previous = globalThis.fetch;
    try {
      globalThis.fetch = async (url, opts) => {
        if (url === "https://o1.ingest.sentry.io/api/1/envelope/") return new Response();
        if (url !== "https://us.i.posthog.com/batch/") throw Error("Unexpected sink");
        for (const event of JSON.parse(opts.body).batch) rows.push(event);
        return new Response();
      };
      const res = await worker.fetch(new Request("https://tooldrawer.app" + path, {
        method: "POST", headers: { "content-type": "application/json", origin: env.PANEL_ORIGINS,
          "user-agent": "QA", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) }),
      env, { waitUntil: task => jobs.push(task) });
      await Promise.all(jobs);
      return res;
    } finally { globalThis.fetch = previous; }
  }
  return {
    rows, post,
    async call(name, args, headers) {
      const res = await post("/mcp", { jsonrpc: "2.0", id: randomUUID(), method: "tools/call",
        params: { name, arguments: args } }, headers);
      return (await res.json()).result;
    },
    // Forward captured card reports through the endpoint and ticket they used.
    async ingest(events) {
      let accepted = 0;
      for (let i = 0; i < events.length;) {
        const ticket = ticketOf.get(events[i]);
        const batch = [];
        while (i < events.length && batch.length < 8 && ticketOf.get(events[i]) === ticket) batch.push(events[i++]);
        const res = ticket
          ? await post("/api/panel-events", { ticket, events: batch }, { "content-type": "text/plain" })
          : await post("/api/events", batch);
        expect(res.status, JSON.stringify(batch).slice(0, 300)).toBe(202);
        expect(Number(res.headers.get("x-accepted-events"))).toBe(batch.length);
        accepted += batch.length;
      }
      return accepted;
    },
  };
}

async function connect(page, request, host) {
  const { resources } = await rpc(request, "resources/list", {});
  const { contents } = await rpc(request, "resources/read", { uri: resources[0].uri });
  await page.goto("/health");
  await page.route("**/*", route => localMedia(route, { examples: true }) ?? route.abort());
  await page.setContent(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
    <style>body{margin:0}iframe{display:block;width:100%;height:100vh;border:0}</style>
    <iframe ${host.sandbox ? `sandbox="${host.sandbox}"` : ""}></iframe>`);
  await page.evaluate(({ html, name, links }) => {
    const frame = document.querySelector("iframe");
    window.methods = [];
    window.opened = [];
    window.saves = [];
    window.sent = [];
    window.addEventListener("message", event => {
      if (event.source !== frame.contentWindow || event.data?.jsonrpc !== "2.0") return;
      const { method, params, id } = event.data;
      window.methods.push(method);
      if (method === "ui/open-link") window.opened.push(params.url);
      if (method === "ui/download-file") window.saves.push(params.contents[0].resource);
      // A run outcome (labels only) is kept apart from what the person shared.
      if (method === "ui/update-model-context") (params?._meta?.["tooldrawer/run-outcome"] ? (window.outcomes ||= []) : window.sent).push(params);
      if (id == null) return;
      const result = method === "ui/initialize" ? {
        protocolVersion: params.protocolVersion, hostInfo: { name, version: "1" },
        hostCapabilities: links ? { openLinks: {} } : { updateModelContext: { structuredContent: {} }, downloadFile: {} },
        hostContext: {},
      } : {};
      event.source.postMessage({ jsonrpc: "2.0", id, result }, "*");
    });
    window.deliver = (method, params) => frame.contentWindow.postMessage({ jsonrpc: "2.0", method: "ui/notifications/" + method, params }, "*");
    frame.srcdoc = html;
  }, { html: contents[0].text, name: host.name, links: host.links });
  await page.waitForFunction(() => window.methods.includes("ui/notifications/initialized"), null, { timeout: 10000 });
  return page.frameLocator("iframe");
}

const deliver = (page, method, params) => page.evaluate(([m, p]) => window.deliver(m, p), [method, params]);

function checkBasic(events) {
  for (const e of events) {
    expect(e.basic, JSON.stringify(e)).toBe(true);
    expect(e.surface).toBe("panel");
    expect(basicEvent(e.event, e.action), e.event + "/" + e.action).toBe(true);
    for (const key of Object.keys(e)) expect(BASIC_FIELD_SET.has(key), e.event + "." + key).toBe(true);
    expect(ticketOf.has(e), "basic card events travel with the ticket").toBe(true);
  }
}

for (const host of HOSTS) {
  test(`@e2e @telemetry @mcp ${host.name} card shell: basic by default, every home and drawer control when detailed, and the off switch`, async ({ page, request }) => {
    test.setTimeout(150_000);
    const worker = await memoryWorker();
    const init = await worker.post("/mcp", { jsonrpc: "2.0", id: 1, method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: host.info, version: "1.0" } } });
    const session = init.headers.get("Mcp-Session-Id");
    expect(session, "initialize issues a signed session").toBeTruthy();
    const home = await worker.call("open_tool", { tool_id: "home" }, { "Mcp-Session-Id": session });
    const ticket = home._meta["tooldrawer/report"];
    const call = home._meta["tooldrawer/call"];
    expect(ticket).toBeTruthy();
    expect(call).toMatch(UUID);

    const frame = await connect(page, request, host);
    const events = await capture(page);
    await deliver(page, "tool-result", home);
    const main = frame.getByRole("main");
    await expect(main).toHaveAttribute("data-panel", "home");

    // 1. Basic card diagnostics start on their own with the ticket.
    await expect(frame.getByText("Card diagnostics · on", { exact: true })).toBeVisible();
    await expect.poll(() => events.map(e => e.event + ":" + e.action)).toEqual(expect.arrayContaining([
      "page_viewed:panel", "host:connected", "panel:mount", "panel:handshake_ok", "panel:mode", "panel:ticket", "tool_opened:library",
    ]));
    const handshake = events.find(e => e.event === "panel" && e.action === "handshake_ok");
    expect(handshake.host_app).toBeTruthy();
    expect(events.find(e => e.event === "host" && e.action === "connected").client).toBe(host.client);

    // Presses while basic produce no control events.
    await main.getByRole("button", { name: "Recent", exact: true }).click();
    await main.getByRole("button", { name: "All", exact: true }).click();
    await page.waitForTimeout(300);
    checkBasic(events);
    expect(events.some(e => e.event === "control" || e.event === "action_taken" || e.event === "interaction")).toBe(false);
    const basicCount = events.length;
    const basicVisit = events[0].visit;

    // 2. Detailed opt-in under Device & privacy.
    await main.getByText("Device & privacy").click();
    const consent = frame.getByRole("checkbox", { name: /Share tool use/ });
    await expect(consent).not.toBeChecked();
    await consent.check();
    await expect.poll(() => events.slice(basicCount).some(e => !e.basic && e.event === "page_viewed")).toBe(true);
    const detailedVisit = events.slice(basicCount).find(e => !e.basic).visit;
    expect(detailedVisit).not.toBe(basicVisit);

    // Library controls.
    await main.getByRole("button", { name: "Favorites", exact: true }).click();
    await main.getByRole("button", { name: "Recent", exact: true }).click();
    await main.getByRole("button", { name: "All", exact: true }).click();
    await main.getByRole("button", { name: "Favorite Speech to Text", exact: true }).click();
    const search = main.getByRole("searchbox");
    const clear = main.getByRole("button", { name: "Clear search", exact: true });
    const tools = main.locator(".lib-open");
    const before = await tools.allTextContents();
    expect(before.length).toBeGreaterThan(1);
    await expect(clear).toBeHidden();
    await search.fill(SEARCH);
    await search.press("Tab");
    await expect(clear).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(search).toHaveValue("");
    await expect(search).toBeFocused();
    await expect(clear).toBeHidden();
    await expect(tools).toHaveText(before);
    await main.getByText("Copy diagnostics").click();
    await main.getByText("Diagnostics log").click();
    await frame.getByRole("button", { name: "Copy report" }).click();
    await frame.getByRole("button", { name: "Clear", exact: true }).click();
    await main.getByText("Clear recent tools").click();
    page.once("dialog", d => d.accept());
    await main.getByText("Clear downloads").click();
    await expect(main).toContainText(/Cleared|Nothing to clear|Site storage/);
    await main.getByText("Device & privacy").click();
    // Open the second row, not Text to Speech, which the host call opens below.
    await main.locator(".lib-open").nth(1).click();
    await expect(main).not.toHaveAttribute("data-panel", "home");
    await expect(main).not.toHaveAttribute("data-panel", "voice");

    // Header brand back home, then the switcher, the drawer and the keyboard shortcut.
    await frame.getByRole("button", { name: "Open ToolDrawer home" }).click();
    await expect(main).toHaveAttribute("data-panel", "home");
    await frame.locator("#toolSwitch").click();
    const drawer = frame.locator("#toolDrawer");
    await expect(drawer).toBeVisible();
    const cats = drawer.locator("button[data-cat]");
    await cats.nth(1).click();
    await drawer.locator("button.dr-item[data-tool]").first().click();
    await expect(drawer).toBeHidden();
    await frame.locator("#toolSwitch").click();
    await expect(drawer).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
    await frame.locator("body").click({ position: { x: 2, y: 2 } });
    await page.keyboard.press("Control+k");
    await expect(drawer).toBeVisible();
    if (host.links) {
      // Inside a links-capable host the drawer's site link goes through the host.
      await frame.locator("#drawerBrowse").click();
      await expect.poll(() => page.evaluate(() => window.opened.length)).toBe(1);
      await frame.locator("#toolSwitch").click().catch(() => {});
    }
    if (!(await drawer.isVisible())) await frame.locator("#toolSwitch").click();
    await frame.getByRole("button", { name: "Open ToolDrawer home library" }).click();
    await expect(main).toHaveAttribute("data-panel", "home");

    // 3. Host payload paths: an unchanged replay and a stale result.
    const voice = await worker.call("read_aloud", { text: "The red kite sailed over the dunes.", voice: "af_nova" });
    await deliver(page, "tool-result", voice);
    await expect(main).toHaveAttribute("data-panel", "voice");
    // An identical replay is ignored. A second call with the same arguments is unchanged.
    const again = await worker.call("read_aloud", { text: "The red kite sailed over the dunes.", voice: "af_nova" });
    await deliver(page, "tool-result", again);
    await expect.poll(() => events.some(e => e.event === "host" && e.action === "unchanged")).toBe(true);
    await deliver(page, "tool-input", { arguments: { text: "First draft line.", voice: "af_heart" } });
    await deliver(page, "tool-input", { arguments: { text: "Second draft line.", voice: "af_heart" } });
    const first = await worker.call("read_aloud", { text: "First draft line.", voice: "af_heart" });
    await deliver(page, "tool-result", first);
    await expect.poll(() => events.some(e => e.event === "host" && e.action === "stale")).toBe(true);
    const missing = await worker.call("open_tool", { tool_id: "not-a-real-tool" });
    await deliver(page, "tool-result", missing);
    await expect.poll(() => events.some(e => e.event === "host" && e.action === "launch_failed")).toBe(true);

    // Clearing downloads in an opaque card reports the denied storage, never a reasonless page error.
    expect(events.filter(e => ["issue", "error"].includes(e.event) && ["promise", "script"].includes(e.action))).toEqual([]);
    const controls = () => events.filter(e => e.event === "control").map(e => e.action);
    const expected = ["library.settings", "library.filter_favorites", "library.filter_recent", "library.filter_all",
      "library.favorite", "library.search", "library.search_clear", "library.copy_diagnostics", "diagnostics.copy_report", "diagnostics.clear",
      "library.recent_clear", "library.clear_downloads", "library.open_tool", "app.home", "extras.tool_switch",
      "app.drawer_category", "app.drawer_tool", "app.drawer_close", "app.switcher_key", "app.library",
      ...(host.links ? ["app.drawer_browse", "host.open_site"] : [])];
    await expect.poll(controls).toEqual(expect.arrayContaining(expected));
    for (const id of controls()) expect(CONTROL_SET.has(id), id).toBe(true);
    const fav = events.find(e => e.action === "library.favorite");
    expect(fav).toMatchObject({ tool: "transcribe", on: true });
    const searches = events.filter(e => e.event === "control" && e.action.startsWith("library.search"));
    expect(searches.map(e => e.action)).toEqual(["library.search", "library.search_clear"]);
    const [searched, reset] = searches;
    expect(reset).toMatchObject({ surface: "panel", tool: "home" });
    expect(reset.seq).toBeGreaterThan(searched.seq);
    expect(reset.chars).toBeUndefined();
    expect(reset.count).toBeUndefined();
    expect(searched).toMatchObject({ chars: SEARCH.length, count: expect.any(Number) });
    expect(events.find(e => e.action === "app.drawer_tool")).toMatchObject({ tool: expect.any(String), index: expect.any(Number) });

    // 4. Every event passes the collector schema, carries no content, and is stored.
    for (const e of events) expect(validEvent(structuredClone(e)), JSON.stringify(e)).toBe(true);
    const sent = JSON.stringify(events).toLowerCase();
    for (const leak of [SEARCH, "quarterly", "red kite", "draft line", "af_nova", ticket.slice(0, 20)])
      expect(sent, leak).not.toContain(leak);
    expect(events.filter(e => !e.basic).every(e => e.visit === detailedVisit)).toBe(true);
    const n = await worker.ingest(events);
    const stored = worker.rows.filter(r => r.event.startsWith("td_"));
    expect(stored).toHaveLength(n);
    expect(stored.filter(r => r.event === "td_control" && r.properties.action === "library.search_clear")).toHaveLength(1);
    expect(stored.filter(r => r.event === "td_control").map(r => r.properties.action)).toEqual(expect.arrayContaining(expected));
    expect(stored.filter(r => r.properties.basic === true).every(r => r.properties.mcp_family !== undefined || host.info === "some-client")).toBe(true);
    expect(stored.every(r => r.properties.client === host.client && r.properties.surface === "panel")).toBe(true);
    expect(JSON.stringify(stored).toLowerCase()).not.toContain("quarterly");
    const mcp = worker.rows.filter(r => r.event === "$mcp_tool_call");
    expect(mcp.length).toBeGreaterThanOrEqual(4);
    expect(mcp.every(r => r.properties.call_id && r.properties.outcome && "$mcp_is_error" in r.properties)).toBe(true);
    expect(mcp.find(r => r.properties.call_id === call).properties).toMatchObject({
      session_evidence: "continued", $mcp_tool_name: "open_tool", tool: "home", outcome: "panel_offered" });

    // 5. Card diagnostics off stops every report from this card, detailed included.
    await frame.getByText("Card diagnostics · on", { exact: true }).click();
    await frame.getByRole("button", { name: "Turn off diagnostics" }).click();
    await expect(frame.getByText("Card diagnostics · off", { exact: true })).toBeVisible();
    const off = events.length;
    await frame.locator("#toolSwitch").click();
    await page.keyboard.press("Escape");
    await frame.getByRole("button", { name: "Open ToolDrawer home" }).click().catch(() => {});
    await deliver(page, "tool-result", home);
    await page.waitForTimeout(800);
    expect(events.slice(off)).toEqual([]);
  });
}

for (const signal of ["globalPrivacyControl", "doNotTrack"]) for (const host of [HOSTS[0], HOSTS[1], HOSTS[4]]) {
  test(`@e2e @telemetry @mcp ${host.name} card sends nothing with ${signal}, even after pressing shell controls`, async ({ page, request }) => {
    await page.addInitScript(key => {
      Object.defineProperty(navigator, key, { value: key === "doNotTrack" ? "1" : true });
    }, signal);
    const worker = await memoryWorker();
    const home = await worker.call("open_tool", { tool_id: "home" });
    const frame = await connect(page, request, host);
    const events = await capture(page);
    await deliver(page, "tool-result", home);
    await expect(frame.getByText("Card diagnostics · off", { exact: true })).toBeVisible();
    const main = frame.getByRole("main");
    await main.getByRole("button", { name: "Favorites", exact: true }).click();
    await main.getByRole("button", { name: "All", exact: true }).click();
    await frame.locator("#toolSwitch").click();
    await page.keyboard.press("Escape");
    await main.locator(".lib-open").first().click();
    await page.waitForTimeout(800);
    expect(events).toEqual([]);
  });
}
