import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { flowsFromReport, mergeListings, toolIndexFrom, HARNESS } from "../scripts/qa/flows.mjs";
import { planFinding, plan, format, hostInfo, fleetSuites } from "../scripts/loop/repro.mjs";

const tools = toolIndexFrom([
  { id: "voice", mcpToolName: "read_aloud", path: "/voice" },
  { id: "transcribe", mcpToolName: "transcribe_audio", path: "/transcribe" },
  { id: "cutout", mcpToolName: "cutout", path: "/cutout" },
  { id: "add-captions", mcpToolName: "add_captions", path: "/add-captions" },
  { id: "upscale", mcpToolName: "upscale", path: "/upscale" },
]);

let n = 0;
const spec = (file, title, tags, extra = {}) => ({
  title, tags, file, line: ++n, column: 3, id: "s" + n,
  tests: [{ annotations: extra.annotations || [], projectId: "", status: "skipped", results: [] }],
});
const flows = mergeListings(flowsFromReport({ suites: [{ title: "", specs: [
  spec("craft-failure.spec.mjs", "@add-captions @error a warm-up that cannot load stays quiet", ["add-captions", "error"]),
  spec("design/iphone.spec.mjs", "@mobile @iphone @add-captions primary actions fit", ["mobile", "iphone", "add-captions"]),
  spec("add-captions.spec.mjs", "@desktop @add-captions export a captioned video", ["desktop", "add-captions"]),
  spec("embedded.spec.mjs", "@mcp @connectors simulated Claude opens Transcribe", ["mcp", "connectors", "lab", "transcribe"]),
  spec("embedded.spec.mjs", "@mcp @connectors simulated ChatGPT opens Transcribe", ["mcp", "connectors", "lab", "transcribe"]),
  spec("embedded.spec.mjs", "@mcp @host-output @transcribe export and handoff", ["mcp", "host-output", "transcribe"]),
  spec("field/transcribe.spec.mjs", "@mobile @mic the microphone retries", ["mobile", "mic"]),
  spec("stress/roundtrip.spec.mjs", "@voice @transcribe CPU Voice WAV roundtrips", ["voice", "transcribe", "lab"]),
  spec("stress/roundtrip.spec.mjs", "@voice @transcribe @webgpu GPU Voice WAV roundtrips", ["voice", "transcribe", "webgpu", "lab"]),
  spec("cutout.spec.mjs", "@cutout keyboard photo choice", ["cutout", "keyboard"]),
] }] }, { tools }), []);
const listing = { v: 1, harness: HARNESS, flows };

const finding = (id, cohort, extra = {}) => ({
  v: 1, id, metric: "failed_rate", cohort, current: 0.2, baseline: 0.02, lower: 0.1, upper: 0.3, n: 200,
  severity: "high", direction: "regressed", window: { from: "2026-12-10T00:00:00Z", to: "2026-12-17T00:00:00Z" }, ...extra,
});
const opts = { tools, localOs: "mac" };

test("a Safari iPhone finding gets emulated flows and an explicit physical iPhone step", () => {
  const p = planFinding(finding("captions-ios", { tool: "add-captions", surface: "web", browser: "safari", device_class: "iphone" }), listing, opts);
  assert.equal(p.status, "partial");
  assert.ok(p.local.length >= 2);
  assert.ok(p.local.every(l => l.command.includes("{port}")));
  assert.equal(p.port_note, "Replace {port} with a free QA_PORT");
  // The emulated iPhone flow covers the device; nothing claims the browser.
  const iphone = p.local.find(l => l.file === "design/iphone.spec.mjs");
  assert.ok(iphone.covers.includes("device (emulated)"));
  assert.ok(p.local.every(l => l.missing.includes("browser")));
  assert.ok(!p.local.some(l => l.file === "add-captions.spec.mjs"), "a desktop-only flow contradicts an iPhone cohort");
  assert.deepEqual(p.manual.map(m => m.needs), ["physical-iphone"]);
  assert.match(p.not_covered.join(" "), /browser=safari/);
  assert.match(format([p]), /not reproducible locally: needs physical-iphone/);
});

test("a host panel finding prefers the matching simulated host and names the signed-in check", () => {
  const p = planFinding(finding("tx-claude", { tool: "transcribe_audio", surface: "panel", host_app: "claude_web" }), listing, { ...opts, port: 9116 });
  assert.equal(p.local[0].title, "@mcp @connectors simulated Claude opens Transcribe");
  assert.ok(p.local[0].covers.includes("host_app (simulated)"));
  assert.ok(!p.local.some(l => /ChatGPT/.test(l.title)), "another host's flow is excluded");
  assert.match(p.local[0].command, /^QA_PORT=9116 npm run qa -- tests\/qa\/embedded\.spec\.mjs:\d+$/);
  assert.equal(p.manual[0].command, "npm run verify:connectors -- claude web");
  assert.equal(p.status, "partial");
});

test("a WebGPU cohort on another OS points at the fleet GPU suite", () => {
  const p = planFinding(finding("voice-gpu", { tool: "voice", backend: "webgpu", platform: "linux", gpu_vendor: "nvidia" }), listing, opts);
  assert.equal(p.local.length, 1);
  assert.match(p.local[0].command, /^QA_WEBGPU=1 QA_PORT=\{port\} npm run qa -- tests\/qa\/stress\/roundtrip\.spec\.mjs:\d+/);
  assert.ok(p.local[0].needs.includes("hardware-gpu"));
  assert.deepEqual(p.fleet && { command: p.fleet.command, suite: p.fleet.suite }, { command: "npm run qa:fleet -- gpu {linux-nvidia-host}", suite: "gpu" });
});

test("an unknown host or an untested tool is reported, never matched by accident", () => {
  const cursor = planFinding(finding("cutout-cursor", { tool: "cutout", host_app: "cursor" }), listing, opts);
  assert.deepEqual(cursor.manual.map(m => [m.needs, m.host_app]), [["signed-in-host", "cursor"]]);
  assert.ok(cursor.local.every(l => l.missing.includes("host_app")));
  assert.match(cursor.not_covered.join(" "), /host_app=cursor: no simulated host/);

  const untested = planFinding(finding("upscale-android", { tool: "upscale", device_class: "android" }), listing, opts);
  assert.equal(untested.local.length, 0);
  assert.equal(untested.status, "manual");
  assert.match(untested.not_covered.join(" "), /tool=upscale: no QA flow is tagged/);
  assert.deepEqual(untested.manual.map(m => m.needs), ["physical-android"]);

  const nothing = planFinding(finding("x", { tool: "upscale" }), listing, opts);
  assert.equal(nothing.status, "none");
  assert.match(format([nothing]), /no automated or manual reproduction known/);
});

test("a repro hint narrows to the named flow and a Windows cohort asks for a Windows machine", () => {
  const p = planFinding(finding("hint", { platform: "windows" }, { repro: { qa_flow: "stress:roundtrip" } }), listing, opts);
  assert.ok(p.local.length === 2 && p.local.every(l => l.flow === "stress:roundtrip"));
  assert.equal(p.local[0].title, "@voice @transcribe CPU Voice WAV roundtrips", "wasm before the GPU flow");
  assert.equal(p.fleet, null);
  assert.ok(p.manual.some(m => m.needs === "windows-machine"));
  const path = planFinding(finding("path", {}, { repro: { url_path: "/cutout" } }), listing, opts);
  assert.deepEqual(path.local.map(l => l.file), ["cutout.spec.mjs"]);
});

test("a fully matched local cohort is local and plans sort by severity", () => {
  const p = planFinding(finding("desk", { tool: "add-captions", device_class: "computer", browser: "chrome", platform: "mac" }), listing, opts);
  assert.equal(p.local[0].file, "add-captions.spec.mjs");
  assert.deepEqual(p.local[0].missing, []);
  const plans = plan([finding("b-low", { tool: "cutout" }, { severity: "low" }), finding("a-high", { tool: "cutout" })], listing, opts);
  assert.deepEqual(plans.map(x => x.finding), ["a-high", "b-low"]);
  assert.equal(plans[0].status, "local");
});

test("an invalid finding is rejected and helpers map hosts and fleet suites", () => {
  assert.throws(() => planFinding(finding("bad", { person: "x" }), listing, opts), /unknown dimension/);
  assert.deepEqual(hostInfo("chatgpt_ios"), { host: "chatgpt", client: "chatgpt", target: "iphone", phone: true, os: "ios" });
  assert.equal(hostInfo("grok", "windows").target, "windows");
  assert.equal(hostInfo("browser"), null);
  const gpu = flows.find(f => f.tags.includes("webgpu"));
  assert.ok(fleetSuites(gpu).includes("gpu"));
  const host = flows.find(f => /simulated Claude/.test(f.title));
  assert.ok(fleetSuites(host).includes("hosts"));
  assert.ok(!fleetSuites(flows.find(f => f.file === "cutout.spec.mjs")).length);
});

test("the CLI reads {findings} and prints JSON plans from a given listing", () => {
  const dir = mkdtempSync(join(tmpdir(), "repro-"));
  writeFileSync(join(dir, "findings.json"), JSON.stringify({ findings: [finding("cli", { tool: "cutout" })] }));
  writeFileSync(join(dir, "flows.json"), JSON.stringify(listing));
  const out = JSON.parse(execFileSync(process.execPath, ["scripts/loop/repro.mjs", join(dir, "findings.json"), "--json",
    "--listing", join(dir, "flows.json"), "--port", "9116"], { encoding: "utf8" }));
  assert.equal(out.plans[0].finding, "cli");
  assert.match(out.plans[0].local[0].command, /^QA_PORT=9116 /);
  assert.throws(() => execFileSync(process.execPath, ["scripts/loop/repro.mjs", join(dir, "findings.json"), "--port", "80",
    "--listing", join(dir, "flows.json")], { stdio: "pipe" }));
});
