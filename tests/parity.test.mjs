// Surfaces agree (docs/parity.md). The matrix of tools and surfaces comes from the code that
// defines each surface; every tool on two or more surfaces needs a parity case, and the
// comparison and its score records behave as the runner relies on.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { surfaceMatrix, hostedSurfaces, hostedEditions, EDITION_SURFACES, SURFACES, localMcpNames, cliForWebTool, multiSurface, parityGaps, surfacesOf } from "../scripts/parity/inventory.mjs";
import { PARITY_CASES, SAMPLE_CASES, DIRECTORY_SAMPLES, SAME_RUNTIME, pairsOf } from "../scripts/parity/cases.mjs";
import { SEEDED_CASES, SEED } from "../scripts/parity/seeded.mjs";
import { plan } from "../scripts/parity/run.mjs";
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
  assert.ok(multiSurface(matrix).length >= 40, "the matrix reads the whole catalog");
});

test("the matrix comes from the surfaces' own code", () => {
  // Every package tool is a CLI command and a registered stdio tool.
  const names = localMcpNames();
  assert.deepEqual([...names].sort(), LOCAL_TOOLS.map(t => t.mcpName).sort());
  for (const t of LOCAL_TOOLS) assert.ok(matrix.some(r => r.surfaces.cli === t.cliName && r.surfaces["local-mcp"] === t.mcpName), t.id);
  // A package tool sits on the web tool whose local command runs it.
  assert.equal(cliForWebTool().extract, "ocr");
  assert.equal(matrix.find(r => r.tool === "grab").surfaces.panel, "cutout");
  assert.equal(matrix.find(r => r.tool === "handwriting").surfaces.directory, undefined);
  assert.equal(matrix.find(r => r.tool === "feedback").surfaces.directory, "cluster");
  assert.deepEqual(surfacesOf(matrix.find(r => r.tool === "extract")), ["web", "panel", "directory", "cli", "local-mcp"]);
  assert.deepEqual(surfacesOf(matrix.find(r => r.tool === "image-info")), ["cli", "local-mcp"]);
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
  assert.ok(inDirectory.length >= 16, "the directory edition's tools");
  assert.deepEqual(surfacesOf(matrix.find(r => r.tool === "redact")), ["web", "panel", "directory", "cli", "local-mcp"]);
  assert.deepEqual(surfacesOf(matrix.find(r => r.tool === "cutout")), ["web", "panel", "cli", "local-mcp"], "not in the directory edition");
  for (const tool of DIRECTORY_SAMPLES) assert.ok(SAMPLE_CASES[tool], tool);
});

test("a tool that joins or leaves the directory edition without its case changing fails", () => {
  const hostedNow = hosted ?? { panel: undefined, directory: undefined };
  const add = (list, name) => [...(list ?? TOOLS_CATALOG.filter(t => directoryIds.includes(t.id)).map(t => t.mcpToolName)), name];
  const joined = surfaceMatrix({ hosted: { ...hostedNow, directory: add(hostedNow.directory, "trace") } });
  assert.match(parityGaps(joined, PARITY_CASES).join("\n"), /trace: runs on web, panel, directory but its parity case covers web, panel/);
  const left = surfaceMatrix({ hosted: { ...hostedNow, directory: (hostedNow.directory ?? add(undefined, "x")).filter(n => n !== "spreadsheet") } });
  assert.match(parityGaps(left, PARITY_CASES).join("\n"), /spreadsheet: runs on web, panel but its parity case covers web, panel, directory/);
});

test("a tool that gains a surface without a parity case fails", () => {
  const grown = matrix.map(r => r.tool === "trace" ? { ...r, surfaces: { ...r.surfaces, cli: "trace" } } : r);
  assert.match(parityGaps(grown, PARITY_CASES).join("\n"), /trace: runs on web, panel, cli but its parity case covers web, panel/);
  const added = [...matrix, { tool: "new-tool", surfaces: { web: "/new-tool", panel: "new_tool" } }];
  assert.match(parityGaps(added, PARITY_CASES).join("\n"), /new-tool: runs on web, panel with no parity case/);
  // The stdio surface is what the server registers: dropping a registration changes the matrix.
  const source = readFileSync(new URL("../packages/tooldrawer/src/mcp-server.mjs", import.meta.url), "utf8");
  const fewer = surfaceMatrix({ hosted: hosted ?? undefined, mcpNames: localMcpNames(source.replace(/registerTool\(\s*"upscale"/, 'registerTool("upscale_off"')) });
  assert.match(parityGaps(fewer, PARITY_CASES).join("\n"), /upscale: runs on web, panel, cli but its parity case covers web, panel, cli, local-mcp/);
});

test("pairs: same-runtime pairs must be exact, cross-runtime pairs use measured tolerances", () => {
  assert.deepEqual(pairsOf(["web", "panel", "cli"]), ["web:panel", "web:cli", "panel:cli"]);
  // The directory edition is the same app code in the same browser: exact against web and panel.
  for (const pair of ["web:directory", "panel:directory"]) assert.ok(SAME_RUNTIME.has(pair), pair);
  assert.equal(limitFor("transcribe", "panel:directory", "wer"), 0);
  for (const pair of SAME_RUNTIME) for (const field of ["pcm_mae", "pixel_mae", "wer", "cer"]) assert.equal(limitFor("cutout", pair, field), 0);
  for (const [tool, limits] of Object.entries(TOLERANCES)) {
    assert.ok(PARITY_CASES[tool], tool);
    for (const [field, v] of Object.entries(limits)) {
      assert.ok(v === null || Number.isFinite(v), tool + " " + field);
      // A sample difference left unlimited needs another check on the content: the words heard.
      if (v === null) assert.ok(field === "pcm_mae" && PARITY_CASES[tool].heard, tool + " " + field);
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
  const c = { tool: "redact", surfaces: ["web", "cli"] };
  const ok = await compareCase(c, results({ "web.txt": "Send it to [redacted].\n", "cli.txt": "Send it to [redacted]." }));
  assert.equal(ok.pairs[0].match, 1);
  assert.equal(ok.pairs[0].fields.hash_equal, 0, "bytes differ, the text does not");
  const bad = await compareCase(c, results({ "web.txt": "Send it to [redacted] [redacted].", "cli.txt": "Send it to Corwin Ashdale." }));
  assert.equal(bad.pairs[0].match, 0);
  assert.ok(bad.pairs[0].fields.wer > 0 && bad.pairs[0].fields.cer > 0);
  assert.deepEqual(bad.pairs[0].failing.sort(), ["cer", "text_equal", "wer"]);
});

test("compare: images by size, pixels and alpha; PDFs without their save dates", async () => {
  const { sharp } = await import("../scripts/parity/media.mjs");
  const png = async (alpha) => sharp(Buffer.alloc(8 * 8 * 4, alpha), { raw: { width: 8, height: 8, channels: 4 } }).png().toBuffer();
  const c = { tool: "cutout", surfaces: ["web", "panel"] };
  const r = await compareCase(c, results({ "web.png": await png(0), "panel.png": await png(0) }));
  assert.equal(r.pairs[0].match, 1);
  // A date that compresses to another length moves every later offset in the xref stream.
  const { deflateSync } = await import("node:zlib");
  const pdf = (d, offset = "0000000017") => Buffer.concat([Buffer.from(`%PDF-1.7\n/CreationDate (D:${d})\n/ID [<${d}>]\nBT (Harbor) Tj ET\n` +
    "9 0 obj\n<<\n/Type /XRef\n/Length 12\n>>\nstream\n"), deflateSync(Buffer.from(offset)), Buffer.from("\nendstream\nendobj\nstartxref\n" + offset.length)]);
  const p = await compareCase({ tool: "searchable-pdf", surfaces: ["web", "panel"] }, results({ "web.pdf": pdf("20261218"), "panel.pdf": pdf("20261219", "0000000023") }));
  assert.equal(p.pairs[0].match, 1);
  assert.equal(p.pairs[0].fields.hash_equal, 0);
  const changed = await compareCase({ tool: "searchable-pdf", surfaces: ["web", "panel"] },
    results({ "web.pdf": pdf("20261218"), "panel.pdf": Buffer.from(pdf("20261218").toString("latin1").replace("Harbor", "Harbour"), "latin1") }));
  assert.equal(changed.pairs[0].match, 0, "a change in the page content still differs");
});

test("every website-and-panel tool has a seeded second case, chosen the way a person would", async () => {
  // The sample tools each get a seeded input besides their built-in sample.
  assert.deepEqual(Object.keys(SEEDED_CASES).sort(), Object.keys(SAMPLE_CASES).sort());
  const page = readFileSync(new URL("../scripts/parity/seeded-page.mjs", import.meta.url), "utf8");
  const built = new Set([...page.slice(page.indexOf("export const BUILDERS")).matchAll(/^  "?([a-z-]+)"?: /gm)].map(m => m[1]));
  const known = /^(click:.+|depth-map|word|list|search:.+|fill:.+|label:[^=]+=.+|revision|check-name:.+|check-first|check-last|brush|touch)$/;
  for (const [tool, c] of Object.entries(SEEDED_CASES)) {
    if (c.browser) assert.ok(built.has(tool), tool + " has a builder in seeded-page.mjs");
    else {
      const a = c.text(SEED), b = c.text(SEED);
      assert.deepEqual(a, b, tool + " text is the same for the same seed");
      assert.ok(a.length && a.every(f => f.name && f.text.trim()), tool);
      // Only example domains and fictional numbers.
      for (const f of a) for (const m of f.text.matchAll(/[\w.+-]+@([\w-]+\.[\w.]+)/g)) assert.match(m[1].toLowerCase().replace(/\.$/, ""), /^example\.(com|org|net)$/, tool);
    }
    for (const step of c.steps ?? []) assert.match(step, known, tool + " " + step);
  }
  // Compare takes its second version with "Choose a revision".
  assert.equal(SEEDED_CASES.compare.text(SEED).length, 2);
  // The plan runs each seeded case on the tool's browser surfaces, beside its sample case.
  assert.deepEqual((await plan({ tools: ["product-photos"] })).cases.map(c => c.save), ["Save PNG", "Save ZIP"]);
  const p = await plan({ tools: ["spreadsheet", "redact"] });
  assert.deepEqual(p.cases.map(c => c.id + " " + c.surfaces.join(",")), [
    "redact web,panel,directory,cli,local-mcp", "spreadsheet web,panel,directory", "spreadsheet+seeded web,panel,directory"]);
  assert.deepEqual((await plan({ tools: ["spreadsheet"], variants: ["seeded"] })).cases.map(c => c.id), ["spreadsheet+seeded"]);
});

test("a seeded case scores beside the sample: seeded.<pair>.<field>", async () => {
  const c = { tool: "feedback", id: "feedback+seeded", variant: "seeded", surfaces: ["web", "panel", "directory"] };
  const r = await compareCase(c, results({ "web.txt": "Shipping: 2\n", "panel.txt": "Shipping: 2", "directory.txt": "Shipping: 3" }));
  assert.deepEqual(r.pairs.map(p => p.pair + "=" + p.match), ["web:panel=1", "web:directory=0", "panel:directory=0"]);
  const sample = await compareCase({ tool: "feedback", surfaces: ["web", "panel"] }, results({ "web.txt": "a", "panel.txt": "a" }));
  const partial = parityScores({ cases: [sample, r], partial: true }, { git });
  assert.equal(partial.filter(x => x.check === "parity.partial").length, 3);
  assert.ok(!partial.some(x => x.check === "parity"));
  const records = parityScores({ cases: [sample, r] }, { git });
  const metrics = records.filter(x => x.check === "parity.feedback").map(x => x.metric);
  assert.ok(metrics.includes("web:panel.match") && metrics.includes("seeded.web:panel.match") && metrics.includes("seeded.web:directory.text_equal"));
  assert.ok(metrics.includes("seeded.surfaces_ran") && metrics.includes("surfaces_ran"));
  assert.equal(new Set(records.map(x => x.check + "|" + x.metric)).size, records.length, "no key twice");
  assert.equal(records.find(x => x.metric === "pairs_mismatched").value, 2);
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

test("parity compares the content of each stored batch member and requires unknown formats to match", async () => {
  function archive(answer, time) {
    const entry = (name, body) => {
      const header = Buffer.alloc(30);
      header.writeUInt32LE(0x04034b50);
      header.writeUInt16LE(time, 10);
      header.writeUInt32LE(body.length, 18);
      header.writeUInt16LE(name.length, 26);
      return Buffer.concat([header, Buffer.from(name + body)]);
    };
    return Buffer.concat([entry("first.pdf", "one"), entry("second.pdf", answer), Buffer.from([80, 75, 1, 2])]);
  }
  const c = { tool: "fill-forms", surfaces: ["web", "panel"] };
  const match = async files => (await compareCase(c, results(files))).pairs[0].match;
  assert.equal(await match({ "web.zip": archive("two", 1), "panel.zip": archive("two", 2) }), 1);
  assert.equal(await match({ "web.zip": archive("two", 1), "panel.zip": archive("bad", 1) }), 0);
  assert.equal(await match({ "web.bin": "one", "panel.bin": "two" }), 0);
});

test("Takes gives the recorded fixture a finite duration without changing its tracks", async () => {
  const { timedRecording } = await import("../scripts/parity/inputs.mjs");
  const live = Buffer.from("1549a966872ad7b1830f42401654ae6b", "hex");
  const timed = timedRecording(live, 6400);
  assert.equal(timed[4], 0x92);
  assert.equal(timed.readDoubleBE(15), 6400);
  assert.deepEqual(timed.subarray(-4), live.subarray(-4));
  assert.throws(() => timedRecording(Buffer.alloc(0), 6400), /header/);
});
