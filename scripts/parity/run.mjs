// `npm run parity`: proves every tool that runs on more than one surface gives the same result on
// each. For every case in scripts/parity/cases.mjs it builds the input, runs it on the website, in
// the chat panel and in the directory edition's panel (Playwright, tests/qa/parity.spec.mjs),
// through the CLI and over the local stdio MCP server, compares the saved results pairwise and
// writes `parity.<tool>` score records. See docs/parity.md.
//
//   npm run parity -- --port 9371                       every case on every surface
//   npm run parity -- --port 9371 --tools cutout,voice  only these tools
//   npm run parity -- --port 9371 --surfaces cli,local-mcp   skip the browser
//   npm run parity -- --port 9371 --variants second     only the second cases (first, second, stereo)
//   --keep         keep the inputs and saved results in dist/parity-<port> (report.json always stays)
//   --retain-external   allow failure archives for outside fixtures too (requires clearance)
//   --compare-only compare the results a --keep run left in dist/parity-<port> without running again
//   --no-scores    compare without writing score records
//   --json         print the report as JSON
//
// Heavy: it starts a local Worker and Chrome. Run it in a heavy-job slot with your own QA_PORT.
// Exits 0 when every pair matches, 1 when any pair differs or a surface failed, 2 on bad arguments
// or when they leave no case with two surfaces.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { guardArgs, isMain } from "../args.mjs";
import { surfaceMatrix, hostedSurfaces, surfacesOf } from "./inventory.mjs";
import { PARITY_CASES, VARIANTS } from "./cases.mjs";
import { saveFailure } from "../proof/output-audit.mjs";
import { buildInputs, PINNED_EXTERNAL_INPUTS } from "./inputs.mjs";
import { runPackage, stdioClient } from "./package.mjs";
import { compareCase, parityScores } from "./compare.mjs";
import { photosPass } from "./photos.mjs";
import { writeGateScores } from "../loop/gate-scores.mjs";
import { gitState } from "../loop/contracts.mjs";
import { currentQaRun } from "../loop/qa-run.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const BROWSER = ["web", "panel", "directory"], PACKAGE = ["cli", "local-mcp"];

// Every case to run. `id` names the case's folder and test; `variant` prefixes its score metrics.
export async function plan({ tools, surfaces, variants = Object.keys(VARIANTS) } = {}) {
  const matrix = surfaceMatrix({ hosted: await hostedSurfaces() ?? undefined });
  const cases = [];
  for (const row of matrix) for (const variant of variants) {
    const c = VARIANTS[variant][row.tool];
    if (!c || (tools && !tools.includes(row.tool))) continue;
    const on = surfacesOf(row).filter(s => c.surfaces.includes(s) && (!surfaces || surfaces.includes(s)));
    // One surface alone has nothing to agree with.
    if (on.length > 1) cases.push({ ...c, surfaces: on });
  }
  const mcp = Object.fromEntries(matrix.filter(r => r.surfaces.panel || r.surfaces.directory).map(r => [r.tool, r.surfaces.panel ?? r.surfaces.directory]));
  return { cases, mcp };
}

function playwright(dir, port, grep, runId, log) {
  return new Promise(resolve => {
    const args = [join(ROOT, "node_modules/@playwright/test/cli.js"), "test", "--config=tests/qa/playwright.config.mjs",
      "tests/qa/parity.spec.mjs", "--reporter=line", ...(grep ? ["--grep", grep] : [])];
    const env = { ...process.env, PARITY_DIR: dir, QA_PORT: String(port), QA_RUN: runId,
      ...(existsSync(join(ROOT, "dist/qa-models")) && !process.env.QA_MODEL_CACHE && { QA_MODEL_CACHE: "1" }) };
    const child = spawn(process.execPath, args, { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", d => log(String(d)));
    child.stderr.on("data", d => log(String(d)));
    child.on("close", code => resolve(code));
  });
}

export async function main(argv = process.argv.slice(2), { log = s => process.stderr.write(s), write = writeGateScores, run = runSurfaces,
  scratch = join(ROOT, "dist"), archive = join(homedir(), ".local/share/tooldrawer-loop/parity-failures") } = {}) {
  let opts, run_id;
  try {
    run_id = currentQaRun({ ...process.env });
    ({ values: opts } = parseArgs({ args: argv, options: {
      port: { type: "string", default: process.env.QA_PORT }, tools: { type: "string" }, surfaces: { type: "string" }, variants: { type: "string" },
      "retain-external": { type: "boolean" }, keep: { type: "boolean" }, "compare-only": { type: "boolean" }, "no-scores": { type: "boolean" }, json: { type: "boolean" } } }));
  } catch (e) { log(e.message + "\n"); return 2; }
  const port = Number(opts.port);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) { log("Give --port <QA_PORT> (or QA_PORT): each run needs its own port.\n"); return 2; }
  const tools = opts.tools?.split(","), surfaces = opts.surfaces?.split(","), variants = opts.variants?.split(",");
  if (variants?.some(v => !VARIANTS[v])) { log("--variants takes " + Object.keys(VARIANTS).join(", ") + "\n"); return 2; }
  if (tools?.some(t => !PARITY_CASES[t])) { log("Unknown tool in --tools. Known: " + Object.keys(PARITY_CASES).join(", ") + "\n"); return 2; }
  if (surfaces?.some(s => ![...BROWSER, ...PACKAGE].includes(s))) { log("--surfaces takes " + [...BROWSER, ...PACKAGE].join(", ") + "\n"); return 2; }

  const git = gitState(ROOT), at = new Date().toISOString();
  const dir = join(scratch, "parity-" + port);
  const p = await plan({ tools, surfaces, variants });
  // A run of nothing must not read as every pair matching.
  if (!p.cases.length) { log("No case has two surfaces to compare. Change --tools, --surfaces or --variants.\n"); return 2; }
  const again = opts["compare-only"];
  if (again && !existsSync(join(dir, "out"))) { log(`No kept results in ${dir}. Run with --keep first.\n`); return 2; }
  // A final assertion can fail after a surface has saved its file.
  // Preserve diagnostics but never qualify such a run as release evidence.
  const problems = new Set();
  const runFailed = !again && await run(p, { dir, port, tools, run_id, log, problems });

  // 4. Compare and score.
  const report = { partial: !!(tools || surfaces || variants || again || runFailed), commit: git.commit, dirty: git.dirty, at, run_id, port, cases: [] };
  const hear = p.cases.some(c => c.heard) ? await listener(join(dir, "heard")) : undefined;
  async function retain(c, reason) {
    if (again) return;
    const file = c.input.file;
    const builtIn = file ? ["transcribe.wav", "recording.mp3", "recording-mono.mp3", "clean-audio.wav", "clean-audio-stereo.wav", "cutout.png", "upscale.png",
      "edit-video.mp4", "reframe-video.mp4", "find-moments.mp4"].includes(file) && !Object.hasOwn(PINNED_EXTERNAL_INPUTS, file)
      : c.tool === "voice";
    if (!builtIn && !opts["retain-external"]) {
      log(`parity: ${c.id} outside fixture excluded from failure archive\n`);
      return;
    }
    try {
      const { dir: saved, omitted } = await saveFailure(archive, dir, c, report, reason);
      log(`parity: ${c.id} failure saved in ${saved}${omitted.length ? " (missing, unsafe or over limit: " + omitted.join(", ") + ")" : ""}\n`);
    } catch (e) { log(`parity: ${c.id} failure archive unavailable: ${e.message}\n`); }
  }
  for (const c of p.cases) {
    let row;
    try { row = await compareCase(c, join(dir, "out", c.id), { hear }); }
    catch (error) { await retain(c, "comparison threw"); throw error; }
    report.cases.push(row);
    if (!photosPass(row) || row.pairs.some(p => p.match !== 1) || Object.values(row.defaults ?? {}).some(d => !d.ok))
      problems.add(row.id);
    if (problems.has(c.id)) await retain(c, "case failed");
  }
  if (runFailed && !problems.size)
    for (const c of p.cases) await retain(c, "surface run failed without a case id");
  await writeFile(join(dir, "report.json"), JSON.stringify(report, null, 1));
  const records = parityScores(report, { git, at, run_id });
  if (!opts["no-scores"]) write("parity", records, { log: s => log(s + "\n") });

  if (opts.json) process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  else for (const c of report.cases) {
    for (const [surface, result] of Object.entries(c.defaults ?? {}))
      log(`${c.id} ${surface} default ${result.ok ? "pass" : "FAIL"} (${result.reason ?? "worst frame PSNR: " + result.worstPsnr})\n`);
    if (c.photos) {
      for (const [name, o] of Object.entries(c.photos.outputs)) {
        const model = o.model ? ` ${o.model} ${o.sizeMatch && o.pixelMatch ? "matches released pixels" : o.unverified ? "UNVERIFIED: " + o.unverified : "DIFFERS from release"}` : "";
        log(`${c.id} ${name} ${o.width}×${o.height}${o.backend ? " on " + o.backend : ""}${model}\n`);
      }
      const d = c.photos.webDefault;
      if (d) log(`${c.id} website default ${d.backend || "unknown"} vs CPU ${d.ok ? "pass" : "FAIL"}\n`);
    }
    for (const pr of c.pairs) {
      const pass = pr.basis === "shipped-models" ? "each matches its reference pixels" : "match";
      const what = pr.match == null ? `FAILED (no result from ${pr.missing.join(", ")})` : pr.match ? pass : "DIFFER " + pr.failing.map(k => `${k}=${+pr.fields[k].toFixed(6)}`).join(" ");
      log(`${c.id.padEnd(28)} ${pr.pair.padEnd(20)} ${what}\n`);
    }
  }
  // Failure archives live outside this reusable scratch directory.
  if (!opts.keep) for (const sub of ["in", "out", "speech", "heard"]) await rm(join(dir, sub), { recursive: true, force: true });
  log(`parity: report in ${join(dir, "report.json")}\n`);
  const bad = report.cases.flatMap(c => c.pairs).filter(pr => pr.match !== 1).length;
  const photoFailed = report.cases.some(c => !photosPass(c));
  const defaultFailed = report.cases.some(c => Object.values(c.defaults ?? {}).some(r => !r.ok));
  const failed = bad || runFailed || photoFailed || defaultFailed;
  log(`parity: ${failed ? bad + " pair(s) differ or failed" : "all comparisons passed"}${photoFailed ? ", photo checks failed" : ""}${defaultFailed ? ", default export checks failed" : ""}\n`);
  return failed ? 1 : 0;
}

// Words heard in a WAV, with the package's Speech to Text (offline, from the model cache).
async function listener(dir) {
  const { transcribe } = await import("../../packages/tooldrawer/src/tools/transcribe.mjs");
  let n = 0;
  return async bytes => {
    await mkdir(dir, { recursive: true });
    const file = join(dir, `${++n}.wav`);
    await writeFile(file, bytes);
    return (await transcribe({ inputPath: file, offline: true })).text;
  };
}

// Runs every case on its surfaces and leaves each saved result in <dir>/out/<case id>/<surface>.<ext>.
// Returns true when the browser run failed or a package surface saved a wrong video.
async function runSurfaces(p, { dir, port, tools, run_id, log, problems: failedCases }) {
  await rm(dir, { recursive: true, force: true });
  await mkdir(join(dir, "in"), { recursive: true });
  await writeFile(join(dir, "plan.json"), JSON.stringify({ cases: p.cases.map(c => ({ tool: c.tool, id: c.id, variant: c.variant, surfaces: c.surfaces })), mcp: p.mcp }, null, 1));
  log(`parity: ${p.cases.length} cases, run ${run_id}\n`);

  // 1. Inputs, the same files for every surface.
  await buildInputs(p.cases.map(c => c.input.file).filter(Boolean), join(dir, "in"));

  // 2. Website and chat panel.
  const browserCases = p.cases.filter(c => c.surfaces.some(s => BROWSER.includes(s)));
  let failed = false;
  if (browserCases.length) {
    const grep = tools ? tools.map(t => `@${t} `).join("|") : null; // the plan already holds only the variants asked for
    const code = await playwright(dir, port, grep, run_id, log);
    failed = code !== 0;
    if (failed) log(`parity: the browser run exited ${code}; surfaces that saved nothing count as failed\n`);
  }

  // 3. CLI and local stdio MCP, on the same input files.
  const packageCases = p.cases.filter(c => c.surfaces.some(s => PACKAGE.includes(s)));
  if (packageCases.length) {
    const env = { ...process.env, QA_RUN: run_id, TOOLDRAWER_QA_RUN: run_id, TD_SPEECH_DIR: join(dir, "speech") };
    const mcp = packageCases.some(c => c.surfaces.includes("local-mcp")) ? await stdioClient(env) : null;
    try {
      for (const c of packageCases) for (const s of c.surfaces.filter(x => PACKAGE.includes(x))) {
        try {
          for (const normal of c.softwareReference ? [true, false] : [true]) {
            const { problems } = await runPackage(c, s, {
              inputs: join(dir, "in"), dir: join(dir, "out", c.id, normal && c.softwareReference ? "default" : ""),
              env: { ...env, PARITY_SOFTWARE: normal ? "0" : "1" }, mcp,
            });
            for (const problem of problems) log(`parity: ${c.id} ${s} saved a wrong result: ${problem}\n`);
            if (problems.length) failedCases.add(c.id);
            failed ||= problems.length > 0;
          }
        } catch (e) { failedCases.add(c.id); log(`parity: ${c.id} ${s} failed: ${e.message}\n`); failed = true; }
      }
    } finally { await mcp?.close(); }
  }
  return failed;
}

if (isMain(import.meta)) {
  guardArgs("parity", import.meta);
  process.exit(await main());
}
