// Offline controls for the evidence reader. These partial runs never qualify as release proof.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFile, cp, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { wavBytes } from "../scripts/parity/media.mjs";
import { stereoCleanup } from "../scripts/parity/stereo.mjs";
import { auditFailure, auditManifest, auditRun, outputRequirements, saveFailure } from "../scripts/proof/output-audit.mjs";
import { PARITY_CASES, VARIANTS, pairsOf } from "../scripts/parity/cases.mjs";
import { compareCase } from "../scripts/parity/compare.mjs";
import { surfaceMatrix, surfacesOf } from "../scripts/parity/inventory.mjs";
import { checkPhotoPair, referenceFor, pngDiff } from "../scripts/parity/photos.mjs";
import reference from "../scripts/parity/upscale-reference.json" with { type: "json" };
import { sha256, sharp } from "../scripts/parity/media.mjs";

const expected = { commit: "a".repeat(40), runId: "audit12345" };
const reportFor = (...cases) => ({ partial: false, dirty: false, at: "2026-01-01T00:00:00.000Z",
  run_id: expected.runId, commit: expected.commit, port: 12345, cases });
const issues = report => auditManifest(report, expected).issues;

test("the inventory determines coverage, including surfaces left out of every comparison", () => {
  const matrix = surfaceMatrix(), result = outputRequirements();
  assert.equal(result.tools, matrix.length);
  assert.equal(result.surfaces, matrix.flatMap(surfacesOf).length);
  const groups = Object.values(VARIANTS).flatMap(group => Object.values(group));
  assert.deepEqual(result.cases, groups);
  assert.equal(auditManifest(null).expectedPairs, groups.flatMap(c => pairsOf(c.surfaces)).length);
  assert.equal(auditManifest(null).expectedOutputs, groups.flatMap(c => c.surfaces).length);
  const extra = { tool: "example", surfaces: { web: "/example", panel: "example" } };
  const gaps = outputRequirements([...matrix, extra]).issues;
  assert.ok(gaps.includes("example missing first case"));
  assert.ok(gaps.includes("example uncovered surface panel"));
  const first = { ...PARITY_CASES, example: { ...extra, id: "example", variant: "first", output: "text",
    surfaces: ["web", "panel"], leftOut: { cli: "different output" } } };
  extra.surfaces.cli = "example";
  const added = outputRequirements([...matrix, extra], { ...VARIANTS, first });
  assert.deepEqual(added.issues.filter(s => s.startsWith("example")), ["example uncovered surface cli"]);
  assert.ok(!added.issues.includes("edit-video uncovered surface cli"));
});

test("a clean run must identify the intended revision and run, even if all its rows claim success", () => {
  const base = reportFor();
  for (const [change, issue] of [
    [{ partial: true }, "partial or unconfirmed run"], [{ dirty: "false" }, "dirty or unconfirmed checkout"],
    [{ commit: "b".repeat(40) }, "stale or missing commit"], [{ run_id: "other12345" }, "wrong or missing run id"],
    [{ at: "2026-02-31T00:00:00.000Z" }, "invalid start time"], [{ skipped: 1 }, "skipped or failed evidence"],
    [{ cases: [null, { id: "unknown" }] }, "case unexpected"],
  ]) {
    assert.ok(!issues(base).includes(issue));
    assert.ok(issues({ ...base, ...change }).includes(issue), issue);
  }
  assert.ok(issues(base).includes("case missing voice+second"));
  assert.ok(issues(null).includes("case invalid list"));
});

const sample = new URL("../public/examples/podcast.txt", import.meta.url);
const other = new URL("../docs/demos/files/voice-memo-script.txt", import.meta.url);
const textRun = async t => savedRun(t, PARITY_CASES.transcribe, ".txt", await readFile(sample));
const stereoRun = t => savedRun(t, VARIANTS.stereo["clean-audio"], ".wav",
  stereoCleanup(Float32Array.from({ length: 48000 * 3 }, (_, i) => 0.3 * Math.sin(i / 7))));

async function savedRun(t, c, ext, bytes) {
  const root = await mkdtemp(join(tmpdir(), "output-audit-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, "out", c.id);
  await mkdir(dir, { recursive: true });
  for (const s of c.surfaces) {
    await writeFile(join(dir, s + ext), bytes);
    if (["web", "panel", "directory"].includes(s))
      await writeFile(join(dir, s + ".meta.json"), JSON.stringify({ ms: 1, ext }));
  }
  const row = await compareCase(c, dir);
  const report = reportFor(row), file = join(root, "report.json");
  const plan = join(root, "plan.json");
  const mcp = Object.fromEntries(surfaceMatrix().map(r => [r.tool, r.surfaces.panel ?? r.surfaces.directory]));
  await writeFile(plan, JSON.stringify({ cases: [{ id: c.id, tool: c.tool, surfaces: c.surfaces, variant: c.variant }], mcp }));
  await writeFile(file, JSON.stringify(report));
  for (const name of await readdir(dir)) await utimes(join(dir, name), 1770000000, 1770000000);
  await utimes(plan, 1770000000, 1770000000);
  await utimes(file, 1770000010, 1770000010);
  return { report, root, dir, file, plan };
}

test("the stereo audit accepts and replays both saved channels", async t => {
  const { report, file } = await stereoRun(t);
  assert.equal(report.cases[0].pairs[0].fields.stereo_ok, 1);
  const result = await auditRun(file, expected);
  assert.deepEqual(result.issues.filter(s => s.includes("clean-audio+stereo")), []);
  assert.equal(result.replayedCases, 1);
});

test("mono cleanup still replays without a stereo measurement", async t => {
  const { file } = await savedRun(t, PARITY_CASES["clean-audio"], ".wav", wavBytes([0, 0.3, -0.3, 0], 48000));
  const result = await auditRun(file, expected);
  assert.deepEqual(result.issues.filter(s => s.startsWith("clean-audio ")), []);
  assert.equal(result.replayedCases, 1);
});

test("a claimed stereo match requires a present, passing stereo_ok measurement", async t => {
  const { report } = await stereoRun(t);
  const missing = structuredClone(report);
  delete missing.cases[0].pairs[0].fields.stereo_ok;
  assert.ok(issues(missing).includes("clean-audio+stereo web:panel field missing stereo_ok"));
  for (const value of [0, 2, true, "1"]) {
    const invalid = structuredClone(report);
    invalid.cases[0].pairs[0].fields.stereo_ok = value;
    assert.ok(issues(invalid).includes("clean-audio+stereo web:panel invalid stereo_ok"));
  }
});

test("a passing stereo report cannot replace a missing panel save", async t => {
  const { dir, file } = await stereoRun(t);
  await rm(join(dir, "panel.wav"));
  const result = await auditRun(file, expected);
  assert.ok(result.issues.includes("clean-audio+stereo missing panel.wav"));
  assert.equal(result.replayedCases, 0);
});

test("a passing stereo report cannot hide two identical saves with duplicated channels", async t => {
  const { dir, file } = await stereoRun(t);
  const wav = await readFile(join(dir, "web.wav"));
  for (let i = 44; i < wav.length; i += 4) wav.writeInt16LE(wav.readInt16LE(i), i + 2);
  for (const name of ["web.wav", "panel.wav"]) {
    await writeFile(join(dir, name), wav);
    await utimes(join(dir, name), 1770000000, 1770000000);
  }
  const result = await auditRun(file, expected);
  assert.ok(result.issues.includes("clean-audio+stereo web:panel artifact mismatch"));
  assert.equal(result.replayedCases, 0);
});

test("missing, duplicate, skipped and contradictory rows fail for their own reasons", async t => {
  const { report } = await textRun(t);
  assert.ok(!issues(report).some(s => s.startsWith("transcribe ") || s.endsWith(" transcribe")));
  for (const [mutate, issue] of [
    [(r, rows) => rows.push(r), "case duplicate transcribe"],
    [r => r.variant = "second", "transcribe wrong tool or variant"],
    [r => r.tool = "voice", "transcribe wrong tool or variant"],
    [r => r.surfaces.shift(), "transcribe surface missing web"],
    [r => r.ran.shift(), "transcribe output missing web"],
    [r => r.ran.push("web"), "transcribe output duplicate web"],
    [r => r.ran.push("unknown"), "transcribe output unexpected"],
    [r => r.pairs.shift(), "transcribe pair missing web:panel"],
    [r => r.pairs.push(r.pairs[0]), "transcribe pair duplicate web:panel"],
    [r => r.pairs[0].status = "skipped", "skipped or failed evidence"],
    [r => r.pairs[0].match = true, "transcribe web:panel mismatch"],
    [r => r.pairs[0].missing = ["web"], "transcribe web:panel mismatch"],
    [r => r.pairs[0].failing = ["wer"], "transcribe web:panel mismatch"],
    [r => delete r.pairs[0].fields.wer, "transcribe web:panel field missing wer"],
    [r => r.pairs[0].fields.wer = 0.001, "transcribe web:panel invalid wer"],
    [r => r.pairs[0].fields.cer = null, "transcribe web:panel invalid cer"],
    [r => r.pairs[0].fields.hash_equal = 2, "transcribe web:panel invalid hash_equal"],
  ]) {
    const broken = structuredClone(report);
    mutate(broken.cases[0], broken.cases);
    assert.ok(issues(broken).includes(issue), issue);
  }
});

test("upscale audits require pixel error on every shared 4× grid and still enforce each reference", () => {
  const c = PARITY_CASES.upscale;
  const outputs = Object.fromEntries(c.surfaces.map(s => [s, {
    ...referenceFor(s, "cpu"), sizeMatch: true, pixelMatch: true, ...(["cli", "local-mcp"].includes(s) && { backend: "cpu" }),
  }]));
  const photos = { outputs, webDefault: { ...referenceFor("web"), backend: "wasm", size_equal: 1, pixel_mae: 0, ok: true } };
  const pixel = { width: 1, height: 1, rgba: Uint8Array.of(0, 0, 0, 255) };
  const pairs = pairsOf(c.surfaces).map(pair => {
    const [a, b] = pair.split(":");
    const fields = { hash_equal: 0, ...pngDiff(pixel, pixel) };
    const basis = checkPhotoPair(c.tool, photos, a, b, fields);
    return { pair, basis, fields, match: 1, failing: [] };
  });
  const report = reportFor({ tool: c.tool, id: c.id, variant: c.variant, surfaces: c.surfaces, ran: c.surfaces, photos, pairs });
  assert.deepEqual(issues(report).filter(s => s.startsWith("upscale ")), []);
  for (const { pair, fields } of pairs) {
    delete fields.pixel_mae;
    assert.ok(issues(report).includes(`upscale ${pair} field missing pixel_mae`));
    fields.pixel_mae = 0.01;
    assert.ok(issues(report).includes(`upscale ${pair} invalid pixel_mae`));
    fields.pixel_mae = 0;
  }
  // The report's own "match" cannot hide a hash from another route, or a route nobody measured.
  for (const backend of ["webgpu", "coreml", null, "unknown"]) {
    outputs.cli.backend = backend;
    assert.ok(issues(report).includes("upscale invalid photo cli"), String(backend));
  }
  Object.assign(outputs.cli, referenceFor("cli", "webgpu"), { backend: "webgpu" });
  assert.ok(!issues(report).includes("upscale invalid photo cli"));
  photos.outputs.web.sha256 = "0".repeat(64);
  assert.ok(issues(report).includes("upscale invalid photo web"));
});

// Saves on disk as a real run leaves them. A white picture stands in for the website and GPU
// save. The CPU's is one level off in one pixel, as rounding on another processor would be.
async function upscaleRun(t, routes) {
  const root = await mkdtemp(join(tmpdir(), "upscale-audit-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const c = PARITY_CASES.upscale, dir = join(root, "out", c.id), size = { width: 960, height: 720 };
  await mkdir(dir, { recursive: true });
  const white = Buffer.alloc(size.width * size.height * 4, 255), off = Buffer.from(white);
  off[0] = 254;
  const kept = structuredClone(reference);
  t.after(() => Object.assign(reference, kept));
  for (const s of ["web", "panel"]) reference[s] = { ...size, sha256: sha256(white) };
  reference.package = { ...size, backends: { webgpu: sha256(white), cpu: sha256(off), coreml: null } };
  const png = raw => sharp(raw, { raw: { ...size, channels: 4 } }).png().toBuffer();
  const pictures = { webgpu: await png(white), cpu: await png(off) };
  const json = (name, value) => writeFile(join(dir, name), JSON.stringify(value));
  for (const s of ["web", "panel", "web-default"]) await writeFile(join(dir, s + ".png"), pictures.webgpu);
  await json("web.meta.json", { ext: ".png", ms: 1, backend: "wasm" });
  await json("panel.meta.json", { ext: ".png", ms: 1 });
  await json("web-default.meta.json", { backend: "webgpu" });
  for (const [s, route] of Object.entries(routes)) {
    await writeFile(join(dir, s + ".png"), pictures[route]);
    await json(s + ".backend.json", sessions(route));
  }
  const file = join(root, "report.json"), report = reportFor(await compareCase(c, dir));
  report.at = new Date(Date.now() - 60000).toISOString();
  await writeFile(file, JSON.stringify(report));
  const audit = async () => {
    const end = new Date(Date.now() + 1000);
    await utimes(file, end, end);
    const result = await auditRun(file, expected);
    return { replayed: result.replayedCases, issues: result.issues.filter(s => s.startsWith("upscale ")) };
  };
  return { root, dir, report, json, audit };
}
// What the recorder writes when the CPU finishes after the faster routes are refused.
const sessions = route => route === "cpu"
  ? [...["webgpu", "coreml"].map(r => ({ route: r, created: false, runs: 0, failed: true })), { route, created: true, runs: 1, failed: false }]
  : [{ route, created: true, runs: 2, failed: false }];

test("both upscale backend records are required and checked on their own", async t => {
  for (const route of ["webgpu", "cpu"]) {
    const { dir, json, audit, report } = await upscaleRun(t, { cli: route, "local-mcp": route });
    assert.deepEqual(await audit(), { replayed: 1, issues: [] }, route);
    const [good] = sessions(route).slice(-1);
    for (const s of ["cli", "local-mcp"]) {
      const name = s + ".backend.json";
      await rm(join(dir, name));
      assert.deepEqual(await audit(), { replayed: 0, issues: ["upscale missing " + name] });
      for (const bad of [[], {}, null, good, [null], [{ ...good, runs: 0 }], [{ ...good, failed: true }], [{ ...good, created: false }],
        [{ ...good, runs: "2" }], [{ ...good, note: "extra" }], [{ status: "skipped" }, good], [{ ...good, route: undefined }]]) {
        await json(name, bad);
        assert.deepEqual(await audit(), { replayed: 0, issues: ["upscale invalid " + name] }, JSON.stringify(bad));
      }
      // A sound record that names another route does not match the report or the picture.
      for (const other of ["webgpu", "cpu", "coreml"].filter(r => r !== route)) {
        await json(name, [{ ...good, route: other }]);
        const { replayed, issues } = await audit();
        assert.equal(replayed, 0);
        assert.ok(issues.includes("upscale saved photo or default differs"), other);
      }
      await json(name, sessions(route));
    }
    assert.deepEqual(await audit(), { replayed: 1, issues: [] });
    assert.equal(report.cases[0].photos.outputs.cli.backend, route);
  }
});

test("a command on the GPU and local MCP on the CPU each meet their own pin, and their pair still fails", async t => {
  const { root, report, json, audit } = await upscaleRun(t, { cli: "webgpu", "local-mcp": "cpu" });
  const [row] = report.cases, { outputs } = row.photos;
  assert.deepEqual(["cli", "local-mcp"].map(s => [outputs[s].backend, outputs[s].pixelMatch]), [["webgpu", true], ["cpu", true]]);
  const mixed = await audit();
  assert.ok(!mixed.issues.some(s => /photo|backend/.test(s)), mixed.issues.join());
  assert.ok(mixed.issues.includes("upscale cli:local-mcp invalid pixel_mae"));
  assert.equal(row.pairs.find(p => p.pair === "cli:local-mcp").match, 0);
  // The failed run is archived with both records.
  await mkdir(join(root, "in"));
  await copyFile(new URL("../scripts/parity/upscale-text.png", import.meta.url), join(root, "in", PARITY_CASES.upscale.input.file));
  const { dir, omitted } = await saveFailure(join(root, "archive"), root, PARITY_CASES.upscale, report, "comparison failed");
  assert.deepEqual(omitted, []);
  const ffmpeg = !spawnSync("ffmpeg", ["-version"]).error;
  assert.deepEqual((await auditFailure(dir)).issues, ffmpeg ? [] : ["input decode failed or ffmpeg unavailable"]);
  // Swapping the two records cannot make either picture pass.
  await json("cli.backend.json", sessions("cpu"));
  await json("local-mcp.backend.json", sessions("webgpu"));
  assert.ok((await audit()).issues.includes("upscale saved photo or default differs"));
});

test("reported success cannot hide missing extra saves or a metric beyond its own runtime limit", () => {
  const row = (c, pair, fields) => ({ tool: c.tool, id: c.id, variant: c.variant, surfaces: c.surfaces,
    ran: c.surfaces, pairs: [{ pair, fields, match: 1, failing: [] }] });
  const voice = row(PARITY_CASES.voice, "web:cli", { hash_equal: 0, rate_equal: 1, duration_diff_ms: 125, pcm_mae: 0.1, heard_wer: 0 });
  const captions = row(PARITY_CASES["add-captions"], "web:panel", {});
  const report = reportFor(voice, captions, row(PARITY_CASES.cutout, "web:panel", {}));
  const baseline = issues(report);
  assert.ok(!baseline.some(s => s.startsWith("voice web:cli ")));
  assert.ok(baseline.includes("add-captions default missing web"));
  assert.ok(baseline.includes("cutout photo missing web"));
  assert.ok(baseline.includes("cutout invalid default photo"));
  captions.defaults = { web: { ok: true, frames: 335, worstPsnr: 39.99 } };
  assert.ok(issues(report).includes("add-captions invalid default web"));
  voice.pairs[0].fields.duration_diff_ms = 131;
  assert.ok(issues(report).includes("voice web:cli invalid duration_diff_ms"));
  voice.pairs[0].pair = "web:panel";
  assert.ok(issues(report).includes("voice web:panel invalid pcm_mae"));
});

test("a plan for another job and a short result copied into the long job both fail", async t => {
  const { dir, root, report, file } = await textRun(t);
  const copy = join(root, "out", "transcribe+second");
  await cp(dir, copy, { recursive: true, preserveTimestamps: true });
  report.cases.push(await compareCase(VARIANTS.second.transcribe, copy));
  await writeFile(file, JSON.stringify(report));
  await utimes(file, 1770000010, 1770000010);
  const result = await auditRun(file, expected);
  assert.ok(result.issues.includes("plan differs from report or catalog"));
  assert.ok(result.issues.includes("transcribe+second repeats transcribe web.txt"));
  assert.equal(result.replayedCases, 1);
});

test("reopen saved files and detect replacement, empty, stale, duplicate, missing and linked files", async t => {
  const { dir, root, file, plan } = await textRun(t);
  const audit = () => auditRun(file, expected);
  const control = await audit();
  assert.equal(control.replayedCases, 1);
  assert.equal(control.pass, false);
  assert.ok(!control.issues.some(s => s.includes("plan")));
  assert.deepEqual(await audit(), control);
  const web = join(dir, "web.txt"), extra = join(dir, "web.json");
  await copyFile(sample, extra);
  assert.ok((await audit()).issues.includes("transcribe duplicate or wrong output web"));
  await rm(extra);
  await utimes(web, 1, 1);
  assert.ok((await audit()).issues.includes("transcribe stale web.txt"));
  await utimes(web, 1770000020, 1770000020);
  assert.ok((await audit()).issues.includes("transcribe stale web.txt"));
  await copyFile(other, web);
  await utimes(web, 1770000000, 1770000000);
  assert.ok((await audit()).issues.includes("transcribe web:panel artifact mismatch"));
  await writeFile(web, "");
  assert.ok((await audit()).issues.includes("transcribe invalid web.txt"));
  await rm(web);
  assert.ok((await audit()).issues.includes("transcribe missing web.txt"));
  await symlink(join(dir, "panel.txt"), web);
  assert.ok((await audit()).issues.includes("transcribe invalid web.txt"));
  await rename(join(root, "out"), join(root, "removed"));
  await rm(plan);
  assert.ok((await audit()).issues.includes("missing, stale or unreadable plan"));
  assert.ok((await audit()).issues.includes("missing or unreadable out directory"));
});

test("CLI distinguishes evidence gaps from bad arguments and unreadable reports", async t => {
  const { file } = await textRun(t);
  const script = fileURLToPath(new URL("../scripts/proof/output-audit.mjs", import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
  assert.equal(run("--help").status, 0);
  assert.equal(run("--report", file).status, 2);
  const args = ["--report", file, "--commit", expected.commit, "--run-id", expected.runId];
  const result = run(...args);
  assert.equal(result.status, 1);
  assert.equal(JSON.parse(result.stdout).replayedCases, 1);
  await writeFile(file, "{");
  assert.equal(run(...args).status, 2);
});

test("parity keeps a failed pair across recovery, detects damage and excludes outside fixtures", async t => {
  const { main } = await import("../scripts/parity/run.mjs");
  const scratch = await mkdtemp(join(tmpdir(), "failure-test-"));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const archive = join(scratch, "archive"), saved = join(archive, "1");
  const run = async (changed, external = false) => main(["--port", "57914", "--no-scores",
    "--tools", external ? "remove-music" : "transcribe", "--variants", external ? "first" : "second",
    "--surfaces", "cli,local-mcp"], {
    scratch, archive, log: () => {},
    async run({ cases: [c] }, { dir }) {
      const out = join(dir, "out", c.id);
      await mkdir(out, { recursive: true });
      await mkdir(join(dir, "in"), { recursive: true });
      if (external) return true;
      await copyFile("public/examples/speech/v1/af_heart-radio.mp3", join(dir, "in", c.input.file));
      await writeFile(join(out, "cli.txt"), "The boat leaves at noon.");
      await writeFile(join(out, "local-mcp.txt"), changed ? "The boat leaves at nine." : "The boat leaves at noon.");
      return false;
    },
  });
  assert.equal(await run(true), 1);
  assert.equal(await run(false), 0);
  assert.equal(await run(true, true), 1);
  assert.deepEqual(await readdir(archive), ["1"]);
  assert.deepEqual(await readdir(join(scratch, "parity-57914")), ["report.json"]);
  const original = await auditFailure(saved);
  assert.equal(original.pass, false);
  for (let i = 2; i <= 8; i++) await mkdir(join(archive, String(i)));
  await assert.rejects(saveFailure(archive, scratch, PARITY_CASES.cutout, reportFor()), /slots full/);
  assert.equal(await run(true), 1);
  assert.deepEqual(await auditFailure(saved), original);
  if (!spawnSync("ffmpeg", ["-version"]).error) assert.deepEqual(original.issues, []);
  else assert.deepEqual(original.issues, ["input decode failed or ffmpeg unavailable"]);
  await writeFile(join(saved, "out/cli.txt"), "The boat leaves at nine.");
  await rename(join(saved, "in/recording.mp3"), join(saved, "removed.mp3"));
  assert.deepEqual((await auditFailure(saved)).issues, [
    "missing or damaged in/recording.mp3", "missing or damaged out/cli.txt",
  ]);
  await writeFile(join(saved, "failure.json"), "{}");
  assert.deepEqual((await auditFailure(saved)).issues, ["unreadable failure evidence"]);
});

test("caption archives include normal and software exports, encoder records and edit marks only", async t => {
  const source = await mkdtemp(join(tmpdir(), "caption-test-"));
  t.after(() => rm(source, { recursive: true, force: true }));
  const c = { ...PARITY_CASES["add-captions"], surfaces: ["web", "cli"] };
  const files = ["in/edit-video.mp4", "in/edit-video.json"];
  for (const sub of ["", "default/"]) {
    for (const name of ["web.mp4", "web.meta.json", "web.encoder.json", "cli.mp4", "cli.encoder.json"])
      files.push("out/" + sub + name);
  }
  for (const name of files) {
    const dest = join(source, name.replace("out/", "out/add-captions/"));
    await mkdir(dirname(dest), { recursive: true });
    if (name.endsWith(".mp4")) await copyFile("public/examples/story.mp4", dest);
    else await writeFile(dest, "{}");
  }
  await writeFile(join(source, "out/add-captions/unrelated.txt"), "ignore");
  const { dir, omitted } = await saveFailure(join(source, "archive"), source, c, reportFor(), "comparison threw");
  assert.deepEqual(omitted, []);
  const manifest = JSON.parse(await readFile(join(dir, "failure.json")));
  assert.deepEqual(Object.keys(manifest.files).sort(), files.sort());
  assert.deepEqual(await readFile(join(dir, "out/default/web.mp4")), await readFile("public/examples/story.mp4"));
  assert.equal((await auditFailure(dir)).intact, false);
});
