// Hill-climb proof: the score compare decides KEEP and REVERT on real Blur Faces benchmark output.
//
// Compare the current checkout with both historical detectors. Against the pre-tiling
// detector the extra work can exceed the measured repeat-time tolerance. Against the
// first tiled detector, the current code should find more faces without a regression.
// Disabling tiling today must lose faces and be rejected. Each side runs the same
// browser benchmark in its own worktree, interleaved so drift affects all four.
// Every face count is read twice: from the score records the loop decides on, and from the bench's
// own results.json, so a broken scorer cannot pass.
import { spawn, execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, createWriteStream } from "node:fs";
import { dirname, join } from "node:path";
import os from "node:os";
import { check } from "../contract.mjs";

// "Find small faces in Blur Faces by also detecting on overlapping tiles"; its parent is the pre-tiling reference.
const TILING_COMMIT = "a8a2d6badcfe7866a2eb769742e511c98caa690f";
const REPEATS = Math.max(1, Number(process.env.HILL_CLIMB_REPEATS) || 2);
const PORTS = { baseline: 9350, candidate: 9351, worse: 9352, original: 9353 };
const MS_LIMIT = 100;
const BENCH_TIMEOUT_MS = 6 * 60000;
const CHECK = "bench.blur-faces";

// Turn tiling off in the worse copy: no image is ever large enough to tile, so one pass runs.
const TILING_OFF = [{ file: "src/tools/face-tiles.js", find: "minSide = 256", replace: "minSide = Infinity" }];

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

// A scratch worktree at `ref`. With copyFrom, it also takes that checkout's uncommitted changes and
// untracked files, so it holds exactly what ctx.root holds (a mutation's patch included).
function scratch(root, ref, name, { copyFrom, patch = [] } = {}) {
  const dir = join(os.tmpdir(), "td-proof-hill-climb-" + name + "-" + process.pid + "-" + Date.now());
  git(root, "worktree", "add", "--detach", "--quiet", dir, ref);
  try {
    if (copyFrom) {
      const diff = execFileSync("git", ["diff", "HEAD", "--binary"], { cwd: copyFrom, maxBuffer: 1 << 28 });
      if (diff.length) execFileSync("git", ["apply", "--whitespace=nowarn"], { cwd: dir, input: diff });
      for (const f of git(copyFrom, "ls-files", "--others", "--exclude-standard").split("\n").filter(Boolean)) {
        mkdirSync(dirname(join(dir, f)), { recursive: true });
        copyFileSync(join(copyFrom, f), join(dir, f));
      }
    }
    symlinkSync(execFileSync("realpath", [join(root, "node_modules")], { encoding: "utf8" }).trim(), join(dir, "node_modules"));
    for (const e of patch) {
      const file = join(dir, e.file), text = readFileSync(file, "utf8"), at = text.indexOf(e.find);
      if (at < 0 || text.indexOf(e.find, at + 1) >= 0) throw Error("Cannot make the " + name + " copy: text not found once in " + e.file);
      writeFileSync(file, text.slice(0, at) + e.replace + text.slice(at + e.find.length));
    }
  } catch (err) { drop(root, dir); throw err; }
  return dir;
}

function drop(root, dir) {
  try { git(root, "worktree", "remove", "--force", dir); } catch { rmSync(dir, { recursive: true, force: true }); }
}

function run(cmd, args, { cwd, env, logFile, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const out = createWriteStream(logFile, { flags: "a" });
    const child = spawn(cmd, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    child.stdout.on("data", d => { stdout += d; out.write(d); });
    child.stderr.on("data", d => out.write(d));
    const timer = setTimeout(() => { child.kill("SIGKILL"); reject(Error(cmd + " timed out after " + timeoutMs / 1000 + " s")); }, timeoutMs);
    child.on("error", e => { clearTimeout(timer); reject(e); });
    child.on("close", code => { clearTimeout(timer); out.end(); resolve({ code, stdout }); });
  });
}

// Faces covered and total per case from one results.json row: the bench's raw output.
function rawFaces(results) {
  const row = results.results?.find(r => r.task === "blur-faces");
  if (!row || row.error || !Array.isArray(row.scores)) throw Error("Blur Faces bench row failed: " + (row?.error || "no scores").slice(0, 120));
  const cases = Object.fromEntries(row.scores.map(s => [s.name, { faces: s.faces, covered: s.covered }]));
  const faces = row.scores.reduce((t, s) => t + s.faces, 0), covered = row.scores.reduce((t, s) => t + s.covered, 0);
  return { cases, faces, covered, medianMs: row.medianMs, firstMs: row.firstMs };
}

const median = xs => { const s = [...xs].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const ratio = (c, f) => c + "/" + f;
const records = file => readFileSync(file, "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l)).filter(r => r.check === CHECK);

export const proof = {
  id: "hill-climb",
  title: "Hill-climb keeps tiled Blur Faces and reverts a candidate that loses faces, on real bench output",
  needs: ["slot", "network"],
  mutations: [
    {
      id: "compare-ignores-regressions",
      describe: "score compare no longer fails on a regressed row, so a worse candidate is kept",
      patch: [{ file: "scripts/loop/score-cli.mjs", find: 'export const FAILING = new Set(["regressed", "missing"]);', replace: 'export const FAILING = new Set(["missing"]);' }],
    },
    {
      id: "budget-allows-lost-faces",
      describe: "The Blur Faces budget lets face recall fall by a whole point",
      patch: [{ file: "scripts/loop/budgets.mjs", find: 'metric: "face_recall*", abs: 0,', replace: 'metric: "face_recall*", abs: 1,' }],
    },
    {
      id: "tiles-lose-offset",
      describe: "Tiled detection drops each tile's offset, so faces found on tiles land in the wrong place",
      patch: [{ file: "src/tools/face-tiles.js", find: "all.push(...boxesOf(detect(canvas), t.x, t.y, tileScore));", replace: "all.push(...boxesOf(detect(canvas), 0, 0, tileScore));" }],
    },
    {
      id: "scorer-counts-faces-as-covered",
      describe: "The bench scorer's pooled face_recall counts every face as covered",
      patch: [{ file: "scripts/bench/scores.mjs", find: "covered = s.reduce((t, x) => t + (x.covered ?? 0), 0);", replace: "covered = s.reduce((t, x) => t + (x.faces ?? 0), 0);" }],
    },
  ],

  async run(ctx) {
    const checks = [], evidence = { repeats: REPEATS, ports: PORTS };
    git(ctx.root, "merge-base", "--is-ancestor", TILING_COMMIT, "HEAD");
    const baseSha = git(ctx.root, "rev-parse", TILING_COMMIT);
    const originalSha = git(ctx.root, "rev-parse", TILING_COMMIT + "^");
    evidence.original_commit = originalSha.slice(0, 12);
    evidence.baseline_commit = baseSha.slice(0, 12);
    evidence.candidate_commit = git(ctx.root, "rev-parse", "HEAD").slice(0, 12);

    const trees = {};
    try {
      trees.original = scratch(ctx.root, originalSha, "original");
      trees.baseline = scratch(ctx.root, baseSha, "baseline");
      trees.candidate = scratch(ctx.root, "HEAD", "candidate", { copyFrom: ctx.root });
      trees.worse = scratch(ctx.root, "HEAD", "worse", { copyFrom: ctx.root, patch: TILING_OFF });

      // Interleave the sides so drift on this Mac hits all three alike.
      const raw = Object.fromEntries(Object.keys(trees).map(side => [side, []]));
      const runsDir = join(ctx.outDir, "runs");
      mkdirSync(runsDir, { recursive: true });
      for (let i = 0; i < REPEATS; i++) {
        for (const side of Object.keys(trees)) {
          const t0 = Date.now();
          const { code } = await run(process.execPath, ["scripts/bench/run.mjs", "--run", "blur-faces"], {
            cwd: trees[side], env: { ...ctx.env, QA_PORT: String(PORTS[side]) },
            logFile: join(runsDir, side + "-" + i + ".log"), timeoutMs: BENCH_TIMEOUT_MS,
          });
          const resultsFile = join(trees[side], "dist", "bench-" + PORTS[side], "results.json");
          if (!existsSync(resultsFile)) throw Error(side + " bench wrote no results.json (exit " + code + ")");
          copyFileSync(resultsFile, join(runsDir, side + "-" + i + ".json"));
          if (code !== 0) throw Error(side + " bench exited " + code + "; see " + join(runsDir, side + "-" + i + ".log"));
          raw[side].push(rawFaces(JSON.parse(readFileSync(resultsFile, "utf8"))));
          ctx.log(side + " run " + (i + 1) + "/" + REPEATS + ": " + ratio(raw[side].at(-1).covered, raw[side].at(-1).faces) + " faces, " +
            Math.round(raw[side].at(-1).medianMs) + " ms/photo, " + Math.round((Date.now() - t0) / 1000) + " s");
        }
      }

      // Score records each bench appended in its own worktree, copied out under the proof's folder.
      const scoresDir = join(ctx.outDir, "scores");
      mkdirSync(scoresDir, { recursive: true });
      const files = {};
      for (const side of Object.keys(trees)) {
        const head = git(trees[side], "rev-parse", "HEAD");
        const src = join(trees[side], "dist", "scores", head + ".jsonl");
        if (!existsSync(src)) throw Error(side + " bench appended no score records");
        files[side] = join(scoresDir, side + ".jsonl");
        copyFileSync(src, files[side]);
      }
      evidence.scores = files;

      // What the score records say, against what the bench measured.
      const view = {};
      for (const side of Object.keys(files)) {
        const recs = records(files[side]);
        const pooled = recs.filter(r => r.metric === "face_recall");
        const done = recs.filter(r => r.metric === "completed");
        const runs = raw[side];
        const facesN = runs[0].faces;
        const coveredMed = median(runs.map(r => r.covered));
        view[side] = { recs, pooled, runs, facesN, coveredMed, msMed: median(runs.map(r => r.medianMs)) };
        checks.push(check(side + ": every bench run completed and was scored",
          done.length === REPEATS && done.every(r => r.value === 1) && pooled.length === REPEATS,
          REPEATS + " completed records and " + REPEATS + " face_recall records",
          done.filter(r => r.value === 1).length + " completed, " + pooled.length + " face_recall"));
        // The scorer's pooled and per-case face_recall must equal covered/faces from results.json.
        const mismatches = [];
        pooled.forEach((r, i) => { const w = runs[i]; if (!w || Math.abs(r.value - w.covered / w.faces) > 1e-9 || r.n !== w.faces) mismatches.push("face_recall run " + (i + 1)); });
        for (const name of Object.keys(runs[0].cases)) {
          const per = recs.filter(r => r.metric === "face_recall." + name);
          per.forEach((r, i) => { const w = runs[i]?.cases[name]; if (!w || Math.abs(r.value - w.covered / w.faces) > 1e-9) mismatches.push("face_recall." + name + " run " + (i + 1)); });
          if (per.length !== REPEATS) mismatches.push("face_recall." + name + " has " + per.length + " records");
        }
        checks.push(check(side + ": face_recall records match faces covered in results.json",
          mismatches.length === 0, "0 mismatches", mismatches.length ? mismatches.join(", ") : "0 mismatches"));
      }
      const { original: O, baseline: B, candidate: C, worse: W } = view;
      evidence.faces = Object.fromEntries(Object.entries(view).map(([k, v]) => [k, {
        covered: v.runs.map(r => r.covered), faces: v.facesN, ms_per_photo: v.runs.map(r => Math.round(r.medianMs * 10) / 10),
        cases: Object.fromEntries(Object.entries(v.runs[0].cases).map(([n]) => [n, v.runs.map(r => ratio(r.cases[n].covered, r.cases[n].faces))])),
      }]));

      // ---- KEEP: baseline (first tiled version) -> candidate (ctx.root). ----
      checks.push(check("same synthetic faces on both sides", O.facesN === B.facesN && B.facesN === C.facesN && C.facesN === W.facesN && C.facesN > 0,
        "equal face totals > 0", [O.facesN, B.facesN, C.facesN, W.facesN].join(" / ")));
      checks.push(check("KEEP: tiled detection finds more faces than the baseline", C.coveredMed > B.coveredMed,
        "candidate covered > baseline covered", ratio(B.coveredMed, B.facesN) + " -> " + ratio(C.coveredMed, C.facesN)));
      const lost = [];
      for (const name of Object.keys(C.runs[0].cases)) {
        const b = median(B.runs.map(r => r.cases[name]?.covered ?? 0)), c = median(C.runs.map(r => r.cases[name].covered));
        if (c < b) lost.push(name + " " + b + "->" + c);
      }
      checks.push(check("KEEP: no case loses a face", lost.length === 0, "0 cases with fewer faces", lost.length ? lost.join(", ") : "0"));
      checks.push(check("KEEP: candidate stays within the budget of " + MS_LIMIT + " ms a photo", C.msMed <= MS_LIMIT,
        "<= " + MS_LIMIT + " ms", Math.round(C.msMed * 10) / 10 + " ms (baseline " + Math.round(B.msMed * 10) / 10 + " ms)"));

      const compare = async (base, head, name) => {
        const r = await run(process.execPath, ["scripts/loop/score-cli.mjs", "compare", base, head, "--json"], {
          cwd: ctx.root, env: ctx.env, logFile: join(ctx.outDir, name + ".log"), timeoutMs: 60000,
        });
        writeFileSync(join(ctx.outDir, name + ".json"), r.stdout);
        let json = null;
        try { json = JSON.parse(r.stdout); } catch {}
        return { code: r.code, json };
      };

      // Retain the original single-pass comparison. Only measured repeat-time drift
      // can explain a rejection here. A crash, missing score or lost face cannot.
      const original = await compare(files.original, files.candidate, "compare-original");
      const rows = original.json?.rows ?? [];
      const timing = rows.find(r => r.check === CHECK && r.metric === "repeat_ms");
      const failures = rows.filter(r => r.status === "regressed" || r.status === "missing");
      const delta = C.msMed - O.msMed;
      const epsilon = 1e-9 * Math.max(1, O.msMed, C.msMed);
      const over = delta > timing?.tolerance + epsilon;
      const verdict = over ? "revert" : "keep";
      evidence.original = { exit: original.code, verdict: original.json?.verdict, timing, failing: failures.map(r => r.metric) };
      checks.push(check("Pre-tiling comparison: repeat time agrees with the raw benchmark",
        Number.isFinite(timing?.tolerance) && timing.tolerance >= 0 && timing.base === O.msMed && timing.head === C.msMed,
        O.msMed + " -> " + C.msMed, timing ? timing.base + " -> " + timing.head : "no repeat_ms"));
      checks.push(check("Pre-tiling comparison: only repeat-time drift can cause REVERT",
        !!timing && original.code === (over ? 1 : 0) && original.json?.verdict === verdict &&
        (over ? failures.length === 1 && failures[0] === timing && timing.status === "regressed" &&
          timing.reason === "beyond tolerance" : failures.length === 0),
        verdict + (over ? " on repeat_ms alone" : " within tolerance"),
        (original.json?.verdict ?? "no verdict") + ", delta " + delta.toFixed(1) + " ms, tolerance " + timing?.tolerance +
          " ms, failing: " + (failures.map(r => r.metric).join(", ") || "none")));

      const keep = await compare(files.baseline, files.candidate, "compare-keep");
      const keepRows = keep.json?.rows || [];
      const keepPooled = keepRows.find(r => r.check === CHECK && r.metric === "face_recall");
      const keepBad = keepRows.filter(r => r.status === "regressed" || r.status === "missing").map(r => r.metric + " " + r.status);
      evidence.keep = { exit: keep.code, verdict: keep.json?.verdict, counts: keep.json?.counts, failing: keepBad };
      checks.push(check("KEEP: score compare baseline -> candidate exits 0", keep.code === 0 && keep.json?.verdict === "keep",
        "exit 0, verdict keep", "exit " + keep.code + ", verdict " + keep.json?.verdict + (keepBad.length ? " (" + keepBad.join(", ") + ")" : "")));
      checks.push(check("KEEP: compare reports face_recall improved", keepPooled?.status === "improved",
        "face_recall improved", keepPooled ? keepPooled.status + " " + keepPooled.base?.toFixed(3) + " -> " + keepPooled.head?.toFixed(3) : "no face_recall row"));

      // ---- REVERT: candidate (ctx.root) -> worse (ctx.root with tiling off). ----
      checks.push(check("REVERT: the worse copy really finds fewer faces", W.coveredMed < C.coveredMed,
        "worse covered < candidate covered", ratio(C.coveredMed, C.facesN) + " -> " + ratio(W.coveredMed, W.facesN)));
      const rev = await compare(files.candidate, files.worse, "compare-revert");
      const regressed = (rev.json?.rows || []).filter(r => r.status === "regressed");
      evidence.revert = { exit: rev.code, verdict: rev.json?.verdict, counts: rev.json?.counts, regressed: regressed.map(r => r.metric) };
      checks.push(check("REVERT: score compare candidate -> worse exits 1", rev.code === 1 && rev.json?.verdict === "revert",
        "exit 1, verdict revert", "exit " + rev.code + ", verdict " + rev.json?.verdict));
      const named = regressed.filter(r => r.check === CHECK && /^face_recall(\.|$)/.test(r.metric));
      checks.push(check("REVERT: a regressed row names face_recall", named.length > 0,
        "regressed face_recall row", named.length ? named.map(r => r.metric + " " + r.base?.toFixed(3) + "->" + r.head?.toFixed(3)).join(", ") : "regressed: " + (regressed.map(r => r.metric).join(", ") || "none")));
    } finally {
      for (const dir of Object.values(trees)) drop(ctx.root, dir);
    }
    return { checks, evidence };
  },
};
