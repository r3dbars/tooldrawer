import { test, expect, rpc, localMedia } from "./fixture.mjs";

// Simulated chat hosts only. A run in the panel ends, and the host receives a
// content-free outcome through ui/update-model-context. What the person shares
// stays an explicit Send, and a host without model context gets nothing.
const MARK = "tooldrawer/run-outcome";
const KEYS = ["tool", "status", "err_code", "stage", "ms_band", "output_kind", "saved"];
// The bundled radio script plays from recorded clips, so no model downloads.
const radio = "A tiny radio sat on the windowsill. Every morning at seven, it played the sound of the sea.";

async function connect(page, request, caps) {
  const headers = { "User-Agent": "Claude-local-QA" };
  const { resources } = await rpc(request, "resources/list", {}, headers);
  const { contents } = await rpc(request, "resources/read", { uri: resources[0].uri }, headers);
  await page.goto("/health");
  await page.route("**/*", route => localMedia(route, { examples: true }) ?? route.abort());
  await page.setContent(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
    <style>body{margin:0}iframe{display:block;width:100%;height:100vh;border:0}</style><iframe></iframe>`);
  await page.evaluate(({ html, caps }) => {
    const frame = document.querySelector("iframe");
    Object.assign(window, { methods: [], context: [], saves: [] });
    window.addEventListener("message", event => {
      if (event.source !== frame.contentWindow || event.data?.jsonrpc !== "2.0") return;
      const { method, params, id } = event.data;
      window.methods.push(method);
      if (method === "ui/update-model-context") window.context.push(params);
      if (method === "ui/download-file") window.saves.push(params.contents[0].resource);
      if (id == null) return;
      const result = method === "ui/initialize" ? {
        protocolVersion: params.protocolVersion, hostInfo: { name: "Claude", version: "1" },
        hostCapabilities: caps, hostContext: {},
      } : {};
      event.source.postMessage({ jsonrpc: "2.0", id, result }, "*");
    });
    frame.srcdoc = html;
  }, { html: contents[0].text, caps });
  await page.waitForFunction(() => window.methods.includes("ui/notifications/initialized"), null, { timeout: 15000 });
  const result = await rpc(request, "tools/call", { name: "read_aloud", arguments: { text: radio, voice: "af_nova" } }, headers);
  expect(result.structuredContent.note).toContain("tooldrawer_run status");
  await page.evaluate(params => document.querySelector("iframe").contentWindow.postMessage({
    jsonrpc: "2.0", method: "ui/notifications/tool-result", params }, "*"), result);
  const frame = page.frameLocator("iframe");
  await expect(frame.locator("#v-reader")).toHaveText(radio);
  return frame;
}

const outcomes = page => page.evaluate(mark => window.context.filter(p => p._meta?.[mark]), MARK);
const shares = page => page.evaluate(mark => window.context.filter(p => !p._meta?.[mark]), MARK);

function clean(params) {
  const o = params.structuredContent?.tooldrawer_run;
  expect(Object.keys(o).every(k => KEYS.includes(k))).toBe(true);
  for (const v of Object.values(o)) expect(v).toMatch(/^[a-z0-9][a-z0-9_-]{0,39}$/);
  return o;
}

test("@mcp @connectors @run-outcome the host learns how a panel run ended, then that it was saved", async ({ page, request }) => {
  const frame = await connect(page, request, { updateModelContext: { text: {}, structuredContent: {} }, downloadFile: {} });
  // Opening the panel tells the host nothing.
  expect(await page.evaluate(() => window.context.length)).toBe(0);

  await frame.locator("#v-playBtn").click();
  await expect.poll(async () => (await outcomes(page)).length, { timeout: 60000 }).toBeGreaterThan(0);
  let [first] = await outcomes(page);
  expect(clean(first)).toMatchObject({ tool: "voice", status: "ok", output_kind: "audio", saved: "no" });
  expect(first.content).toHaveLength(1);
  expect(first.content[0].text).toMatch(/^ToolDrawer voice run finished \(time [a-z0-9_]+, output audio, saved no\)\./);
  expect(await shares(page)).toEqual([]);

  // The person shares the script, then saves the WAV through the host.
  await frame.locator("#v-reader").click();
  await frame.getByRole("button", { name: "Send text to chat" }).click();
  await expect.poll(async () => (await shares(page)).length).toBe(1);
  const [shared] = await shares(page);
  expect(shared.structuredContent).toMatchObject({ text: radio });
  await frame.locator("#v-editor").press("Escape");
  await frame.locator("#v-wavBtn").click();
  await frame.getByRole("button", { name: "Save via chat app" }).click();
  await expect.poll(() => page.evaluate(() => window.saves.length)).toBe(1);
  await expect.poll(async () => (await outcomes(page)).at(-1).structuredContent.tooldrawer_run.saved).toBe("yes");
  const last = (await outcomes(page)).at(-1);
  expect(clean(last)).toMatchObject({ tool: "voice", status: "ok", saved: "yes" });
  // The update replaces the panel's context, so it keeps the earlier share beside the outcome.
  expect(last.structuredContent.text).toBe(radio);
  expect(last.content.at(-1).text).toContain("saved yes");

  // Only the share carries the script. No outcome ever does.
  for (const o of await outcomes(page)) {
    const own = JSON.stringify([o.structuredContent.tooldrawer_run, o.content.at(-1)]);
    expect(own).not.toMatch(/windowsill|tiny radio|\.wav|af_nova|Nova/i);
  }
});

test("@mcp @connectors @run-outcome a host without model context receives nothing after a run", async ({ page, request }) => {
  const frame = await connect(page, request, { downloadFile: {} });
  await frame.locator("#v-playBtn").click();
  await expect(frame.locator("#v-playBtn")).toHaveAccessibleName("Pause", { timeout: 60000 });
  await page.waitForTimeout(800);
  expect(await page.evaluate(() => window.methods.filter(m => m === "ui/update-model-context" || m === "ui/message"))).toEqual([]);
});

test("@mcp @connectors @run-outcome a structured-only host gets a failed outcome with a fixed code", async ({ page, request }) => {
  const frame = await connect(page, request, { updateModelContext: { structuredContent: {} }, downloadFile: {} });
  // Background Remover cannot fetch its model here, so the sample run fails.
  await frame.locator("#toolSwitch").click();
  await frame.locator('button.dr-item[data-tool="cutout"]').click();
  const panel = frame.locator('main[data-panel="cutout"]');
  await panel.getByRole("button", { name: "Try a sample", exact: true }).click();
  await expect.poll(async () => (await outcomes(page)).length, { timeout: 60000 }).toBeGreaterThan(0);
  const o = (await outcomes(page)).at(-1);
  expect(o.content).toBeUndefined();
  expect(clean(o)).toMatchObject({ tool: "cutout", status: "failed", saved: "no" });
  expect(o.structuredContent.tooldrawer_run.err_code).toBeTruthy();
  expect(await shares(page)).toEqual([]);
});

test("@mcp @connectors @run-outcome Global Privacy Control or Do Not Track means no outcome", async ({ page, request }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "globalPrivacyControl", { value: true }));
  const frame = await connect(page, request, { updateModelContext: { text: {}, structuredContent: {} }, downloadFile: {} });
  await frame.locator("#v-playBtn").click();
  await expect(frame.locator("#v-playBtn")).toHaveAccessibleName("Pause", { timeout: 60000 });
  await page.waitForTimeout(800);
  expect(await outcomes(page)).toEqual([]);
});
