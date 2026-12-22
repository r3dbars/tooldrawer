// Surfaces agree (docs/parity.md). The matrix of tools and surfaces comes from the code that
// defines each surface; every tool on two or more surfaces needs a parity case, and the
// comparison and its score records behave as the runner relies on.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { surfaceMatrix, hostedSurfaces, hostedEditions, EDITION_SURFACES, SURFACES, localMcpNames, cliForWebTool, multiSurface, parityGaps, surfacesOf } from "../scripts/parity/inventory.mjs";
import { PARITY_CASES, SECOND_CASES, VARIANTS, VOICE_SCRIPT, SAME_RUNTIME, pairsOf } from "../scripts/parity/cases.mjs";
import { main, plan } from "../scripts/parity/run.mjs";
import { directoryIds } from "../src/edition.js";
import { TOOLS_CATALOG } from "../src/worker/catalog.js";
import { compareCase, parityScores, limitFor, TOLERANCES } from "../scripts/parity/compare.mjs";
import { wavBytes } from "../scripts/parity/media.mjs";
import { LOCAL_TOOLS } from "../packages/tooldrawer/src/catalog.mjs";
import { GATES } from "../scripts/loop/gate-scores.mjs";

const hosted = await hostedSurfaces();
const matrix = surfaceMatrix({ hosted: hosted ?? undefined });
const git = { commit: "0123456789abcdef0123456789abcdef01234567", dirty: false };
const tmp = () => mkdtempSync(join(tmpdir(), "parity-"));

test("every tool on two or more surfaces has a parity case covering exactly its surfaces", () => {
  assert.deepEqual(parityGaps(matrix, PARITY_CASES), []);
  // A second case runs on the same surfaces as its tool's first.
  for (const [tool, c] of Object.entries(SECOND_CASES)) assert.deepEqual(c.surfaces, PARITY_CASES[tool].surfaces, tool);
  assert.equal(multiSurface(matrix).length, 5, "the matrix reads the whole catalog");
});

test("the matrix comes from the surfaces' own code", () => {
  // Every package tool is a CLI command and a registered stdio tool.
  const names = localMcpNames();
  assert.deepEqual([...names].sort(), LOCAL_TOOLS.map(t => t.mcpName).sort());
  for (const t of LOCAL_TOOLS) assert.ok(matrix.some(r => r.surfaces.cli === t.cliName && r.surfaces["local-mcp"] === t.mcpName), t.id);
  // A package tool sits on the web tool whose local command runs it.
  assert.equal(cliForWebTool().voice, "speak");
  assert.equal(cliForWebTool().cutout, "cutout");
  assert.deepEqual(surfacesOf(matrix.find(r => r.tool === "voice")), ["web", "panel", "directory", "cli", "local-mcp"]);
  assert.deepEqual(surfacesOf(matrix.find(r => r.tool === "upscale")), ["web", "panel", "directory", "cli", "local-mcp"]);
  // The hosted lists, when the UI build exists, are each edition's real tools/list.
  if (hosted) for (const r of matrix) {
    if (r.surfaces.panel) assert.ok(hosted.panel.includes(r.surfaces.panel), r.tool);
    if (r.surfaces.directory) assert.ok(hosted.directory.includes(r.surfaces.directory), r.tool);
  }
});

test("every hosted MCP edition the Worker serves is a surface, and the directory edition is in the matrix", async () => {
  const editions = await hostedEditions();
  if (editions) {
    // The Worker's own list (/api/status mcp_editions): a new edition needs a surface here.
    for (const { path } of editions) assert.ok(EDITION_SURFACES[path], `the Worker serves ${path}, which is no parity surface`);
    assert.deepEqual(Object.keys(hosted).sort(), Object.values(EDITION_SURFACES).sort());
    assert.ok(!Object.keys(hosted).some(k => k.startsWith("unknown:")));
  }
  for (const s of Object.values(EDITION_SURFACES)) assert.ok(SURFACES.includes(s), s);
  // The directory edition serves its tools in its own build; each is a surface of its tool.
  const inDirectory = matrix.filter(r => r.surfaces.directory).map(r => r.tool).sort();
  const want = TOOLS_CATALOG.filter(t => t.status === "live" && directoryIds.includes(t.id)).map(t => t.id).sort();
  assert.deepEqual(inDirectory, want);
  assert.equal(inDirectory.length, 5, "the directory edition's tools");
  assert.deepEqual(surfacesOf(matrix.find(r => r.tool === "cutout")), ["web", "panel", "directory", "cli", "local-mcp"]);
});

test("a tool that leaves the directory edition without its case changing fails", () => {
  const hostedNow = hosted ?? { panel: undefined, directory: undefined };
  const allDir = hostedNow.directory ?? TOOLS_CATALOG.filter(t => directoryIds.includes(t.id)).map(t => t.mcpToolName);
  const left = surfaceMatrix({ hosted: { ...hostedNow, directory: allDir.filter(n => n !== "upscale") } });
  assert.match(parityGaps(left, PARITY_CASES).join("\n"), /upscale: runs on web, panel, cli, local-mcp but its parity case covers web, panel, directory, cli, local-mcp/);
});

test("a tool that gains or loses a surface without a parity case fails", () => {
  const added = [...matrix, { tool: "new-tool", surfaces: { web: "/new-tool", panel: "new_tool" } }];
  assert.match(parityGaps(added, PARITY_CASES).join("\n"), /new-tool: runs on web, panel with no parity case/);
  // The stdio surface is what the server registers: dropping a registration changes the matrix.
  const source = readFileSync(new URL("../packages/tooldrawer/src/mcp-server.mjs", import.meta.url), "utf8");
  const fewer = surfaceMatrix({ hosted: hosted ?? undefined, mcpNames: localMcpNames(source.replace(/registerTool\(\s*"upscale"/, 'registerTool("upscale_off"')) });
  assert.match(parityGaps(fewer, PARITY_CASES).join("\n"), /upscale: runs on web, panel, directory, cli but its parity case covers web, panel, directory, cli, local-mcp/);
});

test("pairs: same-runtime pairs must be exact, cross-runtime pairs use measured tolerances", () => {
  assert.deepEqual(pairsOf(["web", "panel", "cli"]), ["web:panel", "web:cli", "panel:cli"]);
  // The directory edition is the same app code in the same browser: exact against web and panel.
  for (const pair of ["web:directory", "panel:directory"]) assert.ok(SAME_RUNTIME.has(pair), pair);
  assert.equal(limitFor("transcribe", "panel:directory", "wer"), 0);
  for (const pair of SAME_RUNTIME) for (const field of ["pcm_mae", "pixel_mae", "wer", "cer"]) assert.equal(limitFor("cutout", pair, field), 0);
  const cases = Object.fromEntries(Object.values(VARIANTS).flatMap(Object.values).map(c => [c.id, c]));
  for (const [tool, limits] of Object.entries(TOLERANCES)) {
    assert.ok(cases[tool], tool);
    for (const [field, v] of Object.entries(limits)) {
      assert.ok(v === null || Number.isFinite(v), tool + " " + field);
      // A sample difference left unlimited needs another check on the content: the words heard.
      if (v === null) assert.ok(field === "pcm_mae" && cases[tool].heard, tool + " " + field);
    }
  }
  assert.equal(limitFor("voice", "web:cli", "pcm_mae"), null, "reported, not limited");
  assert.equal(limitFor("voice", "web:cli", "heard_wer"), 0, "the words must agree");
  assert.equal(limitFor("voice", "web:panel", "pcm_mae"), 0, "same runtime stays exact");
});

function results(files) {
  const dir = tmp();
  for (const [name, bytes] of Object.entries(files)) writeFileSync(join(dir, name), bytes);
  return dir;
}
const tone = (n, rate, shift = 0) => wavBytes(Float32Array.from({ length: n }, (_, i) => 0.3 * Math.sin(i / 7) + shift), rate);

test("compare: identical audio matches, a changed sample does not, a missing surface fails", async () => {
  const c = { tool: "clean-audio", surfaces: ["web", "panel", "cli"] };
  const same = await compareCase(c, results({ "web.wav": tone(4800, 48000), "panel.wav": tone(4800, 48000), "cli.wav": tone(4800, 48000) }));
  assert.equal(same.id, c.tool, "the summary always has a printable case id");
  assert.deepEqual(same.pairs.map(p => p.match), [1, 1, 1]);
  assert.equal(same.pairs[0].fields.hash_equal, 1);
  const off = await compareCase(c, results({ "web.wav": tone(4800, 48000), "panel.wav": tone(4800, 48000, 0.01), "cli.wav": tone(4790, 48000) }));
  assert.equal(off.pairs.find(p => p.pair === "web:panel").match, 0, "same runtime must be exact");
  assert.ok(off.pairs.find(p => p.pair === "web:cli").fields.duration_diff_ms > 0);
  const gone = await compareCase(c, results({ "web.wav": tone(4800, 48000) }));
  assert.deepEqual(gone.pairs.map(p => p.match), [null, null, null]);
  const records = parityScores({ cases: [same, off, gone] }, { git });
  const get = (tool, metric) => records.filter(r => r.metric === metric && (tool === null ? r.check === "parity" : r.tool === tool));
  assert.equal(get(null, "pairs_failed")[0].value, 3);
  assert.equal(get(null, "pairs_mismatched")[0].verdict, "fail");
  assert.ok(records.some(r => r.metric === "web:panel.match" && r.value === null && r.verdict === "fail"), "a missing surface is fail, never skip");
  assert.ok(records.every(r => GATES.find(g => g.id === "parity").checks.some(p => p.endsWith("*") ? r.check.startsWith(p.slice(0, -1)) : r.check === p)));
});

test("compare: text is exact after trimming, with word and character errors", async () => {
  const c = { tool: "transcribe", surfaces: ["web", "cli"] };
  const ok = await compareCase(c, results({ "web.txt": "Send it to [redacted].\n", "cli.txt": "Send it to [redacted]." }));
  assert.equal(ok.pairs[0].match, 1);
  assert.equal(ok.pairs[0].fields.hash_equal, 0, "bytes differ, the text does not");
  const bad = await compareCase(c, results({ "web.txt": "Send it to [redacted] [redacted].", "cli.txt": "Send it to Corwin Ashdale." }));
  assert.equal(bad.pairs[0].match, 0);
  assert.ok(bad.pairs[0].fields.wer > 0 && bad.pairs[0].fields.cer > 0);
  assert.deepEqual(bad.pairs[0].failing.sort(), ["cer", "text_equal", "wer"]);
});

test("embedded depth examples are local only for allowed example requests", async () => {
  const { localMedia } = await import("./qa/fixture.mjs");
  const route = url => ({ request: () => ({ url: () => url }), fulfill: ({ path }) => path });
  const url = "https://tooldrawer.app/examples/depth/dog.webp";
  assert.equal(localMedia(route(url), { examples: true }), "public/examples/depth/dog.webp");
  assert.equal(localMedia(route(url)), undefined);
  for (const other of [url.replace("tooldrawer.app", "example.org"), url + ".js", url.replace("dog", "other/dog")])
    assert.equal(localMedia(route(other), { examples: true }), undefined);
});

test("compare: images by size, pixels and alpha", async () => {
  const { sharp } = await import("../scripts/parity/media.mjs");
  const png = async (alpha) => sharp(Buffer.alloc(8 * 8 * 4, alpha), { raw: { width: 8, height: 8, channels: 4 } }).png().toBuffer();
  const c = { tool: "cutout", surfaces: ["web", "panel"] };
  const r = await compareCase(c, results({ "web.png": await png(0), "panel.png": await png(0) }));
  assert.equal(r.pairs[0].match, 1);
  const off = await compareCase(c, results({ "web.png": await png(0), "panel.png": await png(255) }));
  assert.deepEqual(off.pairs[0].failing, ["pixel_mae", "alpha_iou", "alpha_mae"]);
});

test("the second cases bring what the short ones cannot show", async () => {
  // Several sentences, so a surface that cuts a script elsewhere sounds different.
  assert.ok(VOICE_SCRIPT.match(/[.?!]/g).length >= 5 && VOICE_SCRIPT.length > 220);
  assert.notEqual(SECOND_CASES.voice.input.voice, PARITY_CASES.voice.input.voice);
  // A compressed recording at another rate, so every surface decodes and resamples.
  for (const tool of ["transcribe", "clean-audio"]) assert.equal(SECOND_CASES[tool].input.file, "recording.mp3");
  const p = await plan({ tools: ["voice", "cutout"] });
  assert.deepEqual(p.cases.map(c => c.id + " " + c.surfaces.join(",")).sort(), ["cutout", "voice", "voice+second"].map(id => id + " " + SURFACES.join(",")));
  assert.deepEqual((await plan({ tools: ["voice"], variants: ["second"] })).cases.map(c => c.id), ["voice+second"]);
});

test("a second case scores beside the first: second.<pair>.<field>, with its own limits", async () => {
  const files = { "web.txt": "The boat leaves at noon.\n", "panel.txt": "The boat leaves at noon.", "directory.txt": "The boat leaves at nine." };
  const surfaces = ["web", "panel", "directory"];
  const second = await compareCase({ ...SECOND_CASES.transcribe, surfaces }, results(files));
  assert.deepEqual(second.pairs.map(p => p.pair + "=" + p.match), ["web:panel=1", "web:directory=0", "panel:directory=0"]);
  const first = await compareCase({ ...PARITY_CASES.transcribe, surfaces: ["web", "panel"] }, results(files));
  const partial = parityScores({ cases: [first, second], partial: true }, { git });
  assert.equal(partial.filter(x => x.check === "parity.partial").length, 3);
  assert.ok(!partial.some(x => x.check === "parity"));
  const records = parityScores({ cases: [first, second] }, { git });
  const metrics = records.filter(x => x.check === "parity.transcribe").map(x => x.metric);
  for (const metric of ["web:panel.match", "second.web:panel.match", "second.web:directory.text_equal", "second.surfaces_ran", "surfaces_ran"])
    assert.ok(metrics.includes(metric), metric);
  assert.equal(new Set(records.map(x => x.check + "|" + x.metric)).size, records.length, "no key twice");
  assert.equal(records.find(x => x.metric === "pairs_mismatched").value, 2);
});

test("a failed browser run still reports, and a run of nothing is refused", async (t) => {
  t.after(() => rmSync(new URL("../dist/parity-9399", import.meta.url), { recursive: true, force: true }));
  const run = async (args, runner) => {
    const said = [], records = [];
    const code = await main(["--port", "9399", ...args], { log: s => said.push(s), write: (_, r) => records.push(...r), run: runner });
    return { code, said: said.join(""), records };
  };
  // The browser run fails before any surface saves a file.
  const failed = await run(["--tools", "cutout"], async (p, { dir }) => { mkdirSync(dir, { recursive: true }); return true; });
  assert.equal(failed.code, 1);
  assert.match(failed.said, /cutout +web:panel +FAILED \(no result from web, panel\)/);
  assert.equal(failed.records.find(r => r.metric === "pairs_failed").value, 10);
  assert.ok(failed.records.some(r => r.check === "parity.partial"), "never release evidence");
  // Cutout has no second case.
  const none = await run(["--tools", "cutout", "--variants", "second"], () => assert.fail("nothing to run"));
  assert.equal(none.code, 2);
  assert.match(none.said, /No cases selected/);
});

test("a transcript's words are compared, not the website's start times", async () => {
  const c = { ...SECOND_CASES.transcribe, surfaces: ["web", "cli"] };
  const web = "[00:00] The boat leaves at noon.\n\n[00:24] It is back [by] nine.\n";
  assert.equal((await compareCase(c, results({ "web.txt": web, "cli.txt": "The boat leaves at noon. It is back [by] nine." }))).pairs[0].match, 1);
  assert.equal((await compareCase(c, results({ "web.txt": web, "cli.txt": "The boat leaves at noon. It is back by nine." }))).pairs[0].match, 0);
});
