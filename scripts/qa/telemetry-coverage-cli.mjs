#!/usr/bin/env node
// The CLI half of the telemetry coverage run. Runs every local command in packages/tooldrawer
// once on a small synthetic or bundled input with TOOLDRAWER_DIAGNOSTICS=1, captures the
// diagnostics report it would send (scripts/qa/capture-local-events.mjs), replays that exact
// request through the real Worker in this process (/api/local-events, vendor rows kept in
// memory) and judges the row with judgeCli. Writes the cli half of
// dist/telemetry-coverage/<port>/matrix.json and score records.
//
//   node scripts/qa/telemetry-coverage-cli.mjs [--tools speak,ocr] [--port 9311]
//
// Model files come from the normal cache (~/.cache/tooldrawer) read-only, through QA_MODEL_DIR;
// the run's own cache and return-day file live in a temporary folder that is removed afterwards.
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { LOCAL_TOOLS } from "../../packages/tooldrawer/src/catalog.mjs";
import { PREPARE_TARGETS } from "../../packages/tooldrawer/src/core/prepare.mjs";
import { validLocalEvent } from "../../src/worker/local-events.js";
import { newQaRun, validQaRun } from "../../src/telemetry/qa-run.js";
import { judgeCli, report, writeMatrix, writeScores } from "./telemetry-coverage.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const BIN = join(ROOT, "packages/tooldrawer/bin/tooldrawer.mjs");
const PRELOAD = join(ROOT, "scripts/qa/capture-local-events.mjs");
// Commands that load a model: the ones `tooldrawer cache prepare` fetches files for, Tesseract
// for ocr and redact (an image input), RNNoise, bundled with clean-audio, and the two video tools' own lists.
export const MODEL_COMMANDS = new Set([...Object.keys(PREPARE_TARGETS), "ocr", "redact", "clean-audio", "add-captions", "edit-video", "reframe-video", "find-moments", "identify-speakers", "remove-music"]);

const { values } = parseArgs({ options: { tools: { type: "string" }, port: { type: "string" } } });
const port = Number(values.port || process.env.QA_PORT || 8937);
const qaRun = validQaRun(process.env.QA_RUN) ? process.env.QA_RUN : newQaRun();
const commands = LOCAL_TOOLS.map(t => t.cliName);
const pick = values.tools ? values.tools.split(",").map(s => s.trim()).filter(Boolean) : commands;
const unknown = pick.filter(c => !commands.includes(c));
if (unknown.length) {
  console.error("Unknown CLI command: " + unknown.join(", "));
  process.exit(2);
}

const work = mkdtempSync(join(tmpdir(), "td-cli-coverage-"));
const out = name => join(work, name);
const example = name => join(ROOT, "public/examples", name);

// A synthetic scan: fixed fictional words rendered by the CLI's own image library.
async function syntheticScan() {
  const require = createRequire(join(ROOT, "packages/tooldrawer/package.json"));
  const sharp = require("sharp");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="260">
    <rect width="100%" height="100%" fill="#ffffff"/>
    <text x="40" y="100" font-family="Arial, Helvetica, sans-serif" font-size="56" fill="#111">Orchard Lantern Co</text>
    <text x="40" y="190" font-family="Arial, Helvetica, sans-serif" font-size="56" fill="#111">Invoice total 52 dollars</text></svg>`;
  const file = out("scan.png");
  writeFileSync(file, await sharp(Buffer.from(svg)).png().toBuffer());
  return file;
}

async function argsFor(command) {
  switch (command) {
    case "speak": return ["speak", "A synthetic line for the coverage run.", "-o", out("speak.wav"), "--json"];
    case "transcribe": return ["transcribe", example("jfk.wav"), "-o", out("jfk.txt"), "--json"];
    case "cutout": return ["cutout", example("daisy.png"), "-o", out("daisy.png"), "--json"];
    case "clean-audio": return ["clean-audio", example("jfk.wav"), "-o", out("clean.wav"), "--json"];
    // A short narrated clip. It needs Google Chrome, and `tooldrawer cache prepare edit-video` first,
    // or this run downloads about 580 MB inside its time limit.
    case "add-captions": return ["add-captions", example("story.mp4"), "-o", out("captioned.mp4"), "--json"];
    case "edit-video": return ["edit-video", example("story.mp4"), "-o", out("edited.mp4"), "--json"];
    // The same clip. Its models are about 23 MB.
    case "reframe-video": return ["reframe-video", example("story.mp4"), "-o", out("vertical.mp4"), "--json"];
    case "find-moments": return ["find-moments", example("story.mp4"), "--highlights", "--json"];
    case "identify-speakers": return ["identify-speakers", example("jfk.wav"), "-o", out("speakers.json"), "--json"];
    case "remove-music": return ["remove-music", example("jfk.wav"), "-o", out("voice.wav"), "--json"];
    case "upscale": return ["upscale", example("butterfly.png"), "-o", out("butterfly.png"), "--json"];
    case "youtube": return ["youtube", "--paste", "0:01\nA synthetic orchard talk begins.\n0:04\nThe periwinkle lantern glows.", "--json"];
    case "ocr": return ["ocr", await syntheticScan(), "-o", out("scan.txt"), "--json"];
    case "redact": return ["redact", await syntheticScan(), "--terms", "Orchard", "-o", out("redacted.png"), "--json"];
    case "convert-image": return ["convert-image", example("butterfly.png"), "--format", "webp", "-o", out("butterfly.webp"), "--json"];
    case "image-info": return ["image-info", example("butterfly.png"), "--json"];
    default: throw Error("No coverage input for CLI command " + command);
  }
}

function run(args, env) {
  return new Promise(resolve => {
    execFile(process.execPath, ["--import", PRELOAD, BIN, ...args], { cwd: ROOT, env, timeout: 300_000, maxBuffer: 64 << 20 },
      (error, stdout, stderr) => resolve({ exit: error ? (typeof error.code === "number" ? error.code : 1) : 0, stderr: String(stderr) }));
  });
}

// The real Worker, in this process: routing, probe headers and /api/local-events validation as
// in production, with vendor rows kept in memory.
async function replay(captured) {
  const { default: worker } = await import("../../src/worker/index.js");
  const env = { RELEASE_SHA: "a".repeat(40), APP_METRICS: "on", POSTHOG_REGION: "us", POSTHOG_PROJECT_TOKEN: "synthetic",
    EVENT_LIMIT: { limit: async () => ({ success: true }) } };
  const rows = [], jobs = [], previous = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (url !== "https://us.i.posthog.com/batch/") throw Error("Unexpected sink");
    rows.push(...JSON.parse(init.body).batch);
    return new Response();
  };
  try {
    const res = await worker.fetch(new Request("https://tooldrawer.app/api/local-events", {
      method: captured.method, body: captured.body,
      headers: { ...captured.headers, "content-length": String(Buffer.byteLength(captured.body)) } }), env,
    { waitUntil: job => jobs.push(job) });
    await Promise.all(jobs);
    return { status: res.status, stored: rows.filter(r => r.event === "tooldrawer_local_run") };
  } finally {
    globalThis.fetch = previous;
  }
}

const started = Date.now();
const rows = {};
try {
  for (const command of pick) {
    const t0 = Date.now();
    const capture = out(command + ".jsonl");
    const env = { ...process.env, TOOLDRAWER_DIAGNOSTICS: "1", TOOLDRAWER_QA_RUN: qaRun, TD_COVERAGE_CAPTURE: capture,
      TOOLDRAWER_CACHE_DIR: out("cache"), QA_MODEL_DIR: join(homedir(), ".cache/tooldrawer") };
    delete env.DO_NOT_TRACK;
    delete env.XDG_CACHE_HOME;
    const { exit, stderr } = await run(await argsFor(command), env);
    const captured = existsSync(capture) ? readFileSync(capture, "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l)) : [];
    const parsed = captured.map(c => { try { return JSON.parse(c.body); } catch { return null; } }).filter(Boolean);
    let status, stored = [];
    if (captured.length === 1) ({ status, stored } = await replay(captured[0]));
    const row = judgeCli(command, { rows: parsed, valid: parsed.length === 1 && validLocalEvent(parsed[0]), status,
      exit, model: MODEL_COMMANDS.has(command) });
    // What PostHog would store: the same row, marked as this QA run.
    const kept = stored[0]?.properties ?? {};
    if (status === 204 && !(stored.length === 1 && kept.qa_run === qaRun && kept.tool === command &&
        ["model_rev", "runtime"].every(k => kept[k] !== "other"))) {
      row.items.accepted = "invalid";
      row.detail.accepted = ["stored:" + stored.length];
      if (!row.gaps.includes("accepted")) row.gaps.push("accepted");
    }
    rows[command] = { ...row, exit, ms: Date.now() - t0, fields: parsed[0] ? Object.keys(parsed[0]).sort() : [] };
    if (exit !== 0) console.log(`[coverage] cli.${command} exited ${exit}: ${stderr.split("\n").filter(Boolean).slice(-1)[0]?.slice(0, 160) ?? ""}`);
    console.log("[coverage] " + report("cli", { [command]: rows[command] }) + ` (${Math.round((Date.now() - t0) / 1000)} s)`);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
const wall_ms = Date.now() - started;
const { file, matrix } = writeMatrix(port, "cli", rows, { qa_run: qaRun, wall_ms, tools: pick.length });
writeScores("cli", rows, { run_id: qaRun, wall_ms });
console.log("[coverage] cli " + JSON.stringify(matrix.summary.cli) + " in " + Math.round(wall_ms / 1000) + " s -> " + file);
process.exit(Object.values(rows).some(r => r.gaps.length) ? 1 : 0);
