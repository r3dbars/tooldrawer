#!/usr/bin/env node
// Memorization check: did a fix write its target's tuning cases into the app? A fixer sees the
// tuning cases (scripts/bench/references.mjs, a discovery set's queries). A fix that only adds
// answers for them, such as a lookup of the tuning queries or a list of the sentences the test
// voices speak, leaves every held-out guard flat, and a flat guard holds. So loop:fix runs
// this after the agent stops: it builds the distinctive literals of the target's tuning fixtures at
// run time and refuses the fix when a line it added to app code contains one.
//
//   node scripts/loop/memorize.mjs --target transcribe-hard-wer --base <sha> --head <sha> [--repo dir] [--json]
//   node scripts/loop/memorize.mjs --task transcribe-hard | --set dev-3 | --all   (instead of --target)
//
// Exit codes: 0 clean, 1 memorized, 2 the check could not run. Output holds counts and file paths
// only, never a literal: the literals are tuning data, and records hold labels and numbers.
//
// What counts, so it stays explainable and a common word or a number never trips it:
//   - Literals: whole fixture values and sentences (a query, a spoken line) of 3+ words, or 2 words
//     and 12+ characters.
//   - Matching: case, accents, punctuation and whitespace are ignored, and a literal also matches with
//     its spaces squashed out (averyabbott, AveryAbbott); it matches whole words inside one run of
//     consecutive added lines.
//   - Where: lines a fix added to app code: every changed file except tests, docs, Markdown and
//     generated files (the word model is rebuilt from the training sets by a checked script).
//   - Not new: a literal the file already held at the base never counts.
// It catches literals, not encodings: a fix that spells the answers as character codes passes it.
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { isMain } from "../args.mjs";
import { HARD_SPEECH, speechText } from "../bench/references.mjs";
import { TRAINING_SETS } from "../../tests/discovery-sets.mjs";
import { TARGETS } from "./targets.mjs";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const REASON = "memorized tuning fixture";
export const EXIT = { clean: 0, memorized: 1, error: 2 };

// ---------------------------------------------------------------- normalizing

// Lowercase, accents dropped, everything but letters, digits and a decimal point between digits
// turned into single spaces.
export function normalize(text) {
  return String(text).normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase()
    .replace(/(\d)\.(?=\d)/g, "$1\u0001").replace(/[^\p{L}\p{N}\u0001]+/gu, " ").replaceAll("\u0001", ".").trim();
}

export function isPhrase(norm) {
  const n = norm.split(" ").filter(Boolean).length;
  return (n >= 3 && norm.length >= 8) || (n === 2 && norm.length >= 12);
}

// The literals one fixture value contributes, normalized. sentences: a long value also gives each of
// its sentences.
export function literalsOf(value, { sentences = true } = {}, out = new Set()) {
  if (typeof value !== "string" || !value.trim()) return out;
  const phrase = n => {
    if (!isPhrase(n)) return;
    out.add(n);
    // Squashed, as code keys a lookup ("averyabbott" from simple() or AveryAbbott).
    const squashed = n.replaceAll(" ", "");
    if (squashed.length >= 10 && /\p{L}/u.test(squashed)) out.add(squashed);
  };
  phrase(normalize(value));
  if (sentences && value.length > 60) for (const s of value.split(/(?<=[.!?])\s+|\n+/)) phrase(normalize(s));
  return out;
}

// ---------------------------------------------------------------- the tuning fixtures

// A target's tuning fixtures: { task } for a bench target, { set } for a discovery target, else null
// (size, speed and reliability targets have no cases to memorize).
export function fixtureSource(target) {
  if (!target) return null;
  const bench = /^bench\.(.+)$/.exec(target.check ?? "");
  if (bench) return { task: bench[1] };
  if (target.check === "discovery") {
    const set = /--set\s+(\S+)/.exec(target.score ?? "")?.[1];
    return set ? { set } : null;
  }
  return null;
}

// Each bench task's tuning values: the text its test voices speak.
const BENCH_SOURCES = {
  "transcribe-hard": () => HARD_SPEECH.flatMap(c => c.clips.map(speechText)),
};

// Every query of a discovery set (each tool's file and unsupported.json), whole queries only.
function discoveryQueries(set) {
  const dir = join(ROOT, "tests", set);
  return readdirSync(dir).filter(f => f.endsWith(".json")).sort().flatMap(f => JSON.parse(readFileSync(join(dir, f), "utf8")));
}

// The normalized literals of one source. Throws for a bench task with no known source.
export async function tuningLiterals(source) {
  const out = new Set();
  if (!source) return out;
  if (source.set) {
    if (!TRAINING_SETS.includes(source.set)) throw Error("Use a discovery training set for tuning");
    for (const q of discoveryQueries(source.set)) literalsOf(q, { sentences: false }, out);
    return out;
  }
  const build = BENCH_SOURCES[source.task];
  if (!build) throw Error(`No tuning fixture source for bench task ${source.task}: add it to scripts/loop/memorize.mjs`);
  for (const v of build()) literalsOf(v, {}, out);
  return out;
}

// Every hill-climb target's literals together, for a wider check of a diff.
export async function allLiterals(targets = TARGETS) {
  const out = new Set();
  for (const t of targets) for (const literal of await tuningLiterals(fixtureSource(t))) out.add(literal);
  return out;
}

// ---------------------------------------------------------------- the diff

// A changed file the check reads: not a test, a doc, Markdown or a generated file.
export function isAppCode(path) {
  if (/(^|\/)(tests?|__tests__|docs)\//.test(path)) return false;
  if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(path) || /\.md$/i.test(path)) return false;
  if (/\.generated\.|(^|\/)package-lock\.json$/.test(path)) return false;
  return true;
}

// Unified diff text (-U0) -> Map path -> list of runs of consecutive added lines (each a string).
export function addedRuns(diff) {
  const files = new Map();
  let path = null, run = null;
  const end = () => { if (path && run?.length) files.get(path).push(run.join("\n")); run = null; };
  for (const line of String(diff).split("\n")) {
    if (line.startsWith("diff --git ")) { end(); path = null; continue; }
    if (line.startsWith("+++ ")) {
      end();
      path = line === "+++ /dev/null" ? null : line.slice(4).replace(/^b\//, "").replace(/^"b\/(.*)"$/, "$1");
      if (path && !files.has(path)) files.set(path, []);
      continue;
    }
    if (line.startsWith("--- ")) continue;
    if (line.startsWith("@@")) { end(); continue; }
    if (line.startsWith("+") && path) (run ??= []).push(line.slice(1));
    else end();
  }
  end();
  return files;
}

// The hits in a diff: { scanned, added_lines, hits, files, by_file }. Pure. baseFile(path): the
// file's text at the base ("" when new).
export function findHits(diff, literals, baseFile = () => "") {
  const runs = addedRuns(diff), scanned = [...runs.keys()].filter(isAppCode), byFile = {};
  const words = text => " " + normalize(text) + " ";
  let lines = 0;
  for (const path of scanned) {
    const added = runs.get(path).map(words);
    for (const text of runs.get(path)) lines += text.split("\n").length;
    const found = [...literals].filter(l => added.some(text => text.includes(" " + l + " ")));
    const before = found.length ? words(baseFile(path)) : "";
    const n = found.filter(l => !before.includes(" " + l + " ")).length;
    if (n) byFile[path] = n;
  }
  const hits = Object.values(byFile).reduce((a, b) => a + b, 0);
  return { scanned: scanned.length, added_lines: lines, hits, files: Object.keys(byFile).length, by_file: byFile };
}

// ---------------------------------------------------------------- against a repo

const gitOut = (repo, args) => {
  const r = spawnSync("git", args, { cwd: repo, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  return r;
};

// Run the check on base..head in repo. Returns the findHits counts plus source, literals and verdict.
export async function checkCommits({ repo = ROOT, base, head, source, literals }) {
  const lits = literals ?? await tuningLiterals(source);
  const diff = gitOut(repo, ["diff", "-U0", "--no-color", "--no-ext-diff", base, head]);
  if (diff.status !== 0) throw Error("git diff failed: " + (diff.stderr || "").trim().split("\n").pop());
  const r = findHits(diff.stdout, lits, path => { const s = gitOut(repo, ["show", `${base}:${path}`]); return s.status === 0 ? s.stdout : ""; });
  return { source: source ? (source.task ? "bench:" + source.task : source.set ? "discovery:" + source.set : "all") : null,
    literals: lits.size, ...r, verdict: r.hits ? "memorized" : "clean" };
}

// The revert reason loop:fix records: counts only.
export const reasonOf = r => `${REASON}: ${r.hits} literal${r.hits === 1 ? "" : "s"} in ${r.files} app file${r.files === 1 ? "" : "s"}`;

// ---------------------------------------------------------------- CLI

const USAGE = "node scripts/loop/memorize.mjs (--target <id> | --task <bench task> | --set <discovery set> | --all) --base <rev> --head <rev> [--repo dir] [--json]";

export async function main(argv = process.argv.slice(2), { out = console.log, err = console.error } = {}) {
  let v;
  try {
    ({ values: v } = parseArgs({ args: argv, options: { target: { type: "string" }, task: { type: "string" }, set: { type: "string" },
      all: { type: "boolean" }, base: { type: "string" }, head: { type: "string" }, repo: { type: "string" }, json: { type: "boolean" } } }));
  } catch (e) { err(e.message + "\n" + USAGE); return EXIT.error; }
  if (!v.base || !v.head || [v.target, v.task, v.set, v.all].filter(Boolean).length !== 1) { err(USAGE); return EXIT.error; }
  try {
    let source, literals;
    if (v.target) {
      const t = TARGETS.find(x => x.id === v.target);
      if (!t) throw Error(`${v.target} is not a hill-climb target in scripts/loop/targets.mjs`);
      source = fixtureSource(t);
    } else if (v.task) source = { task: v.task };
    else if (v.set) {
      if (!/^[a-z0-9-]+$/.test(v.set)) throw Error("--set takes a discovery set name");
      source = { set: v.set };
    } else { source = { all: true }; literals = await allLiterals(); }
    const r = await checkCommits({ repo: resolve(v.repo ?? ROOT), base: v.base, head: v.head, source, literals });
    if (v.json) out(JSON.stringify(r, null, 2));
    else {
      out(`memorization check (${r.source ?? "no tuning fixtures"}): ${r.literals} tuning literals, ${r.scanned} app files and ${r.added_lines} added lines read`);
      out(r.hits ? `MEMORIZED: ${r.hits} literal hits in ${r.files} files: ` + Object.entries(r.by_file).map(([p, n]) => `${p} ${n}`).join(", ") : "clean: no tuning literal in an added app-code line");
    }
    return r.hits ? EXIT.memorized : EXIT.clean;
  } catch (e) { err("memorize: " + e.message); return EXIT.error; }
}

if (isMain(import.meta)) process.exitCode = await main();
