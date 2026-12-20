// `npm run parity`: proves every tool that runs on more than one surface gives the same result on
// each. For every case in scripts/parity/cases.mjs (and each seeded second case in seeded.mjs) it
// builds the input, runs it on the website, in the chat panel and in the directory edition's panel
// (Playwright, tests/qa/parity.spec.mjs), through the CLI and over the local stdio MCP server,
// compares the saved results pairwise and writes `parity.<tool>` score records.
// See docs/parity.md.
//
//   npm run parity -- --port 9371                       every case on every surface
//   npm run parity -- --port 9371 --tools cutout,redact only these tools
//   npm run parity -- --port 9371 --surfaces cli,local-mcp   skip the browser
//   npm run parity -- --port 9371 --variants seeded       only the seeded second cases (deep, sample, seeded)
//   --keep         keep the inputs and saved results in dist/parity-<port> (report.json always stays)
//   --compare-only compare the results a --keep run left in dist/parity-<port> without running again
//   --no-scores    compare without writing score records
//   --json         print the report as JSON
//
// Heavy: it starts a local Worker and Chrome. Run it in a heavy-job slot with your own QA_PORT.
// Exits 0 when every pair matches, 1 when any pair differs or a surface failed, 2 on bad arguments.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { surfaceMatrix, hostedSurfaces, surfacesOf } from "./inventory.mjs";
import { PARITY_CASES } from "./cases.mjs";
import { buildInputs, buildSeeded } from "./inputs.mjs";
import { SEEDED_CASES } from "./seeded.mjs";
import { runPackage, stdioClient } from "./package.mjs";
import { compareCase, parityScores } from "./compare.mjs";
import { writeGateScores } from "../loop/gate-scores.mjs";
import { gitState } from "../loop/contracts.mjs";
import { newQaRun } from "../../src/telemetry/qa-run.js";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const BROWSER = ["web", "panel", "directory"], PACKAGE = ["cli", "local-mcp"];
const VARIANTS = ["deep", "sample", "seeded"];

// Every case to run: each tool's own case (its built-in sample, or the deep input) and, for a tool
// with a seeded input (scripts/parity/seeded.mjs), a second "seeded" case on the same surfaces.
// `id` names the case's folder and test; `variant` prefixes its seeded score metrics.
export async function plan({ tools, surfaces, variants } = {}) {
  const matrix = surfaceMatrix({ hosted: await hostedSurfaces() ?? undefined });
  const cases = [];
  for (const row of matrix) {
    const c = PARITY_CASES[row.tool];
    if (!c || (tools && !tools.includes(row.tool))) continue;
    const on = surfacesOf(row).filter(s => !surfaces || surfaces.includes(s));
    if (!variants || variants.includes(c.kind)) cases.push({ ...c, id: row.tool, variant: c.kind, surfaces: on });
    const seeded = SEEDED_CASES[row.tool];
    if (seeded && (!variants || variants.includes("seeded")))
      cases.push({ ...c, id: row.tool + "+seeded", variant: "seeded", steps: seeded.steps ?? [], save: seeded.save ?? c.save,
        surfaces: on.filter(s => BROWSER.includes(s)) });
  }
  const mcp = Object.fromEntries(matrix.filter(r => r.surfaces.panel || r.surfaces.directory).map(r => [r.tool, r.surfaces.panel ?? r.surfaces.directory]));
  return { cases: cases.filter(c => c.surfaces.length >= 1), mcp };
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

export async function main(argv = process.argv.slice(2), { log = s => process.stderr.write(s), write = writeGateScores } = {}) {
  let opts;
  try {
    ({ values: opts } = parseArgs({ args: argv, options: {
      port: { type: "string", default: process.env.QA_PORT }, tools: { type: "string" }, surfaces: { type: "string" }, variants: { type: "string" },
      keep: { type: "boolean" }, "compare-only": { type: "boolean" }, "no-scores": { type: "boolean" }, json: { type: "boolean" } } }));
  } catch (e) { log(e.message + "\n"); return 2; }
  const port = Number(opts.port);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) { log("Give --port <QA_PORT> (or QA_PORT): each run needs its own port.\n"); return 2; }
  const tools = opts.tools?.split(","), surfaces = opts.surfaces?.split(","), variants = opts.variants?.split(",");
  if (variants?.some(v => !VARIANTS.includes(v))) { log("--variants takes " + VARIANTS.join(", ") + "\n"); return 2; }
  if (tools?.some(t => !PARITY_CASES[t])) { log("Unknown tool in --tools. Known: " + Object.keys(PARITY_CASES).join(", ") + "\n"); return 2; }
  if (surfaces?.some(s => ![...BROWSER, ...PACKAGE].includes(s))) { log("--surfaces takes " + [...BROWSER, ...PACKAGE].join(", ") + "\n"); return 2; }

  const git = gitState(ROOT), run_id = newQaRun(), at = new Date().toISOString();
  const dir = join(ROOT, "dist", "parity-" + port);
  const p = await plan({ tools, surfaces, variants });
  const again = opts["compare-only"];
  if (again && !existsSync(join(dir, "out"))) { log(`No kept results in ${dir}. Run with --keep first.\n`); return 2; }
  // A final assertion can fail after a surface has saved its file.
  // Preserve diagnostics but never qualify such a run as release evidence.
  const browserFailed = !again && await runSurfaces(p, { dir, port, tools, run_id, log });
  if (browserFailed) report.partial = true;

  // 4. Compare and score.
  const report = { partial: !!(tools || surfaces || variants || again), commit: git.commit, dirty: git.dirty, at, run_id, port, cases: [] };
  const hear = await listener(join(dir, "heard"));
  for (const c of p.cases) report.cases.push(await compareCase(c, join(dir, "out", c.id), { hear }));
  await writeFile(join(dir, "report.json"), JSON.stringify(report, null, 1));
  const records = parityScores(report, { git, at, run_id });
  if (!opts["no-scores"]) write("parity", records, { log: s => log(s + "\n") });

  if (opts.json) process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  else for (const c of report.cases) for (const pr of c.pairs) {
    const what = pr.match == null ? `FAILED (no result from ${pr.missing.join(", ")})` : pr.match ? "match" : "DIFFER " + pr.failing.map(k => `${k}=${+pr.fields[k].toFixed(6)}`).join(" ");
    log(`${c.id.padEnd(28)} ${pr.pair.padEnd(20)} ${what}\n`);
  }
  // Inputs and results are synthetic, but they are large and nobody needs them after the comparison.
  if (!opts.keep) for (const sub of ["in", "out", "speech", "heard"]) await rm(join(dir, sub), { recursive: true, force: true });
  log(`parity: report in ${join(dir, "report.json")}\n`);
  const bad = report.cases.flatMap(c => c.pairs).filter(pr => pr.match !== 1).length;
  log(`parity: ${bad ? bad + " pair(s) differ or failed" : "every pair matches"}\n`);
  return bad || browserFailed ? 1 : 0;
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

// Runs every case on its surfaces and leaves each saved result in <dir>/out/<tool>/<surface>.<ext>.
async function runSurfaces(p, { dir, port, tools, run_id, log }) {
  await rm(dir, { recursive: true, force: true });
  await mkdir(join(dir, "in"), { recursive: true });
  await writeFile(join(dir, "plan.json"), JSON.stringify({ cases: p.cases.map(c => ({ tool: c.tool, id: c.id, variant: c.variant, surfaces: c.surfaces,
    ...(c.variant === "seeded" && { steps: c.steps, save: c.save }) })), mcp: p.mcp }, null, 1));
  log(`parity: ${p.cases.length} cases, run ${run_id}\n`);

  // 1. Inputs, the same files for every surface.
  await buildInputs(p.cases.filter(c => c.variant !== "seeded" && c.input?.file).map(c => c.tool), join(dir, "in"));
  const seeded = await buildSeeded(p.cases.filter(c => c.variant === "seeded").map(c => c.tool), join(dir, "in", "seeded"));
  await writeFile(join(dir, "in", "seeded.json"), JSON.stringify(seeded, null, 1));

  // 2. Website and chat panel.
  const browserCases = p.cases.filter(c => c.surfaces.some(s => BROWSER.includes(s)));
  let browserFailed = false;
  if (browserCases.length) {
    const grep = tools ? tools.map(t => `@${t} `).join("|") : null; // the plan already holds only the variants asked for
    const code = await playwright(dir, port, grep, run_id, log);
    browserFailed = code !== 0;
    if (browserFailed) log(`parity: the browser run exited ${code}; surfaces that saved nothing count as failed\n`);
  }

  // 3. CLI and local stdio MCP, on the same input files.
  const packageCases = p.cases.filter(c => c.variant !== "seeded" && c.surfaces.some(s => PACKAGE.includes(s)));
  if (packageCases.length) {
    const env = { ...process.env, TD_SPEECH_DIR: join(dir, "speech") };
    const mcp = packageCases.some(c => c.surfaces.includes("local-mcp")) ? await stdioClient(env) : null;
    try {
      for (const c of packageCases) for (const s of c.surfaces.filter(x => PACKAGE.includes(x))) {
        try {
          await runPackage(c, s, { inputs: join(dir, "in"), dir: join(dir, "out", c.tool), env, mcp });
        } catch (e) { log(`parity: ${c.tool} ${s} failed: ${e.message}\n`); }
      }
    } finally { await mcp?.close(); }
  }
  return browserFailed;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(await main());
