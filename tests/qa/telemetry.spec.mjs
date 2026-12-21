import { capture } from "./capture-metrics.mjs";
import { test, expect } from "@playwright/test";
import { rpc, localMedia, wav, download } from "./fixture.mjs";
import { validEvent } from "../../src/worker/observability.js";

const canary = "this-must-stay-local-4378";
function verify(events, surface) {
  expect(events.length).toBeGreaterThan(0);
  expect(JSON.stringify(events)).not.toContain(canary);
  for (const e of events) {
    expect(e.surface).toBe(surface);
    expect(validEvent(e), JSON.stringify(e)).toBe(true);
  }
}

test("@telemetry web choice gates reports and WAV export stays audible", async ({ page }) => {
  const events = await capture(page);
  await page.goto("/voice");
  await expect(page.locator("#v-playBtn")).toBeVisible();
  await page.goto("/privacy");
  const choice = page.locator("#usage-choice");
  await expect(choice).not.toBeChecked();
  expect(events).toEqual([]);
  await choice.check();
  await page.goto("/voice?test=" + canary);
  await page.evaluate((message) => window.dispatchEvent(new ErrorEvent("error", { message, error: new Error(message) })), canary);
  await page.locator("#v-playBtn").click();
  await expect
    .poll(() => events.some((e) => e.event === "playback" && e.action === "started"), { timeout: 120000 })
    .toBe(true);
  const route = events.find(e => e.event === "tool_opened" && e.tool === "voice");
  expect(route.mount_ms).toBeGreaterThanOrEqual(route.ttfb_ms);
  expect(route.app_build).toMatch(/^[0-9a-f]{12}$/);
  const seconds = wav(await download(page, page.locator("#v-wavBtn"), /\.wav$/));
  await expect.poll(() => events.some((e) => e.action === "browser_started")).toBe(true);
  const run = events.find((e) => e.event === "run_started");
  const results = events.filter((e) => e.event === "run_finished");
  expect(results).toHaveLength(1);
  expect(results[0]).toMatchObject({ run: run.run, action: "ready", audio_s: Math.round(seconds) });
  expect(events.some((e) => e.event === "issue")).toBe(true);
  verify(events, "web");
  await page.goto("/privacy");
  await choice.uncheck();
  const count = events.length;
  await page.goto("/voice");
  await expect(page.locator("#v-playBtn")).toBeVisible();
  await page.goto("/privacy");
  await expect(choice).not.toBeChecked();
  expect(events).toHaveLength(count);
});

test("@telemetry simulated MCP panel keeps an independent choice and excludes arguments", async ({
  page,
  request,
}) => {
  const { resources } = await rpc(request, "resources/list");
  const { contents } = await rpc(request, "resources/read", { uri: resources[0].uri });
  const result = await rpc(request, "tools/call", { name: "read_aloud", arguments: { text: canary } });
  await page.goto("/health");
  await page.route("**/*", (r) => localMedia(r) ?? r.abort());
  const events = await capture(page);
  await page.setContent('<iframe style="width:100%;height:95vh"></iframe>');
  await page.evaluate((html) => {
    localStorage.setItem("td-metrics-v1", "on");
    const frame = document.querySelector("iframe");
    window.deliver = (params) =>
      frame.contentWindow.postMessage({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params }, "*");
    window.addEventListener("message", (e) => {
      if (e.source !== frame.contentWindow || e.data?.jsonrpc !== "2.0") return;
      const { method, id, params } = e.data;
      if (method === "ui/notifications/initialized") window.connected = true;
      if (id == null) return;
      const result =
        method === "ui/initialize"
          ? {
              protocolVersion: params.protocolVersion,
              hostInfo: { name: "Claude", version: "1" },
              hostCapabilities: { updateModelContext: { text: {} } },
              hostContext: { theme: "light" },
            }
          : {};
      e.source.postMessage({ jsonrpc: "2.0", id, result }, "*");
    });
    frame.srcdoc = html;
  }, contents[0].text);
  await page.waitForFunction(() => window.connected, null, { timeout: 10000 });
  const app = page.frameLocator("iframe");
  await app.locator("#toolSwitch").click();
  await app.getByRole("button", { name: "Open ToolDrawer home library" }).click();
  await app.getByText("Device & privacy").click();
  const box = app.getByRole("checkbox", { name: /Share tool use/ });
  await expect(box).not.toBeChecked();
  expect(events).toEqual([]);
  await box.check();
  const ref = crypto.randomUUID();
  result._meta["tooldrawer/call"] = ref;
  await page.evaluate((result) => window.deliver(result), result);
  await expect(app.locator("#v-reader")).toHaveText(canary);
  await expect
    .poll(() => events.some((e) => e.event === "host" && e.action === "result" && e.tool === "voice"))
    .toBe(true);
  expect(events.find((e) => e.action === "connected")).toMatchObject({
    client: "claude",
    share: true,
    download: false,
  });
  expect(events.find((e) => e.action === "result").call_id).toBe(ref);
  result._meta["tooldrawer/call"] = canary;
  await page.evaluate((result) => window.deliver(result), result);
  await expect.poll(() => events.some((e) => e.action === "unchanged")).toBe(true);
  expect(events.filter((e) => e.action === "result").at(-1).call_id).toBeUndefined();
  const contacts = await rpc(request, "tools/call", { name: "clean_contacts", arguments: {} });
  const runRef = crypto.randomUUID();
  contacts._meta["tooldrawer/call"] = runRef;
  await page.evaluate((result) => window.deliver(result), contacts);
  const panel = app.locator('main[data-panel="clean-contacts"]');
  await expect(panel).toBeVisible();
  await panel.getByRole("button", { name: "Try a sample", exact: true }).click();
  await expect
    .poll(
      () =>
        events.some((e) => e.event === "host" && e.action === "result" && e.tool === "clean-contacts") &&
        events.some((e) => e.event === "run_started" && e.tool === "clean-contacts") &&
        events.some((e) => e.event === "run_finished" && e.tool === "clean-contacts"),
    )
    .toBe(true);
  const hostResult = events.find((e) => e.event === "host" && e.action === "result" && e.tool === "clean-contacts");
  const started = events.find((e) => e.event === "run_started" && e.tool === "clean-contacts");
  const finished = events.find((e) => e.event === "run_finished" && e.tool === "clean-contacts");
  expect(hostResult.call_id).toBe(runRef);
  expect(started).toMatchObject({ call_id: hostResult.call_id });
  expect(finished).toMatchObject({ run: started.run, call_id: hostResult.call_id });
  verify(events, "panel");
});

test("@telemetry transcript errors and empty captions never report file names or video IDs", async ({ page }) => {
  const events = await capture(page);
  await page.goto("/privacy");
  await page.locator("#usage-choice").check();
  await page.goto("/transcribe");
  await page
    .locator("#tx-file")
    .setInputFiles({ name: canary + ".wav", mimeType: "audio/wav", buffer: Buffer.from(canary) });
  await expect(page.locator("#tx-err")).toBeVisible();
  await expect.poll(() => events.some((e) => e.action === "failed" && e.stage === "decode")).toBe(true);
  const id = "abcDE123_-4";
  await page.route("**/api/youtube/" + id, (r) => r.fulfill({ status: 404, json: { error: "no_captions" } }));
  await page.route("https://i.ytimg.com/**", (r) => r.abort());
  await page.goto("/transcribe#youtube=" + id);
  await page.locator("#yt-submit").click();
  await expect.poll(() => events.some((e) => e.action === "empty")).toBe(true);
  expect(JSON.stringify(events)).not.toContain(id);
  verify(events, "web");
});

test("@telemetry catalog queries, setup and small Android devices produce bounded reports", async ({page}) => {
  const events = await capture(page);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "deviceMemory", { value: 0.25 });
    localStorage.setItem("td-metrics-v1", "on");
    sessionStorage.setItem("td-metrics-v1", "malformed");
  });
  await page.goto("/?demo=1");
  const find = page.locator("dialog#find");
  const search = find.getByRole("searchbox", { name: "Search tools" });
  const results = find.locator("#results a");
  await page.keyboard.press("/");
  await expect(find).toBeVisible();
  await expect(search).toBeFocused();
  await search.fill(canary);
  await expect(results).toHaveCount(0);
  await expect(find.locator("#results")).toContainText("No matching tools");
  await search.blur();
  await expect.poll(() => events.some(e => e.action === "search_empty")).toBe(true);
  await search.fill("transcribe");
  const hits = await results.count();
  expect(hits).toBeGreaterThan(0);
  await search.blur();
  await expect.poll(() => events.some(e => e.action === "search_hit")).toBe(true);
  expect(events.filter(e => e.action === "search_empty")).toEqual([expect.objectContaining({ matches: 0 })]);
  expect(events.filter(e => e.action === "search_hit")).toEqual([expect.objectContaining({ matches: hits })]);
  await find.getByRole("button", { name: "Close search" }).click();
  await expect(find).toBeHidden();
  expect(events.every(e => e.ram === 1)).toBe(true);
  await page.goto("/#add-claude");
  const modal = page.locator("td-add-to-ai");
  await expect(modal).toBeVisible();
  await expect(modal.getByRole("link", { name: "Add to Claude" })).toBeInViewport();
  await expect.poll(() => events.some(e => e.action === "setup_host" && e.target === "claude")).toBe(true);
  // Keep the setup click local. The connector test separately checks the popup.
  const chat = modal.getByRole("link", {name:"Add to ChatGPT"});
  await chat.evaluate(el => el.addEventListener("click", e => e.preventDefault(), {once:true}));
  await chat.click();
  await expect(page).toHaveURL(/#add-chatgpt$/);
  await expect.poll(() => events.some(e => e.action === "setup_host" && e.target === "chatgpt")).toBe(true);
  await expect.poll(() => events.some(e => e.action === "install_open" && e.target === "chatgpt")).toBe(true);
  await expect.poll(() => events.some(e => ["copied","copy_failed"].includes(e.action) && e.target === "mcp")).toBe(true);
  verify(events,"web");
});

test("@telemetry directory, docs and lifecycle use fixed labels and per-view sequences", async ({page}) => {
  const events = await capture(page);
  await page.addInitScript(() => localStorage.setItem("td-metrics-v1", "on"));
  await page.goto("/tools?x="+canary);
  const search = page.locator('input[aria-controls="tools"]');
  await search.fill(canary);
  await search.blur();
  await expect.poll(()=>events.some(e=>e.action==="search_empty")).toBe(true);
  await search.fill("transcribe");
  const link = page.locator("#tools a.tool:visible").first();
  await link.evaluate(el => el.addEventListener("click", e => e.preventDefault(), {once:true}));
  await link.click();
  await expect.poll(() => events.some(e => e.action === "tool_card" && e.rank === 1)).toBe(true);
  await page.evaluate(()=>window.dispatchEvent(new Event("offline")));
  await expect.poll(() => events.some(e => e.action === "offline")).toBe(true);
  await page.goto("/docs");
  await page.locator(".codebox button").first().click();
  await expect.poll(()=>events.some(e=>["copied","copy_failed"].includes(e.action))).toBe(true);
  expect(events.map(e=>e.action)).toEqual(expect.arrayContaining(["tools","edited","offline","docs","button"]));
  const views = new Set(events.map(e=>e.view_id));
  expect(views.size).toBe(2);
  for (const id of views) {
    expect(id).toBeTruthy();
    const numbers=events.filter(e=>e.view_id===id).map(e=>e.seq).sort((a,b)=>a-b);
    expect(numbers).toEqual(numbers.map((_,i)=>i+1));
  }
  verify(events,"web");
});

test("@telemetry @transcribe a transcript run after Voice reports its own CPU backend, not the last tool's", async ({ page, request }) => {
  const { resources } = await rpc(request, "resources/list");
  const { contents } = await rpc(request, "resources/read", { uri: resources[0].uri });
  const voice = await rpc(request, "tools/call", { name: "read_aloud", arguments: { text: "A short line." } });
  const transcribe = await rpc(request, "tools/call", { name: "transcribe_audio", arguments: {} });
  await page.goto("/health");
  await page.route("**/*", (r) => localMedia(r) ?? r.abort());
  const events = await capture(page);
  await page.setContent('<iframe style="width:100%;height:95vh"></iframe>');
  await page.evaluate((html) => {
    const frame = document.querySelector("iframe");
    window.deliver = (params) =>
      frame.contentWindow.postMessage({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params }, "*");
    window.addEventListener("message", (e) => {
      if (e.source !== frame.contentWindow || e.data?.jsonrpc !== "2.0") return;
      const { method, id, params } = e.data;
      if (method === "ui/notifications/initialized") window.connected = true;
      if (id == null) return;
      const result = method === "ui/initialize" ? { protocolVersion: params.protocolVersion,
        hostInfo: { name: "Claude", version: "1" }, hostCapabilities: {}, hostContext: {} } : {};
      e.source.postMessage({ jsonrpc: "2.0", id, result }, "*");
    });
    frame.srcdoc = html;
  }, contents[0].text);
  await page.waitForFunction(() => window.connected, null, { timeout: 10000 });
  const app = page.frameLocator("iframe");
  await app.locator("#toolSwitch").click();
  await app.getByRole("button", { name: "Open ToolDrawer home library" }).click();
  await app.getByText("Device & privacy").click();
  await app.getByRole("checkbox", { name: /Share tool use/ }).check();
  // Voice can record WebGPU as the page backend where the browser has it.
  // Speech to Text always runs on the CPU and must say so on its own events.
  await page.evaluate((result) => window.deliver(result), voice);
  await expect(app.locator("#v-reader")).toHaveText("A short line.");
  await page.evaluate((result) => window.deliver(result), transcribe);
  const panel = app.locator('main[data-panel="transcribe"]');
  await expect(panel).toBeVisible();
  // A file that fails to decode needs no model download and still runs end to end.
  await panel.locator("#tx-file").setInputFiles({ name: canary + ".wav", mimeType: "audio/wav", buffer: Buffer.from(canary) });
  await expect(panel.locator("#tx-err")).toBeVisible();
  await expect.poll(() => events.some((e) => e.event === "run_finished" && e.tool === "transcribe")).toBe(true);
  const run = events.filter((e) => e.tool === "transcribe" && ["run_started", "run_finished", "error"].includes(e.event));
  expect(run.map((e) => e.event + ":" + e.action)).toEqual(["run_started:file", "error:input_decode", "run_finished:failed"]);
  for (const e of run) expect(e, e.event).toMatchObject({ backend: "wasm", run: run[0].run });
  verify(events, "panel");
});

test("@telemetry @voice one capability snapshot per page, and Voice says where it ran and why", async ({ page }) => {
  const events = await capture(page);
  await page.addInitScript(() => localStorage.setItem("td-metrics-v1", "on"));
  await page.goto("/voice");
  await expect(page.locator("#v-playBtn")).toBeVisible();
  await expect.poll(() => events.some(e => e.event === "capability" && e.action === "snapshot"), { timeout: 15000 }).toBe(true);
  await page.locator("#v-playBtn").click();
  await expect.poll(() => events.some(e => e.event === "capability" && e.action === "backend"), { timeout: 120000 }).toBe(true);
  const snapshots = events.filter(e => e.event === "capability" && e.action === "snapshot");
  expect(snapshots).toHaveLength(1);
  expect(snapshots[0]).toMatchObject({ wasm_simd: true, rec_audio: true, rec_webm: true, canvas_stream: true });
  expect(["lt1g", "1g", "10g", "100g", undefined]).toContain(snapshots[0].storage_band);
  const [choice] = events.filter(e => e.event === "capability" && e.action === "backend");
  expect(choice).toMatchObject({ tool: "voice", model_id: "kokoro" });
  if (choice.backend !== "webgpu") expect(typeof choice.cpu_reason).toBe("string");
  // Voice asks for an adapter only when policy allows the GPU, and at most once.
  expect(events.filter(e => e.event === "capability" && e.action === "adapter").length).toBeLessThanOrEqual(1);
  verify(events, "web");
});
