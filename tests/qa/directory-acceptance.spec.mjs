import { open, writeFile } from "node:fs/promises";
import { wavFile } from "./helpers/audio.mjs";
import { standInRnnoise } from "./rnnoise-stand-in.mjs";
import { directoryIds } from "../../src/edition.js";
import { TOOL_REGISTRY } from "../../src/tools/registry.js";
import plugin from "../../plugin/plugin.json" with { type: "json" };
import { test, expect, wav, localMedia } from "./fixture.mjs";
import { intercepted } from "./capture-metrics.mjs";

// Directory acceptance in a simulated chat host at phone width. Each case loads
// the resource its submission serves (the focused /mcp/claude build for Claude,
// the full /mcp build for the ChatGPT review cases), applies a CSP built only from
// the domains that resource declares, opens the panel from the real tools/call
// result, runs the built-in sample and checks the saved file's contents.
// Signed-in hosts and physical phones need docs/directory-acceptance.md.

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

// QA_DIRECTORY_ORIGIN=https://tooldrawer.app reads the deployed resources and tool
// results instead of the local Worker. Every MCP call and panel request to that origin
// carries X-ToolDrawer-Probe: smoke, and any non-GET request to it is blocked, so
// a production run cannot change anything. The page shell still comes from QA_PORT.
const REMOTE = process.env.QA_DIRECTORY_ORIGIN ? new URL(process.env.QA_DIRECTORY_ORIGIN).origin : "";
const PROBE = { "X-ToolDrawer-Probe": "smoke" };

const HOSTS = {
  claude: { path: "/mcp/claude", ua: "Claude-directory-QA", name: "Claude", platform: "mobile" },
  chatgpt: { path: "/mcp", ua: "ChatGPT-User/1.0 OpenAI directory-QA", name: "ChatGPT", platform: "mobile" },
};

async function rpc(request, host, method, params = {}) {
  const response = await request.post(REMOTE + host.path, {
    headers: { "user-agent": host.ua, ...PROBE }, data: { jsonrpc: "2.0", id: 1, method, params },
  });
  expect(response.ok()).toBe(true);
  const body = await response.json();
  expect(body.error, params.name || method).toBeUndefined();
  return body.result;
}

// A host enforces the declared domains. 'wasm-unsafe-eval' is assumed because
// local models compile WebAssembly; the real sandbox policy needs a signed-in check.
function policyFor(csp) {
  const resource = csp.resourceDomains.join(" ");
  const connect = csp.connectDomains.join(" ");
  return `default-src 'none'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob: ${resource}; ` +
    `style-src 'self' 'unsafe-inline' ${resource}; img-src 'self' data: blob: ${resource}; font-src 'self' data: ${resource}; ` +
    `media-src 'self' data: blob: ${resource}; connect-src 'self' data: blob: ${connect}; worker-src 'self' blob: ${resource}; ` +
    `frame-src ${(csp.frameDomains || []).join(" ") || "'none'"}; object-src 'none'; base-uri 'self'`;
}

async function mount(page, request, host) {
  const { resources: [{ uri }] } = await rpc(request, host, "resources/list");
  const { contents: [resource] } = await rpc(request, host, "resources/read", { uri });
  if (host === HOSTS.claude) expect(resource._meta.ui.domain).toMatch(/^[0-9a-f]{32}\.claudemcpcontent\.com$/);
  else expect(resource._meta.ui.domain).toBe("https://tooldrawer.app");
  const violations = [];
  page.on("console", msg => { if (/Content Security Policy/i.test(msg.text())) violations.push(msg.text()); });
  await page.goto("/health");
  const blocked = [];
  if (REMOTE) await page.route(url => url.origin === REMOTE || url.origin === "https://tooldrawer.app", route => {
    const req = route.request();
    if (req.method() === "POST" && new URL(req.url()).pathname === "/api/panel-events") {
      // Cards with a ticket send basic reports by default. Answer locally so the
      // probe adds no production analytics.
      intercepted.add(req);
      test.info().annotations.push({ type: "held-report", description: "basic card report answered locally" });
      return route.fulfill({ status: 204 });
    }
    if (req.method() !== "GET") {
      blocked.push(req.method() + " " + new URL(req.url()).pathname);
      return route.abort();
    }
    return route.continue({ headers: { ...route.request().headers(), ...PROBE } });
  });
  else await page.route("https://tooldrawer.app/**", route => localMedia(route, { examples: true }) ?? route.fallback());
  await page.setContent(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
    <style>body{margin:0}iframe{display:block;width:100%;height:100vh;border:0}</style><iframe></iframe>`);
  await page.evaluate(({ html, policy, host }) => {
    const frame = document.querySelector("iframe");
    Object.assign(window, { methods: [], sent: [], saves: [], heights: [] });
    window.addEventListener("message", event => {
      if (event.source !== frame.contentWindow || event.data?.jsonrpc !== "2.0") return;
      const { method, params, id } = event.data;
      window.methods.push(method);
      if (method === "ui/notifications/size-changed") window.heights.push(params.height);
      if (method === "ui/download-file") window.saves.push(params.contents[0].resource);
      // A run outcome (labels only) is kept apart from what the person shared.
      if (method === "ui/update-model-context") (params?._meta?.["tooldrawer/run-outcome"] ? (window.outcomes ||= []) : window.sent).push(params);
      if (id == null || !method) return;
      const result = method === "ui/initialize" ? {
        protocolVersion: params.protocolVersion, hostInfo: { name: host.name, version: "1" },
        hostCapabilities: { updateModelContext: { structuredContent: {} }, downloadFile: {}, openLinks: {} },
        hostContext: { theme: "light", displayMode: "inline", platform: host.platform },
      } : {};
      event.source.postMessage({ jsonrpc: "2.0", id, result }, "*");
    });
    frame.srcdoc = html.replace("<head>", `<head><meta http-equiv="Content-Security-Policy" content="${policy}">`);
  }, { html: resource.text, policy: policyFor(resource._meta.ui.csp), host: { name: host.name, platform: host.platform } });
  await page.waitForFunction(() => window.methods.includes("ui/notifications/initialized"), null, { timeout: 15000 });
  const app = page.frameLocator("iframe");
  return { uri, app, panel: app.getByRole("main"), violations, blocked };
}

const post = (page, method, params) => page.evaluate(([method, params]) =>
  document.querySelector("iframe").contentWindow.postMessage({ jsonrpc: "2.0", method, params }, "*"), [method, params]);

async function launch(page, request, host, name, args = {}) {
  const ctx = await mount(page, request, host);
  const result = await rpc(request, host, "tools/call", { name, arguments: args });
  expect(result._meta.ui.resourceUri).toBe(ctx.uri);
  const id = name === "open_tool" ? args.tool_id : TOOL_REGISTRY.find(t => t.mcpToolName === name).id;
  expect(result.structuredContent.tab).toBe(id);
  await post(page, "ui/notifications/tool-input", { arguments: args });
  await post(page, "ui/notifications/tool-result", result);
  await expect(ctx.panel).toHaveAttribute("data-panel", id);
  const click = label => ctx.panel.getByRole("button", { name: label, exact: true }).first().click();
  const ready = async (timeout = 180_000) => {
    await expect(ctx.panel.locator("progress")).toBeHidden({ timeout });
    await expect(ctx.panel.locator(".readout .note").first()).toHaveText("");
  };
  // Save through the host after the person confirms. Nothing reaches chat on its own.
  const save = async label => {
    const before = await page.evaluate(() => window.saves.length);
    await click(label);
    expect(await page.evaluate(() => window.sent.length), "save must not share with chat").toBe(0);
    await ctx.app.getByRole("button", { name: "Save via chat app" }).click();
    await expect.poll(() => page.evaluate(() => window.saves.length)).toBe(before + 1);
    const file = await page.evaluate(() => window.saves.at(-1));
    await test.info().attach(file.uri.split("/").pop(), file.text != null ? { body: file.text } :
      { body: Buffer.from(file.blob, "base64") });
    return { ...file, bytes: file.blob && Buffer.from(file.blob, "base64") };
  };
  const send = async () => {
    await click("Send to chat");
    await expect.poll(() => page.evaluate(() => window.sent.length)).toBeGreaterThan(0);
    return page.evaluate(() => window.sent.at(-1));
  };
  return { ...ctx, id, click, ready, save, send };
}

async function fitsPhone(page, panel) {
  await expect.poll(() => panel.evaluate(main => [document.documentElement, main]
    .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.tagName))).toEqual([]);
}

async function finish(page, t) {
  await fitsPhone(page, t.panel);
  expect(t.violations, "panel requested an undeclared origin").toEqual([]);
  expect(t.blocked, "panel tried to write to production").toEqual([]);
}

// Pixel checks run in the outer page; decoding needs no network.
async function pngStats(page, base64) {
  return page.evaluate(async data => {
    const img = new Image();
    img.src = "data:image/png;base64," + data;
    await img.decode();
    const ctx = new OffscreenCanvas(img.width, img.height).getContext("2d");
    ctx.drawImage(img, 0, 0);
    const px = ctx.getImageData(0, 0, img.width, img.height).data;
    const alpha = (x, y) => px[(y * img.width + x) * 4 + 3];
    let clear = 0, solid = 0;
    for (let i = 3; i < px.length; i += 4) { if (!px[i]) clear++; if (px[i] >= 240) solid++; }
    return { width: img.width, height: img.height, clear, solid,
      corners: [alpha(0, 0), alpha(img.width - 1, 0), alpha(0, img.height - 1), alpha(img.width - 1, img.height - 1)] };
  }, base64);
}

async function pdfText(page, base64) {
  return page.evaluate(async data => {
    const url = "https://cdn.jsdelivr.net/npm/pdfjs-dist@5.4.624/build/";
    const pdfjs = await import(url + "pdf.min.mjs");
    pdfjs.GlobalWorkerOptions.workerSrc = url + "pdf.worker.min.mjs";
    const doc = await pdfjs.getDocument({ data: Uint8Array.fromBase64(data) }).promise;
    let text = "";
    for (let i = 1; i <= doc.numPages; i++) text += (await (await doc.getPage(i)).getTextContent()).items.map(x => x.str).join(" ") + "\n";
    const fields = await doc.getFieldObjects();
    await doc.destroy();
    return { text, fields: Object.values(fields || {}).flat().map(f => f.value).filter(Boolean) };
  }, base64);
}

// One case per focused Claude tool, mirroring the review table in docs/connector-submission.md.
const CLAUDE = {
  async "clean-audio"(page, t) {
    await REVIEW.clean_audio(page, t);
  },
  async transcribe(page, t) {
    await t.panel.locator("#tx-sampleBtn").click();
    await expect(t.panel.locator("#tx-output")).toContainText(/my fellow americans\b.*your country/is, { timeout: 240_000 });
    await t.panel.locator("#tx-edit").click();
    const editor = t.panel.locator("#tx-editor");
    await editor.fill((await editor.inputValue()) + " Reviewed by Robin Vale.");
    await t.panel.locator("#tx-edit").click();
    const file = await t.save("TXT");
    expect(file.text).toMatch(/my fellow americans[\s\S]*Reviewed by Robin Vale\./i);
    const sent = await t.send();
    expect(sent.structuredContent.transcript).toBe(file.text.trim());
  },
  async extract(page, t) {
    await t.click("Try a sample");
    await t.ready();
    const text = t.panel.locator("textarea").first();
    await expect(text).toHaveValue(/Lemon dressing/i);
    await text.fill((await text.inputValue()).replace(/olive oil/i, "walnut oil"));
    const file = await t.save("Save TXT");
    expect(file.text).toMatch(/Lemon dressing/i);
    expect(file.text).toContain("walnut oil");
  },
  async spreadsheet(page, t) {
    await t.click("Try a sample");
    await t.ready();
    const totals = await t.panel.locator("table input").evaluateAll(cells => cells.map(c => c.value));
    expect(totals).toEqual(expect.arrayContaining(["32.95", "18.50"]));
    const last = t.panel.locator("tr").last().locator("input").last();
    await last.fill("19.75");
    const file = await t.save("Save CSV");
    expect(file.text).toContain("32.95");
    expect(file.text).toContain("19.75");
    expect(file.text).not.toContain("18.50");
  },
  async redact(page, t) {
    // Review case: the email and phone are masked for you, the name is covered by hand,
    // and all three stay covered in the flattened PNG.
    await t.click("Try a sample");
    await t.ready();
    const word = t.panel.getByRole("combobox", { name: "Detected word" });
    const masked = t.panel.getByRole("checkbox", { name: "Mask this word" });
    for (const w of ["riley@example.com", "312-555-0144"]) {
      await word.selectOption({ label: (await word.locator("option", { hasText: w }).textContent()).trim() });
      await expect(masked, w + " is masked by default").toBeChecked();
    }
    // The sample's name line is covered by a larger automatic mask. Mask one more
    // word by hand to prove a manual mask reaches the flattened export.
    const pick = async w => word.selectOption({ label: (await word.locator("option").filter({ hasText: new RegExp("^\\d+\\. " + w + "$") }).textContent()).trim() });
    for (const w of ["Riley", "Brooks"]) { await pick(w); await expect(masked, w + " hidden").toBeChecked(); }
    const auto = await maskBands(page, (await t.save("Save flattened PNG")).blob);
    expect(auto, "name, email and phone lines covered").toBeGreaterThanOrEqual(3);
    await pick("Friday");
    await expect(masked).not.toBeChecked();
    await masked.check();
    const png = await t.save("Save flattened PNG");
    expect(png.bytes.toString("ascii", 1, 4)).toBe("PNG");
    expect(await maskBands(page, png.blob), "manual mask in the export").toBe(auto + 1);
  },
  async compare(page, t) {
    await t.click("Try a sample");
    await t.ready();
    await t.click("Compare versions");
    await t.ready();
    const file = await t.save("Save TXT");
    expect(file.text).toMatch(/installation/i);
    expect(file.text).toMatch(/excluded/i);
  },
  async "client-check"(page, t) {
    await t.click("Try a sample");
    await t.ready();
    await t.click("Check names");
    await t.ready();
    const file = await t.save("Save TXT");
    expect(file.text.trim().length).toBeGreaterThan(20);
    expect((await t.send()).structuredContent.text).toBe(file.text);
  },
  async "fit-thread"(page, t) {
    await t.click("Try a sample");
    await t.ready();
    await t.click("Find excerpts");
    await t.ready();
    const boxes = t.panel.getByRole("checkbox");
    const dropped = (await boxes.first().evaluate(b => b.closest("label")?.textContent || "")).trim();
    await boxes.first().uncheck();
    const file = await t.save("Save TXT");
    expect(dropped.length).toBeGreaterThan(5);
    expect(file.text).not.toContain(dropped.slice(0, 40));
  },
  async cluster(page, t) {
    await expect(t.panel.getByRole("textbox").first()).toHaveValue(/Delivery was slow/);
    await t.click("Continue");
    await t.ready();
    await t.click("Group notes");
    await t.ready();
    const file = await t.save("Save TXT");
    for (const note of ["Delivery was slow", "Delivery took a week", "Prices went up", "Too expensive"]) expect(file.text).toContain(note);
  },
  async "clean-contacts"(page, t) {
    await t.click("Try a sample");
    await t.ready();
    await t.click("Merge pair");
    const file = await t.save("Save CSV");
    expect(file.text.trim().split("\n")).toHaveLength(3);
  },
  async "missing-receipts"(page, t) {
    await t.click("Try a sample");
    await t.ready();
    const file = await t.save("Save exceptions");
    expect(file.text).toContain("South Books");
    expect(file.text).not.toContain("River Market");
  },
  async "find-source"(page, t) {
    await t.click("Try a sample");
    await t.ready();
    await t.panel.locator(".wf-input").fill("delivery");
    await t.click("Search");
    await t.panel.getByRole("checkbox").first().check();
    const file = await t.save("Save TXT");
    expect(file.text.toLowerCase()).toContain("delivery");
    expect(file.text).toMatch(/^\S+\.(txt|pdf)$/m);
  },
  async "private-copy"(page, t) {
    await t.click("Try a sample");
    await t.ready();
    await t.panel.getByRole("checkbox").last().check();
    const file = await t.save("Save TXT");
    expect(file.text.match(/\[Private \d+\]/g)?.length).toBeGreaterThanOrEqual(3);
    expect(file.text).not.toMatch(/Jordan|hello@example/i);
    const sent = await t.send();
    expect(JSON.stringify(sent.structuredContent)).not.toMatch(/Jordan|hello@example/i);
  },
  async "support-ticket"(page, t) {
    await t.click("Try a sample");
    await t.ready();
    await t.click("Build report");
    await t.ready();
    await t.panel.getByRole("checkbox").last().check();
    const file = await t.save("Save TXT");
    expect(file.text.trim().length).toBeGreaterThan(20);
    expect(file.text).not.toContain("test@example.com");
  },
  async "compare-estimates"(page, t) {
    await t.click("Try a sample");
    await t.ready();
    expect((await t.save("Save TXT")).text).toMatch(/Cleanup excluded/);
    await t.click("Related wording");
    await t.ready();
    expect((await t.save("Save TXT")).text).toMatch(/Installation included/);
  },
  async feedback(page, t) {
    await t.click("Try a sample");
    await t.ready();
    const file = await t.save("Save TXT");
    expect(file.text).toMatch(/Row \d+ · /);
    expect(file.text).toContain("Row 4");
  },
  async "fill-forms"(page, t) {
    await t.click("Try a sample");
    await t.ready();
    await t.panel.locator(".wf-input").fill("Marlow Fenn");
    await t.panel.getByRole("checkbox").last().check();
    const file = await t.save("Save filled forms");
    expect(file.bytes.toString("ascii", 0, 4)).toBe("%PDF");
    expect((await pdfText(page, file.blob)).fields).toContain("Marlow Fenn");
  },
};

// Count separate horizontal bands of solid mask colour (#111) in a flattened PNG.
// Text glyphs never form 24 px runs, so each band is one covered line.
async function maskBands(page, base64) {
  return page.evaluate(async data => {
    const img = new Image();
    img.src = "data:image/png;base64," + data;
    await img.decode();
    const ctx = new OffscreenCanvas(img.width, img.height).getContext("2d");
    ctx.drawImage(img, 0, 0);
    const px = ctx.getImageData(0, 0, img.width, img.height).data;
    let bands = 0, inBand = false;
    for (let y = 0; y < img.height; y++) {
      let run = 0, hit = false;
      for (let x = 0; x < img.width && !hit; x++) {
        const i = (y * img.width + x) * 4;
        run = px[i] === 17 && px[i + 1] === 17 && px[i + 2] === 17 ? run + 1 : 0;
        hit = run >= 24;
      }
      if (hit && !inBand) bands++;
      inBand = hit;
    }
    return bands;
  }, base64);
}

const focusedCall = id => ({ name: TOOL_REGISTRY.find(tool => tool.id === id).mcpToolName, args: {} });
const clusterNotes = "Delivery was slow\nPrices went up\nDelivery took a week\nToo expensive";

test.describe("@directory-acceptance Claude focused edition at 390px", () => {
  test("every edition tool is reachable from the library and each call opens its panel", async ({ page, request }) => {
    const t = await launch(page, request, HOSTS.claude, "open_tool", { tool_id: "home" });
    await expect(t.panel.locator(".lib-open")).toHaveCount(directoryIds.length);
    const found = await rpc(request, HOSTS.claude, "tools/call", { name: "find_tool", arguments: {} });
    expect(found._meta?.ui).toBeUndefined();
    expect(found.structuredContent.readyNow.map(x => x.id).sort()).toEqual([...directoryIds].sort());
    const listed = await rpc(request, HOSTS.claude, "tools/list", {});
    const names = listed.tools.map(tool => tool.name);
    for (const id of directoryIds) {
      const { name, args } = focusedCall(id);
      expect(names).toContain(name);
      await post(page, "ui/notifications/tool-result", await rpc(request, HOSTS.claude, "tools/call", { name, arguments: args }));
      await expect(t.panel, id).toHaveAttribute("data-panel", id);
      await fitsPhone(page, t.panel);
    }
    expect(await page.evaluate(() => window.methods.filter(m => ["ui/update-model-context", "ui/message", "ui/download-file"].includes(m)))).toEqual([]);
    expect(t.violations).toEqual([]);
  });

  test("@redact redact text passed from chat is reviewed before save or send", async ({ page, request }) => {
    const text = "Send the lease to Robin Vale at robin.vale@example.org or 312-555-0142 by Friday.";
    const t = await launch(page, request, HOSTS.claude, "redact", { text });
    await expect(t.panel.getByRole("textbox").first()).toHaveValue(text);
    await t.click("Review text");
    await t.ready();
    const file = await t.save("Save TXT");
    expect(file.text).toContain("by Friday");
    expect(file.text).not.toMatch(/robin\.vale@example\.org|555-0142/);
    const sent = await t.send();
    expect(JSON.stringify(sent)).not.toMatch(/robin\.vale@example\.org|555-0142/);
    await finish(page, t);
  });

  for (const id of directoryIds) {
    const { name, args } = focusedCall(id);
    test(`@${id} ${name} sample result and saved file`, async ({ page, request }) => {
      const t = await launch(page, request, HOSTS.claude, name, id === "cluster" ? { ...args, text: clusterNotes } : args);
      await CLAUDE[id](page, t);
      await finish(page, t);
    });
  }
});

// The five positive review cases submitted to OpenAI in plugin/plugin.json.
const REVIEW = {
  async read_aloud(page, t, script) {
    await expect(t.panel.locator("#v-reader")).toHaveText(script);
    await t.panel.locator("#v-playBtn").click();
    // First use downloads the local voice model, so allow for a cold cache.
    await expect(t.panel.getByRole("button", { name: "Save WAV" })).toBeEnabled({ timeout: 300_000 });
    const file = await t.save("Save WAV");
    expect(file.uri).toMatch(/\.wav$/);
    expect(wav(file.bytes)).toBeGreaterThan(1);
  },
  async cutout(page, t) {
    await t.click("Try a sample");
    await t.ready();
    const file = await t.save("Save transparent PNG");
    const stats = await pngStats(page, file.blob);
    expect(stats.corners).toEqual([0, 0, 0, 0]);
    expect(stats.clear).toBeGreaterThan(1000);
    expect(stats.solid).toBeGreaterThan(1000);
  },
  spreadsheet: (page, t) => CLAUDE.spreadsheet(page, t),
  async clean_audio(page, t) {
    await t.click("Try a sample");
    await t.ready();
    const file = await t.save("Save clean WAV");
    expect(wav(file.bytes)).toBeGreaterThan(1);
  },
  redact: (page, t) => CLAUDE.redact(page, t),
};

test.describe("@directory-acceptance ChatGPT review cases at 390px", () => {
  for (const c of plugin.extensions["com.openai"].review.test_cases.positive) {
    test(`@${c.tools_triggered} ${c.description}`, async ({ page, request }) => {
      const script = c.prompt.match(/“([^”]+)”/)?.[1];
      const args = c.tools_triggered === "read_aloud" ? { text: script } : {};
      const t = await launch(page, request, HOSTS.chatgpt, c.tools_triggered, args);
      await REVIEW[c.tools_triggered](page, t, script);
      await finish(page, t);
    });
  }
});

for (const host of Object.values(HOSTS)) {
  test(`@clean-audio long panel ${host.name} compares and saves locally`, async ({ page, request }, testInfo) => {
    test.skip(!!REMOTE, "The local decoder asset must match the locally built panel");
    // Normal runs use a fast two-frame delay and a WAV just over the chat
    // transfer limit. QA_LONG_WAV exercises real RNNoise on two hours of speech.
    const full = process.env.QA_LONG_WAV;
    const seconds = full ? 7200 : 2200;
    test.setTimeout(full ? 600000 : 120000);
    const path = full || testInfo.outputPath("fictional-talk.wav");
    if (!full) {
      const samples = new Int16Array(seconds * 8000);
      for (let i = 0; i < samples.length; i += 7) samples[i] = 3000;
      await writeFile(path, wavFile(samples, 8000));
      await standInRnnoise(page, `export const Rnnoise = { load: async () => ({
        frameSize: 480, createDenoiseState() {
          let held = new Float32Array(480), delayed = held;
          return { processFrame(frame) {
            const next = frame.slice();
            frame.set(delayed);
            delayed = held;
            held = next;
          }, destroy() {} };
        }
      }) };`);
    }
    const { app, panel, click } = await launch(page, request, host, "clean_audio");
    await page.route("https://tooldrawer.app/clean-local-*.js", async route => {
      const path = new URL(route.request().url()).pathname;
      const response = await request.get(path);
      expect(response.headers()["access-control-allow-origin"]).toBe("*");
      await route.fulfill({ response });
    });
    if (host === HOSTS.chatgpt) await panel.evaluate(node => {
      const meta = node.ownerDocument.createElement("meta");
      meta.httpEquiv = "Content-Security-Policy";
      meta.content = "media-src 'none'";
      node.ownerDocument.head.append(meta);
    });
    await panel.locator('input[type=file]').setInputFiles(path);
    await expect(panel.getByRole("button", { name: "Cleaned", exact: true })).toBeVisible({ timeout: full ? 550000 : 60000 });
    const audio = panel.locator(".playback audio");
    await expect.poll(() => audio.evaluate(a => a.duration)).toBe(seconds);
    if (host === HOSTS.chatgpt) await expect(audio).toHaveAttribute("data-stream", "1");
    await audio.evaluate(a => { a.currentTime = a.duration - 9; });
    await click("Play");
    await click("Original");
    await expect.poll(() => audio.evaluate(a => a.currentTime)).toBeGreaterThan(seconds - 8);
    await click("Cleaned");
    await expect.poll(() => audio.evaluate(a => a.currentTime)).toBeGreaterThan(seconds - 7);
    await click("Save clean WAV");
    await expect(app.getByRole("button", { name: "Save via chat app" })).toHaveCount(0);
    const pending = page.waitForEvent("download");
    await app.getByText("Download directly", {exact:true}).click();
    const file = await open(await (await pending).path());
    try {
      const bytes = seconds * 48000 * 2;
      expect((await file.stat()).size).toBe(44 + bytes);
      const head = Buffer.alloc(44);
      await file.read(head, 0, head.length, 0);
      expect(head.toString("ascii", 0, 4)).toBe("RIFF");
      expect(head.readUInt32LE(40)).toBe(bytes);
      const end = Buffer.alloc(96000);
      await file.read(end, 0, end.length, bytes + 44 - end.length);
      expect(end.some(Boolean)).toBe(true);
    } finally {
      await file.close();
    }
    expect(await page.evaluate(() => window.saves.length)).toBe(0);
  });
}
