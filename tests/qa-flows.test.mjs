import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { flowsFromReport, mergeListings, toolIndexFrom, buildListing, parseListReport, specFiles, command, grepFor, OWN_CONFIG, hasExplicitFileArg, canNarrowGatePasses } from "../scripts/qa/flows.mjs";

const tools = toolIndexFrom([
  { id: "voice", mcpToolName: "read_aloud", path: "/voice" },
  { id: "transcribe", mcpToolName: "transcribe_audio", path: "/transcribe" },
  { id: "redact", mcpToolName: "redact", path: "/redact" },
]);

const spec = (file, line, title, tags, extra = {}) => ({
  title, tags, file, line, column: 3, id: file.replace(/\W/g, "") + "-" + line,
  tests: [{ annotations: extra.annotations || [], projectId: "", status: "skipped", results: [] }],
});
const report = (...specs) => ({ suites: [{ title: "x.spec.mjs", specs }] });

test("the same flow in the browser projects keeps each engine and a distinct ID", () => {
  const item = spec("early-load.spec.mjs", 12, "loads", []);
  item.tests = ["webkit", "firefox", ""].map(projectId => ({ ...item.tests[0], projectId }));
  const flows = flowsFromReport(report(item));
  assert.deepEqual(flows.map(flow => flow.browsers), [["webkit"], ["firefox"], ["chrome"]]);
  assert.deepEqual(flows.map(flow => flow.id), [item.id + ":webkit", item.id + ":firefox", item.id]);
});

test("derives tools, surfaces, hosts, backends and devices from tags and titles", () => {
  const flows = flowsFromReport(report(
    spec("embedded.spec.mjs", 10, "@mcp @connectors simulated Claude opens Transcribe", ["mcp", "connectors", "lab", "transcribe"]),
    spec("stress/roundtrip.spec.mjs", 21, "@voice @webgpu GPU Voice roundtrips", ["voice", "webgpu", "lab"]),
    spec("redact.spec.mjs", 5, "@desktop pasting keeps the cursor", ["desktop"]),
    spec("design/modal.spec.mjs", 7, "@connect the Add dialog offers Claude and ChatGPT", ["connect"]),
  ), { tools });
  const [host, gpu, red, modal] = flows;
  assert.deepEqual(host.tools, ["transcribe"]);
  assert.deepEqual(host.surfaces, ["mcp", "panel"]);
  assert.deepEqual(host.hosts, ["claude"]);
  assert.equal(host.needs_signed_in_host, false);
  assert.equal(host.duration.class, "long");
  assert.deepEqual(gpu.backends, ["webgpu"]);
  assert.deepEqual(gpu.env, { QA_WEBGPU: "1" });
  assert.ok(gpu.needs.includes("hardware-gpu"));
  assert.equal(gpu.flow, "stress:roundtrip");
  assert.deepEqual(red.tools, ["redact"], "tool from the spec file name");
  assert.deepEqual(red.devices, ["desktop"]);
  assert.deepEqual(red.backends, ["wasm"]);
  // A website dialog that names chat hosts is not a host flow.
  assert.deepEqual(modal.hosts, []);
  assert.deepEqual(modal.surfaces, ["web"]);
});

test("gated tests carry their env and loop-generated tests get an exact grep", () => {
  const base = flowsFromReport(report(spec("a.spec.mjs", 3, "plain", [])), { tools });
  const gated = flowsFromReport(report(
    spec("a.spec.mjs", 3, "plain", []),
    { ...spec("design/results.spec.mjs", 7, "@design @voice it's open", ["design", "voice"]), id: "r1" },
    { ...spec("design/results.spec.mjs", 7, "@design @redact it's open", ["design", "redact"]), id: "r2" },
  ), { tools });
  const flows = mergeListings(base, [{ gate: { name: "QA_DESIGN", show: "1" }, flows: gated }]);
  assert.equal(flows.length, 3);
  assert.deepEqual(flows[0].env, {});
  assert.equal(flows[0].command, "QA_PORT={port} npm run qa -- tests/qa/a.spec.mjs:3");
  assert.deepEqual(flows[1].env, { QA_DESIGN: "1" });
  assert.equal(flows[1].command,
    "QA_DESIGN=1 QA_PORT={port} npm run qa -- tests/qa/design/results.spec.mjs:7 --grep '^ *design/results\\.spec\\.mjs @design @voice it'\\''s open( @\\S+)*$'");
  assert.equal(command(flows[1], { port: 9116, all: true }), "QA_DESIGN=1 QA_PORT=9116 npm run qa -- tests/qa/design/results.spec.mjs");
});

test("an env named in a skip reason becomes a requirement", () => {
  const [f] = flowsFromReport(report(spec("perf/latency.spec.mjs", 9, "latency voice", [],
    { annotations: [{ type: "skip", description: "Set QA_TOOL_LATENCY=1" }] })), { tools });
  assert.deepEqual(f.env, { QA_TOOL_LATENCY: "1" });
  assert.equal(f.skipped_unless, undefined);
});

// Playwright takes seconds to list every spec, so the tests that read the list share one.
let listed;
const fullListing = () => (listed ??= buildListing());

test("the muted-error proof lists the browser that actually runs it", async () => {
  const flows = (await fullListing()).flows;
  assert.deepEqual(flows.find(f => f.file === "foreign-script-errors.spec.mjs").browsers, ["webkit"]);
  assert.deepEqual(flows.find(f => f.file === "run-outcome.spec.mjs").browsers, ["chrome"]);
});

test("every QA spec file appears in the JSON listing and each command selects one test", async () => {
  const listing = await fullListing();
  assert.equal(listing.count, listing.flows.length);
  const config = readFileSync(new URL("qa/playwright.config.mjs", import.meta.url), "utf8");
  for (const [file, own] of Object.entries(OWN_CONFIG)) {
    assert.ok(config.includes(`"**/${file}"`), `${file} is in the default config's testIgnore`);
    assert.ok(readFileSync(new URL("../" + own, import.meta.url)), own);
  }
  const missing = specFiles().filter(f => !listing.files.includes(f) && !Object.hasOwn(OWN_CONFIG, f));
  assert.deepEqual(missing, [], "specs with no listed flow: add a gate in scripts/qa/flows.mjs GATES");
  const ids = new Set();
  for (const f of listing.flows) {
    assert.ok(!ids.has(f.id), "duplicate flow " + f.id);
    ids.add(f.id);
    assert.match(f.command, /^([A-Z_]+=\S+ )*QA_PORT=\{port\} npm run qa -- tests\/qa\/\S+\.spec\.mjs:\d+/);
    for (const k of ["tools", "surfaces", "hosts", "backends", "browsers", "devices", "tags"]) assert.ok(Array.isArray(f[k]), k);
  }
  // Mirror Playwright's grep string: "  <file> <title path> <tags>". A shared line must narrow to one flow.
  const byLine = Map.groupBy(listing.flows, f => f.file + ":" + f.line);
  for (const group of byLine.values()) {
    if (group.length < 2) continue;
    for (const f of group) {
      const re = new RegExp(grepFor(f));
      const hits = group.filter(g => re.test(["", "", g.file, ...g.title_path, ...g.tags.map(t => "@" + t)].join(" ")));
      assert.equal(hits.length, 1, `${f.file}:${f.line} "${f.title}" matches ${hits.length}`);
    }
  }
  // Every registry tool has at least one flow, so a tool finding never silently has no match.
  const { TOOL_REGISTRY } = await import("../src/tools/registry.js");
  const untested = TOOL_REGISTRY.map(t => t.id).filter(id => !listing.flows.some(f => f.tools.includes(id)));
  assert.deepEqual(untested, []);
});

// The guides kept naming tags and specs of tools that were removed, so a copied command ran nothing.
test("every browser flow the guides name still selects a test", async () => {
  const { flows } = await fullListing();
  const names = flows.map(f => [f.file, ...f.title_path, ...f.tags.map(t => "@" + t)].join(" "));
  const docs = new URL("../docs/", import.meta.url), wrong = [];
  const specs = new Set(specFiles());
  for (const doc of readdirSync(docs).filter(f => f.endsWith(".md"))) {
    const text = readFileSync(new URL(doc, docs), "utf8");
    // Each alternative outside parentheses is a flow of its own.
    for (const [, pattern] of text.matchAll(/--grep ["']([^"'<\n]+)["']/g))
      for (const part of pattern.split(/\|(?![^(]*\))/)) if (!names.some(n => new RegExp(part, "i").test(n))) wrong.push(`${doc}: --grep ${part}`);
    for (const [, args] of text.matchAll(/npm run qa -- ((?:[\w./-]+ ?)+)/g))
      for (const arg of args.trim().split(" ").filter(a => /^(?:tests\/qa\/)?\w[\w/.-]*$/.test(a) && /[/.]/.test(a) && !a.startsWith("...")))
        if (![...specs].some(s => ("tests/qa/" + s).includes(arg))) wrong.push(`${doc}: ${arg}`);
    for (const [, spec] of text.matchAll(/`((?:design|field|perf|stress|swarm)\/[\w-]+)`/g)) if (!specs.has(spec + ".spec.mjs")) wrong.push(`${doc}: ${spec}`);
    for (const [, spec] of text.matchAll(/(?<![\w/.<-])(?:tests\/qa\/)?((?:[\w-]+\/)*[\w-]+\.spec\.mjs)/g))
      if (![...specs].some(s => s === spec || s.endsWith("/" + spec))) wrong.push(`${doc}: ${spec}`);
  }
  assert.deepEqual([...new Set(wrong)], []);
});

test("hasExplicitFileArg and canNarrowGatePasses guard file, shard, config and optional-value flags", () => {
  assert.equal(hasExplicitFileArg([]), false);
  assert.equal(hasExplicitFileArg(["--grep", "@required"]), false);
  assert.equal(hasExplicitFileArg(["-g", "@voice"]), false);
  assert.equal(hasExplicitFileArg(["--grep=@required"]), false);
  assert.equal(hasExplicitFileArg(["--project", "chromium"]), false);
  assert.equal(hasExplicitFileArg(["tests/qa/voice.spec.mjs"]), true);
  assert.equal(hasExplicitFileArg(["--grep", "@voice", "tests/qa/voice.spec.mjs"]), true);
  assert.equal(hasExplicitFileArg(["--", "voice.spec.mjs"]), true);
  assert.equal(hasExplicitFileArg(["--debug", "cli"]), true);
  assert.equal(hasExplicitFileArg(["--only-changed", "origin/dev"]), true);
  assert.equal(hasExplicitFileArg(["-u", "all"]), true);

  assert.equal(canNarrowGatePasses([]), true);
  assert.equal(canNarrowGatePasses(["--grep", "@required"]), true);
  assert.equal(canNarrowGatePasses(["--grep=@required"]), true);
  assert.equal(canNarrowGatePasses(["--shard", "1/2"]), false);
  assert.equal(canNarrowGatePasses(["--shard=1/2"]), false);
  assert.equal(canNarrowGatePasses(["-c", "tests/qa/perf/latency.config.mjs"]), false);
  assert.equal(canNarrowGatePasses(["-ctests/qa/perf/latency.config.mjs"]), false);
  assert.equal(canNarrowGatePasses(["--config", "tests/qa/perf/latency.config.mjs"]), false);
  assert.equal(canNarrowGatePasses(["--config=tests/qa/perf/latency.config.mjs"]), false);
  assert.equal(canNarrowGatePasses(["--only-changed"]), false);
  assert.equal(canNarrowGatePasses(["--last-failed"]), false);
});

test("buildListing with --grep=@required matches the full listing without crashing on empty gates", async () => {
  const [full, joined] = await Promise.all([fullListing(), buildListing(["--grep=@required"])]);
  const expectedIds = full.flows
    .filter(f => /@required/i.test(["", "", f.file, ...f.title_path, ...f.tags.map(t => "@" + t)].join(" ")))
    .map(f => f.id);
  assert.ok(joined.count > 0);
  assert.deepEqual(joined.flows.map(f => f.id), expectedIds);
});

test("a spec that cannot load names itself and the build step, not just the failed command", () => {
  const missing = JSON.stringify({ suites: [], errors: [{ message:
    "Error: Cannot find module '/repo/src/worker/html.generated.js' imported from /repo/tests/qa/example.spec.mjs\n    at stack" }] });
  assert.throws(() => parseListReport(missing),
    /^Error: Playwright could not list the QA specs: Error: Cannot find module .*html\.generated\.js.* \(run npm run build:ui first\)$/);
  assert.throws(() => parseListReport(JSON.stringify({ suites: [], errors: [{ message: "SyntaxError: Unexpected token" }] })),
    /could not list the QA specs: SyntaxError: Unexpected token$/);
  assert.throws(() => parseListReport("Command failed"), /printed no JSON listing/);
  assert.deepEqual(parseListReport(JSON.stringify({ suites: [] })), { suites: [] });
});

test("a listing asks for a built page, and a run passes every stop on as the one signal on which Playwright closes its server", async t => {
  const root = mkdtempSync(join(tmpdir(), "qa-run-")) + "/";
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ["scripts/qa", "scripts/loop", "node_modules/@playwright/test"]) mkdirSync(root + dir, { recursive: true });
  for (const file of ["scripts/qa/run.mjs", "scripts/args.mjs", "scripts/loop/preflight.mjs"]) copyFileSync(new URL("../" + file, import.meta.url), root + file);
  writeFileSync(root + "scripts/qa/flows.mjs", `export const ROOT = ${JSON.stringify(root)}, CONFIG = "none", buildListing = null;`);
  // A stand-in for Playwright that says which signal reached it.
  writeFileSync(root + "node_modules/@playwright/test/cli.js",
    `for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, () => { console.log(s); process.exit(130); }); console.log("runs"); setTimeout(() => {}, 30000);`);
  const unbuilt = spawnSync(process.execPath, [root + "scripts/qa/run.mjs", "--list"], { encoding: "utf8" });
  assert.deepEqual([unbuilt.status, unbuilt.stdout], [1, ""]);
  assert.match(unbuilt.stderr, /the page is not built\. Fix: npm run build:ui/);
  // The runs below have no page either: Playwright starts the site first, and that builds it.
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    const run = spawn(process.execPath, [root + "scripts/qa/run.mjs"], { stdio: ["ignore", "pipe", "inherit"] });
    let out = "";
    run.stdout.on("data", d => { out += d; if (out === "runs\n") run.kill(signal); });
    const [code] = await once(run, "close");
    assert.deepEqual([out, code], ["runs\nSIGINT\n", 130], signal);
  }
});
