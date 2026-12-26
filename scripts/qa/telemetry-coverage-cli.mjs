#!/usr/bin/env node
// The CLI half of the telemetry coverage run. Runs every local command in packages/tooldrawer
// once on a small synthetic or bundled input with TOOLDRAWER_DIAGNOSTICS=audit, captures the
// diagnostics report it would send (scripts/qa/capture-local-events.mjs), replays that exact
// request through the real Worker in this process (/api/local-events, vendor rows kept in
// memory) and judges the row with judgeCli. Writes the cli half of
// dist/telemetry-coverage/<port>/matrix.json and score records.
//
//   node scripts/qa/telemetry-coverage-cli.mjs [--tools speak,upscale] [--port 9311]
//
// Reads the configured CLI cache and its flat QA fallback. All writes stay in a temporary cache.
// QA_MODEL_CACHE=1 requires verified local pins. A missing or damaged pin fails that command
// without downloading. Leave the flag unset to allow downloads into the temporary cache.
import { execFile } from "node:child_process";
import { constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain, readArgs, refuse } from "../args.mjs";
import { currentQaRun } from "../loop/qa-run.mjs";
import { LOCAL_TOOLS } from "../../packages/tooldrawer/src/catalog.mjs";
import { findCachedAsset, getCacheDir, PREPARE_TARGETS } from "../../packages/tooldrawer/src/core/assets.mjs";
import { expandOriginModels, fetchOriginModel } from "../../packages/tooldrawer/src/core/origin-assets.mjs";
import { CAPTION_FILES, VIDEO_FILES } from "../../packages/tooldrawer/src/core/video-assets.mjs";
import { DEFAULT_VOICE } from "../../packages/tooldrawer/src/tools/voices.mjs";
import reframe from "../../packages/tooldrawer/src/shared/reframe-origins.json" with { type: "json" };
import moments from "../../packages/tooldrawer/src/shared/find-moments-origins.json" with { type: "json" };
import speakers from "../../packages/tooldrawer/src/shared/identify-speakers-origins.json" with { type: "json" };
import music from "../../packages/tooldrawer/src/shared/remove-music-origins.json" with { type: "json" };
import { validLocalEvent } from "../../src/worker/local-events.js";
import { judgeCli, report, writeMatrix, writeScores } from "./telemetry-coverage.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const BIN = join(ROOT, "packages/tooldrawer/bin/tooldrawer.mjs");
const PRELOAD = join(ROOT, "scripts/qa/capture-local-events.mjs");
// Commands that load a model: the ones `tooldrawer cache prepare` fetches files for, Tesseract
// for ocr and redact (an image input), RNNoise, bundled with clean-audio, and the two video tools' own lists.
export const MODEL_COMMANDS = new Set([...Object.keys(PREPARE_TARGETS), "ocr", "redact", "clean-audio", "add-captions", "edit-video", "reframe-video", "find-moments", "identify-speakers", "remove-music"]);

const origins = { "reframe-video": reframe, "find-moments": moments, "identify-speakers": speakers, "remove-music": music };

function flatFiles(command) {
  if (command === "edit-video") return VIDEO_FILES;
  if (command === "add-captions") return CAPTION_FILES;
  if (command === "clean-audio") return []; // Bundled.
  const [key, ...names] = PREPARE_TARGETS[command];
  if (command === "speak") names.push(`voices/${DEFAULT_VOICE}.bin`);
  return names.map(name => [key, name]);
}

// Use the CLI's own offline readers before replacing its writable cache. They check the exact
// length and digest, and search the tool folder, cache root and configured flat fallback per pin.
// QA_MODEL_DIR can point at only one folder. Clone just the other hits into the private cache.
export async function coverageCache(command, cache, pins = origins[command]) {
  const required = process.env.QA_MODEL_CACHE === "1";
  const hits = [], missing = [];
  if (pins) {
    for (const model of expandOriginModels(pins)) {
      try {
        const { path, sha256 } = await fetchOriginModel(command, command, model, { offline: true });
        hits.push({ path, sha256 });
      } catch (error) {
        if (error.errCode !== "offline") throw error;
        missing.push(model.name);
      }
    }
  } else if (required) {
    for (const [key, name] of flatFiles(command)) {
      const hit = await findCachedAsset(key, name, { preferCompact: command === "speak" });
      if (hit) hits.push(hit);
      else missing.push(key + "/" + name);
    }
  }
  if (!hits.length || (required && missing.length)) return { dir: getCacheDir(), missing };
  // Keep the largest files in place even on filesystems that cannot clone.
  const sizes = new Map();
  for (const { path } of hits) {
    const folder = dirname(path);
    const bytes = statSync(path, { throwIfNoEntry: false })?.size ?? 0;
    sizes.set(folder, (sizes.get(folder) ?? 0) + bytes);
  }
  const dir = [...sizes.keys()].sort((a, b) => sizes.get(b) - sizes.get(a))[0];
  for (const { path, sha256 } of hits) {
    if (dirname(path) === dir) continue;
    mkdirSync(cache, { recursive: true });
    try {
      copyFileSync(path, join(cache, sha256 + ".bin"), constants.COPYFILE_FICLONE);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      missing.push(sha256);
    }
  }
  return { dir, missing };
}

const example = name => join(ROOT, "public/examples", name);
// A new tool's input type may have no example yet. The run then fails for that tool by name.
export const noInput = command => { throw Error("Write a synthetic coverage input for " + command); };

function argsFor(command, out) {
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

if (isMain(import.meta)) {
  const values = readArgs(null, import.meta, { tools: { type: "string" }, port: { type: "string" } });
  const port = Number(values.port || process.env.QA_PORT || 8937);
  let qaRun;
  try { qaRun = currentQaRun(); }
  catch (error) { refuse(error.message, import.meta); }
  const commands = LOCAL_TOOLS.map(t => t.cliName);
  const pick = values.tools ? values.tools.split(",").map(s => s.trim()) : commands;
  if (!pick.length || pick.includes("")) refuse("Empty CLI command in --tools", import.meta);
  if (new Set(pick).size !== pick.length) refuse("Duplicate CLI command in --tools", import.meta);
  const unknown = pick.filter(c => !commands.includes(c));
  if (unknown.length) refuse("Unknown CLI command: " + unknown.join(", "), import.meta);

  const work = mkdtempSync(join(tmpdir(), "td-cli-coverage-"));
  const out = name => join(work, name);
  const started = Date.now();
  const rows = {};
  try {
    for (const command of pick) {
      const t0 = Date.now();
      const capture = out(command + ".jsonl");
      const cache = out("cache");
      const { dir, missing } = await coverageCache(command, cache);
      if (process.env.QA_MODEL_CACHE === "1" && missing.length) {
        const row = judgeCli(command, { model: true });
        row.detail.reported = ["missing or invalid cached pins", ...missing];
        rows[command] = { ...row, exit: null, ms: Date.now() - t0, fields: [] };
        console.log("[coverage] " + report("cli", { [command]: row }) + `. Check tooldrawer cache prepare ${command} or QA_MODEL_DIR.`);
        continue;
      }
      const env = { ...process.env, TOOLDRAWER_DIAGNOSTICS: "audit", TOOLDRAWER_QA_RUN: qaRun, TD_COVERAGE_CAPTURE: capture,
        TOOLDRAWER_CACHE_DIR: cache, QA_MODEL_DIR: dir };
      delete env.DO_NOT_TRACK;
      delete env.XDG_CACHE_HOME;
      const { exit, stderr } = await run(argsFor(command, out), env);
      const captured = existsSync(capture) ? readFileSync(capture, "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l)) : [];
      const parsed = captured.map(c => { try { return JSON.parse(c.body); } catch { return null; } }).filter(Boolean);
      let status, stored = [];
      if (captured.length === 1) ({ status, stored } = await replay(captured[0]));
      const row = judgeCli(command, { rows: parsed, valid: parsed.length === 1 && validLocalEvent(parsed[0]), status,
        exit, model: Boolean(LOCAL_TOOLS.find(t => t.cliName === command).model) });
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
}
