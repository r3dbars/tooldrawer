// Claude directory screenshots from the focused /mcp/claude build, with sample input.
// Starts a local Worker on QA_PORT (default 8965), loads the resource /mcp/claude
// serves into a simulated chat host, opens each panel from the real tools/call
// result, runs the sample and saves a PNG cropped to the panel (no chat prompt):
//
//   QA_PORT=8965 node scripts/capture-claude-review.mjs [tool ...]
//   npm run package:claude-review
//
// Writes dist/claude-review/<tool id>[-<view>].png for every entry in
// plugin/claude-review/prompts.md. Set QA_REUSE=1 to use a Worker already running
// on QA_PORT. Models download on first use, so a cold run takes a few minutes.
// The voice memo is synthetic speech made by the local Text to Speech from
// docs/demos/files/voice-memo-script.txt and is kept out of Git. Fictional data only.
import { chromium } from "@playwright/test";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { TOOL_REGISTRY } from "../src/tools/registry.js";
import { shotTool } from "./claude-review-shots.mjs";
import { guardArgs, refuse } from "./args.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const port = Number(process.env.QA_PORT || 8965);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error("Invalid QA_PORT");
const origin = "http://127.0.0.1:" + port;
const out = root + "dist/claude-review/";
// The transcript box scrolls past 220 CSS px, so the memo stops before the last two
// sentences and its whole transcript stays in view.
const memo = root + "dist/claude-review/memo/harbor-street-memo.wav";
// 680 CSS px is about the width Claude gives a panel on desktop. At 2x the PNG is 1360 px wide.
const WIDTH = 680, SCALE = 2;

const prompts = readFileSync(root + "plugin/claude-review/prompts.md", "utf8");
const listed = [...prompts.matchAll(/^- ([a-z-]+)\.png — (.+)$/gm)].map(([, id, prompt]) => ({ id, prompt }));
guardArgs(null, import.meta);
const only = process.argv.slice(2);
const unknown = only.find(id => !listed.some(s => s.id === id));
if (unknown) refuse(`${unknown} is not in plugin/claude-review/prompts.md.`, import.meta);
const shots = listed.filter(s => !only.length || only.includes(s.id));
for (const shot of shots) shot.tool = shotTool(shot.id);

const panelOf = page => page.frameLocator("iframe").getByRole("main");
const button = (panel, name) => panel.getByRole("button", { name, exact: true }).first();
// Same readiness rule as the directory acceptance spec: no progress bar, no pending note.
async function ready(panel, timeout = 240_000) {
  await panel.locator("progress").first().waitFor({ state: "hidden", timeout });
  const note = panel.locator(".readout .note").first();
  for (let end = Date.now() + 30_000; ; await new Promise(r => setTimeout(r, 250))) {
    const text = (await note.count()) ? (await note.textContent()).trim() : "";
    if (!text) return;
    if (Date.now() > end) throw Error("panel note: " + text);
  }
}

async function sample(panel) {
  await button(panel, "Try a sample").click();
  await ready(panel);
}

const STEPS = {
  async transcribe(panel) {
    await panel.locator("input[type=file]").first().setInputFiles(memo);
    await panel.locator("#tx-output").getByText(/Harbor Street/i).first().waitFor({ timeout: 300_000 });
    await ready(panel, 300_000);
  },
  async "transcribe-start"(panel) {
    await button(panel, "Choose audio").waitFor();
  },
  async "transcribe-edit"(panel) {
    await STEPS.transcribe(panel);
    await button(panel, "Edit text").click();
    await panel.locator("#tx-editor").waitFor();
  },
  async voice(panel) {
    await panel.locator("#v-playBtn").click();
    await panel.getByRole("button", { name: "Save WAV" }).and(panel.locator(":enabled")).waitFor({ timeout: 300_000 });
  },
  "clean-audio": sample,
  cutout: sample,
  upscale: sample,
  async "add-captions"(panel) {
    await button(panel, "Try a sample").click();
    await ready(panel, 900_000);
    await button(panel, "Highlight").click();
    await panel.locator("video").evaluate(video => new Promise(resolve => {
      video.onseeked = resolve;
      video.currentTime = 1.12;
    }));
  },
  async "edit-video"(panel) {
    // The first run downloads about 580 MB and reads the words on the CPU.
    await button(panel, "Try a sample").click();
    await ready(panel, 900_000);
    await button(panel, "Remove fillers").click();
    await button(panel, "Shorten pauses").click();
    await panel.locator(".ev-note").getByText(/^Shortened \d+ pauses?\./).waitFor({ timeout: 30_000 });
    // Wait for a decoded frame, or the picture is black.
    const video = panel.locator(".ev-stage video.on");
    for (let end = Date.now() + 30_000; !await video.evaluate(v => v.readyState >= 2 && !v.seeking); await new Promise(r => setTimeout(r, 250)))
      if (Date.now() > end) throw Error("the video preview has no picture");
  },
  async "reframe-video"(panel) {
    // The sample's scenes were found ahead of time, so no model is downloaded here.
    await button(panel, "Try a sample").click();
    await ready(panel, 600_000);
    await button(panel, "Save video").waitFor({ timeout: 600_000 });
    // Wait for a decoded frame, or the preview is black.
    const video = panel.locator(".rf-source");
    for (let end = Date.now() + 30_000; !await video.evaluate(v => v.readyState >= 2 && !v.seeking); await new Promise(r => setTimeout(r, 250)))
      if (Date.now() > end) throw Error("the vertical preview has no picture");
  },
  "find-moments": sample,
  "identify-speakers": sample,
  "remove-music": sample,
};

for (const shot of shots) {
  if (!STEPS[shot.id]) throw Error("No capture steps for " + shot.id);
}

async function startWorker() {
  if (process.env.QA_REUSE === "1") return null;
  const args = ["run", "dev", "--", "--local", "--ip", "127.0.0.1", "--port", String(port), "--inspector-port", "0",
    "--local-upstream", "127.0.0.1:" + port, "--persist-to", "dist/qa-worker-" + port, "--show-interactive-dev-session=false"];
  const child = spawn("npm", args, { cwd: root, stdio: ["ignore", "ignore", "inherit"], detached: true });
  const stop = () => { try { process.kill(-child.pid, "SIGTERM"); } catch {} };
  process.on("exit", stop);
  for (let i = 0; i < 240; i++) {
    if (child.exitCode != null) throw Error("Worker exited with " + child.exitCode);
    try { if ((await fetch(origin + "/health")).ok) return stop; } catch {}
    await new Promise(r => setTimeout(r, 1000));
  }
  stop();
  throw Error("Worker did not start on " + origin);
}

async function rpc(method, params = {}) {
  const res = await fetch(origin + "/mcp/claude", {
    method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "user-agent": "Claude-directory-capture" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const body = await res.json();
  if (body.error) throw Error(method + ": " + JSON.stringify(body.error));
  return body.result;
}

function policyFor(csp) {
  const resource = csp.resourceDomains.join(" ");
  const connect = csp.connectDomains.join(" ");
  return `default-src 'none'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob: ${resource}; ` +
    `style-src 'self' 'unsafe-inline' ${resource}; img-src 'self' data: blob: ${resource}; font-src 'self' data: ${resource}; ` +
    `media-src 'self' data: blob: ${resource}; connect-src 'self' data: blob: ${connect}; worker-src 'self' blob: ${resource}; ` +
    `frame-src ${(csp.frameDomains || []).join(" ") || "'none'"}; object-src 'none'; base-uri 'self'`;
}

// Serve the site's own artwork locally, as the acceptance spec does.
function localArt(route) {
  const { pathname } = new URL(route.request().url());
  if (!/^\/art\/(?:(?:grid\/)?[a-z0-9-]+\.webp|flat\/[a-z0-9-]+\.svg)$/.test(pathname) || !existsSync(root + "public" + pathname)) return route.fallback();
  return route.fulfill({ path: root + "public" + pathname, headers: { "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin" } });
}

// Every outside file a panel fetched, as host plus package@version or model repo,
// so each capture run can be checked against the data handling notes in
// docs/connector-submission.md#submission-packet.
function outsideFiles(page) {
  const seen = new Set();
  page.context().on("request", req => {
    const { host, pathname } = new URL(req.url());
    if (/^(127\.0\.0\.1|localhost)(:\d+)?$|(^|\.)tooldrawer\.app$/.test(host) || !/^https?:/.test(req.url())) return;
    const parts = pathname.split("/").filter(Boolean);
    const name = /jsdelivr\.net$/.test(host) ? parts.slice(1, parts[1]?.startsWith("@") ? 3 : 2).join("/")
      : /(^|\.)(huggingface\.co|hf\.co)$/.test(host) ? parts.slice(0, 2).join("/") : parts[0] || "";
    seen.add(host + " " + name);
  });
  return seen;
}

async function mount(page, resource) {
  const problems = [];
  page.on("console", msg => { if (/Content Security Policy/i.test(msg.text())) problems.push(msg.text()); });
  page.on("pageerror", err => problems.push("page error: " + err.message));
  await page.goto(origin + "/health");
  await page.route("https://tooldrawer.app/**", localArt);
  // A panel loads Edit Video's code from tooldrawer.app. Serve this build's copy
  // from the local Worker, so a capture never shows what production has.
  await page.route(/^https:\/\/tooldrawer\.app\/edit-video-(?:runtime\/|local-)/, async route => {
    const { pathname, search } = new URL(route.request().url());
    try {
      await route.fulfill({ response: await page.request.get(origin + pathname + search) });
    } catch {
      // The page closed mid-request. While it is open, the panel reports the failed load.
      await route.abort().catch(() => {});
    }
  });
  await page.setContent(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
    <style>html,body{margin:0;background:#fff}iframe{display:block;width:${WIDTH}px;height:600px;border:0}</style><iframe></iframe>`);
  await page.evaluate(({ html, policy }) => {
    const frame = document.querySelector("iframe");
    Object.assign(window, { methods: [], sent: [] });
    window.addEventListener("message", event => {
      if (event.source !== frame.contentWindow || event.data?.jsonrpc !== "2.0") return;
      const { method, params, id } = event.data;
      window.methods.push(method);
      // A real host sizes the frame to the panel.
      if (method === "ui/notifications/size-changed" && params?.height) frame.style.height = Math.ceil(params.height) + "px";
      if (method === "ui/update-model-context" && !params?._meta?.["tooldrawer/run-outcome"]) window.sent.push(params);
      if (id == null || !method) return;
      const result = method === "ui/initialize" ? {
        protocolVersion: params.protocolVersion, hostInfo: { name: "Claude", version: "1" },
        hostCapabilities: { updateModelContext: { structuredContent: {} }, downloadFile: {}, openLinks: {} },
        hostContext: { theme: "light", displayMode: "inline", platform: "web" },
      } : {};
      event.source.postMessage({ jsonrpc: "2.0", id, result }, "*");
    });
    frame.srcdoc = html.replace("<head>", `<head><meta http-equiv="Content-Security-Policy" content="${policy}">`);
  }, { html: resource.text, policy: policyFor(resource._meta.ui.csp) });
  await page.waitForFunction(() => window.methods.includes("ui/notifications/initialized"), null, { timeout: 30_000 });
  return problems;
}

const post = (page, method, params) => page.evaluate(([method, params]) =>
  document.querySelector("iframe").contentWindow.postMessage({ jsonrpc: "2.0", method, params }, "*"), [method, params]);

async function makeMemo(browser) {
  if (existsSync(memo)) return;
  mkdirSync(root + "dist/claude-review/memo", { recursive: true });
  const script = readFileSync(root + "docs/demos/files/voice-memo-script.txt", "utf8").split("\n").slice(2).join(" ")
    .replace(/\s+/g, " ").replace(/ Call the plumber.*$/, "").trim();
  if (!/fifty dollars\.$/.test(script)) throw Error("Unexpected voice memo script");
  const page = await browser.newPage({ acceptDownloads: true });
  await page.goto(origin + "/voice?voice=am_michael#text=" + encodeURIComponent(script));
  const download = page.waitForEvent("download", { timeout: 600_000 });
  await page.getByRole("button", { name: /^Save/ }).first().click();
  await (await download).saveAs(memo);
  await page.close();
  console.log("Made the synthetic voice memo " + memo);
}

mkdirSync(out, { recursive: true });
const stopWorker = await startWorker();
const browser = await chromium.launch({ executablePath: process.env.QA_CHROME_PATH || undefined, channel: process.env.QA_CHROME_PATH ? undefined : "chrome", args: ["--mute-audio"] });
let failed = 0;
try {
  const { resources: [{ uri }] } = await rpc("resources/list");
  const { contents: [resource] } = await rpc("resources/read", { uri });
  if (shots.some(s => s.tool === "transcribe" && s.id !== "transcribe-start")) await makeMemo(browser);
  for (const { id, tool, prompt } of shots) {
    const page = await browser.newPage({ viewport: { width: WIDTH, height: 900 }, deviceScaleFactor: SCALE, reducedMotion: "reduce", colorScheme: "light" });
    const outside = outsideFiles(page);
    try {
      const problems = await mount(page, resource);
      const name = TOOL_REGISTRY.find(t => t.id === tool).mcpToolName;
      // A narration prompt quotes its script; every other panel opens with no arguments.
      const args = tool === "voice" ? { text: prompt.match(/“([^”]+)”/)[1] } : {};
      const result = await rpc("tools/call", { name, arguments: args });
      if (result._meta?.ui?.resourceUri !== uri) throw Error(name + " is not bound to " + uri);
      await post(page, "ui/notifications/tool-input", { arguments: args });
      await post(page, "ui/notifications/tool-result", result);
      const panel = panelOf(page);
      await panel.and(page.frameLocator("iframe").locator(`[data-panel="${tool}"]`)).waitFor({ timeout: 30_000 });
      await STEPS[id](panel);
      await page.frameLocator("iframe").locator("body").evaluate(() => document.fonts.ready);
      await page.waitForTimeout(800);
      // Fit the whole frame in the viewport, then crop to it.
      const height = await page.locator("iframe").evaluate(el => Math.ceil(el.getBoundingClientRect().height));
      await page.setViewportSize({ width: WIDTH, height: Math.max(height, 400) });
      await page.waitForTimeout(400);
      // A screenshot must not cut text off inside a scroll box.
      const clipped = await panel.evaluate(main => [main, ...main.querySelectorAll("*")].filter(el => {
        const style = getComputedStyle(el);
        return el.checkVisibility() && el.clientHeight > 1 && el.scrollHeight > el.clientHeight + 2 && /auto|scroll|hidden/.test(style.overflowY) && el.textContent.trim();
      }).map(el => `${el.tagName.toLowerCase()}#${el.id}.${[...el.classList].join(".")} ${el.clientHeight}/${el.scrollHeight}`));
      if (clipped.length) throw Error("clipped content: " + clipped.join(", "));
      const sent = await page.evaluate(() => window.sent.length);
      if (sent) throw Error("the panel shared with chat before Send to chat");
      if (problems.length) throw Error(problems.join("\n"));
      const path = out + id + ".png";
      await page.locator("iframe").screenshot({ path, animations: "disabled" });
      const png = readFileSync(path);
      console.log(`${path} ${png.readUInt32BE(16)}x${png.readUInt32BE(20)}\n  Prompt: ${prompt}\n  Outside files: ${[...outside].sort().join(", ") || "none"}`);
    } catch (e) {
      failed++;
      console.error(id + " failed: " + e.message);
      await page.screenshot({ path: out + id + ".failed.png", fullPage: true }).catch(() => {});
    } finally {
      await page.close();
    }
  }
} finally {
  await browser.close();
  stopWorker?.();
}
if (failed) process.exit(1);
