// Surfaces agree (docs/parity.md). The matrix of tools and surfaces comes from the code that
// defines each surface; every tool on two or more surfaces needs a parity case, and the
// comparison and its score records behave as the runner relies on.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { surfaceMatrix, hostedSurfaces, hostedEditions, EDITION_SURFACES, SURFACES, localMcpNames, cliForWebTool, multiSurface, parityGaps, surfacesOf } from "../scripts/parity/inventory.mjs";
import { PARITY_CASES, SECOND_CASES, VARIANTS, VOICE_SCRIPT, SAME_RUNTIME, pairsOf } from "../scripts/parity/cases.mjs";
import { main, plan } from "../scripts/parity/run.mjs";
import { directoryIds } from "../src/edition.js";
import { TOOLS_CATALOG } from "../src/worker/catalog.js";
import { canonicalJson, checkDefaultExport, compareCase, fieldDiff, parityScores, limitFor, TOLERANCES } from "../scripts/parity/compare.mjs";
import { buildInputs, PINNED_EXTERNAL_INPUTS, resolvePinnedExternalInput } from "../scripts/parity/inputs.mjs";
import { checkDefault, checkPhotoPair, fingerprint, photosPass, upscaleBackend } from "../scripts/parity/photos.mjs";
import { stereoCleanup } from "../scripts/parity/stereo.mjs";
import upscaleReference from "../scripts/parity/upscale-reference.json" with { type: "json" };
import { recordEnv, sameEncoderInput, watchEncoder } from "../scripts/parity/encoder.mjs";
import { CLOCK, cropOf, editSpans, findMomentsProblems, framingProblems, identifySpeakersProblems, reframeReportProblems, removeMusicProblems, reportProblems, sha256, videoProblems, wavBytes } from "../scripts/parity/media.mjs";
import { assertPathInside, runPackage, validateCliArgs, validateMcpCall } from "../scripts/parity/package.mjs";
import { sampleTrack } from "../src/tools/edit-video/sample.js";
import { LOCAL_TOOLS } from "../packages/tooldrawer/src/catalog.mjs";
import { GATES } from "../scripts/loop/gate-scores.mjs";

const hosted = await hostedSurfaces();
const matrix = surfaceMatrix({ hosted: hosted ?? undefined });
const git = { commit: "0123456789abcdef0123456789abcdef01234567", dirty: false };
const tmp = () => mkdtempSync(join(tmpdir(), "parity-"));

test("every tool on two or more surfaces has a parity case that compares each surface or says why not", () => {
  assert.deepEqual(parityGaps(matrix, PARITY_CASES), []);
  assert.deepEqual(parityGaps(matrix.filter(r => SECOND_CASES[r.tool]), SECOND_CASES), []);
  assert.deepEqual(parityGaps(matrix.filter(r => r.tool === "clean-audio"), VARIANTS.stereo), []);
  assert.deepEqual(Object.values(VARIANTS).flatMap(Object.values).filter(c => c.leftOut).map(c => c.id + " without " + Object.keys(c.leftOut)),
    ["edit-video+second without cli,local-mcp", "clean-audio+stereo without cli,local-mcp"]);
  assert.equal(multiSurface(matrix).length, 11, "the matrix reads the whole catalog");
});

test("the matrix comes from the surfaces' own code", () => {
  // Every package tool is a CLI command and a registered stdio tool.
  const names = localMcpNames();
  assert.deepEqual([...names].sort(), [...LOCAL_TOOLS.map(t => t.mcpName), "run_batch"].sort());
  for (const t of LOCAL_TOOLS) assert.ok(matrix.some(r => r.surfaces.cli === t.cliName && r.surfaces["local-mcp"] === t.mcpName), t.id);
  // A package tool sits on the web tool whose local command runs it.
  assert.equal(cliForWebTool().voice, "speak");
  assert.equal(cliForWebTool().cutout, "cutout");
  const noDirectory = SURFACES.filter(s => s !== "directory");
  assert.deepEqual(surfacesOf(matrix.find(r => r.tool === "voice")), noDirectory);
  assert.deepEqual(surfacesOf(matrix.find(r => r.tool === "upscale")), noDirectory);
  assert.deepEqual(surfacesOf(matrix.find(r => r.tool === "add-captions")), noDirectory);
  assert.deepEqual(surfacesOf(matrix.find(r => r.tool === "transcribe")), SURFACES);
  assert.deepEqual(surfacesOf(matrix.find(r => r.tool === "edit-video")), noDirectory);
  assert.deepEqual(surfacesOf(matrix.find(r => r.tool === "reframe-video")), noDirectory);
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
  assert.equal(inDirectory.length, 1, "the directory edition's tools");
  assert.deepEqual(surfacesOf(matrix.find(r => r.tool === "cutout")), SURFACES.filter(s => s !== "directory"));
});

test("a tool that leaves the directory edition without its case changing fails", () => {
  const hostedNow = hosted ?? { panel: undefined, directory: undefined };
  const allDir = hostedNow.directory ?? TOOLS_CATALOG.filter(t => directoryIds.includes(t.id)).map(t => t.mcpToolName);
  const left = surfaceMatrix({ hosted: { ...hostedNow, directory: allDir.filter(n => n !== "transcribe_audio") } });
  assert.match(parityGaps(left, PARITY_CASES).join("\n"), /transcribe: runs on web, panel, cli, local-mcp but its parity case names web, panel, directory, cli, local-mcp/);
});

test("a tool that gains or loses a surface without a parity case fails", () => {
  const added = [...matrix, { tool: "new-tool", surfaces: { web: "/new-tool", panel: "new_tool" } }];
  assert.match(parityGaps(added, PARITY_CASES).join("\n"), /new-tool: runs on web, panel with no parity case/);
  // The stdio surface is what the server registers: dropping a registration changes the matrix.
  const source = readFileSync(new URL("../packages/tooldrawer/src/mcp-file-tools.mjs", import.meta.url), "utf8");
  const fewer = surfaceMatrix({ hosted: hosted ?? undefined, mcpNames: localMcpNames(source.replace(/registerTool\(\s*"upscale"/, 'registerTool("upscale_off"')) });
  assert.match(parityGaps(fewer, PARITY_CASES).join("\n"), /upscale: runs on web, panel, cli but its parity case names web, panel, cli, local-mcp/);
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

test("stereo cleanup runs only on the website and panel and keeps distinct scores", async () => {
  const { cases } = await plan({ tools: ["clean-audio"] });
  assert.deepEqual(cases.map(c => c.id), ["clean-audio", "clean-audio+second", "clean-audio+stereo"]);
  assert.deepEqual(cases[2].surfaces, ["web", "panel"]);
  assert.equal((await plan({ variants: ["stereo"], surfaces: ["cli", "local-mcp"] })).cases.length, 0);
  const saves = results({ "web.wav": tone(100, 48000), "panel.wav": tone(100, 48000) });
  const reports = await Promise.all(cases.map(c => compareCase({ ...c, surfaces: ["web", "panel"] }, saves)));
  const scores = parityScores({ cases: reports }, { git });
  for (const prefix of ["", "second.", "stereo."]) {
    const match = scores.filter(s => s.metric === prefix + "web:panel.match");
    assert.equal(match.length, 1);
    assert.equal(match[0].value, prefix === "stereo." ? 0 : 1);
  }
});

test("stereo cleanup rejects matching mono, swapped, duplicated, silent and shortened saves", async () => {
  const c = { tool: "clean-audio", variant: "stereo", id: "clean-audio+stereo", surfaces: ["web", "panel"] };
  const match = async (web, panel = web) => (await compareCase(c, results({ "web.wav": web, "panel.wav": panel }))).pairs[0].match;
  assert.equal(await match(tone(312000, 48000)), 0);
  const wav = stereoCleanup(Float32Array.from({ length: 48000 * 3 }, (_, i) => Math.sin(i / 7) * 0.3));
  assert.equal(await match(wav), 1);
  const swapped = Buffer.from(wav), duplicated = Buffer.from(wav), silent = Buffer.from(wav);
  for (let i = 44; i < wav.length; i += 4) {
    swapped.writeInt16LE(wav.readInt16LE(i + 2), i);
    swapped.writeInt16LE(wav.readInt16LE(i), i + 2);
    duplicated.writeInt16LE(wav.readInt16LE(i), i + 2);
    silent.writeInt16LE(0, i + 2);
  }
  for (const bad of [swapped, duplicated, silent, wav.subarray(0, -4)]) assert.equal(await match(bad), 0);
  const changed = Buffer.from(wav);
  changed[48] ^= 1;
  assert.equal(await match(wav, changed), 0);
});

test("the mono recording has its own sound limit, and no other limit moved", async () => {
  const id = "clean-audio+second", surfaces = ["web", "panel", "cli", "local-mcp"], across = ["web:cli", "web:local-mcp", "panel:cli", "panel:local-mcp"];
  assert.deepEqual(TOLERANCES[id], { duration_diff_ms: 0.021, pcm_mae: 3.5e-5 });
  assert.deepEqual(TOLERANCES["clean-audio"], { pcm_mae: 1.9e-5 });
  for (const pair of across) assert.equal(limitFor("clean-audio", pair, "duration_diff_ms"), 0, pair);
  for (const pair of SAME_RUNTIME) for (const field of ["pcm_mae", "duration_diff_ms"]) assert.equal(limitFor(id, pair, field), 0, pair + " " + field);
  // 100,000 samples that are `levels` 16-bit steps from silence in all: 114,688 is a mean of exactly 3.5e-5.
  const wav = (levels, n = 100_000) => wavBytes(Float32Array.from({ length: n }, (_, i) => (Math.floor(levels / 100_000) + (i < levels % 100_000)) / 32768), 48000);
  const run = async (c, page, command) => Object.fromEntries((await compareCase({ ...c, surfaces }, results({ "web.wav": wav(0), "panel.wav": page, "cli.wav": command, "local-mcp.wav": command }))).pairs.map(p => [p.pair, p]));
  const second = SECOND_CASES["clean-audio"], at = await run(second, wav(0), wav(114_688)), over = await run(second, wav(0), wav(114_689));
  for (const pair of across) {
    assert.equal(at[pair].fields.pcm_mae, 3.5e-5);
    assert.equal(at[pair].match, 1, pair);
    assert.deepEqual(over[pair].failing, ["pcm_mae"], pair);
  }
  assert.deepEqual((await run(second, wav(1), wav(0)))["web:panel"].failing, ["pcm_mae"], "one step in one sample fails on the same runtime");
  assert.deepEqual((await run(PARITY_CASES["clean-audio"], wav(0), wav(114_688)))["web:cli"].failing, ["pcm_mae"], "the first case keeps its tighter limit");
  assert.equal((await run(second, wav(0), wav(0, 100_001)))["web:cli"].match, 1, "one sample longer");
  assert.deepEqual((await run(second, wav(0), wav(0, 100_002)))["web:cli"].failing, ["duration_diff_ms"], "two samples longer");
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

test("the upscaler uses the same text pixels as the three released reference images", async () => {
  const { readImage } = await import("../scripts/parity/media.mjs");
  const { path } = (await buildInputs(["upscale.png"], tmp()))["upscale.png"];
  const input = fingerprint(await readImage(readFileSync(path)));
  assert.deepEqual(input, upscaleReference.input);
  for (const ref of [upscaleReference.web, upscaleReference.panel, upscaleReference.package]) {
    assert.deepEqual([ref.width, ref.height], [input.width * 4, input.height * 4]);
    const hashes = ref.backends ? [ref.backends.webgpu, ref.backends.cpu] : [ref.sha256];
    for (const hash of hashes) {
      assert.match(hash, /^[a-f0-9]{64}$/);
      assert.notEqual(hash, "0".repeat(64));
    }
    assert.equal(new Set(hashes).size, hashes.length);
  }
  assert.deepEqual(Object.keys(upscaleReference.package.backends), ["webgpu", "cpu", "coreml"]);
});

test("web vs other surfaces needs both releases and the default save, while same-rasterizer pairs still compare pixels", () => {
  const ok = () => ({ sizeMatch: true, pixelMatch: true });
  const outputs = { web: ok(), cli: ok(), panel: ok() }, photos = { outputs, webDefault: { ok: true } };
  const checks = () => {
    const f = { hash_equal: 0, size_equal: 0 };
    assert.equal(checkPhotoPair("upscale", photos, "web", "cli", f), "shipped-models");
    return f;
  };
  assert.deepEqual(checks(), { hash_equal: 0, reference_size_equal: 1, reference_pixels_equal: 1, web_default_equal: 1 });
  outputs.web.pixelMatch = false;
  outputs.cli.sizeMatch = false;
  photos.webDefault.ok = false;
  for (const field of ["reference_size_equal", "reference_pixels_equal", "web_default_equal"]) {
    assert.equal(checks()[field], 0);
    assert.equal(limitFor("upscale", "web:cli", field), 1);
  }
  const f = { size_equal: 1, pixel_mae: 0.002 };
  assert.equal(checkPhotoPair("upscale", photos, "panel", "cli", f), undefined);
  assert.equal(f.size_equal, 1);
  assert.ok(f.pixel_mae > limitFor("upscale", "panel:cli", "pixel_mae"));
});

test("an interpolated 4× copy fails even when both website saves agree on every pixel", async t => {
  const { sharp } = await import("../scripts/parity/media.mjs");
  const dir = tmp();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const c = PARITY_CASES.upscale;
  const input = (await buildInputs([c.input.file], dir))[c.input.file];
  const copy = await sharp(input.path).resize(960, 720, { kernel: "cubic" }).png().toBuffer();
  for (const name of ["web", "web-default"]) {
    writeFileSync(join(dir, name + ".png"), copy);
    writeFileSync(join(dir, name + ".meta.json"), JSON.stringify({ backend: "wasm" }));
  }
  const result = await compareCase({ ...c, surfaces: ["web"] }, dir);
  assert.equal(result.photos.webDefault.ok, true);
  assert.equal(result.photos.outputs.web.sizeMatch, true);
  assert.equal(result.photos.outputs.web.pixelMatch, false);
  assert.equal(photosPass(result), false);
});

test("matching blank saves cannot replace shipped results, even when checking just one tool on one surface", async () => {
  const { sharp } = await import("../scripts/parity/media.mjs");
  const png = width => sharp({ create: { width, height: 3 * width / 4, channels: 4, background: "white" } }).png().toBuffer();
  const web = await png(960), small = await png(720), meta = JSON.stringify({ backend: "wasm" });
  const dir = results({ "web.png": web, "web.meta.json": meta, "panel.png": web, "directory.png": web, "cli.png": web, "local-mcp.png": web });
  const c = PARITY_CASES.upscale;
  const missing = await compareCase(c, dir);
  assert.ok(missing.pairs[0].failing.includes("web_default_equal"));
  writeFileSync(join(dir, "web-default.png"), web);
  writeFileSync(join(dir, "web-default.meta.json"), meta);
  const wrong = await compareCase(c, dir);
  assert.ok(wrong.photos.webDefault.ok);
  assert.equal(wrong.pairs.length, 6);
  for (const p of wrong.pairs) {
    assert.deepEqual(p.failing, ["reference_pixels_equal"]);
    if (p.pair.startsWith("web:")) assert.equal(p.basis, "shipped-models");
    else assert.equal(p.fields.pixel_mae, 0);
  }
  writeFileSync(join(dir, "web.png"), small);
  const resized = await compareCase(c, dir);
  assert.ok(resized.pairs[0].failing.includes("reference_size_equal"));
  const single = await compareCase({ ...c, surfaces: ["cli"] }, dir);
  assert.equal(photosPass(single), false);
  const scores = parityScores({ cases: [single] }, { git });
  assert.equal(scores.find(s => s.metric === "photo_outputs").verdict, "fail");
});

test("only a completed upscaler save supplies the backend for that comparison", () => {
  const success = { event: "run_finished", tool: "upscale", action: "step_complete", backend: "webgpu" };
  const events = [{ ...success, action: "failed" }, { ...success, tool: "cutout" }, { ...success, event: "model_load" }];
  assert.equal(upscaleBackend(events), undefined);
  assert.equal(upscaleBackend([{ ...success, backend: "unknown" }]), undefined);
  assert.equal(upscaleBackend([success]), "webgpu");
  events.push({ ...success, backend: "wasm" });
  assert.equal(upscaleBackend(events), "wasm");
  assert.equal(upscaleBackend(events, events.length), undefined);
  events.push({ ...success, backend: "wasm" });
  assert.equal(upscaleBackend(events, events.length - 1), "wasm");
});

test("default website checks catch changed alpha, color, size, missing backend and excessive GPU differences", () => {
  const cpu = { width: 20, height: 10, rgba: Buffer.alloc(800, 255) };
  const delta = (x, value) => ({ ...cpu, rgba: Buffer.from(cpu.rgba).fill(255 - value, x, x + 1) });
  const ok = (normal, backend = "webgpu") => checkDefault("upscale", cpu, normal, backend).ok;
  assert.ok(ok(cpu, "wasm"));
  assert.ok(ok(delta(0, 2)));
  assert.ok(!ok(delta(0, 3)));
  assert.ok(!ok(delta(0, 1), "wasm"));
  assert.ok(!ok(delta(3, 1)));
  assert.ok(!ok({ ...cpu, rgba: Buffer.from(cpu.rgba).fill(254, 0, 40) }));
  assert.ok(!ok({ ...cpu, width: 21 }));
  assert.ok(!ok(cpu, "unknown"));
  const cutout = delta(3, 255);
  assert.ok(checkDefault("cutout", cutout, cutout, "webgpu", TOLERANCES.cutout).ok);
  assert.ok(!checkDefault("cutout", cutout, cpu, "webgpu", TOLERANCES.cutout).ok);
});

// A decoded video as readVideo returns it, made from stretches of an original (6 seconds unless
// `length` says so) whose picture shows its clock and whose sound is noise, so every moment is its
// own. No ffmpeg needed.
// Steps of 32 samples (2 ms) with a slope between them, so the sound is as smooth as speech is to a
// search that moves 4 samples at a time.
let seed = 101;
const STEPS = Array.from({ length: 12 * 500 + 2 }, () => (seed = seed * 48271 % 2147483647) / 2147483647 * 2 - 1);
const NOISE = Float32Array.from({ length: 12 * 16000 }, (_, i) => 9000 * (STEPS[i >> 5] + (STEPS[(i >> 5) + 1] - STEPS[i >> 5]) * (i & 31) / 32));
function video(kept = [[0, 6]], { late = 0, length = 6 } = {}) {
  const at = kept.flatMap(([a, b]) => Array.from({ length: Math.round((b - a) * 30) }, (_, i) => a + i / 30));
  const frames = Buffer.concat(at.map(t => {
    const row = Buffer.alloc(160 * 3), edge = 160 * (CLOCK[0] + CLOCK[1] * t / length);
    for (let x = 0; x < 160; x++) row.fill(80 + 95 * Math.max(0, Math.min(1, edge - x)), 3 * x, 3 * x + 3);
    return Buffer.concat(Array(9).fill(row));
  }));
  const sound = kept.flatMap(([a, b]) => [...NOISE.subarray(Math.round(a * 16000), Math.round(b * 16000))]);
  const samples = Int16Array.from([...Array(late).fill(0), ...sound].slice(0, sound.length));
  return { tracks: "2 h264 640 360 aac 48000 2", duration: at.length / 30, times: at.map((_, i) => i / 30), frames, samples };
}
const PARTS = { gone: [{ name: "um", start: 2, end: 2.5 }], kept: [{ name: "one", start: 0.5, end: 1.8 }, { name: "two", start: 4.5, end: 5.5 }],
  short: { start: 2.6, end: 4.4 } };

test("an edited video is checked for its cuts, its words and its sync, not only against other surfaces", () => {
  const good = [[0, 2], [2.5, 2.8], [4.2, 6]], check = (kept, how) => videoProblems(video(kept, how), video(), PARTS).join("; ");
  assert.equal(check(good), "");
  assert.match(check([[0, 6]]), /um is still in the video; the pause still lasts 1\.\d+ s/);
  assert.match(check([[0, 2], [2.5, 2.8], [4.2, 5]]), /part of two is missing/);
  assert.match(check([[0, 2], [2.5, 2.6], [4.4, 6]]), /no beat/);
  assert.match(check([[2.5, 2.8], [4.2, 6], [0, 2]]), /out of order/);
  assert.match(check(good, { late: 1600 }), /the sound of one is 100 ms off the picture/);
  const swapped = { ...video(good), samples: video().samples.slice(0, video(good).samples.length) };
  assert.match(videoProblems(swapped, video(), PARTS).join("; "), /the sound of two does not match/);
  assert.match(videoProblems({ ...video(good), samples: new Int16Array(16000) }, video(), PARTS).join("; "), /do not cover the same time/);
});

// Where the real input's parts are placed (scripts/parity/inputs.mjs). The words do not matter here.
const TRACK = sampleTrack(new Float32Array(308400)), MARKS = TRACK.marks, LENGTH = TRACK.pcm.length / TRACK.sampleRate;
const [FIRST, SECOND] = [PARITY_CASES["edit-video"], SECOND_CASES["edit-video"]];
// What each case leaves of it: both ums and most of the long pause go, and by hand the opening too.
const UMS = MARKS.filter(m => m.name === "um"), DAYS = MARKS.find(m => m.name === "days");
const CLEANED = [[0, UMS[0].start], [UMS[0].end, DAYS.end + 0.25], [UMS[1].start - 0.2, UMS[1].start], [UMS[1].end, LENGTH]];
const BY_HAND = [[0, 0.05], [MARKS[0].end + 0.05, CLEANED[0][1]], ...CLEANED.slice(1)];

test("Edit Video's two cases want different videos: a cleanup keeps every sentence, a cut by hand loses one", () => {
  const check = (kept, c) => videoProblems(video(kept, { length: LENGTH }), video([[0, LENGTH]], { length: LENGTH }), editSpans(MARKS, c.edit)).join("; ");
  assert.equal(check(CLEANED, FIRST), "");
  assert.equal(check(BY_HAND, SECOND), "");
  // Neither passes for the other, so the cleanup cannot stand in for the deletion.
  assert.equal(check(BY_HAND, FIRST), "part of opening is missing");
  assert.equal(check(CLEANED, SECOND), "opening is still in the video");
  // Doing half the job, or none of it, fails: --keep-pauses, --keep-fillers and a plain copy.
  assert.match(check([[0, UMS[0].start], [UMS[0].end, UMS[1].start], [UMS[1].end, LENGTH]], FIRST), /^the pause still lasts [\d.]+ s$/);
  assert.match(check([[0, DAYS.end + 0.25], [UMS[1].start - 0.2, LENGTH]], FIRST), /^um is still in the video; um is still in the video$/);
  assert.match(check([[0, LENGTH]], FIRST), /um is still in the video.*the pause still lasts/);
  // Every part of the input is either gone or kept, so nothing can vanish unnoticed.
  for (const c of [FIRST, SECOND]) assert.deepEqual([...c.edit.gone, ...c.edit.kept].sort(), [...new Set(MARKS.map(m => m.name))].sort(), c.id);
  assert.equal(FIRST.edit.cuts.fillers, UMS.length);
});

test("a command's report on its edited video has to match the file it saved", () => {
  const bytes = Buffer.from("edited"), edited = { duration: 7.8 }, original = { duration: 11.14 }, input = "/in/edit-video.mp4", out = "/out/cli.mp4";
  const good = { tool: "edit-video", inputPath: input, path: out, durationSec: 7.77, originalDurationSec: 11.137, removedSec: 3.367,
    fillerCuts: 2, pauseCuts: 1, held: 0, bytes: bytes.length, sha256: sha256(bytes) };
  const check = change => reportProblems({ ...good, ...change }, { input, out, bytes, edited, original, cuts: FIRST.edit.cuts });
  assert.deepEqual(check({}), []);
  assert.deepEqual(check({ held: 1 }), [], "a cut held back is reported, not wrong");
  const wrong = { tool: "clean-audio", inputPath: "/in/other.mp4", path: "/out/other.mp4", originalDurationSec: 10, durationSec: 11.137, removedSec: 0,
    fillerCuts: 1, pauseCuts: 0, held: -1, bytes: 1, sha256: "0".repeat(64) };
  assert.deepEqual(Object.keys(wrong).sort(), Object.keys(good).sort(), "every field is checked");
  for (const [field, value] of Object.entries(wrong)) {
    const pattern = new RegExp(`^the result's ${field} is wrong`);
    assert.ok(check({ [field]: value }).some(p => pattern.test(p)), field);
    assert.ok(check({ [field]: undefined }).some(p => pattern.test(p)), field + " missing");
  }
});

test("a vertical copy has to be an undistorted cut of the original around the person", () => {
  const { framing } = PARITY_CASES["reframe-video"];
  // A picture without repeats: 320 x 180, and the part of it a 9:16 cut shows.
  const wide = { width: 320, height: 180, gray: Uint8Array.from({ length: 320 * 180 }, (_, i) => ((i % 320) * 7 + ((i / 320) | 0) * 13 + ((i % 320) ** 2 >> 5)) % 256) };
  const cut = (at, scale = 1) => ({ width: 101, height: 180, gray: Uint8Array.from({ length: 101 * 180 }, (_, i) => wide.gray[((i / 101) | 0) * 320 + at + Math.floor((i % 101) * scale)]) });
  const right = cropOf(wide, cut(100));
  assert.deepEqual([right.middle, right.error], [150.5 / 320, 0]);
  const original = { tracks: "2 h264 640 360 aac 48000 2", duration: 8, samples: new Int16Array(128000), times: [0, 4, 7.97] };
  const made = { ...original, tracks: "2 h264 720 1280 aac 48000 2" };
  const check = (crops, change) => framingProblems({ ...made, ...change }, original, crops, framing).join("; ");
  assert.equal(check([right]), "");
  assert.match(check([cropOf(wide, cut(0))]), /^the framing misses the person \(0\.16 across\)$/);
  assert.match(check([cropOf(wide, cut(0, 3.1))]), /not an undistorted part/, "a squeezed picture");
  assert.match(check([right], { tracks: original.tracks }), /it is 640x360, not 720x1280/);
  assert.match(check([right], { duration: 5 }), /it lasts 5 s and the original 8 s/);
  assert.match(check([right], { samples: new Int16Array(16000) }), /do not cover the same time/);

  const bytes = Buffer.from("tall"), input = "/in/reframe-video.mp4", out = "/out/cli.mp4";
  const good = { tool: "reframe-video", inputPath: input, path: out, width: 720, height: 1280, originalWidth: 640, originalHeight: 360, durationSec: 8,
    shots: 1, speakerCuts: 0, layout: "follow", wholePictureScenes: 0, analysisCached: false, bytes: bytes.length, sha256: sha256(bytes) };
  const report = change => reframeReportProblems({ ...good, ...change }, { input, out, bytes, made, original });
  assert.deepEqual(report({}), []);
  for (const field of Object.keys(good).filter(field => field !== "analysisCached")) for (const value of [undefined, "other", -1])
    assert.ok(report({ [field]: value }).some(p => p.startsWith(`the result's ${field} is wrong`)), `${field}: ${value}`);
  for (const analysisCached of [true, undefined]) assert.match(report({ analysisCached }).join(), /reused an earlier analysis/);
});

test("caption references must be exact and every normal export must preserve timing, sound and frame quality", async () => {
  const c = PARITY_CASES["add-captions"];
  assert.ok(c.softwareReference && c.encoder);
  for (const pair of pairsOf(c.surfaces)) {
    assert.equal(limitFor(c.id, pair, "pixel_mae"), 0);
    assert.equal(limitFor(c.id, pair, "encoder_input_equal"), 1);
    assert.equal(limitFor(c.id, pair, "default_export_ok"), 1);
  }
  const samples = new Int16Array([0, 1, 2]);
  const video = { times: [0, 0.5], tracks: "2 h264 640 360 aac 48000 2", duration: 1, samples };
  const frames = [0, 500000].map(at => ({ at, duration: 500000, options: "{}", width: 640, height: 360, sha256: "a" }));
  const ref = { video, encoder: { encoders: [{ settings: ['{"bitrate":600000}'], frames }] } };
  const check = async (normal, values = [Infinity, 44]) => (await checkDefaultExport(ref, normal, async () => values)).ok;
  assert.equal(await check(ref), true);
  assert.equal(await check(ref, [Infinity, Infinity]), true);
  assert.equal(await check(undefined), false);
  assert.equal(await check({ video }), false);
  for (const values of [[44], [44, 44, 44], [Infinity, 39.99], [NaN, 44]]) assert.equal(await check(ref, values), false);
  for (const change of [{ times: [0, 0.51] }, { samples: new Int16Array([0, 1, 1]) }, { tracks: "2 h264 320 180 aac 48000 2" }, { duration: 1.01 }])
    assert.equal(await check({ ...ref, video: { ...video, ...change } }), false);
  const other = structuredClone(ref);
  other.encoder.encoders[0].frames[1].sha256 = "b";
  assert.equal(sameEncoderInput(ref, other), 0, "even one changed reference frame fails");
  assert.equal(await check(other), true, "software and accelerated renderers can draw letters differently");
  other.encoder.encoders[0].settings = ['{"bitrate":599999}'];
  assert.equal(await check(other), false);
});

test("a vertical copy is exact in what the encoder gets and in what it saves", async () => {
  const c = PARITY_CASES["reframe-video"], settings = ['{"bitrateMode":"quantizer","codec":"avc1.64001f"}'];
  const saved = (encoder, gray = 100) => ({ type: "video", sha: String(gray), encoder,
    video: { tracks: "2 h264 720 1280 aac 48000 2", duration: 1, times: [0, 0.5], frames: Buffer.alloc(30, gray), samples: new Int16Array(9) } });
  const frame = (sha256, change) => ({ at: 0, duration: 500000, width: 720, height: 1280, options: '{"avc":{"quantizer":24}}', sha256, ...change });
  const first = frame("a"), second = frame("b", { at: 500000 });
  // What the tool encodes first, to see whether H.264 follows a chosen quality: random dots, never the same twice.
  const dots = (quantizer = 20, change) => ({ settings: ['{"bitrateMode":"quantizer","codec":"avc1.640028"}'],
    frames: [frame(Math.random().toString(), { duration: null, options: `{"keyFrame":true,"avc":{"quantizer":${quantizer}}}`, ...change })] });
  const record = (frames = [first, second], { tests = [dots(20), dots(44)], ...change } = {}) => ({ encoders: [...tests, { settings, frames, ...change }] });
  const failing = async (a, b) => Object.entries(await fieldDiff(a, b, { encoder: c.encoder })).filter(([field, value]) => {
    const limit = limitFor(c.id, "web:panel", field);
    return limit != null && (field.endsWith("_equal") ? value < limit : value > limit);
  }).map(([field]) => field);
  assert.deepEqual(await failing(saved(record()), saved(record())), [], "only the random dots differ");
  assert.deepEqual(await failing(saved(record()), saved(record(), 101)), ["pixel_mae"], "the same frames in, and another picture out");
  for (const [what, other] of Object.entries({
    "another picture": record([first, frame("c", { at: 500000 })]),
    "another time": record([first, frame("b", { at: 500001 })]),
    "another quality for one frame": record([first, { ...second, options: '{"avc":{"quantizer":25}}' }]),
    "another setting": record(undefined, { settings: ['{"bitrate":700000,"codec":"avc1.64001f"}'] }),
    "a frame that could not be read": record([first, null]),
    "fewer frames than the file": record([first]),
    "no quality test": record(undefined, { tests: [] }),
    "one quality test": record(undefined, { tests: [dots(20)] }),
    "a quality test at another quality": record(undefined, { tests: [dots(20), dots(40)] }),
    "a quality test with other settings": record(undefined, { tests: [dots(20), { ...dots(44), settings: ["{}"] }] }),
    "a quality test that could not be read": record(undefined, { tests: [dots(20), { ...dots(44), frames: [null] }] }),
    "a picture with a length, in an encoder of its own": record(undefined, { tests: [dots(20), dots(44), dots(20, { duration: 500000 })] }),
    "a second try at saving": record(undefined, { tests: [dots(20), dots(44), { settings, frames: [first, second] }] }),
    "no record": null,
  })) {
    assert.deepEqual(await failing(saved(record()), saved(other)), ["encoder_input_equal"], what);
    assert.deepEqual(await failing(saved(other), saved(record())), ["encoder_input_equal"], what + ", the other way round");
  }
  for (const broken of [null, {}, { encoders: [] }, { encoders: [dots(20), dots(44)] }, record([]), record([first]), record([first, null]), record(undefined, { settings: [] }),
    { encoders: [null] }, record([{}, {}]), record([first, { ...second, sha256: undefined }]),
    record(undefined, { tests: [{ settings, frames: [first, second] }] })])
    assert.equal(sameEncoderInput(saved(broken), saved(broken)), 0, "two broken records are not equal");

  for (const id of ["reframe-video", "edit-video"]) for (const pair of ["web:panel", "web:cli"]) assert.equal(limitFor(id, pair, "pixel_mae"), 0);
  assert.ok(c.cli({ input: "a.mp4", out: "b.mp4" }).includes("--no-analysis-cache"));
  assert.match(recordEnv({ NODE_OPTIONS: "--no-warnings" }, "/out/cli.encoder.json").NODE_OPTIONS, /^--no-warnings --import=file:.*\/scripts\/parity\/encoder\.mjs$/);
});

test("the encoder record holds every setting, option, time and pixel, and passes them on unchanged", async t => {
  const passed = [];
  globalThis.VideoEncoder = class { configure(config) { passed.push(config); } encode(frame, options) { passed.push(frame, options); } };
  t.after(() => { delete globalThis.VideoEncoder; delete globalThis.parityEncoder; });
  const frame = (pixel, timestamp = 0) => ({ timestamp, duration: 40, displayWidth: 2, displayHeight: 2, allocationSize: () => 16,
    async copyTo(out) { if (pixel === null) throw Error("unreadable"); out.fill(pixel); }, clone() { return this; }, close() {} });
  const plain = Object.getOwnPropertyDescriptors(VideoEncoder.prototype);
  const record = async (...encoders) => {
    Object.defineProperties(VideoEncoder.prototype, plain);
    watchEncoder();
    for (const [config, shown, options] of encoders) {
      const encoder = new VideoEncoder();
      encoder.configure(config);
      encoder.encode(shown, options);
    }
    return JSON.stringify(await globalThis.parityEncoder());
  };
  const config = { codec: "avc1.64001f", avc: { format: "avc" } }, first = frame(1), options = { avc: { quantizer: 24 } }, usual = await record([config, first, options]);
  assert.deepEqual(passed, [config, first, options]);
  assert.equal(passed[2], options, "the very same options, not a copy");
  assert.equal(await record([config, frame(1), { avc: { quantizer: 24 } }]), usual);
  for (const other of [[{ ...config, avc: { format: "annexb" } }, frame(1), options], [config, frame(2), options], [config, frame(1, 1), options],
    [config, frame(1), { ...options, keyFrame: true }], [config, frame(1), { avc: { quantizer: 25 } }], [config, frame(1)]])
    assert.notEqual(await record(other), usual);
  assert.deepEqual(JSON.parse(await record([config, frame(null)])).encoders[0].frames, [null], "an unreadable frame leaves a hole");
  assert.deepEqual(JSON.parse(await record([config, frame(1)], [config, frame(2)])).encoders.map(({ frames }) => frames.length), [1, 1], "each encoder has its own list");
});

test("the package runs the automatic cleanup with its defaults, and a wrong video is a problem even when it was saved", async () => {
  const dir = tmp(), inputs = "/in", out = join(dir, "local-mcp.mp4"), json = { path: out }, calls = [];
  assert.deepEqual(FIRST.cli({ input: "a.mp4", out: "b.mp4" }), ["edit-video", "a.mp4", "-o", "b.mp4"]);
  const mcp = { call: async (...args) => { calls.push(args); writeFileSync(out, "saved"); return json; } };
  const run = check => runPackage(FIRST, "local-mcp", { inputs, dir, mcp, check });
  const seen = await run(async (...args) => { calls.push(args); return ["um is still in the video"]; });
  assert.deepEqual(calls[0], ["edit_video", { inputPath: "/in/edit-video.mp4", outputPath: out }, FIRST.timeout]);
  assert.deepEqual(calls[1], [FIRST, out, inputs, json], "the check gets the saved file and what the call reported");
  assert.deepEqual([seen.file, seen.problems], [out, ["um is still in the video"]]);
  assert.equal(readFileSync(out, "utf8"), "saved", "kept for the comparison");
  assert.deepEqual((await run(async () => { throw Error("no such file"); })).problems, ["it could not be checked: no such file"]);
});

test("compare: videos by tracks, frames, picture and sound, and only the saved bytes may differ", async () => {
  const hear = async r => r.words, result = (sha, v, words = "The launch is on track") => ({ type: "video", sha, bytes: words, video: v, words });
  const a = result("a", video([[0, 2]])), diff = b => fieldDiff(a, b, { hear });
  const same = { hash_equal: 0, tracks_equal: 1, duration_diff_ms: 0, frames_diff: 0, pixel_mae: 0, pcm_mae: 0, heard_wer: 0 };
  assert.deepEqual(await diff(result("b", video([[0, 2]]))), same);
  const other = await diff(result("b", { ...video([[0, 1.5]]), tracks: "2 vp9 640 360 opus 48000 2" }, "The launch is on"));
  assert.deepEqual([other.tracks_equal, other.duration_diff_ms, other.frames_diff], [0, 500, 15]);
  assert.ok(other.heard_wer > 0);
  assert.ok((await diff(result("b", video([[2, 4]])))).pixel_mae > 0);
  // Every surface runs the same code in Chrome, the package's too, so each field is held to exact.
  for (const c of [FIRST, SECOND]) for (const pair of pairsOf(c.surfaces)) for (const [field, value] of Object.entries(same))
    assert.equal(limitFor(c.id, pair, field), field === "hash_equal" ? null : value, c.id + " " + pair + " " + field);
  // A file that does not open is a missing result, never a match.
  const broken = await compareCase({ tool: "edit-video", surfaces: ["web", "panel"] }, results({ "web.mp4": "not a video", "panel.mp4": "not a video" }));
  assert.deepEqual(broken.pairs.map(p => [p.match, p.missing.length]), [[null, 2]]);
});

test("the second cases bring what the short ones cannot show", async () => {
  // Several sentences, so a surface that cuts a script elsewhere sounds different.
  assert.ok(VOICE_SCRIPT.match(/[.?!]/g).length >= 5 && VOICE_SCRIPT.length > 220);
  assert.notEqual(SECOND_CASES.voice.input.voice, PARITY_CASES.voice.input.voice);
  // A compressed recording at another rate, so every surface decodes and resamples.
  assert.equal(SECOND_CASES.transcribe.input.file, "recording.mp3");
  assert.equal(SECOND_CASES["clean-audio"].input.file, "recording-mono.mp3");
  const p = await plan({ tools: ["voice", "cutout"] });
  const noDirectory = SURFACES.filter(s => s !== "directory");
  assert.deepEqual(p.cases.map(c => c.id + " " + c.surfaces.join(",")).sort(), ["cutout", "voice", "voice+second"].map(id => id + " " + noDirectory.join(",")));
  assert.deepEqual((await plan({ tools: ["voice"], variants: ["second"] })).cases.map(c => c.id), ["voice+second"]);
  // Edit Video's cleanup runs everywhere. Its cut by hand never reaches the package.
  const video = async options => (await plan({ tools: ["edit-video"], ...options })).cases.map(c => c.id + " " + c.surfaces.join(","));
  assert.deepEqual(await video(), ["edit-video " + noDirectory.join(","), "edit-video+second web,panel"]);
  assert.deepEqual(await video({ surfaces: ["cli", "local-mcp"] }), ["edit-video cli,local-mcp"]);
  assert.deepEqual((await plan({ tools: ["upscale"] })).cases.map(c => c.surfaces.join(",")), [noDirectory.join(",")]);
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
  const scratch = tmp(), previous = process.env.QA_RUN;
  process.env.QA_RUN = "qaparity12";
  t.after(() => {
    rmSync(scratch, { recursive: true, force: true });
    if (previous === undefined) delete process.env.QA_RUN;
    else process.env.QA_RUN = previous;
  });
  const run = async (args, runner) => {
    const said = [], records = [];
    const archive = tmp();
    t.after(() => rmSync(archive, { recursive: true, force: true }));
    const code = await main(["--port", "9399", ...args], { scratch, archive, log: s => said.push(s), write: (_, r) => records.push(...r), run: runner });
    return { code, said: said.join(""), records };
  };
  // The browser run fails before any surface saves a file.
  const failed = await run(["--tools", "cutout"], async (p, { dir }) => { mkdirSync(dir, { recursive: true }); return true; });
  assert.equal(failed.code, 1);
  assert.equal(JSON.parse(readFileSync(join(scratch, "parity-9399/report.json"))).run_id, process.env.QA_RUN);
  assert.match(failed.said, /cutout +web:panel +FAILED \(no result from web, panel\)/);
  assert.equal(failed.records.find(r => r.metric === "pairs_failed").value, 6);
  assert.ok(failed.records.some(r => r.check === "parity.partial"), "never release evidence");
  // Cutout has no second case, and one surface compares with nothing.
  for (const args of [["--tools", "cutout", "--variants", "second"], ["--tools", "cutout", "--surfaces", "cli"], ["--tools", "upscale", "--surfaces", "web"]]) {
    const none = await run(args, () => assert.fail("nothing to run"));
    assert.equal(none.code, 2);
    assert.match(none.said, /No case has two surfaces to compare/);
  }
});

test("a transcript's words are compared, not the website's start times", async () => {
  const c = { ...SECOND_CASES.transcribe, surfaces: ["web", "cli"] };
  const web = "[00:00] The boat leaves at noon.\n\n[00:24] It is back [by] nine.\n";
  assert.equal((await compareCase(c, results({ "web.txt": web, "cli.txt": "The boat leaves at noon. It is back [by] nine." }))).pairs[0].match, 1);
  assert.equal((await compareCase(c, results({ "web.txt": web, "cli.txt": "The boat leaves at noon. It is back by nine." }))).pairs[0].match, 0);
});

test("every package parity case builds valid CLI and MCP arguments whose explicit outputs stay inside the parity dir", () => {
  const ext = { wav: ".wav", png: ".png", text: ".txt", json: ".json", video: ".mp4" };
  const dir = tmp();
  for (const c of Object.values(VARIANTS).flatMap(Object.values)) {
    const input = c.input.file ? join(dir, c.input.file) : null;
    if (c.surfaces.includes("cli")) {
      const out = c.output === "text" ? undefined : join(dir, "cli" + ext[c.output]);
      assert.doesNotThrow(() => validateCliArgs(c.cli({ input, out }), dir), `${c.id} cli`);
    }
    if (c.surfaces.includes("local-mcp")) {
      const out = c.output === "text" ? undefined : join(dir, "local-mcp" + ext[c.output]);
      assert.doesNotThrow(() => validateMcpCall(c.mcp({ input, out }), dir), `${c.id} local-mcp`);
    }
  }
  assert.throws(() => validateCliArgs(["find-moments", "/in/a.mp4", "-o", undefined], dir), /Invalid CLI args/);
  assert.throws(() => validateCliArgs(["find-moments", "/in/a.mp4", "-o", "undefined.json"], dir), /outside parity dir/);
  assert.throws(() => validateMcpCall(["identify_speakers", { inputPath: "/in/a.wav", outputPath: undefined }], dir), /Undefined MCP arg/);
  assert.throws(() => validateMcpCall(["identify_speakers", { inputPath: "/in/a.wav", outputPath: "/tmp/outside.json" }], dir), /outside parity dir/);
  assert.throws(() => assertPathInside(dir, join(dir, "../escape.json"), "test"), /outside parity dir/);
});

test("runPackage writes JSON outputs inside the parity dir and refuses a reported path outside it", async () => {
  const dir = tmp(), inputs = "/in", out = join(dir, "local-mcp.json");
  const payload = JSON.stringify({
    durationSec: 4.7, speakerCount: 1, transcriptAligned: false,
    speakers: [{ id: "speaker_1", label: "Speaker 1", speakingSec: 2, share: 1, turnCount: 1, sampleStartSec: 0.2, sampleEndSec: 2.2 }],
    turns: [{ id: "turn_1", speakerId: "speaker_1", speaker: "Speaker 1", start: 0.2, end: 2.2, durationSec: 2, overlap: false }],
  });
  const mcp = { call: async (_name, args) => { writeFileSync(args.outputPath, payload); return { tool: "identify-speakers", path: args.outputPath, bytes: Buffer.byteLength(payload), sha256: sha256(Buffer.from(payload)) }; } };
  const ok = await runPackage(PARITY_CASES["identify-speakers"], "local-mcp", { inputs, dir, mcp });
  assert.deepEqual([ok.file, ok.problems], [out, []]);
  const escaped = { call: async () => ({ tool: "identify-speakers", path: join(dir, "../undefined.json") }) };
  await assert.rejects(runPackage(PARITY_CASES["identify-speakers"], "local-mcp", { inputs, dir, mcp: escaped }), /outside parity dir/);
});

test("compare: structured JSON results for find-moments and identify-speakers enforce exact semantic parity", async () => {
  const fmWeb = {
    tool: "find-moments", source: "find-moments.mp4", mode: "highlights", durationSec: 9, sampledFrames: 9,
    moments: [{ rank: 1, start: 4.5, end: 8.5, peakSec: 6.5, score: 1.407, confidence: "high", reason: "Scene shift" }],
    chapters: "0:04 Scene shift",
  };
  const fmCli = {
    tool: "find-moments", inputPath: "/in/find-moments.mp4", outputPath: "/out/cli.json", mode: "highlights", query: null,
    durationSec: 9, fps: 1, sampledFrames: 9, matchCount: 1, topScore: 1.407,
    moments: [{ rank: 1, start: 4.5, end: 8.5, peakSec: 6.5, score: 1.407, confidence: "high", reason: "Scene shift" }],
    exportedClips: [], thumbnails: [], indexCached: false, chapters: "0:04 Scene shift",
  };
  const fmMcp = { ...fmCli, outputPath: "/out/local-mcp.json" };
  const fmDiff = { ...fmCli, moments: [{ ...fmCli.moments[0], score: 1.244, confidence: "medium" }] };
  assert.deepEqual(canonicalJson("find-moments", fmWeb), canonicalJson("find-moments", fmCli));
  const fmOk = await compareCase({ tool: "find-moments", surfaces: ["web", "cli", "local-mcp"] }, results({
    "web.json": JSON.stringify(fmWeb), "cli.json": JSON.stringify(fmCli), "local-mcp.json": JSON.stringify(fmMcp),
  }));
  assert.deepEqual(fmOk.pairs.map(p => p.match), [1, 1, 1]);
  const fmBad = await compareCase({ tool: "find-moments", surfaces: ["web", "cli"] }, results({
    "web.json": JSON.stringify(fmWeb), "cli.json": JSON.stringify(fmDiff),
  }));
  assert.equal(fmBad.pairs[0].match, 0);
  assert.equal(fmBad.pairs[0].fields.score_diff, 0.163);
  assert.deepEqual(fmBad.pairs[0].failing.sort(), ["json_equal", "score_diff"]);

  const isWeb = {
    durationSec: 4.735, speakerCount: 1, transcriptAligned: false,
    speakers: [{ id: "speaker_1", label: "Speaker 1", speakingSec: 2.96, share: 1, turnCount: 2, sampleStartSec: 0.29, sampleEndSec: 2.08 }],
    turns: [
      { id: "turn_1", speakerId: "speaker_1", speaker: "Speaker 1", start: 0.29, end: 2.08, durationSec: 1.79, overlap: false },
      { id: "turn_2", speakerId: "speaker_1", speaker: "Speaker 1", start: 2.96, end: 4.13, durationSec: 1.17, overlap: false },
    ],
  };
  const isCli = {
    ...isWeb,
    speakers: [{ ...isWeb.speakers[0], speakingSec: 2.95 }],
    turns: [isWeb.turns[0], { ...isWeb.turns[1], start: 2.97, durationSec: 1.16 }],
  };
  const isBad = await compareCase({ tool: "identify-speakers", surfaces: ["web", "cli"] }, results({
    "web.json": JSON.stringify(isWeb), "cli.json": JSON.stringify(isCli),
  }));
  assert.equal(isBad.pairs[0].match, 0);
  assert.equal(isBad.pairs[0].fields.timing_diff_ms, 10);
  assert.deepEqual(isBad.pairs[0].failing.sort(), ["json_equal", "timing_diff_ms"]);

  // Corrupt JSON is a missing result, never a match, and valid score records emit cleanly.
  const corrupt = await compareCase({ tool: "identify-speakers", surfaces: ["web", "cli"] }, results({
    "web.json": "{bad", "cli.json": JSON.stringify(isCli),
  }));
  assert.deepEqual(corrupt.pairs[0].missing, ["web"]);
  assert.equal(corrupt.pairs[0].match, null);
  const records = parityScores({ cases: [fmOk, fmBad, isBad] }, { git });
  assert.ok(records.some(r => r.check === "parity.find-moments" && r.metric === "web:cli.score_diff"));
  assert.ok(records.some(r => r.check === "parity.identify-speakers" && r.metric === "web:cli.timing_diff_ms"));
});

test("compare: stereo WAV duration_diff_ms divides by channels as well as sample rate", async () => {
  const { encodeStereoWav } = await import("../src/tools/remove-music/core.js");
  const wav = frames => Buffer.from(encodeStereoWav(new Float32Array(frames).fill(0.1), new Float32Array(frames).fill(0.1), 44100));
  const diff = await fieldDiff(
    { type: "wav", sha: "a", bytes: wav(44100) },
    { type: "wav", sha: "b", bytes: wav(44101) },
  );
  assert.equal(diff.rate_equal, 1);
  assert.ok(Math.abs(diff.duration_diff_ms - 1000 / 44100) < 1e-9);
});

test("output validators for find-moments, identify-speakers and remove-music catch broken files and bad receipts", async () => {
  const { encodeStereoWav } = await import("../src/tools/remove-music/core.js");
  const dir = tmp();

  const fmFile = join(dir, "fm.json");
  const fmBytes = Buffer.from(JSON.stringify({
    tool: "find-moments", mode: "highlights", durationSec: 9, sampledFrames: 9,
    moments: [{ rank: 1, start: 4.5, end: 8.5, peakSec: 6.5, score: 1.2, confidence: "medium", reason: "Scene shift" }],
  }));
  writeFileSync(fmFile, fmBytes);
  assert.deepEqual(await findMomentsProblems(fmFile, { tool: "find-moments", bytes: fmBytes.length, sha256: sha256(fmBytes), indexCached: false }), []);
  assert.ok((await findMomentsProblems(fmFile, { tool: "find-moments", bytes: 1, sha256: "0", indexCached: true })).length >= 3);

  const isFile = join(dir, "is.json");
  const isBytes = Buffer.from(JSON.stringify({
    durationSec: 4.7, speakerCount: 1,
    speakers: [{ id: "speaker_1", label: "Speaker 1" }],
    turns: [{ id: "turn_1", speakerId: "speaker_1", start: 0.2, end: 2.0 }],
  }));
  writeFileSync(isFile, isBytes);
  assert.deepEqual(await identifySpeakersProblems(isFile, { tool: "identify-speakers", bytes: isBytes.length, sha256: sha256(isBytes) }), []);
  writeFileSync(isFile, JSON.stringify({ durationSec: 4.7, speakerCount: 2, speakers: [{ id: "speaker_1" }], turns: [] }));
  assert.ok((await identifySpeakersProblems(isFile)).length >= 2);

  const rmFile = join(dir, "rm.wav");
  const l = Float32Array.from({ length: 88200 }, (_, i) => 0.2 * Math.sin(i / 20));
  const rmBytes = Buffer.from(encodeStereoWav(l, l, 44100));
  writeFileSync(rmFile, rmBytes);
  assert.deepEqual(await removeMusicProblems(rmFile, { tool: "remove-music", bytes: rmBytes.length, sha256: sha256(rmBytes), sampleRate: 44100, channels: 2 }), []);
  writeFileSync(rmFile, Buffer.from(encodeStereoWav(new Float32Array(88200), new Float32Array(88200), 44100)));
  assert.match((await removeMusicProblems(rmFile)).join("; "), /silent/);
});

test("remove-music parity input uses a pinned saved external WAV and fails closed when missing or altered", async (t) => {
  const inputsSrc = readFileSync(new URL("../scripts/parity/inputs.mjs", import.meta.url), "utf8");
  assert.ok(!inputsSrc.includes("synthesizeMusicBedStereo"), "parity inputs.mjs must not synthesize music");

  const pin = PINNED_EXTERNAL_INPUTS["remove-music.wav"];
  assert.equal(pin.env, "TOOLDRAWER_PARITY_MEDIA_DIR");
  assert.equal(pin.filename, "remove-music-44k.wav");
  assert.match(pin.sha256, /^[a-f0-9]{64}$/);
  assert.equal(pin.bytes, 882044);
  assert.equal(pin.sampleRate, 44100);
  assert.equal(pin.channels, 2);

  // Missing env var fails closed.
  await assert.rejects(
    resolvePinnedExternalInput("remove-music.wav", { env: {} }),
    /Missing required external parity fixture for remove-music\.wav/,
  );

  // Missing file in configured directory fails closed.
  const mediaDir = tmp();
  t.after(() => {
    rmSync(mediaDir, { recursive: true, force: true });
  });
  await assert.rejects(
    resolvePinnedExternalInput("remove-music.wav", { env: { TOOLDRAWER_PARITY_MEDIA_DIR: mediaDir } }),
    /Missing pinned parity fixture remove-music-44k\.wav/,
  );

  // Wrong byte length and wrong SHA-256 fail closed.
  const badPath = join(mediaDir, "remove-music-44k.wav");
  writeFileSync(badPath, Buffer.from("short"));
  await assert.rejects(
    resolvePinnedExternalInput("remove-music.wav", { env: { TOOLDRAWER_PARITY_MEDIA_DIR: mediaDir } }),
    /Byte length mismatch/,
  );

  writeFileSync(badPath, Buffer.alloc(pin.bytes));
  await assert.rejects(
    buildInputs(["remove-music.wav"], mediaDir, { env: { TOOLDRAWER_PARITY_MEDIA_DIR: mediaDir } }),
    /SHA-256 mismatch/,
  );
  assert.ok(!existsSync(join(mediaDir, "remove-music.wav")));
});
