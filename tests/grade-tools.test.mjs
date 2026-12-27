// CLI and catalog coverage for scripts/grade-tools.mjs. Uses temp fixture
// files and injected live-call lists so the run stays offline and fast.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  extraRetired,
  hostedLiveCalls,
  liveCallSet,
  localLiveCalls,
  staleNearSiblings,
  catalogFor,
  catalogFails,
  coverageGaps,
  expectedCallsFor,
} from "../scripts/tool-grade/expected.mjs";
import { formatGradeJson, formatGradeSummary, gradeTargets, main } from "../scripts/grade-tools.mjs";
import { TOOL_REGISTRY } from "../src/tools/registry.js";
import { SERVERS } from "../scripts/tool-grade/sources.mjs";

const LIVE_IDS = [
  "voice", "transcribe", "cutout", "clean-audio", "upscale", "edit-video",
  "add-captions", "reframe-video", "find-moments", "identify-speakers", "remove-music",
];
const HOSTED_CALLS = [
  "read_aloud", "transcribe_audio", "clean_audio", "cutout", "upscale", "edit_video",
  "add_captions", "reframe_video", "find_moments", "identify_speakers", "remove_music",
  "find_tool", "open_tool",
];

const tool = (name, description = "Speak a script aloud in English voices and save a WAV.") => ({
  name,
  title: name,
  description,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  inputSchema: { type: "object", additionalProperties: false, properties: {} },
});

function withDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), "td-grade-"));
  return Promise.resolve().then(() => fn(dir)).finally(() => rmSync(dir, { recursive: true, force: true }));
}

function writeList(dir, name, tools) {
  const file = join(dir, name);
  writeFileSync(file, JSON.stringify({ result: { tools } }));
  return file;
}

async function run(argv, deps = {}) {
  const out = [];
  const err = [];
  const code = await main(argv, {
    out: s => out.push(String(s)),
    err: s => err.push(String(s)),
    ...deps,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

test("live hosted and local call lists cover every live tool and no retired ids", () => {
  assert.deepEqual(TOOL_REGISTRY.map(t => t.id).sort(), [...LIVE_IDS].sort());
  const hosted = hostedLiveCalls();
  assert.deepEqual([...hosted].sort(), [...HOSTED_CALLS].sort());
  assert.ok(!hosted.includes("erase"));
  const local = localLiveCalls();
  for (const name of ["speak", "transcribe", "cutout", "clean_audio", "upscale", "edit_video", "add_captions",
    "reframe_video", "find_moments", "identify_speakers", "remove_music", "run_batch"]) {
    assert.ok(local.includes(name), name);
  }
  assert.ok(!local.includes("erase"));
  assert.equal(staleNearSiblings().length, 0);
  assert.deepEqual(extraRetired(["erase", "read_aloud"]), ["erase"]);
  assert.deepEqual(Object.keys(SERVERS), ["/mcp", "/mcp/claude", "all", "local"]);
});

test("NEAR_SIBLINGS flags unknown or retired names", () => {
  assert.deepEqual(staleNearSiblings([["erase", "cutout"]], liveCallSet()), [["erase", "cutout"]]);
  assert.deepEqual(staleNearSiblings([["cutout", "upscale"]], liveCallSet()), []);
});

test("catalogFor treats a tools/list cap as unlisted on /mcp and missing on all", () => {
  const listed = ["read_aloud", "find_tool", "open_tool"];
  const expected = ["read_aloud", "cutout", "find_tool", "open_tool"];
  const capped = catalogFor("/mcp", listed, expected);
  assert.deepEqual(capped.missing, []);
  assert.deepEqual(capped.unlisted, ["cutout"]);
  assert.equal(catalogFails(capped), false);
  const full = catalogFor("all", listed, expected);
  assert.deepEqual(full.missing, ["cutout"]);
  assert.equal(catalogFails(full), true);
  assert.equal(catalogFails(catalogFor("all", [], expected)), true);
  assert.deepEqual(expectedCallsFor("all", { hosted: expected, local: [] }), expected);
  assert.equal(expectedCallsFor("./fixture.json"), null);
});

test("coverageGaps uses the union of hosted servers so a list cap is fine when all is graded", () => {
  const reports = [
    { server: "/mcp", tools: [tool("read_aloud"), tool("find_tool")] },
    { server: "all", tools: [tool("read_aloud"), tool("cutout"), tool("find_tool"), tool("open_tool")] },
  ];
  const hosted = ["read_aloud", "cutout", "find_tool", "open_tool"];
  assert.deepEqual(coverageGaps(reports, { hosted, local: [] }), []);
  assert.deepEqual(
    coverageGaps([{ server: "/mcp", tools: [tool("read_aloud")] }], { hosted, local: [] }),
    [
      { server: "hosted", name: "cutout" },
      { server: "hosted", name: "find_tool" },
      { server: "hosted", name: "open_tool" },
    ],
  );
});

test("gradeTargets fails an empty list and a missing live call", async () => {
  const empty = await gradeTargets([["all", async () => []]], {
    hosted: ["read_aloud"], local: [], live: new Set(["read_aloud"]), json: true, log() {},
  });
  assert.equal(empty.catalogFailed, true);
  assert.equal(empty.reports[0].catalog.empty, true);
  assert.equal(empty.reports[0].summary.overallTier, "F");

  const gap = await gradeTargets([["all", async () => [tool("read_aloud")]]], {
    hosted: ["read_aloud", "cutout"], local: [], live: new Set(["read_aloud", "cutout"]), json: true, log() {},
  });
  assert.equal(gap.catalogFailed, true);
  assert.deepEqual(gap.coverageGaps, [{ server: "hosted", name: "cutout" }]);
  assert.deepEqual(gap.reports[0].catalog.missing, ["cutout"]);
});

test("gradeTargets flags a retired call on a live server", async () => {
  const result = await gradeTargets([["all", async () => [tool("erase"), tool("read_aloud")]]], {
    hosted: ["read_aloud"], local: [], live: new Set(["read_aloud"]), json: true, log() {},
  });
  assert.equal(result.catalogFailed, true);
  assert.deepEqual(result.reports[0].catalog.extra_retired, ["erase"]);
  assert.ok(result.retiredOnLive.some(row => row.name === "erase"));
});

test("CLI --file: empty list and retired names fail; a calibration-like retired-only file does not", async () => {
  await withDir(async dir => {
    const empty = writeList(dir, "empty.json", []);
    const blank = await run(["--file", empty, "--json"]);
    assert.equal(blank.code, 1, blank.err);
    assert.match(blank.err, /live catalog is incomplete/);
    const parsed = JSON.parse(blank.out.slice(blank.out.indexOf("{")));
    assert.equal(parsed.catalogFailed, true);
    assert.equal(parsed.reports[0].catalog.empty, true);

    const retired = writeList(dir, "erase.json", [tool("erase")]);
    const hist = await run(["--file", retired, "--json", "--min", "1"]);
    assert.equal(hist.code, 0, hist.err);
    const histJson = JSON.parse(hist.out.slice(hist.out.indexOf("{")));
    assert.equal(histJson.catalogFailed, false, "saved lists have no live expected set");
  });
});

test("CLI --check fails quality; catalog failures fail even without --check", async () => {
  await withDir(async dir => {
    const low = writeList(dir, "low.json", [tool("read_aloud", "")]);
    const without = await run(["--file", low, "--min", "4.5"]);
    assert.equal(without.code, 0, "quality bar is --check only");
    const withCheck = await run(["--file", low, "--check", "--min", "4.5"]);
    assert.equal(withCheck.code, 1);
    assert.match(withCheck.err, /at least 4\.5/);
    assert.match(withCheck.out, /Blocking:/);

    const missing = join(dir, "gone.json");
    const load = await run(["--file", missing]);
    assert.equal(load.code, 2);
    const unknown = await run(["--server", "nope"]);
    assert.equal(unknown.code, 2);
    const help = await run(["--help"]);
    assert.equal(help.code, 0);
    assert.match(help.out, /npm run tools:grade/);
  });
});

test("human and JSON summaries name per-tool scores and blockers", async () => {
  const result = await gradeTargets(
    [
      ["/mcp", async () => [tool("read_aloud")]],
      ["all", async () => [tool("read_aloud"), tool("cutout")]],
    ],
    {
      hosted: ["read_aloud", "cutout", "find_tool"],
      local: [],
      live: new Set(["read_aloud", "cutout", "find_tool"]),
      json: true,
      min: 4.5,
      log() {},
    },
  );
  const json = JSON.parse(formatGradeJson({ min: 4.5, ...result }));
  assert.equal(json.failed, true);
  assert.ok(json.catalog.coverage_gaps.some(g => g.name === "find_tool"));
  const text = formatGradeSummary({ min: 4.5, ...result, judge: false });
  assert.match(text, /\| read_aloud \|/);
  assert.match(text, /missing live calls/);
  assert.match(text, /Gate: FAIL/);
});
