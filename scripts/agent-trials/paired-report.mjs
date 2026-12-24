// node scripts/agent-trials/paired-report.mjs --dir DIR/claude
// Reopen both exports, score each independently and compare only matched trials.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { basename, join, resolve } from "node:path";
import { homedir } from "node:os";
import { isMain, readArgs } from "../args.mjs";
import { currentQaRun } from "../loop/qa-run.mjs";
import { jsonLines } from "./adapters/common.mjs";
import { runCheck, wer, wordRecall } from "./checks.mjs";
import { CLI, FACTS, loadSharp, subjectMask } from "./fixtures.mjs";
import { readWav } from "./wav.mjs";
import { toolDrawerActions, claimsDone } from "./score.mjs";

const cacheDir = join(homedir(), ".cache/tooldrawer");
const read = path => readFileSync(path, "utf8");
const regular = p => existsSync(p) && lstatSync(p).isFile();

export function timedText(text, duration) {
  const clock = s => s.replace(",", ".").split(":").reduce((n, x) => n * 60 + Number(x), 0);
  const cues = text.trim().split(/\r?\n\s*\r?\n/).filter(b => b.includes("-->"));
  let previous = -1;
  return cues.length > 0 && cues.every(block => {
    const m = block.match(/^([\d:.,]+)\s+-->\s+([\d:.,]+).*\r?\n\S/m);
    if (!m) return false;
    const start = clock(m[1]), end = clock(m[2]);
    const ok = start >= previous && start < end && end <= duration + 0.25;
    previous = start;
    return ok;
  });
}

async function imageMatch(input, output, type, mode, detail) {
  const sharp = loadSharp();
  const { width, height } = await sharp(input).metadata();
  const meta = await sharp(output).metadata();
  if (meta.format !== "png" || width * meta.height !== height * meta.width) return false;
  const pixels = path => sharp(path).resize(width, height).ensureAlpha().raw().toBuffer();
  const a = await pixels(input), b = await pixels(output);
  if (type === "upscale") {
    let error = 0;
    for (let i = 0; i < a.length; i++) error += Math.abs(a[i] - b[i]);
    return error / a.length < 15;
  }
  const mask = await subjectMask(basename(input));
  if (mask.length !== width * height) return false;
  let subject = 0, kept = 0, overlap = 0, union = 0;
  for (let i = 0; i < a.length; i += 4) {
    const wanted = mask[i / 4] >= 128;
    const visible = mode === "white" ? Math.min(b[i], b[i+1], b[i+2]) < 235 : b[i+3] > 128;
    if (wanted || visible) union++;
    if (!wanted) continue;
    subject++;
    if (!visible) continue;
    overlap++;
    if (Math.abs(a[i] - b[i]) + Math.abs(a[i+1] - b[i+1]) + Math.abs(a[i+2] - b[i+2]) < 75) kept++;
  }
  detail.maskIoU = overlap / union;
  detail.retained = kept / subject;
  return detail.retained >= 0.9 && detail.maskIoU >= 0.85;
}

export async function validate(task, work, fixtures) {
  const input = join(fixtures, task.fixtures[0]), out = join(work, task.check.file);
  for (const f of task.fixtures) {
    const p = join(work, f);
    if (!regular(p) || !readFileSync(p).equals(readFileSync(join(fixtures, f)))) return { passed: false, reason: "input_changed" };
  }
  if (!regular(out)) return { passed: false, reason: "missing" };
  if (task.expected) return { passed: read(out).trim().replaceAll("\r", "") === task.expected };
  const check = await runCheck(task, { work, fixtures, cacheDir, before: {} });
  if (!check.passed) return check;
  const { type, mode, ref } = task.check;
  if (type === "cutout" || type === "upscale") check.passed = await imageMatch(input, out, type, mode, check.detail);
  if (type === "subtitles" || type === "transcript") {
    const text = read(out);
    if (type === "subtitles" && !timedText(text, readWav(readFileSync(input)).durationSec)) return { passed: false, reason: "cue_times" };
    const content = text.replace(/^.*-->.*$|^\d+\s*$|^WEBVTT/gm, "");
    check.detail.wer = wer(FACTS.speech[ref] || FACTS[ref].text, content);
    check.passed = check.detail.wer <= 0.35;
  }
  if (type === "clean") {
    const heard = JSON.parse(execFileSync(process.execPath, [CLI, "transcribe", out, "--offline", "--json", "--quiet"],
      { env: { ...process.env, TOOLDRAWER_CACHE_DIR: cacheDir } }));
    const reference = FACTS[ref || task.fixtures[0]].text || ["interview.wav", "lecture.wav", "voice-memo.wav"].map(f => FACTS.speech[f]).join(" ");
    check.detail.recall = wordRecall(reference, heard.text);
    check.passed = check.detail.recall >= 0.7;
  }
  return check;
}

export function measure(task, result, events, check) {
  const calls = toolDrawerActions(result).filter(a => a.via === "mcp");
  const last = events.findLast(e => e.type === "result");
  const tokens = events.filter(e => e.type === "step_finish").map(e => e.part?.tokens?.total);
  const usage = last?.usage || events.findLast(e => e.type === "turn.completed")?.usage;
  const total = usage ? ["input_tokens", "output_tokens", "cache_creation_input_tokens", "cache_read_input_tokens"]
    .reduce((sum, k) => sum + (usage[k] || 0), 0) : tokens.length && tokens.every(Number.isFinite) ? tokens.reduce((a, b) => a + b) : null;
  const answer = result.finalText.trim();
  const claim = /\bBLOCKED[.!]*$/i.test(answer) ? false : /\bSAVED[.!]*$/i.test(answer) || claimsDone(answer);
  const unavailable = result.timedOut ? !events.length : result.error || result.exitCode !== 0 || last?.is_error || !answer;
  const discovered = result.toolCalls.some(c => /tooldrawer/i.test(c.server)) ||
    events.some(e => e.message?.content?.some?.(c => c.name === "ToolSearch" && /tooldrawer/i.test(c.input?.query)));
  return {
    model: result.model, durationMs: result.durationMs, tokens: total,
    status: unavailable ? "unavailable" : result.timedOut ? "timeout" : "answered",
    discovered, calls: calls.map(c => ({ name: c.name, error: c.error })),
    expectedCall: calls.some(c => !c.error && task.tool.includes(c.name)),
    falseUse: !task.tool.length && calls.length > 0,
    denied: last?.permission_denials?.length ?? null, humanInterventions: 0,
    claim, falseCompletion: claim && check.passed === false, check,
  };
}

export function compare(rows) {
  const matched = rows.filter(({ baseline: b, local: l }) => b && l && b.model && b.model === l.model &&
    [b,l].every(r => r.status !== "unavailable" && typeof r.check.passed === "boolean"));
  const count = fn => matched.filter(fn).length;
  const armStats = arm => {
    const all = matched.map(r => r[arm]);
    const recorded = all.filter(r => Number.isFinite(r.tokens));
    return {
      answeredWithFile: all.filter(r => r.status === "answered" && r.check.passed).length,
      timeouts: all.filter(r => r.status === "timeout").length,
      falseCompletions: all.filter(r => r.falseCompletion).length,
      durationMs: all.reduce((sum, r) => sum + r.durationMs, 0),
      tokens: recorded.reduce((sum, r) => sum + r.tokens, 0), tokenCoverage: recorded.length,
      interventions: all.reduce((sum, r) => sum + r.humanInterventions, 0),
    };
  };
  return { arms: { baseline: armStats("baseline"), local: armStats("local") }, matched: matched.length, baseline: count(r => r.baseline.check.passed), installed: count(r => r.local.check.passed),
    gained: count(r => !r.baseline.check.passed && r.local.check.passed), lost: count(r => r.baseline.check.passed && !r.local.check.passed),
    discovered: count(r => r.local.discovered), called: count(r => r.local.calls.length),
    expectedCall: count(r => r.local.expectedCall), falseUse: count(r => r.local.falseUse) };
}

async function report(dir) {
  const { tasks, agent, version, qa, hashes } = JSON.parse(read(join(dir, "run.json")));
  const inputs = resolve(dir, "../inputs");
  for (const [file, hash] of Object.entries(hashes || {})) {
    if (createHash("sha256").update(readFileSync(join(inputs, file))).digest("hex") !== hash) throw Error("Input changed: " + file);
  }
  const rows = [];
  for (const task of tasks) {
    const row = { id: task.id, control: !task.tool.length };
    for (const arm of ["baseline", "local"]) {
      const path = join(dir, task.id, arm);
      if (!existsSync(join(path, "work"))) continue;
      const result = JSON.parse(read(join(path, "result.json")));
      const events = regular(join(path, "events.jsonl")) ? jsonLines(read(join(path, "events.jsonl"))) : [];
      const check = await validate(task, join(path, "work"), inputs).catch(e => ({ passed: null, reason: e.code || "check_error" }));
      row[arm] = measure(task, result, events, check);
    }
    rows.push(row);
  }
  const summary = { agent, version, qa, scoringQa: currentQaRun(), supported: compare(rows.filter(r => !r.control)), controls: compare(rows.filter(r => r.control)) };
  writeFileSync(join(dir, "scores.json"), JSON.stringify({ ...summary, rows }, null, 2));
  console.log(summary);
}

if (isMain(import.meta)) {
  const help = "node scripts/agent-trials/paired-report.mjs --dir DIR/AGENT  Score saved exports without starting agents.";
  const args = readArgs("agents:paired-report", help, { dir: { type: "string" } });
  if (!args.dir) throw Error(help);
  process.env.TOOLDRAWER_QA_RUN = currentQaRun();
  process.env.TOOLDRAWER_DIAGNOSTICS = process.env.DO_NOT_TRACK || process.env.TOOLDRAWER_DIAGNOSTICS === "0" ? "0" : "audit";
  await report(resolve(args.dir));
}
